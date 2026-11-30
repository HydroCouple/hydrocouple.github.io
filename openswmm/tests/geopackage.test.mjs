// GeoPackage feature layers (interaction phase F1): a GeoPackage written by GDAL 3.11.3 (workplans/
// openswmm-viz/f1/make-gpkg.sh: soils, two polygons in EPSG:25832 promoted to MultiPolygon, one with a
// hole; wells, two points in EPSG:4326) read with sql.js into the layers features.mjs gives a GeoJSON
// file — the feature tables, their EPSG codes, the attribute fields, the geometry — and refusals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { readGeoPackage, readGpkgGeometry } from "../geopackage.mjs";
import { inPolygon } from "../features.mjs";

test("a GDAL GeoPackage: two feature tables, their CRS, fields and geometry", async () => {
  const layers = await readGeoPackage("layers.gpkg", new Uint8Array(await readFile(new URL("./fixtures/features/layers.gpkg", import.meta.url))));
  assert.deepEqual(layers.map((L) => [L.name, L.epsg, L.kind, L.features.length]), [["soils", 25832, "polygon", 2], ["wells", 4326, "point", 2]]);
  const [soils, wells] = layers;
  assert.deepEqual(soils.fields, [{ name: "soil", numeric: false }, { name: "cn", numeric: true }]);
  assert.deepEqual(wells.fields, [{ name: "name", numeric: false }, { name: "depth", numeric: true }]);
  assert.deepEqual(soils.features.map((f) => f.properties), [{ soil: "B", cn: 70 }, { soil: "C", cn: 80 }]);
  const poly = soils.features[0].parts.polygons[0];
  assert.equal(poly.length, 2, "outer ring and hole");
  assert.deepEqual([inPolygon(580600, 6132900, poly), inPolygon(581400, 6133700, poly)], [true, false]);
  assert.deepEqual(wells.features.map((f) => f.parts.points[0]), [[10.3, 55.33], [10.34, 55.33]]);
  assert.deepEqual(wells.features.map((f) => f.properties.depth), [12.5, 30.25]);
});

test("refusals and empty geometries", async () => {
  await assert.rejects(readGeoPackage("x.gpkg", new TextEncoder().encode("not sqlite")), /x\.gpkg is not a GeoPackage/);
  assert.throws(() => readGpkgGeometry(new Uint8Array([1, 2, 3, 4])), /Not a GeoPackage geometry/);
  assert.equal(readGpkgGeometry(new Uint8Array([0x47, 0x50, 0, 0x11, 0, 0, 0, 0])), null, "the empty flag");
});
