/**
 * The time series browser (interaction phase O1b), as the desktop's TimeSeriesLayerBrowser: the
 * project's observation series (site, measurement, statistic, units, samples, usable, period, location)
 * with a filter; the selected series drawn over calendar time (a gap where a value is missing, a
 * crosshair and tooltip on hover) above its samples, a page at a time; Use in model… (A3), Zoom to
 * location and Export (its samples as CSV). Reads collections from observations.mjs; draws nothing on the map.
 */
import { periodText, seriesCsv, dateTicks } from "./observations.mjs";
import { niceTicks } from "./plots.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const PAGE = 100;
const css = (node, name, fallback) => getComputedStyle(node).getPropertyValue(name).trim() || fallback;
const fmt = (v) => (Math.abs(v) >= 1e5 || (v !== 0 && Math.abs(v) < 1e-3) ? v.toExponential(2) : String(+v.toPrecision(6)));
/** The desktop's measurement names for the codes the Data panel offers; others show their code. */
const parameterNames = { "00060": "Streamflow", "00065": "Gage height", "00010": "Water temperature" };
export const measurementOf = (s) => (parameterNames[s.parameter] ? parameterNames[s.parameter] + " (" + s.parameter + ")" : s.parameter || "—");

/**
 * Draw `rows` ({t, value}) of one series on `canvas`: a 2 px line in the first series color, broken at
 * a missing value; hairline grid and muted ticks; `hover` (an index) gets a crosshair and a ringed dot.
 * Returns the geometry for hit testing ({X, left, right, rows}) or null.
 */
export function drawSeries(canvas, rows, { title, hover = null } = {}) {
  const c = canvas.getContext("2d"),
    w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = Math.min(devicePixelRatio, 2);
  if (!w || !h) return null;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const surface = css(canvas, "--surface", "#fff"),
    soft = css(canvas, "--ink-soft", "#35516b"),
    mute = css(canvas, "--ink-mute", "#4a6480"),
    grid = css(canvas, "--line", "#d7e5f0"),
    color = css(canvas, "--series-1", "#2a78d6");
  c.fillStyle = surface;
  c.fillRect(0, 0, w, h);
  const values = rows.map((r) => r.value).filter((v) => v !== null);
  c.font = "11px Inter, system-ui, sans-serif";
  if (!values.length) {
    c.fillStyle = mute;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("No values in this series.", w / 2, h / 2);
    return null;
  }
  const left = 56,
    right = 14,
    top = 20,
    bottom = h - 22;
  const t0 = rows[0].t,
    t1 = rows[rows.length - 1].t > t0 ? rows[rows.length - 1].t : t0 + 1;
  let lo = Math.min(...values),
    hi = Math.max(...values);
  if (lo >= 0 && hi > 0) lo = 0;
  const yt = niceTicks(lo, hi, 4);
  [lo, hi] = [yt[0], yt[yt.length - 1]];
  const X = (t) => left + ((t - t0) / (t1 - t0)) * (w - left - right),
    Y = (v) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  c.strokeStyle = grid;
  c.lineWidth = 1;
  c.fillStyle = mute;
  c.textAlign = "right";
  c.textBaseline = "middle";
  for (const v of yt) {
    const y = Math.round(Y(v)) + 0.5;
    c.beginPath();
    c.moveTo(left, y);
    c.lineTo(w - right, y);
    c.stroke();
    c.fillText(fmt(v), left - 6, y);
  }
  const { ticks, label } = dateTicks(t0, t1);
  c.textAlign = "center";
  c.textBaseline = "top";
  for (const t of ticks) {
    const x = Math.round(X(t)) + 0.5;
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x, bottom);
    c.stroke();
    // A label kept inside the canvas (the last tick's would be cut at the edge).
    const text = label(t),
      half = c.measureText(text).width / 2;
    c.fillText(text, Math.min(Math.max(x, half + 2), w - half - 2), bottom + 4);
  }
  c.textAlign = "left";
  c.fillStyle = soft;
  c.fillText(title, left + 4, 4);
  c.strokeStyle = color;
  c.lineWidth = 2;
  c.lineJoin = c.lineCap = "round";
  c.beginPath();
  let moved = false;
  for (const r of rows) {
    if (r.value === null) {
      moved = false;
      continue;
    }
    if (moved) c.lineTo(X(r.t), Y(r.value));
    else c.moveTo(X(r.t), Y(r.value));
    moved = true;
  }
  c.stroke();
  // A lone value between gaps is a dot, so it shows.
  c.fillStyle = color;
  rows.forEach((r, i) => {
    if (r.value !== null && rows[i - 1]?.value == null && rows[i + 1]?.value == null) {
      c.beginPath();
      c.arc(X(r.t), Y(r.value), 2.5, 0, 2 * Math.PI);
      c.fill();
    }
  });
  if (hover !== null && rows[hover]) {
    const x = Math.round(X(rows[hover].t)) + 0.5;
    c.strokeStyle = mute;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x, bottom);
    c.stroke();
    if (rows[hover].value !== null) {
      c.beginPath();
      c.arc(x, Y(rows[hover].value), 4, 0, 2 * Math.PI);
      c.fillStyle = color;
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = surface;
      c.stroke();
    }
  }
  return { X, left, right: w - right };
}

/**
 * @param {object} o
 * @param {Array} o.collections observations.mjs readCollections().collections
 * @param {string[]} o.problems collections that could not be read
 * @param {(locationId: string, collection) => void} o.onZoom
 * @param {(name: string, text: string) => void} o.onExport
 * @param {(series, rows) => void} [o.onUse] the desktop's "Use in model…" (A3)
 * @param {string} [o.initial] a series id to select first
 */
export function observationsView({ collections, problems, onZoom, onExport, onUse, initial }) {
  const all = collections.flatMap((c) => c.series.map((s) => ({ s, c })));
  let current = all.find((x) => x.s.id === initial) ?? all[0] ?? null,
    page = 0,
    hover = null,
    geometry = null;
  const filter = el("input", { type: "search", placeholder: "Filter series…", ariaLabel: "Filter series" });
  const seriesBody = el("tbody"),
    sampleBody = el("tbody");
  const canvas = el("canvas", { className: "obs-chart", ariaLabel: "Observations chart" }),
    tip = el("div", { className: "plot-tip", hidden: true, role: "status" });
  const status = el("p", { className: "hint", role: "status" });
  const useBtn = el("button", { type: "button", className: "tb ghost", textContent: "Use in model…", hidden: !onUse }),
    zoom = el("button", { type: "button", className: "tb ghost", textContent: "Zoom to location" }),
    exportBtn = el("button", { type: "button", className: "tb ghost", textContent: "Export…" }),
    prev = el("button", { type: "button", className: "tb ghost", textContent: "Previous" }),
    next = el("button", { type: "button", className: "tb ghost", textContent: "Next" }),
    pageNote = el("span", { className: "hint" });
  const locationText = (x) => {
    const l = x.c.locations.find((l) => l.id === x.s.locationId);
    return l ? (l.lon === null ? "Unlocated" : "Located") + " (" + l.title + ")" : "No location";
  };
  const title = (x) => x.s.siteId + " · " + measurementOf(x.s) + " · statistic " + (x.s.statistic || "—") + " (" + (x.s.unit || "unknown units") + ")";
  const renderSeries = () => {
    const q = filter.value.trim().toUpperCase();
    const shown = all.filter((x) => !q || [x.s.siteId, x.s.title, x.s.parameter, measurementOf(x.s), x.s.statistic, x.s.unit, x.c.title].some((t) => String(t).toUpperCase().includes(q)));
    seriesBody.replaceChildren(
      ...shown.map((x) => {
        const tr = el(
          "tr",
          { className: x === current ? "on" : "", tabIndex: 0, ariaSelected: String(x === current) },
          ...[x.s.siteId, measurementOf(x.s), x.s.statistic || "—", x.s.unit || "—", x.s.count.toLocaleString(), x.s.validCount.toLocaleString(), periodText(x.s), locationText(x)].map((t) => el("td", { textContent: t })),
        );
        tr.onclick = tr.onkeydown = (e) => {
          if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
          current = x;
          page = 0;
          renderSeries();
          renderSamples();
        };
        return tr;
      }),
    );
    status.textContent = all.length + " series" + (problems.length ? "; " + problems.length + " collection" + (problems.length === 1 ? "" : "s") + " could not be read: " + problems.join(" ") : "") + ". Select a series to inspect it.";
  };
  const rowsOf = (x) => x.c.samples.get(x.s.id) ?? [];
  const renderSamples = () => {
    zoom.disabled = exportBtn.disabled = useBtn.disabled = !current;
    const rows = current ? rowsOf(current) : [];
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    page = Math.min(page, pages - 1);
    prev.disabled = page === 0;
    next.disabled = page >= pages - 1;
    pageNote.textContent = rows.length ? "Samples " + (page * PAGE + 1) + "–" + Math.min(rows.length, (page + 1) * PAGE) + " of " + rows.length.toLocaleString() : "";
    sampleBody.replaceChildren(
      ...rows.slice(page * PAGE, (page + 1) * PAGE).map((r) => el("tr", {}, el("td", { textContent: r.sourceTime }), el("td", { textContent: r.value === null ? "Missing" : String(r.value) }), el("td", { textContent: r.approval || "—" }), el("td", { textContent: r.qualifier || "—" }))),
    );
    if (current) zoom.disabled = !current.c.locations.some((l) => l.id === current.s.locationId && l.lon !== null);
    draw();
  };
  const draw = () => {
    geometry = current ? drawSeries(canvas, rowsOf(current), { title: title(current), hover }) : null;
  };
  canvas.onpointermove = (e) => {
    if (!geometry || !current) return;
    const rows = rowsOf(current),
      x = e.offsetX;
    let best = -1,
      d = Infinity;
    rows.forEach((r, i) => {
      const dx = Math.abs(geometry.X(r.t) - x);
      if (dx < d) [best, d] = [i, dx];
    });
    hover = best >= 0 && x >= geometry.left - 8 && x <= geometry.right + 8 ? best : null;
    draw();
    if (hover === null) return void (tip.hidden = true);
    const r = rows[hover];
    tip.replaceChildren(el("strong", { textContent: r.value === null ? "Missing" : fmt(r.value) + " " + (current.s.unit || "") }), el("div", { textContent: r.sourceTime }), r.approval ? el("div", { textContent: r.approval }) : "");
    tip.hidden = false;
    tip.style.left = Math.min(e.offsetX + 12, canvas.clientWidth - 160) + "px";
    tip.style.top = "26px"; // under the chart's title
  };
  canvas.onpointerleave = () => {
    hover = null;
    tip.hidden = true;
    draw();
  };
  filter.oninput = renderSeries;
  prev.onclick = () => {
    page--;
    renderSamples();
  };
  next.onclick = () => {
    page++;
    renderSamples();
  };
  useBtn.onclick = () => current && onUse?.(current.s, rowsOf(current));
  zoom.onclick = () => current && onZoom(current.s.locationId, current.c);
  exportBtn.onclick = () => current && onExport((current.s.siteId || "series") + "-" + (current.s.parameter || "") + "-" + (current.s.statistic || "") + ".csv", seriesCsv(current.s, rowsOf(current)));
  const root = el(
    "div",
    { className: "record-editor observations" },
    filter,
    el("div", { className: "scoped-scroll obs-series" }, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["Site", "Measurement", "Statistic", "Units", "Samples", "Usable", "Period", "Location"].map((h) => el("th", { textContent: h })))), seriesBody)),
    status,
    el("div", { className: "actions" }, useBtn, zoom, exportBtn),
    el("div", { className: "obs-plot" }, canvas, tip),
    el("div", { className: "scoped-scroll obs-samples" }, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["Source time / date", "Value", "Approval", "Qualifier"].map((h) => el("th", { textContent: h })))), sampleBody)),
    el("div", { className: "actions" }, prev, pageNote, next),
  );
  renderSeries();
  // Drawn once the dialog lays the canvas out.
  requestAnimationFrame(renderSamples);
  return root;
}
