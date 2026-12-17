'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stripWeights } = require('../web/strip');
const { parseDump, buildTimeline } = require('../web/parser');

const HEX_A = '"0x' + '3F800000'.repeat(40) + '"';
const HEX_B = '"0x' + '40000000'.repeat(40) + '"';

test('large dense values become hashed placeholders; small ones stay', () => {
  const src = [
    `%cst = arith.constant dense<${HEX_A}> : tensor<40xf32>`,
    `%cst_0 = arith.constant dense<${HEX_A}> : tensor<40xf32>`,
    `%cst_1 = arith.constant dense<${HEX_B}> : tensor<40xf32>`,
    `%cst_2 = arith.constant dense<[[${'1.0, '.repeat(30)}2.0]]> : tensor<1x31xf32>`,
    `%0 = linalg.conv_2d_nhwc_hwcf {strides = dense<2> : tensor<2xi64>} ins(%a, %b : t, t)`,
    `%1 = arith.constant dense_resource<__elided__> : tensor<4xf32>`,
  ].join('\n');
  const r = stripWeights(src);
  const lines = r.text.split('\n');
  assert.strictEqual(r.weights, 4);
  assert.match(lines[0], /^%cst = arith\.constant dense_resource<stripped_[0-9a-f]{8}> : tensor<40xf32>$/);
  assert.strictEqual(lines[0].split('<')[1], lines[1].split('<')[1], 'same contents -> same placeholder');
  assert.notStrictEqual(lines[0].split('<')[1], lines[2].split('<')[1], 'different contents -> different placeholder');
  assert.match(lines[3], /dense_resource<stripped_[0-9a-f]{8}> : tensor<1x31xf32>$/, 'nested brackets fully consumed');
  assert.ok(lines[4].includes('strides = dense<2> : tensor<2xi64>'));
  assert.ok(lines[5].includes('dense_resource<__elided__>'));
});

test('quoted ">" inside a value does not end it early', () => {
  const r = stripWeights(`x = dense<"${'a>b'.repeat(30)}"> : t`);
  assert.match(r.text, /^x = dense_resource<stripped_[0-9a-f]{8}> : t$/);
});

test('dialect_resources blob sections are removed', () => {
  const src = `module {\n  %0 = arith.constant dense_resource<w0> : tensor<4xf32>\n}\n\n{-#\n  dialect_resources: {\n    builtin: {\n      w0: "0x0400000000000000"\n    }\n  }\n#-}\n`;
  const r = stripWeights(src);
  assert.strictEqual(r.sections, 1);
  assert.ok(!r.text.includes('dialect_resources'));
  assert.ok(r.text.includes('dense_resource<w0>'));
});

test('in a dump: unchanged weights compare equal, changed weights still show as a change', () => {
  const snap = (name, hex) => `// -----// IR Dump After ${name} (${name}) //----- //\nmodule {\n  %c = arith.constant dense<${hex}> : tensor<40xf32>\n}\n`;
  const dump = snap('a', HEX_A) + snap('b', HEX_A) + snap('c', HEX_B);
  const rows = buildTimeline(parseDump(stripWeights(dump).text));
  assert.deepStrictEqual(rows.map(r => r.changed), [true, false, true]);
});

test('streaming: any chunk split gives the same output as one string', () => {
  const { WeightStripper } = require('../web/strip');
  const src = [
    `%a = arith.constant dense<${HEX_A}> : tensor<40xf32>`,
    `%b = foo.op {strides = dense<2> : tensor<2xi64>, k = mydense<${HEX_B}>}`,
    `x = dense<"${'a>b\\"'.repeat(30)}"> : t`,
    `%c = arith.constant dense<[[${'1.0, '.repeat(30)}2.0]]> : tensor<1x31xf32>`,
    `{-#\n  dialect_resources: { builtin: { w0: "0x0400000000000000" } }\n#-}`,
    'tail dense<1> {-',
  ].join('\n');
  const whole = stripWeights(src);
  let seed = 7;
  const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let t = 0; t < 300; t++) {
    const w = new WeightStripper();
    let out = '', i = 0;
    while (i < src.length) { const n = 1 + rnd(t % 3 === 0 ? 4 : 50); out += w.feed(src.slice(i, i + n)); i += n; }
    out += w.end();
    assert.strictEqual(out, whole.text, `split #${t}`);
    assert.deepStrictEqual([w.weights, w.sections, w.removedChars], [whole.weights, whole.sections, whole.removedChars]);
  }
  assert.ok(whole.text.includes('mydense<"0x'), 'dense< preceded by a word character is not a dense attribute');
  assert.strictEqual(whole.weights, 3);
});

test('no weights: text unchanged', () => {
  const src = 'module {\n  %0 = arith.addf %a, %b : f32\n}\n';
  const r = stripWeights(src);
  assert.strictEqual(r.text, src);
  assert.strictEqual(r.weights + r.sections, 0);
});
