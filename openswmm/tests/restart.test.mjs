// [RESTART] on the Files card (interaction phase E3d-7): recording a run's states (file, format,
// when, checkpoint) and starting a run from a saved state (a project file, its run and record, initial
// conditions or continuing) — checked, written, reopened, undo; a run records into the project and a
// later run starts from that file (one engine run at a time).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { simulate } from "../simulation.mjs";
import { groupValues } from "../properties.mjs";

const decoder = new TextDecoder(),
  encoder = new TextEncoder();
const example1 = () => readFile(new URL("./fixtures/example1.inp", import.meta.url), "utf8");
async function open(text, extra = {}) {
  const session = new ModelSession(await create());
  session.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": encoder.encode(text), ...extra }, anchor: null, split: false });
  return session;
}
function lines(text, section) {
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const u = line.split(";;")[0].trim();
    if (line.trim().startsWith("[")) on = line.trim().toUpperCase() === section;
    else if (on && u) out.push(u.split(/\s+/).join(" "));
  }
  return out;
}
const group = (s, key) => s.groups("files", null).find((g) => g.key === key);
const set = (s, key, changes) => s.setGroup("files", null, key, { ...groupValues(group(s, key)), ...changes });
const run = async (text, extra = {}) => simulate(await create(), { name: "m.inp", entry: "m.inp", inputs: { "m.inp": encoder.encode(text), ...extra }, anchor: null, split: false });

test("recording restart states: file, format, when, checkpoint — checked, written, reopened, undo", async () => {
  const s = await open(await example1());
  assert.deepEqual(s.groups("files", null).map((g) => g.key), ["files", "restart", "restartRecord"]);
  const before = groupValues(group(s, "restartRecord"));
  assert.deepEqual(before, { file: "", format: "", atEnd: "NO", every: "", dates: "", continuation: "NO" });
  const refuse = (changes, re) => assert.throws(() => set(s, "restartRecord", changes), re);
  refuse({ file: "states.h5", atEnd: "YES" }, /Choose the format to record in/);
  refuse({ file: "states.h5", format: "HDF5" }, /Choose when to record/);
  refuse({ format: "HDF5" }, /Name the file to record into/);
  refuse({ file: "/abs/states.h5", format: "HDF5", atEnd: "YES" }, /relative to the project/);
  refuse({ file: "states.h5", format: "HDF5", dates: "13/40/1998" }, /Not a date: 13\/40\/1998/);
  refuse({ file: "states.h5", format: "HDF5", every: -5 }, /0 or more minutes/);
  set(s, "restartRecord", { file: "states.h5", format: "HDF5", atEnd: "YES", every: 60, dates: "01/01/1998 02:00", continuation: "YES" });
  const out = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(out, "[RESTART]"), ['RECORD_FILE "states.h5"', "RECORD_FORMAT HDF5", "RECORD_AT END", "RECORD_AT 01/01/1998 02:00:00", "RECORD_EVERY 01:00:00", "RECORD_CONTINUATION YES"]);
  const t = await open(out);
  assert.deepEqual(groupValues(group(t, "restartRecord")), { file: "states.h5", format: "HDF5", atEnd: "YES", every: 60, dates: "01/01/1998 02:00:00", continuation: "YES" });
  s.setGroup("files", null, "restartRecord", before); // undo
  assert.deepEqual(lines(decoder.decode(s.writeAll()["m.inp"]), "[RESTART]"), []);
});

test("a run records into the project; a later run starts from it (initial conditions, or continuing with a checkpoint)", async () => {
  const text = await example1();
  for (const [format, file] of [["HDF5", "states.h5"], ["GEOPACKAGE", "states.gpkg"]]) {
    const recordedRun = await run(text + "\n[RESTART]\nRECORD_FILE " + file + "\nRECORD_FORMAT " + format + "\nRECORD_AT END\n");
    assert.equal(recordedRun.recorded, file, format + ": the run names the file it recorded");
    const s = await open(text, { [file]: recordedRun.files[file] });
    const g = group(s, "restart");
    assert.deepEqual(g.fields[0].choices.map(([v]) => v), ["", file]);
    set(s, "restart", { source: file });
    const shown = group(s, "restart");
    assert.match(shown.note, new RegExp(file.replace(".", "\\.") + ": " + format + ", 1 run, 1 saved state \\(the latest at 01/02/1998 06:00:00\\)"));
    assert.equal(shown.fields[2].choices.length, 2, "the latest, and its one record");
    assert.throws(() => set(s, "restart", { source: file, mode: "CONTINUE" }), /recorded without the engine checkpoint/);
    const out = decoder.decode(s.writeAll()["m.inp"]);
    assert.deepEqual(lines(out, "[RESTART]"), ['SOURCE_FILE "' + file + '"', "SOURCE_RECORD LATEST", "MODE INITIAL_CONDITIONS"]);
    const restarted = await run(out, { [file]: recordedRun.files[file] });
    assert.equal(restarted.seconds, recordedRun.seconds, format + ": the restarted run ran its period");
  }
  // Recorded with the checkpoint, a later run can continue (a model the checkpoint covers: no quality).
  const network = await readFile(new URL("../examples/network.inp", import.meta.url), "utf8");
  const withCheckpoint = await run(network + "\n[RESTART]\nRECORD_FILE states.h5\nRECORD_FORMAT HDF5\nRECORD_AT 01/01/2026 03:00:00\nRECORD_CONTINUATION YES\n");
  assert.equal(withCheckpoint.recorded, "states.h5");
  assert.match(withCheckpoint.resumeRefusal, /engine checkpoint \(\[RESTART\]\)/, "no stop-and-resume session alongside it");
  const s = await open(network, { "states.h5": withCheckpoint.files["states.h5"] });
  set(s, "restart", { source: "states.h5", mode: "CONTINUE" });
  const continuing = decoder.decode(s.writeAll()["m.inp"]);
  assert.deepEqual(lines(continuing, "[RESTART]"), ['SOURCE_FILE "states.h5"', "SOURCE_RECORD LATEST", "MODE CONTINUE"]);
  const continued = await run(continuing, { "states.h5": withCheckpoint.files["states.h5"] });
  assert.ok(continued.files["run/model.rpt"], "the continued run reports");
  assert.throws(() => set(s, "restart", { source: "nope.h5" }), /nope\.h5 is not one of the project's files/);
  set(s, "restart", { source: "" });
  assert.deepEqual(lines(decoder.decode(s.writeAll()["m.inp"]), "[RESTART]"), []);
});
