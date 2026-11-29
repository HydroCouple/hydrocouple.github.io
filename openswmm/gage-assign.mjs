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
