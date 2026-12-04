// Fetch terrain… (Plan B5): a DEM raster in the model's coordinate system, each cell center sampled from the study
// form's terrain sources (fetches mocked), written as a GeoTIFF that the raster layers read back in the model's EPSG.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { terrainRaster, rasterSize, lonLatBox, terrainNodata, terrainRasterLimit } from "../terrain.mjs";
import { writeGeoTiff } from "../geotiff-write.mjs";
import { openRaster } from "../rasters.mjs";
import { placement } from "../crs.mjs";

const model = await placement({ crs: "EPSG:32616" });
const toLonLat = (x, y) => model.toLonLat(x, y);
// 2 by 1.4 km around Cincinnati (UTM 16N).
const extent = [714141, 4330465, 716141, 4331865];

test("sizes and areas: the cell limit, the antimeridian", () => {
  assert.deepEqual(rasterSize(extent, 100), { width: 20, height: 14 });
  assert.deepEqual(rasterSize(extent, 30), { width: 67, height: 47 });
  assert.throws(() => rasterSize([0, 0, 1e6, 1e6], 1), new RegExp("at most " + terrainRasterLimit.toLocaleString("en-US")));
  assert.throws(() => rasterSize([0, 0, 0, 10], 1), /Choose an area/);
  const box = lonLatBox(extent, toLonLat);
  assert.ok(box.west < -84.52 && box.east > -84.501 && box.south < 39.097 && box.north > 39.109, JSON.stringify(box)); // 2 by 1.4 km
  assert.throws(() => lonLatBox([0, 0, 1, 1], () => [NaN, NaN]), /outside the model's coordinate system/);
});

test("a synthetic plane rises north; written, it reads back as a raster layer in EPSG:32616", async () => {
  const r = await terrainRaster({ source: "plane", slope: 0.01, extent, cell: 100, toLonLat });
  assert.deepEqual([r.dem.width, r.dem.height, r.missing], [20, 14, 0]);
  assert.deepEqual(r.dem.origin, [714141, 4331865]);
  assert.ok(Math.abs(r.dem.values[0] - (1400 - 50) * 0.01) < 1e-4, "the top row: 13.5 m");
  assert.ok(Math.abs(r.dem.values[13 * 20] - 50 * 0.01) < 1e-4, "the bottom row: 0.5 m");
  const tif = writeGeoTiff(r.dem, { epsg: 32616 });
  const raster = await openRaster("terrain.tif", tif);
  assert.deepEqual([raster.epsg, raster.width, raster.height], [32616, 20, 14]);
});

/** A 3DEP exportImage answer for the request: Float32 in WGS 84, z = f(lon, lat) at pixel centers. */
function usgsAnswer(url, f) {
  const q = new URL(url).searchParams;
  assert.equal(q.get("bboxSR"), "4326");
  const [west, south, east, north] = q.get("bbox").split(",").map(Number),
    [w, h] = q.get("size").split(",").map(Number);
  const sx = (east - west) / w,
    sy = (north - south) / h,
    values = new Float32Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) values[r * w + c] = f(west + (c + 0.5) * sx, north - (r + 0.5) * sy);
  return new Response(writeGeoTiff({ width: w, height: h, origin: [west, north], resolution: [sx, -sy], values }, { epsg: 4326 }));
}

test("3DEP: one request around the area, each cell its center's elevation; too many pixels refused", async (t) => {
  const f = (lon, lat) => 150 + (lat - 39) * 1000 + (lon + 85) * 100; // smooth: bilinear reproduces it
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => (calls++, usgsAnswer(url, f)));
  const r = await terrainRaster({ source: "usgs", extent, cell: 100, toLonLat }, () => {});
  assert.equal(calls, 1);
  assert.equal(r.missing, 0);
  for (const [row, col] of [[0, 0], [7, 11], [13, 19]]) {
    const [lon, lat] = toLonLat(extent[0] + (col + 0.5) * 100, extent[3] - (row + 0.5) * 100);
    assert.ok(Math.abs(r.dem.values[row * 20 + col] - f(lon, lat)) < 0.01, row + "," + col);
  }
  assert.ok(r.assets["usgs-3dep.tif"]);
  // 5 km by 790 m at 1 m: 3.95 million cells (within the limit), but over 6,000 3DEP pixels east to west.
  await assert.rejects(terrainRaster({ source: "usgs", extent: [710000, 4330000, 715000, 4330790], cell: 1, toLonLat }), /at most 4,000 pixels a side/);
});

/** A gzipped HGT tile whose height is its row from the south (0 … 3600). */
const hgtTile = () => {
  const raw = Buffer.alloc(3601 * 3601 * 2);
  for (let row = 0; row < 3601; row++) for (let col = 0; col < 3601; col++) raw.writeInt16BE(3600 - row, 2 * (row * 3601 + col));
  return gzipSync(raw);
};

test("Terrain Tiles: the tiles under the area; a tile missing (open sea) leaves no data there", async (t) => {
  const gz = hgtTile(),
    asked = [];
  // An area across the -84° meridian: N39W085 is served, N39W084 is not (403, as S3 answers).
  const across = [758000, 4330000, 761000, 4331000]; // -84° runs near x 759,434 here
  const [w] = toLonLat(across[0], across[1]),
    [e] = toLonLat(across[2], across[1]);
  assert.ok(w < -84 && e > -84, "the area straddles -84°: " + w + " " + e);
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url.split("/").pop());
    return /N39W085/.test(url) ? new Response(gz) : new Response("AccessDenied", { status: 403 });
  });
  const r = await terrainRaster({ source: "skadi", extent: across, cell: 100, toLonLat }, () => {});
  assert.deepEqual(asked.sort(), ["N39W084.hgt.gz", "N39W085.hgt.gz"]);
  assert.ok(r.missing > 0 && r.missing < r.dem.width * r.dem.height, "part of the area has no data: " + r.missing);
  const west = r.dem.values[0],
    east = r.dem.values[r.dem.width - 1];
  assert.ok(west > 0 && west < 3600, "the served tile's height: " + west);
  assert.equal(east, terrainNodata);
});

test("OpenTopography: its grid sampled; the key required and never kept", async (t) => {
  const box = lonLatBox(extent, toLonLat);
  const grid = (url) => {
    const q = new URL(url).searchParams,
      west = +q.get("west"),
      south = +q.get("south"),
      cs = 1 / 3600,
      nc = Math.ceil((+q.get("east") - west) / cs),
      nr = Math.ceil((+q.get("north") - south) / cs);
    const rows = Array.from({ length: nr }, () => Array(nc).fill("200").join(" "));
    return ["ncols " + nc, "nrows " + nr, "xllcorner " + west, "yllcorner " + south, "cellsize " + cs, "NODATA_value -9999", ...rows].join("\n");
  };
  t.mock.method(globalThis, "fetch", async (url) => (new URL(url).searchParams.get("API_Key") === "good" ? new Response(grid(url)) : new Response("bad", { status: 401 })));
  await assert.rejects(terrainRaster({ source: "opentopo", demtype: "COP30", extent, cell: 100, toLonLat }), /API key/);
  await assert.rejects(terrainRaster({ source: "opentopo", demtype: "COP30", extent, cell: 100, toLonLat }, () => {}, "wrong"), /rejected the API key/);
  const r = await terrainRaster({ source: "opentopo", demtype: "COP30", extent, cell: 100, toLonLat }, () => {}, "good");
  assert.ok(r.dem.values.every((z) => Math.abs(z - 200) < 1e-4));
  assert.ok(!new TextDecoder().decode(Object.values(r.assets)[0]).includes("good"), "the key is not in the kept grid");
  assert.ok(box.west < box.east);
});

// Ported from the removed study tests (B8): retries, the returned georeference and the HGT row order.
test("downloads retry dropped connections and server errors, not client errors", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    if (calls === 1) throw new TypeError("Failed to fetch");
    if (calls === 2) return new Response("busy", { status: 503 });
    return usgsAnswer(url, () => 5);
  });
  const r = await terrainRaster({ source: "usgs", extent, cell: 200, toLonLat }, () => {});
  assert.equal(calls, 3, "one 3DEP request, retried twice");
  assert.ok(r.dem.values.every((z) => z === 5));
  calls = 0;
  t.mock.method(globalThis, "fetch", async () => (calls++, new Response("missing", { status: 404 })));
  await assert.rejects(terrainRaster({ source: "usgs", extent, cell: 200, toLonLat }), /HTTP 404/);
  assert.equal(calls, 1, "a client error is not retried");
});

test("3DEP: the answer's own georeference, not the extent asked for", async (t) => {
  const f = (lon, lat) => 100 + (lat - 39) * 500 - (lon + 85) * 200;
  // The service answers a larger, shifted extent (as it may): the samples follow the TIFF's tie point.
  t.mock.method(globalThis, "fetch", async (url) => {
    const q = new URL(url).searchParams,
      [west, south, east, north] = q.get("bbox").split(",").map(Number),
      [w, h] = q.get("size").split(",").map(Number),
      sx = (east - west) / w,
      sy = (north - south) / h;
    const W = w + 20,
      H = h + 14,
      x0 = west - 7 * sx,
      y0 = north + 5 * sy,
      values = new Float32Array(W * H);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) values[r * W + c] = f(x0 + (c + 0.5) * sx, y0 - (r + 0.5) * sy);
    return new Response(writeGeoTiff({ width: W, height: H, origin: [x0, y0], resolution: [sx, -sy], values }, { epsg: 4326 }));
  });
  const r = await terrainRaster({ source: "usgs", extent, cell: 100, toLonLat }, () => {});
  const [lon, lat] = toLonLat(extent[0] + 50, extent[3] - 50);
  assert.ok(Math.abs(r.dem.values[0] - f(lon, lat)) < 0.01, r.dem.values[0] + " vs " + f(lon, lat));
});

test("Terrain Tiles: HGT rows run north to south", async (t) => {
  const gz = hgtTile(); // a row's height is its rows from the south edge (0 … 3600)
  t.mock.method(globalThis, "fetch", async () => new Response(gz));
  const r = await terrainRaster({ source: "skadi", extent, cell: 200, toLonLat }, () => {});
  for (const row of [0, r.dem.height - 1]) {
    const [, lat] = toLonLat(extent[0] + 100, extent[3] - (row + 0.5) * 200);
    assert.ok(Math.abs(r.dem.values[row * r.dem.width] - (lat - 39) * 3600) < 0.05, row + ": " + r.dem.values[row * r.dem.width]);
  }
  assert.ok(r.dem.values[0] > r.dem.values[(r.dem.height - 1) * r.dem.width], "north above south");
});
