// Classified infiltration lookup (interaction phase R2b), as the desktop's Assign 2D Cell Data in that
// mode: the desktop's lookup CSV read and written (one and two keys, the "*" fallback, "-" for unused
// parameters); the coupled example's 8 cells keyed by a 2 × 2 class raster (EPSG:25832, 10 m pixels:
// NW 1, NE 2, SW 3, SE 4) written as per-cell rows (unmatched keys skipped, or the fallback; a cell
// inheriting the same row left alone) or as the default of the region tag a key names; undo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { parseLookupCsv, lookupCsv, lookupRow, infilLookupPlan, assignInfilLookup } from "../mesh-assign.mjs";

const G = await import("../vendor/geotiff/geotiff.js").then((m) => m.default ?? m);
/** The class raster: 2 × 2 pixels of 10 m from (0, 20), whole numbers. */
const classes = new Uint8Array(G.writeArrayBuffer(new Uint8Array([1, 2, 3, 4]), { width: 2, height: 2, BitsPerSample: [8], SampleFormat: [1], ModelPixelScale: [10, 10, 0], ModelTiepoint: [0, 0, 0, 0, 20, 0], GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 25832 }));
async function coupled() {
  // Cells 6 and 7 (the north-east quadrant) carry the tag "2", which key 2 names (after a depth column:
  // a bare number after Manning n is the initial depth).
  const text = new TextDecoder()
    .decode(await readFile(new URL("../examples/coupled.inp", import.meta.url)))
    .replace(/^(\s*4\s+5\s+8\s+0\.018)\s+vault\s+;;/m, "$1 0 2 ;;")
    .replace(/^(\s*4\s+8\s+7\s+0\.018)\s+;;/m, "$1 0 2 ;;")
    .replace(/^\s*vault(\s+ST1)/m, "6$1");
  const s = new ModelSession(await create());
  s.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return s;
}
const table = parseLookupCsv(["# OpenSWMM 2D infiltration lookup table", "# NAME: classes", "# KEY1: class", "# key1,method,p0,p1,p2,p3,p4,dest", "1,CONSTANT,1,-,-,-,-,LOST", "2,CONSTANT,2,-,-,-,-,LOST", "3,GREEN_AMPT,3,0.5,0.25,-,-,SUBCATCH_AQUIFER"].join("\n"));

test("the desktop's lookup CSV: one and two keys, the fallback, unused parameters", () => {
  assert.deepEqual([table.name, table.key1Label, table.twoKey, table.entries.length, table.fallback], ["classes", "class", false, 3, null]);
  assert.deepEqual(table.entries[2], { key1: "3", key2: "", row: { method: 2, params: [3, 0.5, 0.25, 0, 0], dest: 1 } });
  assert.equal(lookupCsv(table), "# OpenSWMM 2D infiltration lookup table\n# NAME: classes\n# KEY1: class\n# key1,method,p0,p1,p2,p3,p4,dest\n1,CONSTANT,1,-,-,-,-,LOST\n2,CONSTANT,2,-,-,-,-,LOST\n3,GREEN_AMPT,3,0.5,0.25,-,-,SUBCATCH_AQUIFER\n");
  assert.deepEqual(parseLookupCsv(lookupCsv(table)), table, "round trip");
  const two = parseLookupCsv("# KEY1: landuse\n# KEY2: soil\nA,B,CURVE_NUMBER,80,-,7,-,-,LOST\n*,*,HORTON,3,0.5,4,7,0,LOST\nnot,a,row\n");
  assert.deepEqual([two.twoKey, two.entries.length, two.fallback.method], [true, 1, 0]);
  assert.deepEqual(lookupRow(two, "a", "b").params, [80, 0, 7, 0, 0], "keys match case aside");
  assert.equal(lookupRow(two, "A", "C").method, 0, "an unlisted pair takes the fallback");
  assert.equal(lookupRow(table, "9", ""), null, "no fallback: none");
});

test("coupled cells keyed by a class raster: per-cell rows, the fallback, inherited cells, region defaults; undo", async () => {
  const s = await coupled();
  const inf = s.solver.surface2d.infiltration;
  const base = { raster: { name: "classes.tif", bytes: classes }, place: { crs: "EPSG:25832" }, keyBand: 1, key2Band: null, table, sampling: "centroid", writeAs: "cells", keepInherited: true, cells: null };
  const plan = await infilLookupPlan(s, base);
  assert.equal(plan.error, undefined);
  assert.deepEqual([plan.changes, plan.unmatched, plan.noData, plan.scanned], [6, 2, 0, 8], "key 4 (south-east) has no row");
  const byCell = (records) => Object.fromEntries(records.filter((r) => r.cell >= 0).map((r) => [r.cell, [r.row.method, r.row.params[0], r.row.dest]]));
  assert.deepEqual(byCell(plan.records), { 0: [2, 3, 1], 1: [2, 3, 1], 4: [5, 1, 0], 5: [5, 1, 0], 6: [5, 2, 0], 7: [5, 2, 0] });
  // With a fallback the south-east cells take it.
  const fallback = { ...table, fallback: { method: 5, params: [9, 0, 0, 0, 0], dest: 0 } };
  assert.equal((await infilLookupPlan(s, { ...base, table: fallback })).changes, 8);
  // A cell already inheriting its row through its tag is left alone (keep inherited).
  inf.replaceAuthoredRows([{ cell: -1, tag: "2", row: { method: 5, params: [2, 0, 0, 0, 0], dest: 0 }, destExplicit: false }]);
  const kept = await infilLookupPlan(s, base);
  assert.deepEqual([kept.changes, kept.inherited], [4, 2]);
  assert.equal((await infilLookupPlan(s, { ...base, keepInherited: false })).changes, 6);
  inf.replaceAuthoredRows([]);
  // Region defaults: key 2 names the tag "2"; keys 1 and 3 name no tag.
  const region = await infilLookupPlan(s, { ...base, writeAs: "tag" });
  assert.deepEqual([region.changes, region.unmatchedTags, region.unmatched], [1, 2, 1]);
  assert.deepEqual(region.records.map((r) => [r.cell, r.tag, r.row.params[0]]), [[-1, "2", 2]]);
  // Applied (per cell), again nothing, undone (the infiltration group's restore).
  const r = await assignInfilLookup(s, base);
  assert.equal(r.changed, 6);
  assert.deepEqual(byCell(inf.authoredRows()), byCell(plan.records));
  await assert.rejects(assignInfilLookup(s, base), /Nothing changes/);
  s.setGroup("cell", "0", "infiltration", { restore: r.restore });
  assert.deepEqual(inf.authoredRows(), []);
  // Refusals.
  assert.match((await infilLookupPlan(s, { ...base, table: { ...table, entries: [] } })).error, /Add lookup rows/);
  assert.match((await infilLookupPlan(s, { ...base, sampling: "mean" })).error, /Keys are classes/);
  assert.match((await infilLookupPlan(s, { ...base, keyBand: 2 })).error, /bands 1 to 1/);
  s.close();
});
