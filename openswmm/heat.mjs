/**
 * Heat configuration (interaction phase H1): the desktop's Heat Configuration dialog (openswmm.gui
 * heatconfigdialog.cpp) as one Edit kind — the cards Heat transport, Sources, Fluxes, Radiative,
 * Solar, Cloud and Channel bed and ground, and the tables Source overrides and Spatial properties.
 * Everything but HEAT_TRANSPORT lives in the heat component's file, so the first change registers it as
 * `<model>.heat` (owner 2026-11-29; the desktop names it heat-<UUID>.cfg) and Apply saves that file
 * with the deck. A card is written in one hydrothermal transaction (solver.heat.editAtomic): a value
 * the engine refuses leaves the model as it was. Values are SI (°C, m, W/m²) whatever the project's
 * units, as the engine's; a value is written only when it changes (as the desktop's), so an untouched
 * default stays unset. Ranges are the desktop's (the engine refuses rather than clamps).
 */
import { HeatAttr, HeatOverrideScope, HeatShortwaveMode, HeatSourceKind } from "./vendor/engine/enums.js";

export const HEAT = "org.hydrocouple.openswmm.heat";
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const blank = (v) => v === "" || v === null || v === undefined;
const yes = (v) => /^(YES|ON|TRUE|1)$/i.test(String(v ?? "").trim());
const yn = (b) => (b ? "YES" : "NO");
const stem = (session) => session.entry.replace(/^.*\//, "").replace(/\.[^.]*$/, "");
const heatRow = (x) => [...x.processComponents].find((c) => c.id === HEAT) ?? null;
/** A shown number: blank for a value the engine leaves unset (NaN). */
const shown = (v) => (Number.isFinite(v) ? v : "");
const differs = (a, b) => !(a === b || (Number.isNaN(a) && Number.isNaN(b)));

const sources = [
  ["RAINFALL", "Rainfall / runoff"],
  ["DWF", "Dry weather flow"],
  ["GW", "Groundwater"],
  ["RDII", "RDII"],
  ["EXTERNAL_INFLOW", "External inflow"],
  ["IFACE", "Routing interface file"],
  ["INITIAL_STATE", "Initial network state"],
];
const modules = [
  ["SURFACE_EXCHANGE", "Surface exchange (latent + sensible)"],
  ["RADIATIVE_EXCHANGE", "Radiative exchange (shortwave + longwave)"],
  ["LAYER_CONDUCTION", "LID layer conduction"],
  ["SEDIMENT_EXCHANGE", "Channel bed conduction and hyporheic exchange"],
];
const dryPolicies = [
  ["0", "Hold last temperature"],
  ["1", "Use air temperature"],
  ["2", "Use default temperature (20 °C)"],
];
const fractions = [
  ["ALBEDO", "Water albedo Rs"],
  ["SHADE_FACTOR", "Shade factor fs"],
  ["SKY_VIEW", "Sky view fsky"],
  ["EMISS_WATER", "Water emissivity"],
  ["EMISS_LANDCOVER", "Land-cover emissivity"],
  ["ATM_EMISS_COEFF", "Brunt atmospheric coefficient"],
  ["LW_REFLECTION", "Longwave reflection RL"],
];
const site = [
  ["LATITUDE", "Latitude (°, +N)", -90, 90],
  ["LONGITUDE", "Longitude (°, +E)", -180, 180],
  ["TIMEZONE", "Time zone (h from UTC)", -14, 14],
  ["ELEVATION", "Elevation (m)", -500, 9000],
];
const atmosphere = [
  ["TURBIDITY_380", "Aerosol depth at 380 nm", 0, 15],
  ["TURBIDITY_500", "Aerosol depth at 500 nm", 0, 15],
  ["PRECIP_WATER", "Precipitable water (cm)", 0, 15],
  ["OZONE", "Ozone column (cm)", 0, 15],
  ["GROUND_ALBEDO", "Ground albedo (land)", 0, 1],
];
const cloudCoefficients = [
  ["SW_ATTEN_K", "Shortwave attenuation k"],
  ["SW_ATTEN_N", "Shortwave attenuation n"],
  ["LW_CLOUD_K", "Longwave cloud k"],
];
/** [SEDIMENT_EXCHANGE] GLOBAL numbers: key, label, lowest, positive (the desktop's 1e-12 floor). */
const bedNumbers = [
  ["THERMAL_DIFFUSIVITY", "Thermal diffusivity (m²/s)", true],
  ["SOLUTE_DIFFUSIVITY", "Solute diffusivity (m²/s)", false],
  ["BED_THICKNESS", "Bed thickness (m)", true],
  ["GROUND_DEPTH", "Depth to deep ground (m)", true],
  ["HYPORHEIC_VELOCITY", "Hyporheic velocity (m/s)", false],
  ["DENSITY", "Sediment density (kg/m³)", true],
  ["SPECIFIC_HEAT", "Sediment specific heat (J/kg/K)", true],
];
const groundSources = [
  ["0", "Prescribed ground temperature"],
  ["1", "Mesh groundwater contacts"],
];
/** The sixteen per-element attributes (heatproperties.h): name, label, lowest, highest; `positive` > 0. */
export const heatAttributes = [
  ["ALBEDO", "Water albedo", 0, 1],
  ["SHADE_FACTOR", "Shade factor", 0, 1],
  ["SKY_VIEW", "Sky view", 0, 1],
  ["EMISS_WATER", "Water emissivity", 0, 1],
  ["EMISS_LANDCOVER", "Land-cover emissivity", 0, 1],
  ["LANDCOVER_TEMPERATURE", "Land-cover temperature (°C)", -Infinity, Infinity],
  ["THERMAL_DIFFUSIVITY", "Bed thermal diffusivity (m²/s)", 0, Infinity, true],
  ["SOLUTE_DIFFUSIVITY", "Bed solute diffusivity (m²/s)", 0, Infinity],
  ["BED_THICKNESS", "Bed thickness (m)", 0, Infinity, true],
  ["GROUND_DEPTH", "Deep-ground depth (m)", 0, Infinity, true],
  ["GROUND_TEMPERATURE", "Ground temperature (°C)", -Infinity, Infinity],
  ["HYPORHEIC_VELOCITY", "Hyporheic velocity (m/s)", 0, Infinity],
  ["SEDIMENT_DENSITY", "Sediment density (kg/m³)", 0, Infinity, true],
  ["SEDIMENT_SPECIFIC_HEAT", "Sediment specific heat (J/kg/K)", 0, Infinity, true],
  ["MESH_POROSITY", "Mesh-bed porosity (0–1)", 0, 1],
  ["GROUND_SOURCE", "Ground heat source (0 prescribed, 1 mesh contacts)", 0, 1],
];
const scopes = { TAG: "Network tag", NODE: "Node", LINK: "Link", MESH_TAG: "Mesh region tag", CELL2D: "2D cell" };

/** An attribute value's problem (null when the engine takes it), as heatPropertyValueValid. */
export function attributeProblem(attr, value) {
  const a = heatAttributes.find(([k]) => k === attr);
  if (!a) return "choose a property";
  const [, label, lo, hi, positive] = a;
  const n = Number(value);
  if (blank(value) || !Number.isFinite(n)) return label + " needs a number";
  if (attr === "GROUND_SOURCE") return n === 0 || n === 1 ? null : "the ground heat source is 0 (prescribed) or 1 (mesh contacts)";
  if (positive) return n > 0 ? null : label + " must be more than 0";
  if (n < lo || n > hi) return label + " is between " + lo + " and " + hi;
  return null;
}
/** Whether an attribute is a bed (sediment) one: not on nodes. */
export const isBedAttribute = (attr) => heatAttributes.findIndex(([k]) => k === attr) >= 6;
/** The attributes a node (the six radiative ones) or a conduit (those and the eight bed ones) takes, as the desktop's attribute table. */
export const elementAttributes = (kind) => heatAttributes.slice(0, kind === "node" ? 6 : 14);
/** An attribute's name among the model attributes (the desktop's `heat.<key>` columns). */
export const attributeName = (attr) => "heat_" + (attr === "SHADE_FACTOR" ? "shade" : attr.toLowerCase());
/**
 * Register the heat component when the model's heat settings are configured but have no file yet (the
 * desktop's ensureHeatConfigurationFile): the climate's shared cloud lives in the heat file.
 */
export function ensureHeatFile(session) {
  const x = session.solver;
  if (x.heat.authoringFlags & 1 && !heatRow(x)) x.processComponents.register(HEAT, stem(session) + ".heat");
}
/** Whether the model uses heat: HEAT_TRANSPORT on or the heat component registered. */
export const heatInUse = (session) => yes(session.solver.options.get("HEAT_TRANSPORT")) || !!heatRow(session.solver);
/** An element's effective value of an attribute and where it comes from, in words (a blank field's hint). */
export function inheritedText(session, attr, scope, id) {
  const e = session.solver.heat.effectiveElement(attr, scope, id);
  if (e.source === 4) return "air temperature";
  if (e.source === 5) return "ground series " + e.sourceName;
  const from = { 0: "model-wide", 1: "tag " + e.sourceName, 2: "this node", 3: "this link", 6: "cell " + e.sourceName, 7: "mesh tag " + e.sourceName }[e.source] ?? e.sourceName;
  return (Number.isFinite(e.value) ? String(+e.value.toPrecision(6)) : "") + " (" + from + ")";
}

/** The Heat kind's cards (the shape of properties.mjs groups). */
export function heatGroups(session) {
  const x = session.solver,
    h = x.heat,
    o = x.options,
    registered = heatRow(x),
    series = [["", "— choose —"], ...session.timeseriesIds().map((t) => [t, t])];
  const card = (key, title, fields, note) => ({ key, title, fields, note, restore: key === "transport" ? undefined : { registered: !!registered, values: Object.fromEntries(fields.map((f) => [f.name, f.value])) } });
  const on = yes(o.get("HEAT_TRANSPORT")),
    ignored = yes(o.get("IGNORE_QUALITY"));
  const lid = h.lidMaterial;
  const sw = HeatShortwaveMode[h.shortwaveMode] ?? "CONSTANT";
  const lc = h.radiative.get("LANDCOVER_TEMPERATURE");
  const ground = h.sediment.groundTimeseries;
  const cloudSeries = h.cloud.timeseries;
  return [
    {
      key: "transport",
      title: "Heat transport",
      fields: [{ name: "enabled", label: "Simulate temperature transport", type: "check", value: yn(on) }],
      note:
        (on ? (ignored ? "Water quality is ignored (IGNORE_QUALITY), so no temperature is carried. " : "Temperature (°C) is carried as the reserved species __TEMPERATURE__. ") : "Heat transport is off ([OPTIONS] HEAT_TRANSPORT): no temperature is tracked; the settings below are kept and have no effect until it is on. ") +
        (registered ? "The settings below are saved in " + registered.config + " (a process component)." : "The first change below registers the heat component with " + stem(session) + ".heat; Apply saves that file with the deck."),
    },
    card(
      "sources",
      "Sources",
      sources.flatMap(([k, label]) => [
        { name: "set:" + k, label, type: "check", value: yn(h.sources.isConfigured(k)) },
        { name: "t:" + k, label: label + " temperature", unit: "°C", type: "number", value: h.sources.get(k), when: { name: "set:" + k, in: ["YES"] } },
      ]),
      "Inlet temperature of the water entering by each pathway ([HEAT_SOURCES]), from −50 to 100 °C. An unchecked source takes the 20 °C default and writes no row. Dry weather flow and external inflow can be set per node (Source overrides).",
    ),
    card(
      "fluxes",
      "Fluxes",
      [...modules.map(([k, label]) => ({ name: k, label, type: "check", value: yn(h.modules.get(k)) })), { name: "dry", label: "Dry element temperature", type: "choice", value: String(h.dryPolicy), choices: dryPolicies }],
      "The energy-flux modules ([HEAT_FLUXES]); with every module off, temperature is carried and mixed as a conservative tracer. LID material assumptions (read-only): water conductivity " +
        lid.waterConductivity +
        " W/m/K; soil conductivity " +
        lid.soilConductivity +
        " W/m/K; soil density " +
        lid.soilDensity +
        " kg/m³; specific heat " +
        lid.soilSpecificHeat +
        " J/kg/K.",
    ),
    card(
      "radiative",
      "Radiative",
      [
        { name: "mode", label: "Incoming shortwave", type: "choice", value: sw, choices: [["CONSTANT", "Constant"], ["TIMESERIES", "Time series"], ["COMPUTED", "Computed (solar position + Bird clear sky)"]] },
        { name: "shortwave", label: "Shortwave", unit: "W/m²", type: "number", value: h.radiative.get("SHORTWAVE"), when: { name: "mode", in: ["CONSTANT"] } },
        { name: "swSeries", label: "Shortwave time series", type: "choice", value: h.shortwaveTimeseries, choices: series, when: { name: "mode", in: ["TIMESERIES"] } },
        ...fractions.map(([k, label]) => ({ name: k, label, type: "number", value: h.radiative.get(k) })),
        { name: "lcSet", label: "Set land-cover temperature (otherwise use air temperature)", type: "check", value: yn(Number.isFinite(lc)) },
        { name: "lc", label: "Land-cover temperature", unit: "°C", type: "number", value: shown(lc), when: { name: "lcSet", in: ["YES"] } },
      ],
      "Shortwave and longwave exchange ([RADIATIVE_FLUXES]), used with Radiative exchange on (Fluxes). Computed shortwave needs the explicit site (Solar). The fractions are from 0 to 1; a node's, link's or tag's own value is a Spatial properties row.",
    ),
    card(
      "solar",
      "Solar",
      [
        { name: "site", label: "Set latitude and longitude explicitly", type: "check", value: yn(h.solarSited) },
        ...site.map(([k, label]) => ({ name: k, label, type: "number", value: shown(h.solar.get(k)), when: { name: "site", in: ["YES"] } })),
        ...atmosphere.map(([k, label]) => ({ name: k, label, type: "number", value: h.solar.get(k) })),
      ],
      "The site and the clear-sky atmosphere ([SOLAR_RADIATION]) used when the shortwave is computed. Without a time zone the deck's clock is taken as UTC; without an elevation the climate's is used.",
    ),
    card(
      "cloud",
      "Cloud",
      [
        { name: "on", label: "Cloud cover configured", type: "check", value: yn(h.cloud.configured) },
        { name: "from", label: "Fraction from", type: "choice", value: cloudSeries ? "TIMESERIES" : "CONSTANT", choices: [["CONSTANT", "A constant"], ["TIMESERIES", "A time series"]], when: { name: "on", in: ["YES"] } },
        { name: "fraction", label: "Fraction [0..1]", type: "number", value: h.cloud.get("FRACTION"), when: { name: "from", in: ["CONSTANT"] } },
        { name: "series", label: "Fraction time series", type: "choice", value: cloudSeries, choices: series, when: { name: "from", in: ["TIMESERIES"] } },
        ...cloudCoefficients.map(([k, label]) => ({ name: k, label, type: "number", value: h.cloud.get(k), when: { name: "on", in: ["YES"] } })),
      ],
      "One cloud fraction ([CLOUD_COVER]) attenuates the shortwave and raises the atmospheric longwave emissivity; the coefficients are from 0 to 10. A measured shortwave series already holds its clouds: with one, only the longwave correction is worth having.",
    ),
    card(
      "bed",
      "Channel bed and ground",
      [
        ...bedNumbers.slice(0, 4).map(([k, label]) => ({ name: k, label, type: "number", value: h.sediment.get(k) })),
        { name: "groundSet", label: "Set ground temperature (otherwise default 12 °C)", type: "check", value: yn(h.sediment.isConfigured("GROUND_TEMPERATURE")) },
        { name: "groundFrom", label: "Ground boundary", type: "choice", value: ground ? "TIMESERIES" : "CONSTANT", choices: [["CONSTANT", "Constant"], ["TIMESERIES", "Time series"]], when: { name: "groundSet", in: ["YES"] } },
        { name: "ground", label: "Ground temperature", unit: "°C", type: "number", value: h.sediment.get("GROUND_TEMPERATURE"), when: { name: "groundFrom", in: ["CONSTANT"] } },
        { name: "groundSeries", label: "Ground temperature series", type: "choice", value: ground, choices: series, when: { name: "groundFrom", in: ["TIMESERIES"] } },
        ...bedNumbers.slice(4).map(([k, label]) => ({ name: k, label, type: "number", value: h.sediment.get(k) })),
        { name: "initSet", label: "Set initial bed temperature (otherwise inherit ground temperature)", type: "check", value: yn(h.sediment.isConfigured("INITIAL_TEMPERATURE")) },
        { name: "init", label: "Initial bed temperature", unit: "°C", type: "number", value: h.sediment.get("INITIAL_TEMPERATURE"), when: { name: "initSet", in: ["YES"] } },
        { name: "MESH_POROSITY", label: "Mesh-bed porosity (0–1)", type: "number", value: h.sediment.get("MESH_POROSITY") },
        { name: "GROUND_SOURCE", label: "Ground heat source", type: "choice", value: String(h.sediment.get("GROUND_SOURCE")), choices: groundSources },
      ],
      "The 1D channel and conduit beds ([SEDIMENT_EXCHANGE]), used with Channel bed conduction on (Fluxes); SI units. For 2D mesh-bed materials and hyporheic velocity use Spatial properties with a 2D cell or mesh-region-tag scope. The mesh-bed porosity and the ground heat source (mesh contacts: the deep ground of routed channels from the 2D groundwater) are set here for the whole model, beyond the desktop's card.",
    ),
  ];
}

/** Check a Heat card and write it in one transaction; returns the card as the engine now holds it. */
export function applyHeat(session, key, values) {
  const x = session.solver,
    h = x.heat,
    v = values.restore ? values.restore.values : values;
  const errors = [];
  const need = (cond, message) => {
    if (!cond) errors.push(message);
  };
  const num = (name) => Number(v[name]);
  const ranged = (name, label, lo, hi) => {
    const n = num(name);
    need(!blank(v[name]) && Number.isFinite(n) && n >= lo && n <= hi, label + " is between " + lo + " and " + hi + ".");
    return n;
  };
  const series = (name, label) => {
    const t = session.timeseriesIds().find((s) => same(s, v[name]));
    need(t !== undefined, "Choose the " + label + ".");
    return t;
  };
  const writes = [];
  if (key === "transport") {
    const on = v.enabled === "YES";
    if (on !== yes(x.options.get("HEAT_TRANSPORT"))) writes.push(() => x.options.set("HEAT_TRANSPORT", yn(on)));
  } else if (key === "sources") {
    for (const [k, label] of sources) {
      if (v["set:" + k] === "YES") {
        const t = ranged("t:" + k, label + "'s temperature", -50, 100);
        if (!h.sources.isConfigured(k) || differs(h.sources.get(k), t)) writes.push(() => h.sources.set(k, t));
      } else if (h.sources.isConfigured(k)) writes.push(() => h.sources.clear(k));
    }
  } else if (key === "fluxes") {
    for (const [k] of modules) if ((v[k] === "YES") !== h.modules.get(k)) writes.push(() => h.modules.set(k, v[k] === "YES"));
    const dry = Number(v.dry);
    need([0, 1, 2].includes(dry), "Choose what a dry element reports.");
    if (dry !== h.dryPolicy) writes.push(() => (h.dryPolicy = dry));
  } else if (key === "radiative") {
    const mode = v.mode;
    need(["CONSTANT", "TIMESERIES", "COMPUTED"].includes(mode), "Choose where the shortwave comes from.");
    if (mode === "CONSTANT") {
      const sw = ranged("shortwave", "The shortwave", 0, 1500);
      if (h.shortwaveMode !== HeatShortwaveMode.CONSTANT) writes.push(() => (h.shortwaveMode = "CONSTANT"));
      // The value is refused unless the mode is constant: set after the mode.
      writes.push(() => differs(h.radiative.get("SHORTWAVE"), sw) && h.radiative.set("SHORTWAVE", sw));
    } else if (mode === "TIMESERIES") {
      const t = series("swSeries", "shortwave time series");
      if (h.shortwaveMode !== HeatShortwaveMode.TIMESERIES || h.shortwaveTimeseries !== t) writes.push(() => h.setShortwaveTimeseries(t));
    } else if (mode === "COMPUTED") {
      need(h.solarSited, "Computed shortwave needs the site: set the latitude and longitude explicitly (Solar) first.");
      if (h.shortwaveMode !== HeatShortwaveMode.COMPUTED) writes.push(() => (h.shortwaveMode = "COMPUTED"));
    }
    for (const [k, label] of fractions) {
      const n = ranged(k, label, 0, 1);
      if (differs(h.radiative.get(k), n)) writes.push(() => h.radiative.set(k, n));
    }
    const lc = h.radiative.get("LANDCOVER_TEMPERATURE");
    if (v.lcSet === "YES") {
      const n = ranged("lc", "The land-cover temperature", -1e6, 1e6);
      if (differs(lc, n)) writes.push(() => h.radiative.set("LANDCOVER_TEMPERATURE", n));
    } else if (Number.isFinite(lc)) writes.push(() => h.radiative.set("LANDCOVER_TEMPERATURE", NaN));
  } else if (key === "solar") {
    if (v.site === "YES") {
      for (const [k, label, lo, hi] of site) {
        const n = ranged(k, label, lo, hi);
        // Latitude and longitude written mark the site explicit (also when the value is the same).
        if (differs(h.solar.get(k), n) || (!h.solarSited && (k === "LATITUDE" || k === "LONGITUDE"))) writes.push(() => h.solar.set(k, n));
      }
    } else if (h.solarSited) {
      need(h.shortwaveMode !== HeatShortwaveMode.COMPUTED, "The computed shortwave needs the explicit site: choose a constant or a time series (Radiative) first.");
      writes.push(() => h.solar.clear());
    }
    for (const [k, label, lo, hi] of atmosphere) {
      const n = ranged(k, label, lo, hi);
      if (differs(h.solar.get(k), n)) writes.push(() => h.solar.set(k, n));
    }
  } else if (key === "cloud") {
    if (v.on !== "YES") {
      if (h.cloud.configured) writes.push(() => h.cloud.clear());
    } else {
      const coefficients = cloudCoefficients.map(([k, label]) => [k, ranged(k, label, 0, 10)]);
      if (v.from === "TIMESERIES") {
        const t = series("series", "cloud fraction time series");
        if (h.cloud.timeseries !== t) writes.push(() => h.cloud.setTimeseries(t));
      } else {
        const f = ranged("fraction", "The cloud fraction", 0, 1);
        // A bound series stays bound when a constant is written: start the record again.
        if (h.cloud.timeseries) writes.push(() => h.cloud.clear());
        writes.push(() => (!h.cloud.configured || differs(h.cloud.get("FRACTION"), f)) && h.cloud.set("FRACTION", f));
      }
      for (const [k, n] of coefficients) writes.push(() => differs(h.cloud.get(k), n) && h.cloud.set(k, n));
    }
  } else if (key === "bed") {
    const s = h.sediment;
    for (const [k, label, positive] of bedNumbers) {
      const n = num(k);
      need(!blank(v[k]) && Number.isFinite(n) && (positive ? n >= 1e-12 : n >= 0) && n <= 1e12, label + (positive ? " is more than 0" : " is 0 or more") + " (up to 1e12).");
      if (differs(s.get(k), n)) writes.push(() => s.set(k, n));
    }
    if (v.groundSet === "YES") {
      if (v.groundFrom === "TIMESERIES") {
        const t = series("groundSeries", "ground temperature series");
        if (s.groundTimeseries !== t) writes.push(() => (s.groundTimeseries = t));
      } else {
        const n = ranged("ground", "The ground temperature", -1e6, 1e6);
        if (!s.isConfigured("GROUND_TEMPERATURE") || s.groundTimeseries || differs(s.get("GROUND_TEMPERATURE"), n)) writes.push(() => s.set("GROUND_TEMPERATURE", n));
      }
    } else if (s.isConfigured("GROUND_TEMPERATURE")) writes.push(() => s.clear("GROUND_TEMPERATURE"));
    if (v.initSet === "YES") {
      const n = ranged("init", "The initial bed temperature", -1e6, 1e6);
      if (!s.isConfigured("INITIAL_TEMPERATURE") || differs(s.get("INITIAL_TEMPERATURE"), n)) writes.push(() => s.set("INITIAL_TEMPERATURE", n));
    } else if (s.isConfigured("INITIAL_TEMPERATURE")) writes.push(() => s.clear("INITIAL_TEMPERATURE"));
    const porosity = ranged("MESH_POROSITY", "The mesh-bed porosity", 0, 1);
    if (differs(s.get("MESH_POROSITY"), porosity)) writes.push(() => s.set("MESH_POROSITY", porosity));
    const gs = Number(v.GROUND_SOURCE);
    need(gs === 0 || gs === 1, "Choose the ground heat source.");
    if (differs(s.get("GROUND_SOURCE"), gs)) writes.push(() => s.set("GROUND_SOURCE", gs));
  } else throw new Error("No heat card " + key + ".");
  if (errors.length) throw new Error(errors.join(" "));
  h.editAtomic(() => {
    // The settings live in the component's file: register it first (the desktop does too).
    if (key !== "transport" && !heatRow(x)) x.processComponents.register(HEAT, stem(session) + ".heat");
    for (const w of writes) w();
    // Undo of the first change: the component goes again.
    if (values.restore && !values.restore.registered) x.processComponents.remove(HEAT);
  });
  return heatGroups(session).find((g) => g.key === key);
}

// ---- process overview (H5a) -----------------------------------------------------------------------
/** The desktop's runtime overview (heatconfigdialog.cpp runtimeOverviewText): modules, receipts. */
const moduleNames = [
  ["SURFACE_EXCHANGE", "Water-surface heat exchange"],
  ["RADIATIVE_EXCHANGE", "Radiation"],
  ["LAYER_CONDUCTION", "LID layer heat transfer"],
  ["SEDIMENT_EXCHANGE", "1D channel-bed exchange"],
];
const meshReceipts = [
  [4, "mesh atmosphere"],
  [5, "mesh radiation"],
  [7, "mesh latent heat"],
  [9, "water to bed"],
];
const groundReceipts = [
  [4, "soil advection"],
  [6, "soil surface"],
  [7, "soil deep boundary"],
  [9, "soil lateral"],
  [14, "channel contact"],
  [15, "LID contact"],
  [11, "soil residual"],
];
/**
 * The saved heat state and the thermal domains' statuses of a model (`surface` the 2D instance of a split
 * run), and with `receipts` the cumulative signed energy each process received since initialization, in J
 * (summed over the cells; a receipt the engine refuses or that has no finite value is left out, as the
 * desktop's).
 */
export function heatState(network, surface = null, receipts = false) {
  const read = (f) => {
    try {
      return f();
    } catch {
      return null;
    }
  };
  const h = network.heat,
    mesh2d = surface ?? network;
  const state = {
    format: "openswmm-heat-overview",
    version: 1,
    enabled: h.enabled,
    qualityIgnored: yes(network.options.get("IGNORE_QUALITY")),
    modules: Object.fromEntries(moduleNames.map(([k]) => [k, h.modules.get(k)])),
    mesh: read(() => mesh2d.heat.meshStatus),
    ground: read(() => mesh2d.heat.groundStatus()),
    channel: read(() => h.channelGroundStatus()),
  };
  if (receipts) {
    const cells = read(() => mesh2d.surface2d.nCells) ?? 0;
    const sum = (get, kind) => {
      let total = 0,
        found = false;
      for (let first = 0; first < cells; first += 4096)
        for (const v of get(kind, first, Math.min(4096, cells - first)))
          if (Number.isFinite(v)) {
            total += v;
            found = true;
          }
      return found ? total : null;
    };
    state.receipts = [];
    const add = (list, get) => {
      for (const [kind, name] of list) {
        const total = read(() => sum(get, kind));
        if (total !== null) state.receipts.push([name, total]);
      }
    };
    if (cells > 0 && state.mesh?.initialized) add(meshReceipts, (k, f, c) => mesh2d.heat.meshValues(k, f, c));
    if (cells > 0 && state.ground?.initialized) add(groundReceipts, (k, f, c) => mesh2d.heat.groundValues(k, f, c));
  }
  return state;
}
/** Whether a model uses heat in any domain (then a run saves its overview). */
export const heatRequested = (state) => !!(state.enabled || state.mesh?.requested || state.ground?.requested || state.channel?.requested);
const onOff = (b) => (b ? "active" : "inactive");
/** Eight significant digits, as the desktop's %g (1.8487729e+9; 0; 12.5). */
const significant = (v) => {
  const t = v.toPrecision(8);
  return t.includes("e") ? t.replace(/\.?0+e/, "e") : String(Number(t));
};
const domainState = (requested, ready, active, reason) => {
  const result = !requested ? "not requested" : !ready ? "requested; not initialized" : active ? "active" : "initialized; inactive";
  const why = String(reason ?? "").trim();
  return why ? result + " — " + why : result;
};
/**
 * The overview's lines, in the desktop's words: the saved state (from the open model) and, when a run
 * saved its overview, the domains' activation and receipts from that run.
 */
export function overviewLines(saved, run) {
  const lines = ["Saved network and lumped temperature transport: " + (saved.enabled ? "on" : "off") + "."];
  if (saved.qualityIgnored) lines.push("Network and lumped temperature transport is inactive while Water quality is off. Mesh temperature has a separate activation setting.");
  else if (!saved.enabled) lines.push("Temperature transport is off; pollutant, reaction, MSX and water-age settings remain independent.");
  for (const [k, name] of moduleNames) {
    let state = saved.modules[k] ? "saved on" : "saved off";
    if (saved.modules[k] && (!saved.enabled || saved.qualityIgnored)) state += "; inactive for network and lumped domains";
    lines.push(name + ": " + state + ".");
  }
  const { mesh, ground, channel } = saved;
  if (mesh) lines.push("2D heat: " + domainState(mesh.requested, false, false, mesh.reason) + ".");
  if (ground) lines.push("Porous-soil heat: " + domainState(ground.requested, false, false, ground.reason) + ".");
  if (channel) lines.push("Routed-channel/soil exchange: " + domainState(channel.requested, false, false, channel.reason) + ".");
  if (!run) {
    lines.push("Runtime activation and energy receipts are not available until the model is initialized: a run saves them.");
    return lines;
  }
  lines.push("Last run:");
  if (run.mesh) {
    const bed = run.mesh.bedModel === 1 ? "local bed storage" : run.mesh.bedModel === 2 ? "ground-column bed" : "no bed model";
    lines.push("2D surface heat: " + onOff(run.mesh.surfaceActive) + "; radiation: " + onOff(run.mesh.radiativeActive) + "; bed: " + onOff(run.mesh.bedActive) + " (" + bed + ").");
    if (run.mesh.reason) lines.push("2D heat reason: " + run.mesh.reason);
    if (run.mesh.experimental) lines.push("2D heat capability is marked experimental.");
  }
  if (run.ground) {
    const g = run.ground;
    lines.push("Porous-soil heat: " + domainState(g.requested, g.initialized, g.conductionActive || g.lateralActive, g.reason) + "; " + g.aquiferCells + " aquifer cells, " + g.standaloneCells + " standalone cells, " + g.thermalLayers + " thermal layers; lateral conduction " + onOff(g.lateralActive) + ".");
    if (g.experimental) lines.push("Porous-soil heat capability is marked experimental.");
  }
  if (run.channel) {
    const c = run.channel;
    lines.push("Routed-channel/soil exchange: " + domainState(c.requested, c.initialized, c.exchangeActive, c.reason) + "; " + c.mappedLinks + " mapped links, " + c.contactCells + " contact cells and " + c.contactIntervals + " contact intervals.");
    if (c.experimental) lines.push("Routed-channel/soil exchange is marked experimental.");
  }
  if (run.receipts?.length) {
    lines.push("Measured cumulative signed receipts since initialization (SI joules): " + run.receipts.map(([name, j]) => name + " " + significant(j) + " J").join("; ") + ".");
    lines.push("Activity is shown separately from receipt totals; a zero signed total does not mean that a process is disabled.");
  } else if (run.mesh?.initialized || run.ground?.initialized) lines.push("No cumulative energy receipts are available for the initialized thermal domains.");
  return lines;
}

// ---- tables -------------------------------------------------------------------------------------
const nodeId = (x, id) => x.nodes.ids.find((n) => same(n, id));
const linkId = (x, id) => x.links.ids.find((n) => same(n, id));
const networkTags = (x) => [...new Set([...x.nodes.ids.map((id) => x.nodes.get(id).tag), ...x.links.ids.map((id) => x.links.get(id).tag)].filter(Boolean))];
const meshTags = (session) => [...new Set((session.cells?.tag ?? []).filter(Boolean))];
const cellCount = (session) => session.cells?.mannings?.length ?? 0;

const tables = {
  heatSourceOverrides: {
    title: "Source overrides",
    columns: (session) => [
      { key: "source", label: "Source", type: "choice", choices: ["DWF", "EXTERNAL_INFLOW"], labels: { DWF: "Dry weather flow", EXTERNAL_INFLOW: "External inflow" } },
      { key: "node", label: "Node", type: "choice", choices: session.solver.nodes.ids },
      { key: "value", label: "Temperature (°C)", type: "number" },
    ],
    read: (x) => [...x.heat.nodeOverrides].map((r) => ({ values: { source: HeatSourceKind[r.source], node: x.nodes.getId(r.nodeIndex), value: r.tempC } })),
    check: (session, row, label) => {
      const v = row.values;
      if (v.source !== "DWF" && v.source !== "EXTERNAL_INFLOW") return label + ": choose dry weather flow or external inflow.";
      if (nodeId(session.solver, v.node) === undefined) return label + ": choose the node.";
      const n = Number(v.value);
      return blank(v.value) || !(n >= -50 && n <= 100) ? label + ": the temperature is between −50 and 100 °C." : null;
    },
    key: (row) => row.values.source + "|" + String(row.values.node).toUpperCase(),
    replace: (session, rows) => {
      const x = session.solver,
        o = x.heat.nodeOverrides;
      for (let i = o.length - 1; i >= 0; i--) o.remove(i);
      for (const { values: v } of rows) o.set(v.source, nodeId(x, v.node), Number(v.value));
    },
    note: "A node's own inlet temperature for dry weather flow or external inflow ([HEAT_SOURCES] NODE rows), in place of the model-wide one (Sources). Saved in the heat component's file.",
  },
  heatSpatial: {
    title: "Spatial properties",
    columns: () => [
      { key: "property", label: "Property", type: "choice", choices: heatAttributes.map(([k]) => k), labels: Object.fromEntries(heatAttributes.map(([k, label]) => [k, label])) },
      { key: "scope", label: "Scope", type: "choice", choices: Object.keys(scopes), labels: scopes },
      { key: "element", label: "Object / tag / cell ID", type: "text" },
      { key: "value", label: "Value (SI / °C)", type: "number" },
    ],
    read: (x) => [...x.heat.elementOverrides].map((r) => ({ values: { property: HeatAttr[r.attr], scope: HeatOverrideScope[r.scope], element: r.name, value: r.value } })),
    check: (session, row, label) => {
      const x = session.solver,
        v = row.values,
        t = String(v.element ?? "").trim();
      if (!heatAttributes.some(([k]) => k === v.property)) return label + ": choose a property.";
      if (!(v.scope in scopes)) return label + ": choose the scope.";
      if (isBedAttribute(v.property) && v.scope === "NODE") return label + ": bed properties apply to conduit beds and cannot target nodes.";
      if (v.property === "GROUND_SOURCE" && v.scope !== "TAG" && v.scope !== "LINK") return label + ": the ground heat source is set on a link or a network tag only.";
      if (v.scope === "NODE" && nodeId(x, t) === undefined) return label + ": no node " + (t || "named") + ".";
      if (v.scope === "LINK" && linkId(x, t) === undefined) return label + ": no link " + (t || "named") + ".";
      if (v.scope === "TAG" && !networkTags(x).includes(t)) return label + ": no node or link is tagged " + (t || "(blank)") + ".";
      if ((v.scope === "MESH_TAG" || v.scope === "CELL2D") && !cellCount(session)) return label + ": this model has no 2D surface.";
      if (v.scope === "MESH_TAG" && !meshTags(session).includes(t)) return label + ": no 2D cell is tagged " + (t || "(blank)") + ".";
      if (v.scope === "CELL2D" && !(/^\d+$/.test(t) && +t >= 1 && +t <= cellCount(session))) return label + ": a 2D cell is a number from 1 to " + cellCount(session) + ".";
      const problem = attributeProblem(v.property, v.value);
      return problem ? label + ": " + problem + "." : null;
    },
    key: (row) => row.values.property + "|" + row.values.scope + "|" + (row.values.scope === "NODE" || row.values.scope === "LINK" ? target(null, row.values).toUpperCase() : target(null, row.values)), // tags exact, as the engine's
    replace: (session, rows) => {
      const o = session.solver.heat.elementOverrides;
      for (let i = o.length - 1; i >= 0; i--) o.remove(i);
      for (const { values: v } of rows) o.set(v.property, v.scope, target(session.solver, v), Number(v.value));
    },
    note: "Overrides apply to a named link or node, a network tag, a mesh region tag or a 2D cell (numbered from 1); precedence is global, then tag, then the element. Bed properties apply to conduit beds and cannot target nodes. Remove a row to inherit the tag's or the model-wide value. Saved in the heat component's file.",
  },
};
/** A Spatial properties row's target as the engine names it (the model's spelling of a node or link). */
function target(x, v) {
  const t = String(v.element ?? "").trim();
  if (!x) return v.scope === "CELL2D" ? String(Number(t)) : t;
  if (v.scope === "NODE") return nodeId(x, t);
  if (v.scope === "LINK") return linkId(x, t);
  return v.scope === "CELL2D" ? String(Number(t)) : t;
}
export const heatTables = Object.keys(tables);

export function heatRows(session, name) {
  const t = tables[name];
  return { name, title: t.title, scopes: null, columns: t.columns(session), rows: t.read(session.solver), note: t.note };
}
/** A table's rows alone (a card needs only its own rows). */
export function readHeatRows(session, name) {
  return tables[name].read(session.solver);
}
/** Check one row as the table does (`label` starts the message); null when it is good. */
export function checkHeatRow(session, name, row, label) {
  return tables[name].check(session, row, label);
}
/** Replace a table's rows, checked first, in one transaction (the component registered on the first change). */
export function setHeatRows(session, name, rows) {
  const t = tables[name],
    x = session.solver,
    before = t.read(x);
  const errors = [],
    seen = new Set();
  rows.forEach((row, i) => {
    const label = "Row " + (i + 1),
      problem = t.check(session, row, label);
    if (problem) return errors.push(problem);
    const k = t.key(row);
    if (seen.has(k)) errors.push(label + " repeats an earlier row.");
    seen.add(k);
  });
  if (errors.length) throw new Error(errors.join(" "));
  x.heat.editAtomic(() => {
    if (rows.length && !heatRow(x)) x.processComponents.register(HEAT, stem(session) + ".heat");
    t.replace(session, rows);
  });
  return before;
}
