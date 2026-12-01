// The hot-start inspector (interaction phase O4), as the desktop's (hotstartdocument.cpp, hotstartinspectordialog.cpp):
// a hot-start file the engine writes ([FILES] SAVE HOTSTART in a run, OpenSWMM or SWMM 5 format, or HotStart.saveFrom
// mid-run) read against the open model in the editing session holds the engine's state at that time: the window's
// fields, its notice and its node, link and subcatchment tables in the model's units, as the desktop shows them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { HotStart, Solver } from "../vendor/engine/index.js";
import { ModelSession } from "../model.mjs";
import { simulate } from "../simulation.mjs";
import { readHotStart, hotStartKind, hotStartUnits, hotStartInfo, hotStartNotice, hotStartTable, g10 } from "../hotstart.mjs";

const encoder = new TextEncoder();
const network = () => readFile(new URL("../examples/network.inp", import.meta.url), "utf8");
const project = (text) => ({ name: "m", entry: "m.inp", inputs: { "m.inp": encoder.encode(text) }, anchor: null, split: false });
async function session(text) {
  const s = new ModelSession(await create());
  s.open(project(text));
  return s;
}
/** A hot start a run saves at its end ([FILES] SAVE HOTSTART, through the page's run). */
async function saved(text, format) {
  const r = await simulate(await create(), project(text + '\n[FILES]\nSAVE HOTSTART "m.hsf" ' + format + "\n"));
  return r.files["m.hsf"];
}
/**
 * The engine's state (in the model's units) when a run of `text` ends, or at the first step at or past `at` seconds,
 * where the engine saves a hot start (HotStart.saveFrom) too.
 */
async function engineState(text, at = Infinity) {
  const mod = await create();
  mod.FS.writeFile("/m.inp", text);
  const s = new Solver(mod);
  s.open("/m.inp", "/m.rpt", "/m.out");
  s.initialize();
  s.start(true);
  for (let t = s.step(); t && t < at; t = s.step());
  const species = Array.from({ length: s.pollutants.length }, (_, k) => k);
  const state = {
    nodes: s.nodes.ids.map((id) => {
      const n = s.nodes.get(id);
      return { id, depth: n.depth, head: n.head, volume: n.volume, quality: species.map((k) => n.quality(k)) };
    }),
    links: s.links.ids.map((id) => {
      const l = s.links.get(id);
      return { id, flow: l.flow, depth: l.depth, volume: l.volume };
    }),
    subcatchments: s.subcatchments.ids.map((id) => ({ id, runoff: s.subcatchments.get(id).runoff })),
  };
  let file = null;
  if (at !== Infinity) {
    HotStart.saveFrom(s, "/at.hsf");
    file = mod.FS.readFile("/at.hsf");
  }
  s.end();
  return { state, file };
}

test("a hot start a run saves (OpenSWMM): the window's fields, notice and tables hold the engine's state at the end", async () => {
  const text = await network(),
    bytes = await saved(text, "NATIVE");
  assert.equal(hotStartKind(bytes), "native");
  const doc = (await session(text)).inspectHotStart("m.hsf", bytes);
  const { state } = await engineState(text);
  // The records, in the file's units (ft, ft³, cfs: this model's own): the engine's values, exactly.
  assert.deepEqual(doc.nodes.map((r) => [r.id, r.depth, r.head, r.volume, r.inModel]), state.nodes.map((n) => [n.id, n.depth, n.head, n.volume, true]));
  assert.deepEqual(doc.links.map((r) => [r.id, r.flow, r.depth, r.volume]), state.links.map((l) => [l.id, l.flow, l.depth, l.volume]));
  assert.deepEqual(doc.subcatchments.map((r) => [r.id, r.runoff]), state.subcatchments.map((c) => [c.id, c.runoff]));
  assert.ok(state.links.every((l) => l.flow > 0), "a state worth reading");
  const info = Object.fromEntries(hotStartInfo(doc));
  assert.match(info.Saved, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/);
  assert.deepEqual({ ...info, Saved: "" }, {
    Format: "OpenSWMM hot-start file, version 16",
    Saved: "",
    "Run start": "2026-01-01 00:00:00",
    "State at": "2026-01-01 06:00:00 (6 h 0 min after the run start)",
    "Run end": "2026-01-01 06:00:00",
    CRS: "none",
    Contents: "4 nodes, 3 links, 2 subcatchments; subcatchment surface state",
  });
  assert.equal(hotStartNotice(doc), "Shown read-only (the desktop also edits a node's depth and a link's flow and depth).");
  const units = hotStartUnits(doc.flowUnits);
  const nodes = hotStartTable(doc, "nodes", units),
    links = hotStartTable(doc, "links", units),
    subs = hotStartTable(doc, "subcatchments", units);
  assert.deepEqual(nodes.columns, ["Node", "In model", "Depth (ft)", "Head (ft)", "Volume (ft³)", "Water age (h)"]);
  assert.deepEqual(nodes.rows.map((r) => r.cells), state.nodes.map((n) => [n.id, "Yes", g10(n.depth), g10(n.head), g10(n.volume), ""]), "no water age tracked");
  assert.deepEqual(links.columns, ["Link", "In model", "Flow (CFS)", "Depth (ft)", "Volume (ft³)", "Water age (h)"]);
  assert.deepEqual(links.rows.map((r) => r.cells), state.links.map((l) => [l.id, "Yes", g10(l.flow), g10(l.depth), g10(l.volume), ""]));
  assert.deepEqual(subs.columns, ["Subcatchment", "In model", "Runoff (CFS)", "Groundwater flow (CFS)", "Upper-zone moisture", "Lower-zone depth (ft)"]);
  assert.deepEqual(subs.rows.map((r) => r.cells), state.subcatchments.map((c) => [c.id, "Yes", g10(c.runoff), "not stored", "not stored", "not stored"]), "no groundwater");
  assert.equal(nodes.rows[0].cells[2], "0.01745153556", "10 significant digits");
});

test("a SWMM 5 hot start: read against the model by its order, its values as stored; refused without a model", async () => {
  const text = await network(),
    bytes = await saved(text, "LEGACY");
  assert.equal(hotStartKind(bytes), "legacy");
  const s = await session(text);
  const doc = s.inspectHotStart("m.hsf", bytes);
  const { state } = await engineState(text);
  // A SWMM 5 file stores single-precision depths and flows, and no heads or volumes.
  assert.deepEqual(doc.nodes.map((r) => [r.id, r.depth]), state.nodes.map((n) => [n.id, Math.fround(n.depth)]));
  assert.deepEqual(doc.links.map((r) => [r.id, r.flow, r.depth]), state.links.map((l) => [l.id, Math.fround(l.flow), Math.fround(l.depth)]));
  assert.deepEqual(Object.fromEntries(hotStartInfo(doc)), {
    Format: "SWMM 5 hot-start file, version 4",
    Saved: "not recorded",
    "Run start": "not recorded",
    "State at": "not recorded",
    "Run end": "not recorded",
    CRS: "none",
    Contents: "4 nodes, 3 links, 2 subcatchments",
  });
  assert.equal(hotStartNotice(doc), "A SWMM 5 file stores values in object order without names; they are matched to the open model's objects by that order. It is shown read-only.");
  const nodes = hotStartTable(doc, "nodes", hotStartUnits(doc.flowUnits));
  assert.deepEqual(nodes.rows[0].cells, ["J1", "Yes", g10(Math.fround(state.nodes[0].depth)), "not stored", "not stored", ""]);
  // Without a model, and a file that is not a hot start.
  const fs = s.engine.FS;
  fs.writeFile("/legacy.hsf", bytes);
  assert.deepEqual(readHotStart(s.engine, "/legacy.hsf", null), { error: "A SWMM 5 hot-start file stores values in object order without names, so it can only be read against the model that wrote it. Open that model first." });
  assert.deepEqual(s.inspectHotStart("m.inp", encoder.encode(text)), { error: "This is not a hot-start file." });
  assert.equal(hotStartKind(new Uint8Array()), null);
  assert.match(s.inspectHotStart("cut.hsf", (await saved(text, "NATIVE")).slice(0, 60)).error, /^The hot-start file cannot be read: /);
});

test("the model's units and objects: a metric model's values in m, m³ and CMS; objects the model does not have", async () => {
  // The network example in CMS: the file holds ft, ft³ and cfs; the window shows the engine's metric values.
  const metric = (await network()).replace(/FLOW_UNITS\s+CFS/, "FLOW_UNITS           CMS");
  const doc = (await session(metric)).inspectHotStart("m.hsf", await saved(metric, "NATIVE"));
  const { state } = await engineState(metric);
  const units = hotStartUnits(doc.flowUnits);
  assert.equal(doc.flowUnits, "CMS");
  const nodes = hotStartTable(doc, "nodes", units),
    links = hotStartTable(doc, "links", units),
    subs = hotStartTable(doc, "subcatchments", units);
  assert.deepEqual(nodes.columns.slice(2, 5), ["Depth (m)", "Head (m)", "Volume (m³)"]);
  assert.deepEqual(nodes.rows.map((r) => r.cells.slice(2, 5)), state.nodes.map((n) => [g10(n.depth), g10(n.head), g10(n.volume)]));
  assert.deepEqual(links.columns.slice(2, 5), ["Flow (CMS)", "Depth (m)", "Volume (m³)"]);
  assert.deepEqual(links.rows.map((r) => r.cells.slice(2, 5)), state.links.map((l) => [g10(l.flow), g10(l.depth), g10(l.volume)]));
  assert.deepEqual(subs.rows.map((r) => r.cells[2]), state.subcatchments.map((c) => g10(c.runoff)));
  assert.notEqual(nodes.rows[0].cells[2], g10(doc.nodes[0].depth), "converted from ft");
  // Read against a model that names J1 JA: J1 is not in the model, and the model's JA has no values in the file.
  const text = await network();
  const renamed = (await session(text.replace(/\bJ1\b/g, "JA"))).inspectHotStart("m.hsf", await saved(text, "NATIVE"));
  const table = hotStartTable(renamed, "nodes", hotStartUnits(renamed.flowUnits));
  assert.deepEqual(table.rows.map((r) => r.cells.slice(0, 2)), [["J1", "No"], ["J2", "Yes"], ["J3", "Yes"], ["O1", "Yes"]]);
  assert.deepEqual(renamed.missing, { nodes: 1, links: 0, subcatchments: 0 });
  assert.match(hotStartNotice(renamed), /The open model has 1 nodes, 0 links and 0 subcatchments that the file has no values for\.$/);
});

test("species: a state the engine saves mid-run holds the nodes' and links' concentrations", async () => {
  const text = await readFile(new URL("./fixtures/example1.inp", import.meta.url), "utf8");
  const { state, file } = await engineState(text, 6 * 3600);
  const doc = (await session(text)).inspectHotStart("at.hsf", file);
  assert.deepEqual(doc.species, ["TSS"]);
  assert.deepEqual(doc.nodes.map((r) => [r.id, r.depth, r.concentrations]), state.nodes.map((n) => [n.id, n.depth, n.quality]));
  assert.ok(state.nodes.some((n) => n.quality[0] > 0), "a state with TSS in it");
  const info = Object.fromEntries(hotStartInfo(doc));
  assert.equal(info.Contents, state.nodes.length + " nodes, " + state.links.length + " links, " + state.subcatchments.length + " subcatchments; concentrations of TSS; subcatchment surface state");
  assert.match(info["State at"], /^1998-01-01 06:00:\d\d \(6 h 0 min after the run start\)$/);
  const nodes = hotStartTable(doc, "nodes", hotStartUnits(doc.flowUnits));
  assert.equal(nodes.columns.at(-1), "TSS");
  assert.deepEqual(nodes.rows.map((r) => r.cells.at(-1)), state.nodes.map((n) => g10(n.quality[0])));
  assert.equal(hotStartTable(doc, "subcatchments", hotStartUnits(doc.flowUnits)).columns.length, 6, "no species on subcatchments");
});

test("the tables' cells: water age in hours, a value the file does not hold, concentrations", () => {
  const doc = {
    format: "native",
    species: ["TSS", "Lead"],
    nodes: [
      { id: "A", inModel: true, depth: 1, head: NaN, volume: NaN, age: 5400, concentrations: [2.5, NaN] },
      { id: "B", inModel: false, depth: 0, head: 10, volume: 3, age: -1, concentrations: [0, 1e-7] },
    ],
    links: [{ id: "L", inModel: true, flow: -1.5, depth: 0.5, volume: NaN, age: 0, concentrations: [1, 2] }],
    subcatchments: [{ id: "S", inModel: true, runoff: 2, gwFlow: NaN, gwUpperMoisture: 0.25, gwLowerDepth: 3 }],
  };
  const si = hotStartUnits("LPS");
  assert.deepEqual(si, { flow: 28.317, length: 0.3048, volume: 0.02832, flowLabel: "LPS", lengthLabel: "m", volumeLabel: "m³" });
  assert.deepEqual(hotStartUnits(null), hotStartUnits("CFS"), "US/CFS without a model");
  assert.deepEqual(hotStartUnits("MGD"), { flow: 0.64632, length: 1, volume: 1, flowLabel: "MGD", lengthLabel: "ft", volumeLabel: "ft³" });
  const nodes = hotStartTable(doc, "nodes", si);
  assert.deepEqual(nodes.columns, ["Node", "In model", "Depth (m)", "Head (m)", "Volume (m³)", "Water age (h)", "TSS", "Lead"]);
  assert.deepEqual(nodes.rows.map((r) => r.cells), [
    ["A", "Yes", "0.3048", "set at restart", "set at restart", "1.5", "2.5", ""],
    ["B", "No", "0", "3.048", "0.08496", "", "0", "1e-07"],
  ]);
  assert.deepEqual(hotStartTable(doc, "links", si).rows[0].cells, ["L", "Yes", g10(-1.5 * 28.317), "0.1524", "set at restart", "0", "1", "2"]);
  assert.deepEqual(hotStartTable(doc, "subcatchments", si).rows[0].cells, ["S", "Yes", g10(2 * 28.317), "not stored", "0.25", "0.9144"]);
  assert.deepEqual(hotStartTable({ ...doc, format: "legacy" }, "nodes", si).rows[0].cells.slice(3, 5), ["not stored", "not stored"]);
});

test("numbers as the desktop shows them: 10 significant digits, as C's %g", () => {
  const cases = [
    [0, "0"],
    [-2.5, "-2.5"],
    [96.0174515355581, "96.01745154"],
    [0.0001, "0.0001"],
    [0.000015, "1.5e-05"],
    [123456789.04, "123456789"],
    [1234567890.4, "1234567890"],
    [12345678901, "1.23456789e+10"],
    [9999999999.5, "1e+10"],
    [-1.2e-300, "-1.2e-300"],
  ];
  for (const [v, text] of cases) assert.equal(g10(v), text, String(v));
});
