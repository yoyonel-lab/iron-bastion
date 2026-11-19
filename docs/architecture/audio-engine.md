# Moteur Audio Procédural (`SoundEngine`)

Le module [src/audio/SoundEngine.js](../../src/audio/SoundEngine.js) synthétise en temps réel **100 % de la bande-son et des bruitages** via l'API Web Audio native, sans aucun fichier audio externe.

## Scène Acoustique 3D Interactive (Three.js + WebAudio Temps Réel)

Auditionnez directement les **6 instruments orchestraux (`PeriodicWave` & modélisation physique)** et les **5 effets sonores spatialisés 3D** tout en visualisant en WebGL2 :
- Le trajet acoustique direct (cyan) et les **4 premières réflexions pariétales** (`11 ms, 19 ms, 29 ms, 43 ms`, ambre) vers l'Arwing auditeur.
- Le filtrage passe-bas combinant **l'absorption atmosphérique ISO** et **l'ombrage du pavillon auriculaire (*Pinna Shadowing*)** selon l'azimut et la distance.
- Les **24 piliers spectraux FFT** réagissant en temps réel à la sortie `AnalyserNode` du bus `master`.

<ThreeAudioStage :height="430" />

---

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

### Optimisations spécifiques `MOBILE` (`_initMobileGraph`)
Sur cible mobile (`preset === 'MOBILE'`) — `[état: actuel]` `latencyHint: 'interactive'` unifié depuis Phase A1 *(remplace `[état: cible]` historique `'playback'` qui ajoutait +185–210 ms de latence sans gain CPU)* :
- **Court-circuitage DSP lourd** : pas de `ConvolverNode` stéréo (`sfxReverbMix: 0`), pas de `WaveShaper` sur les bus SFX/Sub, oscillateur turbine unique (`PeriodicWave` turbine + `lowpass`), et buffers pré-calculés (`1.0 s`).
- **Ondes spectrales & percussions physiques à coût nul** : les tables `PeriodicWave` 24 harmoniques, les formants de caisse par piste et les buffers de caisse claire multi-couches (`snareMainBuf` / `snareGhostBuf`) s'exécutent nativement en C++ dans le thread WebAudio sans surcoût CPU sur ARM.

---

## 2. Synthèse Spectrale (`PeriodicWave`), Modélisation Physique & Spatialisation 3D

Pour obtenir un timbre orchestral et sci-fi réaliste, subtil et fin tout en réduisant le nombre de nœuds actifs par voix :

1. **Synthèse Additive Spectrale (`_buildPeriodicWaves`)** :
   Au démarrage, 6 tables de Fourier à 24 harmoniques (`PeriodicWave`) sont synthétisées :
   - **`violin`** : spectre de mouvement d'archet de Helmholtz ($1/n$ avec creux de chevalet sur le 5e partiel et brillance boisée sur les partiels 3, 6 et 7).
   - **`viola`** : résonance chaude de caisse sur les partiels 2–4 (cordes Do/Sol) et atténuation douce au-dessus du 8e partiel.
   - **`trumpet`** : bosse formantique de pavillon de cuivre sur les harmoniques 3 à 7 (`Trumpet in C`), couplée à une ouverture dynamique du filtre passe-bas et un léger scoop d'attaque de lèvres.
   - **`bass`** : spectre hybride FM/analogique riche sur les harmoniques 1, 2, 3 et 5 pour percer le mix sans saturer le bas-médium.
   - **`plasma` & `turbine`** : spectres dédiés aux canons plasma jumeaux et aux aubes de compresseur du G-Diffuser.
2. **Formants de Caisse Persistants & Vibrato Expressif (`_connectTrackFormant` & `_createSustainedVibrato`)** :
   - Chaque bus de piste de cordes ou trompette intègre un `BiquadFilterNode` (`peaking`) permanent simulant la résonance acoustique du corps de l'instrument (`295 Hz` Violon 1, `235 Hz` Alto, `1 380 Hz` pavillon de Trompette en Ut) — **zéro filtre supplémentaire par note**.
   - Les notes lyriques soutenues (`durSec > 0.28 s` sur Desktop) activent un vibrato progressif (`5.65 Hz`) auto-destructeur (`bindEndedDisconnect`) qui libère intégralement son sous-graphe à l'extinction.
   - Désaccordage d'ensemble resserré à `±3.3 cents` (`±0.19 %`) pour un fondu de section d'orchestre naturel sans battement synthétique.
3. **Percussions par Modélisation Physique Pré-Calculée (`_buildNoiseAndPercussionBuffers`)** :
   - **Caisse claire orchestrale (`snareMainBuf` `145 ms` / `snareGhostBuf` `95 ms`)** : pré-calculée en 4 couches (impact d'olive en bois + modes propres de membranes couplées à `184 Hz` et `290 Hz` avec glissando de tension + timbre de ressorts métalliques bi-bande + saturation `tanh`). Réduit le coût temps réel de **5 nœuds/coup à 2 nœuds/coup** (`AudioBufferSourceNode -> GainNode`) avec micro-humanisation du `playbackRate` (`1 753` coups sur la BGM Boss).
   - **Timbales symphoniques (`_scheduleMidiTimpani`)** : synthèse inharmonique suivant les racines des fonctions de Bessel d'une membrane circulaire bafflée (`1.00 : 1.504 : 1.984`) avec enveloppe de tension de peau (`+7.5 % -> 0 %` en `42 ms`) et attaque de mailloche en feutre.
   - **Débris & Crépitements (`crackleBuffer`)** : couche d'éclats métalliques et d'arcs plasma haute densité injectée sur les explosions moyennes/boss, le rayon laser de boss et la Nova Bomb (`_playCrackleLayer`).
4. **Spatialisation Psychoacoustique 3D (`_createSpatialSink` & `_initDesktopReverbAndDelay`)** :
   - **Loi de distance hybride** : plateau champ proche + atténuation inverse-carré douce (`1 / (1 + 0.55 d + 1.35 d²)`).
   - **Absorption atmosphérique ISO + Ombrage de pavillon auriculaire (Pinna Shadowing)** : filtre passe-bas par voix combinant l'absorption haute fréquence de l'air selon la distance (`18 kHz -> 1.7 kHz`) et l'atténuation latérale du pavillon d'oreille aux angles extrêmes (`1 - |panX| * 0.22`).
   - **Envoi de réverbération et slapback proportionnel à la distance** : le ratio wet/dry augmente avec l'éloignement de la source (`distNorm`), soutenu par des **premières réflexions** (`11 ms, 19 ms, 29 ms, 43 ms`) gravées dans la réponse impulsionnelle stéréo du `ConvolverNode`.

---

## 3. Hygiène du Graphe & Prévention des Fuites WebAudio

Pour éviter l'accumulation de nœuds zombies sur les entrées de `sfxGain`, `bgmDuckGain`, `subGain` et `commsGain` (~350 nœuds/s en combat intense), `SoundEngine` applique 4 invariants stricts :

1. **Déconnexion automatique à l'extinction (`bindEndedDisconnect`)** :
   Chaque voix éphémère (`OscillatorNode` ou `AudioBufferSourceNode`) attache un handler `onended` qui appelle immédiatement `.disconnect()` sur le nœud feuille connecté au bus persistant (`pan`, `g`, `sg`, `wet`).
   - Résultat mesuré sur trace Chrome (`1.5 s`, `task perf:mobile`) : **`webaudio:AudioDestination::Render` réduit de `432.96 ms` à `106.87 ms` (-75.3 %)** en jeu actif, et **`0.00 ms`** lorsque coupé (`ctx.suspend()`).
2. **Bus persistants par piste BGM (`_initAllTrackBuses` / `_initTrackBusesForState`)** :
   Chacune des **6 partitions MIDI distinctes** possède ses bus permanents (`GainNode -> Formant Peaking -> StereoPannerNode`), sans aucune allocation de filtre ou de panner par note :
   - **Sector 01 — Corridor (`PHASE1_BGM_SCORE`)** : *Star Fox — Asteroids* (`162 BPM`, `PPQ 256`, `9 pistes`, `3 398 notes`, [src/audio/phase1BgmData.js](../../src/audio/phase1BgmData.js)).
   - **Sector 01 — Boss *Iron Bastion* (`BOSS_BGM_SCORE`)** : *Star Fox 2 — Battleship* (`160 BPM`, `PPQ 192`, `7 pistes`, `2 650 notes`, [src/audio/bossBgmData.js](../../src/audio/bossBgmData.js)).
   - **Sector 02 — Corridor *Red Canyon* (`LEVEL2_BGM_SCORE`)** : *Star Fox — Titania* (`128 BPM`, `PPQ 120`, `8 pistes`, `4 113 notes`, [src/audio/level2BgmData.js](../../src/audio/level2BgmData.js)).
   - **Sector 02 — Boss *Canyon Goliath* (`BOSS2_BGM_SCORE`)** : *Star Fox — Titania Boss* (`88 BPM`, `PPQ 120`, `7 pistes`, `3 634 notes`, [src/audio/level2BgmData.js](../../src/audio/level2BgmData.js)).
   - **Sector 03 — Corridor *Guiana Amazon* (`LEVEL3_BGM_SCORE`)** : *Guiana Canopy* (`116 BPM`, `PPQ 120`, `7 pistes`, [src/audio/level3BgmData.js](../../src/audio/level3BgmData.js)).
   - **Sector 03 — Boss *Mecha-Boa* (`BOSS3_BGM_SCORE`)** : *Mecha-Boa Constrictor* (`152 BPM`, `PPQ 120`, `7 pistes`, [src/audio/level3BgmData.js](../../src/audio/level3BgmData.js)).
3. **Isolation du Sidechain Ducking (`bgmDuckGain`)** :
   `_duckMix()` pilote uniquement `bgmDuckGain.gain` (avec `cancelScheduledValues(t)` préalable), sans jamais toucher à `bgmGain.gain` qui reste exclusivement contrôlé par `applyVolumes()` et le bouton `BGM: ON/OFF` (`KeyN`).
4. **Filtrage d'état `setThrust` & `silenceEngine()`** :
   `setThrust(boostAmt, paused)` ne reprogramme les 8 `AudioParam`s du moteur que lorsque la poussée ou l'état de ducking varie (`_isThrustUnchanged`), après `cancelScheduledValues(t)`. `silenceEngine()` coupe proprement la turbine lors du passage en Mode Photo (`P`), en fin de mission, ou lorsque l'onglet passe en arrière-plan (`visibilitychange`).

---

## 4. Ordonnanceur MIDI Résilient aux Pauses (`_updateMidiScore`)

- **Fenêtre de lookahead** : `120 ms` (`now + 0.12`).
- **Protection anti-avalanche au retour de pause** : si `now - st.lastTickTime > 0.25 s` (retour de Mode Photo, changement d'onglet, ou transition de phase), `st.loopStart` est décalé de la durée de la pause (`st.loopStart += now - st.lastTickTime`) et toute note antérieure à `now - 0.05 s` est ignorée.
- **Budget de polyphonie** :
  - **SFX** : borné par `settings.audioMaxVoices` (`32` par défaut, `16` sur `MOBILE`), avec priorité `critical = true` pour les alertes, Nova Bomb, rayons de boss et fanfares.
  - **BGM** : borné à `30` voix simultanées sur Desktop (`16` sur `MOBILE`).

---

## 5. Studio d'Audition Standalone (`bgm.html`)

La tâche `Taskfile` dédiée permet d'auditionner et mixer les partitions BGM et l'égaliseur 3 bandes hors jeu :

```sh
task bgm
```

Fonctionnalités de `bgm.html` :
- Bascule temps réel entre les **6 partitions BGM** : **Sector 01: Asteroids (162 BPM)**, **Boss 01: Battleship (160 BPM)**, **Sector 02: Titania Canyon (128 BPM)**, **Boss 02: Titania Goliath (88 BPM)**, **Sector 03: Guiana Amazon (116 BPM)** et **Boss 03: Mecha-Boa (152 BPM)**.
- Réglages Master, BGM, Sub-Bass Punch, Space Reverb, Stereo Delay et **EQ 3 bandes** (`Low 120Hz`, `Mid 1.2kHz`, `High 4.8kHz` en `dB`).
- Console multipiste par instrument (**Mute**, **Gain `0..200%`**, **Pan `L/R`**).
