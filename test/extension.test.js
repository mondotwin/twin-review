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
  env: { appRoot: '', appName: 'Stand-in' },
  window: {
    state: { focused: true },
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
  assert.match(row.tooltip, /HEAD~1 → HEAD\n3 file\(s\) changed$/);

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

const cli = (args, env = {}) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(__dirname, '..', 'bin', 'twin-review.js'), ...args],
    { encoding: 'utf8', env: { ...process.env, ...env } },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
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

test('the CLI: with no window open and --no-open, it says so and starts nothing', async () => {
  const repo = repoWithHistory();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-review-door-'));
  repos.push(empty);
  const out = await cli(['-C', repo, 'HEAD~1..HEAD', '--no-open'], { TWIN_REVIEW_DOOR: empty });
  assert.strictEqual(out.code, 3);
  assert.match(out.stderr, /no VS Code window with Twin Review is open/);
});
