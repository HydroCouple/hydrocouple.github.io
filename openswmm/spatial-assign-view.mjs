/**
 * The Assign spatial values dialog (interaction phases R3a-R3e), as the desktop's groundwaterassigndialog.cpp:
 * the target (aquifer properties; the whole-mesh reviews of ET and seepage defaults and of infiltration
 * ownership; the groundwater initial concentration with its species, zone and soil layer;
 * injection / extraction sources with their name prefix, distribution, flow series, point placement and
 * species terms, a raster's rates or water flux density;
 * the surface-quality rows: land-use coverage, initial buildup, curb length,
 * surface initial concentration, with their species, land use or class-to-land-use lookup) and its units, the scope (the map's selection when the dialog opened,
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
 * @param {{targets: Array<{key, label, kind, units, lock}>, tags: string[], landUses: string[], loadingSpecies, surfaceSpecies, gwSpecies: Array<{id, units, massUnits}>, series: string[], process: {et, link, auto, wilting, mode, unit}}} o.info the session's spatialAssignInfo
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
  const kindOf = () => info.targets.find((t) => t.key === targetSel.value)?.kind ?? "aquifer";
  // Surface-quality controls (R3b).
  const speciesSel = el("select", { ariaLabel: "Surface species" });
  const landUse = el("select", { ariaLabel: "Land use (manual value is its percent)" });
  for (const l of info.landUses ?? []) landUse.add(new Option(l, l));
  const lookup = el("input", { type: "text", ariaLabel: "Class to land use", placeholder: "e.g. 1=Urban, 2=Grass (blank: class values are land-use names)" });
  // Groundwater initial-concentration controls (R3c): the species with its native units, the zone, the soil layer.
  const gwSpeciesSel = el("select", { ariaLabel: "Species" });
  for (const sp of info.gwSpecies ?? []) gwSpeciesSel.add(new Option(sp.id + " (" + (sp.units || "units unresolved") + ")", sp.id));
  const zone = el("select", { ariaLabel: "Initial zone" });
  for (const [v, label] of [
    ["0", "Saturated (SAT)"],
    ["1", "Unsaturated (UNSAT)"],
    ["2", "Soil layer"],
  ])
    zone.add(new Option(label, v));
  const qualityLayer = el("input", { type: "number", min: 1, max: 128, step: 1, value: 1, ariaLabel: "Soil layer", title: "One-based layer, counted from the surface. Requires separate soil-layer chemistry and a SIGMA column." });
  // The whole-mesh reviews (R3e): ET, seepage and wilting as authored; removing conflicting surface overrides.
  const p0 = info.process ?? { et: "AUTO", link: "DEFAULT", auto: true, wilting: 150, mode: "", unit: "m" };
  const processEt = el("select", { ariaLabel: "Groundwater ET" });
  for (const [label, v] of [
    ["Automatic", "AUTO"],
    ["None", "NONE"],
    ["Boundary ET", "BOUNDARY_ET"],
    ["Capillary rise (same as None)", "CAPILLARY_RISE"],
    ["Both", "BOTH"],
  ])
    processEt.add(new Option(label, v));
  processEt.value = p0.et;
  const processLink = el("select", { ariaLabel: "Link seepage" });
  for (const [label, v] of [
    ["Automatic", "DEFAULT"],
    ["One way", "ONE_WAY"],
    ["Two way", "TWO_WAY"],
    ["Off", "NONE"],
  ])
    processLink.add(new Option(label, v));
  processLink.value = p0.link;
  const wiltingAuto = el("input", { type: "checkbox", checked: p0.auto, ariaLabel: "Automatic wilting suction (150 m)" });
  const wilting = el("input", { type: "number", min: 1e-9, max: 1e9, step: "any", value: +Number(p0.wilting).toFixed(9), ariaLabel: "Wilting suction" });
  const wiltingRow = el("label", { className: "check" }, wiltingAuto, el("span", { textContent: "Automatic wilting suction (150 m)" }));
  // Wilting applies only while ET resolves to boundary ET (hydrothermalstate.h groundwaterEtState).
  const refreshEt = () => {
    const mode = processEt.value === "AUTO" ? (p0.mode === "PER_SUBCATCH" ? "NONE" : "BOTH") : processEt.value,
      boundary = mode === "BOUNDARY_ET" || mode === "BOTH";
    wiltingAuto.disabled = !boundary;
    wilting.disabled = !boundary || wiltingAuto.checked;
  };
  const removeOverrides = el("input", { type: "checkbox", ariaLabel: "Remove the reviewed explicit surface overrides that conflict with aquifer ownership" });
  const removeRow = el("label", { className: "check" }, removeOverrides, el("span", { textContent: "Remove the reviewed explicit surface overrides that conflict with aquifer ownership" }));
  // Injection / extraction source controls (R3d).
  const sourceName = el("input", { type: "text", value: "Assigned", ariaLabel: "Source name prefix", spellcheck: false });
  const distribution = el("select", { ariaLabel: "Flow and MASS distribution" });
  distribution.add(new Option("Value for each selected cell", "cell"));
  distribution.add(new Option("Total across selected cells (area weighted)", "total"));
  const flowSeries = el("select", { ariaLabel: "Flow time series" });
  flowSeries.add(new Option("Constant value", ""));
  for (const s of info.series ?? []) flowSeries.add(new Option(s, s));
  const pointPlacement = el("select", { ariaLabel: "Point features" });
  pointPlacement.add(new Option("In the cell that contains the point (CELL)", "CELL"));
  pointPlacement.add(new Option("At the point (XY; placed in the nearest cell centroid)", "XY"));
  const pointName = el("input", { type: "text", ariaLabel: "Point name field", placeholder: "Optional field naming each source", spellcheck: false });
  const explanation = el("p", {
    className: "hint",
    textContent:
      "Each application adds new named sources alongside existing forcing. Undo removes that batch. Flow is signed m³/s: positive injects; negative extracts at in-situ concentration. CONC uses the species' native concentration units; MASS uses native mass/s. Region totals split flow and MASS by cell area; CONC is unchanged. Layer values require separate soil-layer chemistry in Groundwater Options. Hydraulic edge chemistry is specified with its hydraulic boundary. Feature values and default raster sampling are per-cell rates. Choose raster water flux density to integrate flow over pixel–cell intersections. Species terms remain per-cell values; only water flux is area-integrated. A point feature layer adds one source per point: flow from the numeric field, species values from each term's feature field (blank keeps the constant), and points outside the mesh or scope are listed, not assigned. Writing one TAG row needs the total across selected cells; the engine spreads it over the tagged cells by area.",
  });
  // The species terms (the desktop's term table: Species, Term, Constant, Time series, Native units, Feature field).
  const termHeads = ["Species", "Term", "Constant", "Time series", "Native units", "Feature field (points)"];
  const termBody = el("tbody"),
    terms = [];
  const renderTerms = () =>
    termBody.replaceChildren(
      ...terms.map((t, i) => {
        const name = (h) => "Species term row " + (i + 1) + ", " + h;
        const sp = el("select", { ariaLabel: name("Species") });
        for (const s of info.gwSpecies ?? []) sp.add(new Option(s.id, s.id));
        sp.value = t.species;
        const kind = el("select", { ariaLabel: name("Term") });
        for (const k of ["CONC", "MASS"]) kind.add(new Option(k, k));
        kind.value = t.kind;
        const constant = el("input", { type: "number", step: "any", value: t.value, ariaLabel: name("Constant") });
        const series = el("select", { ariaLabel: name("Time series") });
        series.add(new Option("Constant", ""));
        for (const s of info.series ?? []) series.add(new Option(s, s));
        series.value = t.series;
        const units = el("span", { ariaLabel: name("Native units") });
        const fieldName = el("input", { type: "text", value: t.field, ariaLabel: name("Feature field (points)"), spellcheck: false });
        for (const [c, w] of [[sp, "7em"], [kind, "6.5em"], [constant, "5em"], [series, "8em"], [fieldName, "6em"]]) c.style.minWidth = w;
        const unitText = () => {
          const s = (info.gwSpecies ?? []).find((x) => x.id === t.species);
          units.textContent = !s ? "unresolved" : t.kind === "MASS" ? s.massUnits || "unsupported" : s.units;
        };
        unitText();
        sp.onchange = () => {
          t.species = sp.value;
          unitText();
          invalidate();
        };
        kind.onchange = () => {
          t.kind = kind.value;
          unitText();
          invalidate();
        };
        constant.oninput = () => {
          t.value = constant.value;
          invalidate();
        };
        series.onchange = () => {
          t.series = series.value;
          invalidate();
        };
        fieldName.oninput = () => {
          t.field = fieldName.value;
          invalidate();
        };
        const drop = el("button", { type: "button", className: "tb ghost", textContent: "Remove", ariaLabel: "Remove species term " + (i + 1) });
        drop.onclick = () => {
          terms.splice(i, 1);
          renderTerms();
          invalidate();
        };
        return el("tr", {}, ...[sp, kind, constant, series, units, fieldName, drop].map((c) => el("td", {}, c)));
      }),
    );
  const addTerm = el("button", { type: "button", className: "tb ghost", textContent: "Add species term" });
  addTerm.onclick = () => {
    terms.push({ species: info.gwSpecies?.[0]?.id ?? "", kind: "CONC", value: "0", series: "", field: "" });
    renderTerms();
    invalidate();
  };
  const termTable = el("div", { className: "scoped-scroll" }, el("table", { className: "events-table", ariaLabel: "Groundwater source species terms" }, el("thead", {}, el("tr", {}, ...[...termHeads, ""].map((h) => el("th", { textContent: h })))), termBody));
  const termRow = el("div", { className: "record-editor" }, termTable, el("div", { className: "actions" }, addTerm));
  // A raster's meaning for sources: per-cell rates, or a water flux density integrated over each cell.
  const rasterMeaning = el("select", { ariaLabel: "Raster values", title: "Area integration uses original raster pixels and exact pixel–cell overlap in an equivalent projected CRS. Different projections and geographic CRSs must be prepared in the mesh CRS first." });
  rasterMeaning.add(new Option("Per-cell value at centroid", "cell-rate"));
  rasterMeaning.add(new Option("Water flux density (area integral)", "flux-density"));
  const densityUnits = el("select", { ariaLabel: "Density units", title: "Water flux per unit area. Positive adds water; negative withdraws it. Source scale and offset are applied to raw pixel values in these units before integration; raster metadata scale and offset are not applied automatically." });
  densityUnits.add(new Option("Choose density units…", ""));
  for (const u of ["m/s", "mm/h", "m/day", "in/h"]) densityUnits.add(new Option(u, u));
  const coverageSel = el("select", { ariaLabel: "Raster coverage", title: "Complete coverage refuses missing pixels and NoData. Valid-area integration does not renormalize partial coverage; cells with no valid coverage are preserved." });
  coverageSel.add(new Option("Require complete valid coverage", "complete"));
  coverageSel.add(new Option("Integrate valid covered area only", "valid-area"));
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
    field.value = fields.some((f) => f.name === keepField) ? keepField : ((targetSel.value === "SQ_COVERAGE" ? fields[0] : (fields.find((f) => f.numeric) ?? fields[0]))?.name ?? "");
    band.max = route.value === "raster" ? (rasters.find(([id]) => id === source.value)?.[2] ?? 1) : 1;
  };
  // Write as.
  const strategy = el("select", { ariaLabel: "Write as" });
  strategy.add(new Option("Automatic: one TAG row when every cell gets the same value", "AUTO"));
  strategy.add(new Option("One CELL row per cell", "CELL"));
  strategy.add(new Option("Tag the cells and write one TAG row", "TAG"));
  const cellFirst = () => kindOf() === "aquifer" || kindOf() === "sources";
  strategy.value = cellFirst() ? "CELL" : "AUTO"; // aquifer properties and sources default to exact per-cell rows, surface and initial-quality rows to Automatic (the desktop's)
  let lastTarget = targetSel.value;
  const tagName = el("input", { type: "text", ariaLabel: "Tag name", placeholder: "Blank: the scope's own tag, or a new unused name" });
  const allowRetag = el("input", { type: "checkbox", ariaLabel: "Allow moving cells out of another tag (the preview lists what they stop inheriting)" });
  // Preview.
  const body = el("tbody"),
    head = el("tr");
  const heading = (labels) => head.replaceChildren(...labels.map((h) => el("th", { textContent: h })));
  heading(["Cell", "Old effective value", "New value"]);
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
    species: row("Surface species", speciesSel),
    landUse: row("Land use (manual value is its percent)", landUse),
    lookup: row("Class to land use", lookup),
    gwSpecies: row("Species", gwSpeciesSel),
    zone: row("Initial zone", zone),
    layer: row("Soil layer", qualityLayer),
    sourceName: row("Source name prefix", sourceName),
    distribution: row("Flow and MASS distribution", distribution),
    flowSeries: row("Flow time series", flowSeries),
    pointPlacement: row("Point features", pointPlacement),
    pointName: row("Point name field", pointName),
    rasterMeaning: row("Raster values", rasterMeaning),
    densityUnits: row("Density units", densityUnits),
    coverage: row("Raster coverage", coverageSel),
    processEt: row("Groundwater ET", processEt),
    processLink: row("Link seepage", processLink),
    wilting: row("Wilting suction (" + (p0.unit ?? "m") + ")", wilting),
    scope: row("Scope", scope),
    route: row("Input method", route),
    strategy: row("Write as", strategy),
  };
  const intro = el("p", { className: "hint", textContent: "Select cells on the map (Box or Lasso) before opening, or enter cells below. Groundwater properties are written as explicit cell overrides that stop inheriting later property changes. Surface-quality and initial-quality rows are written as CELL rows, or as one TAG row for cells tagged for it." });
  const skipRow = el("label", { className: "check" }, skip, el("span", { textContent: "Preserve cells with NoData / no coverage (otherwise refuse the batch)" })),
    retagRow = el("label", { className: "check" }, allowRetag, el("span", { textContent: "Allow moving cells out of another tag (the preview lists what they stop inheriting)" }));
  function invalidate() {
    apply.disabled = true;
    body.replaceChildren();
    status.textContent = info.targets.find((t) => t.key === targetSel.value)?.lock || "Choose a target and scope, then Preview. No model values change during preview.";
  }
  const sync = () => {
    const key = targetSel.value,
      coverage = key === "SQ_COVERAGE";
    const quality = key === "INITIAL_QUALITY",
      unit = (info.gwSpecies ?? []).find((s) => s.id === gwSpeciesSel.value)?.units;
    units.textContent = !quality
      ? (info.targets.find((t) => t.key === key)?.units ?? "")
      : unit
        ? "Initial concentration: " + unit + ". This sets an initial value; it does not supply a sustained water or mass flux."
        : "Species units are unresolved. Initial quality cannot be assigned until a native unit mapping is available.";
    if (key !== lastTarget) {
      lastTarget = key;
      strategy.value = cellFirst() ? "CELL" : "AUTO";
    }
    const sources = key === "FLOW",
      flux = sources && route.value === "raster" && rasterMeaning.value === "flux-density";
    for (const k of ["sourceName", "distribution", "flowSeries", "pointPlacement", "pointName"]) rows[k].hidden = !sources;
    explanation.hidden = termRow.hidden = !sources;
    rows.rasterMeaning.hidden = !(sources && route.value === "raster");
    rows.densityUnits.hidden = rows.coverage.hidden = !flux;
    value.disabled = sources && !!flowSeries.value; // a flow series replaces the constant
    rows.gwSpecies.hidden = rows.zone.hidden = rows.layer.hidden = !quality;
    qualityLayer.disabled = !(quality && zone.value === "2");
    const names = key === "SQ_INITIAL" ? (info.surfaceSpecies ?? []) : (info.loadingSpecies ?? []),
      keepSpecies = speciesSel.value;
    speciesSel.replaceChildren(...names.map(([v, label]) => new Option(label, v)));
    if (names.some(([v]) => v === keepSpecies)) speciesSel.value = keepSpecies;
    rows.species.hidden = key !== "SQ_LOADING" && key !== "SQ_INITIAL";
    rows.details.hidden = !["tag", "cells", "wkt"].includes(scope.value);
    const manual = route.value === "manual";
    rows.value.hidden = !manual;
    rows.landUse.hidden = !(coverage && manual);
    rows.lookup.hidden = !coverage || manual;
    rows.source.hidden = manual;
    for (const k of ["sampling", "scale", "offset"]) rows[k].hidden = manual || coverage; // classes: shares, no scale
    rows.sampling.hidden ||= sources; // sources: per-cell rates at the centroid, or the flux integral
    rows.field.hidden = route.value !== "vector";
    rows.field.firstChild.textContent = coverage ? "Land-use class field" : "Numeric field";
    field.ariaLabel = coverage ? "Land-use class field" : "Numeric field";
    rows.band.hidden = route.value !== "raster";
    skipRow.hidden = manual || flux; // flux: the coverage policy
    rows.tagName.hidden = retagRow.hidden = strategy.value === "CELL";
    // A review covers the whole mesh: only its own controls (the desktop hides the form's other rows).
    const process = key === "ET_POLICY",
      ownership = key === "INFILTRATION_OWNERSHIP",
      review = process || ownership;
    rows.processEt.hidden = rows.processLink.hidden = rows.wilting.hidden = wiltingRow.hidden = !process;
    rows.scope.hidden = rows.route.hidden = rows.strategy.hidden = false;
    removeRow.hidden = !ownership;
    intro.hidden = review;
    if (review) {
      for (const r of Object.values(rows)) if (r !== rows.processEt && r !== rows.processLink && r !== rows.wilting) r.hidden = true;
      skipRow.hidden = retagRow.hidden = explanation.hidden = termRow.hidden = true;
    }
    refreshEt();
    fillSource();
    invalidate();
  };
  for (const c of [targetSel, scope, route, strategy, source, gwSpeciesSel, zone, flowSeries, rasterMeaning]) c.addEventListener("change", sync);
  for (const c of [processEt, wiltingAuto]) c.addEventListener("change", refreshEt);
  for (const c of [processEt, processLink, wiltingAuto, removeOverrides]) c.addEventListener("change", invalidate);
  wilting.addEventListener("input", invalidate);
  for (const c of [distribution, pointPlacement, densityUnits, coverageSel]) c.addEventListener("change", invalidate);
  for (const c of [sourceName, pointName]) c.addEventListener("input", invalidate);
  for (const c of [details, value, field, band, sampling, scale, offset, skip, tagName, allowRetag, lookup, qualityLayer]) c.addEventListener("input", invalidate);
  for (const c of [field, sampling, skip, allowRetag, speciesSel, landUse]) c.addEventListener("change", invalidate);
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
    species: targetSel.value === "INITIAL_QUALITY" ? gwSpeciesSel.value : speciesSel.value,
    zone: Number(zone.value),
    layer: Number(qualityLayer.value),
    landUse: landUse.value,
    sourceName: sourceName.value,
    distribution: distribution.value,
    flowSeries: flowSeries.value,
    pointPlacement: pointPlacement.value,
    pointName: pointName.value,
    terms: terms.map((t) => ({ ...t })),
    rasterMeaning: rasterMeaning.value,
    densityUnits: densityUnits.value,
    coverage: coverageSel.value,
    et: processEt.value,
    link: processLink.value,
    wilting: wiltingAuto.checked ? "AUTO" : +Number(wilting.value).toFixed(9), // the desktop's spin box: 9 decimals
    removeExplicit: removeOverrides.checked,
    lookup: lookup.value,
  });
  preview.onclick = async () => {
    const review = targetSel.value === "ET_POLICY" || targetSel.value === "INFILTRATION_OWNERSHIP";
    if (!review && route.value !== "manual" && !source.value) return void (status.textContent = route.value === "raster" ? "Add a raster layer first (File › Add raster layer…)." : "Add a feature layer first (File › Add feature layer…).");
    preview.disabled = true;
    status.textContent = "Preparing a preview…";
    try {
      const plan = await onPreview(options());
      if (plan.error) return void (status.textContent = plan.error);
      if (plan.kind === "ownership") {
        // Every cell's owner, inherited source and reviewed action; conflicts flagged (the desktop shades them).
        heading(["Cell", "Owner", "Inherited source", "Reviewed action / reason"]);
        body.replaceChildren(...plan.rows.map((r) => el("tr", {}, ...[String(r.cell), r.owner, r.source, r.reason].map((t, k) => el("td", { textContent: t, ...(k === 3 && r.conflict ? { className: "conflict", style: "background: var(--flag-soft); color: var(--flag-ink)" } : {}) })))));
        status.textContent = plan.status;
        apply.disabled = plan.blocked || !plan.changed;
        return;
      }
      if (plan.kind === "process") {
        heading(["Cell", "Before: authored / effective", "After: authored / effective"]);
        body.replaceChildren(...plan.rows.map((r) => el("tr", {}, ...[String(r.cell), r.before, r.after].map((t) => el("td", { textContent: t })))));
        status.textContent = plan.status;
        apply.disabled = !plan.changed;
        return;
      }
      const text = (v) => (["rows", "gwquality", "sources"].includes(plan.kind) ? v : num(v)); // row and source targets come as the desktop's texts
      heading(plan.kind === "gwquality" || plan.kind === "sources" ? ["Cell", "Previous records", "Reviewed value / series"] : ["Cell", "Old effective value", "New value"]);
      body.replaceChildren(...plan.rows.map((r) => el("tr", {}, el("td", { textContent: String(r.cell) }), el("td", { textContent: text(r.before) }), el("td", { textContent: text(r.after) }))));
      if (plan.kind === "rows") {
        status.textContent =
          "Preview " + plan.section + ": " + plan.cells.length + " cell(s) change, written as " + (plan.tagRow ? "one TAG row for tag " + plan.tag : "CELL rows") + ". " + plan.unchanged.length + " cell(s) already have this value; " + plan.skipped.length + " cell(s) without a source value are preserved. The table shows up to 500 cells." + (plan.notes.length ? " " + plan.notes.join(" ") : "");
        apply.disabled = !plan.changed;
        return;
      }
      if (plan.kind === "sources") {
        // The desktop's source preview: the new sources per cell, the totals, the notes.
        status.textContent = "Preview: " + plan.cells.length + " cells; " + plan.skipped.length + " NoData cells preserved. Existing unrelated transport records are retained." + plan.summary;
        apply.disabled = !plan.changed;
        return;
      }
      if (plan.kind === "gwquality") {
        // The desktop's per-cell transport path (CELL rows of [GW_INITIAL_QUALITY]).
        status.textContent = "Preview: " + plan.cells.length + " cells; " + plan.skipped.length + " NoData cells preserved. Existing unrelated transport records are retained." + (plan.notes.length ? " " + plan.notes.join(" ") : "");
        apply.disabled = !plan.changed;
        return;
      }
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
    intro,
    row("Target", targetSel),
    units,
    rows.processEt,
    rows.processLink,
    wiltingRow,
    rows.wilting,
    removeRow,
    rows.species,
    rows.gwSpecies,
    rows.zone,
    rows.layer,
    rows.sourceName,
    rows.distribution,
    rows.flowSeries,
    rows.pointPlacement,
    rows.pointName,
    explanation,
    termRow,
    rows.scope,
    rows.details,
    tagList,
    rows.route,
    rows.landUse,
    rows.value,
    rows.source,
    rows.field,
    rows.lookup,
    rows.band,
    rows.rasterMeaning,
    rows.densityUnits,
    rows.coverage,
    rows.sampling,
    rows.scale,
    rows.offset,
    skipRow,
    rows.strategy,
    rows.tagName,
    retagRow,
    el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, head), body)),
    status,
    el("div", { className: "actions end" }, cancel, preview, apply),
  );
}
