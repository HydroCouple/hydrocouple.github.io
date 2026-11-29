/**
 * "Color by" in a network kind's style form (interaction phase V4b, V4c): a view of the ResultStyle model
 * (result-style.mjs) for one leaf, as the desktop's per-kind Symbology renderers: single symbol;
 * graduated by a result (classes, method, ramp, range; optionally sized by value); graduated by a
 * numeric model attribute; categorized by an attribute ("Sample values", a color and label per value,
 * "All other values"); rule-based (the first rule whose expression holds; Move up/down; "Everything
 * else"). Changes go to the model at once; the map follows.
 */
import { resultLeaves, resultVariables, resultMethods, resultRanges, rampNames, renderModes, sampleCategories, categoryColor, sizeScales, sizeRanges } from "./result-style.mjs";
import { rampColor } from "./depth-style.mjs";
import { parseRule } from "./rules-expr.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const field = (caption, input) => el("label", { className: "prop" }, el("span", { textContent: caption }), input);

/**
 * @param {import("./result-style.mjs").ResultStyle} style
 * @param {string} leaf a network kind (junctions, conduits, subcatchments, …)
 * @param {{label: string, pollutants?: string[], note?: string, fields?: () => Promise<object[]>,
 *   sample?: (name: string) => Promise<any[]>}} o `pollutants`: the run's, offered as variables; `note`:
 *   what is shown now (no run yet, a read error); `fields`: the kind's model attributes
 *   ([{name, label, type, unit}]); `sample`: every object's value of one (V4c)
 */
export function resultStyleParts(style, leaf, { label, pollutants = [], note = "", fields = null, sample = null }) {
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
  const mode = () => st().mode;
  const graduated = () => mode() === "graduated" || mode() === "attribute";
  const variables = [...resultVariables[kind].map(([v, l]) => [v, l]), ...pollutants.map((p, k) => ["POLLUT:" + k, p])];
  const preview = el("span", { className: "ramp-preview" });
  syncs.push(() => {
    const n = st().classes;
    preview.style.background = "linear-gradient(to right, " + Array.from({ length: n }, (_, i) => rampColor(st().ramp, n === 1 ? 0.5 : i / (n - 1), st().invert)).join(", ") + ")";
  });

  // ---- The model's attributes (V4c), read once the form opens.
  let attributes = null,
    attributeNote = fields ? "Reading the model's attributes…" : "Open a model to color by its attributes.";
  const fieldPick = (what, numeric) => {
    const input = el("select", { ariaLabel: name(what) });
    input.onchange = () => set({ field: input.value });
    syncs.push(() => {
      const list = (attributes || []).filter((f) => !numeric || f.type === "number");
      const options = list.map((f) => [f.name, f.label + (f.unit ? " (" + f.unit + ")" : "")]);
      if (st().field && !list.some((f) => f.name === st().field)) options.unshift([st().field, st().field + (attributes ? " (not in this model)" : "")]);
      if (input.options.length !== options.length || options.some(([v], i) => input.options[i].value !== v)) input.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
      input.value = st().field;
    });
    return field(what[0].toUpperCase() + what.slice(1), input);
  };
  const attributeHint = el("p", { className: "hint" });
  syncs.push(() => {
    attributeHint.textContent = attributeNote;
    attributeHint.hidden = !attributeNote || !["attribute", "categorized", "rules"].includes(mode());
  });
  // The attribute a mode reads: the one chosen when it fits (a number for graduated), else the first that does.
  const fit = (m) => {
    if (!attributes || (m !== "attribute" && m !== "categorized")) return st().field;
    const ok = attributes.filter((f) => m !== "attribute" || f.type === "number");
    return ok.some((f) => f.name === st().field) ? st().field : ok[0]?.name || "";
  };
  fields?.().then(
    (list) => {
      attributes = list;
      attributeNote = list.length ? "" : "This kind has no attributes.";
      if (fit(mode()) !== st().field) set({ field: fit(mode()) });
      else sync();
    },
    (e) => {
      attributeNote = "The model's attributes were not read: " + (e.message || String(e));
      sync();
    },
  );

  // ---- A list of rows (categories, rules) kept in the model; edited in place, redrawn only when it changes elsewhere.
  const listBox = (key, row) => {
    const box = el("div", { className: "renderer-rows" });
    let shown = "";
    // A row's change applies to the model's list as it is now; an edit in a row keeps the rows, a move or
    // a removal (`redraw`) draws them again.
    const put = (change, redraw = false) => {
      const list = change(st()[key]);
      if (!redraw) shown = JSON.stringify(list);
      set({ [key]: list });
    };
    syncs.push(() => {
      const list = st()[key];
      if (JSON.stringify(list) === shown) return;
      shown = JSON.stringify(list);
      box.replaceChildren(...list.map((item, i) => row(item, i, list.length, put)));
    });
    return box;
  };
  const colorInput = (what, value, onChange) => {
    const input = el("input", { type: "color", value, ariaLabel: name(what) });
    input.onchange = () => onChange(input.value);
    return input;
  };
  const textInput = (what, value, onChange, attrs = {}) => {
    const input = el("input", { type: "text", value, ariaLabel: name(what), ...attrs });
    input.onchange = () => onChange(input.value);
    return input;
  };
  const button = (text, what, onClick) => el("button", { type: "button", className: "tb ghost", textContent: text, ariaLabel: name(what), onclick: onClick });
  // A row's small button: a symbol, named in full for a screen reader and in its tooltip.
  const rowButton = (symbol, what, onClick) => el("button", { type: "button", className: "tb ghost renderer-btn", textContent: symbol, ariaLabel: name(what), title: what[0].toUpperCase() + what.slice(1), onclick: onClick });
  const otherRow = (caption) => {
    const on = el("input", { type: "checkbox", ariaLabel: name(caption.toLowerCase()) }),
      color = el("input", { type: "color", ariaLabel: name(caption.toLowerCase() + " color") });
    const text = el("span", { textContent: "Color " + caption[0].toLowerCase() + caption.slice(1), title: "Unticked, they keep the kind's own symbol." });
    on.onchange = () => set({ other: on.checked ? color.value : "" });
    color.onchange = () => set({ other: color.value });
    syncs.push(() => {
      on.checked = !!st().other;
      color.value = st().other || "#9a9a9a";
      color.disabled = !st().other;
    });
    return el("label", { className: "check" }, on, text, color);
  };

  // Categorized: a row per value.
  const categories = listBox("categories", (c, i, count, put) => {
    const change = (patch) => put((list) => list.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    return el(
      "div",
      { className: "renderer-row" },
      colorInput("category " + (c.label || c.value || "(empty)") + " color", c.color, (color) => change({ color })),
      textInput("category value", c.value, (value) => change({ value }), { placeholder: "(empty)", title: "The value as the model holds it; an empty value is the objects without one." }),
      textInput("category label", c.label, (label) => change({ label }), { placeholder: "Label" }),
      rowButton("✕", "remove category " + (c.label || c.value || "(empty)"), () => put((list) => list.filter((_, k) => k !== i), true)),
    );
  });
  const sampleNote = el("p", { className: "hint" });
  const sampleButton = button("Sample values", "sample values", async () => {
    if (!st().field || !sample) return;
    sampleNote.textContent = "Reading the values…";
    try {
      const added = sampleCategories(await sample(st().field), st().categories);
      set({ categories: [...st().categories, ...added] });
      sampleNote.textContent = added.length ? added.length + " value" + (added.length > 1 ? "s" : "") + " added." : "No new values.";
    } catch (e) {
      sampleNote.textContent = "Not read: " + (e.message || String(e));
    }
  });
  const categorized = el(
    "div",
    {},
    fieldPick("categorize by", false),
    el("div", { className: "renderer-actions" }, sampleButton, button("Add", "add category", () => set({ categories: [...st().categories, { value: "", label: "", color: categoryColor(st().categories.length) }] })), button("Clear", "clear categories", () => set({ categories: [] }))),
    sampleNote,
    categories,
    otherRow("All other values"),
  );

  // Rule-based: a row per rule, the first that holds colors the object.
  const ruleNote = (expr) => {
    try {
      const unknown = attributes ? parseRule(expr).fields.filter((f) => !attributes.some((a) => a.name.toLowerCase() === f)) : [];
      return unknown.length ? "No attribute " + unknown.join(", ") + " in this kind: it is empty (NULL)." : "";
    } catch (e) {
      return "Not read: " + e.message + " This rule colors nothing.";
    }
  };
  const rules = listBox("rules", (r, i, count, put) => {
    const change = (patch) => put((list) => list.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    const move = (d) =>
      put((list) => {
        const next = [...list];
        [next[i], next[i + d]] = [next[i + d], next[i]];
        return next;
      }, true);
    const note = el("p", { className: "hint", textContent: ruleNote(r.expr) });
    const up = rowButton("↑", "move rule " + (i + 1) + " up", () => move(-1)),
      down = rowButton("↓", "move rule " + (i + 1) + " down", () => move(1));
    up.disabled = i === 0;
    down.disabled = i === count - 1;
    // Color and expression on the first line; label, ↑, ↓, ✕ under the expression; a note when it cannot be read.
    return el(
      "div",
      { className: "renderer-rule" },
      colorInput("rule " + (i + 1) + " color", r.color, (color) => change({ color })),
      textInput(
        "rule " + (i + 1) + " expression",
        r.expr,
        (expr) => {
          note.textContent = ruleNote(expr);
          change({ expr });
        },
        { placeholder: "e.g. max_depth > 3 AND tag = 'trunk'", className: "renderer-expr" },
      ),
      textInput("rule " + (i + 1) + " label", r.label, (label) => change({ label }), { placeholder: "Label", className: "renderer-label" }),
      up,
      down,
      rowButton("✕", "remove rule " + (i + 1), () => put((list) => list.filter((_, k) => k !== i), true)),
      note,
    );
  });
  syncs.push(() => {
    // The notes name attributes only once they are known.
    for (const [i, box] of [...rules.children].entries()) box.querySelector(".hint").textContent = ruleNote(st().rules[i]?.expr ?? "");
  });
  const ruled = el(
    "div",
    {},
    el("p", { className: "hint", textContent: "The first rule that holds colors an object. Fields by name (any case; \"double quotes\" for one with spaces); 'text' in single quotes; = != < <= > >=, AND, OR, NOT, IS NULL, LIKE 'a%'." }),
    el("div", { className: "renderer-actions" }, button("Add rule", "add rule", () => set({ rules: [...st().rules, { expr: "", label: "", color: categoryColor(st().rules.length) }] })), button("Clear", "clear rules", () => set({ rules: [] }))),
    rules,
    otherRow("Everything else"),
  );

  const attributeRange = (() => {
    const input = el("select", { ariaLabel: name("attribute range") });
    for (const [v, text] of [
      ["run", "All objects"],
      ["custom", "Custom"],
    ])
      input.add(new Option(text, v));
    input.onchange = () => set({ range: input.value });
    syncs.push(() => (input.value = st().range === "custom" ? "custom" : "run"));
    return field("Range", input);
  })();
  const part = el(
    "fieldset",
    { className: "quality-part" },
    el("legend", { textContent: "Color by" }),
    (() => {
      const input = el("select", { ariaLabel: name("color by") });
      for (const [v, text] of renderModes) input.add(new Option(text, v));
      input.onchange = () => set({ mode: input.value, field: fit(input.value) });
      syncs.push(() => (input.value = mode()));
      return field("Color by", input);
    })(),
    attributeHint,
    when(() => mode() === "graduated", choice("variable", "result variable", variables)),
    when(() => mode() === "attribute", fieldPick("attribute", true)),
    when(
      graduated,
      number("classes", "classes", { min: 2, max: 12, step: 1 }),
      choice("method", "classification", resultMethods),
      choice("ramp", "color ramp", Object.entries(rampNames)),
      preview,
      check("invert", "invert ramp", "Invert"),
    ),
    when(() => mode() === "graduated", choice("range", "range", resultRanges)),
    when(() => mode() === "attribute", attributeRange),
    when(() => graduated() && st().range === "custom", number("min", "range minimum"), number("max", "range maximum")),
    when(() => mode() === "categorized", categorized),
    when(() => mode() === "rules", ruled),
    when(() => mode() === "graduated", el("p", { className: "hint", textContent: (note ? note + " " : "") + "The map shows the time bar's time; the whole run's range keeps the classes still while it plays (as the desktop's default)." })),
    el("p", { className: "hint", textContent: "The legend is under this layer's row." }),
  );
  // ---- Size (V4e, the desktop's Size tab): a node's marker area or a link's width by a value of its own,
  // whatever colors the kind; an area is not sized.
  const parts = [part];
  if (kind !== "subcatchment") {
    const sizeBy = el("select", { ariaLabel: name("size by") });
    sizeBy.onchange = () => set({ sizeBy: sizeBy.value });
    syncs.push(() => {
      const groups = [
        ["Results", variables],
        ["Attributes", (attributes || []).filter((f) => f.type === "number").map((f) => ["attr:" + f.name, f.label + (f.unit ? " (" + f.unit + ")" : "")])],
      ];
      const want = groups.flatMap(([, list]) => list.map(([v]) => v)).join("|");
      if (sizeBy.dataset.options !== want) {
        sizeBy.replaceChildren(...groups.filter(([, list]) => list.length).map(([label, list]) => el("optgroup", { label }, ...list.map(([v, t]) => new Option(t, v)))));
        sizeBy.dataset.options = want;
      }
      if (![...sizeBy.options].some((o) => o.value === st().sizeBy)) sizeBy.add(new Option(st().sizeBy.replace(/^attr:/, "") + " (not in this model)", st().sizeBy));
      sizeBy.value = st().sizeBy;
    });
    const unit = kind === "node" ? "Diameter" : "Width";
    parts.push(
      el(
        "fieldset",
        { className: "quality-part" },
        el("legend", { textContent: "Size" }),
        check("size", "size by value", kind === "node" ? "Size markers by value" : "Width by value"),
        when(
          () => st().size,
          field("Size by", sizeBy),
          choice("sizeScale", "size scale", sizeScales),
          choice("sizeRange", "size range", sizeRanges),
          when(() => st().sizeRange === "custom", number("sizeLo", "size range minimum"), number("sizeHi", "size range maximum")),
          check("sizeZero", "size start at zero", "Start at zero"),
          number("sizeMin", "smallest size", { min: 0, max: 256, step: 0.5, title: unit + " in px" }),
          number("sizeMax", "largest size", { min: 0, max: 256, step: 0.5, title: unit + " in px" }),
          el("p", {
            className: "hint",
            textContent:
              (kind === "node" ? "The marker's area" : "The line's width") +
              " follows the value (" +
              unit.toLowerCase() +
              "s from the smallest to the largest size, in px), whatever colors the kind; Start at zero sizes from 0 rather than from the smallest value, so sizes stay proportional. An attribute's whole run is all the kind's objects.",
          }),
        ),
      ),
    );
  }
  sync();
  return parts;
}
