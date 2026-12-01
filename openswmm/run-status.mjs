/**
 * Run status (interaction phase O1): the desktop's Simulation Status dock as a model. One row per job: a run, or each
 * scenario of Run all scenarios, kept for the session. A row follows the progress reports simulate() sends (its
 * continuity errors, average routing step, simulated dates and 2D marcher statistics) and its status: Running (or
 * Paused) until it ends as Success, Stopped (it reached Stop at), Canceled (Stop job or Kill) or Failed. `cells` gives
 * each column's text as the desktop's model formats it; the Run tab (run-status-view.mjs) shows them. Events: `change`
 * with `detail.kind` = rows | row and `detail.id`.
 */
import { clock } from "./timeline.mjs";

/** The desktop's columns, in its order. */
export const columns = [
  ["name", "Name"],
  ["status", "Status"],
  ["progress", "Progress"],
  ["start", "Sim Start"],
  ["current", "Sim Current"],
  ["end", "Sim End"],
  ["runoff", "Runoff Err (%)"],
  ["routing", "Routing Err (%)"],
  ["surface", "2D Err (%)"],
  ["duration", "Duration"],
  ["step", "Avg Timestep"],
  ["version", "Engine Version"],
  ["solver", "2D Solver"],
  ["tiers", "LTS Tiers"],
];
export const statusLabels = { running: "Running", paused: "Paused", success: "Success", stopped: "Stopped", canceled: "Canceled", failed: "Failed" };
const DASH = "—";
/** A model date (UTC wall clock) as the desktop's status dock shows it: yyyy-MM-dd HH:mm:ss, never converted. */
const date = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 19).replace("T", " ") : DASH);
const percent = (v) => (Number.isNaN(v) ? DASH : v.toFixed(3) + " %");

export class RunStatus extends EventTarget {
  /** @param {() => number} [now] wall-clock milliseconds (the Duration column) */
  constructor(now = () => Date.now()) {
    super();
    this.now = now;
    this.rows = [];
    this.count = 0;
  }
  emit(kind, id) {
    this.dispatchEvent(new CustomEvent("change", { detail: { kind, id } }));
  }
  get(id) {
    return this.rows.find((r) => r.id === id) || null;
  }
  /** Rows still running (or paused). */
  get running() {
    return this.rows.filter((r) => r.status === "running" || r.status === "paused");
  }
  /** A job starts: a new Running row. `backend` is the solver the worker loaded. Returns its id. */
  begin({ name, version = "", backend = "" }) {
    const id = ++this.count;
    this.rows.push({
      id,
      name,
      version,
      backend,
      status: "running",
      message: "",
      progress: 0,
      // A new row as the desktop's: no runoff or routing error yet (0), no 2D surface known (none).
      runoff: 0,
      routing: 0,
      surface: NaN,
      step: 0,
      start: null,
      current: null,
      end: null,
      solver2d: null,
      startedAt: this.now(),
      finishedAt: null,
      seconds: 0, // the simulated time reached (s)
    });
    this.emit("rows", id);
    return id;
  }
  /** A progress report from simulate(): continuity errors are fractions there, percent here (as the desktop's). */
  progress(id, m) {
    const r = this.get(id);
    if (!r) return;
    r.progress = m.total > 0 ? Math.min(1, Math.max(0, m.seconds / m.total)) : 0;
    r.runoff = m.runoffError * 100;
    r.routing = m.routingError * 100;
    r.surface = m.surfaceError === null || m.surfaceError === undefined ? NaN : m.surfaceError * 100;
    r.step = m.averageStep;
    r.start = m.startDate;
    r.current = m.date;
    r.end = m.endDate;
    if (m.solver2d) r.solver2d = m.solver2d;
    r.seconds = m.seconds;
    this.emit("row", id);
  }
  /** The solver the run uses (a WebGPU run names it once its surface is set up). */
  setBackend(id, backend) {
    const r = this.get(id);
    if (!r || r.backend === backend) return;
    r.backend = backend;
    this.emit("row", id);
  }
  /** Pause or resume a running row. */
  pause(id, on) {
    const r = this.get(id);
    if (!r || (r.status !== "running" && r.status !== "paused")) return;
    r.status = on ? "paused" : "running";
    this.emit("row", id);
  }
  /**
   * The job ended: "success", "stopped" (it reached Stop at), "canceled" (Stop job, or Kill) or "failed" with the
   * engine's message. A successful run shows 100 % and its end date, as the desktop snaps them; any other keeps where
   * it got to.
   */
  finish(id, outcome, message = "") {
    const r = this.get(id);
    if (!r || !statusLabels[outcome] || outcome === "running" || outcome === "paused") return;
    r.status = outcome;
    r.message = message;
    r.finishedAt = this.now();
    if (outcome === "success") {
      r.progress = 1;
      if (r.end) r.current = r.end;
    }
    this.emit("row", id);
  }
  /** Each column's text (and a tooltip where the desktop gives one) for row `r`, in `columns` order. */
  cells(r) {
    const s = r.solver2d;
    const text = {
      name: r.name,
      status: statusLabels[r.status],
      progress: (r.progress * 100).toFixed(1) + " %",
      start: date(r.start),
      current: date(r.current),
      end: date(r.end),
      runoff: percent(r.runoff),
      routing: percent(r.routing),
      surface: percent(r.surface),
      duration: Math.floor(((r.finishedAt ?? this.now()) - r.startedAt) / 1000) + " s",
      step: r.step <= 0 ? DASH : r.step >= 60 ? (r.step / 60).toFixed(2) + " min" : r.step.toFixed(2) + " s",
      version: r.version || DASH,
      solver: DASH,
      tiers: DASH,
    };
    const title = {};
    if (r.message) title.name = r.message;
    if (r.status === "stopped") title.status = "Reached Stop at (" + clock(r.seconds) + " elapsed): the outputs end there.";
    if (s) {
      // The solver the worker loaded and the momentum closure; the marcher's own label and substeps as the tooltip.
      const label = r.backend || s.backend.split("(")[0].trim();
      text.solver = typeof s.momentum === "string" ? label + " · " + s.momentum : label;
      title.solver = s.backend + "\n" + s.steps + " marcher substeps";
      const cellsPerTier = s.tierCells || [];
      const sum = cellsPerTier.reduce((a, b) => a + b, 0);
      let best = 0;
      cellsPerTier.forEach((c, k) => c > cellsPerTier[best] && (best = k));
      text.tiers = !cellsPerTier.length
        ? s.ltsTiers + " tiers"
        : sum <= 0
          ? cellsPerTier.length + " tiers"
          : cellsPerTier.length + " tiers · t" + best + " " + ((100 * cellsPerTier[best]) / sum).toFixed(0) + " %";
      if (cellsPerTier.length)
        title.tiers = "LTS tier occupancy (rebuild-sampled cells)\n" + cellsPerTier.map((c, k) => "tier " + k + ": " + (sum > 0 ? (100 * c) / sum : 0).toFixed(1) + " %").join("\n");
    }
    return columns.map(([key]) => ({ key, text: text[key], title: title[key] || "" }));
  }
}

/**
 * A run job's rows from its worker's messages, as the app follows them. A run's row begins with the job (`name`), a
 * sweep's at each scenario (`names`, by index); each begins Running and calls `onBegin`. Progress reports fill the row
 * and the final one ends it: Success, or, when it stopped early, Canceled after an acknowledged Stop job and Stopped
 * (Stop at) otherwise. Pause and Resume come back as control messages; an error fails the row; `kill()` cancels it.
 */
export function jobRows(runs, { version = "", name = null, names = [], onBegin = () => {} }) {
  let row = null,
    stopping = false,
    backend = "";
  const begin = (label) => {
    row = runs.begin({ name: label, version, backend });
    onBegin(row);
  };
  if (name !== null) begin(name);
  return {
    get row() {
      return row;
    },
    message(m) {
      if (m.type === "backend") {
        backend = m.backend;
        if (row) runs.setBackend(row, backend);
      } else if (m.type === "scenario") begin(names[m.index] ?? m.name);
      else if (m.type === "control") {
        if (m.state === "stop") stopping = true;
        if (row) runs.pause(row, m.state === "pause");
      } else if (m.type === "progress" && row) {
        runs.progress(row, m);
        if (m.final) runs.finish(row, !m.stopped ? "success" : stopping ? "canceled" : "stopped");
      } else if (m.type === "error" && row) runs.finish(row, "failed", m.message);
    },
    kill() {
      if (runs.running.some((r) => r.id === row)) runs.finish(row, "canceled", "Killed: the worker was ended, so this run kept no outputs.");
    },
  };
}
