/**
 * Groundwater sources ([GW_SOURCES], interaction phase E3d-8), as the desktop's 2D groundwater dialog's
 * Sources tab: a name, where (all active cells, the cells of a tag, one cell, or a point XY placed in
 * its nearest cell), the total flow in m³/s (+ injects) or a time series, a scale (≥ 0, multiplying the
 * flow and mass terms), and species terms (a concentration or a mass rate per species). The engine's
 * setters take nearly anything and then the deck cannot be opened again, so every row is checked here
 * first, by the desktop's rules. (The map's markers come from the deck: view.mjs sketch.)
 */
import { CellScope } from "./vendor/engine/index.js";
import { species } from "./surface-sections.mjs";

const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const blank = (v) => v === "" || v === null || v === undefined;
export const sourceScopes = { GLOBAL: "All cells", TAG: "Tag", CELL: "Cell", XY: "Point (x, y)" };

/** The model's sources as the dialog edits them (cells numbered from 1; an XY source names the cell it lands in). */
export function readGwSources(session) {
  const tr = session.solver.surface2d.groundwater.transport;
  return tr.sources.map((r, i) => ({
    name: r.name,
    scope: r.byXy ? "XY" : CellScope[r.scope],
    target: r.scope === CellScope.TAG ? r.tag : r.scope === CellScope.CELL && !r.byXy ? String(r.cell + 1) : "",
    x: r.byXy ? r.x : "",
    y: r.byXy ? r.y : "",
    cell: r.byXy && r.cell >= 0 ? r.cell + 1 : null,
    flow: r.flowTimeseries ? "" : r.flow,
    series: r.flowTimeseries || "",
    scale: tr.sourceScale(i),
    terms: tr.sourceSpecies(i).map((t) => ({ species: t.species, kind: t.kind, value: t.timeseries ? "" : t.value, series: t.timeseries || "" })),
  }));
}

/** What the dialog offers: the sources, species, time series, tags and cell count. */
export function gwSourcesData(session) {
  if (!session.cells?.mannings?.length) throw new Error("This model has no 2D surface.");
  return {
    rows: readGwSources(session),
    species: species(session),
    series: session.timeseriesIds(),
    tags: [...new Set(session.cells.tag.filter(Boolean))].sort(),
    cells: session.cells.mannings.length,
  };
}

/** Every problem with the rows, as the desktop's Sources tab checks them (empty when they are good). */
export function checkGwSources(session, rows) {
  const { species: known, series, tags, cells } = gwSourcesData(session);
  const errors = [],
    names = new Set();
  const seriesOk = (s) => blank(s) || series.some((x) => same(x, s));
  rows.forEach((r, i) => {
    const name = String(r.name ?? "").trim(),
      at = "Source " + (name || i + 1);
    if (!name) errors.push("Source " + (i + 1) + " needs a name.");
    else if (/[\s"';[\]]/.test(name)) errors.push(at + ": a name has no spaces, quotes, ';' or brackets.");
    else if (names.has(name.toUpperCase())) errors.push(at + " is named twice.");
    names.add(name.toUpperCase());
    const t = String(r.target ?? "").trim();
    if (!(r.scope in sourceScopes)) errors.push(at + ": choose where it is (" + Object.values(sourceScopes).join(", ").toLowerCase() + ").");
    else if (r.scope === "TAG" && !tags.some((x) => same(x, t))) errors.push(at + ": no cell has the tag " + (t || "(blank)") + (tags.length ? " (tags: " + tags.join(", ") + ")." : "; this mesh has no tags."));
    else if (r.scope === "CELL" && !(Number.isInteger(Number(t)) && t !== "" && Number(t) >= 1 && Number(t) <= cells)) errors.push(at + ": a cell is a number from 1 to " + cells + ".");
    else if (r.scope === "XY" && !(Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.y)) && !blank(r.x) && !blank(r.y))) errors.push(at + ": enter the point's x and y.");
    if (!seriesOk(r.series)) errors.push(at + ": no time series " + r.series + ".");
    else if (blank(r.series) && !(Number.isFinite(Number(r.flow)) && !blank(r.flow))) errors.push(at + ": enter the flow (m³/s) or choose a time series.");
    if (!blank(r.scale) && !(Number(r.scale) >= 0)) errors.push(at + ": the scale is 0 or more.");
    const seen = new Set();
    (r.terms || []).forEach((term, k) => {
      const sp = known.find(([v]) => same(v, term.species)),
        tt = at + ", term " + (k + 1);
      if (!sp) return errors.push(tt + ": choose a species (" + known.map(([, l]) => l).join(", ") + ").");
      if (seen.has(sp[0].toUpperCase())) errors.push(tt + ": " + sp[1] + " has a term already.");
      seen.add(sp[0].toUpperCase());
      if (term.kind !== "CONC" && term.kind !== "MASS") errors.push(tt + ": choose a concentration or a mass rate.");
      if (!seriesOk(term.series)) errors.push(tt + ": no time series " + term.series + ".");
      else if (blank(term.series)) {
        const v = Number(term.value);
        if (blank(term.value) || !Number.isFinite(v)) errors.push(tt + ": enter the value or choose a time series.");
        else if (v < 0 && !(sp[0] === "__TEMPERATURE__" && term.kind === "CONC")) errors.push(tt + ": the value is 0 or more.");
      }
    });
  });
  return errors;
}

/** Replace the model's sources (all checked first; a refusal part way puts them back); returns the sources there were. */
export function setGwSources(session, rows) {
  const errors = checkGwSources(session, rows);
  if (errors.length) throw new Error(errors.join(" "));
  const before = readGwSources(session),
    { species: known, series, tags } = gwSourcesData(session),
    tr = session.solver.surface2d.groundwater.transport;
  const canon = (list, v) => list.find((x) => same(x, v)) ?? v;
  const put = (list) => {
    for (let i = tr.sources.length - 1; i >= 0; i--) tr.removeSource(i);
    for (const r of list) {
      const name = String(r.name).trim(),
        t = String(r.target ?? "").trim(),
        s = blank(r.series) ? "" : canon(series, r.series);
      tr.setSource({
        name,
        scope: CellScope[r.scope === "XY" ? "CELL" : r.scope],
        tag: r.scope === "TAG" ? canon(tags, t) : "",
        cell: r.scope === "CELL" ? Number(t) - 1 : r.scope === "XY" ? 0 : -1, // XY: the engine places it in its nearest cell
        flow: s ? 0 : Number(r.flow),
        flowTimeseries: s,
        ...(r.scope === "XY" ? { byXy: true, x: Number(r.x), y: Number(r.y) } : {}),
      });
      const i = tr.sources.findIndex((x) => x.name === name);
      if (!blank(r.scale) && Number(r.scale) !== 1) tr.setSourceScale(i, Number(r.scale));
      for (const term of r.terms || []) {
        const ts = blank(term.series) ? "" : canon(series, term.series);
        tr.setSourceSpecies(i, { species: known.find(([v]) => same(v, term.species))[0], kind: term.kind, value: ts ? 0 : Number(term.value), timeseries: ts });
      }
    }
  };
  try {
    put(rows);
  } catch (e) {
    put(before); // as it was
    throw e;
  }
  return before;
}
