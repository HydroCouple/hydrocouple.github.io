/**
 * Feature layers (interaction phase F0, model layer, no DOM), as the desktop's OGR feature layers for the
 * assignments' vector sources: a GeoJSON FeatureCollection's points, lines and polygons (their Multi
 * forms split into parts) with their properties and the field list, in the layer's CRS (RFC 7946: WGS 84;
 * a legacy "crs" member may name an EPSG code), placed on the model through proj4 (crs.mjs; one CRS needs
 * no detour). Point-in-polygon and nearest-feature tests serve the map's probe and the samplers.
 */
import { placement } from "./crs.mjs";

/** The EPSG code a legacy GeoJSON "crs" member names (CRS84 is WGS 84), or 4326 without one; null if unknown. */
export function epsgOfGeoJson(doc) {
  const name = doc?.crs?.properties?.name;
  if (!name) return 4326;
  if (/CRS84$/i.test(name)) return 4326;
  const m = /EPSG:{1,2}(\d+)$/i.exec(String(name));
  return m ? Number(m[1]) : null;
}

const finite = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
/** One geometry as parts: {points: [[x, y]], lines: [[[x, y], …]], polygons: [[outer, …holes]]}. */
// Points and line vertices keep a finite Z as a third coordinate (Generate mesh's "use feature Z"); rings are 2D.
const xyz = (p) => (Number.isFinite(p[2]) ? [p[0], p[1], p[2]] : [p[0], p[1]]);
function partsOf(g, out = { points: [], lines: [], polygons: [] }) {
  if (!g) return out;
  const c = g.coordinates;
  if (g.type === "Point" && finite(c)) out.points.push(xyz(c));
  else if (g.type === "MultiPoint") for (const p of c ?? []) finite(p) && out.points.push(xyz(p));
  else if (g.type === "LineString") out.lines.push((c ?? []).filter(finite).map(xyz));
  else if (g.type === "MultiLineString") for (const l of c ?? []) out.lines.push(l.filter(finite).map(xyz));
  else if (g.type === "Polygon") out.polygons.push((c ?? []).map((r) => r.filter(finite).map((p) => [p[0], p[1]])));
  else if (g.type === "MultiPolygon") for (const poly of c ?? []) out.polygons.push(poly.map((r) => r.filter(finite).map((p) => [p[0], p[1]])));
  else if (g.type === "GeometryCollection") for (const x of g.geometries ?? []) partsOf(x, out);
  out.lines = out.lines.filter((l) => l.length >= 2);
  out.polygons = out.polygons.filter((p) => p[0]?.length >= 3);
  return out;
}

/**
 * A GeoJSON layer: {name, epsg, kind ("point" | "line" | "polygon" | "mixed"), features: [{id, parts,
 * properties}], fields: [{name, numeric}]}. Features without a usable geometry are left out; throws for
 * text that is not GeoJSON or names a CRS other than by an EPSG code.
 */
export function parseGeoJson(name, text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error(name + " is not GeoJSON (it is not JSON).");
  }
  const list = doc?.type === "FeatureCollection" ? doc.features : doc?.type === "Feature" ? [doc] : doc?.type && "coordinates" in doc ? [{ type: "Feature", geometry: doc, properties: {} }] : null;
  if (!Array.isArray(list)) throw new Error(name + " is not a GeoJSON feature collection.");
  const epsg = epsgOfGeoJson(doc);
  if (!epsg) throw new Error(name + " names a coordinate system other than by an EPSG code.");
  const features = [];
  list.forEach((f, k) => {
    const parts = partsOf(f?.geometry);
    if (parts.points.length + parts.lines.length + parts.polygons.length) features.push({ id: f.id ?? k + 1, parts, properties: f.properties ?? {} });
  });
  if (!features.length) throw new Error(name + " has no features with a geometry.");
  const kinds = new Set(features.map((f) => (f.parts.polygons.length ? "polygon" : f.parts.lines.length ? "line" : "point")));
  const keys = [...new Set(features.flatMap((f) => Object.keys(f.properties)))];
  const fields = keys.map((key) => {
    const values = features.map((f) => f.properties[key]).filter((v) => v !== null && v !== undefined && v !== "");
    return { name: key, numeric: values.length > 0 && values.every((v) => typeof v === "number" ? Number.isFinite(v) : Number.isFinite(Number(v))) };
  });
  return { name, epsg, kind: kinds.size === 1 ? [...kinds][0] : "mixed", features, fields };
}

/** Map every coordinate of a layer's features through `f(x, y) → [x, y]`: the same structure, new points (a Z kept). */
export function mapLayer(layer, f) {
  const point = (p) => (p.length > 2 ? [...f(p[0], p[1]), p[2]] : f(p[0], p[1]));
  return layer.features.map((feature) => ({
    ...feature,
    parts: { points: feature.parts.points.map(point), lines: feature.parts.lines.map((l) => l.map(point)), polygons: feature.parts.polygons.map((poly) => poly.map((r) => r.map(point))) },
  }));
}

/**
 * The layer's features in model coordinates, given the model's placement (crs.mjs; null for a local
 * model: refused). One CRS, or a shapefile without a .prj (`assumed`): as they are. A layer names its CRS by
 * `epsg`, or by `crs` (a shapefile's .prj WKT).
 */
export async function placeLayer(layer, model) {
  if (!model) throw new Error("This model has no coordinate system or map reference: a feature layer cannot be placed on it.");
  if (layer.assumed) return layer.features; // a shapefile without its .prj: taken to be in the model's coordinates
  if (layer.epsg && model.kind === "crs" && model.label.split(" · ")[0] === "EPSG:" + layer.epsg) return layer.features;
  // A shapefile's .prj that names no EPSG code is its WKT (proj4 reads it, ESRI's flavor too).
  const own = await placement({ crs: layer.crs || "EPSG:" + layer.epsg });
  return placeable(mapLayer(layer, (x, y) => model.fromLonLat(...own.toLonLat(x, y))));
}
/**
 * Placed features without those the model's coordinate system cannot hold: proj4 gives Infinity or NaN far outside
 * a projection's area (a point in WGS 84 half a world away from a UTM model), which the map cannot draw. A feature
 * with any such coordinate is left out; the array's `unplaced` says how many.
 */
export function placeable(features) {
  const finite = (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]);
  const kept = features.filter((f) => f.parts.points.every(finite) && f.parts.lines.every((l) => l.every(finite)) && f.parts.polygons.every((poly) => poly.every((r) => r.every(finite))));
  return Object.assign(kept, { unplaced: features.length - kept.length });
}

/** Whether (x, y) is inside a polygon (outer ring, holes): even-odd over every ring. */
export function inPolygon(x, y, polygon) {
  let inside = false;
  for (const ring of polygon)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i],
        [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

const segmentDistance = (x, y, [ax, ay], [bx, by]) => {
  const dx = bx - ax,
    dy = by - ay,
    t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
/**
 * The feature at (x, y) (model coordinates, `features` placed): a polygon containing it (the last drawn,
 * on top), else a line or point within `tolerance`; null for none.
 */
export function featureAt(features, x, y, tolerance) {
  for (let k = features.length - 1; k >= 0; k--) if (features[k].parts.polygons.some((p) => inPolygon(x, y, p))) return features[k];
  let best = null,
    d = tolerance;
  for (const f of features) {
    for (const p of f.parts.points) {
      const e = Math.hypot(p[0] - x, p[1] - y);
      if (e <= d) [best, d] = [f, e];
    }
    for (const l of f.parts.lines)
      for (let i = 1; i < l.length; i++) {
        const e = segmentDistance(x, y, l[i - 1], l[i]);
        if (e <= d) [best, d] = [f, e];
      }
  }
  return best;
}
