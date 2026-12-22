'use strict';
// Just Build PvP optimizer - local only.
//   node tools/optimizer/server.js [--port 7317] [--workers N]
// then open http://localhost:7317
// Shared through a Just Build site (its /optimizer page):
//   set OPTIMIZER_KEY=<the same key as on the site>
//   node tools/optimizer/server.js --share https://<your site>
// opens a Cloudflare quick tunnel (cloudflared must be installed) and
// tells the site its address every minute; requests coming through the
// tunnel need the key (the site adds it), so the address alone opens
// nothing.
// Several computers: start each the same way (--share <site>). The site
// makes the first one the main computer (tunnel, searches, history); the
// others become helpers and lend it their engines (see "Helpers" below).
// If the main one stops, a helper takes over within about two minutes.
// Runs the game's own combat code (server/battle-sim) on this computer,
// in one worker per CPU core; nothing is sent anywhere except, when you
// paste a Community Build link, one request to that Just Build site to
// read the build.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Pool } = require('./pool');
const { optimizeHunt, JB_SLOTS: HUNT_SLOTS, steadyDamage } = require('./hunt');
const { optimizeDungeon, LANES, RUNES: RUNE_IDS } = require('./dungeon');
const raidWar = require('./raidwar');
const { runLeague, leaguePlan } = require('./league');
const { createSync } = require('./sync');
const bankApi = require('./lib/optimizer-bank-api');
const { draftLineup, scoutLineup, counterLineup, targetLineup, uniqueLineup, Space, Tuner, optimizeBuild, optimizeBySchools, cleanForDamage, optimizeLineup, rerunLineupKit, rerunAllKits, finishLineup, seriesWinChance, SLOTS } = require('./search');

const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg('port', 7317));
const WORKERS = Number(arg('workers', Math.max(1, os.cpus().length - 1)));
const SHARE = arg('share', null);
const SHARE_KEY = process.env.OPTIMIZER_KEY || arg('key', '');

// One pool for every search (Dungeons runs too: the engine turns its log
// on for them, see engine dungeonBatch); each search holds a share of it.
const pool = new Pool(WORKERS);
const sharedPool = pool;
let rules = null;
// (Depth push, Custom enemy: the region themes, traits, tiers, boss
// abilities and boss traits the game has - the engine's encounterOptions)
let ENC_OPTS = null;
// (Raid Wars: the island bosses and the game's tuning - engine raidWarBosses)
let RW_INFO = null;
// (Season Map: lands, islands, the boss tuning - engine mapInfo)
let MAP_INFO = null;
// A Custom enemy from the page: each part 'depth' (the depth's own) unless
// picked; null when nothing is picked.
function cleanCustom(c) {
  if (!c || typeof c !== 'object' || !ENC_OPTS) return null;
  const O = ENC_OPTS, out = {};
  if (c.theme === 'none' || O.themes.some((t) => t.id === c.theme)) out.theme = c.theme;
  if (c.trait === 'none' || O.traits.some((t) => t.id === c.trait)) out.trait = c.trait;
  if (c.tier === 'monster' || O.tiers.some((t) => t.id === c.tier)) out.tier = c.tier;
  if (Array.isArray(c.abilities)) out.abilities = [...new Set(c.abilities.filter((id) => O.abilities.some((a) => a.id === id)))].slice(0, 6);
  return Object.keys(out).length ? out : null;
}
// Custom enemy with several picks a part (checkboxes): every combination
// of them is fought. { theme, trait, tier, boss: [values], abilities } -
// 'depth' the depth's own ('off' for boss); null when all is the depth's.
const ENEMY_MAX = 300;
function cleanEnemy(e) {
  if (!e || typeof e !== 'object' || !ENC_OPTS) return null;
  const O = ENC_OPTS;
  const pick = (list, ok, dflt) => { const v = [...new Set((Array.isArray(list) ? list : []).filter(ok))]; return v.length ? v : [dflt]; };
  const out = {
    theme: pick(e.theme, (x) => x === 'depth' || x === 'none' || O.themes.some((t) => t.id === x), 'depth'),
    trait: pick(e.trait, (x) => x === 'depth' || x === 'none' || O.traits.some((t) => t.id === x), 'depth'),
    tier: pick(e.tier, (x) => x === 'depth' || x === 'monster' || O.tiers.some((t) => t.id === x), 'depth'),
    boss: pick(e.boss, (x) => x === 'off' || O.bossTraits.some((t) => t.id === x), 'off'),
    abilities: Array.isArray(e.abilities) ? [...new Set(e.abilities.filter((id) => O.abilities.some((a) => a.id === id)))].slice(0, 13) : null,
  };
  const plain = out.theme.join() === 'depth' && out.trait.join() === 'depth' && out.tier.join() === 'depth' && out.boss.join() === 'off' && !out.abilities;
  return plain ? null : out;
}
const enemyCount = (e) => (e ? e.theme.length * e.trait.length * e.tier.length * e.boss.length : 1);
// Depth Adventure region themes (a region is 1,000 depths; the game gives
// region i its theme in a cycle of these six - daRegions.defaultThemeForRegion)
const REGION_THEMES = ['hollow', 'shattered', 'iron', 'ashen', 'frozen', 'blighted'];
// Depth push, Regions to check: for each theme the depth at the same place
// in the nearest region of that theme (region 1 on; a tie goes deeper);
// the depth's own region when it has the theme. -> [{ theme, depth, info }]
async function regionDepths(pool, target, themes) {
  const own = (await pool.one({ op: 'regions', depths: [target] }))[0];
  if (!own) return [];
  const idx = own.index, offset = target - idx * 1000;
  const cand = [];
  for (let i = Math.max(1, idx - 12); i <= idx + 12; i++) cand.push(i);
  const infos = await pool.one({ op: 'regions', depths: cand.map((i) => i * 1000 + offset) });
  const out = [];
  for (const th of themes) {
    let best = null;
    cand.forEach((i, k) => {
      const inf = infos[k];
      if (!inf || inf.theme !== th) return;
      const dist = Math.abs(i - idx);
      if (!best || dist < best.dist || (dist === best.dist && i > best.i)) best = { i, dist, info: inf };
    });
    if (best) out.push({ theme: th, depth: best.info.depth, info: best.info });
  }
  return out;
}

// What a helper must share with the main computer to give the same
// results: the worker and the game engine with its data.
const VERSION = (() => {
  const h = require('crypto').createHash('sha1');
  const root = path.join(__dirname, '..', '..');
  const files = ['tools/optimizer/worker.js', 'tools/optimizer/itemparse.js', 'server/battle-sim/engine.js', 'server/battle-sim/host.js', 'server/battle-sim/calcs.js', 'server/battle-sim/runtime.js'];
  try { fs.readdirSync(path.join(root, 'server/battle-sim/data')).sort().forEach((f) => files.push('server/battle-sim/data/' + f)); } catch (e) { /* none */ }
  // (text files without \r: a Windows checkout has CRLF, others LF - the
  // same code must give the same version on every computer)
  files.forEach((f) => { h.update(f); try { const b = fs.readFileSync(path.join(root, f)); h.update(f.endsWith('.gz') ? b : b.toString('utf8').replace(/\r/g, '')); } catch (e) { /* missing */ } });
  return h.digest('hex').slice(0, 12);
})();
// ---------- searches: several at once, each with a share of the engines ----------
// jobs: every search of this session (running, and the finished ones kept
// to look at); waiting: searches asked for while no engine was free - each
// starts as soon as one is. A search holds its own engines (what it started
// with or was set to) and may be lent more: those of a search that ended,
// which a new search takes back first.
const jobs = new Map();
const waiting = [];
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const totalEngines = () => WORKERS + helperEngines();
const runningJobs = () => [...jobs.values()].filter((j) => j.running);
const usedEngines = () => runningJobs().reduce((n, j) => n + j.engines, 0);
const ownedEngines = () => runningJobs().reduce((n, j) => n + j.own, 0);
// (free for a new search: what no search holds as its own)
const freeEngines = () => Math.max(0, totalEngines() - ownedEngines());
// The most engines all of one user's running searches may hold together,
// as the site says with each of their requests (x-optimizer-max-engines,
// set by an admin in the Access panel). No entry: no limit.
const userCaps = new Map();
const enginesOf = (owner) => runningJobs().filter((j) => (j.owner || null) === (owner || null)).reduce((n, j) => n + j.engines, 0);
const capLeft = (owner) => (owner && userCaps.has(owner) ? Math.max(0, userCaps.get(owner) - enginesOf(owner)) : Infinity);
function setShare(j, n) {
  j.engines = Math.max(1, Math.floor(n) || 1);
  j.own = Math.min(j.own, j.engines);
  pool.setShare(j.id, j.engines);
}
// Lent engines given back, the largest loans first, until n are idle.
function reclaim(n) {
  let idle = totalEngines() - usedEngines();
  while (idle < n) {
    const j = runningJobs().filter((x) => x.engines > x.own).sort((a, b) => (b.engines - b.own) - (a.engines - a.own))[0];
    if (!j) break;
    setShare(j, j.engines - 1); idle++;
  }
}
// A new search: started at once on the free engines (want: how many it
// asks for, all free ones if not set), else it waits for some.
function submit(opts, want) {
  const w = { id: newId(), opts, want: want > 0 ? Math.floor(want) : null, created: Date.now(), owner: opts.owner || null };
  waiting.push(w);
  rebalance();
  return { id: w.id, queued: waiting.includes(w) };
}
function drain() {
  for (let i = 0; i < waiting.length && freeEngines() >= 1;) {
    const w = waiting[i];
    // (a user at their engines limit: this search waits for their own
    // searches, the ones behind it in the queue go ahead)
    const cap = capLeft(w.owner);
    if (cap < 1) { i++; continue; }
    waiting.splice(i, 1);
    const n = Math.min(freeEngines(), w.want || freeEngines(), cap);
    reclaim(n);
    startJob(w.opts, n, w.id);
  }
}
// After any change (a search started or ended, a helper joined or left,
// engines set): waiting searches first, then what is idle lent out to the
// running searches, the fewest engines first (not to one whose engines
// were set by hand: it keeps that number).
function rebalance() {
  drain();
  // (a helper gone: loans cut back first, then the largest shares)
  let over = usedEngines() - totalEngines();
  while (over > 0) {
    const run = runningJobs().filter((j) => j.engines > 1);
    const big = run.filter((j) => j.engines > j.own).sort((a, b) => (b.engines - b.own) - (a.engines - a.own))[0] || run.sort((a, b) => b.engines - a.engines)[0];
    if (!big) break;
    if (big.engines <= big.own) big.own--;
    setShare(big, big.engines - 1); over--;
  }
  let idle = totalEngines() - usedEngines();
  while (idle > 0) {
    // (nothing lent to a user at their engines limit)
    const run = runningJobs().filter((j) => !j.fixed && capLeft(j.owner) >= 1);
    if (!run.length) break;
    run.sort((a, b) => a.engines - b.engines);
    setShare(run[0], run[0].engines + 1); idle--;
  }
}
// A search's engines set from the page: its own from now on, up to what
// the other searches don't hold as theirs, or (take) from them too, each
// keeping at least one.
function setJobEngines(j, n, take) {
  n = Math.max(1, Math.floor(n) || 1);
  // (the user's engines limit, their other searches counted)
  n = Math.max(1, Math.min(n, j.engines + capLeft(j.owner)));
  const others = runningJobs().filter((x) => x !== j);
  let room = totalEngines() - others.reduce((a, x) => a + x.own, 0);
  if (n > room && take) {
    for (const o of others.sort((a, b) => b.own - a.own)) {
      while (n > room && o.own > 1) { o.own--; room++; }
    }
  }
  n = Math.min(n, room);
  // (taken from others' loans, then shares, as far as they go)
  let idle = totalEngines() - usedEngines() + j.engines;
  for (const o of others.sort((a, b) => (b.engines - b.own) - (a.engines - a.own))) {
    while (idle < n && o.engines > Math.max(1, o.own)) { setShare(o, o.engines - 1); idle++; }
  }
  j.own = n; j.fixed = true;
  setShare(j, n);
  j.own = j.engines;
  // (fewer than before: the rest lent out again or to a waiting search)
  rebalance();
  j.log.push(`${new Date().toLocaleTimeString()}  Engines: ${j.engines} of ${totalEngines()}`);
}
// Finished searches kept to look at: the newest 30.
function trimFinished() {
  const done = [...jobs.values()].filter((j) => !j.running).sort((a, b) => (b.finished || 0) - (a.finished || 0));
  done.slice(30).forEach((j) => jobs.delete(j.id));
}

// ---------- opponent input ----------
// Accepts: a Community Build link (https://<site>/?cbuild=<id> or
// .../share/build/<id>), a Just Build full-build code (Export -> To Just
// Build; it includes the equipped slots),
// or build JSON (a Local / Community Build object).
function b64json(text) {
  try { return JSON.parse(Buffer.from(text.trim(), 'base64').toString('utf8')); } catch (e) { return null; }
}
function slotsFromEquipment(equipment, itemsById) {
  const slots = {};
  (equipment || []).forEach((eq) => {
    if (!eq || !eq.slotKey) return;
    const item = eq.item || (itemsById && itemsById.get(eq.itemId));
    if (item) slots[eq.slotKey] = item;
  });
  return slots;
}
// A Dungeon kit's rune as Just Build keeps it ({ rune, level }) -> its id,
// and its level (each rune has its own level in the game).
const runeOf = (d) => (d && typeof d === 'object' && d.rune ? String(d.rune) : null);
const runeLevelOf = (d) => (d && typeof d === 'object' && d.rune && Number(d.level) >= 1 ? Math.min(10, Math.floor(Number(d.level))) : null);
// The level each rune is run at: the loaded party's own level for its
// runes, Rune level for the others.
const levelOfRune = (opts, rune) => (rune && opts.runeLevels && opts.runeLevels[rune]) || opts.runeLevel;
function kitsFromObject(o) {
  if (!o || typeof o !== 'object') return null;
  // Full-build code (v2): items + equipped slot -> item index, optional lineup.
  if (o.v >= 2 && Array.isArray(o.items) && o.equipped) {
    const fromMap = (map) => Object.fromEntries(Object.entries(map || {}).filter(([, i]) => o.items[i]).map(([s, i]) => [s, o.items[i]]));
    if (o.lineup && Array.isArray(o.lineup.kits) && o.lineup.kits.length) {
      return o.lineup.kits.map((k, i) => ({ name: k.name || `Kit ${i + 1}`, slots: fromMap(k.equipped), pet: k.pet || null, rune: runeOf(k.dungeon), runeLevel: runeLevelOf(k.dungeon) })).filter((k) => Object.keys(k.slots).length);
    }
    return [{ name: o.name || 'Opponent', slots: fromMap(o.equipped), pet: o.pet || null }];
  }
  // Local / Community Build object.
  const itemsById = Array.isArray(o.items) ? new Map(o.items.filter((x) => x && x.id).map((x) => [x.id, x.data])) : null;
  if (o.lineup && Array.isArray(o.lineup.kits) && o.lineup.kits.length) {
    return o.lineup.kits.map((k, i) => ({ name: k.mastery || k.name || `Kit ${i + 1}`, slots: slotsFromEquipment(k.equipment, itemsById), pet: k.pet || null, rune: runeOf(k.dungeon), runeLevel: runeLevelOf(k.dungeon) }))
      .filter((k) => Object.keys(k.slots).length);
  }
  if (Array.isArray(o.equipment)) return [{ name: o.name || 'Opponent', slots: slotsFromEquipment(o.equipment, itemsById), pet: o.pet || null }];
  if (o.slots) return [{ name: o.name || 'Opponent', slots: o.slots, pet: o.pet || null }];
  return null;
}
// Several opposing lineups loaded one after the other (the page merges
// them: kits in order, each with lu = its lineup): name and kit count of each.
function lineupsOf(opp) {
  const out = [];
  for (const k of (opp && opp.kits) || []) { const i = k.lu || 0; if (!out[i]) out[i] = { name: (opp.lineups && opp.lineups[i] && opp.lineups[i].name) || `Lineup ${i + 1}`, n: 0 }; out[i].n++; }
  return out.filter(Boolean);
}
async function parseOpponent(text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('Paste a Community Build link, a full-build code or build JSON.');
  const idMatch = /(cbuild-[A-Za-z0-9-]+)/.exec(t);
  if (idMatch) {
    let origin, u;
    try { u = new URL(t); origin = u.origin; } catch (e) { throw new Error('Paste the full Community Build link (Copy Link in Just Build), not just its id.'); }
    // Only a site on the internet: through the shared tunnel anyone allowed
    // on the site pastes here, so no address on this computer or its
    // network (localhost, IP addresses, .local names).
    if (u.protocol !== 'https:' || /^(localhost|\[.*\]|[\d.]+)$/i.test(u.hostname) || /\.(local|internal|lan|home)$/i.test(u.hostname)) throw new Error('That is not a Just Build Community Build link (https://… on the site).');
    const res = await fetch(`${origin}/api/community-builds/${encodeURIComponent(idMatch[1])}`);
    if (!res.ok) throw new Error(`Could not load that Community Build (${res.status}).`);
    const data = await res.json();
    const kits = kitsFromObject(data.build || data);
    if (!kits || !kits.length) throw new Error('That Community Build has no equipped items.');
    return { name: (data.build || data).name || idMatch[1], kits };
  }
  let obj = null;
  try { obj = JSON.parse(t); } catch (e) { obj = b64json(t); }
  if (!obj) throw new Error('Could not read that - paste a Community Build link, a full-build code or JSON.');
  if (obj.v === 1 || (Array.isArray(obj.items) && !obj.equipped && !obj.equipment)) {
    throw new Error('That code only lists items, not what is equipped. In Just Build use Export → To Just Build again (it now includes the equipped slots) or a Community Build link.');
  }
  const kits = kitsFromObject(obj);
  if (!kits || !kits.length) throw new Error('No equipped items found in that build.');
  return { name: obj.name || 'Opponent', kits };
}

// ---------- results -> Just Build ----------
// Full-build code (v2) Just Build imports in Items -> Import: every item,
// what is equipped where, the pet, and for a lineup its three kits.
// The dungeons the optimizer searches for (engine dungeonId -> name).
const DUNGEONS = { sunken_crypt: 'Sunken Crypt', emberforge: 'The Emberforge', hollow_grove: 'The Hollow Grove' };
// (the party code's name: 'Emberforge party (level N)' - read back by index.html)
const DG_CODE = { emberforge: 'Emberforge', hollow_grove: 'Hollow Grove' };
const dungeonName = (id) => DUNGEONS[id] || DUNGEONS.sunken_crypt;
// Depth push, "Only check the build": the loaded build as it is - its
// The final measure of a Depth push build: 200 fights (240 round the
// boss / region depths); with Custom enemy combinations 40 a combination
// (240 to 12,000), in parts of 480 the engines share, byScen summed.
async function depthFinal(pool, genome, target, depths) {
  if (!target.scenarios) return pool.run({ op: 'depth', genome, depth: target.depth, depths, custom: target.custom || null, maxRounds: target.maxRounds, n: depths ? 240 : 200 });
  const L = target.scenarios.length, N = Math.min(12000, Math.max(240, L * 40)), parts = [];
  for (let at = 0; at < N; at += 480) parts.push(pool.run({ op: 'depth', genome, depth: target.depth, scenarios: target.scenarios, maxRounds: target.maxRounds, n: Math.min(480, N - at), seed0: 9000000 + at }));
  const rs = await Promise.all(parts);
  const out = { n: 0, wins: 0, winRounds: 0, rounds: 0, lines: 0, byDepth: null, byScen: target.scenarios.map(() => ({ n: 0, wins: 0, winRounds: 0, hpLeft: 0 })) };
  for (const r of rs) {
    for (const k of ['n', 'wins', 'winRounds', 'rounds', 'lines']) out[k] += r[k] || 0;
    (r.byScen || []).forEach((b, i) => { for (const k of ['n', 'wins', 'winRounds', 'hpLeft']) out.byScen[i][k] += b[k]; });
  }
  return out;
}
const scenRows = (fin) => (fin.byScen ? fin.byScen.map((b) => ({ winRate: b.n ? b.wins / b.n : 0, rounds: b.wins ? b.winRounds / b.wins : null, hpLeft: b.n ? b.hpLeft / b.n : 0, n: b.n })) : null);
// items rescaled to Item depth (as if they had dropped there, the game's
// normalizeItemToDepth), nothing searched or changed - fights the depth
// (Fights = how many), in jobs of 25 on fixed seeds so every engine helps.
// checkDepths: several depths at once (Fights each), a row per depth;
// itemsFollow: the items rescaled to each of those depths instead.
// Lineup vs Lineup, only a check: your lineup from a code against theirs
// (one or several lineups), each of your kits against each of theirs on
// Fights fights, nothing in either lineup changed - the matrix and the
// series win chance, as a search's result shows them.
async function checkLineups({ pool, j, opts, opp, log, shouldStop }) {
  const mine = opts.mine.kits.slice(0, 3), theirs = opp.kits;
  const n = opts.budget, CH = 25;
  const groups = theirs.map((k) => k.lu || 0), many = new Set(groups).size > 1;
  log(`Check: ${opts.mine.name} (${mine.length} kits) vs ${opp.name} (${theirs.length} kits${many ? `, ${new Set(groups).size} lineups` : ''}), ${n} fights for each pairing (${mine.length * theirs.length * n} in all) - nothing in either lineup is changed`);
  // Their lineup or yours breaking the game's rule (an effect in two kits).
  const effOf = (k) => Object.values(k.slots || {}).map((it) => it && it.effectName).filter(Boolean).concat(k.pet && k.pet.carryItem && k.pet.carryItem.effectName ? [k.pet.carryItem.effectName] : []);
  const shared = (kits) => { const seen = new Map(), out = new Set(); kits.forEach((k, i) => effOf(k).forEach((e) => { if (seen.has(e) && seen.get(e) !== i) out.add(e); else seen.set(e, i); })); return [...out]; };
  const sm = shared(mine);
  if (sm.length) log(`Note: your lineup has effects in two kits (${sm.join(', ')}), which the game does not allow in a lineup`);
  const wins = mine.map(() => theirs.map(() => 0)), done = mine.map(() => theirs.map(() => 0));
  const total = mine.length * theirs.length * n;
  let fights = 0, won = 0;
  const rateOf = (i, o) => (done[i][o] ? wins[i][o] / done[i][o] : null);
  const parts = [];
  mine.forEach((k, i) => theirs.forEach((t, o) => {
    for (let f = 0; f < n; f += CH) {
      const m = Math.min(CH, n - f);
      parts.push(pool.run({ op: 'eval', genome: { jb: { slots: k.slots, pet: k.pet || null } }, opponent: { slots: t.slots, pet: t.pet || null }, n: m, seed0: 1000 + f }).then((r) => {
        if (shouldStop && shouldStop()) return;
        wins[i][o] += r.wins; done[i][o] += r.n; fights += r.n; won += r.wins;
        j.progress = { label: 'Check', gen: 0, fights, budget: total, winRate: won / fights, n: fights };
        j.live.lineupCheck = { mine: mine.map((x) => x.name), theirs: theirs.map((x) => x.name), matrix: mine.map((_, a) => theirs.map((_, b) => rateOf(a, b))), done: done.map((r2) => r2.slice()), n };
      }));
    }
  }));
  await Promise.all(parts);
  if (!fights) throw new Error('Stopped before any fight finished.');
  const matrix = mine.map((_, i) => theirs.map((_, o) => rateOf(i, o) || 0));
  const series = seriesWinChance(matrix, groups);
  const seriesBy = many ? [...new Set(groups)].map((g) => seriesWinChance(matrix.map((r) => r.filter((_, o) => groups[o] === g)))) : null;
  const kits = [];
  for (let i = 0; i < mine.length; i++) {
    const k = mine[i];
    let schools = [];
    try { schools = await pool.one({ op: 'schools', genome: { jb: { slots: k.slots, pet: k.pet || null } } }); } catch (e) { /* none read */ }
    const row = matrix[i];
    kits.push({ name: k.name, mastery: schools.map((x) => x.toUpperCase()).join(' '), schools, slots: k.slots, pet: k.pet || null, winRate: row.reduce((a, b) => a + b, 0) / (row.length || 1),
      perOpponent: theirs.map((t, o) => ({ n: done[i][o], wins: wins[i][o], winRate: rateOf(i, o) || 0 })) });
    log(`  ${k.name}: ${row.map((x, o) => `${theirs[o].name} ${(x * 100).toFixed(0)}%`).join(', ')}`);
  }
  const lus = lineupsOf(opp);
  j.result = { mode: 'lineup', checkOnly: true, n, kits, matrix, series, opponentKits: theirs.map((k) => k.name), mineName: opts.mine.name,
    lineups: lus.length > 1 ? lus.map((x, i) => ({ name: x.name, n: x.n, series: seriesBy ? seriesBy[i] : null })) : null, code: exportCode(opts.mine.name || 'My lineup', kits), genomes: null };
  log(`Done: series win chance ${(series * 100).toFixed(1)}%${seriesBy ? ` (average; ${lus.map((x, i) => `${x.name} ${(seriesBy[i] * 100).toFixed(1)}%`).join(', ')})` : ''}, ${fights} fights`);
}

// League: the loaded lineups (each with 3 kits) and the ones the optimizer
// makes play each other, season after season (league.js).
function leagueEntrants(opp) {
  const groups = new Map();
  for (const k of (opp && opp.kits) || []) { const i = k.lu || 0; if (!groups.has(i)) groups.set(i, []); groups.get(i).push(k); }
  return [...groups.entries()].map(([i, ks]) => ({ name: String((opp.lineups && opp.lineups[i] && opp.lineups[i].name) || (i === 0 ? opp.name : '') || `Loaded ${i + 1}`).slice(0, 80), kits: ks.slice(0, 3).map((k, x) => ({ name: k.name || `Kit ${x + 1}`, slots: k.slots, pet: k.pet || null })) }));
}
async function leagueJob({ pool, j, opts, opp, log, shouldStop, space, makeSpace }) {
  const all = leagueEntrants(opp);
  const entrants = all.filter((e) => e.kits.length === 3).slice(0, opts.leagueSize - 1);
  all.filter((e) => e.kits.length !== 3).forEach((e) => log(`${e.name} has ${e.kits.length} kit(s), not 3 - left out`));
  const row = (r, i) => ({ rank: i + 1, id: r.e.id, name: r.e.name, origin: r.e.origin, yours: !!r.e.yours, season: r.e.season, score: r.score, loaded: r.loaded, wins: r.wins, played: r.played,
    kits: r.e.kits.map((k) => ({ name: k.name, mastery: k.mastery, schools: k.schools, slots: k.slots, pet: k.pet })) });
  // (the live table's codes stay here, ~20 KB each: the page asks for one
  // when it is copied - /api/job/<id>/lgcode?n=<name> - not on every poll)
  j.lgCodes = new Map();
  const codeOf = (e) => { if (!j.lgCodes.has(e.name)) j.lgCodes.set(e.name, exportCode(e.name, e.kits.map((k) => ({ name: k.name, mastery: k.mastery, slots: k.slots, pet: k.pet })))); return true; };
  const lite = (r, i) => ({ rank: i + 1, name: r.e.name, origin: r.e.origin, yours: !!r.e.yours, score: r.score, loaded: r.loaded, wins: r.wins, played: r.played, masteries: r.e.kits.map((k) => k.mastery || '-'), liveCode: codeOf(r.e) });
  let lead = null;
  const L = await runLeague({ pool, space, makeSpace, size: opts.leagueSize, seasons: opts.seasons, perPairing: opts.perPairing, buildBudget: opts.budget, entrants, shouldStop, onNote: log, noCopies: !!opts.noCopies,
    onProgress: (p) => {
      j.progress = { label: p.label, gen: p.season || 0, fights: p.fights, budget: p.budget, eta: p.eta, series: lead, winRate: lead, n: null };
    },
    onTable: (t, season) => {
      lead = t[0] ? t[0].score : null;
      j.live.league = { season, seasons: opts.seasons, table: t.map(lite) };
      pushLive(j.live.series, { t: Date.now() - j.started, fights: j.progress ? j.progress.fights : 0, gen: season, label: `Season ${season}`, series: lead, winRate: lead });
    } });
  if (!L.table.length) throw new Error('Stopped before the league had any lineup.');
  const rows = L.table.map(row);
  rows.forEach((r) => { if (!r.yours) markLikeness(r.kits, (opp && opp.kits) || []); });
  rows.forEach((r) => { r.code = exportCode(`${r.name} (league #${r.rank})`, r.kits); });
  // The lineups that dropped out after a season (their table numbers then)
  const out = (L.out || []).map((r, i) => Object.assign(row(r, i), { rank: null, out: r.out }));
  out.forEach((r) => { markLikeness(r.kits, (opp && opp.kits) || []); r.code = exportCode(`${r.name} (league, out after season ${r.out})`, r.kits); });
  const matrix = L.table.map((a) => L.table.map((b) => (a === b ? null : L.series(a.e, b.e))));
  j.result = { mode: 'league', size: rows.length, seasons: L.seasons, perPairing: opts.perPairing, table: rows, out, matrix, kits: rows[0].kits, code: rows[0].code, name: rows[0].name, score: rows[0].score, genomes: null };
  log(`Done: ${rows[0].name} tops the league - ${(rows[0].score * 100).toFixed(1)}% of its 3v3 fights won, ahead of ${rows[0].wins} of ${rows[0].played} (${L.seasons} season(s), ${L.fights.toLocaleString('en-US')} fights)`);
}

async function checkDepthBuild({ pool, j, opts, opp, log, shouldStop }) {
  const kits = opp && opp.kits ? opp.kits : [];
  const kit = kits[opts.kitIndex != null && kits[opts.kitIndex] ? opts.kitIndex : 0];
  if (!kit || !kit.slots || !Object.keys(kit.slots).length) throw new Error('Load the build to check first (Build to check).');
  const list = opts.checkDepths && opts.checkDepths.length ? opts.checkDepths : [opts.targetDepth];
  // (Gear ahead: the items that many depths deeper than each depth checked)
  const itemDepthOf = (d) => (opts.itemsFollow ? Math.max(1, d + (opts.gearAhead || 0)) : opts.depth);
  const builds = new Map();
  for (const id of new Set(list.map(itemDepthOf))) builds.set(id, { slots: (await pool.one({ op: 'scaleKit', slots: kit.slots, itemDepth: id })).slots, pet: kit.pet || null });
  // Depth bosses: the 6 boss depths from that depth on (one of each
  // trait); without them a boss depth is moved one deeper.
  const fightsOf = (d) => (opts.bosses ? [0, 1, 2, 3, 4, 5].map((i) => Math.ceil(d / 100) * 100 + 100 * i) : [d % 100 === 0 ? d + 1 : d]);
  const gear = async (id) => { try { return Math.round((await pool.one({ op: 'stats', build: builds.get(id) })).taxDepth || id); } catch (e) { return id; } };
  const items = opts.itemsFollow ? `items rescaled to each depth${opts.gearAhead ? ` ${opts.gearAhead > 0 ? '+' : '-'} ${Math.abs(opts.gearAhead)} (Gear ahead)` : ''}` : `items rescaled to depth ${opts.depth} (Power ~${await gear(opts.depth)})`;
  log(`Checking ${kit.name || 'the build'} as it is, ${items}, ${opts.budget} fights ${list.length > 1 ? `at each of ${list.length} depths (${list.join(', ')})` : `at ${opts.bosses ? 'the depth bosses ' + fightsOf(list[0]).join(', ') : 'depth ' + fightsOf(list[0])[0]}`}${opts.bosses ? ', Depth bosses' : ''} - nothing in the build is changed`);
  const CH = 25, total = opts.budget;
  if (opts.custom) { try { const ci = (await pool.one({ op: 'regions', depths: [fightsOf(list[0])[0]], custom: opts.custom }))[0]; if (ci) log(`Custom enemy at each depth checked: ${ci.label || '-'}`); } catch (e) { /* only a note */ } }
  const rows = list.map((d) => ({ depth: d, itemDepth: itemDepthOf(d), fights: fightsOf(d), n: 0, wins: 0, winRounds: 0, hpLeft: 0, byDepth: {} }));
  const t0 = Date.now();
  const parts = [];
  let done = 0, won = 0;
  const checkOf = (x) => {
    const winRate = x.wins / x.n;
    return { depth: x.depth, itemDepth: x.itemDepth, fightDepth: opts.bosses ? null : x.fights[0], n: x.n, winRate, se: Math.sqrt(winRate * (1 - winRate) / x.n), rounds: x.wins ? x.winRounds / x.wins : null, hpLeft: x.hpLeft / x.n,
      bosses: opts.bosses ? Object.entries(x.byDepth).map(([d, b]) => ({ depth: +d, trait: b.trait, color: b.color || null, blurb: b.blurb || null, winRate: b.wins / b.n, rounds: b.wins ? b.winRounds / b.wins : null, hpLeft: b.hpLeft / b.n, n: b.n })) : null };
  };
  rows.forEach((row) => {
    for (let i = 0; i < total; i += CH) {
      const n = Math.min(CH, total - i);
      parts.push(pool.run({ op: 'depth', build: builds.get(row.itemDepth), depth: row.fights[0], depths: row.fights, custom: opts.custom || null, maxRounds: opts.maxRounds, n, seed0: 7000 + i }).then((r) => {
        if (shouldStop && shouldStop()) return;
        row.n += r.n; row.wins += r.wins; row.winRounds += r.winRounds || 0;
        for (const [d, b] of Object.entries(r.byDepth || {})) {
          const a = row.byDepth[d] || (row.byDepth[d] = { n: 0, wins: 0, winRounds: 0, hpLeft: 0, trait: b.trait, color: b.color, blurb: b.blurb });
          a.n += b.n; a.wins += b.wins; a.winRounds += b.winRounds; a.hpLeft += b.hpLeft;
          row.hpLeft += b.hpLeft;
        }
        done += r.n; won += r.wins;
        j.progress = { label: 'Check', gen: 0, fights: done, budget: total * rows.length, winRate: won / done, n: done, rounds: null };
        // (live: the rows as far as they have got, each with its own count)
        j.live.checks = rows.filter((x) => x.n).map((x) => Object.assign(checkOf(x), { partial: x.n < total }));
      }));
    }
  });
  await Promise.all(parts);
  if (!done) throw new Error('Stopped before any fight finished.');
  const checks = rows.filter((x) => x.n).map(checkOf);
  const what = opts.maxRounds ? `kills within ${opts.maxRounds} rounds` : 'wins';
  checks.forEach((c) => {
    log(`  depth ${c.depth}${opts.itemsFollow ? ` (items ${c.itemDepth})` : ''}: ${(c.winRate * 100).toFixed(1)}% ± ${(c.se * 100).toFixed(1)}% ${what}${c.rounds != null ? `, ${c.rounds.toFixed(2)} rounds per kill` : ''}, ${(c.hpLeft * 100).toFixed(0)}% Health left`);
    if (c.bosses && checks.length > 1) log(`    bosses: ${c.bosses.map((x) => `${x.trait || x.depth} ${(x.winRate * 100).toFixed(0)}%`).join(', ')}`);
    if (c.bosses && checks.length === 1) c.bosses.forEach((b) => log(`    boss ${b.depth}${b.trait ? ' (' + b.trait + ')' : ''}: ${(b.winRate * 100).toFixed(0)}%${b.rounds != null ? `, ${b.rounds.toFixed(2)} rounds` : ''}, ${(b.hpLeft * 100).toFixed(0)}% Health left`));
  });
  const c0 = checks[0];
  const name = `${kit.name || 'Your build'} at item depth ${c0.itemDepth}`;
  const out = [{ name, slots: builds.get(c0.itemDepth).slots, pet: kit.pet || null, winRate: c0.winRate, rounds: c0.rounds, perOpponent: [{ n: c0.n, wins: Math.round(c0.winRate * c0.n), winRate: c0.winRate }] }];
  j.result = { mode: 'depth', checkOnly: true, itemDepth: c0.itemDepth, itemsFollow: !!opts.itemsFollow, checks, targetDepth: c0.depth, fightDepth: c0.fightDepth, bosses: checks.length === 1 ? c0.bosses : null,
    maxRounds: opts.maxRounds, kits: out, code: exportCode(name, out), genomes: null };
  log(`Done: ${checks.length} depth${checks.length > 1 ? 's' : ''}, ${done} fights (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

function exportCode(name, kits, mode) {
  const items = [];
  const kitOut = kits.map((k) => {
    const equipped = {};
    for (const [slot, item] of Object.entries(k.slots)) { equipped[slot] = items.length; items.push(item); }
    return { name: k.name, mastery: k.mastery || '', equipped, pet: k.pet || null, dungeon: k.rune ? { rune: k.rune, level: k.runeLevel || 1 } : null };
  });
  const payload = { v: 2, name, items, equipped: kitOut[0].equipped, pet: kitOut[0].pet };
  if (kits.length > 1) payload.lineup = { mode: ['dungeon', 'raid', 'map'].includes(mode) ? mode : 'pvp', kits: kitOut };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

// ---------- Hunt inventory ----------
// Every item of a code (a full-build code lists the whole bag, not only
// what is equipped), else the equipped items of a link / build JSON.
async function itemsFromCode(text) {
  const t = String(text || '').trim();
  let obj = null;
  try { obj = JSON.parse(t); } catch (e) { obj = b64json(t); }
  let list = [];
  if (obj && Array.isArray(obj.items)) list = obj.items.map((x) => (x && x.data ? x.data : x)).filter((x) => x && Array.isArray(x.affixes)).map((item) => ({ item }));
  if (!list.length) { const o = await parseOpponent(t); for (const k of o.kits) for (const [slot, item] of Object.entries(k.slots)) list.push({ item, slot }); }
  if (!list.length) throw new Error('No items found in that code.');
  return pool.one({ op: 'jbToHunt', items: list });
}
const STAT_IDS_OK = new Set(['health', 'spellPower', 'attackPower', 'armor', 'frostMastery', 'burnMastery', 'poisonMastery', 'lightningMastery', 'bleedMastery', 'shadowMastery', 'holyMastery', 'executeMastery', 'thornsMastery', 'vampireMastery', 'criticalRating', 'critDamage', 'dodgeRating', 'blockRating', 'lifeStealRating', 'attackSpeedRating', 'elementalResistRating']);
const GAME_SLOTS_OK = new Set(['helmet', 'shoulders', 'chest', 'bracers', 'gloves', 'ring1', 'ring2', 'necklace', 'waist', 'legs', 'boots', 'trinket1', 'trinket2', 'weapon', 'offhand']);
function cleanInventory(list) {
  return (list || []).slice(0, 600).map((x) => {
    if (!x || !GAME_SLOTS_OK.has(x.slot)) return null;
    const rarity = ['common', 'rare', 'epic', 'legendary', 'mythic'].includes(x.rarity) ? x.rarity : 'common';
    const stats = (x.stats || []).filter((s) => s && STAT_IDS_OK.has(s.id)).map((s) => ({ id: s.id, value: Math.max(0, Number(s.value) || 0) })).slice(0, 8);
    if (!stats.length) return null;
    return { slot: x.slot, mythic: rarity === 'mythic', rarity, name: String(x.name || 'Item').slice(0, 80), depth: Math.max(1, Math.floor(Number(x.depth) || 1)),
      q: Math.max(70, Math.min(105, Number(x.q) || 100)), stats, defense: Math.max(0, Number(x.defense) || 0),
      effectId: x.effectId ? String(x.effectId).slice(0, 40) : null, rfIdx: Number.isInteger(x.rfIdx) ? x.rfIdx : null };
  }).filter(Boolean);
}

// ---------- analysis ----------
// For a result build:
// - schools (Mastery and commitment, exact from the engine's numbers) and
//   effects (which do nothing here and what they miss);
// - values: how much the build loses without each effect and each affix
//   line (tune.js scan, measured on shared fights);
// - offense: damage by type and the main contributors;
// - survival: defensive stats, damage taken by type (the fights seen from
//   the opponent's side), healing / barrier against damage taken, Health
//   left, and when the build dies in the fights it loses.
async function analysisOf(pool, space, genome, target, extra) {
  extra = extra || {};
  const a = space.analyze(genome);
  const nameOf = {};
  for (const t of rules.templates) if (t.effectId) nameOf[t.effectId] = t.effectName || t.effectId;
  const isDepth = target.kind === 'depth';
  const runs = isDepth
    ? [pool.run({ op: 'depth', genome, depth: target.depth, depths: target.depths, custom: target.custom || null, scenarios: target.scenarios || null, maxRounds: target.maxRounds, n: 40, detail: true })]
    : target.opponents.map((opp) => pool.run({ op: 'eval', genome, opponent: opp, n: 30, detail: true }));
  const swapRuns = isDepth ? [] : target.opponents.map((opp) => pool.run({ op: 'eval', genome, opponent: opp, n: 20, detail: true, swap: true }));
  const [details, swapDetails, st] = await Promise.all([
    Promise.all(runs).then((rs) => rs.map((r) => r.detail).filter(Boolean)),
    Promise.all(swapRuns).then((rs) => rs.map((r) => r.detail).filter(Boolean)),
    pool.run({ op: 'stats', genome, pvp: !isDepth }),
  ]);
  const add = (list) => {
    const sum = { fights: 0, rounds: 0, damageDealt: 0, damageTaken: 0, totalHealing: 0, totalBarrier: 0, hpLeft: 0, losses: 0, lossRounds: 0, damage: {}, healing: {}, contributors: {} };
    for (const d of list) {
      for (const k of ['fights', 'rounds', 'damageDealt', 'damageTaken', 'totalHealing', 'totalBarrier', 'hpLeft', 'losses', 'lossRounds']) sum[k] += d[k] || 0;
      for (const f of ['damage', 'healing', 'contributors']) for (const [k, v] of Object.entries(d[f] || {})) sum[f][k] = (sum[f][k] || 0) + v;
    }
    return sum;
  };
  const sum = add(details), taken = add(swapDetails);
  const per = (v) => (sum.fights ? v / sum.fights : 0);
  const shares = (obj, fights) => {
    const tot = Object.values(obj).reduce((x, y) => x + y, 0) || 1;
    return Object.entries(obj).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]).map(([k, v]) => ({ k, share: v / tot, perFight: fights ? v / fights : 0 }));
  };
  // Values: from tuning, else a scan now; and every pet species compared.
  const tuner = new Tuner({ pool, space, target });
  const seed = 1 + Math.floor(Math.random() * 1e6);
  const [scan, pets] = await Promise.all([extra.scan ? extra.scan : tuner.scan(genome, seed), tuner.petComparison(genome, seed + 777)]);
  // Commitment from the engine's Mastery totals (formula in the Glossary).
  const budget = 14 * 25 * Math.max(1, (st.gearDepth || 10000) / 10);
  const schoolKey = { burn: 'fire' };
  const sustain = sum.damageTaken ? (sum.totalHealing + sum.totalBarrier) / sum.damageTaken : 0;
  const s = st.stats || {};
  return {
    schools: Object.entries(st.masteries || {}).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1])
      .map(([k, v]) => ({ school: schoolKey[k] || k, mastery: v, commitment: Math.min(1, v / budget), lines: a.schoolLines[schoolKey[k] || k] || 0 })),
    effects: a.effects.map((e) => ({ name: nameOf[e.id] || e.id, school: e.school, missing: e.missing, offSchool: a.offSchool.includes(e.id) })),
    values: {
      effects: scan.effects.slice().sort((x, y) => y.value - x.value),
      lines: scan.lines.map((l) => ({ slot: l.slot, idx: l.idx, affix: l.affix, value: l.value, se: l.se })),
      stats: (scan.stats || []).slice().sort((x, y) => y.value - x.value),
    },
    changes: extra.changes || [],
    pet: scan.pet ? Object.assign({ name: tuner.petName(scan.pet.speciesId) }, scan.pet) : null,
    pets,
    fights: sum.fights, rounds: per(sum.rounds), damageDealt: per(sum.damageDealt),
    damage: shares(sum.damage, sum.fights), contributors: shares(sum.contributors, sum.fights).slice(0, 8),
    survival: {
      health: s.health, defense: s.defense, armor: s.armor, resist: s.elementalResist, dodge: s.dodgeChance, block: s.blockChance, lifeSteal: s.lifeSteal,
      damageTaken: per(sum.damageTaken), healing: per(sum.totalHealing), barrier: per(sum.totalBarrier), sustain,
      hpLeft: sum.fights ? sum.hpLeft / sum.fights : 0, losses: sum.losses, lossRounds: sum.losses ? sum.lossRounds / sum.losses : null,
      takenBy: shares(taken.damage, taken.fights), healingBy: shares(sum.healing, sum.fights),
    },
  };
}

// ---------- job ----------
// ---------- history ----------
// Every finished result is kept in results/ (not in git): the page lists
// them and can load one back (to look at, copy, rerun a kit or continue).
// (OPTIMIZER_RESULTS_DIR: elsewhere - the desktop app keeps them in its user folder)
const HISTORY_DIR = process.env.OPTIMIZER_RESULTS_DIR || path.join(__dirname, 'results');
// Checkpoint of each search that is running: what it has found so far, so
// a search cut short (window closed, computer off) can be resumed after a
// restart from where it was. Written every 30 s and when the process is
// told to stop; removed when the search ends (its result goes to History).
// (_checkpoint.json: the one file of the versions with one search at a time)
const CKPT_OLD = '_checkpoint.json';
const ckptName = (id) => `_checkpoint-${String(id).replace(/[^\w-]/g, '')}.json`;
function checkpointOf(j) {
  const c = j.ckpt || {};
  const mode = j.opts.mode;
  let cont = null;
  if (mode === 'dungeon' && (c.party || c.cleared)) cont = { party: c.party || c.cleared.party };
  else if (mode === 'hunt' && !j.opts.onlyLegendary && c.build) cont = { build: c.build };
  // (a lineup: its kits as it has taken them - a candidate still being
  // searched could share an archetype with another kit)
  else if (mode === 'lineup') { const ks = j.kitsRef && j.kitsRef.get ? j.kitsRef.get() : []; if (ks.length === 3) cont = { genomes: ks }; }
  else if (mode === 'raidwar' || mode === 'map') { if (c.team) cont = { genomes: c.team }; }
  else if (mode !== 'lineup' && c.best) cont = { genomes: [c.best] };
  return { date: new Date().toISOString(), started: new Date(j.started).toISOString(), mode, name: j.opts.opponent ? j.opts.opponent.name : '',
    fights: j.progress ? j.progress.fights || 0 : 0, budget: j.opts.budget, owner: j.owner || null, opts: Object.assign({}, j.opts, { cont: null, owner: undefined, restore: null, skipSearch: false, resumed: null, sweepDone: null, allDone: null },
      // Dungeons: resume at the level it had got to
      mode === 'dungeon' && c.level ? { dungeonLevel: c.level } : {}), cont, log: j.log.slice(-60),
    // Exact resume (1v1, Depth push, Hunt from the catalog): the search as
    // it was, or - once it is over - the build it found (cleaning and
    // tuning then run again on it).
    // A Depth school sweep: the schools searched so far (it goes on with
    // the rest, then the full search from the best three).
    exact: c.allDone ? { phase: 'all', done: c.allDone.filter((x) => !x.partial) } : j.searchDone ? { phase: 'after', genome: j.searchDone } : (j.stateRef && j.stateRef.get ? { phase: 'search', search: j.stateRef.get() } : c.sweep && c.sweep.length ? { phase: 'sweep', found: c.sweep } : null) };
}
function writeCheckpoint(j) {
  if (!j || !j.running) return;
  try { fs.mkdirSync(HISTORY_DIR, { recursive: true }); fs.writeFileSync(path.join(HISTORY_DIR, ckptName(j.id)), JSON.stringify(checkpointOf(j))); } catch (e) { console.error('checkpoint:', e.message); }
}
// ck: the checkpoint's name as listCheckpoints gives it
const ckptPath = (ck) => path.join(HISTORY_DIR, ck === 'legacy' ? CKPT_OLD : ckptName(ck));
function readCheckpoint(ck) { try { return JSON.parse(fs.readFileSync(ckptPath(ck), 'utf8')); } catch (e) { return null; } }
function dropCheckpoint(ck) { try { fs.unlinkSync(ckptPath(ck)); } catch (e) { /* none */ } if (syncer && ck !== 'legacy') syncer.dropped(ck); }
// The checkpoints of searches cut short (not of the ones running now).
function listCheckpoints() {
  let files = [];
  try { files = fs.readdirSync(HISTORY_DIR).filter((f) => f === CKPT_OLD || /^_checkpoint-[\w-]+\.json$/.test(f)); } catch (e) { return []; }
  return files.map((f) => {
    const ck = f === CKPT_OLD ? 'legacy' : f.slice('_checkpoint-'.length, -5);
    if (jobs.has(ck) && jobs.get(ck).running) return null;
    const c = readCheckpoint(ck);
    return c ? { ck, c } : null;
  }).filter(Boolean).sort((a, b) => String(b.c.date).localeCompare(String(a.c.date)));
}
// "about 3.2 runs a clear" - how many runs a full clear takes on average.
function runsPerClear(rate) {
  if (!(rate > 0)) return 'no clear';
  const x = 1 / rate;
  return `about ${x < 10 ? x.toFixed(1).replace(/\.0$/, '') : Math.round(x)} run${x < 1.05 ? '' : 's'} a clear`;
}
// Hunt damage as a whole number: 12,345,678,901.
const dmgN = (v) => Math.round(Number(v) || 0).toLocaleString('en-US');
function headlineOf(r) {
  if (r.mode === 'league') return `${r.name} tops the league of ${r.size}: ${(r.score * 100).toFixed(1)}% of its 3v3 fights won`;
  if (r.mode === 'lineup' && r.targetSeries != null) return `series ${(r.series * 100).toFixed(1)}% (target ${Math.round(r.targetSeries * 100)}%${r.targetUntil ? (r.reached ? ', reached' : ', stopped before') : ''})`;
  if (r.untilScore != null) return `${r.mode === 'lineup' ? 'series' : 'win rate'} ${(scoreOfArena(r) * 100).toFixed(1)}% (until ${Math.round(r.untilScore * 100)}%: ${r.reached ? `reached in round ${r.untilRounds}` : `stopped after ${r.untilRounds} round(s)`})`;
  if (r.mode === 'lineup') return `${r.checkOnly ? `check of ${r.mineName || 'my lineup'}: ` : ''}series ${(r.series * 100).toFixed(1)}%${r.se != null ? ` ± ${(r.se * 100).toFixed(1)}` : ''}`;
  if (r.mode === 'hunt') return `${dmgN(r.damage)} damage in 10 rounds${r.steadyScored && r.steady ? ` (${dmgN(r.steady)} round by round)` : ''}`;
  if (r.mode === 'map') return `Map: kills at +${r.level} ${(r.killShare * 100).toFixed(0)}% of tries (${r.bosses.length} target${r.bosses.length === 1 ? '' : 's'})${r.maxPlus != null ? `, highest kill +${r.maxPlus}` : ''}`;
  if (r.mode === 'arena3') return `${r.checkOnly ? `3v3 check of ${r.mineName || 'my lineup'}: ` : 'Lineup 3v3: '}${(r.winRate * 100).toFixed(1)}% wins, ${(r.sweepShare * 100).toFixed(0)}% of them 3:0`;
  if (r.mode === 'raidwar' && r.solo) return `Raid Wars ${({ tank: 'Tank', heal: 'Healer', dps: 'Damage' })[r.solo]} build: ${r.soloText}`;
  if (r.mode === 'raidwar') return `Raid Wars: kills at +${r.level} ${(r.killShare * 100).toFixed(0)}% of tries (${r.bosses.length} boss${r.bosses.length === 1 ? '' : 'es'})${r.maxPlus != null ? `, highest kill +${r.maxPlus}` : ''}`;
  if (r.mode === 'dungeon') {
    const dg = DG_CODE[r.dungeonId] ? DG_CODE[r.dungeonId] + ' ' : '';
    // (any clear: a party that won the level now and then, below a third of its runs)
    if (r.anyClear) return `${dg}level ${r.level}: any clear - ${Math.round(r.clearRate * r.n)} of ${r.n} runs, ${runsPerClear(r.clearRate)} (saved during the search)`;
    return `${dg}${r.checkOnly ? 'party run, ' : ''}level ${r.level}: ${(r.clearRate * 100).toFixed(0)}% clears${r.clearRate > 0 && r.clearRate < 0.995 ? ` (${runsPerClear(r.clearRate)})` : ''}, ${r.chambers.toFixed(1)} chambers${r.interim ? ' (saved during the search)' : ''}`;
  }
  const k = r.kits[0];
  if (r.allSchools) return `All schools builds at depth ${r.targetDepth} (${r.kits.length}): best ${k ? `${k.school} ${(k.winRate * 100).toFixed(1)}%` : '-'}`;
  return `${(k.winRate * 100).toFixed(1)}% ${r.mode === 'depth' ? `at depth ${r.targetDepth}` : 'wins'}`;
}
// interim: a record saved during the search (a Dungeons level cleared);
// the job's own record is still written when it ends.
// ---------- report: a search as text, to paste into a chat ----------
const GEN_LINE = / · (generation|round) \d+ · \d+ fights/;
let CODE_VERSION = null;
try { CODE_VERSION = require('child_process').execSync('git log -1 --format="%h %cd" --date=format:"%Y-%m-%d %H:%M"', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (e) { /* not a git checkout */ }
function keptLog(j) { return (j.logKeep && j.logKeep.length ? j.logKeep : (j.log || []).filter((l) => !GEN_LINE.test(l))); }
const pctR = (x) => (x == null ? '-' : `${(100 * x).toFixed(1)}%`);
function itemLine(slot, it) {
  if (!it) return `    ${slot}: -`;
  const aff = (it.affixes || []).map((a, i) => `${a}${(it.affixValues || [])[i] != null && (it.affixValues || [])[i] !== '' ? ' ' + it.affixValues[i] : ''}`).join(', ');
  return `    ${slot}: ${it.rarity || ''} ${it.name || ''}${it.effectName ? ' [' + it.effectName + ']' : ''}${it.reforgedAffixIndex != null ? ' (reforged ' + ((it.affixes || [])[it.reforgedAffixIndex] || '?') + ')' : ''} - ${aff}`;
}
// How close each kit is to the opponent's: the effects it shares with the
// kit of theirs it shares the most with (Legendary, Mythic and the pet's).
function effectsOfKit(k) {
  const out = Object.values((k && k.slots) || {}).map((it) => String((it && it.effectName) || '').toUpperCase()).filter(Boolean);
  const c = k && k.pet && k.pet.carryItem && k.pet.carryItem.effectName;
  if (c) out.push(String(c).toUpperCase());
  return out;
}
function markLikeness(kits, theirs) {
  for (const k of kits || []) {
    const mine = effectsOfKit(k);
    let best = null;
    for (const t of theirs || []) { const te = new Set(effectsOfKit(t)); const n = mine.filter((e) => te.has(e)).length; if (!best || n > best.n) best = { n, of: mine.length, name: t.name || 'their kit' }; }
    if (best) k.like = best;
  }
  return kits;
}
function kitLines(k) {
  const out = [`  ${k.name || 'Kit'}${k.mastery ? ' · ' + k.mastery : k.schools && k.schools.length ? ' · ' + k.schools.join(' ').toUpperCase() : ''}${k.like ? ` · ${k.like.n} of its ${k.like.of} effects are also in ${k.like.name}` : ''}${k.rune ? ' · rune ' + k.rune + (k.runeLevel ? ' ' + k.runeLevel : '') : ''}${k.winRate != null ? ' · win ' + pctR(k.winRate) : ''}`];
  for (const [slot, it] of Object.entries(k.slots || {})) out.push(itemLine(slot, it));
  if (k.pet) out.push(`    pet: ${k.pet.speciesId || '?'} ${k.pet.rarity || ''} ${k.pet.level || ''}${k.pet.carryItem ? ' carries ' + (k.pet.carryItem.name || '') + ' [' + (k.pet.carryItem.effectName || '') + ']' : ''}`);
  return out;
}
function reportText(j) {
  const o = j.opts || {}, r = j.result, L = [];
  const dur = ((j.finished || Date.now()) - j.started) / 1000;
  L.push(`Just Build optimizer report - ${titleOf(o)}`);
  L.push(`Version: ${CODE_VERSION || 'unknown'} · started ${new Date(j.started).toLocaleString()} · ${j.running ? 'running' : 'finished'} after ${Math.floor(dur / 3600)}h ${Math.floor(dur / 60) % 60}m · fights ${(j.progress && j.progress.fights != null ? j.progress.fights : j.fights || '?').toLocaleString ? (j.progress && j.progress.fights != null ? j.progress.fights : j.fights || 0).toLocaleString('en-US') : '?'}`);
  const pick = ['mode', 'budget', 'counter', 'useLibrary', 'quality', 'depth', 'allowEpic', 'allowReforge', 'moreReforge', 'allowMythic', 'variants', 'noVariants', 'forged', 'usePet', 'petRarity', 'petLevel', 'petOwned', 'tune', 'freeSchools', 'together', 'noCopies', 'minKit', 'tries', 'ladder', 'ladderRounds', 'mainSchool', 'petFamily', 'regions', 'enemy', 'avoidSchools', 'targetDepth', 'wDamage', 'wSurv', 'bosses', 'maxRounds', 'targetSeries', 'targetUntil', 'untilScore', 'lineupCheck', 'dungeonId', 'dungeonLevel', 'untilLevel', 'climb', 'runeLevel', 'leagueSize', 'seasons', 'perPairing'];
  // (only the settings of its mode)
  const ONLY = { depth: ['targetDepth', 'wDamage', 'wSurv', 'wActions', 'bosses', 'maxRounds', 'mainSchool', 'petFamily', 'regions', 'enemy'], dungeon: ['dungeonId', 'dungeonLevel', 'untilLevel', 'climb', 'runeLevel'], lineup: ['counter', 'freeSchools', 'together', 'noCopies', 'minKit', 'ladder', 'ladderRounds', 'targetSeries', 'targetUntil', 'lineupCheck'], league: ['leagueSize', 'seasons', 'perPairing'] };
  const other = new Set(Object.entries(ONLY).filter(([m]) => m !== o.mode).flatMap(([, ks]) => ks).filter((k) => !(ONLY[o.mode] || []).includes(k)));
  L.push('Settings: ' + pick.filter((k) => !other.has(k) && !(k === 'ladderRounds' && !o.ladder) && o[k] != null && o[k] !== false && !(Array.isArray(o[k]) && !o[k].length)).map((k) => `${k}=${Array.isArray(o[k]) ? o[k].join('/') : o[k]}`).join(', '));
  if (o.opponent) L.push(`Opponent: ${o.opponent.name} - ${(o.opponent.kits || []).map((k) => k.name).join(' | ')}`);
  if (o.mine) L.push(`My lineup: ${o.mine.name}`);
  if (j.error) L.push(`Error: ${j.error}`);
  if (r) {
    L.push('', `RESULT: ${headlineOf(r)}`);
    if (r.mode === 'lineup' && r.matrix) {
      L.push(`Matrix (rows: my kits, columns: theirs):`);
      L.push(['', ...(r.opponentKits || [])].join('\t'));
      r.matrix.forEach((row, i) => L.push([`Kit ${i + 1} ${(r.kits[i] && (r.kits[i].mastery || (r.kits[i].schools || []).join(' ').toUpperCase())) || ''}`, ...row.map(pctR)].join('\t')));
    }
    if (r.counterTable) {
      L.push('Who beats their kits (each school built against each of their kits alone):');
      L.push(['', ...r.counterTable.targets].join('\t'));
      r.counterTable.schools.forEach((sc, i) => L.push([sc, ...(r.counterTable.rows[i] || []).map(pctR)].join('\t')));
    }
    if (r.mode === 'league' && r.table) {
      L.push('Table:');
      r.table.forEach((x) => L.push(`  ${x.rank}. ${x.name}${x.yours ? ' (yours)' : ''}: ${pctR(x.score)} average series${x.loaded != null && !x.yours ? `, ${pctR(x.loaded)} against the loaded` : ''}, won ${x.wins} of ${x.played} - ${(x.kits || []).map((k) => k.mastery || '-').join(' / ')} - ${x.origin || ''}`));
    }
    if (r.mode === 'dungeon') L.push(`Level ${r.level}: ${r.anyClear ? 'any clear - ' : ''}clears ${pctR(r.clearRate)} (${runsPerClear(r.clearRate)}), chambers ${r.chambers != null ? r.chambers.toFixed(2) : '-'}, chambers won when reached: ${(r.encWins || []).map((e) => (e.n ? Math.round(100 * e.wins / e.n) + '%' : '-')).join(' ')}`);
    L.push('', 'Kits:');
    for (const k of (r.mode === 'league' && r.table ? r.table[0].kits : r.kits) || []) L.push(...kitLines(k));
    if (r.code) L.push('', 'Code (Just Build: menu -> Import -> From Just Build):', r.code);
  }
  const lines = keptLog(j);
  L.push('', `Log (${lines.length > 1500 ? 'the last 1500 of ' : ''}${lines.length} lines, generation-by-generation lines left out):`);
  L.push(...lines.slice(-1500));
  return L.join('\n');
}

function saveHistory(j, interim) {
  try {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
    const id = new Date(j.started).toISOString().replace(/[:.]/g, '-') + (interim ? (j.result.anyClear ? '-A' : '-L') + j.result.level : '');
    const opp = j.opts.opponent;
    const rec = { id, date: new Date(j.started).toISOString(), owner: j.owner || null, ownerName: (j.opts && j.opts.ownerName) || null, mode: j.result.mode, name: opp ? opp.name : '', headline: headlineOf(j.result),
      kits: j.result.kits.map((k) => k.mastery || k.name), opts: j.opts, result: j.result, log: j.log.slice(-60),
      // (for its report: what happened, the generation lines left out, and how long and how many fights)
      logKeep: keptLog(j).slice(-1500), finished: j.finished || Date.now(), fights: j.progress && j.progress.fights != null ? j.progress.fights : null };
    fs.writeFileSync(path.join(HISTORY_DIR, id + '.json'), JSON.stringify(rec));
    if (!interim) j.historyId = id;
    syncSoon();
  } catch (e) { console.error('history:', e.message); }
}
// Saved runs (Save in History): their ids, kept on top of the list and
// never pushed out of it by newer runs.
const SAVED_FILE = path.join(HISTORY_DIR, '_saved.json');
function savedIds() { try { return JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8')).filter((x) => typeof x === 'string'); } catch (e) { return []; } }
function setSaved(id, on) {
  const ids = savedIds().filter((x) => x !== id);
  if (on) ids.unshift(id);
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  fs.writeFileSync(SAVED_FILE, JSON.stringify(ids));
}
function readHistory(id) {
  let r;
  try { r = JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, String(id).replace(/[^\w-]/g, '') + '.json'), 'utf8')); } catch (e) { return null; }
  return upgradeCode(r);
}
// Older Raid Wars / Map records: their code made again from their kits as
// the lineup Just Build reads now (Raid Wars: mode 'raid', 5 kits; Map:
// mode 'map', all 3 builds) - they were Arena lineups before.
function upgradeCode(r) {
  const res = r && r.result;
  if (!res || !Array.isArray(res.kits) || !res.kits.length || !res.kits.every((k) => k && k.slots)) return r;
  if (res.mode === 'map') res.code = exportCode('Map team', res.kits, 'map');
  else if (res.mode === 'raidwar') res.code = exportCode('Raid Wars team', res.kits, 'raid');
  return r;
}
// The Library: records moved out of History (Send to library) - kept
// for good on their own tab and, with History, where searches take their
// start kits and parties from (kitLibrary / partyLibrary). The record
// carries the mark itself (library: true, so it travels with sync);
// _library.json lists the ids, so they need not be looked for.
const LIB_FILE = path.join(HISTORY_DIR, '_library.json');
function libraryIds() { try { return JSON.parse(fs.readFileSync(LIB_FILE, 'utf8')).filter((x) => typeof x === 'string'); } catch (e) { return []; } }
function listLibrary(id, on) {
  const ids = libraryIds().filter((x) => x !== id);
  if (on) ids.unshift(id);
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  fs.writeFileSync(LIB_FILE, JSON.stringify(ids));
}
function setLibrary(id, on) {
  id = String(id).replace(/[^\w-]/g, '');
  const rec = readHistory(id);
  if (!rec || !rec.id) return false;
  if (!!rec.library !== !!on) {
    if (on) rec.library = true; else delete rec.library;
    fs.writeFileSync(path.join(HISTORY_DIR, id + '.json'), JSON.stringify(rec));
    histCache.delete(id);
  }
  listLibrary(id, !!on);
  syncSoon();
  return true;
}
// A record removed from History for good (the page's Delete): its file,
// its place among the saved ones and, with sync on, on the other
// computers too (sync.js keeps the id until the site has it).
function deleteHistory(id) {
  id = String(id).replace(/[^\w-]/g, '');
  if (!id || id.startsWith('_')) return false;
  try { fs.unlinkSync(path.join(HISTORY_DIR, id + '.json')); } catch (e) { return false; }
  histCache.delete(id);
  if (savedIds().includes(id)) setSaved(id, false);
  if (libraryIds().includes(id)) listLibrary(id, false);
  // (opened in a tab: closed with it)
  for (const [jid, x] of jobs) if (!x.running && x.historyId === id) jobs.delete(jid);
  if (syncer) syncer.historyDeleted(id);
  return true;
}
// The records the page lists that are not saved: the newest 100.
function recentHistoryIds() {
  try { return fs.readdirSync(HISTORY_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort().reverse().slice(0, 100).map((f) => f.slice(0, -5)); } catch (e) { return []; }
}
// ---------- the item Bank (Hunt's backpacks) ----------
// Through the site the page keeps it on the site (one per account, see
// server/routes/optimizer-bank.js); opened on this computer, here.
const bankStore = bankApi.fileStore(path.join(HISTORY_DIR, '_bank.json'));
// The unique effects for the Bank's item cards: their name and text (the
// wiki's game data), the variant effects by the optimizer's own names.
let effectInfo = null;
function effectsForCards() {
  if (effectInfo) return effectInfo;
  const out = {};
  try {
    const d = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'wiki', 'seed', 'data.json'), 'utf8'));
    for (const it of d.items || []) if (it.effect && it.effect.id) out[it.effect.id] = { name: it.effect.name, text: it.effect.text, school: it.school || null };
  } catch (e) { /* no wiki data: names only */ }
  if (rules) for (const t of rules.templates) if (t.effectId && !out[t.effectId]) out[t.effectId] = { name: t.effectName || t.effectId, text: '' };
  if (rules) effectInfo = out;
  return out;
}
// ---------- History / checkpoints shared with the other computers ----------
// (sync.js; on with --share <site> and OPTIMIZER_KEY)
let syncer = null, syncTimer = null;
function syncSoon() {
  if (!syncer || !syncer.on) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncer.run(), 5000);
}
function startSync() {
  syncer = createSync({ site: SHARE, key: SHARE_KEY, dir: HISTORY_DIR, node: NODE, nodeName: os.hostname(), savedIds, setSavedLocal: setSaved,
    isRunning: (id) => jobs.has(id) && jobs.get(id).running, recentIds: recentHistoryIds, log: (m) => console.log(m),
    // (a record brought down: in the Library or not, as it says itself)
    libraryIds, onRecord: (id, rec) => { histCache.delete(id); if (!!(rec && rec.library) !== libraryIds().includes(id)) listLibrary(id, !!(rec && rec.library)); } });
  if (!syncer.on) return;
  setTimeout(() => syncer.run(), 10000);
  setInterval(() => syncer.run(), 3 * 60 * 1000);
}
// see: null = everything (here on this computer, or an admin); else the
// records that user started and no others.
// (a record's line of the list, read once per file change: the records
// carry their logs, and the page lists up to HIST_LIST of them)
const HIST_LIST = 600;
const histCache = new Map(); // id -> { mtime, row }
function histRow(id) {
  let mtime = 0;
  try { mtime = fs.statSync(path.join(HISTORY_DIR, id + '.json')).mtimeMs; } catch (e) { histCache.delete(id); return null; }
  const hit = histCache.get(id);
  if (hit && hit.mtime === mtime) return hit.row;
  const r = readHistory(id);
  const res = (r && r.result) || {};
  const row = !r || !r.id ? null : { id: r.id, date: r.date, owner: r.owner || null, ownerName: r.ownerName || null, mode: r.mode, name: r.name, 
    // (Hunt: written again from the result - older records have it as 12.35e9)
    headline: r.mode === 'hunt' && res.damage != null ? headlineOf(res) : r.headline, kits: r.kits, budget: r.opts && r.opts.budget,
    fights: r.fights != null ? r.fights : null, took: r.finished && r.date ? Math.max(0, r.finished - Date.parse(r.date)) : null, hasCode: !!res.code,
    // (Dungeons: the level, and what kind of record - the search's own, a level cleared on the way, an any clear)
    school: (r.opts && r.opts.mainSchool) || undefined, level: r.mode === 'dungeon' ? res.level : undefined, kind: res.anyClear ? 'any' : res.interim ? 'level' : undefined };
  histCache.set(id, { mtime, row });
  return row;
}
function listHistory(see) {
  try {
    // (files starting with _ are the checkpoint and the saved list)
    const files = fs.readdirSync(HISTORY_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort().reverse();
    const saved = savedIds(), lib = libraryIds();
    const ids = new Set(files.slice(0, HIST_LIST).map((f) => f.slice(0, -5)).concat(saved, lib));
    return [...ids].map((id) => {
      const r = histRow(id);
      if (!r) return null;
      if (see != null && (r.owner || null) !== see) return null;
      return Object.assign({}, r, { owner: see == null ? r.owner : undefined, ownerName: see == null ? r.ownerName : undefined, saved: saved.includes(r.id), lib: lib.includes(r.id) });
    }).filter(Boolean).sort((a, b) => (b.saved - a.saved) || (b.saved ? saved.indexOf(a.id) - saved.indexOf(b.id) : String(b.date).localeCompare(String(a.date))));
  } catch (e) { return []; }
}

// ---------- one fight with its full log ----------
// An engine with the combat log on (the search engines run without it) in
// its own worker thread, started on first use: the game bundle installs
// browser globals (window, React Native polyfills) wherever it boots, and
// a fight there would hold up this server.
let fightPool = null;
async function showFight(job, body) {
  if (!job || !job.result) throw new Error('No result to show a fight from.');
  const kit = job.result.kits[Math.floor(Number(body.kit)) || 0];
  if (!kit) throw new Error('No such kit.');
  if (!fightPool) { fightPool = new Pool(1, { fullLog: true }); await fightPool.start(); }
  if (job.result.mode === 'depth') return fightPool.run({ op: 'fight', req: { mode: 'depth', slots: kit.slots, pet: kit.pet, depth: job.result.scen0 ? job.result.scen0.depth : job.result.fightDepth || job.result.targetDepth, custom: (job.result.scen0 ? job.result.scen0.custom : job.opts && job.opts.custom) || undefined } });
  const kits = job.opts.opponent.kits;
  const idx = job.result.mode === '1v1' ? (job.opts.kitIndex != null ? job.opts.kitIndex : 0) : Math.floor(Number(body.opp)) || 0;
  const o = kits[idx] || kits[0];
  return fightPool.run({ op: 'fight', req: { mode: 'pvp', slots: kit.slots, pet: kit.pet, opponent: { slots: o.slots, pet: o.pet, name: o.name } } });
}

// A search on its share of the engines (engines: how many it starts with).
// live: what the page draws while it runs - the best so far generation by
// generation, a check's depths as they finish, the Dungeons levels.
function startJob(opts, engines, id) {
  const j = { id: id || newId(), running: true, stopFlag: false, log: [], progress: null, result: null, error: null, started: Date.now(), opts, owner: opts.owner || null, ckpt: { kits: [] }, stateRef: {}, kitsRef: {},
    engines: 1, own: 1, live: { series: [], checks: null, levels: [], dungeon: null, party: null } };
  jobs.set(j.id, j);
  j.own = Math.max(1, Math.floor(engines) || 1);
  setShare(j, j.own);
  trimFinished();
  runJob(j).catch((e) => console.error('search:', e.message)).finally(() => { pool.dropShare(j.id); rebalance(); });
  return j;
}
// (points kept for the live chart: every other one dropped past 600)
function pushLive(list, pt) {
  list.push(pt);
  if (list.length > 600) { const keep = list.filter((x, i) => i % 2 === 0 || i === list.length - 1); list.length = 0; list.push(...keep); }
}

async function runJob(j) {
  const opts = j.opts;
  // (this search's view of the engines: its jobs count against its share)
  const pool = sharedPool.view(j.id);
  const ckptTimer = setInterval(() => writeCheckpoint(j), 30000);
  // (the lines that say what happened - not the generation-by-generation
  // ones - are also kept apart, so a long run's report has all of them)
  const log = (s) => {
    const line = `${new Date().toLocaleTimeString()}  ${s}`;
    j.log.push(line); if (j.log.length > 3000) j.log.shift();
    if (!GEN_LINE.test(s)) { (j.logKeep || (j.logKeep = [])).push(line); if (j.logKeep.length > 4000) j.logKeep.shift(); }
  };
  if (opts.resumed) log(`Resumed the search started ${new Date(opts.resumed.from).toLocaleString()} (${opts.resumed.fights} fights done then): ${opts.restore ? `exactly where it was (generation ${opts.restore.gen}, ${opts.restore.fights} of ${opts.restore.budget} fights)` : opts.skipSearch ? 'its search was over - cleaning and tuning the build it found' : opts.cont ? `from its best so far, ${opts.budget} fights left` : `from the start (nothing to start from was saved yet), ${opts.budget} fights`}`);
  try {
    const makeSpace = (mainSchool) => new Space(rules, {
      depth: opts.depth, quality: opts.quality, allowEpic: opts.allowEpic, allowReforge: opts.allowReforge, moreReforge: !!opts.moreReforge, allowMythic: opts.allowMythic, variants: opts.variants, noVariants: opts.noVariants, forged: opts.forged, mainSchool,
      epicShare: opts.epicShare, usePet: opts.usePet, petRarity: opts.petRarity, petLevel: opts.petLevel, petOwned: opts.petOwned, excludeSchools: opts.avoidSchools,
      // (Depth push, Pet family: only that family's species)
      pets: opts.petFamily ? rules.pets.filter((p) => p.familyId === opts.petFamily).map((p) => p.id) : null,
      // (the Arena core lines: not for Depth push)
      core: opts.mode !== 'depth' && opts.mode !== 'raidwar' && opts.mode !== 'map',
      // (Arena: no Armor lines; lines at a cap trimmed in Arena and Dungeons)
      arena: ['1v1', 'lineup', 'league', 'arena3'].includes(opts.mode), trim: ['1v1', 'lineup', 'league', 'dungeon', 'arena3'].includes(opts.mode),
      // (New builds only: at most maxShared effects in common with any one of their kits)
      unlike: opts.noCopies && ['1v1', 'lineup', 'league'].includes(opts.mode) && opts.opponent && opts.opponent.kits ? { max: opts.maxShared, kits: opts.opponent.kits.map(effectsOfKit) } : null,
    });
    // (the school sweeps skip the schools to avoid)
    makeSpace.excluded = opts.avoidSchools || [];
    const space = makeSpace(opts.mode === 'depth' ? opts.mainSchool : null);
    log(`Legendary variants: ${opts.variants === false ? 'off' : opts.noVariants && opts.noVariants.length ? `on, without ${opts.noVariants.map((id) => (rules.variants.find((v) => v.id === id) || { name: id }).name).join(', ')}` : 'on'}${opts.forged ? ' · Forged: every normal Legendary Forged (95%+ Quality, effect +15%)' : ''}`);
    if (opts.avoidSchools && opts.avoidSchools.length) log(`Schools avoided: ${opts.avoidSchools.join(', ')} (no effect or Mastery of theirs where another item fits)`);
    const shouldStop = () => j.stopFlag;
    // Lineup: fights of the kits already done count toward the total.
    let doneFights = 0, lastKit = 1, lastFights = 0;
    // The archetype (identity schools, as Just Build names a kit) of the
    // build being worked on, shown with its kit in the progress and the log.
    const archCache = new Map();
    const archOf = (genome) => {
      if (!genome) return Promise.resolve('');
      const k = JSON.stringify(genome);
      if (!archCache.has(k)) {
        if (archCache.size > 2000) archCache.clear();
        archCache.set(k, pool.one({ op: 'schools', genome }).then((sc) => sc.map((x) => x.toUpperCase()).join(' ') || 'no school').catch(() => ''));
      }
      return archCache.get(k);
    };
    const withArch = (label, a) => `${label || 'Build'}${a ? ' · ' + a : ''}`;
    // (Until X%: the fights of the rounds before, and the round in the label)
    const base0 = opts.untilScore ? j.untilFightsBase || 0 : 0;
    const onProgress = (p) => {
      if (opts.untilScore && p.label != null) p = Object.assign({}, p, { label: `Round ${opts.untilRound || 1} · ${p.label}` });
      // What a resume starts from: the best so far (per kit in a lineup,
      // the party in Dungeons).
      if (p.party) { j.ckpt.party = p.party; if (p.level) j.ckpt.level = p.level; }
      else if (p.best) {
        const km = /kit (\d)/i.exec(p.label || '');
        if (opts.mode === 'lineup') { if (km) j.ckpt.kits[Number(km[1]) - 1] = p.best; }
        else j.ckpt.best = p.best;
      }
      // (Raid Wars / Map / Dungeons / Arena 3v3: raidwar.js and dungeon.js report the
      // fights or runs of the whole search so far, kit by kit - nothing to
      // add up; added up, the count read several times the fights fought)
      if (p.kit && p.kit !== lastKit) { if (!['raidwar', 'map', 'dungeon', 'arena3'].includes(opts.mode)) doneFights += lastFights; lastKit = p.kit; }
      lastFights = p.fights;
      if (!p.tuning) pushLive(j.live.series, { t: Date.now() - j.started, fights: base0 + doneFights + p.fights, gen: p.gen, label: p.label || '', kit: p.kit || null, tuning: !!p.tuning,
        winRate: p.winRate != null ? p.winRate : null, rounds: p.rounds != null ? p.rounds : null, damage: p.damage != null ? p.damage : null, series: p.series != null ? p.series : null, level: p.level || null });
      const prev = j.progress && j.progress.label === p.label ? j.progress.archetype : null;
      // (Raid Wars / Map: the boss level fought now, against the start)
      const lvlOf = (q) => {
        if (q.plus == null || (opts.mode !== 'raidwar' && opts.mode !== 'map')) return null;
        const d = q.plus - (q.startPlus || 0);
        let now, start;
        if (opts.mode === 'map') {
          const t = opts.mapTargets || [];
          if (t.length && t.every((x) => x.type !== 'reach')) { now = `Lv ${opts.mapLevel + q.plus}`; start = `Lv ${opts.mapLevel + (q.startPlus || 0)}`; }
          else if (t.length && t.every((x) => x.type === 'reach')) { now = `Reach ${opts.mapReach + q.plus}`; start = `Reach ${opts.mapReach + (q.startPlus || 0)}`; }
          else { now = `+${q.plus}`; start = `+${q.startPlus || 0}`; }
        } else {
          const lv = [...new Set(((RW_INFO && RW_INFO.bosses) || []).filter((x) => (opts.rwBosses || []).includes(x.key)).map((x) => x.level))];
          if (lv.length === 1) { now = `Lv ${lv[0] + q.plus} (+${q.plus})`; start = `Lv ${lv[0] + (q.startPlus || 0)}`; }
          else { now = `+${q.plus}`; start = `+${q.startPlus || 0}`; }
        }
        return `${now} · start ${start}${d > 0 ? ` (+${d})` : ''}`;
      };
      j.progress = { lvl: lvlOf(p), label: p.label, kit: p.kit || null, gen: p.gen, fights: base0 + doneFights + p.fights, budget: opts.allSchools ? opts.budget * opts.allSchools.length : opts.mode === 'dungeon' && opts.untilLevel ? (opts.runCap || null) : opts.targetUntil || opts.untilScore || opts.rwUntilPlus != null ? (opts.fightCap || null) : opts.budget, winRate: p.winRate, n: p.n, rounds: p.rounds, series: p.series, tuning: !!p.tuning, archetype: prev };
      const prog = j.progress;
      const arch = archOf(p.best);
      arch.then((a) => { if (a) prog.archetype = a; });
      if (p.tuning) { arch.then((a) => log(`${withArch(p.label, a)} · round ${p.gen} · ${p.fights} fights${p.accepted ? ' · kept: ' + p.accepted : ''}`)); return; }
      // Preview of the current best, built in the background so the
      // status call never waits behind the fight queue.
      const key = JSON.stringify(p.best);
      if (key !== j.bestKey) {
        j.bestKey = key;
        pool.one({ op: 'materialize', genome: p.best }).then((b) => { if (j.bestKey === key) j.bestBuild = b; }).catch(() => {});
      }
      const rTxt = (opts.mode === 'depth' && p.rounds != null ? ` · ${p.rounds.toFixed(2)} rounds per kill` : '') + (p.series != null ? ` · series ${(p.series * 100).toFixed(1)}%` : '');
      if (p.gen % 2 === 1 && !p.quiet) arch.then((a) => log(`${withArch(p.label, a)} · generation ${p.gen} · ${p.fights} fights · best ${p.damage != null ? `${dmgN(p.damage)} damage${opts.steady ? ' round by round' : ''}` : `${(p.winRate * 100).toFixed(1)}%`} (${p.n} fights)${rTxt}`));
      // A step of 50,000 fights or more: a line every tenth of it that the
      // report keeps (the generation lines are left out of it, so a long
      // step - 375,000 fights a kit at 10,000,000 - showed nothing for 40
      // minutes and read as stuck).
      if (p.budget >= 50000 && p.label != null && !p.quiet) {
        const tenth = Math.min(10, Math.floor(10 * p.fights / p.budget));
        const ms = j.milestones || (j.milestones = {});
        const key = `${p.kit || ''}|${p.label}`;
        if (tenth > (ms[key] || 0)) {
          ms[key] = tenth;
          arch.then((a) => log(`${withArch(p.label, a)}: ${tenth * 10}% of its ${p.budget.toLocaleString('en-US')} fights (generation ${p.gen}) · best ${p.damage != null ? `${dmgN(p.damage)} damage` : `${(p.winRate * 100).toFixed(1)}%`} on ${p.n} fights${rTxt}`));
        }
      }
    };
    const opp = opts.opponent;
    // Fine-tuning (tune.js) runs after the search, on top of its fights:
    // about a quarter more, at least one full round.
    const tuneBudget = opts.tune ? Math.floor(opts.budget * 0.25) : 0;
    const searchBudget = opts.budget;
    const tuneOne = async (genome, target, label, sp = space) => {
      if (!tuneBudget) return { genome, scan: null, changes: [] };
      sp.setBans([], []);
      const tuner = new Tuner({ pool, space: sp, target });
      const base = doneFights + lastFights;
      const r = await tuner.run(genome, tuneBudget, (p) => onProgress({ label, kit: 99, gen: p.round, fights: p.fights, accepted: p.accepted, tuning: true, best: p.genome }), shouldStop);
      lastFights = r.fights; doneFights = base;
      return r;
    };
    // Raid Wars / Map - Run until: rounds of the fight budget, each from
    // the team so far at the level it got to, until it kills untilPlus (in
    // the kill share) or the fights limit / Stop; one search without it.
    const runUntil = async (args, untilPlus, name) => {
      if (untilPlus == null) return raidWar.optimizeRaidWar(args);
      const start0 = args.plus || 0;
      let off = 0, round = 1;
      const tagged = (p) => onProgress(Object.assign({}, p, { fights: off + (p.fights || 0), startPlus: start0, label: `Round ${round} · ${p.label}` }));
      log(`Run until: rounds of ${opts.budget} fights until the team kills ${name(untilPlus)} in ${Math.round(opts.rwShare * 100)}% of its tries${opts.fightCap ? ` (at most ${opts.fightCap.toLocaleString('en-US')} fights)` : ' (or you stop it)'}`);
      // (a kill at the target in the search's 40-fight checks can be luck:
      // it is checked again on 120 fights before the run stops)
      const fx = { op: args.op, perks: args.perks };
      let r = await raidWar.optimizeRaidWar(Object.assign({}, args, { onProgress: tagged, stopAtKill: untilPlus }));
      off += r.used;
      let best = r.bestKill, ok = false;
      for (;;) {
        if (r.bestKill >= untilPlus) {
          const m = await raidWar.measure(pool, r.team, args.bosses, untilPlus, 120, r.seedBase + 4242, args.maxRounds, fx); off += m.n;
          if (m.killShare >= opts.rwShare) { ok = true; log(`Run until: ${name(untilPlus)} killed in round ${round} - checked: ${(m.killShare * 100).toFixed(0)}% kills over ${m.n} fights`); break; }
          log(`Run until: ${name(untilPlus)} killed in the search, but only ${(m.killShare * 100).toFixed(0)}% over ${m.n} fights in the check - it goes on`);
        }
        if (shouldStop() || (opts.fightCap && off + opts.budget > opts.fightCap)) break;
        log(`Run until: round ${round}${best < 0 ? ' - no kill yet' : ` - highest kill so far ${name(best)}`}; round ${round + 1} from that team`);
        round++;
        r = await raidWar.optimizeRaidWar(Object.assign({}, args, { start: r.team, plus: Math.max(start0, Math.min(r.level, untilPlus)), onProgress: tagged, stopAtKill: untilPlus }));
        off += r.used;
        best = Math.max(best, r.bestKill);
      }
      if (!ok) log(`Run until: stopped after ${round} round(s)${best < 0 ? ' with no kill' : `, highest kill ${name(best)}`} (target ${name(untilPlus)})`);
      return Object.assign(r, { used: off, untilOk: ok });
    };
    if (opts.mode === 'map') {
      // Season Map: up to three builds against the map bosses picked
      // (raidwar.js with the map's fight: 1 build below level 10, 2 from
      // 10, 3 from 21; no roles).
      const T = MAP_INFO.tuning;
      const targets = opts.mapTargets.map(({ key, ...t }) => t);
      const desc = await pool.one({ op: 'mapBosses', targets, plus: 0 });
      const deep = await pool.one({ op: 'mapBosses', targets, plus: 60 });
      const table = await pool.one({ op: 'mapBuilds', targets, max: 1500 });
      const isl = (t) => MAP_INFO.islands.find((x) => x.key === t.region);
      const where = (t) => (t.type === 'reach' ? `${t.school} Reach ${t.index}` : `${isl(t) ? isl(t).name : t.region} (${t.region}${isl(t) && isl(t).capital ? ', capital' : ''})`);
      const info = desc.map((d, i) => ({ key: opts.mapTargets[i].key, name: d.name, school: d.school, weakTo: deep[i].weakTo, level: d.level, builds: d.builds, abilities: [] }));
      log(`Map: ${info.length} target${info.length === 1 ? '' : 's'} - ${opts.mapTargets.slice(0, 6).map((t, i) => `${desc[i].name} ${t.type === 'mini' ? '(miniboss) ' : ''}at ${where(t)}, level ${desc[i].level}, ${desc[i].builds} build${desc[i].builds === 1 ? '' : 's'}`).join('; ')}${info.length > 6 ? `; +${info.length - 6} more` : ''}`);
      log(`Rules: 1 build fights below level ${T.buildsFromLevel.two}, 2 from ${T.buildsFromLevel.two}, 3 from ${T.buildsFromLevel.three}; a boss is weak to its land's school (then one school per extra build), other schools deal ${Math.round(T.offSchoolDamageMult * 100)}%; ${T.maxRounds} rounds${Object.keys(opts.mapPerks).length ? `; map power ${Object.entries(opts.mapPerks).map(([k, v]) => `${k} ${v}`).join(', ')}` : '; no map power'}${opts.rwClimb ? `; climbing while the team kills in ${Math.round(opts.rwShare * 100)}% of its tries` : ''}; items at depth ${opts.depth}, ${opts.budget} fights`);
      let start = null;
      if (opts.rwStart) {
        try { start = opts.rwStart.map((k) => space.repair(space.fromJb(k), [])); while (start.length < 3) start.push(start[start.length - 1]); log('Starting from the loaded build(s)'); } catch (e) { start = null; }
      } else if (opts.cont && opts.cont.genomes && opts.cont.genomes.length === 3) start = opts.cont.genomes;
      const mapArgs = { pool, makeSpace, bosses: targets, info, plus: 0, climb: opts.rwClimb, killShare: opts.rwShare, budget: opts.budget, start, tune: opts.tune,
        maxRounds: T.maxRounds, op: 'mapFight', perks: opts.mapPerks, roles: ['dps', 'dps', 'dps'], activeAt: (p) => table[Math.min(table.length - 1, p)] || 3,
        onNote: log, shouldStop, onProgress, onTeam: (team) => { j.ckpt.team = team; } };
      const r = await runUntil(mapArgs, opts.rwUntilPlus, (p) => (opts.mapTargets.every((t) => t.type === 'reach') ? `Reach island ${opts.mapReach + p}` : opts.mapTargets.every((t) => t.type !== 'reach') ? `level ${opts.mapLevel + p}` : `+${p}`));
      j.ckpt.team = r.team;
      log('Measuring the team...');
      const fx = { op: 'mapFight', perks: opts.mapPerks };
      const maxP = {};
      if (targets.length <= 12 && !(shouldStop() === 'hard')) {
        for (let i = 0; i < targets.length; i++) {
          maxP[i] = await raidWar.maxPlus(pool, r.team, targets[i], opts.rwShare, 40, r.seedBase + 31337, T.maxRounds, 1500, fx);
          log(`  ${desc[i].name} at ${where(targets[i])}: highest kill ${maxP[i] < 0 ? 'none (no kill at the start level)' : `level ${desc[i].level + maxP[i]}`} (${Math.round(opts.rwShare * 100)}% of tries)`);
        }
      }
      const known = Object.values(maxP);
      const finLevel = r.untilOk ? opts.rwUntilPlus : opts.rwClimb ? Math.max(0, known.length ? Math.min(...known) : r.level - 1) : r.level;
      const fin = await raidWar.measure(pool, r.team, targets, finLevel, Math.max(120, 30 * targets.length), r.seedBase + 99991, T.maxRounds, fx);
      const at = fin.bosses || await pool.one({ op: 'mapBosses', targets, plus: finLevel });
      const per = targets.map((t, i) => {
        const b = fin.byBoss[i] || { n: 0, kills: 0, killRounds: 0, partyHp: 0, bossHp: 0 };
        const d = at[i] || desc[i];
        return { key: opts.mapTargets[i].key, type: t.type, where: where(t), name: d.name, school: d.school, level: d.level, startLevel: desc[i].level, builds: d.builds, weakTo: d.weakTo, abilities: (d.abilityIds || []).map((x) => (MAP_INFO.abilities[x] || {}).title || x),
          n: b.n, killShare: b.n ? b.kills / b.n : 0, rounds: b.kills ? b.killRounds / b.kills : null, partyHp: b.n ? b.partyHp / b.n : 0, bossHp: b.n ? b.bossHp / b.n : 0, maxPlus: maxP[i] != null ? maxP[i] : null, maxLevel: maxP[i] != null && maxP[i] >= 0 ? desc[i].level + maxP[i] : null };
      });
      const nUsed = Math.max(...per.map((x) => x.builds));
      const kits = [];
      for (let i = 0; i < 3; i++) {
        const m = await pool.one({ op: 'materialize', genome: r.team[i] });
        const schools = await pool.one({ op: 'schools', genome: r.team[i] });
        const gk = (fin.kits || [])[i] || {};
        kits.push({ name: `Build ${i + 1}`, role: 'dps', used: i < nUsed, mastery: schools.map((x) => x.toUpperCase()).join(' '), schools, slots: m.slots, pet: m.pet, gameSchool: gk.school || null,
          weakFor: gk.school ? per.filter((x) => x.builds > i && x.weakTo.includes(gk.school)).map((x) => x.key) : [], winRate: fin.killShare, perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.killShare }] });
        kits[i].code = exportCode(kits[i].name, [kits[i]]);
        log(`  Build ${i + 1}: ${kits[i].mastery || 'no school'}${i < nUsed ? (gk.school ? ` (the game reads it as ${gk.school})` : '') : ' - not needed at this level (fights from level ' + (i === 1 ? T.buildsFromLevel.two : T.buildsFromLevel.three) + ')'}`);
      }
      const maxes = known.filter((x) => x >= 0);
      j.result = { mode: 'map', level: finLevel, killShare: fin.killShare, rounds: fin.wins ? fin.winRounds / fin.wins : null, partyHp: fin.n ? fin.partyHp / fin.n : 0, bossHp: fin.n ? fin.bossHp / fin.n : 0, n: fin.n,
        share: opts.rwShare, climb: opts.rwClimb, bosses: per, maxPlus: maxes.length === known.length && maxes.length ? Math.min(...maxes) : null, tuning: T, perks: opts.mapPerks, buildsUsed: nUsed,
        // (a Map lineup in Just Build: all 3 builds)
        kits, code: exportCode('Map team', kits, 'map'), genomes: r.team };
      log(`Done: ${(fin.killShare * 100).toFixed(0)}% kills at +${finLevel} over ${fin.n} fights${fin.wins ? `, ${(fin.winRounds / fin.wins).toFixed(1)} rounds a kill` : ''}`);
      return;
    }
    if (opts.mode === 'arena3') {
      // Arena 3v3 (Season 2): three builds against an opposing team in one
      // fight (runArenaTeamFight) - raidwar.js with the Arena's lock-in
      // rules (arena: no effect twice, no identity school shared).
      const opp = opts.opponent;
      const byLu = new Map();
      (opp.kits || []).forEach((k) => { const i = k.lu || 0; if (!byLu.has(i)) byLu.set(i, []); if (byLu.get(i).length < 3) byLu.get(i).push({ slots: k.slots, pet: k.pet || null, name: k.name }); });
      const teams = [...byLu.values()].filter((t) => t.length === 3);
      const names = lineupsOf(opp).map((x) => x.name);
      log(`Arena 3v3 against ${teams.length} team${teams.length === 1 ? '' : 's'}: ${teams.map((t, i) => `${names[i] || 'Team ' + (i + 1)} (${t.map((k) => k.name).join(' / ')})`).join('; ')}`);
      log('Rules: one fight, three builds a side in order (FRONT, MID, BACK); everyone hits the front build of the other team, the next steps up when it falls; 40 rounds; a win with all three standing counts 3:0 (more LP). Lock-in rules: no Legendary / Mythic effect twice, no identity school shared.');
      // The start: your lineup, else copies of their team - or (Free schools /
      // New builds only) new school mixes; Continue / Rerun: the result's team.
      let start = null;
      if (opts.mine || !(opts.freeSchools || opts.noCopies)) {
        try {
          const src = opts.mine ? opts.mine.kits : teams[0];
          start = src.map((k) => space.repair(space.fromJb(k), []));
          log(opts.mine ? `Starting from your lineup (${opts.mine.name})` : 'Starting from copies of their team');
        } catch (e) { start = null; }
      } else log(opts.noCopies ? `New builds only: their kits are opponents only, at most ${opts.maxShared} effects in common with any of them` : 'Free schools: starting from new school mixes');
      if (opts.cont && opts.cont.genomes && opts.cont.genomes.length === 3) start = opts.cont.genomes;
      if (opts.rerun && opts.rerun.genomes && opts.rerun.genomes.length === 3) start = opts.rerun.kit === 'all' && opts.rerun.fresh ? null : opts.rerun.genomes;
      // Only check my lineup: its three builds exactly as loaded, Fights fights.
      if (opts.lineupCheck && opts.mine) {
        const mineKits = opts.mine.kits.slice(0, 3);
        const n = Math.max(teams.length, Math.min(20000, opts.budget || 1000));
        log(`Check: ${opts.mine.name} (${mineKits.map((k) => k.name).join(' / ')}) as it is, ${n} fights - no search`);
        const seed0 = Math.floor(Math.random() * 1e9);
        const parts = [];
        const step = Math.max(teams.length, Math.ceil(n / 8 / teams.length) * teams.length);
        for (let at = 0; at < n; at += step) parts.push(pool.run({ op: 'arenaTeam', teamKits: mineKits, bosses: teams, maxRounds: 40, n: Math.min(step, n - at), seed0: seed0 + at }));
        const fin = { n: 0, wins: 0, winRounds: 0, partyHp: 0, sweeps: 0, byBoss: {}, deaths: [0, 0, 0], theirDeaths: [0, 0, 0] };
        let done = 0;
        for (const p of parts) {
          const x = await p;
          ['n', 'wins', 'winRounds', 'partyHp', 'sweeps'].forEach((k) => { fin[k] += x[k] || 0; });
          ['deaths', 'theirDeaths'].forEach((k) => (x[k] || []).forEach((d, i) => { fin[k][i] += d; }));
          Object.entries(x.byBoss || {}).forEach(([b, y]) => { const t = fin.byBoss[b] || (fin.byBoss[b] = { n: 0, kills: 0, killRounds: 0, partyHp: 0, bossHp: 0, sweeps: 0 }); Object.keys(t).forEach((k) => { t[k] += y[k] || 0; }); });
          done += x.n || 0;
          onProgress({ label: 'Check', gen: 0, fights: done, budget: n, winRate: fin.n ? fin.wins / fin.n : 0, n: fin.n });
          if (shouldStop()) break;
        }
        if (!fin.n) throw new Error('Stopped before a fight was done.');
        fin.killShare = fin.wins / fin.n;
        const kits = mineKits.map((k, i) => ({ name: `${['FRONT', 'MID', 'BACK'][i]} · ${k.name}`, mastery: '', schools: [], slots: k.slots, pet: k.pet, winRate: fin.killShare, deathRate: fin.n ? fin.deaths[i] / fin.n : null, perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.killShare }] }));
        const perTeam = teams.map((t, i) => { const b = fin.byBoss[i] || { n: 0, kills: 0, sweeps: 0, killRounds: 0, partyHp: 0 }; return { name: names[i] || `Team ${i + 1}`, kits: t.map((k) => k.name), n: b.n, winRate: b.n ? b.kills / b.n : 0, sweepShare: b.kills ? (b.sweeps || 0) / b.kills : 0, rounds: b.kills ? b.killRounds / b.kills : null, hpLeft: b.n ? b.partyHp / b.n : 0 }; });
        j.result = { mode: 'arena3', checkOnly: true, mineName: opts.mine.name, winRate: fin.killShare, sweepShare: fin.wins ? fin.sweeps / fin.wins : 0, rounds: fin.wins ? fin.winRounds / fin.wins : null, hpLeft: fin.partyHp / fin.n, n: fin.n, teams: perTeam, kits, code: exportCode(opts.mine.name, kits), genomes: null, theirDeathRates: fin.theirDeaths.map((d) => d / fin.n) };
        log(`Done: ${(fin.killShare * 100).toFixed(1)}% wins over ${fin.n} fights${fin.wins ? `, ${Math.round(fin.sweeps / fin.wins * 100)}% of the wins 3:0` : ''}`);
        return;
      }
      // The Lineup vs Lineup options, for the 3v3 fight.
      const oppEffects = opts.noCopies ? teams.flat().map((k) => { try { return space.effects(space.fromJb(k)); } catch (e) { return []; } }) : null;
      let extraSeeds = null;
      if (opts.useLibrary !== false && !opts.noCopies) {
        extraSeeds = [];
        for (const k of kitLibrary(opts.ownOnly ? opts.owner || '' : null)) { try { extraSeeds.push(space.fromJb(k)); } catch (e) { /* not convertible */ } }
        if (extraSeeds.length) log(`Kit library: ${extraSeeds.length} kits tried as starts`);
      }
      const aim = opts.targetSeries != null ? opts.targetSeries : null;
      const only = opts.rerun && opts.rerun.kit !== 'all' ? [opts.rerun.kit] : null;
      if (opts.rerun) log(opts.rerun.kit === 'all' ? `Rerun all builds${opts.rerun.fresh ? ' from scratch' : ''}` : `Rerun build ${opts.rerun.kit + 1} (${['FRONT', 'MID', 'BACK'][opts.rerun.kit]})${opts.rerun.fresh ? ' from scratch' : ''} - the other two stay`);
      if (opts.counter) log('Counter search: every free school tried in each slot (60% of the fights)');
      if (aim != null) log(`Aiming at ${Math.round(aim * 100)}% wins${opts.targetUntil ? ', until within 2 points' : ''}`);
      if (opts.minKit) log(`At least ${Math.round(opts.minKit * 100)}% of the wins 3:0 (short of it costs)`);
      const base = { pool, makeSpace, info: [{ weakTo: raidWar.ARENA_SCHOOLS }], plus: 0, climb: false, killShare: 0.5, tune: opts.tune, maxRounds: 40, op: 'arenaTeam', roles: ['dps', 'dps', 'dps'], arena: true,
        avoid: opts.avoidSchools || [], counter: !!opts.counter, extraSeeds, aim, maxShared: opts.noCopies ? opts.maxShared : null, oppEffects, minSweep: opts.minKit || 0,
        only, fresh: !!(opts.rerun && opts.rerun.fresh), onNote: log, shouldStop, onTeam: (team) => { j.ckpt.team = team; } };
      // (each ladder team / try / round starts its count at 0: the fights of
      // the ones before are added so the count goes on, not back)
      let doneSteps = 0;
      const tag = (t) => (p) => onProgress(Object.assign({}, p, { label: `${t} · ${p.label}`, fights: doneSteps + (p.fights || 0) }));
      const closer = (a, b) => (aim != null ? Math.abs(a.cur.killShare - aim) < Math.abs(b.cur.killShare - aim) : a.cur.fitness > b.cur.fitness);
      const asTeam = async (team, nm) => Promise.all(team.map((g, i) => pool.one({ op: 'materialize', genome: g }).then((m) => ({ slots: m.slots, pet: m.pet, name: `${nm} ${['FRONT', 'MID', 'BACK'][i]}` }))));
      let r;
      if (opts.ladder && !opts.rerun && !opts.cont) {
        // Ladder: team 1 against theirs, then each next one against the one
        // before, kept only if it beats it (over 50%) and does not lose to
        // the ones before that (45% at worst).
        const rounds = opts.ladderRounds, per = Math.floor(opts.budget / rounds);
        log(`Ladder: ${rounds} teams of ${per} fights. Team 1 against theirs, then each next one has to beat the one before`);
        r = await raidWar.optimizeRaidWar(Object.assign({}, base, { bosses: teams, budget: per, start, onProgress: tag('Team 1') }));
        doneSteps += r.used || 0;
        let champ = { no: 1, r, kits: await asTeam(r.team, 'T1') };
        const past = [];
        for (let t = 2; t <= rounds && !shouldStop(); t++) {
          const cand = await raidWar.optimizeRaidWar(Object.assign({}, base, { bosses: [champ.kits], budget: per, start: null, onProgress: tag(`Team ${t}`) }));
          doneSteps += cand.used || 0;
          if (shouldStop()) break;
          const vs = await raidWar.measure(pool, cand.team, [champ.kits], 0, 120, cand.seedBase + 31, 40, { op: 'arenaTeam' });
          const vsPast = [];
          for (const pk of past.slice(-3)) vsPast.push((await raidWar.measure(pool, cand.team, [pk], 0, 100, cand.seedBase + 57, 40, { op: 'arenaTeam' })).killShare);
          const worst = vsPast.length ? Math.min(...vsPast) : 1;
          if (vs.killShare > 0.5 && worst >= 0.45) { past.push(champ.kits); champ = { no: t, r: cand, kits: await asTeam(cand.team, `T${t}`) }; log(`Team ${t} beats team ${t - 1}: ${(vs.killShare * 100).toFixed(1)}%${vsPast.length ? `, at worst ${(worst * 100).toFixed(1)}% against the ones before` : ''} - the new best`); }
          else log(`Team ${t} kept out: ${(vs.killShare * 100).toFixed(1)}% against team ${champ.no}${vsPast.length ? `, at worst ${(worst * 100).toFixed(1)}% against the ones before` : ''}`);
        }
        r = champ.r;
        log(`Ladder done: team ${champ.no} of ${rounds} is the best`);
      } else {
        // Tries: separate searches on a share of the fights each; the best kept.
        const tries = opts.rerun || opts.cont ? 1 : opts.tries || 1;
        for (let t = 1; t <= tries && !(t > 1 && shouldStop()); t++) {
          const rt = await raidWar.optimizeRaidWar(Object.assign({}, base, { bosses: teams, budget: Math.floor(opts.budget / tries), start: t === 1 ? start : (opts.freeSchools || opts.noCopies ? null : start), onProgress: tries > 1 ? tag(`Try ${t}`) : onProgress }));
          doneSteps += rt.used || 0;
          if (tries > 1) log(`Try ${t}: ${(rt.cur.killShare * 100).toFixed(1)}% wins${r && !closer(rt, r) ? ` (try ${r.tryNo} stays the best)` : ''}`);
          if (!r || closer(rt, r)) { r = rt; r.tryNo = t; }
        }
        // Aim at X% until within 2 points: more rounds from the closest team.
        if (aim != null && opts.targetUntil) {
          let spent = r.used, round = 1;
          while (!shouldStop() && Math.abs(r.cur.killShare - aim) > 0.02 && !(opts.fightCap && spent + opts.budget > opts.fightCap) && round < 50) {
            round++;
            const rr = await raidWar.optimizeRaidWar(Object.assign({}, base, { bosses: teams, budget: opts.budget, start: r.team, onProgress: tag(`Round ${round}`) }));
            spent += rr.used; doneSteps += rr.used || 0;
            log(`Round ${round}: ${(rr.cur.killShare * 100).toFixed(1)}% wins (aim ${Math.round(aim * 100)}%)`);
            if (closer(rr, r)) r = rr;
          }
          log(Math.abs(r.cur.killShare - aim) <= 0.02 ? `Within 2 points of ${Math.round(aim * 100)}% after ${round} round(s)` : `Stopped at ${(r.cur.killShare * 100).toFixed(1)}% (aim ${Math.round(aim * 100)}%)`);
        }
      }
      j.ckpt.team = r.team;
      log('Measuring the team...');
      const fin = await raidWar.measure(pool, r.team, teams, 0, Math.min(240, Math.max(120, 60 * teams.length)), r.seedBase + 99991, 40, { op: 'arenaTeam' });
      const kits = [];
      for (let i = 0; i < 3; i++) {
        const m = await pool.one({ op: 'materialize', genome: r.team[i] });
        const schools = await pool.one({ op: 'schools', genome: r.team[i] });
        kits.push({ name: `${['FRONT', 'MID', 'BACK'][i]}`, mastery: schools.map((x) => x.toUpperCase()).join(' '), schools, slots: m.slots, pet: m.pet, winRate: fin.killShare, deathRate: fin.n && fin.deaths ? fin.deaths[i] / fin.n : null, perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.killShare }] });
        log(`  ${['FRONT', 'MID', 'BACK'][i]} falls in ${fin.n && fin.deaths ? Math.round(fin.deaths[i] / fin.n * 100) : '?'}% of the fights`);
        kits[i].code = exportCode(kits[i].name, [kits[i]]);
        log(`  ${kits[i].name}: ${kits[i].mastery || 'no school'}`);
      }
      const perTeam = teams.map((t, i) => { const b = fin.byBoss[i] || { n: 0, kills: 0, sweeps: 0, killRounds: 0, partyHp: 0, bossHp: 0 }; return { name: names[i] || `Team ${i + 1}`, kits: t.map((k) => k.name), n: b.n, winRate: b.n ? b.kills / b.n : 0, sweepShare: b.kills ? (b.sweeps || 0) / b.kills : 0, rounds: b.kills ? b.killRounds / b.kills : null, hpLeft: b.n ? b.partyHp / b.n : 0 }; });
      // (New builds only: how many effects each build shares with the kit of theirs it shares the most with)
      if (oppEffects) r.team.forEach((g, i) => { const f = space.effects(g); let bestI = 0, bestN = -1; oppEffects.forEach((o, oi) => { const n = f.filter((e) => o.includes(e)).length; if (n > bestN) { bestN = n; bestI = oi; } }); kits[i].like = { n: bestN, of: f.length, name: (teams.flat()[bestI] || {}).name || 'their kit' }; });
      j.result = { mode: 'arena3', winRate: fin.killShare, sweepShare: fin.wins ? (fin.sweeps || 0) / fin.wins : 0, rounds: fin.wins ? fin.winRounds / fin.wins : null, hpLeft: fin.n ? fin.partyHp / fin.n : 0, n: fin.n, teams: perTeam,
        kits, code: exportCode('Arena 3v3 lineup', kits), genomes: r.team, targetSeries: aim, ladder: !!opts.ladder, theirDeathRates: fin.theirDeaths ? fin.theirDeaths.map((d) => d / fin.n) : null };
      log(`Done: ${(fin.killShare * 100).toFixed(1)}% wins over ${fin.n} fights${fin.wins ? `, ${Math.round((fin.sweeps || 0) / fin.wins * 100)}% of the wins 3:0, ${(fin.winRounds / fin.wins).toFixed(1)} rounds a win` : ''}`);
      return;
    }
    if (opts.mode === 'raidwar') {
      // Raid Wars (Season 2): five builds - tank, healer, damage x3 - against
      // the island bosses picked (raidwar.js).
      const info = RW_INFO.bosses.filter((x) => opts.rwBosses.includes(x.key));
      const T = RW_INFO.tuning;
      const bossTxt = (x) => `${x.name} (${x.school} island ${x.island}, level ${x.level}, weak to ${x.weakTo.join(' / ')})`;
      log(`Raid Wars: ${info.length} boss${info.length === 1 ? '' : 'es'} - ${info.slice(0, 6).map(bossTxt).join('; ')}${info.length > 6 ? `; +${info.length - 6} more` : ''}`);
      log(`Team: ${T.slots.map((x) => RW_INFO.roles.label[x]).join(', ')} (the slot gives the role, rune level ${T.roleLevel}); builds of a school the boss is not weak to deal a tenth; ${T.maxRounds} rounds; boss from +${opts.rwPlus}${opts.rwClimb ? `, climbing while the team kills in ${Math.round(opts.rwShare * 100)}% of its tries` : ''}; items at depth ${opts.depth}, ${opts.budget} fights`);
      let start = null;
      if (opts.rwStart) {
        try { start = opts.rwStart.map((k) => space.repair(space.fromJb(k), [])); log('Starting from the loaded team (5 kits)'); } catch (e) { log(`The loaded team could not be read (${e.message}) - starting fresh`); start = null; }
      } else if (opts.cont && opts.cont.genomes && opts.cont.genomes.length === 5) start = opts.cont.genomes;
      // One build of the team (Build: Tank / Healer / Damage)
      if (opts.rwSolo) {
        const r = await raidWar.optimizeRaidSolo({ pool, makeSpace, bosses: opts.rwBosses, info, plus: opts.rwPlus, budget: opts.budget, start, tune: opts.tune, maxRounds: T.maxRounds, onNote: log, shouldStop, onProgress, role: opts.rwSolo });
        j.ckpt.team = r.team;
        const kits = [];
        for (let i = 0; i < 5; i++) {
          const m = await pool.one({ op: 'materialize', genome: r.team[i] });
          const schools = await pool.one({ op: 'schools', genome: r.team[i] });
          const role = T.slots[i];
          kits.push({ name: `${RW_INFO.roles.label[role]}${role === 'dps' ? ' ' + (i - 1) : ''}`, role, roleLabel: RW_INFO.roles.label[role], mastery: schools.map((x) => x.toUpperCase()).join(' '), schools, slots: m.slots, pet: m.pet,
            winRate: r.value.killShare, perOpponent: [{ n: r.value.n, wins: Math.round(r.value.killShare * r.value.n), winRate: r.value.killShare }] });
          kits[i].code = exportCode(kits[i].name, [kits[i]]);
        }
        const mine = kits[r.k];
        j.result = { mode: 'raidwar', solo: opts.rwSolo, soloSlot: r.k, soloValue: r.value, soloText: r.say, level: opts.rwPlus, searchLevel: opts.rwPlus, killShare: r.value.killShare, rounds: null, partyHp: 0, bossHp: 0, n: r.value.n,
          share: opts.rwShare, climb: false, startPlus: opts.rwPlus, bosses: [], maxPlus: null, tuning: T, roles: RW_INFO.roles,
          kits: [mine].concat(kits.filter((_, i) => i !== r.k)), code: mine.code, teamCode: exportCode('Raid Wars team', kits, 'raid'), genomes: r.team };
        log(`Done: ${mine.name} - ${mine.mastery || 'no school'}: ${r.say} (${r.value.n} fights at +${opts.rwPlus}${r.value.falls ? `, it would have fallen ${r.value.falls.toFixed(1)} times a fight` : ''})`);
        return;
      }
      const rwArgs = { pool, makeSpace, bosses: opts.rwBosses, info, plus: opts.rwPlus, climb: opts.rwClimb, killShare: opts.rwShare, budget: opts.budget, start, tune: opts.tune,
        maxRounds: T.maxRounds, onNote: log, shouldStop, onProgress, onTeam: (team) => { j.ckpt.team = team; } };
      const lvs = [...new Set(info.map((x) => x.level))];
      const r = await runUntil(rwArgs, opts.rwUntilPlus, (p) => (lvs.length === 1 ? `level ${lvs[0] + p} (+${p})` : `+${p}`));
      j.ckpt.team = r.team;
      // Each boss's highest kill (up to 12 bosses: a few probes each), then
      // the final measure at the level the team still kills (with Climb:
      // the lowest of those highest kills; without: the level searched at).
      log('Measuring the team...');
      const maxP = {};
      if (info.length <= 12 && !(shouldStop() === 'hard')) {
        for (const x of info) {
          maxP[x.key] = await raidWar.maxPlus(pool, r.team, x.key, opts.rwShare, 40, r.seedBase + 31337, T.maxRounds, 400);
          log(`  ${x.name} ${x.school}-${x.island}: highest kill ${maxP[x.key] < 0 ? 'none (no kill at +0)' : '+' + maxP[x.key]} (${Math.round(opts.rwShare * 100)}% of tries)`);
        }
      }
      const known = Object.values(maxP);
      const finLevel = r.untilOk ? opts.rwUntilPlus : opts.rwClimb ? Math.max(0, known.length ? Math.min(...known) : r.level - 1) : r.level;
      const fin = await raidWar.measure(pool, r.team, opts.rwBosses, finLevel, Math.max(120, 30 * opts.rwBosses.length), r.seedBase + 99991, T.maxRounds);
      const per = {};
      for (const x of info) {
        const b = fin.byBoss[x.key] || { n: 0, kills: 0, killRounds: 0, partyHp: 0, bossHp: 0 };
        per[x.key] = { key: x.key, name: x.name, school: x.school, island: x.island, level: x.level, overlord: x.overlord, weakTo: x.weakTo, abilities: x.abilities.map((a) => a.title),
          n: b.n, killShare: b.n ? b.kills / b.n : 0, rounds: b.kills ? b.killRounds / b.kills : null, partyHp: b.n ? b.partyHp / b.n : 0, bossHp: b.n ? b.bossHp / b.n : 0, maxPlus: maxP[x.key] != null ? maxP[x.key] : null };
      }
      const kits = [];
      for (let i = 0; i < 5; i++) {
        const m = await pool.one({ op: 'materialize', genome: r.team[i] });
        const schools = await pool.one({ op: 'schools', genome: r.team[i] });
        const role = T.slots[i];
        const gk = (fin.kits || [])[i] || {};
        kits.push({ name: `${RW_INFO.roles.label[role]}${role === 'dps' ? ' ' + (i - 1) : ''}`, role, roleLabel: RW_INFO.roles.label[role], mastery: schools.map((x) => x.toUpperCase()).join(' '), schools, slots: m.slots, pet: m.pet,
          gameSchool: gk.school || null, weakFor: gk.school ? info.filter((x) => x.weakTo.includes(gk.school)).map((x) => x.key) : [],
          winRate: fin.killShare, perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.killShare }] });
        kits[i].code = exportCode(kits[i].name, [kits[i]]);
        const wf = kits[i].weakFor.length;
        log(`  ${kits[i].name}: ${kits[i].mastery || 'no school'}${gk.school ? ` (the game reads it as ${gk.school}${role === 'dps' ? (wf === info.length ? (info.length > 1 ? ', every boss picked is weak to it' : ', the boss is weak to it') : `, ${wf} of the ${info.length} bosses are weak to it - against the others a tenth of its damage`) : ''})` : ''}`);
      }
      const maxes = Object.values(per).map((x) => x.maxPlus).filter((x) => x != null);
      j.result = { mode: 'raidwar', level: finLevel, searchLevel: r.level, killShare: fin.killShare, rounds: fin.wins ? fin.winRounds / fin.wins : null, partyHp: fin.n ? fin.partyHp / fin.n : 0, bossHp: fin.n ? fin.bossHp / fin.n : 0, n: fin.n,
        share: opts.rwShare, climb: opts.rwClimb, startPlus: opts.rwPlus, bosses: Object.values(per), maxPlus: maxes.length ? Math.min(...maxes) : null, tuning: T, roles: RW_INFO.roles,
        kits, code: exportCode('Raid Wars team', kits, 'raid'), genomes: r.team };
      log(`Done: ${(fin.killShare * 100).toFixed(0)}% kills at boss level +${finLevel} over ${fin.n} fights${fin.wins ? `, ${(fin.winRounds / fin.wins).toFixed(1)} rounds a kill` : ''}`);
      return;
    }
    if (opts.mode === 'dungeon') {
      // Dungeons (Sunken Crypt, The Emberforge): a party of three kits with
      // runes. Runs need the combat log: the engine turns it on for them
      // (see engine dungeonBatch), so they share the search engines.
      const until = opts.untilLevel || null;
      if (!opts.checkOnly && opts.budgetAsked > 0 && opts.budgetAsked < opts.budget) log(`Runs ${opts.budgetAsked} is below the least a search takes - ${opts.budget} used`);
      const dgName = dungeonName(opts.dungeonId);
      const rlTxt = Object.keys(opts.runeLevels || {}).length ? `runes at ${Object.entries(opts.runeLevels).map(([r, l]) => `${r} ${l}`).join(', ')} (the loaded party's), others ${opts.runeLevel}` : `rune level ${opts.runeLevel}`;
      if (!opts.checkOnly) log(until ? `Dungeons: ${dgName} from level ${opts.dungeonLevel} until a party clears level ${until}, ${rlTxt}, rounds of ${opts.budget} runs${opts.runCap ? ` (at most ${opts.runCap} runs)` : ' (until it gets there or you stop it)'}`
        : `Dungeons: ${dgName} level ${opts.dungeonLevel}${opts.climb ? ' and up (Climb levels)' : ''}, ${rlTxt}, ${opts.budget} runs (a run is the whole dungeon: 6 packs, 3 bosses)`);
      const start = opts.cont && opts.cont.party ? opts.cont.party
        // (a loaded party exactly as the code has it - its own items and
        // values - not remade from the catalog at Item depth / Quality)
        : (opp && opp.kits && opp.kits.length >= 3 ? { kits: opp.kits.slice(0, 3).map((k) => ({ jb: { slots: k.slots, pet: k.pet || null } })), runes: opp.kits.slice(0, 3).map((k) => k.rune || null) } : null);
      if (start) log(opts.cont ? 'Continuing from the last party' : `Starting from the loaded party (${opp.kits.slice(0, 3).map((k) => k.name).join(', ')})`);
      const kitsOf = async (party) => {
        const kits = [];
        for (let i = 0; i < 3; i++) {
          const m = await pool.one({ op: 'materialize', genome: party.kits[i] });
          const sc = await pool.one({ op: 'schools', genome: party.kits[i] });
          kits.push({ name: `${LANES[i]}`, mastery: sc.map((x) => x.toUpperCase()).join(' '), schools: sc, slots: m.slots, pet: m.pet, rune: party.runes[i], runeLevel: levelOfRune(opts, party.runes[i]) });
        }
        return kits;
      };
      // Every new highest level cleared goes to History at once (its own
      // record), so a long run never loses a party it found - stopped,
      // closed or crashed later.
      const onCleared = ({ level, party, check }) => {
        j.ckpt.cleared = { level, party };
        j.live.levels.push({ level, t: Date.now() - j.started, runs: j.progress ? j.progress.fights : 0, clearRate: check.wins / check.n, chambers: check.encountersCleared / check.n });
        kitsOf(party).then((kits) => {
          const res = { mode: 'dungeon', level, runeLevel: opts.runeLevel, clearRate: check.wins / check.n, chambers: check.encountersCleared / check.n, hpPct: check.hpPct / check.n, n: check.n,
            encWins: check.encWins, encounterCount: check.encounterCount, kits, party, code: exportCode(`${DG_CODE[opts.dungeonId] || 'Dungeon'} party (level ${level})`, kits, 'dungeon'), dungeonId: opts.dungeonId, dungeonName: dgName, genomes: null, interim: true };
          saveHistory({ started: Date.now(), opts, result: res, log: j.log.slice(-20) }, true);
          log(`  Saved to History: the party for level ${level}`);
        }).catch((e) => console.error('history:', e.message));
      };
      // Only run the loaded party: no search, no change - the party as its
      // code has it, Runs times at the level set, and how it did.
      if (opts.checkOnly) {
        if (!start) throw new Error('Load the party to run first (a Dungeon lineup: 3 kits with their runes).');
        const total = Math.max(10, Math.min(100000, opts.budgetAsked || opts.budget));
        opts.budget = total; // (what the page and History show as its runs)
        const level = opts.dungeonLevel, seedBase = Math.floor(Math.random() * 1e9);
        log(`Only running the loaded party: ${total} runs at level ${level}, no changes`);
        const sum = { n: 0, wins: 0, enc: 0, hp: 0, progress: 0, encWins: [], encounterCount: 9 };
        const chunks = [];
        for (let off = 0; off < total; off += 8) chunks.push({ off, n: Math.min(8, total - off) });
        const WAVE = 12;
        for (let i = 0; i < chunks.length && !shouldStop(); i += WAVE) {
          const rs = await Promise.all(chunks.slice(i, i + WAVE).map((c) => pool.run({ op: 'dungeonRun', dungeonId: opts.dungeonId, kits: start.kits, runes: start.runes, runeLevel: opts.runeLevel, runeLevels: opts.runeLevels || null, level, n: c.n, seed0: seedBase + c.off })));
          for (const r of rs) {
            sum.n += r.n; sum.wins += r.wins; sum.enc += r.encountersCleared; sum.hp += r.hpPct; sum.progress += r.progress != null ? r.progress : r.encountersCleared; sum.encounterCount = r.encounterCount;
            r.encWins.forEach((e, k) => { sum.encWins[k] = sum.encWins[k] || { n: 0, wins: 0 }; sum.encWins[k].n += e.n; sum.encWins[k].wins += e.wins; });
          }
          onProgress({ label: `Runs · level ${level}`, gen: 0, fights: sum.n, budget: total, winRate: sum.wins / sum.n, n: sum.n });
          j.live.dungeon = { level, winRate: sum.wins / sum.n, n: sum.n, chambers: sum.enc / sum.n, encWins: sum.encWins, encounterCount: sum.encounterCount, label: 'Runs' };
        }
        if (!sum.n) throw new Error('Stopped before a run was done.');
        const kits = await kitsOf(start);
        j.live.party = kits;
        j.result = { mode: 'dungeon', checkOnly: true, level, runeLevel: opts.runeLevel, clearRate: sum.wins / sum.n, chambers: sum.enc / sum.n, hpPct: sum.hp / sum.n, n: sum.n,
          encWins: sum.encWins, encounterCount: sum.encounterCount, kits, party: start, code: exportCode(`${DG_CODE[opts.dungeonId] || 'Dungeon'} party (level ${level})`, kits, 'dungeon'), dungeonId: opts.dungeonId, dungeonName: dgName, genomes: null };
        log(`Done: ${sum.wins} of ${sum.n} runs cleared level ${level} (${(100 * sum.wins / sum.n).toFixed(1)}%, ${runsPerClear(sum.wins / sum.n)}), ${(sum.enc / sum.n).toFixed(2)} of ${sum.encounterCount} chambers on average, ${(sum.hp / sum.n).toFixed(0)}% Health left`);
        return;
      }
      // A level above the cleared one won at least once (dungeon.js
      // onAnyClear): that party goes to History too, with its runs a clear.
      const onAnyClear = ({ level, party, check }) => {
        j.live.anyClears = (j.live.anyClears || []).concat([{ level, t: Date.now() - j.started, runs: j.progress ? j.progress.fights : 0, wins: check.wins, n: check.n }]).slice(-40);
        kitsOf(party).then((kits) => {
          const res = { mode: 'dungeon', level, runeLevel: opts.runeLevel, clearRate: check.wins / check.n, chambers: check.encountersCleared / check.n, hpPct: check.hpPct / check.n, n: check.n,
            encWins: check.encWins, encounterCount: check.encounterCount, kits, party, code: exportCode(`${DG_CODE[opts.dungeonId] || 'Dungeon'} party (level ${level}, any clear)`, kits, 'dungeon'), dungeonId: opts.dungeonId, dungeonName: dgName, genomes: null, interim: true, anyClear: true,
            // (clears seen inside a kit's search: how the numbers are made up - shown under the chamber table)
            anySoft: check.soft || undefined };
          saveHistory({ started: Date.now(), opts, result: res, log: j.log.slice(-20) }, true);
        }).catch((e) => console.error('history:', e.message));
      };
      // Live: chamber by chamber of the last measurement, and the party
      // being worked on (made in the background, as the best build is).
      let partyKey = null;
      const onProgressDg = (p) => {
        onProgress(p);
        if (p.encWins) j.live.dungeon = { level: p.level, winRate: p.winRate, n: p.n, chambers: p.chambers, encWins: p.encWins, encounterCount: p.encounterCount, label: p.label };
        const key = p.party ? JSON.stringify(p.party) : null;
        if (key && key !== partyKey) { partyKey = key; kitsOf(p.party).then((kits) => { if (partyKey === key) j.live.party = kits; }).catch(() => {}); }
      };
      const r = await optimizeDungeon({ pool, space, dungeonId: opts.dungeonId, budget: opts.budget, level: opts.dungeonLevel, runeLevel: opts.runeLevel, runeLevels: opts.runeLevels || null, start,
        startCandidates: !start && opts.useLibrary !== false ? partyLibrary(opts.dungeonId, opts.ownOnly ? opts.owner || '' : null) : null, onProgress: onProgressDg, onNote: log, shouldStop, climb: opts.climb,
        until, chunk: opts.budget, maxRuns: opts.runCap, onCleared,
        // (Save any clear: on unless turned off - a search made before the option has it on)
        onAnyClear: opts.anyClear !== false ? onAnyClear : null,
        forceUp: { peek: () => !!j.forceUp, take: () => { const f = !!j.forceUp; j.forceUp = false; return f; } } });
      // (the runs in all - a party cleared at once reports no progress, and
      // the page read "Runs 0")
      if (r.runs != null) j.progress = Object.assign({}, j.progress || {}, { fights: base0 + r.runs });
      if (until) log(r.reached ? `Level ${until} reached after ${r.runs} runs` : `Level ${until} not reached (${r.runs} runs); the result is the party for level ${r.level}`);
      const kits = await kitsOf(r.party);
      j.result = { mode: 'dungeon', level: r.level, runeLevel: opts.runeLevel, clearRate: r.clearRate, chambers: r.chambers, hpPct: r.hpPct, n: r.n,
        encWins: r.encWins, encounterCount: r.encounterCount, kits, party: r.party, code: exportCode(`${DG_CODE[opts.dungeonId] || 'Dungeon'} party (level ${r.level})`, kits, 'dungeon'), dungeonId: opts.dungeonId, dungeonName: dgName, genomes: null };
      log(`Done: ${(r.clearRate * 100).toFixed(0)}% full clears at level ${r.level}, ${r.chambers.toFixed(2)} of ${r.encounterCount} chambers on average${r.clearRate < 1 ? ` (${r.progress.toFixed(2)} with the lost chamber's share of enemy Health)` : ''}, ${r.hpPct.toFixed(0)}% Health left, over ${r.n} runs (${r.runs} runs in all)`);
    } else if (opts.mode === 'hunt' && opts.onlyLegendary) {
      // Hunt from the catalog (Only Legendary): every Legendary (and the
      // Mythic slot unless No Mythics) made at Item depth / quality, with
      // reforges if allowed, searched like the other modes but scored on
      // Hunt boss damage. No pet: the Hunt boss fight has none.
      const pm = opts.poisonMult, bm = opts.burnMult;
      const sp = new Space(rules, { depth: opts.depth, quality: opts.quality, allowEpic: false, allowReforge: opts.reforge, allowMythic: !opts.noMythic, variants: opts.variants, noVariants: opts.noVariants, forged: opts.forged, usePet: false, hunt: true, excludeSchools: opts.avoidSchools });
      log(`Hunt from the Legendary catalog${opts.noMythic ? ', no Mythics' : ''}${opts.variants === false ? ', no Legendary variants' : ''}, reforge ${opts.reforge ? 'on' : 'off'}, items at depth ${opts.depth} / ${opts.quality}%${pm !== 1 ? `, Poison x${pm}` : ''}${bm !== 1 ? `, Burn x${bm}` : ''}${opts.steady ? ', Highest damage per round (typical damage of each round, not lucky runs)' : ''}, ${opts.budget} fights (Hunt boss: 10 rounds, no pet)`);
      const target = { kind: 'hunt', poisonMult: pm, burnMult: bm, steady: opts.steady };
      const cont = opts.cont && opts.cont.genomes ? { seedGenomes: opts.cont.genomes } : {};
      const r0 = opts.skipSearch ? { genome: opts.cont.genomes[0] } : await optimizeBuild(Object.assign({ pool, space: sp, opponents: [], seeds: [], budget: searchBudget, shouldStop, label: 'Hunt build', target, stateRef: j.stateRef, state: opts.restore || null,
        onProgress: (p) => { onProgress(p); if (j.progress) j.progress.damage = p.damage; } }, cont));
      j.searchDone = r0.genome;
      if (!shouldStop() && opts.reforge) {
        const c = await cleanForDamage({ pool, space: sp, genome: r0.genome, target });
        if (c.fights) {
          log(`Off-school Mastery reforges: ${c.kept ? 'turned into damage stats' : 'kept, the damage stats did worse'} (${dmgN(c.damageBefore)} -> ${dmgN(c.damageAfter)}, ${c.fights} fights)`);
          r0.genome = c.genome;
        }
      }
      const seed0 = Math.floor(Math.random() * 1e9);
      r0.genome = oneOfEach(sp, r0.genome, log);
      const fin = await Promise.all([0, 1, 2, 3].map((k) => pool.run({ op: 'huntGenome', genome: r0.genome, n: 25, seed0: seed0 + k * 25, poisonMult: pm, burnMult: bm, detail: k === 0, perRound: true })));
      const n = fin.reduce((a, x) => a + x.n, 0), tot = fin.reduce((a, x) => a + x.total, 0), sq = fin.reduce((a, x) => a + x.sq, 0);
      const mean = tot / n, se = Math.sqrt(Math.max(0, sq / n - mean * mean)) / Math.sqrt(n);
      const steady = steadyDamage([].concat(...fin.map((x) => x.rounds || [])));
      const m = await pool.one({ op: 'materialize', genome: r0.genome });
      const by = {};
      const det = fin[0].detail || { damage: {} };
      const dsum = Object.values(det.damage || {}).reduce((a, v) => a + v, 0) || 1;
      for (const [k, v] of Object.entries(det.damage || {})) by[k] = v / dsum;
      const kits = [{ name: 'Hunt build', slots: m.slots, pet: null, damage: mean, se, perRound: mean / 10, steady, items: {}, reforges: [], byType: by }];
      j.result = { mode: 'hunt', catalog: true, kits, damage: mean, se, steady, steadyScored: opts.steady, n, reforge: opts.reforge, build: null, inventoryCount: 0, code: exportCode('Hunt build', kits), genomes: [r0.genome] };
      log(`Done: ${dmgN(mean)} ± ${dmgN(se)} damage over ${n} fights (${dmgN(mean / 10)} per round; a typical run, round by round: ${dmgN(steady)}), Legendary catalog`);
    } else if (opts.mode === 'hunt') {
      // Hunt: the Hunt boss is a dummy that hits for about 1 (on-hit
      // effects fire, you stay at full Health) - 10 rounds at depth 1, no
      // pet - so the score is damage dealt. The items
      // come from the player's inventory (OCR / codes); hunt.js picks them.
      const inv = opts.inventory;
      // (Legendary variants by effect id: their family, for the Cursed limit)
      const variantFamily = Object.fromEntries(rules.templates.filter((t) => t.variant).map((t) => [t.effectId, t.variant]));
      const pm = opts.poisonMult, bm = opts.burnMult;
      log(`Hunt: ${inv.length} items, reforge ${opts.reforge ? 'on' : 'off'}${opts.onlyLegendary ? ', only Legendary' : ''}${opts.noMythic ? ', no Mythics' : ''}${opts.variants === false ? ', no Legendary variants' : ''}${pm !== 1 ? `, Poison x${pm}` : ''}${bm !== 1 ? `, Burn x${bm}` : ''}${opts.steady ? ', Highest damage per round (typical damage of each round, not lucky runs)' : ''}, ${opts.budget} fights (Hunt boss: 10 rounds, no pet, it hits for about 1, so on-hit effects such as the Thorns reflect fire, and you stay at full Health)`);
      let lastLog = 0;
      // (schools to avoid: no item with an effect of theirs)
      const avoidFx = new Set(rules.templates.filter((t) => t.effectId && space.avoided(t.id)).map((t) => t.effectId));
      // (Legendary variants turned off one by one)
      (opts.noVariants || []).forEach((id) => avoidFx.add(id));
      const r = await optimizeHunt({ pool, inventory: inv, reforge: opts.reforge, noMythic: opts.noMythic, onlyLegendary: opts.onlyLegendary, variants: opts.variants !== false, variantFamily, avoidFx, poisonMult: pm, burnMult: bm, steady: opts.steady, budget: opts.budget, shouldStop,
        start: opts.cont ? opts.cont.build : null,
        onProgress: (p) => {
          const prog = j.progress = { label: p.label, gen: p.gen, fights: p.fights, budget: opts.budget, damage: p.damage, tuning: false, archetype: j.progress && j.progress.archetype };
          pushLive(j.live.series, { t: Date.now() - j.started, fights: p.fights, gen: p.gen, label: p.label || '', damage: p.damage });
          if (p.build) j.ckpt.build = p.build;
          // Archetype of the build being tried (its items, as made).
          const k = JSON.stringify(p.build);
          if (!archCache.has(k)) {
            const b = {}; for (const [s, x] of Object.entries(p.build || {})) if (x) b[s] = { item: inv[x.i], rf: x.rf || null };
            archCache.set(k, pool.one({ op: 'huntBuild', build: b }).then((m) => pool.one({ op: 'schools', build: m })).then((sc) => sc.map((x) => x.toUpperCase()).join(' ') || 'no school').catch(() => ''));
          }
          const arch = archCache.get(k);
          arch.then((a) => { if (a) prog.archetype = a; });
          if (p.label !== 'Kick' || Date.now() - lastLog > 15000) { lastLog = Date.now(); arch.then((a) => log(`${withArch('Hunt build', a)} · ${p.label} · round ${p.gen} · ${p.fights} fights · best ${dmgN(p.damage)} damage${opts.steady ? ' (round by round)' : ''}`)); }
        } });
      const b = await pool.one({ op: 'huntBuild', build: r.buildItems });
      const reforges = [];
      const items = {};
      for (const s of HUNT_SLOTS) {
        const x = r.build[s]; if (!x) continue;
        const it = inv[x.i];
        items[s] = { i: x.i, name: it.name, rarity: it.rarity };
        if (x.rf) {
          const jb = b.slots[s];
          const idx = x.rf[0];
          reforges.push({ slot: s, name: it.name, from: it.stats[idx] && it.stats[idx].id, fromValue: it.stats[idx] && it.stats[idx].value, to: x.rf[1], value: jb ? Number(jb.affixValues[idx]) : null });
        }
      }
      const by = {};
      const det = r.detail || { damage: {} };
      const tot = Object.values(det.damage || {}).reduce((a, v) => a + v, 0) || 1;
      for (const [k, v] of Object.entries(det.damage || {})) by[k] = v / tot;
      const kits = [{ name: 'Hunt build', slots: b.slots, pet: null, damage: r.damage, se: r.se, perRound: r.damage / 10, steady: r.steady, items, reforges, byType: by }];
      j.result = { mode: 'hunt', kits, damage: r.damage, se: r.se, steady: r.steady, steadyScored: opts.steady, n: r.n, reforge: opts.reforge, build: r.build, inventoryCount: inv.length, code: exportCode('Hunt build', kits), genomes: null };
      log(`Done: ${dmgN(r.damage)} ± ${dmgN(r.se)} damage over ${r.n} fights (${dmgN(r.damage / 10)} per round; a typical run, round by round: ${dmgN(r.steady)})${reforges.length ? `, ${reforges.length} reforges` : ''}`);
    } else if (opts.mode === 'depth') {
      // Depth push: one build against the Depth fight at targetDepth; an
      // optional loaded build is a starting point.
      if (opts.checkOnly) return await checkDepthBuild({ pool, j, opts, opp, log, shouldStop });
      const seeds = opp && opp.kits ? opp.kits.slice(0, 3) : [];
      // Depth bosses (Gatekeepers every 100 depths, Major every 500, Region
      // Guardian every 1,000, each with a trait that resists a school): with
      // the switch on, the fights go round the next 6 boss depths (6 traits);
      // off, a boss depth is moved one deeper so normal monsters are fought.
      // Regions to check: the fights go round one depth in each region theme
      // picked (instead of the bosses - one or the other)
      // Boss trait picked (Custom enemy): one boss depth from Depth to
      // push on with that trait (85% less damage of one kind) - instead of
      // the regions or the round of Depth bosses
      const bossAt = null;
      const regs = opts.regions && opts.regions.length ? await regionDepths(pool, opts.targetDepth, opts.regions) : [];
      const regionList = regs.length ? regs.map((r) => ({ ...r, depth: r.depth % 100 === 0 ? r.depth + 1 : r.depth })) : null;
      const bossDepths = regionList ? regionList.map((r) => r.depth) : opts.bosses ? [0, 1, 2, 3, 4, 5].map((i) => Math.ceil(opts.targetDepth / 100) * 100 + 100 * i) : null;
      // (the target depth's region, as the game has it)
      try {
        const ri = (await pool.one({ op: 'regions', depths: [opts.targetDepth] }))[0];
        if (ri && ri.name) log(`Depth ${opts.targetDepth}: ${ri.icon ? ri.icon + ' ' : ''}${ri.name} (region ${ri.index}${ri.band ? ', ' + ri.band : ''})${ri.enemyName ? ' - ' + ri.enemyName : ''}${ri.badges.length ? ': ' + ri.badges.map((x) => `${x.title} - ${x.body}`).join('; ') : ': no region rules'}`);
      } catch (e) { /* only a note */ }
      if (regionList) log(`Regions to check: the fights go round ${regionList.map((r) => `${r.info.name} at ${r.depth} (${r.info.badges.map((x) => x.title.replace(/^.* — /, '')).join(', ') || 'no rules'})`).join('; ')}${opts.bosses ? ' - Depth bosses is off while regions are picked' : ''}`);
      const fightDepth = bossAt || (!opts.bosses && opts.targetDepth % 100 === 0 ? opts.targetDepth + 1 : opts.targetDepth);
      if (bossAt) { const bt = ENC_OPTS.bossTraits.find((t) => t.id === opts.bossTrait); log(`Boss trait ${bt ? bt.name + ' (' + bt.text + ')' : opts.bossTrait}: the fights are at boss depth ${bossAt}`); }
      // Custom enemy (checkboxes): every combination of the parts picked, a
      // scenario each { depth, custom }; the fights go round them. With
      // Regions to check / Depth bosses: each of those depths times the
      // combinations; a boss trait: the first boss depth with it instead.
      let scen = null;
      if (opts.enemy) {
        const E = opts.enemy, O = ENC_OPTS;
        const nameOf = (list, id, d) => (id === 'depth' ? d : id === 'none' ? 'None' : id === 'monster' ? 'Monster' : (list.find((x) => x.id === id) || {}).name || id);
        const bases = regionList ? regionList.map((r) => ({ depth: r.depth, where: r.info.name })) : bossDepths ? bossDepths.map((d) => ({ depth: d, where: `Boss ${d}` })) : [{ depth: fightDepth, where: null }];
        scen = [];
        for (const bt of E.boss) {
          let here = bases;
          if (bt !== 'off') {
            const bd = await pool.one({ op: 'bossDepth', depth: opts.targetDepth, trait: bt });
            if (!bd) { log(`No boss depth with ${bt} from ${opts.targetDepth} on - left out`); continue; }
            here = [{ depth: bd, where: null }];
          }
          for (const b of here) for (const th of E.theme) for (const tr of E.trait) for (const ti of E.tier) {
            const cu = {};
            if (th !== 'depth') cu.theme = th; if (tr !== 'depth') cu.trait = tr; if (ti !== 'depth') cu.tier = ti; if (E.abilities) cu.abilities = E.abilities;
            scen.push({ depth: b.depth, custom: Object.keys(cu).length ? cu : null,
              label: { where: b.where, boss: bt === 'off' ? 'Off' : nameOf(O.bossTraits, bt), theme: nameOf(O.themes, th, "Depth's own"), trait: nameOf(O.traits, tr, "Depth's own"), tier: nameOf(O.tiers, ti, "Depth's own"), depth: b.depth } });
          }
        }
        if (!scen.length) scen = null;
        if (scen) {
          const dims = ['where', 'boss', 'theme', 'trait', 'tier'].filter((k) => new Set(scen.map((x) => x.label[k])).size > 1);
          log(`Custom enemy: ${scen.length} combination${scen.length === 1 ? '' : 's'}${dims.length ? ` (${dims.join(' × ')})` : ''}${E.abilities ? `, boss abilities ${E.abilities.length ? E.abilities.join(', ') : 'none'}` : ''} - the fights go round them`);
          if (scen.length === 1) { try { const ci = (await pool.one({ op: 'regions', depths: [scen[0].depth], custom: scen[0].custom }))[0]; if (ci) log(`  ${ci.label || '-'}${ci.badges.length ? ' - ' + ci.badges.map((x) => `${x.title}: ${x.body}`).join('; ') : ''}`); } catch (e) { /* only a note */ } }
        }
      }
      j.scen = scen;
      if (opts.custom) {
        try {
          const ci = (await pool.one({ op: 'regions', depths: [fightDepth], custom: opts.custom }))[0];
          if (ci) j.customInfo = { label: ci.label, enemyName: ci.enemyName, badges: ci.badges, depth: fightDepth };
          if (ci) log(`Custom enemy${regionList || bossDepths ? ' (at each depth fought)' : ''}: ${ci.label || '-'}${ci.badges.length ? ' - ' + ci.badges.map((x) => `${x.title}: ${x.body}`).join('; ') : ''}`);
        } catch (e) { /* only a note */ }
      }
      log(`Depth push at depth ${opts.targetDepth}${opts.mainSchool ? `, main school ${opts.mainSchool}` : ''}${opts.maxRounds ? `, kill within ${opts.maxRounds} rounds` : ''}, damage ${Math.round(opts.wDamage * 100)} / survivability ${Math.round(opts.wSurv * 100)}, items at depth ${opts.depth}, ${opts.budget} fights`);
      if (bossDepths && !regionList) log(`Depth bosses: fights go round the boss depths ${bossDepths.join(', ')} (one of each trait)`);
      else if (!bossAt && fightDepth !== opts.targetDepth) log(`Depth ${opts.targetDepth} is a boss depth (every 100); normal monsters are fought at ${fightDepth}. Turn on Depth bosses to fight the bosses.`);
      const target = { kind: 'depth', depth: fightDepth, depths: scen ? null : bossDepths, scenarios: scen ? scen.map((x) => ({ depth: x.depth, custom: x.custom })) : null, custom: opts.custom || null, wDamage: opts.wDamage, wSurv: opts.wSurv, wActions: opts.wActions || 0, fast: opts.wDamage > 0, maxRounds: opts.maxRounds };
      if (opts.wActions > 0) log(`Fewer actions a round: weight ${Math.round(opts.wActions * 100)} (log lines a round - attacks, hits, effects that trigger)`);
      // Reach check (the frontier tax): more than 55 depths past the kit's
      // Power, monsters get x1.0075 stronger per extra depth.
      try {
        const st = await pool.one({ op: 'stats', genome: space.themed() });
        const gear = st.taxDepth || opts.depth;
        const over = opts.targetDepth - gear - 55;
        if (over > 0) {
          const f = Math.pow(1.0075, over);
          const fTxt = f >= 1e6 ? f.toExponential(1) : f.toFixed(f < 10 ? 2 : 0);
          log(`Note: items at depth ${opts.depth} give Power ~${Math.round(gear)}; depth ${opts.targetDepth} is ${Math.round(over)} past Power + 55, monsters about x${fTxt} stronger.${f > 50 ? ' Probably out of reach: raise Item depth.' : ''}`);
        }
      } catch (e) { /* only a note */ }
      // (counted over the whole run: the school sweep restarts generations)
      let warned = false, gens = 0, anyWin = false;
      const onProgressDepth = (p) => {
        onProgress(p);
        gens++; anyWin = anyWin || p.winRate > 0;
        if (!warned && gens >= 5 && !anyWin) {
          warned = true;
          log(`Warning: no build has won a fight at depth ${opts.targetDepth} after ${gens} generations - the depth may be out of reach for items at depth ${opts.depth}.`);
        }
      };
      // All schools builds: a build for each school (Main school set to
      // it), Fights each, one after the other; the result lists them all,
      // best first, each with its own code.
      if (opts.allSchools) {
        const list = opts.allSchools, done = (opts.allDone || []).slice();
        j.ckpt.allDone = done;
        log(`All schools builds: ${list.length} schools (${list.join(', ')}), ${opts.budget} fights each${tuneBudget ? ` + ${tuneBudget} tuning` : ''}${done.length ? ` (resumed: ${done.map((x) => x.school).join(', ')} already done)` : ''}`);
        const kits = [];
        for (let i = 0; i < list.length && !shouldStop(); i++) {
          const school = list[i], Sc = school[0].toUpperCase() + school.slice(1);
          const sp = makeSpace(school);
          let genome = (done.find((x) => x.school === school) || {}).genome;
          if (!genome) {
            log(`${Sc}: searching (${i + 1} of ${list.length})`);
            const r0 = await optimizeBuild({ pool, space: sp, opponents: [], seeds, budget: opts.budget, onProgress: (p) => onProgressDepth(Object.assign({}, p, { kit: i + 1 })), shouldStop, label: Sc, target });
            genome = r0.genome;
            if (!shouldStop()) {
              const c = await cleanForDamage({ pool, space: sp, genome, target });
              if (c.fights && c.kept) genome = c.genome;
              genome = (await tuneOne(genome, target, `${Sc} · Tune`, sp)).genome;
              genome = oneOfEach(sp, genome, () => {});
            }
            if (shouldStop()) { if (genome) done.push({ school, genome, partial: true }); break; }
            done.push({ school, genome });
          }
          const fin = await depthFinal(pool, genome, target, bossDepths);
          const m = await pool.one({ op: 'materialize', genome });
          const schools = await pool.one({ op: 'schools', genome });
          const regAt = (d) => (regionList || []).find((x) => x.depth === +d);
          const k = { name: `${Sc} · Depth ${opts.targetDepth}`, byScen: scenRows(fin), school, mastery: schools.map((x) => x.toUpperCase()).join(' '), schools, slots: m.slots, pet: m.pet, genome,
            winRate: fin.wins / fin.n, rounds: fin.wins ? fin.winRounds / fin.wins : null, actions: fin.rounds > 0 && fin.lines > 0 ? fin.lines / fin.rounds : null, hpLeft: fin.hpLeft != null ? fin.hpLeft / fin.n : null, n: fin.n,
            perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.wins / fin.n }],
            bosses: fin.byDepth ? Object.entries(fin.byDepth).map(([d, b]) => ({ depth: +d, trait: regAt(d) ? regAt(d).info.name : b.trait, color: regAt(d) ? regAt(d).info.color : b.color || null, winRate: b.wins / b.n, rounds: b.wins ? b.winRounds / b.wins : null, n: b.n })) : null };
          k.code = exportCode(k.name, [k]);
          kits.push(k);
          log(`  ${Sc}: ${(k.winRate * 100).toFixed(1)}% ${opts.maxRounds ? `kills within ${opts.maxRounds} rounds` : 'wins'}${k.rounds != null ? `, ${k.rounds.toFixed(2)} rounds per kill` : ''}${k.actions != null ? `, ${k.actions.toFixed(1)} actions a round` : ''} (${k.mastery || 'no school'})${k.bosses ? ' | ' + k.bosses.map((b) => `${b.trait || b.depth} ${(b.winRate * 100).toFixed(0)}%`).join(', ') : ''}`);
        }
        // best first: wins, then fewer rounds per kill
        kits.sort((a, b) => b.winRate - a.winRate || (a.rounds == null ? 1e9 : a.rounds) - (b.rounds == null ? 1e9 : b.rounds));
        for (const k of kits) k.analysis = await analysisOf(pool, makeSpace(k.school), k.genome, target, null).catch(() => null);
        const genomes = kits.map((k) => k.genome);
        kits.forEach((k) => { delete k.genome; });
        j.result = { mode: 'depth', allSchools: true, targetDepth: opts.targetDepth, fightDepth, custom: opts.custom || null, customInfo: j.customInfo || null, scenarios: j.scen ? j.scen.map((x) => x.label) : null, scen0: j.scen ? { depth: j.scen[0].depth, custom: j.scen[0].custom } : null, bossTrait: opts.bossTrait || null, bosses: null, regions: regionList ? regionList.map((x) => ({ theme: x.theme, depth: x.depth, name: x.info.name })) : null, wDamage: opts.wDamage, wSurv: opts.wSurv, fast: opts.wDamage > 0, wActions: opts.wActions || 0, maxRounds: opts.maxRounds,
          kits, code: kits.length ? kits[0].code : '', genomes };
        log(`Done: ${kits.length} of ${list.length} schools${kits.length ? ` - best ${kits[0].school} ${(kits[0].winRate * 100).toFixed(1)}%` : ''}`);
        return;
      }
      const cont = opts.cont ? { seedGenomes: opts.cont.genomes } : {};
      // No Main school: first a short search led by each school (40% of
      // the fights), then the full search from the best three.
      const sweep = !opts.mainSchool && !opts.cont && !opts.restore && !opts.skipSearch && (searchBudget >= 5000 || opts.sweepDone);
      if (sweep) log(`School sweep: ${Math.floor(searchBudget * 0.4 / (10 - (opts.avoidSchools || []).length))} fights per school, then the search from the best three${opts.sweepDone ? ` (resumed: ${opts.sweepDone.map((x) => x.school).join(', ')} already done)` : ''}`);
      j.ckpt.sweep = (opts.sweepDone || []).slice();
      const r0 = opts.skipSearch ? { genome: opts.cont.genomes[0] } : sweep
        ? await optimizeBySchools({ pool, makeSpace, budget: searchBudget, target, onProgress: onProgressDepth, shouldStop, label: 'Depth', seeds, done: opts.sweepDone,
          onSchool: (x) => (j.ckpt.sweep.push(x), 0) || log(`  ${x.school}: ${(x.winRate * 100).toFixed(0)}%${x.rounds != null ? `, ${x.rounds.toFixed(2)} rounds per kill` : ''}`) })
        : await optimizeBuild(Object.assign({ pool, space, opponents: [], seeds, budget: searchBudget, onProgress: onProgressDepth, shouldStop, label: 'Depth', target, stateRef: j.stateRef, state: opts.restore || null }, cont));
      j.searchDone = r0.genome;
      if (!(shouldStop && shouldStop())) {
        const c = await cleanForDamage({ pool, space, genome: r0.genome, target });
        if (c.fights) {
          const rr = (x) => `${Math.round(100 * x.wins / x.n)}%${x.wins && x.winFrac != null ? ', ' + (x.winFrac / x.wins).toFixed(2) + ' rounds' : ''}`;
          log(`Off-school Masteries on Epics and reforges${c.kept && c.broad ? ' (all outside the two main schools)' : c.kept ? ' (of schools no effect uses)' : ''}: ${c.kept ? 'turned into damage stats' : 'kept, the damage stats did worse'} (${rr(c.before)} -> ${rr(c.after)}, ${c.fights} fights)`);
          r0.genome = c.genome;
        }
      }
      const t = await tuneOne(r0.genome, target, 'Tune');
      t.genome = oneOfEach(space, t.genome, log);
      const fin = await depthFinal(pool, t.genome, target, bossDepths);
      const actions = fin.rounds > 0 && fin.lines > 0 ? fin.lines / fin.rounds : null;
      const r = { genome: t.genome, winRate: fin.wins / fin.n, rounds: fin.wins ? fin.winRounds / fin.wins : null, actions, perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.wins / fin.n }] };
      const regAt = (d) => (regionList || []).find((r) => r.depth === +d);
      const bosses = fin.byDepth ? Object.entries(fin.byDepth).map(([d, b]) => ({ depth: +d, trait: regAt(d) ? regAt(d).info.name : b.trait, color: regAt(d) ? regAt(d).info.color : b.color || null, blurb: regAt(d) ? regAt(d).info.badges.map((x) => x.title.replace(/^.* — /, '')).join(', ') : b.blurb || null, winRate: b.wins / b.n, rounds: b.wins ? b.winRounds / b.wins : null, hpLeft: b.hpLeft / b.n, n: b.n })) : null;
      if (bosses) bosses.forEach((b) => log(`  ${regionList ? 'region' : 'boss'} ${b.depth}${b.trait ? ' (' + b.trait + ')' : ''}: ${(b.winRate * 100).toFixed(0)}%${b.rounds != null ? `, ${b.rounds.toFixed(2)} rounds` : ''}, ${(b.hpLeft * 100).toFixed(0)}% Health left`));
      const m = await pool.one({ op: 'materialize', genome: r.genome });
      const kits = [{ name: `Depth ${opts.targetDepth} build`, byScen: scenRows(fin), slots: m.slots, pet: m.pet, winRate: r.winRate, rounds: r.rounds, actions: r.actions, perOpponent: r.perOpponent,
        analysis: await analysisOf(pool, space, r.genome, target, t) }];
      j.result = { mode: 'depth', targetDepth: opts.targetDepth, fightDepth, custom: opts.custom || null, customInfo: j.customInfo || null, scenarios: j.scen ? j.scen.map((x) => x.label) : null, scen0: j.scen ? { depth: j.scen[0].depth, custom: j.scen[0].custom } : null, bossTrait: opts.bossTrait || null, bosses, regions: regionList ? regionList.map((x) => ({ theme: x.theme, depth: x.depth, name: x.info.name })) : null, wDamage: opts.wDamage, wSurv: opts.wSurv, fast: opts.wDamage > 0, wActions: opts.wActions || 0, actions: r.actions, maxRounds: opts.maxRounds, kits, code: exportCode(`Depth ${opts.targetDepth} build`, kits), genomes: [r.genome] };
      log(`Done: ${(r.winRate * 100).toFixed(1)}% ${opts.maxRounds ? `kills within ${opts.maxRounds} rounds` : 'wins'} at ${scen ? `${scen.length} Custom enemy combinations` : regionList ? 'the picked regions' : bossDepths ? 'the depth bosses' : 'depth ' + fightDepth}${r.rounds != null ? `, ${r.rounds.toFixed(2)} rounds per kill` : ''}${r.actions != null ? `, ${r.actions.toFixed(1)} actions a round` : ''} over ${r.perOpponent[0].n} fights`);
    } else if (opts.mode === 'league') {
      await leagueJob({ pool, j, opts, opp, log, shouldStop, space, makeSpace });
    } else if (opts.mode === 'lineup' && opts.lineupCheck) {
      await checkLineups({ pool, j, opts, opp, log, shouldStop });
    } else if (opts.mode === 'lineup' && opts.targetSeries != null) {
      // Target series: a lineup that wins about that share of the series
      // (no cleaning or tuning after it - both push the series up).
      log(`Lineup at a series win chance of ${(opts.targetSeries * 100).toFixed(0)}% vs ${opp.kits.length} kit(s) of ${opp.name}, ${opts.targetUntil ? `until it gets there - rounds of ${opts.budget} fights${opts.fightCap ? ` (at most ${opts.fightCap} fights)` : ' (or until you stop it)'}` : `${opts.budget} fights`}${opts.mine ? `, from ${opts.mine.name}` : ''}`);
      const start = opts.cont && opts.cont.genomes && opts.cont.genomes.length === 3 ? opts.cont.genomes : opts.mine ? opts.mine.kits.slice(0, 3).map((k) => { try { return space.repair(space.fromJb(k), []); } catch (e) { return null; } }).filter(Boolean) : null;
      const L = await targetLineup({ pool, space, opponentKits: opp.kits, goal: opts.targetSeries, budget: opts.budget, startGenomes: start, shouldStop, onProgress, onNote: log, kitsRef: j.kitsRef, until: !!opts.targetUntil, cap: opts.fightCap || null });
      const kits = [];
      for (let i = 0; i < L.kits.length; i++) {
        const m = await pool.one({ op: 'materialize', genome: L.kits[i].genome });
        const schools = await pool.one({ op: 'schools', genome: L.kits[i].genome });
        kits.push({ name: `Kit ${i + 1}`, mastery: schools.map((x) => x.toUpperCase()).join(' '), slots: m.slots, pet: m.pet, schools, winRate: L.kits[i].winRate, perOpponent: L.kits[i].perOpponent });
      }
      j.result = { mode: 'lineup', targetSeries: opts.targetSeries, targetUntil: !!opts.targetUntil, reached: !!L.reached, rounds: L.rounds, used: L.used, kits, matrix: L.matrix, series: L.series, opponentKits: opp.kits.map((k) => k.name),
        lineups: lineupsOf(opp).length > 1 ? lineupsOf(opp).map((x, i) => ({ name: x.name, n: x.n, series: L.seriesBy ? L.seriesBy[i] : null })) : null,
        code: exportCode(`Lineup at ${(opts.targetSeries * 100).toFixed(0)}% series`, kits), genomes: null };
      log(`Done: series win chance ${(L.series * 100).toFixed(1)}% (target ${(opts.targetSeries * 100).toFixed(0)}%)`);
    } else if (opts.mode === 'lineup') {
      let L;
      const library = opts.useLibrary !== false && !opts.noCopies ? kitLibrary(opts.ownOnly ? opts.owner || '' : null) : null;
      // Their lineup breaking the game's rule (an effect in two kits, as
      // lineups made before the rule could): ours follow it, so a kit of
      // ours goes without what two of theirs share - worth knowing.
      {
        const seen = new Map(), shared = new Set();
        opp.kits.forEach((k, i) => { let effs = []; try { effs = space.effects(space.fromJb(k)); } catch (e) { /* not convertible */ } effs.forEach((e) => { const key = `${k.lu || 0}:${e}`; if (seen.has(key) && seen.get(key) !== i) shared.add(e); else seen.set(key, i); }); });
        if (shared.size) log(`Note: their lineup has effects in two kits (${[...shared].join(', ')}), which the game does not allow; your kits keep each effect in one kit, so expect a kit of yours to trail.`);
      }
      // A kit that shared an archetype (identity school) or an effect with
      // another kit when its search began (polishKit replaces it).
      const archNote = (k, rr) => (rr.illegal ? (rr.kept ? `Kit ${k + 1} shared an archetype or effect with another kit - replaced (series estimate ${(rr.after * 100).toFixed(1)}%)` : `Kit ${k + 1} shares an archetype or effect with another kit and no legal build was found - rerun it from scratch`) : '');
      // A lineup to go on from: no effect in two kits (older results could
      // have some; later kits give them up).
      const fixDupes = (gs) => {
        const u = uniqueLineup(space, gs);
        u.fixed.forEach((f) => log(`Kit ${f.kit + 1} shared ${f.effects.join(', ')} with an earlier kit - replaced before the search`));
        return u.genomes;
      };
      if (opts.rerun && opts.rerun.kit === 'all') {
        // Rerun every kit in turn (from where it is, or from scratch), the
        // other two fixed each time; fights split between the kits.
        const genomes = fixDupes(opts.rerun.genomes);
        const fresh = !!opts.rerun.fresh;
        log(`Rerun all kits${fresh ? ' from scratch' : ''} vs ${opp.kits.length} kit(s) of ${opp.name}: ${opts.budget} fights, kit by kit (more to the kits the series gains most from)`);
        L = await rerunAllKits({ noCopies: opts.noCopies, pool, space, opponentKits: opp.kits, genomes, budget: searchBudget, tuneBudget, fresh, onProgress, shouldStop, kitsRef: j.kitsRef,
          onKit: (k, r, share) => log(archNote(k, r) || (r.kept ? `Kit ${k + 1} replaced (${Math.round(share * 100)}% of the fights left): series ${(r.before * 100).toFixed(1)}% -> ${(r.after * 100).toFixed(1)}% (estimate)` : `Kit ${k + 1} kept (${Math.round(share * 100)}% of the fights left): nothing better found`)) });
      } else if (opts.cont) {
        // Continue: every kit searched again from where it is (the others
        // fixed each time), then tuned.
        const genomes = fixDupes(opts.cont.genomes);
        log(`Continue the lineup vs ${opp.name}: ${opts.budget} more fights, kit by kit (more to the kits the series gains most from)`);
        L = await rerunAllKits({ noCopies: opts.noCopies, pool, space, opponentKits: opp.kits, genomes, budget: searchBudget, tuneBudget, fresh: false, onProgress, shouldStop, kitsRef: j.kitsRef,
          onKit: (k, r, share) => log(archNote(k, r) || (r.kept ? `Kit ${k + 1} improved (${Math.round(share * 100)}% of the fights left, series estimate ${(r.after * 100).toFixed(1)}%)` : `Kit ${k + 1} kept (${Math.round(share * 100)}% of the fights left)`)) });
      } else if (opts.rerun) {
        const { kit, fresh } = opts.rerun;
        const genomes = fixDupes(opts.rerun.genomes);
        log(`Rerun kit ${kit + 1}${fresh ? ' from scratch' : ''} vs ${opp.kits.length} kit(s) of ${opp.name}, ${opts.budget} fights (the other kits stay)`);
        L = await rerunLineupKit({ noCopies: opts.noCopies, library: null, pool, space, opponentKits: opp.kits, genomes, k: kit, budget: searchBudget, tuneBudget, fresh, onProgress, shouldStop, kitsRef: j.kitsRef });
        log(archNote(kit, L.rerun) || (L.rerun.kept ? `Kit ${kit + 1} replaced: series ${(L.rerun.before * 100).toFixed(1)}% -> ${(L.rerun.after * 100).toFixed(1)}% (estimate)`
          : `Kit ${kit + 1} kept: nothing better found (best ${(L.rerun.after * 100).toFixed(1)}% vs ${(L.rerun.before * 100).toFixed(1)}% now)`));
      } else if (opts.ladder) {
        // Ladder: lineup 1 against their lineup, then each next lineup is
        // searched against the one before and kept only if it beats it
        // (series win chance over 100 fights per pairing) and does not
        // lose to the ones before that (so it does not go round in
        // circles: A beaten by B beaten by C beaten by A).
        const rounds = opts.ladderRounds, per = Math.floor(searchBudget / rounds), tunePer = Math.floor(tuneBudget / rounds);
        log(`Ladder: ${rounds} lineups of ${per} fights. Lineup 1 vs ${opp.kits.length} kit(s) of ${opp.name}, then each next one has to beat the one before`);
        const asKits = (lu, r) => Promise.all(lu.kits.map((k, i) => pool.one({ op: 'materialize', genome: k.genome }).then((m) => ({ name: `L${r} kit ${i + 1}`, slots: m.slots, pet: m.pet }))));
        const tag = (r) => (p) => onProgress(Object.assign(p, { label: `Lineup ${r} · ${p.label}` }));
        L = await optimizeLineup({ pool, space, makeSpace, opponentKits: opp.kits, budget: per, tuneBudget: tunePer, onProgress: tag(1), shouldStop, freeSchools: opts.freeSchools, together: opts.together, noCopies: opts.noCopies, minKit: opts.minKit, onNote: log, kitsRef: j.kitsRef, library });
        let champ = { r: 1, L, kits: await asKits(L, 1) };
        const past = [];
        log(`Lineup 1: series ${(L.series * 100).toFixed(1)}% vs ${opp.name}`);
        for (let r = 2; r <= rounds && !shouldStop(); r++) {
          const cand = await optimizeLineup({ pool, space, makeSpace, opponentKits: champ.kits, budget: per, tuneBudget: tunePer, onProgress: tag(r), shouldStop, freeSchools: opts.freeSchools, together: opts.together, noCopies: opts.noCopies, minKit: opts.minKit, onNote: log, kitsRef: j.kitsRef, library });
          if (shouldStop()) break;
          const vsChamp = cand.series;
          const vsPast = await Promise.all(past.slice(-3).map((pk) => finishLineup(pool, pk, cand.kits).then((x) => x.series)));
          const worstPast = vsPast.length ? Math.min(...vsPast) : 1;
          if (vsChamp > 0.5 && worstPast >= 0.45) {
            past.push(champ.kits);
            champ = { r, L: cand, kits: await asKits(cand, r) };
            log(`Lineup ${r} beats lineup ${r - 1}: series ${(vsChamp * 100).toFixed(1)}%${vsPast.length ? `, vs the ones before at worst ${(worstPast * 100).toFixed(1)}%` : ''} - it is the new best`);
          } else log(`Lineup ${r} kept out: series ${(vsChamp * 100).toFixed(1)}% vs lineup ${champ.r}${vsPast.length ? `, at worst ${(worstPast * 100).toFixed(1)}% vs the ones before` : ''}; lineup ${champ.r} stays the best`);
        }
        // The result: the best lineup, its matrix against their lineup.
        L = await finishLineup(pool, opp.kits, champ.L.kits);
        log(`Ladder done: lineup ${champ.r} of ${rounds} is the best`);
      } else {
        if (lineupsOf(opp).length > 1) log(`Against ${lineupsOf(opp).length} lineups (${lineupsOf(opp).map((x) => x.name).join(', ')}): scored by the average of the series win chance against each`);
        log(`Lineup vs ${opp.kits.length} kit(s) of ${opp.name}, ${opts.budget} fights${opts.counter ? ', counter search' : ''}${opts.noCopies ? `, new builds (their kits only as opponents, at most ${opts.maxShared} effects in common with any of them)` : opts.freeSchools ? ', free schools' : ''}${opts.together && !opts.noCopies ? ', kits built together' : ''}${opts.tries > 1 ? `, ${opts.tries} tries` : ''}`);
        // Counter search: every school against each of their kits, then the
        // best three by series (search.js counterLineup).
        if (opts.counter) L = await counterLineup({ noCopies: !!opts.noCopies, pool, space, makeSpace, opponentKits: opp.kits, budget: searchBudget, tuneBudget, onProgress, shouldStop, onNote: log, kitsRef: j.kitsRef, library });
        // New builds only: the lineup is drafted (draftLineup) - every
        // school searched alone, the best three longer, the effects two
        // kits hold dealt out, each kit settled with the others' barred.
        // (The search from new school mixes that was here ended at a
        // series of 0% against the top Arena lineup on 300,000 fights:
        // one good kit, two that won nothing.)
        if (!opts.counter && opts.noCopies) {
          const D = await draftLineup({ pool, makeSpace, opponentKits: opp.kits, budget: searchBudget + tuneBudget, shouldStop, onProgress, onNote: log });
          L = await finishLineup(pool, opp.kits, D.genomes.map((g) => ({ genome: g })));
        }
        // Tries: separate searches on a share of the fights each; the one
        // with the best series win chance (100 fights per pairing) is kept.
        for (let t = 1; !opts.counter && !opts.noCopies && t <= opts.tries && !(t > 1 && shouldStop()); t++) {
          const tl = opts.tries > 1 ? (p) => onProgress(Object.assign(p, { label: `Try ${t} · ${p.label}` })) : onProgress;
          const Lt = await optimizeLineup({ pool, space, makeSpace, opponentKits: opp.kits, budget: Math.floor(searchBudget / opts.tries), tuneBudget: Math.floor(tuneBudget / opts.tries), onProgress: tl, shouldStop, freeSchools: opts.freeSchools, together: opts.together, noCopies: opts.noCopies, minKit: opts.minKit, onNote: log, kitsRef: j.kitsRef, library });
          if (opts.tries > 1) log(`Try ${t}: series ${(Lt.series * 100).toFixed(1)}%${L && Lt.series <= L.series ? ` (try ${L.tryNo} stays the best)` : ''}`);
          if (!L || Lt.series > L.series) { L = Lt; L.tryNo = t; }
        }
        if (opts.tries > 1 && !opts.counter && !opts.noCopies) log(`Kept try ${L.tryNo}`);
      }
      // Off-school Mastery lines of each kit turned into damage stats if the
      // kit does no worse against the opponent lineup (60 fights per kit).
      if (!shouldStop() && L.kits.length) {
        const tgt = { kind: 'pvp', opponents: opp.kits };
        let cleaned = 0;
        for (const k of L.kits) {
          if (shouldStop()) break;
          // (bans: the other kits' effects and schools, so the lines it
          // turns into stay off their archetypes)
          const others = L.kits.filter((x) => x !== k);
          const oSchools = (await Promise.all(others.map((x) => pool.run({ op: 'schools', genome: x.genome })))).flat();
          space.setBans(others.flatMap((x) => space.effects(x.genome)), oSchools);
          const c = await cleanForDamage({ pool, space, genome: k.genome, target: tgt, n: Math.max(20, Math.ceil(60 / opp.kits.length)) });
          if (c.kept) { k.genome = c.genome; cleaned++; }
        }
        space.setBans([], []);
        log(`Off-school Mastery lines: ${cleaned} of ${L.kits.length} kit(s) cleaned`);
      }
      const kits = [];
      for (let i = 0; i < L.kits.length; i++) {
        L.kits[i].genome = oneOfEach(space, L.kits[i].genome, log, `Kit ${i + 1}: `, L.kits.filter((x, j) => j !== i).flatMap((x) => space.effects(x.genome)));
        const m = await pool.one({ op: 'materialize', genome: L.kits[i].genome });
        const schools = await pool.one({ op: 'schools', genome: L.kits[i].genome });
        // Named like Just Build names a kit: its two identity schools.
        kits.push({ name: `Kit ${i + 1}`, mastery: schools.map((x) => x.toUpperCase()).join(' '), slots: m.slots, pet: m.pet, schools, winRate: L.kits[i].winRate, perOpponent: L.kits[i].perOpponent,
          analysis: await analysisOf(pool, space, L.kits[i].genome, { kind: 'pvp', opponents: opp.kits }, L.kits[i]) });
      }
      markLikeness(kits, opp.kits);
      // genomes: what a later rerun of one kit starts from.
      j.result = { mode: 'lineup', kits, matrix: L.matrix, series: L.series, se: L.se != null ? L.se : null, n: L.n || 100, explain: L.explain || null, scout: L.scout || null, counterTable: L.counterTable || null, opponentKits: opp.kits.map((k) => k.name), lineups: lineupsOf(opp).length > 1 ? lineupsOf(opp).map((x, i) => ({ name: x.name, n: x.n, series: L.seriesBy ? L.seriesBy[i] : null })) : null, code: exportCode('Optimized lineup', kits),
        genomes: L.kits.map((k) => k.genome) };
      log(`Done: series win chance ${(L.series * 100).toFixed(1)}%${L.se != null ? ` ± ${(L.se * 100).toFixed(1)}` : ''} (${L.n || 100} new fights a pairing)${L.seriesBy ? ` (average; ${lineupsOf(opp).map((x, i) => `${x.name} ${(L.seriesBy[i] * 100).toFixed(1)}%`).join(', ')})` : ''}`);
    } else {
      const opponents = opts.kitIndex != null && opp.kits[opts.kitIndex] ? [opp.kits[opts.kitIndex]] : [opp.kits[0]];
      const tries = opts.cont ? 1 : opts.tries;
      log(`1v1 vs ${opponents[0].name} (${opp.name}), ${opts.budget} fights${tries > 1 ? `, ${tries} tries` : ''}`);
      const target = { kind: 'pvp', opponents };
      const cont = opts.cont ? { seedGenomes: opts.cont.genomes } : {};
      // Scouting, as a lineup search does: what their build deals and lives
      // on sets the counter plan (effects drawn more often, lines wanted),
      // and the defensive lines follow its damage - Resist does nothing
      // against Attack damage.
      if (!opts.skipSearch) {
        try {
          const sc = await scoutLineup({ pool, opponentKits: opponents, n: 30, onNote: log });
          space.setCounter(sc.plan);
          const sh = (sc.profiles[0] && sc.profiles[0].shares) || {};
          if (require('./search').PHYS_CORE && (sh.attack || 0) + (sh.execute || 0) + (sh.thorn || 0) >= 0.6) { space.coreOver = ['health', 'dodgeRating', 'blockRating']; log('  their damage is mostly physical - free lines go to Health, Dodge and Block, not Resist'); }
        } catch (e) { log('Scouting skipped: ' + e.message); }
      }
      // Tries: separate searches on a share of the fights each; the build
      // that wins most of 200 new fights is kept.
      let r0 = null, best = -1, bestTry = 0;
      for (let t = 1; t <= tries && !(t > 1 && shouldStop()); t++) {
        const rt = opts.skipSearch ? { genome: opts.cont.genomes[0] } : await optimizeBuild(Object.assign({ pool, space, opponents, seeds: opts.noCopies ? [] : undefined, budget: Math.floor(searchBudget / tries), onProgress: (p) => onProgress(Object.assign(p, { kit: t })), shouldStop, label: tries > 1 ? `Try ${t}` : 'Build',
          stateRef: tries === 1 ? j.stateRef : null, state: tries === 1 ? opts.restore || null : null }, cont));
        if (tries === 1) { r0 = rt; break; }
        const chk = await pool.run({ op: 'eval', genome: rt.genome, opponent: opponents[0], n: 200 });
        log(`Try ${t}: ${(100 * chk.wins / chk.n).toFixed(1)}% over 200 new fights${chk.wins / chk.n <= best ? ` (try ${bestTry} stays the best)` : ''}`);
        if (chk.wins / chk.n > best) { best = chk.wins / chk.n; r0 = rt; bestTry = t; }
      }
      if (tries > 1) log(`Kept try ${bestTry}`);
      j.searchDone = r0.genome;
      if (!(shouldStop && shouldStop())) {
        const c = await cleanForDamage({ pool, space, genome: r0.genome, target });
        if (c.fights) {
          const rr = (x) => `${Math.round(100 * x.wins / x.n)}%${x.wins && x.winFrac != null ? ', ' + (x.winFrac / x.wins).toFixed(2) + ' rounds' : ''}`;
          log(`Off-school Masteries on Epics and reforges${c.kept && c.broad ? ' (all outside the two main schools)' : c.kept ? ' (of schools no effect uses)' : ''}: ${c.kept ? 'turned into damage stats' : 'kept, the damage stats did worse'} (${rr(c.before)} -> ${rr(c.after)}, ${c.fights} fights)`);
          r0.genome = c.genome;
        }
      }
      const t = await tuneOne(r0.genome, target, 'Tune');
      t.genome = oneOfEach(space, t.genome, log);
      const fin = await pool.run({ op: 'eval', genome: t.genome, opponent: opponents[0], n: 200 });
      const r = { genome: t.genome, winRate: fin.wins / fin.n, perOpponent: [{ n: fin.n, wins: fin.wins, winRate: fin.wins / fin.n }] };
      const m = await pool.one({ op: 'materialize', genome: r.genome });
      const kits = [{ name: 'Optimized build', slots: m.slots, pet: m.pet, winRate: r.winRate, perOpponent: r.perOpponent,
        analysis: await analysisOf(pool, space, r.genome, target, t) }];
      j.result = { mode: '1v1', kits, code: exportCode('Optimized build', kits), genomes: [r.genome] };
      log(`Done: ${(r.winRate * 100).toFixed(1)}% win rate over ${r.perOpponent[0].n} fights`);
    }
  } catch (e) {
    j.error = e.message;
    log('Error: ' + e.message);
  } finally {
    clearInterval(ckptTimer);
    // Until X%: the best round so far is kept; below the target (and not
    // stopped), another round goes on from it.
    let again = false;
    if (opts.untilScore && j.result && !j.error) {
      const sc = scoreOfArena(j.result);
      if (!j.untilBest || sc > scoreOfArena(j.untilBest)) j.untilBest = j.result;
      const best = scoreOfArena(j.untilBest);
      const round = opts.untilRound || 1;
      j.result = Object.assign({}, j.untilBest, { untilScore: opts.untilScore, untilRounds: round, reached: best >= opts.untilScore });
      if (best >= opts.untilScore) log(`Target reached in round ${round}: ${(best * 100).toFixed(1)}% (target ${Math.round(opts.untilScore * 100)}%)`);
      else if (!j.stopFlag && round < UNTIL_MAX_ROUNDS && !(opts.fightCap && (j.progress ? j.progress.fights || 0 : 0) + opts.budget > opts.fightCap)) {
        again = true;
        log(`Round ${round}: ${(sc * 100).toFixed(1)}%, best so far ${(best * 100).toFixed(1)}% - below ${Math.round(opts.untilScore * 100)}%, round ${round + 1} goes on from the best (${opts.budget.toLocaleString('en-US')} fights)`);
        Object.assign(opts, RESUME_FIELDS, { rerun: null, cont: { genomes: j.untilBest.genomes }, untilRound: round + 1, tries: 1 });
        j.untilFightsBase = j.progress && j.progress.fights != null ? j.progress.fights : (j.untilFightsBase || 0);
        j.result = null;
      } else log(`Stopped below the target: best ${(best * 100).toFixed(1)}% after ${round} round(s) (target ${Math.round(opts.untilScore * 100)}%)`);
    }
    if (again) { setImmediate(() => runJob(j)); }
    else {
      j.running = false;
      j.finished = Date.now();
      if (j.result) saveHistory(j);
      dropCheckpoint(j.id);
    }
  }
}
// (Until X%: the score of an Arena result - its series, or the 1v1 win rate)
const UNTIL_MAX_ROUNDS = 500;
function scoreOfArena(r) { return r.mode === 'lineup' ? r.series || 0 : r.mode === 'arena3' ? r.winRate || 0 : (r.kits && r.kits[0] && r.kits[0].winRate) || 0; }

// The game counts an effect once (a second item with it adds only its
// stats - checked: two Thunder Rings fight exactly as one and a plain ring
// of the same lines), so a result never keeps one twice: the search does
// not make such builds (Space.repair), and this last check before the final
// measurement replaces the item if one ever gets through.
function oneOfEach(space, genome, log, who, banned) {
  const e = space.effects(genome);
  const dup = [...new Set(e.filter((x, i) => e.indexOf(x) !== i))];
  if (!dup.length) return genome;
  const g = space.repair(JSON.parse(JSON.stringify(genome)), banned || []);
  log(`${who || ''}an effect was in two items (${dup.join(', ')}) - the second item replaced (the game counts an effect once)`);
  return g;
}

// What a Resume sets for one start only (the exact search state, a search
// already over, a Depth sweep's schools, the note) - a Continue or Rerun of
// that job starts from its result instead.
const RESUME_FIELDS = { restore: null, skipSearch: false, sweepDone: null, allDone: null, resumed: null };

// A number sent as text may have a decimal comma (104,5).
const decNum = (v) => Number(String(v == null ? '' : v).trim().replace(',', '.'));

// What a search is, in a few words (the rail, the tabs).
const MODE_NAMES = { '1v1': '1v1', lineup: 'Lineup', depth: 'Depth', hunt: 'Hunt', dungeon: 'Dungeons' };
// The kit library: builds known to be strong that searches start from.
// - meta/*.txt: full-build codes shipped with the optimizer (or dropped
//   there): Arena kits and Dungeon parties;
// - History: the kits of lineup / 1v1 results and of their opponents, and
//   the parties of Dungeons results.
const META_DIR = path.join(__dirname, 'meta');
function metaLibrary() {
  const kits = [], parties = [];
  let files = [];
  try { files = fs.readdirSync(META_DIR).filter((f) => f.endsWith('.txt')); } catch (e) { return { kits, parties }; }
  for (const f of files) {
    try {
      const o = b64json(fs.readFileSync(path.join(META_DIR, f), 'utf8').trim());
      const ks = kitsFromObject(o) || [];
      if (o && o.lineup && o.lineup.mode === 'dungeon' && ks.length >= 3) parties.push({ name: `${f.replace(/\.txt$/, '')} (${ks.slice(0, 3).map((k) => k.name).join(' / ')})`, kits: ks.slice(0, 3) });
      else ks.forEach((k) => kits.push({ slots: k.slots, pet: k.pet || null }));
    } catch (e) { console.error('meta:', f, e.message); }
  }
  return { kits, parties };
}
function historyRecords(see) {
  let files = [];
  try { files = fs.readdirSync(HISTORY_DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort(); } catch (e) { return []; }
  const out = [];
  // (the newest 400 of History, and the whole Library however old)
  const lib = new Set(libraryIds().map((id) => id + '.json'));
  const recent = files.slice(-400), take = files.filter((f) => lib.has(f) && !recent.includes(f)).concat(recent);
  for (const f of take) { try { const r = JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, f), 'utf8')); if (see == null || (r.owner || null) === see) out.push(r); } catch (e) { /* unreadable */ } }
  return out;
}
// Arena kits: History first (older to newer), the shipped ones last - the
// search takes the last ones when it caps the list.
function kitLibrary(see) {
  const out = [];
  for (const rec of historyRecords(see)) {
    const r = rec.result || {};
    if (!['lineup', '1v1', 'league', 'arena3'].includes(r.mode)) continue;
    const opp = rec.opts && rec.opts.opponent && Array.isArray(rec.opts.opponent.kits) ? rec.opts.opponent.kits : [];
    for (const k of (r.kits || []).concat(opp)) if (k && k.slots && Object.keys(k.slots).length) out.push({ slots: k.slots, pet: k.pet || null });
  }
  return out.slice(-300).concat(metaLibrary().kits);
}
// Dungeon parties: the shipped ones and the highest levels in History.
function partyLibrary(dungeonId, see) {
  const hist = [];
  for (const rec of historyRecords(see)) {
    const r = rec.result || {};
    if (r.mode !== 'dungeon' || !Array.isArray(r.kits) || r.kits.length < 3 || !r.kits.every((k) => k && k.slots)) continue;
    hist.push({ name: `${dungeonName(r.dungeonId || 'sunken_crypt')} level ${r.level} (History)`, level: r.level || 0, same: (r.dungeonId || 'sunken_crypt') === dungeonId, kits: r.kits.slice(0, 3) });
  }
  hist.sort((a, b) => (b.same - a.same) || (b.level - a.level));
  return metaLibrary().parties.concat(hist.slice(0, 5)).map((p) => {
    const runes = [];
    p.kits.forEach((k) => runes.push(k.rune && RUNE_IDS.includes(k.rune) && !runes.includes(k.rune) ? k.rune : null));
    return { name: p.name, kits: p.kits.map((k) => ({ jb: { slots: k.slots, pet: k.pet || null } })), runes };
  });
}

function titleOf(o) {
  if (!o) return '';
  const m = o.mode;
  if (m === 'depth') return o.checkOnly ? `Depth check ${o.checkDepths && o.checkDepths.length > 1 ? o.checkDepths.join(', ') : o.targetDepth}` : `Depth push ${o.targetDepth}`;
  if (m === 'dungeon' && o.checkOnly) return `${dungeonName(o.dungeonId || 'sunken_crypt')} level ${o.dungeonLevel} · party run`;
  if (m === 'dungeon') return `${dungeonName(o.dungeonId || 'sunken_crypt')} ${o.untilLevel ? `${o.dungeonLevel} -> ${o.untilLevel}` : `level ${o.dungeonLevel}${o.climb ? '+' : ''}`}`;
  if (m === 'hunt') return o.onlyLegendary ? 'Hunt (catalog)' : 'Hunt';
  if (m === 'map') return `Map ${(o.mapTargets || []).slice(0, 3).map((t) => t.key).join(', ')}${(o.mapTargets || []).length > 3 ? ` +${o.mapTargets.length - 3}` : ''} from level ${o.mapLevel}${o.rwUntilPlus != null ? ` until +${o.rwUntilPlus}` : o.rwClimb ? ' (climb)' : ''}`;
  if (m === 'arena3') return `${o.lineupCheck ? `3v3 check: ${o.mine ? o.mine.name : 'mine'} vs ` : 'Lineup 3v3 vs '}${(o.opponent && o.opponent.name) || 'their team'}`;
  if (m === 'raidwar') return `Raid Wars ${(o.rwBosses || []).slice(0, 3).join(', ')}${(o.rwBosses || []).length > 3 ? ` +${o.rwBosses.length - 3}` : ''} from +${o.rwPlus || 0}${o.rwUntilPlus != null ? ` until +${o.rwUntilPlus}` : o.rwClimb ? ' (climb)' : ''}`;
  if (m === 'league') return `League of ${o.leagueSize}, ${o.seasons} season${o.seasons === 1 ? '' : 's'}`;
  const n = o.opponent && o.opponent.name ? ` vs ${o.opponent.name}` : '';
  if (m === 'lineup' && o.lineupCheck) return `Lineup check: ${o.mine ? o.mine.name : 'mine'}${n}`;
  if (m === 'lineup' && o.targetSeries != null) return `Lineup at ${Math.round(o.targetSeries * 100)}%${o.targetUntil ? ' (until)' : ''}${n}`;
  const until = o.untilScore ? ` until ${Math.round(o.untilScore * 100)}%` : '';
  if (m === 'lineup') return `${o.rerun ? 'Rerun kit' : o.ladder ? 'Ladder' : 'Lineup'}${until}${n}`;
  return `1v1${until}${n}`;
}
function summaryOf(j, user, canStop) {
  const last = j.live && j.live.series.length ? j.live.series[j.live.series.length - 1] : null;
  return { id: j.id, mode: j.opts ? j.opts.mode : null, title: titleOf(j.opts), running: j.running, stopping: !!(j.running && j.stopFlag), engines: j.running ? j.engines : 0, own: j.running ? j.own : 0, fixed: !!j.fixed,
    progress: j.progress, headline: j.result ? headlineOf(j.result) : null, error: j.error, started: j.started, finished: j.finished || null, elapsed: ((j.finished || Date.now()) - j.started) / 1000,
    mine: (j.owner || null) === (user || null), canStop, saved: !j.running && !!j.historyId, historyId: j.historyId || null, fromHistory: !!j.fromHistory,
    // (the mini card's sparkline: the last 40 points)
    spark: j.live ? j.live.series.slice(-40).map((p) => (p.damage != null ? p.damage : p.series != null ? p.series : p.winRate)) : [], last };
}

// ---------- http ----------
function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store' });
  res.end(type ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); } });
  });
}
const MODES = ['1v1', 'lineup', 'depth', 'hunt', 'dungeon', 'league', 'raidwar', 'map', 'arena3'];
const MODE_NAME = { '1v1': '1v1', lineup: 'Lineup vs Lineup (1v1 series)', depth: 'Depth push', hunt: 'Hunt', dungeon: 'Dungeons', league: 'League', raidwar: 'Raid Wars', map: 'Map', arena3: 'Lineup vs Lineup (Arena 3v3)' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // Through the tunnel (Cloudflare adds cf-connecting-ip): only with the key.
  if (req.headers['cf-connecting-ip'] && !(SHARE_KEY && req.headers['x-optimizer-key'] === SHARE_KEY)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }
  // Through the site, users other than admins get a fights limit for a
  // search, Continue and Rerun included (a Dungeons run is 9 fights).
  const maxFights = req.headers['cf-connecting-ip'] ? Math.floor(Number(req.headers['x-optimizer-max-fights'])) || null : null;
  // Who asks, through the site (null here on this computer: may do anything).
  const viaSite = !!req.headers['cf-connecting-ip'];
  const user = viaSite ? String(req.headers['x-optimizer-user'] || '') : null;
  const admin = !viaSite || req.headers['x-optimizer-admin'] === '1';
  // May stop / change a search: whoever started it, or an admin.
  const mayAct = (j) => admin || !j || !j.owner || j.owner === user;
  // What an admin set for this user on the site (Access panel): the most
  // engines their searches may hold together and the modes they may run.
  // Admins, and this computer itself, have no limits.
  const limited = viaSite && !admin;
  const maxEngines = limited ? Math.max(0, Math.floor(Number(req.headers['x-optimizer-max-engines'])) || 0) || null : null;
  const modesHdr = limited ? req.headers['x-optimizer-modes'] : undefined;
  const allowedModes = modesHdr == null ? null : String(modesHdr).split(',').map((x) => x.trim()).filter((x) => MODES.includes(x));
  if (limited && user) { if (maxEngines) userCaps.set(user, maxEngines); else userCaps.delete(user); }
  const modeOk = (m) => !allowedModes || allowedModes.includes(m || '1v1');
  const noMode = (m) => `Your account cannot run ${MODE_NAME[m] || m} searches here${allowedModes && allowedModes.length ? ` (it can run: ${allowedModes.map((x) => MODE_NAME[x]).join(', ')})` : ''}. Ask an admin.`;
  // Whose History and finished searches this request may see: everyone's
  // (null), or only this user's.
  const see = limited ? user : null;
  const mayView = (owner) => see == null || (owner || null) === see;
  const userName = viaSite ? decodeURIComponent(String(req.headers['x-optimizer-user-name'] || '')).slice(0, 60) || null : null;
  // Every search a request starts is stamped with who asked.
  const stamp = (opts) => { opts.owner = user; opts.ownerName = userName; opts.ownOnly = limited; return opts; };
  const me = { admin, limited, maxEngines, modes: allowedModes };
  const capped = (opts, spent) => {
    if (!maxFights) return null;
    // (a check of several depths: Fights for each)
    const per = opts.mode === 'dungeon' ? 9 : opts.checkOnly && opts.checkDepths && opts.checkDepths.length ? opts.checkDepths.length
      // (a lineup check: Fights for each pairing of kits)
      : opts.lineupCheck ? opts.mine.kits.slice(0, 3).length * opts.opponent.kits.length
      // (a league: its whole plan, per Fights of a lineup made)
      // (All schools builds: Fights for each school)
      : opts.allSchools ? opts.allSchools.length
      : opts.mode === 'league' ? Math.max(1, Math.ceil(leaguePlan({ size: opts.leagueSize, seasons: opts.seasons, perPairing: opts.perPairing, buildBudget: opts.budget, codes: leagueEntrants(opts.opponent).filter((e) => e.kits.length === 3).length }).total / opts.budget)) : 1;
    const left = Math.floor((maxFights - (spent || 0)) / per);
    if (left < 100) return `The fights limit (${maxFights.toLocaleString('en-US')} a search) is used up - start a new search.`;
    // Run until a level / Ladder: the limit caps the whole run.
    // (Target series until it gets there: the limit caps the whole run)
    if ((opts.mode === 'lineup' || opts.mode === 'arena3') && opts.targetUntil) { opts.fightCap = maxFights - (spent || 0); opts.budget = Math.min(opts.budget, left); opts.spent = maxFights; return null; }
    // (Run until X%: the limit caps all its rounds together)
    if (opts.untilScore) { opts.fightCap = maxFights - (spent || 0); opts.budget = Math.min(opts.budget, left); opts.spent = maxFights; return null; }
    if (opts.mode === 'dungeon' && opts.untilLevel) { opts.runCap = left; opts.budget = Math.min(opts.budget, left); opts.spent = maxFights; return null; }
    if ((opts.mode === 'raidwar' || opts.mode === 'map') && opts.rwUntilPlus != null) { opts.fightCap = maxFights - (spent || 0); opts.budget = Math.min(opts.budget, left); opts.spent = maxFights; return null; }
    opts.budget = Math.min(opts.budget, left);
    opts.spent = (spent || 0) + opts.budget * per;
    return null;
  };
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    // Hunt reads inventory-list screenshots with Just Build's item OCR
    // (Items -> Inventory): its formulas, the part of the craft form that
    // has no page in it (affix pools, catalog), and the reader itself.
    if (req.method === 'GET' && url.pathname === '/jb-ocr.js') {
      const js = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', f), 'utf8');
      const form = js('02-craft-form.js'), cut = form.indexOf('// ---- CRAFT FORM: affixes, driven by Type + Rarity ----');
      if (cut < 0) return send(res, 500, 'Just Build craft form changed: no cut point.', 'text/plain');
      // (No Glossary here: effect descriptions stay empty, Hunt needs only the effect;
      // the Legendary variants table, which the craft form reads.)
      return send(res, 200, ['var GLOSSARY_DATA = {};', js('02a-game-item-formulas.js'), js('02b-legendary-variants.js'), form.slice(0, cut), js('47-item-ocr.js')].join('\n;\n'), 'text/javascript; charset=utf-8');
    }
    // Through the site /api/catalog is the site's own; here the reader
    // falls back to the catalog built into the craft form.
    if (req.method === 'GET' && url.pathname === '/api/catalog') return send(res, 200, []);
    if (url.pathname === '/api/info') {
      return send(res, 200, { ready: !!rules, workers: WORKERS, engines: engineInfo(), pets: rules ? rules.pets : [], enc: ENC_OPTS, raidWars: RW_INFO, seasonMap: MAP_INFO, slots: SLOTS, maxFights, me, variantsLive: rules ? rules.variantsLive : process.env.OPT_VARIANTS !== '0',
        variantFamilies: rules ? rules.variantFamilies : {}, variants: rules ? rules.variants : [] });
    }
    // Everything the page's rail shows: the engines, every search (running,
    // waiting, finished this session) and the checkpoints to resume.
    if (url.pathname === '/api/state' && req.method === 'GET') {
      // (someone else's search, to a user who may see only their own: that
      // it runs and on how many engines, nothing of what it is; finished
      // ones not at all)
      const hidden = (j) => ({ id: j.id, mode: null, title: 'Another user\'s search', running: true, stopping: false, engines: j.engines, own: j.own, fixed: !!j.fixed, progress: null, headline: null, error: null, started: j.started, finished: null, elapsed: (Date.now() - j.started) / 1000, mine: false, canStop: false, saved: false, historyId: null, fromHistory: false, spark: [], last: null, hidden: true });
      const list = [...jobs.values()].sort((a, b) => b.started - a.started).map((j) => (mayView(j.owner) ? Object.assign(summaryOf(j, user, mayAct(j)), see == null ? { ownerName: (j.opts && j.opts.ownerName) || null } : {}) : j.running ? hidden(j) : null)).filter(Boolean);
      const queued = waiting.map((w, i) => ({ id: w.id, mode: mayView(w.owner) ? w.opts.mode : null, title: mayView(w.owner) ? titleOf(w.opts) : 'Another user\'s search', created: w.created, want: w.want, place: i + 1, mine: (w.owner || null) === (user || null), canStop: mayAct(w) }));
      const cks = listCheckpoints().map(({ ck, c }) => ({ ck, date: c.date, started: c.started, mode: c.mode, name: c.name, title: titleOf(c.opts || { mode: c.mode }), fights: c.fights, budget: c.budget, resumable: !!(c.cont || c.exact), mine: admin || (c.owner || null) === (user || null) }));
      // (searches cut short on another computer, from the site)
      if (syncer) for (const r of syncer.remoteCheckpoints()) {
        const c = r.meta || {};
        cks.push({ ck: r.id, date: c.date, started: c.started, mode: c.mode, name: c.name, title: titleOf(c.opts || { mode: c.mode }), fights: c.fights, budget: c.budget, resumable: !!c.resumable, mine: admin || (c.owner || null) === (user || null), remote: c.from || 'another computer' });
      }
      return send(res, 200, { engines: engineInfo(), jobs: list, waiting: queued, checkpoints: see == null ? cks : cks.filter((c) => c.mine), maxFights, me, sync: syncer ? syncer.status() : null });
    }
    // Sync History / checkpoints with the other computers now.
    if (url.pathname === '/api/sync' && req.method === 'POST') {
      if (!syncer || !syncer.on) return send(res, 400, { error: 'Sync works when the optimizer is started with --share <site> and OPTIMIZER_KEY (start-optimizer.bat does it).' });
      return send(res, 200, await syncer.run());
    }
    // The item Bank (backpacks for Hunt) of whoever asks.
    if (url.pathname === '/api/bank' || url.pathname.startsWith('/api/bank/')) {
      const b = ['GET', 'HEAD'].includes(req.method) ? {} : await readBody(req);
      const [status, out] = await bankApi.handle(bankStore, user || 'local', req.method, url.pathname.slice('/api/bank'.length) || '/', b);
      return send(res, status, out);
    }
    if (url.pathname === '/api/effects' && req.method === 'GET') return send(res, 200, effectsForCards());
    // GET /api/region?depth=N: that depth's region and encounter (the page shows it under Depth to push)
    if (url.pathname === '/api/region' && req.method === 'GET') {
      const d = Math.floor(Number(url.searchParams.get('depth')));
      if (!Number.isFinite(d) || d < 1 || d > 1e9) return send(res, 400, { error: 'depth' });
      let custom = null; try { custom = cleanCustom(JSON.parse(url.searchParams.get('custom') || 'null')); } catch (e) { custom = null; }
      try { return send(res, 200, (await pool.one({ op: 'regions', depths: [d], custom }))[0] || null); } catch (e) { return send(res, 503, { error: e.message }); }
    }
    // A helper computer asks for work / hands in results (see Helpers).
    if (url.pathname === '/api/remote/pull' && req.method === 'POST') return remotePull(req, res, await readBody(req));
    if (url.pathname === '/api/remote/done' && req.method === 'POST') return remoteDone(res, await readBody(req));
    if (url.pathname === '/api/opponent' && req.method === 'POST') {
      const body = await readBody(req);
      try { return send(res, 200, await parseOpponent(body.text)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (url.pathname === '/api/run' && req.method === 'POST') {
      if (!rules) return send(res, 503, { error: 'Engines are still starting.' });
      const b = await readBody(req);
      const mode = ['lineup', 'depth', 'hunt', 'dungeon', 'league', 'raidwar', 'map', 'arena3'].includes(b.mode) ? b.mode : '1v1';
      // (Lineup vs Lineup in the Arena 3v3 format - ranked Arena now, the
      // game's ARENA_V2_RANKED_TEAM_LIVE - runs as arena3: the Lineup right is enough)
      if (!modeOk(mode) && !(mode === 'arena3' && modeOk('lineup'))) return send(res, 403, { error: noMode(mode) });
      if (mode === 'hunt' && !b.onlyLegendary && (!Array.isArray(b.inventory) || !b.inventory.length)) return send(res, 400, { error: 'Add your items first (screenshots or a build code), or turn on Only Legendary to build from the catalog.' });
      if (mode !== 'depth' && mode !== 'hunt' && mode !== 'dungeon' && mode !== 'league' && mode !== 'raidwar' && mode !== 'map' && (!b.opponent || !Array.isArray(b.opponent.kits) || !b.opponent.kits.length)) return send(res, 400, { error: 'Load an opponent first.' });
      const opts = {
        mode, opponent: b.opponent || null, checkOnly: (mode === 'depth' && !!b.checkOnly) || (mode === 'dungeon' && !!b.dgCheck), itemsFollow: !!b.itemsFollow, gearAhead: mode === 'depth' ? Math.max(-1e6, Math.min(1e6, Math.round(Number(b.gearAhead) || 0))) : 0,
        checkDepths: Array.isArray(b.checkDepths) ? [...new Set(b.checkDepths.map((x) => Math.floor(Number(x))).filter((x) => x >= 1 && x <= 1e7))].sort((x, y) => x - y).slice(0, 40) : null, targetDepth: Math.max(1, Math.floor(Number(b.targetDepth) || 10000)), bosses: !!b.bosses,
        wDamage: b.wDamage != null ? Math.max(0, Math.min(1, Number(b.wDamage) / 100 || 0)) : (b.fast ? 0.5 : 0),
        wActions: Math.max(0, Math.min(1, Number(b.wActions) / 100 || 0)),
        wSurv: b.wSurv != null ? Math.max(0, Math.min(1, Number(b.wSurv) / 100 || 0)) : (b.fast ? 0.07 : 0.5),
        maxRounds: Math.max(0, Math.min(200, Math.floor(Number(b.maxRounds) || 0))) || null,
        allowMythic: b.allowMythic !== false, noCopies: !!b.noCopies, maxShared: Math.max(0, Math.min(12, b.maxShared == null || b.maxShared === '' ? 6 : Math.floor(Number(b.maxShared)) || 0)), variants: b.variants === undefined ? rules.variantsLive : !!b.variants, noVariants: Array.isArray(b.noVariants) ? [...new Set(b.noVariants.map(String).filter((id) => rules.variants.some((v) => v.id === id)))] : [], forged: !!b.forged, freeSchools: !!b.freeSchools, tune: b.tune !== false,
        mainSchool: ['fire', 'frost', 'poison', 'lightning', 'bleed', 'shadow', 'holy', 'vampire', 'thorns', 'execute'].includes(b.mainSchool) ? b.mainSchool : null, allSchools: mode === 'depth' && !b.checkOnly && b.mainSchool === 'all' ? ['fire', 'frost', 'poison', 'lightning', 'bleed', 'shadow', 'holy', 'vampire', 'thorns', 'execute'].filter((x) => !(Array.isArray(b.avoidSchools) && b.avoidSchools.includes(x))) : null, petFamily: mode === 'depth' && rules && rules.pets.some((p) => p.familyId === b.petFamily) ? b.petFamily : null, regions: mode === 'depth' && Array.isArray(b.regions) ? [...new Set(b.regions.filter((x) => REGION_THEMES.includes(x)))] : [], enemy: mode === 'depth' ? cleanEnemy(b.enemy) : null, custom: null, bossTrait: null, kitIndex: Number.isInteger(b.kitIndex) ? b.kitIndex : null,
        avoidSchools: Array.isArray(b.avoidSchools) ? [...new Set(b.avoidSchools.filter((x) => ['fire', 'frost', 'poison', 'lightning', 'bleed', 'shadow', 'holy', 'vampire', 'thorns', 'execute'].includes(x) && x !== b.mainSchool))].slice(0, 9) : [],
        depth: Math.max(1, Math.floor(Number(b.depth) || 10000)), quality: Math.max(70, Math.min(105, decNum(b.quality) || 100)),
        budget: Math.max(100, Math.min(10000000, Math.floor(Number(b.budget) || 3000))), budgetAsked: Math.floor(Number(b.budget) || 0),
        allowEpic: b.allowEpic !== false, allowReforge: b.allowReforge !== false, moreReforge: b.allowReforge !== false && !!b.moreReforge, epicShare: 0.2,
        usePet: b.usePet !== false, petRarity: ['common', 'rare', 'epic', 'legendary', 'mythic'].includes(b.petRarity) ? b.petRarity : 'mythic',
        petLevel: Math.max(1, Math.min(rules.petMaxLevel || 50, Math.floor(Number(b.petLevel) || 50))),
        // (My pets: { speciesId: highest rarity } - only these species, each at its rarity)
        petOwned: (() => { const o = {}; if (b.petOwned && typeof b.petOwned === 'object') for (const [id, r] of Object.entries(b.petOwned)) if (rules.pets.some((p) => p.id === id) && ['common', 'rare', 'epic', 'legendary', 'mythic'].includes(r)) o[id] = r; return Object.keys(o).length ? o : null; })(),
        inventory: mode === 'hunt' ? cleanInventory(b.inventory) : null, reforge: b.reforge !== false, noMythic: !!b.noMythic, onlyLegendary: !!b.onlyLegendary,
        dungeonLevel: Math.max(1, Math.min(999, Math.floor(Number(b.dungeonLevel) || 1))), runeLevel: Math.max(1, Math.min(10, Math.floor(Number(b.runeLevel) || 10))), climb: !!b.climb, anyClear: b.anyClear !== false,
        // (each rune's own level: the loaded party's runes, as its code has them)
        runeLevels: mode === 'dungeon' && b.opponent && Array.isArray(b.opponent.kits) ? Object.fromEntries(b.opponent.kits.slice(0, 3).filter((k) => k && RUNE_IDS.includes(k.rune) && Number(k.runeLevel) >= 1).map((k) => [k.rune, Math.max(1, Math.min(10, Math.floor(Number(k.runeLevel))))])) : null,
        untilLevel: Math.max(0, Math.min(999, Math.floor(Number(b.untilLevel) || 0))) || null, runCap: null,
        dungeonId: DUNGEONS[b.dungeonId] ? b.dungeonId : 'sunken_crypt',
        useLibrary: b.useLibrary !== false, together: !!b.together, minKit: mode === 'lineup' || mode === 'arena3' ? Math.max(0, Math.min(mode === 'arena3' ? 100 : 50, Number(b.minKit) || 0)) / 100 : 0, counter: (mode === 'lineup' || mode === 'arena3') && !!b.counter, tries: Math.max(1, Math.min(5, Math.floor(Number(b.tries) || 1))),
        ladder: !!b.ladder, ladderRounds: Math.max(2, Math.min(50, Math.floor(Number(b.ladderRounds) || 5))),
        poisonMult: Math.max(0.1, Math.min(10, decNum(b.poisonMult) || 1)), burnMult: Math.max(0.1, Math.min(10, decNum(b.burnMult) || 1)),
        steady: mode === 'hunt' && !!b.steady,
      };
      if (opts.enemy && enemyCount(opts.enemy) * Math.max(1, (opts.regions || []).length || (opts.bosses ? 6 : 1)) > ENEMY_MAX) return send(res, 400, { error: `Custom enemy: ${enemyCount(opts.enemy)} combinations${(opts.regions || []).length || opts.bosses ? ' at each depth fought' : ''} - at most ${ENEMY_MAX} in all. Tick fewer.` });
      // (a check: one combination only - its parts as Custom enemy)
      if (opts.enemy && opts.checkOnly) { const E = opts.enemy; const cu = {}; if (E.theme[0] !== 'depth') cu.theme = E.theme[0]; if (E.trait[0] !== 'depth') cu.trait = E.trait[0]; if (E.tier[0] !== 'depth') cu.tier = E.tier[0]; if (E.abilities) cu.abilities = E.abilities; opts.custom = Object.keys(cu).length ? cu : null; }
      if (mode === 'map') {
        // Season Map: island bosses ('boss:fire-3'), minibosses ('mini:fire-3')
        // and Reach bosses ('reach:fire'); the level to start at (bosses and
        // minibosses), the Reach island; Climb; map power.
        const isl = MAP_INFO ? MAP_INFO.islands.map((x) => x.key) : [], lands = MAP_INFO ? MAP_INFO.lands.map((x) => x.school) : [];
        const lv = Math.max(1, Math.min(2000, Math.floor(Number(b.mapLevel) || 1))), ri = Math.max(1, Math.min(2000, Math.floor(Number(b.mapReach) || 1)));
        opts.mapTargets = (Array.isArray(b.mapKeys) ? [...new Set(b.mapKeys.map(String))] : []).map((k) => {
          const [type, where] = k.split(':');
          if ((type === 'boss' || type === 'mini') && isl.includes(where)) return { key: k, type, region: where, level: lv };
          if (type === 'reach' && lands.includes(where)) return { key: k, type, school: where, index: ri };
          return null;
        }).filter(Boolean).slice(0, 40);
        if (!opts.mapTargets.length) return send(res, 400, { error: 'Pick at least one map boss, miniboss or Reach.' });
        opts.mapLevel = lv; opts.mapReach = ri;
        opts.rwClimb = b.rwClimb !== false;
        // (Run until a level - bosses and minibosses: the boss level; Reaches
        // only: the Reach island; with Climb, above the start)
        const mu = Math.floor(Number(b.mapUntil) || 0);
        const allReach = opts.mapTargets.every((t) => t.type === 'reach'), noReach = opts.mapTargets.every((t) => t.type !== 'reach');
        const base = allReach ? ri : lv;
        opts.rwUntilPlus = opts.rwClimb && (allReach || noReach) && mu > base ? Math.min(1500, mu - base) : null;
        opts.rwShare = Math.max(1, Math.min(100, Math.floor(Number(b.rwShare) || 20))) / 100;
        const pk = b.mapPerks && typeof b.mapPerks === 'object' ? b.mapPerks : {};
        opts.mapPerks = {};
        for (const k of ['schoolDamagePct', 'healthPct', 'allDamagePct', 'critDamagePct', 'critChancePct', 'defensePct', 'matchDamagePct', 'bossHealthReductionPct', 'bossAttackReductionPct', 'bossAbilityReductionPct', 'extraRounds']) { const v = Math.max(0, Math.min(10000, Number(pk[k]) || 0)); if (v) opts.mapPerks[k] = v; }
        if (b.opponent && Array.isArray(b.opponent.kits) && b.opponent.kits.length) opts.rwStart = b.opponent.kits.slice(0, 3).map((k) => ({ slots: k.slots, pet: k.pet || null }));
        else opts.opponent = null;
      }
      if (mode === 'raidwar') {
        // Raid Wars: the island bosses (school-island keys), the boss level
        // +plus to start at, Climb, the kill share that counts as a kill
        const keys = RW_INFO ? RW_INFO.bosses.map((x) => x.key) : [];
        opts.rwBosses = Array.isArray(b.rwBosses) ? [...new Set(b.rwBosses.map(String).filter((k) => keys.includes(k)))] : [];
        if (!opts.rwBosses.length) return send(res, 400, { error: 'Pick at least one raid boss.' });
        opts.rwPlus = Math.max(0, Math.min(999, Math.floor(Number(b.rwPlus) || 0)));
        opts.rwClimb = b.rwClimb !== false;
        // (Run until +N kills: with Climb, above the start)
        const ru = Math.floor(Number(b.rwUntil) || 0);
        opts.rwUntilPlus = opts.rwClimb && ru > opts.rwPlus ? Math.min(999, ru) : null;
        opts.rwShare = Math.max(1, Math.min(100, Math.floor(Number(b.rwShare) || 20))) / 100;
        // (Build: one build of the team - tank / heal / dps - the rest as they are)
        opts.rwSolo = ['tank', 'heal', 'dps'].includes(b.rwSolo) ? b.rwSolo : null;
        if (opts.rwSolo) { opts.rwClimb = false; opts.rwUntilPlus = null; }
        if (b.opponent && Array.isArray(b.opponent.kits) && b.opponent.kits.length >= 5) opts.rwStart = b.opponent.kits.slice(0, 5).map((k) => ({ slots: k.slots, pet: k.pet || null }));
        else opts.opponent = null;
      }
      if (mode === 'league') {
        opts.leagueSize = Math.max(3, Math.min(24, Math.floor(Number(b.leagueSize) || 8)));
        opts.seasons = Math.max(1, Math.min(20, Math.floor(Number(b.seasons) || 3)));
        opts.perPairing = Math.max(10, Math.min(400, Math.floor(Number(b.perPairing) || 100)));
        if (!opts.opponent || !Array.isArray(opts.opponent.kits) || !opts.opponent.kits.length) opts.opponent = null;
      }
      if (mode === 'hunt' && !opts.onlyLegendary && !opts.inventory.length) return send(res, 400, { error: 'None of the items could be read - check them in the list.' });
      // Lineup vs Lineup, only a check: your lineup (kits from a code) as it is.
      // Target series: aim at that series win chance (1-99%), optionally
      // starting from your lineup.
      const ts = Number(b.targetSeries);
      if ((mode === 'lineup' || mode === 'arena3') && !b.lineupCheck && ts >= 1 && ts <= 99) {
        opts.targetSeries = ts / 100;
        // (until it gets there: Fights is the size of a round)
        opts.targetUntil = !!b.targetUntil;
        const mk = b.mine && Array.isArray(b.mine.kits) ? b.mine.kits.filter((k) => k && k.slots && Object.keys(k.slots).length).slice(0, 3) : [];
        if (mk.length === 3) opts.mine = { name: String(b.mine.name || 'My lineup').slice(0, 80), kits: mk.map((k, i) => ({ name: String(k.name || `Kit ${i + 1}`).slice(0, 60), slots: k.slots, pet: k.pet || null })) };
      }
      // Until the series (Lineup) / win rate (1v1) reaches X%: the search
      // goes on in rounds of Fights, each a Continue of the best so far
      // (runJob), until it gets there or Stop.
      const us = Number(b.untilScore);
      if ((mode === 'lineup' || mode === '1v1' || mode === 'arena3') && !b.lineupCheck && opts.targetSeries == null && !b.ladder && us >= 1 && us <= 99) opts.untilScore = us / 100;
      // Arena 3v3: your lineup (three builds) to start from, if loaded.
      if (mode === 'arena3') {
        const mk = b.mine && Array.isArray(b.mine.kits) ? b.mine.kits.filter((k) => k && k.slots && Object.keys(k.slots).length).slice(0, 3) : [];
        if (mk.length === 3) opts.mine = { name: String(b.mine.name || 'My lineup').slice(0, 80), kits: mk.map((k, i) => ({ name: String(k.name || `Kit ${i + 1}`).slice(0, 60), slots: k.slots, pet: k.pet || null })) };
        const teams = new Set(((b.opponent && b.opponent.kits) || []).map((k) => (k && k.lu) || 0));
        if (![...teams].some((t) => (b.opponent.kits || []).filter((k) => ((k && k.lu) || 0) === t).length >= 3)) return send(res, 400, { error: 'Arena 3v3 needs an opposing team of three builds (an Arena lineup).' });
        // Only check my lineup: no search, my three builds as loaded, Fights 3v3 fights.
        if (b.lineupCheck) {
          if (!opts.mine) return send(res, 400, { error: 'Load your lineup to check first: three builds (FRONT, MID, BACK).' });
          opts.lineupCheck = true;
        }
      }
      if (mode === 'lineup' && b.lineupCheck) {
        const mk = b.mine && Array.isArray(b.mine.kits) ? b.mine.kits.filter((k) => k && k.slots && Object.keys(k.slots).length).slice(0, 3) : [];
        if (!mk.length) return send(res, 400, { error: 'Load your lineup to check first.' });
        opts.lineupCheck = true;
        opts.mine = { name: String(b.mine.name || 'My lineup').slice(0, 80), kits: mk.map((k, i) => ({ name: String(k.name || `Kit ${i + 1}`).slice(0, 60), slots: k.slots, pet: k.pet || null })) };
      }
      const over = capped(opts, 0);
      if (over) return send(res, 400, { error: over });
      stamp(opts);
      return send(res, 200, submit(opts, Number(b.engines)));
    }
    // Hunt inventory: one item from OCR text, or the items of a build code.
    if (url.pathname === '/api/hunt/parse' && req.method === 'POST') {
      const b = await readBody(req);
      try { return send(res, 200, await pool.one({ op: 'parseItem', text: String(b.text || '').slice(0, 5000) })); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (url.pathname === '/api/hunt/code' && req.method === 'POST') {
      const b = await readBody(req);
      try { return send(res, 200, { items: await itemsFromCode(b.text) }); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (url.pathname === '/api/history' && req.method === 'GET') return send(res, 200, listHistory(see));
    // Send to library / back to History: { ids, on }.
    if (url.pathname === '/api/history/library' && req.method === 'POST') {
      const b = await readBody(req);
      const ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 1000).map((x) => String(x).replace(/[^\w-]/g, '')).filter(Boolean);
      let n = 0;
      for (const id of ids) {
        const rec = readHistory(id);
        if (!rec || !mayView(rec.owner)) continue;
        if (setLibrary(id, b.on !== false)) n++;
      }
      return send(res, 200, { ok: true, moved: n });
    }
    // Delete records for good: { ids } - each one the asker may see (their
    // own; an admin or this computer: any).
    if (url.pathname === '/api/history/delete' && req.method === 'POST') {
      const b = await readBody(req);
      const ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 1000).map((x) => String(x).replace(/[^\w-]/g, '')).filter(Boolean);
      let n = 0;
      for (const id of ids) {
        const rec = readHistory(id);
        if (!rec || !mayView(rec.owner)) continue;
        if (deleteHistory(id)) n++;
      }
      return send(res, 200, { ok: true, deleted: n });
    }
    // A run's build code (Copy build) and Save / Unsave, without loading it.
    const hm = /^\/api\/history\/([\w-]+)\/(code|save)$/.exec(url.pathname);
    if (hm) {
      const rec = readHistory(hm[1]);
      if (!rec || !mayView(rec.owner)) return send(res, 404, { error: 'Not found.' });
      if (hm[2] === 'code') return send(res, 200, { code: (rec.result && rec.result.code) || '' });
      if (req.method !== 'POST') return send(res, 405, { error: 'POST' });
      const b = await readBody(req);
      setSaved(rec.id, b.saved !== false);
      if (syncer) syncer.savedChanged(rec.id);
      return send(res, 200, { ok: true, saved: b.saved !== false });
    }
    if (url.pathname.startsWith('/api/history/') && req.method === 'POST') {
      const id = url.pathname.slice('/api/history/'.length).replace(/[^\w-]/g, '');
      let rec;
      try { rec = JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, id + '.json'), 'utf8')); } catch (e) { return send(res, 404, { error: 'Not found.' }); }
      if (!mayView(rec.owner)) return send(res, 404, { error: 'Not found.' });
      const t = Date.parse(rec.date) || Date.now();
      // (opened again: the same entry, not a second one)
      const had = [...jobs.values()].find((x) => !x.running && x.historyId === rec.id);
      const job = had || { id: 'h' + rec.id, running: false, stopFlag: false, log: rec.log || [], logKeep: rec.logKeep || null, fights: rec.fights, progress: null, result: rec.result, error: null, started: t, finished: rec.finished || t, opts: rec.opts, historyId: rec.id, owner: rec.owner || user, engines: 0, live: null, fromHistory: true };
      if (!had) { jobs.set(job.id, job); trimFinished(); }
      return send(res, 200, { ok: true, id: job.id, opponent: rec.opts.opponent || null, mode: rec.mode,
        dungeon: rec.mode === 'dungeon' && rec.result ? { dungeonId: rec.opts.dungeonId || 'sunken_crypt', level: rec.result.level, untilLevel: rec.opts.untilLevel || null, runeLevel: rec.opts.runeLevel, climb: rec.opts.climb, anyClear: rec.opts.anyClear !== false } : null });
    }
    // Continue the last result with more fights (from where it is).
    // Resume the search a checkpoint was written for: from its best so far,
    // with the fights it had left (at least 500).
    if (url.pathname === '/api/resume' && req.method === 'POST') {
      const b = await readBody(req);
      const ckId = String(b.ck || 'legacy').replace(/[^\w-]/g, '');
      let ck = readCheckpoint(ckId);
      // (cut short on another computer: brought here first)
      if (!ck && syncer && syncer.remoteCheckpoints().some((x) => x.id === ckId)) {
        const r = syncer.remoteCheckpoints().find((x) => x.id === ckId);
        if (viaSite && req.headers['x-optimizer-admin'] !== '1' && ((r.meta || {}).owner || null) !== user) return send(res, 403, { error: 'Someone else started that search - only they (or an admin) can resume it.' });
        try { ck = await syncer.takeCheckpoint(ckId); } catch (e) { return send(res, 400, { error: `Could not get it from the site: ${e.message}` }); }
      }
      if (!ck || (jobs.has(ckId) && jobs.get(ckId).running)) return send(res, 404, { error: 'Nothing to resume.' });
      if (viaSite && req.headers['x-optimizer-admin'] !== '1' && (ck.owner || null) !== user) return send(res, 403, { error: 'Someone else started that search - only they (or an admin) can resume it.' });
      const opts = Object.assign({}, ck.opts, { cont: ck.cont, rerun: null, tries: 1, ladder: false, budget: Math.max(500, (ck.opts.budget || 0) - (ck.fights || 0)) });
      if (ck.opts.mode === 'dungeon' && ck.opts.untilLevel) opts.budget = ck.opts.budget;
      // Exact: the search goes on from the same generation with the same
      // budget (its fight count is restored), or straight to cleaning and
      // tuning of the build it had found.
      if (ck.exact && ck.exact.phase === 'search' && ck.exact.search) { opts.restore = ck.exact.search; opts.cont = null; opts.budget = ck.exact.search.budget || ck.opts.budget; }
      else if (ck.exact && ck.exact.phase === 'after' && ck.exact.genome) { opts.skipSearch = true; opts.cont = { genomes: [ck.exact.genome] }; }
      else if (ck.exact && ck.exact.phase === 'sweep' && ck.exact.found) { opts.sweepDone = ck.exact.found; opts.cont = null; opts.budget = ck.opts.budget; }
      else if (ck.exact && ck.exact.phase === 'all') { opts.allDone = ck.exact.done || []; opts.cont = null; opts.budget = ck.opts.budget; }
      const over = capped(opts, opts.restore ? 0 : ck.fights || 0);
      if (over) return send(res, 400, { error: over });
      if (!modeOk(opts.mode)) return send(res, 403, { error: noMode(opts.mode) });
      dropCheckpoint(ckId);
      stamp(opts);
      opts.resumed = { from: ck.started, fights: ck.fights };
      return send(res, 200, submit(opts, Number(b.engines)));
    }
    if (url.pathname === '/api/resume/discard' && req.method === 'POST') {
      const b = await readBody(req);
      const ckId = String(b.ck || 'legacy').replace(/[^\w-]/g, '');
      const ck = readCheckpoint(ckId);
      if (!ck && syncer) { const r = syncer.remoteCheckpoints().find((x) => x.id === ckId); if (r && viaSite && req.headers['x-optimizer-admin'] !== '1' && ((r.meta || {}).owner || null) !== user) return send(res, 403, { error: 'Someone else started that search.' }); if (r) { syncer.dropped(ckId); return send(res, 200, { ok: true }); } }
      if (ck && viaSite && req.headers['x-optimizer-admin'] !== '1' && (ck.owner || null) !== user) return send(res, 403, { error: 'Someone else started that search.' });
      if (!(jobs.has(ckId) && jobs.get(ckId).running)) dropCheckpoint(ckId);
      return send(res, 200, { ok: true });
    }
    // One search: /api/job/<id> (all of it), and what can be done to it.
    const jm = /^\/api\/job\/([\w-]+)(?:\/(stop|engines|continue|rerun|fight|close|report|progress|lgcode))?$/.exec(url.pathname);
    if (jm) {
      const job = jobs.get(jm[1]);
      const w = waiting.find((x) => x.id === jm[1]);
      if (w && jm[2] === 'close') {
        if (!mayAct(w)) return send(res, 403, { error: 'Someone else asked for this search - only they (or an admin) can take it off the queue.' });
        waiting.splice(waiting.indexOf(w), 1);
        return send(res, 200, { ok: true });
      }
      if (w && !mayView(w.owner)) return send(res, 404, { error: 'No such search (the optimizer was started again?).' });
      if (w) return send(res, 200, { id: w.id, queued: true, place: waiting.indexOf(w) + 1, mode: w.opts.mode, title: titleOf(w.opts) });
      if (!job) return send(res, 404, { error: 'No such search (the optimizer was started again?).' });
      // (someone else's search: not for a user who may see only their own)
      if (!mayView(job.owner)) return send(res, 404, { error: 'No such search (the optimizer was started again?).' });
      if (!jm[2]) {
        return send(res, 200, Object.assign(summaryOf(job, user, mayAct(job)), { log: job.log.slice(-80), result: job.result, best: job.running ? job.bestBuild || null : null, live: job.live,
          opts: job.opts ? { mode: job.opts.mode, budget: job.opts.budget, opponent: job.opts.opponent || null, dungeonId: job.opts.dungeonId, dungeonLevel: job.opts.dungeonLevel, untilLevel: job.opts.untilLevel, runeLevel: job.opts.runeLevel, climb: job.opts.climb, checkOnly: job.opts.checkOnly, lineupCheck: !!job.opts.lineupCheck, targetSeries: job.opts.targetSeries != null ? job.opts.targetSeries : null, targetUntil: !!job.opts.targetUntil, mine: job.opts.mine ? { name: job.opts.mine.name, kits: job.opts.mine.kits } : null, checkDepths: job.opts.checkDepths, itemsFollow: job.opts.itemsFollow, maxRounds: job.opts.maxRounds, bosses: job.opts.bosses, kitIndex: job.opts.kitIndex, leagueSize: job.opts.leagueSize, seasons: job.opts.seasons, perPairing: job.opts.perPairing } : null }));
      }
      if (jm[2] === 'report') return send(res, 200, reportText(job), 'text/plain; charset=utf-8');
      if (jm[2] === 'lgcode') { const c = job.lgCodes && job.lgCodes.get(url.searchParams.get('n') || ''); return c ? send(res, 200, { code: c }) : send(res, 404, { error: 'No code for that lineup.' }); }
      if (req.method !== 'POST') return send(res, 405, { error: 'POST' });
      const b = await readBody(req);
      if (jm[2] === 'fight') {
        try { return send(res, 200, await showFight(job, b)); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (jm[2] === 'close') {
        if (job.running) return send(res, 409, { error: 'Stop the search first.' });
        jobs.delete(job.id);
        return send(res, 200, { ok: true });
      }
      // Dungeons with Climb: on to the next level now (dungeon.js forceUp).
      if (jm[2] === 'progress') {
        if (!mayAct(job)) return send(res, 403, { error: 'Someone else started this search - only they (or an admin) can do that.' });
        if (!job.running || !job.opts || job.opts.mode !== 'dungeon' || !(job.opts.climb || job.opts.untilLevel)) return send(res, 400, { error: 'Progress is for a running Dungeons search with Climb levels.' });
        if (!job.forceUp) { job.forceUp = true; job.log.push(`${new Date().toLocaleTimeString()}  Progress asked: the kit in hand is finished off, then on to the next level`); }
        return send(res, 200, { ok: true });
      }
      if (jm[2] === 'stop') {
        if (!mayAct(job)) return send(res, 403, { error: 'Someone else started this search - only they (or an admin) can stop it.' });
        // The search ends with its final check on the best so far (up to a
        // minute or two); written now, so closing the window meanwhile still
        // leaves something to resume.
        if (job.running && !job.stopFlag) {
          job.stopFlag = true;
          job.log.push(`${new Date().toLocaleTimeString()}  Stopping: the final check of the best so far, then it is saved to History - keep the optimizer running`);
          writeCheckpoint(job);
        }
        return send(res, 200, { ok: true });
      }
      if (jm[2] === 'engines') {
        // How many engines this search uses, while it runs: from the free
        // ones, or (take) from the other searches too.
        if (!mayAct(job)) return send(res, 403, { error: 'Only whoever started this search (or an admin) can change its engines.' });
        if (!job.running) return send(res, 409, { error: 'The search is over.' });
        // (others' searches given up only by an admin, or here on this computer)
        setJobEngines(job, Number(b.n), !!b.take && (admin || runningJobs().every((o) => o === job || o.owner === user)));
        return send(res, 200, { engines: job.engines, info: engineInfo() });
      }
      // Continue the result with more fights (from where it is) / rerun a
      // kit of a lineup: a new search, started like any other.
      if (jm[2] === 'continue') {
        if (!job.result || !(job.result.genomes || job.result.build || job.result.party)) return send(res, 400, { error: 'No result to continue.' });
        const opts = Object.assign({}, job.opts, RESUME_FIELDS, { rerun: null, cont: job.result.mode === 'hunt' ? (job.result.catalog ? { genomes: job.result.genomes } : { build: job.result.build }) : job.result.mode === 'dungeon' ? { party: job.result.party } : { genomes: job.result.genomes },
          budget: Math.max(500, Math.min(10000000, Math.floor(Number(b.budget) || 3000))) });
        // Dungeons: the level, Run until level, Climb and rune level as set on
        // the page now; it goes on from the level set or the one the party
        // got to, whichever is higher.
        if (job.result.mode === 'dungeon') {
          const lv = (v) => Math.max(1, Math.min(999, Math.floor(Number(v) || 1)));
          opts.dungeonLevel = Math.max(lv(b.dungeonLevel || job.result.level), lv(job.result.level));
          if (DUNGEONS[b.dungeonId]) opts.dungeonId = b.dungeonId;
          if ('untilLevel' in b) opts.untilLevel = Math.max(0, Math.min(999, Math.floor(Number(b.untilLevel) || 0))) || null;
          if ('climb' in b) opts.climb = !!b.climb;
          if ('anyClear' in b) opts.anyClear = b.anyClear !== false;
          if (b.runeLevel) opts.runeLevel = Math.max(1, Math.min(10, Math.floor(Number(b.runeLevel) || 10)));
          opts.runCap = null; opts.spent = null;
        }
        const over = capped(opts, job.opts.spent != null ? job.opts.spent : (maxFights ? maxFights : 0));
        if (over) return send(res, 400, { error: over });
        if (!modeOk(opts.mode)) return send(res, 403, { error: noMode(opts.mode) });
        stamp(opts);
        return send(res, 200, submit(opts, Number(b.engines)));
      }
      if (jm[2] === 'rerun') {
        const last = job.result && (job.result.mode === 'lineup' || job.result.mode === 'arena3') && job.result.genomes ? job : null;
        if (!last) return send(res, 400, { error: 'Not a Lineup vs Lineup result.' });
        const kit = b.kit === 'all' ? 'all' : Math.floor(Number(b.kit));
        if (kit !== 'all' && !(kit >= 0 && kit < last.result.genomes.length)) return send(res, 400, { error: 'No such kit.' });
        const opts = Object.assign({}, last.opts, RESUME_FIELDS, {
          budget: Math.max(500, Math.min(10000000, Math.floor(Number(b.budget) || 3000))),
          rerun: { kit, fresh: !!b.fresh, genomes: last.result.genomes }, cont: null,
        });
        const over = capped(opts, last.opts.spent != null ? last.opts.spent : (maxFights ? maxFights : 0));
        if (over) return send(res, 400, { error: over });
        if (!modeOk(opts.mode)) return send(res, 403, { error: noMode(opts.mode) });
        stamp(opts);
        return send(res, 200, submit(opts, Number(b.engines)));
      }
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

(async () => {
  console.log(`Starting ${WORKERS} game engine(s)...`);
  await pool.start((i, n) => console.log(`  engine ${i}/${n} ready`));
  rules = await pool.one({ op: 'rules' });
  try { ENC_OPTS = await pool.one({ op: 'encOptions' }); } catch (e) { console.error('custom enemy options:', e.message); }
  try { RW_INFO = await pool.one({ op: 'raidWarBosses' }); } catch (e) { console.error('raid wars:', e.message); }
  try { MAP_INFO = await pool.one({ op: 'mapInfo' }); } catch (e) { console.error('season map:', e.message); }
  // Closing the window / Ctrl+C: write where the running search is, so it
  // can be resumed after the next start.
  let exiting = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    process.on(sig, () => {
      if (exiting) return;
      exiting = true;
      const run = runningJobs();
      if (run.length) { run.forEach(writeCheckpoint); console.log(`${run.length > 1 ? run.length + ' searches' : 'Search'} saved - resume after the next start.`); }
      // (the tunnel too - it used to stay behind, an orphan, as this exit
      // came before share()'s own handler)
      if (tunnelProc) { try { tunnelProc.kill(); } catch (e) { /* gone */ } }
      process.exit(0);
    });
  }
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Just Build optimizer: http://localhost:${PORT}`);
    if (SHARE) coordinate();
  });
})().catch((e) => { console.error(e); process.exit(1); });

let tunnelProc = null; // cloudflared, killed on exit (see the signal handlers)

// ---------- Helpers: several computers, one search ----------
// The main computer (the site sends people to it) keeps every helper's
// engines as remote executors of its pools: a job for one goes into the
// helper's outbox, which the helper takes with a long poll
// (/api/remote/pull) and answers with /api/remote/done. Each executor
// takes a second job ahead, so the trip over the internet doesn't leave
// it idle. A helper silent for 45 s is dropped and its jobs queued again.
const helpers = new Map(); // node -> { node, session, name, engines, outbox, waiter, lastSeen }
const helperEngines = () => [...helpers.values()].reduce((n, h) => n + h.engines, 0);
function engineInfo() {
  const total = WORKERS + helperEngines();
  return { local: WORKERS, helpers: [...helpers.values()].map((h) => ({ name: h.name, engines: h.engines })), total, used: Math.min(total, usedEngines()), free: freeEngines(),
    active: pool.active(), role: role || 'local', main: role === 'helper' ? mainName : null };
}
// (kind: which pool on the main computer - one now; kept in the messages)
function attachHelper(h, kind) {
  const p = pool;
  p.addRemote(h.node, h.engines, (j) => { h.outbox.push({ rid: j.id, pool: kind, msg: j.msg }); flushHelper(h); }, (j) => {
    // (answered here first: not sent yet - kept back; else the helper drops it unless started)
    const i = h.outbox.findIndex((o) => o.rid === j.id && o.pool === kind);
    if (i >= 0) h.outbox.splice(i, 1); else { h.outbox.push({ cancel: j.id, pool: kind }); flushHelper(h); }
  });
}
function dropHelper(node, why) {
  const h = helpers.get(node);
  if (!h) return;
  helpers.delete(node);
  pool.removeRemote(node);
  if (h.waiter) h.waiter([]);
  console.log(`Helper ${h.name} left (${why}) - ${WORKERS + helperEngines()} engines now`);
  runningJobs().forEach((j) => j.log.push(`${new Date().toLocaleTimeString()}  Helper ${h.name} left (${why}); its jobs went back to the queue`));
  rebalance();
}
function flushHelper(h) {
  if (!h.waiter || !h.outbox.length) return;
  const w = h.waiter; h.waiter = null;
  w(h.outbox.splice(0));
}
async function remotePull(req, res, b) {
  if (role !== 'main') return send(res, 409, { error: 'This computer is not the main one.', notMain: true });
  if (b.version !== VERSION) return send(res, 409, { error: `Different optimizer version (main ${VERSION}, helper ${b.version}) - update both (git pull) and start them again.` });
  const node = String(b.node || '').slice(0, 120), session = String(b.session || '');
  const engines = Math.max(0, Math.min(256, Math.floor(Number(b.engines) || 0)));
  if (!node || !engines) return send(res, 400, { error: 'Bad helper.' });
  let h = helpers.get(node);
  // A new start of that computer (or other engines): its old jobs are lost.
  if (h && (h.session !== session || h.engines !== engines)) { dropHelper(node, 'restarted'); h = null; }
  if (!h) {
    h = { node, session, name: String(b.name || node).slice(0, 60), engines, outbox: [], waiter: null, lastSeen: Date.now() };
    helpers.set(node, h);
    attachHelper(h, 'main');
    console.log(`Helper ${h.name} joined: ${engines} engines - ${WORKERS + helperEngines()} engines now`);
    runningJobs().forEach((j) => j.log.push(`${new Date().toLocaleTimeString()}  Helper ${h.name} joined with ${engines} engines`));
    rebalance();
  }
  h.lastSeen = Date.now();
  if (h.waiter) h.waiter([]); // (an older poll of the same helper)
  const jobs = await new Promise((resolve) => {
    h.waiter = resolve;
    // (a helper that went away mid-poll: no one to hand jobs to)
    res.on('close', () => { if (h.waiter === resolve) { h.waiter = null; resolve([]); } });
    flushHelper(h);
    setTimeout(() => { if (h.waiter === resolve) { h.waiter = null; resolve([]); } }, 15000);
  });
  h.lastSeen = Date.now();
  send(res, 200, { jobs, version: VERSION, node: NODE, lan: lanAddrs() });
}
function remoteDone(res, b) {
  const h = helpers.get(String(b.node || ''));
  if (!h || h.session !== String(b.session || '')) return send(res, 409, { error: 'Unknown helper.' });
  h.lastSeen = Date.now();
  (Array.isArray(b.results) ? b.results : []).forEach((r) => {
    pool.remoteDone(h.node, r.rid, r.result, r.error);
  });
  send(res, 200, { ok: true });
}
// A main thread busy for seconds answers no one (the tunnel then gives
// the helpers 502): say so, with the time, to match it to their log.
{
  let tick = Date.now();
  setInterval(() => {
    const late = Date.now() - tick - 1000;
    if (late > 3000) console.error(`  ${new Date().toLocaleTimeString()} the optimizer was busy for ${(late / 1000).toFixed(1)} s (nothing could be answered)`);
    tick = Date.now();
  }, 1000).unref();
}
setInterval(() => {
  // A helper polls again right after each answer: one with no poll open
  // for 12 s is gone (or its network is); 45 s is the limit either way.
  for (const h of helpers.values()) {
    const quiet = Date.now() - h.lastSeen;
    if (quiet > 45000 || (!h.waiter && quiet > 12000)) dropHelper(h.node, `no answer for ${Math.round(quiet / 1000)} s`);
  }
  if (pool.requeueStale(180000)) console.log('Jobs a helper never answered went back to the queue');
}, 4000).unref();

// ---------- the main computer or a helper (--share <site>) ----------
// Every 25 s each computer "claims" at the site: the first one gets the
// main role (opens the tunnel, the site shows its page), the others are
// told the main one's address and help it. A main that stops claiming for
// 75 s loses the role to the next helper that asks. A site without this
// (older) gets the old way: this computer is the shared one.
const NODE = `${os.hostname()}:${PORT}`;
const SESSION = require('crypto').randomBytes(8).toString('hex');
const NO_TUNNEL = process.env.OPTIMIZER_NO_TUNNEL === '1'; // local testing: http://127.0.0.1:<port> instead of a tunnel
let role = null, tunnelUrl = null, mainUrl = null, mainName = null, legacy = false;
// Helpers on the same network reach the main computer straight, not
// through the Cloudflare tunnel (a free quick tunnel drops now and then:
// HTTP 502). Its own port (--lan-port, default the port + 1) answers only
// the helpers' two calls and the ping, and only with the key. --no-lan: off.
const LAN_PORT = Number(arg('lan-port', PORT + 1));
const NO_LAN = process.argv.includes('--no-lan');
let lanServer = null, lanUp = false;
const keyOk = (k) => { const a = Buffer.from(String(k || '')), b = Buffer.from(SHARE_KEY); return !!SHARE_KEY && a.length === b.length && require('crypto').timingSafeEqual(a, b); };
const privateIp = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
// (--lan-host <ip>: the address to give the helpers, when this computer
// has several networks - a VPN, a virtual machine's - and picks a wrong one)
const LAN_HOST = arg('lan-host', '');
function lanAddrs() {
  if (!lanUp) return [];
  if (LAN_HOST) return [`http://${LAN_HOST}:${LAN_PORT}`];
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal && privateIp(a.address)) out.push(`http://${a.address}:${LAN_PORT}`);
  return out;
}
function startLan() {
  if (NO_LAN || lanServer || !SHARE_KEY) return;
  lanServer = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://localhost').pathname;
    if (req.method !== 'POST' || !keyOk(req.headers['x-optimizer-key'])) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('Forbidden'); }
    try {
      if (p === '/api/remote/ping') return send(res, 200, { node: NODE, main: role === 'main' });
      if (p === '/api/remote/pull') return remotePull(req, res, await readBody(req));
      if (p === '/api/remote/done') return remoteDone(res, await readBody(req));
    } catch (e) { return send(res, 400, { error: e.message }); }
    send(res, 404, { error: 'Not here.' });
  });
  lanServer.on('error', (e) => { lanUp = false; console.error(`  local network port ${LAN_PORT} not open (${e.code || e.message}) - helpers use the tunnel only`); });
  lanServer.listen(LAN_PORT, '0.0.0.0', () => { lanUp = true; console.log(`Helpers on this network: ${lanAddrs().join(', ') || '(no local address)'}`); });
}
function stopLan() { if (lanServer) { try { lanServer.close(); } catch (e) { /* closed */ } } lanServer = null; lanUp = false; }
function coordinate() {
  if (!SHARE_KEY) { console.error('--share needs OPTIMIZER_KEY (the same key as on the site).'); return; }
  startSync();
  claim();
  setInterval(claim, 25000);
}
async function claim() {
  const site = String(SHARE).replace(/\/+$/, '');
  if (legacy) return tellLegacy(site);
  try {
    const r = await fetch(`${site}/api/optimizer/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: SHARE_KEY, node: NODE, name: os.hostname(), url: role === 'main' ? tunnelUrl : null, engines: WORKERS }), signal: AbortSignal.timeout(20000) });
    if (r.status === 404) { legacy = true; console.log(`${site} does not pick a main computer yet - sharing this one the old way.`); if (role !== 'main') becomeMain(); return; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { console.error(`  ${site} refused: ${d.error || r.status}`); return; }
    if (d.role === 'main') {
      if (role !== 'main') becomeMain();
      else if (tunnelUrl && !claim.shown) { console.log(`Shared: ${site}/optimizer/ (main computer)`); claim.shown = true; }
    } else if (d.role === 'helper') {
      if (role === 'main') stopMain('another computer is the main one now');
      if (role !== 'helper') console.log(`Helper mode: lending ${WORKERS} engines to ${d.mainName || 'the main computer'}`);
      role = 'helper';
      mainName = d.mainName || null;
      if (d.main && d.main !== mainUrl) mainUrl = d.main;
      helperLoop();
    }
  } catch (e) { console.error(`  could not reach ${site}: ${e.message}`); }
}
async function tellLegacy(site) {
  if (!tunnelUrl) return;
  try {
    const r = await fetch(`${site}/api/optimizer/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: tunnelUrl, key: SHARE_KEY }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) console.error(`  ${site} refused the tunnel: ${d.error || r.status}`);
    else if (!tellLegacy.ok) { console.log(`Shared: ${site}/optimizer/`); tellLegacy.ok = true; }
  } catch (e) { console.error(`  could not reach ${site}: ${e.message}`); }
}
function becomeMain() {
  role = 'main';
  startLan();
  mainUrl = null; mainName = null;
  claim.shown = false;
  console.log('Main computer: opening the tunnel…');
  if (NO_TUNNEL) { tunnelUrl = `http://127.0.0.1:${PORT}`; setTimeout(claim, 200); return; }
  const { spawn } = require('child_process');
  const cf = tunnelProc = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  cf.on('error', (e) => console.error(`Could not start cloudflared (${e.message}). Install it: winget install --id Cloudflare.cloudflared`));
  const read = (buf) => {
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(buf));
    if (m && m[0] !== tunnelUrl) {
      tunnelUrl = m[0];
      claim.shown = false; tellLegacy.ok = false;
      // The new address takes a few seconds to answer.
      setTimeout(claim, 4000);
    }
  };
  // (cloudflared's errors - a lost connection to Cloudflare, an origin
  // that did not answer - so a helper's HTTP 502 can be matched to one)
  let cfLast = '';
  const cfErr = (buf) => String(buf).split('\n').forEach((ln) => {
    if (!/\bERR\b|error=|Unregistered|Retrying connection|terminated/i.test(ln)) return;
    const msg = ln.replace(/^\S+\s+/, '').trim().slice(0, 240);
    if (msg && msg !== cfLast) { cfLast = msg; console.error(`  ${new Date().toLocaleTimeString()} tunnel: ${msg}`); }
  });
  cf.stdout.on('data', (b) => { read(b); cfErr(b); });
  cf.stderr.on('data', (b) => { read(b); cfErr(b); });
  cf.on('exit', (code) => {
    if (tunnelProc !== cf) return;
    tunnelProc = null; tunnelUrl = null;
    console.error(`cloudflared stopped (${code}); the site shows the optimizer as offline.`);
  });
}
function stopMain(why) {
  console.log(`No longer the main computer: ${why}.`);
  role = null;
  stopLan();
  if (tunnelProc) { const t = tunnelProc; tunnelProc = null; try { t.kill(); } catch (e) { /* gone */ } }
  tunnelUrl = null;
  [...helpers.keys()].forEach((n) => dropHelper(n, 'this computer is no longer the main one'));
}

// The helper's side: one long poll at a time for jobs, results sent back
// as soon as they are ready (a few at once).
let helperRunning = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function helperLoop() {
  if (helperRunning) return;
  helperRunning = true;
  let fails = 0, joined = null, lostAt = 0;
  // lan: the main computer's address on this network once it answered
  // there (for that main only); lanNext: when to try it again after a loss
  let lan = null, lanFor = null, lanNext = 0, lanList = [], mainNode = null;
  const tryLan = async () => {
    for (const u of lanList) {
      try {
        const r = await fetch(`${u}/api/remote/ping`, { method: 'POST', headers: { 'x-optimizer-key': SHARE_KEY }, signal: AbortSignal.timeout(2500) });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.main && (!mainNode || d.node === mainNode)) { lan = u; lanFor = mainUrl; console.log(`  ${new Date().toLocaleTimeString()} connected over the local network (${u}) - not through the tunnel`); return; }
      } catch (e) { /* not reachable from here */ }
    }
    lanNext = Date.now() + 60000;
  };
  while (role === 'helper') {
    if (lan && lanFor !== mainUrl) { lan = null; lanList = []; mainNode = null; }
    if (!lan && lanList.length && Date.now() >= lanNext) await tryLan();
    const url = lan || mainUrl;
    if (!url) { await sleep(5000); continue; }
    try {
      const r = await fetch(`${url}/api/remote/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-optimizer-key': SHARE_KEY }, body: JSON.stringify({ node: NODE, session: SESSION, name: os.hostname(), engines: WORKERS, version: VERSION }), signal: AbortSignal.timeout(40000) });
      const d = await r.json().catch(() => ({}));
      if (r.status === 409) {
        if (d.notMain) { mainUrl = null; lan = null; lanList = []; claim(); await sleep(3000); continue; }
        console.error(`  ${d.error || 'refused by the main computer'}`);
        await sleep(60000);
        continue;
      }
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      if (url !== lan && Array.isArray(d.lan)) { lanList = d.lan.filter((u) => /^http:\/\/[\d.]+:\d+$/.test(u)); mainNode = d.node || null; }
      if (joined !== url && url !== lan) { joined = url; console.log(`Helping ${mainName || 'the main computer'} (${url}) with ${WORKERS} engines`); }
      else if (fails) console.log(`  ${new Date().toLocaleTimeString()} back after ${Math.round((Date.now() - lostAt) / 1000)} s (${fails} failed tries)`);
      fails = 0;
      (d.jobs || []).forEach((j) => (j.cancel != null ? cancelRemote(url, j) : runRemote(url, j)));
    } catch (e) {
      // (the local network failed: back to the tunnel at once, the local
      // address tried again in a minute)
      if (url === lan) { console.error(`  ${new Date().toLocaleTimeString()} local network connection lost (${e.message}) - through the tunnel`); lan = null; lanNext = Date.now() + 60000; continue; }
      fails++;
      if (fails === 1) { lostAt = Date.now(); console.error(`  ${new Date().toLocaleTimeString()} lost the main computer (${e.message}) - retrying`); }
      await sleep(Math.min(10000, 1000 * fails));
      if (fails % 3 === 0) claim();
    }
  }
  helperRunning = false;
}
const doneOut = [];
let doneTimer = null;
function runRemote(url, j) {
  pool.run(j.msg, `${url} ${j.pool} ${j.rid}`).then((result) => ({ rid: j.rid, pool: j.pool, result }), (e) => (e && e.cancelled ? null : { rid: j.rid, pool: j.pool, error: e && e.message ? e.message : String(e) }))
    .then((r) => { if (!r) return; doneOut.push(Object.assign(r, { url })); if (!doneTimer) doneTimer = setTimeout(sendDone, 15); });
}
// The main computer answered that job itself: drop it if it hasn't started.
function cancelRemote(url, j) {
  pool.cancel(`${url} ${j.pool} ${j.cancel}`);
}
async function sendDone() {
  doneTimer = null;
  const batch = doneOut.splice(0);
  const byUrl = new Map();
  batch.forEach((r) => { if (!byUrl.has(r.url)) byUrl.set(r.url, []); byUrl.get(r.url).push({ rid: r.rid, pool: r.pool, result: r.result, error: r.error }); });
  for (const [url, results] of byUrl) {
    for (let t = 0; t < 2; t++) {
      // (a second try through the tunnel when the local address failed)
      const to = t && mainUrl && url !== mainUrl ? mainUrl : url;
      try {
        const r = await fetch(`${to}/api/remote/done`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-optimizer-key': SHARE_KEY }, body: JSON.stringify({ node: NODE, session: SESSION, results }), signal: AbortSignal.timeout(20000) });
        if (r.ok || r.status === 409) break;
      } catch (e) { /* once more, then the main one queues them again itself */ }
    }
  }
}
