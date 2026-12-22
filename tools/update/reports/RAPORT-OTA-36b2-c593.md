# Just Loot — aktualizacje OTA po 688e (2026-09-23)

Porównanie dwóch nowych bundli z `Handoff/.expo-internal/` z ostatnim
przeanalizowanym bundlem **688e** (Preseason hotfix 2).

| md5 | Rozmiar | Co to jest |
|---|---|---|
| `688ebd9e2f9596b0e5de2dd6e216053c` | 10,785,784 | Preseason hotfix 2 (baza porównania) |
| `36b2fcc7b0ee720688443b30ed3e6913` | 10,787,416 | **Hotfix 3**, wersja klienta `.52` (była `.51`) |
| `c593201cdfffdb063cfd429e30c58c4c` | 10,778,092 | **Hotfix 4, najnowszy**, wersja klienta `.54` |

Kolejność ustaliłem z kodu. Każda zmiana 688e → 36b2 jest też w c593, a
c593 ma do tego własne zmiany. Numer wersji rośnie `.51` → `.52` → `.54`.
Oba nowe bundle to Hermes v98 i mają 3201 modułów. **Id modułów się nie
zmieniły** (tabela 3a z HANDOFF nadal obowiązuje). `COMBAT_VERSION` jest
dalej równy 3.

Metoda: transpilacja (`hbc2js.py`), diff funkcji po `norm2` z dodatkową
normalizacją tablic handlerów wyjątków (`const H=[...]`, bez niej wychodzi
fałszywy szum w ~40 modułach), diff tokenów z usuniętymi numerami
rejestrów (`tools/tokdiff.py`), zrzut eksportów w runtime (`dumpmods.js`)
dla modułów 1500–2300 i funkcja Score uruchomiona w Node (`tools/gd.js`).

---

## 1. Score / Gear Depth: formuła zmieniona dwa razy

Dotyczy tylko nowych dropów (`scoreVersion: 2`). Stara formuła (legacy
blend) dla przedmiotów bez `scoreVersion` jest bez zmian.

**688e:** `depth + (clamp(q,70,105) − 90) / 15 × 300`
(90% = 0, 105% = +300, poniżej 90% kara).

**36b2:** q = clamp(q, 70, 105)
- q < 100: `bonus = (q − 70) / 30 × 1000`
- q ≥ 100: `bonus = 1000 + (q − 100) / 5 × 300`
- `Score = max(1, round(depth + bonus))`

**c593 (aktualna):** jak w 36b2, ale bonus skaluje się z głębokością:
`ramp = 0.2 + 0.8 × min(1, depth / 10000)`,
`Score = max(1, round(depth + bonus × ramp))`.

Nowe stałe w COMBAT_BALANCE: `gearDepthScoreFloorPct 70`,
`gearDepthBonusAt100 1000`, `gearDepthBonusAt105 1300`,
`gearDepthBonusEarlyAt100 200`, `gearDepthBonusRampDepth 10000`.
Usunięte: `gearDepthRefQualityPct 90`, `gearDepthMaxBonusOverDepth 300`.

Zmierzone (`effectiveItemGearDepth`, jakość 70 / 80 / 90 / 95 / 100 / 105):

| depth | 688e | 36b2 | **c593** |
|---|---|---|---|
| 100 | 1 / 1 / 100 / 200 / 300 / 400 | 100 / 433 / 767 / 933 / 1100 / 1400 | **100 / 169 / 239 / 273 / 308 / 370** |
| 1000 | 600 / 800 / 1000 / 1100 / 1200 / 1300 | 1000 / 1333 / 1667 / 1833 / 2000 / 2300 | **1000 / 1093 / 1187 / 1233 / 1280 / 1364** |
| 5000 | 4600 / 4800 / 5000 / 5100 / 5200 / 5300 | 5000 / 5333 / 5667 / 5833 / 6000 / 6300 | **5000 / 5200 / 5400 / 5500 / 5600 / 5780** |
| 10000 | 9600 / 9800 / 10000 / 10100 / 10200 / 10300 | 10000 / … / 11000 / 11300 | **10000 / 10333 / 10667 / 10833 / 11000 / 11300** |

**Score zamiast Power w logice gry (c593):**
- Auto-salvage „tylko słabsze” porównuje teraz Score
  (`effectiveItemGearDepth`) zamiast `power`. Tekst w UI: „Only salvage
  if Score is lower…”.
- Chase: `isChasePowerUpgradeOverItem` → `isChaseScoreUpgradeOverItem`
  (stara nazwa zostaje jako alias). Wszystkie porównania
  `calculateItemPower` w module 2141 zamieniono na `effectiveItemGearDepth`.
- Import kodu loadoutu (`findBestInventoryMatch` / `findBestCarryMatch`,
  moduł 2276) wybiera przedmiot po Score, a nie po `power`.

## 2. Walka

### 2.1 Bloodfeast (c593): limit jako % Attack Power

- Usunięte `bloodfeastTempApCap = 180`, dodane `bloodfeastTempApCapPct = 0.5`.
- **Otwarcie walki** (`applyBloodfeastOpeningAp`): wcześniej limit był
  `max(180, round(0.5 × AP))`, teraz jest `max(1, round(0.5 × AP))`.
  Premia na otwarcie bez zmian: `round(AP × 0.4 × genesis 1.5 × pet)`.
- **Overheal** (`applyPlayerHeal`):
  - 36b2: każde zdarzenie dawało `min(180, max(1, round(overheal × 0.45 ×
    strength)))` i dodawało to do `tempAttackPower` **bez limitu łącznego**.
  - c593: `min(cap − obecne tempAP, max(1, round(overheal × 0.45 ×
    strength)))`, gdzie `cap = max(1, round(0.5 × AP))`.
    **Łączny temp AP ma teraz sufit 50% AP.** Gdy sufit jest osiągnięty,
    nie ma procu ani wpisu w logu.
- To realny nerf buildów Vampire opartych na Bloodfeast przy długich
  walkach.

### 2.2 Shock ramp (c593)

`shockRampCap` 70 → **50** (na pulę, Static i Overcharge liczone
osobno). `shockRampPerProc` bez zmian: 5.5. Patch notes piszą teraz
„+5.5%/proc (cap 50% each)”, więc tekst zgadza się z kodem.

### 2.3 Flurry i okno Execute (36b2)

W `playerAttackPhase` i `enemyAttackPhase` trzeci cios Flurry sprawdzał
`isExecuteRange(hp, maxHp, build)`. Teraz sprawdza
`isExecuteDamageWindow(build, hp, maxHp, hpAtakującego, maxHpAtakującego)`,
które zwraca `true` także przy pełnym Bloodhunt
(`bloodhuntFullOnlineMinPieces`) i przy Apex Predator
(`isApexExecuteTarget`). **Flurry może się teraz odpalać poza realnym
zakresem Execute.**
Nowa linia w patch notes: Coup de Grace, Finisher in-range i Execute Crit
nadal wymagają prawdziwego okna HP („Bloodhunt does not fake that
range”).

### 2.4 First Blood surge (36b2)

Było `crit = min(critChanceCap 50, crit + firstBloodSurgeCritBonus 8)`.
Teraz jest `crit + 8`, **bez `min(critChanceCap)` w tym miejscu**. Nie
sprawdzałem, czy cap nie jest nakładany gdzie indziej w `rollChance`.

### 2.5 Umbra (36b2)

Cios Shadow z Umbry przechodzi teraz przez odporności
(`effectiveResistPctForHit` z typem `shadow`, z obsługą
`resists.arenaPvP` / `debugArenaResist`, potem `applyResistPct`). W logu
pojawia się `resistSuffix` (wcześniej `""`). Efekt: Umbra jest słabsza
przeciw celom z Shadow resist, szczególnie w Arenie.

### 2.6 Bez zmian w kodzie

Moduł efektów legendarnych (2162) i generowanie przedmiotów (2134) są
identyczne. Hellfire / Hot Pursuit / Inferno / Aftermath / Finisher mają
te same wartości w kodzie. Zmieniły się tylko teksty (sekcja 3).

## 3. Teksty i patch notes (c593): teraz zgodne z kodem

Poprawione w patch notes `2026-09-23-preseason` (pełny tekst:
`data/patchnotes_c593.txt`):
- Aftermath +68% → **+75%**; Finisher ×1.22 / ×1.45 → **×1.2 / ×1.5**
- Static / Overcharge +2.25%/proc → **+5.5%/proc (cap 50% each)**
- Hellfire cap +28 → **+16**; Hot Pursuit +24 → **+14**
- Inferno +6.5%/tick, cap 65% → **+4.5%/tick, cap 42%**
- Sanguine „at full Health” → **≥85% Health** (także Bloodthrill,
  Sanguine Fury, Crimson Strike, opis Vampire Mastery, rating breakdown
  „Sanguine (≥85% HP autos)”)
- Commitment DR „~14%” → **~24%**
- Voltaic Touch: „dump Shock” → **„apply 2 Shock stacks”** (zmiana
  tylko w tekście, kod procu się nie zmienił)
- Bloodfeast: „opening + overheal → temporary AP (scales with / capped
  as % of AP)”
- Linia o Score: wersja z 36b2, a w c593 „100% starts around +200 early
  and ramps to +1000 by depth 10k (105% to +1300)”

Nowe `uniqueEffectText` w ITEM_TEMPLATES dla: `core-helmet-bloodfeast`,
`core-chest-sanguineFury`, `core-gloves-voltaicTouch`,
`core-boots-bloodthrill`, `core-weapon-crimsonStrike`.

Wniosek: rozbieżności „patch notes vs kod” z HANDOFF 4c.3 zostały
naprawione przez twórców, **z wyjątkiem Static / Overcharge**. Tam
zmienił się kod (cap 70 → 50), a nie tekst.

## 4. Infrastruktura (bez wpływu na balans, nie analizowałem szczegółowo)

Zmiany w funkcjach async: synchronizacja zapisu / hydracja (1713, 2123,
2177, 2214, 2225), auth Supabase (1683), komendy staff w czacie (2915),
store (1620), token push (3101). Minimalna wersja klienta (2229):
`.51` → `.52` → `.54`.

## 5. Co to znaczy dla Just Build

1. **Score w aplikacji** (`public/js/02a-game-item-formulas.js`) nie był
   zaktualizowany nawet do 688e. Trzeba wdrożyć formułę c593 (sekcja 1)
   i zostawić legacy dla przedmiotów bez `scoreVersion`.
2. **Glossary / katalog**: teksty efektów Bloodfeast, Sanguine Fury,
   Bloodthrill, Crimson Strike i Voltaic Touch zmieniły się w grze. Trzeba
   zaktualizować `08-glossary.js` i `default-catalog.json`. Przy zmianie
   katalogu podbić `CATALOG_GAME_SYNC_VERSION`. Uwagi „kod ≠ tekst” dla
   Hellfire / Hot Pursuit / Inferno / Aftermath / Finisher można usunąć,
   bo tekst gry jest już poprawny. Static / Overcharge: cap **50** na pulę
   (nie 70).
3. **Battle-sim** (HANDOFF 4c.6): celem migracji powinien być od razu
   **c593**, nie 688e. Id modułów są te same. Dochodzą: Bloodfeast
   `bloodfeastTempApCapPct`, `shockRampCap 50`, Flurry +
   `isExecuteDamageWindow`, First Blood bez capu, Umbra przez resist.
4. **Nie zmierzone:** walki benchmarkowe na c593 (`bench2.js`). Wpływu
   Bloodfeast, Shock i Umbra nie liczyłem liczbowo.

## Pliki

- `diffs/changed-modules-*.txt`: lista zmienionych modułów (po normalizacji)
- `diffs/functions-*.diff.txt.gz`: diff funkcji
- `diffs/runtime-exports-*.txt`: różnice w eksportach runtime (COMBAT_BALANCE, i18n, szablony, patch notes)
- `data/patchnotes_c593.txt`: pełne patch notes z c593
- `tools/`: skrypty (ścieżki jak w sesji, patrz nagłówki plików)
