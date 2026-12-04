/**
 * The Generate mesh dialog (interaction phase M2b-3), as the desktop's Generate 2D Mesh dialog (triangles only): the
 * Sources tab (terrain raster, band and units, channels burned into it; boundary; constraining point and line layers,
 * with their Z; the 1D geometry influence; node coupling after generation; elevation interpolation without a DTM), the
 * Quality tab (sizing rules and cell sizes, terrain accuracy, coarsening, cell shape, boundaries, the cell budget),
 * Hydraulics (Manning's n, the initial depth or water surface, region rows), Output (inline or a mesh file) and the
 * Report of the last run. Lengths and heights are in the project's length unit. The editor runs the generation (onGenerate)
 * and adopts the mesh; Cancel generation stops the worker.
 */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control, unit = "") => el("label", { className: "prop" }, el("span", { textContent: label + (unit ? " (" + unit + ")" : "") }), control);
const num = (value, attrs = {}) => el("input", { type: "number", step: "any", value: value === null || value === undefined || value === 0 ? "" : String(+Number(value).toPrecision(10)), ...attrs });
const check = (label, checked) => {
  const box = el("input", { type: "checkbox", checked: !!checked });
  return { box, node: el("label", { className: "prop mesh-check" }, box, el("span", { textContent: label })) };
};
const select = (pairs, value, ariaLabel) => {
  const s = el("select", { ariaLabel });
  for (const [v, text] of pairs) s.add(new Option(text, v));
  s.value = value;
  return s;
};
const group = (title, ...children) => el("fieldset", { className: "mesh-group" }, el("legend", { textContent: title }), ...children);
const value = (input) => (input.value.trim() === "" ? 0 : Number(input.value));

/**
 * @param {object} o
 * @param {object} o.options the starting options (mesh-generate.mjs meshDefaults' shape)
 * @param {string} o.unit the project's length unit label ("ft" or "m")
 * @param {number|null} o.zMetersPerUnit the unit the engine reads the mesh's heights in (null: unknown)
 * @param {string} o.unitNote where the model's coordinates sit, or why they cannot be meshed (o.blocked)
 * @param {boolean} o.blocked Generate is unavailable (the model's unit is unknown)
 * @param {Array<{id, name, bands}>} o.rasters the project's raster layers
 * @param {Array<{id, name, kinds: string[], hasZ: boolean}>} o.vectors feature layers with their geometry kinds
 * @param {string[]} o.regionTags the subcatchment region tags (subcatch_<ID>)
 * @param {(options, status: (text) => void) => Promise<{lines: string[], error?: string}>} o.onGenerate
 * @param {() => void} o.onCancel stop a running generation
 * @param {() => void} o.onClose
 */
export function meshGenerateView({ options, unit, zMetersPerUnit, unitNote, blocked, rasters, vectors, regionTags, onGenerate, onCancel, onClose }) {
  const o = structuredClone(options);
  // ---- Sources
  const dtm = select([["", "(none — use junction rim elevations)"], ...rasters.map((r) => [r.id, r.name])], o.dtm?.id ?? "", "DTM raster");
  const band = select([], "1", "Band");
  const dtmUnit = select([["m", "Meters (m)"], ["ft", "Feet (ft)"]], o.dtm?.dtmUnit ?? "m", "DTM vertical unit");
  const meshUnit = select([["auto", "Automatic (as the engine reads the mesh)"], ["m", "Meters (m)"], ["ft", "Feet (ft)"]], o.meshUnit ?? "auto", "Mesh vertical unit");
  const zFactor = num(o.dtm?.zFactor, { min: "0", ariaLabel: "Z conversion factor" });
  // Channel burn-in: the model's open channels burned into the DTM before meshing (every open conduit, the desktop's
  // forced half width of 2 in the project's length unit, no incision limit; a raster layer's Burn channels action sets
  // them).
  const burnChannels = check("Burn channels into the terrain before meshing", o.burnChannels);
  const fillBands = () => {
    const r = rasters.find((x) => x.id === dtm.value);
    band.replaceChildren(...Array.from({ length: r?.bands || 0 }, (_, i) => new Option(String(i + 1), String(i + 1))));
    band.value = String(o.dtm?.id === dtm.value ? o.dtm.band : 1);
  };
  const autoFactor = () => {
    const z = zMetersPerUnit ?? 1;
    zFactor.placeholder = "Automatic: ×" + +((dtmUnit.value === "ft" ? 0.3048 : 1) / z).toPrecision(6);
  };
  const polygonLayers = vectors.filter((v) => v.kinds.includes("polygon")),
    pointLayers = vectors.filter((v) => v.kinds.includes("point")),
    lineLayers = vectors.filter((v) => v.kinds.includes("line"));
  const boundary = select([["extent", "(none — model extent + 5 %)"], ["subcatchments", "Use SWMM subcatchment polygons"], ...polygonLayers.map((v) => [v.id, v.name])], o.boundary, "Boundary polygon");
  const layerList = (list, chosen, label) => {
    if (!list.length) return { rows: [el("p", { className: "hint", textContent: "No " + label + " layers. Add one with Add feature layer…" })], read: () => [] };
    const items = list.map((v) => {
      const pick = chosen.find((c) => c.id === v.id),
        use = check(v.name, !!pick),
        z = v.hasZ ? check("use feature Z", !!pick?.useZ) : null;
      return { v, use, z };
    });
    return {
      rows: items.map(({ use, z }) => el("div", { className: "mesh-layer" }, use.node, ...(z ? [z.node] : []))),
      read: () => items.filter((i) => i.use.box.checked).map((i) => ({ id: i.v.id, useZ: !!i.z?.box.checked })),
    };
  };
  const points = layerList(pointLayers, o.pointLayers, "point"),
    lines = layerList(lineLayers, o.lineLayers, "line");
  const nodes = check("Nodes (junctions, inlets, outfalls, storage, dividers) → Steiner vertices (tag = node id)", o.nodes),
    conduits = check("Conduits → constraint segments (marker = conduit id)", o.conduits),
    subcatch = check("Subcatchments → triangle regions (tag = subcatch_<id>)", o.subcatchments),
    useRim = check("Use node rim elevation (invert + max depth) instead of terrain", o.useRim),
    separationOn = check("Enforce minimum node separation", o.separationOn),
    mapNodes = check("Map model nodes to the mesh after generation", o.mapNodes),
    onlyCoupleable = check("Map only coupleable nodes", o.onlyCoupleable);
  const flatten = num(o.flattenRadius, { min: "0", ariaLabel: "Flatten radius" }),
    separation = num(o.separation, { min: "0", ariaLabel: "Minimum node separation" });
  const method = select([["idw", "Inverse distance weighting (IDW)"], ["nn", "Natural neighbor"]], o.interpolation.method, "Interpolation method"),
    variant = select([["sibson", "Sibson (area-stealing)"], ["laplace", "Laplace (edge-ratio)"]], o.interpolation.laplace ? "laplace" : "sibson", "Natural neighbor variant"),
    power = num(o.interpolation.power, { min: "0.1", max: "10", ariaLabel: "IDW power" });
  const sources = el(
    "div",
    { className: "mesh-panel" },
    group("Terrain", row("DTM raster", dtm), row("Band", band), row("DTM vertical unit", dtmUnit), row("Mesh vertical unit", meshUnit), row("Z conversion (×)", zFactor), burnChannels.node),
    group("Boundary", row("Boundary polygon", boundary), el("p", { className: "hint", textContent: "Interior rings become holes the mesher leaves unmeshed." })),
    group("Constraining points", ...points.rows),
    group("Constraining lines", ...lines.rows),
    group("1D geometry influence", nodes.node, conduits.node, subcatch.node, useRim.node, row("Flatten terrain within radius", flatten, unit), separationOn.node, row("Minimum node separation", separation, unit)),
    group("1D ↔ 2D coupling", mapNodes.node, onlyCoupleable.node),
    group("Elevation interpolation (no DTM)", row("Method", method), row("NN variant", variant), row("IDW power", power)),
  );
  // ---- Quality
  const s = o.sizing;
  const rules = select([["legacy", "Legacy targets"], ["verified", "Verified sizes — report exceptions"], ["strict", "Strict sizes — refuse unmet limits"]], s.rules, "Sizing rules");
  const minimum = num(s.minimum, { min: "0", ariaLabel: "Minimum target cell size" }),
    maximum = num(s.maximum, { min: "0", ariaLabel: "Maximum target cell size", placeholder: "No limit" }),
    minimumEdge = num(s.minimumEdge, { min: "0", ariaLabel: "Minimum delivered edge", placeholder: "None" }),
    transition = num(s.transition, { min: "1.05", ariaLabel: "Size transition rate" }),
    refineNear = check("Refine near selected features", s.refineNear),
    featureSize = num(s.featureSize, { min: "0", ariaLabel: "Size near features" });
  const t = o.terrain;
  // The desktop's checkbox and method: checking picks Adaptive, unchecking Off; a method other than Off checks it.
  const terrainMethod = select([["adaptive", "Adaptive elevation error"], ["blocks", "Legacy block sizing"], ["off", "Off"]], t.method ?? (t.adaptive === false ? "off" : "adaptive"), "Terrain refinement method"),
    adaptive = check("Refine to match terrain", terrainMethod.value !== "off"),
    tolerance = num(t.tolerance, { min: "0", ariaLabel: "Elevation tolerance", placeholder: "Automatic" }),
    reference = select([["averaged", "Averaged DEM"], ["full", "Full DEM"]], t.reference, "Terrain reference"),
    averaging = num(t.averagingSize, { min: "0", ariaLabel: "Averaging size", placeholder: "Minimum target" }),
    // The desktop's tolerance rule (experimental; Verified or Strict sizing with adaptive terrain).
    rule = select([["constant", "Constant elevation tolerance"], ["targetSize", "Scale with target cell size (experimental)"]], t.rule || "constant", "Tolerance rule"),
    referenceSize = num(t.referenceSize ?? (unit === "ft" ? 10 / 0.3048 : 10), { min: "0", ariaLabel: "Target size at reference tolerance" }),
    toleranceFloor = num(t.toleranceFloor || "", { min: "0", ariaLabel: "Smallest allowed terrain tolerance", placeholder: "No floor" }),
    toleranceCap = num(t.toleranceCap || "", { min: "0", ariaLabel: "Largest allowed terrain tolerance", placeholder: "Use elevation tolerance" }),
    // The desktop's terrain alignment (on by default): break lines detected on the DEM become mesh edges.
    align = check("Align edges with terrain features", t.breaklines !== false),
    lineTolerance = num(t.breaklineTolerance ?? "", { min: "0", ariaLabel: "Break line detection tolerance", placeholder: "Automatic" }),
    lineLength = num(t.breaklineLength ?? "", { min: "0", ariaLabel: "Minimum break line length", placeholder: "Four times minimum target" }),
    lineMaximum = num(t.breaklineMaximum || "", { min: "0", step: "1", ariaLabel: "Maximum break lines", placeholder: "Automatic from cell budget" });
  const coarsen = check("Coarsen where terrain and size allow", s.coarsening.enabled),
    passes = num(s.coarsening.passes, { min: "1", max: "10", ariaLabel: "Coarsening passes" }),
    order = select([["legacyFlatness", "Legacy flatness"], ["resolutionAware", "Resolution-aware"]], s.coarsening.order, "Coarsening order");
  const angle = num(s.minimumAngle, { min: "0", max: "34", ariaLabel: "Minimum angle" }),
    smoothing = num(s.smoothing, { min: "0", max: "10", ariaLabel: "Smoothing passes" }),
    lattice = check("Seed near-equilateral points before refinement", s.latticeSeeding !== false);
  const policy = select([["legacy", "Use existing trimming settings (legacy)"], ["preserve", "Preserve authored geometry"], ["bounded", "Bounded simplification"]], o.policy, "Default geometry policy"),
    // The desktop's bounded limits: the ring area change (percent) and the elevation deviation.
    geometryArea = num(o.geometryArea ?? 0.1, { min: "0", max: "100", ariaLabel: "Maximum ring area change" }),
    geometryZ = num(o.geometryZ || "", { min: "0", ariaLabel: "Maximum elevation deviation", placeholder: "0" }),
    simplify = check("Simplify footprints to the minimum cell size", o.simplify),
    trimTurn = num(o.trimTurn, { min: "0", max: "45", ariaLabel: "Trim turn" }),
    trimDeviation = num(o.trimDeviation, { min: "0", ariaLabel: "Trim deviation", placeholder: "Minimum ÷ 10" });
  const budget = num(s.cellBudget, { min: "1000", max: "4000000", step: "1", ariaLabel: "Cell budget" });
  // Quads and regions, corridors (M2c), as the desktop's Quads and regions and Corridors pages.
  const qo = o.quads || { mode: "off", corridors: [] };
  const quadMode = select([["off", "Off (triangles only)"], ["corridors", "Corridors and strips"], ["blocks", "Corridors, strips and open blocks"]], qo.mode || "off", "Quads"),
    requireMapped = check("Require mapped quads in selected regions", qo.requireMapped),
    regionLayer = select([["", "(none)"], ...polygonLayers.map((v) => [v.id, v.name])], qo.regionLayer || "", "Quad region layer"),
    regionSubcatchments = el("input", { type: "text", value: qo.regionSubcatchments || "", placeholder: "IDs, separated by commas", ariaLabel: "Subcatchment regions" }),
    stripWidth = num(qo.conduitStripWidth ?? (unit === "ft" ? 10 : 3.048), { min: "0", ariaLabel: "Conduit quad strip width", placeholder: "off" }),
    streetQuads = check("Quads between facing break lines (streets, ditches)", qo.streetQuads !== false),
    planning = select([["legacy", "Legacy patch routing"], ["unified", "Unified patch planning"]], qo.planning || "legacy", "Patch planning");
  const corridorBody = el("tbody");
  const corridorRows = [];
  const addCorridor = (c = {}) => {
    const r = {
      layer: select([["", "(choose)"], ...lineLayers.map((v) => [v.id, v.name])], c.layer || "", "Corridor layer"),
      features: el("input", { type: "text", value: c.features || "", placeholder: "all", ariaLabel: "Corridor features" }),
      kind: select([["swept", "Centerline and width"], ["bankPair", "Bank pair"]], c.kind || "swept", "Corridor kind"),
      width: num(c.width ?? (unit === "ft" ? 33 : 10), { min: "0", ariaLabel: "Corridor width" }),
      across: num(c.across ?? 2, { min: "1", step: "1", ariaLabel: "Quads across" }),
      along: num(c.along, { min: "0", ariaLabel: "Station spacing", placeholder: "at vertices" }),
      tag: el("input", { type: "text", value: c.tag || "", placeholder: "field tag", ariaLabel: "Corridor tag" }),
    };
    const remove = el("button", { type: "button", className: "tb ghost", textContent: "Remove", ariaLabel: "Remove corridor" });
    const tr = el("tr", {}, ...[r.layer, r.features, r.kind, r.width, r.across, r.along, r.tag, remove].map((x) => el("td", {}, x)));
    remove.onclick = () => {
      corridorRows.splice(corridorRows.indexOf(r), 1);
      tr.remove();
    };
    r.kind.onchange = () => (r.width.disabled = r.kind.value === "bankPair");
    r.width.disabled = r.kind.value === "bankPair";
    corridorRows.push(r);
    corridorBody.append(tr);
  };
  for (const c of qo.corridors || []) addCorridor(c);
  const addButton = el("button", { type: "button", className: "tb ghost", textContent: "Add corridor", disabled: !lineLayers.length });
  addButton.onclick = () => addCorridor();
  const quality = el(
    "div",
    { className: "mesh-panel" },
    group("Cell size", row("Sizing rules", rules), row("Minimum target cell size", minimum, unit), row("Maximum target cell size", maximum, unit), row("Minimum delivered edge", minimumEdge, unit), row("Size transition rate", transition), refineNear.node, row("Size near features", featureSize, unit)),
    group("Terrain accuracy", adaptive.node, row("Terrain refinement method", terrainMethod), row("Elevation tolerance", tolerance, unit), row("Tolerance rule", rule), row("Target size at reference tolerance", referenceSize, unit), row("Smallest allowed terrain tolerance", toleranceFloor, unit), row("Largest allowed terrain tolerance", toleranceCap, unit), row("Terrain reference", reference), row("Averaging size", averaging, unit), align.node, row("Break line detection tolerance", lineTolerance, unit), row("Minimum break line length", lineLength, unit), row("Maximum break lines", lineMaximum)),
    group("Coarsening", coarsen.node, row("Passes", passes), row("Order", order)),
    group("Cell shape", row("Minimum angle", angle, "°"), lattice.node, row("Smoothing passes", smoothing)),
    group("Boundaries", row("Default geometry policy", policy), simplify.node, row("Trim turn", trimTurn, "°"), row("Trim deviation", trimDeviation, unit), row("Maximum ring area change", geometryArea, "%"), row("Maximum elevation deviation", geometryZ, unit)),
    group("Limits", row("Cell budget (at most 4,000,000)", budget)),
    group(
      "Quads and regions",
      row("Quads", quadMode),
      row("Patch planning", planning),
      requireMapped.node,
      row("Quad region layer", regionLayer),
      row("Subcatchment regions", regionSubcatchments),
      row("Conduit quad strip width", stripWidth, unit),
      streetQuads.node,
      el("p", { className: "hint", textContent: "A region polygon's fields: h or quad_spacing (its quad spacing, in the model's units), cells (auto, triangles or required_quads) and tag. Off keeps region outlines, tags and spacing. Open blocks use MeshKit's unified planning. A conduit strip lays quads along every conduit, the conduit on its middle row, stopping short of its ends; a strip that would crowd another feature is left out (0: off). Quads between facing break lines lay rows of quads between two terrain break lines with lower ground between them (a street's curbs, a ditch's banks; with a DEM and break lines)." }),
    ),
    group(
      "Corridors",
      el("p", { className: "hint", textContent: lineLayers.length ? "Quad strips along a line layer's features (all, or the feature IDs listed): each centerline swept to the width (or its feature's width field), or two lines as a bank pair. A feature's tag field tags its quads." : "No line layers. Add one with Add feature layer…" }),
      el("div", { className: "scoped-scroll" }, el("table", { className: "scoped-table" }, el("thead", {}, el("tr", {}, ...["Layer", "Features", "Kind", "Width (" + unit + ")", "Across", "Spacing (" + unit + ")", "Tag", ""].map((h) => el("th", { textContent: h })))), corridorBody)),
      addButton,
    ),
  );
  // ---- Hydraulics
  // B7: the study form's outlets, set after the mesh is adopted.
  const outletWhere = select([["none", "None (closed walls)"], ["south", "Outer edges facing south"], ["perimeter", "The whole outer perimeter"]], o.outlets?.where ?? "none", "Outlets"),
    outletSlope = num(o.outlets?.slope ?? 0.01, { min: "0", ariaLabel: "Outlet friction slope" });
  const outletSync = () => (outletSlope.disabled = outletWhere.value === "none");
  outletWhere.addEventListener("change", outletSync);
  outletSync();
  const mannings = num(o.mannings, { min: "0.001", max: "1", ariaLabel: "Manning's n" }),
    initialMode = select([["depth", "Depth"], ["hgl", "Water surface elevation (HGL)"]], o.initial.mode, "Initial condition"),
    initialValue = num(o.initial.value, { ariaLabel: "Initial value", placeholder: "0" });
  const regionBody = el("tbody");
  const regionRows = new Map();
  const drawRegions = () => {
    const tags = ["*", ...(subcatch.box.checked ? regionTags : [])],
      keep = new Map([...regionRows].map(([tag, r]) => [tag, { n: r.n.value, value: r.value.value, infiltration: r.infiltration.value }]));
    regionRows.clear();
    regionBody.replaceChildren(
      ...tags.map((tag) => {
        const was = keep.get(tag) ?? o.regions.find((r) => r.tag === tag) ?? {},
          star = tag === "*";
        const r = {
          n: el("input", { type: "number", step: "any", value: star ? "" : was.n ?? "", disabled: star, placeholder: star ? "as above" : "inherit", ariaLabel: "Manning's n of " + tag }),
          value: el("input", { type: "number", step: "any", value: star ? "" : was.value ?? "", disabled: star, placeholder: star ? "as above" : "inherit", ariaLabel: "Initial value of " + tag }),
          infiltration: el("input", { type: "text", value: was.infiltration ?? "", placeholder: "none", ariaLabel: "Infiltration of " + tag }),
        };
        regionRows.set(tag, r);
        return el("tr", {}, el("td", { textContent: tag }), el("td", {}, r.n), el("td", {}, r.value), el("td", {}, r.infiltration));
      }),
    );
  };
  const hydraulics = el(
    "div",
    { className: "mesh-panel" },
    group("Initial cell values", row("Roughness (Manning's n)", mannings), row("Initial condition", initialMode), row("Value", initialValue, unit)),
    group(
      "Outlets",
      el("p", { className: "hint", textContent: "Normal-flow outlets on the new mesh's outer edges, set after it is adopted (Undo takes them off first). Edges facing south: their outward direction within 45° of south." }),
      row("Outlets", outletWhere),
      row("Friction slope", outletSlope),
    ),
    group(
      "Region defaults",
      el("p", { className: "hint", textContent: "A blank column inherits the * row. Infiltration is a [2D_INFILTRATION_DEFAULTS] row tail, for example HORTON 3 0.5 4 7 0 LOST; blank writes none." }),
      el("div", { className: "scoped-scroll" }, el("table", { className: "scoped-table" }, el("thead", {}, el("tr", {}, ...["Tag", "Manning's n", "Initial value (" + unit + ")", "Infiltration"].map((h) => el("th", { textContent: h })))), regionBody)),
    ),
  );
  // ---- Output
  const toFile = el("input", { type: "radio", name: "meshoutput", checked: o.output === "file" }),
    inline = el("input", { type: "radio", name: "meshoutput", checked: o.output !== "file" }),
    meshFile = el("input", { type: "text", value: o.meshFile, ariaLabel: "Mesh file" });
  const output = el(
    "div",
    { className: "mesh-panel" },
    group("Destination", el("label", { className: "prop mesh-check" }, toFile, el("span", { textContent: "Mesh file (relative to the model)" })), row("Mesh file", meshFile), el("label", { className: "prop mesh-check" }, inline, el("span", { textContent: "Inline in the model (.inp)" }))),
    el("p", { className: "hint", textContent: "The generated mesh replaces the model's mesh as one edit (Undo puts the old one back); Apply to model writes it. Rows that index cells, edges or tags refuse a new mesh." }),
  );
  // ---- Report
  const report = el("div", { className: "mesh-report" }, el("p", { className: "hint", textContent: "Generate to see the run's report." }));
  const panels = [
    ["Sources", sources],
    ["Quality", quality],
    ["Hydraulics", hydraulics],
    ["Output", output],
    ["Report", report],
  ];
  const tabs = el("div", { className: "climate-tabs mesh-tabs", role: "tablist", ariaLabel: "Generate mesh" });
  const show = (index) =>
    panels.forEach(([, panel], i) => {
      panel.hidden = i !== index;
      tabs.children[i].ariaSelected = String(i === index);
      tabs.children[i].tabIndex = i === index ? 0 : -1;
    });
  panels.forEach(([name, panel], i) => {
    panel.role = "tabpanel";
    panel.ariaLabel = name;
    const tab = el("button", { type: "button", role: "tab", textContent: name });
    tab.onclick = () => show(i);
    tab.onkeydown = (ev) => {
      const step = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const next = (i + step + panels.length) % panels.length;
      show(next);
      tabs.children[next].focus();
    };
    tabs.append(tab);
  });
  // ---- Enablement follows the desktop's
  const sync = () => {
    const hasDtm = !!dtm.value;
    for (const c of [band, dtmUnit, zFactor, tolerance, reference, averaging, adaptive.box, terrainMethod, burnChannels.box]) c.disabled = !hasDtm;
    tolerance.disabled = !hasDtm || terrainMethod.value === "off";
    for (const c of [referenceSize, toleranceFloor, toleranceCap]) c.disabled = !hasDtm || terrainMethod.value !== "adaptive" || rule.value !== "targetSize";
    align.box.disabled = !hasDtm;
    for (const c of [lineTolerance, lineLength, lineMaximum]) c.disabled = !hasDtm || !align.box.checked;
    for (const c of [method, variant, power]) c.disabled = hasDtm;
    variant.disabled = hasDtm || method.value !== "nn";
    for (const c of [useRim.box, flatten, separationOn.box, separation]) c.disabled = !nodes.box.checked;
    flatten.disabled = !nodes.box.checked || !useRim.box.checked;
    separation.disabled = !nodes.box.checked || !separationOn.box.checked;
    minimumEdge.disabled = rules.value === "legacy";
    featureSize.disabled = !refineNear.box.checked;
    passes.disabled = order.disabled = !coarsen.box.checked;
    // As the desktop: the trim turn and deviation serve Legacy trimming and Bounded simplification; the area and
    // elevation limits Bounded only.
    simplify.box.disabled = policy.value !== "legacy";
    for (const c of [trimTurn, trimDeviation]) c.disabled = policy.value === "preserve";
    for (const c of [geometryArea, geometryZ]) c.disabled = policy.value !== "bounded";
    meshFile.disabled = !toFile.checked;
    requireMapped.box.disabled = quadMode.value === "off";
    stripWidth.disabled = quadMode.value === "off";
    streetQuads.box.disabled = quadMode.value === "off";
    planning.disabled = quadMode.value === "off";
    autoFactor();
  };
  dtm.onchange = () => {
    fillBands();
    sync();
  };
  adaptive.box.addEventListener("change", () => (terrainMethod.value = adaptive.box.checked ? "adaptive" : "off"));
  terrainMethod.addEventListener("change", () => (adaptive.box.checked = terrainMethod.value !== "off"));
  // As the desktop: Legacy sizing takes the constant rule and Legacy patch routing; Unified planning needs Verified or
  // Strict sizing.
  rules.addEventListener("change", () => rules.value === "legacy" && ((rule.value = "constant"), (planning.value = "legacy")));
  planning.addEventListener("change", () => planning.value === "unified" && rules.value === "legacy" && ((rules.value = "verified"), rules.dispatchEvent(new Event("change"))));
  for (const c of [dtmUnit, adaptive.box, terrainMethod, rule, align.box, method, nodes.box, useRim.box, separationOn.box, rules, refineNear.box, coarsen.box, policy, toFile, inline, quadMode]) c.addEventListener("change", sync);
  subcatch.box.addEventListener("change", drawRegions);
  fillBands();
  drawRegions();
  sync();
  /** The dialog's options (meshDefaults' shape). */
  const read = () => ({
    boundary: boundary.value,
    pointLayers: points.read(),
    lineLayers: lines.read(),
    nodes: nodes.box.checked,
    conduits: conduits.box.checked,
    subcatchments: subcatch.box.checked,
    useRim: useRim.box.checked,
    flattenRadius: value(flatten),
    separationOn: separationOn.box.checked,
    separation: value(separation),
    mapNodes: mapNodes.box.checked,
    onlyCoupleable: onlyCoupleable.box.checked,
    interpolation: { method: method.value, power: value(power) || 2, laplace: variant.value === "laplace" },
    meshUnit: meshUnit.value,
    dtm: dtm.value ? { id: dtm.value, band: Number(band.value) || 1, dtmUnit: dtmUnit.value, zFactor: value(zFactor) } : null,
    burnChannels: burnChannels.box.checked,
    sizing: { rules: rules.value, minimum: value(minimum), maximum: value(maximum), minimumEdge: value(minimumEdge), transition: value(transition), refineNear: refineNear.box.checked, featureSize: value(featureSize), minimumAngle: value(angle), smoothing: value(smoothing), latticeSeeding: lattice.box.checked, coarsening: { enabled: coarsen.box.checked, passes: value(passes) || 3, order: order.value }, cellBudget: value(budget) },
    terrain: { method: terrainMethod.value, rule: rule.value, referenceSize: value(referenceSize), toleranceFloor: value(toleranceFloor), toleranceCap: value(toleranceCap), breaklines: align.box.checked, breaklineTolerance: lineTolerance.value.trim() === "" ? null : Number(lineTolerance.value), breaklineLength: lineLength.value.trim() === "" ? null : Number(lineLength.value), breaklineMaximum: value(lineMaximum), tolerance: tolerance.value.trim() === "" ? null : Number(tolerance.value), reference: reference.value, averagingSize: value(averaging) },
    policy: policy.value,
    geometryArea: value(geometryArea),
    geometryZ: value(geometryZ),
    simplify: simplify.box.checked,
    trimTurn: value(trimTurn),
    trimDeviation: value(trimDeviation),
    mannings: value(mannings),
    outlets: { where: outletWhere.value, slope: value(outletSlope) },
    initial: { mode: initialMode.value, value: value(initialValue) },
    regions: [...regionRows].map(([tag, r]) => ({ tag, n: r.n.value, value: r.value.value, infiltration: r.infiltration.value })),
    quads: {
      mode: quadMode.value,
      requireMapped: requireMapped.box.checked,
      regionLayer: regionLayer.value,
      regionSubcatchments: regionSubcatchments.value,
      conduitStripWidth: value(stripWidth),
      streetQuads: streetQuads.box.checked,
      planning: planning.value,
      corridors: corridorRows.map((r) => ({ layer: r.layer.value, features: r.features.value, kind: r.kind.value, width: value(r.width), across: value(r.across), along: value(r.along), tag: r.tag.value })),
    },
    output: toFile.checked ? "file" : "inline",
    meshFile: meshFile.value,
  });
  // ---- Footer
  const status = el("p", { className: "hint mesh-status", role: "status", textContent: unitNote || "" });
  const generate = el("button", { type: "button", className: "tb primary", textContent: "Generate", disabled: !!blocked });
  const cancel = el("button", { type: "button", className: "tb ghost", textContent: "Cancel generation", hidden: true });
  const close = el("button", { type: "button", className: "tb ghost", textContent: "Close" });
  const running = (on) => {
    generate.disabled = on || !!blocked;
    cancel.hidden = !on;
    close.disabled = on;
  };
  generate.onclick = async () => {
    running(true);
    report.replaceChildren(el("p", { className: "hint", textContent: "Generating…" }));
    let r;
    try {
      r = await onGenerate(read(), (text) => (status.textContent = text));
    } catch (e) {
      r = { error: e.message || String(e), lines: [] };
    }
    running(false);
    status.textContent = r.error || r.summary || "";
    report.replaceChildren(...(r.error ? [el("p", { className: "mesh-error", textContent: r.error })] : []), ...(r.lines || []).map((line) => el("p", { textContent: line })));
    // A run's report opens; a refused input leaves its tab in view, the reason in the status line.
    if (r.lines?.length) show(panels.length - 1);
  };
  cancel.onclick = () => {
    onCancel();
    status.textContent = "Generation canceled; the model is unchanged.";
  };
  close.onclick = onClose;
  show(0);
  const root = el("div", { className: "mesh-generate" }, tabs, ...panels.map(([, p]) => p), el("div", { className: "mesh-footer" }, status, el("div", { className: "mesh-actions" }, cancel, close, generate)));
  root.readOptions = read;
  return root;
}
