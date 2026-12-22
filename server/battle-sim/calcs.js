// server/battle-sim/calcs.js
//
// Battle Simulations → Calculations: every formula the simulator runs
// (the game's own combat code, see server/battle-sim/engine.js), with the
// current build / enemy / pet values substituted and the result.
//
// Results come from the game's functions wherever they are exported
// (rating conversions, strike power, enemy scaling, status ticks, proc
// strikes, pet multipliers); the formula text documents what they do.
// Runs inside the battle-sim worker.
'use strict';

function createCalcs(ctx) {
  const { M, R, P, effectsById, buildEquipment, buildPet, loadoutFor, normalizePvp, num } = ctx;
  const RT = R(1833);            // rating → percent
  const ES = R(1197);            // enemy scaling + mitigation
  const BUD = R(1198);           // loot budget
  const ST = R(1894);            // statuses, proc strikes, legendary strength
  const PT = R(1889);            // pet multipliers
  const CB = M.balance.COMBAT_BALANCE || ES.COMBAT_BALANCE || {};
  const RTM = R(1833);           // mastery conversions (same module as RT)
  // Arena V2 constants (module 2155): ARENA_V2_DEPTH, _HP_MULT, _GEAR_HEALTH_MULT
  let ARENA = {};
  try { ARENA = R(1888) || {}; } catch (e) { ARENA = {}; }
  void CB;

  // ---------- formatting ----------
  const n0 = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString('en-US') : '-');
  const n2 = (v) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return '-';
    const r = Math.round(x * 100) / 100;
    return r.toLocaleString('en-US', { maximumFractionDigits: 2 });
  };
  const n4 = (v) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return '-';
    return (Math.round(x * 10000) / 10000).toLocaleString('en-US', { maximumFractionDigits: 4 });
  };
  const pct = (v) => `${n2(v)}%`;
  // Every formula / note is written with short names and spelled out
  // here, so the sheet never shows an abbreviation the reader has to
  // guess (Legendary strength, Mastery, Rating, Attack / Spell Power...).
  const WORDS = [
    [/\bstr\b/g, 'Legendary strength'],
    [/\bfrostM\b/g, 'Frost Mastery'], [/\bfireM\b/g, 'Fire Mastery'], [/\bpoisonM\b/g, 'Poison Mastery'],
    [/\blightningM\b/g, 'Lightning Mastery'], [/\bbleedM\b/g, 'Bleed Mastery'], [/\bshadowM\b/g, 'Shadow Mastery'],
    [/\bexecuteM\b/g, 'Execute Mastery'], [/\bvampireM\b/g, 'Vampire Mastery'], [/\bthornsM\b/g, 'Thorns Mastery'],
    [/\bholyM\b/g, 'Holy Mastery'], [/\bM\b/g, 'Mastery'], [/\bR\b/g, 'Rating'],
    [/\bAP\b/g, 'Attack Power'], [/\bSP\b/g, 'Spell Power'], [/\bmaxHP\b/g, 'max Health'],
    [/\bATK\b/g, 'Attack'], [/\bDEF\b/g, 'Defense'], [/\bSPD\b/g, 'Speed'], [/\bdef\b/g, 'Defense'],
    [/\bcoldRes\b/g, 'Frost resist'], [/\bpoisonRes\b/g, 'Poison resist'], [/\bbleedRes\b/g, 'Bleed resist'],
    [/(?<![Ff]ull-kit )\bbudget\b/g, 'full-kit budget'], [/\bdepthMult\b/g, 'depth multiplier'], [/\bgearExp\b/g, 'gear exponent'],
    [/\bcritDamage\b/g, 'Crit Damage'], [/\bcritChance\b/g, 'Crit Chance'], [/\bcrit%/g, 'Crit Chance'],
    [/\bperStack\b/g, 'damage per stack'], [/\bdepthMult\b/g, 'depth multiplier'], [/\bgearDepth\b/g, 'gear depth'],
    [/\batkGearMult\b/g, 'attack gear multiplier'], [/\bgearMult\b/g, 'gear multiplier'], [/\battackRamp\b/g, 'attack ramp'],
    [/\bbaseHP\b/g, 'base Health'], [/\bbaseATK\b/g, 'base Attack'], [/\bbaseDEF\b/g, 'base Defense'], [/\bbaseSPD\b/g, 'base Speed'],
    [/\bsoftcapHP\b/g, 'Health softcap'], [/\bsoftcapATK\b/g, 'Attack softcap'], [/\bsoftcapDEF\b/g, 'Defense softcap'],
    [/\benemyDef\b/g, 'enemy Defense'], [/\byourEffDef\b/g, 'your effective Defense'], [/\brarityMult\b/g, 'rarity multiplier'],
    [/\blootBudget\b/g, 'loot budget'], [/\bHP\b/g, 'Health'], [/Σ/g, 'sum of '], [/\bstrike\b(?= ×)/g, 'strike power'],
    [/\beffectiveDefense\b/g, 'effective Defense'], [/\beffective\(/g, 'effective Defense('], [/\bcalcDamage\(/g, 'defense-reduced hit('],
    [/\bhellfire \+ hotPursuit\b/g, 'Hellfire bonus + Hot Pursuit bonus'],
    [/\bpetOutgoingDamageMult\b/g, 'pet outgoing damage multiplier'], [/\bunleashed\b/g, 'Unleashed (pet Mastery)'],
  ];
  const spell = (t) => WORDS.reduce((acc, [re, w]) => acc.replace(re, w), String(t || ''));
  const row = (label, formula, calc, result, note) => ({ label: spell(label), formula: spell(formula), calc: spell(calc), result: result == null ? '' : spell(result), note: spell(note) });
  const effName = (id) => (effectsById[id] ? effectsById[id].name : id);
  const titleCase = (t) => String(t || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  const STAT_LABEL = {
    health: 'Health', attackPower: 'Attack Power', spellPower: 'Spell Power', armor: 'Armor',
    criticalRating: 'Critical Rating', critDamage: 'Crit Damage', dodgeRating: 'Dodge Rating',
    blockRating: 'Block Rating', lifeStealRating: 'Life Steal Rating', attackSpeedRating: 'Attack Speed Rating',
    elementalResistRating: 'Resist Rating',
  };
  const MASTERY_STAT = {
    frostMastery: 'frost', burnMastery: 'burn', poisonMastery: 'poison', lightningMastery: 'lightning',
    bleedMastery: 'bleed', vampireMastery: 'vampire', executeMastery: 'execute', thornsMastery: 'thorns',
    shadowMastery: 'shadow', holyMastery: 'holy',
  };
  const MASTERY_LABEL = {
    frost: 'Frost', burn: 'Fire', poison: 'Poison', lightning: 'Lightning', bleed: 'Bleed',
    vampire: 'Vampire', execute: 'Execute', thorns: 'Thorns', shadow: 'Shadow', holy: 'Holy',
  };

  // Raw affix sums exactly as calculateCharacterLoadout adds them
  // (Fate: ×1.5 on items with quality ≥ 99%).
  function rawSums(eq) {
    const hasFate = Object.values(eq).some((it) => it && it.mythicEffectId === 'fate');
    const sums = { defense: 0, fateItems: 0 };
    const masteries = {};
    for (const [key, it] of Object.entries(eq)) {
      if (!it) continue;
      const q = Number(it.qualityPct);
      const fate = hasFate && Number.isFinite(q) && q >= 99 ? 1.5 : 1;
      if (fate > 1) sums.fateItems++;
      sums.defense += (Number(it.defense) || 0) * fate;
      for (const s of it.stats || []) {
        const v = (Number(s.value) || 0) * fate;
        if (MASTERY_STAT[s.id]) masteries[MASTERY_STAT[s.id]] = (masteries[MASTERY_STAT[s.id]] || 0) + v;
        else sums[s.id] = (sums[s.id] || 0) + v;
      }
      void key;
    }
    return { sums, masteries, hasFate };
  }

  function ratingRow(label, rating, K, dm, fnResult, cap, note) {
    const raw = rating > 0 ? 95 * rating / (rating + K * dm) : 0;
    return row(label,
      `95 × R / (R + ${K} × depthMult)` + (cap !== undefined ? `, cap ${cap}` : ''),
      `95 × ${n0(rating)} / (${n0(rating)} + ${K} × ${n2(dm)}) = ${n4(raw)}`,
      fnResult, note);
  }

  // ---------- sections ----------
  function characterSections(eq, lo, gd, opts) {
    const out = [];
    const st = lo.stats;
    const b = lo.build;
    const dm = RT.withEarlyRatingRamp(true, () => RT.ratingDepthMultiplier(gd));
    const { sums, masteries: rawM, hasFate } = rawSums(eq);
    const resistCap = opts.resistCap || 75;

    out.push({
      title: 'Gear depth & rating scale',
      rows: [
        row('Gear Level', 'max(1, round(average item gear depth))', `${Object.keys(eq).filter((k) => k !== 'pet_carry').length} equipped items`, n0(gd)),
        row('Depth multiplier', 'max(1, gearDepth / 10)', `max(1, ${n0(gd)} / 10)`, n2(dm)),
        hasFate ? row('Fate', 'stats × 1.5 on items with quality ≥ 99%', `${sums.fateItems} item(s) boosted`, '×1.5') : null,
      ].filter(Boolean),
    });

    const hp = st.health;
    const healthRaw = sums.health || 0;
    const colossus = (b.mythicEffects || []).includes('colossus');
    const apBase = sums.attackPower || 0;
    const colossusBonus = colossus ? Math.round((75 + healthRaw * 3.5) * 0.02) : 0;
    const defRaw = sums.defense;
    const armorRaw = sums.armor || 0;
    const defense = st.defense;
    const effDef = ES.effectiveDefenseForMitigation(defense);
    out.push({
      title: 'Character',
      rows: [
        row('Health', '75 + ΣHealth × 3.5', `75 + ${n0(healthRaw)} × 3.5`, n0(hp)),
        colossus ? row('Colossus', 'AP += round(maxHP × 0.02)', `round(${n0(75 + healthRaw * 3.5)} × 0.02)`, `+${n0(colossusBonus)} AP`) : null,
        row('Strike power (Attack)', 'max(1, round(6 + AP + SP × 0.45))',
          `round(6 + ${n0(b.attackPower)} + ${n0(b.spellPower)} × 0.45)`, n0(st.attack),
          'Depth ≤ 50 uses 6 + AP × 0.5 + SP × 0.35 instead.'),
        row('Defense', 'round((ΣDefense + ΣArmor) × 0.45)', `round((${n0(defRaw)} + ${n0(armorRaw)}) × 0.45)`, n0(defense)),
        row('Effective defense', 'def ≤ 10,000 ? def : 10,000 + (def − 10,000) × 0.12',
          defense <= 10000 ? `${n0(defense)} ≤ 10,000` : `10,000 + (${n0(defense)} − 10,000) × 0.12`, n2(effDef)),
        row('Armor', 'ΣArmor', n0(armorRaw), n0(st.armor)),
        ratingRow('Crit chance', sums.criticalRating || 0, 350, dm, pct(st.critChance), 50, `min(50, round(5 + that))`),
        row('Crit damage', 'min(300, round(150 + ΣCrit Damage))', `min(300, round(150 + ${n2(sums.critDamage || 0)}))`, pct(st.critDamage)),
        ratingRow('Attack speed', sums.attackSpeedRating || 0, 250, dm, pct(st.attackSpeed), 50, 'min(50, round(that)) = chance of a 2nd attack'),
        ratingRow('Dodge', sums.dodgeRating || 0, 350, dm, pct(st.dodgeChance), 15),
        ratingRow('Block', sums.blockRating || 0, 300, dm, pct(st.blockChance), 35),
        ratingRow('Life steal', sums.lifeStealRating || 0, 250, dm, pct(st.lifeSteal), 8),
        row('Resist', `95 × (1 − e^(−Resist Rating / (450 × depthMult))), round, cap ${resistCap}`,
          `95 × (1 − e^(−${n0(sums.elementalResistRating || 0)} / (450 × ${n2(dm)})))`,
          pct(st.elementalResist)),
        row('Speed', 'base 10', '', n0(st.speed)),
      ].filter(Boolean),
    });

    // masteries
    const M_ = b.masteries || {};
    const budget = 14 * 25 * dm;
    const rows = [row('Full-kit budget', '14 × 25 × depthMult', `350 × ${n2(dm)}`, n0(budget))];
    const asc = (b.mythicEffects || []).includes('elementalAscension');
    if (asc) {
      const seven = ['frost', 'burn', 'poison', 'lightning', 'bleed', 'shadow', 'holy'];
      const sumSeven = seven.reduce((a, k) => a + (rawM[k] || 0), 0);
      rows.push(row('Elemental Ascension', 'each of 7 masteries += round(Σ7 / 7)', `round(${n0(sumSeven)} / 7)`, `+${n0(Math.round(sumSeven / 7))}`));
    }
    const chanceRow = (key, label, cap, fn) => {
      const m = M_[key] || 0;
      if (!(m > 0)) return;
      const c = Math.min(1, m / budget);
      rows.push(row(`${label} chance`, `min(1, M / budget) × ${cap}`, `min(1, ${n0(m)} / ${n0(budget)}) × ${cap} = ${n4(c)} × ${cap}`, pct(fn(m, gd))));
    };
    chanceRow('frost', 'Freeze (Frost)', CB.frostFreezeProcCap, RT.frostMasteryToFreezeChance);
    chanceRow('shadow', 'Stun (Shadow)', CB.shadowStunProcCap, RT.shadowMasteryToStunChance);
    chanceRow('burn', 'Burn (Fire)', CB.burnMasteryApplyCap, RT.burnMasteryToApplyChance);
    chanceRow('poison', 'Poison', CB.poisonMasteryApplyCap, RT.poisonMasteryToApplyChance);
    chanceRow('lightning', 'Shock (Lightning)', CB.lightningMasteryApplyCap, RT.lightningMasteryToApplyChance);
    chanceRow('bleed', 'Bleed', CB.bleedMasteryApplyCap, RT.bleedMasteryToApplyChance);
    if ((M_.execute || 0) > 0) {
      rows.push(row('Execute chance', 'min(30, max(1, round(0.018 × M)))', `round(0.018 × ${n0(M_.execute)})`, pct(RT.executeMasteryToChance(M_.execute))));
      rows.push(row('Execute range', '(0.35 + min(0.15, M / 400)) × 100', `0.35 + min(0.15, ${n0(M_.execute)} / 400)`, `≤ ${n2(RT.executeMasteryToThresholdPct(M_.execute))}% HP`));
    }
    if ((M_.holy || 0) > 0) rows.push(row('Holy barrier bonus', 'min(35, M / 8000 × 100)', `${n0(M_.holy)} / 8000 × 100`, pct(RT.holyMasteryToBarrierBonusPct(M_.holy))));
    if ((M_.vampire || 0) > 0) {
      const v = M_.vampire;
      const c = Math.min(1, v / budget);
      rows.push(row('Blood Frenzy (Vampire)', `min(1, M / budget) × ${CB.vampireFrenzyAsCap} attack speed`, `${n4(c)} × ${CB.vampireFrenzyAsCap}`, `+${pct(RTM.vampireMasteryToFrenzyAs(v, gd))}`));
      rows.push(row('Blood Siphon (Vampire)', `min(1, M / budget) × ${n2(CB.vampireSiphonMaxHpPct * 100)}% max HP per auto`, `${n4(c)} × ${n2(CB.vampireSiphonMaxHpPct * 100)}`, pct(RTM.vampireMasteryToSiphonMaxHpPct(v, gd) * 100)));
      rows.push(row('Always-on auto amp (Vampire)', `min(${CB.vampireAutoMasteryAmpCap}, M / ${n0(CB.vampireAutoMasteryScale)}) × 100`, `${n0(v)} / ${n0(CB.vampireAutoMasteryScale)}`, `+${pct(RTM.vampireMasteryToAutoAmpPct(v))}`));
      rows.push(row(`Sanguine autos (HP ≥ ${n0(CB.vampireSanguineHpThreshold * 100)}%)`, `min(1, M / budget) × ${CB.vampireSanguineAutoPct}`, `${n4(c)} × ${CB.vampireSanguineAutoPct}`, `+${pct(RTM.vampireMasteryToSanguineAutoPct(v, gd))}`));
    }
    if ((M_.thorns || 0) > 0) {
      const mult = RTM.thornsMasteryToDamageTakenMult(M_.thorns, gd);
      rows.push(row('Thorns damage reduction', `max(0.5, 1 − min(1, M / budget) × ${n2(CB.thornsMasteryDrCap * 100)}%)`, `min(1, ${n0(M_.thorns)} / ${n0(budget)})`, `×${n4(mult)} (−${n2((1 - mult) * 100)}%)`));
    }
    if ((b.legendaryEffects || []).includes('thorns')) {
      const apNoColossus = (b.attackPower || 0) - (colossus ? colossusBonus : 0);
      const reflect = Math.max(1, Math.round(CB.thornsReflectBase * (1 + Math.max(0, apNoColossus) / 100) * (1 + Math.max(0, M_.thorns || 0) / 100)));
      rows.push(row('Thorns reflect', `max(1, round(${CB.thornsReflectBase} × (1 + AP/100) × (1 + M/100)))`, `round(${CB.thornsReflectBase} × (1 + ${n0(apNoColossus)}/100) × (1 + ${n0(M_.thorns || 0)}/100))`, n0(reflect)));
    }
    out.push({ title: 'Masteries', rows });
    return out;
  }

  function enemyDepthSection(depth, gd) {
    const d = Math.max(1, depth);
    const x = d - 3;
    const base = d <= 3 ? null : {
      health: Math.round(40 + 10 * x + 4.8 * Math.pow(x, 1.48)),
      attack: Math.round(9 + 3 * x + 2.7 * Math.pow(x, 1.4)),
      defense: Math.round(2 + 0.9 * x + 1.2 * Math.pow(x, 1.17)),
      speed: Math.round(9 + 0.55 * x + 0.45 * Math.pow(x, 0.9)),
    };
    const ratio = BUD.getLootBudget(d) / BUD.getLootBudget(50);
    const gearExp = ES.getGearDifficultyExponent ? ES.getGearDifficultyExponent(d) : null;
    const gearMult = ES.gearDifficultyMult(d);
    const atkGearMult = d <= 50 ? 1 : Math.pow(ratio, 1.05);
    const atkMult = ES.enemyAttackMult(d);
    const frontier = ES.frontierEnemyMult(d, gd);
    const scHp = ES.deepEnemySoftcapMult(d, 0.16);
    const scAtk = ES.deepEnemySoftcapMult(d, 0.26);
    const scDef = ES.deepEnemySoftcapMult(d, 0.32);
    const fin = ES.scaleEnemyStat(d, gd);
    const boss = d % 100 === 0;
    const rows = [];
    if (base) {
      rows.push(row('Base HP', 'round(40 + 10x + 4.8 · x^1.48), x = depth − 3', `x = ${n0(x)}`, n0(base.health)));
      rows.push(row('Base ATK', 'round(9 + 3x + 2.7 · x^1.4)', `x = ${n0(x)}`, n0(base.attack)));
      rows.push(row('Base DEF', 'round(2 + 0.9x + 1.2 · x^1.17)', `x = ${n0(x)}`, n0(base.defense)));
      rows.push(row('Base SPD', 'round(9 + 0.55x + 0.45 · x^0.9)', `x = ${n0(x)}`, n0(base.speed)));
    }
    rows.push(row('Budget ratio', 'lootBudget(depth) / lootBudget(50)', `${n0(BUD.getLootBudget(d))} / ${n0(BUD.getLootBudget(50))}`, n4(ratio)));
    rows.push(row('Gear multiplier', 'depth ≤ 50 ? 1 : ratio ^ gearExp', gearExp != null ? `${n4(ratio)} ^ ${n4(gearExp)}` : '', n2(gearMult)));
    rows.push(row('Attack gear multiplier', 'depth ≤ 50 ? 1 : ratio ^ 1.05', `${n4(ratio)} ^ 1.05`, n2(atkGearMult)));
    rows.push(row('Attack ramp', 'depth < 50 ? 1 + 2 × (depth − 1) / 49 : 3', `depth ${n0(d)}`, `×${n2(atkMult)}`));
    rows.push(row('Frontier', '1.0075 ^ max(0, depth − gearDepth − 55)', `max(0, ${n0(d)} − ${n0(gd)} − 55) = ${n0(Math.max(0, d - Math.max(1, gd) - 55))}`, `×${n4(frontier)}`));
    rows.push(row('Deep softcap (HP / ATK / DEF)', 'depth ≤ 3200 ? 1 : 1 − smoothstep((depth − 3200) / 10800) × (1 − floor), floors 0.16 / 0.26 / 0.32', `depth ${n0(d)}`, `×${n4(scHp)} / ×${n4(scAtk)} / ×${n4(scDef)}`));
    rows.push(row('Enemy HP', 'round(baseHP × gearMult × frontier × softcapHP)', base ? `round(${n0(base.health)} × ${n2(gearMult)} × ${n4(frontier)} × ${n4(scHp)})` : '', n0(fin.health)));
    rows.push(row('Enemy ATK', 'round(baseATK × atkGearMult × attackRamp × frontier × softcapATK)', base ? `round(${n0(base.attack)} × ${n2(atkGearMult)} × ${n2(atkMult)} × ${n4(frontier)} × ${n4(scAtk)})` : '', n0(fin.attack)));
    rows.push(row('Enemy DEF', 'round(baseDEF × gearMult × frontier × softcapDEF)', base ? `round(${n0(base.defense)} × ${n2(gearMult)} × ${n4(frontier)} × ${n4(scDef)})` : '', n0(fin.defense)));
    rows.push(row('Enemy SPD', 'round(baseSPD × (depth > 500 ? gearMult^0.3 : 1))', base ? `round(${n0(base.speed)} × ${n4(ES.enemySpeedMult(d, gearMult))})` : '', n0(fin.speed)));
    if (boss) rows.push(row('Depth boss (depth % 100 = 0)', 'HP ×1.4 · ATK ×1.25 · DEF ×1.2', '', `${n0(fin.health * 1.4)} / ${n0(fin.attack * 1.25)} / ${n0(fin.defense * 1.2)}`));
    rows.push(row('Enemy crit', 'fixed', '', '3% · 150%'));
    rows.push(row('Freeze / stun duration', 'depth ≤ 1500 ? 1 : 1 − 0.6 × min(1, (depth − 1500) / 3000)', `depth ${n0(d)}`, `×${n2(ES.enemyFreezeDurationMult(d))}`));
    rows.push(row('Elemental enemy', '35% of enemies from depth 2 get an element; boss traits resist one element by 85%', '', ''));
    const enemy = boss
      ? { health: Math.round(fin.health * 1.4), attack: Math.round(fin.attack * 1.25), defense: Math.round(fin.defense * 1.2), speed: fin.speed }
      : fin;
    return { section: { title: `Enemy - depth ${n0(d)}`, rows }, enemy };
  }

  function damageSection(lo, enemy, opts) {
    const st = lo.stats;
    const b = lo.build;
    const rows = [];
    const pvp = !!opts.pvp;
    const depth = opts.depth;
    // your hit on the enemy
    const effE = ES.effectiveEnemyDefenseVsPlayer(enemy.defense, pvp ? undefined : depth);
    const hit = enemy.defense <= 0 ? Math.max(1, st.attack) : Math.max(1, Math.round(st.attack * 100 / (100 + effE * 1)));
    const precision = (b.legendaryEffects || []).includes('precision') ? 65 * ST.legendaryStrength(b, 'precision') : 0;
    const petCd = PT.petCritDamageBonus ? PT.petCritDamageBonus(b) : 0;
    const critDmg = st.critDamage + precision + petCd;
    const outMult = PT.petAllOutgoingDamageMult ? PT.petAllOutgoingDamageMult(b, { hp: 1, maxHp: 1 }) : 1;
    const petHit = Math.max(1, Math.round(hit * outMult));
    const critHit = Math.max(1, Math.round(Math.round(hit * critDmg / 100) * outMult));
    const avg = petHit * (1 + (st.critChance / 100) * (critDmg / 100 - 1));
    rows.push(row('Enemy defense vs you', pvp ? 'effectiveDefense(def), capped at 150' : 'effectiveDefense(def); depth > 50 → min(150, that)',
      `effective(${n0(enemy.defense)})`, n2(effE)));
    rows.push(row('Your hit', 'max(1, round(strike × 100 / (100 + enemyDef × 1)))',
      enemy.defense <= 0 ? `${n0(st.attack)} (no defense)` : `round(${n0(st.attack)} × 100 / (100 + ${n2(effE)}))`, n0(hit)));
    if (precision || petCd) {
      rows.push(row('Crit damage in combat', 'critDamage + precision 65 × str + pet crit damage', `${n2(st.critDamage)} + ${n2(precision)} + ${n2(petCd)}`, pct(critDmg)));
    }
    if (outMult !== 1) rows.push(row('Pet outgoing damage', 'petOutgoingDamageMult × unleashed', '', `×${n4(outMult)}`));
    rows.push(row('Your crit hit', 'round(hit × critDamage / 100) × pet', `round(${n0(hit)} × ${n2(critDmg)} / 100)${outMult !== 1 ? ` × ${n4(outMult)}` : ''}`, n0(critHit)));
    rows.push(row('Average hit', 'hit × (1 + crit% × (critDamage% − 1))', `${n0(petHit)} × (1 + ${n2(st.critChance / 100)} × ${n2(critDmg / 100 - 1)})`, n0(avg)));
    rows.push(row('Attacks per turn', '1 + attack speed chance of a 2nd attack', `1 + ${n2(st.attackSpeed)}%`, n2(1 + st.attackSpeed / 100)));
    rows.push(row('Auto-attack damage per turn (no procs)', 'average hit × attacks per turn', `${n0(avg)} × ${n2(1 + st.attackSpeed / 100)}`, n0(avg * (1 + st.attackSpeed / 100))));
    if (enemy.health > 0 && enemy.health < 1e14) {
      rows.push(row('Turns to kill with auto-attacks', 'enemy HP / damage per turn', `${n0(enemy.health)} / ${n0(avg * (1 + st.attackSpeed / 100))}`, n2(enemy.health / (avg * (1 + st.attackSpeed / 100)))));
    }

    // enemy hit on you
    if (enemy.attack > 0) {
      const myEff = pvp ? ES.effectiveEnemyDefenseVsPlayer(st.defense) : ES.effectiveDefenseForMitigation(st.defense);
      const factor = pvp ? 1 : 8;
      const eHit = st.defense <= 0 ? Math.max(1, enemy.attack) : Math.max(1, Math.round(enemy.attack * 100 / (100 + myEff * factor)));
      const taken = PT.petDamageTakenMult ? PT.petDamageTakenMult(b) : 1;
      rows.push(row('Enemy hit on you', pvp ? 'max(1, round(ATK × 100 / (100 + min(150, yourEffDef))))' : `max(1, round(ATK × 100 / (100 + yourEffDef × ${factor})))`,
        `round(${n0(enemy.attack)} × 100 / (100 + ${n2(myEff)} × ${factor}))`, n0(eHit)));
      if (taken !== 1) rows.push(row('Pet damage taken', 'max(0.5, 1 − min(0.35, perk))', '', `×${n4(taken)} → ${n0(Math.max(1, Math.round(eHit * taken)))}`));
      if (!pvp) {
        const el = Math.max(1, Math.round(enemy.attack * 0.12));
        const elHit = st.defense <= 0 ? el : Math.max(1, Math.round(el * 100 / (100 + myEff * 8)));
        rows.push(row('Elemental enemy extra hit', 'calcDamage(round(ATK × 0.12)) × (1 − resist / 100)',
          `${n0(elHit)} × (1 − ${n2(st.elementalResist)} / 100)`, n0(Math.max(0, Math.round(elHit * (1 - st.elementalResist / 100))))));
      }
      rows.push(row('Your survivability', 'max HP / enemy hit', `${n0(st.health)} / ${n0(eHit)}`, `${n2(st.health / Math.max(1, eHit))} hits`));
    }
    if (st.lifeSteal > 0) rows.push(row('Life steal heal per hit', 'max(1, round(maxHP × lifeSteal% × 0.01))', `round(${n0(st.health)} × ${n2(st.lifeSteal)} × 0.01)`, n0(Math.max(1, Math.round(st.health * st.lifeSteal * 0.01)))));
    if (enemy.speed !== undefined) {
      rows.push(row('Who attacks first', pvp ? 'coin flip (50 / 50)' : 'you if yourSpeed ≥ enemySpeed',
        pvp ? '' : `${n0(st.speed)} vs ${n0(enemy.speed)}`, pvp ? '50 / 50' : (st.speed >= enemy.speed ? 'You' : 'Enemy')));
    }
    rows.push(row('Round limit', pvp ? 'Arena' : 'Dungeon / Dummy', '', pvp ? '40' : '20'));
    return { title: 'Damage exchange', rows };
  }

  function procSection(lo, enemy, opts) {
    const st = lo.stats;
    const b = lo.build;
    const le = b.legendaryEffects || [];
    const me = b.mythicEffects || [];
    const has = (id) => le.includes(id);
    const str = (id) => ST.legendaryStrength(b, id);
    const SP = b.spellPower;
    const AP = b.attackPower;
    const Mm = b.masteries || {};
    const rows = [];
    const td = me.includes('timeDilation') ? 12 : 0;
    const maxHp = st.health;
    const holyBonus = Math.min(0.35, (Mm.holy || 0) / 8000);
    const barrierCap = Math.max(1, Math.round(maxHp * 0.6));
    const barrierOf = (pctHp, id, holy) => {
      const a = Math.max(1, Math.round(maxHp * pctHp * str(id)));
      return holy ? Math.max(1, Math.round(a * (1 + holyBonus))) : a;
    };

    if (le.length) {
      rows.push(row('Legendary proc chance', '35 (+12 Time Dilation, +5 per Infinite Loop proc)', td ? '35 + 12' : '35', pct(35 + td)));
      const strs = le.map((id) => `${effName(id)} ${n2(str(id))}`);
      rows.push(row('Legendary strength per effect', '1, × 1.5 with Genesis, × the pet carry strength when the pet carries it', '', strs.join(' · ')));
      if (me.includes('overload')) rows.push(row('Overload', 'every legendary fires twice', '', '×2'));
      if (has('arcaneEcho')) rows.push(row('Arcane Echo', 'spell effects fire twice with chance 100 × str %', '', pct(Math.min(100, 100 * str('arcaneEcho')))));
      if (has('shadowEcho')) rows.push(row('Shadow Echo', 'shadow effects ×2 (chance 100 × str %)', '', pct(Math.min(100, 100 * str('shadowEcho')))));
    }

    const precisionBonus = has('precision') ? 65 * str('precision') : 0;
    const petCdBonus = PT.petCritDamageBonus ? PT.petCritDamageBonus(b) : 0;
    const critDmg = st.critDamage + precisionBonus + petCdBonus;
    const shatterUsed = has('shatter') || has('shatterStrike') || has('iceNova');
    if (shatterUsed) {
      const baseSh = Math.max(1, Math.round(18 * (1 + SP / 100) * (1 + (Mm.frost || 0) / 100)));
      rows.push(row('Shatter base', 'max(1, round(18 × (1 + SP/100) × (1 + frostM/100)))', `round(18 × (1 + ${n0(SP)}/100) × (1 + ${n0(Mm.frost || 0)}/100))`, n0(baseSh)));
      rows.push(row('Shatter damage', 'base × str × 1.15', `${n0(baseSh)} × ${n2(str('shatter'))} × 1.15`, n0(ST.calcShatterDamage(b, critDmg, false))));
      rows.push(row('Shatter after a crit', 'base × critDamage/100 × str × 1.15', `${n0(baseSh)} × ${n2(critDmg)}/100 × ${n2(str('shatter'))} × 1.15`, n0(ST.calcShatterDamage(b, critDmg, true))));
      rows.push(row('Shatter chance', 'on frozen / brittle target: critChance × str', `${n2(st.critChance)} × ${n2(str('shatter'))}`, pct(st.critChance * str('shatter'))));
      if (has('shatterStrike')) rows.push(row('Shatter Strike', 'crit on frozen / brittle → guaranteed shatter', '', '100%'));
      if (has('iceNova')) rows.push(row('Ice Nova', 'after ≥ 5 freezes: next shatter ×2 (chance 100 × str %)', '', n0(ST.calcShatterDamage(b, critDmg, false, true))));
      if (me.includes('absoluteZero')) rows.push(row('Absolute Zero', 'shatter leaves the target Brittle', '', 'Brittle'));
    }
    if (has('iceLance')) rows.push(row('Ice Lance', 'crit on frozen / brittle: round(AP × 0.48 × str)', `round(${n0(AP)} × 0.48 × ${n2(str('iceLance'))})`, n0(Math.round(AP * 0.48 * str('iceLance')))));
    if (has('glacialStep')) {
      const g = Math.max(1, Math.round(10 * (1 + SP / 100) * (1 + (Mm.frost || 0) / 100)));
      rows.push(row('Glacial Step tick', 'round(max(1, round(10 × (1 + SP/100) × (1 + frostM/100))) × (1 − coldRes/100) × str)', `${n0(g)} × ${n2(str('glacialStep'))}`, n0(Math.round(g * str('glacialStep')))));
    }
    if (has('deepFreeze')) rows.push(row('Deep Freeze', 'freeze lasts 1 + str turns', '', `${n2(1 + str('deepFreeze'))} turns`));
    if (has('spellSurge')) {
      const gain = Math.max(1, Math.round(SP * 2.5 / 100 * str('spellSurge')));
      rows.push(row('Spell Surge', 'per stack (max 15): SP += max(1, round(SP × 2.5% × str)), compounding', `round(${n0(SP)} × 0.025 × ${n2(str('spellSurge'))})`, `+${n0(gain)} SP (first stack)`));
    }
    if ((Mm.burn || 0) > 0 || ['ignite', 'combustion', 'livingFire', 'scorch', 'meteorCore', 'hellfire', 'inferno', 'hotPursuit', 'arcanePower', 'spellchain'].some(has)) {
      const s1 = ST.createCombatStatus(); ST.applyBurn(s1, b);
      const t = s1.burn ? s1.burn.tickDamage : 0;
      rows.push(row('Burn tick', `max(1, round((${CB.burnTickBase} + hellfire + hotPursuit) × (1 + SP/135) × (1 + fireM/135))), ${ST.BURN_DURATION} turns`, `round(${CB.burnTickBase} × (1 + ${n0(SP)}/135) × (1 + ${n0(Mm.burn || 0)}/135))`, n0(t)));
      if (has('hellfire')) rows.push(row('Hellfire', `+${CB.hellfireBonusPerAttack} × str to the tick base per attack, cap +${CB.hellfireBonusCap}`, '', `+${n2(Math.round(CB.hellfireBonusPerAttack * str('hellfire')))} / attack`));
      if (has('hotPursuit')) rows.push(row('Hot Pursuit', `+${CB.hotPursuitBonusPerProc} × str to the tick base per proc, cap +${CB.hotPursuitBonusCap}`, '', `+${n2(Math.round(CB.hotPursuitBonusPerProc * str('hotPursuit')))} / proc`));
      if (has('inferno')) rows.push(row('Inferno ramp', `+round(${CB.infernoRampPerTurn} × str)% per turn, cap ${CB.infernoRampCap}%`, '', `+${n0(Math.round(CB.infernoRampPerTurn * str('inferno')))}% / turn`));
      rows.push(row('Detonate', `at ${CB.burnDetonateHeat} heat: tick × ${CB.burnDetonateMult}`, `${n0(t)} × ${CB.burnDetonateMult}`, n0(Math.round(t * CB.burnDetonateMult))));
    }
    if ((Mm.poison || 0) > 0 || ['toxic', 'necrotic', 'decay', 'venomSurge', 'deadlyToxin', 'miasmaCrown', 'bileTouch', 'arcanePower', 'plagueheart'].some(has)) {
      const s1 = ST.createCombatStatus(); ST.applyPoison(s1, b, 1);
      const per = s1.poison ? s1.poison.basePerStack : 0;
      rows.push(row('Poison per stack', 'max(1, round(3.8 × (1 + SP/160) × (1 + poisonM/180)))', `round(3.8 × (1 + ${n0(SP)}/160) × (1 + ${n0(Mm.poison || 0)}/180))`, n0(per)));
      const pf = CB.poisonTickStackFactor, pc = CB.poisonTickStackCap;
      rows.push(row('Poison tick', `perStack × (1 + (min(stacks, ${pc}) − 1) × ${pf}) × (1 + decay/100, decay +${CB.poisonDecayRampPerTick}%/tick cap ${CB.poisonDecayRampCap}%) × (1 − poisonRes/100)`, `${n0(per)} at 1 / 12 stacks`, `${n0(per)} / ${n0(Math.round(per * (1 + 11 * pf)))}`));
      rows.push(row('Poison strike', `max(1, round(8 × (1 + SP/160) × (1 + poisonM/180))) × str × (1 + stacks × ${CB.poisonProcBonusPerStack}%) × ${CB.poisonProcDamageScale}`, 'no stacks yet', n0(ST.calcPoisonStrikeDamage(8, b, ST.createCombatStatus()))));
    }
    if ((Mm.bleed || 0) > 0 || ['hemorrhage', 'openWounds', 'lacerate', 'bloodRush', 'frenzy', 'bloodlust', 'serratedEdge', 'adrenaline'].some(has)) {
      const s1 = ST.createCombatStatus(); ST.applyBleed(s1, b, 1);
      const per = s1.bleed ? s1.bleed.damagePerStack : 0;
      const bf = CB.bleedTickStackFactor;
      rows.push(row('Bleed per stack', `max(1, round(${CB.bleedTickBase} × (1 + AP/100) × (1 + bleedM/100))), ${ST.BLEED_DURATION} turns, ≤ ${CB.bleedApplyStackCap} stacks`, `round(${CB.bleedTickBase} × (1 + ${n0(AP)}/100) × (1 + ${n0(Mm.bleed || 0)}/100))`, n0(per)));
      rows.push(row('Bleed tick', `perStack × (1 + (min(stacks, ${CB.bleedTickStackCap}) − 1) × ${bf}) × (1 − bleedRes/100)`, `${n0(per)} at 1 / 12 stacks`, `${n0(per)} / ${n0(Math.round(per * (1 + 11 * bf)))}`));
      if ((Mm.bleed || 0) > 0) {
        const amp = Math.min(CB.bleedAutoMasteryAmpCap, Mm.bleed / CB.bleedAutoMasteryScale);
        rows.push(row('Weapon autos (Bleed mastery)', `hit × (1 + min(${CB.bleedAutoMasteryAmpCap}, bleedM / ${n0(CB.bleedAutoMasteryScale)}))`, `1 + min(${CB.bleedAutoMasteryAmpCap}, ${n0(Mm.bleed)} / ${n0(CB.bleedAutoMasteryScale)})`, `×${n4(1 + amp)}`));
      }
    }
    if ((Mm.lightning || 0) > 0 || ['overcharge', 'shockOvercharge', 'staticCharge', 'tempest', 'stormblade', 'voltaicTouch', 'thundercall', 'stormheart', 'arcanePower'].some(has)) {
      const s1 = ST.createCombatStatus(); ST.applyShock(s1, b);
      const t = s1.shock ? s1.shock.tickDamage : 0;
      rows.push(row('Shock tick', `max(1, round((${CB.shockTickBase} + surge) × (1 + SP/100) × (1 + lightningM/100))), ${ST.SHOCK_DURATION} turns, ≤ ${ST.SHOCK_MAX_STACKS} stacks`, `round(${CB.shockTickBase} × (1 + ${n0(SP)}/100) × (1 + ${n0(Mm.lightning || 0)}/100))`, n0(t)));
      rows.push(row('Shock ramp (Static / Overcharge)', `+${CB.shockRampPerProc}% per proc, cap ${CB.shockRampCap}% per source, sources summed`, '', `cap ${CB.shockRampCap}% each`));
      rows.push(row('Lightning strike (mastery, base 7)', `max(1, round(base × (1 + SP/100) × (1 + lightningM/100))) × str × (1 + stacks × ${CB.shockProcBonusPerStack}%) × ${CB.lightningProcDamageScale}`, 'no shock stacks yet', n0(ST.calcLightningStrikeDamage(7, b, ST.createCombatStatus()))));
      if (has('voltaicTouch')) rows.push(row('Voltaic Touch', `crit: +${CB.voltaicCritShockStacks} Shock stacks, Ionize (+${CB.ionizeLightningTakenPct}% Lightning taken, ${CB.ionizeDurationTurns} turns)`, '', `+${CB.ionizeLightningTakenPct}%`));
      rows.push(row('Lightning vs armor', 'Lightning procs and Shock ignore enemy Armor (Season 1) - Armor only reduces strikes', '', 'not reduced'));
      if (['voltaicTouch', 'stormblade', 'overcharge', 'shockOvercharge'].some(has)) rows.push(row('Lightning strike (effects, base 11)', 'same formula, base 11', '', n0(ST.calcLightningStrikeDamage(11, b, ST.createCombatStatus()))));
      if (has('thundercall')) rows.push(row('Thundercall strike (base 9)', 'same formula, base 9', '', n0(ST.calcLightningStrikeDamage(9, b, ST.createCombatStatus()))));
    }
    if ((Mm.shadow || 0) > 0 || has('voidStrike') || has('ambush') || has('nightfall')) {
      const sc = CB.shadowBurstDamageScale;
      if (has('voidStrike') || (Mm.shadow || 0) > 0) {
        const v = Math.max(1, Math.round(CB.voidStrikeBase * (1 + SP / 100) * (1 + (Mm.shadow || 0) / 100) * sc)) * (has('voidStrike') ? str('voidStrike') : 1);
        rows.push(row('Void Strike', `max(1, round(${CB.voidStrikeBase} × (1 + SP/100) × (1 + shadowM/100) × ${sc})) × str${has('shadowEcho') ? ' × Shadow Echo' : ''}`, `round(${CB.voidStrikeBase} × (1 + ${n0(SP)}/100) × (1 + ${n0(Mm.shadow || 0)}/100) × ${sc})`, n0(v)));
      }
      if (has('ambush')) {
        const a = Math.max(1, Math.round(CB.ambushBurstBase * (1 + AP / 100) * (1 + (Mm.shadow || 0) / 100) * sc)) * str('ambush') * Math.max(1, critDmg / 100);
        rows.push(row('Ambush', `max(1, round(${CB.ambushBurstBase} × (1 + AP/100) × (1 + shadowM/100) × ${sc})) × str × critDamage/100`, '', n0(a)));
      }
      if (['ambush', 'voidStrike', 'shadowEcho'].some(has)) {
        rows.push(row('Umbra', `${CB.umbraDurationTurns} turns: autos +${CB.umbraAutoStrikePct}% plus a Spell Power Shadow hit (base ${CB.umbraAutoBase}), reduced by Shadow resist`, '', `+${CB.umbraAutoStrikePct}%`));
      }
    }
    // barriers & heals
    if (has('iceArmor')) rows.push(row('Ice Armor barrier', 'per freeze: max(1, round(maxHP × 4% × str))', `round(${n0(maxHp)} × 0.04 × ${n2(str('iceArmor'))})`, n0(barrierOf(0.04, 'iceArmor', false))));
    if (has('frozenWall')) rows.push(row('Frozen Wall barrier', 'max(1, round(maxHP × 4% × str)) × (1 + holy bonus)', `round(${n0(maxHp)} × 0.04 × ${n2(str('frozenWall'))})`, n0(barrierOf(0.04, 'frozenWall', true))));
    if (has('sanctuary')) rows.push(row('Sanctuary barrier', 'fight start: maxHP × 12% × str × (1 + holy bonus)', '', n0(barrierOf(0.12, 'sanctuary', true))));
    if (has('consecration')) rows.push(row('Consecration barrier', 'end of round: maxHP × 4% × str × (1 + holy bonus)', '', n0(barrierOf(0.04, 'consecration', true))));
    if (has('ironbound')) rows.push(row('Ironbound barrier', 'on block: maxHP × 3% × str × (1 + holy bonus)', '', n0(barrierOf(0.03, 'ironbound', true))));
    if (['iceArmor', 'frozenWall', 'sanctuary', 'consecration', 'ironbound', 'divineLight'].some(has)) {
      rows.push(row('Barrier cap', 'round(maxHP × 0.6)', `round(${n0(maxHp)} × 0.6)`, n0(barrierCap)));
      rows.push(row('Barrier duration', '5 turns (Unbreakable: never expires)', '', me.includes('unbreakable') ? '∞' : '5 turns'));
    }
    if (has('layOnHands')) rows.push(row('Lay on Hands heal', 'max(1, round(maxHP × 8% × str))', `round(${n0(maxHp)} × 0.08 × ${n2(str('layOnHands'))})`, n0(Math.max(1, Math.round(maxHp * 0.08 * str('layOnHands'))))));
    if (has('leech')) rows.push(row('Leech heal (on crit)', 'max(1, round(maxHP × 8% × str))', `round(${n0(maxHp)} × 0.08 × ${n2(str('leech'))})`, n0(Math.max(1, Math.round(maxHp * 0.08 * str('leech'))))));
    if (has('bloodMagic')) rows.push(row('Blood Magic', 'temp AP += max(1, round(3 × str)) per proc', '', `+${n0(Math.max(1, Math.round(3 * str('bloodMagic'))))}`));
    if (has('bulwark')) rows.push(row('Bulwark', `with barrier: hit × (1 − ${CB.holyBulwarkDamageReduction} × str)`, '', `×${n4(1 - CB.holyBulwarkDamageReduction * str('bulwark'))}`));
    if (has('wardbreaker')) rows.push(row('Wardbreaker', `your hits on an enemy Barrier count × (1 + (${CB.wardbreakerBarrierMult} − 1) × str)`, `1 + ${n2(CB.wardbreakerBarrierMult - 1)} × ${n2(str('wardbreaker'))}`, `×${n4(ST.legendaryStrikeMult(b, 'wardbreaker', CB.wardbreakerBarrierMult))}`));
    if (has('bloodfeast')) {
      const cap = Math.max(1, Math.round(Math.max(1, AP) * CB.bloodfeastTempApCapPct));
      rows.push(row('Bloodfeast opening', `temp AP += round(AP × ${CB.bloodfeastOpeningTempApPct} × str)`, `round(${n0(AP)} × ${CB.bloodfeastOpeningTempApPct} × ${n2(str('bloodfeast'))})`, `+${n0(Math.max(1, Math.round(AP * CB.bloodfeastOpeningTempApPct * str('bloodfeast'))))} AP`));
      rows.push(row('Bloodfeast overheal', `temp AP += max(1, round(overheal × ${CB.bloodfeastOverhealToAp} × str)), total temp AP ≤ ${n0(CB.bloodfeastTempApCapPct * 100)}% of AP`, `cap round(${n0(AP)} × ${CB.bloodfeastTempApCapPct})`, `cap ${n0(cap)} AP`));
    }
    // execute set
    const execSet = ['executeCrit', 'finisher', 'wardbreaker', 'deathMark', 'flurry', 'coupDeGrace', 'huntFocus', 'overkill'].filter(has);
    if (execSet.length || (Mm.execute || 0) > 0) {
      const threshold = ST.getExecuteThreshold(b);
      rows.push(row('Execute range', `0.35 + min(0.15, executeM/400) + Death Mark ${CB.deathMarkExecuteThresholdBonus} × str`, '', `≤ ${n2(threshold * 100)}% HP`));
      if (has('overkill')) rows.push(row('Overkill instant-kill range', `enemy Health ≤ 20% + (${n2(CB.overkillExecuteHpThreshold * 100)}% − 20%) × str`, `20 + ${n2(CB.overkillExecuteHpThreshold * 100 - 20)} × ${n2(str('overkill'))}`, `≤ ${n2(ST.getOverkillExecuteHpThreshold(b) * 100)}% HP`));
      if (has('executeCrit')) rows.push(row('Execute Crit', `crit × (1 + (${CB.executeCritInRangeMult} − 1) × str) in Execute range; out of range × (1 + (${CB.executeCritOutOfRangeMult} − 1) × str), only with ${CB.executeSplashOutOfRangeMinPieces}+ Execute pieces`, `str ${n2(str('executeCrit'))}`, `×${n4(ST.legendaryStrikeMult(b, 'executeCrit', CB.executeCritInRangeMult))} / ×${n4(ST.legendaryStrikeMult(b, 'executeCrit', CB.executeCritOutOfRangeMult))}`));
      if (has('finisher')) rows.push(row('Finisher', `every hit × (1 + (${CB.executeFinisherInRangeMult} − 1) × str) in Execute range; out of range × (1 + (${CB.executeFinisherOutOfRangeMult} − 1) × str), only with ${CB.executeSplashOutOfRangeMinPieces}+ Execute pieces`, `str ${n2(str('finisher'))}`, `×${n4(ST.legendaryStrikeMult(b, 'finisher', CB.executeFinisherInRangeMult))} / ×${n4(ST.legendaryStrikeMult(b, 'finisher', CB.executeFinisherOutOfRangeMult))}`));
      if (has('coupDeGrace')) rows.push(row('Coup de Grâce', `first hit after the enemy enters Execute range, once per fight: × (1 + (${CB.coupDeGraceMult} − 1) × str)`, `str ${n2(str('coupDeGrace'))}`, `×${n4(ST.legendaryStrikeMult(b, 'coupDeGrace', CB.coupDeGraceMult))}`));
      if (has('huntFocus')) rows.push(row('Hunt Focus', `+${CB.huntFocusCritBonus} × str crit in range, +${CB.huntFocusCritBonusOutOfRange} × str out (ignores the 50 cap)`, '', `+${n2(CB.huntFocusCritBonus * str('huntFocus'))} / +${n2(CB.huntFocusCritBonusOutOfRange * str('huntFocus'))}`));
      if (has('flurry')) rows.push(row('Flurry', `in the execute damage window (real range, full Bloodhunt or Apex Predator target): +${CB.flurryExecuteAsBonus} × str attack speed, third strike chance 100 × str %`, '', `+${n2(CB.flurryExecuteAsBonus * str('flurry'))}`));
      if (execSet.length >= CB.executeSetStrikeAmpMinPieces) rows.push(row('Execute set bonus', `${CB.executeSetStrikeAmpMinPieces}+ pieces: hit × (1 + ${CB.executeSetStrikeAmpPerPiece} × pieces)`, `${execSet.length} piece(s)`, `×${n4(1 + CB.executeSetStrikeAmpPerPiece * execSet.length)}`));
      if (execSet.length >= CB.executePreyMarkMinPieces) rows.push(row('Prey Mark', `${CB.executePreyMarkMinPieces}+ pieces: each hit +1 stack (max ${CB.executePreyMarkCap}), hit × (1 + ${CB.executePreyMarkAmpPerStack} × stacks)`, '', `up to ×${n2(1 + CB.executePreyMarkAmpPerStack * CB.executePreyMarkCap)}`));
      if ((Mm.execute || 0) > 0) rows.push(row('Execute mastery strike amp', `hit × (1 + min(${CB.executeMasteryStrikeAmpCap}, executeM / ${n0(CB.executeMasteryStrikeScale)}))`, '', `×${n4(1 + Math.min(CB.executeMasteryStrikeAmpCap, (Mm.execute || 0) / CB.executeMasteryStrikeScale))}`));
    }
    if (has('precision')) rows.push(row('Precision', `+${CB.precisionCritDamageBonus} × str crit damage`, '', `+${n2(CB.precisionCritDamageBonus * str('precision'))}%`));
    if (has('aftermath')) rows.push(row('Aftermath', `dazed target takes × (1 + ${n4(CB.aftermathDamageTakenPct / 100)} × str), ${CB.aftermathDazedTurns} turns`, '', `×${n4(1 + CB.aftermathDamageTakenPct / 100 * str('aftermath'))}`));
    if (has('evasiveFlow')) rows.push(row('Evasive Flow', `per dodge +str stack (max 5), +${CB.evasiveFlowDodgePerStack}% dodge per stack`, '', `up to +${n2(5 * CB.evasiveFlowDodgePerStack)}%`));
    if (me.includes('apexPredator')) rows.push(row('Apex Predator', `+${CB.apexPredatorCritBonus} crit & +${CB.apexPredatorAsBonus} attack speed in range`, '', `+${CB.apexPredatorCritBonus} / +${CB.apexPredatorAsBonus}`));
    if (me.includes('relentless')) rows.push(row('Relentless', `+${CB.relentlessAsPerAttack} attack speed per attack made (cap ${CB.relentlessAttackSpeedCap})`, '', `+${CB.relentlessAsPerAttack} / attack`));
    if (me.includes('firstBlood')) rows.push(row('First Blood surge', `${CB.firstBloodSurgeTurns} turns: +${CB.firstBloodSurgeAsBonus} attack speed, +${CB.firstBloodSurgeCritBonus} crit (not capped at 50)`, '', `+${CB.firstBloodSurgeAsBonus} / +${CB.firstBloodSurgeCritBonus}`));


    // ---- every other Legendary / Mythic, with this build's numbers ----
    const healMult = (1 + (has('beacon') ? 0.25 * str('beacon') : 0)) * (PT.petHealingMult ? PT.petHealingMult(b) : 1);
    const heal = (x) => Math.max(1, Math.round(x * healMult));
    const healNote = healMult !== 1 ? `× ${n4(healMult)} healing (Beacon / pet)` : '';
    const hpPct = (p, id) => Math.max(1, Math.round(maxHp * p * str(id)));
    const effCrit = Math.min(50, st.critChance);
    if (has('bloodRush')) rows.push(row('Blood Rush heal', 'every Bleed tick: max(1, round(maxHP × 5% × str))', `round(${n0(maxHp)} × 0.05 × ${n2(str('bloodRush'))})`, n0(heal(hpPct(CB.bloodRushHealMaxHpPct, 'bloodRush'))), healNote));
    if (has('livingFire')) rows.push(row('Living Fire heal', 'every Burn tick: max(1, round(maxHP × 5% × str))', `round(${n0(maxHp)} × 0.05 × ${n2(str('livingFire'))})`, n0(heal(hpPct(CB.livingFireHealMaxHpPct, 'livingFire'))), healNote));
    if (has('ignite')) rows.push(row('Ignite', 'each Burn tick crits with the effective crit chance: tick × critDamage / 100', `chance ${pct(effCrit)} · × ${n2(critDmg / 100)}`, `×${n2(critDmg / 100)}`));
    if (has('hemorrhage')) rows.push(row('Hemorrhage', `each Bleed tick crits with the effective crit chance: tick × critDamage / 100 × (1 + ${n2(CB.bleedHemorrhageCritBonus - 1)} × str)`, `${n2(critDmg / 100)} × (1 + ${n2(CB.bleedHemorrhageCritBonus - 1)} × ${n2(str('hemorrhage'))})`, `×${n2(critDmg / 100 * (1 + (CB.bleedHemorrhageCritBonus - 1) * str('hemorrhage')))}`));
    if (has('combustion')) rows.push(row('Combustion ramp', `after every Burn tick: ramp += round(4 × str)%, cap ${CB.infernoRampCap}%; tick × (1 + ramp / 100)`, `round(4 × ${n2(str('combustion'))})`, `+${n0(Math.round(4 * str('combustion')))}% / tick`));
    if (has('scorch')) rows.push(row('Scorch', `every Burn tick: enemy Fire resist −${CB.scorchResistShredPerTick} × str, total ≤ ${CB.scorchResistShredCap} × str`, `${CB.scorchResistShredPerTick} × ${n2(str('scorch'))} / ${CB.scorchResistShredCap} × ${n2(str('scorch'))}`, `−${n2(CB.scorchResistShredPerTick * str('scorch'))} / tick, max −${n2(CB.scorchResistShredCap * str('scorch'))}`));
    if (has('meteorCore')) rows.push(row('Meteor Core', 'Burn tick × (1 + 0.6 × str), ramp ≥ round(12 × str)%', `1 + 0.6 × ${n2(str('meteorCore'))}`, `×${n2(1 + 0.6 * str('meteorCore'))}, ramp ≥ ${n0(Math.round(12 * str('meteorCore')))}%`));
    if (has('spellchain')) rows.push(row('Spellchain', 'on proc: extra roll to apply Burn again', `25 + ${td}`, pct(25 + td)));
    if (has('toxic')) rows.push(row('Toxic', `Poison lasts ${ST.POISON_DURATION} × (1 + str) turns`, `${ST.POISON_DURATION} × (1 + ${n2(str('toxic'))})`, `${n2(ST.POISON_DURATION * (1 + str('toxic')))} turns`));
    if (has('deadlyToxin')) rows.push(row('Deadly Toxin', `per proc round(2 × str) stacks; stack cap 12 + (${CB.poisonDeadlyToxinStackCap} − 12) × str`, `12 + ${CB.poisonDeadlyToxinStackCap - 12} × ${n2(str('deadlyToxin'))}`, `${n0(Math.max(1, Math.round(2 * str('deadlyToxin'))))} stacks / proc, cap ${n0(12 + (CB.poisonDeadlyToxinStackCap - 12) * str('deadlyToxin'))}`));
    if (has('necrotic')) rows.push(row('Necrotic', 'every Poison tick adds a Shadow tick = round(Poison tick × 0.35 × str)', `0.35 × ${n2(str('necrotic'))}`, `${pct(35 * str('necrotic'))} of the tick`));
    if (has('decay')) rows.push(row('Decay ramp', `every Poison tick: ramp += round(${CB.poisonDecayRampPerTick} × str)%, cap ${CB.poisonDecayRampCap}%`, `round(${CB.poisonDecayRampPerTick} × ${n2(str('decay'))})`, `+${n0(Math.round(CB.poisonDecayRampPerTick * str('decay')))}% / tick`));
    if (has('venomSurge')) rows.push(row('Venom Surge', `second Poison tick each turn = round(tick × ${CB.poisonVenomSurgeFollowUpMult} × str)`, `${CB.poisonVenomSurgeFollowUpMult} × ${n2(str('venomSurge'))}`, `${pct(CB.poisonVenomSurgeFollowUpMult * 100 * str('venomSurge'))} of the tick`));
    if (has('plagueheart')) rows.push(row('Plagueheart', 'Poison ticks × (1 + 0.075 × str); Poison strikes × (1 + min(stacks, 15) × 2% × str)', `1 + 0.075 × ${n2(str('plagueheart'))} / at 15 stacks 1 + 15 × 0.02 × ${n2(str('plagueheart'))}`, `×${n4(1 + 0.075 * str('plagueheart'))} / ×${n4(1 + 0.3 * str('plagueheart'))}`));
    if (has('miasmaCrown') || has('bileTouch')) {
      const stk = ST.createCombatStatus(); ST.applyPoison(stk, b, 12);
      const id = has('miasmaCrown') ? 'miasmaCrown' : 'bileTouch';
      rows.push(row(`${titleCase(effName(id))} Poison strike (base 8)`, `max(1, round(8 × (1 + SP/160) × (1 + poisonM/180))) × str × (1 + stacks × ${CB.poisonProcBonusPerStack}%) × ${CB.poisonProcDamageScale}${has('bileTouch') ? ' × Bile Touch (1 + 0.065 × str) vs Poisoned' : ''}`, '0 / 12 Poison stacks', `${n0(ST.calcPoisonStrikeDamage(8, b, ST.createCombatStatus(), id))} / ${n0(ST.calcPoisonStrikeDamage(8, b, stk, id))}`, has('bileTouch') ? 'Bile Touch needs a crit' : 'Miasma: every proc'));
    }
    if (has('openWounds')) rows.push(row('Open Wounds', `autos vs Bleeding × (1 + stacks × ${CB.bleedOpenWoundsPctPerStack}% × str)`, `at 12 stacks: 1 + 12 × ${n4(CB.bleedOpenWoundsPctPerStack / 100)} × ${n2(str('openWounds'))}`, `up to ×${n4(1 + 12 * CB.bleedOpenWoundsPctPerStack / 100 * str('openWounds'))}`));
    if (has('frenzy')) rows.push(row('Frenzy', `while the enemy Bleeds: attack speed += min(${CB.bleedFrenzyAsCap}, stacks × ${CB.bleedFrenzyAsPerStack}) × str`, `at 12 stacks: min(${CB.bleedFrenzyAsCap}, ${n2(12 * CB.bleedFrenzyAsPerStack)}) × ${n2(str('frenzy'))}`, `up to +${n2(Math.min(CB.bleedFrenzyAsCap, 12 * CB.bleedFrenzyAsPerStack) * str('frenzy'))}%`));
    if (has('lacerate')) rows.push(row('Lacerate', 'every hit vs a Bleeding enemy: +1 Bleed stack', `cap ${CB.bleedApplyStackCap}`, '+1 stack / hit'));
    if (has('bloodlust')) {
      const g = Math.max(1, Math.round(AP * CB.bleedBloodlustApPerHitPct / 100 * str('bloodlust')));
      const c = Math.max(g, Math.round(AP * CB.bleedBloodlustApCapPct / 100 * str('bloodlust')));
      rows.push(row('Bloodlust', `every hit vs Bleeding: temp AP += max(1, round(AP × ${CB.bleedBloodlustApPerHitPct}% × str)), total ≤ round(AP × ${CB.bleedBloodlustApCapPct}% × str)`, `round(${n0(AP)} × ${n4(CB.bleedBloodlustApPerHitPct / 100)} × ${n2(str('bloodlust'))})`, `+${n0(g)} / hit, cap ${n0(c)}`));
    }
    if (has('serratedEdge')) rows.push(row('Serrated Edge', `autos vs Bleeding × (1 + ${n2(CB.bleedSerratedAutoMult - 1)} × str)`, `1 + ${n2(CB.bleedSerratedAutoMult - 1)} × ${n2(str('serratedEdge'))}`, `×${n4(1 + (CB.bleedSerratedAutoMult - 1) * str('serratedEdge'))}`));
    if (has('adrenaline')) rows.push(row('Adrenaline', `applying Bleed: attack speed + round(${CB.bleedAdrenalineAsBonus} × str) for max(1, round(${CB.bleedAdrenalineTurns} × str)) turns`, `round(${CB.bleedAdrenalineAsBonus} × ${n2(str('adrenaline'))})`, `+${n0(Math.round(CB.bleedAdrenalineAsBonus * str('adrenaline')))}% for ${n0(Math.max(1, Math.round(CB.bleedAdrenalineTurns * str('adrenaline'))))} turns`));
    if (['overcharge', 'staticCharge', 'shockOvercharge'].some(has)) rows.push(row('Shock ramp sources', `each of Static / Overcharge / Shock Overcharge: +${CB.shockRampPerProc}% per proc, cap ${CB.shockRampCap}%; Shock tick × (1 + sum / 100)`, `${['overcharge', 'staticCharge', 'shockOvercharge'].filter(has).length} source(s)`, `up to +${n0(CB.shockRampCap * ['overcharge', 'staticCharge', 'shockOvercharge'].filter(has).length)}%`));
    if (has('stormblade')) {
      const s2 = ST.createCombatStatus(); s2.shockSurgeBonus = CB.shockSurgeCap; ST.applyShock(s2, b);
      rows.push(row('Stormblade surge', `every attack: surge += str (cap ${CB.shockSurgeCap}); Shock tick = round((${CB.shockTickBase} + surge) × (1 + SP/100) × (1 + lightningM/100))`, `surge ${CB.shockSurgeCap}`, `${n0(s2.shock ? s2.shock.tickDamage : 0)} per tick at full surge`));
    }
    if (has('stormheart')) rows.push(row('Stormheart', 'Lightning strikes × (1 + Shock stacks × 3% × str), Shock ticks × (1 + stacks × 2% × str)', `at 5 stacks, str ${n2(str('stormheart'))}`, `×${n4(1 + 5 * 0.03 * str('stormheart'))} / ×${n4(1 + 5 * 0.02 * str('stormheart'))}`));
    if (has('voltaicTouch')) rows.push(row('Voltaic Touch details', `crit proc: max(1, round(${CB.voltaicCritShockStacks} × str)) Shock stacks, Ionize max(1, round(${CB.ionizeDurationTurns} × str)) turns: Lightning taken × (1 + ${n4(CB.ionizeLightningTakenPct / 100)} × str); strikes vs Shocked × (1 + ${CB.voltaicTouchProcBonus} × str)`, `str ${n2(str('voltaicTouch'))}`, `${n0(Math.max(1, Math.round(CB.voltaicCritShockStacks * str('voltaicTouch'))))} stacks · ×${n4(1 + CB.ionizeLightningTakenPct / 100 * str('voltaicTouch'))} · ×${n4(1 + CB.voltaicTouchProcBonus * str('voltaicTouch'))}`));
    if (has('tempest')) rows.push(row('Tempest', `Shock tick resist = max(0, enemy Lightning resist − ${CB.tempestShockResistPen != null ? CB.tempestShockResistPen : 10})`, '', `−${CB.tempestShockResistPen != null ? CB.tempestShockResistPen : 10}% resist`));
    if (has('nightfall')) rows.push(row('Nightfall', `on proc: extra Stun roll = ${CB.nightfallLuckyStunChance} × str (+ proc bonus)`, `${CB.nightfallLuckyStunChance} × ${n2(str('nightfall'))} + ${td}`, pct(CB.nightfallLuckyStunChance * str('nightfall') + td)));
    if (has('shadowstep')) rows.push(row('Shadowstep', `per Lucky Hit stack: dodge + ${CB.shadowstepDodgePerLuckyHit} × str (dodge cap ${CB.dodgeChanceCap}%)`, `${CB.shadowstepDodgePerLuckyHit} × ${n2(str('shadowstep'))}`, `+${n2(CB.shadowstepDodgePerLuckyHit * str('shadowstep'))}% / stack`));
    if (['ambush', 'voidStrike', 'shadowEcho'].some(has)) {
      const poke = Math.max(1, Math.round(CB.umbraAutoBase * (1 + SP / 100) * (1 + (Mm.shadow || 0) / 100)));
      rows.push(row('Umbra Shadow poke', `each auto during Umbra: max(1, round(${CB.umbraAutoBase} × (1 + SP/100) × (1 + shadowM/100))) × str`, `round(${CB.umbraAutoBase} × (1 + ${n0(SP)}/100) × (1 + ${n0(Mm.shadow || 0)}/100))`, n0(poke)));
    }
    if (has('shadowEcho')) rows.push(row('Shadow Echo burst', `Ambush / Void Strike × (1 + ${n2(CB.shadowEchoBurstMult - 1)} × str)`, `1 + ${n2(CB.shadowEchoBurstMult - 1)} × ${n2(str('shadowEcho'))}`, `×${n4(1 + (CB.shadowEchoBurstMult - 1) * str('shadowEcho'))}`));
    if (has('veilwalk')) rows.push(row('Veilwalk', 'every Stun you apply cleanses Burn, Poison, Bleed, Shock, Freeze, Brittle, Stun and Dazed from you', '', 'cleanse'));
    if (has('aftermath')) rows.push(row('Aftermath Dazed', `when Stun ends: Dazed for max(1, round(${CB.aftermathDazedTurns} × str)) turns`, '', `${n0(Math.max(1, Math.round(CB.aftermathDazedTurns * str('aftermath'))))} turns`));
    if (has('frozenWall')) rows.push(row('Frozen Wall reflect', `Barrier absorbs a hit: Frost = max(1, round(absorbed × ${CB.frozenWallReflectOfAbsorbed} × str))`, `str ${n2(str('frozenWall'))}`, `${pct(CB.frozenWallReflectOfAbsorbed * 100 * str('frozenWall'))} of absorbed`));
    if (has('iceNova')) rows.push(row('Ice Nova charge', 'every 5 Freeze / Brittle applications: next Shatter × 2 (chance min(1, str))', '', pct(Math.min(1, str('iceNova')) * 100)));
    if (has('divineLight') && has('layOnHands')) {
      const loh = Math.max(1, Math.round(maxHp * CB.holyLayOnHandsHealMaxHpPct * str('layOnHands')));
      const dl = Math.min(Math.max(1, Math.round(loh * CB.divineLightBarrierOfHeal * str('divineLight'))), hpPct(CB.divineLightBarrierMaxHpPct, 'divineLight'));
      rows.push(row('Divine Light barrier', `Lay on Hands heal: Barrier += min(round(heal × ${CB.divineLightBarrierOfHeal} × str), round(maxHP × ${n2(CB.divineLightBarrierMaxHpPct * 100)}% × str))`, `min(round(${n0(loh)} × ${CB.divineLightBarrierOfHeal} × ${n2(str('divineLight'))}), round(${n0(maxHp)} × ${CB.divineLightBarrierMaxHpPct} × ${n2(str('divineLight'))}))`, n0(dl)));
    } else if (has('divineLight')) rows.push(row('Divine Light', 'only works with Lay on Hands heals', '', 'no Lay on Hands'));
    if (has('beacon')) rows.push(row('Beacon', `every heal × (1 + ${CB.holyBeaconHealBonus} × str)`, `1 + ${CB.holyBeaconHealBonus} × ${n2(str('beacon'))}`, `×${n4(1 + CB.holyBeaconHealBonus * str('beacon'))}`));
    if (has('aegis')) rows.push(row('Aegis heal', `Barrier absorbs a hit: heal max(1, round(maxHP × ${n2(CB.holyAegisHealMaxHpPct * 100)}% × str))`, `round(${n0(maxHp)} × ${CB.holyAegisHealMaxHpPct} × ${n2(str('aegis'))})`, n0(heal(hpPct(CB.holyAegisHealMaxHpPct, 'aegis'))), healNote));
    if (has('lastStand')) rows.push(row('Last Stand', 'a lethal hit while Barrier > 0 deals 0 and removes all Barrier', '', 'saves one hit'));
    if (has('ironbark')) rows.push(row('Ironbark', `with Barrier: hit × (1 − ${CB.ironbarkDamageReduction} × str)`, `1 − ${CB.ironbarkDamageReduction} × ${n2(str('ironbark'))}`, `×${n4(1 - CB.ironbarkDamageReduction * str('ironbark'))}`));
    if (has('thornlance')) rows.push(row('Thornlance', `with Barrier: autos × (1 + ${n4(CB.thornlanceAutoPct / 100)} × str)`, `1 + ${n4(CB.thornlanceAutoPct / 100)} × ${n2(str('thornlance'))}`, `×${n4(ST.thornlanceAutoDamageMult(b, 1))}`));
    if (has('razorwire')) rows.push(row('Razorwire', `every hit taken: max(1, round(${CB.razorwireProcBase} × (1 + AP/100) × (1 + thornsM/100) × str))`, `round(${CB.razorwireProcBase} × (1 + ${n0(AP)}/100) × (1 + ${n0(Mm.thorns || 0)}/100) × ${n2(str('razorwire'))})`, n0(ST.calcRazorwireThorns(b, AP))));
    if (has('briarskin')) rows.push(row('Briarskin barrier', `fight start: maxHP × ${n2(CB.briarskinOpeningBarrierMaxHpPct * 100)}% × str; every hit taken: maxHP × ${n2(CB.briarskinBarrierMaxHpPct * 100)}% × str; both × (1 + holy bonus)`, `str ${n2(str('briarskin'))}`, `${n0(barrierOf(CB.briarskinOpeningBarrierMaxHpPct, 'briarskin', true))} / ${n0(barrierOf(CB.briarskinBarrierMaxHpPct, 'briarskin', true))}`));
    if (has('spikeMantle')) rows.push(row('Spike Mantle barrier', `on Block: maxHP × ${n2(CB.spikeMantleBarrierMaxHpPct * 100)}% × str × (1 + holy bonus)`, '', n0(barrierOf(CB.spikeMantleBarrierMaxHpPct, 'spikeMantle', true))));
    if (has('livingBriar')) rows.push(row('Living Briar', `Barrier absorbs a hit: reflect round(absorbed × ${CB.livingBriarReflectOfAbsorb} × str) Thorns`, `${CB.livingBriarReflectOfAbsorb} × ${n2(str('livingBriar'))}`, `${pct(CB.livingBriarReflectOfAbsorb * 100 * str('livingBriar'))} of absorbed`));
    if (has('retribution')) rows.push(row('Retribution', 'on Block: reflect your full Thorns damage (needs the THORNS effect)', '', has('thorns') ? 'Thorns reflect' : '0 (no THORNS)'));
    if (['iceArmor', 'frozenWall', 'sanctuary', 'consecration', 'ironbound', 'briarskin', 'spikeMantle'].some(has) || me.includes('ironWill') || me.includes('bloodhunt')) {
      rows.push(row('Holy barrier bonus', 'every Barrier grant × (1 + min(0.35, holyM / 8000))', `1 + min(0.35, ${n0(Mm.holy || 0)} / 8000)`, `×${n4(1 + holyBonus)}`));
    }
    if (has('crimsonStrike')) {
      const cs = Math.max(1, Math.round(CB.crimsonStrikeProcBase * (1 + AP / 100) * (1 + (Mm.vampire || 0) / 100))) * str('crimsonStrike');
      rows.push(row('Crimson Strike', `max(1, round(${CB.crimsonStrikeProcBase} × (1 + AP/100) × (1 + vampireM/100))) × str, × ${CB.crimsonStrikeSanguineMult} while Sanguine (Health ≥ ${n2(CB.vampireSanguineHpThreshold * 100)}%)`, `round(${CB.crimsonStrikeProcBase} × (1 + ${n0(AP)}/100) × (1 + ${n0(Mm.vampire || 0)}/100)) × ${n2(str('crimsonStrike'))}`, `${n0(cs)} / ${n0(cs * CB.crimsonStrikeSanguineMult)} Sanguine`));
    }
    if (has('vampiricTouch')) {
      const vt = Math.max(1, Math.round(CB.vampiricTouchProcBase * (1 + AP / 100) * (1 + (Mm.vampire || 0) / 100))) * str('vampiricTouch');
      rows.push(row('Vampiric Touch', `crit proc: max(1, round(${CB.vampiricTouchProcBase} × (1 + AP/100) × (1 + vampireM/100))) × str, heal maxHP × ${n2(CB.vampiricTouchHealMaxHpPct * 100)}% × str`, `round(${CB.vampiricTouchProcBase} × (1 + ${n0(AP)}/100) × (1 + ${n0(Mm.vampire || 0)}/100)) × ${n2(str('vampiricTouch'))}`, `${n0(vt)} dmg · ${n0(heal(hpPct(CB.vampiricTouchHealMaxHpPct, 'vampiricTouch')))} heal`));
    }
    if (has('bloodthrill')) rows.push(row('Bloodthrill', `while Sanguine (Health ≥ ${n2(CB.vampireSanguineHpThreshold * 100)}%): a double strike gets a third swing, chance min(100, 100 × str)`, '', pct(Math.min(100, 100 * str('bloodthrill')))));
    if (has('sanguineFury')) rows.push(row('Sanguine Fury', `while Sanguine: attack speed + ${CB.sanguineFuryAsBonus} × str`, `${CB.sanguineFuryAsBonus} × ${n2(str('sanguineFury'))}`, `+${n2(CB.sanguineFuryAsBonus * str('sanguineFury'))}%`));
    if (has('exsanguinate')) rows.push(row('Exsanguinate', `enemy Health ≤ ${n2(CB.exsanguinateHpThreshold * 100)}%: autos × (1 + ${n4(CB.exsanguinateAutoPct / 100)} × str), siphon × (1 + ${n2(CB.exsanguinateSiphonMult - 1)} × str)`, `str ${n2(str('exsanguinate'))}`, `×${n4(1 + CB.exsanguinateAutoPct / 100 * str('exsanguinate'))} / ×${n4(1 + (CB.exsanguinateSiphonMult - 1) * str('exsanguinate'))}`));
    // mythics without a row above
    if (me.includes('unbreakable')) rows.push(row('Unbreakable', `every Barrier grant × ${CB.unbreakableBarrierGrantMult}, Barrier never expires; once per fight when it breaks: Barrier = round(maxHP × ${n2(CB.unbreakableBreakRestoreMaxHpPct * 100)}%)`, `round(${n0(maxHp)} × ${CB.unbreakableBreakRestoreMaxHpPct})`, `×${CB.unbreakableBarrierGrantMult} · ${n0(Math.round(maxHp * CB.unbreakableBreakRestoreMaxHpPct))}`));
    if (me.includes('temporalLoop')) rows.push(row('Temporal Loop', 'every 4th attack repeats as a forced crit that triggers every Legendary without a roll', '', 'attack 4, 8, 12…'));
    if (me.includes('annihilation')) rows.push(row('Annihilation', 'every 3rd attack repeats and triggers every Legendary again', '', 'attack 3, 6, 9…'));
    if (me.includes('chaosTheory')) rows.push(row('Chaos Theory', 'every attack: 2 random equipped Legendaries trigger without a roll', `${le.length} Legendaries equipped`, '2 / attack'));
    if (me.includes('infiniteLoop')) rows.push(row('Infinite Loop', 'every Legendary proc: all OTHER Legendaries + 5 proc chance for the rest of the fight', '', '+5 per proc'));
    if (me.includes('reflection')) rows.push(row('Reflection', 'after a Legendary procs: extra roll to trigger it again', `20 + ${td}`, pct(20 + td)));
    if (me.includes('timeDilation')) rows.push(row('Time Dilation', 'every Legendary / mastery proc roll + 12', '', '+12'));
    if (me.includes('genesis')) rows.push(row('Genesis', 'Legendary strength × 1.5 (bonus part of every Legendary formula)', '', '×1.5'));
    if (me.includes('ironWill')) rows.push(row('Iron Will', `2 × per fight: ignore a Freeze / Stun and gain Barrier = maxHP × ${n2(CB.ironWillBarrierMaxHpPct * 100)}% × (1 + holy bonus)`, `round(${n0(maxHp)} × ${CB.ironWillBarrierMaxHpPct})`, n0(Math.max(1, Math.round(Math.round(maxHp * CB.ironWillBarrierMaxHpPct) * (1 + holyBonus))))));
    if (me.includes('bloodhunt')) rows.push(row('Bloodhunt', `${CB.bloodhuntFullOnlineMinPieces}+ Execute pieces: always in the Execute window, strikes × ${1 + CB.bloodhuntStrikeAmp}, Prey Mark +${CB.bloodhuntPreyMarkStacksPerHit}/hit (cap ${CB.executePreyMarkCap} + ${CB.bloodhuntPreyMarkCapBonus}), Prey tick × ${CB.bloodhuntPreyMarkAmpMult}, attack speed +${CB.bloodhuntAsBonus}, crit +${CB.bloodhuntCritBonus}; opening Barrier maxHP × ${n2(CB.bloodhuntOpeningBarrierMaxHpPct * 100)}% (× ${CB.bloodhuntSplashOpeningBarrierMult} with fewer pieces)`, `${execSet.length} Execute piece(s)`, execSet.length >= CB.bloodhuntFullOnlineMinPieces ? 'full' : 'barrier only'));

    // ---- totals in combat ----
    const asParts = [[`gear ${n2(st.attackSpeed)}`, st.attackSpeed]];
    if ((Mm.vampire || 0) > 0) asParts.push([`Blood Frenzy ${n2(RTM.vampireMasteryToFrenzyAs(Mm.vampire, opts.gd || 1))}`, RTM.vampireMasteryToFrenzyAs(Mm.vampire, opts.gd || 1)]);
    if (has('frenzy')) asParts.push([`Frenzy ≤ ${n2(Math.min(CB.bleedFrenzyAsCap, 12 * CB.bleedFrenzyAsPerStack) * str('frenzy'))}`, Math.min(CB.bleedFrenzyAsCap, 12 * CB.bleedFrenzyAsPerStack) * str('frenzy')]);
    if (has('adrenaline')) asParts.push([`Adrenaline ${n0(Math.round(CB.bleedAdrenalineAsBonus * str('adrenaline')))}`, Math.round(CB.bleedAdrenalineAsBonus * str('adrenaline'))]);
    if (has('sanguineFury')) asParts.push([`Sanguine Fury ${n2(CB.sanguineFuryAsBonus * str('sanguineFury'))}`, CB.sanguineFuryAsBonus * str('sanguineFury')]);
    if (has('flurry')) asParts.push([`Flurry ${n2(CB.flurryExecuteAsBonus * str('flurry'))}`, CB.flurryExecuteAsBonus * str('flurry')]);
    if (me.includes('apexPredator')) asParts.push([`Apex ${CB.apexPredatorAsBonus}`, CB.apexPredatorAsBonus]);
    if (me.includes('bloodhunt')) asParts.push([`Bloodhunt ${CB.bloodhuntAsBonus}`, CB.bloodhuntAsBonus]);
    if (me.includes('firstBlood')) asParts.push([`First Blood ${CB.firstBloodSurgeAsBonus}`, CB.firstBloodSurgeAsBonus]);
    const asCap = me.includes('relentless') ? CB.relentlessAttackSpeedCap : 50;
    if (asParts.length > 1 || me.includes('relentless')) {
      const sum = asParts.reduce((a, p) => a + p[1], 0);
      rows.push(row('Double-strike chance, best case', `min(${asCap}, gear attack speed + every bonus active at once)${me.includes('relentless') ? ` + Relentless ${CB.relentlessAsPerAttack} per attack` : ''}`, asParts.map((p) => p[0]).join(' + '), pct(Math.min(asCap, sum)), 'Bonuses only apply while their condition holds (Bleed stacks, Sanguine, Execute range…).'));
    }
    const critParts = [[`gear ${n2(effCrit)} (cap 50)`, effCrit]];
    if (has('huntFocus')) critParts.push([`Hunt Focus ${n2(CB.huntFocusCritBonusOutOfRange * str('huntFocus'))}–${n2(CB.huntFocusCritBonus * str('huntFocus'))}`, CB.huntFocusCritBonus * str('huntFocus')]);
    if (me.includes('apexPredator')) critParts.push([`Apex ${CB.apexPredatorCritBonus}`, CB.apexPredatorCritBonus]);
    if (me.includes('bloodhunt')) critParts.push([`Bloodhunt ${CB.bloodhuntCritBonus}`, CB.bloodhuntCritBonus]);
    if (me.includes('firstBlood')) critParts.push([`First Blood ${CB.firstBloodSurgeCritBonus}`, CB.firstBloodSurgeCritBonus]);
    if (critParts.length > 1) rows.push(row('Crit chance in combat, best case', 'min(50, gear crit + Apex / Bloodhunt) + Hunt Focus + First Blood (these two go over the cap)', critParts.map((p) => p[0]).join(' + '), pct(critParts.reduce((a, p) => a + p[1], 0))));
    const dodgeParts = [];
    if (has('evasiveFlow')) dodgeParts.push(`Evasive Flow ≤ ${n2(5 * CB.evasiveFlowDodgePerStack)}`);
    if (has('shadowstep')) dodgeParts.push(`Shadowstep ${n2(CB.shadowstepDodgePerLuckyHit * str('shadowstep'))} per Lucky Hit`);
    if (dodgeParts.length) rows.push(row('Dodge in combat', `min(${CB.dodgeChanceCap}, gear dodge + stacks)`, `${n2(st.dodgeChance)} + ${dodgeParts.join(' + ')}`, `cap ${CB.dodgeChanceCap}%`));

    if (!rows.length) rows.push(row('No proc effects', 'This build has no legendary effects or DoT masteries.', '', ''));
    return { title: 'Procs, DoTs & effects', rows };
  }

  function petSection(petRes, lo) {
    const info = petRes.info;
    if (!info) return null;
    const b = lo.build;
    const fam = P.PET_FAMILIES[info.familyId];
    const L = info.level;
    const lf = (Math.max(1, Math.min(50, Math.floor(L))) - 1) / 49;
    const rm = (P.PET_FAMILY_RARITY_MULT || {})[info.rarity];
    const raw = (fam.minValue + (fam.maxValue - fam.minValue) * lf) * (rm || 0);
    const cap = (P.PET_PASSIVE_RUNTIME_CAPS || {})[fam.passiveType];
    const rows = [
      row('Perk value', '(min + (max − min) × (level − 1) / 49) × rarityMult',
        `(${n4(fam.minValue)} + (${n4(fam.maxValue)} − ${n4(fam.minValue)}) × ${n4(lf)}) × ${n2(rm)}`,
        `${info.perkLabel} ${info.perkValueText}`),
      row('In combat', 'min(runtime cap, max(0, perk))', `min(${cap !== undefined ? n4(cap) : '-'}, ${n4(raw)})`, n4(cap !== undefined ? Math.min(cap, Math.max(0, raw)) : raw)),
    ];
    const pmap = {
      guardian: ['Damage taken', PT.petDamageTakenMult && PT.petDamageTakenMult(b), 'max(0.5, 1 − min(0.35, perk value))'],
      predator: ['Crit damage bonus', PT.petCritDamageBonus && PT.petCritDamageBonus(b), 'min(55, perk value) added to Crit Damage'],
      berserker: ['Outgoing damage', PT.petOutgoingDamageMult && PT.petOutgoingDamageMult(b), '1 + min(0.25, perk value)'],
      lifebound: ['Healing', PT.petHealingMult && PT.petHealingMult(b), '1 + min(0.35, perk value)'],
      venomous: ['Poison damage', PT.petPoisonDamageMult && PT.petPoisonDamageMult(b), '1 + min(0.45, perk value)'],
      emberborn: ['Burn damage', PT.petBurnDamageMult && PT.petBurnDamageMult(b), '1 + min(0.45, perk value)'],
      stormborn: ['Lightning damage', PT.petLightningDamageMult && PT.petLightningDamageMult(b), '1 + min(0.45, perk value)'],
      frostborn: ['Frost damage', PT.petFrostDamageMult && PT.petFrostDamageMult(b), '1 + min(0.45, perk value)'],
      bloodbound: ['Bleed damage', PT.petBleedDamageMult && PT.petBleedDamageMult(b), '1 + min(0.45, perk value)'],
    }[info.familyId];
    if (pmap) rows.push(row(pmap[0], pmap[2], '', info.familyId === 'predator' ? `+${n2(pmap[1])}` : `×${n4(pmap[1])}`));
    if (fam.domain === 'economy') rows.push(row('Combat effect', 'economy family - no combat bonus', '', '-'));
    if (fam.mastery) {
      const params = fam.mastery.params || {};
      const desc = String(fam.mastery.description || '').replace(/\{\{(\w+?)(Pct)?\}\}/g, (m0, key, isPct) => {
        let v = params[key] !== undefined ? params[key] : (params[key + 'Mult'] !== undefined ? params[key + 'Mult'] : params[key.replace(/Damage$/, 'DamageMult')]);
        if (v === undefined) v = params[key + 'Fraction'] ?? params[Object.keys(params).find((k) => k.toLowerCase().startsWith(key.toLowerCase())) || ''];
        if (v === undefined && key === 'tickBonus') v = params.maxStackTickBonus;
        if (v === undefined && key === 'frozenBonus' && typeof params.frozenTakenMult === 'number') v = params.frozenTakenMult - 1;
        if (v === undefined) return m0;
        return isPct ? n2(v * 100) : n2(v);
      });
      rows.push(row(`Mastery: ${fam.mastery.name}`, desc, `level ${L} / 50`, info.mastered ? 'active' : 'locked'));
    }
    rows.push(row('Item carry', `level ≥ ${P.PET_CARRY_UNLOCK_LEVEL} and ${P.PET_CARRY_MIN_RARITY}+; strength by pet rarity`, info.carry ? `${info.carry.name} (${info.carry.effect})` : 'nothing carried',
      info.carryUnlocked ? `${n0(info.carryStrength * 100)}%` : 'locked'));
    return { title: `Pet - ${info.name} (${info.rarity}, level ${L})`, rows };
  }

  // What the names in the formulas mean - read once, then every row.
  function notationSection() {
    return {
      title: 'How to read this sheet',
      rows: [
        row('Formula / With your numbers / Result', 'the game\'s own formula, the same formula with your build\'s values, and what the simulator uses', '', ''),
        row('Legendary strength', 'multiplies the bonus part of every Legendary formula: 1 normally, × 1.5 with Genesis, × the pet carry strength (Rare 25% · Epic 50% · Legendary 75% · Mythic 100%) when a pet carries the effect', '', '1 / 1.5 / carry %'),
        row('Proc chance', 'every attack, each equipped Legendary rolls 35% + 5 per Infinite Loop stack + 12 with Time Dilation', '', '35%'),
        row('Rating → percent', '95 × Rating / (Rating + K × depth multiplier), where K depends on the stat and depth multiplier = max(1, gear depth / 10)', '', ''),
        row('Mastery', 'the Mastery total from your gear (e.g. Frost Mastery); chances use Mastery / full-kit budget, where full-kit budget = 14 × 25 × depth multiplier', '', ''),
        row('Attack Power / Spell Power', 'the totals from your gear (Colossus adds 2% of max Health to Attack Power)', '', ''),
        row('holy bonus', 'Barrier grants × (1 + min(0.35, Holy Mastery / 8000))', '', ''),
        row('round() / max(1, …)', 'round to the nearest whole number; max(1, …) means at least 1', '', ''),
      ],
    };
  }

  function arenaHpRow(rawHealth, arenaHealth) {
    const depthHp = Math.max(1, ES.scaleEnemyStat(ARENA.ARENA_V2_DEPTH || 10000).health);
    const gearHp = Math.max(0, rawHealth - 75);
    return row('Arena HP',
      `max(1, round((depth ${n0(ARENA.ARENA_V2_DEPTH || 10000)} enemy HP + (HP − 75) × ${n2(ARENA.ARENA_V2_GEAR_HEALTH_MULT)}) × ${n2(ARENA.ARENA_V2_HP_MULT)}))`,
      `round((${n0(depthHp)} + ${n0(gearHp)} × ${n2(ARENA.ARENA_V2_GEAR_HEALTH_MULT)}) × ${n2(ARENA.ARENA_V2_HP_MULT)})`,
      n0(arenaHealth));
  }

  function calcs(req) {
    const warnings = [];
    const eq = buildEquipment(req.slots, warnings);
    if (!Object.keys(eq).length) return { error: 'No items equipped.' };
    const mode = req.mode === 'pvp' ? 'pvp' : (req.mode === 'depth' ? 'depth' : 'dummy');
    const petRes = buildPet(req.pet, eq, warnings);
    const pvp = mode === 'pvp';
    let playerEq = eq;
    let lo;
    let rawPvpHealth = null;
    if (pvp) {
      const prep = M.arenaV2.prepareArenaV2CombatLoadout(eq, petRes.activePet);
      playerEq = prep.equipment;
      lo = prep.loadout;
      rawPvpHealth = M.loadout.calculateCharacterLoadout(playerEq, undefined, 90).stats.health;
    } else {
      lo = loadoutFor(playerEq, petRes.activePet);
    }
    const gd = M.loadout.getEquippedGearDepth(playerEq);
    const sections = [notationSection()];
    sections.push(...characterSections(playerEq, lo, gd, { resistCap: pvp ? 90 : 75 }));
    if (pvp) sections[1].rows.splice(1, 0, arenaHpRow(rawPvpHealth, lo.stats.health));

    let enemy;
    let depth = Math.max(1, Math.floor(num(req.depth) || gd || 1));
    if (mode === 'depth') {
      const e = enemyDepthSection(depth, gd);
      sections.push(e.section);
      enemy = e.enemy;
    } else if (mode === 'dummy') {
      enemy = { health: 1e15, attack: 0, defense: 0, speed: 0 };
      sections.push({
        title: 'Enemy - Training Dummy',
        rows: [
          row('Boss Puppet', 'fixed stats, invulnerable', '', 'HP 1e15 · ATK 0 · DEF 0 · SPD 0'),
          row('Depth used', 'Depth field, otherwise your gear depth', '', n0(depth)),
          row('Freeze / stun duration', 'depth ≤ 1500 ? 1 : 1 − 0.6 × min(1, (depth − 1500) / 3000)', `depth ${n0(depth)}`, `×${n2(ES.enemyFreezeDurationMult(depth))}`),
        ],
      });
    } else {
      const oppSlots = (req.opponent || {}).slots;
      const oppEq0 = buildEquipment(oppSlots, []);
      if (!Object.keys(oppEq0).length) {
        sections.push({ title: 'Enemy - PvP', rows: [row('No opponent', 'Choose an enemy build first.', '', '')] });
        enemy = null;
      } else {
        const oppPet = buildPet((req.opponent || {}).pet, oppEq0, []);
        const oprep = M.arenaV2.prepareArenaV2CombatLoadout(oppEq0, oppPet.activePet);
        const oppEq = oprep.equipment;
        const olo = oprep.loadout;
        const ogd = M.loadout.getEquippedGearDepth(oppEq);
        const oppSections = characterSections(oppEq, olo, ogd, { resistCap: 90 });
        oppSections[1].rows.splice(1, 0, arenaHpRow(M.loadout.calculateCharacterLoadout(oppEq, undefined, 90).stats.health, olo.stats.health));
        sections.push({
          title: `Enemy - ${(req.opponent || {}).name || 'Opponent'} (Arena V2)`,
          rows: [row('Gear normalization', 'every item rescaled to depth 10,000 (flat ×10000/depth, percent by 1 + 0.15·log10)', '', 'both sides')]
            .concat(oppSections[1].rows),
        });
        enemy = { health: olo.stats.health, attack: olo.stats.attack, defense: olo.stats.defense, speed: olo.stats.speed };
        depth = undefined;
      }
    }
    if (enemy) sections.push(damageSection(lo, enemy, { pvp, depth }));
    sections.push(procSection(lo, enemy || {}, { pvp, gd }));
    const ps = petSection(petRes, lo);
    if (ps) sections.push(ps);
    return { mode, depth: depth || null, gearDepth: gd, warnings, sections };
  }

  return { calcs };
}

module.exports = { createCalcs };
