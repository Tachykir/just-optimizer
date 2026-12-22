# Just Loot — aktualizacje OTA 1.0.10.7 i 1.0.10.9 (2026-10-09)

Porównanie dwóch nowych bundli z ostatnim przeanalizowanym (1.0.10.3, Season 1).

| md5 | Rozmiar | Co to jest |
|---|---|---|
| `9c58999536e5c440d6eb6849e274fc29` | — | 1.0.10.3 (baza porównania) |
| `2a7ef79b6d3ac71a33caaa9759a90fe8` | 11,641,716 | **1.0.10.7** (stała wersji nadal „1.0.10.3”, patch notes „v1.0.10.7”) |
| `f883a17f1458b826938b0c0fb812745a` | 11,654,396 | **1.0.10.9, najnowszy** |

Oba to Hermes v98. `COMBAT_VERSION` 4 → **5**. Stałe balansu (`COMBAT_BALANCE`),
rejestry efektów, dane petów i szablony przedmiotów są bez zmian.

Metoda jak poprzednio: `hbc2js.py`, diff funkcji po `norm2`, zrzut eksportów
w runtime, walki uruchomione na starym i nowym kodzie.

## 1. Walka (1.0.10.7)

**Arena — odbicia** (`ARENA_V2_REFLECT_TUNING` w module 2163,
`resolveArenaReflect` / `arenaReflectBudget` w 2165):
`{ reflectMult: 0.75, perStrikeCapMaxHpPct: 0.025, hitsBarrier: true,
briarskinOncePerRound: false, briarskinOpeningMult: 0.5 }`
- każde odbicie × 0.75 (Thorns, Retribution, Razorwire, Living Briar,
  Frozen Wall, Bramble Heart);
- jedno uderzenie odbija łącznie najwyżej 2,5% max HP atakującego;
- odbicie trafia najpierw w Barrier atakującego;
- Briarskin: Barrier na start walki × 0.5 (32% → 16%), Barrier za trafienie
  bez zmian.
Tylko Arena; Hunt, Raidy i Dungeons bez zmian.
Zmierzone w symulatorze (ten sam przeciwnik Thorns): odbicie 63 419 → 47 564
(× 0.75), Briarskin 32,0% → 16,0% max HP.

**Arena — unikalne legendary**: każdy legendary/mythic tylko w jednym z 3 kitów
(`findArenaV2DuplicateUniques`, przedmioty noszone przez peta też się liczą,
Epic bez limitu).

**Sanguine** (wszędzie): `sanguineDamageTakenMult` =
`1 − masteryCommitment(Vampire, depth) × (1 − 0.78)`; wcześniej stałe × 0.78.
`masteryCommitment = min(1, mastery ÷ (14 × 25 × max(1, depth ÷ 10)))`.

**Nowe statusy odporności**: `immuneBurn`, `immunePoison`, `immuneFrost`
(burn/poison/frost nie nakładają się na takiego przeciwnika; używane m.in.
w Lightning Hunt).

Reszta zmian w 2165 to wydzielenie kodu do funkcji (`applyBloodfeastOverheal`,
`applyFoeHeal`, `blockFrostHit`, `applyUmbraAutoPoke`, `reviveIfDown`) i
przesunięte rejestry.

## 2. Poza walką
- 1.0.10.7: kanały czatu (General, Recruitment), wybór gatunku przy wykluwaniu
  peta, naprawa filtra grup, event **Lightning Hunt** (osobny tryb, stałe `LH_*`),
  ustawienie „Damage numbers”.
- 1.0.10.9: telemetria anty-bot (swipe, emulator), tytuły eventu Hunt 12,
  „Dust Shop”. **Ekran raidu**: wiersz członka nie ma już paska dziennego limitu
  (`dailyFull`, `today_raw_xp` usunięte z `RaidMemberRow`); jest głębokość,
  XP tygodnia, XP zeszłego tygodnia i ostatnia aktywność, plus „Your RAID XP
  today” w szczegółach.

## 3. Numery modułów (1.0.10.3 → 1.0.10.9)
Bez zmian poza: `dungeon` 2302 → 2308, `playback` 2466 → 2201, Dungeons
2244–2256 → 2248–2260, `dgPlayback` 3050 → 3058.
