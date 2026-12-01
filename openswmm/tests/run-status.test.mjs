// Run status (interaction phase O1): what simulate() reports for the Run tab agrees with the report, as the desktop's
// Simulation Status row and its .rpt agree (the routing error is the report's value, not the exact ledger's; percent,
// not the engine's fraction; the average routing step); the RunStatus model's cells as the desktop formats them; and a
// job's rows from the run worker's own messages: success, Stop at, a sweep's rows, a failure, Kill, Pause and Stop job.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { simulate } from "../simulation.mjs";
import { RunStatus, jobRows, columns } from "../run-status.mjs";

const example = async (name) => ({ name, entry: name + ".inp", inputs: { [name + ".inp"]: await readFile(new URL("../examples/" + name + ".inp", import.meta.url)) }, anchor: null, split: false });
/** A report section's "Continuity Error (%)" value as it prints it. */
const continuity = (rpt, heading) => rpt.match(new RegExp(heading + "[\\s\\S]*?Continuity Error \\(%\\) \\.+\\s+(-?\\d+\\.\\d+)"))?.[1];
const cellsOf = (runs, id) => Object.fromEntries(runs.cells(runs.get(id)).map((c) => [c.key, c]));

/** Run `name` with simulate(), its progress reports filling a row; the row's cells, the reports and the report text. */
async function runRow(name) {
  const runs = new RunStatus();
  const rows = jobRows(runs, { version: "6.0.0-alpha.4", name: name + ".inp" });
  const progress = [];
  const result = await simulate(await create(), await example(name), (m) => {
    if (m.type !== "progress") return;
    progress.push(m);
    rows.message(m);
  });
  return { cells: cellsOf(runs, rows.row), row: runs.get(rows.row), progress, rpt: new TextDecoder().decode(result.files[result.report]) };
}

test("the network example's row shows the report's runoff and routing errors, average step and dates", async () => {
  const { cells, row, progress, rpt } = await runRow("network");
  assert.ok(progress.length > 10, "a report at every preview sample");
  for (const m of progress) for (const k of ["runoffError", "routingError", "averageStep", "startDate", "date", "endDate"]) assert.ok(k in m, k);
  assert.equal(progress[0].averageStep, 0, "no routing step before the first");
  assert.equal(progress.filter((m) => m.final).length, 1, "one final report, the last");
  assert.ok(progress.at(-1).final && !progress.at(-1).stopped);
  assert.equal(progress.at(-1).surfaceError, null, "no 2D surface");
  // As the desktop's status row and the .rpt agree (to the report's three decimals, in percent).
  assert.equal(cells.runoff.text, continuity(rpt, "Runoff Quantity Continuity") + " %");
  assert.equal(cells.routing.text, continuity(rpt, "Flow Routing Continuity") + " %");
  assert.notEqual(continuity(rpt, "Runoff Quantity Continuity"), "0.000", "the comparison is not vacuous");
  assert.equal(cells.step.text, rpt.match(/Average Time Step\s+:\s+([\d.]+) sec/)[1] + " s");
  const [, sd, st] = rpt.match(/Starting Date \.+ (\d\d\/\d\d\/\d{4}) (\d\d:\d\d:\d\d)/),
    [, ed, et] = rpt.match(/Ending Date \.+ (\d\d\/\d\d\/\d{4}) (\d\d:\d\d:\d\d)/);
  const iso = (d, t) => d.slice(6) + "-" + d.slice(0, 2) + "-" + d.slice(3, 5) + " " + t;
  assert.equal(cells.start.text, iso(sd, st));
  assert.equal(cells.end.text, iso(ed, et));
  assert.equal(cells.current.text, cells.end.text, "a finished run is at its end");
  assert.equal(cells.surface.text, "—");
  assert.deepEqual([cells.status.text, cells.progress.text, cells.version.text, cells.solver.text, cells.tiers.text], ["Success", "100.0 %", "6.0.0-alpha.4", "—", "—"]);
  assert.equal(row.status, "success");
});

test("the coupled example's row shows the report's routing and 2D errors and the 2D marcher", async () => {
  const { cells, progress, rpt } = await runRow("coupled");
  assert.equal(cells.routing.text, continuity(rpt, "Flow Routing Continuity") + " %");
  assert.notEqual(continuity(rpt, "Flow Routing Continuity"), "0.000");
  assert.equal(cells.surface.text, continuity(rpt, "2D Surface Routing Continuity") + " %");
  assert.equal(cells.step.text, rpt.match(/Average Time Step\s+:\s+([\d.]+) sec/)[1] + " s");
  const s = progress.at(-1).solver2d;
  assert.ok(s && s.steps > 0 && s.tierCells.length === s.ltsTiers, JSON.stringify(s));
  // No worker backend here: the marcher's own label; its closure from the report's solver line.
  const closure = rpt.match(/MOMENTUM_EQUATION (\w+)/)[1];
  assert.equal(cells.solver.text, "cpu · " + closure);
  assert.match(cells.solver.title, /^cpu \(explicit marcher\)\n\d+ marcher substeps$/);
  assert.match(cells.tiers.text, new RegExp("^" + s.ltsTiers + " tiers · t\\d \\d+ %$"));
  assert.match(cells.tiers.title, /^LTS tier occupancy \(rebuild-sampled cells\)\ntier 0: /);
});

test("the model's cells as the desktop formats them", () => {
  let now = 1000;
  const runs = new RunStatus(() => now);
  const id = runs.begin({ name: "a.inp", version: "", backend: "CPU · WASM SIMD · 4 threads" });
  let c = cellsOf(runs, id);
  assert.deepEqual(columns.map(([k]) => c[k].text), ["a.inp", "Running", "0.0 %", "—", "—", "—", "0.000 %", "0.000 %", "—", "0 s", "—", "—", "—", "—"]);
  const startDate = new Date(Date.UTC(2024, 0, 1)),
    endDate = new Date(Date.UTC(2024, 0, 1, 6));
  runs.progress(id, {
    seconds: 5400,
    total: 21600,
    runoffError: 0.0123456,
    routingError: -0.00002,
    surfaceError: 0.0004,
    averageStep: 75,
    startDate,
    date: new Date(Date.UTC(2024, 0, 1, 1, 30)),
    endDate,
    solver2d: { backend: "cpu (explicit marcher)", momentum: "LOCAL_INERTIAL", ltsTiers: 3, steps: 12, tierCells: [10, 30, 0] },
  });
  now = 4700;
  c = cellsOf(runs, id);
  assert.deepEqual(
    ["progress", "start", "current", "end", "runoff", "routing", "surface", "duration", "step", "solver", "tiers"].map((k) => c[k].text),
    ["25.0 %", "2024-01-01 00:00:00", "2024-01-01 01:30:00", "2024-01-01 06:00:00", "1.235 %", "-0.002 %", "0.040 %", "3 s", "1.25 min", "CPU · WASM SIMD · 4 threads · LOCAL_INERTIAL", "3 tiers · t1 75 %"],
  );
  assert.equal(c.tiers.title, "LTS tier occupancy (rebuild-sampled cells)\ntier 0: 25.0 %\ntier 1: 75.0 %\ntier 2: 0.0 %");
  runs.pause(id, true);
  assert.equal(cellsOf(runs, id).status.text, "Paused");
  runs.pause(id, false);
  runs.finish(id, "failed", "ERROR 200: one or more errors in the input file.");
  now = 9000;
  c = cellsOf(runs, id);
  assert.deepEqual([c.status.text, c.name.title, c.progress.text, c.current.text, c.duration.text], ["Failed", "ERROR 200: one or more errors in the input file.", "25.0 %", "2024-01-01 01:30:00", "3 s"]);
});

// ---- a job's rows from the run worker's own messages (a stand-in `self`, the portable engine) ----
let sink = () => {};
globalThis.self = {};
globalThis.postMessage = (m) => sink(m);
await import("../worker.mjs");
const worker = (data) => self.onmessage({ data });
const until = async (predicate, timeout = 60000) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for the worker");
    await new Promise((r) => setTimeout(r, 5));
  }
};
/** Follow a job: `data` posted to the worker, its messages into a jobRows tracker (until `detach`). */
function follow(runs, data) {
  const rows = jobRows(runs, {
    version: "6.0.0-alpha.4",
    name: data.type === "run" ? data.project.entry : null,
    names: (data.scenarios || []).map((s) => s.project.entry + " · " + s.name),
  });
  sink = (m) => rows.message(m);
  return { rows, done: worker(data), detach: () => (sink = () => {}) };
}
const statuses = (runs) => runs.rows.map((r) => r.status);
const network = await example("network");

test("a run's row ends Success; Stop at ends it Stopped where it got to", async () => {
  const runs = new RunStatus();
  await follow(runs, { type: "run", project: network }).done;
  await follow(runs, { type: "run", project: network, until: 1800 }).done;
  assert.deepEqual(statuses(runs), ["success", "stopped"]);
  const c = cellsOf(runs, runs.rows[1].id);
  assert.equal(c.status.text, "Stopped");
  assert.match(c.status.title, /^Reached Stop at \(00:3\d:\d\d elapsed\)/);
  assert.ok(runs.rows[1].progress > 0.08 && runs.rows[1].progress < 0.1, String(runs.rows[1].progress));
  assert.notEqual(c.current.text, c.end.text, "Sim Current stays where the run stopped");
  assert.equal(runs.rows[1].backend, "CPU · WASM", "the solver the worker loaded");
});

test("Run all scenarios gives a row per scenario, each Success, or each Stopped at Stop at", async () => {
  const runs = new RunStatus();
  const scenarios = [
    { name: "Scenario 1", project: network },
    { name: "Scenario 2", project: network },
  ];
  await follow(runs, { type: "scenarios", scenarios }).done;
  assert.deepEqual(
    runs.rows.map((r) => r.name),
    ["network.inp · Scenario 1", "network.inp · Scenario 2"],
  );
  assert.deepEqual(statuses(runs), ["success", "success"]);
  await follow(runs, { type: "scenarios", scenarios, until: 1800 }).done;
  assert.deepEqual(statuses(runs), ["success", "success", "stopped", "stopped"], "Stop at ends each scenario; the sweep goes on");
});

test("a run that fails ends Failed with the engine's message", async () => {
  const runs = new RunStatus();
  await follow(runs, { type: "run", project: { name: "bad", entry: "bad.inp", inputs: { "bad.inp": new TextEncoder().encode("[OPTIONS]\nFLOW_UNITS NOPE\n") }, anchor: null, split: false } }).done;
  assert.deepEqual(statuses(runs), ["failed"]);
  assert.ok(runs.rows[0].message.length > 0);
  assert.equal(cellsOf(runs, runs.rows[0].id).name.title, runs.rows[0].message);
});

test("Kill cancels the running row; Pause shows Paused and Stop job ends it Canceled", async () => {
  const runs = new RunStatus();
  const killed = follow(runs, { type: "run", project: network });
  await until(() => runs.rows[0].progress > 0);
  killed.rows.kill(); // the app ends the worker; its later messages reach no row
  killed.detach();
  await killed.done;
  assert.deepEqual(statuses(runs), ["canceled"]);
  assert.match(runs.rows[0].message, /^Killed/);
  // Last: the stand-in worker keeps its stop.
  const job = follow(runs, { type: "run", project: network });
  await until(() => runs.rows[1].progress > 0);
  await worker({ type: "pause" });
  assert.equal(runs.rows[1].status, "paused");
  await worker({ type: "stop" });
  await job.done;
  assert.deepEqual(statuses(runs), ["canceled", "canceled"]);
  assert.equal(runs.rows[1].message, "", "a stopped run is canceled, not killed");
  assert.ok(runs.rows[1].progress < 1, "Progress stays where it stopped");
});
