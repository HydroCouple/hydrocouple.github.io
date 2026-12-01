/**
 * Generate Mesh for the open model (interaction phases M2b, M2c), the results half: what the desktop does with a
 * generated mesh before adopting it (openswmm.gui meshgenerationdialog.cpp steps 14–19, MeshKit's region flood
 * and meshreorder.cpp, the GUI's meshnodemapper.cpp, MeshKit's InpMeshWriter): region tags (quad regions and
 * corridor patches, then subcatchment and region seeds flooded across constraint edges), Hilbert renumbering,
 * vertex elevations (the DEM with its coverage fill, or inverse distance / natural neighbor from the rim and
 * feature heights; the flatten radius only lowers), node coupling (pinned vertices, then the mapper: coincident
 * vertex, else containing cell), Manning's n and the initial condition, and the [2D_*] sections the deck takes.
 * No DOM, no engine.
 *
 * A mesh here holds triangles then quads, the engine's cell order: `{x, y, z, marker, vtag, cv (every cell's
 * vertices, flat), co (cell c's vertices are cv[co[c]..co[c+1]]), nt (triangles), tag, region, n, depth, hgl,
 * vertexCoupling: Map(vertex → {node, cd, area, set}), cellCoupling: [{cell, node, cd, area, set}]}`.
 */
import { naturalNeighbors, interiorPoint } from "./nn-weights.mjs";
import { gText } from "./spatial-assign.mjs";
import { NODE_ORDER } from "./mesh-prep.mjs";

/** The coupling defaults the desktop authors (MeshVertex and CellCoupling). */
export const VERTEX_CD = 0.65,
  VERTEX_AREA = 1,
  CELL_CD = 0.65,
  CELL_AREA = 2;

export const cellCount = (m) => m.co.length - 1;
const ringOf = (m, c) => m.cv.subarray(m.co[c], m.co[c + 1]);

/** A mesh from vertex coordinates and cells (`[[v0, v1, v2] | [v0, v1, v2, v3]]`, triangles first). */
export function meshOfCells(x, y, cells, z = null) {
  const nv = x.length,
    co = new Uint32Array(cells.length + 1);
  cells.forEach((c, i) => (co[i + 1] = co[i] + c.length));
  const cv = new Uint32Array(co[cells.length]);
  cells.forEach((c, i) => cv.set(c, co[i]));
  const nt = cells.findIndex((c) => c.length === 4);
  return {
    x: Float64Array.from(x),
    y: Float64Array.from(y),
    z: z ? Float64Array.from(z) : new Float64Array(nv),
    marker: new Int32Array(nv),
    vtag: new Array(nv).fill(""),
    cv,
    co,
    nt: nt < 0 ? cells.length : nt,
    tag: new Array(cells.length).fill(""),
    region: new Int32Array(cells.length),
    vertexCoupling: new Map(),
    cellCoupling: [],
  };
}

/** A native job result as a mesh: its triangles, then its quads; each cell's region id. */
export function meshOfResult(r) {
  const nv = r.xyz.length / 3,
    nt = r.triangles.length / 3,
    nq = (r.quads?.length || 0) / 4,
    x = new Float64Array(nv),
    y = new Float64Array(nv),
    z = new Float64Array(nv);
  for (let i = 0; i < nv; i++) [x[i], y[i], z[i]] = [r.xyz[3 * i], r.xyz[3 * i + 1], r.xyz[3 * i + 2]];
  const co = new Uint32Array(nt + nq + 1);
  for (let c = 1; c <= nt + nq; c++) co[c] = co[c - 1] + (c <= nt ? 3 : 4);
  const cv = new Uint32Array(co[nt + nq]);
  cv.set(r.triangles, 0);
  if (nq) cv.set(r.quads, 3 * nt);
  const region = new Int32Array(nt + nq);
  region.set(r.triangleRegion || [], 0);
  if (nq) region.set(r.quadRegion || [], nt);
  return { x, y, z, marker: Int32Array.from(r.vertexMarkers), vtag: new Array(nv).fill(""), cv, co, nt, tag: new Array(nt + nq).fill(""), region, vertexCoupling: new Map(), cellCoupling: [] };
}

/** Containment of a point in a triangle, edges included (meshnodemapper.cpp pointInTriangle). */
export function pointInTriangle(p, a, b, c) {
  const d1 = (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]),
    d2 = (p[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (p[1] - c[1]),
    d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1]),
    eps = 1e-12 * Math.max(Math.abs(d1) + Math.abs(d2) + Math.abs(d3), 1);
  const neg = d1 < -eps || d2 < -eps || d3 < -eps,
    pos = d1 > eps || d2 > eps || d3 > eps;
  return !(neg && pos);
}
const corner = (m, v) => [m.x[v], m.y[v]];
/** Whether a cell holds `p`, edges included; a quad as its fan from the first corner (the engine's split). */
function inCell(m, c, p) {
  const r = ringOf(m, c);
  for (let k = 1; k + 1 < r.length; k++) if (pointInTriangle(p, corner(m, r[0]), corner(m, r[k]), corner(m, r[k + 1]))) return true;
  return false;
}

/** A grid of cell bounding boxes: `cellsNear([x0, y0, x1, y1])` lists candidate cells in ascending order. */
function cellGrid(m) {
  const nc = cellCount(m);
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let v = 0; v < m.x.length; v++) {
    x0 = Math.min(x0, m.x[v]);
    x1 = Math.max(x1, m.x[v]);
    y0 = Math.min(y0, m.y[v]);
    y1 = Math.max(y1, m.y[v]);
  }
  const g = Math.max(Math.sqrt(((x1 - x0) * (y1 - y0)) / Math.max(nc, 1)), 1e-9),
    grid = new Map(),
    boxes = new Float64Array(4 * nc);
  for (let c = 0; c < nc; c++) {
    const vs = ringOf(m, c);
    let bx0 = Infinity,
      by0 = Infinity,
      bx1 = -Infinity,
      by1 = -Infinity;
    for (const v of vs) {
      bx0 = Math.min(bx0, m.x[v]);
      bx1 = Math.max(bx1, m.x[v]);
      by0 = Math.min(by0, m.y[v]);
      by1 = Math.max(by1, m.y[v]);
    }
    boxes.set([bx0, by0, bx1, by1], 4 * c);
    for (let j = Math.floor(by0 / g); j <= Math.floor(by1 / g); j++)
      for (let i = Math.floor(bx0 / g); i <= Math.floor(bx1 / g); i++) {
        const k = i + "," + j;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(c);
      }
  }
  return {
    cellsNear([qx0, qy0, qx1, qy1]) {
      const out = new Set();
      for (let j = Math.floor(qy0 / g); j <= Math.floor(qy1 / g); j++)
        for (let i = Math.floor(qx0 / g); i <= Math.floor(qx1 / g); i++)
          for (const c of grid.get(i + "," + j) || []) if (boxes[4 * c] <= qx1 && boxes[4 * c + 2] >= qx0 && boxes[4 * c + 1] <= qy1 && boxes[4 * c + 3] >= qy0) out.add(c);
      return [...out].sort((a, b) => a - b);
    },
  };
}
/** The lowest-numbered cell holding `p` (edges included), or -1. */
function cellAt(m, grid, p, tol = 0) {
  for (const c of grid.cellsNear([p[0] - tol, p[1] - tol, p[0] + tol, p[1] + tol])) if (inCell(m, c, p)) return c;
  return -1;
}
const edgeKey = (a, b) => (a < b ? a + "," + b : b + "," + a);

/** Cells whose native region id a label names take that name as their tag (quad regions). */
export function tagRegions(m, labels = []) {
  const names = new Map(labels.map((l) => [l.id, l.name]));
  for (let c = 0; c < cellCount(m); c++) if (!m.tag[c] && m.region[c] && names.has(m.region[c])) m.tag[c] = names.get(m.region[c]);
}
const quadKey = (pts) =>
  pts
    .map((p) => p[0] + "," + p[1])
    .sort()
    .join(";");
/**
 * Quads a corridor patch delivered (inserted as given, so their corners are the patch's exactly) take its tag;
 * `patches`: `[{xy, quads, tag}]`. Returns the number tagged.
 */
export function tagPatchQuads(m, patches) {
  const tags = new Map();
  for (const p of patches) {
    if (!p.tag) continue;
    for (let i = 0; i < p.quads.length; i += 4) tags.set(quadKey([0, 1, 2, 3].map((k) => [p.xy[2 * p.quads[i + k]], p.xy[2 * p.quads[i + k] + 1]])), p.tag);
  }
  let n = 0;
  if (!tags.size) return n;
  for (let c = m.nt; c < cellCount(m); c++) {
    const t = tags.get(quadKey([...ringOf(m, c)].map((v) => corner(m, v))));
    if (t && !m.tag[c]) {
      m.tag[c] = t;
      n++;
    }
  }
  return n;
}

/**
 * Region tags (the generator's flood): each seed's cell floods its constrained component across edges no
 * constraint lies on; one visited set for all seeds, so the first seed to reach a component tags it, and cells
 * already tagged keep their tag. Returns `{outside: [ids], repeated: [ids]}`: seeds no cell holds, and seeds in a
 * component already flooded.
 */
export function floodRegions(m, barrierEdges, seeds) {
  const nc = cellCount(m),
    cellsOfEdge = new Map(),
    locked = new Set();
  for (let i = 0; i < barrierEdges.length; i += 2) locked.add(edgeKey(barrierEdges[i], barrierEdges[i + 1]));
  for (let c = 0; c < nc; c++) {
    const r = ringOf(m, c);
    for (let e = 0; e < r.length; e++) {
      const k = edgeKey(r[e], r[(e + 1) % r.length]);
      if (!cellsOfEdge.has(k)) cellsOfEdge.set(k, []);
      cellsOfEdge.get(k).push(c);
    }
  }
  const grid = cellGrid(m),
    seen = new Uint8Array(nc),
    outside = [],
    repeated = [];
  for (const s of seeds) {
    const start = cellAt(m, grid, [s.x, s.y]);
    if (start < 0) {
      outside.push(s.id ?? s.tag);
      continue;
    }
    if (seen[start]) {
      repeated.push(s.id ?? s.tag);
      continue;
    }
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop();
      if (!m.tag[c]) m.tag[c] = s.tag;
      const r = ringOf(m, c);
      for (let e = 0; e < r.length; e++) {
        const k = edgeKey(r[e], r[(e + 1) % r.length]);
        if (locked.has(k)) continue;
        for (const o of cellsOfEdge.get(k))
          if (!seen[o]) {
            seen[o] = 1;
            stack.push(o);
          }
      }
    }
  }
  return { outside, repeated };
}
/** A seed strictly inside each tagged region ring (EditGeometry::interiorPoint), flooded after the subcatchments'. */
export function regionSeeds(regions) {
  return regions
    .filter((r) => r.tag)
    .map((r) => {
      const [x, y] = interiorPoint(r.ring);
      return { x, y, tag: r.tag, id: r.tag };
    });
}

/** Hilbert index of (x, y) on a 2^order grid (meshreorder.cpp hilbertXY2D). */
function hilbert(order, x, y) {
  let d = 0;
  for (let s = 1 << (order - 1); s > 0; s >>>= 1) {
    const rx = x & s ? 1 : 0,
      ry = y & s ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      [x, y] = [y, x];
    }
  }
  return d;
}
/** A cell's area centroid (a triangle's corner mean; a quad's polygon centroid, as cellGeom). */
function centroid(m, c) {
  const r = ringOf(m, c);
  if (r.length === 3) return [(m.x[r[0]] + m.x[r[1]] + m.x[r[2]]) / 3, (m.y[r[0]] + m.y[r[1]] + m.y[r[2]]) / 3];
  let a = 0,
    cx = 0,
    cy = 0;
  for (let k = 0; k < r.length; k++) {
    const [x0, y0] = corner(m, r[k]),
      [x1, y1] = corner(m, r[(k + 1) % r.length]),
      w = x0 * y1 - x1 * y0;
    a += w;
    cx += (x0 + x1) * w;
    cy += (y0 + y1) * w;
  }
  if (!a) return [r.reduce((s, v) => s + m.x[v], 0) / r.length, r.reduce((s, v) => s + m.y[v], 0) / r.length];
  return [cx / (3 * a), cy / (3 * a)];
}
/**
 * Renumber cells along a Hilbert curve of their centroids, triangles before quads (the engine's order), and
 * vertices by first use (reorderMeshHilbert), in place: the explicit marcher reads neighbours that sit close in
 * memory. Cell tags and region ids move with cells; vertex arrays move with vertices. Returns the vertex map.
 */
export function reorderHilbert(m) {
  const nc = cellCount(m),
    nv = m.x.length;
  if (!nc || !nv) return new Int32Array(nv).map((_, i) => i);
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let v = 0; v < nv; v++) {
    x0 = Math.min(x0, m.x[v]);
    x1 = Math.max(x1, m.x[v]);
    y0 = Math.min(y0, m.y[v]);
    y1 = Math.max(y1, m.y[v]);
  }
  const Q = 65535,
    sx = x1 > x0 ? Q / (x1 - x0) : 0,
    sy = y1 > y0 ? Q / (y1 - y0) : 0,
    key = new Float64Array(nc);
  for (let c = 0; c < nc; c++) {
    const [cx, cy] = centroid(m, c);
    key[c] = hilbert(16, Math.trunc(Math.min(Q, Math.max(0, (cx - x0) * sx))), Math.trunc(Math.min(Q, Math.max(0, (cy - y0) * sy))));
  }
  const quad = (c) => (c >= m.nt ? 1 : 0),
    order = Array.from({ length: nc }, (_, i) => i).sort((a, b) => quad(a) - quad(b) || key[a] - key[b] || a - b);
  const vmap = new Int32Array(nv).fill(-1);
  let next = 0;
  for (const c of order) for (const v of ringOf(m, c)) if (vmap[v] < 0) vmap[v] = next++;
  for (let v = 0; v < nv; v++) if (vmap[v] < 0) vmap[v] = next++;
  const co = new Uint32Array(nc + 1),
    cv = new Uint32Array(m.cv.length);
  order.forEach((c, i) => {
    const r = ringOf(m, c);
    co[i + 1] = co[i] + r.length;
    for (let k = 0; k < r.length; k++) cv[co[i] + k] = vmap[r[k]];
  });
  m.tag = order.map((c) => m.tag[c]);
  m.region = Int32Array.from(order, (c) => m.region[c]);
  m.cv = cv;
  m.co = co;
  for (const name of ["x", "y", "z", "marker"]) {
    const from = m[name],
      to = new from.constructor(nv);
    for (let v = 0; v < nv; v++) to[vmap[v]] = from[v];
    m[name] = to;
  }
  const vtag = new Array(nv);
  for (let v = 0; v < nv; v++) vtag[vmap[v]] = m.vtag[v];
  m.vtag = vtag;
  return vmap;
}

/** The nearest rim within `radius` of a point (ties: the later rim), or NaN (the desktop's flattenZ). */
function flattener(rims, radius) {
  if (!(radius > 0) || !rims.length) return () => NaN;
  const grid = new Map();
  rims.forEach((r, i) => {
    const k = Math.floor(r.x / radius) + "," + Math.floor(r.y / radius);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  return (x, y) => {
    const cx = Math.floor(x / radius),
      cy = Math.floor(y / radius);
    let best = radius * radius,
      z = NaN;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const i of grid.get(cx + dx + "," + (cy + dy)) || []) {
          const d2 = (rims[i].x - x) ** 2 + (rims[i].y - y) ** 2;
          if (d2 <= best) {
            best = d2;
            z = rims[i].z;
          }
        }
    return z;
  };
}
const cacheKey = (x, y) => Math.round(x * 1e7) + "," + Math.round(y * 1e7);

/**
 * Vertex heights (mesh Z units). `authored`: vertex → height (source points with a height); `seeds`: feature
 * heights `[{x, y, z}]` (also exact wherever a vertex sits on one); `dem`: `{sample(x, y), zFactor}` or null;
 * `interpolation`: `{method: "idw" | "nn", power, laplace}`; `rims` and `flattenRadius`: the flatten rule (only
 * lowers). With a DEM, vertices it does not cover take the mean of their neighbors, front by front, then relax
 * (at most 512 sweeps, 1e-4). Returns `{filled, sweeps}` or `{error}`.
 */
export function vertexElevations(m, { authored = new Map(), seeds = [], dem = null, interpolation = {}, rims = [], flattenRadius = 0 }) {
  const nv = m.x.length,
    cache = new Map(seeds.map((s) => [cacheKey(s.x, s.y), s.z])),
    flattenZ = flattener(rims, flattenRadius),
    exact = new Uint8Array(nv);
  for (let v = 0; v < nv; v++) {
    const k = cacheKey(m.x[v], m.y[v]);
    if (authored.has(v)) {
      m.z[v] = authored.get(v);
      exact[v] = 1;
    } else if (cache.has(k)) {
      m.z[v] = cache.get(k);
      exact[v] = 1;
    }
  }
  if (dem) {
    for (let v = 0; v < nv; v++) {
      if (exact[v]) continue;
      let z = dem.sample(m.x[v], m.y[v]) * dem.zFactor;
      const fz = flattenZ(m.x[v], m.y[v]);
      if (Number.isFinite(fz) && (!Number.isFinite(z) || z > fz)) z = fz;
      m.z[v] = z;
    }
    return coverageFill(m);
  }
  if (!seeds.length) return { error: "No DTM and no junctions with rim elevations inside the meshing domain — cannot interpolate vertex elevations. Either add a DTM or include at least one junction in the domain." };
  const power = interpolation.power ?? 2,
    sites = seeds.map((s) => [s.x, s.y]);
  let nn = null;
  if (interpolation.method === "nn") {
    const built = naturalNeighbors(sites, !!interpolation.laplace);
    nn = built.error ? null : built;
  }
  for (let v = 0; v < nv; v++) {
    if (exact[v]) continue;
    const vx = m.x[v],
      vy = m.y[v];
    let z = NaN;
    const w = nn?.weightsAt([vx, vy]);
    if (w) z = w.reduce((s, [i, wi]) => s + wi * seeds[i].z, 0);
    if (!Number.isFinite(z)) {
      let ws = 0,
        zs = 0,
        hit = false;
      for (const s of seeds) {
        const d2 = (s.x - vx) ** 2 + (s.y - vy) ** 2;
        if (d2 < 1e-18) {
          z = s.z;
          hit = true;
          break;
        }
        const wi = 1 / Math.pow(d2, power * 0.5);
        ws += wi;
        zs += wi * s.z;
      }
      if (!hit) z = ws > 0 ? zs / ws : 0;
    }
    const fz = flattenZ(vx, vy);
    if (Number.isFinite(fz) && (!Number.isFinite(z) || z > fz)) z = fz;
    m.z[v] = z;
  }
  return { filled: 0, sweeps: 0 };
}

/** Fill heights the DEM did not give from the mesh's own edges (umbrella weights; a quad's ring edges), then relax them. */
function coverageFill(m) {
  const nv = m.x.length,
    adj = Array.from({ length: nv }, () => []);
  for (let c = 0; c < cellCount(m); c++) {
    const r = ringOf(m, c);
    for (let k = 0; k < r.length; k++) {
      const a = r[k],
        b = r[(k + 1) % r.length];
      adj[a].push(b);
      adj[b].push(a);
    }
  }
  let pending = [];
  for (let v = 0; v < nv; v++) if (!Number.isFinite(m.z[v])) pending.push(v);
  if (!pending.length) return { filled: 0, sweeps: 0 };
  const mean = (v) => {
    let s = 0,
      n = 0;
    for (const u of adj[v])
      if (Number.isFinite(m.z[u])) {
        s += m.z[u];
        n++;
      }
    return n ? s / n : NaN;
  };
  const filled = [];
  let sweeps = 0;
  while (pending.length) {
    const values = pending.map(mean),
      still = pending.filter((_, i) => !Number.isFinite(values[i]));
    if (still.length === pending.length) break;
    pending.forEach((v, i) => {
      if (Number.isFinite(values[i])) {
        m.z[v] = values[i];
        filled.push(v);
      }
    });
    pending = still;
    sweeps++;
  }
  for (let relax = 0; relax < 512 && filled.length; relax++) {
    const next = filled.map((v) => {
      const z = mean(v);
      return Number.isFinite(z) ? z : m.z[v];
    });
    let delta = 0;
    filled.forEach((v, i) => {
      delta = Math.max(delta, Math.abs(next[i] - m.z[v]));
      m.z[v] = next[i];
    });
    if (delta < 1e-4) break;
  }
  if (pending.length)
    return { error: pending.length + " mesh vertices lie outside the DEM footprint (or on NoData) with no elevation-bearing neighbor to interpolate from — an entire region of the mesh has no terrain coverage. Extend the DEM to cover the meshing domain, or shrink the domain to the DEM extent." };
  return { filled: filled.length, sweeps };
}

/**
 * The desktop's node mapper (meshnodemapper.cpp mapNodesToMesh) over `nodes` `[{id, x, y}]` in order: a node
 * already coupled is skipped; else the nearest vertex within the tolerance (a millionth of the vertex extent's
 * diagonal, at least 1e-9) that no other node holds or claimed in this run; else the lowest-numbered cell
 * holding it (a quad as its fan; several nodes may share a cell); else it is outside. Returns `{vertexMatches:
 * Map(vertex → id), cellMatches: [{cell, node}], skipped, outside, sharedCells}`.
 */
export function mapNodesToMesh(m, nodes) {
  const out = { vertexMatches: new Map(), cellMatches: [], skipped: [], outside: [], sharedCells: 0 };
  const nv = m.x.length;
  if (!nv || !cellCount(m)) {
    out.outside = nodes.map((n) => n.id);
    return out;
  }
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let v = 0; v < nv; v++) {
    x0 = Math.min(x0, m.x[v]);
    x1 = Math.max(x1, m.x[v]);
    y0 = Math.min(y0, m.y[v]);
    y1 = Math.max(y1, m.y[v]);
  }
  const tol = Math.max(1e-9, 1e-6 * Math.hypot(x1 - x0, y1 - y0)),
    vgrid = new Map();
  for (let v = 0; v < nv; v++) {
    const k = Math.floor(m.x[v] / tol) + "," + Math.floor(m.y[v] / tol);
    if (!vgrid.has(k)) vgrid.set(k, []);
    vgrid.get(k).push(v);
  }
  const holder = new Map(); // vertex → the node coupled there before this run
  for (const [v, c] of m.vertexCoupling) holder.set(v, c.node);
  const existing = new Set([...holder.values(), ...m.cellCoupling.map((c) => c.node)]),
    claimed = new Set(),
    perCell = new Map(),
    grid = cellGrid(m);
  for (const n of nodes) {
    if (existing.has(n.id)) {
      out.skipped.push(n.id);
      continue;
    }
    const cx = Math.floor(n.x / tol),
      cy = Math.floor(n.y / tol),
      candidates = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) candidates.push(...(vgrid.get(cx + dx + "," + (cy + dy)) || []));
    candidates.sort((a, b) => a - b);
    let best = -1,
      bestD = tol,
      onOwn = false;
    for (const v of candidates) {
      const d = Math.hypot(m.x[v] - n.x, m.y[v] - n.y);
      if (d > tol) continue;
      const held = holder.get(v);
      if (held) {
        if (held === n.id) {
          onOwn = true;
          break;
        }
        continue;
      }
      if (claimed.has(v)) continue;
      if (d <= bestD) {
        bestD = d;
        best = v;
      }
    }
    if (onOwn) {
      out.skipped.push(n.id);
      continue;
    }
    if (best >= 0) {
      out.vertexMatches.set(best, n.id);
      claimed.add(best);
      continue;
    }
    const cell = cellAt(m, grid, [n.x, n.y], tol);
    if (cell >= 0) {
      out.cellMatches.push({ cell, node: n.id });
      perCell.set(cell, (perCell.get(cell) || 0) + 1);
      continue;
    }
    out.outside.push(n.id);
  }
  for (const k of perCell.values()) if (k > 1) out.sharedCells++;
  return out;
}

/**
 * Couple the network (MGD.cpp 3068-3108): pinned vertices to their node (the vertex tag is the node name),
 * then, when `mapNodes`, the mapper over the four node kinds with coordinates (virtual junctions included;
 * only coupleable ones when `onlyCoupleable`). CD and AREA are authored only when `authorCdArea` (the 2D
 * options' COUPLING_LAW is not WEIR_ORIFICE). Returns the mapper's result (or null).
 */
export function coupleNetwork(m, { nodeMarker, nodes = [], mapNodes = true, onlyCoupleable = true, authorCdArea = true }) {
  for (let v = 0; v < m.x.length; v++) {
    const id = nodeMarker.get(m.marker[v]);
    if (!id) continue;
    m.vtag[v] = id;
    m.vertexCoupling.set(v, { node: id, cd: VERTEX_CD, area: VERTEX_AREA, set: authorCdArea });
  }
  if (!mapNodes) return null;
  const list = NODE_ORDER.flatMap((t) => nodes.filter((n) => n.type === t && Number.isFinite(n.x) && Number.isFinite(n.y) && (!onlyCoupleable || n.coupleable)));
  const r = mapNodesToMesh(m, list);
  for (const [v, id] of r.vertexMatches) m.vertexCoupling.set(v, { node: id, cd: VERTEX_CD, area: VERTEX_AREA, set: authorCdArea });
  for (const c of r.cellMatches) m.cellCoupling.push({ cell: c.cell, node: c.node, cd: CELL_CD, area: CELL_AREA, set: authorCdArea });
  return r;
}

/**
 * Manning's n and the initial condition on every cell (MGD.cpp 3110-3138): `initial` `{mode: "depth" | "hgl",
 * value}`; a region row `{tag, n?, value?}` overrides them on its cells (a blank column keeps the `*` value).
 */
export function stampCells(m, { mannings = 0.035, initial = { mode: "depth", value: 0 }, regions = [] }) {
  const nc = cellCount(m),
    hgl = initial.mode === "hgl",
    byTag = new Map(regions.map((r) => [r.tag, r]));
  m.n = new Float64Array(nc);
  m.depth = new Float64Array(nc);
  m.hgl = hgl ? new Float64Array(nc) : null;
  for (let c = 0; c < nc; c++) {
    const r = m.tag[c] ? byTag.get(m.tag[c]) : null,
      n = Number.isFinite(r?.n) ? r.n : mannings,
      value = Number.isFinite(r?.value) ? r.value : initial.value;
    m.n[c] = n;
    m.depth[c] = hgl ? 0 : value;
    if (hgl) m.hgl[c] = value;
  }
}

const g = (v) => gText(v, 17); // max_digits10, as InpMeshWriter
/**
 * The [2D_*] sections of a generated mesh, as InpMeshWriter::buildSectionText writes them: vertices (TAG = a
 * pinned node's name), triangles then quads (the INIT_DEPTH column on every row of both once any cell has a
 * depth or a tag; [2D_QUADS] only when there are quads), the vertex map (by tag when the vertex has one), the cell
 * map (CD, or `*` before an authored AREA), infiltration options and region defaults when given, and
 * [2D_INITIAL_HGL] in HGL mode (`*` when uniform). `header`: `{units, crs}` comment lines first. `infiltration`:
 * `{options: [rows], defaults: [rows]}` as text.
 */
export function meshSectionsText(m, { header = {}, infiltration = {} } = {}) {
  const lines = [];
  if (header.units) lines.push(";; UNITS: " + header.units);
  if (header.crs) lines.push(";; SOURCE_CRS: " + header.crs);
  if (lines.length) lines.push("");
  lines.push("[2D_VERTICES]", ";; X            Y            Z            TAG");
  for (let v = 0; v < m.x.length; v++) lines.push(g(m.x[v]) + "  " + g(m.y[v]) + "  " + g(m.z[v]) + (m.vtag[v] ? "  " + m.vtag[v] : ""));
  lines.push("");
  const nc = cellCount(m),
    depthColumn = m.tag.some(Boolean) || [...m.depth].some((d) => d !== 0 && !Number.isNaN(d));
  const cellRows = (from, to, quads) => {
    lines.push(quads ? "[2D_QUADS]" : "[2D_TRIANGLES]", (quads ? ";; V1   V2   V3   V4   " : ";; V1   V2   V3   ") + (depthColumn ? "MANNINGS_N   INIT_DEPTH   TAG" : "MANNINGS_N   TAG"));
    for (let c = from; c < to; c++) {
      let row = [...ringOf(m, c)].join("  ") + "  " + g(m.n[c]);
      if (depthColumn) row += "  " + g(Number.isNaN(m.depth[c]) ? 0 : m.depth[c]);
      if (m.tag[c]) row += "  " + m.tag[c];
      lines.push(row);
    }
    lines.push("");
  };
  cellRows(0, m.nt, false);
  if (nc > m.nt) cellRows(m.nt, nc, true);
  if (m.vertexCoupling.size) {
    lines.push("[2D_VERTEX_NODE_MAP]", ";; VERTEX_INDEX_OR_TAG    SWMM_NODE_NAME    CD    AREA");
    for (const [v, c] of [...m.vertexCoupling].sort((a, b) => a[0] - b[0])) lines.push((m.vtag[v] || v) + "        " + c.node + (c.set ? "  " + g(c.cd) + "  " + g(c.area) : ""));
    lines.push("");
  }
  if (m.cellCoupling.length) {
    lines.push("[2D_TRIANGLE_NODE_MAP]", ";; TRIANGLE_INDEX_OR_TAG  SWMM_NODE_NAME    CD    AREA");
    for (const c of m.cellCoupling) lines.push(c.cell + "      " + c.node + (c.set ? "  " + g(c.cd) + "  " + g(c.area) : ""));
    lines.push("");
  }
  if (infiltration.options?.length) lines.push("[2D_INFILTRATION_OPTIONS]", ...infiltration.options, "");
  if (infiltration.defaults?.length) lines.push("[2D_INFILTRATION_DEFAULTS]", ";;TAG           METHOD               P1           P2           P3           P4           P5           DEST", ...infiltration.defaults, "");
  if (m.hgl) {
    lines.push("[2D_INITIAL_HGL]", ";; CELL   HGL");
    const first = m.hgl[0];
    if (m.hgl.every((h) => h === first)) lines.push("*  " + g(first));
    else for (let c = 0; c < nc; c++) lines.push(c + "  " + g(m.hgl[c]));
    lines.push("");
  }
  return lines.join("\n") + "\n";
}
