// Assign spatial values (interaction phase R3a), as the desktop's groundwaterassigndialog.cpp and
// groundwaterassignment.cpp: POLYGON WKT scopes (holes, validity, the boundary counts), the scopes
// (a tag compared exactly, cell numbers, refusals), aquifer properties from a constant, a feature layer
// (centroid with the overlap refusal, area mean, invalid numbers refused, scale and offset) or a raster
// (the exact pixel ∩ cell overlap; a raster in another CRS refused); each cell's effective row (CELL,
// TAG, *), CELL rows copying it, Automatic and TAG rows with retagging, the desktop's refusals; written
// as one edit and put back. R3b: the surface-quality rows ([2D_COVERAGES], [2D_LOADINGS], [2D_CURB_LENGTH],
// [2D_INITIAL_QUALITY]) as the desktop's row service: their species (no wall species), CELL rows, Automatic,
// one TAG row with retagging (an emptied tag's rows kept), land-use shares from a feature layer's classes,
// the class lookup, buildup's integrated mass, the lock; Qt's number texts. R3c: the groundwater initial
// concentration ([GW_INITIAL_QUALITY]): the species the aquifer carries with their units, CELL rows by the
// desktop's per-cell transport path (active aquifer, SIGMA soil layers, upserts), Automatic and one GW_IQ_n
// TAG row by the row service, the engine's sign rule, the FILE refusals, the groundwater lock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { parsePolygonWkt, resolveScope, sourceValues, cellRing, parseClassLookup, sharesToPercents, gText } from "../spatial-assign.mjs";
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

const quality = "\n[POLLUTANTS]\nTSS MG/L 0 0 0 0 NO * 0 0 0\n\n[LANDUSES]\nURBAN 0 0 0\nPARK 0 0 0\n";
const reactions = "[REACTION_OPTIONS]\nAREA_UNITS M2\n[REACTION_SPECIES]\nBULK X MG\nWALL W UG\n[REACTION_PIPES]\nRATE X -0.1*X\nRATE W 0\n[REACTION_TANKS]\nRATE X 0\n";
const coverage = (scope, more = {}) => ({ target: "SQ_COVERAGE", route: "manual", landUse: "URBAN", value: 60, scope, strategy: "AUTO", ...more });

test("Qt's number texts, the class lookup and land-use shares", () => {
  assert.deepEqual([gText(0.5), gText(100000), gText(120000), gText(0.0001), gText(0.001), gText(1 / 3, 6), gText(1234567, 6), gText(3e-7, 15)], ["0.5", "1e+05", "120000", "1e-04", "0.001", "0.333333", "1.23457e+06", "3e-07"]);
  const uses = ["URBAN", "PARK"];
  assert.deepEqual([...parseClassLookup(" 1=urban, 2 = Park,", uses).lookup], [["1", "URBAN"], ["2", "PARK"]], "land uses matched without case");
  assert.deepEqual(parseClassLookup("", uses).lookup.size, 0);
  for (const bad of ["1=Forest", "=URBAN", "URBAN"]) assert.equal(parseClassLookup(bad, uses).error, 'Class lookup entry "' + bad + '" must read class=land use, with a land use from [LANDUSES].');
  const by = sharesToPercents(new Map([["1", 0.5], ["3", 0.25]]), new Map([["1", "URBAN"]]), uses);
  assert.deepEqual([[...by.percents], by.lost], [[["URBAN", 50]], 0.25]);
  assert.deepEqual([...sharesToPercents(new Map([["park", 0.4]]), new Map(), uses).percents], [["PARK", 40]], "no lookup: classes are land-use names");
});

test("surface-quality rows: species without wall species, coverage as CELL rows, Automatic, one TAG row, retagging, written and put back", async () => {
  const s = await open(quality);
  s.setReactions(reactions);
  const info = s.spatialAssignInfo();
  assert.deepEqual(info.targets.filter((x) => x.kind === "rows").map((x) => [x.key, x.lock]), [["SQ_COVERAGE", null], ["SQ_LOADING", null], ["SQ_CURB", null], ["SQ_INITIAL", null]]);
  assert.deepEqual([info.landUses, info.loadingSpecies.map(([v]) => v), info.surfaceSpecies.map(([v]) => v)], [["URBAN", "PARK"], ["TSS", "X"], ["TSS", "X"]]);
  assert.equal(info.targets.find((x) => x.key === "SQ_LOADING").units, "Initial buildup: kg/ha (project units), divided among the cell's covered land uses.");
  const tags0 = [...s.cells.tag],
    vault = tags0.indexOf("vault");
  assert.ok(vault >= 2 && tags0.filter((g) => g === "vault").length === 1, JSON.stringify(tags0));
  // CELL rows on cells 1 and 2.
  const cells = await s.rowAssignPlan(coverage({ mode: "cells", text: "1,2" }, { strategy: "CELL" }));
  assert.equal(cells.error, undefined, cells.error);
  assert.deepEqual([cells.section, cells.cells, cells.rows[0], cells.tagRow, cells.notes, cells.changed], ["[2D_COVERAGES]", [0, 1], { cell: 1, before: "(none)", after: "URBAN 60 %" }, false, [], true]);
  assert.deepEqual(cells.after, [{ scope: "CELL", target: "1", values: { URBAN: 60 } }, { scope: "CELL", target: "2", values: { URBAN: 60 } }]);
  // Automatic: two untagged cells get one TAG row under a new tag; one cell stays a CELL row.
  const auto = await s.rowAssignPlan(coverage({ mode: "cells", text: "1,2" }));
  assert.deepEqual([auto.tagRow, auto.tag, auto.retag, auto.notes], [true, "COVERAGE_1", [[0, "", "COVERAGE_1"], [1, "", "COVERAGE_1"]], ["Automatic: one TAG row (COVERAGE_1), because every cell gets the same value.", "2 cell(s) are tagged COVERAGE_1."]]);
  assert.equal((await s.rowAssignPlan(coverage({ mode: "cells", text: "1" }))).notes[0], "Automatic: one CELL row per cell, because only one cell is assigned.");
  // Written: the tags, then the row; read back as the cells' effective value; put back.
  const r = await s.assignRows(coverage({ mode: "cells", text: "1,2" }));
  assert.deepEqual([r.changed, s.cells.tag.slice(0, 2), s.scopedRows("coverage").rows], [2, ["COVERAGE_1", "COVERAGE_1"], [{ scope: "TAG", target: "COVERAGE_1", values: { URBAN: 60 } }]]);
  const again = await s.rowAssignPlan(coverage({ mode: "cells", text: "1" }, { strategy: "CELL" }));
  assert.deepEqual([again.unchanged, again.cells, again.changed], [[0], [], false]);
  await assert.rejects(s.assignRows(coverage({ mode: "cells", text: "1" }, { strategy: "CELL" })), /Nothing changes/);
  s.restoreRows(r.before);
  assert.deepEqual([[...s.cells.tag], s.scopedRows("coverage").rows], [tags0, []]);
  // All cells: the vault cell would leave its tag, whose buildup row it stops inheriting.
  s.setScopedRows("loading", [{ scope: "TAG", target: "vault", values: { species: "TSS", value: 3 } }]);
  const leave = "1 cell(s) leave tag vault and stop inheriting its [2D_LOADINGS] rows";
  assert.equal((await s.rowAssignPlan(coverage({ mode: "all" }, { strategy: "TAG" }))).error, "One TAG row cannot be written: cells would be moved out of another tag (" + leave + ").");
  assert.equal((await s.rowAssignPlan(coverage({ mode: "all" }))).notes[0], "Automatic: one CELL row per cell, because cells would be moved out of another tag (" + leave + ").");
  const moved = await s.rowAssignPlan(coverage({ mode: "all" }, { strategy: "TAG", allowRetag: true, tag: "LAND" }));
  assert.deepEqual(moved.notes, ["8 cell(s) are tagged LAND.", "Retagged: " + leave + "."]);
  const w = await s.assignRows(coverage({ mode: "all" }, { strategy: "TAG", allowRetag: true, tag: "LAND" }));
  assert.ok(s.cells.tag.every((g) => g === "LAND"));
  assert.deepEqual(s.scopedRows("loading").rows, [{ scope: "TAG", target: "vault", values: { species: "TSS", value: 3 } }], "the emptied tag's rows stay, as the desktop's row model");
  s.restoreRows(w.before);
  assert.deepEqual([[...s.cells.tag], s.scopedRows("coverage").rows], [tags0, []]);
  // A CELL row under a TAG row is replaced by it.
  await s.assignRows(coverage({ mode: "cells", text: "1" }, { strategy: "CELL", value: 30 }));
  assert.equal((await s.rowAssignPlan(coverage({ mode: "cells", text: "1,2" }))).notes.at(-1), "1 CELL row(s) of these cells are replaced by the TAG row.");
  // Refusals, in the desktop's words.
  const why = async (o) => (await s.rowAssignPlan(coverage({ mode: "cells", text: "1,2" }, o))).error;
  assert.equal(await why({ strategy: "TAG", tag: "a b" }), "One TAG row cannot be written: \"a b\" is not a usable tag (no spaces, quotes, ';' or brackets; at most 60 characters).");
  assert.equal(await why({ strategy: "TAG", tag: "vault", allowRetag: true }), "One TAG row cannot be written: tag vault is also carried by 1 cell(s) outside the assignment, which the TAG row would change too.");
  assert.equal(await why({ value: 120 }), "Cell 1: a coverage percent must be 0 to 100.");
  assert.equal(await why({ landUse: "NOPE" }), '"NOPE" is not a land use of the model.');
  assert.equal(await why({ landUse: "" }), "The model has no land uses; add them under [LANDUSES].");
  assert.equal(await why({ route: "vector", lookup: "1=Forest" }), 'Class lookup entry "1=Forest" must read class=land use, with a land use from [LANDUSES].');
  assert.equal(await why({ route: "raster", lookup: "" }), "Raster classes are numbers: enter a class lookup such as 1=Urban, 2=Grass.");
  assert.equal(await why({ route: "vector", field: "" }), "Choose the field that holds each polygon's land-use class.");
  s.close();
});

test("land-use shares from a feature layer; buildup, curb length and initial concentration; the lock", async () => {
  const s = await open(quality);
  s.setReactions(reactions);
  const all = resolveScope(s, { mode: "all" }).cells,
    rings = all.map((i) => cellRing(s, i)),
    xs = rings.flat().map((p) => p[0]),
    ys = rings.flat().map((p) => p[1]);
  const [x0, y0, w] = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 2];
  const poly = (ring, properties) => ({ parts: { points: [], lines: [], polygons: [[ring]] }, properties });
  const layer = (features) => ({ name: "landuse.geojson", fields: [{ name: "lu", numeric: false }], features });
  // One polygon of class "urban" over the mesh: every cell all URBAN (no lookup: classes are land-use names).
  const shares = await s.rowAssignPlan(coverage({ mode: "all" }, { route: "vector", vector: layer([poly(square(x0, y0, w), { lu: "urban" })]), field: "lu", lookup: "", strategy: "CELL" }));
  assert.equal(shares.error, undefined, shares.error);
  assert.ok(shares.after.every((r) => Object.keys(r.values).join() === "URBAN" && Math.abs(r.values.URBAN - 100) < 1e-9));
  assert.match(shares.notes[0], /^Land-use shares: 100 % of the selected area maps to land uses, 0 % lies in classes without a land use, \S+ % has no polygon\.$/);
  // Through a lookup that maps no class here: nothing usable.
  assert.equal((await s.rowAssignPlan(coverage({ mode: "all" }, { route: "vector", vector: layer([poly(square(x0, y0, w), { lu: "7" })]), field: "lu", lookup: "1=URBAN" }))).error, "Cell 1 has no source value. Choose to preserve cells without coverage, or fix the source.");
  const overlap = layer([poly(square(x0, y0, w), { lu: "URBAN" }), poly(square(x0, y0, w), { lu: "PARK" })]);
  assert.equal((await s.rowAssignPlan(coverage({ mode: "all" }, { route: "vector", vector: overlap, field: "lu" }))).error, "Cell 1 is covered by overlapping source polygons (200 % of its area). Resolve the overlap before assigning shares.");
  const dem = { name: "dem.tif", bytes: new Uint8Array(await readFile(new URL("./fixtures/rasters/dem.tif", import.meta.url))) };
  assert.match((await s.rowAssignPlan(coverage({ mode: "all" }, { route: "raster", raster: dem, band: 1, lookup: "1=URBAN", place: { crs: null } }))).error, /^Area integration requires the raster and mesh to share an equivalent projected CRS\./);
  // Buildup on every cell: the vault cell keeps Automatic to CELL rows; the species as the model spells it; the integrated mass.
  const load = await s.rowAssignPlan({ target: "SQ_LOADING", route: "manual", value: 5, species: "tss", scope: { mode: "all" }, strategy: "AUTO" });
  assert.equal(load.notes[0], "Automatic: one CELL row per cell, because cells would be moved out of another tag (1 cell(s) leave tag vault (no TAG rows use it)).");
  assert.deepEqual(load.after[0], { scope: "CELL", target: "1", values: { species: "TSS", value: 5 } });
  const area = rings.reduce((a, r) => a + Math.abs(r.reduce((t, p, i) => t + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2), 0);
  const mass = Number(/^Integrated initial buildup over the assigned cells: (\S+) kg\.$/.exec(load.notes.at(-1))[1]);
  assert.ok(Math.abs(mass - (5 * area) / 10000) <= 1e-12 * mass, load.notes.at(-1));
  assert.deepEqual((await s.rowAssignPlan({ target: "SQ_LOADING", route: "manual", value: 2, species: "X", scope: { mode: "cells", text: "1" }, strategy: "CELL" })).after, [{ scope: "CELL", target: "1", values: { species: "X", value: 2 } }], "a reaction species builds up");
  assert.equal((await s.rowAssignPlan({ target: "SQ_LOADING", route: "manual", value: 2, species: "W", scope: { mode: "all" } })).error, "Choose a species from the model.", "not a wall species");
  assert.equal((await s.rowAssignPlan({ target: "SQ_LOADING", route: "manual", value: -1, species: "TSS", scope: { mode: "all" } })).error, "Cell 1 has a nonfinite or negative value.");
  // A curb length of 0, written.
  const curb = { target: "SQ_CURB", route: "manual", value: 0, scope: { mode: "cells", text: "1" }, strategy: "CELL" };
  assert.deepEqual((await s.rowAssignPlan(curb)).rows, [{ cell: 1, before: "(none)", after: "0" }]);
  await s.assignRows(curb);
  assert.deepEqual(s.scopedRows("curb").rows, [{ scope: "CELL", target: "1", values: { length: 0 } }]);
  // Initial concentration: the surface species, not a wall species.
  assert.equal((await s.rowAssignPlan({ target: "SQ_INITIAL", route: "manual", value: 1.5, species: "x", scope: { mode: "cells", text: "1" }, strategy: "CELL" })).rows[0].after, "1.5");
  assert.equal((await s.rowAssignPlan({ target: "SQ_INITIAL", route: "manual", value: 1.5, species: "W", scope: { mode: "all" } })).error, "Choose a species from the model.");
  // Water quality off: locked, in the desktop's words.
  s.solver.options.set("IGNORE_QUALITY", "YES");
  assert.match((await s.rowAssignPlan(curb)).error, /^Water quality is off\./);
  assert.match(s.spatialAssignInfo().targets.find((x) => x.key === "SQ_CURB").lock, /^Water quality is off\./);
  s.close();
});

const iq = (scope, more = {}) => ({ target: "INITIAL_QUALITY", route: "manual", value: 2, species: "TSS", zone: 0, layer: 1, scope, strategy: "AUTO", ...more });

test("groundwater initial concentration: species with units, CELL rows by the per-cell path, Automatic, one TAG row, written and put back", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  s.setReactions(reactions);
  const info = s.spatialAssignInfo();
  assert.deepEqual(info.targets.map((x) => x.key).slice(10, 13), ["L", "INITIAL_QUALITY", "SQ_COVERAGE"], "after the aquifer properties, as the desktop's list");
  assert.deepEqual(info.targets.find((x) => x.key === "INITIAL_QUALITY"), { key: "INITIAL_QUALITY", label: "Initial species concentration", kind: "gwquality", units: "", lock: null });
  assert.deepEqual(info.gwSpecies, [{ id: "TSS", units: "mg/L" }, { id: "X", units: "MG" }], "no wall species");
  const tags0 = [...s.cells.tag];
  // CELL rows: the per-cell transport path, each cell's own row.
  const cell = await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { strategy: "CELL" }));
  assert.equal(cell.error, undefined, cell.error);
  assert.deepEqual([cell.kind, cell.section, cell.cells, cell.rows[0], cell.skipped, cell.notes, cell.changed], ["gwquality", "[GW_INITIAL_QUALITY]", [0, 1], { cell: 1, before: "Preserved / checked upsert", after: "2" }, [], [], true]);
  const two = [1, 2].map((c) => ({ scope: "CELL", target: String(c), values: { zone: "SAT", species: "TSS", value: 2 } }));
  assert.deepEqual(cell.after, two);
  const w = await s.assignRows(iq({ mode: "cells", text: "1,2" }, { strategy: "CELL" }));
  assert.deepEqual([w.changed, s.scopedRows("gwInitialQuality").rows], [2, two]);
  // An equal CELL row is left alone; another value replaces the cell's row in place.
  const again = await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { strategy: "CELL" }));
  assert.deepEqual([again.cells, again.changed], [[], false]);
  await assert.rejects(s.assignRows(iq({ mode: "cells", text: "1,2" }, { strategy: "CELL" })), /Nothing changes/);
  assert.deepEqual((await s.rowAssignPlan(iq({ mode: "cells", text: "2" }, { strategy: "CELL", value: 4 }))).after.map((r) => r.values.value), [2, 4]);
  s.restoreRows(w.before);
  assert.deepEqual(s.scopedRows("gwInitialQuality").rows, []);
  // Automatic: one value on two untagged cells is one GW_IQ_1 TAG row; all cells (the vault cell would leave its tag) take the per-cell path.
  const auto = await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }));
  assert.deepEqual([auto.kind, auto.section, auto.tagRow, auto.tag, auto.after], ["rows", "[GW_INITIAL_QUALITY]", true, "GW_IQ_1", [{ scope: "TAG", target: "GW_IQ_1", values: { zone: "SAT", species: "TSS", value: 2 } }]]);
  const all = await s.rowAssignPlan(iq({ mode: "all" }));
  assert.deepEqual([all.kind, all.cells.length, all.notes], ["gwquality", 8, ["Automatic: one CELL row per cell, because cells would be moved out of another tag (1 cell(s) leave tag vault (no TAG rows use it))."]]);
  const t = await s.assignRows(iq({ mode: "cells", text: "1,2" }, { zone: 1, species: "X" }));
  assert.deepEqual([s.cells.tag.slice(0, 2), s.scopedRows("gwInitialQuality").rows], [["GW_IQ_1", "GW_IQ_1"], [{ scope: "TAG", target: "GW_IQ_1", values: { zone: "UNSAT", species: "X", value: 2 } }]]);
  // A TAG row of another zone is another key: the SAT rows of these cells are their own.
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }))).rows[0].before, "(none)");
  s.restoreRows(t.before);
  assert.deepEqual([[...s.cells.tag], s.scopedRows("gwInitialQuality").rows], [tags0, []]);
  s.close();
});

test("groundwater initial concentration: the sign, the species, soil layers, an active aquifer, FILE, the lock", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  s.setReactions(reactions);
  // The engine's sign rule: water age and temperature may start negative, a concentration may not.
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1" }, { strategy: "CELL", value: -1 }))).error, "This species does not accept negative initial concentrations.");
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { value: -1 }))).error, "Cell 1 has a nonfinite or negative value.");
  s.solver.options.set("WATER_AGE", "YES");
  assert.deepEqual(s.spatialAssignInfo().gwSpecies.at(-1), { id: "__WATER_AGE__", units: "s" });
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1" }, { strategy: "CELL", value: -1, species: "__WATER_AGE__" }))).rows[0].after, "-1");
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { value: -1, species: "__WATER_AGE__" }))).tagRow, true);
  // A species the aquifer carries, with units: not a wall species, nor one its transport switches leave out.
  const units = "Choose a species with verified native concentration units.";
  assert.equal((await s.rowAssignPlan(iq({ mode: "all" }, { species: "W" }))).error, units);
  assert.equal((await s.rowAssignPlan(iq({ mode: "all" }, { species: "tss" }))).error, units, "the exact species");
  const tr = s.solver.surface2d.groundwater.transport;
  tr.options.set("TRANSPORT_POLLUTANTS", "NO");
  assert.equal((await s.rowAssignPlan(iq({ mode: "all" }))).error, units);
  tr.options.set("TRANSPORT_POLLUTANTS", "YES");
  // Soil layers: per cell, under layered chemistry, in a SIGMA column holding the layer.
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { zone: 2, strategy: "TAG" }))).error, "One TAG row cannot be written: soil-layer values are written per cell.");
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { zone: 2 }))).error, "Enable separate soil-layer chemistry in Groundwater Options before assigning a layer value.");
  const g = s.solver.surface2d.groundwater;
  g.options.set("CLOSURE", "SIGMA");
  g.options.set("M_LAYERS", "3");
  tr.options.set("UNSAT_TRANSPORT", "LAYERED");
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { zone: 2, layer: 4 }))).error, "Each selected cell must use a SIGMA column containing the requested soil layer.");
  const layer = await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { zone: 2, layer: 3 }));
  assert.deepEqual([layer.kind, layer.notes, layer.after[0]], ["gwquality", ["Automatic: one CELL row per cell, because soil-layer values are written per cell."], { scope: "CELL", target: "1", values: { zone: "LAYER 3", species: "TSS", value: 2 } }]);
  await s.assignRows(iq({ mode: "cells", text: "1,2" }, { zone: 2, layer: 3 }));
  assert.deepEqual(s.scopedRows("gwInitialQuality").rows.map((r) => r.values.zone), ["LAYER 3", "LAYER 3"]);
  // Cell 1's own aquifer row: an ENSLAVED closure, or more layers.
  const star = s.scopedRows("aquifer").rows[0];
  s.setScopedRows("aquifer", [star, { scope: "CELL", target: "1", values: { ...star.values, closure: "ENSLAVED" } }]);
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1" }, { zone: 2, layer: 1 }))).error, "Each selected cell must use a SIGMA column containing the requested soil layer.");
  s.setScopedRows("aquifer", [star, { scope: "CELL", target: "1", values: { ...star.values, closure: "SIGMA", "x:M_LAYERS": 5 } }]);
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1" }, { zone: 2, layer: 5 }))).changed, true);
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "2" }, { zone: 2, layer: 5 }))).error, "Each selected cell must use a SIGMA column containing the requested soil layer.");
  // An active aquifer: only the vault cell has one.
  s.setScopedRows("aquifer", [{ ...star, scope: "TAG", target: "vault" }]);
  const vault = String(s.cells.tag.indexOf("vault") + 1);
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1," + vault }, { strategy: "CELL" }))).error, "A selected cell has no active authored aquifer. Define aquifer properties before assigning transport.");
  assert.deepEqual((await s.rowAssignPlan(iq({ mode: "cells", text: vault }, { strategy: "CELL" }))).cells, [Number(vault) - 1]);
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }))).tagRow, true, "a TAG row is the row service's: no aquifer check, as the desktop's");
  // A FILE reference owns the initial quality.
  tr.initialQualityFile = "iq.csv";
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: "1,2" }, { strategy: "TAG" }))).error, "One TAG row cannot be written: [GW_INITIAL_QUALITY] rows come from a FILE reference.");
  assert.equal((await s.rowAssignPlan(iq({ mode: "cells", text: vault }))).error, "Initial-quality rows are linked to a FILE source. Edit that source before assigning cell values.");
  tr.initialQualityFile = "";
  // 2D groundwater off: locked, in the desktop's words.
  s.solver.options.ext.set("GROUNDWATER", "NO");
  assert.match((await s.rowAssignPlan(iq({ mode: "all" }))).error, /^2D groundwater is off\./);
  assert.match(s.spatialAssignInfo().targets.find((x) => x.key === "INITIAL_QUALITY").lock, /^2D groundwater is off\./);
  s.close();
});
