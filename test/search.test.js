'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeMatcher } = require('../web/search');

test('plain text: matched literally, special characters included', () => {
  const m = makeMatcher('foo(%0');
  assert.ok(m.test('x = foo(%0, %1)'));
  assert.ok(!m.test('x = foo(%1)'));
  assert.deepStrictEqual(m.ranges('foo(%0 foo(%0'), [[0, 6], [7, 13]]);
  assert.ok(!makeMatcher('linalg.generic').test('linalgXgeneric'), 'the dot is literal');
});

test('/regex/ with flags', () => {
  const m = makeMatcher('/arith\\.(addi|muli)/');
  assert.ok(m.test('%0 = arith.muli %a, %b'));
  assert.ok(!m.test('%0 = arith.subi %a, %b'));
  assert.deepStrictEqual(m.ranges('arith.addi arith.muli'), [[0, 10], [11, 21]]);
  assert.ok(makeMatcher('/ADDI/i').test('arith.addi'));
  assert.ok(makeMatcher('/x/g').test('x') && makeMatcher('/x/g').test('x'), 'g flag dropped: test() keeps no state');
  assert.deepStrictEqual(makeMatcher('/a*/').ranges('baa'), [[1, 3]], 'empty matches are skipped');
});

test('empty query gives no matcher; a bad regex throws', () => {
  assert.strictEqual(makeMatcher(''), null);
  assert.throws(() => makeMatcher('/(/'));
});
