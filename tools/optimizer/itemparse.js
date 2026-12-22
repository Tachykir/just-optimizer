'use strict';
// Reads one item from the text of a game screenshot (OCR) into a Hunt
// inventory item: { slot, mythic, rarity, name, depth, q, stats: [{ id,
// value }], defense, effectId, templateId, notes }.
//
// The game's font trips OCR on a few glyphs ("4" reads as "+" or "%", "8"
// as "B"), so every number is checked against the game's own roll: a stat
// value is rollBudgetStatValue(stat, rarity, depth, tier, quality) for tier
// low / mid / high (exact, checked on real items), Defense is
// ensureArmorDefense(slot, rarity, depth, quality). The rarity, depth and
// quality that make the most lines match exactly are taken, and each line
// gets the exact value it is closest to (a reforged line can sit between
// tiers; those keep the read value and are flagged).

const STAT_BY_NAME = {
  'health': 'health', 'spell power': 'spellPower', 'attack power': 'attackPower', 'armor': 'armor',
  'frost mastery': 'frostMastery', 'fire mastery': 'burnMastery', 'burn mastery': 'burnMastery', 'poison mastery': 'poisonMastery',
  'lightning mastery': 'lightningMastery', 'bleed mastery': 'bleedMastery', 'shadow mastery': 'shadowMastery', 'holy mastery': 'holyMastery',
  'execute mastery': 'executeMastery', 'thorns mastery': 'thornsMastery', 'vampire mastery': 'vampireMastery',
  'critical rating': 'criticalRating', 'crit rating': 'criticalRating', 'critical damage': 'critDamage', 'crit damage': 'critDamage',
  'dodge rating': 'dodgeRating', 'block rating': 'blockRating', 'life steal rating': 'lifeStealRating', 'attack speed rating': 'attackSpeedRating',
  'resist rating': 'elementalResistRating', 'elemental resist rating': 'elementalResistRating',
};
const PERCENT = new Set(['critDamage']);
const RARITIES = ['common', 'rare', 'epic', 'legendary', 'mythic'];
// Slot label on the card -> game slot.
const SLOT_WORDS = [
  [/\bHELM(ET)?\b/, 'helmet'], [/\bSHOULDERS?\b/, 'shoulders'], [/\bCHEST\b/, 'chest'], [/\bBRACERS?\b/, 'bracers'],
  [/\bGLOVES?\b/, 'gloves'], [/\bRING\b/, 'ring1'], [/\b(AMULET|NECKLACE)\b/, 'necklace'], [/\b(WAIST|BELT)\b/, 'waist'],
  [/\bLEGS\b/, 'legs'], [/\bBOOTS\b/, 'boots'], [/\bTRINKET\b/, 'trinket1'], [/\b(MAIN ?HAND|WEAPON)\b/, 'weapon'], [/\bOFF ?HAND\b/, 'offhand'],
];

function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const sim = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);
// OCR'd number -> the digit strings it can be: the font's "4" reads as
// "4", "+", "%" or "4+" (so a "+" or "%" inside a number is a 4 or noise),
// "8" as "B", "5" as "S" and so on (and a "0" reads as "8": the Hunt
// card's font); anything else is dropped.
const MAP = { 'A': '4', 'L': '4', 'B': '8', 'S': '5', 's': '5', 'O': '0', 'o': '0', 'D': '0', 'Q': '0', 'I': '1', 'l': '1', 'i': '1', '|': '1', 'Z': '2', 'z': '2', 'G': '6', 'b': '6', 'g': '9', 'q': '9', 'T': '7' };
function digitVariants(str) {
  let outs = [''];
  for (const c of String(str).trim()) {
    let opts;
    if (c === '8') opts = ['8', '0'];
    else if (/[0-9]/.test(c)) opts = [c];
    else if (c === '+' || c === '%' || c === '&') opts = ['4', ''];
    else if (MAP[c]) opts = [MAP[c]];
    else continue;
    const next = [];
    for (const o of outs) for (const x of opts) next.push(o + x);
    outs = [...new Set(next)].slice(0, 32);
  }
  return outs.filter(Boolean);
}
const digitsOf = (str) => { const v = digitVariants(str); return v.length ? v.reduce((a, b) => (b.length > a.length ? b : a)) : ''; };

function makeParser({ I, templates, effectNames }) {
  const legNames = templates.filter((t) => t.rarity === 'legendary' || t.rarity === 'mythic');
  const roll = (id, rarity, depth, tier, q) => { try { return I.rollBudgetStatValue(id, rarity, undefined, depth, tier, q); } catch (e) { return null; } };
  const defenseOf = (slot, rarity, depth, q) => { try { return I.ensureArmorDefense(slot, rarity, undefined, depth, undefined, q) || 0; } catch (e) { return 0; } };

  const dist = (v, vars) => Math.min(...vars.map((x) => lev(String(v), x)));
  function parse(text) {
    const notes = [];
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const up = lines.map((l) => l.toUpperCase());
    // Rarity (first lines; each word, as "LEGENDARY HUNT").
    let rarity = null, rarityLine = -1;
    const rarityOf = (l) => {
      for (const w of [l.replace(/[^A-Z]/g, ''), ...l.split(/[^A-Z]+/)]) for (const r of RARITIES) if (w === r.toUpperCase() || (w.length >= 4 && sim(w, r.toUpperCase()) >= 0.7)) return r;
      return null;
    };
    for (let i = 0; i < Math.min(6, up.length); i++) { rarity = rarityOf(up[i]); if (rarity) { rarityLine = i; break; } }
    // Slot ("0FF HAND": the font's O reads as 0).
    let slot = null;
    for (const l of up.slice(0, 8)) { const w = l.replace(/0(?=[A-Z])/g, 'O'); for (const [re, s] of SLOT_WORDS) if (re.test(w)) { slot = s; break; } if (slot) break; }
    // Depth readings ("DROPPED AT DEPTH 81302", "Depth 81302").
    const depthReads = [];
    for (const l of lines) { const m = /DEPTH\s*([0-9A-Za-z+%&]{3,9})/i.exec(l); if (m) { const d = digitsOf(m[1]); if (d.length >= 2) depthReads.push(Number(d)); } }
    // Quality readings ("104.97% Quality", "104.97% · God Roll").
    const qReads = [];
    for (const l of lines) {
      const m = /([0-9%+B&S]{2,3})[.,]([0-9%+BS]{2})/.exec(l);
      if (m && /QUALITY|GOD|ROLL|%/i.test(l)) {
        const v = Number(digitsOf(m[1]) + '.' + digitsOf(m[2]));
        if (v >= 70 && v <= 105) qReads.push(v);
      }
    }
    // Affix lines: "<number> <stat name>".
    const affixes = [];
    let firstAffix = -1, lastAffix = -1, defenseRead = null;
    lines.forEach((l, i) => {
      const m = /^[+*]?\s*([0-9A-Za-z+%&.,:;'`"]{1,14}?)(%?)\s+([A-Za-z][A-Za-z ]{2,})$/.exec(l);
      if (!m) return;
      const nameRaw = m[3].toLowerCase().replace(/\s+/g, ' ').trim();
      if (/^defen[cs]e$/.test(nameRaw) || sim(nameRaw, 'defense') >= 0.8) {
        defenseRead = digitVariants(m[1]);
        if (firstAffix < 0) firstAffix = i; lastAffix = i; return;
      }
      let best = null, bs = 0;
      for (const [k, id] of Object.entries(STAT_BY_NAME)) { const s = sim(nameRaw, k); if (s > bs) { bs = s; best = id; } }
      if (!best || bs < 0.75) return;
      const pct = !!m[2] || PERCENT.has(best);
      // A percent stat's own "%" is not a 4.
      const raw = pct ? m[1].replace(/%$/, '') : m[1];
      const vars = digitVariants(raw);
      if (!vars.length) return;
      const d = digitsOf(raw);
      affixes.push({ id: best, read: Number(d), digits: d, vars, pct });
      if (firstAffix < 0) firstAffix = i; lastAffix = i;
    });
    if (!affixes.length) return { error: 'No stat lines found in the text.' };
    // Name: upper-case lines just before the first affix (after quality /
    // OLD 70%), joined when it wraps. On the Hunt card the quality and
    // "<Slot> · Power N" lines sit between, and the rarity line is above.
    const nameLines = [];
    for (let i = firstAffix - 1; i >= 0; i--) {
      const l = lines[i];
      if (i === rarityLine) break;
      if (!nameLines.length && /QUALITY|POWER\s*\S*\d/i.test(l)) continue;
      if (/QUALITY|DEPTH|OLD|70%|^\W*$|\*|★/i.test(l) || /^[^A-Za-z]*$/.test(l)) break;
      if (l !== l.toUpperCase()) break;
      nameLines.unshift(l);
      if (nameLines.length >= 3) break;
    }
    // (as the game writes it: "STORMBORN ORB OF FROST" -> "Stormborn Orb of Frost")
    let name = nameLines.join(' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/ (Of|The|And) /g, (m) => m.toLowerCase()).replace(/'S\b/g, "'s");
    // Effect name: the first upper-case line after the affixes.
    let effectRead = null;
    for (let i = lastAffix + 1; i < Math.min(lines.length, lastAffix + 4); i++) {
      if (/POWER|ITEM LEVEL/i.test(lines[i])) break;
      if (/^[A-Za-z ]{4,}$/.test(lines[i])) { effectRead = lines[i]; break; }
    }
    // Template (Legendary / Mythic) by name, then effect.
    let tpl = null, ts = 0;
    const canTpl = !rarity || rarity === 'legendary' || rarity === 'mythic';
    if (name && canTpl) for (const t of legNames) { if (rarity && t.rarity !== rarity) continue; const s = sim(name.toUpperCase().replace(/^[^A-Z]+/, ''), t.name.toUpperCase()); if (s > ts) { ts = s; tpl = t; } }
    if (ts < 0.8) tpl = null;
    if (!tpl && effectRead && canTpl) {
      const e = effectNames.map((x) => [x, sim(effectRead.toUpperCase(), x.name.toUpperCase())]).sort((a, b) => b[1] - a[1])[0];
      if (e && e[1] >= 0.7) {
        const c = legNames.filter((t) => t.effectId === e[0].id && (!slot || t.slot.replace(/[12]$/, '') === slot.replace(/[12]$/, '') || t.rarity === 'mythic'));
        if (c.length === 1) tpl = c[0];
      }
    }
    if (tpl) { rarity = tpl.rarity; name = tpl.name; if (!slot || tpl.rarity === 'mythic') slot = tpl.slot; }
    if (!slot) notes.push('slot not read - set it');

    // Solve rarity / depth / quality: most lines matching an exact roll.
    const flat = affixes.filter((a) => !a.pct);
    const rarities = rarity ? [rarity] : RARITIES;
    const depthCands = new Set(depthReads.filter((d) => d > 0));
    const qCands = new Set(qReads.length ? qReads : [100]);
    // Depth from a value: rolls grow in step with depth, so one known line
    // and tier give it (checked +-3 around the estimate).
    const scoreOf = (r, d, q) => {
      let s = 0;
      for (const a of flat) {
        const vals = ['low', 'mid', 'high'].map((t) => roll(a.id, r, d, t, q)).filter((v) => v != null);
        const best = Math.min(...vals.map((v) => dist(v, a.vars)));
        s += best === 0 ? 3 : best === 1 ? 1 : 0;
      }
      if (defenseRead && defenseRead.length && slot) { const dv = defenseOf(slot, r, d, q); if (dv) s += dist(dv, defenseRead) === 0 ? 2 : 0; }
      return s;
    };
    let best = null;
    const tryOne = (r, d, q) => { if (!(d > 0)) return; const s = scoreOf(r, d, q); if (!best || s > best.s) best = { s, r, d, q }; };
    const estimateDepths = (r, q) => {
      const out = new Set();
      for (const a of flat.slice(0, 3)) for (const t of ['low', 'mid', 'high']) {
        const ref = roll(a.id, r, 10000, t, q);
        if (!ref) continue;
        const est = Math.round(10000 * a.read / ref);
        for (let k = -3; k <= 3; k++) if (est + k > 0) out.add(est + k);
      }
      return out;
    };
    for (const r of rarities) for (const q of qCands) {
      for (const d of depthCands) tryOne(r, d, q);
      for (const d of estimateDepths(r, q)) tryOne(r, d, q);
    }
    const full = flat.length * 3 + (defenseRead && defenseRead.length && slot ? 2 : 0);
    // Quality misread too: walk all qualities with the depths the values give.
    if (!best || best.s < full) {
      for (const r of rarities) for (let qi = 7000; qi <= 10500; qi++) {
        const q = qi / 100;
        for (const d of depthCands) tryOne(r, d, q);
        const a = flat[0];
        if (a) for (const t of ['low', 'mid', 'high']) {
          const ref = roll(a.id, r, 10000, t, q); if (!ref) continue;
          const est = Math.round(10000 * a.read / ref);
          for (let k = -1; k <= 1; k++) tryOne(r, est + k, q);
        }
        if (best && best.s >= full) break;
      }
    }
    if (!best) return { error: 'Could not work out depth and quality.' };
    // Exact values.
    const stats = affixes.map((a) => {
      const vals = ['low', 'mid', 'high'].map((t) => roll(a.id, best.r, best.d, t, best.q));
      let v = a.read, bd = 99;
      for (const x of vals) { const e = dist(x, a.vars); if (e < bd) { bd = e; v = x; } }
      if (a.pct) { if (bd > 0) { const ok = a.vars.find((x) => Number(x) > 0 && Number(x) <= 400); return { id: a.id, value: Number(ok || a.read) }; } return { id: a.id, value: v }; }
      if (bd > 2) { notes.push(`${a.id} ${a.read}: no exact roll (reforged?) - check it`); return { id: a.id, value: a.read, check: true }; }
      return { id: a.id, value: v };
    });
    const defense = slot ? defenseOf(slot, best.r, best.d, best.q) : Number(digitsOf((defenseRead || [])[0] || '')) || 0;
    // Lines a digit or two off were corrected above; only a poor overall
    // match is worth a warning.
    if (best.s < full * 0.5) notes.push(`only ${best.s} of ${full} checks matched - check depth, quality and the numbers`);
    if (!rarity) notes.push(`rarity worked out from the numbers: ${best.r}`);
    return {
      item: {
        slot, mythic: best.r === 'mythic', rarity: best.r, name: name || `${best.r} ${slot || 'item'}`,
        depth: best.d, q: best.q, stats, defense: defense || 0,
        effectId: tpl ? tpl.effectId : null, templateId: tpl ? tpl.id : null,
      },
      notes, confidence: full ? best.s / full : 0,
    };
  }
  return { parse };
}

module.exports = { makeParser, digitsOf, digitVariants, STAT_BY_NAME };
