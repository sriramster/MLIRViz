'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseRules, ruleFor } = require('../web/rules');

test('parseRules: names, globs, regex on the line, explicit and automatic colours, comments, errors', () => {
  const { rules, errors } = parseRules('# my rules\nlinalg.generic Red\narith.*\n/dense<\\d+>/ yellow\n\n*.yield\nfoo bar\n/(/ blue\n');
  assert.deepStrictEqual(rules.map(r => [r.pattern, r.colour]), [
    ['linalg.generic', 'red'], ['arith.*', 'blue'], ['/dense<\\d+>/', 'yellow'], ['*.yield', 'orange']]);
  assert.strictEqual(errors.length, 2);
  assert.match(errors[0], /line 7: "bar" is not a colour/);
  assert.match(errors[1], /line 8:/);
  assert.deepStrictEqual(rules.map(r => r.slot), [7, 0, 3, 1]);
});

test('ruleFor: the first matching rule wins; globs match whole op names; regex sees the whole line', () => {
  const { rules } = parseRules('linalg.generic red\nlinalg.* green\n/dense<\\d+>/ yellow\n*.yield\n');
  assert.strictEqual(ruleFor(rules, 'linalg.generic', '%1 = linalg.generic ...'), 0);
  assert.strictEqual(ruleFor(rules, 'linalg.yield', 'linalg.yield %3 : f32'), 1, 'linalg.* before *.yield');
  assert.strictEqual(ruleFor(rules, 'arith.constant', '%c = arith.constant dense<2> : tensor<i32>'), 2);
  assert.strictEqual(ruleFor(rules, 'scf.yield', 'scf.yield'), 3);
  assert.strictEqual(ruleFor(rules, 'xlinalg.generic', 'x'), -1, 'globs are anchored');
  assert.strictEqual(ruleFor(rules, 'linalgXgeneric', 'x'), -1, 'a dot is a dot');
});
