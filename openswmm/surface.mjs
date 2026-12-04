/**
 * Shared helpers of the former New surface study (removed in Plan B8): the local east/north approximation that
 * anchor-placed projects use, and the design storm hyetographs (Design storm…, model.mjs designStorm).
 */
import { distributions } from "./distributions.mjs";
export const earthRadius = 6371008.8;
/** Local tangent approximation for the small square study areas accepted by the editor. */
export function lonLat(anchor, x, y) {
  const deg = 180 / Math.PI;
  return [
    anchor.lon +
      (((x - (anchor.x || 0)) / earthRadius) * deg) /
        Math.cos(anchor.lat / deg),
    anchor.lat + ((y - (anchor.y || 0)) / earthRadius) * deg,
  ];
}
export function rainfall(method, depth, minutes, interval = 5) {
  const table = distributions[method];
  if (table?.minutes && minutes !== table.minutes)
    throw new Error("This published storm requires 24 hours.");
  if (
    (!table && !["uniform", "triangular"].includes(method)) ||
    !Number.isFinite(depth) ||
    depth <= 0 ||
    !Number.isInteger(minutes) ||
    minutes < interval ||
    minutes % interval
  )
    throw new Error(
      "Use a positive depth and a duration divisible by five minutes.",
    );
  const cumulative = (f) => {
    if (!table)
      return method === "uniform"
        ? f
        : f <= 0.5
          ? 2 * f * f
          : 1 - 2 * (1 - f) * (1 - f);
    const pos = f * (table.values.length - 1),
      k = Math.min(Math.floor(pos), table.values.length - 2);
    return (
      (table.values[k] + (pos - k) * (table.values[k + 1] - table.values[k])) /
      table.scale
    );
  };
  return Array.from({ length: minutes / interval }, (_, i) => ({
    minutes: i * interval,
    intensity:
      (depth *
        (cumulative(((i + 1) * interval) / minutes) -
          cumulative((i * interval) / minutes)) *
        60) /
      interval,
  }));
}
