// Water age (interaction phase W1): the desktop's Water Age Sources dialog as cards and a table over the
// engine's [WATER_AGE_SOURCES] — the seven source ages and the DWF / external-inflow node overrides,
// checked first (the engine takes any number), the water age component registered as <model>.age on the
// first change (the desktop never registers it, so its edits are lost on save), saved and reopened; a
// refused write puts everything back; undo of the first change removes the registration.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groupValues } from "../properties.mjs";
import { AGE } from "../age.mjs";

const decoder = new TextDecoder(),
  encoder = new TextEncoder();
async function open(inputs) {
  const session = new ModelSession(await create());
  session.open({ name: "example1.inp", entry: "example1.inp", inputs, anchor: null, split: false });
  return session;
}
const example1 = async (age) => {
  const deck = await readFile(new URL("fixtures/example1.inp", import.meta.url));
  if (!age) return open({ "example1.inp": new Uint8Array(deck) });
  return open({ "example1.inp": encoder.encode(decoder.decode(deck) + '\n[PROCESS_COMPONENTS]\norg.hydrocouple.openswmm.waterage config="example1.age"\n'), "example1.age": encoder.encode(age) });
};
const card = (s, title) => s.groups("age", null).find((g) => g.title === title);
const set = (s, title, changes) => s.setGroup("age", null, card(s, title).key, { ...groupValues(card(s, title)), ...changes });
const value = (g, name) => g.fields.find((f) => f.name === name).value;
const registered = (s) => [...s.solver.processComponents].filter((c) => c.id === AGE).map((c) => c.config);
const ageFile = (files) => decoder.decode(files["example1.age"] ?? new Uint8Array());
const lines = (text) => text.split("\n").map((l) => l.trim().split(/\s+/).join(" "));

test("water age cards: the desktop's seven sources, the first change registers <model>.age, saved and reopened", async () => {
  const s = await example1();
  assert.deepEqual(s.groups("age", null).map((g) => g.title), ["Water age", "Sources"]);
  assert.deepEqual(card(s, "Sources").fields.map((f) => [f.label, f.value]), [["Rainfall / runoff", 0], ["Dry weather flow", 0], ["Groundwater", 0], ["RDII", 0], ["External inflow", 0], ["Routing interface file", 0], ["Initial network state", 0]]);
  assert.match(card(s, "Water age").note, /Water age is off/);
  assert.match(card(s, "Water age").note, /registers the water age component with example1\.age/);
  // WATER_AGE is a deck option: no component for it.
  set(s, "Water age", { enabled: "YES" });
  assert.equal(s.solver.options.get("WATER_AGE"), "YES");
  assert.deepEqual(registered(s), []);
  const after = set(s, "Sources", { RAINFALL: 3, DWF: -1.5, INITIAL_STATE: 6 });
  assert.deepEqual([value(after, "RAINFALL"), value(after, "DWF"), value(after, "INITIAL_STATE")], [3, -1.5, 6]);
  assert.deepEqual(registered(s), ["example1.age"]);
  const files = s.writeAll();
  assert.deepEqual(Object.keys(files).sort(), ["example1.age", "example1.inp"]);
  assert.match(decoder.decode(files["example1.inp"]), /org\.hydrocouple\.openswmm\.waterage\s+config="example1\.age"/);
  const rows = lines(ageFile(files));
  for (const line of ["RAINFALL GLOBAL 3", "DWF GLOBAL -1.5", "INITIAL_STATE GLOBAL 6"]) assert.ok(rows.includes(line), line + " in\n" + ageFile(files));
  assert.ok(!rows.some((l) => /^(GW|RDII|EXTERNAL_INFLOW|IFACE) /.test(l)), "an untouched source writes no row");
  const r = await open(files);
  assert.deepEqual([value(card(r, "Sources"), "RAINFALL"), value(card(r, "Sources"), "DWF"), value(card(r, "Water age"), "enabled")], [3, -1.5, "YES"]);
});

test("water age cards: the desktop's range before the engine (which takes any number); an existing file is read", async () => {
  const s = await example1();
  assert.throws(() => set(s, "Sources", { RAINFALL: 2e6 }), /Rainfall \/ runoff's age is between -1000000 and 1000000 hours/);
  assert.throws(() => set(s, "Sources", { GW: "" }), /Groundwater's age is between/);
  assert.throws(() => set(s, "Sources", { RDII: Number.NaN }), /RDII's age is between/);
  assert.deepEqual(registered(s), [], "nothing refused registers the component");
  const t = await example1("[WATER_AGE_SOURCES]\nEXTERNAL_INFLOW GLOBAL 0.5\nINITIAL_STATE GLOBAL 6.0\n");
  assert.deepEqual([value(card(t, "Sources"), "EXTERNAL_INFLOW"), value(card(t, "Sources"), "INITIAL_STATE")], [0.5, 6]);
  assert.match(card(t, "Water age").note, /saved in example1\.age/);
});

test("water age cards: undo of the first change removes the registration; a refused write puts everything back", async () => {
  const s = await example1();
  const before = card(s, "Sources");
  assert.equal(before.restore.registered, false);
  set(s, "Sources", { RAINFALL: 3 });
  assert.deepEqual(registered(s), ["example1.age"]);
  s.setGroup("age", null, "sources", { restore: before.restore });
  assert.deepEqual(registered(s), []);
  assert.equal(value(card(s, "Sources"), "RAINFALL"), 0);
  assert.deepEqual(Object.keys(s.writeAll()), ["example1.inp"]);
  // An engine refusal in the middle of a write: the values and the registration go back.
  // (solver.waterAge hands out new views: the class's method is the one to stand in for.)
  const proto = Object.getPrototypeOf(s.solver.waterAge.globals),
    setGlobal = proto.set;
  proto.set = function (k, h) {
    if (k === "RDII") throw new Error("refused by the engine");
    return setGlobal.call(this, k, h);
  };
  try {
    assert.throws(() => set(s, "Sources", { RAINFALL: 4, RDII: 2 }), /refused by the engine/);
  } finally {
    proto.set = setGlobal;
  }
  assert.equal(value(card(s, "Sources"), "RAINFALL"), 0, "the earlier write is undone");
  assert.deepEqual(registered(s), []);
});

test("water age overrides: dry weather flow and external inflow per node, the desktop's rules, saved and reopened, undo", async () => {
  const s = await example1();
  const t = s.scopedRows("ageSourceOverrides");
  assert.deepEqual([t.title, t.rows, t.columns.map((c) => c.label)], ["Source overrides", [], ["Source", "Node", "Age (hours)"]]);
  const rows = (list) => list.map(([source, node, value]) => ({ values: { source, node, value } }));
  assert.throws(() => s.setScopedRows("ageSourceOverrides", rows([["GW", "J1", 4]])), /Row 1: choose dry weather flow or external inflow/);
  assert.throws(() => s.setScopedRows("ageSourceOverrides", rows([["DWF", "nosuch", 4]])), /Row 1: choose the node/);
  assert.throws(() => s.setScopedRows("ageSourceOverrides", rows([["DWF", "J1", 4], ["DWF", "j1", 5]])), /Row 2 repeats an earlier row/);
  assert.throws(() => s.setScopedRows("ageSourceOverrides", rows([["DWF", "J1", Infinity]])), /Row 1: the age is between/);
  assert.deepEqual(registered(s), []);
  const before = s.setScopedRows("ageSourceOverrides", rows([["DWF", "j1", 5], ["EXTERNAL_INFLOW", "J2", -1]]));
  assert.deepEqual(before, []);
  assert.deepEqual(s.scopedRows("ageSourceOverrides").rows, rows([["DWF", "J1", 5], ["EXTERNAL_INFLOW", "J2", -1]]), "the model's spelling");
  assert.deepEqual(registered(s), ["example1.age"]);
  const files = s.writeAll();
  for (const line of ["DWF NODE J1 5", "EXTERNAL_INFLOW NODE J2 -1"]) assert.ok(lines(ageFile(files)).includes(line), line);
  const r = await open(files);
  assert.equal(r.scopedRows("ageSourceOverrides").rows.length, 2);
  s.setScopedRows("ageSourceOverrides", before);
  assert.deepEqual(s.scopedRows("ageSourceOverrides").rows, []);
});
