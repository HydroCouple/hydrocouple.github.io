// Live results (interaction phase O2, the desktop's Live rendering). With live results off a run reads no result at its
// preview samples (no 2D frame, no 1D output read) while its progress keeps coming; a change during the run takes
// effect at the next sample and resumes from the newest; a 2D run with samples taken while off gets its playback
// frames from its 2D results file (defaulted to run/<model>.2d.h5 when the model names none, as the desktop's
// default), equal to the frames a live run records at the same times; the live 1D results are the binary output's
// periods as the run writes them, equal to the finished file's. The live-plane fixture reports every minute and runs
// 2:58:59, so its preview samples (every 59.994 s) fall on the routing steps at its report times.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { OutputReader, Surface2D } from "../vendor/engine/index.js";
import { simulate } from "../simulation.mjs";
import { liveSlices, readSlices } from "../series.mjs";

const deck = async (url, name) => ({ name, entry: name + ".inp", inputs: { [name + ".inp"]: await readFile(url) }, anchor: null, split: false });
const plane = () => deck(new URL("./fixtures/live-plane.inp", import.meta.url), "live-plane");
const network = () => deck(new URL("../examples/network.inp", import.meta.url), "network");
const requests = [
  { key: "node:DEPTH", kind: "node", variable: "DEPTH" },
  { key: "link:FLOW", kind: "link", variable: "FLOW" },
];

/** Count the engine reads a sample makes: the 2D depths and velocities and the binary output's refreshes. */
const reads = { depths: 0, velocities: 0, refresh: 0 };
for (const [proto, name, key] of [
  [Surface2D.prototype, "getDepths", "depths"],
  [Surface2D.prototype, "getVelocities", "velocities"],
  [OutputReader.prototype, "refresh", "refresh"],
]) {
  const original = proto[name];
  proto[name] = function (...args) {
    reads[key]++;
    return original.apply(this, args);
  };
}
const counted = () => ({ ...reads });

/** Run a model; `onSample(k, control)` at each preview sample (k from 1) may change the live setting. */
async function run(project, control, onSample = () => {}) {
  const messages = [];
  let k = 0;
  control.check = async () => {
    onSample(++k, control);
    return "continue";
  };
  for (const key of Object.keys(reads)) reads[key] = 0;
  const result = await simulate(await create(), project, (m) => messages.push(m), control);
  const of = (type) => messages.filter((m) => m.type === type);
  return { result, messages, frames: of("frame"), slices: of("slices"), progress: of("progress").filter((m) => !m.final), reads: counted() };
}
const same = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

test("live results off: the run reads no result at its samples, its progress keeps coming", async () => {
  const off = await run(await plane(), { live: false, live1d: requests });
  assert.equal(off.frames.length, 0, "no 2D frame");
  assert.equal(off.slices.length, 0, "no 1D results");
  assert.deepEqual(off.reads, { depths: 0, velocities: 0, refresh: 0 }, "no engine read for results at any sample");
  assert.equal(off.progress.length, 180, "a progress report at every preview sample");
  assert.equal(off.messages.filter((m) => m.type === "progress" && m.final).length, 1);
  // The same run with live results on reads them at every sample (the counters see the reads).
  const on = await run(await plane(), { live1d: requests });
  assert.equal(on.frames.length, 180);
  assert.equal(on.reads.depths, 180);
  assert.equal(on.reads.velocities, 180);
  assert.ok(on.reads.refresh > 0, "the binary output is read while live");
});

test("a 2D run with live results off plays its 2D results file, equal to the frames a live run records", async () => {
  const on = await run(await plane(), {});
  const off = await run(await plane(), { live: false });
  // The model names no 2D results file: the run defaults one in its run folder, as the desktop's <model>.2d.h5.
  assert.equal(off.result.surfaceOutput, "run/live-plane.2d.h5");
  assert.ok(off.result.files["run/live-plane.2d.h5"]?.length > 0, "the 2D results file is among the run's outputs");
  assert.equal(on.result.frames, undefined, "a live run keeps the frames it recorded");
  assert.equal(off.messages.find((m) => m.type === "status")?.message, "2D results file defaulted to run/live-plane.2d.h5 — set [2D_OPTIONS] OUTPUT_FILE to change it.");
  // The playback: every report time of the file (the file starts at the first report time, a live run at 0).
  const played = off.result.frames;
  assert.deepEqual(
    played.map((f) => f.seconds),
    Array.from({ length: 178 }, (_, i) => 60 * (i + 1)),
  );
  // A live sample's time is the routing step's (the engine's clock in days, so 779.9999999999999 for 780 s).
  const live = new Map(on.frames.map((f) => [Math.round(f.seconds), f]));
  assert.equal(on.frames.length, 180);
  let wet = 0;
  for (const f of played) {
    const g = live.get(f.seconds);
    assert.ok(g, "a live frame at " + f.seconds + " s");
    for (const k of ["depth", "u", "v"]) assert.ok(same(f[k], g[k]), k + " at " + f.seconds + " s");
    assert.ok(f.depth instanceof Float32Array && f.u instanceof Float32Array && f.v instanceof Float32Array);
    if (f.depth.some((d) => d > 0.001)) wet++;
  }
  assert.ok(wet > 50, "the comparison covers wet frames (" + wet + ")");
});

test("turning live results off and on during a run: the map holds, then resumes from the newest sample", async () => {
  // Turned off after sample 3 (the check that follows it) and on after sample 9: samples 4 to 9 read nothing.
  const toggled = await run(await plane(), {}, (k, control) => {
    if (k === 3) control.live = false;
    if (k === 9) control.live = true;
  });
  const times = toggled.progress.map((m) => m.seconds);
  assert.deepEqual(
    toggled.frames.map((f) => f.seconds),
    times.filter((t, i) => i <= 3 || i >= 10),
    "frames up to the toggle, none while off, then every sample again",
  );
  assert.equal(toggled.frames[4].seconds, times[10], "the first frame back is the newest sample");
  assert.equal(toggled.reads.depths, times.length - 6, "six samples read nothing");
  // A run with a gap plays the saved file's report times.
  assert.equal(toggled.result.frames.length, 178);
});

test("live 1D results are the binary output's periods as the run writes them, equal to the finished file", async () => {
  const live = await run(await network(), { live1d: requests });
  assert.ok(live.slices.length > 10, "slices at many samples");
  const out = Object.keys(live.result.files).find((p) => p.endsWith("/model.out"));
  const done = readSlices(await create(), live.result.files[out], requests);
  for (const q of requests) {
    const got = live.slices.flatMap((m) => m.slices.filter((s) => s.key === q.key));
    assert.equal(got[0].from, 0);
    assert.deepEqual(got[0].ids, done.ids[q.kind], "the objects' ids with the first periods");
    // Each message continues where the last ended.
    for (let i = 1; i < got.length; i++) assert.equal(got[i].from * done.ids[q.kind].length, got.slice(0, i).reduce((n, s) => n + s.values.length, 0));
    const values = Float32Array.from(got.flatMap((s) => Array.from(s.values)));
    const want = done.slices.find((s) => s.key === q.key).values;
    assert.equal(values.length, want.length, q.key + ": every period of the finished file");
    assert.ok(same(values, want), q.key + ": the finished file's values");
    assert.ok(values.some((v) => v !== 0), "not vacuous");
  }
  assert.deepEqual(live.slices.at(-1).seconds, done.seconds, "the periods' times");
  // A sample shows the periods written by then: none after the sample's own time.
  const at = live.progress.map((m) => m.seconds);
  for (const m of live.slices) {
    const k = live.messages.indexOf(m),
      next = live.messages.slice(k).find((x) => x.type === "progress");
    assert.ok(m.seconds.at(-1) <= next.seconds + 1e-6, "period " + m.seconds.at(-1) + " s read at the sample of " + next.seconds + " s");
  }
  assert.ok(at.length > live.slices.length, "a sample with no new period sends nothing");
});

test("live 1D results off for part of a run, then on: no read while off, then the periods since catch up", async () => {
  // Off after sample 20, on after sample 60: samples 21 to 60 read nothing.
  const toggled = await run(await network(), { live1d: requests }, (k, control) => {
    if (k === 20) control.live = false;
    if (k === 60) control.live = true;
  });
  const progress = toggled.progress;
  const index = (m) => progress.indexOf(toggled.messages.slice(toggled.messages.indexOf(m)).find((x) => x.type === "progress"));
  const samples = toggled.slices.map(index);
  assert.ok(samples.every((i) => i <= 20 || i >= 61), "nothing read while off: samples " + samples.join(" "));
  const first = toggled.slices.find((m) => index(m) > 20);
  assert.equal(index(first), 61, "read again at the first sample back");
  const node = (m) => m.slices.find((s) => s.key === "node:DEPTH");
  const before = toggled.slices.filter((m) => index(m) <= 20);
  assert.equal(node(first).from, node(before.at(-1)).from + node(before.at(-1)).values.length / node(before[0]).ids.length, "the periods written while off arrive at once");
});

test("the run worker: a run started with live results off, turned on by a message, frames from the next sample", async () => {
  // The worker's own message handler, with a stand-in `self` (as run-control.test.mjs); "live" arrives while the run
  // reports its 5th sample, as the page's checkbox would between samples.
  const messages = [];
  let reported = 0;
  globalThis.self = {};
  globalThis.postMessage = (m) => {
    messages.push(m);
    if (m.type === "progress" && ++reported === 5) self.onmessage({ data: { type: "live", on: true } });
  };
  await import("../worker.mjs");
  await self.onmessage({ data: { type: "run", project: await plane(), live: false } });
  const progress = messages.filter((m) => m.type === "progress" && !m.final),
    frames = messages.filter((m) => m.type === "frame"),
    done = messages.find((m) => m.type === "done")?.result;
  assert.ok(done, JSON.stringify(messages.find((m) => m.type === "error")));
  assert.equal(frames[0].seconds, progress[5].seconds, "the first frame is the sample after the message");
  assert.equal(frames.length, progress.length - 5);
  assert.equal(done.frames.length, 178, "the playback is the saved file's");
  // A sweep draws nothing while it runs: its samples still feed its comparison, whatever the setting.
  messages.length = 0;
  reported = Infinity;
  await self.onmessage({ data: { type: "scenarios", scenarios: [{ name: "A", project: await plane() }], live: false } });
  const swept = messages.find((m) => m.type === "scenarios-done")?.results;
  assert.ok(swept?.[0].peakDepth > 0, "the sweep's deepest cell");
  // A change sent while the engine loads is kept.
  messages.length = 0;
  const running = self.onmessage({ data: { type: "run", project: await plane(), live: false } });
  self.onmessage({ data: { type: "live", on: true } });
  await running;
  assert.ok(messages.some((m) => m.type === "done"));
  assert.equal(messages.filter((m) => m.type === "frame").length, messages.filter((m) => m.type === "progress" && !m.final).length, "every sample drawn");
});

test("liveSlices: from each request's period on, the ids with the first, a load refused", () => {
  const nodes = [[1, 2], [3, 4], [5, 6]], // two nodes' values at three periods
    links = [[7], [8], [9]]; // one link's
  const reader = {
    startDatetime: new Date(Date.UTC(2026, 0, 1)),
    periodTimes: [300, 600, 900].map((s) => new Date(Date.UTC(2026, 0, 1) + s * 1000 + 1)), // stamped 1 ms late
    flowUnits: 0,
    pollutantIds: [],
    nodeIds: ["A", "B"],
    linkIds: ["C"],
    nodeResult: (p) => Float32Array.from(nodes[p]),
    linkResult: (p) => Float32Array.from(links[p]),
  };
  const r = liveSlices(reader, [
    { key: "node:DEPTH", kind: "node", variable: "DEPTH", from: 0 },
    { key: "link:FLOW", kind: "link", variable: "FLOW", from: 2 },
    { key: "link:DEPTH", kind: "link", variable: "DEPTH", from: 3 },
    { key: "node:LOAD:0", kind: "node", variable: "LOAD:0", from: 1 },
  ]);
  assert.deepEqual(r.seconds, [300, 600, 900]);
  assert.equal(r.flowUnits, "CFS");
  assert.deepEqual(
    r.slices.map((s) => [s.key, s.from, s.values && Array.from(s.values), s.ids, s.error]),
    [
      ["node:DEPTH", 0, [1, 2, 3, 4, 5, 6], ["A", "B"], undefined],
      ["link:FLOW", 2, [9], undefined, undefined],
      ["node:LOAD:0", 1, undefined, undefined, "A load is shown when the run ends."],
    ],
  );
});
