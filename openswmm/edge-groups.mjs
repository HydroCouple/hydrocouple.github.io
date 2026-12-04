/**
 * Groups of one mesh edge's card (interaction phase E3d-6), as the desktop's edge properties: the
 * edge (cell, local edge, exterior, length; read only), its boundary condition (the desktop's seven
 * types, an exterior edge's), its conveyance (any edge), the inflow quality through it and a
 * groundwater boundary on it (E3d-8: with its species rows, [GW_BOUNDARY_QUALITY]). An edge is named
 * "cell:edge", both 0-based as the deck's rows.
 *
 * The engine keeps boundary and conveyance rows apart until `prepareForEdit` drains them into its
 * arrays (its getters refuse and its setters are lost before), so the first edge read or edit drains
 * them; its boundary-group and conveyance getters do not work before a run, so those come from the
 * deck as written and are kept current here. The engine refuses with bare codes and takes unknown
 * series, curves and species: everything is checked here first.
 */
import { SurfaceBoundaryType as BT, TableType, catalog } from "./vendor/engine/index.js";
import { meshEdges, edgeKey } from "./mesh-edges.mjs";
import { species as surfaceSpecies } from "./surface-sections.mjs";

const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const blank = (v) => v === "" || v === null || v === undefined;
/** The desktop's seven boundary types (MeshKit meshbctype.h) and the engine's type each is. */
const bcTypes = [
  ["WALL", "Wall", BT.WALL],
  ["NORMAL_FLOW", "Normal depth", BT.NORMAL_FLOW],
  ["STAGE", "Stage", BT.SPECIFIED_STAGE],
  ["STAGE_TS", "Stage time series", BT.SPECIFIED_STAGE],
  ["FLOW", "Flow", BT.SPECIFIED_FLOW],
  ["FLOW_TS", "Flow time series", BT.SPECIFIED_FLOW],
  ["RATING_CURVE", "Rating curve", BT.RATING_CURVE],
];
export const edgeGroupKeys = ["edge", "boundary", "conveyance", "quality", "groundwater"];

/** The mesh's edges (cached with the deck parse) and one by its "cell:edge" name. */
function edgesOf(session) {
  const c = session.cells;
  if (!c.edges) {
    c.edges = meshEdges(c.verts);
    c.edgeAt = new Map(c.edges.map((e) => [edgeKey(e), e]));
  }
  return c.edges;
}
export function edgeOf(session, key) {
  edgesOf(session);
  const m = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(String(key ?? "")),
    e = m && session.cells.edgeAt.get(Number(m[1]) + ":" + Number(m[2]));
  if (!e) throw new Error("No mesh edge " + key + ": name one as cell:edge (both from 0), or pick it on the map.");
  return e;
}
/** Drain the deck's boundary and conveyance rows into the engine's arrays, once per opened model. */
function drain(session) {
  if (session.drained) return;
  session.solver.surface2d.prepareForEdit();
  session.drained = true;
}
/** A table's index by its name, and a time series' points ([[t, v], …]). */
const tableIndex = (session, id) => {
  const t = session.solver.tables;
  for (let i = 0; i < t.length; i++) if (same(t.getId(i), id)) return i;
  return -1;
};
const tablePoints = (session, id) => {
  const i = tableIndex(session, id);
  return i < 0 ? [] : session.solver.tables.get(i).points || [];
};
const tables = (session, type) => {
  const t = session.solver.tables;
  return Array.from({ length: t.length }, (_, i) => i)
    .filter((i) => t.getType(i) === type)
    .map((i) => t.getId(i));
};

/** The edge's boundary condition as the desktop's type and its values. */
function boundaryOf(session, e) {
  const sf = session.solver.surface2d,
    at = [e.cell, e.edge];
  const engine = sf.getEdgeBcType(...at),
    ts = sf.getEdgeBcTseriesName(...at),
    fts = sf.getEdgeBcFlowTseriesName(...at);
  const type = engine === BT.SPECIFIED_STAGE ? (ts ? "STAGE_TS" : "STAGE") : engine === BT.SPECIFIED_FLOW ? (fts ? "FLOW_TS" : "FLOW") : BT[engine];
  return {
    type,
    slope: type === "NORMAL_FLOW" ? sf.getEdgeBcSlope(...at) : "",
    stage: type === "STAGE" ? sf.getEdgeBcHead(...at) : "",
    series: type === "STAGE_TS" ? ts : type === "FLOW_TS" ? fts : "",
    flow: type === "FLOW" ? sf.getEdgeBcFlow(...at) : "",
    curve: type === "RATING_CURVE" ? sf.getEdgeBcRatingCurveName(...at) : "",
    drag: type === "WALL" ? sf.getEdgeWallDrag(...at) : "",
    group: session.cells.bcGroups.get(edgeKey(e)) ?? "",
  };
}
const gwOf = (session, e) => session.solver.surface2d.groundwater.authoredBoundaries.map((b, i) => ({ ...b, i })).find((b) => b.cell === e.cell && b.edge === e.edge);
/**
 * The species the aquifer carries (E3d-8), by the groundwater transport options: pollutants
 * (TRANSPORT_POLLUTANTS), reaction species (TRANSPORT_MSX), water age and temperature when the model
 * tracks them (TRANSPORT_AGE, TRANSPORT_TEMPERATURE); each with the flux a boundary may give it (a mass
 * flux for a pollutant, a heat flux for temperature, none for water age or a reaction species).
 */
function gwSpecies(session) {
  const o = session.solver.surface2d.groundwater.transport.options,
    on = (k) => !/^NO$/i.test(String(o.get(k) ?? "YES"));
  const pollutants = new Set(session.pollutantIds().map((p) => p.toUpperCase()));
  return surfaceSpecies(session)
    .filter(([sp]) => (sp === "__WATER_AGE__" ? on("TRANSPORT_AGE") : sp === "__TEMPERATURE__" ? on("TRANSPORT_TEMPERATURE") : pollutants.has(sp.toUpperCase()) ? on("TRANSPORT_POLLUTANTS") : on("TRANSPORT_MSX")))
    .map(([sp, label]) => ({ sp, label, flux: sp === "__TEMPERATURE__" ? "HEATFLUX" : pollutants.has(sp.toUpperCase()) ? "MASSFLUX" : null }));
}
/** The edge's [GW_BOUNDARY_QUALITY] rows, with their index. */
const gwQualityOf = (session, e) => session.solver.surface2d.groundwater.transport.boundaries.map((r, i) => ({ ...r, i })).filter((r) => r.cell === e.cell && r.edge === e.edge);
const gwShown = (session, e) => e.exterior && (session.solver.surface2d.groundwater.rows.length > 0 || !!gwOf(session, e));

/** The groups of edge `key`. */
export function edgeGroups(session, key) {
  const e = edgeOf(session, key),
    c = session.cells,
    u = (kind) => catalog.unitLabel(kind, session.unitSystem, session.flowUnits);
  drain(session);
  const length = Math.hypot(c.vx[e.b] - c.vx[e.a], c.vy[e.b] - c.vy[e.a]);
  const groups = [
    {
      key: "edge",
      title: "Edge",
      fields: [
        { name: "cell", label: "Cell", type: "text", value: String(e.cell), readonly: true },
        { name: "edge", label: "Local edge", type: "text", value: String(e.edge), readonly: true },
        { name: "exterior", label: "On the boundary", type: "text", value: e.exterior ? "Yes" : "No", readonly: true },
        { name: "length", label: "Length", unit: u("length"), type: "text", value: String(+length.toPrecision(6)), readonly: true },
      ],
      note: "Local edge k joins the cell's vertices k+1 and k+2 (the edge opposite vertex k of a triangle).",
    },
  ];
  if (e.exterior) {
    const b = boundaryOf(session, e),
      when = (...types) => ({ name: "type", in: types });
    groups.push({
      key: "boundary",
      title: "Boundary condition",
      fields: [
        { name: "type", label: "Type", type: "choice", value: b.type, choices: bcTypes.map(([v, l]) => [v, l]) },
        { name: "slope", label: "Friction slope", type: "number", value: b.slope, when: when("NORMAL_FLOW") },
        { name: "stage", label: "Stage", unit: u("length"), type: "number", value: b.stage, when: when("STAGE") },
        { name: "flow", label: "Flow per length", unit: u("flow") + "/" + u("length"), type: "number", value: b.flow, when: when("FLOW") },
        { name: "series", label: "Time series", type: "choice", value: b.series, choices: [["", "— choose —"], ...session.timeseriesIds().map((t) => [t, t])], when: when("STAGE_TS", "FLOW_TS") },
        { name: "curve", label: "Rating curve", type: "choice", value: b.curve, choices: [["", "— choose —"], ...tables(session, TableType.CURVE_RATING).map((t) => [t, t])], when: when("RATING_CURVE") },
        { name: "drag", label: "Wall drag Cw", type: "number", value: b.drag, when: when("WALL") },
        { name: "group", label: "Group", type: "text", value: b.group },
      ],
      note: "A flow is per unit length of the edge, positive into the mesh; a series stage or flow is in the same units. A wall drag of 0 (or blank) is free slip; the group names edges reported together.",
    });
  }
  groups.push({
    key: "conveyance",
    title: "Conveyance",
    fields: [{ name: "psi", label: "Conveyance ψ", type: "number", value: c.conveyance.get(e.key) ?? "" }],
    note: "The share of the edge open to flow, 0 to 1 (blank: 1, fully open); an interior edge's applies to both of its cells.",
  });
  const species = surfaceSpecies(session);
  if (e.exterior && species.length) {
    const rows = session.solver.surface2d.boundaryQuality.filter((r) => r.cell === e.cell && r.edge === e.edge);
    groups.push({
      key: "quality",
      title: "Inflow quality",
      fields: species.map(([sp, label]) => ({ name: "q:" + sp, label, type: "number", value: rows.find((r) => same(r.species, sp))?.conc ?? "" })),
      note: "The concentration of water entering through this edge ([2D_BOUNDARY_QUALITY]); blank arrives clean.",
    });
  }
  if (gwShown(session, e)) {
    const g = gwOf(session, e),
      seriesChoices = [["", "Constant"], ...session.timeseriesIds().map((t) => [t, t])],
      wet = { name: "kind", in: ["HEAD", "FLOW"] };
    // E3d-8: each carried species' rows on this edge, as the desktop's Water + species rows.
    const rows = gwQualityOf(session, e),
      termOf = (sp, flux) => rows.find((r) => same(r.species, sp) && (flux ? r.kind === "MASSFLUX" || r.kind === "HEATFLUX" : r.kind === "CONC"));
    const speciesFields = gwSpecies(session).flatMap(({ sp, label, flux }) => {
      const c = termOf(sp, false),
        f = flux && termOf(sp, true);
      const what = sp === "__WATER_AGE__" ? "Water age (s)" : sp === "__TEMPERATURE__" ? "Temperature (°C)" : label + " concentration";
      return [
        { name: "c:" + sp, label: what, type: "number", value: c && !c.timeseries ? c.value : "", when: wet },
        { name: "cs:" + sp, label: what + " series", type: "choice", value: c?.timeseries || "", choices: seriesChoices, when: wet },
        ...(flux
          ? [
              { name: "f:" + sp, label: flux === "HEATFLUX" ? "Heat flux (W per m of edge)" : label + " mass flux (per s per m of edge)", type: "number", value: f && !f.timeseries ? f.value : "", when: wet },
              { name: "fs:" + sp, label: (flux === "HEATFLUX" ? "Heat flux" : label + " mass flux") + " series", type: "choice", value: f?.timeseries || "", choices: seriesChoices, when: wet },
            ]
          : []),
      ];
    });
    groups.push({
      key: "groundwater",
      title: "Groundwater boundary",
      fields: [
        { name: "kind", label: "Aquifer boundary", type: "choice", value: g ? g.kind : "", choices: [["", "None (no flow)"], ["HEAD", "Head"], ["FLOW", "Flow"]] },
        { name: "value", label: "Value", labels: { HEAD: "Water table (" + u("length") + ")", FLOW: "Flow (m³/s, positive inward)" }, type: "number", value: g ? g.value : "", when: wet },
        { name: "series", label: "Time series", type: "choice", value: g ? g.series : "", choices: seriesChoices, when: wet },
        ...speciesFields,
      ],
      note:
        "The aquifer's boundary on this edge ([2D_AQUIFER_BOUNDARIES]); with a series the value is ignored." +
        (speciesFields.length ? " Water entering through it (a head, or a flow above 0 at any time) carries each species at the concentration given here ([GW_BOUNDARY_QUALITY]): the engine refuses an inflow without one. A flux adds that species or heat along the edge. With a series the number is ignored." : ""),
    });
  }
  return groups;
}

/** Write one of the edge's groups (checked first); returns it as the engine now holds it. */
export function applyEdgeGroup(session, key, group, values) {
  const e = edgeOf(session, key),
    sf = session.solver.surface2d,
    at = [e.cell, e.edge];
  const need = (cond, message) => {
    if (!cond) throw new Error(message);
  };
  const num = (v, label) => {
    const x = Number(v);
    need(!blank(v) && Number.isFinite(x), "Enter a number for " + label + ".");
    return x;
  };
  drain(session);
  if (group === "boundary") {
    need(e.exterior, "Edge " + key + " is inside the mesh: boundary conditions are on the boundary's edges.");
    const t = bcTypes.find(([v]) => v === values.type);
    need(t, "Choose the boundary type.");
    const series = values.type === "STAGE_TS" || values.type === "FLOW_TS" ? session.timeseriesIds().find((x) => same(x, values.series)) : "";
    need(series !== undefined, "Choose the time series" + (session.timeseriesIds().length ? "." : " (the model has none)."));
    const curve = values.type === "RATING_CURVE" ? tables(session, TableType.CURVE_RATING).find((x) => same(x, values.curve)) : "";
    need(curve !== undefined, "Choose the rating curve (a curve of type RATING).");
    const group = String(values.group ?? "").trim();
    need(!/\s/.test(group) && group !== "*", "A group is one word (or blank for none).");
    const value =
      values.type === "NORMAL_FLOW" ? num(values.slope, "the friction slope") : values.type === "STAGE" ? num(values.stage, "the stage") : values.type === "FLOW" ? num(values.flow, "the flow") : values.type === "WALL" && !blank(values.drag) ? num(values.drag, "the wall drag") : 0;
    need(values.type !== "NORMAL_FLOW" || value >= 0, "The friction slope cannot be negative.");
    need(values.type !== "WALL" || value >= 0, "The wall drag cannot be negative.");
    sf.setEdgeBcType(...at, t[2]);
    // One edge holds one prescription: names of another type would come back with a type change.
    sf.setEdgeBcTseriesName(...at, values.type === "STAGE_TS" ? series : "");
    sf.setEdgeBcFlowTseriesName(...at, values.type === "FLOW_TS" ? series : "");
    sf.setEdgeBcRatingCurveName(...at, curve || "");
    if (values.type === "NORMAL_FLOW") sf.setEdgeBcSlope(...at, value);
    if (values.type === "STAGE") sf.setEdgeBcHead(...at, value);
    if (values.type === "FLOW") sf.setEdgeBcFlow(...at, value);
    if (values.type === "WALL") sf.setEdgeWallDrag(...at, value);
    sf.setEdgeBcGroup(...at, group);
    if (group) session.cells.bcGroups.set(edgeKey(e), group);
    else session.cells.bcGroups.delete(edgeKey(e));
  } else if (group === "conveyance") {
    const psi = blank(values.psi) ? 1 : num(values.psi, "the conveyance");
    need(psi >= 0 && psi <= 1, "The conveyance is from 0 to 1.");
    sf.setEdgeConveyance(...at, psi); // an interior edge's neighbor takes it too
    if (psi === 1) session.cells.conveyance.delete(e.key);
    else session.cells.conveyance.set(e.key, psi);
  } else if (group === "quality") {
    need(e.exterior, "Edge " + key + " is inside the mesh: inflow quality is on the boundary's edges.");
    const species = surfaceSpecies(session),
      given = species.filter(([sp]) => "q:" + sp in values);
    for (const [sp, label] of given) if (!blank(values["q:" + sp])) need(num(values["q:" + sp], label) >= 0, label + " cannot be negative.");
    for (const [sp] of given) {
      const v = values["q:" + sp],
        i = sf.boundaryQuality.findIndex((r) => r.cell === e.cell && r.edge === e.edge && same(r.species, sp));
      if (i >= 0) sf.removeBoundaryQuality(i);
      if (!blank(v)) sf.setBoundaryQuality(...at, sp, Number(v));
    }
  } else if (group === "groundwater") {
    need(e.exterior, "Edge " + key + " is inside the mesh: aquifer boundaries are on the boundary's edges.");
    need(["", "HEAD", "FLOW"].includes(values.kind ?? ""), "Choose none, head or flow.");
    const gw = sf.groundwater,
      ids = session.timeseriesIds();
    const seriesOf = (v) => (blank(v) ? "" : ids.find((x) => same(x, v)));
    const series = seriesOf(values.series);
    need(series !== undefined, "No time series " + values.series + ".");
    const value = values.kind && !series ? num(values.value, values.kind === "HEAD" ? "the water table" : "the flow") : Number(values.value) || 0;
    // The species rows (E3d-8), checked as the engine checks them when the run starts.
    const species = gwSpecies(session),
      terms = [];
    if (values.kind)
      for (const { sp, label, flux } of species) {
        const name = sp === "__WATER_AGE__" ? "the water age" : sp === "__TEMPERATURE__" ? "the temperature" : label + "'s concentration";
        for (const [k, kind] of [["c", "CONC"], ...(flux ? [["f", flux]] : [])]) {
          if (!(k + ":" + sp in values) && !(k + "s:" + sp in values)) continue;
          const ts = seriesOf(values[k + "s:" + sp]);
          need(ts !== undefined, "No time series " + values[k + "s:" + sp] + ".");
          const v = values[k + ":" + sp];
          if (!ts && blank(v)) continue;
          const x = ts ? 0 : num(v, kind === "CONC" ? name : label + "'s flux");
          if (kind === "CONC") {
            need(sp === "__TEMPERATURE__" || x >= 0, name[0].toUpperCase() + name.slice(1) + " cannot be negative.");
            if (ts && sp !== "__TEMPERATURE__") need(!tablePoints(session, ts).some((p) => p[1] < 0), "The series " + ts + " has a negative value: " + name + " cannot be negative.");
          }
          terms.push({ species: sp, kind, value: x, timeseries: ts || "" });
        }
      }
    // Water that can enter (a head, a flow above 0, or a flow series above 0 at some time) carries every species.
    const flowSeriesPositive = series && values.kind === "FLOW" && tablePoints(session, series).some((p) => p[1] > 0);
    const inflow = values.kind === "HEAD" || (values.kind === "FLOW" && (series ? flowSeriesPositive : value > 0));
    if (inflow)
      for (const { sp, label } of species)
        need(terms.some((t) => t.kind === "CONC" && same(t.species, sp)), "Water can enter through this edge: give " + (sp === "__WATER_AGE__" ? "the water age" : sp === "__TEMPERATURE__" ? "the temperature" : label + "'s concentration") + " (the engine refuses an inflow without it).");
    const old = gwOf(session, e);
    if (old) gw.removeAuthoredBoundary(old.i);
    if (values.kind) gw.setAuthoredBoundary(...at, values.kind, value, series);
    // The edge's rows for the carried species are replaced (none without a boundary); others stay.
    const tr = gw.transport;
    for (const r of gwQualityOf(session, e).reverse()) if (!values.kind || species.some((x) => same(x.sp, r.species))) tr.removeBoundary(r.i);
    for (const t of terms) tr.setBoundary({ cell: e.cell, edge: e.edge, ...t });
  } else throw new Error("No group " + group + " for a mesh edge.");
  return edgeGroups(session, key).find((g) => g.key === group);
}

/**
 * Give `targets` (edge names) what edge `key` has in one group; edges a group does not apply to
 * (inside the mesh, for the boundary's groups) are left out. Returns what puts them back (undo:
 * `restoreEdgeGroups`); a refusal part way puts back those already changed.
 */
export function copyEdgeGroup(session, key, group, targets) {
  const source = edgeGroups(session, key).find((g) => g.key === group);
  if (!source || group === "edge") throw new Error("Edge " + key + " has no " + group + " to copy.");
  const values = Object.fromEntries(source.fields.map((f) => [f.name, f.value]));
  const done = [],
    before = [];
  try {
    for (const t of [...new Set(targets)].filter((t) => t !== key)) {
      const g = edgeGroups(session, t).find((x) => x.key === group);
      if (!g) continue;
      before.push(Object.fromEntries(g.fields.map((f) => [f.name, f.value])));
      applyEdgeGroup(session, t, group, values);
      done.push(t);
    }
  } catch (err) {
    restoreEdgeGroups(session, group, done, before.slice(0, done.length));
    throw err;
  }
  return { group, targets: done, before };
}
/**
 * Outlets after Generate mesh (Plan B7; the New surface study form's outlets): the mesh's outer edges facing south
 * (`where` "south": the outward normal, away from the edge's own cell, within 45° of south) or all of them
 * ("perimeter"), as edge names.
 */
export function outletEdges(session, where) {
  const c = session.cells,
    outer = edgesOf(session).filter((e) => e.exterior);
  if (where === "perimeter") return outer.map(edgeKey);
  if (where !== "south") throw new Error("Choose where the outlets are.");
  return outer
    .filter((e) => {
      const verts = c.verts[e.cell],
        cx = verts.reduce((s, v) => s + c.vx[v], 0) / verts.length,
        cy = verts.reduce((s, v) => s + c.vy[v], 0) / verts.length;
      let nx = c.vy[e.b] - c.vy[e.a],
        ny = -(c.vx[e.b] - c.vx[e.a]);
      // Outward: away from the cell's center.
      if (nx * ((c.vx[e.a] + c.vx[e.b]) / 2 - cx) + ny * ((c.vy[e.a] + c.vy[e.b]) / 2 - cy) < 0) [nx, ny] = [-nx, -ny];
      const length = Math.hypot(nx, ny);
      return length > 0 && -ny / length >= Math.SQRT1_2;
    })
    .map(edgeKey);
}
/** Put edges' groups back (the `before` of `copyEdgeGroup`). */
export function restoreEdgeGroups(session, group, targets, before) {
  targets.forEach((t, k) => applyEdgeGroup(session, t, group, before[k]));
}
