#!/usr/bin/env node
'use strict';
// The wiki's interactive World Map (the {{worldmap}} tag, public/wiki/
// worldmap.js), made from the game itself (the battle-sim bundle): the
// Season map's hexes as the game lays them out, each island's tile cost,
// landmarks, minibosses and boss (abilities by level), and the Reaches
// past every capital. Written to public/wiki/worldmap.json.
//
// Run it again after a game update:
//   node --stack-size=7000 tools/update/build-worldmap.js

const fs = require('fs');
const path = require('path');
const { createEngine } = require('../../server/battle-sim/engine.js');

const keep = [console.log, console.warn, console.error];
console.warn = console.error = () => {};
const engine = createEngine({ fastLog: 'none' });
[console.log, console.warn, console.error] = keep;
const { M } = engine.__h;
const G = M.mapWorld, B = M.mapBoss, RC = M.mapReach, RW = M.raidWar, TL = M.mapTalents;
const AB = (M.dgAbilities && M.dgAbilities.DUNGEON_ABILITIES) || {};
const w = G.getSeasonMapWorld();
const clean = (s) => String(s || '').replace(/\{\{[^}]*\}\}/g, '').replace(/\s+/g, ' ').trim();

const terrains = Object.keys(G.SEASON_MAP_TERRAINS);
const regionKeys = [...w.regions.keys()];
const rIndex = Object.fromEntries(regionKeys.map((k, i) => [k, i]));
const LM = ['', 'cache', 'shrine', 'tower'];
const P0 = G.newSeasonMapProgress();
// abilities: [{ id, t (title), b (text) }]; elsewhere by their index
const abilities = [];
const abIndex = {};
const ab = (ids) => (ids || []).map((id) => { if (abIndex[id] == null) { abIndex[id] = abilities.length; abilities.push({ id, t: clean((AB[id] || {}).title || id), b: clean((AB[id] || {}).body) }); } return abIndex[id]; });
// A boss's abilities by level are the same for every island of a school
// and kind: bossAb[school][kind] (b island boss, o capital Sovereign, m miniboss)
const bossAb = {};
const shareAb = (school, kind, fn) => { const s = bossAb[school] || (bossAb[school] = {}); if (!s[kind]) s[kind] = byLevel(fn); };
const MAXL = 60;
// A boss's abilities by level: [[from level, ids], ...] (only where they change)
function byLevel(fn) {
  const out = [];
  let last = '';
  for (let L = 1; L <= MAXL; L++) {
    const ids = ab(fn(L));
    const k = ids.join(',');
    if (k !== last) { out.push([L, ids]); last = k; }
  }
  return out;
}

const raidKeys = new Set(RW.raidWarRegionKeys());
const regions = regionKeys.map((key) => {
  const g = w.regions.get(key);
  const tiles = g.tileKeys.map((k) => w.tiles.get(k));
  const out = {
    key, name: g.name, school: g.school, ring: g.ring, order: g.order, capital: !!g.isCapital, prereq: g.prereqKey || null,
    center: g.centerKey.split(',').map(Number), tiles: tiles.length,
    cost: G.seasonMapRegionTileCost(g),
    bossTiles: g.school === 'core' ? 0 : G.seasonMapBossTilesNeeded(g),
    minis: tiles.filter((t) => t.mini).length,
    landmarks: { cache: tiles.filter((t) => t.landmark === 'cache').length, shrine: tiles.filter((t) => t.landmark === 'shrine').length, tower: tiles.filter((t) => t.landmark === 'tower').length },
  };
  if (g.school !== 'core') {
    const b1 = B.describeSeasonMapBoss(P0, g);
    out.boss = { name: b1.name, overlord: !!b1.milestone };
    shareAb(g.school, b1.milestone ? 'o' : 'b', (L) => B.describeSeasonMapBoss({ bosses: { [key]: L } }, g).abilityIds);
    const mt = tiles.find((t) => t.mini);
    if (mt) { const m1 = B.describeSeasonMapMini(P0, mt.key); out.mini = { name: m1.name }; shareAb(g.school, 'm', (L) => B.describeSeasonMapMini({ minis: { [mt.key]: L } }, mt.key).abilityIds); }
  }
  if (raidKeys.has(key)) {
    const b = RW.describeRaidWarBoss(key);
    out.raid = { name: b.name, level: b.level, overlord: !!b.milestone, ab: ab(b.abilityIds) };
  }
  return out;
});
// [q, r, region, terrain, landmark (0 none, 1 cache, 2 shrine, 3 tower), mini, cost]
const tiles = [...w.tiles.values()].map((t) => [t.q, t.r, rIndex[t.regionKey], terrains.indexOf(t.terrain), Math.max(0, LM.indexOf(t.landmark || '')), t.mini ? 1 : 0, G.seasonMapTileCost(t, P0)]);
const weak = {};
Object.keys(G.SEASON_MAP_SCHOOLS).filter((s) => s !== 'core').forEach((s) => {
  const r = w.regions.get(regionKeys.find((k) => w.regions.get(k).school === s));
  weak[s] = B.describeSeasonMapBoss({ bosses: { [r.key]: 30 } }, r).weakTo.slice();
});

// The Reaches: past each capital, islands without end (the first 48 here).
const REACH_N = 48;
const reaches = {};
Object.keys(G.SEASON_MAP_SCHOOLS).filter((s) => s !== 'core').forEach((s) => {
  const list = [];
  for (let i = 1; i <= REACH_N; i++) {
    const isl = RC.seasonMapReachIsland(s, i);
    const d = B.describeSeasonMapReachBoss(s, i);
    list.push({ i, name: isl.name, wonder: !!isl.wonder, twist: isl.twistId, tiles: isl.tiles, bossTiles: isl.bossTiles,
      cost: RC.seasonMapReachTileCost(s, i, P0), level: d.level, builds: d.builds, boss: d.name, hp: +d.reach.hpMult.toFixed(3), atk: +d.reach.attackMult.toFixed(3), rounds: d.reach.roundsDelta || 0, ab: ab(d.abilityIds) });
  }
  reaches[s] = { name: RC.seasonMapReachName(s), islands: list };
});
// Their shapes on the map, as the game draws them (seasonMapReachShape):
// the first REACH_DRAWN islands of each Reach, out at sea past the capital.
// shapes[school] = [{ i, c: [q, r] (its centre), t: [[q, r, colour, tree]] }]
const REACH_DRAWN = 8;
let shapeMod = null;
for (let id = 3300; id < 3600 && !shapeMod; id++) { try { const m = engine.__h.R(id); if (m && m.seasonMapReachShape) shapeMod = m; } catch (e) { /* not this one */ } }
const reachColors = [];
const colorIdx = (c) => { let i = reachColors.indexOf(c); if (i < 0) { i = reachColors.length; reachColors.push(c); } return i; };
Object.keys(reaches).forEach((s) => {
  reaches[s].shapes = [];
  if (!shapeMod) return;
  for (let i = 1; i <= REACH_DRAWN; i++) {
    const sh = shapeMod.seasonMapReachShape(w, s, i);
    if (!sh) break;
    reaches[s].shapes.push({ i, c: [sh.center.q, sh.center.r], t: sh.tiles.map((t) => [t.q, t.r, colorIdx(t.color), t.tree ? 1 : 0]) });
  }
});

const BT = B.SEASON_MAP_BOSS_TUNING;
const out = {
  game: '1.0.11',
  schools: G.SEASON_MAP_SCHOOLS,
  terrains: terrains.map((k) => ({ key: k, color: G.SEASON_MAP_TERRAINS[k].color, glyph: G.SEASON_MAP_TERRAINS[k].glyph })),
  regions, tiles, weak, abilities, bossAb, reaches, reachColors,
  mountains: w.mountains.map((m) => [m.q, m.r]),
  islets: w.islands.map((m) => [m.q, m.r]),
  shallows: w.shallows.map((m) => [m.q, m.r, m.depth]),
  roads: w.roads.map((p) => p.map((k) => k.split(',').map(Number))),
  seaLabels: w.seaLabels.map((s) => ({ x: s.x, y: s.y, name: s.name })),
  bounds: w.bounds,
  rules: {
    stepCost: G.SEASON_MAP_STEP_TILE_COST, coreCost: G.SEASON_MAP_CORE_TILE_COST, bossShare: G.SEASON_MAP_BOSS_SHARE,
    landmarks: G.SEASON_MAP_LANDMARKS, sight: G.SEASON_MAP_SIGHT,
    buildsFromLevel: BT.buildsFromLevel, maxRounds: BT.maxRounds, offSchool: BT.offSchoolDamageMult,
    perks: BT.perks, miniHp: BT.miniHpMult, miniAtk: BT.miniAttackMult, miniDamagePct: BT.miniDamagePct, milestoneHp: BT.milestoneHpMult,
    curve: BT.curve, reach: RC.SEASON_MAP_REACH_TUNING, twists: RC.SEASON_MAP_REACH_TWISTS,
    talentCost: TL.SEASON_MAP_TALENTS.filter((t) => /CostReduction|cacheBonus/.test(t.effect)).map((t) => ({ label: t.label, effect: t.effect, values: t.values })),
  },
};
const file = path.join(__dirname, '..', '..', 'public', 'wiki', 'worldmap.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${file}: ${regions.length} regions, ${tiles.length} tiles, ${abilities.length} abilities, ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
