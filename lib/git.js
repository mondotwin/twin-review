'use strict';
// Everything the extension and the CLI ask of git. No VS Code import here: the tests run it.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

function git(repo, args, { allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err && !allowFail) return reject(new Error((stderr || err.message).trim()));
        resolve(err ? null : stdout);
      });
  });
}

// A review compares `base` with `head`. `head` is a commit, or one of two live sides:
// WORKING (the files on disk, untracked ones included) and INDEX (what is staged).
const WORKING = 'WORKING';
const INDEX = 'INDEX';

function diffArgs(base, head) {
  if (head === WORKING) return [base];
  if (head === INDEX) return ['--cached', base];
  return [base, head];
}

function parseNameStatus(out) {
  const t = out.split('\0');
  const files = [];
  for (let i = 0; i < t.length - 1;) {
    const code = t[i++];
    if (!code) continue;
    const status = code[0];
    if (status === 'R' || status === 'C') {
      const oldPath = t[i++], newPath = t[i++];
      files.push({ status, path: newPath, oldPath });
    } else {
      files.push({ status, path: t[i++] });
    }
  }
  return files;
}

function parseNumstat(out) {
  const t = out.split('\0');
  const counts = new Map();
  for (let i = 0; i < t.length - 1;) {
    const head = t[i++];
    if (!head) continue;
    const [adds, dels, name] = head.split('\t');
    let file = name;
    if (name === '') { i++; file = t[i++]; }           // a rename: "\0old\0new\0"
    counts.set(file, { adds: adds === '-' ? null : Number(adds), dels: dels === '-' ? null : Number(dels) });
  }
  return counts;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
function parseHunks(patch) {
  const hunks = [];
  for (const line of patch.split('\n')) {
    const m = HUNK.exec(line);
    if (m) hunks.push({ oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2],
                        newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4] });
  }
  return hunks;
}

async function listChanges(repo, base, head) {
  const args = diffArgs(base, head);
  const [names, nums] = await Promise.all([
    git(repo, ['diff', '--name-status', '-M', '-z', ...args]),
    git(repo, ['diff', '--numstat', '-M', '-z', ...args]),
  ]);
  const counts = parseNumstat(nums);
  const files = parseNameStatus(names).map((f) => {
    const c = counts.get(f.path) || { adds: 0, dels: 0 };
    return { ...f, adds: c.adds, dels: c.dels, binary: c.adds === null };
  });
  if (head === WORKING) {
    const others = (await git(repo, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    for (const p of others) {
      let adds = 0, binary = false;
      try {
        const buf = fs.readFileSync(path.join(repo, p));
        binary = buf.subarray(0, 8000).includes(0);
        if (!binary) { const s = buf.toString('utf8'); adds = s.length ? s.split('\n').length - (s.endsWith('\n') ? 1 : 0) : 0; }
      } catch { continue; }
      files.push({ status: 'A', path: p, adds: binary ? null : adds, dels: binary ? null : 0, binary, untracked: true });
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

// Every file of the side under review (what `head` holds), for the whole tree.
async function listFiles(repo, head) {
  const out = head === WORKING || head === INDEX
    ? await git(repo, ['ls-files', '-z'])
    : await git(repo, ['ls-tree', '-r', '-z', '--name-only', head]);
  return out.split('\0').filter(Boolean);
}

async function fileHunks(repo, base, head, file) {
  if (file.binary) return [];
  if (file.untracked) return file.adds ? [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: file.adds }] : [];
  const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
  const patch = await git(repo, ['diff', '-U0', '-M', ...diffArgs(base, head), '--', ...paths]);
  return parseHunks(patch);
}

// The text of one side of a file. `ref` is a commit, WORKING or INDEX. '' when it is not there.
async function readSide(repo, ref, file) {
  if (ref === WORKING) {
    try { return fs.readFileSync(path.join(repo, file), 'utf8'); } catch { return ''; }
  }
  const spec = ref === INDEX ? `:${file}` : `${ref}:${file}`;
  return (await git(repo, ['show', spec], { allowFail: true })) || '';
}

// True when the file on disk holds exactly what `ref` holds: then its symbols can be asked of
// the language server on the real file, which is where language servers answer best.
async function sameAsDisk(repo, ref, file) {
  if (ref === WORKING) return true;
  const spec = ref === INDEX ? `:${file}` : `${ref}:${file}`;
  const [want, have] = await Promise.all([
    git(repo, ['rev-parse', '--verify', '-q', spec], { allowFail: true }),
    git(repo, ['hash-object', '--', file], { allowFail: true }),
  ]);
  return !!want && !!have && want.trim() === have.trim();
}

async function gitDir(dir) {
  const out = await git(dir, ['rev-parse', '--absolute-git-dir'], { allowFail: true });
  return out ? out.trim() : null;
}

async function topLevel(dir) {
  const out = await git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
  return out ? out.trim() : null;
}

module.exports = { git, WORKING, INDEX, diffArgs, parseNameStatus, parseNumstat, parseHunks,
                   listChanges, listFiles, fileHunks, readSide, sameAsDisk, gitDir, topLevel };
