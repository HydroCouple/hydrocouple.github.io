/**
 * Channel burn-in over a DEM (the desktop's burnedrasterwriter.cpp writeBurnedRaster per-pixel pass and
 * writeBurnReport, CHANNEL_BURN_IN_PLAN §4.5), DEM-only: every pixel center a corridor covers takes the rule
 * (burn-rule.mjs bestBurnAt and burnPixel), with no mesh domain mask and no corridor lattice, as the desktop's writer
 * runs without its domain and section callbacks. The source values are never modified. No raster I/O, no DOM.
 *
 * The DEM is mesh-terrain.mjs's `{width, height, origin: [left, top], resolution: [dx, dy < 0], values, nodata}` in
 * the profiles' horizontal CRS. Its values are in its own vertical unit; `rasterToProfileZ` (DEM unit → profile unit,
 * Generate Mesh's Z factor) converts each value into the profiles' unit for the rule and the result back.
 */
import { corridorIndex, bestBurnAt, burnPixel, BurnOutcome } from "./burn-rule.mjs";
import { g6, profileLength } from "./burn-profile.mjs";

/** Pixels per side of the work tiles: the desktop visits only the 256 × 256 tiles a corridor's window touches. */
const TILE = 256;

// The inverse of a GDAL geotransform, or null when it is degenerate.
function invertGT(gt) {
  const det = gt[1] * gt[5] - gt[2] * gt[4];
  if (Math.abs(det) < 1e-15) return null;
  const id = 1 / det,
    inv = [0, gt[5] * id, -gt[2] * id, 0, -gt[4] * id, gt[1] * id];
  inv[0] = -inv[1] * gt[0] - inv[2] * gt[3];
  inv[3] = -inv[4] * gt[0] - inv[5] * gt[3];
  return inv;
}
const clamp = (v, lo, hi) => (v < lo ? lo : hi < v ? hi : v);

/**
 * Burn `profiles` into `dem`. Options: `forceHalfWidth` (R) and `maxIncision` (0 = unbounded) in the profiles' units,
 * `rasterToProfileZ` (default 1), and for the report `source` and `burned` (names), `units` (one line naming the
 * unit conversions) and `notes` (preparation warnings, the desktop's plan notes). Returns `{dem, stats, report}`:
 * `dem` the burned copy (`values` a new Float64Array; no-data the source's), `stats` `{pixelsVisited, pixelsReplaced,
 * pixelsLowered, pixelsUnchanged, pixelsNoData, maxIncision, perConduit: [{conduitId, replaced, lowered, unchanged,
 * noDataKept, maxIncision}]}` (counts over covered pixels, incision in DEM units, one row per profile), `report` the
 * burn report CSV text; or `{error}`.
 */
export function burnDem(dem, profiles, { forceHalfWidth = 0, maxIncision = 0, rasterToProfileZ = 1, source = "", burned = "", units = "", notes = [] } = {}) {
  if (!profiles.length) return { error: "burn: no conduits selected" };
  const index = corridorIndex(profiles);
  if (index.empty) return { error: "burn: the selected conduits produced no corridor" };
  const gt = [dem.origin[0], dem.resolution[0], 0, dem.origin[1], 0, dem.resolution[1]],
    inv = invertGT(gt);
  if (!inv) return { error: "burn: source geotransform is degenerate" };
  const k = rasterToProfileZ;
  if (!(k > 0) || !Number.isFinite(k)) return { error: "burn: invalid vertical unit conversion" };

  const { width: w, height: h } = dem,
    src = dem.values,
    out = Float64Array.from(src),
    hasNd = dem.nodata !== null && dem.nodata !== undefined,
    noData = hasNd ? dem.nodata : 0,
    rule = { forceHalfWidth, maxIncision };
  const stats = { pixelsVisited: 0, pixelsReplaced: 0, pixelsLowered: 0, pixelsUnchanged: 0, pixelsNoData: 0, maxIncision: 0, perConduit: profiles.map((p) => ({ conduitId: p.conduitId, replaced: 0, lowered: 0, unchanged: 0, noDataKept: 0, maxIncision: 0 })) };

  // The active tiles: each profile's corridor box in pixels, one pixel to spare.
  const tilesX = Math.ceil(w / TILE),
    tilesY = Math.ceil(h / TILE),
    active = new Uint8Array(tilesX * tilesY);
  for (const p of profiles) {
    const b = corridorIndex([p]).bounds ?? { x: 0, y: 0, w: 0, h: 0 };
    let cMin = Infinity,
      rMin = Infinity,
      cMax = -Infinity,
      rMax = -Infinity;
    for (const [x, y] of [
      [b.x, b.y],
      [b.x + b.w, b.y],
      [b.x, b.y + b.h],
      [b.x + b.w, b.y + b.h],
    ]) {
      const c = inv[0] + x * inv[1] + y * inv[2],
        r = inv[3] + x * inv[4] + y * inv[5];
      (cMin = Math.min(cMin, c)), (cMax = Math.max(cMax, c)), (rMin = Math.min(rMin, r)), (rMax = Math.max(rMax, r));
    }
    const c0 = clamp(Math.floor(cMin) - 1, 0, w),
      c1 = clamp(Math.ceil(cMax) + 1, 0, w),
      r0 = clamp(Math.floor(rMin) - 1, 0, h),
      r1 = clamp(Math.ceil(rMax) + 1, 0, h);
    if (c0 >= c1 || r0 >= r1) continue;
    for (let tr = Math.floor(r0 / TILE); tr <= Math.floor((r1 - 1) / TILE); tr++) for (let tc = Math.floor(c0 / TILE); tc <= Math.floor((c1 - 1) / TILE); tc++) active[tr * tilesX + tc] = 1;
  }

  for (let tr = 0; tr < tilesY; tr++)
    for (let tc = 0; tc < tilesX; tc++) {
      if (!active[tr * tilesX + tc]) continue;
      for (let row = tr * TILE; row < Math.min(h, (tr + 1) * TILE); row++)
        for (let col = tc * TILE; col < Math.min(w, (tc + 1) * TILE); col++) {
          const px = col + 0.5,
            py = row + 0.5,
            hit = bestBurnAt(index, profiles, gt[0] + px * gt[1] + py * gt[2], gt[3] + px * gt[4] + py * gt[5]);
          if (!hit) continue;
          const at = row * w + col,
            zDem = src[at],
            isNoD = (hasNd && zDem === noData) || !Number.isFinite(zDem),
            { outcome, z } = burnPixel(zDem * k, isNoD, hit.z, hit.offset, rule),
            zNew = z / k,
            cs = stats.perConduit[hit.profile];
          stats.pixelsVisited++;
          if (outcome === BurnOutcome.Replaced) (out[at] = zNew), stats.pixelsReplaced++, cs.replaced++;
          else if (outcome === BurnOutcome.Lowered) (out[at] = zNew), stats.pixelsLowered++, cs.lowered++;
          else if (outcome === BurnOutcome.Unchanged) stats.pixelsUnchanged++, cs.unchanged++;
          else if (outcome === BurnOutcome.NoDataKept) stats.pixelsNoData++, cs.noDataKept++;
          else stats.pixelsVisited--;
          if (!isNoD && (outcome === BurnOutcome.Replaced || outcome === BurnOutcome.Lowered)) {
            const cut = zDem - zNew;
            if (cut > cs.maxIncision) cs.maxIncision = cut;
            if (cut > stats.maxIncision) stats.maxIncision = cut;
          }
        }
    }

  return { dem: { ...dem, values: out }, stats, report: burnReport(profiles, stats, { forceHalfWidth, maxIncision, source, burned, units, notes }) };
}

/**
 * The burn report CSV (writeBurnReport): `#` header lines (source and burned DEM, units, R, maxIncision, pixel
 * counts, notes), then `conduit,length,z_up,z_dn,slope,extent_left,extent_right,n_left,n_channel,n_right,
 * pixels_replaced,pixels_lowered,pixels_unchanged,pixels_nodata,max_incision`, one row per profile. Numbers as the
 * desktop's text stream prints them (six significant digits); lengths, inverts and extents in the profiles' units,
 * incision in DEM units. Names and units are written verbatim (no CSV quoting).
 */
export function burnReport(profiles, stats, { forceHalfWidth = 0, maxIncision = 0, source = "", burned = "", units = "", notes = [] } = {}) {
  const lines = ["# OpenSWMM channel burn-in report"];
  for (const note of notes) lines.push("# replacement," + String(note).replaceAll(",", ";").replaceAll("\n", " "));
  lines.push("# source DEM," + source, "# burned DEM," + burned, "# units," + units, "# forceHalfWidth (mesh horizontal units)," + g6(forceHalfWidth), "# maxIncision (mesh vertical units)," + g6(maxIncision));
  lines.push("# pixels replaced," + stats.pixelsReplaced + ",lowered," + stats.pixelsLowered + ",unchanged," + stats.pixelsUnchanged + ",nodata," + stats.pixelsNoData);
  lines.push("conduit,length,z_up,z_dn,slope,extent_left,extent_right,n_left,n_channel,n_right,pixels_replaced,pixels_lowered,pixels_unchanged,pixels_nodata,max_incision");
  profiles.forEach((p, i) => {
    const c = stats.perConduit[i] ?? { replaced: 0, lowered: 0, unchanged: 0, noDataKept: 0, maxIncision: 0 },
      len = profileLength(p),
      zUp = p.bedZ.length ? p.bedZ[0] : 0,
      zDn = p.bedZ.length ? p.bedZ[p.bedZ.length - 1] : 0,
      s = p.section;
    lines.push([p.conduitId, g6(len), g6(zUp), g6(zDn), g6(len > 0 ? (zUp - zDn) / len : 0), g6(s.sMin), g6(s.sMax), g6(s.nLeft), g6(s.nChannel), g6(s.nRight), c.replaced, c.lowered, c.unchanged, c.noDataKept, g6(c.maxIncision)].join(","));
  });
  return lines.join("\n") + "\n";
}
