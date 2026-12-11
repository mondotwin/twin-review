'use strict';
// The door between the CLI and VS Code. No VS Code import here: the CLI and the tests use it.
//
// Every window that runs the extension keeps a folder of its own, <door>/<process id>:
//   window.json          the folders the window has open and when it last had the focus
//   request.<id>.json    a review the CLI asks this window to show: the two sides, its name and,
//                        when the CLI was given one, `about` (a sentence or two on what it is)
//   state.<id>.json      the window's answer: first that it has the request, then what it shows
// The CLI asks a window that is already open, whatever repository the review is of, so asking
// for a review never opens another window.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = () => process.env.TWIN_REVIEW_DOOR || path.join(os.homedir(), '.local', 'state', 'twin-review', 'windows');

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function writeJson(file, value) {        // whole or not at all: a reader never sees half a file
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// ---- what a request says of its review, besides the two sides

const ABOUT = 300;        // room for two sentences; the panel shows them above the tree

/** Words as they travel and as they are shown: one paragraph of plain text, cut at a word's end past `max`. */
function words(text, max) {
  const flat = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return (at > max / 2 ? cut.slice(0, at) : cut).replace(/[ ,;:.]+$/, '') + '…';
}

/**
 * A review's description, no longer than two sentences need. Both sides pass it through here,
 * so a window never shows more than this whoever wrote the request.
 */
const about = (text) => words(text, ABOUT);

// ---- the window's side

/** The window's own folder, made new, with what the window says of itself. */
function enter(info) {
  const dir = path.join(root(), String(process.pid));
  fs.rmSync(dir, { recursive: true, force: true });        // left by an earlier process with this id
  fs.mkdirSync(dir, { recursive: true });
  update(dir, info);
  return dir;
}

function update(dir, info) {
  try { fs.mkdirSync(dir, { recursive: true }); writeJson(path.join(dir, 'window.json'), { pid: process.pid, ...info }); }
  catch { /* no door on this file system: the Compare command still works */ }
}

function leave(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** The requests waiting in a window's folder, oldest first. Each is taken once. */
function take(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names.filter((n) => /^request\..+\.json$/.test(n)).sort()) {
    const file = path.join(dir, name);
    const request = readJson(file);
    fs.rmSync(file, { force: true });
    if (request && request.id) out.push(request);
  }
  return out;
}

const stateFile = (dir, id) => path.join(dir, `state.${id}.json`);

// ---- the CLI's side

/** The windows open now. A folder whose process is gone is removed on the way. */
function windows() {
  let names = [];
  try { names = fs.readdirSync(root()); } catch { return []; }
  const out = [];
  for (const name of names) {
    const dir = path.join(root(), name);
    if (!alive(Number(name))) { fs.rmSync(dir, { recursive: true, force: true }); continue; }
    const w = readJson(path.join(dir, 'window.json'));
    if (w) out.push({ ...w, dir });
  }
  return out;
}

const within = (a, b) => a === b || a.startsWith(b + path.sep);

/** True when the window has the repository open: as its folder, inside it, or around it. */
function has(win, repo) {
  return (win.folders || []).some((f) => within(repo, f) || within(f, repo));
}

/** The window to ask: one that has the repository open if there is one, then the one last looked at. */
function choose(list, repo) {
  const sorted = list.slice().sort((a, b) =>
    (has(b, repo) - has(a, repo)) || ((b.focusedAt || 0) - (a.focusedAt || 0)) || ((b.startedAt || 0) - (a.startedAt || 0)));
  return sorted[0] || null;
}

function ask(win, request) {
  writeJson(path.join(win.dir, `request.${request.id}.json`), request);
}

function answer(win, id) {
  return readJson(stateFile(win.dir, id));
}

/** The answer has been read: nothing of the request stays in the window's folder. */
function done(win, id) {
  fs.rmSync(stateFile(win.dir, id), { force: true });
}

/**
 * A window that did not take a request is not asked again. Its folder stays, so a window that
 * was only slow says it is there the next time it gets the focus, and still hears requests.
 */
function forget(win, id) {
  fs.rmSync(path.join(win.dir, `request.${id}.json`), { force: true });
  fs.rmSync(path.join(win.dir, 'window.json'), { force: true });
}

module.exports = { root, alive, writeJson, readJson, ABOUT, about, words, enter, update, leave, take, stateFile,
                   windows, has, choose, ask, answer, done, forget };
