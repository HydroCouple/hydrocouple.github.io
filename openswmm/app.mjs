import { attachNetwork, networkInfo } from "./coupling.mjs";
import { lonLat, domainFromGeoJSON, linesFromGeoJSON } from "./surface.mjs";
import { sketch, deckNetwork, ModelView } from "./view.mjs";
import { addPalette } from "./edit-tools.mjs";
import { LayerTree, contentOf } from "./layers.mjs";
import { layersPanel } from "./layers-panel.mjs";
import { PanelLayout, panelChrome } from "./panels.mjs";
import { Timeline, timelineBar, clock } from "./timeline.mjs";
import { placement, anchorPlacement, parseCrs, resolveCrs } from "./crs.mjs";
import { addDrawnFeature, removeLastDrawn, drawnGeometryOf, drawnFileName } from "./drawn-layer.mjs";
import { pack, unpack, save, recentProjects, reopen, forget, newProjectId, zipLibrary } from "./project.mjs";
import { readShapefile, shapefileSets, zipEntries } from "./shapefile.mjs";
import { recentList } from "./recent-view.mjs";
import { Editor } from "./editor.mjs";
import { SelectionModel } from "./selection.mjs";
import { PlotModel, maxSeries } from "./plots.mjs";
import { plotPanel } from "./plot-view.mjs";
import { DepthStyle, depthStyleDefaults } from "./depth-style.mjs";
import { depthStyleForm } from "./depth-style-view.mjs";
import { StreakStyle } from "./streak-style.mjs";
import { streakStyleForm } from "./streak-style-view.mjs";
import { SymbolStyle, styledLeaves } from "./symbol-style.mjs";
import { symbolStyleForm } from "./symbol-style-view.mjs";
import { ResultStyle, resultLeaves, resultVariables, classify, categorize, ruleColors, ruleFields, sizePixels } from "./result-style.mjs";
import { resultStyleParts } from "./result-style-view.mjs";
import { resultsView } from "./results-view.mjs";
import { surfaceOutputPath } from "./surface-results.mjs";
import { parseSummaryTables, speciesLabel } from "./result-tables.mjs";
import { catalog } from "./vendor/engine/index.js";
import { basemapPicker } from "./basemaps-view.mjs";
import { ProfileSet, networkOf, route, pipeProfile, peakIndex, lineSamples, atSamples } from "./profiles.mjs";
import { profilePanel } from "./profile-view.mjs";
import { RunStatus, jobRows } from "./run-status.mjs";
import { runStatusPage } from "./run-status-view.mjs";
import { surfacePreflight, oneDimensional } from "./preflight.mjs";
import { hotStartKind, hotStartUnits } from "./hotstart.mjs";
import { hotStartView } from "./hotstart-view.mjs";
import { vertexValues } from "./depth-style.mjs";
import { scenarioPanel } from "./scenarios.mjs";
import { dataPanel } from "./data-panel.mjs";
import { readCollections } from "./observations.mjs";
import { observationsView } from "./observations-view.mjs";
import { assignmentView } from "./assignment-view.mjs";
import { openRaster, defaultStyle, modelToRaster } from "./rasters.mjs";
import { rasterSize } from "./terrain.mjs";
import { rasterStyleView } from "./raster-style-view.mjs";
import { parseGeoJson, placeLayer } from "./features.mjs";
import { readGeoPackage } from "./geopackage.mjs";
import { blankProject } from "./blank.mjs";
const $ = (id) => document.getElementById(id),
  decoder = new TextDecoder(),
  encoder = new TextEncoder();
const topoKey = "openswmm.opentopographyKey";
let config = {},
  project,
  run,
  sweep = null, // the last scenario sweep of this session: { names, results }
  job,
  loadId = 0,
  preview = {},
  placed = null, // where the current model sits on the globe (crs.mjs), null for local coordinates
  placeSeq = 0,
  observations = { collections: [], problems: [] }, // the project's observation collections (O1b)
  rasterLayers = [], // the project's raster layers (R0): [{id, path, raster, style}], top first
  rasterSeq = 0,
  featureLayers = [], // the project's feature layers (F0): [{id, path, layer}], top first
  featureSeq = 0;
const status = (s) => {
  $("status").textContent = s;
};
try {
  const r = await fetch("./config.json");
  if (r.ok) config = await r.json();
} catch {}
// The layer tree is the one model the Layers panel and the map both read.
const layers = new LayerTree({ reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches });
// Symbols of the SWMM kinds and the mesh (MVC): the map, the 3D view, the swatches and the forms.
const symbolStyle = new SymbolStyle();
layersPanel($("layertree"), layers, {
  symbols: symbolStyle,
  onObservations: () => openObservations(),
  onRasterStyle: (id) => styleRaster(id),
  onBurnRaster: (id) => (project && editor.summary ? editor.openBurnRaster(id) : status("Open a model first: channels are burned from its conduits.")),
  onRemoveRaster: (id) => removeRaster(id),
  onRemoveFeatures: (id) => removeFeatures(id),
  onDrawFeatures: (id) => drawMore(id),
  drawnFeatures: (id) => !!drawnOf(featureLayers.find((x) => x.id === id)),
  onStyle: (leaf) =>
    styledLeaves.includes(leaf)
      ? dialog(
          layers.label(leaf) + " style",
          symbolStyleForm(symbolStyle, leaf, {
            label: layers.label(leaf),
            elevations: view.meshElevations(),
            onClose: () => $("dialog").close(),
            more: resultStyleParts(resultStyle, leaf, {
              label: layers.label(leaf),
              pollutants: themePollutants,
              note: themeNote(),
              // V4c: the kind's model attributes, and every object's value of one, from the editing session.
              fields: () => editor.call("attributeFields", leaf),
              sample: (name) => editor.call("attributeValues", leaf, name, view.network?.ids?.[leaf] || []),
            }), // V4b
          }),
        )
      : leaf === "streaks"
        ? dialog("Flow streaks style", streakStyleForm(streakStyle, { onClose: () => $("dialog").close() }))
        : dialog("Water depth style", depthStyleForm(depthStyle, { dry: view.modelDry(), onClose: () => $("dialog").close() })),
  onAddBasemap: () =>
    dialog(
      "Add basemap",
      basemapPicker({
        current: layers.basemapRow("basemap").source,
        center: view.previewCenter(),
        token: config.mapboxPublicToken,
        onPick: (source, custom) => {
          $("dialog").close();
          layers.addBasemap(source, custom);
        },
      }),
    ),
});
const view = new ModelView(config.mapboxPublicToken, layers);
view.useSymbolStyle(symbolStyle);
// The selection (MVC): the map and the inspector both change it and both follow it.
const selection = new SelectionModel();
view.useSelection(selection);
// Water depth styling (MVC): classes, colors, range and contours; the map and legend follow it.
const depthStyle = new DepthStyle();
view.useDepthStyle(depthStyle);
// Flow streak styling (MVC): density, color or color by speed, width, trail, speed.
const streakStyle = new StreakStyle();
view.useStreakStyle(streakStyle);
// Time series plots (MVC): the plot model; its panel view is made once the editor exists.
const plots = new PlotModel();
// Profiles (MVC): the open pipe and terrain profiles, tabs of the bottom panel beside the plots.
const profiles = new ProfileSet();
// Run status (MVC, O1): a row per job of this session, the desktop's Simulation Status; the Run tab shows it.
const runs = new RunStatus();
let jobTrack = null; // the running job's rows (jobRows), or null
const panelLayout = new PanelLayout();
let plotRead = null; // the worker reading series now
// ---- Results on the map (V4b): network kinds colored (and sized) by a result at the time bar's time.
const resultStyle = new ResultStyle();
const themeData = new Map(); // "kind:variable" → {seconds, ids, values (periods × objects), flowUnits} or {error}
const themeRange = new Map(); // "leaf|kind:variable" → the whole run's [lo, hi] over that kind's objects
const liveData = new Map(); // O2: "kind:variable" → as themeData, the periods a running model's binary output holds so far
let themeRead = null, // the worker reading result slices now
  themePollutants = []; // the run's pollutants, offered as variables
const themeLegends = new Map(); // leaf → the legend last shown (the layer tree redraws only on a change)
function setThemeLegend(leaf, legend) {
  const text = JSON.stringify(legend);
  if (themeLegends.get(leaf) === text) return;
  themeLegends.set(leaf, text);
  layers.setLegend(leaf, legend);
}
let plotFlowUnits = "CFS"; // the current deck's FLOW_UNITS (SWMM's default when it has none)
view.onMapError = (message) => layers.setNote("basemap", message);
/** Whether a run's mesh has the deck's vertices in the deck's order (so the deck's elevations fit it). */
function sameVertices(run, deck) {
  const n = run.x?.length;
  if (!n || deck?.x?.length !== n || deck.z?.length !== n) return false;
  const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
  return [0, n >> 1, n - 1].every((i) => near(run.x[i], deck.x[i]) && near(run.y[i], deck.y[i]));
}
/** Show a geometry on the map and list what it holds in the layer tree. */
function showGeometry(geo, place) {
  // A run's geometry carries no groundwater sources: the deck's stay on the map, and in the count (E3d-8).
  layers.setContent(contentOf({ ...(geo.gwSources ? geo : { ...geo, gwSources: view.gwSources }), stations: view.stations }));
  view.geometry(geo, place);
  attributesChanged(); // V4c
  // Keep what the new geometry still has (the same model after Apply); drop the rest.
  selection.set(selection.items.filter((item) => view.shapeOf(item)), "app");
}
// Result playback: the time bar and the map both follow the timeline model.
const timeline = new Timeline();
timelineBar(timeline);
timeline.addEventListener("change", ({ detail }) => {
  if (detail.kind === "frame") {
    view.setFrame(timeline.current);
    applyThemes(); // V4b: results on the map follow the time bar
  }
});
// The map shows while any basemap row is on; a failure switches them back off and says why.
let basemapJob = Promise.resolve();
/** Every basemap row off (the 3D buildings row keeps its setting). */
const basemapsOff = () => layers.basemaps.forEach((b) => layers.setVisible(b.id, false));
layers.addEventListener("change", ({ detail }) => {
  const rows = layers.basemaps.map((b) => b.id);
  if (detail.kind !== "basemaps" && !(detail.kind === "visible" && layers.leaves(detail.id ?? "").some((leaf) => rows.includes(leaf)))) return;
  basemapJob = view.basemap(layers.anyBasemap()).catch((e) => {
    basemapsOff();
    layers.setNote("basemap", e.message);
  });
});
const editor = new Editor({
  openDialog: (title, content) => dialog(title, content),
  onPick: (item) => selection.set([item], "inspector"),
  closeDialog: () => $("dialog").close(),
  onNetwork: (bytes, select) => showNetwork(deckNetwork(decoder.decode(bytes)), select),
  measure: { length: (points) => tracedLength(points) },
  selected: () => selection.items,
  select: (items) => selection.set(items, "inspector"),
  // The editing session went with map edits not applied: the map shows the project's network (and mesh) again.
  onDiscard: (meshed) => project && (meshed ? showSessionMesh(project.inputs) : showNetwork(deckNetwork(decoder.decode(project.inputs[project.entry])), null)),
  // M2b-3: Generate mesh adopted a mesh, or its undo put the old one back: the session's files on the map.
  onMesh: (files) => project && showSessionMesh({ ...project.inputs, ...files }),
  mapUnits: () => preview?.mapUnits, // M2b-3: the mesh's unit when the model has no CRS or anchor
  onModel: () => attributesChanged(), // V4c: kinds colored by an attribute follow the model's edits
  // H5a: the current run's output ending in `suffix` (the heat process overview), or null.
  // R1: the raster layers the session samples, and where the model sits.
  rasters: () => rasterLayers.map((L) => ({ id: L.id, name: L.raster.name, bands: L.raster.bands.length, epsg: L.raster.epsg, bytes: project.inputs[L.path] })),
  addRaster: (path, bytes, files) => addBurnedRaster(path, bytes, files), // channel burn-in: a burned copy of a raster layer
  place: () => ({ crs: preview.crs || null, anchor: project?.anchor || null }),
  // R2v: the feature layers as drawn (placed in the model's coordinates), with their fields.
  vectors: () => (view.featureLayers || []).map((v) => ({ id: v.id, name: v.name, features: v.features, fields: featureLayers.find((x) => x.id === v.id)?.layer.fields ?? [] })),
  download: (blob, name) => download(blob, name), // R2b: a lookup table's CSV
  runFile: (suffix) => {
    const path = run && Object.keys(run.files).find((p) => p.endsWith(suffix));
    return path ? run.files[path] : null;
  },
  onApply(files, count) {
    install({ ...project, inputs: { ...project.inputs, ...files } });
    persist();
    const others = Object.keys(files).filter((path) => path !== project.entry);
    status(
      count + " edit" + (count > 1 ? "s" : "") + " applied · " + [project.entry, ...others].join(" and ") + " rewritten by the engine.",
    );
  },
});
selection.addEventListener("change", ({ detail }) => {
  if (detail.source !== "inspector" && selection.primary) editor.reveal(selection.primary);
});
// Box and lasso take 2D cells while Edit object shows surface cells (E3d-5), network objects otherwise.
view.cellsTarget = () => $("objkind").value === "cell";
// ... and mesh edges (a click the nearest, Ctrl or ⌘ the boundary path) while it shows mesh edges (E3d-6).
view.edgesTarget = () => $("objkind").value === "edge";
// ... and mesh vertices (a click the nearest; box and lasso the vertices inside) while it shows them (E3d-8).
view.verticesTarget = () => $("objkind").value === "vertex";
// Map editing: the Add palette arms the map's add tool; what it places, inserts or traces and what
// Delete removes go through the editing session (editor.mjs), which hands the network back.
addPalette({ root: $("addpalette"), button: $("tool-add"), symbols: symbolStyle, onPick: (spec) => view.setTool("add", spec) });
view.onAdd = (spec) =>
  (spec.op === "feature" || spec.op === "feature-undo" ? drawFeature(spec) : spec.op === "inlet" ? editor.addInlet(spec) : editor
    .mapEdit(
      spec.op === "link"
        ? { ...spec, length: tracedLength(spec.line) }
        : spec.op === "subcatchment"
          ? { ...spec, area: tracedArea(spec.ring) }
          : spec.op === "node"
            ? { ...spec, invert: groundInvert(spec.bed) }
            : spec,
    ))
    .catch((e) => view.hint(e.message));
view.onEdit = (spec) => editor.mapEdit(spec).catch((e) => view.hint(e.message));
view.onLabel = (at) => editor.editLabel(at).catch((e) => view.hint(e.message));
view.onDelete = (items) => editor.deleteObjects(items);
/**
 * A node's invert from the ground under it (the 2D mesh's bed), as the desktop's terrain assistance
 * sets it with its default offset 0. The mesh is in the model's length units unless it says
 * `;; UNITS: SI (m)` on a US model.
 */
function groundInvert(bed) {
  if (!Number.isFinite(bed)) return undefined;
  return preview?.meshSI && editor.summary?.unitSystem !== "SI" ? bed / 0.3048 : bed;
}
/**
 * A drawn subcatchment's area in acres or hectares: on the globe when the model is placed (a local
 * flat projection around the outline), else from [MAP] UNITS; without map units the coordinates are
 * taken to be in the model's own units.
 */
function tracedArea(ring) {
  const us = editor.summary?.unitSystem !== "SI";
  const shoelace = (pts) => Math.abs(pts.reduce((a, p, i) => a + p[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * p[1], 0)) / 2;
  const onGlobe = (lonLat) => {
    const lat0 = (lonLat.reduce((a, p) => a + p[1], 0) / lonLat.length) * (Math.PI / 180),
      r = 6378137 * (Math.PI / 180);
    return shoelace(lonLat.map(([lon, lat]) => [lon * r * Math.cos(lat0), lat * r]));
  };
  let m2;
  const place = view.placement,
    units = preview?.mapUnits;
  if (place) m2 = onGlobe(ring.map((p) => place.toLonLat(p[0], p[1])));
  else if (units === "FEET") m2 = shoelace(ring) * 0.09290304;
  else if (units === "METERS") m2 = shoelace(ring);
  else if (units === "DEGREES") m2 = onGlobe(ring);
  else return us ? shoelace(ring) / 43560 : shoelace(ring) / 10000; // model units squared
  return us ? m2 / 0.09290304 / 43560 : m2 / 10000;
}
/** The editing session's network on the map: the view keeps its extent and mesh; `select` is the new object. */
function showNetwork({ network, links, mapUnits }, select) {
  preview = { ...preview, network, links, mapUnits };
  view.setNetwork(network);
  attributesChanged(); // V4c
  layers.setContent(contentOf({ ...view.geo, stations: view.stations }));
  selection.set(select ? [select] : selection.items.filter((item) => view.shapeOf(item)), "app");
}
/**
 * The editing session's mesh on the map (M2b-3: after Generate mesh, its undo or a discarded adoption), from `inputs`
 * (the project's files with the session's written deck and mesh file). The open run's results belonged to the old
 * cells, so they leave the map.
 */
function showSessionMesh(inputs) {
  preview = sketch(decoder.decode(inputs[project.entry]), inputs, project.entry.slice(0, project.entry.lastIndexOf("/") + 1));
  run = null;
  showGeometry(preview, undefined);
  finishUI();
  $("inspcells").textContent = preview.cells.length || "—";
}
/**
 * A traced link's length in the model's units (feet or meters): on the globe when the model is placed
 * (great-circle meters from longitude and latitude), else from [MAP] UNITS (FEET, METERS, DEGREES);
 * without map units the coordinates are taken to be in the model's own units.
 */
function tracedLength(line) {
  const us = editor.summary?.unitSystem !== "SI",
    sum = (f) => line.slice(1).reduce((total, p, i) => total + f(line[i], p), 0);
  const greatCircle = ([lon1, lat1], [lon2, lat2]) => {
    const r = Math.PI / 180,
      a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
    return 6378137 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };
  let meters;
  const place = view.placement;
  if (place) meters = sum((a, b) => greatCircle(place.toLonLat(a[0], a[1]), place.toLonLat(b[0], b[1])));
  else {
    const plain = sum((a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])),
      units = preview?.mapUnits;
    if (units === "FEET") meters = plain * 0.3048;
    else if (units === "METERS") meters = plain;
    else if (units === "DEGREES") meters = sum(greatCircle);
    else return plain;
  }
  return us ? meters / 0.3048 : meters;
}
const tokenNote = config.mapboxPublicToken ? "" : "Basemap token unconfigured · local view";
if (!config.mapboxPublicToken) {
  layers.setEnabled("basemap", false);
  layers.setEnabled("buildings", false);
  layers.setNote("basemap", tokenNote);
}
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js", { updateViaCache: "none" })
    .then(update)
    .catch(() => {});
/**
 * A newer version of the workbench, downloaded and waiting: it takes over and the page loads again to
 * run it — at once while nothing is open yet (a reload), otherwise when "Update ready" is clicked.
 */
function update(reg) {
  if (!navigator.serviceWorker.controller) return; // the first install: this page is already current
  const takeOver = () => {
    if (!reg.waiting) return;
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
    reg.waiting.postMessage("skip-waiting");
  };
  const ready = () => {
    if (!project) return takeOver();
    $("update").hidden = false;
    $("update").onclick = takeOver;
  };
  const watch = (sw) => sw?.addEventListener("statechange", () => sw.state === "installed" && ready());
  if (reg.waiting) return ready();
  watch(reg.installing);
  reg.addEventListener("updatefound", () => watch(reg.installing));
}
/** "h:mm" or "h:mm:ss" elapsed from the start of the run → seconds; "" → 0; NaN if malformed. */
function parseElapsed(text) {
  const t = text.trim();
  if (!t) return 0;
  const m = t.match(/^(\d{1,4}):([0-5]\d)(?::([0-5]\d))?$/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : NaN;
}
// ---- Live forcings: the set a run starts with; a change during a run is sent to it.
let forcings = [];
const forceHint = $("forcelist").textContent;
const FLOW_LABEL = { CFS: "ft³/s", GPM: "gal/min", MGD: "Mgal/d", CMS: "m³/s", LPS: "L/s", MLD: "ML/d" };
/** Forcing values are in the model's units: rain intensity per its unit system, inflow per FLOW_UNITS. */
function forcingUnit(kind) {
  const units = preview.flowUnits || "CFS";
  if (kind === "rain") return ["CFS", "GPM", "MGD"].includes(units) ? "in/h" : "mm/h";
  return FLOW_LABEL[units] || units;
}
const describe = (f) =>
  (f.kind === "rain" ? "rain at " : "inflow at ") +
  f.target +
  (f.value === null ? " cleared" : " " + f.value + " " + forcingUnit(f.kind));
function renderForcing() {
  const kind = $("forcekind").value;
  const ids = (kind === "rain" ? preview.gages : preview.nodes) || [];
  const keep = $("forcetarget").value;
  $("forcetarget").replaceChildren(...ids.map((id) => new Option(id, id)));
  if (ids.includes(keep)) $("forcetarget").value = keep;
  $("forcetargetlabel").textContent = kind === "rain" ? "Gage" : "Node";
  $("forceunit").textContent = "(" + forcingUnit(kind) + ")";
  for (const id of ["forcetarget", "forcevalue", "forceapply", "forceclear"]) $(id).disabled = !ids.length;
  $("forcelist").textContent = forcings.length
    ? "Set: " + forcings.map(describe).join(" · ") + ". A run starts with these; a change during a run takes effect at its next report sample."
    : ids.length
      ? forceHint
      : "This model has no " + (kind === "rain" ? "rain gages" : "nodes") + ".";
}
$("forcekind").onchange = renderForcing;
$("forceapply").onclick = () => {
  const kind = $("forcekind").value,
    target = $("forcetarget").value,
    value = Number($("forcevalue").value);
  if (!target || $("forcevalue").value === "" || !(value >= 0)) {
    status("Enter a value of zero or more, in " + forcingUnit(kind) + ".");
    return;
  }
  forcings = forcings.filter((f) => !(f.kind === kind && f.target === target)).concat({ kind, target, value });
  job?.postMessage({ type: "force", forcing: { kind, target, value } });
  renderForcing();
  status(job ? "Forcing sent; the run takes it at its next report sample." : "Forcing set; the next run starts with it.");
};
$("forceclear").onclick = () => {
  const kind = $("forcekind").value,
    target = $("forcetarget").value;
  forcings = forcings.filter((f) => !(f.kind === kind && f.target === target));
  job?.postMessage({ type: "force", forcing: { kind, target, clear: true } });
  renderForcing();
  status(job ? "Clearing sent; the run restores the computed value at its next report sample." : "Forcing cleared.");
};
function feedback(error) {
  status(error.message || String(error));
}
function persist() {
  save(project, run)
    .then(refreshRecent)
    .catch(() =>
      status(
        "Device storage unavailable or full. Export the project to retain this revision.",
      ),
    );
}
function dialog(title, node) {
  $("dialogtitle").textContent = title;
  $("content").replaceChildren(node);
  if (!$("dialog").open) $("dialog").showModal();
}
$("close").onclick = () => $("dialog").close();
/** A run's geometry with the deck's network and, when the vertices match, the mesh's bed elevations. */
function withBed(geometry) {
  return { ...geometry, network: preview.network, z: geometry.z || (preview.z?.length === geometry.x.length ? preview.z : undefined) };
}
function finishUI() {
  $("series").disabled =
    !run || !Object.keys(run.files).some((p) => p.endsWith("/model.out"));
  $("results").disabled = $("series").disabled; // V5
  plots.invalidate(); // a new run or model: the plotted series are read again
  readPlots();
  themeData.clear(); // and the map's result styling (V4b)
  themeRange.clear();
  readThemes();
  $("profile").disabled = !(preview.nodes?.length || preview.cells?.length);
  // Open profiles follow the new run: heads read again, terrain sampled again.
  for (const pr of profiles.profiles) profiles.setData(pr.id, null);
  readProfiles();
  $("report").disabled = !run?.files[run.report];
  const frames = run?.frames || [];
  $("insprunbackend").textContent = run?.backend || "—";
  $("inspengine").textContent = run?.engine || "—";
  $("inspframes").textContent = frames.length || "—";
  $("inspoutputs").textContent = run ? Object.keys(run.files).length : "—";
  const warned = run?.warnings?.count ?? 0;
  $("inspwarnings").textContent = run ? (warned ? warned.toLocaleString() : "None") : "—";
  $("inspwarnings").disabled = !warned;
  const forced = run?.forced?.length ?? 0;
  $("inspforced").textContent = run ? (forced ? forced.toLocaleString() : "None") : "—";
  $("inspforced").disabled = !forced;
  // A run that stopped early with its state saved can be continued.
  $("resume").hidden = !(run?.saved && run.files[run.saved.path]) || !!job;
  const b = run?.balance;
  const fmt = (n) =>
    Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  $("cells").textContent = run?.cells ?? preview.cells?.length ?? "—";
  $("volume").textContent = b ? fmt(b.rainfallIn) + " m³" : "—";
  $("exchange").textContent = b
    ? fmt(b.coupling1dTo2dIn) + " / " + fmt(b.coupling2dTo1dOut) + " m³"
    : "—";
  $("backend").textContent = run?.backend || "Local solver";
  timeline.load(frames, run?.seconds || 0); // the time bar shows only when there are frames to play
}
function install(p, r = null) {
  if (!p?.inputs?.[p.entry]) throw new Error("Missing model input");
  if (!p.id) p = { ...p, id: newProjectId() }; // a newly opened project: its own entry among the recent ones
  if (p.name !== project?.name || p.entry !== project?.entry) {
    plots.clear();
    profiles.clear();
    depthStyle.set({ hideBelow: depthStyleDefaults.hideBelow }); // a depth threshold belongs to one model
    $("until").value = ""; // so does a run's Stop at time
  }
  const deck = decoder.decode(p.inputs[p.entry]);
  plotFlowUnits = /^\s*FLOW_UNITS\s+(\S+)/im.exec(deck)?.[1]?.toUpperCase() || "CFS";
  // [2D_OPTIONS] DRY_DEPTH (m): cells no deeper are dry and not drawn; the engine's default otherwise.
  const dry = Number(/^\s*DRY_DEPTH\s+(\S+)/im.exec(deck)?.[1]);
  view.dryDepth = Number.isFinite(dry) && dry >= 0 ? dry : undefined;
  project = p;
  run = r;
  timeline.pause(); // finishUI loads this model's frames, if it has any
  $("modelname").textContent = p.entry;
  $("viewtitle").textContent = p.name;
  $("split").checked = !!p.split;
  preview = sketch(decoder.decode(p.inputs[p.entry]), p.inputs, p.entry.slice(0, p.entry.lastIndexOf("/") + 1));
  $("inspentry").textContent = p.entry;
  $("inspinputs").textContent = Object.keys(p.inputs).length;
  $("inspcells").textContent = preview.cells.length || "—";
  $("insplinks").textContent = preview.links.length || "—";
  $("inspsplit").textContent = p.split
    ? "Separate 1D and 2D instances"
    : "Single engine instance";
  $("viewstatus").textContent = p.name;
  $("wrecent").textContent =
    p.entry +
    " · " +
    (preview.cells.length ? preview.cells.length + " surface cells" : "1D network") +
    (r ? " · results saved" : " · not run") +
    ". The latest successful workspace is kept in this browser.";
  // A model's own CRS places it (resolved below, it needs the bundled table); without one a
  // hand-placed anchor does; otherwise it is shown in local coordinates.
  placed = preview.crs ? null : p.anchor ? anchorPlacement(p.anchor) : null;
  showPlacement(placed, preview.crs ? "Reading the coordinate system…" : "");
  if (!placed && !preview.crs) basemapsOff();
  // A saved run's mesh with the deck's network (the run kept only plain links).
  showGeometry(r?.geometry ? withBed(r.geometry) : preview, placed);
  if (preview.crs) placeModel(preview.crs);
  // Forcings stay set across runs while their gage or node exists.
  forcings = forcings.filter((f) => (f.kind === "rain" ? preview.gages : preview.nodes).includes(f.target));
  renderForcing();
  finishUI();
  status(r ? "Reopened local results." : "Ready to run.");
  // Another model's editing engine goes; this one's opens now, or once the readers finishUI started are done.
  if (engineBusy()) editor.suspend("Editing resumes when the results have been read.");
  else editor.load(p);
  showStations();
  loadRasters();
  loadFeatures();
}
/** The layers of a feature file: a GeoJSON file's one, or a GeoPackage's feature tables (named "file · table"). */
/**
 * The layers of a feature file in `inputs` (path under features/): a GeoJSON file, a GeoPackage's tables, or a
 * shapefile (its .shp with the .dbf, .prj, .shx and .cpg of the same name beside it).
 */
async function readFeatureFile(path, inputs) {
  const name = path.slice("features/".length),
    bytes = inputs[path];
  if (/\.gpkg$/i.test(name)) return (await readGeoPackage(name, bytes)).map((L) => ({ ...L, name: name + " · " + L.name }));
  if (/\.shp$/i.test(name)) {
    const stem = path.slice(0, -4);
    return [readShapefile(name, Object.fromEntries(shapefileParts.map((e) => [e, inputs[stem + "." + e]]).filter(([, b]) => b)))];
  }
  return [parseGeoJson(name, decoder.decode(bytes))];
}
/** A shapefile's files, as kept under features/ (lowercase extensions). */
const shapefileParts = ["shp", "shx", "dbf", "prj", "cpg"];
/** How the status names a layer's coordinate system. */
const crsText = (L) => (L.assumed ? "no .prj: in the model's coordinates" : L.epsg ? "EPSG:" + L.epsg : "the .prj's " + (/^\s*\w+\[\s*"([^"]+)"/.exec(L.crs || "")?.[1] || "coordinate system"));
/** F0/F1: the project's feature layers (GeoJSON and GeoPackage files under features/), read again; drawn once the model is placed. */
async function loadFeatures() {
  const mine = ++featureSeq;
  layers.clearFeatureLayers();
  featureLayers = [];
  view.setFeatureLayers([]);
  if (!project) return;
  for (const path of Object.keys(project.inputs)
    .filter((p) => /^features\/[^/]+\.((geo)?json|gpkg|shp)$/i.test(p))
    .sort()) {
    let list;
    try {
      list = await readFeatureFile(path, project.inputs);
    } catch (e) {
      status(e.message);
      continue;
    }
    if (mine !== featureSeq) return;
    for (const layer of list) featureLayers.unshift({ id: layers.addFeatureLayer(layer.name), path, layer });
  }
  layers.emit("features"); // the rows again, now that every entry exists (drawn layers' pencils)
  if (mine === featureSeq) await linkFeatures();
}
/**
 * The feature layers on the map, placed through the model's placement (a local model shows none, and says so).
 * Returns a note per layer with features the model's coordinate system cannot hold (left out, not drawn):
 * [{name, text}].
 */
async function linkFeatures() {
  const mine = featureSeq,
    list = [],
    notes = [];
  for (const L of featureLayers)
    try {
      const features = await placeLayer(L.layer, placed);
      if (features.unplaced) notes.push({ name: L.layer.name, text: features.unplaced + " of " + L.layer.features.length + " features of " + L.layer.name + " lie outside the model's coordinate system and are not drawn" });
      list.push({ id: L.id, name: L.layer.name, slot: layers.featureRow(L.id)?.slot ?? 0, features });
    } catch (e) {
      if (mine === featureSeq) status(L.layer.name + " is not drawn: " + (e.message || e));
    }
  if (mine === featureSeq) view.setFeatureLayers(list);
  return notes;
}
$("addfeatures").onclick = () => $("featureinput").click();
$("addfeatures").addEventListener("click", () => closeMenus());
/**
 * Add feature layer (F0/F1; B3 shapefiles): the files picked, one layer per GeoJSON file, per GeoPackage table and
 * per shapefile (its .shp with the .dbf, .prj, .shx and .cpg of the same name, picked together or in a .zip). Each
 * is kept in the project under features/ (a shapefile as its files); those that cannot be read are named.
 */
$("featureinput").onchange = async () => {
  const files = Array.from($("featureinput").files);
  $("featureinput").value = "";
  if (!files.length) return;
  if (!project) return status("Open a model first: a feature layer is kept in its project.");
  const named = [],
    refused = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!/\.zip$/i.test(file.name)) named.push([file.name, bytes]);
    else
      try {
        const entries = await zipEntries(bytes, await zipLibrary());
        if (entries.length) named.push(...entries);
        else refused.push(file.name + " holds no shapefile, GeoJSON or GeoPackage file");
      } catch (e) {
        refused.push(file.name + ": " + (e.message || e));
      }
  }
  const { sets, others } = shapefileSets(named);
  const inputs = { ...project.inputs },
    added = [];
  const safe = (s) => s.replace(/[^\w.-]+/g, "_");
  const free = (stem, ext) => {
    let name = stem,
      k = 1;
    while (inputs["features/" + name + ext]) name = stem + "_" + ++k;
    return name;
  };
  for (const [file, bytes] of others) {
    if (!/\.((geo)?json|gpkg)$/i.test(file)) {
      refused.push(file + " is not a feature file (GeoJSON, GeoPackage or a shapefile's .shp)");
      continue;
    }
    const base = safe(file),
      dot = base.lastIndexOf("."),
      path = "features/" + free(base.slice(0, dot), base.slice(dot)) + base.slice(dot);
    inputs[path] = bytes;
    try {
      added.push({ path, list: await readFeatureFile(path, inputs) });
    } catch (e) {
      delete inputs[path];
      refused.push(e.message);
    }
  }
  for (const [stem, set] of Object.entries(sets)) {
    if (!set.shp) {
      refused.push(stem + ": no .shp with " + Object.keys(set).map((e) => "." + e).join(", ") + " (pick the .shp with them)");
      continue;
    }
    const base = "features/" + free(safe(stem), ".shp"),
      kept = shapefileParts.filter((e) => set[e]);
    for (const e of kept) inputs[base + "." + e] = set[e];
    try {
      added.push({ path: base + ".shp", list: await readFeatureFile(base + ".shp", inputs) });
    } catch (e) {
      for (const x of kept) delete inputs[base + "." + x];
      refused.push(e.message);
    }
  }
  const not = refused.length ? " Not added: " + refused.join("; ") + "." : "";
  if (!added.length) return status((not || "No feature layers in the files picked.").trim());
  project = { ...project, inputs };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  const list = added.flatMap((a) => a.list.map((layer) => ({ path: a.path, layer })));
  for (const { path, layer } of list) featureLayers.unshift({ id: layers.addFeatureLayer(layer.name), path, layer });
  const outside = (await linkFeatures()).filter((n) => list.some((x) => x.layer.name === n.name)).map((n) => n.text);
  const n = list.reduce((s, x) => s + x.layer.features.length, 0),
    one = list.length === 1 ? list[0].layer : null;
  status("Feature layer" + (one ? " " + one.name : "s " + list.map((x) => x.layer.name).join(", ")) + " added: " + n + " feature" + (n === 1 ? "" : "s") + (one ? ", " + one.fields.length + " field" + (one.fields.length === 1 ? "" : "s") + ", " + crsText(one) : "") + "." + not + (outside.length ? " " + outside.join("; ") + "." : ""));
};
// ---- B4: feature layers drawn on the map (beyond the desktop, which has no digitizing) --------------------------
/** The layer being drawn: {path, name, geometry, epsg (the model's EPSG code, or null: WGS 84)}. */
let drawing = null;
/** The geometry a feature layer entry was drawn with (its GeoJSON says), or null. */
function drawnOf(L) {
  if (!L || !/\.geojson$/i.test(L.path) || !project?.inputs[L.path]) return null;
  try {
    return drawnGeometryOf(JSON.parse(decoder.decode(project.inputs[L.path])));
  } catch {
    return null;
  }
}
/** Arm the map to draw into a layer (a new one or a drawn one); a drawn layer needs the model's place. */
function startDrawing(path, geometry) {
  if (job) return status("Stop the run first: it holds the model.");
  if (!placed) return status("A drawn layer needs the model's coordinate system or map reference: set one first (Set map reference, or [OPTIONS] CRS).");
  const name = path.slice("features/".length),
    code = placed.kind === "crs" ? parseCrs(preview.crs) : null;
  drawing = { path, name, geometry, epsg: code && "epsg" in code ? code.epsg : null };
  view.setTool("add", { kind: "feature", geometry, name, label: "Drawing " + name, noun: geometry });
  status("Drawing " + name + " (" + geometry + "s). Esc ends.");
}
/** File → Draw a feature layer…: a name and what it holds, then draw. */
function newDrawnLayer() {
  closeMenus();
  if (!project) return status("Open a model first: a drawn layer is kept in its project.");
  const form = document.createElement("form");
  form.className = "draw-form";
  form.innerHTML =
    '<label>Name<input name="name" required value="domain" /></label>' +
    '<fieldset><legend>Holds</legend>' +
    '<label class="check"><input type="radio" name="geometry" value="polygon" checked /> Polygons <small>a 2D domain for Generate mesh, quad regions</small></label>' +
    '<label class="check"><input type="radio" name="geometry" value="line" /> Lines <small>break lines, corridors, constraining lines</small></label>' +
    '<label class="check"><input type="radio" name="geometry" value="point" /> Points <small>constraining points</small></label>' +
    "</fieldset>" +
    '<div class="actions"><button type="submit" class="tb primary">Start drawing</button></div>';
  form.onsubmit = (e) => {
    e.preventDefault();
    let file = drawnFileName(form.elements.name.value);
    for (let k = 2; project.inputs["features/" + file]; k++) file = drawnFileName(form.elements.name.value).replace(/\.geojson$/, "_" + k + ".geojson");
    $("dialog").close();
    startDrawing("features/" + file, form.elements.geometry.value);
  };
  dialog("Draw a feature layer", form);
}
$("drawfeatures").onclick = () => newDrawnLayer();
/** A drawn layer's row: draw more into it. */
function drawMore(id) {
  const L = featureLayers.find((x) => x.id === id),
    geometry = drawnOf(L);
  if (geometry) startDrawing(L.path, geometry);
}
/** A shape finished on the map (or ⌘Z): the layer's GeoJSON with it (without its last), kept, read and drawn again. */
async function drawFeature(spec) {
  const d = drawing;
  if (!d || !project) return;
  const bytes = project.inputs[d.path],
    doc = bytes ? JSON.parse(decoder.decode(bytes)) : null;
  let text;
  if (spec.op === "feature-undo") {
    if (!doc) return view.hint("Nothing drawn in " + d.name + " yet.");
    text = removeLastDrawn(doc);
  } else {
    // In WGS 84 when the model has no EPSG code (its own CRS as WKT, or a map reference).
    const toFile = ([x, y]) => (d.epsg ? [x, y] : placed.toLonLat(x, y));
    text = addDrawnFeature(doc, spec.geometry, spec.geometry === "point" ? toFile(spec.coordinates) : spec.coordinates.map(toFile), d.epsg);
  }
  const inputs = { ...project.inputs };
  if (text) inputs[d.path] = new TextEncoder().encode(text);
  else delete inputs[d.path];
  project = { ...project, inputs };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  const L = featureLayers.find((x) => x.path === d.path);
  if (!text) {
    if (L) {
      featureLayers = featureLayers.filter((x) => x !== L);
      layers.removeFeatureLayer(L.id);
    }
  } else {
    const layer = parseGeoJson(d.name, text);
    if (L) L.layer = layer;
    else {
      featureLayers.unshift({ id: layers.addFeatureLayer(d.name), path: d.path, layer });
      layers.emit("features"); // the rows again, now that the entry exists: a drawn layer's row gets its pencil
    }
  }
  await linkFeatures();
  const n = text ? JSON.parse(text).features.length : 0;
  status(d.name + ": " + n + " " + d.geometry + (n === 1 ? "" : "s") + " drawn" + (spec.op === "feature-undo" ? " (the last one removed)" : "") + ".");
}
/** Remove a feature file from the project: a GeoPackage goes with every table it lists (the project keeps files, not tables). */
function removeFeatures(id) {
  const L = featureLayers.find((x) => x.id === id);
  if (!L) return;
  const gone = featureLayers.filter((x) => x.path === L.path);
  featureLayers = featureLayers.filter((x) => x.path !== L.path);
  for (const x of gone) layers.removeFeatureLayer(x.id);
  // A shapefile goes with its .dbf, .prj, .shx and .cpg.
  const files = /\.shp$/i.test(L.path) ? shapefileParts.map((e) => L.path.slice(0, -3) + e) : [L.path];
  const inputs = { ...project.inputs };
  for (const f of files) delete inputs[f];
  project = { ...project, inputs };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  linkFeatures();
  status((gone.length === 1 ? "Feature layer " + L.layer.name : "Feature layers " + gone.map((x) => x.layer.name).join(", ") + " (one file)") + " removed from the project.");
}
/**
 * R0: the project's GeoTIFF raster layers (inputs under rasters/), opened again for this project and
 * listed in the layer tree's Raster Layers; drawn once the model is placed (linkRasters).
 */
async function loadRasters() {
  const mine = ++rasterSeq;
  layers.clearRasters();
  rasterLayers = [];
  view.setRasters([]);
  if (!project) return;
  const paths = Object.keys(project.inputs)
    .filter((p) => /^rasters\/[^/]+\.tiff?$/i.test(p))
    .sort();
  for (const path of paths) {
    let raster;
    try {
      raster = await openRaster(path.slice("rasters/".length), project.inputs[path]);
    } catch (e) {
      if (mine === rasterSeq) status(e.message);
      continue;
    }
    if (mine !== rasterSeq) return;
    rasterLayers.unshift({ id: layers.addRaster(raster.name), path, raster, style: defaultStyle(raster) });
  }
  await linkRasters();
}
/** The raster layers on the map: each tied to the model's placement (a local model shows none, and says so). */
async function linkRasters() {
  const mine = rasterSeq,
    list = [];
  for (const L of rasterLayers)
    try {
      list.push({ ...L, toRaster: await modelToRaster(L.raster, placed) });
    } catch (e) {
      if (mine === rasterSeq) status(L.raster.name + " is not drawn: " + (e.message || e));
    }
  if (mine === rasterSeq) view.setRasters(list);
}
$("addraster").onclick = () => $("rasterinput").click();
// ---- B5: Fetch terrain… — the study form's terrain sources as a DEM raster layer in the model's grid -------------
/** The terrain sources (the study form's), their default cell size (m) and what they cover. */
const terrainSources = [
  ["usgs", "USGS 3DEP (United States, 1/3 arc-second and finer)", 10],
  ["skadi", "AWS Terrain Tiles (global, 1 arc-second)", 30],
  ["opentopo", "OpenTopography (SRTMGL1, COP30 or NASADEM; your API key)", 30],
  ["tiles", "Local SRTM tiles (.SRTMGL1.hgt.zip files)", 30],
  ["plane", "Synthetic sloping plane", 10],
];
/** The areas terrain can be fetched for: the map view, each polygon layer (its features' box), the model's extent. */
async function terrainAreas() {
  const w = $("plot").clientWidth,
    h = $("plot").clientHeight;
  const corners = [view.unproject(0, 0), view.unproject(w, 0), view.unproject(0, h), view.unproject(w, h)].filter((p) => p?.every(Number.isFinite));
  const box = (pts) => (pts.length ? [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))] : null);
  const areas = [];
  const seen = box(corners);
  if (seen) areas.push({ label: "The map view", extent: seen });
  for (const L of featureLayers.filter((x) => x.layer.kind === "polygon")) {
    const placedFeatures = await placeLayer(L.layer, placed).catch(() => []);
    const pts = placedFeatures.flatMap((f) => f.parts.polygons.flatMap((poly) => poly[0]));
    if (pts.length) areas.push({ label: L.layer.name + " (its polygons' extent)", extent: box(pts) });
  }
  if (view.bounds?.every(Number.isFinite)) areas.push({ label: "The model's extent", extent: [...view.bounds] });
  return areas;
}
/** File → Fetch terrain…: a source, an area, a cell size and a name; the DEM is added as a raster layer. */
async function fetchTerrain() {
  closeMenus();
  if (!project) return status("Open a model first: a raster layer is kept in its project.");
  const code = placed?.kind === "crs" ? parseCrs(preview.crs) : null;
  if (!code || !("epsg" in code)) return status("Fetch terrain needs the model in an EPSG coordinate system ([OPTIONS] CRS), as Generate mesh needs its DEM in it.");
  const areas = await terrainAreas();
  // The cell size is in the model's units (its CRS's +units); the sources' default sizes are in meters.
  const definition = (await resolveCrs(preview.crs).catch(() => null))?.definition || "";
  const unit = /\+units=us-ft\b/.test(definition) ? "US ft" : /\+units=ft\b/.test(definition) ? "ft" : /\+units=m\b/.test(definition) ? "m" : "model units",
    perMeter = /ft$/.test(unit) ? 1 / 0.3048 : 1;
  const form = document.createElement("form");
  form.className = "terrain-form";
  const opt = (v, t) => '<option value="' + v + '">' + t + "</option>";
  form.innerHTML =
    '<label>Source<select name="source">' + terrainSources.map(([v, t]) => opt(v, t)).join("") + "</select></label>" +
    '<label data-for="opentopo">Dataset<select name="demtype">' + ["COP30", "SRTMGL1", "NASADEM"].map((d) => opt(d, d)).join("") + "</select></label>" +
    '<label data-for="opentopo">API key<input name="apikey" type="password" autocomplete="off" /></label>' +
    '<label data-for="tiles">Tiles<input name="tiles" type="file" multiple accept=".zip" /></label>' +
    '<label data-for="plane">Slope (rising north)<input name="slope" type="number" step="any" value="0.01" /></label>' +
    '<label>Area<select name="area">' + areas.map((a, k) => opt(k, a.label)).join("") + "</select></label>" +
    '<label>Cell size (' + unit + ')<input name="cell" type="number" min="0.5" step="any" value="' + Math.round(10 * perMeter) + '" required /></label>' +
    '<label>Name<input name="name" value="terrain" required /></label>' +
    '<p class="hint" role="status"></p>' +
    '<div class="actions"><button type="submit" class="tb primary">Fetch</button></div>';
  const f = form.elements,
    hint = form.querySelector(".hint");
  try {
    f.apikey.value = localStorage.getItem(topoKey) || "";
  } catch {}
  const update = () => {
    for (const l of form.querySelectorAll("[data-for]")) l.hidden = l.dataset.for !== f.source.value;
    const area = areas[+f.area.value];
    try {
      const { width, height } = rasterSize(area.extent, +f.cell.value);
      hint.textContent = width.toLocaleString("en-US") + " × " + height.toLocaleString("en-US") + " cells · " + ((width * height * 4) / 1048576).toFixed(1) + " MB, in EPSG:" + code.epsg + ".";
    } catch (e) {
      hint.textContent = e.message;
    }
  };
  f.source.onchange = () => {
    f.cell.value = Math.round(terrainSources.find(([v]) => v === f.source.value)[2] * perMeter);
    update();
  };
  f.area.onchange = f.cell.oninput = update;
  update();
  if (!areas.length) return status("Nothing to fetch terrain for: pan the map to the area first.");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const source = f.source.value,
      area = areas[+f.area.value],
      cell = +f.cell.value;
    const tiles = {};
    for (const file of f.tiles.files) tiles[file.name] = new Uint8Array(await file.arrayBuffer());
    const apiKey = f.apikey.value.trim();
    if (source === "opentopo" && apiKey)
      try {
        localStorage.setItem(topoKey, apiKey);
      } catch {}
    const base = f.name.value.trim().replace(/\.tiff?$/i, "").replace(/[^\w.-]+/g, "_") || "terrain";
    let name = base,
      k = 1;
    while (project.inputs["rasters/" + name + ".tif"]) name = base + "_" + ++k;
    $("dialog").close();
    const options = { source, demtype: f.demtype.value, slope: +f.slope.value, tiles, extent: area.extent, cell };
    const worker = new Worker("./worker.mjs", { type: "module" });
    busy(true);
    status("Fetching terrain…");
    try {
      const m = await new Promise((resolve, reject) => {
        worker.onerror = (ev) => reject(new Error(ev.message || "The terrain job failed to start."));
        worker.onmessage = ({ data }) => (data.type === "status" ? status(data.message) : data.type === "error" ? reject(new Error(data.message)) : data.type === "terrain-raster" && resolve(data));
        worker.postMessage({ type: "terrain-raster", crs: preview.crs, epsg: code.epsg, options: { ...options, tiles }, apiKey });
      });
      // What was asked for and what came back (never the API key).
      const provenance = { source: m.source, dataset: source === "opentopo" ? options.demtype : undefined, area: area.label, extent: area.extent, cell, epsg: code.epsg, cells: [m.width, m.height], missing: m.missing, fetched: new Date().toISOString() };
      const added = await addBurnedRaster("rasters/" + name + ".tif", m.tif, { ["rasters/" + name + "_source.json"]: new TextEncoder().encode(JSON.stringify(provenance, null, 2)) }, "terrain from " + m.source.split(" · ")[0] + (m.missing ? ", " + m.missing.toLocaleString("en-US") + " cells without data" : ""));
      if (!added) status("A raster named " + name + ".tif is already in the project.");
    } catch (err) {
      status("Terrain not fetched: " + (err.message || err));
    } finally {
      worker.terminate();
      busy(false);
    }
  };
  dialog("Fetch terrain", form);
}
$("fetchterrain").onclick = () => fetchTerrain().catch(feedback);
// ---- B6: Design storm… — the study form's hyetographs as a rain gage and its time series in the model ------------
const stormShapes = [
  ["triangular", "Triangular · central peak"],
  ["uniform", "Uniform intensity"],
  ["scs-i", "SCS Type I · 24 h"],
  ["scs-ia", "SCS Type IA · 24 h"],
  ["scs-ii", "SCS Type II · 24 h"],
  ["scs-iii", "SCS Type III · 24 h"],
  ["nrcs-mse3", "NRCS MSE3 · 24 h"],
  ["huff-1", "Huff quartile 1 · Midwest"],
  ["huff-2", "Huff quartile 2 · Midwest"],
  ["huff-3", "Huff quartile 3 · Midwest"],
  ["huff-4", "Huff quartile 4 · Midwest"],
];
/** Forcing → Design storm…: shape, depth, duration and step; read by a rain gage (a new one at the map's center). */
function designStorm() {
  $("forcepop").hidePopover?.();
  if (!project || !editor.summary) return status("Open a model first: a design storm is a rain gage and its time series in the model.");
  const si = ["CMS", "LPS", "MLD"].includes(plotFlowUnits),
    gages = preview.gages || [];
  const form = document.createElement("form");
  form.className = "storm-form";
  const opt = (v, t) => '<option value="' + v + '">' + t + "</option>";
  form.innerHTML =
    '<label>Storm shape<select name="shape">' + stormShapes.map(([v, t]) => opt(v, t)).join("") + "</select></label>" +
    '<label>Total rainfall (' + (si ? "mm" : "in") + ')<input name="depth" type="number" min="0.01" step="any" value="' + (si ? 25 : 1) + '" required /></label>' +
    '<label>Duration (minutes)<input name="minutes" type="number" min="5" step="5" value="60" required /></label>' +
    '<label>Time step (minutes)<input name="interval" type="number" min="1" step="1" value="5" required /></label>' +
    '<label>Read by<select name="gage">' + opt("", "A new rain gage at the map's center") + gages.map((g) => opt(g, g)).join("") + "</select></label>" +
    '<label>Time series name<input name="name" value="STORM" required /></label>' +
    '<p class="hint">Look the depth up at the <a href="https://hdsc.nws.noaa.gov/pfds/" target="_blank" rel="noopener">NOAA Atlas 14 PFDS</a> for the site. 24-hour shapes need 1,440 minutes. The run ends an hour after the storm when it would end sooner.</p>' +
    '<div class="actions"><button type="submit" class="tb primary">Add the storm</button></div>';
  const f = form.elements;
  f.shape.onchange = () => {
    if (/^(scs|nrcs)/.test(f.shape.value)) f.minutes.value = 1440;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const w = $("plot").clientWidth,
      h = $("plot").clientHeight,
      [x, y] = view.unproject(w / 2, h / 2) || [0, 0];
    try {
      const r = await editor.designStorm({ shape: f.shape.value, depth: +f.depth.value, minutes: +f.minutes.value, interval: +f.interval.value, gage: f.gage.value || null, x, y, name: f.name.value.trim() });
      $("dialog").close();
      status("Design storm " + r.series + " read by " + r.gage + "; the run ends " + r.end.slice(0, 16).replace("T", " ") + ". Apply to model, or Run (which applies it).");
    } catch (err) {
      form.querySelector(".hint").textContent = err.message || String(err);
    }
  };
  dialog("Design storm", form);
}
$("designstorm").onclick = () => designStorm();
$("addraster").addEventListener("click", () => closeMenus());
$("rasterinput").onchange = async () => {
  const file = $("rasterinput").files[0];
  $("rasterinput").value = "";
  if (!file) return;
  if (!project) return status("Open a model first: a raster layer is kept in its project.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raster;
  try {
    raster = await openRaster(file.name, bytes);
  } catch (e) {
    return status(e.message);
  }
  // A name of its own in rasters/ (a second file of the same name gets _2, _3 …).
  const base = file.name.replace(/[^\w.-]+/g, "_"),
    dot = base.lastIndexOf(".");
  let name = base,
    k = 1;
  while (project.inputs["rasters/" + name]) name = base.slice(0, dot) + "_" + ++k + base.slice(dot);
  const path = "rasters/" + name;
  project = { ...project, inputs: { ...project.inputs, [path]: bytes } };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  rasterLayers.unshift({ id: layers.addRaster(name), path, raster: { ...raster, name }, style: defaultStyle(raster) });
  await linkRasters();
  status("Raster layer " + name + " added: " + raster.width + " × " + raster.height + " cells, EPSG:" + raster.epsg + ".");
};
/**
 * Channel burn-in (editor.mjs openBurnRaster): a burned copy of a raster layer added to the project at `path` with its
 * other `files` (the burn report), and listed as a raster layer, as an added GeoTIFF is. False when the same burn (the
 * same fingerprinted name) is already there.
 */
async function addBurnedRaster(path, bytes, files = {}, note = "channels burned in") {
  if (!project || project.inputs[path]) return false;
  const name = path.slice("rasters/".length),
    raster = await openRaster(name, bytes);
  project = { ...project, inputs: { ...project.inputs, [path]: bytes, ...files } };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  rasterLayers.unshift({ id: layers.addRaster(name), path, raster: { ...raster, name }, style: defaultStyle(raster) });
  await linkRasters();
  status("Raster layer " + name + " added: " + note + ", " + raster.width + " × " + raster.height + " cells, EPSG:" + raster.epsg + ".");
  return true;
}
function removeRaster(id) {
  const L = rasterLayers.find((x) => x.id === id);
  if (!L) return;
  rasterLayers = rasterLayers.filter((x) => x !== L);
  layers.removeRaster(id);
  // A burned copy's report goes with it, and fetched terrain's provenance.
  const { [L.path]: _gone, [L.path.replace(/\.tiff?$/i, "_report.csv")]: _report, [L.path.replace(/\.tiff?$/i, "_source.json")]: _source, ...inputs } = project.inputs;
  project = { ...project, inputs };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  linkRasters();
  status("Raster layer " + L.raster.name + " removed from the project.");
}
function styleRaster(id) {
  const L = rasterLayers.find((x) => x.id === id);
  if (!L) return;
  dialog(
    L.raster.name + " style",
    rasterStyleView({
      raster: L.raster,
      style: L.style,
      onApply: (style) => {
        L.style = style;
        linkRasters();
      },
      onClose: () => $("dialog").close(),
    }),
  );
}
/**
 * O1b: the project's observation collections (observations/<dataset>/, as the desktop's plugin saves
 * them) read again; their located stations on the map and counted in the layer tree's Time series.
 */
function showStations() {
  observations = project ? readCollections(project.inputs) : { collections: [], problems: [] };
  const stations = observations.collections.flatMap((c) => c.locations.filter((l) => l.lon !== null && l.lat !== null).map((l) => ({ id: l.id, title: l.title, lon: l.lon, lat: l.lat, dataset: c.id })));
  view.setStations(stations);
  layers.setContent(contentOf({ ...view.geo, gwSources: view.gwSources, stations }));
  if (observations.problems.length) status(observations.problems.length + " observation collection" + (observations.problems.length === 1 ? "" : "s") + " could not be read: " + observations.problems.join(" "));
}
/** The desktop's "View observations…": the collections' series, the chart and samples of one. */
function openObservations(initial) {
  if (!observations.collections.length) return status("This project has no observations: download some from the Data panel.");
  dialog(
    "Time series",
    observationsView({
      ...observations,
      initial,
      onZoom: (id, c) => {
        const l = c.locations.find((x) => x.id === id);
        if (l && view.placement) view.zoomTo([{ at: view.placement.fromLonLat(l.lon, l.lat) }]);
      },
      onExport: (name, text) => download(new Blob([text], { type: "text/csv" }), name),
      onUse: (series, rows) => useInModel(series, rows),
    }),
  );
}
/** The desktop's "Use in model…" (A3): a model-owned copy of one observation series, bound as chosen. */
async function useInModel(series, rows) {
  let targets;
  try {
    targets = await editor.observationTargets();
  } catch (e) {
    return status("Open the model in the editor first: " + (e.message || e));
  }
  dialog(
    "Use time series in model",
    assignmentView({
      series,
      rows,
      targets,
      onApply: async (prepared) => {
        await editor.useObservations(prepared);
        $("dialog").close();
        status(prepared.name + " created from " + series.siteId + " (" + prepared.times.length.toLocaleString() + " points): one edit, not yet applied.");
      },
      onCancel: () => $("dialog").close(),
    }),
  );
}
/** Inspector and Layers panel lines for where the model sits; `note` is a map status message. */
function showPlacement(place, note) {
  $("inspanchor").textContent = place ? place.label : "Local coordinates";
  $("locate").hidden = place?.kind === "crs"; // a CRS is edited in the model, not placed by hand
  layers.setNote("basemap", note || tokenNote);
}
/** Resolve the model's CRS and re-place the view; a later install wins over a slow resolution. */
async function placeModel(crs) {
  const mine = ++placeSeq;
  try {
    const place = await placement({ crs });
    if (mine !== placeSeq) return;
    placed = place;
    view.setPlacement(place);
    showPlacement(place, "");
    linkRasters(); // R0: rasters wait for the model's place
    linkFeatures(); // F0: so do feature layers
  } catch (e) {
    if (mine !== placeSeq) return;
    basemapsOff();
    showPlacement(null, e.message + " The model is shown in local coordinates.");
  }
}
function busy(on) {
  view.still = on; // no streak animation while a job runs
  for (const id of [
    "example",
    "open",
    "study",
    "edit",
    "run",
    "archive",
    "split",
    "compute",
    "scenarios",
    "files",
    "locate",
    "attach",
    "genmesh",
  ])
    $(id).disabled = on;
  for (const b of document.querySelectorAll("#welcome .act, #welcome .ex"))
    b.disabled = on;
  $("stop").hidden = !on;
  $("run").hidden = on;
  // Empty while a job starts; a run's progress reports fill it with simulated time.
  $("jobprogress").hidden = !on;
  $("jobprogress").removeAttribute("value");
  if (on) $("resume").hidden = true;
  if (!on) {
    $("pause").hidden = true;
    $("stop").disabled = false;
    $("stop").textContent = "Stop job";
  }
  editor.setBusy(on);
}
let paused = false,
  jobType = null; // what the running job is: "run", "scenarios" or "build"
// Live results (O2, the desktop's Live rendering): a model run draws its results on the map while it runs; off, it
// reads none (no 2D frame, no 1D output) so the engine has the time, and the map holds what it shows. A change during
// a run reaches it at its next preview sample. Remembered in this browser; on unless turned off, as on the desktop.
const liveKey = "openswmm.liveResults";
let liveResults = true;
try {
  liveResults = localStorage.getItem(liveKey) !== "off";
} catch {}
$("liveresults").checked = liveResults;
$("liveresults").onchange = () => {
  liveResults = $("liveresults").checked;
  try {
    localStorage.setItem(liveKey, liveResults ? "on" : "off");
  } catch {}
  if (job && jobType === "run") job.postMessage({ type: "live", on: liveResults });
};
function setPaused(on) {
  paused = on;
  $("pause").replaceChildren();
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", on ? "#i-play" : "#i-pause");
  icon.append(use);
  $("pause").append(icon, on ? "Resume" : "Pause");
}
// One engine instance at a time (README): a run or build (`job`) or a results reader (plots, map styling, profiles,
// the Results dialog, the scenario comparison) holds the engine; the editing engine comes back only when none does.
let resultsRead = null; // the Results dialog's or the scenario comparison's reader ("queued" while it waits its turn)
function engineBusy() {
  return !!(job || plotRead || profileRead || themeRead || resultsRead);
}
/** The editing engine comes back when nothing holds the engine (an open one is left as it is, with its edits). */
function resumeEditing() {
  if (!engineBusy() && !editor.worker) editor.load(project);
}
function launch(data) {
  if (job) return;
  timeline.pause();
  busy(true);
  // One engine at a time: the editing instance is dropped while a job owns the memory.
  editor.suspend();
  const worker = (job = new Worker("./worker.mjs", { type: "module" }));
  jobType = data.type;
  liveData.clear();
  let geometry,
    backend,
    warned = 0,
    sweepAt = "",
    at = 0, // the job's model clock, seconds
    frames = [];
  function end() {
    clearTimeout(stopTimer);
    worker.terminate();
    liveData.clear(); // the map's 1D results come from the finished output now
    job = null;
    jobTrack = null;
    busy(false);
  }
  function recover(message) {
    end();
    if (project) install(project, run);
    status(message);
  }
  worker.onerror = (e) => {
    const message = e.message || "Worker failed to start. Check that the runtime assets are installed.";
    jobTrack?.message({ type: "error", message });
    recover(message);
  };
  worker.onmessage = ({ data: m }) => {
    if (job !== worker) return;
    // A sweep's runs do not take over the map.
    if (m.scenario !== undefined && (m.type === "geometry" || m.type === "frame")) return;
    jobTrack?.message(m); // the Run tab's rows
    switch (m.type) {
      case "error":
        recover(m.message);
        break;
      case "status":
        status(m.message);
        break;
      case "warning":
        warned++;
        break;
      case "forced":
        status("At " + clock(m.seconds) + ": " + describe(m) + ".");
        break;
      case "control":
        if (m.state === "pause") status("Paused at " + clock(at) + " · Resume or stop the run.");
        else if (m.state === "stop") status("Stopping at the next preview sample…");
        break;
      case "backend":
        backend = m.backend;
        $("backend").textContent = backend;
        break;
      case "geometry":
        geometry = m.geometry
          ? { ...m.geometry, links: preview.links, z: sameVertices(m.geometry, preview) ? preview.z : undefined } // the bed elevations stay (mesh fill by elevation, ground inverts)
          : preview;
        showGeometry({ ...geometry, network: preview.network });
        $("cells").textContent = geometry.cells.length;
        timeline.beginLive(); // the time bar hides until this run's results are ready
        break;
      case "frame":
        frames.push(m);
        timeline.push(m);
        break;
      case "slices":
        // Live results: the periods the run's binary output gained, for the map's 1D results.
        for (const s of m.slices) {
          const old = liveData.get(s.key);
          if (s.error) liveData.set(s.key, { error: s.error });
          else if (!s.from || !old?.values) liveData.set(s.key, { seconds: m.seconds, ids: s.ids, values: s.values, flowUnits: m.flowUnits });
          else {
            const values = new Float32Array(old.values.length + s.values.length);
            values.set(old.values);
            values.set(s.values, old.values.length);
            liveData.set(s.key, { ...old, seconds: m.seconds, values });
          }
        }
        themePollutants = (m.pollutants || []).map(speciesLabel);
        themeRange.clear(); // the run so far: its range grows
        applyThemes();
        break;
      case "scenario":
        sweepAt = "Scenario " + (m.index + 1) + " of " + m.count + " (" + m.name + ") · ";
        break;
      case "scenarios-done":
        end();
        sweep = { names: data.scenarios.map((s) => s.name), results: m.results };
        status(
          "Scenarios run · " +
            m.results.length +
            " of " +
            data.scenarios.length +
            (m.results.some((r) => r.stopped) ? " · stopped early" : ""),
        );
        resumeEditing();
        openScenarios();
        break;
      case "progress":
        at = m.seconds;
        if (timeline.live) timeline.progress(at);
        if (m.total > 0) $("jobprogress").value = Math.min(1, m.seconds / m.total);
        status(
          sweepAt +
            "Running · " +
            clock(m.seconds) +
            " of " +
            clock(m.total) +
            (warned ? " · " + warned + (warned > 1 ? " warnings" : " warning") : ""),
        );
        break;
      case "built": {
        end();
        install(m.project);
        persist();
        let summary = "";
        try {
          const r = JSON.parse(decoder.decode(m.project.inputs["mesh-report.json"]));
          summary =
            " · " +
            r.cells.toLocaleString() +
            " cells · " +
            r.vertices.toLocaleString() +
            " vertices" +
            (r.constraintLines ? " · " + r.constraintLines + " constraint lines" : "") +
            (r.constraintAuditPassed ? " · constraints verified" : " · constraint audit failed") +
            (r.sizeConflicts + r.transitionConflicts + r.edgeConflicts
              ? " · " + (r.sizeConflicts + r.transitionConflicts + r.edgeConflicts) + " size exceptions"
              : "");
        } catch {}
        status("Mesh generated" + summary + ". Review the domain and run the model.");
        break;
      }
      case "done":
        end();
        run = {
          ...m.result,
          backend,
          geometry,
          frames: m.result.frames || frames, // the 2D results file's when live results were off at a sample
          engine: config.engineVersion,
        };
        // The restart states the run recorded ([RESTART] RECORD_FILE) join the project, as a file
        // beside the deck would on disk, so a later run can start from them (E3d-7).
        if (run.recorded) {
          project = { ...project, inputs: { ...project.inputs, [run.recorded]: run.files[run.recorded] } };
          $("inspinputs").textContent = Object.keys(project.inputs).length;
        }
        finishUI();
        persist();
        status(
          (run.stopped ? "Run stopped at " + clock(run.seconds) : "Run complete") +
            " · " +
            Object.keys(run.files).length +
            " local output files" +
            (warned ? " · " + warned + (warned > 1 ? " warnings" : " warning") : "") +
            (!run.stopped
              ? ""
              : run.saved
                ? " · state saved; Resume run continues it"
                : run.resumable === false
                  ? run.resumeRefusal
                    ? " · this model cannot continue from a stop: " + run.resumeRefusal
                    : " · a model with a 2D surface cannot yet continue from a stop"
                  : "") +
            (run.recorded ? " · restart states recorded in " + run.recorded + " (kept in the project)" : "") +
            (data.oneDimensional ? " · 1D-only: 2D enabled but no mesh found" : "") +
            (m.result.frames ? " · 2D frames from " + run.surfaceOutput : "") +
            // A model without a 2D surface has no frames, so no time bar: say where its results are.
            (geometry?.cells?.length ? "" : " · network results in Plot and View report"),
        );
        resumeEditing(); // the run worker is gone; the editing engine comes back once the readers are done
        break;
    }
  };
  // A run's row, or a row per scenario of a sweep; the Run tab opens as the desktop shows and raises its Simulation
  // Status dock.
  if (data.type === "run" || data.type === "scenarios")
    jobTrack = jobRows(runs, {
      version: config.engineVersion,
      name: data.type === "run" ? data.project.entry : null,
      names: (data.scenarios || []).map((s) => s.project.entry + " · " + s.name),
      onBegin: () => {
        panelLayout.setOpen("plot", true);
        profiles.setActive("run");
      },
    });
  status(
    data.type === "build" ? "Preparing terrain…" : data.oneDimensional ? "2D enabled but no mesh found — running 1D-only." : "Starting local solver…",
  );
  setPaused(false);
  $("pause").hidden = data.type !== "run" && data.type !== "scenarios";
  worker.postMessage(data);
}
/** The run settings a run or a sweep starts with, or null after reporting a malformed Stop at. */
function runSettings() {
  const until = parseElapsed($("until").value);
  if (Number.isNaN(until)) {
    status("Stop at must be hours:minutes or hours:minutes:seconds from the start, e.g. 1:30.");
    $("settingspop").showPopover();
    $("until").focus();
    return null;
  }
  return {
    until,
    forcings,
    live: liveResults,
    live1d: themeKeys().map(themeRequest),
    simd: !!config.simd && $("compute").value === "auto",
    threads: !!config.threads && $("compute").value !== "cpu" && crossOriginIsolated,
    webgpu: $("compute").value === "webgpu",
  };
}
let starting = false;
async function start(resume) {
  if (starting) return;
  // A run uses the model as edited: edits not yet applied are applied first. A resumed run continues
  // the model it saved, so it waits until they are applied (which starts over) or undone.
  if (editor.edits.length) {
    if (resume) return status("Apply or undo the model edits first: a resumed run continues the model it saved.");
    starting = true;
    const applied = await editor.apply().finally(() => (starting = false));
    if (!applied) return status("The model edits were not applied, so the run did not start: " + $("editnote").textContent);
  }
  // Nothing to run (a new project before its first objects): say so instead of the engine's "no outlet" error.
  if (!preview.nodes.length && !preview.network.subcatchments?.length && !preview.cells.length)
    return status("Nothing to run yet: add a drainage network (with an outfall) or generate a 2D mesh.");
  const settings = runSettings();
  if (!settings) return;
  const until = settings.until;
  if (resume && until && until <= run.saved.seconds) {
    status("Stop at " + $("until").value + " is before the saved state (" + clock(run.saved.seconds) + "). Clear it or choose a later time.");
    return;
  }
  // The 2D pre-flight (O3), as the desktop's: 2D enabled but no mesh resolves → ask before a 1D-only run, which takes
  // the deck without its 2D sections (the project keeps them).
  const check = surfacePreflight(project);
  if (check.warn) {
    const asked = project;
    starting = true;
    const yes = await askOneDimensional(check).finally(() => (starting = false));
    if (project !== asked) return; // another model was opened meanwhile
    if (!yes) return status("Run canceled — 2D enabled but no mesh found.");
  }
  launch({
    type: "run",
    project: check.warn ? oneDimensional(project) : project,
    oneDimensional: check.warn,
    resume: resume ? run.files[run.saved.path] : null,
    ...settings,
  });
}
/**
 * The 2D pre-flight's question, the desktop's "2D mesh not found" (Yes / No, No the default): resolves true for a
 * 1D-only run, false (No, or the dialog closed) to cancel.
 */
function askOneDimensional(check) {
  return new Promise((resolve) => {
    const para = (text) => Object.assign(document.createElement("p"), { textContent: text });
    const button = (text, className = "") => Object.assign(document.createElement("button"), { type: "button", className, textContent: text });
    const yes = button("Yes"),
      no = button("No", "primary"),
      actions = Object.assign(document.createElement("div"), { className: "actions" }),
      box = Object.assign(document.createElement("div"), { className: "preflight" });
    let answer = false;
    yes.onclick = () => {
      answer = true;
      $("dialog").close();
    };
    no.onclick = () => $("dialog").close();
    actions.append(yes, no);
    box.append(
      para(
        "2D Surface Routing is enabled for this model (its deck has " +
          check.sections.map((s) => "[" + s + "]").join(", ") +
          "), but no 2D mesh was found — there is no inline mesh in the .inp and no valid [2D_MESH_FILE] reference" +
          (check.meshFile ? " (" + check.meshFile + " is not one of the project's files)." : "."),
      ),
      para("The simulation will run as 1D-only, without the deck's 2D sections (the model keeps them). Generate a mesh (or open the model with its mesh file) to run the 2D solver."),
      para("Continue with a 1D-only run?"),
      actions,
    );
    $("dialog").addEventListener("close", () => resolve(answer), { once: true });
    dialog("2D mesh not found", box);
    no.focus();
  });
}
$("run").onclick = () => start(false);
$("resume").onclick = () => {
  if (run?.saved && run.files[run.saved.path]) start(true);
};
// ---- Scenarios: snapshots of the model, run in turn and compared.
function openScenarios() {
  const list = project?.scenarios || [];
  const save = (scenarios) => {
    project = { ...project, scenarios };
    persist();
  };
  dialog(
    "Scenarios",
    scenarioPanel({
      scenarios: list,
      sweep,
      busy: !!job,
      onAdd() {
        save([
          ...list,
          {
            name: "Scenario " + (list.length + 1),
            added: new Date().toISOString(),
            entry: project.entry,
            inputs: { ...project.inputs },
            split: !!project.split,
          },
        ]);
        openScenarios();
      },
      onRemove(i) {
        save(list.filter((_, k) => k !== i));
        openScenarios();
      },
      onRename(i, name) {
        save(list.map((s, k) => (k === i ? { ...s, name } : s)));
      },
      onRun() {
        $("dialog").close();
        const settings = runSettings();
        if (!settings) return;
        launch({
          type: "scenarios",
          scenarios: list.map((s) => ({
            name: s.name,
            project: { name: s.name, entry: s.entry, inputs: s.inputs, split: s.split, anchor: project.anchor },
          })),
          ...settings,
        });
      },
      onSeries(selection) {
        return dialogRead("Editing resumes when the scenarios' series have been read.", (reader) => {
          const list = sweep.results.map((r) => r.out);
          return new Promise((resolve, reject) => {
            reader.onerror = (e) => reject(new Error(e.message || "The output reader failed to start."));
            reader.onmessage = ({ data }) => (data.type === "error" ? reject(new Error(data.message)) : resolve(data.results));
            reader.postMessage({ type: "series-many", list, selection });
          });
        });
      },
    }),
  );
}
$("scenarios").onclick = () => {
  if (project) openScenarios();
};
$("inspforced").onclick = () => {
  if (!run?.forced?.length) return;
  const list = document.createElement("ol");
  list.className = "warnings";
  for (const f of run.forced) list.append(Object.assign(document.createElement("li"), { textContent: clock(f.seconds) + " · " + describe(f) }));
  const note = Object.assign(document.createElement("p"), {
    className: "hint",
    textContent: "When the run took each forcing (rain changes reach the surface at the gage's next interval).",
  });
  const box = document.createElement("div");
  box.append(list, note);
  dialog("Forcings applied", box);
};
$("inspwarnings").onclick = () => {
  const w = run?.warnings;
  if (!w?.count) return;
  const list = document.createElement("ol");
  list.className = "warnings";
  for (const message of w.list) list.append(Object.assign(document.createElement("li"), { textContent: message }));
  const note = document.createElement("p");
  note.className = "hint";
  note.textContent =
    w.count > w.list.length
      ? "The first " + w.list.length + " of " + w.count.toLocaleString() + " warnings. The report lists them all."
      : "The report lists them with the rest of the run summary.";
  const box = document.createElement("div");
  box.append(list, note);
  dialog("Run warnings", box);
};
$("pause").onclick = () => {
  if (!job) return;
  setPaused(!paused);
  job.postMessage({ type: paused ? "pause" : "resume" });
};
let stopTimer;
$("stop").onclick = () => {
  if (!job) return;
  const kill = () => {
    clearTimeout(stopTimer);
    job?.terminate();
    jobTrack?.kill();
    jobTrack = null;
    job = null;
    liveData.clear();
    busy(false);
    install(project, run);
    status("Job stopped. Previous saved results retained.");
  };
  if (!$("pause").hidden && !$("stop").disabled) {
    // A run stops at its next report step and keeps its outputs; a second click kills it.
    $("stop").disabled = true;
    $("stop").textContent = "Stopping…";
    job.postMessage({ type: "stop" });
    stopTimer = setTimeout(() => {
      $("stop").disabled = false;
      $("stop").textContent = "Kill job";
    }, 8000);
    return;
  }
  kill();
};
$("split").onchange = () => {
  install({ ...project, split: $("split").checked });
  persist();
};
/**
 * A bundled example: `examples/<key>.inp` alone, or a folder `examples/<key>/` whose `example.json`
 * names the entry deck and the files beside it (a mesh sidecar, a rain file).
 */
async function example(key) {
  const id = ++loadId;
  const fetchBytes = async (path) => {
    const r = await fetch(path);
    if (!r.ok) throw new Error("Example unavailable: " + path);
    return new Uint8Array(await r.arrayBuffer());
  };
  const manifest = await fetch("./examples/" + key + "/example.json");
  let entry, inputs;
  if (manifest.ok) {
    const m = await manifest.json();
    entry = m.entry;
    inputs = Object.fromEntries(
      await Promise.all(m.files.map(async (name) => [name, await fetchBytes("./examples/" + key + "/" + name)])),
    );
  } else {
    entry = key + ".inp";
    inputs = { [entry]: await fetchBytes("./examples/" + entry) };
  }
  if (id !== loadId || job) return;
  install({
    name: $("example").selectedOptions[0].text,
    entry,
    inputs,
    split: key === "split",
    anchor: null,
  });
}
$("example").onchange = () =>
  example($("example").value).then(persist).catch(feedback);
$("open").onclick = () => $("input").click();
/**
 * File → New project (Plan B1, as the desktop's File → New): a blank untitled model in WGS 84 / UTM zone 16N with SI
 * units, the map on Cincinnati (blank.mjs). Layers, drawn or generated meshes and network objects go into it; it is
 * kept in this browser once it has content (opening it saves nothing).
 */
async function newProject() {
  if (job) return status("Stop the run first: it holds the model.");
  ++loadId; // an example or files still loading are dropped
  const p = { ...blankProject(), id: newProjectId() };
  install(p);
  status("New project · WGS 84 / UTM zone 16N, SI units. Add layers, place network objects or generate a 2D mesh.");
  // The basemap draws on the model's place: on once the CRS has placed it, if this project is still open.
  if (!config.mapboxPublicToken) return;
  await placeModel(preview.crs);
  if (project === p && placed) layers.setVisible("basemap", true);
}
$("newproject").onclick = () => newProject().catch(feedback);
$("input").onchange = async () => {
  try {
    const files = Array.from($("input").files);
    if (!files.length) return;
    const id = ++loadId;
    if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
      const value = await unpack(files[0]);
      if (id !== loadId || job) return;
      install(value.project, value.run);
    } else {
      const decks = files.filter((f) => /\.inp$/i.test(f.name));
      if (decks.length !== 1)
        throw new Error(
          "Select one INP and its sidecar files together, or open an exported project ZIP.",
        );
      const inputs = Object.create(null);
      for (const file of files)
        inputs[file.name] = new Uint8Array(await file.arrayBuffer());
      if (id !== loadId || job) return;
      install({
        name: decks[0].name,
        entry: decks[0].name,
        inputs,
        anchor: null,
        split: false,
      });
    }
    persist();
  } catch (e) {
    feedback(e);
  } finally {
    $("input").value = "";
    choosing = false;
    if (!project) openDefault(); // nothing opened from the welcome screen's Open
  }
};
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$("archive").onclick = async () => {
  try {
    download(
      await pack(project, run),
      project.entry.replace(/\.inp$/i, "") + ".openswmm.zip",
    );
  } catch (e) {
    feedback(e);
  }
};
$("files").onclick = () => {
  const list = document.createElement("div");
  // O4: the desktop's Inspect Hot-Start File…, for a local file or (Inspect, below) a hot-start file of the project or the run.
  const pick = Object.assign(document.createElement("button"), { type: "button", textContent: "Inspect a hot-start file…" });
  pick.onclick = chooseHotStart;
  list.append(pick);
  for (const [title, files] of [
    ["Inputs", project.inputs],
    ["Outputs", run?.files || {}],
  ]) {
    const heading = document.createElement("h3");
    heading.textContent = title;
    list.append(heading);
    const ul = document.createElement("ul");
    list.append(ul);
    for (const [path, bytes] of Object.entries(files)) {
      const li = document.createElement("li"),
        a = document.createElement("button");
      a.textContent = path + " · " + bytes.byteLength.toLocaleString() + " B";
      a.onclick = () => download(new Blob([bytes]), path.split("/").pop());
      li.append(a);
      if (hotStartKind(bytes)) {
        const inspect = Object.assign(document.createElement("button"), { type: "button", textContent: "Inspect" });
        inspect.setAttribute("aria-label", "Inspect " + path);
        inspect.onclick = () => inspectHotStart(path, bytes);
        li.append(" ", inspect);
      }
      ul.append(li);
    }
  }
  dialog("Local files", list);
};
/** Choose a local file to inspect as a hot-start file (O4). */
function chooseHotStart() {
  const input = Object.assign(document.createElement("input"), { type: "file" });
  input.onchange = async () => {
    const file = input.files[0];
    if (file) inspectHotStart(file.name, new Uint8Array(await file.arrayBuffer()));
  };
  input.click();
}
/** The hot-start inspector (O4): the file read against the open model, in the editing worker, shown in its window. */
async function inspectHotStart(name, bytes) {
  const doc = await editor.call("inspectHotStart", name, bytes).catch((e) => ({ error: e.message || String(e) }));
  dialog(
    doc.error ? "Hot-Start File" : "Hot-Start File — " + name.split("/").pop(),
    hotStartView({
      name,
      doc,
      units: hotStartUnits(doc.flowUnits),
      onOpen: chooseHotStart,
      onActivate: (kind, id) => {
        $("dialog").close();
        const item = view.itemOf(kind, id);
        selection.set([item], "hotstart");
        view.zoomTo([item]);
      },
      onClose: () => $("dialog").close(),
    }),
  );
}
$("edit").onclick = () => {
  const box = document.createElement("div"),
    area = document.createElement("textarea"),
    apply = document.createElement("button");
  area.setAttribute("aria-label", "SWMM input deck");
  area.value = decoder.decode(project.inputs[project.entry]);
  area.spellcheck = false;
  apply.textContent = "Apply input changes";
  apply.onclick = () => {
    install({
      ...project,
      inputs: {
        ...project.inputs,
        [project.entry]: encoder.encode(area.value),
      },
    });
    persist();
    $("dialog").close();
  };
  box.append(area, apply);
  dialog("Edit " + project.entry, box);
};
// M2b-3: Generate mesh for the open model (the editing session holds the network and adopts the mesh).
$("genmesh").onclick = () => {
  if (!project || !editor.summary) return status("Open a model first.");
  editor.openGenerateMesh();
};
$("attach").onclick = () => {
  if (!preview.cells?.length || preview.links?.length) {
    status("Open or generate an uncoupled surface first.");
    return;
  }
  const form = document.createElement("form");
  form.innerHTML =
    '<p>Use a metric network and terrain in the same local coordinate frame and vertical datum. The combined model uses the network clock. Its rain gages can optionally drive the surface. The original surface storm is retained in the project archive.</p><label>1D INP and companion files<input name="files" type="file" multiple required></label><div class="fields"><label>Network node<select name="node" required></select></label><label>Surface cell index<input name="cell" type="number" min="0" required></label></div><div class="fields"><label>Opening area (m²)<input name="area" type="number" step="any" min="0.000001" value="1" required></label><label>Discharge coefficient<input name="cd" type="number" step="any" min="0.000001" value="0.65" required></label></div><label class="check"><input name="rain" type="checkbox">Apply network system rainfall to surface</label><small>Check for overlapping catchment runoff before applying rain to both domains.</small><p role="status"></p><button class="primary wide">Create coupled model</button>';
  const f = form.elements;
  f.cell.max = preview.cells.length - 1;
  f.cell.value = Math.max(0, view.selected ?? 0);
  let files,
    entry,
    revision = 0;
  f.files.onchange = async () => {
    const id = ++revision;
    files = null;
    f.node.replaceChildren();
    try {
      const all = Array.from(f.files.files),
        decks = all.filter((x) => /\.inp$/i.test(x.name));
      if (decks.length !== 1)
        throw new Error("Choose one network INP with its sidecars.");
      const input = Object.create(null);
      for (const file of all)
        input[file.name] = new Uint8Array(await file.arrayBuffer());
      if (id !== revision) return;
      entry = decks[0].name;
      const info = networkInfo(input[entry]);
      for (const node of info.nodes) f.node.add(new Option(node, node));
      if (!info.nodes.length)
        throw new Error("The network has no junction or storage node.");
      files = input;
      f.rain.checked = false;
      f.rain.disabled = !info.hasRain;
      form.querySelector("[role=status]").textContent = "";
    } catch (e) {
      if (id === revision)
        form.querySelector("[role=status]").textContent = e.message;
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    try {
      if (!files) throw new Error("Choose a compatible 1D network.");
      const p = attachNetwork(project, files, entry, {
        cell: +f.cell.value,
        node: f.node.value,
        area: +f.area.value,
        cd: +f.cd.value,
        rain: f.rain.checked,
      });
      install(p);
      persist();
      $("dialog").close();
    } catch (e) {
      form.querySelector("[role=status]").textContent = e.message;
    }
  };
  dialog("Connect a 1D network", form);
};
$("locate").onclick = () => {
  const form = document.createElement("form");
  form.innerHTML =
    '<p>Place the southwest corner of this model on the map. Use this local approximation for small models with east/north axes.</p><div class="fields"><label>Latitude<input name="lat" type="number" min="-80" max="80" step="any" required></label><label>Longitude<input name="lon" type="number" min="-180" max="180" step="any" required></label></div><button class="primary wide">Apply reference</button>';
  const [x, y] = view.bounds;
  const old = project.anchor;
  if (old) {
    const p = lonLat(old, x, y);
    form.elements.lat.value = p[1];
    form.elements.lon.value = p[0];
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const anchor = {
      lat: +form.elements.lat.value,
      lon: +form.elements.lon.value,
      x,
      y,
    };
    install({ ...project, anchor }, run);
    persist();
    $("dialog").close();
  };
  dialog("Map reference", form);
};
$("report").onclick = () => {
  const pre = document.createElement("pre");
  pre.textContent = decoder.decode(run.files[run.report]);
  dialog("Run report", pre);
};
$("study").onclick = () => {
  const form = $("studyform").content.cloneNode(true).querySelector("form"),
    fields = form.elements;
  const note = form.querySelector("#study-note");
  fields.storm.onchange = () => {
    const fixed = /^(scs|nrcs)-/.test(fields.storm.value);
    if (fixed) fields.minutes.value = 1440;
    fields.minutes.readOnly = fixed;
  };
  fields.source.onchange = () => {
    const source = fields.source.value;
    form.querySelector("#gridlabel").hidden = source !== "local";
    form.querySelector("#tileslabel").hidden = source !== "tiles";
    form.querySelector("#skadinote").hidden = source !== "skadi";
    form.querySelector("#opentopolabel").hidden = source !== "opentopo";
    fields.apikey.required = source === "opentopo";
  };
  // The OpenTopography key stays in this browser; it is never part of a project or its exports.
  try {
    fields.apikey.value = localStorage.getItem(topoKey) || "";
  } catch {}
  let domain = null;
  fields.polygon.onchange = async () => {
    try {
      const file = fields.polygon.files[0];
      domain = file ? domainFromGeoJSON(JSON.parse(await file.text())) : null;
      if (domain) {
        for (const k of ["lon", "lat", "size"]) fields[k].value = domain[k];
        fields.boundary.value = "walls";
      }
      for (const k of ["lon", "lat", "size"]) fields[k].readOnly = !!domain;
      pick.disabled = !!domain || !view.token;
    } catch (e) {
      fields.polygon.value = "";
      domain = null;
      for (const k of ["lon", "lat", "size"]) fields[k].readOnly = false;
      note.textContent = e.message;
    }
  };
  let lines = null;
  fields.lines.onchange = async () => {
    try {
      const file = fields.lines.files[0];
      lines = file ? linesFromGeoJSON(JSON.parse(await file.text())) : null;
      note.textContent = lines ? lines.length + " constraint line(s) loaded." : "";
    } catch (e) {
      fields.lines.value = "";
      lines = null;
      note.textContent = e.message;
    }
  };
  const pick = form.querySelector("#pick");
  pick.disabled = !view.token;
  pick.onclick = async () => {
    try {
      // Use a provisional geographic reference for picking without drawing existing local geometry.
      $("dialog").close();
      showGeometry(
        { x: [], y: [], cells: [] },
        anchorPlacement({ lat: +fields.lat.value, lon: +fields.lon.value }),
      );
      layers.setVisible("basemap", true);
      await basemapJob;
      if (!layers.visible("basemap")) throw new Error(layers.note("basemap"));
      const restoreView = () => {
        view.onPick = null;
        document.removeEventListener("keydown", cancel);
        basemapsOff();
        showGeometry(run?.geometry ? withBed(run.geometry) : preview, placed);
        busy(false);
        dialog("New surface study", form);
      };
      const cancel = (e) => {
        if (e.key === "Escape") restoreView();
      };
      document.addEventListener("keydown", cancel);
      view.onPick = (coordinates) => {
        fields.lat.value = coordinates.lat.toFixed(6);
        fields.lon.value = coordinates.lng.toFixed(6);
        restoreView();
      };
      busy(true);
      $("stop").hidden = true;
      status("Select the southwest corner. Escape cancels.");
    } catch (e) {
      basemapsOff();
      await basemapJob;
      showGeometry(run?.geometry ? withBed(run.geometry) : preview, placed);
      dialog("New surface study", form);
      feedback(e);
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const options = Object.fromEntries(new FormData(form));
      for (const key of [
        "lat",
        "lon",
        "size",
        "cell",
        "minutes",
        "depth",
        "roughness",
        "slope",
      ])
        options[key] = Number(options[key]);
      delete options.grid;
      delete options.polygon;
      delete options.tiles;
      delete options.apikey;
      delete options.lines;
      options.mesh = {
        minimumAngleDegrees: Number(options.angle),
        smoothingPasses: Number(options.smoothing),
        minimumTarget: Number(options.mincell),
        strictSizing: options.strict === "on",
      };
      for (const key of ["angle", "smoothing", "mincell", "strict"]) delete options[key];
      if (lines) options.lines = lines;
      if (options.source !== "opentopo") delete options.demtype;
      if (domain) Object.assign(options, domain);
      if (options.source === "tiles") {
        options.tiles = {};
        for (const file of fields.tiles.files)
          options.tiles[file.name] = new Uint8Array(await file.arrayBuffer());
      }
      let apiKey;
      if (options.source === "opentopo") {
        apiKey = fields.apikey.value.trim();
        try {
          localStorage.setItem(topoKey, apiKey);
        } catch {}
      }
      if (options.source === "local") {
        const file = fields.grid.files[0];
        if (!file) throw new Error("Select a local elevation grid.");
        options.grid = JSON.parse(await file.text());
      }
      $("dialog").close();
      launch({ type: "build", options, apiKey });
    } catch (error) {
      feedback(error);
    }
  };
  dialog("New surface study", form);
};

// Panels: open/closed and the side panels' widths are remembered in this browser (panels.mjs);
// the map redraws through its canvas ResizeObserver when they change.
panelChrome(panelLayout);
// O1a: the left panel shows the layer tree or the Data panel (USGS observations in the map's view);
// the rail button of the one shown closes the panel (as Layers did), the other switches to it. A
// download is saved in the project under observations/<dataset>/, as the desktop's plugin writes it.
let dataView = null,
  leftShows = "layers";
function saveObservations(files, descriptor) {
  if (!project) throw new Error("Open a model first: observations are saved in its project.");
  const dir = "observations/" + descriptor.datasetId + "/";
  project = { ...project, inputs: { ...project.inputs, ...Object.fromEntries(Object.entries(files).map(([name, text]) => [dir + name, encoder.encode(text)])) } };
  $("inspinputs").textContent = Object.keys(project.inputs).length;
  persist();
  showStations();
  return dir;
}
function syncRail() {
  const open = panelLayout.isOpen("left");
  $("raillayers").classList.toggle("on", open && leftShows === "layers");
  $("raildata").classList.toggle("on", open && leftShows === "data");
}
function showLeft(which) {
  if (panelLayout.isOpen("left") && leftShows === which) return panelLayout.setOpen("left", false);
  const data = which === "data";
  leftShows = which;
  $("left").setAttribute("aria-label", data ? "Data" : "Layers");
  $("left").querySelector(".panel-h h2").textContent = data ? "Data" : "Layers";
  $("fit").hidden = data;
  $("layertree").hidden = data;
  $("datapanel").hidden = !data;
  if (data && !dataView)
    dataView = dataPanel({
      container: $("datapanel"),
      fetchImpl: (...args) => fetch(...args),
      area: () => view.viewLonLatBounds(),
      onSites: (sites, selected) => view.setObservationSites(sites, selected),
      onDownload: saveObservations,
    });
  panelLayout.setOpen("left", true);
  syncRail();
}
$("raillayers").onclick = () => showLeft("layers");
$("raildata").onclick = () => showLeft("data");
panelLayout.addEventListener("change", syncRail); // after the chrome's own listener: the rail follows what is shown
syncRail();
const plotView = plotPanel({
  root: $("plotpanel"),
  model: plots,
  layout: panelLayout,
  timeline,
  units: plotUnits,
  selectedKinds: () => selection.items.map((i) => i.kind),
  onAdd: addToPlot,
});
// ---- V5: tables, statistics and a scatter of the run's results, read from its binary output by a
// reader worker — after any other reader and never during a run (one engine at a time).
let resultsReads = Promise.resolve();
const readersFree = () =>
  new Promise((resolve) => {
    const wait = () => (plotRead || profileRead || themeRead || job ? setTimeout(wait, 150) : resolve());
    wait();
  });
/**
 * A dialog's reader (Results, the scenario comparison): one at a time, after the other readers and never during a
 * run; the map's and plots' readers wait meanwhile, and editing comes back after (one engine at a time). `use` gets
 * the reader worker and returns the read's promise.
 */
function dialogRead(reason, use) {
  const next = resultsReads.then(async () => {
    resultsRead = "queued";
    let worker = null;
    try {
      await readersFree();
      editor.suspend(reason);
      worker = resultsRead = new Worker("./worker.mjs", { type: "module" });
      return await use(worker);
    } finally {
      worker?.terminate();
      resultsRead = null;
      readPlots();
      readThemes();
      readProfiles();
      resumeEditing();
    }
  });
  resultsReads = next.catch(() => {});
  return next;
}
function readOutput(type, payload, file) {
  return dialogRead("Editing resumes when the results have been read.", (worker) => {
    const output = file || (run && Object.keys(run.files).find((p) => p.endsWith("/model.out")));
    if (!output || !run?.files[output]) throw new Error("run the model first");
    return new Promise((resolve, reject) => {
      worker.onerror = (e) => reject(new Error(e.message || "the results could not be read"));
      worker.onmessage = ({ data }) => (data.type === "error" ? reject(new Error(data.message)) : resolve(data.result));
      worker.postMessage({ type, bytes: run.files[output], ...payload });
    });
  });
}
$("results").onclick = async () => {
  const n = view.network?.ids || {},
    all = (kinds) => kinds.flatMap((k) => n[k] || []);
  // V5c: the run's 2D results file (the deck's [2D_OPTIONS] OUTPUT_FILE), the map's selected cells and the cells' tags.
  const h5 = run && (run.files[run.surfaceOutput] ? run.surfaceOutput : surfaceOutputPath(decoder.decode(project.inputs[project.entry]), project.entry, run.files)),
    tags = h5 ? await editor.call("cellTags").catch(() => []) : [];
  // V5f: the report's summary tables, saved beside the binary output when the run ended.
  const out = run && Object.keys(run.files).find((p) => p.endsWith("/model.out")),
    summary = out && run.files[out + ".summary.json"];
  dialog(
    "Results",
    resultsView({
      ids: { node: all(["junctions", "outfalls", "storage", "dividers"]), link: all(["conduits", "pumps", "orifices", "weirs", "outlets"]), subcatchment: all(["subcatchments"]) },
      read: (requests) => readOutput("result-slices", { requests }),
      readSeries: (requests) => readOutput("plot-series", { requests }),
      surface: h5 ? { cells: selection.items.filter((i) => i.kind === "cell").map((i) => Number(i.id)), tags } : null,
      readSurface: (requests) => readOutput("surface-results", { requests }, h5),
      summary: summary ? () => parseSummaryTables(decoder.decode(summary)) : null,
      // V5g: the map's selection, highlighted in the statistics tables; a row click selects on the map.
      selection: {
        items: () => selection.items,
        select: (items) => selection.set(items.map((i) => view.itemOf(i.kind, i.id)), "results"),
        zoom: (items) => {
          $("dialog").close();
          view.zoomTo(items.map((i) => view.itemOf(i.kind, i.id)));
        },
      },
      download,
      onClose: () => $("dialog").close(),
    }),
  );
};
$("series").onclick = () => {
  panelLayout.setOpen("plot", true);
  profiles.setActive("series");
  plotView.preselect();
  if (selection.count) plotView.addSelected();
};

const runView = runStatusPage({ model: runs, onClose: () => panelLayout.setOpen("plot", false) });
$("plotpanel").append(runView.page);
const profileView = profilePanel({
  root: $("plotpanel"),
  series: plotView,
  run: runView,
  set: profiles,
  timeline,
  onClose: () => panelLayout.setOpen("plot", false),
  onHover: (point) => view.setProfileMarker(point),
});
// The shown profile's path or line is drawn on the map while the panel is open.
function showProfileLine() {
  const pr = profiles.get(profiles.active);
  view.setProfileLine(panelLayout.isOpen("plot") && pr ? (pr.kind === "pipe" ? pr.geometry.mapLine : pr.line) : null);
}
profiles.addEventListener("change", ({ detail }) => (detail.kind === "profiles" || detail.kind === "active") && showProfileLine());
panelLayout.addEventListener("change", ({ detail }) => {
  if (detail.side !== "plot") return;
  showProfileLine();
  profileView.render();
});
// Profile: a pipe profile along the selected nodes (or links); otherwise draw a terrain profile line.
$("profile").onclick = () => {
  const nodes = selection.items.filter((i) => i.kind === "node").map((i) => i.id),
    links = selection.items.filter((i) => i.kind === "link").map((i) => i.id);
  if (nodes.length >= 2 || links.length) return openPipeProfile(nodes, links);
  if (view.geo.cells.length) {
    view.setTool("line");
    status("Profile line: click along a line across the surface; a double-click or Enter ends it, Esc cancels.");
    return;
  }
  status("Select two nodes (Shift-click the second) for a pipe profile.");
};
view.onTrace = (line) => openTerrainProfile(line);
/** A pipe profile routed through the selected nodes in order (or a selected link's ends). */
function openPipeProfile(nodes, links) {
  const net = networkOf(decoder.decode(project.inputs[project.entry]));
  let waypoints = nodes;
  if (waypoints.length < 2) {
    const first = net.links.find((l) => l.id === links[0]),
      last = net.links.find((l) => l.id === links[links.length - 1]);
    if (!first || !last) return status("Select two nodes (Shift-click the second) for a pipe profile.");
    waypoints = [first.from, links.length > 1 ? last.to : first.to];
  }
  const path = route(net, waypoints);
  if (path.error) return status(path.error);
  profiles.add({ kind: "pipe", title: path.nodes[0] + " → " + path.nodes[path.nodes.length - 1], geometry: pipeProfile(net, path) });
  panelLayout.setOpen("plot", true);
  readProfiles();
}
let terrainCount = 0;
/** A terrain profile along a line drawn on the map. */
function openTerrainProfile(line) {
  profiles.add({ kind: "terrain", title: "Terrain profile " + ++terrainCount, line });
  panelLayout.setOpen("plot", true);
  readProfiles();
}
/**
 * Fill in the open profiles that have no data: terrain profiles from the mesh and the frames in
 * memory; pipe profiles' heads from the run's binary output in a worker (the editing engine waits,
 * one engine at a time).
 */
let profileRead = null;
function readProfiles() {
  const missing = profiles.profiles.filter((pr) => !pr.data && !pr.error);
  for (const pr of missing.filter((pr) => pr.kind === "terrain")) {
    const geo = view.geo;
    if (!(geo.z?.length === geo.x.length)) {
      profiles.setError(pr.id, "This mesh has no vertex elevations to draw the bed.");
      continue;
    }
    const { samples, length } = lineSamples(geo, (x, y) => view.locate(x, y), pr.line, 400);
    if (!samples.some((sm) => sm.w)) {
      profiles.setError(pr.id, "The line does not cross the 2D surface.");
      continue;
    }
    const frames = run?.frames || [];
    const depth = frames.map((f) => Float32Array.from(atSamples(samples, vertexValues(geo.cells, f.depth, geo.x.length))));
    const max = Float64Array.from(samples, (_, k) => depth.reduce((m, d) => Math.max(m, d[k] || 0), 0));
    profiles.setData(pr.id, { samples, length, bed: atSamples(samples, geo.z), depth, max, dry: view.dry(), note: frames.length ? "" : "Run the model for the water." });
  }
  const pipes = missing.filter((pr) => pr.kind === "pipe");
  if (!pipes.length || engineBusy()) return; // the engine is busy: read when it is free
  const output = run && Object.keys(run.files).find((path) => path.endsWith("/model.out"));
  if (!output) {
    for (const pr of pipes) profiles.setData(pr.id, { seconds: [], heads: {}, max: {}, note: "Run the model for the hydraulic grade line." });
    return;
  }
  editor.suspend("Editing resumes when the profile has read its heads.");
  profileRead = new Worker("./worker.mjs", { type: "module" });
  const ids = [...new Set(pipes.flatMap((pr) => pr.geometry.stations.map((st) => st.id)))];
  const done = () => {
    profileRead?.terminate();
    profileRead = null;
    readPlots();
    readProfiles(); // profiles opened meanwhile
    readThemes();
    resumeEditing();
  };
  profileRead.onerror = (e) => {
    for (const pr of pipes) profiles.setError(pr.id, e.message || "The heads could not be read.");
    done();
  };
  profileRead.onmessage = ({ data }) => {
    if (data.type === "error") for (const pr of pipes) profiles.setError(pr.id, data.message);
    else {
      const heads = {};
      for (const r of data.result.series) if (!r.error) heads[r.key] = Float32Array.from(r.values);
      const seconds = data.result.seconds;
      for (const pr of pipes) {
        const own = Object.fromEntries(pr.geometry.stations.filter((st) => heads[st.id]).map((st) => [st.id, heads[st.id]]));
        const max = Object.fromEntries(Object.entries(own).map(([k, v]) => [k, v.reduce((m, x) => Math.max(m, x), -Infinity)]));
        const unreported = pr.geometry.stations.filter((st) => !own[st.id]).map((st) => st.id);
        profiles.setData(pr.id, { seconds, heads: own, max, note: unreported.length ? "No heads reported for " + unreported.join(", ") + "." : "" });
        profiles.setIndex(pr.id, peakIndex(pr.geometry.stations, new Map(Object.entries(own)), seconds.length));
      }
    }
    done();
  };
  profileRead.postMessage({ type: "plot-series", bytes: run.files[output], requests: ids.map((id) => ({ key: id, kind: "node", id, variable: "HEAD" })) });
}

// Popover menus sit under the button that opened them.
for (const [button, pop] of [
  ["filemenu", "filepop"],
  ["settingsmenu", "settingspop"],
  ["forcemenu", "forcepop"],
]) {
  const menu = $(pop);
  menu.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    const r = $(button).getBoundingClientRect();
    menu.style.left =
      Math.max(8, Math.min(r.left, innerWidth - 260)) + "px";
    menu.style.top = r.bottom + 6 + "px";
  });
}
const closeMenus = () => {
  for (const id of ["filepop", "settingspop"]) $(id).hidePopover?.();
};
$("open").addEventListener("click", closeMenus);
$("newproject").addEventListener("click", closeMenus);

// Welcome: first visit, or whenever asked for.
const welcomeKey = "openswmm.welcome";
function showWelcome() {
  closeMenus();
  renderRecent();
  if (!$("welcome").open) $("welcome").showModal();
}
/**
 * The projects kept in this browser, most recent first (Plan B2: their entries only; a project is read when it is
 * reopened, so none is held in memory).
 */
let recent = [];
/** A choice on the welcome screen is loading a project (an example, files or a kept project). */
let choosing = false;
let opening = null;
/** Nothing else chosen (the welcome closed, Show at startup off): a new project (owner decision). */
function openDefault() {
  if (project) return Promise.resolve();
  return (opening ??= newProject()
    .catch(feedback)
    .finally(() => (opening = null)));
}
/** The welcome's Continue card and "This browser" list, and File → Recent projects when it is open. */
function renderRecent() {
  const last = recent[0];
  $("wcontinue").hidden = !!project || !last; // at startup, before anything is open
  if (last) {
    $("wlastname").textContent = last.name;
    $("wlastnote").textContent = last.results
      ? "Reopen the most recent project kept in this browser, with its last run's results"
      : "Reopen the most recent project kept in this browser";
  }
  const actions = { onOpen: openKept, onRemove: removeKept };
  $("wrecent").replaceChildren(recentList(recent, actions));
  const shown = document.querySelector("#dialog .recent-dialog");
  if (shown && $("dialog").open) shown.replaceChildren(recentList(recent, actions));
}
function refreshRecent() {
  return recentProjects()
    .then((list) => {
      recent = list;
      renderRecent();
    })
    .catch(() => {});
}
/** Reopen a kept project (from the welcome or File → Recent projects). */
async function openKept(id) {
  if (job) return status("Stop the run first: it holds the model.");
  const mine = ++loadId;
  choosing = true; // the welcome closing is not "nothing chosen"
  if ($("welcome").open) $("welcome").close();
  if ($("dialog").open && document.querySelector("#dialog .recent-dialog")) $("dialog").close();
  busy(true);
  try {
    const kept = await reopen(id);
    if (mine !== loadId) return;
    if (!kept?.project) throw new Error("That project is no longer kept in this browser.");
    install(kept.project, kept.run);
  } catch (e) {
    feedback(e);
    if (!project) await openDefault();
  } finally {
    busy(false);
    choosing = false;
    refreshRecent();
  }
}
/** Remove a kept project, after asking (its files and results are deleted from this browser). */
async function removeKept(entry) {
  const open = project?.id === entry.id ? " It stays open until another project is opened, and is kept again when it changes." : "";
  if (!confirm("Remove " + entry.name + " from this browser? Its files and results kept here are deleted; export the project first to keep a copy." + open)) return;
  await forget(entry.id).catch(feedback);
  await refreshRecent();
}
// Leaving the welcome screen at startup without a choice (Continue, Esc) opens the default project.
$("welcome").addEventListener("close", () => {
  if (!project && !choosing) openDefault();
});
$("wcontinue").onclick = () => recent[0] && openKept(recent[0].id);
$("recentbtn").onclick = () => {
  closeMenus();
  const box = document.createElement("div");
  box.className = "recent-dialog";
  box.append(recentList(recent, { onOpen: openKept, onRemove: removeKept }));
  dialog("Recent projects", box);
};
$("welcomebtn").onclick = showWelcome;
$("wclose").onclick = () => $("welcome").close();
$("wstartup").onchange = () => {
  try {
    localStorage.setItem(
      welcomeKey,
      $("wstartup").checked ? "always" : "never",
    );
  } catch {}
};
$("wopen").onclick = () => {
  choosing = !project; // the file picker loads the project; cancelling it opens the default
  $("welcome").close();
  $("open").click();
};
$("input").addEventListener("cancel", () => {
  choosing = false;
  if (!project) openDefault();
});
// A surface study and a coupling start from a model in the workbench.
for (const [id, target] of [
  ["wstudy", "study"],
  ["wattach", "attach"],
])
  $(id).onclick = async () => {
    $("welcome").close();
    await openDefault();
    $(target).click();
  };
for (const card of document.querySelectorAll("#welcome .ex"))
  card.onclick = () => {
    if (job) return;
    const key = card.dataset.example;
    $("example").value = key;
    choosing = true;
    $("welcome").close();
    example(key)
      .then(persist)
      .catch((e) => {
        feedback(e);
        if (!project) openDefault();
      })
      .finally(() => (choosing = false));
  };

// Help and keyboard shortcuts.
function showShortcuts() {
  dialog(
    "Keyboard shortcuts",
    $("shortcuts").content.cloneNode(true),
  );
}
$("help").onclick = showShortcuts;
document.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (e.key === "Enter" && e.shiftKey && !typing) {
    if (!$("run").hidden && !$("run").disabled) {
      e.preventDefault();
      $("run").click();
    }
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "o") {
    if (!$("open").disabled) {
      e.preventDefault();
      $("open").click();
    }
  } else if (e.key === "?" && !typing) {
    e.preventDefault();
    showShortcuts();
  } else if (e.key === " " && !typing && !$("play").disabled) {
    if (document.activeElement?.tagName === "BUTTON") return;
    e.preventDefault();
    $("play").click();
  }
});

if (config.engineVersion) {
  $("engine").textContent = "OpenSWMM engine " + config.engineVersion;
  $("wengine").textContent = config.engineVersion;
}
if ("serviceWorker" in navigator)
  navigator.serviceWorker.ready.then(() => {
    $("offline").hidden = false;
    // The worker adds COOP/COEP to its responses; the page is isolated from the next load on.
    if (config.threads && !crossOriginIsolated)
      $("offline").textContent =
        "● Offline ready · reload for " + (navigator.hardwareConcurrency || 1) + " cores";
  });
if (crossOriginIsolated && config.threads)
  $("backend").textContent = "Local solver · " + (navigator.hardwareConcurrency || 1) + " cores";
// Opt-in until its precision policy is decided: never chosen automatically.
if (crossOriginIsolated && config.webgpu && "gpu" in navigator)
  $("compute").append(new Option("GPU · WebGPU 2D (experimental)", "webgpu"));

$("stop").hidden = true;
// Startup: the welcome screen, and nothing opens until a choice there; Continue (or Esc) reopens the
// project kept in this browser (on a first visit, the Bellinge example). With "Show at startup" off,
// that project reopens at once.
recent = await recentProjects().catch(() => []);
renderRecent();
let welcomePref = null;
try {
  welcomePref = localStorage.getItem(welcomeKey);
} catch {}
$("wstartup").checked = welcomePref !== "never";
if (welcomePref === "never") await openDefault();
else showWelcome();

// ---- Time series plots: what the panel adds, and reading series ----------------------------------
/** The current model's units: its flow units and the unit system they imply. */
function plotUnits() {
  return { unitSystem: ["CMS", "LPS", "MLD"].includes(plotFlowUnits) ? "SI" : "US", flowUnits: plotFlowUnits };
}
function addToPlot(kind, variable) {
  const items = kind === "system" ? [{ kind: "system", id: "" }] : selection.items.filter((i) => i.kind === kind);
  if (!items.length)
    return plotView.note("Select " + { node: "nodes", link: "links", subcatchment: "subcatchments", cell: "a 2D cell" }[kind] + " on the map first.");
  const { refused } = plots.add(items, variable);
  if (refused) plotView.note(refused + " not added: a plot shows at most " + maxSeries + " series.");
}
plots.addEventListener("change", ({ detail }) => detail.kind === "series" && readPlots());
/**
 * Fill in the plotted series that have no values: 2D cells from the frames in memory, network and
 * system series from the run's binary output in a worker. The editing engine is suspended while the
 * worker reads (one engine at a time) and reopened after.
 */
/** What the result styling can show now (in a style form). */
function themeNote() {
  if (!run || !Object.keys(run.files).some((p) => p.endsWith("/model.out"))) return "Run the model to color by a result.";
  return "";
}
/** Read the slices the themed kinds need (one reader at a time, as the plots and profiles do). */
function readThemes() {
  applyThemes();
  const wanted = themeKeys().filter((k) => !themeData.has(k));
  if (!wanted.length || engineBusy()) return;
  const output = run && Object.keys(run.files).find((p) => p.endsWith("/model.out"));
  if (!output) return;
  editor.suspend("Editing resumes when the map has read its results.");
  themeRead = new Worker("./worker.mjs", { type: "module" });
  const fail = (message) => wanted.forEach((k) => themeData.set(k, { error: message }));
  const done = () => {
    themeRead?.terminate();
    themeRead = null;
    readThemes(); // styles changed meanwhile
    readPlots();
    readProfiles();
    resumeEditing();
  };
  themeRead.onerror = (e) => {
    fail(e.message || "the results could not be read");
    done();
  };
  themeRead.onmessage = ({ data }) => {
    if (data.type === "error") fail(data.message);
    else {
      const r = data.result;
      themePollutants = (r.pollutants || []).map(speciesLabel); // H4: "Temperature", not __TEMPERATURE__
      for (const sl of r.slices) themeData.set(sl.key, sl.error ? { error: sl.error } : { seconds: r.seconds, ids: r.ids[sl.kind], values: sl.values, flowUnits: r.flowUnits });
      timeline.loadTimes(r.seconds); // a run without surface frames plays its report times
    }
    done();
  };
  themeRead.postMessage({ type: "result-slices", bytes: run.files[output], requests: wanted.map(themeRequest) });
}
/** The results the themed kinds read, as "kind:variable": each kind's color and size variables (V4e: the size channel reads its own). */
function themeKeys() {
  return [...new Set(resultStyle.themed.flatMap((leaf) => resultStyle.results(leaf).map((v) => resultLeaves[leaf] + ":" + v)))];
}
const themeRequest = (key) => ({ key, kind: key.slice(0, key.indexOf(":")), variable: key.slice(key.indexOf(":") + 1) });
/**
 * A result's values for a leaf's objects at the time bar's time (the last report period not after it; a running
 * model's newest period, O2), with the whole run's [lo, hi] over those objects (cached; a running model's so far);
 * null while it is read, or {error}.
 */
function resultAt(leaf, variable) {
  const key = resultLeaves[leaf] + ":" + variable,
    data = timeline.live ? liveData.get(key) : run ? themeData.get(key) : null,
    ids = view.network?.ids?.[leaf] || [];
  if (!data || !ids.length) return null;
  if (data.error) return { error: data.error };
  const count = data.ids.length,
    at = new Map(data.ids.map((id, k) => [id, k])),
    t = timeline.live ? Infinity : timeline.seconds; // a running model shows its newest period
  let lo = 0,
    hi = data.seconds.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (data.seconds[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const period = lo,
    slots = ids.map((id) => at.get(id) ?? -1),
    values = slots.map((k) => (k < 0 ? NaN : data.values[period * count + k]));
  const rangeKey = leaf + "|" + key;
  if (!themeRange.has(rangeKey)) {
    let a = Infinity,
      b = -Infinity;
    for (let p = 0; p < data.seconds.length; p++)
      for (const k of slots)
        if (k >= 0) {
          const v = data.values[p * count + k];
          if (v < a) a = v;
          if (v > b) b = v;
        }
    themeRange.set(rangeKey, a <= b ? [a, b] : [0, 1]);
  }
  return { values, run: themeRange.get(rangeKey), flowUnits: data.flowUnits };
}
/**
 * A node or link kind's sizes by its size channel (V4e, the desktop's Size tab): a result at the time
 * bar's time or a model attribute, over the whole run (all objects, for an attribute), this time or a
 * custom range; markers by area, links by width. Null when the kind is not sized or its values are read.
 */
function sizesOf(leaf, st) {
  if (!st.size || resultLeaves[leaf] === "subcatchment") return null;
  let values, whole;
  if (st.sizeBy.startsWith("attr:")) {
    const d = attrData.get(leaf + "|" + st.sizeBy.slice(5).toLowerCase());
    if (!d?.values) return null;
    values = d.values.map((v) => (typeof v === "number" ? v : NaN));
  } else {
    const r = resultAt(leaf, st.sizeBy);
    if (!r || r.error) return null;
    [values, whole] = [r.values, r.run];
  }
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return values.map(() => null);
  const [lo, hi] = st.sizeRange === "custom" ? [st.sizeLo, st.sizeHi] : st.sizeRange === "run" && whole ? whole : [Math.min(...finite), Math.max(...finite)];
  const area = resultLeaves[leaf] === "node";
  return values.map((v) => sizePixels(st, v, lo, hi, area));
}
/** The themed kinds' colors and sizes, and legends, at the time bar's time. */
function applyThemes() {
  const themes = {};
  for (const leaf of Object.keys(resultLeaves)) {
    const st = resultStyle.of(leaf),
      ids = view.network?.ids?.[leaf] || [];
    let colors = null,
      legend = null;
    if (["attribute", "categorized", "rules"].includes(st.mode)) {
      const t = ids.length ? attributeTheme(leaf, st, ids) : null;
      [colors, legend] = [t?.colors || null, t?.legend || null];
    } else if (st.mode === "graduated") {
      const r = resultAt(leaf, st.variable);
      if (r?.error) legend = { error: r.error };
      else if (r) {
        const c = classify(st, r.values, r.run);
        colors = r.values.map(c.color);
        const kind = resultLeaves[leaf],
          def = resultVariables[kind].find(([v]) => v === st.variable),
          si = /^(CMS|LPS|MLD)$/.test(r.flowUnits) ? "SI" : "US";
        const unit = def?.[2] ? catalog.unitLabel(def[2], si, r.flowUnits) || "" : "";
        legend = { title: def ? def[1] : themePollutants[Number(st.variable.split(":")[1])] || st.variable, unit, classes: c.colors.map((color, i) => ({ color, from: c.breaks[i], to: c.breaks[i + 1] })) };
      }
    }
    // The size channel sizes the kind whatever colors it (a single symbol too), as the desktop's.
    const sizes = ids.length ? sizesOf(leaf, st) : null;
    if (colors || sizes) themes[leaf] = { colors, sizes };
    setThemeLegend(leaf, legend);
  }
  view.setResultThemes(themes);
}
resultStyle.addEventListener("change", () => {
  if (job && jobType === "run") job.postMessage({ type: "live", live1d: themeKeys().map(themeRequest) });
  readThemes();
  readAttributes(); // V4c
});
// ---- Model attributes on the map (V4c): kinds graduated, categorized or ruled by the model's attributes.
const attrFields = new Map(); // leaf → the attributes its objects have ([{name, label, type, unit}])
const attrData = new Map(); // "leaf|name" (lower case) → {values aligned with the map's objects, field} or {error}
let attrToken = 0,
  attrQueued = false;
/** The model or the map's objects changed: the attribute colors are read again (once per tick). */
function attributesChanged() {
  if (attrQueued) return;
  attrQueued = true;
  queueMicrotask(() => {
    attrQueued = false;
    attrFields.clear();
    attrData.clear();
    readAttributes();
  });
}
/** The attributes a leaf's style reads (lower case). */
function attributeNames(leaf) {
  const st = resultStyle.of(leaf);
  const names = st.mode === "rules" ? ruleFields(st) : ["attribute", "categorized"].includes(st.mode) && st.field ? [st.field.toLowerCase()] : [];
  // V4e: the size channel's attribute.
  if (st.size && st.sizeBy.startsWith("attr:") && !names.includes(st.sizeBy.slice(5).toLowerCase())) names.push(st.sizeBy.slice(5).toLowerCase());
  return names;
}
/** Read the attribute values the attribute-colored kinds need from the editing session; a closed session is retried when it reopens. */
async function readAttributes() {
  const token = ++attrToken;
  // No kind colored by an attribute: nothing to read or redraw (a result theme redraws on its own).
  if (!resultStyle.attributed.length) return;
  applyThemes();
  const wanted = resultStyle.attributed.flatMap((leaf) => attributeNames(leaf).filter((name) => !attrData.has(leaf + "|" + name)).map((name) => [leaf, name]));
  if (!wanted.length) return;
  try {
    for (const [leaf, name] of wanted) {
      if (!attrFields.has(leaf)) attrFields.set(leaf, await editor.call("attributeFields", leaf));
      const field = attrFields.get(leaf).find((f) => f.name.toLowerCase() === name),
        ids = view.network?.ids?.[leaf] || [];
      if (token !== attrToken) return;
      // A field the kind does not have is NULL for every object (a rule says so in the legend).
      attrData.set(leaf + "|" + name, field ? { values: await editor.call("attributeValues", leaf, field.name, ids), field } : { values: ids.map(() => null), field: null });
    }
  } catch (e) {
    if (!editor.worker) return; // suspended while results are read: onModel reads again when it reopens
    for (const [leaf, name] of wanted) if (!attrData.has(leaf + "|" + name)) attrData.set(leaf + "|" + name, { error: e.message || String(e) });
  }
  if (token === attrToken) applyThemes();
}
/** A kind colored by a model attribute (V4c): its colors (and sizes) and legend, or null while its values are read. */
function attributeTheme(leaf, st, ids) {
  if (st.mode === "rules") {
    const names = ruleFields(st),
      data = names.map((n) => attrData.get(leaf + "|" + n));
    if (data.some((d) => !d)) return null;
    const failed = data.find((d) => d.error);
    if (failed) return { legend: { error: failed.error, what: "Attributes" } };
    const by = new Map(names.map((n, k) => [n, data[k].values]));
    const r = ruleColors(st, ids.length, (i, name) => by.get(name)?.[i] ?? null);
    const missing = names.filter((n, k) => !data[k].field);
    return {
      colors: r.colors,
      legend: {
        title: "Rules" + (missing.length ? " (no attribute " + missing.join(", ") + ")" : ""),
        unit: "",
        classes: [...st.rules.map((rule, k) => ({ color: rule.color, label: (rule.label || rule.expr || "Every object") + (r.errors[k] ? " — not read: " + r.errors[k] : "") })), ...(st.other ? [{ color: st.other, label: "Everything else" }] : [])],
      },
    };
  }
  const d = st.field && attrData.get(leaf + "|" + st.field.toLowerCase());
  if (!d) return null;
  if (d.error) return { legend: { error: d.error, what: "Attributes" } };
  const title = d.field?.label || st.field;
  if (st.mode === "categorized")
    return { colors: categorize(st, d.values), legend: { title, unit: "", classes: [...st.categories.map((c) => ({ color: c.color, label: c.label || c.value || "(empty)" })), ...(st.other ? [{ color: st.other, label: "All other values" }] : [])] } };
  // Graduated by a numeric attribute: the range is the kind's own (or custom).
  const values = d.values.map((v) => (typeof v === "number" ? v : NaN)),
    finite = values.filter(Number.isFinite);
  const c = classify({ ...st, range: st.range === "custom" ? "custom" : "frame" }, values, finite.length ? [Math.min(...finite), Math.max(...finite)] : [0, 1]);
  return {
    colors: values.map(c.color),
    legend: { title, unit: d.field?.unit || "", classes: c.colors.map((color, i) => ({ color, from: c.breaks[i], to: c.breaks[i + 1] })) },
  };
}
function readPlots() {
  const missing = plots.series.filter((s) => !plots.data.has(s.key));
  if (!missing.length) return;
  const frames = run?.frames || [];
  for (const s of missing.filter((s) => s.kind === "cell")) {
    const i = +s.id;
    if (frames.length < 2) plots.setData(s.key, { error: "run a model with a 2D surface first" });
    else
      plots.setData(s.key, {
        seconds: frames.map((f) => f.seconds),
        values: frames.map((f) => (s.variable === "depth" ? f.depth[i] : Math.hypot(f.u[i], f.v[i]))),
      });
  }
  const network = missing.filter((s) => s.kind !== "cell");
  if (!network.length || engineBusy()) return; // a run or reader owns the engine: it reads after them
  const output = run && Object.keys(run.files).find((p) => p.endsWith("/model.out"));
  if (!output) {
    for (const s of network) plots.setData(s.key, { error: "run the model first" });
    return;
  }
  editor.suspend("Editing resumes when the plot has read its series.");
  plotRead = new Worker("./worker.mjs", { type: "module" });
  const fail = (message) => {
    for (const s of network) plots.setData(s.key, { error: message });
  };
  const done = () => {
    plotRead?.terminate();
    plotRead = null;
    readPlots(); // series added meanwhile
    readThemes();
    readProfiles();
    resumeEditing();
  };
  plotRead.onerror = (e) => {
    fail(e.message || "the series could not be read");
    done();
  };
  plotRead.onmessage = ({ data }) => {
    if (data.type === "error") fail(data.message);
    else {
      for (const r of data.result.series)
        plots.setData(r.key, r.error ? { error: r.error } : { seconds: data.result.seconds, values: r.values });
    }
    done();
  };
  plotRead.postMessage({
    type: "plot-series",
    bytes: run.files[output],
    requests: network.map(({ key, kind, id, variable }) => ({ key, kind, id, variable })),
  });
}
