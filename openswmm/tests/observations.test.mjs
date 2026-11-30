// Time series collections (interaction phase O1b): what a download saves (usgs.mjs downloadFiles) read
// back as the desktop's import reads it — series grouped by identity, times as UTC milliseconds, a
// missing value kept missing — and the desktop's refusals; the browser's period text and CSV export.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { downloadFiles } from "../usgs.mjs";
import { parseCsv, collectionDirs, readCollection, readCollections, periodText, seriesCsv, dateTicks } from "../observations.mjs";

const fixture = async (name) => JSON.parse(await readFile(new URL("./fixtures/usgs/" + name + ".json", import.meta.url), "utf8"));
const encoder = new TextEncoder();
const site = (id) => ({ id, title: id + " title", type: "Stream", lon: -77.1, lat: 38.9, attributes: { id } });
/** A project's inputs holding one download (daily at one site, continuous at another). */
async function project() {
  const daily = await fixture("daily"),
    cont = await fixture("continuous");
  daily.features[2].properties.value = null; // a missing value
  const a = downloadFiles({ datasetId: "d-daily", request: { code: "00060", daily: true, from: "2024-06-01", to: "2024-06-10" }, results: [{ site: site("USGS-01646500"), records: daily.features }] });
  const b = downloadFiles({ datasetId: "d-cont", request: { code: "00060", daily: false, from: "2024-06-01", to: "2024-06-01" }, results: [{ site: site("USGS-01646500"), records: cont.features }] });
  const inputs = { "m.inp": encoder.encode("[TITLE]\n") };
  for (const [dir, files] of [["observations/d-daily/", a.files], ["observations/d-cont/", b.files]]) for (const [n, t] of Object.entries(files)) inputs[dir + n] = encoder.encode(t);
  return inputs;
}

test("CSV: quoted fields, doubled quotes, CRLF and LF", () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,"x,""y""",\r\n2,"line\nbreak",z\n'), [["a", "b", "c"], ["1", 'x,"y"', ""], ["2", "line\nbreak", "z"]]);
  assert.throws(() => parseCsv('a,"b'), /inside a quoted field/);
});

test("a download read back as the desktop's import reads it", async () => {
  const inputs = await project();
  assert.deepEqual(collectionDirs(inputs), ["observations/d-cont/", "observations/d-daily/"]);
  const c = readCollection(inputs, "observations/d-daily/");
  assert.equal(c.id, "d-daily");
  assert.equal(c.title, "USGS 00060 — 2024-06-01 to 2024-06-10");
  assert.deepEqual(c.locations.map((l) => [l.id, l.lon, l.lat]), [["USGS-01646500", -77.1, 38.9]]);
  assert.equal(c.series.length, 1);
  const s = c.series[0];
  assert.deepEqual([s.provider, s.collection, s.siteId, s.parameter, s.statistic, s.unit, s.locationId, s.timeBasis, s.count, s.validCount], ["USGS", "daily", "USGS-01646500", "00060", "00003", "ft^3/s", "USGS-01646500", "calendar-date", 10, 9]);
  const rows = c.samples.get(s.id);
  assert.deepEqual(rows.map((r) => r.sourceTime), ["2024-06-01", "2024-06-02", "2024-06-03", "2024-06-04", "2024-06-05", "2024-06-06", "2024-06-07", "2024-06-08", "2024-06-09", "2024-06-10"]);
  assert.equal(rows[0].t, Date.UTC(2024, 5, 1));
  assert.equal(rows.filter((r) => r.value === null).length, 1, "missing stays missing");
  assert.equal(periodText(s), "2024-06-01 to 2024-06-10");
  const k = readCollection(inputs, "observations/d-cont/").series[0];
  assert.deepEqual([k.timeBasis, k.statistic, k.count], ["instant", "00011", 8]);
  assert.equal(periodText(k), "2024-06-01 00:00 UTC to 2024-06-01 01:45 UTC");
  const csv = seriesCsv(s, rows).split("\r\n");
  assert.equal(csv[0], "site,parameter,statistic,source_series,unit,time,value,approval,qualifier");
  assert.match(csv[1], /^USGS-01646500,00060,00003,2cf409b0d9694c01828f5d4ff14586a5,ft\^3\/s,2024-06-01,\d+,Approved,$/);
  assert.equal(csv.length, 12);
});

test("refused as the desktop refuses, one collection at a time", async () => {
  const inputs = await project(),
    dir = "observations/d-daily/",
    csvName = Object.keys(inputs).find((p) => p.startsWith(dir) && p.endsWith(".csv"));
  const edit = (f) => {
    const copy = { ...inputs },
      lines = new TextDecoder().decode(inputs[csvName]).split("\r\n");
    f(lines);
    copy[csvName] = encoder.encode(lines.join("\r\n"));
    return copy;
  };
  const cell = (line, k, v) => {
    const cells = parseCsv(line)[0];
    cells[k] = v;
    return cells.map((c) => (/[",]/.test(c) ? '"' + c.replaceAll('"', '""') + '"' : c)).join(",");
  };
  const refused = (copy, re) => assert.throws(() => readCollection(copy, dir), re);
  refused(edit((l) => (l[1] = cell(l[1], 5, "abc"))), /finite or empty/);
  refused(edit((l) => (l[1] = cell(l[1], 6, "m^3/s"))), /changes units/);
  refused(edit((l) => (l[1] = cell(l[1], 4, "2024-06-31"))), /invalid calendar-date/);
  refused(edit((l) => l.splice(2, 0, cell(l[1], 5, "1"))), /conflicting observations/);
  assert.equal(readCollection(edit((l) => l.splice(2, 0, l[1])), dir).series[0].count, 10, "a repeated identical row is skipped");
  const d = JSON.parse(new TextDecoder().decode(inputs[dir + "timeseries-import.json"]));
  refused({ ...inputs, [dir + "timeseries-import.json"]: encoder.encode(JSON.stringify({ ...d, schema: "x" })) }, /not an openswmm\.timeseries-import\/1/);
  refused({ ...inputs, [dir + "timeseries-import.json"]: encoder.encode(JSON.stringify({ ...d, locations: [] })) }, /unknown location/);
  // One refused collection is reported; the others still read.
  const r = readCollections(edit((l) => (l[1] = cell(l[1], 5, "abc"))));
  assert.deepEqual(r.collections.map((c) => c.id), ["d-cont"]);
  assert.match(r.problems[0], /^observations\/d-daily\/: observation value must be finite or empty\.$/);
});

test("calendar ticks: hours, days, months or years, about six, in UTC", () => {
  const at = (s) => Date.parse(s);
  const hours = dateTicks(at("2024-06-01T00:00:00Z"), at("2024-06-01T23:45:00Z"));
  assert.deepEqual(hours.ticks.map(hours.label), ["06-01 00:00", "06-01 06:00", "06-01 12:00", "06-01 18:00"]);
  const days = dateTicks(at("2024-06-01T00:00:00Z"), at("2024-06-10T00:00:00Z"));
  assert.deepEqual(days.ticks.map(days.label), ["2024-06-02", "2024-06-04", "2024-06-06", "2024-06-08", "2024-06-10"], "steps aligned to whole multiples since 1970");
  const months = dateTicks(at("2024-01-15T00:00:00Z"), at("2024-12-20T00:00:00Z"));
  assert.deepEqual(months.ticks.map(months.label), ["2024-03", "2024-05", "2024-07", "2024-09", "2024-11"]);
  const years = dateTicks(at("1930-03-01T00:00:00Z"), at("2026-11-27T00:00:00Z"));
  assert.deepEqual(years.ticks.map(years.label), ["1940", "1960", "1980", "2000", "2020"]);
  for (const r of [hours, days, months, years]) assert.ok(r.ticks.length >= 2 && r.ticks.length <= 6);
});
