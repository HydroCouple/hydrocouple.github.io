// Feature layers (interaction phase F0): GeoJSON read as the assignments need it — Points, LineStrings,
// Polygons with holes and their Multi forms split into parts, the field list (numeric or text), the CRS
// (RFC 7946 WGS 84, or a legacy crs member's EPSG code), placed on a projected model through proj4 (the
// same CRS untouched); point-in-polygon with holes and the feature under a point.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGeoJson, epsgOfGeoJson, placeLayer, inPolygon, featureAt } from "../features.mjs";
import { placement } from "../crs.mjs";

const square = (x, y, s) => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
  [x, y],
];
const utm = {
  type: "FeatureCollection",
  crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::25832" } },
  features: [
    { type: "Feature", id: "A", properties: { soil: "B", cn: 70 }, geometry: { type: "Polygon", coordinates: [square(580000, 6133000, 1000), square(580400, 6133400, 200)] } },
    { type: "Feature", properties: { soil: "C", cn: 80 }, geometry: { type: "MultiPolygon", coordinates: [[square(582000, 6133000, 500)], [square(583000, 6133000, 500)]] } },
    { type: "Feature", properties: { soil: null, cn: "85" }, geometry: { type: "LineString", coordinates: [[584000, 6133000], [585000, 6134000]] } },
    { type: "Feature", properties: { well: 1 }, geometry: { type: "Point", coordinates: [586000, 6134000] } },
    { type: "Feature", properties: { empty: 1 }, geometry: null },
  ],
};

test("GeoJSON: parts, fields, the CRS; refusals", () => {
  const L = parseGeoJson("soils.geojson", JSON.stringify(utm));
  assert.deepEqual([L.epsg, L.kind, L.features.length], [25832, "mixed", 4], "the feature without a geometry is left out");
  assert.deepEqual(L.features.map((f) => [f.parts.polygons.length, f.parts.lines.length, f.parts.points.length]), [[1, 0, 0], [2, 0, 0], [0, 1, 0], [0, 0, 1]]);
  assert.equal(L.features[0].parts.polygons[0].length, 2, "outer ring and hole");
  assert.deepEqual(L.fields, [{ name: "soil", numeric: false }, { name: "cn", numeric: true }, { name: "well", numeric: true }]);
  assert.equal(L.features[0].id, "A");
  assert.deepEqual([epsgOfGeoJson({}), epsgOfGeoJson({ crs: { properties: { name: "urn:ogc:def:crs:OGC:1.3:CRS84" } } }), epsgOfGeoJson({ crs: { properties: { name: "EPSG:3857" } } }), epsgOfGeoJson({ crs: { properties: { name: "LOCAL" } } })], [4326, 4326, 3857, null]);
  assert.throws(() => parseGeoJson("x.json", "{"), /x\.json is not GeoJSON/);
  assert.throws(() => parseGeoJson("x.json", '{"type":"Topology"}'), /not a GeoJSON feature collection/);
  assert.throws(() => parseGeoJson("x.json", JSON.stringify({ ...utm, crs: { properties: { name: "LOCAL" } } })), /other than by an EPSG code/);
  assert.throws(() => parseGeoJson("x.json", '{"type":"FeatureCollection","features":[]}'), /no features with a geometry/);
  assert.equal(parseGeoJson("pt.json", '{"type":"Point","coordinates":[10.3,55.36]}').kind, "point", "a bare geometry");
});

test("placed on a projected model: the same CRS untouched, WGS 84 through proj4; inside, holes, the feature under a point", async () => {
  const model = await placement({ crs: "EPSG:25832" });
  const L = parseGeoJson("soils.geojson", JSON.stringify(utm));
  const same = await placeLayer(L, model);
  assert.equal(same, L.features, "one CRS: as they are");
  const [lon, lat] = model.toLonLat(581000, 6134000);
  const wgs = parseGeoJson("p.json", JSON.stringify({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [lon, lat] } }));
  const [[x, y]] = (await placeLayer(wgs, model))[0].parts.points;
  assert.ok(Math.abs(x - 581000) < 1e-3 && Math.abs(y - 6134000) < 1e-3, x + " " + y);
  await assert.rejects(placeLayer(L, null), /no coordinate system or map reference/);
  const poly = L.features[0].parts.polygons[0];
  assert.deepEqual([inPolygon(580100, 6133100, poly), inPolygon(580500, 6133500, poly), inPolygon(579000, 6133100, poly)], [true, false, false], "inside, in the hole, outside");
  assert.equal(featureAt(same, 582100, 6133100, 10).properties.soil, "C");
  assert.equal(featureAt(same, 584500, 6133505, 10).properties.cn, "85", "near the line");
  assert.equal(featureAt(same, 586003, 6134004, 10).properties.well, 1, "near the point");
  assert.equal(featureAt(same, 579000, 6133000, 10), null);
});
