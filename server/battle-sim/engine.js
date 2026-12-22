'use strict';
// =========================================================================
// Battle simulation engine (server side, runs inside worker.js).
//
// Everything combat-related is executed by the ORIGINAL Just Loot client
// code (bundle 1.0.10.78 Pre-Season Balance, COMBAT_VERSION 6, see runtime.js / host.js) - this file
// only:
//   1. converts Just Build items / pet / slot keys into the game's shapes,
//   2. calls the same entry points the game uses:
//        Dummy -> runBuildBenchmarkCombat   (Loadout Test panel in-game)
//        Depth -> runDungeonCombatSim       (dungeon run)
//        PvP   -> runArenaCombatSim         (Arena V2)
//   3. shapes the result for the browser (log lines already classified and
//      colour-styled with the game's own rules, damage meter sections,
//      playback timing).
// =========================================================================

const { boot } = require('./host');

// Metro module ids inside the bundle (COMBAT_VERSION 6, game 1.0.11, Season 2,
// 2026-12, Hermes v99). Dungeons modules 1977-1995; see README for how ids moved.
const MOD = {
  rng: 1203, fightRng: 1202, loadout: 1829, balance: 1197, slots: 1843, petData: 1840,
  pets: 1889, combat: 1890, items: 1862, templates: 1856, enemy: 1923, dungeon: 2035,
  bench: 1922, benchConst: 1921, arena: 1926, logFmt: 1904, logMeta: 1905,
  playback: 1929, colors: 1200, format: 1901, arenaV2: 1920, tracker: 1903,
  gearDepth: 1835, effects: 1838, affixPower: 1880, bossTraits: 1925,
  stats: 1839, reforge: 1877, collections: 1855, variants: 1194, variantDrop: 3219, hybridPerks: 1896,
  statLevel: 1881, daNorm: 1882, daRegions: 2038,
  // Dungeons (Season 1)
  dgRunes: 1977, dgDefs: 1984, dgConst: 1985, dgAbilities: 1986, dgRun: 1989,
  // Raid Wars (Season 2): RAID_WAR_TUNING, describeRaidWarBoss, runRaidWarFight
  raidWar: 3423,
  // Arena 3v3 (ranked Arena since Season 2): runArenaTeamFight, arenaTeamSeriesScore
  arenaTeam: 3250,
  // Season Map (World Map): its world, bosses / minibosses / Reach bosses, Reaches
  mapWorld: 2758, mapBoss: 3120, mapReach: 3119, mapTalents: 2759,
  dgEnemies: 1990, dgTemplates: 1991, dgPower: 1992, dgPlayback: 1995,
};

// Just Build slot key -> game equipment key
// Modules that hold the registries (UNIQUE_EFFECT_REGISTRY and
// MYTHIC_EFFECT_REGISTRY in `effects`, STAT_REGISTRY, COLLECTION_REGISTRY).
// No longer a scan of id ranges: since 1.0.10.35 UI modules sit in them,
// and metro reports a module that fails to load as fatal, past try/catch.
const EFFECT_MODULES = [MOD.effects, MOD.stats, MOD.collections];

const SLOT_MAP = {
  mythic: 'mythic', helm: 'helmet', shield: 'shoulders', chest: 'chest',
  bracers: 'bracers', gloves: 'gloves', ring1: 'ring1', ring2: 'ring2',
  amulet: 'necklace', waist: 'waist', legs: 'legs', boots: 'boots',
  trinket1: 'trinket1', trinket2: 'trinket2', mainhand: 'weapon', offhand: 'offhand',
};
// Just Build item type -> game base slot (used for mythic / pet-carry items)
const TYPE_SLOT = {
  'Helm': 'helmet', 'Helmet': 'helmet', 'Shoulders': 'shoulders', 'Chest': 'chest',
  'Bracers': 'bracers', 'Gloves': 'gloves', 'Ring': 'ring1', 'Amulet': 'necklace',
  'Necklace': 'necklace', 'Waist': 'waist', 'Legs': 'legs', 'Boots': 'boots',
  'Trinket': 'trinket1', 'Main Hand': 'weapon', 'Weapon': 'weapon', 'Off Hand': 'offhand',
};
const STAT_IDS = {
  'Health': 'health', 'Spell Power': 'spellPower', 'Attack Power': 'attackPower',
  'Frost Mastery': 'frostMastery', 'Fire Mastery': 'burnMastery', 'Burn Mastery': 'burnMastery',
  'Poison Mastery': 'poisonMastery', 'Lightning Mastery': 'lightningMastery',
  'Bleed Mastery': 'bleedMastery', 'Shadow Mastery': 'shadowMastery', 'Holy Mastery': 'holyMastery',
  'Execute Mastery': 'executeMastery', 'Thorns Mastery': 'thornsMastery', 'Vampire Mastery': 'vampireMastery',
  'Critical Rating': 'criticalRating', 'Crit Damage': 'critDamage', 'Critical Damage': 'critDamage',
  'Attack Speed Rating': 'attackSpeedRating', 'Dodge Rating': 'dodgeRating', 'Block Rating': 'blockRating',
  'Life Steal Rating': 'lifeStealRating', 'Elemental Resist Rating': 'elementalResistRating', 'Resist Rating': 'elementalResistRating',
  'Armor': 'armor',
};
const RARITY_RANK = { common: 0, rare: 1, epic: 2, legendary: 3, mythic: 4 };

// Order the in-game Damage Meter lists "Damage by Type" rows in.
const DAMAGE_TYPE_ORDER = [
  ['attack', 'Attack'], ['frost', 'Frost'], ['burn', 'Burn'], ['lightning', 'Lightning'],
  ['poison', 'Poison'], ['bleed', 'Bleed'], ['shadow', 'Shadow'], ['thorn', 'Thorns'],
  ['execute', 'Execute'], ['legendary', 'Legendary'],
];
const HEALING_LABELS = { lifesteal: 'Life Steal', bleed: 'Blood Rush', regeneration: 'Regeneration', other: 'Other' };

// inferStyleFromText() from the game's CombatLogLineRow (English + German keywords, same order).
const STYLE_KEYWORDS = [
  ['frost', ['shatter', 'freeze', 'frost', 'glacial', 'ice lance', 'brittle', 'zersplitter', 'einfrier', 'brüchig', 'gletscher', 'eislanze']],
  ['fire', ['burn', 'inferno', 'hellfire', 'brand', 'feuer']],
  ['lightning', ['shock', 'lightning', 'thunder', 'tempest', 'stormblade', 'voltaic', 'blitz', 'schock']],
  ['poison', ['poison', 'venom', 'toxic', 'miasma', 'bile', 'plague', 'gift']],
  ['bleed', ['bleed', 'hemorrhage', 'blutung']],
  ['shadow', ['shadow', 'necrotic', 'schatten', 'nekrot']],
  ['heal', ['heal', 'leech', 'regenerat', 'living fire', 'blood rush', 'heilt', 'lebens']],
  ['execute', ['execute', 'hinrichtung']],
  ['thorns', ['thorns', 'dornen']],
  ['crit', ['critical hit', 'kritischer treffer']],
];
function inferStyleFromText(text) {
  const t = String(text || '').toLowerCase();
  for (const [style, words] of STYLE_KEYWORDS) {
    if (words.some((w) => t.includes(w))) return style;
  }
  return null;
}

function num(v) {
  if (typeof v === 'number') return v;
  const n = Number(String(v == null ? '' : v).replace(/\s/g, '').replace('%', '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function createEngine(opts = {}) {
  const host = boot();
  // fastLog: combat log lines keep their translation keys instead of
  // text (fights are otherwise identical); for batch callers only.
  // fastLog 'text': only the translation is skipped (lines keep their keys
  // and everything else) - the Dungeons code reads its log, so this is the
  // most it allows (checked identical runs).
  // logText (fastLog 'none' only): while set, the log is on as with
  // fastLog 'text' - the Dungeons runs (dungeonBatch) need it, so one
  // engine serves both (the optimizer's workers).
  const logState = { text: false, lean: false, lines: 0 };
  // logState.lean (Dungeons batches, dungeonBatch): the per-line fighter
  // snapshots of the combat log (Health, buffs, debuffs of every fighter -
  // a third of a run's time) are not made; the fights come out identical
  // (checked: rounds, clears, Health, chamber by chamber), only the log's
  // lines lose their fighters, which the batch does not read.
  // roundMarks (Hunt, perRound): the damage dealt so far at the start of
  // each round (the fight is unchanged).
  const roundState = { marks: null };
  host.rt.overrideFn('playerAttackPhase', (thisv, args, orig, nt, env, self) => {
    if (roundState.marks) { const t = args[2] && args[2].tracker; roundState.marks.push(t ? num(t.damageDealt) : 0); }
    if (soloState.trackers && args[0] && args[2] && args[2].tracker) soloState.trackers.set(args[0].name, args[2].tracker);
    return orig(thisv, nt, args, env, self);
  });
  // Raid Wars solo (the optimizer's one-build searches): the build in one
  // slot cannot fall - a lethal hit brings it back to full Health (counted
  // in revives) - and every party member's own tracker (its damage dealt,
  // healing, Barrier) is kept to read after the fight.
  const soloState = { immortal: null, revives: 0, trackers: null };
  host.rt.overrideFn('isDefeated', (thisv, args, orig, nt, env, self) => {
    const f = args[0];
    if (soloState.immortal && f && f.isPlayer && f.name === soloState.immortal && num(f.health) <= 0) { f.health = f.maxHealth; soloState.revives++; return false; }
    return orig(thisv, nt, args, env, self);
  });
  host.rt.overrideFn('snapshotFighters', (thisv, args, orig, nt, env, self) => (logState.lean ? [] : orig(thisv, nt, args, env, self)));
  if (opts.fastLog === 'text') host.rt.overrideFn('tCombat', (thisv, args) => String(args[0]));
  if (opts.fastLog && opts.fastLog !== 'text') {
    host.rt.overrideFn('tCombat', (thisv, args) => String(args[0]));
    if (opts.fastLog === 'none') {
      // No log at all: lines are not kept and the playback pass is skipped
      // (checked: results and per-fight sums stay identical).
      // (logState.lines: the lines the fight would have logged, counted
      // though none is kept - every attack, hit and effect that triggers;
      // round headings and blank lines aside. Depth: actions a round.)
      host.rt.overrideFn('addLine', (thisv, args, orig, nt, env, self) => {
        if (args[1] !== 'round' && args[1] !== 'outcome' && args[2] !== '' && args[2] != null) logState.lines++;
        return logState.text ? orig(thisv, nt, args, env, self) : undefined;
      }, 6);
      host.rt.overrideFn('finalizeCombatLogForPlayback', (thisv, args, orig, nt, env, self) => (logState.text ? orig(thisv, nt, args, env, self) : { log: [], playbackMeta: [] }), 2);
    } else {
      // addLine(ctx, type, text, rarity, visual): the arena log line without
      // the per-line buff / debuff snapshots kept for playback.
      host.rt.overrideFn('addLine', (thisv, [ctx, type, text]) => {
        ctx.log.push({ id: '', type, text, playerHp: ctx.player.health, playerMaxHp: ctx.player.maxHealth, enemyHp: ctx.enemy.health, enemyMaxHp: ctx.enemy.maxHealth });
      }, 6);
    }
  }
  const R = host.require;
  const M = {};
  for (const [k, id] of Object.entries(MOD)) M[k] = R(id);
  const COMBAT_VERSION = M.dungeon.COMBAT_VERSION;

  // ---- effect registry: display name (lowercase) -> { id, kind, name, description } ----
  const effectsByName = {};
  const effectsById = {};
  for (const id of EFFECT_MODULES) {
    let m;
    try { m = R(id); } catch (e) { continue; }
    if (!m) continue;
    for (const k of Object.keys(m)) {
      if (!/REGISTRY|MYTHIC_EFFECTS|UNIQUE_EFFECT/.test(k)) continue;
      const v = m[k];
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      for (const [eid, def] of Object.entries(v)) {
        if (!def || !def.name) continue;
        const entry = { id: eid, kind: /MYTHIC/.test(k) ? 'mythic' : 'legendary', name: def.name, description: def.description || '' };
        effectsByName[def.name.toLowerCase()] = entry;
        effectsById[eid] = entry;
      }
    }
  }
  const compact = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  const effectsByCompact = {};
  for (const e of Object.values(effectsByName)) effectsByCompact[compact(e.name)] = e;
  for (const e of Object.values(effectsById)) if (!effectsByCompact[compact(e.id)]) effectsByCompact[compact(e.id)] = e;

  function resolveEffect(item) {
    const name = item.effectName || item.effect || '';
    if (!name) return null;
    return effectsByName[String(name).toLowerCase()] || effectsByCompact[compact(name)] || null;
  }

  // ---- item conversion ----
  function toGameItem(appItem, gameSlot, idHint, warnings) {
    const rarity = String(appItem.rarityKey || appItem.rarity || 'common').toLowerCase();
    const stats = [];
    let defense = 0;
    const affixes = Array.isArray(appItem.affixes) ? appItem.affixes : [];
    const values = Array.isArray(appItem.affixValues) ? appItem.affixValues : [];
    affixes.forEach((a, i) => {
      const v = num(values[i]);
      if (a === 'Defense') { defense = v; return; }
      const id = STAT_IDS[a];
      if (!id) { warnings.push(`Unknown affix "${a}" on ${appItem.name || 'item'} was ignored.`); return; }
      stats.push({ id, value: v });
    });
    const depth = num(appItem.depth) || 1;
    const item = {
      id: 'jb-' + idHint,
      slot: gameSlot,
      rarity,
      name: appItem.name || 'Item',
      qualityPct: num(appItem.quality) || undefined,
      stats,
      defense: defense || undefined,
      dropDepth: depth,
      foundDepth: depth,
      power: num(appItem.score) || undefined,
      // Item Level v2 (depth + quality): the only formula the game still has items for.
      scoreVersion: M.gearDepth.GEAR_SCORE_VERSION_DEPTH_QUALITY || 2,
    };
    // Every item is Season gear (full power in Arena and Dungeons): the
    // old pre-Season 70% gear is gone from the game.
    item.seasonGear = true;
    const eff = resolveEffect(appItem);
    if (eff) {
      if (eff.kind === 'mythic' || rarity === 'mythic') item.mythicEffectId = eff.id;
      else { item.combatEffectId = eff.id; item.uniqueEffectId = eff.id; }
    } else if (appItem.effectName) {
      warnings.push(`Unknown effect "${appItem.effectName}" on ${appItem.name} was ignored.`);
    }
    // Forged (Season 2): a Legendary's effect +15%, its quality at least
    // 95%, the school's prefix on its name (the game's applyForged; not for
    // variants or Veilwalk - those it leaves as they are).
    if (appItem.forged && rarity === 'legendary' && item.combatEffectId && M.variantDrop && M.variantDrop.applyForged) {
      const f = M.variantDrop.applyForged(item);
      if (f && f.forged) return f;
      warnings.push(`${appItem.name || 'This item'} cannot be Forged in the game.`);
    }
    return item;
  }

  function buildEquipment(slots, warnings) {
    const eq = {};
    for (const [slotKey, appItem] of Object.entries(slots || {})) {
      if (!appItem) continue;
      const gameKey = SLOT_MAP[slotKey];
      if (!gameKey) continue;
      const baseSlot = gameKey === 'mythic' ? (TYPE_SLOT[appItem.type] || 'helmet') : gameKey;
      eq[gameKey] = toGameItem(appItem, baseSlot, slotKey, warnings);
    }
    // The game equips one Cursed Legendary at most (wouldExceedCursedLimit).
    const cursed = Object.values(eq).filter((it) => it.combatEffectId && (M.variants.variantDef(it.combatEffectId) || {}).family === 'cursed');
    if (cursed.length > 1) warnings.push(`Only one Cursed item can be equipped in the game (${cursed.map((it) => it.name).join(', ')}).`);
    return eq;
  }

  // ---- pets ----
  const P = M.petData;
  function buildPet(pet, eq, warnings) {
    if (!pet || !pet.speciesId) return { activePet: null, info: null };
    const speciesId = P.normalizePetSpeciesId ? P.normalizePetSpeciesId(pet.speciesId) : pet.speciesId;
    const species = P.PET_SPECIES[speciesId];
    if (!species) { warnings.push(`Unknown pet species "${pet.speciesId}".`); return { activePet: null, info: null }; }
    const fam = P.PET_FAMILIES[species.familyId];
    const rarity = RARITY_RANK[String(pet.rarity).toLowerCase()] !== undefined ? String(pet.rarity).toLowerCase() : 'common';
    const level = Math.max(1, Math.min(P.PET_MAX_LEVEL || 50, Math.floor(num(pet.level) || 1)));
    const raw = {
      speciesId, rarity, level,
      perkId: fam.passiveType,
      perkValue: P.resolvePetPerkValue(speciesId, rarity, level),
      masteryId: fam.mastery && fam.mastery.id,
    };
    const activePet = M.pets.playerPetToActiveCombat(raw);
    const carryUnlocked = level >= P.PET_CARRY_UNLOCK_LEVEL && RARITY_RANK[rarity] >= RARITY_RANK[P.PET_CARRY_MIN_RARITY];
    const carryStrength = P.PET_CARRY_EFFECT_STRENGTH_BY_RARITY[rarity] || 0;
    let carry = null;
    if (pet.carryItem) {
      const eff = resolveEffect(pet.carryItem);
      const itemRarity = String(pet.carryItem.rarityKey || pet.carryItem.rarity || '').toLowerCase();
      if (!carryUnlocked) warnings.push(`Pet carry needs level ${P.PET_CARRY_UNLOCK_LEVEL}+ and ${P.PET_CARRY_MIN_RARITY}+ rarity - carried item ignored.`);
      else if (itemRarity !== 'legendary' || !eff) warnings.push('Pet carry only accepts Legendary items with a combat effect - carried item ignored.');
      // (1.0.11: a pet can't carry a Cursed, Ancient or Fused variant; the
      // game's calculateCharacterLoadout drops it, so it would do nothing)
      else if (M.variants.isPetCarryBlockedVariant && M.variants.isPetCarryBlockedVariant(eff.id)) warnings.push(`Pets can't carry Cursed, Ancient or Fused items - ${pet.carryItem.name || eff.name} has no effect on the pet.`);
      else {
        const baseSlot = TYPE_SLOT[pet.carryItem.type] || 'helmet';
        eq[P.PET_CARRY_EQUIP_KEY] = toGameItem(pet.carryItem, baseSlot, 'pet-carry', warnings);
        // A carried item from a code has no Quality: the kit's average, not
        // none - the game averages it with the gear (Dungeons / Arena power).
        if (!eq[P.PET_CARRY_EQUIP_KEY].qualityPct) {
          const qs = Object.entries(eq).filter(([k, it]) => k !== P.PET_CARRY_EQUIP_KEY && it && it.qualityPct).map(([, it]) => it.qualityPct);
          if (qs.length) eq[P.PET_CARRY_EQUIP_KEY].qualityPct = qs.reduce((x, y) => x + y, 0) / qs.length;
        }
        carry = { name: pet.carryItem.name, effect: eff.name, strength: carryStrength };
      }
    }
    const mastered = !!activePet.mastered;
    return {
      activePet,
      info: {
        speciesId, name: species.name, familyId: fam.id, familyName: fam.name, rarity, level,
        perkLabel: P.formatPetPerkLabel(fam.passiveType),
        perkValueText: P.formatPetPerkValue(fam.passiveType, raw.perkValue),
        combatPerk: fam.domain !== 'economy',
        mastered, masteryName: fam.mastery && fam.mastery.name,
        carryUnlocked, carryStrength, carry,
      },
    };
  }

  // {{placeholder}} -> value, for the pet Mastery texts whose param is
  // not named after the placeholder (Toxicity, Permafrost).
  const PET_PARAM_ALIASES = {
    tickBonusPct: (p) => p.maxStackTickBonus,
    frozenBonusPct: (p) => (typeof p.frozenTakenMult === 'number' ? p.frozenTakenMult - 1 : undefined),
  };

  function petMeta() {
    const families = {};
    for (const [id, f] of Object.entries(P.PET_FAMILIES)) {
      const params = (f.mastery && f.mastery.params) || {};
      let desc = (f.mastery && f.mastery.description) || '';
      desc = desc.replace(/\{\{(\w+)\}\}/g, (m, key) => {
        const base = key.replace(/Pct$/, '');
        let cand = params[base] ?? params[base + 'Fraction'] ?? params[Object.keys(params).find((k) => k.toLowerCase().startsWith(base.toLowerCase())) || ''];
        // Placeholders whose param has a different name in the game data.
        if (cand === undefined && PET_PARAM_ALIASES[key]) cand = PET_PARAM_ALIASES[key](params);
        if (cand === undefined) return m;
        return key.endsWith('Pct') ? String(Math.round(cand * 1000) / 10) : String(cand);
      });
      families[id] = {
        id, name: f.name, identity: f.identity, passiveType: f.passiveType, passiveLabel: f.passiveLabel,
        minValue: f.minValue, maxValue: f.maxValue, display: f.display, domain: f.domain,
        cap: (P.PET_PASSIVE_RUNTIME_CAPS || {})[f.passiveType],
        mastery: f.mastery ? { id: f.mastery.id, name: f.mastery.name, description: desc } : null,
      };
    }
    return {
      species: P.PET_ROSTER.map((s) => ({ id: s.id, name: s.name, familyId: s.familyId, tier: s.tier })),
      families,
      rarityMult: P.PET_FAMILY_RARITY_MULT,
      maxLevel: P.PET_MAX_LEVEL,
      carry: { unlockLevel: P.PET_CARRY_UNLOCK_LEVEL, minRarity: P.PET_CARRY_MIN_RARITY, strengthByRarity: P.PET_CARRY_EFFECT_STRENGTH_BY_RARITY },
    };
  }

  // ---- result shaping ----
  const playback = M.playback;
  function playbackFor(lineCount, depth) {
    const d = Math.max(1, depth || 1);
    return {
      tickMs: 48,
      lineDelayMs: playback.getCombatLineDelay(lineCount, d, M.benchConst.ARENA_PROTOTYPE_PLAYBACK_SPEED || 3),
      batchSize: playback.getCombatLineBatchSize(d),
      visualMode: playback.getCombatVisualMode(d),
      completeDelayMs: playback.combatPlayback.completeDelay,
    };
  }

  // The game's live buff row under the player's HP bar ("44%/50% AS ·
  // +42% Inferno · +8 Hot Pursuit"): addLine builds it for every log
  // line (snapshotPlayerCombatBuffs) and the result carries it in
  // playbackMeta[i].playerBuffs, one entry per (collapsed) log line
  // (finalizeCombatLogForPlayback). Sent only when it changes - []
  // clears it - so a long fight doesn't repeat it on every line.
  function shapeBuffs(list) {
    return (Array.isArray(list) ? list : []).map((b) => {
      const o = { text: String(b.text || '') };
      if (b.value != null) o.value = String(b.value);
      if (b.suffix != null) o.suffix = String(b.suffix);
      if (b.label != null) o.label = String(b.label);
      return o;
    });
  }

  function shapeLines(log, meta) {
    const out = [];
    let enemyDmg = 0;
    let round = 0;
    let lastBuffs = '[]';
    let lastHp = '', lastBar = '[0,0]', lastDeb = '{"p":{},"e":{}}';
    log.forEach((l, i) => {
      let cat;
      try { cat = M.logFmt.classifyCombatLogLine(l); } catch (e) { cat = l.type; }
      const text = String(l.text || '');
      const rm = /^ROUND (\d+)/i.exec(text.trim());
      if (l.type === 'round' && rm) round = Number(rm[1]);
      let style = null;
      if (/barrier|barriere/i.test(text)) style = 'barrier';
      else if (l.visual && l.visual.style) style = l.visual.style;
      else style = inferStyleFromText(text);
      if (l.visual && l.visual.kind === 'damage' && l.visual.target === 'enemy' && l.visual.amount > 0) enemyDmg += l.visual.amount;
      const line = {
        type: l.type, cat, text, style, round,
        visual: l.visual ? { kind: l.visual.kind, amount: l.visual.amount, target: l.visual.target, style: l.visual.style } : null,
        cum: enemyDmg,
      };
      const buffs = shapeBuffs(meta && meta[i] ? meta[i].playerBuffs : l.playerBuffs);
      const key = JSON.stringify(buffs);
      if (key !== lastBuffs) { line.buffs = buffs; lastBuffs = key; }
      // Exact HP, barriers and debuffs after this line, from the same
      // playbackMeta, each only when it changes: hp [player, enemy],
      // bar [player, enemy], deb { p, e } (snapshotCombatDebuffs keys:
      // frozen/brittle/stunned/dazed/ionize/umbra flags, poison/bleed/
      // shock stacks, burn heat).
      const m = meta && meta[i];
      if (m) {
        const hp = JSON.stringify([m.playerHp || 0, m.enemyHp || 0]);
        if (hp !== lastHp) { line.hp = JSON.parse(hp); lastHp = hp; }
        const bar = JSON.stringify([m.playerBarrier || 0, m.enemyBarrier || 0]);
        if (bar !== lastBar) { line.bar = JSON.parse(bar); lastBar = bar; }
        const deb = JSON.stringify({ p: m.playerDebuffs || {}, e: m.enemyDebuffs || {} });
        if (deb !== lastDeb) { line.deb = JSON.parse(deb); lastDeb = deb; }
      }
      out.push(line);
    });
    return out;
  }

  // ---- per-round damage-meter snapshots ----
  // While a fight runs, the game's combat tracker (createCombatTracker)
  // is captured, and every time a "ROUND n" log entry is appended its
  // running totals are copied. The client uses these (plus the log's
  // cumulative damage inside a round) to fill the Damage Breakdown live
  // during playback.
  function withRoundSnapshots(run) {
    const T = M.tracker;
    const origCreate = T.createCombatTracker;
    const origPush = Array.prototype.push;
    let tracker = null;
    const snaps = [];
    const seen = new Set();
    T.createCombatTracker = function () {
      const t = origCreate.apply(this, arguments);
      if (!tracker) tracker = t;
      return t;
    };
    // eslint-disable-next-line no-extend-native
    Array.prototype.push = function () {
      for (let i = 0; i < arguments.length; i++) {
        const it = arguments[i];
        if (tracker && it && typeof it === 'object' && it.type === 'round' && typeof it.text === 'string') {
          const m = /(\d+)/.exec(it.text);
          const n = m ? Number(m[1]) : null;
          if (n && !seen.has(n)) {
            seen.add(n);
            snaps.push(Object.assign({ round: n }, JSON.parse(JSON.stringify(tracker))));
          }
        }
      }
      return origPush.apply(this, arguments);
    };
    try {
      const out = run();
      return { out, snaps };
    } finally {
      Array.prototype.push = origPush;
      T.createCombatTracker = origCreate;
    }
  }

  // Damage-meter sections from a tracker-shaped object
  // ({ damageDealt, damageBreakdown, healingBreakdown, … }).
  function meterParts(c, contributorsSrc) {
    const total = c.damageDealt || 0;
    const pct = (v) => (total > 0 ? Math.round((v / total) * 100) : 0);
    const damageByType = DAMAGE_TYPE_ORDER
      .filter(([k]) => (c.damageBreakdown || {})[k] > 0)
      .map(([k, label]) => ({ key: k, label, amount: c.damageBreakdown[k], pct: pct(c.damageBreakdown[k]) }));
    const healTotal = c.totalHealing || 0;
    const healingByType = Object.entries(c.healingBreakdown || {})
      .filter(([, v]) => v > 0)
      .map(([k, v]) => ({ key: k, label: HEALING_LABELS[k] || k, amount: v, pct: healTotal > 0 ? Math.round((v / healTotal) * 100) : 0 }));
    const legendary = Object.entries(c.legendaryDamageByEffect || {})
      .sort((a, b) => b[1] - a[1])
      .map(([name, v]) => ({ name, amount: v, pct: pct(v) }));
    const contributors = (contributorsSrc || []).slice().sort((a, b) => b.amount - a.amount)
      .map((x) => ({ itemName: x.itemName, label: x.label, amount: x.amount, pct: pct(x.amount) }));
    return { damageByType, healingByType, legendary, contributors };
  }

  function snapshotShape(t) {
    return Object.assign({
      round: t.round,
      totals: { damage: t.damageDealt || 0, taken: t.damageTaken || 0, healing: t.totalHealing || 0, barrier: t.totalBarrier || 0 },
      telemetry: t.telemetryStats || {},
      raw: {
        damageBreakdown: t.damageBreakdown || {}, healingBreakdown: t.healingBreakdown || {},
        legendaryDamageByEffect: t.legendaryDamageByEffect || {},
        contributions: (t.contributions || []).map((x) => ({ itemName: x.itemName, label: x.label, amount: x.amount })),
      },
    }, meterParts(t, t.contributions));
  }

  function shapeCombat(c, extra) {
    const total = c.damageDealt || 0;
    const rounds = c.rounds || 0;
    const pct = (v) => (total > 0 ? Math.round((v / total) * 100) : 0);
    const damageByType = DAMAGE_TYPE_ORDER
      .filter(([k]) => (c.damageBreakdown || {})[k] > 0)
      .map(([k, label]) => ({ key: k, label, amount: c.damageBreakdown[k], pct: pct(c.damageBreakdown[k]) }));
    const healTotal = c.totalHealing || 0;
    const healingByType = Object.entries(c.healingBreakdown || {})
      .filter(([, v]) => v > 0)
      .map(([k, v]) => ({ key: k, label: HEALING_LABELS[k] || k, amount: v, pct: healTotal > 0 ? Math.round((v / healTotal) * 100) : 0 }));
    const legendary = Object.entries(c.legendaryDamageByEffect || {})
      .sort((a, b) => b[1] - a[1])
      .map(([name, v]) => ({ name, amount: v, pct: pct(v) }));
    const contributors = (c.contributors || []).slice().sort((a, b) => b.amount - a.amount)
      .map((x) => ({ itemName: x.itemName, label: x.label, amount: x.amount, pct: pct(x.amount) }));
    const lines = shapeLines(c.log || [], c.playbackMeta || []);
    const snaps = extra && extra.__snaps;
    if (extra) delete extra.__snaps;
    return Object.assign({
      roundSnapshots: (snaps || []).map(snapshotShape),
      combatVersion: COMBAT_VERSION,
      victory: !!c.victory,
      rounds, maxRounds: c.maxRounds,
      depth: c.depth,
      identity: c.playerBuildIdentity || null,
      enemy: {
        name: c.enemyName, maxHp: c.enemyMaxHp, finalHp: c.enemyFinalHp, element: c.enemyElement || null,
        isBoss: !!c.enemyIsBoss, bossTrait: c.enemyBossTraitName || null, identity: c.enemyBuildIdentity || null,
      },
      player: { maxHp: c.playerMaxHp, finalHp: c.playerFinalHp },
      totals: {
        damage: total, damagePerRound: rounds > 0 ? Math.round(total / rounds) : total,
        taken: c.damageTaken || 0, healing: healTotal, barrier: c.totalBarrier || 0,
      },
      damageByType, healingByType, legendary, contributors,
      mvp: c.mvpItem || null,
      telemetry: c.telemetryStats || {},
      closeCall: c.closeCall || null,
      healDampen: !!c.healDampenEnabled,
      lines,
      playback: playbackFor(lines.length, c.depth),
    }, extra || {});
  }

  function mythicName(eq) {
    const m = eq.mythic;
    if (!m) return null;
    return { item: m.name, effect: m.mythicEffectId && effectsById[m.mythicEffectId] ? effectsById[m.mythicEffectId].name : null };
  }

  function loadoutFor(eq, activePet) {
    const lo = M.loadout.calculateCharacterLoadout(eq);
    return Object.assign({}, lo, { build: M.pets.applyActivePetToBuild(lo.build, activePet) });
  }

  function statsSummary(eq, resistCap) {
    // (the early rating ramp, outside Arena: only gear below depth 150)
    const lo = R(1833).withEarlyRatingRamp(resistCap === undefined, () => M.loadout.calculateCharacterLoadout(eq, undefined, resistCap));
    return {
      stats: lo.stats,
      attackPower: lo.build.attackPower,
      spellPower: lo.build.spellPower,
      masteries: lo.build.masteries,
      legendaryEffects: (lo.build.legendaryEffects || []).map((id) => (effectsById[id] ? effectsById[id].name : id)),
      mythicEffects: (lo.build.mythicEffects || []).map((id) => (effectsById[id] ? effectsById[id].name : id)),
      gearDepth: M.loadout.getEquippedGearDepth(eq),
    };
  }

  // A Depth fight as the game runs it since Depth Adventures went live
  // (1.0.10.45): the frontier tax on the kit's tax depth (kitStatLevel, the
  // higher of Power and item depth), the depth's region rules, traits and
  // Gatekeeper, the early enemy curve and the early rating ramp. No potions
  // or shrines (mods), default region themes.
  function depthAdventure(eq, depth, kit = M.statLevel.kitStatLevel(eq)) {
    return { gearDepth: kit ? kit.gearDepth : undefined, mods: {}, encounter: M.daRegions.encounterForDepth(depth) };
  }

  // What a depth's region and encounter do, for the page (the fight itself
  // uses encounterForDepth through depthAdventure): the region (name, its
  // theme, colour, icon), every badge the game shows (region rule, trait,
  // Guardian / Gatekeeper abilities - title and text) and the enemy's
  // multipliers and resists.
  function regionInfo(depth, custom) {
    // (a number, or { depth, custom } from the worker)
    if (depth && typeof depth === 'object' && custom === undefined) custom = depth.custom;
    const d = Math.max(1, Math.floor(num(depth && typeof depth === 'object' ? depth.depth : depth) || 1));
    try {
      const enc = (custom ? customEncounter(d, custom) : M.daRegions.encounterForDepth(d)) || {};
      const ct = custom && !isDepth(custom.theme) ? (custom.theme === 'none' ? null : allThemes().find((t) => t.id === custom.theme) || null) : undefined;
      const reg = (ct === null ? {} : M.daRegions.regionForDepth(d, ct)) || {};
      const theme = reg.theme || {};
      const en = enc.enemy || {};
      const spec = enc.spec || {};
      return {
        depth: d, index: enc.regionIndex != null ? enc.regionIndex : reg.index, name: reg.name || spec.label || null,
        theme: theme.id || null, themeName: theme.name || null, color: reg.color || theme.color || null, icon: reg.icon || theme.icon || null,
        start: reg.start || null, end: reg.end || null, band: reg.band ? reg.band.label || null : null,
        tier: enc.tier || null, enemyName: en.nameOverride || null, custom: !!enc.custom, label: spec.label || null,
        healthMult: en.healthMult || 1, attackMult: en.attackMult || 1, resists: en.resists || {},
        badges: (spec.badges || []).map((b) => ({ id: b.id, title: b.title, body: b.body, color: b.color || null })),
      };
    } catch (e) { return null; }
  }

  // A Depth enemy put together from picked parts instead of the depth's own
  // (the optimizer's Custom enemy): c = { theme, trait, tier, abilities },
  // each undefined / 'depth' for the depth's own, theme / trait 'none' for
  // none, tier 'monster' | 'normal' (Gatekeeper) | 'major' | 'guardian',
  // abilities a list of ids (DA_BOSS_ABILITIES). Built the game's way: the
  // region part as the game makes it for that theme in that region (its
  // strength from the depth), the trait's spec merged in (mergeSpecs: hit
  // shaping joined, crit bonus multiplied, regen replaced, abilities
  // added), the tier's multipliers scaled by the region's strength.
  const traitSpecs = {};
  function traitSpec(id) {
    if (id in traitSpecs) return traitSpecs[id];
    const D = M.daRegions, ashen = D.DA_REGION_THEMES.find((t) => t.id === 'ashen');
    let out = null;
    // (Ashen's rule is a resist, outside the spec: the spec is the trait's
    // alone; regions 1000+ draw from every trait)
    for (let i = 0; i < 600 && !out; i++) {
      const enc = D.encounterForDepth(1000001 + i * 1000 + 37, { theme: ashen, forceTrait: true });
      if (enc && enc.traitId === id) {
        const sp = Object.assign({}, enc.spec); delete sp.label; delete sp.badges; delete sp.intro;
        out = { spec: sp, badge: (enc.spec.badges || []).find((b) => b.id === 'trait:' + id) || null };
      }
    }
    return (traitSpecs[id] = out);
  }
  function mergeSpecs(a, b) {
    const o = Object.assign({}, a);
    if (b.hitShaping) o.hitShaping = Object.assign({}, a.hitShaping || {}, b.hitShaping);
    if (b.critBonusTakenMult != null) { o.critBonusTakenMult = (a.critBonusTakenMult != null ? a.critBonusTakenMult : 1) * b.critBonusTakenMult; o.critLabel = b.critLabel != null ? b.critLabel : a.critLabel; }
    if (b.regen) o.regen = b.regen;
    if (b.abilities) o.abilities = [...(a.abilities || []), ...b.abilities];
    return o;
  }
  const allThemes = () => { const D = M.daRegions; return D.DA_ALL_THEMES || [...D.DA_REGION_THEMES, ...(D.DA_DEEP_THEMES || [])]; };
  const isDepth = (x) => x === undefined || x === null || x === '' || x === 'depth';
  function customEncounter(depth, c) {
    const D = M.daRegions;
    const d = Math.max(1, Math.floor(num(depth) || 1));
    const own = D.encounterForDepth(d);
    if (!c || (isDepth(c.theme) && isDepth(c.trait) && isDepth(c.tier) && !Array.isArray(c.abilities))) return own;
    const themeObj = isDepth(c.theme) ? (D.regionForDepth(d) || {}).theme || null : c.theme === 'none' ? null : allThemes().find((t) => t.id === c.theme) || null;
    const reg = D.regionForDepth(d, themeObj || undefined) || {};
    const strength = reg.band ? reg.band.strength || 0 : 0;
    // the region part: a plain encounter of this region with that theme
    let base = null;
    if (themeObj && reg.start != null) {
      for (let x = reg.start + 1; x <= reg.end && !base; x++) {
        if (x % 100 === 0) continue;
        const e = D.encounterForDepth(x, { theme: themeObj });
        if (e && !e.tier && !e.traitId && !(e.abilityIds || []).length) base = e;
      }
    }
    let spec = {};
    const badges = [];
    const enemy = { healthMult: 1 };
    if (base) {
      Object.assign(spec, base.spec); delete spec.label; delete spec.badges; delete spec.intro;
      badges.push(...(base.spec.badges || []).filter((b) => /^region:/.test(b.id)));
      if (base.enemy && base.enemy.resists) enemy.resists = Object.assign({}, base.enemy.resists);
    }
    const traitId = isDepth(c.trait) ? own.traitId || null : c.trait === 'none' ? null : c.trait;
    const labels = [];
    if (base) labels.push(reg.name || (base.spec && base.spec.label) || '');
    if (traitId) {
      const t = traitSpec(traitId);
      if (t) { spec = mergeSpecs(spec, t.spec); if (t.badge) badges.push(t.badge); labels.push(((D.DA_ENEMY_TRAITS || {})[traitId] || {}).name || traitId); }
    }
    let tier = isDepth(c.tier) ? own.tier || null : c.tier === 'monster' ? null : c.tier;
    const TT = D.DA_GATEKEEPER_TIERS || {};
    if (tier && TT[tier]) {
      const t = TT[tier];
      enemy.healthMult = Math.round((1 + (t.healthMult - 1) * strength) * 100) / 100;
      enemy.attackMult = Math.round((1 + (t.attackMult - 1) * strength) * 100) / 100;
      if (tier === 'guardian') enemy.nameOverride = reg.guardianName || (themeObj && themeObj.guardian ? themeObj.guardian.name : undefined);
      if (tier !== 'normal') enemy.nameColor = tier === 'guardian' && reg.ascendant && D.DA_ASCENDANT ? D.DA_ASCENDANT.color : t.color;
      labels.unshift(t.label);
    } else tier = null;
    const abilityIds = (Array.isArray(c.abilities) ? c.abilities : own.abilityIds || []).filter((id) => D.DA_BOSS_ABILITIES[id]);
    if (abilityIds.length) {
      spec = mergeSpecs(spec, { abilities: abilityIds.map((id) => D.DA_BOSS_ABILITIES[id]) });
      abilityIds.forEach((id) => { const a = D.DA_BOSS_ABILITIES[id]; badges.push({ id: 'ability:' + id, title: a.label, body: a.description }); labels.push(a.label); });
    }
    spec.label = labels.filter(Boolean).join(' · ') || 'Custom enemy';
    spec.badges = badges;
    spec.intro = badges.map((b) => `◆ ${b.title}: ${b.body}`);
    return { depth: d, regionIndex: own.regionIndex, tier, traitId: traitId || null, abilityIds, enemy, spec, custom: true };
  }
  // The pieces a Custom enemy can be made of, for the optimizer's page.
  function encounterOptions() {
    const D = M.daRegions;
    return {
      themes: allThemes().map((t) => ({ id: t.id, name: t.name, color: t.color, icon: t.icon, rule: t.modifier ? t.modifier.label : '' })),
      traits: Object.entries(D.DA_ENEMY_TRAITS || {}).map(([id, t]) => ({ id, name: t.name, color: t.color, text: t.description })),
      tiers: Object.entries(D.DA_GATEKEEPER_TIERS || {}).map(([id, t]) => ({ id, name: t.label, every: t.every })),
      abilities: Object.values(D.DA_BOSS_ABILITIES || {}).map((a) => ({ id: a.id, name: a.label, text: a.description })),
      bossTraits: (M.bossTraits && M.bossTraits.BOSS_TRAITS || []).map((t) => ({ id: t.id, name: t.name, text: t.blurb, color: t.color })),
    };
  }
  // The first boss depth (every 100) from depth on with that boss trait
  // (an 85% resist), or null.
  function bossDepthWith(depth, id) {
    const B = M.bossTraits; if (!B) return null;
    const from = Math.max(Math.ceil(Math.max(1, num(depth) || 1) / 100) * 100, Math.ceil((B.BOSS_TRAIT_MIN_DEPTH || 100) / 100) * 100);
    for (let i = 0; i < 400; i++) { const d = from + 100 * i; const t = B.getBossTraitForDepth(d); if (t && t.id === id) return d; }
    return null;
  }

  const seed = () => (Math.random() * 2 ** 32) >>> 0;
  const clampRounds = (r) => ([3, 6, 10, 20].includes(Number(r)) ? Number(r) : 10);

  function runDummyOnce(eq, activePet, depth, rounds) {
    const lo = loadoutFor(eq, activePet);
    const weapon = eq.weapon ? eq.weapon.name : 'Your Strikes';
    // Fresh loadout every fight: the game's Spell Surge writes into
    // loadout.build.spellPower and never reverts it, so re-using a cached
    // loadout (as the in-game Loadout Test panel does) inflates every
    // following test. We intentionally do NOT reproduce that bug.
    return M.bench.runBuildBenchmarkCombat(structuredClone(lo), depth, weapon, rounds, 'Loadout Test');
  }

  function normalizePvp(eq) {
    return M.arenaV2.normalizeEquipmentForArenaV2(eq);
  }
  function gearDepthOf(eq) {
    try { return M.loadout.getEquippedGearDepth(eq); } catch (e) { return null; }
  }

  // ---- public API ----
  function fight(req) {
    const warnings = [];
    const eq = atItemDepth(buildEquipment(req.slots, warnings), req.mode === 'depth' ? req.itemDepth : 0);
    if (!Object.keys(eq).length) return { error: 'No items equipped.' };
    const petRes = buildPet(req.pet, eq, warnings);
    const gearDepth = M.loadout.getEquippedGearDepth(eq);
    const depth = Math.max(1, Math.floor(num(req.depth) || gearDepth || 1));
    const base = { warnings, pet: petRes.info, mythic: mythicName(eq), summary: statsSummary(eq), mode: req.mode };
    if (req.mode === 'depth') base.region = regionInfo(Math.max(1, Math.floor(num(req.depth) || gearDepth || 1)), req.custom || undefined);

    if (req.mode === 'depth') {
      const { out: r, snaps } = withRoundSnapshots(() => M.dungeon.runDungeonCombatSim({
        combatVersion: COMBAT_VERSION, selectedDepth: depth, peakDepth: Math.max(depth, Math.floor(num(req.peakDepth)) || 0),
        claimedBossDepths: [], equipment: eq, activePet: petRes.activePet, seed: seed(), generateLoot: false,
        adventure: req.custom ? Object.assign(depthAdventure(eq, depth), { encounter: customEncounter(depth, req.custom) }) : depthAdventure(eq, depth),
      }));
      return shapeCombat(r.combatResult, Object.assign(base, { depth, __snaps: snaps }));
    }
    if (req.mode === 'pvp') {
      const oppWarnings = [];
      const oppEq = buildEquipment((req.opponent || {}).slots, oppWarnings);
      if (!Object.keys(oppEq).length) return { error: 'Opponent build has no equipped items.' };
      const oppPet = buildPet((req.opponent || {}).pet, oppEq, oppWarnings);
      // Arena V2 always fights with gear rescaled to depth 10000 - the
      // game does this with normalizeEquipmentForArenaV2() when a loadout
      // is copied to the arena. Items already at 10000 are unchanged.
      const attEq = normalizePvp(eq);
      const defEq = normalizePvp(oppEq);
      base.summary = statsSummary(attEq, M.arenaV2.ARENA_V2_RESIST_CAP || 90);
      base.normalized = { player: gearDepthOf(eq), opponent: gearDepthOf(oppEq), target: M.arenaV2.ARENA_V2_DEPTH || 10000 };
      const { out: r, snaps } = withRoundSnapshots(() => M.arena.runArenaCombatSim({
        combatVersion: COMBAT_VERSION, seed: seed(),
        attackerEquipment: attEq, defenderEquipment: defEq,
        defenderName: (req.opponent || {}).name || 'Opponent',
        attackerActivePet: petRes.activePet, defenderActivePet: oppPet.activePet,
      }));
      warnings.push(...oppWarnings.map((w) => 'Opponent: ' + w));
      return shapeCombat(r.combatResult, Object.assign(base, { __snaps: snaps }));
    }
    // dummy (default)
    const rounds = clampRounds(req.rounds);
    const { out: c, snaps } = withRoundSnapshots(() => runDummyOnce(eq, petRes.activePet, depth, rounds));
    return shapeCombat(c, Object.assign(base, { depth, __snaps: snaps }));
  }

  // Many PvP fights between two fixed builds, outcome only (no log, no
  // snapshots) - for the local optimizer (tools/optimizer). Both sides are
  // normalized for Arena V2 once, like fight() does per fight.
  // Sums of the per-fight numbers the optimizer's analysis shows: damage
  // and healing by source, item contributions, damage taken, barrier.
  function newDetail() {
    return { fights: 0, rounds: 0, damageDealt: 0, damageTaken: 0, totalHealing: 0, totalBarrier: 0, damage: {}, healing: {}, contributors: {} };
  }
  function addDetail(d, c) {
    d.fights++; d.rounds += c.rounds || 0;
    d.damageDealt += c.damageDealt || 0; d.damageTaken += c.damageTaken || 0;
    d.totalHealing += c.totalHealing || 0; d.totalBarrier += c.totalBarrier || 0;
    for (const [k, v] of Object.entries(c.damageBreakdown || {})) if (k !== 'legendary') d.damage[k] = (d.damage[k] || 0) + (v || 0);
    for (const [k, v] of Object.entries(c.healingBreakdown || {})) d.healing[k] = (d.healing[k] || 0) + (v || 0);
    for (const x of c.contributors || []) {
      const key = x.itemName + ' · ' + x.label;
      d.contributors[key] = (d.contributors[key] || 0) + (x.amount || 0);
    }
  }

  function pvpBatch(req) {
    const w = [];
    const attRaw = buildEquipment(req.slots, w);
    const defRaw = buildEquipment((req.opponent || {}).slots, w);
    if (!Object.keys(attRaw).length || !Object.keys(defRaw).length) return { error: 'Both builds need equipped items.' };
    // Pets first: buildPet adds the carried item to the equipment, which
    // must be normalized with the rest.
    const attPet = buildPet(req.pet, attRaw, w).activePet;
    const defPet = buildPet((req.opponent || {}).pet, defRaw, w).activePet;
    const attEq = normalizePvp(attRaw), defEq = normalizePvp(defRaw);
    const n = Math.max(1, Math.min(500, Math.floor(num(req.n) || 20)));
    // margin: own HP share left minus the opponent's (-1..1), a smooth
    // score next to the win count.
    let wins = 0, rounds = 0, margin = 0;
    // pace: log of (damage dealt as a share of their health) over (damage
    // taken as a share of own), a fight - a score that still tells builds
    // apart when every fight is lost at their full health.
    let pace = 0, dealt = 0, taken = 0;
    const detail = req.detail ? newDetail() : null;
    // swap: the opponent attacks (the fight seen from their side), so the
    // detail's damage by type is what this build takes. wins / margin stay
    // this build's.
    const swap = !!req.swap;
    if (detail) { detail.hpLeft = 0; detail.lossRounds = 0; detail.losses = 0; detail.maxHp = 0; }
    for (let i = 0; i < n; i++) {
      const r = M.arena.runArenaCombatSim({
        combatVersion: COMBAT_VERSION, seed: req.seed0 != null ? ((num(req.seed0) + i) >>> 0) : seed(),
        attackerEquipment: swap ? defEq : attEq, defenderEquipment: swap ? attEq : defEq, defenderName: 'Opponent',
        attackerActivePet: swap ? defPet : attPet, defenderActivePet: swap ? attPet : defPet,
      });
      const c = r.combatResult || {};
      if (detail) addDetail(detail, c);
      const won = swap ? !c.victory : !!c.victory;
      if (won) wins++;
      rounds += c.rounds || 0;
      const myHp = swap ? c.enemyFinalHp : c.playerFinalHp, myMax = swap ? c.enemyMaxHp : c.playerMaxHp;
      const thHp = swap ? c.playerFinalHp : c.enemyFinalHp, thMax = swap ? c.playerMaxHp : c.enemyMaxHp;
      const mine = myMax ? Math.max(0, myHp || 0) / myMax : 0;
      const theirs = thMax ? Math.max(0, thHp || 0) / thMax : 0;
      margin += mine - theirs;
      {
        const dd = (swap ? c.damageTaken : c.damageDealt) || 0, dt = (swap ? c.damageDealt : c.damageTaken) || 0;
        const a = thMax ? dd / thMax : 0, b = myMax ? dt / myMax : 0;
        dealt += a; taken += b; pace += Math.log((a + 0.05) / (b + 0.05));
      }
      if (detail) {
        detail.hpLeft += mine; detail.maxHp += myMax || 0;
        if (!won) { detail.losses++; detail.lossRounds += c.rounds || 0; }
      }
    }
    return { n, wins, winRate: wins / n, avgRounds: rounds / n, avgMargin: margin / n, avgPace: pace / n, avgDealt: dealt / n, avgTaken: taken / n, detail, warnings: w };
  }

  // n fights at one depth (the Depth fight mode) for batch callers:
  // wins, rounds and the same HP-share margin as pvpBatch. maxRounds: a
  // win counts only if the monster dies within that many rounds (a slower
  // win scores a small negative margin, worse the slower it is).
  // itemDepth: every item rescaled to that depth first, as if it had
  // dropped there (the game's normalizeItemToDepth - what Arena V2 does
  // to depth 10,000: flat stats by the loot budget, percents by
  // 1 + 0.15·log10); rolls and quality are kept.
  function atItemDepth(eq, itemDepth) {
    const d = Math.floor(num(itemDepth) || 0);
    if (!(d > 0)) return eq;
    const out = {};
    for (const [k, it] of Object.entries(eq)) out[k] = it ? M.arenaV2.normalizeItemToDepth(it, d) : it;
    return out;
  }
  function depthBatch(req) {
    const w = [];
    const eq = atItemDepth(buildEquipment(req.slots, w), req.itemDepth);
    if (!Object.keys(eq).length) return { error: 'No items equipped.' };
    const pet = buildPet(req.pet, eq, w).activePet;
    const depth = Math.max(1, Math.floor(num(req.depth) || 1));
    // depths: fight i is at depths[i % length] (e.g. a run of Depth
    // bosses, every 100 depths, each with its trait); byDepth sums each.
    const depths = Array.isArray(req.depths) && req.depths.length ? req.depths.map((d) => Math.max(1, Math.floor(num(d) || 1))) : null;
    // scenarios: fight i is scenarios[i % length] - { depth, custom } (the
    // optimizer's Custom enemy combinations); byScen sums each.
    const scen = Array.isArray(req.scenarios) && req.scenarios.length ? req.scenarios.map((x) => ({ depth: Math.max(1, Math.floor(num(x.depth) || 1)), custom: x.custom || null })) : null;
    const byScen = scen ? scen.map(() => ({ n: 0, wins: 0, winRounds: 0, hpLeft: 0 })) : null;
    const byDepth = depths && !scen ? {} : null;
    const n = Math.max(1, Math.min(500, Math.floor(num(req.n) || 20)));
    const maxR = Math.max(0, Math.floor(num(req.maxRounds) || 0));
    // winFrac: kill time in rounds with the last round counted by the share
    // of its damage the kill needed (2 rounds, half of round 2 needed ->
    // 1.5), so more damage scores better even when the round count is the
    // same (enemyHpAtStartOfFinalRound; damageDealt includes overkill).
    let wins = 0, rounds = 0, winRounds = 0, winFrac = 0, margin = 0, slowWins = 0, lines = 0;
    const detail = req.detail ? newDetail() : null;
    if (detail) { detail.hpLeft = 0; detail.lossRounds = 0; detail.losses = 0; }
    // (one kit, so its tax depth once; each depth's encounter once)
    const kit = M.statLevel.kitStatLevel(eq);
    const adventures = new Map();
    for (let i = 0; i < n; i++) {
      const si = scen ? ((req.seed0 != null ? num(req.seed0) : 0) + i) % scen.length : -1;
      const d = scen ? scen[si].depth : depths ? depths[((req.seed0 != null ? num(req.seed0) : 0) + i) % depths.length] : depth;
      const cu = scen ? scen[si].custom : req.custom;
      const ak = scen ? 's' + si : d;
      if (!adventures.has(ak)) adventures.set(ak, cu ? Object.assign(depthAdventure(eq, d, kit), { encounter: customEncounter(d, cu) }) : depthAdventure(eq, d, kit));
      logState.lines = 0;
      const c = M.dungeon.runDungeonCombatSim({
        combatVersion: COMBAT_VERSION, selectedDepth: d, peakDepth: d, claimedBossDepths: [],
        equipment: eq, activePet: pet, seed: req.seed0 != null ? ((num(req.seed0) + i) >>> 0) : seed(), generateLoot: false,
        adventure: adventures.get(ak),
      }).combatResult || {};
      if (detail) {
        addDetail(detail, c);
        detail.hpLeft += c.playerMaxHp ? Math.max(0, c.playerFinalHp || 0) / c.playerMaxHp : 0;
        if (!c.victory) { detail.losses++; detail.lossRounds += c.rounds || 0; }
      }
      const r = c.rounds || 0;
      rounds += r;
      lines += logState.lines;
      if (byScen) {
        const b = byScen[si];
        b.n++; b.hpLeft += c.playerMaxHp ? Math.max(0, c.playerFinalHp || 0) / c.playerMaxHp : 0;
        if (c.victory && !(maxR && r > maxR)) { b.wins++; b.winRounds += r; }
      }
      if (byDepth) {
        // (the trait's colour and line as the game shows them)
        let tr = null;
        try { tr = c.enemyIsBoss && M.bossTraits ? M.bossTraits.getBossTraitForDepth(d) : null; } catch (e) { tr = null; }
        const b = byDepth[d] || (byDepth[d] = { n: 0, wins: 0, winRounds: 0, hpLeft: 0, boss: !!c.enemyIsBoss, trait: c.enemyBossTraitName || null, color: tr ? tr.color || null : null, blurb: tr ? tr.blurb || null : null });
        b.n++; b.hpLeft += c.playerMaxHp ? Math.max(0, c.playerFinalHp || 0) / c.playerMaxHp : 0;
        if (c.victory && !(maxR && r > maxR)) { b.wins++; b.winRounds += r; }
      }
      if (c.victory && maxR && r > maxR) { slowWins++; margin -= Math.min(1, (r - maxR) / maxR); continue; }
      if (c.victory) {
        wins++; winRounds += r;
        const hpStart = num(c.enemyHpAtStartOfFinalRound), maxHp = num(c.enemyMaxHp), dealt = num(c.damageDealt);
        const last = dealt - Math.max(0, maxHp - hpStart);
        winFrac += hpStart > 0 && last > 0 ? Math.max(0, r - 1) + Math.min(1, hpStart / last) : r;
      }
      const mine = c.playerMaxHp ? Math.max(0, c.playerFinalHp || 0) / c.playerMaxHp : 0;
      const theirs = c.enemyMaxHp ? Math.min(1, Math.max(0, c.enemyFinalHp || 0) / c.enemyMaxHp) : 0;
      margin += mine - theirs;
    }
    // (lines: log lines of all the fights, counted only by an engine with
    // no log - fastLog 'none'; 0 otherwise)
    return { n, wins, slowWins, rounds, winRounds, winFrac, margin, lines, maxRounds: maxR || null, byDepth, byScen, detail, warnings: w };
  }

  // Hunt boss (runHuntBossCombatSim): an invulnerable dummy with no
  // attack, HUNT_BOSS_ROUNDS (10) rounds at depth 1, no pet; the event can
  // multiply Poison / Burn damage (huntConfig.modifiers poison_damage /
  // burn_damage). Score = damage dealt. For the optimizer's Hunt mode.
  function huntBatch(req) {
    const w = [];
    const eq = buildEquipment(req.slots, w);
    if (!Object.keys(eq).length) return { error: 'No items equipped.' };
    const n = Math.max(1, Math.min(500, Math.floor(num(req.n) || 10)));
    const mods = [];
    if (num(req.poisonMult) > 0 && num(req.poisonMult) !== 1) mods.push({ id: 'poison_damage', mult: num(req.poisonMult) });
    if (num(req.burnMult) > 0 && num(req.burnMult) !== 1) mods.push({ id: 'burn_damage', mult: num(req.burnMult) });
    const huntConfig = mods.length ? { modifiers: mods } : null;
    let total = 0, sq = 0;
    const detail = req.detail ? newDetail() : null;
    // perRound: each run's damage round by round.
    const rounds = req.perRound ? [] : null;
    for (let i = 0; i < n; i++) {
      if (rounds) roundState.marks = [];
      let r;
      try {
        r = M.dungeon.runHuntBossCombatSim({
          combatVersion: COMBAT_VERSION, seed: req.seed0 != null ? ((num(req.seed0) + i) >>> 0) : seed(), equipment: eq, huntConfig,
        }) || {};
      } finally { var marks = roundState.marks; roundState.marks = null; }
      const d = num(r.damageDealt);
      total += d; sq += d * d;
      if (rounds) { marks.push(d); rounds.push(marks.slice(1).map((v, k) => v - marks[k])); }
      if (detail && r.combatResult) addDetail(detail, r.combatResult);
    }
    return { n, total, sq, detail, rounds, warnings: w };
  }

  function dpr(req) {
    const warnings = [];
    const eq = buildEquipment(req.slots, warnings);
    if (!Object.keys(eq).length) return { error: 'No items equipped.' };
    const petRes = buildPet(req.pet, eq, warnings);
    const gearDepth = M.loadout.getEquippedGearDepth(eq);
    const depth = Math.max(1, Math.floor(num(req.depth) || gearDepth || 1));
    const rounds = clampRounds(req.rounds);
    const runs = Math.max(1, Math.min(200, Math.floor(num(req.runs) || 100)));
    const totals = [];
    const sum = { damage: 0, healing: 0, barrier: 0, taken: 0 };
    const byType = {}, heal = {}, leg = {}, contrib = {}, tele = {};
    let identity = null;
    for (let i = 0; i < runs; i++) {
      const c = runDummyOnce(eq, petRes.activePet, depth, rounds);
      identity = identity || c.playerBuildIdentity;
      totals.push(c.damageDealt);
      sum.damage += c.damageDealt; sum.healing += c.totalHealing || 0; sum.barrier += c.totalBarrier || 0; sum.taken += c.damageTaken || 0;
      for (const [k, v] of Object.entries(c.damageBreakdown || {})) byType[k] = (byType[k] || 0) + v;
      for (const [k, v] of Object.entries(c.healingBreakdown || {})) heal[k] = (heal[k] || 0) + v;
      for (const [k, v] of Object.entries(c.legendaryDamageByEffect || {})) leg[k] = (leg[k] || 0) + v;
      for (const x of c.contributors || []) {
        const key = x.itemName + '\u0000' + x.label;
        contrib[key] = (contrib[key] || 0) + x.amount;
      }
      for (const [k, v] of Object.entries(c.telemetryStats || {})) tele[k] = (tele[k] || 0) + v;
    }
    const avg = (v) => Math.round(v / runs);
    totals.sort((a, b) => a - b);
    const q = (p) => totals[Math.min(runs - 1, Math.floor(p * runs))];
    const fake = {
      victory: true, rounds, maxRounds: rounds, depth, playerBuildIdentity: identity,
      damageDealt: avg(sum.damage), totalHealing: avg(sum.healing), totalBarrier: avg(sum.barrier), damageTaken: avg(sum.taken),
      damageBreakdown: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, avg(v)])),
      healingBreakdown: Object.fromEntries(Object.entries(heal).map(([k, v]) => [k, avg(v)])),
      legendaryDamageByEffect: Object.fromEntries(Object.entries(leg).map(([k, v]) => [k, avg(v)])),
      contributors: Object.entries(contrib).map(([k, v]) => { const [itemName, label] = k.split('\u0000'); return { itemName, label, amount: avg(v) }; }),
      telemetryStats: tele, // totals across all runs
      enemyName: 'Boss Puppet', log: [],
    };
    return shapeCombat(fake, {
      warnings, pet: petRes.info, mythic: mythicName(eq), summary: statsSummary(eq), mode: 'dpr', depth,
      dpr: { runs, rounds, mean: avg(sum.damage), p10: q(0.1), p50: q(0.5), p90: q(0.9), min: totals[0], max: totals[runs - 1] },
    });
  }

  // ---- Dungeons (Season 1) ----
  // A party of 3 Dungeon kits (front / mid / back) runs every chamber of
  // a dungeon with the game's own code: runDungeonEncounterSim per
  // chamber, HP carried over, applyDungeonCheckpoint after each boss
  // (50% heal, fallen kits revive at 25%), a wipe ends the run. Kits are
  // normalized like the game does (Depth 10k, old pre-season gear at 70%,
  // quality power from the kit's average quality).
  const DG = {
    runeNames: { shared_healing: 'Heal Spread', warding: 'Warding', aegis: 'Aegis', cleave: 'Cleave', bloodlust: 'Bloodlust', executioner: 'Executioner', momentum: 'Momentum', bulwark: 'Bulwark', taunt: 'Taunt', last_stand: 'Last Stand' },
    runeTexts: {
      shared_healing: '{{value}}% of the healing this kit receives is spread to its allies.',
      warding: 'At fight start and every 3 rounds, all allies gain a Barrier of {{value}}% max HP.',
      aegis: 'Enemy abilities deal {{value}}% less damage to your whole party while this kit lives.',
      cleave: 'Auto attacks splash {{value}}% of their damage onto the other enemies.',
      bloodlust: '+{{value}}% damage dealt.',
      executioner: '+{{value}}% damage against enemies below {{threshold}}% HP.',
      momentum: "This kit's attacks deal +{{value}}% damage for every round the fight has lasted (up to {{rounds}} rounds).",
      last_stand: 'Once per fight, a killing blow leaves this kit at 1 HP with a Barrier of {{value}}% max HP.',
      bulwark: 'Front-lane attacks deal {{value}}% less damage to this kit.',
      taunt: 'Enemy single-target abilities hit this kit instead and deal {{value}}% less to it. Basic attacks still hit your front fighter. Tip: put the taunter in the back.',
    },
    typeLabels: { trash: 'TRASH PACK', elite: 'ELITE PACK', boss: 'BOSS', final_boss: 'FINAL BOSS' },
  };
  const pctTxt = (v) => String(Math.round(v * 1000) / 10);
  function runeInfo(id, level) {
    const r = M.dgRunes.getDungeonRune(id);
    if (!r) return null;
    const lvl = M.dgRunes.clampDungeonRuneLevel(level);
    const value = M.dgRunes.dungeonRuneValue(id, lvl);
    const text = (DG.runeTexts[id] || '').replace('{{value}}', pctTxt(value)).replace('{{threshold}}', pctTxt(M.dgRunes.DUNGEONS_EXECUTIONER_HP_PCT)).replace('{{rounds}}', String(M.dgRunes.DUNGEONS_MOMENTUM_MAX_ROUNDS || 8));
    return { id, name: DG.runeNames[id] || id, role: r.role, color: r.color, glyph: r.glyph, level: lvl, value, text };
  }

  // A dungeon the game keeps internal (not out for players: Emberforge
  // in 1.0.10.21 and 1.0.10.35).
  function internalDungeon(id) {
    const internal = M.dgDefs.INTERNAL_ONLY_DUNGEON_IDS;
    return !!(internal && (typeof internal.has === 'function' ? internal.has(id) : internal[id]));
  }
  function dungeonMeta() {
    const C = M.dgConst;
    // Every dungeon of the bundle out for players; an internal one stays
    // hidden until it is out.
    const isInternal = internalDungeon;
    const defs = (M.dgDefs.listDungeonDefs ? M.dgDefs.listDungeonDefs() : [M.dgDefs.getDungeonDef(M.dgDefs.SUNKEN_CRYPT_ID)]).filter((d) => d && !isInternal(d.id));
    return {
      dungeons: defs.map((def) => {
        // (its foes: those of its chambers and any they call in)
        const enemyIds = new Set();
        def.encounters.forEach((e) => (e.enemies || []).forEach((x) => {
          enemyIds.add(x.templateId);
          (x.abilityIds || []).forEach((a) => { const ab = Object.values(M.dgAbilities.DUNGEON_ABILITIES).find((v) => v && v.id === a); if (ab && ab.summon) enemyIds.add(ab.summon.templateId); });
        }));
        return {
          id: def.id, name: def.name, description: def.description, baselineDepth: def.baselineDepth,
          enemyIds: [...enemyIds],
          encounters: def.encounters.map((e) => ({ id: e.id, type: e.type, label: DG.typeLabels[e.type] || e.type, glyph: M.dgDefs.encounterProgressGlyph(e.type), checkpointAfter: !!e.checkpointAfter })),
        };
      }),
      runes: M.dgRunes.DUNGEON_RUNE_IDS.map((id) => Object.assign(runeInfo(id, 1), {
        valueAtMin: M.dgRunes.getDungeonRune(id).valueAtMin, valueAtMax: M.dgRunes.getDungeonRune(id).valueAtMax,
      })),
      runeMaxLevel: M.dgRunes.DUNGEON_RUNE_MAX_LEVEL,
      abilities: M.dgAbilities.DUNGEON_ABILITIES,
      enemies: M.dgTemplates.DUNGEON_ENEMY_TEMPLATES,
      checkpointHealPct: C.DUNGEONS_CHECKPOINT_HEAL_PCT, checkpointRevivePct: C.DUNGEONS_CHECKPOINT_REVIVE_PCT,
      levelHpMult: C.getDungeonHpMultiplier(2) / C.getDungeonHpMultiplier(1),
      levelDamageMult: C.getDungeonDamageMultiplier(2) / C.getDungeonDamageMultiplier(1),
      playback: M.dgPlayback.DUNGEONS_PLAYBACK,
    };
  }

  // Playback delay of every log line at 1× speed (the game's
  // getDungeonsPlaybackDelay reads DUNGEONS_PLAYBACK.speedMultiplier;
  // the browser divides by the speed the user picks).
  function dungeonDelays(log) {
    const cfg = M.dgPlayback.DUNGEONS_PLAYBACK;
    const speed = cfg.speedMultiplier;
    cfg.speedMultiplier = 1;
    try { return log.map((l, i) => { try { return M.dgPlayback.getDungeonsPlaybackDelay(log, i); } catch (e) { return cfg.lineDelayMs; } }); }
    finally { cfg.speedMultiplier = speed; }
  }

  // One encounter log -> lines for the browser. The game puts a full
  // fighters snapshot on most lines; only the changes are sent
  // (f: { fighterId: [health, barrier, dead] }).
  function shapeDungeonLog(log) {
    const delays = dungeonDelays(log);
    const last = {};
    return log.map((l, i) => {
      const text = String(l.text || '');
      let style = null;
      if (/barrier/i.test(text)) style = 'barrier';
      else if (l.visual && l.visual.style && l.visual.style !== 'normal') style = l.visual.style;
      else style = inferStyleFromText(text);
      const o = { type: l.type, text, style, d: delays[i] };
      if (l.round) o.round = l.round;
      if (l.visual) o.v = { kind: l.visual.kind, amount: l.visual.amount, targetId: l.visual.targetId, sourceId: l.visual.sourceId, style: l.visual.style };
      if (l.ability) o.ability = { id: l.ability.id, title: l.ability.title, body: l.ability.body, pause: !!l.ability.pause, mode: l.ability.mode };
      if (Array.isArray(l.fighters)) {
        const f = {};
        for (const x of l.fighters) {
          const v = [Math.max(0, Math.round(x.health || 0)), Math.round(x.barrier || 0), x.dead ? 1 : 0];
          const k = v.join(',');
          if (last[x.id] !== k) { f[x.id] = v; last[x.id] = k; }
        }
        if (Object.keys(f).length) o.f = f;
      }
      return o;
    });
  }

  function partyAvgHpPct(state) {
    if (!state.length) return 0;
    const sum = state.reduce((a, m) => a + (m.dead ? 0 : Math.max(0, Math.min(1, m.health / Math.max(1, m.maxHealth)))), 0);
    return Math.round((sum / state.length) * 1000) / 10;
  }

  function dungeon(req) {
    const warnings = [];
    const kitsIn = Array.isArray(req.kits) ? req.kits.slice(0, 3) : [];
    if (kitsIn.length !== 3) return { error: 'Pick 3 Dungeon kits (front, mid, back).' };
    const def = M.dgDefs.getDungeonDef(req.dungeonId || M.dgDefs.SUNKEN_CRYPT_ID);
    // (a dungeon the game keeps internal runs only when asked for -
    // the optimizer; the site never offers it)
    if (!def || (internalDungeon(def.id) && !req.allowInternal)) return { error: 'Unknown dungeon.' };
    const level = Math.max(1, Math.min(999, Math.floor(num(req.dungeonLevel)) || 1));
    const usedRunes = new Set();
    const base = [];
    const kits = [];
    for (let i = 0; i < 3; i++) {
      const k = kitsIn[i] || {};
      const kw = [];
      const eq = buildEquipment(k.slots, kw);
      const kitName = String(k.name || `Kit ${i + 1}`).slice(0, 40);
      if (!Object.keys(eq).length) return { error: `${kitName} has no equipped items.` };
      const petRes = buildPet(k.pet, eq, kw);
      const eqN = normalizePvp(eq);
      const runeId = k.rune && M.dgRunes.normalizeDungeonRuneId ? M.dgRunes.normalizeDungeonRuneId(k.rune) : null;
      const rune = runeId ? runeInfo(runeId, k.runeLevel) : null;
      if (rune && usedRunes.has(rune.id)) kw.push(`Rune ${rune.name} is already used by another kit.`);
      if (rune) usedRunes.add(rune.id);
      warnings.push(...kw.map((w) => `${kitName}: ${w}`));
      const avgQualityPct = M.arenaV2.averageEquipmentQualityPct(eqN);
      base.push({
        slotIndex: i, partyIndex: i, name: kitName,
        loadout: loadoutFor(eqN, petRes.activePet), avgQualityPct,
        runes: rune ? [rune.id] : [], runeLevels: rune ? { [rune.id]: rune.level } : {},
      });
      kits.push({ slotIndex: i, name: kitName, lane: ['FRONT', 'MID', 'BACK'][i], rune, pet: petRes.info, mythic: mythicName(eq), avgQualityPct, gearDepth: gearDepthOf(eq) });
    }
    // Full-health party. fullHealthPartyFromLoadouts leaves out the
    // quality power that buildPartyFighter applies (dungeonKitMaxHealth),
    // so the fight clamps it down on the first chamber - start from the
    // fighter's real max HP right away so the bars agree.
    const partyMult = M.dgPower.getDungeonPartyPowerMultiplier(base.map((b) => b.loadout.stats.health));
    let state = M.dgRun.fullHealthPartyFromLoadouts(base).map((m, i) => {
      const maxHealth = M.dgPower.dungeonKitMaxHealth(base[i].loadout.stats.health, partyMult, base[i].avgQualityPct);
      return { slotIndex: m.slotIndex, health: maxHealth, maxHealth, dead: false };
    });
    kits.forEach((k, i) => { k.maxHealth = state[i].maxHealth; });
    const runSeed = req.seed != null ? (num(req.seed) >>> 0) : seed();
    const encounters = [];
    let cleared = true;
    // (lean runs) party Health % at each checkpoint reached, before its heal
    const cpHp = [];
    for (let i = 0; i < def.encounters.length; i++) {
      const before = state.map((m) => Object.assign({}, m));
      const party = base.map((b) => Object.assign({}, b, state.find((s) => s.slotIndex === b.slotIndex)));
      const r = M.dgRun.runDungeonEncounterSim({ dungeonId: def.id, encounterIndex: i, dungeonLevel: level, seed: (runSeed + i * 7919) >>> 0, party });
      if (!r || !r.ok) return { error: 'Encounter failed to run.' };
      const res = r.result;
      if (req.lean) {
        state = M.dgRun.partyStateFromCombat(res.partyFinal).members.map((m) => ({ slotIndex: m.slotIndex, health: m.health, maxHealth: m.maxHealth, dead: !!m.dead }));
        encounters.push({ index: i, type: r.encounterType, victory: !!res.victory, rounds: res.rounds, totals: { damage: res.damageDealt || 0, taken: res.damageTaken || 0, healing: res.totalHealing || 0 } });
        if (r.checkpointAfter) cpHp.push(partyAvgHpPct(state));
        if (r.checkpointAfter) state = M.dgRun.applyDungeonCheckpoint(state).map((m) => ({ slotIndex: m.slotIndex, health: m.health, maxHealth: m.maxHealth, dead: !!m.dead }));
        if (!res.victory) {
          // How far the lost chamber got: the share of the enemies' Health
          // taken off (enemiesFinal: every foe of the chamber, those called
          // in during it too - Emberforge's Call the Line; the same as from
          // the log's fighter snapshots, checked on 27 lost chambers).
          const foes = res.enemiesFinal || [];
          const max = foes.reduce((a, x) => a + (x.maxHealth || 0), 0);
          const left = foes.reduce((a, x) => a + (x.dead ? 0 : Math.max(0, x.health || 0)), 0);
          encounters[encounters.length - 1].progress = max > 0 ? Math.max(0, Math.min(1, 1 - left / max)) : 0;
          cleared = false; break;
        }
        continue;
      }
      const firstSnap = (res.log || []).findIndex((l) => Array.isArray(l.fighters));
      // Every fighter of the chamber: those of its start, then any called
      // in later (summoned: the page shows their bar from their first line).
      const fighters = [];
      const seenF = new Set();
      (res.log || []).forEach((l, li) => {
        if (!Array.isArray(l.fighters)) return;
        for (const x of l.fighters) {
          if (seenF.has(x.id)) continue;
          seenF.add(x.id);
          fighters.push({ id: x.id, name: x.name, side: x.side, laneIndex: x.laneIndex, maxHealth: x.maxHealth, abilityIds: x.abilityIds || [], summoned: fighters.length > 0 && li > firstSnap ? true : undefined });
        }
      });
      const enemiesDef = M.dgEnemies.buildDungeonEncounterEnemies(def.encounters[i], level, def.baselineDepth);
      fighters.forEach((f) => {
        if (f.side !== 'enemy') return;
        const d = enemiesDef.find((x) => x.name === f.name);
        if (d) { f.templateId = d.templateId; f.role = d.role; f.element = d.element; const t = M.dgTemplates.DUNGEON_ENEMY_TEMPLATES[d.templateId]; if (t && t.nameColor) f.nameColor = t.nameColor; }
        else {
          // (a foe called in: its template by name)
          const e = Object.entries(M.dgTemplates.DUNGEON_ENEMY_TEMPLATES).find(([, t]) => t && f.name && String(f.name).startsWith(t.name));
          if (e) { f.templateId = e[0]; f.role = e[1].role; f.element = e[1].element; if (e[1].nameColor) f.nameColor = e[1].nameColor; }
        }
      });
      state = M.dgRun.partyStateFromCombat(res.partyFinal).members.map((m) => ({ slotIndex: m.slotIndex, health: m.health, maxHealth: m.maxHealth, dead: !!m.dead }));
      const enc = {
        index: i, id: r.encounterId, type: r.encounterType, label: DG.typeLabels[r.encounterType] || r.encounterType,
        victory: !!res.victory, rounds: res.rounds, maxRounds: res.maxRounds, isFinal: !!r.isFinal,
        checkpointAfter: !!r.checkpointAfter, labels: res.partyBuildLabels || [],
        totals: { damage: res.damageDealt || 0, taken: res.damageTaken || 0, healing: res.totalHealing || 0 },
        fighters, before, after: state.map((m) => Object.assign({}, m)), lines: shapeDungeonLog(res.log || []),
      };
      if (r.checkpointAfter) {
        const healed = M.dgRun.applyDungeonCheckpoint(state);
        enc.checkpoint = state.map((m, j) => ({ slotIndex: m.slotIndex, before: m.health, after: healed[j].health, maxHealth: m.maxHealth, wasDead: !!m.dead }));
        state = healed.map((m) => ({ slotIndex: m.slotIndex, health: m.health, maxHealth: m.maxHealth, dead: !!m.dead }));
      }
      encounters.push(enc);
      if (!res.victory) { cleared = false; break; }
    }
    return {
      mode: 'dungeon', combatVersion: COMBAT_VERSION, dungeonsCombatVersion: M.dgConst.DUNGEONS_COMBAT_VERSION,
      dungeon: { id: def.id, name: def.name, level, encounterCount: def.encounters.length },
      kits, encounters, warnings, seed: runSeed,
      result: {
        cleared, encountersCleared: encounters.filter((e) => e.victory).length,
        // + the lost chamber's share of enemy Health taken off (lean runs)
        progress: encounters.filter((e) => e.victory).length + ((encounters.find((e) => !e.victory) || {}).progress || 0),
        avgHpPct: partyAvgHpPct(state), final: state,
        // mean party Health % at the checkpoints (after each boss, before the
        // heal), a checkpoint not reached counting 0 (lean runs)
        checkpointHpPct: req.lean ? cpHp.reduce((a, x) => a + x, 0) / Math.max(1, def.encounters.filter((e) => e.checkpointAfter).length) : undefined,
        labels: (encounters[0] && encounters[0].labels) || [],
      },
    };
  }

  // Many Sunken Crypt runs of one party (the optimizer's Dungeons mode):
  // fight i uses seed seed0 + i. Needs the combat log on (createEngine
  // fastLog false): the Dungeons code reads it, and without it the runs
  // come out different (checked: other rounds from the 2nd chamber on).
  function dungeonBatch(req) {
    const prev = logState.text, prevLean = logState.lean;
    logState.text = true; logState.lean = true;
    try { return dungeonBatchLogged(req); } finally { logState.text = prev; logState.lean = prevLean; }
  }
  function dungeonBatchLogged(req) {
    const n = Math.max(1, Math.min(200, Math.floor(num(req.n) || 4)));
    let clears = 0, enc = 0, hp = 0, rounds = 0, progress = 0, cpHp = 0;
    const progressList = [];
    const encWins = [];
    let warnings = [];
    for (let i = 0; i < n; i++) {
      const r = dungeon(Object.assign({}, req, { lean: true, seed: req.seed0 != null ? ((num(req.seed0) + i * 104729) >>> 0) : undefined }));
      if (r.error) return { error: r.error };
      warnings = r.warnings;
      if (r.result.cleared) clears++;
      enc += r.result.encountersCleared;
      progress += r.result.progress != null ? r.result.progress : r.result.encountersCleared;
      progressList.push(r.result.progress != null ? r.result.progress : r.result.encountersCleared);
      hp += r.result.avgHpPct || 0;
      cpHp += r.result.checkpointHpPct || 0;
      r.encounters.forEach((e, k) => { encWins[k] = encWins[k] || { n: 0, wins: 0 }; encWins[k].n++; if (e.victory) encWins[k].wins++; rounds += e.rounds || 0; });
    }
    return { n, clears, encountersCleared: enc, progress, progressList, hpPct: hp, checkpointHpPct: cpHp, rounds, encWins, encounterCount: (M.dgDefs.getDungeonDef(req.dungeonId || M.dgDefs.SUNKEN_CRYPT_ID) || { encounters: [] }).encounters.length, warnings };
  }

  function stats(req) {
    const warnings = [];
    let eq = atItemDepth(buildEquipment(req.slots, warnings), req.itemDepth);
    if (req.pvp) eq = normalizePvp(eq);
    const petRes = buildPet(req.pet, eq, warnings);
    const kit = Object.keys(eq).length ? M.statLevel.kitStatLevel(eq) : null;
    return Object.assign(statsSummary(eq, req.pvp ? (M.arenaV2.ARENA_V2_RESIST_CAP || 90) : undefined), { warnings, pet: petRes.info, taxDepth: kit ? kit.gearDepth : null });
  }

  // The game's Power numbers for one build or many ({ builds: [...] }):
  // per item Power (calculateItemAffixPower) and Item Level, and the
  // build's "Build Power" (kitStatLevel: what the items' stats are worth
  // for the build's top schools, on the depth scale - the number on the
  // game's loadout chips and its Build Power stat row) with its fit label.
  function power(req) {
    if (Array.isArray(req.builds)) return { builds: req.builds.map((b) => power(b || {})) };
    const warnings = [];
    let eq = buildEquipment(req.slots, warnings);
    if (req.pvp) eq = normalizePvp(eq);
    const pool = itemPowers(req.pool, eq, req.pvp);
    if (!Object.keys(eq).length) return { buildPower: null, fit: null, gearLevel: null, items: {}, pool };
    const kit = M.statLevel.kitStatLevel(eq);
    const back = {};
    for (const [k, v] of Object.entries(SLOT_MAP)) back[v] = back[v] || k;
    const items = {};
    for (const [slot, it] of Object.entries(eq)) {
      items[back[slot] || slot] = {
        power: M.affixPower.calculateItemAffixPower(it),
        itemLevel: Math.round(M.gearDepth.effectiveItemGearDepth(it)),
        statLevel: kit.bySlot && kit.bySlot[slot] != null ? Math.round(kit.bySlot[slot]) : null,
      };
    }
    return {
      buildPower: Math.max(0, Math.round(kit.statDepth || 0)),
      fit: kit.fit ? kit.fit.label : null,
      gearLevel: kit.gearDepth != null ? Math.round(kit.gearDepth) : null,
      items,
      pool,
      warnings,
    };
  }

  // Each item's Power for this kit (the game's itemStatLevel: the depth its
  // stats play like, weighed toward the kit's top schools), equipped or not.
  function itemPowers(pool, eq, pvp) {
    const out = {};
    if (!pool || typeof pool !== 'object') return out;
    const fit = M.statLevel.buildFitProfile(eq);
    const jbSlot = {};
    for (const [k, v] of Object.entries(SLOT_MAP)) jbSlot[v] = jbSlot[v] || k;
    for (const [key, item] of Object.entries(pool)) {
      if (!item) continue;
      const mythic = String(item.rarityKey || item.rarity || '').toLowerCase() === 'mythic';
      const slotKey = mythic ? 'mythic' : jbSlot[TYPE_SLOT[item.type]];
      if (!slotKey) continue;
      let one = buildEquipment({ [slotKey]: item }, []);
      if (pvp) one = normalizePvp(one);
      const [gameSlot, g] = Object.entries(one)[0] || [];
      if (g) out[key] = M.statLevel.itemStatLevel(g, gameSlot, fit);
    }
    return out;
  }

  // The enemy of a depth as a Depth fight meets it: generated for the kit's
  // tax depth, then the depth norm and the depth's encounter (region,
  // trait, Gatekeeper). req: { depth, gearDepth }.
  function depthEnemy(req) {
    const depth = Math.max(1, Math.floor(num(req.depth) || 1));
    const gearDepth = num(req.gearDepth) > 0 ? num(req.gearDepth) : depth;
    const enc = M.daRegions.encounterForDepth(depth);
    const rng = M.rng.createSeededRng(1);
    const made = M.fightRng.withFightRng(rng, () => M.enemy.generateEnemy(depth, gearDepth, { rng, huntConfig: null }));
    const e = M.daRegions.applyEncounterToEnemy(M.daNorm.applyDepthNormToEnemy(made, depth), enc);
    return { name: e.name, health: e.health, attack: e.attack, defense: e.defense, speed: e.speed, tier: enc.tier || null, isBoss: !!e.isBoss, region: regionInfo(depth) };
  }

  function meta() {
    const c = M.colors;
    const styles = {};
    for (const [k, v] of Object.entries(c.combatDamageStyles || {})) styles[k] = { color: v.color, fontSize: v.fontSize };
    return {
      combatVersion: COMBAT_VERSION,
      pets: petMeta(),
      playback: playback.combatPlayback,
      damageStyles: styles,
      effects: Object.values(effectsById).map((e) => ({ id: e.id, name: e.name, kind: e.kind, description: e.description })),
      dungeons: dungeonMeta(),
    };
  }

  const { calcs } = require('./calcs').createCalcs({
    M, R, P, effectsById, buildEquipment, buildPet, loadoutFor, normalizePvp, num,
  });

  // ---- RAID WARS (Season 2, module MOD.raidWar) ----
  // A raid's five builds against an island's raid boss, as the game runs
  // it (runRaidWarFight: runSeasonMapBossFight with no map perks). The
  // slot gives the role - RAID_WAR_TUNING.slots: tank, healer, damage x3
  // (role runes at level 6); builds of a school the boss is not weak to
  // deal a tenth. plus: kills the raid already has on it (+18% health,
  // +17% attack each). Every item counts as Season gear.
  function raidWarBosses() {
    const RW = M.raidWar;
    const ab = (M.dgAbilities && M.dgAbilities.DUNGEON_ABILITIES) || {};
    const T = RW.RAID_WAR_TUNING;
    return {
      tuning: { slots: T.slots.slice(), maxRounds: T.maxRounds, roleLevel: T.roleLevel, levels: T.levels.slice(), hpMult: T.hpMult, attackMult: T.attackMult, maxPlus: RW.RAID_WAR_MAX_PLUS },
      roles: { label: Object.assign({}, RW.RAID_WAR_ROLE_LABEL), text: Object.assign({}, RW.RAID_WAR_ROLE_TEXT) },
      bosses: RW.raidWarRegionKeys().map((key) => {
        const b = RW.describeRaidWarBoss(key);
        const island = Number(String(key).split('-').pop());
        return { key, school: b.school, island, level: b.level, name: b.name, overlord: !!b.milestone, weakTo: b.weakTo.slice(),
          abilities: (b.abilityIds || []).map((id) => { const a = ab[id] || {}; return { id, title: a.title || id, body: a.body || '' }; }) };
      }),
    };
  }
  function raidBuild(b, w) {
    const eq = buildEquipment((b || {}).slots, w);
    if (!Object.keys(eq).length) return null;
    return { equipment: eq, pet: buildPet((b || {}).pet, eq, w).activePet };
  }
  // ---- SEASON MAP (World Map, Season 2: module MOD.mapBoss) ----
  // Island bosses, capitals (the 8th island of a land, a milestone boss),
  // minibosses (on some tiles of an island) and Reach bosses (past the
  // capitals), as runSeasonMapBossFight runs them: 1 build fights below
  // level 10, 2 from 10, 3 from 21 (SEASON_MAP_BOSS_TUNING.buildsFromLevel),
  // a boss is weak to its land's school (then the next and the one before
  // on the map, one per build), builds of other schools deal a tenth; 12
  // rounds. perks: map power (tiles, talents, lands), NO_SEASON_MAP_PERKS
  // when none.
  function mapInfo() {
    const B = M.mapBoss, G = M.mapWorld, RE = M.mapReach;
    const w = G.getSeasonMapWorld();
    const ab = (M.dgAbilities && M.dgAbilities.DUNGEON_ABILITIES) || {};
    const lands = Object.entries(G.SEASON_MAP_SCHOOLS).filter(([k]) => k !== 'core').map(([school, x]) => ({ school, land: x.land, label: x.label, color: x.color }));
    const minisOf = {};
    for (const t of w.tiles.values()) if (t.mini) (minisOf[t.regionKey] || (minisOf[t.regionKey] = [])).push(t.key);
    const islands = [...w.regions.values()].filter((r) => r.school !== 'core').map((r) => ({ key: r.key, school: r.school, island: r.order, name: r.name, capital: !!r.isCapital, minis: (minisOf[r.key] || []).length, tiles: r.tileKeys.length }));
    const sample = (lv) => { const r = [...w.regions.values()].find((x) => x.school === 'fire' && !x.isCapital); return B.describeSeasonMapBoss({ bosses: { [r.key]: lv } }, r); };
    // (school tips: each land's three weak schools - its own, then the
    // next and the one before on the map - its capital's abilities, and
    // the Fused pairs - the game's two-school items, with their perk)
    const capOf = (sc) => [...w.regions.values()].find((r) => r.school === sc && r.isCapital);
    const weakByLand = {}, abilitiesByLand = {};
    lands.forEach(({ school }) => { const c = capOf(school); if (!c) return; const d = B.describeSeasonMapBoss({ bosses: { [c.key]: 30 } }, c); weakByLand[school] = d.weakTo.slice(); abilitiesByLand[school] = (d.abilityIds || []).slice(); });
    const V = M.variants, HP = (M.hybridPerks && M.hybridPerks.HYBRID_PERK_TEXT) || {};
    const fusedPairs = V.VARIANT_IDS.map((id) => V.LEGENDARY_VARIANTS[id]).filter((v) => v.family === 'fused' && v.partner)
      .map((v) => ({ school: v.school === 'burn' ? 'fire' : v.school, partner: v.partner === 'burn' ? 'fire' : v.partner, item: v.itemName, perk: (v.region || v.grantsPerk) && HP[v.region || v.grantsPerk] ? HP[v.region || v.grantsPerk].name : null }));
    return { weakByLand, abilitiesByLand, fusedPairs, tuning: Object.assign({}, B.SEASON_MAP_BOSS_TUNING), reach: Object.assign({}, RE.SEASON_MAP_REACH_TUNING), lands, islands,
      abilities: Object.fromEntries(Object.entries(ab).filter(([k]) => k.startsWith('map_')).map(([k, a]) => [k, { title: a.title, body: a.body }])),
      buildsAt: [1, 10, 21].map((lv) => ({ level: lv, builds: sample(lv).builds })) };
  }
  // t: { type: 'boss' | 'mini' | 'reach', region ('fire-3'), level } or
  // { type: 'reach', school, index }; plus: levels on top of t.level.
  function mapBossOf(t, plus) {
    const B = M.mapBoss, G = M.mapWorld;
    const w = G.getSeasonMapWorld();
    if (t.type === 'reach') return B.describeSeasonMapReachBoss(String(t.school), Math.max(1, Math.floor(num(t.index) || 1) + (plus || 0)));
    const reg = w.regions.get(String(t.region));
    if (!reg) return null;
    const lv = Math.max(1, Math.floor(num(t.level) || 1) + (plus || 0));
    if (t.type === 'mini') {
      const tile = [...w.tiles.values()].find((x) => x.mini && x.regionKey === reg.key);
      return tile ? B.describeSeasonMapMini({ minis: { [tile.key]: lv } }, tile.key) : null;
    }
    return B.describeSeasonMapBoss({ bosses: { [reg.key]: lv } }, reg);
  }
  // Map power (the MAP POWER panel): the land's damage % for builds of
  // its school, Health %, all damage %, crit, boss reductions, extra rounds.
  function mapPerks(p, school) {
    const B = M.mapBoss;
    const out = JSON.parse(JSON.stringify(B.NO_SEASON_MAP_PERKS));
    if (!p) return out;
    const n = (k) => Math.max(0, Math.min(10000, num(p[k]) || 0));
    if (school && n('schoolDamagePct')) out.damagePctBySchool = { [school]: n('schoolDamagePct') };
    for (const k of ['healthPct', 'allDamagePct', 'critDamagePct', 'critChancePct', 'defensePct', 'matchDamagePct', 'bossHealthReductionPct', 'bossAttackReductionPct', 'bossAbilityReductionPct', 'extraRounds']) if (n(k)) out[k] = n(k);
    return out;
  }
  // The bosses as the game describes them at +plus (name, level, builds,
  // weakTo, abilities), and how many builds fight at each +0..max.
  function mapBosses(targets, plus) { return (targets || []).map((t) => { const b = mapBossOf(t, plus || 0); return b ? { name: b.name, school: b.school, level: b.level, builds: b.builds, weakTo: b.weakTo, abilityIds: b.abilityIds, milestone: !!b.milestone, reach: b.reach || null } : null; }); }
  function mapBuildsTable(targets, max) {
    const out = [];
    for (let p = 0; p <= Math.min(2000, Math.max(0, max | 0)); p++) out.push(Math.max(...(targets || []).map((t) => { const b = mapBossOf(t, p); return b ? b.builds : 1; })));
    return out;
  }
  // builds: up to 3 x { slots, pet }; targets as mapBossOf, fight i against
  // targets[(seed0 + i) % length]; -> totals and byTarget (index).
  function mapBatch(req) {
    const B = M.mapBoss;
    const w = [];
    // (each with its slotIndex, as runRaidWarFight hands them over)
    const builds = (Array.isArray(req.builds) ? req.builds : []).slice(0, 3).map((b, i) => { const x = raidBuild(b, w); return x && Object.assign(x, { slotIndex: i }); });
    if (!builds.length || builds.some((b) => !b)) return { error: 'Every build needs gear.' };
    const targets = Array.isArray(req.targets) && req.targets.length ? req.targets : [{ type: 'boss', region: 'fire-1', level: 1 }];
    const plus = Math.max(0, Math.floor(num(req.plus) || 0));
    const bosses = targets.map((t) => mapBossOf(t, plus));
    if (bosses.some((b) => !b)) return { error: 'Unknown map boss.' };
    const n = Math.max(1, Math.min(400, Math.floor(num(req.n) || 10)));
    const s0 = req.seed0 != null ? num(req.seed0) : Math.floor(Math.random() * 1e9);
    const tot = { n: 0, kills: 0, killRounds: 0, rounds: 0, partyHp: 0, bossHp: 0 };
    const byTarget = targets.map(() => ({ n: 0, kills: 0, killRounds: 0, rounds: 0, partyHp: 0, bossHp: 0 }));
    let kits = null;
    for (let i = 0; i < n; i++) {
      const ti = (s0 + i) % targets.length;
      const boss = bosses[ti];
      const r = B.runSeasonMapBossFight(boss, builds, 0, mapPerks(req.perks, boss.school), ((s0 + i) * 2654435761) >>> 0, null);
      if (!r || !r.result) return { error: 'The fight did not run.' };
      if (!kits && r.kits) kits = r.kits.map((k) => ({ school: k.school, schools: k.schools, matches: k.matches, damageMult: k.damageMult }));
      const res = r.result;
      const e0 = (res.enemiesFinal || [])[0];
      const bossHp = !r.won && e0 && e0.maxHealth > 0 ? Math.max(0, e0.health) / e0.maxHealth : 0;
      let hp = 0, max = 0;
      for (const m of res.partyFinal || []) { max += Math.max(1, m.maxHealth || 1); hp += m.dead ? 0 : Math.max(0, m.health || 0); }
      for (const x of [tot, byTarget[ti]]) {
        x.n++; x.rounds += res.rounds || 0; x.partyHp += max ? hp / max : 0; x.bossHp += bossHp;
        if (r.won) { x.kills++; x.killRounds += res.rounds || 0; }
      }
    }
    return Object.assign(tot, { plus, byTarget, bosses: bosses.map((b) => ({ name: b.name, school: b.school, level: b.level, builds: b.builds, weakTo: b.weakTo, abilityIds: b.abilityIds, milestone: !!b.milestone })), kits, warnings: [...new Set(w)] });
  }

  // builds: 5 x { slots, pet } in slot order; bosses: island keys
  // ('fire-3'), fight i is against bosses[(seed0 + i) % length]; plus: the
  // boss's extra levels. -> totals and byBoss { n, kills, killRounds,
  // rounds, partyHp, bossHp, score }.
  // ---- ARENA 3v3 (Season 2, ARENA_TEAM_LIVE): three builds against three
  // in one fight (runArenaTeamFight: everyone hits the other team's front
  // build, the next steps up when it falls; 40 rounds). team / opponents:
  // [{ slots, pet }] x3 in order (FRONT, MID, BACK); gear as in the Arena
  // (normalizePvp). A win with all three standing is a 3:0.
  function arenaTeamBatch(req) {
    const A = R(arenaTeamMod());
    const w = [];
    const side = (list) => (Array.isArray(list) ? list : []).slice(0, 3).map((b, i) => {
      const raw = buildEquipment((b || {}).slots, w);
      if (!Object.keys(raw).length) return null;
      const pet = buildPet((b || {}).pet, raw, w).activePet;
      return { equipment: normalizePvp(raw), activePet: pet, name: (b && b.name) || `Build ${i + 1}` };
    });
    const att = side(req.team), def = side(req.opponent);
    if (att.length !== 3 || def.length !== 3 || att.some((x) => !x) || def.some((x) => !x)) return { error: 'Arena 3v3 needs three builds with gear on each side.' };
    const n = Math.max(1, Math.min(400, Math.floor(num(req.n) || 20)));
    const s0 = req.seed0 != null ? num(req.seed0) : Math.floor(Math.random() * 1e9);
    // (deaths / theirDeaths: how often each build fell, by lane)
    const out = { n: 0, wins: 0, sweeps: 0, rounds: 0, winRounds: 0, myHp: 0, theirHp: 0, timedOut: 0, deaths: [0, 0, 0], theirDeaths: [0, 0, 0], warnings: [] };
    for (let i = 0; i < n; i++) {
      const r = A.runArenaTeamFight({ attackers: att, defenders: def, seed: ((s0 + i) * 2654435761) >>> 0 || 1 });
      if (!r) return { error: 'The 3v3 fight did not run.' };
      const sc = A.arenaTeamSeriesScore(r);
      out.n++; out.rounds += r.rounds || 0; out.myHp += (r.attackerHpPct || 0) / 100; out.theirHp += (r.defenderHpPct || 0) / 100;
      if (r.timedOut) out.timedOut++;
      if (r.victory) { out.wins++; out.winRounds += r.rounds || 0; if (sc && sc.attackerWins === 3) out.sweeps++; }
      const cb = r.combat || {};
      (cb.partyFinal || []).forEach((m, k) => { if (m && m.dead && k < 3) out.deaths[k]++; });
      (cb.enemiesFinal || []).forEach((m, k) => { if (m && m.dead && k < 3) out.theirDeaths[k]++; });
    }
    out.warnings = [...new Set(w)];
    return out;
  }
  // One Arena 3v3 fight for the site (Battle Simulations, PvP lineup vs
  // lineup - ranked Arena since Season 2, ARENA_V2_RANKED_TEAM_LIVE): shaped
  // like a Dungeons chamber (fighters, lines - the same combat underneath,
  // runArenaTeamFight runs the party combat), so the page plays it with
  // the Dungeons player. team / opponent: [{ name, slots, pet }] x3 in
  // order (FRONT, MID, BACK).
  function arenaTeamFight(req) {
    const A = R(arenaTeamMod());
    const w = [];
    const LANES = (A.ARENA_TEAM_LANES || ['FRONT', 'MID', 'BACK']).slice(0, 3);
    const side = (list) => (Array.isArray(list) ? list : []).slice(0, 3).map((b, i) => {
      const raw = buildEquipment((b || {}).slots, w);
      if (!Object.keys(raw).length) return null;
      const pet = buildPet((b || {}).pet, raw, w).activePet;
      return { equipment: normalizePvp(raw), activePet: pet, name: String((b && b.name) || `Kit ${i + 1}`).slice(0, 40) };
    });
    const att = side(req.team), def = side(req.opponent);
    if (att.length !== 3 || def.length !== 3 || att.some((x) => !x) || def.some((x) => !x)) return { error: 'Arena 3v3 needs three kits with gear on each side.' };
    const seed = req.seed != null && Number.isFinite(Number(req.seed)) ? (Number(req.seed) >>> 0) || 1 : (Math.floor(Math.random() * 4294967295) >>> 0) || 1;
    const r = A.runArenaTeamFight({ attackers: att, defenders: def, seed });
    if (!r || !r.combat) return { error: 'The 3v3 fight did not run.' };
    const c = r.combat;
    const score = A.arenaTeamSeriesScore(r) || { attackerWins: 0, defenderWins: 0 };
    const log = c.log || [];
    // every fighter, named after the kits (the game's own names - "You ·
    // EXECUTE" - stay in the log lines)
    const fighters = [];
    const seen = new Set();
    log.forEach((l) => {
      if (!Array.isArray(l.fighters)) return;
      for (const x of l.fighters) {
        if (seen.has(x.id)) continue;
        seen.add(x.id);
        const lane = Number(x.laneIndex) || 0;
        const src = x.side === 'party' ? att[lane] : def[lane];
        fighters.push({ id: x.id, name: src ? src.name : x.name, side: x.side, laneIndex: lane, lane: LANES[lane] || '', maxHealth: x.maxHealth, abilityIds: [] });
      }
    });
    const stateOf = (list) => (list || []).map((x) => ({ slotIndex: Number(x.lane != null ? x.lane : x.laneIndex) || 0, health: Math.max(0, x.health || 0), maxHealth: x.maxHealth || 0, dead: !!x.dead }));
    const after = stateOf(r.attackers);
    const before = after.map((m) => ({ slotIndex: m.slotIndex, health: m.maxHealth, maxHealth: m.maxHealth, dead: false }));
    const labels = c.partyBuildLabels || [];
    const enc = {
      index: 0, id: 'arena3', type: 'arena', label: 'ARENA 3v3', victory: !!r.victory, rounds: r.rounds, maxRounds: r.maxRounds, isFinal: true,
      checkpointAfter: false, labels, totals: { damage: c.damageDealt || 0, taken: c.damageTaken || 0, healing: c.totalHealing || 0 },
      fighters, before, after, lines: shapeDungeonLog(log),
    };
    return {
      mode: 'arena3', kind: 'arena3', combatVersion: COMBAT_VERSION, seed,
      dungeon: { id: 'arena3', name: 'Arena 3v3', level: 0, encounterCount: 1 },
      kits: att.map((k, i) => ({ slotIndex: i, name: k.name, lane: LANES[i] || '' })),
      opponents: def.map((k, i) => ({ slotIndex: i, name: k.name, lane: LANES[i] || '', identity: (r.defenders[i] || {}).identity || '' })),
      encounters: [enc], warnings: [...new Set(w)],
      result: {
        victory: !!r.victory, timedOut: !!r.timedOut, cleared: !!r.victory, encountersCleared: r.victory ? 1 : 0, rounds: r.rounds, maxRounds: r.maxRounds,
        // the series score the game gives (3:0 / 2:1 - a 3:0 is more LP)
        score: { you: score.attackerWins || 0, them: score.defenderWins || 0 },
        hpPct: { you: r.attackerHpPct || 0, them: r.defenderHpPct || 0 },
        avgHpPct: r.attackerHpPct || 0, final: after, theirs: stateOf(r.defenders), labels,
        identities: { you: (r.attackers || []).map((x) => x.identity || ''), them: (r.defenders || []).map((x) => x.identity || '') },
      },
    };
  }
  let arenaTeamId = null;
  // (the module is loaded by its id, MOD.arenaTeam - it used to be found by
  // loading every module from 1500 to 3600, which also started the phone
  // app's own (Skia, Worklets, screens): each engine printed dozens of
  // 'Object prototype may only be an Object or null' and similar errors)
  function arenaTeamMod() {
    if (arenaTeamId != null) return arenaTeamId;
    let m = null;
    try { m = R(MOD.arenaTeam); } catch (e) { m = null; }
    if (!m || typeof m.runArenaTeamFight !== 'function') throw new Error('This game version has no Arena 3v3 (module ' + MOD.arenaTeam + ' has no runArenaTeamFight - see README for how ids move).');
    arenaTeamId = MOD.arenaTeam;
    return arenaTeamId;
  }

  function raidWarBatch(req) {
    const RW = M.raidWar;
    const T = RW.RAID_WAR_TUNING;
    const w = [];
    const list = Array.isArray(req.builds) ? req.builds : [];
    if (list.length !== T.slots.length) return { error: `Raid Wars need ${T.slots.length} builds.` };
    const builds = list.map((b) => raidBuild(b, w));
    if (builds.some((b) => !b)) return { error: 'Every build needs gear.' };
    const keys = (Array.isArray(req.bosses) && req.bosses.length ? req.bosses : ['fire-1']).map(String);
    const plus = Math.max(0, Math.min(RW.RAID_WAR_MAX_PLUS, Math.floor(num(req.plus) || 0)));
    const n = Math.max(1, Math.min(400, Math.floor(num(req.n) || 10)));
    const s0 = req.seed0 != null ? num(req.seed0) : Math.floor(Math.random() * 1e9);
    // (tankLife: how long the TANK slot stood - 1 when it never fell, else
    // the round it fell / the fight's rounds; the optimizer's tank search)
    const tot = { n: 0, kills: 0, killRounds: 0, rounds: 0, partyHp: 0, bossHp: 0, score: 0, tankLife: 0 };
    // solo: { slot } - the build in that slot (0-4) cannot fall; per fight
    // its damage dealt and its healing + Barrier, per round of the fight
    // (summed over the fights: soloDamage, soloHealing; soloRevives: how
    // often it would have fallen)
    const solo = req.solo && Number.isInteger(req.solo.slot) && req.solo.slot >= 0 && req.solo.slot < builds.length ? req.solo : null;
    if (solo) Object.assign(tot, { soloDamage: 0, soloHealing: 0, soloRevives: 0 });
    const byBoss = {};
    let kits = null;
    for (let i = 0; i < n; i++) {
      const key = keys[(s0 + i) % keys.length];
      let r;
      if (solo) {
        soloState.immortal = `Loadout ${solo.slot + 1}`; soloState.revives = 0; soloState.trackers = new Map();
        try { r = RW.runRaidWarFight(key, builds, ((s0 + i) * 2654435761) >>> 0, plus); }
        finally {
          const t = soloState.trackers.get(soloState.immortal);
          if (r) { const rounds = Math.max(1, r.rounds || 1); tot.soloDamage += num(t && t.damageDealt) / rounds; tot.soloHealing += (num(t && t.totalHealing) + num(t && t.totalBarrier)) / rounds; tot.soloRevives += soloState.revives; }
          soloState.immortal = null; soloState.trackers = null;
        }
      } else r = RW.runRaidWarFight(key, builds, ((s0 + i) * 2654435761) >>> 0, plus);
      if (!r) return { error: 'The fight did not run (a build without gear?).' };
      if (!kits && r.fight && r.fight.kits) kits = r.fight.kits.map((k) => ({ school: k.school, schools: k.schools, pieces: k.pieces, matches: k.matches, damageMult: k.damageMult }));
      const b = byBoss[key] || (byBoss[key] = { n: 0, kills: 0, killRounds: 0, rounds: 0, partyHp: 0, bossHp: 0, score: 0 });
      for (const x of [tot, b]) {
        x.n++; x.rounds += r.rounds; x.partyHp += r.partyHpPct / 100; x.bossHp += r.bossHpPct / 100; x.score += r.score;
        if (r.killed) { x.kills++; x.killRounds += r.rounds; }
      }
      const fell = ((r.fight.result || {}).log || []).find((l) => l && l.type === 'outcome' && /^Loadout 1 falls/.test(l.text || ''));
      tot.tankLife += fell && fell.round ? Math.min(1, fell.round / T.maxRounds) : 1;
    }
    return Object.assign(tot, { plus, byBoss, kits, warnings: [...new Set(w)] });
  }

  return { fight, pvpBatch, depthBatch, huntBatch, dungeonBatch, dpr, stats, power, depthEnemy, regionInfo, customEncounter, encounterOptions, bossDepthWith, raidWarBosses, raidWarBatch, arenaTeamBatch, arenaTeamFight, mapInfo, mapBatch, mapBosses, mapBuildsTable, meta, calcs, dungeon, COMBAT_VERSION, __h: { M, R, buildEquipment, buildPet, loadoutFor, normalizePvp } };
}

module.exports = { createEngine, inferStyleFromText, SLOT_MAP };
