'use strict';
// Checks the Glossary (public/js/08-glossary.js) and the built-in
// Legendary / Mythic catalog (public/js/02-craft-form.js) against the game
// bundle the battle sim runs (server/battle-sim): run it after every OTA.
//
//   node tools/update/glossary-check.js            check
//   node tools/update/glossary-check.js --update   after updating the Glossary:
//                                           remember the game's values
//
// Reports:
// - per Legendary / Mythic item: missing from the Glossary or the catalog,
//   another effect name, school (element) or slot, fixed affixes changed;
//   Glossary entries the game no longer has; stats missing from Stats;
// - what changed in the game since the last --update (tools/update/glossary-
//   baseline.json): every COMBAT_BALANCE value (with the Glossary entries
//   that mention the effect) and every item's own effect text - the
//   Glossary keeps the code's numbers where the item text is out of date,
//   so the text itself is only compared with the last check;
// - numbers in an effect's Glossary text close to, but not, the game's
//   value for that effect (14 written where the code says 15).
// Exit code 1 when something needs a look.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const { createEngine } = require(path.join(ROOT, 'server', 'battle-sim', 'engine.js'));

// GLOSSARY_DATA and the default catalog, read out of the page scripts.
function pageConst(file, name, endMark) {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'js', file), 'utf8');
  const i = src.indexOf(`const ${name}`);
  if (i < 0) throw new Error(`${name} not found in ${file}`);
  const j = src.indexOf(endMark, i);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(i, j + endMark.length).replace(`const ${name}`, 'this.v'), ctx);
  return ctx.v;
}

const engine = createEngine({ fastLog: 'none' });
const T = engine.__h.M.templates, ST = engine.__h.M.stats;
const G = pageConst('08-glossary.js', 'GLOSSARY_DATA', '\n  };');
const CATALOG = pageConst('02-craft-form.js', 'DEFAULT_LEGEND_MYTHIC_ITEMS_BY_TYPE', '\n  };');

const TYPE_OF = { helmet: 'Helm', shoulders: 'Shoulders', chest: 'Chest', bracers: 'Bracers', gloves: 'Gloves', ring: 'Ring', ring1: 'Ring', ring2: 'Ring', necklace: 'Amulet', waist: 'Waist', legs: 'Legs', boots: 'Boots', trinket: 'Trinket', trinket1: 'Trinket', trinket2: 'Trinket', weapon: 'Main Hand', offhand: 'Off Hand' };
const STAT_NAME = {
  health: 'Health', spellPower: 'Spell Power', attackPower: 'Attack Power', armor: 'Armor',
  frostMastery: 'Frost Mastery', burnMastery: 'Fire Mastery', poisonMastery: 'Poison Mastery', lightningMastery: 'Lightning Mastery',
  bleedMastery: 'Bleed Mastery', shadowMastery: 'Shadow Mastery', holyMastery: 'Holy Mastery', executeMastery: 'Execute Mastery',
  thornsMastery: 'Thorns Mastery', vampireMastery: 'Vampire Mastery', criticalRating: 'Critical Rating', critDamage: 'Crit Damage',
  dodgeRating: 'Dodge Rating', blockRating: 'Block Rating', lifeStealRating: 'Life Steal Rating', attackSpeedRating: 'Attack Speed Rating',
  elementalResistRating: 'Resist Rating',
};
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9%.+]+/g, ' ').trim();
const issues = [];
const say = (s) => issues.push(s);

// ---- Legendary / Mythic items ----
const gl = new Map([...G.legendary, ...G.mythic].map((e) => [norm(e.item), e]));
const cat = new Map();
for (const [type, list] of Object.entries(CATALOG)) for (const it of list) cat.set(norm(it.name), Object.assign({ type }, it));
const gameItems = T.ITEM_TEMPLATES.filter((t) => t.rarity === 'legendary' || t.rarity === 'mythic');
const gameNames = new Set(gameItems.map((t) => norm(t.name)));
for (const t of gameItems) {
  const where = `${t.rarity === 'mythic' ? 'Mythic' : 'Legendary'} ${t.name}`;
  const g = gl.get(norm(t.name));
  if (!g) say(`${where}: not in the Glossary (effect ${t.uniqueEffectName}: "${t.uniqueEffectText}")`);
  else {
    if (norm(g.effect) !== norm(t.uniqueEffectName)) say(`${where}: Glossary effect "${g.effect}", game "${t.uniqueEffectName}"`);
    if (t.buildTag && g.element && norm(g.element) !== norm(t.buildTag)) say(`${where}: Glossary element "${g.element}", game "${t.buildTag}"`);
    if ((G.legendary.includes(g) ? 'legendary' : 'mythic') !== t.rarity) say(`${where}: listed as the other rarity in the Glossary`);
  }
  const c = cat.get(norm(t.name));
  if (!c) say(`${where}: not in the built-in catalog (02-craft-form.js)`);
  else {
    if (t.rarity === 'legendary' && TYPE_OF[t.slot] && c.type !== TYPE_OF[t.slot]) say(`${where}: catalog type ${c.type}, game slot ${t.slot}`);
    const want = t.fixedAffixes.map((a) => STAT_NAME[a.statId] || a.statId);
    // The catalog also lists the guaranteed Health line of armor and the
    // Defense line, which the game adds outside the template.
    let have = (c.affixes || []).map((a) => (typeof a === 'string' ? a : a && (a.name || a.affix))).filter((x) => x && x !== 'Defense');
    if (have.filter((x) => x === 'Health').length > want.filter((x) => x === 'Health').length) have.splice(have.indexOf('Health'), 1);
    if (have.length && want.join('|') !== have.join('|')) say(`${where}: catalog affixes ${have.join(', ')}; game ${want.join(', ')}`);
    if (norm(c.effect) && norm(c.effect) !== norm(t.uniqueEffectName)) say(`${where}: catalog effect "${c.effect}", game "${t.uniqueEffectName}"`);
  }
}
for (const [k, e] of gl) if (!gameNames.has(k)) say(`Glossary ${e.item} (${e.effect}): no such item in the game any more`);
for (const [k, c] of cat) if (!gameNames.has(k)) say(`Catalog ${c.name}: no such item in the game any more`);

// ---- Stats chapter ----
const statNames = new Set(G.stats.map((s) => norm(s.name)));
for (const id of Object.keys(ST.STAT_BY_ID || {})) {
  const n = STAT_NAME[id];
  if (n && !statNames.has(norm(n))) say(`Stat ${n} (${id}): not in the Stats chapter`);
}

// ---- Balance: changes since the last --update, near-miss numbers ----
let CB = null;
for (const k of Object.keys(engine.__h.M)) { const v = engine.__h.M[k]; if (v && v.COMBAT_BALANCE) { CB = v.COMBAT_BALANCE; break; } }
const effOf = (t) => t.combatEffectId || t.mythicEffectId || null;
const textNow = Object.fromEntries(gameItems.map((t) => [t.name, t.uniqueEffectText || '']));
const balNow = Object.fromEntries(Object.entries(CB || {}).filter(([, v]) => typeof v === 'number'));
const BASE = path.join(__dirname, 'glossary-baseline.json');
if (process.argv.includes('--update')) {
  fs.writeFileSync(BASE, JSON.stringify({ balance: balNow, itemText: textNow }, null, 1) + '\n');
  console.log(`Baseline saved: ${Object.keys(balNow).length} balance values, ${Object.keys(textNow).length} item texts.`);
}
const base = fs.existsSync(BASE) ? JSON.parse(fs.readFileSync(BASE, 'utf8')) : null;
const entryOfEffect = (k) => {
  const t = gameItems.find((x) => effOf(x) && k.toLowerCase().startsWith(String(effOf(x)).toLowerCase()));
  return t ? ` (Glossary: ${t.name})` : '';
};
if (!base) say('No tools/glossary-baseline.json yet - run with --update once the Glossary is up to date.');
else {
  for (const [k, v] of Object.entries(balNow)) {
    if (!(k in base.balance)) say(`New balance value ${k} = ${v}${entryOfEffect(k)}`);
    else if (base.balance[k] !== v) say(`Balance ${k}: ${base.balance[k]} -> ${v}${entryOfEffect(k)}`);
  }
  for (const k of Object.keys(base.balance)) if (!(k in balNow)) say(`Balance ${k} is gone from the game`);
  for (const [n, txt] of Object.entries(textNow)) if (n in base.itemText && base.itemText[n] !== txt) say(`${n}: the game's effect text changed\n    was: ${base.itemText[n]}\n    now: ${txt}`);
}
const numsOf = (str) => (String(str || '').replace(/(\d),(\d{3})/g, '$1$2').match(/\d+(?:\.\d+)?/g) || []).map(Number);
const forms = (v) => [v, +(v * 100).toFixed(2), +((v - 1) * 100).toFixed(2), +((1 - v) * 100).toFixed(2)];
for (const t of gameItems) {
  const g = gl.get(norm(t.name)), e = effOf(t);
  if (!g || !e) continue;
  const keys = Object.keys(balNow).filter((k) => k.toLowerCase().startsWith(e.toLowerCase()));
  for (const field of ['mechanics', 'combat']) {
    const ns = numsOf(g[field]);
    for (const k of keys) {
      const fv = forms(balNow[k]);
      if (fv.some((f) => ns.includes(f))) continue;
      const near = ns.filter((n) => n > 1 && fv.some((f) => f > 0 && n !== f && Math.abs(n - f) / f < 0.25));
      if (near.length) say(`${t.name} (${g.effect}) ${field}: game ${k} = ${balNow[k]}, the text has ${near.join(', ')}`);
    }
  }
}

if (!issues.length) { console.log(`Glossary and catalog match the game: ${gameItems.length} Legendary / Mythic items, ${Object.keys(ST.STAT_BY_ID || {}).length} stats.`); process.exit(0); }
console.log(issues.join('\n'));
console.log(`\n${issues.length} difference(s).`);
process.exit(1);
