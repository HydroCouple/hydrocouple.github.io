// Shapefiles as feature layers (Plan B3). The fixtures in fixtures/shapefiles were written by GDAL in the desktop's
// tests (openswmm.gui tests/unit/test_sublayer_fixtures.cpp: single_points = one point (1, 2) in EPSG:4326;
// tests/gui/test_mesh2dresultsexport.cpp: shp_depth = 8 triangles in UTM 18N with fields cell_id, t0001, t0002,
// t0003, max). The other cases are built here byte by byte from the ESRI Shapefile Technical Description (July
// 1998) and the dBASE III table layout.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { readShapefile, readShp, readDbf, epsgOfPrj, polygonsOf, shapefileSets, zipEntries, codePage } from "../shapefile.mjs";
import { placeLayer } from "../features.mjs";
import { placement } from "../crs.mjs";

const fixture = async (base) => {
  const out = {};
  for (const e of ["shp", "shx", "dbf", "prj", "cpg"])
    try {
      out[e] = new Uint8Array(await readFile(new URL("./fixtures/shapefiles/" + base + "." + e, import.meta.url)));
    } catch {}
  return out;
};

// ---- A spec writer for the hand-built cases -------------------------------------------------------------------
/** A .shp: `type` and records [{type, points: [[x, y, z?]], parts?: [start indexes]}] (type 0: a null shape). */
function writeShp(type, records) {
  const bodies = records.map((r) => {
    const t = r.type ?? type;
    if (t === 0) return [new DataView(new ArrayBuffer(4))].map((v) => (v.setInt32(0, 0, true), v.buffer))[0];
    const pts = r.points,
      z = [11, 13, 15, 18].includes(t);
    if (t === 1 || t === 11) {
      const v = new DataView(new ArrayBuffer(z ? 36 : 20));
      v.setInt32(0, t, true);
      v.setFloat64(4, pts[0][0], true);
      v.setFloat64(12, pts[0][1], true);
      if (z) v.setFloat64(20, pts[0][2], true), v.setFloat64(28, 0, true);
      return v.buffer;
    }
    const multipoint = t === 8 || t === 18,
      parts = multipoint ? [] : r.parts ?? [0],
      head = multipoint ? 40 : 44 + 4 * parts.length,
      size = head + 16 * pts.length + (z ? 16 + 8 * pts.length : 0);
    const v = new DataView(new ArrayBuffer(size));
    v.setInt32(0, t, true);
    const xs = pts.map((p) => p[0]),
      ys = pts.map((p) => p[1]);
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((b, k) => v.setFloat64(4 + 8 * k, b, true));
    if (multipoint) v.setInt32(36, pts.length, true);
    else {
      v.setInt32(36, parts.length, true);
      v.setInt32(40, pts.length, true);
      parts.forEach((s, k) => v.setInt32(44 + 4 * k, s, true));
    }
    pts.forEach((p, k) => {
      v.setFloat64(head + 16 * k, p[0], true);
      v.setFloat64(head + 16 * k + 8, p[1], true);
    });
    if (z) {
      const at = head + 16 * pts.length;
      v.setFloat64(at, Math.min(...pts.map((p) => p[2])), true);
      v.setFloat64(at + 8, Math.max(...pts.map((p) => p[2])), true);
      pts.forEach((p, k) => v.setFloat64(at + 16 + 8 * k, p[2], true));
    }
    return v.buffer;
  });
  const total = 100 + bodies.reduce((s, b) => s + 8 + b.byteLength, 0),
    out = new Uint8Array(total),
    v = new DataView(out.buffer);
  v.setInt32(0, 9994, false);
  v.setInt32(24, total / 2, false);
  v.setInt32(28, 1000, true);
  v.setInt32(32, type, true);
  let at = 100;
  bodies.forEach((b, k) => {
    v.setInt32(at, k + 1, false);
    v.setInt32(at + 4, b.byteLength / 2, false);
    out.set(new Uint8Array(b), at + 8);
    at += 8 + b.byteLength;
  });
  return out;
}
/** A .dbf: fields [{name, type, length}] and rows (arrays of raw strings; a row starting "*" is deleted). */
function writeDbf(fields, rows, encode = (s) => new TextEncoder().encode(s)) {
  const headerLength = 32 + 32 * fields.length + 1,
    recordLength = 1 + fields.reduce((s, f) => s + f.length, 0);
  const out = new Uint8Array(headerLength + recordLength * rows.length + 1).fill(0x20),
    v = new DataView(out.buffer);
  out.fill(0, 0, headerLength);
  out[0] = 3;
  v.setUint32(4, rows.length, true);
  v.setUint16(8, headerLength, true);
  v.setUint16(10, recordLength, true);
  fields.forEach((f, k) => {
    out.set(new TextEncoder().encode(f.name), 32 + 32 * k);
    out[32 + 32 * k + 11] = f.type.charCodeAt(0);
    out[32 + 32 * k + 16] = f.length;
  });
  out[headerLength - 1] = 0x0d;
  rows.forEach((row, r) => {
    let at = headerLength + r * recordLength;
    out[at++] = row.deleted ? 0x2a : 0x20;
    row.values.forEach((value, k) => {
      const bytes = encode(String(value)).subarray(0, fields[k].length);
      out.set(bytes, at);
      at += fields[k].length;
    });
  });
  out[out.length - 1] = 0x1a;
  return out;
}

test("the desktop's GDAL fixtures read as their tests wrote them", async () => {
  const points = readShapefile("single_points.shp", await fixture("single_points"));
  assert.equal(points.epsg, 4326, "GCS_WGS_1984");
  assert.equal(points.kind, "point");
  assert.deepEqual(points.features.map((f) => f.parts.points), [[[1, 2]]]);
  const depth = readShapefile("shp_depth.shp", await fixture("shp_depth"));
  assert.equal(depth.epsg, 32618, "WGS_1984_UTM_Zone_18N");
  assert.equal(depth.crs, "EPSG:32618");
  assert.equal(depth.kind, "polygon");
  assert.equal(depth.features.length, 8);
  assert.deepEqual(depth.fields.map((f) => [f.name, f.numeric]), [["cell_id", true], ["t0001", true], ["t0002", true], ["t0003", true], ["max", true]]);
  assert.deepEqual(depth.features.map((f) => f.properties.cell_id).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
  for (const f of depth.features) {
    assert.equal(f.parts.polygons.length, 1);
    const [ring] = f.parts.polygons[0];
    assert.equal(ring.length, 4, "a closed triangle");
    assert.deepEqual(ring[0], ring[3]);
  }
});

test("polygons: clockwise outer rings, their holes, two outers, one-way rings", () => {
  const outer = [[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]], // clockwise (x east, y north)
    hole = [[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]], // counterclockwise
    far = [[20, 0], [20, 5], [25, 5], [25, 0], [20, 0]];
  const shp = writeShp(5, [{ points: [...outer, ...hole], parts: [0, 5] }, { points: [...outer, ...far], parts: [0, 5] }, { points: [...hole], parts: [0] }]);
  const recs = readShp(shp);
  assert.deepEqual(recs[0].parts.polygons, [[outer, hole]], "the hole in its outer ring");
  assert.deepEqual(recs[1].parts.polygons, [[outer], [far]], "two outer rings, two polygons");
  assert.deepEqual(recs[2].parts.polygons, [[hole]], "a ring the other way on its own is an outer ring");
  assert.deepEqual(polygonsOf([outer, hole, [[50, 50], [56, 50], [56, 56], [50, 56], [50, 50]]]), [[outer, hole], [[[50, 50], [56, 50], [56, 56], [50, 56], [50, 50]]]], "a hole in no outer ring stands alone");
});

test("lines and points with Z; null shapes; the table's types, deleted rows and code page", () => {
  const lines = readShp(writeShp(13, [{ points: [[0, 0, 1], [1, 1, 2], [5, 5, 3], [6, 6, 4]], parts: [0, 2] }, { type: 0 }]));
  assert.deepEqual(lines.map((r) => r.id), [1], "the null shape is left out");
  assert.deepEqual(lines[0].parts.lines, [[[0, 0, 1], [1, 1, 2]], [[5, 5, 3], [6, 6, 4]]]);
  const multi = readShp(writeShp(18, [{ points: [[1, 2, 9], [3, 4, 8]] }]));
  assert.deepEqual(multi[0].parts.points, [[1, 2, 9], [3, 4, 8]]);
  const fields = [{ name: "NAME", type: "C", length: 10 }, { name: "DEPTH", type: "N", length: 8 }, { name: "WET", type: "L", length: 1 }, { name: "DAY", type: "D", length: 8 }];
  const table = readDbf(writeDbf(fields, [{ values: ["Elm St", "1.25", "T", "20261201"] }, { deleted: true, values: ["gone", "", "F", ""] }, { values: ["", "", "?", ""] }]));
  assert.deepEqual(table.fields.map((f) => f.name + f.type), ["NAMEC", "DEPTHN", "WETL", "DAYD"]);
  assert.deepEqual(table.rows, [{ NAME: "Elm St", DEPTH: 1.25, WET: true, DAY: "2026-12-01" }, null, { NAME: "", DEPTH: null, WET: null, DAY: null }]);
  // A deleted row's feature is left out of the layer.
  const layer = readShapefile("roads.shp", { shp: writeShp(1, [{ points: [[1, 1]] }, { points: [[2, 2]] }, { points: [[3, 3]] }]), dbf: writeDbf(fields, [{ values: ["a", "1", "T", ""] }, { deleted: true, values: ["b", "2", "F", ""] }, { values: ["c", "3", "F", ""] }]) });
  assert.deepEqual(layer.features.map((f) => [f.id, f.properties.NAME]), [[1, "a"], [3, "c"]]);
  assert.equal(layer.assumed, true, "no .prj: the model's coordinates");
  assert.equal(layer.crs, null);
  // Code pages: an ESRI number, a label; without .cpg UTF-8 when valid, else Windows-1252.
  assert.equal(codePage("1252"), "windows-1252");
  assert.equal(codePage("ANSI 1251"), "windows-1251");
  assert.equal(codePage("UTF-8"), "utf-8");
  assert.equal(codePage("88591"), "iso-8859-1");
  const latin = (s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
  const cafe = [{ name: "N", type: "C", length: 6 }];
  assert.equal(readDbf(writeDbf(cafe, [{ values: ["Café"] }], latin), "1252").rows[0].N, "Café");
  assert.equal(readDbf(writeDbf(cafe, [{ values: ["Café"] }], latin)).rows[0].N, "Café", "no .cpg, not UTF-8: Windows-1252");
  assert.equal(readDbf(writeDbf(cafe, [{ values: ["Café"] }])).rows[0].N, "Café", "no .cpg, valid UTF-8");
});

test("the .prj: EPSG from its top AUTHORITY or a common ESRI name, else its WKT; placed by proj4", async () => {
  assert.equal(epsgOfPrj('PROJCS["NAD83 / Ohio South (ftUS)",GEOGCS["NAD83",AUTHORITY["EPSG","4269"]],UNIT["US survey foot",0.3048006096012192],AUTHORITY["EPSG","3735"]]'), 3735);
  assert.equal(epsgOfPrj('PROJCS["NAD_1983_UTM_Zone_16N",GEOGCS["GCS_North_American_1983"]]'), 26916);
  assert.equal(epsgOfPrj('PROJCS["WGS_1984_UTM_Zone_16N",GEOGCS["GCS_WGS_1984"]]'), 32616);
  assert.equal(epsgOfPrj('PROJCS["WGS_1984_UTM_Zone_5S",GEOGCS["GCS_WGS_1984"]]'), 32705);
  assert.equal(epsgOfPrj(""), null);
  const ohio =
    'PROJCS["NAD_1983_StatePlane_Ohio_South_FIPS_3402_Feet",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic"],PARAMETER["False_Easting",1968500.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-82.5],PARAMETER["Standard_Parallel_1",38.73333333333333],PARAMETER["Standard_Parallel_2",40.03333333333333],PARAMETER["Latitude_Of_Origin",38.0],UNIT["Foot_US",0.3048006096012192]]';
  assert.equal(epsgOfPrj(ohio), null, "an ESRI State Plane name: no code, the WKT is kept");
  const shp = writeShp(1, [{ points: [[1397583.716, 408127.071]] }]); // Cincinnati in Ohio South (ftUS)
  const byWkt = readShapefile("city.shp", { shp, prj: new TextEncoder().encode(ohio) });
  assert.equal(byWkt.crs, ohio);
  const model = await placement({ crs: "EPSG:32616" });
  const [[x, y]] = (await placeLayer(byWkt, model))[0].parts.points;
  const [lon, lat] = model.toLonLat(x, y);
  assert.ok(Math.abs(lon + 84.512) < 1e-6 && Math.abs(lat - 39.1031) < 1e-6, lon + ", " + lat);
  // Without a .prj the layer is in the model's coordinates.
  const plain = readShapefile("city.shp", { shp });
  assert.deepEqual((await placeLayer(plain, model))[0].parts.points, [[1397583.716, 408127.071]]);
});

test("picked files group by name; a zip's feature files, folders dropped unless names would collide", async () => {
  const { sets, others } = shapefileSets([["roads.shp", 1], ["roads.DBF", 2], ["roads.prj", 3], ["parks.geojson", 4], ["notes.txt", 5]]);
  assert.deepEqual(sets, { roads: { shp: 1, dbf: 2, prj: 3 } });
  assert.deepEqual(others, [["parks.geojson", 4], ["notes.txt", 5]]);
  const Zip = (await import("../vendor/zip/jszip.min.js")).default;
  const zip = new Zip();
  zip.file("data/roads.shp", "s");
  zip.file("data/roads.dbf", "d");
  zip.file("a/parks.shp", "1");
  zip.file("b/parks.shp", "2");
  zip.file("readme.txt", "x");
  zip.file("__MACOSX/data/._roads.shp", "fork");
  const entries = await zipEntries(await zip.generateAsync({ type: "uint8array" }), Zip);
  assert.deepEqual(entries.map(([n]) => n).sort(), ["a_parks.shp", "b_parks.shp", "roads.dbf", "roads.shp"]);
});

test("features the model's coordinate system cannot hold are left out and counted", async () => {
  const { placeable } = await import("../features.mjs");
  const model = await placement({ crs: "EPSG:32616" });
  const layer = { name: "far.geojson", epsg: 4326, features: [{ id: 1, parts: { points: [[1, 2]], lines: [], polygons: [] }, properties: {} }, { id: 2, parts: { points: [[-84.512, 39.1031]], lines: [], polygons: [] }, properties: {} }] };
  const placed = await placeLayer(layer, model);
  assert.deepEqual(placed.map((f) => f.id), [2], "(1°, 2°) is Infinity in UTM 16N");
  assert.equal(placed.unplaced, 1);
  assert.equal(placeable([{ parts: { points: [], lines: [[[0, 0], [NaN, 1]]], polygons: [] } }]).unplaced, 1, "a line with a NaN vertex");
});
