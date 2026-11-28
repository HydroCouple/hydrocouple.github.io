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
import { surfaceOutputPath, meshRegions, aggregate, regionStats } from "../surface-results.mjs";
import { timeLabel } from "../result-tables.mjs";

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
