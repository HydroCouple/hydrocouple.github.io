// Heat configuration (interaction phase H1): the desktop's Heat Configuration cards and tables over the
// engine's heat API — written in one transaction, the heat component registered as <model>.heat on the
// first change, saved with the deck (writeAll) and reopened; the desktop's checks before the engine's
// refusals; undo of the first change takes the registration back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groupValues } from "../properties.mjs";
import { HEAT } from "../heat.mjs";

const decoder = new TextDecoder(),
  encoder = new TextEncoder();
async function open(name, inputs) {
  const session = new ModelSession(await create());
  session.open({ name, entry: name, inputs, anchor: null, split: false });
  return session;
}
const example1 = async (heat) => {
  const deck = await readFile(new URL("fixtures/example1.inp", import.meta.url));
  const inputs = { "example1.inp": new Uint8Array(deck) };
  if (heat) {
    inputs["example1.inp"] = encoder.encode(decoder.decode(deck) + '\n[PROCESS_COMPONENTS]\norg.hydrocouple.openswmm.heat config="example1.heat"\n');
    inputs["example1.heat"] = encoder.encode(heat);
  }
  return open("example1.inp", inputs);
};
const coupled = async () => open("coupled.inp", { "coupled.inp": new Uint8Array(await readFile(new URL("../examples/coupled.inp", import.meta.url))) });
const card = (s, title) => s.groups("heat", null).find((g) => g.title === title);
const set = (s, title, changes) => s.setGroup("heat", null, card(s, title).key, { ...groupValues(card(s, title)), ...changes });
const value = (g, name) => g.fields.find((f) => f.name === name).value;
const heatFile = (files) => decoder.decode(files["example1.heat"] ?? files["coupled.heat"] ?? new Uint8Array());
const registered = (s) => [...s.solver.processComponents].filter((c) => c.id === HEAT).map((c) => c.config);

test("heat cards: the desktop's tabs, written on the first change into <model>.heat, saved and reopened", async () => {
  const s = await example1();
  assert.deepEqual(s.groups("heat", null).map((g) => g.title), ["Heat transport", "Sources", "Fluxes", "Radiative", "Solar", "Cloud", "Channel bed and ground"]);
  assert.match(card(s, "Heat transport").note, /Heat transport is off/);
  assert.match(card(s, "Heat transport").note, /registers the heat component with example1\.heat/);
  // HEAT_TRANSPORT alone is a deck option: no component yet.
  set(s, "Heat transport", { enabled: "YES" });
  assert.equal(s.solver.options.get("HEAT_TRANSPORT"), "YES");
  assert.deepEqual(registered(s), []);
  // The first heat setting registers the component.
  const after = set(s, "Sources", { "set:DWF": "YES", "t:DWF": 15, "set:INITIAL_STATE": "YES", "t:INITIAL_STATE": 12 });
  assert.equal(value(after, "set:DWF"), "YES");
  assert.deepEqual(registered(s), ["example1.heat"]);
  set(s, "Fluxes", { SURFACE_EXCHANGE: "YES", RADIATIVE_EXCHANGE: "YES", dry: "1" });
  set(s, "Solar", { site: "YES", LATITUDE: 41.7, LONGITUDE: -111.8, TIMEZONE: -7 });
  set(s, "Radiative", { mode: "COMPUTED", ALBEDO: 0.08, SKY_VIEW: 0.9, lcSet: "YES", lc: 15 });
  set(s, "Cloud", { on: "YES", from: "CONSTANT", fraction: 0.4 });
  set(s, "Channel bed and ground", { BED_THICKNESS: 0.3, groundSet: "YES", groundFrom: "CONSTANT", ground: 10, initSet: "YES", init: 11, MESH_POROSITY: 0.35, GROUND_SOURCE: "1" });
  const files = s.writeAll();
  assert.deepEqual(Object.keys(files).sort(), ["example1.heat", "example1.inp"]);
  assert.match(decoder.decode(files["example1.inp"]), /org\.hydrocouple\.openswmm\.heat\s+config="example1\.heat"/);
  const text = heatFile(files);
  for (const line of ["DWF GLOBAL 15", "INITIAL_STATE GLOBAL 12", "SURFACE_EXCHANGE ON", "RADIATIVE_EXCHANGE ON", "DRY_ELEMENT_TEMPERATURE AIR", "SHORTWAVE GLOBAL COMPUTED", "ALBEDO GLOBAL 0.08", "SKY_VIEW GLOBAL 0.9", "LANDCOVER_TEMPERATURE GLOBAL 15", "LATITUDE GLOBAL 41.7", "TIMEZONE GLOBAL -7", "FRACTION GLOBAL 0.4", "BED_THICKNESS GLOBAL 0.3", "GROUND_TEMPERATURE GLOBAL 10", "INITIAL_TEMPERATURE GLOBAL 11", "MESH_POROSITY GLOBAL 0.35", "GROUND_SOURCE GLOBAL MESH_CONTACTS"])
    assert.ok(text.split("\n").some((l) => l.trim().split(/\s+/).join(" ") === line), line + " in\n" + text);
  // An untouched default writes nothing: no elevation, no rainfall row.
  assert.doesNotMatch(text, /ELEVATION|RAINFALL/);
  const r = await open("example1.inp", files);
  assert.equal(value(card(r, "Sources"), "t:DWF"), 15);
  assert.equal(value(card(r, "Radiative"), "mode"), "COMPUTED");
  assert.equal(value(card(r, "Radiative"), "lc"), 15);
  assert.equal(value(card(r, "Solar"), "site"), "YES");
  assert.equal(value(card(r, "Channel bed and ground"), "GROUND_SOURCE"), "1");
  assert.equal(value(card(r, "Channel bed and ground"), "initSet"), "YES");
  assert.equal(value(card(r, "Fluxes"), "dry"), "1");
});

test("heat cards: the desktop's checks before the engine's refusals; a refused card changes nothing", async () => {
  const s = await example1();
  assert.throws(() => set(s, "Radiative", { mode: "COMPUTED" }), /needs the site/);
  assert.throws(() => set(s, "Radiative", { mode: "CONSTANT", shortwave: 1600 }), /between 0 and 1500/);
  assert.throws(() => set(s, "Sources", { "set:GW": "YES", "t:GW": 120 }), /between -50 and 100/);
  assert.throws(() => set(s, "Solar", { site: "YES", LATITUDE: 95, LONGITUDE: 0 }), /Latitude.*between -90 and 90/);
  assert.throws(() => set(s, "Cloud", { on: "YES", from: "TIMESERIES", series: "" }), /cloud fraction time series/);
  assert.throws(() => set(s, "Channel bed and ground", { THERMAL_DIFFUSIVITY: 0 }), /more than 0/);
  assert.deepEqual(registered(s), [], "nothing refused registers the component");
  // The site cannot go while the shortwave is computed from it.
  set(s, "Solar", { site: "YES", LATITUDE: 40, LONGITUDE: -110 });
  set(s, "Radiative", { mode: "COMPUTED" });
  assert.throws(() => set(s, "Solar", { site: "NO" }), /choose a constant or a time series/);
  assert.equal(value(card(s, "Solar"), "site"), "YES");
});

test("heat cards: shortwave and cloud series switch back to constants; ground series", async () => {
  const s = await example1();
  const ts = s.timeseriesIds()[0];
  set(s, "Radiative", { mode: "TIMESERIES", swSeries: ts });
  assert.equal(s.solver.heat.shortwaveTimeseries, ts);
  set(s, "Radiative", { mode: "CONSTANT", shortwave: 300 });
  assert.equal(value(card(s, "Radiative"), "mode"), "CONSTANT");
  assert.equal(value(card(s, "Radiative"), "shortwave"), 300);
  set(s, "Cloud", { on: "YES", from: "TIMESERIES", series: ts });
  assert.equal(value(card(s, "Cloud"), "from"), "TIMESERIES");
  set(s, "Cloud", { from: "CONSTANT", fraction: 0.25 });
  assert.equal(value(card(s, "Cloud"), "from"), "CONSTANT", "the series is unbound");
  assert.equal(value(card(s, "Cloud"), "fraction"), 0.25);
  set(s, "Cloud", { on: "NO" });
  assert.equal(value(card(s, "Cloud"), "on"), "NO");
  set(s, "Channel bed and ground", { groundSet: "YES", groundFrom: "TIMESERIES", groundSeries: ts });
  assert.match(heatFile(s.writeAll()), new RegExp("GROUND_TEMPERATURE GLOBAL TIMESERIES " + ts));
  set(s, "Channel bed and ground", { groundSet: "NO" });
  assert.equal(value(card(s, "Channel bed and ground"), "groundSet"), "NO");
});

test("heat cards: an existing heat file is read; undo of the first change takes the registration back", async () => {
  const s = await example1("[HEAT_SOURCES]\nEXTERNAL_INFLOW GLOBAL 18\n\n[HEAT_FLUXES]\nSURFACE_EXCHANGE ON\n\n[RADIATIVE_FLUXES]\nALBEDO GLOBAL 0.08\n");
  assert.equal(value(card(s, "Sources"), "t:EXTERNAL_INFLOW"), 18);
  assert.equal(value(card(s, "Fluxes"), "SURFACE_EXCHANGE"), "YES");
  assert.equal(value(card(s, "Radiative"), "ALBEDO"), 0.08);
  assert.match(card(s, "Heat transport").note, /saved in example1\.heat/);
  // A model without the component: the card's undo values say so, and undo removes it again.
  const t = await example1();
  const before = card(t, "Fluxes");
  assert.equal(before.restore.registered, false);
  set(t, "Fluxes", { SEDIMENT_EXCHANGE: "YES" });
  assert.deepEqual(registered(t), ["example1.heat"]);
  t.setGroup("heat", null, "fluxes", { restore: before.restore });
  assert.deepEqual(registered(t), []);
  assert.equal(value(card(t, "Fluxes"), "SEDIMENT_EXCHANGE"), "NO");
  assert.deepEqual(Object.keys(t.writeAll()), ["example1.inp"]);
});

test("heat tables: source overrides and spatial properties, the desktop's rules, saved and reopened", async () => {
  const s = await coupled();
  const node = s.solver.nodes.ids[0],
    link = s.solver.links.ids[0];
  assert.deepEqual(s.scopedRows("heatSourceOverrides").rows, []);
  assert.throws(() => s.setScopedRows("heatSourceOverrides", [{ values: { source: "GW", node, value: 15 } }]), /dry weather flow or external inflow/);
  assert.throws(() => s.setScopedRows("heatSourceOverrides", [{ values: { source: "DWF", node, value: 15 } }, { values: { source: "DWF", node: node.toLowerCase(), value: 16 } }]), /repeats/);
  s.setScopedRows("heatSourceOverrides", [{ values: { source: "DWF", node, value: 15 } }]);
  assert.deepEqual(s.scopedRows("heatSourceOverrides").rows, [{ values: { source: "DWF", node, value: 15 } }]);
  const spatial = (rows) => s.setScopedRows("heatSpatial", rows.map((values) => ({ values })));
  assert.throws(() => spatial([{ property: "BED_THICKNESS", scope: "NODE", element: node, value: 0.3 }]), /cannot target nodes/);
  assert.throws(() => spatial([{ property: "GROUND_SOURCE", scope: "CELL2D", element: "1", value: 1 }]), /link or a network tag only/);
  assert.throws(() => spatial([{ property: "ALBEDO", scope: "CELL2D", element: "0", value: 0.2 }]), /number from 1 to 8/);
  assert.throws(() => spatial([{ property: "ALBEDO", scope: "TAG", element: "nosuch", value: 0.2 }]), /tagged nosuch/);
  assert.throws(() => spatial([{ property: "ALBEDO", scope: "MESH_TAG", element: "VAULT", value: 0.1 }]), /no 2D cell is tagged VAULT/, "the engine compares tags exactly");
  assert.throws(() => spatial([{ property: "SKY_VIEW", scope: "NODE", element: node, value: 1.5 }]), /between 0 and 1/);
  assert.throws(() => spatial([{ property: "GROUND_SOURCE", scope: "LINK", element: link, value: 0.5 }]), /0 \(prescribed\) or 1/);
  const rows = [
    { property: "SKY_VIEW", scope: "NODE", element: node.toLowerCase(), value: 0.4 },
    { property: "BED_THICKNESS", scope: "LINK", element: link, value: 0.3 },
    { property: "ALBEDO", scope: "CELL2D", element: "2", value: 0.2 },
    { property: "ALBEDO", scope: "MESH_TAG", element: "vault", value: 0.1 },
  ];
  const before = spatial(rows);
  assert.deepEqual(before, []);
  assert.deepEqual(s.scopedRows("heatSpatial").rows.map((r) => r.values.element), [node, link, "2", "vault"], "the model's spelling");
  const text = heatFile(s.writeAll());
  for (const line of ["DWF NODE " + node + " 15", "SKY_VIEW NODE " + node + " 0.4", "BED_THICKNESS LINK " + link + " 0.3", "ALBEDO CELL2D 2 0.2", "ALBEDO MESH_TAG vault 0.1"]) assert.ok(text.includes(line), line + " in\n" + text);
  const r = await open("coupled.inp", s.writeAll());
  assert.equal(r.scopedRows("heatSpatial").rows.length, 4);
  assert.equal(r.solver.heat.effectiveElement("ALBEDO", "CELL2D", "2").value, 0.2);
  // Undo puts the rows back.
  s.setScopedRows("heatSpatial", before);
  assert.deepEqual(s.scopedRows("heatSpatial").rows, []);
});

test("per-object heat (H2): a node's and a conduit's own thermal properties on their cards and among the model attributes", async () => {
  const s = await example1();
  const heatOf = (kind, id) => s.groups(kind, id).find((g) => g.key === "heat");
  assert.equal(heatOf("node", "J1"), undefined, "no heat in the model: no group");
  assert.equal(s.attributeFields("junctions").some((f) => f.heat), false);
  set(s, "Heat transport", { enabled: "YES" });
  set(s, "Radiative", { ALBEDO: 0.08 });
  const node = heatOf("node", "J1");
  assert.deepEqual(node.fields.map((f) => f.name), ["ALBEDO", "SHADE_FACTOR", "SKY_VIEW", "EMISS_WATER", "EMISS_LANDCOVER", "LANDCOVER_TEMPERATURE"]);
  assert.deepEqual(node.fields.map((f) => [f.value, f.placeholder]).slice(0, 3), [["", "0.08 (model-wide)"], ["", "0 (model-wide)"], ["", "1 (model-wide)"]]);
  assert.equal(node.fields.at(-1).placeholder, "air temperature");
  const link = s.solver.links.ids[0];
  assert.equal(heatOf("link", link).fields.length, 14, "a conduit takes the radiative and bed properties");
  // Its own value: a Spatial properties row; checked as the table checks it.
  assert.throws(() => s.setGroup("node", "J1", "heat", { ...groupValues(node), SKY_VIEW: 1.5 }), /This node: Sky view is between 0 and 1/);
  const after = s.setGroup("node", "J1", "heat", { ...groupValues(node), SKY_VIEW: 0.4 });
  assert.equal(after.fields.find((f) => f.name === "SKY_VIEW").value, 0.4);
  s.setGroup("link", link, "heat", { ...groupValues(heatOf("link", link)), BED_THICKNESS: 0.3, ALBEDO: 0.1 });
  assert.deepEqual(
    s.scopedRows("heatSpatial").rows.map((r) => Object.values(r.values).join(" ")),
    ["SKY_VIEW NODE J1 0.4", "ALBEDO LINK " + link + " 0.1", "BED_THICKNESS LINK " + link + " 0.3"],
  );
  // The model attributes: effective values, the object's own or inherited.
  const fields = s.attributeFields("junctions").filter((f) => f.heat);
  assert.deepEqual(fields.map((f) => f.name), ["heat_albedo", "heat_shade", "heat_sky_view", "heat_emiss_water", "heat_emiss_landcover", "heat_landcover_temperature"]);
  assert.deepEqual(s.attributeValues("junctions", "heat_sky_view", ["J1", "J2"]), [0.4, 1]);
  assert.deepEqual(s.attributeValues("junctions", "heat_landcover_temperature", ["J1"]), [null], "air temperature: no number");
  assert.equal(s.attributeFields("conduits").filter((f) => f.heat).length, 14);
  assert.deepEqual(s.attributeValues("conduits", "heat_bed_thickness", [link]), [0.3]);
  // Blank again inherits; undo puts the rows back.
  const shown = heatOf("node", "J1");
  s.setGroup("node", "J1", "heat", { ...groupValues(shown), SKY_VIEW: "" });
  assert.equal(heatOf("node", "J1").fields.find((f) => f.name === "SKY_VIEW").value, "");
  assert.equal(s.scopedRows("heatSpatial").rows.length, 2);
  s.setGroup("node", "J1", "heat", { restore: shown.restore });
  assert.equal(s.scopedRows("heatSpatial").rows.length, 3);
  assert.match(heatFile(s.writeAll()), /SKY_VIEW NODE J1 0\.4/);
});

/** Hourly meteorology (MM/DD/YYYY HH:00, °C, %, m/s, W/m², W/m²) from `first` for `hours` hours. */
const metFile = (first, hours) =>
  encoder.encode(
    Array.from({ length: hours }, (_, h) => {
      const d = new Date(first + h * 3600e3),
        p = (n) => String(n).padStart(2, "0");
      return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:00 ${5 + (h % 10)} 70 2.5 ${h % 24 > 6 && h % 24 < 18 ? 400 : 0} 300`;
    }).join("\n") + "\n",
  );

test("climate humidity and radiation (H3): the desktop's ranges, the shared site and cloud, saved in the deck and the heat file", async () => {
  const deck = await readFile(new URL("fixtures/example1.inp", import.meta.url));
  const start = Date.UTC(1997, 11, 31);
  const s = await open("example1.inp", { "example1.inp": new Uint8Array(deck), "example1.met": metFile(start, 60), "short.met": metFile(start, 20) });
  const before = s.climate();
  assert.deepEqual(before.humidity, { variable: "RELATIVE", type: "CONSTANT", monthly: Array(12).fill(50), series: "" });
  assert.equal(before.radiation.site, false);
  assert.equal(before.radiation.cloud.mode, "DEFAULT");
  const ts = s.timeseriesIds()[0];
  const save = (changes) => s.setClimate({ ...s.climate(), ...changes });
  const radiation = (changes) => save({ radiation: { ...s.climate().radiation, ...changes } });
  // Humidity: a percentage or a dew point, as the desktop's ranges (the engine takes 150 %).
  assert.throws(() => save({ humidity: { variable: "RELATIVE", type: "CONSTANT", monthly: [150], series: "" } }), /relative humidity between 0 and 100/);
  save({ humidity: { variable: "RELATIVE", type: "MONTHLY", monthly: [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71], series: "" } });
  assert.match(decoder.decode(s.writeAll()["example1.inp"]), /HUMIDITY\s+MONTHLY 60 61 62 63 64 65 66 67 68 69 70 71/);
  save({ humidity: { variable: "DEWPOINT", type: "TIMESERIES", monthly: [], series: ts } });
  assert.deepEqual([s.climate().humidity.variable, s.climate().humidity.type, s.climate().humidity.series], ["DEWPOINT", "TIMESERIES", ts]);
  // Radiation: the site, the sources and a meteorology file that must cover the run.
  assert.throws(() => radiation({ site: true, latitude: 95, longitude: 0, timezone: 0, elevation: 0 }), /Site latitude: between -90 and 90/);
  assert.throws(() => radiation({ longwave: "TIMESERIES", longwaveSeries: "" }), /Longwave radiation: choose a time series/);
  assert.throws(() => radiation({ shortwave: "FILE" }), /needs the meteorology file/);
  assert.throws(() => radiation({ metFile: "short.met" }), /Hourly meteorology: .*does not cover/);
  assert.throws(() => radiation({ metFile: "nosuch.met" }), /Hourly meteorology: Cannot open/);
  assert.deepEqual([...s.solver.processComponents].map((c) => c.id), [], "a refused save changes nothing");
  radiation({ site: true, latitude: 41.7, longitude: -111.8, timezone: -7, elevation: 1380, shortwave: "COMPUTED", longwave: "TIMESERIES", longwaveSeries: ts, metFile: "example1.met" });
  let files = s.writeAll();
  const rows = decoder.decode(files["example1.inp"]);
  for (const line of [/SITE 41\.7\d* -111\.8 -7 1380/, /SHORTWAVE COMPUTED/, new RegExp("LONGWAVE TIMESERIES " + ts), /MET_FILE "?example1\.met"?/]) assert.match(rows, line);
  assert.equal(files["example1.heat"], undefined, "the site and sources live in the deck");
  // The shared site is the heat model's too.
  assert.equal(value(card(s, "Solar"), "site"), "YES");
  // The shared cloud is the heat [CLOUD_COVER]: saved in the heat file, registered for it.
  radiation({ cloud: { ...s.climate().radiation.cloud, mode: "CONSTANT", fraction: 0.3 } });
  assert.deepEqual(registered(s), ["example1.heat"]);
  files = s.writeAll();
  assert.match(decoder.decode(files["example1.heat"]), /FRACTION GLOBAL 0\.3/);
  assert.deepEqual([value(card(s, "Cloud"), "on"), value(card(s, "Cloud"), "fraction")], ["YES", 0.3]);
  // The heat card's change is the climate's too.
  set(s, "Cloud", { from: "TIMESERIES", series: ts });
  assert.deepEqual([s.climate().radiation.cloud.mode, s.climate().radiation.cloud.series], ["TIMESERIES", ts]);
  // Reopened from the written files.
  const r = await open("example1.inp", { ...s.writeAll(), "example1.met": metFile(start, 60) });
  const back = r.climate();
  assert.deepEqual([back.humidity.variable, back.humidity.series, back.radiation.site, back.radiation.longwave, back.radiation.metFile, back.radiation.cloud.mode], ["DEWPOINT", ts, true, "TIMESERIES", "example1.met", "TIMESERIES"]);
  // Undo: the climate as it was (the cloud cleared again).
  s.setClimate(before, true);
  const now = s.climate();
  assert.deepEqual([now.humidity, now.radiation.site, now.radiation.shortwave, now.radiation.metFile, now.radiation.cloud.mode], [before.humidity, false, "", "", "DEFAULT"]);
  assert.deepEqual(registered(s), [], "the save registered the heat file; its undo takes the registration back");
  assert.deepEqual(Object.keys(s.writeAll()), ["example1.inp"]);
});

test("heat results (H4): temperature named and in °C, the 2D heat fields labeled, the heat budgets per term and summed over a region", async () => {
  const { simulate } = await import("../simulation.mjs");
  const { readSurface, readSeries } = await import("../series.mjs");
  const { speciesLabel, speciesUnits } = await import("../result-tables.mjs");
  const { Output2DReader } = await import("../vendor/engine/index.js");
  assert.deepEqual([speciesLabel("__TEMPERATURE__"), speciesUnits("__TEMPERATURE__", "degC"), speciesLabel("__WATER_AGE__"), speciesUnits("__WATER_AGE__", "h"), speciesLabel("TSS"), speciesUnits("TSS", "mg/L")], ["Temperature", "°C", "Water age", "h", "TSS", "mg/L"]);
  // The coupled example with heat on the mesh: rain at 12 °C, surface and radiative exchange, a local bed.
  let deck = decoder.decode(await readFile(new URL("../examples/coupled.inp", import.meta.url)));
  deck = deck.replace(/^\[OPTIONS\]\n/m, "[OPTIONS]\nHEAT_TRANSPORT       YES\n");
  deck = deck.replace(/^\[2D_OPTIONS\]\n/m, "[2D_OPTIONS]\nTRANSPORT_TEMPERATURE YES\nHEAT_MODEL COUPLED\nBED_HEAT_MODEL LOCAL_STORAGE\nREPORT_2D_VARIABLES DEFAULT,HEAT\n");
  deck = deck.replace(/^\[TIMESERIES\]\n/m, "[TEMPERATURE]\nTIMESERIES AIRT\n\n[TIMESERIES]\nAIRT 01/01/2024 00:00 10\nAIRT 01/01/2024 06:00 22\n");
  deck += '\n[PROCESS_COMPONENTS]\norg.hydrocouple.openswmm.heat config="coupled.heat"\n';
  const heat = "[HEAT_SOURCES]\nRAINFALL GLOBAL 12\nINITIAL_STATE GLOBAL 15\n\n[HEAT_FLUXES]\nSURFACE_EXCHANGE ON\nRADIATIVE_EXCHANGE ON\n\n[RADIATIVE_FLUXES]\nSHORTWAVE GLOBAL 300\n";
  const run = await simulate(await create(), { name: "coupled.inp", entry: "coupled.inp", inputs: { "coupled.inp": encoder.encode(deck), "coupled.heat": encoder.encode(heat) }, anchor: null, split: false });
  const h5 = run.files["2d_complete_example.h5"];
  const all = [...Array(8).keys()];
  const r = readSurface(await create(), h5, [
    { key: "sum", type: "regions", variable: "heatbudget:mesh_heat_budget:radiation_j", regions: [all, [3]], aggregate: "sum" },
    { key: "t", type: "cells", variable: "water_temperature", cells: all },
  ]);
  const find = (v) => r.variables.find(([x]) => x === v);
  assert.deepEqual(r.variables.slice(0, 3).map(([v]) => v), ["depth", "head", "speed"], "depth, water surface and speed first");
  assert.deepEqual(find("water_temperature"), ["water_temperature", "Overland water temperature", "°C"]);
  assert.deepEqual(find("bed_heat_capacity"), ["bed_heat_capacity", "Mesh bed heat capacity", "J/K"]);
  const temperature = r.variables.find(([, l]) => l === "Temperature");
  assert.deepEqual(temperature.slice(1), ["Temperature", "°C", false], "a species row, no concentration and no mass");
  const budget = r.variables.filter(([v]) => v.startsWith("heatbudget:mesh_heat_budget:"));
  assert.deepEqual(
    budget.map(([, l, u]) => l + " " + u),
    ["radiation_j", "sensible_j", "latent_j", "deep_boundary_j", "water_to_bed_j", "water_thermal_increment_j"].map((t) => "Surface heat budget — " + t + ", cumulative J"),
  );
  // A region's sum of a term is the cells' values of that term in the file.
  const module = await create();
  module.FS.writeFile("/h.h5", h5);
  const file = new Output2DReader(module, "/h.h5");
  const periods = r.seconds.length,
    last = file.read("/mesh_heat_budget", [periods - 1]).data;
  file.close();
  const cell = (c) => last[c * 6];
  const sums = r.results[0].values.slice((periods - 1) * 2);
  assert.ok(Math.abs(sums[0] - all.reduce((t, c) => t + cell(c), 0)) <= 1e-6 * Math.abs(sums[0]), "all cells: " + sums[0]);
  assert.ok(Math.abs(sums[1] - cell(3)) <= 1e-6 * Math.abs(cell(3)), "cell 3");
  assert.ok(Math.abs(sums[0]) > 0, "radiation received");
  // H5a: the run saved its heat process overview beside the output: the mesh domain active, and its
  // cumulative radiation receipt is the budget file's domain total at the end of the run.
  const overview = JSON.parse(decoder.decode(run.files["run/model.out.heat.json"]));
  assert.equal(overview.format, "openswmm-heat-overview");
  assert.deepEqual([overview.mesh.initialized, overview.mesh.surfaceActive, overview.mesh.radiativeActive, overview.mesh.bedActive], [true, true, true, true]);
  const radiation = overview.receipts.find(([name]) => name === "mesh radiation")[1],
    domain = all.reduce((t, c) => t + cell(c), 0);
  assert.ok(Math.abs(radiation - domain) <= 1e-6 * Math.abs(domain), "receipt " + radiation + " vs the file's " + domain);
  const { overviewLines } = await import("../heat.mjs");
  const lines = overviewLines(overview, overview);
  assert.ok(lines.includes("2D surface heat: active; radiation: active; bed: active (local bed storage)."), lines.join("\n"));
  assert.ok(lines.some((l) => /^Measured cumulative signed receipts since initialization \(SI joules\): mesh atmosphere -?[\d.e+]+ J; mesh radiation /.test(l)), lines.join("\n"));
  // The network's temperature: the binary output's reserved column.
  const out = readSeries(await create(), run.files["run/model.out"], [{ kind: "node", id: "J1", variable: "POLLUT:0" }]);
  assert.deepEqual([out.pollutants, out.pollutantUnits], [["__TEMPERATURE__"], ["degC"]]);
});

test("heat process overview (H5a): the desktop's saved-state lines; a run without heat saves no overview", async () => {
  const { simulate } = await import("../simulation.mjs");
  const { overviewLines } = await import("../heat.mjs");
  const s = await example1();
  const saved = s.heatOverview();
  const lines = overviewLines(saved, null);
  assert.deepEqual(lines.slice(0, 6), [
    "Saved network and lumped temperature transport: off.",
    "Temperature transport is off; pollutant, reaction, MSX and water-age settings remain independent.",
    "Water-surface heat exchange: saved off.",
    "Radiation: saved off.",
    "LID layer heat transfer: saved off.",
    "1D channel-bed exchange: saved off.",
  ]);
  assert.equal(lines.at(-1), "Runtime activation and energy receipts are not available until the model is initialized: a run saves them.");
  // A module saved on while heat is off is inactive for the network.
  set(s, "Fluxes", { SURFACE_EXCHANGE: "YES" });
  assert.ok(overviewLines(s.heatOverview(), null).includes("Water-surface heat exchange: saved on; inactive for network and lumped domains."));
  const deck = await readFile(new URL("fixtures/example1.inp", import.meta.url));
  const run = await simulate(await create(), { name: "example1.inp", entry: "example1.inp", inputs: { "example1.inp": new Uint8Array(deck) }, anchor: null, split: false });
  assert.equal(Object.keys(run.files).some((p) => p.endsWith(".heat.json")), false);
});
