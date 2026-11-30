/**
 * Assign spatial values (interaction phase R3a), as the desktop's groundwaterassigndialog.cpp with
 * groundwaterassignment.cpp: the scope (selected cells, the invoking cell, all cells, a mesh tag
 * compared exactly, 1-based cell numbers, a POLYGON in model coordinates — cells whose area centroid
 * is inside it or on its boundary), each cell's value from a manual constant, a feature layer's numeric
 * field (the polygon under the centroid, a second one refusing, or the polygons' area-weighted mean) or
 * a raster band (bilinear at the centroid, or the exact pixel ∩ cell area mean, which needs the raster in
 * the model's projected CRS), scaled and offset; then the aquifer properties of [2D_AQUIFER]: each
 * cell's effective row (CELL, then its TAG, then *), a copy of it appended as the cell's own row with
 * the property replaced (unchanged cells skipped), or one TAG row for cells that share a record and a
 * value (tagging them). Runs in the editing session; refusals are the desktop's words.
 */
import { placement, parseCrs, resolveCrs } from "./crs.mjs";
import { openRaster, modelToRaster, pixelOf, bilinearAt, zonalCellAreas } from "./rasters.mjs";
import { vectorCellValues, vectorCellShares, cellCentroid } from "./vector-sample.mjs";
import { inPolygon } from "./features.mjs";
import { readScopedRows, setScopedRows, surfaceSpecies, gwSpecies } from "./surface-sections.mjs";
import { readGwSources } from "./gw-sources.mjs";

/** The desktop's aquifer targets (groundwaterassignment.cpp aquiferTargets): key, label, unit kind, range. */
export const aquiferTargets = [
  { key: "KS", label: "Saturated conductivity", unit: "rate", min: 0, max: Infinity, minExclusive: true },
  { key: "ZS", label: "Aquifer thickness", unit: "length", min: 0, max: Infinity, minExclusive: true },
  { key: "THETA_S", label: "Porosity", unit: "fraction", min: 0, max: 1, minExclusive: true },
  { key: "THETA_R", label: "Residual water content", unit: "fraction", min: 0, max: 1 },
  { key: "ALPHA", label: "Sorptive number", unit: "inverse-length", min: 0, max: Infinity, minExclusive: true },
  { key: "HG0", label: "Initial saturated depth", unit: "length", min: 0, max: Infinity },
  { key: "C_LOSS", label: "Deep-loss coefficient", unit: "rate", min: 0, max: Infinity },
  { key: "PSI_B", label: "Air-entry head", unit: "length", min: 0, max: Infinity },
  { key: "LAMBDA", label: "Brooks–Corey shape", unit: "dimensionless", min: 0, max: Infinity, minExclusive: true },
  { key: "N", label: "Van Genuchten n", unit: "dimensionless", min: 1, max: Infinity, minExclusive: true },
  { key: "L", label: "Mualem exponent", unit: "dimensionless", min: -Infinity, max: Infinity },
];
/** The optional row properties a snapshot carries (and a copied row writes back). */
const properties = ["PSI_B", "LAMBDA", "N", "L", "C_LOSS", "HG0", "SOIL_CHAR", "CLOSURE", "M_LAYERS"];
const PREVIEW_ROWS = 500;

/** The target's unit text, as the desktop's: "Units: …. Values are authored in project units; …", or the surface-quality rows' texts. */
export function unitText(session, key) {
  const us = session.unitSystem !== "SI";
  if (key === "SQ_COVERAGE") return "Percent of the cell's area per land use (0–100; a cell's percents add to at most 100). Polygon and raster sources give each class's share of the cell's area; the class lookup maps class values to land uses.";
  if (key === "SQ_LOADING") return "Initial buildup: " + (us ? "lb/ac" : "kg/ha") + " (project units), divided among the cell's covered land uses.";
  if (key === "SQ_CURB") return "Curb length: " + (us ? "ft" : "m") + " (project length units).";
  if (key === "SQ_INITIAL") return "Initial concentration in the species' units (water age in hours, temperature in °C) in water standing on the cell at the start. This sets an initial value, not a sustained load.";
  const t = aquiferTargets.find((x) => x.key === key);
  if (!t) return "";
  const len = session.unitSystem === "SI" ? "m" : "ft",
    unit = { length: len, rate: session.unitSystem === "SI" ? "mm/hr" : "in/hr", "inverse-length": "1/" + len }[t.unit] ?? t.unit;
  return "Units: " + unit + ". Values are authored in project units; source units are not inferred or converted.";
}

/** Why 2D groundwater cannot be edited, or null (the desktop's processLockReason, the workbench's card names). */
export function groundwaterLock(session) {
  return String(session.solver.options.ext.get("GROUNDWATER") || "").trim().toUpperCase() === "NO" ? "2D groundwater is off. Set Subsurface on the 2D options' Groundwater card to Automatic or On to edit it." : null;
}

// ---- Scope ----------------------------------------------------------------------------------------
/** POLYGON WKT → {rings} (outer first, then holes; each closed), or {error} in the desktop's words. */
export function parsePolygonWkt(text) {
  const bad = { error: "Enter valid polygon WKT in the mesh CRS." },
    invalid = { error: "The scope must be a valid nonempty polygon; holes are allowed." };
  const m = /^\s*([A-Za-z]+)\s*(?:(Z|M|ZM)\s*)?(.*)$/is.exec(String(text ?? ""));
  if (!m) return bad;
  const kind = m[1].toUpperCase(),
    body = m[3].trim();
  if (!["POLYGON", "MULTIPOLYGON", "POINT", "LINESTRING", "MULTIPOINT", "MULTILINESTRING", "GEOMETRYCOLLECTION"].includes(kind)) return bad;
  if (/^EMPTY$/i.test(body)) return invalid;
  if (kind !== "POLYGON") return /^\(.*\)$/s.test(body) ? invalid : bad;
  const inner = /^\((.*)\)$/s.exec(body);
  if (!inner) return bad;
  const ringTexts = [...inner[1].matchAll(/\(([^()]*)\)/g)].map((x) => x[1]);
  if (!ringTexts.length || inner[1].replace(/\([^()]*\)/g, "").replace(/[\s,]/g, "") !== "") return bad;
  const rings = [];
  for (const r of ringTexts) {
    const pts = r.split(",").map((p) => p.trim().split(/\s+/).map(Number));
    if (pts.some((p) => p.length < 2 || p.length > 4 || p.some((v) => !Number.isFinite(v)))) return bad;
    rings.push(pts.map((p) => [p[0], p[1]]));
  }
  // Validity, as OGR IsValid for the cases a typed polygon meets: closed rings of 4+ points with area, no
  // ring crossing itself or another, every hole inside the outer ring.
  for (const ring of rings) {
    const [a, b] = [ring[0], ring[ring.length - 1]];
    if (ring.length < 4 || a[0] !== b[0] || a[1] !== b[1]) return invalid;
    if (!(Math.abs(ringArea(ring)) > 0)) return invalid;
  }
  const segs = rings.flatMap((ring, r) => ring.slice(0, -1).map((p, i) => ({ r, i, n: ring.length - 1, a: p, b: ring[i + 1] })));
  for (let x = 0; x < segs.length; x++)
    for (let y = x + 1; y < segs.length; y++) {
      const s = segs[x],
        t = segs[y];
      const adjacent = s.r === t.r && (Math.abs(s.i - t.i) === 1 || Math.abs(s.i - t.i) === s.n - 1);
      if (!adjacent && segmentsTouch(s.a, s.b, t.a, t.b)) return invalid;
    }
  for (const hole of rings.slice(1)) if (!inPolygon(hole[0][0], hole[0][1], [rings[0]])) return invalid;
  return { rings };
}
const ringArea = (ring) => ring.slice(0, -1).reduce((s, p, i) => s + p[0] * ring[i + 1][1] - ring[i + 1][0] * p[1], 0) / 2;
const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const within = (a, b, p) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
function segmentsTouch(a, b, c, d) {
  const o1 = orient(a, b, c),
    o2 = orient(a, b, d),
    o3 = orient(c, d, a),
    o4 = orient(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && within(a, b, c)) || (o2 === 0 && within(a, b, d)) || (o3 === 0 && within(c, d, a)) || (o4 === 0 && within(c, d, b));
}
/** OGR Intersects for a point: inside (even-odd over the rings) or on a ring's edge. */
export function pointInPolygonOrEdge(x, y, rings) {
  for (const ring of rings) for (let i = 0; i + 1 < ring.length; i++) if (orient(ring[i], ring[i + 1], [x, y]) === 0 && within(ring[i], ring[i + 1], [x, y])) return true;
  return inPolygon(x, y, rings);
}

/** A cell's corners in model coordinates. */
export const cellRing = (session, i) => session.cells.verts[i].map((v) => [session.cells.vx[v], session.cells.vy[v]]);

/**
 * The scope's cells (0-based, sorted), as the desktop's scope(): `scope` = {mode: "selected" | "invoking" |
 * "all" | "tag" | "cells" | "wkt", cells (selected or invoking), text}. Returns {cells} or {error}.
 */
export function resolveScope(session, scope) {
  const n = session.cells?.mannings?.length ?? 0;
  if (!n) return { error: "No mesh." };
  const chosen = new Set();
  const mode = scope?.mode;
  if (mode === "selected" || mode === "invoking") for (const c of scope.cells || []) chosen.add(Number(c));
  else if (mode === "all") for (let i = 0; i < n; i++) chosen.add(i);
  else if (mode === "tag") {
    const tag = String(scope.text ?? ""); // exactly, as the engine and the desktop: a blank text is the untagged cells
    session.cells.tag.forEach((t, i) => (String(t ?? "") === tag ? chosen.add(i) : null));
  } else if (mode === "cells") {
    for (const part of String(scope.text ?? "").split(",")) {
      if (!part.trim()) continue;
      if (!/^\+?\d+$/.test(part.trim()) || Number(part.trim()) < 1) return { error: "Enter 1-based cell numbers separated by commas." };
      chosen.add(Number(part.trim()) - 1);
    }
  } else if (mode === "wkt") {
    const poly = parsePolygonWkt(scope.text);
    if (poly.error) return poly;
    for (let i = 0; i < n; i++) {
      const [x, y] = cellCentroid(cellRing(session, i));
      if (pointInPolygonOrEdge(x, y, poly.rings)) chosen.add(i);
    }
  } else return { error: "Choose a scope." };
  const cells = [];
  for (const c of chosen) {
    if (!(Number.isInteger(c) && c >= 0 && c < n)) return { error: "A selected cell no longer exists." };
    cells.push(c);
  }
  cells.sort((a, b) => a - b);
  return cells.length ? { cells } : { error: "No mesh cells are in scope." };
}

// ---- Source values --------------------------------------------------------------------------------
let cache = null;
export async function rasterOf({ name, bytes }) {
  if (cache?.name === name && cache.size === bytes.byteLength) return cache.raster;
  const raster = await openRaster(name, bytes);
  cache = { name, size: bytes.byteLength, raster };
  return raster;
}
/** Whether the model's CRS is the raster's projected EPSG code (the desktop's "equivalent projected CRS"). */
async function sameProjectedCrs(place, epsg) {
  const parsed = parseCrs(place?.crs);
  if (!parsed || !("epsg" in parsed) || parsed.epsg !== epsg) return false;
  const resolved = await resolveCrs(place.crs);
  return !!resolved && !/\+proj=longlat\b/.test(resolved.definition);
}

/**
 * Each scoped cell's value (NaN for none): `o.route` "manual" (o.value), "vector" (o.vector {name,
 * features in model coordinates, fields}, o.field) or "raster" (o.raster {name, bytes}, o.band 1-based,
 * o.place); o.sampling "centroid" | "area"; o.scale, o.offset (a source's). Returns {values} or {error}.
 */
export async function sourceValues(session, cells, o) {
  const rings = cells.map((i) => cellRing(session, i));
  if (o.route === "manual") {
    const v = Number(o.value);
    if (o.value === "" || o.value === null || !Number.isFinite(v)) return { error: "Enter a finite value." };
    return { values: cells.map(() => v) };
  }
  const scale = Number(o.scale ?? 1),
    offset = Number(o.offset ?? 0);
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) return { error: "Source scale and offset must be finite." };
  if (o.route === "vector") {
    const layer = o.vector;
    if (!layer) return { error: "Choose a source file." };
    if (!layer.fields.some((f) => f.name === o.field)) return { error: 'Field "' + (o.field ?? "") + '" is not in the source layer.' };
    const r = vectorCellValues(layer.features, o.field, true, rings, o.sampling === "area" ? "mean" : "centroid", { rejectOverlaps: true, cellIds: cells, sampleWithoutValues: true });
    if (r.error) return r;
    if (r.nonNumeric) return { error: "The source contains invalid numeric values; no assignment was prepared." };
    return { values: r.values.map((v) => (v === null ? NaN : v * scale + offset)) };
  }
  if (o.route !== "raster") return { error: "Choose an input method." };
  if (!o.raster) return { error: "Choose a source file." };
  let raster;
  try {
    raster = await rasterOf(o.raster);
  } catch (e) {
    return { error: e.message || String(e) };
  }
  const band = Number(o.band);
  if (!(Number.isInteger(band) && band >= 1 && band <= raster.bands.length)) return { error: "The raster has no band " + o.band + "." };
  if (o.sampling === "area") {
    if (!(await sameProjectedCrs(o.place, raster.epsg))) return { error: "Area integration requires the raster and mesh to share an equivalent projected CRS. Prepare the raster in the mesh CRS; geographic and different projections are unsupported." };
    const z = zonalCellAreas(raster, band - 1, rings, { scale, offset, cellIds: cells });
    if (z.error) return z;
    return { values: z.means.map((m, i) => (z.validAreas[i] > 0 && m !== null ? m : NaN)) };
  }
  let to;
  try {
    const model = await placement(o.place ?? {});
    if (!model) return { error: "A valid mesh CRS is required for spatial assignment." };
    to = await modelToRaster(raster, model);
  } catch (e) {
    return { error: e.message || String(e) };
  }
  return {
    values: rings.map((ring) => {
      const v = bilinearAt(raster, band - 1, ...pixelOf(raster, ...to(...cellCentroid(ring))));
      return v === null ? NaN : v * scale + offset;
    }),
  };
}

// ---- Aquifer properties -------------------------------------------------------------------------
/** Every [2D_AQUIFER] row with its optional properties, as the desktop's readAquiferSnapshot; or {error}. */
export function aquiferSnapshot(session) {
  const g = session.solver.surface2d.groundwater;
  const rows = [];
  const list = g.rows;
  for (let i = 0; i < list.length; i++) {
    const r = { ...list[i], optional: {} };
    for (const k of properties) r.optional[k] = g.rowProperty(i, k);
    for (const k of ["SOIL_CHAR_SET", "CLOSURE_SET"])
      try {
        r.optional[k] = g.rowProperty(i, k);
      } catch {
        return { error: "This engine cannot preserve aquifer inheritance; update the engine before assigning properties." };
      }
    rows.push(r);
  }
  return { rows };
}
const valueOf = (r, key) => ({ KS: r.ks, ZS: r.zs, THETA_S: r.thetaS, THETA_R: r.thetaR, ALPHA: r.alpha })[key] ?? r.optional[key] ?? NaN;
function withValue(r, key, v) {
  const out = { ...r, optional: { ...r.optional } };
  const base = { KS: "ks", ZS: "zs", THETA_S: "thetaS", THETA_R: "thetaR", ALPHA: "alpha" }[key];
  if (base) out[base] = v;
  else out.optional[key] = v;
  return out;
}
/** The desktop's row validation (groundwaterassignment.cpp validate). */
export function validateAquiferRow(r) {
  if (![r.ks, r.zs, r.thetaS, r.thetaR, r.alpha].every(Number.isFinite)) return "Aquifer values must be finite.";
  if (!Object.values(r.optional).every(Number.isFinite)) return "Aquifer optional values must be finite.";
  if (!(r.ks > 0 && r.zs > 0 && r.alpha > 0)) return "Conductivity, thickness and alpha must be positive.";
  if (!(r.thetaR >= 0 && r.thetaR < r.thetaS && r.thetaS <= 1)) return "Residual water content must be less than porosity, and porosity must not exceed 1.";
  const o = (k) => r.optional[k] ?? 0;
  if (o("PSI_B") < 0 || o("LAMBDA") <= 0 || o("N") <= 1 || o("C_LOSS") < 0) return "Invalid soil characteristic or deep-loss property.";
  if ((r.optional.HG0 ?? -1) > r.zs) return "Initial saturated depth exceeds aquifer thickness.";
  return null;
}
const sameRecord = (a, b) => a.scope === b.scope && a.tag === b.tag && a.cell === b.cell && a.ks === b.ks && a.zs === b.zs && a.thetaS === b.thetaS && a.thetaR === b.thetaR && a.alpha === b.alpha && properties.concat("SOIL_CHAR_SET", "CLOSURE_SET").every((k) => a.optional[k] === b.optional[k]);

/**
 * The aquifer assignment's plan, as the desktop's previewAquiferAssignment: `o` = {target, scope, route,
 * value, vector, field, raster, band, place, sampling, scale, offset, skipNoData, strategy ("CELL" |
 * "AUTO" | "TAG"), tag, allowRetag}. Returns {cells, rows (preview, the first 500: cell, before, after),
 * appended, retag ([cell, before, after]), skipped, notes, tagged} or {error}.
 */
export async function aquiferAssignPlan(session, o) {
  const lock = groundwaterLock(session);
  if (lock) return { error: lock };
  const target = aquiferTargets.find((t) => t.key === o.target);
  if (!target) return { error: "Unknown aquifer target." };
  const snap = aquiferSnapshot(session);
  if (snap.error) return snap;
  const scope = resolveScope(session, o.scope);
  if (scope.error) return scope;
  const source = await sourceValues(session, scope.cells, o);
  if (source.error) return source;
  const tags = session.cells.tag.map((t) => String(t ?? ""));
  let global = null;
  const byTag = new Map(),
    byCell = new Map();
  for (const row of snap.rows) {
    if (row.scope === 0) global = row;
    else if (row.scope === 1) byTag.set(row.tag, row);
    else if (row.scope === 2) byCell.set(row.cell, row);
  }
  const strategy = o.strategy === "TAG" || o.strategy === "AUTO" ? o.strategy : "CELL";
  const out = { cells: [], before: [], after: [], appended: [], skipped: [], notes: [], retag: [] };
  const assigned = [];
  for (let k = 0; k < scope.cells.length; k++) {
    const cell = scope.cells[k],
      v = source.values[k];
    if (Number.isNaN(v) && o.skipNoData) {
      out.skipped.push(cell);
      continue;
    }
    if (!Number.isFinite(v)) return { error: "Cell " + (cell + 1) + " has no finite source value; choose an explicit NoData policy." };
    if (v < target.min || v > target.max || (target.minExclusive && v === target.min)) return { error: "Cell " + (cell + 1) + " has an out-of-range " + target.label + " value." };
    const effective = byCell.get(cell) ?? byTag.get(tags[cell]) ?? global;
    if (!effective) return { error: "Cell " + (cell + 1) + " has no authored aquifer properties. Define an aquifer row first." };
    const old = valueOf(effective, target.key);
    if (strategy !== "CELL") assigned.push({ cell, effective, value: v });
    if (old === v) continue;
    const row = { ...withValue(effective, target.key, v), scope: 2, cell, tag: "" };
    const why = validateAquiferRow(row);
    if (why) return { error: "Cell " + (cell + 1) + ": " + why };
    out.appended.push(row);
    out.cells.push(cell);
    out.before.push(old);
    out.after.push(v);
  }
  if (strategy !== "CELL" && assigned.length) {
    // One TAG row is lossless only when every cell shares one effective record and gets one value, no
    // CELL row would hide it, and no unrelated tag is overwritten (the desktop's Phase 3b rule).
    const members = new Map();
    for (const t of tags) members.set(t, (members.get(t) ?? 0) + 1);
    let why = "",
      shared = true;
    const first = assigned[0];
    for (const a of assigned) {
      if (!sameRecord(a.effective, first.effective) || a.value !== first.value) why = "the cells differ in their aquifer record or assigned value";
      else if (byCell.has(a.cell)) why = "cell " + (a.cell + 1) + " has its own aquifer row, which a TAG row cannot override";
      shared = shared && tags[a.cell] === tags[first.cell];
      if (why) break;
    }
    let tag = String(o.tag ?? "").trim();
    if (!why && !tag) {
      const own = tags[first.cell];
      if (shared && own && members.get(own) === assigned.length) tag = own;
      for (let n = 1; !tag || (tag !== own && members.has(tag)); n++) tag = "AQUIFER_" + n;
    }
    let inside = 0;
    const leaving = [];
    for (const a of assigned) {
      if (tags[a.cell] === tag) inside++;
      else if (tags[a.cell] && !leaving.includes(tags[a.cell])) leaving.push(tags[a.cell]);
    }
    if (!why && (/[\s";[\]]/.test(tag) || tag.length > 60)) why = '"' + tag + '" is not a usable tag';
    if (!why && (members.get(tag) ?? 0) > inside) why = "tag " + tag + " is also carried by " + ((members.get(tag) ?? 0) - inside) + " cell(s) outside the assignment";
    if (!why && leaving.length && !o.allowRetag) why = "cells would be moved out of tag(s) " + leaving.join(", ") + ", whose rows they would stop inheriting";
    if (!why) why = orphanedTagReason(tags, assigned.map((a) => a.cell), tag, tagReferences(session));
    if (strategy === "TAG" && why) return { error: "One TAG row cannot be written: " + why + "." };
    if (strategy === "AUTO" && (why || assigned.length < 2)) out.notes.push("Automatic: one CELL override per cell, because " + (why || "only one cell is assigned") + ".");
    else {
      const row = { ...withValue(first.effective, target.key, first.value), scope: 1, tag, cell: -1 };
      const bad = validateAquiferRow(row);
      if (bad) return { error: bad };
      out.cells = assigned.map((a) => a.cell);
      out.before = assigned.map((a) => valueOf(a.effective, target.key));
      out.after = assigned.map((a) => a.value);
      out.appended = [row];
      out.retag = assigned.filter((a) => tags[a.cell] !== tag).map((a) => [a.cell, tags[a.cell], tag]);
      out.tagged = tag;
      out.notes.push("One TAG row for tag " + tag + "; " + (assigned.length - inside) + " cell(s) tagged for it.");
      if (leaving.length) out.notes.push("Cells leave tag(s) " + leaving.join(", ") + ".");
    }
  }
  out.rows = out.cells.slice(0, PREVIEW_ROWS).map((c, k) => ({ cell: c + 1, before: out.before[k], after: out.after[k] }));
  out.changes = out.appended.length;
  return out;
}

/** Append one row (it becomes row `i`) and its optional properties, as the desktop's writeRow (inheritance sentinels kept). */
function writeRow(g, r, i) {
  g.addRow({ scope: r.scope, tag: r.tag, cell: r.cell, ks: r.ks, zs: r.zs, thetaS: r.thetaS, thetaR: r.thetaR, alpha: r.alpha });
  for (const k of properties) {
    const v = r.optional[k];
    if ((k === "M_LAYERS" && v < 0) || (k === "SOIL_CHAR" && r.optional.SOIL_CHAR_SET === 0) || (k === "CLOSURE" && r.optional.CLOSURE_SET === 0)) continue;
    g.setRowProperty(i, k, v);
  }
}

/** Write the plan: the tags first, then the rows (one edit); a refused write puts every row and tag back. */
export async function assignAquifer(session, o) {
  const plan = await aquiferAssignPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.appended.length) throw new Error("Nothing changes: every cell already has this value.");
  const g = session.solver.surface2d.groundwater,
    before = { rows: g.rows.length, tags: plan.retag.map(([cell, from]) => [cell, from]) };
  try {
    for (const [cell, , to] of plan.retag) session.setCell("cell.tag", cell, to);
    plan.appended.forEach((r, k) => writeRow(g, r, before.rows + k));
  } catch {
    restoreAquifer(session, before);
    throw new Error("The engine refused an assignment. All appended rows and tags were rolled back.");
  }
  return { before, changed: plan.cells.length };
}

/** Put the rows and tags back (the `before` of assignAquifer). */
export function restoreAquifer(session, before) {
  const g = session.solver.surface2d.groundwater;
  for (let i = g.rows.length - 1; i >= before.rows; i--) g.removeRow(i);
  for (const [cell, tag] of before.tags) session.setCell("cell.tag", cell, tag);
}

// ---- Surface-quality rows (R3b) --------------------------------------------------------------------
/** The desktop's surface-quality targets (groundwaterassigndialog.cpp, Phase 3b): key, label, the table, its section, the TAG stem. */
export const surfaceTargets = [
  { key: "SQ_COVERAGE", label: "Land-use coverage [2D_COVERAGES]", table: "coverage", section: "[2D_COVERAGES]", stem: "COVERAGE" },
  { key: "SQ_LOADING", label: "Initial buildup [2D_LOADINGS]", table: "loading", section: "[2D_LOADINGS]", stem: "LOADING" },
  { key: "SQ_CURB", label: "Curb length [2D_CURB_LENGTH]", table: "curb", section: "[2D_CURB_LENGTH]", stem: "CURB" },
  { key: "SQ_INITIAL", label: "Surface initial concentration [2D_INITIAL_QUALITY]", table: "initQuality", section: "[2D_INITIAL_QUALITY]", stem: "SURFACE_IQ" },
];

/** The desktop's groundwater initial-quality target (R3c, groundwaterassigndialog.cpp INITIAL_QUALITY): its table, section and TAG stem. */
export const gwQualityTarget = { key: "INITIAL_QUALITY", label: "Initial species concentration", table: "gwInitialQuality", section: "[GW_INITIAL_QUALITY]", stem: "GW_IQ" };
const rowTargets = [...surfaceTargets, gwQualityTarget];

/** Why surface quality cannot be edited, or null (the desktop's processLockReason; the workbench's Simulation options row). */
export function qualityLock(session) {
  return /^YES$/i.test(String(session.solver.options.get("IGNORE_QUALITY") ?? "").trim()) ? "Water quality is off. Set IGNORE_QUALITY to NO under Simulation options to edit it." : null;
}

/**
 * A number as Qt writes it with 'g': `precision` significant digits (15: the desktop's displayNumber; 6:
 * QString::arg), or (null) the shortest round trip, choosing whichever of the fixed and exponent forms is
 * shorter (QString::number(v, 'g', QLocale::FloatingPointShortest); qlocale_tools.cpp resolveFormat).
 */
export function gText(v, precision = null) {
  if (Number.isNaN(v)) return "nan";
  if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
  if (v === 0) return Object.is(v, -0) ? "-0" : "0";
  const [m, ex] = (precision === null ? v.toExponential() : v.toExponential(precision - 1)).split("e");
  const e = Number(ex),
    decpt = e + 1,
    digits = m.replace("-", "").replace(".", "").replace(/0+$/, "") || "0",
    n = digits.length;
  // Shortest: the exponent form adds a separator, a sign and two digits; the decimal form pads zeros.
  const bias = 4 + (n <= decpt && n > 1 ? 1 : n === 1 && decpt <= 0 ? -1 : 0);
  const fixed = precision === null ? (decpt <= 0 ? 1 - decpt <= bias : decpt <= n || decpt <= n + bias) : e >= -4 && e < precision;
  const s = fixed
    ? decpt <= 0
      ? "0." + "0".repeat(-decpt) + digits
      : decpt >= digits.length
        ? digits + "0".repeat(decpt - digits.length)
        : digits.slice(0, decpt) + "." + digits.slice(decpt)
    : digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "") + "e" + (e < 0 ? "-" : "+") + String(Math.abs(e)).padStart(2, "0");
  return (v < 0 ? "-" : "") + s;
}
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
/** A map with its keys in QMap order (UTF-16 code units). */
const sorted = (map) => new Map([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const samePercents = (a, b) => !!a && !!b && a.size === b.size && [...a].every(([k, v]) => b.has(k) && b.get(k) === v);
/** "Urban 60 %, Grass 40 %" (the desktop's coverageText), or "(none)". */
const coverageText = (percents) => (percents.size ? [...sorted(percents)].map(([k, v]) => k + " " + gText(v) + " %").join(", ") : "(none)");
/** A polygon's area (open ring), as MeshKit cellSignedArea's magnitude. */
export const polygonArea = (ring) => Math.abs(ring.reduce((s, p, i) => s + p[0] * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * p[1], 0) / 2);
const validTagName = (tag) => tag.length <= 60 && /^[^\s";[\]]+$/.test(tag);

/**
 * "1=Urban, 2=Grass" → class → land use as the model spells it (the desktop's parseClassLookup: land uses
 * matched without case); blank text is an empty lookup (class values are land-use names). Returns {lookup} or {error}.
 */
export function parseClassLookup(text, landUses) {
  const lookup = new Map();
  for (const pair of String(text ?? "").split(",").filter((p) => p.length)) {
    const eq = pair.indexOf("="),
      key = pair.slice(0, Math.max(eq, 0)).trim(),
      use = pair.slice(eq + 1).trim();
    let canonical = "";
    for (const known of landUses) if (same(known, use)) canonical = known;
    if (eq <= 0 || !key || !canonical) return { error: 'Class lookup entry "' + pair.trim() + '" must read class=land use, with a land use from [LANDUSES].' };
    lookup.set(key, canonical);
  }
  return { lookup };
}
/**
 * Class area fractions (0..1 of the cell) → land-use percents (the desktop's sharesToPercents): through the
 * lookup, or (an empty lookup) each class read as a land-use name; `lost` is the fraction in classes that
 * name no land use.
 */
export function sharesToPercents(fractions, lookup, landUses) {
  const percents = new Map();
  let lost = 0;
  for (const [key, f] of sorted(fractions)) {
    let use = "";
    if (lookup.size) use = lookup.get(key) ?? "";
    else for (const known of landUses) if (same(known, key)) use = known;
    if (!use) {
      lost += f;
      continue;
    }
    percents.set(use, (percents.get(use) ?? 0) + 100 * f);
  }
  return { percents: sorted(percents), lost };
}

/** Each tag's sections whose TAG rows use it (the desktop's tagReferences, and the dialog's [2D_INFILTRATION_DEFAULTS]). */
export function tagReferences(session) {
  const refs = new Map();
  const add = (tag, section) => {
    if (!tag) return;
    const list = refs.get(tag) ?? [];
    if (!list.includes(section)) list.push(section);
    refs.set(tag, list);
  };
  const sf = session.solver.surface2d;
  try {
    for (const r of sf.groundwater.rows) if (r.scope === 1) add(r.tag, "[2D_AQUIFER]");
  } catch {
    // no aquifer rows to name
  }
  for (const [table, section] of [
    ["coverage", "[2D_COVERAGES]"],
    ["loading", "[2D_LOADINGS]"],
    ["curb", "[2D_CURB_LENGTH]"],
    ["initQuality", "[2D_INITIAL_QUALITY]"],
    ["gwParams", "[GW_TRANSPORT_PARAMS]"],
    ["gwSorption", "[GW_SORPTION]"],
    ["gwInitialQuality", "[GW_INITIAL_QUALITY]"],
    ["bedQuality", "[2D_INITIAL_BED_QUALITY]"],
  ])
    for (const r of readScopedRows(session, table)) if (r.scope === "TAG") add(r.target, section);
  for (const r of readGwSources(session)) if (r.scope === "TAG") add(r.target, "[GW_SOURCES]");
  for (const [tag] of sf.infiltration.defaults.entries()) if (tag !== "*") add(tag, "[2D_INFILTRATION_DEFAULTS]");
  return refs;
}

const gwTable = (t) => t.table === "gwInitialQuality";
/**
 * The sections whose TAG rows the engine refuses once no cell carries their tag: the groundwater ones stop the
 * deck from opening, the 2D quality ones stop a run (r3x/probe-orphan-tags*.log; SurfaceQuality2D.cpp,
 * SurfaceRouter2D.cpp, GwTransportSections.cpp resolveGwTransport). Loadings, curb length, aquifer and
 * infiltration-default TAG rows apply to nothing instead.
 */
export const strictTagSections = ["[2D_COVERAGES]", "[2D_INITIAL_QUALITY]", "[2D_INITIAL_BED_QUALITY]", "[GW_TRANSPORT_PARAMS]", "[GW_SORPTION]", "[GW_INITIAL_QUALITY]", "[GW_SOURCES]"];
/**
 * Why moving the `moved` cells (0-based) to `newTag` would leave a tag on no cell while rows in a strict section
 * still use it (`usage`: tag → sections, from tagReferences): "moving these cells would leave tag X on no cell, and
 * the engine refuses [S] rows whose tag no cell carries", tags in name order; "" when none.
 */
export function orphanedTagReason(tagsBefore, moved, newTag, usage) {
  const leaving = new Set(moved),
    kept = new Set(tagsBefore.filter((t, c) => !leaving.has(c)));
  const orphaned = [...new Set(moved.map((c) => tagsBefore[c]))].filter((t) => t && t !== newTag && !kept.has(t)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts = [];
  for (const t of orphaned) {
    const strict = (usage.get(t) ?? []).filter((s) => strictTagSections.includes(s));
    if (strict.length) parts.push("moving these cells would leave tag " + t + " on no cell, and the engine refuses " + strict.join(", ") + " rows whose tag no cell carries");
  }
  return parts.join("; ");
}

/** The table's rows as the row service reads them: scope, tag, cell (0-based), species, zone and layer (groundwater: SAT 0, UNSAT 1, LAYER 2 with its layer; else 0 and -1), value or land-use percents. */
const fromTable = (t) => (r) => ({
  scope: r.scope,
  tag: r.scope === "TAG" ? String(r.target) : "",
  cell: r.scope === "CELL" ? Number(r.target) - 1 : -1,
  name: named(t) ? String(r.values.species) : "",
  zone: gwTable(t) ? { SAT: 0, UNSAT: 1 }[r.values.zone] ?? 2 : 0,
  layer: gwTable(t) && /^LAYER /.test(r.values.zone) ? Number(r.values.zone.slice(6)) : -1,
  value: t.table === "coverage" ? null : Number(t.table === "curb" ? r.values.length : r.values.value),
  percents:
    t.table === "coverage"
      ? sorted(
          new Map(
            Object.entries(r.values)
              .filter(([, v]) => v !== "" && v !== null && v !== undefined)
              .map(([k, v]) => [k, Number(v)]),
          ),
        )
      : null,
});
const toTable = (t) => (r) => ({
  scope: r.scope,
  target: r.scope === "TAG" ? r.tag : r.scope === "CELL" ? String(r.cell + 1) : "",
  values:
    t.table === "coverage"
      ? Object.fromEntries(r.percents)
      : t.table === "curb"
        ? { length: r.value }
        : gwTable(t)
          ? { zone: r.zone === 0 ? "SAT" : r.zone === 1 ? "UNSAT" : "LAYER " + r.layer, species: r.name, value: r.value }
          : { species: r.name, value: r.value },
});
const named = (t) => t.table === "loading" || t.table === "initQuality" || gwTable(t);
/**
 * A row of the assigned key (any scope): species matched without case; groundwater rows of the zone and no
 * soil layer (the desktop's sameKey); every row when the section has no species.
 */
const sameKey = (t, row, name, zone = 0) => (!gwTable(t) || (row.zone === zone && row.layer === -1)) && (!named(t) || same(row.name, name));
/** The row a cell resolves to: its CELL row, else its tag's, else all cells' (the desktop's effectiveRow). */
function effectiveRow(rows, t, name, cell, tag, zone = 0) {
  let global = null,
    tagged = null;
  for (const row of rows) {
    if (!sameKey(t, row, name, zone)) continue;
    if (row.scope === "CELL" && row.cell === cell) return row;
    if (row.scope === "TAG" && tag && row.tag === tag && !tagged) tagged = row;
    if (row.scope === "GLOBAL" && !global) global = row;
  }
  return tagged ?? global;
}
const rowText = (t, row) => (!row ? "(none)" : t.table === "coverage" ? coverageText(row.percents) : gText(row.value));
const rowsKey = (rows) => JSON.stringify(rows.map((r) => [r.scope, r.tag, r.cell, r.name, r.zone, r.layer, r.value, r.percents ? [...r.percents] : null]));

/**
 * The desktop's previewRowAssignment (spatialassignment.cpp): per-cell values (or land-use percents) → the
 * section's next rows, CELL rows upserted per cell (cells already resolving to the value left alone) or
 * one TAG row (removing the CELL rows that would hide it, tagging the cells). `r` = {t, rows, tags, names,
 * landUses, cells, values, percents, skipNoData, name, zone (groundwater: 0 SAT, 1 UNSAT), strategy, tag,
 * allowRetag, tagUsage}.
 */
function previewRows(r) {
  const { t } = r,
    coverage = t.table === "coverage",
    notes = [];
  if (!r.cells.length || (coverage ? r.percents.length : r.values.length) !== r.cells.length) return { error: "Select cells and provide one value per cell." };
  let name = "";
  if (named(t)) {
    for (const known of r.names) if (same(known, r.name)) name = known;
    if (!name) return { error: "Choose a species from the model." };
  }
  if (gwTable(t) && r.zone !== 0 && r.zone !== 1) return { error: "Choose the saturated or unsaturated zone." };
  const zone = gwTable(t) ? r.zone : 0,
    signedValues = gwTable(t) && (name === "__TEMPERATURE__" || name === "__WATER_AGE__"); // the engine's sign rule
  const items = [],
    skipped = [],
    seen = new Set();
  for (let i = 0; i < r.cells.length; i++) {
    const cell = r.cells[i];
    if (!(cell >= 0 && cell < r.tags.length) || seen.has(cell)) return { error: "A target cell is out of range or repeated." };
    seen.add(cell);
    const item = { cell, value: coverage ? NaN : r.values[i], percents: new Map() };
    let noData = coverage ? !r.percents[i].size : Number.isNaN(item.value);
    if (coverage) {
      let sum = 0;
      for (const [key, v] of sorted(r.percents[i])) {
        let use = "";
        for (const known of r.landUses) if (same(known, key)) use = known;
        if (!use) return { error: '"' + key + '" is not a land use of the model.' };
        if (!Number.isFinite(v) || v < 0 || v > 100) return { error: "Cell " + (cell + 1) + ": a coverage percent must be 0 to 100." };
        if (v > 0) {
          item.percents.set(use, (item.percents.get(use) ?? 0) + v);
          sum += v;
        }
      }
      if (sum > 100 + 1e-9) return { error: "Cell " + (cell + 1) + ": the coverage percents add to " + gText(sum, 6) + ", more than 100." };
      item.percents = sorted(item.percents);
      noData = !item.percents.size;
    }
    if (noData) {
      if (!r.skipNoData) return { error: "Cell " + (cell + 1) + " has no source value. Choose to preserve cells without coverage, or fix the source." };
      skipped.push(cell);
      continue;
    }
    if (!coverage && (!Number.isFinite(item.value) || (!signedValues && item.value < 0))) return { error: "Cell " + (cell + 1) + " has a nonfinite or negative value." };
    items.push(item);
  }
  if (!items.length) return { error: "No target cells have usable source values." };
  // The write strategy.
  const sameValue = (a, b) => (coverage ? samePercents(a.percents, b.percents) : a.value === b.value);
  const uniform = items.every((it) => sameValue(it, items[0])),
    scope = new Set(items.map((it) => it.cell)),
    members = new Map();
  for (const g of r.tags) members.set(g, (members.get(g) ?? 0) + 1);
  const first = r.tags[items[0].cell],
    shared = items.every((it) => r.tags[it.cell] === first);
  let tag = String(r.tag ?? "").trim();
  if (!tag) {
    if (shared && first && members.get(first) === items.length) tag = first; // the scope is exactly one existing tag
    else for (let n = 1; !tag || members.has(tag); n++) tag = t.stem + "_" + n;
  }
  let inside = 0;
  const leaving = new Map();
  for (const it of items) {
    const old = r.tags[it.cell];
    if (old === tag) inside++;
    else if (old) leaving.set(old, (leaving.get(old) ?? 0) + 1);
  }
  const outside = (members.get(tag) ?? 0) - inside;
  let why = "";
  if (!uniform) why = "the assigned values differ between cells";
  else if (!validTagName(tag)) why = '"' + tag + "\" is not a usable tag (no spaces, quotes, ';' or brackets; at most 60 characters)";
  else if (outside > 0) why = "tag " + tag + " is also carried by " + outside + " cell(s) outside the assignment, which the TAG row would change too";
  const leavingText = [...sorted(leaving)].map(([k, n]) => {
    const used = r.tagUsage.get(k) ?? [];
    return n + " cell(s) leave tag " + k + (used.length ? " and stop inheriting its " + used.join(", ") + " rows" : " (no TAG rows use it)");
  });
  if (!why && leaving.size && !r.allowRetag) why = "cells would be moved out of another tag (" + leavingText.join("; ") + ")";
  if (!why) why = orphanedTagReason(r.tags, items.map((it) => it.cell), tag, r.tagUsage);
  let useTag = false;
  if (r.strategy === "TAG") {
    if (why) return { error: "One TAG row cannot be written: " + why + "." };
    useTag = true;
  } else if (r.strategy === "AUTO") {
    useTag = !why && items.length >= 2;
    notes.push(useTag ? "Automatic: one TAG row (" + tag + "), because every cell gets the same value." : "Automatic: one CELL row per cell, because " + (items.length < 2 ? "only one cell is assigned" : why) + ".");
  }
  const withValue = (row, it) => (coverage ? { ...row, value: null, percents: it.percents } : { ...row, value: it.value, percents: null });
  const rows = [...r.rows],
    byCell = [...items].sort((a, b) => a.cell - b.cell),
    out = { cells: [], oldValues: [], newValues: [], unchanged: [], skipped, retag: [], removedCellRows: 0, tagRow: false, tag: "", notes };
  if (useTag) {
    const row = withValue({ scope: "TAG", tag, cell: -1, name, zone, layer: -1 }, byCell[0]);
    const at = rows.findIndex((x) => x.scope === "TAG" && x.tag === tag && sameKey(t, x, name, zone));
    if (at >= 0) rows[at] = row;
    else rows.push(row);
    for (let i = rows.length - 1; i >= 0; i--)
      if (rows[i].scope === "CELL" && scope.has(rows[i].cell) && sameKey(t, rows[i], name, zone)) {
        rows.splice(i, 1);
        out.removedCellRows++;
      }
    for (const it of byCell) {
      out.cells.push(it.cell);
      out.oldValues.push(rowText(t, effectiveRow(r.rows, t, name, it.cell, r.tags[it.cell], zone)));
      out.newValues.push(rowText(t, row));
      if (r.tags[it.cell] !== tag) out.retag.push([it.cell, r.tags[it.cell], tag]);
    }
    out.tagRow = true;
    out.tag = tag;
    if (out.retag.length) notes.push(out.retag.length + " cell(s) are tagged " + tag + ".");
    if (leavingText.length) notes.push("Retagged: " + leavingText.join("; ") + ".");
    if (out.removedCellRows) notes.push(out.removedCellRows + " CELL row(s) of these cells are replaced by the TAG row.");
  } else {
    const cellRow = new Map();
    for (let i = 0; i < rows.length; i++)
      if (rows[i].scope === "CELL" && sameKey(t, rows[i], name, zone)) {
        if (cellRow.has(rows[i].cell)) return { error: "Cell " + (rows[i].cell + 1) + " has duplicate " + t.section + " rows; resolve them first." };
        cellRow.set(rows[i].cell, i);
      }
    for (const it of byCell) {
      const old = effectiveRow(r.rows, t, name, it.cell, r.tags[it.cell], zone);
      if (old && (coverage ? samePercents(old.percents, it.percents) : old.value === it.value)) {
        out.unchanged.push(it.cell);
        continue;
      }
      const row = withValue({ scope: "CELL", tag: "", cell: it.cell, name, zone, layer: -1 }, it);
      if (cellRow.has(it.cell)) rows[cellRow.get(it.cell)] = row;
      else rows.push(row);
      out.cells.push(it.cell);
      out.oldValues.push(rowText(t, old));
      out.newValues.push(rowText(t, row));
    }
  }
  out.rows = rows;
  out.changed = out.retag.length > 0 || rowsKey(rows) !== rowsKey(r.rows);
  return out;
}

// ---- Groundwater initial quality (R3c) ------------------------------------------------------------
/** Each cell's aquifer is active when its effective row (CELL, else its tag's, else *; the last of each) has Ks and zs above 0 and θs above θr (the desktop's activeCellsFor). */
export function activeCells(aquifers, tags) {
  let global = -1;
  const byTag = new Map(),
    byCell = new Map();
  aquifers.forEach((r, i) => {
    if (r.scope === 0) global = i;
    else if (r.scope === 1) byTag.set(r.tag, i);
    else if (r.scope === 2) byCell.set(r.cell, i);
  });
  return tags.map((tag, cell) => {
    const r = aquifers[byCell.has(cell) ? byCell.get(cell) : byTag.has(tag) ? byTag.get(tag) : global];
    return !!r && r.ks > 0 && r.zs > 0 && r.thetaS > r.thetaR;
  });
}
/** Whether the cell's column holds the one-based soil layer: LAYERED chemistry, a SIGMA closure, at most its M_LAYERS (the desktop's validLayer). */
function validLayer(s, cell, layer) {
  if (s.unsat !== "LAYERED" || layer < 1) return false;
  let effective = null;
  for (let scope = 0; scope < 3; scope++)
    for (const row of s.aquifers) if (row.scope === scope && !(scope === 2 && row.cell !== cell) && !(scope === 1 && (cell >= s.tags.length || row.tag !== s.tags[cell]))) effective = row;
  const sigma = effective && effective.optional.CLOSURE_SET !== 0 ? effective.optional.CLOSURE === 2 : s.closure === "SIGMA";
  const layers = effective && effective.optional.M_LAYERS > 0 ? Math.trunc(effective.optional.M_LAYERS) : s.layers;
  return sigma && layer <= layers;
}
/** What the groundwater initial-quality checks read (the desktop's readGroundwaterTransportSnapshot), or {error}. */
export function gwSnapshot(session) {
  const aquifers = aquiferSnapshot(session);
  if (aquifers.error) return aquifers;
  const g = session.solver.surface2d.groundwater,
    tags = session.cells.tag.map((x) => String(x ?? "")),
    m = String(g.options.get("M_LAYERS") ?? "").trim();
  let unsat = "";
  try {
    unsat = g.transport.options.get("UNSAT_TRANSPORT");
  } catch {
    unsat = ""; // no layered chemistry in this engine
  }
  return { file: g.transport.initialQualityFile, species: gwSpecies(session), aquifers: aquifers.rows, tags, active: activeCells(aquifers.rows, tags), unsat, closure: g.options.get("CLOSURE"), layers: /^[+-]?\d+$/.test(m) ? Number(m) : 0 };
}
/**
 * The desktop's per-cell initial-quality path (groundwatertransportassignment.cpp previewGroundwaterTransport):
 * no FILE source, the zone, the species and its units, each cell once with a finite value (NaN preserved when
 * asked), an active aquifer and (a soil layer) a SIGMA column holding it; each cell's CELL row of the zone,
 * layer and species upserted (an equal value left alone), a negative value only for water age and temperature.
 */
function gwQualityPlan(t, s, before, cells, values, o, notes) {
  const zone = Number(o.zone),
    layer = Number(o.layer),
    name = String(o.species ?? "");
  if (!cells.length || cells.length !== values.length) return { error: "Select cells and provide one value per cell." };
  if (s.file) return { error: "Initial-quality rows are linked to a FILE source. Edit that source before assigning cell values." };
  const meta = s.species.find((x) => x.id === name);
  if (!(Number.isInteger(zone) && zone >= 0 && zone <= 2)) return { error: "Choose a saturated, unsaturated or soil-layer initial value." };
  if (zone === 2 && (s.unsat !== "LAYERED" || !(layer >= 1))) return { error: "Enable separate soil-layer chemistry in Groundwater Options before assigning a layer value." };
  if (!meta || !meta.units) return { error: "Choose an enabled species with declared concentration units." };
  const seen = new Set(),
    valid = [],
    skipped = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i],
      v = values[i];
    if (!(cell >= 0 && cell < s.tags.length) || seen.has(cell)) return { error: "A target cell is out of range or repeated." };
    seen.add(cell);
    if (Number.isNaN(v) && o.skipNoData) {
      skipped.push(cell);
      continue;
    }
    if (!Number.isFinite(v)) return { error: "A target value is nonfinite. Select an explicit NoData policy." };
    if (!s.active[cell]) return { error: "A selected cell has no active authored aquifer. Define aquifer properties before assigning transport." };
    if (zone === 2 && !validLayer(s, cell, layer)) return { error: "Each selected cell must use a SIGMA column containing the requested soil layer." };
    valid.push(i);
  }
  if (!valid.length) return { error: "No target cells have usable source values." };
  const rows = [...before],
    key = zone === 2 ? layer : -1,
    at = new Map(),
    changed = [];
  rows.forEach((row, i) => {
    if (row.scope === "CELL" && row.zone === zone && row.layer === key && row.name === name) at.set(row.cell, at.has(row.cell) ? -2 : i);
  });
  for (const i of valid) {
    if (values[i] < 0 && !meta.signed) return { error: "This species does not accept negative initial concentrations." };
    const row = { scope: "CELL", tag: "", cell: cells[i], name, zone, layer: key, value: values[i], percents: null },
      match = at.has(row.cell) ? at.get(row.cell) : -1;
    if (match === -2) return { error: "Duplicate authored initial-quality keys must be resolved before assignment." };
    if (match < 0) {
      at.set(row.cell, rows.length);
      rows.push(row);
    } else if (rows[match].value === row.value) continue;
    else rows[match] = row;
    changed.push(row.cell);
  }
  const index = new Map(cells.map((c, i) => [c, i]));
  return {
    kind: "gwquality",
    section: t.section,
    cells: changed,
    rows: changed.slice(0, PREVIEW_ROWS).map((c) => ({ cell: c + 1, before: "Preserved / checked upsert", after: gText(values[index.get(c)], 15) })),
    skipped,
    retag: [],
    notes,
    after: rows.map(toTable(t)),
    changed: rowsKey(rows) !== rowsKey(before),
  };
}

/** Land-use percents per cell from a feature layer's class field or a raster's classes, with the desktop's share note; or {error}. */
async function coveragePercents(session, cells, rings, areas, o, lookup, landUses) {
  const percents = [];
  let mapped = 0,
    unmapped = 0,
    total = 0;
  const fold = (fractions, cellArea, covered) => {
    const { percents: p, lost } = sharesToPercents(fractions, lookup, landUses);
    unmapped += lost * cellArea;
    mapped += covered - lost * cellArea;
    percents.push(p);
  };
  const share = (what) => "Land-use shares: " + gText((100 * mapped) / total, 15) + " % of the selected area maps to land uses, " + gText((100 * unmapped) / total, 15) + " % lies in classes without a land use, " + gText((100 * (total - mapped - unmapped)) / total, 15) + " % has no " + what + ".";
  if (o.route === "vector") {
    const layer = o.vector;
    if (!layer) return { error: "Choose a source file." };
    if (!layer.fields.some((f) => f.name === o.field)) return { error: 'Field "' + (o.field ?? "") + '" is not in the source layer.' };
    const r = vectorCellShares(layer.features, o.field, rings);
    if (r.overlap) return { error: "Cell " + (cells[r.overlap.index] + 1) + " is covered by overlapping source polygons (" + gText(r.overlap.percent, 6) + " % of its area). Resolve the overlap before assigning shares." };
    for (const a of areas) total += a;
    r.shares.forEach((fractions, k) => {
      if (!fractions) return void percents.push(new Map());
      let covered = 0;
      for (const f of fractions.values()) covered += f;
      fold(fractions, areas[k], covered * areas[k]);
    });
    return { percents, note: total > 0 ? share("polygon") : null };
  }
  if (!o.raster) return { error: "Choose a source file." };
  let raster;
  try {
    raster = await rasterOf(o.raster);
  } catch (e) {
    return { error: e.message || String(e) };
  }
  const band = Number(o.band);
  if (!(Number.isInteger(band) && band >= 1 && band <= raster.bands.length)) return { error: "The raster has no band " + o.band + "." };
  if (!(await sameProjectedCrs(o.place, raster.epsg))) return { error: "Area integration requires the raster and mesh to share an equivalent projected CRS. Prepare the raster in the mesh CRS; geographic and different projections are unsupported." };
  const z = zonalCellAreas(raster, band - 1, rings, { categorical: true, cellIds: cells });
  if (z.error) return z;
  for (let i = 0; i < cells.length; i++) {
    total += z.cellAreas[i];
    const fractions = new Map([...z.classAreas[i]].map(([k, a]) => [String(k), a / z.cellAreas[i]]));
    fold(fractions, z.cellAreas[i], z.validAreas[i]);
  }
  return { percents, note: total > 0 ? share("raster value") : null };
}

/**
 * A surface-quality or groundwater initial-quality assignment's plan, as the desktop's Phase 3b preview:
 * `o` = {target (SQ_* or INITIAL_QUALITY), scope, route, value, landUse (manual coverage), lookup (class →
 * land use), species, zone (0 SAT, 1 UNSAT, 2 soil layer) and layer (groundwater), vector, field, raster,
 * band, place, sampling, scale, offset, skipNoData, strategy ("AUTO" | "CELL" | "TAG"), tag, allowRetag}.
 * Returns {kind: "rows", section, cells, rows (preview, the first 500: cell, before, after as text),
 * unchanged, skipped, tagRow, tag, retag ([cell, before, after]), notes, after (the table's next rows),
 * changed}; groundwater CELL rows take the desktop's per-cell transport path, {kind: "gwquality", section,
 * cells, rows, skipped, retag: [], notes, after, changed}; or {error}.
 */
export async function rowAssignPlan(session, o) {
  const t = rowTargets.find((x) => x.key === o.target);
  if (!t) return { error: "Unknown surface-quality target." };
  const gw = t === gwQualityTarget;
  const lock = gw ? groundwaterLock(session) : qualityLock(session);
  if (lock) return { error: lock };
  const rows = readScopedRows(session, t.table).map(fromTable(t)),
    tags = session.cells.tag.map((g) => String(g ?? "")),
    landUses = session.landuseIds();
  const gwState = gw ? gwSnapshot(session) : null;
  if (gwState?.error) return gwState;
  const scope = resolveScope(session, o.scope);
  if (scope.error) return scope;
  const cells = scope.cells,
    rings = cells.map((i) => cellRing(session, i)),
    areas = rings.map(polygonArea),
    notes = [];
  let strategy = ["AUTO", "CELL", "TAG"].includes(o.strategy) ? o.strategy : "AUTO";
  if (gw) {
    if (!gwState.species.some((s) => s.id === o.species && s.units)) return { error: "Choose a species with verified native concentration units." };
    const refuse = strategy === "CELL" ? "" : gwState.file ? "[GW_INITIAL_QUALITY] rows come from a FILE reference" : Number(o.zone) === 2 ? "soil-layer values are written per cell" : "";
    if (refuse && strategy === "TAG") return { error: "One TAG row cannot be written: " + refuse + "." };
    if (refuse) {
      notes.push("Automatic: one CELL row per cell, because " + refuse + ".");
      strategy = "CELL";
    }
  }
  let values = [],
    percents = [];
  if (t.table === "coverage") {
    if (o.route === "manual") {
      const use = String(o.landUse ?? "");
      if (!use) return { error: "The model has no land uses; add them under [LANDUSES]." };
      const v = Number(o.value);
      if (o.value === "" || o.value === null || o.value === undefined || !Number.isFinite(v)) return { error: "Enter a finite value." };
      percents = cells.map(() => new Map([[use, v]]));
    } else {
      const parsed = parseClassLookup(o.lookup, landUses);
      if (parsed.error) return parsed;
      if (o.route === "raster" && !parsed.lookup.size) return { error: "Raster classes are numbers: enter a class lookup such as 1=Urban, 2=Grass." };
      if (o.route === "vector" && !String(o.field ?? "").trim()) return { error: "Choose the field that holds each polygon's land-use class." };
      if (o.route !== "vector" && o.route !== "raster") return { error: "Choose an input method." };
      const shares = await coveragePercents(session, cells, rings, areas, o, parsed.lookup, landUses);
      if (shares.error) return shares;
      percents = shares.percents;
      if (shares.note) notes.push(shares.note);
    }
  } else {
    const source = await sourceValues(session, cells, o);
    if (source.error) return source;
    values = source.values;
  }
  // Groundwater CELL rows take the per-cell transport path (the desktop's isRows = false).
  if (gw && strategy === "CELL") return gwQualityPlan(t, gwState, rows, cells, values, o, notes);
  const plan = previewRows({
    t,
    rows,
    tags,
    landUses,
    names: gw ? gwState.species.map((s) => s.id) : named(t) ? surfaceSpecies(session, t.table === "initQuality").map(([v]) => v) : [],
    cells,
    values,
    percents,
    skipNoData: !!o.skipNoData,
    name: o.species,
    zone: gw ? Number(o.zone) : 0,
    strategy,
    tag: o.tag,
    allowRetag: !!o.allowRetag,
    tagUsage: strategy === "CELL" ? new Map() : tagReferences(session),
  });
  if (plan.error) return plan;
  // Automatic chose CELL rows: those use the per-cell transport path (DLG preview worker).
  if (gw && !plan.tagRow) return gwQualityPlan(t, gwState, rows, cells, values, o, [...notes, ...plan.notes]);
  notes.push(...plan.notes);
  if (t.table === "loading") {
    // The buildup's mass over the cells it reaches (value × cell area, per acre or hectare).
    const us = session.unitSystem !== "SI",
      counted = new Set([...plan.cells, ...plan.unchanged]);
    let mass = 0;
    cells.forEach((c, i) => {
      if (Number.isFinite(values[i]) && counted.has(c)) mass += (values[i] * areas[i]) / (us ? 43560 : 10000);
    });
    notes.push("Integrated initial buildup over the assigned cells: " + gText(mass, 15) + " " + (us ? "lb" : "kg") + ".");
  }
  return {
    kind: "rows",
    section: t.section,
    cells: plan.cells,
    rows: plan.cells.slice(0, PREVIEW_ROWS).map((c, k) => ({ cell: c + 1, before: plan.oldValues[k], after: plan.newValues[k] })),
    unchanged: plan.unchanged,
    skipped: plan.skipped,
    tagRow: plan.tagRow,
    tag: plan.tag,
    retag: plan.retag,
    notes,
    after: plan.rows.map(toTable(t)),
    changed: plan.changed,
  };
}

/** Write the plan: the tags first, then the section's rows (one edit); a refused write puts the rows and tags back. */
export async function assignRows(session, o) {
  const plan = await rowAssignPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.changed) throw new Error("Nothing changes: every cell already has this value.");
  const t = rowTargets.find((x) => x.key === o.target),
    before = { table: t.table, rows: readScopedRows(session, t.table), tags: plan.retag.map(([cell, from]) => [cell, from]) };
  try {
    for (const [cell, , to] of plan.retag) session.setCell("cell.tag", cell, to);
    setScopedRows(session, t.table, plan.after, { anyTag: true });
  } catch (e) {
    restoreRows(session, before);
    throw new Error((e.message || String(e)) + " The previous rows and tags were restored.");
  }
  return { before, changed: plan.cells.length };
}

/** Put the section's rows and the tags back (the `before` of assignRows). */
export function restoreRows(session, before) {
  for (const [cell, tag] of before.tags) session.setCell("cell.tag", cell, tag);
  setScopedRows(session, before.table, before.rows, { anyTag: true });
}
