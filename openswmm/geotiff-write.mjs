/**
 * A minimal GeoTIFF writer for a DEM (a burned DEM to save or reopen as a raster layer): one band of Float32, one
 * uncompressed strip, little-endian classic TIFF, georeferenced by ModelTiepoint and ModelPixelScale (north-up, the
 * tie point at the top-left corner, pixels as areas), a projected EPSG code in the GeoKeys, and the no-data value as
 * GDAL_NODATA. What rasters.mjs openRaster (geotiff.js) and GDAL read. Uncompressed because a browser's only DEFLATE
 * (CompressionStream) is asynchronous: a 4000 × 4000 DEM is 64 MB. No DOM.
 */

const SHORT = 3,
  LONG = 4,
  ASCII = 2,
  DOUBLE = 12;

/**
 * The GeoTIFF bytes (Uint8Array) of `dem` (mesh-terrain.mjs's `{width, height, origin: [left, top], resolution: [dx,
 * dy < 0], values, nodata}`; values rounded to Float32) in projected CRS EPSG:`epsg`. Throws for a DEM that is not
 * north-up, values that do not fill it, an EPSG code outside 1–65535 or a raster over 4 GB.
 */
export function writeGeoTiff(dem, { epsg }) {
  const { width, height, values } = dem,
    [dx, dy] = dem.resolution,
    [x0, y0] = dem.origin;
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error("A GeoTIFF needs a positive whole width and height.");
  if (!(values && values.length === width * height)) throw new Error("The DEM's values do not fill " + width + " × " + height + " pixels.");
  if (!(dx > 0 && dy < 0) || ![dx, dy, x0, y0].every(Number.isFinite)) throw new Error("Only a north-up DEM can be written.");
  if (!(Number.isInteger(epsg) && epsg > 0 && epsg < 65536)) throw new Error("Name the DEM's EPSG code.");
  const bytesData = width * height * 4;
  if (bytesData > 0xffffffff - 4096) throw new Error("The DEM is too large for a classic GeoTIFF (over 4 GB).");
  const nodata = dem.nodata === null || dem.nodata === undefined ? null : new TextEncoder().encode(String(dem.nodata) + "\0");

  // Entries in tag order: [tag, type, count, value (inline) or bytes (written after the directory)].
  const entries = [
    [256, LONG, 1, width],
    [257, LONG, 1, height],
    [258, SHORT, 1, 32], // BitsPerSample
    [259, SHORT, 1, 1], // Compression: none
    [262, SHORT, 1, 1], // PhotometricInterpretation: BlackIsZero
    [273, LONG, 1, 0], // StripOffsets (patched below)
    [277, SHORT, 1, 1], // SamplesPerPixel
    [278, LONG, 1, height], // RowsPerStrip
    [279, LONG, 1, bytesData], // StripByteCounts
    [284, SHORT, 1, 1], // PlanarConfiguration: chunky
    [339, SHORT, 1, 3], // SampleFormat: IEEE floating point
    [33550, DOUBLE, 3, [dx, -dy, 0]], // ModelPixelScale
    [33922, DOUBLE, 6, [0, 0, 0, x0, y0, 0]], // ModelTiepoint: pixel (0, 0) at the top-left corner
    // GeoKeyDirectory: version 1.1.0, 3 keys: GTModelType projected, GTRasterType PixelIsArea, ProjectedCSType.
    [34735, SHORT, 16, [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg]],
  ];
  if (nodata) entries.push([42113, ASCII, nodata.length, nodata]); // GDAL_NODATA
  const size = { [SHORT]: 2, [LONG]: 4, [ASCII]: 1, [DOUBLE]: 8 },
    ifd = 8,
    extraAt = ifd + 2 + entries.length * 12 + 4;
  let extra = extraAt;
  const placed = entries.map(([tag, type, count, value]) => {
    const n = size[type] * count;
    if (n <= 4) return { tag, type, count, value, at: null };
    const at = extra;
    extra += n + (n % 2); // word-aligned
    return { tag, type, count, value, at };
  });
  const dataAt = Math.ceil(extra / 8) * 8,
    buffer = new ArrayBuffer(dataAt + bytesData),
    dv = new DataView(buffer),
    bytes = new Uint8Array(buffer);
  placed.find((e) => e.tag === 273).value = dataAt;
  bytes.set([0x49, 0x49]); // "II": little-endian
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifd, true);
  dv.setUint16(ifd, placed.length, true);
  const put = (at, type, list) =>
    list.forEach((v, i) => {
      if (type === SHORT) dv.setUint16(at + 2 * i, v, true);
      else if (type === LONG) dv.setUint32(at + 4 * i, v, true);
      else if (type === DOUBLE) dv.setFloat64(at + 8 * i, v, true);
      else dv.setUint8(at + i, v);
    });
  placed.forEach((e, i) => {
    const at = ifd + 2 + 12 * i,
      list = typeof e.value === "number" ? [e.value] : Array.from(e.value);
    dv.setUint16(at, e.tag, true);
    dv.setUint16(at + 2, e.type, true);
    dv.setUint32(at + 4, e.count, true);
    if (e.at === null) put(at + 8, e.type, list);
    else {
      dv.setUint32(at + 8, e.at, true);
      put(e.at, e.type, list);
    }
  });
  dv.setUint32(ifd + 2 + 12 * placed.length, 0, true); // no next directory
  if (new Uint8Array(Uint16Array.of(1).buffer)[0] === 1) new Float32Array(buffer, dataAt, width * height).set(values);
  else for (let i = 0; i < values.length; i++) dv.setFloat32(dataAt + 4 * i, values[i], true);
  return bytes;
}
