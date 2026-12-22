'use strict';
// Raid Wars (Season 2, OTA 1.0.10.79): a raid's five builds against an
// island's raid boss. The game's rules (module 3281, RAID_WAR_TUNING):
// - five slots, the slot gives the role: TANK (draws the boss's
//   single-target abilities, takes less damage), HEALER (its healing also
//   heals the others, a party barrier every 3 rounds) and three DAMAGE -
//   any build can stand in any slot;
// - each island's boss is of one school, at the island's level (4 to 16,
//   the 8th island an Overlord), with that school's abilities, and weak to
//   three schools: builds of the other schools deal a tenth of their
//   damage;
// - every kill brings the boss back one level stronger for that raid
//   (+18% health, +17% attack: `plus`); 25 rounds; the raid with the
//   highest kill holds the island (then fewer rounds, then more Health).
// The search: a team (tank, healer, damage x3), each build in turn
// searched with the other four fixed (optimizeBuild with the team as the
// target, as the Dungeons party); the damage builds first try each school
// the bosses are weak to. A change is kept only when the whole team does
// better on the same fights. Climb: once the team kills the boss in
// killShare of its tries, the boss levels above are tried and the search
// goes on one level past the highest kill.
const { optimizeBuild, Tuner } = require('./search');

const DEFAULT_ROLES = ['tank', 'heal', 'dps', 'dps', 'dps'];
// How Raid Wars are won (engine tests, 1.0.10.79, three teams, 60 fights
// each at the level the team kills half the time):
// - the slot gives the role runes, at level 6: the TANK slot Taunt (draws
//   the boss's single-target abilities) and Bulwark (-22% damage taken),
//   the HEALER slot Heal Spread (67% of its own healing goes to the
//   others) and Warding (a barrier of 11% of each build's own Health
//   every 3 rounds); damage slots get nothing;
// - fights are lost by a wipe, not on time: the tank falls, then the rest;
//   a damage build in the tank slot or no tank: 0-13% kills (from 50-83%);
// - the tank's own damage is 1-2% of the team's: it only has to live;
// - a healer build added nothing over a damage build in the Healer slot
//   (the runes do the healing, and a damage build's own heals spread too):
//   50% -> 53% and 83% -> 93% kills, in fewer rounds;
// - damage wins: the best damage build in all three damage slots took a
//   team from 83% to 100% kills in 10.6 rounds instead of 17.
// The leaderboard: the highest level killed, then fewer rounds, then more
// Health left (raidWarScore); a fight not won counts the boss's Health only.
// So: one survival tank, four damage builds of the schools the boss is
// weak to (the Healer slot searched as a damage slot), copies allowed.
// Schools a tank / healer starts from (the search may leave them; Raid
// Wars start the Healer slot from a weak school instead).
const TANK_SCHOOLS = ['thorns', 'holy', 'frost'];
const HEAL_SCHOOLS = ['vampire', 'holy', 'bleed'];
const KEY = (g) => JSON.stringify(g);

// Kill share and the rest of a measurement of the team.
// fx: the fight - { op: 'raidWar' } (default) or { op: 'mapFight', perks }.
async function measure(pool, team, bosses, plus, n, seed0, maxRounds, fx) {
  fx = fx || {};
  const per = Math.max(bosses.length, Math.min(240, n));
  // (split over the engines in parts that keep the boss rotation)
  const parts = [];
  const step = Math.max(bosses.length, Math.ceil(per / 4 / bosses.length) * bosses.length);
  for (let at = 0; at < per; at += step) parts.push(pool.run({ op: fx.op || 'raidWar', team, bosses, plus, perks: fx.perks, maxRounds, n: Math.min(step, per - at), seed0: seed0 + at }));
  const rs = await Promise.all(parts);
  const out = { n: 0, wins: 0, winRounds: 0, rounds: 0, partyHp: 0, bossHp: 0, margin: 0, byBoss: {}, kits: null, bosses: null };
  for (const r of rs) {
    for (const k of ['n', 'wins', 'winRounds', 'rounds', 'partyHp', 'bossHp', 'margin', 'sweeps']) out[k] = (out[k] || 0) + (r[k] || 0);
    // (Arena 3v3: how often each build / each of theirs fell)
    for (const k of ['deaths', 'theirDeaths']) if (Array.isArray(r[k])) { out[k] = out[k] || r[k].map(() => 0); r[k].forEach((d, i) => { out[k][i] += d; }); }
    if (!out.kits && r.kits) out.kits = r.kits;
    if (!out.bosses && r.bosses) out.bosses = r.bosses;
    for (const [b, x] of Object.entries(r.byBoss || {})) {
      const t = out.byBoss[b] || (out.byBoss[b] = { n: 0, kills: 0, killRounds: 0, rounds: 0, partyHp: 0, bossHp: 0, sweeps: 0 });
      for (const k of Object.keys(t)) t[k] += x[k] || 0;
    }
  }
  out.killShare = out.n ? out.wins / out.n : 0;
  out.fitness = out.n ? out.wins / out.n + 0.3 * out.margin / out.n : -1;
  return out;
}

// The highest boss level +plus the team still kills in `share` of its
// tries against one boss (from 0: doubling, then halving back).
async function maxPlus(pool, team, boss, share, n, seed0, maxRounds, cap, fx) {
  const ok = async (p) => (await measure(pool, team, [boss], p, n, seed0, maxRounds, fx)).killShare >= share;
  if (!(await ok(0))) return -1;
  let lo = 0, hi = 1;
  while (hi <= cap && (await ok(hi))) { lo = hi; hi *= 2; }
  if (hi > cap) return lo;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (await ok(mid)) lo = mid; else hi = mid; }
  return lo;
}

// Map (Season Map): op 'mapFight', roles ['dps', 'dps', 'dps'] (no roles:
// up to three builds), activeAt(level) - how many of them fight at the
// level tried (1, 2 from boss level 10, 3 from 21), perks: map power.
// Arena 3v3 (op 'arenaTeam', arena: true): bosses = the opposing
// lineups (three builds each), no levels; the Arena's lock-in rules hold
// across the three builds - no Legendary / Mythic effect twice, no
// identity school shared - and the damage schools tried are the ones the
// other two builds leave free (ARENA_SCHOOLS, in turn).
const ARENA_SCHOOLS = ['vampire', 'execute', 'thorns', 'shadow', 'frost', 'fire', 'lightning', 'poison', 'bleed', 'holy'];
// Arena archetypes: a kit is searched around a main school and a second
// one (Space.setArchetype) - the second sets up or multiplies the first,
// as in top kits: VAMPIRE + EXECUTE (Overkill from 45% Health), LIGHTNING
// + SHADOW (Veilwalk / Aftermath after a Stun), FIRE + FROST (Deep Freeze,
// Frozen Wall), SHADOW + FROST (Shatter on Frozen), THORNS + VAMPIRE,
// LIGHTNING + BLEED. A main school's partners, best known first (none: the
// school alone).
const ARCH_PARTNERS = {
  vampire: ['execute', 'thorns'], execute: ['vampire', 'bleed'], lightning: ['shadow', 'bleed'], shadow: ['frost', 'lightning'],
  fire: ['frost', 'lightning'], frost: ['fire', 'shadow'], thorns: ['vampire', 'holy'], bleed: ['lightning', 'execute'],
  poison: ['shadow', 'fire'], holy: ['thorns', 'vampire'],
};
const SOS = require('./synergy').SCHOOL_OF_STAT;
// Arena 3v3 (arena) also takes the Lineup vs Lineup options:
// avoid: schools left out; counter: every free school tried in each slot
// (60% of the fights) instead of three; extraSeeds: kit-library genomes
// tried as starts in each round; aim: a win chance (0-1) to get as close
// to as possible instead of the highest; maxShared + oppEffects: at most
// that many effects in common with any of their kits (New builds only);
// minSweep: the share of wins that should be 3:0 (short of it costs);
// only + fresh: the slots searched (a rerun of one kit), started over.
async function optimizeRaidWar({ pool, makeSpace, bosses, info, plus, climb, killShare, budget, start, tune, onProgress, onNote, onTeam, shouldStop, maxRounds, op, perks, roles, activeAt, arena, avoid, counter, extraSeeds, aim, maxShared, oppEffects, minSweep, only, fresh, stopAtKill }) {
  // (Run until: the search ends as soon as the team kills stopAtKill - the
  // caller checks it on more fights; it used to go on for the whole round)
  let bestKill = -1;
  const userStop = shouldStop;
  shouldStop = () => (userStop && userStop()) || (stopAtKill != null && bestKill >= stopAtKill);
  const SLOT_ROLES = roles || DEFAULT_ROLES;
  const fx = { op: op || 'raidWar', perks: perks || null };
  // (Raid Wars: the Healer slot is searched as a damage slot - see above)
  const raid = !arena && fx.op === 'raidWar';
  // Map (engine tests, three builds against a land's boss at the level they
  // kill it half the time): the boss hits the FIRST build - 80% of the
  // damage taken - and only the first one fights below level 10, the first
  // two below 21; fights are lost on time (12 rounds), not by a wipe. The
  // order alone took a team from 83% kills to 3% (2-1-3) or 32% (3-2-1),
  // and copies of one build did worse (0-43%): the first build has to take
  // the hits and still deal damage. So the order of the builds is tried
  // at the end (every order of the slots that fight).
  const mapMode = !arena && fx.op === 'mapFight';
  const dmgRole = (r) => r === 'dps' || (raid && r === 'heal');
  const AS = ARENA_SCHOOLS.filter((x) => !(avoid || []).includes(x));
  const searched = (k) => !only || only.includes(k);
  const M_ = async (t, b, p, n, s, r) => {
    const m = await measure(pool, t, b, p, n, s, r, fx);
    // (3:0 wins short of minSweep cost; a 3:0 is the most LP)
    if (minSweep && m.wins) m.fitness -= Math.max(0, minSweep - (m.sweeps || 0) / m.wins) * 0.5;
    return m;
  };
  // Better than the team as it is: higher fitness, or (aim) closer to the aim.
  const better = (m, c) => (aim != null ? Math.abs(m.killShare - aim) < Math.abs(c.killShare - aim) - 1e-9 || (Math.abs(m.killShare - aim) === Math.abs(c.killShare - aim) && m.fitness > c.fitness) : m.fitness > c.fitness);
  // slots that fight at the level now (all of them in Raid Wars)
  const active = () => (activeAt ? Math.max(1, Math.min(SLOT_ROLES.length, activeAt(level))) : SLOT_ROLES.length);
  const note = onNote || (() => {});
  const stop = () => !!(shouldStop && shouldStop());
  const share = killShare || 0.2;
  let level = Math.max(0, plus || 0);
  // (every progress report says the boss level now and the one the search
  // started from - Climb moves it up as soon as the team kills it)
  const startPlus = level;
  if (onProgress && !arena) { const op0 = onProgress; onProgress = (p) => op0(Object.assign({}, p, { plus: level, startPlus })); }
  maxRounds = maxRounds || 25;
  // Schools the bosses picked are weak to, most bosses first.
  const weakCount = {};
  for (const b of info) for (const s of b.weakTo) weakCount[s] = (weakCount[s] || 0) + 1;
  const weak = Object.keys(weakCount).sort((a, b) => weakCount[b] - weakCount[a]);
  let used = 0;
  const seedBase = Math.floor(Math.random() * 1e9);
  const spaces = {};
  const spaceOf = (school) => spaces[school || ''] || (spaces[school || ''] = makeSpace(school || null));
  // Arena: one space per archetype ([main, second]) - the kit keeps its
  // main school as its identity and its items to the two schools.
  const archSpaces = {};
  // Off by default (OPT_SEARCH=arch: on). Benchmark (Lineup 3v3 from
  // scratch against the top lineup, 6,000 fights, 4 runs, each team on 600
  // fresh fights): archetypes 3.1% wins (95% of Mastery lines in two
  // schools), archetypes + library kits 65.8% (92%), library kits alone
  // 92.6% (85%), the old search 31.9% (85%) - kept to two schools, kits
  // were tidier and lost more.
  const NOARCH = !(process.env.OPT_SEARCH || '').split(',').includes('arch');
  const archSpace = (a) => { if (NOARCH) return spaceOf(null); const k = a.filter(Boolean).join('+'); if (!archSpaces[k]) { const sp = makeSpace(a[0]); sp.setArchetype(a); archSpaces[k] = sp; } return archSpaces[k]; };
  let plain = null;
  // (a kit's archetype: its two most common Masteries)
  const archOf = (g) => { plain = plain || makeSpace(null); return plain.themeOf(g, true).m.map((m) => SOS[m]).filter(Boolean); };
  // (a main school's partner not taken as an identity school by the other kits)
  const partnerFor = (sc, taken) => (ARCH_PARTNERS[sc] || []).find((p) => !(taken || []).includes(p)) || null;
  const kitSpace = (g) => (arena ? archSpace(archOf(g)) : spaceOf(null));
  // The team to start from: the loaded one, else a themed build of a
  // fitting school in each slot (damage: the weak schools in turn).
  const firstDps = SLOT_ROLES.indexOf('dps');
  let team = start && start.length === SLOT_ROLES.length ? start.slice() : SLOT_ROLES.map((role, i) => {
    const sc = arena ? AS[(i * 3) % AS.length] : role === 'tank' ? TANK_SCHOOLS[0] : role === 'heal' && !raid ? HEAL_SCHOOLS[0] : weak[((i - firstDps) % weak.length + weak.length) % weak.length];
    const sp = arena ? archSpace([sc, partnerFor(sc, SLOT_ROLES.map((_, j) => AS[(j * 3) % AS.length]).filter((x) => x !== sc))]) : spaceOf(sc);
    return sp.repair(sp.themed(), []);
  });
  const MEAS = Math.max(40, info.length * 8);
  // A change that looks better on the MEAS fights (40: about ±7 points of
  // kills) is checked again before it is kept: the new team and the team
  // as it is, on CONF fresh fights each (the same seeds for both) - a tank
  // a search kept at 78% -> 80% on 40 fights was worse on 360 (56% against
  // 59%). (confirmed(), below, once team / cur exist)
  const CONF = Math.max(120, MEAS * 3);
  let confirmN = 0;
  // ---- Arena lock-in rules (arena) ----
  const schoolsCache = new Map();
  const schoolsOf = async (g) => { const k = KEY(g); if (!schoolsCache.has(k)) schoolsCache.set(k, await pool.run({ op: 'schools', genome: g })); return schoolsCache.get(k); };
  const fxOf = (g) => spaceOf(null).effects(g);
  // Effects and schools of the other builds (for build k).
  async function bansFor(t, k) {
    if (!arena) return { effects: [], schools: [] };
    const others = t.filter((_, j) => j !== k);
    const schools = [...new Set((await Promise.all(others.map(schoolsOf))).flat())];
    return { effects: [...new Set(others.flatMap(fxOf))], schools };
  }
  async function legal(t) {
    if (!arena) return true;
    const fx = t.map(fxOf), sc = await Promise.all(t.map(schoolsOf));
    for (let a = 0; a < t.length; a++) for (let b = a + 1; b < t.length; b++) {
      if (fx[a].some((e) => fx[b].includes(e)) || sc[a].some((x) => sc[b].includes(x))) return false;
    }
    // (New builds only: at most maxShared effects in common with any of theirs)
    if (maxShared != null && oppEffects && oppEffects.length) {
      for (const f of fx) for (const o of oppEffects) if (f.filter((e) => o.includes(e)).length > maxShared) return false;
    }
    return true;
  }
  // Starts from the kit library for slot k (two at random, repaired around the others).
  const libSeeds = (bans) => {
    if (!extraSeeds || !extraSeeds.length) return [];
    const pick = [];
    for (let i = 0; i < 2; i++) pick.push(extraSeeds[Math.floor(Math.random() * extraSeeds.length)]);
    return pick.map((g) => spaceOf(null).repair(JSON.parse(JSON.stringify(g)), bans.effects));
  };
  // (a rerun from scratch: the slots searched start as new builds)
  if (only && fresh) for (const k of only) { const sc = AS[(k * 3 + 1) % AS.length]; const sp = arena ? archSpace([sc, partnerFor(sc, [])]) : spaceOf(null); team[k] = sp.repair(sp.themed(), []); }
  if (arena) {
    // (a start that breaks the rules: each build repaired around the ones before it)
    for (let k = 1; k < team.length; k++) { const b = await bansFor(team.slice(0, k + 1), k); team[k] = kitSpace(team[k]).repair(team[k], b.effects); }
  }
  let cur = await M_(team, bosses, level, MEAS, seedBase, maxRounds);
  used += cur.n;
  note(arena ? `Start: ${(cur.killShare * 100).toFixed(0)}% wins against ${bosses.length} opposing team${bosses.length === 1 ? '' : 's'}` : `Start: ${(cur.killShare * 100).toFixed(0)}% kills at boss level +${level} (${bosses.length} boss${bosses.length === 1 ? '' : 'es'})`);
  const progress = (label, k, extra) => onProgress && onProgress(Object.assign({ label, kit: k + 1, gen: 0, fights: used, budget, winRate: cur.killShare, n: cur.n, best: team[k] }, extra || {}));

  async function confirmed(trial, m) {
    if (!better(m, cur)) return false;
    const seeds = seedBase + 7777 + (confirmN++) * 1009;
    const a = await M_(trial, bosses, level, CONF, seeds, maxRounds); used += a.n;
    const b = await M_(team, bosses, level, CONF, seeds, maxRounds); used += b.n;
    const ok = better(a, b);
    if (!ok) note(`  (a change looked better on ${m.n} fights - ${(m.killShare * 100).toFixed(0)}% against ${(cur.killShare * 100).toFixed(0)}% - but not on ${a.n} more: ${(a.killShare * 100).toFixed(0)}% against ${(b.killShare * 100).toFixed(0)}%; not kept)`);
    return ok;
  }

  // Climb: from the level the team kills in `share` of its tries, up to the
  // first level it does not (+1, +2, +4 ... then halving back).
  // (bestKill, declared above: the highest level the team killed in `share`
  // of its tries - Run until stops on it; -1: none yet)
  async function climbUp() {
    if (!climb || cur.killShare < share || (stopAtKill != null && bestKill >= stopAtKill)) return;
    let lo = level, step = 1, hi = null;
    bestKill = Math.max(bestKill, lo);
    if (stopAtKill != null && bestKill >= stopAtKill) { note(`Climb: kills at +${lo} (at least ${Math.round(share * 100)}% of tries) - the target +${stopAtKill} is reached, this round ends`); return; }
    for (;;) {
      const m = await M_(team, bosses, lo + step, MEAS, seedBase, maxRounds); used += m.n;
      if (m.killShare >= share) { lo += step; step *= 2; if (lo >= 999 || (stopAtKill != null && lo >= stopAtKill)) break; } else { hi = lo + step; break; }
      if (stop()) break;
    }
    if (hi != null) { while (hi - lo > 1) { const mid = (lo + hi) >> 1; const m = await M_(team, bosses, mid, MEAS, seedBase, maxRounds); used += m.n; if (m.killShare >= share) lo = mid; else hi = mid; } }
    const next = Math.min(999, (hi != null ? hi : lo + 1));
    bestKill = Math.max(bestKill, lo);
    if (stopAtKill != null && bestKill >= stopAtKill) { note(`Climb: kills at +${lo} (at least ${Math.round(share * 100)}% of tries) - the target +${stopAtKill} is reached, this round ends`); level = lo; return; }
    note(`Climb: kills at +${lo} (at least ${Math.round(share * 100)}% of tries) - the search goes on at +${next}`);
    level = next;
    cur = await M_(team, bosses, level, MEAS, seedBase, maxRounds); used += cur.n;
  }
  await climbUp();

  // Arena: a kit of the library (top kits, History) put in slot k as it is
  // (repaired around the other two) - proven builds of any school; the best
  // of up to `max` tried kept when the whole team does better. Searched
  // only around an archetype, kits could not reach them any more (3% wins
  // against the top lineup where the search that could took 32%).
  const libKey = (g) => KEY(g.slots);
  async function librarySwap(k, max) {
    if (!arena || !extraSeeds || !extraSeeds.length || stop()) return false;
    const bans = await bansFor(team, k);
    const pool0 = extraSeeds.filter((g) => !bans.schools.includes(archOf(g)[0]) && libKey(g) !== libKey(team[k]));
    const pick = pool0.sort(() => Math.random() - 0.5).slice(0, max);
    let best = null;
    for (const g0 of pick) {
      if (stop()) break;
      const g = archSpace(archOf(g0)).repair(JSON.parse(JSON.stringify(g0)), bans.effects);
      const trial = team.slice(); trial[k] = g;
      if (!(await legal(trial))) continue;
      const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
      if (!best || better(m, best.m)) best = { m, g };
    }
    if (best && better(best.m, cur)) {
      const trial = team.slice(); trial[k] = best.g;
      if (await confirmed(trial, best.m)) { team = trial; cur = best.m; if (onTeam) onTeam(team); note(`  Build ${k + 1}: a library kit (${kitSpace(best.g).archName()}) does better - ${(cur.killShare * 100).toFixed(0)}% wins`); return true; }
    }
    return false;
  }
  // A team that starts from new builds and wins nothing cannot see a single
  // library kit help (the other two still lose every fight: 0% either way -
  // a benchmark run ended at 0% that way). So first whole teams of library
  // kits (repaired to the rules): up to 24 legal trios on MEAS fights each,
  // the best taken if the team does better.
  if (arena && !start && extraSeeds && extraSeeds.length && !only && !stop()) {
    const lib = extraSeeds.slice().sort(() => Math.random() - 0.5).slice(0, 9);
    const trios = [];
    const idx = [...lib.keys()];
    for (const a of idx) for (const b of idx) for (const c of idx) if (a !== b && b !== c && a !== c) trios.push([a, b, c]);
    trios.sort(() => Math.random() - 0.5);
    let best = null, tried = 0;
    for (const t of trios) {
      if (tried >= Math.max(4, Math.min(24, Math.floor(budget / 400))) || stop()) break;
      const trial = [];
      for (const i of t) { const b = await bansFor(trial.concat([lib[i]]), trial.length); trial.push(kitSpace(lib[i]).repair(JSON.parse(JSON.stringify(lib[i])), b.effects)); }
      if (!(await legal(trial))) continue;
      tried++;
      const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
      if (!best || better(m, best.m)) best = { m, t: trial };
    }
    if (best && better(best.m, cur) && (await confirmed(best.t, best.m))) { team = best.t; cur = best.m; if (onTeam) onTeam(team); note(`Library team: ${team.map((g) => kitSpace(g).archName() || archOf(g).join(' ').toUpperCase()).join(' / ')} - ${(cur.killShare * 100).toFixed(0)}% wins (${tried} library teams tried)`); }
  }
  // (as many library kits a slot as the budget allows: 2 at 2,000 fights, 8 from 8,000)
  if (arena && extraSeeds && extraSeeds.length) for (let k = 0; k < team.length; k++) if (searched(k)) await librarySwap(k, Math.max(2, Math.min(8, Math.floor(budget / 1000))));

  // One slot searched with the other four fixed; kept when the team does better.
  async function searchSlot(k, b, seedGenomes, school, label) {
    const target = { kind: 'raidwar', op: fx.op, perks: fx.perks, team, k, bosses, plus: level, maxRounds, seedBase: seedBase + 7 * k, tankFocus: raid && SLOT_ROLES[k] === 'tank' };
    const bans = await bansFor(team, k);
    const sp = arena ? kitSpace(team[k]) : spaceOf(school);
    if (arena) seedGenomes = seedGenomes.map((g) => sp.repair(JSON.parse(JSON.stringify(g)), bans.effects));
    const r = await optimizeBuild({ pool, space: sp, opponents: [], budget: b, bannedEffects: bans.effects, bannedSchools: bans.schools, seedGenomes, target, shouldStop, label,
      onProgress: onProgress ? (p) => onProgress(Object.assign({}, p, { kit: k + 1, fights: used + p.fights })) : null });
    used += r.fights;
    if (!r.genome || KEY(r.genome) === KEY(team[k])) return false;
    const trial = team.slice(); trial[k] = r.genome;
    if (!(await legal(trial))) return false;
    const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
    if (await confirmed(trial, m)) { team = trial; cur = m; if (onTeam) onTeam(team); return true; }
    return false;
  }

  const ROLE_NAME = { tank: 'Tank', heal: raid ? 'Healer (damage build)' : 'Healer', dps: 'Damage' };
  const dpsSlots = SLOT_ROLES.map((r, i) => i).filter((i) => SLOT_ROLES[i] === 'dps');
  // (the slots searched for damage: Raid Wars add the Healer slot, first)
  const dmgSlots = SLOT_ROLES.map((r, i) => i).filter((i) => dmgRole(SLOT_ROLES[i]));
  const dpsNo = (k) => dpsSlots.indexOf(k) + 1;
  const slotName = (k) => (SLOT_ROLES[k] === 'dps' ? `Damage ${dpsNo(k)}` : ROLE_NAME[SLOT_ROLES[k]]);
  if (raid) note('Raid Wars: one tank that lives, four damage builds - the Healer slot is searched as a damage build (its runes, Heal Spread and Warding, do the healing); copies of the best damage build are tried at the end');
  // 1. Damage builds: each weak school tried in turn (10% of the fights;
  // Counter search: every free school, 60%).
  const nTry = arena && counter ? AS.length : 3;
  const sweepB = Math.floor(budget * (arena && counter ? 0.6 : 0.1) / Math.max(1, 3 * Math.min(nTry, arena ? AS.length : weak.length)));
  for (const k of dmgSlots.filter((x) => x < active() && searched(x))) {
    if (stop() || sweepB < 200) break;
    let best = null;
    const bans = await bansFor(team, k);
    const tryList = arena ? AS.slice(k * 3).concat(AS.slice(0, k * 3)).filter((x) => !bans.schools.includes(x)).slice(0, nTry) : weak.slice(0, 3);
    for (const sc of tryList) {
      if (stop()) break;
      const sp = arena ? archSpace([sc, partnerFor(sc, bans.schools)]) : spaceOf(sc);
      const target = { kind: 'raidwar', op: fx.op, perks: fx.perks, team, k, bosses, plus: level, maxRounds, seedBase: seedBase + 7 * k, tankFocus: raid && SLOT_ROLES[k] === 'tank' };
      const r = await optimizeBuild({ pool, space: sp, opponents: [], budget: sweepB, bannedEffects: bans.effects, bannedSchools: bans.schools, seedGenomes: [sp.repair(sp.themed(), bans.effects)], target, shouldStop, label: `${arena ? `Build ${dpsNo(k)}` : slotName(k)} · ${sc}`,
        onProgress: onProgress ? (p) => onProgress(Object.assign({}, p, { kit: k + 1, fights: used + p.fights, quiet: true })) : null });
      used += r.fights;
      const trial = team.slice(); trial[k] = r.genome;
      if (!(await legal(trial))) { note(`  ${arena ? `Build ${dpsNo(k)}` : slotName(k)} as ${sc}: breaks the lock-in rules - skipped`); continue; }
      const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
      note(arena ? `  Build ${dpsNo(k)} as ${sp.archName() || sc}: ${(m.killShare * 100).toFixed(0)}% wins` : `  ${slotName(k)} as ${sc}: ${(m.killShare * 100).toFixed(0)}% kills at +${level}`);
      if (!best || better(m, best.m)) best = { m, g: r.genome, sc };
    }
    if (best && better(best.m, cur)) { const trial = team.slice(); trial[k] = best.g; if (await confirmed(trial, best.m)) { team = trial; cur = best.m; if (onTeam) onTeam(team); } }
  }
  await climbUp();

  // 2. Rounds: each slot in turn with the rest of the fights.
  const order = dmgSlots.concat(SLOT_ROLES.map((r, i) => i).filter((i) => !dmgSlots.includes(i))).filter(searched);
  // (Raid Wars keep 10% of the fights for the copies step below, the Map
  // 10% for the order step)
  const tuneShare = (tune ? 0.15 : 0) + ((raid && dmgSlots.length > 1) || (mapMode && SLOT_ROLES.length > 1) ? 0.1 : 0);
  let round = 0, slotCost = 0, budgetNote = false, stopRounds = false;
  while (!stop() && !stopRounds && used < budget * (1 - tuneShare)) {
    round++;
    const left = budget * (1 - tuneShare) - used;
    // (at least 150 fights a slot - it was 400, so a small budget ran 3-4 times over)
    const per = Math.max(150, Math.floor(Math.min(left, budget / 3) / order.length));
    for (const k of order) {
      if (stop() || used >= budget * (1 - tuneShare)) break;
      if (k >= active()) continue;
      const role = SLOT_ROLES[k];
      const free = arena ? AS.filter((x) => !(schoolsCache.get(KEY(team[(k + 1) % team.length])) || []).includes(x) && !(schoolsCache.get(KEY(team[(k + 2) % team.length])) || []).includes(x)).sort(() => Math.random() - 0.5) : null;
      const seedsFor = arena ? free : role === 'tank' ? TANK_SCHOOLS : role === 'heal' && !raid ? HEAL_SCHOOLS : weak.slice(0, 3);
      // (Arena: the kit's archetype - new builds of it and library kits of its main school)
      const seeds = arena
        ? [team[k]].concat([0, 1].map(() => { const sp = kitSpace(team[k]); return sp.repair(sp.themed(), []); }), libSeeds(await bansFor(team, k)).filter((g) => archOf(g)[0] === archOf(team[k])[0]))
        : [team[k]].concat(seedsFor.slice(0, 2).map((sc) => { const sp = spaceOf(sc); return sp.repair(sp.themed(), []); }));
      const nm = arena ? `Build ${k + 1} (${['FRONT', 'MID', 'BACK'][k] || ''} · ${kitSpace(team[k]).archName()})` : slotName(k);
      // (a slot search costs at least one generation and its final check,
      // about 500 fights whatever its share: the next slot starts only if
      // that still fits the budget - a 600-fight run used to end at 1,300)
      if (slotCost && used + slotCost > budget * (1 - tuneShare) + per / 2) { if (!budgetNote) { budgetNote = true; note(`Fight budget reached: a build search costs about ${Math.round(slotCost)} fights - a bigger budget searches every build`); } stopRounds = true; break; }
      const u0 = used;
      if (arena) await librarySwap(k, per >= 600 ? 3 : 1);
      // (Arena: a third of the slot's fights - when it has 600 or more -
      // go to another archetype, a free main school with its partner; kept
      // only when the whole team does better, as any change)
      let challenged = false;
      if (arena && !NOARCH && per >= 600 && free && free.length) {
        const bans = await bansFor(team, k);
        const cur0 = archOf(team[k])[0];
        const sc = free.find((x) => x !== cur0 && !bans.schools.includes(x));
        if (sc) {
          const sp = archSpace([sc, partnerFor(sc, bans.schools)]);
          const target = { kind: 'raidwar', op: fx.op, perks: fx.perks, team, k, bosses, plus: level, maxRounds, seedBase: seedBase + 7 * k };
          const libOf = (extraSeeds || []).filter((g) => archOf(g)[0] === sc).slice(0, 3);
          const r = await optimizeBuild({ pool, space: sp, opponents: [], budget: Math.floor(per / 3), bannedEffects: bans.effects, bannedSchools: bans.schools, seedGenomes: libOf.length ? libOf : [sp.repair(sp.themed(), bans.effects)], target, shouldStop, label: `${nm} · try ${sp.archName()}`,
            onProgress: onProgress ? (p) => onProgress(Object.assign({}, p, { kit: k + 1, fights: used + p.fights, quiet: true })) : null });
          used += r.fights;
          const trial = team.slice(); trial[k] = r.genome;
          if (r.genome && (await legal(trial))) {
            const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
            if (await confirmed(trial, m)) { team = trial; cur = m; challenged = true; if (onTeam) onTeam(team); note(`  ${nm}: ${sp.archName()} does better - ${(cur.killShare * 100).toFixed(0)}% wins`); }
          }
        }
      }
      const kept = await searchSlot(k, challenged ? Math.floor(per / 3) : Math.floor(per * (arena && !NOARCH && per >= 600 ? 2 / 3 : 1)), challenged ? [team[k]] : seeds, null, `${nm} · round ${round}`) || challenged;
      slotCost = slotCost ? (slotCost + (used - u0)) / 2 : used - u0;
      progress(`${nm} · round ${round}`, k);
      note(arena ? `Round ${round}, ${nm}: ${kept ? 'improved' : 'kept'} - ${(cur.killShare * 100).toFixed(0)}% wins` : `Round ${round}, ${nm}: ${kept ? 'improved' : 'kept'} - ${(cur.killShare * 100).toFixed(0)}% kills at +${level}`);
      await climbUp();
    }
  }

  // 2b. Raid Wars: copies - a damage build put in another damage slot too
  // (two raid members may gear the same build - since 1.0.11 the five
  // builds come from five different players); kept only when the team does
  // better. Each slot, the copy from the other damage slots, best first.
  const copyEnd = budget * (1 - (tune ? 0.15 : 0));
  if (raid && dmgSlots.length > 1 && !stop()) {
    let copies = 0;
    for (const dst of dmgSlots.filter(searched)) {
      for (const src of dmgSlots.filter((x) => x !== dst)) {
        if (stop() || used + MEAS > copyEnd) break;
        if (KEY(team[src]) === KEY(team[dst])) continue;
        const trial = team.slice(); trial[dst] = JSON.parse(JSON.stringify(team[src]));
        const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
        if (await confirmed(trial, m)) { team = trial; cur = m; copies++; if (onTeam) onTeam(team); note(`Copies: ${slotName(dst)} takes ${slotName(src)}'s build - ${(cur.killShare * 100).toFixed(0)}% kills at +${level}`); break; }
      }
    }
    if (!copies) note('Copies: no copy of a damage build did better - the builds stay as they are');
    await climbUp();
  }

  // 2c. Map: the order of the builds - every order of the slots that
  // fight (the first takes the hits), kept when the team does better.
  if (mapMode && !only && SLOT_ROLES.length > 1 && !stop()) {
    const n = active();
    const perms = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms(a.slice(0, i).concat(a.slice(i + 1))).map((p) => [x].concat(p))));
    const before = team.slice();
    let moved = null;
    for (const p of perms([...Array(Math.min(n, SLOT_ROLES.length)).keys()]).slice(1)) {
      if (stop() || used + MEAS > copyEnd) break;
      const trial = p.map((i) => before[i]).concat(before.slice(p.length));
      const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
      if (await confirmed(trial, m)) { team = trial; cur = m; moved = p; if (onTeam) onTeam(team); }
    }
    note(moved ? `Order: builds ${moved.map((i) => i + 1).join('-')} (was 1-${[...Array(moved.length).keys()].slice(1).map((i) => i + 1).join('-')}) - ${(cur.killShare * 100).toFixed(0)}% kills at +${level}; the first build takes the hits` : 'Order: the builds stay in their order - no other order did better');
    await climbUp();
  }

  // 3. Tuning, slot by slot (Tune on).
  if (tune && !stop()) {
    const per = Math.floor(budget * 0.15 / Math.max(1, order.length));
    for (const k of order) {
      if (stop() || per < 200) break;
      if (k >= active()) continue;
      const target = { kind: 'raidwar', op: fx.op, perks: fx.perks, team, k, bosses, plus: level, maxRounds, tankFocus: raid && SLOT_ROLES[k] === 'tank' };
      const t = new Tuner({ pool, space: arena ? kitSpace(team[k]) : spaceOf(null), target, n: Math.max(4, bosses.length) });
      const r = await t.run(team[k], per, (p) => onProgress && onProgress({ label: `Tune ${ROLE_NAME[SLOT_ROLES[k]]}`, kit: 99, gen: p.round, fights: used + p.fights, tuning: true, best: p.genome, accepted: p.accepted }), shouldStop);
      used += r.fights;
      if (r.genome && KEY(r.genome) !== KEY(team[k])) {
        const trial = team.slice(); trial[k] = r.genome;
        if (!(await legal(trial))) continue;
        const m = await M_(trial, bosses, level, MEAS, seedBase, maxRounds); used += m.n;
        if (await confirmed(trial, m)) { team = trial; cur = m; }
      }
    }
  }
  return { team, level, cur, used, seedBase, bestKill };
}

// One build of a Raid Wars team (the Build option): the tank (slot 1),
// the healer (slot 2) or a damage build (slot 3); the other four stay as
// they are - the loaded team, else new builds of fitting schools.
// - damage / healer: the build cannot fall (engine solo: a lethal hit
//   brings it back to full Health) and is scored by its own damage, or its
//   own healing + Barrier, a round of the fight - what it brings whatever
//   the rest of the team does;
// - tank: how long it stands (the tank's share of the rounds) - and the
//   team's kills as before (tankFocus).
// Each fitting school is tried first (damage: the schools the bosses are
// weak to; healer: Vampire / Holy / Bleed; tank: Thorns / Holy / Frost),
// then the best one searched on, then tuned.
async function optimizeRaidSolo({ pool, makeSpace, bosses, info, plus, budget, start, tune, onProgress, onNote, shouldStop, maxRounds, role }) {
  const k = role === 'tank' ? 0 : role === 'heal' ? 1 : 2;
  const solo = role === 'tank' ? null : role;
  const note = onNote || (() => {});
  const stop = () => !!(shouldStop && shouldStop());
  maxRounds = maxRounds || 25;
  const weakCount = {};
  for (const b of info) for (const sc of b.weakTo) weakCount[sc] = (weakCount[sc] || 0) + 1;
  const weak = Object.keys(weakCount).sort((a, b) => weakCount[b] - weakCount[a]);
  const spaces = {};
  const spaceOf = (school) => spaces[school || ''] || (spaces[school || ''] = makeSpace(school || null));
  let team = start && start.length === DEFAULT_ROLES.length ? start.slice() : DEFAULT_ROLES.map((r, i) => {
    const sc = r === 'tank' ? TANK_SCHOOLS[0] : r === 'heal' ? HEAL_SCHOOLS[0] : weak[(i - 2) % weak.length] || weak[0];
    const sp = spaceOf(sc);
    return sp.repair(sp.themed(), []);
  });
  const schools = role === 'tank' ? TANK_SCHOOLS : role === 'heal' ? HEAL_SCHOOLS : weak.slice(0, 3);
  const seedBase = Math.floor(Math.random() * 1e9);
  let used = 0;
  const target = { kind: 'raidwar', op: 'raidWar', team, k, bosses, plus, maxRounds, seedBase: seedBase + 7 * k, solo, tankFocus: role === 'tank' };
  // The build's number on n fights (the same seeds for every build measured):
  // damage / healing + Barrier a round, or the tank's share of the rounds.
  async function value(g, n, s0) {
    const parts = [];
    const per = Math.max(bosses.length, Math.ceil(n / 4));
    for (let at = 0; at < n; at += per) parts.push(pool.run({ op: 'raidWar', team: team.map((x, j) => (j === k ? g : x)), bosses, plus, maxRounds, solo, soloSlot: k, tankFocus: role === 'tank', n: Math.min(per, n - at), seed0: s0 + at }));
    const rs = await Promise.all(parts);
    const tot = rs.reduce((a, r) => ({ n: a.n + r.n, kills: a.kills + r.wins, dmg: a.dmg + (r.soloDamage || 0), heal: a.heal + (r.soloHealing || 0), rev: a.rev + (r.soloRevives || 0), life: a.life + (r.tankLife || 0) }), { n: 0, kills: 0, dmg: 0, heal: 0, rev: 0, life: 0 });
    used += tot.n;
    return { n: tot.n, killShare: tot.kills / tot.n, damage: tot.dmg / tot.n, healing: tot.heal / tot.n, falls: tot.rev / tot.n, tankLife: tot.life / tot.n,
      v: role === 'dps' ? tot.dmg / tot.n : role === 'heal' ? tot.heal / tot.n : tot.life / tot.n + 0.25 * tot.kills / tot.n };
  }
  const fmt = (x) => (x >= 1e12 ? (x / 1e12).toFixed(2) + 'T' : x >= 1e9 ? (x / 1e9).toFixed(2) + 'B' : x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : Math.round(x).toLocaleString('en-US'));
  const say = (m) => (role === 'dps' ? `${fmt(m.damage)} damage a round` : role === 'heal' ? `${fmt(m.healing)} healing + Barrier a round` : `stands ${(m.tankLife * 100).toFixed(0)}% of the rounds, team kills ${(m.killShare * 100).toFixed(0)}%`);
  const NAME = { tank: 'Tank', heal: 'Healer', dps: 'Damage' }[role];
  note(`${NAME} build only (slot ${k + 1}): ${solo ? 'it cannot fall, scored by its own ' + (role === 'dps' ? 'damage' : 'healing + Barrier') + ' a round' : 'scored by how long it stands, then the team\'s kills'}; the other four builds stay as they are`);
  const MEAS = Math.max(40, bosses.length * 8);
  let best = { g: team[k], m: await value(team[k], MEAS, seedBase + 101) };
  note(`Start: ${say(best.m)}`);
  const progress = (p, label) => onProgress && onProgress(Object.assign({}, p, { label, kit: k + 1, fights: used + p.fights }));
  // 1. Each fitting school (30% of the fights).
  const sweepB = Math.floor(budget * 0.3 / schools.length);
  if (sweepB >= 150) for (const sc of schools) {
    if (stop()) break;
    const sp = spaceOf(sc);
    const r = await optimizeBuild({ pool, space: sp, opponents: [], budget: sweepB, seedGenomes: [sp.repair(sp.themed(), [])], target, shouldStop, label: `${NAME} · ${sc}`, onProgress: (p) => progress(p, `${NAME} · ${sc}`) });
    used += r.fights;
    const m = await value(r.genome, MEAS, seedBase + 101);
    note(`  ${NAME} as ${sc}: ${say(m)}`);
    if (m.v > best.m.v) best = { g: r.genome, m };
  }
  // 2. The best one searched on (the rest, but for the tuning).
  const left = Math.floor(budget * (tune ? 0.85 : 1) - used);
  if (left >= 150 && !stop()) {
    const r = await optimizeBuild({ pool, space: spaceOf(null), opponents: [], budget: left, seedGenomes: [best.g].concat(best.g === team[k] ? [] : [team[k]]), target, shouldStop, label: `${NAME} · search`, onProgress: (p) => progress(p, `${NAME} · search`) });
    used += r.fights;
    const m = await value(r.genome, MEAS * 3, seedBase + 202), b = await value(best.g, MEAS * 3, seedBase + 202);
    if (m.v > b.v) best = { g: r.genome, m }; else best.m = b;
    note(`Search: ${say(best.m)}`);
  }
  // 3. Tuning (lines and reforges).
  if (tune && !stop()) {
    const t = new Tuner({ pool, space: spaceOf(null), target, n: Math.max(4, bosses.length) });
    const r = await t.run(best.g, Math.max(200, Math.floor(budget - used)), (p) => onProgress && onProgress({ label: `Tune ${NAME}`, kit: 99, gen: p.round, fights: used + p.fights, tuning: true, best: p.genome }), shouldStop);
    used += r.fights;
    if (r.genome && KEY(r.genome) !== KEY(best.g)) {
      const m = await value(r.genome, MEAS * 3, seedBase + 303), b = await value(best.g, MEAS * 3, seedBase + 303);
      if (m.v > b.v) { best = { g: r.genome, m }; note(`Tuned: ${say(m)}`); } else best.m = b;
    }
  }
  // Final: more fights.
  const fin = await value(best.g, Math.max(120, 30 * bosses.length), seedBase + 99991);
  const out = team.slice(); out[k] = best.g;
  return { team: out, k, role, value: fin, say: say(fin), used, seedBase };
}

module.exports = { optimizeRaidSolo, optimizeRaidWar, measure, maxPlus, SLOT_ROLES: DEFAULT_ROLES, ARENA_SCHOOLS, ARCH_PARTNERS };
