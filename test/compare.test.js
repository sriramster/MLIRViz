'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseDump, buildTimeline } = require('../web/parser');
const { renumberHash } = require('../web/ssa');
globalThis.diffLines = require('../web/diff').diffLines; // compare.js uses it as a browser global
const { comparePasses } = require('../web/compare');

// A dump from [passArg, ir] steps, module scope.
const dump = steps => steps.map(([p, ir]) => `// -----// IR Dump After ${p} (${p}) //----- //\n${ir}\n`).join('\n');
const load = steps => { const snaps = parseDump(dump(steps)); return { snaps, rows: buildTimeline(snaps) }; };
const text = s => s.ir;
const summary = (A, B, value = text) =>
  comparePasses(A.rows, A.snaps, B.rows, B.snaps, value).map(p => [p.a, p.b, p.status]);

const M1 = 'module {\n  %0 = "a"() : () -> i32\n}', M2 = 'module {\n  %0 = "b"() : () -> i32\n}';

test('same pipeline, same IR: pairs in order, all same', () => {
  const steps = [['canonicalize', M1], ['cse', M1], ['inline', M2]];
  assert.deepStrictEqual(summary(load(steps), load(steps)), [[0, 0, 'same'], [1, 1, 'same'], [2, 2, 'same']]);
});

test('IR differs from some pass on', () => {
  const A = load([['canonicalize', M1], ['cse', M1], ['inline', M1]]);
  const B = load([['canonicalize', M1], ['cse', M2], ['inline', M2]]);
  assert.deepStrictEqual(summary(A, B), [[0, 0, 'same'], [1, 1, 'differs'], [2, 2, 'differs']]);
});

test('a pass only in one run is unpaired; the rest still line up', () => {
  const A = load([['canonicalize', M1], ['cse', M1], ['inline', M2]]);
  const B = load([['canonicalize', M1], ['licm', M1], ['cse', M1], ['inline', M2], ['dce', M2]]);
  assert.deepStrictEqual(summary(A, B), [
    [0, 0, 'same'], [null, 1, 'onlyB'], [1, 2, 'same'], [2, 3, 'same'], [null, 4, 'onlyB'],
  ]);
  assert.deepStrictEqual(summary(B, A).map(p => p[2]), ['same', 'onlyA', 'same', 'same', 'onlyA']);
});

test('passes on different IR units are not paired with each other', () => {
  const fn = (p, f) => `// -----// IR Dump After ${p} (${p}) ('func.func' operation: @${f}) //----- //\nfunc.func @${f}() {\n}\n`;
  const mk = t => { const snaps = parseDump(t); return { snaps, rows: buildTimeline(snaps) }; };
  const A = mk(fn('cse', 'f') + fn('cse', 'g')), B = mk(fn('cse', 'g'));
  assert.deepStrictEqual(summary(A, B), [[0, null, 'onlyA'], [1, 0, 'same']]);
});

test('renumbering-only difference: differs by text, same with renumberHash', () => {
  const A = load([['cse', 'module {\n  %3 = "a"() : () -> i32\n}']]);
  const B = load([['cse', 'module {\n  %0 = "a"() : () -> i32\n}']]);
  assert.deepStrictEqual(summary(A, B).map(p => p[2]), ['differs']);
  assert.deepStrictEqual(summary(A, B, s => renumberHash(s.ir)).map(p => p[2]), ['same']);
});

test('empty dumps', () => {
  assert.deepStrictEqual(summary(load([]), load([])), []);
  assert.deepStrictEqual(summary(load([['cse', M1]]), load([])), [[0, null, 'onlyA']]);
});
