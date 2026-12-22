'use strict';
// Build search for the optimizer.
//
// A build is a compact "genome" (see worker.js materialize):
//   { depth, q, slots: { <JB slot>: spec }, pet: { speciesId, rarity, level, carry } }
//   spec = { t: templateId, rf: [index, statId] | null }  Legendary / Mythic (rf = reforged affix)
//        | { e: [statId x4] }                              Epic with chosen affixes
// The search is a small genetic algorithm: each generation keeps the best
// builds (re-tested with more fights so luck does not decide), breeds the
// rest from them slot by slot and mutates one or two things (an item, a
// reforge, an Epic affix, the Mythic, the pet or what it carries).
// Game rules kept: one Mythic, Legendaries by slot, Epic affixes from the
// slot's pool, reforge only to stats the item does not have (never the
// guaranteed Health line), no Legendary / Mythic effect twice (pet carry
// counts), and in a lineup no effect and no identity school shared between kits.

const synergy = require('./synergy');
const { Tuner, defaultScorer, crn, depthWeights } = require('./tune');
const { steadyDamage } = require('./hunt');
const SLOTS = ['helm', 'shield', 'chest', 'bracers', 'gloves', 'ring1', 'ring2', 'amulet', 'waist', 'legs', 'boots', 'trinket1', 'trinket2', 'mainhand', 'offhand'];
const MASTERIES = ['frostMastery', 'burnMastery', 'poisonMastery', 'lightningMastery', 'bleedMastery', 'shadowMastery', 'holyMastery', 'executeMastery', 'thornsMastery', 'vampireMastery'];
const POWERS = ['spellPower', 'attackPower'];
const ONE_PER_BUILD = new Set(['cursed', 'capstone']); // (Legendary variant families a build may wear once)
// Dungeon roles (Space.role, set per kit by the Dungeons search): FRONT
// takes nearly every hit (6-24x its Health a chamber, party26 at level
// 26), MID and BACK only boss hits that their Armor / Block / Dodge /
// Resist do not touch (a value scan: those lines worth exactly 0 there).
// tank: those lines and Life Steal wanted; dps: they are never picked and
// are the first lines a reforge takes away.
const DEFENSIVE = ['armor', 'blockRating', 'dodgeRating', 'elementalResistRating'];
// (tank: Resist too - a top party's tank has 75%, worth +15 points of
// clears at level 34 in a value scan)
const ROLE_WANT = { tank: ['health', 'armor', 'lifeStealRating', 'blockRating'].concat((process.env.OPT_DG || '').split(',').includes('boost') ? ['elementalResistRating'] : []), dps: [] };
const ROLE_AVOID = { tank: [], dps: DEFENSIVE };
// Arena core: what top players fill the lines their school does not need
// with - Resist Rating and Block Rating on nearly every Epic (120,000 each),
// Health. A top VAMPIRE EXECUTE kit: 85% Resist, 35% Block; the search's own
// builds of that school, whose free lines were drawn at random (Armor,
// other schools' Masteries, the other power stat), had 0-48% Resist and
// won 7-27% against it after 3,000 fights. Free Epic lines and themed
// reforges now lean to these (not in Hunt, and the Dungeons damage kits
// avoid them as before). OPT_SEARCH=nocore: off.
const CORE = (process.env.OPT_SEARCH || '').split(',').includes('nocore') ? [] : ['elementalResistRating', 'blockRating', 'health'];
const OTHER_POWER = { attackPower: 'spellPower', spellPower: 'attackPower' };
// Mastery lines of schools outside a build's archetype it may carry, on
// items worn for an effect that needs nothing (top kits: 1-2).
const ARCH_SPLASH = 2;
// Two-school archetypes of top kits (Arena and Dungeons): the second school
// sets up or multiplies the first - VAMPIRE 16 + EXECUTE 2 lines (Overkill
// kills from 45% Health), LIGHTNING 14 + SHADOW 6 (Veilwalk / Aftermath:
// +75% damage after a Stun), FIRE 14 + FROST 2 (Deep Freeze, Frozen Wall),
// SHADOW 9 + FROST 6 (Shatter on Frozen, Ambush), THORNS 7 + VAMPIRE 4,
// LIGHTNING 15 + BLEED 3. 1 = a pair seen in a top kit (both ways).
// Off by default (OPT_SEARCH=combo: on): builds searched from scratch
// against a top lineup (8 a side, 8,000 fights each) won 16.3% with it,
// 17.1% without - noise either way (one school: 1-47% run to run).
// A core without Resist against a kit dealing mostly physical damage
// (Health, Dodge, Block). Off: built against the top VAMPIRE it won 0%,
// 0%, 14% and 0% where the usual core won 16%, 14%, 17% and 60% - Resist
// is wasted there, but Dodge and Block lines searched from scratch were
// worse still. OPT_SEARCH=physcore: on.
const PHYS_CORE = (process.env.OPT_SEARCH || '').split(',').includes('physcore');
const COMBO_ON = (process.env.OPT_SEARCH || '').split(',').includes('combo');
const COMBO = (() => {
  const pairs = [['vampire', 'execute'], ['lightning', 'shadow'], ['fire', 'frost'], ['shadow', 'frost'], ['thorns', 'vampire'], ['lightning', 'bleed']];
  const t = {};
  for (const [a, b] of pairs) { (t[a] = t[a] || {})[b] = 1; (t[b] = t[b] || {})[a] = 1; }
  return t;
})();
// Identity school (as the lineup rule names it) -> its Mastery stat.
const SCHOOL_STAT = { fire: 'burnMastery', frost: 'frostMastery', poison: 'poisonMastery', lightning: 'lightningMastery', bleed: 'bleedMastery', shadow: 'shadowMastery', holy: 'holyMastery', vampire: 'vampireMastery', thorns: 'thornsMastery', execute: 'executeMastery' };

class Space {
  constructor(rules, opts) {
    this.r = rules;
    this.o = opts;
    this.jbToGame = Object.fromEntries(Object.entries(rules.jbSlot).map(([g, j]) => [j, g]));
    this.tpl = Object.fromEntries(rules.templates.map((t) => [t.id, t]));
    rules.templates.forEach((t) => { if (t.variant) synergy.addVariant(t.effectId, t.baseEffectId, t.variantSchool); });
    const groupOf = (gameSlot) => gameSlot.replace(/[12]$/, '');
    // (Legendary variants off, the default while not on Live: only the
    // base Legendaries)
    const variants = opts.variants === undefined ? rules.variantsLive : opts.variants;
    // (noVariants: variant ids the player turned off - Legendary variants box)
    const noVar = new Set(opts.noVariants || []);
    const legOk = (t) => t.rarity === 'legendary' && (variants || !t.variant) && !(t.variant && noVar.has(t.effectId));
    // Schools to avoid (the player's choice): no Legendary / Mythic / carried
    // item with an effect of theirs, no Mastery of theirs on an Epic or a
    // reforge, no theme around them (a slot with nothing else keeps them).
    this.excluded = (opts.excludeSchools || []).filter((x) => SCHOOL_STAT[x] && x !== opts.mainSchool);
    this.exclStats = new Set(this.excluded.map((x) => SCHOOL_STAT[x]));
    const keep = (ids) => { const k = ids.filter((id) => !this.avoided(id)); return k.length ? k : ids; };
    this.legBySlot = {};
    // (every Legendary of a slot, schools to avoid included: the last way
    // out when a slot's allowed ones are all taken - see repair)
    this.legAllBySlot = {};
    for (const s of SLOTS) {
      const g = groupOf(this.jbToGame[s]);
      this.legAllBySlot[s] = rules.templates.filter((t) => legOk(t) && groupOf(t.slot) === g).map((t) => t.id);
      this.legBySlot[s] = keep(this.legAllBySlot[s]);
    }
    this.mythics = keep(rules.templates.filter((t) => t.rarity === 'mythic').map((t) => t.id));
    // (no Cursed / Ancient / Fused carry: the game gives a pet none of them)
    const carryBlocked = new Set(rules.petCarryBlocked || ['cursed', 'ancient', 'fused']);
    this.carries = keep(rules.templates.filter((t) => legOk(t) && t.effectId && !(t.variant && carryBlocked.has(t.variant))).map((t) => t.id));
    this.pets = (opts.pets && opts.pets.length ? rules.pets.filter((p) => opts.pets.includes(p.id)) : rules.pets).map((p) => p.id);
    // (My pets: the species the player has, each at its highest rarity -
    // only those are tried, each at its own rarity; none listed: every
    // species at the Pet rarity above)
    this.owned = opts.petOwned && typeof opts.petOwned === 'object' ? opts.petOwned : null;
    if (this.owned && Object.keys(this.owned).length) {
      const mine = this.pets.filter((id) => this.owned[id]);
      this.pets = mine.length ? mine : rules.pets.map((p) => p.id).filter((id) => this.owned[id]);
    } else this.owned = null;
    // (Item Carry needs a level and a rarity: per species with My pets)
    this.carryOkFor = (id) => (opts.petLevel || 50) >= rules.carryUnlockLevel && rarityRank(this.petRarityOf(id)) >= rarityRank(rules.carryMinRarity);
    this.carryOk = this.pets.some((id) => this.carryOkFor(id));
    this.setBans([], []);
    // unlike: { kits: [[effect names of one of their kits]], max } - a
    // build may share at most `max` effects with any one of those kits
    // (repair turns the extra ones into other items). New builds only.
    this.unlike = null;
    if (opts.unlike && opts.unlike.kits && opts.unlike.kits.length) {
      const byName = {};
      rules.templates.forEach((t) => { if (t.effectId && t.effectName) byName[String(t.effectName).toUpperCase()] = t.effectId; });
      this.unlike = { max: Math.max(0, Math.floor(opts.unlike.max)), sets: opts.unlike.kits.map((k) => new Set(k.map((n) => byName[String(n).toUpperCase()]).filter(Boolean))) };
    }
    this.role = null;
    this.noArmor = !!opts.arena && !(process.env.OPT_SEARCH || '').split(',').includes('armor');
    // Slots the search fills: the Mythic slot only when Mythics are allowed.
    this.allowMythic = opts.allowMythic !== false;
    this.slotList = this.allowMythic ? SLOTS.concat(['mythic']) : SLOTS.slice();
    // Main school (Depth push option): every theme leads with its Mastery.
    this.mainSchool = opts.mainSchool && synergy.SCHOOLS[opts.mainSchool] ? opts.mainSchool : null;
    this.mainStat = this.mainSchool ? synergy.SCHOOLS[this.mainSchool].stat : null;
    // Archetype (Arena): a main school and an optional second one, as top
    // kits are built - VAMPIRE 16 + EXECUTE 2 Mastery lines, LIGHTNING 14 +
    // SHADOW 6, FIRE 14 + FROST 2. The build keeps to them (conform, in
    // repair): every Mastery line of those two schools, every effect of
    // them or of no school; another school's item only for an effect that
    // needs nothing (a heal / Barrier splash - Lay on Hands, Consecration,
    // Briarskin in top kits) and at most ARCH_SPLASH lines of its Mastery.
    // Searched without it, kits drifted to 6-9 schools (6/5/3/3/2/2 lines)
    // with half their effects off their schools.
    this.arch = null;
    if (opts.archetype) this.setArchetype(opts.archetype);
  }
  // archetype: [main school, second school or null]
  setArchetype(a) {
    if (!a || !a[0] || !synergy.SCHOOLS[a[0]]) { this.arch = null; return; }
    const sc = [a[0]].concat(a[1] && a[1] !== a[0] && synergy.SCHOOLS[a[1]] ? [a[1]] : []);
    this.arch = { schools: sc, stats: sc.map((x) => synergy.SCHOOLS[x].stat) };
  }
  archName() { return this.arch ? this.arch.schools.map((x) => x.toUpperCase()).join(' ') : ''; }
  // Whether a template fits the archetype; splash: how many Mastery lines
  // of other schools it brings (allowed when its effect needs nothing).
  // provided: the statuses the build has (an off-school effect whose
  // needs it meets is a splash too - top LIGHTNING SHADOW's Spike Mantle,
  // Block from its rating lines).
  archFit(id, provided) {
    const t = this.tpl[id];
    if (!this.arch || !t) return { ok: true, off: 0 };
    const off = t.fixed.filter((a) => MASTERIES.includes(a.stat) && !this.arch.stats.includes(a.stat)).length;
    const fx = t.effectId ? synergy.info(t.effectId) : null;
    const fxOk = !fx || !fx.school || this.arch.schools.includes(fx.school);
    if (fxOk && !off) return { ok: true, off: 0 };
    // (another school's effect: a splash if it needs nothing or the build meets its needs)
    if (fx && fx.school && !this.arch.schools.includes(fx.school) && fx.needs.length && !(provided && fx.needs.every((n) => synergy.needMet(n, provided)))) return { ok: false, off };
    return { ok: true, off, splash: true };
  }
  // Brings a genome to its archetype: items of other schools (beyond the
  // splash allowance) replaced by themed ones, other schools' Mastery on
  // Epics and reforges turned into the archetype's, the carry kept to it.
  conform(g) {
    if (!this.arch || !g || g.jb) return g;
    const th = { m: this.arch.stats.slice(), power: this.themeOf(g, true).power };
    th.want = synergy.wantedStats(this.effects(g), this.analyze(g).provided);
    let splash = 0;
    // (what the build provides without its off-archetype items: those
    // cannot count on each other)
    const prov = new Set(synergy.analyze(this.statLines(g), this.effects(g).filter((e) => { const d = synergy.info(e); return !d.school || this.arch.schools.includes(d.school); }), { perfect: (g.q != null ? g.q : this.o.quality) >= 99, hunt: !!this.o.hunt }).provided);
    for (const s of this.slotList) {
      const spec = g.slots[s];
      if (!spec) continue;
      if (spec.e) {
        const pool = this.pool(s);
        spec.e = spec.e.map((x) => {
          if (!MASTERIES.includes(x) || this.arch.stats.includes(x)) return x;
          const y = this.arch.stats.concat([th.power, 'criticalRating'], this.core()).find((o) => pool.includes(o) && !spec.e.includes(o) && !this.bannedStats.has(o));
          return y || x;
        });
        continue;
      }
      if (!spec.t) continue;
      const f = this.archFit(spec.t, prov);
      if (!f.ok || (f.off && splash + f.off > ARCH_SPLASH)) {
        let rep = null;
        for (let i = 0; i < 8 && !rep; i++) { const c = this.themedSpec(s, th); const cf = c.t ? this.archFit(c.t, prov) : { ok: true, off: 0 }; if (cf.ok && !cf.off) rep = c; }
        g.slots[s] = rep || (this.o.allowEpic && s !== 'mythic' ? this.themedEpic(s, th) : g.slots[s]);
        continue;
      }
      splash += f.off;
      if (spec.rf && MASTERIES.includes(spec.rf[1]) && !this.arch.stats.includes(spec.rf[1])) {
        const r = this.themedReforge(this.tpl[spec.t], s, th);
        spec.rf = r && !(MASTERIES.includes(r[1]) && !this.arch.stats.includes(r[1])) ? r : null;
      }
    }
    if (g.pet && g.pet.carry) {
      const fx = synergy.info(this.tpl[g.pet.carry].effectId);
      if (fx.school && !this.arch.schools.includes(fx.school) && fx.needs.length && !fx.needs.every((n) => synergy.needMet(n, prov))) {
        const ok = this.carries.filter((x) => { const e = synergy.info(this.tpl[x].effectId); return this.free(x) && (!e.school || this.arch.schools.includes(e.school)); });
        g.pet.carry = ok.length ? this.pickTemplate(ok, th) : null;
      }
    }
    return g;
  }
  // Effects and schools taken by earlier lineup kits: new items and themes
  // avoid them from the start instead of being repaired at random later.
  setBans(effects, schools) {
    this.bannedEffects = new Set(effects || []);
    this.bannedStats = new Set((schools || []).map((x) => SCHOOL_STAT[x]).filter(Boolean).concat([...(this.exclStats || [])]));
  }
  // A template whose effect belongs to a school to avoid.
  avoided(id) {
    if (!this.excluded || !this.excluded.length) return false;
    const t = this.tpl[id], e = t && t.effectId;
    return !!e && this.excluded.includes(synergy.info(e).school);
  }
  roleWant() { return (ROLE_WANT[this.role] || []).concat(this.counterWant || []); }
  // A lineup's counter plan (scoutLineup): its effects drawn more often,
  // its stat lines wanted on Epics and reforges.
  setCounter(plan) {
    this.effectBoost = plan && plan.effectBoost ? plan.effectBoost : null;
    this.counterWant = plan && plan.want ? plan.want : [];
  }
  roleAvoid() { return ROLE_AVOID[this.role] || []; }
  // The same space led by one school (an idea incubated on its own):
  // the same options, role and counter plan, its themes led by that
  // school and its builds kept to it (optimizeBuild's main-school rule).
  withSchool(sc) {
    const s = new Space(this.r, Object.assign({}, this.o, { mainSchool: sc }));
    s.role = this.role;
    s.coreOver = this.coreOver;
    s.effectBoost = this.effectBoost;
    s.counterWant = this.counterWant;
    s.arch = this.arch;
    return s;
  }
  free(id) { const e = this.tpl[id].effectId; return !e || !this.bannedEffects.has(e); }
  rnd(a) { return a[Math.floor(Math.random() * a.length)]; }
  // ---- themes: a build around one or two schools ----
  // A random start mixes every school and wins nothing, so most starting
  // builds take their items around one or two Masteries and a power stat.
  randomTheme() {
    if (this.arch) {
      const want = [];
      for (const sc of this.arch.schools) for (const n of (synergy.SCHOOLS[sc].plan || [])) if (synergy.NEED_STAT[n] && !want.includes(synergy.NEED_STAT[n])) want.push(synergy.NEED_STAT[n]);
      return { m: this.arch.stats.slice(), power: this.rnd(POWERS), want };
    }
    const ok = MASTERIES.filter((x) => !this.bannedStats.has(x));
    const pool = ok.length ? ok : MASTERIES;
    const m = [this.mainStat || this.rnd(pool)];
    // The second school: most top kits have one, picked for a combo with
    // the first (COMBO), so 3 in 4 new builds get one, a combo partner 4x
    // as likely as any other school. (Default: 40%, any school.)
    if (COMBO_ON && pool.length > 1) {
      if (Math.random() < 0.75) {
        const main = synergy.SCHOOL_OF_STAT[m[0]], rest = pool.filter((x) => x !== m[0]);
        const w = rest.map((x) => 1 + 3 * ((COMBO[main] || {})[synergy.SCHOOL_OF_STAT[x]] || 0));
        let r = Math.random() * w.reduce((a, b) => a + b, 0), i = 0;
        while (i < rest.length - 1 && (r -= w[i]) > 0) i++;
        m.push(rest[i]);
      }
    } else if (Math.random() < 0.4 && pool.length > 1) m.push(this.rnd(pool.filter((x) => x !== m[0])));
    // A school whose effects need what its build sets up (Holy, Thorns:
    // block, then Barrier) takes the rating lines for it from the start.
    const want = [];
    for (const x of m) for (const n of (synergy.SCHOOLS[synergy.SCHOOL_OF_STAT[x]].plan || [])) if (synergy.NEED_STAT[n] && !want.includes(synergy.NEED_STAT[n])) want.push(synergy.NEED_STAT[n]);
    return { m, power: this.rnd(POWERS), want };
  }
  // The theme a build already has: its two most common Masteries and power stat.
  themeOf(g, raw) {
    if (this.arch && !raw) {
      const th0 = this.themeOf(g, true);
      const a = this.analyze(g);
      return { m: this.arch.stats.slice(), power: th0.power, want: synergy.wantedStats(this.effects(g), a.provided), provided: a.provided };
    }
    const count = {};
    const add = (id) => { count[id] = (count[id] || 0) + 1; };
    for (const spec of Object.values(g.slots)) {
      if (!spec) continue;
      if (spec.e) spec.e.forEach(add);
      else if (spec.t) this.statsOf(spec).forEach(add);
    }
    const m = MASTERIES.filter((x) => count[x] && !this.bannedStats.has(x)).sort((a, b) => count[b] - count[a]).slice(0, 2);
    const power = (count.attackPower || 0) > (count.spellPower || 0) ? 'attackPower' : 'spellPower';
    const a = this.analyze(g);
    if (this.mainStat && m[0] !== this.mainStat) { m.splice(m.indexOf(this.mainStat) >= 0 ? m.indexOf(this.mainStat) : m.length, 1); m.unshift(this.mainStat); m.length = Math.min(m.length, 2); }
    const th = m.length ? { m, power } : this.randomTheme();
    th.want = synergy.wantedStats(this.effects(g), a.provided);
    th.provided = a.provided;
    return th;
  }
  // Affix stats of a genome (one entry per line) and its effect mechanics.
  statLines(g) {
    const out = [];
    for (const spec of Object.values(g.slots)) {
      if (!spec) continue;
      if (spec.e) out.push(...spec.e);
      else if (spec.t) out.push(...this.statsOf(spec));
    }
    return out;
  }
  analyze(g) { return synergy.analyze(this.statLines(g), this.effects(g), { perfect: (g.q != null ? g.q : this.o.quality) >= 99, hunt: !!this.o.hunt }); }
  // Statuses a theme can count on: its schools' procs, crit (easy to get
  // from ratings), and whatever the build's effects already provide.
  themeProvides(th) {
    const out = new Set(['crit']);
    if ((this.o.quality || 100) >= 99) out.add('perfect');
    if (this.o.hunt) out.add('sanguine');
    // (a theme school's Mastery too - a Fused variant scaled by it)
    for (const m of th.m) { const sc = synergy.SCHOOL_OF_STAT[m]; if (sc) { synergy.SCHOOLS[sc].gives.concat(synergy.SCHOOLS[sc].plan || []).forEach((x) => out.add(x)); out.add('mastery:' + sc); } }
    (th.provided || []).forEach((x) => out.add(x));
    return out;
  }
  // Weighted pick: items with the theme's Mastery and an effect of its
  // schools first; an effect whose needs the theme cannot meet rarely.
  pickTemplate(ids, th) {
    if (!ids.length) return null;
    const schools = th.m.map((m) => synergy.SCHOOL_OF_STAT[m]).filter(Boolean);
    const prov = this.themeProvides(th);
    const w = ids.map((id) => {
      const t = this.tpl[id];
      if (t.fixed.some((a) => this.bannedStats.has(a.stat))) return 0.05;
      const fx = synergy.info(t.effectId);
      let x = 1;
      // Real builds put 11-12 Mastery lines into their main school.
      // (an archetype: its main school leads, the second is a splash -
      // top kits 16/2, 14/6, 14/2)
      if (this.arch && this.arch.stats.length > 1) { if (t.fixed.some((a) => a.stat === this.arch.stats[0])) x += 6; else if (t.fixed.some((a) => a.stat === this.arch.stats[1])) x += 1.5; }
      else if (t.fixed.some((a) => th.m.includes(a.stat))) x += 6;
      if (fx.school && schools.includes(fx.school)) x += 4;
      else if (fx.school) x *= 0.2;
      if (fx.needs.some((n) => !synergy.needMet(n, prov))) x *= 0.1;
      if (this.effectBoost && t.effectId && this.effectBoost[t.effectId]) x *= this.effectBoost[t.effectId];
      return x;
    });
    let r = Math.random() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < ids.length; i++) { r -= w[i]; if (r <= 0) return ids[i]; }
    return ids[ids.length - 1];
  }
  statsOf(spec) {
    const t = this.tpl[spec.t];
    return t.fixed.map((a, i) => (spec.rf && spec.rf[0] === i ? spec.rf[1] : a.stat));
  }
  themedSpec(jbSlot, th) {
    // Fits the theme and carries no Mastery of a school taken by another kit.
    const fits = (id) => this.tpl[id].fixed.some((a) => th.m.includes(a.stat)) && !this.tpl[id].fixed.some((a) => this.bannedStats.has(a.stat));
    if (jbSlot === 'mythic') {
      const all = this.mythics.filter((x) => this.free(x));
      const id = this.pickTemplate(all.length ? all : this.mythics, th);
      return { t: id, rf: this.o.allowReforge && Math.random() < this.rfShare(0.3) ? this.themedReforge(this.tpl[id], 'mythic', th) : null };
    }
    const legs = this.legBySlot[jbSlot].filter((x) => this.free(x));
    const ok = legs.filter(fits);
    if (this.o.allowEpic && (!legs.length || Math.random() < (ok.length ? 0.15 : 0.5))) return this.themedEpic(jbSlot, th);
    const id = this.pickTemplate(legs.length ? legs : this.legBySlot[jbSlot], th);
    return { t: id, rf: this.o.allowReforge && Math.random() < this.rfShare(0.4) ? this.themedReforge(this.tpl[id], jbSlot, th) : null };
  }
  // Reforge toward the theme: a missing theme Mastery or power stat if the
  // slot allows it, else any stat.
  // (the Arena core: none in Hunt, where only damage counts)
  // (and not in Depth push: monsters are not top players - core: false)
  // coreOver: the core against what the opponent deals (a counter built
  // against one kit) - Resist does nothing against Attack damage.
  core() { return this.o.hunt || this.o.core === false ? [] : (CORE.length && this.coreOver ? this.coreOver : CORE).filter((x) => !this.roleAvoid().includes(x)); }
  themedReforge(t, jbSlot, th) {
    const o = this.reforgeOptions(t, jbSlot);
    if (!o.idx.length || !o.stats.length) return null;
    const avoid = this.roleAvoid(), rw = this.roleWant().concat(this.core());
    const want = o.stats.filter((x) => (th.m.includes(x) || x === th.power || (th.want || []).includes(x) || rw.includes(x)) && !avoid.includes(x));
    const okStats = o.stats.filter((x) => !this.bannedStats.has(x) && !avoid.includes(x));
    const stat = want.length && Math.random() < 0.7 ? this.rnd(want) : this.rnd(okStats.length ? okStats : o.stats);
    // (dps: a defensive line goes first)
    const dead = o.idx.filter((i) => avoid.includes(t.fixed[i].stat));
    const keep = o.idx.filter((i) => !th.m.includes(t.fixed[i].stat) && t.fixed[i].stat !== th.power && !(th.want || []).includes(t.fixed[i].stat) && !rw.includes(t.fixed[i].stat));
    return [this.rnd(dead.length ? dead : keep.length ? keep : o.idx), stat];
  }
  themedEpic(jbSlot, th) {
    const pool = this.pool(jbSlot).slice();
    const out = [];
    const avoid = this.roleAvoid();
    for (const want of th.m.concat([th.power], th.want || [], this.roleWant())) if (pool.includes(want) && !out.includes(want) && !avoid.includes(want) && Math.random() < (this.arch && this.arch.stats.length > 1 && want === this.arch.stats[1] ? 0.35 : 0.85)) out.push(want);
    // (free lines: mostly the Arena core, never the other power stat)
    const n = this.r.affixCount.epic || 4;
    for (const c of shuffleArr(this.core())) if (out.length < n && pool.includes(c) && !out.includes(c) && Math.random() < 0.8) out.push(c);
    const rest = pool.filter((x) => !out.includes(x) && !this.bannedStats.has(x) && !avoid.includes(x) && !(CORE.length && x === OTHER_POWER[th.power]));
    while (out.length < (this.r.affixCount.epic || 4) && rest.length) out.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
    return { e: out.slice(0, this.r.affixCount.epic || 4) };
  }
  // The same build with its dead lines - Masteries of a school that is not
  // one of its two main ones and that none of its effects belong to - on
  // Epics and reforges turned into its main Mastery, power, Crit, Crit
  // Damage or Attack Speed. Defensive lines stay: stripping them all made
  // the build faster but it lost 6 fights in 10 at depth 225000, so those
  // are left to the fights (tuning). cleanForDamage keeps it if not worse.
  // broad: every Mastery outside the build's two main schools counts as
  // dead, even of a school one of its effects belongs to (a line or two of
  // Holy in a Shadow build barely moves a Holy effect).
  damageVariant(g, broad) {
    const th = this.themeOf(g);
    const other = th.power === 'spellPower' ? 'attackPower' : 'spellPower';
    const order = [th.m[0], th.power, 'criticalRating', 'critDamage', 'attackSpeedRating', th.m[1], other].filter(Boolean);
    const used = new Set(this.effects(g).map((id) => synergy.info(id).school).filter(Boolean));
    // (a Dungeons dps kit: its defensive lines too - Space.role)
    const avoid = this.roleAvoid();
    const dead = (x) => avoid.includes(x) || (MASTERIES.includes(x) && !th.m.includes(x) && (broad || !used.has(synergy.SCHOOL_OF_STAT[x])));
    const c = clone(g);
    let changed = 0;
    for (const s of this.slotList) {
      const spec = c.slots[s];
      if (!spec) continue;
      if (spec.e) {
        const pool = this.pool(s);
        for (let i = 0; i < spec.e.length; i++) {
          if (!dead(spec.e[i])) continue;
          const y = order.find((o) => pool.includes(o) && !spec.e.includes(o) && !this.bannedStats.has(o));
          if (y) { spec.e[i] = y; changed++; }
        }
      } else if (spec.t && this.o.allowReforge) {
        const t = this.tpl[spec.t];
        const o = this.reforgeOptions(t, s);
        const stats = this.statsOf(spec);
        const pick = order.find((x) => o.stats.includes(x) && !stats.includes(x) && !this.bannedStats.has(x));
        if (!pick) continue;
        if (spec.rf && dead(spec.rf[1])) { spec.rf = [spec.rf[0], pick]; changed++; }
        else if (!spec.rf) {
          const i = o.idx.find((k) => dead(t.fixed[k].stat));
          if (i != null) { spec.rf = [i, pick]; changed++; }
        }
      }
    }
    return changed ? c : null;
  }
  // Chosen lines (reforges, Epic affixes) that are a Mastery outside the
  // build's two main schools: they rarely add anything, so the search
  // breaks near-ties against them (fitness) instead of letting them drift in.
  minorLines(g) {
    const th = this.themeOf(g);
    let n = 0;
    for (const spec of Object.values(g.slots)) {
      if (!spec) continue;
      const chosen = spec.e ? spec.e : spec.rf ? [spec.rf[1]] : [];
      for (const x of chosen) if (MASTERIES.includes(x) && !th.m.includes(x)) n++;
    }
    return n;
  }
  // Stats a reforge / Epic affix should go for: the main Masteries, power,
  // Crit, Crit Damage, Attack Speed and what the effects need.
  wantedStats(g) {
    const th = this.themeOf(g);
    return th.m.concat([th.power, 'criticalRating', 'critDamage', 'attackSpeedRating'], th.want || [], this.core());
  }
  // Forged (Season 2, the Forged box): every normal Legendary of the
  // build drops Forged - 95%+ Quality, effect +15% (worker.js materialize).
  stamp(g) {
    if (g && !g.jb) { if (this.o.forged) g.forged = true; else delete g.forged; }
    this.fixPet(g);
    return g;
  }
  petRarityOf(id) { return (this.owned && this.owned[id]) || this.o.petRarity || 'mythic'; }
  // The pet's rarity is its species' (My pets); a pet too low to carry drops its item.
  fixPet(g) {
    if (!g || g.jb || !g.pet || !g.pet.speciesId) return g;
    g.pet.rarity = this.petRarityOf(g.pet.speciesId);
    g.pet.level = this.o.petLevel || 50;
    if (g.pet.carry && !this.carryOkFor(g.pet.speciesId)) g.pet.carry = null;
    return g;
  }
  themed(th) {
    th = th || this.randomTheme();
    const g = { depth: this.o.depth, q: this.o.quality, slots: {}, pet: this.randomPet() };
    for (const s of SLOTS) g.slots[s] = this.themedSpec(s, th);
    if (this.allowMythic) g.slots.mythic = this.themedSpec('mythic', th);
    return this.stamp(g);
  }
  // A Just Build kit ({ slots: {slot: item}, pet }) as a genome, at this
  // search's depth / quality, so the search can start from the opponent's
  // own build (a mirror wins about half: something to improve on).
  fromJb(kit) {
    const statByName = {};
    for (const [id, name] of Object.entries(this.r.affixName)) statByName[name.toLowerCase()] = id;
    const byName = {};
    for (const t of this.r.templates) byName[t.name.toLowerCase()] = t;
    const g = { depth: this.o.depth, q: this.o.quality, slots: {}, pet: this.randomPet() };
    for (const s of this.slotList) {
      const it = (kit.slots || {})[s];
      let spec = null;
      if (it) {
        const t = byName[String(it.name || '').toLowerCase()];
        const stats = (it.affixes || []).map((a) => statByName[String(a).toLowerCase()]).filter(Boolean);
        if (t && (s === 'mythic' ? t.rarity === 'mythic' : this.legBySlot[s].includes(t.id))) {
          const missing = t.fixed.findIndex((a) => !stats.includes(a.stat));
          const extra = stats.find((x) => !t.fixed.some((a) => a.stat === x) && x !== 'health');
          spec = { t: t.id, rf: missing >= 0 && extra && this.o.allowReforge ? [missing, extra] : null };
        } else if (s !== 'mythic' && String(it.rarity || '').toLowerCase() === 'epic' && this.o.allowEpic) {
          const gameSlot = this.jbToGame[s];
          let e = stats.slice();
          if (this.r.armorHealthSlots.includes(gameSlot) && e[0] === 'health') e = e.slice(1);
          const pool = this.pool(s);
          e = e.filter((x) => pool.includes(x)).slice(0, this.r.affixCount.epic || 4);
          if (e.length === (this.r.affixCount.epic || 4)) spec = { e };
        }
      }
      g.slots[s] = spec || this.randomSpec(s);
    }
    if (g.pet && kit.pet && kit.pet.speciesId && this.pets.includes(kit.pet.speciesId)) {
      g.pet.speciesId = kit.pet.speciesId;
      const c = kit.pet.carryItem && byName[String(kit.pet.carryItem.name || '').toLowerCase()];
      if (this.carryOk && c && this.carries.includes(c.id)) g.pet.carry = c.id;
    }
    return this.stamp(g);
  }
  // (Arena: never Armor - it does nothing there. 4 Resist lines of a kit
  // turned into Armor, Defense 81,000 -> 210,600: the same 300 fights won
  // and lost, fight for fight. OPT_SEARCH=armor: allowed again.)
  pool(jbSlot) { const p = this.r.statsBySlot[this.jbToGame[jbSlot]] || []; return (this.exclStats && this.exclStats.size) || this.noArmor ? p.filter((x) => !(this.exclStats && this.exclStats.has(x)) && !(this.noArmor && x === 'armor')) : p; }
  // Stats a reforge may pick for a template item on this slot.
  reforgeOptions(t, jbSlot) {
    const gameSlot = jbSlot === 'mythic' ? t.slot : this.jbToGame[jbSlot];
    const have = new Set(t.fixed.map((a) => a.stat));
    if (this.r.armorHealthSlots.includes(gameSlot)) have.add('health');
    const pool = this.r.statsBySlot[gameSlot] || [];
    const idx = t.fixed.map((a, i) => i).filter((i) => !(t.fixed[i].stat === 'health' && this.r.armorHealthSlots.includes(gameSlot)));
    return { idx, stats: pool.filter((s) => !have.has(s) && !(this.exclStats && this.exclStats.has(s)) && !(this.noArmor && s === 'armor')) };
  }
  // How often a new item comes reforged (More reforges: about twice as
  // often, so the search tries reforged lines on most items).
  rfShare(p) { return this.o.moreReforge ? Math.min(0.85, p * 2.2) : p; }
  randomReforge(t, jbSlot) {
    const o = this.reforgeOptions(t, jbSlot);
    if (!o.idx.length || !o.stats.length) return null;
    const ok = o.stats.filter((x) => !this.roleAvoid().includes(x));
    return [this.rnd(o.idx), this.rnd(ok.length ? ok : o.stats)];
  }
  randomEpic(jbSlot) {
    const pool = this.pool(jbSlot).filter((x) => !this.roleAvoid().includes(x));
    const out = [];
    while (out.length < (this.r.affixCount.epic || 4) && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    return { e: out };
  }
  randomSpec(jbSlot) {
    if (jbSlot === 'mythic') {
      const myth = this.mythics.filter((x) => this.free(x));
      const id = this.rnd(myth.length ? myth : this.mythics);
      return { t: id, rf: this.o.allowReforge && Math.random() < this.rfShare(0.25) ? this.randomReforge(this.tpl[id], 'mythic') : null };
    }
    const legs = this.legBySlot[jbSlot].filter((x) => this.free(x));
    if (this.o.allowEpic && (!legs.length || Math.random() < (this.o.epicShare ?? 0.2))) return this.randomEpic(jbSlot);
    // (Only Legendary and every free one taken: any Legendary of the slot)
    const id = this.rnd(legs.length ? legs : this.legBySlot[jbSlot]);
    return { t: id, rf: this.o.allowReforge && Math.random() < this.rfShare(0.3) ? this.randomReforge(this.tpl[id], jbSlot) : null };
  }
  randomPet() {
    if (!this.o.usePet) return null;
    const id = this.rnd(this.pets);
    return { speciesId: id, rarity: this.petRarityOf(id), level: this.o.petLevel || 50, carry: this.carryOkFor(id) ? this.rnd(this.carries) : null };
  }
  random() {
    const g = { depth: this.o.depth, q: this.o.quality, slots: {}, pet: this.randomPet() };
    for (const s of SLOTS) g.slots[s] = this.randomSpec(s);
    if (this.allowMythic) g.slots.mythic = this.randomSpec('mythic');
    return this.stamp(g);
  }
  effects(g) {
    const out = [];
    for (const spec of Object.values(g.slots)) if (spec && spec.t && this.tpl[spec.t].effectId) out.push(this.tpl[spec.t].effectId);
    if (g.pet && g.pet.carry && this.tpl[g.pet.carry].effectId) out.push(this.tpl[g.pet.carry].effectId);
    return out;
  }
  // No effect twice (and none of `banned`, e.g. used by other lineup kits),
  // and one Cursed and one Capstone Legendary at most (the game's
  // wouldExceedCursedLimit; "Only one Capstone item can be equipped").
  repair(g, banned) {
    this.stamp(g);
    if (this.arch) this.conform(g);
    for (let tries = 0; tries < 60; tries++) {
      const seen = new Set(banned || []);
      let fixed = true;
      const cursed = new Set();
      for (const s of this.slotList) {
        const spec = g.slots[s];
        const t = spec && spec.t ? this.tpl[spec.t] : null;
        const eff = t ? t.effectId : null;
        if (!eff) continue;
        if (seen.has(eff) || cursed.has(t.variant) || (tries < 40 && this.avoided(spec.t))) { g.slots[s] = this.uniqueSpec(s, this.themeOf(g), seen, cursed, tries >= 40); fixed = false; break; }
        seen.add(eff);
        if (ONE_PER_BUILD.has(t.variant)) cursed.add(t.variant);
      }
      if (fixed && g.pet && g.pet.carry) {
        const eff = this.tpl[g.pet.carry].effectId;
        if (seen.has(eff) || (tries < 40 && this.avoided(g.pet.carry))) {
          // (one whose effect the build does not have yet; none: no carry)
          const unseen = (x) => this.free(x) && !seen.has(this.tpl[x].effectId);
          const free = this.carries.filter(unseen);
          g.pet.carry = free.length ? this.rnd(free) : tries >= 40 ? null : this.rnd(this.carries.filter((x) => this.free(x)).length ? this.carries.filter((x) => this.free(x)) : this.carries);
          fixed = false;
        }
      }
      if (fixed && this.unlike) {
        for (const set of this.unlike.sets) {
          const hits = this.slotList.filter((s) => { const sp = g.slots[s]; return sp && sp.t && set.has(this.tpl[sp.t].effectId); });
          const petHit = !!(g.pet && g.pet.carry && set.has(this.tpl[g.pet.carry].effectId));
          if (hits.length + (petHit ? 1 : 0) <= this.unlike.max) continue;
          const pick = petHit && Math.random() < 1 / (hits.length + 1) ? 'pet' : this.rnd(hits.length ? hits : ['pet']);
          if (pick === 'pet') { const free = this.carries.filter((x) => this.free(x) && !set.has(this.tpl[x].effectId)); g.pet.carry = free.length ? this.rnd(free) : null; }
          else if (pick === 'mythic') { const free = this.mythics.filter((x) => this.free(x) && !set.has(this.tpl[x].effectId)); if (free.length) g.slots.mythic = { t: this.rnd(free), rf: null }; else delete g.slots.mythic; }
          else {
            const free = (this.legBySlot[pick] || []).filter((x) => this.free(x) && !set.has(this.tpl[x].effectId));
            g.slots[pick] = this.o.allowEpic && (!free.length || Math.random() < 0.5) ? this.themedEpic(pick, this.themeOf(g)) : free.length ? { t: this.rnd(free), rf: null } : g.slots[pick];
          }
          fixed = false; break;
        }
      }
      if (fixed) return g;
    }
    return g;
  }
  // A new item for slot s whose effect the build does not have yet (seen)
  // and no second Cursed / Capstone one (cursed: the families already worn). Its theme's pick first; when the slot's
  // allowed Legendaries are all taken (one school kept and Epics off: the
  // two Rings or Trinkets have a single one between them), another
  // allowed one, then an Epic if allowed, then one of a school to avoid -
  // never the same effect twice, which the game does not allow. late: past
  // the tries that keep avoided schools out.
  uniqueSpec(s, th, seen, cursed, late) {
    const ok = (sp) => { const t = sp && sp.t ? this.tpl[sp.t] : null; return !t || !t.effectId || (!seen.has(t.effectId) && !(cursed && cursed.has && cursed.has(t.variant)) && (late || !this.avoided(sp.t))); };
    for (let i = 0; i < 6; i++) { const sp = this.themedSpec(s, th); if (ok(sp)) return sp; }
    const fresh = (ids) => ids.filter((x) => this.free(x) && ok({ t: x }));
    if (s === 'mythic') { const m = fresh(this.mythics); return m.length ? { t: this.pickTemplate(m, th), rf: null } : this.themedSpec(s, th); }
    const legs = fresh(this.legBySlot[s] || []);
    if (legs.length) return { t: this.pickTemplate(legs, th), rf: null };
    if (this.o.allowEpic) return this.themedEpic(s, th);
    const any = (this.legAllBySlot[s] || []).filter((x) => this.free(x) && !seen.has(this.tpl[x].effectId) && !(cursed && cursed.has && cursed.has(this.tpl[x].variant)));
    return any.length ? { t: this.pickTemplate(any, th), rf: null } : this.themedEpic(s, th);
  }
  mutate(g) {
    const c = clone(g);
    const op = Math.random();
    let s = this.rnd(this.slotList);
    // Often go for an item whose effect does nothing here (needs unmet) or
    // belongs to a school the build barely has.
    if (Math.random() < 0.35) {
      const a = this.analyze(c);
      const bad = new Set(a.dead.concat(a.offSchool));
      const slots = this.slotList.filter((x) => c.slots[x] && c.slots[x].t && bad.has(this.tpl[c.slots[x].t].effectId));
      if (slots.length) { s = this.rnd(slots); c.slots[s] = this.themedSpec(s, this.themeOf(c)); return this.stamp(c); }
    }
    const spec = c.slots[s];
    if (op < 0.35 || !spec) c.slots[s] = this.arch || Math.random() < 0.7 ? this.themedSpec(s, this.themeOf(c)) : this.randomSpec(s);
    else if (op < (this.o.moreReforge ? 0.65 : 0.55) && spec.t && this.o.allowReforge) {
      // Mostly toward the build's own stats; now and then anything (a
      // defensive line can be what a matchup needs).
      const r = Math.random();
      spec.rf = r < (this.o.moreReforge ? 0.05 : 0.2) ? null : r < 0.8 ? this.themedReforge(this.tpl[spec.t], s, this.themeOf(c)) : this.randomReforge(this.tpl[spec.t], s);
    } else if (op < 0.75 && spec.e) {
      const avoid = this.roleAvoid();
      const pool = this.pool(s).filter((x) => !spec.e.includes(x) && !avoid.includes(x));
      const want = this.wantedStats(c).concat(this.roleWant()).filter((x) => pool.includes(x));
      // (dps: a defensive affix is the one replaced)
      const dead = spec.e.map((x, i) => (avoid.includes(x) ? i : -1)).filter((i) => i >= 0);
      if (pool.length) spec.e[dead.length ? this.rnd(dead) : Math.floor(Math.random() * spec.e.length)] = want.length && Math.random() < 0.7 ? this.rnd(want) : this.rnd(pool);
    } else if (op < 0.85 && this.allowMythic) c.slots.mythic = this.arch || Math.random() < 0.7 ? this.themedSpec('mythic', this.themeOf(c)) : this.randomSpec('mythic');
    else if (c.pet) {
      if (Math.random() < 0.5 || !this.carryOk) c.pet.speciesId = this.rnd(this.pets);
      else c.pet.carry = this.arch ? this.pickTemplate(this.carries.filter((x) => this.free(x)), this.themeOf(c)) || this.rnd(this.carries) : this.rnd(this.carries);
    } else c.slots[s] = this.arch ? this.themedSpec(s, this.themeOf(c)) : this.randomSpec(s);
    return this.stamp(c);
  }
  cross(a, b) {
    const c = clone(a);
    for (const s of Object.keys(c.slots)) if (Math.random() < 0.5) c.slots[s] = clone(b.slots[s]);
    if (Math.random() < 0.5) c.pet = clone(b.pet);
    return this.stamp(c);
  }
}

// Lines that do nothing are turned into ones that do: a chosen line (an
// Epic affix, a reforge) of a stat at its cap - Block 35%, Crit 50%, Crit
// Damage 300%, Dodge 15%, Attack Speed 50%, Life Steal 8%, Resist 90% - is
// replaced by a stat the build wants, as long as the capped stat stays
// where it was (the engine's own stats, no fight). The caps are not written
// here: a line is wasted when the stat reads the same without it, so Fate
// (lines of 99%+ items count x1.5: Block capped by 3 lines, not 5) is
// covered too. The search drew lines at random and could not tell a sixth
// Crit line from a useful one in noisy fights. OPT_SEARCH=notrim: off.
const TRIM = !(process.env.OPT_SEARCH || '').split(',').includes('notrim');
const CAPPED = { blockRating: 'blockChance', criticalRating: 'critChance', critDamage: 'critDamage', dodgeRating: 'dodgeChance', attackSpeedRating: 'attackSpeed', lifeStealRating: 'lifeSteal', elementalResistRating: 'elementalResist' };
async function trimWasted(pool, space, g) {
  if (!TRIM) return g;
  const stats = async (x) => (await pool.run({ op: 'stats', genome: x, pvp: true })).stats;
  let cur;
  try { cur = await stats(g); } catch (e) { return g; }
  const want = () => space.wantedStats(g).filter((x) => !CAPPED[x]).concat(['health']);
  for (const [stat, key] of Object.entries(CAPPED)) {
    // (lines of this stat the search chose: Epic affixes and reforged lines)
    const spots = [];
    for (const [s, spec] of Object.entries(g.slots)) {
      if (!spec) continue;
      if (spec.e) spec.e.forEach((x, i) => { if (x === stat) spots.push({ s, i }); });
      else if (spec.rf && spec.rf[1] === stat) spots.push({ s, rf: true });
    }
    for (let n = 0; n < 4 && spots.length; n++) {
      const sp = spots.pop(), spec = g.slots[sp.s];
      let options;
      if (sp.rf) options = space.reforgeOptions(space.tpl[spec.t], sp.s).stats;
      else options = space.pool(sp.s).filter((x) => !spec.e.includes(x));
      const pick = want().filter((x) => options.includes(x) && !space.bannedStats.has(x));
      if (!pick.length) continue;
      const old = sp.rf ? spec.rf[1] : spec.e[sp.i], to = space.rnd(pick);
      if (sp.rf) spec.rf[1] = to; else spec.e[sp.i] = to;
      let st;
      try { st = await stats(g); } catch (e) { st = null; }
      if (st && st[key] >= cur[key] - 1e-9) cur = st;
      else { if (sp.rf) spec.rf[1] = old; else spec.e[sp.i] = old; break; }
    }
  }
  return g;
}
function rarityRank(r) { return { common: 0, rare: 1, epic: 2, legendary: 3, mythic: 4 }[String(r).toLowerCase()] ?? 0; }
function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
function shuffleArr(a) { return a.map((x) => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map((p) => p[1]); }
const keyOf = (g) => JSON.stringify(g);

// Score with a small prior so 3/3 lucky wins do not beat 70/100. The prior
// is the win rate of all builds tried so far (p0), not 1/2: with 1/2 a
// build that wins everything scored 1 - 1/(n+2), so the leader, re-tested
// every generation, kept rising with its fight count alone and no new
// build (4-8 fights) could ever pass it - the search froze.
// Depth push weights (the Damage and Survivability sliders, 0..1):
// score = win rate + 0.3 x survivability x Health left - 0.1 x damage x
// rounds per kill. Damage 0.5 = 0.05 per round: speed leads once the build
// wins; Health left then only breaks ties (it had favoured Stun locks that
// keep you at full Health over builds that kill sooner). A lost fight
// counts as LOSS_ROUNDS so losing quickly is never rewarded. PvP keeps
// win rate + 0.15 x margin.
const LOSS_ROUNDS = 30;
// Kill time of the won fights: fractional (winFrac, see depthBatch) when
// the fights report it, whole rounds otherwise.
function avgRoundsOf(st) { return st && st.n ? ((st.winFrac != null ? st.winFrac : st.winRounds) + (st.n - st.wins) * LOSS_ROUNDS) / st.n : LOSS_ROUNDS; }
function marginWeight(p) { return 0.15 + 0.35 * Math.max(0, Math.min(1, (p - 0.85) / 0.15)); }
// Hunt damage of a build's fights: the mean, or (target.steady, Highest
// damage per round) the round-by-round median (hunt.js steadyDamage) -
// worked out once per number of fights.
const steadyMemo = new WeakMap();
function huntDamageOf(st, target) {
  if (!target || !target.steady || !st.rounds || !st.rounds.length) return st.n ? st.margin / st.n : 0;
  const m = steadyMemo.get(st);
  if (m && m.len === st.rounds.length) return m.v;
  const v = steadyDamage(st.rounds);
  steadyMemo.set(st, { len: st.rounds.length, v });
  return v;
}

function scoreOf(st, target, p0) {
  if (!st || !st.n) return -1;
  const p = (st.wins + 2 * (p0 == null ? 0.5 : p0)) / (st.n + 2);
  // Dungeons: full clears first, then progress through the chambers (margin,
  // see worker dungeonRun) so a party that clears nothing yet still ranks.
  if (target && target.kind === 'dungeon') return p + 0.5 * (st.margin / st.n);
  // Raid Wars: kills at the boss level tried, then rounds, party Health
  // and how far a loss got (worker raidWar margin, 0..1.75 a fight).
  // (one damage / healer build: its own output a round, on a log scale -
  // 0.01 = 1% more; worker raidWar solo)
  if (target && target.kind === 'raidwar' && (target.solo === 'dps' || target.solo === 'heal')) return Math.log(Math.max(1, st.margin / st.n));
  if (target && target.kind === 'raidwar') return p + 0.3 * (st.margin / st.n);
  // Hunt (catalog items): damage only; on a log scale, 0.01 = 1% more.
  if (target && target.kind === 'hunt') return Math.log(Math.max(1, huntDamageOf(st, target)));
  // PvP: near the ceiling (85%+ wins) every build looks the same, so the
  // Health margin weighs more (0.15 -> 0.5 at 100%): a build that wins
  // with Health to spare holds up better against other builds.
  if (!target || target.kind !== 'depth') return p + marginWeight(p) * (st.margin / st.n);
  const w = depthWeights(target);
  return p + 0.3 * w.s * (st.margin / st.n) - 0.1 * w.d * avgRoundsOf(st) - actionsPenalty(st, target);
}
// Depth, Fewer actions a round (target.wActions 0..1): the log lines a
// round of the build's fights - its attacks, the hits and every effect
// that triggers - cost 0.02 each at full weight, so 5 fewer a round are
// worth as much as 10% more wins. Winning still comes first.
function actionsPenalty(st, target) {
  const wa = target && +target.wActions || 0;
  const r = st.roundsAll != null ? st.roundsAll : st.rounds;
  return wa > 0 && r > 0 && st.lines > 0 ? 0.02 * wa * (st.lines / r) : 0;
}

class Evaluator {
  // target: { kind: 'pvp' } (opponents = [{ slots, pet }]) or
  //         { kind: 'depth', depth, fast, maxRounds } (one Depth fight
  //         "opponent"; with maxRounds only kills within it count as wins).
  constructor(pool, opponents, target) {
    this.pool = pool;
    this.target = target || { kind: 'pvp' };
    this.opponents = this.target.kind === 'depth' ? [{ depth: this.target.depth }] : (this.target.kind === 'dungeon' || this.target.kind === 'hunt' || this.target.kind === 'raidwar') ? [{}] : opponents;
    this.stats = new Map(); // key -> [{ n, wins, margin } per opponent]
    this.tot = this.opponents.map(() => ({ n: 0, wins: 0 })); // all builds, per opponent (the prior)
    // Depth push: fight k of every build uses seed seedBase + k (common
    // random numbers), so two builds are compared on the same fights; for
    // small changes this about halves the noise of the difference
    // (measured at depth 225000). Not in PvP: there the fights drift apart.
    // (Tried in Lineup kit reruns, 5 runs each: 65.3% series with common
    // seeds against 66.9% without - the search fits the seed set.)
    this.crn = this.target.kind === 'depth' || this.target.kind === 'dungeon' || this.target.kind === 'hunt' || this.target.kind === 'raidwar';
    this.seedBase = this.crn ? (this.target.seedBase != null ? this.target.seedBase : Math.floor(Math.random() * 1e9)) : null;
    this.fights = 0;
  }
  get(key) { return this.stats.get(key); }
  score(key) {
    const per = this.stats.get(key);
    if (!per) return -1;
    return per.reduce((s, st, i) => s + scoreOf(st, this.target, this.tot[i].n ? this.tot[i].wins / this.tot[i].n : 0.5), 0) / per.length;
  }
  winRate(key) {
    const per = this.stats.get(key);
    if (!per) return 0;
    return per.reduce((s, st) => s + (st.n ? st.wins / st.n : 0), 0) / per.length;
  }
  fightsOf(key) { const per = this.stats.get(key); return per ? per[0].n : 0; }
  // Depth push: average rounds of the won fights (null if none won).
  winRoundsOf(key) {
    const st = (this.stats.get(key) || [])[0];
    return st && st.wins ? st.winRounds / st.wins : null;
  }
  // Adds n fights against every opponent for each genome.
  async add(genomes, n) {
    const jobs = [];
    const pendingN = new Map(); // fights already queued per build in this call (their seeds are taken)
    for (const g of genomes) {
      const key = keyOf(g);
      if (!this.stats.has(key)) this.stats.set(key, this.opponents.map(() => (this.target.kind === 'depth' ? { n: 0, wins: 0, margin: 0, winRounds: 0, winFrac: 0 } : { n: 0, wins: 0, margin: 0, winRounds: 0 })));
      const per = this.stats.get(key);
      this.opponents.forEach((opp, i) => {
        const s0 = this.seedBase + per[i].n + (pendingN.get(key) || 0);
        const t = this.target;
        // Dungeons: the genome is kit t.k of the party, the other kits fixed.
        const msg = t.kind === 'depth' ? { op: 'depth', genome: g, depth: opp.depth, depths: t.depths, maxRounds: t.maxRounds, custom: t.custom || null, scenarios: t.scenarios || null, n, seed0: s0 }
          : t.kind === 'hunt' ? { op: 'huntGenome', genome: g, n, seed0: s0, poisonMult: t.poisonMult, burnMult: t.burnMult, perRound: !!t.steady }
          : t.kind === 'raidwar' ? { op: t.op || 'raidWar', team: t.team.map((x, j) => (j === t.k ? g : x)), bosses: t.bosses, plus: t.plus, perks: t.perks, maxRounds: t.maxRounds, tankFocus: !!t.tankFocus, solo: t.solo || null, soloSlot: t.k, n, seed0: s0 }
          : t.kind === 'dungeon' ? { op: 'dungeonRun', dungeonId: t.dungeonId, kits: t.party.kits.map((x, j) => (j === t.k ? g : x)), runes: t.party.runes, runeLevel: t.runeLevel, runeLevels: t.runeLevels, level: t.level, n, seed0: s0 }
          : this.crn ? { op: 'eval', genome: g, opponent: opp, n, seed0: s0 + i * 7919 } : { op: 'eval', genome: g, opponent: opp, n };
        if (this.crn) pendingN.set(key, (pendingN.get(key) || 0) + n);
        jobs.push(this.pool.run(msg).then((r) => {
          per[i].n += r.n; per[i].wins += r.wins; per[i].margin += r.margin; per[i].winRounds += r.winRounds || 0; per[i].lines = (per[i].lines || 0) + (r.lines || 0); per[i].roundsAll = (per[i].roundsAll || 0) + (typeof r.rounds === 'number' ? r.rounds : 0); if (per[i].winFrac != null) per[i].winFrac += r.winFrac != null ? r.winFrac : (r.winRounds || 0); this.fights += r.n;
          this.tot[i].n += r.n; this.tot[i].wins += r.wins;
          // (Highest damage per round: each run's rounds, whole numbers)
          // (an Arena fight's rounds is a number - the total - not a list)
          if (Array.isArray(r.rounds)) { const rr = per[i].rounds || (per[i].rounds = []); for (const x of r.rounds) rr.push(x.map(Math.round)); }
        }));
      });
    }
    await Promise.all(jobs);
  }
}

// One build against one or more opponent builds.
// seeds: Just Build kits to start from (the opponent's own kits by default).
// seedGenomes: genomes to start from (each also with a few small variants).
// scoreFn(perOpponentStats): replaces the plain win-rate score (the lineup
// polish scores a kit by the series win chance of the whole lineup).
// state / stateRef: an exact resume. stateRef.get() returns the search as
// it is now (population, the fights of every build measured, counters,
// seeds); a later call with state = that picks up from the same generation.
async function optimizeBuild({ pool, space, opponents, budget, bannedEffects, bannedSchools, onProgress, shouldStop, label, target, seeds, seedGenomes, scoreFn, state, stateRef }) {
  const ev = new Evaluator(pool, opponents, target);
  // N0: first fights of a new build; N1: more for those in the top half
  // (racing: clearly weak builds stop early); NE: re-tests of the leaders.
  // Benchmarked (1v1 vs a tuned kit, 2000 fights, 6-12 runs each, win %
  // of the result over 400 fights): restarts 94-96 vs 80 without them;
  // racing about even; effect lift no better (94.3 with, 95.5 without),
  // so it is off. OPT_SEARCH=norace,norestart,lift switches them.
  const X = (process.env.OPT_SEARCH || '').split(',');
  const RACE = !X.includes('norace'), LIFT = X.includes('lift'), RESTART = !X.includes('norestart');
  // Leaders are re-tested up to ELITE_MAX fights: 64 at 7,700 fights or
  // less, then more with the budget (800 at 96,000+) so a long run can
  // tell apart builds 1-2% apart (64 fights is about ±6%).
  const ELITE_MAX = Math.round(Math.min(800, Math.max(64, budget / 120)));
  // (OPT_N0 / OPT_N1: first fights of a new build and the racing extra -
  // for tests of the sample size)
  const P = 20, E = 4, N0 = Number(process.env.OPT_N0) || (RACE ? 4 : 8), N1 = process.env.OPT_N1 != null ? Number(process.env.OPT_N1) : RACE ? 4 : 0, NE = Math.max(8, Math.round(ELITE_MAX / 24));
  space.setBans(bannedEffects, bannedSchools);
  // An Arena build of a known school can start slot by slot (constructBuild)
  // on half the fights, the search going on from that build. Off: three
  // runs a school at 54,000 fights against the three top Arena kits gave
  // 68% / 38% / 58% (Vampire / Lightning / Fire) with it and 74% / 48% /
  // 49% without - no gain, and runs of one kind differ by 20 points.
  // OPT_SEARCH=construct: on.
  let constructed = null;
  if (X.includes('construct') && !target && !state && space.o.arena && space.mainStat && opponents && opponents.length && opponents.every((o) => o && o.slots)
    && budget * 0.5 >= constructCost(space, space.mainStat, opponents.length, 10, 40)) {
    try {
      const c = await constructBuild({ pool, space, opponents, budget: Math.floor(budget * 0.5), sweeps: 2, banned: bannedEffects, shouldStop, onProgress, label });
      constructed = c.genome;
      budget = Math.max(0, budget - c.fights);
    } catch (e) { /* the search starts as before */ }
  }
  // (only the effect lift starts from nothing: a lineup's counter plan
  // set its own effect weights, which this used to wipe at the first search)
  if (LIFT) space.effectBoost = {};
  // Every build evaluated so far, for the effect lift below.
  const seenGenomes = new Map();
  // Effects that show up in better builds are drawn more often: lift = mean
  // score of the builds with the effect - mean of all, as a weight.
  const updateLift = () => {
    const rows = [];
    for (const [k, g] of seenGenomes) { const f = fitness(g); if (f > -1 && ev.fightsOf(k) >= N0) rows.push([space.effects(g), f]); }
    if (rows.length < 30) return;
    const m = rows.reduce((a, r) => a + r[1], 0) / rows.length;
    const acc = {};
    for (const [effs, f] of rows) for (const e of effs) { (acc[e] = acc[e] || [0, 0]); acc[e][0] += f; acc[e][1]++; }
    const boost = {};
    for (const [e, [sum, n]] of Object.entries(acc)) if (n >= 4) boost[e] = Math.exp(Math.max(-1.5, Math.min(1.5, 8 * (sum / n - m))));
    space.effectBoost = boost;
  };
  let bestEver = -Infinity, stale = 0;
  const schoolsBad = new Map();
  // A build breaks the rules if it uses a school taken by another kit, or
  // (main school set) its top identity school is another one.
  const main = space.mainSchool;
  const checkSchools = async (gs) => {
    if ((!bannedSchools || !bannedSchools.length) && !main) return;
    await Promise.all(gs.map(async (g) => {
      const k = keyOf(g);
      if (schoolsBad.has(k)) return;
      const sc = await pool.run({ op: 'schools', genome: g });
      schoolsBad.set(k, sc.some((x) => (bannedSchools || []).includes(x)) || (main && sc[0] !== main));
    }));
  };
  // Small penalty per effect whose needs the build does not meet: the
  // fights decide, this only breaks near-ties toward builds that make sense.
  const deadCache = new Map();
  // (dead effects 0.02 each; chosen Mastery lines outside the two main
  // schools 0.004 each - see Space.minorLines)
  const deadOf = (g) => { const k = keyOf(g); if (!deadCache.has(k)) deadCache.set(k, 0.02 * space.analyze(g).dead.length + 0.004 * space.minorLines(g)); return deadCache.get(k); };
  const fitness = (g) => {
    if (schoolsBad.get(keyOf(g))) return -1;
    let f;
    if (!scoreFn) f = ev.score(keyOf(g));
    else { const per = ev.get(keyOf(g)); f = per ? scoreFn(per) : -1; }
    return f < 0 ? f : f - deadOf(g);
  };
  // Start: the opponent's own build(s), builds around one or two schools,
  // a few fully random ones.
  let pop = [];
  for (const g0 of state ? [] : seedGenomes || []) {
    // The start itself is repaired too: a lineup kit searched again must
    // not keep an effect another kit has taken since (a rerun used to keep
    // Fate / Arcane Echo... in two kits this way).
    const g = space.repair(clone(g0), bannedEffects);
    pop.push(g);
    for (let i = 0; i < 5; i++) pop.push(space.repair(space.mutate(g), bannedEffects));
  }
  for (const opp of state ? [] : (seeds || (seedGenomes ? [] : opponents) || []).slice(0, 3)) {
    if (!opp || !opp.slots) continue;
    try { pop.push(space.repair(space.fromJb(opp), bannedEffects)); } catch (e) { /* not convertible */ }
  }
  if (!state && constructed) pop.push(clone(constructed));
  while (!state && pop.length < P - 3) pop.push(space.repair(space.themed(), bannedEffects));
  while (!state && pop.length < P) pop.push(space.repair(space.random(), bannedEffects));
  let gen = 0;
  let best = null;
  if (state) {
    pop = state.pop.map(clone);
    gen = state.gen;
    bestEver = state.bestEver == null ? -Infinity : state.bestEver;
    stale = state.stale;
    ev.stats = new Map(state.stats);
    ev.tot = state.tot;
    ev.fights = state.fights;
    if (state.seedBase != null) ev.seedBase = state.seedBase;
  }
  if (stateRef) {
    // The builds worth keeping: the population and those with the most
    // fights (2,000 at most - the rest are cheap to meet again).
    stateRef.get = () => {
      const keep = new Set(pop.map(keyOf));
      // (Highest damage per round keeps every run's rounds: 200 builds)
      const rows = [...ev.stats].filter(([k, per]) => keep.has(k) || per[0].n >= N0 + N1).sort((a, b) => b[1][0].n - a[1][0].n).slice(0, target && target.steady ? 200 : 2000);
      for (const k of keep) if (ev.stats.has(k) && !rows.some((r) => r[0] === k)) rows.push([k, ev.stats.get(k)]);
      return { pop: pop.map(clone), gen, bestEver: Number.isFinite(bestEver) ? bestEver : null, stale, stats: rows, tot: ev.tot, fights: ev.fights, seedBase: ev.seedBase, budget };
    };
  }
  while (true) {
    gen++;
    await checkSchools(pop);
    const fresh = pop.filter((g) => !ev.get(keyOf(g)) && !schoolsBad.get(keyOf(g)));
    if (LIFT) fresh.forEach((g) => seenGenomes.set(keyOf(g), g));
    await ev.add(fresh, N0);
    pop.sort((a, b) => fitness(b) - fitness(a));
    // Racing: the new builds in the top half get their next fights.
    const half = new Set(pop.slice(0, Math.ceil(P / 2)).map(keyOf));
    if (N1) await ev.add(fresh.filter((g) => half.has(keyOf(g))), N1);
    pop.sort((a, b) => fitness(b) - fitness(a));
    // Re-test the leaders so a lucky streak does not stay on top (up to
    // ELITE_MAX fights each; past that more fights only cost budget).
    const elites = pop.slice(0, E).filter((g) => !schoolsBad.get(keyOf(g)) && ev.fightsOf(keyOf(g)) < ELITE_MAX);
    await ev.add(elites, NE);
    pop.sort((a, b) => fitness(b) - fitness(a));
    best = pop[0];
    const bst = (ev.get(keyOf(best)) || [])[0];
    if (onProgress) onProgress({ label, gen, fights: ev.fights, budget, best, damage: target && target.kind === 'hunt' && bst && bst.n ? huntDamageOf(bst, target) : undefined, winRate: ev.winRate(keyOf(best)), n: ev.fightsOf(keyOf(best)), rounds: ev.winRoundsOf(keyOf(best)), series: scoreFn && scoreFn.series && ev.get(keyOf(best)) ? scoreFn.series(ev.get(keyOf(best))) : undefined });
    // Stops on the fight budget (the generation cap is only a safety net).
    if (ev.fights >= budget || gen >= 100000 || (shouldStop && shouldStop())) break;
    if (LIFT && gen % 3 === 0) updateLift();
    // Long runs (up to 10,000,000 fights) try a few hundred thousand builds:
    // past 40,000 known builds, forget the ones with few fights that are
    // not in the population (a re-tried one just gets fought again).
    if (ev.stats.size > 40000) {
      const keep = new Set(pop.map(keyOf));
      for (const [k, per] of ev.stats) if (!keep.has(k) && per[0].n < 24) ev.stats.delete(k);
      deadCache.clear(); schoolsBad.forEach((v, k) => { if (!keep.has(k)) schoolsBad.delete(k); });
    }
    // Restart: 12 generations without a real gain -> the weaker half of the
    // next population is new builds around other schools.
    const bf = fitness(best);
    if (bf > bestEver + 0.01) { bestEver = bf; stale = 0; } else stale++;
    const restart = RESTART && stale >= 12;
    if (restart) stale = 0;
    const next = pop.slice(0, E).map(clone);
    if (restart) while (next.length < P / 2) next.push(space.repair(space.themed(), bannedEffects));
    const pick = () => { const a = space.rnd(pop.slice(0, 10)), b = space.rnd(pop.slice(0, 10)); return fitness(a) >= fitness(b) ? a : b; };
    const seen = new Set(next.map(keyOf));
    let guard = 0;
    while (next.length < P && guard++ < 400) {
      let child = Math.random() < 0.6 ? space.cross(pick(), pick()) : clone(pick());
      child = space.mutate(child);
      if (Math.random() < 0.4) child = space.mutate(child);
      space.repair(child, bannedEffects);
      const k = keyOf(child);
      if (seen.has(k)) continue;
      seen.add(k);
      next.push(child);
    }
    // (the new builds: lines at a cap turned into useful ones)
    if (space.o.trim) await Promise.all(next.slice(E).map((g) => trimWasted(pool, space, g)));
    pop = next;
  }
  // Final: the top three with many more fights, then the best of them.
  // The leaders of all builds seen with enough fights join them: a strong
  // build pushed out of the population by a lucky streak of another one
  // (noise) gets its final check too.
  const seenEnough = Math.max(N0 + N1, Math.floor(ELITE_MAX / 2));
  const hall = [];
  for (const [k, per] of ev.stats) if (per[0].n >= seenEnough) hall.push(JSON.parse(k));
  await checkSchools(hall);
  const inPop = new Set(pop.map(keyOf));
  const extra = hall.filter((g) => !inPop.has(keyOf(g)) && !schoolsBad.get(keyOf(g))).sort((a, b) => fitness(b) - fitness(a)).slice(0, 2);
  let top = pop.filter((g) => !schoolsBad.get(keyOf(g))).slice(0, 3).concat(extra);
  // (every one shares a school another kit has: the best of them still gets
  // its final check - a lineup's polish replaces such a kit)
  if (!top.length) top = pop.slice().sort((a, b) => fitness(b) - fitness(a)).slice(0, 1);
  // (Dungeons: a run is a whole crypt, so fewer.)
  const finalN = Math.max(0, (target && target.kind === 'dungeon' ? 16 : Math.max(60, Math.min(400, Math.round(budget / 250)))) - Math.min(...top.map((g) => ev.fightsOf(keyOf(g)))));
  if (finalN > 0 && !(shouldStop && shouldStop() === 'hard')) await ev.add(top, finalN);
  // Most wins; for "as fast as possible" the full score (wins, then rounds).
  if ((target && ((target.kind === 'depth' && depthWeights(target).d > 0) || target.kind === 'hunt' || target.kind === 'dungeon' || target.kind === 'raidwar')) || scoreFn) top.sort((a, b) => fitness(b) - fitness(a));
  else {
    // Most wins; within a point, the bigger Health margin.
    const mg = (g) => { const per = ev.get(keyOf(g)) || []; return per.reduce((s, x) => s + (x.n ? x.margin / x.n : 0), 0) / (per.length || 1); };
    top.sort((a, b) => { const d = ev.winRate(keyOf(b)) - ev.winRate(keyOf(a)); return Math.abs(d) > 0.01 ? d : mg(b) - mg(a); });
  }
  best = top[0] || best;
  const per = ev.get(keyOf(best)) || [];
  return { genome: best, per: ev.get(keyOf(best)) || [], winRate: ev.winRate(keyOf(best)), rounds: ev.winRoundsOf(keyOf(best)), perOpponent: per.map((st) => ({ n: st.n, wins: st.wins, winRate: st.n ? st.wins / st.n : 0 })), fights: ev.fights };
}

// A build from nothing, several starts: one search from nothing settles in
// the first good direction it finds (the same school at 60,000 fights gave
// 66% one run and 34% the next). Here `starts` short searches run side by
// side on `share` of the fights, each from its own random population; the
// two best go on together in one search on the rest. opts: optimizeBuild's
// (seedGenomes / seeds are used by the last search only).
async function multiStartBuild(opts, starts, share) {
  starts = starts || 4; share = share == null ? 0.4 : share;
  const budget = opts.budget || 0;
  const each = Math.floor(budget * share / starts);
  if (each < 1500) return optimizeBuild(opts);
  const runs = await Promise.all(Array.from({ length: starts }, (_, i) => optimizeBuild(Object.assign({}, opts, {
    budget: each, seeds: [], seedGenomes: [], state: null, stateRef: null, label: `${opts.label || 'Build'} · start ${i + 1} of ${starts}`
  }))));
  const used = runs.reduce((a, r) => a + (r.fights || 0), 0);
  if (opts.shouldStop && opts.shouldStop()) return runs.sort((a, b) => b.winRate - a.winRate)[0];
  const lead = runs.slice().sort((a, b) => b.winRate - a.winRate).slice(0, 2).map((r) => r.genome);
  const r = await optimizeBuild(Object.assign({}, opts, { budget: Math.max(1500, budget - used), seedGenomes: lead.concat(opts.seedGenomes || []) }));
  r.fights = (r.fights || 0) + used;
  r.starts = runs.map((x) => x.winRate);
  return r;
}

// Keeps space.damageVariant(genome) if it scores no worse on the same 200
// fights (within 0.015: one more lost fight in 200, or 0.3 round) - so a build that is as good
// carries no dead lines.
async function cleanForDamage({ pool, space, genome, target, n }) {
  // Two variants: every Mastery outside the two main schools (broad), and
  // only those of schools no effect uses (strict); the broader one that is
  // not worse wins.
  const vb = space.damageVariant(genome, true), vs = space.damageVariant(genome, false);
  const vars = [vb, vs && JSON.stringify(vs) !== JSON.stringify(vb) ? vs : null].filter(Boolean);
  if (!vars.length) return { genome, kept: false, fights: 0 };
  n = n || 200;
  const seed0 = Math.floor(Math.random() * 1e9);
  if (target.kind === 'hunt') {
    // Hunt: mean damage on the same seeds, kept if within 0.5%.
    const runs = await Promise.all([genome].concat(vars).map((g) => pool.run({ op: 'huntGenome', genome: g, n: Math.min(n, 48), seed0, poisonMult: target.poisonMult, burnMult: target.burnMult, perRound: !!target.steady })));
    const dmg = runs.map((r) => (target.steady ? steadyDamage(r.rounds) : r.total / r.n)), fights = runs.reduce((a, r) => a + r.n, 0);
    for (let i = 1; i < runs.length; i++) if (dmg[i] >= dmg[0] * 0.995) return { genome: vars[i - 1], kept: true, broad: i === 1 && vars[0] === vb, fights, damageBefore: dmg[0], damageAfter: dmg[i] };
    return { genome, kept: false, fights, damageBefore: dmg[0], damageAfter: dmg[1] };
  }
  const score = defaultScorer(target);
  const runs = await Promise.all([genome].concat(vars).map((g) => crn(pool, { genome: g }, target, n, seed0)));
  const per = runs[0].length;
  const sa = score(runs[0]);
  for (let i = 1; i < runs.length; i++) {
    if (score(runs[i]) >= sa - 0.015) return { genome: vars[i - 1], kept: true, broad: i === 1 && vars[0] === vb, fights: runs.length * n * per, before: runs[0][0], after: runs[i][0] };
  }
  return { genome, kept: false, fights: runs.length * n * per, before: runs[0][0], after: runs[1][0] };
}

// School sweep (Depth push without a Main school): a short search led by
// each school, then the full search from the best few. A free search
// tends to settle in the first school that wins (often Shadow: its Stun
// keeps the monster still) and never crosses to a faster one, because the
// builds in between - half one school, half another - are worse than both.
// makeSpace(school) gives a Space with that Main school (null: free).
// done: schools already searched (a resumed sweep) - kept, not run again.
async function optimizeBySchools({ pool, makeSpace, budget, target, onProgress, shouldStop, label, seeds, share, keep, onSchool, done }) {
  const schools = Object.keys(SCHOOL_STAT).filter((sc) => !(makeSpace.excluded || []).includes(sc));
  const per = Math.floor(budget * (share || 0.4) / schools.length);
  const found = (done || []).filter((x) => x && x.genome && schools.includes(x.school));
  let used = found.length * per;
  for (let i = 0; i < schools.length && !(shouldStop && shouldStop()); i++) {
    const sc = schools[i];
    if (found.some((x) => x.school === sc)) continue;
    const r = await optimizeBuild({ pool, space: makeSpace(sc), opponents: [], seeds: [], budget: per, shouldStop, target, label: `${label} · ${sc}`,
      onProgress: onProgress ? (p) => onProgress(Object.assign({}, p, { kit: i + 1, quiet: true })) : null });
    used += r.fights;
    const st = r.per[0];
    found.push({ school: sc, genome: r.genome, winRate: r.winRate, rounds: r.rounds, score: scoreOf(st, target, null) });
    if (onSchool) onSchool(found[found.length - 1]);
  }
  found.sort((a, b) => b.score - a.score);
  const best = found.slice(0, keep || 3);
  // (stopped before any school was done: the plain search below, which
  // stops after its first generation, gives the build to keep)
  if (shouldStop && shouldStop() && best.length) {
    const b = best[0];
    return { genome: b.genome, winRate: b.winRate, rounds: b.rounds, per: [], perOpponent: [], fights: used, schools: found };
  }
  const r = await optimizeBuild({ pool, space: makeSpace(null), opponents: [], seeds: seeds || [], seedGenomes: best.map((x) => x.genome), budget: Math.max(0, budget - used), shouldStop, target, label,
    onProgress: onProgress ? (p) => onProgress(Object.assign({}, p, { kit: schools.length + 1 })) : null });
  r.fights += used;
  r.schools = found;
  return r;
}

// ---- A build put together slot by slot (Arena) ----
// The top kits all have one shape: every item carries the school's Mastery
// and power stat, the other lines are defence, and a Legendary is there for
// its effect alone (an Epic has more stats: 48,000 a line against 40,000).
// So the lines are close to fixed and the real choice is which effects.
// This builds exactly that: every slot starts as an Epic of the template,
// then slot after slot each Epic variant and each Legendary of the slot
// (as it is, and with one line reforged into the template) is fought
// against the opponents; the best three are fought again on more fights
// and the winner stays. The Mythic, the pet's carry effect and the pet
// follow. Several sweeps: an effect is worth more once its partners are in.
// A Vampire kit from nothing won 42% / 95% / 68% against the three top
// Arena kits this way (168,000 fights) where the search from random builds
// won 38% / 61% / 4% - and no fight is spent on lines nobody would pick.
// The score is wins + half the health margin + rounds survived / 60: a
// template of Epics alone wins nothing against top kits and loses at full
// health of theirs, so only the rounds tell which first effect helps.
const CONSTRUCT_DEF = ['elementalResistRating', 'blockRating', 'health', 'dodgeRating'];
function constructCandidates(space, slot, M, POWER, usedFx) {
  const WANT = new Set([M, POWER, 'elementalResistRating', 'blockRating', 'health', 'lifeStealRating', 'attackSpeedRating', 'criticalRating', 'critDamage']);
  const leg = (id) => {
    const t = space.tpl[id], ro = space.o.allowReforge ? space.reforgeOptions(t, slot) : { idx: [], stats: [] }, out = [{ t: id, rf: null }];
    const dead = ro.idx.filter((i) => !WANT.has(t.fixed[i].stat)), has = new Set(t.fixed.map((a) => a.stat));
    const from = dead.length ? dead : ro.idx.filter((i) => t.fixed[i].stat !== M && t.fixed[i].stat !== POWER);
    if (from.length) for (const st of [M, 'elementalResistRating', 'attackSpeedRating', 'blockRating']) if (ro.stats.includes(st) && !space.bannedStats.has(st) && (st !== M || !has.has(M))) out.push({ t: id, rf: [from[0], st] });
    return out.slice(0, 4);
  };
  if (slot === 'mythic') return space.mythics.filter((id) => space.free(id) && !usedFx.has(space.tpl[id].effectId)).flatMap(leg);
  const out = [];
  if (space.o.allowEpic) {
    const p = space.pool(slot), base = [M, POWER].filter((x) => p.includes(x)), d = CONSTRUCT_DEF.filter((x) => p.includes(x));
    for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) out.push({ e: base.concat([d[i], d[j]]).slice(0, 4) });
    for (const x of ['lifeStealRating', 'attackSpeedRating', 'criticalRating', 'critDamage']) if (p.includes(x) && d.length) out.push({ e: base.concat([x, d[0]]).slice(0, 4) });
  }
  return out.concat((space.legBySlot[slot] || []).filter((id) => space.free(id) && !usedFx.has(space.tpl[id].effectId)).flatMap(leg));
}
// The power stat of a school: what most of its Legendaries carry.
function schoolPower(space, M) {
  let ap = 0, sp = 0;
  for (const t of Object.values(space.tpl)) if (t.fixed.some((a) => a.stat === M)) for (const a of t.fixed) { if (a.stat === 'attackPower') ap++; else if (a.stat === 'spellPower') sp++; }
  return ap > sp ? 'attackPower' : 'spellPower';
}
// The fights one sweep takes at n1 fights a candidate and n2 a re-check.
function constructCost(space, M, opps, n1, n2) {
  const POWER = schoolPower(space, M), none = new Set();
  let c = 0, steps = 0;
  for (const s of space.slotList) { c += constructCandidates(space, s, M, POWER, none).length; steps++; }
  if (space.o.usePet && space.carryOk) { c += space.carries.length; steps++; }
  if (space.o.usePet) { c += space.pets.length; steps++; }
  return (c * n1 + steps * 4 * n2) * opps;
}
async function constructBuild({ pool, space, opponents, budget, sweeps, start, banned, shouldStop, onProgress, onNote, label }) {
  const stop = () => !!(shouldStop && shouldStop());
  const M = space.mainStat || space.themeOf(start || space.themed()).m[0];
  const POWER = schoolPower(space, M);
  const opp = opponents.map((o) => ({ slots: o.slots, pet: o.pet || null }));
  sweeps = sweeps || 2;
  // (fights a candidate by the budget: 40 where it allows, never under 10)
  const unit = constructCost(space, M, opp.length, 1, 4) || 1;
  let n1 = Math.floor((budget || 0) / (sweeps * unit));
  if (n1 < 10 && sweeps > 1) { sweeps = 1; n1 = Math.floor((budget || 0) / unit); }
  n1 = Math.max(10, Math.min(40, n1));
  const n2 = Math.max(40, Math.min(150, n1 * 4));
  let fights = 0;
  const raw = async (g, n, seed0) => { const r = await Promise.all(opp.map((o) => pool.run({ op: 'eval', genome: g, opponent: o, n, seed0 }))); fights += n * opp.length; return r; };
  const val = (r) => r.reduce((a, x) => a + x.wins / x.n + 0.5 * (x.margin / x.n) + (x.rounds / x.n) / 60, 0) / r.length;
  const valid = (g) => { try { const h = clone(g); return JSON.stringify(space.repair(h, banned || [])) === JSON.stringify(g); } catch (e) { return false; } };
  let g = start ? clone(start) : space.repair(space.themed(), banned || []);
  if (!start && space.o.allowEpic) for (const s of space.slotList) if (s !== 'mythic') { const c = constructCandidates(space, s, M, POWER, new Set()).find((x) => x.e); if (c) g.slots[s] = c; }
  g = space.repair(g, banned || []);
  const steps = space.slotList.filter((s) => s !== 'mythic').concat(space.slotList.includes('mythic') ? ['mythic'] : [], space.o.usePet && space.carryOk ? ['pet carry'] : [], space.o.usePet ? ['pet'] : []);
  let cur = null, changed = 0;
  for (let sw = 0; sw < sweeps && !stop(); sw++) {
    changed = 0;
    for (let si = 0; si < steps.length && !stop(); si++) {
      const s = steps[si];
      const usedFx = new Set(space.effects(Object.assign({}, g, { slots: Object.assign({}, g.slots, s === 'pet carry' || s === 'pet' ? {} : { [s]: null }), pet: s === 'pet carry' ? Object.assign({}, g.pet, { carry: null }) : g.pet })));
      const put = (c) => { const h = clone(g); if (s === 'pet carry') h.pet.carry = c; else if (s === 'pet') { h.pet.speciesId = c; space.fixPet(h); } else h.slots[s] = c; return h; };
      const now = s === 'pet carry' ? g.pet && g.pet.carry : s === 'pet' ? g.pet && g.pet.speciesId : g.slots[s];
      if ((s === 'pet carry' || s === 'pet') && !g.pet) continue;
      const cands = (s === 'pet carry' ? space.carries.filter((id) => space.free(id) && !usedFx.has(space.tpl[id].effectId)) : s === 'pet' ? space.pets.slice() : constructCandidates(space, s, M, POWER, usedFx))
        .filter((c) => JSON.stringify(c) !== JSON.stringify(now)).map(put).filter(valid);
      const seed = 310000000 + sw * 1000 + si * 17;
      const sc = await Promise.all(cands.map(async (h) => { try { return { h, v: val(await raw(h, n1, seed)) }; } catch (e) { return { h, v: -9 }; } }));
      sc.sort((a, b) => b.v - a.v);
      const base = val(await raw(g, n2, seed + 7));
      let best = null;
      for (const x of sc.slice(0, 3)) { if (stop()) break; const v = val(await raw(x.h, n2, seed + 7)); if (v > base + 0.004 && (!best || v > best.v)) best = { h: x.h, v }; }
      if (best) { g = best.h; cur = best.v; changed++; } else cur = base;
      if (onProgress) onProgress({ label: `${label || 'Building'} · slot by slot, sweep ${sw + 1} of ${sweeps} · ${s}`, evals: fights, budget: Math.max(budget || 0, fights), best: cur, sweep: sw + 1, step: si + 1, steps: steps.length });
    }
    if (onNote) onNote(`  slot by slot, sweep ${sw + 1}: ${changed} of ${steps.length} places changed, ${fights.toLocaleString('en-US')} fights so far`);
    if (!changed) break;
  }
  const fin = await raw(g, 200, 990000001);
  return { genome: g, fights, winRates: fin.map((x) => x.wins / x.n), winRate: fin.reduce((a, x) => a + x.wins / x.n, 0) / fin.length };
}

// ---- A lineup drafted from three solo builds ----
// A kit searched alone against their three kits gets far (a Vampire kit
// from nothing: 72% / 98% / 70% against the top Arena lineup after 54,000
// fights), but three kits built one after the other, each barred from the
// effects of those before it, did not: the first took the effects every
// school wants (Fate, Veilwalk, Frozen Band...), the second the third's
// own school effects, and the third won nothing (series 12%). The effects
// are the scarce thing, so they are dealt out by what each kit loses
// without them:
//   1. every kit is searched alone, no effect barred;
//   2. for each effect two kits hold, each holder is given its best
//      replacement in that place (every Epic variant and free Legendary of
//      the slot, by fights); the kit that loses the most keeps the effect;
//   3. each kit is then swept slot by slot once with the others' effects
//      barred, weakest kit first.
const kitVal = (r) => r.reduce((a, x) => a + x.wins / x.n + 0.15 * (x.margin / x.n) + 0.02 * ((x.pace || 0) / x.n), 0) / r.length;
async function replaceEffect({ pool, space, genome, effectId, opp, barred, n1, n2, seed }) {
  const g = genome, M = space.mainStat || space.themeOf(g).m[0], POWER = schoolPower(space, M);
  const raw = (h, n, s0) => Promise.all(opp.map((o) => pool.run({ op: 'eval', genome: h, opponent: o, n, seed0: s0 })));
  let where = null;
  for (const [s, spec] of Object.entries(g.slots)) if (spec && spec.t && space.tpl[spec.t].effectId === effectId) where = s;
  if (!where && g.pet && g.pet.carry && space.tpl[g.pet.carry].effectId === effectId) where = 'pet carry';
  if (!where) return null;
  const used = new Set(space.effects(g).concat(barred || [], [effectId]));
  const put = (c) => { const h = clone(g); if (where === 'pet carry') h.pet.carry = c; else h.slots[where] = c; return h; };
  // (valid by the game's own rules alone - no effect twice, one Cursed:
  // the kit may still hold other effects that are to be dealt out later,
  // and barring those here made every replacement look invalid)
  const ok = (h) => { try { return JSON.stringify(space.repair(clone(h), [])) === JSON.stringify(h); } catch (e) { return false; } };
  const cands = (where === 'pet carry' ? space.carries.filter((id) => !used.has(space.tpl[id].effectId)) : constructCandidates(space, where, M, POWER, used).filter((c) => !c.t || !used.has(space.tpl[c.t].effectId))).map(put).filter(ok);
  let fights = 0;
  const base = kitVal(await raw(g, n2, seed + 7)); fights += n2 * opp.length;
  if (!cands.length) return { genome: null, base, v: -9, fights };
  const sc = await Promise.all(cands.map(async (h) => ({ h, v: kitVal(await raw(h, n1, seed)) })));
  fights += cands.length * n1 * opp.length;
  sc.sort((a, b) => b.v - a.v);
  let best = null;
  for (const x of sc.slice(0, 3)) { const v = kitVal(await raw(x.h, n2, seed + 7)); fights += n2 * opp.length; if (!best || v > best.v) best = { h: x.h, v }; }
  return { genome: best.h, base, v: best.v, fights };
}
async function dealEffects({ pool, spaces, genomes, opponentKits, n1, n2, research, researchCap, lost0, shouldStop, onNote, onProgress }) {
  let researched = 0;
  const stop = () => !!(shouldStop && shouldStop());
  const opp = opponentKits.map((o) => ({ slots: o.slots, pet: o.pet || null }));
  const G = genomes.map(clone);
  let fights = 0;
  // (an effect dealt out stays dealt: the kits that gave it up may not
  // take it again - without this the same effects came back to be dealt
  // two and three times)
  const lost = G.map((_, k) => new Set((lost0 && lost0[k]) || []));
  const name = (e) => { for (const sp of spaces) for (const t of Object.values(sp.tpl)) if (t.effectId === e) return t.effectName || e; return e; };
  for (let round = 0; round < 60 && !stop(); round++) {
    const fx = G.map((g, k) => spaces[k].effects(g));
    const all = [...new Set(fx.flat())];
    const e = all.find((x) => fx.filter((f) => f.includes(x)).length > 1);
    if (!e) break;
    const holders = G.map((_, k) => k).filter((k) => fx[k].includes(e));
    const res = [];
    for (const k of holders) {
      const barred = [...new Set(fx.filter((_, j) => j !== k).flat().concat([...lost[k]]))];
      const r = await replaceEffect({ pool, space: spaces[k], genome: G[k], effectId: e, opp, barred, n1, n2, seed: 420000000 + round * 131 });
      fights += r ? r.fights : 0;
      // A kit built around the effect loses far more to a one-place swap
      // than it would once rebuilt (a Vampire kit: 49 points without
      // Fate that way, though the top Vampire kit does without it): a
      // large loss is measured again after a short search without it.
      // (those searches together stay within researchCap: without it the
      // dealing took the fights the kits were to be settled with)
      if (r && r.genome && research && r.base - r.v > 0.08 && !stop() && (!researchCap || researched + research <= researchCap)) {
        researched += research;
        const x = await optimizeBuild({ pool, space: spaces[k], opponents: opp, budget: research, seeds: [], seedGenomes: [r.genome], bannedEffects: [e].concat([...lost[k]]), bannedSchools: [], shouldStop, label: `Kit ${k + 1} without ${name(e)}` });
        spaces[k].setBans([], []);
        fights += research;
        const v = kitVal(await Promise.all(opp.map((o) => pool.run({ op: 'eval', genome: x.genome, opponent: o, n: n2, seed0: 420000000 + round * 131 + 7 }))));
        fights += n2 * opp.length;
        if (v > r.v) { r.v = v; r.genome = x.genome; }
      }
      res.push({ k, r });
      if (onProgress) onProgress({ label: `Dealing out effects · ${name(e)}`, evals: fights, fights, quiet: true });
    }
    // (the holder that loses the most keeps it; one with no replacement at all keeps it first)
    res.sort((a, b) => ((b.r.genome ? b.r.base - b.r.v : 9) - (a.r.genome ? a.r.base - a.r.v : 9)));
    const keep = res[0];
    for (const x of res.slice(1)) { lost[x.k].add(e); G[x.k] = x.r.genome || spaces[x.k].repair(G[x.k], [...lost[x.k]]); } // (nothing fits there: that place alone is repaired at random)
    if (onNote) onNote(`  ${name(e)}: kit ${keep.k + 1} keeps it (${res.map((x) => `kit ${x.k + 1} loses ${x.r.genome ? ((x.r.base - x.r.v) * 100).toFixed(1) : 'all'}`).join(', ')})`);
  }
  return { genomes: G, fights, lost: lost.map((x) => [...x]) };
}
// Effects two kits hold, dealt out all at once (OPT_DEAL=all). dealEffects
// settles one effect at a time by what a one-place swap costs each holder
// alone: a kit built around an effect loses most of itself that way, and
// the lineup fell from 73% to 52% while the effects were dealt out. Here
// every kit is built again without each set of its shared effects it could
// give up (from nothing and from itself, multiStartBuild), each such kit
// measured on the same fights, and every way of dealing the effects out is
// scored by the lineup's series win chance with those kits - the best kept.
// Kits that get no replacement within the fights fall back to dealEffects.
const DEAL_ALL = (process.env.OPT_DEAL || '').split(',').includes('all');
async function assignEffects({ pool, spaces, genomes, opponentKits, lost0, budget, n, shouldStop, onNote, onProgress }) {
  const stop = () => !!(shouldStop && shouldStop());
  const opp = opponentKits.map((o) => ({ slots: o.slots, pet: o.pet || null }));
  const G = genomes.map(clone);
  const fx = G.map((g, k) => spaces[k].effects(g));
  const C = [...new Set(fx.flat())].filter((e) => fx.filter((f) => f.includes(e)).length > 1);
  if (!C.length) return { genomes: G, fights: 0, lost: G.map((_, k) => (lost0 && lost0[k]) || []), done: true };
  const H = G.map((_, k) => C.filter((e) => fx[k].includes(e)));
  // Sets a kit gives up: every set of up to `size` of its shared effects,
  // and all of them - size as large as the fights allow (3,000 a rebuild
  // at least); a way of dealing out that needs a set not built is skipped.
  const subsets = (a) => a.reduce((acc, x) => acc.concat(acc.map((s) => s.concat([x]))), [[]]);
  const jobsOf = (size) => {
    const out = [];
    H.forEach((h, k) => subsets(h).forEach((S) => { if (S.length && (S.length <= size || S.length === h.length)) out.push({ k, S }); }));
    return out;
  };
  let size = Math.max(...H.map((h) => h.length));
  const MIN = Number(process.env.OPT_DEAL_MIN) || 3000; // (a smaller one only to test the dealing itself)
  while (size > 1 && jobsOf(size).length * MIN > budget) size--;
  const jobs = jobsOf(size);
  const each = Math.floor(budget / Math.max(1, jobs.length));
  if (each < MIN) return null;
  const name = (e) => { for (const t of Object.values(spaces[0].tpl)) if (t.effectId === e) return t.effectName || e; return e; };
  if (onNote) onNote(`Shared effects: ${C.map(name).join(', ')} - ${jobs.length} kits built without them (${each} fights each), every way of dealing them out scored by the series`);
  const seed0 = 440000000;
  const rowOfG = async (g) => (await Promise.all(opp.map((o, i) => pool.run({ op: 'eval', genome: g, opponent: o, n, seed0: seed0 + i * 100003 })))).map((r) => r.wins / r.n);
  let fights = 0;
  // variants[k]: subset key -> { genome, row, fx }
  const variants = G.map(() => new Map());
  const keyS = (S) => S.slice().sort().join('|');
  await Promise.all(G.map(async (g, k) => { variants[k].set('', { genome: g, row: await rowOfG(g), fx: fx[k] }); }));
  fights += 3 * n * opp.length;
  // (the effects of the other kits nobody shares stay theirs: barred)
  const own = (k) => fx.filter((_, j) => j !== k).flat().filter((e) => !C.includes(e));
  for (const { k, S } of jobs) {
    if (stop()) break;
    const barred = [...new Set(S.concat((lost0 && lost0[k]) || [], own(k)))];
    spaces[k].setBans([], []);
    const start = spaces[k].repair(clone(G[k]), barred);
    const r = await multiStartBuild({ pool, space: spaces[k], opponents: opp, budget: each, seeds: [], seedGenomes: [start], bannedEffects: barred, bannedSchools: [], shouldStop,
      label: `Kit ${k + 1} without ${S.map(name).join(', ')}`, onProgress: (p) => onProgress && onProgress(Object.assign(p, { quiet: true })) });
    spaces[k].setBans([], []);
    fights += each + n * opp.length;
    const row = await rowOfG(r.genome);
    variants[k].set(keyS(S), { genome: r.genome, row, fx: spaces[k].effects(r.genome) });
    if (onNote) onNote(`  kit ${k + 1} without ${S.map(name).join(', ')}: ${row.map((w) => Math.round(w * 100) + '%').join(' / ')} (with them ${variants[k].get('').row.map((w) => Math.round(w * 100) + '%').join(' / ')})`);
  }
  // every owner for each shared effect
  const gr = groupsOf(opponentKits);
  let best = null;
  const holders = C.map((e) => G.map((_, k) => k).filter((k) => H[k].includes(e)));
  const walk = (i, owner) => {
    if (i === C.length) {
      const pick = G.map((_, k) => variants[k].get(keyS(H[k].filter((e) => owner[C.indexOf(e)] !== k))));
      if (pick.some((x) => !x)) return;
      // (rebuilt kits may have taken the same new effect)
      const all = pick.flatMap((x) => x.fx);
      if (new Set(all).size !== all.length) return;
      const sr = seriesWinChance(pick.map((x) => x.row), gr);
      if (!best || sr > best.sr) best = { sr, owner: owner.slice(), pick };
      return;
    }
    for (const k of holders[i]) { owner[i] = k; walk(i + 1, owner); }
  };
  walk(0, []);
  if (!best) return null;
  if (onNote) onNote(`  dealt out: ${C.map((e, i) => `${name(e)} -> kit ${best.owner[i] + 1}`).join(', ')} (series ${(best.sr * 100).toFixed(1)}% on ${n} fights a pairing)`);
  const lost = G.map((_, k) => [...new Set(((lost0 && lost0[k]) || []).concat(H[k].filter((e) => best.owner[C.indexOf(e)] !== k)))]);
  return { genomes: best.pick.map((x) => x.genome), fights, lost, done: true };
}

async function draftLineup({ pool, makeSpace, schools, opponentKits, budget, starts, shouldStop, onProgress, onNote }) {
  const stop = () => !!(shouldStop && shouldStop());
  const note = (x) => onNote && onNote(x);
  const opp = opponentKits.map((o) => ({ name: o.name, slots: o.slots, pet: o.pet || null }));
  let fights = 0;
  const soloRun = async (sc, b, seed, label, multi) => {
    const sp = makeSpace(sc);
    const o = { pool, space: sp, opponents: opp, budget: b, seeds: [], seedGenomes: seed ? [seed] : [], bannedEffects: [], bannedSchools: [], shouldStop, label,
      onProgress: (p) => onProgress && onProgress(Object.assign(p, { quiet: true })) };
    const r = multi ? await multiStartBuild(o) : await optimizeBuild(o);
    fights += b;
    const chk = await Promise.all(opp.map((o) => pool.run({ op: 'eval', genome: r.genome, opponent: o, n: 100, seed0: 410000000 })));
    fights += 100 * opp.length;
    return { sc, genome: r.genome, row: chk.map((x) => x.wins / x.n), val: kitVal(chk) };
  };
  const pct = (row) => row.map((w) => (w * 100).toFixed(0) + '%').join(' / ');
  // 1. the schools, in two rounds. Round 1: every school alone on a short
  // search (2% of the fights each) - only a rough cut: a school from
  // nothing needs tens of thousands of fights (Shadow: 0/0/0 after 6,000,
  // 65% mean after 60,000). Round 2: the best five, and the best against
  // each of their kits (a counter to one kit can make a lineup), searched
  // from several starts (multiStartBuild: one search of a school ends 20-30
  // points apart from the next - Fire 66% then 34% on the same fights) on
  // 5% each, from nothing plus the round-1 kit. The three kits are the
  // legal three with the best series win chance (all nine pairings count
  // the same - a kit that wins nothing loses most series), not simply the
  // three best alone.
  if ((!schools || schools.length !== 3) && process.env.OPT_DRAFT_GREEDY) return greedyDraft({ pool, makeSpace, schools, opponentKits, budget, shouldStop, onProgress, onNote });
  let G, spaces;
  if (!schools || schools.length !== 3) {
    const all = (schools && schools.length > 3 ? schools : Object.keys(synergy.SCHOOLS)).filter((x) => !(makeSpace.excluded || []).includes(x));
    const scr = [];
    for (const sc of all) { if (stop()) break; const x = await soloRun(sc, Math.floor(budget * 0.02), null, `School ${sc} alone`); scr.push(x); note(`  ${sc} alone: ${pct(x.row)}`); }
    scr.sort((a, b) => b.val - a.val);
    const go = scr.slice(0, 5);
    for (let j = 0; j < opp.length; j++) { const c = scr.slice().sort((a, b) => b.row[j] - a.row[j])[0]; if (c && c.row[j] > 0 && !go.includes(c)) go.push(c); }
    const top = [];
    for (const x of go.slice(0, 7)) {
      if (stop()) { top.push(x); continue; }
      const y = await soloRun(x.sc, Math.floor(budget * 0.05), x.genome, `School ${x.sc} alone, longer`, true);
      const best = y.val >= x.val ? y : x;
      top.push(best); note(`  ${x.sc}, longer: ${pct(best.row)}`);
    }
    let pick = null;
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) for (let k = j + 1; k < top.length; k++) {
      const t = [top[i], top[j], top[k]];
      const s = seriesWinChance(t.map((x) => x.row), groupsOf(opponentKits));
      if (!pick || s > pick.s) pick = { s, t };
    }
    const three = pick ? pick.t.sort((a, b) => b.val - a.val) : top.sort((a, b) => b.val - a.val).slice(0, 3);
    schools = three.map((x) => x.sc);
    G = three.map((x) => x.genome);
    note(`Lineup of ${schools.join(', ')}${pick ? ` (series ${(pick.s * 100).toFixed(1)}% before the effects are dealt out)` : ''}`);
    spaces = schools.map((sc) => makeSpace(sc));
  } else {
    spaces = schools.map((sc) => makeSpace(sc));
    const solo = Math.floor(budget * 0.45 / schools.length);
    G = [];
    for (let k = 0; k < schools.length; k++) {
      if (starts && starts[k]) { G.push(clone(starts[k])); continue; }
      const x = await soloRun(schools[k], solo, null, `Kit ${k + 1} alone (${schools[k]})`);
      G.push(x.genome);
      note(`Kit ${k + 1} alone (${schools[k]}): ${pct(x.row)}`);
    }
  }
  // (a quarter of the fights is kept for step 3: without it the Mythics and
  // the dealing took all of them and a kit stripped of Fate, Scorch and
  // Briarskin was settled on 400 fights - Fire 96% -> 0%)
  const reserve = Math.floor(budget * 0.25);
  // 1b. A Mythic two kits hold. Each kit is built around its Mythic, and
  // a kit that has it taken away and is searched on from there does not
  // recover (three kits searched alone all took Fate; without it they
  // lost 40 to 53 points and the lineup's series was 33%, though the top
  // Vampire kit does without Fate). So each holder is searched again from
  // nothing with that Mythic barred, on the fights of one solo try: the
  // kit that is worst off without it keeps it, the others take the kit
  // they got without it.
  const lost0 = G.map(() => []);
  const mythicOf = (k) => { const sp = G[k].slots.mythic; return sp && sp.t ? spaces[k].tpl[sp.t].effectId : null; };
  const fxName = (e) => { for (const t of Object.values(spaces[0].tpl)) if (t.effectId === e) return t.effectName || e; return e; };
  const soloVal = async (g) => kitVal(await Promise.all(opp.map((o) => pool.run({ op: 'eval', genome: g, opponent: o, n: 100, seed0: 410000000 }))));
  const mythicBudget = Math.max(4000, Math.min(60000, Math.floor(budget * 0.04)));
  for (let round = 0; round < 3 && !stop(); round++) {
    const my = G.map((_, k) => mythicOf(k));
    if (fights + 2 * mythicBudget > budget - reserve) break;
    const e = my.find((x, i) => x && my.indexOf(x) !== i);
    if (!e) break;
    const holders = G.map((_, k) => k).filter((k) => my[k] === e);
    const res = [];
    for (const k of holders) {
      const withIt = await soloVal(G[k]);
      spaces[k].setBans([], []);
      const r = await optimizeBuild({ pool, space: spaces[k], opponents: opp, budget: mythicBudget, seeds: [], seedGenomes: [], bannedEffects: lost0[k].concat([e]), bannedSchools: [], shouldStop, label: `Kit ${k + 1} without ${fxName(e)}`,
        onProgress: (p) => onProgress && onProgress(Object.assign(p, { quiet: true })) });
      spaces[k].setBans([], []);
      fights += mythicBudget + 200 * opp.length;
      res.push({ k, withIt, genome: r.genome, without: await soloVal(r.genome) });
    }
    res.sort((a, b) => (b.withIt - b.without) - (a.withIt - a.without));
    for (const x of res.slice(1)) { lost0[x.k].push(e); G[x.k] = x.genome; }
    note(`  ${fxName(e)} (Mythic): kit ${res[0].k + 1} keeps it (${res.map((x) => `kit ${x.k + 1} ${(x.withIt * 100).toFixed(0)} with it, ${(x.without * 100).toFixed(0)} built without`).join('; ')})`);
  }
  // 2. the effects two kits hold
  const DA = DEAL_ALL ? await assignEffects({ pool, spaces, genomes: G, opponentKits: opp, lost0, budget: Math.max(0, Math.min(Math.floor(budget * 0.3), budget - reserve - fights)), n: 100, shouldStop, onNote, onProgress }) : null;
  if (DA) { G = DA.genomes; fights += DA.fights; }
  const D = DA || await dealEffects({ pool, spaces, genomes: G, opponentKits: opp, lost0, n1: 20, n2: 100, research: Math.floor(budget * 0.03), researchCap: Math.max(0, Math.min(Math.floor(budget * 0.12), budget - reserve - fights)), shouldStop, onNote, onProgress });
  G = D.genomes; if (!DA) fights += D.fights;
  // 3. each kit searched again from where it stands, the others' effects
  // barred, weakest first (the rest of the fights)
  const score = async (g) => kitVal(await Promise.all(opp.map((o) => pool.run({ op: 'eval', genome: g, opponent: o, n: 60, seed0: 430000000 }))));
  const sc = []; for (const g of G) sc.push(await score(g));
  const order = G.map((_, k) => k).sort((a, b) => sc[a] - sc[b]);
  const left = Math.max(reserve, budget - fights);
  for (const k of order) {
    if (stop()) break;
    const barred = [...new Set(G.flatMap((g, j) => (j === k ? [] : spaces[j].effects(g))).concat(D.lost[k]))];
    const r = await multiStartBuild({ pool, space: spaces[k], opponents: opp, budget: Math.floor(left / schools.length), seeds: [], seedGenomes: [G[k]], bannedEffects: barred, bannedSchools: [], shouldStop, label: `Kit ${k + 1} · settling`,
      onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: k + 1 })) });
    spaces[k].setBans([], []);
    fights += Math.floor(left / schools.length); G[k] = r.genome;
    note(`Kit ${k + 1} settled: ${((r.winRate || 0) * 100).toFixed(1)}% against their lineup`);
  }
  return { genomes: G, fights, schools };
}

// Lineup from nothing, kit by kit (draftLineup without three schools given).
// Kits searched alone all reach for the same effects (Fate, Scorch,
// Briarskin, Deep Freeze, Frozen Wall); dealt out afterwards, two of the
// three kits collapsed (Vampire / Lightning / Fire: series 49% before the
// dealing, 19% after - Fire without Fate 0%). Here each kit is searched
// with the effects of the kits before it barred from the start, so a
// school is judged by what it wins without them:
// 1. every school alone, short (2% of the fights each) - a rough cut;
// 2. kit 1: the best of those, from several starts (7%);
// 3. kit 2: the next best five and the best against each of their kits,
//    kit 1's effects barred (4.5% each); the one that with kit 1 and the
//    best other one gives the best series;
// 4. kit 3: the best three left, kit 1's and kit 2's effects barred (5%
//    each); the best series;
// 5. the rest of the fights: each kit again from where it stands, the
//    others' effects barred, weakest first.
async function greedyDraft({ pool, makeSpace, schools, opponentKits, budget, shouldStop, onProgress, onNote }) {
  const stop = () => !!(shouldStop && shouldStop());
  const note = (x) => onNote && onNote(x);
  const opp = opponentKits.map((o) => ({ name: o.name, slots: o.slots, pet: o.pet || null }));
  const groups = groupsOf(opponentKits);
  const pct = (row) => row.map((w) => (w * 100).toFixed(0) + '%').join(' / ');
  let fights = 0;
  const run = async (sc, b, seed, barred, label, multi) => {
    const sp = makeSpace(sc);
    const o = { pool, space: sp, opponents: opp, budget: b, seeds: [], seedGenomes: seed ? [seed] : [], bannedEffects: barred || [], bannedSchools: [], shouldStop, label,
      onProgress: (p) => onProgress && onProgress(Object.assign(p, { quiet: true })) };
    const r = multi ? await multiStartBuild(o) : await optimizeBuild(o);
    sp.setBans([], []);
    fights += b;
    const chk = await Promise.all(opp.map((x) => pool.run({ op: 'eval', genome: r.genome, opponent: x, n: 100, seed0: 410000000 })));
    fights += 100 * opp.length;
    return { sc, space: sp, genome: r.genome, row: chk.map((x) => x.wins / x.n), val: kitVal(chk), effects: sp.effects(r.genome) };
  };
  const all = (schools && schools.length > 3 ? schools : Object.keys(synergy.SCHOOLS)).filter((x) => !(makeSpace.excluded || []).includes(x));
  const scr = [];
  for (const sc of all) { if (stop()) break; const x = await run(sc, Math.floor(budget * 0.02), null, [], `School ${sc} alone`); scr.push(x); note(`  ${sc} alone: ${pct(x.row)}`); }
  scr.sort((a, b) => b.val - a.val);
  // kit 1
  let k1 = await run(scr[0].sc, Math.floor(budget * 0.07), scr[0].genome, [], `Kit 1 (${scr[0].sc})`, true);
  if (k1.val < scr[0].val) k1 = scr[0];
  note(`Kit 1: ${k1.sc} ${pct(k1.row)}`);
  // kit 2
  const rest = scr.filter((x) => x.sc !== k1.sc);
  const c2 = rest.slice(0, 5);
  for (let j = 0; j < opp.length; j++) { const c = rest.slice().sort((a, b) => b.row[j] - a.row[j])[0]; if (c && c.row[j] > 0 && !c2.includes(c)) c2.push(c); }
  const t2 = [];
  for (const x of c2.slice(0, 7)) {
    if (stop()) break;
    const y = await run(x.sc, Math.floor(budget * 0.045), x.genome, k1.effects, `Kit 2 try: ${x.sc}`, true);
    t2.push(y); note(`  ${x.sc} without kit 1's effects: ${pct(y.row)}`);
  }
  if (t2.length < 2) return { genomes: [k1.genome].concat(t2.map((x) => x.genome)), fights, schools: [k1.sc].concat(t2.map((x) => x.sc)) };
  let best = null;
  for (let i = 0; i < t2.length; i++) for (let j = 0; j < t2.length; j++) {
    if (i === j) continue;
    const v = seriesWinChance([k1.row, t2[i].row, t2[j].row], groups) + 1e-6 * t2[i].val;
    if (!best || v > best.v) best = { v, i };
  }
  const k2 = t2[best.i];
  note(`Kit 2: ${k2.sc} ${pct(k2.row)}`);
  // kit 3
  const barred12 = [...new Set(k1.effects.concat(k2.effects))];
  const c3 = t2.filter((x) => x !== k2).map((x) => ({ x, v: seriesWinChance([k1.row, k2.row, x.row], groups) + 1e-6 * x.val })).sort((a, b) => b.v - a.v).slice(0, 3).map((y) => y.x);
  let k3 = null;
  for (const x of c3) {
    if (stop()) break;
    const y = await run(x.sc, Math.floor(budget * 0.05), x.genome, barred12, `Kit 3 try: ${x.sc}`, true);
    const v = seriesWinChance([k1.row, k2.row, y.row], groups);
    note(`  ${x.sc} without kits 1-2's effects: ${pct(y.row)} (series ${(v * 100).toFixed(1)}%)`);
    if (!k3 || v > k3.v) k3 = Object.assign(y, { v });
  }
  if (!k3) { const x = c3[0]; k3 = Object.assign({}, x, { genome: x.space.repair(x.genome, barred12) }); x.space.setBans([], []); }
  const K = [k1, k2, k3];
  note(`Lineup of ${K.map((x) => x.sc).join(', ')}${k3.v != null ? ` (series ${(k3.v * 100).toFixed(1)}%)` : ''}`);
  // 5. settling
  const left = Math.max(Math.floor(budget * 0.1), budget - fights);
  const order = [0, 1, 2].sort((a, b) => K[a].val - K[b].val);
  for (const k of order) {
    if (stop()) break;
    const barred = [...new Set(K.flatMap((x, j) => (j === k ? [] : x.space.effects(x.genome))))];
    const y = await run(K[k].sc, Math.floor(left / 3), K[k].genome, barred, `Kit ${k + 1} · settling`);
    if (y.val >= K[k].val || K[k].effects.some((e) => barred.includes(e))) K[k] = y;
    note(`Kit ${k + 1} settled: ${pct(K[k].row)}`);
  }
  return { genomes: K.map((x) => x.genome), fights, schools: K.map((x) => x.sc) };
}

// Series win chance: both sides' kits in random order, round i = my kit
// A[i] vs their kit B[i], all rounds fought, more wins takes it.
// Several opposing lineups (their kits one after the other, each kit's
// lu = which lineup): the average of the series chance against each.
const groupsOf = (kits) => (kits || []).map((k) => (k && k.lu) || 0);
function seriesWinChance(matrix, groups) {
  if (groups && new Set(groups).size > 1) {
    const gs = [...new Set(groups)];
    return gs.reduce((s, g) => s + seriesWinChance(matrix.map((r) => r.filter((_, i) => groups[i] === g))), 0) / gs.length;
  }
  const m = matrix.length, t = matrix[0] ? matrix[0].length : 0;
  const n = Math.min(m, t);
  const perms = (k) => (k <= 1 ? [[0]].slice(0, k) : permute([...Array(k).keys()]));
  let total = 0, count = 0;
  for (const a of perms(m)) for (const b of perms(t)) {
    const ps = [];
    for (let i = 0; i < n; i++) ps.push(matrix[a[i]][b[i]]);
    // P(more wins than losses) over n independent rounds.
    let dist = [1];
    for (const p of ps) { const nd = new Array(dist.length + 1).fill(0); dist.forEach((v, w) => { nd[w] += v * (1 - p); nd[w + 1] += v * p; }); dist = nd; }
    total += dist.reduce((s, v, w) => s + (w > n - w ? v : 0), 0);
    count++;
  }
  return count ? total / count : 0;
}
function permute(arr) {
  if (arr.length <= 1) return [arr];
  const out = [];
  arr.forEach((x, i) => permute(arr.slice(0, i).concat(arr.slice(i + 1))).forEach((p) => out.push([x].concat(p))));
  return out;
}

// Three kits against an opponent lineup.
// 1. Build: kit by kit, each against all of the opponent's kits, effects
//    and identity schools unique across kits. By default kit k starts from
//    a copy of the opponent's kit k (their lineup follows the same rules,
//    so the copies never share an effect or a school) and leaves alone the
//    schools the later copies need. With freeSchools no kit is tied to a
//    copy and nothing is reserved: every kit may start from any of their
//    kits' copies (repaired around the kits already made) or a new school
//    mix, and go wherever wins most. (Starting with no copies at all was
//    tried: against tuned kits it won almost nothing even at 45,000 fights.)
// 2. Polish: each kit in turn is searched again, now scored by the series
//    win chance of the whole lineup. Both sides' kits are paired at random,
//    so every kit can meet every opposing kit; a kit may specialise when
//    the others cover what it loses to. A polished kit is kept only if the
//    lineup's series chance does not drop.
// Lineup school sweep (Free schools): a short search led by each school
// against all their kits, then the three schools (no identity school
// shared) whose kits give the best series win chance. Without it the
// search starts from their kits and stays around their schools.
async function sweepLineupSchools({ pool, makeSpace, opponentKits, budget, onProgress, shouldStop, stage, onNote, noCopies }) {
  const schools = Object.keys(SCHOOL_STAT).filter((sc) => !(makeSpace.excluded || []).includes(sc));
  const per = Math.floor(budget / schools.length);
  const oppSchools = await Promise.all(opponentKits.map((k) => pool.run({ op: 'schools', build: k }).catch(() => [])));
  // Enough fights (4,000+ a school): rounds, the weak schools dropped.
  if (per >= 4000 && process.env.OPT_LU_ROUNDS) return sweepRounds({ pool, makeSpace, opponentKits, budget, onProgress, shouldStop, stage, onNote, noCopies, schools, oppSchools });
  const found = [];
  for (const sc of schools) {
    if (shouldStop && shouldStop()) break;
    const sp = makeSpace(sc);
    const st = stage();
    // Their kit led by this school is a starting point too (not with
    // noCopies: nothing of theirs goes into the search).
    const seeds = noCopies ? [] : opponentKits.filter((k, i) => (oppSchools[i] || [])[0] === sc);
    const r = await optimizeBuild({ pool, space: sp, opponents: opponentKits, budget: per, seeds, shouldStop, label: `Sweep ${sc}`,
      onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st, quiet: true })) });
    const row = rowOf(await measure(pool, opponentKits, r.genome, 40));
    const ids = await pool.run({ op: 'schools', genome: r.genome });
    found.push({ school: sc, genome: r.genome, row, ids, effects: sp.effects(r.genome) });
    if (onNote) onNote(`  ${sc}: ${row.map((x) => Math.round(x * 100) + '%').join(' / ')} vs their kits (${ids.join('/') || '-'})`);
  }
  return sweepTrio(found, opponentKits);
}
// The three kits (no identity school shared) with the best series chance.
function sweepTrio(found, opponentKits) {
  let best = null;
  for (let i = 0; i < found.length; i++) for (let j = i + 1; j < found.length; j++) for (let k = j + 1; k < found.length; k++) {
    const t = [found[i], found[j], found[k]];
    const ids = t.flatMap((x) => x.ids);
    if (new Set(ids).size < ids.length) continue;
    const s = seriesWinChance(t.map((x) => x.row), groupsOf(opponentKits));
    if (!best || s > best.s) best = { s, t };
  }
  return best ? best.t : found.sort((a, b) => b.row.reduce((x, y) => x + y, 0) - a.row.reduce((x, y) => x + y, 0)).slice(0, 3);
}
// The sweep in rounds (successive halving): every school gets a search
// from several starts (multiStartBuild) on 30% of the fights; the six best
// go on from their kit on 35%, the four best of those on the last 35%.
// Kept each round: the best by mean against their kits, and the best
// against each of their kits (a counter to one kit may make the lineup).
// A school from nothing needs tens of thousands of fights: one short
// search a school left most of them at 0% against two of their kits.
async function sweepRounds({ pool, makeSpace, opponentKits, budget, onProgress, shouldStop, stage, onNote, noCopies, schools, oppSchools }) {
  const mean = (r) => r.reduce((a, b) => a + b, 0) / (r.length || 1);
  const plan = [[schools.length, 0.3], [Math.min(6, schools.length), 0.35], [Math.min(4, schools.length), 0.35]];
  let alive = schools.map((sc) => ({ school: sc, genome: null }));
  const found = new Map();
  for (let ri = 0; ri < plan.length && alive.length; ri++) {
    const per = Math.floor(budget * plan[ri][1] / alive.length);
    if (onNote) onNote(`Sweep round ${ri + 1} of ${plan.length}: ${alive.map((x) => x.school).join(', ')} - ${per.toLocaleString('en-US')} fights each`);
    for (const a of alive) {
      if (shouldStop && shouldStop()) break;
      const sp = makeSpace(a.school);
      const st = stage();
      const seeds = noCopies || a.genome ? [] : opponentKits.filter((k, i) => (oppSchools[i] || [])[0] === a.school);
      const o = { pool, space: sp, opponents: opponentKits, budget: per, seeds, seedGenomes: a.genome ? [a.genome] : [], shouldStop, label: `Sweep ${a.school} · round ${ri + 1}`,
        onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st, quiet: true })) };
      const r = a.genome ? await optimizeBuild(o) : await multiStartBuild(o);
      const row = rowOf(await measure(pool, opponentKits, r.genome, 60));
      const ids = await pool.run({ op: 'schools', genome: r.genome });
      a.genome = r.genome;
      found.set(a.school, { school: a.school, genome: r.genome, row, ids, effects: sp.effects(r.genome) });
      if (onNote) onNote(`  ${a.school}: ${row.map((x) => Math.round(x * 100) + '%').join(' / ')} vs their kits (${ids.join('/') || '-'})`);
    }
    if (ri + 1 >= plan.length || (shouldStop && shouldStop())) break;
    const rows = alive.filter((a) => found.has(a.school)).map((a) => found.get(a.school));
    const keep = new Set();
    for (let j = 0; j < opponentKits.length; j++) { const b = rows.slice().sort((x, y) => y.row[j] - x.row[j])[0]; if (b && b.row[j] > 0) keep.add(b.school); }
    for (const x of rows.slice().sort((p, q) => mean(q.row) - mean(p.row))) { if (keep.size >= plan[ri + 1][0]) break; keep.add(x.school); }
    alive = alive.filter((a) => keep.has(a.school));
  }
  return sweepTrio([...found.values()], opponentKits);
}

// ---- Counter scouting (lineup vs lineup) ----
// Before the search: their kits fight each other and each one's profile is
// written down - what damage it deals, how much it heals and shields, its
// defences and the effects that carry it. Rules turn that into a counter
// plan the search leans on (effects drawn more often, stat lines wanted),
// and the log says why.
const ELEMENTAL = ['poison', 'bleed', 'burn', 'frost', 'lightning', 'shadow'];
const DMG_NAME = { attack: 'Attack', poison: 'Poison', bleed: 'Bleed', burn: 'Fire', frost: 'Frost', lightning: 'Lightning', shadow: 'Shadow', thorn: 'Thorns', execute: 'Execute' };
const pctTxt = (x) => `${Math.round(x * 100)}%`;
function addDetail(a, d) {
  if (!d) return a;
  a.taken += d.damageTaken || 0; a.dealt += d.damageDealt || 0; a.heal += d.totalHealing || 0; a.barrier += d.totalBarrier || 0;
  for (const [k, v] of Object.entries(d.damage || {})) a.damage[k] = (a.damage[k] || 0) + v;
  for (const [k, v] of Object.entries(d.contributors || {})) a.contrib[k] = (a.contrib[k] || 0) + v;
  return a;
}
const newAcc = () => ({ taken: 0, dealt: 0, heal: 0, barrier: 0, damage: {}, contrib: {} });
function profileOf(acc) {
  const tot = Object.values(acc.damage).reduce((x, y) => x + y, 0) || 1;
  const shares = Object.fromEntries(Object.entries(acc.damage).map(([k, v]) => [k, v / tot]).filter(([, v]) => v >= 0.03).sort((a, b) => b[1] - a[1]));
  const elemental = ELEMENTAL.reduce((s, k) => s + (acc.damage[k] || 0), 0) / tot;
  // (the effects that carry it: damage / healing by source, item names cut)
  const keys = Object.entries(acc.contrib).filter(([k]) => !/^Ratings|Critical Damage|Attack Damage|· (Lightning|Fire|Frost|Poison|Bleed|Shadow)$|Shock \(\d+ stacks\)/.test(k))
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k.split(' · ').pop());
  return { shares, elemental, heal: acc.taken ? acc.heal / acc.taken : 0, barrier: acc.taken ? acc.barrier / acc.taken : 0, keys };
}
async function scoutLineup({ pool, opponentKits, n, onNote }) {
  const profiles = [];
  for (let i = 0; i < opponentKits.length; i++) {
    const acc = newAcc();
    for (const opp of opponentKits) addDetail(acc, (await pool.run({ op: 'eval', build: opponentKits[i], opponent: opp, n, detail: true })).detail);
    const st = (await pool.run({ op: 'stats', build: opponentKits[i], pvp: true })).stats || {};
    profiles.push(Object.assign(profileOf(acc), { name: opponentKits[i].name || `Kit ${i + 1}`, resist: st.elementalResist || 0, block: st.blockChance || 0, dodge: st.dodgeChance || 0, lifeSteal: st.lifeSteal || 0 }));
  }
  const avg = (f) => profiles.reduce((s, p) => s + f(p), 0) / (profiles.length || 1);
  const plan = { effectBoost: {}, want: [], notes: [] };
  const boostSchool = (schools, x) => Object.entries(synergy.EFFECTS).forEach(([id, e]) => { if (schools.includes(e.school)) plan.effectBoost[id] = Math.max(plan.effectBoost[id] || 1, x); });
  const want = (s) => { if (!plan.want.includes(s)) plan.want.push(s); };
  const shielded = profiles.filter((p) => p.barrier > 0.25);
  if (shielded.length) { plan.effectBoost.wardbreaker = 8; plan.notes.push(`${shielded.map((p) => p.name).join(', ')} live on Barrier (${shielded.map((p) => pctTxt(p.barrier)).join(', ')} of the damage they take) - Wardbreaker (damage to Barrier ×3.5) drawn far more often`); }
  const healers = profiles.filter((p) => p.heal > 0.3);
  if (healers.length) { plan.effectBoost.huntFocus = Math.max(plan.effectBoost.huntFocus || 1, 3); plan.effectBoost.overkill = Math.max(plan.effectBoost.overkill || 1, 3); want('critDamage'); plan.notes.push(`${healers.map((p) => p.name).join(', ')} heal back ${healers.map((p) => pctTxt(p.heal)).join(', ')} of what they take - burst beats sustain: crit damage, Hunt Focus, Overkill`); }
  const el = avg((p) => p.elemental);
  if (el > 0.6) { want('elementalResistRating'); plan.notes.push(`${pctTxt(el)} of their damage is elemental - Resist Rating lines wanted`); }
  else if (el < 0.4) { want('armor'); want('blockRating'); plan.notes.push(`${pctTxt(1 - el)} of their damage is physical - Armor and Block lines wanted`); }
  const res = avg((p) => p.resist);
  if (res >= 55) { want('attackPower'); boostSchool(['execute', 'vampire', 'thorns'], 2); plan.notes.push(`their Resist averages ${Math.round(res)}% - elemental damage is cut, Attack Power and Execute / Vampire / Thorns effects favoured`); }
  else if (res <= 30) { boostSchool(['fire', 'frost', 'lightning', 'poison', 'shadow'], 1.5); plan.notes.push(`their Resist averages only ${Math.round(res)}% - elemental schools favoured`); }
  const blk = avg((p) => p.block + p.dodge);
  if (blk >= 30) { boostSchool(['fire', 'poison', 'bleed'], 1.5); plan.notes.push(`they Block / Dodge ${Math.round(blk)}% of attacks on average - damage over time (Fire, Poison, Bleed) favoured`); }
  const reflect = avg((p) => p.shares.thorn || 0);
  if (reflect > 0.25) plan.notes.push(`${pctTxt(reflect)} of their damage is reflected Thorns - many small hits hurt us; the fights decide how much Attack Speed is worth`);
  if (onNote) {
    onNote('Scouting their kits:');
    profiles.forEach((p) => onNote(`  ${p.name}: ${Object.entries(p.shares).slice(0, 3).map(([k, v]) => `${pctTxt(v)} ${DMG_NAME[k] || k}`).join(', ')}; heals ${pctTxt(p.heal)}, Barrier ${pctTxt(p.barrier)} of damage taken; Resist ${Math.round(p.resist)}%, Block ${Math.round(p.block)}%, Dodge ${Math.round(p.dodge)}%; carried by ${p.keys.join(', ') || '-'}`));
    onNote(plan.notes.length ? 'Counter plan:' : 'Counter plan: nothing stands out - the search goes by the fights alone');
    plan.notes.forEach((x) => onNote(`  - ${x}`));
  }
  return { profiles, plan };
}
// Starts with bigger changes: the kit with 3-5 slots drawn again (the
// counter plan in force) and two lines reforged toward it.
function counterVariants(space, g, count) {
  const out = [];
  const slots = space.slotList.filter((s) => s !== 'mythic');
  for (let v = 0; v < count; v++) {
    const c = clone(g);
    const th = space.themeOf(c);
    const pick = slots.slice().sort(() => Math.random() - 0.5).slice(0, 3 + Math.floor(Math.random() * 3));
    for (const s of pick) c.slots[s] = space.themedSpec(s, th);
    for (const s of slots.slice().sort(() => Math.random() - 0.5).slice(0, 2)) {
      const sp = c.slots[s];
      if (sp && sp.t && space.o.allowReforge) sp.rf = space.themedReforge(space.tpl[sp.t], s, th);
    }
    out.push(space.repair(c, [...space.bannedEffects]));
  }
  return out;
}
// Why each kit wins or loses against each of theirs, from the fights.
async function explainLineup({ pool, kits, opponentKits, n, onNote }) {
  const lines = [];
  for (let i = 0; i < kits.length; i++) {
    const mine = await pool.one({ op: 'materialize', genome: kits[i].genome });
    const ids = await pool.run({ op: 'schools', genome: kits[i].genome });
    for (const opp of opponentKits) {
      const a = await pool.run({ op: 'eval', genome: kits[i].genome, opponent: opp, n, detail: true });
      const b = await pool.run({ op: 'eval', build: opp, opponent: { slots: mine.slots, pet: mine.pet }, n, detail: true });
      const pa = profileOf(addDetail(newAcc(), a.detail)), pb = profileOf(addDetail(newAcc(), b.detail));
      const dmg = (p) => Object.entries(p.shares).slice(0, 2).map(([k, v]) => `${pctTxt(v)} ${DMG_NAME[k] || k}`).join(', ');
      const line = `Kit ${i + 1} (${ids.join('/') || '-'}) vs ${opp.name || 'their kit'}: ${pctTxt(a.wins / a.n)} - we deal ${dmg(pa)}${pa.keys.length ? ` (${pa.keys.join(', ')})` : ''}, heal ${pctTxt(pa.heal)}; they deal ${dmg(pb)}${pb.keys.length ? ` (${pb.keys.join(', ')})` : ''}, heal ${pctTxt(pb.heal)}`;
      lines.push(line);
      if (onNote) onNote('  ' + line);
    }
  }
  return lines;
}

// Lineup start from a library of kits (noCopies): kits from History
// results that are not copies of their kits (at most LIB_MAX_SHARED effects
// in common with each), each measured against their kits, and the best
// legal three (no identity school or effect shared). A search from nothing
// loses to tuned kits; these are tuned kits of other lineups.
const LIB_MAX_SHARED = 6;
async function libraryLineupStart({ pool, space, opponentKits, library, n, shouldStop, onNote }) {
  const their = opponentKits.map((k) => { try { return new Set(space.effects(space.fromJb(k))); } catch (e) { return new Set(); } });
  const seen = new Set();
  const cands = [];
  for (const k of library || []) {
    let g;
    try { g = space.repair(space.fromJb(k), []); } catch (e) { continue; }
    const effects = space.effects(g);
    const key = effects.slice().sort().join(',') + '|' + Object.values(g.slots).map((x) => (x && x.t) || '').join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    if (their.some((t) => effects.filter((e) => t.has(e)).length > LIB_MAX_SHARED)) continue;
    cands.push({ genome: g, effects });
  }
  for (const c of cands) {
    if (shouldStop && shouldStop()) break;
    c.row = rowOf(await measure(pool, opponentKits, c.genome, n));
    c.ids = await pool.run({ op: 'schools', genome: c.genome });
    c.school = c.ids[0] || null;
  }
  const ranked = cands.filter((c) => c.row).sort((a, b) => b.row.reduce((x, y) => x + y, 0) - a.row.reduce((x, y) => x + y, 0)).slice(0, 60);
  const fits = (t, c) => !c.ids.some((x) => t.some((y) => y.ids.includes(x))) && !c.effects.some((e) => t.some((y) => y.effects.includes(e)));
  let best = null;
  for (let i = 0; i < ranked.length; i++) for (let j = i + 1; j < ranked.length; j++) for (let k = j + 1; k < ranked.length; k++) {
    const t = [ranked[i], ranked[j], ranked[k]];
    const ids = t.flatMap((x) => x.ids), effs = t.flatMap((x) => x.effects);
    if (new Set(ids).size < ids.length || new Set(effs).size < effs.length) continue;
    const s = seriesWinChance(t.map((x) => x.row), groupsOf(opponentKits));
    if (!best || s > best.s) best = { s, t };
  }
  // No fully legal three: the best kit, then the best that fits it, and so
  // on; a third that fits nothing is the best kit left, made legal by the
  // search's repair (it gives up what the others have).
  if (!best && ranked.length >= 3) {
    const t = [ranked[0]];
    for (const c of ranked.slice(1)) if (t.length < 3 && fits(t, c)) t.push(c);
    for (const c of ranked.slice(1)) if (t.length < 3 && !t.includes(c) && !c.ids.some((x) => t.some((y) => y.ids.includes(x)))) t.push(c);
    if (t.length === 3) best = { s: seriesWinChance(t.map((x) => x.row), groupsOf(opponentKits)), t };
  }
  if (best) best.t.ranked = ranked;
  if (onNote) onNote(`Library: ${cands.length} kits from History that are not copies of theirs${best ? `; start ${best.t.map((x) => x.ids.join('/') || '-').join(', ')} (series ${(best.s * 100).toFixed(1)}% on ${n} fights per pairing)` : ' - no legal three, the school sweep starts instead'}`);
  return best ? best.t : null;
}

// Library kits (shipped top builds, History) as genomes of this space,
// each once, at most cap of them (the last ones: the newest).
function libraryGenomes(space, library, cap) {
  const seen = new Set(), out = [];
  for (const k of (library || []).slice().reverse()) {
    let g;
    try { g = space.repair(space.fromJb(k), []); } catch (e) { continue; }
    const key = keyOf(g);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(g);
    if (out.length >= cap) break;
  }
  return out;
}
// The three candidates ({ row, ids, effects }) with no identity school and
// no effect shared that give the best series.
function bestTrio(cands, groups) {
  let best = null;
  for (let a = 0; a < cands.length; a++) for (let b = a + 1; b < cands.length; b++) for (let c = b + 1; c < cands.length; c++) {
    const t = [cands[a], cands[b], cands[c]];
    const ids = t.flatMap((x) => x.ids);
    if (new Set(ids).size < ids.length) continue;
    const ef = t.flatMap((x) => x.effects);
    if (new Set(ef).size < ef.length) continue;
    const sr = seriesWinChance(t.map((x) => x.row), groups);
    if (!best || sr > best.s) best = { s: sr, t };
  }
  return best;
}
// Start of a lineup from the library: the copies of their kits (starts)
// and the library's kits are measured against their kits on the same new
// fights, and the best legal three start the search - the copies unless
// three others do better by 2 points (the best of many is flattered).
async function libraryTrio({ pool, space, opponentKits, starts, library, budget, onNote }) {
  const T = opponentKits.length, n = LU_V1 ? 20 : 10;
  // (v1: the 40 newest kits at most, 20 fights a pairing. Now: every kit
  // of the library screened on 10 fights a pairing, the best 8 and the
  // copies measured again on 100 new ones - on 20 the copies alone read
  // 42-53% for a true 52.7%, more than the 2 points asked of a better three)
  const cap = LU_V1 ? Math.min(40, Math.floor(budget * 0.08 / (T * n))) : Math.min(300, Math.floor(budget * 0.05 / (T * n)));
  const lib = cap >= 3 ? libraryGenomes(space, library, cap) : [];
  if (!lib.length) return null;
  let cands = starts.map((g, i) => ({ genome: g, copy: i })).concat(lib.map((g) => ({ genome: g })));
  let nShown = n; // (the fights a pairing the choice was made on)
  const seed0 = Math.floor(Math.random() * 1e9);
  for (const c of cands) {
    c.row = rowOf(await measure(pool, opponentKits, c.genome, n, seed0));
    c.ids = await pool.run({ op: 'schools', genome: c.genome });
    c.effects = space.effects(c.genome);
  }
  if (!LU_V1) {
    const n2 = Math.max(40, Math.min(100, Math.floor(budget * 0.05 / (T * 11))));
    // (the finalists: the kits of the 10 best legal threes on the screen -
    // the 8 best kits alone were all Vampire kits against Solid PVP, which
    // make no legal three, so the copies stayed: 71-73% against 96.7%)
    const mean = (r) => r.reduce((a, b) => a + b, 0);
    const pool0 = cands.slice().sort((a, b) => (b.copy != null) - (a.copy != null) || mean(b.row) - mean(a.row)).slice(0, 60);
    const trios = [];
    for (let a = 0; a < pool0.length; a++) for (let b = a + 1; b < pool0.length; b++) for (let c = b + 1; c < pool0.length; c++) {
      const t = [pool0[a], pool0[b], pool0[c]];
      const ids = t.flatMap((x) => x.ids), ef = t.flatMap((x) => x.effects);
      if (new Set(ids).size < ids.length || new Set(ef).size < ef.length) continue;
      trios.push({ s: seriesWinChance(t.map((x) => x.row), groupsOf(opponentKits)), t });
    }
    trios.sort((x, y) => y.s - x.s);
    const fin = new Set(cands.filter((c) => c.copy != null));
    for (const tr of trios) { if (fin.size >= 3 + 12) break; tr.t.forEach((x) => fin.add(x)); }
    cands = [...fin];
    const seed1 = Math.floor(Math.random() * 1e9);
    for (const c of cands) c.row = rowOf(await measure(pool, opponentKits, c.genome, n2, seed1));
    nShown = n2;
  }
  const gr = groupsOf(opponentKits);
  const base = seriesWinChance(cands.slice(0, starts.length).map((c) => c.row), gr);
  const best = bestTrio(cands, gr);
  if (!best || best.t.every((c) => c.copy != null) || best.s < base + 0.02) {
    if (onNote) onNote(`Library: ${lib.length} kits tried as starts - the copies of their kits stay (series ${(base * 100).toFixed(1)}%${best ? `, the best three with library kits ${(best.s * 100).toFixed(1)}%` : ''})`);
    return null;
  }
  if (onNote) onNote(`Library: ${lib.length} kits tried as starts - starting from ${best.t.map((c) => (c.copy != null ? 'a copy of theirs' : 'a library kit') + ' (' + (c.ids.join('/') || '-') + ')').join(', ')}: series ${(best.s * 100).toFixed(1)}% against ${(base * 100).toFixed(1)}% for the copies (${nShown} fights a pairing)`);
  return best.t.map((c) => c.genome);
}

// kitsRef.get(): the lineup's kits as they stand (only kits it has taken,
// never a candidate of a search still running) - what a checkpoint keeps.
// noCopies: their kits are only opponents, never a starting point - the
// lineup comes from the school sweep, so it is a lineup of its own.
const IDEAS = !(process.env.OPT_LU || '').split(',').includes('noideas');
// OPT_LU=v1: the Lineup flow as it was before the audit of 2026-11-20
// (4 rounds of short searches, library start on 20 fights from the newest
// kits, duplicates repaired at random, no mythic deal).
const LU_V1 = (process.env.OPT_LU || '').split(',').includes('v1');

// Duplicate effects between the kits made unique by measurement: each kit
// that shares an effect with an earlier one is repaired `tries` times (the
// repair draws a different replacement each time) and the variant that
// does best against their kits (n fights, the same for all) is kept.
async function uniqueLineupMeasured({ pool, space, opponentKits, genomes, tries, n }) {
  tries = tries || 6; n = n || 20;
  const taken = [], out = [], fixed = [];
  const seed0 = Math.floor(Math.random() * 1e9);
  for (let k = 0; k < genomes.length; k++) {
    const g = genomes[k];
    const dup = space.effects(g).filter((e) => taken.includes(e));
    let r = g;
    if (dup.length) {
      space.setBans(taken, []);
      const vs = [];
      for (let i = 0; i < tries; i++) vs.push(space.repair(clone(g), taken));
      space.setBans([], []);
      const uniq = [...new Map(vs.map((v) => [keyOf(v), v])).values()];
      let best = null;
      for (const v of uniq) {
        const row = rowOf(await measure(pool, opponentKits, v, n, seed0));
        const m = row.reduce((a, b) => a + b, 0);
        if (!best || m > best.m) best = { v, m };
      }
      r = best.v;
      fixed.push({ kit: k, effects: dup, tried: uniq.length });
    }
    space.effects(r).forEach((e) => taken.push(e));
    out.push(r);
  }
  return { genomes: out, fixed };
}

// Mythic deal: the Mythic is the scarcest piece of a lineup (Fate, Genesis,
// Infinite Loop... one kit each), and a kit searched with the others fixed
// never gives one up - so it stayed with whichever kit had it first (the
// copy of their LIGHTNING SHADOW kept Fate, which their FIRE FROST copy uses
// far better: 39/96/94 with it). Each kit is fought with every Mythic (a
// short screen, then the kit's best few again on more fights, the same
// fights for every kit), and the three different Mythics that give the best
// series go to the kits. The searches after it fit each kit to its Mythic.
async function dealMythics({ pool, space, opponentKits, genomes, n1, n2, keep, onNote, adaptBudget, adaptDeals, onProgress, stage, shouldStop, minKit }) {
  n1 = n1 || 10; n2 = n2 || 40; keep = keep || 3;
  const gr = groupsOf(opponentKits);
  const withMythic = (g, id) => {
    const x = clone(g);
    const cur = x.slots.mythic;
    let rf = null;
    if (cur && cur.rf) { const o = space.reforgeOptions(space.tpl[id], 'mythic'); if (o.idx.includes(cur.rf[0]) && o.stats.includes(cur.rf[1])) rf = cur.rf; }
    x.slots.mythic = { t: id, rf };
    return x;
  };
  const own = genomes.map((g) => (g.slots.mythic && g.slots.mythic.t) || null);
  const seedA = Math.floor(Math.random() * 1e9), seedB = Math.floor(Math.random() * 1e9);
  const opts = [];
  let fights = 0;
  for (let k = 0; k < genomes.length; k++) {
    const effs = space.effects(genomes[k]).filter((e, i, a) => !(genomes[k].slots.mythic && space.tpl[genomes[k].slots.mythic.t] && e === space.tpl[genomes[k].slots.mythic.t].effectId));
    const list = space.mythics.filter((id) => !effs.includes(space.tpl[id].effectId) && space.free(id));
    const sc = [];
    for (const id of list) {
      const g = withMythic(genomes[k], id);
      const row = rowOf(await measure(pool, opponentKits, g, n1, seedA));
      fights += n1 * opponentKits.length;
      sc.push({ id, g, row, m: row.reduce((a, b) => a + b, 0) });
    }
    sc.sort((a, b) => b.m - a.m);
    const top = sc.slice(0, keep);
    if (own[k] && !top.some((x) => x.id === own[k])) { const o = sc.find((x) => x.id === own[k]); if (o) top.push(o); }
    for (const x of top) { x.row = rowOf(await measure(pool, opponentKits, x.g, n2, seedB)); fights += n2 * opponentKits.length; }
    opts.push(top);
  }
  const eff = (id) => space.tpl[id].effectId;
  const name = (id) => (space.tpl[id] && (space.tpl[id].effectName || space.tpl[id].name)) || id;
  let best = null, cur = null;
  for (const a of opts[0] || []) for (const b of opts[1] || []) for (const c of opts[2] || []) {
    if (eff(a.id) === eff(b.id) || eff(a.id) === eff(c.id) || eff(b.id) === eff(c.id)) continue;
    // (minKit: kits below the minimum cost MINKIT_PEN points each point short)
    const s = seriesWinChance([a.row, b.row, c.row], gr) - (minKit > 0 ? MINKIT_PEN * [a, b, c].reduce((z, x) => z + Math.max(0, minKit - meanOf(x.row)), 0) : 0);
    if (!best || s > best.s) best = { s, t: [a, b, c] };
    if (a.id === own[0] && b.id === own[1] && c.id === own[2]) cur = s;
  }
  if (!best) return { genomes, fights, changed: false };
  // Adapt (adaptBudget > 0): a kit given another Mythic still has the lines
  // of the old one (Fate counts 99%+ lines x1.5, Genesis the effects), so
  // on the screen alone a move hardly ever wins (their FIRE FROST copy with
  // Fate: 13/85/46 as it is, 39/96/94 once searched with it). The best few
  // deals that move a Mythic get each moved kit searched with its new
  // Mythic held, then every deal is measured again on the same new fights.
  if (adaptBudget > 0) {
    // Options of each kit: as it is; with another kit's Mythic, searched
    // with it held (adaptBudget fights); with its best free Mythics of the
    // screen as they are. Every option measured on the same new fights,
    // then the best legal three (no Mythic twice, no effect twice, no
    // identity school twice) taken if it beats the kits as they are.
    const seedC = Math.floor(Math.random() * 1e9);
    const rowC = new Map();
    const rowAt = async (g) => { const key = keyOf(g); if (!rowC.has(key)) { rowC.set(key, rowOf(await measure(pool, opponentKits, g, n2 + 20, seedC))); fights += (n2 + 20) * opponentKits.length; } return rowC.get(key); };
    const options = [];
    for (let k = 0; k < 3; k++) {
      const list = [{ id: own[k], g: genomes[k], how: 'as it is' }];
      for (let j = 0; j < 3; j++) {
        if (j === k || !own[j]) continue;
        const id = own[j];
        const mine = space.effects(genomes[k]).filter((e) => !(own[k] && e === eff(own[k])));
        if (mine.includes(eff(id))) continue;
        const third = [0, 1, 2].find((x) => x !== k && x !== j);
        const bannedEffects = space.effects(genomes[third]).concat(space.effects(genomes[j]).filter((e) => e !== eff(id)), space.mythics.filter((x) => x !== id).map(eff));
        if (shouldStop && shouldStop()) break;
        // (the label keeps clear of "kit N": the page's checkpoint takes a
        // lineup kit from a label like that, and this is only a candidate)
        const label = `Mythic deal · ${name(id)} for kit #${k + 1}`, st = stage ? stage() : null;
        if (onNote) onNote(`Mythic deal: kit ${k + 1} searched with kit ${j + 1}'s ${name(id)} (${adaptBudget.toLocaleString('en-US')} fights)`);
        const r = await optimizeBuild({ pool, space, opponents: opponentKits, budget: adaptBudget, bannedEffects, bannedSchools: [], seeds: [], seedGenomes: [withMythic(genomes[k], id)], label, shouldStop,
          onProgress: onProgress ? (p) => onProgress(Object.assign(p, { kit: st })) : undefined });
        space.setBans([], []);
        fights += r.fights;
        list.push({ id, g: r.genome, how: `with kit ${j + 1}'s ${name(id)}` });
      }
      for (const x of (opts[k] || []).filter((x) => !own.includes(x.id)).slice(0, 2)) list.push({ id: x.id, g: x.g, how: `with ${name(x.id)}` });
      for (const o of list) { o.row = await rowAt(o.g); o.ids = await pool.run({ op: 'schools', genome: o.g }); o.effects = space.effects(o.g); }
      options.push(list);
    }
    if (onNote) options.forEach((l, k) => onNote(`Mythic deal - kit ${k + 1}: ${l.map((o) => `${o.how === 'as it is' ? name(o.id) : o.how} ${o.row.map((w) => Math.round(w * 100)).join('/')} (${o.ids.join('+')})`).join(' | ')}`));
    const pen = (rs) => (minKit > 0 ? MINKIT_PEN * rs.reduce((z, r) => z + Math.max(0, minKit - meanOf(r)), 0) : 0);
    const curS = seriesWinChance(options.map((l) => l[0].row), gr) - pen(options.map((l) => l[0].row));
    let pick = null;
    for (const a of options[0]) for (const b of options[1]) for (const c of options[2]) {
      const t = [a, b, c];
      if (new Set(t.map((x) => eff(x.id))).size < 3) continue;
      const e = t.flatMap((x) => x.effects), ids = t.flatMap((x) => x.ids);
      if (new Set(e).size < e.length || new Set(ids).size < ids.length) continue;
      const sr = seriesWinChance(t.map((x) => x.row), gr) - pen(t.map((x) => x.row));
      if (!pick || sr > pick.s) pick = { s: sr, t };
    }
    const moved = pick && pick.s > curS + 0.01 && pick.t.some((x, k) => x.id !== own[k]);
    if (onNote) onNote(`Mythic deal (${n2 + 20} fights a pairing, moves searched ${adaptBudget} fights a kit): ${moved ? pick.t.map((x, k) => `kit ${k + 1} ${x.how === 'as it is' ? name(x.id) : x.how}`).join(' / ') + ` - series ${(pick.s * 100).toFixed(1)}% against ${(curS * 100).toFixed(1)}%` : `the Mythics stay (${(curS * 100).toFixed(1)}%${pick ? `, best move ${(pick.s * 100).toFixed(1)}%` : ''})`}`);
    return { genomes: moved ? pick.t.map((x) => x.g) : genomes, fights, changed: moved };
  }
  const changed = cur == null || best.s > cur + 0.01;
  if (onNote) onNote(`Mythic deal (${n2} fights a pairing): ${changed ? `${best.t.map((x) => name(x.id)).join(' / ')} - series ${(best.s * 100).toFixed(1)}%` : 'the Mythics stay'}${cur != null ? ` (as they were ${(cur * 100).toFixed(1)}%)` : ''}`);
  return { genomes: changed ? best.t.map((x) => x.g) : genomes, fights, changed };
}
async function optimizeLineup({ pool, space, makeSpace, opponentKits, budget, onProgress, shouldStop, freeSchools, tuneBudget, onNote, together, kitsRef, noCopies, library, noExplain, noFinish, minKit }) {
  const kits = [];
  if (kitsRef) kitsRef.get = () => kits.map((k) => k && k.genome).filter(Boolean);
  const bannedEffects = [];
  const bannedSchools = [];
  // (several lineups: the copies come from the first)
  const primary = opponentKits.filter((k) => !k.lu);
  const oppSchools = await Promise.all(primary.map((k) => pool.run({ op: 'schools', build: k }).catch(() => [])));
  // Effects of each opposing kit's copy, kept for the kit that copies it.
  const oppEffects = primary.map((k) => { try { return space.effects(space.fromJb(k)); } catch (e) { return []; } });
  let stage = 0;
  // Scouting and the counter plan: every space the search uses leans on it.
  const scout = opponentKits.length ? await scoutLineup({ pool, opponentKits, n: 30, onNote }) : null;
  if (scout) {
    space.setCounter(scout.plan);
    if (makeSpace) { const mk = makeSpace; makeSpace = (sc) => { const s = mk(sc); s.setCounter(scout.plan); return s; }; }
  }
  const variants = (g) => (scout ? counterVariants(space, g, 4) : []);
  const buildBudget = Math.floor(budget * 0.45 / 3);
  // Free schools with enough fights: school sweep (30%), then each picked
  // school built in turn with the effects / schools of the kits before it
  // taken (15%), strongest first.
  const sweep = (freeSchools || noCopies) && makeSpace && budget >= 6000 && opponentKits.length;
  let picks = null;
  if (noCopies && library && library.length && opponentKits.length) picks = await libraryLineupStart({ pool, space, opponentKits, library, n: 60, shouldStop, onNote });
  if (sweep && !picks) {
    // (no copies: the kits come from the sweep alone - it gets 45% of the
    // fights, the rebuilds of the weakest kit (ideas) 10% instead of 20%)
    const sweepShare = noCopies ? 0.45 : 0.3;
    if (onNote) onNote(`School sweep: ${Math.floor(budget * sweepShare / (10 - (makeSpace.excluded || []).length))} fights per school against their kits (on average)`);
    picks = await sweepLineupSchools({ pool, makeSpace, opponentKits, budget: Math.floor(budget * sweepShare), onProgress, shouldStop, stage: () => ++stage, onNote, noCopies });
    picks.sort((a, b) => b.row.reduce((x, y) => x + y, 0) - a.row.reduce((x, y) => x + y, 0));
    if (onNote) onNote(`Picked: ${picks.map((x) => x.school).join(', ')} (series ${(seriesWinChance(picks.map((x) => x.row), groupsOf(opponentKits)) * 100).toFixed(1)}% on the sweep's fights)`);
  }
  for (let k = 0; k < 3 && picks; k++) {
    if (shouldStop && shouldStop()) break;
    const st = ++stage;
    const res = await optimizeBuild({
      pool, space: makeSpace(picks[k].school), opponents: opponentKits, budget: Math.floor(budget * 0.15 / 3), seeds: [], bannedEffects: bannedEffects.slice(), bannedSchools: bannedSchools.slice(),
      seedGenomes: [picks[k].genome], onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })), shouldStop, label: `Kit ${k + 1} (${picks[k].school})`,
    });
    kits.push(res);
    space.effects(res.genome).forEach((e) => bannedEffects.push(e));
    (await pool.run({ op: 'schools', genome: res.genome })).forEach((s) => bannedSchools.push(s));
  }
  // Together: the three kits are built side by side instead of one after
  // the other (where kit 1 takes the effects and schools it likes and
  // kits 2 and 3 make do with the rest). They start as copies of their
  // kits (made unique), then take turns in short searches - 4 rounds, the
  // kit that goes first changing each round - each scored by the series
  // win chance of the whole lineup with the other two as they are now.
  if (together && !picks) {
    let starts = (noCopies ? [] : primary.slice(0, 3)).map((k) => { try { return space.repair(space.fromJb(k), []); } catch (e) { return space.repair(space.themed(), []); } });
    while (starts.length < 3) starts.push(space.repair(space.themed(), []));
    const unique = async (gs) => (LU_V1 || !opponentKits.length ? uniqueLineup(space, gs) : await uniqueLineupMeasured({ pool, space, opponentKits, genomes: gs }));
    starts = (await unique(starts)).genomes;
    if (library && library.length && !noCopies && opponentKits.length) {
      const lt = await libraryTrio({ pool, space, opponentKits, starts, library, budget, onNote });
      if (lt) starts = (await unique(lt)).genomes;
    }
    // (the Mythics dealt out among the kits before the searches fit them)
    // (from 40,000 fights: the moves searched before they are judged, 4% a kit each)
    if (!LU_V1 && opponentKits.length && starts.length === 3 && budget >= 12000) {
      // (each move searched on 4% of the fights, 40,000 at most - at
      // 10,000,000 fights 4% was 400,000 a move and six of them ran for hours
      // with nothing in the log)
      if (onNote) onNote('Mythic deal: every kit fought with every Mythic');
      const md = await dealMythics({ pool, space, opponentKits, genomes: starts, onNote, shouldStop, stage: () => ++stage, onProgress, minKit,
        adaptBudget: budget >= 40000 ? Math.min(40000, Math.floor(budget * 0.04)) : 0 });
      starts = md.genomes;
    }
    starts.forEach((g) => kits.push({ genome: g }));
    const rows0 = [];
    for (const kit of kits) rows0.push(rowOf(await measure(pool, opponentKits, kit.genome, 30)));
    // Fewer, longer searches: a search of a few hundred fights is one or two
    // generations, and its final check costs more than the search itself
    // (a 15k Lineup was 20 such searches and ended on the copies, while one
    // 15k search of their FIRE FROST copy went 13/79/53 -> 38/95/90). A
    // round per ~6,000 fights a kit, 1 to 4 rounds. (OPT_LU=v1: 4 rounds)
    const rounds = LU_V1 ? 4 : Math.max(1, Math.min(4, Math.floor(budget * 0.45 / (3 * 6000)))), each = Math.max(300, Math.floor(budget * 0.45 / (3 * rounds)));
    if (onNote) onNote(`Kits built together: ${rounds} rounds, ${each} fights per kit each round`);
    for (let r = 0; r < rounds; r++) {
      for (let i = 0; i < 3; i++) {
        if (shouldStop && shouldStop()) break;
        const k = (r + i) % 3, st = ++stage;
        await polishKit({ pool, space, opponentKits, kits, rows: rows0, k, budget: each, shouldStop, minKit, noOppSeeds: noCopies, label: `Kit ${k + 1} · round ${r + 1}`,
          startGenomes: r === 0 ? [kits[k].genome, ...variants(kits[k].genome)] : undefined,
          onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
      }
    }
  }
  for (let k = 0; k < 3 && !picks && !together; k++) {
    if (shouldStop && shouldStop()) break;
    const reserved = freeSchools ? [] : oppSchools.slice(k + 1).flat().filter((x) => !(oppSchools[k] || []).includes(x));
    const reservedEffects = freeSchools ? [] : oppEffects.slice(k + 1).flat().filter((x) => !(oppEffects[k] || []).includes(x));
    const seedKits = noCopies ? [] : freeSchools ? opponentKits : (primary[k] ? [primary[k]] : []);
    const st = ++stage;
    const res = await optimizeBuild({
      pool, space, opponents: opponentKits, budget: buildBudget, bannedEffects: bannedEffects.concat(reservedEffects), bannedSchools: bannedSchools.concat(reserved),
      seeds: seedKits, onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })), shouldStop, label: `Kit ${k + 1}`,
    });
    kits.push(res);
    space.effects(res.genome).forEach((e) => bannedEffects.push(e));
    (await pool.run({ op: 'schools', genome: res.genome })).forEach((s) => bannedSchools.push(s));
  }

  // The lineup as it stood after each step (the final pick, finalPick).
  const snaps = [];
  const snap = () => { if (kits.length === 3 && kits.every((k) => k && k.genome)) snaps.push(kits.map((k) => k.genome)); };
  snap();
  const rows = [];
  for (const kit of kits) rows.push(rowOf(await measure(pool, opponentKits, kit.genome, 60)));

  const ideasStep = async () => {
    // Ideas (new builds): the weakest kit is built again in each school the
    // other kits leave free - each its own search led by that school, from
    // the library's kits of that school when there are some - and replaced
    // only when the lineup's series chance goes up on new fights. A build
    // of another school thrown into the kit's own search loses to the kit
    // that search has refined at once, however good it would be once worked
    // on; on its own it gets that work first. Before the polish, so an idea
    // taken is polished too. (OPT_LU=noideas: only with New builds, after
    // the polish, as before)
    if ((noCopies || IDEAS) && makeSpace && kits.length === 3 && opponentKits.length && !(shouldStop && shouldStop())) {
      const mean = (r) => r.reduce((a, b) => a + b, 0) / r.length;
      const k = [0, 1, 2].sort((a, b) => mean(rows[a]) - mean(rows[b]))[0];
      const taken = (await Promise.all([0, 1, 2].filter((x) => x !== k).map((x) => pool.run({ op: 'schools', genome: kits[x].genome })))).flat();
      const ranked = (picks && picks.ranked) || [];
      const own = (await pool.run({ op: 'schools', genome: kits[k].genome }))[0];
      // (no library kit of a school: the schools in random order)
      const free = Object.keys(SCHOOL_STAT).map((sc) => [Math.random(), sc]).sort((a, b) => a[0] - b[0]).map((x) => x[1])
        .filter((sc) => !taken.includes(sc) && sc !== own && !(makeSpace.excluded || []).includes(sc))
        .map((sc) => ({ sc, lib: ranked.filter((c) => c.school === sc && !c.ids.some((x) => taken.includes(x))) }))
        .sort((a, b) => (b.lib[0] ? mean(b.lib[0].row) : 0) - (a.lib[0] ? mean(a.lib[0].row) : 0)).slice(0, noCopies ? 5 : 4);
      const share = budget * (noCopies && picks ? 0.1 : 0.2);
      // (each school a search of 2,000 fights at least - fewer schools on a small budget)
      if (!LU_V1) free.splice(Math.max(1, Math.floor(share / 2000)));
      const per = Math.max(300, Math.floor(share / Math.max(1, free.length)));
      if (onNote) onNote(`Kit ${k + 1} is the weakest (${Math.round(mean(rows[k]) * 100)}% vs their kits): built again in ${free.map((x) => x.sc).join(', ')} (each on its own first, ${per} fights)`);
      for (const f of free) {
        if (shouldStop && shouldStop()) break;
        const st = ++stage;
        const r = await polishKit({ pool, space: makeSpace(f.sc), opponentKits, kits, rows, k, budget: per, shouldStop, minKit, fresh: true, noOppSeeds: true, strict: true,
          startGenomes: f.lib.slice(0, 3).map((c) => c.genome), label: `Rebuild kit ${k + 1} (${f.sc})`,
          onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
        if (onNote) onNote(`  ${f.sc}: series ${(r.after * 100).toFixed(1)}%${r.kept ? ' - kept' : ` (stays ${(r.before * 100).toFixed(1)}%)`}`);
      }
    }
  };
  if (IDEAS) { await ideasStep(); snap(); }
  if (kits.length === 3 && opponentKits.length) {
    // (one pass of longer searches below 120,000 fights - see the rounds above)
    const passes = LU_V1 || budget >= 120000 ? 2 : 1;
    const polishBudget = Math.max(0, Math.floor((budget * (noCopies || IDEAS ? 0.35 : 0.55) - 3 * opponentKits.length * 60) / (3 * passes)));
    for (let pass = 0; pass < passes && polishBudget >= 300; pass++) {
      for (let k = 0; k < 3; k++) {
        if (shouldStop && shouldStop()) break;
        const st = ++stage;
        await polishKit({ pool, space, opponentKits, kits, rows, k, budget: polishBudget, shouldStop, minKit, noOppSeeds: noCopies, label: `Polish kit ${k + 1}`,
          startGenomes: pass === 0 ? [kits[k].genome, ...variants(kits[k].genome)] : undefined,
          onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
      }
      snap();
    }
  }
  if (!IDEAS) { await ideasStep(); snap(); }
  // Counter hunt: their kit that beats every kit of ours. One kit of ours
  // (the one that loses to it least badly among the weakest) is searched
  // against that kit alone - from itself with bigger changes, the counter
  // plan in force, and the History kits that fit - and taken only if the
  // lineup's series chance goes up.
  if (kits.length === 3 && opponentKits.length && rows.length === 3 && !(shouldStop && shouldStop())) {
    const best = opponentKits.map((_, j) => Math.max(...rows.map((r) => r[j])));
    const j = best.indexOf(Math.min(...best));
    if (best[j] < 0.65) {
      const mean = (r) => r.reduce((a, b) => a + b, 0) / r.length;
      const k = [0, 1, 2].sort((a, b) => mean(rows[a]) - mean(rows[b]))[0];
      const others = [0, 1, 2].filter((x) => x !== k);
      const effs = others.flatMap((x) => space.effects(kits[x].genome));
      const schools = (await Promise.all(others.map((x) => pool.run({ op: 'schools', genome: kits[x].genome })))).flat();
      const lib = [];
      if (library && library.length) {
        const pick = await libraryLineupStart({ pool, space, opponentKits: [opponentKits[j]], library, n: 30, shouldStop });
        ((pick && pick.ranked) || []).filter((c) => !c.ids.some((x) => schools.includes(x))).slice(0, 4).forEach((c) => lib.push(c.genome));
      }
      if (onNote) onNote(`Counter hunt: ${opponentKits[j].name || `their kit ${j + 1}`} is the hardest for us (our best kit wins ${pctTxt(best[j])}) - kit ${k + 1} is searched against it${lib.length ? `, also from ${lib.length} History kits` : ''}`);
      space.setBans(effs, schools);
      const st = ++stage;
      const res = await optimizeBuild({ pool, space, opponents: [opponentKits[j]], budget: Math.floor(budget * 0.15), bannedEffects: effs, bannedSchools: schools,
        seeds: [], seedGenomes: [kits[k].genome, ...variants(kits[k].genome), ...lib], shouldStop, label: `Counter for ${opponentKits[j].name || 'their kit'}`,
        onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
      space.setBans([], []);
      const ids = await pool.run({ op: 'schools', genome: res.genome });
      const legal = !ids.some((x) => schools.includes(x)) && !space.effects(res.genome).some((e) => effs.includes(e));
      const newRow = rowOf(await measure(pool, opponentKits, res.genome, 60));
      const gr = groupsOf(opponentKits), before = seriesWinChance(rows, gr), after = seriesWinChance(rows.map((r, i) => (i === k ? newRow : r)), gr);
      const kept = legal && after > before;
      if (kept) { kits[k] = res; rows[k] = newRow; snap(); }
      if (onNote) onNote(`  counter ${ids.join('/') || '-'}: ${pctTxt(newRow[j])} vs ${opponentKits[j].name || 'their kit'}, series ${pctTxt(after)}${kept ? ' - kept' : ` (stays ${pctTxt(before)})`}`);
    }
  }
  // Kit rescue: the weakest kit, if it wins almost nothing (or less than minKit).
  if (kits.length === 3 && rows.length === 3 && opponentKits.length && !(shouldStop && shouldStop())) {
    const rk = await rescueKit({ pool, space, makeSpace, opponentKits, kits, rows, budget, minKit, library, shouldStop, onProgress, onNote, stage: () => ++stage });
    if (rk && rk.kept) snap();
  }
  if (tuneBudget > 0 && kits.length === 3) {
    await tuneLineupKits({ pool, space, opponentKits, kits, rows, ks: [0, 1, 2], budget: tuneBudget, shouldStop, onProgress, stage: () => ++stage });
    snap();
  }
  space.setCounter(null);
  // (noFinish: the caller measures the kits itself - a League)
  let L;
  if (noFinish) L = { kits: kits.map((k) => ({ genome: k.genome })) };
  else {
    const fp = FINAL_PICK && !(shouldStop && shouldStop()) ? await finalPick({ pool, space, opponentKits, snaps, budget, onNote, minKit }) : null;
    if (fp) fp.forEach((g, k) => { if (keyOf(g) !== keyOf(kits[k].genome)) kits[k] = { genome: g }; });
    L = await finishLineup(pool, opponentKits, kits, fp ? FINAL_N(budget, opponentKits) : 100);
  }
  if (opponentKits.length && !noExplain && !(shouldStop && shouldStop())) {
    if (onNote) onNote('Why, kit by kit (40 fights each):');
    L.explain = await explainLineup({ pool, kits: L.kits, opponentKits, n: 40, onNote });
  }
  if (scout) L.scout = { profiles: scout.profiles, plan: scout.plan.notes };
  return L;
}

// Kit rescue (Lineup): the weakest kit, when it wins almost nothing (a mean
// below RESCUE_MAX, or below minKit), searched again with the other two
// kits' effects and identity schools barred. The series win chance hardly
// moves while a kit loses every fight, so a search scored by it has no
// direction there (a third kit from scratch ended 0/0/0 in every school).
// This one is scored by each pairing's wins plus half the Health margin
// (how much of their Health it takes when it loses), the pairings weighted
// by how much a win there adds to the series - not the hardest of their
// kits (the counter hunt) but the ones the lineup gains most from. First
// a short search in every school the other kits leave free (and the kit's
// own, from itself), then the best two schools on the rest. The new kit is
// taken only on new fights: if the series goes up - or, with minKit, if
// the kit gets stronger and the series drops by at most MINKIT_TOL.
// (off: OPT_LU=norescue)
const RESCUE = !(process.env.OPT_LU || '').split(',').includes('norescue');
const RESCUE_MAX = 0.25, RESCUE_SHARE = 0.15, MINKIT_TOL = 0.03, MINKIT_PEN = 1;
const meanOf = (r) => r.reduce((a, b) => a + b, 0) / (r.length || 1);
async function rescueKit({ pool, space, makeSpace, opponentKits, kits, rows, budget, minKit, library, shouldStop, onProgress, onNote, stage }) {
  const pctTxt = (x) => `${(x * 100).toFixed(1)}%`;
  // (on by default since it aims at their weakest kit: 3/2/1 -> 0/43/0,
  // series 58.2% -> 64.4% on the same fights; searched against all three it
  // never changed a lineup)
  if (!RESCUE || !makeSpace || kits.length !== 3 || rows.length !== 3 || !opponentKits.length) return null;
  const k = [0, 1, 2].sort((a, b) => meanOf(rows[a]) - meanOf(rows[b]))[0];
  const limit = Math.max(RESCUE_MAX, minKit || 0);
  if (meanOf(rows[k]) >= limit) return null;
  // (at least 40,000 fights, up to 40% of a small budget: on 9,000 - a 60,000
  // Lineup - each school got ~500 and nothing was found)
  const share = Math.floor(Math.max(budget * RESCUE_SHARE, Math.min(budget * 0.4, 40000)));
  if (share < 3000) return null;
  const gr = groupsOf(opponentKits);
  const seriesWith = (row) => seriesWinChance(rows.map((r, i) => (i === k ? row : r)), gr);
  // Weights: the series gained by 10 points more wins in each pairing.
  const base = seriesWith(rows[k]);
  let w = opponentKits.map((_, j) => Math.max(1e-4, seriesWith(rows[k].map((x, i) => (i === j ? Math.min(1, x + 0.1) : x))) - base));
  const ws = w.reduce((a, b) => a + b, 0);
  w = w.map((x) => x / ws);
  const others = [0, 1, 2].filter((x) => x !== k);
  // The search aims at one of their kits: the one our other kits beat most
  // often (their weakest - a dead third kit searched against all three at
  // once won nothing anywhere; against their weakest alone it got going:
  // 0/19/0 with Frozen Wall, 0/51/0 with Briarskin). Wins plus half the
  // Health margin against it.
  const J = opponentKits.map((_, j) => j).sort((a, b) => others.reduce((z, x) => z + rows[x][b], 0) - others.reduce((z, x) => z + rows[x][a], 0))[0];
  const target = [opponentKits[J]];
  const scoreFn = (per) => (per[0].wins + 0.5) / (per[0].n + 1) + 0.5 * (per[0].n ? per[0].margin / per[0].n : 0);
  const effs = others.flatMap((x) => space.effects(kits[x].genome));
  const taken = (await Promise.all(others.map((x) => pool.run({ op: 'schools', genome: kits[x].genome })))).flat();
  const own = (await pool.run({ op: 'schools', genome: kits[k].genome }))[0];
  const free = Object.keys(SCHOOL_STAT).filter((sc) => !taken.includes(sc) && !(makeSpace.excluded || []).includes(sc));
  // (the kit's own school first: the dead kit came back in its own school, 3/2/1 -> 0/43/0)
  free.sort((a, b) => (b === own) - (a === own));
  // (History / shipped kits of each free school that fit the other kits)
  const libBy = {};
  if (library && library.length) {
    for (const g of libraryGenomes(space, library, 40)) {
      if (space.effects(g).some((e) => effs.includes(e))) continue;
      const ids = await pool.run({ op: 'schools', genome: g }).catch(() => []);
      if (!ids.length || ids.some((x) => taken.includes(x))) continue;
      (libBy[ids[0]] = libBy[ids[0]] || []).push(g);
    }
  }
  const names = opponentKits.map((o, j) => `${o.name || `their kit ${j + 1}`} ${Math.round(w[j] * 100)}%`).join(', ');
  if (onNote) onNote(`Kit rescue: kit ${k + 1} wins ${pctTxt(meanOf(rows[k]))} on average - searched again in ${free.length} free school${free.length === 1 ? '' : 's'} (${share} fights) against ${opponentKits[J].name || `their kit ${J + 1}`} (the kit of theirs ours beat most; series gain per pairing: ${names})`);
  const run = async (sc, seedGenomes, b, label) => {
    const st = stage ? stage() : 0;
    const sp = sc === own ? space : makeSpace(sc);
    const res = await optimizeBuild({ pool, space: sp, opponents: target, budget: b, bannedEffects: effs, bannedSchools: taken, seeds: [], seedGenomes, scoreFn, shouldStop, label,
      onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
    space.setBans([], []);
    return { sc, res, score: res.per ? scoreFn(res.per) : -1 };
  };
  // 1. a short search in every free school (the kit's own from itself)
  // (the kit's own school: half the fights in one search - in the tests it was
  // the only school that won anything, 3/2/1 -> 0/43/0 on ~20,000 fights;
  // the other schools a short look each)
  const hasOwn = free.includes(own);
  const ownShare = hasOwn ? Math.floor(share * 0.5) : 0;
  const probe = Math.max(600, Math.floor(share * (hasOwn ? 0.2 : 0.35) / Math.max(1, free.length - (hasOwn ? 1 : 0))));
  const tried = [];
  for (const sc of free) {
    if (shouldStop && shouldStop()) break;
    const seeds = (sc === own ? [kits[k].genome] : []).concat((libBy[sc] || []).slice(0, 3));
    const t = await run(sc, seeds, sc === own ? ownShare : probe, `Rescue kit ${k + 1} (${sc})`);
    tried.push(t);
    if (onNote) onNote(`  ${sc}: ${pctTxt(rowOf(t.res.per)[0])} vs ${opponentKits[J].name || `their kit ${J + 1}`}`);
  }
  // 2. the best two schools on the rest, each from where its probe ended
  tried.sort((a, b) => b.score - a.score);
  const rest = Math.max(0, share - ownShare - probe * (tried.length - (hasOwn ? 1 : 0)));
  const fin = [];
  for (const t of tried.slice(0, 2)) {
    if (shouldStop && shouldStop()) break;
    if (rest < 600) { fin.push(t); continue; }
    fin.push(await run(t.sc, [t.res.genome], Math.floor(rest / Math.min(2, tried.length)), `Rescue kit ${k + 1} (${t.sc}, longer)`));
  }
  fin.sort((a, b) => b.score - a.score);
  const best = fin[0];
  // (a kit that still wins nothing in any free school: an effect handed over)
  const dead = !best || rowOf(best.res.per)[0] < 0.3;
  if (dead) {
    const d = await donateEffect({ pool, space, opponentKits, kits, rows, k, budget: Math.floor(budget * DONATE_SHARE), minKit, scoreFn, target, shouldStop, onProgress, onNote, stage });
    // (a donation not taken: the best kit of the free schools is still measured below)
    if (d && d.kept) return d;
  }
  if (!best || keyOf(best.res.genome) === keyOf(kits[k].genome)) { if (onNote) onNote('  nothing new to take'); return { k, kept: false }; }
  const ids = await pool.run({ op: 'schools', genome: best.res.genome });
  const legal = !ids.some((x) => taken.includes(x)) && !space.effects(best.res.genome).some((e) => effs.includes(e));
  // On new fights, the old and the new kit on the same ones.
  const n = Math.round(Math.max(60, Math.min(200, share / 40))), seed0 = Math.floor(Math.random() * 1e9);
  const [o, nw] = await Promise.all([measure(pool, opponentKits, kits[k].genome, n, seed0), measure(pool, opponentKits, best.res.genome, n, seed0)]);
  const oldRow = rowOf(o), newRow = rowOf(nw);
  const before = seriesWith(oldRow), after = seriesWith(newRow);
  const minOk = minKit > 0 && meanOf(oldRow) < minKit && meanOf(newRow) > meanOf(oldRow) && after >= before - MINKIT_TOL;
  const kept = legal && (after > before || minOk);
  if (kept) { kits[k] = best.res; rows[k] = newRow; } else rows[k] = oldRow;
  if (onNote) onNote(`  kit ${k + 1} ${best.sc}: ${newRow.map(pctTxt).join(' / ')} (was ${oldRow.map(pctTxt).join(' / ')}), series ${pctTxt(after)}${kept ? (after > before ? ' - kept' : ` - kept for the kit minimum (series was ${pctTxt(before)})`) : ` (stays ${pctTxt(before)}${legal ? '' : ', not legal'})`}`);
  return { k, kept, before, after };
}

// Effect donation (kit rescue, when kit k wins nothing in any free school):
// the strong kits hold every key effect (Fate, Scorch, Briarskin, the
// Mythics), and the game allows each in one kit only. Each Legendary /
// Mythic effect of the other kits in turn: its holder gets its best
// replacement (replaceEffect), the item goes to kit k, and kit k is searched
// with it; the three are measured on the same new fights. The move with the
// best series is taken if the series goes up - or, with minKit, if kit k
// gets stronger and the series drops by at most MINKIT_TOL. Then once more
// while kit k is still below the minimum.
const DONATE_SHARE = 0.12;
async function donateEffect({ pool, space, opponentKits, kits, rows, k, budget, minKit, scoreFn, target, shouldStop, onProgress, onNote, stage }) {
  const pctTxt = (x) => `${(x * 100).toFixed(1)}%`;
  const gr = groupsOf(opponentKits);
  const others = [0, 1, 2].filter((x) => x !== k);
  const moves = [];
  for (const a of others) {
    for (const [slot, spec] of Object.entries(kits[a].genome.slots)) {
      const t = spec && spec.t && space.tpl[spec.t];
      if (t && t.effectId && ['legendary', 'mythic'].includes(String(t.rarity || '').toLowerCase())) moves.push({ a, slot, e: t.effectId, name: t.name || t.effectId });
    }
  }
  if (!moves.length || budget < 1500) return null;
  const per = Math.max(800, Math.floor(budget * 0.8 / moves.length));
  if (onNote) onNote(`  no free school wins - effect donation: ${moves.length} Legendary / Mythic effects of kits ${others.map((x) => x + 1).join(' and ')} tried in kit ${k + 1} (${per} fights each)`);
  let cur = { rows: rows.map((r) => r.slice()), genomes: kits.map((x) => x.genome) };
  let done = null;
  for (let pass = 0; pass < 2; pass++) {
    const tried = [];
    for (const m of moves) {
      if (shouldStop && shouldStop()) break;
      if (keyOf(cur.genomes[m.a].slots[m.slot]) === undefined || !cur.genomes[m.a].slots[m.slot] || cur.genomes[m.a].slots[m.slot].t == null || space.tpl[cur.genomes[m.a].slots[m.slot].t].effectId !== m.e) continue;
      const third = others.find((x) => x !== m.a);
      // 1. the holder without it
      const rep = await replaceEffect({ pool, space, genome: cur.genomes[m.a], effectId: m.e, opp: opponentKits, barred: space.effects(cur.genomes[third]).concat(space.effects(cur.genomes[k])), n1: 6, n2: 16, seed: Math.floor(Math.random() * 1e9) });
      if (!rep || !rep.genome) continue;
      // 2. kit k with it (the item in the same slot), searched
      const barred = space.effects(rep.genome).concat(space.effects(cur.genomes[third]));
      const schools = (await Promise.all([rep.genome, cur.genomes[third]].map((g) => pool.run({ op: 'schools', genome: g })))).flat();
      let seed = clone(cur.genomes[k]); seed.slots[m.slot] = clone(cur.genomes[m.a].slots[m.slot]);
      try { seed = space.repair(seed, barred); } catch (e) { continue; }
      const st = stage ? stage() : 0;
      const res = await optimizeBuild({ pool, space, opponents: target || opponentKits, budget: per, bannedEffects: barred, bannedSchools: schools, seeds: [], seedGenomes: [seed], scoreFn, shouldStop,
        label: `Kit ${k + 1} with ${m.name}`, onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
      space.setBans([], []);
      const ids = await pool.run({ op: 'schools', genome: res.genome });
      if (ids.some((x) => schools.includes(x)) || space.effects(res.genome).some((e) => barred.includes(e))) continue;
      tried.push({ m, donor: rep.genome, kit: res.genome, score: res.per ? scoreFn(res.per) : -1 });
    }
    // 3. the three best moves measured with the whole lineup on the same new fights
    tried.sort((x, y) => y.score - x.score);
    const n = 60, seed0 = Math.floor(Math.random() * 1e9);
    const base = await Promise.all(cur.genomes.map((g) => measure(pool, opponentKits, g, n, seed0)));
    const baseRows = base.map(rowOf), before = seriesWinChance(baseRows, gr);
    let pick = null;
    for (const t of tried.slice(0, 5)) {
      const gs = cur.genomes.slice(); gs[t.m.a] = t.donor; gs[k] = t.kit;
      const rs = baseRows.slice();
      rs[t.m.a] = rowOf(await measure(pool, opponentKits, t.donor, n, seed0));
      rs[k] = rowOf(await measure(pool, opponentKits, t.kit, n, seed0));
      const after = seriesWinChance(rs, gr);
      const minOk = minKit > 0 && meanOf(baseRows[k]) < minKit && meanOf(rs[k]) > meanOf(baseRows[k]) + 0.05 && after >= before - MINKIT_TOL;
      if (onNote) onNote(`    ${t.m.name} from kit ${t.m.a + 1}: kit ${k + 1} ${rs[k].map(pctTxt).join(' / ')}, kit ${t.m.a + 1} ${rs[t.m.a].map(pctTxt).join(' / ')}, series ${pctTxt(after)} (now ${pctTxt(before)})`);
      if ((after > before || minOk) && (!pick || after > pick.after)) pick = { t, gs, rs, after, before };
    }
    if (!pick) break;
    cur = { rows: pick.rs, genomes: pick.gs };
    done = { k, kept: true, before: done ? done.before : pick.before, after: pick.after };
    if (onNote) onNote(`  ${pick.t.m.name} goes from kit ${pick.t.m.a + 1} to kit ${k + 1} - series ${pctTxt(pick.after)}`);
    if (!(minKit > 0 && meanOf(pick.rs[k]) < minKit)) break;
  }
  if (!done && BUNDLE && !(shouldStop && shouldStop())) done = await donateBundle({ pool, space, opponentKits, cur, k, budget: Math.floor(budget * 1.5), minKit, scoreFn, shouldStop, onProgress, onNote, stage });
  if (!done) { if (onNote) onNote('  no donation pays off'); return { k, kept: false }; }
  cur.genomes.forEach((g, i) => { if (keyOf(g) !== keyOf(kits[i].genome)) kits[i] = { genome: g }; });
  cur.rows.forEach((r, i) => { rows[i] = r; });
  return done;
}

// Bundle donation (after the single moves): one key effect is not enough
// for a kit with nothing (Ice Shield cost its holder 4 points, but kit k
// with it alone still won nothing), so kit k gets every effect the other
// kits give up cheaply - each holder without it measured, the cheapest
// first while the holders lose at most BUNDLE_COST of series together -
// and is searched with all of them on most of the fights. Taken if the
// series goes up (or, with minKit, as in donateEffect).
// (off by default: the costs measured one by one are noise at this many
// fights and do not add up - in the test kit 1 fell to 23/80/17 and kit k
// still won nothing; OPT_LU=bundle: on)
const BUNDLE = (process.env.OPT_LU || '').split(',').includes('bundle');
const BUNDLE_COST = 0.05;
async function donateBundle({ pool, space, opponentKits, cur, k, budget, minKit, scoreFn, shouldStop, onProgress, onNote, stage }) {
  const pctTxt = (x) => `${(x * 100).toFixed(1)}%`;
  const gr = groupsOf(opponentKits);
  const others = [0, 1, 2].filter((x) => x !== k);
  const n = 40, seed0 = Math.floor(Math.random() * 1e9);
  const base = await Promise.all(cur.genomes.map((g) => measure(pool, opponentKits, g, n, seed0)));
  const baseRows = base.map(rowOf), before = seriesWinChance(baseRows, gr);
  // 1. the price of each effect: its holder with its best replacement
  const offers = [];
  for (const a of others) {
    for (const [slot, spec] of Object.entries(cur.genomes[a].slots)) {
      if (shouldStop && shouldStop()) break;
      const t = spec && spec.t && space.tpl[spec.t];
      if (!t || !t.effectId || !['legendary', 'mythic'].includes(String(t.rarity || '').toLowerCase())) continue;
      const third = others.find((x) => x !== a);
      const rep = await replaceEffect({ pool, space, genome: cur.genomes[a], effectId: t.effectId, opp: opponentKits, barred: space.effects(cur.genomes[third]).concat(space.effects(cur.genomes[k])), n1: 6, n2: 16, seed: seed0 + 11 });
      if (!rep || !rep.genome) continue;
      const row = rowOf(await measure(pool, opponentKits, rep.genome, n, seed0));
      const cost = before - seriesWinChance(baseRows.map((r, i) => (i === a ? row : r)), gr);
      offers.push({ a, slot, e: t.effectId, name: t.name || t.effectId, rep: rep.genome, cost });
    }
  }
  offers.sort((x, y) => x.cost - y.cost);
  // 2. the cheapest effects, one replacement per slot of each holder
  const take = [], usedSlot = new Set();
  let total = 0;
  for (const o of offers) {
    if (usedSlot.has(o.a + ':' + o.slot) || total + Math.max(0, o.cost) > BUNDLE_COST) continue;
    take.push(o); usedSlot.add(o.a + ':' + o.slot); total += Math.max(0, o.cost);
  }
  if (take.length < 2) { if (onNote) onNote(`  bundle: fewer than two effects are cheap enough (${offers.slice(0, 4).map((o) => `${o.name} ${pctTxt(o.cost)}`).join(', ')})`); return null; }
  // the holders with every taken slot replaced (each replacement found alone)
  const gs = cur.genomes.slice();
  for (const o of take) { const g = clone(gs[o.a]); g.slots[o.slot] = clone(o.rep.slots[o.slot]); gs[o.a] = g; }
  for (const a of others) { try { gs[a] = space.repair(gs[a], others.filter((x) => x !== a).flatMap((x) => space.effects(gs[x]))); } catch (e) { return null; } }
  if (onNote) onNote(`  bundle: ${take.map((o) => `${o.name} (kit ${o.a + 1}, ${pctTxt(o.cost)})`).join(', ')} to kit ${k + 1}, searched ${budget} fights`);
  // 3. kit k with all of them
  const barred = others.flatMap((x) => space.effects(gs[x]));
  const schools = (await Promise.all(others.map((x) => pool.run({ op: 'schools', genome: gs[x] })))).flat();
  let seed = clone(cur.genomes[k]);
  for (const o of take) seed.slots[o.slot] = clone(cur.genomes[o.a].slots[o.slot]);
  try { seed = space.repair(seed, barred); } catch (e) { return null; }
  const st = stage ? stage() : 0;
  const res = await optimizeBuild({ pool, space, opponents: opponentKits, budget, bannedEffects: barred, bannedSchools: schools, seeds: [], seedGenomes: [seed], scoreFn, shouldStop,
    label: `Kit ${k + 1} with the bundle`, onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
  space.setBans([], []);
  const ids = await pool.run({ op: 'schools', genome: res.genome });
  if (ids.some((x) => schools.includes(x)) || space.effects(res.genome).some((e) => barred.includes(e))) { if (onNote) onNote('  bundle: the kit came out illegal'); return null; }
  gs[k] = res.genome;
  const n2 = 80, s2 = Math.floor(Math.random() * 1e9);
  const oldRows = (await Promise.all(cur.genomes.map((g) => measure(pool, opponentKits, g, n2, s2)))).map(rowOf);
  const newRows = (await Promise.all(gs.map((g) => measure(pool, opponentKits, g, n2, s2)))).map(rowOf);
  const b = seriesWinChance(oldRows, gr), after = seriesWinChance(newRows, gr);
  const minOk = minKit > 0 && meanOf(oldRows[k]) < minKit && meanOf(newRows[k]) > meanOf(oldRows[k]) + 0.05 && after >= b - MINKIT_TOL;
  if (onNote) onNote(`    kit ${k + 1} ${newRows[k].map(pctTxt).join(' / ')}; ${others.map((x) => `kit ${x + 1} ${newRows[x].map(pctTxt).join(' / ')}`).join('; ')}; series ${pctTxt(after)} (now ${pctTxt(b)})`);
  if (!(after > b || minOk)) return null;
  cur.genomes = gs; cur.rows = newRows;
  return { k, kept: true, before: b, after };
}

// Fine-tunes kits ks of a lineup (tune.js) with the other kits fixed.
async function tuneLineupKits({ pool, space, opponentKits, kits, rows, ks, budget, shouldStop, onProgress, stage }) {
  const each = Math.floor(budget / ks.length);
  for (const k of ks) {
    if (shouldStop && shouldStop()) break;
    const others = [0, 1, 2].filter((x) => x !== k && kits[x]);
    const effs = others.flatMap((x) => space.effects(kits[x].genome));
    const schools = (await Promise.all(others.map((x) => pool.run({ op: 'schools', genome: kits[x].genome })))).flat();
    space.setBans(effs, schools);
    // Scored by the average over their kits (the series chance amplifies
    // the noise of small samples; the polish already shaped the kit for it).
    const tuner = new Tuner({ pool, space, target: { kind: 'pvp', opponents: opponentKits }, bannedEffects: effs, bannedSchools: schools });
    const st = stage();
    const r = await tuner.run(kits[k].genome, each, (p) => onProgress && onProgress({ label: `Tune kit ${k + 1}`, kit: st, gen: p.round, fights: p.fights, budget: each, tuning: true, accepted: p.accepted, best: p.genome }), shouldStop);
    kits[k] = Object.assign({}, kits[k], { genome: r.genome, scan: r.scan, changes: r.changes });
    rows[k] = rowOf(await measure(pool, opponentKits, r.genome, 60));
  }
  // (the bans were the last kit's: the space is shared with what follows)
  space.setBans([], []);
}

// No Legendary / Mythic effect (pet carry included) in two kits: later
// kits give up what an earlier kit has. Returns the fixed genomes and what
// was changed, for lineups made before the rule was enforced everywhere.
function uniqueLineup(space, genomes) {
  const taken = [];
  const fixed = [];
  const out = genomes.map((g, k) => {
    const before = space.effects(g);
    const dup = before.filter((e) => taken.includes(e));
    let r = g;
    if (dup.length) {
      space.setBans(taken, []);
      r = space.repair(clone(g), taken);
      space.setBans([], []);
      fixed.push({ kit: k, effects: dup });
    }
    space.effects(r).forEach((e) => taken.push(e));
    return r;
  });
  return { genomes: out, fixed };
}

// Rows of the win matrix (kit vs each opposing kit) with a small prior.
const rowOf = (per) => per.map((x) => (x.wins + 0.5) / (x.n + 1));
const measure = (pool, opponentKits, genome, n, seed0) => Promise.all(opponentKits.map((opp, i) =>
  pool.run(seed0 != null ? { op: 'eval', genome, opponent: opp, n, seed0: seed0 + i * 100003 } : { op: 'eval', genome, opponent: opp, n }).then((r) => ({ n: r.n, wins: r.wins, margin: r.margin }))));
// A searched lineup kit replaces the old one only on new fights (off: OPT_SEARCH=nofair).
const FAIR = !(process.env.OPT_SEARCH || '').split(',').includes('nofair');

// Searches kit k again, the other kits fixed, scored by the lineup's
// series win chance. fresh: start without the current kit k (only the
// opponent's kits and new school mixes). The result replaces kit k only
// if the series chance does not drop (always when fresh is asked for and
// the old kit is not better).
// goal (0..1): the series chance to aim at instead of the highest - kits
// scored by how close the lineup's series comes to it (Target series).
async function polishKit({ pool, space, opponentKits, kits, rows, k, budget, shouldStop, label, onProgress, fresh, noOppSeeds, startGenomes, strict, goal, minKit }) {
  const others = [0, 1, 2].filter((x) => x !== k && kits[x]);
  const effs = others.flatMap((x) => space.effects(kits[x].genome));
  const schools = (await Promise.all(others.map((x) => pool.run({ op: 'schools', genome: kits[x].genome })))).flat();
  // (minKit: a kit below the minimum costs the lineup MINKIT_PEN series
  // points per point it is short - the search keeps every kit playable
  // instead of handing all the key effects to two kits)
  const seriesRaw = (row) => seriesWinChance(rows.map((r, i) => (i === k ? row : r)), groupsOf(opponentKits));
  const seriesWith = minKit > 0 && goal == null ? (row) => seriesRaw(row) - MINKIT_PEN * Math.max(0, minKit - meanOf(row)) : seriesRaw;
  // (the margin weighs more near a sure series, as in scoreOf)
  const scoreFn = goal != null ? (per) => -Math.abs(seriesWith(rowOf(per)) - goal)
    : (per) => { const sr = seriesWith(rowOf(per)); return sr + (0.03 + 0.12 * Math.max(0, Math.min(1, (sr - 0.85) / 0.15))) * per.reduce((s, x) => s + (x.n ? x.margin / x.n : 0), 0) / per.length; };
  // (better: higher series, or with a goal closer to it)
  const better = (a, b) => (goal != null ? Math.abs(a - goal) < Math.abs(b - goal) : a > b);
  // (a build not fought yet - every one so far broke the school rule - has no series)
  scoreFn.series = (per) => (per ? seriesWith(rowOf(per)) : undefined);
  const before = seriesWith(rows[k]);
  // A kit that shares an identity school (archetype) with another kit -
  // a lineup resumed or continued from older kits - breaks the rule, so
  // it is replaced by the search's legal build whatever the series says.
  const mine = await pool.run({ op: 'schools', genome: kits[k].genome });
  const illegal = mine.some((x) => schools.includes(x)) || space.effects(kits[k].genome).some((e) => effs.includes(e));
  const res = await optimizeBuild({
    pool, space, opponents: opponentKits, budget, bannedEffects: effs, bannedSchools: schools,
    seedGenomes: startGenomes || (fresh ? [] : [kits[k].genome]), seeds: noOppSeeds ? [] : opponentKits, scoreFn, shouldStop, label, onProgress,
  });
  let newRow = rowOf(res.per);
  const resSchools = await pool.run({ op: 'schools', genome: res.genome });
  const legal = !resSchools.some((x) => schools.includes(x));
  if (FAIR && legal && !illegal && keyOf(res.genome) !== keyOf(kits[k].genome)) {
    // The search's own fights flatter its winner (the best of many noisy
    // builds): the old and the new kit are measured again on the same new
    // fights, and the new one is taken only if it does better there.
    // Kit reruns (5 runs each, series on 300 fights a pairing): 67.7% with
    // this, 66.9% without.
    // (aiming at a series: at least 100 fights a pairing, the goal is a
    // point to land on, not just "better")
    const n = Math.round(Math.max(goal != null ? 100 : 40, Math.min(200, budget / 25))), seed0 = Math.floor(Math.random() * 1e9);
    const [o, w] = await Promise.all([measure(pool, opponentKits, kits[k].genome, n, seed0), measure(pool, opponentKits, res.genome, n, seed0)]);
    const oldRow = rowOf(o);
    newRow = rowOf(w);
    const b = seriesWith(oldRow), a = seriesWith(newRow);
    const kept = better(a, b);
    if (kept) { kits[k] = res; rows[k] = newRow; } else rows[k] = oldRow;
    return { kept, before: b, after: a, illegal };
  }
  const kept = legal && (illegal || (goal != null ? better(seriesWith(newRow), before) : strict ? seriesWith(newRow) > before : seriesWith(newRow) >= before));
  if (kept) { kits[k] = res; rows[k] = newRow; }
  return { kept, before, after: seriesWith(newRow), illegal };
}

// Matrix for the result: more fights per pairing.
async function finishLineup(pool, opponentKits, kits, n) {
  n = n || 100;
  const matrix = await Promise.all(kits.map((kit) => Promise.all(opponentKits.map((opp) =>
    pool.run({ op: 'eval', genome: kit.genome, opponent: opp, n }).then((r) => r.wins / r.n)))));
  kits.forEach((kit, i) => { kit.winRate = matrix[i].reduce((a, b) => a + b, 0) / (matrix[i].length || 1); });
  const gr = groupsOf(opponentKits), gs = [...new Set(gr)];
  // (several lineups: the series chance against each, in their order)
  const seriesBy = gs.length > 1 ? gs.map((g) => seriesWinChance(matrix.map((r) => r.filter((_, i) => gr[i] === g)))) : null;
  return { kits, matrix, series: seriesWinChance(matrix, gr), seriesBy, n, se: seriesSE(matrix, gr, n) };
}

// Standard error of a series win chance from a matrix measured on n fights
// a pairing (each pairing redrawn from its own measured win rate).
function seriesSE(matrix, groups, n) {
  if (!matrix.length || !n) return null;
  const xs = [];
  for (let b = 0; b < 200; b++) {
    const m = matrix.map((r) => r.map((w) => { let c = 0; for (let i = 0; i < n; i++) if (Math.random() < w) c++; return c / n; }));
    xs.push(seriesWinChance(m, groups));
  }
  const mu = xs.reduce((a, x) => a + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / (xs.length - 1));
}

// Final pick (Lineup): the lineup as it stood after each step of the
// search, and every legal mix of those kits (no identity school or effect
// twice), measured on the same new fights; the best series is kept. The
// search's own fights flatter whatever it ended on - a polish taken on a
// lucky measure, a tune that fits its seeds. The kept lineup is then
// measured again on other new fights (finishLineup), so the series it
// reports is not the best of many noisy numbers. (off: OPT_LU=nofinal)
const FINAL_PICK = !(process.env.OPT_LU || '').split(',').includes('nofinal');
const FINAL_N = (budget, opp) => Math.round(Math.max(100, Math.min(300, budget * 0.03 / (3 * Math.max(1, opp.length)))));
async function finalPick({ pool, space, opponentKits, snaps, budget, onNote, minKit }) {
  const uniq = [...new Map(snaps.map((t) => [t.map(keyOf).join('|'), t])).values()];
  if (uniq.length < 2) return null;
  const kitMap = new Map();
  for (const t of uniq) for (const g of t) kitMap.set(keyOf(g), g);
  const keys = [...kitMap.keys()];
  const n = Math.round(Math.max(60, Math.min(200, budget * 0.04 / (keys.length * Math.max(1, opponentKits.length)))));
  const seed0 = Math.floor(Math.random() * 1e9);
  const info = await Promise.all(keys.map(async (k) => {
    const g = kitMap.get(k);
    const [m, sc] = await Promise.all([measure(pool, opponentKits, g, n, seed0), pool.run({ op: 'schools', genome: g }).catch(() => [])]);
    return { k, g, row: m.map((x) => x.wins / x.n), schools: sc, fx: space.effects(g) };
  }));
  const gr = groupsOf(opponentKits);
  const clash = (a, b) => a.schools.some((x) => b.schools.includes(x)) || a.fx.some((e) => b.fx.includes(e));
  const byKey = new Map(info.map((x) => [x.k, x]));
  const last = uniq[uniq.length - 1].map((g) => byKey.get(keyOf(g)));
  // (minKit: lineups whose every kit wins at least minKit on average come
  // first, when there is one; the best series among them)
  const okKits = (t) => !(minKit > 0) || t.every((x) => meanOf(x.row) >= minKit);
  let best = { t: last, s: seriesWinChance(last.map((x) => x.row), gr), ok: okKits(last) };
  const lastS = best.s;
  for (let i = 0; i < info.length; i++) for (let j = i + 1; j < info.length; j++) {
    if (clash(info[i], info[j])) continue;
    for (let l = j + 1; l < info.length; l++) {
      if (clash(info[i], info[l]) || clash(info[j], info[l])) continue;
      const t = [info[i], info[j], info[l]], s = seriesWinChance(t.map((x) => x.row), gr), ok = okKits(t);
      if ((ok && !best.ok) || (ok === best.ok && s > best.s)) best = { t, s, ok };
    }
  }
  // (kept in the places of the last lineup's kits where they are the same)
  const pctTxt = (x) => `${(x * 100).toFixed(1)}%`;
  const out = last.slice();
  const rest = best.t.filter((x) => !out.includes(x));
  for (let i = 0; i < 3; i++) if (!best.t.includes(out[i])) out[i] = rest.shift();
  if (onNote && minKit > 0 && !best.ok) onNote(`Final pick: no lineup along the way has every kit at ${Math.round(minKit * 100)}% or more - the best series is kept`);
  if (onNote) onNote(best.s <= lastS && best.ok === okKits(last) ? `Final pick: the lineup it ended on stays (${pctTxt(lastS)}; ${uniq.length} lineups along the way, ${keys.length} kits, ${n} fights a pairing)`
    : `Final pick: ${pctTxt(best.s)} against ${pctTxt(lastS)} for the lineup it ended on (${uniq.length} lineups along the way, ${keys.length} kits, ${n} fights a pairing) - kit${out.filter((x, i) => x !== last[i]).length > 1 ? 's' : ''} ${out.map((x, i) => (x !== last[i] ? i + 1 : null)).filter(Boolean).join(', ')} from earlier in the search`);
  return out.map((x) => x.g);
}

// Target series (Lineup vs Lineup): a lineup whose series win chance
// against theirs is as close as it gets to goal (0..1) - e.g. 0.4, one that
// loses 6 series in 10. Starts from startGenomes (your lineup) or copies
// of their kits (a mirror is near 50%), then kit after kit is searched
// again, scored by how close the series comes to goal, the other two
// fixed; a kit is replaced only when the series gets closer on new fights.
// Stops when the series is within 2 points (60 fights a pairing) or the
// fights run out; the result is measured as any lineup (100 a pairing).
async function targetLineup({ pool, space, opponentKits, goal, budget, startGenomes, shouldStop, onProgress, onNote, kitsRef, until, cap }) {
  const pctTxt = (x) => `${(x * 100).toFixed(1)}%`;
  let genomes = (startGenomes || []).slice(0, 3);
  if (genomes.length < 3) genomes = opponentKits.slice(0, 3).map((kit) => { try { return space.repair(space.fromJb(kit), []); } catch (e) { return space.repair(space.themed(), []); } });
  while (genomes.length < 3) genomes.push(space.repair(space.themed(), []));
  const kits = uniqueLineup(space, genomes).genomes.map((genome) => ({ genome }));
  if (kitsRef) kitsRef.get = () => kits.map((x) => x.genome);
  const gr = groupsOf(opponentKits), N = 100, TOL = 0.02;
  const rows = [];
  const stop = () => !!(shouldStop && shouldStop());
  // The whole lineup on new fights (N a pairing): the rows the kits are
  // searched against and what "how close" is judged on.
  let used = 0, s = null;
  const remeasure = async (n = N) => {
    const seed0 = Math.floor(Math.random() * 1e9);
    const rs = await Promise.all(kits.map((kit) => measure(pool, opponentKits, kit.genome, n, seed0)));
    rs.forEach((r, i) => { rows[i] = rowOf(r); });
    used += 3 * opponentKits.length * n;
    return seriesWinChance(rows, gr);
  };
  // (the fights of the whole run and the series so far, for the progress)
  const prog = (p) => onProgress && onProgress(Object.assign({}, p, { fights: used + (p.fights || 0), budget: until ? null : budget, series: s, kit: undefined }));
  s = await remeasure();
  if (onNote) onNote(`Start: series ${pctTxt(s)} (${startGenomes && startGenomes.length >= 3 ? 'your lineup' : 'copies of their kits'}, ${N} fights a pairing), aiming at ${pctTxt(goal)}${until ? ' - until it gets there (within 2 points, checked again on new fights) or you stop it' : ''}`);
  // The closest lineup so far (each kit's genome), returned at the end.
  let best = { off: Math.abs(s - goal), genomes: kits.map((x) => x.genome) };
  // Until: Fights is the size of a round (each kit gets a ninth of it, as
  // before); 3 rounds without getting closer and the next ones are half
  // as big again (bigger steps; at most 8 times), and every 6th such round
  // the kit furthest off starts again from bigger changes.
  let per = Math.max(300, Math.floor(budget / 9));
  let rounds = 0, stale = 0, reached = false;
  const more = () => (until ? (!cap || used < cap) : used < budget && rounds < 8);
  while (more() && !stop() && !reached) {
    rounds++;
    const startOf = (k) => (until && stale >= 6 && stale % 6 === 0 ? [kits[k].genome, ...counterVariants(space, kits[k].genome, 4)] : undefined);
    for (let k = 0; k < 3 && !stop() && (until ? (!cap || used < cap) : used < budget); k++) {
      const b = until ? per : Math.min(per, Math.max(200, budget - used));
      const base = used;
      const r = await polishKit({ pool, space, opponentKits, kits, rows, k, budget: b, shouldStop, goal, label: `Kit ${k + 1} toward ${pctTxt(goal)}${until ? ` · round ${rounds}` : ''}`, startGenomes: startOf(k), onProgress: (p) => prog(Object.assign({}, p, { fights: (p.fights || 0) + base - used })) });
      used = base + b + 2 * opponentKits.length * Math.round(Math.max(100, Math.min(200, b / 25)));
      if (onNote) onNote(`  kit ${k + 1}: series ${pctTxt(r.before)} -> ${pctTxt(r.after)}${r.kept ? ' - kept' : ' (kept the old kit)'}`);
      if (Math.abs(r.after - goal) <= TOL && r.kept) break;
    }
    s = await remeasure();
    let off = Math.abs(s - goal);
    // (close enough: checked again on twice as many new fights - one lucky
    // measurement does not end the run)
    if (until && off <= TOL && !stop()) {
      const s2 = await remeasure(2 * N);
      if (onNote) onNote(`Round ${rounds}: series ${pctTxt(s)} - checked again on ${2 * N} fights a pairing: ${pctTxt(s2)}`);
      s = (s + 2 * s2) / 3;
      off = Math.abs(s - goal);
      if (off <= TOL) reached = true;
    } else if (onNote) onNote(`Round ${rounds}: series ${pctTxt(s)} on new fights${off < best.off ? ' - the closest so far' : ''}${until ? ` (${used.toLocaleString('en-US')} fights so far)` : ''}`);
    if (off < best.off) { best = { off, genomes: kits.map((x) => x.genome) }; stale = 0; } else stale++;
    if (until && stale && stale % 3 === 0 && per < budget * 8 / 9) { per = Math.min(Math.round(per * 1.5), Math.round(budget * 8 / 9)); if (onNote) onNote(`  no closer for ${stale} rounds - ${per} fights a kit from now on`); }
    prog({ label: `Round ${rounds}: series ${pctTxt(s)}` });
  }
  if (until && reached && onNote) onNote(`Reached: series ${pctTxt(s)} for a target of ${pctTxt(goal)} after ${rounds} round(s), ${used.toLocaleString('en-US')} fights`);
  if (until && !reached && cap && used >= cap && onNote) onNote(`The fights limit (${cap.toLocaleString('en-US')}) is used up before the target - the closest lineup is kept`);
  best.genomes.forEach((g, i) => { kits[i] = { genome: g }; });
  const L = await finishLineup(pool, opponentKits, kits);
  // Reached: the last measurement (100 new fights a pairing) is one more
  // sample of the same lineup, not a verdict of its own - alone it said
  // 57.6% for a lineup just measured at 61.4% on three times the fights
  // and still marked reached. The series reported is all of them together.
  if (until && reached) { L.seriesLast = L.series; L.series = (3 * s + L.series) / 4; }
  L.goal = goal;
  L.reached = reached;
  L.rounds = rounds;
  L.used = used;
  if (onNote && L.seriesLast != null) onNote(`Target ${pctTxt(goal)}: ${pctTxt(L.seriesLast)} on another ${N} fights a pairing - ${pctTxt(L.series)} over all the checks of this lineup`);
  else if (onNote) onNote(`Target ${pctTxt(goal)}: series ${pctTxt(L.series)} on another ${N} fights a pairing${Math.abs(L.series - goal) > 0.05 ? (until ? ' - stopped before it got there' : ' - not closer than this with the fights given (more Fights, Until it gets there, or try again)') : ''}`);
  return L;
}

// Counter search (Lineup vs Lineup, long runs): instead of refining copies
// of their kits, every school is built on its own against each of their
// kits in turn (a short search led by that school, against that kit
// alone; their kit of that school and History kits of it as starts), so
// the log shows who can beat whom. Every such counter and the copies of
// their kits are then measured against all their kits, the three with
// different identity schools and no shared effect that give the best
// series are picked, and the lineup is polished and tuned on the series.
// Why: against a top lineup (VAMPIRE EXECUTE / LIGHTNING SHADOW / FIRE
// FROST) the copies gave 55-56% after 300 fights and after 9 hours; their
// VAMPIRE beat every other school built against it (0%), but LIGHTNING
// SHADOW lost 94% to a lightning counter where the copy won 62%.
async function counterLineup({ pool, space, makeSpace, opponentKits, budget, tuneBudget, shouldStop, onProgress, onNote, kitsRef, library, noCopies }) {
  // noCopies: their kits are opponents only - no counter starts from one,
  // no copy of one is a candidate, and the library (it holds top kits,
  // theirs among them) is left out.
  if (noCopies) library = null;
  const stop = () => !!(shouldStop && shouldStop());
  const note = (x) => onNote && onNote(x);
  const gr = groupsOf(opponentKits);
  const schools = Object.keys(SCHOOL_STAT).filter((sc) => !(makeSpace.excluded || []).includes(sc));
  const T = opponentKits.length;
  const per = Math.max(400, Math.floor(budget * 0.6 / (schools.length * T)));
  const oppSchools = await Promise.all(opponentKits.map((k) => pool.run({ op: 'schools', build: k }).catch(() => [])));
  let stage = 0;
  // (library kits by their first identity school: starts of that school's counters)
  const libBySchool = {};
  for (const g of libraryGenomes(space, library, 40)) { const sc = (await pool.run({ op: 'schools', genome: g }).catch(() => []))[0]; if (sc) (libBySchool[sc] = libBySchool[sc] || []).push(g); }
  // (what each of their kits deals: a counter's defensive lines follow it)
  let profs = null;
  try { profs = (await scoutLineup({ pool, opponentKits, n: 20 })).profiles; } catch (e) { /* the default core */ }
  const physOf = (j) => { const sh = (profs && profs[j] && profs[j].shares) || {}; return (sh.attack || 0) + (sh.execute || 0) + (sh.thorn || 0); };
  note(`Counter search: each of ${schools.length} schools built against each of their ${T} kits (${per} fights each), then the best three by series`);
  const cands = [];
  const table = {};
  for (const sc of schools) {
    if (stop()) break;
    table[sc] = [];
    for (let j = 0; j < T && !stop(); j++) {
      const sp = makeSpace(sc);
      if (PHYS_CORE && physOf(j) >= 0.6) sp.coreOver = ['health', 'dodgeRating', 'blockRating'];
      const starts = [];
      // (their kit of that school, and History kits of it, as starts)
      if (!noCopies && ((oppSchools[j] || [])[0] === sc || oppSchools.some((x) => (x || [])[0] === sc))) {
        opponentKits.forEach((k, i) => { if ((oppSchools[i] || [])[0] === sc) { try { starts.push(sp.repair(sp.fromJb(k), [])); } catch (e) { /* not convertible */ } } });
      }
      (libBySchool[sc] || []).slice(0, 3).forEach((g) => { try { starts.push(sp.repair(clone(g), [])); } catch (e) { /* not for this space */ } });
      const st = ++stage;
      const r = await optimizeBuild({ pool, space: sp, opponents: [opponentKits[j]], budget: per, seeds: [], seedGenomes: starts.length ? starts : undefined, bannedEffects: [], bannedSchools: [],
        shouldStop, label: `Counter ${sc} vs ${opponentKits[j].name || 'their kit ' + (j + 1)}`, onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st, quiet: true })) });
      cands.push({ genome: r.genome, school: sc, target: j });
      table[sc][j] = r.winRate;
    }
    note(`  ${sc}: ${table[sc].map((w, j) => `${(w * 100).toFixed(0)}% vs ${opponentKits[j].name || 'kit ' + (j + 1)}`).join(', ')}`);
  }
  // Copies of their kits are candidates too (a copy is often the best a
  // school does against the others).
  if (!noCopies) opponentKits.forEach((k, i) => { if (k.lu) return; try { cands.push({ genome: space.repair(space.fromJb(k), []), school: (oppSchools[i] || [])[0] || null, target: null, copy: true }); } catch (e) { /* not convertible */ } });
  // (and the library's kits, as they are)
  Object.entries(libBySchool).forEach(([sc, gs]) => gs.slice(0, 3).forEach((g) => cands.push({ genome: g, school: sc, target: null, lib: true })));
  // Every candidate against all their kits on the same new fights.
  const N = 60, seed0 = Math.floor(Math.random() * 1e9);
  for (const c of cands) {
    if (stop()) break;
    c.row = rowOf(await measure(pool, opponentKits, c.genome, N, seed0));
    c.ids = await pool.run({ op: 'schools', genome: c.genome });
    c.effects = space.effects(c.genome);
  }
  const ok = cands.filter((c) => c.row);
  let best = null;
  for (let a = 0; a < ok.length; a++) for (let b = a + 1; b < ok.length; b++) for (let c = b + 1; c < ok.length; c++) {
    const t = [ok[a], ok[b], ok[c]];
    const ids = t.flatMap((x) => x.ids);
    if (new Set(ids).size < ids.length) continue;
    const ef = t.flatMap((x) => x.effects);
    if (new Set(ef).size < ef.length) continue;
    const sr = seriesWinChance(t.map((x) => x.row), gr);
    if (!best || sr > best.s) best = { s: sr, t };
  }
  if (!best) {
    // (no three without a shared school or effect: the best by series, made unique)
    const top = ok.slice().sort((x, y) => y.row.reduce((p, q) => p + q, 0) - x.row.reduce((p, q) => p + q, 0)).slice(0, 3);
    best = { s: null, t: top };
  }
  const desc = (c) => `${c.lib ? 'library kit ' + (c.school || '').toUpperCase() : c.copy ? 'copy of their ' + (c.school || 'kit').toUpperCase() : c.school + ' counter to ' + (opponentKits[c.target].name || 'kit ' + (c.target + 1))}`;
  note(`Picked: ${best.t.map(desc).join(' / ')}${best.s != null ? ` - series ${(best.s * 100).toFixed(1)}% on ${N} fights a pairing` : ''}`);
  const genomes = uniqueLineup(space, best.t.map((x) => clone(x.genome))).genomes;
  const kits = genomes.map((g) => ({ genome: g }));
  if (kitsRef) kitsRef.get = () => kits.map((k) => k.genome);
  const rows = [];
  for (const k of kits) rows.push(rowOf(await measure(pool, opponentKits, k.genome, N)));
  // Polish on the series (each kit in turn, two passes), then tune.
  const polishBudget = Math.max(300, Math.floor(budget * 0.4 / 6));
  for (let pass = 0; pass < 2 && !stop(); pass++) {
    for (let k = 0; k < 3 && !stop(); k++) {
      const st = ++stage;
      const r = await polishKit({ pool, space, opponentKits, kits, rows, k, budget: polishBudget, shouldStop, noOppSeeds: true, label: `Polish kit ${k + 1}`,
        onProgress: (p) => onProgress && onProgress(Object.assign(p, { kit: st })) });
      note(`  polish kit ${k + 1}: series ${(r.before * 100).toFixed(1)}% -> ${(r.after * 100).toFixed(1)}%${r.kept ? ' - kept' : ''}`);
    }
  }
  if (tuneBudget > 0 && !stop()) await tuneLineupKits({ pool, space, opponentKits, kits, rows, ks: [0, 1, 2], budget: tuneBudget, shouldStop, onProgress, stage: () => ++stage });
  const L = await finishLineup(pool, opponentKits, kits);
  L.counterTable = { schools: Object.keys(table), targets: opponentKits.map((k) => k.name), rows: Object.values(table) };
  return L;
}

// How much the series chance could still gain from each kit: its row
// moved 30% of the way to 100% against every opposing kit, the others as
// they are. Shares of a budget: at least 1/7 each, the rest by that gain.
// (Off: OPT_SEARCH=noshare - an even split.)
const SHARE = !(process.env.OPT_SEARCH || '').split(',').includes('noshare');
function kitShares(rows, groups, ks) {
  const base = seriesWinChance(rows, groups);
  const gain = ks.map((k) => Math.max(0, seriesWinChance(rows.map((r, i) => (i === k ? r.map((p) => p + 0.3 * (1 - p)) : r)), groups) - base));
  const sum = gain.reduce((a, b) => a + b, 0);
  if (!SHARE || !(sum > 0)) return ks.map(() => 1 / ks.length);
  const fl = 0.25;
  return gain.map((g) => (fl + g / sum) / (ks.length * fl + 1));
}

// Every kit of a finished lineup searched again in turn (Rerun all kits,
// Continue), the other two fixed each time. The fights are split by
// kitShares, again before each kit (the rows change as kits improve).
// onKit(k, polishResult, share) after each kit.
async function rerunAllKits({ pool, space, opponentKits, genomes, budget, fresh, onProgress, shouldStop, tuneBudget, kitsRef, noCopies, onKit }) {
  const kits = uniqueLineup(space, genomes).genomes.map((genome) => ({ genome }));
  if (kitsRef) kitsRef.get = () => kits.map((x) => x.genome);
  const rows = [];
  for (const kit of kits) rows.push(rowOf(await measure(pool, opponentKits, kit.genome, 60)));
  const gr = groupsOf(opponentKits);
  let left = Math.max(900, budget - 3 * opponentKits.length * 60);
  const reruns = [];
  for (let k = 0; k < 3; k++) {
    if (shouldStop && shouldStop()) break;
    const ks = [0, 1, 2].slice(k);
    const share = kitShares(rows, gr, ks)[0];
    const b = Math.max(300, Math.floor(left * share));
    left = Math.max(0, left - b);
    const r = await polishKit({ pool, space, opponentKits, kits, rows, k, budget: b, shouldStop, fresh, noOppSeeds: noCopies, label: `Rerun kit ${k + 1}${fresh ? ' (fresh)' : ''}`, onProgress });
    reruns.push(r);
    if (onKit) onKit(k, r, share);
    if (tuneBudget > 0) {
      let stage = 100 + k * 10;
      await tuneLineupKits({ pool, space, opponentKits, kits, rows, ks: [k], budget: Math.floor(tuneBudget / 3), shouldStop, onProgress, stage: () => ++stage });
    }
  }
  return Object.assign(await finishLineup(pool, opponentKits, kits), { reruns });
}

// Re-run one kit of a finished lineup (genomes = its three kits).
async function rerunLineupKit({ pool, space, opponentKits, genomes, k, budget, fresh, onProgress, shouldStop, tuneBudget, kitsRef, noCopies }) {
  const kits = uniqueLineup(space, genomes).genomes.map((genome) => ({ genome }));
  if (kitsRef) kitsRef.get = () => kits.map((x) => x.genome);
  const rows = [];
  for (const kit of kits) rows.push(rowOf(await measure(pool, opponentKits, kit.genome, 60)));
  const r = await polishKit({ pool, space, opponentKits, kits, rows, k, budget: Math.max(300, budget - 3 * opponentKits.length * 60),
    shouldStop, fresh, noOppSeeds: noCopies, label: `Rerun kit ${k + 1}${fresh ? ' (fresh)' : ''}`, onProgress });
  if (tuneBudget > 0) {
    let stage = 100;
    await tuneLineupKits({ pool, space, opponentKits, kits, rows, ks: [k], budget: tuneBudget, shouldStop, onProgress, stage: () => ++stage });
  }
  return Object.assign(await finishLineup(pool, opponentKits, kits), { rerun: r });
}

module.exports = { PHYS_CORE, rescueKit, draftLineup, dealEffects, assignEffects, replaceEffect, constructBuild, constructCost, scoutLineup, counterLineup, targetLineup, uniqueLineup, depthWeights, synergy, Tuner, Space, optimizeBuild, multiStartBuild, optimizeBySchools, cleanForDamage, optimizeLineup, rerunLineupKit, rerunAllKits, kitShares, finishLineup, seriesWinChance, seriesSE, SLOTS };
