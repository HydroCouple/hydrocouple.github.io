/**
 * The Assign Infiltration to Selection dialog (view, interaction phase A2), as the desktop's
 * (infilassigntoselectiondialog.cpp): one infiltration row — the method, its parameters (retitled and
 * shown by the method) and where the water goes — for the cells selected on the map, written as per-cell
 * overrides or, when every selected cell shares one tag, as that region's default. The session checks and
 * writes it (cell-groups.mjs assignInfiltration); this view gathers the row.
 */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/**
 * @param {object} o
 * @param {{count: number, elsewhere: number, tag: string, methods: Array<[string, string, Array<string|null>]>,
 *   slotLabels: object, destinations: Array<[number, string]>, row: {method: string, params: Array<number|string>, dest: number}}} o.data
 * @param {(values) => Promise<string|void>} o.onApply writes the row; a message when nothing was applied
 * @param {() => void} o.onCancel
 */
export function infilAssignView({ data, onApply, onCancel }) {
  const method = el("select", { ariaLabel: "Method" });
  for (const [m, label] of data.methods) method.add(new Option(label, m));
  method.value = data.row.method;
  const params = [0, 1, 2, 3, 4].map((k) => {
    const input = el("input", { type: "number", step: "any", value: data.row.params[k] ?? "" }),
      caption = el("span"),
      row = el("label", { className: "prop" }, caption, input);
    return { input, caption, row };
  });
  const sync = () => {
    const slots = data.methods.find(([m]) => m === method.value)[2];
    params.forEach(({ input, caption, row }, k) => {
      row.hidden = !slots[k];
      caption.textContent = slots[k] ? data.slotLabels[slots[k]] : "";
      input.setAttribute("aria-label", slots[k] ? data.slotLabels[slots[k]] : "P" + (k + 1));
    });
  };
  method.onchange = sync;
  sync();
  const dest = el("select", { ariaLabel: "Destination" });
  for (const [d, label] of data.destinations) {
    const o = new Option(label, d);
    o.disabled = d === 2; // obsolete: Assign Groundwater owns it
    dest.add(o);
  }
  dest.value = String(data.row.dest === 2 ? 0 : data.row.dest);
  const group = Math.random().toString(36).slice(2, 8);
  const radio = (value, label, checked, disabled = false) => {
    const input = el("input", { type: "radio", name: "write-" + group, value, checked, disabled, ariaLabel: label });
    return [input, el("label", { className: "check" }, input, el("span", { textContent: label }))];
  };
  const [cellsInput, cellsRow] = radio("cells", "Per-cell overrides", true);
  const [, tagRow] = radio("tag", data.tag ? 'Region defaults — tag "' + data.tag + '"' : "Region defaults (by tag)", false, !data.tag);
  const selected = data.count + " cell" + (data.count === 1 ? "" : "s") + " selected.",
    elsewhere = data.elsewhere ? " " + data.elsewhere + " of them take no surface infiltration (the aquifer owns it, or infiltration is off): per-cell overrides skip them." : "";
  const status = el("p", { className: "hint", role: "status", textContent: selected + elsewhere });
  const apply = el("button", { type: "button", className: "primary", textContent: "Apply" });
  const cancel = el("button", { type: "button", textContent: "Cancel" });
  cancel.onclick = onCancel;
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      const values = { method: method.value, dest: Number(dest.value), writeAs: cellsInput.checked ? "cells" : "tag", ...Object.fromEntries(params.map(({ input }, k) => ["p" + (k + 1), input.value === "" ? "" : Number(input.value)])) };
      const message = await onApply(values);
      if (message) status.textContent = message;
    } catch (e) {
      status.textContent = e.message || String(e);
    } finally {
      apply.disabled = false;
    }
  };
  return el(
    "div",
    { className: "record-editor infil-assign" },
    el("p", { className: "hint", textContent: "Infiltration model applied to the selected cells: a method, its parameters and where the infiltrated water goes." }),
    el("label", { className: "prop" }, el("span", { textContent: "Method" }), method),
    ...params.map((p) => p.row),
    el("label", { className: "prop", title: "Where surface infiltration goes. For legacy 2D Aquifer rows, review infiltration ownership in Assign Groundwater." }, el("span", { textContent: "Destination" }), dest),
    el(
      "fieldset",
      {},
      el("legend", { textContent: "Write as" }),
      cellsRow,
      el("p", { className: "hint", textContent: "One [2D_INFILTRATION] row per selected cell: the cells stop inheriting their tag's default." }),
      tagRow,
      el("p", { className: "hint", textContent: "One [2D_INFILTRATION_DEFAULTS] row for the region the selected cells share, so a later region-level edit still reaches them. Offered only when every selected cell carries the same tag." }),
    ),
    status,
    el("div", { className: "actions end" }, cancel, apply),
  );
}
