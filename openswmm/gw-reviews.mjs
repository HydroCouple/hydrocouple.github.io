/**
 * Assign spatial values › the two whole-mesh reviews (interaction phase R3e), as the desktop's
 * groundwaterassigndialog.cpp ET_POLICY and INFILTRATION_OWNERSHIP targets with groundwaterassignment.cpp:
 * "Review ET and seepage defaults" — GW_ET, LINK_SEEPAGE and WILTING_SUCTION of [2D_AQUIFER_OPTIONS] as authored
 * and as they resolve, the atmospheric-demand forcing, written together (swmm_gw2d_process_options_set);
 * "Review / migrate infiltration ownership" — each cell's infiltration owner (process off, surface bank or the
 * aquifer), what it inherits and what the review does: explicit surface overrides on aquifer-owned cells
 * removed only when chosen, the obsolete AQUIFER_2D destination migrated to LOST (rows and INFIL_DESTINATION).
 * Refusals and texts are the desktop's words.
 */
import { gText, groundwaterLock } from "./spatial-assign.mjs";
import { EvapType, SurfaceInfilDest } from "./vendor/engine/index.js";

/** The desktop's review targets (groundwaterassigndialog.cpp:596-597) and their explanations (DLG:1193-1200). */
export const reviewTargets = [
  { key: "INFILTRATION_OWNERSHIP", label: "Review / migrate infiltration ownership", units: "Whole-mesh ownership review. Capacities are computed by the aquifer; no second infiltration rate is assigned. Explicit conflicts block Apply until their removal is reviewed." },
  { key: "ET_POLICY", label: "Review ET and seepage defaults", units: "One mesh-area atmospheric demand. Surface evaporation uses it first; soil ET uses the remainder with one stress factor. Capillary rise is internal transfer. Automatic resolves to Both and Two way for an active mesh aquifer. Subcatchment and LID area partitioning requires their own reviewed configuration." },
];
const PREVIEW_ROWS = 500;
const ET = ["AUTO", "NONE", "BOUNDARY_ET", "CAPILLARY_RISE", "BOTH"],
  LINK = ["DEFAULT", "ONE_WAY", "NONE", "TWO_WAY"],
  KEYS = ["GW_ET", "LINK_SEEPAGE", "WILTING_SUCTION", "OPTIONS_AUTHORED", "CONFIGURED", "MODE"];

/** Where the mesh's atmospheric demand comes from (groundwaterassignment.cpp groundwaterEtForcingStatus). */
export function etForcingStatus(session) {
  const mode = String(session.solver.options.ext.get("EVAPORATION") ?? "");
  if (mode === "NO") return "Mesh evaporation is Off: atmospheric demand is zero, including prescribed rates.";
  if (mode !== "CLIMATE") return "Mesh evaporation is Forced only: prescribe mesh evaporation rates to generate atmospheric demand.";
  let type;
  try {
    type = session.solver.climate.evapType;
  } catch {
    return "Climate evaporation configuration is unavailable.";
  }
  if (type === EvapType.CONSTANT || type === EvapType.MONTHLY) {
    let rates;
    try {
      rates = session.solver.climate.evapMonthly;
    } catch {
      return "Climate evaporation rates are unavailable.";
    }
    const maximum = Math.max(...rates);
    return maximum > 0 ? "Project climate evaporation is configured (maximum authored rate " + gText(maximum, 12) + " in project evaporation units)." : "Base climate evaporation has no positive values. Monthly adjustments and prescribed mesh rates may still create demand; check the simulation period.";
  }
  if (type === EvapType.TIMESERIES) {
    const series = session.solver.climate.evapTimeseries;
    return series ? "Climate evaporation uses time series " + series + "; verify its coverage and rates." : "No climate evaporation time series is assigned.";
  }
  return type === EvapType.TEMPERATURE ? "Climate evaporation derives from temperature; verify temperature forcing coverage." : "Climate evaporation uses a climate file; verify file coverage and rates.";
}

/** The authored process options, the project's flow units and the groundwater switch (the desktop's aquifer snapshot, the parts this review reads). */
function processSnapshot(session) {
  const g = session.solver.surface2d.groundwater,
    options = {};
  for (const k of KEYS) options[k] = String(g.options.get(k) ?? "");
  options.PROJECT_FLOW_UNITS = String(session.solver.options.get("FLOW_UNITS") ?? "");
  return { options, groundwater: String(session.solver.options.ext.get("GROUNDWATER") ?? "") };
}
/** "ET %1 (%2); seepage %3 (%4); wilting %5": authored and effective (previewAquiferProcesses describe). */
function describe(o, groundwater) {
  const enabled = groundwater !== "NO" && o.CONFIGURED === "YES",
    mesh = o.MODE !== "PER_SUBCATCH",
    et = o.GW_ET,
    link = o.LINK_SEEPAGE,
    wilting = o.WILTING_SUCTION;
  return "ET " + et + " (" + (enabled ? (et === "AUTO" ? (mesh ? "BOTH" : "NONE") : et) : "inactive") + "); seepage " + link + " (" + (enabled ? (link === "DEFAULT" ? (mesh ? "TWO_WAY" : "ONE_WAY") : link) : "inactive") + "); wilting " + (wilting === "AUTO" ? "Automatic: 150 m" : wilting + (["CFS", "GPM", "MGD"].includes(o.PROJECT_FLOW_UNITS) ? " ft" : " m"));
}

/** What the ET review's controls open on: the authored choices, the wilting value shown (150 m, or 150/0.3048 ft, when automatic), the aquifer mode, the length unit. */
export function processChoices(session) {
  const { options: o } = processSnapshot(session),
    auto = o.WILTING_SUCTION === "AUTO";
  const si = session.unitSystem === "SI";
  return { et: o.GW_ET, link: o.LINK_SEEPAGE, auto, wilting: auto ? (si ? 150 : 150 / 0.3048) : Number(o.WILTING_SUCTION), mode: o.MODE, unit: si ? "m" : "ft" };
}

/**
 * The ET and seepage review (previewAquiferProcesses): `o` = {et, link, wilting ("AUTO" or a number)}. Returns
 * {kind: "process", cells, rows (the first 500: cell, before, after: authored / effective), status, changed,
 * before, after (the options)} or {error}.
 */
export function processPlan(session, o) {
  const lock = groundwaterLock(session);
  if (lock) return { error: lock };
  const { options: before, groundwater } = processSnapshot(session),
    forcing = etForcingStatus(session);
  if (!ET.includes(o.et) || !LINK.includes(o.link)) return { error: "Invalid groundwater process choice." };
  const wilting = o.wilting === "AUTO" ? "AUTO" : gText(Number(o.wilting), 17); // QString::number(v, 'g', 17)
  const v = Number(wilting);
  if (wilting !== "AUTO" && !(Number.isFinite(v) && v > 0)) return { error: "Wilting suction must be Automatic or a positive finite project length." };
  const after = { ...before, GW_ET: o.et, LINK_SEEPAGE: o.link, WILTING_SUCTION: wilting };
  if (wilting !== "AUTO" && before.WILTING_SUCTION !== "AUTO" && Math.abs(v - Number(before.WILTING_SUCTION)) <= 5e-10) after.WILTING_SUCTION = before.WILTING_SUCTION; // keep the authored text
  const changed = KEYS.some((k) => after[k] !== before[k]);
  if (changed) [after.OPTIONS_AUTHORED, after.CONFIGURED] = ["YES", "YES"];
  const n = session.cells.mannings.length,
    from = describe(before, groundwater),
    to = describe(after, groundwater);
  return {
    kind: "process",
    cells: n,
    rows: Array.from({ length: Math.min(PREVIEW_ROWS, n) }, (_, c) => ({ cell: c + 1, before: from, after: to })),
    status: "Reviewed global settings for " + n + " cells, including implicit whole-mesh coverage. Wilting values use " + (session.unitSystem === "SI" ? "m" : "ft") + ". Apply changes one shared configuration; Undo restores authored choices. " + forcing,
    changed,
    before,
    after,
  };
}
/** Write the reviewed choices together (applyAquiferProcesses); returns `{before}` for undo. */
export function assignProcess(session, o) {
  const plan = processPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.changed) throw new Error("Nothing changes: the reviewed settings are already authored.");
  writeProcess(session, plan.after);
  return { before: plan.before };
}
/** Put the authored choices back (the `before` of assignProcess). */
export function restoreProcess(session, before) {
  writeProcess(session, before);
}
function writeProcess(session, o) {
  try {
    session.solver.surface2d.groundwater.options.setProcessOptions({ et: o.GW_ET, link: o.LINK_SEEPAGE, wilting: o.WILTING_SUCTION, authored: o.OPTIONS_AUTHORED === "YES" });
  } catch {
    throw new Error("The engine refused the process edit; no values changed.");
  }
}

const METHODS = ["HORTON", "MOD_HORTON", "GREEN_AMPT", "MOD_GREEN_AMPT", "CURVE_NUM", "CONSTANT"],
  COUNTS = [5, 5, 3, 3, 3, 1];
/** The authored infiltration rows and INFIL_DESTINATION (ownershipSnapshot). */
function ownershipSnapshot(session) {
  const inf = session.solver.surface2d.infiltration;
  let rows, destination;
  try {
    rows = inf.authoredRows();
  } catch {
    return { error: "Cannot read authored infiltration rows." };
  }
  try {
    destination = String(session.solver.options.ext.get("INFIL_DESTINATION") ?? "");
  } catch {
    return { error: "Cannot read infiltration destination." };
  }
  return { rows, destination };
}
const sameRow = (x, y) => x.cell === y.cell && x.tag === y.tag && x.destExplicit === y.destExplicit && x.row.method === y.row.method && x.row.dest === y.row.dest && [0, 1, 2, 3, 4].every((k) => (x.row.params[k] ?? 0) === (y.row.params[k] ?? 0));
const sameOwnership = (a, b) => a.destination === b.destination && a.rows.length === b.rows.length && a.rows.every((x, i) => sameRow(x, b.rows[i]));

/**
 * The ownership review (previewInfiltrationOwnership): every cell's owner, inherited source and reviewed action;
 * the next rows (aquifer-owned cells' explicit overrides dropped when `removeExplicit`, AQUIFER_2D → LOST) and
 * destination. Returns {kind: "ownership", cells, rows (the first 500: cell, owner, source, reason, conflict),
 * status, blocked, changed, before, after} or {error}; an unreviewed conflict is shown with its refusal as the status
 * and `blocked` set (the desktop fills the table and turns Apply off).
 */
export function ownershipPlan(session, { removeExplicit = false } = {}) {
  const lock = groundwaterLock(session);
  if (lock) return { error: lock };
  const before = ownershipSnapshot(session);
  if (before.error) return before;
  const tags = session.cells.tag.map((t) => String(t ?? "")),
    count = tags.length;
  let owners, sources, conflicts;
  try {
    [owners, sources, conflicts] = session.solver.surface2d.infiltration.ownershipBulk();
  } catch {
    return { error: "Ownership is unavailable for this mesh." };
  }
  if (owners.length !== count) return { error: "Mesh and model cell counts differ." };
  const cells = [];
  for (let c = 0; c < count; c++) {
    const owner = owners[c],
      source = sources[c],
      conflict = conflicts[c];
    let reason = owner === 2 ? "Capacity is computed by the aquifer." : owner === 0 ? "No water transfer." : "Ordinary method applies.";
    if (conflict === 1) reason = removeExplicit ? "Remove conflicting surface cell override; aquifer computes capacity." : "Explicit surface cell override conflicts; select removal before Apply.";
    if (conflict === 2) reason = "Migrate obsolete AQUIFER_2D destination to LOST; coverage determines the infiltration owner.";
    cells.push({ cell: c, owner, conflict, source: owner === 2 ? (source < 0 ? "Implicit whole-mesh aquifer default" : "Aquifer row " + (source + 1)) : owner === 0 ? "Infiltration process OFF" : "Surface infiltration bank", reason });
  }
  let error = null;
  const rows = [],
    summaries = [];
  for (const original of before.rows) {
    const row = { ...original, row: { ...original.row, params: [...original.row.params] } };
    if (row.cell >= 0 && row.row.method !== null && cells[row.cell]?.owner === 2) {
      if (!removeExplicit) error = "Explicit surface overrides conflict with aquifer ownership. Review and select their removal before Apply.";
      else {
        const parameters = row.row.params.slice(0, COUNTS[row.row.method]).map((p) => gText(p, 17));
        cells[row.cell].reason = "Remove " + METHODS[row.row.method] + " surface override (parameters " + parameters.join(", ") + ", in project units); aquifer computes capacity.";
        continue;
      }
    }
    if (row.row.dest === SurfaceInfilDest.AQUIFER_2D) row.row.dest = SurfaceInfilDest.LOST;
    rows.push(row);
    if (row.cell < 0) {
      let applied = 0,
        skipped = 0;
      for (let c = 0; c < count; c++) if (row.tag === "*" || tags[c] === row.tag) cells[c].owner === 2 ? skipped++ : applied++;
      summaries.push("Default " + row.tag + ": " + applied + " applied, " + skipped + " skipped (aquifer-owned)");
    }
  }
  const after = { rows, destination: before.destination === "AQUIFER_2D" ? "LOST" : before.destination };
  const owner = (o) => (o === 2 ? "Aquifer" : o === 0 ? "Process disabled" : "Surface bank");
  return {
    kind: "ownership",
    cells: count,
    rows: cells.slice(0, PREVIEW_ROWS).map((c) => ({ cell: c.cell + 1, owner: owner(c.owner), source: c.source, reason: c.reason, conflict: c.conflict !== 0 })),
    status: error ?? "Reviewed " + count + " cells. " + summaries.join("; ") + " Original rows are preserved by Undo; Cancel changes nothing.",
    blocked: !!error,
    changed: !sameOwnership(before, after),
    before,
    after,
  };
}
/** Write the reviewed destination, then the rows; a refused row batch puts the destination back (applyInfiltrationOwnership). */
function writeOwnership(session, desired, expected) {
  const ext = session.solver.options.ext;
  try {
    ext.set("INFIL_DESTINATION", desired.destination);
  } catch {
    throw new Error("Cannot update the reviewed destination.");
  }
  try {
    session.solver.surface2d.infiltration.replaceAuthoredRows(desired.rows);
  } catch {
    ext.set("INFIL_DESTINATION", expected.destination);
    throw new Error("Cannot apply reviewed rows; the destination was restored.");
  }
}
/** Apply the reviewed migration (one edit); returns `{before: {before, after}}` for undo (the restore checks against `after`). */
export function assignOwnership(session, o) {
  const plan = ownershipPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (plan.blocked) throw new Error(plan.status);
  if (!plan.changed) throw new Error("Nothing changes: no override or destination needs migrating.");
  writeOwnership(session, plan.after, plan.before);
  return { before: { before: plan.before, after: plan.after } };
}
/** Put the rows and the destination back (the `before` of assignOwnership: {before, after}). */
export function restoreOwnership(session, edit) {
  writeOwnership(session, edit.before, edit.after);
}
