import { aggregate, massFactor, regionStats, surfaceStatSets } from "./surface-results.mjs";
import { loadSeries, loadVariable, speciesLabel, speciesUnits } from "./result-tables.mjs";
import {
  OutputReader,
  Output2DReader,
  FlowUnits,
  OutNodeVar,
  OutLinkVar,
  OutSubcatchVar,
  OutSystemVar,
} from "./vendor/engine/index.js";

export function readHydrograph(module, bytes, selection) {
  module.FS.writeFile("/result.out", bytes);
  const reader = new OutputReader(module, "/result.out");
  try {
    const nodes = reader.nodeIds,
      links = reader.linkIds;
    if (!nodes.length && !links.length)
      return { nodes, links, values: [], times: [] };
    const kind = selection?.kind || (nodes.length ? "node" : "link");
    const id = selection?.id || (kind === "node" ? nodes : links)[0];
    const flow = reader.flowUnits;
    const unit =
      kind === "node" ? (flow >= FlowUnits.CMS ? "m" : "ft") : FlowUnits[flow];
    const values =
      kind === "node"
        ? reader.nodeSeries(id, OutNodeVar.DEPTH)
        : reader.linkSeries(id, OutLinkVar.FLOW);
    return {
      nodes,
      links,
      id,
      kind,
      unit,
      values,
      times: reader.periodTimes.map((t) => t.toISOString()),
    };
  } finally {
    reader.close();
    module.FS.unlink("/result.out");
  }
}

/**
 * Result series for the plot panel (plots.mjs) from one binary output. `requests`:
 * `[{key, kind: "node" | "link" | "subcatchment" | "system", id, variable}]`, variable named as in
 * the engine's Out*Var enums (DEPTH, FLOW, RUNOFF, …). Returns the start (ISO), the reporting
 * times as seconds after it, the flow units' name and, per request, its values or why it failed.
 */
export function readSeries(module, bytes, requests) {
  module.FS.writeFile("/plot.out", bytes);
  const reader = new OutputReader(module, "/plot.out");
  try {
    const start = reader.startDatetime;
    // SWMM stamps report times 1 ms late: whole seconds.
    const seconds = reader.periodTimes.map((t) => Math.round((t.getTime() - start.getTime()) / 1000));
    const flowUnits = FlowUnits[reader.flowUnits];
    const one = (kind, id, variable) =>
      Array.from(
        kind === "node" ? reader.nodeSeries(id, variableCode(kind, variable)) : kind === "link" ? reader.linkSeries(id, variableCode(kind, variable)) : kind === "subcatchment" ? reader.subcatchmentSeries(id, variableCode(kind, variable)) : reader.systemSeries(OutSystemVar[variable]),
      );
    const series = requests.map(({ key, kind, id, variable }) => {
      try {
        // V5h: a pollutant's load (its flow × concentration, or that integrated) from the two series.
        const load = loadVariable(variable, kind, flowUnits, reader.pollutantIds, reader.pollutantUnits);
        if (load) return { key, values: loadSeries(one(kind, id, kind === "node" ? "TOTAL_INFLOW" : "FLOW"), one(kind, id, "POLLUT:" + load.k), seconds, reader.reportStep, load.factor, load.cumulative) };
        if (/^(LOAD|CUMLOAD):/.test(variable)) throw new Error("No load for " + variable + ".");
        return { key, values: one(kind, id, variable) };
      } catch (e) {
        return { key, error: e.message || String(e) };
      }
    });
    return { start: start.toISOString(), seconds, flowUnits, pollutants: reader.pollutantIds, pollutantUnits: reader.pollutantUnits, series };
  } finally {
    reader.close();
    module.FS.unlink("/plot.out");
  }
}

/** An output variable's code: an Out*Var name, or `POLLUT:<k>` for the k-th pollutant. */
function variableCode(kind, variable) {
  const base = { node: OutNodeVar, link: OutLinkVar, subcatchment: OutSubcatchVar }[kind];
  const m = /^POLLUT:(\d+)$/.exec(variable);
  const code = m ? base.POLLUT_BASE + Number(m[1]) : base[variable];
  if (code === undefined) throw new Error("No " + kind + " result " + variable + ".");
  return code;
}

/**
 * Every object's value of a variable at every reporting period (interaction phase V4b: results on the
 * map). `requests`: `[{key, kind: "node" | "link" | "subcatchment", variable}]`. Returns the start
 * (ISO), the periods as seconds after it, the report step (seconds), the flow units' name, the
 * objects' ids per kind, the pollutants and their units, and per request its values — periods ×
 * objects, one period after another — or why not.
 */
export function readSlices(module, bytes, requests) {
  module.FS.writeFile("/slices.out", bytes);
  const reader = new OutputReader(module, "/slices.out");
  try {
    const start = reader.startDatetime;
    const seconds = reader.periodTimes.map((t) => Math.round((t.getTime() - start.getTime()) / 1000));
    const ids = { node: reader.nodeIds, link: reader.linkIds, subcatchment: reader.subcatchmentIds };
    const periods = reader.periodCount;
    const slice = (kind, variable) => {
      const code = variableCode(kind, variable),
        count = ids[kind].length,
        values = new Float32Array(periods * count);
      for (let p = 0; p < periods; p++) values.set(kind === "node" ? reader.nodeResult(p, code) : kind === "link" ? reader.linkResult(p, code) : reader.subcatchmentResult(p, code), p * count);
      return values;
    };
    const slices = requests.map(({ key, kind, variable }) => {
      try {
        // V5h: a pollutant's load for every object, from its flow and concentration over the periods.
        const load = loadVariable(variable, kind, FlowUnits[reader.flowUnits], reader.pollutantIds, reader.pollutantUnits);
        if (load) {
          const count = ids[kind].length,
            q = slice(kind, kind === "node" ? "TOTAL_INFLOW" : "FLOW"),
            c = slice(kind, "POLLUT:" + load.k),
            values = new Float32Array(periods * count);
          for (let k = 0; k < count; k++) {
            const pick = (a) => Array.from({ length: periods }, (_, p) => a[p * count + k]);
            loadSeries(pick(q), pick(c), seconds, reader.reportStep, load.factor, load.cumulative).forEach((v, p) => (values[p * count + k] = v));
          }
          return { key, kind, variable, values };
        }
        if (/^(LOAD|CUMLOAD):/.test(variable)) throw new Error("No load for " + variable + ".");
        return { key, kind, variable, values: slice(kind, variable) };
      } catch (e) {
        return { key, kind, variable, error: e.message || String(e) };
      }
    });
    return { start: start.toISOString(), seconds, step: reader.reportStep, flowUnits: FlowUnits[reader.flowUnits], ids, pollutants: reader.pollutantIds, pollutantUnits: reader.pollutantUnits, slices };
  } finally {
    reader.close();
    module.FS.unlink("/slices.out");
  }
}
/**
 * Live results on the map (interaction phase O2): the slices of a binary output the run is still writing, as the
 * desktop tails the .out. `reader` is open live and refreshed; each request `{key, kind, variable, from}` gets its
 * values for the periods from `from` to the last the file holds (periods × objects, as readSlices), with its kind's
 * ids when `from` is 0. A load waits for the end of the run (it needs the whole series). Returns the periods as
 * seconds after the start, the flow units' name, the pollutants and the slices that have new periods.
 */
export function liveSlices(reader, requests) {
  const start = reader.startDatetime;
  const seconds = reader.periodTimes.map((t) => Math.round((t.getTime() - start.getTime()) / 1000));
  const periods = seconds.length;
  const slices = requests
    .filter((q) => q.from < periods)
    .map(({ key, kind, variable, from }) => {
      try {
        if (/^(LOAD|CUMLOAD):/.test(variable)) throw new Error("A load is shown when the run ends.");
        const code = variableCode(kind, variable),
          ids = kind === "node" ? reader.nodeIds : kind === "link" ? reader.linkIds : reader.subcatchmentIds,
          values = new Float32Array((periods - from) * ids.length);
        for (let p = from; p < periods; p++) values.set(kind === "node" ? reader.nodeResult(p, code) : kind === "link" ? reader.linkResult(p, code) : reader.subcatchmentResult(p, code), (p - from) * ids.length);
        return { key, kind, variable, from, values, ...(from ? {} : { ids }) };
      } catch (e) {
        return { key, kind, variable, from, error: e.message || String(e) };
      }
    });
  return { seconds, flowUnits: FlowUnits[reader.flowUnits], pollutants: reader.pollutantIds, slices };
}
/**
 * A run's playback frames from its 2D results file (interaction phase O2), for a run whose preview samples were not
 * all taken (Live results off): each report time's depth and velocities as a run samples them (`{seconds, depth, u,
 * v}`, Float32Array, seconds after `start`, the run's start date). The file is read where the run wrote it (`path`
 * in the module's file system).
 */
export function surfaceFrames(module, path, start) {
  const reader = new Output2DReader(module, path);
  try {
    const sets = new Set(reader.datasets);
    const missing = ["depth", "vx", "vy"].filter((d) => !sets.has("/Mesh2_face_" + d));
    if (missing.length) throw new Error("the 2D results file has no " + missing.join(", ") + " (REPORT_2D_VARIABLES)");
    // The file's time origin is 1899-12-30; SWMM stamps report times 1 ms late: whole seconds.
    const origin = Math.round((start.getTime() - Date.UTC(1899, 11, 30)) / 1000);
    return Array.from(reader.read("/time").data, (d, p) => ({
      seconds: Math.round(d * 86400) - origin,
      depth: Float32Array.from(reader.read("/Mesh2_face_depth", [p]).data),
      u: Float32Array.from(reader.read("/Mesh2_face_vx", [p]).data),
      v: Float32Array.from(reader.read("/Mesh2_face_vy", [p]).data),
    }));
  } finally {
    reader.close();
  }
}

// The 2D results file's per-time cell datasets by short name, with the labels the Results dialog shows.
const surfaceLabels = { depth: "Depth", head: "Water surface", speed: "Speed", vx: "Velocity X", vy: "Velocity Y", infil_rate: "Infiltration rate", infil_cum: "Cumulative infiltration", rainfall: "Rainfall intensity", rain_cum: "Cumulative rainfall" };
const unitText = (u) =>
  String(u || "")
    .replace(/\bm3\b/g, "m³")
    .replace(/\bm2\b/g, "m²")
    .replace(/ s-1$/, "/s")
    .replace(/ K-1$/, "/K")
    .replace(/^(degree_Celsius|degC)$/, "°C");
// A surface concentration's units as the binary output's reader writes them (mg/L, ug/L, count/L).
const concentrationText = (u) => ({ "MG/L": "mg/L", "UG/L": "ug/L", "#/L": "count/L" })[String(u || "").trim().toUpperCase()] ?? unitText(String(u || "").trim());
/** The saved run's per-cell heat budgets (the desktop's kHeatBudgets): dataset and label stem. */
const heatBudgets = [
  ["mesh_heat_budget", "Surface heat budget"],
  ["ground_heat_budget", "Ground heat budget"],
];
/** The cell datasets shown first, in this order (the rest as the file lists them). */
const firstVariables = ["depth", "head", "speed"];

/**
 * The run's 2D results file for the Results dialog (interaction phase V5c). `requests`:
 * `[{key, type: "cells", variable, cells}]` → periods × cells; `{key, type: "regions", variable,
 * regions: [cells[]], aggregate}` → periods × regions (surface-results.mjs aggregate); `{key, type:
 * "stats", regions}` → the engine's per-cell statistics combined over each region (regionStats). Returns
 * the start (the file's time origin, 1899-12-30), the report times as seconds after it, the cell count,
 * the variables `[[name, label, units, mass?]]` ("speed" is |(vx, vy)| at each report time; "conc:<k>"
 * the k-th row of Mesh2_face_species_conc, V5e, with `mass` true when its units have a mass — temperature
 * and water age by name, no mass; "heatbudget:<dataset>:<term>" a heat budget term, H4) and, per
 * request, its values or rows, or why not. A region of a concentration is masked by the depth and can
 * be aggregated as a mass (surface-results.mjs aggregate).
 */
export function readSurface(module, bytes, requests) {
  module.FS.writeFile("/surface.h5", bytes);
  const reader = new Output2DReader(module, "/surface.h5");
  try {
    const sets = new Set(reader.datasets),
      times = reader.read("/time").data,
      periods = times.length,
      count = sets.has("/Mesh2_face_area") ? reader.shape("/Mesh2_face_area")[0][0] : 0;
    // SWMM stamps report times 1 ms late: whole seconds.
    const seconds = Array.from(times, (d) => Math.round(d * 86400));
    const series = [...sets].filter((d) => /^\/Mesh2_face_\w+$/.test(d)).filter((d) => {
      const [shape, dtype] = reader.shape(d);
      return dtype === "float64" && shape.length === 2 && shape[0] === periods && shape[1] === count;
    });
    const variables = series.map((d) => {
      const name = d.slice("/Mesh2_face_".length),
        a = reader.attributes(d);
      return [name, surfaceLabels[name] || (a.long_name ? a.long_name[0].toUpperCase() + a.long_name.slice(1) : name), unitText(a.units)];
    });
    if (sets.has("/Mesh2_face_vx") && sets.has("/Mesh2_face_vy")) variables.push(["speed", "Speed", "m/s"]);
    // Depth, water surface and speed first (a heat run's bed_* datasets sort before depth).
    const rank = ([v]) => (firstVariables.includes(v) ? firstVariables.indexOf(v) : firstVariables.length);
    variables.sort((a, b) => rank(a) - rank(b));
    // Surface concentrations: [time, species, face], one variable per species row.
    const conc = "/Mesh2_face_species_conc",
      species = new Map();
    if (sets.has(conc)) {
      const [shape] = reader.shape(conc),
        a = reader.attributes(conc),
        names = String(a.species_names || "").split(","),
        units = String(a.species_units || "").split(",");
      if (shape.length === 3 && shape[0] === periods && shape[2] === count && names.length === shape[1])
        names.forEach((name, k) => {
          const n = name.trim(),
            u = units.length === names.length ? concentrationText(units[k]) : "";
          species.set("conc:" + k, { k, units: u });
          // Temperature and water age are no concentrations: "Temperature (°C)" (H4).
          if (speciesLabel(n) !== n) variables.push(["conc:" + k, speciesLabel(n), speciesUnits(n, u), false]);
          else variables.push(["conc:" + k, n + " concentration", u, !!massFactor(u)]);
        });
    }
    // H4: the heat budgets ([time, face, term], cumulative J), one variable per term, as the desktop's
    // heatbudget:<dataset>:<term> descriptors; summed over a region they are its total.
    const budgets = new Map();
    for (const [dataset, stem] of heatBudgets) {
      if (!sets.has("/" + dataset)) continue;
      const [shape] = reader.shape("/" + dataset),
        a = reader.attributes("/" + dataset),
        terms = String(a.terms || "")
          .split(",")
          .map((t) => t.trim());
      if (shape.length !== 3 || shape[0] !== periods || shape[1] !== count || terms.length !== shape[2]) continue;
      terms.forEach((term, k) => {
        const v = "heatbudget:" + dataset + ":" + term;
        budgets.set(v, { path: "/" + dataset, k, n: terms.length });
        variables.push([v, stem + " — " + term + ", cumulative", unitText(a.units)]);
      });
    }
    const known = new Set(variables.map(([v]) => v));
    const depthAt = (p) => (sets.has("/Mesh2_face_depth") ? reader.read("/Mesh2_face_depth", [p]).data : null);
    const row = (variable, p) => {
      if (species.has(variable)) return reader.read(conc, [p, species.get(variable).k]).data;
      if (budgets.has(variable)) {
        const b = budgets.get(variable),
          d = reader.read(b.path, [p]).data;
        return Float64Array.from({ length: count }, (_, c) => d[c * b.n + b.k]);
      }
      if (variable !== "speed") return reader.read("/Mesh2_face_" + variable, [p]).data;
      const u = reader.read("/Mesh2_face_vx", [p]).data,
        v = reader.read("/Mesh2_face_vy", [p]).data;
      return u.map((x, c) => Math.hypot(x, v[c]));
    };
    const area = () => (sets.has("/Mesh2_face_area") ? reader.read("/Mesh2_face_area").data : new Float64Array(count));
    const results = requests.map((q) => {
      try {
        if (q.type === "stats") {
          const env = {},
            a = area();
          for (const [k, d] of Object.entries(surfaceStatSets)) if (sets.has("/" + d)) env[k] = reader.read("/" + d).data;
          return { key: q.key, rows: q.regions.map((cells) => regionStats(env, a, cells)) };
        }
        if (!known.has(q.variable)) throw new Error("No 2D result " + q.variable + ".");
        if (q.type === "cells") {
          const n = q.cells.length,
            values = new Float32Array(periods * n);
          if (q.cells.some((c) => !(c >= 0 && c < count))) throw new Error("No such surface cells.");
          for (let p = 0; p < periods; p++) {
            const r = row(q.variable, p);
            q.cells.forEach((c, k) => (values[p * n + k] = r[c]));
          }
          return { key: q.key, values };
        }
        const n = q.regions.length,
          a = area(),
          values = new Float32Array(periods * n),
          sp = species.get(q.variable),
          factor = q.aggregate === "mass" ? massFactor(sp?.units)?.factor : NaN;
        if (q.aggregate === "mass" && !factor) throw new Error("Mass needs a surface concentration in mg/L, ug/L or count/L.");
        for (let p = 0; p < periods; p++) {
          const r = row(q.variable, p),
            depth = sp ? depthAt(p) : null;
          q.regions.forEach((cells, k) => (values[p * n + k] = aggregate(r, cells, a, q.aggregate, depth, factor)));
        }
        return { key: q.key, values };
      } catch (e) {
        return { key: q.key, error: e.message || String(e) };
      }
    });
    return { start: "1899-12-30T00:00:00.000Z", seconds, count, variables, results };
  } finally {
    reader.close();
    module.FS.unlink("/surface.h5");
  }
}
