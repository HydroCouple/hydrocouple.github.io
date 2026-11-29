// Water depth styling (interaction phase V4a): class breaks, ramps, levels, and the contour band and
// line geometry on mesh triangles, checked against areas and interpolated values.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classBreaks, contourLevels, triangles, vertexValues, contourBands, isolines, chainSegments, rampColor, rampNames, DepthStyle, depthStyleDefaults } from "../depth-style.mjs";

// A deterministic pseudo-random sequence.
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const at = (xy, [a, b, t]) => [xy[a][0] + t * (xy[b][0] - xy[a][0]), xy[a][1] + t * (xy[b][1] - xy[a][1])];
const valueAt = (vals, [a, b, t]) => vals[a] + t * (vals[b] - vals[a]);
const area = (pts) => Math.abs(pts.reduce((s, [x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; return s + x * v - u * y; }, 0)) / 2;

test("filled bands tile each triangle exactly and every band point lies inside its band", () => {
  for (let trial = 0; trial < 300; trial++) {
    const xy = [[rand() * 10, rand() * 10], [rand() * 10, rand() * 10], [rand() * 10, rand() * 10]];
    const vals = [rand() * 3, rand() * 3, rand() * 3];
    const tris = Int32Array.from([0, 1, 2]);
    const breaks = [0, 0.4, 0.9, 1.3, 2.2];
    const bands = contourBands(tris, vals, breaks);
    const total = bands.flat().reduce((s, poly) => s + area(poly.map((p) => at(xy, p))), 0);
    assert.ok(Math.abs(total - area(xy)) < 1e-9 * Math.max(1, area(xy)), "areas add up (trial " + trial + ")");
    bands.forEach((polys, k) => {
      const last = k === bands.length - 1;
      for (const poly of polys)
        for (const p of poly) {
          const v = valueAt(vals, p);
          assert.ok(v >= breaks[k] - 1e-9 && (last || v <= breaks[k + 1] + 1e-9), "band " + k + " value " + v);
        }
    });
  }
});

test("values below the first break are not drawn; above the last they take the top band", () => {
  const tris = Int32Array.from([0, 1, 2]);
  const xy = [[0, 0], [1, 0], [0, 1]];
  const low = contourBands(tris, [0, 0, 0], [0.001, 1, 2]);
  assert.equal(low.flat().length, 0, "a dry triangle draws nothing");
  const high = contourBands(tris, [5, 6, 7], [0, 1, 2]);
  assert.equal(high[0].length, 0);
  assert.equal(high[1].length, 1, "all in the top band");
  assert.ok(Math.abs(area(high[1][0].map((p) => at(xy, p))) - 0.5) < 1e-12);
});

test("contour lines cross triangle edges at their level", () => {
  const tris = Int32Array.from([0, 1, 2, 0, 2, 3]);
  const vals = [0, 1, 2, 1];
  const [one, half] = isolines(tris, vals, [1.5, 0.5]);
  assert.equal(one.length, 2, "1.5 crosses both triangles");
  for (const seg of [...one, ...half]) for (const p of seg) assert.ok([1.5, 0.5].some((l) => Math.abs(valueAt(vals, p) - l) < 1e-12));
});

test("class breaks: equal, quantile, natural breaks, manual", () => {
  assert.deepEqual(classBreaks([], "equal", 4, 0, 2), [0, 0.5, 1, 1.5, 2]);
  const v = Array.from({ length: 100 }, (_, i) => i / 100);
  assert.deepEqual(classBreaks(v, "quantile", 4, 0, 1), [0, 0.25, 0.5, 0.75, 1]);
  // Three clusters: natural breaks fall in the gaps.
  const clusters = [...Array(30).fill(0).map((_, i) => 0.1 + i * 0.001), ...Array(30).fill(0).map((_, i) => 0.5 + i * 0.001), ...Array(30).fill(0).map((_, i) => 0.9 + i * 0.001)];
  const j = classBreaks(clusters, "jenks", 3, 0, 1);
  assert.equal(j.length, 4);
  assert.ok(j[1] >= 0.129 && j[1] < 0.5 && j[2] >= 0.529 && j[2] < 0.9, "gaps: " + j);
  assert.deepEqual(classBreaks([], "manual", 5, 0, 1, [0.5, 0.2, 7, -1]), [0, 0.2, 0.5, 1], "kept inside the range, sorted");

  // V4c, the desktop's formulas: one standard deviation a class about the mean (population σ).
  const sym = [1, 2, 3, 4, 5]; // mean 3, σ √2
  const close = (got, want) => assert.ok(got.length === want.length && got.every((g, i) => Math.abs(g - want[i]) < 1e-12), got + " vs " + want);
  close(classBreaks(sym, "stddev", 4, 0, 6), [0, 3 - Math.SQRT2, 3, 3 + Math.SQRT2, 6]);
  close(classBreaks(sym, "stddev", 3, 0, 6), [0, 3 - Math.SQRT2 / 2, 3 + Math.SQRT2 / 2, 6]);
  close(classBreaks(sym, "stddev", 6, 1, 5), [1, 3 - Math.SQRT2, 3, 3 + Math.SQRT2, 5], "breaks beyond the range are left out");
  close(classBreaks([2, 2, 2], "stddev", 2, 0, 4), [0, 2, 4], "no spread: equal intervals");
  // Logarithmic: equal steps of log10; equal intervals unless the range is positive.
  close(classBreaks([], "log", 3, 1, 1000), [1, 10, 100, 1000]);
  close(classBreaks([], "log", 2, 0, 4), [0, 2, 4]);
  // Exponential: each class twice the last.
  close(classBreaks([], "exp", 3, 0, 7), [0, 1, 3, 7]);
});

test("contour levels by count or by interval from a base", () => {
  assert.deepEqual(contourLevels(0, 1, { mode: "count", count: 3 }), [0.25, 0.5, 0.75]);
  assert.deepEqual(contourLevels(0, 1, { mode: "interval", interval: 0.25, base: 0 }), [0.25, 0.5, 0.75]);
  assert.deepEqual(contourLevels(0.05, 0.62, { mode: "interval", interval: 0.2, base: 0.1 }), [0.1, 0.3, 0.5]);
  assert.deepEqual(contourLevels(1, 1, {}), []);
});

test("mesh triangles and vertex values", () => {
  assert.deepEqual(Array.from(triangles([[0, 1, 2], [0, 2, 3, 4]])), [0, 1, 2, 0, 2, 3, 0, 3, 4]);
  assert.deepEqual(Array.from(vertexValues([[0, 1, 2], [1, 2, 3]], [2, 4], 5)), [2, 3, 3, 4, 0]);
});

test("ramps and the style model (kept in range, remembered)", () => {
  assert.equal(rampColor("blues", 0), "rgb(205,226,251)");
  assert.equal(rampColor("blues", 1), "rgb(13,54,107)");
  assert.equal(rampColor("blues", 1, true), "rgb(205,226,251)");
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const s = new DepthStyle({ storage });
  let events = 0;
  s.addEventListener("change", () => events++);
  s.set({ display: "bands", method: "jenks", classes: 40, ramp: "nope", min: 2, max: 1 });
  assert.equal(s.get("display"), "bands");
  assert.equal(s.get("classes"), 12, "at most 12 classes");
  assert.equal(s.get("ramp"), "blues");
  assert.ok(s.get("max") > s.get("min"));
  s.set({ display: "bands" });
  assert.equal(events, 1, "no event without a change");
  assert.equal(new DepthStyle({ storage }).get("method"), "jenks", "remembered");
});
test("the hide-water threshold: 0.05 m by default; blank, negative or not a number means the model's dry depth", () => {
  const s = new DepthStyle({ storage: null });
  assert.equal(s.get("hideBelow"), 0.05, "water no deeper than 0.05 m hidden by default");
  assert.equal(s.get("display"), "bands", "filled contours by default");
  assert.equal(depthStyleDefaults.hideBelow, 0.05);
  for (const [value, kept] of [[0.005, 0.005], ["0.01", 0.01], [0, 0], ["", null], [-1, null], ["abc", null], [Infinity, null], [null, null]]) {
    s.set({ hideBelow: value });
    assert.equal(s.get("hideBelow"), kept, String(value));
  }
  s.set({ hideBelow: 0.02 });
  s.reset();
  assert.equal(s.get("hideBelow"), 0.05, "Reset returns to the default threshold");
});

test("contour segments chain into polylines: a ring around a peak closes, a ridge line stays open", () => {
  // A hexagon fan: center vertex 0 high, rim vertices 1..6 low → one closed ring at level 0.5.
  const tris = Int32Array.from([1, 2, 3, 4, 5, 6].flatMap((k) => [0, k, (k % 6) + 1]));
  const ring = isolines(tris, [1, 0, 0, 0, 0, 0, 0], [0.5])[0];
  assert.equal(ring.length, 6);
  const chains = chainSegments(ring);
  assert.equal(chains.length, 1, "one polyline");
  const key = ([a, b]) => [a, b].sort((x, y) => x - y).join(",");
  assert.equal(chains[0].length, 7, "six segments, seven points");
  assert.equal(key(chains[0][0]), key(chains[0][6]), "closed: ends on the edge it starts on");
  // Shuffled segments chain the same way.
  assert.equal(chainSegments([ring[3], ring[0], ring[5], ring[1], ring[4], ring[2]])[0].length, 7);
  // An open line: a strip of two triangles crossed once by a level → one 3-point polyline.
  const strip = Int32Array.from([0, 1, 2, 1, 3, 2]);
  const open = chainSegments(isolines(strip, [0, 1, 0, 1], [0.5])[0]);
  assert.equal(open.length, 1);
  assert.equal(open[0].length, 3);
  assert.notEqual(key(open[0][0]), key(open[0][2]), "open: different end edges");
});

test("the desktop's color ramps (V4d): its catalog and stops, translucent Water Depth, the workbench's own kept", () => {
  assert.deepEqual(Object.values(rampNames), ["Blues", "Grayscale", "Viridis", "Plasma", "Magma", "Inferno", "Cividis", "Turbo", "RdBu", "RdYlGn", "Spectral", "BrBG", "Legacy SWMM (5-interval)", "Legacy SWMM (pollutant)", "Terrain", "Plotly3", "IceFire", "Blackbody", "Electric", "Hot", "Jet", "Picnic", "Portland", "Rainbow", "Bluered", "Water Depth"]);
  // The desktop's stops (colorramp.cpp), at and between them.
  assert.equal(rampColor("turbo", 0.5), "rgb(53,245,110)");
  assert.equal(rampColor("rdbu", 0.5), "rgb(247,247,247)", "a diverging ramp's neutral middle");
  assert.equal(rampColor("legacy-swmm-5interval", 0.25), "rgb(0,255,255)");
  assert.equal(rampColor("terrain", 0.2), "rgb(46,139,87)", "an uneven stop");
  assert.equal(rampColor("grayscale", 0.5), "rgb(128,128,128)");
  assert.equal(rampColor("bluered", 0.25, true), rampColor("bluered", 0.75), "inverted");
  // Water Depth: a translucent near-white blue to an opaque navy.
  assert.equal(rampColor("water-depth", 0), "rgba(247,251,255,0.392)");
  assert.equal(rampColor("water-depth", 0.125), "rgba(223,235,247,0.51)");
  assert.equal(rampColor("water-depth", 1), "rgb(8,48,107)");
  // The workbench's own ramps unchanged.
  assert.equal(rampColor("blues", 0.5), "rgb(57,135,229)");
  assert.equal(rampColor("viridis", 0), "rgb(68,1,84)");
  assert.equal(rampColor("nope", 0.5), rampColor("blues", 0.5), "an unknown name falls back to Blues");
  // A style takes any of them, and nothing else.
  const style = new DepthStyle({ storage: null });
  style.set({ ramp: "spectral" });
  assert.equal(style.state.ramp, "spectral");
  style.set({ ramp: "nope" });
  assert.equal(style.state.ramp, "blues", "an unknown ramp is the default");
});
