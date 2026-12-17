'use strict';
/* global diffLines, normalizeLines, opLocations, locLeaves */

// Pinned ops: an op is found again in another snapshot of its IR unit by carrying its line through the line diff of
// each pair of consecutive snapshots (the same diff the views use). Where a snapshot rewrote the line, it falls back to
// an op sharing a source location part (needs --mlir-print-debuginfo), preferring one with the same op name.

/** Line maps between two snapshot texts: ab[a line] = b line, ba[b line] = a line, -1 where the diff has none. */
function lineMap(textA, textB, ssa) {
  const a = textA ? textA.replace(/\n$/, '').split('\n') : [], b = textB.replace(/\n$/, '').split('\n');
  const ab = new Int32Array(a.length).fill(-1), ba = new Int32Array(b.length).fill(-1);
  for (const o of ssa ? diffLines(normalizeLines(a), normalizeLines(b)) : diffLines(a, b)) {
    if (o.t === '=') { ab[o.a] = o.b; ba[o.b] = o.a; }
  }
  return { ab, ba };
}

/**
 * The op starting at `line` of textFrom, found in textTo by a shared location part: its first line, or -1. Prefers ops
 * whose line the diff left unmatched (`matched[line] < 0`: new or rewritten; an unchanged op that happens to share the
 * location is someone else's twin), then ones with the same op name.
 */
function byLocation(textFrom, line, textTo, matched) {
  const from = opLocations(textFrom).find(x => x.start === line);
  const leaves = from && from.loc ? locLeaves(from.loc) : [];
  if (!leaves.length) return -1;
  const cands = opLocations(textTo).filter(x => x.loc && locLeaves(x.loc).some(l => leaves.includes(l)));
  const free = cands.filter(x => matched[x.start] < 0), pool = free.length ? free : cands;
  const best = pool.find(x => x.op === from.op) || pool[0];
  return best ? best.start : -1;
}

/**
 * Carries `line` of the snapshot at chain position `from` to position `to` (either direction), one step at a time.
 * mapAt(k): lineMap of positions k and k+1; textAt(k): the text at position k (only read for the location fallback).
 * Returns { line (-1 if lost), lostAt (first position without the op, or -1), viaLoc (a step used the location) }.
 */
async function traceLine(from, line, to, mapAt, textAt) {
  const dir = to > from ? 1 : -1;
  let viaLoc = false;
  for (let k = from; k !== to && line >= 0; k += dir) {
    const m = await mapAt(dir > 0 ? k : k - 1), next = (dir > 0 ? m.ab : m.ba)[line];
    if (next >= 0) { line = next; continue; }
    const l = byLocation(await textAt(k), line, await textAt(k + dir), dir > 0 ? m.ba : m.ab);
    if (l < 0) return { line: -1, lostAt: k + dir, viaLoc };
    line = l; viaLoc = true;
  }
  return { line, lostAt: -1, viaLoc };
}

if (typeof module !== 'undefined') module.exports = { lineMap, byLocation, traceLine };
