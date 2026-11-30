/**
 * Time series collections in the project (interaction phase O1b), read as the desktop's
 * TimeSeriesStore::importDescriptor reads them (openswmm.gui src/timeseries/timeseriesstore.cpp): an
 * `openswmm.timeseries-import/1` descriptor and its CSV sources under `observations/<dataset>/`. Rows
 * group into series by provider, collection, site, parameter, source series, statistic and time
 * basis; a series keeps one unit; a value is finite or empty (missing, never zero); an instant needs
 * its UTC offset; a repeated time must repeat the same row (it is skipped) or the collection is
 * refused. Times are UTC milliseconds (a calendar date is its UTC midnight, `timeBasis` says which).
 * No model access.
 */
export const SCHEMA = "openswmm.timeseries-import/1";
const decoder = new TextDecoder();

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF) into rows of cells. */
export function parseCsv(text) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (quoted) throw new Error("An observation CSV ends inside a quoted field.");
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** The project's collections: the folders holding a descriptor, `observations/<dataset>/`. */
export function collectionDirs(inputs) {
  return Object.keys(inputs)
    .filter((p) => /^observations\/[^/]+\/timeseries-import\.json$/.test(p))
    .map((p) => p.slice(0, -"timeseries-import.json".length))
    .sort();
}

const text = (v) => (v instanceof Uint8Array ? decoder.decode(v) : String(v));
const isoDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;

/**
 * One collection: {dir, id, title, provenance, locations: [{id, title, lon, lat, attributes}],
 * series: [{id, title, provider, collection, siteId, parameter, sourceSeriesId, statistic, unit,
 * locationId, timeBasis, count, validCount, first, last}], samples: Map(series id → [{t, value,
 * sourceTime, approval, qualifier}] in time order)}. Throws what the desktop's import refuses.
 */
export function readCollection(inputs, dir) {
  const fail = (m) => {
    throw new Error(dir + ": " + m);
  };
  let d;
  try {
    d = JSON.parse(text(inputs[dir + "timeseries-import.json"]));
  } catch {
    fail("the import descriptor is not JSON.");
  }
  if (d?.schema !== SCHEMA) fail("not an " + SCHEMA + " descriptor.");
  if (!Array.isArray(d.sources) || !d.sources.length) fail("the descriptor names no sources.");
  const locations = [],
    locationIds = new Set();
  for (const l of d.locations ?? []) {
    const id = String(l?.id ?? "");
    if (!id || locationIds.has(id)) fail("empty or duplicate location identity.");
    locationIds.add(id);
    const [lon, lat] = l.geometry?.type === "Point" ? l.geometry.coordinates ?? [] : [];
    locations.push({ id, title: String(l.title || id), lon: Number.isFinite(lon) ? lon : null, lat: Number.isFinite(lat) ? lat : null, attributes: l.attributes ?? {} });
  }
  const series = new Map(),
    samples = new Map();
  for (const source of d.sources) {
    const path = String(source?.path ?? "");
    if (!path || path.includes("/") || !inputs[dir + path]) fail("CSV source " + (path || "(no path)") + " is missing.");
    const rows = parseCsv(text(inputs[dir + path]));
    const headers = rows.shift() ?? [];
    if (headers[0]?.startsWith("﻿")) headers[0] = headers[0].slice(1);
    if (new Set(headers).size !== headers.length || headers.includes("")) fail("CSV headers must be unique and nonempty.");
    const index = {};
    for (const [name, header] of Object.entries(source.columns ?? {})) {
      const k = headers.indexOf(String(header));
      if (k < 0) fail("missing mapped CSV column: " + header + ".");
      index[name] = k;
    }
    if (index.time === undefined || index.value === undefined) fail("map CSV time and value columns explicitly.");
    const defaults = source.defaults ?? {};
    for (const cells of rows) {
      if (cells.length === 1 && cells[0] === "") continue;
      if (cells.length !== headers.length) fail("an observation CSV row has the wrong number of columns.");
      const get = (name) => (index[name] !== undefined ? cells[index[name]] : String(defaults[name] ?? ""));
      const time = get("time"),
        basis = get("timeBasis");
      if (basis !== "instant" && basis !== "calendar-date") fail("specify an explicit instant or calendar-date time basis.");
      let t;
      if (basis === "calendar-date") {
        if (!isoDate(time)) fail("invalid calendar-date observation.");
        t = Date.parse(time + "T00:00:00Z");
      } else {
        t = Date.parse(time);
        if (!/(Z|[+-]\d{2}:\d{2})$/.test(time) || !Number.isFinite(t)) fail("an instant requires an explicit UTC offset.");
      }
      const v = get("value"),
        value = v === "" ? null : Number(v);
      if (value !== null && !Number.isFinite(value)) fail("observation value must be finite or empty.");
      const sourceSeriesId = get("sourceSeriesId") || "series";
      const key = JSON.stringify([get("provider"), get("collection"), get("siteId"), get("parameter"), sourceSeriesId, get("statistic"), basis]);
      let info = series.get(key);
      if (!info) {
        const siteId = get("siteId");
        let locationId = get("locationId");
        if (!locationId && locationIds.has(siteId)) locationId = siteId;
        if (locationId && !locationIds.has(locationId)) fail("a series refers to an unknown location.");
        info = { id: key, title: get("title") || [siteId, get("parameter"), get("statistic")].join(" ").trim() || sourceSeriesId, provider: get("provider"), collection: get("collection"), siteId, parameter: get("parameter"), sourceSeriesId, statistic: get("statistic"), unit: get("unit"), locationId, timeBasis: basis, count: 0, validCount: 0, first: t, last: t };
        series.set(key, info);
        samples.set(key, new Map());
      }
      if (info.unit !== get("unit")) fail("a source series changes units; split it before import.");
      const row = { t, value, sourceTime: time, approval: get("approval"), qualifier: get("qualifier") },
        seen = samples.get(key),
        prior = seen.get(t);
      if (prior) {
        if (prior.value !== row.value || prior.approval !== row.approval || prior.qualifier !== row.qualifier) fail("conflicting observations share a series and timestamp.");
        continue;
      }
      seen.set(t, row);
      info.count++;
      if (value !== null) info.validCount++;
      info.first = Math.min(info.first, t);
      info.last = Math.max(info.last, t);
    }
  }
  const ordered = new Map([...samples].map(([k, m]) => [k, [...m.values()].sort((a, b) => a.t - b.t)]));
  return { dir, id: String(d.datasetId ?? dir), title: String(d.title || dir), provenance: d.provenance ?? {}, locations, series: [...series.values()], samples: ordered };
}

/** Every readable collection of the project; a refused one is reported, not thrown. */
export function readCollections(inputs) {
  const collections = [],
    problems = [];
  for (const dir of collectionDirs(inputs))
    try {
      collections.push(readCollection(inputs, dir));
    } catch (e) {
      problems.push(e.message);
    }
  return { collections, problems };
}

const day = (t) => new Date(t).toISOString().slice(0, 10);
/** A series' period as text: dates for daily series, UTC minutes for instants. */
export function periodText(s) {
  const f = (t) => (s.timeBasis === "calendar-date" ? day(t) : new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC");
  return s.count ? f(s.first) + " to " + f(s.last) : "no samples";
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
/** One series' samples as CSV (the browser's Export): its identity on each row, missing values empty. */
export function seriesCsv(s, rows) {
  let out = "site,parameter,statistic,source_series,unit,time,value,approval,qualifier\r\n";
  for (const r of rows) out += [s.siteId, s.parameter, s.statistic, s.sourceSeriesId, s.unit, r.sourceTime, r.value ?? "", r.approval, r.qualifier].map(csvCell).join(",") + "\r\n";
  return out;
}

const HOUR = 3600000,
  DAY = 24 * HOUR;
/**
 * Calendar ticks over UTC milliseconds [t0, t1], about `count` of them: whole hours, days, months or
 * years, whichever step gives at most `count`. Returns {ticks, label(t)} (UTC labels).
 */
export function dateTicks(t0, t1, count = 6) {
  const span = Math.max(1, t1 - t0),
    iso = (t) => new Date(t).toISOString();
  const fixed = [
    [HOUR, 1],
    [HOUR, 3],
    [HOUR, 6],
    [HOUR, 12],
    [DAY, 1],
    [DAY, 2],
    [DAY, 7],
  ].find(([unit, k]) => span / (unit * k) <= count);
  if (fixed) {
    const step = fixed[0] * fixed[1],
      ticks = [];
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) ticks.push(t);
    return { ticks, label: fixed[0] === HOUR ? (t) => iso(t).slice(5, 16).replace("T", " ") : (t) => iso(t).slice(0, 10) };
  }
  const months = [1, 2, 3, 6, 12, 24, 60, 120].find((k) => span / (k * 30.44 * DAY) <= count) ?? 240;
  const start = new Date(t0),
    ticks = [];
  let y = start.getUTCFullYear(),
    m = start.getUTCMonth();
  m = Math.ceil((y * 12 + m + (start.getUTCDate() > 1 || t0 % DAY ? 1 : 0)) / months) * months;
  for (let t = Date.UTC(Math.floor(m / 12), m % 12, 1); t <= t1; m += months, t = Date.UTC(Math.floor(m / 12), m % 12, 1)) ticks.push(t);
  return { ticks, label: months >= 12 ? (t) => iso(t).slice(0, 4) : (t) => iso(t).slice(0, 7) };
}
