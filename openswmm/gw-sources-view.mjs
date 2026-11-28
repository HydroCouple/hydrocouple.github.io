/**
 * The groundwater sources dialog (interaction phase E3d-8), as the desktop's Sources tab: a row per
 * source (name, where, tag or cell, x and y for a point, flow or a flow series, scale) and, for the
 * source picked, its species terms (species, concentration or mass rate, value or a series). The rows
 * are edited here and sent whole to `onSave`, which resolves when the model took them (gw-sources.mjs
 * checks them as the desktop does) or rejects with the reasons.
 */
import { sourceScopes } from "./gw-sources.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const select = (label, options, value) => {
  const s = el("select", { ariaLabel: label });
  for (const [v, t] of options) s.add(new Option(t, v));
  s.value = value ?? "";
  return s;
};

/**
 * @param {{rows: object[], species: [string, string][], series: string[], tags: string[], cells: number}} data
 * @param {{onSave: (rows: object[]) => Promise<void>, onCancel: () => void}} o
 */
export function gwSourcesView(data, { onSave, onCancel }) {
  const work = data.rows.map((r) => ({ ...r, terms: r.terms.map((t) => ({ ...t })) }));
  let picked = work.length ? 0 : -1;
  const listId = "gw-source-tags-" + Math.random().toString(36).slice(2, 8);
  const seriesOptions = [["", "—"], ...data.series.map((s) => [s, s])];
  const sources = el("tbody"),
    terms = el("tbody"),
    termsTitle = el("h4", { className: "group-title" }),
    termsBox = el("div", {});
  const message = el("p", { className: "hint record-message", role: "status" });
  const num = (v) => (v === "" ? "" : Number(v));

  const renderSources = () =>
    sources.replaceChildren(
      ...work.map((r, i) => {
        const n = i + 1;
        const name = el("input", { value: r.name, ariaLabel: "Name of source " + n, size: 10 });
        name.onchange = () => {
          r.name = name.value;
          renderTerms();
        };
        const where = select("Where source " + n + " is", Object.entries(sourceScopes), r.scope);
        const target = el("input", { value: r.target, ariaLabel: "Tag or cell of source " + n, size: 8, placeholder: r.scope === "CELL" ? "1–" + data.cells : r.scope === "TAG" ? "tag" : "" });
        target.setAttribute("list", listId);
        target.disabled = r.scope === "GLOBAL" || r.scope === "XY";
        if (r.scope === "XY") {
          target.value = r.cell ? "cell " + r.cell : "—";
          target.title = "A point lands in its nearest cell when it is saved.";
        }
        target.onchange = () => (r.target = target.value);
        const x = el("input", { type: "number", step: "any", value: r.x, ariaLabel: "x of source " + n, disabled: r.scope !== "XY" }),
          y = el("input", { type: "number", step: "any", value: r.y, ariaLabel: "y of source " + n, disabled: r.scope !== "XY" });
        x.onchange = () => (r.x = num(x.value));
        y.onchange = () => (r.y = num(y.value));
        const flow = el("input", { type: "number", step: "any", value: r.flow, ariaLabel: "Flow of source " + n, disabled: !!r.series, title: "Total flow in m³/s; a positive flow injects water" });
        flow.onchange = () => (r.flow = num(flow.value));
        const series = select("Flow series of source " + n, seriesOptions, r.series);
        series.onchange = () => {
          r.series = series.value;
          if (r.series) r.flow = "";
          renderSources();
        };
        const scale = el("input", { type: "number", step: "any", min: 0, value: r.scale, ariaLabel: "Scale of source " + n, title: "Multiplies the flow and the mass terms (not the concentrations)" });
        scale.onchange = () => (r.scale = num(scale.value));
        where.onchange = () => {
          r.scope = where.value;
          r.target = r.scope === "CELL" ? "1" : "";
          if (r.scope !== "XY") [r.x, r.y, r.cell] = ["", "", null];
          renderSources();
        };
        const pick = el("button", { type: "button", className: "tb ghost", textContent: "Terms (" + r.terms.length + ")", ariaLabel: "Species terms of source " + n });
        pick.onclick = () => {
          picked = i;
          renderSources();
          renderTerms();
        };
        const drop = el("button", { type: "button", className: "tb ghost", textContent: "Remove", ariaLabel: "Remove source " + n });
        drop.onclick = () => {
          work.splice(i, 1);
          if (picked >= work.length) picked = work.length - 1;
          renderSources();
          renderTerms();
        };
        const row = el("tr", {}, ...[name, where, target, x, y, flow, series, scale, pick, drop].map((c) => el("td", {}, c)));
        if (i === picked) row.className = "picked";
        return row;
      }),
    );
  const renderTerms = () => {
    const r = work[picked];
    termsBox.hidden = !r;
    if (!r) return;
    termsTitle.textContent = "Species terms of " + (r.name || "source " + (picked + 1));
    terms.replaceChildren(
      ...r.terms.map((t, k) => {
        const n = k + 1;
        const sp = select("Species of term " + n, [["", "— choose —"], ...data.species], t.species);
        sp.onchange = () => (t.species = sp.value);
        const kind = select("Kind of term " + n, [
          ["CONC", "Concentration"],
          ["MASS", "Mass rate"],
        ], t.kind);
        kind.onchange = () => (t.kind = kind.value);
        const value = el("input", { type: "number", step: "any", value: t.value, ariaLabel: "Value of term " + n, disabled: !!t.series });
        value.onchange = () => (t.value = num(value.value));
        const series = select("Series of term " + n, seriesOptions, t.series);
        series.onchange = () => {
          t.series = series.value;
          if (t.series) t.value = "";
          renderTerms();
        };
        const drop = el("button", { type: "button", className: "tb ghost", textContent: "Remove", ariaLabel: "Remove term " + n });
        drop.onclick = () => {
          r.terms.splice(k, 1);
          renderTerms();
          renderSources();
        };
        return el("tr", {}, ...[sp, kind, value, series, drop].map((c) => el("td", {}, c)));
      }),
    );
  };
  const addSource = el("button", { type: "button", className: "tb ghost", textContent: "Add source" });
  addSource.onclick = () => {
    let k = work.length + 1;
    while (work.some((r) => String(r.name).toUpperCase() === "SOURCE" + k)) k++;
    work.push({ name: "Source" + k, scope: "CELL", target: "1", x: "", y: "", cell: null, flow: 0, series: "", scale: 1, terms: [] });
    picked = work.length - 1;
    renderSources();
    renderTerms();
  };
  const addTerm = el("button", { type: "button", className: "tb ghost", textContent: "Add term" });
  addTerm.onclick = () => {
    const r = work[picked];
    if (!r) return;
    const free = data.species.find(([v]) => !r.terms.some((t) => String(t.species).toUpperCase() === v.toUpperCase()));
    r.terms.push({ species: free ? free[0] : "", kind: "CONC", value: 0, series: "" });
    renderTerms();
    renderSources();
  };
  termsBox.append(
    termsTitle,
    el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["Species", "Kind", "Value", "Series", ""].map((h) => el("th", { textContent: h })))), terms),
    data.species.length ? addTerm : el("p", { className: "hint", textContent: "The model has no species to add (pollutants, reaction species, water age or temperature)." }),
  );
  renderSources();
  renderTerms();
  const save = el("button", { type: "button", className: "primary", textContent: "Save to model" });
  const cancel = el("button", { type: "button", textContent: "Cancel" });
  cancel.onclick = onCancel;
  save.onclick = async () => {
    try {
      await onSave(work);
    } catch (e) {
      message.textContent = e.message || String(e);
    }
  };
  return el(
    "div",
    { className: "record-editor scoped-table gw-sources" },
    el(
      "div",
      { className: "scoped-scroll" },
      el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["Name", "Where", "Tag / cell", "x", "y", "Flow (m³/s)", "Flow series", "Scale", "", ""].map((h) => el("th", { textContent: h })))), sources),
    ),
    el("datalist", { id: listId }, ...data.tags.map((t) => el("option", { value: t }))),
    addSource,
    termsBox,
    el("p", { className: "hint", textContent: "Groundwater sources ([GW_SOURCES]): all active cells or a tag's cells share the flow by area; a point lands in its nearest cell. A positive flow injects water (m³/s); the scale multiplies the flow and the mass rates. A concentration term gives the injected water's concentration; a mass rate adds mass directly." }),
    message,
    el("div", { className: "actions end" }, cancel, save),
  );
}
