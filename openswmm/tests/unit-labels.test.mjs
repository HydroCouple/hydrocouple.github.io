// The project's units in the 2D and transport tables' labels: the session holds its unit system as
// "US" or "SI" (not 0 / 1), so a US model's labels read ft, in/hr, ft², ft²/s and mass/acre — the
// 2D aquifer, initial buildup, curb length, conduit dispersion, a cell's coupled nodes, a vertex's
// coupling and the groundwater options — and an SI model's m, mm/hr, m², m²/s and mass/hectare.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import create from "../vendor/engine/openswmm_engine.js";
import { ModelSession } from "../model.mjs";
import { groundwaterGroups } from "../groundwater-options.mjs";

async function coupled(units) {
  const text = new TextDecoder().decode(await readFile(new URL("../examples/coupled.inp", import.meta.url))).replace(/^FLOW_UNITS\s+CMS/m, "FLOW_UNITS           " + units);
  const s = new ModelSession(await create());
  s.open({ name: "m.inp", entry: "m.inp", inputs: { "m.inp": new TextEncoder().encode(text) }, anchor: null, split: false });
  return s;
}
/** Every label and unit text the tables and groups show. */
function texts(s) {
  const labels = (name) => s.scopedRows(name).columns.map((c) => c.label);
  const fields = (groups) => groups.flatMap((g) => g.fields ?? []).map((f) => (f.label ?? "") + " " + (f.unit ?? ""));
  return [...labels("aquifer"), ...labels("loading"), ...labels("curb"), ...labels("ardDispersion"), ...s.cellCouplings("0").columns.map((c) => c.label), ...fields(s.groups("vertex", "4")), ...fields(groundwaterGroups(s, "gw2d"))].join(" | ");
}

test("a US model's 2D and transport labels are in US units, an SI model's in SI", async () => {
  const us = await coupled("CFS"),
    si = await coupled("CMS");
  assert.deepEqual([us.unitSystem, si.unitSystem], ["US", "SI"]);
  const u = texts(us),
    m = texts(si);
  for (const t of ["Ks (in/hr)", "zs (ft)", "mass/acre", "Curb length (ft)", "Coefficient (ft²/s)", "Area (ft²"]) assert.ok(u.includes(t), t + " in " + u);
  for (const t of ["Ks (mm/hr)", "zs (m)", "mass/hectare", "Curb length (m)", "Coefficient (m²/s)", "Area (m²"]) assert.ok(m.includes(t), t + " in " + m);
  assert.ok(!/mm\/hr|mass\/hectare|\(m\)|m²/.test(u), "no SI unit on the US model: " + u);
  us.close();
  si.close();
});
