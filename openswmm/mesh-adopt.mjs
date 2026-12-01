/**
 * Generate Mesh for the open model (interaction phase M2b), the model side: the network as the desktop's
 * dialog collects it (nodes in its candidate kinds with rims and coupling types, link polylines, subcatchment
 * rings, the model extent) and the deck rewrite that adopts a generated mesh (MeshKit InpMeshWriter
 * replaceMeshSections): refuse rows a new topology would silently break, strip the sections the mesh owns,
 * write the new ones inline or to a mesh file. The session's adoptMesh (model.mjs) reopens the engine on it.
 */
import { NodeType, NodeCoupling2DType } from "./vendor/engine/index.js";

/** The [2D_*] sections a generated mesh replaces (stripExistingMeshSections, with [2D_MESH_FILE]). */
export const meshOwnedSections = ["[2D_VERTICES]", "[2D_TRIANGLES]", "[2D_QUADS]", "[2D_VERTEX_NODE_MAP]", "[2D_TRIANGLE_NODE_MAP]", "[2D_BOUNDARY_CONDITIONS]", "[2D_EDGE_CONVEYANCE]", "[2D_INFILTRATION_OPTIONS]", "[2D_INFILTRATION_DEFAULTS]", "[2D_INFILTRATION]", "[2D_INITIAL_HGL]", "[2D_INITIAL_VELOCITY]", "[2D_MESH_FILE]"];

const points = (p) => Array.from({ length: p.shape[0] }, (_, i) => [p.data[2 * i], p.data[2 * i + 1]]);
/** Concatenated rings (each closed by repeating its first vertex; the last may be open) as open rings. */
export function splitRings(pts) {
  const rings = [];
  let ring = [];
  for (const p of pts) {
    if (ring.length >= 3 && p[0] === ring[0][0] && p[1] === ring[0][1]) {
      rings.push(ring);
      ring = [];
    } else ring.push(p);
  }
  if (ring.length >= 3) rings.push(ring);
  return rings;
}

/**
 * The network Generate Mesh reads (MGD.cpp collectInputs): `{nodes: [{id, type, x, y, rim, virtual, inlet,
 * coupleable}], links: [{id, coords}], subcatchments: [{id, rings}], extent, couplingLaw, unitSystem}`. Rims are
 * invert + maximum depth (project length units); coupleable: the node's 2D coupling type (authored, else its
 * class default) is not NONE. The extent covers nodes, link vertices, subcatchment outlines and gages.
 */
export function meshNetwork(session) {
  const s = session.solver,
    sp = s.spatial,
    g = s.surface2d;
  const box = [Infinity, Infinity, -Infinity, -Infinity],
    grow = ([x, y]) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    };
  const coord = (has, get) => {
    try {
      return has() ? get() : null;
    } catch {
      return null;
    }
  };
  const nodes = s.nodes.ids.map((id) => {
    const n = s.nodes.get(id),
      xy = coord(() => sp.nodeHasCoord(id), () => sp.nodeCoord(id));
    if (xy) grow(xy);
    const [type, authored] = g.getNodeCouplingType(n.index),
      effective = authored ? type : g.getNodeCouplingDefaultType(n.index);
    const rim = n.invertElev + n.maxDepth;
    return { id, type: NodeType[n.type], x: xy ? xy[0] : NaN, y: xy ? xy[1] : NaN, rim: Number.isFinite(rim) ? rim : null, virtual: !!n.isVirtual, inlet: !!n.isInlet, coupleable: NodeCoupling2DType[effective] !== "NONE" };
  });
  const links = s.links.ids.map((id) => {
    let coords = [];
    try {
      coords = points(sp.linkVertices(id));
    } catch {}
    coords.forEach(grow);
    return { id, coords };
  });
  const subcatchments = s.subcatchments.ids.map((id) => {
    let rings = [];
    try {
      rings = splitRings(points(sp.subcatchmentPolygon(id)));
    } catch {}
    rings.flat().forEach(grow);
    return { id, rings };
  });
  for (const id of s.gages.ids) {
    const xy = coord(() => true, () => sp.gageCoord(id));
    if (xy) grow(xy);
  }
  return { nodes, links, subcatchments, extent: box[0] <= box[2] ? box : null, couplingLaw: String(s.options.ext.get("COUPLING_LAW") ?? ""), unitSystem: session.unitSystem };
}

const tokenize = (line) => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
/**
 * Why a new topology cannot replace the deck's (topologyReplacementError): rows that index cells, edges or
 * tags, or seed groundwater quality from a file, would lose their meaning. Empty when it can.
 */
export function topologyReplacementError(text, name = "the model") {
  const scoped = new Set(["[2D_INITIAL_QUALITY]", "[2D_COVERAGES]", "[2D_LOADINGS]", "[2D_CURB_LENGTH]", "[2D_AQUIFER]", "[GW_TRANSPORT_PARAMS]", "[GW_SORPTION]", "[GW_INITIAL_QUALITY]"]),
    indexed = new Set(["[2D_INITIAL_VELOCITY]", "[2D_BOUNDARY_QUALITY]", "[GW_BOUNDARY_QUALITY]", "[2D_SNOW_CELLS]"]);
  let section = "";
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].split(";")[0].trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.toUpperCase();
      continue;
    }
    const isScoped = scoped.has(section),
      isIndexed = indexed.has(section),
      node = section === "[2D_AQUIFER_NODE]",
      source = section === "[GW_SOURCES]",
      snow = section === "[2D_SNOW_DEFAULTS]";
    if (!isScoped && !isIndexed && !node && !source && !snow) continue;
    const t = tokenize(line),
      first = (t[0] ?? "").toUpperCase(),
      second = (t[1] ?? "").toUpperCase(),
      snowTag = first === "TAG" ? t[1] : t[0];
    if (
      isIndexed ||
      (section === "[GW_INITIAL_QUALITY]" && first === "FILE") ||
      (snow && snowTag !== "*") ||
      (isScoped && (first === "CELL" || first === "TAG")) ||
      (node && second !== "AUTO") ||
      (source && (second === "CELL" || second === "TAG"))
    )
      return "Cannot replace the mesh of " + name + ": " + section + " at line " + (i + 1) + " requires cell, edge, tag or external-quality remapping. Remove or remap these assignments before adopting the generated mesh; the model has not been changed.";
  }
  return "";
}

/**
 * The deck without `sections` (a header line through the line before the next header) and without
 * `;; UNITS:` / `;; SOURCE_CRS:` declarations (an old one must not rescale the new mesh). Returns `{text, dropped}`:
 * the stripped sections that held rows, with their row counts.
 */
export function stripSections(text, sections = meshOwnedSections) {
  const strip = new Set(sections),
    out = [],
    dropped = new Map();
  let skipping = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      skipping = strip.has(line.toUpperCase()) ? line.toUpperCase() : null;
      if (skipping) continue;
    }
    if (skipping) {
      const data = line.split(";")[0].trim();
      if (data) dropped.set(skipping, (dropped.get(skipping) || 0) + 1);
      continue;
    }
    if (/^;;\s*(UNITS|SOURCE_CRS)\s*:/i.test(line)) continue;
    out.push(raw);
  }
  return { text: out.join("\n"), dropped: [...dropped].map(([section, rows]) => ({ section, rows })) };
}

/** The rows of one section (data lines, comments dropped), in order. */
export function sectionRows(text, name) {
  const rows = [];
  let inside = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inside = line.toUpperCase() === name;
      continue;
    }
    const data = raw.split(";")[0].trim();
    if (inside && data) rows.push(data);
  }
  return rows;
}

/**
 * The deck that adopts `sections` (meshSectionsText): inline, the stripped deck with the sections appended; with
 * `meshFile` (a path relative to the deck), the stripped deck with `[2D_MESH_FILE] FILE <path>` and the sections
 * as the mesh file's text. The deck's [2D_INFILTRATION_OPTIONS] (the infiltration step, not tied to cells)
 * rides along when the sections bring none (the desktop drops it). Returns `{deck, meshText, dropped}`.
 */
export function adoptedDeck(deckText, sections, meshFile = null) {
  const options = /^\[2D_INFILTRATION_OPTIONS\]/im.test(sections) ? [] : sectionRows(deckText, "[2D_INFILTRATION_OPTIONS]");
  let { text, dropped } = stripSections(deckText);
  if (options.length) {
    sections += "[2D_INFILTRATION_OPTIONS]\n" + options.join("\n") + "\n\n";
    dropped = dropped.filter((d) => d.section !== "[2D_INFILTRATION_OPTIONS]");
  }
  const base = text.replace(/\s*$/, "\n");
  if (!meshFile) return { deck: base + "\n" + sections, meshText: null, dropped };
  const token = /[\s;,]/.test(meshFile) ? '"' + meshFile + '"' : meshFile;
  return { deck: base + "\n[2D_MESH_FILE]\nFILE " + token + "\n", meshText: sections, dropped };
}
