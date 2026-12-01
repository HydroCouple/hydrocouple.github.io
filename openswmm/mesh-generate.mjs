/**
 * Generate Mesh for the open model (interaction phase M2b), end to end and in the desktop's order
 * (meshgenerationdialog.cpp runMeshPipelineImpl): the terrain reference and the native grid, the request
 * (mesh-prep.mjs), MeshKit's native job, subcatchment region tags, Hilbert renumbering, vertex heights, node
 * coupling, Manning's n and the initial condition, and the [2D_*] sections (mesh-finish.mjs). No DOM: the mesh
 * worker runs it, the session adopts the sections (model.mjs adoptMesh).
 */
import { prepareMeshRequest } from "./mesh-prep.mjs";
import { averagedDem, demSampler, nativeRaster, automaticTolerance } from "./mesh-terrain.mjs";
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
 * Generate. `inputs`: prepareMeshRequest's (network rims and feature heights in project length units), plus
 * `unitSystem`, `crsMetersPerUnit`, `crs` (a label for SOURCE_CRS); `dem`: `{dem (mesh-terrain.mjs), zFactor
 * (DEM unit → mesh Z unit), reference: "averaged" | "full", averagingSize}` or null; `terrain`: `{mode:
 * "adaptive" | "off", tolerance (mesh Z units; null: automatic)}`; `interpolation`: `{method, power, laplace}`;
 * `flattenRadius`; `mapNodes`, `onlyCoupleable`, `couplingLaw`; `mannings`, `initial`, `regions`; `infiltration`:
 * `{options, defaults}` row texts. Returns `{sections, report, mesh}` or `{error, report?}`.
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
          tolerance = !adaptive ? 0 : inputs.terrain?.tolerance > 0 ? inputs.terrain.tolerance : automaticTolerance(ref.dem, d.zFactor, units.zMetersPerUnit);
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
  stampCells(m, { mannings: inputs.mannings ?? 0.035, initial: inputs.initial, regions: inputs.regions });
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
