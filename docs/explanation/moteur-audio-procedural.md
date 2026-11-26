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
  - **Tampon adaptatif `latencyHint`** : `'playback'` (`~21.3 ms` / `1024` frames) appliqué dès `preset === 'MOBILE'` ou pointeur tactile (`isCoarsePointer`), tandis que le desktop conserve `'interactive'` (`5.33 ms`). Sur **Redmi Note 13 Pro+ 5G** (`bt_a2dp`, `48 kHz`), `'interactive'` engendrait `149` dépassements de deadline (`> 5.33 ms` sur `22/30` cellules, jusqu'à `17.29 ms`) provoquant des crépitements ; `'playback'` offre `4×` de marge sans impact perceptible face à la latence Bluetooth (`168–189 ms`) et ramène les underruns à **`0 / 30`**.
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
- **SFX Impacts Eau (`playWaterSplash`)** : éclaboussure hydro-acoustique 3 couches spatialisée (`AUDIO_WATER_SPLASH`, throttling `80 ms` anti-saturation sous pluie de débris) combinant cavité sub-basse (`96 → 42 Hz`), claque de surface transitoire (`1850 Hz`) et gerbe de bruit rose passe-bande balayée (`1450 → 260 Hz`) respectant `audioMaxVoices` et `bindEndedDisconnect` *(architecture complète dans [Eau, Sillages & Éclaboussures](./hydrodynamique-eau-sillages-splashes.md))*.

## 3. Hygiène du Graphe & Ordonnanceur MIDI

- **`bindEndedDisconnect`** : chaque voix éphémère (`~350 nœuds/s` en combat) se déconnecte immédiatement à `onended`, réduisant `AudioDestination::Render` de `432.96 ms → 106.87 ms` (`-75.3 %`) et `0.00 ms` une fois suspendu (`ctx.suspend()`).
- **Anti-avalanche au dégel** : dans `_updateMidiScore` (lookahead `120 ms`), si une pause dépasse `0.25 s` (Mode Photo, changement d'onglet), `loopStart` est décalé sans rejouer en rafale les notes manquées.
- **Sidechain isolé** : `_duckMix()` agit uniquement sur `bgmDuckGain`, jamais sur le réglage utilisateur `bgmGain`.

## 4. Façade centralisée (`AudioEngine`)

[src/audio/AudioEngine.js](../../src/audio/AudioEngine.js) (`createAudioEngine`) encapsule `SoundEngine` afin qu'aucun module `gameplay/`, `ui/`, `input/` ou `app/` n'accède directement au graphe WebAudio :

- **`processOutboxEvent(slot)`** : table de routage unique traduisant les événements `SIM_EVENT.AUDIO_*` consommés par [src/app/outboxConsumer.js](../../src/app/outboxConsumer.js).
- **API unifiée** : expose `init`, `prewarmBuffers`, `ensureLevel2Scores`, `syncSettings`, `playUiClick`, `playBarrelRoll`, `duckForComms`, `playCommsChirp`, `playVoiceBleep`, `silenceEngine`, `toggleBgm`, `toggleMute`, `getStats` et `dispose`.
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

| Métrique (Redmi `23090RA98G`, 30 cellules) | Lot 3 (`7bface9`) | Audio Hardening | Delta |
| :--- | :---: | :---: | :--- |
| **`AudioContext` `running`** | `30 / 30` | **`30 / 30`** | `0` régression |
| **`audioDropped` cumulé (30 cellules)** | `28` | **`10`** | **`-64.3 %`** |
| **Latence audio moyenne (`base + output`)** | `406.9 ms` | `412.7 ms` | iso (`+5.8 ms`) |
| **Trace `webaudioRenderMs/s` (`2.500 s`)** | `519.7 ms/s` | `536.6 ms/s` | iso (`+3.2 %`) |
| **Trace `gpuWebGLMs/s` / `animationFrameMs/s`** | `508.0` / `506.8` | **`484.2`** / **`483.0`** | **`-4.7 %`** |
| **FPS `MOBILE` (6 stages)** | `109.3–119.1` | `106.0–118.8` *(S1 `116.9`)* | iso |
| **RSS Brave fin de campagne** | `381.9 MB` | **`378.6 MB`** | `-3.3 MB` |

> [!NOTE]
> **Pourquoi `~410 ms` de latence mesurée sur haut-parleur Android ?**
> La décomposition mesurée (`Aud 413 ms = 21.3 ms baseLatency + 392 ms outputLatency`) montre que `latencyHint: 'playback'` sur Android bascule `AudioTrack` hors du chemin rapide (`fast track` `~40–90 ms`) vers le chemin **deep-buffer média** (`AUDIO_OUTPUT_FLAG_DEEP_BUFFER`, `~380–420 ms` de tampon OS, même sans Bluetooth). Ce choix avait supprimé `149` underruns sur l'ancien graphe pré-C2 ; une étude A/B dédiée `'balanced'` / `latencyHint` numérique sur Redmi permettra d'arbitrer si un chemin basse latence tient désormais `0` underrun avec le graphe allégé.
