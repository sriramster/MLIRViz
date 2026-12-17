'use strict';

// Find in all passes: count, per snapshot, the body lines that match a query.

let SEARCH_LINE_CAP = 1 << 20; // only the first 1M characters of a line are searched (skips the inside of huge weights)
const setLineCap = (n = 1 << 20) => { SEARCH_LINE_CAP = n; }; // for tests

/**
 * Query -> { test(line), ranges(line) -> [[start, end), ...] }, or null if empty.
 * Plain text matches literally; /.../flags is a regular expression (throws if invalid).
 */
function makeMatcher(query) {
  if (!query) return null;
  const m = /^\/(.+)\/([a-z]*)$/.exec(query);
  if (m) {
    const flags = m[2].replace(/[gy]/g, ''), re = new RegExp(m[1], flags), all = new RegExp(m[1], flags + 'g');
    return {
      test: line => re.test(line),
      ranges: line => [...line.matchAll(all)].filter(x => x[0].length).map(x => [x.index, x.index + x[0].length]),
    };
  }
  return {
    test: line => line.includes(query),
    ranges: line => {
      const out = [];
      for (let i = line.indexOf(query); i >= 0; i = line.indexOf(query, i + query.length)) out.push([i, i + query.length]);
      return out;
    },
  };
}

/** Matching non-blank lines in a snapshot body (parseDump's `ir`). */
function countMatches(ir, matcher) {
  let n = 0;
  for (const l of ir.split('\n')) { const t = l.slice(0, SEARCH_LINE_CAP); if (t && matcher.test(t)) n++; }
  return n;
}

/**
 * Count matching body lines in every indexed snapshot, reading each one's byte range from the File.
 * Returns an Int32Array (one count per snapshot), or null if isCancelled() turned true.
 */
async function searchDump(file, snaps, matcher, onProgress = () => {}, isCancelled = () => false) {
  const counts = new Int32Array(snaps.length);
  const total = snaps.reduce((t, s) => t + (s.end - s.start), 0);
  let done = 0;
  for (let k = 0; k < snaps.length; k++) {
    let n = 0, lineNo = 0, carry = '', skip = false;
    const line = l => {
      if (++lineNo === 1) return; // header
      if (l.endsWith('\r')) l = l.slice(0, -1);
      if (lineNo === 2 && l.startsWith('// Pass options: ')) return;
      l = l.slice(0, SEARCH_LINE_CAP);
      if (l && matcher.test(l)) n++;
    };
    const take = t => {
      for (let a = 0; ;) {
        const nl = t.indexOf('\n', a);
        if (nl < 0) {
          if (!skip) {
            carry += t.slice(a);
            if (carry.length > SEARCH_LINE_CAP) { line(carry); carry = ''; skip = true; } // long line: search its start now
          }
          return;
        }
        if (skip) skip = false; else line(carry + t.slice(a, nl));
        carry = '';
        a = nl + 1;
      }
    };
    const dec = new TextDecoder(), reader = file.slice(snaps[k].start, snaps[k].end).stream().getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      if (isCancelled()) { reader.cancel(); return null; }
      take(dec.decode(value, { stream: true }));
      done += value.length;
      onProgress(done, total);
    }
    take(dec.decode());
    if (!skip && carry) line(carry);
    counts[k] = n;
  }
  return counts;
}

if (typeof module !== 'undefined') module.exports = { makeMatcher, countMatches, searchDump, setLineCap };
