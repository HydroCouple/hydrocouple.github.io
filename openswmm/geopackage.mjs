/**
 * GeoPackage feature layers (interaction phase F1), read in the browser with sql.js (SQLite in
 * WebAssembly, vendor/sqljs, MIT, loaded on demand): every feature table gpkg_contents lists, its
 * geometry column (gpkg_geometry_columns), its EPSG code (gpkg_spatial_ref_sys), its attribute columns,
 * and each row's GeoPackage binary geometry (header, envelope, then WKB: points, lines, polygons and their
 * Multi forms and collections, with Z and M dropped) — as layers of the shape features.mjs gives a GeoJSON
 * file, so the map, the probe and the samplers treat both alike.
 */
let library;
/** sql.js: under Node its CommonJS file; in a browser the ES module prepare.mjs wraps around it. The WebAssembly is passed in. */
const sqlite = () =>
  (library ??= (async () => {
    const wasm = new URL("./vendor/sqljs/sql-wasm.wasm", import.meta.url);
    if (typeof process === "object" && process.versions?.node) {
      const { createRequire } = await import("node:module"),
        { readFile } = await import("node:fs/promises");
      return createRequire(import.meta.url)("./vendor/sqljs/sql-wasm.js")({ wasmBinary: await readFile(wasm) });
    }
    const init = (await import("./vendor/sqljs/sql-wasm.mjs")).default;
    return init({ wasmBinary: await (await fetch(wasm)).arrayBuffer() });
  })());

/** WKB (ISO or extended) into parts {points, lines, polygons}; M dropped, Z kept on points and line vertices. */
export function readWkb(view, offset = 0, out = { points: [], lines: [], polygons: [] }) {
  const little = view.getUint8(offset) === 1;
  let raw = view.getUint32(offset + 1, little),
    p = offset + 5;
  const flags = raw;
  // Extended WKB flags (Z 0x80000000, M 0x40000000, SRID 0x20000000), or ISO thousands (Z 1000, M 2000, ZM 3000).
  let dims = 2;
  if (raw & 0x20000000) p += 4;
  if (raw & 0x80000000) dims++;
  if (raw & 0x40000000) dims++;
  raw &= 0x0fffffff;
  const iso = Math.floor(raw / 1000);
  if (iso === 1 || iso === 2) dims = 3;
  else if (iso === 3) dims = 4;
  const type = raw % 1000,
    hasZ = (flags & 0x80000000) !== 0 || iso === 1 || iso === 3;
  const f64 = () => {
    const v = view.getFloat64(p, little);
    p += 8;
    return v;
  };
  const u32 = () => {
    const v = view.getUint32(p, little);
    p += 4;
    return v;
  };
  // With Z, the third ordinate (M after it, if any, is skipped).
  const point = (keepZ) => {
    const c = [f64(), f64()];
    if (hasZ && keepZ) {
      const z = f64();
      if (Number.isFinite(z)) c.push(z);
      p += 8 * (dims - 3);
    } else p += 8 * (dims - 2);
    return c;
  };
  const line = (keepZ) => Array.from({ length: u32() }, () => point(keepZ));
  if (type === 1) {
    const c = point(true);
    if (Number.isFinite(c[0]) && Number.isFinite(c[1])) out.points.push(c); // NaN NaN: an empty point
  } else if (type === 2) out.lines.push(line(true));
  else if (type === 3) out.polygons.push(Array.from({ length: u32() }, () => line(false)));
  else if (type >= 4 && type <= 7) {
    const n = u32();
    for (let k = 0; k < n; k++) p = readWkb(view, p, out).end;
  } else throw new Error("Unsupported WKB geometry type " + raw + ".");
  return { parts: out, end: p };
}

/** A GeoPackage binary geometry blob (Uint8Array) into parts, or null for an empty geometry. */
export function readGpkgGeometry(blob) {
  if (!blob || blob[0] !== 0x47 || blob[1] !== 0x50) throw new Error("Not a GeoPackage geometry.");
  const flags = blob[3],
    envelope = [0, 32, 48, 48, 64][(flags >> 1) & 7] ?? 0;
  if (flags & 0x10) return null; // empty
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const { parts } = readWkb(view, 8 + envelope);
  parts.lines = parts.lines.filter((l) => l.length >= 2);
  parts.polygons = parts.polygons.filter((poly) => poly[0]?.length >= 3);
  return parts;
}

const quote = (name) => '"' + String(name).replaceAll('"', '""') + '"';
/**
 * Every feature table of a GeoPackage: [{name, epsg, kind, features: [{id, parts, properties}], fields:
 * [{name, numeric}]}]. Throws for a file that is not a GeoPackage, or has no feature tables; a table whose
 * coordinate system is not an EPSG code is refused by name.
 */
export async function readGeoPackage(name, bytes) {
  const SQL = await sqlite();
  let db;
  try {
    db = new SQL.Database(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    db.exec("SELECT 1 FROM gpkg_contents LIMIT 1");
  } catch {
    db?.close();
    throw new Error(name + " is not a GeoPackage.");
  }
  try {
    const rows = (sql, params = []) => {
      const st = db.prepare(sql);
      st.bind(params);
      const out = [];
      while (st.step()) out.push(st.getAsObject());
      st.free();
      return out;
    };
    const tables = rows("SELECT c.table_name AS t, g.column_name AS g, s.organization AS org, s.organization_coordsys_id AS code FROM gpkg_contents c JOIN gpkg_geometry_columns g ON g.table_name = c.table_name LEFT JOIN gpkg_spatial_ref_sys s ON s.srs_id = g.srs_id WHERE c.data_type = 'features' ORDER BY c.table_name");
    if (!tables.length) throw new Error(name + " has no feature tables.");
    return tables.map(({ t, g, org, code }) => {
      if (String(org).toUpperCase() !== "EPSG" || !(code > 0)) throw new Error(name + ": " + t + " names a coordinate system other than by an EPSG code.");
      const columns = rows("PRAGMA table_info(" + quote(t) + ")"),
        key = columns.find((c) => c.pk)?.name,
        fieldNames = columns.map((c) => c.name).filter((n) => n !== g && n !== key);
      const features = [];
      for (const r of rows("SELECT * FROM " + quote(t))) {
        const parts = r[g] ? readGpkgGeometry(r[g]) : null;
        if (!parts || !(parts.points.length + parts.lines.length + parts.polygons.length)) continue;
        features.push({ id: key ? r[key] : features.length + 1, parts, properties: Object.fromEntries(fieldNames.map((n) => [n, r[n]])) });
      }
      const kinds = new Set(features.map((f) => (f.parts.polygons.length ? "polygon" : f.parts.lines.length ? "line" : "point")));
      const fields = fieldNames.map((n) => {
        const values = features.map((f) => f.properties[n]).filter((v) => v !== null && v !== undefined && v !== "");
        return { name: n, numeric: values.length > 0 && values.every((v) => typeof v === "number" && Number.isFinite(v)) };
      });
      return { name: t, epsg: Number(code), kind: kinds.size === 1 ? [...kinds][0] : kinds.size ? "mixed" : "point", features, fields };
    });
  } finally {
    db.close();
  }
}
