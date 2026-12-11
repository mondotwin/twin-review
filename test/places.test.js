'use strict';
const test = require('node:test');
const assert = require('node:assert');
const pl = require('../lib/places');
const { outline } = require('../lib/symbols');

test('a place is read as it is typed: a file, one line of it or a run of lines, then a note', () => {
  const cases = [
    ['lib/door.js:107-112  picks the window', { path: 'lib/door.js', start: 107, end: 112, note: 'picks the window' }],
    ['a.py:12', { path: 'a.py', start: 12, end: 12 }],
    ['a.py', { path: 'a.py' }],
    ['a.py   the whole file matters', { path: 'a.py', note: 'the whole file matters' }],
    ['a.py#L10-L20 as a link writes it', { path: 'a.py', start: 10, end: 20, note: 'as a link writes it' }],
    ['a.py:12:    return rows', { path: 'a.py', start: 12, end: 12, note: 'return rows' }],      // a line of `grep -n`
    ['my docs/a b.md:3-4 two words', { path: 'my docs/a b.md', start: 3, end: 4, note: 'two words' }],
    ['a.py:20-10', { path: 'a.py', start: 10, end: 20 }],                                        // the wrong way round
    ['  a.py:7\t spaces  and\ttabs ', { path: 'a.py', start: 7, end: 7, note: 'spaces and tabs' }],
  ];
  for (const [typed, want] of cases) assert.deepStrictEqual(pl.parse(typed), want, typed);

  // A whole file whose name has spaces is one name when the caller knows the file.
  const known = (name) => name === 'my docs/a b.md';
  assert.deepStrictEqual(pl.parse('my docs/a b.md', known), { path: 'my docs/a b.md' });
  assert.deepStrictEqual(pl.parse('my docs/a b.md'), { path: 'my', note: 'docs/a b.md' });
});

test('what is no place is refused, with the words that were typed', () => {
  assert.throws(() => pl.parse('a.py:0'), /"a\.py:0".*counted from 1/);
  assert.throws(() => pl.parse(':12 no file'), /":12 no file"/);
  assert.throws(() => pl.parse('   '), /no place/);
});

test('a note is one line, cut at a word when it runs long', () => {
  const { note } = pl.parse('a.py:1 ' + 'these words go on '.repeat(30));
  assert.ok(note.length <= pl.NOTE && note.length > pl.NOTE - 20, String(note.length));
  assert.match(note, /^these words go on these words [^\n]*\S…$/);
});

test('the places of a request become the files to show, each with its places in file order', () => {
  const files = pl.files([
    { path: 'b.py', start: 5, end: 9, note: 'second' },
    { path: 'a.py', note: 'all of it' },
    { path: 'b.py', start: 1, end: 2 },
    { path: 'b.py', start: 5, end: 9, note: 'said twice' },        // the same lines again: once is enough
    { path: 'c.py', start: 4 },                                    // one line, written without its end
    { path: 'c.py', start: 2, end: 3, note: '  two\n lines ' },
    { start: 3 }, null, { path: 7 }, { path: 'd.py', start: 'x' },  // not places
  ]);
  assert.deepStrictEqual(files, [
    { path: 'a.py', status: 'H', whole: true, note: 'all of it', places: [] },
    { path: 'b.py', status: 'H', places: [{ start: 1, end: 2 }, { start: 5, end: 9, note: 'second' }] },
    { path: 'c.py', status: 'H', places: [{ start: 2, end: 3, note: 'two lines' }, { start: 4, end: 4 }] },
  ]);
  assert.strictEqual(pl.count(files), 5);
  assert.deepStrictEqual(pl.files('nothing'), []);
});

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
const row = (places, text = PY, file = 'a.py') => pl.rows(places, outline(text, file), text)
  .map((r) => `${r.kind} ${r.name} @${r.start + 1}-${r.end + 1}${r.note ? ` "${r.note}"` : ''}`);

test('a place is named by the smallest symbol that holds all of it', () => {
  assert.deepStrictEqual(row([{ start: 10, end: 13, note: 'a row joins the others' }]), ['method Store.add @10-13 "a row joins the others"']);
  assert.deepStrictEqual(row([{ start: 12, end: 12 }]), ['method Store.add @12-12']);          // one line of the method
  assert.deepStrictEqual(row([{ start: 6, end: 16 }]), ['class Store @6-16']);
  assert.deepStrictEqual(row([{ start: 7, end: 13 }]), ['class Store @7-13']);                 // two methods: their class
  assert.deepStrictEqual(row([{ start: 3, end: 3 }]), ['constant LIMIT @3-3']);
  // A blank line taken in at either end does not change whose lines they are; the place keeps its lines.
  assert.deepStrictEqual(row([{ start: 9, end: 14 }]), ['method Store.add @9-14']);
  assert.deepStrictEqual(row([{ start: 17, end: 20 }]), ['function helper @17-20']);
});

test('a place that no symbol holds is named by its first line of code', () => {
  assert.deepStrictEqual(row([{ start: 16, end: 20 }]), ['lines return [] @16-20']);           // the end of a class and a function
  assert.deepStrictEqual(row([{ start: 1, end: 3 }]), ['lines imports @1-3']);
  assert.deepStrictEqual(row([{ start: 4, end: 5 }]), ['lines lines 4-5 @4-5']);               // blank lines: their numbers
  assert.deepStrictEqual(row([{ start: 2, end: 2 }]), ['lines line 2 @2-2']);
  assert.deepStrictEqual(row([{ start: 2, end: 3 }], 'name,price\nbread,3\nmilk,2\n', 'prices.csv'), ['lines bread,3 @2-3']);   // a file with no outline
  // A long first line is cut at a word: the note beside it is what the row is for.
  const wide = 'domain_doors = build_domain_doors()  # by host; empty unless MCP_DOMAIN_DOORS declares one\nstaff_app = 1\n';
  assert.deepStrictEqual(row([{ start: 1, end: 2 }], wide, 'server.py'), ['lines domain_doors = build_domain_doors() # by host… @1-2']);
  // Only a comment: its first words, since a comment is what the person is pointed at.
  assert.deepStrictEqual(row([{ start: 1, end: 2 }], '# how it works\n# in two lines\nx = 1\n'), ['lines # how it works @1-2']);
});

test('the rows of a file come in file order, and stay inside the file', () => {
  const got = row([{ start: 19, end: 20, note: 'last' }, { start: 3, end: 3 }, { start: 10, end: 13 }, { start: 15, end: 99 }, { start: 50, end: 60 }]);
  // The file has 20 lines: a place that runs past its end stops there, one that starts past it is no row.
  assert.deepStrictEqual(got, ['constant LIMIT @3-3', 'method Store.add @10-13', 'lines def read(self): @15-20', 'function helper @19-20 "last"']);
  assert.deepStrictEqual(row([]), []);
});

test('a row is tagged as a highlight and opens at its first line, as an editor counts lines', () => {
  const [r] = pl.rows([{ start: 10, end: 13 }], outline(PY, 'a.py'), PY);
  assert.deepStrictEqual([r.status, r.line], ['H', 9]);
});
