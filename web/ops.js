'use strict';

// Op counts per snapshot. The printer puts one op per line, so an op is a line whose first word, after any
// "%results = ", is an op name: `arith.addi`, `"test.op"` (generic form), `return`, `module`. Lines like `}`,
// `^bb0(...)`, `#map = ...`, comments and `key: value` lines in resource blobs are not ops.
// Works on bytes so the indexer can use the start of each line it already keeps.

const OPS_SCAN_BYTES = 4096; // only the start of a line is looked at (same as HEAD_BYTES in dumpindex.js)
const isOpStart = b => (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 95;
const isOpChar = b => isOpStart(b) || (b >= 48 && b <= 57) || b === 46 || b === 36;
const OPS_NAMES = new Map(); // hash of name bytes -> name string, so each line doesn't build a new string

/** The name in u8[i, j) as a string, reusing an earlier equal string. */
function nameAt(u8, i, j) {
  let h = 0x811c9dc5;
  for (let k = i; k < j; k++) h = Math.imul(h ^ u8[k], 0x01000193);
  const s = OPS_NAMES.get(h);
  if (s !== undefined && s.length === j - i) {
    let k = 0;
    while (k < s.length && s.charCodeAt(k) === u8[i + k]) k++;
    if (k === s.length) return s;
  }
  let t = '';
  for (let k = i; k < j; k++) t += String.fromCharCode(u8[k]);
  if (OPS_NAMES.size > 1e5) OPS_NAMES.clear();
  OPS_NAMES.set(h, t);
  return t;
}

/** Op name on the line u8[0, len), or null. */
function opName(u8, len) {
  let i = 0;
  while (i < len && (u8[i] === 32 || u8[i] === 9)) i++;
  if (i < len && u8[i] === 37) { // "%0 = ", "%0:2 = ", "%a, %b = "
    while (i + 2 < len && !(u8[i] === 32 && u8[i + 1] === 61 && u8[i + 2] === 32)) i++;
    if (i + 2 >= len) return null;
    i += 3;
  }
  if (i >= len) return null;
  if (u8[i] === 34) {
    let j = i + 1;
    while (j < len && u8[j] !== 34) j++;
    return j < len && j > i + 1 ? nameAt(u8, i + 1, j) : null;
  }
  if (!isOpStart(u8[i])) return null;
  let j = i;
  while (j < len && isOpChar(u8[j])) j++;
  if (j < len && u8[j] === 58) return null; // "dialect_resources: {", "w0: ..."
  return nameAt(u8, i, j);
}

/** Map op name -> count for a snapshot's text. */
function countOps(text) {
  const enc = new TextEncoder(), counts = new Map();
  if (!text) return counts;
  for (const line of text.split('\n')) {
    const b = enc.encode(line), name = opName(b, Math.min(b.length, OPS_SCAN_BYTES));
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return counts;
}

if (typeof module !== 'undefined') module.exports = { opName, countOps };
