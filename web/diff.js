'use strict';

// Line diff (Myers O(ND)) after trimming the common prefix/suffix.
// Returns ops: {t:'=', a, b} | {t:'-', a} | {t:'+', b} with 0-based line indices.
// If the edit distance is too large for the memory budget, falls back to "replace the middle".
const MAX_TRACE_CELLS = 3e7;

function diffLines(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }

  const ops = [];
  for (let i = 0; i < s; i++) ops.push({ t: '=', a: i, b: i });
  const mid = myers(a, s, ea, b, s, eb);
  if (mid) ops.push(...mid);
  else {
    for (let i = s; i < ea; i++) ops.push({ t: '-', a: i });
    for (let j = s; j < eb; j++) ops.push({ t: '+', b: j });
  }
  for (let i = ea, j = eb; i < a.length; i++, j++) ops.push({ t: '=', a: i, b: j });
  return ops;
}

function myers(a, a0, a1, b, b0, b1) {
  const n = a1 - a0, m = b1 - b0, max = n + m, off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    if ((d + 1) * v.length > MAX_TRACE_CELLS) return null;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, off, n, m, a0, b0);
    }
  }
  return null; // unreachable
}

function backtrack(trace, off, n, m, a0, b0) {
  const out = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d], k = x - y;
    const pk = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? k + 1 : k - 1;
    const px = v[off + pk], py = px - pk;
    while (x > px && y > py) { x--; y--; out.push({ t: '=', a: a0 + x, b: b0 + y }); }
    if (d > 0) {
      if (x === px) out.push({ t: '+', b: b0 + py });
      else out.push({ t: '-', a: a0 + px });
    }
    x = px; y = py;
  }
  return out.reverse();
}

if (typeof module !== 'undefined') module.exports = { diffLines };
