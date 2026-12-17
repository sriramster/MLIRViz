'use strict';
const test = require('node:test');
const assert = require('node:assert');
Object.assign(globalThis, require('../web/diff'), require('../web/ssa'), require('../web/ops'));
const follow = require('../web/follow');
Object.assign(globalThis, { opLocations: follow.opLocations, locLeaves: follow.locLeaves });
const { lineMap, traceLine } = require('../web/pins');

// Three snapshots without locations: %2 is renumbered, then the mul is rewritten and the add removed.
const T = [
  'func.func @f(%a: i32) {\n  %0 = arith.addi %a, %a : i32\n  %1 = arith.muli %0, %0 : i32\n  return\n}',
  'func.func @f(%a: i32) {\n  %c = arith.constant 1 : i32\n  %1 = arith.addi %a, %a : i32\n  %2 = arith.muli %1, %1 : i32\n  return\n}',
  'func.func @f(%a: i32) {\n  %c = arith.constant 1 : i32\n  %2 = arith.shli %a, %c : i32\n  return\n}',
];
const run = (from, line, to, ssa = true) => traceLine(from, line, to, k => lineMap(T[k], T[k + 1], ssa), k => T[k]);

test('traceLine without locations: carried through renumbering, lost where its line is rewritten or removed', async () => {
  assert.deepStrictEqual(await run(0, 2, 1), { line: 3, lostAt: -1, viaLoc: false }, 'muli moved down a line and renumbered');
  assert.deepStrictEqual(await run(0, 2, 2), { line: -1, lostAt: 2, viaLoc: false }, 'muli rewritten to shli');
  assert.deepStrictEqual(await run(1, 1, 0), { line: -1, lostAt: 0, viaLoc: false }, 'the constant did not exist yet');
  assert.deepStrictEqual(await run(2, 2, 0), { line: -1, lostAt: 1, viaLoc: false }, 'shli did not exist before');
  assert.deepStrictEqual(await run(1, 3, 1), { line: 3, lostAt: -1, viaLoc: false }, 'same snapshot');
  assert.deepStrictEqual(await run(0, 2, 1, false), { line: -1, lostAt: 1, viaLoc: false }, 'renumbered line differs as raw text');
});

// linalg.add (loc "m.py":2:4) generalized to a linalg.generic that carries the same location. The unchanged
// tensor.empty shares that location too, as ops created for one source op do.
const L0 = `module {
  func.func @f(%arg0: tensor<4xf32>) -> tensor<4xf32> {
    %0 = tensor.empty() : tensor<4xf32> loc(#loc2)
    %1 = linalg.add ins(%arg0, %arg0 : tensor<4xf32>, tensor<4xf32>) outs(%0 : tensor<4xf32>) -> tensor<4xf32> loc(#loc2)
    return %1 : tensor<4xf32> loc(#loc1)
  } loc(#loc1)
} loc(#loc1)
#loc1 = loc("m.py":1:0)
#loc2 = loc("m.py":2:4)`;
const L1 = `module {
  func.func @f(%arg0: tensor<4xf32>) -> tensor<4xf32> {
    %0 = tensor.empty() : tensor<4xf32> loc(#loc2)
    %1 = linalg.generic {iterator_types = ["parallel"]} ins(%arg0, %arg0 : tensor<4xf32>, tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32, %in_0: f32, %out: f32):
      %2 = arith.addf %in, %in_0 : f32 loc(#loc2)
      linalg.yield %2 : f32 loc(#loc2)
    } -> tensor<4xf32> loc(#loc2)
    return %1 : tensor<4xf32> loc(#loc1)
  } loc(#loc1)
} loc(#loc1)
#loc1 = loc("m.py":1:0)
#loc2 = loc("m.py":2:4)`;

test('traceLine with locations: a rewritten op is found by its location, both ways', async () => {
  const S = [L0, L1], step = (from, line, to) => traceLine(from, line, to, k => lineMap(S[k], S[k + 1], true), k => S[k]);
  assert.deepStrictEqual(await step(0, 3, 1), { line: 3, lostAt: -1, viaLoc: true }, 'linalg.add -> the linalg.generic (not the unchanged tensor.empty, not its addf)');
  assert.deepStrictEqual(await step(1, 3, 0), { line: 3, lostAt: -1, viaLoc: true });
  assert.deepStrictEqual(await step(1, 5, 0), { line: 3, lostAt: -1, viaLoc: true }, 'addf inside the generic -> linalg.add');
  assert.deepStrictEqual(await step(0, 2, 1), { line: 2, lostAt: -1, viaLoc: false }, 'unchanged lines need no location');
});
