'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const parser = require('../web/parser');
const strip = require('../web/strip');
const ssa = require('../web/ssa');
const ops = require('../web/ops');
const search = require('../web/search');
Object.assign(globalThis, parser, strip, ssa, ops); // dumpindex.js uses these as browser globals
const { indexDump, readSnapshot } = require('../web/dumpindex');

// A File-like object whose stream() yields small random chunks, to exercise chunk boundaries.
// slice() gives a real Blob unless chunkySlices, then another chunky file.
function chunkyFile(text, seed = 1, chunkySlices = false) {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text, blob = new Blob([bytes]);
  return {
    size: bytes.length,
    slice: (a, b) => (chunkySlices ? chunkyFile(bytes.slice(a, b), seed + 1) : blob.slice(a, b)),
    stream: () => {
      let i = 0;
      const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 97 + 1;
      return new ReadableStream({ pull(c) { if (i >= bytes.length) return c.close(); const n = rnd(); c.enqueue(bytes.slice(i, i + n)); i += n; } });
    },
  };
}

const FIXTURES = {
  moduleScope: `noise\n// -----// IR Dump After Canonicalizer (canonicalize) //----- //\n// Pass options: canonicalize{max-iterations=10}\nmodule {\n  %0 = \"é.op\"() : () -> i32\n}\n\n// -----// IR Dump After CSE (cse) //----- //\nmodule {\n  %0 = \"é.op\"() : () -> i32\n}\n\n// -----// IR Dump After X (x) //----- //\nmodule {\n}\n`,
  perFunc: fs.readFileSync(__dirname + '/parser.test.js', 'utf8').match(/const PER_FUNC = `([\s\S]*?)`;/)[1],
  renumbered: `// -----// IR Dump After A (a) //----- //\n#map = affine_map<(d0) -> (d0)>\nmodule {\n  %3 = "x"() {m = #map} : () -> i32\n  %4 = arith.addi %3, %3 : i32\n}\n// -----// IR Dump After B (b) //----- //\n#map = affine_map<(d0) -> (0)>\n#map1 = affine_map<(d0) -> (d0)>\nmodule {\n  %0 = "x"() {m = #map1} : () -> i32\n  %1 = arith.addi %0, %0 : i32\n}\n// -----// IR Dump After C (c) //----- //\nmodule {\n  %0 = "x"() : () -> i32\n  %1 = arith.addi %0, %0 : i32\n}`,
  crlf: `// -----// IR Dump After A (a) //----- //\r\nmodule {\r\n}\r\n\r\n// -----// IR Dump After B (b) //----- //\r\nmodule {\r\n}\r\n// -----// IR Dump After C (c) //----- //\r\nmodule { x }\r\n`,
  noHeaders: 'module {}\n// -----// IR Dump but not really\n',
};
for (const f of ['../../resnet50-dump/resnet50_fp32_after_all.mlir', '../../resnet50-dump/resnet50_fp32_after_all_with_weights.mlir']) {
  const p = require('path').join(__dirname, f);
  if (fs.existsSync(p)) FIXTURES[require('path').basename(p)] = fs.readFileSync(p, 'utf8');
}

const summary = rows => rows.map(r => [r.passName, r.passArg, r.anchor, r.failed, r.changed, r.hasBase, r.baseIndex, r.passOptions ?? null]);

for (const [name, text] of Object.entries(FIXTURES)) {
  test(`index matches the in-memory parser: ${name}`, async () => {
    const snaps = await indexDump(chunkyFile(text, name.length), undefined, undefined, true);
    const expected = parser.parseDump(text);
    assert.deepStrictEqual(summary(parser.buildTimeline(snaps)), summary(parser.buildTimeline(expected)));
    assert.deepStrictEqual(summary(parser.buildTimeline(snaps, s => s.renumberHash)),
      summary(parser.buildTimeline(expected, s => ssa.renumberHash(s.ir))), 'ignoring renumbering');
    expected.forEach((s, i) => assert.strictEqual(snaps[i].renumberHash, ssa.renumberHash(s.ir), `snapshot ${i} renumberHash`));
    expected.forEach((s, i) => assert.deepStrictEqual(snaps[i].ops, ops.countOps(s.ir), `snapshot ${i} op counts`));
    for (const q of ['module', '/%\\d+ = /', 'é', '/^$/']) {
      const m = search.makeMatcher(q);
      const counts = await search.searchDump(chunkyFile(text, 3, true), snaps, m);
      assert.deepStrictEqual([...counts], expected.map(s => search.countMatches(s.ir, m)), `search ${q}`);
    }
    for (let i = 0; i < snaps.length; i++) {
      const { ir } = await readSnapshot(chunkyFile(text), snaps[i], false);
      assert.strictEqual(ir, expected[i].ir, `snapshot ${i} text`);
      const stripped = await readSnapshot(chunkyFile(text, i), snaps[i], true);
      assert.strictEqual(stripped.ir, strip.stripWeights(expected[i].ir).text.trim() + '\n', `snapshot ${i} stripped`);
    }
  });
}

test('renumberHash is only computed when asked for', async () => {
  const snaps = await indexDump(chunkyFile(FIXTURES.moduleScope));
  assert.ok(snaps.length > 0);
  assert.ok(snaps.every(s => s.renumberHash === undefined && s.hash !== undefined));
});

test('search: lines longer than the cap are searched in their first part only', async () => {
  const text = `// -----// IR Dump After A (a) //----- //\nx${'y'.repeat(300)}NEEDLE\nNEEDLE\n`;
  const snaps = await indexDump(chunkyFile(text));
  search.setLineCap(100);
  try {
    assert.deepStrictEqual([...await search.searchDump(chunkyFile(text, 5, true), snaps, search.makeMatcher('NEEDLE'))], [1]);
    assert.deepStrictEqual([...await search.searchDump(chunkyFile(text, 5, true), snaps, search.makeMatcher('xyyy'))], [1]);
  } finally { search.setLineCap(); }
});

test('search can be cancelled', async () => {
  const snaps = await indexDump(chunkyFile(FIXTURES.moduleScope));
  let calls = 0;
  assert.strictEqual(await search.searchDump(chunkyFile(FIXTURES.moduleScope, 1, true), snaps, search.makeMatcher('x'), () => {}, () => ++calls > 1), null);
});

test('cancelling stops indexing', async () => {
  let calls = 0;
  const r = await indexDump(chunkyFile(FIXTURES.moduleScope), () => {}, () => ++calls > 2);
  assert.strictEqual(r, null);
});
