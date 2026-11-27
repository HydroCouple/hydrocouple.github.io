// The surface cell card (interaction phase E3d-4): initial water surface and velocity rows (with
// "Apply to all cells" undone exactly), the cell's infiltration (own row or its tag's default), its own
// rows of the initial quality, bed quality and snow tables, and its coupled 1D nodes — checked,
// written, reopened, undo; Bellinge's scale.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groupValues } from "../properties.mjs";

const decoder = new TextDecoder();
async function open(text, extra = {}, name = "m.inp") {
  const session = new ModelSession(await create());
  const inputs = { [name]: typeof text === "string" ? new TextEncoder().encode(text) : text };
  for (const [n, b] of Object.entries(extra)) inputs[n] = b;
  session.open({ name, entry: name, inputs, anchor: null, split: false });
  return session;
}
const coupled = async () =>
  decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url))) + "\n[POLLUTANTS]\nTSS MG/L 0 0 0 0 NO * 0 0 0\n\n[SNOWPACKS]\nSP1 PLOWABLE 0.001 0.001 32.0 0.10 0.00 0.00 0.0\n";
function lines(text, section) {
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const u = line.trim();
    if (u.startsWith("[")) on = u.toUpperCase() === section;
    else if (on && u && !u.startsWith(";;")) out.push(u.split(/\s+/).join(" "));
  }
  return out;
}
const row = (s, i, path) => s.fields("cell", String(i)).find((r) => r.path === path).value;
const group = (s, i, key) => s.groups("cell", String(i)).find((g) => g.key === key);
const set = (s, i, key, changes) => s.setGroup("cell", String(i), key, { ...groupValues(group(s, i, key)), ...changes });

test("initial water surface and velocity: per cell, blank clears, Apply to all cells undone exactly", async () => {
  const s = await open(await coupled());
  assert.deepEqual(["cell.init_hgl", "cell.init_u", "cell.init_v"].map((p) => row(s, 0, p)), ["", 0, 0]);
  assert.equal(s.fields("cell", "0").find((r) => r.path === "cell.init_u").unit, "m/s");
  // "V1 V2 V3 N TAG" (no initial depth): the word is the tag, as the engine reads it.
  assert.deepEqual([row(s, 6, "cell.init_depth"), row(s, 6, "cell.tag")], [0, "vault"]);
  s.set("cell.init_hgl", "0", 101);
  s.set("cell.init_u", "0", 0.1);
  s.set("cell.init_v", "0", -0.2);
  assert.deepEqual(["cell.init_hgl", "cell.init_u", "cell.init_v"].map((p) => row(s, 0, p)), [101, 0.1, -0.2], "u and v set apart");
  assert.throws(() => s.set("cell.init_u", "0", "abc"), /Enter a number for Initial velocity u/);
  assert.throws(() => s.set("cell.init_u", "0", ""), /Enter a number/);
  let out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual([lines(out, "[2D_INITIAL_HGL]"), lines(out, "[2D_INITIAL_VELOCITY]")], [["0 101"], ["0 0.10000000000000001 -0.20000000000000001"]]);
  const t = await open(out);
  assert.deepEqual([row(t, 0, "cell.init_hgl"), row(t, 0, "cell.init_v")], [101, -0.2]);
  // Apply to all: one value everywhere (the engine writes one * row), then undone cell by cell.
  const { count, before } = s.setAll("cell.init_hgl", 100.5);
  assert.equal(count, 8);
  assert.deepEqual(lines(decoder.decode(s.writeAll()["m.inp"]), "[2D_INITIAL_HGL]"), ["* 100.5"]);
  s.restoreAll("cell.init_hgl", before);
  assert.deepEqual(lines(decoder.decode(s.writeAll()["m.inp"]), "[2D_INITIAL_HGL]"), ["0 101"]);
  assert.throws(() => s.setAll("cell.init_u", "x"), /Enter a number/);
  assert.equal(row(s, 3, "cell.init_u"), 0, "a refused bulk value changes no cell");
  // The older rows' bulk edits are undone the same way.
  const tags = s.setAll("cell.tag", "ALL").before;
  s.restoreAll("cell.tag", tags);
  assert.deepEqual(s.cells.tag, tags);
  s.set("cell.init_hgl", "0", "");
  assert.equal(row(s, 0, "cell.init_hgl"), "");
});

test("a cell's infiltration: its tag's default or its own row, checked as legacy SWMM, written, undo", async () => {
  const s = await open(await coupled());
  assert.equal(group(s, 0, "infiltration").fields[0].choices[0][1], "Default (none)");
  s.setScopedRows("infilDefaults", [{ scope: "GLOBAL", target: "", values: { method: "HORTON", p1: 3, p2: 0.5, p3: 4, p4: 7, p5: "" } }]);
  const shown = group(s, 0, "infiltration");
  assert.equal(shown.fields[0].choices[0][1], "Default (Horton, all cells)");
  assert.deepEqual([shown.fields[1].value, shown.fields[2].value], ["HORTON", 3], "the default's values to start an own row from");
  assert.throws(() => set(s, 0, "infiltration", { use: "own", method: "GREEN_AMPT", p1: 3, p2: 0, p3: 0.25, p4: "", p5: "" }), /conductivity \(P2\) must be above 0/);
  set(s, 0, "infiltration", { use: "own", method: "GREEN_AMPT", p1: 3, p2: 0.5, p3: 0.25, p4: "", p5: "" });
  let out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[2D_INFILTRATION]"), ["1 GREEN_AMPT 3 0.5 0.25"]);
  const t = await open(out);
  assert.deepEqual(Object.fromEntries(Object.entries(groupValues(group(t, 0, "infiltration"))).filter(([, v]) => v !== "")), { use: "own", method: "GREEN_AMPT", p1: 3, p2: 0.5, p3: 0.25 });
  s.setGroup("cell", "0", "infiltration", { restore: shown.restore }); // undo
  assert.deepEqual(lines(decoder.decode(s.writeAll()["m.inp"]), "[2D_INFILTRATION]"), []);
  set(s, 1, "infiltration", { use: "own", method: "CONSTANT", p1: 1, p2: "", p3: "", p4: "", p5: "" });
  set(s, 1, "infiltration", { use: "" }); // back to the default
  assert.equal(group(s, 1, "infiltration").fields[0].value, "");
});

test("a cell's own quality, bed quality and snow rows are the tables' rows, in place, undo", async () => {
  const s = await open(await coupled());
  s.setScopedRows("initQuality", [{ scope: "GLOBAL", target: "", values: { species: "TSS", value: 1 } }]);
  const q = group(s, 2, "quality");
  assert.deepEqual(q.fields.map((f) => [f.name, f.label, f.value]), [["q:TSS", "TSS", ""]]);
  assert.throws(() => set(s, 2, "quality", { "q:TSS": -1 }), /TSS: the concentration cannot be negative/);
  set(s, 2, "quality", { "q:TSS": 5 });
  assert.deepEqual(s.scopedRows("initQuality").rows.map((r) => [r.scope, r.target, r.values.value]), [["GLOBAL", "", 1], ["CELL", "3", 5]], "the table shows the cell's row");
  set(s, 2, "bedQuality", { "q:TSS": 0.5 });
  set(s, 4, "snow", { pack: "SP1", FC: 0.5 });
  assert.throws(() => set(s, 4, "snow", { pack: "SP1", SLOPE: 10 }), /give both slope and aspect/);
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual([lines(out, "[2D_INITIAL_QUALITY]"), lines(out, "[2D_INITIAL_BED_QUALITY]"), lines(out, "[2D_SNOW]")], [["* TSS 1", "CELL 3 TSS 5"], ["CELL 3 TSS 0.5"], ['CELL 5 SNOWPACK "SP1" FC 0.5']]);
  const t = await open(out);
  assert.deepEqual([groupValues(group(t, 2, "quality"))["q:TSS"], groupValues(group(t, 4, "snow")).pack], [5, "SP1"]);
  s.setGroup("cell", "2", "quality", { restore: q.restore }); // undo
  assert.deepEqual(s.scopedRows("initQuality").rows.map((r) => r.scope), ["GLOBAL"]);
  set(s, 4, "snow", { pack: "" });
  assert.deepEqual(s.scopedRows("snow").rows, []);
});

test("a cell's coupled 1D nodes: the triangle map, checked, the other cells' rows in place, undo", async () => {
  // The example's map row is for a tag ("vault" = cell 6): a rebuild would make it a cell row.
  const tagged = await open(await coupled());
  assert.deepEqual([tagged.cellCouplings("6").editable, tagged.cellCouplings("6").rows], [false, [{ values: { node: "ST1", cd: 0.6, area: 10 } }]]);
  assert.throws(() => tagged.setCellCouplings("0", []), /has a row for a tag/);
  const s = await open((await coupled()).replace(/^\s*vault(\s+ST1)/m, "6$1"));
  assert.deepEqual([s.cellCouplings("6").editable, s.cellCouplings("6").rows], [true, [{ values: { node: "ST1", cd: 0.6, area: 10 } }]]);
  const refuse = (rows, re) => assert.throws(() => s.setCellCouplings("0", rows), re);
  refuse([{ values: { node: "NOPE", cd: "", area: "" } }], /Row 1: choose the node/);
  refuse([{ values: { node: "J1", cd: 0, area: "" } }], /Cd must be above 0, or blank/);
  refuse([{ values: { node: "J1", cd: "", area: "" } }, { values: { node: "j1", cd: "", area: "" } }], /Row 2 repeats J1/);
  const before = s.setCellCouplings("0", [{ values: { node: "j1", cd: "", area: "" } }, { values: { node: "OUT1", cd: "", area: 0.5 } }]);
  assert.deepEqual(before, []);
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[2D_TRIANGLE_NODE_MAP]").map((r) => r.split(" ").slice(0, 2).join(" ")), ["6 ST1", "0 J1", "0 OUT1"]);
  assert.deepEqual(lines(out, "[2D_TRIANGLE_NODE_MAP]").slice(1), ["0 J1", "0 OUT1 0.65000000000000002 0.5"], "blank stays blank; with an area the positional row carries the 2D options' Cd");
  const t = await open(out);
  assert.deepEqual(t.cellCouplings("0").rows, [{ values: { node: "J1", cd: "", area: "" } }, { values: { node: "OUT1", cd: 0.65, area: 0.5 } }]);
  // Another cell's edit keeps J1's blanks (the engine would read them back as 0.65 and 1).
  t.setCellCouplings("2", [{ values: { node: "ST1", cd: 0.7, area: "" } }]);
  assert.deepEqual(lines(decoder.decode(t.writeAll()["m.inp"]), "[2D_TRIANGLE_NODE_MAP]").slice(1, 2), ["0 J1"]);
  s.setCellCouplings("0", before); // undo
  assert.deepEqual(s.triangleMap().rows.map((r) => [r.triangle, r.node]), [[6, "ST1"]]);
});

test("Bellinge: a cell card and Apply to all cells (with its undo) at 27,628 cells", async () => {
  const dir = new URL("../examples/bellinge/", import.meta.url),
    names = ["BellingeSWMM_v021_nopervious.inp", "BellingeSWMM_v021_nopervious.2dm", "rg_bellinge_2012-06-28_30.dat"];
  const inputs = Object.fromEntries(await Promise.all(names.map(async (n) => [n, new Uint8Array(await readFile(new URL(n, dir)))])));
  const s = await open(inputs[names[0]], { [names[1]]: inputs[names[1]], [names[2]]: inputs[names[2]] }, names[0]);
  let t0 = performance.now();
  s.fields("cell", "100");
  s.groups("cell", "100");
  s.cellCouplings("100");
  const card = performance.now() - t0;
  t0 = performance.now();
  const { count, before } = s.setAll("cell.init_hgl", 20);
  s.restoreAll("cell.init_hgl", before);
  const bulk = performance.now() - t0;
  assert.equal(count, 27628);
  assert.ok(card < 500 && bulk < 2000, "card " + card.toFixed(0) + " ms, apply + undo " + bulk.toFixed(0) + " ms");
  const files = s.writeAll();
  assert.deepEqual(lines(decoder.decode(files[names[1]]), "[2D_INITIAL_HGL]"), [], "undone: no HGL rows in the sidecar");
  s.close();
});
