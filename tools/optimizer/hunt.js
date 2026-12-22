'use strict';
// Hunt: the most boss damage from the items the player has.
// The Hunt boss (runHuntBossCombatSim) is a dummy that hits for about 1,
// 10 rounds at depth 1, no pet, so only damage counts - but its hits do
// fire on-hit effects (the Thorns reflect, Razorwire, Retribution on a
// Block), and you stay at full Health (Sanguine effects always on).
// A build = which inventory item sits in each slot, and (Reforge on) one
// reforged line per item. Search: coordinate ascent - each slot in turn
// gets the item that deals the most with the others fixed, each equipped
// item the best reforge - repeated until nothing improves, then random
// kicks (two slots changed) while the fights last. Every build is fought on
// the same seeds (common random numbers), so differences are not luck.

const SLOT_OF = {
  helmet: ['helm'], shoulders: ['shield'], chest: ['chest'], bracers: ['bracers'], gloves: ['gloves'],
  ring1: ['ring1', 'ring2'], ring2: ['ring1', 'ring2'], ring: ['ring1', 'ring2'], necklace: ['amulet'], waist: ['waist'],
  legs: ['legs'], boots: ['boots'], trinket1: ['trinket1', 'trinket2'], trinket2: ['trinket1', 'trinket2'], trinket: ['trinket1', 'trinket2'],
  weapon: ['mainhand'], offhand: ['offhand'],
};
const JB_SLOTS = ['helm', 'shield', 'chest', 'bracers', 'gloves', 'ring1', 'ring2', 'amulet', 'waist', 'legs', 'boots', 'trinket1', 'trinket2', 'mainhand', 'offhand', 'mythic'];
// Reforge targets: stats that add damage (the rest only help survive).
const DAMAGE_STATS = new Set(['spellPower', 'attackPower', 'criticalRating', 'critDamage', 'attackSpeedRating',
  'frostMastery', 'burnMastery', 'poisonMastery', 'lightningMastery', 'bleedMastery', 'shadowMastery', 'holyMastery', 'executeMastery', 'thornsMastery', 'vampireMastery']);

// Highest damage per round (steady): per round, the median damage over the
// runs, summed over the 10 rounds - a proc that lands big only in some runs
// counts as in a typical run, not as its average over lucky runs.
// rounds: one array of round damages per run.
function steadyDamage(rounds) {
  if (!rounds || !rounds.length) return 0;
  const len = Math.max(...rounds.map((r) => r.length));
  let sum = 0;
  for (let k = 0; k < len; k++) {
    const v = rounds.map((r) => r[k] || 0).sort((a, b) => a - b), m = v.length >> 1;
    sum += v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }
  return sum;
}

function slotsFor(item) { return item.mythic || item.rarity === 'mythic' ? ['mythic'] : (SLOT_OF[item.slot] || []); }

async function optimizeHunt({ pool, inventory, reforge, poisonMult, burnMult, steady, budget, onProgress, shouldStop, start, noMythic, onlyLegendary, variants, variantFamily, avoidFx }) {
  const inv = inventory.map((x, i) => Object.assign({}, x, { _i: i }));
  const cands = {};
  // No Mythics: the Mythic slot stays empty. Only Legendary: no Common,
  // Rare or Epic item (a Mythic still goes in its slot unless No Mythics).
  // Legendary variants off: no Ancient / Cursed / Fused item.
  const vf = variantFamily || {};
  const allowed = (it) => !(noMythic && it.rarity === 'mythic') && !(onlyLegendary && it.rarity !== 'legendary' && it.rarity !== 'mythic')
    && !(variants === false && vf[it.effectId]) && !(avoidFx && avoidFx.has(it.effectId));
  for (const s of JB_SLOTS) cands[s] = inv.filter((it) => allowed(it) && slotsFor(it).includes(s)).map((it) => it._i);
  const seedBase = Math.floor(Math.random() * 1e9);
  const N = 8; // fights per build (same seeds for all)
  let fights = 0;
  const cache = new Map();
  const keyOf = (st) => JSON.stringify(JB_SLOTS.map((s) => (st[s] ? [st[s].i, st[s].rf] : null)));
  const buildOf = (st) => { const b = {}; for (const s of JB_SLOTS) if (st[s]) b[s] = { item: inv[st[s].i], rf: st[s].rf || null }; return b; };
  const evalOne = async (st, n, seed) => {
    const k = keyOf(st) + '|' + (n || N) + '|' + (seed || 0);
    if (cache.has(k)) return cache.get(k);
    const p = (async () => {
      if (!JB_SLOTS.some((s) => st[s])) return 0;
      const r = await pool.run({ op: 'hunt', build: buildOf(st), n: n || N, seed0: seedBase + (seed || 0), poisonMult, burnMult, perRound: !!steady });
      fights += r.n;
      return steady ? steadyDamage(r.rounds) : r.total / r.n;
    })();
    cache.set(k, p);
    return p;
  };
  // Rules: an item once; no Legendary / Mythic effect twice; one Cursed and
  // one Capstone item at most (the game's wouldExceedCursedLimit).
  const ok = (st) => {
    const used = new Set(), effs = new Set();
    const once = new Set();
    for (const s of JB_SLOTS) {
      const x = st[s]; if (!x) continue;
      if (used.has(x.i)) return false; used.add(x.i);
      const e = inv[x.i].effectId; if (e) { if (effs.has(e)) return false; effs.add(e); }
      // (one Cursed and one Capstone item at most)
      if (e && (vf[e] === 'cursed' || vf[e] === 'capstone')) { if (once.has(vf[e])) return false; once.add(vf[e]); }
    }
    return true;
  };
  const rfMemo = new Map(); // item index -> best reforge found
  const optsMemo = new Map();
  const optionsOf = async (i) => {
    if (!optsMemo.has(i)) optsMemo.set(i, pool.run({ op: 'huntOptions', item: inv[i] }).then((o) => ({ lines: o.lines, stats: o.stats.filter((x) => DAMAGE_STATS.has(x)) })));
    return optsMemo.get(i);
  };
  const outOfBudget = () => fights >= budget || (shouldStop && shouldStop());

  // Start: the given build, else per slot the deepest, rarest item.
  let cur = {};
  if (start) { for (const s of JB_SLOTS) if (start[s] && start[s].i != null && inv[start[s].i] && cands[s].includes(start[s].i)) cur[s] = { i: start[s].i, rf: start[s].rf || null }; }
  else {
    const rank = (it) => (it.depth || 0) * (1 + ['common', 'rare', 'epic', 'legendary', 'mythic'].indexOf(it.rarity) * 0.2) * (it.q || 100);
    for (const s of JB_SLOTS) {
      const list = cands[s].slice().sort((a, b) => rank(inv[b]) - rank(inv[a]));
      for (const i of list) { const t = Object.assign({}, cur, { [s]: { i, rf: null } }); if (ok(t)) { cur = t; break; } }
    }
  }
  // Hunt damage swings ~25% fight to fight, so a change is screened on N
  // fights and the best three are checked on 4N before one is taken.
  const NV = 4 * N;
  let curVal = await evalOne(cur, NV);
  let round = 0;
  const report = (label) => onProgress && onProgress({ label, gen: round, fights, budget, damage: curVal, build: cur });

  // Best of a list of builds (list[0] = the current one): all on N fights,
  // the top three on 4N; a change must beat the current build by 0.3%.
  const bestOf = async (list) => {
    const vals = await Promise.all(list.map((st) => evalOne(st)));
    const top = list.map((st, k) => [st, vals[k]]).slice(1).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const v4 = await Promise.all(top.map(([st]) => evalOne(st, NV)));
    let best = { st: list[0], v: curVal };
    top.forEach(([st], k) => { if (v4[k] > best.v * (best.st === list[0] ? 1.003 : 1)) best = { st, v: v4[k] }; });
    return best;
  };
  const slotPass = async () => {
    let changed = false;
    for (const s of JB_SLOTS.slice().sort(() => Math.random() - 0.5)) {
      if (outOfBudget()) break;
      const list = [cur];
      const without = Object.assign({}, cur); delete without[s]; list.push(without);
      for (const i of cands[s]) {
        if (cur[s] && cur[s].i === i) continue;
        const t = Object.assign({}, cur, { [s]: { i, rf: reforge ? (rfMemo.get(i) || null) : null } });
        // An item taken from another slot (rings, trinkets) swaps places.
        for (const o of JB_SLOTS) if (o !== s && t[o] && t[o].i === i) { if (cur[s] && slotsFor(inv[cur[s].i]).includes(o)) t[o] = cur[s]; else delete t[o]; }
        if (ok(t)) list.push(t);
      }
      const b = await bestOf(list);
      if (b.st !== cur && b.v > curVal) { cur = b.st; curVal = b.v; changed = true; }
    }
    return changed;
  };
  // The build's two most common Masteries (item lines and reforges).
  const mainMasteries = (st) => {
    const count = {};
    for (const s of JB_SLOTS) {
      const x = st[s]; if (!x) continue;
      for (const l of inv[x.i].stats || []) if (/Mastery$/.test(l.id)) count[l.id] = (count[l.id] || 0) + 1;
      if (x.rf && /Mastery$/.test(x.rf[1])) count[x.rf[1]] = (count[x.rf[1]] || 0) + 1;
    }
    return Object.keys(count).sort((a, b) => count[b] - count[a]).slice(0, 2);
  };
  const reforgePass = async () => {
    let changed = false;
    for (const s of JB_SLOTS) {
      if (outOfBudget()) break;
      if (!cur[s]) continue;
      const i = cur[s].i;
      const o = await optionsOf(i);
      const list = [cur];
      if (cur[s].rf) list.push(Object.assign({}, cur, { [s]: { i, rf: null } }));
      const main = mainMasteries(cur);
      for (const line of o.lines) for (const stat of o.stats) {
        if (inv[i].stats.some((x) => x.id === stat)) continue;
        // A Mastery outside the build's two main schools adds next to
        // nothing; tried, it could only win on noise.
        if (main.length === 2 && /Mastery$/.test(stat) && !main.includes(stat)) continue;
        if (cur[s].rf && cur[s].rf[0] === line && cur[s].rf[1] === stat) continue;
        list.push(Object.assign({}, cur, { [s]: { i, rf: [line, stat] } }));
      }
      const b = await bestOf(list);
      if (b.st !== cur && b.v > curVal) { cur = b.st; curVal = b.v; changed = true; }
      rfMemo.set(i, cur[s].rf || null);
    }
    return changed;
  };
  const ascend = async () => {
    for (let k = 0; k < 6 && !outOfBudget(); k++) {
      round++;
      const a = await slotPass(); report('Items');
      const b = reforge && !outOfBudget() ? await reforgePass() : false;
      if (reforge) report('Reforges');
      if (!a && !b) break;
    }
  };
  await ascend();
  // Kicks: two random slots get other items, then ascent; kept if better -
  // on the search's own fights and again on new ones (every kick is judged
  // on the same 32 fights, so after many kicks the best of them partly fits
  // those fights rather than the boss).
  // Kicks only fight builds not met yet (the rest are cached): when 50
  // kicks in a row add no fight, every build around is known - done
  // (a small inventory used to loop here for good, holding up the server).
  let best = cur, bestVal = curVal, kick = 0, idle = 0;
  while (!outOfBudget() && idle < 50) {
    kick++;
    const fightsBefore = fights;
    // (lets the server answer - status, Stop - between kicks)
    await new Promise((r) => setImmediate(r));
    cur = Object.assign({}, best); curVal = bestVal;
    for (let k = 0; k < 2; k++) {
      const s = JB_SLOTS[Math.floor(Math.random() * JB_SLOTS.length)];
      const c = cands[s]; if (!c.length) continue;
      const i = c[Math.floor(Math.random() * c.length)];
      const t = Object.assign({}, cur, { [s]: { i, rf: reforge ? (rfMemo.get(i) || null) : null } });
      if (ok(t)) cur = t;
    }
    curVal = await evalOne(cur, NV);
    await ascend();
    if (curVal > bestVal) {
      const fresh = 1000003 * kick;
      const [a, b] = await Promise.all([evalOne(best, NV, fresh), evalOne(cur, NV, fresh)]);
      if (b > a) { best = cur; bestVal = curVal; }
    }
    idle = fights === fightsBefore ? idle + 1 : 0;
    report('Kick');
  }
  // Final: more fights on fresh seeds.
  const fin = await Promise.all([0, 1, 2, 3].map((k) => pool.run({ op: 'hunt', build: buildOf(best), n: 25, seed0: seedBase + 100000 + k * 25, poisonMult, burnMult, detail: k === 0, perRound: true })));
  const n = fin.reduce((a, r) => a + r.n, 0), tot = fin.reduce((a, r) => a + r.total, 0), sq = fin.reduce((a, r) => a + r.sq, 0);
  const mean = tot / n, sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
  return { build: best, damage: mean, se: sd / Math.sqrt(n), n, steady: steadyDamage([].concat(...fin.map((r) => r.rounds || []))), detail: fin[0].detail, fights: fights + n, buildItems: buildOf(best) };
}

module.exports = { optimizeHunt, JB_SLOTS, slotsFor, DAMAGE_STATS, steadyDamage };
