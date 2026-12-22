// server/lib/optimizer-bank-items.js
//
// The optimizer's item Bank (backpacks of the player's own items, used by
// Hunt): what an item may hold and when two items are the same one. Used
// by the site (server/routes/optimizer-bank.js, Postgres, one Bank per
// account) and by the optimizer on its own computer (tools/optimizer,
// results/_bank.json when the page is opened there, not through the site).

const STAT_IDS = new Set(['health', 'spellPower', 'attackPower', 'armor', 'frostMastery', 'burnMastery', 'poisonMastery', 'lightningMastery', 'bleedMastery', 'shadowMastery', 'holyMastery', 'executeMastery', 'thornsMastery', 'vampireMastery', 'criticalRating', 'critDamage', 'dodgeRating', 'blockRating', 'lifeStealRating', 'attackSpeedRating', 'elementalResistRating']);
const SLOTS = new Set(['helmet', 'shoulders', 'chest', 'bracers', 'gloves', 'ring1', 'ring2', 'necklace', 'waist', 'legs', 'boots', 'trinket1', 'trinket2', 'weapon', 'offhand']);
const RARITIES = ['common', 'rare', 'epic', 'legendary', 'mythic'];

const MAX_BACKPACKS = 30;
const MAX_ITEMS = 600; // in one backpack
const MAX_NAME = 40;

const normSlot = (s) => (s === 'ring2' ? 'ring1' : s === 'trinket2' ? 'trinket1' : s);

// One item as Hunt takes it (tools/optimizer/hunt.js), cleaned; null when
// it is not an item (no slot, no stat line).
function cleanItem(x) {
  if (!x || typeof x !== 'object' || !SLOTS.has(x.slot)) return null;
  const rarity = RARITIES.includes(x.rarity) ? x.rarity : 'common';
  const stats = (Array.isArray(x.stats) ? x.stats : []).filter((s) => s && STAT_IDS.has(s.id)).map((s) => ({ id: s.id, value: Math.max(0, Number(s.value) || 0) })).slice(0, 8);
  if (!stats.length) return null;
  const out = {
    slot: normSlot(x.slot), mythic: rarity === 'mythic', rarity, name: String(x.name || 'Item').slice(0, 80),
    depth: Math.max(1, Math.floor(Number(x.depth) || 1)), q: Math.max(70, Math.min(105, Number(x.q) || 100)),
    stats, defense: Math.max(0, Number(x.defense) || 0),
    effectId: x.effectId ? String(x.effectId).slice(0, 40) : null, rfIdx: Number.isInteger(x.rfIdx) && x.rfIdx >= 0 && x.rfIdx < stats.length ? x.rfIdx : null,
  };
  // (what the screenshot reader could not confirm, and where it came from)
  if (Array.isArray(x.notes) && x.notes.length) out.notes = x.notes.slice(0, 6).map((n) => String(n).slice(0, 160));
  if (x.src) out.src = String(x.src).slice(0, 80);
  // (its screenshot, kept in the browser that read it: IndexedDB by this id)
  if (x.shot) out.shot = String(x.shot).slice(0, 40);
  if (x.added) out.added = String(x.added).slice(0, 30);
  return out;
}

// The same item twice (a screenshot or a code read again): same name,
// slot, rarity, depth, quality, reforged line and stat lines with their
// values. (The page has the same rule, tools/optimizer/index.html.)
function itemKey(it) {
  return JSON.stringify([String(it.name || '').trim().toLowerCase(), normSlot(it.slot), it.rarity, Number(it.depth) || 0, Number(it.q) || 0, it.rfIdx ?? null,
    (it.stats || []).map((st) => `${st.id}:${Number(st.value)}`).sort()]);
}

// items: the backpack's list; adding: new ones. -> { items, added, dup }
// (a duplicate of one already there, or of another new one, is skipped).
function addUnique(items, adding) {
  const have = new Set(items.map(itemKey));
  const out = items.slice();
  let added = 0, dup = 0, bad = 0;
  const now = new Date().toISOString();
  for (const raw of adding || []) {
    const it = cleanItem(raw);
    if (!it) { bad++; continue; }
    const k = itemKey(it);
    if (have.has(k)) { dup++; continue; }
    if (out.length >= MAX_ITEMS) break;
    if (!it.added) it.added = now;
    have.add(k); out.push(it); added++;
  }
  return { items: out, added, dup, bad };
}

// A whole list (an edit): cleaned, duplicates left out.
function cleanList(list) {
  return addUnique([], (Array.isArray(list) ? list : []).slice(0, MAX_ITEMS)).items;
}
const cleanName = (s, fallback) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) || fallback || 'Backpack';

module.exports = { cleanItem, itemKey, addUnique, cleanList, cleanName, normSlot, MAX_BACKPACKS, MAX_ITEMS };
