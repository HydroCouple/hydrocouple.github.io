/**
 * The Assign spatial values dialog (interaction phase R3a), as the desktop's groundwaterassigndialog.cpp:
 * the target (aquifer properties) and its units, the scope (the map's selection when the dialog opened,
 * the cell it was opened from, all cells, a mesh tag, cell numbers or a POLYGON in the model's
 * coordinates), the input method (a manual constant, a feature layer's field, a raster band; the cell's
 * centroid or its area-weighted mean; scale and offset), what to do with cells without a value, how to
 * write (CELL rows, Automatic, one TAG row; a tag name; moving cells out of another tag); Preview lists
 * the cells (old effective value, new value) and says what Apply writes; Apply is one edit. The session
 * plans and writes (spatial-assign.mjs).
 */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control) => el("label", { className: "prop" }, el("span", { textContent: label }), control);
const num = (v) => (v === "" || v === null || v === undefined ? "—" : String(+Number(v).toPrecision(10)));

/**
 * @param {object} o
 * @param {{targets: Array<{key, label, units}>, lock: string|null, tags: string[]}} o.info the session's spatialAssignInfo
 * @param {string} o.target the target to open on
 * @param {number} o.selected cells selected on the map
 * @param {number|null} o.invoking the cell the dialog was opened from (0-based), or null
 * @param {Array<[string, string, number]>} o.rasters [id, name, band count]
 * @param {Array<[string, string, Array<{name, numeric}>]>} o.vectors feature layers [id, name, fields]
 * @param {(options) => Promise<object>} o.onPreview
 * @param {(options) => Promise<object>} o.onApply
 * @param {() => void} o.onCancel
 */
export function spatialAssignView({ info, target, selected, invoking = null, rasters, vectors, onPreview, onApply, onCancel }) {
  const targetSel = el("select", { ariaLabel: "Target" });
  for (const t of info.targets) targetSel.add(new Option(t.label, t.key));
  targetSel.value = info.targets.some((t) => t.key === target) ? target : info.targets[0]?.key;
  const units = el("p", { className: "hint" });
  // Scope.
  const scope = el("select", { ariaLabel: "Scope" });
  scope.add(new Option("Selected mesh cells (" + selected + ")", "selected"));
  if (invoking !== null) scope.add(new Option("Cell " + (invoking + 1) + " (the cell shown, index " + invoking + ")", "invoking"));
  for (const [v, label] of [
    ["all", "All mesh cells"],
    ["tag", "Mesh tag"],
    ["cells", "Cell numbers"],
    ["wkt", "Polygon WKT in mesh CRS"],
  ])
    scope.add(new Option(label, v));
  scope.value = invoking !== null ? "invoking" : selected ? "selected" : "all";
  const tagList = el("datalist", { id: "spatial-tags-" + Math.random().toString(36).slice(2, 8) });
  for (const t of info.tags) tagList.append(el("option", { value: t }));
  const details = el("input", { type: "text", ariaLabel: "Scope details", placeholder: "Tag, 1-based cell numbers separated by commas, or POLYGON ((x y, ...))" });
  details.setAttribute("list", tagList.id);
  // Input method and source.
  const route = el("select", { ariaLabel: "Input method" });
  for (const [v, label] of [
    ["manual", "Manual constant"],
    ["vector", "Feature layer"],
    ["raster", "Raster"],
  ])
    route.add(new Option(label, v));
  const value = el("input", { type: "number", step: "any", value: 0.5, ariaLabel: "Value" });
  const source = el("select", { ariaLabel: "Loaded source" });
  const field = el("select", { ariaLabel: "Numeric field" });
  const band = el("input", { type: "number", min: 1, step: 1, value: 1, ariaLabel: "Raster band" });
  const sampling = el("select", { ariaLabel: "Cell value from source", title: "For intensive values. Raster means use exact pixel–cell overlap and need the raster in the mesh's projected CRS; feature means weight each polygon by its overlap." });
  sampling.add(new Option("Value at the cell centroid", "centroid"));
  sampling.add(new Option("Area-weighted mean over the cell", "area"));
  const scale = el("input", { type: "number", step: "any", value: 1, ariaLabel: "Source scale" }),
    offset = el("input", { type: "number", step: "any", value: 0, ariaLabel: "Source offset" });
  const skip = el("input", { type: "checkbox", ariaLabel: "Preserve cells with NoData / no coverage (otherwise refuse the batch)" });
  const fillSource = () => {
    const keep = source.value,
      list = route.value === "vector" ? vectors : route.value === "raster" ? rasters : [];
    source.replaceChildren(...list.map(([id, name]) => new Option(name, id)));
    if (list.some(([id]) => id === keep)) source.value = keep;
    const fields = route.value === "vector" ? (vectors.find(([id]) => id === source.value)?.[2] ?? []) : [],
      keepField = field.value;
    field.replaceChildren(...fields.map((f) => new Option(f.name, f.name)));
    field.value = fields.some((f) => f.name === keepField) ? keepField : (fields.find((f) => f.numeric) ?? fields[0])?.name ?? "";
    band.max = route.value === "raster" ? (rasters.find(([id]) => id === source.value)?.[2] ?? 1) : 1;
  };
  // Write as.
  const strategy = el("select", { ariaLabel: "Write as" });
  strategy.add(new Option("Automatic: one TAG row when every cell gets the same value", "AUTO"));
  strategy.add(new Option("One CELL row per cell", "CELL"));
  strategy.add(new Option("Tag the cells and write one TAG row", "TAG"));
  strategy.value = "CELL"; // aquifer properties default to exact per-cell rows, as the desktop's
  const tagName = el("input", { type: "text", ariaLabel: "Tag name", placeholder: "Blank: the scope's own tag, or a new unused name" });
  const allowRetag = el("input", { type: "checkbox", ariaLabel: "Allow moving cells out of another tag (the preview lists what they stop inheriting)" });
  // Preview.
  const body = el("tbody"),
    head = el("tr", {}, ...["Cell", "Old effective value", "New value"].map((h) => el("th", { textContent: h })));
  const status = el("p", { className: "hint", role: "status" });
  const preview = el("button", { type: "button", textContent: "Preview" }),
    apply = el("button", { type: "button", className: "primary", textContent: "Apply", disabled: true }),
    cancel = el("button", { type: "button", textContent: "Close" });
  const rows = {
    details: row("Scope details", details),
    value: row("Value", value),
    source: row("Loaded source", source),
    field: row("Numeric field", field),
    band: row("Raster band / time slice", band),
    sampling: row("Cell value from source", sampling),
    scale: row("Source scale", scale),
    offset: row("Source offset", offset),
    tagName: row("Tag name", tagName),
  };
  const skipRow = el("label", { className: "check" }, skip, el("span", { textContent: "Preserve cells with NoData / no coverage (otherwise refuse the batch)" })),
    retagRow = el("label", { className: "check" }, allowRetag, el("span", { textContent: "Allow moving cells out of another tag (the preview lists what they stop inheriting)" }));
  function invalidate() {
    apply.disabled = true;
    body.replaceChildren();
    status.textContent = info.lock || "Choose a target and scope, then Preview. No model values change during preview.";
  }
  const sync = () => {
    units.textContent = info.targets.find((t) => t.key === targetSel.value)?.units ?? "";
    rows.details.hidden = !["tag", "cells", "wkt"].includes(scope.value);
    const manual = route.value === "manual";
    rows.value.hidden = !manual;
    for (const k of ["source", "sampling", "scale", "offset"]) rows[k].hidden = manual;
    rows.field.hidden = route.value !== "vector";
    rows.band.hidden = route.value !== "raster";
    skipRow.hidden = manual;
    rows.tagName.hidden = retagRow.hidden = strategy.value === "CELL";
    fillSource();
    invalidate();
  };
  for (const c of [targetSel, scope, route, strategy, source]) c.addEventListener("change", sync);
  for (const c of [details, value, field, band, sampling, scale, offset, skip, tagName, allowRetag]) c.addEventListener("input", invalidate);
  for (const c of [field, sampling, skip, allowRetag]) c.addEventListener("change", invalidate);
  const options = () => ({
    target: targetSel.value,
    scope: { mode: scope.value, text: details.value },
    route: route.value,
    value: value.value === "" ? "" : Number(value.value),
    sourceId: source.value,
    field: field.value,
    band: Number(band.value),
    sampling: sampling.value,
    scale: Number(scale.value),
    offset: Number(offset.value),
    skipNoData: skip.checked,
    strategy: strategy.value,
    tag: tagName.value,
    allowRetag: allowRetag.checked,
  });
  preview.onclick = async () => {
    if (route.value !== "manual" && !source.value) return void (status.textContent = route.value === "raster" ? "Add a raster layer first (File › Add raster layer…)." : "Add a feature layer first (File › Add feature layer…).");
    preview.disabled = true;
    status.textContent = "Preparing a preview…";
    try {
      const plan = await onPreview(options());
      if (plan.error) return void (status.textContent = plan.error);
      body.replaceChildren(...plan.rows.map((r) => el("tr", {}, el("td", { textContent: String(r.cell) }), el("td", { textContent: num(r.before) }), el("td", { textContent: num(r.after) }))));
      const tagged = plan.tagged !== undefined;
      status.textContent =
        (tagged
          ? "Preview: " + plan.cells.length + " cells; " + plan.skipped.length + " cells preserved for NoData / no coverage. Original aquifer rows are retained; one TAG row is appended. This property/initial-state assignment adds no sustained water or mass rate."
          : "Preview: " + plan.cells.length + " changed cells; " + plan.skipped.length + " cells preserved for NoData / no coverage. Original aquifer rows and mesh tags are retained. The table shows up to 500 changed cells. This property/initial-state assignment adds no sustained water or mass rate.") + (plan.notes.length ? " " + plan.notes.join(" ") : "");
      apply.disabled = !plan.appended.length;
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
  route.value = "manual";
  sync();
  return el(
    "div",
    { className: "record-editor spatial-assign" },
    el("p", { className: "hint", textContent: "Select cells on the map (Box or Lasso) before opening, or enter cells below. Groundwater properties are written as explicit cell overrides that stop inheriting later property changes." }),
    row("Target", targetSel),
    units,
    row("Scope", scope),
    rows.details,
    tagList,
    row("Input method", route),
    rows.value,
    rows.source,
    rows.field,
    rows.band,
    rows.sampling,
    rows.scale,
    rows.offset,
    skipRow,
    row("Write as", strategy),
    rows.tagName,
    retagRow,
    el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, head), body)),
    status,
    el("div", { className: "actions end" }, cancel, preview, apply),
  );
}
