/**
 * Channel burn-in, the profile (the desktop's channelburnprofile.cpp, CHANNEL_BURN_IN_PLAN §4.1–§4.2): one conduit and
 * its cross-section as a 3D bed — a centerline, a bed linear in chainage between the two end inverts, and a lateral
 * shape sampled at a ladder of signed offsets. Pure geometry: no engine, no raster, no DOM.
 *
 * A section is authored `{station, elevation, leftBank, rightBank, nLeft, nChannel, nRight}` (stations strictly
 * ascending, banks and roughness NaN when unset). Normalized, it is `{station, relZ, sMin, sMax, leftBank, rightBank,
 * nLeft, nChannel, nRight}`: elevations above the thalweg (min exactly 0), stations shifted so s = 0 is the anchor,
 * the extent clipped. A profile is `{conduitId, centerline: [[x, y]], chainage, bedZ, offsets, relZ: [row per
 * station], section}`. Offsets are positive to the RIGHT looking downstream, as [TRANSECTS] stations ascend.
 *
 * Inter-section blending (§4.3) is not ported: the desktop's Burn Channels dialog sets sectionBlend to 0
 * (channelburndialog.cpp), so every production profile is prismatic per conduit.
 */

/** The desktop's BurnOptions that the profile and the DEM burn read (lengths in the model's units). */
export const burnDefaults = () => ({
  forceHalfWidth: 2, // R: |s| <= R, the section replaces the DEM; beyond it, min(DEM, section)
  maxHalfWidth: 0, // 0 = unbounded; else clip the corridor to ±this
  clipToBanks: true, // stop at the bank stations
  bankPad: 0, // extra distance beyond the banks
  chainageStep: 0, // 0 = the centerline's own vertices; else the longest segment
  lateralStep: 0, // 0 = off; else the widest gap between two corridor offsets
  stringCount: 2, // intermediate offsets per side
  anchor: "thalweg", // "thalweg" | "bankMidpoint" | "stationZero": what the digitized centerline follows
  enforceMonotone: false, // clamp an adverse bed flat (default: warn, keep the authored geometry)
  maxIncision: 0, // 0 = unbounded; else never cut more than this below the DEM
  burnStreets: false, // STREET sections are opt-in
  maxCorridorVertices: 2_000_000, // preparation allocation guard
});

const withDefaults = (opt) => ({ ...burnDefaults(), ...opt });
// std::min / std::max / std::clamp, NaN included (Math.min/max propagate NaN; the desktop's pick an operand).
const min = (a, b) => (b < a ? b : a),
  max = (a, b) => (a < b ? b : a),
  clamp = (v, lo, hi) => (v < lo ? lo : hi < v ? hi : v);
/** Planar distance. Math.sqrt of the sum agrees with the desktop's std::hypot more often than Math.hypot does. */
export const hypot = (dx, dy) => Math.sqrt(dx * dx + dy * dy);
/** A number as QString::arg / QTextStream print it (%g, six significant digits; "nan", "inf"). */
export function g6(v) {
  if (Number.isNaN(v)) return "nan";
  if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
  if (v === 0) return Object.is(v, -0) ? "-0" : "0";
  const [m, e] = v.toExponential(5).split("e"),
    exp = Number(e),
    trim = (s) => (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s);
  if (exp < -4 || exp >= 6) return trim(m) + "e" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(2, "0");
  return trim(v.toFixed(5 - exp));
}

const stationEps = (width) => max(1e-9, Math.abs(width) * 1e-9);
// The first index whose value is greater than `at` (std::upper_bound).
function upperBound(x, at) {
  let lo = 0,
    hi = x.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at < x[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
// Linear y over ascending x at `at`; NaN outside — every caller wants an explicit extent test.
function interpAt(x, y, at) {
  const n = x.length;
  if (n < 2 || y.length !== n || !Number.isFinite(at)) return NaN;
  if (at < x[0] || at > x[n - 1]) return NaN;
  const hi = upperBound(x, at);
  if (hi === 0) return y[0];
  if (hi === n) return y[n - 1];
  const lo = hi - 1,
    dx = x[hi] - x[lo];
  if (!(dx > 0)) return y[lo];
  const t = (at - x[lo]) / dx;
  return y[lo] + t * (y[hi] - y[lo]);
}
// The same, clamped at both ends (the bed is defined everywhere along the conduit).
function interpClamped(x, y, at) {
  const n = x.length;
  if (n === 0 || y.length !== n) return NaN;
  if (n === 1 || !Number.isFinite(at)) return y[0];
  if (at <= x[0]) return y[0];
  if (at >= x[n - 1]) return y[n - 1];
  return interpAt(x, y, at);
}
// Append a finite offset unless one already lies within eps.
function pushOffset(out, s, eps) {
  if (!Number.isFinite(s)) return;
  for (const have of out) if (Math.abs(have - s) <= eps) return;
  out.push(s);
}

/** An empty authored section. */
const emptySection = () => ({ station: [], elevation: [], leftBank: NaN, rightBank: NaN, nLeft: NaN, nChannel: NaN, nRight: NaN });
/** A normalized section that profile queries can use (two or more stations and a non-empty extent). */
export const sectionValid = (ns) => !!ns && ns.station?.length >= 2 && ns.station.length === ns.relZ?.length && Number.isFinite(ns.sMin) && Number.isFinite(ns.sMax) && ns.sMin < ns.sMax;
/** A profile with two or more stations and offsets. */
export const profileValid = (p) => !!p && p.chainage?.length >= 2 && p.chainage.length === p.bedZ?.length && p.chainage.length === p.relZ?.length && p.offsets?.length >= 2;
/** A profile's length (its last chainage). */
export const profileLength = (p) => (p.chainage?.length ? p.chainage[p.chainage.length - 1] : 0);

/**
 * The depth ladder for sectionFromWidths: `samples` intervals (clamped to 8–512) cosine-spaced over [0, yFull], so
 * the invert and the crown, where an analytic width changes fastest, are resolved.
 */
export function cosineDepthLadder(yFull, samples = 64) {
  if (!(yFull > 0) || !Number.isFinite(yFull)) return [];
  const n = clamp(samples, 8, 512),
    out = [];
  for (let i = 0; i <= n; i++) out.push(yFull * 0.5 * (1 - Math.cos((Math.PI * i) / n)));
  return out;
}

/**
 * A symmetric section from a width ladder (the engine's width at each depth): station ±w/2, elevation = depth.
 * Shrinking widths are skipped; a run of equal widths (a vertical wall) keeps its toe and crest with an outward
 * batter of at most 0.1% of the full width per side. Empty when nothing has width.
 */
export function sectionFromWidths(depths, widths) {
  const g = emptySection(),
    n = Math.min(depths.length, widths.length);
  if (n < 1) return g;
  let fullWidth = 0;
  for (const w of widths) if (Number.isFinite(w)) fullWidth = max(fullWidth, w);
  const wallRun = fullWidth * 0.001,
    d = [],
    hw = [];
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(depths[i]) || !Number.isFinite(widths[i]) || widths[i] < 0) continue;
    const h = widths[i] * 0.5;
    if (d.length && (depths[i] <= d[d.length - 1] || h <= hw[hw.length - 1])) continue;
    d.push(depths[i]);
    hw.push(h);
    let end = i;
    while (end + 1 < n && Number.isFinite(depths[end + 1]) && depths[end + 1] > depths[end] && widths[end + 1] === widths[i]) end++;
    if (end > i && wallRun > 0) {
      let run = wallRun;
      if (end + 1 < n && widths[end + 1] > widths[i]) run = min(run, (widths[end + 1] - widths[i]) * 0.25);
      d.push(depths[end]);
      hw.push(h + run);
      i = end;
    }
  }
  if (!d.length) return g;
  const eps = stationEps(hw[hw.length - 1] * 2);
  if (hw[hw.length - 1] <= eps) return g; // no width
  for (let i = d.length - 1; i >= 0; i--) {
    g.station.push(-hw[i]); // left bank down to the invert
    g.elevation.push(d[i]);
  }
  for (let i = 0; i < d.length; i++) {
    if (i === 0 && hw[0] <= eps) continue; // a point invert is one station
    g.station.push(hw[i]); // invert up to the right bank
    g.elevation.push(d[i]);
  }
  return g;
}

/**
 * A section from raw [TRANSECTS] data with the GUI's modifiers applied to a copy: station × stationMultiplier (0 or
 * non-finite: 1; banks too), elevation + elevationOffset. A negative multiplier mirrors it, restoring ascending
 * stations and swapping the banks and overbank roughness.
 */
export function sectionFromTransect(stations, elevations, leftBank, rightBank, nLeft, nChannel, nRight, stationMultiplier = 1, elevationOffset = 0) {
  const g = emptySection(),
    n = Math.min(stations.length, elevations.length);
  if (n < 2) return g;
  const xm = Number.isFinite(stationMultiplier) && stationMultiplier !== 0 ? stationMultiplier : 1,
    yo = Number.isFinite(elevationOffset) ? elevationOffset : 0;
  for (let i = 0; i < n; i++) {
    g.station.push(stations[i] * xm);
    g.elevation.push(elevations[i] + yo);
  }
  g.leftBank = Number.isFinite(leftBank) ? leftBank * xm : NaN;
  g.rightBank = Number.isFinite(rightBank) ? rightBank * xm : NaN;
  Object.assign(g, { nLeft, nChannel, nRight });
  if (xm < 0) {
    g.station.reverse();
    g.elevation.reverse();
    [g.leftBank, g.rightBank] = [g.rightBank, g.leftBank];
    [g.nLeft, g.nRight] = [g.nRight, g.nLeft];
  }
  return g;
}

/** Why an authored section cannot be burned, or "" when it can. */
export function validateSection(s) {
  if (s.station.length < 2) return "section needs at least 2 station/elevation pairs";
  if (s.station.length !== s.elevation.length) return "section station and elevation counts differ (" + s.station.length + " vs " + s.elevation.length + ")";
  for (let i = 0; i < s.station.length; i++) {
    if (!Number.isFinite(s.station[i]) || !Number.isFinite(s.elevation[i])) return "section point " + i + " is not finite";
    if (i > 0 && !(s.station[i] > s.station[i - 1])) return "section stations must be strictly ascending (point " + i + " = " + g6(s.station[i]) + " follows " + g6(s.station[i - 1]) + ")";
  }
  if (!(s.station[s.station.length - 1] - s.station[0] > 0)) return "section has zero width";
  return "";
}

/**
 * Relative elevations, anchored and clipped (§4.1 steps 3–5). The thalweg anchor is the MIDPOINT of the
 * minimum-elevation run (a trapezoid's whole bed is minimal); a bank-midpoint anchor without banks falls back to it
 * with a warning. The extent is the section, then the banks (± bankPad) when clipToBanks, then ±maxHalfWidth.
 * Warnings are appended to `warnings`. Returns the normalized section or `{error}`.
 */
export function normalizeSection(s, options, warnings = []) {
  const opt = withDefaults(options),
    bad = validateSection(s);
  if (bad) return { error: bad };
  const n = s.station.length;
  let zMin = s.elevation[0],
    zMax = s.elevation[0];
  for (const z of s.elevation) (zMin = min(zMin, z)), (zMax = max(zMax, z));
  const span = s.station[n - 1] - s.station[0],
    eps = stationEps(span);
  let anchor = opt.anchor,
    shift = 0;
  if (anchor === "bankMidpoint" && !(Number.isFinite(s.leftBank) && Number.isFinite(s.rightBank))) {
    warnings.push("bank-midpoint anchor requested but the section has no bank stations; using the thalweg");
    anchor = "thalweg";
  }
  if (anchor === "thalweg") {
    // Relative to the section's relief, so an 800 ft datum does not make every point minimal.
    const zTol = max(1e-12, (zMax - zMin) * 1e-9);
    let lo = NaN,
      hi = NaN;
    for (let i = 0; i < n; i++) {
      if (s.elevation[i] - zMin > zTol) continue;
      if (!Number.isFinite(lo)) lo = s.station[i];
      hi = s.station[i];
    }
    shift = 0.5 * (lo + hi);
  } else if (anchor === "bankMidpoint") shift = 0.5 * (s.leftBank + s.rightBank);
  const ns = {
    station: s.station.map((v) => v - shift),
    relZ: s.elevation.map((z) => z - zMin),
    sMin: NaN,
    sMax: NaN,
    leftBank: Number.isFinite(s.leftBank) ? s.leftBank - shift : NaN,
    rightBank: Number.isFinite(s.rightBank) ? s.rightBank - shift : NaN,
    nLeft: s.nLeft,
    nChannel: s.nChannel,
    nRight: s.nRight,
  };
  let sMin = ns.station[0],
    sMax = ns.station[n - 1];
  if (opt.clipToBanks && Number.isFinite(ns.leftBank) && Number.isFinite(ns.rightBank)) {
    const pad = max(0, opt.bankPad);
    sMin = max(sMin, ns.leftBank - pad);
    sMax = min(sMax, ns.rightBank + pad);
  }
  if (opt.maxHalfWidth > 0) {
    sMin = max(sMin, -opt.maxHalfWidth);
    sMax = min(sMax, opt.maxHalfWidth);
  }
  if (!(sMax - sMin > eps)) return { error: "the clipped section extent is empty (check bank stations and maxHalfWidth)" };
  if (sMin > 0 || sMax < 0) return { error: "the anchor (s = 0) falls outside the clipped extent [" + g6(sMin) + ", " + g6(sMax) + "]" };
  ns.sMin = sMin;
  ns.sMax = sMax;
  const halfExtent = min(-sMin, sMax);
  if (opt.forceHalfWidth > halfExtent + eps) warnings.push("forceHalfWidth " + g6(opt.forceHalfWidth) + " is wider than the section's clipped half-extent " + g6(halfExtent) + "; the forced corridor stops at the section");
  return ns;
}

/** Elevation above the thalweg at signed offset `s`; NaN outside the clipped extent. */
export function relZAt(ns, s) {
  if (!sectionValid(ns) || !Number.isFinite(s)) return NaN;
  if (s < ns.sMin || s > ns.sMax) return NaN;
  return interpAt(ns.station, ns.relZ, s);
}

/**
 * The corridor's lateral offsets (§4.6), ascending: 0, the extent, the section's slope breaks, ±R, the interior banks
 * and `stringCount` fractions of each side, deduplicated; gaps wider than `lateralStep` subdivided. Empty when the
 * section is invalid or the subdivision passes `maxCorridorVertices`.
 */
export function corridorOffsets(ns, options) {
  const out = [];
  if (!sectionValid(ns)) return out;
  const opt = withDefaults(options),
    eps = stationEps(ns.sMax - ns.sMin),
    R = opt.forceHalfWidth,
    strings = opt.stringCount;
  pushOffset(out, 0, eps);
  pushOffset(out, ns.sMin, eps);
  pushOffset(out, ns.sMax, eps);
  for (let i = 0; i < ns.station.length; i++) {
    const station = ns.station[i];
    // A sampled straight bank needs its slope breaks, not every sample of the analytic ladder.
    if (i > 0 && i + 1 < ns.station.length) {
      const a = (ns.relZ[i] - ns.relZ[i - 1]) * (ns.station[i + 1] - station),
        b = (ns.relZ[i + 1] - ns.relZ[i]) * (station - ns.station[i - 1]);
      if (Math.abs(a - b) <= 1e-12 * max(max(1, Math.abs(a)), Math.abs(b))) continue;
    }
    if (station >= ns.sMin && station <= ns.sMax) pushOffset(out, station, eps);
  }
  if (R > 0) {
    pushOffset(out, max(ns.sMin, -R), eps);
    pushOffset(out, min(ns.sMax, R), eps);
  }
  if (Number.isFinite(ns.leftBank) && ns.leftBank > ns.sMin && ns.leftBank < ns.sMax) pushOffset(out, ns.leftBank, eps);
  if (Number.isFinite(ns.rightBank) && ns.rightBank > ns.sMin && ns.rightBank < ns.sMax) pushOffset(out, ns.rightBank, eps);
  for (let j = 1; j <= max(0, strings); j++) {
    const f = j / (strings + 1);
    pushOffset(out, ns.sMin * f, eps);
    pushOffset(out, ns.sMax * f, eps);
  }
  out.sort((a, b) => a - b);
  // lateralStep is a MAXIMUM gap, not a spacing.
  const step = opt.lateralStep;
  if (!(step > 0)) return out;
  const dense = [];
  for (let i = 0; i < out.length; i++) {
    dense.push(out[i]);
    if (i + 1 >= out.length) break;
    const gap = out[i + 1] - out[i],
      count = Math.ceil(gap / step);
    if (!Number.isFinite(count) || count + dense.length > opt.maxCorridorVertices) return [];
    const k = count - 1;
    for (let j = 1; j <= k; j++) dense.push(out[i] + (gap * j) / (k + 1));
  }
  return dense;
}

/** `path` ([[x, y]]) with vertices inserted so no segment is longer than `step`; the originals are kept. */
export function densifyPolyline(path, step) {
  if (path.length < 2 || !(step > 0)) return path.map((p) => [p[0], p[1]]);
  const out = [[path[0][0], path[0][1]]];
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1],
      [bx, by] = path[i],
      len = hypot(bx - ax, by - ay),
      k = len > step ? Math.ceil(len / step) - 1 : 0;
    for (let j = 1; j <= k; j++) {
      const t = j / (k + 1);
      out.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
    }
    out.push([bx, by]);
  }
  return out;
}

/** Cumulative distance along `path`, from 0. */
export function polylineChainage(path) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < path.length; i++) {
    if (i > 0) acc += hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    out.push(acc);
  }
  return out;
}

/**
 * One conduit's bed surface (§4.1–§4.2) from `{conduitId, centerline: [[x, y]], zUp, zDn, section}` (zUp/zDn: node
 * invert + link offset). The centerline, the section stations and the options' lengths share one horizontal unit; the
 * inverts and the section share one vertical unit. The bed is linear in chainage; an adverse reach warns and is
 * clamped flat only with `enforceMonotone`. Warnings are appended to `warnings`. Returns the profile or `{error}`.
 */
export function buildBurnProfile(input, options, warnings = []) {
  const opt = withDefaults(options),
    id = input.conduitId ?? "",
    fail = (why) => ({ error: "conduit '" + id + "': " + why }),
    line = input.centerline ?? [];
  if (line.length < 2) return fail("centerline needs at least 2 points");
  for (const p of line) if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return fail("centerline has a non-finite vertex");
  if (!Number.isFinite(input.zUp) || !Number.isFinite(input.zDn)) return fail("end inverts are not finite");
  const section = normalizeSection(input.section, opt, warnings);
  if (section.error) return fail(section.error);

  const step = opt.chainageStep;
  let stationCount = 1;
  for (let i = 1; i < line.length; i++) stationCount += step > 0 ? max(1, Math.ceil(hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) / step)) : 1;
  const offsets = corridorOffsets(section, opt);
  if (offsets.length < 2 || !Number.isFinite(stationCount) || stationCount * offsets.length > opt.maxCorridorVertices) return fail("corridor exceeds the preparation vertex budget; increase spacing");

  const centerline = densifyPolyline(line, step),
    chainage = polylineChainage(centerline),
    L = chainage[chainage.length - 1];
  if (!(L > 0)) return fail("centerline has zero length");

  let zDn = input.zDn;
  if (zDn > input.zUp) {
    if (opt.enforceMonotone) {
      warnings.push("conduit '" + id + "': adverse slope (" + g6(input.zUp) + " -> " + g6(input.zDn) + ") clamped flat");
      zDn = input.zUp;
    } else warnings.push("conduit '" + id + "': adverse slope, bed rises " + g6(input.zDn - input.zUp) + " from upstream to downstream");
  }
  const bedZ = chainage.map((c) => input.zUp + (zDn - input.zUp) * (c / L)),
    row = offsets.map((s) => relZAt(section, s)); // prismatic along the conduit
  return { conduitId: id, centerline, chainage, bedZ, offsets, relZ: chainage.map(() => row.slice()), section };
}

/** Bed elevation at `chainage`, clamped to the profile's ends. */
export const bedZAt = (p, chainage) => interpClamped(p.chainage, p.bedZ, chainage);

/**
 * Section elevation at (`chainage`, `offset`) — the value the burn writes: bilinear on the (chainage, offset)
 * lattice plus the bed. NaN outside the corridor's offsets.
 */
export function sectionZAt(p, chainage, offset) {
  if (!profileValid(p) || !Number.isFinite(offset)) return NaN;
  if (offset < p.offsets[0] || offset > p.offsets[p.offsets.length - 1]) return NaN;
  const n = p.chainage.length;
  let lo = 0,
    hi = 0,
    t = 0;
  if (chainage <= p.chainage[0]) lo = hi = 0;
  else if (chainage >= p.chainage[n - 1]) lo = hi = n - 1;
  else {
    hi = upperBound(p.chainage, chainage);
    lo = hi - 1;
    const dx = p.chainage[hi] - p.chainage[lo];
    t = dx > 0 ? (chainage - p.chainage[lo]) / dx : 0;
  }
  const zLo = interpAt(p.offsets, p.relZ[lo], offset),
    zHi = hi === lo ? zLo : interpAt(p.offsets, p.relZ[hi], offset);
  if (!Number.isFinite(zLo) || !Number.isFinite(zHi)) return NaN;
  return bedZAt(p, chainage) + zLo + t * (zHi - zLo);
}
