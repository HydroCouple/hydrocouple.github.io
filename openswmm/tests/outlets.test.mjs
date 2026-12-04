// Outlets after Generate mesh (Plan B7; the New surface study form's outlets): NORMAL_FLOW on the mesh's outer edges
// facing south (outward within 45° of south) or on the whole outer perimeter, through the engine's edge groups; the
// rows the deck gets are checked against its own geometry; undone by restoreEdgeGroups; refused when no edge faces
// south.
import assert from "node:assert/strict";
import { test } from "node:test";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { edgeEnds } from "../mesh-edges.mjs";

const decoder = new TextDecoder();
const rows = (text, section) => {
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const t = line.split(";")[0].trim();
    if (t.startsWith("[")) on = t.toUpperCase() === section;
    else if (on && t) out.push(t.split(/\s+/));
  }
  return out;
};
/** A mesh-only deck: vertices [[x, y, z]] and triangles [[a, b, c]] (0-based). */
const deck = (vertices, triangles) =>
  [
    "[OPTIONS]",
    "FLOW_UNITS CMS",
    "START_DATE 01/01/2026",
    "START_TIME 00:00:00",
    "END_DATE 01/01/2026",
    "END_TIME 01:00:00",
    "",
    "[2D_OPTIONS]",
    "DRY_DEPTH 0.001",
    "",
    "[2D_VERTICES]",
    ...vertices.map((v) => v.join(" ")),
    "",
    "[2D_TRIANGLES]",
    ...triangles.map((t) => t.join(" ") + " 0.03"),
    "",
  ].join("\n");
const open = async (text) => {
  const s = new ModelSession(await create());
  s.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return s;
};
// A 2 by 2 grid of 10 m squares, each split in two: 9 vertices, 8 triangles, 8 outer edges, 2 along y = 0.
const grid = [];
for (let j = 0; j <= 2; j++) for (let i = 0; i <= 2; i++) grid.push([i * 10, j * 10, 0]);
const tris = [];
for (let j = 0; j < 2; j++)
  for (let i = 0; i < 2; i++) {
    const a = j * 3 + i,
      b = a + 1,
      c = a + 3,
      d = a + 4;
    tris.push([a, b, d], [a, d, c]);
  }
/** The [2D_BOUNDARY_CONDITIONS] NORMAL_FLOW rows of a written deck, with their edges' end points. */
const outletsOf = (text) =>
  rows(text, "[2D_BOUNDARY_CONDITIONS]")
    .filter((r) => r[2] === "NORMAL_FLOW")
    .map((r) => ({ cell: +r[0], edge: +r[1], slope: +r[3], ends: edgeEnds(tris[+r[0]], +r[1]).map((v) => grid[v]) }));

test("south: the two edges along y = 0; the whole perimeter: all eight outer edges; undone", async () => {
  const s = await open(deck(grid, tris));
  const before = rows(decoder.decode(s.write()), "[2D_BOUNDARY_CONDITIONS]");
  const r = s.setOutlets("south", 0.02);
  assert.equal(r.targets.length, 2);
  let out = outletsOf(decoder.decode(s.write()));
  assert.equal(out.length, 2);
  for (const o of out) {
    assert.ok(o.ends.every((p) => p[1] === 0), JSON.stringify(o));
    assert.equal(o.slope, 0.02);
  }
  s.restoreEdgeGroups("boundary", r.targets, r.before);
  assert.deepEqual(rows(decoder.decode(s.write()), "[2D_BOUNDARY_CONDITIONS]"), before, "undone");
  const all = s.setOutlets("perimeter", 0.01);
  assert.equal(all.targets.length, 8);
  out = outletsOf(decoder.decode(s.write()));
  assert.equal(out.length, 8);
  assert.ok(out.every((o) => o.ends.every(([x, y]) => x === 0 || x === 20 || y === 0 || y === 20)), "outer edges only");
  s.close();
});

test("no outer edge facing south (a triangle pointing down): refused, nothing set", async () => {
  const s = await open(deck([[0, 10, 0], [10, 10, 0], [5, 0, 0]], [[0, 2, 1]]));
  const before = decoder.decode(s.write());
  assert.throws(() => s.setOutlets("south", 0.01), /No outer edge of the mesh faces south/);
  assert.equal(decoder.decode(s.write()), before);
  assert.throws(() => s.setOutlets("north", 0.01), /Choose where the outlets are/);
  s.close();
});
