/**
 * Tables, statistics and scatter of a run's results (interaction phase V5), as the desktop's Tabular
 * Results (by object: one variable, a row per object and a column per report time; by variable: one
 * object, a row per report time and a column per variable), Statistics Dashboard (its columns per
 * kind, V5d; the report's summary tables, V5f; a query; a frequency histogram) and the comparison
 * plot's 1-v-1 scatter (least-squares line, R², slope). Pure functions over what the reader worker returns (series.mjs readSlices /
 * readSeries); dates are SWMM's UTC wall clock.
 */
import { unitLabel } from "./plots.mjs";

const pad = (n) => String(n).padStart(2, "0");
/** A report time as the desktop writes it: yyyy-MM-dd HH:mm:ss (UTC wall clock). */
export function timeLabel(startIso, seconds) {
  const d = new Date(Date.parse(startIso) + seconds * 1000);
  return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds());
}

/**
 * By object: one variable, a row per object and a column per report time. `slice` is one of
 * readSlices' results for that kind; `ids` the kind's objects; `seconds` the report times.
 */
export function tableByObject({ start, seconds, ids, values }, title = "Object") {
  const n = ids.length;
  return {
    head: [title, ...seconds.map((s) => timeLabel(start, s))],
    rows: ids.map((id, k) => [id, ...seconds.map((_, p) => values[p * n + k])]),
  };
}

/** By variable: one object, a row per report time and a column per variable (`columns`: [label, values]). */
export function tableByVariable({ start, seconds }, columns) {
  return {
    head: ["Time", ...columns.map(([label]) => label)],
    rows: seconds.map((s, p) => [timeLabel(start, s), ...columns.map(([, v]) => v[p])]),
  };
}

/** A table as CSV (sep ",") or TSV (sep "\t"): numbers as the shortest exact text, text quoted when needed. */
export function delimited({ head, rows }, sep = ",") {
  const cell = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    const t = String(v ?? "");
    return t.includes(sep) || t.includes('"') || t.includes("\n") ? '"' + t.replaceAll('"', '""') + '"' : t;
  };
  return [head, ...rows].map((r) => r.map(cell).join(sep)).join("\n") + "\n";
}

/**
 * The seconds each report value stands for, as the desktop and the engine's report-sampled statistics
 * count them: the interval ending at it (a backward rectangle); the first, the time since the start
 * capped at one report step (`step`; the first interval between reports when it is not given).
 */
export function sampleIntervals(seconds, step) {
  const n = seconds.length,
    dt = new Array(n).fill(0);
  for (let p = 1; p < n; p++) dt[p] = Math.max(0, seconds[p] - seconds[p - 1]);
  if (n) {
    const s = step > 0 ? step : n > 1 ? dt[1] : 0;
    dt[0] = s > 0 ? Math.min(Math.max(0, seconds[0]), s) : Math.max(0, seconds[0]);
  }
  return dt;
}
/**
 * Per object, as the desktop's dashboard counts them: the maximum, the sum of the stored report samples
 * (not a time integral) and the time integral (each report value held over the interval ending at it,
 * seconds). `values`: periods × objects, as readSlices returns them; `step`: the report step. A missing
 * value is left out of the max and the sum (NaN when none is left) and makes the integral unknown
 * (NaN), never a partial total.
 */
export function objectStats(seconds, values, count, step) {
  const periods = seconds.length,
    dt = sampleIntervals(seconds, step),
    out = [];
  for (let k = 0; k < count; k++) {
    let max = -Infinity,
      sum = 0,
      finite = 0,
      integral = 0;
    for (let p = 0; p < periods; p++) {
      const v = values[p * count + k];
      if (!Number.isFinite(v)) {
        integral = NaN;
        continue;
      }
      if (v > max) max = v;
      sum += v;
      finite++;
      integral += v * dt[p];
    }
    out.push({ max: finite ? max : NaN, sum: finite ? sum : NaN, integral: periods ? integral : NaN });
  }
  return out;
}

/** A flow unit's volume and the factor from its time integral (flow × seconds) to it, as the desktop's. */
export function flowVolume(flowUnits) {
  return (
    {
      CFS: ["ft³", 1],
      GPM: ["gal", 1 / 60],
      MGD: ["Mgal", 1 / 86400],
      CMS: ["m³", 1],
      LPS: ["L", 1],
      MLD: ["ML", 1 / 86400],
    }[flowUnits] || ["", NaN]
  );
}
/** Liters per second in one unit of each flow-units name (exact: 1 ft³ = 28.316846592 L, 1 gal = 3.785411784 L). */
const litresPerSecond = { CFS: 28.316846592, GPM: 3.785411784 / 60, MGD: (1e6 * 3.785411784) / 86400, CMS: 1000, LPS: 1, MLD: 1e6 / 86400 };
/**
 * A pollutant load's units and its mass per (flow unit × concentration unit × second), as the desktop's
 * pollutantload::loadUnits: kg for SI flow units, lb for US ones (1 lb = 453592.37 mg), counts for
 * count/L; null when the flow or the concentration units have no load (water age, temperature).
 */
export function loadUnits(flowUnits, concentrationUnits) {
  const lps = litresPerSecond[flowUnits],
    mg = { "mg/L": 1, "ug/L": 1e-3 }[concentrationUnits];
  if (!lps) return null;
  if (concentrationUnits === "count/L") return { units: "count", factor: lps };
  if (!mg) return null;
  return /^(CMS|LPS|MLD)$/.test(flowUnits) ? { units: "kg", factor: lps * mg * 1e-6 } : { units: "lb", factor: (lps * mg) / 453592.37 };
}
/**
 * A pollutant's load series (V5h, the desktop's pollutantload rate / cumulative): `flow` and `conc` the
 * same object's samples at the report times `seconds` (report step `step`), `factor` its loadUnits
 * factor. The rate is flow × concentration in mass per day; the cumulative load integrates flow ×
 * concentration from the start, each sample held over the report interval ending at it — missing from
 * the first missing sample on, never a partial total.
 */
export function loadSeries(flow, conc, seconds, step, factor, cumulative = false) {
  if (!cumulative) return Array.from(flow, (q, i) => (Number.isFinite(q) && Number.isFinite(conc[i]) ? q * conc[i] * factor * 86400 : NaN));
  const dt = sampleIntervals(seconds, step);
  let total = 0;
  return Array.from(flow, (q, i) => (total = Number.isFinite(q) && Number.isFinite(conc[i]) && Number.isFinite(total) ? total + q * conc[i] * factor * dt[i] : NaN));
}
/** The reserved species as the desktop names them (speciesattributes.cpp): the binary output calls them __TEMPERATURE__ (degC) and __WATER_AGE__ (h). */
const reservedSpecies = { __WATER_AGE__: ["Water age", "h"], __TEMPERATURE__: ["Temperature", "°C"] };
/** A species' (pollutant's) label: temperature and water age by name (H4), the others as named. */
export const speciesLabel = (name) => reservedSpecies[name]?.[0] ?? name;
/** A species' units as shown: °C and h for the reserved ones, the others as the reader gives them. */
export const speciesUnits = (name, units) => reservedSpecies[name]?.[1] ?? units ?? "";
/** A load variable's label and units (`LOAD:k` the rate, `CUMLOAD:k` the cumulative), as the desktop's descriptors. */
export function loadVariable(variable, kind, flowUnits, pollutants, pollutantUnits) {
  const m = /^(LOAD|CUMLOAD):(\d+)$/.exec(variable),
    k = m && Number(m[2]),
    load = m && (kind === "node" || kind === "link") && loadUnits(flowUnits, pollutantUnits[k]);
  if (!load || pollutants[k] === undefined) return null;
  const net = kind === "link" ? " net" : "";
  return m[1] === "LOAD"
    ? { label: pollutants[k] + net + " load (flow × concentration at report steps)", units: load.units + "/d", k, factor: load.factor, cumulative: false }
    : { label: pollutants[k] + net + " cumulative load (integrated from report-step samples)", units: load.units, k, factor: load.factor, cumulative: true };
}
/**
 * The desktop dashboard's columns for a network kind (statisticsdashboarddialog.cpp), in its order,
 * then per pollutant its maximum and, on nodes and links, its load (V5e): `{key, label, units,
 * variable, by?, stat: "max" | "sum" | "integral", scale?, decimals | digits, tip?}`; `by` is the
 * flow variable a load multiplies the concentration by. Flow columns are in the run's flow units; the
 * rounding is the desktop's (3 decimals, 1 for a node's volume, 6 significant digits for pollutants).
 */
export function networkStatColumns(kind, flowUnits, pollutants = [], pollutantUnits = []) {
  const u = (unit) => unitLabel(unit, /^(CMS|LPS|MLD)$/.test(flowUnits) ? "SI" : "US", flowUnits);
  const sampleSum = "The sum of the stored report samples, not a time integral.",
    integral = "The time integral of the report samples (each value held over the interval ending at it).";
  const col = (key, label, variable, stat, unit, more = {}) => ({ key, label, units: unit, variable, stat, decimals: 3, ...more });
  const depth = /^(CMS|LPS|MLD)$/.test(flowUnits) ? "mm" : "in";
  const [volume, scale] = flowVolume(flowUnits);
  const columns = {
    node: [col("maxDepth", "Max depth", "DEPTH", "max", u("length")), col("maxHead", "Max head", "HEAD", "max", u("length")), col("maxOverflow", "Max overflow", "OVERFLOW", "max", u("flow")), col("volumeSum", "Volume (sample sum)", "VOLUME", "sum", u("volume"), { decimals: 1, tip: sampleSum })],
    link: [col("maxFlow", "Max flow", "FLOW", "max", u("flow")), col("maxDepth", "Max depth", "DEPTH", "max", u("length")), col("maxVelocity", "Max velocity", "VELOCITY", "max", u("velocity")), col("maxCapacity", "Max capacity", "CAPACITY", "max", "")],
    subcatchment: [
      col("peakRunoff", "Peak runoff", "RUNOFF", "max", u("flow")),
      col("runoffSum", "Runoff (sample sum)", "RUNOFF", "sum", u("flow"), { tip: sampleSum }),
      col("infilSum", "Infiltration (sample sum)", "INFIL", "sum", u("rainrate"), { tip: sampleSum }),
      col("evapSum", "Evaporation (sample sum)", "EVAP", "sum", u("evaprate"), { tip: sampleSum }),
      col("runoffVolume", "Runoff volume", "RUNOFF", "integral", volume, { scale, tip: integral }),
      col("infilDepth", "Infiltration depth", "INFIL", "integral", depth, { scale: 1 / 3600, tip: integral }),
      col("evapDepth", "Evaporation depth", "EVAP", "integral", depth, { scale: 1 / 86400, tip: integral }),
    ],
  }[kind];
  const species = { __WATER_AGE__: ["Water age (hours)", "h"], __TEMPERATURE__: ["Temperature (°C)", "°C"] };
  const link = kind === "link",
    loadTip =
      (link ? "Computed from the saved report-step values: signed link flow × concentration, so the load is net of reversing flow (the .rpt Link Pollutant Load Summary sums |flow|)." : "Computed from the saved report-step values: total inflow × concentration.") +
      " The load integrates those samples, each held over the report interval ending at it. The .rpt load summaries integrate every routing step and can differ substantially when the report step is long.";
  pollutants.forEach((name, k) => {
    const [label, units] = species[name] || [name, pollutantUnits[k] || ""];
    columns.push({ key: "pollutant" + k, label: "Max " + label, units, variable: "POLLUT:" + k, stat: "max", digits: 6 });
    const load = (kind === "node" || link) && !species[name] && loadUnits(flowUnits, pollutantUnits[k]);
    if (load) columns.push({ key: "load" + k, label: name + (link ? " net load" : " load") + " (integrated from report-step samples)", units: load.units, variable: "POLLUT:" + k, by: link ? "FLOW" : "TOTAL_INFLOW", stat: "integral", scale: load.factor, digits: 6, tip: loadTip });
  });
  return columns;
}
/**
 * The rows of a network kind's statistics: per object, each column's value rounded as the desktop
 * shows it (the query and the histogram use the rounded value, as the desktop's do). `slices`: per
 * variable, readSlices' values for the kind; a column with `by` takes the statistic of the product of
 * its two variables at each report time (a load: flow × concentration).
 */
export function networkStatRows(ids, columns, slices, seconds, step) {
  const per = new Map(),
    keyOf = (c) => (c.by ? c.variable + "×" + c.by : c.variable);
  for (const c of columns) {
    const v = slices[c.variable],
      b = c.by && slices[c.by];
    if (per.has(keyOf(c)) || !v || (c.by && !b)) continue;
    per.set(keyOf(c), objectStats(seconds, c.by ? Float64Array.from(v, (x, i) => x * b[i]) : v, ids.length, step));
  }
  const round = (c, v) => (!Number.isFinite(v) ? NaN : c.digits ? +v.toPrecision(c.digits) : +v.toFixed(c.decimals));
  return ids.map((id, k) => {
    const row = { id };
    for (const c of columns) row[c.key] = round(c, (per.get(keyOf(c))?.[k]?.[c.stat] ?? NaN) * (c.scale ?? 1));
    return row;
  });
}

/**
 * A run's summary-tables file (`<output>.summary.json`, V5f) read as the desktop reads it: the tables in
 * report order, each `{id, title, columns: [{name, units}], rows: [{type, index, name, label, values}]}`
 * (row type −1 system, 0 node, 1 link, 2 subcatchment), a missing value NaN. Throws with why the text is
 * not such a file.
 */
export function parseSummaryTables(text) {
  let root;
  try {
    root = JSON.parse(text);
  } catch (e) {
    throw new Error("Not a summary-table file: " + e.message);
  }
  if (root?.format !== "openswmm-summary-tables" || root.version !== 1) throw new Error("Not a summary-table file of version 1.");
  return (root.tables || []).map((t) => {
    const title = String(t.title ?? ""),
      columns = (t.columns || []).map((c) => ({ name: String(c.name ?? ""), units: String(c.units ?? "") }));
    const rows = (t.rows || []).map((r) => {
      const values = (r.values || []).map((v) => (typeof v === "number" ? v : NaN));
      if (values.length !== columns.length) throw new Error("Table " + title + " has a row with " + values.length + " values for " + columns.length + " columns.");
      return { type: r.type ?? -1, index: r.index ?? -1, name: String(r.name ?? ""), label: String(r.label ?? ""), values };
    });
    return { id: t.id ?? -1, title, columns, rows };
  });
}
/** A time the report gives in elapsed days, as the desktop shows it: "d hh:mm". */
export function elapsedDays(days) {
  const m = Math.round(days * 1440);
  return Math.floor(m / 1440) + " d " + pad(Math.floor((m % 1440) / 60)) + ":" + pad(m % 60);
}
/**
 * One summary table as the dashboard shows it: its name (the title without " Summary"), the id
 * column's heading (Subcatchment, Link or Node, by its rows), a text column "Type" ("LID control" on
 * subcatchments) when a row has a label, then each of the report's columns; rows keep the full values
 * (the query and the histogram use them), shown with six significant digits, a time in days as
 * "d hh:mm" (`days`).
 */
export function reportTable(table) {
  const sub = table.rows.some((r) => r.type === 2),
    link = table.rows.some((r) => r.type === 1);
  const columns = [
    ...(table.rows.some((r) => r.label) ? [{ key: "label", label: sub ? "LID control" : "Type", units: "", text: true }] : []),
    ...table.columns.map((c, i) => ({ key: "c" + i, label: c.name, units: c.units, days: c.units === "days" })),
  ];
  return {
    name: table.title.replace(/ Summary$/, ""),
    title: table.title,
    head: sub ? "Subcatchment" : link ? "Link" : "Node",
    columns,
    // `kind`: the object a row is (a System row is none), for selecting it on the map (V5g).
    rows: table.rows.map((r) => Object.fromEntries([["id", r.name], ["label", r.label], ["kind", ["node", "link", "subcatchment"][r.type] ?? null], ...r.values.map((v, i) => ["c" + i, v])])),
  };
}

/**
 * A query over the statistics, as the dashboard's: clauses "<statistic> <op> <number>" joined by
 * "and", e.g. "max > 1 and mean <= 0.5" (statistics by name or label, or the start of a label, case
 * aside; `names` the table's [name, label] columns). Returns a test, or throws with what it could not read.
 */
export function statQuery(text, names) {
  const clauses = String(text || "")
    .split(/\band\b/i)
    .map((c) => c.trim())
    .filter(Boolean);
  const tests = clauses.map((c) => {
    const m = /^([a-z][a-z ()-]*?)\s*(>=|<=|!=|==|=|>|<)\s*(-?[\d.]+(?:e-?\d+)?)$/i.exec(c);
    if (!m) throw new Error("Not a query clause: " + c + " (e.g. max > 1).");
    const name = m[1].trim().toLowerCase(),
      stat = names.find(([k, l]) => k.toLowerCase() === name || l.toLowerCase() === name) || names.find(([, l]) => l.toLowerCase().startsWith(name));
    if (!stat) throw new Error("No statistic " + m[1].trim() + " (" + names.map(([, l]) => l.toLowerCase()).join(", ") + ").");
    const v = Number(m[3]),
      op = m[2];
    return (row) => {
      const x = row[stat[0]];
      return op === ">" ? x > v : op === "<" ? x < v : op === ">=" ? x >= v : op === "<=" ? x <= v : op === "!=" ? x !== v : x === v;
    };
  });
  return (row) => tests.every((t) => t(row));
}

/** A frequency histogram: `bins` equal bins over the values' range; `{lo, hi, counts}`. */
export function histogram(values, bins = 10) {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return { lo: 0, hi: 0, counts: [] };
  let lo = Infinity,
    hi = -Infinity;
  for (const v of finite) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const n = Math.max(1, Math.round(bins)),
    width = hi > lo ? (hi - lo) / n : 1,
    counts = new Array(n).fill(0);
  for (const v of finite) counts[Math.min(n - 1, Math.floor((v - lo) / width))]++;
  return { lo, hi, counts };
}

/** The least-squares line y = a + b·x through paired values, with R²; null for fewer than 2 pairs. */
export function fitLine(xs, ys) {
  const pairs = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const n = pairs.length;
  if (n < 2) return null;
  let sx = 0,
    sy = 0;
  for (const [x, y] of pairs) {
    sx += x;
    sy += y;
  }
  const mx = sx / n,
    my = sy / n;
  let sxx = 0,
    sxy = 0,
    syy = 0;
  for (const [x, y] of pairs) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
    syy += (y - my) ** 2;
  }
  const b = sxx > 0 ? sxy / sxx : 0,
    a = my - b * mx;
  return { a, b, r2: sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : 0, n };
}

/**
 * Two series paired at the report times they share (a 2D series' times may differ from the network's):
 * `{start, seconds, values}` each, matched to the whole second; returns the pairs with `a`'s start and
 * seconds.
 */
export function pairByTime(a, b) {
  const t0 = Math.round(Date.parse(a.start) / 1000),
    t1 = Math.round(Date.parse(b.start) / 1000),
    at = new Map();
  b.seconds.forEach((s, j) => at.set(t1 + s, j));
  const xs = [],
    ys = [],
    seconds = [];
  a.seconds.forEach((s, i) => {
    const j = at.get(t0 + s);
    if (j === undefined) return;
    xs.push(a.values[i]);
    ys.push(b.values[j]);
    seconds.push(s);
  });
  return { xs, ys, start: a.start, seconds };
}
