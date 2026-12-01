// Channel burn-in in the workbench: the editing session's burnProfiles through the model worker (it must be on the
// worker's list, as meshNetwork is), the mesh worker's burn of a raster layer (burn-raster: a fingerprinted GeoTIFF and
// its report) and its burn before meshing (generate-model: the Report's note), the dialog lines, and the Generate mesh
// option. Both workers run here through their own message handlers (a stand-in `self`); one wasm engine, MeshKit for
// the meshing case. The desktop's deck: tests/fixtures/channel_burn_creek.inp (CFS, so feet).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { openRaster } from "../rasters.mjs";
import { writeGeoTiff } from "../geotiff-write.mjs";
import { burnOptions } from "../burn-select.mjs";
import { burnSummaryLines } from "../burn-job.mjs";
import { buildBurnProfile, sectionFromWidths, burnDefaults } from "../burn-profile.mjs";
import { meshDefaults, assembleInputs, reportLines, dtmZFactor } from "../mesh-generate.mjs";

// The workers' globals: each module installs self.onmessage; messages go to whichever sink is listening.
globalThis.self = {};
let sink = () => {};
globalThis.postMessage = (message) => sink(message);
await import("../model-worker.mjs");
const modelWorker = self.onmessage;
await import("../worker.mjs");
const meshWorker = self.onmessage;
let seq = 0;
/** One request to the model worker, as the editor's call(). */
async function ask(op, ...args) {
  let reply;
  sink = (m) => (reply = m);
  await modelWorker({ data: { id: ++seq, op, args } });
  if (reply.error) throw new Error(reply.error);
  return reply.result;
}
/** One mesh worker job: every message it posted. */
async function job(data) {
  const posted = [];
  sink = (m) => posted.push(m);
  await meshWorker({ data });
  return posted;
}
const near = (a, b, tol, what = "") => assert.ok(Math.abs(a - b) <= tol, what + " " + a + " vs " + b + " (±" + tol + ")");
const FT = 0.3048;
let opened = null;
const creek = async () =>
  (opened ??= ask("open", { name: "creek.inp", entry: "creek.inp", inputs: { "creek.inp": new Uint8Array(await readFile(new URL("./fixtures/channel_burn_creek.inp", import.meta.url))) }, anchor: null, split: false }));
// The desktop's end-to-end DEM: 280 × 130 one-unit pixels from (-35, 65) at 32 m, in EPSG:32615.
const creekDem = () => writeGeoTiff({ width: 280, height: 130, origin: [-35, 65], resolution: [1, -1], values: new Float32Array(280 * 130).fill(32), nodata: -9999 }, { epsg: 32615 });

test("session: burnProfiles answers through the model worker, in the mesh's frame", async () => {
  await creek();
  // A US model in a feet CRS: the mesh is in project units, so nothing scales.
  const ft = await ask("burnProfiles", { mode: "allOpen" }, burnOptions("US"), { metersPerUnit: FT });
  assert.deepEqual(
    ft.profiles.map((p) => p.conduitId),
    ["CREEK1", "CREEK2"],
  );
  assert.deepEqual(
    ft.candidates.map((c) => [c.conduitId, c.accepted, c.reason]),
    [
      ["CREEK1", true, ""],
      ["CREEK2", true, ""],
      ["CULV1", false, "closed section (a culvert is a structure, not terrain)"],
      ["ROAD1", false, 'street section (enable "burn streets" to include)'],
    ],
  );
  near(ft.options.forceHalfWidth, 2, 1e-12, "the desktop's 2, in feet");
  assert.deepEqual([ft.profiles[0].bedZ[0], ft.profiles[0].centerline.length], [100, 3]);
  // The same model in a meter CRS: lengths and heights into meters (the engine reads such a mesh in SI).
  const m = await ask("burnProfiles", { mode: "allOpen" }, burnOptions("US"), { metersPerUnit: 1 });
  near(m.options.forceHalfWidth, 2 * FT, 1e-12, "2 ft in meters");
  near(m.profiles[0].bedZ[0], 100 * FT, 1e-12);
  near(m.profiles[1].section.sMax, ft.profiles[1].section.sMax * FT, 1e-9);
  assert.deepEqual(m.profiles[0].centerline, ft.profiles[0].centerline, "centerlines stay in the model's coordinates");
  // Refusals: a CRS in neither the project's unit nor meters; nothing burnable in the list.
  assert.match((await ask("burnProfiles", { mode: "allOpen" }, burnOptions("US"), { metersPerUnit: 0.5 })).error, /misread/);
  const none = await ask("burnProfiles", { mode: "explicitList", conduitIds: ["CULV1"] }, burnOptions("US"), { metersPerUnit: FT });
  assert.equal(none.error, "No selected channel has a usable open section.");
  assert.equal(none.candidates.find((c) => c.conduitId === "CULV1").reason, "closed section (a culvert is a structure, not terrain)");
});

test("mesh worker: burn-raster writes the burned DEM and its report under a fingerprinted name", async () => {
  await creek();
  const p = await ask("burnProfiles", { mode: "allOpen" }, burnOptions("US"), { metersPerUnit: FT }),
    bytes = creekDem(),
    zFactor = dtmZFactor("m", 0, FT), // a DEM in meters into a mesh in feet
    request = { type: "burn-raster", name: "creek_dem.tif", bytes, band: 1, modelEpsg: 32615, zFactor, profiles: p.profiles, options: p.options, units: "test units", notes: p.warnings },
    posted = await job(request),
    out = posted.at(-1);
  assert.deepEqual(
    posted.map((m) => m.type),
    ["status", "burned"],
  );
  assert.equal(posted[0].message, "Burning channels into creek_dem.tif…");
  assert.ok(!out.error, out.error);
  assert.match(out.path, /^rasters\/creek_dem_burned_[0-9a-f]{8}\.tif$/);
  assert.equal(out.reportPath, out.path.replace(/\.tif$/, "_report.csv"));
  // The bend of CREEK1 holds its bed, 99.5 ft, in the DEM's meters (the 3.28x trap the other way would be 326 m).
  const r = await openRaster("burned.tif", out.tif),
    at = (x, y) => r.bands[0][Math.floor(65 - y) * 280 + Math.floor(x + 35)];
  assert.deepEqual([r.epsg, r.width, r.height, r.nodata], [32615, 280, 130, -9999]);
  near(at(60.5, 9.5), 99.5 * FT, 0.05);
  assert.equal(at(15.5, -49.5), 32, "the refused culvert keeps the ground");
  const csv = new TextDecoder().decode(out.csv);
  assert.match(csv, /^# source DEM,rasters\/creek_dem\.tif$/m);
  assert.ok(csv.includes("# burned DEM," + out.path + "\n") && csv.includes("# units,test units\n"));
  assert.match(csv, /^CREEK1,121\.655,100,99,/m);
  assert.ok(out.stats.pixelsLowered > 0 && out.stats.maxIncision > 0);
  // The same burn names the same file; another Z factor, another file; a raster outside the model's EPSG is refused.
  assert.equal((await job(request)).at(-1).path, out.path);
  assert.notEqual((await job({ ...request, zFactor: 1 })).at(-1).path, out.path);
  assert.match((await job({ ...request, modelEpsg: 25832 })).at(-1).error, /creek_dem\.tif is in EPSG:32615, not the model's EPSG:25832/);
  // The dialog's report.
  const lines = burnSummaryLines({ name: "creek_dem.tif", candidates: p.candidates, stats: out.stats, warnings: p.warnings, demUnit: "m" });
  assert.match(lines[0], /^Burned 2 conduits into creek_dem\.tif: [\d,]+ pixels replaced, [\d,]+ lowered, [\d,]+ unchanged, 0 no-data kept; largest incision [\d.]+ m\.$/);
  assert.deepEqual(lines.slice(1), [
    "Refused CULV1: closed section (a culvert is a structure, not terrain).",
    'Refused ROAD1: street section (enable "burn streets" to include).',
  ]);
});

test("dialog report: listed conduits are counted, conduits off the raster named", () => {
  const stats = { pixelsReplaced: 1, pixelsLowered: 2, pixelsUnchanged: 0, pixelsNoData: 0, maxIncision: 0.5, perConduit: [{ conduitId: "A", replaced: 1, lowered: 2, unchanged: 0, noDataKept: 0 }, { conduitId: "B", replaced: 0, lowered: 0, unchanged: 0, noDataKept: 0 }] };
  const candidates = [
    { conduitId: "A", accepted: true, reason: "" },
    { conduitId: "B", accepted: true, reason: "" },
    { conduitId: "C", accepted: false, reason: "not in the selection" },
    { conduitId: "D", accepted: false, reason: "not in the selection" },
  ];
  assert.deepEqual(burnSummaryLines({ name: "d.tif", candidates, stats, warnings: ["conduit 'A': adverse slope, bed rises 0.1 from upstream to downstream"], demUnit: "ft" }), [
    "Burned 2 conduits into d.tif: 1 pixels replaced, 2 lowered, 0 unchanged, 0 no-data kept; largest incision 0.5 ft.",
    "Off the raster (no pixel burned): B.",
    "2 conduits not in the list.",
    "conduit 'A': adverse slope, bed rises 0.1 from upstream to downstream.",
  ]);
});

test("Generate mesh: the checkbox is off by default and burns only with a DTM", () => {
  const o = meshDefaults("SI"),
    ctx = { network: { nodes: [], links: [], subcatchments: [], extent: [0, 0, 10, 10], couplingLaw: "" }, unitSystem: "SI", metersPerUnit: 1, vectors: [] };
  assert.equal(o.burnChannels, false);
  assert.equal(assembleInputs({ ...o, dtm: { id: "r", band: 1, dtmUnit: "m", zFactor: 0 } }, ctx).burn, false);
  assert.equal(assembleInputs({ ...o, burnChannels: true, dtm: { id: "r", band: 1, dtmUnit: "m", zFactor: 0 } }, ctx).burn, true);
  assert.equal(assembleInputs({ ...o, burnChannels: true }, ctx).burn, false, "no DTM, nothing to burn");
  assert.equal(dtmZFactor("ft", 0, 1), FT);
  assert.equal(dtmZFactor("ft", 2.5, 1), 2.5, "an entered factor wins");
});

test("mesh worker: generate-model burns the DTM before meshing and the Report says so", async () => {
  // A 40 m square at 10 m with a conduit across it; its channel (bed 8 → 7.5 m) is cut into the terrain first.
  const square = (x, y, w) => [
    [x, y],
    [x + w, y],
    [x + w, y + w],
    [x, y + w],
  ];
  const dtm = { name: "flat.tif", bytes: writeGeoTiff({ width: 40, height: 40, origin: [0, 40], resolution: [1, -1], values: new Float32Array(1600).fill(10), nodata: null }, { epsg: 25832 }), band: 1, zFactor: 1, reference: "full", averagingSize: 0 },
    network = { nodes: [], links: [{ id: "C1", coords: [[2, 20], [38, 20]] }], subcatchments: [], extent: [0, 0, 40, 40], couplingLaw: "" },
    inputs = { unitSystem: "SI", crsMetersPerUnit: 1, network, boundary: { source: "polygons", polygons: [[square(0, 0, 40)]] }, sizing: { minimum: 2, maximum: 6, transition: 2 }, nodes: { enabled: false }, conduits: true, terrain: { mode: "adaptive", tolerance: 0.2 } },
    profile = buildBurnProfile({ conduitId: "C1", centerline: network.links[0].coords, zUp: 8, zDn: 7.5, section: sectionFromWidths([0, 1, 2], [4, 8, 12]) }, { ...burnDefaults(), clipToBanks: false }),
    burn = { profiles: [profile], options: { ...burnDefaults(), forceHalfWidth: 2 }, refused: 1, demUnit: "m" };
  const plain = (await job({ type: "generate-model", inputs, dtm, modelEpsg: 25832 })).at(-1),
    burned = (await job({ type: "generate-model", inputs, dtm, burn, modelEpsg: 25832 })).at(-1);
  assert.ok(!plain.error && !burned.error, plain.error || burned.error);
  // [2D_VERTICES] rows: X Y Z [TAG].
  const zs = (out) =>
    out.sections
      .split("[2D_VERTICES]")[1]
      .split("\n[")[0]
      .split("\n")
      .filter((l) => l.trim() && !l.startsWith(";;"))
      .map((l) => Number(l.trim().split(/\s+/)[2]));
  assert.ok(Math.min(...zs(plain)) >= 10 - 1e-9, "unburned, the terrain is flat");
  const lowest = Math.min(...zs(burned));
  assert.ok(lowest < 8.5 && lowest >= 7.5 - 1e-9, "burned, the mesh follows the bed: " + lowest);
  const note = burned.report.notes[0];
  assert.match(note, /^Channels burned into the terrain before meshing: 1 conduit \(1 refused\), [\d,]+ pixels lowered and [\d,]+ replaced, largest incision 2\.493 m\.$/, "the last pixel inside the cap: 10 - (8 - 0.5 × 35.5 / 36)");
  assert.ok(reportLines(burned.report).includes(note), "the Report tab lists it");
  assert.ok(!(plain.report.notes || []).some((n) => n.startsWith("Channels burned")));
});
