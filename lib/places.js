'use strict';
// Places a person is pointed at: a file, one line of it, or a run of lines, each with a few
// words on why. An agent names them when it answers a question about the code, and the panel
// shows them on the tree as it shows what changed. Pure: no VS Code, no git.
//
// A place as it travels in a request is { path, start, end, note }: lines 1-based and
// inclusive, as a person counts them. Without lines it is the whole file.
const { words } = require('./door');
const sym = require('./symbols');

const NOTE = 140;          // a note is one line beside a row
const LABEL = 48;          // a row named by a line of code leaves the note room beside it
const LINES = '(?::|#L)(\\d+)(?:-L?(\\d+))?(?=[:\\s]|$)';
const FIRST = new RegExp(`^(\\S+?)${LINES}`);        // the lines on the first word: `path:12-40`
const LATER = new RegExp(LINES);                      // or after a name that has spaces in it

/**
 * One place as it is typed: `path`, `path:12` or `path:12-40` (`path#L12-L40` too), then the
 * note. A line of `grep -n` reads the same way. `known(name)` says whether a file of that name
 * exists: it settles a name with spaces in it.
 */
function parse(typed, known = () => false) {
  const text = String(typed).trim();
  if (!text) throw new Error('no place given: a place is a file, `file:12` or `file:12-40`, then a few words on it');
  const refuse = (why) => { throw new Error(`"${text}": ${why}`); };
  const word = /^\S+/.exec(text)[0];
  let file = word, rest = text.slice(word.length), lines = null;
  const first = FIRST.exec(text);
  if (first) {
    file = first[1]; lines = [first[2], first[3]]; rest = text.slice(first[0].length);
  } else if (known(text)) {
    file = text; rest = '';
  } else if (!known(word)) {
    const later = LATER.exec(text);
    if (later) { file = text.slice(0, later.index).trim(); lines = [later[1], later[2]]; rest = text.slice(later.index + later[0].length); }
  }
  if (!file) refuse('no file is named');
  const place = { path: file };
  if (lines) {
    const a = Number(lines[0]), b = lines[1] === undefined ? a : Number(lines[1]);
    if (a < 1 || b < 1) refuse('lines are counted from 1');
    place.start = Math.min(a, b);
    place.end = Math.max(a, b);
  }
  const note = words(rest.replace(/^[:\s]+/, ''), NOTE);
  if (note) place.note = note;
  return place;
}

/**
 * The files a request's places are in, as the tree takes them: each { path, status: 'H',
 * places: [{ start, end, note }] } in file order, with `whole` (and the note given for it) when
 * the file itself was named. Whoever wrote the request, what is no place is left out.
 */
function files(list) {
  const by = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p.path !== 'string' || !p.path) continue;
    const lined = p.start !== undefined && p.start !== null;
    if (lined && !(Number.isInteger(p.start) && p.start >= 1)) continue;
    if (!by.has(p.path)) by.set(p.path, { path: p.path, status: 'H', places: [] });
    const f = by.get(p.path);
    const note = words(p.note, NOTE);
    if (!lined) {
      f.whole = true;
      if (note && !f.note) f.note = note;
      continue;
    }
    const end = Number.isInteger(p.end) && p.end >= p.start ? p.end : p.start;
    if (f.places.some((x) => x.start === p.start && x.end === end)) continue;
    f.places.push({ start: p.start, end, ...(note && { note }) });
  }
  const out = [...by.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const f of out) f.places.sort((a, b) => a.start - b.start || a.end - b.end);
  return out;
}

/** How many places a list of files holds: a file named whole is one. */
const count = (list) => list.reduce((n, f) => n + f.places.length + (f.whole ? 1 : 0), 0);

/**
 * The rows under a file: one per place, in file order, as [{ name, kind, status: 'H', line,
 * start, end, note }] with 0-based lines. A place is named by the smallest symbol that holds
 * all of it; one that no symbol holds, by its first line of code, cut short.
 */
function rows(places, symbols, text) {
  const lines = typeof text === 'string' ? text.split('\n') : [];
  const last = Math.max(0, lines.length - (lines[lines.length - 1] === '' ? 2 : 1));
  const roots = sym.eligibleTree(symbols || []);
  const out = [];
  for (const p of places || []) {
    const s = p.start - 1, e = Math.min(p.end - 1, last);
    if (s > last) continue;
    // Blank lines taken in at either end do not change whose lines these are.
    let a = s, b = e;
    while (a < b && !(lines[a] || '').trim()) a++;
    while (b > a && !(lines[b] || '').trim()) b--;
    let hit = null;
    for (let nodes = roots; ;) {
      const inside = nodes.find((n) => n.start <= a && n.end >= b);
      if (!inside) break;
      hit = inside;
      nodes = inside.children;
    }
    let name = hit && hit.name;
    if (!hit) {
      const mine = lines.slice(s, e + 1);
      const said = (mine.find(sym.isCode) || mine.find((l) => l.trim()) || '').trim();
      name = !said ? (s === e ? `line ${s + 1}` : `lines ${s + 1}-${e + 1}`) : sym.IMPORT.test(said) ? 'imports' : words(said, LABEL);
    }
    out.push({ name, kind: hit ? hit.kind : 'lines', status: 'H', line: s, start: s, end: e, ...(p.note && { note: p.note }) });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

module.exports = { NOTE, parse, files, count, rows };
