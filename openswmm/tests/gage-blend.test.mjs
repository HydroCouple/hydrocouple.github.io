// Interpolated rain gages (interaction phase A1b), pure parts: natural-neighbor weights (Sibson and
// Laplace both reproduce the query point from the sites: linear precision), the hull fallback, inverse-
// distance weights, interior samples, quantized cluster keys, and the volume-conserving blend of rain
// series with different intervals and rain types (the desktop's GageBlend).
import assert from "node:assert/strict";
import { test } from "node:test";
import { naturalNeighbors, idwWeights, samplePolygon, quantizeWeights, dequantizeWeights } from "../nn-weights.mjs";
import { toBoxes, boxDepth, prepare, blendPrepared, blend, volumeOk, RainType } from "../gage-blend.mjs";

const close = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
// A center site and two rings around it: queries near the center have cavities clear of the hull.
const ring = (r, n, phase) => Array.from({ length: n }, (_, k) => [r * Math.cos((2 * k * Math.PI) / n + phase), r * Math.sin((2 * k * Math.PI) / n + phase)]);
const sites = [[0, 0], ...ring(2, 8, 0.1), ...ring(6, 10, 0.3)];

test("natural-neighbor weights: nonnegative, sum to 1, reproduce the query (linear precision), Sibson and Laplace", () => {
  for (const laplace of [false, true]) {
    const nn = naturalNeighbors(sites, laplace);
    assert.equal(nn.error, undefined);
    for (const q of [
      [0.3, 0.1],
      [-0.4, 0.25],
      [0.05, -0.6],
    ]) {
      const w = nn.weightsAt(q);
      assert.ok(w && w.length >= 3, JSON.stringify({ laplace, q, w }));
      assert.ok(w.every(([, v]) => v >= 0) && close(w.reduce((s, [, v]) => s + v, 0), 1));
      const x = w.reduce((s, [i, v]) => s + v * sites[i][0], 0),
        y = w.reduce((s, [i, v]) => s + v * sites[i][1], 0);
      assert.ok(close(x, q[0], 1e-9) && close(y, q[1], 1e-9), (laplace ? "Laplace " : "Sibson ") + JSON.stringify({ q, x, y }));
      assert.deepEqual(
        w.map(([i]) => i),
        [...w.map(([i]) => i)].sort((a, b) => a - b),
        "ascending by site index",
      );
    }
    // A query on a site: its boundary circumcenters degenerate (as MeshKit's), so the caller's IDW
    // fallback gives that site all of it.
    assert.deepEqual(nn.weightsAt([0, 0]) ?? idwWeights([0, 0], sites), [[0, 1]]);
    // Outside the hull, or a cavity reaching it: none (the caller falls back to IDW).
    assert.equal(nn.weightsAt([5, 5]), null);
  }
  assert.ok(naturalNeighbors([[0, 0], [1, 1]]).error, "two sites cannot be triangulated");
  assert.ok(
    naturalNeighbors([
      [0, 0],
      [1, 0],
      [0, 0],
    ]).error,
    "a duplicate leaves two",
  );
});

test("IDW weights, interior samples and cluster keys, as the desktop's", () => {
  assert.deepEqual(idwWeights([1, 1], [[0, 0], [1, 1], [2, 2]]), [[1, 1]]);
  const w = idwWeights([1, 0], [[0, 0], [2, 0]]);
  assert.ok(close(w[0][1], 0.5) && close(w[1][1], 0.5));
  const square = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  const s = samplePolygon(square);
  assert.ok(s.length >= 150 && s.length <= 260, String(s.length));
  assert.ok(Math.abs(s.reduce((a, p) => a + p[0], 0) / s.length - 5) < 0.2 && Math.abs(s.reduce((a, p) => a + p[1], 0) / s.length - 5) < 0.2, "a lattice over the whole square");
  assert.ok(s.every((p) => p[0] > 0 && p[0] < 10 && p[1] > 0 && p[1] < 10));
  assert.deepEqual(samplePolygon([[0, 0], [1, 1]]), []);
  assert.equal(quantizeWeights([0.5049, 0.4951]).serialized, "0:50|1:50");
  assert.equal(quantizeWeights([0.99995, 0.00005]).serialized, "0:100", "a tail under 1e-4 is dropped");
  const third = quantizeWeights([1 / 3, 1 / 3, 1 / 3]);
  assert.equal(third.serialized, "0:34|1:33|2:33", "the rounding residual lands on the largest, lowest index first");
  assert.deepEqual(dequantizeWeights(third, 0.01, 4).map((v) => +v.toFixed(2)), [0.34, 0.33, 0.33, 0]);
  assert.deepEqual(quantizeWeights([0, 0]).terms, []);
});

test("the blend conserves volume for mixed intervals and rain types, as the engine reads rainfall", () => {
  const t0 = Date.UTC(2024, 0, 1) / 1000;
  const a = { name: "A", intervalSec: 300, rainType: RainType.INTENSITY, scaleFactor: 1, points: [0, 1, 2, 3].map((k) => ({ t: t0 + k * 300, value: [2, 4, 0, 6][k] })) },
    b = { name: "B", intervalSec: 600, rainType: RainType.VOLUME, scaleFactor: 2, points: [0, 1].map((k) => ({ t: t0 + 150 + k * 600, value: [0.5, 0.25][k] })) },
    c = { name: "C", intervalSec: 900, rainType: RainType.CUMULATIVE, scaleFactor: 1, points: [0, 1, 2].map((k) => ({ t: t0 + k * 900, value: [1, 1.5, 0.2][k] })) };
  // A box ends at the next entry when that comes first.
  assert.deepEqual(toBoxes({ ...a, points: [{ t: 0, value: 6 }, { t: 120, value: 6 }] }).map((x) => x.t1), [120, 420]);
  // Cumulative: deltas, a decrease is a reset.
  assert.deepEqual(toBoxes(c).map((x) => +x.intensity.toFixed(6)), [4, 2, 0.8]);
  const p = prepare([a, b, c]);
  assert.equal(p.error, "");
  assert.equal(p.pitch, 300, "gcd(300, 600, 900); B, 150 s off the grid, is integrated across cells");
  const r = blendPrepared(p, [0.5, 0.3, 0.2]);
  assert.ok(volumeOk(r), JSON.stringify({ blended: r.blendedDepth, reference: r.referenceDepth, error: r.relativeError }));
  assert.ok(close(r.referenceDepth, 0.5 * boxDepth(toBoxes(a)) + 0.3 * boxDepth(toBoxes(b)) + 0.2 * boxDepth(toBoxes(c))));
  assert.equal(r.intervalSec, 300);
  // Refusals: an interval that is not whole minutes; no data; spans a year apart.
  assert.match(prepare([{ ...a, intervalSec: 90 }]).error, /whole minutes/);
  assert.match(prepare([{ ...a, points: [] }]).error, /no usable rainfall/);
  assert.match(prepare([a, { ...b, points: b.points.map((x) => ({ ...x, t: x.t + 400 * 86400 })) }]).error, /disjoint/);
  assert.match(blend([], []).error, /No contributing gages/);
});

test("the Interpolated plan: clusters by weights into generated gages, blends their series, reuses an earlier run's, removes stale ones", async () => {
  const { interpolatedPlan, computePlan } = await import("../gage-assign.mjs");
  const t0 = Date.UTC(2024, 0, 1) / 1000;
  const series = (vals) => ({ intervalSec: 900, rainType: RainType.INTENSITY, scaleFactor: 1, points: vals.map((v, k) => ({ t: t0 + k * 900, value: v })) });
  const gages = [
    { index: 0, name: "A", x: 0, y: 0 },
    { index: 1, name: "B", x: 100, y: 0 },
    { index: 2, name: "C", x: 50, y: 90 },
  ];
  const sq = (x, y, s = 10) => [
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
  ];
  const base = {
    gages,
    subcatchments: [
      { name: "S1", oldGage: "A", ring: sq(40, 25) },
      { name: "S2", oldGage: "A", ring: sq(40, 25) }, // the same footprint: the same weights
      { name: "S3", oldGage: "A", ring: sq(5, 5) },
    ],
    rdii: [],
    groups: {},
    sources: [{ name: "A", ...series([1, 2, 0]) }, { name: "B", ...series([3, 0, 1]) }, { name: "C", ...series([0, 4, 4]) }],
    scfMin: 1,
    scfMax: 1,
    existingClaims: {},
    gageNames: ["A", "B", "C"],
    unlocated: [],
    options: { method: "interpolated", laplace: false, tolerance: 0.01 },
  };
  assert.match(interpolatedPlan({ ...base, unlocated: ["G9"] }).error, /no map location: G9/);
  assert.match(interpolatedPlan({ ...base, gages: gages.slice(0, 1) }).error, /at least two located rain gages/);
  const plan = interpolatedPlan(base);
  assert.equal(plan.error, "");
  const by = (o) => plan.rows.find((r) => r.object === o);
  assert.equal(by("S1").newGage, by("S2").newGage, "equal weights, one generated gage");
  assert.notEqual(by("S1").newGage, by("S3").newGage);
  assert.deepEqual(plan.generated.map((g) => [g.gageName, g.seriesName, g.isNew]).sort(), [["NNG_001", "NNG_001_TS", true], ["NNG_002", "NNG_002_TS", true]]);
  const g1 = plan.generated.find((g) => g.gageName === by("S1").newGage);
  assert.deepEqual(g1.members, ["S1", "S2"]);
  assert.ok(g1.relError <= 1e-9 && g1.intervalSec === 900);
  assert.match(by("S1").detail, /^[ABC] \d+%/);
  // A re-run over the result: the clusters' gages are reused, none is new or stale.
  const again = interpolatedPlan({ ...base, subcatchments: base.subcatchments.map((s) => ({ ...s, oldGage: by(s.name).newGage })), existingClaims: Object.fromEntries(plan.generated.map((g) => [g.gageName, g.members])), gageNames: [...base.gageNames, ...plan.generated.map((g) => g.gageName)] });
  assert.equal(again.changed, 0);
  assert.ok(again.generated.every((g) => g.isUpdate && !g.isNew));
  // An earlier generated gage whose members all move to other clusters is stale; one still used outside
  // the run is kept; one whose member set a cluster has is reused.
  const stale = interpolatedPlan({ ...base, existingClaims: { NNG_008: ["S3"], NNG_009: ["S1", "S3"], NNG_010: ["S3", "S99"] }, gageNames: [...base.gageNames, "NNG_008", "NNG_009", "NNG_010"] });
  assert.deepEqual(stale.staleGages, ["NNG_009"]);
  assert.ok(stale.generated.some((g) => g.gageName === "NNG_008" && g.isUpdate), "S3's cluster reuses NNG_008");
  assert.ok(stale.warnings.some((w) => /NNG_010 was kept/.test(w)));
  // Snow catch factors that differ are averaged, with a warning.
  assert.ok(interpolatedPlan({ ...base, scfMin: 1, scfMax: 1.2 }).warnings.some((w) => /Snow catch factors differ/.test(w)));
  // The common checks.
  assert.match(computePlan({ ...base, subcatchments: [] }).error, /Nothing is in scope/);
  assert.deepEqual(computePlan(base).parkAt, [50, 30]);
});
