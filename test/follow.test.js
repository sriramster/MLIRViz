'use strict';
const test = require('node:test');
const assert = require('node:assert');
const parser = require('../web/parser'), strip = require('../web/strip'), ssa = require('../web/ssa'), ops = require('../web/ops');
Object.assign(globalThis, parser, strip, ssa, ops); // browser globals used by dumpindex.js and follow.js
const dumpindex = require('../web/dumpindex');
const { indexDump } = dumpindex;
globalThis.readSnapshot = dumpindex.readSnapshot; // follow.js uses it as a browser global
const { opLocations, locLeaves, parseLocQuery, matchingOps, followDump } = require('../web/follow');

// Hand-written in the format of --mlir-print-debuginfo --mlir-print-ir-after-all --mlir-print-ir-module-scope.
// Not produced by mlir-opt: no MLIR build was available. Story: linalg.add (m.py:2:4) is generalized, then fused
// with the relu generic (NameLoc "relu" at m.py:3:4); then the relu is dropped.
const HEAD = p => `// -----// IR Dump After ${p} (${p}) //----- //\n#map = affine_map<(d0) -> (d0)>\n`;
const P1 = HEAD('canonicalize') + `module {
  func.func @f(%arg0: tensor<4xf32> loc("m.py":1:0)) -> tensor<4xf32> {
    %cst = arith.constant 0.000000e+00 : f32 loc(#loc1)
    %0 = tensor.empty() : tensor<4xf32> loc(#loc2)
    %1 = linalg.add ins(%arg0, %arg0 : tensor<4xf32>, tensor<4xf32>) outs(%0 : tensor<4xf32>) -> tensor<4xf32> loc(#loc2)
    %2 = linalg.generic {indexing_maps = [#map, #map], iterator_types = ["parallel"]} ins(%1 : tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32 loc("m.py":3:4), %out: f32 loc("m.py":3:4)):
      %3 = arith.maximumf %in, %cst : f32 loc(#loc3)
      linalg.yield %3 : f32 loc(#loc3)
    } -> tensor<4xf32> loc(#loc3)
    return %2 : tensor<4xf32> loc(#loc4)
  } loc(#loc)
} loc(#loc)
#loc = loc("m.py":0:0)
#loc1 = loc("m.py":3:20)
#loc2 = loc("m.py":2:4)
#loc3 = loc("relu"(#loc5))
#loc4 = loc("m.py":4:4)
#loc5 = loc("m.py":3:4)
`;
const P2 = HEAD('linalg-generalize-named-ops') + `module {
  func.func @f(%arg0: tensor<4xf32> loc("m.py":1:0)) -> tensor<4xf32> {
    %cst = arith.constant 0.000000e+00 : f32 loc(#loc1)
    %0 = tensor.empty() : tensor<4xf32> loc(#loc2)
    %1 = linalg.generic {indexing_maps = [#map, #map, #map], iterator_types = ["parallel"]} ins(%arg0, %arg0 : tensor<4xf32>, tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32 loc("m.py":2:4), %in_0: f32 loc("m.py":2:4), %out: f32 loc("m.py":2:4)):
      %3 = arith.addf %in, %in_0 : f32 loc(#loc2)
      linalg.yield %3 : f32 loc(#loc2)
    } -> tensor<4xf32> loc(#loc2)
    %2 = linalg.generic {indexing_maps = [#map, #map], iterator_types = ["parallel"]} ins(%1 : tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32 loc("m.py":3:4), %out: f32 loc("m.py":3:4)):
      %3 = arith.maximumf %in, %cst : f32 loc(#loc3)
      linalg.yield %3 : f32 loc(#loc3)
    } -> tensor<4xf32> loc(#loc3)
    return %2 : tensor<4xf32> loc(#loc4)
  } loc(#loc)
} loc(#loc)
#loc = loc("m.py":0:0)
#loc1 = loc("m.py":3:20)
#loc2 = loc("m.py":2:4)
#loc3 = loc("relu"(#loc5))
#loc4 = loc("m.py":4:4)
#loc5 = loc("m.py":3:4)
`;
const P3 = HEAD('linalg-fuse-elementwise-ops') + `module {
  func.func @f(%arg0: tensor<4xf32> loc("m.py":1:0)) -> tensor<4xf32> {
    %cst = arith.constant 0.000000e+00 : f32 loc(#loc1)
    %0 = tensor.empty() : tensor<4xf32> loc(#loc2)
    %1 = linalg.generic {indexing_maps = [#map, #map, #map], iterator_types = ["parallel"]} ins(%arg0, %arg0 : tensor<4xf32>, tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32 loc("m.py":2:4), %in_0: f32 loc("m.py":2:4), %out: f32 loc("m.py":2:4)):
      %2 = arith.addf %in, %in_0 : f32 loc(#loc2)
      %3 = arith.maximumf %2, %cst : f32 loc(#loc3)
      linalg.yield %3 : f32 loc(#loc3)
    } -> tensor<4xf32> loc(#loc6)
    return %1 : tensor<4xf32> loc(#loc4)
  } loc(#loc)
} loc(#loc)
#loc = loc("m.py":0:0)
#loc1 = loc("m.py":3:20)
#loc2 = loc("m.py":2:4)
#loc3 = loc("relu"(#loc5))
#loc4 = loc("m.py":4:4)
#loc5 = loc("m.py":3:4)
#loc6 = loc(fused[#loc2, #loc3])
`;
const P4 = HEAD('drop-relu') + `module {
  func.func @f(%arg0: tensor<4xf32> loc("m.py":1:0)) -> tensor<4xf32> {
    %0 = tensor.empty() : tensor<4xf32> loc(#loc2)
    %1 = linalg.generic {indexing_maps = [#map, #map, #map], iterator_types = ["parallel"]} ins(%arg0, %arg0 : tensor<4xf32>, tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32 loc("m.py":2:4), %in_0: f32 loc("m.py":2:4), %out: f32 loc("m.py":2:4)):
      %2 = arith.addf %in, %in_0 : f32 loc(#loc2)
      linalg.yield %2 : f32 loc(#loc2)
    } -> tensor<4xf32> loc(#loc2)
    return %1 : tensor<4xf32> loc(#loc4)
  } loc(#loc)
} loc(#loc)
#loc = loc("m.py":0:0)
#loc2 = loc("m.py":2:4)
#loc4 = loc("m.py":4:4)
`;
const DUMP = [P1, P2, P3, P4].join('\n');
const body = p => p.slice(p.indexOf('\n') + 1).trim() + '\n';

test('opLocations: one record per op, loc resolved through aliases, region ops take the loc on their closing line', () => {
  const recs = opLocations(body(P1));
  const lines = body(P1).split('\n');
  const show = recs.map(r => [r.op, r.loc, lines[r.start].trim().slice(0, 12), lines[r.end].trim().slice(0, 12)]);
  assert.deepStrictEqual(show, [
    ['module', '"m.py":0:0', 'module {', '} loc(#loc)'],
    ['func.func', '"m.py":0:0', 'func.func @f', '} loc(#loc)'],
    ['arith.constant', '"m.py":3:20', '%cst = arith', '%cst = arith'],
    ['tensor.empty', '"m.py":2:4', '%0 = tensor.', '%0 = tensor.'],
    ['linalg.add', '"m.py":2:4', '%1 = linalg.', '%1 = linalg.'],
    ['linalg.generic', '"relu"("m.py":3:4)', '%2 = linalg.', '} -> tensor<'],
    ['arith.maximumf', '"relu"("m.py":3:4)', '%3 = arith.m', '%3 = arith.m'],
    ['linalg.yield', '"relu"("m.py":3:4)', 'linalg.yield', 'linalg.yield'],
    ['return', '"m.py":4:4', 'return %2 : ', 'return %2 : '],
  ].sort((x, y) => lines.findIndex(l => l.trim().startsWith(x[2])) - lines.findIndex(l => l.trim().startsWith(y[2]))));
});

test('locLeaves and query parsing', () => {
  assert.deepStrictEqual(locLeaves('fused["a.py":1:2, "relu"("b.py":3:4)]'), ['"a.py":1:2', '"b.py":3:4']);
  assert.deepStrictEqual(locLeaves('"relu"'), ['"relu"']);
  assert.deepStrictEqual(locLeaves('unknown'), []);
  assert.deepStrictEqual(parseLocQuery('loc:"m.py":2:4 "m.py":3:4'), ['"m.py":2:4', '"m.py":3:4']);
  assert.strictEqual(parseLocQuery('linalg.generic'), null);
});

test('matchingOps: ops sharing a location leaf, fused ones included', () => {
  const names = (p, q) => matchingOps(opLocations(body(p)), parseLocQuery(q)).map(r => r.op);
  assert.deepStrictEqual(names(P1, 'loc:"m.py":2:4'), ['tensor.empty', 'linalg.add']);
  assert.deepStrictEqual(names(P3, 'loc:"m.py":2:4'), ['tensor.empty', 'linalg.generic', 'arith.addf']);
  assert.deepStrictEqual(names(P3, 'loc:"m.py":3:4'), ['linalg.generic', 'arith.maximumf', 'linalg.yield']);
  assert.deepStrictEqual(names(P4, 'loc:"m.py":3:4'), []);
});

test('followDump over a streamed file: per-pass counts, op names, fused', async () => {
  const bytes = new TextEncoder().encode(DUMP), blob = new Blob([bytes]);
  const file = { size: bytes.length, stream: () => blob.stream(), slice: (a, b) => blob.slice(a, b) };
  const snaps = await indexDump(file);
  const r = await followDump(file, snaps, parseLocQuery('loc:"m.py":3:4'));
  assert.deepStrictEqual([...r.counts], [3, 3, 3, 0]);
  assert.deepStrictEqual(r.names, [['arith.maximumf', 'linalg.generic', 'linalg.yield'], ['arith.maximumf', 'linalg.generic', 'linalg.yield'],
    ['arith.maximumf', 'linalg.generic', 'linalg.yield'], []]);
  assert.deepStrictEqual([...r.fused], [0, 0, 1, 0]);
  const add = await followDump(file, snaps, parseLocQuery('loc:"m.py":2:4'));
  assert.deepStrictEqual(add.names[0], ['linalg.add', 'tensor.empty']);
  assert.deepStrictEqual(add.names[1], ['arith.addf', 'linalg.generic', 'linalg.yield', 'tensor.empty']);
  let calls = 0;
  assert.strictEqual(await followDump(file, snaps, ['"m.py":2:4'], () => {}, () => ++calls > 1), null);
});
