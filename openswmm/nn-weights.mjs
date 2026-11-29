/**
 * Interpolation weights over a rain-gage network (interaction phase A1b): the desktop's natural-neighbor
 * interpolator (MeshKit mesh/naturalnbinterpolator.cpp: Sibson area stealing or Laplace Voronoi facets
 * on a Delaunay triangulation of the sites, in a normalized [0, ~1] frame) and its fallbacks and
 * clustering (openswmm.gui core/gageassignment.cpp: inverse-distance weights outside the natural-
 * neighbor hull, interior lattice samples for area averages, quantized weight keys). Points are `[x, y]`.
 */
import { pointInRing, signedRingArea } from "./gage-assign.mjs";

const ORIENT_EPS = 1e-12,
  INCIRCLE_EPS = 1e-12,
  AREA_EPS = 1e-15,
  SEED_EPS = 1e-12;
export const WEIGHT_EPSILON = 1e-4;
export const DEFAULT_CLUSTER_TOL = 0.01;

const orient2d = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
function circumcenter(ax, ay, bx, by, cx, cy) {
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < ORIENT_EPS) return null;
  const a2 = ax * ax + ay * ay,
    b2 = bx * bx + by * by,
    c2 = cx * cx + cy * cy;
  return [(a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d];
}

/** Bowyer–Watson Delaunay triangulation of `px, py` (normalized): CCW triangles and their neighbors (opposite each corner). */
function delaunay(px, py) {
  const n = px.length;
  // A super triangle far outside the unit square.
  const X = [...px, -10, 10, 0.5],
    Y = [...py, -10, -10, 10];
  let tris = [[n, n + 1, n + 2]];
  const inCircumcircle = (t, x, y) => {
    const [a, b, c] = t;
    const adx = X[a] - x,
      ady = Y[a] - y,
      bdx = X[b] - x,
      bdy = Y[b] - y,
      cdx = X[c] - x,
      cdy = Y[c] - y;
    return (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady) > 0;
  };
  for (let i = 0; i < n; i++) {
    const bad = tris.filter((t) => inCircumcircle(t, X[i], Y[i])),
      edges = new Map();
    for (const t of bad)
      for (let k = 0; k < 3; k++) {
        const a = t[(k + 1) % 3],
          b = t[(k + 2) % 3],
          key = Math.min(a, b) + "," + Math.max(a, b);
        if (edges.has(key)) edges.delete(key);
        else edges.set(key, [a, b]);
      }
    tris = tris.filter((t) => !bad.includes(t));
    for (const [a, b] of edges.values()) {
      const t = orient2d(X[a], Y[a], X[b], Y[b], X[i], Y[i]) > 0 ? [a, b, i] : [b, a, i];
      tris.push(t);
    }
  }
  tris = tris.filter((t) => t.every((v) => v < n));
  const edgeOwner = new Map();
  tris.forEach((t, ti) => {
    for (let k = 0; k < 3; k++) edgeOwner.set(t[(k + 1) % 3] + ">" + t[(k + 2) % 3], [ti, k]);
  });
  const nbrs = tris.map((t) => [0, 1, 2].map((k) => edgeOwner.get(t[(k + 2) % 3] + ">" + t[(k + 1) % 3])?.[0] ?? -1));
  return { tris, nbrs };
}

/**
 * A natural-neighbor weighting over `sites` (`laplace`: Laplace, else Sibson), or `{error}` when it
 * cannot be built (fewer than three distinct sites, or all collinear). Coincident sites (1e-7 grid) keep
 * the first; the others never carry weight.
 */
export function naturalNeighbors(sites, laplace = false) {
  const seen = new Set(),
    ux = [],
    uy = [],
    seedOf = [];
  sites.forEach(([x, y], i) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const k = Math.round(x * 1e7) + "," + Math.round(y * 1e7);
    if (seen.has(k)) return;
    seen.add(k);
    ux.push(x);
    uy.push(y);
    seedOf.push(i);
  });
  if (ux.length < 3) return { error: "need >= 3 unique seed points for natural neighbor" };
  const ox = Math.min(...ux),
    oy = Math.min(...uy),
    scale = Math.max(Math.max(...ux) - ox, Math.max(...uy) - oy);
  if (!(scale > 0)) return { error: "degenerate seed extent" };
  const px = ux.map((x) => (x - ox) / scale),
    py = uy.map((y) => (y - oy) / scale);
  const { tris, nbrs } = delaunay(px, py);
  if (!tris.length) return { error: "Delaunay produced no triangles (collinear seeds)" };
  const cc = tris.map(([a, b, c]) => circumcenter(px[a], py[a], px[b], py[b], px[c], py[c]));
  const locate = (qx, qy) =>
    tris.findIndex(([a, b, c]) => orient2d(px[a], py[a], px[b], py[b], qx, qy) >= -ORIENT_EPS && orient2d(px[b], py[b], px[c], py[c], qx, qy) >= -ORIENT_EPS && orient2d(px[c], py[c], px[a], py[a], qx, qy) >= -ORIENT_EPS);
  const computeWeights = (qx, qy) => {
    const t0 = locate(qx, qy);
    if (t0 < 0) return null; // outside the convex hull
    const inCircle = (t) => {
      const [a, b, c] = tris[t];
      const adx = px[a] - qx,
        ady = py[a] - qy,
        bdx = px[b] - qx,
        bdy = py[b] - qy,
        cdx = px[c] - qx,
        cdy = py[c] - qy;
      return (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady) > INCIRCLE_EPS;
    };
    // (1) The Delaunay cavity: the triangles whose circumcircle holds the query.
    const inCavity = new Set([t0]),
      stack = [t0],
      cavity = [t0];
    while (stack.length) {
      const t = stack.pop();
      for (const nb of nbrs[t])
        if (nb >= 0 && !inCavity.has(nb) && inCircle(nb)) {
          inCavity.add(nb);
          cavity.push(nb);
          stack.push(nb);
        }
    }
    // (2) Its boundary edges name the natural neighbors; old and new circumcenters per neighbor.
    const slots = new Map();
    const slot = (v) => {
      if (!slots.has(v)) slots.set(v, { ncs: [], ocs: [] });
      return slots.get(v);
    };
    let anyNew = false;
    for (const t of cavity) {
      if (!cc[t]) return null;
      for (const v of tris[t]) slot(v).ocs.push(cc[t]);
      for (let k = 0; k < 3; k++) {
        const nb = nbrs[t][k];
        if (nb >= 0 && inCavity.has(nb)) continue;
        if (nb < 0) return null; // the cavity touches the hull
        const pa = tris[t][(k + 1) % 3],
          pb = tris[t][(k + 2) % 3],
          nc = circumcenter(px[pa], py[pa], px[pb], py[pb], qx, qy);
        if (!nc) return null;
        slot(pa).ncs.push(nc);
        slot(pb).ncs.push(nc);
        anyNew = true;
      }
    }
    if (!anyNew) return null;
    // (3) Each neighbor's weight.
    const out = [];
    for (const [pi, s] of slots) {
      if (!s.ncs.length) continue;
      const dx = px[pi] - qx,
        dy = py[pi] - qy,
        dist2 = dx * dx + dy * dy;
      if (dist2 < SEED_EPS * SEED_EPS) return [[pi, 1]];
      let w;
      if (laplace) {
        if (s.ncs.length !== 2) return null;
        w = Math.hypot(s.ncs[0][0] - s.ncs[1][0], s.ncs[0][1] - s.ncs[1][1]) / Math.sqrt(dist2);
      } else {
        const ring = [...s.ncs, ...s.ocs];
        if (ring.length < 3) return null;
        ring.sort((a, b) => Math.atan2(a[1] - py[pi], a[0] - px[pi]) - Math.atan2(b[1] - py[pi], b[0] - px[pi]));
        let area2 = 0;
        for (let r = 0; r < ring.length; r++) {
          const p = ring[r],
            q = ring[(r + 1) % ring.length];
          area2 += p[0] * q[1] - q[0] * p[1];
        }
        w = Math.abs(area2) / 2;
      }
      if (!Number.isFinite(w) || w < 0) return null;
      out.push([pi, w]);
    }
    return out;
  };
  return {
    /** Normalized weights `[[site index, w]]` ascending by index, or null outside the natural-neighbor hull. */
    weightsAt([x, y]) {
      const raw = computeWeights((x - ox) / scale, (y - oy) / scale);
      if (!raw) return null;
      const sum = raw.reduce((s, [, w]) => s + w, 0);
      if (sum < AREA_EPS) return null;
      return raw.map(([pi, w]) => [seedOf[pi], w / sum]).sort((a, b) => a[0] - b[0]);
    },
  };
}

/** Inverse-distance weights (power 2) normalized to 1, ascending by index; a coincident site takes all. */
export function idwWeights([x, y], sites) {
  if (!sites.length) return [];
  for (let i = 0; i < sites.length; i++) if ((sites[i][0] - x) ** 2 + (sites[i][1] - y) ** 2 <= 1e-18) return [[i, 1]];
  const w = sites.map(([sx, sy], i) => [i, 1 / ((sx - x) ** 2 + (sy - y) ** 2)]);
  const total = w.reduce((s, [, v]) => s + v, 0);
  return total > 0 ? w.map(([i, v]) => [i, v / total]) : [];
}

/** A point inside a simple ring: the midpoint of the widest span on its mid-height line (EditGeometry::interiorPoint). */
export function interiorPoint(ringIn) {
  const ring = ringIn.filter((p, i) => i === 0 || p[0] !== ringIn[i - 1][0] || p[1] !== ringIn[i - 1][1]);
  while (ring.length >= 2 && ring.at(-1)[0] === ring[0][0] && ring.at(-1)[1] === ring[0][1]) ring.pop();
  const centroid = () => (ring.length ? [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length] : [0, 0]);
  if (ring.length < 3) return centroid();
  const ys = ring.map((p) => p[1]),
    yc = 0.5 * (Math.min(...ys) + Math.max(...ys)),
    xs = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length];
    if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
  }
  xs.sort((a, b) => a - b);
  let best = -1,
    mid = 0;
  for (let i = 0; i + 1 < xs.length; i += 2)
    if (xs[i + 1] - xs[i] > best) {
      best = xs[i + 1] - xs[i];
      mid = 0.5 * (xs[i] + xs[i + 1]);
    }
  return best > 0 ? [mid, yc] : centroid();
}

/** Interior sample points for area-averaging over a ring: a square lattice of pitch sqrt(area / target), half a pitch in. */
export function samplePolygon(ring, target = 200) {
  if (ring.length < 3) return [];
  const want = Math.min(2000, Math.max(50, target)),
    area = Math.abs(signedRingArea(ring));
  if (!(area > 0)) return [interiorPoint(ring)];
  const xs = ring.map((p) => p[0]),
    ys = ring.map((p) => p[1]),
    minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  if (!(maxX - minX > 0) || !(maxY - minY > 0)) return [interiorPoint(ring)];
  let pitch = Math.sqrt(area / want);
  const candidates = ((maxX - minX) / pitch + 1) * ((maxY - minY) / pitch + 1);
  if (candidates > 100000) pitch *= Math.sqrt(candidates / 100000);
  const pts = [];
  for (let y = minY + 0.5 * pitch; y <= maxY; y += pitch) for (let x = minX + 0.5 * pitch; x <= maxX; x += pitch) if (pointInRing(ring, [x, y])) pts.push([x, y]);
  return pts.length ? pts : [interiorPoint(ring)];
}

/**
 * A dense weight vector as a canonical cluster key: tails under `wEps` dropped, renormalized, each weight
 * rounded to a multiple of `tol`, the rounding residual on the largest (ties toward the lowest index).
 * `{terms: [[gage, quantum]], serialized: "3:57|7:29"}`; empty when nothing is positive.
 */
export function quantizeWeights(w, tol = DEFAULT_CLUSTER_TOL, wEps = WEIGHT_EPSILON) {
  const key = { terms: [], serialized: "" };
  if (!w.length || !(tol > 0)) return key;
  const clamped = w.map((v) => (Number.isFinite(v) && v >= wEps ? v : 0)),
    total = clamped.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return key;
  let argmax = -1,
    best = 0,
    sum = 0;
  const q = clamped.map((c, i) => {
    const v = c / total,
      r = Math.round(v / tol);
    sum += r;
    if (v > best) {
      best = v;
      argmax = i;
    }
    return r;
  });
  if (argmax >= 0) q[argmax] += Math.round(1 / tol) - sum;
  q.forEach((v, i) => v > 0 && key.terms.push([i, v]));
  key.serialized = key.terms.map(([i, v]) => i + ":" + v).join("|");
  return key;
}
/** The dense weights a key stands for (each quantum × tol). */
export function dequantizeWeights(key, tol, nGages) {
  const w = new Array(Math.max(0, nGages)).fill(0);
  if (!(tol > 0)) return w;
  for (const [i, v] of key.terms) if (i >= 0 && i < nGages) w[i] = v * tol;
  return w;
}
