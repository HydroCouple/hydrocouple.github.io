/**
 * The recent projects list (Plan B2; the desktop's recent files): the welcome's "This browser" section and
 * File → Recent projects. Each entry shows its name (opening it), the entry deck, when it was last used, its size
 * and whether it holds a run's results, with a remove button. The entries come from project.mjs recentProjects().
 */

/** A size as the list shows it: KB under 1 MB, else MB with one decimal. */
export function sizeText(bytes) {
  return bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
}
/** When an entry was last used, as the list shows it. */
export function whenText(ms) {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
/** The line under an entry's name. */
export function entryNote(e) {
  return [e.entry, whenText(e.usedAt), sizeText(e.bytes), e.results ? "with results" : "no results yet"].join(" · ");
}

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/** The list, or a note when nothing is kept; `onOpen(id)` and `onRemove(entry)` act on an entry. */
export function recentList(entries, { onOpen, onRemove }) {
  if (!entries.length)
    return el("p", { className: "recent-empty" }, "No projects kept in this browser yet. A project is kept once it has content: an opened model, a layer, an edit or a run.");
  return el(
    "ul",
    { className: "recent-list", ariaLabel: "Recent projects" },
    ...entries.map((e) =>
      el(
        "li",
        {},
        el("button", { className: "recent-open", type: "button", onclick: () => onOpen(e.id) }, el("b", {}, e.name), el("span", {}, entryNote(e))),
        el("button", { className: "recent-remove", type: "button", ariaLabel: "Remove " + e.name + " from this browser", title: "Remove from this browser", onclick: () => onRemove(e) }, "×"),
      ),
    ),
  );
}
