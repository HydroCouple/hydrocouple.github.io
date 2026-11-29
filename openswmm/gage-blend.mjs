/**
 * Volume-conserving weighted blend of rain-gage time series (interaction phase A1b): the desktop's
 * GageBlend (openswmm.gui core/gageblend.cpp), the data half of an interpolated-gage assignment.
 *
 * The blend reproduces the ENGINE's reading of a rainfall series: an entry at t_k is a box over
 * [t_k, t_k + I) with I the gage's recording interval (cut short by the next entry, which preempts it),
 * and rainfall is zero between boxes and after the last. So each source is expanded to explicit
 * intensity boxes and integrated exactly onto a common grid of pitch gcd(intervals): volume is conserved
 * cell by cell, and so in total, for any mix of intervals and alignments. Output is always INTENSITY
 * (the only rain type whose value does not depend on the interval field). Times are seconds since the
 * epoch; depths in the sources' own unit (depth/hour intensities).
 */
export const RainType = { INTENSITY: 0, VOLUME: 1, CUMULATIVE: 2 };
export const MAX_GRID_CELLS = 200000;
export const VOLUME_TOLERANCE = 1e-9;
const MAX_SPAN_GAP = 365 * 24 * 3600;
const MAX_INTERVAL = 24 * 3600;
const gcd = (a, b) => {
  while (b) [a, b] = [b, a % b];
  return Math.abs(a);
};

/** One source `{points: [{t, value}], intervalSec, rainType, scaleFactor, name}` as intensity boxes `[{t0, t1, intensity}]`. */
export function toBoxes(source) {
  const boxes = [],
    pts = source.points,
    n = pts.length;
  if (!n || !(source.intervalSec > 0)) return boxes;
  const interval = source.intervalSec;
  let accum = 0;
  for (let k = 0; k < n; k++) {
    const pt = pts[k];
    if (!Number.isFinite(pt.value)) continue;
    let intensity = 0;
    if (source.rainType === RainType.VOLUME) intensity = (pt.value / interval) * 3600;
    else if (source.rainType === RainType.CUMULATIVE) {
      const depth = pt.value < accum ? pt.value : pt.value - accum; // a decrease is a counter reset
      accum = pt.value;
      intensity = (depth / interval) * 3600;
    } else intensity = pt.value;
    let end = pt.t + interval;
    if (k + 1 < n) end = Math.min(end, pts[k + 1].t);
    if (end <= pt.t) continue;
    intensity *= source.scaleFactor ?? 1;
    if (!Number.isFinite(intensity)) continue;
    boxes.push({ t0: pt.t, t1: end, intensity });
  }
  return boxes;
}
/** Total depth of a box list. */
export const boxDepth = (boxes) => boxes.reduce((d, b) => d + (b.intensity * (b.t1 - b.t0)) / 3600, 0);
/** Depth of an emitted series as the engine applies it. */
export const engineDepth = (points, intervalSec, rainType = RainType.INTENSITY, scaleFactor = 1) => boxDepth(toBoxes({ points, intervalSec, rainType, scaleFactor }));

/** Validate and expand the sources once (boxes, common grid, each source's depth and peak). */
export function prepare(sources) {
  const p = { boxes: [], depth: [], peak: [], pitch: 0, spanLo: 0, cellCount: 0, error: "" };
  if (!sources.length) return { ...p, error: "No contributing gages." };
  let pitch = 0,
    spanLo = 0,
    spanHi = 0,
    haveSpan = false;
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i],
      who = s.name || "gage " + i;
    if (!(s.intervalSec > 0) || s.intervalSec > MAX_INTERVAL || s.intervalSec % 60 !== 0)
      return { ...p, error: who + " has a recording interval of " + s.intervalSec + " s. Only whole minutes up to 24 hours can be written to an INP file." };
    const b = toBoxes(s);
    if (!b.length) return { ...p, error: who + " has no usable rainfall data." };
    const lo = b[0].t0,
      hi = b[b.length - 1].t1;
    if (haveSpan) {
      if (lo - spanHi > MAX_SPAN_GAP || spanLo - hi > MAX_SPAN_GAP)
        return { ...p, error: who + " covers a period disjoint from the other gages by more than a year — the series are on different time bases and cannot be combined." };
      spanLo = Math.min(spanLo, lo);
      spanHi = Math.max(spanHi, hi);
    } else {
      spanLo = lo;
      spanHi = hi;
      haveSpan = true;
    }
    pitch = pitch === 0 ? s.intervalSec : gcd(pitch, s.intervalSec);
    p.boxes.push(b);
  }
  if (!(pitch > 0) || spanHi <= spanLo) return { ...p, error: "The contributing gages span no time." };
  const cellCount = Math.ceil((spanHi - spanLo) / pitch);
  if (cellCount > MAX_GRID_CELLS)
    return {
      ...p,
      error: "Combining these gages needs " + cellCount + " intervals of " + pitch + " s (their recording intervals have a common divisor of only " + pitch + " s over " + Math.floor((spanHi - spanLo) / 86400) + " days). The limit is " + MAX_GRID_CELLS + ".",
    };
  Object.assign(p, { pitch, spanLo, cellCount });
  for (const b of p.boxes) {
    p.depth.push(boxDepth(b));
    p.peak.push(b.reduce((m, x) => Math.max(m, x.intensity), 0));
  }
  return p;
}

/**
 * The blend of prepared sources under `weights` (index-aligned, used as given): `{points, intervalSec,
 * blendedDepth, referenceDepth, relativeError, peakBlended, peakReference, error}`; `volumeOk(r)` tells
 * whether it conserved volume.
 */
export function blendPrepared(prepared, weights) {
  const r = { points: [], intervalSec: 0, blendedDepth: 0, referenceDepth: 0, relativeError: 0, peakBlended: 0, peakReference: 0, error: "" };
  const n = prepared.boxes.length;
  if (prepared.error) return { ...r, error: prepared.error };
  if (!n || weights.length !== n) return { ...r, error: "No contributing gages." };
  const { pitch, spanLo, cellCount } = prepared;
  const cellDepth = new Float64Array(cellCount),
    pitchHours = pitch / 3600;
  for (let i = 0; i < n; i++) {
    const w = weights[i];
    if (!Number.isFinite(w) || w === 0) continue;
    for (const b of prepared.boxes[i]) {
      const first = Math.floor((b.t0 - spanLo) / pitch),
        last = Math.floor((b.t1 - 1 - spanLo) / pitch);
      for (let j = Math.max(first, 0); j <= last && j < cellCount; j++) {
        const cs = spanLo + j * pitch,
          lo = Math.max(b.t0, cs),
          hi = Math.min(b.t1, cs + pitch);
        if (hi > lo) cellDepth[j] += (w * b.intensity * (hi - lo)) / 3600;
      }
    }
  }
  r.intervalSec = pitch;
  for (let j = 0; j < cellCount; j++) {
    const intensity = cellDepth[j] / pitchHours;
    if (intensity === 0 && j !== 0 && j !== cellCount - 1) continue;
    r.points.push({ t: spanLo + j * pitch, value: intensity });
  }
  if (r.points.length < 2) return { ...r, points: [], error: "The blended series collapsed to fewer than two entries and would be misread by the engine." };
  for (let i = 0; i < n; i++) {
    const w = weights[i];
    if (!Number.isFinite(w)) continue;
    r.referenceDepth += w * prepared.depth[i];
    r.peakReference += w * prepared.peak[i];
  }
  r.blendedDepth = engineDepth(r.points, pitch);
  for (const p of r.points) r.peakBlended = Math.max(r.peakBlended, p.value);
  r.relativeError = Math.abs(r.blendedDepth - r.referenceDepth) / Math.max(Math.abs(r.referenceDepth), 1e-9);
  return r;
}
export const volumeOk = (r) => !r.error && r.relativeError <= VOLUME_TOLERANCE;
export const blend = (sources, weights) => (sources.length && weights.length === sources.length ? blendPrepared(prepare(sources), weights) : { points: [], error: "No contributing gages." });
