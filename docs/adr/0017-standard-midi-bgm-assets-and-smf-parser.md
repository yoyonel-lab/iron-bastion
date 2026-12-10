# ADR-0017 : Partitions BGM Standard MIDI (`.mid`), Parser SMF Plat & Banque Orchestrale `IBSF v1` (`FluidR3_GM`)

- **Statut** : Accepté (`2026-12-09`)
- **Portée** : `assets/bgm/*.mid`, `assets/audio/bgm-bank.ibsf.bin`, `src/audio/midiParser.js`, `src/audio/bgmRegistry.js`, `src/audio/bgmSoundBank.js`, `src/audio/SoundEngine.js`, `src/audio/AudioEngine.js`, `src/app/bootPrefetch.js`, `src/core/settings.js`, `src/core/settingsStore.js`, `index.html`, `bgm.html`, `ThreeAudioStage.vue`, `.htaccess`, `scripts/lib/build_prod_helpers.mjs`, `scripts/check_boot_budgets.mjs`, `scripts/st4d/probe_catalog.mjs`, `scripts/audio/`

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
   - Navigateur : `fetch('assets/bgm/<key>.mid')` — seul `level1.mid` (`4,4 Ko` Brotli) est préchargé au boot via `window.__PHASE1_MIDI_PROMISE__` (`src/app/bootPrefetch.js`) ; les `5` autres `.mid` (`5,8 Ko` Brotli) et la banque `bgm-bank.ibsf.bin` (`231,3 Ko` Brotli) restent strictement lazy (`0 Ko` au boot Frame 1).
   - Node `>= 24` (tests, ST4D, `build_reference_ibr2`) : lecture via `process.getBuiltinModule('node:fs')` (zéro import statique `node:fs` dans le bundle Rolldown).
- **Banque Orchestrale `IBSF v1` (`assets/audio/bgm-bank.ibsf.bin`, licence MIT `assets/audio/FluidR3_GM.LICENSE.txt`)** & Sampler WebAudio (`src/audio/bgmSoundBank.js`) :
   - **28 zones curatées** extraites de `FluidR3_GM.sf2` (Frank Wen, licence **MIT** distribuée dans `assets/audio/FluidR3_GM.LICENSE.txt`) couvrant les `13` timbres Iron Bastion (`trumpet`, `strings`/`lead_strings`, `bass`, `timpani`, `marimba`, `pan_flute`, `dkc_pad`, `snare`, `snare_ghost`, `bongo_hi`, `bongo_lo`, `shaker`).
   - Note de nommage : les fichiers sont homogénéisés (`level1..3.mid` / `boss1..3.mid`) ; la clé interne canonique `'phase1'` est conservée (avec alias `'level1'` dans `SoundEngine`) pour préserver la compatibilité binaire 100 % des checkpoints `IBR2` existants.
   - Encodage **IMA-ADPCM 4-bit** à taux d'échantillonnage natif (`22,05–44,1 kHz`) : **`354,7 Ko`** bruts / **`231,3 Ko`** Brotli (`1` requête HTTP lazy hors chemin critique Frame 1, décodage lazy par zone en `Float32Array` → `AudioBuffer`).
   - Points de boucle `loopStart`/`loopEnd` **exactement préservés à l'échantillon près** sur tous les navigateurs (Chrome, Firefox/Gecko, Safari, Brave Android, Node) sans dérive pre-skip Opus/AAC ni clic de boucle.
   - **Bascules temps réel `ORCHESTRAL (FluidR3)` ↔ `RETRO SYNTH`** dans `F3` (`bgmOrchestral` dans `settings.js`), `bgm.html` (`#btn-engine`) et `ThreeAudioStage.vue` (`?url` VitePress), avec repli automatique transparent sur `SYNTH` pendant le chargement réseau.
   - Coût DSP réduit : `1 BufferSource + 1 GainNode` (`2` nœuds/voix) au lieu de `4–6` oscillateurs + filtres en synthèse procédurale.
4. **Packaging & Prod o2switch** :
   - `scripts/lib/build_prod_helpers.mjs` (`isCompressiblePath`) génère `.mid.br`/`.gz` et `.bin.br`/`.gz` (Brotli q11 / Gzip 9).
   - `.htaccess` déclare `AddType audio/midi .mid`, négociation statique `.br`/`.gz`, `ForceType audio/midi`, `DEFLATE` et `Cache-Control`.
   - Verrous CI : `task bgm:midi:verify` + `tests/midi_parser.test.mjs` + `tests/bgm_soundbank.test.mjs` + `task boot:budget` (`SoundEngine ≤ 115 Ko`, `bgm-bank.ibsf.bin.br ≤ 250 Ko`, `bgm/*.mid.br ≤ 18 Ko`, `totalBr ≤ 1050 Ko`).

---

## 4. Conséquences Mesurées (A/B Avant vs Après)

| Métrique (6 scores, `14 975` notes) | Sens | Avant (`*BgmData.js`) | Après (`assets/bgm/*.mid` + `Int32Array`) | Delta | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **LOC partitions dans `src/audio/`** | `↓` | `14 300` | **`0`** (`~410` codec+registry) | **`-97,1 %`** | **Progression (+)** |
| **Taille brute totale BGM** | `↓` | `409,7 Ko` | **`123,6 Ko`** | **`-69,8 %`** | **Progression (+)** |
| **Taille Gzip lvl 9 totale BGM** | `↓` | `56,4 Ko` | **`14,3 Ko`** | **`-74,7 %`** | **Progression (+)** |
| **Taille Brotli q11 totale BGM** | `↓` | `32,3 Ko` | **`10,2 Ko`** | **`-68,5 %`** | **Progression (+)** |
| **Chunk prod `dist/assets/SoundEngine-*.js`** | `↓` | `149,0 Ko` | **`108,5 Ko`** _(incl. IBSF)_ | **`-27,2 %`** | **Progression (+)** |
| **Temps parse + load (6 scores, Node)** | `↓` | `12,15 ms` | **`5,94 ms`** | **`-51,1 %`** | **Progression (+)** |
| **Mémoire V8 retenue post-GC (heap + ext)** | `↓` | `2 262,0 Ko` | **`319,7 Ko`** (`85,7` + `234,0`) | **`-85,9 %`** | **Progression (+)** |
| **Parité notes & checkpoints `IBR2` (15 288 ticks)** | `↑` | Référence | **`14 975 / 14 975` (`0` diff CP S2/S3)** | `=` | **Neutre (=)** |
| **Banque orchestrale `IBSF v1` (`FluidR3_GM` MIT, 28 zones)** | `↓` | `141,5 Mo` (`FluidR3_GM.sf2`) | **`354,7 Ko` brut / `231,3 Ko` `.br`** _(lazy)_ | **`-99,8 %`** | **Progression (+)** |
| **Nœuds WebAudio par note mélodique (`trumpet`/`strings`)** | `↓` | `4–6` nœuds (osc+filtres) | **`2` nœuds** (`BufferSource + Gain`) | **`-50 à -67 %`** | **Progression (+)** |

### Calibration Empirique Loudness & EQ 3 Bandes (`OfflineAudioContext` 48 kHz réel — 6 partitions)

Les samples acoustiques `FluidR3_GM` ayant un facteur de crête nettement supérieur aux oscillateurs carrés/dents de scie du synthé legacy, une première passe mesurait `-9,3` à `-11,8 dB` RMS de déficit (`-13 dB` en grave `< 250 Hz`), noyant la musique sous les SFX. La calibration des gains par instrument (`ORCHESTRAL_PATCH_ENV`) + courbe de vélocité `0,2 + 0,8 × v` rétablit l'équilibre nominal (`0` sample clippé) :

| Partition | `SYNTH` RMS | `ORCHESTRAL` Brut | `ORCHESTRAL` Calibré | Δ vs `SYNTH` | Peak (`0` clip) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `level1.mid` | `-27,56 dB` | `-38,19 dB` (`-10,61`) | **`-26,09 dB`** | **`+1,47 dB`** | `-10,57 dBFS` | **Progression (+)** |
| `boss1.mid` | `-25,54 dB` | `-37,31 dB` (`-11,80`) | **`-25,42 dB`** | **`+0,12 dB`** | `-11,55 dBFS` | **Progression (+)** |
| `level2.mid` | `-25,04 dB` | `-34,35 dB` (`-9,30`) | **`-23,25 dB`** | **`+1,79 dB`** | `-8,27 dBFS` | **Progression (+)** |
| `boss2.mid` | `-23,09 dB` | `-34,40 dB` (`-11,31`) | **`-23,09 dB`** | **`0,00 dB`** | `-7,86 dBFS` | **Progression (+)** |
| `level3.mid` | `-28,24 dB` | `-33,51 dB` (`-5,26`) | **`-24,47 dB`** | **`+3,77 dB`** | `-10,85 dBFS` | **Progression (+)** |
| `boss3.mid` | `-25,33 dB` | `-31,42 dB` (`-6,10`) | **`-22,47 dB`** | **`+2,86 dB`** | `-8,18 dBFS` | **Progression (+)** |

---

## 5. Analyse des Tradeoffs (Ce qu'on achète vs À quel prix)

| Axe | Ce qu'on achète (Gain) | Ce qu'on paie / cède (Prix exact) |
| :--- | :--- | :--- |
| **Qualité sonore** | Vrais timbres studio `FluidR3_GM` MIT (cuivres, cordes, basse, timbales, marimba, flûte, percussions), `-99,8 %` vs `141,5 Mo` SF2 | **IMA-ADPCM 4-bit mono** (~40 dB SNR, léger grain de quantification sur note très faible solo au casque), `28` zones au lieu de `200+` (transposition `±3–5` demi-tons), une seule couche de vélocité |
| **Compatibilité & Boucles** | **Boucles exactes à 1 échantillon près** sur Chrome, Firefox/Gecko, Safari, Brave Android & Node (`0` clic, `0` pre-skip Opus/AAC), `0` lib externe | Décodeur maison `35 LOC` (`src/audio/bgmSoundBank.js`) ; fidélité légèrement inférieure à un pré-rendu `.opus` stéréo (~`4–5 Mo`) |
| **Réseau & Dépôt** | **Banque `IBSF` strictement lazy (`0 Ko` sur Frame 1 / TTI)** et seul `level1.mid` (`4,4 Ko` `.br`) préchargé au boot ; chunk `SoundEngine` `-27,3 %` (`149 → 108,3 Ko`), `-14 296 LOC` dans `src/` | **`+231,3 Ko` Brotli** (`dist/` total `724,6 → 958,1 Ko`) + binaire `354,7 Ko` versionné dans Git ; sur 3G lente, les ~100 premières ms démarrent en `SYNTH` avant bascule transparente |
| **RAM & GC** | **`-1,94 Mo` de heap V8** libérés par les `.mid` en `Int32Array` plat (`0` pression GC JS) ; cache `AudioBuffer` clé par `AudioContext` conservé entre switches/restarts (`resetBgm()`) | **`~1,2–2,9 Mo` de RAM native WebAudio** (`AudioBuffer` Float32 décodés paresseusement zone par zone). Bilan RAM global ≈ neutre |
| **CPU Audio (Mobile)** | **`2` nœuds WebAudio / note** (`BufferSource + Gain`) au lieu de `4–6` nœuds oscillateurs/filtres → **`-50` à `-67 %` nœuds DSP** (`-35,8 %` `webaudioTotalMs/s` mesuré sur Redmi Brave 120 Hz) | `~0,1–0,3 ms` one-shot de décodage ADPCM au premier déclenchement de chaque zone |
| **Features & DX** | **100 % conservé** : replay `0.5×`/`2×` sans pitch-shift, seek instantané, mixeur `bgm.html`, édition DAW (Qtractor/MuseScore) sur `level1..3.mid` / `boss1..3.mid`, bascule à chaud `ORCHESTRAL ↔ SYNTH` (`F3` & `bgm.html`) | Coexistence des 2 chemins dans `SoundEngine.js` (`+~115 LOC`), maintenance d'un format maison versionné (`IBSF v1`), dépendance offline `FluidR3_GM.sf2` (MIT) uniquement pour `task bgm:soundbank:pack` |

### Conséquences négatives acceptées (Limites documentées)

- **Qualité IMA-ADPCM 4-bit mono** : SNR ~40 dB (léger grain de quantification audible uniquement sur note très faible isolée au casque) et `1` seule couche de vélocité sur `28` zones (`±3–5` demi-tons).
- **Convention GM Canal 10 (`ch = 9`) pour les percussions** : chaque piste percussive possède son propre chunk `MTrk` nommé dans le SMF Type 1 (pistes distinctes dans Qtractor/MuseScore), mais toutes ciblent le canal MIDI `10` (note GM par instrument : `38` snare, `37` rim/ghost, `60/61` bongos, `70` shaker) selon la spec General MIDI ; un export DAW en SMF Type 0 les fusionnerait sur ce canal.
- **Clé interne `'phase1'` vs fichier `level1.mid`** : conservée intentionnellement (avec alias `'level1'`) pour garantir la compatibilité binaire `100 %` des replays `IBR2` historiques.
- **Re-baking offline** : régénérer `assets/audio/bgm-bank.ibsf.bin` via `task bgm:soundbank:pack` requiert `FluidR3_GM.sf2` (paquet Debian/Ubuntu `fluid-soundfont-gm`, licence MIT) sur la machine de développement (non requis en CI ni au runtime).
