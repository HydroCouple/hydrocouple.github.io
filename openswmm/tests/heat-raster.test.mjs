// Heat properties from a raster (interaction phase R1), as the desktop's sampleHeatRaster: Bellinge
// (EPSG:25832) and the GDAL test DEM (tests/fixtures/rasters/dem.tif, the same CRS): nodes at their
// coordinates, conduits along their length, 2D cells over their footprint; out-of-range values
// skipped, unchanged ones dropped; the desktop's refusals; written as Spatial properties rows (one edit),
// undo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { heatRasterPlan, assignHeatRaster } from "../heat-raster.mjs";
import { readHeatRows, setHeatRows } from "../heat.mjs";
import { openRaster, valueAt, pixelOf } from "../rasters.mjs";

async function bellinge() {
  const dir = new URL("../examples/bellinge/", import.meta.url),
    names = ["BellingeSWMM_v021_nopervious.inp", "BellingeSWMM_v021_nopervious.2dm", "rg_bellinge_2012-06-28_30.dat"];
  const inputs = Object.fromEntries(await Promise.all(names.map(async (n) => [n, new Uint8Array(await readFile(new URL(n, dir)))])));
  const s = new ModelSession(await create());
  s.open({ name: names[0], entry: names[0], inputs, anchor: null, split: false });
  return s;
}

test("Bellinge: nodes, conduits and cells sampled from the DEM; ranges, refusals, tags; applied as one edit, undone", async () => {
  const s = await bellinge();
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/rasters/dem.tif", import.meta.url)));
  const raster = { name: "dem.tif", bytes },
    base = { raster, place: { crs: "EPSG:25832" }, band: 1, samples: 20, tag: "" };
  const dem = await openRaster("dem.tif", bytes);
  // Nodes: the value of the pixel under each.
  const nodes = await heatRasterPlan(s, { ...base, property: "LANDCOVER_TEMPERATURE", scope: "NODE" });
  assert.equal(nodes.error, undefined);
  assert.ok(nodes.valid > 900 && nodes.changing === nodes.valid && nodes.range === 0, JSON.stringify({ ...nodes, rows: undefined, changes: undefined }));
  const first = nodes.changes[0],
    [x, y] = s.solver.spatial.nodeCoord(first.element);
  assert.equal(first.value, valueAt(dem, 0, ...pixelOf(dem, x, y)));
  assert.deepEqual(Object.keys(nodes.rows[0]), ["object", "before", "after", "source"]);
  assert.deepEqual([nodes.rows[0].before, nodes.rows[0].source], [null, "dem.tif · band 1"]);
  // Conduits along their length; cells over their footprint.
  const links = await heatRasterPlan(s, { ...base, property: "BED_THICKNESS", scope: "LINK", samples: 5 });
  assert.ok(links.valid > 500, String(links.valid));
  const cells = await heatRasterPlan(s, { ...base, property: "GROUND_TEMPERATURE", scope: "CELL2D" });
  assert.ok(cells.valid > 20000, String(cells.valid));
  assert.match(cells.changes[0].element, /^\d+$/, "cells numbered from 1");
  // Porosity is 0–1: the DEM's 10–20 is out of range everywhere.
  const porosity = await heatRasterPlan(s, { ...base, property: "MESH_POROSITY", scope: "CELL2D" });
  assert.deepEqual([porosity.valid, porosity.range > 20000], [0, true]);
  // The desktop's refusals.
  for (const o of [
    { property: "BED_THICKNESS", scope: "NODE" },
    { property: "MESH_POROSITY", scope: "LINK" },
    { property: "GROUND_SOURCE", scope: "LINK" },
    { property: "ALBEDO", scope: "NODE", band: 2 },
  ])
    assert.match((await heatRasterPlan(s, { ...base, ...o })).error, /Choose a valid property, object type and raster band/);
  assert.match((await heatRasterPlan(s, { ...base, property: "ALBEDO", scope: "NODE", place: {} })).error, /Assign a coordinate system/);
  assert.match((await heatRasterPlan(s, { ...base, property: "GROUND_TEMPERATURE", scope: "CELL2D", tag: "no-such-tag" })).error, /No 2D cells match/);
  assert.equal((await heatRasterPlan(s, { ...base, property: "LANDCOVER_TEMPERATURE", scope: "NODE", tag: "no-such-tag" })).valid, 0);
  // Applied: Spatial properties rows, one per node; again, nothing changes; undo.
  const before = readHeatRows(s, "heatSpatial");
  const r = await assignHeatRaster(s, { ...base, property: "LANDCOVER_TEMPERATURE", scope: "NODE" });
  assert.equal(r.changed, nodes.changing);
  const rows = readHeatRows(s, "heatSpatial");
  assert.equal(rows.length, before.length + nodes.changing);
  assert.deepEqual(rows.find((x) => x.values.element === first.element).values, { property: "LANDCOVER_TEMPERATURE", scope: "NODE", element: first.element, value: first.value });
  await assert.rejects(assignHeatRaster(s, { ...base, property: "LANDCOVER_TEMPERATURE", scope: "NODE" }), /Nothing changes/);
  assert.equal((await heatRasterPlan(s, { ...base, property: "LANDCOVER_TEMPERATURE", scope: "NODE" })).rows.length, 0);
  setHeatRows(s, "heatSpatial", r.before);
  assert.deepEqual(readHeatRows(s, "heatSpatial"), before);
  s.close();
});
