// Assign 2D Cell Data from a raster (interaction phase R2a), as the desktop's numeric targets: Bellinge
// (EPSG:25832) and the GDAL test DEM (tests/fixtures/rasters/dem.tif): Manning n and initial depth from
// band 1, scaled and offset, at each cell's centroid (bilinear) or over its footprint (the mean of the
// pixels inside, or automatic: a float band is a surface, its mean); all or the selected cells;
// unchanged values dropped; refusals; every field written as one edit, a refused value puts all back,
// undo. From a feature layer (R2v), as the desktop's: a polygon field over each cell's footprint (the
// area-weighted mean of a real field, automatic), not scaled; points by natural neighbors (a linear
// field reproduced inside their hull, cells outside left alone); a text field as the lookup's key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { openRaster, pixelOf, bilinearAt, cellValues, integerBand } from "../rasters.mjs";
import { overlapArea } from "../vector-sample.mjs";

async function bellinge() {
  const dir = new URL("../examples/bellinge/", import.meta.url),
    names = ["BellingeSWMM_v021_nopervious.inp", "BellingeSWMM_v021_nopervious.2dm", "rg_bellinge_2012-06-28_30.dat"];
  const inputs = Object.fromEntries(await Promise.all(names.map(async (n) => [n, new Uint8Array(await readFile(new URL(n, dir)))])));
  const s = new ModelSession(await create());
  s.open({ name: names[0], entry: names[0], inputs, anchor: null, split: false });
  return s;
}
const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

test("bilinear between pixel centers, as the desktop's centroid sampling", async () => {
  const r = await openRaster("dem.tif", await readFile(new URL("./fixtures/rasters/dem.tif", import.meta.url)));
  const at = (c, w) => r.bands[0][w * r.width + c];
  assert.equal(bilinearAt(r, 0, 40.5, 30.5), at(40, 30), "a pixel center");
  assert.ok(close(bilinearAt(r, 0, 41, 31), (at(40, 30) + at(41, 30) + at(40, 31) + at(41, 31)) / 4), "between four");
  assert.equal(bilinearAt(r, 0, 5.2, 5.2), at(5, 5), "a no-data neighbor: the pixel under the point");
  assert.equal(integerBand(r, 0), false);
});

test("Bellinge: Manning n and initial depth from the DEM, centroid or overlay, all or selected cells; one edit, undo", async () => {
  const s = await bellinge();
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/rasters/dem.tif", import.meta.url)));
  const dem = await openRaster("dem.tif", bytes);
  const base = { raster: { name: "dem.tif", bytes }, place: { crs: "EPSG:25832" }, scale: 0.001, offset: 0, cells: null };
  assert.deepEqual(s.meshAssignFields().map(([p]) => p), ["cell.mannings", "cell.init_depth", "cell.init_hgl", "cell.init_u", "cell.init_v"]);
  // Centroid: n = DEM / 1000 (10–20 → 0.010–0.020) at each cell's centroid.
  const plan = await s.meshAssignPlan({ ...base, targets: [{ path: "cell.mannings", band: 1 }], sampling: "centroid" });
  assert.equal(plan.error, undefined);
  assert.ok(plan.changes > 20000 && plan.scanned === 27628, JSON.stringify({ changes: plan.changes, noData: plan.noData }));
  const f = plan.fields[0],
    i = f.cells[100],
    ring = s.cells.verts[i].map((v) => [s.cells.vx[v], s.cells.vy[v]]),
    cx = ring.reduce((a, p) => a + p[0], 0) / ring.length,
    cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
  assert.ok(close(f.after[100], bilinearAt(dem, 0, ...pixelOf(dem, cx, cy)) * 0.001));
  assert.deepEqual(Object.keys(plan.rows[0]), ["cell", "parameter", "before", "after"]);
  // Overlay (automatic: a float band → mean) over the selected cells, two fields at once.
  const chosen = [10, 11, 12, 500, 9000];
  const two = await s.meshAssignPlan({ ...base, cells: chosen, targets: [{ path: "cell.mannings", band: 1 }, { path: "cell.init_depth", band: 1 }], sampling: "auto", scale: 0, offset: 0.05 });
  assert.equal(two.scanned, 5);
  assert.deepEqual(two.fields.map((x) => x.sampling), ["mean", "mean"]);
  assert.ok(two.fields.every((x) => x.after.every((v) => v === 0.05)), "scale 0, offset 0.05");
  const mean = cellValues(dem, 0, (x, y) => [x, y], [ring], "mean").values[0];
  assert.ok(Number.isFinite(mean));
  // Refusals.
  const refused = async (o, re) => assert.match((await s.meshAssignPlan({ ...base, targets: [{ path: "cell.mannings", band: 1 }], sampling: "centroid", ...o })).error, re);
  await refused({ targets: [] }, /at least one target/);
  await refused({ targets: [{ path: "cell.mannings", band: 1 }, { path: "cell.mannings", band: 1 }] }, /a target once/);
  await refused({ targets: [{ path: "cell.tag", band: 1 }] }, /among the cell parameters/);
  await refused({ targets: [{ path: "cell.mannings", band: 2 }] }, /bands 1 to 1/);
  await refused({ place: {} }, /coordinate system/);
  await refused({ sampling: "nearest" }, /how cells are sampled/);
  // Applied: one edit over both fields; again nothing changes; undo.
  const n0 = s.cellFieldValues("cell.mannings", chosen),
    d0 = s.cellFieldValues("cell.init_depth", chosen);
  const r = await s.assignMeshData({ ...base, cells: chosen, targets: [{ path: "cell.mannings", band: 1 }, { path: "cell.init_depth", band: 1 }], sampling: "auto", scale: 0, offset: 0.05 });
  assert.equal(r.changed, two.changes);
  assert.deepEqual(s.cellFieldValues("cell.init_depth", chosen), [0.05, 0.05, 0.05, 0.05, 0.05]);
  await assert.rejects(s.assignMeshData({ ...base, cells: chosen, targets: [{ path: "cell.mannings", band: 1 }, { path: "cell.init_depth", band: 1 }], sampling: "auto", scale: 0, offset: 0.05 }), /Nothing changes/);
  s.restoreMeshData(r.before);
  assert.deepEqual([s.cellFieldValues("cell.mannings", chosen), s.cellFieldValues("cell.init_depth", chosen)], [n0, d0]);
  // A refused value (a negative Manning n) changes no cell.
  await assert.rejects(s.assignMeshData({ ...base, cells: chosen, targets: [{ path: "cell.init_depth", band: 1 }, { path: "cell.mannings", band: 1 }], sampling: "auto", scale: 0, offset: -1 }), /No cell changed/);
  assert.deepEqual([s.cellFieldValues("cell.mannings", chosen), s.cellFieldValues("cell.init_depth", chosen)], [n0, d0]);
  s.close();
});

test("Bellinge from a feature layer: polygons over the footprint, points by natural neighbors, a text key; refusals", async () => {
  const s = await bellinge();
  const C = s.cells,
    ringOf = (i) => C.verts[i].map((v) => [C.vx[v], C.vy[v]]);
  const square = (x, y, w) => [
    [x, y],
    [x + w, y],
    [x + w, y + w],
    [x, y + w],
    [x, y],
  ];
  const poly = (ring, properties) => ({ parts: { points: [], lines: [], polygons: [[ring]] }, properties });
  // Two soils side by side at x = 582000 (model coordinates, EPSG:25832).
  const soils = {
    name: "soils.geojson",
    fields: [
      { name: "soil", numeric: false },
      { name: "n", numeric: true },
    ],
    features: [poly(square(580000, 6132500, 2000), { soil: "B", n: 0.025 }), poly(square(582000, 6132500, 2000), { soil: "C", n: 0.045 })],
  };
  const base = { vector: soils, sampling: "auto", scale: 10, offset: 1, cells: null };
  const plan = await s.meshAssignPlan({ ...base, targets: [{ path: "cell.mannings", field: "n" }] });
  assert.equal(plan.error, undefined);
  assert.equal(plan.fields[0].sampling, "mean", "a real field: the area-weighted mean");
  const f = plan.fields[0],
    after = new Map(f.cells.map((c, k) => [c, f.after[k]]));
  // A cell across the boundary: the shares of its footprint; one inside B: 0.025 (not scaled or offset).
  const across = f.cells.find((c) => {
      const xs = ringOf(c).map((p) => p[0]),
        ys = ringOf(c).map((p) => p[1]);
      return Math.min(...xs) < 582000 && Math.max(...xs) > 582000 && Math.min(...ys) > 6132600 && Math.max(...ys) < 6134400;
    }),
    a = overlapArea([square(580000, 6132500, 2000)], ringOf(across)),
    b = overlapArea([square(582000, 6132500, 2000)], ringOf(across));
  assert.ok(close(after.get(across), (0.025 * a + 0.045 * b) / (a + b)), after.get(across));
  const insideB = f.cells.find((c) => ringOf(c).every(([x, y]) => x > 580100 && x < 581900 && y > 6132600 && y < 6134400));
  assert.ok(close(after.get(insideB), 0.025));
  assert.ok(plan.noData > 0 && plan.noData + f.cells.length <= plan.scanned, "cells outside both soils keep their n");
  // Points: a linear initial depth by natural neighbors; outside the points' hull a cell is left alone.
  const sites = [];
  for (let x = 580000; x <= 586000; x += 1000) for (let y = 6132500; y <= 6136000; y += 700) sites.push([x + ((y / 7) % 97), y + ((x / 3) % 53)]);
  const depth = (x, y) => 0.1 + 1e-5 * (x - 580000) + 2e-5 * (y - 6132500);
  const wells = { name: "wells.geojson", fields: [{ name: "d", numeric: true }], features: sites.map((p) => ({ parts: { points: [p], lines: [], polygons: [] }, properties: { d: depth(...p) } })) };
  for (const laplace of [false, true]) {
    const nn = await s.meshAssignPlan({ vector: wells, sampling: "nn", laplace, cells: null, targets: [{ path: "cell.init_depth", field: "d" }] });
    assert.equal(nn.error, undefined);
    const g = nn.fields[0];
    assert.ok(g.cells.length > 10000 && nn.noData > 0, JSON.stringify({ changed: g.cells.length, noData: nn.noData }));
    g.cells.forEach((c, k) => {
      const r = ringOf(c),
        cx = r.reduce((t, p) => t + p[0], 0) / r.length,
        cy = r.reduce((t, p) => t + p[1], 0) / r.length;
      assert.ok(Math.abs(g.after[k] - depth(cx, cy)) < 1e-9, (laplace ? "Laplace" : "Sibson") + " cell " + c);
    });
  }
  // The lookup: the soil text as the key, per cell; cells over no soil are NoData.
  const table = { twoKey: false, entries: [{ key1: "b", key2: "", row: { method: 4, params: [61, 0.5, 7, 0, 0], dest: 0 } }], fallback: null };
  const keyed = await s.infilLookupPlan({ vector: soils, keyField: "soil", table, sampling: "majority", writeAs: "cells", keepInherited: false, cells: null });
  assert.equal(keyed.error, undefined);
  assert.ok(keyed.changes > 100 && keyed.unmatched > 100 && keyed.noData > 0, JSON.stringify({ changes: keyed.changes, unmatched: keyed.unmatched, noData: keyed.noData }));
  assert.deepEqual([...new Set(keyed.rows.map((r) => r.key))], ["B"], "the key matched case aside");
  // Refusals.
  const refused = async (o, re) => assert.match((await s.meshAssignPlan({ ...base, targets: [{ path: "cell.mannings", field: "n" }], ...o })).error, re);
  await refused({ targets: [{ path: "cell.mannings", field: "k" }] }, /Field "k" is not in soils\.geojson/);
  await refused({ targets: [{ path: "cell.mannings", field: "" }] }, /needs a source field/);
  await refused({ sampling: "mean", targets: [{ path: "cell.mannings", field: "soil" }] }, /no polygons with a soil value/);
  await refused({ sampling: "nn" }, /at least 3 point features carrying n; found 2/);
  await refused({ vector: null, raster: { name: "dem.tif", bytes: new Uint8Array(await readFile(new URL("./fixtures/rasters/dem.tif", import.meta.url))) }, place: { crs: "EPSG:25832" }, sampling: "nn", targets: [{ path: "cell.mannings", band: 1 }] }, /point layer, not a raster/);
  assert.match((await s.infilLookupPlan({ vector: soils, keyField: "nope", table, sampling: "majority", writeAs: "cells", cells: null })).error, /field that carries the classification key/);
  s.close();
});
