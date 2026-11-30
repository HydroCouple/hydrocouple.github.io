/**
 * Assign spatial values › Add injection / extraction sources (interaction phase R3d), as the desktop's
 * groundwaterassigndialog.cpp FLOW target with groundwatertransportassignment.cpp (previewGroundwaterTransport:
 * Source, PointSources), spatialassignment.cpp samplePointSources and rasterfluxintegration.cpp
 * integrateRasterFlux. Each application appends named [GW_SOURCES] rows beside the existing ones: one per cell
 * (`<prefix>_cell_<n>`, its value or a region total split by cell area through SCALE), one TAG source carrying the
 * total (its cells tagged for it), or one per point feature (CELL, or XY placed in the nearest cell centroid).
 * Flow is signed m³/s, constant or a time series; species terms are CONC (native concentration) or MASS (a
 * pollutant's mass rate). A raster gives each cell's rate at its centroid, or integrates a water flux density over
 * the exact pixel ∩ cell overlap. Refusals and preview texts are the desktop's words.
 */
import { parseCrs, resolveCrs } from "./crs.mjs";
import { fluxCellFlows, convexCell } from "./rasters.mjs";
import { resolveScope, sourceValues, cellRing, gText, groundwaterLock, gwSnapshot, activeCells, rasterOf, polygonArea, pointInPolygonOrEdge, orphanedTagReason, tagReferences } from "./spatial-assign.mjs";
import { readGwSources, setGwSources } from "./gw-sources.mjs";
import { TableType } from "./vendor/engine/index.js";

/** The desktop's FLOW target and its unit text (groundwaterassigndialog.cpp:599, 1215-1217). */
export const sourceTarget = { key: "FLOW", label: "Add injection / extraction sources" };
export const sourceUnits = "Flow: m³/s, independent of project length units. Series values keep their authored times; preview lists only the currently authored constant or series reference.";
/** Water flux density units → m/s (rasterfluxintegration.cpp:235-243). */
export const densityFactors = { "m/s": 1, "mm/h": 0.001 / 3600, "m/day": 1 / 86400, "in/h": 0.0254 / 3600 };
const PREVIEW_ROWS = 500;
const display = (v) => gText(v, 15); // the desktop's displayNumber
const validName = (name) => name.length <= 60 && /^[^\s";[\]]+$/.test(name);

/** The model's time series (the desktop snapshot's type-0 tables): name → [[x, y]], in name order (QMap). */
function timeSeries(session) {
  const t = session.solver.tables,
    list = [];
  for (let i = 0; i < t.length; i++) if (t.getType(i) === TableType.TIMESERIES) list.push([t.getId(i), t.get(i).points]);
  return new Map(list.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The time series names the dialog offers for flow and species terms. */
export function seriesNames(session) {
  return [...timeSeries(session).keys()];
}

/** A referenced series has samples, finite values (nonnegative unless `signed`) and increasing times (GTA seriesError). */
function seriesError(series, name, signed) {
  if (!name) return null;
  const points = series.get(name);
  if (!points?.length) return "The named time series is missing or has no readable samples: " + name;
  let previous = -Infinity;
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || (!signed && y < 0)) return "The time series has nonfinite or disallowed negative values: " + name;
    if (x <= previous) return "The time series must have strictly increasing times: " + name;
    previous = x;
  }
  return null;
}
/**
 * A species term's units, kind and value (GTA termError). Only a temperature concentration may be negative: the
 * desktop's catalog and the engine's source rule (GwSourceResolver.cpp), unlike initial quality's water age.
 */
function termError(s, term) {
  const meta = s.species.find((x) => x.id === term.species);
  if (!meta) return "The groundwater species is unavailable: " + term.species;
  if (term.kind !== "CONC" && term.kind !== "MASS") return "A source species term must be CONC or MASS.";
  if (term.kind === "MASS" && !meta.massUnits) return "Mass-rate units are not established for " + term.species + ". Use a supported concentration term.";
  if (term.kind === "CONC" && !meta.units) return "Concentration units are not established for " + term.species + ".";
  const signed = term.kind === "CONC" && meta.id === "__TEMPERATURE__";
  if (!Number.isFinite(term.value) || (!signed && term.value < 0)) return "A species term has a nonfinite or disallowed negative value.";
  return seriesError(s.series, term.series, signed);
}
/** A cell source: in range, named, finite signed flow and a scale ≥ 0, a usable flow series, one term per species (GTA sourceError). */
function sourceError(s, row) {
  if (row.scope !== "CELL" || !(row.cell >= 0 && row.cell < s.tags.length) || !row.name || !Number.isFinite(row.flow) || !Number.isFinite(row.scale) || row.scale < 0) return "Invalid cell source, flow or scale.";
  const error = seriesError(s.series, row.series, true);
  if (error) return error;
  const names = new Set();
  for (const term of row.terms) {
    if (names.has(term.species)) return "Each source may have only one term per species.";
    names.add(term.species);
    const e = termError(s, term);
    if (e) return e;
  }
  return null;
}
/**
 * A name not yet used. The engine matches names exactly; the workbench's source table refuses two names that
 * differ only in case, so the clash test ignores case here (the desktop's is exact).
 */
function unique(names, base) {
  let name = base;
  for (let n = 2; names.has(name.toUpperCase()); n++) name = base + "_" + n;
  names.add(name.toUpperCase());
  return name;
}

/** A feature field as a number, as the desktop's fieldNumber: a number as it is, text trimmed and parsed; else not ok. */
function fieldNumber(v) {
  if (typeof v === "number") return { ok: true, v };
  if (typeof v === "boolean") return { ok: true, v: v ? 1 : 0 };
  if (typeof v !== "string") return { ok: false, v: NaN };
  const t = v.trim();
  if (!t || /^[+-]?0[xXbBoO]/.test(t) || Number.isNaN(Number(t))) return { ok: false, v: NaN };
  return { ok: true, v: Number(t) };
}
/** The cell an `XY x y` source resolves to: the nearest cell centroid by the engine's arithmetic (SA nearestCellCentroid). */
function nearestCentroid(rings, [px, py]) {
  let best = -1,
    bestD2 = 0;
  rings.forEach((p, c) => {
    let x, y;
    if (p.length === 3) [x, y] = [(p[0][0] + p[1][0] + p[2][0]) / 3, (p[0][1] + p[1][1] + p[2][1]) / 3];
    else {
      const a1 = Math.abs(0.5 * ((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]))),
        a2 = Math.abs(0.5 * ((p[2][0] - p[0][0]) * (p[3][1] - p[0][1]) - (p[3][0] - p[0][0]) * (p[2][1] - p[0][1]))),
        area = a1 + a2;
      if (area > 0) {
        x = (a1 * ((p[0][0] + p[1][0] + p[2][0]) / 3) + a2 * ((p[0][0] + p[2][0] + p[3][0]) / 3)) / area;
        y = (a1 * ((p[0][1] + p[1][1] + p[2][1]) / 3) + a2 * ((p[0][1] + p[2][1] + p[3][1]) / 3)) / area;
      } else [x, y] = [0.25 * (p[0][0] + p[1][0] + p[2][0] + p[3][0]), 0.25 * (p[0][1] + p[1][1] + p[2][1] + p[3][1])];
    }
    const d2 = (x - px) * (x - px) + (y - py) * (y - py);
    if (best < 0 || d2 < bestD2) [best, bestD2] = [c, d2];
  });
  return best;
}
/**
 * A point layer's features as sources (SA samplePointSources): {pointLayer: false} for any other layer; else
 * {features: [{fid, problem, name, flow, termValues, cell, xyCell, sharedEdge, xy}]} or {error}. Points are in
 * model coordinates already (the workbench places layers when it loads them).
 */
function samplePoints(session, layer, o, scope, termFields) {
  const features = layer.features ?? [];
  if (!features.length || !features.every((f) => !f.parts.lines.length && !f.parts.polygons.length)) return { pointLayer: false };
  const has = (name) => (layer.fields ?? []).some((f) => f.name === name);
  const flowField = String(o.field ?? "").trim(),
    nameField = String(o.pointName ?? "").trim();
  if (!has(flowField)) return { error: 'Flow field "' + flowField + '" is not in the point layer.' };
  if (nameField && !has(nameField)) return { error: 'Name field "' + nameField + '" is not in the point layer.' };
  for (const field of termFields) if (field && !has(field)) return { error: 'Species field "' + field + '" is not in the point layer.' };
  const n = session.cells.mannings.length,
    rings = Array.from({ length: n }, (_, c) => cellRing(session, c)),
    boxes = rings.map((r) => [Math.min(...r.map((p) => p[0])), Math.max(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[1]))]);
  const scale = Number(o.scale ?? 1),
    offset = Number(o.offset ?? 0),
    byXy = o.pointPlacement === "XY",
    out = [];
  for (const f of features) {
    const feature = { fid: f.id, problem: "", name: "", flow: NaN, termValues: [], cell: -1, xyCell: -1, sharedEdge: false, xy: null };
    if (f.parts.points.length !== 1) {
      feature.problem = "no single point geometry";
      out.push(feature);
      continue;
    }
    const [x, y] = f.parts.points[0];
    feature.xy = [x, y];
    const props = f.properties ?? {};
    if (nameField && props[nameField] !== null && props[nameField] !== undefined) feature.name = String(props[nameField]).trim();
    const flow = fieldNumber(props[flowField]);
    feature.flow = flow.v * scale + offset;
    if (!flow.ok || !Number.isFinite(feature.flow)) feature.problem = "flow field is not a number";
    for (const field of termFields) {
      let v = NaN;
      if (field) {
        const t = fieldNumber(props[field]);
        v = t.v;
        if (!t.ok || !Number.isFinite(v)) feature.problem = "a species field is not a number";
      }
      feature.termValues.push(v);
    }
    let containing = 0;
    for (let c = 0; c < n; c++) {
      const b = boxes[c];
      if (x < b[0] || x > b[1] || y < b[2] || y > b[3]) continue;
      if (!pointInPolygonOrEdge(x, y, [[...rings[c], rings[c][0]]])) continue;
      if (feature.cell < 0) feature.cell = c;
      containing++;
    }
    feature.sharedEdge = containing > 1;
    if (byXy) feature.xyCell = nearestCentroid(rings, feature.xy);
    const placed = byXy ? feature.xyCell : feature.cell;
    if (!feature.problem) {
      if (feature.cell < 0) feature.problem = "outside the mesh";
      else if (!scope.has(placed)) feature.problem = "outside the assignment scope (cell " + (placed + 1) + ")";
    }
    out.push(feature);
  }
  return { features: out };
}

/** Meters per projected-CRS unit from a proj4 definition (+to_meter, else +units; meters when neither). */
const unitMeters = { m: 1, km: 1000, dm: 0.1, cm: 0.01, mm: 0.001, kmi: 1852, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344, fath: 1.8288, ch: 20.1168, link: 0.201168, "us-in": 1 / 39.37, "us-ft": 1200 / 3937, "us-yd": 3600 / 3937, "us-ch": 79200 / 3937, "us-mi": 6336000 / 3937, "ind-yd": 0.91439523, "ind-ft": 0.30479841, "ind-ch": 20.11669506 };
function metersPerUnit(definition) {
  const to = /\+to_meter=(\S+)/.exec(definition);
  if (to) return Number(to[1]);
  const units = /\+units=(\S+)/.exec(definition);
  return units ? (unitMeters[units[1]] ?? NaN) : 1;
}
/**
 * Each scoped cell's integrated water flow (the desktop's flux mode): the cells convex, the raster and the model
 * in one projected EPSG CRS with linear units; then fluxCellFlows. Returns its result or {error}.
 */
async function fluxFlows(session, cells, rings, o) {
  for (let i = 0; i < cells.length; i++) if (!convexCell(rings[i])) return { error: "Cell " + (cells[i] + 1) + " needs a nondegenerate triangle or convex quadrilateral for flux integration." };
  if (!o.raster) return { error: "Choose a source file." };
  let raster;
  try {
    raster = await rasterOf(o.raster);
  } catch (e) {
    return { error: e.message || String(e) };
  }
  const band = Number(o.band);
  if (!(Number.isInteger(band) && band >= 1 && band <= raster.bands.length)) return { error: "The flux raster has no band " + o.band + "." };
  const parsed = parseCrs(o.place?.crs);
  const resolved = parsed && "epsg" in parsed && parsed.epsg === raster.epsg ? await resolveCrs(o.place.crs) : null;
  if (!resolved || /\+proj=longlat\b/.test(resolved.definition)) return { error: "Area integration requires the raster and mesh to share an equivalent projected CRS. Prepare the raster in the mesh CRS; geographic and different projections are unsupported." };
  const units = metersPerUnit(resolved.definition);
  if (!Number.isFinite(units) || units <= 0) return { error: "The projected CRS must declare valid linear units." };
  return fluxCellFlows(raster, band - 1, rings, { scale: Number(o.scale), offset: Number(o.offset), factor: densityFactors[o.densityUnits], complete: o.coverage !== "valid-area", squareMeters: units * units, cellIds: cells, text: display });
}

/**
 * Cell sources from per-cell values (GTA previewGroundwaterTransport, Source): every cell once with a finite
 * value (NaN preserved when asked) and an active aquifer; the prefix a usable name; a region total split by
 * cell area (SCALE); one TAG source for the total, its cells tagged; else one source per cell, skipping cells
 * that add no water and no MASS; a TAG source that would leave a tag strict rows use on no cell is refused.
 * Returns {sources (new rows), cells, skipped, retag} or {error}.
 */
function cellSources(s, cells, values, areas, r) {
  if (!cells.length || cells.length !== values.length) return { error: "Select cells and provide one value per cell." };
  const seen = new Set(),
    valid = [],
    skipped = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i],
      v = values[i];
    if (!(cell >= 0 && cell < s.tags.length) || seen.has(cell)) return { error: "A target cell is out of range or repeated." };
    seen.add(cell);
    if (Number.isNaN(v) && r.skipNoData) {
      skipped.push(cell);
      continue;
    }
    if (!Number.isFinite(v)) return { error: "A target value is nonfinite. Select an explicit NoData policy." };
    if (!s.active[cell]) return { error: "A selected cell has no active authored aquifer. Define aquifer properties before assigning transport." };
    valid.push(i);
  }
  if (!valid.length) return { error: "No target cells have usable source values." };
  if (!validName(r.prefix)) return { error: "Use a nonempty source name without whitespace, quotes or section delimiters (maximum 60 characters)." };
  let area = 0;
  if (r.total) {
    for (const i of valid) {
      if (!Number.isFinite(areas[i]) || areas[i] <= 0 || values[i] !== values[valid[0]]) return { error: "Region-total sources require a single total flow and positive finite cell areas." };
      area += areas[i];
    }
    if (!Number.isFinite(area) || area <= 0) return { error: "The selected total area is not finite and positive." };
  }
  const common = { name: r.prefix, scope: "CELL", tag: "", cell: cells[valid[0]], flow: values[valid[0]], scale: 1, series: r.flowSeries, terms: r.terms, byXy: false, x: 0, y: 0 };
  const commonError = sourceError(s, common);
  if (commonError) return { error: commonError };
  const nonzero = (name) => (s.series.get(name) ?? []).some(([, y]) => y !== 0);
  const massNonzero = r.terms.some((t) => t.kind === "MASS" && (t.series ? nonzero(t.series) : t.value !== 0)),
    flowSeriesNonzero = !!r.flowSeries && nonzero(r.flowSeries),
    addsNothing = (flow) => !massNonzero && (r.flowSeries ? !flowSeriesNonzero : flow === 0);
  const names = new Set(s.sources.map((x) => x.name.toUpperCase()));
  if (r.tag) {
    // One TAG source carries the total; the engine area-weights it over the tag's active cells.
    if (!r.total) return { error: "A TAG source carries one total flow; choose the total across selected cells." };
    if (!validName(r.tag)) return { error: "Use a tag without whitespace, quotes or section delimiters (maximum 60 characters)." };
    const scope = new Set(valid.map((i) => cells[i])),
      leaving = [];
    let outside = 0;
    s.tags.forEach((old, c) => {
      if (old === r.tag && !scope.has(c)) outside++;
      else if (scope.has(c) && old && old !== r.tag && !leaving.includes(old)) leaving.push(old);
    });
    if (outside) return { error: "Tag " + r.tag + " is also carried by " + outside + " cell(s) outside the selection; the TAG source would reach them too. Choose a new tag." };
    if (leaving.length && !r.allowRetag) return { error: "Selected cells carry other tags (" + leaving.join(", ") + "). Allow retagging to move them, or write CELL rows." };
    const orphan = orphanedTagReason(s.tags, [...scope], r.tag, r.tagUsage);
    if (orphan) return { error: "One TAG source cannot be written: " + orphan + "." };
    const after = s.tags.map((old, c) => (scope.has(c) ? r.tag : old)),
      active = activeCells(s.aquifers, after);
    for (const c of scope) if (!active[c]) return { error: "Retagging would leave a selected cell without an active aquifer." };
    if (addsNothing(common.flow)) return { error: "The source adds no water or species mass." };
    const row = { ...common, name: unique(names, r.prefix), scope: "TAG", tag: r.tag, cell: -1 };
    return { sources: [row], cells: valid.map((i) => cells[i]), skipped, retag: s.tags.flatMap((old, c) => (after[c] !== old ? [[c, old, after[c]]] : [])) };
  }
  const sources = [],
    changed = [];
  for (const i of valid) {
    if (addsNothing(values[i])) continue;
    sources.push({ ...common, name: unique(names, r.prefix + "_cell_" + (cells[i] + 1)), cell: cells[i], flow: values[i], scale: r.total ? areas[i] / area : 1 });
    changed.push(cells[i]);
  }
  return { sources, cells: changed, skipped, retag: [] };
}
/** Point sources (GTA previewGroundwaterTransport, PointSources): each in a cell with an active aquifer, a usable unique name, a checked source. */
function pointSources(s, points, flowSeries) {
  if (!points.length) return { error: "No point features fall in the assignment scope." };
  if (flowSeries) return { error: "Point sources take their flow from a feature field; choose a constant flow." };
  const names = new Set(s.sources.map((x) => x.name.toUpperCase())),
    sources = [],
    cells = [];
  for (const point of points) {
    const row = { ...point, scope: "CELL", tag: "", scale: 1, series: "" };
    if (!row.byXy) [row.x, row.y] = [0, 0]; // the engine reports no coordinates for a CELL row
    if (!(row.cell >= 0 && row.cell < s.tags.length) || !s.active[row.cell]) return { error: "Point source " + row.name + " lies in cell " + (row.cell + 1) + ", which has no active authored aquifer." };
    let base = row.name.replace(/[\s";[\]]/g, "_");
    base = base ? base.slice(0, 54) : "Point";
    row.name = unique(names, base);
    const error = sourceError(s, row);
    if (error) return { error: "Point source " + row.name + ": " + error };
    sources.push(row);
    cells.push(row.cell);
  }
  return { sources, cells, skipped: [], retag: [] };
}

/** A new source as the workbench's source table writes it (gw-sources.mjs readGwSources rows). */
const tableRow = (r) => ({
  name: r.name,
  scope: r.byXy ? "XY" : r.scope,
  target: r.scope === "TAG" ? r.tag : r.scope === "CELL" && !r.byXy ? String(r.cell + 1) : "",
  x: r.byXy ? r.x : "",
  y: r.byXy ? r.y : "",
  cell: null,
  flow: r.series ? "" : r.flow,
  series: r.series,
  scale: r.scale,
  terms: r.terms.map((t) => ({ species: t.species, kind: t.kind, value: t.series ? "" : t.value, series: t.series })),
});

/**
 * The sources' plan, as the desktop's FLOW preview: `o` = {scope, route ("manual" | "vector" | "raster"), value,
 * vector, field (flow), raster, band, place, rasterMeaning ("cell-rate" | "flux-density"), densityUnits, coverage
 * ("complete" | "valid-area"), scale, offset, skipNoData, strategy ("AUTO" | "CELL" | "TAG"), tag, allowRetag,
 * sourceName (the prefix), distribution ("cell" | "total"), flowSeries, pointPlacement ("CELL" | "XY"), pointName,
 * terms [{species, kind, value, series, field}]}. Returns {kind: "sources", cells, rows (the first 500: cell,
 * before, after), skipped, summary (the status after "Preview: …"), retag, after (every source as the table
 * writes it), changed} or {error}.
 */
export async function sourceAssignPlan(session, o) {
  const lock = groundwaterLock(session);
  if (lock) return { error: lock };
  const flux = o.route === "raster" && o.rasterMeaning === "flux-density";
  if (flux && !densityFactors[o.densityUnits]) return { error: "Choose explicit water flux density units before preview." };
  const s = gwSnapshot(session);
  if (s.error) return s;
  s.series = timeSeries(session);
  s.sources = readGwSources(session);
  const scope = resolveScope(session, o.scope);
  if (scope.error) return scope;
  const cells = scope.cells,
    rings = cells.map((i) => cellRing(session, i)),
    areas = rings.map(polygonArea);
  const total = o.distribution === "total",
    flowSeries = String(o.flowSeries ?? "");
  if (o.route !== "manual" && (total || flowSeries)) return { error: "Region-total or time-series flow requires the manual input method. Use per-cell distribution with raster density integration; it already computes each cell’s m³/s without further area weighting." };
  const terms = [];
  for (const t of o.terms ?? []) {
    const v = t.value === "" || t.value === null || t.value === undefined ? NaN : Number(t.value);
    if (!Number.isFinite(v)) return { error: "Enter a finite constant for each species term." };
    terms.push({ species: String(t.species ?? ""), kind: t.kind, value: v, series: String(t.series ?? "") });
  }
  let tag = "";
  if (o.strategy === "TAG") {
    tag = String(o.tag ?? "").trim();
    for (let n = 1; !tag; n++) if (!s.tags.includes("SOURCE_" + n)) tag = "SOURCE_" + n;
  }
  const prefix = String(o.sourceName ?? "").trim(),
    notes = [],
    unmatched = [];
  let values = null,
    fluxResult = null,
    plan;
  // Sampling: a point layer adds one source per point; else per-cell values (or the flux integral).
  if (o.route === "vector" && o.vector) {
    const termFields = (o.terms ?? []).map((t) => String(t.field ?? "").trim());
    const sample = samplePoints(session, o.vector, o, new Set(cells), termFields);
    if (sample.error) return sample;
    if (sample.pointLayer !== false) {
      const points = [],
        byXy = o.pointPlacement === "XY";
      for (const f of sample.features) {
        if (f.problem) {
          unmatched.push("feature " + f.fid + ": " + f.problem);
          continue;
        }
        points.push({
          name: f.name || (prefix || "Assigned") + "_pt" + f.fid,
          cell: byXy ? f.xyCell : f.cell,
          flow: f.flow,
          byXy,
          x: f.xy[0],
          y: f.xy[1],
          terms: terms.map((t, k) => (Number.isNaN(f.termValues[k]) ? t : { ...t, value: f.termValues[k] })),
        });
        if (f.sharedEdge) notes.push("Feature " + f.fid + " lies on a shared cell edge; it is placed in cell " + (f.cell + 1) + ".");
        if (byXy && f.xyCell !== f.cell) notes.push("Feature " + f.fid + " lies in cell " + (f.cell + 1) + "; its XY row resolves to the nearest centroid, cell " + (f.xyCell + 1) + ".");
      }
      plan = pointSources(s, points, flowSeries);
    }
  }
  if (!plan) {
    if (flux) {
      fluxResult = await fluxFlows(session, cells, rings, o);
      if (fluxResult.error) return fluxResult;
      values = fluxResult.flows;
    } else {
      const source = await sourceValues(session, cells, { ...o, sampling: "centroid" }); // FLOW: per-cell rates at the centroid
      if (source.error) return source;
      values = source.values;
    }
    plan = cellSources(s, cells, values, areas, { prefix, total, flowSeries, terms, tag, allowRetag: !!o.allowRetag, tagUsage: tag ? tagReferences(session) : new Map(), skipNoData: flux ? o.coverage === "valid-area" : !!o.skipNoData });
  }
  if (plan.error) return plan;
  // The preview table: each changed cell's new sources (DLG finishPreview).
  const texts = new Map(),
    add = (cell, text) => texts.set(cell, [...(texts.get(cell) ?? []), text]);
  for (const r of plan.sources) {
    const flow = (r.series || display(r.flow)) + " × " + display(r.scale);
    if (r.scope === "TAG") for (const c of plan.cells) add(c, "TAG " + r.tag + " source " + r.name + ": " + flow + " m³/s total, area-weighted");
    else if (!values) add(r.cell, r.name + (r.byXy ? " (XY)" : "") + ": " + flow + " m³/s");
    else add(r.cell, flow);
  }
  const at = new Map(cells.map((c, i) => [c, i]));
  const rows = plan.cells.slice(0, PREVIEW_ROWS).map((cell) => {
    let after = (texts.get(cell) ?? []).join("; ");
    if (fluxResult && at.has(cell)) after += " m³/s; " + display(fluxResult.validAreas[at.get(cell)]) + " m² valid, " + display(fluxResult.uncoveredAreas[at.get(cell)]) + " m² uncovered";
    return { cell: cell + 1, before: "Preserved / checked upsert", after };
  });
  // The totals (DLG finishPreview).
  let flowSum = 0,
    series = false;
  const mass = new Map();
  for (const r of plan.sources) {
    flowSum += r.flow * r.scale;
    series ||= !!r.series;
    for (const t of r.terms)
      if (t.kind === "MASS") {
        mass.set(t.species, (mass.get(t.species) ?? 0) + t.value * r.scale);
        series ||= !!t.series;
      }
  }
  let summary = series ? " Flow series and area scales are preserved; no single instantaneous total is implied." : " Total authored constant flow: " + display(flowSum) + " m³/s.";
  if (!series) for (const [sp, m] of [...mass].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) summary += " Total " + sp + " MASS rate: " + display(m) + " (species mass units per second).";
  if (values && values.length && !series && plan.sources.length && total) {
    const requested = values[0];
    summary += Math.abs(flowSum - requested) <= 1e-12 * Math.max(1, Math.abs(requested)) ? " The split sums to the requested total." : " Warning: the split sums to " + display(flowSum) + ", not the requested " + display(requested) + ".";
  }
  if (unmatched.length) summary += " " + unmatched.length + " point feature(s) not assigned: " + unmatched.slice(0, 10).join("; ") + (unmatched.length > 10 ? "; …" : "") + ".";
  if (plan.retag.length) summary += " " + plan.retag.length + " cell(s) are tagged for the TAG source.";
  if (fluxResult) summary += " Raster coverage: " + display(fluxResult.validArea) + " m² valid, " + display(fluxResult.uncoveredArea) + " m² uncovered; " + fluxResult.partialCells + " partial cells. Integrated water flow: " + display(fluxResult.totalFlow) + " m³/s.";
  if (notes.length) summary += " " + notes.join(" ");
  return { kind: "sources", cells: plan.cells, rows, skipped: plan.skipped, summary, retag: plan.retag, after: [...s.sources, ...plan.sources.map(tableRow)], changed: plan.sources.length > 0 };
}

/** Write the plan: the tags, then every source (one edit); a refused write puts the sources and tags back. */
export async function assignSources(session, o) {
  const plan = await sourceAssignPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.changed) throw new Error("Nothing changes: no cell adds water or species mass.");
  const before = { sources: readGwSources(session), tags: plan.retag.map(([cell, from]) => [cell, from]) };
  try {
    for (const [cell, , to] of plan.retag) session.setCell("cell.tag", cell, to);
    setGwSources(session, plan.after);
  } catch (e) {
    restoreSources(session, before);
    throw new Error((e.message || String(e)) + " The previous sources and tags were restored.");
  }
  return { before, changed: plan.after.length - before.sources.length };
}

/** Put the sources and the tags back (the `before` of assignSources). */
export function restoreSources(session, before) {
  for (const [cell, tag] of before.tags) session.setCell("cell.tag", cell, tag);
  setGwSources(session, before.sources);
}
