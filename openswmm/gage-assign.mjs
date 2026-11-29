/**
 * Rain gage assignment (interaction phase A1a): the desktop's Assign Rain Gages "Proximity" method
 * (openswmm.gui assignment/raingageassignment.cpp nearestPlan and planRdii, core/gageassignment.cpp) as
 * pure functions over a snapshot of the model, so a plan is computed before anything is written.
 *
 * - A subcatchment takes the gage whose Thiessen (Voronoi) cell covers the largest share of its polygon:
 *   the cell is never built, its share is the polygon clipped by the bisector half-plane against every
 *   other gage (Sutherland–Hodgman; the AREA of the result is exact even for a concave polygon).
 * - An RDII node, a point, takes its nearest gage. SWMM binds the gage to the unit-hydrograph GROUP: when
 *   a group's nodes need different gages the group keeps the gage carrying the most sewer area and a copy
 *   `<group>_<gage>` takes each other one (a copy already serving that gage with the same rows is reused,
 *   so a re-run changes nothing); out-of-scope nodes pin their group's gage.
 * - Gages at (0,0) (no [SYMBOLS] row) and gages on the same site as an earlier one are left out, by name.
 * Coordinates are the model's map units; areas their square.
 */

import { naturalNeighbors, idwWeights, samplePolygon, quantizeWeights, dequantizeWeights, DEFAULT_CLUSTER_TOL } from "./nn-weights.mjs";
import { prepare, blendPrepared, volumeOk } from "./gage-blend.mjs";

/** Two sites closer than this (squared) are one site (the desktop's kSiteCoincidenceTol2). */
const SITE_TOL2 = 1e-14;
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/** The signed shoelace area of an open ring `[[x, y], …]`. */
export function signedRingArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x0, y0] = ring[i],
      [x1, y1] = ring[(i + 1) % n];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Even-odd point-in-ring test. */
export function pointInRing(ring, [x, y]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i],
      [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Clip an open ring to the half-plane of points at least as close to `keep` as to `drop` (the
 * perpendicular bisector, written about the midpoint so it stays conditioned at projected-CRS
 * magnitudes). Only the area of the result is meaningful: a concave ring leaves zero-width edges.
 */
export function clipHalfPlane(ring, keep, drop) {
  const n = ring.length;
  if (n < 3) return [];
  const nx = drop[0] - keep[0],
    ny = drop[1] - keep[1],
    mx = 0.5 * (keep[0] + drop[0]),
    my = 0.5 * (keep[1] + drop[1]);
  const side = (p) => nx * (p[0] - mx) + ny * (p[1] - my);
  const out = [];
  for (let i = 0; i < n; i++) {
    const cur = ring[i],
      nxt = ring[(i + 1) % n],
      fCur = side(cur),
      fNxt = side(nxt);
    if (fCur <= 0) out.push(cur);
    if ((fCur < 0 && fNxt > 0) || (fCur > 0 && fNxt < 0)) {
      const denom = fCur - fNxt;
      if (denom !== 0) {
        const t = fCur / denom;
        out.push([cur[0] + t * (nxt[0] - cur[0]), cur[1] + t * (nxt[1] - cur[1])]);
      }
    }
  }
  return out;
}

/**
 * The area of `ring` inside each gage's Voronoi cell (index-aligned with `gages`). A gage on the same
 * site as an earlier one owns no cell (the lower index wins). The shares sum to the ring's area.
 */
export function thiessenAreaShares(ring, gages) {
  const g = gages.length,
    shares = new Array(g).fill(0);
  if (!g || ring.length < 3) return shares;
  for (let i = 0; i < g; i++) {
    let shadowed = false;
    for (let j = 0; j < i && !shadowed; j++) shadowed = dist2(gages[i], gages[j]) <= SITE_TOL2;
    if (shadowed) continue;
    let cell = ring;
    for (let j = 0; j < g && cell.length >= 3; j++) {
      if (j === i || dist2(gages[i], gages[j]) <= SITE_TOL2) continue;
      cell = clipHalfPlane(cell, gages[i], gages[j]);
    }
    if (cell.length >= 3) shares[i] = Math.abs(signedRingArea(cell));
  }
  return shares;
}

/** The index of the largest share (ties toward the lowest index) and its fraction of the total; -1 when all are 0. */
export function areaMajorityGage(shares) {
  let best = -1,
    bestArea = 0,
    total = 0;
  shares.forEach((a, i) => {
    if (!(a > 0)) return;
    total += a;
    if (a > bestArea) {
      bestArea = a;
      best = i;
    }
  });
  return { index: best, fraction: best >= 0 && total > 0 ? bestArea / total : 0 };
}

/** The site nearest `p` (ties toward the lowest index; a site on an earlier one's spot never wins); -1 when none. */
export function nearestSite(p, sites) {
  let best = -1,
    bestD = Infinity;
  sites.forEach((s, i) => {
    for (let j = 0; j < i; j++) if (dist2(s, sites[j]) <= SITE_TOL2) return;
    const d = dist2(p, s);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/**
 * The gages that can be sites: `gages` `[{index, name, x, y}]` in engine order. A gage at (0,0) has no
 * location ("unlocated"); one on the same 1e-7 grid point as an earlier one is a duplicate ("coincident").
 */
export function eligibleGages(gages) {
  const sites = [],
    unlocated = [],
    coincident = [],
    seen = new Set();
  for (const g of gages) {
    if (!g.name) continue;
    if (g.x === 0 && g.y === 0) {
      unlocated.push(g.name);
      continue;
    }
    const key = Math.round(g.x * 1e7) + "," + Math.round(g.y * 1e7);
    if (seen.has(key)) {
      coincident.push(g.name);
      continue;
    }
    seen.add(key);
    sites.push(g);
  }
  return { sites, unlocated, coincident };
}

/** Whether two unit-hydrograph groups hold the same rows (a reusable copy). */
const sameRows = (a, b) => JSON.stringify(a.rows) === JSON.stringify(b.rows) && JSON.stringify(a.decay ?? []) === JSON.stringify(b.decay ?? []);

/**
 * The RDII side of a plan: `target[i]` the gage RDII entry i should get ("" skips it); groups keep the gage
 * with the most sewer area (ties toward the gage name sorting first), copies take the others.
 */
function planRdii(input, target, detail, plan) {
  const demand = new Map();
  input.rdii.forEach((r, i) => {
    if (!demand.has(r.group)) demand.set(r.group, { area: new Map(), pinned: false });
    const d = demand.get(r.group);
    if (!r.inScope) d.pinned = true;
    else if (target[i]) d.area.set(target[i], (d.area.get(target[i]) ?? 0) + r.area);
  });
  const groupNames = new Set(Object.keys(input.groups)),
    copyOf = new Map();
  for (const group of [...demand.keys()].sort()) {
    const g = input.groups[group] ?? { gage: "", rows: [], decay: [] },
      d = demand.get(group);
    if (!d.area.size) continue;
    const gages = [...d.area.keys()].sort();
    let keep = g.gage;
    if (!d.pinned) {
      let best = -1;
      for (const k of gages)
        if (d.area.get(k) > best) {
          best = d.area.get(k);
          keep = k;
        }
      if (keep !== g.gage) plan.groupGages[group] = keep;
    }
    copyOf.set(group + "\u0000" + keep, group);
    let split = false;
    for (const gage of gages) {
      if (gage === keep) continue;
      split = true;
      const base = group + "_" + gage;
      let name = base;
      for (let n = 2; ; n++) {
        if (!groupNames.has(name)) break;
        const other = input.groups[name];
        if (other && other.gage === gage && sameRows(other, g)) break;
        name = base + "_" + n;
      }
      if (!input.groups[name]) {
        plan.newGroups.push({ name, source: group, gage });
        groupNames.add(name);
      }
      copyOf.set(group + "\u0000" + gage, name);
    }
    if (split) plan.splitGroups++;
  }
  input.rdii.forEach((r, i) => {
    if (!r.inScope || !target[i]) return;
    const oldGage = input.groups[r.group]?.gage ?? "",
      newGroup = copyOf.get(r.group + "\u0000" + target[i]) ?? r.group;
    const row = { kind: "rdii", object: r.node, oldGage, newGage: target[i], oldGroup: r.group, newGroup, detail: detail[i] };
    if (newGroup !== r.group) row.detail += (row.detail ? "; " : "") + r.group + " → " + newGroup;
    row.changed = row.newGage !== row.oldGage || row.newGroup !== row.oldGroup;
    if (row.changed) plan.changed++;
    plan.scanned++;
    plan.rows.push(row);
  });
}

/**
 * The Proximity plan: `input` = `{gages: [{index, name, x, y}] (the eligible sites), subcatchments:
 * [{name, oldGage, ring: [[x, y], …]}], rdii: [{node, group, area, x, y, inScope}], groups: {name: {gage,
 * rows, decay}}}`. Returns `{rows, groupGages, newGroups, splitGroups, scanned, skipped, changed}`; a
 * subcatchment without a polygon is skipped.
 */
export function nearestPlan(input) {
  const plan = { rows: [], groupGages: {}, newGroups: [], splitGroups: 0, scanned: 0, skipped: 0, changed: 0 };
  const sites = input.gages.map((g) => [g.x, g.y]);
  for (const s of input.subcatchments) {
    plan.scanned++;
    const win = s.ring.length >= 3 ? areaMajorityGage(thiessenAreaShares(s.ring, sites)) : { index: -1 };
    if (win.index < 0) {
      plan.skipped++;
      continue;
    }
    const row = { kind: "subcatchment", object: s.name, oldGage: s.oldGage, newGage: input.gages[win.index].name, detail: (win.fraction * 100).toFixed(1) + " % of area" };
    row.changed = row.newGage !== row.oldGage;
    if (row.changed) plan.changed++;
    plan.rows.push(row);
  }
  const target = input.rdii.map((r) => {
    if (!r.inScope) return "";
    const w = nearestSite([r.x, r.y], sites);
    return w >= 0 ? input.gages[w].name : "";
  });
  planRdii(
    input,
    target,
    target.map((t) => (t ? "nearest gage" : "")),
    plan,
  );
  return plan;
}

// ---- Interpolated (A1b) ----------------------------------------------------------------------------

/** Generated gages: NNG_001, NNG_002, … (an earlier run's `NNG_###[_n]` names are recognized). */
export const generatedGageName = (ordinal) => "NNG_" + String(ordinal).padStart(3, "0");
export const isGeneratedName = (name) => /^NNG_\d{3,}(_\d+)?$/.test(name);
/** The claim member of an RDII node, and of a unit-hydrograph group no node uses. */
export const rdiiMember = (node) => "rdii:" + node;
export const groupMember = (group) => "uh:" + group;

/**
 * The Interpolated plan (raingageassignment.cpp interpolatedPlan): area-averaged natural-neighbor weights
 * per subcatchment (interior lattice samples; inverse-distance outside the network) and per RDII node,
 * clustered by their quantized weights; each cluster becomes a generated gage whose INTENSITY series is
 * the volume-conserving blend of the source gages under the cluster's weights. A cluster whose members
 * an earlier run's generated gage serves reuses it (matched by member set); generated gages nothing uses
 * any more go. `input` adds to nearestPlan's: `sources` (per site: `{name, points: [{t, value}],
 * intervalSec, rainType, scaleFactor}`), `scfMin`, `scfMax`, `existingClaims` (`{gage: [members]}`),
 * `gageNames`, `unlocated`, `options: {laplace, tolerance}`.
 */
export function interpolatedPlan(input) {
  const plan = { rows: [], generated: [], staleGages: [], groupGages: {}, newGroups: [], warnings: [], splitGroups: 0, scanned: 0, skipped: 0, changed: 0, error: "" };
  if (input.unlocated?.length) {
    plan.error = "These rain gages have no map location: " + input.unlocated.join(", ") + ".\n\nInterpolation needs every gage placed. Give them coordinates, or delete them, and try again.";
    return plan;
  }
  if (input.gages.length < 2) {
    plan.error = "Interpolation needs at least two located rain gages. With one, use the nearest-gage method instead.";
    return plan;
  }
  if (input.scfMax - input.scfMin > 1e-12)
    plan.warnings.push("Snow catch factors differ across the gages (" + +input.scfMin.toPrecision(4) + " to " + +input.scfMax.toPrecision(4) + "); the generated gages use the average. SCF cannot be blended into a series because it applies only to snowfall.");
  const blendedScf = 0.5 * (input.scfMin + input.scfMax);
  const prepared = prepare(input.sources);
  if (prepared.error) {
    plan.error = prepared.error;
    return plan;
  }
  const sites = input.gages.map((g) => [g.x, g.y]),
    nGages = sites.length,
    tol = input.options?.tolerance ?? DEFAULT_CLUSTER_TOL;
  const nn = naturalNeighbors(sites, !!input.options?.laplace);
  if (nn.error) plan.warnings.push("Natural-neighbor weighting is unavailable (" + nn.error + "); inverse-distance weighting was used throughout.");
  // Weights per subcatchment (the mean over equal-area samples is the area average) and per RDII node.
  let idwSamples = 0,
    totalSamples = 0;
  const weigh = (samples) => {
    const dense = new Array(nGages).fill(0);
    for (const p of samples) {
      totalSamples++;
      let w = nn.error ? null : nn.weightsAt(p);
      if (!w) {
        idwSamples++;
        w = idwWeights(p, sites);
      }
      for (const [i, v] of w) if (i >= 0 && i < nGages) dense[i] += v;
    }
    return quantizeWeights(
      dense.map((v) => v / samples.length),
      tol,
    );
  };
  const members = new Map(),
    clusterWeights = new Map();
  const addToCluster = (key, m) => {
    if (!members.has(key.serialized)) members.set(key.serialized, []);
    members.get(key.serialized).push(m);
    if (!clusterWeights.has(key.serialized)) clusterWeights.set(key.serialized, dequantizeWeights(key, tol, nGages));
  };
  const describe = (key) => {
    const byWeight = clusterWeights
      .get(key)
      .map((w, i) => [w, input.gages[i].name])
      .filter(([w]) => w > 0)
      .sort((a, b) => b[0] - a[0]);
    const parts = byWeight.slice(0, 4).map(([w, name]) => name + " " + (w * 100).toFixed(0) + "%");
    if (byWeight.length > 4) parts.push("…");
    return parts.join(", ");
  };
  const rows = [];
  for (const s of input.subcatchments) {
    plan.scanned++;
    const key = s.ring.length >= 3 ? weigh(samplePolygon(s.ring)) : { terms: [] };
    if (!key.terms.length) {
      plan.skipped++;
      continue;
    }
    addToCluster(key, s.name);
    rows.push({ kind: "subcatchment", object: s.name, oldGage: s.oldGage, key: key.serialized, detail: describe(key.serialized) });
  }
  const rdiiKey = input.rdii.map((r) => {
    if (!r.inScope) return "";
    const key = weigh([[r.x, r.y]]);
    if (!key.terms.length) return "";
    addToCluster(key, rdiiMember(r.node));
    return key.serialized;
  });
  if (!members.size) {
    plan.error = "Nothing in scope produced usable interpolation weights.";
    return plan;
  }
  // Idempotency: a cluster whose member set an earlier generated gage serves reuses it.
  const claimOwner = new Map();
  for (const [gage, claim] of Object.entries(input.existingClaims ?? {})) claimOwner.set([...new Set(claim)].sort().join("\u001f"), gage);
  const reused = new Set(),
    keyToGage = new Map(),
    names = new Set(input.gageNames ?? []);
  let ordinal = 1;
  const freshName = () => {
    let name;
    do name = generatedGageName(ordinal++);
    while (names.has(name) || reused.has(name));
    return name;
  };
  for (const key of [...members.keys()].sort()) {
    const group = [...members.get(key)].sort();
    const blended = blendPrepared(prepared, clusterWeights.get(key));
    if (blended.error) {
      plan.error = blended.error;
      return plan;
    }
    if (!volumeOk(blended)) {
      plan.error = "Volume check failed for a generated gage: the blended total is " + +blended.blendedDepth.toPrecision(8) + " against an expected " + +blended.referenceDepth.toPrecision(8) + " (relative error " + +blended.relativeError.toPrecision(3) + "). Nothing was changed.";
      return plan;
    }
    const matched = claimOwner.get(group.join("\u001f"));
    const gageName = matched ?? freshName();
    if (matched) reused.add(matched);
    keyToGage.set(key, gageName);
    plan.generated.push({ gageName, seriesName: gageName + "_TS", key, members: group, points: blended.points, intervalSec: blended.intervalSec, snowFactor: blendedScf, relError: blended.relativeError, isNew: !matched, isUpdate: !!matched });
  }
  // Generated gages this run no longer needs, and which nothing else uses.
  const inRun = new Set([...rows.map((r) => r.object), ...input.rdii.filter((r, i) => rdiiKey[i]).map((r) => rdiiMember(r.node))]);
  for (const [gage, claim] of Object.entries(input.existingClaims ?? {})) {
    if (reused.has(gage)) continue;
    if (claim.every((m) => inRun.has(m))) plan.staleGages.push(gage);
    else plan.warnings.push("Generated gage " + gage + " was kept — it is still assigned to objects outside this run.");
  }
  for (const r of rows) {
    const { key, ...row } = r;
    row.newGage = keyToGage.get(key);
    row.changed = row.newGage !== row.oldGage;
    if (row.changed) plan.changed++;
    plan.rows.push(row);
  }
  planRdii(
    input,
    rdiiKey.map((k) => (k ? keyToGage.get(k) : "")),
    rdiiKey.map((k) => (k ? describe(k) : "")),
    plan,
  );
  if (idwSamples > 0 && totalSamples > 0) plan.warnings.push(((100 * idwSamples) / totalSamples).toFixed(1) + " % of sample points fell outside the gage network and used inverse-distance weighting.");
  return plan;
}

/**
 * Either method's plan with the desktop's common checks and notes (computePlan): nothing in scope or no
 * located gage is an error; excluded gages, skipped subcatchments and split groups are warnings; generated
 * gages are parked at the center of the gage network.
 */
export function computePlan(input) {
  const rdiiInScope = input.rdii.filter((r) => r.inScope).length;
  const fail = (error) => ({ rows: [], generated: [], staleGages: [], groupGages: {}, newGroups: [], warnings: [], splitGroups: 0, scanned: 0, skipped: 0, changed: 0, error });
  if (!input.subcatchments.length && !rdiiInScope) return fail("Nothing is in scope: no subcatchments or RDII inflows were selected.");
  if (!input.gages.length) return fail("No rain gage has a map location. Place the gages on the map (or give them [SYMBOLS] coordinates) first.");
  const plan = input.options?.method === "interpolated" ? interpolatedPlan(input) : { generated: [], staleGages: [], warnings: [], error: "", ...nearestPlan(input) };
  const pre = [];
  if (input.unlocated?.length) pre.push(input.unlocated.length + " gage(s) have no map location and were excluded.");
  if (input.coincident?.length) pre.push(input.coincident.length + " gage(s) share a location with another and were excluded: " + input.coincident.join(", ") + ".");
  plan.warnings = [...pre, ...plan.warnings];
  if (plan.skipped > 0) plan.warnings.push(plan.skipped + " subcatchment(s) were skipped for having no polygon.");
  if (plan.splitGroups > 0) plan.warnings.push(plan.splitGroups + " unit hydrograph group(s) serve nodes under different gages and were split.");
  plan.parkAt = [input.gages.reduce((s, g) => s + g.x, 0) / input.gages.length, input.gages.reduce((s, g) => s + g.y, 0) / input.gages.length];
  return plan;
}
