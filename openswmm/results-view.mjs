/**
 * The Results dialog (interaction phase V5): Table, Statistics and Scatter of a run's results, as the
 * desktop's Tabular Results, Statistics Dashboard and the comparison plot's 1-v-1 scatter. The values
 * come from the run's binary output through `read` (every object of a kind for one variable) and
 * `readSeries` (named series), and from its 2D results file through `readSurface` (V5c: the selected
 * cells, regions, the engine's per-cell statistics), all answered by a reader worker; the arithmetic is
 * result-tables.mjs and surface-results.mjs. Statistics also shows the report's summary tables saved
 * with the run (V5f, `summary`). Large tables show their first rows and columns; Export writes them
 * whole.
 */
import { plotVariables, kindNames, unitLabel, niceTicks } from "./plots.mjs";
import { tableByObject, tableByVariable, delimited, networkStatColumns, networkStatRows, reportTable, elapsedDays, statQuery, histogram, fitLine, timeLabel, pairByTime, loadVariable, speciesLabel, speciesUnits } from "./result-tables.mjs";
import { meshRegions, aggregates, massFactor, surfaceStatNames } from "./surface-results.mjs";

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
 *   surface?: {cells: number[], tags: string[]} | null,
 *   readSurface?: (requests: object[]) => Promise<any>,
 *   summary?: (() => object[]) | null,
 *   selection?: {items: () => object[], select: (items: object[]) => void, zoom: (items: object[]) => void} | null,
 *   download: (blob: Blob, name: string) => void,
 *   onClose: () => void,
 * }} o  `surface`: the map's selected cells and the cells' tags when the run has a 2D results file;
 *   `summary`: the report's summary tables saved with the run (result-tables.mjs parseSummaryTables;
 *   throws when they cannot be read), null when the run has none; `selection` (V5g): the map's
 *   selection — its objects are highlighted in the statistics and report tables, a row click selects
 *   its object on the map (the desktop dashboard's), Zoom to selected shows them.
 */
export function resultsView({ ids, read, readSeries, surface = null, readSurface, summary = null, selection = null, download, onClose }) {
  const unitOf = (unit, flowUnits) => unitLabel(unit, /^(CMS|LPS|MLD)$/.test(flowUnits) ? "SI" : "US", flowUnits);
  /** A variable's label and units; `r` a read's result (its flow units, pollutants and their units). */
  const label = (kind, variable, r) => {
    const pollutant = /^POLLUT:(\d+)$/.exec(variable);
    if (pollutant && r.pollutants?.[+pollutant[1]] !== undefined) {
      const name = r.pollutants[+pollutant[1]],
        u = speciesUnits(name, r.pollutantUnits?.[+pollutant[1]]);
      return speciesLabel(name) + (u ? " (" + u + ")" : "");
    }
    const load = r.pollutants && loadVariable(variable, kind, r.flowUnits, r.pollutants, r.pollutantUnits || []);
    if (load) return load.label + " (" + load.units + ")";
    const v = (plotVariables[kind] || []).find((x) => x[0] === variable);
    const u = v ? unitOf(v[2], r.flowUnits) : "";
    return (v ? v[1] : variable) + (u ? " (" + u + ")" : "");
  };
  // The binary output's pollutants and flow units, read once: the network kinds' columns and variables follow them.
  let output = null;
  const outputInfo = () => (output ??= read([]).catch((e) => ((output = null), Promise.reject(e))));
  /**
   * A kind's variables for Table and Scatter: its results, then each pollutant's concentration and, on
   * nodes and links, its load and cumulative load (V5h, the desktop's load descriptors).
   */
  async function networkVars(kind) {
    const base = (plotVariables[kind] || []).map(([v, l]) => [v, l]);
    if (!["node", "link", "subcatchment"].includes(kind)) return base;
    const info = await outputInfo().catch(() => null);
    if (!info?.pollutants?.length) return base;
    const out = [...base];
    info.pollutants.forEach((p, k) => {
      out.push(["POLLUT:" + k, speciesLabel(p)]);
      for (const v of ["LOAD:" + k, "CUMLOAD:" + k]) {
        const d = loadVariable(v, kind, info.flowUnits, info.pollutants, info.pollutantUnits || []);
        if (d) out.push([v, d.label]);
      }
    });
    return out;
  }
  // The 2D results file: its cell count and variables, read once (V5c).
  let info = null;
  const surfaceInfo = () => (info ??= readSurface([]).catch((e) => ((info = null), Promise.reject(e))));
  const surfaceLabel = ([, l, u]) => l + (u ? " (" + u + ")" : "");
  // A concentration's mass over a region (V5e): "<species> mass (kg)".
  const massLabel = ([, l, u]) => l.replace(/ concentration$/, "") + " mass (" + massFactor(u).units + ")";
  const surfaceKinds = surface ? [["cell", "2D cells (map selection)"], ["region", "2D regions"]] : [];
  const names = { ...kindNames, cell: "Cell", region: "Region" };
  /** The rows of a 2D kind: the selected cells, or the regions (selection, tags, domain). */
  const surfaceRows = async (kind, eachCell = false) => {
    const { count } = await surfaceInfo();
    if (kind === "cell")
      return [...new Set(surface.cells)]
        .filter((c) => c >= 0 && c < count)
        .sort((a, b) => a - b)
        .map((c) => ({ label: "Cell " + c, cells: [c] }));
    return meshRegions(surface.cells, surface.tags, count, { eachCell });
  };
  const status = el("p", { className: "hint", role: "status" });
  // Each tab shows its latest read only: a read a newer one supersedes ends with `stale`, unshown.
  const stale = new Error("superseded");
  const latest = () => {
    let n = 0;
    return () => {
      const mine = ++n;
      return (p) => p.then((v) => (mine === n ? v : Promise.reject(stale)));
    };
  };
  const tReads = latest(),
    sReads = latest(),
    pReads = latest();
  // Each tab has its own status; the line shows the shown tab's (a late read on one tab never overwrites another's).
  const said = { table: "", statistics: "", scatter: "" };
  let shownTab = "table";
  const say = (tab, text) => {
    said[tab] = text;
    if (tab === shownTab) status.textContent = text;
  };
  const busyOf = (tab) => (text) => say(tab, text),
    failOf = (tab) => (e) => say(tab, "Not read: " + (e.message || String(e)));

  /** A table with its first rows and columns shown, Export (CSV, TSV) and Copy of all of it. */
  /**
   * A table with its first rows and columns shown, Export (CSV, TSV) and Copy of all of it. A table
   * whose rows are objects (`t.keys`, V5g) marks the picked ones (`t.picked`) and hands a row click to
   * `onRow(index, event)`; `more` are further action buttons.
   */
  function tableBox(name, { onRow = null, more = [] } = {}) {
    const box = el("div", { className: "results-table" }),
      note = el("p", { className: "hint" }),
      csv = el("button", { type: "button", className: "tb ghost", textContent: "Export CSV…", disabled: true }),
      tsv = el("button", { type: "button", className: "tb ghost", textContent: "Export TSV…", disabled: true }),
      copy = el("button", { type: "button", className: "tb ghost", textContent: "Copy", disabled: true });
    let shown = null;
    csv.onclick = () => download(new Blob([delimited(shown, ",")], { type: "text/csv" }), name() + ".csv");
    tsv.onclick = () => download(new Blob([delimited(shown, "\t")], { type: "text/tab-separated-values" }), name() + ".tsv");
    copy.onclick = () => navigator.clipboard?.writeText(delimited(shown, "\t")).then(() => (note.textContent = "Copied as tab-separated text."));
    let body = null;
    /** Mark the picked rows (no redraw). */
    const mark = (picked) => {
      if (!body || !shown?.keys) return;
      for (const tr of body.rows) {
        const on = !!shown.keys[tr.sectionRowIndex] && picked.has(shown.keys[tr.sectionRowIndex]);
        tr.classList.toggle("picked", on);
        if (shown.keys[tr.sectionRowIndex]) tr.setAttribute("aria-selected", String(on));
      }
    };
    const show = (t) => {
      shown = t;
      for (const b of [csv, tsv, copy]) b.disabled = !t;
      body = null;
      if (!t) return box.replaceChildren();
      const cols = Math.min(t.head.length, SHOWN_COLUMNS + 1),
        rows = t.rows.slice(0, SHOWN_ROWS);
      body = el("tbody", {}, ...rows.map((r, i) => el("tr", { className: t.keys?.[i] ? "selectable" : "" }, ...r.slice(0, cols).map((v) => el("td", { textContent: fmt(v) })))));
      if (onRow) {
        const objectRow = (e) => {
          const tr = e.target.closest("tr");
          return tr && shown?.keys?.[tr.sectionRowIndex] ? tr : null;
        };
        // Shift-click picks a range of rows, not text.
        body.onmousedown = (e) => e.shiftKey && objectRow(e) && e.preventDefault();
        body.onclick = (e) => {
          const tr = objectRow(e);
          if (tr) onRow(tr.sectionRowIndex, e);
        };
      }
      box.replaceChildren(el("table", { className: "record-table" }, el("thead", {}, el("tr", {}, ...t.head.slice(0, cols).map((h, i) => el("th", { textContent: h, title: t.tips?.[i] || "" })))), body));
      if (t.picked) mark(t.picked);
      note.textContent = t.rows.length > SHOWN_ROWS || t.head.length > cols ? "Showing " + rows.length + " of " + t.rows.length + " rows and " + (cols - 1) + " of " + (t.head.length - 1) + " columns; Export writes them all." : "";
    };
    return { show, mark, node: el("div", {}, el("div", { className: "results-actions" }, csv, tsv, copy, ...more), note, box) };
  }

  // ---- Table: by object (one variable: a row per object, a column per time) or by variable.
  const tBusy = busyOf("table"),
    tFail = failOf("table");
  const tMode = select("Table layout", [
    ["object", "By object (one variable)"],
    ["variable", "By variable (one object)"],
  ]);
  const tKind = select("Table kind", [...networkKinds, ["system", "System"], ...surfaceKinds]);
  const tVariable = select("Table variable", []),
    tObject = el("input", { type: "text", ariaLabel: "Table object", placeholder: "an ID" }),
    tList = el("datalist", { id: "results-objects" }),
    tRegion = select("Table cell or region", []),
    tAggregate = select("Table aggregate", aggregates);
  tObject.setAttribute("list", "results-objects");
  const tTable = tableBox(() => (tMode.value === "object" ? names[tKind.value] + "-" + tVariable.value : names[tKind.value] + "-" + (/^(cell|region)$/.test(tKind.value) ? tRegion.selectedOptions[0]?.text || "" : tObject.value || "system")));
  const tVariableRow = field("Variable", tVariable),
    tObjectRow = field("Object", tObject),
    tRegionRow = field("Cell or region", tRegion),
    tAggregateRow = field("Aggregate", tAggregate);
  // The kind whose variables and objects are listed (a change of variable keeps them); Mass lists the
  // concentrations that have a mass only, as the desktop's.
  let tShown = null;
  const tMass = () => tKind.value === "region" && tAggregate.value === "mass";
  /** A 2D kind's variables, [name, label, units, mass?]; with Mass, the concentrations that have one. */
  const surfaceVariables = async () => (await surfaceInfo()).variables.filter((v) => !tMass() || v[3]);
  async function tableKinds() {
    const kind = tKind.value,
      twoD = kind === "cell" || kind === "region",
      shown = kind + (tMass() ? " mass" : "");
    if (kind === "system") tMode.value = "variable";
    if (shown !== tShown) {
      const keep = tVariable.value,
        vars = twoD ? (await surfaceVariables()).map((v) => [v[0], tMass() ? massLabel(v) : surfaceLabel(v)]) : await networkVars(kind);
      tVariable.replaceChildren(...vars.map(([v, l]) => new Option(l, v)));
      if (vars.some(([v]) => v === keep)) tVariable.value = keep;
      if (kind !== tShown?.split(" ")[0]) {
        tList.replaceChildren(...(ids[kind] || []).map((id) => new Option(id)));
        tRegion.replaceChildren(...(twoD ? await surfaceRows(kind) : []).map((r, i) => new Option(r.label, String(i))));
        // Mass only when the file has a concentration with a mass.
        if (kind === "region" && !(await surfaceInfo()).variables.some((v) => v[3])) tAggregate.replaceChildren(...aggregates.filter(([a]) => a !== "mass").map(([a, l]) => new Option(l, a)));
      }
      tShown = shown;
    }
    tVariableRow.hidden = tMode.value !== "object";
    tObjectRow.hidden = tMode.value !== "variable" || kind === "system" || twoD;
    tRegionRow.hidden = tMode.value !== "variable" || !twoD;
    tAggregateRow.hidden = kind !== "region";
  }
  /** A 2D kind's table: the selected cells or the regions, by object or by variable (V5c). */
  async function readSurfaceTable(kind, only) {
    const rows = await surfaceRows(kind);
    if (!rows.length) return tBusy("No 2D cells are selected: select cells on the map (Edit object shows surface cells), then open Results.");
    const mass = tMass(),
      vars = await surfaceVariables(),
      name = (v) => (mass ? massLabel(v) : surfaceLabel(v)),
      request = (variable, list) => (kind === "cell" ? { type: "cells", variable, cells: list.map((r) => r.cells[0]) } : { type: "regions", variable, regions: list.map((r) => r.cells), aggregate: tAggregate.value }),
      how = kind === "region" && !mass ? " · " + aggregates.find(([a]) => a === tAggregate.value)[1] : "";
    tBusy("Reading…");
    if (tMode.value === "object") {
      const r = await only(readSurface([{ key: "t", ...request(tVariable.value, rows) }])),
        s = r.results[0];
      if (s.error) throw new Error(s.error);
      tTable.show(tableByObject({ start: r.start, seconds: r.seconds, ids: rows.map((x) => x.label), values: s.values }, names[kind] + " · " + name(vars.find(([v]) => v === tVariable.value)) + how));
    } else {
      const at = rows[+tRegion.value] || rows[0],
        r = await only(readSurface(vars.map(([v]) => ({ key: v, ...request(v, [at]) }))));
      const columns = r.results.filter((x) => !x.error).map((x) => [name(vars.find(([v]) => v === x.key)), x.values]);
      tTable.show(tableByVariable({ start: r.start, seconds: r.seconds }, columns));
    }
    const concentrations = vars.some(([v]) => v.startsWith("conc:"));
    tBusy(
      kind !== "region"
        ? ""
        : mass
          ? "Each region's mass at each report time: concentration × depth × cell area over its cells; a cell without water holds none, missing values are left out."
          : "Each region's cells combined at each report time" + how.replace(" · ", ": ").toLowerCase() + "; missing values are left out, never counted as zero" + (concentrations ? "; a concentration leaves out cells without water (depth 0)." : "."),
    );
  }
  async function readTable() {
    tTable.show(null);
    const kind = tKind.value,
      only = tReads();
    try {
      await tableKinds();
      if (kind === "cell" || kind === "region") return await readSurfaceTable(kind, only);
      if (tMode.value === "object") {
        tBusy("Reading…");
        const r = await only(read([{ key: "t", kind, variable: tVariable.value }])),
          s = r.slices[0];
        if (s.error) throw new Error(s.error);
        tTable.show(tableByObject({ start: r.start, seconds: r.seconds, ids: r.ids[kind], values: s.values }, kindNames[kind] + " · " + label(kind, tVariable.value, r)));
      } else {
        const id = kind === "system" ? "" : (ids[kind] || []).find((x) => x.toUpperCase() === tObject.value.trim().toUpperCase());
        if (kind !== "system" && !id) return tBusy("Name a " + kindNames[kind].toLowerCase() + " of the model.");
        tBusy("Reading…");
        const vars = await networkVars(kind),
          r = await only(readSeries(vars.map(([v]) => ({ key: v, kind, id, variable: v }))));
        const columns = r.series.filter((s) => !s.error).map((s) => [label(kind, s.key, r), s.values]);
        tTable.show(tableByVariable({ start: r.start, seconds: r.seconds }, columns));
      }
      tBusy("");
    } catch (e) {
      if (e !== stale) tFail(e);
    }
  }
  tMode.onchange = tKind.onchange = tVariable.onchange = readTable;
  tObject.onchange = tRegion.onchange = tAggregate.onchange = readTable;
  const tablePane = el("div", { className: "results-pane" }, el("div", { className: "results-controls" }, field("Layout", tMode), field("Kind", tKind), tVariableRow, tObjectRow, tRegionRow, tAggregateRow, tList), tTable.node);

  // ---- Statistics: the desktop dashboard's columns per network kind (V5d); per 2D region, the engine's statistics.
  const sBusy = busyOf("statistics"),
    sFail = failOf("statistics");
  // The report's summary tables (V5f): one kind each, those with rows; or a note why there are none.
  let report = [],
    reportNote = "The report's summary tables (times of maxima, outfall loads, flooding and surcharge, flow classes, pumps, LID performance) are saved with each run made in the workbench. Run the model to see them here.";
  try {
    if (summary) {
      report = summary()
        .filter((t) => t.rows.length)
        .map(reportTable);
      reportNote = "The run's report has no summary table with rows.";
    }
  } catch (e) {
    reportNote = "The report tables saved with this run could not be read: " + (e.message || String(e));
  }
  const sKind = select("Statistics kind", [...networkKinds, ...(surface ? [["region", "2D regions"]] : [])]);
  sKind.append(el("optgroup", { label: "Report tables" }, ...(report.length ? report.map((t, i) => new Option(t.name, "report:" + i)) : [new Option("Report tables", "report")])));
  const sQuery = el("input", { type: "text", ariaLabel: "Statistics query", placeholder: "e.g. max depth > 1 and max head < 100" }),
    sApply = el("button", { type: "button", className: "tb ghost", textContent: "Apply" }),
    sClear = el("button", { type: "button", className: "tb ghost", textContent: "Clear" }),
    sColumn = select("Histogram of", []),
    sBins = el("input", { type: "number", min: 2, max: 50, step: 1, value: 10, ariaLabel: "Histogram bins" }),
    sCanvas = el("canvas", { className: "results-chart", width: 640, height: 220, ariaLabel: "Frequency distribution" });
  // Row selection (V5g, the desktop dashboard's): the map's selected objects are highlighted; a click
  // selects a row's object on the map (Ctrl or ⌘ adds or removes one, Shift a range), replacing the
  // map's selection with this table's picked rows; Zoom to selected closes Results and shows them.
  const objectKey = (kind, id) => kind + "|" + id;
  let mapPicked = new Set((selection?.items() || []).filter((i) => ["node", "link", "subcatchment"].includes(i.kind)).map((i) => objectKey(i.kind, i.id)));
  let rowKeys = [], // the shown statistics rows' objects (null: not an object)
    anchor = -1,
    statsText = "";
  const sZoom = el("button", { type: "button", className: "tb ghost", textContent: "Zoom to selected", disabled: true });
  const itemsOf = (keys) =>
    [...keys].map((k) => {
      const [kind, ...rest] = k.split("|");
      return { kind, id: rest.join("|") };
    });
  sZoom.onclick = () => selection?.zoom(itemsOf(mapPicked));
  const pickedHere = () => rowKeys.filter((k) => k && mapPicked.has(k));
  const sayPicked = () => {
    const n = pickedHere().length;
    sZoom.disabled = !mapPicked.size;
    sBusy(statsText + (n ? " " + n + " selected." : ""));
  };
  function pickRow(i, e) {
    if (!selection) return;
    const key = rowKeys[i],
      here = new Set(pickedHere());
    let next;
    if (e.shiftKey && anchor >= 0) {
      next = e.ctrlKey || e.metaKey ? here : new Set();
      for (let j = Math.min(anchor, i); j <= Math.max(anchor, i); j++) if (rowKeys[j]) next.add(rowKeys[j]);
    } else if (e.ctrlKey || e.metaKey) {
      next = here;
      if (next.has(key)) next.delete(key);
      else next.add(key);
      anchor = i;
    } else {
      next = new Set([key]);
      anchor = i;
    }
    mapPicked = next;
    selection.select(itemsOf(next));
    sTable.mark(next);
    sayPicked();
  }
  const sTable = tableBox(() => "statistics-" + (stats?.name || names[sKind.value]), { onRow: selection ? pickRow : null, more: selection ? [sZoom] : [] });
  let stats = null; // {kind, head?, name?, rows: [{id, …}], columns: [{key, label, units, decimals?, digits?, days?, text?, tip?}], title}
  async function readStats() {
    sTable.show(null);
    stats = null;
    drawHistogram();
    const only = sReads();
    try {
      sBusy("Reading…");
      const kind = sKind.value;
      if (kind === "report") {
        sColumn.replaceChildren();
        return sBusy(reportNote);
      }
      if (kind.startsWith("report:")) {
        // The report's summary table as the engine computed it (V5f).
        const t = report[+kind.slice(7)];
        stats = { kind, head: t.head, name: t.name, rows: t.rows, columns: t.columns, title: "the report's " + t.title + " as the engine computed it, in the model's units" };
      } else if (kind === "region") {
        // The engine's per-cell statistics in the 2D results file, over each region: never a scan of the frames.
        const regions = await surfaceRows("region", true),
          r = await only(readSurface([{ key: "s", type: "stats", regions: regions.map((g) => g.cells) }])),
          s = r.results[0];
        if (s.error) throw new Error(s.error);
        stats = { kind, rows: regions.map((g, k) => ({ id: g.label, ...s.rows[k] })), columns: surfaceStatNames.map(([key, label, units]) => ({ key, label, units })), title: "the engine's statistics in the 2D results file (a region's maximum is its deepest or fastest cell's; its mean depth is the area-weighted mean of its cells'; times in hours since the start)" };
      } else {
        const info = await only(outputInfo()),
          columns = networkStatColumns(kind, info.flowUnits, info.pollutants, info.pollutantUnits),
          variables = [...new Set(columns.flatMap((c) => (c.by ? [c.variable, c.by] : [c.variable])))],
          r = await only(read(variables.map((v) => ({ key: v, kind, variable: v }))));
        const slices = {};
        for (const x of r.slices) if (!x.error) slices[x.key] = x.values;
        stats = {
          kind,
          rows: networkStatRows(r.ids[kind], columns, slices, r.seconds, r.step),
          columns,
          title:
            "flows in " +
            r.flowUnits +
            "; a sample sum adds the stored report samples, not a time integral" +
            (kind === "subcatchment" ? "; the volume and depths hold each report value over the interval ending at it" : "") +
            (columns.some((c) => c.by) ? "; a load integrates flow × concentration over the report samples, each held over the interval ending at it (not the report's totals)" : ""),
        };
      }
      const keep = sColumn.value,
        numeric = stats.columns.filter((c) => !c.text);
      sColumn.replaceChildren(...numeric.map((c) => new Option(c.label, c.key)));
      if (numeric.some((c) => c.key === keep)) sColumn.value = keep;
      sQuery.placeholder = kind === "region" ? "e.g. max depth > 0.1 and time of max depth < 2" : "e.g. " + numeric[0].label.toLowerCase() + " > 1";
      showStats();
    } catch (e) {
      if (e !== stale) sFail(e);
    }
  }
  function showStats() {
    if (!stats) return;
    let test = () => true;
    try {
      test = statQuery(
        sQuery.value,
        stats.columns.filter((c) => !c.text).map((c) => [c.key, c.label]),
      );
    } catch (e) {
      return sBusy(e.message);
    }
    // The desktop's rounding; a report time in days as "d hh:mm"; a text column as it is.
    const rows = stats.rows.filter(test),
      shown = (c, v) => (c.text ? v : !Number.isFinite(v) ? "" : c.days ? elapsedDays(v) : c.decimals !== undefined ? v.toFixed(c.decimals) : v);
    // Each row's object (V5g): a network kind's rows are its objects; a report row says its kind (a System row is none); 2D regions are none.
    rowKeys = rows.map((r) => (stats.kind === "region" ? null : stats.head ? (r.kind ? objectKey(r.kind, r.id) : null) : objectKey(stats.kind, r.id)));
    anchor = -1;
    sTable.show({
      head: [stats.head || names[stats.kind], ...stats.columns.map((c) => c.label + (c.units ? " (" + c.units + ")" : ""))],
      tips: ["", ...stats.columns.map((c) => c.tip || "")],
      rows: rows.map((r) => [r.id, ...stats.columns.map((c) => shown(c, r[c.key]))]),
      keys: rowKeys,
      picked: mapPicked,
    });
    statsText = rows.length + " of " + stats.rows.length + " " + (stats.head ? "rows" : names[stats.kind].toLowerCase() + "s") + " · " + stats.title + ".";
    sayPicked();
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
      T = 20, // the count label's band: the tallest bar stops below it
      B = h - 28,
      bw = (w - L - 10) / counts.length;
    c.fillStyle = bar;
    counts.forEach((n, i) => c.fillRect(L + i * bw + 1, B - ((B - T) * n) / peak, bw - 2, ((B - T) * n) / peak));
    c.fillStyle = ink;
    c.font = "11px system-ui, sans-serif";
    c.fillText("Count (max " + peak + ")", 4, 12);
    c.fillText(fmt(lo), L, h - 10);
    c.textAlign = "right";
    c.fillText(fmt(hi), w - 10, h - 10);
    c.textAlign = "left";
  }
  sKind.onchange = readStats;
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
    el("div", { className: "results-controls" }, field("Kind", sKind), field("Query", el("div", { className: "results-query" }, sQuery, sApply, sClear))),
    sTable.node,
    el("div", { className: "results-controls" }, field("Histogram of", sColumn), field("Bins", sBins)),
    sCanvas,
  );

  // ---- Scatter: two series against each other over the report times (the 1-v-1 plot).
  const pBusy = busyOf("scatter"),
    pFail = failOf("scatter");
  const axis = (name) => {
    const kind = select(name + " kind", [...networkKinds, ...(surface ? [["cell", "2D cell"]] : [])]),
      id = el("input", { type: "text", ariaLabel: name + " object", placeholder: "an ID" }),
      variable = select(name + " variable", []);
    const list = el("datalist", { id: "results-" + name.toLowerCase() });
    id.setAttribute("list", list.id);
    const refresh = async () => {
      const cell = kind.value === "cell";
      id.placeholder = cell ? "a cell number" : "an ID";
      const vars = cell ? (await surfaceInfo()).variables.map((v) => [v[0], surfaceLabel(v)]) : await networkVars(kind.value);
      variable.replaceChildren(...vars.map(([v, l]) => new Option(l, v)));
      list.replaceChildren(...(cell ? [...new Set(surface.cells)].map(String) : ids[kind.value] || []).map((x) => new Option(x)));
    };
    kind.onchange = async () => {
      try {
        await refresh();
      } catch (e) {
        return pFail(e);
      }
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
    const pick = (a, key) => {
      const kind = a.kind.value,
        text = a.id.value.trim();
      if (kind !== "cell") return { key, kind, id: (ids[kind] || []).find((x) => x.toUpperCase() === text.toUpperCase()), variable: a.variable.value };
      return { key, kind, id: /^\d+$/.test(text) ? text : undefined, variable: a.variable.value };
    };
    const x = pick(X, "x"),
      y = pick(Y, "y");
    drawScatter(null);
    const only = pReads();
    if (!x.id || !y.id) return (fitText.textContent = "Name an object of the model (or a cell number) for X and for Y.");
    try {
      pBusy("Reading…");
      // Network series from the binary output, 2D cells from the 2D results file; paired at the report times they share.
      const got = {},
        net = [x, y].filter((a) => a.kind !== "cell"),
        cells = [x, y].filter((a) => a.kind === "cell");
      if (net.length) {
        const r = await only(readSeries(net.map(({ key, kind, id, variable }) => ({ key, kind, id, variable }))));
        for (const s of r.series) {
          if (s.error) throw new Error(s.error);
          const a = net.find((n) => n.key === s.key);
          got[s.key] = { start: r.start, seconds: r.seconds, values: s.values, label: a.id + " · " + label(a.kind, a.variable, r) };
        }
      }
      if (cells.length) {
        const r = await only(readSurface(cells.map(({ key, id, variable }) => ({ key, type: "cells", variable, cells: [+id] }))));
        for (const s of r.results) {
          if (s.error) throw new Error(s.error);
          const a = cells.find((n) => n.key === s.key);
          got[s.key] = { start: r.start, seconds: r.seconds, values: Array.from(s.values), label: "Cell " + a.id + " · " + surfaceLabel(r.variables.find(([v]) => v === a.variable)) };
        }
      }
      const pair = pairByTime(got.x, got.y);
      drawScatter({ ...pair, xl: got.x.label, yl: got.y.label });
      pBusy("");
    } catch (e) {
      if (e !== stale) pFail(e);
    }
  }
  function drawScatter(d) {
    const c = pCanvas.getContext("2d"),
      w = pCanvas.width,
      h = pCanvas.height;
    c.clearRect(0, 0, w, h);
    fitText.textContent = "";
    if (!d) return;
    const f = fitLine(d.xs, d.ys);
    if (!f) return (fitText.textContent = "Fewer than two report times with both values: no line.");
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
      L = 72,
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
    for (const t of niceTicks(y0, y1, 5)) c.fillText(fmt(t), 20, py(t) + 4); // right of the axis title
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
    c.strokeStyle = ink;
    c.lineWidth = 1.5;
    // The fitted line inside the plot's frame only (a steep line would cross the axes' labels).
    c.save();
    c.beginPath();
    c.rect(L, T, R - L, B - T);
    c.clip();
    c.beginPath();
    c.moveTo(px(x0), py(f.a + f.b * x0));
    c.lineTo(px(x1), py(f.a + f.b * x1));
    c.stroke();
    c.restore();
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
      shownTab = key;
      status.textContent = said[key];
      if (!started.has(key)) {
        started.add(key);
        if (key === "statistics") readStats();
        if (key === "scatter") fitText.textContent = "Name an object for X and for Y.";
      }
    };
    tabs.append(b);
  }
  const close = el("button", { type: "button", className: "primary", textContent: "Close" });
  close.onclick = onClose;
  started.add("table");
  readTable();
  return el("div", { className: "record-editor results-editor" }, tabs, tablePane, statsPane, scatterPane, status, el("div", { className: "record-actions" }, close));
}
