/**
 * The "Where your files are" panel (Plan D2, view): where the project's inputs and outputs are kept (this browser's
 * storage on this device, never uploaded), the storage used, the files with their sizes (each downloads; a hot-start
 * file can be inspected), how to export or clear them, and what leaves this device. Built from storage.mjs; actions
 * are the caller's.
 */
import { databaseName, formatBytes, networkUses } from "./storage.mjs";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/**
 * @param summary storageSummary(project, run)
 * @param estimate navigator.storage.estimate()'s {usage, quota}, or null where the browser has none
 * @param persisted navigator.storage.persisted(), or null
 * @param site this page's host (location.host)
 * @param on {download(path, bytes), inspect(path, bytes), isHotStart(bytes), pickHotStart(), exportProject()}
 */
export function storagePanel({ summary, estimate, persisted, site, on }) {
  const root = el("div", { className: "storage-panel" });
  // Where.
  const where = el(
    "div",
    { className: "storage-where", role: "note" },
    el("b", { textContent: "On this device, in this browser" }),
    el("p", {
      textContent:
        "Inputs and outputs are kept in this browser's storage for " + site + " on this device (the IndexedDB database “" + databaseName +
        "”, with your last five projects and each one's last run). The engine reads and writes them in this page's memory, and the workbench never uploads them.",
    }),
  );
  if (estimate?.usage != null)
    where.append(el("p", { className: "storage-used", textContent: "This site uses " + formatBytes(estimate.usage) + " of this device's storage, including the workbench's own files kept for offline use" + (estimate.quota ? " (the browser allows up to " + formatBytes(estimate.quota) + ")." : ".") }));
  if (persisted != null)
    where.append(el("p", { textContent: persisted ? "This browser keeps it until you remove it." : "The browser may clear it when the device runs low on space: export a project to keep a copy." }));
  root.append(where);
  // Actions.
  const exportButton = el("button", { type: "button", textContent: "Export project (ZIP)" }),
    pick = el("button", { type: "button", textContent: "Inspect a hot-start file…" });
  exportButton.onclick = () => on.exportProject();
  pick.onclick = () => on.pickHotStart();
  root.append(el("div", { className: "storage-actions" }, exportButton, pick));
  // The files.
  for (const [title, files, none] of [
    ["Inputs", summary?.inputs ?? [], "No project open."],
    ["Outputs", summary?.outputs ?? [], "None yet: run the model."],
  ]) {
    const total = files.reduce((s, f) => s + f.bytes, 0);
    root.append(el("h3", { textContent: title + (files.length ? " · " + files.length + (files.length === 1 ? " file" : " files") + " · " + formatBytes(total) : "") }));
    const ul = el("ul");
    root.append(ul);
    if (!files.length) root.append(el("p", { className: "hint", textContent: none }));
    for (const { path, bytes, data } of files) {
      const a = el("button", { type: "button", textContent: path + " · " + bytes.toLocaleString() + " B" }),
        li = el("li", {}, a);
      a.onclick = () => on.download(path, data);
      if (on.isHotStart(data)) {
        const inspect = el("button", { type: "button", textContent: "Inspect" });
        inspect.setAttribute("aria-label", "Inspect " + path);
        inspect.onclick = () => on.inspect(path, data);
        li.append(" ", inspect);
      }
      ul.append(li);
    }
  }
  root.append(el("p", { className: "hint", textContent: "A file's button downloads a copy. Export project saves them all as one ZIP to your downloads folder. To remove kept projects, use File › Recent projects, or clear this site's data in your browser's settings." }));
  // What leaves this device.
  root.append(el("h3", { textContent: "What leaves this device" }));
  const net = el("ul", { className: "storage-network" });
  net.append(el("li", {}, el("b", { textContent: "Never sent: " }), "model files, results and exports."));
  net.append(el("li", {}, el("b", { textContent: "The workbench itself: " }), "its pages, the engine and the examples are downloaded from " + site + " and kept for offline use; nothing is uploaded to it."));
  for (const u of networkUses) net.append(el("li", {}, el("b", { textContent: u.what + ": " }), u.who + ". " + u.sees + " ", el("code", { className: "hosts", textContent: u.hosts.join(", ") })));
  root.append(net);
  return root;
}
