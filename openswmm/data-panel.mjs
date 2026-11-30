/**
 * The Data panel (interaction phase O1a), as the desktop's Data plugin preview panel (openswmm.gui.data
 * PreviewPanel.cpp) for USGS monitoring sites: Preview lists the sites in the map's view (drawn on the
 * map), a filter narrows the list, the checked rows are the selection; a measurement, daily values or
 * continuous measurements and an inclusive period (fitted to the selection's published record) say
 * what to download; Download selected observations reads every selected site's values (checked as the
 * desktop checks them) and hands the desktop's files (one CSV per site, timeseries-import.json) to the
 * project. The service is usgs.mjs; this view keeps the panel's state.
 */
import { measurements, isParameterCode, fetchSites, fetchPeriod, fetchValues, downloadFiles, checkRequest, fitPeriod, defaultPeriod, MAX_RECORD_SITES } from "./usgs.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const SHOWN = 1000;

/**
 * @param {object} o
 * @param {HTMLElement} o.container
 * @param {typeof fetch} o.fetchImpl
 * @param {() => number[]} o.area the map's view as [west, south, east, north] (throws when the model has no geographic reference)
 * @param {(sites: Array, selected: Set<string>) => void} o.onSites the preview's sites, for the map
 * @param {(files: Object<string,string>, descriptor: object, count: number) => string} o.onDownload saves the files; returns where
 */
export function dataPanel({ container, fetchImpl, area, onSites, onDownload }) {
  let sites = [],
    selected = new Set(),
    previewed = null, // the [west, south, east, north] the sites came from
    controller = null,
    periodSeq = 0;
  const status = el("p", { className: "hint", role: "status", textContent: "Preview the USGS monitoring sites in the map's view, then check the sites to download." });
  const preview = el("button", { type: "button", className: "tb", textContent: "Preview" }),
    clear = el("button", { type: "button", className: "tb ghost", textContent: "Clear preview", title: "Remove the preview's sites and rows. Downloaded observations are kept." }),
    cancel = el("button", { type: "button", className: "tb ghost", textContent: "Cancel", disabled: true });
  const filter = el("input", { type: "search", placeholder: "Find sites…", ariaLabel: "Find sites" });
  const all = el("button", { type: "button", className: "tb ghost", textContent: "Check all shown" }),
    none = el("button", { type: "button", className: "tb ghost", textContent: "Check none" });
  const body = el("tbody"),
    count = el("p", { className: "hint" });
  const measure = el("select", { ariaLabel: "Measurement" });
  for (const [code, label] of measurements) measure.add(new Option(label, code));
  measure.add(new Option("Another parameter code…", "other"));
  const code = el("input", { type: "text", inputMode: "numeric", maxLength: 5, placeholder: "5-digit code", ariaLabel: "USGS parameter code", hidden: true });
  const values = el("select", { ariaLabel: "Values" });
  values.add(new Option("Daily values", "daily"));
  values.add(new Option("Continuous measurements", "continuous"));
  const start = defaultPeriod(),
    from = el("input", { type: "date", value: start.from, ariaLabel: "Period from" }),
    to = el("input", { type: "date", value: start.to, ariaLabel: "Period to" });
  const record = el("p", { className: "hint" });
  const download = el("button", { type: "button", className: "tb primary", textContent: "Download selected observations", disabled: true });

  const parameter = () => (measure.value === "other" ? code.value.trim() : measure.value);
  const daily = () => values.value === "daily";
  const busy = (on) => {
    for (const b of [preview, clear, download, all, none]) b.disabled = on;
    cancel.disabled = !on;
    if (!on) download.disabled = !selected.size;
  };
  const shown = () => {
    const q = filter.value.trim().toUpperCase();
    return q ? sites.filter((s) => [s.title, s.id, s.type].some((t) => t.toUpperCase().includes(q))) : sites;
  };
  const render = () => {
    const rows = shown();
    body.replaceChildren(
      ...rows.slice(0, SHOWN).map((s) => {
        const box = el("input", { type: "checkbox", checked: selected.has(s.id), ariaLabel: "Download " + s.id });
        box.onchange = () => {
          if (box.checked) selected.add(s.id);
          else selected.delete(s.id);
          changed();
        };
        return el("tr", {}, el("td", {}, box), el("td", { textContent: s.title }), el("td", { textContent: s.id }), el("td", { textContent: s.type }));
      }),
    );
    count.textContent = sites.length ? rows.length + " of " + sites.length + " site" + (sites.length === 1 ? "" : "s") + " shown, " + selected.size + " checked." + (rows.length > SHOWN ? " The first " + SHOWN + " are listed; narrow the filter." : "") : "";
  };
  const changed = () => {
    render();
    download.disabled = !selected.size || !cancel.disabled;
    onSites(sites, selected);
    lookupPeriod();
  };
  // The published record of the measurement at the checked sites (at most 500), as the desktop's.
  let periodTimer = 0;
  const lookupPeriod = () => {
    clearTimeout(periodTimer);
    const seq = ++periodSeq,
      ids = sites.filter((s) => selected.has(s.id)).map((s) => s.id);
    for (const d of [from, to]) d.min = d.max = "";
    if (!ids.length || !isParameterCode(parameter())) return void (record.textContent = "");
    if (ids.length > MAX_RECORD_SITES) return void (record.textContent = "Select at most " + MAX_RECORD_SITES + " sites to check their published record.");
    record.textContent = "Checking the published record…";
    periodTimer = setTimeout(async () => {
      try {
        const period = await fetchPeriod(fetchImpl, ids, parameter(), daily());
        if (seq !== periodSeq) return;
        if (!period.sites.length) return void (record.textContent = "No " + (daily() ? "daily values" : "continuous measurements") + " are published for this measurement at the checked sites.");
        const fitted = fitPeriod(period, from.value, to.value);
        for (const d of [from, to]) [d.min, d.max] = [period.begin, period.end];
        [from.value, to.value] = [fitted.from, fitted.to];
        record.textContent = "Published record: " + period.begin + " to " + period.end + " (" + period.sites.length + " of " + ids.length + " checked sites).";
      } catch (e) {
        if (seq === periodSeq) record.textContent = "Published record unknown: " + (e.message || e);
      }
    }, 400);
  };

  preview.onclick = async () => {
    let box;
    try {
      box = area();
    } catch (e) {
      return void (status.textContent = e.message || String(e));
    }
    controller = new AbortController();
    busy(true);
    status.textContent = "Reading the USGS sites in the map's view…";
    try {
      const r = await fetchSites(fetchImpl, box, { signal: controller.signal });
      sites = r.sites;
      previewed = box;
      selected = new Set();
      filter.value = "";
      status.textContent = sites.length ? sites.length + " USGS site" + (sites.length === 1 ? "" : "s") + " in the map's view" + (r.truncated ? " (the first " + sites.length + "; zoom in for the rest)." : ".") : "No USGS sites in the map's view.";
    } catch (e) {
      status.textContent = e.name === "AbortError" ? "Canceled." : e.message || String(e);
    } finally {
      controller = null;
      busy(false);
      changed();
    }
  };
  clear.onclick = () => {
    sites = [];
    previewed = null;
    selected = new Set();
    status.textContent = "Preview cleared. Downloaded observations are kept.";
    changed();
  };
  cancel.onclick = () => controller?.abort();
  filter.oninput = render;
  all.onclick = () => {
    for (const s of shown()) selected.add(s.id);
    changed();
  };
  none.onclick = () => {
    selected.clear();
    changed();
  };
  measure.onchange = () => {
    code.hidden = measure.value !== "other";
    lookupPeriod();
  };
  code.oninput = lookupPeriod;
  values.onchange = lookupPeriod;

  download.onclick = async () => {
    const request = { code: parameter(), daily: daily(), from: from.value, to: to.value };
    const problem = checkRequest(request);
    if (problem) return void (status.textContent = problem);
    const chosen = sites.filter((s) => selected.has(s.id));
    controller = new AbortController();
    busy(true);
    const results = [];
    try {
      for (const [k, site] of chosen.entries()) {
        status.textContent = "Downloading " + site.title + " (" + (k + 1) + " of " + chosen.length + ")…";
        results.push({ site, records: await fetchValues(fetchImpl, site.id, request, { signal: controller.signal }) });
      }
      const { files, descriptor, count: n } = downloadFiles({ datasetId: crypto.randomUUID(), request: { ...request, area: previewed && { bbox: previewed, crs: "EPSG:4326" } }, results });
      const empty = results.filter((r) => !r.records.length).length;
      if (!n) status.textContent = "No observations were available for this measurement and period.";
      else status.textContent = "Saved " + n.toLocaleString() + " observation" + (n === 1 ? "" : "s") + " in " + onDownload(files, descriptor, n) + (empty ? " (" + empty + " site" + (empty === 1 ? " has" : "s have") + " none in this period)." : ".");
    } catch (e) {
      status.textContent = e.name === "AbortError" ? "Download canceled. Nothing was saved." : (e.message || String(e)) + " Nothing was saved.";
    } finally {
      controller = null;
      busy(false);
    }
  };

  container.replaceChildren(
    el(
      "div",
      { className: "data-panel" },
      el("p", { className: "hint", textContent: "USGS monitoring sites in the map's current view (USGS Water Data)." }),
      el("div", { className: "actions" }, preview, clear, cancel),
      filter,
      el("div", { className: "actions" }, all, none),
      el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["", "Name", "ID", "Type"].map((h) => el("th", { textContent: h })))), body)),
      count,
      el("label", { className: "prop" }, el("span", { textContent: "Measurement" }), measure),
      code,
      el("label", { className: "prop" }, el("span", { textContent: "Values" }), values),
      el("label", { className: "prop" }, el("span", { textContent: "Period from (inclusive)" }), from),
      el("label", { className: "prop" }, el("span", { textContent: "Period to (inclusive)" }), to),
      record,
      download,
      status,
    ),
  );
  return {
    /** The preview's sites and the checked ones (for tests and the map). */
    state: () => ({ sites, selected: [...selected] }),
  };
}
