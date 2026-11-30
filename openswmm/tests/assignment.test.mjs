// Use in model (interaction phase A3), as the desktop's prepareAssignment and applyPreparedTimeSeries:
// unit conversions, the explicit interpretations a copy needs (units, clock, daily hold, quality,
// cadence, datum, rainfall), and the model side on EPA Example 1 (CFS) — a new [TIMESERIES] bound as a
// node FLOW inflow, an outfall stage or a rain gage, written and reopened, refusals, undo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { Target, conversion, qualified, targetUnit, prepareAssignment } from "../assignment.mjs";

const decoder = new TextDecoder();
const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
const day0 = Date.UTC(2024, 5, 1);
const dailySeries = { id: "d", siteId: "USGS-01646500", parameter: "00060", statistic: "00003", sourceSeriesId: "x", unit: "ft^3/s", timeBasis: "calendar-date" };
const dailyRows = () => Array.from({ length: 10 }, (_, k) => ({ t: day0 + k * 86400000, value: 1000 + 10 * k, approval: "Approved", qualifier: "" }));
const instantSeries = { ...dailySeries, id: "i", statistic: "00011", timeBasis: "instant" };
const instantRows = () => Array.from({ length: 8 }, (_, k) => ({ t: day0 + k * 900000, value: 500 + k, approval: "Approved", qualifier: "" }));
const ok = { name: "OBS_1", target: Target.SeriesOnly, object: "", unit: "ft3/s", unitsConfirmed: true, dailyHold: true };

test("unit conversions and quality, as the desktop's table", () => {
  assert.ok(close(conversion("ft^3/s", "m3/s").scale, 0.028316846592));
  assert.ok(close(conversion("ft³/s", "CFS").scale, 1));
  const f = conversion("degF", "degC");
  assert.ok(close(212 * f.scale + f.offset, 100) && close(32 * f.scale + f.offset, 0));
  assert.ok(close(conversion("ft", "mm").scale, 304.8));
  assert.equal(conversion("ft^3/s", "ft"), null, "flow is not a length");
  assert.equal(conversion("furlongs", "m"), null);
  assert.deepEqual(conversion("widgets", "Widgets"), { scale: 1, offset: 0 }, "the same spelling passes through");
  assert.deepEqual([qualified({ approval: "Approved", qualifier: "" }), qualified({ approval: "Provisional", qualifier: "" }), qualified({ approval: "A", qualifier: '["ICE"]' }), qualified({ approval: "", qualifier: "null" })], [false, true, true, false]);
  assert.deepEqual([targetUnit(Target.NodeFlow, { flowUnits: "CFS" }), targetUnit(Target.OutfallStage, { si: true }), targetUnit(Target.RainGage, { si: false, rainFormat: 0 }), targetUnit(Target.RainGage, { si: true, rainFormat: 2 })], ["ft3/s", "m", "in/hr", "mm"]);
});

test("a daily statistic: held across each day, contiguous, complete, the units confirmed", () => {
  const p = prepareAssignment(dailySeries, dailyRows(), ok);
  assert.equal(p.error, undefined);
  assert.equal(p.times.length, 20, "day start and 23:59:59");
  assert.deepEqual([p.times[0], p.times[1], p.times[2]], [day0 / 1000, day0 / 1000 + 86399, day0 / 1000 + 86400]);
  assert.deepEqual([p.values[0], p.values[1], p.values[19]], [1000, 1000, 1090]);
  assert.equal(p.provenance.dailyInterpretation, "calendar-day hold with one-second boundary transition");
  const flow = prepareAssignment(dailySeries, dailyRows(), { ...ok, target: Target.NodeFlow, object: "J1", unit: "m3/s" });
  assert.ok(close(flow.values[0], 1000 * 0.028316846592));
  assert.equal(prepareAssignment(dailySeries, dailyRows(), { ...ok, from: day0 + 2 * 86400000, to: day0 + 4 * 86400000 }).times.length, 6, "the period, inclusive");
  const refused = (rows, o, re) => assert.match(prepareAssignment(dailySeries, rows, { ...ok, ...o }).error, re);
  refused(dailyRows(), { name: " " }, /Enter a new model time-series name/);
  refused(dailyRows(), { name: "A B" }, /no spaces/);
  refused(dailyRows(), { unitsConfirmed: false }, /Confirm the intended model units/);
  refused(dailyRows(), { unit: "ft" }, /unknown or incompatible/);
  refused(dailyRows(), { dailyHold: false }, /how each daily statistic/);
  refused(dailyRows(), { target: Target.NodeFlow, object: "" }, /receiving model object/);
  refused(dailyRows(), { target: Target.RainGage, object: "G", unit: "in", rainFormat: 1, rainIntervalSeconds: 900 }, /unknown or incompatible|Daily-statistic holding/);
  const missing = dailyRows();
  missing[3].value = null;
  refused(missing, {}, /Missing observations remain/);
  refused(dailyRows().filter((_, k) => k !== 4), {}, /daily record has a gap/);
  const provisional = dailyRows();
  provisional[2].approval = "Provisional";
  refused(provisional, {}, /require explicit acceptance/);
  assert.equal(prepareAssignment(dailySeries, provisional, { ...ok, allowQualified: true }).times.length, 20);
  refused(dailyRows(), { from: day0 + 20 * 86400000 }, /no observations/);
});

test("instants: the model clock, the cadence, the stage datum and rainfall", () => {
  const base = { ...ok, unit: "ft3/s", clockConfirmed: true };
  assert.match(prepareAssignment(instantSeries, instantRows(), { ...base, clockConfirmed: false }).error, /model clock/);
  const shifted = prepareAssignment(instantSeries, instantRows(), { ...base, utcOffsetSeconds: -5 * 3600 });
  assert.deepEqual([shifted.times.length, shifted.times[0], shifted.times[1] - shifted.times[0]], [8, day0 / 1000 - 5 * 3600, 900]);
  assert.equal(shifted.provenance.clockOffsetSeconds, -18000);
  const irregular = instantRows().filter((_, k) => k !== 3);
  assert.match(prepareAssignment(instantSeries, irregular, base).error, /irregular or contain a gap/);
  assert.equal(prepareAssignment(instantSeries, irregular, { ...base, allowIrregular: true }).times.length, 7);
  assert.match(prepareAssignment(instantSeries, irregular, { ...base, allowIrregular: true, expectedIntervalSeconds: 900 }).error, /gap longer than the declared interval/);
  // Outfall stage: length units, a reviewed datum added after conversion.
  const stage = { ...instantSeries, unit: "ft" };
  assert.match(prepareAssignment(stage, instantRows(), { ...base, target: Target.OutfallStage, object: "O1", unit: "ft" }).error, /absolute-stage offset/);
  const st = prepareAssignment(stage, instantRows(), { ...base, target: Target.OutfallStage, object: "O1", unit: "m", datumConfirmed: true, datumOffset: 10 });
  assert.ok(close(st.values[0], 500 * 0.3048 + 10));
  // Rainfall: a format, an interval and matching units; never negative.
  const rain = { ...instantSeries, unit: "in" },
    r = { ...base, target: Target.RainGage, object: "RainGage", unit: "in", rainFormat: 1, rainIntervalSeconds: 900 };
  assert.equal(prepareAssignment(rain, instantRows(), r).times.length, 8);
  assert.match(prepareAssignment(rain, instantRows(), { ...r, rainFormat: 0 }).error, /compatible rainfall units/, "intensity wants a rate");
  assert.match(prepareAssignment(rain, instantRows(), { ...r, rainIntervalSeconds: 0 }).error, /positive interval/);
  const negative = instantRows();
  negative[1].value = -1;
  assert.match(prepareAssignment(rain, negative, r).error, /cannot contain negative/);
});

test("Example 1: a new series bound as a node inflow, an outfall stage or a rain gage; refusals; written, reopened, undo", async () => {
  const deck = await readFile(new URL("fixtures/example1.inp", import.meta.url));
  const s = new ModelSession(await create());
  s.open({ name: "example1.inp", entry: "example1.inp", inputs: { "example1.inp": new Uint8Array(deck) }, anchor: null, split: false });
  const t = s.observationTargets();
  assert.deepEqual([t.flowUnits, t.si, t.outfalls, t.gages], ["CFS", false, ["O1"], ["RainGage"]]);
  assert.ok(t.series.includes("2-yr") && t.nodes.includes("J1"));
  const daily = prepareAssignment(dailySeries, dailyRows(), { ...ok, target: Target.NodeFlow, object: "J1", unit: targetUnit(Target.NodeFlow, t) });
  const use = (name, target, object, p = daily, extra = {}) => s.useObservations({ name, target, object, times: p.times, values: p.values, ...extra });
  const before = decoder.decode(s.writeAll()["example1.inp"]);
  const a = use("OBS_FLOW", "flow", "J1");
  assert.throws(() => use("OBS_FLOW", "series", ""), /already exists/);
  assert.throws(() => use("OBS_FLOW2", "flow", "J1"), /already has a FLOW inflow/);
  assert.throws(() => use("OBS_X", "stage", "J1"), /No outfall J1/);
  assert.throws(() => use("OBS_X", "rain", "G9"), /No rain gage G9/);
  assert.ok(!s.observationTargets().series.includes("OBS_FLOW2"), "a refusal creates nothing");
  const inst = prepareAssignment({ ...instantSeries, unit: "ft" }, instantRows(), { ...ok, clockConfirmed: true, target: Target.OutfallStage, object: "O1", unit: "ft", datumConfirmed: true, datumOffset: 4950 });
  use("OBS_STAGE", "stage", "O1", inst);
  const rain = prepareAssignment({ ...instantSeries, unit: "in" }, instantRows(), { ...ok, clockConfirmed: true, target: Target.RainGage, object: "RainGage", unit: "in", rainFormat: 1, rainIntervalSeconds: 900 });
  use("OBS_RAIN", "rain", "RainGage", rain, { rainFormat: 1, rainIntervalSeconds: 900 });
  const out = decoder.decode(s.writeAll()["example1.inp"]);
  const lines = (section) => {
    const rows = [];
    let on = false;
    for (const line of out.split(/\r?\n/)) {
      const u = line.trim();
      if (u.startsWith("[")) on = u.toUpperCase() === section;
      else if (on && u && !u.startsWith(";;")) rows.push(u.split(/\s+/));
    }
    return rows;
  };
  assert.deepEqual(lines("[INFLOWS]").find((r) => r[0] === "J1").slice(0, 3), ["J1", "FLOW", "OBS_FLOW"]);
  assert.deepEqual(lines("[OUTFALLS]").find((r) => r[0] === "O1").slice(2, 4), ["TIMESERIES", "OBS_STAGE"]);
  const gage = lines("[RAINGAGES]").find((r) => r[0] === "RainGage");
  assert.deepEqual([gage[1], gage[2], gage.at(-2), gage.at(-1)], ["VOLUME", "0:15", "TIMESERIES", "OBS_RAIN"]);
  const flowRows = lines("[TIMESERIES]").filter((r) => r[0] === "OBS_FLOW");
  assert.equal(flowRows.length, 20);
  assert.deepEqual(flowRows.slice(0, 2).map((r) => r.slice(1)), [
    ["06/01/2024", "00:00:00", "1000"],
    ["06/01/2024", "23:59:59", "1000"],
  ]);
  // Reopened: the deck the engine wrote opens and keeps all three.
  const t2 = new ModelSession(await create());
  t2.open({ name: "example1.inp", entry: "example1.inp", inputs: { "example1.inp": new TextEncoder().encode(out) }, anchor: null, split: false });
  assert.ok(["OBS_FLOW", "OBS_STAGE", "OBS_RAIN"].every((n) => t2.observationTargets().series.includes(n)));
  // Undo (the editor's: the deck before the first copy).
  s.restore(a.before.token);
  assert.equal(decoder.decode(s.writeAll()["example1.inp"]), before);
});
