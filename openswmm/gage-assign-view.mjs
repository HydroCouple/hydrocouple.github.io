/**
 * The Assign Rain Gages dialog (view, interaction phases A1a/A1b), as the desktop's (assignraingagesdialog.cpp):
 * the method (nearest gage; natural-neighbor interpolation, which creates gages), what to assign (subcatchments, RDII inflows), the scope (all objects or the map's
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
  const [nearestInput, nearest] = radio("method-" + group, "nearest", "Nearest gage (Thiessen area majority)", true);
  const [interpInput, interp] = radio("method-" + group, "interpolated", "Natural-neighbor interpolation (creates gages)", false);
  const variant = el("select", { ariaLabel: "Weighting" });
  variant.add(new Option("Sibson (area stealing)", "sibson"));
  variant.add(new Option("Laplace (Voronoi facet)", "laplace"));
  const tolerance = el("input", { type: "number", min: 0.1, max: 10, step: 0.5, value: 1, ariaLabel: "Group weights within (%)" });
  const interpOptions = el(
    "div",
    { hidden: true },
    el("label", { className: "prop" }, el("span", { textContent: "Weighting" }), variant),
    el("label", { className: "prop", title: "Objects whose interpolation weights agree within this tolerance share one generated gage." }, el("span", { textContent: "Group weights within (%)" }), tolerance),
  );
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
  const options = () => ({
    method: interpInput.checked ? "interpolated" : "nearest",
    laplace: variant.value === "laplace",
    tolerance: Math.min(10, Math.max(0.1, Number(tolerance.value) || 1)) / 100,
    subcatchments: subs.checked,
    rdii: rdii.checked,
    selected: all.checked ? null : "map",
  });
  const stale = () => {
    apply.disabled = true;
    status.textContent = "Choose a method, then Preview.";
  };
  for (const input of [subs, rdii, all, selRow.querySelector("input"), nearestInput, interpInput, variant, tolerance]) input.addEventListener("change", stale);
  for (const input of [nearestInput, interpInput]) input.addEventListener("change", () => (interpOptions.hidden = !interpInput.checked));
  preview.onclick = async () => {
    preview.disabled = true;
    status.textContent = "Computing…";
    try {
      const { plan } = await onPreview(options());
      if (plan.error) {
        body.replaceChildren();
        status.textContent = plan.error;
        return;
      }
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
      if (plan.generated?.length) {
        const created = plan.generated.filter((g) => g.isNew).length,
          reused = plan.generated.filter((g) => g.isUpdate).length,
          worst = Math.max(...plan.generated.map((g) => g.relError));
        lines.push(created + " gage(s) created, " + reused + " reused, " + plan.staleGages.length + " removed. Worst volume error " + +worst.toPrecision(3) + ".");
      }
      if (Object.keys(plan.groupGages).length || plan.newGroups.length) lines.push(Object.keys(plan.groupGages).length + " unit hydrograph group(s) re-gaged, " + plan.newGroups.length + " created.");
      lines.push(...(plan.warnings ?? []));
      if (plan.rows.length > PREVIEW_ROWS) lines.push("The first " + PREVIEW_ROWS + " rows are shown.");
      const any = plan.changed || plan.newGroups.length || Object.keys(plan.groupGages).length || plan.generated?.length || plan.staleGages?.length;
      status.textContent = any ? lines.join(" ") : "Nothing to assign.";
      apply.disabled = !any;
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
    el(
      "fieldset",
      {},
      el("legend", { textContent: "Method" }),
      nearest,
      el("p", { className: "hint", textContent: "Assign the gage whose Thiessen polygon covers the largest share of each subcatchment; an RDII node, a point, takes its nearest gage." }),
      interp,
      el("p", { className: "hint", textContent: "Area-average natural-neighbor weights over the gage network, group objects whose weights agree, and give each group a generated gage (NNG_###) whose series blends the gages' rainfall, volume conserved. Every gage must have a map location." }),
      interpOptions,
    ),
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
