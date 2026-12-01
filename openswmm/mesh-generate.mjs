/**
 * Generate Mesh for the open model (interaction phase M2b), end to end and in the desktop's order
 * (meshgenerationdialog.cpp runMeshPipelineImpl): the terrain reference and the native grid, the request
 * (mesh-prep.mjs), MeshKit's native job, subcatchment region tags, Hilbert renumbering, vertex heights, node
 * coupling, Manning's n and the initial condition, and the [2D_*] sections (mesh-finish.mjs). No DOM: the mesh
 * worker runs it, the session adopts the sections (model.mjs adoptMesh).
 */
import { prepareMeshRequest, CELL_CAP } from "./mesh-prep.mjs";
import { averagedDem, demSampler, nativeRaster, automaticTolerance, demOf } from "./mesh-terrain.mjs";
import { meshOfResult, floodRegions, reorderHilbert, vertexElevations, coupleNetwork, stampCells, meshSectionsText } from "./mesh-finish.mjs";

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
 * | "full", averagingSize}` or null; `terrain`: `{mode: "adaptive" | "off", tolerance (null: automatic)}`;
 * `interpolation`: `{method, power, laplace}`; `flattenRadius`; `mapNodes`, `onlyCoupleable`, `couplingLaw`;
 * `mannings`, `initial` `{mode, value}`, `regions` `[{tag, n, value}]`; `infiltration`: `{options, defaults}` row
 * texts. Heights are in the project's length unit (rims, feature Z, the terrain tolerance, the initial depth or
 * water surface, region values) and are written in the mesh's Z unit. Returns `{sections, report, mesh}` or
 * `{error, report?}`.
 */
export function generateMesh(meshkit, J, inputs) {
  const units = meshUnits(inputs.unitSystem, inputs.crsMetersPerUnit);
  if (units.error) return units;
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
        const adaptive = (inputs.terrain?.mode ?? "adaptive") === "adaptive",
          tolerance = !adaptive ? 0 : inputs.terrain?.tolerance > 0 ? inputs.terrain.tolerance * k : automaticTolerance(ref.dem, d.zFactor, units.zMetersPerUnit);
        terrainNote = "Terrain: " + (d.reference === "full" ? "full DEM" : ref.decimation + " × " + ref.decimation + " pixel average") + (adaptive ? ", elevation tolerance " + +tolerance.toPrecision(6) : ", no terrain refinement") + ".";
        return { raster, sample, demAt: (x, y) => sample(x, y) * d.zFactor, tolerance };
      }
    : null;
  const prep = prepareMeshRequest(J, {
    ...inputs,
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
  if (plan.regionSeeds.length) {
    const f = floodRegions(m, result.edgeVertices, plan.regionSeeds);
    report.seedsOutside = f.outside;
    report.seedsRepeated = f.repeated;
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
    cells: m.tri.length / 3,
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
    sizing: { rules: "legacy", minimum: us ? 20 : 6.096, maximum: 0, minimumEdge: 0, transition: 2, refineNear: false, featureSize: us ? 20 : 6.096, minimumAngle: 33, smoothing: 4, coarsening: { enabled: false, passes: 3, order: "legacyFlatness" }, cellBudget: CELL_CAP },
    terrain: { adaptive: true, tolerance: null, reference: "averaged", averagingSize: 0 },
    policy: "legacy",
    simplify: true,
    trimTurn: 5,
    trimDeviation: 0,
    mannings: 0.035,
    initial: { mode: "depth", value: 0 },
    regions: [], // [{tag, n, value, infiltration}]; "*" carries an infiltration row only
    output: "file",
    meshFile: entry.replace(/^.*\//, "").replace(/\.[^.]*$/, "") + ".2dm",
  };
}

const finite = (v) => v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v));
/**
 * The dialog's options `o` (meshDefaults' shape; lengths in the project's length unit) as generateMesh inputs:
 * `ctx` `{network (meshNetwork), unitSystem, metersPerUnit (crs.mjs modelLengthUnit), crs (label), vectors: [{id,
 * features}] (placed in model coordinates), entry}`. Returns `{inputs, dtm, meshFile}` (`dtm` `{id, band, zFactor,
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
    const auto = (o.dtm.dtmUnit === "ft" ? 0.3048 : 1) / units.zMetersPerUnit;
    dtm = { id: o.dtm.id, band: Number(o.dtm.band) || 1, zFactor: Number(o.dtm.zFactor) > 0 ? Number(o.dtm.zFactor) : auto, reference: o.terrain?.reference === "full" ? "full" : "averaged", averagingSize: L(o.terrain?.averagingSize) };
  }
  let meshFile = null;
  if (o.output === "file") {
    meshFile = String(o.meshFile || "").trim();
    if (!meshFile || meshFile.startsWith("/") || meshFile.split("/").includes("..") || /[\\:]/.test(meshFile)) return { error: "Name the mesh file with a path relative to the model, such as model.2dm." };
    if (meshFile === entry.replace(/^.*\//, "")) return { error: "The mesh file cannot be the model's own file." };
  }
  const regions = (o.regions || []).filter((r) => r.tag && r.tag !== "*" && (finite(r.n) || finite(r.value))).map((r) => ({ tag: r.tag, n: finite(r.n) ? Number(r.n) : NaN, value: finite(r.value) ? Number(r.value) : NaN }));
  const defaults = (o.regions || []).filter((r) => r.tag && String(r.infiltration || "").trim()).map((r) => r.tag + " " + String(r.infiltration).trim().replace(/\s+/g, " "));
  return {
    inputs: {
      unitSystem,
      crsMetersPerUnit: metersPerUnit,
      crs: crs || "",
      network,
      couplingLaw: network?.couplingLaw,
      boundary,
      policy: o.policy === "preserve" ? "preserve" : "legacy",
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
        coarsening: s.coarsening,
        cellBudget: Number(s.cellBudget) || CELL_CAP,
      },
      terrain: { mode: o.terrain?.adaptive === false ? "off" : "adaptive", tolerance: finite(o.terrain?.tolerance) && Number(o.terrain.tolerance) > 0 ? Number(o.terrain.tolerance) : null },
      mannings: Number(o.mannings ?? 0.035),
      initial: { mode: o.initial?.mode === "hgl" ? "hgl" : "depth", value: Number(o.initial?.value ?? 0) },
      regions,
      infiltration: { defaults },
    },
    dtm,
    meshFile,
  };
}

/**
 * The terrain band of a raster layer (rasters.mjs openRaster) for meshing: it must be in the model's EPSG coordinate
 * system (Q8: the browser does not reproject terrain). Returns `{dem}` or `{error}`.
 */
export function meshDem(raster, band, modelEpsg) {
  if (!modelEpsg || raster.epsg !== modelEpsg)
    return { error: "The terrain raster " + raster.name + " is in EPSG:" + raster.epsg + (modelEpsg ? ", not the model's EPSG:" + modelEpsg : ", and the model has no EPSG coordinate system") + ". Prepare the raster in the model's coordinate system." };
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
  if (Number.isFinite(report.cells)) lines.push("Cells: " + report.cells.toLocaleString("en-US") + " triangles · vertices: " + report.vertices.toLocaleString("en-US") + ".");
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
  if (report.linksUnfolded) lines.push("Conduit alignments unfolded (vertices stored backwards or a stray vertex): " + report.linksUnfolded + ".");
  const j = report.join;
  if (j && j.merged + j.snapped + j.crossings) lines.push("Constraint lines joined: " + j.merged + " vertices merged, " + j.snapped + " put on a line beside them, " + j.crossings + " crossings split.");
  const k = report.job;
  if (k) {
    lines.push("MeshKit " + k.algorithmVersion + ": " + k.inserted + " vertices inserted; constraint audit " + (k.constraintAuditPassed ? "passed" : "FAILED") + ".");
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
  }
  if (adopted) {
    lines.push("Adopted as one edit" + (meshFile ? ", the mesh in " + meshFile : ", inline in the model") + ": Undo puts the previous mesh back; Apply to model writes it.");
    if (adopted.dropped?.length) lines.push("Replaced: " + adopted.dropped.map((d) => d.section + " (" + d.rows + " row" + (d.rows === 1 ? "" : "s") + ")").join(", ") + ".");
  }
  return lines;
}
