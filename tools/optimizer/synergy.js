'use strict';
// Effect mechanics for the optimizer: which school an effect belongs to,
// what it needs to do anything and what it provides. Written from the
// game's effect texts and the combat formulas (Glossary), e.g.
//   Ambush: a crit against a Stunned enemy  -> needs stun + crit
//   Nightfall: Lucky Hits can Stun           -> gives stun
//   Iron Bound: Barrier when you Block       -> needs block, gives barrier
// A school's Mastery also provides its status once the build commits to
// it: proc chance = min(1, Mastery / full-kit budget) x cap, the budget
// being about 8 Legendary Mastery lines, so a few lines are needed.
//
// Statuses: burn freeze poison shock bleed stun (enemy states), crit,
// block, dodge (your ratings), barrier, heal, execute (Execute range),
// sanguine (staying >= 85% Health), layOnHands, shatter, shadowBurst.
// A need can also be:
//   'mastery:<school>' - the effect scales with that school's Mastery (a
//     Fused variant's "lower of Frost and Holy Mastery"): met by
//     SECOND_MASTERY_LINES lines of it;
//   [a, b]             - either of them (Stormlance fires on Frozen OR
//     Shocked enemies).

const E = (school, needs, gives) => ({ school, needs: needs || [], gives: gives || [] });
const EFFECTS = {
  // frost
  shatter: E('frost', ['freeze', 'crit'], ['shatter']),
  iceArmor: E('frost', ['freeze'], ['barrier']),
  iceLance: E('frost', ['freeze', 'crit']),
  glacialStep: E('frost', ['freeze']),
  deepFreeze: E('frost', [], ['freeze']),
  iceNova: E('frost', ['freeze', 'shatter']),
  shatterStrike: E('frost', ['freeze', 'crit'], ['shatter']),
  frozenWall: E('frost', [], ['barrier']),
  absoluteZero: E('frost', ['shatter']),
  // fire
  inferno: E('fire', ['burn'], ['burn']),
  livingFire: E('fire', [], ['burn', 'heal']),
  ignite: E('fire', ['crit'], ['burn']),
  combustion: E('fire', [], ['burn']),
  hotPursuit: E('fire', ['burn'], ['burn']),
  scorch: E('fire', [], ['burn']),
  meteorCore: E('fire', [], ['burn']),
  hellfire: E('fire', ['burn']),
  spellchain: E('fire', ['burn'], ['burn']),
  // poison
  toxic: E('poison', [], ['poison']),
  necrotic: E('poison', [], ['poison']),
  decay: E('poison', [], ['poison']),
  venomSurge: E('poison', [], ['poison']),
  miasmaCrown: E('poison', [], ['poison']),
  plagueheart: E('poison', ['poison']),
  bileTouch: E('poison', ['crit'], ['poison']),
  deadlyToxin: E('poison', ['poison'], ['poison']),
  // lightning
  overcharge: E('lightning', [], ['shock']),
  staticCharge: E('lightning', [], ['shock']),
  thundercall: E('lightning', ['crit'], ['shock']),
  shockOvercharge: E('lightning', ['crit'], ['shock']),
  tempest: E('lightning', [], ['shock']),
  stormblade: E('lightning', [], ['shock']),
  stormheart: E('lightning', ['shock']),
  voltaicTouch: E('lightning', ['crit'], ['shock']),
  // bleed
  bloodRush: E('bleed', [], ['bleed', 'heal']),
  hemorrhage: E('bleed', ['crit'], ['bleed']),
  openWounds: E('bleed', [], ['bleed']),
  frenzy: E('bleed', ['bleed'], ['bleed']),
  lacerate: E('bleed', [], ['bleed']),
  bloodlust: E('bleed', ['bleed'], ['bleed']),
  serratedEdge: E('bleed', ['bleed']),
  adrenaline: E('bleed', [], ['bleed']),
  // shadow
  // Every Shadow-type Legendary proc can echo; Ambush / Void Strike bursts
  // only get x1.65 more - not a need.
  shadowEcho: E('shadow'),
  shadowstep: E('shadow', [], ['dodge']), // Lucky Hits add Dodge
  nightfall: E('shadow', [], ['stun']),
  ambush: E('shadow', ['stun', 'crit'], ['shadowBurst']),
  aftermath: E('shadow', ['stun']),
  veilwalk: E('shadow', ['stun']),
  voidStrike: E('shadow', ['stun'], ['shadowBurst']),
  // holy
  divineLight: E('holy', ['layOnHands'], ['barrier']),
  lastStand: E('holy', ['barrier']),
  ironbound: E('holy', ['block'], ['barrier']),
  sanctuary: E('holy', [], ['barrier']),
  layOnHands: E('holy', [], ['heal', 'layOnHands']),
  beacon: E('holy', ['heal']),
  bulwark: E('holy', ['barrier']),
  aegis: E('holy', ['barrier'], ['heal']),
  consecration: E('holy', [], ['barrier']),
  // thorns
  thorns: E('thorns'),
  retribution: E('thorns', ['block']),
  briarskin: E('thorns', [], ['barrier']),
  spikeMantle: E('thorns', ['block'], ['barrier']),
  razorwire: E('thorns'),
  ironbark: E('thorns', ['barrier']),
  thornlance: E('thorns', ['barrier']),
  livingBriar: E('thorns', ['barrier']),
  // vampire
  bloodMagic: E('vampire', ['heal']),
  leech: E('vampire', ['crit'], ['heal']),
  bloodthrill: E('vampire', ['sanguine']),
  crimsonStrike: E('vampire'),
  bloodfeast: E('vampire'), // opening Attack Power always; overheal only adds to it
  sanguineFury: E('vampire', ['sanguine']),
  vampiricTouch: E('vampire', ['crit'], ['heal']),
  exsanguinate: E('vampire'),
  // execute
  executeCrit: E('execute', ['crit']),
  finisher: E('execute'),
  deathMark: E('execute', ['execute']),
  flurry: E('execute'),
  coupDeGrace: E('execute'), // the real Execute range (35%+) comes in every fight
  huntFocus: E('execute', [], ['crit']),
  overkill: E('execute', ['execute']),
  // any school
  spellSurge: E(null),
  precision: E(null, ['crit']),
  arcanePower: E(null, [], ['burn', 'poison', 'shock']),
  arcaneEcho: E(null),
  wardbreaker: E(null),
  evasiveFlow: E(null, ['dodge']),
  // Mythics
  colossus: E(null), unbreakable: E(null, ['barrier']), temporalLoop: E(null, [], ['crit']),
  overload: E(null), timeDilation: E(null), relentless: E(null), elementalAscension: E(null),
  infiniteLoop: E(null), chaosTheory: E(null), genesis: E(null), fate: E(null, ['perfect']), // only items of 99%+ quality
  annihilation: E(null), reflection: E(null), apexPredator: E('execute', [], ['execute', 'crit']),
  bloodhunt: E('execute', [], ['barrier']), // Execute window / crit only with 8+ Execute pieces
  firstBlood: E(null, [], ['crit']),
  ironWill: E(null, [], ['barrier']),
};

// School -> its Mastery stat and the status its procs apply.
const SCHOOLS = {
  fire: { stat: 'burnMastery', gives: ['burn'] },
  frost: { stat: 'frostMastery', gives: ['freeze'] },
  poison: { stat: 'poisonMastery', gives: ['poison'] },
  lightning: { stat: 'lightningMastery', gives: ['shock'] },
  bleed: { stat: 'bleedMastery', gives: ['bleed'] },
  shadow: { stat: 'shadowMastery', gives: ['stun'] },
  // plan: what a build of the school sets up for its own effects (block
  // lines, then Barrier from Iron Bound / Spike Mantle) - a new build of
  // the school counts on it, so its effects are not drawn as if dead.
  holy: { stat: 'holyMastery', gives: [], plan: ['block', 'barrier'] },
  vampire: { stat: 'vampireMastery', gives: ['heal', 'sanguine'] },
  thorns: { stat: 'thornsMastery', gives: [], plan: ['block', 'barrier'] },
  execute: { stat: 'executeMastery', gives: ['execute'] },
};
const SCHOOL_OF_STAT = Object.fromEntries(Object.entries(SCHOOLS).map(([k, v]) => [v.stat, k]));
// Ratings that switch a status on (a couple of lines are enough to matter).
const RATING_GIVES = { criticalRating: 'crit', blockRating: 'block', dodgeRating: 'dodge', lifeStealRating: 'heal' };
// A Mastery line is ~1/8 of the full-kit budget; this many lines make the
// school's proc a real source of its status.
// One line counts since top builds lean on it: a top party's Overkill
// (needs the Execute range) worth +80 points of clears with a single
// Execute Mastery line, and a top VAMPIRE EXECUTE kit runs Overkill on two -
// with 3 the search took such an effect for dead and swapped it out.
// (OPT_SEARCH=nosplash: 3, as before)
const SPLASH = !(process.env.OPT_SEARCH || '').split(',').includes('nosplash');
const MASTERY_LINES_FOR_STATUS = SPLASH ? 1 : 3;
const RATING_LINES_FOR_STATUS = 2;
// Stats that serve a need (what a reforge or an Epic affix should pick).
const NEED_STAT = { crit: 'criticalRating', block: 'blockRating', dodge: 'dodgeRating', heal: 'lifeStealRating' };
// A Fused variant scaled by a second school's Mastery: this many of its
// lines (as for an effect to count as on-school, offSchool below).
const SECOND_MASTERY_LINES = 2;
// Whether a need is met by what is provided (a Set): a status, a school's
// Mastery ('mastery:<school>') or either of a list.
function needMet(n, provided) {
  return Array.isArray(n) ? n.some((x) => needMet(x, provided)) : provided.has(n);
}
// A need as the page names it.
function needLabel(n) {
  if (Array.isArray(n)) return n.map(needLabel).join(' or ');
  const m = /^mastery:(\w+)$/.exec(n);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} Mastery` : n;
}
// The stat that would meet a need (a rating, a school's Mastery; for
// "either", the first that has one).
function needStat(n) {
  if (Array.isArray(n)) { for (const x of n) { const s = needStat(x); if (s) return s; } return null; }
  const m = /^mastery:(\w+)$/.exec(n);
  return m ? (SCHOOLS[m[1]] || {}).stat || null : NEED_STAT[n] || null;
}

function info(effectId) { return EFFECTS[effectId] || E(null); }
// Legendary variants (Season 2: 20 Ancient, 20 Cursed, 30 Fused, 9 Capstone).
// One that adds to its base ("+base" in the game's text) or only tunes
// numbers works like its base effect, in the variant's own school. These
// change what the effect needs or gives - written from the game's variant
// texts (variants.js LEGENDARY_VARIANTS) - [needs, gives]:
const VARIANT_SYN = {
  // frost
  v_glaciersToll: [['freeze'], ['shatter']],          // Shatters when Freeze wears off - no crit roll
  v_stormshatter: [['freeze', 'shock'], []],          // Lightning hits / Shock +45% on frozen
  v_sanctifiedFrost: [['freeze', 'mastery:holy'], ['barrier']], // + Frost hits with Barrier, lower of Frost / Holy Mastery
  v_stormlance: [['crit', ['freeze', 'shock'], 'mastery:lightning'], []], // crits on Frozen OR Shocked, lower of Frost / Lightning
  // fire
  v_kindlingGloves: [['burn'], []],                   // every 4th Burn tick crits - no crit-applied Burn
  v_pyreHeart: [['burn'], []],                        // Burn +40%, no Living Fire healing
  v_stormscorch: [['burn', 'shock'], []],             // shred only while Burning and Shocked
  v_toxicPursuit: [['burn', 'poison'], ['burn']],     // only against Poisoned enemies
  v_plaguefire: [['burn', 'poison'], []],             // Burn on poisoned, Poison on burning
  // poison
  v_bileBloom: [[], ['poison']],                      // non-crits poison, crits burst - crit not needed
  v_umbralRot: [['poison', 'stun'], []],              // Poison +60% on Stunned / Umbra-marked
  v_blightIdol: [['poison', 'stun'], []],             // Shadow hits on poisoned, Poison on shadow-marked
  // lightning
  v_grandConductor: [[], []],                         // +6% per different debuff, not per Shock stack
  v_frozenStatic: [['freeze'], ['shock']],            // Shock ticks double on Frozen / Brittle
  v_arcIgniter: [['crit'], ['shock', 'burn']],        // Shock crits apply Burn
  v_plasmaTotem: [['burn', 'shock'], []],             // Lightning on burning, Burn on shocked
  // bleed
  v_guttingBlade: [['bleed'], []],                    // ruptures every 14th Bleed stack applied
  v_butchersBand: [['bleed', 'execute'], []],         // +35% on Bleeding enemies in Execute range
  v_butchersHood: [['bleed'], []],                    // +30% on bleeding enemies below 50%
  // shadow
  v_patientShadow: [['stun'], ['shadowBurst']],       // Ambush without a crit
  v_afterimage: [['dodge'], ['crit']],                // a Dodge makes the next hit crit
  v_plagueDaze: [['stun', 'poison'], []],             // Dazed: Poison ticks double
  v_veilOfNight: [['stun'], ['heal']],                // a fresh Stun heals 6%
  v_nightdrinker: [['stun'], []],                     // +22.5% / Vampire +45% on stunned
  // vampire
  v_bloodtideTreads: [[], []],                        // below 50% Health, not Sanguine
  v_feveredBlood: [[], []],                           // below 50% Health; never Sanguine
  v_nightGrasp: [[['crit', 'stun']], []],             // crits OR any hit on Stunned / Umbra-marked; no healing
  v_crimsonPact: [['heal'], ['bleed']],               // healing received adds Bleed
  v_hemomancer: [['bleed'], []],                      // +18% / Vampire +45% on bleeding
  v_sanguineCourt: [['heal'], []],                    // overhealing stored as Blood for Crimson Strike
  // execute
  v_bloodiedBand: [['execute'], ['crit']],            // +40 Crit Chance in Execute range
  v_bloodMark: [['bleed'], []],                       // Execute range earlier per Bleed stack
  v_retaliatorsGrip: [['execute'], []],               // reflect doubled in Execute range
  // thorns
  v_hallowedSpikes: [['block', 'mastery:holy'], ['barrier']], // its Barrier hits back, scaled by Holy Mastery
  v_barkOfAges: [[], []],                             // no Barrier condition
  v_spitefulLance: [[], []],                          // while you have NO Barrier
  // holy
  v_martyrsBargain: [[], []],                         // once per fight at 1 Health - no Barrier
  v_hallowedGround: [['mastery:thorns'], []],         // Holy damage in place of the Barrier, lower of Holy / Thorns
  v_pureWinter: [['barrier', 'freeze'], []],          // while Barrier: + vs chilled / frozen
  v_judgment: [['barrier'], []],                      // while Barrier: Thorns reflect +60%
};
const GAME_SCHOOL = { burn: 'fire' };
function addVariant(effectId, baseEffectId, school) {
  const b = EFFECTS[baseEffectId];
  if (!b || EFFECTS[effectId]) return;
  const own = VARIANT_SYN[effectId];
  EFFECTS[effectId] = E(GAME_SCHOOL[school] || school || b.school, own ? own[0] : b.needs, own ? own[1] : b.gives);
}

// stats: list of stat ids on the build (one entry per affix line);
// effects: effect ids (items and the pet's carried item).
// opts.perfect: the items are of 99%+ quality (Fate); opts.hunt: the Hunt boss.
function analyze(stats, effects, opts) {
  const lines = {};
  for (const s of stats) lines[s] = (lines[s] || 0) + 1;
  const provided = new Set();
  if (opts && opts.perfect) provided.add('perfect');
  // Hunt: the boss hits for about 1, you stay at full Health (Sanguine).
  if (opts && opts.hunt) provided.add('sanguine');
  const schoolLines = {};
  for (const [school, def] of Object.entries(SCHOOLS)) {
    const n = lines[def.stat] || 0;
    schoolLines[school] = n;
    if (n >= MASTERY_LINES_FOR_STATUS) def.gives.forEach((x) => provided.add(x));
    if (n >= SECOND_MASTERY_LINES) provided.add('mastery:' + school);
  }
  for (const [stat, status] of Object.entries(RATING_GIVES)) if ((lines[stat] || 0) >= RATING_LINES_FOR_STATUS) provided.add(status);
  // Effects provide statuses too; a provider's own needs are not checked
  // here (a chain only counts if it ends in a real source).
  for (const id of effects) info(id).gives.forEach((x) => provided.add(x));
  const out = effects.map((id) => {
    const def = info(id);
    const missing = def.needs.filter((x) => !needMet(x, provided)).map(needLabel);
    return { id, school: def.school, needs: def.needs, missing, dead: missing.length > 0 };
  });
  const top = Object.entries(schoolLines).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const mainSchools = top.slice(0, 2).map(([s]) => s);
  // Effects of a school the build barely invests in (fewer than 2 lines) -
  // not those that need nothing (Blood Rush, Consecration, Briarskin,
  // Living Fire, Lay on Hands...: top builds splash them in from other
  // schools for their heal / Barrier, and the search used to swap them out).
  const offSchool = out.filter((e) => e.school && (schoolLines[e.school] || 0) < 2 && !(SPLASH && !e.needs.length)).map((e) => e.id);
  return { schoolLines, mainSchools, provided: [...provided], effects: out, dead: out.filter((e) => e.dead).map((e) => e.id), offSchool };
}

// Stats a build with these effects wants (needs it cannot meet otherwise).
function wantedStats(effects, provided) {
  const have = new Set(provided);
  const want = new Set();
  for (const id of effects) for (const n of info(id).needs) { const st = !needMet(n, have) && needStat(n); if (st) want.add(st); }
  return [...want];
}

module.exports = { EFFECTS, SCHOOLS, SCHOOL_OF_STAT, info, analyze, wantedStats, NEED_STAT, addVariant, VARIANT_SYN, needMet, needLabel, needStat };
