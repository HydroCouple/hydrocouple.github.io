/**
 * The Run tab of the bottom panel (interaction phase O1): a view of the run status model (run-status.mjs) as the
 * desktop's Simulation Status dock shows it, a table with one row per job in the desktop's columns, each row in its
 * status's color, updated as the runs report. Its page sits beside the Time series page and the profiles
 * (profile-view.mjs switches between them); the Duration of a running row counts every second while it is shown.
 */
import { columns } from "./run-status.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const numeric = new Set(["progress", "runoff", "routing", "surface", "duration", "step"]);

/**
 * @param {object} o
 * @param {import("./run-status.mjs").RunStatus} o.model
 * @param {() => void} o.onClose close the panel
 */
export function runStatusPage({ model, onClose }) {
  const close = el("button", { type: "button", className: "tb icon", ariaLabel: "Close run status", title: "Close the panel" });
  close.innerHTML = '<svg aria-hidden="true"><use href="#i-close" /></svg>';
  close.onclick = onClose;
  const head = el("thead", {}, el("tr", {}, ...columns.map(([, label]) => el("th", { scope: "col", textContent: label }))));
  const body = el("tbody");
  const table = el("table", { className: "run-table", ariaLabel: "Run status" }, head, body);
  const page = el(
    "div",
    { className: "panel-page", hidden: true },
    el("div", { className: "plot-head" }, el("h2", { textContent: "Run status" }), el("span", { className: "spacer" }), close),
    el("div", { className: "run-body" }, table),
  );
  const trs = new Map(); // row id → its <tr>

  function fill(tr, r) {
    tr.className = "run-" + r.status;
    tr.replaceChildren(
      ...model.cells(r).map(({ key, text, title }) => {
        const td = el("td", { title, className: numeric.has(key) ? "num" : "" });
        if (key === "progress") {
          const bar = el("span", { className: "run-bar" }, el("i"));
          bar.firstChild.style.width = Math.round(r.progress * 100) + "%";
          td.append(bar, " ", text);
        } else td.textContent = text;
        return td;
      }),
    );
  }
  function render() {
    body.replaceChildren(
      ...model.rows.map((r) => {
        const tr = trs.get(r.id) || el("tr");
        trs.set(r.id, tr);
        fill(tr, r);
        return tr;
      }),
    );
  }
  // Wall clock: a running row's Duration while the page is shown.
  let timer = null;
  const tick = () => {
    if (!page.hidden) for (const r of model.running) fill(trs.get(r.id), r);
  };
  model.addEventListener("change", ({ detail }) => {
    const tr = trs.get(detail.id);
    if (detail.kind === "row" && tr) fill(tr, model.get(detail.id));
    else render();
    if (model.running.length && !timer) timer = setInterval(tick, 1000);
    else if (!model.running.length && timer) {
      clearInterval(timer);
      timer = null;
    }
  });
  render();
  return { page, shown: () => model.rows.length > 0 };
}
