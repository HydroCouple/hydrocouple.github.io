// Tables, statistics and scatter of a run's results (interaction phase V5): the desktop's two table
// layouts and their CSV/TSV, per-object statistics (time-weighted mean and time integral with each
// report value held over the interval ending at it, as the desktop), the dashboard's query, a frequency
// histogram, the 1-v-1 least-squares line and pairing two series at their shared report times.
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeLabel, tableByObject, tableByVariable, delimited, sampleIntervals, objectStats, statQuery, histogram, fitLine, pairByTime } from "../result-tables.mjs";

const start = "2026-01-01T00:00:00.000Z",
  seconds = [0, 600, 1200];
// Two objects, three periods: A = 0, 2, 4; B = 1, 1, 1.
const values = Float32Array.from([0, 1, 2, 1, 4, 1]);

test("tables: by object (a row per object, a column per time) and by variable; CSV and TSV", () => {
  assert.equal(timeLabel(start, 3661), "2026-01-01 01:01:01");
  const t = tableByObject({ start, seconds, ids: ["A", "B,1"], values }, "Node");
  assert.deepEqual(t.head, ["Node", "2026-01-01 00:00:00", "2026-01-01 00:10:00", "2026-01-01 00:20:00"]);
  assert.deepEqual(t.rows, [["A", 0, 2, 4], ["B,1", 1, 1, 1]]);
  assert.equal(delimited(t), 'Node,2026-01-01 00:00:00,2026-01-01 00:10:00,2026-01-01 00:20:00\nA,0,2,4\n"B,1",1,1,1\n');
  assert.equal(delimited(t, "\t").split("\n")[2], "B,1\t1\t1\t1");
  const v = tableByVariable({ start, seconds }, [["Depth (ft)", [0, 2, 4]], ["Head (ft)", [10, NaN, 14]]]);
  assert.deepEqual(v.rows[1], ["2026-01-01 00:10:00", 2, NaN]);
  assert.equal(delimited(v).split("\n")[2], "2026-01-01 00:10:00,2,");
});

test("statistics: max, min, time-weighted mean, final, time integral; a query; a histogram", () => {
  // Report times after the start, as a binary output stamps them (every 600 s from 600 s).
  const after = [600, 1200, 1800];
  assert.deepEqual(sampleIntervals(after, 600), [600, 600, 600]);
  assert.deepEqual(sampleIntervals([900, 1200, 1500], 300), [300, 300, 300], "a late first report covers one step, not the lead-in");
  assert.deepEqual(sampleIntervals([0, 600], 600), [0, 600], "a report at the start covers no time");
  const [a, b] = objectStats(after, values, 2, 600);
  // A = 0, 2, 4 held over the 600 s ending at each: 0 + 1200 + 2400; mean over 1800 s.
  assert.deepEqual(a, { max: 4, min: 0, mean: 2, final: 4, integral: 3600 });
  assert.deepEqual(b, { max: 1, min: 1, mean: 1, final: 1, integral: 1800 });
  // A missing value is left out of the max, min and mean, and makes the integral unknown.
  const [m] = objectStats(after, Float32Array.from([1, NaN, 3]), 1, 600);
  assert.deepEqual([m.max, m.min, m.mean, m.final], [3, 1, 2, 3]);
  assert.ok(Number.isNaN(m.integral));
  const q = statQuery("max > 1 and Mean (time-weighted) >= 2");
  assert.deepEqual([q(a), q(b)], [true, false]);
  assert.equal(statQuery("")(b), true, "no query keeps every row");
  assert.throws(() => statQuery("max >> 1"), /Not a query clause: max >> 1/);
  assert.throws(() => statQuery("peak > 1"), /No statistic peak \(max, min, mean \(time-weighted\), final, time integral\)/);
  // Any table's columns: by name, by label, or the start of a label.
  const cols = [["maxDepth", "Max depth"], ["timeMaxDepth", "Time of max depth"]];
  const row = { maxDepth: 0.4, timeMaxDepth: 1.5 };
  assert.equal(statQuery("max depth > 0.3 and time of max depth < 2", cols)(row), true);
  assert.equal(statQuery("maxdepth > 0.5", cols)(row), false);
  assert.equal(statQuery("time >= 1.5", cols)(row), true);
  assert.deepEqual(histogram([0, 1, 2, 3, 4, NaN], 4), { lo: 0, hi: 4, counts: [1, 1, 1, 2] });
});

test("scatter: the least-squares line, R² and slope", () => {
  const f = fitLine([0, 1, 2, 3], [1, 3, 5, 7]);
  assert.deepEqual([f.a, f.b, f.r2, f.n], [1, 2, 1, 4]);
  const g = fitLine([0, 1, 2, NaN], [0, 1, 0, 5]);
  assert.deepEqual([g.b, g.n], [0, 3]);
  assert.equal(fitLine([1], [1]), null);
});

test("pairing: two series at the report times they share, matched to the whole second", () => {
  const net = { start: "2024-01-01T00:00:00.000Z", seconds: [300, 600, 900], values: [1, 2, 3] };
  // The 2D results file counts seconds from 1899-12-30; it reports every 600 s here.
  const origin = Date.parse("1899-12-30T00:00:00.000Z") / 1000,
    at = (iso) => Date.parse(iso) / 1000 - origin;
  const cell = { start: "1899-12-30T00:00:00.000Z", seconds: [at("2024-01-01T00:10:00Z"), at("2024-01-01T00:20:00Z")], values: [20, 40] };
  assert.deepEqual(pairByTime(net, cell), { xs: [2], ys: [20], start: net.start, seconds: [600] });
  assert.deepEqual(pairByTime(cell, net).xs, [20]);
});
