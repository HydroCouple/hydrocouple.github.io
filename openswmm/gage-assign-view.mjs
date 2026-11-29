/**
 * The Assign Rain Gages dialog (view, interaction phase A1a), as the desktop's (assignraingagesdialog.cpp):
 * the method, what to assign (subcatchments, RDII inflows), the scope (all objects or the map's
 * selection), the gage notes, Preview (the plan, nothing written) and Apply (one undo step). The session
 * computes the plan (model.mjs gageAssignPlan / assignGages); this view only gathers the choices.
 */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const PREVIEW_ROWS = 500;

/**
 * @param {object} o
 * @param {{usable: number, unlocated: string[], coincident: string[], rdiiEntries: number}} o.notes
 * @param {number} o.selected subcatchments and nodes selected on the map
 * @param {(options) => Promise<{plan, notes}>} o.onPreview
 * @param {(options) => Promise<void>} o.onApply
 * @param {() => void} o.onCancel
 */
export function gageAssignView({ notes, selected, onPreview, onApply, onCancel }) {
  const check = (label, checked, disabled = false) => {
    const input = el("input", { type: "checkbox", checked, disabled, ariaLabel: label });
    return [input, el("label", { className: "check" }, input, el("span", { textContent: label }))];
  };
  const radio = (name, value, label, checked, disabled = false) => {
    const input = el("input", { type: "radio", name, value, checked, disabled, ariaLabel: label });
    return [input, el("label", { className: "check" }, input, el("span", { textContent: label }))];
  };
  const group = Math.random().toString(36).slice(2, 8);
  const [, nearest] = radio("method-" + group, "nearest", "Nearest gage (Thiessen area majority)", true);
  const [subs, subsRow] = check("Subcatchments", true);
  const [rdii, rdiiRow] = check("RDII inflows (" + notes.rdiiEntries + " node " + (notes.rdiiEntries === 1 ? "entry" : "entries") + ")", false, !notes.rdiiEntries);
  const [all, allRow] = radio("scope-" + group, "all", "All objects", true);
  const [, selRow] = radio("scope-" + group, "selected", "Selected subcatchments and nodes (" + selected + ")", false, !selected);
  const noteLines = [
    notes.usable + " usable rain gage" + (notes.usable === 1 ? "." : "s."),
    notes.unlocated.length ? notes.unlocated.length + " gage" + (notes.unlocated.length > 1 ? "s have" : " has") + " no map location and " + (notes.unlocated.length > 1 ? "were" : "was") + " excluded: " + notes.unlocated.join(", ") + "." : "",
    notes.coincident.length ? notes.coincident.length + " gage" + (notes.coincident.length > 1 ? "s share" : " shares") + " a location with another and " + (notes.coincident.length > 1 ? "were" : "was") + " excluded: " + notes.coincident.join(", ") + "." : "",
  ].filter(Boolean);
  const body = el("tbody");
  const status = el("p", { className: "hint", role: "status", textContent: "Choose a method, then Preview." });
  const preview = el("button", { type: "button", textContent: "Preview" });
  const apply = el("button", { type: "button", className: "primary", textContent: "Apply", disabled: true });
  const cancel = el("button", { type: "button", textContent: "Cancel" });
  const options = () => ({ subcatchments: subs.checked, rdii: rdii.checked, selected: all.checked ? null : "map" });
  const stale = () => {
    apply.disabled = true;
    status.textContent = "Choose a method, then Preview.";
  };
  for (const input of [subs, rdii, all, selRow.querySelector("input")]) input.addEventListener("change", stale);
  preview.onclick = async () => {
    preview.disabled = true;
    status.textContent = "Computing…";
    try {
      const { plan } = await onPreview(options());
      body.replaceChildren(
        ...plan.rows.slice(0, PREVIEW_ROWS).map((r) =>
          el(
            "tr",
            { className: r.changed ? "changed" : "" },
            el("td", { textContent: r.object }),
            el("td", { textContent: r.kind === "rdii" ? "RDII" : "Subcatchment" }),
            el("td", { textContent: r.oldGage || "—" }),
            el("td", { textContent: r.newGage }),
            el("td", { textContent: r.detail }),
          ),
        ),
      );
      const lines = [plan.changed + " of " + plan.scanned + " object" + (plan.scanned === 1 ? "" : "s") + " would change."];
      if (plan.skipped) lines.push(plan.skipped + " without a polygon or a gage left as they are.");
      if (Object.keys(plan.groupGages).length || plan.newGroups.length) lines.push(Object.keys(plan.groupGages).length + " unit hydrograph group(s) re-gaged, " + plan.newGroups.length + " created.");
      if (plan.rows.length > PREVIEW_ROWS) lines.push("The first " + PREVIEW_ROWS + " rows are shown.");
      status.textContent = plan.changed || plan.newGroups.length ? lines.join(" ") : "Nothing to assign.";
      apply.disabled = !(plan.changed || plan.newGroups.length || Object.keys(plan.groupGages).length);
    } catch (e) {
      status.textContent = e.message || String(e);
    } finally {
      preview.disabled = false;
    }
  };
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      await onApply(options());
    } catch (e) {
      status.textContent = e.message || String(e);
    }
  };
  cancel.onclick = onCancel;
  return el(
    "div",
    { className: "record-editor gage-assign" },
    el("fieldset", {}, el("legend", { textContent: "Method" }), nearest, el("p", { className: "hint", textContent: "Assign the gage whose Thiessen polygon covers the largest share of each subcatchment; an RDII node, a point, takes its nearest gage." })),
    el(
      "fieldset",
      {},
      el("legend", { textContent: "Assign gages to" }),
      subsRow,
      rdiiRow,
      el("p", { className: "hint", textContent: "SWMM attaches the rain gage to the unit hydrograph group, not the node: a group whose nodes need different gages keeps the gage with the most sewer area, and a copy <group>_<gage> takes each other one." }),
    ),
    el("fieldset", {}, el("legend", { textContent: "Apply to" }), allRow, selRow),
    ...noteLines.map((t) => el("p", { className: "hint", textContent: t })),
    el("div", { className: "scoped-scroll" }, el("table", { className: "events-table" }, el("thead", {}, el("tr", {}, ...["Object", "Type", "Current gage", "New gage", "Detail"].map((h) => el("th", { textContent: h })))), body)),
    status,
    el("div", { className: "actions end" }, cancel, preview, apply),
  );
}
