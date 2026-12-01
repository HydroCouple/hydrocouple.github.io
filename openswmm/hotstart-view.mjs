/**
 * The hot-start inspector's window (interaction phase O4): a view of a hot-start file read by hotstart.mjs, as the
 * desktop's Hot-Start File window shows it: the file and Open… (another local file), its format, dates, CRS and
 * contents, a notice, and a tab each for its nodes, links and subcatchments with a row per record. A double click (or
 * Enter) on the name of an object in the model selects it on the map (`onActivate`), as the desktop's does.
 */
import { hotStartInfo, hotStartNotice, hotStartTable } from "./hotstart.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const kinds = [
  ["nodes", "Nodes", "node"],
  ["links", "Links", "link"],
  ["subcatchments", "Subcatchments", "subcatchment"],
];

/**
 * @param {object} o
 * @param {string} o.name the file (a project path or a local file's name)
 * @param {object} o.doc what readHotStart read, or `{error}`
 * @param {object} o.units hotStartUnits of the open model
 * @param {() => void} o.onOpen choose another local file
 * @param {(kind: string, id: string) => void} o.onActivate select an object of the model on the map
 * @param {() => void} o.onClose
 */
export function hotStartView({ name, doc, units, onOpen, onActivate, onClose }) {
  const open = el("button", { type: "button", className: "tb ghost", textContent: "Open…" });
  open.onclick = onOpen;
  const head = el("div", { className: "hotstart-file" }, el("code", { textContent: name }), open);
  const close = el("button", { type: "button", className: "primary", textContent: "Close" });
  close.onclick = onClose;
  const actions = el("div", { className: "record-actions" }, close);
  if (doc.error) return el("div", { className: "record-editor hotstart" }, head, el("p", { className: "hint", role: "status", textContent: name.split("/").pop() + " could not be opened. " + doc.error }), actions);
  const info = el("dl", { className: "hotstart-info" }, ...hotStartInfo(doc).flatMap(([label, text]) => [el("dt", { textContent: label }), el("dd", { textContent: text })]));
  const notice = el("p", { className: "hint", textContent: hotStartNotice(doc) });
  const tabs = el("div", { className: "results-tabs", role: "tablist" });
  const panes = kinds.map(([kind, title, objectKind], i) => {
    const t = hotStartTable(doc, kind, units);
    const body = el(
      "tbody",
      {},
      ...t.rows.map((r) =>
        el(
          "tr",
          {},
          ...r.cells.map((text, c) =>
            el("td", {
              textContent: text,
              className: c > 1 ? "num" : "",
              ...(c === 0 && r.inModel ? { tabIndex: 0, title: "Double-click or Enter: select it on the map" } : {}),
              ...(c === 1 && !r.inModel ? { title: "The open model has no object with this name; a restart skips it." } : {}),
            }),
          ),
        ),
      ),
    );
    const activate = (td) => {
      const tr = td?.closest("tr");
      if (td?.cellIndex === 0 && t.rows[tr.sectionRowIndex]?.inModel) onActivate(objectKind, t.rows[tr.sectionRowIndex].id);
    };
    body.ondblclick = (e) => activate(e.target.closest("td"));
    body.onkeydown = (e) => e.key === "Enter" && activate(e.target.closest("td"));
    const table = el("table", { className: "record-table", ariaLabel: "Hot-start " + title.toLowerCase() }, el("thead", {}, el("tr", {}, ...t.columns.map((c) => el("th", { scope: "col", textContent: c })))), body);
    const pane = el("div", { className: "results-table", hidden: i > 0 }, table);
    const b = el("button", { type: "button", className: "tb ghost", textContent: title, role: "tab" });
    b.setAttribute("aria-selected", String(i === 0));
    b.onclick = () => {
      for (const x of tabs.children) x.setAttribute("aria-selected", String(x === b));
      panes.forEach((p, k) => (p.hidden = k !== i));
    };
    tabs.append(b);
    return pane;
  });
  return el("div", { className: "record-editor hotstart" }, head, info, notice, tabs, ...panes, actions);
}
