  // =========================================================
  // GAME ITEM FORMULAS - affix values, Defense, Item Power and Score
  // exactly as the Just Loot client computes them (bundle c593201c,
  // Preseason hotfix 4, 2026-09-23). Checked against the game code on
  // ~2,300 seeded drops (every rarity, slot and template, depth 1-25,000):
  // affix values, Defense, Power and Score identical.
  //
  //   loot budget        = max(1, round(2 × depth))
  //   quality multiplier = clamp(quality% / 100, 0.7, 1.05)
  //   flat affix         = max(1, round((min + (max−min) × qMult) × (budget/20 × tierMult)))
  //   percent affix      = round(min + (max−min) × qMult)          (Crit Damage)
  //   Defense            = round(base[rarity] × budget/20 × qMult)   base: C3 R6 E15 L12 M20
  //   Score (v2, every drop since Preseason) = drop depth + quality bonus:
  //     q = clamp(quality, 70, 105)
  //     share = q < 100 ? (q−70)/30 : 1 + (q−100)/5 × 0.3
  //     peak  = depth < 10000 ? 200 + depth/10000 × 1300 : 1500 × √(depth/10000)
  //     Score = max(1, round(depth + share × peak))
  //
  // Tiers (low 0.75 / mid 1 / high 1.25) only exist on Legendary/Mythic
  // fixed affixes; everything else is mid. The tier of every catalog item
  // comes from its game template (GAME_TEMPLATE_AFFIX_TIERS below). A
  // reforged affix keeps the tier of the slot it replaced.
  //
  // Crit Damage: the roll alone, at every depth and rarity, as the client
  // code has it (rollBudgetStatValue). In Preseason the server rolled it on
  // Common/Rare/Epic items with an extra (1 + 0.15·log10(depth)) factor
  // (Epic, depth 18012, 99.43% -> 78); Season 2 drops do not (an Epic at
  // 100%, dropped near depth 105,000: 48, shown in the Arena as 43-44 - the
  // Arena's normalizeItemToDepth scales percents by 1.6 / (1 + 0.15·log10
  // drop depth)). With the factor an Epic here had 84 and 77 in the Arena.
  // =========================================================

  const GAME_AFFIX_STATS = {
    "Attack Power": { id: "attackPower", ppp: 2.8, pct: false, roll: { common: [1, 5], rare: [3, 10], epic: [12, 48], legendary: [15, 40], mythic: [25, 80] } },
    "Spell Power": { id: "spellPower", ppp: 2.8, pct: false, roll: { common: [1, 5], rare: [3, 10], epic: [12, 48], legendary: [15, 40], mythic: [25, 80] } },
    "Armor": { id: "armor", ppp: 2, pct: false, roll: { common: [1, 5], rare: [3, 10], epic: [12, 48], legendary: [15, 40], mythic: [25, 80] } },
    "Resist Rating": { id: "elementalResistRating", ppp: 3, pct: false, roll: { common: [5, 25], rare: [15, 45], epic: [45, 120], legendary: [50, 100], mythic: [80, 140] } },
    "Attack Speed Rating": { id: "attackSpeedRating", ppp: 3, pct: false, roll: { common: [5, 20], rare: [12, 40], epic: [40, 110], legendary: [40, 90], mythic: [65, 120] } },
    "Critical Rating": { id: "criticalRating", ppp: 3, pct: false, roll: { common: [5, 25], rare: [15, 45], epic: [45, 120], legendary: [50, 100], mythic: [80, 140] } },
    "Crit Damage": { id: "critDamage", ppp: 2.5, pct: true, roll: { common: [5, 15], rare: [8, 25], epic: [18, 48], legendary: [20, 45], mythic: [30, 50] } },
    "Dodge Rating": { id: "dodgeRating", ppp: 3, pct: false, roll: { common: [5, 25], rare: [15, 45], epic: [45, 120], legendary: [50, 100], mythic: [80, 140] } },
    "Block Rating": { id: "blockRating", ppp: 3, pct: false, roll: { common: [5, 25], rare: [15, 45], epic: [45, 120], legendary: [50, 100], mythic: [80, 140] } },
    "Life Steal Rating": { id: "lifeStealRating", ppp: 5, pct: false, roll: { common: [5, 20], rare: [12, 40], epic: [40, 110], legendary: [40, 90], mythic: [65, 120] } },
    "Frost Mastery": { id: "frostMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Fire Mastery": { id: "burnMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Lightning Mastery": { id: "lightningMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Execute Mastery": { id: "executeMastery", ppp: 3.5, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Bleed Mastery": { id: "bleedMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Vampire Mastery": { id: "vampireMastery", ppp: 3.5, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Thorns Mastery": { id: "thornsMastery", ppp: 3, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Shadow Mastery": { id: "shadowMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Holy Mastery": { id: "holyMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Poison Mastery": { id: "poisonMastery", ppp: 3.2, pct: false, roll: { common: [3, 8], rare: [6, 14], epic: [14, 42], legendary: [15, 35], mythic: [22, 45] } },
    "Health": { id: "health", ppp: 2.2, pct: false, roll: { common: [1, 5], rare: [3, 10], epic: [12, 48], legendary: [15, 40], mythic: [25, 80] } },
  };
  // The game renamed "Elemental Resist Rating" to "Resist Rating" (same
  // stat, elementalResistRating). Items saved or imported under the old
  // name still resolve (non-enumerable, so lists don't show it twice),
  // and migrateItemFormulas() renames them for good.
  const AFFIX_NAME_ALIASES = { 'Elemental Resist Rating': 'Resist Rating' };
  Object.keys(AFFIX_NAME_ALIASES).forEach(old => {
    Object.defineProperty(GAME_AFFIX_STATS, old, { value: GAME_AFFIX_STATS[AFFIX_NAME_ALIASES[old]], enumerable: false });
  });
  function canonicalAffixName(name){
    return Object.prototype.hasOwnProperty.call(AFFIX_NAME_ALIASES, name) ? AFFIX_NAME_ALIASES[name] : name;
  }

  const GAME_AFFIX_TIER_MULT = { low: 0.75, mid: 1, high: 1.25 };
  const GAME_DEFENSE_BASE = { common: 3, rare: 6, epic: 15, legendary: 12, mythic: 20 };
  // Score v2 (COMBAT_BALANCE gearDepth* keys, bundle 35d3e660).
  const GAME_SCORE_V2 = { floorPct: 70, maxPct: 105, bonusAt100: 1500, bonusMult105: 1.3, earlyAt100: 200, rampDepth: 10000 };
  // Roll tier of each fixed affix of every Legendary / Mythic, in drop
  // order (ITEM_TEMPLATES[].fixedAffixes[].rollTier, bundle c593201c).
  // Keyed by catalog item name; positions are the item's rollable affix
  // slots (leading armor Health and trailing Defense excluded).
  const GAME_TEMPLATE_AFFIX_TIERS = {
    "Bone King's Crown": ["mid", "high", "mid", "mid"],
    "Crown of Eternal Flame": ["mid", "high", "mid", "mid"],
    "Helm of the First Hunter": ["mid", "high", "mid", "mid"],
    "Miasma Crown": ["mid", "high", "mid", "mid"],
    "Crown of Gore": ["mid", "high", "mid", "mid"],
    "Helm of Sanctuary": ["mid", "high", "mid", "mid"],
    "Bloodfeast Crown": ["mid", "high", "low", "mid"],
    "Briar Crown": ["mid", "high", "mid", "mid"],
    "Crown of the Endless Winter": ["mid", "high", "mid", "mid"],
    "Storm Mantle": ["mid", "high", "mid", "mid"],
    "Blooddrinker Pauldrons": ["mid", "high", "mid", "mid"],
    "Void Shoulders": ["mid", "high", "mid", "mid"],
    "Aegis Mantle": ["mid", "high", "mid", "mid"],
    "Spike Mantle": ["mid", "high", "mid", "mid"],
    "Titan's Burden": ["mid", "high", "mid", "mid"],
    "Hollow Plate of Silence": ["mid", "high", "mid", "mid"],
    "Infernal Chestguard": ["mid", "high", "mid", "mid"],
    "Frostwoven Robe": ["mid", "high", "mid", "mid"],
    "Conductor's Plate": ["mid", "high", "mid", "mid"],
    "Plagueheart Carapace": ["mid", "high", "mid", "mid"],
    "Sanguine Plate": ["mid", "high", "mid", "mid"],
    "Shroud of Ambush": ["mid", "high", "mid", "mid"],
    "Sanguine Cuirass": ["mid", "high", "low", "mid"],
    "Heart of the Mountain": ["mid", "high", "mid", "mid"],
    "Cuirass of the Bloodhunt": ["mid", "high", "mid", "mid"],
    "Venom Wraps": ["mid", "high", "mid", "mid"],
    "Execution Bindings": ["mid", "high", "mid", "mid"],
    "Arcane Cuffs": ["mid", "mid", "mid", "low"],
    "Timebinder Wraps": ["mid", "high", "mid", "mid"],
    "Gloves of Embers": ["mid", "high", "mid", "mid"],
    "Frozen Fingers": ["mid", "high", "mid", "mid"],
    "Assassin Gloves": ["mid", "high", "mid", "mid"],
    "Voltaic Gauntlets": ["mid", "high", "mid", "mid"],
    "Bile-Tipped Gauntlets": ["mid", "high", "mid", "mid"],
    "Gauntlets of Mercy": ["mid", "high", "mid", "mid"],
    "Nightshackle Gauntlets": ["mid", "high", "mid", "mid"],
    "Wardbreaker Gauntlets": ["mid", "high", "mid", "mid"],
    "Vampiric Grasp": ["mid", "high", "mid", "mid"],
    "Razorwire Gauntlets": ["mid", "high", "mid", "mid"],
    "Hands of Infinity": ["mid", "high", "mid", "mid"],
    "Girdle of the Bulwark": ["mid", "high", "mid", "mid"],
    "Phantom Cord": ["mid", "high", "mid", "mid"],
    "Warlord's Belt": ["mid", "high", "mid", "mid"],
    "First Blood Cord": ["mid", "high", "mid", "mid"],
    "Stormborn Legguards": ["mid", "high", "mid", "mid"],
    "Gravewalker Leggings": ["mid", "high", "mid", "mid"],
    "Flamestride Pants": ["mid", "high", "mid", "mid"],
    "Shadowmarked Leggings": ["mid", "high", "mid", "mid"],
    "Chrono Legguards": ["mid", "high", "mid", "mid"],
    "Frostwalkers": ["mid", "high", "mid", "mid"],
    "Ash Boots": ["mid", "high", "mid", "mid"],
    "Silent Boots": ["mid", "high", "mid", "mid"],
    "Crimson Greaves": ["mid", "high", "mid", "mid"],
    "Bulwark Greaves": ["mid", "high", "mid", "mid"],
    "Greaves of the Final Blow": ["mid", "high", "mid", "mid"],
    "Bloodthrill Treads": ["mid", "high", "low", "mid"],
    "Ironbark Greaves": ["mid", "high", "mid", "mid"],
    "Boots of Acceleration": ["mid", "high", "mid", "mid"],
    "Stormborn Charm": ["mid", "high", "mid", "low"],
    "Ancient Charm": ["mid", "mid", "mid", "mid"],
    "Crimson Charm": ["mid", "high", "low", "low"],
    "Beacon of Hope": ["mid", "high", "mid", "low"],
    "Veilwalk Charm": ["mid", "high", "mid", "low"],
    "Pendant of the Prey": ["mid", "high", "mid", "low"],
    "Living Briar": ["mid", "high", "mid", "low"],
    "Soul Prism": ["mid", "high", "mid", "mid"],
    "Frozen Band": ["mid", "high", "mid", "low"],
    "Burning Ring": ["mid", "high", "mid", "low"],
    "Poison Ring": ["mid", "high", "mid", "low"],
    "Serrated Band": ["mid", "high", "mid", "low"],
    "Void Band": ["mid", "high", "mid", "low"],
    "Exsanguinate Band": ["mid", "high", "mid", "low"],
    "Ring of Eternity": ["mid", "high", "mid", "mid"],
    "Vampire Band": ["mid", "high", "mid", "low"],
    "Holy Ring": ["mid", "high", "mid", "low"],
    "Thunder Ring": ["mid", "high", "mid", "low"],
    "Band of the Kill": ["mid", "high", "mid", "low"],
    "Ring of Chaos": ["mid", "high", "mid", "mid"],
    "Iron Will Band": ["mid", "high", "mid", "mid"],
    "Frozen Crystal": ["mid", "high", "mid", "low"],
    "Burning Ember": ["mid", "high", "mid", "low"],
    "Poison Idol": ["mid", "high", "mid", "low"],
    "Adrenaline Idol": ["mid", "high", "mid", "low"],
    "Consecrated Relic": ["mid", "high", "mid", "low"],
    "Eye of Creation": ["mid", "high", "mid", "mid"],
    "Blood Relic": ["mid", "high", "mid", "low"],
    "Arcane Orb": ["mid", "mid", "mid", "mid"],
    "Storm Totem": ["mid", "high", "mid", "low"],
    "Relic of the Last Breath": ["mid", "high", "mid", "low"],
    "Orb of Destiny": ["mid", "high", "mid", "high"],
    "Crimson Sword of Frost": ["high", "high", "mid", "low"],
    "Infernal Blade": ["high", "high", "mid", "low"],
    "Venom Fang": ["high", "high", "mid", "low"],
    "Stormbreaker Blade": ["high", "high", "mid", "low"],
    "Bloodletter": ["high", "high", "mid", "low"],
    "Headsman's Blade": ["high", "high", "mid", "low"],
    "Crimson Fang": ["high", "high", "high", "low"],
    "Thornlance": ["high", "high", "mid", "low"],
    "Worldbreaker": ["high", "high", "mid", "high"],
    "Blade of the Apex": ["high", "high", "mid", "high"],
    "Arcane Tome": ["mid", "mid", "mid", "low"],
    "Ice Shield": ["mid", "high", "mid", "mid"],
    "Blood Shield": ["mid", "high", "mid", "mid"],
    "Mirror of Worlds": ["mid", "high", "mid", "mid"],
  };
  // Item types whose slot the game treats as armor (Defense + Armor as
  // 4th fixed affix) / as an armor slot with a guaranteed Health line.
  const GAME_ARMOR_TYPES = ['Helm', 'Shoulders', 'Chest', 'Bracers', 'Gloves', 'Waist', 'Legs', 'Boots', 'Off Hand'];
  const GAME_ARMOR_HEALTH_TYPES = ['Helm', 'Shoulders', 'Chest', 'Legs'];

  function gameRarityKey(r){
    const k = String(r || '').toLowerCase();
    return GAME_DEFENSE_BASE[k] ? k : 'common';
  }
  function gameQualityMult(qualityPct){
    const q = Number(qualityPct);
    return Math.max(0.7, Math.min(1.05, (Number.isFinite(q) ? q : 85) / 100));
  }
  function gameLootBudget(depth){
    return Math.max(1, Math.round(2 * (Number(depth) || 0)));
  }

  // Tier for every affix position of an item. `affixNames` is the full
  // affix list as the app stores it ([fixed Health] + rollable slots +
  // [Defense]). `itemName` picks the game template's tiers; without a
  // template the old positional rule is used, where `element` is the
  // catalog element of a Legendary/Mythic (bleed items lead with Attack
  // Power instead of Spell Power).
  function gameAffixTiers(type, rarity, affixNames, element, itemName){
    const rk = gameRarityKey(rarity);
    const names = affixNames || [];
    const tiers = names.map(() => 'mid');
    if(rk !== 'legendary' && rk !== 'mythic') return tiers;
    // (a Legendary variant has its base item's template, 02b-legendary-variants.js)
    const variant = itemName && typeof legendaryVariantOf === 'function' ? legendaryVariantOf(itemName) : null;
    const templateName = variant ? variant.base : itemName;
    const template = templateName ? GAME_TEMPLATE_AFFIX_TIERS[String(templateName).trim()] : null;
    if(template){
      let pos = 0;
      names.forEach((n, i) => {
        if(i === 0 && GAME_ARMOR_HEALTH_TYPES.includes(type) && n === 'Health' && names.length > template.length) return;
        if(n === 'Defense') return;
        tiers[i] = template[pos++] || 'mid';
      });
      return tiers;
    }
    const isArmor = GAME_ARMOR_TYPES.includes(type);
    const isWeapon = type === 'Main Hand';
    const leadsWithAp = isWeapon || String(element || '').toLowerCase() === 'bleed';
    // rollable positions = everything except the leading fixed Health and trailing Defense
    const rollable = [];
    names.forEach((n, i) => {
      if(i === 0 && GAME_ARMOR_HEALTH_TYPES.includes(type) && n === 'Health') return;
      if(n === 'Defense') return;
      rollable.push(i);
    });
    rollable.forEach((idx, pos) => {
      if(pos === 0) tiers[idx] = isWeapon ? 'high' : 'mid';
      else if(pos === 1) tiers[idx] = rk === 'mythic' ? 'high' : 'mid';
      else if(pos === 2) tiers[idx] = 'mid';
      else if(pos === 3){
        if(isArmor) tiers[idx] = 'mid';
        else if(rk === 'mythic') tiers[idx] = 'high';
        else tiers[idx] = leadsWithAp ? 'mid' : 'low';
      }
    });
    return tiers;
  }

  function gameAffixValue(affixName, rarity, depth, qualityPct, tier){
    const def = GAME_AFFIX_STATS[affixName];
    if(!def) return null;
    const rk = gameRarityKey(rarity);
    const roll = def.roll[rk] || def.roll.common;
    const base = roll[0] + (roll[1] - roll[0]) * gameQualityMult(qualityPct);
    if(def.pct) return Math.max(1, Math.round(base));
    const mult = GAME_AFFIX_TIER_MULT[tier] || 1;
    // Same operation order as rollBudgetStatValue (floating point).
    return Math.max(1, Math.round(base * (gameLootBudget(depth) / 20 * mult)));
  }

  function gameDefenseValue(rarity, depth, qualityPct){
    const base = GAME_DEFENSE_BASE[gameRarityKey(rarity)];
    return Math.max(1, Math.round(base * (gameLootBudget(depth) / 20) * gameQualityMult(qualityPct)));
  }

  // calculateItemAffixPower() - the "Power" the game shows per item since
  // bundle 8a7005f2 (2026-09-26): how strong the stats are, whatever the
  // depth. Every affix counts by the size of its roll:
  //   unit(stat)   = average of (min + max) / 2 over the rarities it rolls on
  //   k            = loot budget(drop depth) / 20
  //   Power        = round(10 × ( Σ value / unit   (percent stats × k)
  //                             + Defense / 11.2
  //                             + k × (Mythic effect 2, Legendary effect 1) ))
  // Reforging changes it (the values change); quality only through them.
  const GAME_AFFIX_POWER = { scale: 10, defenseUnit: 11.2, legendaryEffect: 1, mythicEffect: 2 };
  const gameStatRollUnits = {};
  function gameStatRollUnit(stat){
    if(gameStatRollUnits[stat.id] !== undefined) return gameStatRollUnits[stat.id];
    const rolls = Object.values(stat.roll || {}).filter(r => r && r[1] > 0);
    const unit = rolls.length ? rolls.reduce((t, r) => t + (r[0] + r[1]) / 2, 0) / rolls.length : null;
    gameStatRollUnits[stat.id] = unit;
    return unit;
  }
  function gameItemAffixPower(depth, rarity, entries, hasEffect){
    const d = Math.max(1, Number(depth) || 1);
    const k = gameLootBudget(d) / 20;
    const P = GAME_AFFIX_POWER;
    let sum = 0;
    (entries || []).forEach(e => {
      if(!e) return;
      const v = Number(e.value);
      if(!Number.isFinite(v)) return;
      if(e.name === 'Defense'){ sum += Math.max(0, v) / P.defenseUnit; return; }
      const stat = GAME_AFFIX_STATS[e.name];
      const unit = stat && gameStatRollUnit(stat);
      if(!unit) return;
      const x = Math.max(0, v) / unit;
      sum += stat.pct ? x * k : x;
    });
    const rk = gameRarityKey(rarity);
    if(hasEffect) sum += k * (rk === 'mythic' ? P.mythicEffect : rk === 'legendary' ? P.legendaryEffect : 0);
    return Math.round(sum * P.scale);
  }

  // Power of a stored item (item.data: affixes / affixValues as strings).
  // pvp: read the PvP variant (values recomputed at the PvP depth).
  function gameItemPowerOf(item, pvp){
    if(!item || !Array.isArray(item.affixes) || !item.affixes.length) return null;
    const usePvp = !!pvp && Array.isArray(item.pvpAffixValues);
    const values = usePvp ? item.pvpAffixValues : (item.affixValues || []);
    const depth = usePvp ? 10000 : parseInt(String(item.depth || '').replace(/\D/g, ''), 10);
    if(!depth) return null;
    const rarity = gameRarityKey(item.rarityKey || item.rarity);
    const entries = item.affixes.map((n, i) => ({ name: canonicalAffixName(n), value: parseFloat(String(values[i] == null ? '' : values[i]).replace(/[^\d.-]/g, '')) }));
    if(!entries.some(e => Number.isFinite(e.value))) return null;
    const hasEffect = (rarity === 'legendary' || rarity === 'mythic') && !!String(item.effectName || '').trim();
    return gameItemAffixPower(depth, rarity, entries, hasEffect);
  }

  // effectiveItemGearDepth() - the Item Level the game shows per item
  // ("Score" until bundle 8a7005f2; same numbers, new name).
  // Score v2 (depth + quality); the pre-Preseason legacy formula is gone
  // from the game with its items.
  function gameItemScore(depth, rarity, qualityPct){
    const d = Math.max(1, Number(depth) || 1);
    const V = GAME_SCORE_V2;
    const qn = Number(qualityPct);
    const q = Math.max(V.floorPct, Math.min(V.maxPct, Number.isFinite(qn) ? qn : 85));
    // Share of the 100% bonus: 70% -> 0, 100% -> 1, 105% -> 1.3.
    const share = q >= 100
      ? 1 + (V.maxPct - 100 > 0 ? (q - 100) / (V.maxPct - 100) : 1) * (V.bonusMult105 - 1)
      : (q - V.floorPct) / (100 - V.floorPct);
    // Bonus of a 100% item: +200 at depth 1 rising to +1500 at 10k,
    // then growing with the square root of depth (20k +2121, 50k +3354).
    const rampDepth = Math.max(1, V.rampDepth);
    const peak = d < rampDepth
      ? V.earlyAt100 + d / rampDepth * (V.bonusAt100 - V.earlyAt100)
      : V.bonusAt100 * Math.sqrt(d / rampDepth);
    return Math.max(1, Math.round(d + share * peak));
  }

  // Full recompute for a stored item.data object (affixes/affixValues as
  // strings). Returns { affixValues, score } - affix values are only
  // recomputed when `recomputeValues` is true.
  function gameComputeItem(item, recomputeValues){
    const type = item.type;
    const rarity = gameRarityKey(item.rarityKey || item.rarity);
    const depth = Math.max(1, parseInt(String(item.depth || '').replace(/\D/g, ''), 10) || 1);
    const q = parseFloat(String(item.quality || '').replace('%', '').replace(',', '.'));
    const qualityPct = Number.isFinite(q) ? q : 85;
    const names = item.affixes || [];
    const element = item.element || (typeof findLegendMythicItem === 'function' && (rarity === 'legendary' || rarity === 'mythic')
      ? ((findLegendMythicItem(type, item.rarity, item.name) || {}).element) : '');
    const tiers = gameAffixTiers(type, rarity, names, element, item.name);
    const values = names.map((n, i) => {
      if(recomputeValues){
        if(n === 'Defense') return String(gameDefenseValue(rarity, depth, qualityPct));
        const v = gameAffixValue(n, rarity, depth, qualityPct, tiers[i]);
        return v === null ? '' : String(v);
      }
      return (item.affixValues || [])[i];
    });
    const entries = names.map((n, i) => ({ name: n, value: parseFloat(String(values[i] || '').replace(/[^\d.-]/g, '')) || 0 }));
    const hasEffect = (rarity === 'legendary' || rarity === 'mythic') && !!String(item.effectName || '').trim();
    return { affixValues: values, score: String(gameItemScore(depth, rarity, qualityPct)) };
  }

  // ---- Stored-item migration ----
  // Items saved with older formulas get their numbers refreshed once:
  // formula-derived affix values (item.exactItem !== true) are recomputed,
  // and an auto-computed Score (item.scoreExact !== true) is recomputed
  // from the (possibly updated) values. Typed-in exact values/scores are
  // never touched.
  //   1 - game formulas adopted (bundle 2026-09-14)
  //   2 - Preseason c593201c: template tiers, rounding order, Score v2
  //   3 - Score rebalance 35d3e660: quality bonus grows with depth
  //   4 - Legendary / Mythic crafted in the form had their template tiers
  //       ignored (catalog lookup always failed): recompute their values
  //   5 - the legacy (pre-Preseason) Item Level is gone: every item uses v2
  const GAME_ITEM_FORMULA_VERSION = 6; // 6: Crit Damage without the Preseason depth factor
  function migrateItemFormulas(item){
    if(item && Array.isArray(item.affixes)) item.affixes = item.affixes.map(canonicalAffixName);
    // The pre-Season "Old 70%" mark is gone from the game (and from here).
    if(item && 'seasonGear' in item) delete item.seasonGear;
    if(!item || item.formulaVersion === GAME_ITEM_FORMULA_VERSION) return item;
    if(!item.rarityKey && !item.rarity) return item;
    try{
      const needValues = item.exactItem !== true && Array.isArray(item.affixes) && item.affixes.length > 0 && !!item.depth;
      const res = gameComputeItem(item, needValues);
      if(needValues) item.affixValues = res.affixValues;
      if(item.scoreExact !== true && item.depth) item.score = res.score;
      item.formulaVersion = GAME_ITEM_FORMULA_VERSION;
      delete item.pvpVersion; // PvP variant is derived from the values - rebuild it
    } catch(e){ /* keep the item as-is */ }
    return item;
  }

  // =========================================================
  // ITEM NAMES - Common / Rare / Epic (generateItem in the game).
  // Legendary / Mythic keep their fixed catalog names.
  //
  //  1. Mastery theme: if the item has mastery affixes, 60% chance to pick
  //     one of them; its prefixes join the generic prefix pool and its
  //     suffixes replace the generic ones.
  //  2. Base word from the slot (Helm -> Crown / Helm / Mask …).
  //  3. Pattern: 35% "Prefix Base of X" (suffix list)
  //              else 40% "Prefix Base of X" (connector list)
  //              else 15% "Prefix's Base"
  //              else     "Prefix Base"
  //     → about 61% "… of …", 33% plain, 6% possessive.
  // =========================================================
  const GAME_NAME_PREFIXES = ['Ashen', 'Ancient', 'Silent', 'Moonforged', 'Titan', 'Cursed', 'Forgotten', 'Crimson', 'Stormborn', 'Hollow'];
  const GAME_NAME_SUFFIXES = ['of Ash', 'of Ruin', 'of Embers', 'of Silence', 'of Storms', 'of the Fallen King', 'of Eternity', 'of the Void', 'of Frost', 'of Blood'];
  const GAME_NAME_OF_CONNECTORS = GAME_NAME_SUFFIXES.filter(s => s.startsWith('of ')).map(s => s.slice(3));
  const GAME_NAME_MASTERY_TOKENS = {
    'Frost Mastery':     { prefixes: ['Glacial', 'Frozen', 'Icebound', 'Wintry', 'Boreal'], suffixes: ['of Frost', 'of the Frozen Wastes', 'of Permafrost', 'of the Arctic'] },
    'Fire Mastery':      { prefixes: ['Scorched', 'Infernal', 'Blazing', 'Embered', 'Volcanic'], suffixes: ['of Cinders', 'of the Pyre', 'of Searing Flame', 'of Embers'] },
    'Poison Mastery':    { prefixes: ['Venomous', 'Toxic', 'Plagued', 'Corroded', 'Blight'], suffixes: ['of Venom', 'of the Plague', 'of Corruption', 'of Toxic Ash'] },
    'Lightning Mastery': { prefixes: ['Stormborn', 'Voltaic', 'Crackling', 'Thundering', 'Arcing'], suffixes: ['of Storms', 'of the Tempest', 'of Thunder', 'of the Gale'] },
    'Bleed Mastery':     { prefixes: ['Crimson', 'Goreforged', 'Ravaging', 'Cleaving', 'Ruinous'], suffixes: ['of Blood', 'of the Wound', 'of Carnage', 'of the Slaughter'] },
    'Vampire Mastery':   { prefixes: ['Sanguine', 'Draining', 'Hungering', 'Pale', 'Bloodbound'], suffixes: ['of the Leech', 'of Life Drain', 'of the Hunger', 'of Dark Vitality'] },
    'Execute Mastery':   { prefixes: ['Finishing', 'Culling', 'Merciless', 'Reaping', 'Lethal'], suffixes: ['of the Executioner', 'of Final Ruin', 'of the Last Blow', 'of Ruin'] },
    'Thorns Mastery':    { prefixes: ['Spiked', 'Barbed', 'Thorned', 'Brambled', 'Jagged'], suffixes: ['of Thorns', 'of Retribution', 'of the Briar', 'of Reprisal'] },
    'Shadow Mastery':    { prefixes: ['Hollow', 'Shadow', 'Umbral', 'Shrouded', 'Voidtouched'], suffixes: ['of the Void', 'of Shadows', 'of Darkness', 'of the Abyss'] },
    'Holy Mastery':      { prefixes: ['Radiant', 'Hallowed', 'Blessed', 'Celestial', 'Sanctified'], suffixes: ['of the Light', 'of Eternity', 'of the Sacred', 'of Dawn'] }
  };
  const GAME_NAME_BASES = {
    'Helm': ['Crown', 'Helm', 'Mask'],
    'Shoulders': ['Pauldrons', 'Mantle', 'Guard'],
    'Chest': ['Plate', 'Hauberk', 'Aegis'],
    'Bracers': ['Bracers', 'Vambraces', 'Bindings'],
    'Gloves': ['Gauntlets', 'Grips', 'Gloves'],
    'Ring': ['Ring', 'Band', 'Signet'],
    'Amulet': ['Amulet', 'Oath', 'Locket'],
    'Waist': ['Belt', 'Girdle', 'Cord'],
    'Legs': ['Greaves', 'Striders', 'Legguards'],
    'Boots': ['Boots', 'Treads', 'Walkers'],
    'Trinket': ['Charm', 'Relic', 'Totem'],
    'Main Hand': ['Blade', 'Sword', 'Staff', 'Mace'],
    'Off Hand': ['Tome', 'Shield', 'Orb', 'Focus'],
    'Mythic': ['Relic', 'Sigil', 'Artifact']
  };

  // type: app item type ("Helm", "Main Hand" …); affixNames: chosen affixes.
  function gameGenerateItemName(type, affixNames, random){
    const rnd = typeof random === 'function' ? random : Math.random;
    const chance = (pct) => rnd() * 100 < pct;
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const bases = GAME_NAME_BASES[type];
    if(!bases) return '';
    const themes = (affixNames || []).map(n => GAME_NAME_MASTERY_TOKENS[n]).filter(Boolean);
    const theme = themes.length > 0 && chance(60) ? pick(themes) : null;
    const prefix = pick(theme ? theme.prefixes.concat(GAME_NAME_PREFIXES) : GAME_NAME_PREFIXES);
    const base = pick(bases);
    if(chance(35)){
      return `${prefix} ${base} ${pick(theme ? theme.suffixes : GAME_NAME_SUFFIXES)}`;
    }
    if(chance(40)){
      const connectors = theme ? theme.suffixes.map(s => s.startsWith('of ') ? s.slice(3) : s) : GAME_NAME_OF_CONNECTORS;
      return `${prefix} ${base} of ${pick(connectors)}`;
    }
    if(chance(15)) return `${prefix}'s ${base}`;
    return `${prefix} ${base}`;
  }

  // Theme key of a generated name (for deciding when affix changes should
  // re-roll an auto-filled name): which mastery affixes are present.
  function gameNameThemeKey(affixNames){
    return (affixNames || []).filter(n => GAME_NAME_MASTERY_TOKENS[n]).sort().join('|');
  }

  // =========================================================
  // AFFIX ROLL ODDS - pickWeightedStatForSlot in the game.
  // Used by the Craft form's "🎲 Roll" button (Common/Rare/Epic). The
  // candidate list itself is the item type's pool (AFFIX_POOL in
  // 02-craft-form.js, which matches the game's getStatsForSlot).
  //   weight = SLOT_WEIGHTS[type][category]; masteries always 1
  // =========================================================
  const GAME_AFFIX_CATEGORY = {
    'Attack Power': 'primary', 'Spell Power': 'primary', 'Health': 'primary',
    'Critical Rating': 'offensive', 'Crit Damage': 'offensive', 'Life Steal Rating': 'offensive', 'Attack Speed Rating': 'offensive',
    'Dodge Rating': 'defensive', 'Block Rating': 'defensive', 'Armor': 'defensive', 'Resist Rating': 'defensive'
  };
  const GAME_SLOT_CATEGORY_WEIGHTS = {
    'Main Hand': { primary: 1,   offensive: 4,   defensive: 0.5 },
    'Helm':      { primary: 1,   offensive: 0.5, defensive: 3 },
    'Shoulders': { primary: 1,   offensive: 0.5, defensive: 3 },
    'Chest':     { primary: 1.5, offensive: 0.5, defensive: 4 },
    'Bracers':   { primary: 1,   offensive: 1,   defensive: 2.5 },
    'Gloves':    { primary: 1,   offensive: 2.5, defensive: 1.5 },
    'Waist':     { primary: 1,   offensive: 0.5, defensive: 2 },
    'Legs':      { primary: 1.5, offensive: 0.5, defensive: 3.5 },
    'Boots':     { primary: 1,   offensive: 0.5, defensive: 2 },
    'Ring':      { primary: 1,   offensive: 2,   defensive: 1.5 },
    'Amulet':    { primary: 1.5, offensive: 1.5, defensive: 2 },
    'Trinket':   { primary: 1,   offensive: 2,   defensive: 1 },
    'Off Hand':  { primary: 1,   offensive: 1.5, defensive: 3 }
  };

  function gameAffixWeight(type, affixName){
    const cat = GAME_AFFIX_CATEGORY[affixName];
    const w = cat && GAME_SLOT_CATEGORY_WEIGHTS[type] ? GAME_SLOT_CATEGORY_WEIGHTS[type][cat] : undefined;
    return w === undefined || w === null ? 1 : w;
  }

  // Rolls `count` distinct affixes from `pool` with the game's odds.
  function gameRollAffixes(type, count, pool, random){
    const rnd = typeof random === 'function' ? random : Math.random;
    const left = (pool || []).slice();
    const out = [];
    while(out.length < count && left.length){
      const weights = left.map(a => gameAffixWeight(type, a));
      const total = weights.reduce((s, w) => s + w, 0);
      let r = rnd() * total;
      let idx = left.length - 1;
      for(let i = 0; i < left.length; i++){
        r -= weights[i];
        if(r <= 0){ idx = i; break; }
      }
      out.push(left.splice(idx, 1)[0]);
    }
    return out;
  }
