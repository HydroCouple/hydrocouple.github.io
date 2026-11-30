// USGS observations (interaction phase O1), offline: the desktop Data plugin's queries, sites in an
// area across pages, the published record, values checked page by page, and the CSV + import
// descriptor the desktop writes. Responses recorded from api.waterdata.usgs.gov on 2026-11-29 (Potomac
// River at Little Falls, USGS-01646500), trimmed, in tests/fixtures/usgs/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { API, sitesUrl, fetchSites, periodUrl, fetchPeriod, valuesUrl, decodePage, fetchValues, observationsCsv, downloadFiles, checkRequest, fitPeriod, defaultPeriod } from "../usgs.mjs";

const fixture = async (name) => JSON.parse(await readFile(new URL("./fixtures/usgs/" + name + ".json", import.meta.url), "utf8"));
/** A fetch that answers from a map of URL → document, recording the URLs asked. */
const fake = (answers) => {
  const asked = [];
  const f = async (href) => {
    asked.push(href);
    const doc = typeof answers === "function" ? answers(href) : answers[href];
    if (doc === undefined) return { ok: false, status: 404, statusText: "Not Found", json: async () => ({}) };
    return { ok: true, status: 200, json: async () => structuredClone(doc) };
  };
  f.asked = asked;
  return f;
};

test("sites in an area: the desktop's query, points only, followed across pages", async () => {
  assert.equal(sitesUrl([-77.2, 38.93, -77.1, 38.99]), API + "monitoring-locations/items?bbox=-77.2%2C38.93%2C-77.1%2C38.99&limit=5000&f=json");
  assert.throws(() => sitesUrl([170, 10, -170, 20]), /does not cross the date line/);
  const [one, two] = [await fixture("sites-1"), await fixture("sites-2")];
  const next = one.links.find((l) => l.rel === "next").href;
  const f = fake({ [sitesUrl([-77.2, 38.93, -77.1, 38.99])]: one, [next]: two });
  const { sites, truncated } = await fetchSites(f, [-77.2, 38.93, -77.1, 38.99]);
  assert.equal(truncated, false);
  assert.equal(sites.length, 9);
  assert.deepEqual(f.asked.length, 2);
  assert.deepEqual(Object.keys(sites[0]), ["id", "title", "type", "lon", "lat", "attributes"]);
  assert.equal(sites[0].id, "USGS-01646210");
  assert.match(sites[0].title, /^POTOMAC RI/);
  assert.ok(sites.every((s) => s.lon > -77.2 && s.lon < -77.1 && s.lat > 38.93 && s.lat < 38.99));
  // Two next links are refused, as the desktop.
  const twice = { ...one, links: [...one.links, { rel: "next", href: next }] };
  await assert.rejects(fetchSites(fake({ [sitesUrl([-77.2, 38.93, -77.1, 38.99])]: twice }), [-77.2, 38.93, -77.1, 38.99]), /ambiguous pagination/);
});

test("the published record of a measurement at the selected sites, in UTC days", async () => {
  const ids = ["USGS-01646500", "USGS-01646502"];
  assert.match(periodUrl(ids, "00060", true), /time-series-metadata\/items\?monitoring_location_id=USGS-01646500%2CUSGS-01646502&parameter_code=00060&computation_period_identifier=Daily&limit=1000&f=json$/);
  const period = await fetchPeriod(fake({ [periodUrl(ids, "00060", true)]: await fixture("meta") }), ids, "00060", true);
  assert.equal(period.begin, "1930-03-01");
  assert.ok(period.end >= "2025-12-31", period.end);
  assert.ok(period.sites.length >= 1 && period.sites.every((s) => ids.includes(s)));
  // A listing for the other interval adds nothing.
  assert.deepEqual(await fetchPeriod(fake({ [periodUrl(ids, "00060", false)]: await fixture("meta") }), ids, "00060", false), { begin: "", end: "", sites: [] });
  await assert.rejects(fetchPeriod(fake({}), Array.from({ length: 501 }, (_, k) => "S" + k), "00060", true), /at most 500 sites/);
  // The period follows the record as the desktop's: outside it, the last 30 days; inside, clamped.
  const record = { begin: "1930-03-01", end: "2026-11-27", sites: ["USGS-01646500"] };
  assert.deepEqual(fitPeriod(record, "2026-11-28", "2026-12-28"), { from: "2026-10-28", to: "2026-11-27" });
  assert.deepEqual(fitPeriod(record, "1920-01-01", "1931-01-01"), { from: "1930-03-01", to: "1931-01-01" });
  assert.deepEqual(fitPeriod({ begin: "2026-11-20", end: "2026-11-27", sites: ["S"] }, "2020-01-01", "2020-02-01"), { from: "2026-11-20", to: "2026-11-27" });
  assert.deepEqual(fitPeriod({ begin: "", end: "", sites: [] }, "2024-01-01", "2024-02-01"), { from: "2024-01-01", to: "2024-02-01" }, "no record: unchanged");
  assert.deepEqual(defaultPeriod(new Date("2026-11-29T12:00:00Z")), { from: "2026-10-30", to: "2026-11-29" });
});

test("values checked page by page as the desktop checks them", async () => {
  const daily = await fixture("daily"),
    site = "USGS-01646500",
    request = { code: "00060", daily: true, from: "2024-06-01", to: "2024-06-10" };
  assert.match(valuesUrl(site, "00060", true, "2024-06-01", "2024-06-10"), /\/daily\/items\?monitoring_location_id=USGS-01646500&parameter_code=00060&datetime=2024-06-01T00%3A00%3A00Z%2F2024-06-10T23%3A59%3A59.999999Z&limit=10000&f=json$/);
  assert.equal(decodePage(daily, request, site).records.length, 10);
  const bad = (change, re) => {
    const doc = structuredClone(daily);
    change(doc.features[3].properties, doc);
    assert.throws(() => decodePage(doc, request, site), re);
  };
  bad((p) => (p.monitoring_location_id = "USGS-01646502"), /different site or parameter/);
  bad((p) => (p.parameter_code = "00065"), /different site or parameter/);
  bad((p) => (p.time = "2024-07-01"), /outside the requested period/);
  bad((p) => (p.time = "2024-06-02T00:00:00"), /invalid or outside/);
  bad((p) => (p.value = "4,370"), /unsupported value/);
  bad((p) => delete p.time_series_id, /missing series identity/);
  const missing = structuredClone(daily);
  missing.features[0].properties.value = null;
  assert.equal(decodePage(missing, request, site).records.length, 10, "a missing value is kept, as missing");
  // Continuous instants carry an offset; a following page is read; a repeated page is refused.
  const cont = await fixture("continuous"),
    creq = { code: "00060", daily: false, from: "2024-06-01", to: "2024-06-01" };
  const first = valuesUrl(site, "00060", false, "2024-06-01", "2024-06-01"),
    second = first + "&cursor=2";
  const page1 = { ...cont, features: cont.features.slice(0, 5), links: [{ rel: "next", href: second }] },
    page2 = { ...cont, features: cont.features.slice(5), links: [] };
  assert.equal((await fetchValues(fake({ [first]: page1, [second]: page2 }), site, creq)).length, 8);
  await assert.rejects(fetchValues(fake({ [first]: { ...page1, links: [{ rel: "next", href: first }] } }), site, creq), /repeated a page/);
  await assert.rejects(fetchValues(fake({}), site, creq), /answered 404/);
});

test("saved as the desktop saves a download: one CSV per site and the import descriptor", async () => {
  const daily = await fixture("daily"),
    sites = (await fixture("sites-1")).features;
  const site = { id: "USGS-01646500", title: "POTOMAC RIVER NEAR WASH, DC LITTLE FALLS PUMP STA", type: "Stream", lon: -77.12763, lat: 38.94977, attributes: { id: "USGS-01646500" } },
    empty = { id: sites[0].id, title: "empty", type: "", lon: 0, lat: 0, attributes: {} };
  const csv = observationsCsv(daily.features).split("\r\n");
  assert.equal(csv[0], "monitoring_location_id,parameter_code,time_series_id,statistic_id,time,value,unit_of_measure,approval_status,qualifier,observation_id,properties_json,geometry_json,time_basis");
  assert.deepEqual(csv.slice(1, -1).map((r) => r.split(",")[4]), ["2024-06-01", "2024-06-02", "2024-06-03", "2024-06-04", "2024-06-05", "2024-06-06", "2024-06-07", "2024-06-08", "2024-06-09", "2024-06-10"], "sorted by time");
  assert.match(csv[1], /^USGS-01646500,00060,2cf409b0d9694c01828f5d4ff14586a5,00003,2024-06-01,\d+,ft\^3\/s,Approved,,[0-9a-f-]+,"\{""time_series_id"".*calendar-date$/);
  assert.equal(csv.at(-1), "", "CRLF after the last row");
  const request = { code: "00060", daily: true, from: "2024-06-01", to: "2024-06-10" };
  const { files, descriptor, count } = downloadFiles({ datasetId: "d-1", request, results: [{ site: empty, records: [] }, { site, records: daily.features }] });
  assert.equal(count, 10);
  assert.deepEqual(Object.keys(files), ["site-2-00060-daily.csv", "timeseries-import.json"], "a site without values has no CSV");
  assert.deepEqual(JSON.parse(files["timeseries-import.json"]), descriptor);
  assert.equal(descriptor.schema, "openswmm.timeseries-import/1");
  assert.equal(descriptor.title, "USGS 00060 — 2024-06-01 to 2024-06-10");
  assert.deepEqual(descriptor.sources.map((s) => [s.path, s.defaults]), [["site-2-00060-daily.csv", { provider: "USGS", collection: "daily", locationId: "USGS-01646500" }]]);
  assert.equal(descriptor.sources[0].columns.sourceSeriesId, "time_series_id");
  assert.deepEqual(descriptor.locations.map((l) => l.id), [sites[0].id, "USGS-01646500"]);
  assert.deepEqual(downloadFiles({ datasetId: "d-2", request, results: [{ site: empty, records: [] }] }).files, {}, "nothing downloaded, nothing saved");
  assert.equal(checkRequest({ ...request, code: "60" }), "Choose a measurement or enter its five-digit USGS parameter code.");
  assert.equal(checkRequest({ ...request, from: "2024-06-31" }), "Enter the period as two dates.");
  assert.equal(checkRequest({ ...request, from: "2024-06-11" }), "The period ends before it starts.");
  assert.equal(checkRequest(request), "");
});
