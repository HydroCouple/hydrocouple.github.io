/**
 * "Color by result" in a network kind's style form (interaction phase V4b): a view of the
 * ResultStyle model (result-style.mjs) for one leaf, as the desktop's per-kind "Classified rendering":
 * single symbol, or graduated by a result variable (classes, method, ramp, range; optionally sized by
 * value). Changes go to the model at once; the map follows at the time bar's time.
 */
import { resultLeaves, resultVariables, resultMethods, resultRanges, rampNames } from "./result-style.mjs";
import { rampColor } from "./depth-style.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const field = (caption, input) => el("label", { className: "prop" }, el("span", { textContent: caption }), input);

/**
 * @param {import("./result-style.mjs").ResultStyle} style
 * @param {string} leaf a network kind (junctions, conduits, subcatchments, …)
 * @param {{label: string, pollutants?: string[], note?: string}} o `pollutants`: the run's, offered as
 *   variables; `note`: what is shown now (no run yet, a read error)
 */
export function resultStyleParts(style, leaf, { label, pollutants = [], note = "" }) {
  const kind = resultLeaves[leaf];
  if (!kind) return [];
  const st = () => style.of(leaf);
  const syncs = [];
  const sync = () => syncs.forEach((f) => f());
  const set = (changes) => {
    style.set(leaf, changes);
    sync();
  };
  const name = (what) => label + " " + what;
  const choice = (key, what, options) => {
    const input = el("select", { ariaLabel: name(what) });
    for (const [v, text] of options) input.add(new Option(text, v));
    input.onchange = () => set({ [key]: input.value });
    syncs.push(() => (input.value = st()[key]));
    return field(what[0].toUpperCase() + what.slice(1), input);
  };
  const number = (key, what, attrs = {}) => {
    const input = el("input", { type: "number", step: "any", ariaLabel: name(what), ...attrs });
    input.onchange = () => set({ [key]: Number(input.value) });
    syncs.push(() => (input.value = st()[key]));
    return field(what[0].toUpperCase() + what.slice(1), input);
  };
  const check = (key, what, caption) => {
    const input = el("input", { type: "checkbox", ariaLabel: name(what) });
    input.onchange = () => set({ [key]: input.checked });
    syncs.push(() => (input.checked = st()[key]));
    return el("label", { className: "check" }, input, el("span", { textContent: caption }));
  };
  const when = (on, ...rows) => {
    const box = el("div", {}, ...rows);
    syncs.push(() => (box.hidden = !on()));
    return box;
  };
  const graduated = () => st().mode === "graduated";
  const variables = [...resultVariables[kind].map(([v, l]) => [v, l]), ...pollutants.map((p, k) => ["POLLUT:" + k, p])];
  const preview = el("span", { className: "ramp-preview" });
  syncs.push(() => {
    const n = st().classes;
    preview.style.background = "linear-gradient(to right, " + Array.from({ length: n }, (_, i) => rampColor(st().ramp, n === 1 ? 0.5 : i / (n - 1), st().invert)).join(", ") + ")";
  });
  const part = el(
    "fieldset",
    { className: "quality-part" },
    el("legend", { textContent: "Color by result" }),
    choice("mode", "color by", [
      ["none", "Single symbol"],
      ["graduated", "Graduated by a result"],
    ]),
    when(
      graduated,
      choice("variable", "result variable", variables),
      number("classes", "classes", { min: 2, max: 12, step: 1 }),
      choice("method", "classification", resultMethods),
      choice("ramp", "color ramp", Object.entries(rampNames)),
      preview,
      check("invert", "invert ramp", "Invert"),
      choice("range", "range", resultRanges),
      when(() => st().range === "custom", number("min", "range minimum"), number("max", "range maximum")),
      check("size", "size by value", kind === "subcatchment" ? "Size by value (not for areas)" : kind === "node" ? "Size markers by value" : "Width by value"),
      when(() => st().size && kind !== "subcatchment", number("sizeMin", "smallest size", { min: 0.5, max: 64 }), number("sizeMax", "largest size", { min: 0.5, max: 64 })),
    ),
    el("p", { className: "hint", textContent: (note ? note + " " : "") + "The map shows the time bar's time; the whole run's range keeps the classes still while it plays (as the desktop's default). The legend is under this layer's row." }),
  );
  sync();
  return [part];
}
