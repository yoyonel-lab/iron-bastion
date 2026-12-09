# ADR-0017 : Partitions BGM Standard MIDI (`.mid`) & Parser SMF Zéro-Dépendance (`Int32Array` plat)

- **Statut** : Accepté (`2026-12-09`)
- **Portée** : `assets/bgm/*.mid`, `src/audio/midiParser.js`, `src/audio/bgmRegistry.js`, `src/audio/SoundEngine.js`, `src/audio/AudioEngine.js`, `src/app/bootPrefetch.js`, `bgm.html`, `.htaccess`, `scripts/lib/build_prod_helpers.mjs`, `scripts/check_boot_budgets.mjs`, `scripts/st4d/probe_catalog.mjs`, `scripts/audio/midiEncoder.mjs`, `scripts/audio/verify_bgm_midi.mjs`

---

## 1. Contexte & Constat Empirique

Les 6 partitions BGM d'Iron Bastion (`phase1`, `boss1`, `level2`, `boss2`, `level3`, `boss3` — `14 975` notes sur `45` pistes) étaient stockées en littéraux JS (`src/audio/*BgmData.js`) :

- **`14 300 LOC`** (`16,7 %` de tout `src/`), **`409,7 Ko`** bruts (`56,4 Ko` Gzip, `32,3 Ko` Brotli), inexploitables à la main (dumps numériques `[tick, note, dur, vel]`).
- **Surcharge V8 / GC** : `12,15 ms` de parsing ESM et **`2 262 Ko`** de heap V8 retenus après GC (~15 000 petits tableaux JS `Array(4)`).
- **Zéro interopérabilité DAW** : impossible d'ouvrir, écouter ou rééditer une partition dans MuseScore, LMMS, FL Studio, Ableton, Logic, Reaper ou VLC.

---

## 2. Options Évaluées

1. **Conserver `*BgmData.js` (texte JS)** : rejeté (`+14,3k LOC` morts dans `src/`, heap V8 `×7`, aucune édition humaine possible).
2. **Format binaire propriétaire (`assets/bgm/*.ibgm.bin`)** : gain supplémentaire marginal vs `.mid` (`-2 Ko` Brotli) au prix d'un pipeline de bake supplémentaire et d'une perte totale d'interopérabilité DAW.
3. **Standard MIDI File Type 1 natif (`assets/bgm/*.mid`) + micro-parser SMF zéro-dépendance (`Int32Array` plat)** _(retenu)_ :
   - **Source = runtime** (zéro étape de bake, zéro risque de désynchro).
   - Éditable/écoutable nativement dans tout DAW ou lecteur MIDI.
   - `Int32Array` stridé (`4` entiers par note : `tick, note, dur, vel`) dans `SoundEngine` → suppression des `14 975` objets `Array(4)` sur le heap V8.

---

## 3. Décision & Invariants

1. **Format `.mid` interopérable + exact** :
   - SMF Type 1 (`MThd` + piste conducteur `MTrk` 0 + `N` pistes notes) avec `Program Change` General MIDI, canal `9` (GM percussions), `CC 10` Pan, `FF 03` nom de piste, `FF 51` Set Tempo et `FF 2F` End of Track.
   - Meta-événements texte optionnels `FF 01` préfixés `ib:` (`ib:bpm=...;totalTicks=...`, `ib:kind=...;pan=...`) pour restituer au bit près les `13` timbres synthé maison, les `pan` flottants et les boucles exactes (`level3`/`boss3` où `maxEnd > totalTicks`). Si un DAW supprime ces meta-textes, `midiParser.js` retombe gracieusement sur `Program Change` GM + `CC 10` + heuristique nom de piste.
   - Appariement NoteOn/NoteOff en **file FIFO par pitch** (gère sans corruption les `16` chevauchements de même note de `boss3`).
2. **Déterminisme `IBR2` tick 0 & chargeur universel (`src/audio/bgmRegistry.js`)** :
   - Table statique `BGM_TIMING_META` (`6` entrées `{ ppq, bpm, totalTicks }`) garantissant un `loopDurSec` exact dès le tick 0 même avant la fin du `fetch` asynchrone.
   - Navigateur : `fetch('assets/bgm/<key>.mid')` avec préchargement précoce `window.__PHASE1_MIDI_PROMISE__` dans `src/app/bootPrefetch.js`.
   - Node `>= 24` (tests, ST4D, `build_reference_ibr2`) : lecture via `process.getBuiltinModule('node:fs')` (zéro import statique `node:fs` dans le bundle Rolldown).
3. **Packaging & Prod o2switch** :
   - `scripts/lib/build_prod_helpers.mjs` (`isCompressiblePath`) génère `.mid.br` (Brotli q11) et `.mid.gz` (Gzip 9).
   - `.htaccess` déclare `AddType audio/midi .mid`, négociation statique `.br`/`.gz`, `ForceType audio/midi`, `DEFLATE` et `Cache-Control`.
   - Verrou CI : `task bgm:midi:verify` + `tests/midi_parser.test.mjs` + `task boot:budget` (`SoundEngine ≤ 115 Ko`).

---

## 4. Conséquences Mesurées (A/B Avant vs Après)

| Métrique (6 scores, `14 975` notes) | Sens | Avant (`*BgmData.js`) | Après (`assets/bgm/*.mid` + `Int32Array`) | Delta | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **LOC partitions dans `src/audio/`** | `↓` | `14 300` | **`0`** (`~410` codec+registry) | **`-97,1 %`** | **Progression (+)** |
| **Taille brute totale BGM** | `↓` | `409,7 Ko` | **`123,6 Ko`** | **`-69,8 %`** | **Progression (+)** |
| **Taille Gzip lvl 9 totale BGM** | `↓` | `56,4 Ko` | **`14,3 Ko`** | **`-74,7 %`** | **Progression (+)** |
| **Taille Brotli q11 totale BGM** | `↓` | `32,3 Ko` | **`10,2 Ko`** | **`-68,5 %`** | **Progression (+)** |
| **Chunk prod `dist/assets/SoundEngine-*.js`** | `↓` | `149,0 Ko` | **`100,7 Ko`** | **`-32,4 %`** | **Progression (+)** |
| **Temps parse + load (6 scores, Node)** | `↓` | `12,15 ms` | **`5,94 ms`** | **`-51,1 %`** | **Progression (+)** |
| **Mémoire V8 retenue post-GC (heap + ext)** | `↓` | `2 262,0 Ko` | **`319,7 Ko`** (`85,7` + `234,0`) | **`-85,9 %`** | **Progression (+)** |
| **Parité notes & checkpoints `IBR2` (15 288 ticks)** | `↑` | Référence | **`14 975 / 14 975` (`0` diff CP S2/S3)** | `=` | **Neutre (=)** |
