/**
 * Heat properties from a raster (interaction phase R1), as the desktop's Assign heat properties from
 * raster (openswmm.gui heatrasterassigndialog.cpp, assignment/heatassignment.cpp sampleHeatRaster): one
 * band of a raster layer sampled at nodes (their coordinates), along conduits (the mean of n points
 * spaced along each, any no-data skipping it) or over 2D cells (the mean of the pixels inside each),
 * optionally only the objects with a tag; values outside the property's range are skipped, unchanged
 * ones dropped; the rest are Spatial properties rows ([HEAT_SPATIAL] overrides), written together (one
 * edit). Runs in the editing session (model worker): the raster comes as bytes, the model's place as
 * its CRS or anchor.
 */
import { heatAttributes, attributeProblem, isBedAttribute, readHeatRows, setHeatRows } from "./heat.mjs";
import { openRaster, modelToRaster, sampleAt, sampleLine, cellValues } from "./rasters.mjs";
import { placement } from "./crs.mjs";
import { rawOf, withInt } from "./vendor/engine/mem.js";

/** The properties the desktop offers here: every heat property up to mesh-bed porosity. */
export const rasterProperties = heatAttributes.filter(([k]) => k !== "GROUND_SOURCE");
export const objectScopes = [
  ["NODE", "Nodes"],
  ["LINK", "Conduits"],
  ["CELL2D", "2D mesh cells"],
];
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const PREVIEW_ROWS = 500;

let cache = null; // the last raster opened: {name, size, raster}
async function rasterOf({ name, bytes }) {
  if (cache?.name === name && cache.size === bytes.byteLength) return cache.raster;
  const raster = await openRaster(name, bytes);
  cache = { name, size: bytes.byteLength, raster };
  return raster;
}

/**
 * The plan: {rows (the first 500: object, before, after, source), changes ([{property, scope, element,
 * value}]), valid, changing, noData, geometry, range} or {error}. `o` = {raster: {name, bytes}, place:
 * {crs, anchor}, band (1-based), property, scope ("NODE" | "LINK" | "CELL2D"), tag, samples}.
 */
export async function heatRasterPlan(session, o) {
  const attr = rasterProperties.find(([k]) => k === o.property);
  const band = Math.trunc(Number(o.band)) - 1,
    samples = Math.trunc(Number(o.samples));
  if (!attr || !objectScopes.some(([s]) => s === o.scope) || !(samples >= 1 && samples <= 1000) || (o.scope === "NODE" && isBedAttribute(o.property)) || (o.property === "MESH_POROSITY" && o.scope !== "CELL2D"))
    return { error: "Choose a valid property, object type and raster band." };
  let raster, model;
  try {
    raster = await rasterOf(o.raster);
    model = await placement(o.place ?? {});
  } catch (e) {
    return { error: e.message || String(e) };
  }
  if (!(band >= 0 && band < raster.bands.length)) return { error: "Choose a valid property, object type and raster band." };
  if (!model) return { error: "Assign a coordinate system to both the model and raster before sampling." };
  const to = await modelToRaster(raster, model);
  const s = session.solver,
    tag = String(o.tag ?? "").trim();
  const sampled = []; // [element, value | null, why]
  let geometry = 0;
  if (o.scope === "CELL2D") {
    const cells = session.cells;
    if (!cells?.mannings?.length) return { error: "The model has no available 2D mesh." };
    const chosen = cells.verts.map((_, i) => i).filter((i) => !tag || same(cells.tag[i], tag));
    if (!chosen.length) return { error: "No 2D cells match the selected mesh region tag." };
    const rings = chosen.map((i) => cells.verts[i].map((v) => [cells.vx[v], cells.vy[v]]));
    const { values } = cellValues(raster, band, to, rings, "mean");
    chosen.forEach((i, k) => sampled.push([String(i + 1), values[k]]));
  } else if (o.scope === "NODE") {
    const ids = s.nodes.ids,
      xy = s.spatial.nodeCoords().data;
    const chosen = ids.map((id, i) => i).filter((i) => !tag || same(s.nodes.get(ids[i]).tag, tag));
    const points = chosen.map((i) => [xy[2 * i], xy[2 * i + 1]]);
    const resolved = await sampleAt(raster, model, points);
    chosen.forEach((i, k) => {
      if (!points[k].every(Number.isFinite)) return geometry++;
      sampled.push([ids[i], resolved[k]?.[band] ?? null]);
    });
  } else {
    const raw = rawOf(s.module),
      h = s.handle,
      int = (call) => withInt(s.module, call),
      ids = s.links.ids;
    for (let i = 0; i < ids.length; i++) {
      if (int((p) => raw.swmm_link_get_type(h, i, p)) !== 0) continue; // conduits only
      if (tag && !same(s.links.get(ids[i]).tag, tag)) continue;
      const line = session.polyline(i); // the start node, the interior vertices, the end node
      const length = line.slice(1).reduce((t, p, k) => t + Math.hypot(p[0] - line[k][0], p[1] - line[k][1]), 0);
      if (!line.every((p) => p.every(Number.isFinite)) || !(length > 0)) {
        geometry++;
        continue;
      }
      sampled.push([ids[i], sampleLine(raster, band, to, line, samples)]); // null: a no-data sample
    }
  }
  // Valid values only; out of range skipped; unchanged dropped (as the desktop).
  const existing = readHeatRows(session, "heatSpatial").map((r) => r.values);
  const authored = (element) => existing.find((v) => v.property === o.property && v.scope === o.scope && same(v.element, element));
  let noData = 0,
    range = 0,
    valid = 0;
  const changes = [],
    rows = [];
  for (const [element, value] of sampled) {
    if (value === null || !Number.isFinite(value)) {
      noData++;
      continue;
    }
    if (attributeProblem(o.property, value)) {
      range++;
      continue;
    }
    valid++;
    const before = authored(element);
    if (before && Number(before.value) === value) continue;
    changes.push({ property: o.property, scope: o.scope, element, value });
    if (rows.length < PREVIEW_ROWS) rows.push({ object: element, before: before ? Number(before.value) : null, after: value, source: raster.name + " · band " + (band + 1) });
  }
  return { rows, changes, valid, changing: changes.length, noData, geometry, range, label: attr[1] };
}

/** Write a plan's changes as Spatial properties rows (existing rows for the same object replaced): one edit; returns the rows before. */
export async function assignHeatRaster(session, o) {
  const plan = await heatRasterPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.changes.length) throw new Error("Nothing changes: every sampled value is already set.");
  const rows = readHeatRows(session, "heatSpatial");
  const key = (v) => v.property + "|" + v.scope + "|" + String(v.element).toUpperCase();
  const at = new Map(rows.map((r, i) => [key(r.values), i]));
  for (const c of plan.changes) {
    const row = { values: { property: c.property, scope: c.scope, element: c.element, value: c.value } };
    if (at.has(key(c))) rows[at.get(key(c))] = row;
    else rows.push(row);
  }
  const before = setHeatRows(session, "heatSpatial", rows);
  return { before, changed: plan.changes.length };
}
