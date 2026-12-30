# Audit & Architecture Prouvable : Modes Applicatifs, Replays & FSM de Session

Cette page documente **de manière factuelle et sans vernis** :

1. La progression complète des **Suites Replay** exécutées sur la branche `spike/replay-ground-truth` (Phase 0 → Suites 1, 3, 2A, 4 et durcissement `AppSessionFSM`) et leur ancrage dans les 4 quadrants Diátaxis.
2. Le **post-mortem de l'ancienne orchestration** (6 machines concurrentes, `15 600` états implicites, 5 deadlocks / écrans figés identifiés en test réel).
3. L'**architecture implémentée et prouvée par model-checking BFS** (`src/core/sessionFsm.js` + `src/app/replaySession.js`, vérifiée en CI par `tests/session_fsm.test.mjs` et `tests/session_deadlocks.test.mjs`).

---

## 1. Synthèse des Suites Replay Réalisées (Diátaxis)

Le chantier Replay a été construit en 5 étapes incrémentales documentées à travers les 4 quadrants Diátaxis ([ADR-0011](../adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md), [Contrôles & Lecteur](../how-to/controles-et-entrees.md), [Commandes Taskfile](../reference/commandes-taskfile.md), [Replays 100 % Humains & Cloud](./replays-100-humains.md)) :

| Étape                                             | Portée livrée                                                                                                                                                                                                                                                                                                                                                                                                     | Preuve empirique obtenue                                                                                                                                                                                                      | Modules clés                                                                                                                                                                                                                                |
| :------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 0 (T0)**                                  | Faisabilité Option A : log d'entrées `60 Hz` + PRNG `Mulberry32` isolé                                                                                                                                                                                                                                                                                                                                            | `100 %` parité bit-à-bit sur `15 288` ticks (`sector1..3`, `campaign`)                                                                                                                                                        | `src/core/rng.js`, `src/core/replay.js`, `src/app/replayController.js`                                                                                                                                                                      |
| **Suite 1 (T1 + T4)**                             | Enregistrement humain live, file tick-boundary (`quantize-on-ingest`), format binaire compact `IBR2+gzip` + auto-save `localStorage` (`?replay=last`)                                                                                                                                                                                                                                                             | `0` divergence live → reload (`112/112` humain, `15 288/15 288` campagne, `113/113` cross-CPU Redmi ARM64 ↔ Desktop x86_64), `17.44 Ko` gzip (`16.7×` plus compact)                                                           | `src/core/tickInputQueue.js`, `src/core/replayFormat.js`, `src/app/replayRecorder.js`, `src/app/loop.js`                                                                                                                                    |
| **Suite 3 (T3)**                                  | Synchro WebAudio MIDI sur `simTime` (`0.5×`/`1×`/`2×` audibles sans altérer la hauteur, `4×` & seek `FF-MUTE`, préchargement S2 `ensureLevel2Scores`)                                                                                                                                                                                                                                                             | `11/11` checks PASS Desktop Vulkan + Redmi Brave 120 Hz ISO `HIGH` (`Δ ≤ 18 ms`, `0` voix/drop en pause/`4×`)                                                                                                                 | `src/audio/SoundEngine.js`, `src/audio/AudioEngine.js`, `src/ui/replayBar.js`                                                                                                                                                               |
| **Suite 2A (T2)**                                 | Mini-checkpoints binaires frontières de secteur (`192 o < 200 o`), seek silencieux chunké avant/arrière (`seekToTick` / `seekToSector`), correctif `b.coreFireTimer` dans `initBossCombatState`                                                                                                                                                                                                                   | `0` diff bit-à-bit vs lecture linéaire sur `15 288` ticks ; seek arrière S3 `14000 → 9000` accéléré `16.1×` PC / `12.1×` Redmi (`S3 → S2` `301×–306×`), dérive audio post-seek `≤ 7 ms`                                       | `src/core/sectorCheckpoint.js`, `src/gameplay/sectorCheckpointRuntime.js`, `src/app/replaySeek.js`                                                                                                                                          |
| **Suite 4 (Livrée)**                              | Accès menus produit (`#start-screen` & `#end-screen`), lecteur style VLC icônes SVG en chunk lazy `replayBar-*.js` (`4.3 KiB` brotli), validation bundle prod Rolldown `dist/`                                                                                                                                                                                                                                    | `task replay:verify:prod` `7/7 PASS` Desktop + Redmi (`0` requête boot ajoutée), `task probe:ui` WCAG PASS                                                                                                                    | `src/ui/replayBar.js`, `src/ui/replayFileIo.js`, `src/ui/startScreen.js`, `src/ui/endScreen.js`, `src/ui/uiShell.js`, `src/app/appController.js`, `src/main.js`                                                                             |
| **Durcissement Session (`AppSessionFSM`)**        | FSM de session 9 états mutuellement exclusifs, adaptateur unifié JSON/IBR2 (`replaySession.js`), résolution des 5 deadlocks (voile Photo, `replay_done` + Play, teardown Photo/Pause/Visuels, empilement `z-index: 29` < Pause `30`, `retrySector` post-replay), model-checker BFS CI                                                                                                                             | BFS exhaustif `< 5 ms` (`100 %` atteignabilité, sûreté, vivacité `≤ 2` sauts vers `TITLE_IDLE`, `0` deadlock), `0` écriture directe hors `src/core/sessionFsm.js`, 6/6 checks WebGL2 live + PNG inspectés                     | `src/core/sessionFsm.js`, `src/app/replaySession.js`, `src/gameplay/photoMode.js`, `src/ui/pauseMenu.js`, `src/ui/replayBar.js`, `src/ui/sectorBanner.js`, `src/app/appController.js`, `src/app/outboxConsumer.js`, `src/app/replaySeek.js` |
| **Replay Player Lots 1–3 (`#300`–`#302`)**        | Deck 1 ligne + Popover `⚙` hybride (Qualité 5 presets + `All Settings…`), Mode Photo Universel (`13` configs BFS, Focale `18–120 mm`, Roll `±45°`, step `±1f`), Cycle Cinéma 3 états `[H]` + Auto-Hide `3 s`, Marqueurs timeline hybrides 0-latence (`src/core/replayMarkers.js` 100 % lazy), Boucle `A↔B` & `Loop` fin, Outils joueur `F5`/`F2` sans `?debug=1`                                                  | `0 ULP` IBR2, `0 B` ajoutés au boot statique par `replayMarkers.js` (`main = 926.5 KB ≤ 928 KB`), preuve live Desktop `1920×1080` Vulkan + Mobile tactile `915×412` + `task verify` vert                                      | `src/core/replayMarkers.js`, `src/app/replaySession.js`, `src/ui/replayBar.js`, `src/ui/replayBarControls.js`, `src/ui/replaySettingsMenu.js`, `src/ui/analysisOverlay.js`                                                                  |
| **Audit Déterminisme & Media Player (`v0.55.1`)** | Ancre immuable `basePos` sur chaque slot décor (`deferSectors=true` S2/S3), reset `baseRootX/Y` boss avant chaque tranche `rAF` (`onBeforeSlice`), `state.checkpoint` mis à jour sur `setupSectorScene`, mode **Media Player pur** en fin de replay (`#end-screen` inhibé, `#hud` préservé, réveil auto `Pure Cinema`), déverrouillage `-1f` depuis `REPLAY_ENDED`, `Escape` annule un seek en vol (`cancelSeek`) | `0` dérive décor S3 (`ΔZ = 0 m` après défaite Boss S3 + rewind sous `deferSectors=true`), `0 ULP` sur yield `rAF` pendant `BOSS_REVEAL`, `0` deadlock `-1f → Play`, upgrade Cloud `GAME_OVER → run prolongé` (`RETRY_SECTOR`) | `src/entities/loft.js`, `src/gameplay/sector.js`, `src/gameplay/missionDirector.js`, `src/app/replaySeek.js`, `src/app/replayRecorder.js`, `src/app/replaySession.js`, `src/app/outboxConsumer.js`, `src/ui/replayBar.js`                   |

---

## 2. Audit Factuel de l'Architecture Actuelle (Ce qui Tient vs Ce qui est Bancal)

### 2.1 Ce qui EST propre et formellement vérifié

- **Le noyau déterministe de simulation** (`src/core/rng.js`, `src/core/tickInputQueue.js`, `src/core/replayFormat.js`, `src/core/sectorCheckpoint.js`, `src/gameplay/physics.js`) : fonction déterministe `S(t+1) = F(S(t), I(t), RNG(t))`, isolée du DOM et vérifiée bit-à-bit.
- **La FSM de Mission** ([`src/core/gameFsm.js`](../../src/core/gameFsm.js), voir [Machine à États (FSM SSOT)](./machine-a-etats-fsm.md)) : `13` états finis avec table `TRANSITIONS` et `STATE_SPEC` déclarative.
  - **Limite héritée** : `PAUSED_PHOTO` a été inséré dans cette FSM de mission alors que c'est un mode caméra/UI, tandis que **Pause**, **Replay**, **Seek** et **Attract-Mode** vivent en dehors.

### 2.2 Ce qui N'EST PAS régi par une FSM (Couche Modes & Session)

Il n'existe **aucune FSM globale de session/modes applicatifs**. À la place, **6 machines locales et drapeaux booléens globaux** se partagent `state` et le DOM sans arbitre unique :

| Composant                     | État privé / drapeaux mutés                                                                                   | Effet de bord / ownership                                              |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------- |
| `src/core/gameFsm.js`         | `state.fsm.current` (13 états dont `PAUSED_PHOTO`)                                                            | Cycle mission + `simFrozen`                                            |
| `src/app/replayController.js` | `active`, `attract`, `loopReplay`, `seeker.isSeeking()`                                                       | Replay JSON v1 + Attract-Mode (`beforePhysicsStep`)                    |
| `src/app/replayRecorder.js`   | `mode` (`idle\|record\|record_done\|replay\|replay_done`), `seeker.isSeeking()`, **`state.debugClockPaused`** | Capture live + Replay `IBR2` (`tickInputHandler` / `afterPhysicsTick`) |
| `src/ui/pauseMenu.js`         | `open`, `mode` (`pause\|settings`), **`state.userPaused`**, `body.game-paused`                                | Modal Pause/Réglages (`z-index: 30`)                                   |
| `src/ui/replayBar.js`         | **`state.userPaused`**, `state.debugSpeedMul`, lit `state.debugClockPaused`, `body.replay-deck-open`          | Lecteur transport VLC (`z-index: 920`)                                 |
| `src/gameplay/photoMode.js`   | `PAUSED_PHOTO`, `orbitControls.enabled`, `body.photo-mode`                                                    | Caméra libre + `#photo-banner` + `#touch-photo-bar`                    |
| `src/main.js`                 | `replayBarRef`, monkey-patch `sim.startMission` / `sim.retrySector`, adaptateur `kind = 'json' \| 'ibr2'`     | Colle impérative entre les 6 composants                                |

```mermaid
flowchart TD
  subgraph IMPLICIT["6 machines concurrentes sans arbitre unique"]
    FSM["MissionFSM (13 etats + PAUSED_PHOTO)"]
    RC["replayController (JSON v1 + attract)"]
    RR["replayRecorder (record / replay / replay_done)"]
    PM["pauseMenu (open + userPaused)"]
    RB["replayBar (userPaused + debugSpeedMul)"]
    PH["photoMode (PAUSED_PHOTO + orbitControls)"]
  end

  subgraph SHARED["Drapeaux globaux et DOM mutes en concurrence"]
    FLAGS["state.userPaused / state.debugClockPaused / state.attractMode"]
    LOOP["loop.js: isSimFrozen() = OR de 4 sources"]
    FX["#transition-veil / desaturate / exposurePulse / #end-screen / #pause-screen"]
  end

  FSM --> LOOP
  RC --> FLAGS
  RR --> FLAGS
  PM --> FLAGS
  RB --> FLAGS
  PH --> FSM
  FLAGS --> LOOP
  PM --> FX
  PH --> FX
  RB --> FX
```

### 2.3 Pourquoi c'est mathématiquement improuvable en l'état

1. **Explosion combinatoire non contrainte** :
   - Sur les 8 axes cœur : `13 (fsm) × 2 (attract) × 2 (replay.active) × 5 (recorder.mode) × 2 (seeking) × 2 (userPaused) × 2 (debugClockPaused) × 3 (pauseMenu)` = **`6 240` états implicites**.
   - Sur le périmètre complet UI + double moteur (12 axes incluant deck VLC, voile, écran de fin, vitesse et double seeker) : **`199 680` combinaisons implicites**. Seules quelques dizaines de combinaisons sont légitimes ; le reste constitue des états zombies atteignables dès qu'un joueur combine plusieurs modes.
2. **Propriété partagée sur les verrous d'horloge** :
   - `state.userPaused` est écrit par `pauseMenu`, `replayBar` et `appController`.
   - `state.debugClockPaused` est écrit par `debugClock` (`F6`), `replayRecorder` (`replay_done`) et `replaySeek`.
   - `loop.js:isSimFrozen()` fait un `OR` de 4 drapeaux indépendants : si l'un reste à `true`, la simulation reste gelée même quand l'UI bascule un autre drapeau.
3. **Effets visuels impératifs non dérivés de l'état** :
   - Aucun invariant d'entrée/sortie ne garantit que revenir à `TITLE` remet à zéro `gfx.desaturate`, `gfx.exposurePulse`, `#transition-veil`, `#damage-vignette`, `orbitControls`, `#pause-screen` et `#replay-playback-bar`.
4. **Double moteur de replay en doublon** :
   - `replayController` (JSON v1 ST4D / attract) et `replayRecorder` (`IBR2` live/playback) dupliquent `checkpoints`, `seeker` et `onCutSeeked`, collés par des branchements `kind === 'ibr2' ? ... : ...` dans `src/main.js`.

### 2.4 Catalogue des 5 deadlocks / écrans figés identifiés en test humain

|   #   | Combinaison réelle                                                                                                           | Symptôme observé                                                       | Cause racine exacte                                                                                                                                                 |
| :---: | :--------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1** | Mode Photo (`P` / `SHARE` / `Touchpad`) à `00:00` (`STAGE_INTRO`) ou warp                                                    | Écran figé assombri / voile gris sur tout le HUD et le bouton `RESUME` | `#transition-veil` (`z-index: 15`) passe au-dessus de `#hud` (`10`) et reste figé à son opacité de fondu en `PAUSED_PHOTO`                                          |
| **2** | Fin d'un replay court (`replay_done`) → clic `▶ Play` sur le lecteur VLC                                                     | Simulation 100 % figée, bouton `▶` inopérant                           | `replayRecorder` pose `debugClockPaused = true` tandis que `userPaused = false` ; `replayBar` bascule `userPaused` sans jamais lever `debugClockPaused` ni relancer |
| **3** | Mode Photo actif → Stop `■` / Seek / Restart / Nouvelle mission                                                              | Caméra bloquée, `#photo-banner` et `orbitControls` coincés             | `returnToMissionSelect()` et `startMission()` forcent `state.fsm` sans quitter `PAUSED_PHOTO`                                                                       |
| **4** | Quitter vers le titre pendant mort (`DYING_*`), warp ou Pause                                                                | Écran désaturé gris permanent ou modal bloquant                        | `returnToMissionSelect()` ne réinitialise ni `gfx.desaturate`, ni `gfx.exposurePulse`, ni `#transition-veil`, ni `pauseMenu.closeModal()`                           |
| **5** | Pause (`ESC`/`OPTIONS`) pendant replay + clic lecteur VLC (`z-index: 920`) ou `RETRY SECTOR` depuis écran de fin d'un replay | Superposition Pause/Deck ou retry bloqué en mode replay                | `#replay-playback-bar` (`920`) perce `#pause-screen` (`30`) ; `sim.retrySector` ne démonte pas le replay actif                                                      |

---

## 3. Architecture Prouvable Implémentée (`AppSessionFSM` + Model-Checking)

Au lieu d'empiler des patchs sur les `6 240` (périmètre 8 axes) / `199 680` (périmètre 12 axes) états implicites, la couche modes est désormais gouvernée par construction via [`src/core/sessionFsm.js`](../../src/core/sessionFsm.js) (**9 états de session / 13 configurations étendues atteignables** sur 108 théoriques, incluant `PHOTO_INSPECT | REPLAY_ENDED`, prouvées fermées par BFS) et l'adaptateur unifié [`src/app/replaySession.js`](../../src/app/replaySession.js) :

### 3.1 Séparation stricte en 2 FSM orthogonales (SSOT)

1. **`MissionFSM` (`src/core/gameFsm.js`)** — _domaine simulation pur_ :
   - Gouverne le cycle de mission (`TITLE`, `STAGE_INTRO`, `CORRIDOR_PLAY`, `BOSS_*`, `STAGE_WARP`, `DYING_*`, `GAME_OVER`, `VICTORY`), avec `PAUSED_PHOTO` débloqué depuis **tous les 11 états gameplay** (hors `TITLE`) en préservant `returnState`, `returnStateTime` (`0 ULP` IBR2 sur transitions minutées) et `shipDestroyed` (`DYING_DETONATE` / `GAME_OVER`), sans polluer ni déborder le ledger de progression (`transitionContract.js` ignore `PAUSE_PHOTO`/`RESUME_PHOTO`).
2. **`AppSessionFSM` (`src/core/sessionFsm.js`)** — _module pur `src/core/`, zéro DOM, zéro Three.js_ :
   - **9 états mutuellement exclusifs** régissant l'intégralité de l'application :
     - `TITLE_IDLE`
     - `TITLE_ATTRACT`
     - `LIVE_PLAY` _(capture automatique active)_
     - `LIVE_PAUSED`
     - `REPLAY_PLAY` _(moteur unifié JSON / IBR2)_
     - `REPLAY_PAUSED`
     - `REPLAY_ENDED` _(état explicite de fin de bande — `PLAY` transite atomiquement vers `REPLAY_PLAY` depuis tick `0` ; autorise `ENTER_PHOTO` et `PAUSE`)_
     - `REPLAY_SEEKING` _(verrouille Pause, `SETTINGS_TOGGLE`, Photo et inputs combat par table ; transmet `preservePhotoCamera` lors du step `-1f` en Mode Photo afin que `sessionFsm.onExit` conserve l'overlay Photo actif sans clignotement)_
     - `PHOTO_INSPECT` _(stocke `returnSession ∈ {LIVE_PLAY, REPLAY_PLAY, REPLAY_PAUSED, REPLAY_ENDED}` ; interdit depuis `TITLE_*` et `REPLAY_SEEKING`)_

```mermaid
stateDiagram-v2
    [*] --> TITLE_IDLE
    TITLE_IDLE --> TITLE_ATTRACT : "START_ATTRACT"
    TITLE_ATTRACT --> TITLE_IDLE : "STOP_ATTRACT"

    TITLE_IDLE --> LIVE_PLAY : "LAUNCH_MISSION"
    TITLE_ATTRACT --> LIVE_PLAY : "LAUNCH_MISSION"
    TITLE_IDLE --> REPLAY_PLAY : "START_REPLAY"
    TITLE_ATTRACT --> REPLAY_PLAY : "START_REPLAY"

    LIVE_PLAY --> LIVE_PAUSED : "PAUSE"
    LIVE_PAUSED --> LIVE_PLAY : "RESUME"
    LIVE_PAUSED --> TITLE_IDLE : "ABORT_TO_TITLE"
    LIVE_PLAY --> PHOTO_INSPECT : "ENTER_PHOTO"
    LIVE_PLAY --> REPLAY_PLAY : "START_REPLAY (from End)"
    LIVE_PLAY --> TITLE_IDLE : "ABORT_TO_TITLE"

    REPLAY_PLAY --> REPLAY_PAUSED : "PAUSE"
    REPLAY_PAUSED --> REPLAY_PLAY : "PLAY"
    REPLAY_PLAY --> REPLAY_ENDED : "REACH_END"
    REPLAY_ENDED --> REPLAY_PLAY : "PLAY / RESTART"
    REPLAY_PLAY --> REPLAY_SEEKING : "BEGIN_SEEK"
    REPLAY_PAUSED --> REPLAY_SEEKING : "BEGIN_SEEK"
    REPLAY_ENDED --> REPLAY_SEEKING : "BEGIN_SEEK"
    REPLAY_SEEKING --> REPLAY_PLAY : "SEEK_DONE (playing)"
    REPLAY_SEEKING --> REPLAY_PAUSED : "SEEK_DONE (paused)"
    REPLAY_SEEKING --> REPLAY_ENDED : "SEEK_DONE (at end)"
    REPLAY_PLAY --> PHOTO_INSPECT : "ENTER_PHOTO"
    REPLAY_PAUSED --> PHOTO_INSPECT : "ENTER_PHOTO"
    REPLAY_ENDED --> PHOTO_INSPECT : "ENTER_PHOTO"
    REPLAY_PLAY --> TITLE_IDLE : "EXIT_REPLAY"
    REPLAY_PAUSED --> TITLE_IDLE : "EXIT_REPLAY"
    REPLAY_ENDED --> TITLE_IDLE : "EXIT_REPLAY"
    REPLAY_SEEKING --> TITLE_IDLE : "EXIT_REPLAY"

    PHOTO_INSPECT --> LIVE_PLAY : "EXIT_PHOTO (ret=LIVE)"
    PHOTO_INSPECT --> REPLAY_PLAY : "EXIT_PHOTO (ret=REPLAY_PLAY)"
    PHOTO_INSPECT --> REPLAY_PAUSED : "EXIT_PHOTO (ret=REPLAY_PAUSED)"
    PHOTO_INSPECT --> REPLAY_ENDED : "EXIT_PHOTO (ret=REPLAY_ENDED)"
    PHOTO_INSPECT --> TITLE_IDLE : "ABORT_TO_TITLE / EXIT_REPLAY"
```

### 3.2 Projection déclarative unique (`SESSION_SPEC`) & Résolution des 5 Deadlocks

- **Point d'écriture unique (`syncStateFromSession`)** : `src/core/sessionFsm.js` est l'unique écrivain des 3 drapeaux de mode (`state.attractMode`, `state.userPaused`, `state.sessionFrozen`, verrouillé par invariant statique CI). `state.debugClockPaused` reste volontairement un drapeau d'horloge dédié (`F6` `debugClock` + crochets de fin/seek replay, systématiquement remis à `false` à chaque transition vers `simClock === 'RUN'`), et `loop.js:isSimFrozen()` conserve le `OR` de compatibilité pour `F6` et les tests isolés sans FSM.
- **Table déclarative `SESSION_SPEC[sessionState]`** en O(1) :
  - `simClock`: `'RUN' | 'FROZEN'`
  - `inputOwner`: `'MENU' | 'FLIGHT' | 'PAUSE' | 'PHOTO' | 'REPLAY_DECK' | 'NONE'`
  - `showReplayDeck`, `showPauseModal`, `showTouchFlight`, `allowTransitionVeil`, `canOpenPause`, `canEnterPhoto`
- **Corrections structurelles des 5 deadlocks** :
  1. **Voile Photo (`#transition-veil`)** : `outboxConsumer.js` borne `TRANSITION_VEIL` à `0` lorsque `allowTransitionVeil === false`, `onEnter(PHOTO_INSPECT)` + `onBeforePhotoEnter` vident le voile (`sectorBanner.js` sans faux cache-hit sur `0`), et CSS `body.photo-mode #transition-veil { opacity: 0 !important }` garantit zéro occlusion.
  2. **`REPLAY_ENDED` Media Player pur, `▶ Play` & Step `-1f`** : `replayRecorder.js` et `replayController.js` émettent `SESSION_EVENT.REACH_END`, tandis que `outboxConsumer.js` inhibe `#end-screen` et conserve `#hud` actif en session replay (`isReplaySession()`) et que `replayBar.js` réveille automatiquement le deck même en `Pure Cinema` ; cliquer `▶` déclenche atomiquement `RESTART_REPLAY` (`REPLAY_ENDED → REPLAY_PLAY` depuis tick `0`, `debugClockPaused = false`), et un recul `-1f` (`keepPaused: true`) depuis `REPLAY_ENDED` efface `savedDebugPaused` afin que `▶ Play` reprenne sans gel.
  3. **Teardown Photo universel** : `photoMode.exitPhotoMode()` est invoqué sur `onExit(PHOTO_INSPECT)`, `onBeforeSeek`, `exitReplay`, `startMission`, `retrySector` et `returnToMissionSelect`.
  4. **Nettoyage complet retour Titre** : `returnToMissionSelect()` + `onEnter(TITLE_IDLE)` purgent `sim.outbox`, ferment `pauseMenu`, quittent Photo, démontent tout replay et réinitialisent `desaturate`, `exposurePulse`, `fogNear`, `#transition-veil` et `#damage-vignette`.
  5. **Empilement Pause/Deck & Redémarrage en Replay** : `#replay-playback-bar` passe à `z-index: 29` (au-dessus de `#end-screen` `28`, sous `#pause-screen` `30`) et est masqué sous `body.game-paused` / `body.photo-mode` ; `pauseMenu` interdit l'ouverture pendant `REPLAY_SEEKING`, autorise `REPLAY_ENDED` (`canOpenPause: true` pour ajuster les réglages en fin de bande sans quitter sur `Échap`), préserve `REPLAY_PAUSED` à la fermeture si le deck était déjà en pause, et route le bouton `RESTART REPLAY` vers `replayBar.restart()` (jamais `sim.retrySector()`). En dehors du menu Pause replay, `sim.retrySector` démonte proprement tout replay actif et réinitialise les drapeaux d'horloge/vitesse.

|  Fin de bande `REPLAY_ENDED` en mode Media Player 3D pur (`0` modale `#end-screen`)  |   Rewind timeline depuis défaite Boss S3 → Couloir S3 intact (`basePos`, `ΔZ = 0 m`)    |
| :----------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------: |
| ![Fin de replay Media Player pur S3 Boss](/images/ui/replay-ended-media-player.webp) | ![Rewind couloir S3 intact apres defaite Boss](/images/ui/replay-s3-rewind-intact.webp) |

### 3.3 Preuve formelle exécutée en CI (`task test:unit`, `< 5 ms`)

Sur l'automate à `9` états et `15` événements, le **model-checker BFS exhaustif** dans `tests/session_fsm.test.mjs` (complété par les tests de régression des 5 deadlocks dans `tests/session_deadlocks.test.mjs`) prouve mathématiquement sur **100 % de l'espace atteignable** :

1. **Sûreté (_Safety_)** : aucun état atteignable ne viole les invariants d'exclusion mutuelle (jamais `Pause + Photo`, jamais `Replay + Flight`, jamais `TITLE_IDLE + simClock=RUN`, jamais `PHOTO_INSPECT + allowTransitionVeil=true`, jamais `REPLAY_SEEKING + canOpenPause/canEnterPhoto`).
2. **Vivacité / Absence de deadlock (_Liveness_)** :
   - Depuis **tout état atteignable** `s`, il existe un chemin de longueur `≤ 2` vers `TITLE_IDLE` (aucun état puits).
   - Depuis **tout état figé** (`LIVE_PAUSED`, `REPLAY_PAUSED`, `REPLAY_ENDED`, `PHOTO_INSPECT`), une action utilisateur explicite (`RESUME` / `PLAY` / `EXIT_PHOTO`) ramène dans un état actif (`simClock === 'RUN'`).
3. **Déterminisme & Fermeture** : toute paire `(s, ev)` hors table est un no-op strict prouvé (ex. `PAUSE` ou `ENTER_PHOTO` pendant `REPLAY_SEEKING`).
4. **Invariant statique (comme `game_fsm.test.mjs`)** : test statique garantissant **0 écriture directe** sur `state.attractMode`, `state.userPaused` et `state.sessionFrozen` hors `src/core/sessionFsm.js`.

### 3.4 Switch Inline (`My Replays`) & Takeover Practice / Sandbox (Lot 4 `#303`)

- **Switch Replay Inline (`My Replays…`)** : l'ouverture de `#my-replays-modal` (`z-index: 95`) depuis `#replay-settings-popover` (`z-index: 31`) met en pause la bande si `session === REPLAY_PLAY` (`SESSION_EVENT.PAUSE` + duck audio) et mémorise `_inlineReplayResume = true`. Une annulation explicite (`reason: 'cancel'` via `Échap`, `CLOSE`, backdrop ou manette `B`) relance `SESSION_EVENT.PLAY` ; un lancement (`▶ PLAY` local/cloud ou `IMPORT .IBR2`) efface le drapeau, démonte proprement l'ancienne session (`loop A↔B`, marqueurs, Mode Photo, auto-hide) et monte la nouvelle bande sans jamais transiter par `TITLE_IDLE`.
- **Takeover Practice / Sandbox (`REPLAY_* → LIVE_PLAY`, `state.takeoverMode = true`)** : après confirmation explicite en 2 clics (`CONFIRM PRACTICE?`), `createReplayBarAdapter.takeover()` arrête le lecteur replay sans réinitialiser la simulation ni le monde, détache le PRNG déterministe (`clearDeterministicRng`), purge les inputs transitoires, démonte `#replay-playback-bar`, pose `state.takeoverMode = true` et émet `SESSION_EVENT.LAUNCH_MISSION` (`LIVE_PLAY`).
- **Isolation 4 barrières (anti-corruption & anti-exploit)** :
  1. `isActiveLiveRun()` (`replayWiring.js`) retourne `false` dès que `state.takeoverMode === true` (`0` checkpoint périodique / keepalive).
  2. `onMissionEnd` (`gameplayWiring.js`) court-circuite `saveLastReplay()`, `replayCloud.scheduleRunUpload()` et `startScreen.recordMissionEnd()` (`0` écriture `iron_bastion_progress_v1`).
  3. `sim.retrySector()` conserve `state.takeoverMode = true` sans démarrer d'enregistrement (`beginHumanRun` bloqué) afin d'interdire tout contournement d'un secteur verrouillé via un replay tiers.
  4. `sim.startMission()`, `returnToMissionSelect()` et `prepAudioAndUi()` remettent systématiquement `state.takeoverMode = false`.

| Choix architectural (Lot 4 `#303`) | Gains concrets | Tradeoff / Prix assumé |
| :--- | :--- | :--- |
| **Takeover en Practice/Sandbox non-classé (`state.takeoverMode = true`)** | Entraînement ciblé sur n'importe quel boss ou segment au tick `T` exact, sans risque de triche ni corruption Cloud/campagne | Exclu du Replay Cloud, du slot `last` local et des déblocages/records de campagne |
| **Confirmation inline 2 clics dans le popover (0 `window.confirm`)** | Compatible Clavier, Souris, Tactile Mobile, Manette et Plein Écran sans rupture focus | Nécessite 2 interactions volontaires (`Play from here` → `CONFIRM PRACTICE?`) |
