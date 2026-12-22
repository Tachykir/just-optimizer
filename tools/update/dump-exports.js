#!/usr/bin/env node
'use strict';
// The names every game module exports, for match-modules.js:
//   node tools/update/dump-exports.js <battle-sim folder> <out.json> [first id] [last id]
// <battle-sim folder>: one with host.js, runtime.js and data/ (the new
// bundle's, or a copy of the old one). Some screens end the process when
// loaded outside the app: the work runs in a child that is started again
// past the module it stopped at.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const [dir, out, from = '900', to = '3700', part] = process.argv.slice(2);
if (!dir || !out) { console.error('node dump-exports.js <battle-sim folder> <out.json> [first id] [last id]'); process.exit(1); }

if (part) {
  const say = console.log;
  console.log = console.warn = console.error = () => {};
  const h = require(path.resolve(dir, 'host.js')).boot();
  const f = fs.openSync(part, 'a');
  for (let id = +from; id <= +to; id++) {
    fs.writeSync(f, `${id}\n`); // (the last line without names: where it stopped)
    let names = [];
    try { const m = h.require(id); if (m && typeof m === 'object') names = Object.keys(m).filter((k) => k !== '__esModule'); } catch (e) { continue; }
    if (names.length) fs.writeSync(f, `${id} ${JSON.stringify(names)}\n`);
  }
  fs.writeSync(f, 'end\n');
  say('done');
  process.exit(0);
}

const tmp = path.resolve(out) + '.part';
fs.rmSync(tmp, { force: true });
let start = +from;
for (;;) {
  spawnSync(process.execPath, ['--stack-size=7000', __filename, dir, out, String(start), to, tmp], { stdio: 'ignore' });
  const lines = fs.existsSync(tmp) ? fs.readFileSync(tmp, 'utf8').trim().split('\n') : [];
  const last = lines[lines.length - 1];
  if (last === 'end') break;
  const at = parseInt(last, 10);
  if (!(at >= start)) { console.error('The bundle does not boot: run the engine by hand to see the error (tools/update/README.md, "When it does not boot").'); process.exit(1); }
  console.log(`module ${at} ends the process, skipped`);
  start = at + 1;
  if (start > +to) break;
}
const all = {};
for (const l of fs.readFileSync(tmp, 'utf8').split('\n')) { const m = /^(\d+) (\[.*)$/.exec(l); if (m) all[m[1]] = JSON.parse(m[2]); }
fs.writeFileSync(out, JSON.stringify(all));
fs.rmSync(tmp);
console.log(`${Object.keys(all).length} modules with names -> ${out}`);
