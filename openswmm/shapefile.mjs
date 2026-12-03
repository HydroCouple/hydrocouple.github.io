/**
 * Shapefiles as feature layers (Plan B3, owner decision: shapefile sets and zipped shapefiles, as the desktop adds
 * them through GDAL). Reads the ESRI Shapefile Technical Description (July 1998): the main file (.shp; the index
 * .shx is not needed, records follow one another), the attribute table (.dbf, dBASE III with its code page from
 * .cpg) and the coordinate system (.prj, WKT). The result is the feature layer model of features.mjs: {name, epsg,
 * crs, kind, features: [{id, parts, properties}], fields}. Pure functions, no DOM.
 */

/** Shape types (spec table 1): the geometry family of each and whether it carries Z (M values are read past). */
const shapeTypes = {
  0: null,
  1: { family: "point" },
  3: { family: "line" },
  5: { family: "polygon" },
  8: { family: "multipoint" },
  11: { family: "point", z: true },
  13: { family: "line", z: true },
  15: { family: "polygon", z: true },
  18: { family: "multipoint", z: true },
  21: { family: "point" },
  23: { family: "line" },
  25: { family: "polygon" },
  28: { family: "multipoint" },
};

/** Twice the signed area of a ring (positive counterclockwise, x east and y north). */
const signedArea = (ring) => ring.reduce((s, [x, y], i) => s + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0);
/** Whether (x, y) is inside a ring (even-odd). */
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i],
      [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/**
 * A polygon record's rings as polygons [[outer, ...holes], ...]: outer rings run clockwise (spec), holes
 * counterclockwise and go to the outer ring that holds their first corner. A record whose rings all run one way
 * (some writers ignore the rule) has outer rings only.
 */
export function polygonsOf(rings) {
  rings = rings.filter((r) => r.length >= 3);
  const area = rings.map(signedArea);
  const outer = rings.filter((_, k) => area[k] < 0),
    holes = rings.filter((_, k) => area[k] > 0);
  if (!outer.length || !holes.length) return rings.filter((_, k) => area[k] !== 0).map((r) => [r]);
  const polygons = outer.map((r) => [r]);
  for (const h of holes) {
    const home = polygons.find(([o]) => inRing(h[0][0], h[0][1], o));
    if (home) home.push(h);
    else polygons.push([h]); // a hole in no outer ring: an outer ring of its own
  }
  return polygons;
}

/** The records of a .shp file: [{id, parts}] (null shapes left out); throws for a file that is not one. */
export function readShp(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 100 || v.getInt32(0, false) !== 9994) throw new Error("not a shapefile (.shp) main file");
  const fileType = v.getInt32(32, true);
  if (fileType === 31) throw new Error("MultiPatch shapefiles are not supported");
  if (!(fileType in shapeTypes)) throw new Error("unknown shape type " + fileType);
  const end = Math.min(bytes.byteLength, v.getInt32(24, false) * 2);
  const records = [];
  for (let at = 100; at + 8 <= end; ) {
    const id = v.getInt32(at, false),
      length = v.getInt32(at + 4, false) * 2,
      o = at + 8;
    at = o + length;
    if (at > end || length < 4) break;
    const type = shapeTypes[v.getInt32(o, true)];
    if (!type) continue; // a null shape
    const parts = { points: [], lines: [], polygons: [] };
    const xy = (k) => [v.getFloat64(k, true), v.getFloat64(k + 8, true)];
    if (type.family === "point") {
      const p = xy(o + 4);
      if (type.z) p.push(v.getFloat64(o + 20, true));
      parts.points.push(p);
    } else if (type.family === "multipoint") {
      const n = v.getInt32(o + 36, true),
        first = o + 40,
        zAt = first + 16 * n + 16;
      for (let k = 0; k < n; k++) {
        const p = xy(first + 16 * k);
        if (type.z) p.push(v.getFloat64(zAt + 8 * k, true));
        parts.points.push(p);
      }
    } else {
      const nParts = v.getInt32(o + 36, true),
        nPoints = v.getInt32(o + 40, true),
        starts = Array.from({ length: nParts }, (_, k) => v.getInt32(o + 44 + 4 * k, true)),
        first = o + 44 + 4 * nParts,
        zAt = first + 16 * nPoints + 16;
      const pieces = starts.map((s, k) => {
        const stop = k + 1 < nParts ? starts[k + 1] : nPoints;
        return Array.from({ length: Math.max(0, stop - s) }, (_, j) => {
          const p = xy(first + 16 * (s + j));
          if (type.z && type.family === "line") p.push(v.getFloat64(zAt + 8 * (s + j), true));
          return p;
        });
      });
      if (type.family === "line") parts.lines.push(...pieces.filter((l) => l.length >= 2));
      else parts.polygons.push(...polygonsOf(pieces));
    }
    if (parts.points.length + parts.lines.length + parts.polygons.length) records.push({ id, parts });
  }
  return records;
}

/** The text decoder a .cpg names (UTF-8 without one when the bytes are valid UTF-8, else Windows-1252). */
export function codePage(cpg) {
  const label = (cpg || "").trim().toLowerCase().replace(/^ansi\s*/, "");
  if (!label) return null;
  if (label === "65001" || label === "utf8") return "utf-8";
  if (label === "88591") return "iso-8859-1";
  if (/^\d+$/.test(label)) return "windows-" + label; // ESRI writes the Windows code page's number
  return label; // a TextDecoder label: "utf-8", "iso-8859-1", "windows-1252", …
}
function decoderFor(label, bytes) {
  if (label)
    try {
      return new TextDecoder(label);
    } catch {}
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return new TextDecoder("utf-8");
  } catch {
    return new TextDecoder("windows-1252");
  }
}
/** A .dbf table: {fields: [{name, type}], rows: [{name: value}]} (deleted rows left out). */
export function readDbf(bytes, cpg) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 32) throw new Error("not a dBASE table (.dbf)");
  const count = v.getUint32(4, true),
    headerLength = v.getUint16(8, true),
    recordLength = v.getUint16(10, true);
  const decoder = decoderFor(codePage(cpg), bytes.subarray(headerLength));
  const fields = [];
  for (let at = 32; at + 32 <= headerLength && bytes[at] !== 0x0d; at += 32) {
    let nameEnd = at;
    while (nameEnd < at + 11 && bytes[nameEnd]) nameEnd++;
    fields.push({ name: decoder.decode(bytes.subarray(at, nameEnd)).trim(), type: String.fromCharCode(bytes[at + 11]), length: bytes[at + 16] });
  }
  const rows = [];
  for (let r = 0; r < count; r++) {
    const at = headerLength + r * recordLength;
    if (at + recordLength > bytes.byteLength) break;
    const deleted = bytes[at] === 0x2a; // "*"
    const row = {};
    let o = at + 1;
    for (const f of fields) {
      const raw = decoder.decode(bytes.subarray(o, o + f.length)).trim();
      o += f.length;
      if (f.type === "N" || f.type === "F") row[f.name] = raw === "" || /^\*+$/.test(raw) ? null : Number(raw);
      else if (f.type === "L") row[f.name] = /^[TtYy]$/.test(raw) ? true : /^[FfNn]$/.test(raw) ? false : null;
      else if (f.type === "D") row[f.name] = /^\d{8}$/.test(raw) ? raw.slice(0, 4) + "-" + raw.slice(4, 6) + "-" + raw.slice(6, 8) : null;
      else row[f.name] = raw;
    }
    rows.push(deleted ? null : row);
  }
  return { fields, rows };
}

/**
 * The EPSG code a .prj's WKT names: its top AUTHORITY["EPSG", n] (OGC WKT), else the common ESRI names (WGS 84,
 * NAD83 and WGS 84 UTM zones); null when it names none (proj4 reads the WKT itself).
 */
export function epsgOfPrj(wkt) {
  const text = (wkt || "").trim();
  if (!text) return null;
  const top = /AUTHORITY\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*$/i.exec(text);
  if (top) return Number(top[1]);
  const name = /^(?:PROJCS|GEOGCS|PROJCRS|GEOGCRS)\[\s*"([^"]+)"/i.exec(text)?.[1] || "";
  if (/^GEOG/i.test(text) && /^(GCS_WGS_1984|WGS 84|WGS84)$/i.test(name)) return 4326;
  const utm = /^(WGS_1984|NAD_1983)_UTM_Zone_(\d{1,2})([NS])$/i.exec(name);
  if (utm) return utm[1].toUpperCase() === "WGS_1984" ? (utm[3].toUpperCase() === "N" ? 32600 : 32700) + Number(utm[2]) : utm[3].toUpperCase() === "N" ? 26900 + Number(utm[2]) : null;
  return null;
}

/**
 * A shapefile as a feature layer: `files` holds its .shp (required), .dbf, .prj and .cpg bytes. The layer's CRS is
 * its EPSG code when the .prj names one, else the .prj's WKT (`crs`), else none: the model's own (`assumed`).
 */
export function readShapefile(name, files) {
  if (!files.shp) throw new Error(name + ": the .shp file is missing (pick the .shp with its .dbf and .prj).");
  let records;
  try {
    records = readShp(files.shp);
  } catch (e) {
    throw new Error(name + ": " + e.message + ".");
  }
  const text = (b) => (b ? new TextDecoder().decode(b) : "");
  const table = files.dbf ? readDbf(files.dbf, text(files.cpg)) : { fields: [], rows: [] };
  const features = [];
  for (const rec of records) {
    const row = table.rows[rec.id - 1];
    if (row === null) continue; // deleted in the table
    features.push({ id: rec.id, parts: rec.parts, properties: row || {} });
  }
  if (!features.length) throw new Error(name + " has no features with a geometry.");
  const kinds = new Set(features.map((f) => (f.parts.polygons.length ? "polygon" : f.parts.lines.length ? "line" : "point")));
  const fields = table.fields.map((f) => {
    const values = features.map((x) => x.properties[f.name]).filter((x) => x !== null && x !== undefined && x !== "");
    return { name: f.name, numeric: f.type === "N" || f.type === "F" ? true : values.length > 0 && values.every((x) => Number.isFinite(Number(x))) };
  });
  const wkt = text(files.prj).trim();
  const epsg = epsgOfPrj(wkt);
  return { name, epsg, crs: epsg ? "EPSG:" + epsg : wkt || null, assumed: !wkt, kind: kinds.size === 1 ? [...kinds][0] : "mixed", features, fields };
}

/** Group picked files into shapefiles by base name: {base: {shp, shx, dbf, prj, cpg}}, and the other files. */
export function shapefileSets(named) {
  const sets = {},
    others = [];
  for (const [file, bytes] of named) {
    const m = /^(.*)\.(shp|shx|dbf|prj|cpg)$/i.exec(file);
    if (!m) others.push([file, bytes]);
    else (sets[m[1]] ||= {})[m[2].toLowerCase()] = bytes;
  }
  return { sets, others };
}

/**
 * The feature files in a .zip (`Zip`: JSZip): [[name, bytes]] for each shapefile part, GeoJSON and GeoPackage file.
 * Folders are dropped from the names unless two files would then share one (the folder path joins the name with
 * "_"); macOS resource forks (__MACOSX/, ._*) are left out.
 */
export async function zipEntries(bytes, Zip) {
  const zip = await Zip.loadAsync(bytes);
  const files = Object.values(zip.files).filter((f) => !f.dir && /\.(shp|shx|dbf|prj|cpg|geojson|json|gpkg)$/i.test(f.name) && !/(^|\/)__MACOSX\//.test(f.name) && !/(^|\/)\._/.test(f.name));
  const base = (n) => n.slice(n.lastIndexOf("/") + 1),
    seen = new Map();
  for (const f of files) seen.set(base(f.name).toLowerCase(), (seen.get(base(f.name).toLowerCase()) || 0) + 1);
  return Promise.all(files.map(async (f) => [seen.get(base(f.name).toLowerCase()) > 1 ? f.name.replace(/\//g, "_") : base(f.name), await f.async("uint8array")]));
}
