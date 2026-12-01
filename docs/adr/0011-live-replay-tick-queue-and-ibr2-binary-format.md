# ADR-0011 : Enregistrement Humain Live, File Tick-Boundary & Format Binaire Compact `IBR2`

- **Statut** : Accepté
- **Date** : 2026-12-01
- **Portée** : `src/core/rng.js`, `src/core/replayFormat.js`, `src/core/tickInputQueue.js`, `src/app/replayRecorder.js`, `src/app/loop.js`, `src/input/steer.js`, `src/input/keyboardMouse.js`, `src/input/touchControls.js`, `src/input/gamepad.js`, `src/gameplay/state.js`, `src/gameplay/cameraRig.js`, `src/main.js`, `src/app/debugApi.js`, `scripts/verify_live_replay.mjs`

## 1. Contexte & Problème

La faisabilité Phase 0 avait démontré qu'un replay 60 Hz piloté par entrées + PRNG Mulberry32 seedé atteignait `100.0000 %` de parité bit-à-bit sur les 6 phases de campagne (`15 288` ticks), mais 3 verrous empêchaient encore d'enregistrer et rejouer une **vraie partie humaine** :

1. **PRNG live non seedé** : `startMission()` humain laissait `state.rng = null` (`Math.random()`).
2. **Mutations asynchrones hors frontière de tick** : les événements DOM clavier/souris, PointerEvent tactiles et le polling manette (120 Hz / 240 Hz rAF) invoquaient directement `pressBankButton`, `triggerBarrelRoll`, `releaseHomingLock`, `triggerNovaBomb`, `skipTransition` entre deux ticks `60 Hz`, rendant le résultat dépendant du timing OS/rAF.
3. **Absence de format compact versionné & dérive de quantification** : sans format binaire compact et sans quantification à l'ingestion (*quantize-on-ingest*), l'arrondi `Int16` d'un stick analogique ou souris au moment de l'export provoquerait une divergence papillon au replay.

## 2. Décision

### 2.1 Seed CSPRNG systématique & Budget Débris Figé

À chaque `startMission()` humain (hors attract-mode / replay), `replayRecorder.beginHumanRun()` génère `runSeed = generateRunSeed()` (`crypto.getRandomValues`, `uint32` non nul), installe `installDeterministicRng(state, runSeed)` (`Mulberry32` isolé gameplay/VFX) et fige `state.debrisBudgetMode` (`'desktop'` | `'mobile'`) dans l'en-tête du run pour préserver la parité cross-device.

### 2.2 File d'Actions Tick-Boundary (`src/core/tickInputQueue.js`) & Quantize-on-Ingest

- Un hook dédié `loop.setTickInputHandler(fn)` s'exécute en tête de `executeSingleTick()`, avant `beforePhysicsStep` (évitant tout conflit avec `replayController` ST4D/attract-mode).
- Tous les adaptateurs (`keyboardMouse.js`, `touchControls.js`, `gamepad.js`) poussent leurs transitions combat dans `tickInputQueue` (paramètre optionnel pour 100 % rétrocompatibilité des tests unitaires isolés).
- `commitLiveTick()` résout les axes continus (`steerX/Y`, `bank`, `boost`, `brake`), les quantifie (`Int16 ±32767` / `Uint8 0..255`), puis écrit la **valeur déquantifiée exacte** dans `state.tickInput` (lu par `resolveSteerInput`, `resolveBankInput`, `cameraRig.stepThrustAndSpeed`) sans muter `keys`. Live et replay consomment ainsi exactement les mêmes flottants IEEE-754 (`0` effet papillon).
- Les cas limites réels sont capturés explicitement dans le bitmask `LIVE_FLAG` (`Uint16`) : clic droit bref `< 220 ms` (promu en `BOMB` au tick boundary), double-tap `bankTap` (promu en `ROLL_L`/`ROLL_R`), `RETRY_SECTOR`, et `CANCEL_INPUTS` (annulation silencieuse sur Pause/Photo/Blur pendant un lock-on actif sans faux tir missile homing au replay).

### 2.3 Format Binaire Compact Versionné `IBR2` + `CompressionStream('gzip')` (`src/core/replayFormat.js`)

- **RAM live** : stockage Structure-of-Arrays (SoA) pré-alloué (`Int16Array`/`Uint8Array`/`Uint16Array`, `8 o/tick`, `~144 Ko` pour 5 min, zéro allocation par tick, croissance ×2 amortie).
- **Stockage / Export (`IBR2`)** : en-tête fixe `32 o` LE (`magic='IBR2'`, `version=2`, `headerFlags`, `startLevel`, `tickHz=60`, `seed`, `totalTicks`, `buildHash` FNV-1a, `metaLen`, `crc32` IEEE-802.3) + métadonnées JSON UTF-8 + colonnes SoA (`sx`/`sy` encodés en delta 16-bit split `hi`/`lo`, `boost`, `brake`, `flags` split `hi`/`lo`), compressées nativement via `CompressionStream('gzip')` (auto-détection `0x1f 0x8b` et garde anti-zip-bomb `16 Mo` au décodage).

## 3. Conséquences & Mesures Empiriques

- **Volume campagne 6 phases (`15 288` ticks / `254.8 s`)** : `122.5 Ko` brut `IBR2` → **`17.44 Ko` gzip** (`6.86×` ; extrapolation 5 min = **`20.54 Ko`** vs `343 Ko` Phase 0, soit **`16.7×` plus compact**).
- **Coût CPU capture live** : `10.30 µs/tick` en moyenne sur campagne (`0.062 %` du budget `16.67 ms`).
- **Parité prouvée (`task replay:verify:live`)** :
  - Partie humaine live DOM (clavier/souris + double-tap + lock + pause pendant lock + RMB bombe) → `IBR2+gzip` → session Chromium neuve : **`112/112` ticks (`0` divergence)**.
  - Campagne 6 phases `IBR2+gzip` → session Chromium neuve : **`15 288/15 288` ticks (`0` divergence)**.
  - Cross-device Redmi Note 13 Pro+ 5G ARM64 (`com.brave.browser` 120 Hz, preset ISO `HIGH`) → `IBR2+gzip` → Desktop x86_64 Vulkan (preset ISO `HIGH`) : **`112/112` ticks (`0` divergence)**.
- **Couverture QA** : `src/app/loop.js` porté à `99.4 %` lignes / `91.4 %` branches / `100 %` fonctions ; `replayFormat.js`, `tickInputQueue.js`, `replayRecorder.js` tous `>= 80 %` lignes/branches/fonctions ; `replays/*.replay.json` ST4D inchangés (`4/4 PASS`).
