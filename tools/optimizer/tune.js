'use strict';
// Value scan and fine-tuning of a finished build.
//
// Value scan: how much the build loses when
//   - an item's Legendary / Mythic effect (or the pet's carried one) is
//     switched off, the item's stats kept;
//   - every affix line of one stat (all its Armor, all its Crit Damage...)
//     is set to 0. A line's value is its share of that stat's total.
// Each value is the mean over a few blocks of fights with its standard
// error (±): PvP fights run 20-40 rounds and drift apart quickly, so even
// on the same seeds a handful of fights cannot tell a real change from
// luck (measured: one effect's value swung -25..+16 points over 4 seed sets
// at 6 fights per pairing, -6..+3 at 30).
// Tuning: the lines of the least valuable stats are re-rolled (a reforge
// on a Legendary / Mythic, another affix on an Epic) and items whose effect
// is worth little are swapped for other items of the slot. Candidates run
// in two stages (all on a few fights, the best five on three times more),
// the winner is checked against the current build on new fights in blocks
// and kept only if its gain clears the noise. Repeats while the budget lasts.

const BLOCKS = 4;            // fight blocks per measurement (for the ±)
const STAT_TRIES = 3;        // least valuable stats re-rolled per round
const LINES_PER_STAT = 2;    // lines of such a stat tried (largest first)
const SWAP_TRIES = 3;        // weakest effects whose item is swapped per round
const SWAP_CANDIDATES = 6;   // items tried per swapped slot
const STAGE2 = 5;            // candidates that get the longer second run
const PET_TRIES = 4;         // other pet species tried per tuning round

function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const se = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) / a.length);
};

// Score of per-opponent stats ({ n, wins, margin, rounds, winRounds }).
// Wins first; Health margin and speed (fewer rounds) split builds that all
// win, so values still rank when the win rate is saturated.
function depthWeights(t) {
  // (Fewer actions a round also asks for the fewest rounds: the rounds
  // weigh at least as much as that weight, whatever Damage is set to)
  if (t.wDamage != null || t.wSurv != null) return { d: Math.max(0, Math.min(1, Math.max(+t.wDamage || 0, +t.wActions || 0))), s: Math.max(0, Math.min(1, +t.wSurv || 0)) };
  return t.fast ? { d: 0.5, s: 0.07 } : { d: 0, s: 0.5 };
}
function defaultScorer(target) {
  if (target.kind === 'depth') {
    return (per) => {
      const st = per[0];
      if (!st || !st.n) return -1;
      const avgRounds = ((st.winFrac != null ? st.winFrac : st.winRounds) + (st.n - st.wins) * 30) / st.n;
      // Damage / Survivability sliders (search.js depthWeights); a little
      // speed always breaks ties.
      const w = depthWeights(target);
      // (Fewer actions a round: as in search.js actionsPenalty)
      const wa = +target.wActions || 0, acts = wa > 0 && st.rounds > 0 && st.lines > 0 ? 0.02 * wa * (st.lines / st.rounds) : 0;
      return st.wins / st.n + 0.3 * w.s * st.margin / st.n - (0.1 * w.d + 0.005) * avgRounds - acts;
    };
  }
  // Dungeons: clears, then the chambers got through on a straight scale
  // (the lost one by the share of enemy Health taken off): paired runs on
  // the same seeds, so a line that gets the party a little further counts.
  if (target.kind === 'dungeon') return (per) => { const st = per[0]; return st && st.n ? st.wins / st.n + st.progress / st.n / (st.encounterCount || 9) : -1; };
  // Raid Wars: kills, then the worker's margin (rounds, Health, a loss's progress)
  // (one damage / healer build: its own output a round, log scale - worker raidWar solo)
  if (target.kind === 'raidwar' && (target.solo === 'dps' || target.solo === 'heal')) return (per) => { const st = per[0]; return st && st.n ? Math.log(Math.max(1, st.margin / st.n)) : -1; };
  if (target.kind === 'raidwar') return (per) => { const st = per[0]; return st && st.n ? st.wins / st.n + 0.3 * st.margin / st.n : -1; };
  return (per) => per.reduce((s, x) => s + (x.n ? x.wins / x.n + 0.3 * x.margin / x.n - 0.005 * (x.rounds || 0) / x.n : 0), 0) / (per.length || 1);
}

// Fights for one build (JB build or genome) on fixed seeds.
async function crn(pool, item, target, n, seed0) {
  if (target.kind === 'dungeon') {
    // (kit target.k of the party: a genome, or a build as it is)
    const kit = item.genome || { jb: item.build };
    const r = await pool.run({ op: 'dungeonRun', dungeonId: target.dungeonId, kits: target.party.kits.map((x, j) => (j === target.k ? kit : x)), runes: target.party.runes, runeLevel: target.runeLevel, runeLevels: target.runeLevels, level: target.level, n, seed0 });
    return [{ n: r.n, wins: r.wins, margin: r.margin, progress: r.progress, encounterCount: r.encounterCount }];
  }
  if (target.kind === 'raidwar') {
    const g = item.genome || { jb: item.build };
    const r = await pool.run({ op: target.op || 'raidWar', team: target.team.map((x, j) => (j === target.k ? g : x)), bosses: target.bosses, plus: target.plus, perks: target.perks, maxRounds: target.maxRounds, tankFocus: !!target.tankFocus, solo: target.solo || null, soloSlot: target.k, n, seed0 });
    return [{ n: r.n, wins: r.wins, margin: r.margin, winRounds: r.winRounds || 0 }];
  }
  if (target.kind === 'depth') {
    const r = await pool.run(Object.assign({ op: 'depth', depth: target.depth, depths: target.depths, maxRounds: target.maxRounds, custom: target.custom || null, scenarios: target.scenarios || null, n, seed0 }, item));
    return [{ n: r.n, wins: r.wins, margin: r.margin, winRounds: r.winRounds || 0, winFrac: r.winFrac != null ? r.winFrac : (r.winRounds || 0), rounds: r.rounds || 0, lines: r.lines || 0 }];
  }
  return Promise.all(target.opponents.map((opp, i) =>
    pool.run(Object.assign({ op: 'eval', opponent: opp, n, seed0: seed0 + i * 7919 }, item))
      .then((r) => ({ n: r.n, wins: r.wins, margin: r.margin, rounds: r.rounds || 0, winRounds: 0 }))));
}

class Tuner {
  // n: fights per opponent per block.
  constructor({ pool, space, target, scorer, n, bannedEffects, bannedSchools }) {
    this.pool = pool; this.space = space; this.target = target;
    this.scorer = scorer || defaultScorer(target);
    this.opps = target.kind === 'depth' || target.kind === 'dungeon' || target.kind === 'raidwar' ? 1 : target.opponents.length;
    // ~60 fights per measurement in all (4 blocks, split over the
    // opponents): about ±3 points on a PvP value.
    this.n = n || Math.max(4, Math.ceil(15 / this.opps));
    this.bannedEffects = new Set(bannedEffects || []);
    this.bannedSchools = bannedSchools || [];
    this.fights = 0;
    this.statByName = {};
    for (const [id, name] of Object.entries(space.r.affixName)) this.statByName[name.toLowerCase()] = id;
  }
  async score(item, seed, n) {
    const per = await crn(this.pool, item, this.target, n, seed);
    this.fights += n * this.opps;
    return this.scorer(per);
  }
  // Block scores of a build on seeds seed + b * 1000.
  blocks(item, seed, n) {
    return Promise.all([...Array(BLOCKS).keys()].map((b) => this.score(item, seed + b * 1000, n || this.n)));
  }
  // Paired value: base minus variant per block, mean and ±.
  static diff(base, variant) {
    const d = base.map((x, i) => x - variant[i]);
    return { value: mean(d), se: se(d) };
  }

  // Value of every effect and stat (and so every line) of a genome.
  async scan(genome, seed) {
    const m = await this.pool.one({ op: 'materialize', genome });
    const baseP = this.blocks({ build: m }, seed);
    const jobs = [];
    const stats = {};
    for (const [slot, item] of Object.entries(m.slots)) {
      if (item.effectName) {
        const b = clone(m); b.slots[slot].effectName = '';
        jobs.push(this.blocks({ build: b }, seed).then((v) => ({ kind: 'effect', slot, name: item.effectName, v })));
      }
      (item.affixes || []).forEach((affix, idx) => {
        const amount = Math.abs(Number(String((item.affixValues || [])[idx]).replace(/[^0-9.-]/g, '')) || 0);
        if (!stats[affix]) stats[affix] = { lines: [], total: 0 };
        stats[affix].lines.push({ slot, idx, amount });
        stats[affix].total += amount;
      });
    }
    if (m.pet && m.pet.carryItem && m.pet.carryItem.effectName) {
      const b = clone(m); b.pet.carryItem.effectName = '';
      jobs.push(this.blocks({ build: b }, seed).then((v) => ({ kind: 'effect', slot: 'pet', name: m.pet.carryItem.effectName, v })));
    }
    // The whole pet (species bonus and its carried effect).
    if (m.pet) {
      const b = clone(m); b.pet = null;
      jobs.push(this.blocks({ build: b }, seed).then((v) => ({ kind: 'pet', v })));
    }
    for (const [affix, st] of Object.entries(stats)) {
      const b = clone(m);
      for (const l of st.lines) b.slots[l.slot].affixValues[l.idx] = '0';
      jobs.push(this.blocks({ build: b }, seed).then((v) => ({ kind: 'stat', affix, v })));
    }
    const [base, ...res] = await Promise.all([baseP, ...jobs]);
    const effOut = [], statOut = [], lines = [];
    let pet = null;
    for (const r of res) {
      const d = Tuner.diff(base, r.v);
      if (r.kind === 'pet') pet = { speciesId: m.pet.speciesId, value: d.value, se: d.se };
      else if (r.kind === 'effect') effOut.push({ slot: r.slot, name: r.name, value: d.value, se: d.se });
      else {
        const st = stats[r.affix];
        statOut.push({ affix: r.affix, stat: this.statByName[r.affix.toLowerCase()], value: d.value, se: d.se, lines: st.lines.length });
        for (const l of st.lines) {
          const share = st.total ? l.amount / st.total : 1 / st.lines.length;
          lines.push({ slot: l.slot, idx: l.idx, affix: r.affix, stat: this.statByName[r.affix.toLowerCase()], value: d.value * share, se: d.se * share, amount: l.amount });
        }
      }
    }
    return { base: mean(base), effects: effOut, stats: statOut, lines, pet, build: m };
  }

  // Genome edits that re-roll one line (a reforge / another Epic affix).
  // A Mastery outside the build's two main schools is not tried as a new
  // line: worth next to nothing, it could only win on noise.
  lineChanges(g, line) {
    const offTheme = (gg) => { const th = this.space.themeOf(gg); return (st) => /Mastery$/.test(st) && !th.m.includes(st); };
    const sp = this.space, spec = g.slots[line.slot];
    if (!spec || !line.stat) return [];
    // (and in Dungeons a dps kit's defensive lines: worth nothing there)
    const banned = new Set([...sp.bannedStats, ...sp.roleAvoid()]);
    const out = [];
    if (spec.e) {
      const k = spec.e.indexOf(line.stat);
      if (k < 0) return [];
      const off = offTheme(g);
      for (const st of sp.pool(line.slot)) {
        if (spec.e.includes(st) || banned.has(st) || off(st)) continue;
        const c = clone(g); c.slots[line.slot].e[k] = st; out.push({ genome: c, what: `${line.slot}: ${line.affix} -> ${sp.r.affixName[st]}` });
      }
    } else if (spec.t && sp.o.allowReforge) {
      const t = sp.tpl[spec.t];
      const cur = sp.statsOf(spec);
      const i = cur.indexOf(line.stat);
      if (i < 0) return []; // the guaranteed Health line
      const opts = sp.reforgeOptions(t, line.slot);
      if (!opts.idx.includes(i)) return [];
      const off = offTheme(g);
      for (const st of opts.stats) {
        if (banned.has(st) || off(st)) continue;
        const c = clone(g); c.slots[line.slot].rf = [i, st]; out.push({ genome: c, what: `${line.slot}: reforge ${line.affix} -> ${sp.r.affixName[st]}` });
      }
    }
    return out;
  }

  // Other items for a slot whose effect is worth little.
  swapChanges(g, slot) {
    const sp = this.space;
    const have = new Set(sp.effects(g));
    const th = sp.themeOf(g);
    const out = [];
    if (slot === 'pet') {
      if (!g.pet || !g.pet.carry) return [];
      const pool = sp.carries.filter((id) => sp.free(id) && !have.has(sp.tpl[id].effectId) && !this.bannedEffects.has(sp.tpl[id].effectId));
      for (let k = 0; k < SWAP_CANDIDATES && pool.length; k++) {
        const id = sp.pickTemplate(pool, th); pool.splice(pool.indexOf(id), 1);
        const c = clone(g); c.pet.carry = id; out.push({ genome: c, what: `pet carries ${sp.tpl[id].name}` });
      }
      return out;
    }
    // (one Cursed Legendary at most: none while another slot holds one)
    const cursedElsewhere = Object.entries(g.slots).some(([s, x]) => s !== slot && x && x.t && sp.tpl[x.t].variant === 'cursed');
    const ids = (slot === 'mythic' ? sp.mythics : sp.legBySlot[slot] || [])
      .filter((id) => sp.free(id) && !have.has(sp.tpl[id].effectId) && !this.bannedEffects.has(sp.tpl[id].effectId) && id !== (g.slots[slot] || {}).t
        && !(cursedElsewhere && sp.tpl[id].variant === 'cursed'));
    for (let k = 0; k < SWAP_CANDIDATES && ids.length; k++) {
      const id = sp.pickTemplate(ids, th); ids.splice(ids.indexOf(id), 1);
      const c = clone(g);
      c.slots[slot] = { t: id, rf: sp.o.allowReforge ? sp.themedReforge(sp.tpl[id], slot, th) : null };
      out.push({ genome: c, what: `${slot}: ${sp.tpl[id].name}` });
    }
    if (slot !== 'mythic' && sp.o.allowEpic) {
      const c = clone(g); c.slots[slot] = sp.themedEpic(slot, th); out.push({ genome: c, what: `${slot}: Epic` });
    }
    return out;
  }

  // Other pet species (same rarity, level and carried item).
  petChanges(g, k) {
    const sp = this.space;
    if (!g.pet || !g.pet.speciesId) return [];
    const ids = sp.pets.filter((x) => x !== g.pet.speciesId);
    const out = [];
    for (let i = 0; i < k && ids.length; i++) {
      const id = ids.splice(Math.floor(Math.random() * ids.length), 1)[0];
      const c = clone(g); c.pet.speciesId = id; sp.fixPet(c); out.push({ genome: c, what: `pet: ${this.petName(id)}` });
    }
    return out;
  }
  petName(id) { const p = this.space.r.pets.find((x) => x.id === id); return p ? p.name : id; }

  // Every species for this build: all on one block, the best five (and the
  // current one) on full blocks; value = score - current species' score.
  async petComparison(genome, seed) {
    if (!genome.pet || !genome.pet.speciesId) return [];
    const all = this.space.pets.map((id) => { const c = clone(genome); c.pet.speciesId = id; this.space.fixPet(c); return { id, genome: c }; });
    await Promise.all(all.map((x) => this.score({ genome: x.genome }, seed, this.n).then((s) => { x.s1 = s; })));
    all.sort((a, b) => b.s1 - a.s1);
    const pick = all.slice(0, 5);
    if (!pick.some((x) => x.id === genome.pet.speciesId)) pick.push(all.find((x) => x.id === genome.pet.speciesId));
    const s2 = seed + 30000;
    const cur = await this.blocks({ genome }, s2);
    await Promise.all(pick.map((x) => this.blocks({ genome: x.genome }, s2).then((v) => { Object.assign(x, Tuner.diff(v, cur)); })));
    return pick.sort((a, b) => b.value - a.value).map((x) => ({ speciesId: x.id, name: this.petName(x.id), value: x.value, se: x.se, current: x.id === genome.pet.speciesId }));
  }

  async schoolsOk(g) {
    const main = this.space.mainSchool;
    if (!this.bannedSchools.length && !main) return true;
    const sc = await this.pool.run({ op: 'schools', genome: g });
    return !sc.some((x) => this.bannedSchools.includes(x)) && (!main || sc[0] === main);
  }

  candidates(g, scan) {
    const cands = [];
    // Least valuable stats first; their largest lines are re-rolled.
    const stats = scan.stats.filter((s) => s.stat).sort((a, b) => a.value - b.value);
    let taken = 0;
    for (const st of stats) {
      if (taken >= STAT_TRIES) break;
      const lines = scan.lines.filter((l) => l.affix === st.affix).sort((a, b) => b.amount - a.amount);
      let got = 0;
      for (const line of lines) {
        if (got >= LINES_PER_STAT) break;
        const ch = this.lineChanges(g, line);
        if (ch.length) { cands.push(...ch); got++; }
      }
      if (got) taken++;
    }
    // Effects worth little (or less than their noise) get their item swapped.
    const weak = scan.effects.filter((e) => e.value < Math.max(0.02, 2 * e.se)).sort((a, b) => a.value - b.value).slice(0, SWAP_TRIES);
    for (const e of weak) cands.push(...this.swapChanges(g, e.slot));
    cands.push(...this.petChanges(g, PET_TRIES));
    return cands;
  }

  // Tune for about `budget` fights (the first round always runs); returns
  // the genome, its last value scan and the changes kept.
  // A big budget (long runs: a quarter of the search) buys more fights per
  // measurement (up to 3x, smaller gains clear the noise) and more rounds;
  // a round that keeps nothing is followed by a fresh scan on new fights
  // (another view of which lines are weakest) before tuning gives up.
  async run(genome, budget, onProgress, shouldStop) {
    let g = clone(genome);
    let seed = 1 + Math.floor(Math.random() * 1e6);
    const changes = [];
    if (budget > 12000) this.n = Math.round(this.n * Math.min(3, budget / 12000));
    let misses = 0;
    let scan = await this.scan(g, seed);
    for (let round = 1; round <= 40; round++) {
      if ((round > 1 && this.fights >= budget) || (shouldStop && shouldStop())) break;
      const cands = this.candidates(g, scan);
      if (!cands.length) break;
      // Stage 1: every candidate, one block; stage 2: the best few, more.
      const s1 = seed + 50000 * round;
      const base1 = await this.score({ genome: g }, s1, this.n);
      await Promise.all(cands.map((c) => this.score({ genome: c.genome }, s1, this.n).then((s) => { c.s1 = s - base1; })));
      const top = cands.sort((a, b) => b.s1 - a.s1).slice(0, STAGE2).filter((c) => c.s1 > 0);
      let accepted = null;
      if (top.length) {
        const s2 = s1 + 20000;
        const base2 = await this.score({ genome: g }, s2, this.n * 3);
        await Promise.all(top.map((c) => this.score({ genome: c.genome }, s2, this.n * 3).then((s) => { c.s2 = s - base2; })));
        top.sort((a, b) => (b.s1 + 3 * b.s2) - (a.s1 + 3 * a.s2));
        // The best that keeps the school rules (a lineup kit, a main school).
        let best = null;
        for (const c of top) if (c.s1 + 3 * c.s2 > 0 && await this.schoolsOk(c.genome)) { best = c; break; }
        if (best) {
          // Check on new fights in blocks; keep only a gain above the noise.
          const s3 = s1 + 40000;
          const [a, b] = await Promise.all([this.blocks({ genome: g }, s3, this.n * 2), this.blocks({ genome: best.genome }, s3, this.n * 2)]);
          const d = Tuner.diff(b, a);
          if (d.value > Math.max(0.005, 1.5 * d.se)) accepted = Object.assign(best, { gain: d.value, se: d.se });
        }
      }
      if (onProgress) onProgress({ round, fights: this.fights, accepted: accepted ? accepted.what : null, genome: accepted ? accepted.genome : g });
      if (!accepted) {
        if (++misses >= 2 || this.fights >= budget) break;
        seed += 13;
        scan = await this.scan(g, seed);
        continue;
      }
      misses = 0;
      g = accepted.genome;
      changes.push({ what: accepted.what, gain: accepted.gain, se: accepted.se });
      seed += 7;
      // (Dungeons: a scan is ~30 variants of whole runs, most of a round's
      // cost - the old one still ranks the other lines; a new scan only
      // after a round that keeps nothing)
      if (this.target.kind !== 'dungeon') scan = await this.scan(g, seed);
    }
    return { genome: g, scan, changes, fights: this.fights };
  }
}

module.exports = { Tuner, defaultScorer, crn, depthWeights };
