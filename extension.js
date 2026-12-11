'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const g = require('./lib/git');
const door = require('./lib/door');
const sym = require('./lib/symbols');
const tr = require('./lib/tree');
const pl = require('./lib/places');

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
  D: 'gitDecoration.deletedResourceForeground', R: 'gitDecoration.renamedResourceForeground',
  H: 'twinReview.highlightForeground' };          // a highlight's own colour (package.json), none of git's
const TAG_COLOR = { ...COLOR, U: 'descriptionForeground' };
const FILTER_WORD = { A: 'added', M: 'changed', D: 'removed', H: 'highlighted', U: 'unchanged' };
const WORD = { A: 'added', M: 'changed', D: 'removed', R: 'renamed', C: 'copied' };
const KEEP = 40;                     // reviews a window holds; the oldest goes when one more arrives
const REPLACED = 'replaced by a later request for the same review';
// Plain words inside a Markdown tooltip. Not MarkdownString.appendText: it makes every space a
// non-breaking one, and a sentence then never wraps.
const plain = (text) => String(text).replace(/[\\`*_{}[\]()#+\-.!~<>|&]/g, '\\$&');
const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// What a review is of, in words: its two sides, or for a highlight the one side it points into.
const sidesOf = (q) => (q.places ? q.headLabel : `${q.baseLabel} → ${q.headLabel}`);
const END = Number.MAX_SAFE_INTEGER;      // past a line's last character: the editor stops at its end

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

// A file's symbols as one side holds it: the language server's when the file on disk is that
// side, the built-in outline otherwise.
async function sideSymbols(repo, ref, file, text) {
  if (await g.sameAsDisk(repo, ref, file)) {
    const symbols = await providerSymbols(vscode.Uri.file(path.join(repo, file)), 2);
    if (symbols) return { symbols, source: 'language server' };
  }
  const built = sym.outline(text, file);
  if (built.length) return { symbols: built, source: 'outline' };
  const symbols = ref === g.WORKING ? null : await providerSymbols(sideUri(repo, ref, file), 1);
  return symbols ? { symbols, source: 'language server' } : { symbols: [], source: 'none' };
}

class Panel {
  constructor(context) {
    this.context = context;
    // Every review this window was asked for, newest first. They live in memory: closing the
    // window loses them, and asking again brings one back.
    this.reviews = [];          // each { request, files, tree, nodeOf, level, run, loaded }
    this.on = null;             // the one on show
    this.filter = context.workspaceState.get('twinReview.filter') || tr.ALL.slice();
    vscode.commands.executeCommand('setContext', 'twinReview.unchanged', this.filter.includes('U'));
    this._change = new vscode.EventEmitter();
    this._listed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._change.event;
    this.view = vscode.window.createTreeView('twinReview.changes', { treeDataProvider: this });
    this.list = vscode.window.createTreeView('twinReview.reviews', { treeDataProvider: {
      onDidChangeTreeData: this._listed.event,
      getChildren: (row) => (row ? [] : this.reviews),
      getTreeItem: (r) => this.reviewItem(r),
    } });
    // The lines a highlight points at are tinted in the editor, their note at the end of the first.
    this.tint = vscode.window.createTextEditorDecorationType({ isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('twinReview.highlightBackground'),
      overviewRulerColor: new vscode.ThemeColor(COLOR.H), overviewRulerLane: vscode.OverviewRulerLane.Full });
    this.said = vscode.window.createTextEditorDecorationType({
      after: { color: new vscode.ThemeColor(COLOR.H), fontStyle: 'italic', margin: '0 0 0 3em' } });
    context.subscriptions.push(this.view, this.list, this._change, this._listed, this.tint, this.said,
      vscode.window.onDidChangeVisibleTextEditors(() => this.paint()));
  }

  // ---- loading
  async load(request, { focus = true } = {}) {
    const name = request.name || sidesOf(request);
    request = { ...request, name, about: door.about(request.about) };
    // The same name in the same repository is the same review asked again: it keeps its place,
    // and takes the new request whole, description included.
    let r = this.reviews.find((x) => x.request.id === request.id)
         || this.reviews.find((x) => x.request.repo === request.repo && x.request.name === name);
    if (r) r.request = request;
    else {
      const tree = tr.buildTree([], []);        // empty until the first load has read the two sides
      r = { request, files: [], tree, nodeOf: tree.fileNodes, level: 1, run: 0, loaded: false };
      this.reviews.unshift(r);
      this.reviews.length = Math.min(this.reviews.length, KEEP);
    }
    const run = ++r.run;        // a later load of the same review makes this one stop
    const { repo, base, head } = request;
    let files;
    try {
      // What the tree marks: for a diff what git says differs, for a highlight what the request points at.
      files = request.places ? pl.files(request.places) : await g.listChanges(repo, base, head);
      if (request.places && !files.length) throw new Error('no place to show: the request names none');
    } catch (e) {
      this.writeState(request, [], e.message);
      this.close(r);
      vscode.window.showErrorMessage(`Twin Review: ${e.message}`);
      return;
    }
    let all = [];
    try { all = await g.listFiles(repo, head); } catch { /* the changed files alone, then */ }
    if (run !== r.run) return this.writeState(request, [], REPLACED);
    for (const f of files) { f.symbols = null; f.source = null; }
    const tree = tr.buildTree(all, files);
    Object.assign(r, { files, tree, nodeOf: tree.fileNodes, level: 1, loaded: true });   // every review starts closed
    this.show(r, { focus });

    // Symbols file by file, a few at a time; the tree fills in as they arrive, on show or not.
    const queue = files.filter((f) => !f.binary).slice(0, 400);
    const workers = Array.from({ length: 4 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        if (run !== r.run || !this.reviews.includes(r)) return;
        try { await (request.places ? this.fillPlaces(request, f) : this.fillSymbols(request, f)); } catch { f.symbols = []; f.source = 'none'; }
        if (run === r.run && this.on === r) this._change.fire(r.nodeOf.get(f));
      }
    });
    await Promise.all(workers);
    this.writeState(request, files, run === r.run ? null : REPLACED);
  }

  async fillSymbols(request, f) {
    const { repo, base, head } = request;
    const hunks = await g.fileHunks(repo, base, head, f);
    f.firstLine = hunks.length ? Math.max(0, (hunks[0].newCount ? hunks[0].newStart : hunks[0].newStart) - 1) : 0;
    if (f.status === 'D') { f.symbols = []; f.source = 'none'; return; }
    const text = await g.readSide(repo, head, f.path);
    const { symbols, source } = await sideSymbols(repo, head, f.path, text);
    f.source = source;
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

  // A highlighted file's rows: its places, each named by the symbol around it.
  async fillPlaces(request, f) {
    const { repo, head } = request;
    const text = await g.readSide(repo, head, f.path);
    const { symbols, source } = await sideSymbols(repo, head, f.path, text);
    f.source = source;
    f.symbols = pl.rows(f.places, symbols, text);
  }

  // The answer to the CLI that asked: what the panel shows, or why it shows nothing.
  writeState(q, files, error) {
    if (!q.stateFile) return;
    const state = {
      id: q.id, name: q.name, ...(q.about && { about: q.about }), error: error || null, doneAt: new Date().toISOString(),
      extension: this.context.extension.packageJSON.version,
      base: q.baseLabel, head: q.headLabel,
      ...(q.places && { places: pl.count(files) }),        // a window from before highlights says none
      files: files.map((f) => ({ path: f.path, status: f.status, adds: f.adds, dels: f.dels,
        source: f.source, ...(f.note && { note: f.note }),
        symbols: (f.symbols || []).map((s) => ({ name: s.name, kind: s.kind, status: s.status, line: s.line + 1,
          ...(s.status === 'H' && { end: s.end + 1 }), ...(s.note && { note: s.note }) })) })),
    };
    try { door.writeJson(q.stateFile, state); } catch { /* the review is on screen either way */ }
  }

  // ---- the reviews: one on show, the others a click away
  show(r, { focus = false } = {}) {
    this.on = r || null;
    const lit = !!(r && r.request.places);
    this.view.title = lit ? 'Highlights' : 'Changes';
    this.view.badge = r && r.files.length ? { value: r.files.length, tooltip: `${r.files.length} files ${lit ? 'highlighted' : 'changed'}` } : undefined;
    vscode.commands.executeCommand('setContext', 'twinReview.some', this.reviews.length > 0);
    vscode.commands.executeCommand('setContext', 'twinReview.highlight', lit);
    this.describe();
    this.paint();
    this._change.fire();
    this._listed.fire();
    if (r && focus) vscode.commands.executeCommand('twinReview.changes.focus');
  }

  close(r) {
    const at = this.reviews.indexOf(r);
    if (at < 0) return;
    this.reviews.splice(at, 1);
    this.show(this.on === r ? this.reviews[Math.min(at, this.reviews.length - 1)] : this.on);
  }

  closeAll() {
    this.reviews = [];
    this.show(null);
  }

  // What a review holds, in words.
  summary(r) {
    const n = r.tree.root.n;
    if (r.request.places) return !r.loaded ? 'reading the files' : `${some(pl.count(r.files), 'place')} in ${some(r.files.length, 'file')}`;
    return !r.loaded ? 'reading the two sides' : !r.files.length ? 'no difference between the two sides'
      : `${n.A} added · ${n.M} changed · ${n.D} removed`;
  }

  reviewItem(r) {
    const q = r.request;
    const sides = sidesOf(q);
    const item = new vscode.TreeItem(q.name, vscode.TreeItemCollapsibleState.None);
    item.id = `review:${q.id}:${r.run}`;
    item.description = path.basename(q.repo);          // the repository or worktree it is of
    // Hovering a row says what the review is before it is put on show: its name, what it is
    // about, then where it comes from, one line each.
    const from = [q.repo, q.name !== sides && sides, this.summary(r)].filter(Boolean).map(plain).join('  \n');
    item.tooltip = new vscode.MarkdownString([`**${plain(q.name)}**`, plain(q.about), from].filter(Boolean).join('\n\n'));
    item.iconPath = new vscode.ThemeIcon(r === this.on ? 'circle-filled' : 'circle-outline');
    item.contextValue = 'review';
    item.command = { command: 'twinReview.show', title: 'Show', arguments: [r] };
    return item;
  }

  // ---- filters: which of added / changed / removed / unchanged are on show
  describe() {
    const r = this.on;
    if (!r) { this.view.description = undefined; this.view.message = undefined; return; }
    const on = tr.ALL.filter((c) => this.filter.includes(c));
    const only = r.request.places ? (this.filter.includes('U') ? '' : 'highlighted only  ·  ')
      : on.length === tr.ALL.length ? '' : `${on.map((c) => FILTER_WORD[c]).join(', ') || 'nothing'} only  ·  `;
    this.view.description = `${only}${r.level >= 99 ? 'all levels' : 'level ' + r.level}`;
    // The line above the tree: the review's name, its two sides, what changed. The header has
    // no room for a name beside its buttons.
    const q = r.request;
    const sides = sidesOf(q);
    const named = q.name !== sides && q.name;
    const what = r.loaded && r.files.length && !tr.shown(r.tree.root, this.cats) ? 'nothing matches the filter' : this.summary(r);
    // With a description, the person reads the name and what the review is about first; the two
    // sides and the counts close the paragraph, in brackets. The message is one plain string
    // that VS Code wraps: it keeps no line break and takes no style.
    this.view.message = q.about
      ? `${[named, q.about].filter(Boolean).join('  ·  ')} (${sides} · ${what})`
      : [named, sides, what].filter(Boolean).join('  ·  ');
  }

  // The categories on show. A diff's filter names what changed; a highlight shows its places
  // whatever that filter says, with the rest of the tree or without it.
  get cats() {
    return this.on && this.on.request.places ? (this.filter.includes('U') ? ['H', 'U'] : ['H']) : this.filter;
  }

  setFilter(filter) {
    this.filter = tr.ALL.filter((c) => filter.includes(c));
    this.context.workspaceState.update('twinReview.filter', this.filter);
    vscode.commands.executeCommand('setContext', 'twinReview.unchanged', this.filter.includes('U'));
    this.describe();
    this._change.fire();
  }

  // ---- levels: open the tree one level at a time, only along the folders that hold changes
  get level() { return this.on ? this.on.level : 1; }

  setLevel(level) {
    if (!this.on) return;
    this.on.level = Math.max(1, level);
    this.describe();
    this._change.fire();
  }

  async pickFilter() {
    const n = this.on ? this.on.tree.root.n : { A: 0, M: 0, D: 0, U: 0 };
    const picks = await vscode.window.showQuickPick(
      tr.ALL.map((c) => ({ label: FILTER_WORD[c][0].toUpperCase() + FILTER_WORD[c].slice(1), description: `${n[c]} files`,
                           picked: this.filter.includes(c), c })),
      { canPickMany: true, title: 'Twin Review: which files to show' });
    if (picks) this.setFilter(picks.map((p) => p.c));
  }

  // ---- the tree: every file of the side under review; changed ones tagged, with their symbols
  getChildren(node) {
    if (!this.on) return [];
    if (!node || node.type === 'dir') {
      const list = tr.children(node || this.on.tree.root, this.cats);
      for (const child of list) child.depth = node ? node.depth + 1 : 1;
      return list;
    }
    if (node.type === 'file') return (node.file.symbols || []).map((s) => ({ type: 'symbol', file: node.file, symbol: s }));
    return [];
  }

  getTreeItem(node) {
    // Another review, load, filter or level gives every row a new id, so VS Code takes the fold state from here.
    const key = `${this.on.request.id}:${this.on.run}:${this.filter.join('')}:${this.level}`;
    const open = (node.depth || 1) < this.level;
    const lit = !!this.on.request.places;       // a highlight compares nothing: its other rows are not "unchanged"
    if (node.type === 'dir') {
      const changed = node.n.A + node.n.M + node.n.D + node.n.H;
      const item = new vscode.TreeItem(node.label,
        changed && open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `${key}:d:${node.path}`;
      item.iconPath = vscode.ThemeIcon.Folder;
      // The folder's colour says what it holds: only new files, only removed ones, changes, or highlights.
      const colour = !changed ? 'U' : node.n.H === changed ? 'H' : node.n.A === changed ? 'A' : node.n.D === changed ? 'D' : 'M';
      item.resourceUri = vscode.Uri.from({ scheme: TREE, path: '/' + node.path, query: changed ? `dir:${colour}:${changed}` : 'U' });
      item.tooltip = changed
        ? `${node.path}\n` + [node.n.A && `${node.n.A} added`, node.n.M && `${node.n.M} changed`, node.n.D && `${node.n.D} removed`, node.n.H && `${node.n.H} highlighted`].filter(Boolean).join(' · ')
        : lit ? node.path : `${node.path}\nnothing changed here`;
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
        item.tooltip = lit ? f.path : `${f.path}\nunchanged`;
        item.contextValue = 'file';
        item.command = { command: 'twinReview.openUnchanged', title: 'Open', arguments: [f] };
        return item;
      }
      if (node.cat === 'H') {
        // What was said of the file whole, or how many places it holds; the rows under it say the rest.
        item.description = f.note || some(pl.count([f]), 'place');
        item.tooltip = [f.path, f.note, f.source && f.source !== 'none' && `symbols from: ${f.source}`].filter(Boolean).join('\n');
        item.contextValue = 'file';
        item.command = { command: 'twinReview.openPlace', title: 'Open', arguments: [f] };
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
    if (s.status === 'H') {
      const lines = s.start === s.end ? `line ${s.start + 1}` : `lines ${s.start + 1}-${s.end + 1}`;
      item.description = s.note || lines;
      item.tooltip = [`${s.kind === 'lines' ? '' : s.kind + ' '}${s.name}: ${lines}`, s.note].filter(Boolean).join('\n');
      item.command = { command: 'twinReview.openPlace', title: 'Open', arguments: [node.file, s] };
      return item;
    }
    item.description = WORD[s.status];
    item.tooltip = `${s.kind} ${s.name}: ${WORD[s.status]} (line ${s.line + 1})`;
    item.command = { command: 'twinReview.openDiff', title: 'Open diff', arguments: [node.file, s.line] };
    return item;
  }

  async openUnchanged(f) {
    if (!this.on) return;
    const { repo, head } = this.on.request;
    await vscode.commands.executeCommand('vscode.open', sideUri(repo, head, f.path), { preview: true });
  }

  // ---- highlights: a click opens the file itself at the place; its lines are tinted while the review is on show
  async openPlace(f, row) {
    if (!this.on) return;
    const { repo, head } = this.on.request;
    const uri = sideUri(repo, head, f.path);
    // A file named whole, of any kind, opens as VS Code opens it.
    if (!row && !f.places.length) return vscode.commands.executeCommand('vscode.open', uri, { preview: true });
    // A row opens at its place; the file's own row, at its first.
    const [s, e] = row ? [row.start, row.end] : [f.places[0].start - 1, f.places[0].end - 1];
    const at = new vscode.Position(s, 0);
    const editor = await vscode.window.showTextDocument(uri, { preview: true, selection: new vscode.Range(at, at) });
    // A place that fits the editor sits in its middle; a longer one starts at its top, so its first line is on screen.
    const seen = editor.visibleRanges[0];
    const fits = !seen || e - s + 2 < seen.end.line - seen.start.line;
    editor.revealRange(new vscode.Range(s, 0, e, 0), fits ? vscode.TextEditorRevealType.InCenter : vscode.TextEditorRevealType.AtTop);
    this.paint();
  }

  // Every editor on show that holds a file of the highlight on show has its places tinted; every other has none.
  paint() {
    const r = this.on;
    const lit = new Map();
    if (r && r.request.places) for (const f of r.files) lit.set(sideUri(r.request.repo, r.request.head, f.path).toString(), f.places);
    for (const editor of vscode.window.visibleTextEditors) {
      const places = lit.get(editor.document.uri.toString()) || [];
      editor.setDecorations(this.tint, places.map((p) => ({ range: new vscode.Range(p.start - 1, 0, p.end - 1, 0),
        ...(p.note && { hoverMessage: new vscode.MarkdownString(plain(p.note)) }) })));
      editor.setDecorations(this.said, places.filter((p) => p.note).map((p) => ({
        range: new vscode.Range(p.start - 1, END, p.start - 1, END), renderOptions: { after: { contentText: p.note } } })));
    }
  }

  // ---- diffs
  sides(f) {
    const { repo, base, head } = this.on.request;
    const left = f.status === 'A' ? emptyUri(f.path) : sideUri(repo, base, f.oldPath || f.path);
    const right = f.status === 'D' ? emptyUri(f.path) : sideUri(repo, head, f.path);
    return [left, right];
  }

  async openDiff(f, line) {
    if (!this.on) return;
    const q = this.on.request;
    if (f.binary) {
      if (f.status !== 'D') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(q.repo, f.path)));
      return;
    }
    const [left, right] = this.sides(f);
    const title = `${path.basename(f.path)} (${q.baseLabel} ↔ ${q.headLabel})`;
    const at = new vscode.Position(Math.max(0, line || 0), 0);
    await vscode.commands.executeCommand('vscode.diff', left, right, title,
      { preview: true, selection: new vscode.Range(at, at) });
  }

  async openAll() {
    if (!this.on || this.on.request.places || !this.on.files.length) return;     // a highlight has no diff to open
    const q = this.on.request;
    const list = this.on.files.filter((f) => !f.binary).map((f) => {
      const [left, right] = this.sides(f);
      return [vscode.Uri.file(path.join(q.repo, f.path)), left, right];
    });
    try {
      await vscode.commands.executeCommand('vscode.changes', `${q.baseLabel} ↔ ${q.headLabel}`, list);
    } catch (e) {
      vscode.window.showWarningMessage(`Twin Review: this editor cannot open all changes at once (${e.message}).`);
    }
  }
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

// What the window says of itself at the door: its folders, and how the `code` command finds it.
function windowInfo(startedAt, focusedAt) {
  const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => real(f.uri.fsPath));
  const file = vscode.workspace.workspaceFile;
  const bin = path.join(vscode.env.appRoot || '', 'bin');
  const cli = ['code', 'code-insiders', 'codium', 'cursor'].map((n) => path.join(bin, n)).find((c) => fs.existsSync(c));
  return {
    startedAt, focusedAt, folders, cli: cli || null, app: vscode.env.appName || null,
    // The path that brings this window to the front when given to `code`: its workspace file, or its one folder.
    target: file ? (file.scheme === 'file' ? file.fsPath : null) : folders.length === 1 ? folders[0] : null,
  };
}

async function activate(context) {
  const panel = new Panel(context);
  module.exports._panel = panel;          // for the tests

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
        return { badge: Number(count) > 99 ? '●' : count, tooltip: `${count} file(s) ${colour === 'A' ? 'added' : colour === 'D' ? 'removed' : colour === 'H' ? 'highlighted' : 'changed'} in here`,
                 color: new vscode.ThemeColor(TAG_COLOR[colour]) };
      }
      // A highlight is no state of git's: a dot where a diff has a letter.
      return { badge: c === 'H' ? '●' : c, tooltip: FILTER_WORD[c], color: new vscode.ThemeColor(TAG_COLOR[c]) };
    },
  }));

  // The door the CLI knocks on: this window's own folder (lib/door.js). The CLI drops a request
  // there for a review of any repository; no link, no prompt, no other window.
  const startedAt = Date.now();
  let focusedAt = vscode.window.state.focused ? startedAt : 0;
  let dir = null;
  try { dir = door.enter(windowInfo(startedAt, focusedAt)); } catch { /* no door on this file system: the Compare command still works */ }
  const say = () => dir && door.update(dir, windowInfo(startedAt, focusedAt));
  const hear = () => {
    for (const request of dir ? door.take(dir) : []) {
      request.stateFile = door.stateFile(dir, request.id);
      try { door.writeJson(request.stateFile, { id: request.id, loading: true }); } catch { /* it loads all the same */ }
      panel.load(request).catch((e) => vscode.window.showErrorMessage(`Twin Review: ${e.message}`));
    }
  };
  if (dir) {
    let timer = null;
    const watcher = fs.watch(dir, () => { clearTimeout(timer); timer = setTimeout(hear, 60); });
    context.subscriptions.push(
      { dispose: () => { clearTimeout(timer); watcher.close(); door.leave(dir); } },
      vscode.window.onDidChangeWindowState((state) => { if (state.focused) { focusedAt = Date.now(); say(); } }),
      vscode.workspace.onDidChangeWorkspaceFolders(say));
  }

  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('twinReview.openDiff', (f, line) => panel.openDiff(f, line));
  reg('twinReview.openPlace', (f, row) => panel.openPlace(f, row));
  reg('twinReview.openAll', () => panel.openAll());
  reg('twinReview.openUnchanged', (f) => panel.openUnchanged(f));
  reg('twinReview.filter', () => panel.pickFilter());
  for (const n of [1, 2, 3, 4, 5]) reg(`twinReview.level${n}`, () => panel.setLevel(n));
  reg('twinReview.levelAll', () => panel.setLevel(99));
  reg('twinReview.levelUp', () => panel.setLevel(Math.min(panel.level, 20) + 1));
  reg('twinReview.levelDown', () => panel.setLevel(Math.min(panel.level, 20) - 1));
  reg('twinReview.hideUnchanged', () => panel.setFilter(panel.filter.filter((c) => c !== 'U')));
  reg('twinReview.showUnchanged', () => panel.setFilter([...panel.filter, 'U']));
  reg('twinReview.onlyAdded', () => panel.setFilter(['A']));
  reg('twinReview.showEverything', () => panel.setFilter(tr.ALL));
  reg('twinReview.show', (r) => r && panel.show(r));
  reg('twinReview.close', (r) => panel.close(r || panel.on));       // a row's button, or the one on show
  reg('twinReview.closeAll', () => panel.closeAll());
  reg('twinReview.refresh', () => panel.on && panel.load(panel.on.request, { focus: false }));
  reg('twinReview.openFile', (node) => node && node.file && panel.on &&
    vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(panel.on.request.repo, node.file.path))));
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
    await panel.load({ id: `manual-${Date.now()}`, repo, base, head,
      baseLabel: base.length === 40 ? base.slice(0, 8) : base, headLabel: head === g.WORKING ? 'your files' : head });
  });
}

function deactivate() {}

module.exports = { activate, deactivate };
