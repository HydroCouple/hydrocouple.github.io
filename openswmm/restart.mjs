/**
 * [RESTART] on the Files card (interaction phase E3d-7), as the desktop's "Restart from a saved state"
 * group (filespage.cpp): the saved state a run starts from (a project file — GeoPackage or HDF5 —
 * one of its runs, a record or the latest, as initial conditions or continuing the original run) and
 * where the run records its own states (a file and its format, at the end, every so many minutes, at
 * dates; with the engine checkpoint so a later run can continue). The engine checks most of this only
 * when a run starts; the file's runs and records are read here (swmm_restart_inspect_json) so a choice
 * that cannot work says why now. Dates are SWMM's UTC wall clock.
 */
import { inspectRestartFile } from "./vendor/engine/HotStart.js";

const formats = [
  ["", "(none)"],
  ["GEOPACKAGE", "GeoPackage"],
  ["HDF5", "HDF5"],
];
const modes = [
  ["INITIAL_CONDITIONS", "Use as initial conditions"],
  ["CONTINUE", "Continue the original run"],
];
const restartFile = (name) => /\.(gpkg|h5|hdf5)$/i.test(name);
const pad = (n) => String(n).padStart(2, "0");
/** A UTC wall-clock date as SWMM writes it: MM/DD/YYYY HH:MM:SS. */
const swmmDate = (d) => pad(d.getUTCMonth() + 1) + "/" + pad(d.getUTCDate()) + "/" + d.getUTCFullYear() + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds());
const fromOadate = (days) => new Date(Math.round((days - 25569) * 86400000));
/** "MM/DD/YYYY [HH:MM[:SS]]" as a UTC wall-clock Date, or null. */
function parseDate(text) {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*$/.exec(text);
  if (!m) return null;
  const [, mo, d, y, h = 0, mi = 0, s = 0] = m.map((v) => (v === undefined ? undefined : Number(v)));
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return date.getUTCMonth() === mo - 1 && date.getUTCDate() === d && h < 24 ? date : null;
}

/** The runs and records of a project restart file, or `{error}` (the engine's reason). */
function inspect(session, name) {
  try {
    return inspectRestartFile(session.engine, name);
  } catch (e) {
    return { error: e.message || String(e), runs: [] };
  }
}

/** The Files card's restart groups. */
export function restartGroups(session) {
  const r = session.solver.restart,
    files = (session.inputNames || []).filter(restartFile),
    source = r.sourceFile;
  const sources = [...files, ...(source && !files.includes(source) ? [source] : [])];
  const info = source && files.includes(source) ? inspect(session, source) : null;
  const run = info?.runs?.find((x) => x.run_id === r.sourceRun) ?? (info?.runs?.length === 1 ? info.runs[0] : null);
  const on = { name: "source", in: sources };
  let note = "A run starts from a state saved in one of the project's files (open it with the INP, or record one with a run below).";
  if (source && !files.includes(source)) note = source + " is not one of the project's files: open it with the INP, or record it with a run.";
  else if (info?.error) note = source + " is not a restart file this engine reads: " + info.error;
  else if (info)
    note =
      source +
      ": " +
      info.backend +
      ", " +
      info.runs.length +
      (info.runs.length === 1 ? " run" : " runs") +
      (run ? ", " + run.records.length + " saved state" + (run.records.length === 1 ? "" : "s") + (run.records.length ? " (the latest at " + swmmDate(fromOadate(run.records.at(-1).model_datetime)) + ")" : "") : "") +
      ". Continuing the original run needs a state recorded with its checkpoint.";
  const restart = {
    key: "restart",
    title: "Restart from a saved state",
    refresh: true, // the runs and records follow the file
    fields: [
      { name: "source", label: "Start from file", type: "choice", value: source, choices: [["", "— none —"], ...sources.map((f) => [f, files.includes(f) ? f : f + " (not in the project)"])] },
      { name: "run", label: "Run", type: "choice", value: r.sourceRun, choices: [["", "Its only run"], ...(info?.runs || []).map((x) => [x.run_id, x.run_id + " · " + x.created_at.replace("T", " ").replace("Z", " UTC")])], when: on },
      {
        name: "record",
        label: "Saved state",
        type: "choice",
        value: r.sourceRecord || "LATEST",
        choices: [["LATEST", "The latest"], ...(run?.records || []).map((x) => [x.record_id, x.record_id + " · " + swmmDate(fromOadate(x.model_datetime)) + (x.continuation ? " · can continue" : "")])],
        when: on,
      },
      { name: "mode", label: "Mode", type: "choice", value: r.mode || "INITIAL_CONDITIONS", choices: modes, when: on },
    ],
    note,
  };
  const at = r.recordAt;
  const record = {
    key: "restartRecord",
    title: "Record restart states",
    fields: [
      { name: "file", label: "Record into file", type: "text", value: r.recordFile },
      { name: "format", label: "Record format", type: "choice", value: r.recordFormat, choices: formats },
      { name: "atEnd", label: "At the end of the run", type: "check", value: at.includes("END") ? "YES" : "NO" },
      { name: "every", label: "Every", unit: "min", type: "number", value: r.recordEvery ? r.recordEvery / 60 : "" },
      { name: "dates", label: "At dates (one a line, MM/DD/YYYY HH:MM:SS)", type: "textarea", value: at.filter((x) => x !== "END").map(swmmDate).join("\n") },
      { name: "continuation", label: "With the engine checkpoint (a later run can continue)", type: "check", value: r.recordContinuation ? "YES" : "NO" },
    ],
    note: "The format is never guessed from the name. A date records the state at the end of the first time step that reaches it. The recorded file comes back with the run and is kept in the project, so a later run can start from it.",
  };
  return [restart, record];
}

/** Write a restart group (checked first). */
export function applyRestart(session, key, values) {
  const r = session.solver.restart;
  const need = (cond, message) => {
    if (!cond) throw new Error(message);
  };
  if (key === "restart") {
    const source = String(values.source ?? "").trim();
    if (!source) {
      r.sourceFile = "";
      r.sourceRun = "";
      r.sourceRecord = "";
      r.mode = "INITIAL_CONDITIONS";
      return;
    }
    need((session.inputNames || []).includes(source), source + " is not one of the project's files.");
    const info = inspect(session, source);
    need(!info.error, source + " is not a restart file this engine reads: " + info.error);
    need(info.runs.length > 0, source + " holds no saved run.");
    const run = values.run ? info.runs.find((x) => x.run_id === values.run) : info.runs.length === 1 ? info.runs[0] : null;
    need(run, values.run ? source + " has no run " + values.run + "." : source + " holds " + info.runs.length + " runs: choose one.");
    const id = values.record || "LATEST",
      rec = id === "LATEST" ? run.records.at(-1) : run.records.find((x) => x.record_id === id);
    need(rec, id === "LATEST" ? "That run saved no state." : "That run has no saved state " + id + ".");
    const mode = values.mode || "INITIAL_CONDITIONS";
    need(modes.some(([m]) => m === mode), "Choose initial conditions or continuing the original run.");
    need(mode !== "CONTINUE" || rec.continuation, "That saved state was recorded without the engine checkpoint, so a run cannot continue from it; use it as initial conditions, or record again with the checkpoint.");
    r.sourceFile = source;
    r.sourceRun = values.run || "";
    r.sourceRecord = id;
    r.mode = mode;
  } else if (key === "restartRecord") {
    const file = String(values.file ?? "").trim(),
      format = values.format ?? "",
      atEnd = values.atEnd === "YES",
      every = values.every === "" || values.every === null || values.every === undefined ? 0 : Number(values.every),
      lines = String(values.dates ?? "")
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean),
      dates = lines.map(parseDate);
    need(Number.isFinite(every) && every >= 0, "The interval is 0 or more minutes.");
    const bad = lines.find((_, i) => !dates[i]);
    need(!bad, "Not a date: " + bad + " (MM/DD/YYYY HH:MM:SS).");
    need(formats.some(([f]) => f === format), "Choose GeoPackage, HDF5 or none.");
    const when = atEnd || every > 0 || dates.length > 0;
    if (!file) {
      need(!format && !when && values.continuation !== "YES", "Name the file to record into.");
    } else {
      need(!/["\r\n]/.test(file) && !file.startsWith("/"), "A file name is relative to the project, without quotes.");
      need(format, "Choose the format to record in (never guessed from the name).");
      need(when, "Choose when to record: at the end, every so many minutes or at dates.");
    }
    r.recordFile = file;
    r.recordFormat = file ? format : "";
    r.recordAt = file ? [...(atEnd ? ["END"] : []), ...dates] : [];
    r.recordEvery = file ? Math.round(every * 60) : 0;
    r.recordContinuation = !!file && values.continuation === "YES";
  } else throw new Error("No restart group " + key + ".");
}
