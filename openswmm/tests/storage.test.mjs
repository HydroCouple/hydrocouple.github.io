// Where the workbench keeps files and what it sends (Plan D2): the open project's files and their sizes, the status
// bar's line, and the panel's network list naming EVERY host the workbench's own code reaches (a scan of its modules,
// service worker and page; the rest are links the user may follow, the SVG namespace or a placeholder).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { storageSummary, formatBytes, storageLine, networkUses } from "../storage.mjs";

test("the open project's files and their sizes; the status bar's line", () => {
  const b = (n) => new Uint8Array(n);
  const s = storageSummary({ inputs: { "m.inp": b(1200), "features/d.geojson": b(300) } }, { files: { "model.out": b(2_500_000) } });
  assert.deepEqual(s.inputs.map((f) => [f.path, f.bytes]), [["m.inp", 1200], ["features/d.geojson", 300]]);
  assert.deepEqual(s.outputs.map((f) => [f.path, f.bytes]), [["model.out", 2_500_000]]);
  assert.equal(s.inputs[0].data.byteLength, 1200);
  assert.deepEqual([s.files, s.bytes], [3, 2_501_500]);
  assert.equal(storageLine(s), "On this device: 3 files · 2.5 MB");
  assert.equal(storageLine(storageSummary({ inputs: { "m.inp": b(5) } }, null)), "On this device: 1 file · 5 B");
  assert.equal(storageLine(null), "On this device: no project open");
  assert.deepEqual([0, 999, 1000, 1536, 12_345, 999_999, 3_400_000, 1.2e9, 5e12].map(formatBytes), ["0 B", "999 B", "1.0 KB", "1.5 KB", "12 KB", "1.0 MB", "3.4 MB", "1.2 GB", "5.0 TB"]);
});

test("the network list names every host the workbench's own code reaches", () => {
  const dir = new URL("../", import.meta.url);
  const sources = readdirSync(dir)
    .filter((f) => /\.(mjs|js|html)$/.test(f))
    .map((f) => readFileSync(new URL(f, dir), "utf8"));
  const hosts = new Set(sources.flatMap((t) => [...t.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase())));
  // Not contacted by the workbench.
  const notContacted = {
    "www.openstreetmap.org": "the basemap's attribution link",
    "github.com": "the header's Source link",
    "epsg.org": "a citation in prepare.mjs",
    "hdsc.nws.noaa.gov": "Design storm's NOAA Atlas 14 link",
    "www.w3.org": "the SVG namespace",
    "tiles.example.com": "Add basemap's placeholder",
  };
  const listed = new Set(networkUses.flatMap((u) => u.hosts));
  assert.deepEqual([...hosts].filter((h) => !listed.has(h) && !(h in notContacted)).sort(), [], "hosts the panel does not name");
  for (const h of Object.keys(notContacted)) assert.ok(hosts.has(h), h + " is no longer in the code: drop it here");
});
