'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const g = require('./lib/git');
const sym = require('./lib/symbols');
const tr = require('./lib/tree');

const SCHEME = 'twinreview';
const TREE = 'twinreview-tree';      // the rows' own scheme, so their tags never leak into the Explorer
const KIND = {
  [vscode.SymbolKind.Class]: 'class', [vscode.SymbolKind.Function]: 'function',
  [vscode.SymbolKind.Method]: 'method', [vscode.SymbolKind.Constructor]: 'constructor',
  [vscode.SymbolKind.Interface]: 'interface', [vscode.SymbolKind.Enum]: 'enum',
  [vscode.SymbolKind.Struct]: 'struct', [vscode.SymbolKind.Namespace]: 'namespace',
  [vscode.SymbolKind.Module]: 'module', [vscode.SymbolKind.Object]: 'object',
  [vscode.SymbolKind.Variable]: 'variable', [vscode.SymbolKind.Constant]: 'constant',
  [vscode.SymbolKind.Field]: 'field', [vscode.SymbolKind.Property]: 'property',
  [vscode.SymbolKind.Key]: 'key', [vscode.SymbolKind.String]: 'section',
  [vscode.SymbolKind.TypeParameter]: 'type', [vscode.SymbolKind.Array]: 'key',
};
const ICON = { class: 'symbol-class', function: 'symbol-function', method: 'symbol-method',
  constructor: 'symbol-constructor', interface: 'symbol-interface', enum: 'symbol-enum',
  struct: 'symbol-struct', namespace: 'symbol-namespace', module: 'symbol-module',
  object: 'symbol-object', variable: 'symbol-variable', constant: 'symbol-constant',
  field: 'symbol-field', property: 'symbol-property', key: 'symbol-key', section: 'symbol-string',
  type: 'symbol-type-parameter', lines: 'symbol-snippet' };
const COLOR = { A: 'gitDecoration.addedResourceForeground', M: 'gitDecoration.modifiedResourceForeground',
  D: 'gitDecoration.deletedResourceForeground', R: 'gitDecoration.renamedResourceForeground' };
const TAG_COLOR = { ...COLOR, U: 'descriptionForeground' };
const FILTER_WORD = { A: 'added', M: 'changed', D: 'removed', U: 'unchanged' };
const WORD = { A: 'added', M: 'changed', D: 'removed', R: 'renamed', C: 'copied' };

function sideUri(repo, ref, file) {
  if (ref === g.WORKING) return vscode.Uri.file(path.join(repo, file));
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + file, query: JSON.stringify({ repo, ref }) });
}
function emptyUri(file) {
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + file, query: JSON.stringify({ empty: true }) });
}

function fromDocumentSymbols(list) {
  return (list || []).filter((s) => s.range).map((s) => ({
    name: s.name, kind: / callback$/.test(s.name) || /^</.test(s.name) ? 'other' : KIND[s.kind] || 'other', start: s.range.start.line, end: s.range.end.line,
    children: fromDocumentSymbols(s.children),
  }));
}

async function providerSymbols(uri, tries) {
  for (let i = 0; i < tries; i++) {
    try {
      await vscode.workspace.openTextDocument(uri);
      const res = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
      if (res && res.length) return fromDocumentSymbols(res);
    } catch { /* no provider, or the document cannot be opened */ }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 700));
  }
  return null;
}

class Review {
  constructor(context) {
    this.context = context;
    this.request = null;        // { id, repo, base, head, baseLabel, headLabel, title }
    this.files = [];
    this.loadId = 0;
    this.level = 1;             // how deep the tree is open: 1 = top-level names only
    this.filter = context.workspaceState.get('twinReview.filter') || tr.ALL.slice();
    vscode.commands.executeCommand('setContext', 'twinReview.unchanged', this.filter.includes('U'));
    this._change = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._change.event;
    this.view = vscode.window.createTreeView('twinReview.changes', { treeDataProvider: this });
    context.subscriptions.push(this.view, this._change);
  }

  // ---- loading
  async load(request, { focus = true } = {}) {
    this.request = request;
    const { repo, base, head } = request;
    try {
      this.files = await g.listChanges(repo, base, head);
    } catch (e) {
      this.files = [];
      vscode.window.showErrorMessage(`Twin Review: ${e.message}`);
      this.writeState(e.message);
      this._change.fire();
      return;
    }
    for (const f of this.files) { f.symbols = null; f.source = null; }
    let all = [];
    try { all = await g.listFiles(repo, head); } catch { /* the changed files alone, then */ }
    this.loadId++;
    this.level = 1;             // every review starts closed: the top-level names, coloured where something changed
    this.tree = tr.buildTree(all, this.files);
    this.nodeOf = this.tree.fileNodes;
    this.view.badge = this.files.length ? { value: this.files.length, tooltip: `${this.files.length} files changed` } : undefined;
    this.describe();
    this._change.fire();
    await this.context.workspaceState.update('twinReview.request', request);
    if (focus) vscode.commands.executeCommand('twinReview.changes.focus');

    // Symbols file by file, a few at a time; the tree fills in as they arrive.
    const queue = this.files.filter((f) => !f.binary).slice(0, 400);
    const workers = Array.from({ length: 4 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        if (this.request !== request) return;
        try { await this.fillSymbols(f); } catch { f.symbols = []; f.source = 'none'; }
        this._change.fire(this.nodeOf.get(f));
      }
    });
    await Promise.all(workers);
    if (this.request === request) this.writeState();
  }

  async fillSymbols(f) {
    const { repo, base, head } = this.request;
    const hunks = await g.fileHunks(repo, base, head, f);
    f.firstLine = hunks.length ? Math.max(0, (hunks[0].newCount ? hunks[0].newStart : hunks[0].newStart) - 1) : 0;
    if (f.status === 'D') { f.symbols = []; f.source = 'none'; return; }
    const text = await g.readSide(repo, head, f.path);
    let symbols = null;
    if (await g.sameAsDisk(repo, head, f.path)) {
      symbols = await providerSymbols(vscode.Uri.file(path.join(repo, f.path)), 2);
      if (symbols) f.source = 'language server';
    }
    if (!symbols) {
      const built = sym.outline(text, f.path);
      if (built.length) { symbols = built; f.source = 'outline'; }
    }
    if (!symbols && head !== g.WORKING) {
      symbols = await providerSymbols(sideUri(repo, head, f.path), 1);
      if (symbols) f.source = 'language server';
    }
    if (!symbols) { symbols = []; f.source = 'none'; }
    if (f.status === 'A') { f.symbols = sym.changedSymbols(symbols, hunks, text, { newFile: true }); return; }
    const oldText = await g.readSide(repo, base, f.oldPath || f.path);
    const oldOutline = sym.outline(oldText, f.oldPath || f.path);
    // Old names are only known where the built-in outline reads the language.
    const oldNames = oldOutline.length ? sym.simpleNames(oldOutline) : null;
    const out = sym.changedSymbols(symbols, hunks, text, { oldNames, oldText });
    out.push(...sym.removedSymbols(oldOutline, sym.outline(text, f.path), hunks));
    out.sort((a, b) => a.line - b.line);
    f.symbols = out;
  }

  writeState(error) {
    if (!this.request || !this.request.stateFile) return;
    const state = {
      id: this.request.id, error: error || null, doneAt: new Date().toISOString(),
      extension: this.context.extension.packageJSON.version,
      base: this.request.baseLabel, head: this.request.headLabel,
      files: this.files.map((f) => ({ path: f.path, status: f.status, adds: f.adds, dels: f.dels,
        source: f.source, symbols: (f.symbols || []).map((s) => ({ name: s.name, kind: s.kind, status: s.status, line: s.line + 1 })) })),
    };
    try {
      fs.mkdirSync(path.dirname(this.request.stateFile), { recursive: true });
      fs.writeFileSync(this.request.stateFile, JSON.stringify(state, null, 1));
    } catch { /* the review is on screen either way */ }
  }

  // ---- filters: which of added / changed / removed / unchanged are on show
  describe() {
    if (!this.request) { this.view.description = undefined; this.view.message = undefined; return; }
    const on = tr.ALL.filter((c) => this.filter.includes(c));
    const only = on.length === tr.ALL.length ? '' : `  ·  ${on.map((c) => FILTER_WORD[c]).join(', ') || 'nothing'} only`;
    this.view.description = `${this.request.baseLabel} → ${this.request.headLabel}${only}  ·  ${this.level >= 99 ? 'all levels' : 'level ' + this.level}`;
    const n = this.tree ? this.tree.root.n : { A: 0, M: 0, D: 0, U: 0 };
    this.view.message = !this.files.length ? 'No difference between the two sides.'
      : !tr.shown(this.tree.root, this.filter) ? 'Nothing matches the filter.'
      : `${n.A} added · ${n.M} changed · ${n.D} removed`;
  }

  setFilter(filter) {
    this.filter = tr.ALL.filter((c) => filter.includes(c));
    this.context.workspaceState.update('twinReview.filter', this.filter);
    vscode.commands.executeCommand('setContext', 'twinReview.unchanged', this.filter.includes('U'));
    this.describe();
    this._change.fire();
  }

  // ---- levels: open the tree one level at a time, only along the folders that hold changes
  setLevel(level) {
    this.level = Math.max(1, level);
    this.describe();
    this._change.fire();
  }

  async pickFilter() {
    const n = this.tree ? this.tree.root.n : { A: 0, M: 0, D: 0, U: 0 };
    const picks = await vscode.window.showQuickPick(
      tr.ALL.map((c) => ({ label: FILTER_WORD[c][0].toUpperCase() + FILTER_WORD[c].slice(1), description: `${n[c]} files`,
                           picked: this.filter.includes(c), c })),
      { canPickMany: true, title: 'Twin Review: which files to show' });
    if (picks) this.setFilter(picks.map((p) => p.c));
  }

  clear() {
    this.request = null; this.files = []; this.tree = null;
    this.view.badge = undefined; this.describe();
    this.context.workspaceState.update('twinReview.request', undefined);
    this._change.fire();
  }

  // ---- the tree: every file of the side under review; changed ones tagged, with their symbols
  getChildren(node) {
    if (!this.tree) return [];
    if (!node || node.type === 'dir') {
      const list = tr.children(node || this.tree.root, this.filter);
      for (const child of list) child.depth = node ? node.depth + 1 : 1;
      return list;
    }
    if (node.type === 'file') return (node.file.symbols || []).map((s) => ({ type: 'symbol', file: node.file, symbol: s }));
    return [];
  }

  getTreeItem(node) {
    // A new load, filter or level gives every row a new id, so VS Code takes the fold state from here.
    const key = `${this.loadId}:${this.filter.join('')}:${this.level}`;
    const open = (node.depth || 1) < this.level;
    if (node.type === 'dir') {
      const changed = node.n.A + node.n.M + node.n.D;
      const item = new vscode.TreeItem(node.label,
        changed && open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `${key}:d:${node.path}`;
      item.iconPath = vscode.ThemeIcon.Folder;
      // The folder's colour says what it holds: only new files, only removed ones, or changes.
      const colour = !changed ? 'U' : node.n.A === changed ? 'A' : node.n.D === changed ? 'D' : 'M';
      item.resourceUri = vscode.Uri.from({ scheme: TREE, path: '/' + node.path, query: changed ? `dir:${colour}:${changed}` : 'U' });
      item.tooltip = changed
        ? `${node.path}\n` + [node.n.A && `${node.n.A} added`, node.n.M && `${node.n.M} changed`, node.n.D && `${node.n.D} removed`].filter(Boolean).join(' · ')
        : `${node.path}\nnothing changed here`;
      return item;
    }
    if (node.type === 'file') {
      const f = node.file;
      const has = f.symbols && f.symbols.length;
      const item = new vscode.TreeItem(node.name,
        !has ? vscode.TreeItemCollapsibleState.None : open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `${key}:f:${f.path}`;
      item.resourceUri = vscode.Uri.from({ scheme: TREE, path: '/' + f.path, query: node.cat });
      if (node.cat === 'U') {
        item.tooltip = `${f.path}\nunchanged`;
        item.contextValue = 'file';
        item.command = { command: 'twinReview.openUnchanged', title: 'Open', arguments: [f] };
        return item;
      }
      const counts = f.binary ? 'binary' : `+${f.adds} −${f.dels}`;
      item.description = `${counts}${f.oldPath ? `  ← ${f.oldPath}` : ''}`;
      item.tooltip = `${f.path}\n${WORD[f.status] || f.status}, ${counts}` + (f.source && f.source !== 'none' ? `\nsymbols from: ${f.source}` : '');
      item.contextValue = 'file';
      item.command = { command: 'twinReview.openDiff', title: 'Open diff', arguments: [f, f.firstLine || 0] };
      return item;
    }
    const s = node.symbol;
    const item = new vscode.TreeItem(s.name, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon(ICON[s.kind] || 'symbol-misc', new vscode.ThemeColor(COLOR[s.status] || COLOR.M));
    item.description = WORD[s.status];
    item.tooltip = `${s.kind} ${s.name}: ${WORD[s.status]} (line ${s.line + 1})`;
    item.command = { command: 'twinReview.openDiff', title: 'Open diff', arguments: [node.file, s.line] };
    return item;
  }

  async openUnchanged(f) {
    if (!this.request) return;
    await vscode.commands.executeCommand('vscode.open', sideUri(this.request.repo, this.request.head, f.path), { preview: true });
  }

  // ---- diffs
  sides(f) {
    const { repo, base, head } = this.request;
    const left = f.status === 'A' ? emptyUri(f.path) : sideUri(repo, base, f.oldPath || f.path);
    const right = f.status === 'D' ? emptyUri(f.path) : sideUri(repo, head, f.path);
    return [left, right];
  }

  async openDiff(f, line) {
    if (!this.request) return;
    if (f.binary) {
      if (f.status !== 'D') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(this.request.repo, f.path)));
      return;
    }
    const [left, right] = this.sides(f);
    const title = `${path.basename(f.path)} (${this.request.baseLabel} ↔ ${this.request.headLabel})`;
    const at = new vscode.Position(Math.max(0, line || 0), 0);
    await vscode.commands.executeCommand('vscode.diff', left, right, title,
      { preview: true, selection: new vscode.Range(at, at) });
  }

  async openAll() {
    if (!this.request || !this.files.length) return;
    const list = this.files.filter((f) => !f.binary).map((f) => {
      const [left, right] = this.sides(f);
      return [vscode.Uri.file(path.join(this.request.repo, f.path)), left, right];
    });
    try {
      await vscode.commands.executeCommand('vscode.changes', `${this.request.baseLabel} ↔ ${this.request.headLabel}`, list);
    } catch (e) {
      vscode.window.showWarningMessage(`Twin Review: this editor cannot open all changes at once (${e.message}).`);
    }
  }
}

async function activate(context) {
  const review = new Review(context);
  module.exports._review = review;        // for the tests

  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
    async provideTextDocumentContent(uri) {
      const q = JSON.parse(uri.query || '{}');
      if (q.empty) return '';
      return g.readSide(q.repo, q.ref, uri.path.replace(/^\//, ''));
    },
  }));

  // The little tag on each row: A, M, D in the colours git uses; unchanged files stay quiet.
  context.subscriptions.push(vscode.window.registerFileDecorationProvider({
    provideFileDecoration(uri) {
      if (uri.scheme !== TREE) return undefined;
      const c = uri.query;
      if (c === 'U') return { color: new vscode.ThemeColor(TAG_COLOR.U) };
      if (c.startsWith('dir:')) {
        const [, colour, count] = c.split(':');
        return { badge: Number(count) > 99 ? '●' : count, tooltip: `${count} file(s) ${colour === 'A' ? 'added' : colour === 'D' ? 'removed' : 'changed'} in here`,
                 color: new vscode.ThemeColor(TAG_COLOR[colour]) };
      }
      return { badge: c, tooltip: FILTER_WORD[c], color: new vscode.ThemeColor(TAG_COLOR[c]) };
    },
  }));

  // The door the CLI knocks on: a request file inside the repository's git directory. The
  // window that has the repository open sees it; no link, no prompt.
  const lastSeen = new Map();
  const consider = async (dir) => {
    const file = path.join(dir, 'request.json');
    let request;
    try { request = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
    if (!request || !request.id || lastSeen.get(dir) === request.id) return;
    lastSeen.set(dir, request.id);
    try {
      const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
      if (state.id === request.id) return;            // already shown, by this or another window
    } catch { /* never shown */ }
    request.stateFile = path.join(dir, 'state.json');
    await review.load(request);
  };
  for (const folder of vscode.workspace.workspaceFolders || []) {
    if (folder.uri.scheme !== 'file') continue;
    const gitDir = await g.gitDir(folder.uri.fsPath);
    if (!gitDir) continue;
    const dir = path.join(gitDir, 'twin-review');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { continue; }
    let timer = null;
    try {
      const watcher = fs.watch(dir, () => { clearTimeout(timer); timer = setTimeout(() => consider(dir), 120); });
      context.subscriptions.push({ dispose: () => watcher.close() });
    } catch { /* no watching on this file system: the Compare command still works */ }
    await consider(dir);
  }
  if (!review.request) {
    const saved = context.workspaceState.get('twinReview.request');
    if (saved) review.load(saved, { focus: false });
  }

  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('twinReview.openDiff', (f, line) => review.openDiff(f, line));
  reg('twinReview.openAll', () => review.openAll());
  reg('twinReview.openUnchanged', (f) => review.openUnchanged(f));
  reg('twinReview.filter', () => review.pickFilter());
  for (const n of [1, 2, 3, 4, 5]) reg(`twinReview.level${n}`, () => review.setLevel(n));
  reg('twinReview.levelAll', () => review.setLevel(99));
  reg('twinReview.levelUp', () => review.setLevel(Math.min(review.level, 20) + 1));
  reg('twinReview.levelDown', () => review.setLevel(Math.min(review.level, 20) - 1));
  reg('twinReview.hideUnchanged', () => review.setFilter(review.filter.filter((c) => c !== 'U')));
  reg('twinReview.showUnchanged', () => review.setFilter([...review.filter, 'U']));
  reg('twinReview.onlyAdded', () => review.setFilter(['A']));
  reg('twinReview.showEverything', () => review.setFilter(tr.ALL));
  reg('twinReview.clear', () => review.clear());
  reg('twinReview.refresh', () => review.request && review.load(review.request, { focus: false }));
  reg('twinReview.openFile', (node) => node && node.file && review.request &&
    vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(review.request.repo, node.file.path))));
  reg('twinReview.compare', async () => {
    const folder = (vscode.workspace.workspaceFolders || [])[0];
    if (!folder) return;
    const repo = await g.topLevel(folder.uri.fsPath);
    if (!repo) return vscode.window.showErrorMessage('Twin Review: this folder is not a git repository.');
    const input = await vscode.window.showInputBox({
      prompt: 'What to review: empty for uncommitted changes, a ref (against your files), or A..B',
      placeHolder: 'main..HEAD',
    });
    if (input === undefined) return;
    const text = input.trim();
    let base = 'HEAD', head = g.WORKING;
    if (text.includes('..')) {
      const [a, b] = text.split(/\.\.\.?/);
      base = a || 'HEAD'; head = b || g.WORKING;
      if (text.includes('...') && head !== g.WORKING) {
        base = (await g.git(repo, ['merge-base', base, head])).trim();
      }
    } else if (text) { base = text; }
    await review.load({ id: `manual-${Date.now()}`, repo, base, head,
      baseLabel: base.length === 40 ? base.slice(0, 8) : base, headLabel: head === g.WORKING ? 'your files' : head });
  });
}

function deactivate() {}

module.exports = { activate, deactivate };
