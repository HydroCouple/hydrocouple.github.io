/**
 * Results on the map (interaction phase V4b): a network kind's objects colored — and optionally sized —
 * by a result variable at the time bar's time, as the desktop's per-kind "Classified rendering"
 * (KindRendererPanel: Mode None | Graduated, "Color by"; defaults depth / flow / runoff, 5 classes,
 * equal interval, Viridis; range over the whole run; size by value 4–18 px). V4c adds the desktop's
 * other renderers over the model's attributes: graduated by a numeric attribute, categorized (each
 * value its color) and rule-based (the first rule whose expression holds, rules-expr.mjs). `ResultStyle`
 * is the model, remembered in this browser like the symbol styles; `classify`, `categorize` and
 * `ruleColors` turn values into colors.
 */
import { classBreaks, rampColor, rampNames, methodNames } from "./depth-style.mjs";
import { parseRule } from "./rules-expr.mjs";

/** The network kinds that can be themed and the result kind each one is. */
export const resultLeaves = { junctions: "node", outfalls: "node", storage: "node", dividers: "node", conduits: "link", pumps: "link", orifices: "link", weirs: "link", outlets: "link", subcatchments: "subcatchment" };
/** Each kind's variables, as the desktop offers them: [Out*Var name, label, unit kind]. */
export const resultVariables = {
  node: [
    ["DEPTH", "Depth", "length"],
    ["HEAD", "Head", "length"],
    ["VOLUME", "Volume", "volume"],
    ["TOTAL_INFLOW", "Total inflow", "flow"],
    ["LATERAL_INFLOW", "Lateral inflow", "flow"],
    ["OVERFLOW", "Flooding", "flow"],
  ],
  link: [
    ["FLOW", "Flow", "flow"],
    ["DEPTH", "Depth", "length"],
    ["VELOCITY", "Velocity", "velocity"],
    ["CAPACITY", "Capacity (fraction full)", ""],
  ],
  subcatchment: [
    ["RUNOFF", "Runoff", "flow"],
    ["RAINFALL", "Rainfall", "rain_rate"],
    ["INFIL", "Infiltration", "rain_rate"],
    ["EVAP", "Evaporation", "rain_rate"],
    ["SNOW_DEPTH", "Snow depth", "rain_depth"],
    ["GW_FLOW", "Groundwater flow", "flow"],
    ["GW_ELEV", "Groundwater elevation", "length"],
    ["SOIL_MOIST", "Soil moisture", ""],
  ],
};
const defaultVariable = { node: "DEPTH", link: "FLOW", subcatchment: "RUNOFF" };
/** Classification methods offered (the depth style's, without its continuous ramp). */
export const resultMethods = ["equal", "quantile", "jenks", "stddev", "log", "exp"].map((m) => [m, methodNames[m]]);
export const resultRanges = [
  ["run", "Whole run"],
  ["frame", "Each time"],
  ["custom", "Custom"],
];
export { rampNames };

/** How a kind is colored: its own symbol, by a result, or by a model attribute (V4c). */
export const renderModes = [
  ["none", "Single symbol"],
  ["graduated", "Graduated by a result"],
  ["attribute", "Graduated by an attribute"],
  ["categorized", "Categorized by an attribute"],
  ["rules", "Rule-based"],
];
/** The size channel's scales and ranges (V4e, the desktop's Size tab). */
export const sizeScales = [
  ["linear", "Linear"],
  ["sqrt", "Square root"],
  ["log", "Logarithmic (log 1 + value)"],
];
export const sizeRanges = [
  ["run", "Whole run"],
  ["frame", "Each time"],
  ["custom", "Custom"],
];
export const resultDefaults = (leaf) => ({
  mode: "none",
  variable: defaultVariable[resultLeaves[leaf]],
  method: "equal",
  classes: 5,
  ramp: "viridis",
  invert: false,
  range: "run",
  min: 0,
  max: 1,
  // V4e: the size channel (nodes and links), independent of the color: a result variable or "attr:<name>".
  size: false,
  sizeBy: defaultVariable[resultLeaves[leaf]],
  sizeScale: "linear",
  sizeRange: "run",
  sizeLo: 0,
  sizeHi: 1,
  sizeZero: true,
  sizeMin: 4,
  sizeMax: 18,
  field: "",
  categories: [],
  rules: [],
  other: "",
});
const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
const hexColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c).toLowerCase() : null);
/** A leaf's settings brought into range. A pollutant's variable is `POLLUT:<k>` and is kept as given. */
function check(leaf, s) {
  const d = resultDefaults(leaf),
    kind = resultLeaves[leaf];
  const variable = resultVariables[kind].some(([v]) => v === s.variable) || /^POLLUT:\d+$/.test(s.variable) ? s.variable : d.variable;
  return {
    mode: renderModes.some(([m]) => m === s.mode) ? s.mode : "none",
    variable,
    method: resultMethods.some(([m]) => m === s.method) ? s.method : d.method,
    classes: Math.round(clamp(s.classes, 2, 12, d.classes)),
    ramp: s.ramp in rampNames ? s.ramp : d.ramp,
    invert: !!s.invert,
    range: resultRanges.some(([r]) => r === s.range) ? s.range : d.range,
    min: clamp(s.min, -1e12, 1e12, d.min),
    max: clamp(s.max, -1e12, 1e12, d.max),
    size: !!s.size && kind !== "subcatchment", // an area is not sized (as the desktop's)
    sizeBy: resultVariables[kind].some(([v]) => v === s.sizeBy) || /^POLLUT:\d+$/.test(s.sizeBy) || /^attr:.+/.test(s.sizeBy) ? s.sizeBy : d.sizeBy,
    sizeScale: sizeScales.some(([v]) => v === s.sizeScale) ? s.sizeScale : d.sizeScale,
    sizeRange: sizeRanges.some(([v]) => v === s.sizeRange) ? s.sizeRange : d.sizeRange,
    sizeLo: clamp(s.sizeLo, -1e9, 1e9, d.sizeLo),
    sizeHi: clamp(s.sizeHi, -1e9, 1e9, d.sizeHi),
    sizeZero: s.sizeZero === undefined ? d.sizeZero : !!s.sizeZero,
    sizeMin: clamp(s.sizeMin, 0, 256, d.sizeMin),
    sizeMax: clamp(s.sizeMax, 0, 256, d.sizeMax),
    // V4c: the attribute (graduated or categorized), the categories, the rules, the color of every other object ("" keeps the symbol's).
    field: typeof s.field === "string" ? s.field : "",
    categories: (Array.isArray(s.categories) ? s.categories : []).slice(0, 200).map((c) => ({ value: String(c?.value ?? ""), label: String(c?.label ?? c?.value ?? ""), color: hexColor(c?.color) || "#888888" })),
    rules: (Array.isArray(s.rules) ? s.rules : []).slice(0, 100).map((r) => ({ expr: String(r?.expr ?? ""), label: String(r?.label ?? ""), color: hexColor(r?.color) || "#888888" })),
    other: hexColor(s.other) || "",
  };
}

export class ResultStyle extends EventTarget {
  /** @param {{storage?: Storage, key?: string}} [o] where the styles are remembered */
  constructor({ storage, key = "openswmm.resultStyle" } = {}) {
    super();
    this.key = key;
    try {
      this.storage = storage === undefined ? globalThis.localStorage : storage;
    } catch {
      this.storage = null;
    }
    let saved = {};
    try {
      saved = JSON.parse(this.storage?.getItem(key) || "{}") || {};
    } catch {}
    // A style saved before the size channel (V4e) sized by its color's variable or attribute, from its own value.
    for (const s of Object.values(saved))
      if (s && s.size && s.sizeBy === undefined) Object.assign(s, { sizeBy: s.mode === "attribute" ? "attr:" + s.field : s.variable, sizeZero: false });
    this.state = Object.fromEntries(Object.keys(resultLeaves).map((leaf) => [leaf, check(leaf, { ...resultDefaults(leaf), ...(saved[leaf] || {}) })]));
  }
  /** A leaf's settings (its own copy). */
  of(leaf) {
    return { ...this.state[leaf] };
  }
  /** The leaves colored or sized by a result. */
  get themed() {
    return Object.keys(this.state).filter((leaf) => this.results(leaf).length);
  }
  /** The leaves colored or sized by a model attribute (V4c, V4e). */
  get attributed() {
    return Object.keys(this.state).filter((leaf) => ["attribute", "categorized", "rules"].includes(this.state[leaf].mode) || (this.state[leaf].size && this.state[leaf].sizeBy.startsWith("attr:")));
  }
  /** The result variables a leaf's color and size read. */
  results(leaf) {
    const st = this.state[leaf],
      out = [];
    if (st.mode === "graduated") out.push(st.variable);
    if (st.size && !st.sizeBy.startsWith("attr:") && !out.includes(st.sizeBy)) out.push(st.sizeBy);
    return out;
  }
  /** Change some of a leaf's settings; values out of range are brought into it. */
  set(leaf, changes) {
    if (!(leaf in this.state)) throw new Error("No result style for " + leaf + ".");
    const next = check(leaf, { ...this.state[leaf], ...changes });
    if (JSON.stringify(next) === JSON.stringify(this.state[leaf])) return;
    this.state[leaf] = next;
    try {
      const kept = {};
      for (const l of Object.keys(this.state)) {
        const d = resultDefaults(l),
          diff = Object.fromEntries(Object.entries(this.state[l]).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(d[k])));
        if (Object.keys(diff).length) kept[l] = diff;
      }
      this.storage?.setItem(this.key, JSON.stringify(kept));
    } catch {}
    this.dispatchEvent(new CustomEvent("change", { detail: { leaf } }));
  }
  reset(leaf) {
    this.set(leaf, resultDefaults(leaf));
  }
}

/**
 * A value's size in px (V4e, the desktop's SizeChannel::pixels): its place t in the range [lo, hi] (from
 * 0 when "start at zero" lowers a positive lo) after the scale (square root or log 1 + value of the value
 * floored at 0), t = 0.5 for a range of no width; a marker's AREA follows t (`area`), a line's width.
 * Null for a missing value.
 */
export function sizePixels(style, v, lo, hi, area = false) {
  if (!Number.isFinite(v)) return null;
  const T = (x) => (style.sizeScale === "sqrt" ? Math.sqrt(Math.max(0, x)) : style.sizeScale === "log" ? Math.log1p(Math.max(0, x)) : x);
  const a = T(style.sizeZero ? Math.min(0, lo) : lo),
    b = T(hi);
  const t = b > a ? Math.min(1, Math.max(0, (T(v) - a) / (b - a))) : 0.5;
  const [p, q] = style.sizeMin <= style.sizeMax ? [style.sizeMin, style.sizeMax] : [style.sizeMax, style.sizeMin];
  return area ? Math.sqrt(p * p + t * (q * q - p * p)) : p + t * (q - p);
}

/**
 * Classes for a leaf's values at one time: `values` (this time's, NaN for none), `run` the whole run's
 * [lo, hi] (for range "run"). Returns the breaks, each class's color, and the color of a value.
 */
export function classify(style, values, run) {
  const finite = values.filter(Number.isFinite);
  let lo, hi;
  if (style.range === "custom") [lo, hi] = [style.min, style.max];
  else if (style.range === "frame" || !run) [lo, hi] = finite.length ? finite.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]) : [0, 1];
  else [lo, hi] = run;
  if (!(hi > lo)) hi = lo + (Math.abs(lo) * 1e-6 || 1e-6);
  const breaks = classBreaks(finite, style.method, style.classes, lo, hi);
  const n = breaks.length - 1;
  const colors = Array.from({ length: n }, (_, i) => rampColor(style.ramp, n === 1 ? 0.5 : i / (n - 1), style.invert));
  const classOf = (v) => {
    let i = 0;
    while (i < n - 1 && v > breaks[i + 1]) i++;
    return i;
  };
  return {
    breaks,
    colors,
    color: (v) => (Number.isFinite(v) ? colors[classOf(Math.min(hi, Math.max(lo, v)))] : null),
  };
}

/** The desktop's color for the k-th sampled category: hue steps of 0.137 at saturation 0.55, value 0.85. */
export function categoryColor(k) {
  const h = (k * 0.137) % 1,
    sat = 0.55,
    val = 0.85;
  const f = (n) => {
    const x = (n + h * 6) % 6;
    return val - val * sat * Math.max(0, Math.min(x, 4 - x, 1));
  };
  return "#" + [f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
}
/** A value as a category: its text; a missing value is the "" category (shown "(empty)"). */
export const categoryOf = (v) => (v === null || v === undefined || (typeof v === "number" && Number.isNaN(v)) ? "" : String(v));
/** The categories of `values` not yet in `existing`, in the objects' order, each with the next color. */
export function sampleCategories(values, existing = []) {
  const seen = new Set(existing.map((c) => c.value)),
    out = [];
  for (const v of values) {
    const value = categoryOf(v);
    if (seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: value || "(empty)", color: categoryColor(existing.length + out.length) });
  }
  return out;
}
/** Each object's color by its category; another value takes `other` (null: the kind's own symbol). */
export function categorize(style, values) {
  const at = new Map(style.categories.map((c) => [c.value, c.color]));
  return values.map((v) => at.get(categoryOf(v)) ?? (style.other || null));
}
/**
 * Each object's color by the first rule whose expression holds for it (an empty expression holds for
 * every object; one that cannot be read for none), else `other` (null: the kind's own symbol).
 * `valueOf(i, name)` is object i's value of a field. Returns the colors and each rule's error.
 */
export function ruleColors(style, count, valueOf) {
  const parsed = style.rules.map((r) => {
    try {
      return { ...r, ...parseRule(r.expr), error: "" };
    } catch (e) {
      return { ...r, test: () => false, fields: [], error: e.message };
    }
  });
  const colors = Array.from({ length: count }, (_, i) => {
    const record = (name) => valueOf(i, name);
    return parsed.find((r) => r.test(record))?.color ?? (style.other || null);
  });
  return { colors, errors: parsed.map((r) => r.error) };
}
/** The fields a style's rules read (lower case), for the values the map must have. */
export function ruleFields(style) {
  const out = new Set();
  for (const r of style.rules)
    try {
      parseRule(r.expr).fields.forEach((f) => out.add(f));
    } catch {}
  return [...out];
}
