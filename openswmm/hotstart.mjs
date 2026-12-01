/**
 * The hot-start inspector (interaction phase O4), the desktop's Analysis > Inspect Hot-Start File… (openswmm.gui
 * hotstartdocument.cpp, hotstartinspectordialog.cpp): what a hot-start file holds — its format and version, when it
 * was saved, the run's start, the time of its state and the run's end, its CRS and contents — and each node's, link's
 * and subcatchment's state, read with the engine's hot-start reader against the open model. A SWMM 5 file stores its
 * values in object order without names, so it is read only against the model; for either kind, "In model" and the
 * missing counts compare the file's objects with the model's. The values are shown in the model's units with 10
 * significant digits, as the desktop shows them. Read-only (the desktop also edits an OpenSWMM file's node depths and
 * link flows and depths). The reader (readHotStart, in the editing worker) and what the view shows (no DOM).
 */
import { HotStart } from "./vendor/engine/HotStart.js";
import { FlowUnits } from "./vendor/engine/enums.js";

/** Which kind of hot-start file `bytes` claim to be, from their first bytes: "native", "legacy" or null. */
export function hotStartKind(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 14));
  return head === "OPENSWMM_HS_V1" ? "native" : head === "SWMM5-HOTSTART" ? "legacy" : null;
}

/**
 * The hot-start file at `path` in the engine module `mod`'s file system, read against `model` (an opened Solver, or
 * null): `{format, version, contents, savedAt, start, elapsed, end, crs, species, nodes, links, subcatchments,
 * missing, flowUnits}`, the values in the file's units (ft, ft³, ft³/s, s), each record with `inModel`, and the model's
 * FLOW_UNITS (null without a model); or `{error}`.
 */
export function readHotStart(mod, path, model) {
  const kind = hotStartKind(mod.FS.readFile(path));
  if (!kind) return { error: "This is not a hot-start file." };
  if (kind === "legacy" && !model)
    return { error: "A SWMM 5 hot-start file stores values in object order without names, so it can only be read against the model that wrote it. Open that model first." };
  let hs;
  try {
    hs = kind === "native" ? HotStart.open(mod, path) : HotStart.openLegacy(model, path);
  } catch (e) {
    return { error: (kind === "native" ? "The hot-start file cannot be read: " : "The SWMM 5 hot-start file cannot be read: ") + (e.message || String(e)) };
  }
  try {
    const known = model && { nodes: new Set(model.nodes.ids), links: new Set(model.links.ids), subcatchments: new Set(model.subcatchments.ids) };
    const records = {
      nodes: hs.nodeRecords(),
      links: hs.linkRecords(),
      subcatchments: hs.subcatchmentRecords(),
    };
    const missing = {};
    for (const [k, list] of Object.entries(records)) {
      for (const r of list) r.inModel = !!known?.[k].has(r.id);
      missing[k] = known ? Math.max(0, known[k].size - list.filter((r) => r.inModel).length) : 0;
    }
    const start = hs.startDatetime;
    return {
      format: kind,
      version: hs.version,
      contents: hs.contents,
      savedAt: hs.savedAt,
      start,
      elapsed: (hs.simDatetime - start) / 1000,
      end: hs.endDatetime,
      crs: hs.crs,
      species: hs.species,
      ...records,
      missing,
      flowUnits: model ? FlowUnits[model.flowUnits] : null,
    };
  } finally {
    hs.close();
  }
}

/** The factors from the file's units (ft, ft³, ft³/s) to the model's and their labels, by its FLOW_UNITS (US/CFS without one). */
export function hotStartUnits(flowUnits) {
  const qcf = { CFS: 1, GPM: 448.831, MGD: 0.64632, CMS: 0.02832, LPS: 28.317, MLD: 2.4466 }; // the engine's Qcf
  const flow = String(flowUnits ?? "CFS").toUpperCase();
  if (!(flow in qcf)) return hotStartUnits("CFS");
  const si = ["CMS", "LPS", "MLD"].includes(flow);
  return { flow: qcf[flow], length: si ? 0.3048 : 1, volume: si ? 0.02832 : 1, flowLabel: flow, lengthLabel: si ? "m" : "ft", volumeLabel: si ? "m³" : "ft³" };
}

/** A number as the desktop shows it: 10 significant digits, as C's %g. */
export function g10(v) {
  if (v === 0) return "0";
  const [mantissa, exp] = v.toExponential(9).split("e"),
    x = Number(exp);
  const trim = (s) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
  if (x < -4 || x >= 10) return trim(mantissa) + "e" + (x < 0 ? "-" : "+") + String(Math.abs(x)).padStart(2, "0");
  return trim(v.toFixed(9 - x));
}

const pad = (n) => String(n).padStart(2, "0");
/** A UTC wall-clock date as yyyy-MM-dd HH:mm:ss. */
const stamp = (d) => d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds());
/** An elapsed time as the desktop words it. */
function duration(seconds) {
  const total = Math.round(seconds),
    days = Math.floor(total / 86400),
    hours = Math.floor((total % 86400) / 3600),
    minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return days + " d " + hours + " h " + minutes + " min";
  if (hours > 0) return hours + " h " + minutes + " min";
  return minutes + " min " + (total % 60) + " s";
}
const contentText = [
  ["GROUNDWATER", "2D groundwater cells"],
  ["GW_TRANSPORT", "groundwater transport"],
  ["SNOW", "snow"],
  ["LID", "LID cells"],
  ["SURFACE", "subcatchment surface state"],
  ["ENGINE_CHECKPOINT", "full engine checkpoint"],
];

/** The window's fields, `[label, text]`, as the desktop's: format, saved, run start, state at, run end, CRS, contents. */
export function hotStartInfo(doc) {
  const legacy = doc.format === "legacy",
    has = (flag) => doc.contents.includes(flag);
  const contents = [doc.nodes.length + " nodes, " + doc.links.length + " links, " + doc.subcatchments.length + " subcatchments"];
  if (has("SPECIES")) contents.push("concentrations of " + doc.species.join(", "));
  for (const [flag, text] of contentText) if (has(flag)) contents.push(text);
  return [
    ["Format", (legacy ? "SWMM 5" : "OpenSWMM") + " hot-start file, version " + doc.version],
    ["Saved", doc.savedAt ? stamp(doc.savedAt) + " UTC" : "not recorded"],
    ["Run start", legacy ? "not recorded" : stamp(doc.start)],
    ["State at", legacy ? "not recorded" : stamp(new Date(doc.start.getTime() + Math.round(doc.elapsed * 1000))) + " (" + duration(doc.elapsed) + " after the run start)"],
    ["Run end", doc.end ? stamp(doc.end) : "not recorded"],
    ["CRS", doc.crs || "none"],
    ["Contents", contents.join("; ")],
  ];
}

/** The window's notice: how the values are matched or used, and the model's objects the file has no values for. */
export function hotStartNotice(doc) {
  if (doc.format === "legacy")
    return "A SWMM 5 file stores values in object order without names; they are matched to the open model's objects by that order. It is shown read-only.";
  const said = [
    doc.contents.includes("ENGINE_CHECKPOINT")
      ? "A restart restores this file's full engine checkpoint, not the values below."
      : "Shown read-only (the desktop also edits a node's depth and a link's flow and depth).",
  ];
  const m = doc.missing;
  if (m.nodes + m.links + m.subcatchments > 0)
    said.push("The open model has " + m.nodes + " nodes, " + m.links + " links and " + m.subcatchments + " subcatchments that the file has no values for.");
  return said.join(" ");
}

const columnsOf = {
  nodes: ["Node", [["depth", "Depth", "length"], ["head", "Head", "length"], ["volume", "Volume", "volume"], ["age", "Water age (h)"]]],
  links: ["Link", [["flow", "Flow", "flow"], ["depth", "Depth", "length"], ["volume", "Volume", "volume"], ["age", "Water age (h)"]]],
  subcatchments: ["Subcatchment", [["runoff", "Runoff", "flow"], ["gwFlow", "Groundwater flow", "flow"], ["gwUpperMoisture", "Upper-zone moisture"], ["gwLowerDepth", "Lower-zone depth", "length"]]],
};

/**
 * One tab's table, as the desktop's: `{columns, rows}`, a row `{id, inModel, cells}` per record with the object's name,
 * "Yes" or "No" and its values in the model's units (`units`, hotStartUnits) — a water age in hours (blank when not
 * tracked), a value the file does not hold "not stored" (a SWMM 5 file, a subcatchment) or "set at restart" — then the
 * nodes' and links' species concentrations.
 */
export function hotStartTable(doc, kind, units) {
  const [name, values] = columnsOf[kind],
    species = kind === "subcatchments" ? [] : doc.species,
    missing = doc.format === "legacy" || kind === "subcatchments" ? "not stored" : "set at restart";
  const label = ([, text, unit]) => (unit ? text + " (" + units[unit + "Label"] + ")" : text);
  const cell = (r, [key, , unit]) => {
    const v = r[key];
    if (key === "age") return v >= 0 ? g10(v / 3600) : "";
    if (!Number.isFinite(v)) return missing;
    return g10(unit ? v * units[unit] : v);
  };
  return {
    columns: [name, "In model", ...values.map(label), ...species],
    rows: doc[kind].map((r) => ({
      id: r.id,
      inModel: r.inModel,
      cells: [r.id, r.inModel ? "Yes" : "No", ...values.map((c) => cell(r, c)), ...species.map((_, k) => (Number.isFinite(r.concentrations[k]) ? g10(r.concentrations[k]) : ""))],
    })),
  };
}
