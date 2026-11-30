/**
 * The Assign heat properties from raster dialog (interaction phase R1), as the desktop's: the loaded
 * raster and its band, the property, the objects (nodes, conduits, 2D cells), a tag filter (a network
 * tag, or a mesh region tag for cells), samples per conduit; Preview lists the changes (object, before,
 * after, source) and the counts; Apply writes them (one edit). The session samples (heat-raster.mjs).
 */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control, extra = {}) => el("label", { className: "prop", ...extra }, el("span", { textContent: label }), control);
const num = (v) => (v === null ? "Inherited" : String(+v.toPrecision(12)));

/**
 * @param {object} o
 * @param {Array<[string, string, number]>} o.rasters [id, name, band count]
 * @param {Array} o.properties heat-raster.mjs rasterProperties ([key, label, min, max])
 * @param {Array<[string, string]>} o.scopes heat-raster.mjs objectScopes
 * @param {(options) => Promise<object>} o.onPreview the plan
 * @param {(options) => Promise<object>} o.onApply
 * @param {() => void} o.onCancel
 */
export function heatRasterView({ rasters, properties, scopes, onPreview, onApply, onCancel }) {
  const source = el("select", { ariaLabel: "Loaded raster" });
  for (const [id, name] of rasters) source.add(new Option(name, id));
  const band = el("input", { type: "number", min: 1, step: 1, value: 1, ariaLabel: "Band" });
  const property = el("select", { ariaLabel: "Property" });
  for (const [k, label] of properties) property.add(new Option(label, k));
  const scope = el("select", { ariaLabel: "Objects" });
  for (const [k, label] of scopes) scope.add(new Option(label, k));
  const tag = el("input", { type: "text", placeholder: "All tags", ariaLabel: "Tag filter" }),
    tagRow = row("Network tag", tag);
  const samples = el("input", { type: "number", min: 1, max: 1000, step: 1, value: 20, ariaLabel: "Samples per conduit" }),
    samplesRow = row("Samples per conduit", samples);
  const body = el("tbody");
  const status = el("p", { className: "hint", role: "status", textContent: "Preview the current choices before applying values." });
  const preview = el("button", { type: "button", textContent: "Preview" }),
    apply = el("button", { type: "button", className: "primary", textContent: "Apply", disabled: true }),
    cancel = el("button", { type: "button", textContent: "Close" });
  const sync = () => {
    const bands = rasters.find(([id]) => id === source.value)?.[2] ?? 1;
    band.max = bands;
    if (Number(band.value) > bands) band.value = bands;
    tagRow.firstChild.textContent = scope.value === "CELL2D" ? "Mesh region tag" : "Network tag";
    samplesRow.hidden = scope.value !== "LINK";
  };
  const invalidate = () => {
    apply.disabled = true;
    body.replaceChildren();
    status.textContent = "Preview the current choices before applying values.";
  };
  for (const c of [source, band, property, scope, tag, samples]) c.addEventListener("input", invalidate), c.addEventListener("change", invalidate);
  source.addEventListener("change", sync);
  scope.addEventListener("change", sync);
  sync();
  const options = () => ({ rasterId: source.value, band: Number(band.value), property: property.value, scope: scope.value, tag: tag.value.trim(), samples: Number(samples.value) });
  preview.onclick = async () => {
    if (!rasters.length) return void (status.textContent = "Load a raster layer into the map first.");
    preview.disabled = true;
    status.textContent = "Sampling heat properties…";
    try {
      const plan = await onPreview(options());
      if (plan.error) return void (status.textContent = plan.error);
      body.replaceChildren(...plan.rows.map((r) => el("tr", {}, el("td", { textContent: r.object }), el("td", { textContent: num(r.before) }), el("td", { textContent: num(r.after) }), el("td", { textContent: r.source }))));
      status.textContent = plan.valid + " valid values; " + plan.changing + " will change. Skipped: " + plan.noData + " NoData / outside; " + plan.geometry + " missing geometry; " + plan.range + " outside the valid range. First 500 changes shown. Apply creates one Undo operation.";
      apply.disabled = !plan.changing;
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
  return el(
    "div",
    { className: "record-editor heat-raster" },
    el("p", { className: "hint", textContent: "Nodes are sampled at their coordinates, conduits along their full length, and 2D cells over their raster footprint. Continuous cell properties use an area-weighted mean. Values use SI units / °C; missing or invalid samples leave existing settings unchanged." }),
    row("Loaded raster", source),
    row("Band", band),
    row("Property", property),
    row("Objects", scope),
    tagRow,
    samplesRow,
    el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["Object", "Before override", "After override", "Source"].map((h) => el("th", { textContent: h })))), body)),
    status,
    el("div", { className: "actions end" }, cancel, preview, apply),
  );
}
