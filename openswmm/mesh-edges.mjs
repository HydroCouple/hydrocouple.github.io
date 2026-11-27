/**
 * Mesh edges from the deck's mesh text (interaction phase E3d-6): the engine reads edge geometry only
 * while a run is active, so the workbench derives edges from the cells' vertex lists. Local edge k of
 * a cell joins its vertices k+1 and k+2 (mod the vertex count), the edge opposite vertex k of a
 * triangle, as the engine numbers them; an edge one cell uses is on the exterior. Pure functions: the
 * editing session (a worker) and the map view both use them.
 */

/** The two vertices of local edge `k` of a cell (its vertex list). */
export function edgeEnds(cell, k) {
  const n = cell.length;
  return [cell[(k + 1) % n], cell[(k + 2) % n]];
}

/** Every local edge of every cell: `{cell, edge, a, b, exterior}` (a, b vertex indices). */
export function meshEdges(cells) {
  const uses = new Map(),
    out = [];
  cells.forEach((verts, cell) => {
    for (let edge = 0; edge < verts.length; edge++) {
      const [a, b] = edgeEnds(verts, edge),
        key = a < b ? a + "-" + b : b + "-" + a;
      uses.set(key, (uses.get(key) || 0) + 1);
      out.push({ cell, edge, a, b, key });
    }
  });
  for (const e of out) e.exterior = uses.get(e.key) === 1;
  return out;
}

/** An edge's key as the workbench names it: "cell:edge" (both 0-based, as the deck's rows). */
export const edgeKey = (e) => e.cell + ":" + e.edge;

/**
 * The exterior edges from `from` to `to` along the boundary (fewest edges; both ends included), or
 * null when no boundary path joins them — the desktop's Ctrl-click path selection.
 */
export function boundaryPath(edges, from, to) {
  const ext = edges.filter((e) => e.exterior),
    at = new Map(); // vertex → exterior edges through it
  for (const e of ext) for (const v of [e.a, e.b]) (at.get(v) || at.set(v, []).get(v)).push(e);
  const start = ext.find((e) => e.cell === from.cell && e.edge === from.edge),
    goal = ext.find((e) => e.cell === to.cell && e.edge === to.edge);
  if (!start || !goal) return null;
  if (start === goal) return [start];
  const prev = new Map([[start, null]]),
    queue = [start];
  while (queue.length) {
    const e = queue.shift();
    if (e === goal) break;
    for (const v of [e.a, e.b])
      for (const n of at.get(v))
        if (!prev.has(n)) {
          prev.set(n, e);
          queue.push(n);
        }
  }
  if (!prev.has(goal)) return null;
  const path = [];
  for (let e = goal; e; e = prev.get(e)) path.unshift(e);
  return path;
}

/**
 * The deck's [2D_BOUNDARY_CONDITIONS] rows (`TRI EDGE TYPE PARAM_1 [PARAM_2 GROUP]`) as the workbench
 * names their types: WALL (WALL_DRAG too), NORMAL_FLOW, STAGE, STAGE_TS (TS_STAGE), FLOW, FLOW_TS
 * (TS_FLOW) and RATING_CURVE, as the desktop's seven boundary types. `rows` are tokenized lines.
 */
export function boundaryRows(rows) {
  const types = { WALL: "WALL", WALL_DRAG: "WALL", NORMAL_FLOW: "NORMAL_FLOW", SPECIFIED_STAGE: "STAGE", TS_STAGE: "STAGE_TS", SPECIFIED_FLOW: "FLOW", TS_FLOW: "FLOW_TS", RATING_CURVE: "RATING_CURVE" };
  return (rows || [])
    .map((r) => ({ cell: Number(r[0]), edge: Number(r[1]), type: types[String(r[2]).toUpperCase()] }))
    .filter((r) => Number.isInteger(r.cell) && Number.isInteger(r.edge) && r.type);
}

/**
 * How the map draws boundary edges by type (the layer tree's key too): a series-driven stage or flow
 * dashed in its constant's color; walls thin.
 */
export const boundaryStyles = {
  NORMAL_FLOW: { label: "Normal depth", color: "#10b981", width: 3.5 },
  STAGE: { label: "Stage", color: "#3b82f6", width: 3.5 },
  STAGE_TS: { label: "Stage time series", color: "#3b82f6", width: 3.5, dash: [6, 4] },
  FLOW: { label: "Flow", color: "#f97316", width: 3.5 },
  FLOW_TS: { label: "Flow time series", color: "#f97316", width: 3.5, dash: [6, 4] },
  RATING_CURVE: { label: "Rating curve", color: "#a855f7", width: 3.5 },
  WALL: { label: "Wall", color: "#64748b", width: 1.5 },
};
