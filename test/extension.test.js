'use strict';
// The panel's logic run outside VS Code: a stand-in `vscode` module, a real git repository,
// and the real CLI talking to it through the door.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { execFile, execFileSync } = require('child_process');

const DOOR = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-review-door-'));
process.env.TWIN_REVIEW_DOOR = DOOR;       // never the door of the VS Code windows on this machine
const door = require('../lib/door');

class Emitter { constructor() { this.event = () => {}; this.fired = 0; } fire() { this.fired++; } dispose() {} }
const views = {};
const registered = {};
const contexts = {};
const errors = [];
const nothing = () => ({ dispose() {} });
const editors = [];
const editorOn = (uri, lines = 40) => ({
  document: { uri }, painted: new Map(), visibleRanges: [{ start: { line: 0 }, end: { line: lines } }],
  setDecorations(type, list) { this.painted.set(type, list); },
  revealRange(range, how) { this.revealed = { from: range.start.line, to: range.end.line, how }; },
});
const vscodeStub = {
  SymbolKind: new Proxy({}, { get: (_, k) => k }),
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
  ThemeIcon: Object.assign(class { constructor(id) { this.id = id; } }, { Folder: 'folder' }),
  ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(value = '') { this.value = value; } },
  EventEmitter: Emitter,
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Range: class {      // two positions, or the four numbers of them
    constructor(a, b, c, d) {
      const four = typeof a === 'number';
      this.start = four ? { line: a, character: b } : a;
      this.end = four ? { line: c, character: d } : b;
    }
  },
  Uri: {
    file: (p) => ({ scheme: 'file', path: p, fsPath: p, query: '', toString: () => `file://${p}` }),
    from: (o) => ({ ...o, query: o.query || '', toString: () => `${o.scheme}:${o.path}?${o.query || ''}` }),
  },
  OverviewRulerLane: { Full: 7 },
  TextEditorRevealType: { InCenter: 'centre', AtTop: 'top' },
  env: { appRoot: '', appName: 'Stand-in' },
  window: {
    state: { focused: true },
    // The editors on show. Each remembers what was painted on it and where it was scrolled.
    visibleTextEditors: editors,
    onDidChangeVisibleTextEditors: nothing,
    createTextEditorDecorationType: (options) => ({ options, dispose() {} }),
    showTextDocument: async (uri, options) => {
      let editor = editors.find((e) => e.document.uri.toString() === uri.toString());
      if (!editor) editors.push(editor = editorOn(uri));
      editor.opened = options;
      return editor;
    },
    createTreeView: (id, options) => (views[id] = { provider: options.treeDataProvider }),
    registerFileDecorationProvider: (p) => { registered.decorations = p; return { dispose() {} }; },
    onDidChangeWindowState: nothing,
    showErrorMessage: (m) => { errors.push(m); },
  },
  workspace: {
    workspaceFolders: [],
    workspaceFile: undefined,
    onDidChangeWorkspaceFolders: nothing,
    registerTextDocumentContentProvider: nothing,
    openTextDocument: async () => { throw new Error('no documents here'); },
  },
  commands: {
    registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} }; },
    executeCommand: async (id, ...args) => { if (id === 'setContext') contexts[args[0]] = args[1]; return undefined; },
  },
};
const realLoad = Module._load;
Module._load = (request, ...rest) => (request === 'vscode' ? vscodeStub : realLoad(request, ...rest));

const repos = [];
function repoWithHistory() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'twin-review-')));
  repos.push(dir);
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

// One window for the whole file, as in VS Code: the extension is activated once.
const context = { subscriptions: [], extension: { packageJSON: { version: 'test' } },
  workspaceState: { get: () => undefined, update: async () => {} } };
let panel = null;
async function window() {
  if (!panel) {
    await require('../extension').activate(context);
    panel = require('../extension')._panel;
  }
  panel.closeAll();
  return panel;
}
test.after(() => {
  for (const s of context.subscriptions) if (s.dispose) s.dispose();
  for (const dir of [DOOR, ...repos]) fs.rmSync(dir, { recursive: true, force: true });
});

const changes = () => views['twinReview.changes'];
const listed = () => views['twinReview.reviews'].provider.getChildren().map((r) => {
  const item = views['twinReview.reviews'].provider.getTreeItem(r);
  return `${item.iconPath.id === 'circle-filled' ? '>' : ' '} ${item.label}`;
});
// A row's tooltip as it reads, without the backslashes that keep Markdown from taking it for markup.
const tip = (r) => views['twinReview.reviews'].provider.getTreeItem(r).tooltip.value.replace(/\\(.)/g, '$1');
const rows = (node, depth = 0) => panel.getChildren(node).flatMap((n) => {
  const item = panel.getTreeItem(n);
  const tag = item.resourceUri && item.resourceUri.scheme === 'twinreview-tree' ? item.resourceUri.query : '';
  return [`${'  '.repeat(depth)}${item.label}${tag && !tag.startsWith('dir') ? ` [${tag}]` : ''}${n.type === 'symbol' ? ` (${item.description})` : ''}`,
          ...rows(n, depth + 1)];
});

test('the panel: whole tree, tags, symbols, filters', async () => {
  const repo = repoWithHistory();
  const review = await window();
  const stateFile = path.join(repo, 'state.json');
  await registered['twinReview.refresh']();          // nothing loaded: a no-op

  // Load through the same object the commands use.
  await review.load({ id: 'x', repo, base: 'HEAD~1', head: 'HEAD', baseLabel: 'before', headLabel: 'after', stateFile }, { focus: false });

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
  assert.strictEqual(changes().badge.value, 3);
  assert.strictEqual(changes().message, 'before → after  ·  1 added · 1 changed · 1 removed');   // no name given: the two sides are the name

  registered['twinReview.hideUnchanged']();
  assert.strictEqual(contexts['twinReview.unchanged'], false);
  assert.deepStrictEqual(rows().filter((r) => !r.includes('(')), ['app', '  core', '    store.py [M]', '  new', '    fresh.py [A]', 'old', '  gone.py [D]']);

  registered['twinReview.onlyAdded']();
  assert.deepStrictEqual(rows(), ['app/new', '  fresh.py [A]', '    LIMIT (added)', '    fresh (added)']);
  assert.match(changes().description, /added only/);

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
  assert.match(changes().description, /all levels/);
  const app = review.getTreeItem(review.getChildren()[0]);
  assert.strictEqual(app.resourceUri.query, 'dir:M:2');
  assert.strictEqual(app.description, undefined);

  const written = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepStrictEqual(written.files.map((f) => `${f.status} ${f.path}`), ['M app/core/store.py', 'A app/new/fresh.py', 'D old/gone.py']);
});

test('the reviews: several are held, one is on show, each is a click away', async () => {
  const repo = repoWithHistory();
  const review = await window();
  assert.strictEqual(contexts['twinReview.some'], false);
  assert.strictEqual(changes().message, undefined);

  const ask = (id, name, base, head = 'HEAD') => review.load({ id, name, repo, base, head, baseLabel: base, headLabel: head }, { focus: false });
  await ask('1', 'the store reads', 'HEAD~1');
  await ask('2', 'nothing yet', 'HEAD');
  assert.deepStrictEqual(listed(), ['> nothing yet', '  the store reads']);       // the newest first, and on show
  assert.strictEqual(contexts['twinReview.some'], true);
  assert.strictEqual(changes().message, 'nothing yet  ·  HEAD → HEAD  ·  no difference between the two sides');
  assert.strictEqual(changes().badge, undefined);

  // Back to the first: its tree, its badge, and the level it was left at.
  const [second, first] = review.reviews;
  registered['twinReview.show'](first);
  assert.deepStrictEqual(listed(), ['  nothing yet', '> the store reads']);
  assert.strictEqual(changes().message, 'the store reads  ·  HEAD~1 → HEAD  ·  1 added · 1 changed · 1 removed');
  assert.strictEqual(changes().badge.value, 3);
  assert.ok(rows().includes('      Store.read (added)'));
  registered['twinReview.level3']();
  registered['twinReview.show'](second);
  assert.strictEqual(review.level, 1);
  registered['twinReview.show'](first);
  assert.strictEqual(review.level, 3);
  const row = views['twinReview.reviews'].provider.getTreeItem(first);
  assert.strictEqual(row.description, path.basename(repo));
  assert.strictEqual(tip(first), `**the store reads**\n\n${repo}  \nHEAD~1 → HEAD  \n1 added · 1 changed · 1 removed`);

  // The same name in the same repository is the same review asked again: no third row.
  await ask('3', 'nothing yet', 'HEAD~1');
  assert.deepStrictEqual(listed(), ['> nothing yet', '  the store reads']);
  assert.strictEqual(changes().badge.value, 3);

  // A request that cannot be read leaves no row, and says why.
  await ask('4', 'no such commit', 'nowhere');
  assert.deepStrictEqual(listed(), ['> nothing yet', '  the store reads']);
  assert.match(errors.pop(), /nowhere/);

  // Closing the one on show shows the next; closing the last leaves the panel empty.
  registered['twinReview.close']();
  assert.deepStrictEqual(listed(), ['> the store reads']);
  registered['twinReview.close'](review.reviews[0]);
  assert.deepStrictEqual(listed(), []);
  assert.strictEqual(changes().message, undefined);
  assert.strictEqual(contexts['twinReview.some'], false);
  assert.deepStrictEqual(rows(), []);
});

test('a description: read first above the tree, shown in the list, replaced with its review', async () => {
  const repo = repoWithHistory();
  const review = await window();
  const ask = (id, name, about) => review.load({ id, name, about, repo, base: 'HEAD~1', head: 'HEAD', baseLabel: 'HEAD~1', headLabel: 'HEAD' }, { focus: false });
  const TECH = 'HEAD~1 → HEAD · 1 added · 1 changed · 1 removed';

  // The name and the description come first; the two sides and the counts close the paragraph.
  await ask('1', 'the store reads', 'The store can be read now. You asked for it before the demo.');
  assert.strictEqual(changes().message, `the store reads  ·  The store can be read now. You asked for it before the demo. (${TECH})`);
  assert.strictEqual(tip(review.on), '**the store reads**\n\nThe store can be read now. You asked for it before the demo.\n\n' +
    `${repo}  \nHEAD~1 → HEAD  \n1 added · 1 changed · 1 removed`);
  await registered['twinReview.refresh']();
  assert.match(changes().message, /You asked for it before the demo/);        // a refresh keeps it

  // Asked again under the same name: the same row, the new description. Asked without one: none.
  await ask('2', 'the store reads', 'It reads *all* rows <at once>.');
  assert.deepStrictEqual(listed(), ['> the store reads']);
  assert.strictEqual(changes().message, `the store reads  ·  It reads *all* rows <at once>. (${TECH})`);
  const raw = views['twinReview.reviews'].provider.getTreeItem(review.on).tooltip.value;
  assert.ok(raw.includes('It reads \\*all\\* rows \\<at once\\>\\.'), raw);    // plain words in the tooltip, never markup
  await ask('3', 'the store reads');
  assert.deepStrictEqual(listed(), ['> the store reads']);
  assert.strictEqual(changes().message, 'the store reads  ·  HEAD~1 → HEAD  ·  1 added · 1 changed · 1 removed');
  assert.strictEqual(tip(review.on), `**the store reads**\n\n${repo}  \nHEAD~1 → HEAD  \n1 added · 1 changed · 1 removed`);

  // A review with no name of its own still says what it is about.
  await ask('4', undefined, 'Only words.');
  assert.strictEqual(changes().message, `Only words. (${TECH})`);

  // Whoever wrote the request, the window shows one paragraph, of two sentences' length at most.
  await ask('5', 'long', '  two\n lines\tand   spaces. ' + 'These words go on. '.repeat(40));
  const cut = review.on.request.about;
  assert.match(cut, /^two lines and spaces\. These words go on\. [^\n]*\S…$/);
  assert.ok(cut.length <= door.ABOUT && cut.length > door.ABOUT - 20, String(cut.length));
  assert.strictEqual(door.about(cut), cut);
  assert.strictEqual(door.about('x'.repeat(1000)).length, door.ABOUT);                // no word to end at: cut all the same
  for (const not of [undefined, null, 12, ['a'], { text: 'a' }]) assert.strictEqual(door.about(not), '');
});

// What was painted on an editor: which lines, and the words put beside them.
const painted = (editor) => [...editor.painted].flatMap(([type, list]) => list.map((d) => ({
  whole: !!type.options.isWholeLine, from: d.range.start.line, to: d.range.end.line,
  words: [d.hoverMessage && (d.hoverMessage.value || d.hoverMessage),
          d.renderOptions && d.renderOptions.after && d.renderOptions.after.contentText].filter(Boolean).join(' '),
})));
const tinted = (editor) => painted(editor).filter((d) => d.whole).map((d) => [d.from, d.to]);

const PLACES = [
  { path: 'app/core/store.py', start: 2, end: 3, note: 'a row joins the others' },
  { path: 'app/core/store.py', start: 6, end: 6 },
  { path: 'app/new/fresh.py', note: 'where the limit is set' },
];

test('a highlight: the places an agent points at, on the same tree', async () => {
  const repo = repoWithHistory();
  const review = await window();
  const stateFile = path.join(repo, 'state.json');
  await review.load({ id: 'h', name: 'how a row is stored', about: 'A row goes through the store.', repo,
    head: 'WORKING', headLabel: 'your files', places: PLACES, stateFile }, { focus: false });

  // The whole tree of the files as they are, the places under their files, each with its note.
  assert.deepStrictEqual(rows(), [
    'app',
    '  core',
    '    keep.py [U]',
    '    store.py [H]',
    '      Store.add (a row joins the others)',
    '      Store.read (line 6)',
    '  new',
    '    fresh.py [H]',
    'docs [U]',
    '  guide.md [U]',
  ]);
  assert.deepStrictEqual(listed(), ['> how a row is stored']);
  assert.deepStrictEqual(changes().badge, { value: 2, tooltip: '2 files highlighted' });
  assert.strictEqual(changes().message, 'how a row is stored  ·  A row goes through the store. (your files · 3 places in 2 files)');
  assert.strictEqual(changes().title, 'Highlights');
  assert.strictEqual(contexts['twinReview.highlight'], true);
  assert.strictEqual(tip(review.on), `**how a row is stored**\n\nA row goes through the store.\n\n${repo}  \nyour files  \n3 places in 2 files`);

  // Folders count what they hold, in a colour of the extension's own that a theme can set.
  const app = review.getTreeItem(review.getChildren()[0]);
  assert.strictEqual(app.resourceUri.query, 'dir:H:2');
  assert.match(app.tooltip, /2 highlighted/);
  const declared = require('../package.json').contributes.colors.map((c) => c.id);
  const tag = registered.decorations.provideFileDecoration({ scheme: 'twinreview-tree', query: 'H' });
  assert.ok(tag.badge && declared.includes(tag.color.id), JSON.stringify(tag));

  // A file says how many places it holds, or what was said of it whole.
  const file = (p) => review.getTreeItem(review.on.nodeOf.get(review.on.files.find((f) => f.path === p)));
  assert.strictEqual(file('app/core/store.py').description, '2 places');
  assert.strictEqual(file('app/new/fresh.py').description, 'where the limit is set');

  // Nothing is compared in a highlight, so no row says that a file or a folder did not change.
  const rest = review.getChildren(review.getChildren(review.getChildren()[0])[0])[0];        // app/core/keep.py
  const docs = review.getChildren()[1];
  assert.deepStrictEqual([review.getTreeItem(rest).tooltip, review.getTreeItem(docs).tooltip], ['app/core/keep.py', 'docs']);

  // Hiding the rest leaves the highlighted files; a diff's filters never hide a highlight.
  registered['twinReview.hideUnchanged']();
  assert.deepStrictEqual(rows().filter((r) => !r.includes('(')), ['app', '  core', '    store.py [H]', '  new', '    fresh.py [H]']);
  assert.match(changes().description, /highlighted only/);
  registered['twinReview.onlyAdded']();
  assert.strictEqual(rows().filter((r) => r.includes('[H]')).length, 2);
  registered['twinReview.showEverything']();

  // The answer to the CLI: the places as the panel names them.
  const written = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepStrictEqual([written.places, written.head, written.error], [3, 'your files', null]);
  assert.deepStrictEqual(written.files, [
    { path: 'app/core/store.py', status: 'H', source: 'outline', symbols: [
      { name: 'Store.add', kind: 'method', status: 'H', line: 2, end: 3, note: 'a row joins the others' },
      { name: 'Store.read', kind: 'method', status: 'H', line: 6, end: 6 }] },
    { path: 'app/new/fresh.py', status: 'H', source: 'outline', note: 'where the limit is set', symbols: [] },
  ]);

  // A request that names no place leaves no row, and says why.
  await review.load({ id: 'x', name: 'nothing', repo, head: 'WORKING', headLabel: 'your files', places: [{ nope: 1 }] }, { focus: false });
  assert.deepStrictEqual(listed(), ['> how a row is stored']);
  assert.match(errors.pop(), /no place/);
});

test('a highlight: a click opens the file at the place, and its lines are tinted while it is on show', async () => {
  const repo = repoWithHistory();
  const review = await window();
  editors.length = 0;
  await review.load({ id: 'h', name: 'how a row is stored', repo, head: 'WORKING', headLabel: 'your files', places: PLACES }, { focus: false });
  const store = review.on.files.find((f) => f.path === 'app/core/store.py');
  const [add, read] = review.getChildren(review.on.nodeOf.get(store));
  const click = async (node) => { const { command, arguments: args } = review.getTreeItem(node).command; await registered[command](...args); };

  // A row's click: the file itself, not a diff, with the cursor on the place's first line.
  await click(read);
  const [editor] = editors;
  assert.strictEqual(editor.document.uri.fsPath, path.join(repo, 'app/core/store.py'));
  assert.strictEqual(editor.opened.selection.start.line, 5);
  assert.deepStrictEqual(tinted(editor), [[1, 2], [5, 5]]);                    // every place of the file, not only the one clicked
  assert.ok(painted(editor).some((d) => d.from === 1 && d.words.includes('a row joins the others')), JSON.stringify(painted(editor)));

  // A place that fits the editor sits in its middle; a longer one starts at its top, so its first line is never off screen.
  assert.deepStrictEqual(editor.revealed, { from: 5, to: 5, how: 'centre' });
  editor.visibleRanges = [{ start: { line: 0 }, end: { line: 1 } }];
  await click(add);
  assert.deepStrictEqual(editor.revealed, { from: 1, to: 2, how: 'top' });

  // The file's own row opens it at its first place.
  editor.opened = null;
  await click(review.on.nodeOf.get(store));
  assert.strictEqual(editor.opened.selection.start.line, 1);

  // Another review on show: the tint goes. Back on show: it returns. Closed: it goes for good.
  await review.load({ id: 'd', name: 'the store reads', repo, base: 'HEAD~1', head: 'HEAD', baseLabel: 'HEAD~1', headLabel: 'HEAD' }, { focus: false });
  assert.deepStrictEqual(tinted(editor), []);
  assert.strictEqual(changes().title, 'Changes');
  assert.strictEqual(contexts['twinReview.highlight'], false);
  registered['twinReview.show'](review.reviews[1]);
  assert.deepStrictEqual(tinted(editor), [[1, 2], [5, 5]]);
  registered['twinReview.closeAll']();
  assert.deepStrictEqual(tinted(editor), []);
});

test('a highlight in a commit: the tree and the files are that commit\'s', async () => {
  const repo = repoWithHistory();
  const review = await window();
  editors.length = 0;
  await review.load({ id: 'h', name: 'what was there', repo, head: 'HEAD~1', headLabel: 'HEAD~1',
    places: [{ path: 'old/gone.py', start: 1, end: 2, note: 'removed since' }] }, { focus: false });
  assert.deepStrictEqual(rows(), ['app/core [U]', '  keep.py [U]', '  store.py [U]', 'docs [U]', '  guide.md [U]', 'old', '  gone.py [H]', '    gone (removed since)']);
  assert.strictEqual(changes().message, 'what was there  ·  HEAD~1  ·  1 place in 1 file');

  const [gone] = review.on.files;
  const { command, arguments: args } = review.getTreeItem(review.getChildren(review.on.nodeOf.get(gone))[0]).command;
  await registered[command](...args);
  const { uri } = editors[0].document;
  assert.deepStrictEqual([uri.scheme, uri.path, JSON.parse(uri.query)], ['twinreview', '/old/gone.py', { repo, ref: 'HEAD~1' }]);
  assert.deepStrictEqual(tinted(editors[0]), [[0, 1]]);
});

test('the door: a window that is open is asked, the repository\'s own first', () => {
  const at = (pid, folders, focusedAt) => {
    const dir = path.join(DOOR, String(pid));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'window.json'), JSON.stringify({ pid, folders, focusedAt }));
    return dir;
  };
  const gone = at(2147483646, ['/work/platform'], 9e15);          // no such process: its folder is swept
  at(process.ppid, ['/work/other'], 9e15 - 1);                    // a live process, last looked at
  const list = door.windows();
  assert.ok(!fs.existsSync(gone));
  assert.ok(list.every((w) => w.pid !== 2147483646));

  const pick = (repo) => door.choose([
    { pid: 1, folders: ['/work/platform'], focusedAt: 10 },
    { pid: 2, folders: ['/work/other'], focusedAt: 30 },
    { pid: 3, folders: ['/work'], focusedAt: 20 },
  ], repo).pid;
  assert.strictEqual(pick('/work/platform'), 3);                  // open around the repository, and looked at later than 1
  assert.strictEqual(pick('/work/other/sub'), 2);
  assert.strictEqual(pick('/elsewhere/worktree'), 2);             // nobody has it: the window last looked at
  assert.strictEqual(door.choose([], '/work/platform'), null);
  fs.rmSync(path.join(DOOR, String(process.ppid)), { recursive: true, force: true });
});

const cli = (args, env = {}, piped = '') => new Promise((resolve) => {
  const child = execFile(process.execPath, [path.join(__dirname, '..', 'bin', 'twin-review.js'), ...args],
    { encoding: 'utf8', env: { ...process.env, ...env } },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  child.stdin.end(piped);
});

test('the CLI: a named review reaches the window that is open, whatever it has open', async () => {
  const repo = repoWithHistory();
  const review = await window();
  const mine = path.join(DOOR, String(process.pid));
  assert.deepStrictEqual(door.readJson(path.join(mine, 'window.json')).folders, []);     // this window has no folder open

  const shown = await cli(['-C', repo, 'HEAD~1..HEAD', '--name', '  the store\n reads ', '--no-open', '--json']);
  assert.strictEqual(shown.code, 0, shown.stderr);
  const state = JSON.parse(shown.stdout);
  assert.strictEqual(state.name, 'the store reads');
  assert.deepStrictEqual(state.files.map((f) => `${f.status} ${f.path}`), ['M app/core/store.py', 'A app/new/fresh.py', 'D old/gone.py']);
  assert.deepStrictEqual(listed(), ['> the store reads']);
  assert.strictEqual(review.on.request.repo, repo);

  // A full commit id is shown in git's short form.
  const sha = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const byId = await cli(['-C', repo, `HEAD~1..${sha}`, '--name', 'the store reads', '--no-open']);
  assert.match(byId.stdout, new RegExp(`^Shown in VS Code \\(Twin Review\\) as "the store reads": HEAD~1 → ${sha.slice(0, 7)}, 3 file`));
  assert.deepStrictEqual(listed(), ['> the store reads']);

  // A second one joins it; the printed form names it.
  const second = await cli(['-C', repo, '-c', 'HEAD', '-n', 'last commit', '--no-open']);
  assert.match(second.stdout, /^Shown in VS Code \(Twin Review\) as "last commit": .*, 3 file\(s\)/);
  assert.deepStrictEqual(listed(), ['> last commit', '  the store reads']);
  assert.deepStrictEqual(fs.readdirSync(mine), ['window.json']);                          // requests taken, answers read

  // A window that does not take the request is passed over, and not asked again.
  const deaf = path.join(DOOR, String(process.ppid));
  fs.mkdirSync(deaf);
  fs.writeFileSync(path.join(deaf, 'window.json'), JSON.stringify({ pid: process.ppid, folders: [repo], focusedAt: 9e15 }));
  const third = await cli(['-C', repo, '--staged', '--name', 'staged', '--no-open', '--no-wait']);
  assert.strictEqual(third.stdout, 'requested: staged (HEAD → staged)\n');
  assert.deepStrictEqual(fs.readdirSync(deaf), []);
  // --no-wait returns once the window has the request; the review is on show a moment later.
  for (let i = 0; i < 100 && listed()[0] !== '> staged'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(listed()[0], '> staged');
  fs.rmSync(deaf, { recursive: true, force: true });
});

test('the CLI: --about carries a description to the panel and back', async () => {
  const repo = repoWithHistory();
  await window();
  const ask = async (...args) => {
    const out = await cli(['-C', repo, 'HEAD~1..HEAD', '--no-open', '--json', ...args]);
    assert.strictEqual(out.code, 0, out.stderr);
    return { said: out.stderr, state: JSON.parse(out.stdout) };
  };
  const TECH = 'HEAD~1 → HEAD · 1 added · 1 changed · 1 removed';

  const first = await ask('--name', 'the store reads', '--about', '  The store can be\n read now.\tYou asked for it. ');
  assert.strictEqual(first.state.about, 'The store can be read now. You asked for it.');
  assert.strictEqual(first.said, '');
  assert.strictEqual(changes().message, `the store reads  ·  The store can be read now. You asked for it. (${TECH})`);

  // Asked again under the same name: one review, with the new description.
  const again = await ask('-n', 'the store reads', '-a', 'Now with its tests.');
  assert.strictEqual(again.state.about, 'Now with its tests.');
  assert.deepStrictEqual(listed(), ['> the store reads']);
  assert.strictEqual(changes().message, `the store reads  ·  Now with its tests. (${TECH})`);

  // Without the option there is none: not in the answer, not in the panel.
  const bare = await ask('--name', 'the store reads');
  assert.ok(!('about' in bare.state));
  assert.deepStrictEqual(listed(), ['> the store reads']);
  assert.strictEqual(changes().message, 'the store reads  ·  HEAD~1 → HEAD  ·  1 added · 1 changed · 1 removed');

  // Too long, on many lines: one paragraph cut at a word's end, and the CLI says it cut.
  const long = await ask('--name', 'long', '--about', 'These words go on.\n'.repeat(40));
  assert.ok(long.state.about.length <= door.ABOUT, String(long.state.about.length));
  assert.match(long.state.about, /^These words go on\. These words go on\. [^\n]*\S…$/);
  assert.match(long.said, /^twin-review: the description was cut to 300 characters/);
  assert.ok(changes().message.startsWith(`long  ·  ${long.state.about} (`));
});

test('the CLI: a window from before descriptions shows the review, and the CLI says what is missing', async () => {
  const repo = repoWithHistory();
  await window();
  // A window of 0.4, played by hand: it has the repository open, takes the request and answers
  // with what it knows, which has no `about`.
  const old = path.join(DOOR, String(process.ppid));
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'window.json'), JSON.stringify({ pid: process.ppid, folders: [repo], focusedAt: 9e15 }));
  let asked = null;
  const answering = (async () => {
    for (let i = 0; i < 400 && !asked; i++) {
      [asked] = door.take(old);
      if (!asked) await new Promise((r) => setTimeout(r, 25));
    }
    if (asked) door.writeJson(door.stateFile(old, asked.id), { id: asked.id, name: asked.name, error: null, doneAt: new Date().toISOString(),
      extension: '0.4.0', base: asked.baseLabel, head: asked.headLabel, files: [] });
  })();
  const out = await cli(['-C', repo, 'HEAD~1..HEAD', '--name', 'the store reads', '--about', 'The store can be read now.', '--no-open']);
  await answering;
  fs.rmSync(old, { recursive: true, force: true });
  assert.strictEqual(asked.about, 'The store can be read now.');                          // the field travels; the old window does not read it
  assert.strictEqual(out.code, 0, out.stderr);
  assert.match(out.stdout, /^Shown in VS Code \(Twin Review\) as "the store reads"/);
  assert.match(out.stderr, /without its description: its Twin Review is 0\.4\.0/);
  assert.deepStrictEqual(listed(), []);                                                    // this window was not the one asked
});

test('the CLI: highlight shows the places it is given, typed or piped', async () => {
  const repo = repoWithHistory();
  const review = await window();
  const typed = await cli(['highlight', '-C', repo, '--name', 'how a row is stored', '--about', 'A row goes through the store.', '--no-open', '--json',
    'app/core/store.py:2-3 a row joins the others', path.join(repo, 'app/new/fresh.py')]);
  assert.strictEqual(typed.code, 0, typed.stderr);
  const state = JSON.parse(typed.stdout);
  assert.deepStrictEqual([state.name, state.about, state.head, state.places], ['how a row is stored', 'A row goes through the store.', 'your files', 2]);
  assert.deepStrictEqual(state.files.map((f) => [f.path, ...f.symbols.map((s) => `${s.name}:${s.line}-${s.end} ${s.note}`)]),
    [['app/core/store.py', 'Store.add:2-3 a row joins the others'], ['app/new/fresh.py']]);
  assert.deepStrictEqual(listed(), ['> how a row is stored']);
  assert.ok(rows().includes('      Store.add (a row joins the others)'), rows().join('\n'));
  assert.strictEqual(review.on.request.repo, repo);

  // Piped: one place a line, blank lines skipped, a line of `grep -n` read as it is. What the
  // panel shows is printed for the agent: each place with the name the panel gave it.
  const piped = await cli(['highlight', '-C', repo, '-n', 'what is returned', '--no-open'], {},
    'app/core/store.py:3:        return [row]\n\napp/core/keep.py:2\n');
  assert.strictEqual(piped.code, 0, piped.stderr);
  assert.match(piped.stdout, /^Shown in VS Code \(Twin Review\) as "what is returned": 2 places in 2 files of your files\n/);
  assert.match(piped.stdout, /\n  app\/core\/keep\.py\n +function keep +:2\n/);
  assert.match(piped.stdout, /\n  app\/core\/store\.py\n +method Store\.add +:3 +return \[row\]\n/);
  assert.deepStrictEqual(listed(), ['> what is returned', '  how a row is stored']);

  // A path is read from the folder the command is given, or from the repository's root; a
  // place that runs past the end of its file stops there.
  const inside = await cli(['highlight', '-C', path.join(repo, 'app'), '-n', 'from a folder', '--no-open', '--json', 'core/keep.py:1-99', 'docs/guide.md']);
  assert.strictEqual(inside.code, 0, inside.stderr);
  const found = JSON.parse(inside.stdout).files;
  assert.deepStrictEqual(found.map((f) => f.path), ['app/core/keep.py', 'docs/guide.md']);
  assert.deepStrictEqual([found[0].symbols[0].name, found[0].symbols[0].line, found[0].symbols[0].end], ['keep', 1, 2]);

  // --at: the places are in a commit, whatever the files on disk hold now.
  const before = await cli(['highlight', '-C', repo, '--at', 'HEAD~1', '-n', 'what was there', '--no-open', '--json', 'old/gone.py:1-2 removed since']);
  assert.strictEqual(before.code, 0, before.stderr);
  const was = JSON.parse(before.stdout);
  assert.deepStrictEqual([was.head, was.files[0].path, was.files[0].symbols[0].name], ['HEAD~1', 'old/gone.py', 'gone']);
});

test('the CLI: highlight refuses a place that is not there, and shows nothing', async () => {
  const repo = repoWithHistory();
  await window();
  const refused = async (args, piped = '') => {
    const out = await cli(['highlight', '-C', repo, '-n', 'wrong', '--no-open', ...args], {}, piped);
    assert.strictEqual(out.code, 2, out.stdout + out.stderr);
    return out.stderr;
  };
  assert.match(await refused(['app/core/keep.py:1', 'app/nowhere.py:3 a guess']), /app\/nowhere\.py: no such file in your files/);
  assert.match(await refused(['app/core/keep.py:40']), /app\/core\/keep\.py:40.*the file has 2 lines/);
  assert.match(await refused(['old/gone.py:1']), /old\/gone\.py: no such file in your files/);          // removed since: only --at finds it
  assert.match(await refused(['--at', 'HEAD~1', 'app/new/fresh.py']), /app\/new\/fresh\.py: no such file in HEAD~1/);
  assert.match(await refused(['app']), /app: no such file/);                                             // a folder is no place
  assert.match(await refused(['/etc/hosts:1']), /outside the repository/);
  assert.match(await refused(['app/core/keep.py:0']), /counted from 1/);
  assert.match(await refused([]), /no place given/);
  assert.deepStrictEqual(listed(), []);
});

test('the CLI: a window from before highlights is told apart, and the CLI says to reload it', async () => {
  const repo = repoWithHistory();
  await window();
  // A window of 0.5, played by hand: it takes a highlight for a diff with no first side, and
  // answers with the complaint that gives.
  const old = path.join(DOOR, String(process.ppid));
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'window.json'), JSON.stringify({ pid: process.ppid, folders: [repo], focusedAt: 9e15 }));
  let asked = null;
  const answering = (async () => {
    for (let i = 0; i < 400 && !asked; i++) {
      [asked] = door.take(old);
      if (!asked) await new Promise((r) => setTimeout(r, 25));
    }
    if (asked) door.writeJson(door.stateFile(old, asked.id), { id: asked.id, name: asked.name, error: 'The "args[6]" argument must be of type string.',
      doneAt: new Date().toISOString(), extension: '0.5.0', head: asked.headLabel, files: [] });
  })();
  const out = await cli(['highlight', '-C', repo, '-n', 'how a row is stored', '--no-open', 'app/core/keep.py:1']);
  await answering;
  fs.rmSync(old, { recursive: true, force: true });
  assert.deepStrictEqual(asked.places, [{ path: 'app/core/keep.py', start: 1, end: 1 }]);
  assert.strictEqual(out.code, 3, out.stderr);
  assert.match(out.stderr, /its Twin Review is 0\.5\.0, from before highlights/);
  assert.doesNotMatch(out.stderr, /args\[6\]/);
  assert.deepStrictEqual(listed(), []);
});

test('the CLI: with no window open and --no-open, it says so and starts nothing', async () => {
  const repo = repoWithHistory();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-review-door-'));
  repos.push(empty);
  const out = await cli(['-C', repo, 'HEAD~1..HEAD', '--no-open'], { TWIN_REVIEW_DOOR: empty });
  assert.strictEqual(out.code, 3);
  assert.match(out.stderr, /no VS Code window with Twin Review is open/);
});
