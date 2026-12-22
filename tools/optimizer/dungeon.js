'use strict';
// Dungeons (Sunken Crypt, The Emberforge, The Hollow Grove): the best party of three
// kits - FRONT, MID, BACK, each with a rune - for a dungeon level.
// Season 2 (1.0.10.79): levels stretched x3 (old L = new 3L - 2: a party
// at old 28 clears about 81); The Hollow Grove is new - its wall is the
// first boss, Broodmother Vyx (Hatchlings every 5th round, Venom Surge on
// everyone every 3rd, 3% harder each time): a top Sunken Crypt party
// clears about 59 there, 50 in the Emberforge. Its roles are the Sunken
// Crypt's: the tank in FRONT (78-89% clears at 57), any other order 0%.
// A run is the whole dungeon: 9 chambers (6 packs, 3 bosses), Health carried
// from chamber to chamber, a checkpoint heal after each boss; the budget is
// counted in runs. A party scores by full clears first, then by how far it
// gets (chambers cleared, Health left), so a level it cannot clear yet
// still has a gradient.
// Search: the runes (each kit in turn tries every free rune), then each
// kit in turn is searched with the other two fixed (optimizeBuild with the
// party as the target; no identity school shared between kits - the
// Dungeons lock-in checks only that, so kits may share a Legendary /
// Mythic, unlike Arena: runDungeonsEncounterSim, OTA 1.0.10.35),
// repeated while the runs last. Every party is run on the same seeds; a
// measurement's runs are spread over all the engines (pool.js).

const { optimizeBuild, Tuner } = require('./search');
const synergy = require('./synergy');

// Effects a top party is built on (a value scan of a player's party that
// clears level 34 in this model, 36 in the game: what it loses without
// each, in points of clears) drawn more often for the kits of that role:
// the tank's Fate +86, Briarskin +76, Ironbark +28, Consecration +26,
// Frozen Wall +19; damage kits' Overkill +80 (with one Execute Mastery
// line, +82), Genesis +42-77, Arcane Echo +70, Spell Surge +66,
// Consecration +32. From scratch the search found other mixes and stopped
// at 29. Off by default (OPT_DG=boost: on): from level 10, 50 minutes
// each, 24 with them against 27 without - what carries a party at 34 is
// not what climbs the low levels fastest. A party of yours or a top
// player's loaded as the start is the way to that mix: from the party
// above the search took 35 in 6 minutes.
const DG_BOOST = !(process.env.OPT_DG || '').split(',').includes('boost') ? null : {
  tank: { fate: 3, briarskin: 4, ironbark: 4, consecration: 4, frozenWall: 3 },
  dps: { overkill: 4, genesis: 3, arcaneEcho: 2, spellSurge: 2, consecration: 4 },
};
// Roles by lane. The Emberforge's final boss (Heart of the Forge) swaps
// your FRONT and rearmost living kits every 4th round with Backdraft, for
// the rest of the fight: a damage kit in BACK ends up in front and dies at
// once (a top Sunken Crypt party there: SHADOW FROST fell in round 4,
// LIGHTNING BLEED in round 6, the tank alone lost to Overheat, +10% attack
// a round from round 6 - level 22: 17% of final bosses won). So there
// FRONT and BACK are both built as tanks and MID, never moved, deals the
// damage. OPT_DG=sunkenroles: the Sunken Crypt roles everywhere.
const LANE_ROLES = (dungeonId) => (dungeonId === 'emberforge' && !(process.env.OPT_DG || '').split(',').includes('sunkenroles') ? ['tank', 'dps', 'tank'] : ['tank', 'dps', 'dps']);
const RUNES = ['taunt', 'bulwark', 'last_stand', 'warding', 'shared_healing', 'aegis', 'cleave', 'bloodlust', 'executioner', 'momentum'];
const LANES = ['FRONT', 'MID', 'BACK'];
// Share of full clears that counts a level as cleared (Climb, Run until
// level, and the level the result is given for).
const CLEAR_SHARE = 1 / 3;

// climb: once the party clears the level (a third of the check runs,
// CLEAR_SHARE), the levels above are tried (+1, +2, +4 ... then halving
// back) up to the highest it still clears, and the search goes on one level
// above that; a kit's search ends early once the party clears its level
// (it then climbs). The result is the party of the highest level cleared.
// until (with climb): run until a party clears that level - rounds of
// `chunk` runs (a third per kit) go on past the budget, which is then
// only a cap (maxRuns, Infinity for none).
// runeLevels: { rune: level } - each rune's own level (the loaded party's
// runes); runeLevel for the others.
// onCleared({ level, party, check }): a new highest level cleared (the
// caller saves that party at once, so a long run never loses it).
// onAnyClear({ level, party, check }): a party that cleared a level above
// the highest one cleared at least once, short of CLEAR_SHARE (in the
// game a run can simply be tried again) - the caller saves it too, with
// how many runs a clear takes (check.n / check.wins, measured on 24 more
// runs on new seeds). The highest level only; again at the same level
// when a party clears it more often than the one saved.
// forceUp: { peek(), take() } - the page's Progress button (with Climb):
// the level the search stands on counts as cleared as it is, short of
// CLEAR_SHARE or not, and the search goes on one level up at once.
async function optimizeDungeon({ pool, space, dungeonId, budget, level, runeLevel, runeLevels, start, startCandidates, onProgress, onNote, shouldStop, climb, until, chunk, maxRuns, onCleared, onAnyClear, forceUp }) {
  const seedBase = Math.floor(Math.random() * 1e9);
  let runs = 0;
  let reached = false;
  if (until) { climb = true; budget = maxRuns != null ? maxRuns : Infinity; }
  const stop = () => reached || runs >= budget || (shouldStop && shouldStop());
  const note = (s) => onNote && onNote(s);
  // No party to start from: the library's parties (top builds shipped
  // with the optimizer, the parties in History) are run on the same seeds,
  // 6 levels up while more than one clears every run, and the best one is
  // the start - a search from three new kits stopped 5-7 levels below a
  // top player's party (27-29 against 34 in the Sunken Crypt).
  if (!start && startCandidates && startCandidates.length) {
    let cands = startCandidates.slice(0, 8), lv = level, pick = null;
    for (let it = 0; it < 6 && cands.length && !(shouldStop && shouldStop()); it++) {
      const rs = await Promise.all(cands.map((c) => pool.run({ op: 'dungeonRun', dungeonId, kits: c.kits, runes: c.runes, runeLevel, runeLevels, level: lv, n: 8, seed0: seedBase + 31 }).catch(() => null)));
      rs.forEach((r) => { if (r) runs += r.n; });
      const sc = rs.map((r) => (r ? (r.wins + 1) / (r.n + 2) + 0.5 * r.margin / r.n : -1));
      const order = cands.map((c, i) => i).sort((a, b) => sc[b] - sc[a]);
      pick = { c: cands[order[0]], r: rs[order[0]], lv };
      const full = order.filter((i) => rs[i] && rs[i].wins === rs[i].n);
      if (full.length < 2) break;
      cands = full.map((i) => cands[i]);
      lv += 6;
    }
    if (pick && pick.r) {
      start = { kits: pick.c.kits, runes: pick.c.runes };
      // (Climb goes on from the level the library party was told apart on)
      if (climb && pick.lv > level && pick.r.wins >= pick.r.n / 3) level = pick.lv;
      note(`  Starting from a library party: ${pick.c.name} (best of ${startCandidates.slice(0, 8).length} at level ${pick.lv}: ${pick.r.wins}/${pick.r.n} clears)`);
    }
  }
  // Party: { kits: [genome x3], runes: [id|null x3] }.
  let party = start && start.kits && start.kits.length === 3 ? { kits: start.kits.slice(), runes: (start.runes || [null, null, null]).slice() }
    : { kits: [space.themed(), space.themed(), space.themed()], runes: ['bulwark', 'cleave', 'shared_healing'] };
  // A kit of a loaded party stays exactly as the code has it ({ jb } -
  // its own items and values; the worker runs it as is); the search starts
  // from its closest genome and replaces it only by a kit that does no worse.
  const asGenome = (g) => (g && g.jb ? space.repair(space.fromJb(g.jb), []) : g);
  // (each kit on its own: no effect twice, one Cursed item)
  party.kits = party.kits.map((g) => (g && g.jb ? g : space.repair(JSON.parse(JSON.stringify(g)), [])));
  const schoolsOf = (g) => pool.run({ op: 'schools', genome: g });
  let partyOk = true; // (no identity school shared between kits)
  const partyLegal = async () => { const sc = await Promise.all(party.kits.map(schoolsOf)); return !sc.some((x, i) => x.some((y) => sc.some((z, j) => j !== i && z.includes(y)))); };
  {
    const sc = await Promise.all(party.kits.map(schoolsOf));
    const dup = [...new Set(sc.flatMap((x, i) => x.filter((y) => sc.some((z, j) => j !== i && z.includes(y)))))];
    if (dup.length) note(`  The party shares a school between kits (${dup.join(', ')}) - the kits are searched again until each has its own (no level is climbed or saved before)`);
    partyOk = !dup.length;
  }

  // Any clear (with Climb): the highest level above the cleared one that
  // some party of this search won a run at. Kept as `anyPending` until the
  // climb in hand is over (the level may yet count as cleared), then
  // measured again and handed to onAnyClear (flushAny).
  // (anyRate: the clears of the party saved for anyLevel - a later party
  // at that level is saved only if it does better)
  let anyLevel = 0, anyRate = 0, anyPending = null, anySeed = seedBase + 6000000;
  const anyWorth = (lv, rate) => lv > anyLevel || (lv === anyLevel && rate > anyRate);
  const evalAt = async (p, lv, n, seed0) => {
    const r = await pool.run({ op: 'dungeonRun', dungeonId, kits: p.kits, runes: p.runes, runeLevel, runeLevels, level: lv, n, seed0: seed0 != null ? seed0 : seedBase });
    runs += r.n;
    if (climb && onAnyClear && r.wins > 0 && anyWorth(lv, r.wins / r.n) && (!anyPending || lv > anyPending.lv || (lv === anyPending.lv && r.wins / r.n > anyPending.r.wins / anyPending.r.n))) {
      anyPending = { lv, r, p: { kits: p.kits.slice(), runes: p.runes.slice() } };
    }
    return r;
  };
  // The same from inside a kit's search: its best kit so far won runs with
  // the party around it (p.winRate of p.n runs). Those runs are the
  // search's own - picked as its best, so on the lucky side - and carry no
  // chambers: flushAny measures the party again and counts both.
  const anyFromSearch = (k, p) => {
    if (!climb || !onAnyClear || !p || !p.best || !(p.winRate > 0) || !(p.n > 0)) return;
    if (!anyWorth(level, p.winRate) || (cleared && level <= cleared.level)) return;
    if (anyPending && (anyPending.lv > level || (anyPending.lv === level && anyPending.r.wins / anyPending.r.n >= p.winRate))) return;
    anyPending = { lv: level, soft: true, r: { n: p.n, wins: Math.round(p.winRate * p.n) }, p: { kits: party.kits.map((g, j) => (j === k ? p.best : g)), runes: party.runes.slice() } };
  };
  const evalParty = (p, n, seed0) => evalAt(p, level, n, seed0);
  const scoreOf = (r) => (r.wins + 1) / (r.n + 2) + 0.5 * r.margin / r.n;
  const N = 8;
  let cur = await evalParty(party, N);
  let round = 0;
  const report = (label, extra) => onProgress && onProgress(Object.assign({ label: climb ? `${label} · level ${level}` : label, gen: round, fights: runs, budget, winRate: cur.wins / cur.n, n: cur.n, party, level,
    // (for the page's live charts: chamber by chamber, as last measured)
    encWins: cur.encWins, encounterCount: cur.encounterCount, chambers: cur.encountersCleared / cur.n }, extra || {}));
  let cleared = null; // climb: { level, party } of the highest level cleared
  const clears = (r) => r.wins >= CLEAR_SHARE * r.n;
  const flushAny = async () => {
    const a = anyPending;
    anyPending = null;
    if (!a || a.lv < anyLevel || (cleared && a.lv <= cleared.level)) return;
    // (a party sharing a school between kits is not one to save)
    const sc = await Promise.all(a.p.kits.map(schoolsOf));
    if (sc.some((x, i) => x.some((y) => sc.some((z, j) => j !== i && z.includes(y))))) return;
    anySeed += 7919;
    const m = await pool.run({ op: 'dungeonRun', dungeonId, kits: a.p.kits, runes: a.p.runes, runeLevel, runeLevels, level: a.lv, n: 3 * N, seed0: anySeed });
    runs += m.n;
    // (a.soft: wins seen inside a kit's search - only its clears count,
    // the chambers and Health are the new runs', scaled to all the runs)
    const n = a.r.n + m.n, f = n / m.n;
    // The chamber table: the new runs, and the search's clears added to
    // every chamber (a full clear won them all; where its other runs
    // ended is not known) - check.soft says so for the page.
    const w = a.soft ? a.r.wins : 0;
    const check = a.soft ? { n, wins: a.r.wins + m.wins, encountersCleared: m.encountersCleared * f, hpPct: m.hpPct * f, progress: (m.progress || 0) * f, margin: (m.margin || 0) * f, encounterCount: m.encounterCount,
      encWins: m.encWins.map((e) => ({ n: e.n + w, wins: e.wins + w })), soft: { wins: w, n: a.r.n, after: m.n, afterWins: m.wins } }
      : { n, wins: a.r.wins + m.wins, encountersCleared: a.r.encountersCleared + m.encountersCleared, hpPct: a.r.hpPct + m.hpPct,
        progress: (a.r.progress || 0) + (m.progress || 0), margin: (a.r.margin || 0) + (m.margin || 0), encounterCount: m.encounterCount,
        encWins: m.encWins.map((e, i) => ({ n: e.n + ((a.r.encWins[i] || {}).n || 0), wins: e.wins + ((a.r.encWins[i] || {}).wins || 0) })) };
    // (the same level again: only a party that clears it more often)
    if (a.lv === anyLevel && check.wins / check.n <= anyRate) return;
    anyLevel = a.lv; anyRate = check.wins / check.n;
    // (measured again and it clears a third after all: the climb takes it from here)
    note(`  Any clear: level ${a.lv} won ${check.wins} of ${check.n} runs (about ${(check.n / check.wins).toFixed(check.n / check.wins < 10 ? 1 : 0)} runs a clear) - that party is saved`);
    onAnyClear({ level: a.lv, party: a.p, check });
  };
  let confirmSeed = seedBase + 5000000;
  const setCleared = (lv, check) => {
    if (cleared && cleared.level >= lv) return;
    cleared = { level: lv, party: { kits: party.kits.slice(), runes: party.runes.slice() } };
    if (onCleared) onCleared({ level: lv, party: cleared.party, check });
  };
  // The level above the one just cleared can be far out of reach (no
  // clears, under REACH chambers: 32 cleared in 6 of 16 runs, 33 at 1.3
  // chambers). Every party scores about the same there, so kits were
  // swapped on noise and the party got worse at the level it had cleared
  // (a run fell from 32 to 25 that way). The search stays on the cleared
  // level instead, where the runs tell parties apart, until the level
  // above comes within reach.
  // Progress (asked on the page): the kit search in hand ends, the level
  // counts as cleared with the numbers it has (that party goes to History
  // as any cleared level does), and the search moves one level up - also
  // when it was held below a level out of reach. It is not taken back
  // down below that level (forcedMin).
  // (forceFrom: the level it stood on when asked - if the search has
  // climbed past it on its own by the time the kit is done, that was it)
  let forcedMin = null, forceFrom = null;
  const forcePeek = () => { const on = !!(forceUp && climb && forceUp.peek()); if (on && forceFrom == null) forceFrom = level; return on; };
  const progressNow = async () => {
    if (!forceUp || !climb || !forceUp.take()) return;
    const asked = forceFrom != null ? forceFrom : level;
    forceFrom = null;
    if (level > asked) { note(`  Progress (asked at level ${asked}): the search is on level ${level} already`); return; }
    if (until && level >= until) return;
    const from = level, was = cur;
    if (partyOk) setCleared(from, was);
    level = from + 1; held = null; forcedMin = level;
    cur = await evalParty(party, N);
    note(`  Progress (asked): level ${from} counts as cleared as it is (${was.wins}/${was.n} clears, ${(was.progress / was.n).toFixed(2)} chambers) - on to level ${level}: ${cur.wins}/${cur.n} clears, ${(cur.progress / cur.n).toFixed(2)} chambers`);
  };
  const REACH = Number(process.env.OPT_DG_REACH) || 2; // (OPT_DG_REACH: for tests)
  const outOfReach = (r) => r.wins === 0 && r.progress / r.n < REACH;
  let held = null; // the level the search is held on
  const onward = async (ok, okCheck, lead) => {
    level = ok + 1;
    cur = await evalParty(party, N);
    if (outOfReach(cur)) {
      const above = cur;
      level = ok;
      cur = await evalParty(party, N);
      if (held !== ok) note(`${lead} - level ${ok + 1} is out of reach yet (${(above.progress / above.n).toFixed(2)} chambers): the party is made stronger at level ${ok} first`);
      held = ok;
      return;
    }
    held = null;
    note(`${lead} - on to level ${level}: ${cur.wins}/${cur.n} clears, ${(cur.progress / cur.n).toFixed(2)} chambers`);
  };
  const climbUp0 = async (check) => {
    if (!climb || !partyOk || !clears(check)) return;
    // The highest level the party clears: up in doubling steps until one it
    // does not, then halving back between the two (N runs a level).
    let ok = level, okCheck = check, bad = null, step = 1;
    const cap = until || Infinity;
    const probeSeed = seedBase + 4242;
    // (three steps at a time, run together, so the engines stay busy:
    // +1, +2, +4 - then +8, +16, +32 from the last one cleared)
    while (ok < cap && bad == null && !(shouldStop && shouldStop())) {
      const lvs = [];
      for (let k = 0; k < 3; k++) { const lv = Math.min(cap, ok + step * 2 ** k); if (!lvs.includes(lv)) lvs.push(lv); }
      const rs = await Promise.all(lvs.map((lv) => evalAt(party, lv, N, probeSeed)));
      let moved = false;
      for (let k = 0; k < lvs.length; k++) {
        if (clears(rs[k])) { ok = lvs[k]; okCheck = rs[k]; moved = true; } else { bad = lvs[k]; break; }
      }
      if (!moved && bad == null) break;
      step *= 8;
    }
    while (bad != null && bad - ok > 1 && !(shouldStop && shouldStop())) {
      const lv = Math.floor((ok + bad) / 2);
      const r = await evalAt(party, lv, N, probeSeed);
      if (clears(r)) { ok = lv; okCheck = r; } else bad = lv;
    }
    // A level reached by the probes (8 runs each, one seed set) is
    // confirmed on 16 new runs; if it does not hold, one level down at a
    // time (the level checked first always counts).
    while (ok > level && !(shouldStop && shouldStop())) {
      confirmSeed += 7919;
      const r = await evalAt(party, ok, 2 * N, confirmSeed);
      if (clears(r)) { okCheck = r; break; }
      ok--;
    }
    // (back down to the level checked first: its own runs, not a probe's
    // of a higher level)
    if (ok === level) okCheck = check;
    setCleared(ok, okCheck);
    if (until && ok >= until) { level = ok; reached = true; note(`  Level ${ok} cleared (${okCheck.wins}/${okCheck.n}) - the target level, done`); return; }
    const from = level;
    await onward(ok, okCheck, `  Level ${ok} cleared (${okCheck.wins}/${okCheck.n})${ok > from ? ` - up from ${from}` : ''}`);
  };

  // Climbing at a level far out of reach (no clears, under REACH chambers
  // on average) - a start set too high: every party scores about the same
  // there, so the search learns nothing. The enemies grow smoothly (about
  // +20% Health and +14% attack a level), so a party this far off cannot
  // clear the level below either: down in doubling steps to a level it
  // clears, halving back to the highest such, and on one level above it.
  // Never below a level this search has cleared: there the party that
  // cleared it is still at hand (the better of it and the party now).
  const climbDown0 = async (check) => {
    if (!climb || !partyOk || clears(check) || check.progress / check.n >= REACH || level <= 1) return;
    // (a level asked for with Progress: the search stays on it)
    if (forcedMin != null && level <= forcedMin) return;
    if (cleared) {
      if (level <= cleared.level) return;
      const was = level;
      level = cleared.level;
      held = level;
      confirmSeed += 7919;
      const [now, then] = await Promise.all([evalParty(party, 2 * N, confirmSeed), evalParty(cleared.party, 2 * N, confirmSeed)]);
      if (scoreOf(then) > scoreOf(now)) { party = { kits: cleared.party.kits.slice(), runes: cleared.party.runes.slice() }; cur = then; } else cur = now;
      note(`  Level ${was} is out of reach (${(check.progress / check.n).toFixed(2)} chambers) - back to level ${level}${cur === then ? ' with the party that cleared it' : ''}: ${cur.wins}/${cur.n} clears, ${(cur.progress / cur.n).toFixed(2)} chambers`);
      return;
    }
    const from = level, probeSeed = seedBase + 4243;
    let bad = level, ok = null, okCheck = null, step = 1;
    while (!(shouldStop && shouldStop())) {
      const lv = Math.max(1, bad - step);
      const r = await evalAt(party, lv, N, probeSeed);
      if (clears(r)) { ok = lv; okCheck = r; break; }
      bad = lv; step *= 2;
      if (lv === 1) break;
    }
    if (ok == null) return;
    while (bad - ok > 1 && !(shouldStop && shouldStop())) {
      const lv = Math.floor((ok + bad) / 2);
      const r = await evalAt(party, lv, N, probeSeed);
      if (clears(r)) { ok = lv; okCheck = r; } else bad = lv;
    }
    setCleared(ok, okCheck);
    await onward(ok, okCheck, `  Level ${from} is out of reach (${(check.progress / check.n).toFixed(2)} chambers) - level ${ok} cleared (${okCheck.wins}/${okCheck.n})`);
  };

  // (a climb over: a level won but not cleared is an "any clear")
  const climbUp = async (check) => { await climbUp0(check); await flushAny(); };
  const climbDown = async (check) => { await climbDown0(check); await progressNow(); await flushAny(); };

  // Runes: each kit tries every rune no other kit has (and none), its own
  // rune run again with them on the same seeds (it was compared with the
  // party's last measurement, other seeds: the FRONT rune swapped back and
  // forth between two runes every round on noise alone).
  const runePass = async () => {
    for (let k = 0; k < 3 && !stop(); k++) {
      const others = party.runes.filter((x, j) => j !== k && x);
      const opts = [party.runes[k]].concat([null].concat(RUNES).filter((x) => !others.includes(x) && x !== party.runes[k]));
      const tries = await Promise.all(opts.map((rn) => { const p = { kits: party.kits, runes: party.runes.map((x, j) => (j === k ? rn : x)) }; return evalParty(p, N).then((r) => ({ p, r })); }));
      let best = null;
      for (const t of tries) if (!best || scoreOf(t.r) > scoreOf(best.r)) best = t;
      if (best && best !== tries[0] && scoreOf(best.r) > scoreOf(tries[0].r) + 0.01) { party = best.p; cur = best.r; note(`  ${LANES[k]} rune -> ${best.p.runes[k] || 'none'}`); }
      report('Runes');
    }
  };
  await runePass();
  // A loaded party may already clear the level set (straight up from
  // there), or be far below it (down to where it gets somewhere).
  await climbUp(cur);
  await climbDown(cur);
  // Kits: each kit searched with the other two fixed (each round from the
  // kit and new builds: carrying a kit's population over to the next round
  // was tried and climbed less - 24 vs 26 in 100 minutes from a level-24
  // party, 19 vs 22 from level 10 - its 20 near copies explore less).
  // Roles (Space.role): FRONT as the tank, MID / BACK for damage - on by
  // default (4 hours from a level-24 party, with tuning rounds: 73% / 10%
  // of clears at 25 / 26 with them, 48% / 2% without; 25 cleared after 46
  // vs 169 minutes). OPT_DG=noroles: off.
  const ROLES = !(process.env.OPT_DG || '').split(',').includes('noroles');
  // One kit tuned in the party (Tuner, the other kits fixed): its genome
  // and the runs it took, as optimizeBuild returns them. (The first value
  // scan always runs - ~30 variants x 16 runs; with 24 a tuning round of
  // the three kits took 90 of 150 minutes.)
  const tuneKit = async (k, banned, oSchools, share) => {
    space.setBans(banned, oSchools);
    const tuner = new Tuner({ pool, space, target: { kind: 'dungeon', dungeonId, party, k, level, runeLevel, runeLevels }, n: 4, bannedEffects: banned, bannedSchools: oSchools });
    const t = await tuner.run(asGenome(party.kits[k]), Math.max(1500, share), (p) => {
      if (p.accepted) note(`  ${LANES[k]} kit tuned: ${p.accepted}`);
      if (onProgress) onProgress({ label: `${LANES[k]} kit · tuning · round ${round}${climb ? ` · level ${level}` : ''}`, gen: p.round, fights: runs + tuner.fights, budget, winRate: cur.wins / cur.n, n: cur.n, best: p.genome, tuning: true });
    }, () => forcePeek() || stop() || (shouldStop && shouldStop()));
    return { genome: t.genome, fights: tuner.fights };
  };
  // Tuning rounds: after two rounds of the search that gain no level
  // (without Climb: every third round), a round of the Tuner instead - a
  // value scan of the kit in the party, then its weakest lines re-rolled
  // and its weakest effects / pet swapped, each change kept only if it
  // wins on new runs. The search's 4 runs a build are mostly luck at the
  // level it is stuck on (two more 100-minute searches from a level-24
  // party gained nothing), while 2+2 hours of tuning took a level-26 party
  // to 83% of clears at 27 and 31% at 28. OPT_DG=notune: off.
  const DG = (process.env.OPT_DG || '').split(',');
  const TUNE = !DG.includes('notune');
  // Incubation rounds: ideas a kit could be built around - another
  // identity school, its school leading - each grown in its own short
  // search with the party around it before it meets the party's kit.
  // The kit there has had every round so far, so a new build thrown into
  // its search (4 runs, lines drawn at random) loses almost always, even
  // one that would beat it once worked on: the search only ever refines
  // where it started. Ideas are kept per kit and grown further in the
  // next incubation round (the best two, plus new schools), so one that
  // needs more work gets it. They take turns with the tuning rounds once
  // the search is stuck on a level (not from the start: at the low levels
  // a new party climbs through, every idea clears every run and nothing is
  // learnt - a test from level 10 lost 9 minutes on it).
  // Off by default (OPT_DG=incubate: on): tested from a level-26 party, 85
  // minutes each, both reached 29; where the party is stuck an idea of
  // another school reached 0-2 chambers against the party's 4-7, from
  // scratch or as the kit with half its slots turned to the school, so
  // none ever got in - a party this tuned is beaten by tuning, not by a
  // new school.
  const INCUBATE = DG.includes('incubate') || DG.includes('incubate0');
  const ideas = [new Map(), new Map(), new Map()];
  const shuffle = (a) => a.map((x) => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  // (up to three schools a kit, at least 128 runs each)
  const incubateKit = async (k, banned, oSchools, share) => {
    const own = (await schoolsOf(party.kits[k]))[0];
    const free = Object.keys(synergy.SCHOOLS).filter((sc) => !oSchools.includes(sc) && !(space.excluded || []).includes(sc) && sc !== own);
    const grown = [...ideas[k].entries()].filter(([sc]) => free.includes(sc)).sort((a, b) => b[1].score - a[1].score).slice(0, 2).map(([sc]) => sc);
    const untried = shuffle(free.filter((sc) => !ideas[k].has(sc)));
    const list = grown.concat(untried, shuffle(free.filter((sc) => ideas[k].has(sc) && !grown.includes(sc)))).slice(0, 3);
    if (!list.length) return { genome: asGenome(party.kits[k]), fights: 0 };
    const per = Math.max(N * 16, Math.floor(share / list.length) - 2 * N);
    note(`  ${LANES[k]} kit ideas: ${list.map((sc) => (ideas[k].has(sc) ? `${sc} (grown on)` : sc)).join(', ')} - ${per} runs each`);
    const seed2 = seedBase + 3333333 + round * 1000 + k * 100;
    let best = null, used = 0;
    for (const sc of list) {
      if (stop()) break;
      const sp = space.withSchool(sc);
      const prev = ideas[k].get(sc);
      // A new idea starts as the kit itself with about half its slots
      // turned to the school (two such mixes): a kit of that school from
      // scratch is hopeless where the party is stuck (level 29: 0-1.3
      // chambers against the party's 5-7, every idea lost at once).
      const hybrid = () => {
        const c = JSON.parse(JSON.stringify(asGenome(party.kits[k])));
        const th = sp.randomTheme();
        const slots = shuffle(sp.slotList);
        for (const s2 of slots.slice(0, Math.ceil(slots.length / 2))) c.slots[s2] = sp.themedSpec(s2, th);
        return sp.repair(c, banned);
      };
      const r = await optimizeBuild({
        pool, space: sp, opponents: [], budget: Math.min(per, budget - runs), bannedEffects: banned, bannedSchools: oSchools,
        seeds: [], seedGenomes: prev ? [prev.genome, hybrid()] : [hybrid(), hybrid()], shouldStop: () => forcePeek() || stop() || (shouldStop && shouldStop()), label: `${LANES[k]} kit idea ${sc}`,
        target: { kind: 'dungeon', dungeonId, party, k, level, runeLevel, runeLevels, seedBase },
        onProgress: (p) => { anyFromSearch(k, p); if (onProgress) onProgress(Object.assign({}, p, { label: `${LANES[k]} kit · idea ${sc} · round ${round}${climb ? ` · level ${level}` : ''}`, fights: runs + used + p.fights, budget, best: p.best })); },
      });
      used += r.fights;
      // (every idea in the party on the same new seeds)
      const m = await evalParty({ kits: party.kits.map((g, j) => (j === k ? r.genome : g)), runes: party.runes }, 2 * N, seed2);
      used += m.n;
      ideas[k].set(sc, { genome: r.genome, score: scoreOf(m) });
      note(`    ${sc}: clears ${m.wins}/${m.n}, chambers ${(m.progress / m.n).toFixed(2)}`);
      if (!best || scoreOf(m) > best.score) best = { genome: r.genome, score: scoreOf(m) };
    }
    // (the four best ideas a kit are kept)
    [...ideas[k].entries()].sort((a, b) => b[1].score - a[1].score).slice(4).forEach(([sc]) => ideas[k].delete(sc));
    return { genome: best ? best.genome : asGenome(party.kits[k]), fights: used };
  };
  let stuck = 0, lastSpecial = null;
  while (!stop()) {
    round++;
    const lv0 = level;
    // (a fixed budget: only with room for a round of ~1,500 runs a kit;
    // OPT_DG=tune0 / incubate0: from the first round, for tests)
    const room = until || budget - runs > 4500;
    let kind = 'search';
    if (room && (stuck >= 2 || DG.includes('tune0') || DG.includes('incubate0'))) {
      kind = TUNE && INCUBATE ? (DG.includes('incubate0') && round === 1 ? 'incubate' : lastSpecial === 'tune' ? 'incubate' : 'tune') : TUNE ? 'tune' : INCUBATE ? 'incubate' : 'search';
    }
    if (kind !== 'search') lastSpecial = kind;
    const tuneRound = kind === 'tune';
    if (tuneRound) note(`  Round ${round}: tuning the kits (value scan, weakest lines and effects)`);
    if (kind === 'incubate') note(`  Round ${round}: new ideas for the kits (other schools, each grown on its own first)`);
    // A third of what is left per kit (the last round gets the rest).
    const share = until ? Math.max(N * 12, Math.floor(chunk / 3)) : Math.max(N * 12, Math.floor((budget - runs) / 3) - 3 * N);
    for (let k = 0; k < 3 && !stop(); k++) {
      const others = party.kits.filter((x, j) => j !== k);
      const banned = [];
      // Identity schools unique across kits too (as in Lineup): the kit
      // searched keeps off the other two kits' schools.
      const oSchools = [...new Set((await Promise.all(others.map((g) => schoolsOf(g)))).flat())];
      const legalNow = !(await schoolsOf(party.kits[k])).some((x) => oSchools.includes(x));
      const before = runs;
      // Climbing: the kit is done once its best party clears the level in
      // two thirds of 16+ runs - the rest goes to the levels above.
      let clearsNow = false;
      // (FRONT builds as the tank, MID and BACK for damage)
      space.role = ROLES ? LANE_ROLES(dungeonId)[k] : null;
      space.effectBoost = DG_BOOST && space.role ? DG_BOOST[space.role] : null;
      const r = tuneRound ? await tuneKit(k, banned, oSchools, share) : kind === 'incubate' ? await incubateKit(k, banned, oSchools, share) : await optimizeBuild({
        pool, space, opponents: [], budget: Math.min(share, budget - runs), bannedEffects: banned, bannedSchools: oSchools,
        seeds: [], seedGenomes: [asGenome(party.kits[k])], shouldStop: () => clearsNow || forcePeek() || stop() || (shouldStop && shouldStop()), label: `${LANES[k]} kit`,
        target: { kind: 'dungeon', dungeonId, party, k, level, runeLevel, runeLevels, seedBase },
        onProgress: (p) => {
          // (not while held on a level: there the kit is made stronger, not just good enough)
          if (climb && held == null && p.n >= 16 && p.winRate >= 2 / 3) clearsNow = true;
          anyFromSearch(k, p);
          if (onProgress) onProgress(Object.assign({}, p, { label: `${LANES[k]} kit · round ${round}${climb ? ` · level ${level}` : ''}`, fights: runs + p.fights, budget, best: p.best }));
        },
      });
      // (roles: MID / BACK also as their variant with the defensive lines
      // turned into damage - on a level-27 party that alone took level 27
      // from 27% to 75% of clears)
      const swept = ROLES && LANE_ROLES(dungeonId)[k] === 'dps' ? space.damageVariant(r.genome, true) : null;
      space.role = null;
      space.effectBoost = null;
      runs = before + r.fights;
      // Keep the new kit if the party does not get worse on fresh seeds.
      const cand = { kits: party.kits.map((g, j) => (j === k ? r.genome : g)), runes: party.runes };
      const seed2 = seedBase + 7777777 + round * 1000 + k * 100;
      let [a, b] = await Promise.all([evalParty(party, 2 * N, seed2), evalParty(cand, 2 * N, seed2)]);
      if (swept) {
        const candS = { kits: party.kits.map((g, j) => (j === k ? swept : g)), runes: party.runes };
        const c = await evalParty(candS, 2 * N, seed2);
        if (scoreOf(c) > scoreOf(b)) { cand.kits = candS.kits; r.genome = swept; b = c; note(`  ${LANES[k]} kit: its defensive lines turned into damage`); }
      }
      // (a kit sharing a school with another one is always replaced by a
      // legal one, and a new kit that shares one is never taken)
      const legalNew = !(await schoolsOf(r.genome)).some((x) => oSchools.includes(x));
      // (a tie keeps the kit there: a new kit of the search that only
      // equals it used to undo what a tuning round had gained)
      if (legalNew && (!legalNow || scoreOf(b) > scoreOf(a))) { party = cand; cur = b; if (!partyOk) partyOk = await partyLegal(); note(`  ${LANES[k]} kit replaced: clears ${a.wins}/${a.n} -> ${b.wins}/${b.n}, chambers ${(a.progress / a.n).toFixed(2)} -> ${(b.progress / b.n).toFixed(2)}`); }
      else cur = a;
      await climbUp(scoreOf(b) >= scoreOf(a) ? b : a);
      await climbDown(scoreOf(b) >= scoreOf(a) ? b : a);
      report(`${LANES[k]} kit`);
    }
    if (!stop() && !forcePeek()) await runePass();
    await progressNow();
    await flushAny();
    // (a level gained: the search goes on; none: towards a tuning round)
    stuck = kind !== 'search' || (climb && level > lv0) ? 0 : stuck + 1;
  }
  // Final: more runs on new seeds (climb: the current level, or the last
  // level cleared if the party does not clear a third of the current one).
  let finLevel = level;
  const finRuns = (p, lv) => Promise.all([0, 1, 2, 3].map((i) => pool.run({ op: 'dungeonRun', dungeonId, kits: p.kits, runes: p.runes, runeLevel, runeLevels, level: lv, n: 10, seed0: seedBase + 99999999 + i * 10 }).then((r) => { runs += r.n; return r; })));
  if (reached) { party = cleared.party; level = cleared.level; finLevel = level; }
  let fin = await finRuns(party, level);
  if (climb && cleared && fin.reduce((a, r) => a + r.wins, 0) < CLEAR_SHARE * fin.reduce((a, r) => a + r.n, 0)) {
    // Back to the last level cleared - with the better of the party that
    // cleared it and the party now (its later changes, made at the level
    // above, can be worth keeping there too: a 4-hour run from a level-28
    // party ended with the one it had after 2 minutes otherwise).
    const now = party;
    finLevel = cleared.level;
    const [fa, fb] = await Promise.all([finRuns(cleared.party, finLevel), finRuns(now, finLevel)]);
    const sc = (rs) => scoreOf(rs.reduce((a, r) => ({ n: a.n + r.n, wins: a.wins + r.wins, margin: a.margin + r.margin, progress: a.progress + r.progress, encounterCount: r.encounterCount }), { n: 0, wins: 0, margin: 0, progress: 0 }));
    if (sc(fb) > sc(fa)) { party = now; fin = fb; note(`  The party now does better at level ${finLevel} than the one that cleared it - kept`); }
    else { party = cleared.party; fin = fa; }
  }
  const sum = { n: 0, wins: 0, enc: 0, hp: 0, progress: 0, encWins: [] };
  for (const r of fin) {
    sum.n += r.n; sum.wins += r.wins; sum.enc += r.encountersCleared; sum.hp += r.hpPct; sum.progress += r.progress != null ? r.progress : r.encountersCleared;
    r.encWins.forEach((e, i) => { sum.encWins[i] = sum.encWins[i] || { n: 0, wins: 0 }; sum.encWins[i].n += e.n; sum.encWins[i].wins += e.wins; });
  }
  return { level: finLevel, reached, party, runs, clearRate: sum.wins / sum.n, chambers: sum.enc / sum.n, progress: sum.progress / sum.n, hpPct: sum.hp / sum.n, n: sum.n, encWins: sum.encWins, encounterCount: fin[0].encounterCount };
}

module.exports = { optimizeDungeon, RUNES, LANES };
