// Mesh edges (interaction phase E3d-6): the edges from the deck's mesh (exterior as the engine says),
// a boundary path; an edge's boundary condition (the desktop's seven types), conveyance, inflow quality
// and groundwater boundary — checked (the engine takes unknown series, curves and species, and refuses
// with bare codes), written, reopened, undo; copying an edge's group to others; Bellinge's 66 rows.
// E3d-8: the groundwater boundary's species rows ([GW_BOUNDARY_QUALITY]) by the engine's run-start rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groupValues } from "../properties.mjs";
import { meshEdges, edgeKey, boundaryPath, boundaryRows } from "../mesh-edges.mjs";

const decoder = new TextDecoder();
async function open(text, extra = {}, name = "m.inp") {
  const session = new ModelSession(await create());
  const inputs = { [name]: typeof text === "string" ? new TextEncoder().encode(text) : text };
  for (const [n, b] of Object.entries(extra)) inputs[n] = b;
  session.open({ name, entry: name, inputs, anchor: null, split: false });
  return session;
}
const coupled = async () => decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url))) + "\n[POLLUTANTS]\nTSS MG/L 0 0 0 0 NO * 0 0 0\n";
function lines(text, section) {
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const u = line.split(";;")[0].trim();
    if (line.trim().startsWith("[")) on = line.trim().toUpperCase() === section;
    else if (on && u) out.push(u.split(/\s+/).join(" "));
  }
  return out;
}
const group = (s, key, g) => s.groups("edge", key).find((x) => x.key === g);
const set = (s, key, g, changes) => s.setGroup("edge", key, g, { ...groupValues(group(s, key, g)), ...changes });

test("the mesh's edges: local edge k joins vertices k+1 and k+2; exterior as the engine says; a boundary path", async () => {
  const s = await open(await coupled());
  const edges = meshEdges(s.cells.verts);
  assert.equal(edges.length, 24);
  s.solver.surface2d.prepareForEdit();
  assert.deepEqual(edges.filter((e) => e.exterior).map(edgeKey), edges.filter((e) => s.solver.surface2d.edgeIsExterior(e.cell, e.edge)).map(edgeKey));
  assert.deepEqual(edges.filter((e) => e.exterior).map(edgeKey), ["0:2", "1:1", "2:0", "2:2", "5:0", "5:1", "6:0", "7:0"]);
  assert.deepEqual([edges[0].a, edges[0].b], [1, 4], "T0 = (0, 1, 4): edge 0 = (v1, v4)");
  const path = boundaryPath(edges, { cell: 0, edge: 2 }, { cell: 2, edge: 0 }).map(edgeKey);
  assert.deepEqual(path, ["0:2", "2:2", "2:0"], "along the south edge, then up the east");
  assert.equal(boundaryPath(edges, { cell: 0, edge: 2 }, { cell: 0, edge: 0 }), null, "an interior edge is on no boundary path");
  assert.deepEqual(boundaryRows([["2", "0", "TS_STAGE", "X"], ["1", "1", "WALL_DRAG", "0.2"], ["0", "0", "NOPE"]]), [{ cell: 2, edge: 0, type: "STAGE_TS" }, { cell: 1, edge: 1, type: "WALL" }]);
});

test("an edge's boundary condition: the seven types, checked, written as the engine's rows, reopened, undo", async () => {
  const s = await open(await coupled());
  assert.throws(() => s.groups("edge", "0:9"), /No mesh edge 0:9/);
  const info = group(s, "0:2", "edge");
  assert.deepEqual(groupValues(info), { cell: "0", edge: "2", exterior: "Yes", length: "10" });
  assert.equal(group(s, "0:0", "boundary"), undefined, "an interior edge has none");
  assert.deepEqual(groupValues(group(s, "2:0", "boundary")), { type: "STAGE_TS", slope: "", stage: "", flow: "", series: "TIDAL_TS", curve: "", drag: "", group: "east_tide" });
  const before = groupValues(group(s, "1:1", "boundary"));
  assert.deepEqual(before, { type: "WALL", slope: "", stage: "", flow: "", series: "", curve: "", drag: 0, group: "" });
  const refuse = (changes, re) => assert.throws(() => set(s, "1:1", "boundary", changes), re);
  refuse({ type: "STAGE_TS", series: "NOPE" }, /Choose the time series/);
  refuse({ type: "RATING_CURVE", curve: "NOPE" }, /Choose the rating curve/);
  refuse({ type: "NORMAL_FLOW", slope: -0.01 }, /friction slope cannot be negative/);
  refuse({ type: "WALL", drag: -1 }, /wall drag cannot be negative/);
  refuse({ type: "STAGE", stage: "" }, /Enter a number for the stage/);
  refuse({ group: "two words" }, /A group is one word/);
  set(s, "1:1", "boundary", { type: "STAGE_TS", series: "tidal_ts", group: "west" });
  set(s, "5:1", "boundary", { type: "WALL", drag: 0.2 });
  set(s, "6:0", "boundary", { type: "FLOW", flow: -0.02, group: "" }); // was a rating curve: its curve name goes
  set(s, "2:0", "boundary", { type: "STAGE", stage: 100.5 }); // was a stage series: the series name goes
  assert.deepEqual([groupValues(group(s, "2:0", "boundary")).type, groupValues(group(s, "2:0", "boundary")).stage], ["STAGE", 100.5]);
  const out = decoder.decode(s.writeAll()["m.inp"]);
  const rows = lines(out, "[2D_BOUNDARY_CONDITIONS]");
  assert.ok(rows.includes("1 1 TS_STAGE TIDAL_TS * west"), rows.join(" | "));
  assert.ok(rows.includes("5 1 WALL_DRAG 0.20000000000000001"), rows.join(" | "));
  assert.ok(rows.some((r) => r.startsWith("6 0 SPECIFIED_FLOW -0.02")), rows.join(" | "));
  const t = await open(out);
  assert.deepEqual([groupValues(group(t, "1:1", "boundary")).series, groupValues(group(t, "1:1", "boundary")).group, groupValues(group(t, "6:0", "boundary")).curve], ["TIDAL_TS", "west", ""]);
  s.setGroup("edge", "1:1", "boundary", before); // undo
  assert.ok(!lines(decoder.decode(s.writeAll()["m.inp"]), "[2D_BOUNDARY_CONDITIONS]").some((r) => r.startsWith("1 1")));
});

test("conveyance (any edge), inflow quality and a groundwater boundary: checked, written, reopened, undo", async () => {
  const s = await open(await coupled());
  assert.equal(groupValues(group(s, "1:0", "conveyance")).psi, 0.3, "T1 = (0, 4, 3): edge 0 = (v4, v3), the deck's row 3 4 0.3 as written");
  assert.equal(groupValues(group(s, "0:1", "conveyance")).psi, "", "no row: fully open");
  assert.throws(() => set(s, "0:0", "conveyance", { psi: 1.5 }), /from 0 to 1/);
  set(s, "0:0", "conveyance", { psi: 0.5 });
  assert.equal(groupValues(group(s, "3:1", "conveyance")).psi, 0.5, "T3 = (1, 5, 4): edge 1 = (v4, v1), the same edge from the other side");
  assert.deepEqual(group(s, "0:2", "quality").fields.map((f) => f.name), ["q:TSS"]);
  assert.equal(group(s, "0:0", "quality"), undefined);
  assert.throws(() => set(s, "0:2", "quality", { "q:TSS": -1 }), /TSS cannot be negative/);
  set(s, "0:2", "quality", { "q:TSS": 3 });
  assert.equal(group(s, "0:2", "groundwater"), undefined, "no aquifer, no groundwater boundary");
  s.setScopedRows("aquifer", [{ scope: "GLOBAL", target: "", values: { ks: 0.5, zs: 3, thetaS: 0.4, thetaR: 0.05, alpha: 2, hg0: "", cLoss: "", soil: "", closure: "" } }]);
  assert.throws(() => set(s, "0:2", "groundwater", { kind: "HEAD", series: "NOPE" }), /No time series NOPE/);
  // A head lets water in: the engine refuses the run without the TSS it carries (E3d-8).
  assert.throws(() => set(s, "0:2", "groundwater", { kind: "HEAD", value: 99.5 }), /Water can enter through this edge: give TSS's concentration/);
  set(s, "0:2", "groundwater", { kind: "HEAD", value: 99.5, "c:TSS": 2 });
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.ok(lines(out, "[2D_EDGE_CONVEYANCE]").includes("1 4 0.5"), lines(out, "[2D_EDGE_CONVEYANCE]").join(" | "));
  assert.deepEqual(lines(out, "[2D_BOUNDARY_QUALITY]"), ["0 2 TSS 3"]);
  assert.deepEqual(lines(out, "[2D_AQUIFER_BOUNDARIES]"), ["CELL 1 EDGE 2 HEAD CONST 99.5"]);
  assert.deepEqual(lines(out, "[GW_BOUNDARY_QUALITY]"), ["1 2 TSS CONC 2"]);
  const t = await open(out);
  assert.deepEqual([groupValues(group(t, "0:0", "conveyance")).psi, groupValues(group(t, "0:2", "quality"))["q:TSS"], groupValues(group(t, "0:2", "groundwater")).kind, groupValues(group(t, "0:2", "groundwater"))["c:TSS"]], [0.5, 3, "HEAD", 2]);
  set(s, "0:0", "conveyance", { psi: "" }); // undo-like: back to fully open
  set(s, "0:2", "quality", { "q:TSS": "" });
  set(s, "0:2", "groundwater", { kind: "" });
  const back = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual([lines(back, "[2D_EDGE_CONVEYANCE]").includes("1 4 0.5"), lines(back, "[2D_BOUNDARY_QUALITY]"), lines(back, "[2D_AQUIFER_BOUNDARIES]"), lines(back, "[GW_BOUNDARY_QUALITY]")], [false, [], [], []], "no boundary, no species rows");
});

test("a groundwater boundary's species rows: the engine's run-start rules, fluxes, outflow, series, transport off (E3d-8)", async () => {
  const s = await open(await coupled());
  s.setScopedRows("aquifer", [{ scope: "GLOBAL", target: "", values: { ks: 0.5, zs: 3, thetaS: 0.4, thetaR: 0.05, alpha: 2, hg0: "", cLoss: "", soil: "", closure: "" } }]);
  assert.deepEqual(group(s, "0:2", "groundwater").fields.map((f) => f.name), ["kind", "value", "series", "c:TSS", "cs:TSS", "f:TSS", "fs:TSS"], "a pollutant: a concentration and a mass flux, each a number or a series");
  // Water leaving only (a flow below 0) needs no concentration; a flux alone is taken.
  set(s, "0:2", "groundwater", { kind: "FLOW", value: -0.1, "f:TSS": 0.5 });
  assert.deepEqual(s.solver.surface2d.groundwater.transport.boundaries.map((r) => [r.cell, r.edge, r.species, r.kind, r.value]), [[0, 2, "TSS", "MASSFLUX", 0.5]]);
  // A flow series that is above 0 at some time lets water in.
  assert.throws(() => set(s, "0:2", "groundwater", { kind: "FLOW", series: "RAIN_TS", "f:TSS": "" }), /Water can enter through this edge/);
  assert.throws(() => set(s, "0:2", "groundwater", { kind: "HEAD", value: 99, "c:TSS": -1 }), /TSS's concentration cannot be negative/);
  assert.throws(() => set(s, "0:2", "groundwater", { kind: "HEAD", value: 99, "cs:TSS": "NOPE" }), /No time series NOPE/);
  set(s, "0:2", "groundwater", { kind: "HEAD", value: 99, "c:TSS": "", "cs:TSS": "RAIN_TS", "f:TSS": "" });
  assert.deepEqual(groupValues(group(s, "0:2", "groundwater")), { kind: "HEAD", value: 99, series: "", "c:TSS": "", "cs:TSS": "RAIN_TS", "f:TSS": "", "fs:TSS": "" }, "the rows replaced: a series concentration, no flux");
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[GW_BOUNDARY_QUALITY]"), ["1 2 TSS CONC RAIN_TS"]);
  // Copied with the boundary to another edge.
  const r = s.copyEdgeGroup("0:2", "groundwater", ["2:2"]);
  assert.deepEqual(r.targets, ["2:2"]);
  assert.equal(groupValues(group(s, "2:2", "groundwater"))["cs:TSS"], "RAIN_TS");
  // The aquifer carrying no pollutants: no species rows, and a head needs none.
  const t = await open(await coupled());
  t.setScopedRows("aquifer", [{ scope: "GLOBAL", target: "", values: { ks: 0.5, zs: 3, thetaS: 0.4, thetaR: 0.05, alpha: 2, hg0: "", cLoss: "", soil: "", closure: "" } }]);
  t.solver.surface2d.groundwater.transport.options.set("TRANSPORT_POLLUTANTS", "NO");
  assert.deepEqual(group(t, "0:2", "groundwater").fields.map((f) => f.name), ["kind", "value", "series"]);
  set(t, "0:2", "groundwater", { kind: "HEAD", value: 99 });
});

test("one edge's group copied to others (the boundary's only to boundary edges), then put back", async () => {
  const s = await open(await coupled());
  const r = s.copyEdgeGroup("0:2", "boundary", ["1:1", "5:1", "0:0"]);
  assert.deepEqual(r.targets, ["1:1", "5:1"], "the interior edge left out");
  assert.deepEqual(["1:1", "5:1"].map((k) => groupValues(group(s, k, "boundary")).type), ["NORMAL_FLOW", "NORMAL_FLOW"]);
  s.restoreEdgeGroups(r.group, r.targets, r.before);
  assert.deepEqual(["1:1", "5:1"].map((k) => groupValues(group(s, k, "boundary")).type), ["WALL", "WALL"]);
  assert.throws(() => s.copyEdgeGroup("0:0", "boundary", ["1:1"]), /has no boundary to copy/);
});

test("Bellinge: an edge card drains its 66 rows once; an edit keeps the others", async () => {
  const dir = new URL("../examples/bellinge/", import.meta.url),
    names = ["BellingeSWMM_v021_nopervious.inp", "BellingeSWMM_v021_nopervious.2dm", "rg_bellinge_2012-06-28_30.dat"];
  const inputs = Object.fromEntries(await Promise.all(names.map(async (n) => [n, new Uint8Array(await readFile(new URL(n, dir)))])));
  const s = await open(inputs[names[0]], { [names[1]]: inputs[names[1]], [names[2]]: inputs[names[2]] }, names[0]);
  const t0 = performance.now();
  const g = group(s, "0:1", "boundary");
  const first = performance.now() - t0;
  assert.deepEqual([g.fields[0].value, g.fields[1].value], ["NORMAL_FLOW", 0.01]);
  assert.ok(first < 2000, "the first edge card (edges + drain) took " + first.toFixed(0) + " ms");
  set(s, "0:1", "boundary", { slope: 0.02 });
  const rows = lines(decoder.decode(s.writeAll()[names[1]]), "[2D_BOUNDARY_CONDITIONS]");
  assert.equal(rows.length, 66);
  assert.ok(rows.includes("0 1 NORMAL_FLOW 0.02"), rows.slice(0, 3).join(" | "));
  s.close();
});
