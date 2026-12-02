// A run's results reach the page without a copy (memory phase P1): the run worker hands its preview frames' arrays
// and the finished run's files and frames over (postMessage's transfer list, ownBuffers in simulation.mjs). Only a
// typed array that spans its whole ArrayBuffer is handed over, each buffer once; a view into a larger buffer (the
// engine's memory) or a SharedArrayBuffer is copied as before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { simulate, ownBuffers } from "../simulation.mjs";

test("ownBuffers: whole buffers once; views into larger or shared buffers left out; arrays and objects walked", () => {
  const a = new Uint8Array(8),
    b = new Float32Array(4),
    big = new Uint8Array(64),
    shared = new Uint8Array(new SharedArrayBuffer(16));
  assert.deepEqual(ownBuffers([a, b]), [a.buffer, b.buffer]);
  assert.deepEqual(ownBuffers({ x: a, y: [a, new Uint16Array(a.buffer)] }), [a.buffer], "one buffer, listed once");
  assert.deepEqual(ownBuffers([big.subarray(0, 8), big.subarray(8)]), [], "a view into a larger buffer");
  assert.deepEqual(ownBuffers([shared]), [], "a shared buffer");
  assert.deepEqual(ownBuffers([undefined, null, 3, "text", { n: 1 }]), []);
  assert.deepEqual(ownBuffers(undefined), []);
});

test("a 2D run: every preview frame and every file is handed over whole, and arrives byte for byte", async () => {
  const text = await readFile(new URL("../examples/coupled.inp", import.meta.url));
  const frames = [];
  const result = await simulate(await create(), { name: "coupled.inp", entry: "coupled.inp", inputs: { "coupled.inp": new Uint8Array(text) }, anchor: null, split: false }, (m) => {
    if (m.type === "frame") frames.push(m);
  });
  assert.ok(frames.length > 2, "preview frames");
  for (const f of frames) {
    const list = ownBuffers([f.depth, f.u, f.v]);
    assert.equal(list.length, 3, "depth, u and v each own their buffer");
    const sent = structuredClone({ depth: f.depth, u: f.u, v: f.v }, { transfer: list });
    assert.equal(f.depth.length, 0, "the sender's copy is gone (detached)");
    assert.ok(sent.depth.length > 0 && sent.u.length === sent.depth.length);
  }
  const paths = Object.keys(result.files);
  assert.ok(paths.some((p) => p.endsWith("/model.out")) && paths.some((p) => p.endsWith(".rpt")));
  const before = Object.fromEntries(paths.map((p) => [p, Uint8Array.from(result.files[p])]));
  const list = ownBuffers([result.files, result.frames]);
  assert.equal(list.length, paths.length, "each file owns its buffer");
  const sent = structuredClone(result, { transfer: list });
  for (const p of paths) {
    assert.equal(result.files[p].length, 0, p + " moved, not copied");
    assert.deepEqual(sent.files[p], before[p], p + " arrives unchanged");
  }
});
