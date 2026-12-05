/**
 * Layers panel (view): the layer tree as the desktop GUI shows it, built once from the LayerTree model
 * (layers.mjs) and updated from its `change` events. Checkboxes, the move buttons and the opacity
 * sliders send their changes to the model; nothing here draws the map.
 */
import { symbolDefaults, styledLeaves, markerPoints, elevationColor } from "./symbol-style.mjs";
import { rgbOf } from "./streak-style.mjs";
import { boundaryStyles } from "./mesh-edges.mjs";
import { resultLeaves } from "./result-style.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const svgNS = "http://www.w3.org/2000/svg";
const rgba = (hex, a) => "rgba(" + rgbOf(hex).join(",") + "," + a + ")";
/**
 * A 14 px swatch: the kind's marker, line or area symbol `s` (symbol-style.mjs; the desktop's by
 * default); CSS swatches for the surface rows, the mesh ones tinted by their symbol.
 */
export function swatch(leaf, s = symbolDefaults[leaf]) {
  const css = leaf.startsWith("bm-") ? "map" : leaf.startsWith("ras-") ? "raster" : { depth: "ramp", streaks: "streak", meshfill: "meshfill", edges: "mesh", boundaries: "boundary", gwsources: "gwsource", stations: "station", basemap: "map", buildings: "buildings", labels: "label" }[leaf];
  if (css) {
    const sw = el("span", { className: "sw " + css, ariaHidden: "true" }); // decoration: not part of a row's name
    if (leaf === "meshfill" && s)
      sw.style.background = s.mode === "elevation" ? "linear-gradient(to right, " + [0, 0.25, 0.5, 0.75, 1].map((f) => elevationColor(s.ramp, f, s.invert)).join(", ") + ")" : rgba(s.color, Math.max(0.18, s.opacity));
    if (leaf === "edges" && s) sw.style.background = "repeating-linear-gradient(45deg, transparent 0 3px, " + rgba(s.color, Math.max(0.5, s.opacity)) + " 3px 4px)";
    return sw;
  }
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("class", "sw");
  svg.setAttribute("aria-hidden", "true");
  const shape = (name, attrs) => {
    const node = document.createElementNS(svgNS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };
  if (s.color) shape("path", { d: "M1 7h12", stroke: s.color, "stroke-width": Math.min(5, Math.max(1.5, s.width)) });
  else if (s.outline && !s.shape) shape("rect", { x: 1.5, y: 2.5, width: 11, height: 9, fill: s.fill, "fill-opacity": s.fillOpacity, stroke: s.outline, "stroke-width": Math.min(2, s.outlineWidth) });
  else {
    const r = Math.min(6, s.size / 2),
      pts = markerPoints(s.shape, r),
      common = { fill: s.fill, stroke: s.outline, "stroke-width": Math.min(2, s.outlineWidth) };
    if (!pts) shape("circle", { cx: 7, cy: 7, r, ...common });
    else shape("path", { d: "M" + pts.map(([x, y]) => (7 + x).toFixed(2) + " " + (7 + y).toFixed(2)).join("L") + "Z", ...common });
  }
  return svg;
}

/**
 * @param {HTMLElement} root the container (emptied)
 * @param {import("./layers.mjs").LayerTree} layers
 */
/**
 * @param {{onStyle?: (leaf: string) => void, onAddBasemap?: () => void, symbols?: import("./symbol-style.mjs").SymbolStyle}} [o]
 * `onStyle` opens a layer's style (water depth, flow streaks, a SWMM kind's or the mesh's symbol);
 * `onAddBasemap` opens the basemap picker; the swatches follow `symbols`
 */
export function layersPanel(root, layers, { onStyle, onAddBasemap, onObservations, onRasterStyle, onBurnRaster, onRemoveRaster, onRemoveFeatures, onDrawFeatures, onEditShapes, drawnFeatures, symbols } = {}) {
  const checks = new Map(), // id → checkbox (leaves, groups, categories)
    rows = new Map(), // leaf → row element
    groupBoxes = new Map(), // group id → element
    sections = new Map(), // category id → section
    moves = new Map(), // category id → [up, down]
    counts = new Map(), // leaf → count element
    sliders = new Map();
  const checkbox = (id, extra = {}) => {
    const box = el("input", { type: "checkbox", ...extra });
    box.onchange = () => layers.setVisible(id, box.checked);
    checks.set(id, box);
    return box;
  };
  let note, scale, legendRow, ramp, classes, bmRows, rasterRows, featureRows, streakLegend, streakRamp, streakScale, boundaryLegend;
  const resultLegends = new Map(); // V4b: a network kind's classes when it is colored by a result
  const swatches = new Map(); // styled leaf → its swatch
  const swatchOf = (leaf) => {
    if (leaf.startsWith("fl-")) {
      // A feature layer's own categorical color (F0).
      const sw = el("span", { className: "sw feature", ariaHidden: "true" });
      sw.style.background = "var(--series-" + ((layers.featureRow(leaf)?.slot ?? 0) + 1) + ")";
      return sw;
    }
    const sw = swatch(leaf, styledLeaves.includes(leaf) && symbols ? symbols.of(leaf) : undefined);
    if (styledLeaves.includes(leaf)) swatches.set(leaf, sw);
    return sw;
  };
  symbols?.addEventListener("change", ({ detail }) => {
    const old = swatches.get(detail.leaf);
    if (old) old.replaceWith(swatchOf(detail.leaf));
  });
  /** One leaf's row (and, for some leaves, what follows it) appended to `host`. */
  function leafRow(leaf, host, nested) {
    const count = el("small", { className: "layer-count" });
    counts.set(leaf, count);
    const row = el(
      "div",
      { className: "layer-row" + (nested ? " nested" : "") },
      el("label", { className: "check" }, checkbox(leaf, leaf === "basemap" ? { id: "basemap" } : {}), swatchOf(leaf), el("span", { textContent: layers.label(leaf) })),
      count,
    );
    rows.set(leaf, row);
    host.append(row);
    if ((leaf === "depth" || leaf === "streaks" || styledLeaves.includes(leaf)) && onStyle) {
      // An icon (the row has a name, a count and this): the name says what it styles.
      const style = el("button", { type: "button", className: "tb icon ghost layer-style", ariaLabel: layers.label(leaf) + " style", title: "Style…" });
      style.innerHTML = '<svg aria-hidden="true"><use href="#i-sliders" /></svg>';
      style.onclick = () => onStyle(leaf);
      row.append(style);
    }
    if (leaf === "stations" && onObservations) {
      // The desktop's "View observations…": the collections' series, samples and chart.
      const browse = el("button", { type: "button", className: "tb icon ghost layer-style", ariaLabel: "View observations", title: "View observations…" });
      browse.innerHTML = '<svg aria-hidden="true"><use href="#i-table" /></svg>';
      browse.onclick = () => onObservations();
      row.append(browse);
    }
    if (leaf === "streaks") {
      // Colored by speed: the ramp and its range.
      streakRamp = el("span", { className: "ramp" });
      streakScale = el("span", { className: "scale" });
      streakLegend = el("div", { className: "layer-legend" }, streakRamp, streakScale);
      host.append(streakLegend);
    }
    if (leaf in resultLeaves) {
      const box = el("div", { className: "layer-legend result-legend", hidden: true });
      resultLegends.set(leaf, box);
      host.append(box);
    }
    if (leaf === "boundaries") {
      // The boundary types' colors (mesh-edges.mjs); a series-driven stage or flow is dashed.
      boundaryLegend = el(
        "ul",
        { className: "boundary-key", ariaLabel: "Boundary condition types" }, // its own class: the depth classes are counted by theirs
        ...["NORMAL_FLOW", "STAGE", "FLOW", "RATING_CURVE", "WALL"].map((t) => {
          const sw = el("span", { className: "sw line" });
          sw.style.background = boundaryStyles[t].color;
          return el("li", {}, sw, el("span", { textContent: boundaryStyles[t].label }));
        }),
        el("li", { className: "hint" }, el("span", { textContent: "Dashed: from a time series" })),
      );
      host.append(el("div", { className: "layer-legend" }, boundaryLegend));
    }
    if (leaf === "depth") {
      scale = el("span", { id: "scale" });
      ramp = el("span", { className: "ramp" });
      classes = el("ul", { className: "layer-classes", ariaLabel: "Water depth classes" });
      legendRow = el("div", { className: "layer-legend" }, ramp, classes, scale);
      host.append(legendRow);
    }
    if (leaf.startsWith("fl-")) {
      // A feature layer (F0): remove; one drawn on the map (B4): draw more into it, and edit its shapes (C2).
      if (drawnFeatures?.(leaf)) {
        const d = el("button", { type: "button", className: "tb icon ghost layer-style", ariaLabel: "Draw in " + layers.label(leaf), title: "Draw in " + layers.label(leaf) });
        d.innerHTML = '<svg aria-hidden="true"><use href="#i-edit" /></svg>';
        d.onclick = () => onDrawFeatures?.(leaf);
        const v = el("button", { type: "button", className: "tb icon ghost layer-style", ariaLabel: "Edit shapes in " + layers.label(leaf), title: "Edit shapes in " + layers.label(leaf) });
        v.innerHTML = '<svg aria-hidden="true"><use href="#i-vertex" /></svg>';
        v.onclick = () => onEditShapes?.(leaf);
        row.append(d, v);
      }
      const t = el("button", { type: "button", className: "tb icon ghost layer-style", ariaLabel: "Remove " + layers.label(leaf), title: "Remove " + layers.label(leaf) });
      t.innerHTML = '<svg aria-hidden="true"><use href="#i-close" /></svg>';
      t.onclick = () => onRemoveFeatures?.(leaf);
      row.append(t);
    }
    if (leaf.startsWith("ras-")) {
      // A raster layer (R0): its style (band, ramp, range), channels burned into a copy of it, and remove.
      const name = layers.label(leaf);
      for (const [label, icon, onclick] of [
        [name + " style", "i-sliders", () => onRasterStyle?.(leaf)],
        ["Burn channels into " + name, "i-terrain", () => onBurnRaster?.(leaf)],
        ["Remove " + name, "i-close", () => onRemoveRaster?.(leaf)],
      ]) {
        const t = el("button", { type: "button", className: "tb icon ghost layer-style", ariaLabel: label, title: label });
        t.innerHTML = '<svg aria-hidden="true"><use href="#' + icon + '" /></svg>';
        t.onclick = onclick;
        row.append(t);
      }
    }
    if (leaf.startsWith("bm-")) {
      // A stacked raster basemap: its order among the rasters, its own opacity, remove.
      const name = layers.label(leaf),
        b = layers.basemapRow(leaf);
      const tool = (label, icon, onclick, cls = "") => {
        const t = el("button", { type: "button", className: "tb icon ghost " + cls, ariaLabel: label, title: label });
        t.innerHTML = '<svg aria-hidden="true"><use href="#' + icon + '" /></svg>';
        t.onclick = onclick;
        return t;
      };
      const up = tool("Move " + name + " up", "i-chevron", () => layers.moveBasemap(leaf, -1), "layer-move up"),
        down = tool("Move " + name + " down", "i-chevron", () => layers.moveBasemap(leaf, 1), "layer-move");
      up.disabled = !layers.canMoveBasemap(leaf, -1);
      down.disabled = !layers.canMoveBasemap(leaf, 1);
      const opacity = el("input", { type: "range", min: 0, max: 100, step: 5, value: Math.round(b.opacity * 100), ariaLabel: name + " opacity" });
      opacity.oninput = () => layers.setBasemapOpacity(leaf, opacity.value / 100);
      host.append(el("div", { className: "layer-bm" }, up, down, opacity, tool("Remove " + name, "i-close", () => layers.removeBasemap(leaf))));
    }
  }
  for (const cat of layers.categories()) {
    const head = el(
      "div",
      { className: "layer-head" },
      el("label", { className: "check" }, checkbox(cat.id), el("b", { textContent: cat.label })),
    );
    if (!cat.fixed) {
      const button = (delta, text) => {
        const b = el("button", { type: "button", className: "tb icon ghost layer-move" + (delta < 0 ? " up" : "") });
        b.setAttribute("aria-label", "Move " + cat.label + " " + text);
        b.innerHTML = '<svg aria-hidden="true"><use href="#i-chevron" /></svg>';
        b.onclick = () => layers.move(cat.id, delta);
        return b;
      };
      const up = button(-1, "up"),
        down = button(1, "down");
      moves.set(cat.id, [up, down]);
      head.append(el("span", { className: "spacer" }), up, down);
    }
    const section = el("section", { className: "sect layer-cat" }, head);
    section.dataset.cat = cat.id;
    for (const group of cat.groups) {
      const box = el("div", { className: "layer-group" });
      if (group.label)
        box.append(
          el("label", { className: "check layer-sub" }, checkbox(group.id), el("span", { textContent: group.label })),
        );
      if (cat.id === "features") {
        // Feature layer rows are rebuilt when layers come and go.
        featureRows = el("div", { className: "layer-bmrows" });
        box.append(featureRows);
        for (const leaf of layers.leaves("features")) leafRow(leaf, featureRows, false);
      } else if (cat.id === "rasters") {
        // Raster rows are rebuilt when rasters come and go.
        rasterRows = el("div", { className: "layer-bmrows" });
        box.append(rasterRows);
        for (const leaf of layers.leaves("rasters")) leafRow(leaf, rasterRows, false);
      } else if (cat.id === "basemaps") {
        // The basemap stack is rebuilt when it changes (rows come and go); what follows it stays.
        bmRows = el("div", { className: "layer-bmrows" });
        box.append(bmRows);
        for (const leaf of layers.leaves("basemaps")) leafRow(leaf, bmRows, false);
        const add = el("button", { type: "button", className: "tb ghost wide", id: "addbasemap" });
        add.innerHTML = '<svg aria-hidden="true"><use href="#i-plus" /></svg>Add basemap…';
        add.onclick = () => onAddBasemap?.();
        note = el("small", { id: "mapstatus" });
        const locate = el("button", { type: "button", id: "locate", className: "tb ghost wide" });
        locate.innerHTML = '<svg aria-hidden="true"><use href="#i-pin" /></svg>Set map reference';
        box.append(add, note, locate);
      } else for (const leaf of group.rows) leafRow(leaf, box, !!group.label);
      if (group.id) groupBoxes.set(group.id, box);
      section.append(box);
    }
    const slider = el("input", { type: "range", min: 0, max: 100, step: 5, value: 100 });
    slider.setAttribute("aria-label", cat.label + " opacity");
    slider.oninput = () => layers.setOpacity(cat.id, slider.value / 100);
    sliders.set(cat.id, slider);
    section.append(el("label", { className: "layer-opacity" }, el("span", { textContent: "Opacity" }), slider));
    sections.set(cat.id, section);
  }
  root.replaceChildren(...sections.values());

  const fmt = (n) => n.toLocaleString();
  function update() {
    root.append(...layers.order.map((id) => sections.get(id))); // tree order
    for (const cat of layers.categories()) {
      sections.get(cat.id).hidden = !layers.present(cat.id);
      const [up, down] = moves.get(cat.id) || [];
      if (up) {
        up.disabled = !layers.canMove(cat.id, -1);
        down.disabled = !layers.canMove(cat.id, 1);
      }
      sliders.get(cat.id).value = Math.round(layers.opacity(cat.id) * 100);
      for (const group of cat.groups) if (group.id) groupBoxes.get(group.id).hidden = !layers.present(group.id);
    }
    for (const [id, box] of checks) {
      if (rows.has(id)) {
        rows.get(id).hidden = !layers.present(id);
        box.checked = !!layers.on[id];
        box.indeterminate = false;
        box.disabled = !layers.enabled(id);
        const n = layers.count(id);
        counts.get(id).textContent = n === null ? "" : fmt(n);
      } else {
        const s = layers.state(id);
        box.checked = s === "on";
        box.indeterminate = s === "mixed";
      }
    }
    note.textContent = layers.note("basemap");
    if (boundaryLegend) boundaryLegend.parentElement.hidden = !layers.visible("boundaries");
    for (const [leaf, box] of resultLegends) {
      const legend = layers.legend(leaf);
      box.hidden = !legend || !layers.visible(leaf);
      if (!legend) continue;
      const v = (x) => String(+x.toPrecision(3));
      box.replaceChildren(
        legend.error
          ? el("p", { className: "hint", textContent: (legend.what || "Results") + " not read: " + legend.error })
          : el(
              "ul",
              { className: "result-classes", ariaLabel: layers.label(leaf) + " " + legend.title + " classes" },
              el("li", { className: "hint" }, el("span", { textContent: legend.title + (legend.unit ? " (" + legend.unit + ")" : "") })),
              ...legend.classes.map((k) => {
                const sw = el("span", { className: "sw" });
                sw.style.background = k.color;
                return el("li", {}, sw, el("span", { textContent: k.label ?? v(k.from) + " – " + v(k.to) })); // a category or rule by its label (V4c)
              }),
            ),
      );
    }
    const sl = layers.legend("streaks");
    if (streakLegend) {
      streakLegend.hidden = !layers.visible("streaks") || !sl?.ramp;
      if (sl?.ramp) {
        streakRamp.style.background = "linear-gradient(to right, " + sl.ramp.join(", ") + ")";
        streakScale.textContent = "0 — " + String(+sl.max.toPrecision(3)) + " " + sl.unit;
      }
      const sw = rows.get("streaks")?.querySelector(".sw");
      if (sw) sw.style.background = sl?.color || "";
    }
    const legend = layers.legend("depth");
    legendRow.hidden = !layers.visible("depth") || !legend;
    if (legend) {
      const v = (x) => String(+x.toPrecision(3));
      // Classes: a swatch and its range each; a continuous ramp: the gradient and its range; or a note
      // that no water is deeper than the threshold.
      ramp.hidden = !!legend.classes || !!legend.empty;
      if (legend.ramp) ramp.style.background = "linear-gradient(to right, " + legend.ramp.join(", ") + ")";
      classes.replaceChildren(
        ...(legend.classes || []).map((k) => {
          const sw = el("span", { className: "sw" });
          sw.style.background = k.color;
          return el("li", {}, sw, el("span", { textContent: v(k.from) + (k.last ? "+" : " – " + v(k.to)) + " " + legend.unit }));
        }),
      );
      scale.hidden = !!legend.classes;
      scale.textContent = legend.empty ? "No water deeper than " + v(legend.min) + " " + legend.unit : v(legend.min) + " — " + v(legend.max) + " " + legend.unit;
    }
  }
  layers.addEventListener("change", ({ detail }) => {
    if (detail.kind === "features") {
      for (const leaf of [...rows.keys()]) if (leaf.startsWith("fl-")) [rows, checks, counts].forEach((m) => m.delete(leaf));
      featureRows.replaceChildren();
      for (const leaf of layers.leaves("features")) leafRow(leaf, featureRows, false);
    }
    if (detail.kind === "rasters") {
      for (const leaf of [...rows.keys()]) if (leaf.startsWith("ras-")) [rows, checks, counts].forEach((m) => m.delete(leaf));
      rasterRows.replaceChildren();
      for (const leaf of layers.leaves("rasters")) leafRow(leaf, rasterRows, false);
    }
    if (detail.kind === "basemaps") {
      for (const leaf of [...rows.keys()]) if (leaf === "buildings" || leaf === "basemap" || leaf.startsWith("bm-")) [rows, checks, counts].forEach((m) => m.delete(leaf));
      bmRows.replaceChildren();
      for (const leaf of layers.leaves("basemaps")) leafRow(leaf, bmRows, false);
    }
    update();
  });
  update();
}
