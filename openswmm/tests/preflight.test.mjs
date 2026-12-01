// The 2D pre-flight (interaction phase O3), as the desktop's before a run (swmmvis.cpp runSimulationForGeneration,
// twoDMeshResolves): a deck with 2D sections (other than [2D_OPTIONS], which the engine writes into every deck) whose mesh does not resolve (no inline mesh, no [2D_MESH_FILE] that is one
// of the project's files) asks before a 1D-only run; one with a mesh, or without 2D sections, runs as it is. The
// 1D-only run takes the deck without its 2D sections, for that run only: the engine refuses a [2D_MESH_FILE] that is
// not there, and the run's results are the network deck's own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { simulate } from "../simulation.mjs";
import { ModelSession } from "../model.mjs";
import { surfacePreflight, oneDimensional, meshFileOf } from "../preflight.mjs";

const decoder = new TextDecoder(),
  encoder = new TextEncoder();
const example = (name) => readFile(new URL("../examples/" + name, import.meta.url), "utf8");
const project = (text, extra = {}, entry = "m.inp", split = false) => ({ name: "m", entry, inputs: { [entry]: encoder.encode(text), ...extra }, anchor: null, split });
const options2d = "\n[2D_OPTIONS]\nMOMENTUM_EQUATION LOCAL_INERTIAL\n";
const meshRef = (path) => "\n[2D_MESH_FILE]\n;; the mesh beside the deck\nFILE " + path + "\n";
const mesh = encoder.encode("[2D_VERTICES]\n0 0 0\n1 0 0\n0 1 0\n\n[2D_TRIANGLES]\n0 1 2 0.02\n");

test("detection: 2D off, 2D on without a mesh, a mesh inline or in a project file", async () => {
  const network = await example("network.inp");
  const look = (text, extra, entry, split) => {
    const r = surfacePreflight(project(text, extra, entry, split));
    return [r.enabled, r.resolves, r.warn];
  };
  // 2D off: no [2D_*] section (a commented header does not count), or [2D_OPTIONS] only.
  assert.deepEqual(look(network), [false, false, false]);
  assert.deepEqual(look(network + "\n;; [2D_OPTIONS]\n;;[2D_VERTICES]\n"), [false, false, false]);
  assert.deepEqual(look(network + options2d), [false, false, false]);
  // 2D on, no mesh: a mesh file that is not one of the project's files, vertices without cells, boundary conditions.
  assert.deepEqual(surfacePreflight(project(network + options2d + meshRef("missing.2dm"))), { enabled: true, sections: ["2D_MESH_FILE"], resolves: false, meshFile: "missing.2dm", warn: true });
  assert.deepEqual(look(network + "\n[2D_VERTICES]\n0 0 0\n"), [true, false, true]);
  assert.deepEqual(look(network + options2d + "\n[2D_BOUNDARY_CONDITIONS]\n"), [true, false, true]);
  // The desktop reads the section's first record only: FILE after another record names no file.
  assert.equal(meshFileOf("[2D_MESH_FILE]\nUNITS SI\nFILE mesh.2dm\n"), null);
  assert.deepEqual(look(network + "\n[2D_MESH_FILE]\nUNITS SI\nFILE mesh.2dm\n", { "mesh.2dm": mesh }), [true, false, true]);
  // A mesh: inline (triangles, or quads), or the file, relative to the deck's folder, quoted or not.
  assert.deepEqual(look(await example("coupled.inp")), [true, true, false]);
  assert.deepEqual(look(network + "\n[2D_VERTICES]\n0 0 0\n\n[2D_QUADS]\n0 1 2 3 0.02\n"), [true, true, false]);
  assert.deepEqual(look(network + meshRef("mesh.2dm"), { "mesh.2dm": mesh }), [true, true, false]);
  assert.deepEqual(look(network + meshRef('"my mesh.2dm"'), { "my mesh.2dm": mesh }), [true, true, false]);
  assert.deepEqual(look(network + meshRef("mesh.2dm"), { "mesh.2dm": mesh }, "model/m.inp"), [true, false, true], "beside the deck, not at the root");
  assert.deepEqual(look(network + meshRef("mesh.2dm"), { "model/mesh.2dm": mesh }, "model/m.inp"), [true, true, false]);
  assert.deepEqual(look(network + meshRef("../mesh.2dm"), { "mesh.2dm": mesh }, "model/m.inp"), [true, true, false]);
  assert.deepEqual(look(network + meshRef("/mesh.2dm"), { "mesh.2dm": mesh }), [true, false, true], "an absolute path is not a project file");
  // Bellinge keeps its mesh in a sidecar the example opens with it.
  const bellinge = JSON.parse(await example("bellinge/example.json"));
  const inputs = Object.fromEntries(await Promise.all(bellinge.files.map(async (f) => [f, await readFile(new URL("../examples/bellinge/" + f, import.meta.url))])));
  assert.deepEqual(surfacePreflight({ entry: bellinge.entry, inputs, split: false }).warn, false);
  // Not for a run in separate 1D and 2D instances (the desktop skips its component runs).
  assert.deepEqual(look(network + meshRef("missing.2dm"), {}, "m.inp", true), [true, false, false]);
});

test("a 1D deck the engine rewrites (what Apply installs) does not ask: the engine adds [2D_OPTIONS] only", async () => {
  const session = new ModelSession(await create());
  session.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": encoder.encode(await example("network.inp")) }, anchor: null, split: false });
  const written = session.write();
  session.close();
  assert.match(decoder.decode(written), /^\[2D_OPTIONS\]/m, "the engine writes the section");
  assert.deepEqual(surfacePreflight(project(decoder.decode(written))), { enabled: false, sections: [], resolves: false, meshFile: null, warn: false });
});

test("the 1D-only run: the deck without its 2D sections, the project unchanged, the network deck's results", async () => {
  const network = await example("network.inp");
  // A [2D_MESH_FILE] between sections: the sections after it stay.
  const at = network.indexOf("[COORDINATES]");
  const text = network.slice(0, at) + meshRef("missing.2dm").slice(1) + "\n" + network.slice(at) + options2d;
  const p = project(text);
  const before = p.inputs["m.inp"];
  const one = oneDimensional(p);
  assert.equal(decoder.decode(one.inputs["m.inp"]), network + "\n", "every other line kept, byte for byte");
  assert.equal(p.inputs["m.inp"], before, "the project keeps its deck");
  assert.equal(decoder.decode(p.inputs["m.inp"]), text);
  assert.equal(surfacePreflight(one).enabled, false);
  // As it is, the engine refuses the deck; the 1D-only run runs it, with the network deck's own results.
  await assert.rejects(simulate(await create(), p), /2D_MESH_FILE: error reading 'missing\.2dm'/);
  const plain = await simulate(await create(), project(network));
  const oneD = await simulate(await create(), one);
  assert.equal(oneD.seconds, plain.seconds);
  assert.equal(oneD.peakDepth, null, "no 2D surface");
  assert.deepEqual(oneD.files["run/model.out"], plain.files["run/model.out"], "the same binary output");
  // A deck with 2D options only runs 1D-only as it is (the desktop's case): the same results either way.
  const optionsOnly = await simulate(await create(), project(network + options2d));
  assert.deepEqual(optionsOnly.files["run/model.out"], plain.files["run/model.out"]);
});
