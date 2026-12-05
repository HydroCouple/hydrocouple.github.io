/**
 * Feature layers drawn on the map (Plan B4, owner decision: beyond the desktop, which has no digitizing): a polygon,
 * line or point layer whose features are sketched on the map and kept in the project as GeoJSON under features/,
 * read back like any GeoJSON layer (features.mjs parseGeoJson) and offered by Generate mesh like any other (a
 * domain polygon, constraining lines or points, quad regions, corridors). Coordinates are written in the model's
 * EPSG system when it has one (a legacy "crs" member names it, as features.mjs epsgOfGeoJson reads), else in WGS 84
 * longitude/latitude (RFC 7946). Pure functions, no DOM.
 */

/** The geometries a drawn layer holds, and the GeoJSON type of each. */
export const drawnGeometries = { polygon: "Polygon", line: "LineString", point: "Point" };

/** A drawn layer's file name for a name the user typed: letters, digits, "-", "_" and "." kept, ".geojson" added. */
export function drawnFileName(name) {
  const base = String(name || "")
    .trim()
    .replace(/\.geojson$/i, "")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (base || "drawn") + ".geojson";
}

/**
 * The GeoJSON text of a drawn layer: `doc` (a parsed drawn layer, or null for a new one) with one more feature of
 * `geometry` ("polygon": a ring of corners, closed here; "line": its vertices; "point": one [x, y]), in the
 * coordinate system `epsg` (null: WGS 84). The layer records its geometry (`drawn`) so it is drawn into again with it.
 */
export function addDrawnFeature(doc, geometry, coordinates, epsg = null) {
  if (!(geometry in drawnGeometries)) throw new Error("A drawn layer holds polygons, lines or points.");
  const out = doc ? structuredClone(doc) : { type: "FeatureCollection", drawn: geometry, features: [] };
  if (!doc && epsg && epsg !== 4326) out.crs = { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::" + epsg } };
  if (out.drawn !== geometry) throw new Error("This layer holds " + out.drawn + "s, not " + geometry + "s.");
  const c = shapeCoordinates(geometry, coordinates);
  const id = out.features.reduce((m, f) => Math.max(m, Number(f.id) || 0), 0) + 1;
  out.features.push({ type: "Feature", id, properties: { id }, geometry: { type: drawnGeometries[geometry], coordinates: c } });
  return JSON.stringify(out, null, 1);
}

/** A shape's GeoJSON coordinates from what a drawing gives (a polygon's corners, closed here), checked. */
function shapeCoordinates(geometry, coordinates) {
  if (geometry === "point") return [coordinates[0], coordinates[1]];
  if (geometry === "line") {
    if (coordinates.length < 2) throw new Error("A line needs two vertices or more.");
    return coordinates.map((p) => [p[0], p[1]]);
  }
  if (coordinates.length < 3) throw new Error("A polygon needs three corners or more.");
  const ring = coordinates.map((p) => [p[0], p[1]]);
  return [[...ring, [ring[0][0], ring[0][1]]]];
}

/**
 * The GeoJSON text with feature `id`'s shape replaced (Plan C2, the desktop's Edit vertices: a vertex dragged,
 * removed or inserted): `coordinates` as addDrawnFeature takes them for the layer's geometry, with its refusals.
 */
export function editDrawnFeature(doc, id, coordinates) {
  return restoreDrawnFeature(doc, id, { type: drawnGeometries[doc.drawn], coordinates: shapeCoordinates(doc.drawn, coordinates) });
}

/** The GeoJSON text with feature `id`'s geometry set to `geometry` (as it was before an edit: its undo). */
export function restoreDrawnFeature(doc, id, geometry) {
  const out = structuredClone(doc),
    f = out.features.find((x, k) => (x.id ?? k + 1) === id);
  if (!f) throw new Error("That shape is no longer in the layer.");
  f.geometry = structuredClone(geometry);
  return JSON.stringify(out, null, 1);
}

/** The GeoJSON text without its last drawn feature; null when none would be left (the layer goes). */
export function removeLastDrawn(doc) {
  if (!doc?.features?.length) return null;
  const out = structuredClone(doc);
  out.features.pop();
  return out.features.length ? JSON.stringify(out, null, 1) : null;
}

/** The geometry a GeoJSON document was drawn with, or null for a layer that was not drawn here. */
export function drawnGeometryOf(doc) {
  return doc && doc.drawn in drawnGeometries ? doc.drawn : null;
}
