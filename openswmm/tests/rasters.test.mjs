// Raster layers (interaction phase R0): GeoTIFFs written by GDAL 3.11.3 (workplans/openswmm-viz/r0/
// make-rasters.sh) read with the vendored geotiff.js — a DEFLATE, 64 × 64-tiled Float32 DEM in
// EPSG:25832 with no-data, and an LZW RGB raster in EPSG:4326 — their georeferencing, ranges and
// values at pixels and at model points (the same CRS, and reprojected through proj4); refusals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { openRaster, valueAt, pixelOf, extentOf, sampleAt, modelToRaster, epsgOf, defaultStyle, colorTable, rasterPixels, sampleLine, cellValues } from "../rasters.mjs";
import { placement } from "../crs.mjs";

const fixture = (name) => readFile(new URL("./fixtures/rasters/" + name, import.meta.url));
/** The DEM's formula at a cell's center (rows north to south), as make-rasters.sh wrote it (6 decimals, Float32). */
const dem = (row, col) => {
  const x = 579500 + (col + 0.5) * 50,
    y = 6132000 + (80 - row - 0.5) * 50;
  return Math.fround(+(10 + (x - 579500) / 1000 + 2 * Math.sin((y - 6132000) / 500)).toFixed(6));
};

test("a compressed, tiled Float32 DEM: georeferencing, no-data, range and values", async () => {
  const r = await openRaster("dem.tif", await fixture("dem.tif"));
  assert.deepEqual([r.width, r.height, r.bands.length, r.kind, r.epsg, r.nodata, r.origin, r.resolution], [150, 80, 1, "single", 25832, -9999, [579500, 6136000], [50, -50]]);
  assert.deepEqual(extentOf(r), [579500, 6132000, 587000, 6136000]);
  assert.equal(valueAt(r, 0, 2, 3), null, "no-data");
  assert.equal(valueAt(r, 0, -1, 10), null, "outside");
  for (const [row, col] of [
    [10, 10],
    [5, 0],
    [79, 149],
    [40, 77],
  ])
    assert.equal(valueAt(r, 0, col, row), dem(row, col), row + "," + col);
  let min = Infinity,
    max = -Infinity;
  for (let row = 0; row < 80; row++) for (let col = 0; col < 150; col++) if (row >= 5 || col >= 5) [min, max] = [Math.min(min, dem(row, col)), Math.max(max, dem(row, col))];
  assert.deepEqual(r.stats, [{ min, max }]);
  // A model in the raster's CRS: model points are raster coordinates.
  const model = await placement({ crs: "EPSG:25832" });
  assert.deepEqual((await modelToRaster(r, model))(580000, 6133000), [580000, 6133000]);
  const [inside, corner, beyond] = await sampleAt(r, model, [
    [579500 + 77.5 * 50, 6136000 - 40.5 * 50],
    [579510, 6135990],
    [600000, 6133000],
  ]);
  assert.deepEqual([inside, corner, beyond], [[dem(40, 77)], null, null]);
  assert.deepEqual(pixelOf(r, 579525, 6135975), [0.5, 0.5]);
});

test("an RGB raster in longitude/latitude, sampled from a projected model through proj4", async () => {
  const r = await openRaster("rgb.tif", await fixture("rgb.tif"));
  assert.deepEqual([r.width, r.height, r.bands.length, r.kind, r.epsg, r.nodata], [40, 20, 3, "rgb", 4326, null]);
  assert.deepEqual([valueAt(r, 0, 5, 3), valueAt(r, 1, 5, 3), valueAt(r, 2, 5, 3)], [30, 36, 200]);
  const model = await placement({ crs: "EPSG:25832" }); // Bellinge's
  const [lon, lat] = [10.3, 55.37];
  const [x, y] = model.fromLonLat(lon, lat);
  const [[R, G, B]] = await sampleAt(r, model, [[x, y]]);
  const col = Math.floor((lon - 10.25) / 0.003),
    row = Math.floor((55.39 - lat) / 0.003);
  assert.deepEqual([R, G, B], [6 * col, 12 * row, 200]);
});

test("refusals: not a GeoTIFF, no EPSG code, a local model", async () => {
  await assert.rejects(openRaster("x.tif", new TextEncoder().encode("not a tiff")), /x\.tif is not a readable GeoTIFF/);
  // A user-defined projection (code 32767: no EPSG), written by geotiff.js itself.
  const G = await import("../vendor/geotiff/geotiff.js").then((m) => m.default ?? m);
  const bare = G.writeArrayBuffer(new Float32Array(16).fill(1), { width: 4, height: 4, ModelPixelScale: [1, 1, 0], ModelTiepoint: [0, 0, 0, 100, 200, 0], GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32767 });
  await assert.rejects(openRaster("bare.tif", bare), /bare\.tif names no EPSG coordinate system/);
  const r = await openRaster("dem.tif", await fixture("dem.tif"));
  await assert.rejects(modelToRaster(r, null), /no coordinate system or map reference/);
  assert.deepEqual([epsgOf({ ProjectedCSTypeGeoKey: 25832 }), epsgOf({ GeographicTypeGeoKey: 4326 }), epsgOf({ ProjectedCSTypeGeoKey: 32767 }), epsgOf(null)], [25832, 4326, null, null]);
});

test("drawn over a view: one band through a ramp table, RGB as is, no-data and outside transparent", async () => {
  const r = await openRaster("dem.tif", await fixture("dem.tif"));
  const style = defaultStyle(r);
  assert.deepEqual(style, { band: 0, ramp: "terrain", invert: false, min: r.stats[0].min, max: r.stats[0].max });
  const red = (ramp, f, invert) => "rgb(" + Math.round(255 * (invert ? 1 - f : f)) + ",0,0)";
  const table = colorTable(red, "any", false);
  assert.deepEqual([...table.slice(0, 3), ...table.slice(765, 768)], [0, 0, 0, 255, 0, 0]);
  // A view of 160 × 80 screen pixels, one per raster pixel from its top-left corner (the last 10 columns beyond it).
  const px = rasterPixels(r, style, table, 160, 80, (x, y) => [579500 + (x + 0.5) * 50, 6136000 - (y + 0.5) * 50]);
  const at = (x, y) => [...px.slice(4 * (y * 160 + x), 4 * (y * 160 + x) + 4)];
  assert.deepEqual(at(2, 2), [0, 0, 0, 0], "no-data is transparent");
  assert.deepEqual(at(155, 40), [0, 0, 0, 0], "outside is transparent");
  const expect = (row, col) => Math.round((255 * (dem(row, col) - style.min)) / (style.max - style.min));
  assert.deepEqual(at(77, 40), [expect(40, 77), 0, 0, 255]);
  assert.deepEqual(at(149, 79), [expect(79, 149), 0, 0, 255]);
  // RGB: the bands themselves.
  const rgb = await openRaster("rgb.tif", await fixture("rgb.tif"));
  const p2 = rasterPixels(rgb, defaultStyle(rgb), table, 40, 20, (x, y) => [10.25 + (x + 0.5) * 0.003, 55.39 - (y + 0.5) * 0.003]);
  assert.deepEqual([...p2.slice(4 * (3 * 40 + 5), 4 * (3 * 40 + 5) + 4)], [30, 36, 200, 255]);
});

test("sampling for assignments: along a line, over cell footprints (mean, majority, under a pixel)", async () => {
  const r = await openRaster("dem.tif", await fixture("dem.tif"));
  const same = (x, y) => [x, y];
  const cx = (col) => 579500 + (col + 0.5) * 50,
    cy = (row) => 6136000 - (row + 0.5) * 50;
  // Along row 40's cell centers from column 10 to 30 (20 samples land at columns 10.5…29.5 + ½: 11…30).
  const line = [
    [cx(10), cy(40)],
    [cx(30), cy(40)],
  ];
  let mean = 0;
  for (let k = 0; k < 20; k++) mean += dem(40, Math.floor(10.5 + (20 * (k + 0.5)) / 20)) / 20;
  assert.ok(Math.abs(sampleLine(r, 0, same, line, 20) - mean) < 1e-9);
  assert.equal(sampleLine(r, 0, same, [[cx(1), cy(1)], [cx(3), cy(1)]], 4), null, "a no-data sample voids the line");
  assert.equal(sampleLine(r, 0, same, [[cx(1), cy(1)]], 4), null, "no length");
  // A square cell over columns 20–23 and rows 50–53 (16 pixel centers); a triangle half of it; a tiny cell.
  const sq = [
    [579500 + 20 * 50, 6136000 - 54 * 50],
    [579500 + 24 * 50, 6136000 - 54 * 50],
    [579500 + 24 * 50, 6136000 - 50 * 50],
    [579500 + 20 * 50, 6136000 - 50 * 50],
  ];
  let sum = 0;
  for (let row = 50; row < 54; row++) for (let col = 20; col < 24; col++) sum += dem(row, col);
  const tiny = [
    [cx(60) - 5, cy(30) - 5],
    [cx(60) + 5, cy(30) - 5],
    [cx(60), cy(30) + 5],
  ];
  const nodata = [
    [cx(0) - 20, cy(0) - 20],
    [cx(0) + 20, cy(0) - 20],
    [cx(0), cy(0) + 20],
  ];
  const { values, noData } = cellValues(r, 0, same, [sq, tiny, nodata]);
  assert.ok(Math.abs(values[0] - sum / 16) < 1e-9, "the mean of the 16 pixel centers inside");
  assert.equal(values[1], dem(30, 60), "smaller than a pixel: the pixel under the centroid");
  assert.deepEqual([values[2], noData], [null, 1]);
  // Majority: whole values; the RGB raster's red band is 6 × column.
  const rgb = await openRaster("rgb.tif", await fixture("rgb.tif"));
  const rx = (col) => 10.25 + col * 0.003,
    ry = (row) => 55.39 - row * 0.003;
  const wide = [
    [rx(4), ry(6)],
    [rx(7), ry(6)],
    [rx(7), ry(2)],
    [rx(4), ry(2)],
  ];
  const red = cellValues(rgb, 0, same, [wide], "majority").values[0];
  assert.ok([24, 30, 36].includes(red), "one of the columns' values: " + red);
});
