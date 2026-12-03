// Recent projects (Plan B2, owner decision: the last five kept in this browser, like the desktop's recent files).
// The pure parts: what an entry says (name, entry deck, last used, bytes, results), which entries go when a project
// is kept (beyond five, oldest first, never the one kept), ids, and the list's text. IndexedDB itself is exercised
// in Chrome (v6/b2-check.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectBytes, recentEntry, droppedEntries, newProjectId, recentLimit } from "../project.mjs";
import { sizeText, entryNote } from "../recent-view.mjs";

const bytes = (n) => new Uint8Array(n);

test("an entry: the project's inputs (scenarios' too), its run's files and frames, and whether it has results", () => {
  const project = { id: "a", name: "Bellinge", entry: "b.inp", inputs: { "b.inp": bytes(100), "b.2dm": bytes(50) }, scenarios: [{ inputs: { "s.inp": bytes(7) } }] };
  const run = { files: { "run/model.out": bytes(1000) }, frames: [{ depth: new Float32Array(10), u: new Float32Array(10), v: new Float32Array(10) }] };
  assert.equal(projectBytes(project, null), 157);
  assert.equal(projectBytes(project, run), 157 + 1000 + 120);
  assert.deepEqual(recentEntry(project, run, 42), { id: "a", name: "Bellinge", entry: "b.inp", usedAt: 42, bytes: 1277, results: true });
  assert.equal(recentEntry(project, null, 42).results, false);
  assert.equal(projectBytes(undefined, undefined), 0);
});

test("keeping a project drops the entries beyond five, oldest first, never the one kept", () => {
  assert.equal(recentLimit, 5);
  const entries = [1, 2, 3, 4, 5, 6].map((k) => ({ id: "p" + k, usedAt: k * 10 }));
  // A new project (p7): five stay including it, so the two oldest go.
  assert.deepEqual(droppedEntries(entries, "p7").map((e) => e.id), ["p2", "p1"]);
  // An existing one (p1, the oldest) kept again: it stays; the next oldest beyond four others go.
  assert.deepEqual(droppedEntries(entries, "p1").map((e) => e.id), ["p2"]);
  assert.deepEqual(droppedEntries(entries.slice(0, 3), "p9"), []);
});

test("ids are unique; the list says size, date and results", () => {
  const ids = new Set(Array.from({ length: 200 }, newProjectId));
  assert.equal(ids.size, 200);
  assert.equal(sizeText(500), "1 KB");
  assert.equal(sizeText(300 * 1024), "300 KB");
  assert.equal(sizeText(66.2 * 1048576), "66.2 MB");
  const note = entryNote({ entry: "b.inp", usedAt: Date.UTC(2026, 11, 1, 18), bytes: 1048576 * 3, results: true });
  assert.match(note, /^b\.inp · .+ · 3\.0 MB · with results$/);
  assert.match(entryNote({ entry: "u.inp", usedAt: 0, bytes: 2048, results: false }), / · 2 KB · no results yet$/);
});
