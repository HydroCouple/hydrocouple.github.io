// Run control through the run worker's own message handler (a stand-in `self`, the portable engine): a resumed run
// stopped with Stop alone (no pause first) stops cleanly. The worker kept the pause resolver and the resumed state in
// one field, so that Stop called the saved bytes as a function.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

const messages = [];
globalThis.self = {};
globalThis.postMessage = (m) => messages.push(m);
await import("../worker.mjs");
const worker = (data) => self.onmessage({ data });
const until = async (predicate, timeout = 60000) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for the worker");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const project = { name: "network", entry: "network.inp", inputs: { "network.inp": await readFile(new URL("../examples/network.inp", import.meta.url)) }, anchor: null, split: false };

test("Stop on a resumed run, without a pause, stops it and acknowledges", async () => {
  // A first run stopped at Stop at saves its state.
  await worker({ type: "run", project, until: 1800 });
  const first = messages.find((m) => m.type === "done")?.result;
  assert.ok(first?.stopped && first.saved, JSON.stringify(messages.find((m) => m.type === "error")));
  messages.length = 0;
  // Resumed from it; Stop arrives as soon as the run has started.
  const running = worker({ type: "run", project, resume: first.files[first.saved.path] });
  await until(() => messages.some((m) => m.type === "backend"));
  await assert.doesNotReject(worker({ type: "stop" }));
  assert.ok(messages.some((m) => m.type === "control" && m.state === "stop"), "Stop is acknowledged");
  await running;
  const resumed = messages.find((m) => m.type === "done")?.result;
  assert.ok(resumed?.stopped, JSON.stringify(messages.find((m) => m.type === "error")));
});
