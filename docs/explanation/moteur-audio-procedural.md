# Architecture du Moteur Audio Procédural (`SoundEngine`)

Comprendre la synthèse temps réel 100 % Web Audio API de [src/audio/SoundEngine.js](../../src/audio/SoundEngine.js) : zéro fichier MP3/WAV externe, timbre orchestral par synthèse spectrale et hygiène stricte des nœuds.

> [!TIP]
> Pour écouter les 6 instruments et observer les 24 piliers FFT + réflexions pariétales en direct, ouvrez [Labo : Scène Acoustique 3D](../labo/scene-acoustique-3d.md).

## 1. Topologie du Graphe WebAudio (Desktop vs Mobile)

```mermaid
flowchart LR
  subgraph Sources["Voix Éphémères & Bus Pistes"]
    SFX["SFX Voices (Lasers, Hits, Explosions)"]
    ENG["G-Diffuser Turbine + Afterburner Noise"]
    TRK["7–9 Pistes Actives (Score courant -> StereoPanner)"]
    VIB["sharedVibLfo unique (5.65 Hz) -> GainNote"]
    COM["Radio Formant Comms + Squelch"]
    SUB_IN["Sub-Bass Fundamental (Punch / Timpani / Bass)"]
  end

  subgraph Buses["Bus de Mixage & Sidechain"]
    SFXG["sfxGain"]
    DUCK["bgmDuckGain (Sidechain Ducking)"]
    BGMG["bgmGain (User Vol)"]
    EQ["3-Band BGM EQ (120Hz / 1.2kHz / 4.8kHz)"]
    COMF["commsGain -> Bandpass 1280Hz"]
    SUBB["subGain -> HPF 34Hz -> WaveShaper -> LPF 190Hz"]
  end

  subgraph FX["Effets Spatiaux (Desktop)"]
    SHP["WaveShaper (Tanh Drive)"]
    REV["reverbSend -> PreDelay -> HPF/LPF -> Convolver"]
    DLY["delaySend -> Stereo Slapback (115/175ms)"]
  end

  COMP["DynamicsCompressor (-14dB, 3.4:1)"] --> MST["master -> destination"]

  SFX --> SFXG
  ENG --> SFXG
  TRK --> DUCK --> BGMG --> EQ --> COMP
  COM --> COMF --> COMP
  SUB_IN --> SUBB --> COMP
  SFXG --> SHP --> COMP
  SFXG --> REV --> COMP
  BGMG --> REV
  SFXG --> DLY --> COMP
  TRK -. "trumpet / lead_strings" .-> DLY
```

- **Optimisations mobiles ciblées (`isCoarsePointer` & `MOBILE`)** :
  - **Tampon adaptatif `latencyHint`** : `'balanced'` (`20.0 ms` / `960` frames @ `48 kHz`) appliqué dès `preset === 'MOBILE'` ou pointeur tactile (`isCoarsePointer`), tandis que le desktop conserve `'interactive'` (`5.33 ms`). Sur **Redmi Note 13 Pro+ 5G** (haut-parleur, sans Bluetooth), `'playback'` (`21.33 ms`) forçait Android sur le chemin `AUDIO_OUTPUT_FLAG_DEEP_BUFFER` (`400–408 ms` d'`outputLatency`, soit **`421–429 ms`** total), tandis qu'`'interactive'` (`5.33 ms`, `69.3 ms` total) provoquait `4–5` dépassements/4 s (`0.6 %`). `'balanced'` conserve `20.0 ms` de budget DSP tout en sortant du deep-buffer (`outputLatency = 96 ms`, **`116 ms` total = `-73 %` / `3.6×` plus rapide**), avec **`0/255`** underruns en `MOBILE` (S3 Corridor & Boss 3) et **`0/253`–`1/258`** en `HIGH` (Convolver `0.65 s` actif).
  - **Routage par score actif uniquement (`_setScoreBusConnected`)** : seules les `7–9` pistes du score en cours sont reliées à `bgmDuckGain`/`delaySend` (au lieu des `45` pistes / `~110` nœuds persistants des `6` partitions simultanées).
  - **LFO vibrato unique partagé (`sharedVibLfo`)** : un oscillateur `5.65 Hz` réutilisé par toutes les voix soutenues et déconnecté proprement en fin de note (`bindEndedDisconnect`).
  - **Graphe allégé sur tactile** : `_initMobileGraph` supprime `ConvolverNode`, `WaveShaper` et réduit le Timpani `MOBILE` à `1` membrane + `1` sub ; sur `PERFORMANCE..ULTRA` tactiles, l'IR du `ConvolverNode` est raccourcie (`0.42 s` Performance, `0.65 s` Balanced/High/Ultra vs `1.25 s` desktop).
  - **Vol de voix et sidechain sans clic (`_tryStealOldestVoice` / `_duckMix`)** : rampe linéaire `12 ms` avant déconnexion différée de la voix évincée + `cancelAndHoldAtTime` sur `bgmDuckGain` lors des chevauchements d'explosions/tirs boss (`-40.9 %` CPU audio total sur 30 stages, `-60.8 %` sur `PERFORMANCE/sector1`).

## 2. Synthèse Spectrale (`PeriodicWave`) & Modélisation Physique

- **6 tables de Fourier à 24 harmoniques (`_buildPeriodicWaves`)** : `violin` (mouvement d'archet Helmholtz $1/n$), `viola`, `trumpet` (bosse formantique H3–H7), `bass` (FM/analog), `plasma` et `turbine`.
- **Formants persistants & vibrato (`_connectTrackFormant`)** : chaque piste orchestrale porte un filtre `peaking` permanent (`295 Hz` Violon 1, `235 Hz` Alto, `1380 Hz` Trompette), évitant d'allouer un `BiquadFilterNode` par note.
- **Percussions pré-calculées (`_buildNoiseAndPercussionBuffers`)** : caisse claire 4 couches (`snareMainBuf` `145 ms`, `snareGhostBuf` `95 ms`) réduite à 2 nœuds/coup ; timbales via modes de Bessel (`1.00 : 1.504 : 1.984`).
- **Spatialisation 3D & Pinna Shadowing (`_createSpatialSink`)** : loi inverse-carré douce, absorption haute fréquence ISO (`18 kHz → 1.7 kHz`), ombrage auriculaire selon `panX`, et réflexions précoces (`11, 19, 29, 43 ms`).
- **SFX Structuraux Arwing (`playPartShear` & `playPartRepair`)** : arrachement métallique spatialisé gauche/droite (`panX = ±0.72`) couplant transitoire titane, impact sub-basse, résonance modale (`3–4` modes), crépitement d'arc électrique et bruit filtré balayé (`heavy` applique un sidechain léger `0.72` lors d'un arrachement G-Diffuser ou en cascade) ; réparation G-Ring par double verrouillage servo ascendant + triade cristalline (`AUDIO_PART_SHEAR`, `AUDIO_PART_REPAIR`, doublé par `HAPTIC_SHEAR`).
- **SFX Impacts Eau (`playWaterSplash`)** : éclaboussure hydro-acoustique 3 couches spatialisée (`AUDIO_WATER_SPLASH`, throttling `80 ms` anti-saturation sous pluie de débris) combinant cavité sub-basse (`96 → 42 Hz`), claque de surface transitoire (`1850 Hz`) et gerbe de bruit rose passe-bande balayée (`1450 → 260 Hz`) respectant `audioMaxVoices` et `bindEndedDisconnect` _(architecture complète dans [Eau, Sillages & Éclaboussures](./hydrodynamique-eau-sillages-splashes.md))_.

## 3. Hygiène du Graphe & Ordonnanceur MIDI

- **`bindEndedDisconnect`** : chaque voix éphémère (`~350 nœuds/s` en combat) se déconnecte immédiatement à `onended`, réduisant `AudioDestination::Render` de `432.96 ms → 106.87 ms` (`-75.3 %`) et `0.00 ms` une fois suspendu (`ctx.suspend()`).
- **Anti-avalanche au dégel** : dans `_updateMidiScore` (lookahead `120 ms`), si une pause dépasse `0.25 s` (Mode Photo, changement d'onglet), `loopStart` est décalé sans rejouer en rafale les notes manquées.
- **Sidechain isolé** : `_duckMix()` agit uniquement sur `bgmDuckGain`, jamais sur le réglage utilisateur `bgmGain`.

## 4. Façade centralisée (`AudioEngine`)

[src/audio/AudioEngine.js](../../src/audio/AudioEngine.js) (`createAudioEngine`) encapsule `SoundEngine` afin qu'aucun module `gameplay/`, `ui/`, `input/` ou `app/` n'accède directement au graphe WebAudio :

- **`processOutboxEvent(slot)`** : table de routage unique traduisant les événements `SIM_EVENT.AUDIO_*` consommés par [src/app/outboxConsumer.js](../../src/app/outboxConsumer.js).
- **API unifiée** : expose `init`, `prewarmBuffers`, `ensureBoss1Score`, `ensureLevel2Scores`, `syncSettings`, `playUiClick`, `playBarrelRoll`, `duckForComms`, `playCommsChirp`, `playVoiceBleep`, `silenceEngine`, `toggleBgm`, `toggleMute`, `getStats` et `dispose`.
- **Frontière ESLint** : `src/audio/**` interdit tout import vers `physics`, `graphics`, `gameplay`, `entities`, `ui` ou `app`.

## 5. Durcissement Cycle de Vie, Gouvernance RAM & Validation Matérielle (`2026-11-26`)

L'audit d'allocations audio a confirmé l'absence de code dispersé (100 % isolé dans [SoundEngine.js](../../src/audio/SoundEngine.js)) tout en corrigeant **5 défauts concrets de cycle de vie**, verrouillés en CI par [tests/audio_budget.test.mjs](../../tests/audio_budget.test.mjs) :

1. **Libération `_prebaked` (`-1.03 MiB` Desktop / `-401 KiB` Mobile)** : les `Float32Array` pré-calculés par `prewarmBuffers()` sont désormais libérés (`this._prebaked = null`) dès leur copie dans les `AudioBuffer` WebAudio (et immédiatement purgés sur `MOBILE` ou en cas de mismatch sample-rate `44.1 kHz` vs `48 kHz`), supprimant le doublement permanent de l'empreinte PCM.
2. **Suppression du deadlock d'horloge `120 s` au switch preset (`_teardownContext`)** : lors d'une reconstruction `MOBILE ↔ DESKTOP` (`syncPresetGraph()`), le nouvel `AudioContext` redémarre à `currentTime = 0`. `_resetContextClocksAndNodes()` réinitialise désormais `bgmVoiceEndTimes`, `duckUntil`, les `7` horloges de throttling (`lastHitAt`, `lastEnemyShotAt`, `lastSplashAt`, `lastLowShieldAt`, `lastArmorRicochetAt`, `_lastThrustAt`) et remet à `null` tous les nœuds/buffers fermés.
3. **Déconnexion des bus expirés (`_pruneVoices`) & routage Comms** : chaque `meta.gainNode` expiré est déconnecté via `disconnectSafe()` (`500/500` sur churn 500 voix) et `playCommsChirp`/`playVoiceBleep` attachent leur bus voix directement sur `commsGain` (`0` bus orphelin sur `sfxGain`).
4. **Intégrité spatiale `playPartShear()`** : la déconnexion de `rootOut`/`wetOut` est portée par `_playShearNoise()` (`0.54 s` heavy / `0.36 s` light) au lieu de `_playModalHit()` (`0.32 s`), supprimant la coupure prématurée du crépitement et du bruit filtré.
5. **Résilience `ensureLevel2Scores()` + `dispose()`** : un échec réseau transitoire réinitialise `_level2ScoresPromise = null` pour permettre un nouvel essai ; `dispose()` détache proprement `visibilitychange` et `devicechange` avant teardown.

### Résultats Empiriques sur Smartphone Réel (`Redmi Note 13 Pro+ 5G`, Brave, zéro mock)

- **Sonde WebAudio live (`AudioContext` Android `@ 48 kHz`)** :
  - Post-tap `#btn-play` (`MOBILE`) : `state = running`, **`prebakedBytes: 410 876 → 0 B`** (`-401.2 KiB`), `pcmBufferBytes = 410 876 B`, `Convolver = 0`, `sharedVibLfo = 0`, `droppedVoices = 0`.
  - Switch live **`MOBILE → HIGH → MOBILE`** après horloges simulées à `120 s` : `rebuiltHigh = true`, `highConvolverBuf = true`, `pcmBufferBytes = 852 476 B`, **`prebakedBytes = 0`**, **`5/5` SFX throttled + `9` voix BGM** déclenchés immédiatement (`0` deadlock), retour `MOBILE` à `410 876 B` + `2/2` SFX, `ensureLevel2Scores() = true`, **`0` exception JS**.
- **Matrice complète `5 presets × 6 stages × 10 s` (A/B vs Lot 3 `7bface9`)** :

| Métrique (Redmi `23090RA98G`, 30 cellules)      | Lot 3 (`7bface9`) |       Audio Hardening        | Delta           |
| :---------------------------------------------- | :---------------: | :--------------------------: | :-------------- |
| **`AudioContext` `running`**                    |     `30 / 30`     |        **`30 / 30`**         | `0` régression  |
| **`audioDropped` cumulé (30 cellules)**         |       `28`        |           **`10`**           | **`-64.3 %`**   |
| **Latence audio moyenne (`base + output`)**     |    `406.9 ms`     |          `412.7 ms`          | iso (`+5.8 ms`) |
| **Trace `webaudioRenderMs/s` (`2.500 s`)**      |   `519.7 ms/s`    |         `536.6 ms/s`         | iso (`+3.2 %`)  |
| **Trace `gpuWebGLMs/s` / `animationFrameMs/s`** | `508.0` / `506.8` |  **`484.2`** / **`483.0`**   | **`-4.7 %`**    |
| **FPS `MOBILE` (6 stages)**                     |   `109.3–119.1`   | `106.0–118.8` _(S1 `116.9`)_ | iso             |
| **RSS Brave fin de campagne**                   |    `381.9 MB`     |        **`378.6 MB`**        | `-3.3 MB`       |

### Arbitrage Latence Android A/B/C (`'playback'` vs `'balanced'` vs `'interactive'` — Redmi Note 13 Pro+ 5G)

| Mode (`48 kHz`, haut-parleur)                           | `baseLatency`  |       `outputLatency`        |    **Latence totale**    |         `Render` `avg / p99 / max`         |            Dépassements `> base`            |
| :------------------------------------------------------ | :------------: | :--------------------------: | :----------------------: | :----------------------------------------: | :-----------------------------------------: |
| `MOBILE` `'playback'` _(ancien)_                        |   `21.33 ms`   | `400–408 ms` _(deep-buffer)_ |       `421–429 ms`       | `4.44–4.53` / `11.3–14.6` / `12.4–15.1 ms` |                  `0 / 192`                  |
| **`MOBILE` `'balanced'` _(retenu)_**                    | **`20.00 ms`** |         **`96 ms`**          | **`116.0 ms` (`-73 %`)** | `6.61–6.77` / `13.5–15.2` / `14.3–16.1 ms` |        **`0 / 255`** _(S3 & Boss 3)_        |
| **`HIGH` (`Convolver 0.65 s`) `'balanced'` _(retenu)_** | **`20.00 ms`** |         **`96 ms`**          | **`116.0 ms` (`-73 %`)** | `8.96–9.29` / `15.8–18.1` / `17.0–20.8 ms` | **`0 / 253`** _(Boss 3)_ · `1 / 258` _(S3)_ |
| `MOBILE` `'interactive'`                                |   `5.33 ms`    |           `64 ms`            |        `69.3 ms`         | `1.82–2.06` / `4.80–5.10` / `6.22–6.82 ms` |            `4–5 / 760` (`0.6 %`)            |

## 6. Quick Wins WebAudio & Protection Master (`Lot C`, `2026-12-04`)

Six optimisations à risque nul (toutes verrouillées par [tests/audio_budget.test.mjs](../../tests/audio_budget.test.mjs)) réduisent la pression GC, le poids du boot et protègent le bus master contre le hard-clip :

1. **`A1` — `getScoreState(string)` zéro allocation** : remplacement du littéral `{ phase1, boss1, ... }` recréé à chaque tick par un `switch` pur (`-99.7 %` heap, `-46.7 %` CPU sur `200k` appels).
2. **`A2` — Lookahead BGM adaptatif & télémétrie honnête** : `_resolveBgmLookaheadSec()` borne dynamiquement la fenêtre à `clamp(2 × (baseLatency + outputLatency), 0.12, 0.25)` (`0.12 s` sur faible latence, jusqu'à `0.25 s` sur Bluetooth/Android), et les notes dépassées (`noteTime < now - 0.05`) incrémentent le compteur dédié `lateSkippedBgmNotes` exposé dans `getStats()` (distinct de `droppedBgmVoices`, réservé au plafond de voix).
3. **`A5` — Offset aléatoire sur les buffers de bruit** : `startNoiseWithRandomOffset()` démarre chaque source de bruit/crépitement non-loopée à un offset aléatoire sûr (`1 → 16` offsets uniques sur `16` impacts consécutifs), avec repli automatique à `0` si la durée du buffer est courte.
4. **`A10` — Batching des timers de flush BGM** : `flushBgmVoices()` regroupe toutes les déconnexions post-fade dans **un seul `setTimeout`** (`24 → 1` timer par resync/seek, `-95.8 %`).
5. **`A12` — Lazy-loading `bossBgmData.js` (`72 Ko`)** : suppression de l'import statique au boot au profit de `ensureBoss1Score()` (même patron résilient que `ensureLevel2Scores()`, préchargé proactivement dès le Secteur 1 et avant tout replay, isolé automatiquement dans un chunk Rolldown dédié).
6. **`A13` — Limiteur soft-knee `WaveShaper` sur le bus master** : `this.masterLimiter` inséré entre `comp` et `this.master` (linéaire pour `|x| <= 0.85`, courbe `tanh` douce `< 1.0` au-delà), éliminant le hard-clip numérique lors des pics cumulés Nova Bomb + rayon boss + BGM + Comms.

| Métrique (Microbench Node `--expose-gc`)                 | Direction |                   Avant |                     Après |                 Delta | Verdict             |
| -------------------------------------------------------- | --------: | ----------------------: | ------------------------: | --------------------: | ------------------- |
| `A1` `getScoreState` 200k — heap / temps                 |       `↓` | `5955.4 KB` / `6.99 ms` | **`15.2 KB` / `3.73 ms`** | `-99.7 %` / `-46.7 %` | **Progression (+)** |
| `A2` Lookahead à 100 ms latence / notes tardives tracées |       `↑` |          `0.12 s` / `0` |        **`0.20 s` / `1`** |     `+66.7 %` / tracé | **Progression (+)** |
| `A5` Offsets uniques bruit (16 hits)                     |       `↑` |                     `1` |                  **`16`** |                 `×16` | **Progression (+)** |
| `A10` Timers `setTimeout` (flush 24 voix)                |       `↓` |                    `24` |                   **`1`** |             `-95.8 %` | **Progression (+)** |
| `A12` Pistes `boss1` chargées au boot                    |       `↓` |                     `7` |          **`0`** _(lazy)_ |              `-100 %` | **Progression (+)** |
| `A13` `masterLimiter` actif (`comp → master`)            |       `↑` |                 `false` |                **`true`** |                 actif | **Progression (+)** |

## 7. Stabilité WebAudio Gecko / Firefox / Floorp (`2026-12-04`)

Sous moteur **Gecko** (Firefox ESR, Floorp, LibreWolf, Zen), quatre spécificités du pipeline `MediaTrackGraph` / `cubeb` provoquaient des clics, resets de filtres IIR et risques de xruns :

1. **Verrouillage explicite des canaux (`lockNodeChannels`, `45/45` `BiquadFilterNode` + bus persistants)** : par défaut (`channelCountMode: 'max'`), chaque connexion/déconnexion d'une voix mono (`OscillatorNode` / `AudioBufferSourceNode`) ou stéréo (`StereoPannerNode`) faisait basculer les bus (`bgmEq*`, `reverbSend`/`rev*`, `delay*`, `commsFilter`, `sub*`, `formant`) entre `0`, `1` et `2` canaux — déclenchant sur Gecko la réinitialisation à zéro de l'état mémoire IIR et le warning console `BiquadFilterNode channel count changes may produce audio glitches`. Tous les nœuds persistants et filtres de voix sont désormais verrouillés en `channelCountMode = 'explicit'` (`2` ch stéréo sur le mix/EQ/reverb/master, `1` ch mono sur les bus/filtres mono et l'entrée delay).
2. **`setParamTargetSafe` sûr à `t = 0`** : Firefox n'implémentant pas `AudioParam.cancelAndHoldAtTime()`, un appel `cancelScheduledValues(0)` avant `setTargetAtTime()` réinitialisait la valeur implicite `0.0` du gain moteur à `1.0` (pic plein niveau au démarrage). `setParamTargetSafe` utilise désormais `cancelAndHoldAtTime(t)` s'il existe et ne déclenche `cancelScheduledValues(t)` qu'à `t > 0`.
3. **Profil Gecko (`isGeckoEngine()` dans [src/core/device.js](../../src/core/device.js))** : `latencyHint: 'balanced'` (évite les xruns `cubeb` sous charge WebGL2), réverbération `ConvolverNode` calibrée à **`0.65 s`** (`-48 %` d'échantillons FFT stéréo sur le thread `MediaTrackGraph`) et lookahead BGM minimal relevé à **`0.16 s`** (`+33 %` de marge).

| Métrique empirique (`Mozilla Firefox 153.8.0esr` réel, WebDriver BiDi) | Direction |                   Avant |                     Après |               Delta | Verdict             |
| ---------------------------------------------------------------------- | --------: | ----------------------: | ------------------------: | ------------------: | ------------------- |
| Filtres `BiquadFilterNode` verrouillés `explicit` (`SoundEngine`)      |       `↑` |                `0 / 45` |             **`45 / 45`** |               `+45` | **Progression (+)** |
| `setParamTargetSafe` à `t = 0` (`OfflineAudioContext` `sample[0]`)     |       `↓` |        `1.0000` _(pic)_ |              **`0.0000`** |            `-100 %` | **Progression (+)** |
| `latencyHint` Desktop Gecko                                            |         — |         `'interactive'` |          **`'balanced'`** |           anti-xrun | **Progression (+)** |
| Longueur IR `ConvolverNode` Gecko / `pcmBufferBytes`                   |       `↓` | `1.25 s` / `1 082.9 Ko` | **`0.65 s` / `852.5 Ko`** | `-48 %` / `-21.3 %` | **Progression (+)** |
| Lookahead BGM minimal Gecko                                            |       `↑` |               `0.120 s` |             **`0.160 s`** |           `+33.3 %` | **Progression (+)** |

## 8. Optimisations Moteur Audio P2 (`A3`, `A4`, `A6`, `A11`)

Quatre optimisations structurelles verrouillées par [tests/audio_budget.test.mjs](../../tests/audio_budget.test.mjs) réduisent directement la charge du thread DSP WebAudio :

1. **`A4` — Buffers laser PCM pré-rendus (`4` variantes, `0` oscillateur/tir)** : `synthesizeLaserVariantsData()` pré-calcule en pur JS (`prewarmBuffers` / tranche dédiée de `prewarmBuffersAsync`, ~`99 Ko` libérés après copie `AudioBuffer`) `3` variantes `plasma` (sweep exponentiel, filtre résonant 2-pôles, sub-punch & transitoire intégrés) + `1` variante `square` (Tier 3 centre). `playLaser()` joue `1 BufferSource + 1 GainNode + 1 StereoPannerNode` modulés par `playbackRate` (`10 → 3` nœuds en Tier 1, `-70 %` nœuds/s en `autoFire`, `0` `OscillatorNode`/`BiquadFilterNode` créés par tir).
2. **`A3` — Vol de voix BGM par priorité (`BGM_VOICE_PRIORITY`)** : au plafond (`16` `MOBILE` / `30` Desktop), `_tryStealBgmVoice()` évince la voix active de plus basse priorité (`snare_ghost`/`shaker` → accompagnement → lead) avec tie-break sur l'échéance `endAt` la plus proche et fade `12 ms` (`BGM_STEAL_FADE_SEC`), incrémentant `stolenBgmVoices` au lieu de jeter brutalement les mélodies sur `boss2`.
3. **`A6` — Bus voix SFX paresseux (`VOICE_BUS_STEAL_THRESHOLD_RATIO = 0.6`)** : `_trackVoice()` n'alloue un `GainNode` intermédiaire que lorsque la polyphonie active atteint `>= 60 %` du plafond (`_sfxOut()` route sinon directement vers `sfxGain` ou `commsGain`), économisant `1` `GainNode` et son bookkeeping sur chaque SFX en régime normal tout en préservant le vol de voix en saturation.
4. **`A11` — Arrêt réel du graphe moteur en veille/mute (`_startEngineSources` / `_stopEngineSources`)** : `silenceEngine()` coupe réellement les oscillateurs moteur et le `BufferSource` jet après un délai anti-rebond (`ENGINE_IDLE_STOP_DELAY_MS = 350 ms`, `~9` nœuds DSP → `0` en menus/pause/seek), puis les redémarre proprement au prochain `setThrust()` actif avec une rampe anti-clic `50 ms` (`ENGINE_RESUME_RAMP_SEC`, exposé via `getStats().engineGraphActive`).

## 9. Partitions Standard MIDI (`.mid`) & Parser SMF Plat ([ADR-0017](../adr/0017-standard-midi-bgm-assets-and-smf-parser.md))

Les 6 partitions BGM (`14 975` notes sur `45` pistes) sont stockées en **Standard MIDI File Type 1** dans `assets/bgm/{level1,boss1,level2,boss2,level3,boss3}.mid` (éditables dans tout DAW / MuseScore) et décodées au runtime par [src/audio/midiParser.js](../../src/audio/midiParser.js) vers un `Int32Array` plat stridé par `4` (`tick, note, dur, vel`), orchestré par [src/audio/bgmRegistry.js](../../src/audio/bgmRegistry.js) :

- **Boot & Préchargement** : `assets/bgm/level1.mid` est préchargé en parallèle dès le `<head>` via `src/app/bootPrefetch.js` (`window.__PHASE1_MIDI_PROMISE__`), et les secteurs suivants (`boss1`, `level2`/`boss2`, `level3`/`boss3`) sont chargés de façon paresseuse et proactive.
- **Déterminisme Replay (`IBR2`)** : `BGM_TIMING_META` garantit `loopDurSec` exact dès le tick `0`, et l'appariement NoteOn/NoteOff en file FIFO préserve les chevauchements de même note (`boss3`) avec `0` diff vérifié par `task bgm:midi:verify`.
- **Gains mesurés** : `-14 300 LOC` dans `src/`, `-69,8 %` brut (`409,7 → 123,6 Ko`), `-68,5 %` Brotli (`32,3 → 10,2 Ko`), `-27,2 %` sur le chunk `SoundEngine` (`149,0 → 108,5 Ko`), `-51,1 %` temps de parse (`12,15 → 5,94 ms`), `-85,9 %` RAM V8 retenue (`2 262 → 320 Ko`) et `-35,8 %` CPU WebAudio mesuré sur Redmi Brave 120 Hz.
- **Banque Orchestrale `IBSF v1` (`src/audio/bgmSoundBank.js`, `assets/audio/bgm-bank.ibsf.bin`)** : `28` zones instrumentales & percussions extraites de `FluidR3_GM.sf2` (MIT) en IMA-ADPCM 4-bit à boucles exactes (`354,7 Ko` brut / `231,3 Ko` `.br`, chargement lazy hors boot), `2` nœuds WebAudio/note (`BufferSource + Gain`), bascule instantanée `ORCHESTRAL ↔ SYNTH` dans `F3` (`bgmOrchestral`), `bgm.html` et le Labo 3D (`ThreeAudioStage.vue`).
- **Calibration Loudness & EQ (`OfflineAudioContext` 48 kHz)** : les samples acoustiques ayant un facteur de crête supérieur aux oscillateurs, `ORCHESTRAL_PATCH_ENV` + courbe `0,2 + 0,8 × v` corrigent le déficit initial (`-9,3` à `-11,8 dB` RMS, `-13 dB` en grave) pour caler les `6` scores entre **`-22,47` et `-26,09 dBFS`** (`+0,0` à `+3,77 dB` vs `SYNTH`, `0` clip, `+6,9` à `+10,5 dB` au-dessus de la référence SFX `-32,98 dBFS`).

### Tradeoffs : Ce qu'on achète vs À quel prix

| Axe | Ce qu'on achète (Gain) | Ce qu'on paie / cède (Prix exact) |
| :--- | :--- | :--- |
| **Qualité sonore** | Vrais instruments studio `FluidR3_GM` MIT (`-99,8 %` vs `141,5 Mo` SF2) | IMA-ADPCM 4-bit mono (~40 dB SNR, léger grain en solo très faible), `28` zones (`±3–5` demi-tons), pas de multi-layers de vélocité |
| **Compatibilité & Boucles** | Boucles exactes à `1` sample près (`0` clic, `0` dérive pre-skip Opus/AAC) sur tous les moteurs, `0` dépendance externe | Décodeur maison `35 LOC` ; fidélité légèrement sous un `.opus` stéréo pré-rendu (~`4–5 Mo`) |
| **Réseau & Dépôt** | Banque `IBSF` strictement lazy (`0 Ko` sur Frame 1/TTI, seul `level1.mid` `4,4 Ko` `.br` préchargé), `-14 296 LOC` dans `src/`, chunk `SoundEngine` `-27,2 %` | `+231,3 Ko` Brotli (`dist/` total `724,6 → 958,1 Ko`) + binaire `354,7 Ko` dans Git ; ~100 premières ms en `SYNTH` sur 3G lente |
| **RAM & CPU DSP** | `-1,94 Mo` heap V8 (`Int32Array` plat, `0` GC), cache `AudioBuffer` clé par `AudioContext` préservé sur `resetBgm()`, **`-50` à `-67 %` nœuds WebAudio/note** (`2` vs `4–6`, `-35,8 %` CPU WebAudio Redmi 120 Hz) | `~1,2–2,9 Mo` RAM native WebAudio (`AudioBuffer` Float32 lazy par zone) + `~0,1–0,3 ms` décodage one-shot par zone |
| **Features & DX** | Replay `0.5×`/`2×` sans pitch-shift, mixeur `bgm.html`, édition DAW (Qtractor/MuseScore) et bascule à chaud `ORCHESTRAL ↔ SYNTH` | Coexistence des 2 moteurs dans `SoundEngine.js` (`+~115 LOC`), `FluidR3_GM.sf2` requis uniquement offline pour `task bgm:soundbank:pack` |
