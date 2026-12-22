#!/usr/bin/env node
'use strict';
// The same fights on the same seeds, on one version of the engine: run it
// on the old and on the new folder and compare. The same line = that mode
// plays exactly as before; another = the combat changed (or an id in the
// engine points at the wrong module - see the patch notes first).
//   node --stack-size=7000 tools/update/same-seed.js <folder>
//   node --stack-size=7000 tools/update/same-seed.js <old folder> <new folder>
// <folder>: one with server/battle-sim in it. The kits are the kit
// library's (tools/optimizer/meta).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const [a, b] = process.argv.slice(2);
if (!a) { console.error('node same-seed.js <folder> [new folder]'); process.exit(1); }
if (b) {
  const run = (d) => JSON.parse(execFileSync(process.execPath, ['--stack-size=7000', __filename, d], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1e8 }));
  const A = run(a), B = run(b);
  let diff = 0;
  for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) { const ok = A[k] === B[k]; if (!ok) diff++; console.log(`${ok ? 'same     ' : 'DIFFERENT'}  ${k}${ok ? '' : `\n    old ${A[k]}\n    new ${B[k]}`}`); }
  process.exit(diff ? 1 : 0);
}
const say = process.stdout.write.bind(process.stdout);
console.log = console.warn = () => {};
const META = path.join(__dirname, '..', 'optimizer', 'meta');
const kits = [];
for (const f of fs.readdirSync(META).filter((x) => x.endsWith('.txt')).sort()) {
  const c = JSON.parse(Buffer.from(fs.readFileSync(path.join(META, f), 'utf8').trim(), 'base64').toString('utf8'));
  const slots = (eq) => Object.fromEntries(Object.entries(eq || {}).filter(([, i]) => c.items[i]).map(([s, i]) => [s, c.items[i]]));
  const pet = (p) => (p ? { ...p, carryItem: typeof p.carry === 'number' ? c.items[p.carry] : p.carryItem || null } : null);
  for (const k of (c.lineup && c.lineup.kits) || [c]) kits.push({ slots: slots(k.equipped || k.equipment || k.eq), pet: pet(k.pet) });
}
const e = require(path.resolve(a, 'server', 'battle-sim', 'engine.js')).createEngine({});
const k = (i) => ({ slots: kits[i % kits.length].slots, pet: kits[i % kits.length].pet });
const three = (i) => [0, 1, 2].map((n) => ({ ...k(i + n), name: `k${n}`, rune: 'bloodlust', runeLevel: 5 }));
const clean = (o) => { if (o && typeof o === 'object') { for (const x of ['warnings', 'ms', 'time', 'elapsed']) delete o[x]; Object.values(o).forEach(clean); } return o; };
const out = {};
const mode = (name, fn) => { let s; try { s = JSON.stringify(clean(fn())); } catch (x) { s = `ERROR ${x.message}`; } out[name] = `${crypto.createHash('sha1').update(s).digest('hex').slice(0, 10)} ${s.slice(0, 160)}`; };
mode('Arena 1v1', () => e.pvpBatch({ ...k(0), opponent: k(1), n: 40, seed0: 11 }));
mode('Arena 3v3', () => e.arenaTeamBatch({ team: [k(0), k(1), k(2)], opponent: [k(3), k(4), k(5)], n: 20, seed0: 4 }));
mode('Depth', () => e.depthBatch({ ...k(2), depth: 5000, n: 30, seed0: 5 }));
mode('Hunt', () => e.huntBatch({ ...k(3), n: 10, seed0: 1 }));
mode('Dungeon: Sunken Crypt', () => e.dungeonBatch({ kits: three(3), dungeonId: 'sunken_crypt', dungeonLevel: 10, n: 4, seed0: 3 }));
mode('Dungeon: Hollow Grove', () => e.dungeonBatch({ kits: three(3), dungeonId: 'hollow_grove', dungeonLevel: 12, n: 4, seed0: 3 }));
mode('World Map', () => e.mapBatch({ builds: [k(0), k(1), k(2)], targets: [{ type: 'boss', region: 'fire-1', level: 25 }], n: 20, seed0: 9 }));
mode('Raid Wars', () => e.raidWarBatch({ builds: [0, 1, 2, 3, 4].map(k), bosses: ['fire-1', 'frost-3'], plus: 3, n: 20, seed0: 9 }));
mode('Calculations', () => e.calcs({ ...k(0), depth: 8000 }));
say(JSON.stringify(out) + '\n', () => process.exit(0));
