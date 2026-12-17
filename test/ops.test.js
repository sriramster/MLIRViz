'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { countOps } = require('../web/ops');
const { parseDump, buildTimeline } = require('../web/parser');

test('counts one op per line, by name; skips non-op lines', () => {
  const ir = `#map = affine_map<(d0) -> (d0)>
module {
  func.func @f(%arg0: i32, %c: i1) -> i32 {
    %0 = arith.addi %arg0, %arg0 : i32
    %1 = arith.addi %0, %0 : i32
    %2:2 = "test.two"() : () -> (i32, i32)
    %a, %b = "test.pair"() : () -> (i32, i32)
    scf.if %c {
      ^bb0(%in: f32):
      linalg.yield %in : f32
    } else {
    } -> tensor<4xf32>
    // a comment
    return %1 : i32
  }
}

{-#
  dialect_resources: {
    builtin: {
      w0: "0x0400"
    }
  }
#-}`;
  assert.deepStrictEqual(countOps(ir), new Map([
    ['module', 1], ['func.func', 1], ['arith.addi', 2], ['test.two', 1], ['test.pair', 1],
    ['scf.if', 1], ['linalg.yield', 1], ['return', 1],
  ]));
});

test('CRLF lines and empty text', () => {
  assert.deepStrictEqual(countOps('%0 = arith.addi %a, %a : i32\r\nreturn\r\n'), new Map([['arith.addi', 1], ['return', 1]]));
  assert.deepStrictEqual(countOps(''), new Map());
});

const DUMP = path.join(__dirname, '../../resnet50-dump/resnet50_fp32_after_all.mlir');
if (fs.existsSync(DUMP)) {
  test('ResNet-50 dump: fusion removes linalg.generic ops; generalize turns named ops into linalg.generic', () => {
    const rows = buildTimeline(parseDump(fs.readFileSync(DUMP, 'utf8')));
    const delta = (name, op) => {
      const r = rows.find(x => x.passName === name && x.hasBase);
      return (countOps(r.after).get(op) || 0) - (countOps(r.before).get(op) || 0);
    };
    assert.ok(delta('LinalgElementwiseOpFusionPass', 'linalg.generic') < 0);
    assert.ok(delta('LinalgGeneralizeNamedOpsPass', 'linalg.generic') > 0);
    assert.ok(delta('LinalgGeneralizeNamedOpsPass', 'linalg.conv_2d_nhwc_hwcf') < 0);
  });
}
