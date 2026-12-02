/**
 * A new, blank project (Plan B1; the desktop's File → New, swmmvis.cpp onNewProject: an untitled model with no
 * objects, starting today at midnight and ending 24 h later). Owner decisions: SI units (FLOW_UNITS CMS) in
 * WGS 84 / UTM zone 16N (EPSG:32616), the map on Cincinnati: the deck's [MAP] DIMENSIONS are a 20 by 14 km extent
 * around the city, which the map fits while the model has no objects. The engine opens a deck with no objects and
 * writes its CRS and [MAP] back; a run needs a network (with an outfall) or a 2D mesh. Pure functions, no DOM.
 */

/** Cincinnati (city center) and the same point in UTM zone 16N (proj4: E 715,141.2, N 4,331,165.0). */
export const cincinnati = { lat: 39.1031, lon: -84.512, utm: [715141, 4331165] };
/** The blank project's map extent ([MAP] DIMENSIONS: x1 y1 x2 y2, meters): 20 km east-west, 14 km north-south. */
export const blankExtent = [cincinnati.utm[0] - 10000, cincinnati.utm[1] - 7000, cincinnati.utm[0] + 10000, cincinnati.utm[1] + 7000];
export const blankCrs = "EPSG:32616";

/** A local calendar date as SWMM writes it (MM/DD/YYYY). */
const swmmDate = (d) => [d.getMonth() + 1, d.getDate()].map((v) => String(v).padStart(2, "0")).join("/") + "/" + d.getFullYear();

/** The blank deck: a title, the options (units, CRS, today's midnight to 24 h later) and the map extent. */
export function blankDeck(today = new Date()) {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()),
    end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  return [
    "[TITLE]",
    "Untitled",
    "",
    "[OPTIONS]",
    "FLOW_UNITS           CMS",
    "CRS                  " + blankCrs,
    "START_DATE           " + swmmDate(start),
    "START_TIME           00:00:00",
    "REPORT_START_DATE    " + swmmDate(start),
    "REPORT_START_TIME    00:00:00",
    "END_DATE             " + swmmDate(end),
    "END_TIME             00:00:00",
    "",
    "[MAP]",
    "DIMENSIONS " + blankExtent.join(" "),
    "UNITS      Meters",
    "",
  ].join("\n");
}

/** The blank project, as install() takes it. */
export function blankProject(today = new Date()) {
  return { name: "Untitled", entry: "untitled.inp", inputs: { "untitled.inp": new TextEncoder().encode(blankDeck(today)) }, anchor: null, split: false };
}
