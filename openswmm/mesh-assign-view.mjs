/**
 * The Assign 2D Cell Data dialog (interaction phases R2a/R2b), as the desktop's: numeric targets (one
 * or several, a parameter and a band each; scale, offset) or the classified infiltration lookup (key
 * band(s) → complete infiltration rows; the desktop's CSV loaded and saved; per-cell rows or region
 * defaults, cells inheriting their row left alone), the raster, how cells are sampled, all cells or
 * the selected ones; Preview lists the changes and the counts; Apply writes them (one edit). The session
 * samples (mesh-assign.mjs).
 */
import { methodTokens, destTokens, parseLookupCsv, lookupCsv } from "./mesh-assign.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control) => el("label", { className: "prop" }, el("span", { textContent: label }), control);
const num = (v) => (v === "" || v === null ? "—" : String(+Number(v).toPrecision(10)));

/**
 * @param {object} o
 * @param {Array<[string, string, number]>} o.rasters [id, name, band count]
 * @param {Array<[string, string]>} o.fields [path, label]
 * @param {Array<[string, string]>} o.samplings mesh-assign.mjs samplings
 * @param {number} o.selected cells selected on the map
 * @param {(options) => Promise<object>} o.onPreview
 * @param {(options) => Promise<object>} o.onApply
 * @param {() => void} o.onCancel
 * @param {(name: string, text: string) => void} o.onSaveCsv
 */
export function meshAssignView({ rasters, fields, samplings, selected, onPreview, onApply, onCancel, onSaveCsv }) {
  const group = Math.random().toString(36).slice(2, 8);
  const mode = el("select", { ariaLabel: "Mapping mode" });
  mode.add(new Option("Single numeric target", "single"));
  mode.add(new Option("Multiple numeric targets", "multi"));
  mode.add(new Option("Classified infiltration lookup", "lookup"));
  const source = el("select", { ariaLabel: "Raster" });
  for (const [id, name] of rasters) source.add(new Option(name, id));
  const bands = () => rasters.find(([id]) => id === source.value)?.[2] ?? 1;
  // Target rows: a parameter and a band each.
  const targets = el("tbody");
  const addTarget = (path) => {
    const p = el("select", { ariaLabel: "Parameter" });
    for (const [k, label] of fields) p.add(new Option(label, k));
    if (path) p.value = path;
    const b = el("input", { type: "number", min: 1, max: bands(), step: 1, value: 1, ariaLabel: "Band" });
    const tr = el("tr", {}, el("td", {}, p), el("td", {}, b));
    for (const c of [p, b]) c.addEventListener("change", invalidate);
    targets.append(tr);
    invalidate();
  };
  const add = el("button", { type: "button", className: "tb ghost", textContent: "Add" }),
    remove = el("button", { type: "button", className: "tb ghost", textContent: "Remove" });
  add.onclick = () => addTarget(fields.find(([k]) => ![...targets.querySelectorAll("select")].some((s) => s.value === k))?.[0]);
  remove.onclick = () => {
    if (targets.children.length > 1) targets.lastElementChild.remove();
    invalidate();
  };
  const targetBox = el("div", {}, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, el("th", { textContent: "Parameter" }), el("th", { textContent: "Band" }))), targets), el("div", { className: "actions" }, add, remove));
  const scale = el("input", { type: "number", step: "any", value: 1, ariaLabel: "Scale", title: "The sampled value is multiplied by this before assignment." }),
    offset = el("input", { type: "number", step: "any", value: 0, ariaLabel: "Offset", title: "Added after scaling." });
  const sampling = el("select", { ariaLabel: "Sampling" });
  const fillSampling = () => {
    const keep = sampling.value,
      keys = mode.value === "lookup";
    sampling.replaceChildren(...samplings.filter(([k]) => !keys || k === "centroid" || k === "majority").map(([k, label]) => new Option(label, k)));
    sampling.value = [...sampling.options].some((o) => o.value === keep) ? keep : keys ? "majority" : "centroid";
  };
  fillSampling();
  function radio(value, label, checked, disabled = false, prefix = "scope-") {
    const input = el("input", { type: "radio", name: prefix + group, value, checked, disabled, ariaLabel: label });
    return [input, el("label", { className: "check" }, input, el("span", { textContent: label }))];
  }
  // ---- the classified infiltration lookup (R2b) ----
  const keyBand = el("input", { type: "number", min: 1, step: 1, value: 1, ariaLabel: "Key band" }),
    twoKey = el("input", { type: "checkbox", ariaLabel: "Second key" }),
    key2Band = el("input", { type: "number", min: 1, step: 1, value: 2, ariaLabel: "Second key band" });
  const lookupBody = el("tbody"),
    lookupHead = el("tr", {}, ...["Key", "Key 2", "Method", "P1", "P2", "P3", "P4", "P5", "Destination"].map((h) => el("th", { textContent: h })));
  const lookupRow = (e = { key1: "", key2: "", row: { method: 5, params: [0, 0, 0, 0, 0], dest: 0 } }) => {
    const k1 = el("input", { type: "text", value: e.key1, ariaLabel: "Key" }),
      k2 = el("input", { type: "text", value: e.key2, ariaLabel: "Key 2" }),
      method = el("select", { ariaLabel: "Method" });
    methodTokens.forEach((m, i) => method.add(new Option(m, i)));
    method.value = String(e.row.method);
    const params = e.row.params.map((p, k) => el("input", { type: "number", step: "any", value: p, ariaLabel: "P" + (k + 1) }));
    const dest = el("select", { ariaLabel: "Destination" });
    destTokens.forEach((d, i) => dest.add(new Option(d, i)));
    dest.value = String(e.row.dest);
    const tr = el("tr", {}, el("td", {}, k1), el("td", { className: "key2" }, k2), el("td", {}, method), ...params.map((p) => el("td", {}, p)), el("td", {}, dest));
    tr.read = () => ({ key1: k1.value.trim(), key2: k2.value.trim(), row: { method: Number(method.value), params: params.map((p) => Number(p.value) || 0), dest: Number(dest.value) } });
    for (const c of [k1, k2, method, dest, ...params]) c.addEventListener("change", invalidate);
    lookupBody.append(tr);
  };
  const lookupTable = () => {
    const rows = [...lookupBody.children].map((tr) => tr.read()).filter((e) => e.key1);
    return { name: "", key1Label: "", key2Label: "", twoKey: twoKey.checked, entries: rows.filter((e) => e.key1 !== "*"), fallback: rows.find((e) => e.key1 === "*")?.row ?? null };
  };
  const showKey2 = () => {
    key2Band.disabled = !twoKey.checked;
    for (const td of lookupBody.querySelectorAll("td.key2")) td.hidden = !twoKey.checked;
    lookupHead.children[1].hidden = !twoKey.checked;
  };
  const addRow = el("button", { type: "button", className: "tb ghost", textContent: "Add Row" }),
    delRow = el("button", { type: "button", className: "tb ghost", textContent: "Remove Row" }),
    loadCsv = el("button", { type: "button", className: "tb ghost", textContent: "Load CSV…", title: "Load an agency standard lookup table." }),
    saveCsv = el("button", { type: "button", className: "tb ghost", textContent: "Save CSV…" }),
    csvFile = el("input", { type: "file", accept: ".csv,text/csv", hidden: true });
  addRow.onclick = () => {
    lookupRow();
    showKey2();
    invalidate();
  };
  delRow.onclick = () => {
    lookupBody.lastElementChild?.remove();
    invalidate();
  };
  loadCsv.onclick = () => csvFile.click();
  csvFile.onchange = async () => {
    const f = csvFile.files[0];
    csvFile.value = "";
    if (!f) return;
    const t = parseLookupCsv(await f.text());
    lookupBody.replaceChildren();
    twoKey.checked = t.twoKey;
    if (t.fallback) lookupRow({ key1: "*", key2: t.twoKey ? "*" : "", row: t.fallback });
    t.entries.forEach((e) => lookupRow(e));
    showKey2();
    invalidate();
    status.textContent = "Loaded " + (t.entries.length + (t.fallback ? 1 : 0)) + " lookup row(s) from " + f.name + ".";
  };
  saveCsv.onclick = () => onSaveCsv?.("infiltration-lookup.csv", lookupCsv(lookupTable()));
  twoKey.onchange = () => {
    showKey2();
    invalidate();
  };
  const [writeCells, writeCellsRow] = radio("cells", "Per-cell overrides", true, false, "write-"),
    [writeTag, writeTagRow] = radio("tag", "Region defaults (by tag)", false, false, "write-");
  const keepInherited = el("input", { type: "checkbox", checked: true, ariaLabel: "Leave cells that already inherit these values unchanged" });
  for (const w of [writeCells, writeTag]) w.addEventListener("change", () => (keepInherited.disabled = !writeCells.checked));
  const lookupBox = el(
    "div",
    {},
    el(
      "fieldset",
      {},
      el("legend", { textContent: "Classified infiltration lookup" }),
      row("Key band", keyBand),
      el("label", { className: "check" }, twoKey, el("span", { textContent: "Second key (e.g. Curve Number by landuse × hydrologic soil group)" })),
      row("Second key band", key2Band),
      el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, lookupHead), lookupBody)),
      el("p", { className: "hint", textContent: "Each row maps a key value to a complete infiltration row: method, its positional parameters (in project units, exactly as in [INFILTRATION]) and destination. A row keyed * is the fallback applied to keys the table does not list." }),
      el("div", { className: "actions" }, addRow, delRow, loadCsv, saveCsv),
      csvFile,
    ),
    el("fieldset", {}, el("legend", { textContent: "Write as" }), writeCellsRow, writeTagRow, el("label", { className: "check" }, keepInherited, el("span", { textContent: "Leave cells that already inherit these values unchanged" }))),
  );
  for (const c of [keyBand, key2Band, keepInherited, writeCells, writeTag]) c.addEventListener("change", invalidate);
  const [allInput, allRow] = radio("all", "All cells", true),
    [, selRow] = radio("selected", "Selected cells (" + selected + ")", false, !selected);
  const body = el("tbody"),
    head = el("tr", {}, ...["Cell", "Parameter", "Before", "After"].map((h) => el("th", { textContent: h })));
  const scaleRow = row("Scale", scale),
    offsetRow = row("Offset", offset);
  const status = el("p", { className: "hint", role: "status", textContent: "Choose a source, then Preview." });
  const preview = el("button", { type: "button", textContent: "Preview" }),
    apply = el("button", { type: "button", className: "primary", textContent: "Apply", disabled: true }),
    cancel = el("button", { type: "button", textContent: "Close" });
  function invalidate() {
    apply.disabled = true;
    body.replaceChildren();
    status.textContent = "Choose a source, then Preview.";
  }
  const syncMode = () => {
    const lookup = mode.value === "lookup";
    while (mode.value === "single" && targets.children.length > 1) targets.lastElementChild.remove();
    add.hidden = remove.hidden = mode.value !== "multi";
    targetBox.hidden = scaleRow.hidden = offsetRow.hidden = lookup;
    lookupBox.hidden = !lookup;
    fillSampling();
    invalidate();
  };
  mode.onchange = syncMode;
  source.onchange = () => {
    for (const b of targets.querySelectorAll("input")) b.max = bands();
    invalidate();
  };
  for (const c of [scale, offset, sampling, allInput, selRow.querySelector("input")]) c.addEventListener("change", invalidate);
  const options = () => ({
    mode: mode.value === "lookup" ? "lookup" : "numeric",
    keyBand: Number(keyBand.value),
    key2Band: twoKey.checked ? Number(key2Band.value) : null,
    table: lookupTable(),
    writeAs: writeCells.checked ? "cells" : "tag",
    keepInherited: keepInherited.checked,
    rasterId: source.value,
    targets: [...targets.children].map((tr) => ({ path: tr.querySelector("select").value, band: Number(tr.querySelector("input").value) })),
    scale: Number(scale.value),
    offset: Number(offset.value),
    sampling: sampling.value,
    selected: !allInput.checked,
  });
  preview.onclick = async () => {
    if (!rasters.length) return void (status.textContent = "Add a raster layer first (File › Add raster layer…).");
    preview.disabled = true;
    status.textContent = "Sampling…";
    try {
      const plan = await onPreview(options());
      if (plan.error) return void (status.textContent = plan.error);
      if (mode.value === "lookup") {
        head.replaceChildren(...["Cell / region", "Key", "Infiltration row"].map((h) => el("th", { textContent: h })));
        body.replaceChildren(...plan.rows.map((r) => el("tr", {}, el("td", { textContent: r.target }), el("td", { textContent: r.key }), el("td", { textContent: r.row }))));
        status.textContent = plan.changes.toLocaleString() + " " + (plan.writeAs === "tag" ? "region default" : "cell") + " row" + (plan.changes === 1 ? "" : "s") + " will change. Skipped: " + plan.noData + " NoData / outside; " + plan.unmatched + " key(s) the table does not list" + (plan.writeAs === "tag" ? "; " + plan.unmatchedTags + " key(s) naming no region tag" : "; " + plan.inherited + " cell(s) already inheriting their row") + ". Apply creates one Undo operation.";
        apply.disabled = !plan.changes;
        return;
      }
      head.replaceChildren(...["Cell", "Parameter", "Before", "After"].map((h) => el("th", { textContent: h })));
      body.replaceChildren(...plan.rows.map((r) => el("tr", {}, el("td", { textContent: String(r.cell) }), el("td", { textContent: r.parameter }), el("td", { textContent: num(r.before) }), el("td", { textContent: num(r.after) }))));
      status.textContent = plan.changes.toLocaleString() + " value" + (plan.changes === 1 ? "" : "s") + " will change over " + plan.scanned.toLocaleString() + " cell" + (plan.scanned === 1 ? "" : "s") + "; " + plan.noData.toLocaleString() + " sample" + (plan.noData === 1 ? "" : "s") + " NoData or outside the raster (left as they are). " + (plan.rows.length < plan.changes ? "The first " + plan.rows.length + " are shown. " : "") + "Apply creates one Undo operation.";
      apply.disabled = !plan.changes;
    } catch (e) {
      status.textContent = e.message || String(e);
    } finally {
      preview.disabled = false;
    }
  };
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      await onApply(options());
    } catch (e) {
      status.textContent = e.message || String(e);
    }
  };
  cancel.onclick = onCancel;
  addTarget(fields[0]?.[0]);
  lookupRow({ key1: "*", key2: "*", row: { method: 0, params: [3, 0.5, 4, 7, 0], dest: 0 } });
  showKey2();
  syncMode();
  return el(
    "div",
    { className: "record-editor mesh-assign" },
    el("p", { className: "hint", textContent: "Cell parameters from a raster layer: each sampled at the cell's centroid or over its footprint, then scaled and offset. A cell whose sample is NoData or outside the raster keeps its value." }),
    row("Mapping mode", mode),
    targetBox,
    row("Raster", source),
    scaleRow,
    offsetRow,
    lookupBox,
    row("Sampling", sampling),
    el("fieldset", {}, el("legend", { textContent: "Apply to" }), allRow, selRow),
    el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, head), body)),
    status,
    el("div", { className: "actions end" }, cancel, preview, apply),
  );
}
