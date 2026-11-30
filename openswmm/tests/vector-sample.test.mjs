// Cell values from a feature layer (interaction phase R2v), as the desktop's vector sampling: polygon
// clipping (a concave ring, a hole), the polygon under a cell's centroid, the overlay's area-weighted mean
// and majority over two polygons, automatic (a whole-number or text field is a class code, a real one a
// quantity), text parsed as numbers, and natural-neighbor interpolation of points (a linear field
// reproduced inside the points' network; a cell outside it left alone; fewer than 3 seeds refused), as
// the desktop's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clipToConvex, overlapArea, vectorCellValues, vectorCellShares, cellCentroid } from "../vector-sample.mjs";

const close = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const sq = (x, y, s) => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
];
const area = (r) => Math.abs(r.reduce((a, p, i) => a + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2);

test("clipping to a convex cell: a concave ring, either orientation, a hole", () => {
  // An L shape (area 75): the 10 × 10 square without its upper-right 5 × 5 quarter.
  const L = [
    [0, 0],
    [10, 0],
    [10, 5],
    [5, 5],
    [5, 10],
    [0, 10],
  ];
  assert.ok(close(area(clipToConvex(L, sq(0, 0, 4))), 16), "inside the L");
  assert.ok(close(area(clipToConvex(L, sq(6, 6, 3))), 0), "in the L's notch");
  assert.ok(close(area(clipToConvex(L, [...sq(0, 0, 4)].reverse())), 16), "a clockwise cell");
  assert.ok(close(area(clipToConvex(L, sq(3, 3, 4))), 16 - 4), "across the notch: 16 minus the notch's 2 × 2");
  assert.ok(close(overlapArea([sq(0, 0, 10), sq(4, 4, 2)], sq(3, 3, 4)), 16 - 4), "a hole taken out");
});

test("a cell's centroid as the desktop's: a triangle's vertex mean, a quad's area centroid", () => {
  assert.deepEqual(cellCentroid([[0, 0], [3, 0], [0, 3]]), [1, 1]);
  // A trapezoid (bases 4 and 2, height 2): vertex mean (2, 1); area centroid (2, h(b1 + 2b2) / (3(b1 + b2))) = (2, 8/9).
  const trapezoid = [[0, 0], [4, 0], [3, 2], [1, 2]];
  const [x, y] = cellCentroid(trapezoid);
  assert.ok(close(x, 2) && close(y, 8 / 9), x + " " + y);
  assert.deepEqual(cellCentroid([[0, 0], [1, 0], [2, 0], [3, 0]]), [1.5, 0], "no area: the vertex mean");
  // Centroid sampling uses it: a polygon up to y = 0.95 holds the area centroid (y 8/9) but not the vertex mean (y 1).
  const below = [{ parts: { points: [], lines: [], polygons: [[sq(0, -4.05, 5)]] }, properties: { v: 1 } }];
  assert.equal(vectorCellValues(below, "v", true, [trapezoid], "centroid").values[0], 1);
});

test("polygons: centroid, area-weighted mean, majority, text fields, outside", () => {
  const features = [
    { parts: { points: [], lines: [], polygons: [[sq(0, 0, 5)]] }, properties: { cn: 10, soil: "A", k: 0.5, text: " 7.5 " } },
    { parts: { points: [], lines: [], polygons: [[sq(5, 0, 5)]] }, properties: { cn: 20, soil: "B", k: 2, text: "n/a" } },
  ];
  const cell = [
    [4, 1],
    [7, 1],
    [7, 4],
    [4, 4],
  ]; // a third over A, two thirds over B
  const outside = sq(20, 20, 1);
  const mean = vectorCellValues(features, "cn", true, [cell, outside], "mean");
  assert.ok(close(mean.values[0], (10 * 3 + 20 * 6) / 9));
  assert.deepEqual([mean.values[1], mean.noData, mean.mode], [null, 1, "mean"]);
  assert.equal(vectorCellValues(features, "cn", true, [cell], "centroid").values[0], 20, "the centroid (5.5, 2.5) is over B");
  assert.equal(vectorCellValues(features, "cn", true, [cell], "majority").values[0], 20);
  assert.deepEqual(vectorCellValues(features, "soil", false, [cell], "auto"), { values: ["B"], noData: 0, nonNumeric: 0, mode: "majority" }, "a text field: majority");
  assert.deepEqual(vectorCellValues(features, "cn", true, [cell], "auto"), { values: [20], noData: 0, nonNumeric: 0, mode: "majority" }, "whole numbers: a class code");
  const real = vectorCellValues(features, "k", true, [cell], "auto");
  assert.ok(real.mode === "mean" && close(real.values[0], (0.5 * 3 + 2 * 6) / 9), "a real field: the mean");
  assert.deepEqual(vectorCellValues(features, "text", true, [cell, sq(1, 1, 1)], "centroid").values, [null, 7.5], "text parsed as a number; what does not parse is no value");
  assert.match(vectorCellValues(features, "soil", false, [cell], "mean").error, /needs a numeric field/);
  assert.match(vectorCellValues(features, "nope", true, [cell], "mean").error, /no polygons with a nope value/);
});

test("overlapping polygons as the desktop's: the first containing the centroid, the feature with the largest share", () => {
  const poly = (ring, v) => ({ parts: { points: [], lines: [], polygons: [[ring]] }, properties: { v } });
  const cell = sq(0, 0, 10);
  // Two polygons both under the centroid (5, 5): the first in feature order gives the value.
  assert.equal(vectorCellValues([poly(sq(0, 0, 10), 1), poly(sq(2, 2, 6), 2)], "v", true, [cell], "centroid").values[0], 1);
  // The first containing polygon has no value: the cell has none (the next polygon is not asked).
  assert.deepEqual(vectorCellValues([poly(sq(0, 0, 10), null), poly(sq(2, 2, 6), 2)], "v", true, [cell], "centroid").values, [null]);
  // Majority by feature: 30 % and 30 % of value 1 lose to one feature's 40 % of value 2.
  const strips = [poly([[0, 0], [3, 0], [3, 10], [0, 10]], 1), poly([[3, 0], [6, 0], [6, 10], [3, 10]], 1), poly([[6, 0], [10, 0], [10, 10], [6, 10]], 2)];
  assert.equal(vectorCellValues(strips, "v", true, [cell], "majority").values[0], 2);
  // A tie: the first feature in order.
  assert.equal(vectorCellValues([poly([[0, 0], [5, 0], [5, 10], [0, 10]], 7), poly([[5, 0], [10, 0], [10, 10], [5, 10]], 8)], "v", true, [cell], "majority").values[0], 7);
  // A MultiPolygon feature's parts count together.
  const multi = { parts: { points: [], lines: [], polygons: [[[[0, 0], [3, 0], [3, 10], [0, 10]]], [[[3, 0], [6, 0], [6, 10], [3, 10]]]] }, properties: { v: 1 } };
  assert.equal(vectorCellValues([multi, strips[2]], "v", true, [cell], "majority").values[0], 1);
});

test("points: natural neighbors reproduce a linear field inside their network; outside it a cell is left alone", () => {
  const ring = (r, n, phase) => Array.from({ length: n }, (_, k) => [r * Math.cos((2 * k * Math.PI) / n + phase), r * Math.sin((2 * k * Math.PI) / n + phase)]);
  const sites = [[0, 0], ...ring(2, 8, 0.1), ...ring(6, 10, 0.3)];
  const features = sites.map((p) => ({ parts: { points: [p], lines: [], polygons: [] }, properties: { z: 3 * p[0] - 2 * p[1] + 1 } }));
  const cell = [
    [0.2, 0.0],
    [0.5, 0.1],
    [0.3, 0.4],
  ];
  const [cx, cy] = [(0.2 + 0.5 + 0.3) / 3, (0 + 0.1 + 0.4) / 3];
  for (const laplace of [false, true]) {
    const r = vectorCellValues(features, "z", true, [cell], "nn", { laplace });
    assert.ok(close(r.values[0], 3 * cx - 2 * cy + 1, 1e-9), (laplace ? "Laplace " : "Sibson ") + r.values[0]);
  }
  assert.deepEqual(vectorCellValues(features, "z", true, [sq(50, 50, 1)], "nn"), { values: [null], noData: 1, nonNumeric: 0, mode: "nn" }, "outside the hull: left alone");
  assert.match(vectorCellValues(features, "w", true, [cell], "nn").error, /at least 3 point features carrying w; found 0/);
  assert.match(vectorCellValues(features.slice(0, 2), "z", true, [cell], "nn").error, /found 2/);
  // A polygon seeds at its envelope center: the center site as a 2 × 2 square gives the same value.
  const poly = [{ parts: { points: [], lines: [], polygons: [[sq(-1, -1, 2)]] }, properties: features[0].properties }, ...features.slice(1)];
  assert.equal(vectorCellValues(poly, "z", true, [cell], "nn").values[0], vectorCellValues(features, "z", true, [cell], "nn").values[0]);
});

test("class shares (R3b land-use coverage): each class's area over the cell's, a blank class, no polygon, overlap refused", () => {
  const poly = (ring, properties) => ({ parts: { points: [], lines: [], polygons: [[ring]] }, properties });
  // A 4 × 4 cell: class A over its left half, a feature without a class over its lower-right quarter.
  const features = [poly(sq(-2, 0, 4), { lu: " A " }), poly(sq(2, 0, 2), { lu: null })];
  const r = vectorCellShares(features, "lu", [sq(0, 0, 4), sq(10, 10, 1)]);
  assert.deepEqual([...r.shares[0]].map(([k, v]) => [k, +v.toFixed(12)]), [["", 0.25], ["A", 0.5]], "classes in order, trimmed text");
  assert.equal(r.shares[1], null, "no polygon: no data");
  // A class over the free upper-right quarter fills the cell exactly (no overlap); one over the whole cell overlaps.
  assert.equal(vectorCellShares([...features, poly(sq(2, 2, 2), { lu: "B" })], "lu", [sq(0, 0, 4)]).overlap, undefined);
  const twice = vectorCellShares([...features, poly(sq(0, 0, 4), { lu: "B" })], "lu", [sq(5, 5, 1), sq(0, 0, 4)]);
  assert.deepEqual([twice.overlap.index, +twice.overlap.percent.toFixed(9)], [1, 175]);
  assert.equal(vectorCellShares([poly(sq(0, 0, 4), { lu: "A" }), poly(sq(0, 0, 4), { lu: "A" })], "lu", [sq(1, 1, 1)]).overlap.percent, 200);
});
