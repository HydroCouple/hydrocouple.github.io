// Design storm (Plan B6): the New surface study form's hyetographs (surface.mjs rainfall) as a model edit through the
// engine — an INTENSITY time series from the simulation's start, read by a chosen rain gage or a new one; the run's
// end moved to an hour after the storm when it ends sooner; refused cases leave the model as it was; undone from the
// deck as it was.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { rainfall } from "../surface.mjs";
import { sketch } from "../view.mjs";
import { blankProject, cincinnati } from "../blank.mjs";

const decoder = new TextDecoder();
/** A section's rows as token lists. */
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
const open = async (project) => {
  const s = new ModelSession(await create());
  s.open(project);
  return s;
};

test("a new project: a triangular storm read by a new gage at the map's center, 12 five-minute intensities", async () => {
  const s = await open(blankProject(new Date(2026, 11, 2)));
  const before = decoder.decode(s.write());
  const r = s.designStorm({ shape: "triangular", depth: 25, minutes: 60, interval: 5, x: cincinnati.utm[0], y: cincinnati.utm[1], name: "STORM" });
  assert.equal(r.series, "STORM");
  const deck = decoder.decode(s.write());
  const gage = rows(deck, "[RAINGAGES]").find((g) => g[0] === r.gage);
  assert.ok(gage, "the new gage " + r.gage);
  assert.equal(gage[1], "INTENSITY");
  assert.ok(gage.includes("TIMESERIES") && gage.includes("STORM"), gage.join(" "));
  assert.equal(gage[2], "0:05");
  const series = rows(deck, "[TIMESERIES]").filter((x) => x[0] === "STORM");
  const expected = rainfall("triangular", 25, 60, 5);
  assert.equal(series.length, 12);
  series.forEach((x, k) => assert.ok(Math.abs(Number(x.at(-1)) - expected[k].intensity) < 1e-6, k + ": " + x.join(" ")));
  const [gx, gy] = rows(deck, "[SYMBOLS]").find((x) => x[0] === r.gage).slice(1).map(Number);
  assert.deepEqual([gx, gy], cincinnati.utm, "placed at the given point");
  assert.equal(sketch(deck).gages.includes(r.gage), true);
  // The blank project runs 24 h: its end stays.
  assert.equal(rows(deck, "[OPTIONS]").find((x) => x[0] === "END_DATE")[1], "12/03/2026");
  // Undo: the deck as it was.
  s.restore(r.before.token);
  assert.equal(decoder.decode(s.write()), before);
  s.close();
});

test("D4: what the form offers: each gage with the subcatchments that read it, the series names, the 2D rainfall mode", async () => {
  const load = async (file) => {
    const text = await readFile(new URL("../examples/" + file, import.meta.url), "utf8");
    return open({ name: file, entry: file, inputs: { [file]: new TextEncoder().encode(text) }, anchor: null, split: false });
  };
  let s = await load("network.inp");
  assert.deepEqual(s.stormTargets(), { gages: [{ id: "G1", subcatchments: ["S1", "S2"] }], series: ["TS1"], surface: null });
  s.close();
  s = await load("surface.inp");
  assert.deepEqual(s.stormTargets(), { gages: [{ id: "RG1", subcatchments: [] }], series: ["STORM"], surface: "NATURAL_NEIGHBOUR" });
  s.close();
});

test("a 24-hour SCS storm moves an earlier end; an existing gage; refusals change nothing", async () => {
  const text = await readFile(new URL("../examples/network.inp", import.meta.url), "utf8");
  const s = await open({ name: "n.inp", entry: "n.inp", inputs: { "n.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  const gage = rows(text, "[RAINGAGES]")[0][0];
  const before = decoder.decode(s.write());
  assert.throws(() => s.designStorm({ shape: "scs-ii", depth: 1, minutes: 60, interval: 5, gage, name: "D" }), /requires 24 hours/);
  assert.throws(() => s.designStorm({ shape: "triangular", depth: 1, minutes: 60, interval: 5, gage: "NOPE", name: "D" }), /No rain gage NOPE/);
  const existing = rows(text, "[TIMESERIES]")[0]?.[0];
  if (existing) assert.throws(() => s.designStorm({ shape: "triangular", depth: 1, minutes: 60, interval: 5, gage, name: existing }), /already exists/);
  assert.equal(decoder.decode(s.write()), before, "refusals leave the model as it was");
  const r = s.designStorm({ shape: "scs-ii", depth: 3, minutes: 1440, interval: 15, gage, name: "SCS" });
  assert.equal(r.gage, gage);
  const deck = decoder.decode(s.write());
  const g = rows(deck, "[RAINGAGES]").find((x) => x[0] === gage);
  assert.ok(g.includes("SCS") && g[2] === "0:15", g.join(" "));
  assert.equal(rows(deck, "[TIMESERIES]").filter((x) => x[0] === "SCS").length, 96);
  // The end: an hour after the storm (start + 25 h) when the deck ended sooner.
  const opt = (k) => rows(deck, "[OPTIONS]").find((x) => x[0] === k)?.[1];
  const start = new Date(opt("START_DATE") + " " + opt("START_TIME") + "Z"),
    end = new Date(opt("END_DATE") + " " + opt("END_TIME") + "Z");
  const ended = new Date(rows(text, "[OPTIONS]").find((x) => x[0] === "END_DATE")[1] + " " + rows(text, "[OPTIONS]").find((x) => x[0] === "END_TIME")[1] + "Z");
  if (ended - start < 25 * 3600000) assert.equal(end - start, 25 * 3600000);
  else assert.equal(+end, +ended);
  s.close();
});
