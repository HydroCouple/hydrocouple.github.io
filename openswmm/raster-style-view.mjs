/**
 * A raster layer's style (interaction phase R0), as the desktop's "Raster / DEM" style subject for one
 * band: which band, the color ramp (the mesh's elevation ramps), inverted or not, and the value range
 * the ramp spans (the band's range to start; Reset returns to it). RGB and palette rasters keep their
 * own colors. The view only gathers the style; the app redraws.
 */
import { elevationRamps } from "./symbol-style.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control) => el("label", { className: "prop" }, el("span", { textContent: label }), control);

/**
 * @param {object} o
 * @param {object} o.raster rasters.mjs openRaster()
 * @param {{band: number, ramp: string, invert: boolean, min: number, max: number}} o.style
 * @param {(style) => void} o.onApply
 * @param {() => void} o.onClose
 */
export function rasterStyleView({ raster, style, onApply, onClose }) {
  const facts = el("p", {
    className: "hint",
    textContent: raster.width + " × " + raster.height + " cells of " + +Math.abs(raster.resolution[0]).toPrecision(6) + " × " + +Math.abs(raster.resolution[1]).toPrecision(6) + ", EPSG:" + raster.epsg + ", " + raster.bands.length + " band" + (raster.bands.length === 1 ? "" : "s") + (raster.nodata !== null ? ", no data " + raster.nodata : "") + ".",
  });
  const status = el("p", { className: "hint", role: "status" });
  const apply = el("button", { type: "button", className: "primary", textContent: "Apply" }),
    close = el("button", { type: "button", textContent: "Close" });
  close.onclick = onClose;
  if (raster.kind !== "single") {
    return el("div", { className: "record-editor raster-style" }, facts, el("p", { className: "hint", textContent: raster.kind === "rgb" ? "An RGB raster is drawn in its own colors." : "A palette raster is drawn in its palette's colors." }), el("div", { className: "actions end" }, close));
  }
  const band = el("select", { ariaLabel: "Band" });
  raster.bands.forEach((_, b) => band.add(new Option("Band " + (b + 1), b)));
  band.value = String(style.band);
  const ramp = el("select", { ariaLabel: "Color ramp" });
  for (const [k, label] of Object.entries(elevationRamps)) ramp.add(new Option(label, k));
  ramp.value = style.ramp;
  const invert = el("input", { type: "checkbox", checked: style.invert, ariaLabel: "Invert the ramp" });
  const min = el("input", { type: "number", step: "any", value: style.min, ariaLabel: "Minimum" }),
    max = el("input", { type: "number", step: "any", value: style.max, ariaLabel: "Maximum" });
  const reset = el("button", { type: "button", textContent: "Reset range" });
  const range = () => raster.stats[Number(band.value)];
  reset.onclick = () => {
    [min.value, max.value] = [range().min, range().max];
  };
  band.onchange = reset.onclick;
  apply.onclick = () => {
    const lo = Number(min.value),
      hi = Number(max.value);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi) return void (status.textContent = "The minimum must be below the maximum.");
    status.textContent = "";
    onApply({ band: Number(band.value), ramp: ramp.value, invert: invert.checked, min: lo, max: hi });
  };
  return el(
    "div",
    { className: "record-editor raster-style" },
    facts,
    raster.bands.length > 1 ? row("Band", band) : "",
    row("Color ramp", ramp),
    el("label", { className: "check" }, invert, el("span", { textContent: "Invert the ramp" })),
    row("Minimum", min),
    row("Maximum", max),
    el("div", { className: "actions" }, reset),
    status,
    el("div", { className: "actions end" }, close, apply),
  );
}
