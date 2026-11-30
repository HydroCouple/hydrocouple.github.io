/**
 * The Use in model dialog (interaction phase A3), as the desktop's TimeSeriesAssignmentDialog: a new
 * model series name, how it is used (create only, a node's FLOW inflow, an outfall's stage, a rain
 * gage) and on which object, the model units (confirmed), the source period, the model clock, how a
 * daily statistic is held, the cadence and quality policies, the stage datum or the rainfall format.
 * Prepare preview runs assignment.mjs (nothing is written; any change needs a new preview); Create and
 * apply hands the prepared copy to the model (one edit).
 */
import { Target, targetUnit, prepareAssignment } from "./assignment.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control, extra = {}) => el("label", { className: "prop", ...extra }, el("span", { textContent: label }), control);
const check = (label) => {
  const input = el("input", { type: "checkbox", ariaLabel: label });
  return [input, el("label", { className: "check" }, input, el("span", { textContent: label }))];
};
const SHOW = 5;

/** A free model series name from the source's site and parameter, `_2`, `_3`… when taken. */
export function suggestedName(series, taken) {
  const base = (String(series.siteId || "OBS") + "_" + String(series.parameter || "")).replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/_+$/, "");
  const used = new Set(taken.map((t) => t.toUpperCase()));
  let name = base,
    k = 1;
  while (used.has(name.toUpperCase())) name = base + "_" + ++k;
  return name;
}

/**
 * @param {object} o
 * @param {object} o.series observations.mjs series
 * @param {Array} o.rows its samples ({t, value, approval, qualifier})
 * @param {{flowUnits: string, si: boolean, nodes: string[], outfalls: string[], gages: string[], series: string[]}} o.targets
 * @param {(prepared) => Promise<void>} o.onApply
 * @param {() => void} o.onCancel
 */
export function assignmentView({ series, rows, targets, onApply, onCancel }) {
  const daily = series.timeBasis === "calendar-date";
  let prepared = null;
  const name = el("input", { type: "text", value: suggestedName(series, targets.series), ariaLabel: "New series name" });
  const use = el("select", { ariaLabel: "Use" });
  for (const [v, l] of [
    [Target.SeriesOnly, "Create time series only"],
    [Target.NodeFlow, "Node FLOW inflow"],
    [Target.OutfallStage, "Outfall stage"],
    [Target.RainGage, "Rain gage"],
  ])
    use.add(new Option(l, v));
  const object = el("select", { ariaLabel: "Existing object" });
  const unit = el("input", { type: "text", ariaLabel: "Target units" });
  const [unitsOk, unitsRow] = check("These are the intended model units");
  const iso = (t) => new Date(t).toISOString();
  const span = (t) => (daily ? iso(t).slice(0, 10) : iso(t).slice(0, 16));
  const from = el("input", { type: daily ? "date" : "datetime-local", value: series.count ? span(series.first) : "", ariaLabel: "From (source time)" }),
    to = el("input", { type: daily ? "date" : "datetime-local", value: series.count ? span(series.last) : "", ariaLabel: "Through (source time)" });
  const clock = el("select", { ariaLabel: "Model clock" });
  if (daily) clock.add(new Option("Keep source calendar dates", "dates"));
  else for (const [v, l] of [["", "Choose model clock…"], ["utc", "Model wall clock uses UTC"], ["offset", "Fixed offset from UTC"]]) clock.add(new Option(l, v));
  const offset = el("input", { type: "number", min: -14, max: 14, step: 0.25, value: 0, ariaLabel: "UTC offset (hours)" });
  const [hold, holdRow] = check("Hold each daily statistic across its calendar day (one-second transition between days)");
  const interval = el("input", { type: "number", min: 0, step: 1, value: 0, ariaLabel: "Expected interval (seconds)", title: "0: check the spacing from the record" });
  const [irregular, irregularRow] = check("Allow linear interpolation of irregular finite samples");
  const [quality, qualityRow] = check("Include provisional and qualified observations");
  const datum = el("input", { type: "number", step: "any", value: 0, ariaLabel: "Stage datum offset" });
  const [datumOk, datumRow] = check("I reviewed the datum; this offset produces absolute model stage");
  const rainFormat = el("select", { ariaLabel: "Rainfall format" });
  for (const [v, l] of [
    [0, "Intensity"],
    [1, "Volume"],
    [2, "Cumulative"],
  ])
    rainFormat.add(new Option(l, v));
  const rainInterval = el("input", { type: "number", min: 1, step: 1, value: 900, ariaLabel: "Rainfall interval (seconds)" });
  const objectRow = row("Existing object ID", object),
    offsetRow = row("UTC offset (hours)", offset),
    intervalRow = row("Expected interval (seconds)", interval),
    datumValueRow = row("Stage datum offset", datum),
    rainFormatRow = row("Rainfall format", rainFormat),
    rainIntervalRow = row("Rainfall interval (seconds)", rainInterval);
  const body = el("tbody");
  const status = el("p", { className: "hint", role: "status", textContent: "Review the units and time interpretation, then Prepare preview." });
  const prepare = el("button", { type: "button", textContent: "Prepare preview" }),
    apply = el("button", { type: "button", className: "primary", textContent: "Create and apply", disabled: true }),
    cancel = el("button", { type: "button", textContent: "Cancel" });

  const invalidate = () => {
    prepared = null;
    apply.disabled = true;
  };
  const update = () => {
    const t = use.value;
    objectRow.hidden = t === Target.SeriesOnly;
    object.replaceChildren(...(t === Target.NodeFlow ? targets.nodes : t === Target.OutfallStage ? targets.outfalls : t === Target.RainGage ? targets.gages : []).map((id) => new Option(id, id)));
    offsetRow.hidden = daily || clock.value !== "offset";
    holdRow.hidden = !daily;
    intervalRow.hidden = irregularRow.hidden = daily;
    datumValueRow.hidden = datumRow.hidden = t !== Target.OutfallStage;
    rainFormatRow.hidden = rainIntervalRow.hidden = t !== Target.RainGage;
    unit.value = t === Target.SeriesOnly ? series.unit : targetUnit(t, { flowUnits: targets.flowUnits, si: targets.si, rainFormat: Number(rainFormat.value) });
    unit.readOnly = t !== Target.SeriesOnly;
    unitsOk.checked = false; // a new destination: confirm its units again
    invalidate();
  };
  use.onchange = rainFormat.onchange = clock.onchange = update;
  for (const c of [name, object, unit, unitsOk, from, to, offset, hold, interval, irregular, quality, datum, datumOk, rainInterval]) c.addEventListener("input", invalidate), c.addEventListener("change", invalidate);
  const sourceTime = (input) => (input.value ? Date.parse(daily ? input.value + "T00:00:00Z" : input.value + ":00Z") : NaN);
  const options = () => ({
    name: name.value.trim(),
    target: use.value,
    object: use.value === Target.SeriesOnly ? "" : object.value,
    unit: unit.value.trim(),
    unitsConfirmed: unitsOk.checked,
    clockConfirmed: daily || clock.value !== "",
    utcOffsetSeconds: !daily && clock.value === "offset" ? Math.round(Number(offset.value) * 3600) : 0,
    dailyHold: hold.checked,
    allowQualified: quality.checked,
    allowIrregular: irregular.checked,
    expectedIntervalSeconds: Math.max(0, Math.round(Number(interval.value) || 0)),
    datumConfirmed: datumOk.checked,
    datumOffset: Number(datum.value),
    rainFormat: Number(rainFormat.value),
    rainIntervalSeconds: Math.round(Number(rainInterval.value) || 0),
    // A datetime-local is to the minute: the inclusive end takes the rest of that minute.
    from: sourceTime(from),
    to: sourceTime(to) + (daily ? 0 : 59999),
  });
  prepare.onclick = () => {
    const o = options();
    if (!Number.isFinite(o.from) || !Number.isFinite(o.to) || o.from > o.to) {
      invalidate();
      return void (status.textContent = "Enter the source period: From no later than Through.");
    }
    if (targets.series.some((s) => s.toUpperCase() === o.name.toUpperCase())) {
      invalidate();
      return void (status.textContent = "The model already has a time series " + o.name + ".");
    }
    const r = prepareAssignment(series, rows, o);
    if (r.error) {
      invalidate();
      body.replaceChildren();
      return void (status.textContent = r.error);
    }
    prepared = { name: o.name, target: o.target, object: o.object, times: r.times, values: r.values, rainFormat: o.rainFormat, rainIntervalSeconds: o.rainIntervalSeconds, provenance: r.provenance };
    const k = r.times.length,
      shown = k <= 2 * SHOW ? [...r.times.keys()] : [...Array(SHOW).keys(), ...Array.from({ length: SHOW }, (_, i) => k - SHOW + i)];
    body.replaceChildren(...shown.map((i) => el("tr", {}, el("td", { textContent: new Date(r.times[i] * 1000).toISOString().slice(0, 19).replace("T", " ") }), el("td", { textContent: String(+r.values[i].toPrecision(8)) }))));
    status.textContent = "Ready: " + k.toLocaleString() + " model points in " + o.unit + ". The preview shows " + (k <= 2 * SHOW ? "all of them" : "the first and last " + SHOW) + ". Create and apply makes one undoable copy.";
    apply.disabled = false;
  };
  apply.onclick = async () => {
    if (!prepared) return;
    apply.disabled = true;
    try {
      await onApply(prepared);
    } catch (e) {
      status.textContent = e.message || String(e);
    }
  };
  cancel.onclick = onCancel;
  update();
  return el(
    "div",
    { className: "record-editor assignment" },
    el("p", { className: "hint", textContent: "Create a model-owned copy of " + series.siteId + " " + series.parameter + " (statistic " + (series.statistic || "—") + ", " + (series.unit || "unknown units") + "). The downloaded observations stay unchanged." }),
    row("New series name", name),
    row("Use", use),
    objectRow,
    row("Target units", unit),
    unitsRow,
    row(daily ? "From (source date)" : "From (source time, UTC)", from),
    row(daily ? "Through (source date)" : "Through (source time, UTC)", to),
    row("Model clock", clock),
    offsetRow,
    holdRow,
    intervalRow,
    irregularRow,
    qualityRow,
    datumValueRow,
    datumRow,
    rainFormatRow,
    rainIntervalRow,
    el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, el("th", { textContent: "Model time" }), el("th", { textContent: "Value" }))), body)),
    status,
    el("div", { className: "actions end" }, cancel, prepare, apply),
  );
}
