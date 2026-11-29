/**
 * Water age (interaction phase W1): the desktop's Water Age Sources dialog (openswmm.gui
 * wateragesourcesdialog.cpp) as one Edit kind — the cards Water age ([OPTIONS] WATER_AGE) and Sources
 * (the age of the water entering by each of seven pathways, in hours) and the table Source overrides (a
 * node's own dry-weather or external-inflow age). The ages live in the water age component's file: the
 * first change registers it as `<model>.age` (the desktop registers nothing, so its edits are lost on
 * save). Ages are signed: a negative one extracts age-volume, and the engine keeps age at or above zero.
 * The engine takes any number, so every value is checked first (the desktop's −1e6…1e6 h); its
 * hydrothermal transaction does not cover water age, so a write the engine refuses puts the previous
 * table and registration back here. Only a changed value is written, as the desktop's.
 */
import { WaterAgeSource } from "./vendor/engine/enums.js";

export const AGE = "org.hydrocouple.openswmm.waterage";
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const blank = (v) => v === "" || v === null || v === undefined;
const yes = (v) => /^(YES|ON|TRUE|1)$/i.test(String(v ?? "").trim());
const yn = (b) => (b ? "YES" : "NO");
const stem = (session) => session.entry.replace(/^.*\//, "").replace(/\.[^.]*$/, "");
const ageRow = (x) => [...x.processComponents].find((c) => c.id === AGE) ?? null;
const nodeId = (x, id) => x.nodes.ids.find((n) => same(n, id));
const LIMIT = 1e6;

const sources = [
  ["RAINFALL", "Rainfall / runoff"],
  ["DWF", "Dry weather flow"],
  ["GW", "Groundwater"],
  ["RDII", "RDII"],
  ["EXTERNAL_INFLOW", "External inflow"],
  ["IFACE", "Routing interface file"],
  ["INITIAL_STATE", "Initial network state"],
];
/** An age's problem (null when good): hours, finite, within the desktop's range. */
const ageProblem = (v, label) => {
  const n = Number(v);
  return blank(v) || !Number.isFinite(n) || n < -LIMIT || n > LIMIT ? label + " is between -1000000 and 1000000 hours." : null;
};

/** The table and the registration, to put back after a refusal. */
function snapshot(x) {
  const a = x.waterAge;
  return { globals: sources.map(([k]) => a.globals.get(k)), overrides: [...a.nodeOverrides], registered: !!ageRow(x) };
}
function putBack(x, snap) {
  const a = x.waterAge;
  sources.forEach(([k], i) => a.globals.get(k) !== snap.globals[i] && a.globals.set(k, snap.globals[i]));
  for (const r of [...a.nodeOverrides]) a.nodeOverrides.remove(r.source, r.nodeIndex);
  for (const r of snap.overrides) a.nodeOverrides.set(r.source, r.nodeIndex, r.hours);
  if (!snap.registered && ageRow(x)) x.processComponents.remove(AGE);
}
/** Write as one step: the component registered first (when asked); on a refusal everything goes back. */
function write(session, writes, register) {
  const x = session.solver,
    snap = snapshot(x);
  try {
    if (register && !ageRow(x)) x.processComponents.register(AGE, stem(session) + ".age");
    for (const w of writes) w();
  } catch (e) {
    putBack(x, snap);
    throw e;
  }
}

/** The Water age kind's cards (the shape of properties.mjs groups). */
export function ageGroups(session) {
  const x = session.solver,
    a = x.waterAge,
    registered = ageRow(x),
    on = yes(x.options.get("WATER_AGE")),
    ignored = yes(x.options.get("IGNORE_QUALITY"));
  const fields = sources.map(([k, label]) => ({ name: k, label, unit: "h", type: "number", value: a.globals.get(k) }));
  return [
    {
      key: "age",
      title: "Water age",
      fields: [{ name: "enabled", label: "Track water age", type: "check", value: yn(on) }],
      note:
        (on ? (ignored ? "Water quality is ignored (IGNORE_QUALITY), so no water age is carried. " : "Water age (hours) is carried as the reserved species __WATER_AGE__. ") : "Water age is off ([OPTIONS] WATER_AGE): no age is tracked; the source ages below are kept and have no effect until it is on. ") +
        (registered ? "The source ages are saved in " + registered.config + " (a process component)." : "The first change below registers the water age component with " + stem(session) + ".age; Apply saves that file with the deck."),
    },
    {
      key: "sources",
      title: "Sources",
      fields,
      restore: { registered: !!registered, values: Object.fromEntries(fields.map((f) => [f.name, f.value])) },
      note: "Initial age of the water entering the model by each pathway, in hours ([WATER_AGE_SOURCES]), from -1000000 to 1000000. A negative age extracts age-volume — the water reads younger — and is clamped so age never falls below zero. Dry weather flow and external inflow can be set per node (Source overrides).",
    },
  ];
}

/** Check a Water age card and write it; returns the card as the engine now holds it. */
export function applyAge(session, key, values) {
  const x = session.solver,
    a = x.waterAge,
    v = values.restore ? values.restore.values : values;
  if (key === "age") {
    const on = v.enabled === "YES";
    if (on !== yes(x.options.get("WATER_AGE"))) x.options.set("WATER_AGE", yn(on));
  } else if (key === "sources") {
    const errors = [],
      writes = [];
    for (const [k, label] of sources) {
      const problem = ageProblem(v[k], label + "'s age");
      if (problem) errors.push(problem);
      else if (a.globals.get(k) !== Number(v[k])) writes.push(() => a.globals.set(k, Number(v[k])));
    }
    if (errors.length) throw new Error(errors.join(" "));
    write(session, writes, true);
    // Undo of the first change: the component goes again.
    if (values.restore && !values.restore.registered && ageRow(x)) x.processComponents.remove(AGE);
  } else throw new Error("No water age card " + key + ".");
  return ageGroups(session).find((g) => g.key === key);
}

// ---- the overrides table ------------------------------------------------------------------------
const tables = {
  ageSourceOverrides: {
    title: "Source overrides",
    columns: (session) => [
      { key: "source", label: "Source", type: "choice", choices: ["DWF", "EXTERNAL_INFLOW"], labels: { DWF: "Dry weather flow", EXTERNAL_INFLOW: "External inflow" } },
      { key: "node", label: "Node", type: "choice", choices: session.solver.nodes.ids },
      { key: "value", label: "Age (hours)", type: "number" },
    ],
    read: (x) => [...x.waterAge.nodeOverrides].map((r) => ({ values: { source: WaterAgeSource[r.source], node: x.nodes.getId(r.nodeIndex), value: r.hours } })),
    check: (session, row, label) => {
      const v = row.values;
      if (v.source !== "DWF" && v.source !== "EXTERNAL_INFLOW") return label + ": choose dry weather flow or external inflow.";
      if (nodeId(session.solver, v.node) === undefined) return label + ": choose the node.";
      return ageProblem(v.value, label + ": the age");
    },
    key: (row) => row.values.source + "|" + String(row.values.node).toUpperCase(),
    replace: (session, rows) => {
      const x = session.solver,
        o = x.waterAge.nodeOverrides;
      for (const r of [...o]) o.remove(r.source, r.nodeIndex);
      for (const { values: v } of rows) o.set(v.source, nodeId(x, v.node), Number(v.value));
    },
    note: "A node's own age for dry weather flow or external inflow ([WATER_AGE_SOURCES] NODE rows), in hours, in place of the model-wide one (Sources); negative extracts age-volume. Saved in the water age component's file.",
  },
};
export const ageTables = Object.keys(tables);

export function ageRows(session, name) {
  const t = tables[name];
  return { name, title: t.title, scopes: null, columns: t.columns(session), rows: t.read(session.solver), note: t.note };
}
/** Replace a table's rows, checked first; the component registered on the first change. */
export function setAgeRows(session, name, rows) {
  const t = tables[name],
    before = t.read(session.solver);
  const errors = [],
    seen = new Set();
  rows.forEach((row, i) => {
    const label = "Row " + (i + 1),
      problem = t.check(session, row, label);
    if (problem) return errors.push(problem);
    const k = t.key(row);
    if (seen.has(k)) errors.push(label + " repeats an earlier row.");
    seen.add(k);
  });
  if (errors.length) throw new Error(errors.join(" "));
  write(session, [() => t.replace(session, rows)], rows.length > 0);
  return before;
}
