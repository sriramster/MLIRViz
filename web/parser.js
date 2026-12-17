'use strict';

// Matches headers written by mlir/lib/Pass/IRPrinting.cpp, e.g.
//   // -----// IR Dump After CSE (cse) //----- //
//   // -----// IR Dump After CSE (cse) ('func.func' operation: @foo) //----- //
//   // -----// IR Dump After Foo Failed (foo) //----- //
const HEADER =
  /^\/\/ -----\/\/ IR Dump (Before|After) (.+?)( Failed)? \(([^()]*)\)(?: \('([^']+)' operation(?:: @(.+?))?\))? \/\/----- \/\/\s*$/;
const PASS_OPTIONS = /^\/\/ Pass options: (.*)$/;

/** Split dump text into snapshots, in order. Text before the first header is ignored. */
function parseDump(text) {
  const snapshots = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = HEADER.exec(line);
    if (m) {
      cur = {
        kind: m[1],
        passName: m[2],
        failed: Boolean(m[3]),
        passArg: m[4],
        opName: m[5] || null,
        symbol: m[6] || null,
        passOptions: null,
        lines: [],
      };
      snapshots.push(cur);
      continue;
    }
    if (!cur) continue;
    const o = cur.lines.length === 0 && cur.passOptions === null && PASS_OPTIONS.exec(line);
    if (o) { cur.passOptions = o[1]; continue; }
    cur.lines.push(line);
  }
  return snapshots.map(({ lines, ...s }) => ({ ...s, ir: lines.join('\n').trim() + '\n' }));
}

/** Identifies which IR unit a snapshot covers (whole module when module-scope printing). */
function anchorKey(s) {
  return s.opName ? `${s.opName}${s.symbol ? ' @' + s.symbol : ''}` : '<module scope>';
}

/**
 * Build timeline rows. Each row diffs a snapshot against the previous snapshot of the same anchor.
 * If the dump has any "After" snapshots, only those become rows ("Before" ones still feed the diff base).
 * `value(snapshot)` decides "changed": by default the text, or the content hash that indexed snapshots carry instead.
 */
function buildTimeline(snapshots, value = s => (s.hash !== undefined ? s.hash : s.ir)) {
  const rowKind = snapshots.some(s => s.kind === 'After') ? 'After' : 'Before';
  const last = new Map(); // anchor -> index of its latest snapshot
  const rows = [];
  snapshots.forEach((s, index) => {
    const key = anchorKey(s);
    const base = last.get(key);
    if (s.kind === rowKind) {
      const row = { ...s, anchor: key, index, baseIndex: base ?? -1, hasBase: base !== undefined,
        changed: base === undefined || value(snapshots[base]) !== value(s) };
      if (s.ir !== undefined) { row.before = base !== undefined ? snapshots[base].ir : ''; row.after = s.ir; }
      rows.push(row);
    }
    last.set(key, index);
  });
  return rows;
}

if (typeof module !== 'undefined') module.exports = { parseDump, buildTimeline, anchorKey };
