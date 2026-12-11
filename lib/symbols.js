'use strict';
// Which symbols a set of hunks touched. Pure: no VS Code, no git, so the tests run it as is.
//
// A symbol is { name, kind, start, end, children } with 0-based inclusive lines of the NEW
// side. Kinds are plain words (the extension maps VS Code's SymbolKind to them).
// A hunk is { oldStart, oldCount, newStart, newCount } as git prints it (1-based).

const CONTAINERS = new Set(['class', 'function', 'method', 'constructor', 'interface', 'enum',
  'struct', 'namespace', 'module', 'object', 'section']);
const LEAVES = new Set(['variable', 'constant', 'field', 'property', 'key', 'type']);
const CALLABLE = new Set(['function', 'method', 'constructor']);

// The symbols worth naming in a review: classes, functions and the like at any depth, and
// variables or keys unless they are locals of a function.
function eligibleTree(symbols) {
  const roots = [];
  (function walk(list, into, parentKind, qual) {
    for (const s of list || []) {
      const ok = CONTAINERS.has(s.kind) || (LEAVES.has(s.kind) && !CALLABLE.has(parentKind));
      if (ok) {
        const node = { name: qual ? `${qual}.${s.name}` : s.name, kind: s.kind,
                       start: s.start, end: s.end, children: [] };
        into.push(node);
        walk(s.children, node.children, s.kind, node.name);
      } else {
        walk(s.children, into, parentKind, qual);
      }
    }
  })(symbols, roots, null, '');
  return roots;
}

// Hunks as intervals on the new side. A pure deletion has no new line: it sits between the
// line before and the line after, and belongs to a symbol only when both are inside it.
function intervals(hunks) {
  return hunks.map((h) => h.newCount > 0
    ? { s: h.newStart - 1, e: h.newStart + h.newCount - 2, pureAdd: h.oldCount === 0, deletion: false }
    : { s: Math.max(0, h.newStart - 1), e: h.newStart, pureAdd: false, deletion: true, old: [h.oldStart - 1, h.oldStart + h.oldCount - 2] });
}

function touches(node, iv) {
  return iv.deletion ? (iv.s >= node.start && iv.e <= node.end) : (iv.s <= node.end && iv.e >= node.start);
}

function fullyAdded(node, ivs) {
  let cursor = node.start;
  for (const iv of ivs) {
    if (!iv.pureAdd || iv.e < cursor) continue;
    if (iv.s > cursor) return false;
    cursor = iv.e + 1;
    if (cursor > node.end) return true;
  }
  return false;
}

// [s, e] minus a list of ranges, as a list of ranges.
function subtract(s, e, holes) {
  let out = [[s, e]];
  for (const h of holes) {
    out = out.flatMap(([a, b]) => {
      if (h.end < a || h.start > b) return [[a, b]];
      const parts = [];
      if (h.start > a) parts.push([a, h.start - 1]);
      if (h.end < b) parts.push([h.end + 1, b]);
      return parts;
    });
  }
  return out;
}

const COMMENT = /^(#(?!include|define|if|pragma|!)|\/\/|\/\*|\*|--|<!--|"""|''')/;
const IMPORT = /^(import\b|from\s+\S+\s+import\b|(const|let|var)\s+.*=\s*require\(|use\s|#include\b|package\s)/;
const isCode = (line) => { const t = (line || '').trim(); return !!t && !COMMENT.test(t); };

// True for a range that holds at least one line of code: blank lines and comments alone are
// not worth a row (they are in the diff all the same).
function notBlank(lines) {
  return ([a, b]) => {
    if (!lines) return true;
    for (let i = a; i <= b && i < lines.length; i++) if (isCode(lines[i])) return true;
    return false;
  };
}

/**
 * The changed symbols of one file, in file order.
 * Returns [{ name, kind, status: 'A' | 'M', line, start, end }], where `line` is the first
 * changed line to reveal. Changes outside every symbol come back as kind 'lines', named by
 * their first line of code; import lines are one row, 'imports'.
 * `oldNames` (the simple names of the old side's symbols) lets a symbol count as added when
 * its declaration is new and no symbol of that name existed, even if git matched a few of its
 * lines to old ones. `newFile` drops the rows outside symbols: in a new file everything is new.
 */
function changedSymbols(symbols, hunks, text, { oldNames = null, newFile = false, oldText = null } = {}) {
  const oldLines = typeof oldText === 'string' ? oldText.split('\n') : null;
  const lines = typeof text === 'string' ? text.split('\n') : null;
  const ivs = intervals(hunks).sort((a, b) => a.s - b.s);
  const roots = eligibleTree(symbols);
  const out = [];
  const keep = notBlank(lines);

  (function visit(nodes) {
    for (const node of nodes) {
      const mine = ivs.filter((iv) => touches(node, iv));
      if (!mine.length) continue;
      const simple = node.name.slice(node.name.lastIndexOf('.') + 1);
      const declNew = oldNames && !oldNames.has(simple) &&
        ivs.some((iv) => !iv.deletion && iv.s <= node.start && iv.e >= node.start);
      if (fullyAdded(node, ivs) || declNew) {
        out.push({ name: node.name, kind: node.kind, status: 'A', line: node.start, start: node.start, end: node.end });
        continue;
      }
      const before = out.length;
      visit(node.children);
      const childHit = out.length > before;
      // What changed in this symbol outside its children: its own header or body.
      let own = null;
      for (const iv of mine) {
        if (iv.deletion) {
          if (!node.children.some((c) => touches(c, iv))) { own = own === null ? iv.s : Math.min(own, iv.s); }
          continue;
        }
        const rest = subtract(Math.max(iv.s, node.start), Math.min(iv.e, node.end), node.children).filter(keep);
        if (rest.length) own = own === null ? rest[0][0] : Math.min(own, rest[0][0]);
      }
      if (own !== null || !childHit) {
        const first = mine[0].deletion ? mine[0].s : Math.max(mine[0].s, node.start);
        out.push({ name: node.name, kind: node.kind, status: 'M', line: own !== null ? own : first,
                   start: node.start, end: node.end });
      }
    }
  })(roots);

  // Changes outside every symbol.
  for (const iv of ivs) {
    if (iv.deletion) {
      if (!roots.some((r) => touches(r, iv))) {
        // Named by the first line of code that went; comments and blank lines alone are no row.
        let name = 'lines removed';
        if (oldLines) {
          const gone = oldLines.slice(iv.old[0], iv.old[1] + 1).find(isCode);
          if (!gone) continue;
          name = IMPORT.test(gone.trim()) ? 'imports' : gone.trim().slice(0, 70);
          if (name === 'imports' && out.some((o) => o.kind === 'lines' && o.name === 'imports')) continue;
        }
        out.push({ name, kind: 'lines', status: 'D', line: iv.s, start: iv.s, end: iv.s });
      }
      continue;
    }
    if (newFile) continue;
    for (const [a, b] of subtract(iv.s, iv.e, roots).filter(keep)) {
      let first = a;
      while (lines && first < b && !isCode(lines[first])) first++;
      const code = lines ? (lines[first] || '').trim() : '';
      const label = IMPORT.test(code) ? 'imports' : code.slice(0, 70);
      if (label === 'imports' && out.some((o) => o.kind === 'lines' && o.name === 'imports')) continue;
      out.push({ name: label || `lines ${a + 1}-${b + 1}`, kind: 'lines', status: iv.pureAdd ? 'A' : 'M',
                 line: first, start: a, end: b });
    }
  }
  out.sort((x, y) => x.line - y.line || x.start - y.start);
  return out;
}

/**
 * Symbols that exist in the old outline and no longer in the new one, when a hunk removed
 * lines of theirs. Both outlines must come from the same source, or names will not compare.
 */
function removedSymbols(oldSymbols, newSymbols, hunks) {
  const names = new Set();
  (function collect(nodes) { for (const n of nodes) { names.add(n.name); collect(n.children); } })(eligibleTree(newSymbols));
  const out = [];
  (function walk(nodes) {
    for (const n of nodes) {
      if (!CONTAINERS.has(n.kind)) continue;
      if (names.has(n.name)) { walk(n.children); continue; }
      const hit = hunks.find((h) => h.oldCount > 0 && h.oldStart - 1 <= n.end && h.oldStart + h.oldCount - 2 >= n.start);
      if (hit) {
        const line = Math.max(0, hit.newCount > 0 ? hit.newStart - 1 : hit.newStart - 1);
        out.push({ name: n.name, kind: n.kind, status: 'D', line, start: line, end: line });
      }
    }
  })(eligibleTree(oldSymbols));
  return out;
}

// ---------------------------------------------------------------- the built-in outline
// A plain outline by declaration lines and indentation, for when no language server answers
// (a file as it was in an old commit, a language with no extension installed). Approximate by
// design; a language server's answer is preferred whenever there is one.

const JS_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'function', 'else', 'do', 'try']);

const RULES = {
  py: (line) => {
    const m = /^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/.exec(line);
    if (m) return { indent: m[1].length, name: m[3], kind: m[2] === 'class' ? 'class' : 'function' };
    const v = /^([A-Za-z_]\w*)\s*(?::\s*[^=]+)?=(?!=)/.exec(line);
    return v && { indent: 0, name: v[1], kind: v[1] === v[1].toUpperCase() ? 'constant' : 'variable' };
  },
  js: (line) => {
    let m = /^(\s*)(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|enum|type|namespace)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m) {
      const kind = m[2].startsWith('function') ? 'function' : m[2] === 'type' ? 'type' : m[2];
      return { indent: m[1].length, name: m[3], kind };
    }
    m = /^(\s*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.exec(line);
    if (m) return { indent: m[1].length, name: m[2], kind: 'function' };
    m = /^(\s*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/.exec(line);
    if (m && m[1].length === 0) return { indent: 0, name: m[2], kind: 'variable' };
    m = /^(\s+)(?:(?:public|private|protected|static|readonly|async|override|get|set)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^)]*\)?\s*(?::\s*[^{]+)?\{?\s*$/.exec(line);
    if (m && !JS_KEYWORDS.has(m[2]) && /[{(,]\s*$/.test(line)) return { indent: m[1].length, name: m[2], kind: 'method' };
    return null;
  },
  go: (line) => {
    let m = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/.exec(line);
    if (m) return { indent: 0, name: m[1], kind: 'function' };
    m = /^type\s+([A-Za-z_]\w*)/.exec(line);
    return m && { indent: 0, name: m[1], kind: 'struct' };
  },
  rs: (line) => {
    const m = /^(\s*)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|mod|impl)\s+(?:<[^>]*>\s*)?([A-Za-z_]\w*)/.exec(line);
    if (!m) return null;
    const kind = { fn: 'function', struct: 'struct', enum: 'enum', trait: 'interface', mod: 'module', impl: 'class' }[m[2]];
    return { indent: m[1].length, name: m[3], kind };
  },
  sh: (line) => {
    const m = /^(\s*)(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{?/.exec(line);
    return m && { indent: m[1].length, name: m[2], kind: 'function' };
  },
  yaml: (line) => {
    const m = /^( {0,2})([A-Za-z_][\w.-]*):(\s|$)/.exec(line);
    return m && (m[1].length === 0 || m[1].length === 2) ? { indent: m[1].length, name: m[2], kind: 'key' } : null;
  },
};

const EXTENSIONS = { py: 'py', pyi: 'py', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js',
  go: 'go', rs: 'rs', sh: 'sh', bash: 'sh', zsh: 'sh', yml: 'yaml', yaml: 'yaml', md: 'md', markdown: 'md' };

function nest(flat) {
  const roots = [], stack = [];
  for (const s of flat) {
    while (stack.length && stack[stack.length - 1].end < s.start) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent && parent.kind === 'class' && s.kind === 'function') s.kind = 'method';
    (parent ? parent.children : roots).push(s);
    stack.push(s);
  }
  return roots;
}

function outline(text, file) {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(file) || [])[1];
  const family = EXTENSIONS[(ext || '').toLowerCase()];
  if (!family) return [];
  const lines = text.split('\n');
  if (family === 'md') {
    const heads = [];
    let fenced = false;
    lines.forEach((l, i) => {
      if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
      const m = !fenced && /^(#{1,6})\s+(.*\S)/.exec(l);
      if (m) heads.push({ level: m[1].length, name: m[2], start: i });
    });
    const flat = heads.map((h, k) => {
      const next = heads.slice(k + 1).find((n) => n.level <= h.level);
      return { name: h.name, kind: 'section', start: h.start, end: (next ? next.start : lines.length) - 1, children: [] };
    });
    return nest(flat);
  }
  const rule = RULES[family];
  const flat = [];
  for (let i = 0; i < lines.length; i++) {
    const d = rule(lines[i]);
    if (!d) continue;
    let end = i;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim()) continue;
      const indent = l.length - l.trimStart().length;
      if (indent > d.indent || /^\s*[)\]}]/.test(l)) { end = j; continue; }
      break;
    }
    let start = i;      // decorators and attributes belong to what they decorate
    while (start > 0 && /^\s*(@|#\[)/.test(lines[start - 1]) &&
           lines[start - 1].length - lines[start - 1].trimStart().length === d.indent) start--;
    flat.push({ name: d.name, kind: d.kind, start, end, children: [] });
  }
  return nest(flat);
}

function simpleNames(symbols) {
  const names = new Set();
  (function collect(nodes) {
    for (const n of nodes) { names.add(n.name.slice(n.name.lastIndexOf('.') + 1)); collect(n.children); }
  })(eligibleTree(symbols));
  return names;
}

module.exports = { changedSymbols, removedSymbols, outline, eligibleTree, simpleNames, isCode, IMPORT };
