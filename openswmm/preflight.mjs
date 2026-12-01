/**
 * The 2D pre-flight (interaction phase O3), as the desktop's before a run (openswmm.gui swmmvis.cpp
 * runSimulationForGeneration and twoDMeshResolves): a model with 2D surface routing enabled whose mesh does not
 * resolve would run 1D-only without saying so, so the run asks first and offers a 1D-only run. Pure functions, no DOM.
 *
 * - Enabled: the desktop reads its per-project 2D module checkbox; the browser has none, so a deck with a [2D_*]
 *   section other than [2D_OPTIONS] asks for 2D. The engine writes [2D_OPTIONS], with its defaults, into every deck it
 *   rewrites (a 1D one too), so that section alone says nothing.
 * - Resolves, as the desktop checks it (it does not read the mesh): the deck has an inline mesh ([2D_VERTICES] with
 *   [2D_TRIANGLES] or [2D_QUADS]), or the first record of its [2D_MESH_FILE] is FILE with a path, relative to the
 *   deck's folder, that is one of the project's files.
 * - Not for a run in separate 1D and 2D instances (the desktop skips its component runs).
 *
 * The 1D-only run takes the deck without its [2D_*] sections, for that run only: the engine refuses to open a deck
 * whose [2D_MESH_FILE] names a file that is not there, and runs 1D-only without a mesh. The project keeps them.
 */

const header = /^\s*\[([^\]]*)\]/;
const surfaceSection = (name) => /^2D_/i.test(name);
const enabling = (name) => surfaceSection(name) && name !== "2D_OPTIONS";

/** The upper-case section names a deck's lines open, in order. */
function headers(lines) {
  return lines.map((line) => header.exec(line)?.[1].trim().toUpperCase()).filter(Boolean);
}

/** The path of a deck's [2D_MESH_FILE] (its first record, FILE <path>, quotes removed), or null. */
export function meshFileOf(text) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => header.exec(line)?.[1].trim().toUpperCase() === "2D_MESH_FILE");
  if (at < 0) return null;
  for (const line of lines.slice(at + 1)) {
    const record = line.split(";")[0].trim();
    if (!record) continue;
    const m = /^FILE\s+(.+)$/i.exec(record);
    return m ? m[1].trim().replace(/^"(.*)"$/, "$1") : null; // a section or another record first: no file
  }
  return null;
}

/** `path` relative to the folder `dir` ("" for the project's root, else ending in "/"), or null outside the project. */
function inProject(dir, path) {
  if (path.startsWith("/")) return null;
  const parts = [];
  for (const part of (dir + path).split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/**
 * What the pre-flight finds for a project (`{entry, inputs, split}`): `enabled` (its deck has a [2D_*] section other
 * than [2D_OPTIONS]), `sections` (those sections), `resolves` (an inline mesh, or a [2D_MESH_FILE] that is one of the project's files),
 * `meshFile` (that reference as written, or null) and `warn` (enabled, not resolved, one engine instance).
 */
export function surfacePreflight(project) {
  const text = new TextDecoder().decode(project.inputs[project.entry]);
  const sections = [...new Set(headers(text.split(/\r?\n/)).filter(enabling))];
  const has = (name) => sections.includes(name);
  const meshFile = meshFileOf(text);
  const dir = project.entry.slice(0, project.entry.lastIndexOf("/") + 1);
  const file = meshFile && inProject(dir, meshFile);
  const resolves = (has("2D_VERTICES") && (has("2D_TRIANGLES") || has("2D_QUADS"))) || (!!file && Object.hasOwn(project.inputs, file));
  const enabled = sections.length > 0;
  return { enabled, sections, resolves, meshFile, warn: enabled && !resolves && !project.split };
}

/** The project a 1D-only run takes: the same, with its deck's [2D_*] sections left out. */
export function oneDimensional(project) {
  const lines = new TextDecoder().decode(project.inputs[project.entry]).split(/(?<=\n)/);
  let keep = true;
  const deck = lines.filter((line) => {
    const name = header.exec(line)?.[1].trim();
    if (name !== undefined) keep = !surfaceSection(name);
    return keep;
  });
  return { ...project, inputs: { ...project.inputs, [project.entry]: new TextEncoder().encode(deck.join("")) } };
}
