/**
 * Channel burn-in, the model side (the desktop's channelburnselector.cpp and the profile preparation of its Burn
 * Channels dialog, channelburndialog.cpp): which conduits are burned, each one's section and end inverts, and their
 * profiles in the mesh frame. The one place that reads the engine; everything after it (burn-profile.mjs,
 * burn-rule.mjs, burn-dem.mjs) is pure. No DOM.
 *
 * Selection is "allOpen" (every conduit with an open section) or "explicitList" (`conduitIds`). The desktop's
 * "byQuery" (an attribute-table filter expression) is not ported. A closed section (a culvert) is always refused —
 * a culvert is a structure, not terrain; the desktop's BurnSelector.requireOpenSection is never read there either.
 * A STREET is gated on `burnStreets` alone, never on the engine's open/closed answer, which has moved.
 */
import { XSectionGeometry, XSectShape, LinkType } from "./vendor/engine/index.js";
import { burnDefaults, cosineDepthLadder, sectionFromWidths, sectionFromTransect, validateSection, buildBurnProfile } from "./burn-profile.mjs";

/** The workbench's starting burn options in the project's length unit: the desktop's forced half width of 2, no incision limit. */
export const burnOptions = (unitSystem) => ({ ...burnDefaults(), forceHalfWidth: 2 }); // 2 in the project's length unit, as the desktop's spin box (2 ft in a US model)

/** Depth samples for an analytic section: generous, a section is reconstructed once per burn. */
const SECTION_SAMPLES = 128;
const emptySection = () => sectionFromWidths([], []);

// An IRREGULAR link's [TRANSECTS] entry, modifiers applied to a copy as the engine and the GUI spell them; equal or
// reversed bank stations mean no overbanks, so they are left unset rather than clipping the corridor to nothing.
function transectSection(session, transectIndex) {
  const id = session.transectIds()[transectIndex],
    t = id === undefined ? null : session.transect(id),
    points = t?.points ?? [];
  if (points.length < 2) return { section: emptySection(), reason: "transect " + transectIndex + " has fewer than 2 stations" };
  let { left, right } = t.banks;
  if (Number.isFinite(left) && Number.isFinite(right) && left >= right) left = right = NaN;
  const section = sectionFromTransect(
    points.map((p) => p[0]),
    points.map((p) => p[1]),
    left,
    right,
    t.roughness.left,
    t.roughness.channel,
    t.roughness.right,
    t.modifiers.stationFactor,
    t.modifiers.elevationOffset,
  );
  return { section, reason: "" };
}

// The engine's hydraulic geometry for the link (XsectSampler samplerForLink): a STREET from its [STREETS] row, an
// IRREGULAR or CUSTOM section as the engine built it, every other shape from its parameters. Null when unresolved.
function geometryFor(session, link, [shape, g1, g2, g3, g4]) {
  const mod = session.engine,
    units = session.unitSystem;
  try {
    if (shape === XSectShape.STREET_XSECT) {
      const streets = session.solver.infrastructure.streets,
        k = Math.round(g1);
      if (k >= 0 && k < streets.length) {
        const s = streets.getParams(k);
        return XSectionGeometry.fromStreet(mod, s.tCrown, s.hCurb, s.sx, s.nRoad, { gutterDepression: s.gutterDepres, gutterWidth: s.gutterWidth, sides: s.sides, backWidth: s.backWidth, backSlope: s.backSlope, backRoughness: s.backN, units });
      }
      return XSectionGeometry.fromLink(link);
    }
    if (shape === XSectShape.IRREGULAR || shape === XSectShape.CUSTOM) return XSectionGeometry.fromLink(link);
    return new XSectionGeometry(mod, shape, [g1, g2, g3, g4], { units });
  } catch {
    return null;
  }
}

/**
 * One conduit's burnable section in model units (sectionForLink): `{section, reason}`, the section empty and the
 * reason set when it is refused (no cross-section, unresolved geometry, a street without `burnStreets`, a closed
 * section, no depth, an empty reconstruction). IRREGULAR keeps the transect's asymmetry; every other shape is the
 * engine's width at a 128-interval cosine depth ladder.
 */
export function sectionForLink(session, link, options) {
  const opt = { ...burnDefaults(), ...options },
    refuse = (reason) => ({ section: emptySection(), reason });
  let xsect;
  try {
    xsect = link.xsect.asTuple();
  } catch {
    return refuse("no cross-section");
  }
  const geometry = geometryFor(session, link, xsect);
  if (!geometry) return refuse("cross-section geometry is unresolved (the engine is still BUILDING)");
  try {
    let yFull = 0,
      open = false;
    try {
      yFull = geometry.fullDepth;
      open = geometry.isOpen;
    } catch {}
    if (xsect[0] === XSectShape.STREET_XSECT) {
      if (!opt.burnStreets) return refuse('street section (enable "burn streets" to include)');
    } else if (!open) return refuse("closed section (a culvert is a structure, not terrain)");
    if (!(yFull > 0)) return refuse("section has no depth");
    if (xsect[0] === XSectShape.IRREGULAR) return transectSection(session, Math.trunc(xsect[1]));
    const depths = cosineDepthLadder(yFull, SECTION_SAMPLES);
    let widths;
    try {
      widths = Array.from(geometry.width(depths));
    } catch {
      return refuse("the engine returned no width ladder");
    }
    const section = sectionFromWidths(depths, widths);
    return { section, reason: section.station.length < 2 ? "the section reconstructed to nothing" : "" };
  } finally {
    geometry.destroy();
  }
}

/**
 * Every conduit's verdict (resolveBurnSet), accepted or not, so a report can say why one was skipped: `[{conduitId,
 * linkIndex, accepted, reason, input}]`, `input` `{conduitId, centerline, zUp, zDn, section}` for buildBurnProfile
 * when accepted. `selector`: `{mode: "allOpen" | "explicitList", conduitIds}`. `polylines`: a Map of conduit ID →
 * centerline [[x, y]] in the frame the burn runs in (e.g. `new Map(meshNetwork(session).links.map((l) => [l.id,
 * l.coords]))`); a conduit without one is refused, never guessed at. End inverts are the node invert plus the link's
 * offset, which the engine always stores as a depth above the node invert whatever LINK_OFFSETS says.
 */
export function resolveBurnSet(session, selector = { mode: "allOpen" }, options = {}, polylines = new Map()) {
  const mode = selector.mode ?? "allOpen";
  if (mode !== "allOpen" && mode !== "explicitList") throw new Error("Unknown burn selection '" + mode + "': choose all open channels or a list of conduits.");
  const explicit = new Set(selector.conduitIds ?? []),
    s = session.solver,
    ids = s.links.ids,
    out = [];
  for (let i = 0; i < ids.length; i++) {
    let link;
    try {
      link = s.links.get(i);
      if (link.type !== LinkType.CONDUIT) continue;
    } catch {
      continue;
    }
    const c = { conduitId: ids[i], linkIndex: i, accepted: false, reason: "", input: null },
      reject = (reason) => out.push(Object.assign(c, { reason }));
    if (!c.conduitId) continue;
    if (mode === "explicitList" && !explicit.has(c.conduitId)) {
      reject("not in the selection");
      continue;
    }
    const { section, reason } = sectionForLink(session, link, options);
    if (section.station.length < 2) {
      reject(reason || "no burnable section");
      continue;
    }
    const bad = validateSection(section);
    if (bad) {
      reject(bad);
      continue;
    }
    const line = polylines.get(c.conduitId);
    if (!line || line.length < 2) {
      reject("no centerline geometry");
      continue;
    }
    let from, to;
    try {
      [from, to] = [link.fromNodeIndex, link.toNodeIndex];
    } catch {}
    if (!(from >= 0 && to >= 0)) {
      reject("endpoints are unresolved");
      continue;
    }
    const zUp = s.nodes.get(from).invertElev + link.offsetUp,
      zDn = s.nodes.get(to).invertElev + link.offsetDn;
    c.input = { conduitId: c.conduitId, centerline: line, zUp, zDn, section };
    c.accepted = true;
    out.push(c);
  }
  return out;
}

/**
 * The accepted candidates as profiles in the mesh frame (the Burn Channels dialog's preparation): `xyScale` (model
 * length unit → CRS unit; mesh-generate.mjs's `xy`) multiplies the options' lengths, section stations and banks;
 * `zScale` (model length unit → mesh Z unit; meshUnits' `projectToZ`) the inverts, section elevations and
 * maxIncision. The centerlines are already in the CRS. As the dialog, profiles are prepared with chainageStep 0
 * (each centerline's own vertices; a prismatic corridor needs no more). A conduit whose profile fails is skipped with
 * a warning appended to `warnings`. Returns `{profiles, options}` (the options scaled: the rule's R and
 * maxIncision, and the fingerprint's) or `{error}`.
 */
export function prepareBurn(candidates, options, { xyScale = 1, zScale = 1 } = {}, warnings = []) {
  const opt = { ...burnDefaults(), ...options };
  for (const key of ["forceHalfWidth", "maxHalfWidth", "bankPad", "chainageStep", "lateralStep"]) opt[key] *= xyScale;
  opt.maxIncision *= zScale;
  const preparation = { ...opt, chainageStep: 0 },
    profiles = [];
  for (const c of candidates) {
    if (!c.accepted) continue;
    const s = c.input.section,
      section = { ...s, station: s.station.map((v) => v * xyScale), leftBank: s.leftBank * xyScale, rightBank: s.rightBank * xyScale, elevation: s.elevation.map((z) => z * zScale) },
      profile = buildBurnProfile({ ...c.input, section, zUp: c.input.zUp * zScale, zDn: c.input.zDn * zScale }, preparation, warnings);
    if (profile.error) {
      warnings.push("Channel " + c.conduitId + " skipped: " + profile.error);
      continue;
    }
    profiles.push(profile);
  }
  if (!profiles.length) return { error: "No selected channel has a usable open section." };
  return { profiles, options: opt };
}
