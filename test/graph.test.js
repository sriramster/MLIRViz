'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
Object.assign(globalThis, require('../web/ops'), { netBraces: require('../web/follow').netBraces }); // browser globals graph.js uses
const { parseOps, graphFor, layoutGraph, subgraph, neighbours, matchNodes, locLinks } = require('../web/graph');
const { diffLines } = require('../web/diff');
const { parseDump } = require('../web/parser');

const IR = `#map = affine_map<(d0) -> (d0)>
module {
  func.func @f(%arg0: tensor<4xf32>, %arg1: f32) -> tensor<4xf32> {
    %cst = arith.constant 0.0 : f32
    %0 = tensor.empty() : tensor<4xf32>
    %1 = linalg.generic {indexing_maps = [#map, #map], iterator_types = ["parallel"]} ins(%arg0 : tensor<4xf32>) outs(%0 : tensor<4xf32>) {
    ^bb0(%in: f32, %out: f32):
      %3 = arith.maximumf %in, %cst : f32
      %4 = arith.addf %3, %arg1 : f32
      linalg.yield %4 : f32
    } -> tensor<4xf32>
    %2:2 = "test.two"(%1) : (tensor<4xf32>) -> (tensor<4xf32>, i32)
    return %2#0 : tensor<4xf32>
  }
  func.func @g() {
    return
  }
}`;

const label = g => i => (g.nodes[i].kind === 'input' ? g.nodes[i].label : g.nodes[i].op.op);
const edgeNames = g => g.edges.map(([s, t]) => `${label(g)(s)}->${label(g)(t)}`).sort();

test('parseOps: ops, nesting, results, uses, region args', () => {
  const ops = parseOps(IR);
  assert.deepStrictEqual(ops.map(o => o.op), ['module', 'func.func', 'arith.constant', 'tensor.empty', 'linalg.generic',
    'arith.maximumf', 'arith.addf', 'linalg.yield', 'test.two', 'return', 'func.func', 'return']);
  const generic = ops[4], f = ops[1], two = ops[8];
  assert.strictEqual(ops[f.parent].op, 'module');
  assert.deepStrictEqual(f.children.map(c => ops[c].op), ['arith.constant', 'tensor.empty', 'linalg.generic', 'test.two', 'return']);
  assert.deepStrictEqual(f.args, ['%arg0', '%arg1']);
  assert.deepStrictEqual(generic.results, ['%1']);
  assert.deepStrictEqual(generic.uses, ['%arg0', '%0']);
  assert.deepStrictEqual(generic.args, ['%in', '%out']);
  assert.deepStrictEqual([generic.start, generic.end], [5, 10]);
  assert.deepStrictEqual(two.results, ['%2']);
  assert.deepStrictEqual(ops[9].uses, ['%2'], '%2#0 is a use of %2');
  assert.strictEqual(f.name, '@f');
});

// Harder syntax the text-level reader must handle. The last op spans three lines: a known limit (see below).
const HARD = `func.func @h(%arg0: i1, %arg1: i32, %lb: index, %ub: index, %st: index) -> i32 {
  %a, %b = "test.pair"() : () -> (i32, i32)
  %r = scf.for %i = %lb to %ub step %st iter_args(%acc = %arg1) -> (i32) {
    %s = arith.addi %acc, %a : i32
    scf.yield %s : i32
  }
  %y = scf.if %arg0 -> (i32) {
    scf.yield %a : i32
  } else {
    scf.yield %b : i32
  }
  %g = "scf.if"(%arg0) ({
    "scf.yield"(%a) : (i32) -> ()
  }, {
    "scf.yield"(%r) : (i32) -> ()
  }) : (i1) -> i32
  cf.cond_br %arg0, ^bb1(%y : i32), ^bb2
^bb1(%x: i32):
  cf.br ^bb2
^bb2:
  %m = test.multi %g,
      %x,
      %b : i32
  return %m : i32
}`;

test('parseOps on harder syntax: several results, loop and block arguments, else and generic regions, successor operands', () => {
  const ops = parseOps(HARD), by = name => ops.filter(o => o.op === name);
  const [fn] = by('func.func'), [pair] = by('test.pair'), [loop] = by('scf.for'), ifs = by('scf.if');
  assert.deepStrictEqual(pair.results, ['%a', '%b'], '"%a, %b = " defines both');
  assert.deepStrictEqual(loop.args, ['%i', '%acc'], 'induction variable and iter_args belong to the loop body');
  assert.deepStrictEqual(loop.uses, ['%lb', '%ub', '%st', '%arg1']);
  assert.deepStrictEqual(by('arith.addi')[0].parent, loop.id);
  for (const f of ifs) { // pretty "} else {" and generic "({ … }, { … })" regions: both yields are children
    assert.strictEqual(f.children.length, 2);
    assert.deepStrictEqual(f.uses, ['%arg0']);
  }
  assert.deepStrictEqual([ifs[1].start, ifs[1].end], [11, 15], 'generic region op ends at its "}) : …" line');
  assert.deepStrictEqual(by('cf.cond_br')[0].uses, ['%arg0', '%y'], 'successor operands are uses');
  assert.ok(fn.args.includes('%x'), 'a later block\'s arguments belong to the op that holds the block');
  assert.strictEqual(by('cf.br')[0].parent, fn.id);
});

test('parseOps known limit: only an op\'s first line is read, so operands on continuation lines are missed', () => {
  // MLIR's printer writes one op per line; this only affects hand-written or reformatted IR.
  const multi = parseOps(HARD).find(o => o.op === 'test.multi');
  assert.deepStrictEqual(multi.uses, ['%g'], 'if this now also has %x and %b, the limit is fixed: update the docs');
  assert.deepStrictEqual([multi.start, multi.end], [20, 20]);
});

test('graphFor a function: arguments as inputs, a collapsed region op takes the outer values its body uses', () => {
  const ops = parseOps(IR), g = graphFor(ops, 1);
  assert.deepStrictEqual(g.nodes.filter(n => n.kind === 'input').map(n => n.label), ['%arg0', '%arg1']);
  assert.deepStrictEqual(edgeNames(g), [
    '%arg0->linalg.generic', '%arg1->linalg.generic', 'arith.constant->linalg.generic', 'linalg.generic->test.two',
    'tensor.empty->linalg.generic', 'test.two->return',
  ]);
});

test('graphFor a region body: block arguments and captured outer values are inputs', () => {
  const ops = parseOps(IR), g = graphFor(ops, 4);
  assert.deepStrictEqual(g.nodes.filter(n => n.kind === 'input').map(n => n.label), ['%in', '%cst', '%arg1']);
  assert.deepStrictEqual(edgeNames(g), ['%arg1->arith.addf', '%cst->arith.maximumf', '%in->arith.maximumf',
    'arith.addf->linalg.yield', 'arith.maximumf->arith.addf']);
});

test('layoutGraph: every edge goes downward; no two nodes overlap', () => {
  const ops = parseOps(IR), g = graphFor(ops, 1), L = layoutGraph(g.nodes.length, g.edges);
  for (const [s, t] of g.edges) assert.ok(L.rank[s] < L.rank[t], `${s}->${t}`);
  const seen = new Set();
  g.nodes.forEach((n, i) => { const k = `${L.rank[i]}|${L.x[i]}`; assert.ok(!seen.has(k)); seen.add(k); });
  assert.ok(L.rank[g.nodes.findIndex(n => n.op?.op === 'arith.constant')] === L.rank[g.nodes.findIndex(n => n.op?.op === 'linalg.generic')] - 1,
    'a source sits just above its first consumer, not at the top');
});

test('subgraph / neighbours: a partial view counts the edges it hides', () => {
  const ops = parseOps(IR), g = graphFor(ops, 1), at = name => g.nodes.findIndex(n => n.op?.op === name);
  const gen = at('linalg.generic');
  assert.deepStrictEqual(neighbours(g, gen, 'out'), [at('test.two')]);
  assert.strictEqual(neighbours(g, gen, 'in').length, 4);
  const sg = subgraph(g, new Set([gen, at('test.two')]));
  assert.deepStrictEqual(sg.edges, [[0, 1]]);
  assert.deepStrictEqual(sg.hiddenIn, [4, 0]);
  assert.deepStrictEqual(sg.hiddenOut, [0, 1], 'test.two -> return is hidden');
});

test('matchNodes: ops pair through the line diff, inputs by name; a rewritten op has no twin', () => {
  const after = IR.replace('%4 = arith.addf %3, %arg1 : f32', '%4 = arith.mulf %3, %arg1 : f32');
  const A = parseOps(IR), B = parseOps(after), a = IR.split('\n'), b = after.split('\n'), lineAB = new Map();
  for (const o of diffLines(a, b)) if (o.t === '=') lineAB.set(o.a, o.b);
  const gA = graphFor(A, 4), gB = graphFor(B, 4), { ab, ba } = matchNodes(gA, gB, lineAB);
  const name = (g, k) => (g.nodes[k].kind === 'op' ? g.nodes[k].op.op : g.nodes[k].label);
  assert.deepStrictEqual([...ab].map(([x, y]) => `${name(gA, x)}=${name(gB, y)}`),
    ['%in=%in', '%cst=%cst', '%arg1=%arg1', 'arith.maximumf=arith.maximumf', 'linalg.yield=linalg.yield']);
  assert.strictEqual(ba.size, ab.size);
  assert.ok(!ab.has(gA.nodes.findIndex(n => n.op?.op === 'arith.addf')));
});

test('locLinks: unpaired ops link by location to unpaired ops, else to paired ones; many-to-many; common parts skipped', () => {
  const op = (name, start) => ({ kind: 'op', op: { op: name, start } });
  // before: add (2:4), relu generic (3:4), empty (2:4, paired), x (9:9)
  // after: generic from add (2:4, unpaired), empty (2:4, paired), consumer (3:4 fused into it, paired with A's 'use')
  const gA = { nodes: [op('linalg.add', 0), op('relu', 1), op('tensor.empty', 2), op('x', 3), op('use', 4)] };
  const gB = { nodes: [op('linalg.generic', 0), op('tensor.empty', 1), op('use', 2)] };
  const twins = { ab: new Map([[2, 1], [4, 2]]), ba: new Map([[1, 2], [2, 4]]) };
  const LA = [['2:4'], ['3:4'], ['2:4'], ['9:9'], ['5:5']], LB = [['2:4'], ['2:4'], ['5:5', '3:4']];
  const { ab, ba } = locLinks(gA, gB, twins, k => LA[k], k => LB[k]);
  assert.deepStrictEqual([...ab].sort(), [[0, [0]], [1, [2]]], 'add -> the new generic, not the paired empty; relu -> the op it was fused into');
  assert.deepStrictEqual([...ba].sort(), [[0, [0]], [2, [1]]]);
  const many = { nodes: Array.from({ length: 9 }, (_, k) => op('o', k)) };
  assert.strictEqual(locLinks(many, gB, { ab: new Map(), ba: new Map() }, () => ['2:4'], k => LB[k]).ab.size, 0, 'a part on 9 ops is too common');
});

const DUMP = path.join(__dirname, '../../resnet50-dump/resnet50_fp32_after_all.mlir');
if (fs.existsSync(DUMP)) {
  test('ResNet-50: the function graph is a DAG laid out downward', () => {
    const ir = parseDump(fs.readFileSync(DUMP, 'utf8'))[3].ir;
    const ops = parseOps(ir), f = ops.findIndex(o => o.op === 'func.func'), g = graphFor(ops, f);
    assert.ok(g.nodes.length > 300);
    const L = layoutGraph(g.nodes.length, g.edges, g.nodes.flatMap((n, k) => (n.arg ? [k] : [])));
    for (const [s, t] of g.edges) assert.ok(L.rank[s] < L.rank[t]);
    const width = {};
    L.rank.forEach(r => { width[r] = (width[r] || 0) + 1; });
    assert.ok(Math.max(...Object.values(width)) <= 8, 'constants and weight prep sit next to their use, not in one wide top row');
  });
}
