#!/usr/bin/env node
'use strict';
// Builds the wiki's first data package from the game and the site's own
// sources - run it again after every game update (OTA), then restart:
//
//   node tools/update/build-seed.js
//
// Writes:
//   seed/data.json   game data the pages show live (items, effects,
//                    stats, statuses, schools, pets, runes, dungeons,
//                    loot): read by server/wiki/render.js
//   seed/pages.json  the articles (Markdown + {{data}} tags), loaded into
//                    Postgres by server/wiki/db.js - a page someone has
//                    edited is never overwritten
//
// Sources: the game bundle (server/battle-sim, the same code Battle
// Simulations run), the built-in catalog (server/default-catalog.json)
// and the Glossary (public/js/08-glossary.js). A dungeon the game still
// keeps internal is left out.

const fs = require('fs');
const path = require('path');
const { VARIANTS_LIVE } = require('../../server/variants-live');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'server', 'wiki', 'seed');
const DEPTH = 10000; // values on the pages: Depth 10,000 (Arena / Dungeons gear level), 100% Quality
const QUALITY = 100;

// ---------- Glossary (public/js/08-glossary.js) ----------
const glSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', '08-glossary.js'), 'utf8');
// The text of `const NAME = <literal>;` (balanced brackets), evaluated.
function glConst(name) {
  const at = glSrc.indexOf(`const ${name} = `);
  if (at < 0) throw new Error(`Glossary: ${name} not found`);
  let i = glSrc.indexOf('=', at) + 1;
  while (/\s/.test(glSrc[i])) i++;
  const open = glSrc[i];
  if (open !== '{' && open !== '[') return vm.runInNewContext(glSrc.slice(i, glSrc.indexOf(';', i)));
  const close = open === '{' ? '}' : ']';
  let d = 0, j = i, q = null;
  for (; j < glSrc.length; j++) {
    const c = glSrc[j];
    if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === open) d++;
    else if (c === close && --d === 0) break;
  }
  return vm.runInNewContext('(' + glSrc.slice(i, j + 1) + ')');
}
const G = glConst('GLOSSARY_DATA');
const DROP_RATES = glConst('DROP_RATES');
const SEASON_PACKS = glConst('SEASON_PACKS');
const DUNGEONS = glConst('DUNGEONS');

// ---------- the game ----------
const { createEngine } = require(path.join(ROOT, 'server', 'battle-sim', 'engine.js'));
const engine = createEngine({ fastLog: 'none' });
const R = engine.__h.R, M = engine.__h.M;
const I = M.items, T = M.templates, ST = M.stats, P = M.petData, RF = M.reforge;
// The other modules by an export of theirs (ids move between bundles).
// (UI modules that fail to load without natives print their errors: muted)
function modWith(key) {
  const keep = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  try {
    for (let id = 900; id < 3800; id++) {
      let m;
      try { m = R(id); } catch (e) { continue; }
      if (m && typeof m === 'object' && Object.prototype.hasOwnProperty.call(m, key)) return m;
    }
  } finally { [console.log, console.warn, console.error] = keep; }
  throw new Error('No game module exports ' + key);
}
const COLORS = modWith('rarityLabels'), AFFIX_TEXT = modWith('getRarityAffixText'), SCHOOLS = modWith('getSchoolFromMasteryStat');
const QD = modWith('getDepthQualityFloorPct'), SLOTL = modWith('tItemName'), RULES = modWith('COMMUNITY_RULES');

// Season 2: what the World Map's bosses unlock, land by land (a fresh map).
const slug = (t) => String(t).trim().replace(/\s+/g, '_').replace(/[?#%]/g, '');
const titleCase = (s) => String(s).toLowerCase().replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

const AFFIX_NAME = {
  health: 'Health', spellPower: 'Spell Power', attackPower: 'Attack Power', armor: 'Armor',
  frostMastery: 'Frost Mastery', burnMastery: 'Fire Mastery', poisonMastery: 'Poison Mastery', lightningMastery: 'Lightning Mastery',
  bleedMastery: 'Bleed Mastery', shadowMastery: 'Shadow Mastery', holyMastery: 'Holy Mastery', executeMastery: 'Execute Mastery',
  thornsMastery: 'Thorns Mastery', vampireMastery: 'Vampire Mastery', criticalRating: 'Critical Rating', critDamage: 'Crit Damage',
  dodgeRating: 'Dodge Rating', blockRating: 'Block Rating', lifeStealRating: 'Life Steal Rating', attackSpeedRating: 'Attack Speed Rating',
  elementalResistRating: 'Resist Rating',
};
// game slot -> Just Build item type
const TYPE_OF = { helmet: 'Helm', shoulders: 'Shoulders', chest: 'Chest', bracers: 'Bracers', gloves: 'Gloves', ring1: 'Ring', ring2: 'Ring', ring: 'Ring', necklace: 'Amulet', waist: 'Waist', legs: 'Legs', boots: 'Boots', trinket1: 'Trinket', trinket2: 'Trinket', trinket: 'Trinket', weapon: 'Main Hand', offhand: 'Off Hand', mythic: 'Mythic' };
const SLOT_ORDER = ['helmet', 'shoulders', 'chest', 'bracers', 'gloves', 'ring1', 'necklace', 'waist', 'legs', 'boots', 'trinket1', 'weapon', 'offhand'];
// The ten schools (Mastery stats); crit / neutral items have no school page.
const SCHOOL_IDS = ['burn', 'frost', 'poison', 'lightning', 'bleed', 'shadow', 'holy', 'vampire', 'thorns', 'execute'];
const SCHOOL_NAME = { burn: 'Fire', frost: 'Frost', poison: 'Poison', lightning: 'Lightning', bleed: 'Bleed', shadow: 'Shadow', holy: 'Holy', vampire: 'Vampire', thorns: 'Thorns', execute: 'Execute' };

// ---------- items ----------
const glEffect = {};
G.legendary.concat(G.mythic, G.variants || []).forEach((e) => { glEffect[e.item] = e; });
const catalogTypes = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'default-catalog.json'), 'utf8'));
const catalogByName = {};
Object.entries(catalogTypes).forEach(([type, list]) => list.forEach((x) => { catalogByName[x.name] = Object.assign({ type }, x); }));

// Legendary variants (Ancient / Cursed / Fused, 1.0.10.35): the base
// Legendary's template with the variant's effect and name (the game's
// applyVariant), as items of their own.
// (not out on Live yet: left out, see server/variants-live.js)
const VAR = M.variants;
const variantOf = {};
const variantTemplates = (VARIANTS_LIVE ? VAR.VARIANT_IDS : []).map((vid) => {
  const v = VAR.LEGENDARY_VARIANTS[vid];
  const base = T.ITEM_TEMPLATES.find((t) => t.rarity === 'legendary' && t.combatEffectId === v.base);
  if (!base) return null;
  // (a Fused variant's perk: region since game c593, grantsPerk before)
  const perkId = v.region || v.grantsPerk;
  const perk = perkId ? M.hybridPerks.HYBRID_PERK_TEXT[perkId] : null;
  variantOf[v.itemName] = { family: v.family, label: VAR.VARIANT_FAMILY_LABEL[v.family], color: VAR.VARIANT_FAMILY_COLOR[v.family], base: base.name, baseEffect: titleCase(base.uniqueEffectName || ''), includesBase: !!v.includesBase, school: v.school, partner: v.partner || null, perk: perk ? { name: perk.name, text: perk.text } : null };
  return Object.assign({}, base, { id: 'v:' + vid, name: v.itemName, combatEffectId: vid, uniqueEffectId: vid, uniqueEffectName: v.effectName, uniqueEffectText: v.description });
}).filter(Boolean);

const items = T.ITEM_TEMPLATES.filter((t) => t.rarity === 'legendary' || t.rarity === 'mythic').concat(variantTemplates).map((t) => {
  const slotForRoll = t.slot === 'mythic' ? (t.baseSlot || 'chest') : t.slot;
  let stats = t.fixedAffixes.map((a) => ({ stat: a.statId, tier: a.rollTier, value: I.rollBudgetStatValue(a.statId, t.rarity, undefined, DEPTH, a.rollTier, QUALITY) }));
  try { stats = I.ensureArmorHealthAffix(slotForRoll, t.rarity, undefined, DEPTH, stats.map((x) => ({ id: x.stat, value: x.value })), QUALITY).map((x) => ({ stat: x.id, tier: (stats.find((s) => s.stat === x.id) || {}).tier || 'fixed', value: x.value })); } catch (e) { /* no armour Health */ }
  let defense = 0;
  try { defense = I.ensureArmorDefense(slotForRoll, t.rarity, undefined, DEPTH, undefined, QUALITY) || 0; } catch (e) { defense = 0; }
  let pool = [];
  try { pool = (RF.getRerollAffixPool({ slot: slotForRoll, stats: stats.map((x) => ({ id: x.stat, value: x.value })) }) || []).map((x) => (typeof x === 'string' ? x : x.id)).filter(Boolean); } catch (e) { pool = []; }
  const cat = catalogByName[t.name] || {};
  const vr = variantOf[t.name] || null;
  const gl = glEffect[t.name] || {};
  // POWER of the item card (the game's itemStatLevel on the item as it drops
  // at DEPTH / QUALITY, with no kit to weigh it for).
  let power = null;
  try {
    const gi = { id: t.id, slot: t.slot, rarity: t.rarity, name: t.name, qualityPct: QUALITY, combatEffectId: t.combatEffectId || undefined, uniqueEffectId: t.combatEffectId || t.uniqueEffectId || undefined, mythicEffectId: t.mythicEffectId || undefined, stats: stats.map((x) => ({ id: x.stat, value: x.value })), defense, dropDepth: DEPTH, foundDepth: DEPTH, scoreVersion: 2, seasonGear: true };
    power = engine.__h.M.statLevel.itemStatLevel(gi, t.slot);
  } catch (e) { /* not shown then */ }
  const type = cat.type || TYPE_OF[t.slot] || titleCase(t.slot);
  return {
    id: t.id, name: t.name, slug: slug(t.name), rarity: t.rarity, type, school: t.buildTag || cat.element || null,
    element: cat.element || gl.element || null, minDepth: t.minDepth || null,
    effect: { id: t.combatEffectId || t.mythicEffectId || null, name: titleCase(t.uniqueEffectName || gl.effect || ''), text: t.uniqueEffectText || gl.summary || '', mechanics: gl.mechanics || '', combat: gl.combat || '' },
    affixes: stats.map((x) => ({ stat: AFFIX_NAME[x.stat] || x.stat, tier: x.tier, value: x.value })),
    defense, power,
    reforgeTo: pool.map((x) => AFFIX_NAME[x] || x),
    variant: vr,
  };
}).sort((a, b) => a.name.localeCompare(b.name));

// ---------- all items: rarities, affix pools, values ----------
const RARITIES = ['common', 'rare', 'epic', 'legendary', 'mythic'];
const POOL_STATS = [...new Set(SLOT_ORDER.flatMap((s) => ST.getStatsForSlot(s).map((x) => x.id || x)))];
const statCat = (id) => { try { return ST.getStatCategory(id) || 'other'; } catch (e) { return 'other'; } };
const affixPools = SLOT_ORDER.map((s) => ({ type: TYPE_OF[s], armorHealth: I.ARMOR_HEALTH_SLOTS.includes(s), stats: ST.getStatsForSlot(s).map((x) => AFFIX_NAME[x.id || x] || (x.id || x)) }));
const affixValues = POOL_STATS.map((id) => ({ stat: AFFIX_NAME[id] || id, category: statCat(id), values: Object.fromEntries(RARITIES.slice(0, 4).map((r) => [r, I.rollBudgetStatValue(id, r, undefined, DEPTH, 'mid', QUALITY)])) }));
const defenseBy = Object.fromEntries(RARITIES.map((r) => [r, Object.fromEntries(SLOT_ORDER.map((s) => { let d = 0; try { d = I.ensureArmorDefense(s, r, undefined, DEPTH, undefined, QUALITY) || 0; } catch (e) { d = 0; } return [TYPE_OF[s], d]; }))]));
const rarityInfo = RARITIES.map((r) => ({ id: r, affixes: ST.RARITY_AFFIX_COUNT[r], items: items.filter((x) => x.rarity === r).length, band: ((G.rarityBands || {}).rows || []).find((x) => x[0] === r) || null }));

// ---------- stats, statuses, schools ----------
const stats = G.stats.map((s) => ({ name: s.name, slug: slug(s.name), desc: s.desc }));
const statuses = G.statuses.map((s) => ({ name: s.name, slug: slug(s.name), element: s.element || null, desc: s.desc, details: s.details || '' }));
const schoolColor = (id) => { try { const c = SCHOOLS.getSchoolColors(id); return c && c.primary; } catch (e) { return null; } };
const schools = SCHOOL_IDS.map((id) => {
  const name = SCHOOL_NAME[id];
  const mastery = G.stats.find((s) => s.name === `${name} Mastery`);
  return {
    id, name, slug: slug(`${name} school`), color: schoolColor(id === 'burn' ? 'fire' : id) || null,
    mastery: mastery ? mastery.desc : '',
    items: items.filter((x) => !x.variant && (x.school === id || x.element === id)).map((x) => x.name),
    statuses: statuses.filter((s) => s.element === id || (id === 'burn' && s.element === 'fire')).map((s) => s.name),
  };
});

// ---------- archetypes ----------
// What each school's effects need and give (the optimizer's effect table,
// tools/optimizer/synergy.js, written from the game's effect texts and
// combat formulas) -> what a build of the school must bring, which second
// school brings it, the stats its kit rolls.
const SYN = require(path.join(ROOT, 'tools', 'optimizer', 'synergy.js'));
const SYN_ID = (id) => (id === 'burn' ? 'fire' : id);
const NEED_LABEL = { burn: 'Burn', freeze: 'Freeze', poison: 'Poison', shock: 'Shock', bleed: 'Bleed', stun: 'Stun', crit: 'Crits', block: 'Blocks', dodge: 'Dodge', barrier: 'Barrier', heal: 'Healing', execute: 'the Execute range', sanguine: 'Sanguine (85%+ Health)', layOnHands: 'Lay On Hands', shatter: 'Shatter', shadowBurst: 'Shadow bursts', perfect: '99%+ Quality items' };
const RATING_FOR = { crit: 'Critical Rating', block: 'Block Rating', dodge: 'Dodge Rating' };
const itemOfEffect = Object.fromEntries(items.map((x) => [x.effect.id, x]));
function schoolGives(id) {
  const sid = SYN_ID(id);
  const out = new Set((SYN.SCHOOLS[sid] || {}).gives || []);
  Object.entries(SYN.EFFECTS).forEach(([eid, e]) => { if (e.school === sid && itemOfEffect[eid] && itemOfEffect[eid].rarity === 'legendary') e.gives.forEach((g) => out.add(g)); });
  return out;
}
const FAMILY_FOR = { burn: 'emberborn', frost: 'frostborn', poison: 'venomous', lightning: 'stormborn', bleed: 'bloodbound', shadow: 'nightborn', thorns: 'thornbound', vampire: 'duskbound', execute: 'gravebound' };
const archetypes = SCHOOL_IDS.map((id) => {
  const sid = SYN_ID(id);
  const own = schoolGives(id);
  const kit = items.filter((x) => x.rarity === 'legendary' && !x.variant && (x.school === id || x.element === id));
  // needs: status -> the kit's effects that need it (and what gives it)
  const needs = {};
  kit.forEach((it) => { const e = SYN.EFFECTS[it.effect.id]; if (e) e.needs.filter((n) => !own.has(n)).forEach((n) => { (needs[n] = needs[n] || []).push(it.effect.name); }); });
  const sources = (n) => {
    const out = [];
    if (RATING_FOR[n]) out.push(RATING_FOR[n] + ' lines');
    SCHOOL_IDS.filter((o) => o !== id && ((SYN.SCHOOLS[SYN_ID(o)] || {}).gives || []).includes(n)).forEach((o) => out.push(`${SCHOOL_NAME[o]} Mastery`));
    Object.entries(SYN.EFFECTS).forEach(([eid, e]) => { const it = itemOfEffect[eid]; if (it && e.gives.includes(n) && !kit.includes(it)) out.push(it.name); });
    return out.slice(0, 6);
  };
  const freq = {};
  kit.forEach((it) => it.affixes.forEach((a) => { if (!['Health', 'Armor', 'Defense', `${SCHOOL_NAME[id]} Mastery`].includes(a.stat)) freq[a.stat] = (freq[a.stat] || 0) + 1; }));
  // a second school is a partner for what it brings to this one's effects,
  // and for rolling the same main damage stat (its lines then feed both)
  const powerOf = (sid) => { const f = {}; items.filter((x) => x.rarity === 'legendary' && !x.variant && (x.school === sid || x.element === sid)).forEach((it) => it.affixes.forEach((a) => { if (a.stat === 'Spell Power' || a.stat === 'Attack Power') f[a.stat] = (f[a.stat] || 0) + 1; })); return (f['Spell Power'] || 0) >= (f['Attack Power'] || 0) ? 'Spell Power' : 'Attack Power'; };
  const power = powerOf(id);
  const partners = SCHOOL_IDS.filter((o) => o !== id).map((o) => {
    const g = schoolGives(o);
    const covered = Object.keys(needs).filter((n) => g.has(n));
    const same = powerOf(o) === power;
    return { id: o, covered, same, score: covered.reduce((a, n) => a + needs[n].length, 0) * 2 + (same ? 1 : 0) + (covered.length && same ? 1 : 0) };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 4);
  return {
    id, name: SCHOOL_NAME[id], gives: [...own].map((x) => NEED_LABEL[x] || x),
    needs: Object.entries(needs).map(([n, effects]) => ({ need: NEED_LABEL[n] || n, effects: [...new Set(effects)], from: sources(n) })),
    power,
    partners: partners.map((x) => ({ id: x.id, name: SCHOOL_NAME[x.id], brings: x.covered.map((n) => NEED_LABEL[n] || n), shares: x.same ? power : null })),
    stats: Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k),
    family: FAMILY_FOR[id] || null,
  };
});

// ---------- pets ----------
// A family's mastery text with its {{...}} values filled in from its params.
function fillPerk(text, params) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (all, key) => {
    const pct = /Pct$/.test(key);
    const base = key.replace(/Pct$/, '');
    const keys = Object.keys(params || {});
    const k = keys.find((x) => x === base) || keys.find((x) => x.startsWith(base)) || keys.find((x) => x.toLowerCase().includes(base.toLowerCase())) || keys.find((x) => x.split(/(?=[A-Z])/)[0] === base.split(/(?=[A-Z])/)[0]);
    if (!k) return all;
    const v = params[k];
    if (typeof v !== 'number') return String(v);
    const n = pct ? (k.endsWith('Mult') && v > 1 ? (v - 1) * 100 : v * 100) : v;
    return String(Math.round(n * 10) / 10);
  });
}
const families = Object.values(P.PET_FAMILIES).map((f) => {
  let atMax = null;
  try { atMax = P.formatFamilyPassive(f.id, 'mythic', P.PET_MAX_LEVEL); } catch (e) { atMax = null; }
  return {
    id: f.id, name: f.name, slug: slug(`${f.name} (pet family)`), identity: f.identity, passive: f.passiveLabel,
    passiveMax: atMax ? atMax.valueText : null, domain: f.domain,
    mastery: f.mastery ? { name: f.mastery.name, text: fillPerk(f.mastery.description, f.mastery.params) } : null,
    pets: P.PET_ROSTER.filter((p) => p.familyId === f.id).map((p) => ({ id: p.id, name: p.name, tier: p.tier })),
  };
});
const petRules = {
  maxLevel: P.PET_MAX_LEVEL, carryUnlockLevel: P.PET_CARRY_UNLOCK_LEVEL, carryMinRarity: P.PET_CARRY_MIN_RARITY,
  rarityEffect: P.PET_RARITY_EFFECTIVENESS, carryStrength: P.PET_CARRY_EFFECT_STRENGTH_BY_RARITY,
  // (1.0.11: Legendary variant families no pet can carry - no effect on a pet)
  carryBlocked: Array.from(M.variants.PET_CARRY_BLOCKED_FAMILIES || []).map((f) => M.variants.VARIANT_FAMILY_LABEL[f] || f),
};

// ---------- dungeons, runes ----------
const meta = engine.meta();
const dg = meta.dungeons || {};
const dungeons = (dg.dungeons || []).map((d) => {
  const def = M.dgDefs.getDungeonDef(d.id);
  const tpl = M.dgTemplates.DUNGEON_ENEMY_TEMPLATES;
  const ab = Object.values(M.dgAbilities.DUNGEON_ABILITIES).filter((a) => a && a.id);
  const abById = Object.fromEntries(ab.map((a) => [a.id, a]));
  const enemies = {};
  def.encounters.forEach((e) => (e.enemies || []).forEach((x) => {
    const t = tpl[x.templateId] || {};
    const cur = enemies[x.templateId] || { id: x.templateId, name: t.name || x.templateId, role: t.role || '', element: t.element || null, abilities: [] };
    (x.abilityIds || []).forEach((a) => { if (!cur.abilities.includes(a)) cur.abilities.push(a); });
    enemies[x.templateId] = cur;
  }));
  const usedAb = [...new Set(Object.values(enemies).flatMap((e) => e.abilities))];
  return {
    id: d.id, name: d.name, slug: slug(d.name), description: d.description, baselineDepth: d.baselineDepth,
    chambers: def.encounters.map((e, i) => ({
      n: i + 1, type: e.type, checkpointAfter: !!e.checkpointAfter, reward: e.rewardChance,
      enemies: (e.enemies || []).map((x) => ({ name: (tpl[x.templateId] || {}).name || x.templateId, count: x.count || 1 })),
    })),
    enemies: Object.values(enemies),
    abilities: usedAb.map((id) => ({ id, title: titleCase((abById[id] || {}).title || id), body: (abById[id] || {}).body || '', enemies: Object.values(enemies).filter((e) => e.abilities.includes(id)).map((e) => e.name) })),
  };
});
const runes = (dg.runes || []).map((r) => {
  const g = (DUNGEONS.runes || []).find((x) => x[0].toLowerCase() === String(r.name).toLowerCase()) || [];
  // (its value at every level, the game's dungeonRuneValue, in %)
  const values = [];
  for (let l = 1; l <= M.dgRunes.DUNGEON_RUNE_MAX_LEVEL; l++) values.push(Math.round(M.dgRunes.dungeonRuneValue(r.id, l) * 10000) / 100);
  return { id: r.id, name: r.name, slug: slug(`${r.name} (rune)`), role: r.role, color: r.color, range: g[2] || null, text: g[3] || '', values };
});
// Duplicates to go from level N to N+1 (dungeonRuneDupesForNextLevel).
const runeDupes = [];
for (let l = 1; l < M.dgRunes.DUNGEON_RUNE_MAX_LEVEL; l++) runeDupes.push(M.dgRunes.dungeonRuneDupesForNextLevel(l));
const dungeonRules = {
  levelHp: DUNGEONS.levelHp, levelDamage: DUNGEONS.levelDamage, maxLevel: DUNGEONS.maxLevel, elite: DUNGEONS.elite, boss: DUNGEONS.boss, finalBoss: DUNGEONS.finalBoss,
  abilityPerLevel: DUNGEONS.abilityPerLevel, abilityMax: DUNGEONS.abilityMax, checkpointHeal: DUNGEONS.checkpointHeal, checkpointRevive: DUNGEONS.checkpointRevive,
  runeMaxLevel: dg.runeMaxLevel || 10, runeDupes,
  // Season 2 (1.0.10.79): levels stretched (DUNGEONS_LEVEL_STRETCH) - the
  // game's own multipliers at the levels shown, and old level -> new.
  stretch: M.dgConst.DUNGEONS_LEVEL_STRETCH || 1,
  levelTable: [1, 4, 10, 28, 46, 61, 88, 118].map((l) => ({ level: l, hp: M.dgConst.getDungeonHpMultiplier(l), dmg: M.dgConst.getDungeonDamageMultiplier(l), ability: M.dgConst.getDungeonAbilityDamageMultiplier(l), legacy: M.dgConst.dungeonLevelToLegacy(l) })),
};

// ---------- colours, quality, slots ----------
const quality = [70, 80, 90, 95, 99, 100].map((q) => { const d = QD.getQualityDisplay(q); return { from: q, label: d.label, color: d.color, stars: d.stars }; });
const shortLabel = Object.fromEntries(SLOT_ORDER.concat(['mythic']).map((s) => [TYPE_OF[s], String(SLOTL.tSlotShortLabel(s)).replace(/\d+$/, '')]));

const data = {
  meta: { gameVersion: '1.0.11', season2From: '1.0.10.79', generated: new Date().toISOString().slice(0, 10), depth: DEPTH, quality: QUALITY },
  colors: { rarity: COLORS.rarityColors, rarityLabel: COLORS.rarityLabels, affixText: AFFIX_TEXT.RARITY_AFFIX_TEXT, ui: COLORS.colors },
  quality, slotShort: shortLabel, slotTypes: SLOT_ORDER.map((s) => TYPE_OF[s]).concat(['Mythic']),
  items, stats, statuses, schools, archetypes, families,
  itemRules: { rarities: rarityInfo, pools: affixPools, values: affixValues, defense: defenseBy, rollTiers: (G.rollTier || {}).rows || [], legendaryMinDepth: DROP_RATES.legendaryMinDepth, mythicMinDepth: DROP_RATES.mythicMinDepth }, petRules, dungeons, runes, dungeonRules,
  arena: G.arena, constants: G.constants,
  drops: { anchors: DROP_RATES.anchors, commonFloor: DROP_RATES.commonFloor, legendaryMinDepth: DROP_RATES.legendaryMinDepth, mythicMinDepth: DROP_RATES.mythicMinDepth, quality: DROP_RATES.quality, qualityFloor: DROP_RATES.qualityFloor, eggs: DROP_RATES.eggs, eggMaxPerType: DROP_RATES.eggMaxPerType },
  packs: SEASON_PACKS, temper: DUNGEONS.temper,
  // The community rules every player accepts in the game (a modal since
  // 1.0.10.21; COMMUNITY_RULES_MIN_DEPTH: shown from that depth).
  rules: Object.assign({ version: RULES.COMMUNITY_RULES_VERSION, minDepth: RULES.COMMUNITY_RULES_MIN_DEPTH }, RULES.COMMUNITY_RULES),
};

// ---------- progression, shop and cosmetics ----------
// Game modules: Arena ladder (1532 / 1534), Arena fight rules (2163),
// season rewards (3042), depth (2134 / 2196 / 2197 / 2225), loot and dust
// (2141 / 2142 / 2144 / 2264), mastery procs (2172), Raid (2151 / 2293 /
// 3157), medals (1530 / 1531), shop (1610 / 2518), cosmetics (1529 / 1609
// / 2127 / 2129 / 2227 / 2228 / 2229) and the game's English texts (1536).
const EN = modWith('I18N_NAMESPACES').default.options.resources.en;
const tx = (p, vars) => {
  let v = p.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof v !== 'string') return '';
  Object.entries(vars || {}).forEach(([k, x]) => { v = v.split(`{{${k}}}`).join(String(x)); });
  return v;
};
// Arena healing fade, read off the game's own curve (getArenaV2HealDampenMult):
// the first round it bites, the first round it is 0, the step per round.
// (ARENA_V2_PACING since 1.0.10.78; ARENA_V2_HEAL_DAMPEN_* before.)
function arenaDampen() {
  const A = modWith('getArenaV2HealDampenMult');
  const m = (r) => Number(A.getArenaV2HealDampenMult(r));
  let start = null, zero = null;
  for (let r = 1; r <= 60; r++) { const v = m(r); if (start == null && v < 1) start = r; if (zero == null && v <= 0) { zero = r; break; } }
  return { dampenStart: start, dampenZero: zero, dampenStep: start ? Math.round((1 - m(start)) * 1000) / 1000 : 0 };
}
const LAD = modWith('ARENA_LP_PER_DIVISION'), LP = modWith('ARENA_LP_WIN_MIN'), AV2 = modWith('ARENA_V2_DEPTH'), DUELS = modWith('deriveArenaRoundSeed'), SEASONREW = modWith('ARENA_V2_SEASON_REWARD_CONFIG');
const DEPTHM = modWith('DEPTH_MILESTONES'), DBOSS = modWith('DEPTH_BOSS_INTERVAL'), BTRAIT = modWith('BOSS_TRAIT_MIN_DEPTH'), DREW = modWith('DEPTH_REWARD_MILESTONES');
// (depth 200,000 and deeper: a list of its own since 1.0.10.35)
const DEPTH_REWARDS = DREW.DEPTH_REWARD_MILESTONES.concat(modWith('DEEP_DEPTH_REWARD_MILESTONES').DEEP_DEPTH_REWARD_MILESTONES);
// Depth Adventure (live since 1.0.10.45): rooms, regions, Guardians -
// its constants sit in several modules, gathered here by name.
const DA = Object.fromEntries(['DA_GUARDIANS', 'ASCENDANT_REWARDS', 'DA_ASCENDANT', 'DA_REGION_REWARDS', 'DA_REGION_SIZE', 'DA_REGION_THEMES', 'DA_DEEP_THEMES',
  'DA_REGION_BANDS', 'DA_REGION_MODIFIER_VALUES', 'DA_ENEMY_TRAITS', 'DA_BOSS_ABILITIES', 'DA_GATEKEEPER_TIERS', 'DA_RULE_UNLOCKS', 'DA_ROOM_INTERVAL',
  'DA_ROOM_WEIGHTS', 'DA_ROOM_META', 'DA_REPEAT_SECOND_MULT', 'DA_TIER', 'DA_TIER_ORDER', 'DA_VAULT', 'DA_POTIONS', 'DA_POTION_ORDER', 'DA_POTION_OFFER_COUNT',
  'DA_MAX_ACTIVE_POTIONS', 'DA_POTION_DURATION_RANGE', 'DA_POTION_VARIANCE', 'DA_INTRO_ROOMS', 'DA_ROOMS_REGULAR_FROM', 'DA_ROOM_DEPTH_BONUS_MAX_SHARE', 'DA_CHASE_DROPS_FROM_DEPTH', 'DA_MASTERY_POTIONS_FROM', 'DA_EARLY_CURVE', 'DA_SHRINES', 'DA_SHRINE_ORDER', 'DA_ELITE', 'DA_FORGE_MAX_TEMPER_PCT', 'DA_RIFT', 'DA_RIFT_ORDER', 'DA_RIFT_META']
  .map((k) => [k, modWith(k)[k]]));
const TROPHY = modWith('TROPHY_RANKS');
const PACKS = modWith('LOOT_PACKS'), ECON = modWith('RARITIES'), UNIQ = modWith('UNIQUE_ITEM_DEFS'), PROC = modWith('LEGENDARY_SPELL_EFFECTS');
const RPERK = modWith('RAID_LEVEL_PERKS'), RAID = modWith('RAID_MAX_MEMBERS'), RGOAL = modWith('RAID_DAILY_GOAL'), MEDAL = modWith('ACHIEVEMENT_CATEGORIES'), RANKMEDAL = modWith('ARENA_RANK_MEDAL_TRACKS');
const PRICE = modWith('THEME_PACK_PRICE_LABEL'), STORE = modWith('THEME_STORE_PACKS'), PLAYERNAME = modWith('DISPLAY_NAME_MIN');
const RANKCARD = modWith('ARENA_RANK_CARD_PREVIEW_TIERS'), THEMES = modWith('THEME_CATALOG'), TPACK = modWith('THEME_PACKS'), CARDOPT = modWith('DEFAULT_PROFILE_CARD_PREFS'), REVEAL = modWith('REVEAL_BACKGROUND_CATALOG'), COSM = modWith('PLAYER_COSMETIC_CATALOG'), SHOPC = modWith('SHOP_COSMETIC_KIND_ORDER'), CARDS = modWith('DEFAULT_PROFILE_CARD_STYLE_ID');

const eggName = (id) => (UNIQ.UNIQUE_ITEM_DEFS[id] || {}).name || id;
const cosmeticLabel = (id) => {
  if (CARDS.PROFILE_CARD_STYLE_CATALOG[id]) return CARDS.PROFILE_CARD_STYLE_CATALOG[id].label + ' card';
  if (REVEAL.REVEAL_BACKGROUND_CATALOG[id]) return REVEAL.REVEAL_BACKGROUND_CATALOG[id].label + ' reveal';
  const c = COSM.PLAYER_COSMETIC_CATALOG[id];
  if (c) return c.kind === 'title' ? `Title: ${tx('content.cosmetics.' + id) || c.label}` : `${c.label} ${c.kind}`;
  const n = CARDOPT.PROFILE_CARD_NAME_COLOR_OPTIONS.find((x) => x.requiresCosmeticId === id || 'color_' + x.id === id);
  if (n) return n.label + ' name color';
  const k = CARDOPT.PROFILE_CARD_CORNER_FRAME_OPTIONS.find((x) => x.requiresCosmeticId === id);
  if (k) return k.label + ' corners';
  return id;
};

const tierLabel = (t) => LAD.ARENA_TIER_LABELS[t] || titleCase(t);
data.ladder = {
  tiers: LAD.ARENA_TIERS.map((t) => ({ id: t, label: tierLabel(t), divisional: LAD.ARENA_DIVISIONAL_TIERS.includes(t), lp: LAD.ARENA_LP_PER_TIER[t] })),
  divisions: LAD.ARENA_DIVISIONS.map((d) => LAD.ARENA_ROMAN_DIVISIONS[d]),
  demotionBuffer: LAD.ARENA_DEMOTION_LP_BUFFER, startMmr: LAD.ARENA_DEFAULT_MMR,
  lp: { winMin: LP.ARENA_LP_WIN_MIN, winMax: LP.ARENA_LP_WIN_MAX, lossMin: LP.ARENA_LP_LOSS_MIN, lossMax: LP.ARENA_LP_LOSS_MAX, even: LP.ARENA_LP_EVEN_MATCH, upsetPerMmr: LP.ARENA_LP_UPSET_BONUS_PER_MMR, mmrTiers: LP.ARENA_MMR_DIFF_LP_TIERS },
  match: { tierGap: LAD.ARENA_MATCHMAKING_MAX_TIER_GAP, powerRatio: LAD.ARENA_MATCHMAKING_MAX_POWER_RATIO, relaxedPowerRatio: LAD.ARENA_MATCHMAKING_RELAXED_POWER_RATIO, defenseCap: LAD.ARENA_DEFENSE_DAILY_LOSS_CAP, queueCooldown: AV2.ARENA_V2_QUEUE_COOLDOWN_SECONDS },
  elite: LAD.ARENA_ELITE_SLOT_TIERS,
  fight: { depth: AV2.ARENA_V2_DEPTH, hpMult: AV2.ARENA_V2_HP_MULT, resistCap: AV2.ARENA_V2_RESIST_CAP, maxRounds: AV2.ARENA_V2_MAX_ROUNDS, ...arenaDampen(), reflect: AV2.ARENA_V2_REFLECT_TUNING, petXp: DUELS.ARENA_V2_PET_XP_PER_FIGHT },
  seasonRewards: ['challenger', 'grandmaster', 'master', 'diamond', 'platinum', 'participant'].filter((t) => SEASONREW.ARENA_V2_SEASON_REWARD_CONFIG[t]).map((t) => {
    const r = SEASONREW.ARENA_V2_SEASON_REWARD_CONFIG[t];
    return { tier: t === 'participant' ? 'Everyone else who played' : tierLabel(t), cosmetics: r.cosmetics.map(cosmeticLabel), eggs: r.eggs.map(eggName), perfectReforges: r.perfectReforges || 0, dust: r.dust || 0 };
  }),
  seasons: tx('content.arenaGlossary.arena-seasons.description'),
};

const traitEl = { bleed: 'Bleed', poison: 'Poison', fire: 'Fire', lightning: 'Lightning', frost: 'Frost', cold: 'Frost' };
data.depth = {
  pools: DEPTHM.DEPTH_MILESTONES.map((m) => ({ depth: m.depth, label: m.label })),
  boss: { every: DBOSS.DEPTH_BOSS_INTERVAL, mult: DBOSS.DEPTH_BOSS_STAT_MULT, legEarly: DBOSS.DEPTH_BOSS_LEGENDARY_CHANCE_EARLY, legLate: DBOSS.DEPTH_BOSS_LEGENDARY_CHANCE_LATE, lateFrom: DBOSS.DEPTH_BOSS_LATE_TIER_DEPTH, hints: [tx('common.lootOdds.hintBossEarly'), tx('common.lootOdds.hintBossLate'), tx('common.lootOdds.hintBossClaimed'), tx('common.lootOdds.firstClear')] },
  traits: { from: BTRAIT.BOSS_TRAIT_MIN_DEPTH, list: BTRAIT.BOSS_TRAITS.map((b) => ({ name: b.name, blurb: b.blurb, color: b.color, school: traitEl[b.element] || null, bosses: b.names })) },
  rewards: DEPTH_REWARDS.map((m) => ({ depth: m.depth, label: tx('content.depthMilestones.' + m.id) || m.label, dust: m.dustBase, rewards: Object.entries(m.rewards || {}).map(([k, id]) => (k === 'nameColorId' ? (CARDOPT.PROFILE_CARD_NAME_COLOR_OPTIONS.find((x) => x.id === id) || { label: id }).label + ' name color' : cosmeticLabel(id))) })),
  oldGearMult: modWith('SEASON_OLD_GEAR_MULT').SEASON_OLD_GEAR_MULT,
};

const MASTERY_OF = { frost: 'Frost', shadow: 'Shadow', fire: 'Fire', poison: 'Poison', lightning: 'Lightning', bleed: 'Bleed', vampire: 'Vampire', thorns: 'Thorns', holy: 'Holy', execute: 'Execute' };
data.procs = {
  legendary: PROC.LEGENDARY_PROC_SYSTEM_NOTE, baseChance: PROC.LEGENDARY_BASE_PROC_CHANCE, kinds: PROC.PROC_KIND_LABELS,
  mastery: Object.fromEntries(Object.entries(PROC.MASTERY_PROC_DETAILS).map(([k, v]) => [(MASTERY_OF[k] || titleCase(k)) + ' Mastery', v])),
  systems: ['proc', 'mastery-procs'].map((k) => ({ name: tx(`content.gameSystems.${k}.name`), desc: tx(`content.gameSystems.${k}.description`), when: tx(`content.gameSystems.${k}.triggers`) })),
};

// Raid perks: the value of each perk from the level it changes.
const perkNum = (p) => Number((String(p.description).match(/[\d.]+/) || [0])[0]);
const perkCats = ['dust', 'auto_run', 'xp_bonus', 'dust_bonus', 'rarity_bonus'];
const perkRows = [];
const cur = {};
[...new Set(RPERK.RAID_LEVEL_PERKS.map((p) => p.level))].sort((a, b) => a - b).forEach((lvl) => {
  RPERK.RAID_LEVEL_PERKS.filter((p) => p.level === lvl).forEach((p) => { cur[p.category] = perkNum(p); });
  perkRows.push([lvl].concat(perkCats.map((c) => cur[c] || 0)));
});
data.raid = {
  maxMembers: RAID.RAID_MAX_MEMBERS, name: [RAID.RAID_NAME_MIN, RAID.RAID_NAME_MAX], descMax: RAID.RAID_DESCRIPTION_MAX,
  roles: Object.values(RAID.RAID_ROLE_LABELS), tags: modWith('RAID_PLAYSTYLE_TAGS').RAID_PLAYSTYLE_TAGS.map((t) => titleCase(t)),
  // (raidXpForLevel is the curve the game levels by; RAID_LEVEL_THRESHOLDS is no longer used)
  curve: { base: RAID.RAID_XP_CURVE_BASE, exp: RAID.RAID_XP_CURVE_EXPONENT }, xpAt: [2, 3, 4, 5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120].map((l) => [l, RAID.raidXpForLevel(l)]),
  lootXp: RAID.RAID_LOOT_XP, duelXp: DUELS.DUEL_RAID_XP_FOR_WINS,
  perkCats: perkCats.map((c) => ({ id: c, title: tx('common.raid.perks.titles.' + c), desc: tx('common.raid.perks.descriptions.' + c, { count: 'N' }) })),
  perkRows, maxPerkLevel: Math.max(...RPERK.RAID_LEVEL_PERKS.map((p) => p.level)), dripMaxHours: modWith('MAX_RAID_DUST_DRIP_ACCRUAL_MS').MAX_RAID_DUST_DRIP_ACCRUAL_MS / 3600000,
  goal: { label: RGOAL.RAID_DAILY_GOAL.label, target: RGOAL.RAID_DAILY_GOAL.target, desc: RGOAL.RAID_DAILY_GOAL.description, reward: RGOAL.RAID_DAILY_GOAL_REWARD.description },
  texts: { about: tx('common.raid.signInBody'), join: tx('common.raid.joinModal.subtitle', { max: RAID.RAID_MAX_MEMBERS }), joinMode: tx('common.raid.settings.joinModeHint'), roadmap: tx('common.raid.perks.summary.unlockRoadmap'), infinite: tx('common.raid.perks.infiniteHint'), tag: tx('common.raid.validation.tagFormat') },
};

const allMedals = MEDAL.ACHIEVEMENT_TRACKS.concat(RANKMEDAL.ARENA_RANK_MEDAL_TRACKS.filter((t) => !MEDAL.ACHIEVEMENT_TRACKS.some((x) => x.id === t.id)));
data.medals = {
  subtitle: tx('common.medals.subtitle'),
  categories: MEDAL.ACHIEVEMENT_CATEGORIES.filter((c) => c.id !== 'all').map((c) => ({ id: c.id, label: c.label })),
  tracks: allMedals.map((t) => ({ id: t.id, category: t.category, title: tx(`content.achievements.${t.id}.title`) || t.title, desc: tx(`content.achievements.${t.id}.description`) || t.description, unit: t.progressUnit, arena: t.progressFormat === 'arenaRank', tiers: t.tiers.map((x) => ({ at: x.threshold, dust: x.dust || 0, label: x.label || '' })) })),
};

data.dust = {
  salvage: ECON.SALVAGE_DUST, defeat: ECON.DEFEAT_DUST_REWARD, arenaWin: ECON.ARENA_WIN_DUST_REWARD,
  duel: { base: ECON.DUEL_DUST_BASE, per50: ECON.DUEL_DUST_PER_50_PEAK, factor: ECON.DUEL_DUST_SCORE_FACTOR },
  petDupe: modWith('PET_DUPE_DUST').PET_DUPE_DUST, packs: PACKS.LOOT_PACKS.concat(PACKS.TARGETED_LOOT_PACKS).map((p) => ({ name: p.name, tagline: p.tagline, dust: p.dustCost })),
  salvageCap: [modWith('SALVAGE_QUALITY_CAP_MIN').SALVAGE_QUALITY_CAP_MIN, modWith('SALVAGE_QUALITY_CAP_MIN').SALVAGE_QUALITY_CAP_MAX, modWith('SALVAGE_QUALITY_CAP_MIN').SALVAGE_QUALITY_CAP_DEFAULT],
  shopHint: tx('common.cosmeticShop.hint'), huntBlocked: tx('common.cosmeticShop.huntBlocked'),
};

// (an event's own numbers become words; this page is about Hunts in general)
const H = (k, v) => tx('common.huntInfo.' + k, v)
  .replace(/After all a set number of runs/g, 'After all your runs').replace(/when your a set number of runs/g, 'when your runs').replace(/when your a set number of rounds/g, 'when your rounds')
  .replace(/a a set number of-round/g, 'a fixed-length').replace(/^the hunt boss/, 'The hunt boss').replace(/Reach Depth the target/g, 'Reach the target depth');
const any = { dust: 'a set amount of', runs: 'a set number of', boss: 'the hunt boss', attempts: 'a set number of', rounds: 'a set number of', lives: 'a few', maxDepth: 'the target' };
data.hunt = {
  what: H('whatIsBody', any), build1: H('buildBody1', any), build2: H('buildBody2'),
  boss: H('bossSumBody', any), community: H('bossCommunityBody', any), best: H('bossBestBody', any), frontier: H('scoringFrontierBody', any), rounds: H('scoringRoundsBody', any), roundsBuild: H('buildBodyRounds', any),
  hardcore: { what: H('hardcoreWhatIsBody', any), rules: H('hardcoreRulesBody'), board: H('hardcoreLeaderboardBody') },
  rewards: { classic: H('rewardsIntroClassic'), hardcore: H('rewardsIntroHardcore'), frontier: H('rewardsIntroFrontier'), note: H('rewardsNote'), season: H('rewardsSeasonNote'), body2: H('rewardsBody2'), raid: H('raidRewardsIntro') },
  tiers: ['winner', 'top3', 'top10', 'top25', 'participant'].map((k) => H('rewardTier.' + k)), raidTiers: ['first', 'top3', 'top5'].map((k) => H('raidRewardTier.' + k)),
  leaving: H('leavingBody'), autoSalvage: tx('common.autoSalvage.hintHunt'),
};

const plusPerks = ['plusPerkLoadouts', 'plusPerkStash', 'plusPerkSearch', 'plusPerkBulk', 'plusPerkQuality', 'plusPerkBadge'].map((k) => tx('common.shop.' + k));
data.shop = {
  plus: { title: tx('common.shop.plusTitle'), tagline: tx('common.shop.plusTagline'), perks: plusPerks, gifts: Object.values(STORE.GIFT_PRODUCTS).filter((g) => /plus/.test(g.productId)).map((g) => g.label) },
  themes: STORE.THEME_STORE_PACK_LIST.map((t) => { const p = TPACK.THEME_PACKS[t.themeId] || {}; const th = THEMES.THEME_CATALOG[t.themeId] || {}; return { id: t.themeId, label: t.label, desc: th.description || '', card: (CARDS.PROFILE_CARD_STYLE_CATALOG[p.cardStyleId] || {}).label, border: (COSM.PLAYER_COSMETIC_CATALOG[p.borderId] || {}).label, font: ((CARDOPT.PROFILE_CARD_FONT_OPTIONS.find((f) => f.id === (p.prefs || {}).fontId)) || {}).label, nameColor: ((CARDOPT.PROFILE_CARD_NAME_COLOR_OPTIONS.find((f) => f.id === (p.prefs || {}).nameColorId)) || {}).label, corner: ((CARDOPT.PROFILE_CARD_CORNER_FRAME_OPTIONS.find((f) => f.id === (p.prefs || {}).cornerFrame)) || {}).label }; }),
  themesHint: tx('common.shop.themesHint'),
  items: [
    { name: tx('common.shop.loadoutSlotTitle'), what: tx('common.shop.loadoutSlotBody'), price: PRICE.LOADOUT_SLOT_PRICE_LABEL },
    { name: tx('common.shop.stashTitle'), what: tx('common.shop.stashBuyBody'), price: PRICE.STASH_PRICE_LABEL },
    { name: tx('common.shop.playerRenameTitle'), what: tx('common.shop.playerRenameBody') + ` (${PLAYERNAME.MAX_PLAYER_NAME_CHANGES === 1 ? 'the first change is free' : PLAYERNAME.MAX_PLAYER_NAME_CHANGES + ' free changes'})`, price: PRICE.PLAYER_RENAME_PRICE_LABEL },
    { name: tx('common.shop.raidRenameTitle'), what: tx('common.shop.raidRenameBody'), price: PRICE.RAID_RENAME_PRICE_LABEL },
  ],
  themePrice: PRICE.THEME_PACK_PRICE_LABEL, previewRuns: tx('common.shop.previewStartedBody', { runs: 2 }),
  stash: { intro: tx('common.shop.stashIntro'), plus: tx('common.shop.stashPlusBody'), groups: tx('common.stash.groupsExplainer'), over: tx('common.stash.overCapacity'), lapsed: tx('common.stash.lockedPlus') },
  gifts: Object.values(STORE.GIFT_PRODUCTS).map((g) => g.label),
  autoSalvage: { free: tx('common.autoSalvage.hintFree'), plus: tx('common.autoSalvage.hintPlus') },
};

// Every cosmetic with how it looks (the game's own colours) and where it
// comes from.
const passAt = { color_moonstone: 8, border_tidebreak: 18, corner_rivets: 25, reveal_starfall: 28, card_style_starlit: 38, reveal_radiance: 50 };
const dustPrice = { nameColor: 5000, corner: 5000, border: 25000, revealBg: 25000, cardStyle: 100000 };
const themeOf = (id) => Object.values(TPACK.THEME_PACKS).find((p) => p.cardStyleId === id || p.borderId === id);
const depthOf = (id) => DEPTH_REWARDS.find((m) => Object.values(m.rewards || {}).includes(id));
// Depth Adventure: a Guardian's trophy title, region and Ascendant rewards
const trophyTitle = TROPHY.TROPHY_RANKS.find((r) => r.id === TROPHY.TROPHY_TITLE_RANK);
function daSourceOf(id) {
  const g = DA.DA_GUARDIANS.find((x) => x.titleId === id);
  if (g) return `Depth Adventure: ${trophyTitle.label} trophy of ${g.name} (${trophyTitle.kills} kills)`;
  const r = DA.DA_REGION_REWARDS.cosmetics.find((x) => x.cosmeticId === id);
  if (r) return `Depth Adventure: every ${r.every}th region cleared`;
  const a = DA.ASCENDANT_REWARDS.find((x) => x.cosmeticId === id);
  if (a) return `Depth Adventure: ${a.finds} Ascendant Guardians found`;
  return '';
}
const arenaOf = (id) => Object.entries(SEASONREW.ARENA_V2_SEASON_REWARD_CONFIG).find(([, r]) => r.cosmetics.includes(id));
const huntOf = (id) => /^title_hunt\d+_/.test(id);
const shopIds = SHOPC.ALL_SHOP_AND_PASS_COSMETIC_IDS;
// Season boards (1.0.10.78): the Dungeons and Depth boards pay a title, a
// profile card and a border for #1 / top 3 / top 10 / top 25; Dungeons
// also a title for everyone who took part. The collection and quality
// titles come in the same fours, but the game data does not say yet what
// earns them.
const SEASONB = (() => { try { return modWith('DUNGEON_RANK_TITLE_IDS'); } catch (e) { return null; } })();
const PLACE = { top1: '#1', top3: 'top 3', top10: 'top 10', top25: 'top 25' };
function seasonBoardOf(id) {
  if (!SEASONB) return '';
  for (const [board, keys] of [['Dungeons', ['DUNGEON_RANK_TITLE_IDS', 'DUNGEON_RANK_CARD_STYLE_IDS', 'DUNGEON_RANK_BORDER_IDS']], ['Depth', ['DEPTH_RANK_TITLE_IDS', 'DEPTH_RANK_CARD_STYLE_IDS', 'DEPTH_RANK_BORDER_IDS']]]) {
    for (const k of keys) { const e = Object.entries(SEASONB[k] || {}).find(([, v]) => v === id); if (e) return `${board} season board reward (${PLACE[e[0]] || e[0]})`; }
  }
  if (id === SEASONB.DUNGEON_PARTICIPANT_TITLE_ID) return 'Dungeons season reward (everyone who took part)';
  if (/^title_(collection|quality)_/.test(id)) return 'Season reward (what earns it is not in the game data yet)';
  return '';
}
function sourceOf(id, kind, extra) {
  const sb = seasonBoardOf(id); if (sb) return sb;
  if (passAt[id]) return `Season Pass LV ${passAt[id]} (limited)`;
  if (shopIds.includes(id) && dustPrice[kind]) return `Dust shop · ${dustPrice[kind].toLocaleString('en-US')} Dust`;
  const th = themeOf(id); if (th) return `${(THEMES.THEME_CATALOG[th.themeId] || {}).label} theme pack`;
  const dp = depthOf(id); if (dp) return `Depth ${dp.depth.toLocaleString('en-US')} reward`;
  const da = daSourceOf(id); if (da) return da;
  const ar = arenaOf(id); if (ar) return `Arena season reward (${tierLabel(ar[0])})`;
  if (huntOf(id)) return 'Hunt reward (limited)';
  if (/^title_challenge_/.test(id)) return 'Weekly Challenge reward';
  if (/founder/.test(id)) return 'Founders (limited)';
  if (/^title_first_/.test(id)) return 'First to reach the rank (limited)';
  return extra || '';
}
const themePack = (id) => (THEMES.THEME_CATALOG[id] ? `${THEMES.THEME_CATALOG[id].label} theme pack` : '');
const unlockText = (u, id, kind) => {
  if (!u) return sourceOf(id, kind);
  if (u.type === 'depth') return `Reach Depth ${Number(u.minDepth).toLocaleString('en-US')}`;
  if (u.type === 'locked') return `${u.reason || 'Not available'} (locked in this game version)`;
  if (u.type === 'grant') return themePack(u.cosmeticId) || sourceOf(u.cosmeticId, kind);
  return sourceOf(id, kind, 'Free');
};
data.cosmetics = {
  shopKinds: SHOPC.SHOP_COSMETIC_KIND_ORDER.map((k) => ({ id: k, label: tx('common.cosmeticShop.kind.' + k), price: dustPrice[k] })),
  themes: Object.values(THEMES.THEME_CATALOG).filter((t) => (t.unlock || {}).type !== 'locked' && (t.showInSettings !== false || (t.unlock || {}).type === 'depth')).map((t) => ({ id: t.id, label: t.label, desc: t.description, palette: t.palette, chrome: t.chrome, source: unlockText(t.unlock, t.id, 'theme') })),
  // (a card is drawn as the game's PlayerProfileCard: the theme pack's font
  // and name colour on its own card, the rank's on an Arena card)
  // (Game Boy, locked in the game, is left out; The Descent is locked too
  // but is the Season 1 Battle Pass Lv.40 reward the game names)
  cards: Object.values(CARDS.PROFILE_CARD_STYLE_CATALOG).filter((c) => (c.unlock || {}).type !== 'locked' || c.id === 'card_style_descent').map((c) => {
    const pack = Object.values(TPACK.THEME_PACKS).find((t) => t.cardStyleId === c.id);
    const tier = Object.keys(RANKCARD.ARENA_RANK_CARD_STYLE_IDS).find((t) => RANKCARD.ARENA_RANK_CARD_STYLE_IDS[t] === c.id) || null;
    const nameColorId = pack ? pack.prefs.nameColorId : tier ? RANKCARD.ARENA_RANK_CARD_NAME_COLOR_IDS[tier] : null;
    const nameColor = nameColorId ? (CARDOPT.PROFILE_CARD_NAME_COLOR_OPTIONS.find((x) => x.id === nameColorId) || {}).color : null;
    const font = c.id === 'card_style_descent' ? 'Audiowide' : pack ? (CARDOPT.PROFILE_CARD_FONT_OPTIONS.find((f) => f.id === pack.prefs.fontId) || {}).label : 'Kode Mono';
    return { id: c.id, label: c.label, desc: c.description, bg: c.background, border: c.border, text: c.textPrimary, muted: c.textMuted, title: c.titleColor, accent: c.accent, wash: c.wash || null, nameColor: nameColor || null, font, tier, limited: !!c.limited, source: c.id === 'card_style_descent' ? 'Season Pass LV 40 (Season 1, limited; the game still has it locked)' : unlockText(c.unlock, c.id, 'cardStyle') };
  }),
  descent: modWith('DESCENT_MAGENTA'),
  chrome: Object.fromEntries(Object.entries(modWith('darkPalette')).filter(([, v]) => typeof v === 'string')),
  rankCards: { palettes: RANKCARD.ARENA_RANK_CARD_PALETTES, titles: RANKCARD.ARENA_RANK_CARD_TITLES, lp: RANKCARD.ARENA_RANK_CARD_LP },
  // Season board cards (1.0.10.78, DungeonRankCardChrome / DepthRankCardChrome):
  // the game's background and palettes, and each placing's settings (module
  // constants of the chrome, copied from the bundle)
  seasonCards: SEASONB ? {
    dungeon: { bg: SEASONB.DUNGEON_RANK_CARD_BG, palettes: SEASONB.DUNGEON_RANK_CARD_PALETTES, ids: SEASONB.DUNGEON_RANK_CARD_STYLE_IDS,
      configs: { top1: { brick: 0.13, gate: 0.55, portal: 0.32, raise: 0.62, rayCount: 9, rayOpacity: 0.1, wallGlow: 0.14, torches: true, torchGlow: 0.3, gem: true, emberCount: 6, sheen: true, innerAccent: true, vivid: true },
        top3: { brick: 0.11, gate: 0.45, portal: 0.22, raise: 0.38, rayCount: 7, rayOpacity: 0.06, wallGlow: 0.09, torches: true, torchGlow: 0.22, gem: true, emberCount: 3, sheen: false, innerAccent: false, vivid: true },
        top10: { brick: 0.09, gate: 0.34, portal: 0.12, raise: 0.16, rayCount: 0, rayOpacity: 0, wallGlow: 0.05, torches: true, torchGlow: 0.14, gem: false, emberCount: 0, sheen: false, innerAccent: false, vivid: false },
        top25: { brick: 0.07, gate: 0.24, portal: 0.04, raise: 0, rayCount: 0, rayOpacity: 0, wallGlow: 0, torches: false, torchGlow: 0, gem: false, emberCount: 0, sheen: false, innerAccent: false, vivid: false } } },
    depth: { bg: SEASONB.DEPTH_RANK_CARD_BG, palettes: SEASONB.DEPTH_RANK_CARD_PALETTES, ids: SEASONB.DEPTH_RANK_CARD_STYLE_IDS,
      configs: { top1: { ringCount: 8, ring: 0.42, core: 0.4, beamCount: 3, beamOpacity: 0.09, spikesTop: 1, spikesBottom: 1, ticks: true, haze: 0.12, rippleCount: 2, moteCount: 6, sheen: true, innerAccent: true, vivid: true },
        top3: { ringCount: 7, ring: 0.34, core: 0.3, beamCount: 2, beamOpacity: 0.06, spikesTop: 1, spikesBottom: 1, ticks: false, haze: 0.08, rippleCount: 1, moteCount: 4, sheen: false, innerAccent: false, vivid: true },
        top10: { ringCount: 5, ring: 0.26, core: 0.18, beamCount: 1, beamOpacity: 0.04, spikesTop: 1, spikesBottom: 0, ticks: false, haze: 0.04, rippleCount: 0, moteCount: 2, sheen: false, innerAccent: false, vivid: false },
        top25: { ringCount: 4, ring: 0.18, core: 0.08, beamCount: 0, beamOpacity: 0, spikesTop: 0.6, spikesBottom: 0, ticks: false, haze: 0, rippleCount: 0, moteCount: 0, sheen: false, innerAccent: false, vivid: false } } },
  } : null,
  borders: Object.entries(COSM.PLAYER_COSMETIC_CATALOG).filter(([, c]) => c.kind === 'border').map(([id, c]) => ({ id, label: c.label, color: c.borderColor, width: c.borderWidth, limited: !!c.limited, source: sourceOf(id, 'border', 'Free') })),
  nameColors: CARDOPT.PROFILE_CARD_NAME_COLOR_OPTIONS.filter((c) => c.color && !c.hidden).map((c) => {
    const src = c.requiresCosmeticId ? (themePack(c.requiresCosmeticId) || sourceOf(c.requiresCosmeticId, 'nameColor')) : c.depthMilestoneId ? `Depth ${Number(c.depthMilestoneId.replace('depth_', '')).toLocaleString('en-US')} reward` : c.requiresBloodweb ? 'BLOODWEB theme pack' : c.limited ? `Arena season reward (${c.label})` : 'Free';
    return { id: c.id, label: c.label, color: c.color, source: src };
  }),
  corners: CARDOPT.PROFILE_CARD_CORNER_FRAME_OPTIONS.filter((c) => c.id !== 'none').map((c) => ({ id: c.id, label: c.label, source: c.requiresBloodweb ? 'BLOODWEB theme pack' : c.requiresArenaPrestige ? 'Arena season reward (limited)' : c.requiresCosmeticId ? (themePack(c.requiresCosmeticId) || sourceOf(c.requiresCosmeticId, 'corner')) : 'Free' })),
  reveals: Object.values(REVEAL.REVEAL_BACKGROUND_CATALOG).map((r) => ({ id: r.id, label: r.label, base: r.base, accent: r.accent || r.previewAccent, source: sourceOf(r.id, 'revealBg') })).concat(Object.values(REVEAL.THEME_REVEAL_CATALOG).map((r) => ({ id: r.id, label: r.label, base: ((THEMES.THEME_CATALOG[r.themeId] || {}).palette || {}).background, accent: ((THEMES.THEME_CATALOG[r.themeId] || {}).palette || {}).cta, source: `${r.label} theme pack` }))),
  fonts: CARDOPT.PROFILE_CARD_FONT_OPTIONS.filter((f) => f.id !== 'auto').map((f) => ({ label: f.label, source: f.requiresBloodweb ? 'BLOODWEB theme pack' : f.requiresCosmeticId ? themePack(f.requiresCosmeticId) : 'Free' })),
  titles: Object.entries(COSM.PLAYER_COSMETIC_CATALOG).filter(([, c]) => c.kind === 'title').map(([id, c]) => ({ label: tx('content.cosmetics.' + id) || c.label, source: sourceOf(id, 'title', 'Special reward') })),
  badges: Object.entries(COSM.PLAYER_COSMETIC_CATALOG).filter(([, c]) => c.kind === 'badge').map(([id, c]) => ({ label: c.label, source: 'Founders (limited)' })),
  hint: tx('common.cosmeticShop.hint'),
};
// Every list grouped by where it comes from (the page shows them in this
// order): free, depth rewards (by depth), Depth Adventure, Season Pass (by
// level), Dust shop, theme packs, Arena, the Dungeons and Depth season
// boards, other Season rewards, Hunts, Weekly Challenges, Founders / first
// to a rank, then the rest; within a group by its number, then as the game
// lists them.
{
  const SRC_ORDER = [/^Free$/, /^Depth [\d,]+ reward/, /^Depth Adventure/, /^Season Pass/, /^Dust shop/, /theme pack$/, /^Arena season reward/,
    /^Dungeons season/, /^Depth season board/, /^Season reward/, /^Hunt reward/, /^Weekly Challenge/, /^(Founders|First to reach)/];
  const rankOf = (src) => { const i = SRC_ORDER.findIndex((re) => re.test(src || '')); return i < 0 ? SRC_ORDER.length : i; };
  // (a reward for everyone after the placings)
  const numOf = (src) => { if (/everyone/.test(src || '')) return 1e9; const m = /(\d[\d,]*)/.exec(src || ''); return m ? Number(m[1].replace(/,/g, '')) : 0; };
  for (const k of ['titles', 'cards', 'borders', 'nameColors', 'corners', 'reveals', 'fonts']) {
    data.cosmetics[k] = data.cosmetics[k].map((x, i) => ({ x, i })).sort((a, b) => rankOf(a.x.source) - rankOf(b.x.source) || numOf(a.x.source) - numOf(b.x.source) || a.i - b.i).map((o) => o.x);
  }
}

// ---------- pages ----------
const pages = [];
const page = (title, kind, categories, body, ref) => pages.push({ slug: slug(title), title, kind, categories, ref: ref || null, body: body.trim() + '\n' });
const L = (t, label) => (label ? `[[${t}|${label}]]` : `[[${t}]]`);
const rarityName = (r) => titleCase(r);

page('Main Page', 'main', [], `
Welcome to the **Just Build Wiki** - the community reference for Just Loot: gear, effects, schools, pets, dungeons and every formula. Up to date with game version ${data.meta.gameVersion}; the articles are written by players.

{{mainpage}}
`);

page('Items', 'list', ['Items'], `
Every item has a **rarity**, a **slot**, a **Depth** and a **Quality**. Its lines (affixes) come from the slot's pool; the rarity sets how many and how strong. Values below are at **Depth ${DEPTH.toLocaleString('en-US')}**, **${QUALITY}% Quality**, middle roll - see [[Quality]] for the roll and the tiers.

## Rarities
{{rarities}}

## Affixes by item type
Which lines each kind of item can roll. Helm, Shoulders, Chest and Legs always add a fixed **Health** line, and armour adds **Defense** on top of its affixes.
{{affixpools}}

## Affix values by rarity
{{affixvalues}}

## Defense by rarity
{{defense}}

See [[Legendaries]] and [[Mythics]] for the unique items, [[Prismatic]] for their rainbow skins, [[Stats]] for what every line does.
`);
page('Prismatic', 'article', ['Items', 'Loot'], `
**Prismatic** is a rainbow-foil skin of a Legendary or Mythic item - a collectible look, not a stronger item.

## How you get one
- Every **Legendary** and **Mythic** drop has a small chance to unlock the **Prismatic version** of that item. The game does not publish the chances.
- The unlock is **permanent**: the item's Prismatic skin stays in your collection, which tracks your Legendaries, Mythics and Prismatic unlocks.
- When it happens the drop shows **✦ PRISMATIC SKIN UNLOCKED**.
- **Season 2:** your [[World Map|World Rank]] raises the chance - +${modWith('SEASON_MAP_WORLD_TUNING').SEASON_MAP_WORLD_TUNING.prismaticPerRankPct}% for every World Rank and +${modWith('SEASON_MAP_WORLD_TUNING').SEASON_MAP_WORLD_TUNING.prismaticPerCapitalPct}% for every capital you hold.
- **Leftovers from last season:** the Craft banner turns Shards left over from the Season before into Dust or **Prismatic pulls** - every pull has the same chance for a Prismatic as opening a Seeker Pack (no guarantee), and only for Prismatics you do not own yet.

## What changes
Only the look - stats, affixes and the effect are exactly those of the normal item.
- **Item card** (item details): the black fill becomes a holographic foil - purple, blue, green and gold bands over a starry galaxy, a light sweep crossing it and a shine that follows the tilt of the card (only a Prismatic card tilts). A **✦ PRISMATIC** badge sits on top, the slot and POWER labels turn white, the glow is about twice as wide, with more and bigger sparks and a purple shadow.
- **Equipment slot**: a light frame with a purple glow, purple, cyan and gold washes, a diagonal sweep and the ✦ mark.

### Item card
{{prismaticcards}}

### Equipment slot
{{prismatic}}

See [[Items]], [[Legendaries]] and [[Mythics]].
`);
page('Legendaries', 'list', ['Legendary'], `
Every Legendary item in the game, by slot (Mythics have their own page: [[Mythics]]).${VARIANTS_LIVE ? ' The Ancient, Fused and Cursed versions are listed under their slot with their tag; all of them with their drop rules: [[Legendary variants]].' : ''} Values on item pages are at **Depth ${DEPTH.toLocaleString('en-US')}** and **${QUALITY}% Quality** - the gear level of the Arena and Dungeons.

{{itemlist:legendary}}
`);
if (VARIANTS_LIVE) page('Legendary variants', 'list', ['Legendary', 'Effects'], `
A Legendary can drop as a **variant** of itself: the same slot, affixes and Score as the base item, with another effect and name.

- **Ancient** - reworks how the original effect works.
- **Cursed** - stronger, with a drawback. Only one Cursed item can be equipped at a time.
- **Fused** - mixes in a second school; some also grant a hybrid perk while equipped.
- **Capstone** (Season 2) - the top Legendary of a school: keeps the base effect and adds a capstone on top. Only one Capstone item can be equipped at a time.
- **[[Forged]]** (Season 2) - not a new item: any normal Legendary at 95%+ Quality with its effect 15% stronger.

## Drop chances
When a Legendary drops, it can turn into one of the kinds its school has unlocked (see below). Chance per Legendary drop:

| Kind | Chance |
| --- | --- |
${M.variantDrop.VARIANT_DROP.order.map((k) => `| ${k.charAt(0).toUpperCase() + k.slice(1)} | ${Math.round(M.variantDrop.VARIANT_DROP.shares[k] * 1000) / 10}% |`).join('\n')}

At most ${Math.round(M.variantDrop.VARIANT_DROP.maxTotal * 100)}% in total. Item codes made in the game export a variant as its base item.

## Unlocking them on the World Map
In Season 2 the [[Map bosses]] unlock the new kinds of Legendary, land by land: a land unlocks its school's Forged, Ancient, Cursed and Capstone items as you beat its island bosses, and a **border** between two lands unlocks their Fused items as you beat bosses in both. Which boss unlocks which item: **[[Variant unlocks]]**.

{{variantlist}}
`);
page('Legendary effects', 'list', ['Effects'], `
The unique effect of every Legendary item. Each effect belongs to one item - open it for the full mechanics.

{{effectlist:legendary}}
`);
page('Mythics', 'list', ['Mythic', 'Effects'], `
Mythic items take the Mythic slot. One Mythic per build.

{{effectlist:mythic}}
`);
page('Masteries & schools', 'list', ['Schools'], `
A **school** is a damage type with its own Mastery stat and its own Legendary kit. A build's two **identity schools** are the two Masteries it commits to; in the Arena and in Dungeons no two kits may share an identity school.

{{schoollist}}
`);
page('Stats', 'list', ['Stats'], `
Core stats, ratings and Masteries. Ratings turn into percentages with diminishing returns, scaled by the depth of the gear.

{{statlist}}

## Procs
{{procs}}
`);
page('Status effects', 'list', ['Mechanics'], `
Debuffs and buffs applied in combat.

{{statuslist}}
`);
page('Pets', 'list', ['Pets'], `
Pets join every fight. Each belongs to a **family**: the family sets the passive bonus (it grows with the pet's rarity and level) and the mastery perk.

Season 2 brought two new families - **Duskbound** (Vampire builds) and **Gravebound** (Execute builds) - and two new pets for each of the other combat families: ${M.petData.PET_ROSTER.length} pets in all. A general egg (Speckled, Weathered, Runed, Gilded, Void) hatches any of the ${(modWith('GENERAL_HATCH_SPECIES').GENERAL_HATCH_SPECIES || []).length} species with the same chance; the egg sets the rarity. Species eggs (a Spider or Dragon egg) always hatch their own species.

{{petrules}}

{{familylist}}
`);
page('Runes', 'list', ['Dungeons'], `
Dungeon runes: one per kit, ${dungeonRules.runeMaxLevel} levels. The value grows in a straight line from level 1 to level ${dungeonRules.runeMaxLevel}; duplicates level a rune up (level N to N+1 takes N duplicates).

{{runes}}

## Value per level
What each rune gives at every level, and the duplicates a level-up takes.

{{runematrix}}
`);
// Arena / loadout rules for the articles below.
const AV = modWith('ARENA_V2_LOCK_IN_COUNT'), LOADS = modWith('FREE_LOADOUT_COUNT'), DUELS2 = modWith('DUEL_DUST_BASE'), AMATCH = modWith('ARENA_MATCH_TTL_MS');
const qMult = (q) => Math.round(modWith('getArenaV2QualityPowerMult').getArenaV2QualityPowerMult(q) * 1000) / 1000;
const ARENA_RULES = {
  lockIn: AV.ARENA_V2_LOCK_IN_COUNT, duelKits: AV.ARENA_V2_LOADOUT_COUNT, maxKits: AV.ARENA_V2_MAX_LOADOUT_COUNT,
  freeLoadouts: LOADS.FREE_LOADOUT_COUNT, plusLoadouts: LOADS.PLUS_LOADOUT_COUNT, resistCap: modWith('ARENA_V2_RESIST_CAP').ARENA_V2_RESIST_CAP,
  queueCooldown: modWith('ARENA_V2_QUEUE_COOLDOWN_SECONDS').ARENA_V2_QUEUE_COOLDOWN_SECONDS, matchMinutes: Math.round(AMATCH.ARENA_MATCH_TTL_MS / 60000), petXp: modWith('ARENA_V2_PET_XP_PER_FIGHT').ARENA_V2_PET_XP_PER_FIGHT,
  dustBase: DUELS2.DUEL_DUST_BASE, dustPer50: DUELS2.DUEL_DUST_PER_50_PEAK, dustFactor: DUELS2.DUEL_DUST_SCORE_FACTOR, raidXp: DUELS2.DUEL_RAID_XP_FOR_WINS,
  // Ranked Arena since Season 2: one 3v3 fight (ARENA_V2_RANKED_TEAM_LIVE, runArenaTeamFight)
  teamLive: !!modWith('ARENA_V2_RANKED_TEAM_LIVE').ARENA_V2_RANKED_TEAM_LIVE,
  teamRounds: modWith('ARENA_TEAM_MAX_ROUNDS').ARENA_TEAM_MAX_ROUNDS, teamDamp: modWith('ARENA_TEAM_DAMPENING').ARENA_TEAM_DAMPENING,
  teamLanes: modWith('ARENA_TEAM_LANES').ARENA_TEAM_LANES,
};

page('Dungeons', 'list', ['Dungeons'], `
A party of three kits (FRONT, MID, BACK - own gear, pet and rune each) fights through a dungeon. Kits are rescaled to **Depth ${DEPTH.toLocaleString('en-US')}**, like Arena gear; Quality still counts (see [[Arena]], *Gear and Quality*), and gear from before the current Season fights at ${Math.round(data.depth.oldGearMult * 100)}% ([[Old gear]]).

## Your party
- **Dungeon kits are their own loadouts**, separate from your Profile loadouts and Arena kits. Fill a kit slot by slot from your bag, or copy a Profile or Arena loadout into it. See [[Loadouts]].
- Pick **3 ACTIVE kits** (hold a kit, or SET ACTIVE) - that is your party.
- **Order matters**: the first kit stands in the front line and takes the most hits, the last one is the back row. Drag the party cards above Lock in to change the order. Build the FRONT kit to survive (Health, Armor, Block, Life Steal) and the MID and BACK kits for damage - Armor, Block, Dodge and Resist do little on the back rows, which are only hit by boss abilities.
- **No two kits may share an identity school** (the two highest Masteries with 12+ points each).
- **Kits may share Legendaries and Mythics** - unlike Arena, the same item or effect can be in all three kits.${VARIANTS_LIVE ? ' Each kit still holds one Cursed item at most.' : ''}
- Each kit equips **one Rune** (see [[Runes]]).
- **Lock in** saves a snapshot of the three ACTIVE kits; every run fights with that snapshot. Changing gear, a pet, a rune or the party unlocks it - lock in again before the next run.

## Rewards
- Encounter won: **3 + level** Season Shards, about one Reforge Core every 3 encounters.
- Full clear (bonus): **20 + 5 × level** Shards, **+2** Cores and **+level** Temper.
- Every full clear guarantees a Legendary at your depth: quality floor ${(() => { const F = modWith('dungeonClearQualityFloor').dungeonClearQualityFloor; return `${F(1)}% up to level +16, ${Math.round(F(28) * 10) / 10}% at +28, ${F(88)}% at +88 and ${F(178)}% from +178`; })()} (Season 2 levels - the old +5, +30 and +60).${VARIANTS_LIVE ? ' A Legendary from a clear has twice the usual chance to be an Ancient, Cursed or Fused variant (see [[Legendary variants]]).' : ''}
- Eggs can drop after won fights; there is no cap on how many of a type you hold.
- A leaderboard for each dungeon (${dungeons.map((d) => d.name).join(', ')}) and Combined (your best level in each, added up).
- START IN BACKGROUND, or closing a running dungeon, keeps it going on a profile card; rune drops are revealed at the end.

{{dungeonrules}}

## Dungeons
{{dungeonlist}}
`);
page('Arena', 'article', ['Arena'], `
Arena V2: ranked PvP between three-kit lineups. You attack other players' locked-in lineups; your own locked-in lineup defends while you are away.

## Your lineup
- **Arena kits are their own loadouts**: ${ARENA_RULES.duelKits} Arena kits, separate from your Profile loadouts and Dungeon kits. Fill a kit slot by slot (bag items and gear worn on other loadouts both count) or copy a Profile loadout into it. Each extra loadout bought adds +1 Profile loadout and +1 Arena kit. See [[Loadouts]].
- Every kit has its **own pet and carried item** - the same pet can carry different items on Profile and Arena. Cursed, Ancient and Fused items can't be carried (no effect on a pet).
- Pick **${ARENA_RULES.lockIn} ACTIVE kits** and **Lock In**. Lock In saves a snapshot: you can attack, and others can be matched against it as your defense. Changing gear, a pet or the active set unlocks you - lock in again before you attack; your last locked-in kits keep defending until then. Only locked-in players can be matched.

### Lock-in rules
- **Every active kit must be filled with gear.**
- **No shared identity school.** A kit's identity is its two highest school Masteries with at least 12 points each, counted on the Arena-normalized build. No school may appear in two kits - e.g. a FIRE FROST kit blocks a FROST EXECUTE kit.
- **Each Legendary or Mythic in one kit only.** The rule goes by effect: the same effect may not be in two kits, and an item a pet carries counts too. Epics can be used in every kit.${VARIANTS_LIVE ? ' Ancient, Cursed and Fused variants have their own effects, so a variant and its base item may sit in different kits.' : ''} Lock In and Find Match name the items used twice.
${VARIANTS_LIVE ? '- **One Cursed item per kit** (see [[Legendary variants]]).\n' : ''}
### Gear and Quality
- All gear is rescaled to **Depth ${DEPTH.toLocaleString('en-US')}**, so only Quality, affixes and effects decide - not how deep the items dropped.
- Quality scales a kit's combat power - attack, Attack Power, Spell Power, Masteries and Health: × (average Quality ÷ 100)³ below 100%, and +8% for every point above 100%:

| Average Quality | 80% | 90% | 95% | 99% | 100% | 101% | 103% | 105% |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Power | ×${qMult(80)} | ×${qMult(90)} | ×${qMult(95)} | ×${qMult(99)} | ×${qMult(100)} | ×${qMult(101)} | ×${qMult(103)} | ×${qMult(105)} |

Raising Quality with [[Temper]] is the biggest upgrade an Arena kit can get.
- Gear from before the current Season fights at ${Math.round(data.depth.oldGearMult * 100)}% (stats and Defense ×${data.depth.oldGearMult}) - see [[Old gear]].

### Building a lineup
${ARENA_RULES.teamLive ? `- **Order matters**: a match is one 3v3 fight and everyone attacks the other team's front kit, so your ${ARENA_RULES.teamLanes[0]} kit takes every hit until it falls - put your sturdiest kit first (kit 1) and your best damage behind it.
- **Losing no kit pays**: a win with all three of your kits standing scores 3:0 (the most LP and rewards); a win with one down is 2:1.` : '- **All three kits matter equally**: a series is won by taking 2 of 3 rounds, and the kits are shuffled into the rounds, so one weak kit loses about a third of your rounds.'}
- **Spread your schools and Legendaries** first: each school's Legendary kit (see [[Masteries & schools]]) can feed only one of your kits, so pick three schools whose best items sit on different slots.
- **Resist matters more** than elsewhere: in Arena Resist also lowers attack damage, and it caps at ${ARENA_RULES.resistCap}%.
- **Long fights favour damage**: ${ARENA_RULES.teamLive ? `in a 3v3 fight healing and Barriers weaken every round from round ${ARENA_RULES.teamDamp.lateStartRound} and are gone from round ${ARENA_RULES.teamDamp.lateZeroRound}, and it ends after ${ARENA_RULES.teamRounds} rounds (a 1v1 - Train - weakens them from round 6, gone from round 13)` : 'healing and Barriers weaken every round from round 6 and are gone from round 13, and a fight ends after 40 rounds'}.
- **Reflect is weaker** in Arena (×0.75, at most 2.5% of the attacker's max Health per hit, hits Barrier first; Briarskin's opening Barrier halved).

## ${ARENA_RULES.teamLive ? 'Matches' : 'Series'}
- **Find Match** pairs you with another locked-in player's defense kits. A found match must be played within ${ARENA_RULES.matchMinutes} minutes; after a match you wait ${ARENA_RULES.queueCooldown} seconds before queueing again, and you do not meet the same opponent twice in a row.
${ARENA_RULES.teamLive ? `- A match is **one Arena 3v3 fight** (ranked since Season 2): your three kits against theirs at once, in their order - kit 1 ${ARENA_RULES.teamLanes[0]}, kit 2 ${ARENA_RULES.teamLanes[1]}, kit 3 ${ARENA_RULES.teamLanes[2]}. Everyone attacks the other team's front kit; when it falls, the next one steps up. The side with a kit standing at the end wins (at most ${ARENA_RULES.teamRounds} rounds).
- **Score**: a win with none of your kits down is **3:0**, any other win **2:1**; a loss after taking down at least one of their kits is **1:2**, otherwise **0:3**. The score is what LP and the rewards below count.` : '- A match is a **best of 3**: each round one of your kits fights one of theirs; the first side to win two rounds takes the series. Kits are shuffled every series, so your Frost kit may meet their Poison kit in round 1 and their Lightning kit in round 2.'}
- Both sides' pets fight. Every kit's pet gains ${ARENA_RULES.petXp} pet XP per fight.
- **Rewards per match** (${ARENA_RULES.teamLive ? 'your score 0 / 1 / 2 / 3' : 'rounds won 0 / 1 / 2 / 3'}):
  - Season Shards: 1 / 3 / 6 / 10
  - Reforge Cores: 0 / 0 / 1 / 2, and 3 Temper for a 3-0
  - RAID XP: ${[0, 1, 2, 3].map((k) => ARENA_RULES.raidXp[k]).join(' / ')}
  - Dust: (${ARENA_RULES.dustBase} + ${ARENA_RULES.dustPer50} per 50 of your peak depth) × ${[0, 1, 2, 3].map((k) => ARENA_RULES.dustFactor[k]).join(' / ')}
- **Train** picks two of your own Arena kits and plays a local best of 3 - the same matchup three times with new combat rolls. No queue, no LP, no effect on the ladder.
- On Just Build, Battle Simulations → PvP → Lineup vs Lineup plays ${ARENA_RULES.teamLive ? 'the 3v3 fight' : 'the series'} with your PvP lineup against any saved one.

## Rank ladder
{{arenaladder}}

## LP and matchmaking
{{arenalp}}

## Fight rules
{{arenafight}}
${ARENA_RULES.teamLive ? `- These are a 1v1's numbers (Train). A ranked **3v3** fight lasts at most ${ARENA_RULES.teamRounds} rounds, and its healing and Barriers weaken from round ${ARENA_RULES.teamDamp.lateStartRound} and are gone from round ${ARENA_RULES.teamDamp.lateZeroRound}.\n` : ''}
## Season rewards
What each final rank paid out at the end of the last Arena season:
{{arenarewards}}

## Glossary
{{arena}}

See also [[Achievements]] (Arena rank medals), [[Cosmetics]] (rank cards and borders).
`);

page('Depth', 'article', ['Loot', 'Progression'], `
**Depth** is how far down you have pushed. It decides what can drop, how strong enemies and bosses are, how good your rolls are at least, and which rewards you unlock. Odds per depth are on [[Drop rates]].

## In short
{{stat:Depth}}

## Item pools
New items join the drop pool as you go deeper:
{{depthpools}}

## Power and the frontier tax
Every item has one **Power** on the depth scale: Power 20,000 means it plays like gear from depth 20,000. It comes from the item's real stats and is weighted toward your top 1-2 schools, so the same item can read higher in one build than another.

Your kit's Power is what enemies are measured against: at or above the depth, enemies are normal. Push further and the **frontier tax** makes them stronger with every extra depth; the depth number turns amber, and red at +100%. Past depth 18,000 enemies scale so that gear from the same depth plays like it does around depth 18,000.

## Depth bosses
{{depthbosses}}

## Boss traits
{{bosstraits}}

## Quality floor
The **quality floor** is the lowest [[Quality]] a drop can roll: tiers below it are cut from the roll table. Outside a Season it follows your deepest depth:
{{qualityfloor}}

**During a Season** the Season Pass sets the floor instead: 70% + 0.4% per pass level, up to 90% at level 50 (Season 1). Deep players whose pass floor is still below their all-time floor get 2× pass XP until they catch up.

Packs have their own floors (80% / 90%): see [[Loot packs]].

## Depth rewards
One-time gifts for reaching a depth: Dust and a cosmetic (see [[Cosmetics]]). The list goes on past depth 200,000, up to depth 10,000,000.
{{depthrewards}}

Rooms, regions and Guardians on the way down: [[Depth Adventure]].
`);

// ---------- Loot rarity bonus (potions, Raid): how it moves the odds ----------
// The game's own roll: getRarityWeightsAtDepth(depth, bonus) - Rare and
// up ×(1 + bonus/100), Common what is left of 100 (at least 5), then
// shares of the total.
const rarityShares = (depth, bonus) => {
  const w = ECON.getRarityWeightsAtDepth(depth, bonus);
  const t = Object.values(w).reduce((a, x) => a + x, 0);
  return Object.fromEntries(Object.entries(w).map(([k, x]) => [k, (100 * x) / t]));
};
const pctCell = (x) => (x >= 10 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toFixed(2)) + '%';
function lootRaritySection() {
  const deep = 1000;
  const bonuses = [0, 50, 100, 150, 200, 300];
  const row = (d, b) => { const sh = rarityShares(d, b); return `| ${b ? '+' + b + '%' : 'none'} | ${['common', 'rare', 'epic', 'legendary', 'mythic'].map((r) => pctCell(sh[r])).join(' | ')} |`; };
  const head = '| Bonus | Common | Rare | Epic | Legendary | Mythic |\n| --- | --- | --- | --- | --- | --- |';
  const cap = rarityShares(deep, 100000);
  const fullAt = (d) => { const w = ECON.getRarityWeightsAtDepth(d, 0); return Math.ceil((100 - 5) / (100 - w.common) * 100 - 100); };
  const P = DA.DA_POTIONS, T = DA.DA_TIER;
  const lootPotions = DA.DA_POTION_ORDER.map((id) => P[id]).filter((p) => p && p.mods && p.mods.lootRarityAdd);
  const v = DA.DA_POTION_VARIANCE;
  const tiers = DA.DA_TIER_ORDER.map((t) => T[t]);
  return `Some [[Depth Adventure]] potions and shrines (and the [[Raid]]'s rarity perk) add a **loot rarity bonus**. It changes only the rarity of a depth drop, not its stats.

### How it works
- Every bonus you have **adds up**: the potions and shrines active now, the Raid perk and your other loot bonuses. Two potions of +100% and +200% make +300%.
- The chances of **Rare, Epic, Legendary and Mythic** are multiplied by (1 + bonus). +100% doubles each of them.
- **Common** gets what is left of 100%, but never less than **5**. That is where the bonus stops paying: once Common is at 5, a bigger bonus only shares out the last few percent.
- From depth ${deep.toLocaleString('en-US')} Common hits that floor at about **+${fullAt(deep)}%**. Past it, no bonus gets Legendary above **${cap.legendary.toFixed(1)}%** or Mythic above **${cap.mythic.toFixed(2)}%**.
- A **depth boss**'s own drop rolls its rarity on its own table: the bonus does not change it.
- [[Loot packs]] are not affected either: a pack rolls on its own odds with no rarity bonus, whatever potions are active.

### Chances with a bonus (depth ${deep.toLocaleString('en-US')} and deeper)
${head}
${bonuses.map((b) => row(deep, b)).join('\n')}

### Shallower depths
At lower depths Common starts higher, so the same bonus goes further before it hits the floor.

| Depth | Bonus | Common | Rare | Epic | Legendary | Mythic |
| --- | --- | --- | --- | --- | --- | --- |
${[100, 500].flatMap((d) => [0, 100, 200].map((b) => { const sh = rarityShares(d, b); return `| ${d} | ${b ? '+' + b + '%' : 'none'} | ${['common', 'rare', 'epic', 'legendary', 'mythic'].map((r) => pctCell(sh[r])).join(' | ')} |`; })).join('\n')}

### Potions with a rarity bonus
| Potion | Bonus | Also | Lasts |
| --- | --- | --- | --- |
${lootPotions.map((p) => `| ${p.icon} ${p.name} | +${p.mods.lootRarityAdd}% | ${[p.mods.qualityFloorAdd ? `+${p.mods.qualityFloorAdd}% quality floor` : '', p.mods.incomingDamageMult ? `${daPct(p.mods.incomingDamageMult)} damage taken` : ''].filter(Boolean).join(', ') || '-'} | ${(p.durationRange || DA.DA_POTION_DURATION_RANGE).join('-')} depths |`).join('\n')}

The bonus in the table is the potion's base. Each offer rolls its strength ×${v[0]}-${v[1]}, and the room's tier multiplies it again: ${tiers.map((t) => `${t.label} ×${t.potionMagnitude}`).join(', ')}. A better tier also makes it last longer: ${tiers.map((t) => `${t.label} +${t.potionDurationAdd}`).join(', ')} depths. So a ${lootPotions[0] ? lootPotions[0].name : 'potion'} can be anything from +${lootPotions[0] ? Math.floor(lootPotions[0].mods.lootRarityAdd * v[0]) : 0}% to +${lootPotions[0] ? Math.floor(lootPotions[0].mods.lootRarityAdd * v[1] * tiers[tiers.length - 1].potionMagnitude) : 0}%. The offer shows the exact number before you pick.

The **quality floor** bonus raises the lowest Quality an item can roll by that many points (see [[Quality]]).

At most ${DA.DA_MAX_ACTIVE_POTIONS} potions work at once, so with two rarity potions active a third one has to replace one of them.`;
}

// ---------- Depth Adventure (game: DA_* constants, 1.0.10.62) ----------
const daPct = (m) => `${m > 1 ? '+' : '−'}${Math.round(Math.abs(m - 1) * 100)}%`;
const ELEMENT_NAME = { cold: 'Frost', fire: 'Fire', lightning: 'Lightning', poison: 'Poison', bleed: 'Bleed', shadow: 'Shadow' };
const DA_SCHOOL_NAME = { burn: 'Burn', frost: 'Frost', lightning: 'Lightning', poison: 'Poison', bleed: 'Bleed', shadow: 'Shadow', execute: 'Execute', vampire: 'Vampire', thorns: 'Thorns', holy: 'Holy' };
// (a potion's or shrine's mods in words)
function daMods(m) {
  const out = [];
  Object.entries(m.elementDamageMults || {}).forEach(([e, v]) => out.push(`${daPct(v)} ${ELEMENT_NAME[e] || e} damage`));
  Object.entries(m.masteryCommits || {}).forEach(([s, v]) => out.push(`+${Math.round(v * 100)}% ${DA_SCHOOL_NAME[s] || s} commitment`));
  if (m.outgoingDamageMult) out.push(`${daPct(m.outgoingDamageMult)} damage dealt`);
  if (m.incomingDamageMult) out.push(`${daPct(m.incomingDamageMult)} damage taken`);
  if (m.healthMult) out.push(`${daPct(m.healthMult)} max Health`);
  if (m.critChanceAdd) out.push(`+${m.critChanceAdd} Crit Chance`);
  if (m.critDamageAdd) out.push(`+${m.critDamageAdd} Crit Damage`);
  if (m.lootRarityAdd) out.push(`+${m.lootRarityAdd}% loot rarity`);
  if (m.qualityFloorAdd) out.push(`+${m.qualityFloorAdd}% quality floor`);
  return out.join(', ');
}
const daRange = (r) => `${r[0]}-${r[1]}%`;
const daChest = (c) => `${c.count} items, ${titleCase(c.rarityFloor)}+${c.legendaryCount ? `, ${c.legendaryCount} Legendary` : ''}, +${c.depthBonus} depth, ${daRange(c.qualityRange)} Quality`;
const daMod = DA.DA_REGION_MODIFIER_VALUES;
const daRule = (mod) => mod.description
  .replace('{threshold}', mod.kind === 'heavy_hit_resist' ? daMod.heavyHit.thresholdPctOfMaxHp * 100 : daMod.smallHit.thresholdPctOfMaxHp * 100)
  .replace('{pct}', { element_resist: daMod.elementResistPct, dual_resist: daMod.dualResistPct, crit_resist: daMod.critBonusReduction * 100, heavy_hit_resist: daMod.heavyHit.excessReduction * 100, small_hit_resist: daMod.smallHit.reduction * 100, regen: daMod.regenPctPerRound * 100 }[mod.kind]);
const daAbility = (id) => (DA.DA_BOSS_ABILITIES[id] || { label: id }).label;
const daThemes = DA.DA_REGION_THEMES.concat(DA.DA_DEEP_THEMES);
const daGk = DA.DA_GATEKEEPER_TIERS;
// (only the rooms the game can draw now; a room at weight 0 is left out)
const daRooms = Object.entries(DA.DA_ROOM_WEIGHTS).filter(([, w]) => w > 0);
const daRoomOn = (id) => DA.DA_ROOM_WEIGHTS[id] > 0;
const daRoomTotal = daRooms.reduce((t, [, w]) => t + w, 0);
const daDepth = (index) => (index * DA.DA_REGION_SIZE).toLocaleString('en-US');
page('Depth Adventure', 'article', ['Progression'], `
**Depth Adventure** is how [[Depth]] plays since game version 1.0.10.45: special rooms between fights, Rifts to run, regions with their own rules and Guardians to beat.

## How a run is built
- Your first **special rooms** come at ${DA.DA_INTRO_ROOMS.map((r) => `depth ${r.depth} (${DA.DA_ROOM_META[r.kind].name})`).join(', ')}. From depth ${DA.DA_ROOMS_REGULAR_FROM} a room appears every ${DA.DA_ROOM_INTERVAL} newly cleared depths, never on a Gatekeeper.
- Rooms come only at new depths: farming lower depths never makes one. While a room waits you can't push further, farming still works.
- A **Gatekeeper** every ${daGk.normal.every} depths (×${daGk.normal.healthMult} Health, ×${daGk.normal.attackMult} attack), a **Major Gatekeeper** every ${daGk.major.every} (×${daGk.major.healthMult} / ×${daGk.major.attackMult}) and a **Region Guardian** every ${daGk.guardian.every} (×${daGk.guardian.healthMult} / ×${daGk.guardian.attackMult}).
- The room type is drawn by weight. The room you just had is never drawn again, and the one before it has ×${DA.DA_REPEAT_SECOND_MULT} the chance.

## Special rooms
Each room rolls a tier - ${DA.DA_TIER_ORDER.map((t) => DA.DA_TIER[t].label).join(', ')} - that makes it stronger. The chances of each tier are not known.

| Room | Chance | What it does |
| --- | --- | --- |
${daRooms.map(([id, w]) => `| ${DA.DA_ROOM_META[id].icon} ${DA.DA_ROOM_META[id].name} | ${Math.round(w / daRoomTotal * 100)}% | ${DA.DA_ROOM_META[id].blurb} |`).join('\n')}

### Treasure Vault
Pick one item from the chest:

| Tier | Chest |
| --- | --- |
${DA.DA_TIER_ORDER.map((t) => `| ${DA.DA_TIER[t].label} | ${daChest(DA.DA_VAULT[t])} |`).join('\n')}

The depth bonus is at most ${Math.round(DA.DA_ROOM_DEPTH_BONUS_MAX_SHARE * 100)}% of the room's depth, so early rooms stay fair.

### Potion Chamber
Choose one of ${DA.DA_POTION_OFFER_COUNT} potions; at most ${DA.DA_MAX_ACTIVE_POTIONS} work at once (a third asks which one to replace). A potion lasts ${DA.DA_POTION_DURATION_RANGE[0]}-${DA.DA_POTION_DURATION_RANGE[1]} newly cleared depths unless the table says otherwise, and its strength rolls ×${DA.DA_POTION_VARIANCE[0]}-${DA.DA_POTION_VARIANCE[1]} per offer; a better room tier makes it stronger (×${DA.DA_TIER_ORDER.map((t) => DA.DA_TIER[t].potionMagnitude).join(' / ×')}) and longer (+${DA.DA_TIER_ORDER.map((t) => DA.DA_TIER[t].potionDurationAdd).join(' / +')} depths).

| Potion | Effect | Offered |
| --- | --- | --- |
${DA.DA_POTION_ORDER.map((id) => DA.DA_POTIONS[id]).filter(Boolean).map((p) => `| ${p.icon} ${p.name} | ${daMods(p.mods)}${p.durationRange ? ` for ${p.durationRange[0]}-${p.durationRange[1]} depths` : ''} | ${p.maxDepth ? `until depth ${p.maxDepth}` : p.mods.masteryCommits && !p.mods.elementDamageMults ? `from depth ${DA.DA_MASTERY_POTIONS_FROM}` : 'any depth'} |`).join('\n')}

How the loot rarity bonus changes the odds: [[Drop rates]] (Loot rarity bonus).

### Cursed Shrine
Take one bargain. Blessings are free, curses pay a rich item if you survive them, bargains trade safety for power or loot.

| Shrine | Kind | Effect | Lasts | Reward |
| --- | --- | --- | --- | --- |
${DA.DA_SHRINE_ORDER.map((id) => DA.DA_SHRINES[id]).filter(Boolean).map((s) => `| ${s.icon} ${s.name} | ${{ none: 'Blessing', challenge: 'Curse', bargain: 'Bargain' }[s.risk] || s.risk} | ${daMods(s.mods)} | ${s.durationRange[0]}-${s.durationRange[1]} depths | ${s.reward ? `${titleCase(s.reward.rarityFloor)}+ item, +${s.reward.depthBonus} depth, ${daRange(s.reward.qualityRange)} Quality; the curse breaks after ${s.maxDefeats} frontier defeats` : '-'} |`).join('\n')}

${daRoomOn('elite_encounter') ? `### Elite Encounter
An enemy with ×${DA.DA_ELITE.healthMult} Health, ×${DA.DA_ELITE.attackMult} attack and ${DA.DA_ELITE.modifierCount} of: ${Object.values(DA.DA_ELITE.modifiers).map((m) => m.label).join(', ')}. ${DA.DA_ELITE.maxAttempts} tries; the chest: ${titleCase(DA.DA_ELITE.chestBonus.rarityFloor)}+, +${DA.DA_ELITE.chestBonus.depthBonus} depth, ${daRange(DA.DA_ELITE.chestBonus.qualityRange)} Quality.

` : ''}${daRoomOn('ancient_forge') ? `### Ancient Forge
Improves one equipped item: Temper +${DA.DA_TIER_ORDER.map((t) => DA.DA_TIER[t].forge.temperStep).join(' / +')}% by room tier (up to ${DA.DA_FORGE_MAX_TEMPER_PCT}%), or reforge rolls to choose from.

` : ''}## Rifts
From depth ${DA.DA_RIFT.firstDepth} a Rift can open after a new depth is cleared: ${+(DA.DA_RIFT.spawnChance * 100).toFixed(2)}% per clear, +${+(DA.DA_RIFT.pityPerClear * 100).toFixed(2)}% for every clear without one, up to ${+(DA.DA_RIFT.maxChance * 100).toFixed(2)}%, with at least ${DA.DA_RIFT.minGap} clears between Rifts. With gear ahead of your depth they come faster: ${DA.DA_RIFT.ahead.slice().reverse().map((a) => `${Math.round(a.pct * 100)}%+ ahead, every ${a.gap} clears at ×${a.chanceMult} the chance`).join('; ')}.

A Rift is a run: step in and the next depths are fought back to back. Gatekeepers on the way are still fought, rooms on the way are skipped. At the end waits the **Rift Boss**: beat it for a guaranteed Legendary.

| Rift | Opens at depth | Depths | Rift Boss | Legendary Quality |
| --- | --- | --- | --- | --- |
${DA.DA_RIFT_ORDER.map((id) => { const o = DA.DA_RIFT.tiers[id]; return `| ${DA.DA_RIFT_META[id].icon} ${DA.DA_RIFT_META[id].name} | ${o.minCleared.toLocaleString('en-US')} | ${o.jump[0]}-${o.jump[1]} | ×${o.bossHealthMult} Health, ×${o.bossAttackMult} attack | ${daRange(o.legendaryQuality)} |`; }).join('\n')}

Lose any fight and the run ends: you keep the depths and loot already won, just no Legendary. Ignoring a Rift, or pushing on without entering, closes it. Jumping past the end of a curse forfeits its reward. Hunts have no Rifts.

## Regions
Every ${DA.DA_REGION_SIZE.toLocaleString('en-US')} depths is a region with its own rule, and a Guardian waits at its end. Deeper down new regions join the mix.

| Region | From depth | Rule | Guardian | Abilities |
| --- | --- | --- | --- | --- |
${daThemes.map((t) => { const g = DA.DA_GUARDIANS.find((x) => x.themeId === t.id) || {}; return `| ${t.name} | ${daDepth(g.firstIndex || 1)} | **${t.modifier.label}**: ${daRule(t.modifier)} | ${t.guardian.name} | ${t.guardian.abilities.map(daAbility).join(', ')} |`; }).join('\n')}

The rules grow with depth:

| From depth | Region rules | Enemy traits | Guardian abilities |
| --- | --- | --- | --- |
${DA.DA_REGION_BANDS.map((b) => `| ${daDepth(b.fromIndex)} (${b.label}) | ${Math.round(b.strength * 100)}% strength | ${Math.round(b.traitChance * 100)}% of enemies | ${b.guardianAbilities} |`).join('\n')}

### Enemy traits

| Trait | Effect | Beat it with |
| --- | --- | --- |
${Object.values(DA.DA_ENEMY_TRAITS).map((t) => `| ${t.name} | ${t.description} | ${t.counters} |`).join('\n')}

### Boss abilities
Guardians and Gatekeepers use these:

| Ability | Effect |
| --- | --- |
${Object.values(DA.DA_BOSS_ABILITIES).map((a) => `| ${a.label} | ${a.description} |`).join('\n')}

### What unlocks when

| Depth | What |
| --- | --- |
${DA.DA_RULE_UNLOCKS.map((u) => `| ${u.depth.toLocaleString('en-US')} | **${u.title}** - ${u.body} |`).join('\n')}

## Rewards
- **A cleared region**: ${DA.DA_REGION_REWARDS.dustBase.toLocaleString('en-US')} Dust and a Legendary (+${DA.DA_REGION_REWARDS.legendary.depthBonus} depth, ${daRange(DA.DA_REGION_REWARDS.legendary.qualityRange)} Quality), with a ${DA.DA_REGION_REWARDS.bonusItemChance * 100}% chance of a bonus item. ${DA.DA_REGION_REWARDS.cosmetics.map((c) => `Every ${c.every}th region: ${cosmeticLabel(c.cosmeticId)}`).join('. ')}.
- **Trophies**: each Guardian you beat counts toward its trophy - ${TROPHY.TROPHY_RANKS.map((r) => `${r.label} ${r.kills}`).join(', ')} kills. The ${trophyTitle.label} trophy gives the Guardian's title:

| Guardian | Region | Title |
| --- | --- | --- |
${DA.DA_GUARDIANS.map((g) => `| ${g.name} | ${g.region} | ${g.titleLabel} |`).join('\n')}

- **Ascendant Guardians**: from depth ${daDepth(DA.DA_ASCENDANT.fromIndex)} about 1 in ${Math.round(1 / DA.DA_ASCENDANT.chance)} Guardians is Ascendant - the same fight, a rare find. ${DA.ASCENDANT_REWARDS.map((a) => `${a.finds} found: ${cosmeticLabel(a.cosmeticId)}`).join('; ')}.

## Early depths
Enemies are much weaker at the start and reach their normal strength at depth ${DA.DA_EARLY_CURVE.endDepth.toLocaleString('en-US')}: at depth ${DA.DA_EARLY_CURVE.points[DA.DA_EARLY_CURVE.points.length - 1].depth} they still have ${Math.round(DA.DA_EARLY_CURVE.points[DA.DA_EARLY_CURVE.points.length - 1].hp * 100)}% of their Health and attack. Legendary and Mythic drops below depth ${DA.DA_CHASE_DROPS_FROM_DEPTH} come as Epic.

## Rooms in Hunts
[[Hunt]]s get their own Potion Chambers, Cursed Shrines and Treasure Vaults on Hunt depths. Every Hunt starts fresh: potions and curses from your main depth don't carry over. They change only regular Hunt fights: no drop-boosting potions, never the Hunt boss, and no rooms in Hunts scored on damage. Vault and curse rewards go into your Hunt bag.

See also [[Depth]] and [[Cosmetics]].
`);

page('Raid', 'article', ['Progression'], `
A **Raid** is the game's guild.

{{raidabout}}

## RAID XP
Members earn RAID XP for the raid from what they do:
{{raidxp}}

Each member earns up to **20,000 RAID XP a day** at full rate, then 25%. Unused full-rate XP is banked for up to 7 days (the bank belongs to your current raid). Pack items give no RAID XP during a Season.

## Raid levels
{{raidlevels}}

## Season perks
During a Season every raid starts again at Season level 0 (Season XP still counts toward the all-time level). Season 1:
- **Auto-Run**: 10 → 15 (L2) → 20 (L5) → 25 (L10) → 30 (L14) → 35 (L20) → 40 (L28) → 45 (L36) → 50 (L44)
- **Loot rarity**: +1% every 8 levels, up to +10% at L80 (Depth drops)
- No RAID XP %, Dust Drip or Dust % perks - everyone starts even

## Daily goal
Outside a Season:
{{raidgoal}}

During Season 1 the goal has three tiers, sized to the member count; each tier pays every member separately:
- **Bronze** - 250 XP per member → 75 Shards, 1 Core, 5 Temper
- **Silver** - 750 XP per member → 100 Shards, 1 Core, 8 Temper
- **Gold** - 1,500 XP per member → 175 Shards, 1 Core, 12 Temper

A Gold day pays 350 Shards, 3 Cores and 25 Temper; yesterday's tiers can still be claimed.

## Raid cards
Every raid has a banner: the leader picks an emblem, colours and a motto. Raids that finished top 5 in a Hunt can put their title on it. The **Discover** tab shows every raid's card, sorted by level, members, activity, age, Hunt glory or recruiting, and the Raid Board shows the top 3 as full cards.

In Season 2 every raid starts the Season at level 1, and its levels unlock more for the raid card - what a level unlocks is kept for good. More backgrounds, banners, emblems and titles come from [[Raid Wars]]: the leader finds them under EDIT on the raid card.

| Raid level | Kind | Unlock |
| --- | --- | --- |
${modWith('RAID_UNLOCKS').RAID_UNLOCKS.filter((u) => !u.placeholder).map((u) => `| ${u.level} | ${(modWith('RAID_UNLOCKS').RAID_UNLOCK_KIND_LABELS[u.kind] || u.kind).charAt(0) + (modWith('RAID_UNLOCKS').RAID_UNLOCK_KIND_LABELS[u.kind] || u.kind).slice(1).toLowerCase()} | ${u.title} |`).join('\n')}

### Titles
${modWith('RAID_EMBLEMS').RAID_PROGRESS_TITLES.map((t) => `- **${t.name}** - ${modWith('RAID_EMBLEMS').describeRaidUnlock(t.unlock)}`).join('\n')}

See also [[Hunt]] (raid board rewards) and [[Raid Wars]].
`);

page('Achievements', 'list', ['Progression'], `
**Medals** are the game's achievements: tiered goals you claim one tier at a time for Dust, also during a Season. Accounts created from 6 November 2026 get more spread-out goals, so the first medals land around depth 10-25.

{{medals}}
`);

page('Dust', 'article', ['Loot', 'Progression'], `
**Dust** is the game's basic currency. Outside a [[Hunt]], defeats and salvage pay Season Shards instead: 1 Shard per defeat, and for salvage Common 1, Rare 2, Epic 3, Legendary 5, Mythic 10.

## Earning Dust
{{dustearn}}

[[Raid]] perks add Dust too (Dust Drip and Dust Boost) - but not during a Season.

## Spending Dust
Outside a Season, Dust buys loot packs:
{{dustpacks}}

During a Season packs cost Shards, reforging costs Cores and Temper raises quality (see [[Loot packs]], [[Temper]]), so Dust only buys cosmetics:
{{dustshop}}

Season currency you earn past the daily cap turns into Dust: 5 per Shard, 50 per Core, 5 per Temper. Hunt Dust only exists inside its [[Hunt]] and can't be spent in the shop.
`);

page('Hunt', 'article', ['Progression'], `
Each **Hunt** has its own theme, boss and rules - this page explains how Hunts work in general. Hunts have their own rooms: see [[Depth Adventure]]. In Season 2 each Hunt gets its own land on the [[World Map]]: join it from there - a Hunt of its own, with a separate bag, kit and purse that never touch your main account.

{{hunt}}
`);

page('Microtransactions', 'article', ['Shop'], `
What can be bought with real money in Just Loot. Nothing here makes a character stronger in a fight: it is more room, more loadouts, quality-of-life and looks. The **Season Pass is free** for everyone (no paid track), and Season Pass cosmetics are never sold.

## JUST LOOT PLUS
{{plus}}

## Shop
Open the **SHOP** from your profile header.
{{shopitems}}

## Stash
{{stash}}

## Gifts
{{gifts}}

## Free alternatives
- Cosmetics for Dust: see [[Cosmetics]] and [[Dust]]
- Auto-salvage without PLUS: expand a rarity to pick slots and Downgrades only; PLUS adds a quality cap (keep high rolls)
`);

page('Cosmetics', 'article', ['Shop'], `
Everything that changes how you look - in their in-game colours. Each one shows how to get it: free, a [[Depth]] reward, an [[Arena]] season reward, the Season Pass, the Dust shop or a theme pack ([[Microtransactions]]).

## Profile backgrounds
{{cosmeticcards}}

## Themes
The app's whole look: background, panels, buttons, font and card shape.
{{cosmeticthemes}}

## Borders
{{cosmeticborders}}

## Name colors
{{cosmeticcolors}}

## Corners
Corner frames on your profile card.
{{cosmeticcorners}}

## Loot reveals
The background behind a new drop.
{{cosmeticreveals}}

## Fonts
{{cosmeticfonts}}

## Titles and badges
{{cosmetictitles}}

## Dust shop
{{dustshop}}
`);
page('Drop rates', 'article', ['Loot'], `
What drops at which depth.

## Rarity by depth
{{droprates}}

Legendary and Mythic drops below depth 20 come as Epic, and drops fill your empty gear slots first.

## Loot rarity bonus
${lootRaritySection()}

## Eggs
{{eggs}}
`);
page('Quality', 'article', ['Loot', 'Mechanics'], `
Every item rolls a **Quality** between 70% and 105%. All of its stats and its Defense scale with it.

{{qualitytiers}}

## Quality floor
{{qualityfloor}}
`);
page('Loot packs', 'article', ['Loot'], `
Season packs, bought with Season Shards.

{{packs}}
`);
page('Loadouts', 'article', ['Mechanics'], `
Just Loot keeps three separate sets of loadouts. One item can be worn in several of them at once - your bag, Profile loadouts, Arena kits and Dungeon kits all draw from the same items.

| Loadouts | How many | Used for |
| --- | --- | --- |
| Profile loadouts | ${ARENA_RULES.freeLoadouts} (${ARENA_RULES.plusLoadouts} with Plus) | Depth, Hunt and Raids - the gear on your profile |
| Arena kits | ${ARENA_RULES.duelKits} | [[Arena]] - 3 ACTIVE kits are locked in as your lineup |
| Dungeon kits | a set of their own | [[Dungeons]] - 3 ACTIVE kits are locked in as your party |

- Buying a loadout slot adds **+1 Profile loadout and +1 Arena kit** (up to ${ARENA_RULES.maxKits}).
- Arena and Dungeon kits can be filled slot by slot or **copied** from a Profile loadout (Dungeon kits also from an Arena kit).
- **Pets are per loadout**: each loadout has its own pet and carried item. A pet carries one Legendary from level 25 at Rare or better; the effect works at 25% (Rare), 50% (Epic), 75% (Legendary) or 100% (Mythic) strength. Cursed, Ancient and Fused items can't be carried: they have no effect on a pet.
${VARIANTS_LIVE ? '- **Only one Cursed item** can be equipped in a loadout.' : ''}
- **Salvaging** an item that is worn somewhere needs it unequipped from every loadout (and pet carry) first. Auto-salvage with *Downgrades only* keeps anything that would raise Power in the loadouts you pick: it salvages a drop only when its Power is lower than the matching slot in **every** loadout; an empty slot in a started loadout keeps the drop, completely empty loadouts do not count.
- **Auto upgrade** handles better copies of the same Legendary or Mythic you already own: the new copy replaces the old one on every loadout that has it.
- **One depth for all loadouts**: switching loadouts keeps the depth you're on.
- **Kit Helper** fills an Arena or Dungeon kit: pick 1-2 schools and the best items from your bag go in.
- Hold **EQUIP** to equip instantly; a normal tap still opens the compare.
`);
page('Reforge', 'article', ['Loot', 'Mechanics'], `
Reforging rerolls one affix line of an item into another stat.

- **One line per item.** The first line you reforge becomes the item's reforge line; after that only that line can be rerolled again.
- The new stat comes from the slot's affix pool, minus the stats the item already has. Item pages list each item's options under *Reforge*.
- The new value keeps the old line's place between its lowest and highest roll, and the line keeps its roll tier (low / mid / high).
- **Cost** (Season): Reforge Cores - 1 per reroll for Common, Rare and Epic, 2 for Legendary, 3 for Mythic. Cores come from Dungeons, Arena series (2-1 and 3-0) and daily goals; see [[Dungeons]], [[Arena]] and [[Temper]].
- A **Perfect Reforge** charge is free and lets you pick the exact new stat instead of rolling it. Charges come from the Season Pass (levels 12, 24, 36 and 48: 3 Cores + 1 Perfect Reforge each), Arena season rewards and Hunt rewards.
- Salvaging a reforged Season item refunds 50% of the Cores spent on it.
- Reforging changes the item's **Power**.
`);
// Old gear (pre-Season): items you got before the current Season started
// fight at SEASON_OLD_GEAR_MULT in Arena and party Dungeons (game:
// resolveSeasonGear - the item's own seasonGear mark, else acquiredAt >=
// Season start; scaleItemForSeason - stats and Defense x0.7, applied in
// normalizeEquipmentForArenaV2).
const OLD = Math.round(data.depth.oldGearMult * 100);
page('Old gear', 'article', ['Loot', 'Mechanics'], `
Gear from before the current Season - **old gear** - still works everywhere, but in [[Arena]], party [[Dungeons]] and against [[Map bosses|map]] and [[Raid Wars|raid]] bosses it fights at **${OLD}% power**. In the game it is marked **OLD ${OLD}%**, with a small "${OLD}%" tag on kit slots, and the kit picker shows how many old items a kit still runs (e.g. "3× ${OLD}%").

## Which items are old
- An item is old gear when you got it **before the current Season started**: the game compares the date the item came to you with the Season's start (an item the server has marked as Season gear or not keeps that mark).
- Items that dropped during the Season - and Season items from packs, Dungeons, Arena and Depth Adventures - are Season gear: full power.
- The inventory filter **NOT Season** shows only old gear (also with Unequipped, Favorites and Reforged) - handy for finding old gear to replace or salvage.

## What changes
| Mode | Old gear |
| --- | --- |
| Arena | every stat line and Defense ×${data.depth.oldGearMult} |
| party Dungeons | every stat line and Defense ×${data.depth.oldGearMult} |
| World Map bosses and minibosses, Raid Wars | every stat line and Defense ×${data.depth.oldGearMult} |
| Depth, Hunt | full power (100%) |

- Only the item's **stat lines and Defense** are cut. Its Quality stays as it is (so does the [[Quality]] multiplier of the kit), and its Legendary or Mythic effect still works - but effects that scale with Attack Power, Spell Power, Health or Masteries get weaker with the lower stats.
- The cut is made after the gear is rescaled to Depth ${DEPTH.toLocaleString('en-US')}, so a deep old item is no better than a shallow one there.
- In Arena, swapping gear shows the real fight stats - Depth ${DEPTH.toLocaleString('en-US')} and the ${OLD}% cut.

Even a few old items cost a kit most of its close fights: replace old gear in your Arena and Dungeon kits first, the slots with the most important stat lines before the rest.

## A new Season
The rule goes by date: when a new Season starts, gear you got before its start counts as old gear, unless the game marks it otherwise - when Season 1 started, all gear from before it turned **OLD ${OLD}%**. Plan your Arena and Dungeon kits around the new Season's drops; Depth and Hunt gear keeps full power.
`);
// ---------- Season 2 (game version 1.0.10.79): World Map, Raid Wars, Forged ----------
// Every number from the game modules (they are found by an export of theirs).
const S2 = (() => {
  const WM = modWith('getSeasonMapWorld'), MB = modWith('describeSeasonMapBoss'), MR = modWith('SEASON_MAP_REACH_TUNING'),
    TL = modWith('SEASON_MAP_TALENTS'), RWM = M.raidWar, UL = modWith('seasonMapUnlocks'), FG = modWith('FORGED_PREFIX'),
    RC = modWith('RAID_EMBLEMS'), RU = modWith('RAID_UNLOCKS');
  const AB = (M.dgAbilities && M.dgAbilities.DUNGEON_ABILITIES) || {};
  return { WM, MB, MR, TL, RWM, UL, FG, RC, RU, AB };
})();
const s2fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const s2cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const s2world = S2.WM.getSeasonMapWorld();
const s2regions = [...s2world.regions.values()];
const s2lands = Object.entries(S2.WM.SEASON_MAP_SCHOOLS).filter(([k]) => k !== 'core');
const s2schoolName = (s) => (S2.WM.SEASON_MAP_SCHOOLS[s] || {}).label || s2cap(s);
const s2bt = S2.MB.SEASON_MAP_BOSS_TUNING, s2rt = S2.MR.SEASON_MAP_REACH_TUNING, s2wt = S2.WM.SEASON_MAP_WORLD_TUNING;
const s2ability = (id) => { const a = S2.AB[id] || {}; return `**${a.title || id}** - ${a.body || ''}`; };
const s2minis = [...s2world.tiles.values()].filter((t) => t.mini).length;
const s2core = s2regions.find((r) => r.school === 'core');
const s2landRow = ([school, x]) => {
  const isl = s2regions.filter((r) => r.school === school).sort((a, b) => a.order - b.order);
  const cap = isl.find((r) => r.isCapital);
  return `| ${x.land} | ${x.label} | ${isl.length} | ${isl.reduce((n, r) => n + r.tileKeys.length, 0)} | ${cap ? cap.name : '-'} |`;
};
const s2bossOf = (school, order) => { const r = s2regions.find((x) => x.school === school && x.order === order); return S2.MB.describeSeasonMapBoss({ bosses: {} }, r); };
const s2landPerks = s2bt.land;
const s2perkText = {
  fire: `+${s2landPerks.fireDamagePct}% damage`, frost: `+${s2landPerks.frostHealthPct}% health`, bleed: `+${s2landPerks.bleedCritDamagePct}% crit damage`,
  poison: `the boss hits ${s2landPerks.poisonBossAttackPct}% softer (up to ${s2landPerks.poisonBossAttackCapPct}%)`, lightning: `+1 round for every ${s2landPerks.lightningBossesPerRound} bosses`,
  shadow: `wrong-school builds deal ${s2landPerks.shadowOffSchoolPct}% more of their damage (up to ${s2landPerks.shadowOffSchoolCapPct}%)`, thorns: `+${s2landPerks.thornsDefensePct}% defense`,
  execute: `+${s2landPerks.executeCritChancePct}% crit chance`, vampire: `the boss starts with ${s2landPerks.vampireBossHealthPct}% less health (up to ${s2landPerks.vampireBossHealthCapPct}%)`,
};
const s2unlocks = S2.UL.seasonMapUnlocks(S2.WM.newSeasonMapProgress());
const s2ut = S2.UL.SEASON_MAP_UNLOCK_TUNING;
const s2forged = S2.FG.FORGED;

// Which map bosses unlock which Legendary variants (seasonMapUnlocks).
const s2kind = (k) => s2cap(k);
const s2land = (s) => (S2.WM.SEASON_MAP_SCHOOLS[s] || {}).land || s2cap(s);
const s2islands = (s) => s2regions.filter((r) => r.school === s).sort((a, b) => a.order - b.order);
const s2itemLinks = (u) => (u.kind === 'forged' ? `${u.items.join(', ')} (see [[Forged]])` : u.items.map((n) => `[[${n}]]`).join(', '));
page('Variant unlocks', 'article', ['Legendary', 'Progression', 'Season 2'], `
Which [[Map bosses]] unlock which [[Legendary variants]]. Until a kind is unlocked, a Legendary of that school can't drop as it.

- **A land** unlocks its school's kinds as you beat its island bosses: **${s2kind('forged')}** after ${s2ut.forgedAt} boss, **Ancient** after ${s2ut.ancientAt}, **Cursed** after ${s2ut.cursedAt} and the **Capstone** after all ${s2islands('frost').length} (the capital's Sovereign included). Every island boss of the land counts, in any order.
- **A border** between two neighbouring lands unlocks their **Fused** items, one after ${s2ut.fusedAt.join(', ')} bosses beaten **in both lands** (it counts the land where you have beaten fewer).

## Lands
${s2unlocks.filter((g) => g.kind === 'land').map((g) => {
  const s = g.schools[0];
  const isl = s2islands(s);
  const cap = isl.find((r) => r.isCapital);
  const boss = s2bossOf(s, 1).name;
  const capBoss = cap ? S2.MB.describeSeasonMapBoss({ bosses: {} }, cap).name : '';
  return `### ${g.title} (${s2schoolName(s)})
Islands: ${isl.map((r) => `[[Interactive map#island=${r.key}|${r.isCapital ? '♛ ' : ''}${r.name}]]`).join(' · ')}. Island boss: **${boss}**${cap ? `; capital boss: **${capBoss}**` : ''}.

| Bosses beaten in ${g.title} | Unlocks | Items |
| --- | --- | --- |
${g.unlocks.map((u) => `| ${u.need}${u.need >= isl.length ? ' (all, capital included)' : ''} | ${s2kind(u.kind)} | ${s2itemLinks(u)}${u.detail ? ` - ${u.detail}` : ''} |`).join('\n')}`;
}).join('\n\n')}

## Borders
Each border's Fused items, by the bosses you have beaten in both of its lands.

| Border | Bosses in both lands | Fused item |
| --- | --- | --- |
${s2unlocks.filter((g) => g.kind === 'border').map((g) => g.unlocks.map((u) => `| ${g.schools.map((s) => s2land(s)).join(' + ')} | ${u.need} | ${s2itemLinks(u)} |`).join('\n')).join('\n')}

For example: ${s2ut.fusedAt[0]} bosses in ${s2land(s2unlocks[1].schools[0])} and ${s2ut.fusedAt[0]} in ${s2land(s2unlocks[1].schools[1])} unlock ${s2unlocks[1].unlocks[0].items.join(', ')}; ${s2ut.fusedAt[0]} and 1 unlock nothing there yet.

## See also
[[Legendary variants]] (the kinds and their drop chances) · [[Forged]] · [[Interactive map]] · [[World Map]]
`);

page('Season 2', 'article', ['Progression', 'Season 2'], `
**Season 2** (from game version ${data.meta.season2From}) turns [[Depth]] into a world you cross: nine lands, one for each build, each a chain of islands that ends in a capital. Win runs, take land, beat bosses - the rest opens as you go.

## What is new
- **[[World Map]]** - every depth you win is also one depth to spend on the map. Spend them on tiles, take islands and fight their bosses.
- **[[Map bosses]]** - every island has a boss, some tiles a miniboss. Bosses drop no loot: a win opens the next island and gives a talent point and +1 World Rank.
- **[[Map talents]]** - ${S2.TL.SEASON_MAP_TALENTS.length} talents in three branches (War, Guard, Conquest) for map fights.
- **[[Reaches]]** - past each capital the islands go on without end, with Wonders on the horizon.
- **[[Raid Wars]]** - raids fight over the same islands with 5 builds; the raid that kills an island's raid boss at the highest level holds it.
- **New kinds of Legendary** - map bosses unlock **[[Forged]]**${VARIANTS_LIVE ? ', Ancient, Cursed, Fused and Capstone (see [[Legendary variants]])' : ''} drops for each land.
- **${(dungeons.find((d) => /grove/i.test(d.name)) || { name: 'The Hollow Grove' }).name}** - a new dungeon (see [[Dungeons]]).
- **Hunts on the map** - each Hunt gets its own land on the World Map; join it from there (see [[Hunt]]).
- **[[Old gear]]** - gear from before the Season fights at ${OLD}% in Arena, Dungeons, and against map and raid bosses.
- **Leftovers from Season 1** - the Craft banner turns leftover Cores, Temper and Perfect Reforges into Dust, and Shards into Dust or [[Prismatic]] pulls.
- **Dungeon levels stretched ×${M.dgConst.DUNGEONS_LEVEL_STRETCH || 1}** - one old level is ${M.dgConst.DUNGEONS_LEVEL_STRETCH || 1} levels now, with smaller steps between them (see [[Dungeons]]).
${ARENA_RULES.teamLive ? '- **Ranked Arena is 3v3** - a match is one fight of your three kits against theirs (FRONT, MID, BACK), no longer a best-of-3 series of duels; a win with no kit lost is a 3:0 (see [[Arena]]).' : '- **Arena 3v3** - a team fight of three builds against three is in the game for testers only, not out yet; ranked Arena stays a best-of-3 series.'}

## Game 1.0.11
- **Boss Builds** - ${S2.RWM.RAID_WAR_TUNING.buildsPerMember} builds just for [[Map bosses]] and [[Raid Wars]] bosses, separate from your loadouts; an item can sit in them and your loadouts at the same time.
- **Raid Wars teams** - the ${S2.RWM.RAID_WAR_TUNING.slots.length} builds of a team must come from ${S2.RWM.RAID_WAR_TUNING.slots.length} different players of the raid; members offer their Boss Builds to the raid.
- **Party meter** - after a fight (or for a whole Dungeon run): the damage, healing, shielding and damage taken of each build.
- **Pets** can no longer carry Cursed, Ancient or Fused items: they have no effect on a pet (see [[Pets]]).
- **Taunt** (rune) - the text now says it plainly: basic attacks still hit your front fighter.
- **Profile layout** - the Profile's blocks can be moved, hidden and restyled, with the Season map as the background.
- Fights work as before: on the same seeds Arena, Depth, Dungeons, Map and Raid Wars fights give the same results as 1.0.10.79.

## See also
[[Past seasons]] · [[Raid]] (raid levels and raid cards)
`);

page('World Map', 'article', ['Progression', 'Season 2'], `
The **World Map** is Season 2's [[Depth]]: every depth you win is also one depth to spend on the map (the yellow number at the top left). Tap a tile that is not yours, then **MARCH**: each tile on the way costs depths, and lit tiles are yours.

**[[Interactive map]]** - the whole map to click through: every tile's price, landmarks, minibosses, each island's boss and the Reaches.

## Lands
Nine lands, one for each school, around **${s2core ? s2core.name : 'the Core'}** in the middle (${s2core ? s2core.tileKeys.length : '-'} tiles, ${S2.WM.SEASON_MAP_CORE_TILE_COST} depths a tile). Each land is a chain of islands; its last island is the land's **capital**.

| Land | School | Islands | Tiles | Capital |
| --- | --- | --- | --- | --- |
${s2lands.map(s2landRow).join('\n')}

${s2minis} tiles hold a **miniboss** (see [[Map bosses]]).

## Tile prices
A tile costs more the further its island is along the chain (depths per tile):

| Island | ${S2.WM.SEASON_MAP_STEP_TILE_COST.map((_, i) => i + 1).join(' | ')} |
| --- | ${S2.WM.SEASON_MAP_STEP_TILE_COST.map(() => '---').join(' | ')} |
| Depths per tile | ${S2.WM.SEASON_MAP_STEP_TILE_COST.join(' | ')} |

- You can fight an island's boss once you own **${Math.round(S2.WM.SEASON_MAP_BOSS_SHARE * 100)}%** of its tiles. Red islands are sealed until you beat the boss in front of them.
- Tiles left on islands you passed stay for sale at the same price.

## Landmarks
${Object.values(S2.WM.SEASON_MAP_LANDMARKS).map((l) => `- **${l.label}** - costs ${l.costMult}× a tile${l.perkTiles > 1 ? `, counts as ${l.perkTiles} tiles for map power` : ''}${l.cacheTiles ? `, gives back the depths of ${l.cacheTiles} tiles` : ''}${l.sight ? `, shows the map ${l.sight} tiles around it` : ''}.`).join('\n')}

## World Rank
Your **World Rank** is the number of island bosses you have beaten, anywhere on the map. It sits above your Depth.
- Drop Quality floor: starts at **${s2wt.qualityFloorStartPct}%** and rises **${s2wt.qualityFloorPerRankPct}%** per World Rank, up to **${s2wt.qualityFloorMaxPct}%** (see [[Quality]]).
- [[Prismatic]] chance: **+${s2wt.prismaticPerRankPct}%** per World Rank and **+${s2wt.prismaticPerCapitalPct}%** per capital.

## Map power
**MAP POWER** shows every bonus your land gives you in boss fights. It counts in map fights only (bosses and minibosses).
- **Tiles**: builds of a land's school deal **+${s2bt.perks.perTilePct}%** damage per tile you own there, for the first ${s2bt.perks.fullTiles} tiles, then **+${s2bt.perks.slowTilePct}%** per tile.
- **Whole islands**: **+${s2bt.perks.healthPerRegionPct}%** health for every build, per island with every tile conquered.
- **Land bonus**: every island boss you beat in a land gives every build, whatever its school:

| Land | Per boss beaten |
| --- | --- |
${s2lands.map(([s, x]) => `| ${x.land} | ${s2perkText[s] || '-'} |`).join('\n')}

[[Map talents]] and [[Reaches]] add to map power too.
${VARIANTS_LIVE ? `
## New Legendaries
Bosses unlock the new kinds of Legendary for their land - see [[Legendary variants]] and [[Forged]].
` : `
## Forged
Beating a land's first boss unlocks **[[Forged]]** drops of that land's school.
`}`);

page('Map bosses', 'article', ['Progression', 'Season 2'], `
Every island on the [[World Map]] has a **boss**: own ${Math.round(S2.WM.SEASON_MAP_BOSS_SHARE * 100)}% of the island's tiles, tap the big circle under the island's name, then **FIGHT**. Bosses drop no loot. A win opens the next island and gives **1 talent point** ([[Map talents]]) and **+1 World Rank**.

In Season 2 the [[Depth]] Auto-Run comes from the map too: every island boss you beat gives **+${modWith('MAP_AUTO_RUNS_PER_BOSS').MAP_AUTO_RUNS_PER_BOSS} auto-runs**, up to **${modWith('MAP_AUTO_RUNS_PER_BOSS').MAP_AUTO_RUNS_MAX}**.

## How a boss fight works
- Your builds fight the boss together, for **${s2bt.maxRounds} rounds** (Long Hunt and Lightning land bonuses add rounds).
- **How many builds fight**: 1 below boss level ${s2bt.buildsFromLevel.two}, 2 from level ${s2bt.buildsFromLevel.two}, 3 from level ${s2bt.buildsFromLevel.three}. They are your **Boss Builds** (${S2.RWM.RAID_WAR_TUNING.buildsPerMember} builds just for map and raid bosses, see [[Raid Wars]]).
- **Weak schools**: a boss is weak to its land's school, then the next land on the map and the one before (one per build). Builds of other schools deal **${Math.round(s2bt.offSchoolDamageMult * 100)}%** of their damage.
- **Level**: an island boss's level is its place in the land's chain - the first island's boss is level 1, the capital's level ${s2regions.filter((r) => r.school === 'fire').length}. Each level adds about ${Math.round((s2bt.curve.hpGrowth - 1) * 1000) / 10}% health and ${Math.round((s2bt.curve.attackGrowth - 1) * 1000) / 10}% attack.
- **Abilities**: a boss gains another ability every ${s2bt.abilityLevelEvery} levels. A **capital** boss (Sovereign) has its land's full set from the start.
- [[Old gear]] fights at ${OLD}%.

## Minibosses
${s2minis} tiles hold a miniboss (a Guardian): ${Math.round(s2bt.miniHpMult * 100)}% of a boss's health and ${Math.round(s2bt.miniAttackMult * 100)}% of its attack. Every miniboss you beat adds **+${s2bt.miniDamagePct}%** damage in that land's map fights.

## Bosses by land
| Land | Boss | Capital boss | Weak to |
| --- | --- | --- | --- |
${s2lands.map(([s, x]) => { const a = s2bossOf(s, 1); const c = s2regions.find((r) => r.school === s && r.isCapital); const cb = S2.MB.describeSeasonMapBoss({ bosses: {} }, c); return `| ${x.land} | ${a.name} | ${cb.name} | ${s2schoolName(s)}, then its neighbours |`; }).join('\n')}

## Abilities
${s2lands.map(([s, x]) => { const c = s2regions.find((r) => r.school === s && r.isCapital); const cb = S2.MB.describeSeasonMapBoss({ bosses: {} }, c); return `### ${x.land}\n${cb.abilityIds.map((id) => '- ' + s2ability(id)).join('\n')}`; }).join('\n\n')}

## See also
[[Reaches]] (the bosses past the capitals) · [[Raid Wars]] (the raid bosses of the same islands) · [[Variant unlocks]] (which boss unlocks which Legendary variant)
`);

page('Map talents', 'article', ['Progression', 'Season 2'], `
Every island boss you slay gives **one talent point**. ${S2.TL.SEASON_MAP_TALENTS.length} talents in three branches: ${S2.TL.SEASON_MAP_TALENT_BRANCH_ORDER.map((b) => `**${S2.TL.SEASON_MAP_TALENT_BRANCHES[b].label}** (${S2.TL.SEASON_MAP_TALENT_BRANCHES[b].text.replace(/\.$/, '').toLowerCase()})`).join(', ')}. Talents count in map fights and on the map only. Open them with the arrow at the top middle of the map, then **TALENTS**.

- A branch has ${S2.TL.SEASON_MAP_TALENT_TUNING.rows} rows; each row needs **${S2.TL.SEASON_MAP_TALENT_TUNING.rowPoints} points** spent in that branch before it opens.
- Some talents need another one first.

${S2.TL.SEASON_MAP_TALENT_BRANCH_ORDER.map((b) => `## ${S2.TL.SEASON_MAP_TALENT_BRANCHES[b].label}
| Row | Talent | Ranks | Effect |
| --- | --- | --- | --- |
${S2.TL.SEASON_MAP_TALENTS.filter((t) => t.branch === b).sort((x, y) => x.row - y.row || x.col - y.col).map((t) => { const vals = t.shown || t.values; const req = t.requires ? S2.TL.SEASON_MAP_TALENTS.find((x) => x.id === t.requires) : null; return `| ${t.row} | **${t.label}**${req ? ` (needs ${req.label})` : ''} | ${t.maxRank} | ${t.text.replace('{n}', vals.join(' / '))} |`; }).join('\n')}`).join('\n\n')}
`);

page('Interactive map', 'article', ['Progression', 'Season 2'], `
The Season 2 [[World Map]]. Click a tile to see what it costs, its landmark or miniboss, the island it is on (its price, when its boss opens, the boss and its abilities at the level you pick) and, on a capital, the [[Reaches]] behind it. "Tile price" colours every tile by its price in depths.

{{worldmap}}

- Prices are without [[Map talents]]: Thrift takes up to 10% off every tile, Mason up to 25% off landmarks, Cartographer up to 9% off Reach tiles, Plunder adds up to 50% to a Cache.
- A boss's level is 1 + the bosses and minibosses already beaten in its land, so it depends on the order you take them in (see [[Map bosses]]).
`);

page('Reaches', 'article', ['Progression', 'Season 2'], `
Beyond every capital the sea goes on: each land has a **Reach**, a chain of islands with no end. A Reach opens when you beat its land's capital boss.

- Reach bosses start past level **${s2rt.ladderLevel}** and fight with 3 builds (unless a twist says otherwise); each island adds about ${Math.round((s2rt.hpGrowth - 1) * 100)}% health and ${Math.round((s2rt.attackGrowth - 1) * 100)}% attack.
- An island has **${s2rt.tilesPerIsland} tiles**; ${s2rt.bossTiles} of them open its boss. Tiles start at **${s2fmt(s2rt.tileCostStart)}** depths and cost ${s2rt.tileCostStep} more on every island.
- Every Reach tile gives **+${s2rt.tileSchoolDamagePct}%** damage to builds of that Reach's school and **+${s2rt.tileHealthPct}%** health. Reach bonuses **multiply** everything else, so they keep counting however far you go.
- Every ${s2rt.wonderEvery}th island is a **Wonder**: a bigger island (${s2rt.wonderTiles} tiles, ${s2rt.wonderBossTiles} to open the boss) with a much tougher boss (×${s2rt.wonderHpMult} health). Beating it gives every build **+${s2rt.wonderAllDamagePct}%** damage.

## Twists
Each Reach island rolls a twist:

| Twist | Rule |
| --- | --- |
${Object.values(S2.MR.SEASON_MAP_REACH_TWISTS).map((t) => `| ${t.label} | ${t.text} |`).join('\n')}
`);

page('Raid Wars', 'article', ['Progression', 'Season 2'], `
In **Raid Wars** raids fight over the islands of the [[World Map]]. Each island has a **raid boss**, and the raid that kills it at the highest level holds the island. Open the Raids map (the map button at the bottom right of the map, then **RAIDS**) and fight an island's raid boss with your raid.

## The team
A Raid Wars fight takes **${S2.RWM.RAID_WAR_TUNING.slots.length} builds** from **${S2.RWM.RAID_WAR_TUNING.slots.length} different players** of your raid - one build per player - in this order:

| Slot | Role | What it does |
| --- | --- | --- |
${S2.RWM.RAID_WAR_TUNING.slots.map((s, i) => `| ${i + 1} | ${S2.RWM.RAID_WAR_ROLE_LABEL[s]} | ${S2.RWM.RAID_WAR_ROLE_TEXT[s]} |`).join('\n')}

- **Boss Builds**: every member has **${S2.RWM.RAID_WAR_TUNING.buildsPerMember} builds** just for World Map bosses and Raid War bosses. Gear them like a Dungeon kit or copy one of your builds to start from; an item can sit in a Boss Build and in your other loadouts at the same time.
- **Offering builds**: a member offers Boss Builds to the raid, and anyone in the raid can put an offered build in a team (one build of each player per team). A build is copied as it is when offered: tap **UPDATE** after you change its gear.
- Any build can stand in any slot: the slot gives the role. Roles fight with their role rune at level ${S2.RWM.RAID_WAR_TUNING.roleLevel}.
- After a fight the **party meter** shows what each build did.
- An island's raid boss opens for the whole raid when a member has slain that island's own boss on their World Map.
- [[Old gear]] fights at ${OLD}%.

## The fight
- **${S2.RWM.RAID_WAR_TUNING.maxRounds} rounds.** The boss is weak to 3 schools; builds of other schools deal a tenth of their damage.
- **Every kill makes the boss one level stronger for your raid** (+${Math.round((s2bt.curve.hpGrowth - 1) * 100)}% health, +${Math.round((s2bt.curve.attackGrowth - 1) * 100)}% attack), up to +${S2.RWM.RAID_WAR_MAX_PLUS}.
- The raid with the highest kill level holds the island; at the same level, the one that needed fewer rounds.
- Raid Wars pay no loot. They earn emblems, backgrounds and titles for your raid card (see [[Raid]]).

## Raid bosses
Each land has 8 raid bosses; the last one, on the capital, is an **Overlord**.

| Land | Weak to | Island levels | Abilities |
| --- | --- | --- | --- |
${s2lands.map(([s, x]) => { const bs = S2.RWM.raidWarRegionKeys().filter((k) => k.startsWith(s + '-')).map((k) => S2.RWM.describeRaidWarBoss(k)); const last = bs[bs.length - 1]; return `| ${x.land} | ${bs[0].weakTo.map(s2schoolName).join(', ')} | ${bs.map((b) => b.level).join(' · ')} | ${[...new Set(bs.flatMap((b) => b.abilityIds))].map((id) => (S2.AB[id] || {}).title || id).join(', ')} |`; }).join('\n')}

## Abilities
${[...new Set(S2.RWM.raidWarRegionKeys().flatMap((k) => S2.RWM.describeRaidWarBoss(k).abilityIds))].map((id) => '- ' + s2ability(id)).join('\n')}
`);

page('Forged', 'article', ['Items', 'Legendary', 'Season 2'], `
A **Forged** Legendary is a normal Legendary dropped in its forged form (Season 2): the same item at **${s2forged.minQualityPct}% Quality or better**, with its Legendary effect **${s2forged.effectPct}% stronger** and its school's name in front.

- Unlock: beat the **first island boss** of a land on the [[World Map]]; from then on any normal Legendary of that land's school can drop Forged.
- Chance: **${Math.round(s2forged.dropChance * 1000) / 10}%** of the Legendary drops of an unlocked school.
- ${(S2.FG.FORGED_EXCLUDED_EFFECTS || []).length ? `Not every effect can be forged (excluded: ${[...S2.FG.FORGED_EXCLUDED_EFFECTS].map((x) => s2cap(String(x).replace(/_/g, ' '))).join(', ')}).` : ''}

| School | Forged name |
| --- | --- |
${Object.entries(S2.FG.FORGED_PREFIX).map(([s, p]) => `| ${s2schoolName(s === 'burn' ? 'fire' : s)} | ${p} ... |`).join('\n')}
`);

// A hidden page (kind 'hidden'): only by its address - not in All pages,
// search, categories, the menu or the wiki bot (server/routes/wiki.js).
page('Past seasons', 'article', ['Progression'], `
The history of Just Loot's Seasons: what each one brought, what it changed and what was left of it when it ended. For the Season running now, see the countdown above the menu.

| Season | Game versions | Ended | Headline |
| --- | --- | --- | --- |
| Preseason | up to the Season 1 update | when Season 1 began | Vampire and Thorns schools, 12 new Legendaries, a new Mythic |
| Season 1 | 1.0.10.3 - 1.0.10.73 | 26 November 2026 | Dungeons, Runes, Temper, Shards, Season Pass, Depth Adventures |
| [[Season 2]] | from ${data.meta.season2From} | running | [[World Map]], [[Map bosses]], [[Raid Wars]], [[Forged]] and Capstone Legendaries |

After Season 1 the [[Pre-Season Balance Patch]] (1.0.10.78, 26 November 2026) rebalanced every damage school and shortened Arena fights before the next Season.

## Preseason
The Preseason set the stage for the first Season: two new schools and the items to build them.

### New schools and items
- **Two new schools:** [[Masteries & schools|Vampire and Thorns]], with their own Mastery.
- **12 new Legendaries:**
  - Vampire - Bloodfeast Crown, Sanguine Cuirass, Vampiric Grasp, Bloodthrill Treads, Exsanguinate Band, Crimson Fang.
  - Thorns - Briar Crown, Spike Mantle, Razorwire Gauntlets, Ironbark Greaves, Living Briar, Thornlance.
- **New Mythic:** Cuirass of the Bloodhunt (Execute).
- **New statuses:** Ionize, Umbra, Dazed and Sanguine (see [[Status effects]]).

### Balance
- Most Legendaries and Mythics lost Critical Rating from their lines; the school Mastery rolls higher, and Execute, Thorns and Vampire gear rolls Attack Power.
- A new Score formula for items.
- **Fire Mastery**'s apply cap dropped from 70 to 58.
- Hotfixes followed (up to Preseason hotfix 4) before the Season began.

## Season 1
**Ended:** 26 November 2026. Game versions 1.0.10.3 to 1.0.10.73.

Hunts #11 to #18 ran during Season 1 - see [[Past hunts]].

Season 1 was the first real Season: a fresh start for everyone, a new mode, new currencies and a ladder of new upgrades.

### New in Season 1
- **[[Dungeons]]** - a party of 3 kits clears the **Sunken Crypt**: 9 chambers, 3 bosses and the Sunken Crypt Sovereign at the end, with levels up to +999.
- **[[Runes]]** - one rune per Dungeon kit (Heal Spread, Warding, Cleave, Bloodlust, Executioner, Bulwark, Taunt), levelled up with duplicates.
- **[[Temper]]** - raises a Season item's Quality in +1% steps up to 100%; it never fails.
- **Season currencies** - Shards buy packs, Cores reforge affixes, Temper raises Quality. Daily caps with a 7-day bank.
- **Season Pass** - 50 levels; it set the Quality floor for the Season: 70% + 0.4% per level, up to 90% at level 50.
- **[[Loot packs]] for Shards** - Seeker (20), Explorer (60), Ancient (150) and the Targeted packs (40 / 120 / 300). Dust no longer bought packs; it bought cosmetics.
- **Raid Season** - every [[Raid]] started again at Season level 0, with Season perks (Auto-Run 10 → 50, loot rarity up to +10%) and a three-tier Daily Goal (Bronze / Silver / Gold).
- **New pets** - the roster grew to 13 families and 52 pets, hatched from Dungeon eggs.

### Combat changes
- **New rating scales** - one good line could no longer almost cap a chance stat:

| Stat | Before | Season 1 |
| --- | --- | --- |
| Crit | 350 | 570 |
| Dodge | 350 | 1,820 |
| Block | 300 | 730 |
| Life Steal | 250 | 3,670 |
| Attack Speed | 250 | 250 |
| Resist | 450 | 450 |

- **Lightning** procs and Shock no longer take Armor - Armor only reduces attacks. Tempest: Shock ticks ignore 10% of the enemy's Elemental Resist.
- **Bramble Heart** (Thornbound pet mastery): the first hit taken each fight is reflected in full.
- **The opponent's pet** now fights in the [[Arena]].

### Patches
- **1.0.10.7 - Arena balance:** reflect damage × 0.75 in the Arena, one hit reflects at most 2.5% of the attacker's max Health, Briarskin's fight-start Barrier halved in the Arena, each Legendary or Mythic in only one of the 3 Arena kits, Sanguine damage taken scales with Vampire commitment.
- **1.0.10.35:** no more cap of 5 Dungeon eggs per type; effect texts say "attack" / "hit" instead of "strike" / "autos".
- **1.0.10.45 - [[Depth Adventure|Depth Adventures]]:** Rooms, Rifts, Regions and Guardians; a new Power number replaced Power and Item Level; enemies weaker at the start (full strength at depth 1,000); defeats and salvage paid Shards instead of Dust; the Dust Mine, Depth Collapse and Fishing Hole minigames were removed; The Emberforge opened for everyone; every Dungeon clear guaranteed a Legendary; no daily Arena defense cap.
- **1.0.10.62:** no combat changes.

### When it ended
- All gear from Season 1 became **[[Old gear]]**: it still works everywhere, but fights at reduced power in the Arena and party Dungeons.
- Raids kept their all-time level; the Season level starts again with the next Season.
`);

page('Pre-Season Balance Patch', 'article', ['Progression', 'Mechanics'], `
**Game version 1.0.10.78, 26 November 2026** - released between [[Past seasons|Season 1]] and the next Season. Nothing gets reset.

Almost everyone was farming with Lightning, and Arena fights dragged on. Every build wins its farm fights, so the fastest kill decided what people played: Lightning killed in 1 round, most other schools needed 2-4. The goal of the patch: every damage school clears farm content at about the same speed. Party [[Dungeons]] and [[Hunt]] use the same school numbers.

## Schools
| School | Change | Before | Now |
| --- | --- | --- | --- |
| Lightning | Lightning proc damage scale | 0.92 | 0.5 |
| Lightning | Ionize (Voltaic Touch): Lightning damage taken | +40% | +25% |
| Bleed | Bleed tick base | 4.9 | 11 |
| Bleed | Extra per stack | 28% | 16% |
| Fire | Burn tick base | 6.8 | 12 |
| Fire | Inferno ramp | +4.5% a tick, up to 42% | +2.5% a tick, up to 20% |
| Poison | Poison proc damage scale | 1.05 | 1.6 |
| Poison | Decay ramp | +5.5% a tick, up to 75% | +4% a tick, up to 50% |
| Thorns | Thorns reflect base | 12 | 18 |
| Thorns | Razorwire base | 24 | 36 |
| Execute | Prey Mark tick (4+ Execute pieces) | AP 5.5% + Mastery 2.8% | AP 16% + Mastery 8% |

- **Lightning**: Shock ticks are unchanged - the cut is to the Lightning procs.
- **Bleed**: one stack hits more than twice as hard as before, full stacks about 50% harder.
- **Fire**: starts faster and ends about where it was.
- **Thorns**: the [[Arena]] keeps its own reflect limits (-25% reflect, at most 2.5% of max Health per hit).
- **Execute**: Prey Mark ticks about 3× stronger; splash kits without 4 Execute pieces are unchanged.

## Arena: shorter fights
| | Before | Now |
| --- | --- | --- |
| Duel Health | × 2 | × 1.5 (-25%) |
| Healing and Barriers start to fade | round 10 (-10% a round) | round 6 (-12.5% a round) |
| Healing and Barriers gone | round 19 | round 13 |

The average Arena fight is about a third shorter; Barrier and heal stall kits are hit the most.

## See also
- [[Past seasons]] - what each Season changed.
- [[Masteries & schools]] - every school with the current numbers.
`);

page('Past hunts', 'article', ['Progression'], `
Every [[Hunt]] so far: the rules that made it different, its bosses and its rewards. Hunts start from scratch - a fresh hunt bag, depth 1 - and your main loadouts stay untouched. All times are Central European time (CET / CEST).

| # | Name | Dates | Format | Boss |
| --- | --- | --- | --- | --- |
| 1 | The first Hunt | July 2026, 24 hours | Classic | Hunt boss |
| 2 | Hunt #2 | 26 - 27 July | Classic | Hunt boss |
| 3 | Lava Forge Week | 2 - 3 August | Classic | Hunt boss |
| 4 | Epics Only Week | 9 - 10 August | Classic | Hunt boss |
| 5 | Spider Siege | 16 - 17 August | Community boss | Arachne the Broodmother |
| 6 | Dragon's Lair | 23 - 24 August | Community boss | Aurum the Golden Hoarder |
| 7 | The Last Stand | 28 - 31 August | Hardcore | - (reach depth 100) |
| 8 | Vault Rush | 11 - 14 September | Classic | Vault boss |
| 9 | Community Hunt | 18 - 21 September | Community boss | Vault Warden |
| 10 | Frontier Damage | 25 - 28 September | Frontier | - (no final boss) |
| 11 | The Sunken Crypt | 2 - 5 October | Community boss | Sunken Crypt Sovereign |
| 12 | Legendary Rain | 9 - 12 October | Community boss | Gilded Tempest |
| 13 | Wyrmforge | 16 - 19 October | Community boss | Aurum the Golden Hoarder |
| 14 | Mythic Vein | 23 - 26 October | Community boss | Mythra, Heart of the Vein |
| 15 | Night of 13 | 30 October - 2 November | Community boss | The Hollow Matron |
| 16 | Rooms | 6 - 9 November | Community boss | The Warden |
| 17 | Mythic Rooms | from 13 November | Community boss | The Mythwright |
| 18 | One-Shot | 20 - 23 November | Rounds | - (deepest depth wins) |

## Formats
- **Classic** - burn your runs building a kit, then fight the Hunt boss. Hunts #1 - #4: a 10-round damage test, only your best result counts. From Hunt #8: up to 10 boss fights, the total damage is your score.
- **Community boss** - the same, but every hunter's damage also chips one shared HP pool. Bring it down together and everyone gets a bonus.
- **Hardcore** - a few lives and a target depth. Ranked by highest depth, then lives left, then fewest runs.
- **Frontier** - no final boss: the damage of every run that beats a new depth is your score; dying or replaying an old depth scores 0.
- **Rounds** - no run limit: a budget of combat rounds, and the deepest depth wins.

## July - August 2026: the first Hunts
### Hunt #1
The first official Just Loot Hunt, open for 24 hours. Fresh Hunt character, 200 runs, then at least one boss attempt; the final ranking used your best Hunt result.
- **Rewards:** Participant (all 200 runs and a boss attempt) 500 Dust · Top 25% 1,000 · Top 10 1,500 · Top 3 3,000 · Champion 5,000 Dust, with Hunt #1 Participant / Top 10 / Top 3 / Champion titles.
- Its success made Hunts a **weekly** main mode.

### Hunt #2
26 July 18:00 CEST - 27 July 23:59 CEST, 30 hours, 200 runs. It introduced **Hunt modifiers**: from now on every Hunt brings its own rules, affixes or modifiers, announced before it starts.

### Hunt #3 - Lava Forge Week
2 August 18:00 - 3 August 23:59.
- All Burn damage +50%.
- 400 starting Dust; Reforge completely free of Dust.
- 200 runs, then the Hunt boss (10-round damage test) as often as you like - only the best counts.
- **Rewards** (stacking with placement): Participant 2,000 Dust + *Hunter* · Top 25% +4,000 · Top 10 +8,000 + *Hunt Veteran* · Top 3 +16,000 + *Hunt Finalist* · Winner +32,000 + *Hunt Champion*.
- Auto salvage became off by default in Hunts.

### Hunt #4 - Epics Only Week
9 August 18:00 - 10 August 23:59. The Hunt dropped **only Epics**. Same format and rewards as Hunt #3.

### Hunt #5 - Spider Siege
16 August 18:00 - 17 August 23:59. App 1.0.7.23.
- 200 runs, 200 starting Dust, spider bosses along the way.
- The first **shared community boss**: **Arachne the Broodmother**. 10 boss runs; your total damage ranks you.
- From here on you get the dust of your **highest** placement only.
- **Rewards:** Participant 2,000 Dust + *Web Walker* · Top 25% 4,000 · Top 10 8,000 + *Silk Striker* · Top 3 16,000 + *Brood Hunter* · Winner 32,000 + *Broodmother Slayer*.
- **Community kill:** a Rare Spider Egg for every boss fighter, an Epic Spider Egg for the winner.

### Hunt #6 - Dragon's Lair
23 August 18:00 - 24 August 23:59. App 1.0.8.6.
- 200 runs, **0 starting Dust** - earn everything in the Lair.
- A dragon boss every 10 depths, each with a guaranteed Legendary.
- Community boss **Aurum the Golden Hoarder**, 750 million HP, 10 boss runs.
- **Rewards:** Participant 2,000 Dust + *Hoard Seeker* · Top 25% 4,000 · Top 10 8,000 + *Scale Striker* · Top 3 16,000 + *Dragon Raider* · Winner 32,000 + *Golden Hoarder Slayer*.
- **Community kill:** a Dragon Egg for everyone who used all 10 boss runs.

### Hunt #7 - Hardcore Hunt: The Last Stand
28 August 18:00 - 31 August 18:00. App 1.0.8.11.

From this Hunt on, Hunts run over the **whole weekend** (Friday to Monday evening), so players in Europe, the Americas, Asia and Australia all get a fair window.
- 72 hours, **3 lives**, goal: reach **depth 100**. Fresh inventory, 0 Dust.
- Every combat attempt costs a run, every death a life; at 0 lives you are out. Unlocked depths can be replayed to farm.
- **Board:** highest depth, then most lives left, then fewest runs; still tied - whoever got there first.
- **Rewards:** everyone 2,000 Dust + *Hardcore Hunter* · Top 25 4,000 · Top 10 8,000 + *Depth Veteran* · Top 3 16,000 + *Iron Heart* · #1 32,000 + *Last Stand Champion*. Dust does not stack, titles do.
- **Eggs:** #1 Void Egg · #2-3 Gilded Egg · #4-10 Weathered Egg. Reaching depth 100 earned the limited *Survivor* title.

## September 2026: Classic returns, Frontier arrives
### Hunt #8 - Vault Rush
11 - 14 September. App 1.0.9.24. Back to Classic: 72 hours, 200 runs, 400 starter Dust, then **up to 10 boss fights** - the total damage of all 10 is your score. Gear can be swapped between boss fights.
- **Rewards:** everyone 2,000 Dust + *Vault Seeker* + Speckled Egg · Top 25% 4,000 + Weathered Egg · #4-10 8,000 + *Bag Breaker* + Runed Egg · #2-3 16,000 + *Deep Looter* + Gilded Egg · #1 32,000 + *Vault Sovereign* + Void Egg.

### Hunt #9 - Community Hunt
18 - 21 September. App 1.0.9.39. 200 runs, 400 starter Dust, a depth boss every 20 depths with a guaranteed Legendary (first clear only), 10 boss fights.
- Community boss **Vault Warden**, one shared 700 million HP bar.
- **Rewards:** everyone 2,000 Dust + *Warden Seeker* + Speckled Egg · Top 25% 4,000 + Weathered Egg · #4-10 8,000 + *Vault Raider* + Runed Egg · #2-3 16,000 + *Deep Warden* + Gilded Egg · #1 32,000 + *Vault Warden Slayer* + Void Egg.
- **Community kill:** an extra Gilded Egg for every hunter who dealt boss damage.

### Hunt #10 - Frontier Damage
25 - 28 September. App 1.0.9.59. The first Hunt **without a final boss**.
- 400 starter Dust, 200 runs. Beat a new depth and all the damage of that run counts.
- Dying at your max depth or replaying an old depth: run spent, 0 damage. Depth bosses at D100 and D200.
- **Rewards:** 1st 32,000 Dust · Void Egg · *Frontier Sovereign* · Top 3 16,000 · Gilded Egg · *Deep Crusher* · Top 10 8,000 · Runed Egg · *Frontier Breaker* · Top 25% 4,000 · Weathered Egg · everyone 2,000 · Speckled Egg · *Depth Striker*.

## October 2026: Season rewards and the Raid board
From Hunt #11 the personal rewards also pay Season currencies - the same table for Hunts #11 - #18:

| Placement | Dust | Perfect Reforges | Cores | Shards | Egg |
| --- | --- | --- | --- | --- | --- |
| 1st | 32,000 | 5 | 45 | 3,000 | Void |
| Top 3 | 16,000 | 3 | 30 | 2,000 | Gilded |
| Top 10 | 8,000 | 2 | 20 | 1,200 | Runed |
| Top 25% | 4,000 | 1 | 10 | 600 | Weathered |
| Everyone | 2,000 | - | 5 | 300 | Speckled |

Hunts #11 - #17 also had a **Raid board**: a raid's score is the boss damage of all its fighters, and your raid is locked at your first boss fight. The top 5 raids pay every fighter on top of the personal rewards: #1 10,000 Dust + 2 Perfect Reforges · #2-3 6,000 Dust + 1 PR · #4-5 3,000 Dust + 1 PR, each with a raid title.

### Hunt #11 - The Sunken Crypt
2 - 5 October. 400 starter Dust, 200 runs, a crypt boss every 20 depths with a guaranteed Legendary.
- Community boss **Sunken Crypt Sovereign**, 2 billion HP - made a lot tougher after the last boss died in under 24 hours.
- The **Raid board** debuted. Raid titles: *Sovereign Slayers* (with a special background), *Crypt Breakers*, *Tide Wardens*.
- Hunt gear got a **HUNT** badge; Arena and Dungeons are disabled while the HUNT loadout is selected.

### Hunt #12 - Legendary Rain
9 - 12 October.
- **Every drop was Legendary** - the Hunt was about which procs you stack.
- 400 starter Dust and only **100 runs**.
- Community boss **Gilded Tempest**, 3 billion HP.
- Titles: *Rain Walker*, *Storm Forged*, *Gilded Tempest*, *Rainmaker*. Raid titles: *Rainmakers*, *Storm Callers*, *Thunder Hold*.

### Hunt #13 - Wyrmforge
16 - 19 October. App 1.0.10.18.
- **Every reforge was a free Perfect Reforge**: pick the stat, the value still rolls; one reforge line per item.
- 400 starter Dust, 200 runs; a dragon boss every 20 depths with a guaranteed Legendary.
- Community boss **Aurum the Golden Hoarder** returned, 2.5 billion HP.
- Titles: *Forge Kindler*, *Anvil Wyrm*, *Hoard Breaker*, *Wyrmforged*. Raid titles: *Hoardslayers*, *Forge Wardens*, *Ember Guard*.

### Hunt #14 - Mythic Vein
23 - 26 October. App 1.0.10.21.
- A boss every 10 depths with a guaranteed **Legendary**, and every 25 depths (D25, D50, D75, D100...) a guaranteed **Mythic**. First clear only.
- 400 starter Dust, 200 runs.
- Community boss **Mythra, Heart of the Vein**, 3 billion HP.
- Titles: *Vein Seeker*, *Deep Delver*, *Mythbound*, *Heart of the Vein*. Raid titles: *Veinbreakers*, *Deep Miners*, *Lode Guard*.

### Hunt #15 - Night of 13
30 October - 2 November, the Halloween Hunt in the Hollowmoor. App 1.0.10.26, which brought the Halloween look for Hunt fights.
- Bosses on the spooky depths, each with a guaranteed Legendary: The Headless Rider (D13) · Lady Hallowmourn (D31) · The Pumpkin King (D66) · Count Nocturne (D99) · Mother Cauldron (D113) · The Hollow Choir (D131) · Grimwick the Gravekeeper (D166) · The Last Candle (D199).
- 400 starter Dust, 200 runs.
- Community boss **The Hollow Matron**, 3 billion HP.
- Titles: *Candlebearer*, *Nightstalker*, *Hallowed Horror*, *Pumpkin Sovereign*. Raid titles: *Coven of the Moon*, *Graveyard Shift*, *Lantern Watch*.

## November 2026: Rooms and rounds
### Hunt #16 - Rooms
6 - 9 November. App 1.0.10.59. The Hunt goes [[Depth Adventure|Depth Adventures]].
- **Rooms every 5 depths:** a random Potion Chamber, Cursed Shrine or Treasure Vault. Potions and bargain shrines stack with no limit, and the buffs active when you reach the boss help in all 10 fights.
- **Hunt Shards:** start at 0, salvage Hunt items for Shards, spend them on packs and reforges. They never touch your main Shards.
- Bosses every 25 depths (D25 - D200), each with a guaranteed Legendary. 200 runs.
- Community boss **The Warden**, 1 billion HP.
- Titles: *Roomwalker*, *Belt Hoarder*, *Shrine Breaker*, *Keeper of Every Room*. Raid titles: *Masters of the Rooms*, *Shrine Walkers*, *Room Raiders*.
- The Halloween combat screen became free for everyone (Settings → Combat screen).

### Hunt #17 - Mythic Rooms
From 13 November. App 1.0.10.67.
- **Chapters of 40 depths:** a Legendary boss at +15 and +30, then a **Mythic** boss at +40.
- Legendary bosses: D15 · D30 · D55 · D70 · D95 · D110 · D135 · D150 · D175 · D190. Mythic bosses: D40 · D80 · D120 · D160 · D200 - 5 guaranteed Mythics on the way to D200.
- Rooms every 10 depths; Hunt Shards are back. 200 runs.
- Community boss **The Mythwright**, 5 billion HP.
- Titles: *Vein Seeker*, *Mythbound*, *Breaker of Chapters*, *The Fifth Mythic*. Raid titles: *Mythic Ascendants*, *Chapter Breakers*, *Vein Runners*.

### Hunt #18 - One-Shot
20 - 23 November. App 1.0.10.73. A brand-new kind of Hunt: **no run limit**.
- **1,500 combat rounds** instead of runs: wins and losses cost the rounds they took. A one-shot costs 1 round, a 9-round grind costs 9.
- **Deepest depth wins**; at the same depth, more rounds left wins.
- Boosted drops from D1: every win has at least a 10% Legendary and 1% Mythic chance.
- Enemies +1.5% HP per depth; rooms every 15 depths (Potion Chamber or Cursed Shrine); Hunt Shards, Ancient Packs guarantee a Legendary.
- No depth bosses, no final boss, no Raid board and no community boss - only your depth.
- Titles: *Round Counter*, *One-Shot Artist*, *Tempo Breaker*, *The Fastest Blade*.

## See also
- [[Hunt]] - how the mode works.
- [[Past seasons]] - what each Season changed.
`);

page('Lore', 'article', ['Lore'], `
The story of Just Loot and its community - wars, rivalries, legends and the moments players still talk about - Season by Season. Write a page for a story and link it under its Season here.

## Preseason 1
The first days of the Loot Lands.
- [[Styx]] - the first and strongest Raid of the Loot Lands, blinded by greed and taken by the plague at the end of the Preseason; empty ever since.

## Season 1
- [[Killmoves]] - the zombie Raid: no leader, still members, still open to join.
- [[NSFW]] - *Not Safe For Work*, the Raid [[Tachykir]] founded in Season 1 to conquer the Loot Lands; its members top the leaderboards.

## Season 2
- [[The Great War]] - NSFW and Bread Gang against Just Loot HQ, from 1 December 2026.
`);

page('Styx', 'article', ['Lore'], `
**Styx** was a Raid of the **Loot Lands** - one of the first banners ever raised there, standing since the land had a name, and for the whole Preseason **the strongest Raid of them all**. But greed blinded it, and at the end of the Preseason a **plague** swept through it and took it whole. Today Styx is empty: a relic of the old days that nobody has the heart to tear down.

## The first banner
In the first days, the Loot Lands were a wild place where the Depth was still shallow and the gear borrowed. Styx was there from the very beginning. Its hall stood on the bank of a black river - the river it took its name from, flowing down into the Depth - and for a long time it was the place new adventurers were sent to: *"go to Styx, they will show you how to push Depth."*

- **Founded:** with the Loot Lands themselves - no one alive remembers a time without it.
- **Seat:** a stone hall on the bank of the black river, its doors facing the Depth.
- **Banner:** a silver coin on black water - the toll for the crossing, paid by every member who went down and came back.
- **Known for:** the Depth pushes. Styx raiders pushed Depth further than anyone else in the Preseason - and every time, they came back with more.

## The strongest Raid
Styx was the oldest Raid and the strongest one. No other banner pushed Depth as far, no other hall was as full of Legendaries, and every Raid of the Preseason measured itself against it - and lost. Its members kept the first maps of the Depth and the first lists of what dropped where, and younger Raids were founded by people who had learned the game in its hall.

The first rule of the Loot Lands was theirs, and everyone still repeats it: *never push Depth alone, never come back empty-handed.*

## Blinded by greed
In the end the second half of that rule was the only half Styx heard. Strength was no longer enough - it had to be **more**: more loot, more Depth, more than everyone else. The pushes got longer and the warnings got shorter.
- Members who came back from a push hurt were sent straight back into the Depth; the hall counted the loot first and the raiders second.
- The old maps marked Depths to stay away from. Styx crossed them out - there was loot past them.
- Other Raids that asked for a share of the river, or warned that something was wrong down in the Depth, were laughed out of the hall.

Styx kept winning, so no one inside saw it. Greed had covered their eyes.

## The plague
Near the end of the Preseason, from a Depth the old maps had warned about, something came up the black river with the loot. It started small - a raider who came back from a push tired and quiet, then another. The healers called it **Depth sickness**; the old members called it **the Plague**. It spread through the hall in days, not weeks:

1. First the pushes stopped - no one wanted to go down into the Depth any more.
2. Then the hall went quiet - the training rooms empty, the banner left unmended.
3. By the last days of the Preseason, Styx had no one left to answer its call.

No one knows for sure what the Plague was. Some say it rose from the Depth Styx was told never to reach; some say it was the hoard itself - that Styx carried it home in its own chests, one push at a time. The other Raids burned the old maps and never spoke of the river again.

## Styx today
Styx still stands, and it is still a Raid - but an **empty** one. Its hall is silent, its roster blank, its banner hangs torn over a door no one opens. Players who pass it on the way to the Depth leave a coin at the doorstep, the old toll for the crossing, for the ones who never came back.

It is a **relic of the past**: the first chapter of the Loot Lands and a warning carved in stone - the strongest Raid of its age, undone not by an enemy but by its own greed. Every Raid, however strong, can go quiet.

## See also
- [[Lore]] - Preseason 1.
- [[Raid]] - how Raids work.
`);

page('Vomica', 'article', [], `
**Vomica the Flawless** is a player of the **Loot Lands** who deals only in the finest item Quality and collects all things collectible. Vomica set its first mark on the Loot Lands at the top of the **gear quality leaderboard** - and left [[Killmoves]] for [[NSFW]] to take the collection further.

## Killmoves
When Vomica first found the lands of Just Loot, the first banner it joined was [[Killmoves]]. Vomica stayed there for a Season to get its bearings - long enough to watch the Raid fall apart. Interest and motivation faded at the top, the leaders stopped leading, and Killmoves slid into the glitched, leaderless zombie state it is still in today.

## Season 1: the Flawless
Season 1 was Vomica's season of marks.
- **First on gear quality.** Vomica came **first on the gear quality leaderboard** - the title *the Flawless* comes from it. Of every leaderboard, Quality is the one where Vomica truly set its first mark on the Loot Lands. See [[Quality]].
- **Top on the rest.** On most other leaderboards Vomica stayed in the top percent.
- **Master in the Arena.** Vomica reached **Master** in the [[Arena]].
- **Dungeons.** Titles earned in the [[Dungeons]].
- **Hunts.** Vomica took part in many [[Hunt|Hunts]] and finished at the top tier often enough to earn many fancy Hunt titles.
- **A full collection.** Vomica amassed a full collection - the Legendaries, Mythics and the rest of what the Loot Lands let a player collect.

## NSFW
After the Season, Vomica the Flawless left Killmoves with its large collection of fine-quality loot and joined a new Raid: [[NSFW]]. There Vomica could be a productive member again - with more and better tools to keep amassing the finest loot the Loot Lands drop.

## The Great War
Vomica the Flawless now has its eyes on [[The Great War]]: across the newly discovered frontiers of the Loot Lands, alongside NSFW and Bread Gang, to aid the alliance and destroy **[LOOT] Just Loot HQ**, the Raid that has sprung up in the lands.

## See also
- [[NSFW]] - Vomica's Raid.
- [[Killmoves]] - its first Raid.
- [[Quality]] - what the Flawless is first in.
`);

page('Killmoves', 'article', ['Lore'], `
**Killmoves** is a Raid of the **Loot Lands** - and a **zombie**. It has members but no leader: the people who led it lost interest and motivation, and the Raid was left behind in a glitched, leaderless state. It can still be joined, and it still has a roster, but nobody is steering it.

## What it was
Killmoves was one of the Raids new players joined when they first found the Loot Lands. [[Vomica]] was one of them: Killmoves was the first banner Vomica joined, and Vomica stayed there for a Season to get its bearings.

## How it fell apart
It did not end in a war or a defeat. It ended quietly, from the top:
1. The leaders' interest faded.
2. Motivation went with it - fewer plans, fewer pushes, fewer answers.
3. The leaders stopped leading, and no one took their place.

## The zombie Raid
Killmoves today walks on without a head.
- **Members:** still there - the roster did not empty, and some of its raiders still log in under the banner.
- **Leader:** none. The Raid is stuck in a glitched, leaderless state.
- **Joining:** still possible - the door is open, but there is no one at the head of the hall to greet anyone.

Players who outgrew it moved on - [[Vomica]] left with a full collection for [[NSFW]]. The ones who stayed keep the banner up, out of habit or loyalty, in a Raid that is neither alive nor gone.

## See also
- [[Lore]] - Season 1.
- [[Vomica]] - who joined it first and left it for NSFW.
- [[Styx]] - the other Raid that went quiet, though Styx is empty and Killmoves is not.
- [[Raid]] - how Raids work.
`);

page('NSFW', 'article', ['Lore'], `
**NSFW** - *Not Safe For Work* - is a Raid of the **Loot Lands**, founded in **Season 1** by [[Tachykir]]. It has one goal and has never hidden it: **to conquer the Loot Lands**. Its members are found at the top of the leaderboards - in the first places, and in a lot of the high ones under them.

## The founding
Season 1 opened the Loot Lands wide: Dungeons, Runes, the Season Pass, Depth Adventures - and a whole new race to the top. [[Tachykir]] did not want a seat in someone else's hall, and raised a new banner instead - named for what playing at the top really costs: hours no workday has room for. *Not Safe For Work.*

- **Founded:** Season 1.
- **Founder and leader:** [[Tachykir]].
- **Goal:** the conquest of the Loot Lands - every leaderboard, every season.
- **Motto:** *first place is the only safe place.*

## The conquest
NSFW does not measure itself against other Raids; it measures itself against the leaderboards.
- **First places.** NSFW members have taken first places on the Loot Lands' leaderboards - and they do not hand them back easily.
- **High places.** Under the first places, the rest of the top is crowded with the NSFW banner. A leaderboard without an NSFW name near the top is a rare sight.
- **Every front.** [[Depth]] pushes, the [[Arena]], [[Dungeons]], [[Hunt|Hunts]] - wherever there is a ranking, NSFW is climbing it.

How they do it is no secret either: the builds are planned, optimized and argued over until they hold up, and then pushed further. Where another Raid calls a build finished, NSFW calls it a starting point.

## Members
- [[Erebus]]
- [[Tachykir]]
- [[Vomica]]
- ... and more

## Rivals and allies
A Raid that wants the whole map makes enemies. In Season 2 NSFW was about to cross swords with **Bread Gang** - and instead the two Raids joined forces against **Just Loot HQ**, the biggest Raid in the game. That story is [[The Great War]].

## See also
- [[Lore]] - Season 1.
- [[Tachykir]] - its founder.
- [[The Great War]] - NSFW and Bread Gang against Just Loot HQ.
- [[Raid]] - how Raids work.
`);

page('The Great War', 'article', ['Lore'], `
**Announcement:** the **Great War** begins on **1 December 2026 at 17:00 CET** (16:00 UTC).

{{image:the-great-war.webp|The alliance storms the steps of Just Loot HQ}}

What started as the *Great NSFW and Baguettes War* is over before the first blow: the two Raids that were about to fight each other have joined forces. **NSFW** and **Bread Gang** are now allies - and they march together against **Just Loot HQ**.

## The sides
| Side | Raid | Led by |
| --- | --- | --- |
| The Alliance | **[[NSFW]]** | **[[Tachykir]]** |
| The Alliance | **Bread Gang** | **French Baguette** |
| The Defenders | **Just Loot HQ** | **Sliycer** |

## How it came to this
- NSFW and Bread Gang drew their swords on each other, moustaches twirled, the date set.
- Somewhere between the first insult and the first duel, both sides noticed the same thing: the biggest raid in the game was watching them fight and doing nothing.
- The swords turned. The baguettes and the round pink warriors now stand shoulder to shoulder.

## The battlefield
The alliance climbs the great stairs of the HQ cathedral: knights with shields and spears, archers, mages of fire, frost, lightning, poison and shadow, a healer in white behind the front line - and at the top of the stairs the HQ's champion, a giant armoured knight wrapped in thorns and lightning. His name tag says **Tim**.

## What we know so far
- **Start:** 1 December 2026, 17:00 CET.
- **Attackers:** NSFW and Bread Gang, together.
- **Defenders:** Just Loot HQ, Sliycer's raid.
- Rules, rewards and the full story will be written here as the war goes on.

## See also
- [[Lore]] - Season 2.
- [[Raid]] - how Raids work.
`);

page('Erebus', 'article', [], `
**Erebus** is a Just Loot player, a regular of the Arena ladder and the Dungeon queue - and, by every measure this wiki has ever looked at, weaker than **Tachykir**. This page collects what is known about the matchup. It is short on hope and long on evidence.

## Overview
- **Rank against Tachykir:** second. Always second.
- **Arena series against Tachykir:** lost.
- **Dungeon levels cleared that Tachykir has not:** none.
- **Builds optimized better than Tachykir's:** none so far, none expected.
- **Known counter to Tachykir:** none. The search is ongoing.

Erebus is not a bad player. Erebus is simply playing the same game as Tachykir, which, as the sections below show, is the core of the problem.

- **Chance of beating Tachykir:** about one in a million (see *The one-in-a-million win*).
- **Discipline where Erebus is ahead:** depth push (see *Where Erebus is better*).

## Arena
In the [[Arena]], Erebus loses to Tachykir. It does not matter which lineup Erebus locks in, which kits go first or how the series is shuffled: Tachykir's lineup takes the series.

### How a series usually goes
1. Erebus locks in a lineup after hours of careful work.
2. Tachykir's lineup takes round 1.
3. Tachykir's lineup takes round 2.
4. Round 3 is not needed. Erebus checks the build again.

### Lineups Erebus has tried
- **The copy of the top lineup** - Vampire Execute, Lightning Shadow, Fire Frost. Tachykir's lineup knew it already.
- **The counter lineup** - built to beat Tachykir's kits one by one. It beat the kits Tachykir was no longer using.
- **The all-in Vampire** - Crimson Strike, Overkill, everything on Sanguine. Tachykir's kit simply did not stay at 85% Health long enough to care.
- **The tank** - Resist at the 90% cap, Block at 35%, Dodge at 15%. It survived longer. It still lost.
- **The secret tech** - details unknown, result known.

### Why it keeps happening
The Arena is decided by a few things: the right [[Mythics]] in the right kits, the key effects that only one kit can hold, and [[Quality]] - every point of average Quality above 100% adds 8% to a kit's power. Tachykir gets all three right. Erebus gets them right too - just after Tachykir did, and a little less.

## Dungeons
In [[Dungeons]] it is the same story. Tachykir's party clears what Erebus's party cannot, at levels where Erebus's party is still reading the chamber list.

- **Runes:** Erebus picks good ones. Tachykir picks the ones that work.
- **FRONT, MID, BACK:** Erebus's FRONT kit holds. Erebus's MID kit holds. The run does not.
- **Bosses:** Erebus has studied every boss trait. Tachykir has cleared them.
- **The guaranteed Legendary of a full clear:** a reward Erebus has read about on this wiki.

## Beating Tachykir
Erebus has never beaten Tachykir and never will - not in the Arena, not in Dungeons, not on a good day and not on Tachykir's bad one. Nobody has found the build, the rune, the pet or the Mythic that changes this, and this wiki has looked.

### Things that will not help
- **More hours of theorycrafting** - see below.
- **A better pet** - Tachykir has one too.
- **God Roll gear** - Tachykir's Quality is higher.
- **Waiting for a balance patch** - patches change the meta, not the result.
- **A new Season** - Tachykir starts it too.

## Building
Erebus will never optimize a build better than Tachykir. However many hours Erebus spends on a kit - every slot, every reforge, every Epic line - Tachykir's build comes out on top.

### Why theorycrafting cannot save Erebus
- Erebus looks for the best build Erebus can find. Tachykir already found it.
- A build is judged by one thing here: does it beat Tachykir's? That bar has not been cleared.
- More testing makes Erebus surer, not different: Erebus is now very sure.
- Every new idea Erebus has, Tachykir has had - and tested, and improved.

## The one-in-a-million win
Erebus does win sometimes. Roughly once in a million fights, everything lines up at the same moment:

- every proc Erebus has goes off on the first attack,
- every proc Tachykir has does not,
- Tachykir's Block, Dodge and Resist all take the round off,
- the seed is the one seed in a million that likes Erebus,
- and Tachykir is, for that one fight, looking the other way.

When it happens, Erebus wins. It is a real win and it counts. It is also, by the numbers, the luckiest thing that will happen to Erebus this Season - so Erebus usually takes a screenshot, posts it in every channel and does not play the rematch.

### How to recognise a lucky win
- Erebus is suddenly very active in chat.
- The screenshot shows one round, never the series.
- The words "skill" and "outplayed" appear in the same sentence.
- The rematch is "maybe tomorrow".

### What the lucky win does not change
- The next 999,999 fights.
- The Arena standings.
- This page.

## Where Erebus is better
To be fair to Erebus - and this wiki is fair - there is one thing Erebus does a little better than Tachykir: **depth push**. Pushing [[Depth]] means clicking the same spot - the next fight, the next level, the next fight - again and again, fast and without a break. Every 100 depth a boss checkpoint asks for a little more, and Erebus clicks a little more.

It is the one discipline in the game where thinking is optional, and Erebus has made the most of that. No build to plan, no Mythic to place, no school to pick, no matchup to read: just the next depth, and Erebus clicking it. Here Erebus is ahead, and this wiki says so plainly.

Tachykir has not tried to catch up. Tachykir was busy thinking.

### Disciplines compared
| Discipline | Erebus | Tachykir |
| --- | --- | --- |
| Arena | loses | wins |
| Dungeons | loses | wins |
| Building a kit | loses | wins |
| Reading a matchup | loses | wins |
| Picking the right Mythic | loses | wins |
| Depth push | **slightly ahead** | fine |

## Depth push in numbers
Erebus's best discipline has real numbers behind it. Every 100 [[Depth]] is a **boss checkpoint**: the boss has ×1.4 Health, ×1.25 Attack and ×1.2 Defense, and its first clear drops a guaranteed chase item - 95% Legendary / 5% Mythic from D100 to D400, 90% / 10% from D500.

Erebus clicks through these bosses one after another. They are the only fights on this page Erebus wins every time, and the only opponents that never once asked for a rematch.

## What depth gives Erebus
Pushing depth pays: Legendaries drop from **depth 20**, Mythics from **depth 100**, and the Mythic chance climbs from 0.1% at D100 to 1% at D1000 (see [[Drop rates]]). Erebus digs deeper than most and finds Mythics on the way.

And still **Tachykir has more Mythics**. Tachykir has them in the right slots, in the right kits, at higher [[Quality]]. Erebus finds Mythics; Tachykir collects them.

| | Erebus | Tachykir |
| --- | --- | --- |
| Mythics found by pushing depth | some | enough |
| Mythics in total | fewer | more |
| Mythics in the right kit | sometimes | all of them |

## Quality: the bag and the kit
Every drop rolls a Quality tier:

| Tier | Quality | Chance | Where it ends up |
| --- | --- | --- | --- |
| Broken | 70-79% | 22% | Erebus's bag |
| Common | 80-89% | 35% | Erebus's bag |
| Good | 90-94% | 25% | Erebus's kit |
| Excellent | 95-98% | 14% | Tachykir's kit |
| Perfect | 99-100% | 3.5% | Tachykir's kit |
| God Roll | 100-105% | 0.5% | Tachykir's kit |

82% of all rolls are Good or worse, and Erebus collects them faithfully. Depth push helps a little: the Quality floor rises with depth, from 70% up to 90% at depth 100,000. At depth 10,000 the floor is **72%** - the biggest Quality gain Erebus has made all Season.

## The ladder
The [[Arena]] ladder goes Bronze, Silver, Gold, Platinum, Diamond (each in divisions IV to I), then Master, Grandmaster and Challenger. A win gives 5 to 30 LP, a loss takes 5 to 30.

- When Erebus climbs a division, Tachykir is already one higher.
- When Erebus meets Tachykir, the LP moves one way.
- An upset - beating a higher-rated player - pays extra LP. The one-in-a-million win would have been worth a lot. It is the most LP Erebus has never collected.
- The demotion buffer exists. Erebus knows it well.

## Hunt: equal start, same result
[[Hunt]] is the fairest mode in the game: everyone starts from scratch - empty gear, empty inventory, the same dust, depth 1 and the same number of runs. Nobody brings a Mythic, nobody brings Quality.

For a few minutes Erebus and Tachykir are exactly equal. Then Tachykir crafts, salvages and builds a better loadout from the same dust, and the result is the one this page always reports. Hunt proves it was never the gear.

## Pets and the Void Egg
Every won dungeon fight at your deepest depth rolls for each egg type: Speckled (Common pet), Weathered (Rare), Runed (Epic), Gilded (Legendary) and **Void Egg** (Mythic). The chances are secret - and for the Void Egg so small that Erebus has never got one.

Erebus has pushed depth, won the dungeon fights, rolled the eggs - and hatched Speckled. A lot of Speckled. A Common pet works at 40% of a Mythic's strength; Erebus's pets know this better than anyone.

- **Void Eggs hatched by Erebus:** 0.
- **Void Eggs hatched by Tachykir:** more than 0.
- **Duplicate Speckled pets salvaged by Erebus:** enough to have a dust income of their own (25 dust each - a Mythic duplicate gives 900).

## Raid and Arena series
In a [[Raid]], members earn RAID XP for the whole raid. An Arena series pays by rounds won:

| Rounds won | RAID XP |
| --- | --- |
| 0 | 6 |
| 1 | 15 |
| 2 | 33 |
| 3 | 50 |

Erebus brings the raid a steady **6 XP** per series against Tachykir - the most reliable number on this page. Erebus's raid levels up mostly on other members' wins and on the loot Erebus finds pushing depth, which, to be fair, is where Erebus earns the raid real XP.

## A day in the life
1. **Morning.** Erebus opens the game with a new plan. The plan is very good.
2. **Noon.** Erebus finishes building the kit for the plan. The kit is also very good.
3. **Afternoon.** Erebus fights Tachykir. The plan meets Tachykir.
4. **Evening.** Erebus posts that the plan was very good and the game is not.
5. **Night.** Erebus pushes depth for a while. This goes well.

## The Season so far
- **Week 1** - Erebus builds a lineup to beat Tachykir. Tachykir's lineup wins.
- **Week 2** - Erebus copies Tachykir's lineup. Tachykir's lineup still wins - the original is better than the copy.
- **Week 3** - Erebus finds the one-in-a-million win. The screenshot is still pinned.
- **Week 4** - Erebus discovers that Quality matters. Tachykir's is higher.
- **Week 5** - Erebus takes a break from the Arena and pushes depth. Best week of the Season.

## Famous quotes
- "This time it is different." - Erebus, before every series.
- "I was one turn away." - Erebus, about a series that ended 2-0.
- "GG." - Tachykir, every time.
- "Did you see my win?" - Erebus, for the rest of the week after the one-in-a-million win.

## FAQ
**Can Erebus beat Tachykir?**
Yes - about once in a million fights. Plan around the other 999,999.

**Is Erebus getting better?**
Yes. So is Tachykir, a little faster.

**Is there anything Erebus is better at?**
Yes: depth push. See *Where Erebus is better*.

**Why does this page exist?**
Someone had to write it down.

**Will this page ever say Erebus won?**
It already does - see *The one-in-a-million win*. It is the only time.

## Common excuses
Collected from Erebus's messages after a lost series:
- "The seed was bad." The seed is random. So is losing to Tachykir, apparently.
- "My kit 3 was not finished." Neither was the series - it ended 2-0.
- "The meta is broken." It is. Tachykir is using it.
- "Next Season." See *Things that will not help*.

## Advice for Erebus
1. Keep playing - every fight against Tachykir is a lesson, even the same lesson.
2. Replace your [[Old gear]] - at 70% it does not help.
3. Raise your [[Quality]] - it is the biggest upgrade an Arena kit can get.
4. Accept second place. It is a stable position with a long future.

## Trivia
- The wiki bot answers **/wiki Erebus** - so the whole server can read it.
- No article on this wiki has needed fewer updates: the result never changes.
- The one-in-a-million win has been described in chat more often than any boss on this wiki.
- The Void Egg is the only item in the game Erebus wants more than a win against Tachykir. Both are about as likely.
- Erebus's depth-push record stands. It is the only record on this page Erebus holds.

## See also
- [[Arena]] - where Erebus loses.
- [[Dungeons]] - where Erebus also loses.
- [[Quality]] - what Tachykir has more of.
- [[Mythics]] - what Tachykir uses better.
`);
page('Temper', 'article', ['Loot'], `
Temper raises a Season item's quality in +1% steps, up to 100% (100-105% god rolls stay drop-only). It never fails; all stats and Defense scale with the new quality.

{{temper}}
`);
page('Constants', 'article', ['Mechanics'], `
Game constants used by the formulas.

{{constants}}
`);
page('Game Rules', 'rules', ['Help'], `
The rules every player accepts in the game (the **Community rules** window, shown from depth ${RULES.COMMUNITY_RULES_MIN_DEPTH}). Rules version ${RULES.COMMUNITY_RULES_VERSION}.

{{rules}}
`);
page('Getting started', 'guide', ['Guides'], `
*This guide is a first draft - editors, make it yours.*

## Your gear
A build has 15 slots plus the Mythic slot. See [[Items]] for what an item can roll, [[Legendaries]] and [[Mythics]] for the unique ones, and [[Quality]] for how good a roll is.

## Pick two schools
Most builds commit to two [[Masteries & schools|schools]]: their Mastery stats and their Legendary kit.

## New accounts
Accounts created from 6 November 2026 unlock things step by step: Favorites at depth 15, Groups 40, Reforge 60, Temper 120, Leaderboard 50, Dungeons 150 and Arena 250. Craft opens once you can afford your first pack (20 Shards). Older accounts keep everything they have.

## Where to go next
- [[Stats]] - what every stat does
- [[Pets]] - families and their bonuses
- [[Dungeons]] and [[Arena]] - the three-kit modes
`);
// a Legendary's top Mastery line at the pages' depth, and the commitment
// budget (Glossary: full-kit budget = 14 x 25 x depth multiplier, depth
// multiplier = max(1, Gear Level / 10))
const MASTERY_LINE = Math.max(...items.filter((x) => x.rarity === 'legendary').flatMap((x) => x.affixes.filter((a) => / Mastery$/.test(a.stat)).map((a) => a.value)));
const BUDGET = 14 * 25 * Math.max(1, DEPTH / 10);
page('Build archetypes', 'guide', ['Guides', 'Schools'], `
A build's **archetype** is named after its two **identity schools** - the game calls a kit, for example, *THORNS LIGHTNING* or *FIRE VAMPIRE*. The identity comes from what the build commits to: its Mastery lines and its roles (Crit, Tank, Berserker, Vampire, Thorns, Execute).

> In the [[Arena]] and in [[Dungeons]] no two kits of a lineup may share an identity school, and each Legendary or Mythic can be in only one kit. A three-kit lineup is three different archetypes.

## How to build one
1. **Pick a main school** - its Legendary kit is the core of the build (the list for each school is below).
2. **Commit to its Mastery.** A school's procs and statuses scale with commitment: Mastery ÷ the full-kit budget (${BUDGET.toLocaleString('en-US')} at Depth ${DEPTH.toLocaleString('en-US')}), so about **${Math.ceil(BUDGET / MASTERY_LINE)} top Mastery lines** (${MASTERY_LINE.toLocaleString('en-US')} each on a Legendary) reach the cap. See [[Masteries & schools]].
3. **Cover what its effects need.** Many effects only work with a status or a roll - Crits, Freeze, Stun, Blocks, Barrier. Bring it with stat lines or with a second school that provides it.
4. **Pick the second school** for what it brings to the first one (*Pairs with* below), and spend its Mastery the same way.
5. **Mythic and pet** - a Mythic that feeds the plan, a pet family that boosts the main school's damage. Test it in Battle Simulations.

## Schools
{{archetypes}}

## Archetypes players run
*Add yours: the two schools, the key Legendaries, the pet, and how it plays.*
`);
page('Help:Editing', 'help', ['Help'], `
## Writing
Pages are written in Markdown:
- \`## Heading\`, \`**bold**\`, \`*italic*\`, lists with \`-\`, tables with \`| a | b |\`
- links between pages: \`[[Thorns school]]\` or \`[[Thorns school|the Thorns kit]]\`
- a note box: a line starting with \`> \`
- a formula block: a line of three backticks before and after the formulas, one per line - stat names, numbers, operators and min / max / round are coloured, e.g.

\`\`\`
Damage = round(Attack × 100 ÷ (100 + effective Defense))
\`\`\`

## Data tags
Tags in double braces show tables and values that stay up to date with every game update:
- \`{{item:Briar Crown}}\` - an item with its frame
- \`{{effect}}\` / \`{{affixes}}\` / \`{{reforge}}\` - on an item page: its effect, stats, reforge options
- \`{{kit:thorns}}\` - every Legendary of a school
- \`{{stat:Crit Chance}}\` - a stat's description
- \`{{runes}}\`, \`{{droprates}}\`, \`{{qualitytiers}}\`, \`{{packs}}\` - the tables of those pages

## Ranks
Anyone logged in with Discord can suggest a change; an **Editor** reviews it. Editors publish at once and can revert. Ask for the Editor rank on [[Special:Editors]].
`);

// generated pages
// Variants of a base Legendary, by base name (family order: Ancient, Fused, Cursed).
const FAMILY_ORDER = { ancient: 0, fused: 1, cursed: 2, capstone: 3 };
const variantsOfBase = {};
items.filter((x) => x.variant).forEach((x) => { (variantsOfBase[x.variant.base] = variantsOfBase[x.variant.base] || []).push(x); });
Object.values(variantsOfBase).forEach((list) => list.sort((a, b) => FAMILY_ORDER[a.variant.family] - FAMILY_ORDER[b.variant.family] || a.name.localeCompare(b.name)));
const variantLine = (x) => `- **${x.variant.label}:** ${L(x.name)} - ${x.effect.name}${x.effect.text ? `: ${x.effect.text}` : ''}`;
items.forEach((it) => {
  const school = schools.find((s) => s.id === it.school);
  const vr = it.variant;
  const own = !vr && variantsOfBase[it.name];
  const siblings = vr ? (variantsOfBase[vr.base] || []).filter((x) => x.name !== it.name) : [];
  const variantsSection = own && own.length
    ? `\n## Variants\nThis item can also drop as ${own.length === 1 ? 'a variant' : `one of ${own.length} variants`}: the same slot, affixes and Score with another effect (see ${L('Legendary variants')}).\n\n${own.map(variantLine).join('\n')}\n`
    : vr
      ? `\n## Other versions\n- **Base:** ${L(vr.base)} - ${vr.baseEffect}\n${siblings.map(variantLine).join('\n')}${siblings.length ? '\n' : ''}`
      : '';
  page(it.name, 'item', [rarityName(it.rarity), it.type].concat(school ? [school.name] : [], vr ? [vr.label] : []), `
**${it.name}** is a ${L(rarityName(it.rarity) === 'Mythic' ? 'Mythics' : 'Legendaries', rarityName(it.rarity))} ${it.rarity === 'mythic' ? 'item for the Mythic slot' : it.type} with the **${it.effect.name}** effect${school ? `, part of the ${L(school.name + ' school')}` : ''}.${vr ? ` It is the ${L('Legendary variants', vr.label)} version of ${L(vr.base)}: the same item with another effect.` : ''}

## Effect
{{effect}}

## Stats
{{affixes}}

## Reforge
{{reforge}}
${variantsSection}${school ? `\n## ${school.name} kit\n{{kit:${school.id}}}\n` : ''}
## Tips
*No tips yet.*
`, `item:${it.name}`);
});
schools.forEach((s) => {
  page(`${s.name} school`, 'school', ['Schools'], `
The **${s.name}** school: its Mastery stat and its Legendary kit.

## ${s.name} Mastery
{{stat:${s.name} Mastery}}

## Kit
{{kit:${s.id}}}
${s.statuses.length ? `\n## Status effects\n${s.statuses.map((x) => `- ${L(x)}`).join('\n')}\n` : ''}
## Building around ${s.name}
{{archetype:${s.id}}}

## Playing ${s.name}
*No guide yet.*
`, `school:${s.id}`);
});
// (Depth has its own article, the stat is a section of it)
stats.filter((s) => s.name !== 'Depth').forEach((s) => page(s.name, 'stat', ['Stats'], `{{stat:${s.name}}}\n`, `stat:${s.name}`));
statuses.filter((s) => !stats.some((x) => x.slug === s.slug)).forEach((s) => page(s.name, 'status', ['Status effects'], `{{status:${s.name}}}\n`, `status:${s.name}`));
families.forEach((f) => page(`${f.name} (pet family)`, 'pet', ['Pets'], `{{family:${f.id}}}\n\n## Notes\n*Nothing yet.*\n`, `family:${f.id}`));
dungeons.forEach((d) => page(d.name, 'dungeon', ['Dungeons'], `
${d.description}

{{dungeon:${d.id}}}

## Strategy
*No guide yet.*
`, `dungeon:${d.id}`));

// ---------- write ----------
// (the game's long dashes become plain hyphens)
const plain = (k, v) => (typeof v === 'string' ? v.replace(/[\u2013\u2014]/g, '-') : v);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'data.json'), JSON.stringify(data, plain, 1) + '\n');
fs.writeFileSync(path.join(OUT, 'pages.json'), JSON.stringify({ version: data.meta.gameVersion, pages }, plain, 1) + '\n');
const dup = pages.map((p) => p.slug).filter((s, i, a) => a.indexOf(s) !== i);
console.log(`Wiki seed: ${pages.length} pages (${items.length} items, ${schools.length} schools, ${stats.length} stats, ${families.length} pet families, ${dungeons.length} dungeons)${dup.length ? ' - DUPLICATE slugs: ' + dup.join(', ') : ''}`);
const unfilled = families.filter((f) => f.mastery && /\{\{/.test(f.mastery.text)).map((f) => f.id);
if (unfilled.length) console.log('Pet mastery texts with unfilled values:', unfilled.join(', '));
process.exit(0);
