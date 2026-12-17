'use strict';
const vscode = require('vscode');
const { parseDump, buildTimeline } = require('./web/parser');

const SCHEME = 'mlir-timeline';

function activate(context) {
  let rows = [];
  let generation = 0; // bumps on each load so VS Code doesn't serve cached diff contents
  let hideUnchanged = false;

  const changed = new vscode.EventEmitter();
  const tree = {
    onDidChangeTreeData: changed.event,
    getChildren: () => rows.map((r, i) => ({ r, i })).filter(({ r }) => !hideUnchanged || r.changed),
    getTreeItem: ({ r, i }) => {
      const item = new vscode.TreeItem(`${i + 1}. ${r.passName}${r.failed ? ' (FAILED)' : ''}`);
      const notes = [r.anchor];
      if (!r.changed) notes.push('no change');
      if (!r.hasBase) notes.push('first snapshot');
      item.description = notes.join(' · ');
      item.tooltip = `${r.kind} ${r.passName} (${r.passArg})` + (r.passOptions ? `\n${r.passOptions}` : '');
      item.iconPath = new vscode.ThemeIcon(r.failed ? 'error' : r.changed ? 'diff' : 'circle-outline');
      item.command = { command: 'mlirTimeline.showDiff', title: 'Show diff', arguments: [i] };
      return item;
    },
  };

  const uri = (i, side) => vscode.Uri.parse(`${SCHEME}:/${generation}/${i + 1}-${side}.mlir`);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('mlirPassTimeline', tree),

    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent(u) {
        const m = /^\/(\d+)\/(\d+)-(before|after)\.mlir$/.exec(u.path);
        if (!m || Number(m[1]) !== generation) return '';
        const r = rows[Number(m[2]) - 1];
        return r ? r[m[3]] : '';
      },
    }),

    vscode.commands.registerCommand('mlirTimeline.open', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return vscode.window.showErrorMessage('Open an --mlir-print-ir-after-all dump file first.');
      const parsed = buildTimeline(parseDump(editor.document.getText()));
      if (parsed.length === 0) {
        return vscode.window.showErrorMessage('No "// -----// IR Dump ..." headers found in the active file.');
      }
      rows = parsed;
      generation++;
      changed.fire();
      vscode.commands.executeCommand('mlirPassTimeline.focus');
      vscode.window.showInformationMessage(
        `Loaded ${rows.length} passes (${rows.filter(r => r.changed).length} changed the IR).`);
    }),

    vscode.commands.registerCommand('mlirTimeline.toggleUnchanged', () => {
      hideUnchanged = !hideUnchanged;
      changed.fire();
    }),

    vscode.commands.registerCommand('mlirTimeline.showDiff', i => {
      const r = rows[i];
      if (!r) return;
      return vscode.commands.executeCommand('vscode.diff', uri(i, 'before'), uri(i, 'after'),
        `${i + 1}. ${r.passName} — ${r.anchor}`, { preview: true });
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
