// 2D cells and regions in the Results dialog (interaction phase V5c): the run's 2D results file from the
// deck, the desktop's regions (each cell, the selection, each tag, the domain), how a region's cells
// combine at a report time, and region statistics that are the ENGINE's per-cell statistics combined
// over space (owner rule: never computed from the report frames) — checked against the file of a real
// run of the coupled example (one engine run).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { Output2DReader } from "../vendor/engine/index.js";
import { simulate } from "../simulation.mjs";
import { readSurface, readSlices } from "../series.mjs";
import { surfaceOutputPath, meshRegions, aggregate, massFactor, regionStats } from "../surface-results.mjs";
import { timeLabel, networkStatColumns, networkStatRows, sampleIntervals } from "../result-tables.mjs";

test("the run's 2D results file is the deck's [2D_OPTIONS] OUTPUT_FILE, relative to the deck", () => {
  const deck = "[OPTIONS]\nOUTPUT_FILE wrong.h5\n\n[2D_OPTIONS]\nMOMENTUM_EQUATION LI\nOUTPUT_FILE   surface.h5   ;; HDF5 output\n";
  assert.equal(surfaceOutputPath(deck, "dir/m.inp", { "dir/surface.h5": 1 }), "dir/surface.h5");
  assert.equal(surfaceOutputPath(deck, "m.inp", { "dir/surface.h5": 1 }), null, "not in the run's files");
  assert.equal(surfaceOutputPath('[2D_OPTIONS]\nOUTPUT_FILE "my results.h5"\n', "m.inp", { "my results.h5": 1 }), "my results.h5");
  assert.equal(surfaceOutputPath("[OPTIONS]\nFLOW_UNITS CMS\n", "m.inp", {}), null);
});

test("regions as the desktop labels them; a region's cells at a report time", () => {
  const tags = ["b", "A", "", "b", "c"];
  assert.deepEqual(
    meshRegions([3, 1, 1, 9], tags, 5, { eachCell: true }).map((r) => [r.label, r.cells]),
    [
      ["Cell 1", [1]],
      ["Cell 3", [3]],
      ["Selection (2 cells)", [1, 3]],
      ["Tag: A (1 cell)", [1]],
      ["Tag: b (2 cells)", [0, 3]],
      ["Tag: c (1 cell)", [4]],
      ["Domain (5 cells)", [0, 1, 2, 3, 4]],
    ],
  );
  assert.deepEqual(
    meshRegions([], ["x"], 5).map((r) => r.label),
    ["Domain (5 cells)"],
    "no selection; tags that do not cover the mesh are left out",
  );
  // Missing values are left out, never counted as zero; the area-weighted mean skips cells without area.
  const values = [1, NaN, 3, 5],
    area = [1, 1, 0, 2],
    all = [0, 1, 2, 3];
  assert.equal(aggregate(values, all, area, "area"), 11 / 3);
  assert.equal(aggregate(values, all, area, "mean"), 3);
  assert.equal(aggregate(values, all, area, "sum"), 9);
  assert.ok(Number.isNaN(aggregate(values, [1], area, "mean")));
});

test("a concentration's regions: the depth mask and the mass, as the desktop's hand sums (V5e)", () => {
  // Cells 0..3: areas 1, 2, 3, 4 m²; cell 2's concentration is missing; cell 3 holds no water.
  const area = [1, 2, 3, 4],
    conc = [10, 20, NaN, 0],
    depth = [0.5, 0.25, 0.4, 0],
    all = [0, 1, 2, 3];
  assert.equal(aggregate(conc, all, area, "sum", depth), 30, "the waterless cell is left out, not a zero");
  assert.equal(aggregate(conc, all, area, "mean", depth), 15);
  assert.ok(Math.abs(aggregate(conc, all, area, "area", depth) - 50 / 3) < 1e-12);
  // mg/L = g/m³ → kg: 10 × 0.5 × 1 + 20 × 0.25 × 2 = 15 g = 0.015 kg; the waterless cell holds none.
  const { factor, units } = massFactor("MG/L");
  assert.equal(units, "kg");
  assert.ok(Math.abs(aggregate(conc, all, area, "mass", depth, factor) - 0.015) < 1e-12);
  assert.equal(aggregate(conc, [3], area, "mass", depth, factor), 0, "a dry region's mass is a known zero");
  assert.ok(Number.isNaN(aggregate(conc, [3], area, "sum", depth)), "but it has no concentration");
  assert.ok(Number.isNaN(aggregate(conc, all, area, "mass", null, factor)), "mass needs the depth");
  assert.ok(Number.isNaN(aggregate(conc, [0], area, "sum", [-1])), "a negative depth is missing");
  assert.ok(Number.isNaN(aggregate(conc, [2], area, "sum", depth)), "a region of only the missing cell is missing, not zero");
  assert.deepEqual([massFactor("ug/L"), massFactor("g/m³"), massFactor("#/L"), massFactor("count/L")], [
    { factor: 1e-6, units: "kg" },
    { factor: 1e-3, units: "kg" },
    { factor: 1000, units: "count" },
    { factor: 1000, units: "count" },
  ]);
  assert.equal(massFactor("m"), null);
  assert.equal(massFactor(""), null);
});

test("region statistics combine the engine's per-cell statistics over space", () => {
  const env = {
    maxDepth: [0.1, 0.5, NaN],
    timeMaxDepth: [1, 2, NaN],
    meanDepth: [0.05, 0.2, NaN],
    maxHead: [10, 11, NaN],
    minHead: [9, 8.5, NaN],
    maxSpeed: [0.3, 0.2, NaN],
    timeMaxSpeed: [1.5, 2.5, NaN],
  };
  assert.deepEqual(regionStats(env, [1, 3, 1], [0, 1, 2]), { maxDepth: 0.5, timeMaxDepth: 2, meanDepth: (0.05 * 1 + 0.2 * 3) / 4, maxHead: 11, minHead: 8.5, maxSpeed: 0.3, timeMaxSpeed: 1.5 });
  assert.ok(Object.values(regionStats(env, [1, 3, 1], [2])).every(Number.isNaN), "a never-wet cell has no statistics");
  assert.ok(Number.isNaN(regionStats({}, [1], [0]).maxDepth), "a file without the statistic");
});

test("the coupled example's 2D results file: variables, cells, regions and the engine's statistics", async () => {
  const name = "coupled.inp",
    text = await readFile(new URL("../examples/" + name, import.meta.url));
  const run = await simulate(await create(), { name, entry: name, inputs: { [name]: new Uint8Array(text) }, anchor: null, split: false });
  const h5 = surfaceOutputPath(new TextDecoder().decode(text), name, run.files);
  assert.equal(h5, "2d_complete_example.h5");
  const module = await create();
  assert.equal(readSlices(module, run.files["run/model.out"], []).step, 300, "the report step of the binary output");
  const cells = [3, 5];
  const r = readSurface(module, run.files[h5], [
    { key: "c", type: "cells", variable: "depth", cells },
    { key: "s", type: "cells", variable: "speed", cells },
    { key: "d", type: "regions", variable: "depth", regions: [[0, 1, 2, 3, 4, 5, 6, 7]], aggregate: "sum" },
    { key: "a", type: "regions", variable: "depth", regions: [[0, 1, 2, 3, 4, 5, 6, 7]], aggregate: "area" },
    { key: "t", type: "stats", regions: [[0, 1, 2, 3, 4, 5, 6, 7], [3]] },
    { key: "x", type: "cells", variable: "nothing", cells },
  ]);
  assert.equal(r.count, 8);
  assert.equal(r.seconds.length, 72);
  assert.equal(timeLabel(r.start, r.seconds[0]), "2024-01-01 00:05:00", "the file's report times on SWMM's UTC wall clock");
  assert.deepEqual(r.variables.slice(0, 5), [
    ["depth", "Depth", "m"],
    ["head", "Water surface", "m"],
    ["speed", "Speed", "m/s"],
    ["infil_cum", "Cumulative infiltration", "m"],
    ["infil_rate", "Infiltration rate", "m/s"],
  ]);
  assert.ok(r.variables.some(([v]) => v === "vx") && r.variables.some(([v]) => v === "rain_cum"));
  assert.match(r.results[5].error, /No 2D result nothing/);

  // The same values read straight from the file.
  module.FS.writeFile("/check.h5", run.files[h5]);
  const file = new Output2DReader(module, "/check.h5");
  const at = (set, p) => file.read("/Mesh2_face_" + set, [p]).data;
  const area = file.read("/Mesh2_face_area").data;
  const last = r.seconds.length - 1;
  assert.deepEqual(Array.from(r.results[0].values.slice(last * 2)), Array.from(Float32Array.from(cells.map((c) => at("depth", last)[c]))));
  const vx = at("vx", last),
    vy = at("vy", last);
  assert.deepEqual(Array.from(r.results[1].values.slice(last * 2)), Array.from(Float32Array.from(cells.map((c) => Math.hypot(vx[c], vy[c])))));
  const depth = at("depth", last).filter(Number.isFinite);
  assert.equal(r.results[2].values[last], Math.fround(depth.reduce((s, v) => s + v, 0)));
  const d = at("depth", last);
  let num = 0,
    den = 0;
  for (let c = 0; c < 8; c++)
    if (Number.isFinite(d[c]) && area[c] > 0) {
      num += d[c] * area[c];
      den += area[c];
    }
  assert.equal(r.results[3].values[last], Math.fround(num / den));

  // Region statistics are the engine's: the deepest cell's maximum and its time, the area-weighted mean of the means.
  const env = (set) => file.read("/Mesh2_face_" + set).data;
  const maxDepth = env("max_depth"),
    deepest = maxDepth.indexOf(Math.max(...maxDepth.filter(Number.isFinite)));
  const [domain, three] = r.results[4].rows;
  assert.equal(domain.maxDepth, maxDepth[deepest]);
  assert.equal(domain.timeMaxDepth, env("time_max_depth")[deepest]);
  assert.equal(domain.maxHead, Math.max(...env("max_head").filter(Number.isFinite)));
  assert.equal(domain.minHead, Math.min(...env("min_head").filter(Number.isFinite)));
  assert.equal(domain.maxSpeed, Math.max(...env("max_velocity").filter(Number.isFinite)));
  assert.deepEqual([three.maxDepth, three.meanDepth, three.timeMaxSpeed], [maxDepth[3], env("mean_depth")[3], env("time_max_velocity")[3]]);
  // The engine's maximum is taken at every solver step, so it is never below the deepest report frame.
  let framesMax = 0;
  for (let p = 0; p <= last; p++) framesMax = Math.max(framesMax, ...Array.from(at("depth", p)).filter(Number.isFinite));
  assert.ok(domain.maxDepth >= framesMax - 1e-9, domain.maxDepth + " vs frames " + framesMax);
  file.close();
});

test("the 2D quality fixture: surface concentrations, a region's mass and J1's load (V5e)", async () => {
  const name = "quality2d.inp",
    text = await readFile(new URL("./fixtures/" + name, import.meta.url));
  const run = await simulate(await create(), { name, entry: name, inputs: { [name]: new Uint8Array(text) }, anchor: null, split: false });
  const h5 = surfaceOutputPath(new TextDecoder().decode(text), name, run.files);
  const module = await create();
  const all = [0, 1, 2, 3];
  const r = readSurface(module, run.files[h5], [
    { key: "c", type: "cells", variable: "conc:0", cells: [1] },
    { key: "m", type: "regions", variable: "conc:0", regions: [all, [1]], aggregate: "mass" },
    { key: "a", type: "regions", variable: "conc:0", regions: [all], aggregate: "area" },
    { key: "x", type: "regions", variable: "depth", regions: [all], aggregate: "mass" },
  ]);
  assert.deepEqual(r.variables.at(-1), ["conc:0", "Cu concentration", "mg/L", true]);
  assert.match(r.results[3].error, /Mass needs a surface concentration/);
  // The same values from the file: concentration × depth × area, g → kg.
  module.FS.writeFile("/q.h5", run.files[h5]);
  const file = new Output2DReader(module, "/q.h5");
  const area = file.read("/Mesh2_face_area").data;
  let wet = 0;
  for (let p = 0; p < r.seconds.length; p++) {
    const c = file.read("/Mesh2_face_species_conc", [p, 0]).data,
      h = file.read("/Mesh2_face_depth", [p]).data;
    let mass = 0,
      num = 0,
      den = 0;
    for (const k of all) {
      mass += h[k] > 0 ? c[k] * h[k] * area[k] * 1e-3 : 0;
      if (h[k] > 0) (num += c[k] * area[k]), (den += area[k]);
    }
    if (mass > 0) wet++;
    assert.equal(r.results[0].values[p], Math.fround(c[1]), "a cell shows the stored value");
    assert.equal(r.results[1].values[p * 2], Math.fround(mass), "the domain's mass at report " + p);
    assert.equal(r.results[1].values[p * 2 + 1], Math.fround(h[1] > 0 ? c[1] * h[1] * area[1] * 1e-3 : 0));
    assert.equal(r.results[2].values[p], den > 0 ? Math.fround(num / den) : NaN);
  }
  file.close();
  assert.ok(wet > 0 && r.results[1].values[0] > 0.01, "the pan holds Cu at the start: " + r.results[1].values[0] + " kg");

  // J1's Cu load: the time integral of total inflow × concentration, m³/s · mg/L · s → kg.
  const s = readSlices(module, run.files["run/model.out"], [
    { key: "TOTAL_INFLOW", kind: "node", variable: "TOTAL_INFLOW" },
    { key: "POLLUT:0", kind: "node", variable: "POLLUT:0" },
  ]);
  assert.equal(s.flowUnits, "CMS");
  assert.deepEqual(s.pollutantUnits, ["mg/L"]);
  const n = s.ids.node.length,
    j = s.ids.node.indexOf("J1"),
    dt = sampleIntervals(s.seconds, s.step);
  let load = 0;
  for (let p = 0; p < s.seconds.length; p++) load += s.slices[0].values[p * n + j] * s.slices[1].values[p * n + j] * dt[p] * 1000 * 1e-6;
  const columns = networkStatColumns("node", s.flowUnits, s.pollutants, s.pollutantUnits),
    rows = networkStatRows(s.ids.node, columns, { TOTAL_INFLOW: s.slices[0].values, "POLLUT:0": s.slices[1].values }, s.seconds, s.step);
  assert.equal(columns.at(-1).label + " (" + columns.at(-1).units + ")", "Cu load (integrated from report-step samples) (kg)");
  assert.ok(load > 0, "J1 carries Cu from the surface");
  assert.equal(rows[j].load0, +load.toPrecision(6));
});
