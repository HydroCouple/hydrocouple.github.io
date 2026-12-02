// File → New project (Plan B1, as the desktop's File → New): a blank untitled model in WGS 84 / UTM zone 16N with
// SI units, today at midnight to 24 h later, its [MAP] extent around Cincinnati (owner decisions). The engine opens
// it, keeps its CRS and extent when it writes the deck, and takes objects; the map reads the extent; a run of the
// empty deck is refused by the engine (ERROR 145), which the app's Run says in its own words first.
import assert from "node:assert/strict";
import { test } from "node:test";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { simulate } from "../simulation.mjs";
import { sketch } from "../view.mjs";
import { surfacePreflight } from "../preflight.mjs";
import { blankDeck, blankProject, blankExtent, blankCrs, cincinnati } from "../blank.mjs";

const decoder = new TextDecoder();

test("the deck: SI units, UTM 16N, today at midnight for 24 h, the map extent around Cincinnati", async () => {
  const deck = blankDeck(new Date(2026, 11, 1, 15, 42));
  assert.match(deck, /^FLOW_UNITS\s+CMS$/m);
  assert.match(deck, /^CRS\s+EPSG:32616$/m);
  assert.match(deck, /^START_DATE\s+12\/01\/2026$/m);
  assert.match(deck, /^START_TIME\s+00:00:00$/m);
  assert.match(deck, /^END_DATE\s+12\/02\/2026$/m);
  assert.match(deck, /^END_TIME\s+00:00:00$/m);
  // Month and year ends roll over.
  assert.match(blankDeck(new Date(2026, 11, 31, 9)), /^END_DATE\s+01\/01\/2027$/m);
  assert.match(blankDeck(new Date(2028, 1, 28)), /^END_DATE\s+02\/29\/2028$/m);
  // The extent is 20 by 14 km, centered on Cincinnati.
  const [x1, y1, x2, y2] = blankExtent;
  assert.deepEqual([x2 - x1, y2 - y1], [20000, 14000]);
  const proj4 = (await import("../vendor/proj4/proj4.js")).default;
  const [lon, lat] = proj4("+proj=utm +zone=16 +datum=WGS84 +units=m +no_defs", "EPSG:4326", [(x1 + x2) / 2, (y1 + y2) / 2]);
  assert.ok(Math.abs(lon - cincinnati.lon) < 1e-4 && Math.abs(lat - cincinnati.lat) < 1e-4, lon + ", " + lat);
  assert.equal(blankCrs, "EPSG:32616");
  const epsg = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../vendor/epsg/epsg.json", import.meta.url), "utf8"));
  assert.match(epsg["32616"][1], /\+proj=utm \+zone=16\b/, "the bundled EPSG table has UTM 16N");
});

test("the engine opens it, keeps its CRS and extent, and takes a network; the map reads the extent", async () => {
  const project = blankProject(new Date(2026, 11, 1));
  assert.deepEqual([project.name, project.entry, project.split, project.anchor], ["Untitled", "untitled.inp", false, null]);
  const s = new ModelSession(await create());
  s.open(project);
  const written = decoder.decode(s.write());
  assert.match(written, /^CRS\s+EPSG:32616$/m);
  assert.match(written, /^DIMENSIONS\s+705141 4324165 725141 4338165$/m);
  assert.deepEqual(sketch(written).dimensions, blankExtent, "the map reads the extent back from the engine's deck");
  assert.equal(surfacePreflight({ ...project, inputs: { "untitled.inp": new TextEncoder().encode(written) } }).warn, false, "the engine's [2D_OPTIONS] is not 2D");
  assert.deepEqual(s.addNode("JUNCTION", 715000, 4331000), { id: "J1" });
  assert.deepEqual(s.addNode("OUTFALL", 715200, 4330800), { id: "O1" });
  assert.deepEqual(s.addLink("CONDUIT", "J1", "O1"), { id: "C1" });
  const after = sketch(decoder.decode(s.write()));
  assert.deepEqual(after.nodes, ["J1", "O1"]);
  assert.deepEqual(after.network.ids.conduits, ["C1"]);
  s.close();
  // The blank deck as written: no nodes, no cells; the engine refuses to run it.
  const blank = sketch(decoder.decode(project.inputs["untitled.inp"]));
  assert.deepEqual([blank.nodes.length, blank.cells.length, blank.dimensions], [0, 0, blankExtent]);
  await assert.rejects(simulate(await create(), project), /ERROR 145/);
});

test("[MAP] DIMENSIONS: read when four finite numbers with x2 > x1 and y2 > y1, else null", () => {
  assert.deepEqual(sketch("[MAP]\nDIMENSIONS 1 2 3 4\n").dimensions, [1, 2, 3, 4]);
  assert.equal(sketch("[MAP]\nDIMENSIONS 0 0 0 0\n").dimensions, null);
  assert.equal(sketch("[MAP]\nDIMENSIONS 1 2 3\n").dimensions, null);
  assert.equal(sketch("[MAP]\nDIMENSIONS a 2 3 4\n").dimensions, null);
  assert.equal(sketch("[OPTIONS]\nFLOW_UNITS CMS\n").dimensions, null);
});
