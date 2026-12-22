'use strict';
// Optimizer worker: hosts the game engine (server/battle-sim) and
// - builds items from a compact "genome" with the game's own functions
//   (rollBudgetStatValue / ensureArmorHealthAffix / ensureArmorDefense),
// - turns them into Just Build items (the shape the engine and the app use),
// - runs batches of Arena V2 fights.
// Runs in a worker thread: booting the bundle installs browser globals.
const path = require('path');
const { parentPort, workerData } = require('worker_threads');
const ROOT = path.resolve(__dirname, '..', '..');
const { createEngine } = require(path.join(ROOT, 'server', 'battle-sim', 'engine.js'));

// fastLog 'none': the optimizer never reads the combat log, so no lines are
// translated, kept or prepared for playback (about 3.5x as many fights a
// second, results identical). OPT_FULL_LOG=1 turns it off.
// The Dungeons pool runs with fastLog 'text' (the Dungeons code reads its
// combat log; 'none' changes the runs, 'text' only skips translating it).
// (workerData.fullLog: the combat log with its text - Show a fight)
const engine = createEngine({ fastLog: process.env.OPT_FULL_LOG || (workerData && workerData.fullLog) ? false : (workerData && workerData.fastLog) || 'none' });
const { M } = engine.__h;
const I = M.items, T = M.templates, ST = M.stats, P = M.petData;
const EFFECTS = {};
engine.meta().effects.forEach((e) => { EFFECTS[e.id] = e; });

// Game slot <-> Just Build slot / item type.
const JB_SLOT = { helmet: 'helm', shoulders: 'shield', chest: 'chest', bracers: 'bracers', gloves: 'gloves', ring1: 'ring1', ring2: 'ring2', necklace: 'amulet', waist: 'waist', legs: 'legs', boots: 'boots', trinket1: 'trinket1', trinket2: 'trinket2', weapon: 'mainhand', offhand: 'offhand' };
const GAME_SLOT = Object.fromEntries(Object.entries(JB_SLOT).map(([g, j]) => [j, g]));
GAME_SLOT.mythic = 'mythic';
const TYPE_OF = { helmet: 'Helm', shoulders: 'Shoulders', chest: 'Chest', bracers: 'Bracers', gloves: 'Gloves', ring1: 'Ring', ring2: 'Ring', necklace: 'Amulet', waist: 'Waist', legs: 'Legs', boots: 'Boots', trinket1: 'Trinket', trinket2: 'Trinket', weapon: 'Main Hand', offhand: 'Off Hand' };
// Game stat id -> Just Build affix name.
const AFFIX_NAME = {
  health: 'Health', spellPower: 'Spell Power', attackPower: 'Attack Power', armor: 'Armor',
  frostMastery: 'Frost Mastery', burnMastery: 'Fire Mastery', poisonMastery: 'Poison Mastery', lightningMastery: 'Lightning Mastery',
  bleedMastery: 'Bleed Mastery', shadowMastery: 'Shadow Mastery', holyMastery: 'Holy Mastery', executeMastery: 'Execute Mastery',
  thornsMastery: 'Thorns Mastery', vampireMastery: 'Vampire Mastery', criticalRating: 'Critical Rating', critDamage: 'Crit Damage',
  dodgeRating: 'Dodge Rating', blockRating: 'Block Rating', lifeStealRating: 'Life Steal Rating', attackSpeedRating: 'Attack Speed Rating',
  elementalResistRating: 'Resist Rating',
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const titleCase = (s) => String(s).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const TEMPLATE = Object.fromEntries(T.ITEM_TEMPLATES.map((t) => [t.id, t]));
const effectOf = (t) => (t.combatEffectId || t.mythicEffectId || null);
// Legendary variants (Ancient / Cursed / Fused / Capstone, Season 2; the
// Legendary variants box can turn them off, all or one by one): the base
// Legendary's template with the variant's effect and name, as the game's
// applyVariant makes them. Template id "v:<variant id>".
const V = M.variants;
const VARIANT_TEMPLATES = V.VARIANT_IDS.map((id) => {
  const v = V.LEGENDARY_VARIANTS[id];
  const base = T.ITEM_TEMPLATES.find((t) => t.rarity === 'legendary' && t.combatEffectId === v.base);
  return base ? Object.assign({}, base, { id: 'v:' + id, name: v.itemName, combatEffectId: id, variant: v.family, baseEffectId: v.base, variantSchool: v.school }) : null;
}).filter(Boolean);
VARIANT_TEMPLATES.forEach((t) => { TEMPLATE[t.id] = t; });

function rules() {
  const slots = Object.keys(JB_SLOT);
  return {
    jbSlot: JB_SLOT,
    // (Legendary variants: on by default - Season 2 drops them from the
    // World Map bosses; OPT_VARIANTS=0 makes off the default)
    variantsLive: process.env.OPT_VARIANTS !== '0',
    // (variant families no pet can carry - game 1.0.11 drops their effect)
    petCarryBlocked: Array.from(V.PET_CARRY_BLOCKED_FAMILIES || []),
    affixCount: ST.RARITY_AFFIX_COUNT,
    armorHealthSlots: I.ARMOR_HEALTH_SLOTS,
    statsBySlot: Object.fromEntries(slots.map((s) => [s, ST.getStatsForSlot(s).map((x) => x.id || x)])),
    affixName: AFFIX_NAME,
    templates: T.ITEM_TEMPLATES.concat(VARIANT_TEMPLATES).map((t) => ({
      id: t.id, name: t.name, slot: t.slot, rarity: t.rarity,
      fixed: t.fixedAffixes.map((a) => ({ stat: a.statId, tier: a.rollTier })),
      effectId: effectOf(t), effectName: effectOf(t) && EFFECTS[effectOf(t)] ? EFFECTS[effectOf(t)].name : null,
      // (variants: family, base effect, school)
      variant: t.variant || null, baseEffectId: t.baseEffectId || null, variantSchool: t.variantSchool || null,
    })),
    pets: P.PET_ROSTER.map((p) => ({ id: p.id, name: p.name, familyId: p.familyId, tier: p.tier })),
    petFamilies: Object.fromEntries(Object.entries(P.PET_FAMILIES).map(([id, f]) => [id, { name: f.name, passiveType: f.passiveType, domain: f.domain }])),
    petMaxLevel: P.PET_MAX_LEVEL, carryUnlockLevel: P.PET_CARRY_UNLOCK_LEVEL, carryMinRarity: P.PET_CARRY_MIN_RARITY,
    carryStrength: P.PET_CARRY_EFFECT_STRENGTH_BY_RARITY,
    // (Legendary variant tags: family label and color, the variants by
    // item name and effect id with a Fused one's perk name)
    variantFamilies: Object.fromEntries(Object.keys(V.VARIANT_FAMILY_LABEL).map((f) => [f, { label: V.VARIANT_FAMILY_LABEL[f], color: V.VARIANT_FAMILY_COLOR[f] }])),
    variants: V.VARIANT_IDS.map((id) => {
      const v = V.LEGENDARY_VARIANTS[id], perk = v.region || v.grantsPerk;
      return { id, name: v.itemName, family: v.family, perk: perk && M.hybridPerks.HYBRID_PERK_TEXT[perk] ? M.hybridPerks.HYBRID_PERK_TEXT[perk].name : null };
    }),
  };
}

// ---- genome -> game item -> Just Build item ----
// Crit Damage on a Common / Rare / Epic item: the client roll alone
// (rollBudgetStatValue), as Season 2 drops have it and Just Build shows it
// (formula v6). The Preseason server factor 1 + 0.15·log10(depth) made an
// Epic's line 77 at depth 10,000 where the game shows 43-48 in the Arena.
const CD_ROLL = { common: [5, 15], rare: [8, 25], epic: [18, 48] };
function serverCritDamage(rarity, depth, q) {
  return I.rollBudgetStatValue('critDamage', rarity, undefined, depth, 'mid', q);
}

// spec: { t: templateId, rf: [statIndex, statId] | null } or { e: [statIds] } (Epic)
function gameItem(spec, jbSlot, depth, q) {
  let slot, rarity, name, stats, tpl = null;
  if (spec.t) {
    tpl = TEMPLATE[spec.t];
    if (!tpl) throw new Error('Unknown template ' + spec.t);
    slot = tpl.slot; rarity = tpl.rarity; name = tpl.name;
    stats = tpl.fixedAffixes.map((a, i) => {
      const id = spec.rf && spec.rf[0] === i ? spec.rf[1] : a.statId;
      return { id, value: I.rollBudgetStatValue(id, rarity, undefined, depth, a.rollTier, q) };
    });
  } else {
    slot = GAME_SLOT[jbSlot]; rarity = spec.r || 'epic'; name = `${cap(rarity)} ${TYPE_OF[slot]}`;
    stats = spec.e.map((id) => ({ id, value: id === 'critDamage' ? serverCritDamage(rarity, depth, q) : I.rollBudgetStatValue(id, rarity, undefined, depth, 'mid', q) }));
  }
  stats = I.ensureArmorHealthAffix(slot, rarity, undefined, depth, stats, q);
  const defense = I.ensureArmorDefense(slot, rarity, undefined, depth, undefined, q) || 0;
  // Index in the final list (a guaranteed Health line may lead it).
  const reforged = spec.rf ? stats.findIndex((x) => x.id === spec.rf[1]) : null;
  return { slot, rarity, name, stats, defense, effectId: tpl ? effectOf(tpl) : null, reforged: reforged != null && reforged >= 0 ? reforged : null };
}
// (the game's FORGED.minQualityPct, OTA 1.0.10.79; applyForged raises the Quality to it)
const FORGED_MIN_Q = 95;
function toJb(g, depth, q) {
  const affixes = g.stats.map((s) => AFFIX_NAME[s.id]);
  const values = g.stats.map((s) => String(s.value));
  if (g.defense) { affixes.push('Defense'); values.push(String(g.defense)); }
  const item = {
    name: g.name, type: TYPE_OF[g.slot], rarity: cap(g.rarity), rarityKey: g.rarity,
    depth: String(depth), quality: `${q}%`, affixes, affixValues: values,
    effectName: g.effectId && EFFECTS[g.effectId] ? titleCase(EFFECTS[g.effectId].name) : '',
    formulaVersion: 5,
  };
  if (g.reforged != null) { item.reforged = true; item.reforgedAffixIndex = g.reforged; }
  return item;
}
const cache = new Map();
function materialize(genome) {
  // (a kit loaded from a code, kept exactly as it is: { jb: { slots, pet } })
  if (genome && genome.jb) return { slots: genome.jb.slots || {}, pet: genome.jb.pet || null };
  const key = JSON.stringify(genome);
  if (cache.has(key)) return cache.get(key);
  const { depth, q } = genome;
  const slots = {};
  // Forged (genome.forged, the Forged box): a normal Legendary at 95%+
  // Quality with the forged flag - the engine applies the game's
  // applyForged (effect +15%, school prefix).
  const forge = (spec) => !!(genome.forged && spec && spec.t && TEMPLATE[spec.t] && TEMPLATE[spec.t].rarity === 'legendary' && !TEMPLATE[spec.t].variant);
  const make = (spec, jbSlot) => {
    if (!forge(spec)) return toJb(gameItem(spec, jbSlot, depth, q), depth, q);
    const fq = Math.max(q, FORGED_MIN_Q);
    return Object.assign(toJb(gameItem(spec, jbSlot, depth, fq), depth, fq), { forged: true });
  };
  for (const [jbSlot, spec] of Object.entries(genome.slots || {})) {
    if (spec) slots[jbSlot] = make(spec, jbSlot);
  }
  let pet = null;
  if (genome.pet && genome.pet.speciesId) {
    pet = { speciesId: genome.pet.speciesId, rarity: genome.pet.rarity || 'mythic', level: genome.pet.level || 50 };
    if (genome.pet.carry) pet.carryItem = make({ t: genome.pet.carry }, null);
  }
  const out = { slots, pet };
  if (cache.size > 4000) cache.clear();
  cache.set(key, out);
  return out;
}

// Identity schools as the lineup rule uses them: the two highest
// Masteries with 12+ points, from the Arena-normalized build.
const SCHOOL_OF = { frost: 'frost', burn: 'fire', poison: 'poison', lightning: 'lightning', bleed: 'bleed', shadow: 'shadow', holy: 'holy', vampire: 'vampire', thorns: 'thorns', execute: 'execute' };
function schools(build) {
  const s = engine.stats({ slots: build.slots, pet: build.pet, pvp: true });
  const m = s.masteries || {};
  return Object.keys(SCHOOL_OF).map((k) => ({ k: SCHOOL_OF[k], v: m[k] || 0 }))
    .filter((x) => x.v >= 12).sort((a, b) => (b.v - a.v) || a.k.localeCompare(b.k)).slice(0, 2).map((x) => x.k);
}

// ---- Hunt: items from the player's inventory (OCR / codes) ----
// hitem: { slot (game slot), mythic, rarity, name, depth, q, stats: [{ id,
// value }], defense, effectId, rfIdx (line already reforged, or null) }.
// rf: [line index, new stat] - the value is the game's own
// rollReforgeAffixValue: the old line's place between its low and high
// roll, carried over to the new stat.
const RF = M.reforge;
const { makeParser } = require('./itemparse');
let parser = null;
function huntItem(h, rf) {
  const stats = h.stats.map((x) => ({ id: x.id, value: Number(x.value) || 0 }));
  let reforged = h.rfIdx != null ? h.rfIdx : null;
  if (rf && stats[rf[0]]) {
    const old = stats[rf[0]];
    let v;
    try { v = RF.rollReforgeAffixValue(rf[1], old, { rarity: h.rarity, qualityPct: h.q, stats }, h.depth); } catch (e) { v = null; }
    if (!(v > 0)) v = I.rollBudgetStatValue(rf[1], h.rarity, undefined, h.depth, 'mid', h.q);
    if (rf[1] === 'critDamage' && CD_ROLL[h.rarity]) v = serverCritDamage(h.rarity, h.depth, h.q);
    stats[rf[0]] = { id: rf[1], value: v };
    reforged = rf[0];
  }
  const slot = h.slot || 'helmet';
  const g = { slot, rarity: h.rarity, name: h.name || 'Item', stats, defense: h.defense || 0, effectId: h.effectId || null, reforged };
  const it = toJb(g, h.depth, h.q);
  return it;
}
function huntOptions(h) {
  const gameSlot = h.slot || 'helmet';
  let pool = [];
  try { pool = (RF.getRerollAffixPool({ slot: gameSlot, stats: h.stats }) || []).map((x) => (typeof x === 'string' ? x : x && (x.id || x.statId))).filter(Boolean); } catch (e) { pool = []; }
  if (!pool.length) {
    const have = new Set(h.stats.map((x) => x.id));
    pool = (ST.getStatsForSlot(gameSlot) || []).map((x) => x.id || x).filter((x) => !have.has(x));
  }
  const armorHealth = I.ARMOR_HEALTH_SLOTS.includes(gameSlot);
  let lines = h.stats.map((x, i) => i).filter((i) => !(armorHealth && h.stats[i].id === 'health'));
  if (h.rfIdx != null) lines = lines.filter((i) => i === h.rfIdx);
  return { lines, stats: pool };
}

// Just Build item (from a build code) -> hitem.
const STAT_OF_NAME = Object.fromEntries(Object.entries(AFFIX_NAME).map(([id, n]) => [n, id]));
STAT_OF_NAME['Elemental Resist Rating'] = 'elementalResistRating'; STAT_OF_NAME['Critical Damage'] = 'critDamage';
const SLOT_OF_TYPE = Object.fromEntries(Object.entries(TYPE_OF).map(([g, t]) => [t, g]));
const EFFECT_BY_NAME = {};
Object.values(EFFECTS).forEach((e) => { EFFECT_BY_NAME[String(e.name).toLowerCase()] = e.id; });
function jbToHunt(it, slotKey) {
  const rarity = String(it.rarityKey || it.rarity || 'common').toLowerCase();
  const stats = [];
  let defense = 0;
  (it.affixes || []).forEach((a, i) => {
    const v = Number(String((it.affixValues || [])[i]).replace(/[^0-9.]/g, '')) || 0;
    if (a === 'Defense') { defense = v; return; }
    const id = STAT_OF_NAME[a]; if (id) stats.push({ id, value: v });
  });
  const slot = SLOT_OF_TYPE[it.type] || GAME_SLOT[slotKey] || 'helmet';
  const effectId = it.effectName ? (EFFECT_BY_NAME[String(it.effectName).toLowerCase()] || null) : null;
  return { slot, mythic: rarity === 'mythic', rarity, name: it.name || 'Item', depth: Number(it.depth) || 1, q: Number(String(it.quality || '100').replace('%', '').replace(',', '.')) || 100,
    stats, defense, effectId, rfIdx: it.reforgedAffixIndex != null ? Number(it.reforgedAffixIndex) : null };
}

// A Just Build item rescaled to another depth, as if it had dropped there
// (the game's normalizeItemToDepth, see engine atItemDepth): same rolls,
// same quality, the values of that depth.
const ARENA = engine.__h.M.arenaV2;
function scaleJb(it, slotKey, depth) {
  const g = Object.values(engine.__h.buildEquipment({ [slotKey]: it }, []))[0];
  if (!g) return it;
  const s = ARENA.normalizeItemToDepth(g, depth);
  const values = (it.affixes || []).map((a, i) => {
    if (a === 'Defense') return String(s.defense || 0);
    const x = STAT_OF_NAME[a] && s.stats.find((t) => t.id === STAT_OF_NAME[a]);
    return x ? String(x.value) : (it.affixValues || [])[i];
  });
  return Object.assign({}, it, { depth: String(depth), affixValues: values });
}

parentPort.on('message', (msg) => {
  const { id, op } = msg;
  try {
    let result;
    if (op === 'rules') result = rules();
    else if (op === 'materialize') result = materialize(msg.genome);
    else if (op === 'parseItem') {
      if (!parser) parser = makeParser({ I, templates: rules().templates, effectNames: engine.meta().effects.map((e) => ({ id: e.id, name: e.name })) });
      result = parser.parse(msg.text);
    }
    else if (op === 'huntOptions') result = huntOptions(msg.item);
    else if (op === 'huntGenome') {
      // Hunt with items made from the catalog (Only Legendary): a genome.
      const m = materialize(msg.genome);
      const r = engine.huntBatch({ slots: m.slots, n: msg.n, seed0: msg.seed0, poisonMult: msg.poisonMult, burnMult: msg.burnMult, detail: msg.detail, perRound: msg.perRound });
      if (r.error) throw new Error(r.error);
      result = { n: r.n, wins: 0, margin: r.total, total: r.total, sq: r.sq, detail: r.detail, rounds: r.rounds };
    }
    else if (op === 'fight') {
      // One fight with its full log (Show a fight; a fullLog engine).
      const r = engine.fight(msg.req);
      if (r.error) throw new Error(r.error);
      result = { victory: r.victory, rounds: r.rounds, maxRounds: r.maxRounds, identity: r.identity,
        lines: (r.lines || []).slice(0, 1500).map((l) => ({ round: l.round, text: l.text, style: l.style, hp: l.hp })) };
    }
    else if (op === 'dungeonRun') {
      // A party of three genomes (FRONT, MID, BACK) with their runes.
      // (each rune at its own level: runeLevels, else runeLevel)
      const kits = msg.kits.map((g, i) => { const m = materialize(g); const rune = msg.runes && msg.runes[i] ? msg.runes[i] : null; return { name: 'Kit ' + (i + 1), slots: m.slots, pet: m.pet, rune, runeLevel: (rune && msg.runeLevels && msg.runeLevels[rune]) || msg.runeLevel || 10 }; });
      const r = engine.dungeonBatch({ kits, dungeonId: msg.dungeonId, dungeonLevel: msg.level, n: msg.n, seed0: msg.seed0 });
      if (r.error) throw new Error(r.error);
      // margin (summed over the runs, so runs split between engines add up):
      // each run's progress through the chambers - the lost one counted by
      // the share of enemy Health taken off - on a log scale (0 -> 0, 0.01
      // chamber -> 0.26, 1 -> 0.76, all 9 -> 1), so a level far out of reach
      // still ranks parties, plus Health: at the checkpoints (after each
      // boss, before its heal) and a little at the end.
      const logOf = (p) => Math.log(1 + p / 0.001) / Math.log(1 + r.encounterCount / 0.001);
      const logSum = (r.progressList || []).reduce((a, p) => a + logOf(p), 0);
      result = { n: r.n, wins: r.clears, margin: logSum + 0.2 * (r.checkpointHpPct || 0) / 100 + 0.1 * r.hpPct / 100, progress: r.progress, encountersCleared: r.encountersCleared, hpPct: r.hpPct, encWins: r.encWins, encounterCount: r.encounterCount };
    }
    else if (op === 'raidWar') {
      // Raid Wars (Season 2): five genomes (tank, healer, damage x3 - the
      // slot gives the role) against the island bosses picked, at boss
      // level +plus; fight i against bosses[(seed0 + i) % length].
      const builds = msg.team.map((g) => { const m = materialize(g); return { slots: m.slots, pet: m.pet }; });
      // (solo: one build searched - 'dps' / 'heal': it cannot fall, scored by
      // its own damage / healing + Barrier a round; 'tank': as tankFocus)
      const solo = msg.solo === 'dps' || msg.solo === 'heal' ? { slot: msg.soloSlot } : null;
      const r = engine.raidWarBatch({ builds, bosses: msg.bosses, plus: msg.plus, n: msg.n, seed0: msg.seed0, solo });
      if (r.error) throw new Error(r.error);
      // margin (summed over the fights, so engines' parts add up): a kill
      // 1 + up to 0.5 for few rounds + up to 0.25 for party Health; a loss
      // the share of the boss's Health taken off (the game ranks a kill
      // first, then fewer rounds, then more Health left).
      const maxR = msg.maxRounds || 25;
      // (tankFocus - the tank slot searched: + up to 0.5 a fight for how long
      // the tank stood; fights are lost by a wipe once it falls, and kills
      // alone are too few to tell two tanks apart)
      result = { n: r.n, wins: r.kills, winRounds: r.killRounds, rounds: r.rounds, partyHp: r.partyHp, bossHp: r.bossHp, score: r.score, byBoss: r.byBoss, kits: r.kits, tankLife: r.tankLife,
        margin: 1.5 * r.kills - 0.5 * r.killRounds / maxR + 0.25 * r.partyHp + (r.n - r.kills) - r.bossHp + (msg.tankFocus ? 0.5 * (r.tankLife || 0) : 0),
        soloDamage: r.soloDamage, soloHealing: r.soloHealing, soloRevives: r.soloRevives };
      if (solo) result.margin = msg.solo === 'dps' ? r.soloDamage : r.soloHealing;
    }
    else if (op === 'raidWarBosses') result = engine.raidWarBosses();
    else if (op === 'mapFight') {
      // Season Map: up to three genomes against the map bosses picked
      // (msg.bosses: { type, region, level } / { type: 'reach', school, index }),
      // each at its level +plus; map power in msg.perks.
      const builds = msg.team.map((g) => { const m = materialize(g); return { slots: m.slots, pet: m.pet }; });
      const r = engine.mapBatch({ builds, targets: msg.bosses, plus: msg.plus, perks: msg.perks, n: msg.n, seed0: msg.seed0 });
      if (r.error) throw new Error(r.error);
      const maxR = msg.maxRounds || 12;
      const byBoss = {}; r.byTarget.forEach((x, i) => { byBoss[i] = x; });
      result = { n: r.n, wins: r.kills, winRounds: r.killRounds, rounds: r.rounds, partyHp: r.partyHp, bossHp: r.bossHp, byBoss, kits: r.kits, bosses: r.bosses,
        margin: 1.5 * r.kills - 0.5 * r.killRounds / maxR + 0.25 * r.partyHp + (r.n - r.kills) - r.bossHp };
    }
    else if (op === 'arenaTeam') {
      // Arena 3v3: three genomes (FRONT, MID, BACK) against an opposing
      // team (msg.bosses: their lineups, [{ slots, pet }] x3 each; fight i
      // against lineup (seed0 + i) % length), runArenaTeamFight.
      // (msg.teamKits: a lineup exactly as loaded - the 3v3 lineup check)
      const team = Array.isArray(msg.teamKits) ? msg.teamKits.map((k) => ({ slots: k.slots, pet: k.pet || null })) : msg.team.map((g) => { const m = materialize(g); return { slots: m.slots, pet: m.pet }; });
      const opps = (msg.bosses || []).filter((o) => Array.isArray(o) && o.length === 3);
      if (!opps.length) throw new Error('Load the opposing team (three builds).');
      const tot = { n: 0, wins: 0, sweeps: 0, rounds: 0, winRounds: 0, myHp: 0, theirHp: 0 };
      const deaths = [0, 0, 0], theirDeaths = [0, 0, 0];
      const byBoss = {};
      const n = Math.max(1, msg.n || 1);
      // (each opposing lineup its share of the fights, same seeds)
      for (let b = 0; b < opps.length; b++) {
        const k = Math.floor(n / opps.length) + (b < n % opps.length ? 1 : 0);
        if (!k) continue;
        const r = engine.arenaTeamBatch({ team, opponent: opps[b], n: k, seed0: (msg.seed0 || 0) + b * 7919 });
        if (r.error) throw new Error(r.error);
        for (const key of Object.keys(tot)) tot[key] += r[key] || 0;
        (r.deaths || []).forEach((d, i) => { deaths[i] += d; }); (r.theirDeaths || []).forEach((d, i) => { theirDeaths[i] += d; });
        byBoss[b] = { n: r.n, kills: r.wins, killRounds: r.winRounds, rounds: r.rounds, partyHp: r.myHp, bossHp: r.theirHp, sweeps: r.sweeps };
      }
      // margin (summed): a win 1.5 (+0.5 for a 3:0, the most LP), + own
      // Health left, - theirs; quicker wins a little better.
      result = { n: tot.n, wins: tot.wins, winRounds: tot.winRounds, rounds: tot.rounds, partyHp: tot.myHp, bossHp: tot.theirHp, sweeps: tot.sweeps, byBoss, deaths, theirDeaths,
        margin: 1.5 * tot.wins + 0.5 * tot.sweeps - 0.25 * tot.winRounds / (msg.maxRounds || 40) + 0.5 * tot.myHp - tot.theirHp };
    }
    else if (op === 'mapInfo') result = engine.mapInfo();
    else if (op === 'mapBosses') result = engine.mapBosses(msg.targets, msg.plus);
    else if (op === 'mapBuilds') result = engine.mapBuildsTable(msg.targets, msg.max);
    else if (op === 'jbToHunt') result = (msg.items || []).map((x) => jbToHunt(x.item, x.slot));
    else if (op === 'huntBuild') { const slots = {}; for (const [k, v] of Object.entries(msg.build || {})) if (v) slots[k] = huntItem(v.item, v.rf); result = { slots }; }
    else if (op === 'hunt') {
      const slots = {};
      for (const [k, v] of Object.entries(msg.build || {})) if (v) slots[k] = huntItem(v.item, v.rf);
      const r = engine.huntBatch({ slots, n: msg.n, seed0: msg.seed0, poisonMult: msg.poisonMult, burnMult: msg.burnMult, detail: msg.detail, perRound: msg.perRound });
      if (r.error) throw new Error(r.error);
      result = { n: r.n, total: r.total, sq: r.sq, detail: r.detail, rounds: r.rounds };
    }
    else if (op === 'scaleKit') {
      const slots = {};
      for (const [k, it] of Object.entries(msg.slots || {})) if (it) slots[k] = msg.itemDepth > 0 ? scaleJb(it, k, Math.floor(msg.itemDepth)) : it;
      result = { slots };
    }
    else if (op === 'schools') result = schools(msg.genome ? materialize(msg.genome) : msg.build);
    // (the region and encounter of each depth, as the game has them)
    else if (op === 'regions') result = (msg.depths || []).map((d) => engine.regionInfo(d, msg.custom || undefined));
    // (Custom enemy: the pieces it can be made of; the first boss depth with a boss trait)
    else if (op === 'encOptions') result = engine.encounterOptions();
    else if (op === 'bossDepth') result = engine.bossDepthWith(msg.depth, msg.trait);
    else if (op === 'stats') {
      const b = msg.genome ? materialize(msg.genome) : msg.build;
      const st = engine.stats({ slots: b.slots, pet: b.pet, pvp: !!msg.pvp, itemDepth: msg.itemDepth });
      result = { stats: st.stats, attackPower: st.attackPower, spellPower: st.spellPower, masteries: st.masteries, gearDepth: st.gearDepth, taxDepth: st.taxDepth };
    }
    else if (op === 'eval') {
      const a = msg.genome ? materialize(msg.genome) : msg.build;
      const r = engine.pvpBatch({ slots: a.slots, pet: a.pet, opponent: { slots: msg.opponent.slots, pet: msg.opponent.pet }, n: msg.n, seed0: msg.seed0, detail: msg.detail, swap: msg.swap });
      if (r.error) throw new Error(r.error);
      result = { n: r.n, wins: r.wins, margin: r.avgMargin * r.n, rounds: r.avgRounds * r.n, pace: (r.avgPace || 0) * r.n, dealt: (r.avgDealt || 0) * r.n, taken: (r.avgTaken || 0) * r.n, detail: r.detail };
    } else if (op === 'depth') {
      const a = msg.genome ? materialize(msg.genome) : msg.build;
      const r = engine.depthBatch({ slots: a.slots, pet: a.pet, depth: msg.depth, depths: msg.depths, n: msg.n, seed0: msg.seed0, maxRounds: msg.maxRounds, detail: msg.detail, itemDepth: msg.itemDepth, custom: msg.custom || null, scenarios: msg.scenarios || null });
      if (r.error) throw new Error(r.error);
      result = { n: r.n, wins: r.wins, slowWins: r.slowWins, margin: r.margin, rounds: r.rounds, winRounds: r.winRounds, winFrac: r.winFrac, lines: r.lines || 0, byDepth: r.byDepth, byScen: r.byScen, detail: r.detail };
    } else throw new Error('Unknown op ' + op);
    parentPort.postMessage({ id, result });
  } catch (e) {
    parentPort.postMessage({ id, error: e && e.message ? e.message : String(e) });
  }
});
parentPort.postMessage({ ready: true });
