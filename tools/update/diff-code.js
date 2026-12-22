#!/usr/bin/env node
'use strict';
// The game's functions whose code changed between two bundles.
//   node tools/update/diff-code.js <old data> <new data>            names
//   node tools/update/diff-code.js <old data> <new data> <name>...  the
//     changed lines of those functions (old -, new +)
//   node tools/update/diff-code.js --show <data> <name>...          one
//     bundle's code of those functions
// <data>: a folder with the translated bundle (fns.txt.gz, meta.json.gz,
// strings.json.gz).
// Register, slot and function numbers and jump targets move in every build, so
// they are left out of the comparison. Functions without a name are not
// compared: look at the named function around them.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function load(dir) {
  const gz = (f) => zlib.gunzipSync(fs.readFileSync(path.join(dir, f)));
  const meta = JSON.parse(gz('meta.json.gz')), code = gz('fns.txt.gz'), strings = JSON.parse(gz('strings.json.gz'));
  const by = new Map();
  meta.meta.forEach((m, i) => { if (!m || !m[0] || !meta.index[i]) return; if (!by.has(m[0])) by.set(m[0], []); by.get(m[0]).push(i); });
  const nameOf = (id) => (meta.meta[id] && meta.meta[id][0]) || '';
  return { by, nameOf, src: (i) => { const [o, l] = meta.index[i]; return code.subarray(o, o + l).toString().replace(/\bS\[(\d+)\]/g, (a, n) => JSON.stringify(strings[n])); } };
}
const norm = (d, i) => d.src(i)
  .replace(/const H=\[[^;]*;/g, '').replace(/\bpc=\d+;/g, '').replace(/\bvar [^;]*;/, '')
  .replace(/case \d+:/g, 'case:').replace(/\bip ?= ?\d+/g, 'ip=')
  .replace(/\bmk(\w+)\((\d+)/g, (a, k, id) => `mk${k}(<${d.nameOf(+id)}>`)
  .replace(/\br\d+\b/g, 'r').replace(/\br\.s\[\d+\]/g, 'r.s[]');

const args = process.argv.slice(2);
if (args[0] === '--show') {
  const d = load(args[1]);
  for (const n of args.slice(2)) for (const i of d.by.get(n) || []) console.log(`==== ${n} (function ${i})\n${d.src(i)}`);
  process.exit(0);
}
if (args.length < 2) { console.error('node diff-code.js <old data> <new data> [name...]'); process.exit(1); }
const A = load(args[0]), B = load(args[1]), only = args.slice(2);
const changed = [], added = [], gone = [];
for (const n of only.length ? only : new Set([...A.by.keys(), ...B.by.keys()])) {
  const a = A.by.get(n), b = B.by.get(n);
  if (!a && !b) { console.log(`${n}: not in either bundle`); continue; }
  if (!a) { added.push(n); continue; }
  if (!b) { gone.push(n); continue; }
  const x = a.map((i) => norm(A, i)), y = b.map((i) => norm(B, i));
  if (JSON.stringify([...x].sort()) === JSON.stringify([...y].sort())) continue;
  changed.push(n);
  if (!only.length) continue;
  const left = x.filter((s) => !y.includes(s)), right = y.filter((s) => !x.includes(s));
  for (let k = 0; k < Math.max(left.length, right.length); k++) {
    console.log(`==== ${n}`);
    const L = (left[k] || '').split('\n').map((s) => s.trim()).filter(Boolean), R = (right[k] || '').split('\n').map((s) => s.trim()).filter(Boolean);
    diff(L, R).forEach((l) => console.log(l.slice(0, 300)));
  }
}
// (the common head and tail off, then the longest common lines)
function diff(L, R) {
  let s = 0; while (s < L.length && s < R.length && L[s] === R[s]) s++;
  let e = 0; while (e < L.length - s && e < R.length - s && L[L.length - 1 - e] === R[R.length - 1 - e]) e++;
  const a = L.slice(s, L.length - e), b = R.slice(s, R.length - e);
  if (a.length * b.length > 2e7) return [...a.map((l) => '- ' + l), ...b.map((l) => '+ ' + l)];
  const w = b.length + 1, t = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; } else if (j >= b.length || (i < a.length && t[(i + 1) * w + j] >= t[i * w + j + 1])) out.push('- ' + a[i++]); else out.push('+ ' + b[j++]);
  }
  return out;
}
if (!only.length) for (const [t, l] of [['CHANGED', changed], ['ADDED', added], ['GONE', gone]]) console.log(`${t} (${l.length})\n${l.sort().join('\n')}\n`);
