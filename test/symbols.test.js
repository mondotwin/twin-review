'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { changedSymbols, removedSymbols, outline } = require('../lib/symbols');
const { parseNameStatus, parseNumstat, parseHunks } = require('../lib/git');

const PY = `import os

LIMIT = 10


class Store:
    def __init__(self, path):
        self.path = path

    def add(self, row):
        rows = self.read()
        rows.append(row)
        return rows

    def read(self):
        return []


def helper(x):
    return x + 1
`;
const names = (list) => list.map((s) => `${s.status} ${s.name}`);

test('the outline nests methods under their class', () => {
  const o = outline(PY, 'a.py');
  assert.deepStrictEqual(o.map((s) => [s.name, s.kind]), [['LIMIT', 'constant'], ['Store', 'class'], ['helper', 'function']]);
  assert.deepStrictEqual(o[1].children.map((s) => [s.name, s.kind, s.start, s.end]),
    [['__init__', 'method', 6, 7], ['add', 'method', 9, 12], ['read', 'method', 14, 15]]);
});

test('a changed line inside a method names the method, not the class', () => {
  const got = changedSymbols(outline(PY, 'a.py'), [{ oldStart: 12, oldCount: 1, newStart: 12, newCount: 1 }], PY);
  assert.deepStrictEqual(names(got), ['M Store.add']);
  assert.strictEqual(got[0].line, 11);
});

test('a function made only of added lines is added; the blank lines around it are not reported', () => {
  const got = changedSymbols(outline(PY, 'a.py'), [{ oldStart: 17, oldCount: 0, newStart: 17, newCount: 5 }], PY);
  assert.deepStrictEqual(names(got), ['A helper']);
});

test('a change outside every symbol is named by its text', () => {
  const got = changedSymbols(outline(PY, 'a.py'), [{ oldStart: 3, oldCount: 1, newStart: 3, newCount: 1 }], PY);
  assert.deepStrictEqual(names(got), ['M LIMIT']);
});

test('lines deleted inside a method mark that method; deleted between symbols mark none', () => {
  const o = outline(PY, 'a.py');
  assert.deepStrictEqual(names(changedSymbols(o, [{ oldStart: 12, oldCount: 2, newStart: 11, newCount: 0 }], PY)), ['M Store.add']);
  assert.deepStrictEqual(names(changedSymbols(o, [{ oldStart: 18, oldCount: 4, newStart: 17, newCount: 0 }], PY)), ['D lines removed']);
});

test('a whole new class is one row', () => {
  const lines = PY.split('\n').length - 1;
  const got = changedSymbols(outline(PY, 'a.py'), [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: lines }], PY);
  assert.deepStrictEqual(names(got), ['A imports', 'A LIMIT', 'A Store', 'A helper']);
  assert.deepStrictEqual(names(changedSymbols(outline(PY, 'a.py'), [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: lines }], PY, { newFile: true })), ['A LIMIT', 'A Store', 'A helper']);
});

test('a function gone from the new side is removed', () => {
  const without = PY.replace(/\n\ndef helper[\s\S]*$/, '\n');
  const got = removedSymbols(outline(PY, 'a.py'), outline(without, 'a.py'), [{ oldStart: 18, oldCount: 4, newStart: 17, newCount: 0 }]);
  assert.deepStrictEqual(names(got), ['D helper']);
});

test('javascript: functions, classes, methods, arrow constants', () => {
  const js = `const LIMIT = 3;\n\nfunction a(x) {\n  return x;\n}\n\nclass B {\n  run(y) {\n    if (y) {\n      return 1;\n    }\n  }\n}\n\nconst c = async (z) => {\n  return z;\n};\n`;
  const o = outline(js, 'x.js');
  assert.deepStrictEqual(o.map((s) => `${s.kind} ${s.name}`), ['variable LIMIT', 'function a', 'class B', 'function c']);
  assert.deepStrictEqual(o[2].children.map((s) => `${s.kind} ${s.name}`), ['method run']);
  assert.deepStrictEqual(names(changedSymbols(o, [{ oldStart: 10, oldCount: 1, newStart: 10, newCount: 1 }], js)), ['M B.run']);
});

test('markdown sections and yaml keys', () => {
  const md = outline('# A\ntext\n## B\nmore\n# C\n', 'r.md');
  assert.deepStrictEqual(md.map((s) => [s.name, s.start, s.end]), [['A', 0, 3], ['C', 4, 5]]);
  const y = outline('jira:\n  wake:\n    - schedule: x\n  poll: 3\nother: 1\n', 'c.yml');
  assert.deepStrictEqual(names(changedSymbols(y, [{ oldStart: 3, oldCount: 1, newStart: 3, newCount: 1 }])), ['M jira.wake']);
});

test('git output parsing', () => {
  assert.deepStrictEqual(parseNameStatus('M\0a.py\0R100\0old.py\0new.py\0A\0b c.txt\0'),
    [{ status: 'M', path: 'a.py' }, { status: 'R', path: 'new.py', oldPath: 'old.py' }, { status: 'A', path: 'b c.txt' }]);
  const n = parseNumstat('3\t1\ta.py\0' + '0\t0\t\0old.py\0new.py\0' + '-\t-\timg.png\0');
  assert.deepStrictEqual(n.get('a.py'), { adds: 3, dels: 1 });
  assert.deepStrictEqual(n.get('new.py'), { adds: 0, dels: 0 });
  assert.strictEqual(n.get('img.png').adds, null);
  assert.deepStrictEqual(parseHunks('@@ -5 +5,2 @@ def x\n+a\n@@ -9,2 +10,0 @@\n'),
    [{ oldStart: 5, oldCount: 1, newStart: 5, newCount: 2 }, { oldStart: 9, oldCount: 2, newStart: 10, newCount: 0 }]);
});

test('a new function whose lines git partly matched to old ones is still added', () => {
  const { simpleNames } = require('../lib/symbols');
  const o = outline(PY, 'a.py');
  const hunks = [{ oldStart: 17, oldCount: 0, newStart: 19, newCount: 1 }];        // only the def line is new
  assert.deepStrictEqual(names(changedSymbols(o, hunks, PY)), ['M helper']);
  assert.deepStrictEqual(names(changedSymbols(o, hunks, PY, { oldNames: simpleNames(o[1].children) })), ['A helper']);
});

test('comments alone are not a row, and a decorator belongs to its function', () => {
  const src = '# a note\n\n@cache\ndef f():\n    return 1\n';
  const o = outline(src, 'a.py');
  assert.deepStrictEqual([o[0].start, o[0].end], [2, 4]);
  assert.deepStrictEqual(names(changedSymbols(o, [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }], src)), []);
  assert.deepStrictEqual(names(changedSymbols(o, [{ oldStart: 0, oldCount: 0, newStart: 3, newCount: 3 }], src)), ['A f']);
});

test('the whole tree: counts per folder, filters, single-folder chains as one row', () => {
  const { buildTree, children, ALL } = require('../lib/tree');
  const { root } = buildTree(['a/b/c/x.py', 'a/b/c/y.py', 'a/z.py', 'top.md'],
    [{ path: 'a/b/c/x.py', status: 'M' }, { path: 'a/new.py', status: 'A' }, { path: 'gone/old.py', status: 'D' }]);
  const row = (n) => (n.type === 'dir' ? `${n.label}/` : `${n.name}:${n.cat}`);
  assert.deepStrictEqual(children(root, ALL).map(row), ['a/', 'gone/', 'top.md:U']);
  const a = root.dirs.get('a');
  assert.deepStrictEqual(a.n, { A: 1, M: 1, D: 0, H: 0, U: 2 });
  assert.deepStrictEqual(children(a, ALL).map(row), ['b/c/', 'new.py:A', 'z.py:U']);
  assert.deepStrictEqual(children(root, ['A']).map(row), ['a/']);
  assert.deepStrictEqual(children(a, ['A']).map(row), ['new.py:A']);
  assert.deepStrictEqual(children(root, ['M']).map(row), ['a/b/c/']);
  assert.deepStrictEqual(children(root, ['A', 'M', 'D']).map(row), ['a/', 'gone/']);
});

test('the whole tree: highlighted files are a category of their own, beside what did not change', () => {
  const { buildTree, children } = require('../lib/tree');
  const { root } = buildTree(['a/x.py', 'a/y.py', 'top.md'], [{ path: 'a/x.py', status: 'H' }, { path: 'notes/new.md', status: 'H' }]);
  const row = (n) => (n.type === 'dir' ? `${n.label}/` : `${n.name}:${n.cat}`);
  assert.deepStrictEqual(root.n, { A: 0, M: 0, D: 0, H: 2, U: 2 });
  assert.deepStrictEqual(children(root, ['H']).map(row), ['a/', 'notes/']);
  assert.deepStrictEqual(children(root.dirs.get('a'), ['H']).map(row), ['x.py:H']);
  assert.deepStrictEqual(children(root, ['H', 'U']).map(row), ['a/', 'notes/', 'top.md:U']);
  assert.deepStrictEqual(children(root, ['A', 'M', 'D', 'U']).map(row), ['a/', 'top.md:U']);      // a diff's filter names no highlight
});

test('a removed import is the imports row; removed comments are no row', () => {
  const oldText = 'import os\nfrom a import b\n# note\n\ndef f():\n    return 1\n';
  const text = 'import os\n\ndef f():\n    return 1\n';
  const got = changedSymbols(outline(text, 'a.py'), [{ oldStart: 2, oldCount: 2, newStart: 1, newCount: 0 }], text, { oldText });
  assert.deepStrictEqual(names(got), ['D imports']);
  const onlyNote = changedSymbols(outline(text, 'a.py'), [{ oldStart: 3, oldCount: 1, newStart: 1, newCount: 0 }], text, { oldText });
  assert.deepStrictEqual(names(onlyNote), []);
});
