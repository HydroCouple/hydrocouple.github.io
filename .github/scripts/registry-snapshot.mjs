// Deploy step: refreshes data/registry.json, the copy of the HydroCouple Registry index that
// registry.html reads, so the site serves the catalogue itself and a visitor's browser asks no
// other server for it. If the published index cannot be read, is not an index, or is older than
// the copy committed with the site, the committed copy is kept and the deploy goes on.
import { readFileSync, writeFileSync } from "node:fs";

const SOURCE = "https://raw.githubusercontent.com/HydroCouple/hydrocouple.registry/index/index.json";
const TARGET = "data/registry.json";

try {
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  const index = JSON.parse(text);
  if (index.schema !== "hydrocouple.registry-index/1" || !Array.isArray(index.components)
      || !Number.isInteger(index.sequence)) {
    throw new Error("the file is not a registry index");
  }
  const committed = JSON.parse(readFileSync(TARGET, "utf8"));
  if (index.sequence < committed.sequence) {
    throw new Error(`sequence ${index.sequence} is older than the committed ${committed.sequence}`);
  }
  writeFileSync(TARGET, text);
  console.log(`Registry snapshot: ${index.components.length} listing(s), sequence ${index.sequence}.`);
} catch (error) {
  console.log(`Registry snapshot kept as committed: ${error.message}.`);
}
