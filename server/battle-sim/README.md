# Battle simulator (original game combat code)

Battle Simulations are computed with the **original Just Loot combat code**:
- source: OTA `1.0.10.79` (Season 2, 2026-12-01; the app reports native version 1.0.10.70 and the OTA as `.79`), `COMBAT_VERSION = 6`;
- the Hermes bytecode was translated to JavaScript and runs on the server, in a separate child process started on demand (it exits after 1 minute idle and gives its memory back).

## Files
| File | Role |
|---|---|
| `data/*.json.gz`, `data/fns.txt.gz` | translated game code: every function, the string table, metadata |
| `runtime.js` | runtime for the translated code (functions are compiled on first call) |
| `host.js` | boots the bundle with React Native native-module stubs. **Worker only**, because it installs `window`, `navigator` and other globals |
| `engine.js` | converts Just Build data (slots, items, pet) and calls the game's entry points; shapes the result |
| `worker.js` / `index.js` | child process plus a queue with a timeout (60 s), automatic restart and idle shutdown |
| `tools/update/hbc2js.py` | the Hermes v98 → JS translator |

## After a new bundle (OTA): the Glossary
`node tools/update/glossary-check.js` compares the Glossary (`public/js/08-glossary.js`) and the built-in Legendary / Mythic catalog with this bundle: missing or renamed items and effects, schools, fixed affixes, stats, every `COMBAT_BALANCE` value and item text changed since the last check (with the Glossary entry to update), and effect texts whose numbers are close to but not the code's. Update the Glossary, then `node tools/update/glossary-check.js --update` to remember the new values (`tools/update/glossary-baseline.json`).

## Game entry points used
| Mode | Function |
|---|---|
| Dummy | `runBuildBenchmarkCombat` (the in-game Loadout Test, vs Boss Puppet) |
| Depth | `runDungeonCombatSim` with `adventure` (see 11 below) |
| PvP | `runArenaCombatSim` (Arena V2, gear rescaled with `normalizeEquipmentForArenaV2`) |
| Dungeons | `runDungeonEncounterSim` per chamber, HP carried over with `partyStateFromCombat`, `applyDungeonCheckpoint` after each boss; every dungeon of `listDungeonDefs` - one in `INTERNAL_ONLY_DUNGEON_IDS` (The Emberforge in 1.0.10.21) is hidden from the site and refused by `/dungeon`; the optimizer runs it with `allowInternal` |
| Calculate DPR | 100× `runBuildBenchmarkCombat` |

**Deliberate difference from the game:** every fight gets a fresh loadout. In-game, Spell Surge writes into the cached loadout and inflates every following test.

## API
All endpoints live under `/api/battle-sim`, see `server/routes/battle-sim.js`:
- `GET /meta`
- `POST /fight`
- `POST /dpr`
- `POST /stats`
- `POST /dungeon` (`{ kits: [{ name, slots, pet, rune, runeLevel }] ×3, dungeonId, dungeonLevel }`; `dungeonId` `sunken_crypt` (default) or any other dungeon out for players)

## Updating after a game update
The guide, with a tool for every step: [tools/update/README.md](../../tools/update/README.md). What each update moved and changed:

1. Take the new `.hbc` from the app (Expo cache: `.expo-internal/<hash>`).
2. Install the parser: `pip install hermes-dec`.
3. Translate the bundle: `python3 tools/update/hbc2js.py bundle.hbc out`. Which cached file is which OTA: the version string next to `1.0.10.26` in the bundle is the native app version; the OTA number is a separate string (`.35`) the game appends.
4. Compress the output into `data/`: `gzip -9 -c out/fns.txt > data/fns.txt.gz` (same for `meta.json` and `strings.json`).
5. Check the module ids in `engine.js` (`MOD`) and in `calcs.js` (`R(...)`), because they can change between bundles. The ids can be found by the names of exported functions. They did not change between the Preseason bundles 2b96 / 79b8 / 688e / 36b2 / c593 / ce67 / 35d3; in 8a70 every id from 2150 on moved up by one.
6. `COMBAT_VERSION` stayed 3 through the whole Preseason patch, so it does not tell bundles apart. Season 1 (1.0.10.3) raised it to 4 and moved most ids again (loadout 1633→2111, effects 1640→2119, arena 2189→2198, dungeon 2273→2302 …); the Dungeons modules are 2244–2256 and 3050.
7. 1.0.10.7 / 1.0.10.9 raised `COMBAT_VERSION` to 5 (Arena reflect tuning `ARENA_V2_REFLECT_TUNING` in 2163, Sanguine scaled by Vampire commitment). Ids moved again for the Dungeons modules (2244–2256 → 2248–2260, 3050 → 3058), `dungeon` 2302 → 2308 and `playback` 2466 → 2201; the rest stayed.
8. Every item is treated as Season gear (the pre-Season 70% gear is gone from the game).
9. 1.0.10.18 / 1.0.10.21: only `dgPlayback` moved (3058 → 3060). New in them: The Emberforge (2253 `EMBERFORGE`, its abilities in 2255, called-in foes `buildDungeonSummonedEnemies` in 2258) and `reforgeAffixRollTier` in the reforge module 2154. Combat results are the same as 1.0.10.9 (PvP, Depth and Sunken Crypt runs on the same seeds match exactly). Foes called in mid-fight (Call the Line) are in an encounter's `fighters` with `summoned: true`; the page shows their bar from their first line.
10. 1.0.10.35: ids moved again (loadout 2112, effects 2121, arena 2208, dungeon 2319, Dungeons modules 2257-2273 …, see `MOD` in `engine.js`; the optimizer, Glossary check and wiki take theirs from `MOD`). Combat results are the same as 1.0.10.21 (PvP, Depth, stats and Sunken Crypt runs on the same seeds match exactly). New: 70 Legendary variants (Ancient / Cursed / Fused, `LEGENDARY_VARIANTS` in 2119): the base item with another `combatEffectId` (`v_…`) and name - the engine finds them by effect name like any Legendary; only one Cursed item may be equipped (a warning). `node tools/update/legendary-variants.js` writes them to the site's catalog and variant table.
11. 1.0.10.48 (Depth Adventures, patch notes v1.0.10.45): ids from 2203 on moved by one or two (see `MOD`); new `daNorm` 2162 and `daRegions` 2324. PvP, stats and Dungeons runs match 1.0.10.35 on the same seeds. `fight` in Depth mode now passes `adventure` as the game's server does: `gearDepth` = the kit's tax depth (`kitStatLevel().gearDepth`), `encounter` = `encounterForDepth(depth)`, no potions or shrines. That switches on the early rating ramp, the early enemy curve and depth norm (`applyDepthNormToEnemy`), region rules, traits and Gatekeepers. `depthBatch` (the optimizer) passes the same. `power` also takes `pool`: items read against the kit (`itemStatLevel`), the Power the site shows per item; `depthEnemy` gives the enemy for the Battle Simulations panel. The Legendary variants are in the bundle but not out on Live: `server/variants-live.js` keeps them off the catalog, Glossary and wiki.
12. 1.0.10.62 (native 1.0.10.58): only `variantDrop` moved (3119 → 3120). PvP, Depth (many depths), stats, Dungeons (Sunken Crypt L10 / L30, Emberforge L20) and the optimizer's Hunt batch match 1.0.10.48 exactly on the same seeds; no combat constant changed. New in the bundle, outside combat: Hunt Shards (salvage Hunt items for Shards, reforge / reroll and packs for Shards: `HUNT_SHARD_REFORGE_BASE`, `HUNT_SHARD_PACK_PRICES`), Hunt 16 rewards and titles (`HUNT16_REWARD_CONFIG`, `title_hunt16_*`), Depth Adventure rooms in Hunts (`DA_HUNT_ROOM_INTERVAL` 5, `DA_HUNT_MAX_ACTIVE_POTIONS`). Not in the patch notes yet (newest v1.0.10.45).
13. 1.0.10.78 (native 1.0.10.70, Pre-Season Balance Patch, `COMBAT_VERSION` 6, Dungeons combat version 25): ids from 2134 to 2200 moved by 3-4 (templates 2139, items 2145, reforge 2160, affixPower 2163, statLevel 2164, daNorm 2165, pets 2172, combat 2173, hybridPerks 2179, format 2184, tracker 2186, logFmt 2187, logMeta 2188, collections 2138), Arena constants 2168 → 2171, `dungeon` 2321 → 2323, Dungeons modules 2259-2275 → 2260-2276, `daRegions` 2326, `variantDrop` 3123; found by matching each module's export names between the two bundles. Changed in combat: 14 `COMBAT_BALANCE` values (Lightning proc scale 0.92 → 0.5, Ionize 40 → 25, Bleed base 4.9 → 11 and stack factor 0.28 → 0.16, Burn base 6.8 → 12, Inferno +4.5/42 → +2.5/20, Poison proc scale 1.05 → 1.6, Decay +5.5/75 → +4/50, Thorns 12 → 18, Razorwire 24 → 36, Prey Mark 5.5/2.8 → 16/8) and Arena pacing (`ARENA_V2_PACING`: Health × 2 → × 1.5, heal dampen from round 6, zero from round 14, was 10 / 20; the old `ARENA_V2_HEAL_DAMPEN_*` exports are gone). Same seeds: Arena fights about 31% shorter. No new items, variants, runes or dungeons. New outside combat: Season-end rank titles, cards and borders (Arena, Dungeons, Depth), Hunt 17-19 rewards and titles, round-budget Hunts (`HUNT_ROUND_MODE_RUN_CAP`, `getHuntRoundBudget`).
14. 1.0.10.79 (Season 2, 2026-12-01): most ids from 2124 on moved by one (slots 2127, petData 2124, pets 2173, combat 2174, items 2146, templates 2140, effects 2122, stats 2123, arena 2210, arenaV2 2204, ...), `dungeon` 2326, Dungeons modules 2261-2278, `daRegions` 2329, `variantDrop` 3087, and in `calcs.js` 2116 / 2178 / 2173 / 2172 (`withEarlyRatingRamp` 2116); found by matching export names as for .78. Combat changed (new pet multipliers, Hallowed Ground, Iron Will, Forged Legendaries, a new dungeon Hollow Grove), so results differ from .78. New: **Raid Wars** (module 3281, `MOD.raidWar`): `runRaidWarFight(island, builds, seed, plus)` - five builds (`RAID_WAR_TUNING.slots`: tank, healer, three damage; the slot gives the role as a rune at level 6), the island's boss of one school at its level (`describeRaidWarBoss`: 9 schools x 8 islands, level 4-16, the 8th an Overlord; `weakTo` three schools - builds of other schools deal a tenth), +18% health / +17% attack per kill (`plus`), 25 rounds; it runs `runSeasonMapBossFight` (2988) with no map perks. `engine.raidWarBatch` / `raidWarBosses` (the optimizer's Raid Wars mode).
15. 1.0.11 (2026-12-05): the bundle is Hermes bytecode **v99**. `tools/update/hbc2js.py` reads it with hermes-dec's v99 tables, run with the Python that has hermes-dec (`python3.13 tools/hbc2js.py ...`). Two v99 changes the translator handles: the large function header is 36 bytes (v98 padded it to 40 - read with v98's layout, v99 gets nonsense exception tables and modules hang in a catch loop), and a new builtin `setFunctionName` sits at 55, so the builtins from 55 on moved up by one (`bid()` maps them back to v98 numbers; `initRegexNamedGroups` 54 is a no-op). Almost every id moved (about -284: loadout 1829, effects 1838, items 1862, combat 1890, arena 1926, dungeon 2035, Dungeons modules 1977-1995, variants 1194, `variantDrop` 3219, `raidWar` 3423, `arenaTeam` 3250, Map 2758 / 3119 / 3120; `calcs.js` 1197 / 1198 / 1833 / 1894 / 1889 / 1888), found by export names as before; the export dump needs ids from 900 on now. Combat is unchanged: PvP, Depth, Hunt, Dungeons (Sunken Crypt, Hollow Grove), Map, Raid Wars, Arena 3v3 and the Calculations sheet give the same results as 1.0.10.79 on the same seeds, and no game constant changed. New: a pet can't carry a Cursed, Ancient or Fused variant (`PET_CARRY_BLOCKED_FAMILIES` in `variants`; `calculateCharacterLoadout` drops it, `buildPet` warns), Boss Builds (3 per player for Map and Raid War bosses), Raid Wars teams of five different players, a party meter (`createCombatMeter`), Profile layouts.
