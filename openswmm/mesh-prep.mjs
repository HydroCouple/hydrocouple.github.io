/**
 * Generate Mesh for the open model (interaction phase M2b), the inputs half: the desktop's Generate Mesh
 * worker (openswmm.gui meshgenerationdialog.cpp steps 1–9, MeshKit mesh/pslgprep.cpp and the generator's
 * constraint joining) ported to plain JavaScript in the model's own coordinates, ending in a native MeshKit
 * `runJob` request for the WebAssembly bridge (vendor/mesh). No DOM and no engine: the session supplies
 * the network (mesh-adopt.mjs meshNetwork), the caller the layers. Polygon dissolve and conditioning use
 * the vendored JSTS (passed in, so Node tests and the mesh worker load it the same way).
 *
 * Points are `[x, y]`; rings are open (no closing duplicate); a polygon is `{outer, holes}`.
 */
import { pointInRing, signedRingArea } from "./gage-assign.mjs";

/** The generator's join radius and refinement floor, as a fraction of the minimum cell size (kRefineFloor). */
export const REFINE_FLOOR = 0.25;
/** Legacy sizing refines to this multiple of the target so the mean edge is about the target (kMeanEdge). */
export const LEGACY_MEAN_EDGE = 1.22;
/** The bridge's cell and vertex ceiling (BR:bindings.cpp). */
export const CELL_CAP = 4_000_000;
/** Node categories in the desktop's candidate order. */
export const NODE_ORDER = ["JUNCTION", "OUTFALL", "STORAGE", "DIVIDER"];

const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const keyOf = (p) => p[0] + "," + p[1];
/** A ring without its closing duplicate (or duplicates), as fresh points. */
export function openRing(ring) {
  const out = ring.map((p) => [Number(p[0]), Number(p[1])]);
  while (out.length > 1 && same(out.at(-1), out[0])) out.pop();
  return out;
}

/**
 * Rings as polygons by even-odd containment (the engine's rule for a subcatchment's outline): a ring inside an even
 * number of others is an outer, else a hole of the smallest outer holding it.
 */
export function polygonsOfRings(rings) {
  const open = rings.map(openRing).filter((r) => r.length >= 3),
    depth = open.map((r, i) => open.filter((o, j) => j !== i && pointInRing(o, r[0])).length),
    polygons = open.map((r, i) => (depth[i] % 2 ? null : { outer: r, holes: [] }));
  open.forEach((r, i) => {
    if (!(depth[i] % 2)) return;
    let best = null;
    polygons.forEach((p) => {
      if (p && pointInRing(p.outer, r[0]) && (!best || Math.abs(signedRingArea(p.outer)) < Math.abs(signedRingArea(best.outer)))) best = p;
    });
    best?.holes.push(r);
  });
  return polygons.filter(Boolean);
}

/** Squared distance from p to the segment a–b (a degenerate segment: to a). */
export function distSqToSegment(p, a, b) {
  const abx = b[0] - a[0],
    aby = b[1] - a[1],
    len2 = abx * abx + aby * aby;
  if (len2 < 1e-20) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
  return (p[0] - (a[0] + t * abx)) ** 2 + (p[1] - (a[1] + t * aby)) ** 2;
}

// ---- Exact orientation (the generator's ConstrainedDelaunay::orientExact) ----
const dv = new DataView(new ArrayBuffer(8));
/** A finite double as [BigInt mantissa, exponent]: v = m · 2^e. */
function decompose(v) {
  if (v === 0) return [0n, 0];
  dv.setFloat64(0, v);
  const hi = dv.getUint32(0),
    lo = dv.getUint32(4),
    exp = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo),
    e;
  if (exp === 0) e = -1074;
  else {
    m |= 1n << 52n;
    e = exp - 1075;
  }
  return [hi >>> 31 ? -m : m, e];
}
const ERRBOUND = (3 + 16 * 2 ** -53) * 2 ** -53;
/** The sign of the orientation of (a, b, c): 1 counterclockwise, -1 clockwise, 0 collinear; exact. */
export function orientExact(a, b, c) {
  const l = (a[0] - c[0]) * (b[1] - c[1]),
    r = (a[1] - c[1]) * (b[0] - c[0]),
    det = l - r;
  if ((l > 0 && r <= 0) || (l < 0 && r >= 0) || Math.abs(det) > ERRBOUND * (Math.abs(l) + Math.abs(r))) return Math.sign(det);
  const parts = [a[0], a[1], b[0], b[1], c[0], c[1]].map(decompose),
    nonzero = parts.filter(([m]) => m !== 0n);
  if (!nonzero.length) return 0;
  const E = Math.min(...nonzero.map(([, e]) => e)),
    [ax, ay, bx, by, cx, cy] = parts.map(([m, e]) => m << BigInt(e - E));
  const d = (ax - cx) * (by - cy) - (ay - cy) * (bx - cx);
  return d > 0n ? 1 : d < 0n ? -1 : 0;
}

// ---- Path preparation (MeshKit mesh/pslgprep.cpp) ----

/** A binary max-heap on `c` (std::priority_queue without a tie-break). */
class MaxHeap {
  constructor() {
    this.a = [];
  }
  push(e) {
    const a = this.a;
    a.push(e);
    for (let i = a.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (a[p].c >= a[i].c) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a,
      top = a[0],
      last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        if (l < a.length && a[l].c > a[m].c) m = l;
        if (r < a.length && a[r].c > a[m].c) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

/**
 * Remove the flattest vertices first while the turn there is under `maxTurnDeg` and every original vertex
 * between the new neighbors stays within `maxDeviation` of their chord (0: no cap); protected vertices and
 * an open path's ends stay (trimByStraightness). `closed`: a ring (kept at three or more vertices).
 * Returns `{pts, removed}`; `pts` is the input when nothing went.
 */
export function trimByStraightness(pts, maxTurnDeg, maxDeviation, protectedFlags = [], closed = false) {
  if (!(maxTurnDeg > 0) || pts.length < 3) return { pts, removed: 0 };
  const dup = pts.length >= 2 && same(pts[0], pts.at(-1)),
    ring = closed || dup,
    open = dup ? pts.slice(0, -1) : pts,
    n = open.length;
  if (n < 3 || (ring && n < 4)) return { pts, removed: 0 };
  const prev = Array.from({ length: n }, (_, i) => i - 1),
    next = Array.from({ length: n }, (_, i) => i + 1),
    live = new Array(n).fill(true),
    prot = Array.from({ length: n }, (_, i) => !!protectedFlags[i]),
    version = new Array(n).fill(0);
  if (ring) {
    prev[0] = n - 1;
    next[n - 1] = 0;
  } else prot[0] = prot[n - 1] = true;
  const cosMax = Math.cos((maxTurnDeg * Math.PI) / 180);
  const turnCos = (i) => {
    const a = open[prev[i]],
      b = open[i],
      c = open[next[i]];
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      vx = c[0] - b[0],
      vy = c[1] - b[1],
      lu = Math.hypot(ux, uy),
      lv = Math.hypot(vx, vy);
    if (!(lu > 0) || !(lv > 0)) return 1;
    return Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (lu * lv)));
  };
  const heap = new MaxHeap();
  const push = (i) => {
    if (!live[i] || prot[i]) return;
    const c = turnCos(i);
    if (c >= cosMax) heap.push({ c, i, ver: ++version[i] });
  };
  for (let i = 0; i < n; i++) push(i);
  const dev2 = maxDeviation > 0 ? maxDeviation * maxDeviation : -1;
  let liveCount = n,
    removed = 0;
  while (heap.size) {
    const e = heap.pop(),
      i = e.i;
    if (!live[i] || prot[i] || e.ver !== version[i]) continue;
    if (ring && liveCount <= 3) break;
    const a = prev[i],
      b = next[i];
    if (a === b) break;
    if (dev2 >= 0) {
      let ok = true;
      for (let k = (a + 1) % n; k !== b; k = (k + 1) % n)
        if (distSqToSegment(open[k], open[a], open[b]) > dev2) {
          ok = false;
          break;
        }
      if (!ok) {
        prot[i] = true;
        continue;
      }
    }
    live[i] = false;
    liveCount--;
    removed++;
    next[a] = b;
    prev[b] = a;
    push(a);
    push(b);
  }
  if (!removed) return { pts, removed: 0 };
  const out = open.filter((_, i) => live[i]);
  if (dup) out.push(out[0]);
  return { pts: out, removed };
}

const pathLength = (p) => p.reduce((s, q, i) => (i ? s + Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) : 0), 0);
/**
 * Reverse interior vertices stored backwards (when that shortens the path), then remove the vertex with the
 * sharpest turn above `maxTurnDeg` until none is left (unfoldPolyline). Returns `{pts, changed}`.
 */
export function unfoldPolyline(pts, maxTurnDeg = 150) {
  if (pts.length < 3) return { pts, changed: false };
  let out = pts.slice(),
    changed = false;
  if (pts.length >= 4) {
    const rev = [pts[0], ...pts.slice(1, -1).reverse(), pts.at(-1)];
    if (pathLength(rev) < pathLength(pts)) {
      out = rev;
      changed = true;
    }
  }
  const turnAt = (k) => {
    const ux = out[k][0] - out[k - 1][0],
      uy = out[k][1] - out[k - 1][1],
      vx = out[k + 1][0] - out[k][0],
      vy = out[k + 1][1] - out[k][1],
      nu = Math.hypot(ux, uy),
      nv = Math.hypot(vx, vy);
    if (nu === 0 || nv === 0) return 0;
    return (Math.acos(Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (nu * nv)))) * 180) / Math.PI;
  };
  for (;;) {
    let worst = -1,
      worstTurn = maxTurnDeg;
    for (let k = 1; k + 1 < out.length; k++) {
      const t = turnAt(k);
      if (t > worstTurn) {
        worstTurn = t;
        worst = k;
      }
    }
    if (worst < 0) break;
    out.splice(worst, 1);
    changed = true;
  }
  return { pts: out, changed };
}

const maxChordDeviation = (pts, lo, hi) => {
  let worst = 0;
  for (let m = lo + 1; m < hi; m++) worst = Math.max(worst, distSqToSegment(pts[m], pts[lo], pts[hi]));
  return Math.sqrt(worst);
};
const firstChordExceeder = (pts, lo, hi, maxDev) => {
  const d2 = maxDev * maxDev;
  for (let m = lo + 1; m < hi; m++) if (distSqToSegment(pts[m], pts[lo], pts[hi]) > d2) return m;
  return -1;
};
/**
 * Drop intermediate vertices closer than `minLen` to the last kept one while every dropped vertex stays
 * within `maxDeviation` of the new chord; ends kept (resampleMinLength). Returns `{pts, flagged}` (short
 * segments that had to stay).
 */
export function resampleMinLength(pts, minLen, maxDeviation) {
  if (!(minLen > 0) || pts.length <= 2) return { pts, flagged: 0 };
  const n = pts.length,
    dev = Math.max(maxDeviation, 0),
    min2 = minLen * minLen,
    kept = [0];
  let flagged = 0,
    anchor = 0;
  const far = (a, b) => (pts[b][0] - pts[a][0]) ** 2 + (pts[b][1] - pts[a][1]) ** 2 >= min2;
  for (let j = 1; j < n - 1; j++) {
    if (!far(anchor, j)) continue;
    const bad = firstChordExceeder(pts, anchor, j, dev);
    if (bad < 0) {
      kept.push(j);
      anchor = j;
    } else {
      kept.push(bad);
      anchor = bad;
      j = bad;
      flagged++;
    }
  }
  const last = n - 1;
  for (let bad; (bad = firstChordExceeder(pts, anchor, last, dev)) > 0; ) {
    kept.push(bad);
    anchor = bad;
    flagged++;
  }
  if (!far(anchor, last) && kept.length >= 2) {
    const prev = kept[kept.length - 2];
    if (maxChordDeviation(pts, prev, last) <= dev) {
      kept.pop();
      if (!far(prev, last)) flagged++;
    } else flagged++;
  }
  kept.push(last);
  return { pts: kept.map((i) => pts[i]), flagged };
}

/**
 * Untagged points (marker 0) falling in an occupied `snapEps` grid cell go; tagged points always stay and
 * occupy nothing (snapAndDedupe). `points`: `[{xy, marker}]`; returns the survivors in order.
 */
export function snapAndDedupe(points, snapEps) {
  if (!(snapEps > 0)) return points;
  const occupied = new Set();
  return points.filter((p) => {
    if (p.marker !== 0) return true;
    const k = Math.round(p.xy[0] / snapEps) + "," + Math.round(p.xy[1] / snapEps);
    if (occupied.has(k)) return false;
    occupied.add(k);
    return true;
  });
}

/** Greedy thinning in input order: a point closer than `minSep` to a kept one is not kept (greedyMinSeparation). */
export function greedyMinSeparation(pts, minSep) {
  const keep = new Array(pts.length).fill(true);
  if (!(minSep > 0)) return keep;
  const m2 = minSep * minSep,
    grid = new Map();
  pts.forEach(([x, y], i) => {
    const cx = Math.floor(x / minSep),
      cy = Math.floor(y / minSep);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const j of grid.get(cx + dx + "," + (cy + dy)) || [])
          if ((pts[j][0] - x) ** 2 + (pts[j][1] - y) ** 2 < m2) {
            keep[i] = false;
            return;
          }
    const k = cx + "," + cy;
    grid.set(k, [...(grid.get(k) || []), i]);
  });
  return keep;
}

/** Consecutive duplicates dropped: within 1e-9 (Manhattan) in Legacy, exact in Preserve (dedupeSegPath). */
export function dedupePath(path, exact = false) {
  const out = [];
  for (const p of path) if (!out.length || (exact ? !same(p, out.at(-1)) : Math.abs(p[0] - out.at(-1)[0]) + Math.abs(p[1] - out.at(-1)[1]) > 1e-9)) out.push(p);
  return out;
}

// ---- The domain ----

const bbox = (ring) => {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
};
const inBox = (b, [x, y]) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
/**
 * Containment over the domains: `inDomain` tests the outer rings only (the desktop's in-domain filter, holes
 * not tested); `inHole` whether a hole holds the point; `retained` both (what the native job keeps).
 */
export function domainIndex(domains) {
  const outers = domains.map((d) => ({ ring: d.outer, box: bbox(d.outer) })),
    holes = domains.flatMap((d) => d.holes.map((ring) => ({ ring, box: bbox(ring) })));
  const inDomain = (p) => outers.some((o) => inBox(o.box, p) && pointInRing(o.ring, p)),
    inHole = (p) => holes.some((h) => inBox(h.box, p) && pointInRing(h.ring, p));
  return { inDomain, inHole, retained: (p) => inDomain(p) && !inHole(p) };
}

/** JSTS geometry helpers over a factory. */
function geometryKit(J) {
  const f = new J.geom.GeometryFactory(),
    C = (p) => new J.geom.Coordinate(p[0], p[1]);
  const lr = (ring) => f.createLinearRing([...ring, ring[0]].map(C));
  const polygon = (d) => f.createPolygon(lr(d.outer), d.holes.map(lr));
  const ringOf = (g) => openRing(g.getCoordinates().map((c) => [c.x, c.y]));
  /** Polygons of a polygonal geometry (a collection's polygonal members); [] otherwise. */
  const polygons = (g) => {
    const out = [];
    const visit = (h) => {
      if (!h || h.isEmpty()) return;
      const type = h.getGeometryType();
      if (type === "Polygon") {
        const holes = [];
        for (let i = 0; i < h.getNumInteriorRing(); i++) holes.push(ringOf(h.getInteriorRingN(i)));
        out.push({ outer: ringOf(h.getExteriorRing()), holes });
      } else if (type === "MultiPolygon" || type === "GeometryCollection") for (let i = 0; i < h.getNumGeometries(); i++) visit(h.getGeometryN(i));
    };
    visit(g);
    return out;
  };
  const many = (list) => f.createMultiPolygon(list.map(polygon));
  /** Whether the polygon one ring bounds is valid (simpleRing; also catches fewer than three points). */
  const ringValid = (ring) => {
    try {
      return ring.length >= 3 && J.operation.valid.IsValidOp.isValid(f.createPolygon(lr(ring), []));
    } catch {
      return false;
    }
  };
  return { f, polygon, polygons, many, ringValid };
}

/** Drop vertices closer than `minEdge` to the last kept one, then from the closing edge (collapseShortEdges); null under three. */
function collapseShortEdges(ring, minEdge) {
  if (ring.length < 3) return null;
  const kept = [ring[0]];
  for (let i = 1; i < ring.length; i++) if (Math.hypot(ring[i][0] - kept.at(-1)[0], ring[i][1] - kept.at(-1)[1]) >= minEdge) kept.push(ring[i]);
  while (kept.length > 3 && Math.hypot(kept.at(-1)[0] - kept[0][0], kept.at(-1)[1] - kept[0][1]) < minEdge) kept.pop();
  return kept.length < 3 ? null : kept;
}

/**
 * Condition a region to the minimum cell size (the desktop's conditionMeshRegion, untiled): a mitred closing
 * then opening at gap/2, a topology-preserving simplify at `simplifyTolerance`, then each ring's short edges
 * collapsed (a ring left non-simple keeps its original; a hole collapsed to nothing goes). Null when the
 * morphology empties the region or fails (the caller keeps the region as drawn).
 */
export function conditionRegion(J, polygons, gap, simplifyTolerance) {
  if (!(gap > 0) || !polygons.length) return null;
  const kit = geometryKit(J),
    P = J.operation.buffer.BufferParameters,
    params = new P(2, P.CAP_ROUND, P.JOIN_MITRE, 2),
    buffer = (g, d) => J.operation.buffer.BufferOp.bufferOp(g, d, params),
    r = 0.5 * gap;
  let result;
  try {
    const opened = buffer(buffer(buffer(buffer(kit.many(polygons), r), -r), -r), r);
    if (!kit.polygons(opened).length) return null;
    result = opened;
    if (simplifyTolerance > 0) {
      const simple = J.simplify.TopologyPreservingSimplifier.simplify(result, simplifyTolerance);
      if (kit.polygons(simple).length) result = simple;
    }
  } catch {
    return null;
  }
  const out = [];
  for (const p of kit.polygons(result)) {
    let outer = collapseShortEdges(p.outer, gap);
    if (!outer) continue;
    if (!kit.ringValid(outer)) outer = p.outer;
    const holes = [];
    for (const h of p.holes) {
      const c = collapseShortEdges(h, gap);
      if (c) holes.push(kit.ringValid(c) ? c : h);
    }
    out.push({ outer, holes });
  }
  return out.length ? out : null;
}

/** Dissolve polygons into their union (UnaryUnion): `{polygons}` or `{error}`. */
export function dissolve(J, polygons) {
  const kit = geometryKit(J);
  try {
    return { polygons: kit.polygons(J.operation.union.UnaryUnionOp.union(kit.many(polygons))) };
  } catch (e) {
    // An invalid source (a bow tie, a self-touching ring) breaks the overlay; buffer(0) repairs most.
    try {
      const repaired = polygons.map((p) => kit.polygon(p).buffer(0));
      return { polygons: kit.polygons(J.operation.union.UnaryUnionOp.union(kit.f.createGeometryCollection(repaired))) };
    } catch {
      return { error: "The boundary polygons could not be dissolved: " + (e.message || e) };
    }
  }
}

/**
 * The domains to mesh (boundary ingestion, conditioning, exterior trimming, hole rings). `boundary`:
 * `{source: "extent"}` (the model extent plus 5 % a side), `{source: "subcatchments"}` (their polygons
 * dissolved) or `{source: "polygons", polygons}` (a polygon layer's polygons, dissolved). Returns
 * `{domains, notes, conditioned, holesSkipped}` or `{error}`.
 */
export function prepareDomains(J, inputs) {
  const { boundary = { source: "extent" }, network = {}, minimum, legacy, simplify = true } = inputs;
  const notes = [],
    kit = geometryKit(J);
  let source = [];
  if (boundary.source === "polygons") source = (boundary.polygons || []).map(([outer, ...holes]) => ({ outer: openRing(outer), holes: holes.map(openRing) }));
  else if (boundary.source === "subcatchments")
    source = (network.subcatchments || []).flatMap((s) => polygonsOfRings(s.rings || []));
  source = source.filter((p) => p.outer.length >= 3);
  let polygons;
  if (boundary.source === "polygons" || boundary.source === "subcatchments") {
    if (!source.length) return { error: boundary.source === "subcatchments" ? "No subcatchment has a polygon to mesh." : "The boundary layer holds no polygon." };
    const d = dissolve(J, source);
    if (d.error) return d;
    polygons = d.polygons;
  } else {
    const e = network.extent;
    if (!e || !(e[2] >= e[0] && e[3] >= e[1]) || (e[2] === e[0] && e[3] === e[1])) return { error: "The model has no extent to mesh: choose a boundary polygon layer." };
    const mx = 0.05 * (e[2] - e[0]),
      my = 0.05 * (e[3] - e[1]);
    polygons = [{ outer: [[e[0] - mx, e[1] - my], [e[2] + mx, e[1] - my], [e[2] + mx, e[3] + my], [e[0] - mx, e[3] + my]], holes: [] }];
    notes.push("Boundary: the model extent plus 5 % on each side.");
  }
  let conditioned = false;
  if (legacy && simplify && minimum > 0 && boundary.source !== "extent") {
    const c = conditionRegion(J, polygons, minimum, REFINE_FLOOR * minimum);
    if (c) {
      polygons = c;
      conditioned = true;
    } else notes.push("Footprint simplification failed; the boundary is meshed as drawn.");
  }
  const turn = legacy ? inputs.trimTurn ?? 5 : 0,
    deviation = legacy ? (inputs.trimDeviation > 0 ? inputs.trimDeviation : minimum / 10) : 0;
  let holesSkipped = 0;
  const domains = polygons.map((p) => {
    let outer = p.outer;
    if (!conditioned) {
      const t = trimByStraightness(p.outer, turn, deviation, [], true).pts;
      outer = kit.ringValid(t) ? t : p.outer;
    }
    const holes = [];
    for (const raw of p.holes) {
      const ring = conditioned ? raw : trimByStraightness(raw, turn, deviation, [], true).pts;
      if (kit.ringValid(ring)) holes.push(ring);
      else holesSkipped++;
    }
    return { outer, holes };
  });
  if (holesSkipped) notes.push(holesSkipped + " hole ring(s) are not simple polygons and were skipped.");
  return { domains, notes, conditioned, holesSkipped };
}

// ---- Constraint joining (the generator's joinConstraints) ----

/**
 * Join constraint lines that meet or nearly meet (Legacy: `preserve` false) or only where they exactly meet
 * (Preserve): 1. a vertex within `tol` of another moves onto it (anchors and domain vertices never move;
 * line ends settle before interior vertices; nothing moves in Preserve); 2. a vertex within `tol` of a segment
 * (Preserve: exactly on it) is put into it; 3. proper crossings get a shared vertex (Legacy: crossings within
 * `tol` coalesce). `polys`: `[{pts, closed, isDomain}]`, changed in place. Returns `{merged, snapped, crossings}`.
 */
export function joinConstraints(polys, anchors, tol, preserve = false) {
  const rep = { merged: 0, snapped: 0, crossings: 0 };
  if (!(tol > 0)) return rep;
  const joins = (p) => p.pts.length >= 2;
  const cellKey = (p) => Math.floor(p[0] / tol) + "," + Math.floor(p[1] / tol);
  const reps = new Map();
  const settle = (holder, k, canMove) => {
    canMove = canMove && !preserve;
    const v = holder[k],
      cx = Math.floor(v[0] / tol),
      cy = Math.floor(v[1] / tol);
    let best = tol,
      to = null;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const q of reps.get(cx + dx + "," + (cy + dy)) || []) {
          if (same(q, v)) return;
          const d = Math.hypot(v[0] - q[0], v[1] - q[1]);
          if (d < best) {
            best = d;
            to = q;
          }
        }
    if (to && canMove) {
      holder[k] = [to[0], to[1]];
      rep.merged++;
    } else {
      const key = cx + "," + cy;
      if (!reps.has(key)) reps.set(key, []);
      reps.get(key).push(v);
    }
  };
  for (const a of anchors) settle([a], 0, false);
  for (const p of polys) if (joins(p) && p.isDomain) for (let k = 0; k < p.pts.length; k++) settle(p.pts, k, false);
  const before = polys.map((p) => (joins(p) && !p.isDomain ? p.pts.map((q) => q.slice()) : null));
  for (const p of polys)
    if (joins(p) && !p.isDomain && !p.closed) {
      settle(p.pts, 0, true);
      settle(p.pts, p.pts.length - 1, true);
    }
  for (const p of polys) if (joins(p) && !p.isDomain) for (let k = 0; k < p.pts.length; k++) if (p.closed || (k > 0 && k + 1 < p.pts.length)) settle(p.pts, k, true);
  polys.forEach((p, i) => {
    if (!before[i] || before[i].every((q, k) => p.pts[k] && same(q, p.pts[k]))) return;
    const dd = [];
    for (const q of p.pts) if (!dd.length || !same(dd.at(-1), q)) dd.push(q);
    if (p.closed && dd.length > 1 && same(dd[0], dd.at(-1))) dd.pop();
    p.pts = dd.length >= (p.closed ? 3 : 2) ? dd : before[i];
  });

  let segs = [],
    grid = new Map(),
    cell = 0;
  const cellOf = (v) => Math.floor(v / cell);
  const index = () => {
    segs = [];
    grid = new Map();
    let total = 0;
    polys.forEach((p, i) => {
      if (!joins(p)) return;
      const n = p.pts.length,
        edges = p.closed ? n : n - 1;
      for (let k = 0; k < edges; k++) {
        const a = p.pts[k],
          b = p.pts[(k + 1) % n];
        segs.push({ poly: i, k, a, b });
        total += Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
    });
    cell = Math.max(4 * tol, total / 200000, 1e-12);
    segs.forEach((s, si) => {
      const { a, b } = s,
        n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / cell));
      for (let j = 0; j < n; j++) {
        const u = [a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n],
          w = [a[0] + ((b[0] - a[0]) * (j + 1)) / n, a[1] + ((b[1] - a[1]) * (j + 1)) / n];
        for (let y = cellOf(Math.min(u[1], w[1])); y <= cellOf(Math.max(u[1], w[1])); y++)
          for (let x = cellOf(Math.min(u[0], w[0])); x <= cellOf(Math.max(u[0], w[0])); x++) {
            const k = x + "," + y;
            if (!grid.has(k)) grid.set(k, []);
            const list = grid.get(k);
            if (list.at(-1) !== si) list.push(si);
          }
      }
    });
  };
  const apply = (cuts) => {
    polys.forEach((p, i) => {
      if (!joins(p)) return;
      const pts = p.pts,
        n = pts.length,
        edges = p.closed ? n : n - 1,
        out = [];
      let changed = false;
      for (let k = 0; k < n; k++) {
        out.push(pts[k]);
        if (k >= edges) continue;
        const c = cuts.get(i + ":" + k);
        if (!c) continue;
        c.sort((l, r) => l[0] - r[0]);
        for (const [, q] of c)
          if (!same(out.at(-1), q) && !same(q, pts[(k + 1) % n])) {
            out.push(q);
            changed = true;
          }
      }
      if (changed) p.pts = out;
    });
  };
  const addCut = (cuts, poly, k, t, q) => {
    const key = poly + ":" + k;
    if (!cuts.has(key)) cuts.set(key, []);
    cuts.get(key).push([t, q]);
  };

  // 2. A vertex within tol of a segment goes into it.
  index();
  {
    const points = [],
      seen = new Set();
    const note = (q) => {
      if (seen.has(keyOf(q))) return;
      seen.add(keyOf(q));
      points.push(q);
    };
    for (const a of anchors) note(a);
    for (const s of segs) for (const q of [s.a, s.b]) note(q);
    const cuts = new Map(),
      tol2 = tol * tol;
    for (const v of points) {
      const tried = new Set();
      for (let y = cellOf(v[1] - tol); y <= cellOf(v[1] + tol); y++)
        for (let x = cellOf(v[0] - tol); x <= cellOf(v[0] + tol); x++)
          for (const si of grid.get(x + "," + y) || []) {
            if (tried.has(si)) continue;
            tried.add(si);
            const s = segs[si];
            if (same(v, s.a) || same(v, s.b)) continue;
            const dx = s.b[0] - s.a[0],
              dy = s.b[1] - s.a[1],
              len2 = dx * dx + dy * dy;
            if (!(len2 > 0)) continue;
            const t = ((v[0] - s.a[0]) * dx + (v[1] - s.a[1]) * dy) / len2;
            if (!(t > 0 && t < 1) || (preserve ? orientExact(s.a, s.b, v) !== 0 : distSqToSegment(v, s.a, s.b) >= tol2)) continue;
            addCut(cuts, s.poly, s.k, t, v);
            rep.snapped++;
          }
    }
    if (cuts.size) apply(cuts);
  }

  // 3. Crossings get a shared vertex.
  index();
  {
    const cross = (u, v) => u[0] * v[1] - u[1] * v[0],
      cuts = new Map(),
      crossPts = new Map();
    const snapped = (p) => {
      if (preserve) return p;
      const cx = Math.floor(p[0] / tol),
        cy = Math.floor(p[1] / tol);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const q = crossPts.get(cx + dx + "," + (cy + dy));
          if (q && Math.hypot(q[0] - p[0], q[1] - p[1]) < tol) return q;
        }
      crossPts.set(cellKey(p), p);
      return p;
    };
    const straddles = (a, b, c, d) => {
      const oc = orientExact(a, b, c),
        od = orientExact(a, b, d);
      return (oc > 0 && od < 0) || (oc < 0 && od > 0);
    };
    const tested = new Set();
    for (const ids of grid.values())
      for (let x = 0; x < ids.length; x++)
        for (let y = x + 1; y < ids.length; y++) {
          const s1 = Math.min(ids[x], ids[y]),
            s2 = Math.max(ids[x], ids[y]),
            pair = s1 * segs.length + s2;
          if (tested.has(pair)) continue;
          tested.add(pair);
          const A = segs[s1],
            B = segs[s2],
            r = [A.b[0] - A.a[0], A.b[1] - A.a[1]],
            q = [B.b[0] - B.a[0], B.b[1] - B.a[1]],
            den = cross(r, q);
          if (den === 0 || !straddles(A.a, A.b, B.a, B.b) || !straddles(B.a, B.b, A.a, A.b)) continue;
          const ba = [B.a[0] - A.a[0], B.a[1] - A.a[1]],
            t = cross(ba, q) / den,
            u = cross(ba, r) / den;
          if (!(t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9)) continue;
          const p = snapped([A.a[0] + r[0] * t, A.a[1] + r[1] * t]);
          addCut(cuts, A.poly, A.k, t, p);
          addCut(cuts, B.poly, B.k, u, p);
          rep.crossings++;
        }
    if (cuts.size) apply(cuts);
  }
  return rep;
}

// ---- The request ----

/** Check the sizing as the desktop's resolution validation does; returns an error text or "". */
export function sizingError(s) {
  const legacy = (s.rules || "legacy") === "legacy";
  if (!(s.minimum > 0)) return "The minimum cell size must be positive.";
  if (s.maximum > 0 && s.maximum < s.minimum) return "The maximum cell size must be at least the minimum.";
  if (s.refineNear && !(s.featureSize >= s.minimum && (!(s.maximum > 0) || s.featureSize <= s.maximum))) return "The size near features must lie between the minimum and the maximum.";
  if (!(s.transition >= 1.05)) return "The size transition rate must be at least 1.05.";
  if (legacy && s.minimumEdge > 0) return "A minimum delivered edge needs Verified or Strict sizing.";
  if (legacy && s.coarsening?.enabled && s.coarsening.order === "resolutionAware") return "Resolution-aware coarsening needs Verified or Strict sizing.";
  return "";
}

/**
 * The native job request for the open model, with what the finishing pass needs. `inputs` (lengths in model
 * XY units, heights in mesh Z units):
 * - `boundary`, `policy` ("legacy" | "preserve" | "bounded"), `simplify`, `trimTurn`, `trimDeviation` (prepareDomains; bounded
 *   also `bounded` {areaPercent, zDeviation} and `simplifyConstraints`, MeshKit's simplifier);
 * - `network`: `{nodes: [{id, type, x, y, rim, virtual, coupleable}], links: [{id, coords}], subcatchments: [{id, rings}], extent}`
 *   (rim in mesh Z units or null);
 * - `nodes`: `{enabled, useRim, separation}` (0: the minimum size still applies); `conduits`, `subcatchments` (booleans);
 * - `points`: `[[x, y, z?]]`, `lines`: `[[[x, y, z?], …]]` (auxiliary layers; z only when their Z is used);
 * - `sizing`: `{rules, minimum, maximum, minimumEdge, transition, refineNear, featureSize, minimumAngle, smoothing,
 *   coarsening: {enabled, passes, order}, cellBudget}`;
 * - `terrainFor(box)`: once the domains are known (`box` their [x0, y0, x1, y1]), the terrain or null for none:
 *   `{raster (the native grid), demAt(x, y) (mesh Z units, NaN uncovered), tolerance}` or `{error}`;
 * - `metadata`: `{horizontalMetresPerUnit, verticalMetresPerUnit, crs}`.
 * Returns `{request, plan, report}` or `{error}`; `plan.terrain` is what `terrainFor` gave.
 */
export function prepareMeshRequest(J, inputs) {
  const s = inputs.sizing || {},
    minimum = s.minimum,
    legacy = (inputs.policy || "legacy") === "legacy";
  const bad = sizingError(s);
  if (bad) return { error: bad };
  const dom = prepareDomains(J, { ...inputs, minimum, legacy });
  if (dom.error) return dom;
  const { domains } = dom,
    { inDomain, inHole, retained } = domainIndex(domains),
    network = inputs.network || {},
    terrain = inputs.terrainFor ? inputs.terrainFor(bbox(domains.flatMap((d) => d.outer))) : null;
  if (terrain?.error) return terrain;
  const hasDem = !!terrain,
    report = { notes: [...dom.notes], nodesPinned: 0, nodesDemoted: [], nodesOutside: [], nodesInHoles: [], pointsDropped: 0, linksSkipped: [], linksUnfolded: 0, linesSkipped: 0, segmentsOutside: 0, holesSkipped: dom.holesSkipped };
  const turn = legacy ? inputs.trimTurn ?? 5 : 0,
    deviation = legacy ? (inputs.trimDeviation > 0 ? inputs.trimDeviation : minimum / 10) : 0;
  const demAt = terrain?.demAt || (() => NaN);

  // Nodes → pinned vertices (marker 100, 101, …), in the desktop's candidate order.
  const steiner = [],
    nodeMarker = new Map(),
    rimNodes = [],
    seeds = [];
  let nextMarker = 100;
  const nodeOpts = inputs.nodes || { enabled: true, useRim: true, separation: 0 };
  if (nodeOpts.enabled !== false) {
    const candidates = NODE_ORDER.flatMap((type) => (network.nodes || []).filter((n) => n.type === type && !n.virtual && Number.isFinite(n.x) && Number.isFinite(n.y)));
    const inside = [];
    for (const n of candidates) {
      if (!inDomain([n.x, n.y])) report.nodesOutside.push(n.id);
      else if (inHole([n.x, n.y])) report.nodesInHoles.push(n.id);
      else inside.push(n);
    }
    const keep = greedyMinSeparation(
      inside.map((n) => [n.x, n.y]),
      Math.max(nodeOpts.separation > 0 ? nodeOpts.separation : 0, minimum),
    );
    inside.forEach((n, i) => {
      if (!keep[i]) return report.nodesDemoted.push(n.id);
      const hasRim = Number.isFinite(n.rim),
        useRim = nodeOpts.useRim !== false;
      let z = NaN;
      if (hasRim && (useRim || !hasDem)) {
        z = n.rim;
        if (hasDem && useRim) {
          const t = demAt(n.x, n.y);
          if (Number.isFinite(t)) z = Math.min(z, t);
        }
      }
      if (hasRim && useRim) rimNodes.push({ x: n.x, y: n.y, z: n.rim });
      steiner.push({ xy: [n.x, n.y], marker: nextMarker, z });
      nodeMarker.set(nextMarker++, n.id);
    });
    report.nodesPinned = nodeMarker.size;
  }

  // Links → constraint lines (marker after the nodes').
  const lines = [];
  const dedupe = (p) => dedupePath(p, !legacy);
  const clip = (p) => (p.length <= 2 ? p : dedupe([p[0], ...p.slice(1, -1).filter(inDomain), p.at(-1)]));
  if (inputs.conduits !== false)
    for (const link of network.links || []) {
      let path = dedupe((link.coords || []).map((p) => [p[0], p[1]]));
      if (legacy) {
        const u = unfoldPolyline(path, 150);
        if (u.changed) report.linksUnfolded++;
        path = resampleMinLength(clip(u.pts), minimum, 0.1 * minimum).pts;
      } else if (path.some(inDomain) && path.some((p) => !inDomain(p))) return { error: "Conduit " + link.id + " has vertices outside the meshing domain. Clip its source geometry before using the preserve or bounded policy." };
      if (path.length < 2 || !inDomain(path[0]) || !inDomain(path.at(-1))) {
        report.linksSkipped.push(link.id);
        continue;
      }
      lines.push({ pts: path, closed: false, marker: nextMarker++, id: link.id });
    }

  // Auxiliary points (marker 0), kept inside the retained domain.
  for (const p of inputs.points || []) {
    const xy = [p[0], p[1]];
    if (!retained(xy)) {
      report.pointsDropped++;
      continue;
    }
    const z = Number.isFinite(p[2]) ? p[2] : NaN;
    steiner.push({ xy, marker: 0, z });
  }
  const before = steiner.length,
    pinned = snapAndDedupe(steiner, 0.01 * minimum);
  report.pointsMerged = before - pinned.length;
  for (const p of pinned) if (Number.isFinite(p.z)) seeds.push({ x: p.xy[0], y: p.xy[1], z: p.z });

  // Auxiliary lines (marker 0): 3D vertices seed the elevations; trimmed by straightness.
  const lineZ = new Map();
  for (const raw of inputs.lines || []) {
    const pts = raw.map((p) => [p[0], p[1]]);
    if (!legacy && pts.some(inDomain) && pts.some((p) => !inDomain(p))) return { error: "A constraint line crosses the meshing domain with outside vertices. Clip it to the domain before using the preserve or bounded policy." };
    raw.forEach((p) => {
      if (Number.isFinite(p[2]) && inDomain([p[0], p[1]])) {
        lineZ.set(keyOf(p), p[2]);
        seeds.push({ x: p[0], y: p[1], z: p[2] });
      }
    });
    const path = trimByStraightness(clip(dedupe(pts)), turn, deviation).pts;
    if (path.length < 2 || !inDomain(path[0]) || !inDomain(path.at(-1))) {
      report.linesSkipped++;
      continue;
    }
    lines.push({ pts: path, closed: false, marker: 0 });
  }

  // Joining within a quarter of the minimum size (Preserve: exact junctions only).
  const polys = [
    ...domains.map((d) => ({ pts: d.outer.map((p) => p.slice()), closed: true, isDomain: true, kind: 0, marker: 1 })),
    ...domains.flatMap((d) => d.holes.map((h) => ({ pts: h.map((p) => p.slice()), closed: true, kind: 1, marker: 0 }))),
    ...lines.map((l) => ({ ...l, kind: 2 })),
  ];
  report.join = joinConstraints(
    polys,
    pinned.map((p) => p.xy),
    REFINE_FLOOR * minimum,
    !legacy,
  );

  // A line piece outside the retained domain is dropped (the desktop's mesh floods it away).
  const pieces = [];
  for (const p of polys) {
    if (p.kind !== 2) {
      pieces.push(p);
      continue;
    }
    let run = [p.pts[0]];
    for (let k = 1; k < p.pts.length; k++) {
      const a = p.pts[k - 1],
        b = p.pts[k];
      if (retained([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) run.push(b);
      else {
        report.segmentsOutside++;
        if (run.length >= 2) pieces.push({ ...p, pts: run });
        run = [b];
      }
    }
    if (run.length >= 2) pieces.push({ ...p, pts: run });
  }

  // Bounded simplification (M2d-H), the desktop's third geometry policy: MeshKit's constraint simplifier and the
  // independent audit it always runs after, over the domain rings, holes and lines within the trim turn and deviation
  // and the ring area and elevation limits; conduits and quad region rings stay as authored, nodes and points protected.
  if (inputs.policy === "bounded") {
    if (!inputs.simplifyConstraints) return { error: "Bounded simplification needs MeshKit's constraint simplifier." };
    const b = inputs.bounded || {},
      policy = { mode: "simplify", maxDeviation: inputs.trimDeviation > 0 ? inputs.trimDeviation : minimum / 10, maxTurnDegrees: inputs.trimTurn ?? 5, maxAreaChangeFraction: (b.areaPercent ?? 0.1) / 100, maxZDeviation: b.zDeviation > 0 ? b.zDeviation : 0 };
    const features = pieces.map((p, i) => {
      const f = { id: "f" + i, xy: p.pts.flat(), closed: p.kind !== 2, role: p.kind === 0 ? "domain" : p.kind === 1 ? "hole" : "line", policy: p.kind === 2 && p.id !== undefined ? { mode: "preserve" } : policy };
      if (p.kind === 2 && p.pts.every((q) => lineZ.has(keyOf(q)))) f.z = p.pts.map((q) => lineZ.get(keyOf(q)));
      return f;
    });
    (inputs.quads?.regions || []).forEach((r, i) => features.push({ id: "region" + i, xy: r.ring.flat(), closed: true, role: "protected", policy: { mode: "preserve" } }));
    const out = inputs.simplifyConstraints({ features, protectedPoints: pinned.flatMap((p) => p.xy) });
    if (!out.ok) return { error: out.audit && !out.audit.ok ? "Constraint preparation failed its independent audit: " + out.audit.error : "Bounded simplification failed: " + out.error };
    pieces.forEach((p, i) => {
      const xy = out.features[i].xy;
      p.pts = [];
      for (let k = 0; k < xy.length; k += 2) p.pts.push([xy[k], xy[k + 1]]);
    });
    report.bounded = { removed: 0, deviation: 0, areaChange: 0, features: out.audit.featuresChecked, segments: out.audit.segmentsChecked };
    for (const c of out.changes) {
      report.bounded.removed += c.removed;
      report.bounded.deviation = Math.max(report.bounded.deviation, c.maxDeviation);
      report.bounded.areaChange = Math.max(report.bounded.areaChange, Math.abs(c.areaChange));
    }
  }

  // Points: pinned first (the first source of an exact duplicate supplies the delivered marker).
  const xy = [],
    markers = [],
    heights = [],
    index = new Map();
  const add = (p, marker = 0, z = NaN) => {
    const k = keyOf(p);
    let i = index.get(k);
    if (i === undefined) {
      i = markers.length;
      index.set(k, i);
      xy.push(p[0], p[1]);
      markers.push(marker);
      heights.push(Number.isFinite(z) ? z : lineZ.get(k) ?? NaN);
    } else if (!Number.isFinite(heights[i]) && Number.isFinite(z)) heights[i] = z;
    return i;
  };
  for (const p of pinned) {
    // A pinned point the joining left outside the retained domain would fail the job (unused_source_point).
    if (!retained(p.xy)) continue;
    add(p.xy, p.marker, p.z);
  }
  // Conduit strips (M2d): the desktop's quad strip along every conduit, none with quads off and, under the preserve
  // policy, none on a conduit drawn with more than two points. report.conduitPaths names each strip path's conduit.
  const strip = (inputs.quads?.mode || "off") !== "off" && inputs.quads?.conduitStripWidth > 0 ? inputs.quads.conduitStripWidth : 0;
  const paths = [];
  for (const p of pieces) {
    const vertices = p.pts.map((q) => add(q, p.kind === 0 ? 1 : 0));
    const path = { kind: p.kind, marker: p.marker, vertices };
    if (p.kind === 2) path.closed = false;
    if (strip && p.kind === 2 && p.id !== undefined && (legacy || p.pts.length <= 2)) {
      path.stripWidth = strip;
      (report.conduitPaths ??= {})[paths.length + 1] = p.id;
    }
    paths.push(path);
  }

  // Subcatchment seeds: each one's bounding-box center, tagged subcatch_<ID>, in model order.
  const regionSeeds = [];
  if (inputs.subcatchments !== false)
    for (const sc of network.subcatchments || []) {
      const ring = sc.rings?.flat() || [];
      if (!ring.length) continue;
      const b = bbox(ring);
      if (!(b[2] >= b[0] && b[3] >= b[1])) continue;
      regionSeeds.push({ x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2, tag: "subcatch_" + sc.id, id: sc.id });
    }

  // Sizing rules (not the geometry policy): Legacy refines to 1.22 × the targets and audits nothing.
  const legacySizing = (s.rules || "legacy") === "legacy",
    f = legacySizing ? LEGACY_MEAN_EDGE : 1,
    max = s.maximum > 0 ? f * s.maximum : 0,
    budget = Math.min(CELL_CAP, Math.max(1000, Math.round(s.cellBudget || CELL_CAP)));
  const options = {
    cells: "triangles",
    minimumTarget: minimum,
    minimumAngleDegrees: s.minimumAngle ?? 33,
    smoothingPasses: s.smoothing ?? 4,
    // The desktop's lattice seeding: hexagonal lattices from the minimum target (times 1.22 under Legacy sizing).
    latticeSpacing: s.latticeSeeding ? f * minimum : 0,
    strictSizing: s.rules === "strict",
    adjacentRatio: legacySizing ? 0 : s.transition,
    minimumEdge: !legacySizing && s.minimumEdge > 0 ? s.minimumEdge : 0,
    coarsenPasses: s.coarsening?.enabled ? s.coarsening.passes ?? 3 : 0,
    coarseningOrder: s.coarsening?.order === "resolutionAware" ? "resolutionAware" : "legacyFlatness",
  };
  if (hasDem) options.terrainTolerance = terrain.tolerance > 0 ? terrain.tolerance : 0;
  if (hasDem && terrain.policy) options.terrainPolicy = terrain.policy;
  else options.flatElevation = 0; // replaced by the interpolation after meshing
  const request = {
    points: xy,
    paths,
    pointMarkers: markers,
    pointElevations: heights,
    maximumSize: max,
    options,
    metadata: inputs.metadata || {},
    limits: { maxCells: budget, maxVertices: CELL_CAP },
  };
  if (hasDem) request.raster = terrain.raster;
  // Terrain break lines (M2d-B): the job trims them and keeps them as edges that do not bound regions.
  if (hasDem && terrain.breaklines?.lines.length) {
    request.terrainLines = terrain.breaklines.lines;
    if (terrain.breaklines.minimumLength > 0) options.minimumTerrainLineLength = terrain.breaklines.minimumLength;
  }
  // The graded size field: near features when asked; Legacy terrain block sizes as its terrain term (scaled as the
  // other targets), seeded by the features only when refining near them, as the desktop.
  if (s.refineNear || terrain?.blocks)
    request.sizeField = {
      nearSize: f * s.featureSize,
      gradation: s.transition - 1,
      areaFloor: 0.4330127018922193 * minimum * minimum,
      maxSize: max,
      ...(s.refineNear ? {} : { features: false }),
      ...(terrain?.blocks ? { terrainBlocks: { ...terrain.blocks, scale: f } } : {}),
    };

  // Quads (M2c): quad regions (a polygon layer's features, named subcatchments) and prebuilt corridor patches, as the
  // desktop's quad modes: off (triangles; regions keep their outlines, spacing and tags), corridors, and corridors
  // with open blocks (MeshKit's unified planning).
  const q = inputs.quads || {},
    quadMode = q.mode || "off",
    kit = geometryKit(J),
    quadRegions = [],
    labels = [],
    ids = new Map();
  for (const r of q.regions || []) {
    const name = r.label || r.tag || "#" + (quadRegions.length + 1),
      cells = String(r.cells ?? "").trim().toLowerCase() || "auto";
    if (!["auto", "triangles", "required_quads"].includes(cells)) return { error: "Quad region " + name + " has cells = " + r.cells + ": use auto, triangles or required_quads." };
    const required = cells === "required_quads" || (!!q.requireMapped && cells !== "triangles");
    if (required && quadMode === "off") return { error: "Quads are off (triangles only), which conflicts with quad region " + name + " requiring mapped quads." };
    let ring = openRing(r.ring);
    if (legacy) ring = trimByStraightness(ring, turn, deviation, [], true).pts;
    if (!kit.ringValid(ring)) {
      if (required) return { error: "Quad region " + name + " requires mapped quads, but its outline is not a simple polygon." };
      report.notes.push("Quad region " + name + " is not a simple polygon and was skipped.");
      continue;
    }
    const region = { ring, holes: (r.holes || []).map(openRing).filter((h) => h.length >= 3), mode: cells === "triangles" ? "trianglesOnly" : "auto", requireMapped: required, spacing: r.spacing > 0 && Number.isFinite(r.spacing) ? r.spacing : 0, tag: r.tag || "" };
    if (region.tag) {
      if (!ids.has(region.tag)) {
        ids.set(region.tag, ids.size + 1);
        labels.push({ id: ids.size, name: region.tag });
      }
      region.attribute = ids.get(region.tag);
    }
    quadRegions.push(region);
  }
  const patches = q.patches || [];
  if (patches.length && quadMode === "off") return { error: "Quads are off (triangles only), so the corridors cannot be inserted: choose a quad mode or remove the corridors." };
  if (quadMode !== "off") {
    options.cells = "automaticMixed";
    options.automaticBlocks = quadMode === "blocks";
    // The desktop's patch planning: Legacy routing (its default, and the only one with Legacy sizing) maps each
    // four-sided region alone and places open blocks by a pilot pass; Unified plans them jointly.
    options.patchRouting = q.planning === "unified" && (s.rules || "legacy") !== "legacy" ? "unified" : "legacy";
  }
  if (report.conduitPaths) options.stripSizeScale = f;
  // The desktop's streets and ditches (on with quads by default): quads between facing terrain break lines.
  if (quadMode !== "off" && q.streetQuads && request.terrainLines?.length) {
    options.quadsBetweenBreaklines = true;
    options.stripSizeScale = f;
  }
  if (quadRegions.length)
    request.quadRegions = quadRegions.map((r) => ({ ring: r.ring.flat(), holes: r.holes.map((h) => h.flat()), attribute: r.attribute || 0, mode: r.mode, requireMapped: r.requireMapped, spacing: r.spacing, tag: r.tag }));
  if (labels.length) request.labels = labels;
  if (patches.length) request.fixedPatches = patches;
  report.quadRegions = quadRegions.length;
  return {
    request,
    plan: { domains, nodeMarker, rimNodes, seeds, regionSeeds, sourceHeights: heights, legacy, minimum, conditioned: dom.conditioned, terrain, quadRegions, patches },
    report,
  };
}

/** The area a domain list covers (outer minus holes), for the report. */
export const domainArea = (domains) => domains.reduce((a, d) => a + Math.abs(signedRingArea(d.outer)) - d.holes.reduce((h, r) => h + Math.abs(signedRingArea(r)), 0), 0);
