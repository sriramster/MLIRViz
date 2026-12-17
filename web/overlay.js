'use strict';

// Data overlay: numbers per source location (e.g. profiler time), matched to ops through their loc(...) parts.

/** `"m.py":12:3` or `m.py:12:3` -> `m.py:12:3` (quotes dropped, so both spellings match). */
const normLoc = s => s.replace(/"/g, '').trim();
/** `/abs/dir/m.py:12:3` -> `m.py:12:3` (folders dropped, / or \\). */
const baseLoc = k => k.replace(/^.*[/\\]/, '');

/**
 * Index for matching by file name only: file-name key -> the data's full key. A file name that stands for
 * different paths in the data (a/m.py and b/m.py) is left out, and listed in `ambiguous`.
 */
function byFileName(values) {
  const map = new Map(), ambiguous = new Set();
  for (const k of values.keys()) {
    const b = baseLoc(k);
    if (map.has(b) && map.get(b) !== k) ambiguous.add(b);
    else map.set(b, k);
  }
  for (const b of ambiguous) map.delete(b);
  return { map, ambiguous };
}

/**
 * Parses CSV (`location,value` per line; split at the last comma or tab; an optional header row names the metric;
 * blank and `#` lines skipped) or a JSON object `{location: value}`.
 * Returns { name, values: Map(normalized location -> number), bad: lines that could not be read,
 * byName / ambiguous: from byFileName }.
 */
function parseOverlay(text) {
  const values = new Map();
  let name = 'value', bad = 0;
  const add = (k, v) => { const key = normLoc(String(k)); values.set(key, (values.get(key) || 0) + v); };
  const t = text.trim();
  if (t.startsWith('{')) {
    for (const [k, v] of Object.entries(JSON.parse(t))) {
      if (typeof v === 'number' && Number.isFinite(v)) add(k, v); else bad++;
    }
    return { name, values, bad, ...named(values) };
  }
  t.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith('#')) return;
    const cut = Math.max(line.lastIndexOf(','), line.lastIndexOf('\t'));
    const k = cut > 0 ? line.slice(0, cut) : '', raw = cut > 0 ? line.slice(cut + 1).trim() : '', v = Number(raw);
    if (cut > 0 && raw && Number.isFinite(v)) add(k, v);
    else if (i === 0 && cut > 0) name = raw.replace(/"/g, '') || name; // header row
    else bad++;
  });
  return { name, values, bad, ...named(values) };
}
const named = values => { const { map, ambiguous } = byFileName(values); return { byName: map, ambiguous }; };

/**
 * An op's value: the sum over its location parts (from locLeaves) of the data for `file:line:col`, or else for
 * `file:line`; failing both, the same by file name only (needs `byName`, see byFileName), so an absolute path on
 * one side still matches a relative one on the other. Returns { value, keys (the data's keys) } or null.
 */
function opValue(leaves, values, byName = null) {
  let value = 0;
  const keys = [];
  for (const l of leaves) {
    const k = normLoc(l), line = k.replace(/:\d+$/, '');
    const key = values.has(k) ? k : values.has(line) ? line
      : byName ? (byName.get(baseLoc(k)) ?? byName.get(baseLoc(line)) ?? null) : null;
    if (key !== null && !keys.includes(key)) { keys.push(key); value += values.get(key); }
  }
  return keys.length ? { value, keys } : null;
}

if (typeof module !== 'undefined') module.exports = { parseOverlay, opValue, normLoc, byFileName };
