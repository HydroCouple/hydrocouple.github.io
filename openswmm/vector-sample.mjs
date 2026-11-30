/**
 * Cell values from a feature layer's field (interaction phase R2v), as the desktop's vector sampling in
 * Assign 2D Cell Data (meshassignmentsampling.cpp): over polygons, the first (in feature order) containing
 * a cell's centroid, or the overlay — each feature's share of the cell's footprint (its polygons clipped
 * to it, holes taken out) giving the area-weighted mean or the feature with the largest share (majority;
 * automatic picks it for a text or whole-number field, a class code, and the mean for a real one); over
 * scattered features (each one's envelope center,
 * exact for points), natural-neighbor interpolation at the centroid (Sibson or Laplace, nn-weights.mjs;
 * a cell outside the seeds' hull is left alone, as the desktop's). Numeric values are read as the
 * desktop's (text parsed as a number; what does not parse is no value). Features are in model
 * coordinates (features.mjs placeLayer).
 */
import { inPolygon } from "./features.mjs";
import { naturalNeighbors } from "./nn-weights.mjs";

const area = (ring) => {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) a += ring[i][0] * ring[(i + 1) % n][1] - ring[(i + 1) % n][0] * ring[i][1];
  return a / 2;
};
/**
 * A ring clipped to a convex polygon (Sutherland–Hodgman; the ring may be concave: its clipped area is
 * still right). `clip` in either orientation.
 */
export function clipToConvex(ring, clip) {
  const ccw = area(clip) > 0;
  let out = ring;
  for (let i = 0, n = clip.length; i < n && out.length; i++) {
    const a = clip[i],
      b = clip[(i + 1) % n];
    const side = (p) => ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * (ccw ? 1 : -1);
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k],
        q = input[(k + 1) % input.length],
        sp = side(p),
        sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    }
  }
  return out;
}
/** The area of a polygon (outer ring, holes) inside a convex cell. */
export function overlapArea(polygon, cell) {
  let a = 0;
  polygon.forEach((ring, k) => {
    const clipped = clipToConvex(ring, cell);
    const s = clipped.length >= 3 ? Math.abs(area(clipped)) : 0;
    a += k === 0 ? s : -s;
  });
  return Math.max(0, a);
}

const bbox = (points) => {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const [x, y] of points) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  return [x0, y0, x1, y1];
};
/** A uniform grid over the polygons' boxes: (box) → candidate indices. */
function gridIndex(items) {
  const boxes = items.map((it) => bbox(it.polygon[0])),
    all = bbox(boxes.flatMap(([a, b, c, d]) => [[a, b], [c, d]]));
  const n = Math.max(1, Math.round(Math.sqrt(items.length))),
    w = (all[2] - all[0]) / n || 1,
    h = (all[3] - all[1]) / n || 1,
    cells = new Map();
  const range = ([a, b, c, d]) => [Math.max(0, Math.floor((a - all[0]) / w)), Math.max(0, Math.floor((b - all[1]) / h)), Math.min(n - 1, Math.floor((c - all[0]) / w)), Math.min(n - 1, Math.floor((d - all[1]) / h))];
  boxes.forEach((b, k) => {
    const [i0, j0, i1, j1] = range(b);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) cells.set(i * n + j, [...(cells.get(i * n + j) ?? []), k]);
  });
  return (b) => {
    if (b[2] < all[0] || b[0] > all[2] || b[3] < all[1] || b[1] > all[3]) return [];
    const [i0, j0, i1, j1] = range(b),
      out = new Set();
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (const k of cells.get(i * n + j) ?? []) out.add(k);
    return [...out].sort((a, b) => a - b);
  };
}

/**
 * A cell's centroid as the desktop's (MeshKit cellGeom): a triangle's vertex mean; a quad's area
 * centroid (its two triangles' centroids weighted by their areas; the vertex mean when it has no area).
 */
export function cellCentroid(ring) {
  const mean = () => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  if (ring.length !== 4) return mean();
  const [a, b, c, d] = ring,
    tri = (p, q, r) => [Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) / 2, (p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3];
  const [w1, x1, y1] = tri(a, b, c),
    [w2, x2, y2] = tri(a, c, d);
  return w1 + w2 > 0 ? [(w1 * x1 + w2 * x2) / (w1 + w2), (w1 * y1 + w2 * y2) / (w1 + w2)] : mean();
}

const usable = (v) => v !== null && v !== undefined && String(v).trim() !== "";
/**
 * Each cell's value of `field` (rings: model corners, 3 or 4 per cell), read as a number (`numeric`) or
 * as text (trimmed: a lookup key). `mode`: "centroid", "mean", "majority", "auto" or "nn" (`laplace` for
 * the Laplace variant). Returns {values: (number | string | null)[], noData (no polygon), nonNumeric (the
 * polygons there have no usable value), mode (resolved)} or {error}. `rejectOverlaps` (R3, the desktop's
 * Assign spatial values) refuses a cell whose centroid two polygons contain, named by `cellIds`; and, with
 * `sampleWithoutValues`, polygons that carry no usable value are sampled (their cells count as
 * nonNumeric) instead of refusing the layer.
 */
export function vectorCellValues(features, field, numeric, rings, mode, { laplace = false, rejectOverlaps = false, cellIds = null, sampleWithoutValues = false } = {}) {
  if (mode === "mean" && !numeric) return { error: "An area-weighted mean needs a numeric field; choose majority for " + field + "." };
  const value = (f) => {
    const v = f.properties[field];
    if (!usable(v)) return null;
    if (!numeric) return String(v).trim();
    const x = typeof v === "number" ? v : Number(String(v).trim());
    return Number.isFinite(x) ? x : null;
  };
  let noData = 0,
    nonNumeric = 0;
  if (mode === "nn") {
    if (!numeric) return { error: "Natural-neighbor interpolation needs a numeric field." };
    const sites = [],
      vals = [];
    for (const f of features) {
      const v = value(f),
        all = [...f.parts.points, ...f.parts.lines.flat(), ...f.parts.polygons.flatMap((poly) => poly[0])];
      if (v === null || !all.length) continue;
      const [x0, y0, x1, y1] = bbox(all);
      sites.push([(x0 + x1) / 2, (y0 + y1) / 2]);
      vals.push(v);
    }
    if (sites.length < 3) return { error: "Natural-neighbor interpolation needs at least 3 point features carrying " + field + "; found " + sites.length + "." };
    const nn = naturalNeighbors(sites, laplace);
    if (nn.error) return { error: "Natural-neighbor interpolation is unavailable for this point set: " + nn.error + "." };
    const values = rings.map((ring) => {
      const w = nn.weightsAt(cellCentroid(ring)); // undefined outside the seeds' hull: the cell is left alone
      if (!w?.length) {
        noData++;
        return null;
      }
      return w.reduce((s, [i, x]) => s + x * vals[i], 0);
    });
    return { values, noData, nonNumeric, mode: "nn" };
  }
  // Every polygon in feature order, its feature's value (null for none): the desktop reads them all.
  const items = [];
  features.forEach((f, k) => {
    const v = value(f);
    for (const polygon of f.parts.polygons) items.push({ polygon, value: v, order: k });
  });
  const valued = items.filter((it) => it.value !== null);
  if (!valued.length && !sampleWithoutValues) return { error: "The layer has no polygons with a " + field + " value." };
  // Automatic: a text or whole-number field is a class code (majority); a real one a quantity (mean).
  const resolved = mode === "auto" ? (numeric && valued.some((it) => !Number.isInteger(it.value)) ? "mean" : "majority") : mode;
  const near = gridIndex(items);
  let overlap = -1;
  const values = rings.map((ring, i) => {
    const candidates = near(bbox(ring));
    if (resolved === "centroid") {
      // The first containing polygon wins (meshassignmentsampling.cpp:990), its value or none.
      const [x, y] = cellCentroid(ring),
        hits = candidates.filter((k) => inPolygon(x, y, items[k].polygon));
      if (rejectOverlaps && hits.length > 1 && new Set(hits.map((k) => items[k].order)).size > 1 && overlap < 0) overlap = i;
      if (hits.length && items[hits[0]].value !== null) return items[hits[0]].value;
      if (hits.length) nonNumeric++;
      else noData++;
      return null;
    }
    // Each feature's share of the cell (its polygons together), features without a value left out.
    const shares = new Map();
    for (const k of candidates) {
      if (items[k].value === null) continue;
      const a = overlapArea(items[k].polygon, ring);
      if (a > 0) shares.set(items[k].order, [items[k].value, (shares.get(items[k].order)?.[1] ?? 0) + a]);
    }
    if (!shares.size) {
      // Polygons without a value cover it: the desktop's non-numeric source (the batch is refused in R3).
      if (candidates.some((k) => items[k].value === null && overlapArea(items[k].polygon, ring) > 0)) nonNumeric++;
      else noData++;
      return null;
    }
    // Majority: the feature with the largest share; the first in order on a tie (the desktop's bestW).
    if (resolved === "majority") return [...shares.values()].reduce((best, s) => (s[1] > best[1] ? s : best))[0];
    let sum = 0,
      total = 0;
    for (const [v, a] of shares.values()) [sum, total] = [sum + v * a, total + a];
    return sum / total;
  });
  if (overlap >= 0) return { error: "Cell " + ((cellIds ? cellIds[overlap] : overlap) + 1) + " intersects overlapping source polygons. Resolve the conflict before assigning." };
  return { values, noData, nonNumeric, mode: resolved };
}

/**
 * Each cell's class shares (R3b, land-use coverage), as the desktop's CategoryShare sampling
 * (meshassignmentsampling.cpp): every feature overlapping the cell adds its overlap to its class (`field`
 * as trimmed text; a feature without one is the blank class), each class's area over the cell's, at most
 * 1, in class order; a cell no polygon covers is null. Classes covering more than the cell's area
 * (overlapping polygons) stop the batch: {overlap: {index, percent}}. Returns {shares: (Map | null)[]}.
 */
export function vectorCellShares(features, field, rings) {
  const items = [];
  for (const f of features) {
    const v = f.properties[field],
      key = usable(v) ? String(v).trim() : "";
    for (const polygon of f.parts.polygons) items.push({ polygon, key });
  }
  const near = gridIndex(items),
    shares = [];
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i],
      classArea = new Map();
    for (const k of near(bbox(ring))) {
      const a = overlapArea(items[k].polygon, ring);
      if (a > 0) classArea.set(items[k].key, (classArea.get(items[k].key) ?? 0) + a);
    }
    const cellArea = Math.abs(area(ring));
    if (!classArea.size || !(cellArea > 0)) {
      shares.push(null);
      continue;
    }
    let covered = 0;
    for (const a of classArea.values()) covered += a;
    if (covered > cellArea * (1 + 1e-9)) return { overlap: { index: i, percent: (100 * covered) / cellArea } };
    const keys = [...classArea.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    shares.push(new Map(keys.map((k) => [k, Math.min(1, classArea.get(k) / cellArea)])));
  }
  return { shares };
}
