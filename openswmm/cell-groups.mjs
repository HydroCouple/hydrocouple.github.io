/**
 * Groups of one surface cell's card (interaction phase E3d-4): its infiltration (its own
 * [2D_INFILTRATION] row or its tag's default, as the desktop's "Assign Infiltration to Selection"),
 * and its own rows of the 2D initial quality, initial bed quality and snow tables. The table rows are
 * the tables' (same checks, replaced in place); undo puts back what was there (`restore`).
 */
import { checkScopedRow, scopedRows, readScopedRows } from "./surface-sections.mjs";
import { replaceOwn } from "./table-groups.mjs";

const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const blank = (v) => v === "" || v === null || v === undefined;
/** The 2D infiltration methods (engine codes) and the parameter slots each uses, as the defaults table. */
const methods = {
  HORTON: [0, "Horton", ["f0", "fmin", "decay", "dry", "fmax"]],
  MOD_HORTON: [1, "Modified Horton", ["f0", "fmin", "decay", "dry", "fmax"]],
  GREEN_AMPT: [2, "Green-Ampt", ["suction", "ksat", "imd"]],
  MOD_GREEN_AMPT: [3, "Modified Green-Ampt", ["suction", "ksat", "imd"]],
  CURVE_NUMBER: [4, "Curve number", ["cn", null, "dry"]],
  CONSTANT: [5, "Constant", ["rate"]],
};
const methodOf = (code) => Object.keys(methods).find((m) => methods[m][0] === code);
/** Legacy [INFILTRATION] parameter names, in project units. */
const slotLabel = (session) => {
  const depth = session.unitSystem === 0 ? "in" : "mm",
    rate = depth + "/hr";
  return {
    f0: "Max. infiltration rate (" + rate + ")",
    fmin: "Min. infiltration rate (" + rate + ")",
    decay: "Decay constant (1/hr)",
    dry: "Drying time (days)",
    fmax: "Max. infiltration volume (" + depth + ")",
    suction: "Suction head (" + depth + ")",
    ksat: "Conductivity (" + rate + ")",
    imd: "Initial deficit (fraction)",
    cn: "Curve number",
    rate: "Infiltration rate (" + rate + ")",
  };
};
const cellRow = (i) => (r) => r.scope === "CELL" && Number(r.target) === i + 1;

function infiltrationGroup(session, i) {
  const inf = session.solver.surface2d.infiltration,
    { row: ownRow, isOverride } = inf.cell(i);
  // Before a run the engine resolves only the cell's own row; the default is its tag's, else all cells'.
  const defaults = inf.defaults.entries(),
    tag = session.cells.tag[i],
    byTag = tag ? defaults.find(([t]) => same(t, tag)) : undefined,
    fallback = byTag ?? defaults.find(([t]) => t === "*"),
    row = isOverride ? ownRow : fallback?.[1] ?? { method: null, params: [] },
    name = row.method === null ? null : methodOf(row.method);
  const source = fallback ? methods[methodOf(fallback[1].method)][1] + (byTag ? ", tag " + tag : ", all cells") : "none";
  const labels = slotLabel(session),
    own = { name: "use", in: ["own"] };
  const fields = [
    { name: "use", label: "Infiltration", type: "choice", value: isOverride ? "own" : "", choices: [["", "Default (" + source + ")"], ["own", "Own row"]] },
    { name: "method", label: "Method", type: "choice", value: name ?? "HORTON", choices: Object.entries(methods).map(([m, [, l]]) => [m, l]), when: own },
  ];
  for (let k = 0; k < 5; k++) {
    const users = Object.keys(methods).filter((m) => methods[m][2][k]);
    fields.push({
      name: "p" + (k + 1),
      label: "P" + (k + 1),
      labels: Object.fromEntries(users.map((m) => [m, labels[methods[m][2][k]]])),
      type: "number",
      value: name && methods[name][2][k] ? row.params[k] : "",
      when: { name: "method", in: users },
    });
  }
  return {
    key: "infiltration",
    title: "Infiltration",
    fields,
    restore: { infiltration: inf.authoredRows() },
    note: "An own row replaces the tag's default for this cell ([2D_INFILTRATION]); defaults by tag are under 2D infiltration.",
  };
}

/** The cell's own rows of a quality table: one value per species, blank for none. */
function qualityGroup(session, i, name, key, title) {
  const data = scopedRows(session, name),
    species = data.columns.find((c) => c.key === "species"),
    mine = data.rows.filter(cellRow(i));
  if (!species.choices.length) return null;
  return {
    key,
    title,
    fields: species.choices.map((sp) => ({ name: "q:" + sp, label: species.labels[sp] ?? sp, type: "number", value: mine.find((r) => same(r.values.species, sp))?.values.value ?? "" })),
    restore: { [name]: data.rows },
    note: "This cell's own concentrations; blank leaves the row of its tag or of all cells. Also under 2D surface quality.",
  };
}

const snowKeys = [
  ["FC", "Forest fraction"],
  ["F", "Drift factor"],
  ["QG", "Ground heat (W/m²)"],
  ["AEP", "Extinction depth (m)"],
  ["SLOPE", "Slope (°)"],
  ["ASPECT", "Aspect (°)"],
];
function snowGroup(session, i) {
  const packs = session.snowpackIds(),
    rows = readScopedRows(session, "snow"),
    own = rows.find(cellRow(i))?.values;
  if (!packs.length && !own) return null;
  const on = { name: "pack", in: packs };
  return {
    key: "snow",
    title: "Snow",
    fields: [
      { name: "pack", label: "Snowpack", type: "choice", value: own ? own.pack : "", choices: [["", "From its tag or all cells"], ["NONE", "None"], ...packs.map((p) => [p, p])] },
      ...snowKeys.map(([k, label]) => ({ name: k, label, type: "number", value: own?.[k] ?? "", when: on })),
    ],
    restore: { snow: rows },
    note: "This cell's own snowpack ([2D_SNOW]); blank overrides keep the snowpack's values and the cell's own slope and aspect. Also under 2D snow and frozen ground.",
  };
}

/** The groups of cell `key` (0-based index), for a model with a mesh. */
export function cellGroups(session, key) {
  const i = Math.trunc(Number(key));
  if (!(i >= 0 && i < (session.cells?.mannings?.length ?? 0))) throw new Error("No surface cell " + key + ".");
  return [infiltrationGroup(session, i), qualityGroup(session, i, "initQuality", "quality", "Initial quality"), qualityGroup(session, i, "bedQuality", "bedQuality", "Initial bed quality"), snowGroup(session, i)].filter(Boolean);
}

/** Write one of the cell's groups (checked as its table is); returns it as the engine now holds it. */
export function applyCellGroup(session, key, group, values) {
  const i = Math.trunc(Number(key)),
    target = String(i + 1);
  const check = (problem) => {
    if (problem) throw new Error(problem);
  };
  if (values.restore) {
    // Undo: what the group showed.
    for (const [name, rows] of Object.entries(values.restore))
      if (name === "infiltration") session.solver.surface2d.infiltration.replaceAuthoredRows(rows);
      else session.setScopedRows(name, rows);
  } else if (group === "infiltration") {
    const inf = session.solver.surface2d.infiltration,
      records = inf.authoredRows(),
      at = records.findIndex((r) => r.cell === i);
    check(values.use === "" || values.use === "own" ? null : "Choose the default or an own row.");
    if (values.use === "") {
      if (at >= 0) records.splice(at, 1);
    } else {
      const v = { method: values.method, ...Object.fromEntries([1, 2, 3, 4, 5].map((k) => ["p" + k, values["p" + k] ?? ""])) };
      check(checkScopedRow(session, "infilDefaults", { values: v }, "Infiltration"));
      const m = methods[v.method];
      // Unused slots are 0, as the defaults table writes them; a row sending water elsewhere keeps that.
      const rec = { cell: i, tag: "", row: { method: m[0], params: m[2].map((s, k) => (s && !blank(v["p" + (k + 1)]) ? Number(v["p" + (k + 1)]) : 0)), dest: at >= 0 ? records[at].row.dest : 0 }, destExplicit: at >= 0 ? records[at].destExplicit : false };
      if (at >= 0) records[at] = rec;
      else records.push(rec);
    }
    inf.replaceAuthoredRows(records);
  } else if (group === "quality" || group === "bedQuality") {
    const name = group === "quality" ? "initQuality" : "bedQuality",
      data = scopedRows(session, name);
    const next = [];
    for (const sp of data.columns.find((c) => c.key === "species").choices) {
      const v = values["q:" + sp];
      if (blank(v)) continue;
      const row = { scope: "CELL", target, values: { species: sp, value: v } };
      check(checkScopedRow(session, name, row, data.columns[0].labels[sp] ?? sp));
      next.push(row);
    }
    session.setScopedRows(name, replaceOwn(data.rows, cellRow(i), next));
  } else if (group === "snow") {
    const rows = readScopedRows(session, "snow");
    const next = [];
    if (!blank(values.pack)) {
      const row = { scope: "CELL", target, values: { pack: values.pack, ...Object.fromEntries(snowKeys.map(([k]) => [k, values.pack === "NONE" ? "" : values[k] ?? ""])) } };
      check(checkScopedRow(session, "snow", row, "Snow"));
      next.push(row);
    }
    session.setScopedRows("snow", replaceOwn(rows, cellRow(i), next));
  } else throw new Error("No property group " + group + " for a cell.");
  return cellGroups(session, i).find((g) => g.key === group);
}

/**
 * Give `cells` what cell `key` has in one group (E3d-5, the desktop's "Assign … to Selection"): its
 * own infiltration row (or, when it has none, their own rows go and its default holds), or its own
 * rows of the quality, bed quality or snow table. Returns what puts the tables back (`{restore}`, the
 * group's undo).
 */
export function copyCellGroup(session, key, group, cells) {
  const i = Math.trunc(Number(key)),
    n = session.cells?.mannings?.length ?? 0;
  const targets = [...new Set(cells.map((c) => Math.trunc(Number(c))))].filter((c) => c !== i);
  if (!(i >= 0 && i < n) || targets.some((c) => !(c >= 0 && c < n))) throw new Error("No such surface cells.");
  if (group === "infiltration") {
    const inf = session.solver.surface2d.infiltration,
      records = inf.authoredRows(),
      own = records.find((r) => r.cell === i),
      taken = new Set(targets);
    const next = records.filter((r) => !(r.cell >= 0 && taken.has(r.cell)));
    if (own) for (const c of targets) next.push({ ...own, cell: c, row: { ...own.row, params: [...own.row.params] } });
    inf.replaceAuthoredRows(next);
    return { restore: { infiltration: records } };
  }
  const name = { quality: "initQuality", bedQuality: "bedQuality", snow: "snow" }[group];
  if (!name) throw new Error("No cell group " + group + " to copy.");
  const rows = readScopedRows(session, name),
    own = rows.filter(cellRow(i)),
    taken = new Set(targets.map((c) => c + 1));
  const next = [...rows.filter((r) => !(r.scope === "CELL" && taken.has(Number(r.target)))), ...targets.flatMap((c) => own.map((r) => ({ ...r, target: String(c + 1), values: { ...r.values } })))];
  session.setScopedRows(name, next);
  return { restore: { [name]: rows } };
}
