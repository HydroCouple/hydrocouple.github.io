/**
 * Tables, statistics and scatter of a run's results (interaction phase V5), as the desktop's Tabular
 * Results (by object: one variable, a row per object and a column per report time; by variable: one
 * object, a row per report time and a column per variable), Statistics Dashboard (per object max,
 * min, time-weighted mean, final, time integral; a query; a frequency histogram) and the comparison
 * plot's 1-v-1 scatter (least-squares line, R², slope). Pure functions over what the reader worker
 * returns (series.mjs readSlices / readSeries); dates are SWMM's UTC wall clock.
 */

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

/** The statistics the desktop's dashboard shows per object. */
export const statNames = [
  ["max", "Max"],
  ["min", "Min"],
  ["mean", "Mean (time-weighted)"],
  ["final", "Final"],
  ["integral", "Time integral"],
];
/**
 * Per object: max, min, the time-weighted mean and the time integral (trapezoids over the report
 * times, seconds), and the final value. `values`: periods × objects, as readSlices returns them.
 */
export function objectStats(seconds, values, count) {
  const periods = seconds.length,
    out = [];
  for (let k = 0; k < count; k++) {
    let max = -Infinity,
      min = Infinity,
      integral = 0;
    for (let p = 0; p < periods; p++) {
      const v = values[p * count + k];
      if (v > max) max = v;
      if (v < min) min = v;
      if (p) integral += ((v + values[(p - 1) * count + k]) / 2) * (seconds[p] - seconds[p - 1]);
    }
    const span = periods > 1 ? seconds[periods - 1] - seconds[0] : 0;
    out.push({ max, min, mean: span > 0 ? integral / span : (values[k] ?? NaN), final: values[(periods - 1) * count + k], integral });
  }
  return out;
}

/**
 * A query over the statistics, as the dashboard's: clauses "<statistic> <op> <number>" joined by
 * "and", e.g. "max > 1 and mean <= 0.5" (statistics by name or label, case aside). Returns a test, or
 * throws with what it could not read.
 */
export function statQuery(text) {
  const clauses = String(text || "")
    .split(/\band\b/i)
    .map((c) => c.trim())
    .filter(Boolean);
  const tests = clauses.map((c) => {
    const m = /^([a-z][a-z ()-]*?)\s*(>=|<=|!=|==|=|>|<)\s*(-?[\d.]+(?:e-?\d+)?)$/i.exec(c);
    if (!m) throw new Error("Not a query clause: " + c + " (e.g. max > 1).");
    const name = m[1].trim().toLowerCase(),
      stat = statNames.find(([k, l]) => k === name || l.toLowerCase() === name || l.toLowerCase().startsWith(name));
    if (!stat) throw new Error("No statistic " + m[1].trim() + " (" + statNames.map(([k]) => k).join(", ") + ").");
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
