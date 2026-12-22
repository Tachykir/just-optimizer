'use strict';
// League: lineups the optimizer makes (and any loaded from codes) play
// each other as ranked Arena is played since Season 2 - one 3v3 fight
// (FRONT, MID, BACK; runArenaTeamFight), every pair of lineups `perPairing`
// times - and are ranked by their average win share against the whole
// field (not against one lineup: the winner has to hold up against all of
// them, so a lineup that only counters the leader does not top the table).
// (Until 1.0.10.79 it was a series of 1v1 kit fights: league from then on
// is 3v3 only.)
// Seasons: after each one the made lineups in the bottom half drop out
// (loaded ones always stay, as a yardstick) and new ones take their
// places - the first a counter to the leader (made against it alone), the
// others made against the top three - then the table is played again.
// Kit pairings already fought are kept, so a season only fights the
// pairings the new lineups bring.
// A lineup is made as Lineup 3v3 makes one (raidwar.js in its Arena mode:
// each build in turn with the other two fixed, the Arena's lock-in rules,
// tuned), against several opposing lineups at once; they take turns
// starting from copies of the opposing builds, from new school mixes (New
// builds) and with Free schools, so the field does not grow from copies of
// the same builds.

const { uniqueLineup } = require('./search');
const raidWar = require('./raidwar');
const SCHOOLS = ['fire', 'frost', 'poison', 'lightning', 'bleed', 'shadow', 'holy', 'vampire', 'thorns', 'execute'];
const CH = 25;
const C2 = (n) => (n * (n - 1)) / 2;
const shuffle = (a) => a.map((x) => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);

// Lineups a new one is made against: the three made last while the league
// fills, then the leader alone (the counter) or the top three.
const VS = 3;
// Fights making one lineup takes against k opposing kits: its Fights and a
// quarter more for tuning, plus what does not shrink with them: every
// short search's final check of its best builds and the Tuner's value scan,
// each against all of their kits, and scouting (each of their kits against
// each, 30 fights). Measured against 6 kits: 56,700-59,700 fights with
// Fights 1,000 or 4,000 (scouting and measuring 1.8k, the kits built
// together 23k, ideas 9k, tuning 19k).
// (3v3: its Fights, the tuning share and the final measures - about a
// tenth more - and a fixed part for the starts and the lock-in checks)
const OVER_K = 400, OVER_K2 = 0;
const buildCost = (buildBudget, k) => Math.round(buildBudget * 1.15 + OVER_K * k + OVER_K2 * k * k);
// Fights a league takes (for the time estimate and the progress bar):
// making each lineup and the kit pairings of every season.
// (the fewest fights a lineup's own search gets; OPT_LEAGUE_MIN for tests)
const MIN_BUILD = Number(process.env.OPT_LEAGUE_MIN) || 3000;
function leaguePlan({ size, seasons, perPairing, buildBudget, codes }) {
  buildBudget = Math.max(buildBudget || 0, MIN_BUILD);
  const loaded = Math.min(size - 1, codes);
  const made = Math.max(0, size - loaded);
  const drop = Math.floor(made / 2);
  // (no loaded lineups: two random ones to start from, the rest made)
  let have = Math.max(2, loaded), builds = 0, buildFights = 0;
  for (; have < size; have++) { builds++; buildFights += buildCost(buildBudget, Math.min(VS, have)); }
  let matches = C2(size) * perPairing;
  for (let s = 2; s <= seasons; s++) {
    for (let k = 0; k < drop; k++) { builds++; buildFights += buildCost(buildBudget, k === 0 ? 1 : Math.min(VS, size - drop)); }
    matches += (C2(size) - C2(size - drop)) * perPairing;
  }
  return { builds, matches, buildFights, perBuild: builds ? Math.round(buildFights / builds) : 0, total: buildFights + matches };
}

async function runLeague({ pool, space, makeSpace, size, seasons, perPairing, buildBudget, entrants, shouldStop, onProgress, onNote, onTable, noCopies }) {
  const note = (s) => onNote && onNote(s);
  const stop = () => !!(shouldStop && shouldStop());
  // A lineup's search needs fights of its own: below a few thousand each
  // build gets one short search and lineups come back as copies.
  if (buildBudget < MIN_BUILD) { note(`Fights ${buildBudget} is too few for a lineup's search - ${MIN_BUILD.toLocaleString('en-US')} used`); buildBudget = MIN_BUILD; }
  const plan = leaguePlan({ size, seasons, perPairing, buildBudget, codes: entrants.length });
  let fights = 0, nextId = 1, season = 0, phase = '';
  // Every Arena fight counted where it is fought (making a lineup takes
  // more than its Fights: scouting, measuring each kit, the polish's checks).
  const raw = pool;
  pool = new Proxy(raw, { get: (t, k) => {
    if (k === 'run' || k === 'one') return (job) => t[k](job).then((r) => { if (job && (job.op === 'arenaTeam' || job.op === 'eval') && r && r.n) { fights += r.n; tick(); } return r; });
    const v = t[k];
    return typeof v === 'function' ? v.bind(t) : v;
  } });
  let field = [];
  const cache = new Map();
  let copies = 0;
  const made = [], madePlan = []; // (fights each lineup made took, and its estimate)
  // The fights still to come: the lineups not made yet at the cost the ones
  // made so far took (the plan's own estimate before the first), and the
  // pairings not fought; the time left follows the speed so far.
  let matchFights = 0, buildBase = null;
  const t0 = Date.now();
  const left = () => {
    const ratio = made.length ? made.reduce((a, b) => a + b, 0) / Math.max(1, madePlan.reduce((a, b) => a + b, 0)) : 1;
    const builds = Math.max(0, plan.buildFights - madePlan.reduce((a, b) => a + b, 0)) * ratio - (buildBase != null ? fights - buildBase : 0);
    return Math.max(0, builds) + Math.max(0, plan.matches - matchFights);
  };
  // (the progress also between the search's own reports: scouting,
  // measuring and checks report nothing)
  let curLabel = 'Starting', lastTick = 0;
  const tick = () => { if (Date.now() - lastTick > 1500) { lastTick = Date.now(); report(curLabel); } };
  const report = (label, extra) => {
    curLabel = label;
    if (!onProgress) return;
    const rest = left(), sec = (Date.now() - t0) / 1000;
    onProgress(Object.assign({ label, season, fights, budget: Math.round(fights + rest), eta: fights > 0 && sec > 20 ? Math.round(rest / (fights / sec)) : null }, extra || {}));
  };
  const describe = async (kits) => Promise.all(kits.map(async (k, i) => {
    let sc = [];
    try { sc = await pool.run({ op: 'schools', genome: k.genome || { jb: { slots: k.slots, pet: k.pet || null } } }); } catch (e) { /* none read */ }
    let slots = k.slots, pet = k.pet || null;
    if (!slots) { const m = await pool.run({ op: 'materialize', genome: k.genome }); slots = m.slots; pet = m.pet; }
    return { name: k.name || `Kit ${i + 1}`, mastery: sc.map((x) => x.toUpperCase()).join(' '), schools: sc, slots, pet, genome: k.genome || null };
  }));
  const add = async (e) => {
    e.id = nextId++;
    e.kits = await describe(e.kits);
    if (!e.name) e.name = `Lineup ${e.id}`;
    field.push(e);
    return e;
  };
  // Each pairing on its own fights. With the same seeds for all of them,
  // lineups that were copies of each other got the same sample every
  // time: in a 7-hour league eleven copies all had "62.3% against the
  // loaded" (51.7% on 500 new fights a pairing) and beat each other in the
  // order they were made.
  const seedOf = (key) => { let h = 2166136261; for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619); return ((h >>> 0) % 900000000) + 1000; };
  // How many items two lineups differ in (kit by kit, slot by slot).
  const itemSig = (it) => (it ? `${it.name}|${(it.affixes || []).join(',')}|${(it.affixValues || []).join(',')}` : '');
  const differs = (a, b) => { let d = 0; a.kits.forEach((k, i) => { const o = b.kits[i] || { slots: {} }; for (const sl of new Set(Object.keys(k.slots || {}).concat(Object.keys(o.slots || {})))) if (itemSig((k.slots || {})[sl]) !== itemSig((o.slots || {})[sl])) d++; }); return d; };
  const pairKey = (a, b) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`);
  // a's win share against b in their 3v3 fights (stored once a pair, as the
  // lower id's wins; a fight that ends on time counts for neither).
  // (named series as before: the matrix and the table read it)
  const series = (a, b) => {
    const c = cache.get(pairKey(a, b));
    if (!c || !c.n) return 0.5;
    return a.id < b.id ? c.w / c.n : c.l / c.n;
  };
  // (3:0 share of a's wins against b - the most LP in the game)
  const sweeps = (a, b) => { const c = cache.get(pairKey(a, b)); if (!c) return null; const w = a.id < b.id ? c.w : c.l, s3 = a.id < b.id ? c.s : c.ls; return w ? s3 / w : null; };
  const table = () => {
    const rows = field.map((e) => {
      const vs = field.filter((x) => x !== e).map((x) => ({ id: x.id, s: series(e, x) }));
      // (against the loaded lineups alone: the made ones are mostly each
      // other's descendants, and a lineup can climb the table by beating
      // its own ancestors while it stays even with the lineup it was
      // meant to beat - a 6-hour league's winner had 62.9% on the table
      // and 52% against the loaded top lineup)
      const lo = e.yours ? [] : field.filter((x) => x.yours).map((x) => series(e, x));
      const score = vs.length ? vs.reduce((a, x) => a + x.s, 0) / vs.length : 0;
      const loaded = lo.length ? lo.reduce((a, x) => a + x, 0) / lo.length : null;
      return { e, score, loaded, rank: loaded == null ? score : (score + loaded) / 2, wins: vs.filter((x) => x.s > 0.5).length, played: vs.length, vs };
    });
    // (with loaded lineups the place is half the table, half the loaded ones)
    return rows.sort((a, b) => b.rank - a.rank);
  };
  // Every pair of lineups of the field fought up to perPairing times, half
  // the fights with each one as the attacking side (both sides of a 3v3
  // fight are played the same way; the side is only who is listed first).
  const lineupOf = (e) => e.kits.map((k) => ({ slots: k.slots, pet: k.pet || null }));
  const play = async () => {
    const jobs = [];
    for (let x = 0; x < field.length; x++) for (let y = x + 1; y < field.length; y++) {
      const [a, b] = field[x].id < field[y].id ? [field[x], field[y]] : [field[y], field[x]];
      const key = pairKey(a, b);
      if (!cache.has(key)) cache.set(key, { w: 0, l: 0, s: 0, ls: 0, n: 0 });
      const c = cache.get(key);
      for (let f = c.n; f < perPairing; f += CH) {
        const m = Math.min(CH, perPairing - f), flip = Math.floor(f / CH) % 2 === 1;
        const [p, q] = flip ? [b, a] : [a, b];
        jobs.push(() => pool.run({ op: 'arenaTeam', teamKits: lineupOf(p), bosses: [lineupOf(q)], maxRounds: 40, n: m, seed0: seedOf(key) + f }).then((r) => {
          // (r: the wins of p; the other side's wins are the fights p lost -
          // a fight on time counts as a loss for both in the game)
          const lost = r.n - r.wins;
          if (!flip) { c.w += r.wins; c.s += r.sweeps || 0; c.l += lost; } else { c.l += r.wins; c.ls += r.sweeps || 0; c.w += lost; }
          c.n += r.n; matchFights += r.n;
          report(`Season ${season} · matches`, { matches: true });
        }));
      }
    }
    // (in waves, so a Stop does not wait behind thousands of jobs)
    for (let i = 0; i < jobs.length && !stop(); i += 400) await Promise.all(jobs.slice(i, i + 400).map((f) => f()));
  };
  // A new lineup made against the lineups given.
  // style: 'copies' - from copies of their kits, built together (the
  // strongest start); 'free' - Free schools; 'new' - their kits only as
  // opponents, every kit from new school mixes (New builds). Without the
  // last two a league test ended with every lineup in the same three
  // schools: each new one started from copies of the one before.
  // noCopies (New builds only): no lineup starts from the kits it is made
  // against - 'copies' and 'free' become searches from new school mixes
  // too, each kit tied to a school or free to pick one.
  const STYLE = noCopies ? { copies: { noCopies: true }, free: { freeSchools: true, noCopies: true }, new: { noCopies: true } }
    : { copies: {}, free: { freeSchools: true }, new: { noCopies: true } };
  const make = async (opps, style, origin) => {
    const teams = opps.map(lineupOf);
    const base = fights;
    buildBase = base;
    phase = `making a lineup (${origin})`;
    const st = STYLE[style] || {};
    // (copies: from the first opposing lineup's builds; new / free schools:
    // from new school mixes - the Arena search starts each build from a
    // school the other two leave free)
    let start = null;
    if (!st.noCopies && !st.freeSchools) { try { start = opps[0].kits.map((k) => space.repair(space.fromJb({ slots: k.slots, pet: k.pet || null }), [])); } catch (e) { start = null; } }
    const r = await raidWar.optimizeRaidWar({ pool, makeSpace, bosses: teams, info: [{ weakTo: raidWar.ARENA_SCHOOLS }], plus: 0, climb: false, killShare: 0.5, budget: buildBudget, start, tune: true, maxRounds: 40,
      op: 'arenaTeam', roles: ['dps', 'dps', 'dps'], arena: true, shouldStop, onNote: () => {},
      onProgress: (p) => report(`Season ${season} · ${phase}`, { building: true, stage: p.label }) });
    made.push(fights - base); madePlan.push(buildCost(buildBudget, opps.length)); buildBase = null;
    if (stop() && (!r || !r.team || r.team.length < 3)) return null;
    const e = await add({ origin, season, style, kits: r.team.map((g, i) => ({ name: ['FRONT', 'MID', 'BACK'][i] || `Kit ${i + 1}`, genome: g })) });
    // A lineup that came back as one already in the league (fewer than 3
    // items apart) is not a new lineup: it takes no place.
    const twin = field.find((x) => x !== e && differs(e, x) < 3);
    if (twin) { field = field.filter((x) => x !== e); nextId--; copies++; note(`  a lineup made (${origin}) came back as ${twin.name} with ${differs(e, twin)} item(s) changed - not added`); return null; }
    return e;
  };
  const randomLineup = async () => {
    const sc = shuffle(SCHOOLS).slice(0, 3);
    // (OPT_SEARCH=arch: each around an archetype - the school and its partner)
    const ARCH = (process.env.OPT_SEARCH || '').split(',').includes('arch');
    const gs = uniqueLineup(space, sc.map((s) => { const sp = makeSpace(s); if (ARCH) sp.setArchetype([s, (raidWar.ARCH_PARTNERS[s] || []).find((p) => !sc.includes(p)) || null]); return sp.repair(sp.themed(), []); })).genomes;
    return add({ origin: 'random start', season: 0, kits: gs.map((g, i) => ({ name: ['FRONT', 'MID', 'BACK'][i] || `Kit ${i + 1}`, genome: g })) });
  };
  const line = (r, i) => `  ${i + 1}. ${r.e.name}${r.e.yours ? ' (yours)' : ''}: ${(r.score * 100).toFixed(1)}% of its 3v3 fights won${r.loaded != null && !r.e.yours ? `, ${(r.loaded * 100).toFixed(1)}% against the loaded` : ''}, ahead of ${r.wins} of ${r.played} - ${r.e.kits.map((k) => k.mastery || '-').join(' / ')}`;

  for (const e of entrants) await add(Object.assign({ yours: true, origin: 'loaded', season: 0 }, e));
  if (entrants.length) note(`Loaded: ${entrants.map((e) => e.name).join(', ')} (they stay in the league every season)`);
  // (nothing to make the first lineups against: random lineups of three
  // schools to start from; they usually drop out after the first season)
  while (field.length < 2) await randomLineup();
  if (field.length > entrants.length) note(`Started with ${field.length - entrants.length} random lineup(s) to make the first ones against`);
  note(`League of ${size} (Arena 3v3: one fight, FRONT / MID / BACK): ${plan.builds} lineups to make (about ${plan.perBuild.toLocaleString('en-US')} fights each with checks and tuning), ${seasons} season(s), ${perPairing} 3v3 fights a pair of lineups - about ${plan.total.toLocaleString('en-US')} fights`);
  let n = 0;
  while (field.length < size && !stop() && n < size * 3) {
    // (each against the three made last: the field grows as an arms race)
    const opps = field.slice(-VS);
    const style = ['copies', 'new', 'free'][n++ % 3];
    const e = await make(opps, style, `made against ${opps.map((x) => x.name).join(', ')}${style === 'copies' ? '' : style === 'new' ? ' (new schools)' : ' (free schools)'}`);
    if (e) note(`${e.name} made: ${e.kits.map((k) => k.mastery || '-').join(' / ')}`);
  }
  const out = [];
  let t = table();
  for (season = 1; season <= seasons && !stop(); season++) {
    await play();
    t = table();
    note(`Season ${season}:`);
    t.forEach((r, i) => note(line(r, i)));
    if (onTable) onTable(t, season);
    if (season === seasons || stop()) break;
    // The made lineups in the bottom half drop out, new ones take their places.
    const mine = t.filter((r) => !r.e.yours);
    const dropRows = mine.slice(Math.ceil(mine.length / 2));
    const drop = dropRows.map((r) => r.e);
    if (!drop.length) continue;
    // (kept: every lineup made can still be exported, not only the last table)
    dropRows.forEach((r) => out.push({ e: r.e, score: r.score, loaded: r.loaded, wins: r.wins, played: r.played, out: season }));
    field = field.filter((e) => !drop.includes(e));
    note(`Out: ${drop.map((e) => e.name).join(', ')}`);
    const top = t.map((r) => r.e).filter((e) => field.includes(e));
    // The new ones are made against the best two and the best loaded
    // lineup, so that they keep having to beat it too (against the top
    // three alone they were made against three near-copies of each other).
    const bestLoaded = top.find((e) => e.yours);
    const targets = bestLoaded && !top.slice(0, VS).includes(bestLoaded) ? top.slice(0, VS - 1).concat([bestLoaded]) : top.slice(0, VS);
    // New-school lineups that all dropped out are not made again: in that
    // league they were a third of the lineups and finished at 1-10%.
    const newAlive = noCopies || field.some((e) => e.style === 'new');
    const turns = newAlive ? ['new', 'free', 'copies'] : ['free', 'copies'];
    if (!newAlive && season === 1) note('No new-schools lineup stayed in: the next ones are made from copies and free schools only');
    for (let k = 0; k < drop.length && !stop(); k++) {
      const vs = k === 0 ? [top[0]] : targets;
      // (the counter from copies of the leader; the others take turns)
      const style = k === 0 ? 'copies' : turns[(k - 1 + season) % turns.length];
      const e = await make(vs, style, k === 0 ? `counter to ${top[0].name}` : `made against ${vs.map((x) => x.name).join(', ')}${style === 'copies' ? '' : style === 'new' ? ' (new schools)' : ' (free schools)'}`);
      if (e) note(`${e.name} made (${e.origin}): ${e.kits.map((k2) => k2.mastery || '-').join(' / ')}`);
    }
  }
  if (season > seasons) season = seasons;
  // (stopped while making lineups: what was fought so far, the new ones unplayed)
  t = table();
  return { table: t, out, seasons: Math.min(season, seasons), fights, plan, made, series: (a, b) => series(a, b), sweeps: (a, b) => sweeps(a, b) };
}

module.exports = { runLeague, leaguePlan, buildCost };
