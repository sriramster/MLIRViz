'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseOverlay, opValue } = require('../web/overlay');

test('parseOverlay: CSV with a header, quotes, tabs, line-only keys, repeats summed, bad lines counted', () => {
  const d = parseOverlay('location,time_ms\n"m.py":2:4,1.5\nm.py:3:4\t2\n# comment\n\nm.py:7,0.5\nm.py:2:4,1\nnot a row\n');
  assert.strictEqual(d.name, 'time_ms');
  assert.deepStrictEqual([...d.values], [['m.py:2:4', 2.5], ['m.py:3:4', 2], ['m.py:7', 0.5]]);
  assert.strictEqual(d.bad, 1);
});

test('parseOverlay: JSON object', () => {
  const d = parseOverlay('{"\\"m.py\\":2:4": 3, "m.py:3:4": 1, "x": "no"}');
  assert.deepStrictEqual([...d.values], [['m.py:2:4', 3], ['m.py:3:4', 1]]);
  assert.strictEqual(d.bad, 1);
});

test('opValue: exact location, else its line; fused parts summed once each', () => {
  const { values } = parseOverlay('m.py:2:4,3\nm.py:3:4,1\nm.py:9,5\n');
  assert.deepStrictEqual(opValue(['"m.py":2:4'], values), { value: 3, keys: ['m.py:2:4'] });
  assert.deepStrictEqual(opValue(['"m.py":2:4', '"m.py":3:4'], values), { value: 4, keys: ['m.py:2:4', 'm.py:3:4'] });
  assert.deepStrictEqual(opValue(['"m.py":9:1', '"m.py":9:7'], values), { value: 5, keys: ['m.py:9'] });
  assert.strictEqual(opValue(['"m.py":4:4'], values), null);
  assert.strictEqual(opValue([], values), null);
});

test('opValue by file name: absolute vs relative paths match; an exact path wins; ambiguous names are skipped', () => {
  const d = parseOverlay('/home/u/proj/m.py:2:4,3\nC:\\w\\n.py:5,7\na/x.py:1:1,1\nb/x.py:1:1,2\nm.py:9:9,4\n');
  assert.deepStrictEqual(opValue(['"m.py":2:4'], d.values, d.byName), { value: 3, keys: ['/home/u/proj/m.py:2:4'] });
  assert.deepStrictEqual(opValue(['"src/m.py":2:4'], d.values, d.byName), { value: 3, keys: ['/home/u/proj/m.py:2:4'] });
  assert.deepStrictEqual(opValue(['"/build/n.py":5:1'], d.values, d.byName), { value: 7, keys: ['C:\\w\\n.py:5'] }, 'line-only, Windows path');
  assert.deepStrictEqual(opValue(['"m.py":9:9'], d.values, d.byName), { value: 4, keys: ['m.py:9:9'] });
  assert.strictEqual(opValue(['"x.py":1:1'], d.values, d.byName), null, 'a/x.py and b/x.py: which one is unknown');
  assert.deepStrictEqual([...d.ambiguous], ['x.py:1:1']);
  assert.strictEqual(opValue(['"m.py":2:4'], d.values), null, 'without byName only exact paths match');
});
