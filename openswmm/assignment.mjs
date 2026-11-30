/**
 * Use in model (interaction phase A3), as the desktop's prepareAssignment (openswmm.gui
 * src/timeseries/timeseriesassignment.cpp): one observation series turned into a model-owned copy —
 * a new [TIMESERIES] in the model's units on the model's clock — and how it is bound (none, a node's
 * FLOW inflow, an outfall's stage, a rain gage). Every interpretation is explicit: the units, the
 * clock, how a daily statistic is held, whether provisional or qualified data and irregular spacing
 * are accepted; anything left unsaid refuses. The observations are never changed. No model access.
 */
export const Target = { SeriesOnly: "series", NodeFlow: "flow", OutfallStage: "stage", RainGage: "rain" };
const MAX_POINTS = 1000000;

const normalized = (s) => String(s).trim().toLowerCase().replaceAll("³", "3").replaceAll("°", "").replaceAll("^", "").replaceAll(" ", "");
/** Known physical units (the desktop's table): {dimension, scale, offset} to SI, or null. */
function unit(text) {
  const s = normalized(text);
  const k = {
    "m3/s": ["flow", 1],
    cms: ["flow", 1],
    "ft3/s": ["flow", 0.028316846592],
    cfs: ["flow", 0.028316846592],
    ft3s: ["flow", 0.028316846592],
    "l/s": ["flow", 0.001],
    lps: ["flow", 0.001],
    gpm: ["flow", 0.003785411784 / 60],
    mgd: ["flow", 3785.411784 / 86400],
    mld: ["flow", 1000 / 86400],
    m: ["length", 1],
    ft: ["length", 0.3048],
    feet: ["length", 0.3048],
    mm: ["length", 0.001],
    in: ["length", 0.0254],
    inch: ["length", 0.0254],
    "mm/hr": ["rainrate", 0.001 / 3600],
    "mm/h": ["rainrate", 0.001 / 3600],
    "in/hr": ["rainrate", 0.0254 / 3600],
    "in/h": ["rainrate", 0.0254 / 3600],
    c: ["temperature", 1, 0],
    degc: ["temperature", 1, 0],
    f: ["temperature", 5 / 9, (-32 * 5) / 9],
    degf: ["temperature", 5 / 9, (-32 * 5) / 9],
    k: ["temperature", 1, -273.15],
  }[s];
  return k ? { dimension: k[0], scale: k[1], offset: k[2] ?? 0 } : null;
}
/** The dimension of a unit spelling ("flow", "length", "rainrate", "temperature"), or "". */
export const dimensionOf = (text) => unit(text)?.dimension ?? "";

/** `value * scale + offset` from `source` to `target` units, or null when unknown or incompatible. */
export function conversion(source, target) {
  if (String(source).trim() && normalized(source) === normalized(target)) return { scale: 1, offset: 0 };
  const a = unit(source),
    b = unit(target);
  if (!a || !b || a.dimension !== b.dimension) return null;
  return { scale: a.scale / b.scale, offset: (a.offset - b.offset) / b.scale };
}

/** Provisional or qualified samples need explicit acceptance (the desktop's rule). */
export function qualified(r) {
  const a = String(r.approval ?? "").trim().toLowerCase(),
    q = String(r.qualifier ?? "").trim();
  return (a !== "" && a !== "approved" && a !== "a") || (q !== "" && q !== "[]" && q !== "null" && q !== "{}");
}

/** The model's units for a target: flow units (the deck's FLOW_UNITS), length, rainfall per format. */
export function targetUnit(target, { flowUnits, si, rainFormat = 0 }) {
  if (target === Target.NodeFlow) return { CFS: "ft3/s", GPM: "gpm", MGD: "mgd", CMS: "m3/s", LPS: "l/s", MLD: "mld" }[flowUnits] ?? flowUnits;
  if (target === Target.OutfallStage) return si ? "m" : "ft";
  if (target === Target.RainGage) return (si ? "mm" : "in") + (rainFormat === 0 ? "/hr" : "");
  return "";
}

const DAY = 86400000;
/**
 * Prepare a model copy of `series` (observations.mjs) from its `rows` ({t, value, approval, qualifier},
 * time order) under explicit `o`ptions {name, target, object, unit, unitsConfirmed, clockConfirmed,
 * utcOffsetSeconds, dailyHold, allowQualified, allowIrregular, expectedIntervalSeconds, datumConfirmed,
 * datumOffset, rainFormat (0 intensity, 1 volume, 2 cumulative), rainIntervalSeconds, from, to (source
 * time, UTC ms, inclusive)}. Returns {times (model clock, epoch seconds), values, provenance} or {error}.
 */
export function prepareAssignment(series, rows, o) {
  const fail = (error) => ({ error });
  const daily = series.timeBasis === "calendar-date";
  if (!String(o.name ?? "").trim()) return fail("Enter a new model time-series name.");
  if (/[\s;"]/.test(o.name.trim())) return fail("A model time-series name has no spaces, quotes or semicolons.");
  if (!daily && (!o.clockConfirmed || !(Math.abs(o.utcOffsetSeconds ?? 0) <= 14 * 3600))) return fail("Choose and confirm the model clock basis.");
  if (!o.unitsConfirmed) return fail("Confirm the intended model units.");
  const conv = conversion(series.unit, o.unit);
  if (!conv) return fail("Source and target units are unknown or incompatible.");
  const dim = dimensionOf(o.unit);
  if (o.target === Target.NodeFlow && dim !== "flow") return fail("A node FLOW inflow requires discharge units.");
  if (o.target === Target.OutfallStage && (dim !== "length" || !o.datumConfirmed || !Number.isFinite(o.datumOffset))) return fail("Review the source gage datum and specify an absolute-stage offset in model length units.");
  if (o.target === Target.RainGage && (![0, 1, 2].includes(o.rainFormat) || !(o.rainIntervalSeconds > 0) || dim !== (o.rainFormat === 0 ? "rainrate" : "length"))) return fail("Rain-gage binding requires compatible rainfall units, format and a positive interval.");
  if (o.target !== Target.SeriesOnly && !String(o.object ?? "").trim()) return fail("Choose the existing receiving model object.");
  if (daily && !o.dailyHold) return fail("Choose how each daily statistic will be represented in the model.");
  if (daily && o.target === Target.RainGage) return fail("Daily-statistic holding is not a rainfall recording-interval conversion. Use instantaneous interval records.");
  const times = [],
    values = [];
  const append = (t, v) => {
    if (!Number.isFinite(t) || !Number.isFinite(v) || (times.length && t <= times[times.length - 1])) return false;
    times.push(t);
    values.push(v);
    return true;
  };
  let previous = null,
    cadence = 0;
  const from = o.from ?? -Infinity,
    to = o.to ?? Infinity;
  for (const r of rows) {
    if (r.t < from || r.t > to) continue;
    if (r.value === null || !Number.isFinite(r.value)) return fail("Missing observations remain in the selected period. Choose a contiguous complete range.");
    if (qualified(r) && !o.allowQualified) return fail("Provisional or qualified observations require explicit acceptance.");
    if (previous !== null) {
      const delta = r.t - previous;
      if (daily && delta !== DAY) return fail("The selected daily record has a gap; choose a contiguous range.");
      if (!daily) {
        if (!cadence) cadence = delta;
        const expected = o.expectedIntervalSeconds > 0 ? o.expectedIntervalSeconds * 1000 : cadence;
        if (delta <= 0 || (delta !== expected && !o.allowIrregular)) return fail("The selected observations are irregular or contain a gap. Review the cadence and interpolation policy.");
        if (o.expectedIntervalSeconds > 0 && delta > expected) return fail("The selected record has a gap longer than the declared interval.");
      }
    }
    previous = r.t;
    let v = r.value * conv.scale + conv.offset;
    if (o.target === Target.OutfallStage) v += o.datumOffset;
    if (o.target === Target.RainGage && v < 0) return fail("Rainfall cannot contain negative values.");
    const t = daily ? Math.round(r.t / 1000) : Math.round(r.t / 1000) + (o.utcOffsetSeconds ?? 0);
    if (!append(t, v)) return fail("Invalid or colliding model timestamps remain after second-resolution conversion.");
    if (daily && !append(t + 86399, v)) return fail("The daily model interval could not be represented.");
    if (times.length > MAX_POINTS) return fail("Select a shorter period: one assignment supports at most one million prepared samples.");
  }
  if (!times.length) return fail("The selected period has no observations.");
  const iso = (s) => new Date(s * 1000).toISOString().slice(0, 19);
  return {
    times,
    values,
    provenance: {
      seriesId: series.id,
      sourceSeriesId: series.sourceSeriesId,
      parameter: series.parameter,
      statistic: series.statistic,
      sourceUnit: series.unit,
      targetUnit: o.unit,
      scale: conv.scale,
      unitOffset: conv.offset,
      datumOffset: o.target === Target.OutfallStage ? o.datumOffset : 0,
      modelSeries: o.name.trim(),
      target: o.target,
      targetObject: o.object ?? "",
      clockOffsetSeconds: daily ? 0 : (o.utcOffsetSeconds ?? 0),
      allowQualified: !!o.allowQualified,
      allowIrregular: !!o.allowIrregular,
      firstModelTime: iso(times[0]),
      lastModelTime: iso(times[times.length - 1]),
      points: times.length,
      dailyInterpretation: daily ? "calendar-day hold with one-second boundary transition" : "none",
    },
  };
}
