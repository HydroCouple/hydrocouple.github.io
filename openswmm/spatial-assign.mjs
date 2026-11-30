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
import { vectorCellValues, cellCentroid } from "./vector-sample.mjs";
import { inPolygon } from "./features.mjs";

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

/** The target's unit text, as the desktop's: "Units: …. Values are authored in project units; …". */
export function unitText(session, key) {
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
async function rasterOf({ name, bytes }) {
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
