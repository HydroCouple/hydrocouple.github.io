/**
 * Assign 2D Cell Data from a raster (interaction phase R2a), as the desktop's meshattributeassigndialog
 * for numeric targets: one or several of the session's cell fields (Manning n, initial depth, initial
 * water surface, initial velocity), each from a raster band, sampled at each cell's centroid (bilinear)
 * or over its footprint (the mean of the pixels inside, the majority, or automatic: an integer band is
 * a class map), scaled and offset, for all cells or the selected ones; unchanged values dropped; every
 * field written together (one edit; a refused value puts every field back). Runs in the editing session.
 */
import { openRaster, modelToRaster, pixelOf, cellValues, bilinearAt, integerBand, valueAt } from "./rasters.mjs";
import { placement } from "./crs.mjs";
import { vectorCellValues, cellCentroid } from "./vector-sample.mjs";

export const samplings = [
  ["centroid", "Cell centroid (point sample)"],
  ["auto", "Overlay — automatic (by source type)"],
  ["mean", "Overlay — area-weighted mean"],
  ["majority", "Overlay — majority (largest share)"],
  ["nn", "Natural neighbor"],
];
const PREVIEW_ROWS = 500;

let cache = null;
async function rasterOf({ name, bytes }) {
  if (cache?.name === name && cache.size === bytes.byteLength) return cache.raster;
  const raster = await openRaster(name, bytes);
  cache = { name, size: bytes.byteLength, raster };
  return raster;
}

/**
 * The plan: {fields: [{path, label, cells, after}], rows (the first 500: cell, parameter, before, after),
 * changes, noData, sampling (as resolved)} or {error}. `o` = {raster: {name, bytes}, place: {crs, anchor},
 * targets: [{path, band (1-based)}], sampling, scale, offset, cells (0-based) or null for all}; or, for a
 * feature layer (R2v), `vector` = {name, features (model coordinates), fields: [{name, numeric}]} with
 * targets [{path, field}] and `laplace` for natural-neighbor sampling. As the desktop's, a field's values
 * are read as numbers (text that does not parse is no value) and are not scaled or offset.
 */
export async function meshAssignPlan(session, o) {
  const fields = new Map(session.meshAssignFields().map(([path, label]) => [path, label]));
  const n = session.cells?.mannings?.length ?? 0;
  if (!n) return { error: "The model has no available 2D mesh." };
  if (!o.targets?.length) return { error: "Choose at least one target parameter." };
  if (new Set(o.targets.map((t) => t.path)).size !== o.targets.length) return { error: "Each parameter is a target once." };
  if (o.targets.some((t) => !fields.has(t.path))) return { error: "Choose the target parameters among the cell parameters." };
  if (!samplings.some(([k]) => k === o.sampling)) return { error: "Choose how cells are sampled." };
  const scale = o.vector ? 1 : Number(o.scale ?? 1),
    offset = o.vector ? 0 : Number(o.offset ?? 0);
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) return { error: "The scale and offset are numbers." };
  const cells = o.cells?.length ? [...new Set(o.cells.map((i) => Math.trunc(Number(i))))].filter((i) => i >= 0 && i < n) : [...Array(n).keys()];
  if (!cells.length) return { error: "No 2D cells are selected." };
  const C = session.cells,
    rings = cells.map((i) => C.verts[i].map((v) => [C.vx[v], C.vy[v]]));
  // Each target's values from its source: a raster band, or a feature layer's numeric field (R2v).
  let sample;
  if (o.vector) {
    const layer = o.vector,
      missing = o.targets.find((t) => !layer.fields.some((f) => f.name === t.field));
    if (missing) return { error: missing.field ? 'Field "' + missing.field + '" is not in ' + layer.name + "." : "Every target row needs a source field." };
    sample = (t) => vectorCellValues(layer.features, t.field, true, rings, o.sampling, { laplace: !!o.laplace });
  } else {
    if (o.sampling === "nn") return { error: "Natural-neighbor sampling takes a point layer, not a raster." };
    let raster, model;
    try {
      raster = await rasterOf(o.raster);
      model = await placement(o.place ?? {});
    } catch (e) {
      return { error: e.message || String(e) };
    }
    if (!model) return { error: "Assign a coordinate system to the model before sampling a raster." };
    if (o.targets.some((t) => !(Number.isInteger(t.band) && t.band >= 1 && t.band <= raster.bands.length))) return { error: raster.name + " has bands 1 to " + raster.bands.length + "." };
    const to = await modelToRaster(raster, model);
    sample = (t) => {
      const band = t.band - 1,
        mode = o.sampling === "auto" ? (integerBand(raster, band) ? "majority" : "mean") : o.sampling;
      if (mode !== "centroid") return { ...cellValues(raster, band, to, rings, mode), mode };
      const values = rings.map((ring) => bilinearAt(raster, band, ...pixelOf(raster, ...to(...cellCentroid(ring)))));
      return { values, mode };
    };
  }
  const rows = [],
    out = [];
  let noData = 0,
    changes = 0;
  for (const t of o.targets) {
    const sampled = sample(t);
    if (sampled.error) return { error: sampled.error };
    const { values, mode } = sampled;
    const before = session.cellFieldValues(t.path, cells),
      field = { path: t.path, label: fields.get(t.path), sampling: mode, cells: [], after: [] };
    values.forEach((v, k) => {
      if (v === null || !Number.isFinite(v)) return noData++;
      const after = v * scale + offset;
      if (before[k] !== "" && Number(before[k]) === after) return;
      field.cells.push(cells[k]);
      field.after.push(after);
      changes++;
      if (rows.length < PREVIEW_ROWS) rows.push({ cell: cells[k] + 1, parameter: field.label, before: before[k], after });
    });
    out.push(field);
  }
  return { fields: out, rows, changes, noData, scanned: cells.length };
}

/** Write a plan's values (every field, one edit); returns {before: [{path, cells, values}], changed}. */
export async function assignMeshData(session, o) {
  const plan = await meshAssignPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.changes) throw new Error("Nothing changes: every sampled value is already set.");
  const before = [];
  try {
    for (const f of plan.fields) {
      if (!f.cells.length) continue;
      before.push({ path: f.path, cells: f.cells, values: session.cellFieldValues(f.path, f.cells) });
      session.restoreCells(f.path, f.cells, f.after);
    }
  } catch (e) {
    restoreMeshData(session, before);
    throw new Error("No cell changed: " + (e.message || e));
  }
  return { before, changed: plan.changes };
}

/** Put cells back (the `before` of assignMeshData). */
export function restoreMeshData(session, before) {
  for (const b of [...before].reverse()) session.restoreCells(b.path, b.cells, b.values);
}

// ---- Classified infiltration lookup (R2b) -------------------------------------------------------
/** The desktop's tokens (meshinfil.cpp): methods in engine code order, destinations. */
export const methodTokens = ["HORTON", "MODIFIED_HORTON", "GREEN_AMPT", "MODIFIED_GREEN_AMPT", "CURVE_NUMBER", "CONSTANT"];
export const destTokens = ["LOST", "SUBCATCH_AQUIFER"];
/** The parameters each method uses (as cell-groups.mjs's table): unused slots are written "-". */
const slotsOf = [5, 5, 3, 3, 3, 1];

/**
 * The desktop's lookup CSV (meshinfil.cpp saveLookupTableCsv): `# NAME:`, `# KEY1:`, `# KEY2:` comment
 * lines, then `key1[,key2],METHOD,p0,…,p4,DEST` rows ("-" for an unused parameter; a `*` key is the
 * fallback for keys the table does not list). Returns {name, key1Label, key2Label, twoKey, entries:
 * [{key1, key2, row: {method, params, dest}}], fallback}; rows with an unknown method are skipped (a
 * header row among them), as the desktop's.
 */
export function parseLookupCsv(text) {
  const t = { name: "", key1Label: "", key2Label: "", twoKey: false, entries: [], fallback: null };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const meta = /^#\s*(NAME|KEY1|KEY2):\s*(.*)$/i.exec(line);
      if (meta) {
        const k = meta[1].toUpperCase();
        if (k === "NAME") t.name = meta[2].trim();
        else if (k === "KEY1") t.key1Label = meta[2].trim();
        else [t.key2Label, t.twoKey] = [meta[2].trim(), true];
      }
      continue;
    }
    const f = line.split(",").map((x) => x.trim());
    const keys = t.twoKey || f.length >= 9 ? 2 : 1;
    const method = methodTokens.indexOf(String(f[keys] ?? "").toUpperCase());
    if (method < 0) continue;
    const params = f.slice(keys + 1, keys + 6).map((p) => (p === "-" || p === "" ? 0 : Number(p)));
    while (params.length < 5) params.push(0);
    if (params.some((p) => !Number.isFinite(p))) continue;
    const dest = Math.max(0, destTokens.indexOf(String(f[keys + 6] ?? "LOST").toUpperCase()));
    const row = { method, params, dest };
    if (f[0] === "*") t.fallback = row;
    else t.entries.push({ key1: f[0], key2: keys === 2 ? f[1] : "", row });
  }
  if (t.entries.some((e) => e.key2)) t.twoKey = true;
  return t;
}
/** The lookup table as the desktop's CSV. */
export function lookupCsv(t) {
  const tail = (row) => [methodTokens[row.method], ...row.params.map((p, k) => (k < slotsOf[row.method] ? String(p) : "-")), destTokens[row.dest] ?? "LOST"].join(",");
  let s = "# OpenSWMM 2D infiltration lookup table\n# NAME: " + (t.name || "") + "\n# KEY1: " + (t.key1Label || "") + "\n";
  if (t.twoKey) s += "# KEY2: " + (t.key2Label || "") + "\n";
  s += "# key1" + (t.twoKey ? ",key2" : "") + ",method,p0,p1,p2,p3,p4,dest\n";
  for (const e of t.entries) s += e.key1 + (t.twoKey ? "," + e.key2 : "") + "," + tail(e.row) + "\n";
  if (t.fallback) s += "*" + (t.twoKey ? ",*" : "") + "," + tail(t.fallback) + "\n";
  return s;
}
/** The row of keys (case aside), else the fallback, else null. */
export function lookupRow(t, k1, k2) {
  const e = t.entries.find((e) => same(e.key1, k1) && (!t.twoKey || same(e.key2, k2)));
  return e ? e.row : t.fallback;
}
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const sameRow = (a, b) => !!a && !!b && a.method === b.method && a.dest === b.dest && [0, 1, 2, 3, 4].every((k) => (a.params[k] ?? 0) === (b.params[k] ?? 0));

/**
 * The lookup's plan: each cell's key (a band's whole value at its centroid pixel, or the majority over
 * its footprint; two bands make two keys) mapped through the table to an infiltration row, written as
 * per-cell overrides (a cell already resolving to its row through its tag left alone when `keepInherited`)
 * or as region defaults (one per key naming an existing region tag). `o` = {raster, place, keyBand,
 * key2Band (or null), table, sampling ("centroid" | "majority"), writeAs ("cells" | "tag"),
 * keepInherited, cells}; or, for a feature layer (R2v), `vector` with keyField and key2Field (a field's
 * value at the centroid, or the largest share). Returns {rows (preview), records (the next authored rows),
 * changes, noData, unmatched, inherited, unmatchedTags, writeAs} or {error}.
 */
export async function infilLookupPlan(session, o) {
  const n = session.cells?.mannings?.length ?? 0;
  if (!n) return { error: "The model has no available 2D mesh." };
  const t = o.table;
  if (!t?.entries?.length && !t?.fallback) return { error: "Add lookup rows (or load a lookup table) first." };
  if (o.sampling !== "centroid" && o.sampling !== "majority") return { error: "Keys are classes: sample them at the centroid or by majority." };
  const cells = o.cells?.length ? [...new Set(o.cells.map((i) => Math.trunc(Number(i))))].filter((i) => i >= 0 && i < n) : [...Array(n).keys()];
  if (!cells.length) return { error: "No 2D cells are selected." };
  const C = session.cells,
    rings = cells.map((i) => C.verts[i].map((v) => [C.vx[v], C.vy[v]]));
  let k1, k2;
  if (o.vector) {
    // R2v: a feature layer's field(s) as the keys (their values as trimmed text), at the centroid or the largest share.
    const layer = o.vector,
      names = [o.keyField, ...(t.twoKey ? [o.key2Field] : [])];
    if (names.some((f) => !layer.fields.some((x) => x.name === f))) return { error: t.twoKey ? "Select the two fields that carry the classification keys." : "Select the field that carries the classification key." };
    const keysOf = (field) => {
      const r = vectorCellValues(layer.features, field, false, rings, o.sampling);
      return r.error ? rings.map(() => null) : r.values;
    };
    [k1, k2] = [keysOf(names[0]), t.twoKey ? keysOf(names[1]) : null];
  } else {
    let raster, model;
    try {
      raster = await rasterOf(o.raster);
      model = await placement(o.place ?? {});
    } catch (e) {
      return { error: e.message || String(e) };
    }
    if (!model) return { error: "Assign a coordinate system to the model before sampling a raster." };
    const bands = [o.keyBand, ...(t.twoKey ? [o.key2Band] : [])];
    if (bands.some((b) => !(Number.isInteger(b) && b >= 1 && b <= raster.bands.length))) return { error: raster.name + " has bands 1 to " + raster.bands.length + "." };
    const to = await modelToRaster(raster, model);
    const keysOf = (band) =>
      o.sampling === "majority"
        ? cellValues(raster, band - 1, to, rings, "majority").values
        : rings.map((ring) => {
            const v = valueAt(raster, band - 1, ...pixelOf(raster, ...to(...cellCentroid(ring))));
            return v === null ? null : Math.round(v);
          });
    [k1, k2] = [keysOf(bands[0]), t.twoKey ? keysOf(bands[1]) : null];
  }
  const inf = session.solver.surface2d.infiltration,
    records = inf.authoredRows();
  const label = (row) => methodTokens[row.method] + " " + row.params.slice(0, slotsOf[row.method]).join(" ") + (row.dest ? " → " + destTokens[row.dest] : "");
  let noData = 0,
    unmatched = 0,
    inherited = 0,
    unmatchedTags = 0;
  const rows = [];
  let next = records,
    changes = 0;
  if (o.writeAs === "tag") {
    const tags = new Map(C.tag.filter(Boolean).map((g) => [g.toUpperCase(), g])),
      byKey = new Map();
    cells.forEach((cell, k) => {
      if (k1[k] === null || (k2 && k2[k] === null)) return noData++;
      const key = String(k1[k]) + (k2 ? "|" + k2[k] : "");
      if (byKey.has(key)) return;
      const row = lookupRow(t, String(k1[k]), k2 ? String(k2[k]) : "");
      byKey.set(key, { row, tag: tags.get(key.toUpperCase()) }); // the key names a region tag (as the desktop's)
    });
    next = [...records];
    for (const [key, { row, tag }] of byKey) {
      if (!row) {
        unmatched++;
        continue;
      }
      if (!tag) {
        unmatchedTags++;
        continue;
      }
      const at = next.findLastIndex((r) => r.cell < 0 && same(r.tag, tag));
      if (at >= 0 && sameRow(next[at].row, row)) continue;
      const rec = { cell: -1, tag: at >= 0 ? next[at].tag : tag, row: { ...row, params: [...row.params] }, destExplicit: row.dest !== 0 };
      if (at >= 0) next[at] = rec;
      else next.push(rec);
      changes++;
      if (rows.length < PREVIEW_ROWS) rows.push({ target: "Tag " + tag, key, row: label(row) });
    }
  } else {
    const own = new Map(),
      byTag = new Map();
    for (const r of records)
      if (r.cell >= 0) own.set(r.cell, r.row);
      else byTag.set(String(r.tag).toUpperCase(), r.row);
    const set = new Map();
    cells.forEach((cell, k) => {
      if (k1[k] === null || (k2 && k2[k] === null)) return noData++;
      const row = lookupRow(t, String(k1[k]), k2 ? String(k2[k]) : "");
      if (!row) return unmatched++;
      const tag = String(C.tag[cell] || "").toUpperCase(),
        inheritedRow = (tag && byTag.get(tag)) ?? byTag.get("*") ?? null;
      if (!own.has(cell) && o.keepInherited && sameRow(inheritedRow, row)) return inherited++;
      if (sameRow(own.get(cell), row)) return;
      set.set(cell, row);
      changes++;
      if (rows.length < PREVIEW_ROWS) rows.push({ target: "Cell " + (cell + 1), key: String(k1[k]) + (k2 ? "|" + k2[k] : ""), row: label(row) });
    });
    next = [...records.filter((r) => !(r.cell >= 0 && set.has(r.cell))), ...[...set].map(([cell, row]) => ({ cell, tag: "", row: { ...row, params: [...row.params] }, destExplicit: row.dest !== 0 }))];
  }
  return { rows, records: next, changes, noData, unmatched, inherited, unmatchedTags, writeAs: o.writeAs === "tag" ? "tag" : "cells", scanned: cells.length };
}

/** Write the lookup's rows (one edit); returns {restore: {infiltration: records before}, changed}. */
export async function assignInfilLookup(session, o) {
  const plan = await infilLookupPlan(session, o);
  if (plan.error) throw new Error(plan.error);
  if (!plan.changes) throw new Error("Nothing changes: every cell already resolves to its row.");
  const inf = session.solver.surface2d.infiltration,
    before = inf.authoredRows();
  inf.replaceAuthoredRows(plan.records);
  return { restore: { infiltration: before }, changed: plan.changes };
}
