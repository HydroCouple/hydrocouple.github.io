// Mesh vertices (interaction phase E3d-8): a vertex's card (its place; its 1D coupling, the
// [2D_VERTEX_NODE_MAP] row — the engine takes an unknown node, then drops it when the deck is opened
// again, and any Cd, so both are checked) written and reopened; Auto-couple (each node takes the vertex
// it sits on, among the selected or all; one already coupled stays) and its undo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groupValues } from "../properties.mjs";

const decoder = new TextDecoder();
async function open(text) {
  const session = new ModelSession(await create());
  session.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return session;
}
const coupled = async () => decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url)));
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
const group = (s, key, g) => s.groups("vertex", key).find((x) => x.key === g);
const set = (s, key, changes) => s.setGroup("vertex", key, "coupling", { ...groupValues(group(s, key, "coupling")), ...changes });

test("a vertex's card: its place and 1D coupling, checked, written, reopened, cleared", async () => {
  const s = await open(await coupled());
  assert.equal(s.summary().vertices, 9);
  assert.deepEqual(groupValues(group(s, "4", "vertex")), { index: "4", x: "10", y: "10" });
  assert.deepEqual(groupValues(group(s, "4", "coupling")), { node: "J1", cd: 0.65, area: 2 }, "the deck's row: vertex 4 → J1");
  assert.deepEqual(groupValues(group(s, "0", "coupling")), { node: "", cd: "", area: "" });
  assert.throws(() => s.groups("vertex", "9"), /a vertex is a number from 0 to 8/);
  assert.throws(() => set(s, "0", { node: "NOPE" }), /No node NOPE in this model/);
  assert.throws(() => set(s, "0", { node: "ST1", cd: 5 }), /Cd is from 0.001 to 1/);
  assert.throws(() => set(s, "0", { node: "ST1", area: 0 }), /area is from 0.0001 to 1000000/);
  assert.throws(() => s.setGroup("vertex", "0", "vertex", {}), /read only/);
  set(s, "0", { node: "st1", cd: "", area: "" });
  assert.deepEqual(groupValues(group(s, "0", "coupling")), { node: "ST1", cd: 0.65, area: 1 }, "a blank Cd and area take the desktop's defaults");
  set(s, "4", { node: "" });
  const out = decoder.decode(s.writeAll()["m.inp"]);
  // The engine writes Cd as its double reads (0.65000000000000002): compared by value.
  assert.deepEqual(lines(out, "[2D_VERTEX_NODE_MAP]").map((l) => l.split(" ").map((t) => (Number.isFinite(Number(t)) ? Number(t) : t))), [[0, "ST1", 0.65, 1]]);
  const t = await open(out);
  assert.deepEqual([groupValues(group(t, "0", "coupling")).node, groupValues(group(t, "4", "coupling")).node], ["ST1", ""]);
});

test("Auto-couple: a node takes the vertex it sits on; the selection limits it; a coupled vertex stays; undo", async () => {
  const s = await open(await coupled());
  // J1 (10, 10) sits on vertex 4, already coupled; ST1 (15, 15) and the outfalls on none.
  let r = s.autoCouple([]);
  assert.deepEqual([r.coupled, r.alreadyCoupled, r.unmatched], [[], 1, 3]);
  set(s, "4", { node: "" });
  r = s.autoCouple(["0", "1"]);
  assert.deepEqual([r.coupled, r.alreadyCoupled, r.unmatched], [[], 0, 4], "vertex 4 not among the selected");
  r = s.autoCouple([]);
  assert.deepEqual([r.coupled, r.alreadyCoupled, r.unmatched], [[[4, "J1"]], 0, 3]);
  assert.deepEqual(groupValues(group(s, "4", "coupling")), { node: "J1", cd: 0.65, area: 1 }, "the desktop's defaults");
  s.restoreVertexCouplings(r.before);
  assert.equal(groupValues(group(s, "4", "coupling")).node, "", "undo puts the vertex back");
});
