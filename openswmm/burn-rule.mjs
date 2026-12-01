/**
 * Channel burn-in, the per-pixel rule (the desktop's channelburn.cpp, CHANNEL_BURN_IN_PLAN §4.4): which corridor a
 * point is in, how far along and across, and what elevation it gets. Pure: no raster I/O, no engine, no DOM.
 *
 * A point is located by NEAREST-POINT projection onto each profile's centerline (single-valued everywhere, unlike
 * swept normals inside a tight bend), through a uniform hash grid whose cell covers the widest corridor. Where
 * corridors overlap the LOWEST section wins, ties going to the conduit ID that sorts first, so the result does not
 * depend on the order the profiles were built in.
 *
 * Frames: profiles, rule lengths and query points share one horizontal unit; profile elevations and the rule's
 * maxIncision share one vertical unit. Mixing a model in feet with a DEM in meters burns the channel 3.28x too deep,
 * so the conversion is one explicit step: toRasterFrame / toRasterRule convert profiles into the raster's units, or
 * burn-dem.mjs converts the DEM's values into the profiles' (rasterToProfileZ, as the desktop's export does).
 */
import { hypot, profileValid, sectionValid, sectionZAt, polylineChainage, burnDefaults } from "./burn-profile.mjs";

/** What the rule did to one pixel. */
export const BurnOutcome = Object.freeze({
  Outside: "outside", // no corridor covers it: the DEM stands
  Replaced: "replaced", // |s| <= R: the section overwrote the DEM
  Lowered: "lowered", // |s| > R: min(DEM, section) cut the DEM down
  Unchanged: "unchanged", // inside the corridor, but min() kept the DEM
  NoDataKept: "nodata", // no-data outside R: min() with NaN is undefined, so it stays no-data
});

const max = (a, b) => (a < b ? b : a),
  min = (a, b) => (b < a ? b : a),
  clamp = (v, lo, hi) => (v < lo ? lo : hi < v ? hi : v);
// max(|sMin|, |sMax|), or 0 without a valid section.
const profileExtent = (p) => (sectionValid(p?.section) ? max(Math.abs(p.section.sMin), Math.abs(p.section.sMax)) : 0);
// QRectF::contains: edges included, a null (zero-width or zero-height) rectangle contains nothing.
function contains(r, x, y) {
  if (!r) return false;
  let l = r.x,
    rt = r.x;
  if (r.w < 0) l += r.w;
  else rt += r.w;
  if (l === rt || x < l || x > rt) return false;
  let t = r.y,
    b = r.y;
  if (r.h < 0) t += r.h;
  else b += r.h;
  return !(t === b || y < t || y > b);
}

/**
 * The corridor index of `profiles` (BurnCorridorIndex::build): every non-degenerate centerline segment of each valid
 * profile, hashed on a grid of cell max(widest extent, mean segment length). `bounds` ({x, y, w, h}) is the segments'
 * box grown by the widest extent; `empty` when no segment was kept. The index copies what it needs.
 */
export function corridorIndex(profiles) {
  const extent = [],
    ax = [],
    ay = [],
    bx = [],
    by = [],
    chainageA = [],
    owner = [],
    first = [],
    last = [];
  let radius = 0,
    sum = 0;
  profiles.forEach((p, pi) => {
    const ext = profileExtent(p);
    extent.push(ext);
    if (!profileValid(p)) return;
    radius = max(radius, ext);
    const c = p.centerline;
    for (let i = 0; i + 1 < c.length; i++) {
      const len = hypot(c[i + 1][0] - c[i][0], c[i + 1][1] - c[i][1]);
      if (!(len > 0)) continue;
      sum += len;
      ax.push(c[i][0]);
      ay.push(c[i][1]);
      bx.push(c[i + 1][0]);
      by.push(c[i + 1][1]);
      chainageA.push(p.chainage[i]);
      owner.push(pi);
      first.push(i === 0 ? 1 : 0);
      last.push(i + 2 === c.length ? 1 : 0);
    }
  });
  const count = ax.length,
    P = profiles.length,
    index = {
      empty: count === 0,
      count,
      extent: Float64Array.from(extent),
      ax: Float64Array.from(ax),
      ay: Float64Array.from(ay),
      bx: Float64Array.from(bx),
      by: Float64Array.from(by),
      chainageA: Float64Array.from(chainageA),
      owner: Int32Array.from(owner),
      first: Uint8Array.from(first),
      last: Uint8Array.from(last),
      radius,
      cell: 0,
      bounds: null,
      grid: new Map(),
      // Per-query scratch: the nearest segment per profile, the profiles touched in first-seen order.
      query: 0,
      stamp: new Float64Array(P),
      bestD2: new Float64Array(P),
      bestSeg: new Int32Array(P),
      touched: new Int32Array(P),
    };
  if (!count) return index;
  // One cell covers the widest corridor, so a 3 x 3 neighborhood holds every segment that can claim a point.
  const cell = (index.cell = max(radius, max(sum / count, 1e-9)));
  let xMin = Infinity,
    yMin = Infinity,
    xMax = -Infinity,
    yMax = -Infinity;
  const cells = [];
  for (let si = 0; si < count; si++) {
    const sx0 = min(ax[si], bx[si]),
      sx1 = max(ax[si], bx[si]),
      sy0 = min(ay[si], by[si]),
      sy1 = max(ay[si], by[si]);
    xMin = min(xMin, sx0);
    xMax = max(xMax, sx1);
    yMin = min(yMin, sy0);
    yMax = max(yMax, sy1);
    cells.push(Math.floor(sx0 / cell), Math.floor(sx1 / cell), Math.floor(sy0 / cell), Math.floor(sy1 / cell));
  }
  let iMin = Infinity,
    iMax = -Infinity,
    jMin = Infinity,
    jMax = -Infinity;
  for (let k = 0; k < cells.length; k += 4) (iMin = Math.min(iMin, cells[k])), (iMax = Math.max(iMax, cells[k + 1])), (jMin = Math.min(jMin, cells[k + 2])), (jMax = Math.max(jMax, cells[k + 3]));
  const nj = jMax - jMin + 1;
  for (let si = 0; si < count; si++)
    for (let i = cells[4 * si]; i <= cells[4 * si + 1]; i++)
      for (let j = cells[4 * si + 2]; j <= cells[4 * si + 3]; j++) {
        const key = (i - iMin) * nj + (j - jMin),
          list = index.grid.get(key);
        if (list) list.push(si);
        else index.grid.set(key, [si]);
      }
  Object.assign(index, { iMin, iMax, jMin, jMax, nj, reach: Math.max(1, Math.ceil(radius / cell)) });
  const x0 = xMin - radius,
    y0 = yMin - radius;
  index.bounds = { x: x0, y: y0, w: xMax + radius - x0, h: yMax + radius - y0 };
  return index;
}

// The nearest segment of every profile near (x, y), squared distance included: fills the index's scratch and returns
// how many profiles it touched. Ties keep the first segment met (cells column by column, segments in index order).
function scan(ix, x, y) {
  if (ix.empty || !(ix.cell > 0) || !contains(ix.bounds, x, y)) return 0;
  const q = ++ix.query,
    ic = Math.floor(x / ix.cell),
    jc = Math.floor(y / ix.cell);
  let n = 0;
  for (let i = ic - ix.reach; i <= ic + ix.reach; i++) {
    if (i < ix.iMin || i > ix.iMax) continue;
    for (let j = jc - ix.reach; j <= jc + ix.reach; j++) {
      if (j < ix.jMin || j > ix.jMax) continue;
      const list = ix.grid.get((i - ix.iMin) * ix.nj + (j - ix.jMin));
      if (!list) continue;
      for (const si of list) {
        const ax = ix.ax[si],
          ay = ix.ay[si],
          dx = ix.bx[si] - ax,
          dy = ix.by[si] - ay,
          dot = (x - ax) * dx + (y - ay) * dy,
          length2 = dx * dx + dy * dy;
        // Flat caps: never extend burning past the conduit's ends.
        if ((ix.first[si] && dot < -1e-10) || (ix.last[si] && dot > length2 + 1e-10)) continue;
        const t = length2 > 0 ? clamp(dot / length2, 0, 1) : 0,
          qx = ax + dx * t,
          qy = ay + dy * t,
          d2 = (qx - x) * (qx - x) + (qy - y) * (qy - y),
          p = ix.owner[si];
        if (ix.stamp[p] === q) {
          if (ix.bestD2[p] <= d2) continue;
        } else {
          ix.stamp[p] = q;
          ix.touched[n++] = p;
        }
        ix.bestD2[p] = d2;
        ix.bestSeg[p] = si;
      }
    }
  }
  return n;
}
// The projection onto profile `p`'s nearest segment: [chainage, signed offset], or null outside its extent.
function projection(ix, p, x, y) {
  if (ix.bestD2[p] > ix.extent[p] * ix.extent[p]) return null;
  const si = ix.bestSeg[p],
    ax = ix.ax[si],
    ay = ix.ay[si],
    dx = ix.bx[si] - ax,
    dy = ix.by[si] - ay,
    l2 = dx * dx + dy * dy,
    len = Math.sqrt(l2),
    t = l2 > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1) : 0;
  // Positive to the RIGHT of the downstream direction (cross > 0 is left).
  const offset = len > 0 ? -(dx * (y - ay) - dy * (x - ax)) / len : 0;
  return [ix.chainageA[si] + t * len, offset];
}

/** Every profile whose corridor covers (x, y), one `{profile, chainage, offset}` each (profile: index into the index's profiles). */
export function projectAll(ix, x, y) {
  const out = [];
  for (let k = 0, n = scan(ix, x, y); k < n; k++) {
    const p = ix.touched[k],
      pr = projection(ix, p, x, y);
    if (pr) out.push({ profile: p, chainage: pr[0], offset: pr[1] });
  }
  return out;
}

/**
 * The section that claims (x, y) (bestBurnAt): over every covering corridor, the LOWEST section elevation, ties broken
 * on ascending conduit ID. `{profile, chainage, offset, z}` or null.
 */
export function bestBurnAt(ix, profiles, x, y) {
  let best = null;
  for (let k = 0, n = scan(ix, x, y); k < n; k++) {
    const p = ix.touched[k];
    if (p < 0 || p >= profiles.length) continue;
    const pr = projection(ix, p, x, y);
    if (!pr) continue;
    const z = sectionZAt(profiles[p], pr[0], pr[1]);
    if (!Number.isFinite(z)) continue;
    if (!best || z < best.z || (z === best.z && profiles[p].conduitId < profiles[best.profile].conduitId)) best = { profile: p, chainage: pr[0], offset: pr[1], z };
  }
  return best;
}

/**
 * The rule for one pixel (§4.4), in one unit system: `rule` `{forceHalfWidth (R), maxIncision}`. |s| <= R: the
 * section replaces the DEM, no-data included (the gap is bridged); beyond R: min(DEM, section), and no-data stays.
 * A positive maxIncision never cuts more than that below the DEM — against the DEM, not the bed, which the section
 * can never be below. `{outcome, z}` (z is the DEM's own value when nothing is written).
 */
export function burnPixel(zDem, demNoData, zSec, s, rule) {
  if (!Number.isFinite(zSec)) return { outcome: BurnOutcome.Outside, z: zDem };
  const forced = Math.abs(s) <= rule.forceHalfWidth;
  if (demNoData || !Number.isFinite(zDem)) return forced ? { outcome: BurnOutcome.Replaced, z: zSec } : { outcome: BurnOutcome.NoDataKept, z: zDem };
  let z = forced ? zSec : min(zDem, zSec);
  if (rule.maxIncision > 0) z = max(z, zDem - rule.maxIncision);
  if (z === zDem) return { outcome: BurnOutcome.Unchanged, z };
  return { outcome: forced ? BurnOutcome.Replaced : BurnOutcome.Lowered, z };
}

/**
 * A profile in the raster's frame: `rasterCenterline` is its centerline already in the raster's CRS (chainage is
 * recomputed from it, so the bed stays pinned to the right vertex); `hScale` multiplies offsets, section stations,
 * extent and banks; `vScale` multiplies the bed and relative elevations. Returns the copy or `{error}`.
 */
export function toRasterFrame(p, rasterCenterline, hScale, vScale) {
  if (!profileValid(p) || rasterCenterline.length !== p.centerline.length) return { error: "the profile and the raster centerline do not match" };
  if (!(hScale > 0) || !Number.isFinite(hScale) || !Number.isFinite(vScale)) return { error: "invalid unit conversion" };
  const s = p.section;
  return {
    conduitId: p.conduitId,
    centerline: rasterCenterline.map((q) => [q[0], q[1]]),
    chainage: polylineChainage(rasterCenterline),
    bedZ: p.bedZ.map((z) => z * vScale),
    offsets: p.offsets.map((o) => o * hScale),
    relZ: p.relZ.map((row) => row.map((z) => z * vScale)),
    section: { ...s, station: s.station.map((v) => v * hScale), relZ: s.relZ.map((z) => z * vScale), sMin: s.sMin * hScale, sMax: s.sMax * hScale, leftBank: s.leftBank * hScale, rightBank: s.rightBank * hScale },
  };
}

/** The rule in the raster's units: R × hScale, maxIncision × vScale. */
export const toRasterRule = (opt, hScale, vScale) => ({ forceHalfWidth: opt.forceHalfWidth * hScale, maxIncision: opt.maxIncision * vScale });

// SHA-256 (FIPS 180-4), synchronous so the fingerprint needs no promise and no secure context (crypto.subtle is
// asynchronous and absent from insecure origins).
const K256 = Uint32Array.from(
  "428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da 983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2"
    .split(" ")
    .map((h) => parseInt(h, 16)),
);
/** The SHA-256 digest of `bytes` (Uint8Array) as lowercase hex. */
export function sha256Hex(bytes) {
  const n = bytes.length,
    total = Math.ceil((n + 9) / 64) * 64,
    buf = new Uint8Array(total),
    dv = new DataView(buf.buffer),
    w = new Uint32Array(64),
    h = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19),
    rotr = (x, k) => (x >>> k) | (x << (32 - k));
  buf.set(bytes);
  buf[n] = 0x80;
  dv.setUint32(total - 8, Math.floor((n * 8) / 2 ** 32));
  dv.setUint32(total - 4, (n * 8) >>> 0);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + 4 * i);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15],
        b = w[i - 2];
      w[i] = w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0,
        t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [hh, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, "0")).join("");
}

/**
 * The burn's identity (burnFingerprint): the first 8 hex digits of SHA-256 over the DEM identity, `kind`, the options
 * and every profile's ID, centerline, bed, offsets and relative elevations — the desktop's byte stream field for field
 * (doubles and ints little-endian; mesh-only options at the desktop's defaults when absent). `kind` is
 * "dem-only-v1" because a DEM-only burn is not the desktop's mesh-domain surface ("domain-surface-v2"). Identical
 * inputs give an identical name; 8 digits can collide, so it does not replace a full identity check.
 */
export function burnFingerprint(demIdentity, options, profiles, kind = "dem-only-v1") {
  const opt = { ...burnDefaults(), ...options },
    enc = new TextEncoder(),
    parts = [];
  let size = 0;
  const push = (u8) => (parts.push(u8), (size += u8.length));
  const f64 = (v) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, v, true);
      push(b);
    },
    i32 = (v) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setInt32(0, v, true);
      push(b);
    };
  push(enc.encode(demIdentity));
  push(enc.encode(kind));
  f64(opt.forceHalfWidth);
  f64(opt.maxHalfWidth);
  i32(opt.clipToBanks ? 1 : 0);
  f64(opt.bankPad);
  f64(opt.chainageStep);
  f64(opt.lateralStep);
  i32(opt.stringCount);
  i32({ thalweg: 0, bankMidpoint: 1, stationZero: 2 }[opt.anchor] ?? 0);
  f64(opt.sectionBlend ?? 0);
  i32(opt.enforceMonotone ? 1 : 0);
  f64(opt.maxIncision);
  i32(opt.burnStreets ? 1 : 0);
  f64(opt.channelCellSize ?? 0);
  f64(opt.geometryTolerance ?? 0.05);
  i32((opt.removeBurnedFrom1D ?? true) ? 1 : 0);
  for (const p of profiles) {
    push(enc.encode(p.conduitId));
    i32(p.centerline.length);
    for (const [x, y] of p.centerline) f64(x), f64(y);
    for (const z of p.bedZ) f64(z);
    for (const s of p.offsets) f64(s);
    for (const row of p.relZ) for (const z of row) f64(z);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const u8 of parts) all.set(u8, at), (at += u8.length);
  return sha256Hex(all).slice(0, 8);
}
