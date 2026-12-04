/**
 * Generate Mesh for the open model (interaction phase M2b), end to end and in the desktop's order
 * (meshgenerationdialog.cpp runMeshPipelineImpl): the terrain reference and the native grid, the request
 * (mesh-prep.mjs), MeshKit's native job, subcatchment region tags, Hilbert renumbering, vertex heights, node
 * coupling, Manning's n and the initial condition, and the [2D_*] sections (mesh-finish.mjs). No DOM: the mesh
 * worker runs it, the session adopts the sections (model.mjs adoptMesh).
 */
import { prepareMeshRequest, CELL_CAP, polygonsOfRings } from "./mesh-prep.mjs";
import { averagedDem, demSampler, nativeRaster, automaticTolerance, demOf, blockGrid, verticalQuantum, leafResidualMedian } from "./mesh-terrain.mjs";
import { meshOfResult, floodRegions, reorderHilbert, vertexElevations, coupleNetwork, stampCells, meshSectionsText, tagRegions, tagPatchQuads, regionSeeds as quadRegionSeeds, cellCount } from "./mesh-finish.mjs";

/**
 * The units a generated mesh is written in, as the engine reads them back: a meter CRS writes `;; UNITS: SI (m)`
 * and every height in meters (the engine then scales nothing); any other CRS writes project units, which must
 * be the project's length unit (feet for US flow units, meters for SI), heights included. `crsMetersPerUnit`:
 * the CRS's linear unit (null: unknown, taken as the project's). Returns `{header, horizontalMetersPerUnit,
 * zMetersPerUnit, projectToZ}` or `{error}`.
 */
export function meshUnits(unitSystem, crsMetersPerUnit) {
  const project = unitSystem === "US" ? 0.3048 : 1;
  if (crsMetersPerUnit === 1) return { header: "SI (m)", horizontalMetersPerUnit: 1, zMetersPerUnit: 1, projectToZ: project };
  const unit = crsMetersPerUnit ?? project;
  if (Math.abs(unit / project - 1) > 1e-5)
    return { error: "The model's coordinates are in a unit the engine would misread: a mesh in project units must use " + (unitSystem === "US" ? "feet (US flow units)" : "meters (SI flow units)") + ". Choose a coordinate system in meters or in the project's length unit." };
  return { header: "project units", horizontalMetersPerUnit: unit, zMetersPerUnit: project, projectToZ: 1 };
}

/**
 * Generate. `inputs`: prepareMeshRequest's (lengths in model XY units), plus `unitSystem`, `crsMetersPerUnit`, `crs`
 * (a label for SOURCE_CRS); `dem`: `{dem (mesh-terrain.mjs), zFactor (DEM unit → mesh Z unit), reference: "averaged"
 * | "full", averagingSize}` or null; `terrain`: `{mode: "adaptive" | "blocks" | "off", tolerance (null: automatic,
 * adaptive only), policy: {mode: "constant" | "targetSize", referenceSize (XY), minimumTolerance, maximumTolerance}}`;
 * `interpolation`: `{method, power, laplace}`; `flattenRadius`; `mapNodes`, `onlyCoupleable`, `couplingLaw`;
 * `mannings`, `initial` `{mode, value}`, `regions` `[{tag, n, value}]`; `infiltration`: `{options, defaults}` row
 * texts. Heights are in the project's length unit (rims, feature Z, the terrain tolerance, the initial depth or
 * water surface, region values) and are written in the mesh's Z unit. Returns `{sections, report, mesh}` or
 * `{error, report?}`.
 */
export function generateMesh(meshkit, J, inputs) {
  const units = meshUnits(inputs.unitSystem, inputs.crsMetersPerUnit);
  if (units.error) return units;
  // The desktop refuses its size-weighted tolerance rule without adaptive terrain, a DEM and Verified or Strict sizing.
  if (inputs.terrain?.policy?.mode === "targetSize" && (!inputs.dem || (inputs.terrain.mode ?? "adaptive") !== "adaptive" || (inputs.sizing?.rules || "legacy") === "legacy"))
    return { error: "Size-weighted terrain tolerance requires adaptive terrain, a selected DEM and verified sizing." };
  const k = units.projectToZ,
    scaleZ = (p) => (Number.isFinite(p[2]) ? [p[0], p[1], p[2] * k] : [p[0], p[1]]);
  const network = { ...inputs.network, nodes: (inputs.network?.nodes || []).map((n) => ({ ...n, rim: Number.isFinite(n.rim) ? n.rim * k : null })) };
  const minimum = inputs.sizing?.minimum,
    d = inputs.dem;
  let terrainNote = null;
  const terrainFor = d
    ? (box) => {
        const ref = d.reference === "full" ? { dem: d.dem, decimation: 1 } : averagedDem(d.dem, d.averagingSize > 0 ? d.averagingSize : minimum, box);
        if (ref.error) return ref;
        const sample = demSampler(ref.dem),
          raster = nativeRaster(ref.dem, box, d.zFactor);
        if (raster.error) return raster;
        const mode = inputs.terrain?.mode ?? "adaptive",
          adaptive = mode === "adaptive",
          tolerance = !adaptive ? 0 : inputs.terrain?.tolerance > 0 ? inputs.terrain.tolerance * k : automaticTolerance(d.dem, d.zFactor, units.zMetersPerUnit, box);
        terrainNote = "Terrain: " + (d.reference === "full" ? "full DEM" : ref.decimation + " × " + ref.decimation + " pixel average") + (adaptive ? ", elevation tolerance " + +tolerance.toPrecision(6) : mode === "blocks" ? "" : ", no terrain refinement") + ".";
        // Legacy block sizing (the desktop's second method): the full DEM's block sizes become the size field's
        // terrain term, with output cells near half the size near features; no certification. It needs a tolerance.
        let blocks = null;
        if (mode === "blocks" && inputs.terrain?.tolerance > 0) {
          const grid = blockGrid(d.dem, box, d.zFactor);
          if (grid.error) return grid;
          const pixel = (grid.dx + grid.dy) / 2,
            level = Math.floor(Math.log2((0.5 * inputs.sizing.featureSize) / pixel));
          blocks = { ...grid, tolerance: inputs.terrain.tolerance * k, outputLevel: Number.isFinite(level) ? Math.min(6, Math.max(1, level)) : 1 };
          terrainNote += " Legacy block sizing over the full DEM (" + grid.columns + " × " + grid.rows + " pixels), elevation tolerance " + +blocks.tolerance.toPrecision(6) + ".";
        } else if (mode === "blocks") terrainNote += " Legacy block sizing needs an elevation tolerance: none was given, so the terrain does not size the mesh.";
        // The desktop's size-weighted rule (experimental): the tolerance scales with the footprint's target size.
        const p = inputs.terrain?.policy,
          policy = p?.mode === "targetSize" ? { mode: "targetSize", referenceSize: p.referenceSize, minimumTolerance: (p.minimumTolerance || 0) * k, maximumTolerance: (p.maximumTolerance || 0) * k } : null;
        if (policy) terrainNote += " Tolerance scaled with the target cell size (" + +tolerance.toPrecision(6) + " at " + +policy.referenceSize.toPrecision(6) + (policy.minimumTolerance ? ", at least " + +policy.minimumTolerance.toPrecision(6) : "") + (policy.maximumTolerance ? ", at most " + +policy.maximumTolerance.toPrecision(6) : "") + ").";
        // Terrain break lines (M2d-B), as the desktop's "Align edges with terrain features": detected on the window
        // (minimum-size blocks averaged, unless Legacy block sizing reads the full DEM), ranked by their step on the full
        // DEM, at most the cell budget ÷ 200 unless set; the job trims them and keeps them as non-barrier edges.
        let breaklines = null;
        const b = inputs.terrain?.breaklines;
        if (b?.enabled) {
          const minCell = inputs.sizing.minimum,
            pixel = (Math.abs(d.dem.resolution[0]) + Math.abs(d.dem.resolution[1])) / 2,
            decimation = mode === "blocks" && inputs.terrain?.tolerance > 0 ? 1 : Math.max(1, Math.floor(minCell / pixel)),
            grid = blockGrid(d.dem, box, d.zFactor, decimation),
            full = decimation > 1 ? blockGrid(d.dem, box, d.zFactor) : grid;
          if (grid.error) return grid;
          if (full.error) return full;
          const relief = leafResidualMedian(d.dem, box, d.zFactor),
            lineTolerance = b.tolerance > 0 ? b.tolerance * k : Math.max(0.1 / units.zMetersPerUnit, 3 * verticalQuantum(d.dem, d.zFactor, box), Number.isFinite(relief) ? relief : 0),
            minLength = b.minimumLength > 0 ? b.minimumLength : 4 * minCell,
            found = meshkit.extractTerrainLines({ grid, tolerance: lineTolerance, lowRatio: 0.7, minPixels: Math.max(5, Math.floor(minLength / (Math.SQRT2 * pixel * decimation))) });
          if (!found.ok) return { error: "Terrain break lines: " + found.message };
          const budget = Math.min(CELL_CAP, Math.max(1000, Math.round(inputs.sizing.cellBudget || CELL_CAP))),
            ranked = meshkit.rankTerrainLines({ lines: found.lines, grid: full, offset: minCell, maxKeep: b.maximum > 0 ? b.maximum : Math.max(1, Math.floor(budget / 200)) });
          if (!ranked.ok) return { error: "Terrain break lines: " + ranked.message };
          breaklines = { lines: ranked.lines, minimumLength: b.minimumLength > 0 ? b.minimumLength : 0 };
          terrainNote += " Break lines: " + found.lines.length + " found at a detection tolerance of " + +lineTolerance.toPrecision(6) + (decimation > 1 ? " on " + decimation + " × " + decimation + " pixel averages" : "") + ", the " + ranked.kept + " strongest kept.";
        }
        return { raster, sample, demAt: (x, y) => sample(x, y) * d.zFactor, tolerance, blocks, policy, breaklines };
      }
    : null;
  // Corridors (M2c): the desktop's swept and bank-pair patches, built natively and inserted as given.
  const patches = [];
  for (const c of inputs.quads?.corridors || []) {
    const spec = { across: c.across, along: c.along || 0, tag: c.tag || "" },
      p = c.kind === "bankPair" ? meshkit.makeBankPairPatch({ ...spec, bankA: c.bankA.flat(), bankB: c.bankB.flat() }) : meshkit.makeSweptPatch({ ...spec, centreline: c.centreline.flat(), width: c.width });
    if (!p.ok) return { error: "Corridor " + (c.label || c.tag || patches.length + 1) + ": " + p.message };
    patches.push(p);
  }
  const prep = prepareMeshRequest(J, {
    ...inputs,
    simplifyConstraints: (spec) => meshkit.simplifyConstraints(spec),
    bounded: inputs.bounded && { ...inputs.bounded, zDeviation: (inputs.bounded.zDeviation || 0) * k },
    quads: { ...inputs.quads, patches },
    network,
    points: (inputs.points || []).map(scaleZ),
    lines: (inputs.lines || []).map((l) => l.map(scaleZ)),
    terrainFor,
    metadata: { horizontalMetresPerUnit: units.horizontalMetersPerUnit, verticalMetresPerUnit: units.zMetersPerUnit, crs: inputs.crs || "" },
  });
  if (prep.error) return prep;
  const { request, plan, report } = prep;
  if (terrainNote) report.notes.push(terrainNote);
  const result = meshkit.runJob(request);
  if (!result.ok) return { error: "MeshKit refused the mesh: " + result.message + (result.code ? " (" + result.code + ")" : ""), report: { ...report, job: result.report } };
  const m = meshOfResult(result);
  // Heights authored on source points (rims, feature Z), keyed by the delivered vertex.
  const authored = new Map();
  plan.sourceHeights.forEach((z, i) => Number.isFinite(z) && authored.set(result.sourceVertex[i], z));
  // Tags: quad regions' cells (their ids), corridor quads, then the floods: subcatchment seeds, then each tagged
  // region's interior (the desktop's order; a tagged cell keeps its tag).
  tagRegions(m, result.labels);
  report.corridorQuads = tagPatchQuads(m, plan.patches);
  const regionSeedList = quadRegionSeeds(plan.quadRegions).map((s) => ({ ...s, id: "region:" + s.tag }));
  if (plan.regionSeeds.length || regionSeedList.length) {
    const f = floodRegions(m, result.edgeVertices, [...plan.regionSeeds, ...regionSeedList]),
      subcatchments = new Set(plan.regionSeeds.map((s) => s.id));
    report.seedsOutside = f.outside.filter((id) => subcatchments.has(id));
    report.seedsRepeated = f.repeated.filter((id) => subcatchments.has(id));
  }
  const vmap = reorderHilbert(m);
  const heights = vertexElevations(m, {
    authored: new Map([...authored].map(([v, z]) => [vmap[v], z])),
    seeds: plan.seeds,
    dem: plan.terrain ? { sample: plan.terrain.sample, zFactor: d.zFactor } : null,
    interpolation: inputs.interpolation,
    rims: plan.rimNodes,
    flattenRadius: inputs.nodes?.useRim === false ? 0 : inputs.flattenRadius ?? 0,
  });
  if (heights.error) return { error: heights.error, report };
  if (heights.filled) report.notes.push(heights.filled + " vertices with no DEM sample were interpolated from their neighbors.");
  const mapped = coupleNetwork(m, { nodeMarker: plan.nodeMarker, nodes: network.nodes, mapNodes: inputs.mapNodes !== false, onlyCoupleable: inputs.onlyCoupleable !== false, authorCdArea: String(inputs.couplingLaw || "").toUpperCase() !== "WEIR_ORIFICE" });
  const initial = inputs.initial || { mode: "depth", value: 0 };
  stampCells(m, {
    mannings: inputs.mannings ?? 0.035,
    initial: { ...initial, value: initial.value * k },
    regions: (inputs.regions || []).map((r) => ({ ...r, value: Number.isFinite(r.value) ? r.value * k : r.value })),
  });
  const sections = meshSectionsText(m, { header: { units: units.header, crs: inputs.crs }, infiltration: inputs.infiltration });
  Object.assign(report, {
    vertices: m.x.length,
    cells: cellCount(m),
    triangles: m.nt,
    quads: cellCount(m) - m.nt,
    vertexCouplings: m.vertexCoupling.size,
    cellCouplings: m.cellCoupling.length,
    nodesOutsideMesh: mapped?.outside || [],
    sharedCells: mapped?.sharedCells || 0,
    tagged: m.tag.filter(Boolean).length,
    job: result.report,
  });
  return { sections, report, mesh: m };
}

// ---- The dialog (M2b-3) ----

/** The dialog's starting values (the desktop's seeds) in the project's length unit (feet for US flow units). */
export function meshDefaults(unitSystem, entry = "model.inp") {
  const us = unitSystem === "US",
    f = us ? 1 / 0.3048 : 1;
  return {
    boundary: "extent",
    pointLayers: [],
    lineLayers: [],
    nodes: true,
    conduits: true,
    subcatchments: true,
    useRim: true,
    flattenRadius: 5 * f,
    separationOn: true,
    separation: 2 * f,
    mapNodes: true,
    onlyCoupleable: true,
    interpolation: { method: "idw", power: 2, laplace: false },
    meshUnit: "auto",
    dtm: null, // {id, band, dtmUnit: "m" | "ft", zFactor (0: automatic)}
    burnChannels: false, // burn the model's open channels into the DTM before meshing (burn-job.mjs)
    sizing: { rules: "legacy", minimum: us ? 20 : 6.096, maximum: 0, minimumEdge: 0, transition: 2, refineNear: false, featureSize: us ? 20 : 6.096, minimumAngle: 33, smoothing: 4, latticeSeeding: true, coarsening: { enabled: false, passes: 3, order: "legacyFlatness" }, cellBudget: CELL_CAP },
    terrain: { method: "adaptive", tolerance: null, reference: "averaged", averagingSize: 0, rule: "constant", referenceSize: us ? 10 / 0.3048 : 10, toleranceFloor: 0, toleranceCap: 0, breaklines: true, breaklineTolerance: null, breaklineLength: null, breaklineMaximum: 0 },
    policy: "legacy",
    simplify: true,
    trimTurn: 5,
    trimDeviation: 0,
    geometryArea: 0.1,
    geometryZ: 0,
    mannings: 0.035,
    initial: { mode: "depth", value: 0 },
    regions: [], // [{tag, n, value, infiltration}]; "*" carries an infiltration row only
    outlets: { where: "none", slope: 0.01 }, // B7: NORMAL_FLOW on south-facing outer edges or the whole perimeter
    // M2c: the desktop's default quad mode (corridors, strips and open blocks), regions, corridors.
    quads: { mode: "blocks", requireMapped: false, regionLayer: "", regionSubcatchments: "", corridors: [], conduitStripWidth: us ? 10 : 3.048, streetQuads: true, planning: "legacy" },
    output: "file",
    meshFile: entry.replace(/^.*\//, "").replace(/\.[^.]*$/, "") + ".2dm",
  };
}

const finite = (v) => v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v));
/**
 * The dialog's options `o` (meshDefaults' shape; lengths in the project's length unit) as generateMesh inputs:
 * `ctx` `{network (meshNetwork), unitSystem, metersPerUnit (crs.mjs modelLengthUnit), crs (label), vectors: [{id,
 * features}] (placed in model coordinates), entry}`. Returns `{inputs, dtm, burn, meshFile}` (`dtm` `{id, band, zFactor,
 * reference, averagingSize}` for the worker to open, or null) or `{error}`.
 */
export function assembleInputs(o, ctx) {
  const { network, unitSystem, metersPerUnit, crs, vectors = [], entry = "model.inp" } = ctx;
  const units = meshUnits(unitSystem, metersPerUnit);
  if (units.error) return units;
  const unitName = (m) => (m === 1 ? "meters" : "feet");
  if (o.meshUnit && o.meshUnit !== "auto" && (o.meshUnit === "ft" ? 0.3048 : 1) !== units.zMetersPerUnit)
    return { error: "The engine reads this mesh's elevations in " + unitName(units.zMetersPerUnit) + " (" + (units.header === "SI (m)" ? "the coordinate system is in meters" : "the project's length unit") + "), so the mesh vertical unit must be " + unitName(units.zMetersPerUnit) + " or Automatic." };
  const xy = (unitSystem === "US" ? 0.3048 : 1) / metersPerUnit,
    L = (v) => (finite(v) ? Number(v) * xy : 0);
  const layer = (id) => vectors.find((v) => v.id === id);
  let boundary;
  if (o.boundary === "extent") boundary = { source: "extent" };
  else if (o.boundary === "subcatchments") boundary = { source: "subcatchments" };
  else {
    const v = layer(o.boundary);
    if (!v) return { error: "Choose the boundary polygon layer." };
    boundary = { source: "polygons", polygons: v.features.flatMap((f) => f.parts.polygons) };
  }
  const vertex = (useZ) => (p) => (useZ && Number.isFinite(p[2]) ? [p[0], p[1], p[2]] : [p[0], p[1]]);
  const gather = (list, key) =>
    (list || []).flatMap(({ id, useZ }) => {
      const v = layer(id);
      if (!v) return [];
      return v.features.flatMap((f) => f.parts[key]).map((g) => (key === "points" ? vertex(useZ)(g) : g.map(vertex(useZ))));
    });
  const s = o.sizing || {};
  let dtm = null;
  if (o.dtm?.id) {
    dtm = { id: o.dtm.id, band: Number(o.dtm.band) || 1, zFactor: dtmZFactor(o.dtm.dtmUnit, o.dtm.zFactor, units.zMetersPerUnit), reference: o.terrain?.reference === "full" ? "full" : "averaged", averagingSize: L(o.terrain?.averagingSize) };
  }
  let meshFile = null;
  if (o.output === "file") {
    meshFile = String(o.meshFile || "").trim();
    if (!meshFile || meshFile.startsWith("/") || meshFile.split("/").includes("..") || /[\\:]/.test(meshFile)) return { error: "Name the mesh file with a path relative to the model, such as model.2dm." };
    if (meshFile === entry.replace(/^.*\//, "")) return { error: "The mesh file cannot be the model's own file." };
  }
  const regions = (o.regions || []).filter((r) => r.tag && r.tag !== "*" && (finite(r.n) || finite(r.value))).map((r) => ({ tag: r.tag, n: finite(r.n) ? Number(r.n) : NaN, value: finite(r.value) ? Number(r.value) : NaN }));
  const defaults = (o.regions || []).filter((r) => r.tag && String(r.infiltration || "").trim()).map((r) => r.tag + " " + String(r.infiltration).trim().replace(/\s+/g, " "));
  // Quads (M2c): quad regions from a polygon layer's features (fields h | quad_spacing, cells, tag; values in the model's
  // units) and named subcatchments (subcatch_<ID>); corridors from line layers (centerlines swept to a width, or a
  // bank pair); lengths entered in the project's unit.
  const qo = o.quads || {},
    quadRegions = [],
    corridors = [];
  if (qo.regionLayer) {
    const v = layer(qo.regionLayer);
    if (!v) return { error: "Choose the quad region layer." };
    for (const f of v.features) {
      const p = f.properties || {},
        h = finite(p.h) ? Number(p.h) : finite(p.quad_spacing) ? Number(p.quad_spacing) : 0;
      for (const [outer, ...holes] of f.parts.polygons) quadRegions.push({ ring: outer, holes, spacing: h > 0 ? h : 0, cells: p.cells ?? "", tag: p.tag === null || p.tag === undefined ? "" : String(p.tag), label: "feature " + f.id });
    }
  }
  for (const raw of String(qo.regionSubcatchments || "").split(",")) {
    const id = raw.trim();
    if (!id) continue;
    const sc = (network?.subcatchments || []).find((x) => x.id === id);
    if (!sc) return { error: "Quad region: subcatchment '" + id + "' not found." };
    const poly = polygonsOfRings(sc.rings || [])[0];
    if (!poly) return { error: "Quad region: subcatchment '" + id + "' has no polygon." };
    quadRegions.push({ ring: poly.outer, holes: poly.holes, spacing: 0, cells: "", tag: "subcatch_" + id, label: "subcatchment " + id });
  }
  for (const [i, c] of (qo.corridors || []).entries()) {
    const v = layer(c.layer),
      name = "row " + (i + 1);
    if (!v) return { error: "Corridor " + name + ": choose its line layer." };
    const wanted = String(c.features || "").split(",").map((x) => x.trim()).filter(Boolean),
      features = v.features.filter((f) => !wanted.length || wanted.includes(String(f.id))),
      missing = wanted.find((w) => !features.some((f) => String(f.id) === w));
    if (missing) return { error: "Corridor " + name + ": the layer has no feature " + missing + "." };
    const lines = features.flatMap((f) => f.parts.lines.map((l) => ({ line: l.map((q) => [q[0], q[1]]), f }))),
      across = Number(c.across),
      along = L(c.along);
    if (!(Number.isInteger(across) && across >= 1)) return { error: "Corridor " + name + ": quads across must be a whole number of at least 1." };
    if (c.kind === "bankPair") {
      if (lines.length !== 2) return { error: "Corridor " + name + ": a bank pair needs exactly two lines; " + lines.length + " are selected." };
      corridors.push({ kind: "bankPair", bankA: lines[0].line, bankB: lines[1].line, across, along, tag: String(c.tag || ""), label: name });
      continue;
    }
    if (!lines.length) return { error: "Corridor " + name + ": the layer has no line features." };
    for (const { line, f } of lines) {
      const p = f.properties || {},
        width = finite(p.width) && Number(p.width) > 0 ? Number(p.width) : L(c.width);
      if (!(width > 0)) return { error: "Corridor " + name + ": the width must be positive." };
      corridors.push({ kind: "swept", centreline: line, width, across, along, tag: p.tag === null || p.tag === undefined || p.tag === "" ? String(c.tag || "") : String(p.tag), label: name + " (feature " + f.id + ")" });
    }
  }
  return {
    inputs: {
      quads: { mode: qo.mode || "off", requireMapped: !!qo.requireMapped, regions: quadRegions, corridors, conduitStripWidth: L(finite(qo.conduitStripWidth) ? Number(qo.conduitStripWidth) : unitSystem === "US" ? 10 : 3.048), streetQuads: qo.streetQuads !== false, planning: qo.planning === "unified" ? "unified" : "legacy" },
      unitSystem,
      crsMetersPerUnit: metersPerUnit,
      crs: crs || "",
      network,
      couplingLaw: network?.couplingLaw,
      boundary,
      policy: o.policy === "preserve" || o.policy === "bounded" ? o.policy : "legacy",
      bounded: { areaPercent: finite(o.geometryArea) ? Number(o.geometryArea) : 0.1, zDeviation: Number(o.geometryZ) > 0 ? Number(o.geometryZ) : 0 },
      simplify: o.simplify !== false,
      trimTurn: Number(o.trimTurn ?? 5),
      trimDeviation: L(o.trimDeviation),
      nodes: { enabled: o.nodes !== false, useRim: o.useRim !== false, separation: o.separationOn ? L(o.separation) : 0 },
      conduits: o.conduits !== false,
      subcatchments: o.subcatchments !== false,
      points: gather(o.pointLayers, "points"),
      lines: gather(o.lineLayers, "lines"),
      flattenRadius: o.useRim !== false ? L(o.flattenRadius) : 0,
      mapNodes: o.mapNodes !== false,
      onlyCoupleable: o.onlyCoupleable !== false,
      interpolation: o.interpolation,
      sizing: {
        rules: s.rules || "legacy",
        minimum: L(s.minimum),
        maximum: L(s.maximum),
        minimumEdge: L(s.minimumEdge),
        transition: Number(s.transition),
        refineNear: !!s.refineNear,
        featureSize: L(s.featureSize),
        minimumAngle: Number(s.minimumAngle ?? 33),
        smoothing: Number(s.smoothing ?? 4),
        latticeSeeding: s.latticeSeeding !== false,
        coarsening: s.coarsening,
        cellBudget: Number(s.cellBudget) || CELL_CAP,
      },
      terrain: {
        mode: o.terrain?.method ?? (o.terrain?.adaptive === false ? "off" : "adaptive"),
        tolerance: finite(o.terrain?.tolerance) && Number(o.terrain.tolerance) > 0 ? Number(o.terrain.tolerance) : null,
        breaklines: { enabled: o.terrain?.breaklines !== false, tolerance: Number(o.terrain?.breaklineTolerance) > 0 ? Number(o.terrain.breaklineTolerance) : 0, minimumLength: Number(o.terrain?.breaklineLength) > 0 ? L(Number(o.terrain.breaklineLength)) : 0, maximum: Math.max(0, Math.round(Number(o.terrain?.breaklineMaximum) || 0)) },
        policy: { mode: o.terrain?.rule === "targetSize" ? "targetSize" : "constant", referenceSize: L(finite(o.terrain?.referenceSize) ? Number(o.terrain.referenceSize) : unitSystem === "US" ? 10 / 0.3048 : 10), minimumTolerance: Number(o.terrain?.toleranceFloor) || 0, maximumTolerance: Number(o.terrain?.toleranceCap) || 0 },
      },
      mannings: Number(o.mannings ?? 0.035),
      initial: { mode: o.initial?.mode === "hgl" ? "hgl" : "depth", value: Number(o.initial?.value ?? 0) },
      regions,
      infiltration: { defaults },
    },
    dtm,
    burn: !!dtm && !!o.burnChannels, // channels burned into the DTM first (only with one)
    meshFile,
  };
}

/** A DTM's Z factor (DEM unit → mesh Z unit): the one entered, else the DEM's unit ("m" or "ft") over the mesh's. */
export const dtmZFactor = (dtmUnit, zFactor, zMetersPerUnit) => (Number(zFactor) > 0 ? Number(zFactor) : (dtmUnit === "ft" ? 0.3048 : 1) / zMetersPerUnit);

/** Why a raster cannot serve the model: it must be in the model's EPSG coordinate system (Q8). "" when it can. */
export function rasterCrsError(raster, modelEpsg) {
  if (!modelEpsg || raster.epsg !== modelEpsg)
    return "The terrain raster " + raster.name + " is in EPSG:" + raster.epsg + (modelEpsg ? ", not the model's EPSG:" + modelEpsg : ", and the model has no EPSG coordinate system") + ". Prepare the raster in the model's coordinate system.";
  return "";
}

/**
 * The terrain band of a raster layer (rasters.mjs openRaster) for meshing: it must be in the model's EPSG coordinate
 * system (Q8: the browser does not reproject terrain). Returns `{dem}` or `{error}`.
 */
export function meshDem(raster, band, modelEpsg) {
  const crs = rasterCrsError(raster, modelEpsg);
  if (crs) return { error: crs };
  if (!(band >= 1 && band <= raster.bands.length)) return { error: "The terrain raster has no band " + band + "." };
  return { dem: demOf(raster, band - 1) };
}

const listed = (ids, max = 20) => ids.slice(0, max).join(", ") + (ids.length > max ? " … (" + ids.length + " in all)" : "");
/**
 * The Report tab's lines for a run (generateMesh's report; `adopted` the session's adoptMesh result or null, and the
 * mesh file), as the desktop's final report: counts, what each input became, MeshKit's checks and what the adoption
 * replaced.
 */
export function reportLines(report = {}, { adopted = null, meshFile = null } = {}) {
  const lines = [];
  const n = (v) => v.toLocaleString("en-US");
  if (Number.isFinite(report.cells)) lines.push("Cells: " + (report.quads ? n(report.triangles) + " triangles and " + n(report.quads) + " quads" : n(report.cells) + " triangles") + " · vertices: " + n(report.vertices) + ".");
  if (Number.isFinite(report.nodesPinned)) lines.push("Nodes pinned as vertices: " + report.nodesPinned + "; coupled at a vertex: " + (report.vertexCouplings ?? 0) + ", in a cell: " + (report.cellCouplings ?? 0) + (report.sharedCells ? " (" + report.sharedCells + " cells hold several nodes)" : "") + ".");
  for (const note of report.notes || []) lines.push(note);
  const lists = [
    ["nodesOutside", "Nodes outside the boundary (not pinned)"],
    ["nodesInHoles", "Nodes in holes (not pinned)"],
    ["nodesDemoted", "Nodes closer than the separation (coupled to their cell instead)"],
    ["linksSkipped", "Links not used (an end outside the domain)"],
    ["seedsOutside", "Subcatchments whose seed lies outside the mesh"],
    ["seedsRepeated", "Subcatchments whose seed lies in a region another one tagged"],
    ["nodesOutsideMesh", "Nodes the mapper found outside the mesh"],
  ];
  for (const [key, text] of lists) if (report[key]?.length) lines.push(text + ": " + listed(report[key]) + ".");
  if (report.pointsDropped) lines.push("Constraint points outside the domain or in a hole: " + report.pointsDropped + " dropped.");
  if (report.pointsMerged) lines.push("Constraint points within a hundredth of the minimum size of another: " + report.pointsMerged + " merged.");
  if (report.linesSkipped) lines.push("Constraint lines not used (an end outside the domain): " + report.linesSkipped + ".");
  if (report.segmentsOutside) lines.push("Line segments outside the domain dropped: " + report.segmentsOutside + ".");
  const bd = report.bounded;
  if (bd) lines.push("Bounded simplification: " + n(bd.removed) + (bd.removed === 1 ? " vertex" : " vertices") + " removed (largest deviation " + +bd.deviation.toPrecision(6) + ", largest ring area change " + +bd.areaChange.toPrecision(6) + "); the independent audit passed over " + n(bd.features) + " features and " + n(bd.segments) + " segments.");
  if (report.linksUnfolded) lines.push("Conduit alignments unfolded (vertices stored backwards or a stray vertex): " + report.linksUnfolded + ".");
  const j = report.join;
  if (j && j.merged + j.snapped + j.crossings) lines.push("Constraint lines joined: " + j.merged + " vertices merged, " + j.snapped + " put on a line beside them, " + j.crossings + " crossings split.");
  const k = report.job;
  if (k) {
    lines.push("MeshKit " + k.algorithmVersion + ": " + (k.latticeSeeds ? k.latticeSeeds + " lattice points seeded, " : "") + k.inserted + " vertices inserted; constraint audit " + (k.constraintAuditPassed ? "passed" : "FAILED") + ".");
    const issues = [
      ["sizeConflicts", "size"],
      ["transitionConflicts", "transition"],
      ["edgeConflicts", "edge"],
      ["terrainConflicts", "terrain"],
      ["terrainUnknown", "unknown terrain"],
    ].filter(([key]) => k[key] > 0);
    lines.push(issues.length ? "Exceptions: " + issues.map(([key, text]) => k[key] + " " + text).join(", ") + "." : "No size, transition, edge or terrain exceptions.");
    if (k.belowMinimum > 0) lines.push("Advisory: " + k.belowMinimum.toLocaleString("en-US") + " cells are smaller than the minimum target (required geometry and shape repair can make them so).");
    if (k.largestAdjacentRatio > 0) lines.push("Largest adjacent size ratio: " + +k.largestAdjacentRatio.toPrecision(4) + ".");
    const outcome = {
      accepted: (d) => "mapped quads (" + n(d.cells) + " cells)",
      repaired: (d) => "mapped quads after repair (" + n(d.cells) + " cells)",
      triangles: (d) => "left to triangles" + (d.reason ? ": " + d.reason.replace(/\.$/, "") : ""),
      requiredFailure: (d) => "required mapped quads failed" + (d.reason ? ": " + d.reason.replace(/\.$/, "") : ""),
    };
    // The planner's untagged sources are "region:<index>": the request's quad regions, then its open blocks.
    const own = report.quadRegions || 0,
      named = (s) => {
        const i = /^region:(\d+)$/.exec(s)?.[1];
        return i === undefined ? "Quad region " + s : Number(i) < own ? "Quad region #" + (Number(i) + 1) : "Open block " + (Number(i) - own + 1);
      };
    const planning = (k.planning || []).filter((d) => !d.source.startsWith("conduit:") && d.source !== "terrain bank pair");
    for (const d of planning.slice(0, 20)) lines.push(named(d.source) + ": " + (outcome[d.disposition]?.(d) ?? d.disposition) + ".");
    if (planning.length > 20) lines.push("… and " + (planning.length - 20) + " more planning decisions.");
    // Conduit strips (the desktop logs each one dropped): the counts, then the dropped ones the list kept.
    if (k.openBlocksPlaced) lines.push("Open blocks (the desktop's pilot pass): " + n(k.openBlocksPlaced) + " placed, " + n(k.openBlocksEmbedded) + " embedded, " + n(k.openBlockQuads) + " quads.");
    if (k.breaklineStrips || k.breaklineStripsDropped) lines.push("Quads between facing break lines: " + n(k.breaklineStrips) + " strips placed, " + n(k.breaklineStripsDropped) + " dropped.");
    if (k.terrainLines) lines.push("Terrain break lines kept as mesh edges: " + n(k.terrainLinesKept) + " pieces of " + n(k.terrainLines) + " lines (" + n(k.terrainLinesDropped) + " dropped near features, patches or as too short).");
    if (k.stripsPlaced || k.stripsDropped) {
      lines.push("Conduit strips: " + n(k.stripsPlaced) + " placed, " + n(k.stripsDropped) + " dropped.");
      const dropped = (k.planning || []).filter((d) => d.source.startsWith("conduit:") && d.disposition !== "accepted");
      for (const d of dropped.slice(0, 20)) lines.push("Conduit strip " + (report.conduitPaths?.[d.source.slice(8)] ?? d.source.slice(8)) + " dropped: " + d.reason.replace(/\.$/, "") + ".");
      if (k.stripsDropped > Math.min(20, dropped.length)) lines.push("… and " + n(k.stripsDropped - Math.min(20, dropped.length)) + " more dropped strips.");
    }
  }
  if (report.corridorQuads) lines.push("Corridor quads tagged: " + n(report.corridorQuads) + ".");
  if (adopted) {
    lines.push("Adopted as one edit" + (meshFile ? ", the mesh in " + meshFile : ", inline in the model") + ": Undo puts the previous mesh back; Apply to model writes it.");
    if (adopted.dropped?.length) lines.push("Replaced: " + adopted.dropped.map((d) => d.section + " (" + d.rows + " row" + (d.rows === 1 ? "" : "s") + ")").join(", ") + ".");
  }
  return lines;
}
