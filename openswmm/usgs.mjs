/**
 * USGS observations (interaction phase O1), as the desktop's Data plugin (openswmm.gui.data Catalog.cpp,
 * PayloadDownload.cpp): monitoring sites in an area, the published record of a measurement at chosen
 * sites, and their daily or continuous values from the USGS Water Data OGC API
 * (api.waterdata.usgs.gov, which answers browsers). The values are checked page by page as the desktop
 * checks them and saved as the desktop saves them: one CSV per site and an
 * `openswmm.timeseries-import/1` descriptor, so the desktop can import the same files. No model access;
 * `fetch` is passed in.
 */
export const API = "https://api.waterdata.usgs.gov/ogcapi/v1/collections/";
export const MAX_SITES = 5000;
export const MAX_RECORD_SITES = 500;
const MAX_RECORDS = 10000; // one page, as the desktop's limit
const MAX_PAGES = 1000;
/** The measurements the desktop lists; any five-digit USGS parameter code is accepted too. */
export const measurements = [
  ["00060", "Streamflow (00060)"],
  ["00065", "Gage height (00065)"],
  ["00010", "Water temperature (00010)"],
];
export const isParameterCode = (code) => /^\d{5}$/.test(String(code));

const isoDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
const url = (collection, params) => API + collection + "/items?" + new URLSearchParams(params).toString();

/** The sites query of a WGS84 box [west, south, east, north]; refused across the date line or too large. */
export function sitesUrl([west, south, east, north], limit = MAX_SITES) {
  if (![west, south, east, north].every(Number.isFinite) || west >= east || south >= north) throw new Error("Use a WGS84 area that does not cross the date line.");
  if (west < -180 || east > 180 || south < -90 || north > 90) throw new Error("Use a WGS84 area that does not cross the date line.");
  const g = (v) => String(+v.toPrecision(15));
  return url("monitoring-locations", { bbox: [west, south, east, north].map(g).join(","), limit: String(Math.min(Math.max(1, limit), MAX_SITES)), f: "json" });
}

/** The point sites of one page: {id, title, type, lon, lat, attributes}, duplicates and non-points dropped. */
export function parseSites(doc, seen = new Set()) {
  if (doc?.type !== "FeatureCollection" || !Array.isArray(doc.features)) throw new Error("The service response has no supported catalog records.");
  const sites = [];
  for (const f of doc.features) {
    const p = f?.properties ?? {},
      id = String(f?.id ?? p.id ?? "");
    const [lon, lat] = f?.geometry?.type === "Point" ? f.geometry.coordinates ?? [] : [];
    if (!id || seen.has(id) || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    seen.add(id);
    sites.push({ id, title: String(p.monitoring_location_name ?? id), type: String(p.site_type ?? ""), lon, lat, attributes: p });
  }
  return sites;
}

/** The single next-page link, or null; two are refused (as the desktop). */
export function nextLink(doc) {
  const next = (doc?.links ?? []).filter((l) => l?.rel === "next");
  if (next.length > 1 || (next.length && !next[0].href)) throw new Error("The observation service returned ambiguous pagination links.");
  return next.length ? String(next[0].href) : null;
}

async function getJson(fetchImpl, href, signal) {
  if (!href.startsWith(API)) throw new Error("Only the USGS Water Data API is read.");
  for (let attempt = 0; ; attempt++) {
    const r = await fetchImpl(href, { signal, headers: { Accept: "application/geo+json, application/json" } });
    if ((r.status === 429 || r.status === 503) && attempt < 3) {
      await new Promise((ok) => setTimeout(ok, 1000 * 2 ** attempt));
      continue;
    }
    if (!r.ok) throw new Error("The USGS service answered " + r.status + (r.statusText ? " " + r.statusText : "") + ".");
    return r.json();
  }
}

/** The sites in a WGS84 box, following pages up to MAX_SITES: {sites, truncated}. */
export async function fetchSites(fetchImpl, box, { signal } = {}) {
  const seen = new Set(),
    sites = [];
  let href = sitesUrl(box),
    pages = 0;
  while (href) {
    const doc = await getJson(fetchImpl, href, signal);
    sites.push(...parseSites(doc, seen));
    href = nextLink(doc);
    if (sites.length >= MAX_SITES || ++pages >= MAX_PAGES) return { sites: sites.slice(0, MAX_SITES), truncated: !!href };
  }
  return { sites, truncated: false };
}

/** The published-record query of a measurement at sites (Daily or Points). */
export function periodUrl(siteIds, code, daily) {
  return url("time-series-metadata", { monitoring_location_id: siteIds.join(","), parameter_code: code, computation_period_identifier: daily ? "Daily" : "Points", limit: "1000", f: "json" });
}

/** Merge one record listing into `period` {begin, end, sites} (UTC dates), as the desktop's mergeRecordPeriod. */
export function mergePeriod(doc, code, daily, period = { begin: "", end: "", sites: [] }) {
  if (doc?.type !== "FeatureCollection" || !Array.isArray(doc.features)) throw new Error("The record listing is not a feature collection.");
  const interval = daily ? "Daily" : "Points";
  for (const f of doc.features) {
    const p = f?.properties ?? {},
      site = String(p.monitoring_location_id ?? ""),
      begin = Date.parse(p.begin),
      end = Date.parse(p.end);
    if (!site || p.parameter_code !== code || p.computation_period_identifier !== interval || !Number.isFinite(begin) || !Number.isFinite(end) || end < begin) continue;
    const first = new Date(begin).toISOString().slice(0, 10),
      last = new Date(end).toISOString().slice(0, 10);
    if (!period.begin || first < period.begin) period.begin = first;
    if (!period.end || last > period.end) period.end = last;
    if (!period.sites.includes(site)) period.sites = [...period.sites, site].sort();
  }
  return period;
}

/** The published record of a measurement at up to MAX_RECORD_SITES sites. */
export async function fetchPeriod(fetchImpl, siteIds, code, daily, { signal } = {}) {
  if (siteIds.length > MAX_RECORD_SITES) throw new Error("Select at most " + MAX_RECORD_SITES + " sites to check their published record.");
  let period = { begin: "", end: "", sites: [] },
    href = periodUrl(siteIds, code, daily),
    pages = 0;
  while (href) {
    const doc = await getJson(fetchImpl, href, signal);
    period = mergePeriod(doc, code, daily, period);
    href = nextLink(doc);
    if (++pages > 20) throw new Error("The record listing has too many pages.");
  }
  return period;
}

/** The values query of one site, inclusive UTC days. */
export function valuesUrl(site, code, daily, from, to) {
  return url(daily ? "daily" : "continuous", { monitoring_location_id: site, parameter_code: code, datetime: from + "T00:00:00Z/" + to + "T23:59:59.999999Z", limit: String(MAX_RECORDS), f: "json" });
}

/**
 * One page of values for `request` {code, daily, from, to} at `site`, checked as the desktop's
 * decodePage: a page naming another site or parameter, an invalid or offset-less instant, a time
 * outside the period, a value that is not a number (null is kept as missing) or a row without its
 * series identity refuses the whole page. Returns {records, next}.
 */
export function decodePage(doc, request, site) {
  if (doc?.type !== "FeatureCollection" || !Array.isArray(doc.features)) throw new Error("The observation service did not return a GeoJSON feature collection.");
  if (doc.features.length > MAX_RECORDS) throw new Error("The observation response exceeds the record limit. Choose a shorter period.");
  for (const f of doc.features) {
    const p = f?.properties ?? {};
    if (p.monitoring_location_id !== site || p.parameter_code !== request.code) throw new Error("An observation response contains a different site or parameter; nothing from that page was saved.");
    const t = String(p.time ?? "");
    const dateOnly = request.daily && t.length === 10 && isoDate(t),
      offset = /(Z|[+-]\d{2}:\d{2})$/.test(t),
      day = dateOnly ? t : offset && Number.isFinite(Date.parse(t)) ? new Date(Date.parse(t)).toISOString().slice(0, 10) : "";
    if (!day || day < request.from || day > request.to) throw new Error("An observation timestamp is invalid or outside the requested period.");
    const v = p.value;
    if (v === undefined || (v !== null && !Number.isFinite(Number(v))) || v === "" || !p.time_series_id) throw new Error("An observation has an unsupported value or missing series identity.");
  }
  return { records: doc.features, next: nextLink(doc) };
}

/** Every value of one site, following next links (each page checked; a repeated page is refused). */
export async function fetchValues(fetchImpl, site, request, { signal } = {}) {
  const records = [],
    seen = new Set();
  let href = valuesUrl(site, request.code, request.daily, request.from, request.to);
  while (href) {
    if (seen.has(href) || seen.size >= MAX_PAGES) throw new Error("The observation service repeated a page.");
    seen.add(href);
    const page = decodePage(await getJson(fetchImpl, href, signal), request, site);
    records.push(...page.records);
    href = page.next;
  }
  return records;
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
const instant = (t) => (String(t).length === 10 ? Date.parse(t + "T00:00:00Z") : Date.parse(t));
const fields = ["monitoring_location_id", "parameter_code", "time_series_id", "statistic_id", "time", "value", "unit_of_measure", "approval_status", "qualifier"];

/** The desktop's observation CSV: sorted by series, statistic and time; CRLF; nulls kept empty. */
export function observationsCsv(records) {
  const rows = [...records].sort((a, b) => {
    const p = a.properties,
      q = b.properties;
    for (const k of ["time_series_id", "statistic_id"]) {
      const x = String(p[k] ?? ""),
        y = String(q[k] ?? "");
      if (x !== y) return x < y ? -1 : 1;
    }
    return instant(p.time) - instant(q.time);
  });
  let out = fields.join(",") + ",observation_id,properties_json,geometry_json,time_basis\r\n";
  for (const f of rows) {
    const p = f.properties;
    out += [...fields.map((k) => csvCell(p[k])), csvCell(f.id), csvCell(JSON.stringify(p)), csvCell(JSON.stringify(f.geometry ?? {})), String(p.time).length === 10 ? "calendar-date" : "instant"].join(",") + "\r\n";
  }
  return out;
}

const columns = {
  siteId: "monitoring_location_id",
  parameter: "parameter_code",
  sourceSeriesId: "time_series_id",
  statistic: "statistic_id",
  time: "time",
  value: "value",
  unit: "unit_of_measure",
  approval: "approval_status",
  qualifier: "qualifier",
  observationId: "observation_id",
  properties: "properties_json",
  geometry: "geometry_json",
  timeBasis: "time_basis",
};

/**
 * The files of a download, as the desktop's plugin writes them: per site with values
 * `site-<n>-<code>-<daily|continuous>.csv`, and `timeseries-import.json`. `results` is
 * [{site, records}] in selection order. Returns {files: {name: text}, descriptor, count}.
 */
export function downloadFiles({ datasetId, request, results }) {
  const kind = request.daily ? "daily" : "continuous",
    files = {},
    sources = [];
  let count = 0;
  results.forEach(({ site, records }, k) => {
    if (!records.length) return;
    const path = "site-" + (k + 1) + "-" + request.code + "-" + kind + ".csv";
    files[path] = observationsCsv(records);
    count += records.length;
    sources.push({ path, columns, defaults: { provider: "USGS", collection: kind, locationId: site.id }, metadata: site.attributes ?? {} });
  });
  const descriptor = {
    schema: "openswmm.timeseries-import/1",
    datasetId,
    title: "USGS " + request.code + " — " + request.from + " to " + request.to,
    provenance: { provider: "USGS", collection: kind, review: { area: request.area ?? null, parameterCode: request.code, from: request.from, to: request.to } },
    sources,
    locations: results.map(({ site }) => ({ id: site.id, title: site.title, geometry: { type: "Point", coordinates: [site.lon, site.lat] }, attributes: site.attributes ?? {} })),
  };
  if (count) files["timeseries-import.json"] = JSON.stringify(descriptor, null, 2) + "\n";
  return { files, descriptor, count };
}

/** Check a download request {code, daily, from, to}; returns the problem or "". */
export function checkRequest(request) {
  if (!isParameterCode(request.code)) return "Choose a measurement or enter its five-digit USGS parameter code.";
  if (!isoDate(request.from) || !isoDate(request.to)) return "Enter the period as two dates.";
  if (request.from > request.to) return "The period ends before it starts.";
  return "";
}

const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
/** The period `from`–`to` (ISO dates) inside a published record, as the desktop's applyPeriod: outside it, the record's last 30 days. */
export function fitPeriod(period, from, to) {
  if (!period.sites.length) return { from, to };
  if (!(to >= period.begin) || !(from <= period.end)) return { from: addDays(period.end, -30) > period.begin ? addDays(period.end, -30) : period.begin, to: period.end };
  const clamp = (d) => (d < period.begin ? period.begin : d > period.end ? period.end : d);
  return { from: clamp(from), to: clamp(to) };
}
/** Today and 30 days before, as the desktop's start: ISO dates. */
export function defaultPeriod(now = new Date()) {
  const to = now.toISOString().slice(0, 10);
  return { from: addDays(to, -30), to };
}
