# Updating the tools after a game update (OTA)

What to do when Just Loot updates, so that the fights, the items and the
wiki match the game again. A small update takes minutes, a big one (new
modes, new items) an evening. Every step below has a tool in this folder.

| Tool | What it does |
| --- | --- |
| `hbc2js.py` | the translator: the game's bundle (Hermes bytecode v98 / v99) into the JavaScript the engine runs |
| `dump-exports.js` | the names every game module exports |
| `match-modules.js` | finds the modules the engine uses in the new bundle and writes their new numbers |
| `diff-data.js` | every constant that changed: balance, effects, pets, dungeons, Raid Wars, the Map |
| `diff-code.js` | which functions changed, and their changed lines, old against new |
| `same-seed.js` | the same fights on the same seeds, old against new: what plays differently |
| `glossary-check.js`, `legendary-variants.js`, `build-seed.js`, `build-worldmap.js` | Just Build only: its glossary, variants, wiki data and World Map |
| `reports/` | two earlier updates written up (in Polish): what such a comparison looks like |

## What you need

- Node.js 18 or newer.
- Python 3 with the bytecode parser: `pip install hermes-dec`
  (0.1.8 or newer: it must know Hermes v99).
- The new bundle: a file named by its hash, with no extension, in the
  game's update cache (`.expo-internal/`) of your own installation, after
  the game has downloaded the update. The newest one is the current
  version.

Never put a bundle, an account's data or a session token into the
repository.

Run everything from the repository's main folder. `old` below is a copy
of the version you have, made **before** changing anything:

```
mkdir old
cp -r server old/server          (Windows: xcopy /e /i server old\server)
```

## Step by step

### 1. Translate the bundle

```
python3 tools/update/hbc2js.py bundle.hbc out
gzip -9 -c out/fns.txt     > server/battle-sim/data/fns.txt.gz
gzip -9 -c out/meta.json   > server/battle-sim/data/meta.json.gz
gzip -9 -c out/strings.json > server/battle-sim/data/strings.json.gz
```

About ten seconds. An error about an unknown bytecode version means the
game moved to a new Hermes: update hermes-dec first, then see "When it
does not boot".

### 2. Find the modules again

The engine names the game's modules by number, and the numbers move with
almost every update.

```
node tools/update/dump-exports.js old/server/battle-sim old.json
node tools/update/dump-exports.js server/battle-sim new.json
node tools/update/match-modules.js old.json new.json --write
```

`--write` puts the sure ones into `server/battle-sim/engine.js` (`MOD`)
and `calcs.js`. **Each line with `?` is yours**: the module gained or lost
a name. Usually the closest one (90% and more) is right - check that the
names added make sense and write its number in by hand. In 1.0.11 this
found 56 of 57 by itself; the one left had two new names.

If a module is not found at all, widen the range: `dump-exports.js ...
<first id> <last id>` (900 to 3700 by default).

### 3. See what changed

```
node tools/update/diff-data.js old .
node tools/update/diff-code.js old/server/battle-sim/data server/battle-sim/data > code.txt
node tools/update/diff-code.js old/server/battle-sim/data server/battle-sim/data calculateCharacterLoadout
```

Start with the constants: most balance patches are only those. In the
list of functions look for the combat ones (`run...Fight`, `apply...`,
`resolve...`, `calculate...`); the rest is mostly screens. A new Hermes
version changes the code of many functions that do the same as before.

### 4. Play the same fights

```
node --stack-size=7000 tools/update/same-seed.js old .
```

- **All the same**: the combat did not change. Done with the engine.
- **Different, and the patch notes say why**: fine. Check that the size
  of the change fits (a school made weaker does less damage).
- **Different, with nothing in the patch notes or in step 3**: a module
  number is wrong. Go back to step 2.
- **ERROR**: a function was renamed or takes something new. Look at it
  with `diff-code.js --show server/battle-sim/data <name>`.

### 5. Teach the tools what is new

- **New balance values** need nothing: the engine reads them.
- **New Legendary / Mythic effects**: describe them in
  `tools/optimizer/synergy.js` (what each needs and gives), or searches
  will not know what they go with.
- **A new dungeon, boss, island or pet** shows up by itself where the
  game lists them; a new **mode** needs a function in `engine.js` that
  calls the game's own entry point for it (see how `raidWarBatch` does
  it) and a mode in `tools/optimizer`.
- **The way items roll** (`rollBudgetStatValue`): compare a few real items
  with what the tools show, at a low and a high depth, with and without
  reforge, and in the Arena.
- **The kit library** (`tools/optimizer/meta`): after a big balance patch
  old kits mislead the searches. Replace them with current ones.

Then start the optimizer and run one short search in each mode.

### 6. Just Build (its folder only)

With the `tools` folder copied into Just Build:

```
node tools/update/glossary-check.js            what the Glossary has wrong or misses
node tools/update/legendary-variants.js        the variants' table and catalog items
node tools/update/build-seed.js                the wiki's data and pages
node --stack-size=7000 tools/update/build-worldmap.js   the World Map
```

1. Fix `public/js/08-glossary.js` until the check is quiet, then
   `glossary-check.js --update` to remember the new values.
2. New items: `server/default-catalog.json`, then a new
   `CATALOG_GAME_SYNC_VERSION` in `server/seed.js`, or existing
   databases keep the old catalog.
3. Item formulas changed: `public/js/02a-game-item-formulas.js`, and raise
   `GAME_ITEM_FORMULA_VERSION` there, so saved items are worked out again.
4. Write the version and what changed into the wiki's page of the update
   (`build-seed.js`). Pages someone edited are never overwritten.

The wiki's generator also looks for some modules by number: if it stops or
a page comes out empty, move its id range in `build-seed.js`.

Copy the new `server/battle-sim` into the other repository as well: Just
Build and the optimizer must run the same version.

## Rules worth keeping

- **The code decides, not the text.** Item descriptions and patch notes
  are often out of date or rounded. Take numbers from step 3.
- **The game decides over the code.** If a real item or a real fight says
  otherwise, the tool is wrong: the server can apply something the client
  does not show. Ask for a screenshot and check against it.
- **In the bundle is not in the game.** Items and dungeons ship weeks
  before they are out. Do not show them until they can be had.
- **Do not guess a module number.** A wrong one often runs and gives
  plausible, false results. Only step 4 shows it.
- **Compare on the same seeds, or on many fights.** A dozen random fights
  show nothing.
- Note each update in `server/battle-sim/README.md`: version, what moved,
  what changed. The next one goes faster.

## When it does not boot

`dump-exports.js` says the bundle does not boot, or the engine hangs or
stops while loading:

```
node --stack-size=7000 -e "require('./server/battle-sim/host.js').boot({ log: console.log })"
```

- **An error naming an operation the runtime does not know**: a new
  instruction. Add it to `hbc2js.py` (how it is written) and `runtime.js`
  (what it does).
- **Hangs in a loop**: often the exception tables are read with the wrong
  layout. It happened with v99: its large function header is 36 bytes,
  v98 pads it to 40.
- **Nonsense results from built-in calls**: the built-ins' numbers moved
  (v99 put one in at 55). `bid()` in `hbc2js.py` maps them.
- **A native module is missing**: add a stub in `host.js`.
