// Results on the map (interaction phase V4b): the per-kind result style (defaults as the desktop's,
// values kept in range, remembered), classes and colors for a time's values, and every object's
// value at every period read from a real run's binary output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { simulate } from "../simulation.mjs";
import { readSlices } from "../series.mjs";
import { ResultStyle, resultDefaults, classify } from "../result-style.mjs";

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

test("the result style: the desktop's defaults per kind, values in range, remembered", () => {
  const storage = memory();
  const s = new ResultStyle({ storage });
  assert.deepEqual([s.of("junctions").variable, s.of("conduits").variable, s.of("subcatchments").variable], ["DEPTH", "FLOW", "RUNOFF"]);
  assert.deepEqual([s.of("conduits").mode, s.of("conduits").classes, s.of("conduits").method, s.of("conduits").ramp, s.of("conduits").range], ["none", 5, "equal", "viridis", "run"]);
  s.set("conduits", { mode: "graduated", variable: "VELOCITY", classes: 40, ramp: "nope", sizeMax: 500 });
  assert.deepEqual([s.of("conduits").classes, s.of("conduits").ramp, s.of("conduits").sizeMax], [12, "viridis", 64]);
  s.set("junctions", { variable: "FLOW" }); // not a node variable
  assert.equal(s.of("junctions").variable, "DEPTH");
  s.set("junctions", { mode: "graduated", variable: "POLLUT:0" });
  assert.deepEqual(s.themed, ["junctions", "conduits"]);
  const again = new ResultStyle({ storage });
  assert.deepEqual([again.of("conduits").variable, again.of("junctions").variable], ["VELOCITY", "POLLUT:0"]);
  again.reset("conduits");
  assert.deepEqual(again.of("conduits"), resultDefaults("conduits"));
});

test("classes: equal intervals over the whole run, the frame's own range, or a custom one; colors and sizes", () => {
  const style = { ...resultDefaults("conduits"), mode: "graduated", classes: 4, size: true };
  const c = classify(style, [0, 1, 2, 3, NaN], [0, 4]);
  assert.deepEqual(c.breaks, [0, 1, 2, 3, 4]);
  assert.equal(c.colors.length, 4);
  assert.deepEqual([c.color(0.5), c.color(3.9), c.color(99), c.color(NaN)], [c.colors[0], c.colors[3], c.colors[3], null]);
  assert.deepEqual([c.size(0), c.size(4), c.size(2)], [4, 18, 11]);
  assert.deepEqual(classify({ ...style, range: "frame" }, [10, 20], [0, 4]).breaks, [10, 12.5, 15, 17.5, 20]);
  assert.deepEqual(classify({ ...style, range: "custom", min: -2, max: 2 }, [0], [0, 4]).breaks, [-2, -1, 0, 1, 2]);
});

test("every object's value at every period, from the network example's run", async () => {
  const text = await readFile(new URL("../examples/network.inp", import.meta.url), "utf8");
  const run = await simulate(await create(), { name: "network", entry: "network.inp", inputs: { "network.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  const out = run.files[Object.keys(run.files).find((p) => p.endsWith("/model.out"))];
  const r = readSlices(await create(), out, [
    { key: "a", kind: "link", variable: "FLOW" },
    { key: "b", kind: "node", variable: "DEPTH" },
    { key: "c", kind: "node", variable: "NOPE" },
  ]);
  const periods = r.seconds.length;
  assert.ok(periods > 10);
  assert.equal(r.slices[0].values.length, periods * r.ids.link.length);
  assert.equal(r.slices[1].values.length, periods * r.ids.node.length);
  assert.match(r.slices[2].error, /No node result NOPE/);
  // The last period's flows are the reader's own.
  const last = Array.from(r.slices[0].values.slice((periods - 1) * r.ids.link.length));
  assert.ok(last.some((v) => v !== 0), "flows at the end");
});
