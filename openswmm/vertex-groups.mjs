/**
 * A mesh vertex's card (interaction phase E3d-8), as the desktop's "2D Vertex N" properties: the vertex
 * (read only) and its 1D coupling ([2D_VERTEX_NODE_MAP]: the node that exchanges water with the mesh
 * at it, a discharge coefficient and an area); and Auto-couple (the desktop's mesh editing action): each
 * node takes the vertex it sits on, within a millionth of the mesh's extent, among the selected vertices
 * or all; a vertex already coupled is left as it is. Vertices are numbered from 0, as the deck's rows.
 * The engine takes an unknown node (and drops it when the deck is opened again) and any Cd, so both are
 * checked here first.
 */
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const blank = (v) => v === "" || v === null || v === undefined;
/** The desktop's defaults and ranges (meshattributetablemodel.cpp). */
export const vertexCoupling = { cd: 0.65, area: 1, cdRange: [0.001, 1], areaRange: [0.0001, 1e6] };

function vertexOf(session, key) {
  const v = Number(String(key ?? "").trim()),
    n = session.cells?.vx?.length || 0;
  if (!n) throw new Error("This model has no 2D surface.");
  if (!Number.isInteger(v) || v < 0 || v >= n) throw new Error("No mesh vertex " + key + ": a vertex is a number from 0 to " + (n - 1) + ", or pick one on the map.");
  return v;
}
/** A vertex's coupling: the node (or ""), Cd and area. */
function couplingOf(session, v) {
  const sf = session.solver.surface2d,
    i = sf.getVertexCoupledNode(v);
  return i < 0 ? { node: "", cd: "", area: "" } : { node: session.solver.nodes.getId(i), cd: sf.getVertexCouplingCd(v), area: sf.getVertexCouplingArea(v) };
}

/** The groups of vertex `key`. */
export function vertexGroups(session, key) {
  const v = vertexOf(session, key),
    c = session.cells,
    unit = session.unitSystem === "SI" ? "m" : "ft",
    k = couplingOf(session, v);
  const coupled = { name: "node", in: session.solver.nodes.ids };
  return [
    {
      key: "vertex",
      title: "Vertex",
      fields: [
        { name: "index", label: "Vertex", type: "text", value: String(v), readonly: true },
        { name: "x", label: "x", type: "text", value: String(c.vx[v]), readonly: true },
        { name: "y", label: "y", type: "text", value: String(c.vy[v]), readonly: true },
      ],
      note: "Numbered from 0, as the deck's [2D_VERTICES].",
    },
    {
      key: "coupling",
      title: "Coupling",
      fields: [
        { name: "node", label: "Coupled node", type: "choice", value: k.node, choices: [["", "None"], ...session.solver.nodes.ids.map((id) => [id, id])] },
        { name: "cd", label: "Coupling Cd", type: "number", value: k.cd, when: coupled },
        { name: "area", label: "Coupling area", unit: unit + "²", type: "number", value: k.area, when: coupled },
      ],
      note:
        "The 1D node that exchanges water with the mesh at this vertex ([2D_VERTEX_NODE_MAP]); the exchange enters the lowest-numbered cell holding the vertex, and the node's coupling structure is on its card. Cd from " +
        vertexCoupling.cdRange.join(" to ") +
        " (blank: " +
        vertexCoupling.cd +
        "), area above 0 (blank: " +
        vertexCoupling.area +
        "). A deck's row for a vertex tag is written back as a row per vertex.",
    },
  ];
}

/** Write one of the vertex's groups (checked first); returns it as the engine now holds it. */
export function applyVertexGroup(session, key, group, values) {
  const v = vertexOf(session, key),
    sf = session.solver.surface2d;
  if (group !== "coupling") throw new Error(group === "vertex" ? "A vertex's place is read only." : "No group " + group + " for a mesh vertex.");
  const need = (cond, message) => {
    if (!cond) throw new Error(message);
  };
  if (blank(values.node)) sf.setVertexCoupledNode(v, "");
  else {
    const node = session.solver.nodes.ids.find((id) => same(id, values.node));
    need(node !== undefined, "No node " + values.node + " in this model.");
    const cd = blank(values.cd) ? vertexCoupling.cd : Number(values.cd),
      area = blank(values.area) ? vertexCoupling.area : Number(values.area);
    need(Number.isFinite(cd) && cd >= vertexCoupling.cdRange[0] && cd <= vertexCoupling.cdRange[1], "The coupling Cd is from " + vertexCoupling.cdRange.join(" to ") + ".");
    need(Number.isFinite(area) && area >= vertexCoupling.areaRange[0] && area <= vertexCoupling.areaRange[1], "The coupling area is from " + vertexCoupling.areaRange.join(" to ") + ".");
    sf.setVertexCoupledNode(v, node);
    sf.setVertexCouplingCd(v, cd);
    sf.setVertexCouplingArea(v, area);
  }
  return vertexGroups(session, key).find((g) => g.key === "coupling");
}

/**
 * Auto-couple (the desktop's meshautocouple.cpp): each node with coordinates takes the vertex nearest to
 * it within the tolerance (a millionth of the mesh's extent, at least 1e-9) among `vertices` (all when
 * empty); a vertex already coupled stays as it is; a vertex two nodes sit on goes to the first. Returns
 * what was coupled, the counts the desktop reports, and what puts the vertices back (undo).
 */
export function autoCouple(session, vertices = []) {
  const c = session.cells,
    n = c?.vx?.length || 0;
  if (!n) throw new Error("This model has no 2D surface.");
  const s = session.solver,
    sf = s.surface2d;
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (let v = 0; v < n; v++) {
    x0 = Math.min(x0, c.vx[v]);
    x1 = Math.max(x1, c.vx[v]);
    y0 = Math.min(y0, c.vy[v]);
    y1 = Math.max(y1, c.vy[v]);
  }
  const tol = Math.max(1e-9, 1e-6 * Math.hypot(x1 - x0, y1 - y0));
  const candidates = vertices.length ? [...new Set(vertices.map((k) => vertexOf(session, k)))] : Array.from({ length: n }, (_, v) => v);
  const matched = new Map(),
    out = { coupled: [], alreadyCoupled: 0, unmatched: 0, before: [] };
  for (const id of s.nodes.ids) {
    let xy;
    try {
      xy = s.spatial.nodeCoord(id);
    } catch {
      xy = null;
    }
    if (!xy || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) continue;
    let best = -1,
      bestD = Infinity;
    for (const v of candidates) {
      const d = Math.hypot(c.vx[v] - xy[0], c.vy[v] - xy[1]);
      if (d <= tol && d < bestD) [best, bestD] = [v, d];
    }
    if (best < 0) out.unmatched++;
    else if (sf.getVertexCoupledNode(best) >= 0) out.alreadyCoupled++;
    else if (matched.has(best)) out.unmatched++;
    else matched.set(best, id);
  }
  for (const [v, id] of matched) {
    out.before.push({ vertex: v, ...couplingOf(session, v) });
    sf.setVertexCoupledNode(v, id);
    sf.setVertexCouplingCd(v, vertexCoupling.cd);
    sf.setVertexCouplingArea(v, vertexCoupling.area);
    out.coupled.push([v, id]);
  }
  return out;
}
/** Put vertices' couplings back (the `before` of autoCouple). */
export function restoreVertexCouplings(session, before) {
  for (const b of before) applyVertexGroup(session, b.vertex, "coupling", b);
}
