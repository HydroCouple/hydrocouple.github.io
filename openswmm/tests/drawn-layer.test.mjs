// Feature layers drawn on the map (Plan B4): the GeoJSON a drawing writes reads back as an ordinary feature layer
// (features.mjs parseGeoJson), in the model's EPSG system or WGS 84, one feature per finished shape.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDrawnFeature, removeLastDrawn, drawnGeometryOf, drawnFileName } from "../drawn-layer.mjs";
import { parseGeoJson } from "../features.mjs";

test("a polygon layer in the model's EPSG system: closed rings, one feature per shape, the last one undone", () => {
  let text = addDrawnFeature(null, "polygon", [[715000, 4331000], [716000, 4331000], [716000, 4332000]], 32616);
  let doc = JSON.parse(text);
  assert.equal(drawnGeometryOf(doc), "polygon");
  assert.equal(doc.crs.properties.name, "urn:ogc:def:crs:EPSG::32616");
  let layer = parseGeoJson("domain.geojson", text);
  assert.deepEqual([layer.epsg, layer.kind, layer.features.length], [32616, "polygon", 1]);
  assert.deepEqual(layer.features[0].parts.polygons[0][0], [[715000, 4331000], [716000, 4331000], [716000, 4332000], [715000, 4331000]]);
  text = addDrawnFeature(doc, "polygon", [[1, 1], [2, 1], [2, 2], [1, 2]], 32616);
  doc = JSON.parse(text);
  assert.deepEqual(doc.features.map((f) => f.id), [1, 2]);
  assert.equal(parseGeoJson("domain.geojson", text).features.length, 2);
  assert.deepEqual(JSON.parse(removeLastDrawn(doc)).features.map((f) => f.id), [1]);
  assert.equal(removeLastDrawn(JSON.parse(removeLastDrawn(doc))), null, "no feature left: the layer goes");
  assert.throws(() => addDrawnFeature(doc, "line", [[0, 0], [1, 1]], 32616), /holds polygons, not lines/);
  assert.throws(() => addDrawnFeature(null, "polygon", [[0, 0], [1, 1]], 32616), /three corners/);
});

test("lines and points; WGS 84 without a crs member; file names", () => {
  const line = parseGeoJson("breaks.geojson", addDrawnFeature(null, "line", [[-84.5, 39.1], [-84.49, 39.11]]));
  assert.deepEqual([line.epsg, line.kind], [4326, "line"]);
  assert.deepEqual(line.features[0].parts.lines[0], [[-84.5, 39.1], [-84.49, 39.11]]);
  assert.throws(() => addDrawnFeature(null, "line", [[0, 0]]), /two vertices/);
  const point = parseGeoJson("wells.geojson", addDrawnFeature(null, "point", [715000, 4331000], 32616));
  assert.deepEqual([point.kind, point.features[0].parts.points[0]], ["point", [715000, 4331000]]);
  assert.equal(drawnGeometryOf({ type: "FeatureCollection", features: [] }), null, "a layer not drawn here");
  assert.equal(drawnFileName(" Study domain "), "Study_domain.geojson");
  assert.equal(drawnFileName("breaks.geojson"), "breaks.geojson");
  assert.equal(drawnFileName("///"), "drawn.geojson");
});
