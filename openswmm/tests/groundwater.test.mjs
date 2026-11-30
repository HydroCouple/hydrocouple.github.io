// 2D groundwater (interaction phase E3d-2c): [2D_AQUIFER_OPTIONS] and [GW_TRANSPORT_OPTIONS] cards with
// the desktop's ranges; aquifer rows (extra properties ride along), node beds (replaced atomically),
// links; transport parameters, sorption (an unknown species would make the deck unopenable) and
// initial quality — written, reopened, undo. E3d-8: groundwater sources ([GW_SOURCES]) checked by the
// desktop's rules (the engine takes nearly anything, then the deck cannot be opened), written, reopened
// (a point lands in its nearest cell), undo; their map markers. R3c: the tables offer the groundwater species
// (the transport switches, no wall species); initial quality keeps the engine's sign rule and LAYER >= 1; rows a
// FILE reference seeds stay that file's (not shown, kept on save, named in the note).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groupValues } from "../properties.mjs";
import { sketch } from "../view.mjs";
import { gwSpecies } from "../surface-sections.mjs";

const decoder = new TextDecoder();
async function open(text) {
  const session = new ModelSession(await create());
  session.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return session;
}
const deck = async () => decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url))) + "\n[POLLUTANTS]\nTSS MG/L 0 0 0 0 NO * 0 0 0\n";
function lines(text, section) {
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const u = line.trim();
    if (u.startsWith("[")) on = u.toUpperCase() === section;
    else if (on && u && !u.startsWith(";;")) out.push(u.split(/\s+/).join(" "));
  }
  return out;
}
const card = (s, kind, title) => s.groups(kind, null).find((g) => g.title === title);
const set = (s, kind, title, changes) => s.setGroup(kind, null, card(s, kind, title).key, { ...groupValues(card(s, kind, title)), ...changes });

test("groundwater options: the desktop's groups and ranges, process options together, written, reopened, undo", async () => {
  const s = await open(await deck());
  assert.deepEqual(s.groups("gw2d", null).map((g) => g.title), ["Options", "Groundwater time stepping", "Groundwater processes"]);
  assert.deepEqual(s.groups("gwtransport2d", null).map((g) => g.title).length, 2);
  const options = groupValues(card(s, "gw2d", "Options"));
  assert.equal(options.SOIL_CHAR, "RUSSO");
  assert.throws(() => set(s, "gw2d", "Options", { M_LAYERS: 1 }), /σ layers must be at least 2/);
  set(s, "gw2d", "Options", { M_LAYERS: 3, DUNNE: "NO" });
  set(s, "gw2d", "Groundwater time stepping", { GW_CLOCK: "INDEPENDENT", GW_BASE_STEP: "", GW_MAX_STEP: 600 });
  set(s, "gw2d", "Groundwater processes", { LINK_SEEPAGE: "TWO_WAY", WILTING_SUCTION: 10 });
  const tr = s.groups("gwtransport2d", null);
  assert.throws(() => s.setGroup("gwtransport2d", null, tr[0].key, { ...groupValues(tr[0]), UNSAT_TRANSPORT: "LAYERED" }), /needs the SIGMA closure/);
  s.setGroup("gwtransport2d", null, tr[0].key, { ...groupValues(tr[0]), TRANSPORT_AGE: "NO" });
  const out = decoder.decode(s.writeAll()["m.inp"]);
  const opts = lines(out, "[2D_AQUIFER_OPTIONS]");
  for (const row of ["M_LAYERS 3", "DUNNE NO", "GW_CLOCK INDEPENDENT", "LINK_SEEPAGE TWO_WAY"]) assert.ok(opts.includes(row), row + " in " + opts.join(" | "));
  assert.ok(lines(out, "[GW_TRANSPORT_OPTIONS]").includes("TRANSPORT_AGE NO"));
  const t = await open(out);
  assert.deepEqual([groupValues(card(t, "gw2d", "Options")).M_LAYERS, groupValues(card(t, "gw2d", "Groundwater time stepping")).GW_BASE_STEP, groupValues(card(t, "gw2d", "Groundwater processes")).WILTING_SUCTION], [3, "", 10]);
  s.setGroup("gw2d", null, card(s, "gw2d", "Options").key, options); // undo
  assert.deepEqual(groupValues(card(s, "gw2d", "Options")), options);
});

test("aquifer rows, node beds and links: checked, written, reopened, extras kept, undo", async () => {
  const s = await open(await deck());
  const refuse = (name, rows, re) => assert.throws(() => s.setScopedRows(name, rows), re);
  const row = { ks: 0.5, zs: 3, thetaS: 0.4, thetaR: 0.05, alpha: 2, hg0: "", cLoss: "", soil: "", closure: "" };
  refuse("aquifer", [{ scope: "GLOBAL", target: "", values: { ...row, thetaR: 0.5 } }], /residual θr is 0 or more and below θs/);
  refuse("aquifer", [{ scope: "GLOBAL", target: "", values: { ...row, ks: 0 } }], /Ks must be above 0/);
  const before = s.setScopedRows("aquifer", [{ scope: "GLOBAL", target: "", values: row }, { scope: "CELL", target: "1", values: { ...row, soil: "GARDNER", closure: "SIGMA", hg0: 1 } }]);
  assert.deepEqual(before, []);
  // A property the table does not show rides along when the rows are replaced.
  s.solver.groundwater2d.setRowProperty(0, "N", 2.2);
  s.setScopedRows("aquifer", s.scopedRows("aquifer").rows);
  assert.equal(s.solver.groundwater2d.rowProperty(0, "N"), 2.2);
  refuse("nodeBeds", [{ values: { node: "NOPE", cell: "", kc: 0, dc: 0, area: 0, exchange: "YES" } }], /choose the node/);
  refuse("nodeBeds", [{ values: { node: "J1", cell: 99, kc: 0, dc: 0, area: 0, exchange: "YES" } }], /a cell is a number from 1 to/);
  refuse("nodeBeds", [{ values: { node: "J1", cell: "", kc: 0.1, dc: 0, area: 0, exchange: "YES" } }], /a bed with Kc above 0 needs a thickness above 0/);
  s.setScopedRows("nodeBeds", [{ values: { node: "j1", cell: "", kc: 0.1, dc: 0.5, area: 0, exchange: "YES" } }]);
  s.setScopedRows("aquiferLinks", [{ values: { link: "C1", kc: 0, dc: 0, exchange: "YES" } }]);
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.equal(lines(out, "[2D_AQUIFER]").length, 2);
  assert.ok(lines(out, "[2D_AQUIFER_NODE]")[0].startsWith("J1 AUTO"), lines(out, "[2D_AQUIFER_NODE]").join(" | "));
  assert.deepEqual(lines(out, "[2D_AQUIFER_LINKS]").map((r) => r.split(" ")[0]), ["C1"]);
  const t = await open(out);
  const rows = t.scopedRows("aquifer").rows;
  assert.deepEqual([rows[1].values.soil, rows[1].values.closure, rows[1].values.hg0, rows[0].values["x:N"]], ["GARDNER", "SIGMA", 1, 2.2]);
  assert.deepEqual(t.scopedRows("nodeBeds").rows.map((r) => [r.values.node, r.values.cell, r.values.kc]), [["J1", "", 0.1]]);
  s.setScopedRows("aquifer", before); // undo
  assert.deepEqual(s.scopedRows("aquifer").rows, []);
});

test("groundwater transport tables: parameters, sorption (species checked), initial quality; reopened; undo", async () => {
  const s = await open(await deck());
  const p = { rhoS: 2650, cS: 880, lambdaS: 2, aS: 0, alphaL: 1, alphaT: 0.1, dM: 1e-9, dV: 1e-9, geoFlux: 0.065 };
  assert.throws(() => s.setScopedRows("gwParams", [{ scope: "GLOBAL", target: "", values: { ...p, rhoS: -1 } }]), /grain density cannot be negative/);
  s.setScopedRows("gwParams", [{ scope: "GLOBAL", target: "", values: p }]);
  // The engine takes an unknown species and then cannot open the deck it wrote: refused here.
  assert.throws(() => s.setScopedRows("gwSorption", [{ scope: "GLOBAL", target: "", values: { species: "NOPE", kd: 0.5, decay: "" } }]), /choose a species \(TSS\)/);
  const before = s.setScopedRows("gwSorption", [{ scope: "GLOBAL", target: "", values: { species: "tss", kd: 0.5, decay: "" } }]);
  s.setScopedRows("gwInitialQuality", [{ scope: "GLOBAL", target: "", values: { zone: "SAT", species: "TSS", value: 2 } }, { scope: "GLOBAL", target: "", values: { zone: "UNSAT", species: "TSS", value: 3 } }]);
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[GW_SORPTION]"), ["* TSS 0.5 -"]);
  assert.deepEqual(lines(out, "[GW_INITIAL_QUALITY]"), ["* SAT TSS 2", "* UNSAT TSS 3"]);
  const t = await open(out);
  assert.deepEqual(t.scopedRows("gwSorption").rows, [{ scope: "GLOBAL", target: "", values: { species: "TSS", kd: 0.5, decay: "" } }]);
  assert.equal(t.scopedRows("gwParams").rows.length, 1);
  s.setScopedRows("gwSorption", before); // undo
  assert.deepEqual(s.scopedRows("gwSorption").rows, []);
});

test("groundwater species follow the transport switches; initial quality's sign and layer; FILE rows stay the file's (R3c)", async () => {
  const s = await open(await deck());
  s.setReactions("[REACTION_OPTIONS]\nAREA_UNITS M2\n[REACTION_SPECIES]\nBULK X MG\nWALL W UG\n[REACTION_PIPES]\nRATE X -0.1*X\nRATE W 0\n[REACTION_TANKS]\nRATE X 0\n");
  s.solver.options.set("WATER_AGE", "YES");
  const choices = (name) => s.scopedRows(name).columns.find((c) => c.key === "species").choices;
  assert.deepEqual(gwSpecies(s), [{ id: "TSS", units: "mg/L", signed: false, massUnits: "mg/s" }, { id: "X", units: "MG", signed: false, massUnits: "" }, { id: "__WATER_AGE__", units: "s", signed: true, massUnits: "" }]);
  assert.deepEqual([choices("gwSorption"), choices("gwInitialQuality")], [["TSS", "X", "__WATER_AGE__"], ["TSS", "X", "__WATER_AGE__"]]);
  assert.equal(s.scopedRows("gwSorption").columns[0].labels.__WATER_AGE__, "Water age");
  const tr = s.solver.surface2d.groundwater.transport.options;
  tr.set("TRANSPORT_POLLUTANTS", "NO");
  tr.set("TRANSPORT_AGE", "NO");
  assert.deepEqual(gwSpecies(s).map((x) => x.id), ["X"]);
  s.setScopedRows("gwSorption", [{ scope: "GLOBAL", target: "", values: { species: "TSS", kd: 0.5, decay: "" } }]);
  assert.deepEqual(choices("gwSorption"), ["X", "TSS"], "a row's species stays shown");
  tr.set("TRANSPORT_POLLUTANTS", "YES");
  tr.set("TRANSPORT_AGE", "YES");
  tr.set("TRANSPORT_MSX", "NO");
  assert.deepEqual(gwSpecies(s).map((x) => x.id), ["TSS", "__WATER_AGE__"]);
  s.solver.options.set("IGNORE_QUALITY", "YES");
  assert.deepEqual(gwSpecies(s).map((x) => x.id), ["__WATER_AGE__"]);
  s.solver.options.set("IGNORE_QUALITY", "NO");
  // The engine refuses a negative concentration when it resolves the rows; LAYER counts from 1.
  const one = (values) => [{ scope: "GLOBAL", target: "", values }];
  assert.throws(() => s.setScopedRows("gwInitialQuality", one({ zone: "SAT", species: "TSS", value: -1 })), /only water age and temperature may be negative/);
  assert.throws(() => s.setScopedRows("gwInitialQuality", one({ zone: "LAYER 0", species: "TSS", value: 1 })), /choose the zone/);
  s.setScopedRows("gwInitialQuality", one({ zone: "SAT", species: "__WATER_AGE__", value: -3600 }));
  assert.equal(s.scopedRows("gwInitialQuality").rows[0].values.value, -3600);
  // The sources table offers the same species (the desktop's speciesChoices), and a source's own species stays.
  tr.set("TRANSPORT_POLLUTANTS", "NO");
  assert.deepEqual(s.gwSources().species, [["__WATER_AGE__", "Water age"]]);
  s.setGwSources([{ name: "W1", scope: "GLOBAL", target: "", x: "", y: "", flow: 0.01, series: "", scale: 1, terms: [{ species: "tss", kind: "CONC", value: 5, series: "" }] }]);
  assert.deepEqual(s.gwSources().species.map(([v]) => v), ["__WATER_AGE__", "TSS"], "a row's species is still offered");
  tr.set("TRANSPORT_POLLUTANTS", "YES");
  s.setGwSources([]);
  // A FILE reference: its rows are not the table's, stay on save, and the note names them.
  const enc = (t) => new TextEncoder().encode(t);
  const f = new ModelSession(await create());
  f.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": enc((await deck()) + "\n[GW_INITIAL_QUALITY]\nFILE iq.csv\nCELL 2 SAT TSS 7\n"), "iq.csv": enc("element zone species value\nCELL 1 SAT TSS 4\n* UNSAT TSS 1\n") }, anchor: null, split: false });
  const table = f.scopedRows("gwInitialQuality");
  assert.deepEqual(table.rows, [{ scope: "CELL", target: "2", values: { zone: "SAT", species: "TSS", value: 7 } }]);
  assert.match(table.note, / Also seeded from FILE iq\.csv \(2 rows\); edit that file to change them\.$/);
  const kept = f.setScopedRows("gwInitialQuality", [{ scope: "CELL", target: "3", values: { zone: "SAT", species: "TSS", value: 5 } }]);
  assert.deepEqual(f.solver.surface2d.groundwater.transport.initialQuality.map((r) => [r.cell, r.layer, r.value]), [[0, -2, 4], [-1, -2, 1], [2, -1, 5]]);
  const out = decoder.decode(f.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[GW_INITIAL_QUALITY]"), ["FILE iq.csv", "CELL 3 SAT TSS 5"]);
  f.setScopedRows("gwInitialQuality", kept); // undo
  assert.deepEqual(f.scopedRows("gwInitialQuality").rows, table.rows);
  assert.equal(s.scopedRows("gwInitialQuality").note, "The aquifer's water at the start ([GW_INITIAL_QUALITY]): saturated (SAT) or unsaturated (UNSAT) zone, in the species' units (water age in seconds, temperature in °C).", "no FILE: the note alone");
});

test("groundwater sources: the desktop's checks, written, reopened (a point in its nearest cell), undo, map markers (E3d-8)", async () => {
  const s = await open((await deck()) + "\n[2D_AQUIFER]\n* 0.5 3 0.4 0.05 2\n");
  const data = s.gwSources();
  assert.deepEqual([data.rows, data.series, data.tags, data.cells], [[], ["RAIN_TS", "TIDAL_TS"], ["vault"], 8]);
  assert.deepEqual(data.species.map(([v]) => v), ["TSS"]);
  const ok = { name: "Well1", scope: "CELL", target: "3", x: "", y: "", flow: 0.01, series: "", scale: 2, terms: [{ species: "tss", kind: "CONC", value: 10, series: "" }] };
  const refuse = (rows, re) => assert.throws(() => s.setGwSources(rows), re);
  refuse([{ ...ok, name: "a b" }], /a name has no spaces, quotes/);
  refuse([ok, { ...ok, name: "WELL1" }], /Source WELL1 is named twice/);
  refuse([{ ...ok, target: "9" }], /a cell is a number from 1 to 8/);
  refuse([{ ...ok, scope: "TAG", target: "nope" }], /no cell has the tag nope \(tags: vault\)/);
  refuse([{ ...ok, scope: "TAG", target: "VAULT" }], /no cell has the tag VAULT \(tags: vault\)/); // the engine compares tags exactly
  refuse([{ ...ok, scope: "XY", x: "", y: 3 }], /enter the point's x and y/);
  refuse([{ ...ok, series: "NOPE" }], /no time series NOPE/);
  refuse([{ ...ok, flow: "" }], /enter the flow \(m³\/s\) or choose a time series/);
  refuse([{ ...ok, scale: -1 }], /the scale is 0 or more/);
  refuse([{ ...ok, terms: [{ species: "Cu", kind: "CONC", value: 1, series: "" }] }], /term 1: choose a species \(TSS\)/);
  refuse([{ ...ok, terms: [{ ...ok.terms[0], value: -1 }] }], /term 1: the value is 0 or more/);
  refuse([{ ...ok, terms: [ok.terms[0], { ...ok.terms[0], kind: "MASS" }] }], /term 2: TSS has a term already/);
  assert.deepEqual(s.gwSources().rows, [], "a refusal writes nothing");
  const rows = [
    ok,
    { name: "Bank", scope: "TAG", target: "vault", x: "", y: "", flow: -0.002, series: "", scale: "", terms: [{ species: "TSS", kind: "MASS", value: "", series: "rain_ts" }] },
    { name: "Spread", scope: "GLOBAL", target: "", x: "", y: "", flow: "", series: "RAIN_TS", scale: 1, terms: [] },
    { name: "Pt", scope: "XY", target: "", x: 15, y: 12, flow: 0.005, series: "", scale: 1, terms: [] },
  ];
  const before = s.setGwSources(rows);
  assert.deepEqual(before, []);
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[GW_SOURCES]").map((l) => l.replace(/0\.0050000000000000001/, "0.005")), ["Well1 CELL 3 FLOW 0.01 SCALE 2 TSS CONC 10", "Bank TAG vault FLOW -0.002 TSS MASS RAIN_TS", "Spread * FLOW RAIN_TS", "Pt XY 15 12 FLOW 0.005"], "names and series as the model spells them");
  const t = await open(out);
  const back = t.gwSources().rows;
  assert.deepEqual(back.map((r) => [r.name, r.scope, r.target, r.scale, r.series]), [["Well1", "CELL", "3", 2, ""], ["Bank", "TAG", "vault", 1, ""], ["Spread", "GLOBAL", "", 1, "RAIN_TS"], ["Pt", "XY", "", 1, ""]]);
  assert.deepEqual(back[1].terms, [{ species: "TSS", kind: "MASS", value: "", series: "RAIN_TS" }]);
  assert.deepEqual([back[3].x, back[3].y, back[3].cell], [15, 12, 7], "the point lands in its nearest cell (7, numbered from 1)");
  // Undo puts the sources there were back.
  s.setGwSources(before);
  assert.deepEqual(s.gwSources().rows, []);
  // The map draws a point source at its point and a cell source at its cell; all-cells and tag sources not.
  assert.deepEqual(sketch(out).gwSources, [{ name: "Well1", cell: 2 }, { name: "Pt", x: 15, y: 12 }]);
});
