# Build Optimizer (local)

Finds a build that beats another build in Arena PvP - 1v1, or a 3-kit
lineup against a lineup -, one that pushes a Depth, or the most Hunt boss
damage from your own items, using the game's own combat code (the same
engine as Battle Simulations, `server/battle-sim`). It runs only on your
computer; the game code is never served to anyone.

## Run

From the repository root (Node 18+):

```
node tools/optimizer/server.js            # one engine per CPU core minus one
node tools/optimizer/server.js --workers 6 --port 7317
```

Open http://localhost:7317. Each engine takes ~200 MB of RAM and runs
about 30-45 Arena fights a second: the optimizer never reads the combat
log, so its lines are not translated, kept or prepared for playback
(results and per-fight sums checked identical; OPT_FULL_LOG=1 turns it
back on).

## The page

Made for a PC screen (not phones): a top bar with the engines, a rail on
the left, tabs on the right.

- **Rail**: **+ New search**; **Running** - a card per search (stage,
  best so far, fights, time, a progress bar, its engines with − / + and a
  slider, **Open →**); **Queued** - searches waiting for engines, and
  searches cut short (window closed) with **Resume** / **Discard**;
  **Saved** - the runs kept on top (☆ on any entry saves it); **History** -
  every finished run, with a search box. ⧉ copies a run's build code.
- **Tabs**: New search, and every search opened (× closes the tab only -
  a running search goes on). The tabs open are remembered by the browser.
- **New search**: the mode on top, then three columns - the build /
  opponent / party (or your items in Hunt), the settings, and **Start**:
  a summary (mode, what it fights, fights, time), the engines for it and
  the button.
- **A search**: its numbers on top (win rate or clears, rounds per kill,
  fights, stage, engines, time) and, while it runs, what it has so far
  next to the log: the best win rate (or damage, series, clears)
  generation by generation and its rounds per kill, the current best
  build; a Depth check fills in its table, boss table and charts depth by
  depth as each one's fights finish; Dungeons shows the party now, how
  often each chamber is won and the levels cleared. Finished: the result
  (as before), **Continue** with the fights set next to it, **New search
  from it** (its mode and opponent / build / party in New search), **Copy
  code**, and the charts of how the search went.

## Several searches at once

- A new search starts at once if any engine is free (the engines for it:
  the slider in Start, all free ones by default), else it waits in Queued
  and starts as soon as one is.
- A search that ends gives its engines to the next one waiting, else
  lends them to the searches still running (faded in the top bar); a new
  search takes lent engines back first.
- − / + (or the slider) on a search's card or in its tab sets its engines
  from then on (it then gets no loans): up to the free ones; past that it
  asks, then takes them from the other searches (each keeps at least
  one). Lowering one lets a waiting search start.
- Through the site only whoever started a search (or an admin) can stop
  it or change its engines; taking engines from other people's searches
  is for admins.
- Each search keeps its own checkpoint (`results/_checkpoint-<id>.json`),
  so several cut short at once can each be resumed.

## Use

1. **Opponent** - paste one of:
   - a Community Build link (Copy Link on Just Build; the build is read from that site),
   - a full-build code from Just Build (menu → Export → To Just Build: items, equipped slots, pet and, with a lineup open, its 3 kits),
   - build JSON (a Local / Community Build object).
2. **Search** - 1v1 (pick which opponent kit to fight if they have a lineup),
   Lineup vs Lineup or **Depth push**, the item depth / quality the items
   are made at, the number of fights to spend (100 to 1,000,000 per run, Continue included), pet rarity / level, and:
   - **Only Legendary** - no Epic items (the Mythic slot is always filled),
   - **Without reforges**,
   - **More reforges** - new items come reforged about twice as often (about 3 in 4
     instead of 1 in 3) and reforged lines are changed more; a reforge still stays
     only if the build fights better with it,
   - Pet + carried item.
   - **Schools to avoid** (every mode, kept in this browser) - click a
     school to leave it out: no Legendary, Mythic or carried item with an
     effect of its school, no Mastery of it on an Epic or a reforge, no
     theme around it, and the school sweeps (Depth push, Free schools,
     New builds) skip it. A slot whose every Legendary is of avoided
     schools keeps them. Hunt: no item of yours with an effect of theirs.
     The Main school (Depth push) cannot be avoided; one school must stay.

   - **+ Add another lineup** (lineup) - after Load opponent, paste the
     next lineup and add it (up to 6; ✕ takes one out). The search makes
     one lineup for all of them, scored by the average of the series win
     chance against each (both sides' kits in random order, as in the
     game); the copies it starts from are the first lineup's kits. The
     result gives the series against each lineup and the matrix against
     all their kits. Every fight batch covers each of their kits, so 3
     lineups take about 3 times the fights of one for the same accuracy.
   - **Free schools** (lineup) - kits are not tied to the opponent's
     kits (see below).
   - **Build the 3 kits together** (lineup, on by default) - the kits
     start as copies of their kits (made unique) and take turns in short
     searches, 4 rounds with a different kit first each round, each scored
     by the series win chance of the whole lineup. One after the other,
     kit 1 took the effects and schools it liked and kits 2 and 3 were
     left with the rest.
   - **Tries** (1v1, lineup) - separate searches on a share of the fights
     each; the best (1v1: most wins of 200 new fights, lineup: series over
     100 fights per pairing) is kept. Two runs of the same search can end
     several points apart, so the best of 3 tends to beat one run with
     three times the fights.
   - **Ladder** (lineup) - lineup 1 is made against their lineup, then
     each next one against the lineup before it; a new lineup is kept
     only if it beats the one before (series over 50%, 100 fights per
     pairing) and does not lose clearly to the three before that (45% or
     more), so it does not go round in circles. The fights are split
     between the lineups; the result is the last lineup kept, with its
     matrix against their lineup.
   - **Aim at a series win chance of ...%** (lineup) - instead of the
     highest series chance, a lineup whose series chance against theirs
     is as close as it gets to the number set (e.g. 40: one that loses
     about 6 series in 10). It starts from Your lineup if one is loaded
     (the box under the opponent), else from copies of their kits (a
     mirror is near 50%); then each kit in turn is searched again, scored
     by how close the series comes to the target, the other two fixed,
     and kept only if the series gets closer on new fights; after each
     round of three kits the whole lineup is measured again (100 fights a
     pairing) and the closest lineup so far is kept. Stops within 2 points
     or after 8 rounds. Give it 20,000 fights or more (tested against a
     3-kit lineup: 4,000 fights ended at 23.5% for 30% and 58.8% for 75%;
     20,000 at 32.6% and 75.3%). No cleaning or tuning after it - both
     push the series up. Free schools, New builds, Together, Tries and
     Ladder are not used.
   - **Only check my lineup against theirs** (lineup) - no search: your
     lineup from a code (Your lineup, under the opponent), exactly as it
     is, fights theirs - each of your kits against each of theirs,
     **Fights per pairing** fights each (the same seeds every time, so a
     check repeats exactly). The result is the matrix, each kit's win rate
     and the series win chance, as after a search (with several opposing
     lineups loaded: the series against each and the average); Show
     fight and Copy code work as usual, Continue / Rerun do not (no search
     to go on from). The matrix fills in live as each pairing's fights
     finish.

   Depth push fights the Depth fight (as in Battle Simulations) at
   **Depth to push** with the items as made (not rescaled). Most wins
   first; then two sliders weigh the rest: **Damage** (fewer rounds per
   kill; a lost fight counts as 30 rounds) and **Survivability** (Health
   left at the end): score = win rate + 0.3 x survivability x Health left -
   0.1 x damage x rounds per kill. The default (60 / 20) lets speed lead
   once a build wins, so a Stun lock that keeps you at full Health does not
   beat a build that kills sooner. Fights run as on Live since
   Depth Adventures (1.0.10.45): the frontier tax reads the kit's Power, and
   the depth's region rules, enemy traits, the early enemy curve and the
   depth norm all count; no potions or shrines. **Depth bosses**: every 100
   depths is a Gatekeeper, every 500 a Major one, every 1,000 a Region
   Guardian, each with a trait that resists a school (Consecrated, Bleedproof,
   Poisonhide, Cinder Ward, Storm Ward, Frozen Core); with it on, the fights go round the next 6 boss depths
   (one of each trait) and the result lists each boss's win rate, rounds
   and Health left. Off, a boss depth (a multiple of 100) is fought one
   deeper so the normal monsters are measured. Kill time is
   counted in fractions of a round (the last round by the share of its
   damage the kill needed: 2 rounds with half of round 2 needed = 1.5), so
   more damage counts even before it saves a whole round; every build is
   tried on the same fights (same seeds), which halves the noise between
   two builds. Without a Main school and with at least 5,000 fights the
   search first sweeps the schools (40% of the fights, a short search led
   by each) and goes on from the best three - a free search tends to stay
   in the first school that wins (Shadow: its Stun keeps the monster
   still). Masteries outside the build's two main schools, on Epics and
   reforges, are then turned into damage stats if that is not worse
   (first all of them, else only those of schools no effect uses).
   Health and defense lines are left to the fights: stripping them all at
   depth 225,000 killed faster but lost 6 fights in 10. **Kill within (rounds)**
   counts a fight as won only if the monster dies within that many rounds
   (the game's own round limit there is 20; a build that lasts it out can
   win without killing, this setting rules that out). **Main school**
   (optional) makes every build lead with that school: themes start from
   its Mastery and only builds whose top identity school it is count. The Opponent box is
   optional there: a build loaded into it is a starting point. Monster
   Health grows very fast with depth, so the depth to push should be near
   the item depth (items at 10,000 clear about 12,000). Item depth follows
   Depth to push + **Gear ahead of depth** (how many depths deeper your
   gear is than the depth fought; negative: behind) until it is edited;
   a check with Items at each depth puts the items at each depth checked
   + Gear ahead; the page and the log say how much
   stronger the monsters are (Glossary: more than 55 depths past the Gear
   Level, x1.0075 per depth) and the log warns when nothing has won after
   5 generations.
   **Hunt** builds the most Hunt boss damage from items you have. The
   Hunt boss (the game's runHuntBossCombatSim) is a dummy that hits for
   about 1: 10 rounds at depth 1, no pet, so only damage counts - but its
   hits fire on-hit effects (the Thorns reflect hit it for ~200 million
   in a test, scaled by Attack Power and Thorns Mastery, not by its hit),
   and you stay at full Health, so Sanguine effects (Crimson Strike x2.25,
   Sanguine Fury, Bloodthrill) are always on; a Hunt can
   boost Poison or Burn damage (Hunt Poison / Burn damage x).
   **Highest damage per round** scores a build round by round instead: per
   round the median damage over its fights, summed over the 10 rounds (a
   typical fight). A proc that lands a big hit only in some fights no
   longer lifts the build; damage that comes every fight wins. The result
   shows both (mean damage and round by round). Add items in
   card 1:
   - screenshots of your inventory list (many items each) or of an item's
     detail view: drop, pick or
     paste them. They are read in the page with Tesseract.js (loaded once
     from jsDelivr, as the Raid import does). The font trips OCR ("4"
     reads as "+" or "%", "8" as "B"), so every number is checked against
     the game's own roll: a stat line is rollBudgetStatValue(stat, rarity,
     depth, low / mid / high, quality) and Defense ensureArmorDefense(...),
     exact on real items. The rarity, depth and quality that make the most
     lines match are taken and each line gets the exact roll it is a digit
     or two from; a line that matches no roll (a reforged one can sit
     between tiers) keeps what was read and is marked ⚠. Legendary and
     Mythic items are recognised by name (their effect comes with it);
   - a full-build code (all its items) or a Community Build link (its
     equipped items).
   The items go to the **Bank**: backpacks (sets) of your items, as many
   as you like (up to 30, 600 items each) - **+ New backpack**, Rename,
   Delete; Hunt uses the backpack picked (or **All backpacks**, each item
   once). An item already in the backpack (same name, slot, rarity,
   depth, quality, reforged line and stat lines) is skipped when added
   again; one that is also in another backpack says "also in …". Items
   show as the game's item card (as on the wiki, without the sparks):
   rarity, slot, depth, quality, name, lines (the reforged one ⟲), the
   unique effect. ✎ (or a click on the card) edits it - every field, the
   reforged line, Copy / Move to another backpack. Opened through the
   site the Bank is kept on Just Build for your account (Postgres,
   `/api/optimizer/bank`, the same on every computer); opened on the
   optimizer's computer (localhost) it is kept there
   (`results/_bank.json`). The list a browser kept before the Bank goes
   into a backpack the first time.
   A screenshot no item came from (or one with no slot or stat line)
   goes under **Not read**, apart from the backpack: its screenshot and
   what was read, to fill in by hand (slot, rarity, depth, quality, stat
   lines, Defense, effect) and **Add to the backpack**, or Discard. An
   item with a ⚠ keeps its screenshot: ✎ shows it above the fields.
   Both are kept in this browser only (IndexedDB, the newest 300).
   A site that has no Bank yet (404) keeps the backpacks in the browser
   for now; they go to the account the first time the site has it.
   **Only Legendary (from the catalog)** builds from every Legendary in
   the game instead (made at Item depth / Quality, reforges if on, the
   Mythic slot from the Mythic catalog), searched like Depth push but
   scored on Hunt boss damage (log scale: 0.01 = 1% more); your items are
   not needed then. **No Mythics** leaves the Mythic slot empty, for your
   items and for the catalog. (Test, items at 10,000: 97.6B damage with a
   Mythic, 16.9B without.)
   The list stays in this browser and every field can be edited. The
   search puts an item in each slot (one Mythic, no item or Legendary
   effect twice): each slot in turn gets the item that deals the most with
   the others fixed and, with **Reforge** on, each equipped item its best
   reforge (one line, as in the game: an item already reforged only on that
   line; the new value is the game's rollReforgeAffixValue - the old line's
   place between its low and high roll carried to the new stat), repeated
   until nothing improves, then random kicks while the fights last (a kick is kept only if it is better on the search's fights and again on new ones)
   (reforges to a Mastery outside the build's two main schools are not
   tried). Hunt
   damage swings about 25% fight to fight, so builds are compared on the
   same seeds, screened on 8 fights and the best three checked on 32; the
   result is measured again on 100 new fights. Test with 96 items: about
   600B damage without reforges, 1,250B with.
   **Dungeons** finds the best party for the Sunken Crypt (the only
   dungeon in the game now): three kits, FRONT / MID / BACK, each with a
   rune (Taunt, Bulwark, Warding, Shared Healing, Cleave, Bloodlust,
   Executioner; one each - a loaded party's runes at the levels its code has, as each rune has its own level in the game; every other rune at Rune level), through 6 packs and 3 bosses
   with Health carried from chamber to chamber and a heal at each boss
   checkpoint, at the **Dungeon level** set. The budget is in **runs** (a
   whole crypt each, about 2-3 s per engine). A party scores by full clears,
   then progress through the chambers - the chamber it loses counted by
   the share of the enemies' Health it took off, on a log scale - and
   Health left, so even a level where the first pack cannot be beaten yet
   ranks parties (deep levels are lost to the 40-round limit: the party
   lives but cannot kill in time) - Health at the boss checkpoints (before
   their heal) counts too. **Climb levels** (on by default): once the party
   clears the level in a third of the check runs, the levels above are
   tried (+1, +2, +4 ... then halving back, 8 runs a level) and the search
   goes on one level above the highest it clears - also right away for a
   loaded party; a kit's search ends as soon as its party clears the level
   (2/3 of 16+ runs) instead of spending its whole share there. A level the
   probes reach (8 runs each) is confirmed on 16 new runs before the search
   moves there (one level down at a time if it does not hold). A level far
   out of reach (no clears, under 2 chambers - a start set too high) teaches
   the search nothing, and as the enemies grow smoothly (about +20% Health
   and +14% attack a level) the party cannot clear the level below either:
   it goes down to the highest level it clears and on from one above it.
   Once the search has cleared a level it never goes below it: if the level
   above is out of reach, it stays on the cleared level (where runs still
   tell parties apart) and makes the party stronger there until the level
   above comes within reach.
   Every new highest level cleared is saved to History at once (its own
   record, "saved during the search"), and the checkpoint keeps the level,
   so a found party is never lost to a Stop, a closed window or a crash.
   The result is the party of the highest level it still clears (a third
   of the final runs or more). Each measurement's runs are spread over all the engines
   (2 runs a job, same seeds), so more cores are used in full. Test (3
   engines, from level 3, 3,457 s each): before these changes the party
   cleared level 16 in 90%, 17 in 40%, 18 never; now 16 in 100%, 17 in 98%,
   18 in 45% (40 runs a level, the same seeds). **Run
   until level**: climbs until a party clears that level (a third of the
   check runs), however many rounds it takes; **Runs** is then the size of
   one round (a third per kit) and Stop ends it (through the site the
   fights limit caps it). Start
   where a party clears and let a long run push. **Quality %** matters a
   lot here: the game gives a kit 1.0x power at 100% average quality and
   1.4x at 105% (+8% a point above 100) - Health, attack, power and
   Masteries. Test (quality 105%): a random party went from 0 clears to
   100% at level 20 in 4,100 runs (before the lost-chamber score the best
   party stopped at 15). The runes are tried first (each kit every free
   rune), then each kit is searched with the other two fixed (no identity
   school in two kits; unlike Arena, the game lets Dungeon kits share a
   Legendary / Mythic), runes again, repeated while the
   runs last; every party runs on the same seeds. Items are rescaled to
   depth 10,000 as in Arena, so only their quality matters. A Dungeon
   lineup loaded in card 1 (code with its 3 kits and runes) is the start.
   The result lists the clear rate, chambers reached, Health left, how
   often each chamber is won when reached, and the party (the code loads
   in Just Build as a Dungeons lineup with its runes). The Dungeons code
   reads its combat log, so the engine turns the log on for these runs
   only (only its translation skipped - checked identical runs; without
   the log the runs come out different); they share the search engines.
   Test: a random party at level 9 cleared 0 runs; after 900 runs the
   party cleared 100% with 93% Health left.
   **Roles**: FRONT takes nearly every hit (6-24x its Health a chamber),
   MID and BACK only boss hits that their Armor, Block, Dodge and Resist
   do not touch (a value scan: those lines worth exactly 0 there). So
   FRONT's new items and reforges lean to Health, Armor, Life Steal and
   Block, MID and BACK never pick those four, a reforge or a new Epic affix
   replaces them first, and each new MID / BACK kit is also tried with
   them turned into damage (on a level-27 party that alone took level 27
   from 27% to 75% of clears). **Tuning rounds**: after two rounds of the
   search that gain no level, a round tunes each kit with the Tuner (see
   Fine-tuning; a value scan of the kit in the party, its weakest lines
   re-rolled, its weakest effects and pet swapped, a change kept only if
   it wins on new runs) - at the level the search is stuck on, its 4 runs
   a build are mostly luck. Tests (4 hours, 7 engines): from level 10,
   level 24 cleared in 17% of runs at the end (21 in 58% without roles and
   tuning rounds); from a level-24 party, 26 in 10% and 25 in 73% (25 in
   48% without roles); from a level-28 party, 28 went from 31% to 48%.
   A new kit from the search replaces one only on a gain (not a tie: that
   undid tuning), and the result is the better of the party that cleared
   the last level and the party at the end, run on that level.
   `OPT_DG=noroles` / `notune` turn them off. Dungeons batches skip the
   log's per-line fighter snapshots (a third of a run, not read by the
   fights; checked identical), so a run takes about half the time.
   - **League** - lineups made by the optimizer, and your lineups from
     codes (Load lineup, + Add another lineup; each stays as it is and in
     the league every season), play a series against every other lineup
     (Fights per kit pairing for each of the 9 pairings, kept between
     seasons). The table ranks them by the average series win chance
     against the whole league, so one that only counters another does not
     top it. After each season the made lineups in the bottom half drop
     out and new ones are made: the first a counter to the leader (made
     against it alone), the others against the top three; while the league
     fills, each against the three made last (two random lineups to start
     from when no lineup is loaded). A lineup is made as Lineup vs Lineup
     makes one (Fights to make a lineup, a quarter more to tune), taking
     turns: from copies of their kits, from new school mixes (New builds)
     and with Free schools (a test where each started from copies ended
     with every lineup in the same three schools). Making
     one takes more than its Fights - scouting their kits (each against
     each, 30 fights), measuring every kit tried, the polish's checks:
     about Fights × 1.25 + 9,000 per opposing kit (measured against 6 kits: 57,000-60,000 fights with Fights 1,000 or 4,000 - the final checks of every short search and the Tuner's value scan do not shrink with Fights).
     The time estimate counts that and every pairing; while it runs the
     progress shows the fights still to come and the time left from the
     speed so far. The result: the table, who beats whom, the kits of the
     top three and a code for each lineup.
3. Watch the progress (the search's tab: live charts, the current best
   build, the log). The stage and every log
   line name the kit and the archetype being worked on (its identity
   schools, as Just Build names a kit), e.g. `Kit 1 · SHADOW EXECUTE ·
   generation 5`, `Tune kit 2 · THORNS VAMPIRE`, `Hunt build · SHADOW THORNS`.
4. **Result** - win rate (lineup: the matrix of your kits vs theirs and the
   series win chance), the items, and a full-build code: in Just Build
   menu → Import → From Just Build, paste, Import. Items, equipped slots, pet and lineup load
   in one go (switch Equipment to PvP to see the kits).

## What it builds (game rules)

Items are made with the game's own functions (`rollBudgetStatValue`,
`ensureArmorHealthAffix`, `ensureArmorDefense`), so values match real drops:

- **Legendary / Mythic** - every template for the slot, its fixed affixes
  and roll tiers; one Mythic; optional **reforge** of one affix to any stat
  of the slot's pool the item does not already have (never the guaranteed
  Health line of helm / shoulders / chest / legs).
- **Epic** - any 4 affixes from the slot's pool (`getStatsForSlot`); helm,
  shoulders, chest and legs get the guaranteed Health line, armour slots
  get Defense. (Rare and Common have fewer and smaller affixes, so they
  never beat an Epic and are left out.)
- **Pet** - any species at the chosen rarity / level; it carries a
  Legendary (effect only, at the rarity's strength) once level 25+ and rare+.
- **Legendary variants** - in the game's bundle but not on Live yet, so off
  by default (`server/variants-live.js`). Ticked, the Ancient, Cursed and Fused
  versions of the Legendaries are searched like any Legendary: the base
  item's slot and affixes with the variant's effect and name (template id
  `v:<variant>`). At most one Cursed item in a build, as in the game
  (Hunt from your items too). The **Legendary variants** checkbox is in More
  options, in Hunt next to No Mythics; it covers the pet's carried item too.
- No Legendary / Mythic effect twice in a build (the pet's carried item
  counts). In an Arena lineup no effect and no identity school (the two
  highest Masteries with 12+ points) is shared between kits; a Dungeon
  party only keeps the schools apart (the game allows the same Legendary
  in several Dungeon kits).

Not modelled: tempered items (Temper scales a drop's values by new ÷ old
quality) and quality above 100% except as a setting for every item.

## Builds that make sense (synergy.js)

**What the engine says about lines** (its own stats, no fights):

| Stat | Cap | Epic lines to the cap | with Fate |
|---|---|---|---|
| Crit Damage | 300% | 2 (77 a line at depth 10,000) | |
| Attack Speed | 50% | 3 | |
| Block | 35% | 5 | 3 |
| Dodge | 15% | 4 | |
| Life Steal | 8% | 4 | |
| Crit Chance | 50% | 5 | 2 |
| Resist | 90% | about 13 (5 lines: 65%) | 7 lines: 87% |

- **Lines at a cap are trimmed** (Arena, Dungeons): a chosen line (Epic
  affix, reforge) whose stat reads the same without it becomes a Mastery,
  power or Health line. No caps are written in the code - "reads the same
  without it" covers Fate too. `OPT_SEARCH=notrim` turns it off.
- **Armor does nothing in Arena**: 4 Resist lines of a kit turned into
  Armor (Defense 81,000 -> 210,600) won and lost the same 300 fights, fight
  for fight. Arena searches never pick it (`OPT_SEARCH=armor`: allowed).
  In Dungeons it is the tank's main line.
- **Resist does nothing against Attack damage**: two kits against a
  VAMPIRE kit (90% Attack damage) with their Resist lines turned into
  Health went 14% -> 27% and 26% -> 33%. Searching with a core of
  Health, Dodge and Block against such a kit was tested and lost
  (0%, 0%, 14%, 0% against 16%, 14%, 17%, 60% with the usual core), so
  the core stays Resist, Block, Health (`OPT_SEARCH=physcore`: the
  physical core for 1v1 and Counter search).

**Limits for the accounts that use it through the site.** An admin sets
them in Just Build's Admin Panel (Users -> Optimizer limits): for each
account with the Optimizer, and a Default row for the rest, the most
engines and the modes. The site sends them with every request
(`x-optimizer-max-engines`, `x-optimizer-modes`, next to the fights limit)
and the optimizer enforces them:

- *Engines*: all of an account's running searches together hold at most
  that many - when a search starts, when idle engines are lent out and
  when engines are set by hand. A search over the limit waits for the
  account's own searches; the ones behind it in the queue go ahead.
- *Modes*: the others are not shown on the page and are refused (Run,
  Continue, Rerun and Resume of a search in a mode since taken away).
- *History*: an account sees, opens, saves and copies only the searches
  it ran itself; the kit library takes only its own records. Someone
  else's running search shows as "Another user's search" with its engines
  and nothing else; finished ones not at all. Records made before this
  have no owner and are for admins only.

Admins, and the computer itself (localhost), have no limits and see
everything, each record with who ran it.

**Depth push, Fewer actions a round.** A third weight next to Damage and
Survivability: among builds that win, the one with fewer actions in a
round scores higher - the lines of the fight's log (its attacks, the hits,
every effect that triggers), so the fight plays back faster in the game.
At 100, five actions fewer a round are worth as much as 10% more wins.
The engine counts the lines without keeping a log. Fewer rounds per kill count with
it: the rounds weigh at least as much as this weight, whatever Damage
weight is set to. Vampire at
depth 10,500, two searches each on 6,000 fights: 13.3 and 15.5 actions a
round at weight 0, 7.2 and 8.6 at 100, all four at 100% wins and 1.3-1.4
rounds per kill. The result shows the build's actions a round.

**New builds only** (1v1, Lineup, Counter search, League). Their kits are
opponents only: nothing starts from a copy of one, the kit library is
left out, and every build is repaired to share at most N effects
(Legendary, Mythic, pet - 6 by default) with any one of their kits, so
the result cannot drift back into a copy. Each kit in the result says how
many effects it shares with the kit of theirs it is closest to.

- Kits searched alone against the top Arena lineup were as strong with a
  limit of 6-8 as with none (Vampire 78-81% against 74%) and clearly
  weaker at 4 (Fire 27% against 49%).
- Lineup drafts the three kits (`draftLineup`): every school alone on a
  short search, the best three longer in tries of 50,000 fights or more
  (searches of one school end 20-30 points apart, more fights on one do
  not close that), a Mythic two kits hold settled by building each holder
  again without it, the other shared effects dealt to the kit that loses
  most, each kit settled with the others' effects barred.
- Against the top Arena lineup on 1,000,000 fights this ended at a series
  of 36% (copies of their kits: 52%). The kits alone were 68/100/89,
  22/92/57 and 52/93/59; as a lineup, with no effect in two kits, 30/49/56,
  28/99/14 and 16/42/31. The effects every school wants (Fate first) go
  to one kit only, and that is what a lineup of new builds pays for.

**Tried and not kept (Arena, against the top lineup, 300,000 fights a run).**
The code stays in `search.js`, wired into no mode:

- *A build put together slot by slot* (`constructBuild`,
  `OPT_SEARCH=construct`): three runs a school at 54,000 fights gave
  68% / 38% / 58% (Vampire / Lightning / Fire) with it as the start and
  74% / 48% / 49% without. Runs of one kind differ by 20-30 points.
- *A score by damage pace* instead of wins and health margin: from 20
  fights it put pairs of strong builds in the right order 90% of the time,
  wins + 0.15 x margin 94%.
- *A lineup drafted from solo builds* (`draftLineup`: every kit searched
  alone, each effect two kits hold given to the one that loses most
  without it): series 54% with the schools given and 19% with the schools
  picked by short solo searches, against 52% for the Lineup mode.

What those runs did show: a kit needs about 50,000 fights (a Vampire kit
from nothing wins 34% against the top kits after 8,000 and about 74%
after 54,000); kits built one after the other starve the later ones of
effects (series 12%); Fate is worth 14 to 62 points to whichever kit
holds it, and only one can; of ten schools searched alone only Vampire,
Fire and Lightning won anything against all three top kits.

**Kit library.** Builds known to be strong that searches start from:
`meta/*.txt` (full-build codes shipped with the optimizer - drop your own
there) and History (kits of lineup / 1v1 / league results and of their
opponents, parties of Dungeons results). Lineup (kits built together):
library kits are measured next to the copies of their kits (20 fights a
pairing) and the best legal three start the search when they beat the
copies by 2 points - against a lineup the optimizer had made, 99.8%
against 53.6% for the copies. Counter search: they start each school's
counters and are candidates themselves. Dungeons with no party loaded: the
library's parties are run level by level and the best is the start - the
Sunken Crypt reached level 34 in 100 runs (27-29 after 50 minutes from
three new kits). "Start from the kit library" in More options turns it off.

**Counter search** (Lineup vs Lineup, More options; for long runs): every
school is built on its own against each of their kits alone, the result
lists who beats whom, every counter, the copies and the library kits are
measured against all their kits, and the three with different identity
schools and no shared effect that give the best series are polished and
tuned. About 60% of Fights go to the counters (Fights x 0.6 / 30 a
pairing of school and kit): give it 1,000,000+.

**The Emberforge** has its own roles: its final boss swaps your FRONT and
rearmost kits every 4th round (Backdraft) and gains +10% attack a round
from round 6 (Overheat), so a damage kit in BACK ends up in front and
dies. FRONT and BACK are built as tanks, MID deals the damage
(`OPT_DG=sunkenroles`: the Sunken Crypt roles). From a top Sunken Crypt
party at level 20, 2 engines: level 29 after 7 minutes, 28 after 19 with
the old roles. (Kit searches there also ran the Sunken Crypt by mistake -
fixed.)

**Arena core.** Lines a build's school does not need go mostly to Resist
Rating, Block Rating and Health - what top players fill them with (a top
VAMPIRE EXECUTE kit: Resist / Block Rating on nearly every Epic, 85%
Resist, 35% Block). Drawn at random before (Armor, other schools'
Masteries, the other power stat), a build searched from scratch reached
0-48% Resist. Test: a VAMPIRE or LIGHTNING build searched from scratch
(4,000 fights, 3 runs each) against that player's VAMPIRE EXECUTE and
LIGHTNING SHADOW kits, then 200 new fights each: 11% average win rate
before, 36% with the core (Resist 81-90%, Block 25-35%). Free Epic lines
and themed reforges lean to it; not in Hunt or Depth push, and the
Dungeons damage kits avoid those lines as before. `OPT_SEARCH=nocore`
turns it off.

Every Legendary / Mythic effect has a row in `synergy.js`, written from the
game's effect texts and combat formulas: its school, what it needs to do
anything and what it provides. For example Ambush needs Stun and crit,
Nightfall provides Stun, Iron Bound needs Block and provides Barrier,
Shatter needs Freeze and crit. A school's Mastery provides its status once
the build commits to it (proc chance = min(1, Mastery / full-kit budget) x
cap, the budget being about 8 Mastery lines), from 3 lines on here; 2+
rating lines provide crit / block / dodge / heal.

- New builds are drawn around one school (sometimes two): items with that
  Mastery and effects of that school are picked far more often, and an
  effect whose needs the school cannot meet rarely. Drawn builds average
  11 lines of their main school, like real ones.
- Reforges and Epic affixes also pick what the effects need (Critical
  Rating for crit effects, Block Rating for block effects ...).
- Mutations often replace an item whose effect does nothing in the build
  or belongs to a school it barely has.
- Each effect that does nothing costs a little score (0.02): the fights
  decide, this only breaks near-ties toward builds that make sense.
- Reforges and Epic affixes: mutations mostly go for the build's own
  stats (its two main Masteries, power, Crit, Crit Damage, Attack Speed,
  what the effects need) and only now and then for any stat. Each chosen
  line (reforge or Epic affix) that is a Mastery outside the two main
  schools costs 0.004 - a line or two of Holy in a Shadow build adds next
  to nothing and would otherwise drift in on noise. Fine-tuning does not
  try such Masteries either. At the end (Depth, 1v1, Lineup kits, Hunt
  from the catalog) they are turned into damage stats if the build does
  no worse. (Test at depth 225,000, 20,000 fights, 3 runs: 3-5 such lines
  before, 0-1 now.)

The result shows for each build its schools (lines and commitment), its
effects (red: needs something nothing provides; dashed: a school the
build barely has) and, from fights against the opponent(s) or the depth:
rounds, damage dealt / taken, healing, barrier, damage by type and the
main contributors.

Holy and Thorns give no status of their own; most of their effects need
Block, then Barrier (Iron Bound / Spike Mantle turn blocks into Barrier).
A new build of either school counts on setting that up (block lines from
the start), so their effects are not drawn as if they could never work:
before, a fresh Holy / Thorns build got their effects at a tenth of the
odds and the search drifted toward schools that need nothing (Thorns led
6% of new builds, now 11%; working own-school effects per Thorns build
4.4 -> 5.6, per Holy build 4.6 -> 5.4). Every Mastery rolls the same
values (26,250 / 35,000 / 43,750 on a Legendary at depth 10,000); what
differs is the effects, and Shadow has 5 of the 18 Mythics with its
Mastery (Execute 3, Frost 1, Holy 1, the others none).

The table was checked effect by effect against the game's own effect
texts and formulas (all 104). Fixed then: Shadow Echo needs no burst
(every Shadow proc echoes), Shadowstep gives Dodge (feeds Evasive Flow),
Bloodfeast and Coup de Grace work without anything else, Bloodhunt gives
Execute / crit only with 8+ Execute pieces (Barrier always), and Fate
works only at 99%+ item quality (checked in the engine: +50% Health and
Attack Power at 100%, nothing at 98%), so below that it counts as dead.
Not modelled as rules (the fights and the value scan measure them):
Execute set sizes (4+ / 6+ / 8+ pieces), which stat an effect scales
with, and what the school-less Mythics (Arcane Echo, Overload, Chaos
Theory...) multiply.

## Fine-tuning and values (tune.js)

With **Fine-tune affixes & items** (on by default) the search is followed
by a tuning pass, on top of the set fights (about a quarter more, at least
one full round per build):

- Value scan: the build fights with one effect switched off (the item's
  stats kept) and with all lines of one stat at 0. A line's value is its
  share of its stat's value. Each value is measured in 4 blocks of fights
  on fixed seeds and shown with its standard error (±): PvP fights run
  20-40 rounds and drift apart, so a handful of fights cannot tell a real
  change from luck (one effect measured -25..+16 points over 4 seed sets
  at 6 fights per pairing, -6..+3 at 30).
- Tuning: the lines of the least valuable stats are re-rolled (a reforge,
  or another Epic affix) and items whose effect is worth little (or less
  than its noise) are swapped for other items of the slot. Candidates run
  in two stages; the best is checked against the current build on new
  fights and kept only if the gain is above 1.5 ± (and the lineup rules
  still hold). Repeats while the tuning fights last.

Score used by values and tuning: win rate, plus a little Health margin and
speed (fewer rounds), so values still rank when everything is won (Depth
push: the Damage / Survivability sliders, as in the search).

The search's win rate estimate leans toward the win rate of all builds
tried so far (not 1/2), so a leader with many fights does not stay on top
by its fight count alone; leaders are re-tested up to 64 fights.
1 point = 1% win rate.

The result shows each build's effect values, stat values, the value of
every affix line (red: below its noise), the changes tuning kept, and:

- Offense: rounds, damage per fight, damage by type, main contributors.
- Survival: Health, Resist, Dodge, Block, Life Steal, Armor; damage taken,
  healing and barrier per fight and sustain = (healing + barrier) / damage
  taken; Health left at the end; how often and in which round it dies;
  damage taken by type (the same fights seen from the opponent's side) and
  healing by source.

Long runs tune longer: with more than 12,000 tuning fights each
measurement gets more fights (up to 3x, so smaller gains clear the noise)
and a round that keeps nothing is followed by a fresh scan on new fights
before tuning stops (it used to stop at the first such round).

## Pet

The value scan includes the whole pet (species bonus and carried effect),
tuning also tries other species, and the result compares every species
for the build: all of them on a short run, the best five (and the current
one) on full blocks, as points against the current one.

## History, Continue, Show a fight

**Stop & save** ends a search and keeps its best so far: the search first
runs its final check on it (up to a minute or two - the button reads
"Stopping - final check…"; keep the optimizer running), then the result
goes to History ("Saved to History"), and **Continue** goes on from it -
also after a restart (open it from History, Continue). There is no Resume
after Stop & save: Resume is for a search cut short (closed during the
final check, it is offered too). A search cut short without Stop (window closed,
Ctrl+C, the computer turned off) is not lost either: every 30 s, and when
the window is closed, the optimizer writes a checkpoint
(`results/_checkpoint-<id>.json`, one per search: the best build so far -
each kit in a lineup, the party in Dungeons - with the fights done).
After the next start they are in the rail under Queued ("cut short")
with **Resume** and **Discard**. 1v1 (one try), Depth push (without the school sweep) and
Hunt from the catalog resume exactly where they were: the checkpoint holds
the whole search - population, the fights of up to 2,000 builds measured,
generation, fight count and seeds - so it goes on from the same
generation; closed during cleaning / tuning, it tunes the build it had
found again. The other searches (lineup, Dungeons, Hunt from your items,
the school sweep, Tries, Ladder) resume from their best so far with the
fights they had left. Through the site only
the one who started it, or an admin, can resume or drop it.

- Every finished search is saved in `tools/optimizer/results/` (not in
  git). The rail lists them (Saved, History); a click opens one in a tab
  to look at, copy, rerun a kit or continue.
- **Continue** (in the result's tab) searches on from that result with
  the Fights set next to it - a new search, in its own tab (a lineup kit
  by kit, the others fixed each time), then tunes. Dungeons: from the
  party, at the level it got to, with the Run until level, Climb and rune
  level it had.
- **Show a fight** (or **vs** one of their kits) runs one fight of that kit
  with the full combat log, round by round, with both sides' Health.

## How it searches

### Arena 3v3 (Lineup 3v3, League): library kits first

Proven kits - the top Arena kits (meta/) and History's Lineup / League /
Lineup 3v3 results (the kit library) - are tried whole, not only as GA
starts: a search from new builds first tries whole legal teams of library
kits (up to 24, by the budget), then every slot tries library kits of any
school as they are (2-8 at the start, 1-3 each round); each is kept only
when the whole team does better on fresh fights. Benchmark
(`dev-lineup/arena-bench.js`: Lineup 3v3 from scratch against the top
lineup, 6,000 fights, each team on 600 fresh fights): the old search 31.9%
wins (24.7 / 0 / 71.2), library kits in each slot 92.6%, with whole teams
of them first 97.4% (97.5 / 97.5 / 97.3 / 97.3 - the same three top kits
in another order: the order alone decides most of a 3v3). Archetypes
(each kit kept to a main school and a partner, `OPT_SEARCH=arch`) made
tidier kits that won less (3.1%; 65.8% with the library) - off.


A genetic algorithm. It starts from the opponent's own build (a mirror
wins about half, so there is something to improve on), builds around one
or two schools and a few random ones; 20 builds per generation; the best 4 are re-tested
with more fights each generation (so a lucky streak does not stay on
top); the rest are bred slot by slot from good builds and mutated (an
item - mostly one that fits the build's schools -, a reforge, an Epic affix, the Mythic, the pet or what it carries).
At the end the top 3 get at least 60 fights each and the best is kept.
The final check also takes the two best builds seen with enough fights
that are no longer in the population (a lucky streak of another build
can push a good one out): at depth 229,000 (6,000 fights, 3 runs each)
this took the kill time from 4.13 to 2.91 rounds on average.
The re-tests grow with the budget: up to 64 fights per leader at 7,700
fights or less, then budget / 120 (800 at 96,000+), and the final check
budget / 250 (60 to 400): 64 fights tell builds apart only to about ±6%,
so without this a long run stopped improving. A PvP build scores by its
win rate (with a small prior) plus the Health margin; near the ceiling
(85% wins and up) the margin weighs more (0.15 -> 0.5 at 100%), as every
build there wins about as often and one that wins with Health to spare
holds up better against other builds. The lineup polish does the same
with the series chance.
A lineup is made in two steps.

1. Build, kit by kit, each against all of the opponent's kits: kit k
   starts from a copy of their kit k (their lineup follows the same rules,
   so the copies share no effect or school) and keeps off the schools and
   effects the later copies need. With **Free schools** (and 6,000+
   fights) it is a school sweep instead: 30% of the fights go to a short
   search led by each of the 10 schools against all their kits (their kit
   led by that school, if any, is a starting point), the log lists each
   school's win rate per opposing kit, and the three schools with no
   identity school shared that give the best series chance are built in
   turn (15%, strongest first, later kits keep off the earlier kits'
   effects and schools). The polish starts from these kits and, as
   before, their kits. A school from scratch needs a few thousand fights to
   compete with a tuned kit, so give the sweep at least 30,000 fights in
   total (about 900 per school). Against SHADOW HOLY / THORNS VAMPIRE /
   FIRE FROST at 40,000 fights the sweep found FIRE FROST / SHADOW THORNS /
   LIGHTNING HOLY at 95.2% series and the copies 97.7%: their tuned kits
   are hard to beat from scratch, so try both.
2. Ideas (20% of the fights): the weakest kit is built again in up to
   four free schools - each its own search led by that school, then kept
   only if the series goes up on new fights. A build of another school
   thrown into the kit's own search loses at once to the kit that search
   has refined, however good it would be once worked on; on its own it
   gets that work first. Before the polish, so a kit taken is polished
   too. Tested (3 runs each against a lineup the optimizer made, 12,000
   fights): 94.1% series with, 94.1% without - no loss, more schools
   tried. `OPT_LU=noideas` turns it off (polish back to 55%).
   (Dungeons has the same as idea rounds, off by default: from a level-26
   party both reached 29 in 85 minutes, and where the party was stuck an
   idea of another school reached 0-2 chambers against its 4-7;
   `OPT_DG=incubate` turns them on.)
3. Polish (about a third of the fights): each kit in turn is searched again,
   scored by the series win chance of the whole lineup. Both sides' kits
   are paired at random, so every kit can meet every opposing kit; a kit
   may specialise when the others cover what it loses to. A polished kit
   is kept only if the series chance goes up on new fights: the search's
   own fights flatter its best build (the best of many noisy ones), so
   the old and the new kit are measured again on the same new fights
   (budget / 25 a pairing, 40 to 200) and the new one must win there
   (kit reruns, 5 runs each: series 67.7% against 66.9%; `OPT_SEARCH=nofair`
   turns it off). Common seeds for Arena fights (as Depth uses) were
   tried and did worse (65.3%): the search fits the seed set.

Final pick: the lineup as it stood after each step (built, each polish
pass, an idea or counter kept, tuning) and every legal mix of those kits
(no identity school or effect twice) are measured on the same new fights
(60 to 200 a pairing), and the best series is kept; the log says when a
kit comes from earlier in the search. Nothing is fought when the lineup
never changed. 15,000 fights, 4 runs each: series 50.3% against 48.9%
without (top Arena lineup; within the noise - it took part in 1 run of 4).
`OPT_LU=nofinal` turns it off.

The result matrix is measured on new fights: 100 a pairing, or after a
final pick 100 to 300 (3% of the fights); a kit's win rate is its average
over all of their kits. The series shows ± its standard error (how much it
moves from one set of fights to the next).

After a lineup each kit has **Rerun kit** and **Rerun from scratch**: that
kit is searched again (with the Fights set above) while the other two stay
as they are, scored by the series win chance. Rerun starts from the kit as
it is; from scratch starts only from the opponent's kits and new school
mixes. The new kit replaces the old one only if the series chance does not
drop, and the log says which it was. Reruns can be repeated; each one
starts from the last result. (The matrix is re-measured each time, so the
same kits can show a point or two up or down.) **Rerun all kits** / **Rerun
all from scratch** (under the matrix) do that for each kit in turn, the
Fights split between them by how much the series could still gain from
each kit (its row moved 30% of the way to 100%, the others as they are;
at least 1/7 of what is left each, worked out again before each kit;
`OPT_SEARCH=noshare` for an even split). **Continue** splits the same
way. Rerun all kits, 6,000 fights, 4 runs each: series 67.4% against
66.6% with an even split. A rerun or Continue first checks that no
Legendary / Mythic effect (pet carry included) is in two kits and makes a
later kit give it up (the log names what was replaced): a rerun used to
keep the searched kit's own start unchecked, so it could hold on to an
effect another kit had taken in the meantime.
More fights = better results; 3,000 is a reasonable start, 10,000+ for a
thorough search.

Each generation new builds get 4 fights and those in the top half 4 more
(racing); after 12 generations without a real gain the weaker half of the
next population is replaced by new builds around other schools (restart).
Benchmark (1v1 against a tuned kit, 2000 fights, 6-12 runs per variant,
the result's win rate over 400 fights): 94-96% with restarts, 80% without
them, 90% for the earlier search. Weighting effects by how they did so far
(effect lift) was tried and did not help; it is off (OPT_SEARCH=lift).

## Files

- `server.js` - local web server, jobs, opponent input, export code.
- `search.js` - search space and algorithm.
- `dungeon.js` - Dungeons party search.
- `hunt.js`, `itemparse.js` - Hunt search and item OCR text reader.
- `worker.js` - one game engine: builds items from a genome, runs fights.
- `pool.js` - worker pool.
- `sync.js` - History / checkpoints shared between the computers.
- `lib/optimizer-bank-*.js` - the Bank (items, duplicates,
  API; the site and this computer).
- `index.html` - the page.
