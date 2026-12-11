'use strict';
// The whole file tree of the side under review, with what changed marked on it. Pure.
//
// A file's category: 'A' added, 'M' changed (renames and copies too), 'D' removed,
// 'U' unchanged. A filter is the set of categories on show.
// One more, never beside the first three in one tree: 'H' highlighted, a file that holds a
// place an agent points at (lib/places.js). It is no part of a diff's filter.

const ALL = ['A', 'M', 'D', 'U'];
const category = (status) => (['A', 'D', 'U', 'H'].includes(status) ? status : 'M');

function mkdir(name, dirPath) {
  return { type: 'dir', name, path: dirPath, label: name, dirs: new Map(), files: [], n: { A: 0, M: 0, D: 0, H: 0, U: 0 } };
}

/** `paths`: every file of the side under review. `changes`: [{ path, status, ... }]. */
function buildTree(paths, changes) {
  const root = mkdir('', '');
  const changed = new Map(changes.map((f) => [f.path, f]));
  const fileNodes = new Map();
  const add = (file) => {
    const parts = file.path.split('/');
    const cat = category(file.status);
    let at = root;
    at.n[cat]++;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!at.dirs.has(parts[i])) at.dirs.set(parts[i], mkdir(parts[i], parts.slice(0, i + 1).join('/')));
      at = at.dirs.get(parts[i]);
      at.n[cat]++;
    }
    const node = { type: 'file', file, cat, name: parts[parts.length - 1] };
    at.files.push(node);
    fileNodes.set(file, node);
  };
  for (const p of paths) if (!changed.has(p)) add({ path: p, status: 'U' });
  for (const f of changes) add(f);                 // removed files are not in `paths`
  return { root, fileNodes };
}

const shown = (dir, filter) => filter.reduce((sum, c) => sum + dir.n[c], 0);

/** What a folder shows under a filter: folders first, a chain of single folders as one row. */
function children(dir, filter) {
  const out = [];
  const names = [...dir.dirs.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    let d = dir.dirs.get(name);
    if (!shown(d, filter)) continue;
    let label = name;
    for (;;) {
      const subs = [...d.dirs.values()].filter((s) => shown(s, filter));
      if (subs.length !== 1 || d.files.some((f) => filter.includes(f.cat))) break;
      d = subs[0];
      label += '/' + d.name;
    }
    d.label = label;
    out.push(d);
  }
  const files = dir.files.filter((f) => filter.includes(f.cat)).sort((a, b) => a.name.localeCompare(b.name));
  return out.concat(files);
}

module.exports = { ALL, category, buildTree, children, shown };
