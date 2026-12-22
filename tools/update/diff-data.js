#!/usr/bin/env node
'use strict';
// Every constant that differs between two versions of the game: balance
// values, effects, stats, pets, dungeons, Raid Wars, the Map... - all that
// the modules in the engine's MOD export (functions: only added / gone).
//   node tools/update/diff-data.js <old folder> <new folder> [out.txt]
// <folder>: one with server/battle-sim in it.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const [a, b, out] = process.argv.slice(2);
if (a === '--dump') {
  const say = process.stdout.write.bind(process.stdout);
  console.log = console.warn = console.error = () => {};
  const M = require(path.resolve(b, 'server', 'battle-sim', 'engine.js')).createEngine({}).__h.M;
  const plain = (v, d, seen) => {
    if (typeof v === 'function') return '[function]';
    if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v) || d > 9) return '[...]';
    seen.add(v);
    const src = v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [String(k), x])) : v instanceof Set ? [...v] : v;
    const r = Array.isArray(src) ? [] : {};
    for (const k of Object.keys(src)) r[k] = plain(src[k], d + 1, seen);
    seen.delete(v);
    return r;
  };
  const all = {};
  for (const [name, m] of Object.entries(M)) if (m) { all[name] = {}; for (const k of Object.keys(m)) all[name][k] = plain(m[k], 0, new Set()); }
  fs.writeFileSync(out, JSON.stringify(all));
  say('');
  process.exit(0);
}
if (!a || !b) { console.error('node diff-data.js <old folder> <new folder> [out.txt]'); process.exit(1); }

const os = require('os');
const load = (dir) => {
  const f = path.join(os.tmpdir(), `jb-data-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  execFileSync(process.execPath, ['--stack-size=7000', __filename, '--dump', dir, f], { stdio: 'inherit' });
  const d = JSON.parse(fs.readFileSync(f, 'utf8')); fs.rmSync(f); return d;
};
const A = load(a), B = load(b), lines = [];
const short = (v) => { const s = String(JSON.stringify(v)); return s.length > 300 ? s.slice(0, 300) + '...' : s; };
const walk = (x, y, p) => {
  if (JSON.stringify(x) === JSON.stringify(y)) return;
  if (x && y && typeof x === 'object' && typeof y === 'object') {
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const q = p ? `${p}.${k}` : k;
      if (!(k in x)) lines.push(`+ ${q} = ${short(y[k])}`); else if (!(k in y)) lines.push(`- ${q} (was ${short(x[k])})`); else walk(x[k], y[k], q);
    }
  } else lines.push(`~ ${p}: ${short(x)} -> ${short(y)}`);
};
walk(A, B, '');
if (out) fs.writeFileSync(out, lines.join('\n') + '\n'); else if (lines.length) console.log(lines.join('\n'));
console.log(`${lines.length} difference(s)${out ? ` -> ${out}` : ''}`);
