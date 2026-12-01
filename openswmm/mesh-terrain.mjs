/**
 * Terrain for Generate Mesh (interaction phase M2b), as the desktop prepares it (meshgenerationdialog.cpp
 * steps 4, 10–11; terrainlocalcopy, dtmsampler, terrainerrorfield): the averaged reference (the DEM window
 * block-averaged to the averaging size), bilinear sampling with no-data refused, the native job's node grid
 * (heights × the Z factor, gaps filled so every delivered vertex has a height), and the automatic elevation
 * tolerance. No DOM.
 *
 * A DEM here is one band in the model CRS: `{width, height, origin: [x, y] (top-left corner), resolution:
 * [dx, dy] (dy < 0, north up), values (typed array, row-major from the top), nodata (number or null)}`.
 */

/** One band of a raster layer (rasters.mjs openRaster) as a DEM. */
export function demOf(r, band = 0) {
  return { width: r.width, height: r.height, origin: [r.origin[0], r.origin[1]], resolution: [r.resolution[0], r.resolution[1]], values: r.bands[band], nodata: r.nodata ?? null };
}
const valid = (dem, v) => Number.isFinite(v) && v !== dem.nodata;

/**
 * The averaged reference: the window over `box` ([x0, y0, x1, y1]) plus 64 pixels, averaged over blocks of
 * floor(size / pixel) pixels with no-data ignored (terrainlocalcopy averageToCellSize); one-pixel blocks are
 * a crop. Returns `{dem, decimation}` (no-data as NaN) or `{error}`.
 */
export function averagedDem(dem, size, box) {
  const [dx, dy] = dem.resolution;
  if (!(dx > 0 && dy < 0)) return { error: "The terrain raster must be north-up with square-ish pixels." };
  const c0 = Math.max(0, Math.floor((box[0] - dem.origin[0]) / dx) - 64),
    c1 = Math.min(dem.width - 1, Math.ceil((box[2] - dem.origin[0]) / dx) + 64),
    r0 = Math.max(0, Math.floor((box[3] - dem.origin[1]) / dy) - 64),
    r1 = Math.min(dem.height - 1, Math.ceil((box[1] - dem.origin[1]) / dy) + 64);
  if (c1 < c0 || r1 < r0) return { error: "The terrain raster does not overlap the meshing domain." };
  const d = Math.max(1, Math.floor(size / dx)),
    w = Math.floor((c1 - c0 + 1) / d),
    h = Math.floor((r1 - r0 + 1) / d);
  if (w < 1 || h < 1) return { error: "The averaging size is larger than the terrain window." };
  const values = new Float64Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let sum = 0,
        n = 0;
      for (let b = 0; b < d; b++)
        for (let a = 0; a < d; a++) {
          const v = dem.values[(r0 + j * d + b) * dem.width + c0 + i * d + a];
          if (valid(dem, v)) {
            sum += v;
            n++;
          }
        }
      values[j * w + i] = n ? sum / n : NaN;
    }
  return {
    dem: { width: w, height: h, origin: [dem.origin[0] + c0 * dx, dem.origin[1] + r0 * dy], resolution: [d * dx, d * dy], values, nodata: null },
    decimation: d,
  };
}

/**
 * Bilinear height between the four nearest pixel centers (DtmSampler::sample): NaN outside the raster or when
 * any supporting pixel is no-data; neighbors past the edge clamp to the edge pixel.
 */
export function demSampler(dem) {
  const [dx, dy] = dem.resolution,
    W = dem.width,
    H = dem.height;
  return (x, y) => {
    const col = (x - dem.origin[0]) / dx,
      row = (y - dem.origin[1]) / dy;
    if (!(col >= 0 && col <= W && row >= 0 && row <= H)) return NaN;
    const fx = col - 0.5,
      fy = row - 0.5,
      i0 = Math.floor(fx),
      j0 = Math.floor(fy),
      tx = fx - i0,
      ty = fy - j0;
    const at = (i, j) => dem.values[Math.min(Math.max(j, 0), H - 1) * W + Math.min(Math.max(i, 0), W - 1)];
    const v00 = at(i0, j0),
      v10 = at(i0 + 1, j0),
      v01 = at(i0, j0 + 1),
      v11 = at(i0 + 1, j0 + 1);
    if (![v00, v10, v01, v11].every((v) => valid(dem, v))) return NaN;
    return (1 - ty) * ((1 - tx) * v00 + tx * v10) + ty * ((1 - tx) * v01 + tx * v11);
  };
}

/**
 * The native job's raster (west to east, then south to north; heights × `zFactor`) on the DEM's pixel centers,
 * covering `box` with a node to spare on each side. Gaps (no-data, or nodes past the DEM) take the mean of
 * their filled neighbors, front by front, so the job always finds a height; the delivered vertices are sampled
 * again from the DEM afterwards (mesh-finish.mjs). Returns the raster or `{error}`.
 */
/** The desktop's pixel window of `box` (its terrain fields' reads): the pixel envelope, clipped to the raster. */
function pixelWindow(dem, box) {
  const dx = dem.resolution[0],
    dy = -dem.resolution[1],
    clamp = (v, n) => Math.min(Math.max(v, 0), n);
  return {
    dx,
    dy,
    c0: clamp(Math.floor((box[0] - dem.origin[0]) / dx), dem.width),
    c1: clamp(Math.ceil((box[2] - dem.origin[0]) / dx), dem.width),
    r0: clamp(Math.floor((dem.origin[1] - box[3]) / dy), dem.height),
    r1: clamp(Math.ceil((dem.origin[1] - box[1]) / dy), dem.height),
  };
}

/**
 * The desktop's Legacy block sizing grid (TerrainSizeField::buildFromFile): the DEM's pixels over the pixel envelope of
 * `box`, clipped to the raster, as MeshKit's node grid (node 0, 0 the south-west pixel's center), heights times
 * `zFactor`, NoData kept unknown (NaN). Returns `{columns, rows, x, y, dx, dy, heights}` or `{error}`.
 */
export function blockGrid(dem, box, zFactor, d = 1) {
  const { dx, dy, c0, c1, r0, r1 } = pixelWindow(dem, box);
  if (d > 1) return averagedGrid(dem, { dx, dy, c0, c1, r0, r1 }, zFactor, d);
  const columns = c1 - c0,
    rows = r1 - r0;
  if (!(dx > 0 && dy > 0)) return { error: "The terrain raster must be north-up." };
  if (!(columns > 0 && rows > 0)) return { error: "The terrain raster does not cover the meshing domain." };
  if (columns > 16384 || rows > 16384 || columns * rows > 16_000_000)
    return { error: "The terrain grid for Legacy block sizing is too large for the browser's mesher (" + columns + " × " + rows + " pixels; at most 16 million). Use the adaptive method or a coarser raster." };
  const heights = new Float64Array(columns * rows);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++) {
      const v = dem.values[(r1 - 1 - j) * dem.width + c0 + i];
      heights[j * columns + i] = valid(dem, v) ? v * zFactor : NaN;
    }
  return { columns, rows, x: dem.origin[0] + (c0 + 0.5) * dx, y: dem.origin[1] - (r1 - 0.5) * dy, dx, dy, heights };
}

// The window d times coarser for the break-line detector: each node the mean of the known pixels of its d by d block
// (aligned to the window's top-left), at the block's center; a block with none is unknown. The desktop reads it with
// GDAL's averaging (and the raster's overviews when present), the same when the window divides into whole blocks.
function averagedGrid(dem, w, zFactor, d) {
  const columns = Math.ceil((w.c1 - w.c0) / d),
    rows = Math.ceil((w.r1 - w.r0) / d);
  if (!(w.dx > 0 && w.dy > 0)) return { error: "The terrain raster must be north-up." };
  if (!(columns > 0 && rows > 0)) return { error: "The terrain raster does not cover the meshing domain." };
  const heights = new Float64Array(columns * rows);
  for (let j = 0; j < rows; j++) {
    const top = w.r0 + (rows - 1 - j) * d;
    for (let i = 0; i < columns; i++) {
      let sum = 0,
        n = 0;
      for (let r = top; r < Math.min(top + d, w.r1); r++)
        for (let c = w.c0 + i * d; c < Math.min(w.c0 + (i + 1) * d, w.c1); c++) {
          const v = dem.values[r * dem.width + c];
          if (valid(dem, v)) {
            sum += v;
            n++;
          }
        }
      heights[j * columns + i] = n ? (sum / n) * zFactor : NaN;
    }
  }
  const x = dem.origin[0] + (w.c0 + d / 2) * w.dx,
    y = dem.origin[1] - (w.r0 + (rows - 1) * d + d / 2) * w.dy;
  return { columns, rows, x, y, dx: d * w.dx, dy: d * w.dy, heights };
}

/**
 * The median residual of the desktop's 16 by 16 pixel planes over `box`'s window (TerrainErrorField
 * leafResidualQuantile(0.5)): per leaf with 16 or more pixels and none unknown, the largest |z - plane| of its least
 * squares plane through the pixel centers; heights times `zFactor`. NaN when no leaf qualifies.
 */
export function leafResidualMedian(dem, box, zFactor) {
  const w = pixelWindow(dem, box),
    errors = [];
  for (let y = w.r0; y < w.r1; y += 16)
    for (let x = w.c0; x < w.c1; x += 16) {
      const pts = [];
      let missing = 0;
      for (let r = y; r < Math.min(y + 16, w.r1); r++)
        for (let c = x; c < Math.min(x + 16, w.c1); c++) {
          const v = dem.values[r * dem.width + c];
          if (valid(dem, v)) pts.push([dem.origin[0] + (c + 0.5) * w.dx, dem.origin[1] - (r + 0.5) * w.dy, v * zFactor]);
          else missing++;
        }
      if (missing || pts.length < 16) continue;
      let sx = 0,
        sy = 0,
        sz = 0;
      for (const [px, py, pz] of pts) (sx += px), (sy += py), (sz += pz);
      (sx /= pts.length), (sy /= pts.length), (sz /= pts.length);
      let xx = 0,
        xy = 0,
        yy = 0,
        xz = 0,
        yz = 0;
      for (const [px, py, pz] of pts) {
        const ex = px - sx,
          ey = py - sy,
          ez = pz - sz;
        (xx += ex * ex), (xy += ex * ey), (yy += ey * ey), (xz += ex * ez), (yz += ey * ez);
      }
      let a = 0,
        b = 0;
      const det = xx * yy - xy * xy;
      if (det > 1e-14 * xx * yy && det > 0) (a = (xz * yy - yz * xy) / det), (b = (yz * xx - xz * xy) / det);
      else if (xx >= yy && xx > 0) a = xz / xx;
      else if (yy > 0) b = yz / yy;
      const c0 = sz - a * sx - b * sy;
      let e = 0;
      for (const [px, py, pz] of pts) e = Math.max(e, Math.abs(pz - (c0 + a * px + b * py)));
      errors.push(e);
    }
  if (!errors.length) return NaN;
  errors.sort((p, q) => p - q);
  return errors[Math.min(errors.length - 1, Math.floor(0.5 * (errors.length - 1)))];
}

export function nativeRaster(dem, box, zFactor) {
  const [rx, ry] = dem.resolution,
    dx = rx,
    dy = -ry;
  if (!(dx > 0 && dy > 0)) return { error: "The terrain raster must be north-up." };
  const i0 = Math.floor((box[0] - dem.origin[0]) / dx - 0.5) - 1,
    i1 = Math.ceil((box[2] - dem.origin[0]) / dx - 0.5) + 1,
    rTop = Math.floor((dem.origin[1] - box[3]) / dy - 0.5) - 1,
    rBottom = Math.ceil((dem.origin[1] - box[1]) / dy - 0.5) + 1;
  const columns = i1 - i0 + 1,
    rows = rBottom - rTop + 1;
  if (columns > 16384 || rows > 16384 || columns * rows > 16_000_000)
    return { error: "The terrain grid over the meshing domain is too large for the browser's mesher (" + columns + " × " + rows + " nodes; at most 16 million). Choose a larger averaging size." };
  const heights = new Float64Array(columns * rows);
  let any = false;
  for (let j = 0; j < rows; j++) {
    const r = rBottom - j;
    for (let i = 0; i < columns; i++) {
      const c = i0 + i,
        v = c >= 0 && c < dem.width && r >= 0 && r < dem.height ? dem.values[r * dem.width + c] : NaN;
      heights[j * columns + i] = valid(dem, v) ? v * zFactor : NaN;
      any ||= valid(dem, v);
    }
  }
  if (!any) return { error: "The terrain raster has no values over the meshing domain." };
  let front = [];
  const nbrs = (k) => {
    const i = k % columns,
      j = (k - i) / columns,
      out = [];
    if (i > 0) out.push(k - 1);
    if (i + 1 < columns) out.push(k + 1);
    if (j > 0) out.push(k - columns);
    if (j + 1 < rows) out.push(k + columns);
    return out;
  };
  const pending = new Uint8Array(heights.length);
  for (let k = 0; k < heights.length; k++) if (Number.isNaN(heights[k]) && nbrs(k).some((n) => !Number.isNaN(heights[n]))) (pending[k] = 1), front.push(k);
  while (front.length) {
    const values = front.map((k) => {
      let s = 0,
        n = 0;
      for (const m of nbrs(k))
        if (!Number.isNaN(heights[m])) {
          s += heights[m];
          n++;
        }
      return s / n;
    });
    front.forEach((k, i) => (heights[k] = values[i]));
    const next = [];
    for (const k of front)
      for (const m of nbrs(k))
        if (Number.isNaN(heights[m]) && !pending[m]) {
          pending[m] = 1;
          next.push(m);
        }
    front = next;
  }
  return { columns, rows, x: dem.origin[0] + (i0 + 0.5) * dx, y: dem.origin[1] - (rBottom + 0.5) * dy, dx, dy, heights };
}

/**
 * The DEM's height increment: the Z factor when every value is a whole number over at least one unit, else 0. Over
 * `box`'s pixel window when given (the desktop reads the full DEM over the domain), else every value.
 */
export function verticalQuantum(dem, zFactor, box) {
  const w = box ? pixelWindow(dem, box) : { c0: 0, c1: dem.width, r0: 0, r1: dem.height };
  let lo = Infinity,
    hi = -Infinity;
  for (let r = w.r0; r < w.r1; r++)
    for (let c = w.c0; c < w.c1; c++) {
      const v = dem.values[r * dem.width + c];
      if (!valid(dem, v)) continue;
      if (!Number.isInteger(v)) return 0;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  return hi - lo >= 1 ? zFactor : 0;
}

/** The automatic elevation tolerance in mesh Z units: 0.1 m or three height increments, the larger. */
export const automaticTolerance = (dem, zFactor, zMetersPerUnit, box) => Math.max(0.1 / zMetersPerUnit, 3 * verticalQuantum(dem, zFactor, box));
