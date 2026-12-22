#!/usr/bin/env node
'use strict';
// Where the modules the engine uses went in a new bundle: matches them by
// the names they export (dump-exports.js of the old and the new bundle).
//   node tools/update/match-modules.js <old.json> <new.json>           shows
//   node tools/update/match-modules.js <old.json> <new.json> --write   also
//     writes the sure ones (same names, one match) into server/battle-sim/
//     engine.js (MOD and R(...)) and calcs.js (R(...))
// A line with "?" is yours to decide: the closest modules, with the names
// added and gone. Decide before running the engine.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2).filter((a) => a !== '--write');
const write = process.argv.includes('--write');
if (args.length < 2) { console.error('node match-modules.js <old.json> <new.json> [--write]'); process.exit(1); }
const [old, neu] = args.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const SIM = path.join(__dirname, '..', '..', 'server', 'battle-sim');
const files = ['engine.js', 'calcs.js'].map((f) => ({ f, src: fs.readFileSync(path.join(SIM, f), 'utf8') }));

const uses = []; // { file, name, id }
const MOD = /const MOD = \{[\s\S]*?\n\};/;
for (const m of MOD.exec(files[0].src)[0].matchAll(/(\w+): (\d+)/g)) uses.push({ name: `MOD.${m[1]}`, id: +m[2] });
for (const { f, src } of files) for (const m of src.matchAll(/\bR\((\d{3,5})\)/g)) if (!uses.some((u) => u.name === `${f} R(${m[1]})`)) uses.push({ name: `${f} R(${m[1]})`, id: +m[1] });

const key = (a) => JSON.stringify([...a].sort());
const byKey = {};
for (const [id, names] of Object.entries(neu)) (byKey[key(names)] = byKey[key(names)] || []).push(+id);
const alike = (a, b) => { const B = new Set(b); const i = a.filter((x) => B.has(x)).length; return i / (new Set([...a, ...b]).size || 1); };

const sure = {};
let open = 0;
for (const { name, id } of uses) {
  const had = old[id];
  if (!had) { open++; console.log(`? ${name}  ${id}: exports nothing in the old bundle`); continue; }
  const same = byKey[key(had)] || [];
  if (same.length === 1) { sure[id] = same[0]; console.log(`  ${name}  ${id} -> ${same[0]}`); continue; }
  open++;
  const best = Object.entries(neu).map(([n, names]) => [alike(had, names), +n]).sort((a, b) => b[0] - a[0]).slice(0, 3);
  console.log(`? ${name}  ${id} -> ${best.map(([s, n]) => `${n} (${Math.round(s * 100)}%)`).join(', ')}${same.length ? `; the same names: ${same.join(', ')}` : ''}`);
  const now = neu[best[0][1]] || [];
  console.log(`      added: ${now.filter((x) => !had.includes(x)).join(', ') || '-'}   gone: ${had.filter((x) => !now.includes(x)).join(', ') || '-'}`);
}
console.log(`\n${uses.length - open} sure, ${open} to decide`);
if (write) {
  const to = (id) => (sure[id] != null ? sure[id] : id);
  for (const { f, src } of files) {
    let s = src.replace(/\bR\((\d{3,5})\)/g, (a, id) => `R(${to(id)})`);
    if (f === 'engine.js') s = s.replace(MOD, (b) => b.replace(/(\w+): (\d+)/g, (a, n, id) => `${n}: ${to(id)}`));
    fs.writeFileSync(path.join(SIM, f), s);
  }
  console.log('Written: engine.js, calcs.js (the sure ones).');
}
