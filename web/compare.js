'use strict';
/* global diffLines */

// Compare two dumps (e.g. two compiler versions running the same pipeline).

/**
 * Line up the pass rows of runs A and B like a text diff on (pass argument, IR unit), so an extra or missing pass
 * doesn't shift everything after it. Returns [{ a, b, status }] in order: a/b are row indices or null;
 * status is 'same' / 'differs' (comparing value() of the snapshots after the pass) or 'onlyA' / 'onlyB'.
 */
function comparePasses(rowsA, snapsA, rowsB, snapsB, value = s => s.hash) {
  const key = r => `${r.passArg}\u0000${r.anchor}`;
  return diffLines(rowsA.map(key), rowsB.map(key)).map(o => {
    if (o.t === '-') return { a: o.a, b: null, status: 'onlyA' };
    if (o.t === '+') return { a: null, b: o.b, status: 'onlyB' };
    const same = value(snapsA[rowsA[o.a].index]) === value(snapsB[rowsB[o.b].index]);
    return { a: o.a, b: o.b, status: same ? 'same' : 'differs' };
  });
}

if (typeof module !== 'undefined') module.exports = { comparePasses };
