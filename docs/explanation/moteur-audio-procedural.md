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
    TRK["16 Pistes MIDI BGM (GainNode -> StereoPanner)"]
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

- **Optimisation mobile (`_initMobileGraph`)** : désactivation du `ConvolverNode` (`sfxReverbMix: 0`), suppression des `WaveShaper` superflus et simplification turbine. `[état: actuel]` `latencyHint: 'interactive'` appliqué uniformément depuis A1/C2 (`-210 ms` de latence sans surcoût CPU mesuré par rapport au `[état: cible historique]` `'playback'`).

## 2. Synthèse Spectrale (`PeriodicWave`) & Modélisation Physique

- **6 tables de Fourier à 24 harmoniques (`_buildPeriodicWaves`)** : `violin` (mouvement d'archet Helmholtz $1/n$), `viola`, `trumpet` (bosse formantique H3–H7), `bass` (FM/analog), `plasma` et `turbine`.
- **Formants persistants & vibrato (`_connectTrackFormant`)** : chaque piste orchestrale porte un filtre `peaking` permanent (`295 Hz` Violon 1, `235 Hz` Alto, `1380 Hz` Trompette), évitant d'allouer un `BiquadFilterNode` par note.
- **Percussions pré-calculées (`_buildNoiseAndPercussionBuffers`)** : caisse claire 4 couches (`snareMainBuf` `145 ms`, `snareGhostBuf` `95 ms`) réduite à 2 nœuds/coup ; timbales via modes de Bessel (`1.00 : 1.504 : 1.984`).
- **Spatialisation 3D & Pinna Shadowing (`_createSpatialSink`)** : loi inverse-carré douce, absorption haute fréquence ISO (`18 kHz → 1.7 kHz`), ombrage auriculaire selon `panX`, et réflexions précoces (`11, 19, 29, 43 ms`).

## 3. Hygiène du Graphe & Ordonnanceur MIDI

- **`bindEndedDisconnect`** : chaque voix éphémère (`~350 nœuds/s` en combat) se déconnecte immédiatement à `onended`, réduisant `AudioDestination::Render` de `432.96 ms → 106.87 ms` (`-75.3 %`) et `0.00 ms` une fois suspendu (`ctx.suspend()`).
- **Anti-avalanche au dégel** : dans `_updateMidiScore` (lookahead `120 ms`), si une pause dépasse `0.25 s` (Mode Photo, changement d'onglet), `loopStart` est décalé sans rejouer en rafale les notes manquées.
- **Sidechain isolé** : `_duckMix()` agit uniquement sur `bgmDuckGain`, jamais sur le réglage utilisateur `bgmGain`.

## 4. Façade centralisée (`AudioEngine`)

[src/audio/AudioEngine.js](../../src/audio/AudioEngine.js) (`createAudioEngine`) encapsule `SoundEngine` afin qu'aucun module `gameplay/`, `ui/`, `input/` ou `app/` n'accède directement au graphe WebAudio :

- **`processOutboxEvent(slot)`** : table de routage unique traduisant les événements `SIM_EVENT.AUDIO_*` consommés par [src/app/outboxConsumer.js](../../src/app/outboxConsumer.js).
- **API unifiée** : expose `init`, `syncSettings`, `playUiClick`, `playBarrelRoll`, `duckForComms`, `playCommsChirp`, `playVoiceBleep`, `silenceEngine`, `toggleBgm`, `toggleMute` et `getStats`.
- **Frontière ESLint** : `src/audio/**` interdit tout import vers `physics`, `graphics`, `gameplay`, `entities`, `ui` ou `app`.
