// Results on the map (interaction phase V4b): the per-kind result style (defaults as the desktop's,
// values kept in range, remembered), classes and colors for a time's values, and every object's
// value at every period read from a real run's binary output. V4c: the renderers over the model's
// attributes (categories, rules) and the attributes read from a real model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { simulate } from "../simulation.mjs";
import { readSlices } from "../series.mjs";
import { ResultStyle, resultDefaults, classify, categoryColor, sampleCategories, categorize, ruleColors, ruleFields, sizePixels } from "../result-style.mjs";
import { ModelSession } from "../model.mjs";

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
  assert.deepEqual([s.of("conduits").classes, s.of("conduits").ramp, s.of("conduits").sizeMax], [12, "viridis", 256], "px as the desktop's 0–256");
  s.set("junctions", { variable: "FLOW" }); // not a node variable
  assert.equal(s.of("junctions").variable, "DEPTH");
  s.set("junctions", { mode: "graduated", variable: "POLLUT:0" });
  assert.deepEqual(s.themed, ["junctions", "conduits"]);
  const again = new ResultStyle({ storage });
  assert.deepEqual([again.of("conduits").variable, again.of("junctions").variable], ["VELOCITY", "POLLUT:0"]);
  again.reset("conduits");
  assert.deepEqual(again.of("conduits"), resultDefaults("conduits"));
});

test("classes: equal intervals over the whole run, the frame's own range, or a custom one; colors", () => {
  const style = { ...resultDefaults("conduits"), mode: "graduated", classes: 4, size: true };
  const c = classify(style, [0, 1, 2, 3, NaN], [0, 4]);
  assert.deepEqual(c.breaks, [0, 1, 2, 3, 4]);
  assert.equal(c.colors.length, 4);
  assert.deepEqual([c.color(0.5), c.color(3.9), c.color(99), c.color(NaN)], [c.colors[0], c.colors[3], c.colors[3], null]);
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

test("categorized and rule-based by an attribute: the desktop's palette, every value its color, the first rule that holds (V4c)", () => {
  const style = new ResultStyle({ storage: memory() });
  // The desktop's sampling palette: hue steps of 0.137 at saturation 0.55, value 0.85.
  assert.equal(categoryColor(0), "#d96262");
  assert.notEqual(categoryColor(1), categoryColor(0));
  const tags = ["Trunk", "", "Lateral", "Trunk", null, 3];
  const cats = sampleCategories(tags);
  assert.deepEqual(cats.map((c) => [c.value, c.label]), [["Trunk", "Trunk"], ["", "(empty)"], ["Lateral", "Lateral"], ["3", "3"]], "unique values in the objects' order; a missing value is the empty category");
  assert.deepEqual(sampleCategories(["Trunk", "New"], cats).map((c) => [c.value, c.color]), [["New", categoryColor(4)]], "sampling again adds the new values with the next colors");
  style.set("conduits", { mode: "categorized", field: "tag", categories: [...cats.slice(0, 2), { value: "x", label: "x", color: "#ZZZ" }] });
  const st = style.of("conduits");
  assert.equal(st.categories[2].color, "#888888", "a color that is not one is replaced");
  assert.deepEqual(categorize(st, tags), [cats[0].color, cats[1].color, null, cats[0].color, cats[1].color, null], "the empty category matches a missing value; another value keeps the symbol");
  assert.deepEqual(categorize({ ...st, other: "#123456" }, ["Lateral"]), ["#123456"], "or takes All other values");
  // Rules: the first that holds; a rule that cannot be read holds for none and says why.
  const rules = { rules: [{ expr: "max_depth > 3", label: "Deep", color: "#ff0000" }, { expr: "tag = 'Trunk' AND", label: "Broken", color: "#00ff00" }, { expr: "tag LIKE 'T%'", label: "Trunks", color: "#0000ff" }], other: "" };
  const objects = [{ max_depth: 4, tag: "Trunk" }, { max_depth: 1, tag: "Trunk" }, { max_depth: 1, tag: "Lateral" }];
  const r = ruleColors(rules, 3, (i, name) => objects[i][name]);
  assert.deepEqual(r.colors, ["#ff0000", "#0000ff", null]);
  assert.match(r.errors[1], /ends too soon/);
  assert.deepEqual(r.errors.filter(Boolean).length, 1);
  assert.deepEqual(ruleFields(rules), ["max_depth", "tag"]);
  // Remembered with the rest of the style.
  style.set("junctions", { mode: "rules", rules: rules.rules.slice(0, 1), other: "#00AA00" });
  assert.deepEqual(new ResultStyle({ storage: style.storage }).of("junctions").rules, [{ expr: "max_depth > 3", label: "Deep", color: "#ff0000" }]);
  assert.equal(style.of("junctions").other, "#00aa00");
  assert.deepEqual(style.attributed.sort(), ["conduits", "junctions"]);
  assert.deepEqual(style.themed, [], "neither reads results");
});

test("a model's attributes: catalog fields by their path, cross-sections, user flags; values in the objects' order (V4c)", async () => {
  const text = await readFile(new URL("./fixtures/example1.inp", import.meta.url));
  const s = new ModelSession(await create());
  s.open({ name: "e.inp", entry: "e.inp", inputs: { "e.inp": new Uint8Array(text) }, anchor: null, split: false });
  const names = (leaf) => s.attributeFields(leaf).map((f) => f.name);
  assert.ok(names("conduits").includes("length") && names("conduits").includes("shape") && names("conduits").includes("geom1"));
  assert.ok(!names("conduits").includes("flow") && !names("conduits").includes("pump_curve"), "no run state, no other kind's fields");
  assert.ok(names("outfalls").includes("outfall_type") && !names("junctions").includes("outfall_type"));
  assert.ok(names("subcatchments").includes("infiltration_model") && !names("subcatchments").includes("rainfall"));
  const fields = s.attributeFields("conduits");
  assert.equal(fields.findIndex((f) => f.type === "number") > fields.findLastIndex((f) => f.type === "text"), true, "text first");
  assert.deepEqual(fields.find((f) => f.name === "length"), { name: "length", path: "link.length", label: "Length", type: "number", unit: "ft" });
  assert.deepEqual(s.attributeValues("conduits", "tag", ["C1", "C2"]), ["Swale", "Gutter"]);
  assert.deepEqual(s.attributeValues("conduits", "shape", ["C1"]), ["TRAPEZOIDAL"]);
  assert.deepEqual(s.attributeValues("conduits", "geom1", ["C1"]), [3]);
  assert.deepEqual(s.attributeValues("outfalls", "outfall_type", ["O1"]), ["FREE"], "an enumeration by its name");
  assert.deepEqual(s.attributeValues("outfalls", "outfall_flap_gate", ["O1"]), ["NO"]);
  assert.deepEqual(s.attributeValues("junctions", "max_depth", ["J1", "nope"]), [3, null], "an object the model does not have");
  assert.throws(() => s.attributeValues("junctions", "nope", ["J1"]), /No attribute nope for junctions/);
  // A user flag is an attribute too (the engine keeps flag names in upper case).
  s.setUserFlags([{ name: "zone", type: "STRING", description: "" }], [["LINK", "C1", "zone", "north"]]);
  assert.deepEqual(s.attributeFields("conduits").find((f) => f.name === "ZONE"), { name: "ZONE", label: "ZONE (user flag)", type: "text", unit: "", flag: true });
  assert.deepEqual(s.attributeValues("conduits", "ZONE", ["C1", "C2"]), ["north", null]);
});

test("the size channel (V4e): the desktop's SizeChannel — scales, start at zero, area for markers; a style saved before it", () => {
  const st = { ...resultDefaults("conduits"), size: true, sizeMin: 2, sizeMax: 14, sizeZero: false };
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + " vs " + b);
  // Linear widths over [10, 20].
  assert.deepEqual([10, 15, 20, 25, 5].map((v) => sizePixels(st, v, 10, 20)), [2, 8, 14, 14, 2], "clamped to the range");
  // Start at zero: [0, 20], so 10 is halfway.
  assert.equal(sizePixels({ ...st, sizeZero: true }, 10, 10, 20), 8);
  assert.equal(sizePixels({ ...st, sizeZero: true }, -5, -10, 10), 5, "a negative lower end is kept");
  // Square root: t = (√v − √lo) / (√hi − √lo); logarithmic: log 1 + value; negatives floored at 0.
  close(sizePixels({ ...st, sizeScale: "sqrt" }, 4, 0, 16), 2 + 12 * 0.5);
  close(sizePixels({ ...st, sizeScale: "log" }, Math.E - 1, 0, Math.E ** 2 - 1), 2 + 12 * 0.5);
  close(sizePixels({ ...st, sizeScale: "sqrt" }, -9, -9, 16), 2, "the floored lower end");
  // A marker's AREA follows the value: √(min² + t(max² − min²)).
  close(sizePixels(st, 15, 10, 20, true), Math.sqrt(4 + 0.5 * (196 - 4)));
  assert.equal(sizePixels(st, 7, 7, 7), 8, "a range of no width: the middle");
  assert.equal(sizePixels(st, NaN, 0, 1), null);
  // An area is not sized; a style saved before the channel keeps sizing by its color's variable (or attribute).
  const storage = memory();
  storage.setItem("openswmm.resultStyle", JSON.stringify({ conduits: { mode: "graduated", variable: "VELOCITY", size: true }, junctions: { mode: "attribute", field: "max_depth", size: true }, subcatchments: { size: true } }));
  const s = new ResultStyle({ storage });
  assert.deepEqual([s.of("conduits").sizeBy, s.of("conduits").sizeZero, s.of("junctions").sizeBy, s.of("subcatchments").size], ["VELOCITY", false, "attr:max_depth", false]);
  // The variables a leaf reads: its color's and its size's.
  s.set("conduits", { sizeBy: "DEPTH" });
  assert.deepEqual(s.results("conduits"), ["VELOCITY", "DEPTH"]);
  s.set("conduits", { mode: "none" });
  assert.deepEqual([s.results("conduits"), s.themed.includes("conduits")], [["DEPTH"], true], "a single symbol sized by a result");
  assert.deepEqual(s.attributed, ["junctions"]);
});
