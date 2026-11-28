import { aggregate, regionStats, surfaceStatSets } from "./surface-results.mjs";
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
    const series = requests.map(({ key, kind, id, variable }) => {
      try {
        const read =
          kind === "node"
            ? reader.nodeSeries(id, OutNodeVar[variable])
            : kind === "link"
              ? reader.linkSeries(id, OutLinkVar[variable])
              : kind === "subcatchment"
                ? reader.subcatchmentSeries(id, OutSubcatchVar[variable])
                : reader.systemSeries(OutSystemVar[variable]);
        return { key, values: Array.from(read) };
      } catch (e) {
        return { key, error: e.message || String(e) };
      }
    });
    return { start: start.toISOString(), seconds, flowUnits: FlowUnits[reader.flowUnits], series };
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
    const slices = requests.map(({ key, kind, variable }) => {
      try {
        const code = variableCode(kind, variable),
          count = ids[kind].length,
          values = new Float32Array(periods * count);
        for (let p = 0; p < periods; p++) values.set(kind === "node" ? reader.nodeResult(p, code) : kind === "link" ? reader.linkResult(p, code) : reader.subcatchmentResult(p, code), p * count);
        return { key, kind, variable, values };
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

// The 2D results file's per-time cell datasets by short name, with the labels the Results dialog shows.
const surfaceLabels = { depth: "Depth", head: "Water surface", speed: "Speed", vx: "Velocity X", vy: "Velocity Y", infil_rate: "Infiltration rate", infil_cum: "Cumulative infiltration", rainfall: "Rainfall intensity", rain_cum: "Cumulative rainfall" };
const unitText = (u) => String(u || "").replace(/\bm3\b/g, "m³").replace(/\bm2\b/g, "m²").replace(/ s-1$/, "/s");

/**
 * The run's 2D results file for the Results dialog (interaction phase V5c). `requests`:
 * `[{key, type: "cells", variable, cells}]` → periods × cells; `{key, type: "regions", variable,
 * regions: [cells[]], aggregate}` → periods × regions (surface-results.mjs aggregate); `{key, type:
 * "stats", regions}` → the engine's per-cell statistics combined over each region (regionStats). Returns
 * the start (the file's time origin, 1899-12-30), the report times as seconds after it, the cell count,
 * the variables `[[name, label, units]]` ("speed" is |(vx, vy)| at each report time) and, per request,
 * its values or rows, or why not.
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
      return [name, surfaceLabels[name] || a.long_name || name, unitText(a.units)];
    });
    if (sets.has("/Mesh2_face_vx") && sets.has("/Mesh2_face_vy")) variables.splice(Math.min(2, variables.length), 0, ["speed", "Speed", "m/s"]);
    const known = new Set(variables.map(([v]) => v));
    const row = (variable, p) => {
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
          values = new Float32Array(periods * n);
        for (let p = 0; p < periods; p++) {
          const r = row(q.variable, p);
          q.regions.forEach((cells, k) => (values[p * n + k] = aggregate(r, cells, a, q.aggregate)));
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
