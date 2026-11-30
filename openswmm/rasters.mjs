/**
 * Raster layers (interaction phase R0, model layer, no DOM), as the desktop's GISRasterLayer reads a
 * GDAL dataset: a GeoTIFF's bands, size, georeferencing (north-up), no-data value, EPSG code and kind
 * (one band; RGB; a palette), each band's range, and values at pixels or at model points (the model's
 * placement → longitude/latitude → the raster's CRS, through proj4; one CRS needs no detour). Read with
 * the vendored geotiff.js (vendor/geotiff, MIT), loaded on demand. Sampling here is what R1–R3 assign.
 */
import { placement } from "./crs.mjs";

let library;
/** geotiff.js is a UMD file: the CommonJS export under Node, a global in a browser module. */
const geotiff = () =>
  (library ??= import("./vendor/geotiff/geotiff.js").then((m) => (m.default?.fromArrayBuffer ? m.default : m.fromArrayBuffer ? m : globalThis.GeoTIFF)));

/** At most this many samples (bands × pixels) are held in memory per raster. */
export const MAX_SAMPLES = 25_000_000;

/** The EPSG code a GeoTIFF's geokeys name (projected, else geographic), or null. */
export function epsgOf(geoKeys) {
  const code = geoKeys?.ProjectedCSTypeGeoKey ?? geoKeys?.GeographicTypeGeoKey;
  return Number.isInteger(code) && code > 0 && code < 32767 ? code : null;
}

/**
 * Open GeoTIFF `bytes` (Uint8Array or ArrayBuffer): {name, width, height, bands: [typed array per band],
 * kind ("single" | "rgb" | "palette"), palette (r, g, b 0–255 per index) or null, nodata (number or null),
 * epsg, origin [x, y] (the top-left corner), resolution [dx, dy] (dy < 0 for north-up), stats: [{min,
 * max}] per band over valid values}. Throws for a rotated raster, one without an EPSG code, or one too
 * large to hold.
 */
export async function openRaster(name, bytes) {
  const G = await geotiff();
  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let tiff, image;
  try {
    tiff = await G.fromArrayBuffer(buffer);
    image = await tiff.getImage();
  } catch (e) {
    throw new Error(name + " is not a readable GeoTIFF: " + (e.message || e));
  }
  const fd = image.fileDirectory;
  const width = image.getWidth(),
    height = image.getHeight(),
    count = image.getSamplesPerPixel();
  if (width * height * count > MAX_SAMPLES) throw new Error(name + " is too large to open here (" + width + " × " + height + " × " + count + " samples; at most " + MAX_SAMPLES.toLocaleString() + ").");
  // Tags through the directory (geotiff.js 3: eager values by getValue, deferred arrays by loadValue).
  const tag = async (name) => (fd.hasTag(name) ? await fd.loadValue(name) : undefined);
  const transform = await tag("ModelTransformation");
  if (transform && (transform[1] !== 0 || transform[4] !== 0)) throw new Error(name + " is rotated; only north-up rasters can be shown.");
  let origin, resolution;
  try {
    origin = image.getOrigin();
    resolution = image.getResolution();
  } catch {
    throw new Error(name + " has no georeferencing (tie point and pixel scale).");
  }
  const epsg = epsgOf(image.getGeoKeys());
  if (!epsg) throw new Error(name + " names no EPSG coordinate system.");
  const raw = image.getGDALNoData(),
    nodata = raw === null || raw === undefined || !Number.isFinite(Number(raw)) ? null : Number(raw);
  const bands = await image.readRasters({ interleave: false });
  const photometric = fd.getValue("PhotometricInterpretation"),
    colorMap = photometric === 3 ? await tag("ColorMap") : undefined,
    kind = colorMap ? "palette" : photometric === 2 && count >= 3 ? "rgb" : "single";
  let palette = null;
  if (kind === "palette") {
    const n = colorMap.length / 3;
    palette = Array.from({ length: n }, (_, i) => [colorMap[i] >> 8, colorMap[n + i] >> 8, colorMap[2 * n + i] >> 8]);
  }
  const stats = Array.from({ length: count }, (_, b) => {
    let min = Infinity,
      max = -Infinity;
    for (const v of bands[b]) if (v !== nodata && Number.isFinite(v)) [min, max] = [Math.min(min, v), Math.max(max, v)];
    return min <= max ? { min, max } : { min: NaN, max: NaN };
  });
  return { name, width, height, bands: Array.from({ length: count }, (_, b) => bands[b]), kind, palette, nodata, epsg, origin: [origin[0], origin[1]], resolution: [resolution[0], resolution[1]], stats };
}

/** The value of `band` at pixel (column, row), or null outside the raster or at no-data. */
export function valueAt(r, band, column, row) {
  const c = Math.floor(column),
    w = Math.floor(row);
  if (!(c >= 0 && c < r.width && w >= 0 && w < r.height)) return null;
  const v = r.bands[band][w * r.width + c];
  return v === r.nodata || !Number.isFinite(v) ? null : v;
}

/** The pixel (column, row, fractional) of a point in the raster's CRS. */
export const pixelOf = (r, x, y) => [(x - r.origin[0]) / r.resolution[0], (y - r.origin[1]) / r.resolution[1]];

/** The raster's corner box in its own CRS: [west, south, east, north]. */
export function extentOf(r) {
  const xs = [r.origin[0], r.origin[0] + r.width * r.resolution[0]],
    ys = [r.origin[1], r.origin[1] + r.height * r.resolution[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * From model coordinates to the raster's CRS: `(x, y) → [rx, ry]`, given the model's placement
 * (crs.mjs; null for a local model: refused). One CRS: the identity.
 */
export async function modelToRaster(r, model) {
  if (!model) throw new Error("This model has no coordinate system or map reference: a raster cannot be placed on it.");
  const own = await placement({ crs: "EPSG:" + r.epsg });
  if (model.kind === "crs" && model.label.split(" · ")[0] === "EPSG:" + r.epsg) return (x, y) => [x, y];
  return (x, y) => own.fromLonLat(...model.toLonLat(x, y));
}

/** Every band's value at model points `[[x, y], …]` (nearest pixel): `[[v per band] | null, …]`. */
export async function sampleAt(r, model, points) {
  const to = await modelToRaster(r, model);
  return points.map(([x, y]) => {
    const [c, w] = pixelOf(r, ...to(x, y));
    const values = r.bands.map((_, b) => valueAt(r, b, c, w));
    return values.every((v) => v === null) ? null : values;
  });
}

/** A raster's starting style: its first band over its range on the desktop's Terrain ramp. */
export function defaultStyle(r) {
  return { band: 0, ramp: "terrain", invert: false, min: r.stats[0].min, max: r.stats[0].max };
}

/** A 256-entry RGB table of a ramp: `color(name, f, invert)` → "rgb(r,g,b)" (symbol-style elevationColor). */
export function colorTable(color, ramp, invert) {
  const table = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = color(ramp, i / 255, invert).match(/\d+/g).map(Number);
    table.set([r, g, b], 3 * i);
  }
  return table;
}

/**
 * The raster as RGBA pixels over a view of `width` × `height` pixels: `screenToRaster(px, py)` gives the
 * raster-CRS point under a screen pixel; it is evaluated every `step` pixels and interpolated between
 * (smooth for any map projection at that spacing). One band through `table` over style min–max, or RGB,
 * or a palette; no-data and outside the raster stay transparent. Returns a Uint8ClampedArray.
 */
export function rasterPixels(r, style, table, width, height, screenToRaster, step = 8) {
  const out = new Uint8ClampedArray(width * height * 4),
    gw = Math.ceil(width / step) + 1,
    gh = Math.ceil(height / step) + 1,
    grid = new Float64Array(gw * gh * 2);
  for (let j = 0; j < gh; j++)
    for (let i = 0; i < gw; i++) {
      const [c, w] = pixelOf(r, ...screenToRaster(i * step, j * step));
      grid[2 * (j * gw + i)] = c;
      grid[2 * (j * gw + i) + 1] = w;
    }
  const band = r.bands[Math.min(style.band, r.bands.length - 1)],
    span = style.max - style.min || 1;
  for (let y = 0; y < height; y++) {
    const j = Math.min(gh - 2, Math.floor(y / step)),
      v = (y - j * step) / step;
    for (let x = 0; x < width; x++) {
      const i = Math.min(gw - 2, Math.floor(x / step)),
        u = (x - i * step) / step;
      const k00 = 2 * (j * gw + i),
        k10 = k00 + 2,
        k01 = k00 + 2 * gw,
        k11 = k01 + 2;
      const c = Math.floor((1 - v) * ((1 - u) * grid[k00] + u * grid[k10]) + v * ((1 - u) * grid[k01] + u * grid[k11])),
        w = Math.floor((1 - v) * ((1 - u) * grid[k00 + 1] + u * grid[k10 + 1]) + v * ((1 - u) * grid[k01 + 1] + u * grid[k11 + 1]));
      if (!(c >= 0 && c < r.width && w >= 0 && w < r.height)) continue;
      const p = w * r.width + c,
        o = 4 * (y * width + x);
      if (r.kind === "rgb") {
        const R = r.bands[0][p],
          G = r.bands[1][p],
          B = r.bands[2][p];
        if (r.nodata !== null && R === r.nodata && G === r.nodata && B === r.nodata) continue;
        out.set([R, G, B, 255], o);
      } else {
        const val = band[p];
        if (val === r.nodata || !Number.isFinite(val)) continue;
        if (r.kind === "palette" && r.palette[val]) out.set([...r.palette[val], 255], o);
        else {
          const t = Math.round(255 * Math.min(1, Math.max(0, (val - style.min) / span)));
          out.set([table[3 * t], table[3 * t + 1], table[3 * t + 2], 255], o);
        }
      }
    }
  }
  return out;
}

/**
 * The mean of `band` at `samples` points spaced evenly along a model polyline (at (k + ½)/n of its
 * length), as the desktop samples a conduit; null when the line has no length or any point is no-data.
 */
export function sampleLine(r, band, toRaster, line, samples = 20) {
  const d = [0];
  for (let k = 1; k < line.length; k++) d.push(d[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
  const total = d[d.length - 1];
  if (line.length < 2 || !(total > 0)) return null;
  let sum = 0,
    seg = 1;
  for (let k = 0; k < samples; k++) {
    const at = (total * (k + 0.5)) / samples;
    while (seg < line.length - 1 && d[seg] < at) seg++;
    const f = (at - d[seg - 1]) / (d[seg] - d[seg - 1] || 1),
      x = line[seg - 1][0] + f * (line[seg][0] - line[seg - 1][0]),
      y = line[seg - 1][1] + f * (line[seg][1] - line[seg - 1][1]);
    const v = valueAt(r, band, ...pixelOf(r, ...toRaster(x, y)));
    if (v === null) return null;
    sum += v / samples;
  }
  return sum;
}

const inTriangle = (x, y, a, b, c) => {
  const s = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
  const d1 = s(a, b),
    d2 = s(b, c),
    d3 = s(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
/** At most this many pixels are read per cell; a larger footprint is read on a coarser lattice (as the desktop's). */
export const MAX_PIXELS_PER_CELL = 4096;
/**
 * Each cell's value from `band` over its footprint (`rings`: model corners, 3 or 4 per cell), as the
 * desktop's raster overlay: the pixels whose centers fall inside it count equally — their mean
 * ("mean") or their most frequent whole value ("majority"); a cell smaller than a pixel takes the pixel
 * under its centroid. Returns {values: (number | null)[], noData: count}.
 */
export function cellValues(r, band, toRaster, rings, mode = "mean") {
  const values = new Array(rings.length).fill(null);
  let noData = 0;
  rings.forEach((ring, i) => {
    const px = ring.map(([x, y]) => pixelOf(r, ...toRaster(x, y)));
    const tris = px.length === 4 ? [[px[0], px[1], px[2]], [px[0], px[2], px[3]]] : [[px[0], px[1], px[2]]];
    const x0 = Math.max(0, Math.floor(Math.min(...px.map((p) => p[0])))),
      x1 = Math.min(r.width, Math.ceil(Math.max(...px.map((p) => p[0])))),
      y0 = Math.max(0, Math.floor(Math.min(...px.map((p) => p[1])))),
      y1 = Math.min(r.height, Math.ceil(Math.max(...px.map((p) => p[1]))));
    const w = x1 - x0,
      h = y1 - y0,
      f = w * h > MAX_PIXELS_PER_CELL ? Math.sqrt(MAX_PIXELS_PER_CELL / (w * h)) : 1,
      bw = Math.max(1, Math.floor(w * f)),
      bh = Math.max(1, Math.floor(h * f));
    let sum = 0,
      n = 0;
    const counts = new Map();
    for (let jy = 0; w > 0 && h > 0 && jy < bh; jy++) {
      const sy = y0 + Math.floor((jy * h) / bh);
      for (let ix = 0; ix < bw; ix++) {
        const sx = x0 + Math.floor((ix * w) / bw);
        if (!tris.some(([a, b, c]) => inTriangle(sx + 0.5, sy + 0.5, a, b, c))) continue;
        const v = valueAt(r, band, sx, sy);
        if (v === null) continue;
        sum += v;
        n++;
        if (mode === "majority") counts.set(Math.round(v), (counts.get(Math.round(v)) ?? 0) + 1);
      }
    }
    if (!n) {
      // Smaller than a pixel: the one under the centroid.
      const cx = px.reduce((s, p) => s + p[0], 0) / px.length,
        cy = px.reduce((s, p) => s + p[1], 0) / px.length,
        v = valueAt(r, band, cx, cy);
      if (v === null) noData++;
      else values[i] = mode === "majority" ? Math.round(v) : v;
      return;
    }
    if (mode === "majority") {
      let best = null,
        most = 0;
      for (const [code, k] of counts) if (k > most) [best, most] = [code, k];
      values[i] = best;
    } else values[i] = sum / n;
  });
  return { values, noData };
}

// ---- Exact pixel ∩ cell overlap (R3: the desktop's rasterfluxintegration.cpp zonal integration) ----
/** Compensated (Kahan) summation, as the desktop's Sum. */
class Sum {
  value = 0;
  correction = 0;
  add(v) {
    const y = v - this.correction,
      t = this.value + y;
    this.correction = t - this.value - y;
    this.value = t;
  }
}
/** A polygon's area by a compensated fan about its first vertex (absolute). */
function fanArea(p) {
  if (p.length < 3) return 0;
  const s = new Sum();
  for (let i = 1; i + 1 < p.length; i++) s.add((p[i][0] - p[0][0]) * (p[i + 1][1] - p[0][1]) - (p[i][1] - p[0][1]) * (p[i + 1][0] - p[0][0]));
  return Math.abs(s.value) * 0.5;
}
/** A convex polygon clipped to one axis-aligned line (axis 0: x, 1: y; `minimum` keeps ≥ edge). */
function clipAxis(input, axis, edge, minimum) {
  const out = [];
  if (!input.length) return out;
  let previous = input[input.length - 1],
    pv = previous[axis],
    pin = minimum ? pv >= edge : pv <= edge;
  for (const current of input) {
    const cv = current[axis],
      cin = minimum ? cv >= edge : cv <= edge;
    if (cin !== pin) {
      const t = (edge - pv) / (cv - pv),
        at = [previous[0] + (current[0] - previous[0]) * t, previous[1] + (current[1] - previous[1]) * t];
      at[axis] = edge;
      out.push(at);
    }
    if (cin) out.push(current);
    [previous, pv, pin] = [current, cv, cin];
  }
  return out;
}
/** A strictly convex, nondegenerate triangle or quad (the desktop's convex()). */
export function convexCell(p) {
  if (p.length !== 3 && p.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i],
      b = p[(i + 1) % p.length],
      c = p[(i + 2) % p.length],
      z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (!Number.isFinite(z) || z === 0) return false;
    if (sign && Math.sign(sign) !== Math.sign(z)) return false;
    sign = z;
  }
  return fanArea(p) > 0;
}
/**
 * Each cell's exact overlap with `band`'s valid pixels, as the desktop's integrateRasterZonal: the cell
 * (`rings`, corners in the raster's CRS) in pixel coordinates, clipped to every pixel it touches;
 * `means` the area-weighted mean of value × scale + offset over the valid covered area (null when none),
 * `classAreas` (categorical) the covered area per whole class value, `validAreas` and `cellAreas` (in
 * squared raster units). Returns that or {error} for a cell that is not a convex triangle or quad.
 */
export function zonalCellAreas(r, band, rings, { scale = 1, offset = 0, categorical = false, cellIds = null } = {}) {
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) return { error: "Source scale and offset must be finite." };
  const pixelArea = Math.abs(r.resolution[0] * r.resolution[1]),
    data = r.bands[band],
    out = { means: [], classAreas: [], validAreas: [], cellAreas: [] };
  for (let i = 0; i < rings.length; i++) {
    if (!convexCell(rings[i])) return { error: "Cell " + ((cellIds ? cellIds[i] : i) + 1) + " needs a nondegenerate triangle or convex quadrilateral." };
    const cell = rings[i].map(([x, y]) => pixelOf(r, x, y));
    const xs = cell.map((p) => p[0]),
      ys = cell.map((p) => p[1]);
    const clamp = (v, hi) => Math.min(Math.max(v, 0), hi);
    const x0 = clamp(Math.floor(Math.min(...xs)), r.width),
      x1 = clamp(Math.ceil(Math.max(...xs)), r.width),
      y0 = clamp(Math.floor(Math.min(...ys)), r.height),
      y1 = clamp(Math.ceil(Math.max(...ys)), r.height);
    const cellArea = fanArea(cell) * pixelArea;
    const valid = new Sum(),
      weighted = new Sum(),
      classes = new Map();
    for (let y = y0; y < y1; y++) {
      const band0 = clipAxis(clipAxis(cell, 1, y, true), 1, y + 1, false);
      if (band0.length < 3) continue;
      for (let x = x0; x < x1; x++) {
        const v = data[y * r.width + x];
        if (!Number.isFinite(v) || v === r.nodata) continue;
        const a = fanArea(clipAxis(clipAxis(band0, 0, x, true), 0, x + 1, false)) * pixelArea;
        if (!(a > 0)) continue;
        valid.add(a);
        if (categorical) {
          const k = Math.sign(v) * Math.round(Math.abs(v)); // llround: halves away from zero, as the desktop
          if (!classes.has(k)) classes.set(k, new Sum());
          classes.get(k).add(a);
        } else {
          const value = v * scale + offset;
          if (!Number.isFinite(value)) return { error: "A raster value is not finite after scale and offset." };
          weighted.add(value * a);
        }
      }
    }
    out.cellAreas.push(cellArea);
    out.validAreas.push(Math.min(cellArea, valid.value));
    out.means.push(!categorical && valid.value > 0 ? weighted.value / valid.value : null);
    out.classAreas.push(new Map([...classes].map(([k, s]) => [k, s.value])));
  }
  return out;
}

/**
 * Each cell's water flow from a flux-density band, as the desktop's integrateRasterFlux: over the cell's
 * exact overlap with each valid pixel, (value × scale + offset) × `factor` (the density unit in m/s) × the
 * overlap in m² (`squareMeters` per squared raster unit). Refuses a cell that meets both injection and
 * extraction, a cell short of valid coverage when `complete`, and nonfinite values; `text` writes the
 * uncovered area. Returns {flows (NaN without valid area), validAreas, uncoveredAreas (m²), selectedArea,
 * validArea, uncoveredArea, totalFlow, partialCells, emptyCells} or {error}. Cells must be convex (checked
 * first by the caller, as the desktop does before it opens the raster).
 */
export function fluxCellFlows(r, band, rings, { scale = 1, offset = 0, factor, complete, squareMeters, cellIds = null, text = String }) {
  const pixelArea = Math.abs(r.resolution[0] * r.resolution[1]) * squareMeters,
    data = r.bands[band],
    out = { flows: [], validAreas: [], uncoveredAreas: [], partialCells: 0, emptyCells: 0 },
    name = (i) => (cellIds ? cellIds[i] : i) + 1;
  const selected = new Sum(),
    valid = new Sum(),
    missing = new Sum(),
    flow = new Sum();
  if (!Number.isFinite(pixelArea) || pixelArea <= 0) return { error: "The raster pixel area cannot be represented in square meters." };
  for (let i = 0; i < rings.length; i++) {
    const cell = rings[i].map(([x, y]) => pixelOf(r, x, y));
    if (!cell.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return { error: "A cell cannot be represented in raster pixel coordinates." };
    const cellArea = fanArea(cell) * pixelArea;
    if (!Number.isFinite(cellArea) || cellArea <= 0) return { error: "A cell area cannot be represented in square meters." };
    const xs = cell.map((p) => p[0]),
      ys = cell.map((p) => p[1]);
    const clamp = (v, hi) => Math.min(Math.max(v, 0), hi);
    const x0 = clamp(Math.floor(Math.min(...xs)), r.width),
      x1 = clamp(Math.ceil(Math.max(...xs)), r.width),
      y0 = clamp(Math.floor(Math.min(...ys)), r.height),
      y1 = clamp(Math.ceil(Math.max(...ys)), r.height);
    const cellValid = new Sum(),
      cellFlow = new Sum();
    let injection = false,
      extraction = false;
    for (let y = y0; y < y1; y++) {
      const band0 = clipAxis(clipAxis(cell, 1, y, true), 1, y + 1, false);
      if (band0.length < 3) continue; // no overlap in this row
      for (let x = x0; x < x1; x++) {
        const v = data[y * r.width + x];
        if (!Number.isFinite(v) || v === r.nodata) continue;
        const a = fanArea(clipAxis(clipAxis(band0, 0, x, true), 0, x + 1, false)) * pixelArea;
        if (!(a > 0)) continue;
        const density = (v * scale + offset) * factor,
          contribution = density * a;
        if (!Number.isFinite(a) || !Number.isFinite(density) || !Number.isFinite(contribution)) return { error: "A flux value or integrated flow is not finite; review source scale, offset and units." };
        injection ||= density > 0;
        extraction ||= density < 0;
        if (injection && extraction) return { error: "Cell " + name(i) + " intersects both injection and extraction flux. Netting them would lose water-quality exchange. Split or reprocess the source into separate same-sign assignments." };
        cellValid.add(a);
        cellFlow.add(contribution);
      }
    }
    const tolerance = cellArea * 1e-10;
    if (!Number.isFinite(cellValid.value) || !Number.isFinite(cellFlow.value) || cellValid.value > cellArea + tolerance) return { error: "Integrated area or flow is numerically invalid." };
    const uncovered = Math.max(0, cellArea - cellValid.value),
      incomplete = uncovered > tolerance;
    if (complete && incomplete) return { error: "Cell " + name(i) + " has " + text(uncovered) + " m² without valid raster coverage. Choose valid-area integration explicitly or provide complete coverage." };
    if (cellValid.value <= 0) out.emptyCells++;
    else if (incomplete) out.partialCells++;
    out.flows.push(cellValid.value > 0 ? cellFlow.value : NaN);
    out.validAreas.push(Math.min(cellArea, cellValid.value));
    out.uncoveredAreas.push(uncovered);
    selected.add(cellArea);
    valid.add(out.validAreas.at(-1));
    missing.add(uncovered);
    flow.add(cellFlow.value);
  }
  [out.selectedArea, out.validArea, out.uncoveredArea, out.totalFlow] = [selected.value, valid.value, missing.value, flow.value];
  if (![out.selectedArea, out.validArea, out.uncoveredArea, out.totalFlow].every(Number.isFinite)) return { error: "The selected area or total flow exceeds the supported numeric range." };
  return out;
}

/**
 * `band` at a fractional pixel position, bilinear between the four nearest pixel centers (as the
 * desktop's centroid sampling); a no-data neighbor falls back to the pixel under the point. Null outside.
 */
export function bilinearAt(r, band, column, row) {
  const x = column - 0.5,
    y = row - 0.5,
    c0 = Math.floor(x),
    w0 = Math.floor(y),
    fx = x - c0,
    fy = y - w0;
  const v = [
    [c0, w0],
    [c0 + 1, w0],
    [c0, w0 + 1],
    [c0 + 1, w0 + 1],
  ].map(([c, w]) => valueAt(r, band, Math.min(Math.max(c, 0), r.width - 1), Math.min(Math.max(w, 0), r.height - 1)));
  if (v.some((x) => x === null)) return valueAt(r, band, column, row);
  return (1 - fy) * ((1 - fx) * v[0] + fx * v[1]) + fy * ((1 - fx) * v[2] + fx * v[3]);
}

/** Whether a band holds whole numbers by type (an integer band is a class map: majority, as the desktop). */
export const integerBand = (r, band) => !(r.bands[band] instanceof Float32Array || r.bands[band] instanceof Float64Array);
