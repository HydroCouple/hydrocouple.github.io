/**
 * The Burn channels dialog (a raster layer's action), as the desktop's channel burn-in for a DEM: the band, the conduits
 * (every open one, or a list of IDs), the forced half width (the section replaces the terrain within it; beyond it the
 * burn only lowers), the maximum incision (0: unbounded), and the DEM's vertical unit with its Z factor (as Generate
 * mesh's Sources). Lengths are in the project's length unit. The view only gathers the options and shows the report
 * with download links; the editor builds the profiles, the mesh worker burns, the app adds the layer.
 */
import { dtmZFactor } from "./mesh-generate.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const row = (label, control, unit = "") => el("label", { className: "prop" }, el("span", { textContent: label + (unit ? " (" + unit + ")" : "") }), control);
const num = (value, attrs = {}) => el("input", { type: "number", step: "any", value: value ? String(+Number(value).toPrecision(10)) : "", ...attrs });
const select = (pairs, value, ariaLabel) => {
  const s = el("select", { ariaLabel });
  for (const [v, text] of pairs) s.add(new Option(text, v));
  s.value = value;
  return s;
};

/**
 * @param {object} o
 * @param {{name: string, bands: number, epsg: number}} o.raster the raster layer
 * @param {{band, selection: {mode, conduitIds}, forceHalfWidth, maxIncision, demUnit, zFactor}} o.options the starting
 *   options (zFactor 0: automatic)
 * @param {string} o.unit the project's length unit label ("ft" or "m")
 * @param {number|null} o.zMetersPerUnit the unit the burned heights are taken in (null: unknown)
 * @param {string} o.note where the model's coordinates sit, or why the burn is unavailable (o.blocked)
 * @param {boolean} o.blocked Burn is unavailable
 * @param {(options, status: (text) => void) => Promise<{summary?, lines: string[], error?, downloads?: {name, blob}[]}>} o.onBurn
 * @param {() => void} o.onCancel stop a running burn
 * @param {() => void} o.onClose
 */
export function burnView({ raster, options, unit, zMetersPerUnit, note, blocked, onBurn, onCancel, onClose }) {
  const o = structuredClone(options);
  const facts = el("p", { className: "hint", textContent: raster.name + ": EPSG:" + raster.epsg + ", " + raster.bands + " band" + (raster.bands === 1 ? "" : "s") + ". The burned copy is added to the project as a new raster layer; this one is left as it is." });
  const band = select(
    Array.from({ length: raster.bands }, (_, i) => [String(i + 1), String(i + 1)]),
    String(Math.min(o.band || 1, raster.bands)),
    "Band",
  );
  const mode = select(
      [
        ["allOpen", "All open conduits"],
        ["explicitList", "Listed conduits"],
      ],
      o.selection.mode,
      "Conduits",
    ),
    ids = el("input", { type: "text", value: (o.selection.conduitIds || []).join(", "), ariaLabel: "Conduit IDs", placeholder: "IDs separated by commas or spaces" });
  const halfWidth = num(o.forceHalfWidth, { min: "0", ariaLabel: "Forced half width" }),
    incision = num(o.maxIncision, { min: "0", ariaLabel: "Maximum incision", placeholder: "Unbounded" });
  const demUnit = select(
      [
        ["m", "Meters (m)"],
        ["ft", "Feet (ft)"],
      ],
      o.demUnit,
      "DEM vertical unit",
    ),
    zFactor = num(o.zFactor, { min: "0", ariaLabel: "Z conversion factor" });
  const sync = () => {
    ids.disabled = mode.value !== "explicitList";
    zFactor.placeholder = "Automatic: ×" + +dtmZFactor(demUnit.value, 0, zMetersPerUnit ?? 1).toPrecision(6);
  };
  mode.onchange = demUnit.onchange = sync;
  sync();
  const value = (input) => (input.value.trim() === "" ? 0 : Number(input.value));
  /** The dialog's options. */
  const read = () => ({
    band: Number(band.value) || 1,
    selection: { mode: mode.value, conduitIds: ids.value.split(/[,;\s]+/).filter(Boolean) },
    forceHalfWidth: value(halfWidth),
    maxIncision: value(incision),
    demUnit: demUnit.value,
    zFactor: value(zFactor),
  });
  const status = el("p", { className: "hint mesh-status", role: "status", textContent: note || "" }),
    report = el("div", { className: "mesh-report" });
  const burn = el("button", { type: "button", className: "tb primary", textContent: "Burn", disabled: !!blocked }),
    cancel = el("button", { type: "button", className: "tb ghost", textContent: "Cancel burn", hidden: true }),
    close = el("button", { type: "button", className: "tb ghost", textContent: "Close" });
  let urls = [];
  const revoke = () => {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
  };
  const running = (on) => {
    burn.disabled = on || !!blocked;
    cancel.hidden = !on;
    close.disabled = on;
  };
  burn.onclick = async () => {
    const opts = read();
    if (!(opts.forceHalfWidth >= 0) || !(opts.maxIncision >= 0) || !(opts.zFactor >= 0)) return void (status.textContent = "The half width, incision and Z factor cannot be negative.");
    if (opts.selection.mode === "explicitList" && !opts.selection.conduitIds.length) return void (status.textContent = "List the conduits to burn.");
    running(true);
    revoke();
    report.replaceChildren(el("p", { className: "hint", textContent: "Burning…" }));
    let r;
    try {
      r = await onBurn(opts, (text) => (status.textContent = text));
    } catch (e) {
      r = { error: e.message || String(e), lines: [] };
    }
    running(false);
    status.textContent = r.error || r.summary || "";
    const links = (r.downloads || []).map(({ name, blob }) => {
      const href = URL.createObjectURL(blob);
      urls.push(href);
      return el("a", { href, download: name, textContent: "Download " + name });
    });
    report.replaceChildren(...(r.error ? [el("p", { className: "mesh-error", textContent: r.error })] : []), ...(r.lines || []).map((line) => el("p", { textContent: line })), ...(links.length ? [el("p", { className: "burn-downloads" }, ...links.flatMap((a, i) => (i ? [" · ", a] : [a])))] : []));
  };
  cancel.onclick = () => {
    onCancel();
    status.textContent = "Burn canceled; the project is unchanged.";
  };
  close.onclick = () => {
    revoke();
    onClose();
  };
  const root = el(
    "div",
    { className: "record-editor burn-channels" },
    facts,
    row("Band", band),
    row("Conduits", mode),
    row("Conduit IDs", ids),
    row("Forced half width", halfWidth, unit),
    el("p", { className: "hint", textContent: "Within the forced half width of a conduit's centerline the section replaces the terrain; beyond it, to the section's banks, the burn only lowers it." }),
    row("Maximum incision", incision, unit),
    row("DEM vertical unit", demUnit),
    row("Z conversion (×)", zFactor),
    report,
    el("div", { className: "mesh-footer" }, status, el("div", { className: "mesh-actions" }, cancel, close, burn)),
  );
  root.readOptions = read;
  return root;
}
