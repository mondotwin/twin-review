#!/usr/bin/env node
'use strict';
// twin-review: show a set of changes, or places in the code, in VS Code's Twin Review panel.
// It resolves the two sides with git (or checks the places against their one side), asks a VS
// Code window that is already open to show them (lib/door.js), and waits for the window to say
// what it showed.
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const g = require('../lib/git');
const door = require('../lib/door');
const pl = require('../lib/places');

const USAGE = `usage: twin-review [what] [options]

  twin-review                 uncommitted changes (HEAD against your files, new files included)
  twin-review <ref>           <ref> against your files
  twin-review A..B            A against B
  twin-review A...B           where B left A (their merge base) against B
  twin-review -c <commit>     one commit: its parent against it
  twin-review --staged        HEAD against what is staged
  twin-review mark            remember this moment (run at the start of a piece of work)
  twin-review --since-mark    the mark against your files
  twin-review highlight <place>...
                              places in the code as it is: nothing is compared

highlight points at code for a question about it ("where do we do X", "how does Y work").
A place is a file, a line of it or a run of lines, then a few words on it:
    path    path:12    path:12-40    "path:12-40 why this place matters"
One place per argument, or one per line on standard input:
    twin-review highlight -n "how login works" -a "..." <<'EOF'
    routes/login.js:12-40     the request arrives here
    auth/session.js:50-72     the session is created
    EOF
A place that is not in the code is refused: no such file, or a line past the file's end.

options:
  -n, --name <words>   the review's name in the panel's list: a few words that say what it is
  -a, --about <text>   one or two sentences shown above the tree: what these changes are and
                       why the person is shown them
  -C <dir>             the repository (default: the current directory)
  --at <ref>           with highlight: the places are in that commit or branch, not in your files
  --json               print what the panel shows as JSON
  --no-wait            do not wait for the symbols to be read
  --no-open            never start or focus VS Code

The review is added to the list of a window that is already open: the one that has the
repository if there is one, otherwise the one last used. The same name in the same repository
replaces the review of that name, its description too. VS Code is started only when no window
is open.
`;

const NO_ANSWER = 'VS Code did not answer. Three things to check: the Twin Review extension is installed, ' +
  `in this command's version (${require('../package.json').version}; running the installer again updates both); ` +
  'a window opened before it was installed or updated has been reloaded ("Developer: Reload Window"); ' +
  'and VS Code trusts the folder it has open (the panel does not run in Restricted Mode: answer yes to the trust question, ' +
  'or "Workspaces: Manage Workspace Trust").';

function fail(message, code = 1) { process.stderr.write(`twin-review: ${message}\n`); process.exit(code); }
function note(message) { process.stderr.write(`twin-review: ${message}\n`); }

function sh(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function resolve(repo, ref) {
  try { return sh(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); }
  catch { fail(`"${ref}" is not a commit in this repository`, 2); }
}
const short = (repo, sha) => sh(repo, ['rev-parse', '--short', sha]);
// How a side is called in the panel: as it was typed, a full commit id cut to git's short form.
const label = (repo, ref) => (/^[0-9a-f]{40}$/.test(ref) ? short(repo, ref) : ref);
const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

// The places of a highlight, typed or piped, checked against the side they are in. A place
// that is not there is refused here, so the panel never points at nothing.
function readPlaces(repo, dir, head, headLabel, typed) {
  let lines = typed;
  if (!lines.length && !process.stdin.isTTY) lines = fs.readFileSync(0, 'utf8').split('\n');
  lines = lines.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) fail('no place given: `twin-review highlight path:12-40 ...`, or one place per line on standard input', 2);

  // A file's text on that side, or null when the side holds no such file.
  const texts = new Map();
  const text = (rel) => {
    if (!texts.has(rel)) {
      let t = null;
      try {
        const file = path.join(repo, rel);
        if (head !== g.WORKING) t = execFileSync('git', ['-C', repo, 'cat-file', 'blob', `${head}:${rel}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
        else if (fs.statSync(file).isFile()) t = fs.readFileSync(file, 'utf8');
      } catch { /* not there */ }
      texts.set(rel, t);
    }
    return texts.get(rel);
  };
  // A name as typed is read from the folder the command was given, then from the repository's root.
  const from = real(dir);
  const within = (abs) => {
    const rel = path.relative(repo, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
  };
  const locate = (name) => {
    const rels = (path.isAbsolute(name) ? [real(name)] : [path.resolve(from, name), path.resolve(repo, name)]).map(within).filter(Boolean);
    return { inside: rels.length > 0, typed: rels[0], rel: rels.find((r) => text(r) !== null) || null };
  };

  return lines.map((line) => {
    let p;
    try { p = pl.parse(line, (name) => !!locate(name).rel); } catch (e) { fail(e.message, 2); }
    const at = locate(p.path);
    if (!at.inside) fail(`${p.path} is outside the repository ${repo}`, 2);
    if (!at.rel) fail(`${at.typed}: no such file in ${headLabel}`, 2);
    const place = { path: at.rel };
    if (p.start) {
      const t = text(at.rel);
      const n = t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0;
      if (p.start > n) fail(`${at.rel}:${p.start} is past its end: the file has ${some(n, 'line')} in ${headLabel}`, 2);
      place.start = p.start;
      place.end = Math.min(p.end, n);
    }
    if (p.note) place.note = p.note;
    return place;
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = { dir: process.cwd(), json: false, wait: true, open: true };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { process.stdout.write(USAGE); return; }
    else if (a === '-C') opt.dir = argv[++i];
    else if (a === '-n' || a === '--name') opt.name = argv[++i];
    else if (a === '-a' || a === '--about') opt.about = argv[++i];
    else if (a === '-c' || a === '--commit') opt.commit = argv[++i];
    else if (a === '--json') opt.json = true;
    else if (a === '--no-wait') opt.wait = false;
    else if (a === '--no-open') opt.open = false;
    else if (a === '--staged') opt.staged = true;
    else if (a === '--since-mark') opt.sinceMark = true;
    else if (a === '--at') opt.at = argv[++i];
    else if (a.startsWith('-')) fail(`unknown option ${a}\n\n${USAGE}`, 2);
    else words.push(a);
  }
  const repo = await g.topLevel(opt.dir);
  if (!repo) fail(`${opt.dir} is not inside a git repository`, 2);
  const dir = path.join(await g.gitDir(repo), 'twin-review');
  fs.mkdirSync(dir, { recursive: true });
  const markFile = path.join(dir, 'mark');

  if (words[0] === 'mark') {
    // A snapshot of the tracked files as they are now, without touching the stash, the index
    // or the files: `git stash create` only writes a commit object.
    const snap = sh(repo, ['stash', 'create']) || sh(repo, ['rev-parse', 'HEAD']);
    fs.writeFileSync(markFile, snap + '\n');
    process.stdout.write(`marked ${short(repo, snap)}; later: twin-review --since-mark\n`);
    return;
  }

  let base, head = g.WORKING, baseLabel, headLabel = 'your files', places = null;
  if (opt.at && words[0] !== 'highlight') fail('--at goes with highlight: `twin-review highlight --at <ref> path:12-40`', 2);
  if (words[0] === 'highlight') {
    if (opt.at) { head = resolve(repo, opt.at); headLabel = label(repo, opt.at); }
    places = readPlaces(repo, opt.dir, head, headLabel, words.slice(1));
  } else if (opt.commit) {
    head = resolve(repo, opt.commit); base = resolve(repo, `${head}^`);
    baseLabel = `${short(repo, head)}^`; headLabel = short(repo, head);
  } else if (opt.staged) {
    base = resolve(repo, 'HEAD'); head = g.INDEX; baseLabel = 'HEAD'; headLabel = 'staged';
  } else if (opt.sinceMark) {
    if (!fs.existsSync(markFile)) fail('no mark in this repository; run `twin-review mark` first', 2);
    base = resolve(repo, fs.readFileSync(markFile, 'utf8').trim()); baseLabel = 'mark';
  } else if (words[0] && words[0].includes('..')) {
    const three = words[0].includes('...');
    const [a, b] = words[0].split(three ? '...' : '..');
    base = resolve(repo, a || 'HEAD');
    baseLabel = label(repo, a || 'HEAD');
    if (b) { head = resolve(repo, b); headLabel = label(repo, b); }
    if (three && b) { base = sh(repo, ['merge-base', base, head]); baseLabel = `${baseLabel} (where ${headLabel} left it)`; }
  } else if (words[0]) {
    base = resolve(repo, words[0]); baseLabel = label(repo, words[0]);
  } else {
    base = resolve(repo, 'HEAD'); baseLabel = 'HEAD';
  }

  const id = `${Date.now()}-${process.pid}`;
  // What the review is of, in words: its two sides, or the places and the one side they are in.
  const sides = places ? `${some(places.length, 'place')} in ${headLabel}` : `${baseLabel} → ${headLabel}`;
  const name = (opt.name || '').replace(/\s+/g, ' ').trim().slice(0, 60) || sides;
  // The description travels only when there is one: a request without it is the request of 0.4.
  const about = door.about(opt.about);
  if (about.length < (opt.about || '').replace(/\s+/g, ' ').trim().length) {
    note(`the description was cut to ${door.ABOUT} characters: one or two sentences are enough`);
  }
  // A highlight travels as its places and the side they are in; it has no first side.
  const request = places ? { id, name, repo, head, headLabel, ...(about && { about }), places }
    : { id, name, repo, base, head, baseLabel, headLabel, ...(about && { about }) };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const run = (command, args) => {
    try { spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* not on this machine */ }
  };
  const pick = () => door.choose(door.windows(), repo);

  // VS Code is started only when no window is open, and once. The repository's window is waited
  // for; another window that came up with it is taken if the repository's own does not follow.
  let started = false;
  const start = async () => {
    if (started || !opt.open) return null;
    started = true;
    run('code', [repo]);
    let win = null, seen = 0;
    for (const until = Date.now() + 45000; Date.now() < until; await sleep(200)) {
      win = pick();
      if (win && door.has(win, repo)) break;
      if (win && !seen) seen = Date.now();
      if (seen && Date.now() - seen > 6000) break;
    }
    return win;
  };
  const answered = async (win, ms, ready) => {
    for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) {
      const state = door.answer(win, id);
      if (state && ready(state)) return state;
    }
    return null;
  };

  // A window that does not take the request within a few seconds is not there any more (its
  // process id is another program's now): it is forgotten and the next one is asked.
  let win = pick() || await start();
  let state = null;
  while (win) {
    door.ask(win, request);
    state = await answered(win, 5000, () => true);
    if (state) break;
    door.forget(win, id);
    win = pick() || await start();
  }
  if (!state) fail(opt.open ? NO_ANSWER : 'no VS Code window with Twin Review is open, and --no-open was given', 3);

  // Bring that window to the front: `code` focuses the window that has the path open.
  if (opt.open && process.env.TERM_PROGRAM !== 'vscode') {
    if (win.target) run(win.cli || 'code', [win.target]);
    else if (process.platform === 'darwin' && win.app) run('open', ['-a', win.app]);
  }
  if (!opt.wait) { process.stdout.write(`requested: ${name} (${sides})\n`); return; }

  state = await answered(win, 180000, (s) => s.doneAt);
  if (!state) fail('VS Code shows the review but has not finished reading its symbols.', 3);
  door.done(win, id);
  // A window still on the code of 0.5 takes a highlight for a diff with no first side, and
  // answers with an error of its own that says nothing of why.
  if (places && state.places === undefined) {
    fail(`the window did not show the highlight: its Twin Review is ${state.extension}, from before highlights. ` +
      'Reload the window ("Developer: Reload Window") and ask again.', 3);
  }
  if (state.error) fail(state.error, 1);
  // A window still on the code of 0.4 shows the review and ignores the description.
  if (about && !state.about) {
    note(`the window shows this review without its description: its Twin Review is ${state.extension}, older than this command. ` +
      'Reload the window ("Developer: Reload Window") and ask again.');
  }
  if (opt.json) { process.stdout.write(JSON.stringify(state, null, 1) + '\n'); return; }

  if (places) {
    // Each place with the name the panel gave it: the function or class around its lines.
    const out = [`Shown in VS Code (Twin Review) as "${state.name}": ${some(state.places, 'place')} in ${some(state.files.length, 'file')} of ${state.head}`];
    for (const f of state.files) {
      out.push(`  ${f.path}${f.note ? `  ${f.note}` : ''}`);
      for (const s of f.symbols) {
        out.push(`      ${s.kind === 'lines' ? '' : s.kind + ' '}${s.name}  :${s.line}${s.end > s.line ? `-${s.end}` : ''}${s.note ? `  ${s.note}` : ''}`);
      }
    }
    process.stdout.write(out.join('\n') + '\n');
    return;
  }

  const WORD = { A: 'added', M: 'changed', D: 'removed', R: 'renamed', C: 'copied' };
  const out = [`Shown in VS Code (Twin Review) as "${state.name}": ${state.base} → ${state.head}, ${state.files.length} file(s)`];
  for (const f of state.files) {
    const counts = f.adds === null ? 'binary' : `+${f.adds} -${f.dels}`;
    out.push(`  ${f.path}  (${WORD[f.status] || f.status}, ${counts})`);
    for (const s of f.symbols.slice(0, 40)) out.push(`      ${WORD[s.status]} ${s.kind === 'lines' ? '' : s.kind + ' '}${s.name}  :${s.line}`);
    if (f.symbols.length > 40) out.push(`      ... ${f.symbols.length - 40} more`);
  }
  process.stdout.write(out.join('\n') + '\n');
}

main().catch((e) => fail(e.message));
