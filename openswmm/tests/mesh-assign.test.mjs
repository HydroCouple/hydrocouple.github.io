// Assign 2D Cell Data from a raster (interaction phase R2a), as the desktop's numeric targets: Bellinge
// (EPSG:25832) and the GDAL test DEM (tests/fixtures/rasters/dem.tif): Manning n and initial depth from
// band 1, scaled and offset, at each cell's centroid (bilinear) or over its footprint (the mean of the
// pixels inside, or automatic: a float band is a surface, its mean); all or the selected cells;
// unchanged values dropped; refusals; every field written as one edit, a refused value puts all back,
// undo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { openRaster, pixelOf, bilinearAt, cellValues, integerBand } from "../rasters.mjs";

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
