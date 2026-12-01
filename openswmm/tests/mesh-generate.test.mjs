// Generate Mesh for the open model (interaction phase M2b-2), as the desktop's meshgenerationdialog.cpp worker
// with MeshKit's pslgprep / generator joining / meshreorder / InpMeshWriter and the GUI's meshnodemapper: the path
// rules (straightness trimming, unfolding, minimum-length resampling, separation, snapping), exact orientation and
// constraint joining (Legacy and Preserve), the boundary dissolve, conditioning and extent box, the request (node
// order, markers, the rim rule, links, holes, sizing per rule), the terrain reference and the native grid, the
// region flood, Hilbert renumbering, heights (DEM with its coverage fill and the flatten rule; IDW without one), the
// node mapper, the written sections, the topology-replacement refusals and adoption as one undoable edit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import createMesh from "../vendor/mesh/meshkit.mjs";
import J from "../vendor/jsts/jsts.mjs";
import { ModelSession } from "../model.mjs";
import { trimByStraightness, unfoldPolyline, resampleMinLength, greedyMinSeparation, snapAndDedupe, orientExact, joinConstraints, prepareDomains, prepareMeshRequest, conditionRegion, sizingError, polygonsOfRings } from "../mesh-prep.mjs";
import { averagedDem, demSampler, nativeRaster, verticalQuantum, automaticTolerance, blockGrid, leafResidualMedian } from "../mesh-terrain.mjs";
import { floodRegions, reorderHilbert, vertexElevations, mapNodesToMesh, coupleNetwork, stampCells, meshSectionsText, meshOfCells, tagPatchQuads, cellCount } from "../mesh-finish.mjs";
import { topologyReplacementError, stripSections, adoptedDeck, splitRings } from "../mesh-adopt.mjs";
import { generateMesh, meshUnits } from "../mesh-generate.mjs";

const square = (x, y, w) => [
  [x, y],
  [x + w, y],
  [x + w, y + w],
  [x, y + w],
];
const area = (ring) => Math.abs(ring.reduce((a, p, i) => a + p[0] * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * p[1], 0) / 2);
let meshkit;
const kit = async () => (meshkit ??= await createMesh());
const decoder = new TextDecoder();
async function open(extra = "") {
  const text = decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url))) + extra;
  const s = new ModelSession(await create());
  s.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return s;
}

test("paths: straightness trimming, unfolding, minimum-length resampling, separation and snapping", () => {
  // Collinear midpoints of a square go; the corners (a 90° turn) stay; a ring keeps at least three vertices.
  const ring = [[0, 0], [5, 0], [10, 0], [10, 5], [10, 10], [5, 10], [0, 10], [0, 5]];
  assert.deepEqual(trimByStraightness(ring, 5, 0, [], true).pts, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  // A 0.3 bump survives a 0.2 deviation cap, goes under a 0.5 cap; an open path keeps its ends.
  const bump = [[0, 0], [5, 0.3], [10, 0]];
  assert.equal(trimByStraightness(bump, 10, 0.2).pts.length, 3);
  assert.deepEqual(trimByStraightness(bump, 10, 0.5).pts, [[0, 0], [10, 0]]);
  assert.equal(trimByStraightness(bump, 0, 0).removed, 0, "turn 0 is off (Preserve)");
  // Interior vertices stored backwards are reversed; a spike that turns back more than 150° goes.
  assert.deepEqual(unfoldPolyline([[0, 0], [8, 0], [4, 0], [12, 0]]).pts, [[0, 0], [4, 0], [8, 0], [12, 0]]);
  const spike = unfoldPolyline([[0, 0], [3, 0], [6, 0], [5, 0.01], [10, 0]]);
  assert.ok(spike.changed);
  assert.deepEqual(spike.pts, [[0, 0], [3, 0], [6, 0], [10, 0]], "the sharpest turn goes first");
  // Vertices closer than the minimum go within a tenth-of-minimum deviation; a real bend stays (flagged short).
  assert.deepEqual(resampleMinLength([[0, 0], [1, 0], [2, 0.01], [10, 0]], 5, 0.5).pts, [[0, 0], [10, 0]]);
  const bend = resampleMinLength([[0, 0], [1, 3], [10, 0]], 5, 0.5);
  assert.equal(bend.pts.length, 3);
  // Greedy separation in order; snapping drops near untagged points only.
  assert.deepEqual(greedyMinSeparation([[0, 0], [1, 0], [3, 0], [3.5, 0]], 2), [true, false, true, false]);
  const snapped = snapAndDedupe([{ xy: [0, 0], marker: 100 }, { xy: [0.001, 0], marker: 0 }, { xy: [0.002, 0], marker: 0 }, { xy: [0, 0.001], marker: 101 }], 0.01);
  assert.deepEqual(snapped.map((p) => p.marker), [100, 0, 101]);
});

test("exact orientation decides what floating point cannot", () => {
  assert.equal(orientExact([0, 0], [1, 0], [0, 1]), 1);
  assert.equal(orientExact([0, 0], [0, 1], [1, 0]), -1);
  // Collinear at projected-CRS magnitudes: exactly zero.
  assert.equal(orientExact([500000.5, 6000000.25], [500001.5, 6000001.25], [500003.5, 6000003.25]), 0);
  // One ulp off the line: the sign is the side, though the float determinant rounds to zero.
  const c = [500003.5, 6000003.25 + 2 ** -29];
  assert.equal(orientExact([500000.5, 6000000.25], [500001.5, 6000001.25], c), 1);
});

test("constraint joining: Legacy merges, snaps and splits crossings; Preserve only exact junctions and crossings", () => {
  const make = () => [
    { pts: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true, isDomain: true },
    { pts: [[1, 1], [9, 9]], closed: false },
    { pts: [[1, 9], [9, 1]], closed: false },
    { pts: [[9.1, 9], [9.1, 5]], closed: false }, // its end is 0.1 from the first line's end
    { pts: [[5, 1], [5, 0.05]], closed: false }, // its end is 0.05 from the boundary
  ];
  const legacy = make(),
    rl = joinConstraints(legacy, [], 0.5, false);
  assert.ok(rl.merged >= 1 && rl.crossings === 1 && rl.snapped >= 1, JSON.stringify(rl));
  assert.deepEqual(legacy[1].pts, [[1, 1], [5, 5], [9, 9]], "the crossing shared");
  assert.deepEqual(legacy[3].pts[0], [9, 9], "a near end moved onto the other line's end");
  assert.ok(legacy[0].pts.some((p) => p[0] === 5 && p[1] === 0.05), "the boundary took the near end");
  const exact = make(),
    rp = joinConstraints(exact, [], 0.5, true);
  assert.equal(rp.merged, 0);
  assert.equal(rp.crossings, 1);
  assert.deepEqual(exact[3].pts[0], [9.1, 9], "Preserve moves nothing");
  // An anchor (a pinned node) never moves; a line end near it does.
  const withAnchor = [{ pts: [[0.2, 0], [5, 0]], closed: false }];
  joinConstraints(withAnchor, [[0, 0]], 0.5, false);
  assert.deepEqual(withAnchor[0].pts[0], [0, 0]);
});

test("domains: dissolve, conditioning at the minimum size, exterior trimming, the extent box", () => {
  const two = prepareDomains(J, { boundary: { source: "polygons", polygons: [[square(0, 0, 10)], [square(5, 5, 10)]] }, minimum: 1, legacy: true, simplify: false });
  assert.equal(two.domains.length, 1);
  assert.equal(area(two.domains[0].outer), 175);
  // A 0.5-wide notch closes under a 2 m minimum; a 3-wide one stays.
  const notch = (w) => [[0, 0], [20, 0], [20, 20], [10 + w / 2, 20], [10 + w / 2, 10], [10 - w / 2, 10], [10 - w / 2, 20], [0, 20]];
  const closed = conditionRegion(J, [{ outer: notch(0.5), holes: [] }], 2, 0.5);
  assert.ok(Math.abs(area(closed[0].outer) - 400) < 1e-6, String(area(closed[0].outer)));
  const kept = conditionRegion(J, [{ outer: notch(3), holes: [] }], 2, 0.5);
  assert.ok(Math.abs(area(kept[0].outer) - 370) < 1e-6, String(area(kept[0].outer)));
  // Holes thinner than the minimum vanish; a valid one stays.
  const holes = prepareDomains(J, { boundary: { source: "polygons", polygons: [[square(0, 0, 40), square(5, 5, 0.5), square(20, 20, 6)]] }, minimum: 2, legacy: true });
  assert.equal(holes.domains[0].holes.length, 1);
  assert.ok(holes.conditioned);
  // No boundary: the model extent plus 5 % a side.
  const box = prepareDomains(J, { boundary: { source: "extent" }, network: { extent: [0, 0, 100, 50] }, minimum: 2, legacy: true });
  assert.deepEqual(box.domains[0].outer, [[-5, -2.5], [105, -2.5], [105, 52.5], [-5, 52.5]]);
  assert.match(prepareDomains(J, { boundary: { source: "subcatchments" }, network: { subcatchments: [] }, minimum: 2, legacy: true }).error, /No subcatchment/);
  // A subcatchment's rings by even-odd containment: two parts, the first with a hole.
  const parts = polygonsOfRings([square(0, 0, 10), square(20, 0, 5), square(3, 3, 4)]);
  assert.deepEqual(parts.map((p) => [area(p.outer), p.holes.map(area)]), [[100, [16]], [25, []]]);
  const subs = prepareDomains(J, { boundary: { source: "subcatchments" }, network: { subcatchments: [{ id: "S", rings: [square(0, 0, 10), square(20, 0, 5), square(3, 3, 4)] }] }, minimum: 1, legacy: true, simplify: false });
  assert.deepEqual(subs.domains.map((d) => [area(d.outer), d.holes.length]).sort((a, b) => a[0] - b[0]), [[25, 0], [100, 1]]);
});

test("sizing: the desktop's validation; Legacy scales targets by 1.22 and never audits", () => {
  assert.match(sizingError({ minimum: 0, transition: 2 }), /minimum cell size/);
  assert.match(sizingError({ minimum: 2, maximum: 1, transition: 2 }), /maximum/);
  assert.match(sizingError({ minimum: 2, transition: 1.01 }), /1.05/);
  assert.match(sizingError({ minimum: 2, transition: 2, minimumEdge: 0.5 }), /Verified or Strict/);
  assert.match(sizingError({ minimum: 2, transition: 2, refineNear: true, featureSize: 1 }), /between/);
  assert.equal(sizingError({ minimum: 2, transition: 2, rules: "strict", minimumEdge: 0.5 }), "");
  const base = { boundary: { source: "polygons", polygons: [[square(0, 0, 20)]] }, network: {} };
  const legacy = prepareMeshRequest(J, { ...base, sizing: { minimum: 2, maximum: 4, transition: 2, refineNear: true, featureSize: 3 } }).request;
  assert.equal(legacy.maximumSize, 4.88);
  assert.equal(legacy.options.strictSizing, false);
  assert.equal(legacy.options.adjacentRatio, 0);
  assert.deepEqual(legacy.sizeField, { nearSize: 3 * 1.22, gradation: 1, areaFloor: 0.4330127018922193 * 4, maxSize: 4.88 });
  const strict = prepareMeshRequest(J, { ...base, sizing: { rules: "strict", minimum: 2, maximum: 4, transition: 1.5, minimumEdge: 0.5 } }).request;
  assert.equal(strict.maximumSize, 4);
  assert.equal(strict.options.strictSizing, true);
  assert.equal(strict.options.adjacentRatio, 1.5);
  assert.equal(strict.options.minimumEdge, 0.5);
  assert.equal(strict.sizeField, undefined);
  // Lattice seeding (M2d): from the minimum target, times 1.22 under Legacy sizing; off unless asked.
  assert.equal(legacy.options.latticeSpacing, 0);
  assert.equal(prepareMeshRequest(J, { ...base, sizing: { minimum: 2, maximum: 4, transition: 2, latticeSeeding: true } }).request.options.latticeSpacing, 2.44);
  assert.equal(prepareMeshRequest(J, { ...base, sizing: { rules: "strict", minimum: 2, maximum: 4, transition: 1.5, latticeSeeding: true } }).request.options.latticeSpacing, 2);
});

test("lattice seeding: on by default as the desktop, seeds open ground, reported; off seeds nothing", async () => {
  assert.equal(meshDefaults("SI").sizing.latticeSeeding, true);
  // Settings saved before the option (no key) seed, as the desktop's default; unchecked does not.
  const ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10] }, unitSystem: "SI", metersPerUnit: 1, crs: "local", vectors: [], entry: "m.inp" };
  const { sizing: saved, ...rest } = meshDefaults("SI"),
    { latticeSeeding: _, ...older } = saved;
  assert.equal(assembleInputs({ ...rest, sizing: older }, ctx).inputs.sizing.latticeSeeding, true);
  assert.equal(assembleInputs({ ...rest, sizing: { ...saved, latticeSeeding: false } }, ctx).inputs.sizing.latticeSeeding, false);
  const inputs = (latticeSeeding) => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network: { nodes: [{ id: "J1", type: "JUNCTION", x: 100, y: 100, rim: 100, coupleable: true }], links: [], subcatchments: [], extent: [0, 0, 200, 200], couplingLaw: "" },
    boundary: { source: "polygons", polygons: [[square(0, 0, 200)]] },
    sizing: { minimum: 2, maximum: 10, transition: 2, latticeSeeding },
    nodes: { enabled: true, useRim: true, separation: 2 },
  });
  const on = generateMesh(await kit(), J, inputs(true)),
    off = generateMesh(await kit(), J, inputs(false));
  assert.ok(!on.error && !off.error, on.error || off.error);
  assert.ok(on.report.job.latticeSeeds > 0);
  assert.equal(off.report.job.latticeSeeds, 0);
  assert.ok(reportLines(on.report).some((l) => /^MeshKit .*: \d+ lattice points seeded, \d+ vertices inserted; constraint audit passed\.$/.test(l)), reportLines(on.report).join("\n"));
  assert.ok(!reportLines(off.report).some((l) => /lattice/.test(l)));
  // Near-equilateral cells (every angle 45 to 75 degrees): more with the lattice, as the desktop's test.
  const share = (m) => {
    let good = 0;
    for (let c = 0; c < m.nt; c++) {
      const v = [0, 1, 2].map((k) => m.cv[m.co[c] + k]);
      const angles = [0, 1, 2].map((k) => {
        const p = v[k], a = v[(k + 1) % 3], b = v[(k + 2) % 3],
          ux = m.x[a] - m.x[p], uy = m.y[a] - m.y[p], wx = m.x[b] - m.x[p], wy = m.y[b] - m.y[p];
        return (Math.acos(Math.max(-1, Math.min(1, (ux * wx + uy * wy) / Math.hypot(ux, uy) / Math.hypot(wx, wy)))) * 180) / Math.PI;
      });
      if (Math.min(...angles) >= 45 && Math.max(...angles) <= 75) good++;
    }
    return good / m.nt;
  };
  assert.ok(share(on.mesh) > share(off.mesh) + 0.1, share(on.mesh) + " vs " + share(off.mesh));
});

test("request: node order and markers, separation, outside and hole nodes, the rim rule, links, aux points", () => {
  const nodes = [
    { id: "S", type: "STORAGE", x: 5, y: 5, rim: 12 },
    { id: "J1", type: "JUNCTION", x: 10, y: 10, rim: 11 },
    { id: "J2", type: "JUNCTION", x: 10.5, y: 10, rim: 11 }, // within the separation of J1: demoted
    { id: "V", type: "JUNCTION", x: 15, y: 15, rim: 11, virtual: true },
    { id: "O", type: "OUTFALL", x: 30, y: 30, rim: 9 }, // outside
    { id: "H", type: "JUNCTION", x: 6, y: 13, rim: 10 }, // in the hole
  ];
  const links = [
    { id: "C1", coords: [[10, 10], [7, 7], [5, 5]] },
    { id: "C2", coords: [[5, 5], [30, 30]] }, // ends outside: skipped
  ];
  const r = prepareMeshRequest(J, {
    // The hole stands more than the 2 m minimum off the boundary (closer, the opening makes it a notch).
    boundary: { source: "polygons", polygons: [[square(0, 0, 20), square(4, 10.5, 5)]] },
    network: { nodes, links },
    sizing: { minimum: 2, transition: 2 },
    nodes: { enabled: true, useRim: true, separation: 1 },
    points: [[18, 2, 7.5], [6, 13, 1]], // the second is in the hole
    terrainFor: () => ({ raster: { columns: 2, rows: 2, x: -1, y: -1, dx: 30, dy: 30, heights: [0, 0, 0, 0] }, demAt: (x) => (x < 7 ? 10 : 20), tolerance: 0.1 }),
  });
  assert.deepEqual([...r.plan.nodeMarker], [[100, "J1"], [101, "S"]], "junctions before storage; markers from 100");
  assert.deepEqual(r.report.nodesDemoted, ["J2"]);
  assert.deepEqual(r.report.nodesOutside, ["O"]);
  assert.deepEqual(r.report.nodesInHoles, ["H"]);
  assert.equal(r.report.pointsDropped, 1);
  assert.deepEqual(r.report.linksSkipped, ["C2"]);
  const q = r.request,
    at = (x, y) => [...Array(q.points.length / 2).keys()].find((i) => q.points[2 * i] === x && q.points[2 * i + 1] === y);
  // With a DEM and the rim on: min(rim, terrain) — J1 (rim 11, terrain 20) → 11; S (rim 12, terrain 10) → 10.
  assert.equal(q.pointElevations[at(10, 10)], 11);
  assert.equal(q.pointElevations[at(5, 5)], 10);
  assert.equal(q.pointMarkers[at(10, 10)], 100);
  assert.equal(q.pointElevations[at(18, 2)], 7.5);
  const line = q.paths.find((p) => p.kind === 2);
  assert.equal(line.marker, 102, "the link's marker follows the nodes'");
  assert.deepEqual(line.vertices.map((i) => [q.points[2 * i], q.points[2 * i + 1]]), [[10, 10], [7, 7], [5, 5]]);
  assert.equal(q.paths.filter((p) => p.kind === 1).length, 1);
  assert.equal(q.options.terrainTolerance, 0.1);
  assert.deepEqual(r.plan.rimNodes.map((n) => n.z), [11, 12]);
  // Without a DEM the rim is the height whatever the rim box says; nodes off pins nothing.
  const flat = prepareMeshRequest(J, { boundary: { source: "polygons", polygons: [[square(0, 0, 20)]] }, network: { nodes }, sizing: { minimum: 2, transition: 2 }, nodes: { enabled: true, useRim: false } });
  assert.equal(flat.request.pointElevations[0], 11);
  assert.equal(flat.request.options.flatElevation, 0);
  assert.equal(flat.plan.rimNodes.length, 0);
  const none = prepareMeshRequest(J, { boundary: { source: "polygons", polygons: [[square(0, 0, 20)]] }, network: { nodes }, sizing: { minimum: 2, transition: 2 }, nodes: { enabled: false } });
  assert.equal(none.plan.nodeMarker.size, 0);
  // Separation off: the minimum cell size still separates pinned nodes.
  const pair = [{ id: "A", type: "JUNCTION", x: 10, y: 10 }, { id: "B", type: "JUNCTION", x: 11.5, y: 10 }];
  const floor = prepareMeshRequest(J, { boundary: { source: "polygons", polygons: [[square(0, 0, 20)]] }, network: { nodes: pair }, sizing: { minimum: 2, transition: 2 }, nodes: { enabled: true, separation: 0 } });
  assert.deepEqual(floor.report.nodesDemoted, ["B"]);
});

test("terrain: the averaged reference, bilinear sampling with no-data refused, the filled native grid, the tolerance", () => {
  // A 10 × 10 DEM of 1 m pixels over (0..10, 0..10), z = x + 2y at pixel centers, one no-data pixel.
  const values = new Float64Array(100);
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) values[r * 10 + c] = c + 0.5 + 2 * (10 - r - 0.5);
  values[55] = -9999;
  const dem = { width: 10, height: 10, origin: [0, 10], resolution: [1, -1], values, nodata: -9999 };
  const at = demSampler(dem);
  assert.ok(Math.abs(at(3.2, 7.7) - (3.2 + 2 * 7.7)) < 1e-12);
  assert.ok(Number.isNaN(at(5.5, 4.5)), "a no-data support pixel refuses the sample");
  assert.ok(Number.isNaN(at(10.5, 5)));
  assert.equal(at(0.1, 5), 0.5 + 10, "clamped to the edge pixel");
  const avg = averagedDem(dem, 2, [0, 0, 10, 10]);
  assert.equal(avg.decimation, 2);
  assert.equal(avg.dem.width, 5);
  assert.equal(avg.dem.values[0], ((0.5 + 19) + (1.5 + 19) + (0.5 + 17) + (1.5 + 17)) / 4);
  const g = nativeRaster(dem, [0, 0, 10, 10], 2);
  assert.ok(g.x <= 0 && g.y <= 0 && g.x + (g.columns - 1) * g.dx >= 10 && g.y + (g.rows - 1) * g.dy >= 10, JSON.stringify([g.x, g.y, g.columns, g.rows]));
  assert.ok(g.heights.every(Number.isFinite), "gaps and the margin filled");
  const node = (x, y) => g.heights[Math.round((y - g.y) / g.dy) * g.columns + Math.round((x - g.x) / g.dx)];
  assert.equal(node(3.5, 6.5), 2 * (3.5 + 13), "heights × the Z factor, rows south to north");
  // Whole-number DEMs: three increments; otherwise 0.1 m in the mesh's Z unit.
  const whole = { ...dem, values: values.map(Math.round) };
  assert.equal(verticalQuantum(whole, 0.5), 0.5);
  assert.equal(automaticTolerance(whole, 1, 1), 3);
  assert.equal(automaticTolerance(dem, 1, 0.3048), 0.1 / 0.3048);
});

// A 2 × 2 square grid of 8 triangles over (0..2, 0..2).
function grid2() {
  const x = [],
    y = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) x.push(i), y.push(j);
  const cells = [];
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const a = j * 3 + i,
        b = a + 1,
        c = a + 4,
        d = a + 3;
      cells.push([a, b, c], [a, c, d]);
    }
  return meshOfCells(x, y, cells);
}

test("region flood: across free edges only, first seed per component, outside seeds listed", () => {
  const m = grid2();
  // A barrier along x = 1 splits the grid into two components.
  const f = floodRegions(m, [1, 4, 4, 7], [{ x: 0.3, y: 0.6, tag: "subcatch_A", id: "A" }, { x: 0.5, y: 1.5, tag: "subcatch_B", id: "B" }, { x: 1.5, y: 0.5, tag: "subcatch_C", id: "C" }, { x: 5, y: 5, tag: "subcatch_D", id: "D" }]);
  assert.deepEqual(f, { outside: ["D"], repeated: ["B"] });
  assert.deepEqual(m.tag, ["subcatch_A", "subcatch_A", "subcatch_C", "subcatch_C", "subcatch_A", "subcatch_A", "subcatch_C", "subcatch_C"]);
});

test("Hilbert renumbering permutes cells and vertices without moving the mesh", () => {
  const m = grid2();
  m.tag = m.tag.map((_, c) => "c" + c);
  const shape = (m) => new Set([...Array(cellCount(m)).keys()].map((c) => m.tag[c] + ":" + [...m.cv.subarray(m.co[c], m.co[c + 1])].map((v) => m.x[v] + "," + m.y[v]).join(";")));
  const before = shape(m),
    vmap = reorderHilbert(m);
  assert.deepEqual(shape(m), before);
  assert.deepEqual([...m.cv.slice(0, 3)], [0, 1, 2], "vertices numbered by first use");
  assert.equal(new Set(vmap).size, 9);
});

test("heights: authored stay, the DEM with its coverage fill, flatten only lowers, IDW without a DEM", () => {
  const m = grid2();
  // A DEM covering x < 1.5 only: the right column is filled from its neighbors.
  const out = vertexElevations(m, { authored: new Map([[4, 3]]), dem: { sample: (x, y) => (x < 1.5 ? 10 + y : NaN), zFactor: 2 }, rims: [{ x: 0, y: 0, z: 15 }], flattenRadius: 0.5 });
  assert.equal(m.z[4], 3, "an authored height is kept");
  assert.equal(m.z[0], 15, "flattened to the rim below the terrain");
  assert.equal(m.z[3], 22);
  assert.ok(out.filled === 3 && [2, 5, 8].every((v) => Number.isFinite(m.z[v])), JSON.stringify(out));
  const raise = grid2();
  vertexElevations(raise, { dem: { sample: () => 1, zFactor: 1 }, rims: [{ x: 0, y: 0, z: 5 }], flattenRadius: 0.5 });
  assert.equal(raise.z[0], 1, "never raised");
  const idw = grid2();
  vertexElevations(idw, { seeds: [{ x: 0, y: 0, z: 10 }, { x: 2, y: 0, z: 20 }], rims: [{ x: 2, y: 2, z: 0 }], flattenRadius: 0.1 });
  assert.equal(idw.z[0], 10);
  assert.equal(idw.z[1], 15);
  assert.equal(idw.z[8], 0, "the no-DEM flatten lowers too");
  assert.match(vertexElevations(grid2(), {}).error, /No DTM and no junctions/);
  const hole = vertexElevations(grid2(), { dem: { sample: () => NaN, zFactor: 1 } });
  assert.match(hole.error, /no terrain coverage/);
});

test("node mapper: coincident vertex, containing cell, already coupled, outside, shared cells", () => {
  const m = grid2();
  m.vertexCoupling.set(4, { node: "P" });
  const r = mapNodesToMesh(m, [
    { id: "P", x: 1, y: 1 },
    { id: "A", x: 0, y: 0 },
    { id: "B", x: 0, y: 0 }, // A claimed the vertex: B goes to a cell
    { id: "C", x: 1, y: 1 }, // the vertex is P's: a cell
    { id: "D", x: 1.7, y: 0.3 },
    { id: "E", x: 1.7, y: 0.31 },
    { id: "F", x: 9, y: 9 },
  ]);
  assert.deepEqual([...r.vertexMatches], [[0, "A"]]);
  assert.deepEqual(r.cellMatches.map((c) => c.node + "@" + c.cell), ["B@0", "C@0", "D@2", "E@2"]);
  assert.deepEqual(r.skipped, ["P"]);
  assert.deepEqual(r.outside, ["F"]);
  assert.equal(r.sharedCells, 2);
  // Pinned vertices first (tagged with the node), then the mapper over coupleable nodes only; CD/AREA by law.
  const n = grid2();
  n.marker[4] = 100;
  const nodes = [
    { id: "J1", type: "JUNCTION", x: 1, y: 1, coupleable: true },
    { id: "I", type: "JUNCTION", x: 0.3, y: 0.1, coupleable: false },
    { id: "O", type: "OUTFALL", x: 2, y: 2, coupleable: true },
  ];
  coupleNetwork(n, { nodeMarker: new Map([[100, "J1"]]), nodes, authorCdArea: false });
  assert.equal(n.vtag[4], "J1");
  assert.deepEqual([...n.vertexCoupling].map(([v, c]) => v + ":" + c.node + ":" + c.set), ["4:J1:false", "8:O:false"]);
  assert.equal(n.cellCoupling.length, 0);
});

test("sections: the INIT_DEPTH column rule, maps by tag, CD/AREA when authored, HGL rows", () => {
  const m = grid2();
  m.vtag[4] = "J1";
  m.vertexCoupling.set(4, { node: "J1", cd: 0.65, area: 1, set: true });
  m.vertexCoupling.set(0, { node: "O", cd: 0.65, area: 1, set: false });
  m.cellCoupling.push({ cell: 3, node: "S", cd: 0.65, area: 2, set: true });
  stampCells(m, { mannings: 0.05, initial: { mode: "depth", value: 0 } });
  let t = meshSectionsText(m, { header: { units: "SI (m)", crs: "EPSG:25832" } });
  assert.match(t, /^;; UNITS: SI \(m\)\n;; SOURCE_CRS: EPSG:25832\n\n\[2D_VERTICES\]/);
  assert.match(t, /\n1  1  0  J1\n/);
  assert.match(t, /\n0  1  4  0.050000000000000003\n/, "no depth column without depths or tags");
  assert.match(t, /\[2D_VERTEX_NODE_MAP\]\n.*\n0        O\nJ1        J1  0.65000000000000002  1\n/);
  assert.match(t, /\[2D_TRIANGLE_NODE_MAP\]\n.*\n3      S  0.65000000000000002  2\n/);
  assert.doesNotMatch(t, /2D_INITIAL_HGL/);
  m.tag[1] = "subcatch_A";
  stampCells(m, { mannings: 0.05, initial: { mode: "hgl", value: 101.5 }, regions: [{ tag: "subcatch_A", n: 0.1 }] });
  t = meshSectionsText(m, { infiltration: { defaults: ["subcatch_A HORTON 3 0.5 4 7 0 LOST"] } });
  assert.match(t, /\n0  1  4  0.050000000000000003  0\n0  4  3  0.10000000000000001  0  subcatch_A\n/, "the depth column on every row once a tag exists");
  assert.match(t, /\[2D_INITIAL_HGL\]\n;; CELL   HGL\n\*  101.5\n/);
  assert.match(t, /\[2D_INFILTRATION_DEFAULTS\]\n.*\nsubcatch_A HORTON/);
});

test("adoption guard: rows that index cells, edges or tags refuse a new topology; owned sections are stripped", () => {
  const refuse = (s, row) => topologyReplacementError(s + "\n" + row + "\n");
  for (const [s, row] of [
    ["[2D_COVERAGES]", "TAG road GRASS 100"],
    ["[2D_LOADINGS]", "CELL 3 TSS 1"],
    ["[2D_INITIAL_VELOCITY]", "0 1 1"],
    ["[GW_INITIAL_QUALITY]", "FILE seed.csv"],
    ["[2D_SNOW_DEFAULTS]", "TAG roofs PACK1"],
    ["[2D_AQUIFER_NODE]", "J1 3"],
    ["[GW_SOURCES]", "W1 CELL 4 0.1"],
  ])
    assert.match(refuse(s, row), /requires cell, edge, tag or external-quality remapping/, s);
  for (const [s, row] of [
    ["[2D_COVERAGES]", "* GRASS 100"],
    ["[2D_SNOW_DEFAULTS]", "* PACK1"],
    ["[2D_AQUIFER_NODE]", "J1 AUTO"],
    ["[GW_SOURCES]", "W1 XY 4 5 0.1"],
  ])
    assert.equal(refuse(s, row), "", s);
  const deck = ";; UNITS: SI (m)\n[OPTIONS]\nFLOW_UNITS CMS\n\n[2D_VERTICES]\n0 0 1\n;; UNITS: SI (m)\n\n[2D_BOUNDARY_CONDITIONS]\n0 0 WALL\n\n[2D_INFILTRATION_OPTIONS]\nINFIL_STEP 0:05:00\n\n[2D_OPTIONS]\nDRY_DEPTH 0.001\n";
  const { text, dropped } = stripSections(deck);
  assert.equal(text, "[OPTIONS]\nFLOW_UNITS CMS\n\n[2D_OPTIONS]\nDRY_DEPTH 0.001\n");
  assert.deepEqual(dropped, [{ section: "[2D_VERTICES]", rows: 1 }, { section: "[2D_BOUNDARY_CONDITIONS]", rows: 1 }, { section: "[2D_INFILTRATION_OPTIONS]", rows: 1 }]);
  const inline = adoptedDeck(deck, "[2D_VERTICES]\n1 1 1\n");
  assert.match(inline.deck, /\[2D_OPTIONS\]\nDRY_DEPTH 0.001\n\n\[2D_VERTICES\]\n1 1 1\n\[2D_INFILTRATION_OPTIONS\]\nINFIL_STEP 0:05:00\n/, "the infiltration step carried");
  assert.ok(!inline.dropped.some((d) => d.section === "[2D_INFILTRATION_OPTIONS]"));
  const external = adoptedDeck(deck, "[2D_VERTICES]\n1 1 1\n", "mesh dir/m.2dm");
  assert.match(external.deck, /\[2D_MESH_FILE\]\nFILE "mesh dir\/m.2dm"\n$/);
  assert.match(external.meshText, /^\[2D_VERTICES\]/);
  assert.deepEqual(splitRings([[0, 0], [1, 0], [1, 1], [0, 0], [5, 5], [6, 5], [6, 6]]), [[[0, 0], [1, 0], [1, 1]], [[5, 5], [6, 5], [6, 6]]]);
});

test("units: a meter CRS writes SI heights; other CRSs must be the project's length unit", () => {
  assert.deepEqual(meshUnits("US", 1), { header: "SI (m)", horizontalMetersPerUnit: 1, zMetersPerUnit: 1, projectToZ: 0.3048 });
  assert.deepEqual(meshUnits("US", 0.3048006096012192), { header: "project units", horizontalMetersPerUnit: 0.3048006096012192, zMetersPerUnit: 0.3048, projectToZ: 1 });
  assert.equal(meshUnits("SI", null).header, "project units");
  assert.match(meshUnits("SI", 0.3048).error, /misread/);
});

test("generate for the open model, adopt as one edit, undo; refusals leave the model as it was", async () => {
  const s = await open(),
    network = s.meshNetwork();
  assert.deepEqual(network.nodes.map((n) => [n.id, n.type, n.rim, n.coupleable]), [["J1", "JUNCTION", 100.5, true], ["OUT1", "OUTFALL", 98.3, true], ["OUT2", "OUTFALL", 98.2, true], ["ST1", "STORAGE", 101, true]]);
  assert.deepEqual(network.extent, [0, 0, 22, 15]);
  const inputs = {
    unitSystem: s.unitSystem,
    crsMetersPerUnit: 1,
    network,
    boundary: { source: "polygons", polygons: [[[[0, 0], [20, 0], [20, 20], [0, 20]]]] },
    sizing: { minimum: 2, maximum: 4, transition: 2 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    couplingLaw: network.couplingLaw,
  };
  const out = generateMesh(await kit(), J, inputs);
  assert.ok(!out.error, out.error);
  assert.deepEqual(out.report.linksSkipped, ["C1", "C2"], "their outfalls lie outside the boundary");
  assert.deepEqual(out.report.nodesOutsideMesh, ["OUT1", "OUT2"]);
  assert.equal(out.report.vertexCouplings, 2);
  const j1 = [...out.mesh.vtag].indexOf("J1");
  assert.equal(out.mesh.z[j1], 100.5, "the rim is J1's height");
  const n = out.report.cells,
    adopted = s.adoptMesh(out.sections);
  assert.equal(adopted.summary.cells, n);
  assert.equal(s.cells.mannings.length, n);
  assert.ok(s.cells.mannings.every((v) => v === 0.035));
  assert.deepEqual(adopted.dropped.map((d) => d.section), ["[2D_VERTICES]", "[2D_TRIANGLES]", "[2D_VERTEX_NODE_MAP]", "[2D_TRIANGLE_NODE_MAP]", "[2D_BOUNDARY_CONDITIONS]", "[2D_EDGE_CONVEYANCE]"]);
  const sf = s.solver.surface2d;
  assert.equal(sf.nTriangles, n);
  assert.equal(sf.vertexCouplingCount, 2);
  // Undo: the eight-cell mesh, its tag and couplings as they were.
  const back = s.restoreMesh(adopted.before);
  assert.equal(back.cells, 8);
  assert.equal(s.cells.tag[6], "vault");
  assert.equal(s.solver.surface2d.nTriangles, 8);
  // To a mesh file: the deck names it, the cells come from it, undo removes it.
  const ext = s.adoptMesh(out.sections, { meshFile: "m.2dm" });
  const fs = s.engine.FS;
  assert.match(fs.readFile("m.inp", { encoding: "utf8" }), /\[2D_MESH_FILE\]\nFILE m.2dm/);
  assert.equal(s.cells.mannings.length, n);
  assert.ok(Object.keys(s.writeAll()).includes("m.2dm"));
  s.restoreMesh(ext.before);
  assert.ok(!fs.analyzePath("m.2dm").exists);
  assert.equal(s.cells.mannings.length, 8);
  // Rows a new topology would break: refused, nothing changed.
  const tagged = await open("\n[POLLUTANTS]\nTSS MG/L 0 0 0 0 0\n\n[LANDUSES]\nGRASS\n\n[2D_COVERAGES]\nTAG vault GRASS 100\n");
  assert.throws(() => tagged.adoptMesh(out.sections), /\[2D_COVERAGES\] at line \d+ requires cell, edge, tag/);
  assert.equal(tagged.cells.mannings.length, 8);
  // The engine's refusal (a map row naming a tag no vertex carries) puts the model back.
  assert.throws(() => s.adoptMesh(out.sections.replace("J1        J1", "NOTAG        J1")), /The engine refused the generated mesh.*Unknown vertex index or tag: NOTAG/);
  assert.equal(s.cells.mannings.length, 8);
  assert.equal(s.solver.surface2d.nTriangles, 8);
});

test("generate with a DEM: rims lower the terrain only, terrain tolerance sent, subcatchments tag regions", async () => {
  const values = new Float64Array(30 * 30).fill(105);
  const dem = { width: 30, height: 30, origin: [-5, 25], resolution: [1, -1], values, nodata: null };
  const network = {
    nodes: [{ id: "J1", type: "JUNCTION", x: 10, y: 10, rim: 100.5, coupleable: true }, { id: "J2", type: "JUNCTION", x: 4, y: 4, rim: 110, coupleable: true }],
    links: [{ id: "C1", coords: [[10, 10], [4, 4]] }],
    subcatchments: [{ id: "A", rings: [square(0, 0, 20)] }, { id: "B", rings: [square(1, 1, 18)] }, { id: "Z", rings: [square(50, 50, 5)] }],
  };
  const out = generateMesh(await kit(), J, {
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network,
    boundary: { source: "polygons", polygons: [[square(0, 0, 20)]] },
    sizing: { minimum: 2, maximum: 5, transition: 2 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    flattenRadius: 1.5,
    dem: { dem, zFactor: 1, reference: "averaged" },
    terrain: { mode: "adaptive", tolerance: null },
  });
  assert.ok(!out.error, out.error);
  const m = out.mesh,
    v = (id) => [...m.vtag].indexOf(id);
  assert.equal(m.z[v("J1")], 100.5);
  assert.equal(m.z[v("J2")], 105, "a rim above the terrain does not raise it");
  assert.equal(out.report.job.resolvedOptions.terrainTolerance, 0.1);
  assert.ok([...m.z].every((z) => z === 105 || z === 100.5 || z === 110 || (z >= 100.5 && z <= 105)), "flattening lowers toward J1's rim only");
  assert.ok(m.tag.every((t) => t === "subcatch_A"), "the first seed tags the component; B's seed lies in it");
  assert.deepEqual(out.report.seedsRepeated, ["B"]);
  assert.deepEqual(out.report.seedsOutside, ["Z"]);
  assert.match(out.sections, /  subcatch_A\n/);
});

// ---- M2b-3: the dialog's inputs ----
import { assembleInputs, meshDefaults, reportLines, meshDem } from "../mesh-generate.mjs";
import { modelLengthUnit } from "../crs.mjs";
import { parseGeoJson, mapLayer } from "../features.mjs";

test("the model's length unit: a projected CRS, an anchor, [MAP] UNITS; geographic and unknown refused", async () => {
  assert.deepEqual((await modelLengthUnit({ crs: "EPSG:25832" })).metersPerUnit, 1);
  assert.ok(Math.abs((await modelLengthUnit({ crs: "EPSG:2263" })).metersPerUnit - 1200 / 3937) < 1e-12);
  assert.match((await modelLengthUnit({ crs: "EPSG:4326" })).error, /geographic/);
  assert.equal((await modelLengthUnit({ anchor: { lat: 55, lon: 10 } })).metersPerUnit, 1);
  assert.equal((await modelLengthUnit({ mapUnits: "FEET" })).metersPerUnit, 0.3048);
  assert.match((await modelLengthUnit({ mapUnits: "DEGREES" })).error, /unit is unknown/);
});

test("features keep a Z on points and line vertices, through placement; rings stay 2D", () => {
  const L = parseGeoJson("z.geojson", JSON.stringify({ type: "FeatureCollection", crs: { type: "name", properties: { name: "EPSG:25832" } }, features: [
    { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [1, 2, 3] } },
    { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[0, 0, 5], [1, 1]] } },
    { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1]]] } },
  ] }));
  assert.deepEqual(L.features[0].parts.points, [[1, 2, 3]]);
  assert.deepEqual(L.features[1].parts.lines, [[[0, 0, 5], [1, 1]]]);
  assert.deepEqual(L.features[2].parts.polygons[0][0], [[0, 0], [1, 0], [1, 1], [0, 0]]);
  const moved = mapLayer(L, (x, y) => [x + 10, y + 20]);
  assert.deepEqual(moved[0].parts.points, [[11, 22, 3]]);
  assert.deepEqual(moved[1].parts.lines[0], [[10, 20, 5], [11, 21]]);
});

test("dialog inputs: lengths from the project's unit to the model's, layers, Z, units refused, the mesh file", () => {
  const network = { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10], couplingLaw: "" };
  const vectors = [
    { id: "b", features: [{ parts: { polygons: [[square(0, 0, 50)]], lines: [], points: [] } }] },
    { id: "p", features: [{ parts: { polygons: [], lines: [], points: [[1, 2, 7]] } }] },
    { id: "l", features: [{ parts: { polygons: [], lines: [[[0, 0, 1], [5, 5, 2]]], points: [] } }] },
  ];
  // A US model whose coordinates are meters: 20 ft is 6.096 m of model coordinates.
  const us = meshDefaults("US", "dir/model.inp");
  assert.equal(us.sizing.minimum, 20);
  assert.equal(us.meshFile, "model.2dm");
  const o = { ...us, boundary: "b", pointLayers: [{ id: "p", useZ: true }], lineLayers: [{ id: "l", useZ: false }], dtm: { id: "r", band: 2, dtmUnit: "ft", zFactor: 0 }, regions: [{ tag: "*", infiltration: "HORTON 3 0.5 4 7 0 LOST" }, { tag: "subcatch_A", n: "0.1", value: "", infiltration: "" }] };
  const a = assembleInputs(o, { network, unitSystem: "US", metersPerUnit: 1, crs: "EPSG:25832", vectors, entry: "dir/model.inp" });
  assert.ok(!a.error, a.error);
  assert.ok(Math.abs(a.inputs.sizing.minimum - 6.096) < 1e-12);
  assert.ok(Math.abs(a.inputs.flattenRadius - 5) < 1e-9 && Math.abs(a.inputs.nodes.separation - 2) < 1e-9);
  assert.deepEqual(a.inputs.boundary.polygons, [[square(0, 0, 50)]]);
  assert.deepEqual(a.inputs.points, [[1, 2, 7]]);
  assert.deepEqual(a.inputs.lines, [[[0, 0], [5, 5]]], "Z only where asked");
  assert.deepEqual(a.dtm, { id: "r", band: 2, zFactor: 0.3048, reference: "averaged", averagingSize: 0 }, "feet of DEM into the mesh's meters");
  assert.deepEqual(a.inputs.regions, [{ tag: "subcatch_A", n: 0.1, value: NaN }]);
  assert.deepEqual(a.inputs.infiltration.defaults, ["* HORTON 3 0.5 4 7 0 LOST"]);
  assert.equal(a.meshFile, "model.2dm");
  // The engine reads this mesh in meters: feet refused; a foot CRS with SI flow units refused; a bad mesh file refused.
  assert.match(assembleInputs({ ...o, meshUnit: "ft" }, { network, unitSystem: "US", metersPerUnit: 1, vectors }).error, /in meters \(the coordinate system is in meters\)/);
  assert.match(assembleInputs(o, { network, unitSystem: "SI", metersPerUnit: 0.3048, vectors }).error, /misread/);
  assert.match(assembleInputs({ ...o, meshFile: "../m.2dm" }, { network, unitSystem: "US", metersPerUnit: 1, vectors }).error, /relative to the model/);
  assert.match(assembleInputs({ ...o, meshFile: "model.inp" }, { network, unitSystem: "US", metersPerUnit: 1, vectors, entry: "model.inp" }).error, /model's own file/);
  assert.equal(assembleInputs({ ...o, output: "inline" }, { network, unitSystem: "US", metersPerUnit: 1, vectors }).meshFile, null);
  // A US model in feet: lengths as entered.
  const ft = assembleInputs(o, { network, unitSystem: "US", metersPerUnit: 0.3048, vectors });
  assert.equal(ft.inputs.sizing.minimum, 20);
  assert.equal(ft.dtm.zFactor, 1);
});

test("a terrain raster must be in the model's EPSG coordinate system", () => {
  const r = { name: "dem.tif", epsg: 25832, width: 2, height: 2, origin: [0, 2], resolution: [1, -1], bands: [new Float32Array(4)], nodata: null };
  assert.equal(meshDem(r, 1, 25832).dem.width, 2);
  assert.match(meshDem(r, 1, 32632).error, /not the model's EPSG:32632/);
  assert.match(meshDem(r, 1, null).error, /no EPSG/);
  assert.match(meshDem(r, 2, 25832).error, /no band 2/);
});

test("heights entered in feet are written in meters under the SI header; the report reads the run", async () => {
  const network = { nodes: [{ id: "J1", type: "JUNCTION", x: 10, y: 10, rim: 100, coupleable: true }], links: [], subcatchments: [{ id: "A", rings: [square(0, 0, 20)] }], extent: [0, 0, 20, 20], couplingLaw: "" };
  const o = { ...meshDefaults("US"), boundary: "subcatchments", initial: { mode: "depth", value: 1 }, regions: [{ tag: "subcatch_A", n: "", value: "2", infiltration: "" }], output: "inline" };
  const a = assembleInputs(o, { network, unitSystem: "US", metersPerUnit: 1, vectors: [] });
  const out = generateMesh(await kit(), J, { ...a.inputs, sizing: { ...a.inputs.sizing, minimum: 2, maximum: 5 } });
  assert.ok(!out.error, out.error);
  assert.match(out.sections, /^;; UNITS: SI \(m\)/);
  assert.equal(out.mesh.z[[...out.mesh.vtag].indexOf("J1")], 30.48, "the rim (100 ft) in meters");
  assert.ok([...out.mesh.depth].every((d) => d === 0.6096), "the region's 2 ft depth, in meters");
  const lines = reportLines(out.report, { adopted: { dropped: [{ section: "[2D_VERTICES]", rows: 3 }] }, meshFile: null });
  assert.match(lines[0], /^Cells: \d+ triangles · vertices: \d+\.$/);
  assert.ok(lines.some((l) => /inline in the model: Undo puts the previous mesh back/.test(l)));
  assert.ok(lines.includes("Replaced: [2D_VERTICES] (3 rows)."));
});

// ---- M2c: quads ----
test("quad inputs: regions from a layer's fields and named subcatchments, corridors swept or as a bank pair", () => {
  const network = { nodes: [], links: [], subcatchments: [{ id: "A", rings: [square(0, 0, 10)] }, { id: "B", rings: [] }], extent: [0, 0, 10, 10], couplingLaw: "" };
  const vectors = [
    { id: "reg", features: [{ id: 4, properties: { quad_spacing: 3, cells: "required_quads", tag: "pond" }, parts: { polygons: [[square(1, 1, 5), square(2, 2, 1)]], lines: [], points: [] } }] },
    { id: "cor", features: [{ id: 1, properties: { width: 6, tag: "street" }, parts: { polygons: [], lines: [[[0, 0, 9], [10, 0]]], points: [] } }, { id: 2, properties: {}, parts: { polygons: [], lines: [[[0, 5], [10, 5]]], points: [] } }] },
  ];
  assert.deepEqual(meshDefaults("SI").quads, { mode: "blocks", requireMapped: false, regionLayer: "", regionSubcatchments: "", corridors: [], conduitStripWidth: 3.048, streetQuads: true, planning: "legacy" });
  const o = { ...meshDefaults("US"), quads: { mode: "corridors", requireMapped: true, regionLayer: "reg", regionSubcatchments: "A", corridors: [{ layer: "cor", features: "", kind: "swept", width: 10, across: 2, along: 5, tag: "road" }] } };
  const a = assembleInputs(o, { network, unitSystem: "US", metersPerUnit: 1, vectors });
  assert.ok(!a.error, a.error);
  const q = a.inputs.quads;
  assert.equal(q.mode, "corridors");
  assert.equal(q.requireMapped, true);
  assert.deepEqual(q.regions.map((r) => [r.tag, r.spacing, r.cells, r.holes.length]), [["pond", 3, "required_quads", 1], ["subcatch_A", 0, "", 0]]);
  // Swept: one strip per feature; a feature's width (model units) and tag win; the row's values in feet otherwise.
  assert.deepEqual(q.corridors.map((c) => [c.kind, c.width, c.tag, c.centreline[0]]), [["swept", 6, "street", [0, 0]], ["swept", 3.048, "road", [0, 5]]]);
  assert.ok(Math.abs(q.corridors[0].along - 1.524) < 1e-12);
  const pair = assembleInputs({ ...o, quads: { ...o.quads, corridors: [{ layer: "cor", features: "", kind: "bankPair", across: 3, tag: "ditch" }] } }, { network, unitSystem: "US", metersPerUnit: 1, vectors });
  assert.deepEqual(pair.inputs.quads.corridors.map((c) => [c.kind, c.across, c.tag]), [["bankPair", 3, "ditch"]]);
  const refuse = (quads) => assembleInputs({ ...o, quads: { ...o.quads, ...quads } }, { network, unitSystem: "US", metersPerUnit: 1, vectors }).error;
  assert.match(refuse({ regionSubcatchments: "Z" }), /subcatchment 'Z' not found/);
  assert.match(refuse({ regionSubcatchments: "B" }), /subcatchment 'B' has no polygon/);
  assert.match(refuse({ corridors: [{ layer: "cor", features: "1", kind: "bankPair", across: 2 }] }), /bank pair needs exactly two lines; 1 are selected/);
  assert.match(refuse({ corridors: [{ layer: "cor", features: "9", kind: "swept", width: 1, across: 2 }] }), /no feature 9/);
  assert.match(refuse({ corridors: [{ layer: "cor", features: "", kind: "swept", width: 1, across: 0 }] }), /quads across/);
  assert.equal(assembleInputs({ ...meshDefaults("SI"), quads: undefined }, { network, unitSystem: "SI", metersPerUnit: 1, vectors }).inputs.quads.mode, "off");
});

test("quad request: the mode's cell plan, region ids named by labels, the desktop's refusals", () => {
  const base = { boundary: { source: "polygons", polygons: [[square(0, 0, 100)]] }, network: {}, sizing: { minimum: 2, transition: 2 } };
  const region = { ring: square(10, 10, 30), holes: [], spacing: 4, cells: "", tag: "pond" };
  const blocks = prepareMeshRequest(J, { ...base, quads: { mode: "blocks", regions: [region, { ...region, ring: square(50, 50, 20), tag: "pond" }, { ...region, ring: square(50, 10, 20), tag: "" }] } });
  assert.equal(blocks.request.options.cells, "automaticMixed");
  assert.equal(blocks.request.options.automaticBlocks, true);
  assert.deepEqual(blocks.request.quadRegions.map((r) => [r.attribute, r.tag, r.mode, r.spacing]), [[1, "pond", "auto", 4], [1, "pond", "auto", 4], [0, "", "auto", 4]]);
  assert.deepEqual(blocks.request.labels, [{ id: 1, name: "pond" }]);
  const off = prepareMeshRequest(J, { ...base, quads: { mode: "off", regions: [{ ...region, cells: "triangles" }] } });
  assert.equal(off.request.options.cells, "triangles");
  assert.equal(off.request.quadRegions[0].mode, "trianglesOnly");
  assert.match(prepareMeshRequest(J, { ...base, quads: { mode: "off", regions: [{ ...region, cells: "required_quads" }] } }).error, /conflicts with quad region pond requiring mapped quads/);
  assert.match(prepareMeshRequest(J, { ...base, quads: { mode: "off", patches: [{ xy: [], quads: [], boundary: [] }] } }).error, /corridors cannot be inserted/);
  assert.match(prepareMeshRequest(J, { ...base, quads: { mode: "blocks", regions: [{ ...region, cells: "maybe" }] } }).error, /cells = maybe/);
  assert.equal(prepareMeshRequest(J, { ...base, quads: { mode: "corridors", requireMapped: true, regions: [region] } }).request.quadRegions[0].requireMapped, true);
});

test("mixed cells: Hilbert keeps triangles first, the mapper and the coverage fill read quads, corridor quads tagged", () => {
  // A unit-square quad beside two triangles: 0 1 4 3 is the quad.
  const m = meshOfCells([0, 1, 2, 0, 1, 2], [0, 0, 0, 1, 1, 1], [[1, 2, 5], [1, 5, 4], [0, 1, 4, 3]]);
  reorderHilbert(m);
  assert.deepEqual([m.co[1] - m.co[0], m.co[2] - m.co[1], m.co[3] - m.co[2]], [3, 3, 4]);
  const r = mapNodesToMesh(m, [{ id: "Q", x: 0.4, y: 0.6 }]);
  assert.deepEqual(r.cellMatches.map((c) => c.cell), [2], "a node inside the quad couples to it");
  const fill = meshOfCells([0, 1, 1, 0], [0, 0, 1, 1], [[0, 1, 2, 3]]);
  assert.equal(vertexElevations(fill, { dem: { sample: (x) => (x < 0.5 ? 4 : NaN), zFactor: 1 } }).filled, 2);
  assert.ok([...fill.z].every((z) => z === 4));
  const tagged = meshOfCells([0, 1, 1, 0], [0, 0, 1, 1], [[0, 1, 2, 3]]);
  assert.equal(tagPatchQuads(tagged, [{ xy: [1, 1, 0, 1, 0, 0, 1, 0], quads: [2, 3, 0, 1], tag: "street" }]), 1);
  assert.equal(tagged.tag[0], "street");
});

test("generate with quads: a region's mapped quads and a corridor's strip, tagged, written after the triangles, adopted", async () => {
  const s = await open(),
    network = s.meshNetwork();
  const vectors = [
    { id: "bnd", features: [{ id: 1, properties: {}, parts: { polygons: [[square(0, 0, 200)]], lines: [], points: [] } }] },
    { id: "reg", features: [{ id: 7, properties: { tag: "pond", h: 4 }, parts: { polygons: [[square(120, 120, 40)]], lines: [], points: [] } }] },
    { id: "cor", features: [{ id: 3, properties: { tag: "street" }, parts: { polygons: [], lines: [[[30, 150], [100, 150]]], points: [] } }] },
  ];
  const o = { ...meshDefaults("SI"), boundary: "bnd", output: "inline", sizing: { ...meshDefaults("SI").sizing, minimum: 2, maximum: 8 }, quads: { mode: "corridors", requireMapped: false, regionLayer: "reg", regionSubcatchments: "", corridors: [{ layer: "cor", features: "", kind: "swept", width: 8, across: 2, along: 4, tag: "" }], conduitStripWidth: 0 } };
  // (Conduit strips off: they have their own test.) A subcatchment whose seed (its box center, 140 140) lies in the pond: the pond's quads keep their region tag.
  const withSub = { ...network, subcatchments: [{ id: "S", rings: [square(110, 110, 60)] }] };
  const a = assembleInputs(o, { network: withSub, unitSystem: s.unitSystem, metersPerUnit: 1, crs: "local", vectors });
  const out = generateMesh(await kit(), J, a.inputs);
  assert.ok(!out.error, out.error);
  const m = out.mesh,
    quadTags = m.tag.slice(m.nt);
  assert.ok(!m.tag.includes("subcatch_S"), "the subcatchment's flood met only the tagged pond");
  assert.equal(out.report.quads, quadTags.length);
  assert.equal(quadTags.filter((t) => t === "pond").length, 100, "the region's mapped patch");
  assert.equal(quadTags.filter((t) => t === "street").length, 36, "the corridor's strip");
  assert.equal(out.report.corridorQuads, 36);
  assert.ok(!m.tag.slice(0, m.nt).includes("street"));
  // [2D_QUADS] after [2D_TRIANGLES], the INIT_DEPTH column on both once a cell has a tag.
  assert.ok(out.sections.indexOf("[2D_QUADS]") > out.sections.indexOf("[2D_TRIANGLES]"));
  assert.match(out.sections, /\[2D_QUADS\]\n;; V1 {3}V2 {3}V3 {3}V4 {3}MANNINGS_N {3}INIT_DEPTH {3}TAG\n\d+ {2}\d+ {2}\d+ {2}\d+ {2}0.035000000000000003 {2}0 {2}(pond|street)\n/);
  const lines = reportLines(out.report);
  assert.match(lines[0], /^Cells: [\d,]+ triangles and 136 quads · vertices: [\d,]+\.$/);
  assert.ok(lines.includes("Quad region pond: mapped quads (100 cells)."), lines.join("\n"));
  assert.ok(lines.includes("Corridor quads tagged: 36."));
  const adopted = s.adoptMesh(out.sections);
  assert.equal(adopted.summary.cells, out.report.cells);
  assert.equal(s.cells.verts.filter((v) => v.length === 4).length, 136);
  assert.equal(s.cells.tag.filter((t) => t === "pond").length, 100);
  s.restoreMesh(adopted.before);
  assert.equal(s.cells.mannings.length, 8);
});

test("Legacy block sizing: the desktop's pixel window, NoData kept, the size field's terrain term without feature seeds", () => {
  // 10 by 8 pixels of 2 m from (100, 50) down; a box over pixel columns 2..5 and rows 0..3 from the top.
  const values = new Float64Array(80).map((_, k) => k);
  values[2 * 10 + 3] = -9999;
  const dem = { width: 10, height: 8, origin: [100, 50], resolution: [2, -2], values, nodata: -9999 };
  const g = blockGrid(dem, [104.5, 43.5, 111.5, 48.5], 2);
  assert.deepEqual([g.columns, g.rows, g.x, g.y, g.dx, g.dy], [4, 4, 105, 43, 2, 2]);
  assert.deepEqual([...g.heights.slice(0, 4)], [3 * 10 + 2, 3 * 10 + 3, 3 * 10 + 4, 3 * 10 + 5].map((v) => 2 * v), "node row 0 is the window's bottom row");
  assert.ok(Number.isNaN(g.heights[1 * 4 + 1]), "NoData stays unknown");
  assert.equal(g.heights[2 * 4], 2 * (1 * 10 + 2));
  assert.deepEqual(blockGrid(dem, [0, 0, 1, 1], 1), { error: "The terrain raster does not cover the meshing domain." });
  assert.match(blockGrid({ ...dem, resolution: [2, 2] }, [104, 44, 110, 48], 1).error, /north-up/);
  // The request: the terrain term scaled as the targets; features seed only when refining near them.
  const base = { boundary: { source: "polygons", polygons: [[square(0, 0, 20)]] }, network: {}, terrainFor: () => ({ raster: nativeRaster({ ...dem, origin: [-1, 21], width: 10, height: 8, resolution: [3, -3] }, [0, 0, 20, 20], 1), blocks: { columns: 2, rows: 2, x: 0, y: 0, dx: 1, dy: 1, heights: [0, 0, 0, 0], tolerance: 0.1, outputLevel: 1 }, tolerance: 0 }) };
  const legacy = prepareMeshRequest(J, { ...base, sizing: { minimum: 2, maximum: 4, transition: 2, featureSize: 3 } }).request;
  assert.equal(legacy.sizeField.features, false);
  assert.deepEqual([legacy.sizeField.nearSize, legacy.sizeField.terrainBlocks.scale, legacy.sizeField.terrainBlocks.tolerance], [3 * 1.22, 1.22, 0.1]);
  assert.equal(legacy.options.terrainTolerance, 0, "no certification");
  const near = prepareMeshRequest(J, { ...base, sizing: { rules: "strict", minimum: 2, maximum: 4, transition: 2, refineNear: true, featureSize: 3 } }).request;
  assert.equal(near.sizeField.features, undefined);
  assert.equal(near.sizeField.terrainBlocks.scale, 1);
});

test("Legacy block sizing refines along a DEM step and reports it; without a tolerance it does not", async () => {
  // 1 m pixels over (-5, -5)..(45, 45), a 2 m step at x = 20.
  const values = new Float64Array(50 * 50).map((_, k) => 100 + (k % 50 >= 25 ? 2 : 0));
  const dem = { width: 50, height: 50, origin: [-5, 45], resolution: [1, -1], values, nodata: null };
  const inputs = (mode, tolerance) => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network: { nodes: [{ id: "J1", type: "JUNCTION", x: 5, y: 5, rim: 100, coupleable: true }], links: [], subcatchments: [], extent: [0, 0, 40, 40], couplingLaw: "" },
    boundary: { source: "polygons", polygons: [[square(0, 0, 40)]] },
    sizing: { minimum: 1, maximum: 10, transition: 1.5, featureSize: 4 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    dem: { dem, zFactor: 1, reference: "full" },
    terrain: { mode, tolerance },
  });
  const run = async (mode, tolerance) => {
    const out = generateMesh(await kit(), J, inputs(mode, tolerance));
    assert.ok(!out.error, out.error);
    let near = 0;
    for (let v = 0; v < out.mesh.x.length; v++) if (Math.abs(out.mesh.x[v] - 20) < 2 && out.mesh.y[v] > 5 && out.mesh.y[v] < 35) near++;
    return { out, near };
  };
  const off = await run("off", null),
    blocks = await run("blocks", 0.1),
    untoleranced = await run("blocks", null);
  assert.ok(blocks.near > 3 * off.near + 10, blocks.near + " vs " + off.near);
  assert.ok(reportLines(blocks.out.report).some((l) => /^Terrain: full DEM\. Legacy block sizing over the full DEM \(\d+ × \d+ pixels\), elevation tolerance 0\.1\.$/.test(l)), reportLines(blocks.out.report).join("\n"));
  assert.equal(untoleranced.near, off.near);
  assert.ok(reportLines(untoleranced.out.report).some((l) => /needs an elevation tolerance/.test(l)));
  // A US project on a meter grid: the tolerance in feet, written in meters.
  const us = generateMesh(await kit(), J, { ...inputs("blocks", 0.1), unitSystem: "US" });
  assert.ok(!us.error, us.error);
  assert.ok(reportLines(us.report).some((l) => /elevation tolerance 0\.03048\.$/.test(l)), reportLines(us.report).join("\n"));
  // Off and Adaptive keep their meaning; the dialog's method round-trips through the defaults.
  assert.equal(meshDefaults("SI").terrain.method, "adaptive");
});

test("conduit strips: the desktop's width on conduits with quads, none off or on drawn conduits under preserve; reported", async () => {
  const network = {
    nodes: [{ id: "J1", type: "JUNCTION", x: 20, y: 50, rim: 100, coupleable: true }, { id: "J2", type: "JUNCTION", x: 180, y: 50, rim: 99, coupleable: true }],
    links: [{ id: "C1", coords: [[20, 50], [180, 50]] }],
    subcatchments: [],
    extent: [0, 0, 200, 100],
    couplingLaw: "",
  };
  const inputs = (quads, policy) => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network,
    policy,
    boundary: { source: "polygons", polygons: [[[[0, 0], [200, 0], [200, 100], [0, 100], [0, 0]]]] },
    sizing: { minimum: 2, maximum: 10, transition: 2, featureSize: 4 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    quads,
  });
  const strips = { mode: "corridors", conduitStripWidth: 6 };
  const legacy = prepareMeshRequest(J, inputs(strips)),
    conduit = legacy.request.paths.find((p) => p.kind === 2);
  assert.equal(conduit.stripWidth, 6);
  assert.deepEqual(legacy.report.conduitPaths, { [legacy.request.paths.indexOf(conduit) + 1]: "C1" });
  assert.equal(legacy.request.options.stripSizeScale, 1.22);
  assert.equal(prepareMeshRequest(J, inputs({ ...strips, mode: "off" })).request.paths.find((p) => p.kind === 2).stripWidth, undefined, "quads off: none");
  const drawn = { ...network, links: [{ id: "C1", coords: [[20, 50], [100, 52], [180, 50]] }] };
  assert.equal(prepareMeshRequest(J, { ...inputs(strips, "preserve"), network: drawn }).request.paths.find((p) => p.kind === 2).stripWidth, undefined, "preserve: a drawn conduit keeps its edges");
  // Generated: the strip's quads along C1, the report's counts; the defaults carry the desktop's 10 ft.
  const out = generateMesh(await kit(), J, inputs(strips));
  assert.ok(!out.error, out.error);
  assert.ok(out.mesh.co.length - 1 > out.mesh.nt, "quads");
  assert.ok(reportLines(out.report).includes("Conduit strips: 1 placed, 0 dropped."), reportLines(out.report).join("\n"));
  const crowded = generateMesh(await kit(), J, { ...inputs(strips), network: { ...network, links: [...network.links, { id: "C2", coords: [[40, 52], [160, 52]] }] } });
  assert.ok(!crowded.error, crowded.error);
  assert.ok(reportLines(crowded.report).some((l) => /^Conduit strip C1 dropped: it crosses or crowds another constraint or strip/.test(l)), reportLines(crowded.report).join("\n"));
  assert.deepEqual([meshDefaults("US").quads.conduitStripWidth, meshDefaults("SI").quads.conduitStripWidth], [10, 3.048]);
  // Settings saved before strips (no width) get the desktop's 10 ft; 0 turns them off.
  const ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10] }, unitSystem: "SI", metersPerUnit: 1, crs: "local", vectors: [], entry: "m.inp" };
  const { conduitStripWidth: _, ...older } = meshDefaults("SI").quads;
  assert.equal(assembleInputs({ ...meshDefaults("SI"), quads: older }, ctx).inputs.quads.conduitStripWidth, 3.048);
  assert.equal(assembleInputs({ ...meshDefaults("SI"), quads: { ...older, conduitStripWidth: 0 } }, ctx).inputs.quads.conduitStripWidth, 0);
});

test("terrain tolerance: the automatic one from the full DEM's increments, the desktop's size-weighted rule and its refusals", async () => {
  // Whole-meter heights 100..102 over 1 m pixels: three increments, 3 m, though the averaged reference is fractional.
  const values = new Float64Array(50 * 50).map((_, k) => 100 + ((k % 50) + Math.floor(k / 50)) % 3);
  const dem = { width: 50, height: 50, origin: [-5, 45], resolution: [1, -1], values, nodata: null };
  assert.equal(verticalQuantum(dem, 1, [0, 0, 40, 40]), 1);
  const fractional = { ...dem, values: values.map((v, k) => (k === 0 ? 100.5 : v)) };
  assert.equal(verticalQuantum(fractional, 1, [0, 0, 40, 40]), 1, "the pixel outside the window does not count");
  assert.equal(verticalQuantum(fractional, 1), 0);
  const inputs = (sizing, terrain, dm = dem) => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network: { nodes: [{ id: "J1", type: "JUNCTION", x: 5, y: 5, rim: 100, coupleable: true }], links: [], subcatchments: [], extent: [0, 0, 40, 40], couplingLaw: "" },
    boundary: { source: "polygons", polygons: [[square(0, 0, 40)]] },
    sizing: { minimum: 1, maximum: 10, transition: 1.5, featureSize: 4, ...sizing },
    nodes: { enabled: true, useRim: true, separation: 2 },
    dem: dm ? { dem: dm, zFactor: 1, reference: "averaged", averagingSize: 3 } : null,
    terrain,
  });
  const auto = generateMesh(await kit(), J, inputs({}, { mode: "adaptive", tolerance: null }));
  assert.ok(!auto.error, auto.error);
  assert.ok(reportLines(auto.report).some((l) => /^Terrain: 3 × 3 pixel average, elevation tolerance 3\.$/.test(l)), reportLines(auto.report).join("\n"));
  // The size-weighted rule: Verified or Strict sizing, adaptive terrain and a DEM, as the desktop.
  const scaled = { mode: "targetSize", referenceSize: 5, minimumTolerance: 0.5, maximumTolerance: 0 };
  const refusal = "Size-weighted terrain tolerance requires adaptive terrain, a selected DEM and verified sizing.";
  assert.equal(generateMesh(await kit(), J, inputs({}, { mode: "adaptive", tolerance: 1, policy: scaled })).error, refusal, "Legacy sizing");
  assert.equal(generateMesh(await kit(), J, inputs({ rules: "verified" }, { mode: "blocks", tolerance: 1, policy: scaled })).error, refusal, "block sizing");
  assert.equal(generateMesh(await kit(), J, inputs({ rules: "verified" }, { mode: "adaptive", tolerance: 1, policy: scaled }, null)).error, refusal, "no DEM");
  const out = generateMesh(await kit(), J, inputs({ rules: "verified" }, { mode: "adaptive", tolerance: 1, policy: scaled }));
  assert.ok(!out.error, out.error);
  assert.ok(reportLines(out.report).some((l) => l.endsWith(" Tolerance scaled with the target cell size (1 at 5, at least 0.5).")), reportLines(out.report).join("\n"));
  assert.equal(out.report.job.resolvedOptions.terrainPolicy, "targetSize");
  // A US project on a meter grid: the tolerance and floor in feet, written in meters.
  const us = generateMesh(await kit(), J, { ...inputs({ rules: "verified" }, { mode: "adaptive", tolerance: 1, policy: scaled }), unitSystem: "US" });
  assert.ok(reportLines(us.report).some((l) => l.endsWith(" Tolerance scaled with the target cell size (0.3048 at 5, at least 0.1524).")), reportLines(us.report).join("\n"));
  const constant = generateMesh(await kit(), J, inputs({ rules: "verified" }, { mode: "adaptive", tolerance: 1, policy: { ...scaled, mode: "constant" } }));
  assert.equal(constant.report.job.resolvedOptions.terrainPolicy, "constant");
  assert.deepEqual([meshDefaults("SI").terrain.rule, meshDefaults("SI").terrain.referenceSize], ["constant", 10]);
});

test("terrain break lines: the desktop's leaf relief and averaged grid, lines along a DEM step as edges, on by default", async () => {
  // Leaf relief: a plane has none; 32 by 32 pixels with one pixel 1 m high per leaf: the median residual is that bump's.
  const plane = { width: 32, height: 32, origin: [0, 32], resolution: [1, -1], values: new Float64Array(1024).map((_, k) => (k % 32) * 0.5 + Math.floor(k / 32)), nodata: null };
  assert.ok(leafResidualMedian(plane, [0, 0, 32, 32], 1) < 1e-9);
  const bumps = { ...plane, values: new Float64Array(1024).map((_, k) => ((k % 32) % 16 === 5 && Math.floor(k / 32) % 16 === 7 ? 1 : 0)) };
  const r = leafResidualMedian(bumps, [0, 0, 32, 32], 2);
  assert.ok(r > 1.8 && r < 2, String(r));
  // Leaves with an unknown pixel do not count: two bumpy leaves, two flat ones each with a NoData pixel.
  const gaps = { ...bumps, nodata: -9999, values: bumps.values.map((v, k) => (Math.floor(k / 32) < 16 ? v : (k % 32) % 16 === 3 && Math.floor(k / 32) === 20 ? -9999 : 0)) };
  assert.equal(leafResidualMedian(gaps, [0, 0, 32, 32], 2), r);
  // The averaged grid: 2 by 2 block means at block centers, a block with no known pixel unknown.
  const values = new Float64Array(16).map((_, k) => k);
  values[0] = values[1] = values[4] = values[5] = -9999;
  const g = blockGrid({ width: 4, height: 4, origin: [0, 4], resolution: [1, -1], values, nodata: -9999 }, [0, 0, 4, 4], 1, 2);
  assert.deepEqual([g.columns, g.rows, g.x, g.y, g.dx, g.dy], [2, 2, 1, 1, 2, 2]);
  assert.deepEqual([...g.heights.slice(0, 2)], [(8 + 9 + 12 + 13) / 4, (10 + 11 + 14 + 15) / 4], "the bottom row first");
  assert.ok(Number.isNaN(g.heights[2]));
  // A 4 m step at x = 20 on 1 m pixels of whole meters (the automatic detection tolerance: three increments, 3 m):
  // with break lines the mesh lays vertices along it.
  const step = { width: 50, height: 50, origin: [-5, 45], resolution: [1, -1], values: new Float64Array(2500).map((_, k) => 100 + (k % 50 >= 25 ? 4 : 0)), nodata: null };
  const inputs = (breaklines) => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network: { nodes: [{ id: "J1", type: "JUNCTION", x: 5, y: 5, rim: 100, coupleable: true }], links: [], subcatchments: [], extent: [0, 0, 40, 40], couplingLaw: "" },
    boundary: { source: "polygons", polygons: [[square(0, 0, 40)]] },
    sizing: { minimum: 1, maximum: 8, transition: 1.5, featureSize: 4 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    dem: { dem: step, zFactor: 1, reference: "full" },
    terrain: { mode: "off", tolerance: null, breaklines },
  });
  const onStep = (m) => {
    let n = 0;
    for (let v = 0; v < m.x.length; v++) if (Math.abs(m.x[v] - 20) < 1e-9 && m.y[v] > 2 && m.y[v] < 38) n++;
    return n;
  };
  const on = generateMesh(await kit(), J, inputs({ enabled: true, tolerance: 0, minimumLength: 0, maximum: 0 })),
    off = generateMesh(await kit(), J, inputs({ enabled: false }));
  assert.ok(!on.error && !off.error, on.error || off.error);
  assert.ok(onStep(on.mesh) >= 4 && onStep(off.mesh) === 0, onStep(on.mesh) + " vs " + onStep(off.mesh));
  const lines = reportLines(on.report);
  assert.ok(lines.some((l) => /^Terrain: full DEM, no terrain refinement\. Break lines: \d+ found at a detection tolerance of 3, the \d+ strongest kept\.$/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /^Terrain break lines kept as mesh edges: \d+ pieces of \d+ lines/.test(l)), lines.join("\n"));
  assert.ok(!reportLines(off.report).some((l) => /[Bb]reak lines/.test(l)));
  // A 2 m minimum on 1 m pixels: the detector reads 2 by 2 pixel averages, as the desktop.
  const coarse = generateMesh(await kit(), J, { ...inputs({ enabled: true }), sizing: { minimum: 2, maximum: 8, transition: 1.5, featureSize: 4 } });
  assert.ok(reportLines(coarse.report).some((l) => / on 2 × 2 pixel averages, the \d+ strongest kept\.$/.test(l)), reportLines(coarse.report).join("\n"));
  // On by default, as the desktop; settings saved before (no key) align too.
  const ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10] }, unitSystem: "SI", metersPerUnit: 1, crs: "local", vectors: [], entry: "m.inp" };
  assert.equal(meshDefaults("SI").terrain.breaklines, true);
  const { breaklines: _, ...older } = meshDefaults("SI").terrain;
  assert.equal(assembleInputs({ ...meshDefaults("SI"), terrain: older }, ctx).inputs.terrain.breaklines.enabled, true);
});

test("quads between facing break lines: a sunken street's curbs carry quads between them, on with quads by default", async () => {
  // 1 m pixels; a street 8 m wide (x 20..28) sunk 0.5 m: two facing curbs with lower ground between.
  const values = new Float64Array(60 * 60).map((_, k) => 100 - (k % 60 >= 25 && k % 60 < 33 ? 0.5 : 0));
  const dem = { width: 60, height: 60, origin: [-5, 55], resolution: [1, -1], values, nodata: null };
  const inputs = (streetQuads, mode = "corridors") => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network: { nodes: [{ id: "J1", type: "JUNCTION", x: 5, y: 5, rim: 100, coupleable: true }], links: [], subcatchments: [], extent: [0, 0, 50, 50], couplingLaw: "" },
    boundary: { source: "polygons", polygons: [[square(0, 0, 50)]] },
    sizing: { minimum: 1, maximum: 10, transition: 1.5, featureSize: 4 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    dem: { dem, zFactor: 1, reference: "full" },
    terrain: { mode: "off", tolerance: null, breaklines: { enabled: true } },
    quads: { mode, streetQuads, conduitStripWidth: 0 },
  });
  const on = generateMesh(await kit(), J, inputs(true)),
    off = generateMesh(await kit(), J, inputs(false)),
    noQuads = generateMesh(await kit(), J, inputs(true, "off"));
  assert.ok(!on.error && !off.error && !noQuads.error, on.error || off.error || noQuads.error);
  const quads = (o) => o.mesh.co.length - 1 - o.mesh.nt;
  assert.ok(on.report.job.breaklineStrips >= 1 && quads(on) > 0, reportLines(on.report).join("\n"));
  assert.ok(reportLines(on.report).some((l) => /^Quads between facing break lines: \d+ strips placed, \d+ dropped\.$/.test(l)), reportLines(on.report).join("\n"));
  assert.ok(!reportLines(on.report).some((l) => /terrain bank pair/.test(l)), "not in the region planning lines");
  // Every quad lies on the street.
  for (let c = on.mesh.nt; c < on.mesh.co.length - 1; c++)
    for (let k = on.mesh.co[c]; k < on.mesh.co[c + 1]; k++) assert.ok(on.mesh.x[on.mesh.cv[k]] > 20 - 1e-6 && on.mesh.x[on.mesh.cv[k]] < 28 + 1e-6);
  assert.equal(quads(off), 0);
  assert.equal(quads(noQuads), 0);
  assert.equal(meshDefaults("SI").quads.streetQuads, true);
  const ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10] }, unitSystem: "SI", metersPerUnit: 1, crs: "local", vectors: [], entry: "m.inp" };
  const { streetQuads: _, ...older } = meshDefaults("SI").quads;
  assert.equal(assembleInputs({ ...meshDefaults("SI"), quads: older }, ctx).inputs.quads.streetQuads, true, "settings saved before");
});

test("bounded simplification: the desktop's third policy simplifies rings and lines, keeps conduits, regions and nodes, audits", async () => {
  // A 40 m square whose bottom side has a vertex 0.01 m off the straight line; a conduit with the same kink; a node.
  const network = {
    nodes: [{ id: "J1", type: "JUNCTION", x: 10, y: 20, rim: 100, coupleable: true }, { id: "J2", type: "JUNCTION", x: 30, y: 20, rim: 99, coupleable: true }],
    links: [{ id: "C1", coords: [[10, 20], [20, 20.01], [30, 20]] }],
    subcatchments: [],
    extent: [0, 0, 40, 40],
    couplingLaw: "",
  };
  const ring = [[0, 0], [20, 0.01], [40, 0], [40, 40], [0, 40], [0, 0]];
  const inputs = (policy) => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network,
    policy,
    boundary: { source: "polygons", polygons: [[ring]] },
    sizing: { minimum: 2, maximum: 8, transition: 2 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    quads: { mode: "corridors", regions: [{ ring: [[25, 25], [35, 25], [35, 35], [25, 35]], holes: [], spacing: 2, cells: "auto", tag: "pond" }], conduitStripWidth: 0 },
  });
  // The spec handed to MeshKit: the desktop's limits (trim deviation minimum ÷ 10, turn 5°, area 0.1 %), conduits and
  // regions as authored, the nodes protected.
  let spec = null;
  const spy = Object.create(await kit(), { simplifyConstraints: { value: (s) => ((spec = s), meshkit.simplifyConstraints(s)) } });
  const out = generateMesh(spy, J, inputs("bounded"));
  assert.ok(!out.error, out.error);
  const domain = spec.features.find((f) => f.role === "domain"),
    conduit = spec.features.find((f) => f.role === "line"),
    region = spec.features.find((f) => f.id === "region0");
  assert.deepEqual(domain.policy, { mode: "simplify", maxDeviation: 0.2, maxTurnDegrees: 5, maxAreaChangeFraction: 0.001, maxZDeviation: 0 });
  assert.deepEqual([conduit.policy, region.policy, region.role], [{ mode: "preserve" }, { mode: "preserve" }, "protected"]);
  assert.ok([[10, 20], [30, 20]].every(([x, y]) => [0, 2].some((k) => spec.protectedPoints[k] === x && spec.protectedPoints[k + 1] === y)), "the nodes");
  // The kink on the boundary goes; the conduit's stays (its vertex is in the mesh).
  const has = (x, y) => out.mesh.x.some((v, i) => Math.abs(v - x) < 1e-9 && Math.abs(out.mesh.y[i] - y) < 1e-9);
  assert.ok(!has(20, 0.01) && has(20, 20.01));
  assert.ok(reportLines(out.report).some((l) => /^Bounded simplification: 1 vertex removed \(largest deviation 0\.01, largest ring area change [\d.e-]+\); the independent audit passed over \d+ features and \d+ segments\.$/.test(l)), reportLines(out.report).join("\n"));
  // Legacy trims by straightness and Preserve keeps every vertex; neither runs the simplifier.
  for (const policy of ["legacy", "preserve"]) {
    const plain = generateMesh(await kit(), J, inputs(policy));
    assert.ok(!plain.error, plain.error);
    assert.ok(!reportLines(plain.report).some((l) => l.startsWith("Bounded simplification")));
  }
  assert.match(prepareMeshRequest(J, { ...inputs("bounded"), minimum: 2 }).error, /needs MeshKit's constraint simplifier/);
  // A US project on a meter grid: the elevation limit in feet, sent in meters; the dialog's defaults are the desktop's.
  const us = generateMesh(spy, J, { ...inputs("bounded"), unitSystem: "US", bounded: { areaPercent: 0.1, zDeviation: 1 } });
  assert.ok(!us.error, us.error);
  assert.equal(spec.features.find((f) => f.role === "domain").policy.maxZDeviation, 0.3048);
  assert.deepEqual([meshDefaults("SI").geometryArea, meshDefaults("SI").geometryZ], [0.1, 0]);
  const ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10] }, unitSystem: "SI", metersPerUnit: 1, crs: "local", vectors: [], entry: "m.inp" };
  const chosen = assembleInputs({ ...meshDefaults("SI"), policy: "bounded", geometryArea: 0.5, geometryZ: 0.2 }, ctx).inputs;
  assert.deepEqual([chosen.policy, chosen.bounded], ["bounded", { areaPercent: 0.5, zDeviation: 0.2 }]);
});

test("patch planning: the desktop's Legacy routing by default, Unified with Verified or Strict sizing; skewed regions mesh", async () => {
  const network = { nodes: [{ id: "J1", type: "JUNCTION", x: 5, y: 5, rim: 100, coupleable: true }], links: [], subcatchments: [], extent: [0, 0, 100, 100], couplingLaw: "" };
  const region = (ring, tag) => ({ ring, holes: [], spacing: 5, cells: "auto", tag });
  const inputs = (planning, rules, regions, mode = "corridors") => ({
    unitSystem: "SI",
    crsMetersPerUnit: 1,
    network,
    boundary: { source: "polygons", polygons: [[square(0, 0, 100)]] },
    sizing: { rules, minimum: 2, maximum: 8, transition: 2 },
    nodes: { enabled: true, useRim: true, separation: 2 },
    quads: { mode, planning, regions, conduitStripWidth: 0 },
  });
  const skew = [region([[20, 20], [60, 25], [65, 70], [15, 60]], "skew")],
    leaning = [region([[20, 30], [60, 30], [80, 65], [40, 65]], "lean")];
  // The request: Legacy unless Unified is chosen with Verified or Strict sizing; none with quads off.
  assert.equal(prepareMeshRequest(J, inputs("unified", "legacy", skew)).request.options.patchRouting, "legacy");
  assert.equal(prepareMeshRequest(J, inputs("unified", "verified", skew)).request.options.patchRouting, "unified");
  assert.equal(prepareMeshRequest(J, inputs("legacy", "verified", skew)).request.options.patchRouting, "legacy");
  assert.equal(prepareMeshRequest(J, inputs("unified", "verified", skew, "off")).request.options.patchRouting, undefined);
  const ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10] }, unitSystem: "SI", metersPerUnit: 1, crs: "local", vectors: [], entry: "m.inp" };
  assert.equal(assembleInputs({ ...meshDefaults("SI"), quads: { ...meshDefaults("SI").quads, planning: "unified" } }, ctx).inputs.quads.planning, "unified");
  const { planning: _, ...older } = meshDefaults("SI").quads;
  assert.equal(assembleInputs({ ...meshDefaults("SI"), quads: older }, ctx).inputs.quads.planning, "legacy", "settings saved before");
  const quads = (o) => o.mesh.co.length - 1 - o.mesh.nt;
  // A skewed four-sided region meshes with its quads under both routings (it failed the job under unified planning).
  for (const [planning, rules] of [["legacy", "legacy"], ["unified", "verified"]]) {
    const out = generateMesh(await kit(), J, inputs(planning, rules, skew));
    assert.ok(!out.error, planning + ": " + out.error);
    assert.ok(quads(out) > 0 && out.mesh.tag.slice(out.mesh.nt).every((t) => t === "skew"), planning);
  }
  // A parallelogram leaning 60°: the desktop's Legacy classifier finds no four corners (triangles, its reason); the
  // unified planner maps it.
  const legacy = generateMesh(await kit(), J, inputs("legacy", "legacy", leaning)),
    unified = generateMesh(await kit(), J, inputs("unified", "verified", leaning));
  assert.ok(!legacy.error && !unified.error, legacy.error || unified.error);
  assert.equal(quads(legacy), 0);
  assert.ok(reportLines(legacy.report).some((l) => /^Quad region lean: left to triangles: not four-sided/.test(l)), reportLines(legacy.report).join("\n"));
  assert.ok(reportLines(unified.report).some((l) => /^Quad region lean: mapped quads \(\d+ cells\)\.$/.test(l)) && quads(unified) > 0, reportLines(unified.report).join("\n"));
  // Open blocks under Legacy routing come from the desktop's pilot pass, and the report says so.
  const blocks = generateMesh(await kit(), J, { ...inputs("legacy", "legacy", []), boundary: { source: "polygons", polygons: [[square(0, 0, 400)]] }, network: { ...network, extent: [0, 0, 400, 400] }, quads: { mode: "blocks", planning: "legacy", regions: [], conduitStripWidth: 0 } });
  assert.ok(!blocks.error, blocks.error);
  assert.ok(blocks.report.job.openBlocksPlaced > 0 && quads(blocks) > 0, reportLines(blocks.report).join("\n"));
  assert.ok(reportLines(blocks.report).some((l) => /^Open blocks \(the desktop's pilot pass\): \d+ placed, \d+ embedded, [\d,]+ quads\.$/.test(l)), reportLines(blocks.report).join("\n"));
});
