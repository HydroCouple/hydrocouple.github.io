/**
 * Map editing tools (view): the "Add" palette beside the map tools, as the desktop's Add tools list
 * them — nodes, links and rain gages — each drawn with its map symbol. Picking one arms the map's add
 * tool (view.mjs `setTool("add", spec)`); the map then places, inserts or traces it through the
 * editing session (editor.mjs `mapEdit`).
 */
import { swatch } from "./layers-panel.mjs";

/** What can be added on the map: `type` is the engine type, `leaf` the layer row whose symbol it uses. */
export const addKinds = [
  {
    group: "Nodes",
    items: [
      { kind: "node", type: "JUNCTION", label: "Junction", noun: "junction", leaf: "junctions" },
      { kind: "node", type: "OUTFALL", label: "Outfall", noun: "outfall", leaf: "outfalls" },
      { kind: "node", type: "DIVIDER", label: "Flow divider", noun: "flow divider", leaf: "dividers" },
      { kind: "node", type: "STORAGE", label: "Storage unit", noun: "storage unit", leaf: "storage" },
      { kind: "node", type: "JUNCTION", virtual: true, label: "Virtual junction", noun: "virtual junction", leaf: "junctions" },
      { kind: "node", type: "JUNCTION", inlet: true, label: "Inlet junction", noun: "inlet junction", leaf: "junctions" },
    ],
  },
  {
    group: "Links",
    items: [
      { kind: "link", type: "CONDUIT", label: "Conduit", noun: "conduit", leaf: "conduits" },
      { kind: "link", type: "PUMP", label: "Pump", noun: "pump", leaf: "pumps" },
      { kind: "link", type: "ORIFICE", label: "Orifice", noun: "orifice", leaf: "orifices" },
      { kind: "link", type: "WEIR", label: "Weir", noun: "weir", leaf: "weirs" },
      { kind: "link", type: "OUTLET", label: "Outlet", noun: "outlet", leaf: "outlets" },
    ],
  },
  { group: "Areas", items: [{ kind: "subcatchment", type: "SUBCATCHMENT", label: "Subcatchment", noun: "subcatchment", leaf: "subcatchments" }] },
  {
    group: "Other",
    items: [
      { kind: "gage", type: "GAGE", label: "Rain gage", noun: "rain gage", leaf: "gages" },
      { kind: "label", type: "LABEL", label: "Map label", noun: "label", leaf: "labels" },
    ],
  },
];

/** What a click does with an add tool armed (the desktop's status text). */
export function addHint(spec) {
  if (spec.kind === "feature")
    return spec.geometry === "point"
      ? "Click to place points in " + spec.name + ". ⌘Z removes the last; Esc ends."
      : spec.geometry === "line"
        ? "Click the vertices of a line in " + spec.name + "; a double-click or Enter ends it. Backspace drops a vertex, ⌘Z the last line; Esc ends."
        : "Click the corners of a polygon in " + spec.name + "; a double-click or Enter closes it. Backspace drops a corner, ⌘Z the last polygon; Esc ends.";
  if (spec.kind === "gage") return "Click to place a rain gage. Esc ends.";
  if (spec.kind === "label") return "Click to place a label, or click a label to change or delete it. Esc ends.";
  if (spec.kind === "subcatchment")
    return "Click the corners of the subcatchment; a double-click or Enter closes it. Backspace drops a corner; Esc ends.";
  if (spec.kind === "link")
    return "Click a node to start the " + spec.noun + ", click to add bends, click another node to end it. Backspace drops a bend; Esc ends.";
  if (spec.virtual) return "Click a conduit to insert a virtual junction at that point. Esc ends.";
  if (spec.inlet) return "Click a street conduit to insert an inlet junction at that point. Esc ends.";
  if (spec.type === "OUTFALL") return "Click to place an outfall. Outfalls end a network, so they cannot be inserted on a conduit. Esc ends.";
  return "Click to place a " + spec.noun + ", or click a conduit to split it and insert the " + spec.noun + " there. Esc ends.";
}

/** The Move tool's line (the desktop's Move Node tool: nodes and rain gages). */
export const moveHint = "Drag a node, rain gage or label to move it; a conduit that ends at a moved node takes its new length. Esc ends.";
/** The Edit vertices tool's line, before and after a link is chosen (`shapes`: drawn shapes can be chosen too, C2). */
export function vertexHint(link, shapes = false) {
  return link
    ? "Editing " + link + ": drag a vertex; right-click the line to add one, right-click a vertex to remove it. Esc ends."
    : shapes
      ? "Click a link or a drawn shape to edit its vertices. Esc ends."
      : "Click a link to edit its vertices. Esc ends.";
}
/** Edit vertices on a drawn layer's shape (C2): before one is chosen (`geometry` null) and while it is edited. */
export function shapeHint(name, geometry) {
  if (!geometry) return "Click a shape in " + name + " to edit its vertices. Esc ends.";
  if (geometry === "point") return "Editing a point of " + name + ": drag it to move it. ⌘Z undoes; Esc ends.";
  return "Editing a " + geometry + " of " + name + ": drag a vertex; right-click the outline to add one, right-click a vertex to remove it. ⌘Z undoes; Esc ends.";
}

/** The inlet junction's swatch: the desktop's filled diamond in the junction color. */
function diamond(fill = "#0078ff") {
  const sw = swatch("junctions");
  sw.replaceChildren();
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  for (const [k, v] of Object.entries({ d: "M7 1.5L12.5 7L7 12.5L1.5 7Z", fill, stroke: "#fff", "stroke-width": 1 })) path.setAttribute(k, v);
  sw.append(path);
  return sw;
}
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/**
 * Build the palette into `root` (emptied) and open it from `button`. `onPick(spec)` arms a tool;
 * the palette closes on a pick, on Escape and on a click elsewhere. The swatches show the symbols
 * in `symbols` (symbol-style.mjs) as they are when the palette opens.
 */
export function addPalette({ root, button, onPick, symbols }) {
  const icon = (spec) => {
    const s = symbols && spec.leaf !== "labels" ? symbols.of(spec.leaf) : undefined;
    return spec.inlet ? diamond(s?.fill) : swatch(spec.leaf, s);
  };
  const shown = []; // [spec, its button]
  const close = () => {
    root.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  root.replaceChildren(
    ...addKinds.map(({ group, items }) =>
      el(
        "div",
        { className: "add-group", role: "group", ariaLabel: group + " to add" }, // not the layer tree's "Nodes"/"Links"
        el("small", { textContent: group }),
        ...items.map((spec) => {
          const item = el("button", { type: "button", className: "add-item", role: "menuitem" }, icon(spec), el("span", { textContent: spec.label }));
          shown.push([spec, item]);
          if (spec.virtual) item.classList.add("virtual");
          if (spec.inlet) item.classList.add("inlet");
          item.onclick = () => {
            close();
            onPick(spec);
          };
          return item;
        }),
      ),
    ),
  );
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.onclick = () => {
    const open = root.hidden;
    if (open) for (const [spec, item] of shown) item.firstChild.replaceWith(icon(spec));
    root.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) root.querySelector("button")?.focus();
  };
  // Escape closes the palette only (captured before the map's own Escape handling).
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || root.hidden) return;
      e.stopPropagation();
      close();
      button.focus();
    },
    true,
  );
  document.addEventListener("pointerdown", (e) => {
    if (!root.hidden && !root.contains(e.target) && !button.contains(e.target)) close();
  });
  return { close };
}
