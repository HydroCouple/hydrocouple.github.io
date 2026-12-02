import { Solver, SplitRole, ForcingMode, ForcingTarget, EngineState, OutputReader } from "./vendor/engine/index.js";
import { heatState, heatRequested } from "./heat.mjs";
import { liveSlices, surfaceFrames } from "./series.mjs";
import { surfaceOutputPath } from "./surface-results.mjs";

export function localPath(path) {
  if (
    typeof path !== "string" ||
    /[\\:\x00-\x1f]/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid project path: " + path);
  return path;
}
/** The project file a run recorded its restart states into (a path inside the project), or null. */
function recordedIn(path, files) {
  try {
    return path && files[localPath(path)] ? localPath(path) : null;
  } catch {
    return null; // an absolute or odd path stays the run's own output
  }
}
function walk(fs, dir = ".") {
  return fs
    .readdir(dir)
    .filter((n) => n !== "." && n !== "..")
    .flatMap((n) => {
      const path = dir === "." ? n : dir + "/" + n;
      return fs.isDir(fs.stat(path).mode) ? walk(fs, path) : [path];
    });
}
/**
 * Run a project to completion, until `control.check()` (awaited at every preview sample)
 * returns "stop", or until the elapsed time reaches `control.until` seconds; a stopped run still
 * ends, reports and returns its partial outputs. The model's warnings (from opening it) and the
 * engine's runtime warnings are emitted as they arrive and returned with the result (a run in a
 * checkpoint session, which refuses callbacks, emits them from its report when it ends).
 */
/**
 * The WebGPU 2D marcher (opt-in, experimental) runs the model's own momentum equation (local
 * inertial, diffusive wave or full SWE at either order), so a GPU run sets only the backend, for
 * this run. A model outside its scope stays on the CPU marcher, and the report says why. Returns
 * false when this engine build has no WebGPU.
 */
function useWebGpu(solver) {
  try {
    solver.options.ext.set("BACKEND", "WEBGPU");
    return true;
  } catch {
    return false;
  }
}
/** The sections that give a deck a 2D surface. */
const surfaceSections = /^\s*\[2D_(VERTICES|TRIANGLES|QUADS|MESH_FILE)\]/im;
/**
 * A model without a 2D surface runs in an engine checkpoint session, so a run that stops early
 * can save its state and a later run continue from it. The engine does not yet take 2D surfaces
 * into checkpoint sessions.
 */
export function resumable(project) {
  const text = new TextDecoder().decode(project.inputs[project.entry]);
  return !project.split && !surfaceSections.test(text);
}
/**
 * `control.resume`, the bytes of a state a stopped run saved, continues that run from its saved
 * time; it must come from the same model.
 *
 * `control.forcings` is a queue of live forcings, taken before the first step and at every preview
 * sample: `{ kind: "rain", target: gage, value }` replaces the gage's rainfall intensity,
 * `{ kind: "inflow", target: node, value }` adds a lateral inflow (both in the model's units, held
 * until cleared); `{ clear: true, kind, target }` restores the computed value. The engine takes a
 * rainfall change at the gage's next interval. Each applied forcing is logged in the result.
 *
 * Live results (interaction phase O2, the desktop's Live rendering): `control.live` false stops every result pull at
 * the preview samples (no 2D frame, no 1D output read) while progress keeps coming, so the engine has the time; it is
 * read at each sample, so a change sent during a run applies from the next. While live, each sample also emits the
 * periods the binary output gained for each of `control.live1d` (the map's 1D results, `{key, kind, variable}`), as
 * the desktop tails the .out. A 2D run with samples taken while off returns its playback frames from its 2D results
 * file (`result.frames`, at the file's report times), as the desktop loads the saved results when a run ends.
 */
export async function simulate(engine, project, emit = () => {}, control = {}, threads = 0, gpu = false, dir = "/project") {
  const fs = engine.FS;
  fs.mkdir(dir);
  fs.chdir(dir);
  const entry = localPath(project.entry);
  for (const [name, data] of Object.entries(project.inputs)) {
    localPath(name);
    if (name.includes("/")) fs.mkdirTree(name.slice(0, name.lastIndexOf("/")));
    fs.writeFile(name, data);
  }
  if (!fs.analyzePath(entry).exists)
    throw new Error("Missing model entry " + entry);
  // OUT/RPT names belong to this run, even if the input has same-named sidecars.
  let resultDir = "run";
  while (fs.analyzePath(resultDir).exists) resultDir += "-new";
  fs.mkdir(resultDir);
  const network = new Solver(engine);
  let session = resumable(project),
    resumeRefusal = null;
  if (control.resume && !session)
    throw new Error("A saved run state can only continue a model without a 2D surface.");
  let surface, geometry, frame, balance, webgpu = false, peakDepth = 0;
  let tailed = null; // the binary output, read while it is written for the map's 1D results (live results)
  const report = resultDir + "/model.rpt",
    output = resultDir + "/model.out";
  // The first 200 warnings are kept; the count covers them all.
  const warnings = { count: 0, list: [] };
  const warn = (message) => {
    warnings.count++;
    if (warnings.list.length < 200) warnings.list.push(message);
    emit({ type: "warning", message });
  };
  const runtimeWarning = (code, message) => warn(String(message).trim());
  // Every 2D run leaves its results on disk, as the desktop's: a model with a 2D surface that names no results file
  // ([2D_OPTIONS] OUTPUT_FILE) writes this run's to <run folder>/<model>.2d.h5 (the desktop sets the key to
  // <model>.2d.h5 and saves the deck; here the deck is left as it is). A split model may name none: its surface
  // instance takes the file once its role is set. Not for a run that records or continues engine checkpoints.
  let surfaceOutput = null; // that file, as a project path
  const defaultSurfaceOutput = (solver) => {
    if (!surfaceSections.test(new TextDecoder().decode(project.inputs[project.entry])) || solver.options.ext.get("OUTPUT_FILE")) return;
    const path = resultDir + "/" + entry.slice(entry.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "") + ".2d.h5";
    try {
      solver.surface2d.setResultsFile(dir + "/" + path);
      surfaceOutput = path;
      emit({ type: "status", message: "2D results file defaulted to " + path + " — set [2D_OPTIONS] OUTPUT_FILE to change it." });
    } catch (e) {
      warn("This run writes no 2D results file: " + (e.message || String(e)));
    }
  };
  try {
    // A checkpoint session refuses external callbacks; its warnings are read from the report.
    if (!session) network.setWarningCallback(runtimeWarning);
    network.open(entry, report, output);
    const recordFile = network.restart.recordFile; // [RESTART] RECORD_FILE: kept in the project after the run (E3d-7)
    // A restart that records or continues from the engine checkpoint refuses external callbacks, as a
    // checkpoint session does: its warnings are read from the report.
    const checkpointed = !project.split && (network.restart.recordContinuation || (network.restart.sourceFile !== "" && network.restart.mode === "CONTINUE"));
    if (checkpointed) network.setWarningCallback(null);
    // The engine checkpoint is the restart's then: no stop-and-resume session alongside it.
    if (checkpointed && session && !control.resume) {
      session = false;
      resumeRefusal = "it records or continues a saved state with the engine checkpoint ([RESTART])";
    }
    if (!project.split && !checkpointed) defaultSurfaceOutput(network);
    // [OPTIONS] THREADS: the deck's own count stays unless the page offers a thread team.
    if (threads > 1) network.options.set("THREADS", String(threads));
    if (project.split) {
      surface = new Solver(engine);
      surface.setWarningCallback(runtimeWarning);
      surface.open(entry, resultDir + "/surface.rpt", "");
      if (threads > 1) surface.options.set("THREADS", String(threads));
      webgpu = gpu && useWebGpu(surface);
      network.split.validateInput();
      network.split.configure(SplitRole.NETWORK);
      surface.split.configure(SplitRole.SURFACE);
      defaultSurfaceOutput(surface);
      surface.initialize();
      frame = surface.split.geometry();
      network.initialize();
      network.split.applyGeometry(frame);
      network.split.setCallback((phase, request) =>
        surface.split.evaluate(phase, request),
      );
      surface.start(false);
    } else if (session) {
      try {
        network.checkpoints.startSession(1); // initializes and starts, with binary output
      } catch (error) {
        // The engine qualifies each model for checkpoint sessions (pollutants, reactions, climate
        // sources, ...). A refusal before initialization leaves the model OPENED; one after it (a
        // climate file, evaporation from a time series) closes the engine, which opens again.
        // Either way the model runs without save/resume.
        if (control.resume) throw error;
        if (network.state === EngineState.CLOSED) {
          network.open(entry, report, output);
          if (threads > 1) network.options.set("THREADS", String(threads));
        } else if (network.state !== EngineState.OPENED) throw error;
        session = false;
        resumeRefusal = error.message || String(error);
        if (!checkpointed) network.setWarningCallback(runtimeWarning);
        webgpu = gpu && useWebGpu(network);
        network.initialize();
      }
      if (control.resume) {
        fs.mkdirTree("/resume");
        fs.writeFile("/resume/state.ckpt", control.resume);
        network.checkpoints.restore("/resume/state.ckpt");
      }
    } else {
      webgpu = gpu && useWebGpu(network);
      network.initialize();
    }
    if (!session) for (const message of network.openWarnings) warn(message.trim());
    const field = (surface || network).surface2d;
    const active = field.isActive;
    if (gpu && !webgpu)
      emit({ type: "status", message: "This engine build has no WebGPU 2D solver; running on the CPU." });
    else if (webgpu && active) {
      const solver2d = field.runStats.backend;
      emit(
        solver2d === "webgpu"
          ? { type: "backend", backend: "GPU · WebGPU 2D" + (threads > 1 ? " · " + threads + " CPU threads" : "") }
          : { type: "status", message: "WebGPU did not take this model (" + solver2d + "); the report says why." },
      );
    }
    const total = (network.endDatetime - network.startDatetime) / 1000;
    const forced = [];
    const applyForcings = (seconds) => {
      for (const f of (control.forcings || []).splice(0)) {
        const rain = f.kind === "rain";
        // The surface instance of a split run owns the 2D rain; the network its own runoff.
        const solvers = rain && surface ? [network, surface] : [network];
        for (const s of solvers) {
          const index = rain ? s.gages.getIndex(f.target) : s.nodes.getIndex(f.target);
          if (index < 0) throw new Error((rain ? "No rain gage " : "No node ") + f.target);
          const target = rain ? ForcingTarget.GAGE : ForcingTarget.NODE;
          s.forcing.clear(target, index); // a new value replaces the held one
          if (f.clear) continue;
          if (rain) s.forcing.gageRainfall(index, Number(f.value), ForcingMode.REPLACE, true);
          else s.forcing.nodeLatInflow(index, Number(f.value), ForcingMode.ADD, true);
        }
        const entry = { seconds, kind: f.kind, target: f.target, value: f.clear ? null : Number(f.value) };
        forced.push(entry);
        emit({ type: "forced", ...entry });
      }
    };
    const cells = active ? field.nCells : 0;
    // Bound preview storage; native output retains its configured reporting interval.
    const count = Math.max(
      2,
      Math.min(180, Math.floor(2000000 / Math.max(1, cells))),
    );
    let next = 0,
      last = -1;
    if (active) {
      const { x, y } = field.getVertexCoords();
      geometry = {
        x,
        y,
        cells: Array.from({ length: cells }, (_, i) =>
          field.getCellVertices(i),
        ),
      };
    }
    emit({ type: "geometry", geometry });
    if (!session) network.start(true);
    const start = control.resume ? network.elapsed : 0;
    let stopped = false,
      elapsed = start,
      steps = 0;
    // The run's status, as the desktop's Simulation Status row polls it: the runoff continuity error and the flow
    // routing one as the report prints it (fractions, as the engine gives them), the 2D surface's when it is active,
    // the average routing step (s) and the simulated dates (the engine's start and end, UTC wall clock). The 2D
    // marcher's statistics (its backend, closure, substeps and LTS tiers) are read before the run ends, which frees them.
    const startDate = network.simStartTime,
      endDate = network.simEndTime;
    const solverStats = () => {
      if (!active) return null;
      const s = field.runStats;
      return { backend: s.backend, momentum: s.momentum, ltsTiers: s.ltsTiers, steps: s.steps, tierCells: s.tierCells };
    };
    const runStatus = (seconds, solver2d = solverStats()) => {
      const balance = network.massBalance;
      return {
        runoffError: balance.runoffContinuityError,
        routingError: balance.routingReportContinuityError,
        surfaceError: active ? field.continuityError : null,
        averageStep: steps ? (elapsed - start) / steps : 0,
        startDate,
        date: new Date(startDate.getTime() + seconds * 1000),
        endDate,
        solver2d,
      };
    };
    let gap = false; // a 2D sample taken with live results off: the playback frames come from the 2D results file
    const sent = new Map(); // a 1D result's key → the periods emitted
    /** The periods the binary output gained for each of the map's 1D results (the desktop's .out tailing). */
    function tail() {
      try {
        tailed ??= new OutputReader(engine, output, { live: true });
        tailed.refresh();
      } catch {
        return; // nothing written yet: the next sample tries again
      }
      const r = liveSlices(tailed, control.live1d.map((q) => ({ ...q, from: sent.get(q.key) ?? 0 })));
      for (const s of r.slices) sent.set(s.key, r.seconds.length);
      if (r.slices.length) emit({ type: "slices", ...r });
    }
    function sample(seconds) {
      // Live results off: no result is read, so the engine has the time; progress still reports.
      if (control.live === false) gap ||= active;
      else {
        if (active) {
          const [u, v] = field.getVelocities();
          const depth = Float32Array.from(field.getDepths());
          for (const d of depth) if (d > peakDepth) peakDepth = d;
          emit({
            type: "frame",
            seconds,
            depth,
            u: Float32Array.from(u),
            v: Float32Array.from(v),
          });
        }
        if (control.live1d?.length) tail();
      }
      emit({ type: "progress", seconds, total, ...runStatus(seconds) });
      last = seconds;
    }
    sample(start);
    applyForcings(start);
    const interval = Math.max(0.001, total / (count - 1));
    next = start + interval;
    const until = control.until > 0 && control.until < total ? control.until : 0;
    for (;;) {
      const t = network.step();
      if (!t) break;
      elapsed = t;
      steps++;
      if (until && t >= until) {
        // Run until: the first routing step at or past the requested time.
        sample(t);
        stopped = true;
        break;
      }
      if (t >= next) {
        sample(t);
        next = t + interval;
        if (control.check && (await control.check()) === "stop") {
          stopped = true;
          break;
        }
        applyForcings(t);
      }
    }
    if (!stopped && last < total - 1e-6) sample(total);
    tailed?.close();
    tailed = null;
    // A stopped session keeps its state at this step boundary for a later run to continue.
    let saved = null;
    if (stopped && session) {
      network.checkpoints.save(resultDir + "/state.ckpt");
      saved = { path: resultDir + "/state.ckpt", seconds: elapsed };
    }
    if (active) balance = field.getMassBalance();
    const solved = solverStats();
    network.end();
    // The finished values, read once the engine has ended the run, as the desktop reads them.
    const seconds = stopped ? elapsed : total;
    emit({ type: "progress", seconds, total, ...runStatus(seconds, solved), final: true, stopped });
    network.report();
    // The report's summary tables, saved beside the output as the desktop saves them (V5f).
    try {
      fs.writeFile(output + ".summary.json", summaryTablesJson(network));
    } catch (e) {
      warn("The report's summary tables were not saved: " + (e.message || String(e)));
    }
    // H5a: the heat process overview (the desktop's Heat Configuration overview) when the model uses heat:
    // the domains' activation and the cumulative energy each process received, saved beside the output.
    try {
      const heat = heatState(network, surface, true);
      if (heatRequested(heat)) fs.writeFile(output + ".heat.json", JSON.stringify(heat));
    } catch (e) {
      warn("The heat process overview was not saved: " + (e.message || String(e)));
    }
    if (session || checkpointed)
      for (const line of fs.readFile(report, { encoding: "utf8" }).split("\n"))
        if (/^\s*WARNING\b/.test(line)) warn(line.trim());
    network.close();
    frame?.close();
    frame = null;
    surface?.destroy();
    surface = null;
    const files = Object.create(null);
    for (const path of walk(fs)) {
      const bytes = fs.readFile(path);
      const input = project.inputs[path];
      if (
        !input ||
        bytes.length !== input.length ||
        !bytes.every((b, i) => b === input[i])
      )
        files[path] = bytes;
    }
    surfaceOutput ??= active ? surfaceOutputPath(new TextDecoder().decode(project.inputs[project.entry]), project.entry, files) : null;
    // Samples taken with live results off: the playback is the 2D results file's report times, as the desktop
    // loads the saved results when a run ends.
    let frames;
    if (gap)
      try {
        if (!surfaceOutput) throw new Error("this run wrote no 2D results file");
        frames = surfaceFrames(engine, dir + "/" + surfaceOutput, startDate);
      } catch (e) {
        warn("The 2D frames of the time Live results was off are missing: " + (e.message || String(e)) + ".");
      }
    return {
      files,
      frames, // the playback frames from the 2D results file (live results were off at a sample), or undefined
      surfaceOutput, // the 2D results file (a project path), or null
      balance,
      report,
      seconds: stopped ? elapsed : total,
      cells,
      stopped,
      warnings,
      resumable: session,
      resumeRefusal, // the engine's reason when a model without a 2D surface still cannot resume
      recorded: recordedIn(recordFile, files), // the restart states this run recorded
      saved,
      forced,
      peakDepth: active ? peakDepth : null, // the deepest cell over the preview samples, m
    };
  } catch (error) {
    let details = "";
    if (fs.analyzePath(report).exists)
      details = fs.readFile(report, { encoding: "utf8" }).slice(-3500);
    throw new Error(
      [error.message || String(error), details].filter(Boolean).join("\n"),
    );
  } finally {
    tailed?.close();
    frame?.close();
    surface?.destroy();
    network.destroy();
  }
}
/**
 * The report's summary tables of an ended run (Node Depth, Outfall Loading, Flow Classification, …) as
 * the desktop saves them beside the output (`<output>.summary.json`, format "openswmm-summary-tables",
 * version 1): tables in report order, each row's object kind, index, name ("System" for a total row)
 * and label (node or link type, LID control), values in the model's units, null where the report
 * prints none.
 */
export function summaryTablesJson(network) {
  const names = [network.nodes.ids, network.links.ids, network.subcatchments.ids];
  const tables = network.statistics.summaryTables().map((t) => ({
    id: t.table,
    title: t.title,
    columns: t.columns,
    rows: t.rows.map((r, i) => ({
      type: r.objectType,
      index: r.objectIndex,
      name: r.objectType >= 0 && r.objectType <= 2 ? (names[r.objectType][r.objectIndex] ?? "") : "System",
      label: r.label,
      values: Array.from(t.values.subarray(i * t.columns.length, (i + 1) * t.columns.length), (v) => (Number.isFinite(v) ? v : null)),
    })),
  }));
  return JSON.stringify({ format: "openswmm-summary-tables", version: 1, tables });
}
function removeTree(fs, path) {
  for (const name of fs.readdir(path)) {
    if (name === "." || name === "..") continue;
    const child = path + "/" + name;
    if (fs.isDir(fs.stat(child).mode)) removeTree(fs, child);
    else fs.unlink(child);
  }
  fs.rmdir(path);
}
/**
 * Run each scenario (`{ name, project }`) in turn in one engine module, each in its own folder,
 * removed once its result is taken. `control.check` is shared: a stop ends the scenario that is
 * running and skips the rest. Emitted messages carry the scenario's index.
 */
export async function runScenarios(engine, scenarios, emit = () => {}, control = {}, threads = 0, gpu = false) {
  const results = [],
    initial = [...(control.forcings || [])];
  for (const [index, scenario] of scenarios.entries()) {
    if (control.stop) break;
    emit({ type: "scenario", index, name: scenario.name, count: scenarios.length });
    const dir = "/scenario-" + index;
    try {
      // Each scenario runs with the sweep's run settings (Stop at, pause, stop) and starts from the forcings set before
      // the sweep; live forcings sent while it runs reach it, not the next one.
      control.forcings = [...initial];
      results.push(await simulate(engine, scenario.project, (m) => emit({ ...m, scenario: index }), control, threads, gpu, dir));
    } finally {
      engine.FS.chdir("/");
      if (engine.FS.analyzePath(dir).exists) removeTree(engine.FS, dir);
    }
    // Reaching Stop at ends that scenario only; the Stop button ends the sweep.
    if (control.stop) break;
  }
  return results;
}

/**
 * The buffers a message can hand over instead of copying (postMessage's transfer list): each typed array under
 * `values` (arrays and plain objects are walked) whose ArrayBuffer it spans whole, each buffer once. A view into a
 * larger buffer (the engine's memory) or into a SharedArrayBuffer is left out, so it is copied as before.
 */
export function ownBuffers(values) {
  const out = new Set();
  const visit = (v) => {
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer && v.byteOffset === 0 && v.byteLength === v.buffer.byteLength) out.add(v.buffer);
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(values);
  return [...out];
}
