'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { normalizeLines, findConflicts, renumberHash } = require('../web/ssa');
const { diffLines } = require('../web/diff');
const { parseDump, buildTimeline } = require('../web/parser');

// Diff two IR texts ignoring renumbering. Returns counts and the flagged (old, new) line pairs.
function ssaDiff(before, after) {
  const a = before.split('\n'), b = after.split('\n');
  const ops = diffLines(normalizeLines(a), normalizeLines(b));
  const flagged = [...findConflicts(a, b, ops)].map(k => [a[ops[k].a].trim(), b[ops[k].b].trim()]);
  return { added: ops.filter(o => o.t === '+').length, removed: ops.filter(o => o.t === '-').length, flagged };
}
// No diff, nothing flagged, and the pass list's hash agrees that only numbering changed.
const same = (before, after) => {
  assert.deepStrictEqual(ssaDiff(before, after), { added: 0, removed: 0, flagged: [] });
  assert.strictEqual(renumberHash(before), renumberHash(after), 'renumberHash should match');
};
// A real change: the pass list's hash must differ.
const differs = (before, after) => assert.notStrictEqual(renumberHash(before), renumberHash(after));

test('renumbering only: no changes, nothing flagged', () => {
  same(
    `func.func @f(%arg0: i32) -> i32 {
  %c1_i32 = arith.constant 1 : i32
  %3 = arith.addi %arg0, %c1_i32 : i32
  %4 = arith.muli %3, %3 : i32
  return %4 : i32
}`,
    `func.func @f(%arg0: i32) -> i32 {
  %c1_i32_7 = arith.constant 1 : i32
  %0 = arith.addi %arg0, %c1_i32_7 : i32
  %1 = arith.muli %0, %0 : i32
  return %1 : i32
}`);
});

test('an operand pointing at a different value is flagged', () => {
  const r = ssaDiff(
    `%0 = arith.constant 1 : i32
%1 = arith.constant 2 : i32
%2 = arith.addi %0, %0 : i32`,
    `%5 = arith.constant 1 : i32
%6 = arith.constant 2 : i32
%7 = arith.addi %5, %6 : i32`);
  assert.deepStrictEqual(r.flagged, [['%2 = arith.addi %0, %0 : i32', '%7 = arith.addi %5, %6 : i32']]);
  differs('%0 = arith.constant 1 : i32\n%1 = arith.constant 2 : i32\n%2 = arith.addi %0, %0 : i32',
    '%5 = arith.constant 1 : i32\n%6 = arith.constant 2 : i32\n%7 = arith.addi %5, %6 : i32');
});

test('swapped operands are flagged', () => {
  const r = ssaDiff(
    `%0 = arith.constant 1 : i32
%1 = arith.constant 2 : i32
%2 = arith.subi %0, %1 : i32`,
    `%0 = arith.constant 1 : i32
%1 = arith.constant 2 : i32
%2 = arith.subi %1, %0 : i32`);
  assert.strictEqual(r.flagged.length, 1);
  differs('%0 = a\n%1 = b\n%2 = arith.subi %0, %1 : i32', '%0 = a\n%1 = b\n%2 = arith.subi %1, %0 : i32');
});

test('two functions both starting at %0: no false flags', () => {
  same(
    `func.func @f(%arg0: i32) -> i32 {
  %0 = arith.addi %arg0, %arg0 : i32
  return %0 : i32
}
func.func @g(%arg0: i32) -> i32 {
  %0 = arith.muli %arg0, %arg0 : i32
  return %0 : i32
}`,
    `func.func @f(%arg0: i32) -> i32 {
  %4 = arith.addi %arg0, %arg0 : i32
  return %4 : i32
}
func.func @g(%arg0: i32) -> i32 {
  %9 = arith.muli %arg0, %arg0 : i32
  return %9 : i32
}`);
});

test('same name reused in sibling regions: no false flags', () => {
  const body = (x, y) => `  ^bb0(%in: f32, %out: f32):
    %${x} = arith.addf %in, %out : f32
    linalg.yield %${x} : f32
  } -> tensor<4xf32>`;
  same(
    `%1 = linalg.generic {} ins(%a : t) outs(%b : t) {\n${body(208, 0)}\n%2 = linalg.generic {} ins(%1 : t) outs(%b : t) {\n${body(208, 0)}`,
    `%1 = linalg.generic {} ins(%a : t) outs(%b : t) {\n${body(139, 0)}\n%2 = linalg.generic {} ins(%1 : t) outs(%b : t) {\n${body(140, 0)}`);
});

test('a name defined on a deleted line and reused later: no false flag', () => {
  same(
    `%0 = arith.constant 1 : i32
%1 = arith.addi %0, %0 : i32`,
    `%3 = arith.constant 1 : i32
%4 = arith.addi %3, %3 : i32`);
  const r = ssaDiff(
    `%5 = arith.constant 1 : i32
"use"(%5) : (i32) -> ()
%5 = arith.constant 2 : i32
"use"(%5) : (i32) -> ()`,
    `%7 = arith.constant 1 : i32
"use"(%7) : (i32) -> ()
%8 = arith.constant 3 : i32
"use"(%8) : (i32) -> ()`);
  assert.deepStrictEqual(r, { added: 1, removed: 1, flagged: [] });
});

test('name stems still count: %cst vs %c0 is a change', () => {
  same('%cst_3 = arith.constant 0.0 : f32', '%cst_7 = arith.constant 0.0 : f32');
  assert.strictEqual(ssaDiff('%cst = arith.constant 0 : index', '%c0 = arith.constant 0 : index').added, 1);
  differs('%cst = arith.constant 0 : index', '%c0 = arith.constant 0 : index');
});

test('multiple results, result numbers, block labels, loop variables', () => {
  same(
    `%3:2 = "two"() : () -> (i32, i32)
"use"(%3#1) : (i32) -> ()
cf.br ^bb4
^bb4(%7: i32):
scf.for %arg5 = %c0 to %c8 step %c1 iter_args(%arg6 = %7) -> (i32) {`,
    `%0:2 = "two"() : () -> (i32, i32)
"use"(%0#1) : (i32) -> ()
cf.br ^bb1
^bb1(%2: i32):
scf.for %arg2 = %c0 to %c8 step %c1 iter_args(%arg3 = %2) -> (i32) {`);
  assert.strictEqual(ssaDiff('"use"(%3#1) : (i32) -> ()', '"use"(%3#0) : (i32) -> ()').added, 1, 'result number kept');
});

test('#map aliases: compared by what they stand for', () => {
  same(
    `#map3 = affine_map<(d0) -> (d0)>
%1 = linalg.generic {indexing_maps = [#map3]} ins(%a : t)`,
    `#map5 = affine_map<(d0) -> (d0)>
%1 = linalg.generic {indexing_maps = [#map5]} ins(%a : t)`);
  const r = ssaDiff(
    `#map = affine_map<(d0) -> (d0)>
#map1 = affine_map<(d0) -> (0)>
%1 = linalg.generic {indexing_maps = [#map]} ins(%a : t)`,
    `#map = affine_map<(d0) -> (d0)>
#map1 = affine_map<(d0) -> (0)>
%1 = linalg.generic {indexing_maps = [#map1]} ins(%a : t)`);
  assert.strictEqual(r.added, 1, 'switching to a different map is a change');
  differs('#map = affine_map<(d0) -> (d0)>\n#map1 = affine_map<(d0) -> (0)>\n%1 = linalg.generic {indexing_maps = [#map]}',
    '#map = affine_map<(d0) -> (d0)>\n#map1 = affine_map<(d0) -> (0)>\n%1 = linalg.generic {indexing_maps = [#map1]}');
});

test('@symbols are not normalised', () => {
  assert.strictEqual(ssaDiff('func.call @f1() : () -> ()', 'func.call @f2() : () -> ()').added, 1);
  differs('func.call @f1() : () -> ()', 'func.call @f2() : () -> ()');
});

test('renumberHash: a use moved to another value, block labels, whitespace and comments', () => {
  differs('%0 = a\n%1 = b\n"use"(%0) : (i32) -> ()', '%0 = a\n%1 = b\n"use"(%1) : (i32) -> ()');
  differs('cf.br ^bb1\n^bb1:\n^bb2:', 'cf.br ^bb2\n^bb1:\n^bb2:');
  differs('%0 = arith.addi %a, %b : i32', '%0 = arith.addi %a,  %b : i32');
  assert.strictEqual(renumberHash('  %0 = x\r\n\n  // note\n'), renumberHash('%5 = x'), 'indent, CR, blank and comment lines ignored');
  assert.notStrictEqual(renumberHash('%0 = x'), renumberHash(''));
});

test('random one-to-one renaming: no changes, nothing flagged', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let t = 0; t < 200; t++) {
    const n = 2 + rnd(20), lines = ['func.func @f(%arg0: i32) -> i32 {'];
    for (let i = 0; i < n; i++) {
      const pick = () => (i === 0 || rnd(4) === 0 ? '%arg0' : `%${rnd(i)}`);
      lines.push(`  %${i} = arith.addi ${pick()}, ${pick()} : i32`);
    }
    lines.push(`  return %${n - 1} : i32`, '}');
    const perm = [...Array(n).keys()].map(i => i + 100 + rnd(3) * 1000); // distinct new numbers
    const renamed = lines.map(l => l.replace(/%(\d+)/g, (_, d) => `%${perm[d]}`));
    same(lines.join('\n'), renamed.join('\n'));
  }
});

const DUMP = path.join(__dirname, '../../resnet50-dump/resnet50_fp32_after_all.mlir');
if (fs.existsSync(DUMP)) {
  test('ResNet-50 dump: renumbering no longer dominates', () => {
    const rows = buildTimeline(parseDump(fs.readFileSync(DUMP, 'utf8')));
    const at = name => rows.find(r => r.passName === name && r.hasBase && r.changed);
    const d = r => ssaDiff(r.before.replace(/\n$/, ''), r.after.replace(/\n$/, ''));
    const cse = d(at('CSE'));
    assert.strictEqual(cse.added, 0, 'CSE only deletes lines');
    assert.deepStrictEqual(cse.flagged, []);
    const fusion = d(at('LinalgElementwiseOpFusionPass'));
    assert.ok(fusion.added + fusion.removed < (559 + 835) / 2, `fusion: +${fusion.added} -${fusion.removed}`);
  });
}
