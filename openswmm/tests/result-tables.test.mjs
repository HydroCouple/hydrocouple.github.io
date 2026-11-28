// Tables, statistics and scatter of a run's results (interaction phase V5): the desktop's two table
// layouts and their CSV/TSV, the dashboard's columns per network kind (V5d: maxima, sample sums, time
// integrals with each report value held over the interval ending at it, the desktop's rounding), its
// query, a frequency histogram, the 1-v-1 least-squares line and pairing two series at their shared
// report times.
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeLabel, tableByObject, tableByVariable, delimited, sampleIntervals, objectStats, flowVolume, loadUnits, networkStatColumns, networkStatRows, statQuery, histogram, fitLine, pairByTime } from "../result-tables.mjs";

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

test("statistics: maximum, sample sum, time integral; a query; a histogram", () => {
  // Report times after the start, as a binary output stamps them (every 600 s from 600 s).
  const after = [600, 1200, 1800];
  assert.deepEqual(sampleIntervals(after, 600), [600, 600, 600]);
  assert.deepEqual(sampleIntervals([900, 1200, 1500], 300), [300, 300, 300], "a late first report covers one step, not the lead-in");
  assert.deepEqual(sampleIntervals([0, 600], 600), [0, 600], "a report at the start covers no time");
  const [a, b] = objectStats(after, values, 2, 600);
  // A = 0, 2, 4 held over the 600 s ending at each: 0 + 1200 + 2400; the samples add to 6.
  assert.deepEqual(a, { max: 4, sum: 6, integral: 3600 });
  assert.deepEqual(b, { max: 1, sum: 3, integral: 1800 });
  // A missing value is left out of the max and the sum, and makes the integral unknown.
  const [m] = objectStats(after, Float32Array.from([1, NaN, 3]), 1, 600);
  assert.deepEqual([m.max, m.sum], [3, 4]);
  assert.ok(Number.isNaN(m.integral));
  const [none] = objectStats(after, Float32Array.from([NaN, NaN, NaN]), 1, 600);
  assert.ok(Number.isNaN(none.max) && Number.isNaN(none.sum));
  // The query: any table's columns, by name, by label, or the start of a label.
  const cols = [
    ["maxDepth", "Max depth"],
    ["timeMaxDepth", "Time of max depth"],
  ];
  const row = { maxDepth: 0.4, timeMaxDepth: 1.5 };
  assert.equal(statQuery("max depth > 0.3 and time of max depth < 2", cols)(row), true);
  assert.equal(statQuery("maxdepth > 0.5", cols)(row), false);
  assert.equal(statQuery("time >= 1.5", cols)(row), true);
  assert.equal(statQuery("", cols)(row), true, "no query keeps every row");
  assert.throws(() => statQuery("max >> 1", cols), /Not a query clause: max >> 1/);
  assert.throws(() => statQuery("peak > 1", cols), /No statistic peak \(max depth, time of max depth\)/);
  assert.deepEqual(histogram([0, 1, 2, 3, 4, NaN], 4), { lo: 0, hi: 4, counts: [1, 1, 1, 2] });
});

test("the desktop dashboard's columns per network kind, its units and rounding", () => {
  const label = (cols) => cols.map((c) => c.label + (c.units ? " (" + c.units + ")" : ""));
  assert.deepEqual(label(networkStatColumns("node", "CFS", ["TSS", "__WATER_AGE__"], ["mg/L", "mg/L"])), ["Max depth (ft)", "Max head (ft)", "Max overflow (CFS)", "Volume (sample sum) (ft³)", "Max TSS (mg/L)", "TSS load (integrated from report-step samples) (lb)", "Max Water age (hours) (h)"]);
  assert.deepEqual(label(networkStatColumns("link", "LPS")), ["Max flow (LPS)", "Max depth (m)", "Max velocity (m/s)", "Max capacity"]);
  assert.deepEqual(label(networkStatColumns("subcatchment", "MGD")), ["Peak runoff (MGD)", "Runoff (sample sum) (MGD)", "Infiltration (sample sum) (in/hr)", "Evaporation (sample sum) (in/day)", "Runoff volume (Mgal)", "Infiltration depth (in)", "Evaporation depth (in)"]);
  assert.deepEqual([flowVolume("GPM"), flowVolume("MLD"), flowVolume("CMS")], [["gal", 1 / 60], ["ML", 1 / 86400], ["m³", 1]]);
  // Rows: rounded as the desktop shows them (3 decimals, 1 for a node's volume, 6 digits for pollutants).
  const seconds = [3600, 7200],
    sub = networkStatColumns("subcatchment", "CMS"),
    slices = { RUNOFF: Float32Array.from([0.5, 1.5]), INFIL: Float32Array.from([10, 20]), EVAP: Float32Array.from([24, 24]) };
  const [r] = networkStatRows(["S1"], sub, slices, seconds, 3600);
  assert.deepEqual(r, { id: "S1", peakRunoff: 1.5, runoffSum: 2, infilSum: 30, evapSum: 48, runoffVolume: 7200, infilDepth: 30, evapDepth: 2 });
  const node = networkStatColumns("node", "CFS", ["TSS"], ["mg/L"]),
    [n] = networkStatRows(["J1"], node, { DEPTH: Float32Array.from([1.23456, 2.34567]), HEAD: Float32Array.from([NaN, NaN]), VOLUME: Float32Array.from([10.04, 10.04]), "POLLUT:0": Float32Array.from([12.3456789, 1]) }, seconds, 3600);
  assert.equal(n.maxDepth, 2.346);
  assert.ok(Number.isNaN(n.maxHead), "no samples: missing, never zero");
  assert.ok(Number.isNaN(n.maxOverflow), "a variable not read is missing");
  assert.equal(n.volumeSum, 20.1);
  assert.equal(n.pollutant0, 12.3457);
  assert.ok(Number.isNaN(n.load0), "a load without its flow is missing");
});

test("pollutant loads on nodes and links: units and the time integral of flow × concentration (V5e)", () => {
  // The desktop's hand values: 1 CMS × 1 mg/L for a day = 86 400 m³ × 1 g/m³ = 86.4 kg; µg/L a thousandth.
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), a + " vs " + b);
  close(loadUnits("CMS", "mg/L").factor * 86400, 86.4);
  close(loadUnits("CMS", "ug/L").factor * 86400, 0.0864);
  assert.equal(loadUnits("CMS", "mg/L").units, "kg");
  // 1 cfs × 1 mg/L for a day, in lb (exact: 1 ft³ = 28.316846592 L, 1 lb = 453592.37 mg).
  assert.equal(loadUnits("CFS", "mg/L").units, "lb");
  close(loadUnits("CFS", "mg/L").factor * 86400, (28.316846592 * 86400) / 453592.37);
  close(loadUnits("MGD", "mg/L").factor, (1e6 * 3.785411784) / 86400 / 453592.37);
  // Counts stay counts: 1 L/s × 1 count/L for one second.
  assert.deepEqual(loadUnits("LPS", "count/L"), { units: "count", factor: 1 });
  assert.equal(loadUnits("CMS", "h"), null, "water age has no load");
  assert.equal(loadUnits("CMS", "degC"), null, "nor temperature");
  assert.equal(loadUnits("XYZ", "mg/L"), null);
  // Columns: each pollutant's maximum, then its load, on nodes and links only.
  const label = (cols) => cols.map((c) => c.label + (c.units ? " (" + c.units + ")" : ""));
  const link = networkStatColumns("link", "CMS", ["Cu", "__TEMPERATURE__"], ["mg/L", "degC"]);
  assert.deepEqual(label(link).slice(4), ["Max Cu (mg/L)", "Cu net load (integrated from report-step samples) (kg)", "Max Temperature (°C) (°C)"]);
  assert.match(link[5].tip, /net of reversing flow/);
  assert.deepEqual(label(networkStatColumns("subcatchment", "CMS", ["Cu"], ["mg/L"])).slice(7), ["Max Cu (mg/L)"], "subcatchments carry no load");
  // A link whose flow reverses nets out; a node's load integrates its total inflow × concentration.
  const seconds = [3600, 7200],
    [l] = networkStatRows(["C1"], link, { FLOW: Float32Array.from([1, -1]), "POLLUT:0": Float32Array.from([2, 2]) }, seconds, 3600);
  assert.equal(l.load0, 0);
  const node = networkStatColumns("node", "CMS", ["Cu"], ["mg/L"]);
  const [a, b] = networkStatRows(["J1", "J2"], node, { TOTAL_INFLOW: Float32Array.from([1, 0.5, 1, 0.5]), "POLLUT:0": Float32Array.from([2, 3, 4, NaN]) }, seconds, 3600);
  assert.equal(a.load0, 21.6, "(1 × 2 + 1 × 4) m³/s · mg/L × 3600 s = 21 600 g = 21.6 kg");
  assert.ok(Number.isNaN(b.load0), "a missing sample makes the load unknown, never a partial total");
  assert.equal(a.pollutant0, 4, "the concentration's maximum is unchanged");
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
