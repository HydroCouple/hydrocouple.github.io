/**
 * Channel burn-in as the mesh worker runs it (worker.mjs; no DOM, no engine): a raster layer burned and written back as
 * a GeoTIFF with its report (a raster layer's "Burn channels into" action), the DTM burned before Generate mesh meshes
 * it, and the lines both report. The profiles come from the editing session (model.mjs burnProfiles), in the mesh's
 * frame with their options; `zFactor` takes the DEM's values into it (Generate mesh's Z factor).
 */
import { openRaster } from "./rasters.mjs";
import { meshDem } from "./mesh-generate.mjs";
import { burnDem } from "./burn-dem.mjs";
import { burnFingerprint } from "./burn-rule.mjs";
import { writeGeoTiff } from "./geotiff-write.mjs";

const n = (v) => v.toLocaleString("en-US"),
  plural = (k, one, many = one + "s") => n(k) + " " + (k === 1 ? one : many);

/**
 * Band `band` (from 1) of the project's GeoTIFF `bytes` (rasters/`name`) with `profiles` burned in: `{path, reportPath,
 * tif, csv, stats}` — rasters/<stem>_burned_<fingerprint>.tif and its _report.csv, the fingerprint over the raster
 * (name, size, band, Z factor), the options and the profiles, so the same burn names the same file — or `{error}` (an
 * unreadable raster, one outside the model's EPSG coordinate system, no corridor). `units` and `notes` go into the
 * report's header.
 */
export async function burnRasterLayer({ name, bytes, band, modelEpsg, zFactor, profiles, options, units = "", notes = [] }) {
  let raster;
  try {
    raster = await openRaster(name, bytes);
  } catch (e) {
    return { error: e.message || String(e) };
  }
  const d = meshDem(raster, band, modelEpsg);
  if (d.error) return d;
  const stem = "rasters/" + name.replace(/\.tiff?$/i, "") + "_burned_" + burnFingerprint(name + "|" + bytes.length + "|band " + band + "|z " + zFactor, options, profiles),
    path = stem + ".tif",
    reportPath = stem + "_report.csv",
    b = burnDem(d.dem, profiles, { ...options, rasterToProfileZ: zFactor, source: "rasters/" + name, burned: path, units, notes });
  if (b.error) return b;
  return { path, reportPath, tif: writeGeoTiff(b.dem, { epsg: raster.epsg }), csv: new TextEncoder().encode(b.report), stats: b.stats };
}

/**
 * Generate mesh's DTM with the channels burned in first: `burn` `{profiles, options, refused (conduits refused),
 * demUnit}`. `{dem, note}` (the Report's line) or `{error}`.
 */
export function burnBeforeMeshing(dem, { profiles, options, refused = 0, demUnit = "" }, zFactor) {
  const b = burnDem(dem, profiles, { ...options, rasterToProfileZ: zFactor });
  if (b.error) return b;
  const s = b.stats;
  return {
    dem: b.dem,
    note: "Channels burned into the terrain before meshing: " + plural(profiles.length, "conduit") + (refused ? " (" + n(refused) + " refused)" : "") + ", " + plural(s.pixelsLowered, "pixel") + " lowered and " + n(s.pixelsReplaced) + " replaced, largest incision " + +s.maxIncision.toPrecision(4) + (demUnit ? " " + demUnit : "") + ".",
  };
}

/**
 * The burn dialog's report: what was burned (pixel counts, the largest incision in the DEM's unit), the conduits refused
 * with their reasons (those outside an explicit list counted), conduits that touched no pixel, and the preparation's
 * warnings. `candidates` and `warnings` from burnProfiles; `stats` burnDem's (null when the burn did not run).
 */
export function burnSummaryLines({ name, candidates = [], stats = null, warnings = [], demUnit = "" }) {
  const lines = [],
    refused = candidates.filter((c) => !c.accepted && c.reason !== "not in the selection"),
    unselected = candidates.filter((c) => c.reason === "not in the selection").length;
  if (stats) {
    lines.push("Burned " + plural(stats.perConduit.length, "conduit") + " into " + name + ": " + n(stats.pixelsReplaced) + " pixels replaced, " + n(stats.pixelsLowered) + " lowered, " + n(stats.pixelsUnchanged) + " unchanged, " + n(stats.pixelsNoData) + " no-data kept; largest incision " + +stats.maxIncision.toPrecision(4) + (demUnit ? " " + demUnit : "") + ".");
    const off = stats.perConduit.filter((c) => !(c.replaced + c.lowered + c.unchanged + c.noDataKept)).map((c) => c.conduitId);
    if (off.length) lines.push("Off the raster (no pixel burned): " + off.join(", ") + ".");
  }
  for (const c of refused.slice(0, 20)) lines.push("Refused " + c.conduitId + ": " + c.reason + ".");
  if (refused.length > 20) lines.push("… and " + n(refused.length - 20) + " more refused.");
  if (unselected) lines.push(plural(unselected, "conduit") + " not in the list.");
  for (const w of warnings) lines.push(w.endsWith(".") ? w : w + ".");
  return lines;
}
