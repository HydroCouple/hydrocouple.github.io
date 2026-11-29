// Rain gage assignment (interaction phase A1a): the desktop's Proximity rule as pure functions — Thiessen
// area shares by half-plane clipping (exact areas, concave rings too), the majority gage, the nearest
// site, eligible sites (unlocated and coincident gages left out) and the plan, with the RDII unit-
// hydrograph group splits (copies named <group>_<gage>, reused when they already serve that gage).
import assert from "node:assert/strict";
import { test } from "node:test";
import { clipHalfPlane, thiessenAreaShares, areaMajorityGage, nearestSite, eligibleGages, nearestPlan, signedRingArea } from "../gage-assign.mjs";

const square = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];
const close = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test("Thiessen shares: half-plane clipping splits a polygon's area exactly, concave rings too", () => {
  assert.deepEqual(clipHalfPlane(square, [2.5, 5], [7.5, 5]).length >= 3, true);
  const two = thiessenAreaShares(square, [
    [2.5, 5],
    [7.5, 5],
  ]);
  assert.ok(close(two[0], 50) && close(two[1], 50), JSON.stringify(two));
  // An L-shaped (concave) ring: the shares still sum to its area.
  const l = [
    [0, 0],
    [10, 0],
    [10, 4],
    [4, 4],
    [4, 10],
    [0, 10],
  ];
  const three = thiessenAreaShares(l, [
    [2, 2],
    [8, 2],
    [2, 8],
  ]);
  assert.ok(close(three.reduce((a, b) => a + b, 0), Math.abs(signedRingArea(l))), JSON.stringify(three));
  assert.ok(close(three[1], three[2]), "the two arms are mirror images: " + JSON.stringify(three));
  // A gage on an earlier one's site owns no cell; the shares still sum to the area.
  const dup = thiessenAreaShares(square, [
    [2.5, 5],
    [2.5, 5],
    [7.5, 5],
  ]);
  assert.deepEqual([close(dup[0], 50), dup[1], close(dup[2], 50)], [true, 0, true]);
  // The majority, ties toward the lowest index; nothing when every share is 0.
  assert.deepEqual(areaMajorityGage([30, 70]), { index: 1, fraction: 0.7 });
  assert.deepEqual(areaMajorityGage([50, 50]).index, 0);
  assert.deepEqual(areaMajorityGage([0, 0]).index, -1);
});

test("nearest site and eligible gages: ties toward the lowest index; unlocated and coincident gages left out", () => {
  const sites = [
    [0, 0],
    [10, 0],
    [0, 0],
    [5, 5],
  ];
  assert.equal(nearestSite([0, 0.1], sites), 0);
  assert.equal(nearestSite([0, 0], sites), 0, "a site on an earlier one's spot never wins");
  assert.equal(nearestSite([5, -0.1], sites), 0, "equidistant from 0 and 1: the lower index");
  assert.equal(nearestSite([5, 4], sites), 3);
  const e = eligibleGages([
    { index: 0, name: "G0", x: 0, y: 0 },
    { index: 1, name: "G1", x: 1, y: 1 },
    { index: 2, name: "G2", x: 1 + 1e-9, y: 1 },
    { index: 3, name: "G3", x: 5, y: 5 },
  ]);
  assert.deepEqual([e.sites.map((g) => g.name), e.unlocated, e.coincident], [["G1", "G3"], ["G0"], ["G2"]]);
});

test("the Proximity plan: subcatchments by area majority, RDII by the nearest gage, groups split and copies reused", () => {
  const gages = [
    { index: 0, name: "West", x: 0, y: 5 },
    { index: 1, name: "East", x: 20, y: 5 },
  ];
  const rows = [{ month: -1, response: 0, r: 0.01, t: 1, k: 2, dmax: 0, drecov: 0, dinit: 0 }];
  const input = {
    gages,
    subcatchments: [
      { name: "S1", oldGage: "East", ring: square }, // all West
      {
        name: "S2",
        oldGage: "East",
        ring: [
          [8, 0],
          [18, 0],
          [18, 10],
          [8, 10],
        ],
      }, // 80 % East
      { name: "S3", oldGage: "West", ring: [] }, // no polygon: skipped
    ],
    rdii: [
      { node: "N1", group: "UH1", area: 10, x: 1, y: 5, inScope: true }, // West
      { node: "N2", group: "UH1", area: 3, x: 19, y: 5, inScope: true }, // East: a copy
      { node: "N3", group: "UH2", area: 5, x: 19, y: 5, inScope: true }, // East, UH2 already has a copy UH2_West
      { node: "N4", group: "UH2", area: 9, x: 1, y: 5, inScope: true }, // West → UH2's copy for West exists
      { node: "N5", group: "UH3", area: 1, x: 19, y: 5, inScope: false }, // out of scope: UH3 pinned
      { node: "N6", group: "UH3", area: 1, x: 1, y: 5, inScope: true },
    ],
    groups: {
      UH1: { gage: "East", rows, decay: [] },
      UH2: { gage: "East", rows, decay: [] },
      UH2_West: { gage: "West", rows, decay: [] },
      UH3: { gage: "East", rows, decay: [] },
    },
  };
  const plan = nearestPlan(input);
  const by = (o) => plan.rows.find((r) => r.object === o);
  assert.deepEqual([by("S1").newGage, by("S1").changed, by("S1").detail], ["West", true, "100.0 % of area"]);
  assert.deepEqual([by("S2").newGage, by("S2").changed, by("S2").detail], ["East", false, "80.0 % of area"]);
  assert.equal(by("S3"), undefined);
  assert.equal(plan.skipped, 1);
  // UH1: West carries 10 of 13 → UH1 moves to West, N2 goes to a new copy UH1_East.
  assert.deepEqual(plan.groupGages, { UH1: "West", UH2: "West" });
  assert.deepEqual(plan.newGroups, [
    { name: "UH1_East", source: "UH1", gage: "East" },
    { name: "UH2_East", source: "UH2", gage: "East" },
    { name: "UH3_West", source: "UH3", gage: "West" },
  ]);
  assert.deepEqual([by("N1").newGroup, by("N2").newGroup, by("N2").detail], ["UH1", "UH1_East", "nearest gage; UH1 → UH1_East"]);
  // UH2: West 9 > East 5 → UH2 moves to West; N3 (East) needs a copy UH2_East (UH2_West serves West, not East).
  assert.deepEqual([by("N4").newGroup, by("N3").newGroup], ["UH2", "UH2_East"]);
  // UH3 is pinned by its out-of-scope node: it keeps East; N6 (West) takes a copy.
  assert.equal(by("N5"), undefined);
  assert.deepEqual([by("N6").newGroup, by("N6").newGage], ["UH3_West", "West"]);
  assert.equal(plan.splitGroups, 3);
  // A re-run over the result changes nothing: the copies are reused.
  const after = {
    ...input,
    subcatchments: input.subcatchments.map((s) => ({ ...s, oldGage: by(s.name)?.newGage ?? s.oldGage })),
    rdii: input.rdii.map((r) => ({ ...r, group: by(r.node)?.newGroup ?? r.group })),
    groups: { ...input.groups, UH1: { gage: "West", rows, decay: [] }, UH2: { gage: "West", rows, decay: [] }, UH1_East: { gage: "East", rows, decay: [] }, UH2_East: { gage: "East", rows, decay: [] }, UH3_West: { gage: "West", rows, decay: [] } },
  };
  const again = nearestPlan(after);
  assert.equal(again.changed, 0, JSON.stringify(again.rows.filter((r) => r.changed)));
  assert.deepEqual(again.newGroups, []);
});

test("Assign Rain Gages on a model (A1a): the plan from the engine, applied as one step, saved and reopened, undone exactly", async () => {
  const { readFile } = await import("node:fs/promises");
  const { default: create } = await import("../vendor/engine/openswmm_engine.js");
  const { ModelSession } = await import("../model.mjs");
  const decoder = new TextDecoder(),
    encoder = new TextEncoder();
  // Example 1 with a second gage on the east side, a unit hydrograph and RDII at a west and an east node.
  let deck = decoder.decode(await readFile(new URL("fixtures/example1.inp", import.meta.url)));
  deck = deck.replace(/^(RainGage\s+VOLUME.*)$/m, "$1\nG2               VOLUME       0:05         1     TIMESERIES 2-yr");
  deck = deck.replace(/^(RainGage\s+-175\.841.*)$/m, "$1\nG2               1300               600");
  deck += "\n[HYDROGRAPHS]\nUH1 RainGage\nUH1 ALL SHORT 0.02 1 2 0 0 0\nUH1 ALL MEDIUM 0.03 3 3 0 0 0\n\n[RDII]\nJ3 UH1 10\nJ11 UH1 3\n";
  const open = async (inputs) => {
    const s = new ModelSession(await create());
    s.open({ name: "example1.inp", entry: "example1.inp", inputs, anchor: null, split: false });
    return s;
  };
  const s = await open({ "example1.inp": encoder.encode(deck) });
  const original = decoder.decode(s.writeAll()["example1.inp"]);
  const { plan, notes } = s.gageAssignPlan({ subcatchments: true, rdii: true, selected: null });
  assert.deepEqual([notes.usable, notes.unlocated, notes.coincident, notes.rdiiEntries], [2, [], [], 2]);
  const subs = plan.rows.filter((r) => r.kind === "subcatchment");
  assert.equal(subs.length, 7);
  assert.ok(subs.some((r) => r.newGage === "G2") && subs.some((r) => r.newGage === "RainGage"), JSON.stringify(subs));
  const j11 = plan.rows.find((r) => r.object === "J11"),
    j3 = plan.rows.find((r) => r.object === "J3");
  assert.deepEqual([j3.newGage, j3.newGroup, j11.newGage, j11.newGroup], ["RainGage", "UH1", "G2", "UH1_G2"]);
  assert.deepEqual(plan.newGroups, [{ name: "UH1_G2", source: "UH1", gage: "G2" }]);
  // Only the selection: one subcatchment, no RDII.
  const one = s.gageAssignPlan({ subcatchments: true, rdii: false, selected: { subcatchments: [subs[0].object], nodes: [] } }).plan;
  assert.deepEqual(one.rows.map((r) => r.object), [subs[0].object]);
  // Apply: the deck holds the new gages, the copy with UH1's rows and G2, J11 on the copy.
  const { before } = s.assignGages({ subcatchments: true, rdii: true, selected: null });
  const files = s.writeAll(),
    text = decoder.decode(files["example1.inp"]);
  for (const r of subs) assert.match(text, new RegExp("^" + r.object + "\\s+" + r.newGage + "\\s", "m"), r.object);
  assert.match(text, /^UH1_G2\s+G2\s*$/m);
  assert.match(text, /^UH1_G2\s+ALL\s+SHORT\s+0\.02/m);
  assert.match(text, /^J11\s+UH1_G2\s+3/m);
  assert.match(text, /^J3\s+UH1\s+10/m);
  const r = await open(files);
  assert.equal(r.gageAssignPlan({ subcatchments: true, rdii: true, selected: null }).plan.changed, 0, "a re-run changes nothing");
  // Undo puts the deck back as it was.
  s.restoreGageAssignment(before);
  assert.equal(decoder.decode(s.writeAll()["example1.inp"]), original);
});

test("Assign Rain Gages, Interpolated (A1b): generated gages and their blended series in the deck, reused on a re-run, undone exactly", async () => {
  const { readFile } = await import("node:fs/promises");
  const { default: create } = await import("../vendor/engine/openswmm_engine.js");
  const { ModelSession } = await import("../model.mjs");
  const decoder = new TextDecoder(),
    encoder = new TextEncoder();
  // Example 1 with two more gages (east, north-west); each reads the 2-yr series.
  let deck = decoder.decode(await readFile(new URL("fixtures/example1.inp", import.meta.url)));
  deck = deck.replace(/^(RainGage\s+VOLUME.*)$/m, "$1\nG2               VOLUME       0:05         1     TIMESERIES 2-yr\nG3               VOLUME       0:05         1     TIMESERIES 2-yr");
  deck = deck.replace(/^(RainGage\s+-175\.841.*)$/m, "$1\nG2               1500               400\nG3               700                1500");
  const open = async (inputs) => {
    const s = new ModelSession(await create());
    s.open({ name: "example1.inp", entry: "example1.inp", inputs, anchor: null, split: false });
    return s;
  };
  const s = await open({ "example1.inp": encoder.encode(deck) });
  const original = decoder.decode(s.writeAll()["example1.inp"]);
  const options = { method: "interpolated", laplace: false, tolerance: 0.01, subcatchments: true, rdii: false, selected: null };
  const { plan } = s.gageAssignPlan(options);
  assert.equal(plan.error, "");
  assert.ok(plan.generated.length >= 2, JSON.stringify(plan.generated.map((g) => g.gageName)));
  assert.ok(plan.generated.every((g) => /^NNG_\d{3}$/.test(g.gageName) && g.isNew && g.relError <= 1e-9 && g.intervalSec === 300));
  assert.equal(plan.rows.filter((r) => r.kind === "subcatchment").length, 7);
  const { before } = s.assignGages(options);
  assert.ok(before.token, "an Interpolated run is undone from the deck as it was");
  const files = s.writeAll(),
    text = decoder.decode(files["example1.inp"]);
  for (const g of plan.generated) {
    assert.match(text, new RegExp("^" + g.gageName + "\\s+INTENSITY\\s+0:05\\s+1(\\.0+)?\\s+TIMESERIES\\s+" + g.seriesName + "\\s*$", "m"), g.gageName);
    assert.match(text, new RegExp("^" + g.seriesName + "\\s+\\d", "m"));
  }
  for (const r of plan.rows) assert.match(text, new RegExp("^" + r.object + "\\s+" + r.newGage + "\\s", "m"), r.object);
  // A re-run reuses every generated gage and changes nothing.
  const r = await open(files);
  const again = r.gageAssignPlan(options).plan;
  assert.equal(again.changed, 0);
  assert.ok(again.generated.every((g) => g.isUpdate) && !again.staleGages.length, JSON.stringify(again.generated.map((g) => [g.gageName, g.isUpdate])));
  // Undo: the deck as it was.
  s.restoreGageAssignment(before);
  assert.equal(decoder.decode(s.writeAll()["example1.inp"]), original);
});
