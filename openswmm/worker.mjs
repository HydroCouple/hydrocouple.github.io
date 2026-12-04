import { readHydrograph, readSeries, readSlices, readSurface } from "./series.mjs";
import { simulate, runScenarios, ownBuffers } from "./simulation.mjs";
import { buildSurface } from "./surface.mjs";
import { getTerrain, terrainRaster } from "./terrain.mjs";
import { placement } from "./crs.mjs";
import { writeGeoTiff } from "./geotiff-write.mjs";
// Run control: the stepping loop yields at every preview sample so these messages get through.
// `wake` releases a paused run; `resume` is the state a stopped run saved (simulate's input), never a function.
// `live` and `live1d` are the run's live results (O2): off, its samples read no result.
const control = { paused: false, stop: false, wake: null, resume: null, forcings: [], live: true, live1d: [] };
control.check = async () => {
  await new Promise((r) => setTimeout(r, 0));
  while (control.paused && !control.stop)
    await new Promise((r) => (control.wake = r));
  return control.stop ? "stop" : "continue";
};
self.onmessage = async ({ data }) => {
  if (data.type === "force") {
    // Taken by the run at its next preview sample.
    control.forcings.push(data.forcing);
    return;
  }
  if (data.type === "live") {
    // Live results on or off, or the map's 1D results to read: taken by the run at its next preview sample.
    if ("on" in data) control.live = !!data.on;
    if (data.live1d) control.live1d = data.live1d;
    return;
  }
  if (data.type === "pause" || data.type === "resume" || data.type === "stop") {
    control.paused = data.type === "pause";
    if (data.type === "stop") control.stop = true;
    if (!control.paused) control.wake?.();
    postMessage({ type: "control", state: data.type });
    return;
  }
  try {
    if (data.type === "plot-series") {
      const { default: create } =
        await import("./vendor/engine/openswmm_engine.js");
      postMessage({ type: "plot-series", result: readSeries(await create(), data.bytes, data.requests) });
      return;
    }
    if (data.type === "result-slices") {
      // V4b: every object's value of a variable at each period, for the map's result styling.
      const { default: create } = await import("./vendor/engine/openswmm_engine.js");
      const result = readSlices(await create(), data.bytes, data.requests);
      postMessage({ type: "result-slices", result }, result.slices.filter((s) => s.values).map((s) => s.values.buffer));
      return;
    }
    if (data.type === "surface-results") {
      // V5c: 2D cells and regions in the Results dialog, from the run's 2D results file.
      const { default: create } = await import("./vendor/engine/openswmm_engine.js");
      const result = readSurface(await create(), data.bytes, data.requests);
      postMessage({ type: "surface-results", result }, result.results.filter((r) => r.values).map((r) => r.values.buffer));
      return;
    }
    if (data.type === "series-many") {
      // One module reads the same series from each scenario's output in turn.
      const { default: create } =
        await import("./vendor/engine/openswmm_engine.js");
      const module = await create();
      postMessage({
        type: "series-many",
        results: data.list.map((bytes) => (bytes ? readHydrograph(module, bytes, data.selection) : null)),
      });
      return;
    }
    if (data.type === "generate-model") {
      // M2b-3: Generate mesh for the open model: MeshKit, JSTS and the terrain raster (no engine).
      const [{ default: create }, { default: J }, { generateMesh, meshDem }, { openRaster }] = await Promise.all([import("./vendor/mesh/meshkit.mjs"), import("./vendor/jsts/jsts.mjs"), import("./mesh-generate.mjs"), import("./rasters.mjs")]);
      let dem = null,
        burned = null;
      if (data.dtm) {
        postMessage({ type: "status", message: "Reading the terrain raster…" });
        const d = meshDem(await openRaster(data.dtm.name, data.dtm.bytes), data.dtm.band, data.modelEpsg);
        if (d.error) return postMessage({ type: "generated", error: d.error });
        dem = { dem: d.dem, zFactor: data.dtm.zFactor, reference: data.dtm.reference, averagingSize: data.dtm.averagingSize };
        if (data.burn) {
          // Channel burn-in: the session's profiles burned into the DTM, which is then meshed as any other.
          postMessage({ type: "status", message: "Burning channels into the terrain…" });
          const { burnBeforeMeshing } = await import("./burn-job.mjs");
          burned = burnBeforeMeshing(d.dem, data.burn, data.dtm.zFactor);
          if (burned.error) return postMessage({ type: "generated", error: "Channel burn-in: " + burned.error });
          dem.dem = burned.dem;
        }
      }
      postMessage({ type: "status", message: "Meshing with MeshKit…" });
      const out = generateMesh(await create(), J, { ...data.inputs, dem });
      if (burned && out.report) out.report.notes = [burned.note, ...(out.report.notes || [])];
      postMessage({ type: "generated", error: out.error, report: out.report, sections: out.sections });
      return;
    }
    if (data.type === "burn-raster") {
      // Channel burn-in of a raster layer: the session's profiles burned into a copy, written as a GeoTIFF and a report.
      const { burnRasterLayer } = await import("./burn-job.mjs");
      postMessage({ type: "status", message: "Burning channels into " + data.name + "…" });
      const out = await burnRasterLayer(data);
      postMessage({ type: "burned", ...out }, out.tif ? [out.tif.buffer, out.csv.buffer] : []);
      return;
    }
    // Fetch terrain… (B5): the DEM raster in the model's EPSG system, as GeoTIFF bytes (handed over, not copied).
    if (data.type === "terrain-raster") {
      const place = await placement({ crs: data.crs });
      const r = await terrainRaster({ ...data.options, toLonLat: (x, y) => place.toLonLat(x, y) }, (message) => postMessage({ type: "status", message }), data.apiKey);
      postMessage({ type: "status", message: "Writing the GeoTIFF…" });
      const tif = writeGeoTiff(r.dem, { epsg: data.epsg });
      postMessage({ type: "terrain-raster", tif, source: r.source, width: r.dem.width, height: r.dem.height, missing: r.missing }, [tif.buffer]);
      return;
    }
    if (data.type === "build") {
      const { default: create } = await import("./vendor/mesh/meshkit.mjs");
      const terrain = await getTerrain(
        data.options,
        (message) => postMessage({ type: "status", message }),
        data.apiKey,
      );
      postMessage({
        type: "status",
        message: "Triangulating terrain with MeshKit…",
      });
      const project = buildSurface(await create(), data.options, terrain);
      postMessage({ type: "built", project });
      return;
    }
    // Live results, set before the engine loads so a change sent meanwhile is kept. A sweep draws nothing while it
    // runs: its samples feed its comparison (the deepest cell) whatever the setting.
    control.live = data.type === "scenarios" || data.live !== false;
    control.live1d = data.type === "run" ? data.live1d || [] : [];
    let create, engine, backend;
    // Threads need SharedArrayBuffer, which only a crossOriginIsolated page grants to its workers.
    // Measured 2026-11-22 (20k-cell 2D study): 1 → 4 threads 2.2× faster, 6 no better, 8 collapsed
    // unless the OpenMP team stops spinning; the 1D FV solver's fine-grained regions only lose
    // to WebAssembly's fork/join cost, so they stay serial and the 2D marcher takes the team.
    const threads =
      data.threads && typeof SharedArrayBuffer !== "undefined"
        ? Math.min(4, Math.max(1, navigator.hardwareConcurrency || 1))
        : 0;
    if (threads > 1) {
      try {
        ({ default: create } =
          await import("./vendor/threads/openswmm_engine.js"));
        engine = await create({
          preRun: [
            (m) =>
              Object.assign(m.ENV, {
                KMP_BLOCKTIME: "0",
                OPENSWMM_FV_OMP_MIN_FACES: "1000000000",
                OPENSWMM_FV_OMP_MIN_CELLS: "1000000000",
                OPENSWMM_FV_OMP_MIN_NODES: "1000000000",
              }),
          ],
        });
        backend = "CPU · WASM SIMD · " + threads + " threads";
      } catch (error) {
        postMessage({
          type: "status",
          message: "Multi-threaded solver unavailable. Loading the SIMD solver…",
        });
      }
    }
    if (!engine && data.simd) {
      try {
        ({ default: create } =
          await import("./vendor/simd/openswmm_engine.js"));
        engine = await create();
        backend = "CPU · WASM SIMD";
      } catch (error) {
        postMessage({
          type: "status",
          message: "SIMD unavailable. Loading the portable solver…",
        });
      }
    }
    if (!engine) backend = "CPU · WASM";
    if (!engine) {
      ({ default: create } =
        await import("./vendor/engine/openswmm_engine.js"));
      engine = await create();
    }
    postMessage({ type: "backend", backend });
    control.until = Number(data.until) || 0; // seconds; 0 runs to the end
    control.resume = data.resume || null; // the state a stopped run saved, to continue it
    control.forcings.push(...(data.forcings || [])); // forcings set before the run
    const team = backend.includes("threads") ? threads : 0;
    // The WebGPU 2D marcher ships in the threads build only.
    const gpu = !!data.webgpu && backend.includes("threads");
    if (data.type === "scenarios") {
      const results = await runScenarios(engine, data.scenarios, (message) => {
        if (message.type !== "frame") postMessage(message); // no playback for a sweep
      }, control, team, gpu);
      // What the comparison needs from each run: its summary, report and binary output.
      const out = (r) => Object.keys(r.files).find((p) => p.endsWith("/model.out"));
      postMessage({
        type: "scenarios-done",
        backend,
        results: results.map((r) => ({
          seconds: r.seconds,
          stopped: r.stopped,
          balance: r.balance,
          peakDepth: r.peakDepth,
          warnings: r.warnings.count,
          report: r.files[r.report],
          out: r.files[out(r)] || null,
        })),
      });
      return;
    }
    // A preview frame's arrays and the finished run's files and frames are handed to the page, not copied (the
    // run keeps none of them; a 2D run's results file and frames are tens of MB).
    const result = await simulate(engine, data.project, (message) => postMessage(message, message.type === "frame" ? ownBuffers([message.depth, message.u, message.v]) : []), control, team, gpu);
    postMessage({ type: "done", result, backend }, ownBuffers([result.files, result.frames]));
  } catch (error) {
    postMessage({ type: "error", message: error.message || String(error) });
  }
};
