'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { diffLines } = require('../web/diff');

function lcsLen(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return dp[a.length][b.length];
}

function check(a, b) {
  const ops = diffLines(a, b);
  // Ops must walk both inputs in order, covering every line exactly once.
  let i = 0, j = 0;
  for (const o of ops) {
    if (o.t === '=') { assert.strictEqual(o.a, i++); assert.strictEqual(o.b, j++); assert.strictEqual(a[o.a], b[o.b]); }
    else if (o.t === '-') assert.strictEqual(o.a, i++);
    else assert.strictEqual(o.b, j++);
  }
  assert.strictEqual(i, a.length); assert.strictEqual(j, b.length);
  assert.strictEqual(ops.filter(o => o.t === '=').length, lcsLen(a, b), 'diff is minimal');
}

test('edge cases', () => {
  check([], []); check(['x'], []); check([], ['x']); check(['a', 'b'], ['a', 'b']); check(['a'], ['b']);
});

test('random inputs match reference LCS', () => {
  let seed = 42;
  const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let t = 0; t < 500; t++) {
    const a = Array.from({ length: rnd(30) }, () => 'l' + rnd(5));
    const b = Array.from({ length: rnd(30) }, () => 'l' + rnd(5));
    check(a, b);
  }
});

test('large similar inputs are fast', () => {
  const a = Array.from({ length: 20000 }, (_, i) => `line ${i}`);
  const b = a.slice(); b.splice(5000, 3, 'x', 'y'); b.splice(15000, 0, 'z');
  const t0 = Date.now();
  const ops = diffLines(a, b);
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(ops.filter(o => o.t !== '=').length, 6);
});
