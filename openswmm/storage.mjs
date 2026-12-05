/**
 * Where the workbench keeps a project's files and what it sends over the network (Plan D2, model layer, no DOM): the
 * open project's inputs and its last run's outputs with their sizes, and the fixed list of every service the page
 * contacts. tests/storage.test.mjs scans the workbench's own code so that list names every host it reaches.
 */

/** The name of this browser's database that keeps projects (project.mjs), shown in the panel. */
export const databaseName = "openswmm-workbench";

/** The project's files: {inputs, outputs: [{path, bytes, data}], files, bytes}; none without a project. */
export function storageSummary(project, run) {
  const list = (files) => Object.entries(files || {}).map(([path, data]) => ({ path, bytes: data.byteLength, data }));
  const inputs = list(project?.inputs),
    outputs = list(run?.files),
    all = [...inputs, ...outputs];
  return { inputs, outputs, files: all.length, bytes: all.reduce((s, f) => s + f.bytes, 0) };
}

/** A size in decimal units, as the Finder and Explorer show them: 999 B, 1.5 KB, 3.4 MB, 1.2 GB. */
export function formatBytes(n) {
  if (n < 1000) return n + " B";
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1000,
    i = 0;
  for (; v >= 999.5 && i < units.length - 1; i++) v /= 1000; // 999,999 B is 1.0 MB, not 1000 KB
  return (v < 10 ? v.toFixed(1) : Math.round(v).toString()) + " " + units[i];
}

/** The status bar's line for a summary (null: no project open). */
export function storageLine(summary) {
  if (!summary) return "On this device: no project open";
  return "On this device: " + summary.files + (summary.files === 1 ? " file" : " files") + " · " + formatBytes(summary.bytes);
}

/**
 * What leaves this device, and when: each service the workbench contacts, with its hosts (as the browser's network
 * panel shows them) and what it sees. Model files, results and exports are never sent. The workbench's own files
 * come from the site it is served from (same origin, not listed by host).
 */
export const networkUses = [
  {
    what: "Basemap tiles and 3D buildings, while a basemap is shown",
    who: "Mapbox (its map library, tiles and its count of map loads), OpenStreetMap, Esri World Imagery, or a tile server you add",
    hosts: ["api.mapbox.com", "events.mapbox.com", "tile.openstreetmap.org", "server.arcgisonline.com"],
    sees: "They see the map area shown.",
  },
  {
    what: "Fetch terrain, when you use it",
    who: "USGS 3DEP, AWS Terrain Tiles or OpenTopography (with your API key)",
    hosts: ["elevation.nationalmap.gov", "s3.amazonaws.com", "portal.opentopography.org"],
    sees: "They see the terrain area's extent.",
  },
  {
    what: "Observations, when you add them",
    who: "USGS Water Data",
    hosts: ["api.waterdata.usgs.gov"],
    sees: "It sees the stations and dates asked for.",
  },
  {
    what: "Page-view analytics",
    who: "Cloudflare Web Analytics",
    hosts: ["static.cloudflareinsights.com", "cloudflareinsights.com"],
    sees: "It learns that this page was visited and receives no model data.",
  },
];
