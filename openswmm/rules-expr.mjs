/**
 * The expressions of a rule-based renderer (interaction phase V4c), as the desktop's
 * (render/expressionevaluator.cpp): `a OR b`, `a AND b`, `NOT a` (or `!a`), comparisons `= != <> < <= >
 * >=`, `x IS [NOT] NULL`, `x LIKE 'pattern'` (`%` any run, `_` one character, the whole text, case
 * counts), numbers, 'single-quoted' text ('' for a quote), field names, parentheses. Keywords in any
 * case. Two sides compare as numbers when both are numbers, else as text (case counts). A comparison
 * with a missing value (NULL) is false, except `!=` which is true. A bare value is true when it is a
 * nonzero number or nonempty text. The workbench adds "double-quoted" field names and field names in any
 * case (the desktop's are case-sensitive and cannot hold spaces).
 */

/** The tokens of an expression: [{t: "num"|"str"|"id"|"op"|"kw"|"(" |")", v}]; throws on a stray character. */
function tokens(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "(" || c === ")") {
      out.push({ t: c });
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      let v = "";
      i++;
      for (;;) {
        if (i >= text.length) throw new Error(c === "'" ? "Text not closed with '." : 'Field name not closed with ".');
        if (text[i] === c) {
          if (text[i + 1] === c) {
            v += c;
            i += 2;
            continue;
          }
          i++;
          break;
        }
        v += text[i++];
      }
      out.push(c === "'" ? { t: "str", v } : { t: "id", v });
      continue;
    }
    const num = /^-?\d+(\.\d*)?|^-?\.\d+/.exec(text.slice(i));
    if (num && (c !== "-" || !out.length || !["num", "str", "id", ")"].includes(out.at(-1).t))) {
      out.push({ t: "num", v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const op = /^(<=|>=|<>|!=|=|<|>|!)/.exec(text.slice(i));
    if (op) {
      out.push({ t: "op", v: op[0] });
      i += op[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (id) {
      const w = id[0].toUpperCase();
      out.push(["AND", "OR", "NOT", "IS", "NULL", "LIKE"].includes(w) ? { t: "kw", v: w } : { t: "id", v: id[0] });
      i += id[0].length;
      continue;
    }
    throw new Error("Not understood at " + JSON.stringify(text.slice(i, i + 12)) + ".");
  }
  return out;
}

const isNull = (v) => v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));
const asNumber = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const truthy = (v) => !isNull(v) && (typeof v === "boolean" ? v : typeof v === "number" ? v !== 0 : String(v) !== "");
function like(text, pattern) {
  const re = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("%", "[\\s\\S]*").replaceAll("_", "[\\s\\S]");
  return new RegExp("^" + re + "$").test(text);
}
function compare(a, op, b) {
  if (isNull(a) || isNull(b)) return op === "!=" || op === "<>";
  const x = asNumber(a),
    y = asNumber(b);
  const [p, q] = x !== null && y !== null ? [x, y] : [String(a), String(b)];
  switch (op) {
    case "=":
      return p === q;
    case "!=":
    case "<>":
      return p !== q;
    case "<":
      return p < q;
    case "<=":
      return p <= q;
    case ">":
      return p > q;
    default:
      return p >= q;
  }
}

/**
 * A rule's expression, read once: `{test(record) → boolean, fields}` where `record` gives each field's
 * value by name (any case; a missing one is NULL) and `fields` are the names it reads. An empty
 * expression matches everything. Throws with what could not be read.
 */
export function parseRule(text) {
  const toks = tokens(String(text ?? ""));
  const fields = new Set();
  if (!toks.length) return { test: () => true, fields: [] };
  let i = 0;
  const peek = () => toks[i],
    take = () => toks[i++],
    isKw = (w) => peek()?.t === "kw" && peek().v === w;
  const prim = () => {
    const tk = take();
    if (!tk) throw new Error("The expression ends too soon.");
    if (tk.t === "(") {
      const e = or();
      if (take()?.t !== ")") throw new Error("A ( is not closed.");
      return e;
    }
    if (tk.t === "num" || tk.t === "str") return () => tk.v;
    if (tk.t === "id") {
      const name = tk.v.toLowerCase();
      fields.add(name);
      return (r) => r(name);
    }
    throw new Error("Expected a value, a field name or (, found " + (tk.v ?? tk.t) + ".");
  };
  const comp = () => {
    const left = prim();
    if (isKw("IS")) {
      take();
      const not = isKw("NOT") ? (take(), true) : false;
      if (!isKw("NULL")) throw new Error("IS needs NULL or NOT NULL after it.");
      take();
      return (r) => isNull(left(r)) !== not;
    }
    if (isKw("LIKE")) {
      take();
      const p = take();
      if (p?.t !== "str") throw new Error("LIKE needs a 'quoted' pattern after it.");
      return (r) => {
        const v = left(r);
        return !isNull(v) && like(String(v), p.v);
      };
    }
    if (peek()?.t === "op" && peek().v !== "!") {
      const op = take().v,
        right = prim();
      return (r) => compare(left(r), op, right(r));
    }
    return (r) => truthy(left(r));
  };
  const not = () => {
    if (isKw("NOT") || (peek()?.t === "op" && peek().v === "!")) {
      take();
      const e = not();
      return (r) => !e(r);
    }
    return comp();
  };
  const and = () => {
    let e = not();
    while (isKw("AND")) {
      take();
      const a = e,
        b = not();
      e = (r) => a(r) && b(r);
    }
    return e;
  };
  const or = () => {
    let e = and();
    while (isKw("OR")) {
      take();
      const a = e,
        b = and();
      e = (r) => a(r) || b(r);
    }
    return e;
  };
  const root = or();
  if (i < toks.length) throw new Error("Not understood: " + (toks[i].v ?? toks[i].t) + ".");
  return { test: (record) => !!root((name) => record(name)), fields: [...fields] };
}
