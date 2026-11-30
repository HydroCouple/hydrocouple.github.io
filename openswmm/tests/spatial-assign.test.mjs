// Assign spatial values (interaction phase R3a), as the desktop's groundwaterassigndialog.cpp and
// groundwaterassignment.cpp: POLYGON WKT scopes (holes, validity, the boundary counts), the scopes
// (a tag compared exactly, cell numbers, refusals), aquifer properties from a constant, a feature layer
// (centroid with the overlap refusal, area mean, invalid numbers refused, scale and offset) or a raster
// (the exact pixel ∩ cell overlap; a raster in another CRS refused); each cell's effective row (CELL,
// TAG, *), CELL rows copying it, Automatic and TAG rows with retagging, the desktop's refusals; written
// as one edit and put back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { parsePolygonWkt, resolveScope, sourceValues, cellRing } from "../spatial-assign.mjs";
import { zonalCellAreas, convexCell } from "../rasters.mjs";
import { cellCentroid } from "../vector-sample.mjs";

const decoder = new TextDecoder();
async function open(extra = "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n") {
  const text = decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url))) + extra;
  const s = new ModelSession(await create());
  s.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return s;
}
const manual = (target, value, scope, more = {}) => ({ target, route: "manual", value, scope, strategy: "CELL", ...more });
const rowsOf = (s) => s.solver.surface2d.groundwater.rows;
const square = (x, y, w) => [
  [x, y],
  [x + w, y],
  [x + w, y + w],
  [x, y + w],
  [x, y],
];

test("POLYGON WKT: holes, validity, other geometries refused", () => {
  assert.deepEqual(parsePolygonWkt("POLYGON ((0 0, 4 0, 4 4, 0 4, 0 0), (1 1, 2 1, 2 2, 1 1))").rings.length, 2);
  assert.deepEqual(parsePolygonWkt("polygon z ((0 0 1, 4 0 1, 4 4 1, 0 0 1))").rings, [[[0, 0], [4, 0], [4, 4], [0, 0]]]);
  const bad = "Enter valid polygon WKT in the mesh CRS.",
    invalid = "The scope must be a valid nonempty polygon; holes are allowed.";
  for (const t of ["", "POLYGON ((0 0, 1 0, 1 1, 0 0)", "POLYGON ((0 0, 1 x, 1 1, 0 0))", "CIRCLE (0 0 1)"]) assert.equal(parsePolygonWkt(t).error, bad, t);
  for (const t of ["POLYGON EMPTY", "MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))", "POINT (1 2)", "POLYGON ((0 0, 1 0, 1 1, 0 1))", "POLYGON ((0 0, 2 2, 2 0, 0 2, 0 0))", "POLYGON ((0 0, 1 0, 2 0, 0 0))", "POLYGON ((0 0, 4 0, 4 4, 0 4, 0 0), (5 5, 6 5, 6 6, 5 5))"])
    assert.equal(parsePolygonWkt(t).error, invalid, t);
});

test("scopes: all, a tag compared exactly, cell numbers, a polygon over area centroids, refusals", async () => {
  const s = await open();
  const n = s.cells.mannings.length,
    tagged = s.cells.tag.flatMap((t, i) => (t === "vault" ? [i] : []));
  assert.ok(n === 8 && tagged.length > 0 && tagged.length < n, JSON.stringify(s.cells.tag));
  assert.deepEqual(resolveScope(s, { mode: "all" }).cells, [...Array(n).keys()]);
  assert.deepEqual(resolveScope(s, { mode: "tag", text: "vault" }).cells, tagged);
  assert.equal(resolveScope(s, { mode: "tag", text: "VAULT" }).error, "No mesh cells are in scope.", "the engine compares tags exactly");
  assert.deepEqual(resolveScope(s, { mode: "tag", text: "" }).cells, [...Array(n).keys()].filter((i) => !tagged.includes(i)), "blank: the untagged cells");
  assert.deepEqual(resolveScope(s, { mode: "cells", text: " 3, 1,3 ," }).cells, [0, 2]);
  for (const t of ["0", "1.5", "a"]) assert.equal(resolveScope(s, { mode: "cells", text: t }).error, "Enter 1-based cell numbers separated by commas.");
  assert.equal(resolveScope(s, { mode: "cells", text: "99" }).error, "A selected cell no longer exists.");
  assert.deepEqual(resolveScope(s, { mode: "selected", cells: [5, 2] }).cells, [2, 5]);
  assert.equal(resolveScope(s, { mode: "selected", cells: [] }).error, "No mesh cells are in scope.");
  // A polygon around cell 4's area centroid, and one whose edge passes through it (the boundary counts).
  const [x, y] = cellCentroid(cellRing(s, 4));
  assert.ok(resolveScope(s, { mode: "wkt", text: "POLYGON ((" + [x - 0.01, y - 0.01] .join(" ") + ", " + [x + 0.01, y - 0.01].join(" ") + ", " + [x + 0.01, y + 0.01].join(" ") + ", " + [x - 0.01, y - 0.01].join(" ") + "))" }).cells.includes(4));
  assert.deepEqual(resolveScope(s, { mode: "wkt", text: "POLYGON ((" + [x, y - 1e-3].join(" ") + ", " + [x + 1e-3, y - 1e-3].join(" ") + ", " + [x + 1e-3, y + 1e-3].join(" ") + ", " + [x, y + 1e-3].join(" ") + ", " + [x, y - 1e-3].join(" ") + "))" }).cells, [4]);
  s.close();
});

test("aquifer CELL rows: the effective row copied, unchanged cells skipped, ranges and row checks, written and put back", async () => {
  const s = await open("\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\nCELL 3 0.7 3 0.4 0.05 2 HG0 1.5 PSI_B 0.3\n");
  const plan = await s.aquiferAssignPlan(manual("KS", 0.7, { mode: "cells", text: "1,2,3" }));
  assert.equal(plan.error, undefined, plan.error);
  assert.deepEqual([plan.cells, plan.before, plan.after], [[0, 1], [0.5, 0.5], [0.7, 0.7]], "cell 3 already has Ks 0.7 (its own row)");
  assert.deepEqual(plan.rows[0], { cell: 1, before: 0.5, after: 0.7 });
  assert.deepEqual(plan.appended.map((r) => [r.scope, r.cell, r.ks, r.zs, r.optional.HG0]), [[2, 0, 0.7, 3, -1], [2, 1, 0.7, 3, -1]]);
  // HG0 on cell 3 copies its own row (PSI_B 0.3 rides along).
  const h = await s.aquiferAssignPlan(manual("HG0", 2, { mode: "cells", text: "3" }));
  assert.deepEqual([h.appended[0].cell, h.appended[0].optional.PSI_B, h.before[0]], [2, 0.3, 1.5]);
  // Refusals, in the desktop's words.
  const refused = async (o, text) => assert.equal((await s.aquiferAssignPlan(o)).error, text);
  await refused(manual("THETA_S", 1.2, { mode: "cells", text: "1" }), "Cell 1 has an out-of-range Porosity value.");
  await refused(manual("ZS", 0, { mode: "cells", text: "1" }), "Cell 1 has an out-of-range Aquifer thickness value.");
  await refused(manual("N", 1, { mode: "cells", text: "1" }), "Cell 1 has an out-of-range Van Genuchten n value.");
  await refused(manual("THETA_R", 0.5, { mode: "cells", text: "1" }), "Cell 1: Residual water content must be less than porosity, and porosity must not exceed 1.");
  await refused(manual("HG0", 5, { mode: "cells", text: "2" }), "Cell 2: Initial saturated depth exceeds aquifer thickness.");
  await refused(manual("NOPE", 1, { mode: "all" }), "Unknown aquifer target.");
  await refused(manual("KS", "", { mode: "all" }), "Enter a finite value.");
  // Written: tags none, two rows appended; once more nothing changes; put back.
  const n0 = rowsOf(s).length;
  const r = await s.assignAquifer(manual("KS", 0.7, { mode: "cells", text: "1,2,3" }));
  assert.deepEqual([r.changed, rowsOf(s).length, rowsOf(s).at(-1).cell], [2, n0 + 2, 1]);
  await assert.rejects(s.assignAquifer(manual("KS", 0.7, { mode: "cells", text: "1,2,3" })), /Nothing changes/);
  s.restoreAquifer(r.before);
  assert.equal(rowsOf(s).length, n0);
  // No aquifer rows, or groundwater off.
  const none = await open("");
  assert.equal((await none.aquiferAssignPlan(manual("KS", 1, { mode: "all" }))).error, "Cell 1 has no authored aquifer properties. Define an aquifer row first.");
  none.close();
  s.solver.options.ext.set("GROUNDWATER", "NO");
  assert.match((await s.aquiferAssignPlan(manual("KS", 1, { mode: "all" }))).error, /^2D groundwater is off\./);
  s.close();
});

test("aquifer Automatic and TAG rows: shared record and value, the scope's own tag, retagging, refusals", async () => {
  const s = await open();
  const n = s.cells.mannings.length,
    tags0 = [...s.cells.tag];
  // All cells: some carry "vault" — retagging is refused unless allowed.
  const auto = await s.aquiferAssignPlan(manual("KS", 0.9, { mode: "all" }, { strategy: "AUTO" }));
  assert.equal(auto.notes[0], "Automatic: one CELL override per cell, because cells would be moved out of tag(s) vault, whose rows they would stop inheriting.");
  assert.equal(auto.appended.length, n);
  assert.equal((await s.aquiferAssignPlan(manual("KS", 0.9, { mode: "all" }, { strategy: "TAG" }))).error, "One TAG row cannot be written: cells would be moved out of tag(s) vault, whose rows they would stop inheriting.");
  const tag = await s.aquiferAssignPlan(manual("KS", 0.9, { mode: "all" }, { strategy: "TAG", allowRetag: true }));
  assert.deepEqual([tag.appended.length, tag.appended[0].scope, tag.appended[0].tag, tag.appended[0].ks, tag.cells.length], [1, 1, "AQUIFER_1", 0.9, n]);
  assert.deepEqual(tag.notes, ["One TAG row for tag AQUIFER_1; " + n + " cell(s) tagged for it.", "Cells leave tag(s) vault."]);
  // The scope is exactly a tag's members: that tag is reused, no cell retagged.
  const own = await s.aquiferAssignPlan(manual("KS", 0.9, { mode: "tag", text: "vault" }, { strategy: "TAG" }));
  assert.deepEqual([own.appended[0]?.tag, own.retag], ["vault", []]);
  // Refusals: an unusable tag, a tag other cells carry, values that differ, a cell with its own row.
  const why = async (o) => (await s.aquiferAssignPlan({ ...manual("KS", 0.9, { mode: "all" }), strategy: "TAG", allowRetag: true, ...o })).error;
  assert.equal(await why({ tag: "a b" }), 'One TAG row cannot be written: "a b" is not a usable tag.');
  const someVault = s.cells.tag.findIndex((t) => t === "vault");
  assert.equal(await why({ scope: { mode: "cells", text: String(someVault + 1) }, tag: "vault" }) ?? "ok", s.cells.tag.filter((t) => t === "vault").length > 1 ? "One TAG row cannot be written: tag vault is also carried by " + (s.cells.tag.filter((t) => t === "vault").length - 1) + " cell(s) outside the assignment." : "ok");
  // Written: the cells tagged, one TAG row; put back.
  const r = await s.assignAquifer(manual("KS", 0.9, { mode: "all" }, { strategy: "TAG", allowRetag: true }));
  assert.ok(s.cells.tag.every((t) => t === "AQUIFER_1"));
  assert.deepEqual(rowsOf(s).at(-1), { scope: 1, tag: "AQUIFER_1", cell: -1, ks: 0.9, zs: 3, thetaS: 0.4, thetaR: 0.05, alpha: 2 });
  s.restoreAquifer(r.before);
  assert.deepEqual([[...s.cells.tag], rowsOf(s).length], [tags0, 1]);
  // A cell with its own row cannot be covered by a TAG row: Automatic says so.
  const mine = await s.assignAquifer(manual("KS", 0.6, { mode: "cells", text: "1" }));
  const own2 = await s.aquiferAssignPlan(manual("KS", 0.9, { mode: "all" }, { strategy: "AUTO", allowRetag: true }));
  assert.equal(own2.notes[0], "Automatic: one CELL override per cell, because cell 1 has its own aquifer row, which a TAG row cannot override.");
  s.restoreAquifer(mine.before);
  // A later cell with its own row: its record differs from the first cell's.
  await s.assignAquifer(manual("KS", 0.6, { mode: "cells", text: "2" }));
  const differ = await s.aquiferAssignPlan(manual("KS", 0.6, { mode: "cells", text: "1,2" }, { strategy: "TAG", allowRetag: true }));
  assert.equal(differ.error, "One TAG row cannot be written: the cells differ in their aquifer record or assigned value.");
  s.close();
});

test("sources: a feature layer (centroid, overlap refused, area mean, invalid numbers), the exact raster overlap", async () => {
  const s = await open();
  const cells = resolveScope(s, { mode: "all" }).cells,
    rings = cells.map((i) => cellRing(s, i));
  const xs = rings.flat().map((p) => p[0]),
    ys = rings.flat().map((p) => p[1]);
  const [x0, y0, w] = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 2];
  const poly = (ring, properties) => ({ parts: { points: [], lines: [], polygons: [[ring]] }, properties });
  const layer = (features) => ({ name: "soils.geojson", fields: [{ name: "k", numeric: true }], features });
  const all = layer([poly(square(x0, y0, w), { k: 0.25 })]);
  assert.deepEqual((await sourceValues(s, cells, { route: "vector", vector: all, field: "k", sampling: "centroid", scale: 2, offset: 0.1 })).values, cells.map(() => 0.6), "scaled and offset");
  assert.deepEqual((await sourceValues(s, cells, { route: "vector", vector: all, field: "k", sampling: "area" })).values, cells.map(() => 0.25));
  const [cx, cy] = cellCentroid(rings[0]);
  const twice = layer([...all.features, poly(square(cx - 1e-3, cy - 1e-3, 2e-3), { k: 1 })]);
  assert.equal((await sourceValues(s, cells, { route: "vector", vector: twice, field: "k", sampling: "centroid" })).error, "Cell " + (cells[0] + 1) + " intersects overlapping source polygons. Resolve the conflict before assigning.");
  assert.equal((await sourceValues(s, cells, { route: "vector", vector: layer([poly(square(x0, y0, w), { k: "n/a" })]), field: "k", sampling: "area" })).error, "The source contains invalid numeric values; no assignment was prepared.");
  assert.equal((await sourceValues(s, cells, { route: "vector", vector: all, field: "q", sampling: "area" })).error, 'Field "q" is not in the source layer.');
  // A polygon over cell 1 only: the others have no value — refused, or preserved.
  const one = layer([poly(rings[0].concat([rings[0][0]]), { k: 0.8 })]);
  assert.equal((await s.aquiferAssignPlan({ target: "KS", scope: { mode: "all" }, route: "vector", vector: one, field: "k", sampling: "centroid", strategy: "CELL" })).error, "Cell 2 has no finite source value; choose an explicit NoData policy.");
  const kept = await s.aquiferAssignPlan({ target: "KS", scope: { mode: "all" }, route: "vector", vector: one, field: "k", sampling: "centroid", strategy: "CELL", skipNoData: true });
  assert.deepEqual([kept.cells, kept.skipped.length], [[0], cells.length - 1]);
  // A raster in another CRS than the model's (coupled.inp has none) is refused for area means.
  const dem = { name: "dem.tif", bytes: new Uint8Array(await readFile(new URL("./fixtures/rasters/dem.tif", import.meta.url))) };
  assert.match((await sourceValues(s, cells, { route: "raster", raster: dem, band: 1, sampling: "area", place: { crs: null } })).error, /^Area integration requires the raster and mesh to share an equivalent projected CRS\./);
  assert.equal((await sourceValues(s, cells, { route: "raster", raster: dem, band: 2, sampling: "area", place: { crs: null } })).error, "The raster has no band 2.");
  s.close();
});

test("the exact pixel ∩ cell overlap: area-weighted, no-data excluded, classes, convex cells only", () => {
  // A 4 × 2 raster, 1 m pixels, origin (0, 2), north-up: left half 1, right half 3, one no-data pixel.
  const r = { width: 4, height: 2, nodata: -9, origin: [0, 2], resolution: [1, -1], bands: [new Float32Array([1, 1, 3, 3, 1, 1, 3, -9])] };
  // A cell from x 1.5 to 2.5 over both rows: half on 1, half on 3.
  const z = zonalCellAreas(r, 0, [square(1.5, 0, 1).slice(0, 4).map(([x, y]) => [x, y * 2])], {});
  assert.deepEqual([z.means[0], z.validAreas[0], z.cellAreas[0]], [2, 2, 2]);
  // Over the no-data pixel (x 3–4, row 1 → y 0–1): only valid area counts.
  const nd = zonalCellAreas(r, 0, [[[2.5, 0], [3.5, 0], [3.5, 2], [2.5, 2]]], { scale: 2, offset: 1 });
  assert.deepEqual([nd.means[0], nd.validAreas[0], nd.cellAreas[0]], [7, 1.5, 2]);
  const cls = zonalCellAreas(r, 0, [[[0, 0], [4, 0], [4, 2], [0, 2]]], { categorical: true });
  assert.deepEqual([...cls.classAreas[0]], [[1, 4], [3, 3]]);
  assert.equal(convexCell([[0, 0], [2, 0], [1, 0.2], [1, 2]]), false);
  assert.equal(zonalCellAreas(r, 0, [[[0, 0], [2, 0], [1, 0.2], [1, 2]]], { cellIds: [6] }).error, "Cell 7 needs a nondegenerate triangle or convex quadrilateral.");
});
