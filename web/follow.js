'use strict';
/* global opName, readSnapshot */

// Follow one op through the passes by its source location (dumps made with --mlir-print-debuginfo).
// An op's location is the `loc(...)` at the end of its line, or, for an op with regions, at the end of the line
// that closes them (`} -> tensor<4xf32> loc(#loc3)`). `#locN = loc(...)` aliases are printed after the module.

const LOC_ALIAS = /^(#loc[\w$.-]*) = loc\((.*)\)\s*$/;
const LEAF = /"(?:[^"\\]|\\.)*":\d+:\d+/g; // "file":line:col
const enc = new TextEncoder(), lineBuf = new Uint8Array(3 * 4096); // opName only needs the start of a line

/** Count of '{' minus '}' outside string literals. */
function netBraces(line) {
  let n = 0, inStr = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; } else if (c === '"') inStr = true;
    else if (c === '{') n++; else if (c === '}') n--;
  }
  return n;
}

/** The text inside a `loc(...)` that ends the line, or null. */
function trailingLoc(line) {
  const t = line.trimEnd();
  if (!t.endsWith(')')) return null;
  const i = t.lastIndexOf(' loc(');
  if (i < 0) return null;
  const inner = t.slice(i + 5, -1);
  let depth = 0, inStr = false;
  for (let k = 0; k < inner.length; k++) {
    const c = inner[k];
    if (inStr) { if (c === '\\') k++; else if (c === '"') inStr = false; } else if (c === '"') inStr = true;
    else if (c === '(') depth++; else if (c === ')' && --depth < 0) return null;
  }
  return depth === 0 ? inner : null;
}

/**
 * Every op in a snapshot's text: [{ start, end, op, loc }] in line order. start/end: 0-based first and last line;
 * loc: the location with #loc aliases replaced by their text, or null if the op has none.
 */
function opLocations(text) {
  const lines = text.split('\n'), aliases = new Map();
  for (const l of lines) { const m = LOC_ALIAS.exec(l); if (m) aliases.set(m[1], m[2]); }
  const resolved = new Map();
  const resolve = (loc, depth = 0) => loc.replace(/#loc[\w$.-]*/g, a => {
    if (!aliases.has(a) || depth > 50) return a;
    if (!resolved.has(a)) resolved.set(a, resolve(aliases.get(a), depth + 1));
    return resolved.get(a);
  });
  const out = [], open = []; // open: region ops waiting for their closing line, with the depth they started at
  let depth = 0;
  lines.forEach((line, i) => {
    if (LOC_ALIAS.test(line)) return;
    const op = opName(lineBuf, enc.encodeInto(line.slice(0, 4096), lineBuf).written), net = netBraces(line);
    if (op && net > 0) open.push({ start: i, op, depth });
    else if (op) { const l = trailingLoc(line); out.push({ start: i, end: i, op, loc: l && resolve(l) }); }
    depth += net;
    if (!op && net < 0 && open.length && depth <= open[open.length - 1].depth) {
      const o = open.pop(), l = trailingLoc(line);
      out.push({ start: o.start, end: i, op: o.op, loc: l && resolve(l) });
    }
  });
  return out.sort((x, y) => x.start - y.start);
}

/** The file:line:col parts of a location; a location without any (e.g. `"relu"`) is its own single part. */
function locLeaves(loc) {
  const m = loc.match(LEAF);
  if (m) return [...new Set(m)];
  return loc && loc !== 'unknown' ? [loc] : [];
}

/** `loc:"m.py":2:4 "m.py":3:4` -> its location parts; null if the query is not a loc: query. */
function parseLocQuery(q) {
  if (!q.startsWith('loc:')) return null;
  const rest = q.slice(4).trim();
  return rest.match(LEAF) || (rest ? [rest] : []);
}

/** Records (from opLocations) whose location shares a part with `leaves`. */
function matchingOps(records, leaves) {
  const want = new Set(leaves);
  return records.filter(r => r.loc && locLeaves(r.loc).some(l => want.has(l)));
}

/**
 * For every indexed snapshot, the ops whose location shares a part with `leaves`.
 * Returns { counts: Int32Array, names: [sorted op names per snapshot], fused: Uint8Array (a match has a fused loc) },
 * or null if cancelled. Reads each snapshot with weights stripped (they don't matter here, and it keeps big ones readable).
 */
async function followDump(file, snaps, leaves, onProgress = () => {}, isCancelled = () => false) {
  const counts = new Int32Array(snaps.length), fused = new Uint8Array(snaps.length), names = [];
  const total = snaps.reduce((t, s) => t + (s.end - s.start), 0);
  let done = 0;
  for (let k = 0; k < snaps.length; k++) {
    if (isCancelled()) return null;
    const { ir } = await readSnapshot(file, snaps[k], true);
    // A location part always appears literally (inline or in a #loc alias), so a snapshot without any can be skipped.
    const m = leaves.some(l => ir.includes(l)) ? matchingOps(opLocations(ir), leaves) : [];
    counts[k] = m.length;
    names.push([...new Set(m.map(r => r.op))].sort());
    fused[k] = m.some(r => r.loc.includes('fused')) ? 1 : 0;
    done += snaps[k].end - snaps[k].start;
    onProgress(done, total);
  }
  return { counts, names, fused };
}

if (typeof module !== 'undefined') module.exports = { opLocations, locLeaves, parseLocQuery, matchingOps, followDump, netBraces };
