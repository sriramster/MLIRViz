'use strict';
// Exercises extension.js against a minimal fake `vscode` module (no real VS Code needed).
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const calls = [];
const commands = {};
let provider, tree, activeText = '';
const fake = {
  EventEmitter: class { constructor() { this.l = []; this.event = f => this.l.push(f); } fire() { this.l.forEach(f => f()); } },
  TreeItem: class { constructor(label) { this.label = label; } },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  Uri: { parse: s => ({ toString: () => s, path: s.slice(s.indexOf(':') + 1) }) },
  window: {
    get activeTextEditor() { return { document: { getText: () => activeText } }; },
    registerTreeDataProvider: (_id, t) => { tree = t; },
    showErrorMessage: m => calls.push(['error', m]),
    showInformationMessage: m => calls.push(['info', m]),
  },
  workspace: { registerTextDocumentContentProvider: (_s, p) => { provider = p; } },
  commands: {
    registerCommand: (id, f) => { commands[id] = f; },
    executeCommand: (...a) => { calls.push(['exec', ...a]); },
  },
};
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) { return req === 'vscode' ? 'vscode' : origResolve.call(this, req, ...rest); };
require.cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: fake };

test('open -> tree -> diff -> toggle', () => {
  require('../extension').activate({ subscriptions: [] });

  activeText = 'no dumps here';
  commands['mlirTimeline.open']();
  assert.match(calls.at(-1)[1], /No .* headers/);

  activeText = [
    '// -----// IR Dump After A (a) //----- //', 'module { x }', '',
    '// -----// IR Dump After B (b) //----- //', 'module { x }', '',
    '// -----// IR Dump After C (c) //----- //', 'module { y }',
  ].join('\n');
  commands['mlirTimeline.open']();
  assert.match(calls.at(-1)[1], /Loaded 3 passes \(2 changed/);

  let kids = tree.getChildren();
  assert.strictEqual(kids.length, 3);
  const item = tree.getTreeItem(kids[1]);
  assert.strictEqual(item.label, '2. B');
  assert.match(item.description, /no change/);

  commands['mlirTimeline.showDiff'](2);
  const [, cmd, left, right, title] = calls.at(-1);
  assert.strictEqual(cmd, 'vscode.diff');
  assert.match(title, /^3\. C/);
  assert.strictEqual(provider.provideTextDocumentContent(left), 'module { x }\n');
  assert.strictEqual(provider.provideTextDocumentContent(right), 'module { y }\n');

  commands['mlirTimeline.toggleUnchanged']();
  kids = tree.getChildren();
  assert.deepStrictEqual(kids.map(k => k.i), [0, 2]);

  // Reloading invalidates old URIs.
  commands['mlirTimeline.open']();
  assert.strictEqual(provider.provideTextDocumentContent(left), '');
});
