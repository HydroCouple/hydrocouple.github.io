// Channel burn-in, DEM-only (burn-profile, burn-rule, burn-select, burn-dem, geotiff-write), ported from the desktop's
// tests: test_channelburnprofile.cpp (18 of 21: the three blending cases are not ported, blending is not),
// test_channelburn_rule.cpp (13), test_burnedrasterwriter.cpp (the in-memory cases: the burn, never raising, NoData,
// idempotence, the report, integer DEMs), test_channelburn_endtoend.cpp (5 of 6: no corridor lattice here) and
// test_channelburnselector.cpp (9 of 10: no ByQuery) on the desktop's own deck, tests/fixtures/channel_burn_creek.inp.
// One wasm engine serves every engine-backed case. Bit parity with the desktop's C++ is checked separately
// (workplans/openswmm-viz/m2d/burn/build.sh).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { meshNetwork } from "../mesh-adopt.mjs";
import { openRaster } from "../rasters.mjs";
import { demOf } from "../mesh-terrain.mjs";
import { burnDefaults, cosineDepthLadder, sectionFromWidths, sectionFromTransect, validateSection, normalizeSection, relZAt, corridorOffsets, densifyPolyline, polylineChainage, buildBurnProfile, bedZAt, sectionZAt, sectionValid, profileValid, profileLength } from "../burn-profile.mjs";
import { corridorIndex, projectAll, bestBurnAt, burnPixel, BurnOutcome, toRasterFrame, toRasterRule, burnFingerprint, sha256Hex } from "../burn-rule.mjs";
import { resolveBurnSet, prepareBurn } from "../burn-select.mjs";
import { burnDem, burnReport } from "../burn-dem.mjs";
import { writeGeoTiff } from "../geotiff-write.mjs";

const near = (a, b, tol, what = "") => assert.ok(Math.abs(a - b) <= tol, what + " " + a + " vs " + b + " (±" + tol + ")");
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// ---- the profile (test_channelburnprofile.cpp) -------------------------------------------------------------------

// Wetted area and top width of a piecewise-linear section at depth d (closed-form references).
function areaAtDepth(ns, d) {
  let a = 0;
  for (let i = 0; i + 1 < ns.station.length; i++) {
    const [x0, x1] = [ns.station[i], ns.station[i + 1]],
      [h0, h1] = [d - ns.relZ[i], d - ns.relZ[i + 1]];
    if (h0 <= 0 && h1 <= 0) continue;
    if (h0 >= 0 && h1 >= 0) {
      a += 0.5 * (h0 + h1) * (x1 - x0);
      continue;
    }
    const xc = x0 + (h0 / (h0 - h1)) * (x1 - x0);
    a += h0 > 0 ? 0.5 * h0 * (xc - x0) : 0.5 * h1 * (x1 - xc);
  }
  return a;
}
function topWidthAtDepth(ns, d) {
  let w = 0;
  for (let i = 0; i + 1 < ns.station.length; i++) {
    const [x0, x1] = [ns.station[i], ns.station[i + 1]],
      [h0, h1] = [d - ns.relZ[i], d - ns.relZ[i + 1]];
    if (h0 <= 0 && h1 <= 0) continue;
    if (h0 >= 0 && h1 >= 0) {
      w += x1 - x0;
      continue;
    }
    const xc = x0 + (h0 / (h0 - h1)) * (x1 - x0);
    w += h0 > 0 ? xc - x0 : x1 - xc;
  }
  return w;
}
const trapezoidWidths = (depths, b, z) => depths.map((d) => b + 2 * z * d);
const plainOptions = () => ({ ...burnDefaults(), forceHalfWidth: 2, clipToBanks: false, stringCount: 0, chainageStep: 1 });
const natural = () => ({ ...sectionFromWidths([], []), station: [0, 20, 30, 40, 100], elevation: [110, 102, 100, 103, 112], leftBank: 20, rightBank: 40 });

test("profile: a trapezoid from widths reproduces the closed-form area and top width", () => {
  const [b, z, yFull] = [4, 2, 3],
    depths = range(25, (i) => (yFull * i) / 24),
    g = sectionFromWidths(depths, trapezoidWidths(depths, b, z));
  assert.equal(validateSection(g), "");
  const ns = normalizeSection(g, plainOptions());
  assert.ok(sectionValid(ns), ns.error);
  for (let i = 1; i <= 10; i++) {
    const d = (yFull * i) / 10;
    near(areaAtDepth(ns, d), (b + z * d) * d, 1e-9 * (b + z * d) * d, "area");
    near(topWidthAtDepth(ns, d), b + 2 * z * d, 1e-9 * (b + 2 * z * d), "top width");
  }
});

test("profile: a triangle and a cosine-laddered parabola reproduce the closed-form area", () => {
  const depths = range(41, (i) => (2 * i) / 40),
    tri = normalizeSection(
      sectionFromWidths(
        depths,
        depths.map((d) => 2 * 1.5 * d),
      ),
      plainOptions(),
    );
  assert.ok(sectionValid(tri));
  for (let i = 1; i <= 10; i++) near(areaAtDepth(tri, (2 * i) / 10), 1.5 * ((2 * i) / 10) ** 2, 1e-9 * 1.5 * ((2 * i) / 10) ** 2, "triangle");
  // Width changes fastest at the invert, so the ladder must be cosine-spaced.
  const cd = cosineDepthLadder(2, 64),
    para = normalizeSection(
      sectionFromWidths(
        cd,
        cd.map((d) => 3 * Math.sqrt(d)),
      ),
      plainOptions(),
    );
  assert.ok(sectionValid(para));
  for (let i = 3; i <= 10; i++) {
    const d = (2 * i) / 10,
      exact = (2 / 3) * (3 * Math.sqrt(d)) * d;
    near(areaAtDepth(para, d), exact, 2e-3 * exact, "parabola");
  }
});

test("profile: a constant width keeps its toe and crest with a bounded wall batter", () => {
  const g = sectionFromWidths([0, 0.5, 1, 2], [6, 6, 6, 6]);
  assert.equal(validateSection(g), "");
  assert.equal(g.station.length, 4);
  const ns = normalizeSection(g, plainOptions());
  assert.ok(sectionValid(ns));
  near(ns.sMin, -3.006, 1e-12);
  near(ns.sMax, 3.006, 1e-12);
  near(relZAt(ns, 0), 0, 1e-12);
  near(relZAt(ns, -3), 0, 1e-12);
  assert.equal(relZAt(ns, ns.sMin), 2);
  assert.equal(relZAt(ns, ns.sMax), 2);
  for (const d of [0.1, 0.5, 1, 2]) near(areaAtDepth(ns, d), 6 * d, 0.00101 * 6 * d);
  assert.ok(Number.isNaN(relZAt(ns, 3.5)));
});

test("profile: transect modifiers apply to a copy in the GUI's spelling", () => {
  const st = [0, 10, 12, 14, 24],
    el = [805, 800, 798, 800, 805],
    g = sectionFromTransect(st, el, 10, 14, 0.05, 0.03, 0.06, 2, -798);
  assert.equal(validateSection(g), "");
  assert.deepEqual([g.station[0], g.station.at(-1), g.elevation[0], g.leftBank, g.rightBank], [0, 48, 7, 20, 28]);
  assert.deepEqual([st[1], el[1]], [10, 800], "the caller's arrays are untouched");
});

test("profile: validation refuses stations that are not ascending", () => {
  assert.notEqual(validateSection({ ...sectionFromWidths([], []), station: [0, 5, 4], elevation: [2, 0, 2] }), "");
});

test("profile: the thalweg anchor is the midpoint of a flat bed", () => {
  const depths = [0, 1, 2],
    ns = normalizeSection(sectionFromWidths(depths, trapezoidWidths(depths, 4, 2)), { ...plainOptions(), anchor: "thalweg" });
  assert.ok(sectionValid(ns));
  near(relZAt(ns, 0), 0, 1e-12);
  near(ns.sMin, -ns.sMax, 1e-12);
});

test("profile: the thalweg anchor shifts an off-center natural channel", () => {
  const ns = normalizeSection(natural(), plainOptions());
  assert.ok(sectionValid(ns));
  near(relZAt(ns, 0), 0, 1e-12);
  near(ns.station[0], -30, 1e-12);
  near(ns.station.at(-1), 70, 1e-12);
  near(ns.leftBank, -10, 1e-12);
  near(ns.rightBank, 10, 1e-12);
  near(relZAt(ns, -10), 2, 1e-12);
});

test("profile: a bank-midpoint anchor without banks falls back to the thalweg with a warning", () => {
  const warnings = [],
    ns = normalizeSection({ ...sectionFromWidths([], []), station: [0, 10, 20], elevation: [5, 0, 5] }, { ...plainOptions(), anchor: "bankMidpoint" }, warnings);
  assert.ok(sectionValid(ns));
  assert.equal(warnings.length, 1);
  near(relZAt(ns, 0), 0, 1e-12);
});

test("profile: clipToBanks stops the corridor at the bank stations (and bankPad beyond them)", () => {
  const ns = normalizeSection(natural(), { ...plainOptions(), clipToBanks: true });
  assert.ok(sectionValid(ns));
  near(ns.sMin, -10, 1e-12);
  near(ns.sMax, 10, 1e-12);
  assert.ok(Number.isNaN(relZAt(ns, -30)), "the floodplain is out of the burn");
  const padded = normalizeSection(natural(), { ...plainOptions(), clipToBanks: true, bankPad: 5 });
  near(padded.sMin, -15, 1e-12);
  near(padded.sMax, 15, 1e-12);
});

test("profile: maxHalfWidth caps the corridor", () => {
  const ns = normalizeSection({ ...natural(), leftBank: NaN, rightBank: NaN }, { ...plainOptions(), maxHalfWidth: 5 });
  assert.ok(sectionValid(ns));
  near(ns.sMin, -5, 1e-12);
  near(ns.sMax, 5, 1e-12);
});

test("profile: a forced half width wider than the section warns", () => {
  const warnings = [],
    ns = normalizeSection({ ...sectionFromWidths([], []), station: [-1, 0, 1], elevation: [1, 0, 1] }, { ...plainOptions(), forceHalfWidth: 25 }, warnings);
  assert.ok(sectionValid(ns));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /forceHalfWidth/);
});

test("profile: corridor offsets are ascending, unique and inside the extent", () => {
  const opt = { ...plainOptions(), forceHalfWidth: 4, stringCount: 2 },
    ns = normalizeSection(natural(), opt),
    off = corridorOffsets(ns, opt);
  assert.ok(off.length >= 7);
  for (let i = 1; i < off.length; i++) assert.ok(off[i] > off[i - 1]);
  near(off[0], ns.sMin, 1e-12);
  near(off.at(-1), ns.sMax, 1e-12);
  for (const s of [0, -4, 4, -10, 10]) assert.ok(off.includes(s), "offset " + s);
});

test("profile: lateralStep is a maximum gap, not a spacing", () => {
  const opt = { ...plainOptions(), forceHalfWidth: 5, lateralStep: 7 },
    off = corridorOffsets(normalizeSection({ ...sectionFromWidths([], []), station: [-50, 0, 50], elevation: [10, 0, 10] }, opt), opt);
  assert.ok(off.length >= 2);
  for (let i = 1; i < off.length; i++) assert.ok(off[i] - off[i - 1] <= 7 + 1e-9);
});

test("profile: the bed is linear in chainage between the end inverts", () => {
  const depths = [0, 1, 2],
    warnings = [],
    p = buildBurnProfile({ conduitId: "C1", centerline: [[0, 0], [100, 0]], zUp: 10, zDn: 8, section: sectionFromWidths(depths, trapezoidWidths(depths, 4, 2)) }, { ...plainOptions(), chainageStep: 5 }, warnings);
  assert.ok(profileValid(p), p.error);
  assert.deepEqual(warnings, []);
  near(profileLength(p), 100, 1e-9);
  assert.equal(p.chainage.length, 21);
  near(bedZAt(p, 0), 10, 1e-12);
  near(bedZAt(p, 50), 9, 1e-12);
  near(bedZAt(p, 100), 8, 1e-12);
  near(sectionZAt(p, 50, 0), 9, 1e-12, "the thalweg is the bed");
  near(sectionZAt(p, 50, 6), 11, 1e-12, "the bank, b/2 + z·y = 2 + 4");
  assert.ok(Number.isNaN(sectionZAt(p, 50, 99)), "outside the extent");
});

test("profile: an adverse slope warns, and is clamped only on request", () => {
  const depths = [0, 1],
    input = { conduitId: "C2", centerline: [[0, 0], [50, 0]], zUp: 8, zDn: 9, section: sectionFromWidths(depths, trapezoidWidths(depths, 2, 1)) },
    warnings = [];
  let p = buildBurnProfile(input, { ...plainOptions(), chainageStep: 10 }, warnings);
  assert.ok(profileValid(p));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /adverse/);
  near(bedZAt(p, 50), 9, 1e-12, "the authored geometry stands");
  p = buildBurnProfile(input, { ...plainOptions(), chainageStep: 10, enforceMonotone: true }, []);
  near(bedZAt(p, 50), 8, 1e-12, "clamped flat");
  near(bedZAt(p, 0), 8, 1e-12);
});

test("profile: densifying keeps the original vertices and respects the step", () => {
  const path = [
      [0, 0],
      [3, 0],
      [3, 4],
    ],
    d = densifyPolyline(path, 1);
  assert.ok(d.length >= 8);
  assert.deepEqual([d[0], d.at(-1)], [path[0], path[2]]);
  assert.ok(d.some((q) => q[0] === 3 && q[1] === 0));
  const ch = polylineChainage(d);
  for (let i = 1; i < ch.length; i++) assert.ok(ch[i] - ch[i - 1] <= 1 + 1e-9);
  near(ch.at(-1), 7, 1e-9);
});

test("profile: degenerate input is refused", () => {
  assert.ok(buildBurnProfile({ centerline: [[0, 0]] }, plainOptions()).error);
  const depths = [0, 1],
    zero = buildBurnProfile({ centerline: [[1, 1], [1, 1]], zUp: 0, zDn: 0, section: sectionFromWidths(depths, trapezoidWidths(depths, 2, 1)) }, plainOptions());
  assert.match(zero.error, /zero length/);
});

test("profile: authored irregular break points survive automatic resolution; the vertex budget refuses", () => {
  const input = { conduitId: "compound", centerline: [[0, 0], [10000, 0]], zUp: 0, zDn: 0, section: sectionFromTransect([-5, -4, -3, 0, 3, 4, 5], [5, 1, 4, 0, 4, 1, 5], -5, 5, 0.04, 0.03, 0.04) },
    opt = { ...burnDefaults(), chainageStep: 0, clipToBanks: false },
    p = buildBurnProfile(input, opt);
  assert.ok(profileValid(p));
  assert.equal(p.centerline.length, 2);
  near(sectionZAt(p, 5000, -4), 1, 1e-12);
  near(sectionZAt(p, 5000, 4), 1, 1e-12);
  assert.match(buildBurnProfile(input, { ...opt, chainageStep: 1e-9 }).error, /budget/);
});

// ---- the rule (test_channelburn_rule.cpp) ------------------------------------------------------------------------

const ruleOptions = () => ({ ...burnDefaults(), forceHalfWidth: 2, clipToBanks: false, maxHalfWidth: 10, stringCount: 1, chainageStep: 1 });
const widths44 = (k) => ({ depths: [0, 1, 2], widths: [0, 1, 2].map((y) => 4 + k * y) });
function straightChannel(id, len, zUp, drop, opt = ruleOptions()) {
  const { depths, widths } = widths44(4); // b = 4, side slope 2
  return buildBurnProfile({ conduitId: id, centerline: [[0, 0], [len, 0]], zUp, zDn: zUp - drop, section: sectionFromWidths(depths, widths) }, opt);
}
// A DEM sampled on a grid of points (not pixel centers), so the invariants can be checked point by point.
const grid = (v) => ({ x0: -5, y0: -12, step: 1, nx: 40, ny: 25, z: new Array(40 * 25).fill(v) });
const at = (g, i, j) => [g.x0 + i * g.step, g.y0 + j * g.step];
function burnGrid(g, profiles, rule) {
  const idx = corridorIndex(profiles),
    c = { replaced: 0, lowered: 0, unchanged: 0, noData: 0, outside: 0 };
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const hit = bestBurnAt(idx, profiles, ...at(g, i, j));
      if (!hit) {
        c.outside++;
        continue;
      }
      const k = j * g.nx + i,
        r = burnPixel(g.z[k], Number.isNaN(g.z[k]), hit.z, hit.offset, rule);
      if (r.outcome === BurnOutcome.Replaced) (g.z[k] = r.z), c.replaced++;
      else if (r.outcome === BurnOutcome.Lowered) (g.z[k] = r.z), c.lowered++;
      else if (r.outcome === BurnOutcome.Unchanged) c.unchanged++;
      else if (r.outcome === BurnOutcome.NoDataKept) c.noData++;
      else c.outside++;
    }
  return c;
}

test("rule: the offset is positive to the right of the flow direction", () => {
  const ps = [straightChannel("C1", 20, 10, 1)],
    idx = corridorIndex(ps);
  assert.ok(profileValid(ps[0]));
  let hits = projectAll(idx, 10, -3); // flowing east, right is south
  assert.equal(hits.length, 1);
  near(hits[0].offset, 3, 1e-9);
  near(hits[0].chainage, 10, 1e-9);
  hits = projectAll(idx, 10, 3);
  near(hits[0].offset, -3, 1e-9);
});

test("rule: projection is single-valued inside a tight bend", () => {
  const { depths, widths } = widths44(4),
    p = buildBurnProfile({ conduitId: "BEND", centerline: [[0, 20], [0, 0], [20, 0]], zUp: 10, zDn: 9, section: sectionFromWidths(depths, widths) }, { ...ruleOptions(), chainageStep: 0.5 }),
    idx = corridorIndex([p]);
  assert.ok(profileValid(p));
  for (let x = -6; x <= 26; x += 0.25)
    for (let y = -6; y <= 26; y += 0.25) {
      const hits = projectAll(idx, x, y);
      assert.ok(hits.length <= 1, "multi-valued at " + x + "," + y);
      if (!hits.length) continue;
      assert.ok(Math.abs(hits[0].offset) <= p.section.sMax + 1e-9);
      assert.ok(hits[0].chainage >= -1e-9 && hits[0].chainage <= profileLength(p) + 1e-9);
    }
});

test("rule: never raises a pixel outside the forced corridor", () => {
  const ps = [straightChannel("C1", 30, 10, 1)],
    rule = { forceHalfWidth: 2, maxIncision: 0 },
    g = grid(5), // far BELOW the bed
    before = g.z.slice();
  burnGrid(g, ps, rule);
  const idx = corridorIndex(ps);
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const hit = bestBurnAt(idx, ps, ...at(g, i, j));
      if (hit && Math.abs(hit.offset) > rule.forceHalfWidth) assert.ok(g.z[j * g.nx + i] <= before[j * g.nx + i] + 1e-12, "raised at offset " + hit.offset);
    }
});

test("rule: inside the forced corridor the section wins even when it raises", () => {
  const ps = [straightChannel("C1", 30, 10, 1)];
  assert.ok(burnGrid(grid(5), ps, { forceHalfWidth: 2, maxIncision: 0 }).replaced > 0);
  const hit = bestBurnAt(corridorIndex(ps), ps, 10, 0);
  near(hit.z, 10 - 10 / 30, 1e-9);
  assert.ok(hit.z > 5);
});

test("rule: the burn is idempotent", () => {
  const ps = [straightChannel("C1", 30, 10, 1)],
    rule = { forceHalfWidth: 2, maxIncision: 0 },
    g = grid(9); // straddles the bed: both rules fire
  burnGrid(g, ps, rule);
  const once = g.z.slice();
  burnGrid(g, ps, rule);
  assert.deepEqual(g.z, once);
});

test("rule: the result does not depend on the conduit order", () => {
  const { depths, widths } = widths44(4),
    north = buildBurnProfile({ conduitId: "B_north", centerline: [[10, -10], [10, 10]], zUp: 9, zDn: 8, section: sectionFromWidths(depths, widths) }, ruleOptions()),
    forward = [straightChannel("A_east", 30, 10, 1), north],
    rule = { forceHalfWidth: 2, maxIncision: 0 },
    [a, b] = [grid(9.5), grid(9.5)];
  burnGrid(a, forward, rule);
  burnGrid(b, [forward[1], forward[0]], rule);
  assert.deepEqual(a.z, b.z);
});

test("rule: a confluence takes the lowest section", () => {
  const { depths, widths } = widths44(4),
    deep = buildBurnProfile({ conduitId: "B_north", centerline: [[10, -10], [10, 10]], zUp: 4, zDn: 3, section: sectionFromWidths(depths, widths) }, ruleOptions()),
    ps = [straightChannel("A_east", 30, 10, 1), deep],
    hit = bestBurnAt(corridorIndex(ps), ps, 10, 0);
  assert.equal(ps[hit.profile].conduitId, "B_north");
  assert.ok(hit.z < 5);
});

test("rule: an exact tie goes to the conduit ID that sorts first, whatever the order", () => {
  // Two identical crossing channels: at (10.5, 0.5) both sections are at the same elevation.
  const { depths, widths } = widths44(4),
    make = (id, line) => buildBurnProfile({ conduitId: id, centerline: line, zUp: 10, zDn: 9, section: sectionFromWidths(depths, widths) }, ruleOptions()),
    b = make("B_north", [[10, -10], [10, 10]]),
    a = make("A_east", [[0, 0], [20, 0]]);
  for (const ps of [
    [b, a],
    [a, b],
  ]) {
    const idx = corridorIndex(ps),
      both = projectAll(idx, 10.5, 0.5).map((h) => sectionZAt(ps[h.profile], h.chainage, h.offset));
    assert.equal(both.length, 2);
    assert.equal(both[0], both[1], "a real tie");
    assert.equal(ps[bestBurnAt(idx, ps, 10.5, 0.5).profile].conduitId, "A_east");
  }
});

test("rule: no-data is bridged inside R and kept outside it", () => {
  const rule = { forceHalfWidth: 2, maxIncision: 0 };
  assert.deepEqual(burnPixel(NaN, true, 7, 1, rule), { outcome: BurnOutcome.Replaced, z: 7 });
  assert.equal(burnPixel(NaN, true, 7, 5, rule).outcome, BurnOutcome.NoDataKept);
  assert.equal(burnPixel(NaN, false, 7, 5, rule).outcome, BurnOutcome.NoDataKept, "a non-finite value is no-data without a flag");
  assert.equal(burnPixel(-9999, true, 7, 1, { ...rule, maxIncision: 0.5 }).z, 7, "the incision limit is inert over no-data");
});

test("rule: maxIncision clamps against the DEM, not the bed", () => {
  assert.deepEqual(burnPixel(10, false, 4, 0, { forceHalfWidth: 2, maxIncision: 0.5 }), { outcome: BurnOutcome.Replaced, z: 9.5 });
  assert.deepEqual(burnPixel(10, false, 4, 0, { forceHalfWidth: 2, maxIncision: 0 }), { outcome: BurnOutcome.Replaced, z: 4 });
  assert.deepEqual(burnPixel(10, false, 4, 5, { forceHalfWidth: 2, maxIncision: 0.5 }), { outcome: BurnOutcome.Lowered, z: 9.5 });
});

test("rule: outside the corridor the DEM stands", () => {
  const g = grid(9),
    before = g.z.slice();
  burnGrid(g, [straightChannel("C1", 30, 10, 1)], { forceHalfWidth: 2, maxIncision: 0 });
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) if (Math.abs(at(g, i, j)[1]) > 10.5) assert.equal(g.z[j * g.nx + i], before[j * g.nx + i]);
});

test("rule: the raster frame converts both units (the 3.28x trap)", () => {
  // A model in feet over a DEM whose horizontal CRS and vertical unit are meters.
  const ft = straightChannel("C1", 30, 32.808399, 3.2808399),
    k = 0.3048,
    m = toRasterFrame(
      ft,
      ft.centerline.map(([x, y]) => [x * k, y * k]),
      k,
      k,
    );
  assert.ok(profileValid(m));
  near(profileLength(m), profileLength(ft) * k, 1e-9);
  near(m.bedZ[0], 10, 1e-6);
  near(m.bedZ.at(-1), 9, 1e-6);
  near(m.section.sMax, ft.section.sMax * k, 1e-12);
  near(m.offsets.at(-1), ft.offsets.at(-1) * k, 1e-12);
  const zFt = sectionZAt(ft, profileLength(ft) / 2, ft.section.sMax),
    zM = sectionZAt(m, profileLength(m) / 2, m.section.sMax);
  assert.ok(Number.isFinite(zFt) && Number.isFinite(zM));
  near(zM, zFt * k, 1e-9);
  assert.ok(toRasterFrame(ft, ft.centerline.slice(1), k, k).error, "a centerline of another length is refused");
  assert.ok(toRasterFrame(ft, ft.centerline, 0, k).error);
});

test("rule: the raster rule converts both lengths", () => {
  const r = toRasterRule({ ...ruleOptions(), forceHalfWidth: 2, maxIncision: 1 }, 0.3048, 0.3048);
  near(r.forceHalfWidth, 0.6096, 1e-12);
  near(r.maxIncision, 0.3048, 1e-12);
  // A shared horizontal frame with a vertical conversion: R stays, maxIncision converts.
  const v = toRasterRule({ ...ruleOptions(), forceHalfWidth: 2, maxIncision: 1 }, 1, 0.3048);
  assert.deepEqual([v.forceHalfWidth, v.maxIncision], [2, 0.3048]);
});

test("rule: the fingerprint is stable and sensitive", () => {
  const ps = [straightChannel("C1", 30, 10, 1)],
    o = ruleOptions(),
    a = burnFingerprint("dem.tif|123|456", o, ps);
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(a, burnFingerprint("dem.tif|123|456", o, ps));
  assert.notEqual(a, burnFingerprint("dem.tif|123|456", { ...o, forceHalfWidth: 2.5 }, ps));
  assert.notEqual(a, burnFingerprint("dem.tif|999|456", o, ps));
  assert.notEqual(a, burnFingerprint("dem.tif|123|456", o, [straightChannel("C1", 30, 10.5, 1)]));
  assert.notEqual(a, burnFingerprint("dem.tif|123|456", o, ps, "domain-surface-v2"), "a DEM-only burn is not the desktop's mesh surface");
});

test("rule: the SHA-256 behind the fingerprint is SHA-256", () => {
  for (const bytes of [new Uint8Array(0), new TextEncoder().encode("abc"), new Uint8Array(55), new Uint8Array(56), new Uint8Array(64), new Uint8Array(randomBytes(100_003))])
    assert.equal(sha256Hex(bytes), createHash("sha256").update(bytes).digest("hex"), bytes.length + " bytes");
});

// ---- the burned DEM (test_burnedrasterwriter.cpp, in memory) ------------------------------------------------------

// The desktop's makeFlatDem: 80 × 60 one-meter pixels from (-10, 30), -9999 where pixel centers fall in x 20..26, y -6..0.
function flatDem(z = 9, type = Float32Array) {
  const [w, h] = [80, 60],
    values = new type(w * h);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const [x, y] = [-10 + c + 0.5, 30 - r - 0.5];
      values[r * w + c] = type === Float32Array && x >= 20 && x <= 26 && y >= -6 && y <= 0 ? -9999 : z;
    }
  return { width: w, height: h, origin: [-10, 30], resolution: [1, -1], values, nodata: type === Float32Array ? -9999 : null };
}
const sample = (dem, x, y) => {
  const v = dem.values[Math.floor((y - dem.origin[1]) / dem.resolution[1]) * dem.width + Math.floor((x - dem.origin[0]) / dem.resolution[0])];
  return v === dem.nodata ? NaN : v;
};
function channel(id, zUp, zDn, x0, x1) {
  const { depths, widths } = widths44(4);
  return buildBurnProfile({ conduitId: id, centerline: [[x0, 0], [x1, 0]], zUp, zDn, section: sectionFromWidths(depths, widths) }, { ...burnDefaults(), forceHalfWidth: 2, clipToBanks: false, maxHalfWidth: 8, stringCount: 1, chainageStep: 0.5 });
}

test("dem: burns the corridor and leaves the source alone", () => {
  const dem = flatDem(),
    before = dem.values.slice(),
    { dem: out, stats } = burnDem(dem, [channel("CREEK1", 8, 7, 0, 50)], { forceHalfWidth: 2 });
  assert.deepEqual(dem.values, before, "the source is never edited");
  assert.ok(out.values instanceof Float64Array && out.values !== dem.values);
  assert.ok(stats.pixelsReplaced > 0 && stats.pixelsLowered > 0 && stats.maxIncision > 0);
  assert.deepEqual(
    stats.perConduit.map((c) => c.conduitId),
    ["CREEK1"],
  );
  // Pixel centers at X.5: chainage 25.5 gives the bed 8 - 25.5/50 = 7.49, |offset| 0.5 is on the flat bed.
  near(sample(out, 25.5, 0.5), 7.49, 1e-4);
  near(sample(out, 25.5, 6.5), 9, 1e-4, "the bank (9.49) is above the DEM: min() keeps it");
  near(sample(out, 25.5, 20.5), 9, 1e-4, "well outside the corridor");
});

test("dem: flat caps — nothing burns past the ends of a centerline on its own vertices", () => {
  // As the desktop, only the end segments carry the cap: on a densified centerline (chainageStep > 0) the next
  // segment's end vertex still claims points just past the end. Preparation (prepareBurn) uses the vertices.
  const { depths, widths } = widths44(4),
    p = buildBurnProfile({ conduitId: "C", centerline: [[0, 0], [50, 0]], zUp: 8, zDn: 7, section: sectionFromWidths(depths, widths) }, { ...burnDefaults(), forceHalfWidth: 2, clipToBanks: false }),
    out = burnDem(flatDem(), [p], { forceHalfWidth: 2 }).dem;
  assert.equal(sample(out, -0.5, 0.5), 9);
  assert.equal(sample(out, 50.5, -0.5), 9);
  near(sample(out, 0.5, 0.5), 8 - 0.5 / 50, 1e-12, "the first pixel inside is burned");
});

test("dem: the tiled pass equals a full pass, tile edges included", () => {
  // 600 × 300 pixels (3 × 2 tiles of 256). A north-south channel whose corridor starts 0.2 pixel right of column 255
  // (its first covered pixel center is in the first tile column) and an east-west one across the row boundary at 256.
  const [w, h] = [600, 300],
    dem = { width: w, height: h, origin: [0, 0], resolution: [1, -1], values: new Float32Array(w * h).fill(12), nodata: -9999 }, // above every bank: each covered pixel is lowered
    { depths, widths } = widths44(4),
    make = (id, line, zUp, zDn) => buildBurnProfile({ conduitId: id, centerline: line, zUp, zDn, section: sectionFromWidths(depths, widths) }, { ...burnDefaults(), forceHalfWidth: 2, clipToBanks: false }),
    ps = [
      make("NS", [
        [261.2, -20],
        [261.2, -280],
      ], 8, 7),
      make("EW", [
        [300, -255.7],
        [580, -255.7],
      ], 8.5, 7.5),
    ],
    tiled = burnDem(dem, ps, { forceHalfWidth: 2 }).dem.values,
    full = Float64Array.from(dem.values),
    idx = corridorIndex(ps);
  assert.equal(ps[0].section.sMax, 6);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const hit = bestBurnAt(idx, ps, c + 0.5, -(r + 0.5));
      if (!hit) continue;
      const res = burnPixel(full[r * w + c], false, hit.z, hit.offset, { forceHalfWidth: 2, maxIncision: 0 });
      if (res.outcome === BurnOutcome.Replaced || res.outcome === BurnOutcome.Lowered) full[r * w + c] = res.z;
    }
  assert.notEqual(full[100 * w + 255], 12, "the corridor reaches the first tile column");
  assert.deepEqual(tiled, full);
});

test("dem: never raises outside R; no-data is filled inside R and kept outside it", () => {
  const dem = flatDem(),
    ps = [channel("CREEK1", 8, 7, 0, 50)],
    { dem: out, stats } = burnDem(dem, ps, { forceHalfWidth: 2 }),
    idx = corridorIndex(ps);
  let raised = 0,
    filled = 0,
    kept = 0,
    keptInCorridor = 0;
  for (let r = 0; r < dem.height; r++)
    for (let c = 0; c < dem.width; c++) {
      const k = r * dem.width + c,
        hit = bestBurnAt(idx, ps, -10 + c + 0.5, 30 - r - 0.5),
        forced = !!hit && Math.abs(hit.offset) <= 2;
      if (dem.values[k] === -9999) {
        if (forced) assert.notEqual(out.values[k], -9999), filled++;
        else assert.equal(out.values[k], -9999), kept++, (keptInCorridor += hit ? 1 : 0);
      } else if (!forced && out.values[k] > dem.values[k] + 1e-9) raised++;
    }
  assert.equal(raised, 0);
  assert.ok(filled > 0 && kept > 0);
  assert.equal(stats.pixelsNoData, keptInCorridor, "the no-data value is counted as no-data, never as an elevation");
  assert.ok(keptInCorridor > 0);
});

test("dem: burning a burned DEM changes nothing", () => {
  const ps = [channel("CREEK1", 8, 7, 0, 50)],
    once = burnDem(flatDem(), ps, { forceHalfWidth: 2 }),
    twice = burnDem(once.dem, ps, { forceHalfWidth: 2 });
  assert.deepEqual(twice.dem.values, once.dem.values);
  assert.ok(twice.stats.maxIncision < 1e-5);
  assert.ok(once.stats.maxIncision > 0.1);
});

test("dem: the report names the units and has one row per conduit", () => {
  const ps = [channel("CREEK1", 8, 7, 0, 50), channel("CREEK2", 8.5, 8.2, 5, 40)],
    { report, stats } = burnDem(flatDem(), ps, { forceHalfWidth: 2, source: "flat_dem.tif", burned: "flat_dem_burned.tif", units: "model ft; raster m; vScale 0.3048", notes: ["conduit 'X': adverse, slope"] }),
    lines = report.trim().split("\n");
  assert.ok(lines.includes("# units,model ft; raster m; vScale 0.3048"));
  assert.ok(lines.includes("# source DEM,flat_dem.tif") && lines.includes("# burned DEM,flat_dem_burned.tif"));
  assert.ok(lines.includes("# replacement,conduit 'X': adverse; slope"), "notes keep one CSV field");
  assert.ok(lines.includes("# pixels replaced," + stats.pixelsReplaced + ",lowered," + stats.pixelsLowered + ",unchanged," + stats.pixelsUnchanged + ",nodata," + stats.pixelsNoData));
  const header = lines.indexOf("conduit,length,z_up,z_dn,slope,extent_left,extent_right,n_left,n_channel,n_right,pixels_replaced,pixels_lowered,pixels_unchanged,pixels_nodata,max_incision");
  assert.ok(header > 0);
  assert.deepEqual(
    lines.slice(header + 1).map((l) => l.split(",")[0]),
    ["CREEK1", "CREEK2"],
  );
  const row = lines[header + 1].split(",");
  assert.deepEqual(row.slice(0, 10), ["CREEK1", "50", "8", "7", "0.02", "-6", "6", "nan", "nan", "nan"], "six significant digits, as the desktop's text stream");
  assert.equal(Number(row[10]), stats.perConduit[0].replaced);
});

test("dem: an integer DEM is promoted to floating point", () => {
  const dem = flatDem(9, Int16Array),
    ps = [channel("CREEK1", 8, 7, 0, 50)],
    out = burnDem(dem, ps, { forceHalfWidth: 2 }).dem;
  assert.ok(out.values instanceof Float64Array);
  near(sample(out, 20.5, 0.5), bestBurnAt(corridorIndex(ps), ps, 20.5, 0.5).z, 1e-10);
});

test("dem: the report names the burned DEM it is given; refusals", () => {
  const ps = [channel("CREEK1", 8, 7, 0, 50)],
    { stats } = burnDem(flatDem(), ps, { forceHalfWidth: 2 }),
    text = burnReport(ps, stats, { source: "dem.tif", burned: "published-channel.tif" });
  assert.match(text, /^# burned DEM,published-channel\.tif$/m);
  assert.equal(burnDem(flatDem(), []).error, "burn: no conduits selected");
  assert.equal(burnDem(flatDem(), [{ ...ps[0], chainage: [0] }]).error, "burn: the selected conduits produced no corridor");
  assert.equal(burnDem({ ...flatDem(), resolution: [0, -1] }, ps).error, "burn: source geotransform is degenerate");
  assert.equal(burnDem(flatDem(), ps, { rasterToProfileZ: 0 }).error, "burn: invalid vertical unit conversion");
});

test("dem: values are converted into the profiles' vertical unit and back (rasterToProfileZ)", () => {
  // Profiles in feet over a DEM in meters at 9 m: the bed (8 → 7 ft) is far below, so the forced strip is the bed in
  // meters — and the wrong direction would cut it 3.28 x 3.28 too deep.
  const ps = [channel("CREEK1", 8, 7, 0, 50)],
    right = burnDem(flatDem(), ps, { forceHalfWidth: 2, rasterToProfileZ: 1 / 0.3048 }).dem,
    wrong = burnDem(flatDem(), ps, { forceHalfWidth: 2, rasterToProfileZ: 0.3048 }).dem;
  near(sample(right, 25.5, 0.5), 7.49 * 0.3048, 1e-9);
  near(sample(wrong, 25.5, 0.5), 7.49 / 0.3048, 1e-9);
  const limited = burnDem(flatDem(), ps, { forceHalfWidth: 2, maxIncision: 1, rasterToProfileZ: 1 / 0.3048 });
  near(sample(limited.dem, 25.5, 0.5), 9 - 0.3048, 1e-9, "maxIncision is in the profiles' unit");
  near(limited.stats.maxIncision, 0.3048, 1e-9, "incision is reported in the DEM's unit");
});

// ---- the GeoTIFF writer ------------------------------------------------------------------------------------------

test("geotiff: a written DEM reads back through openRaster with its georeferencing, no-data and values", async () => {
  const dem = { ...flatDem(), values: Float64Array.from(flatDem().values, (v, i) => (v === -9999 ? v : v + i / 7)) },
    r = await openRaster("burned.tif", writeGeoTiff(dem, { epsg: 25832 }));
  assert.deepEqual([r.width, r.height, r.bands.length, r.kind, r.epsg, r.nodata, r.origin, r.resolution], [80, 60, 1, "single", 25832, -9999, [-10, 30], [1, -1]]);
  assert.ok(r.bands[0] instanceof Float32Array);
  assert.deepEqual(r.bands[0], Float32Array.from(dem.values));
  const back = demOf(r);
  assert.deepEqual([back.width, back.height, back.origin, back.resolution, back.nodata], [80, 60, [-10, 30], [1, -1], -9999]);
  // No no-data value, NaN cells, a projected-CRS-sized origin and a non-unit pixel.
  const big = { width: 3, height: 2, origin: [579500.25, 6136000.5], resolution: [0.5, -0.25], values: [1, NaN, 3, 4, 5, 6], nodata: null },
    s = await openRaster("big.tif", writeGeoTiff(big, { epsg: 32615 }));
  assert.deepEqual([s.epsg, s.nodata, s.origin, s.resolution], [32615, null, [579500.25, 6136000.5], [0.5, -0.25]]);
  assert.deepEqual(Array.from(s.bands[0]), [1, NaN, 3, 4, 5, 6]);
});

test("geotiff: a burned DEM saved as Float32 and burned again is unchanged", async () => {
  const ps = [channel("CREEK1", 8, 7, 0, 50)],
    once = demOf(await openRaster("once.tif", writeGeoTiff(burnDem(flatDem(), ps, { forceHalfWidth: 2 }).dem, { epsg: 25832 }))),
    twice = burnDem(once, ps, { forceHalfWidth: 2 }).dem;
  assert.deepEqual(Float32Array.from(twice.values), Float32Array.from(once.values));
});

test("geotiff: refusals", () => {
  assert.throws(() => writeGeoTiff({ ...flatDem(), resolution: [1, 1] }, { epsg: 25832 }), /north-up/);
  assert.throws(() => writeGeoTiff({ ...flatDem(), values: new Float32Array(3) }, { epsg: 25832 }), /fill/);
  assert.throws(() => writeGeoTiff(flatDem(), {}), /EPSG/);
});

// ---- the model side and the whole chain (test_channelburnselector.cpp, test_channelburn_endtoend.cpp) -----------

const deckText = new TextDecoder().decode(await readFile(new URL("./fixtures/channel_burn_creek.inp", import.meta.url)));
let engine;
async function openDeck(text = deckText) {
  const s = new ModelSession((engine ??= await create()));
  s.open({ name: "creek.inp", entry: "creek.inp", inputs: { "creek.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return s;
}
let creek;
const session = async () => (creek ??= await openDeck());
const lines = (s) => new Map(meshNetwork(s).links.map((l) => [l.id, l.coords]));
const find = (cands, id) => cands.find((c) => c.conduitId === id);

test("select: the centerlines are the deck's nodes and vertices, as the desktop's cache hands them", async () => {
  assert.deepEqual(Object.fromEntries(lines(await session())), {
    CREEK1: [
      [0, 0],
      [60, 10],
      [120, 0],
    ],
    CREEK2: [
      [120, 0],
      [210, 0],
    ],
    CULV1: [
      [0, -50],
      [30, -50],
    ],
    ROAD1: [
      [0, 40],
      [60, 40],
    ],
  });
});

test("select: all open channels are taken and the culvert is refused", async () => {
  const s = await session(),
    cands = resolveBurnSet(s, { mode: "allOpen" }, burnDefaults(), lines(s));
  assert.equal(cands.length, 4, "every conduit is reported, accepted or not");
  assert.ok(find(cands, "CREEK1").accepted && find(cands, "CREEK2").accepted);
  assert.equal(find(cands, "CULV1").accepted, false);
  assert.equal(find(cands, "CULV1").reason, "closed section (a culvert is a structure, not terrain)");
});

test("select: end inverts are the node invert plus the link offset", async () => {
  const s = await session(),
    c1 = find(resolveBurnSet(s, undefined, burnDefaults(), lines(s)), "CREEK1");
  assert.ok(c1.accepted);
  assert.deepEqual([c1.input.zUp, c1.input.zDn, c1.input.centerline.length], [100, 99, 3]);
});

test("select: a trapezoidal section matches the authored geometry", async () => {
  const s = await session(),
    c1 = find(resolveBurnSet(s, undefined, burnDefaults(), lines(s)), "CREEK1"),
    ns = normalizeSection(c1.input.section, { ...burnDefaults(), clipToBanks: false });
  // Geom1 4 deep, Geom2 6 bottom width, 2H:1V: top width 22, extent ±11, the bed ±3.
  assert.ok(sectionValid(ns));
  near(ns.sMax, 11, 1e-6);
  near(ns.sMin, -11, 1e-6);
  near(relZAt(ns, 0), 0, 1e-9);
  near(relZAt(ns, 3), 0, 1e-6);
  near(relZAt(ns, 11), 4, 1e-6);
});

test("select: an irregular section keeps the transect's asymmetry", async () => {
  const s = await session(),
    sec = find(resolveBurnSet(s, undefined, burnDefaults(), lines(s)), "CREEK2").input.section;
  assert.deepEqual([sec.station.length, sec.station[0], sec.station.at(-1), sec.leftBank, sec.rightBank, sec.nChannel, sec.nLeft, sec.nRight], [12, 0, 60, 18, 30, 0.035, 0.06, 0.07]);
  const ns = normalizeSection(sec, { ...burnDefaults(), clipToBanks: false });
  near(ns.sMin, -22, 1e-9);
  near(ns.sMax, 38, 1e-9);
  near(relZAt(ns, 0), 0, 1e-12);
  assert.notEqual(relZAt(ns, -4), relZAt(ns, 4));
  const clipped = normalizeSection(sec, burnDefaults()); // clip to banks: 18 and 30 around the thalweg at 22
  near(clipped.sMin, -4, 1e-9);
  near(clipped.sMax, 8, 1e-9);
});

test("select: an explicit list takes only what was selected", async () => {
  const s = await session(),
    cands = resolveBurnSet(s, { mode: "explicitList", conduitIds: ["CREEK2"] }, burnDefaults(), lines(s));
  assert.equal(find(cands, "CREEK1").accepted, false);
  assert.equal(find(cands, "CREEK1").reason, "not in the selection");
  assert.ok(find(cands, "CREEK2").accepted);
  assert.throws(() => resolveBurnSet(s, { mode: "byQuery", query: "link_tag = 'creek'" }, burnDefaults(), lines(s)), /Unknown burn selection/);
});

test("select: streets are gated on their own option, not on the engine's answer", async () => {
  const s = await session(),
    off = find(resolveBurnSet(s, undefined, { ...burnDefaults(), burnStreets: false }, lines(s)), "ROAD1");
  assert.equal(off.accepted, false);
  assert.equal(off.reason, 'street section (enable "burn streets" to include)');
  const on = resolveBurnSet(s, undefined, { ...burnDefaults(), burnStreets: true, clipToBanks: false }, lines(s));
  assert.ok(find(on, "ROAD1").accepted, find(on, "ROAD1").reason);
  assert.ok(find(on, "ROAD1").input.section.station.length >= 2);
  assert.equal(find(on, "CULV1").accepted, false, "streets on do not let a culvert through");
});

test("select: a conduit with no centerline is refused, not guessed at", async () => {
  const s = await session(),
    partial = lines(s);
  partial.delete("CREEK1");
  const c1 = find(resolveBurnSet(s, undefined, burnDefaults(), partial), "CREEK1");
  assert.equal(c1.accepted, false);
  assert.equal(c1.reason, "no centerline geometry");
});

test("select: accepted candidates feed the profile builder directly", async () => {
  const s = await session();
  let built = 0;
  for (const c of resolveBurnSet(s, undefined, burnDefaults(), lines(s))) {
    if (!c.accepted) continue;
    const p = buildBurnProfile(c.input, burnDefaults());
    assert.ok(profileValid(p), p.error);
    assert.equal(p.conduitId, c.conduitId);
    assert.ok(profileLength(p) > 0 && p.bedZ[0] > p.bedZ.at(-1));
    built++;
  }
  assert.equal(built, 2);
});

test("select: preparation scales into the mesh frame and skips what fails", async () => {
  const s = await session(),
    cands = resolveBurnSet(s, undefined, burnDefaults(), lines(s)),
    warnings = [],
    // A US model over a meter CRS: lengths and heights × 0.3048 (centerlines are already in the CRS).
    { profiles, options } = prepareBurn(cands, { ...burnDefaults(), forceHalfWidth: 3, clipToBanks: false, maxIncision: 1 }, { xyScale: 0.3048, zScale: 0.3048 }, warnings);
  assert.deepEqual(
    profiles.map((p) => p.conduitId),
    ["CREEK1", "CREEK2"],
  );
  near(options.forceHalfWidth, 0.9144, 1e-12);
  near(options.maxIncision, 0.3048, 1e-12);
  near(profiles[0].bedZ[0], 30.48, 1e-12);
  near(profiles[0].section.sMax, 11 * 0.3048, 1e-6);
  assert.equal(profiles[0].centerline.length, 3, "prepared on the centerline's own vertices");
  const broken = cands.map((c) => (c.conduitId === "CREEK2" ? { ...c, input: { ...c.input, zDn: NaN } } : c)),
    kept = prepareBurn(broken, burnDefaults(), {}, warnings);
  assert.equal(kept.profiles.length, 1);
  assert.match(warnings.at(-1), /^Channel CREEK2 skipped: conduit 'CREEK2': end inverts are not finite$/);
  assert.equal(prepareBurn([], burnDefaults()).error, "No selected channel has a usable open section.");
});

// The end-to-end chain: a CFS (feet) deck over a DEM in meters at 32 m, the horizontal frame shared.
const FT = 0.3048,
  GROUND = 32,
  e2eOptions = () => ({ ...burnDefaults(), forceHalfWidth: 3, clipToBanks: false, maxHalfWidth: 12, stringCount: 1, chainageStep: 1 });
const e2eDem = () => ({ width: 280, height: 130, origin: [-35, 65], resolution: [1, -1], values: new Float32Array(280 * 130).fill(GROUND), nodata: -9999 });
async function e2eProfiles() {
  const s = await session();
  return resolveBurnSet(s, undefined, e2eOptions(), lines(s))
    .filter((c) => c.accepted)
    .map((c) => buildBurnProfile(c.input, e2eOptions()))
    .filter(profileValid);
}
// As the desktop's end-to-end test (toRasterFrame / toRasterRule), or as its export (rasterToProfileZ).
function e2eBurn(profiles, dem = e2eDem(), path = "frame") {
  if (path === "frame")
    return burnDem(
      dem,
      profiles.map((p) => toRasterFrame(p, p.centerline, 1, FT)),
      toRasterRule(e2eOptions(), 1, FT),
    );
  const { forceHalfWidth, maxIncision } = e2eOptions();
  return burnDem(dem, profiles, { forceHalfWidth, maxIncision, rasterToProfileZ: 1 / FT });
}

test("end to end: the burned DEM holds the channel bed in the DEM's own unit", async () => {
  const profiles = await e2eProfiles();
  assert.equal(profiles.length, 2, "the two creeks; the culvert is refused");
  const c1 = profiles.find((p) => p.conduitId === "CREEK1");
  near(profileLength(c1), 2 * Math.hypot(60, 10), 1e-9);
  near(bedZAt(c1, profileLength(c1) / 2), 99.5, 1e-9);
  for (const path of ["frame", "k"]) {
    const res = e2eBurn(profiles, e2eDem(), path),
      got = sample(res.dem, 60.5, 9.5);
    assert.ok(res.stats.pixelsReplaced > 0);
    // 99.5 ft is 30.3276 m; the 3.28x mistake would write 326.3 or 9.2.
    near(got, 99.5 * FT, 0.05, path);
    assert.ok(got < GROUND && got > 25, path);
  }
  near(sample(e2eBurn(profiles, e2eDem(), "frame").dem, 60.5, 9.5), sample(e2eBurn(profiles, e2eDem(), "k").dem, 60.5, 9.5), 1e-9, "both conversion paths agree");
});

test("end to end: terrain away from the channel is untouched", async () => {
  const out = e2eBurn(await e2eProfiles()).dem;
  for (const [x, y] of [
    [60.5, 50.5],
    [-30.5, 0.5],
    [240.5, 0.5],
    [15.5, -49.5], // the refused culvert keeps the ground
  ])
    near(sample(out, x, y), GROUND, 1e-4, x + "," + y);
});

test("end to end: the bed falls downstream along the whole reach", async () => {
  const out = e2eBurn(await e2eProfiles()).dem,
    [a, b, c] = [130.5, 165.5, 200.5].map((x) => sample(out, x, 0.5));
  assert.ok(a > b && b > c);
  assert.ok(a < 99 * FT + 0.05 && c > 98.2 * FT - 0.05);
});

test("end to end: a re-burn of the burned DEM changes nothing", async () => {
  const profiles = await e2eProfiles(),
    once = e2eBurn(profiles),
    twice = e2eBurn(profiles, once.dem);
  assert.ok(twice.stats.maxIncision < 1e-4);
  for (const x of [40.5, 60.5, 100.5, 150.5, 200.5]) near(sample(twice.dem, x, 0.5), sample(once.dem, x, 0.5), 1e-6);
});

test("end to end: the fingerprint tracks the inputs that change the result", async () => {
  const profiles = await e2eProfiles(),
    base = burnFingerprint("dem|1|2", e2eOptions(), profiles);
  assert.equal(base.length, 8);
  assert.notEqual(base, burnFingerprint("dem|1|2", { ...e2eOptions(), forceHalfWidth: 4 }, profiles));
  assert.notEqual(base, burnFingerprint("dem|9|2", e2eOptions(), profiles));
  assert.equal(base, burnFingerprint("dem|1|2", e2eOptions(), await e2eProfiles()));
});

// Last: reopens the shared engine on edited decks.
test("select: end inverts add the link offsets, stored as depths whatever LINK_OFFSETS says", async () => {
  const row = "CREEK1    UP     MID   120.0   0.035      0.0       0.0";
  assert.ok(deckText.includes(row));
  for (const [mode, up, dn] of [
    ["DEPTH", "0.5", "0.25"],
    ["ELEVATION", "100.5", "99.25"],
  ]) {
    creek = null;
    const s = await openDeck(deckText.replace("LINK_OFFSETS         DEPTH", "LINK_OFFSETS         " + mode).replace(row, "CREEK1    UP     MID   120.0   0.035      " + up + "       " + dn)),
      c1 = find(resolveBurnSet(s, undefined, burnDefaults(), lines(s)), "CREEK1");
    assert.deepEqual([c1.input.zUp, c1.input.zDn], [100.5, 99.25], mode);
  }
});
