// The rule-based renderer's expressions (interaction phase V4c): the desktop's grammar and comparisons
// (render/expressionevaluator.cpp), "double-quoted" and any-case field names, NULL, LIKE, the errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRule } from "../rules-expr.mjs";

const row = { tag: "Trunk", max_depth: 3.5, invert_elev: 100, shape: "CIRCULAR", "outfall type": "FREE", note: "", empty: null, count: "12" };
const holds = (expr, r = row) => parseRule(expr).test((name) => r[Object.keys(r).find((k) => k.toLowerCase() === name)]);

test("comparisons, AND / OR / NOT, parentheses and keywords in any case", () => {
  assert.equal(holds("max_depth > 3"), true);
  assert.equal(holds("max_depth >= 3.5 and invert_elev = 100"), true);
  assert.equal(holds("max_depth < 3 OR tag = 'Trunk'"), true);
  assert.equal(holds("NOT tag = 'Trunk'"), false);
  assert.equal(holds("!(max_depth > 10)"), true);
  assert.equal(holds("(max_depth > 10 or invert_elev < 0) and tag = 'Trunk'"), false);
  assert.equal(holds("tag <> 'trunk'"), true, "text compares with case");
  assert.equal(holds("count > 9"), true, "numbers held as text compare as numbers");
  assert.equal(holds("tag > 'S'"), true, "text against text in order");
  assert.equal(holds("max_depth = -1.5"), false);
  assert.equal(holds("MAX_DEPTH > 3"), true, "field names in any case");
  assert.equal(holds('"outfall type" = \'FREE\''), true, "a double-quoted field name may hold a space");
  assert.equal(holds("name = 'it''s'", { name: "it's" }), true, "'' is a quote");
});

test("NULL, LIKE, a bare value and an empty expression", () => {
  assert.equal(holds("empty IS NULL"), true);
  assert.equal(holds("missing IS NULL"), true, "a field the object does not have is NULL");
  assert.equal(holds("tag IS NOT NULL"), true);
  assert.equal(holds("empty = 1"), false, "a comparison with NULL is false");
  assert.equal(holds("empty != 1"), true, "except !=");
  assert.equal(holds("shape LIKE 'CIRC%'"), true);
  assert.equal(holds("shape LIKE 'circ%'"), false, "LIKE counts case");
  assert.equal(holds("shape LIKE 'CIRCULA_'"), true);
  assert.equal(holds("shape LIKE 'IRC'"), false, "the whole text");
  assert.equal(holds("tag"), true, "nonempty text is true");
  assert.equal(holds("note"), false, "empty text is false");
  assert.equal(holds("invert_elev"), true, "a nonzero number is true");
  assert.equal(holds(""), true, "an empty expression holds for every object");
  assert.deepEqual(parseRule("tag = 'a' and MAX_DEPTH > 1 or \"Outfall Type\" IS NULL").fields, ["tag", "max_depth", "outfall type"]);
});

test("what cannot be read says why", () => {
  assert.throws(() => parseRule("max_depth >"), /ends too soon/);
  assert.throws(() => parseRule("tag = 'open"), /not closed with '/);
  assert.throws(() => parseRule("(tag = 'a'"), /\( is not closed/);
  assert.throws(() => parseRule("tag = NULL"), /Expected a value/);
  assert.throws(() => parseRule("tag IS 'a'"), /IS needs NULL/);
  assert.throws(() => parseRule("shape LIKE CIRC"), /LIKE needs a 'quoted' pattern/);
  assert.throws(() => parseRule("max_depth > 1 2"), /Not understood: 2/);
  assert.throws(() => parseRule("depth # 2"), /Not understood at "# 2"/);
});
