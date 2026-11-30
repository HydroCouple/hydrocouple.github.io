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
// TAG row by the row service, the engine's sign rule, the FILE refusals, the groundwater lock. R3d: injection /
// extraction sources ([GW_SOURCES]) appended per cell, as a region total split by area, or as one TAG source; species
// terms and series with the desktop's checks; one source per point feature (CELL, XY, names, unplaced points
// listed); a raster's water flux density integrated over the exact pixel ∩ cell overlap. R3e: the whole-mesh
// reviews of ET and seepage defaults and of infiltration ownership. Follow-up: a retag never leaves a tag on no cell
// while rows the engine then refuses still use it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { parsePolygonWkt, resolveScope, sourceValues, cellRing, parseClassLookup, sharesToPercents, gText, polygonArea, pointInPolygonOrEdge, orphanedTagReason, tagReferences } from "../spatial-assign.mjs";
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
  assert.deepEqual(info.targets.map((x) => x.key).slice(10, 16), ["L", "INFILTRATION_OWNERSHIP", "ET_POLICY", "INITIAL_QUALITY", "FLOW", "SQ_COVERAGE"], "after the aquifer properties, as the desktop's list");
  assert.deepEqual(info.targets.find((x) => x.key === "INITIAL_QUALITY"), { key: "INITIAL_QUALITY", label: "Initial species concentration", kind: "gwquality", units: "", lock: null });
  assert.deepEqual(info.gwSpecies, [{ id: "TSS", units: "mg/L", massUnits: "mg/s" }, { id: "X", units: "MG", massUnits: "" }], "no wall species");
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
  assert.deepEqual(s.spatialAssignInfo().gwSpecies.at(-1), { id: "__WATER_AGE__", units: "s", massUnits: "" });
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

const src = (scope, more = {}) => ({ target: "FLOW", route: "manual", value: 0.01, scope, strategy: "CELL", sourceName: "Assigned", distribution: "cell", flowSeries: "", pointPlacement: "CELL", pointName: "", terms: [], ...more });
const conc = { species: "TSS", kind: "CONC", value: 5, series: "", field: "" };

test("injection / extraction sources: per cell, a region total, one TAG source, terms and series, written and put back", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  s.setReactions(reactions);
  const info = s.spatialAssignInfo();
  assert.deepEqual(info.targets.find((x) => x.key === "FLOW"), { key: "FLOW", label: "Add injection / extraction sources", kind: "sources", units: "Flow: m³/s, independent of project length units. Series values keep their authored times; preview lists only the currently authored constant or series reference.", lock: null });
  assert.deepEqual(info.series, ["RAIN_TS", "TIDAL_TS"]);
  const tags0 = [...s.cells.tag];
  // One source per cell, with a concentration term.
  const cell = await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, { terms: [conc] }));
  assert.equal(cell.error, undefined, cell.error);
  assert.deepEqual([cell.kind, cell.cells, cell.rows[0], cell.skipped, cell.summary, cell.changed], ["sources", [0, 1], { cell: 1, before: "Preserved / checked upsert", after: "0.01 × 1" }, [], " Total authored constant flow: 0.02 m³/s.", true]);
  const term = { species: "TSS", kind: "CONC", value: 5, series: "" };
  assert.deepEqual(cell.after.map((r) => [r.name, r.scope, r.target, r.flow, r.scale, r.terms]), [["Assigned_cell_1", "CELL", "1", 0.01, 1, [term]], ["Assigned_cell_2", "CELL", "2", 0.01, 1, [term]]]);
  const w = await s.assignSources(src({ mode: "cells", text: "1,2" }, { terms: [conc] }));
  assert.deepEqual([w.changed, s.gwSources().rows.map((r) => [r.name, r.target, r.flow, r.terms.length])], [2, [["Assigned_cell_1", "1", 0.01, 1], ["Assigned_cell_2", "2", 0.01, 1]]]);
  assert.equal((await s.sourceAssignPlan(src({ mode: "cells", text: "1" }))).after.at(-1).name, "Assigned_cell_1_2", "a later batch does not clash");
  s.restoreSources(w.before);
  assert.deepEqual(s.gwSources().rows, []);
  // A cell adding no water and no mass is left out; a MASS term keeps it, and its total is reported.
  assert.deepEqual((await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, { value: 0 }))).cells, []);
  await assert.rejects(s.assignSources(src({ mode: "cells", text: "1,2" }, { value: 0 })), /Nothing changes/);
  const mass = await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, { value: 0, terms: [{ ...conc, kind: "MASS", value: 2 }] }));
  assert.deepEqual([mass.cells, mass.summary], [[0, 1], " Total authored constant flow: 0 m³/s. Total TSS MASS rate: 4 (species mass units per second)."]);
  // A region total: each cell's SCALE is its share of the area; the split sums back.
  const areas = [0, 1].map((c) => polygonArea(cellRing(s, c)));
  const total = await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, { value: 1, distribution: "total" }));
  assert.deepEqual(total.after.map((r) => [r.flow, r.scale]), areas.map((a) => [1, a / (areas[0] + areas[1])]));
  assert.match(total.summary, /^ Total authored constant flow: 1 m³\/s\. The split sums to the requested total\.$/);
  // One TAG source carries the total; its cells are tagged for it.
  assert.equal((await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, { strategy: "TAG" }))).error, "A TAG source carries one total flow; choose the total across selected cells.");
  const tagged = src({ mode: "cells", text: "1,2" }, { strategy: "TAG", distribution: "total", value: 1 });
  const tag = await s.sourceAssignPlan(tagged);
  assert.deepEqual([tag.cells, tag.retag, tag.rows[0].after, tag.summary], [[0, 1], [[0, "", "SOURCE_1"], [1, "", "SOURCE_1"]], "TAG SOURCE_1 source Assigned: 1 × 1 m³/s total, area-weighted", " Total authored constant flow: 1 m³/s. The split sums to the requested total. 2 cell(s) are tagged for the TAG source."]);
  const t = await s.assignSources(tagged);
  assert.deepEqual([s.cells.tag.slice(0, 2), s.gwSources().rows.map((r) => [r.name, r.scope, r.target, r.flow])], [["SOURCE_1", "SOURCE_1"], [["Assigned", "TAG", "SOURCE_1", 1]]]);
  s.restoreSources(t.before);
  assert.deepEqual([[...s.cells.tag], s.gwSources().rows], [tags0, []]);
  assert.equal((await s.sourceAssignPlan(src({ mode: "all" }, { strategy: "TAG", distribution: "total" }))).error, "Selected cells carry other tags (vault). Allow retagging to move them, or write CELL rows.");
  assert.equal((await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, { strategy: "TAG", distribution: "total", tag: "vault" }))).error, "Tag vault is also carried by 1 cell(s) outside the selection; the TAG source would reach them too. Choose a new tag.");
  assert.equal((await s.sourceAssignPlan(src({ mode: "all" }, { strategy: "TAG", distribution: "total", allowRetag: true }))).retag.length, 8);
  // A flow series: its name stands for the flow, and no single total is implied.
  const series = await s.sourceAssignPlan(src({ mode: "cells", text: "1" }, { flowSeries: "RAIN_TS" }));
  assert.deepEqual([series.rows[0].after, series.summary, series.after.at(-1).series, series.after.at(-1).flow], ["RAIN_TS × 1", " Flow series and area scales are preserved; no single instantaneous total is implied.", "RAIN_TS", ""]);
  // Refusals, in the desktop's words.
  const why = async (more) => (await s.sourceAssignPlan(src({ mode: "cells", text: "1,2" }, more))).error;
  assert.equal(await why({ route: "raster", distribution: "total" }), "Region-total or time-series flow requires the manual input method. Use per-cell distribution with raster density integration; it already computes each cell’s m³/s without further area weighting.");
  assert.equal(await why({ sourceName: "a b" }), "Use a nonempty source name without whitespace, quotes or section delimiters (maximum 60 characters).");
  assert.equal(await why({ terms: [{ ...conc, value: "" }] }), "Enter a finite constant for each species term.");
  assert.equal(await why({ terms: [{ ...conc, value: -1 }] }), "A species term has a nonfinite or disallowed negative value.");
  assert.equal(await why({ terms: [conc, conc] }), "Each source may have only one term per species.");
  assert.equal(await why({ terms: [{ ...conc, species: "X", kind: "MASS" }] }), "Mass-rate units are not established for X. Use a supported concentration term.");
  assert.equal(await why({ terms: [{ ...conc, species: "W" }] }), "The groundwater species is unavailable: W");
  assert.equal(await why({ flowSeries: "NOPE" }), "The named time series is missing or has no readable samples: NOPE");
  // Water age may not start a source negative; a temperature concentration may (the engine's source rule).
  s.solver.options.set("WATER_AGE", "YES");
  assert.equal(await why({ terms: [{ ...conc, species: "__WATER_AGE__", value: -1 }] }), "A species term has a nonfinite or disallowed negative value.");
  s.solver.options.set("HEAT_TRANSPORT", "YES");
  assert.equal(await why({ terms: [{ ...conc, species: "__TEMPERATURE__", value: -1 }] }), undefined);
  // An active aquifer in every cell; 2D groundwater off locks the target.
  s.setScopedRows("aquifer", [{ ...s.scopedRows("aquifer").rows[0], scope: "TAG", target: "vault" }]);
  assert.equal(await why({}), "A selected cell has no active authored aquifer. Define aquifer properties before assigning transport.");
  s.solver.options.ext.set("GROUNDWATER", "NO");
  assert.match(await why({}), /^2D groundwater is off\./);
  s.close();
});

test("sources from point features (CELL and XY, names, unplaced points listed) and from a raster's water flux density", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  const n = s.cells.mannings.length,
    rings = [...Array(n).keys()].map((c) => cellRing(s, c)),
    centroids = rings.map(cellCentroid),
    closed = (r) => [[...r, r[0]]];
  // Two cells (from cell 4 on, apart from the other points' cells) sharing an edge, and that edge's midpoint.
  const shared = (a, b) => s.cells.verts[a].filter((v) => s.cells.verts[b].includes(v));
  let pair = null;
  for (let a = 3; a < n && !pair; a++) for (let b = a + 1; b < n && !pair; b++) if (shared(a, b).length === 2) pair = [a, b];
  const [ea, eb] = shared(...pair).map((v) => [s.cells.vx[v], s.cells.vy[v]]),
    mid = [(ea[0] + eb[0]) / 2, (ea[1] + eb[1]) / 2];
  const pt = (id, [x, y], properties) => ({ id, parts: { points: [[x, y]], lines: [], polygons: [] }, properties });
  const layer = (features) => ({ name: "wells.geojson", fields: [{ name: "q", numeric: true }, { name: "id", numeric: false }, { name: "c", numeric: true }], features });
  const wells = layer([pt(1, centroids[0], { q: 0.5, id: "W 1", c: 3 }), pt(2, [1e9, 1e9], { q: 1, id: "far", c: 0 }), pt(3, centroids[1], { q: 1, id: "W3", c: 0 }), pt(4, centroids[2], { q: "abc", c: 0 }), pt(5, centroids[2], { q: 0.25, c: 2 }), pt(6, mid, { q: 0.1, c: 1 })]);
  const notTwo = { mode: "cells", text: [...Array(n).keys()].filter((c) => c !== 1).map((c) => c + 1).join(",") };
  const points = (more = {}) => src(notTwo, { route: "vector", vector: wells, field: "q", pointName: "id", terms: [{ ...conc, value: 1, field: "c" }], ...more });
  const p = await s.sourceAssignPlan(points());
  assert.equal(p.error, undefined, p.error);
  assert.deepEqual([p.cells, p.rows[0]], [[0, 2, pair[0]], { cell: 1, before: "Preserved / checked upsert", after: "W_1: 0.5 × 1 m³/s" }]);
  assert.deepEqual(p.after.map((r) => [r.name, r.scope, r.target, r.flow, r.terms[0].value]), [["W_1", "CELL", "1", 0.5, 3], ["Assigned_pt5", "CELL", "3", 0.25, 2], ["Assigned_pt6", "CELL", String(pair[0] + 1), 0.1, 1]]);
  assert.equal(p.summary, " Total authored constant flow: " + gText(0.5 + 0.25 + 0.1, 15) + " m³/s. 3 point feature(s) not assigned: feature 2: outside the mesh; feature 3: outside the assignment scope (cell 2); feature 4: flow field is not a number. Feature 6 lies on a shared cell edge; it is placed in cell " + (pair[0] + 1) + ".");
  // XY: at the point, in the nearest cell centroid (the engine's rule); a point inside one cell may resolve to another.
  const near = (q) => centroids.reduce((best, c, k) => ((c[0] - q[0]) ** 2 + (c[1] - q[1]) ** 2 < (centroids[best][0] - q[0]) ** 2 + (centroids[best][1] - q[1]) ** 2 ? k : best), 0);
  const xs0 = rings.flat().map((q) => q[0]),
    ys0 = rings.flat().map((q) => q[1]);
  let off = null;
  for (let i = 1; i < 50 && !off; i++)
    for (let j = 1; j < 50 && !off; j++) {
      const q = [Math.min(...xs0) + (i / 50) * (Math.max(...xs0) - Math.min(...xs0)), Math.min(...ys0) + (j / 50) * (Math.max(...ys0) - Math.min(...ys0))],
        a = rings.findIndex((r) => pointInPolygonOrEdge(q[0], q[1], closed(r)));
      if (a >= 0 && rings.filter((r) => pointInPolygonOrEdge(q[0], q[1], closed(r))).length === 1 && near(q) !== a) off = { a, q, b: near(q) };
    }
  assert.ok(off, "a point inside one cell nearer another's centroid");
  const xy = await s.sourceAssignPlan(src({ mode: "all" }, { route: "vector", vector: layer([pt(1, centroids[0], { q: 0.5, id: "A" }), pt(7, off.q, { q: 0.2, id: "B" })]), field: "q", pointName: "id", pointPlacement: "XY" }));
  assert.deepEqual(xy.after.map((r) => [r.name, r.scope, r.x, r.y]), [["A", "XY", ...centroids[0]], ["B", "XY", ...off.q]]);
  assert.deepEqual([xy.rows[0].after, xy.summary.endsWith(" Feature 7 lies in cell " + (off.a + 1) + "; its XY row resolves to the nearest centroid, cell " + (off.b + 1) + ".")], ["A (XY): 0.5 × 1 m³/s", true]);
  const wx = await s.assignSources(src({ mode: "all" }, { route: "vector", vector: layer([pt(1, centroids[0], { q: 0.5, id: "A" })]), field: "q", pointName: "id", pointPlacement: "XY" }));
  assert.deepEqual(s.gwSources().rows.map((r) => [r.name, r.scope, r.x, r.y, r.cell]), [["A", "XY", ...centroids[0], 1]]);
  s.restoreSources(wx.before);
  // Point refusals, in the desktop's words.
  assert.equal((await s.sourceAssignPlan(points({ field: "nope" }))).error, 'Flow field "nope" is not in the point layer.');
  assert.equal((await s.sourceAssignPlan(points({ pointName: "nope" }))).error, 'Name field "nope" is not in the point layer.');
  assert.equal((await s.sourceAssignPlan(points({ terms: [{ ...conc, field: "nope" }] }))).error, 'Species field "nope" is not in the point layer.');
  assert.equal((await s.sourceAssignPlan(src({ mode: "cells", text: "1" }, { route: "vector", vector: layer([wells.features[1]]), field: "q" }))).error, "No point features fall in the assignment scope.");
  // A raster's water flux density (36 mm/h = 1e-5 m/s), integrated over each cell's exact overlap in m².
  const G = await import("../vendor/geotiff/geotiff.js").then((m) => m.default ?? m);
  const xs = rings.flat().map((q) => q[0]),
    ys = rings.flat().map((q) => q[1]),
    size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 6,
    x0 = Math.min(...xs) - size,
    y0 = Math.max(...ys) + size;
  const tif = (name, edit = () => {}) => {
    const v = new Float32Array(64).fill(36);
    edit(v);
    return { name, bytes: new Uint8Array(G.writeArrayBuffer(v, { width: 8, height: 8, ModelPixelScale: [size, size, 0], ModelTiepoint: [0, 0, 0, x0, y0, 0], GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32616 })) };
  };
  const pixel = (c) => Math.floor((y0 - centroids[c][1]) / size) * 8 + Math.floor((centroids[c][0] - x0) / size);
  const flux = (more = {}) => src({ mode: "all" }, { route: "raster", raster: tif("flux.tif"), band: 1, place: { crs: "EPSG:32616" }, rasterMeaning: "flux-density", densityUnits: "mm/h", coverage: "complete", scale: 1, offset: 0, ...more });
  const f = await s.sourceAssignPlan(flux());
  assert.equal(f.error, undefined, f.error);
  const cellAreas = rings.map(polygonArea),
    flows = f.after.map((r) => r.flow);
  assert.equal(f.cells.length, n);
  assert.ok(flows.every((q, c) => Math.abs(q - 1e-5 * cellAreas[c]) <= 1e-9 * q), JSON.stringify(flows));
  assert.ok(f.rows[0].after.startsWith(gText(flows[0], 15) + " × 1 m³/s; ") && / m² valid, \S+ m² uncovered$/.test(f.rows[0].after), f.rows[0].after);
  assert.ok(Math.abs(Number(/; (\S+) m² valid/.exec(f.rows[0].after)[1]) - cellAreas[0]) <= 1e-9 * cellAreas[0]);
  assert.match(f.summary, /^ Total authored constant flow: \S+ m³\/s\. Raster coverage: \S+ m² valid, \S+ m² uncovered; 0 partial cells\. Integrated water flow: \S+ m³\/s\.$/);
  // Missing coverage refuses unless valid-area integration is chosen; a cell meeting both signs refuses.
  const hole = tif("hole.tif", (v) => (v[pixel(0)] = NaN));
  assert.match((await s.sourceAssignPlan(flux({ raster: hole }))).error, /^Cell \d+ has \S+ m² without valid raster coverage\. Choose valid-area integration explicitly or provide complete coverage\.$/);
  assert.match((await s.sourceAssignPlan(flux({ raster: hole, coverage: "valid-area" }))).summary, / [1-9]\d* partial cells\./);
  assert.match((await s.sourceAssignPlan(flux({ raster: tif("signs.tif", (v) => (v[pixel(0)] = -36)) }))).error, /^Cell \d+ intersects both injection and extraction flux\. Netting them would lose water-quality exchange\. Split or reprocess the source into separate same-sign assignments\.$/);
  assert.equal((await s.sourceAssignPlan(flux({ densityUnits: "" }))).error, "Choose explicit water flux density units before preview.");
  assert.match((await s.sourceAssignPlan(flux({ place: { crs: "EPSG:32617" } }))).error, /^Area integration requires the raster and mesh to share an equivalent projected CRS\./);
  assert.equal((await s.sourceAssignPlan(flux({ band: 2 }))).error, "The flux raster has no band 2.");
  const wf = await s.assignSources(flux());
  assert.deepEqual([wf.changed, s.gwSources().rows[0].name], [n, "Assigned_cell_1"]);
  s.restoreSources(wf.before);
  assert.deepEqual(s.gwSources().rows, []);
  s.close();
});

test("a retag never leaves a tag on no cell while rows the engine refuses then still use it", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  const tags0 = [...s.cells.tag],
    all = [...tags0.keys()];
  // The rule: only a tag no other cell keeps, and only for the strict sections, in name order.
  const usage = new Map([["vault", ["[2D_LOADINGS]", "[GW_SORPTION]"]], ["b", ["[2D_COVERAGES]"]]]);
  assert.equal(orphanedTagReason(["a", "vault", "b", "b"], [1, 2, 3], "NEW", usage), "moving these cells would leave tag b on no cell, and the engine refuses [2D_COVERAGES] rows whose tag no cell carries; moving these cells would leave tag vault on no cell, and the engine refuses [GW_SORPTION] rows whose tag no cell carries");
  assert.equal(orphanedTagReason(["a", "vault", "b", "b"], [1, 2], "NEW", usage), "moving these cells would leave tag vault on no cell, and the engine refuses [GW_SORPTION] rows whose tag no cell carries", "b keeps cell 4");
  assert.equal(orphanedTagReason(["a", "vault"], [1], "NEW", new Map([["vault", ["[2D_LOADINGS]", "[2D_AQUIFER]"]]])), "", "loadings and aquifer rows apply to nothing instead");
  assert.equal(orphanedTagReason(["a", "vault"], [1], "vault", usage), "", "staying in its tag");
  // A [GW_SORPTION] row on the vault tag: moving its only cell is refused on every TAG path.
  s.setScopedRows("gwSorption", [{ scope: "TAG", target: "vault", values: { species: "TSS", kd: 0.5, decay: "" } }]);
  assert.deepEqual(tagReferences(s).get("vault"), ["[GW_SORPTION]"]);
  const why = "moving these cells would leave tag vault on no cell, and the engine refuses [GW_SORPTION] rows whose tag no cell carries";
  const coverageAll = (more) => s.rowAssignPlan(coverage({ mode: "all" }, { allowRetag: true, ...more }));
  assert.equal((await coverageAll({ strategy: "TAG", tag: "LAND" })).error, "One TAG row cannot be written: " + why + ".");
  const auto = await coverageAll({ strategy: "AUTO" });
  assert.deepEqual([auto.tagRow, auto.notes[0]], [false, "Automatic: one CELL row per cell, because " + why + "."]);
  assert.equal((await s.aquiferAssignPlan({ target: "KS", route: "manual", value: 2, scope: { mode: "all" }, strategy: "TAG", tag: "WET", allowRetag: true })).error, "One TAG row cannot be written: " + why + ".");
  assert.equal((await s.sourceAssignPlan({ target: "FLOW", route: "manual", value: 0.01, scope: { mode: "all" }, strategy: "TAG", tag: "WELLS", allowRetag: true, sourceName: "Assigned", distribution: "total", flowSeries: "", terms: [] })).error, "One TAG source cannot be written: " + why + ".");
  // Cells that leave vault but not all of it, or a vault used only by buildup rows, still move.
  assert.equal((await s.rowAssignPlan(coverage({ mode: "cells", text: "1,2" }, { strategy: "TAG", tag: "LAND" }))).tagRow, true);
  s.setScopedRows("gwSorption", []);
  s.setScopedRows("loading", [{ scope: "TAG", target: "vault", values: { species: "TSS", value: 3 } }]);
  assert.equal((await coverageAll({ strategy: "TAG", tag: "LAND" })).tagRow, true);
  // Bed quality TAG rows are named too (the engine refuses them unmatched).
  s.setScopedRows("bedQuality", [{ scope: "TAG", target: "vault", values: { species: "TSS", value: 1 } }]);
  assert.deepEqual(tagReferences(s).get("vault"), ["[2D_LOADINGS]", "[2D_INITIAL_BED_QUALITY]"]);
  assert.equal((await coverageAll({ strategy: "TAG", tag: "LAND" })).error, "One TAG row cannot be written: moving these cells would leave tag vault on no cell, and the engine refuses [2D_INITIAL_BED_QUALITY] rows whose tag no cell carries.");
  assert.deepEqual([...s.cells.tag], tags0, "nothing was written");
  assert.ok(all.length === 8);
  s.close();
});

test("review ET and seepage defaults: authored and effective, the forcing, written together and put back", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  const info = s.spatialAssignInfo();
  assert.deepEqual(info.targets.filter((x) => x.kind === "review").map((x) => [x.key, x.label, x.lock]), [["INFILTRATION_OWNERSHIP", "Review / migrate infiltration ownership", null], ["ET_POLICY", "Review ET and seepage defaults", null]]);
  assert.deepEqual(info.process, { et: "AUTO", link: "DEFAULT", auto: true, wilting: 150, mode: "MESH", unit: "m" });
  const auto = "ET AUTO (BOTH); seepage DEFAULT (TWO_WAY); wilting Automatic: 150 m";
  const same = s.processPlan({ et: "AUTO", link: "DEFAULT", wilting: "AUTO" });
  assert.deepEqual([same.kind, same.cells, same.rows.length, same.rows[0], same.changed], ["process", 8, 8, { cell: 1, before: auto, after: auto }, false]);
  assert.equal(same.status, "Reviewed global settings for 8 cells, including implicit whole-mesh coverage. Wilting values use m. Apply changes one shared configuration; Undo restores authored choices. Mesh evaporation is Forced only: prescribe mesh evaporation rates to generate atmospheric demand.");
  // Boundary ET, one-way seepage and a custom wilting suction: written together, put back.
  const edit = { et: "BOUNDARY_ET", link: "ONE_WAY", wilting: 2 };
  const p = s.processPlan(edit);
  assert.deepEqual([p.rows[0].after, p.changed], ["ET BOUNDARY_ET (BOUNDARY_ET); seepage ONE_WAY (ONE_WAY); wilting 2 m", true]);
  const w = s.assignProcess(edit);
  const g = s.solver.surface2d.groundwater.options;
  assert.deepEqual([g.get("GW_ET"), g.get("LINK_SEEPAGE"), Number(g.get("WILTING_SUCTION"))], ["BOUNDARY_ET", "ONE_WAY", 2]);
  assert.equal(s.processPlan({ ...edit, wilting: 2 + 1e-10 }).changed, false, "within 5e-10 the authored text stays");
  assert.throws(() => s.assignProcess({ ...edit, wilting: 2 + 1e-10 }), /Nothing changes/);
  s.restoreProcess(w.before);
  assert.deepEqual([g.get("GW_ET"), g.get("LINK_SEEPAGE"), g.get("WILTING_SUCTION")], ["AUTO", "DEFAULT", "AUTO"]);
  // The atmospheric-demand forcing, in the desktop's words.
  const forcing = () => s.processPlan({ et: "AUTO", link: "DEFAULT", wilting: "AUTO" }).status.replace(/^.* Undo restores authored choices\. /, "");
  s.solver.options.ext.set("EVAPORATION", "NO");
  assert.equal(forcing(), "Mesh evaporation is Off: atmospheric demand is zero, including prescribed rates.");
  s.solver.options.ext.set("EVAPORATION", "CLIMATE");
  assert.equal(forcing(), "Base climate evaporation has no positive values. Monthly adjustments and prescribed mesh rates may still create demand; check the simulation period.");
  s.solver.climate.evapType = 1; // MONTHLY
  s.solver.climate.evapMonthly = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1];
  assert.equal(forcing(), "Project climate evaporation is configured (maximum authored rate 0.6 in project evaporation units).");
  // Refusals, in the desktop's words; 2D groundwater off locks the review.
  assert.equal(s.processPlan({ et: "X", link: "DEFAULT", wilting: "AUTO" }).error, "Invalid groundwater process choice.");
  assert.equal(s.processPlan({ et: "AUTO", link: "DEFAULT", wilting: -1 }).error, "Wilting suction must be Automatic or a positive finite project length.");
  s.solver.options.ext.set("GROUNDWATER", "NO");
  assert.match(s.processPlan({ et: "AUTO", link: "DEFAULT", wilting: "AUTO" }).error, /^2D groundwater is off\./);
  s.close();
});

test("review / migrate infiltration ownership: owners, conflicts, removal reviewed, AQUIFER_2D to LOST, written and put back", async () => {
  const s = await open(quality + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n\n[2D_INFILTRATION]\n1 GREEN_AMPT 3 0.5 0.25\n\n[2D_INFILTRATION_DEFAULTS]\nvault CONSTANT 2 AQUIFER_2D\n");
  const inf = s.solver.surface2d.infiltration,
    ext = s.solver.options.ext;
  // An unreviewed override on an aquifer-owned cell: shown, Apply refused.
  const blocked = s.ownershipPlan({ removeExplicit: false });
  assert.deepEqual([blocked.error, blocked.kind, blocked.cells, blocked.blocked, blocked.status], [undefined, "ownership", 8, true, "Explicit surface overrides conflict with aquifer ownership. Review and select their removal before Apply."]);
  assert.deepEqual(blocked.rows.slice(0, 2), [
    { cell: 1, owner: "Aquifer", source: "Aquifer row 1", reason: "Explicit surface cell override conflicts; select removal before Apply.", conflict: true },
    { cell: 2, owner: "Aquifer", source: "Aquifer row 1", reason: "Capacity is computed by the aquifer.", conflict: false },
  ]);
  assert.deepEqual(blocked.rows[6], { cell: 7, owner: "Aquifer", source: "Aquifer row 1", reason: "Migrate obsolete AQUIFER_2D destination to LOST; coverage determines the infiltration owner.", conflict: true });
  assert.throws(() => s.assignOwnership({ removeExplicit: false }), /Review and select their removal before Apply/);
  // Removal reviewed: the override goes, the default's AQUIFER_2D becomes LOST.
  const p = s.ownershipPlan({ removeExplicit: true });
  assert.deepEqual([p.blocked, p.changed, p.rows[0].reason, p.status], [false, true, "Remove GREEN_AMPT surface override (parameters 3, 0.5, 0.25, in project units); aquifer computes capacity.", "Reviewed 8 cells. Default vault: 0 applied, 1 skipped (aquifer-owned) Original rows are preserved by Undo; Cancel changes nothing."]);
  const rows0 = inf.authoredRows();
  const w = s.assignOwnership({ removeExplicit: true });
  assert.deepEqual(inf.authoredRows().map((r) => [r.cell, r.tag, r.row.method, r.row.dest]), [[-1, "vault", 5, 0]]);
  assert.deepEqual([...inf.ownershipBulk()[2]], [0, 0, 0, 0, 0, 0, 0, 0], "no conflicts left");
  assert.equal(s.ownershipPlan({ removeExplicit: true }).changed, false);
  assert.throws(() => s.assignOwnership({ removeExplicit: true }), /Nothing changes/);
  s.restoreOwnership(w.before);
  assert.deepEqual(inf.authoredRows(), rows0);
  // The global destination AQUIFER_2D migrates to LOST too, and comes back on undo.
  ext.set("INFIL_DESTINATION", "AQUIFER_2D");
  const d = s.assignOwnership({ removeExplicit: true });
  assert.equal(ext.get("INFIL_DESTINATION"), "LOST");
  s.restoreOwnership(d.before);
  assert.deepEqual([ext.get("INFIL_DESTINATION"), inf.authoredRows()], ["AQUIFER_2D", rows0]);
  ext.set("GROUNDWATER", "NO");
  assert.match(s.ownershipPlan({}).error, /^2D groundwater is off\./);
  s.close();
});
