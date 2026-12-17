'use strict';
// Fixtures are hand-written to match the header format in mlir/lib/Pass/IRPrinting.cpp.
const test = require('node:test');
const assert = require('node:assert');
const { parseDump, buildTimeline } = require('../web/parser');

const MODULE_SCOPE = `some stderr noise before dumps
// -----// IR Dump After Canonicalizer (canonicalize) //----- //
// Pass options: canonicalize{max-iterations=10}
module {
  func.func @f(%arg0: i32) -> i32 {
    return %arg0 : i32
  }
}

// -----// IR Dump After CSE (cse) //----- //
// Pass options: cse
module {
  func.func @f(%arg0: i32) -> i32 {
    return %arg0 : i32
  }
}

// -----// IR Dump After ConvertFuncToLLVMPass (convert-func-to-llvm) //----- //
module {
  llvm.func @f(%arg0: i32) -> i32 {
    llvm.return %arg0 : i32
  }
}
`;

test('module-scope after-all: rows, options stripped, change detection', () => {
  const snaps = parseDump(MODULE_SCOPE);
  assert.strictEqual(snaps.length, 3);
  assert.deepStrictEqual(snaps.map(s => s.passArg), ['canonicalize', 'cse', 'convert-func-to-llvm']);
  assert.strictEqual(snaps[0].passOptions, 'canonicalize{max-iterations=10}');
  assert.ok(!snaps[0].ir.includes('Pass options'));
  assert.ok(!snaps[0].ir.includes('stderr noise'));

  const rows = buildTimeline(snaps);
  assert.deepStrictEqual(rows.map(r => [r.hasBase, r.changed]), [[false, true], [true, false], [true, true]]);
  assert.ok(rows[2].before.includes('func.func') && rows[2].after.includes('llvm.func'));
});

const PER_FUNC = `// -----// IR Dump Before CSE (cse) ('func.func' operation: @a) //----- //
func.func @a() {
  %0 = arith.constant 1 : i32
  %1 = arith.constant 1 : i32
  return
}

// -----// IR Dump After CSE (cse) ('func.func' operation: @a) //----- //
func.func @a() {
  %0 = arith.constant 1 : i32
  return
}

// -----// IR Dump Before CSE (cse) ('func.func' operation: @b) //----- //
func.func @b() {
  return
}

// -----// IR Dump After CSE (cse) ('func.func' operation: @b) //----- //
func.func @b() {
  return
}

// -----// IR Dump Before MyPass (my-pass) ('builtin.module' operation) //----- //
module {
}

// -----// IR Dump After MyPass Failed (my-pass) ('builtin.module' operation) //----- //
module {
  "bad.op"() : () -> ()
}
`;

test('per-op dumps: anchors kept separate, Before used as base, Failed parsed', () => {
  const rows = buildTimeline(parseDump(PER_FUNC));
  assert.deepStrictEqual(rows.map(r => r.anchor), ['func.func @a', 'func.func @b', 'builtin.module']);
  assert.deepStrictEqual(rows.map(r => r.changed), [true, false, true]);
  assert.ok(rows.every(r => r.hasBase));
  assert.strictEqual(rows[0].before.match(/arith.constant/g).length, 2);
  assert.strictEqual(rows[0].after.match(/arith.constant/g).length, 1);
  assert.deepStrictEqual(rows.map(r => r.failed), [false, false, true]);
  assert.strictEqual(rows[2].passName, 'MyPass');
});

test('before-only dump yields Before rows', () => {
  const text = MODULE_SCOPE.replace(/IR Dump After/g, 'IR Dump Before');
  const rows = buildTimeline(parseDump(text));
  assert.strictEqual(rows.length, 3);
  assert.ok(rows.every(r => r.kind === 'Before'));
});

test('empty / no headers yields no rows', () => {
  assert.deepStrictEqual(buildTimeline(parseDump('')), []);
  assert.deepStrictEqual(buildTimeline(parseDump('module {}\n')), []);
});

test('CRLF line endings', () => {
  const rows = buildTimeline(parseDump(MODULE_SCOPE.replace(/\n/g, '\r\n')));
  assert.deepStrictEqual(rows.map(r => r.changed), [true, false, true]);
});
