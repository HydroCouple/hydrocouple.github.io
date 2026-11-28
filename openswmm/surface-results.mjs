/**
 * 2D cells and regions in the Results dialog (interaction phase V5c), as the desktop's tabular results
 * and statistics dashboard show them. The values come from the run's 2D results file (the deck's
 * [2D_OPTIONS] OUTPUT_FILE), read in a worker (series.mjs readSurface). A region is the map's
 * selection, the cells of one tag, or the whole domain; a surface concentration's region also has a
 * mass (V5e). Statistics are the engine's own per-cell statistics in that file, combined over a
 * region's cells; they are never computed from the report frames (owner rule, 2026-11-14).
 */

/** The run's 2D results file: [2D_OPTIONS] OUTPUT_FILE of the entry deck, relative to it; null if the run has none. */
export function surfaceOutputPath(text, entry, files) {
  let inOptions = false,
    name = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/;.*/, "").trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      inOptions = /^\[2D_OPTIONS\]$/i.test(line);
      continue;
    }
    const m = inOptions && /^OUTPUT_FILE\s+(?:"([^"]+)"|(\S+))/i.exec(line);
    if (m) name = m[1] ?? m[2];
  }
  if (!name) return null;
  const path = (entry.slice(0, entry.lastIndexOf("/") + 1) + name).replace(/^(\.\/)+/, "");
  return files[path] ? path : null;
}

/**
 * Regions over `count` cells, labeled as the desktop labels them: each selected cell (`eachCell`),
 * "Selection (n cells)", "Tag: X (n cells)" for each tag (tags sorted case aside; only when there is a
 * tag per cell), "Domain (n cells)". Returns `[{label, cells}]`.
 */
export function meshRegions(selected, tags, count, { eachCell = false } = {}) {
  const n = (k) => k + (k === 1 ? " cell" : " cells");
  const picked = [...new Set(selected)].filter((c) => c >= 0 && c < count).sort((a, b) => a - b);
  const out = [];
  if (eachCell) for (const c of picked) out.push({ label: "Cell " + c, cells: [c] });
  if (picked.length) out.push({ label: "Selection (" + n(picked.length) + ")", cells: picked });
  if (tags?.length === count) {
    const names = [...new Set(tags.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    for (const t of names) {
      const cells = tags.flatMap((x, c) => (x === t ? [c] : []));
      out.push({ label: "Tag: " + t + " (" + n(cells.length) + ")", cells });
    }
  }
  out.push({ label: "Domain (" + n(count) + ")", cells: Array.from({ length: count }, (_, c) => c) });
  return out;
}

/** How a region's cells combine at a report time (the desktop's Aggregate); Mass only for a concentration (V5e). */
export const aggregates = [
  ["area", "Area-weighted mean"],
  ["mean", "Mean"],
  ["sum", "Sum"],
  ["mass", "Mass"],
];
/**
 * A surface concentration's mass per (concentration × m³) and the mass units, as the desktop's
 * massFactorForUnits: mg/L or g/m³ → kg, µg/L or mg/m³ → kg, kg/m³ → kg, counts per liter → counts;
 * null for any other units (no mass).
 */
export function massFactor(units) {
  const u = String(units || "")
    .trim()
    .toUpperCase()
    .replace("³", "3");
  if (u === "MG/L" || u === "G/M3") return { factor: 1e-3, units: "kg" };
  if (u === "UG/L" || u === "MG/M3") return { factor: 1e-6, units: "kg" };
  if (u === "KG/M3") return { factor: 1, units: "kg" };
  if (u === "COUNT/L" || u === "COUNTS/L" || u === "#/L") return { factor: 1000, units: "count" };
  return null;
}
/**
 * One report time's values over a region's cells: missing values are left out, never counted as zero;
 * the area-weighted mean also leaves out cells without a positive area. NaN when nothing is left.
 * For a surface concentration, `depth` (the same report time's depths) masks the cells as the desktop
 * does: a missing or negative depth makes the cell missing; a depth of exactly 0 makes it waterless,
 * left out of the sum and the means and a known zero in the mass. Mass (`how` "mass", needs `depth`
 * and the units' `factor`): Σ concentration × depth × area × factor.
 */
export function aggregate(values, cells, area, how, depth = null, factor = NaN) {
  const mass = how === "mass";
  if (mass && (!depth || !(factor > 0))) return NaN;
  let sum = 0,
    weight = 0;
  for (const c of cells) {
    const v = values[c];
    if (!Number.isFinite(v)) continue;
    if (depth) {
      const h = depth[c];
      if (!(h >= 0)) continue;
      if (h === 0) {
        if (mass) weight += 1;
        continue;
      }
      if (mass) {
        if (!Number.isFinite(area[c])) continue;
        sum += v * h * area[c] * factor;
        weight += 1;
        continue;
      }
    }
    if (how === "area") {
      const a = area[c];
      if (!(a > 0)) continue;
      sum += v * a;
      weight += a;
    } else {
      sum += v;
      weight += 1;
    }
  }
  return weight > 0 ? (how === "sum" || mass ? sum : sum / weight) : NaN;
}

/**
 * The engine's statistics a region shows, from the 2D results file's per-cell statistics: the deepest
 * cell's maximum depth and when it happened, the area-weighted mean of the cells' time-weighted mean
 * depths, the highest maximum and lowest minimum water surface, the fastest cell's maximum speed and
 * when. Times are hours since the start of the run, as the file stores them; [name, label, units]
 * (the file's SI units).
 */
export const surfaceStatNames = [
  ["maxDepth", "Max depth", "m"],
  ["timeMaxDepth", "Time of max depth", "h"],
  ["meanDepth", "Mean depth", "m"],
  ["maxHead", "Max water surface", "m"],
  ["minHead", "Min water surface", "m"],
  ["maxSpeed", "Max speed", "m/s"],
  ["timeMaxSpeed", "Time of max speed", "h"],
];
/** The file's datasets behind each statistic. */
export const surfaceStatSets = {
  maxDepth: "Mesh2_face_max_depth",
  timeMaxDepth: "Mesh2_face_time_max_depth",
  meanDepth: "Mesh2_face_mean_depth",
  maxHead: "Mesh2_face_max_head",
  minHead: "Mesh2_face_min_head",
  maxSpeed: "Mesh2_face_max_velocity",
  timeMaxSpeed: "Mesh2_face_time_max_velocity",
};
/** A region's statistics from the per-cell arrays `env` (by statistic name; a missing array gives NaN) and the cell areas. */
export function regionStats(env, area, cells) {
  const extreme = (key, timeKey, better) => {
    const v = env[key];
    let best = NaN,
      at = -1;
    if (v)
      for (const c of cells)
        if (Number.isFinite(v[c]) && (at < 0 || better(v[c], best))) {
          best = v[c];
          at = c;
        }
    return [best, at >= 0 && env[timeKey] ? env[timeKey][at] : NaN];
  };
  const [maxDepth, timeMaxDepth] = extreme("maxDepth", "timeMaxDepth", (a, b) => a > b),
    [maxSpeed, timeMaxSpeed] = extreme("maxSpeed", "timeMaxSpeed", (a, b) => a > b),
    [maxHead] = extreme("maxHead", null, (a, b) => a > b),
    [minHead] = extreme("minHead", null, (a, b) => a < b);
  return { maxDepth, timeMaxDepth, meanDepth: env.meanDepth ? aggregate(env.meanDepth, cells, area, "area") : NaN, maxHead, minHead, maxSpeed, timeMaxSpeed };
}
