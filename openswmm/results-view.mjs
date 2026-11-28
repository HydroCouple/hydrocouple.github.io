/**
 * The Results dialog (interaction phase V5): Table, Statistics and Scatter of a run's results, as the
 * desktop's Tabular Results, Statistics Dashboard and the comparison plot's 1-v-1 scatter. The values
 * come from the run's binary output through `read` (every object of a kind for one variable) and
 * `readSeries` (named series), both answered by a reader worker; the arithmetic is result-tables.mjs.
 * Large tables show their first rows and columns; Export writes them whole.
 */
import { plotVariables, kindNames, unitLabel, niceTicks } from "./plots.mjs";
import { tableByObject, tableByVariable, delimited, objectStats, statNames, statQuery, histogram, fitLine, timeLabel } from "./result-tables.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const field = (caption, input) => el("label", { className: "prop" }, el("span", { textContent: caption }), input);
const select = (label, options, value) => {
  const s = el("select", { ariaLabel: label });
  for (const [v, t] of options) s.add(new Option(t, v));
  if (value !== undefined) s.value = value;
  return s;
};
const fmt = (v) => (typeof v === "number" ? (Number.isFinite(v) ? String(+v.toPrecision(6)) : "") : String(v ?? ""));
const SHOWN_ROWS = 200,
  SHOWN_COLUMNS = 100;
const networkKinds = [
  ["node", "Nodes"],
  ["link", "Links"],
  ["subcatchment", "Subcatchments"],
];

/**
 * @param {{
 *   ids: {node: string[], link: string[], subcatchment: string[]},
 *   read: (requests: {key: string, kind: string, variable: string}[]) => Promise<any>,
 *   readSeries: (requests: {key: string, kind: string, id: string, variable: string}[]) => Promise<any>,
 *   download: (blob: Blob, name: string) => void,
 *   onClose: () => void,
 * }} o
 */
export function resultsView({ ids, read, readSeries, download, onClose }) {
  const unitOf = (unit, flowUnits) => unitLabel(unit, /^(CMS|LPS|MLD)$/.test(flowUnits) ? "SI" : "US", flowUnits);
  const label = (kind, variable, flowUnits) => {
    const v = (plotVariables[kind] || []).find((x) => x[0] === variable);
    const u = v ? unitOf(v[2], flowUnits) : "";
    return (v ? v[1] : variable) + (u ? " (" + u + ")" : "");
  };
  const status = el("p", { className: "hint", role: "status" });
  const busy = (text) => (status.textContent = text);
  const fail = (e) => (status.textContent = "Not read: " + (e.message || String(e)));

  /** A table with its first rows and columns shown, Export (CSV, TSV) and Copy of all of it. */
  function tableBox(name) {
    const box = el("div", { className: "results-table" }),
      note = el("p", { className: "hint" }),
      csv = el("button", { type: "button", className: "tb ghost", textContent: "Export CSV…", disabled: true }),
      tsv = el("button", { type: "button", className: "tb ghost", textContent: "Export TSV…", disabled: true }),
      copy = el("button", { type: "button", className: "tb ghost", textContent: "Copy", disabled: true });
    let shown = null;
    csv.onclick = () => download(new Blob([delimited(shown, ",")], { type: "text/csv" }), name() + ".csv");
    tsv.onclick = () => download(new Blob([delimited(shown, "\t")], { type: "text/tab-separated-values" }), name() + ".tsv");
    copy.onclick = () => navigator.clipboard?.writeText(delimited(shown, "\t")).then(() => (note.textContent = "Copied as tab-separated text."));
    const show = (t) => {
      shown = t;
      for (const b of [csv, tsv, copy]) b.disabled = !t;
      if (!t) return box.replaceChildren();
      const cols = Math.min(t.head.length, SHOWN_COLUMNS + 1),
        rows = t.rows.slice(0, SHOWN_ROWS);
      box.replaceChildren(
        el(
          "table",
          { className: "record-table" },
          el("thead", {}, el("tr", {}, ...t.head.slice(0, cols).map((h) => el("th", { textContent: h })))),
          el("tbody", {}, ...rows.map((r) => el("tr", {}, ...r.slice(0, cols).map((v) => el("td", { textContent: fmt(v) }))))),
        ),
      );
      note.textContent = t.rows.length > SHOWN_ROWS || t.head.length > cols ? "Showing " + rows.length + " of " + t.rows.length + " rows and " + (cols - 1) + " of " + (t.head.length - 1) + " columns; Export writes them all." : "";
    };
    return { show, node: el("div", {}, el("div", { className: "results-actions" }, csv, tsv, copy), note, box) };
  }

  // ---- Table: by object (one variable: a row per object, a column per time) or by variable.
  const tMode = select("Table layout", [
    ["object", "By object (one variable)"],
    ["variable", "By variable (one object)"],
  ]);
  const tKind = select("Table kind", [...networkKinds, ["system", "System"]]);
  const tVariable = select("Table variable", []),
    tObject = el("input", { type: "text", ariaLabel: "Table object", placeholder: "an ID" }),
    tList = el("datalist", { id: "results-objects" });
  tObject.setAttribute("list", "results-objects");
  const tTable = tableBox(() => (tMode.value === "object" ? kindNames[tKind.value] + "-" + tVariable.value : kindNames[tKind.value] + "-" + (tObject.value || "system")));
  const tVariableRow = field("Variable", tVariable),
    tObjectRow = field("Object", tObject);
  function tableKinds() {
    if (tKind.value === "system") tMode.value = "variable";
    tVariable.replaceChildren(...(plotVariables[tKind.value] || []).map(([v, l]) => new Option(l, v)));
    tList.replaceChildren(...(ids[tKind.value] || []).map((id) => new Option(id)));
    tVariableRow.hidden = tMode.value !== "object";
    tObjectRow.hidden = tMode.value !== "variable" || tKind.value === "system";
  }
  async function readTable() {
    tableKinds();
    tTable.show(null);
    const kind = tKind.value;
    try {
      if (tMode.value === "object") {
        busy("Reading…");
        const r = await read([{ key: "t", kind, variable: tVariable.value }]),
          s = r.slices[0];
        if (s.error) throw new Error(s.error);
        tTable.show(tableByObject({ start: r.start, seconds: r.seconds, ids: r.ids[kind], values: s.values }, kindNames[kind] + " · " + label(kind, tVariable.value, r.flowUnits)));
      } else {
        const id = kind === "system" ? "" : (ids[kind] || []).find((x) => x.toUpperCase() === tObject.value.trim().toUpperCase());
        if (kind !== "system" && !id) return busy("Name a " + kindNames[kind].toLowerCase() + " of the model.");
        busy("Reading…");
        const vars = plotVariables[kind] || [],
          r = await readSeries(vars.map(([v]) => ({ key: v, kind, id, variable: v })));
        const columns = r.series.filter((s) => !s.error).map((s) => [label(kind, s.key, r.flowUnits), s.values]);
        tTable.show(tableByVariable({ start: r.start, seconds: r.seconds }, columns));
      }
      busy("");
    } catch (e) {
      fail(e);
    }
  }
  tMode.onchange = tKind.onchange = tVariable.onchange = readTable;
  tObject.onchange = readTable;
  const tablePane = el("div", { className: "results-pane" }, el("div", { className: "results-controls" }, field("Layout", tMode), field("Kind", tKind), tVariableRow, tObjectRow, tList), tTable.node);

  // ---- Statistics: per object of a kind, for one variable.
  const sKind = select("Statistics kind", networkKinds),
    sVariable = select("Statistics variable", []),
    sQuery = el("input", { type: "text", ariaLabel: "Statistics query", placeholder: "e.g. max > 1 and mean < 0.5" }),
    sApply = el("button", { type: "button", className: "tb ghost", textContent: "Apply" }),
    sClear = el("button", { type: "button", className: "tb ghost", textContent: "Clear" }),
    sColumn = select("Histogram of", statNames),
    sBins = el("input", { type: "number", min: 2, max: 50, step: 1, value: 10, ariaLabel: "Histogram bins" }),
    sCanvas = el("canvas", { className: "results-chart", width: 640, height: 220, ariaLabel: "Frequency distribution" });
  const sTable = tableBox(() => "statistics-" + kindNames[sKind.value] + "-" + sVariable.value);
  let stats = null; // {rows: [{id, max, …}], unit}
  function statsVariables() {
    sVariable.replaceChildren(...(plotVariables[sKind.value] || []).map(([v, l]) => new Option(l, v)));
  }
  async function readStats() {
    sTable.show(null);
    stats = null;
    drawHistogram();
    try {
      busy("Reading…");
      const kind = sKind.value,
        r = await read([{ key: "s", kind, variable: sVariable.value }]),
        s = r.slices[0];
      if (s.error) throw new Error(s.error);
      const list = r.ids[kind],
        per = objectStats(r.seconds, s.values, list.length);
      stats = { rows: list.map((id, k) => ({ id, ...per[k] })), title: label(kind, sVariable.value, r.flowUnits) };
      showStats();
      busy("");
    } catch (e) {
      fail(e);
    }
  }
  function showStats() {
    if (!stats) return;
    let test = () => true;
    try {
      test = statQuery(sQuery.value);
    } catch (e) {
      return busy(e.message);
    }
    const rows = stats.rows.filter(test);
    sTable.show({ head: [kindNames[sKind.value], ...statNames.map(([, l]) => l)], rows: rows.map((r) => [r.id, ...statNames.map(([k]) => r[k])]) });
    busy(rows.length + " of " + stats.rows.length + " " + kindNames[sKind.value].toLowerCase() + "s · " + stats.title + "; the time integral is in its units × seconds.");
    drawHistogram(rows);
  }
  function drawHistogram(rows = []) {
    const c = sCanvas.getContext("2d"),
      w = sCanvas.width,
      h = sCanvas.height;
    c.clearRect(0, 0, w, h);
    if (!rows.length) return;
    const { lo, hi, counts } = histogram(
      rows.map((r) => r[sColumn.value]),
      +sBins.value || 10,
    );
    const peak = Math.max(...counts, 1),
      ink = getComputedStyle(sCanvas).getPropertyValue("--ink").trim() || "#0a1c2e",
      bar = getComputedStyle(sCanvas).getPropertyValue("--accent").trim() || "#2f6fb0";
    const L = 44,
      B = h - 28,
      bw = (w - L - 10) / counts.length;
    c.fillStyle = bar;
    counts.forEach((n, i) => c.fillRect(L + i * bw + 1, B - ((B - 10) * n) / peak, bw - 2, ((B - 10) * n) / peak));
    c.fillStyle = ink;
    c.font = "11px system-ui, sans-serif";
    c.fillText("Count (max " + peak + ")", 4, 12);
    c.fillText(fmt(lo), L, h - 10);
    c.textAlign = "right";
    c.fillText(fmt(hi), w - 10, h - 10);
    c.textAlign = "left";
  }
  sKind.onchange = () => {
    statsVariables();
    readStats();
  };
  sVariable.onchange = readStats;
  sApply.onclick = showStats;
  sQuery.onkeydown = (e) => e.key === "Enter" && showStats();
  sClear.onclick = () => {
    sQuery.value = "";
    showStats();
  };
  sColumn.onchange = sBins.onchange = () => showStats();
  const statsPane = el(
    "div",
    { className: "results-pane", hidden: true },
    el("div", { className: "results-controls" }, field("Kind", sKind), field("Variable", sVariable), field("Query", el("div", { className: "results-query" }, sQuery, sApply, sClear))),
    sTable.node,
    el("div", { className: "results-controls" }, field("Histogram of", sColumn), field("Bins", sBins)),
    sCanvas,
  );

  // ---- Scatter: two series against each other over the report times (the 1-v-1 plot).
  const axis = (name) => {
    const kind = select(name + " kind", networkKinds),
      id = el("input", { type: "text", ariaLabel: name + " object", placeholder: "an ID" }),
      variable = select(name + " variable", []);
    const list = el("datalist", { id: "results-" + name.toLowerCase() });
    id.setAttribute("list", list.id);
    const refresh = () => {
      variable.replaceChildren(...(plotVariables[kind.value] || []).map(([v, l]) => new Option(l, v)));
      list.replaceChildren(...(ids[kind.value] || []).map((x) => new Option(x)));
    };
    kind.onchange = () => {
      refresh();
      readScatter();
    };
    id.onchange = variable.onchange = readScatter;
    refresh();
    return { kind, id, variable, node: el("div", { className: "results-controls" }, el("strong", { textContent: name }), field("Kind", kind), field("Object", id), field("Variable", variable), list) };
  };
  const X = axis("X"),
    Y = axis("Y"),
    fitText = el("p", { className: "hint" }),
    pCanvas = el("canvas", { className: "results-chart", width: 640, height: 320, ariaLabel: "Scatter" });
  async function readScatter() {
    const pick = (a) => ({ kind: a.kind.value, id: (ids[a.kind.value] || []).find((x) => x.toUpperCase() === a.id.value.trim().toUpperCase()), variable: a.variable.value });
    const x = pick(X),
      y = pick(Y);
    drawScatter(null);
    if (!x.id || !y.id) return (fitText.textContent = "Name an object of the model for X and for Y.");
    try {
      busy("Reading…");
      const r = await readSeries([
        { key: "x", ...x },
        { key: "y", ...y },
      ]);
      const [sx, sy] = r.series;
      if (sx.error || sy.error) throw new Error(sx.error || sy.error);
      drawScatter({ xs: sx.values, ys: sy.values, xl: x.id + " · " + label(x.kind, x.variable, r.flowUnits), yl: y.id + " · " + label(y.kind, y.variable, r.flowUnits), start: r.start, seconds: r.seconds });
      busy("");
    } catch (e) {
      fail(e);
    }
  }
  function drawScatter(d) {
    const c = pCanvas.getContext("2d"),
      w = pCanvas.width,
      h = pCanvas.height;
    c.clearRect(0, 0, w, h);
    fitText.textContent = "";
    if (!d) return;
    const ink = getComputedStyle(pCanvas).getPropertyValue("--ink").trim() || "#0a1c2e",
      dot = getComputedStyle(pCanvas).getPropertyValue("--accent").trim() || "#2f6fb0";
    const range = (v) => {
      const f = v.filter(Number.isFinite);
      let lo = Math.min(...f),
        hi = Math.max(...f);
      if (!(hi > lo)) hi = lo + 1;
      return [lo, hi];
    };
    const [x0, x1] = range(d.xs),
      [y0, y1] = range(d.ys),
      L = 56,
      R = w - 12,
      T = 12,
      B = h - 36;
    const px = (x) => L + ((x - x0) / (x1 - x0)) * (R - L),
      py = (y) => B - ((y - y0) / (y1 - y0)) * (B - T);
    c.strokeStyle = ink;
    c.globalAlpha = 0.35;
    c.strokeRect(L, T, R - L, B - T);
    c.globalAlpha = 1;
    c.fillStyle = ink;
    c.font = "11px system-ui, sans-serif";
    for (const t of niceTicks(x0, x1, 5)) c.fillText(fmt(t), px(t) - 10, h - 20);
    for (const t of niceTicks(y0, y1, 5)) c.fillText(fmt(t), 4, py(t) + 4);
    c.fillText(d.xl, L, h - 4);
    c.save();
    c.translate(12, B);
    c.rotate(-Math.PI / 2);
    c.fillText(d.yl, 0, 0);
    c.restore();
    c.fillStyle = dot;
    d.xs.forEach((x, i) => {
      const y = d.ys[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      c.beginPath();
      c.arc(px(x), py(y), 2.5, 0, 2 * Math.PI);
      c.fill();
    });
    const f = fitLine(d.xs, d.ys);
    if (!f) return (fitText.textContent = "Fewer than two pairs: no line.");
    c.strokeStyle = ink;
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(px(x0), py(f.a + f.b * x0));
    c.lineTo(px(x1), py(f.a + f.b * x1));
    c.stroke();
    fitText.textContent = "y = " + fmt(f.a) + " + " + fmt(f.b) + " x · R² = " + fmt(f.r2) + " · slope = " + fmt(f.b) + " · " + f.n + " report times from " + timeLabel(d.start, d.seconds[0]) + ".";
  }
  const scatterPane = el("div", { className: "results-pane", hidden: true }, X.node, Y.node, pCanvas, fitText);

  // ---- Tabs.
  const panes = { table: tablePane, statistics: statsPane, scatter: scatterPane };
  const tabs = el("div", { className: "results-tabs", role: "tablist" });
  const started = new Set();
  for (const [key, text] of [
    ["table", "Table"],
    ["statistics", "Statistics"],
    ["scatter", "Scatter"],
  ]) {
    const b = el("button", { type: "button", className: "tb ghost", textContent: text, role: "tab" });
    b.setAttribute("aria-selected", String(key === "table"));
    b.onclick = () => {
      for (const t of tabs.children) t.setAttribute("aria-selected", String(t === b));
      for (const [k, p] of Object.entries(panes)) p.hidden = k !== key;
      if (!started.has(key)) {
        started.add(key);
        if (key === "statistics") {
          statsVariables();
          readStats();
        }
        if (key === "scatter") fitText.textContent = "Name an object for X and for Y.";
      }
    };
    tabs.append(b);
  }
  const close = el("button", { type: "button", className: "primary", textContent: "Close" });
  close.onclick = onClose;
  started.add("table");
  tableKinds();
  readTable();
  return el("div", { className: "record-editor results-editor" }, tabs, tablePane, statsPane, scatterPane, status, el("div", { className: "record-actions" }, close));
}
