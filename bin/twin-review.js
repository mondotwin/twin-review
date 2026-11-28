#!/usr/bin/env node
'use strict';
// twin-review: show a set of changes in VS Code's Twin Review panel.
// It resolves the two sides with git, leaves a request in the repository's git directory,
// and waits for the extension to say what it showed.
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const g = require('../lib/git');

const USAGE = `usage: twin-review [what] [options]

  twin-review                 uncommitted changes (HEAD against your files, new files included)
  twin-review <ref>           <ref> against your files
  twin-review A..B            A against B
  twin-review A...B           where B left A (their merge base) against B
  twin-review -c <commit>     one commit: its parent against it
  twin-review --staged        HEAD against what is staged
  twin-review mark            remember this moment (run at the start of a piece of work)
  twin-review --since-mark    the mark against your files

options:
  -C <dir>        the repository (default: the current directory)
  --json          print what the panel shows as JSON
  --no-wait       do not wait for VS Code
  --no-open       never start or focus VS Code
`;

function fail(message, code = 1) { process.stderr.write(`twin-review: ${message}\n`); process.exit(code); }

function sh(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function resolve(repo, ref) {
  try { return sh(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); }
  catch { fail(`"${ref}" is not a commit in this repository`, 2); }
}
const short = (repo, sha) => sh(repo, ['rev-parse', '--short', sha]);

async function main() {
  const argv = process.argv.slice(2);
  const opt = { dir: process.cwd(), json: false, wait: true, open: true };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { process.stdout.write(USAGE); return; }
    else if (a === '-C') opt.dir = argv[++i];
    else if (a === '-c' || a === '--commit') opt.commit = argv[++i];
    else if (a === '--json') opt.json = true;
    else if (a === '--no-wait') opt.wait = false;
    else if (a === '--no-open') opt.open = false;
    else if (a === '--staged') opt.staged = true;
    else if (a === '--since-mark') opt.sinceMark = true;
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

  let base, head = g.WORKING, baseLabel, headLabel = 'your files';
  if (opt.commit) {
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
    baseLabel = a || 'HEAD';
    base = resolve(repo, baseLabel);
    if (b) { head = resolve(repo, b); headLabel = b; }
    if (three && b) { base = sh(repo, ['merge-base', base, head]); baseLabel = `${a || 'HEAD'} (where ${b} left it)`; }
  } else if (words[0]) {
    base = resolve(repo, words[0]); baseLabel = words[0];
  } else {
    base = resolve(repo, 'HEAD'); baseLabel = 'HEAD';
  }

  const id = `${Date.now()}-${process.pid}`;
  const request = { id, repo, base, head, baseLabel, headLabel };
  const tmp = path.join(dir, `request.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(request));
  fs.renameSync(tmp, path.join(dir, 'request.json'));

  if (!opt.wait) { process.stdout.write(`requested: ${baseLabel} → ${headLabel}\n`); return; }

  const stateFile = path.join(dir, 'state.json');
  const shown = async (ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      try { const s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (s.id === id) return s; } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  };
  const code = () => { try { spawn('code', [repo], { stdio: 'ignore', detached: true }).unref(); } catch { /* no `code` on PATH */ } };

  let state = await shown(4000);
  if (!state && opt.open) { code(); state = await shown(45000); }        // no window had the repository open
  else if (state && opt.open && process.env.TERM_PROGRAM !== 'vscode') code();     // bring it to the front
  if (!state) {
    fail('VS Code did not answer. Three things to check: the Twin Review extension is installed; ' +
         'a window opened before it was installed has been reloaded ("Developer: Reload Window"); ' +
         'and VS Code trusts this folder (the panel does not run in Restricted Mode: answer yes to the trust question, ' +
         'or "Workspaces: Manage Workspace Trust").', 3);
  }
  if (state.error) fail(state.error, 1);
  if (opt.json) { process.stdout.write(JSON.stringify(state, null, 1) + '\n'); return; }

  const WORD = { A: 'added', M: 'changed', D: 'removed', R: 'renamed', C: 'copied' };
  const out = [`Shown in VS Code (Twin Review): ${state.base} → ${state.head}, ${state.files.length} file(s)`];
  for (const f of state.files) {
    const counts = f.adds === null ? 'binary' : `+${f.adds} -${f.dels}`;
    out.push(`  ${f.path}  (${WORD[f.status] || f.status}, ${counts})`);
    for (const s of f.symbols.slice(0, 40)) out.push(`      ${WORD[s.status]} ${s.kind === 'lines' ? '' : s.kind + ' '}${s.name}  :${s.line}`);
    if (f.symbols.length > 40) out.push(`      ... ${f.symbols.length - 40} more`);
  }
  process.stdout.write(out.join('\n') + '\n');
}

main().catch((e) => fail(e.message));
