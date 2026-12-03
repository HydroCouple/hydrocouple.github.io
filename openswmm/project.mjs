const text = new TextEncoder();
function validPath(name) {
  if (
    typeof name !== "string" ||
    /[\\:\x00-\x1f]/.test(name) ||
    name.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw new Error("Invalid archive path");
  return name;
}
export async function zipLibrary() {
  const bundle = await import("./vendor/zip/jszip.min.js");
  return bundle.default || globalThis.JSZip;
}
const sameBytes = (a, b) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
export async function pack(project, run) {
  const Zip = await zipLibrary(),
    zip = new Zip();
  const meta = {
    format: "openswmm-workbench",
    version: 1,
    name: project.name,
    entry: project.entry,
    anchor: project.anchor,
    split: project.split,
    inputs: Object.keys(project.inputs),
  };
  for (const [name, data] of Object.entries(project.inputs))
    zip.file("inputs/" + validPath(name), data);
  // Scenarios (snapshots of the model's inputs): an input identical to the project's points at it, others are stored
  // under scenarios/<index>/.
  if (project.scenarios?.length)
    meta.scenarios = project.scenarios.map((s, i) => {
      const files = {};
      for (const [name, data] of Object.entries(s.inputs)) {
        const own = project.inputs[name];
        if (own && sameBytes(own, data)) files[name] = "inputs/" + validPath(name);
        else zip.file((files[name] = "scenarios/" + i + "/" + validPath(name)), data);
      }
      return { name: s.name, added: s.added, entry: s.entry, split: !!s.split, inputs: files };
    });
  if (run) {
    const { frames, geometry, files, ...summary } = run;
    meta.run = {
      ...summary,
      outputs: Object.keys(files),
      times: frames.map((f) => f.seconds),
    };
    for (const [name, data] of Object.entries(files))
      zip.file("outputs/" + validPath(name), data);
    if (geometry)
      zip.file(
        "results/geometry.json",
        JSON.stringify({
          x: Array.from(geometry.x),
          y: Array.from(geometry.y),
          cells: geometry.cells,
          links: geometry.links,
        }),
      );
    meta.run.geometry = Boolean(geometry);
    frames.forEach((f, i) => {
      for (const name of ["depth", "u", "v"])
        zip.file(
          "results/" + i + "-" + name + ".bin",
          new Uint8Array(
            f[name].buffer,
            f[name].byteOffset,
            f[name].byteLength,
          ),
        );
    });
  }
  zip.file("project.json", text.encode(JSON.stringify(meta, null, 2)));
  return zip.generateAsync({ type: "blob" });
}
export async function unpack(file) {
  const Zip = await zipLibrary(),
    zip = await Zip.loadAsync(await file.arrayBuffer());
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (
    entries.length > 4000 ||
    entries.reduce((s, f) => s + (f._data?.uncompressedSize || 0), 0) >
      384 * 1024 * 1024
  )
    throw new Error("Project archive exceeds the import budget.");
  const read = async (path, format = "uint8array") => {
    const entry = zip.file(path);
    if (!entry) throw new Error("Project file is missing: " + path);
    return entry.async(format);
  };
  const meta = JSON.parse(await read("project.json", "string"));
  if (
    meta.format !== "openswmm-workbench" ||
    meta.version !== 1 ||
    !Array.isArray(meta.inputs)
  )
    throw new Error("Unsupported project archive");
  const inputs = Object.create(null);
  for (const name of meta.inputs)
    inputs[validPath(name)] = await read("inputs/" + name);
  if (!Object.hasOwn(inputs, validPath(meta.entry)))
    throw new Error("Missing project model");
  const { name, entry, anchor, split } = meta;
  const project = { name, entry, anchor, split, inputs };
  if (Array.isArray(meta.scenarios)) {
    project.scenarios = [];
    for (const s of meta.scenarios) {
      const files = Object.create(null);
      for (const [file, path] of Object.entries(s.inputs || {})) files[validPath(file)] = await read(path);
      project.scenarios.push({ name: s.name, added: s.added, entry: s.entry, split: !!s.split, inputs: files });
    }
  }
  if (!meta.run) return { project, run: null };
  const { outputs, times, geometry: hasGeometry, ...summary } = meta.run;
  if (!Array.isArray(times) || times.length > 2000)
    throw new Error("Invalid playback index");
  const geometry = hasGeometry
    ? JSON.parse(await read("results/geometry.json", "string"))
    : null;
  const cells = geometry?.cells?.length || 0;
  if (
    geometry &&
    (geometry.x.length !== geometry.y.length ||
      geometry.cells.some(
        (c) =>
          c.length < 3 ||
          c.length > 4 ||
          c.some(
            (v) => !Number.isInteger(v) || v < 0 || v >= geometry.x.length,
          ),
      ))
  )
    throw new Error("Invalid mesh in project archive");
  const frames = [],
    files = Object.create(null);
  for (const name of outputs)
    files[validPath(name)] = await read("outputs/" + name);
  for (const [i, seconds] of times.entries()) {
    const frame = { seconds };
    for (const key of ["u", "v", "depth"]) {
      frame[key] = new Float32Array(
        await read("results/" + i + "-" + key + ".bin", "arraybuffer"),
      );
      if (frame[key].length !== cells)
        throw new Error("Playback frame does not match mesh");
    }
    frames.push(frame);
  }
  return { project, run: { ...summary, geometry, files, frames } };
}
/**
 * Recent projects (Plan B2, owner decision: the last five kept in this browser, like the desktop's recent files).
 * IndexedDB "openswmm-workbench" version 2: the store "workspace" holds each project with its last run under the
 * project's id, and "recent" a small entry per project (name, entry deck, last used, bytes, results) so the welcome
 * and File → Recent projects list them without reading the projects. Version 1's single project ("last") becomes
 * the first entry.
 */
export const recentLimit = 5;
/** A new project id. */
export function newProjectId() {
  return globalThis.crypto?.randomUUID?.() ?? "p-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}
/** What a kept project holds, in bytes: its inputs (scenarios' too), its run's files and its 2D frames. */
export function projectBytes(project, run) {
  let n = 0;
  const add = (bytes) => (n += bytes?.byteLength || 0);
  for (const b of Object.values(project?.inputs || {})) add(b);
  for (const s of project?.scenarios || []) for (const b of Object.values(s.inputs || {})) add(b);
  for (const b of Object.values(run?.files || {})) add(b);
  for (const f of run?.frames || []) for (const a of [f.depth, f.u, f.v]) add(a);
  return n;
}
/** A project's entry in the recent list. */
export function recentEntry(project, run, usedAt = Date.now()) {
  return { id: project.id, name: project.name, entry: project.entry, usedAt, bytes: projectBytes(project, run), results: !!run };
}
/** The entries a kept list drops when `id` is kept now: beyond the limit, oldest first. */
export function droppedEntries(entries, id, limit = recentLimit) {
  return entries
    .filter((e) => e.id !== id)
    .sort((a, b) => b.usedAt - a.usedAt)
    .slice(limit - 1);
}
let dbPromise;
async function database() {
  if (!dbPromise)
    dbPromise = new Promise((ok, no) => {
      const req = indexedDB.open("openswmm-workbench", 2);
      req.onupgradeneeded = (e) => {
        const db = req.result;
        if (e.oldVersion < 1) db.createObjectStore("workspace");
        if (e.oldVersion >= 2) return;
        const recent = db.createObjectStore("recent"),
          workspace = req.transaction.objectStore("workspace");
        const last = workspace.get("last");
        last.onsuccess = () => {
          const kept = last.result;
          if (!kept?.project) return;
          const project = { ...kept.project, id: kept.project.id || newProjectId() };
          workspace.put({ project, run: kept.run }, project.id);
          recent.put(recentEntry(project, kept.run), project.id);
          workspace.delete("last");
        };
      };
      req.onsuccess = () => ok(req.result);
      req.onerror = () => no(req.error);
    });
  return dbPromise;
}
/** Run `body(stores)` in one transaction over both stores; resolves with what `body` set as the result. */
async function transaction(mode, body) {
  const db = await database();
  return new Promise((ok, no) => {
    const tx = db.transaction(["workspace", "recent"], mode);
    let result;
    body({ workspace: tx.objectStore("workspace"), recent: tx.objectStore("recent") }, (value) => (result = value));
    tx.oncomplete = () => ok(result);
    tx.onabort = () => no(tx.error);
    tx.onerror = () => no(tx.error);
  });
}
/** The projects kept in this browser, most recently used first. */
export function recentProjects() {
  return transaction("readonly", ({ recent }, done) => {
    const all = recent.getAll();
    all.onsuccess = () => done(all.result.sort((a, b) => b.usedAt - a.usedAt));
  });
}
/** Keep a project (it has an id) with its run, as the most recent; the oldest beyond the limit are dropped. */
export async function save(project, run) {
  if (!project?.id) throw new Error("A project needs an id to be kept.");
  const entries = await recentProjects();
  return transaction("readwrite", ({ workspace, recent }) => {
    workspace.put({ project, run }, project.id);
    recent.put(recentEntry(project, run), project.id);
    for (const e of droppedEntries(entries, project.id)) {
      workspace.delete(e.id);
      recent.delete(e.id);
    }
  });
}
/** A kept project, `{project, run}`, now the most recently used; undefined when it is no longer kept. */
export function reopen(id) {
  return transaction("readwrite", ({ workspace, recent }, done) => {
    const kept = workspace.get(id),
      entry = recent.get(id);
    kept.onsuccess = () => done(kept.result);
    entry.onsuccess = () => entry.result && recent.put({ ...entry.result, usedAt: Date.now() }, id);
  });
}
/** Remove a kept project. */
export function forget(id) {
  return transaction("readwrite", ({ workspace, recent }) => {
    workspace.delete(id);
    recent.delete(id);
  });
}
