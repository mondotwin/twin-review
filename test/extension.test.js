'use strict';
// The panel's logic run outside VS Code: a stand-in `vscode` module, a real git repository.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

class Emitter { constructor() { this.event = () => {}; this.fired = 0; } fire() { this.fired++; } dispose() {} }
const view = {};
const registered = {};
const contexts = {};
const vscodeStub = {
  SymbolKind: new Proxy({}, { get: (_, k) => k }),
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
  ThemeIcon: Object.assign(class { constructor(id) { this.id = id; } }, { Folder: 'folder' }),
  ThemeColor: class { constructor(id) { this.id = id; } },
  EventEmitter: Emitter,
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Range: class { constructor(a, b) { this.start = a; this.end = b; } },
  Uri: {
    file: (p) => ({ scheme: 'file', path: p, fsPath: p, query: '' }),
    from: (o) => ({ ...o, query: o.query || '' }),
  },
  window: {
    createTreeView: () => view,
    registerFileDecorationProvider: (p) => { registered.decorations = p; return { dispose() {} }; },
    showErrorMessage: (m) => { throw new Error(m); },
  },
  workspace: {
    workspaceFolders: [],
    registerTextDocumentContentProvider: () => ({ dispose() {} }),
    openTextDocument: async () => { throw new Error('no documents here'); },
  },
  commands: {
    registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} }; },
    executeCommand: async (id, ...args) => { if (id === 'setContext') contexts[args[0]] = args[1]; return undefined; },
  },
};
const realLoad = Module._load;
Module._load = (request, ...rest) => (request === 'vscode' ? vscodeStub : realLoad(request, ...rest));

function repoWithHistory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-review-'));
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  const write = (p, text) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text); };
  git('init', '-q', '-b', 'main');
  write('app/core/store.py', 'class Store:\n    def add(self, row):\n        return row\n');
  write('app/core/keep.py', 'def keep():\n    return 1\n');
  write('docs/guide.md', '# Guide\ntext\n');
  write('old/gone.py', 'def gone():\n    return 0\n');
  git('add', '.'); git('commit', '-q', '-m', 'one');
  write('app/core/store.py', 'class Store:\n    def add(self, row):\n        return [row]\n\n    def read(self):\n        return []\n');
  write('app/new/fresh.py', 'LIMIT = 3\n\n\ndef fresh():\n    return LIMIT\n');
  fs.rmSync(path.join(dir, 'old/gone.py'));
  git('add', '-A'); git('commit', '-q', '-m', 'two');
  return dir;
}

test('the panel: whole tree, tags, symbols, filters', async () => {
  const repo = repoWithHistory();
  const state = {};
  const context = { subscriptions: [], extension: { packageJSON: { version: 'test' } },
    workspaceState: { get: (k) => state[k], update: async (k, v) => { state[k] = v; } } };
  const ext = require('../extension');
  await ext.activate(context);
  const stateFile = path.join(repo, 'state.json');
  await registered['twinReview.refresh']();          // nothing loaded: a no-op

  // Load through the same object the commands use.
  const review = context.subscriptions.find((s) => s === view) && require('../extension')._review;
  await review.load({ id: 'x', repo, base: 'HEAD~1', head: 'HEAD', baseLabel: 'before', headLabel: 'after', stateFile }, { focus: false });

  const rows = (node, depth = 0) => review.getChildren(node).flatMap((n) => {
    const item = review.getTreeItem(n);
    const tag = item.resourceUri && item.resourceUri.scheme === 'twinreview-tree' ? item.resourceUri.query : '';
    return [`${'  '.repeat(depth)}${item.label}${tag && !tag.startsWith('dir') ? ` [${tag}]` : ''}${n.type === 'symbol' ? ` (${item.description})` : ''}`,
            ...rows(n, depth + 1)];
  });
  assert.deepStrictEqual(rows(), [
    'app',
    '  core',
    '    keep.py [U]',
    '    store.py [M]',
    '      Store.add (changed)',
    '      Store.read (added)',
    '  new',
    '    fresh.py [A]',
    '      LIMIT (added)',
    '      fresh (added)',
    'docs [U]',
    '  guide.md [U]',
    'old',
    '  gone.py [D]',
  ]);
  assert.strictEqual(view.badge.value, 3);
  assert.strictEqual(view.message, '1 added · 1 changed · 1 removed');

  registered['twinReview.hideUnchanged']();
  assert.strictEqual(contexts['twinReview.unchanged'], false);
  assert.deepStrictEqual(rows().filter((r) => !r.includes('(')), ['app', '  core', '    store.py [M]', '  new', '    fresh.py [A]', 'old', '  gone.py [D]']);

  registered['twinReview.onlyAdded']();
  assert.deepStrictEqual(rows(), ['app/new', '  fresh.py [A]', '    LIMIT (added)', '    fresh (added)']);
  assert.match(view.description, /added only/);

  registered['twinReview.showEverything']();
  assert.strictEqual(rows().length, 14);

  const tags = (q) => registered.decorations.provideFileDecoration({ scheme: 'twinreview-tree', query: q });
  assert.strictEqual(tags('A').badge, 'A');
  assert.strictEqual(tags('U').badge, undefined);
  assert.deepStrictEqual([tags('dir:A:2').badge, tags('dir:A:2').color.id], ['2', 'gitDecoration.addedResourceForeground']);

  // Levels: closed at first, then one level at a time, only along the folders that hold changes.
  const fold = () => {
    const seen = {};
    (function walk(node) {
      for (const n of review.getChildren(node)) {
        if (n.type === 'symbol') continue;
        const item = review.getTreeItem(n);
        seen[n.type === 'dir' ? n.path : n.file.path] = ['none', 'closed', 'open'][item.collapsibleState];
        walk(n);
      }
    })();
    return seen;
  };
  assert.strictEqual(review.level, 1);
  assert.deepStrictEqual([fold().app, fold()['app/core'], fold().docs], ['closed', 'closed', 'closed']);
  registered['twinReview.level2']();
  assert.deepStrictEqual([fold().app, fold()['app/core'], fold().docs, fold().old], ['open', 'closed', 'closed', 'open']);
  registered['twinReview.level3']();
  assert.deepStrictEqual([fold()['app/core'], fold()['app/core/store.py']], ['open', 'closed']);
  registered['twinReview.levelAll']();
  assert.deepStrictEqual([fold()['app/core/store.py'], fold().docs, fold()['app/core/keep.py']], ['open', 'closed', 'none']);
  assert.match(view.description, /all levels/);
  const app = review.getTreeItem(review.getChildren()[0]);
  assert.strictEqual(app.resourceUri.query, 'dir:M:2');
  assert.strictEqual(app.description, undefined);

  const written = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepStrictEqual(written.files.map((f) => `${f.status} ${f.path}`), ['M app/core/store.py', 'A app/new/fresh.py', 'D old/gone.py']);
  fs.rmSync(repo, { recursive: true, force: true });
});
