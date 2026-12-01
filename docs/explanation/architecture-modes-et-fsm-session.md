# Audit d'Architecture : Modes Applicatifs, Replays & FSM de Session

Cette page documente **de manière factuelle et sans vernis** :

1. La progression complète des **Suites Replay** exécutées sur la branche `spike/replay-ground-truth` (Phase 0 → Suites 1, 3, 2A et 4) et leur ancrage dans les 4 quadrants Diátaxis.
2. L'audit structurel de l'orchestration actuelle entre **Jeu Live, Pause, Mode Photo, Replay, Seek, Écran Titre et Écran de Fin** — et pourquoi cette couche **n'est pas mathématiquement prouvable** en l'état (deadlocks et écrans figés observés en test réel).
3. La spécification cible **prouvable par model-checking** (`MissionFSM` orthogonale à `AppSessionFSM`).

---

## 1. Synthèse des Suites Replay Réalisées (Diátaxis)

Le chantier Replay a été construit en 5 étapes incrémentales documentées à travers les 4 quadrants Diátaxis ([ADR-0011](../adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md), [Contrôles & Lecteur](../how-to/controles-et-entrees.md), [Commandes Taskfile](../reference/commandes-taskfile.md), [Replays 100 % & Démarrage](./replays-et-demarrage-progressif.md)) :

| Étape | Portée livrée | Preuve empirique obtenue | Modules clés |
| :--- | :--- | :--- | :--- |
| **Phase 0 (T0)** | Faisabilité Option A : log d'entrées `60 Hz` + PRNG `Mulberry32` isolé | `100 %` parité bit-à-bit sur `15 288` ticks (`sector1..3`, `campaign`) | `src/core/rng.js`, `src/core/replay.js`, `src/app/replayController.js` |
| **Suite 1 (T1 + T4)** | Enregistrement humain live, file tick-boundary (`quantize-on-ingest`), format binaire compact `IBR2+gzip` + auto-save `localStorage` (`?replay=last`) | `0` divergence live → reload (`112/112` humain, `15 288/15 288` campagne, `113/113` cross-CPU Redmi ARM64 ↔ Desktop x86_64), `17.44 Ko` gzip (`16.7×` plus compact) | `src/core/tickInputQueue.js`, `src/core/replayFormat.js`, `src/app/replayRecorder.js`, `src/app/loop.js` |
| **Suite 3 (T3)** | Synchro WebAudio MIDI sur `simTime` (`0.5×`/`1×`/`2×` audibles sans altérer la hauteur, `4×` & seek `FF-MUTE`, préchargement S2 `ensureLevel2Scores`) | `11/11` checks PASS Desktop Vulkan + Redmi Brave 120 Hz ISO `HIGH` (`Δ ≤ 18 ms`, `0` voix/drop en pause/`4×`) | `src/audio/SoundEngine.js`, `src/audio/AudioEngine.js`, `src/ui/replayBar.js` |
| **Suite 2A (T2)** | Mini-checkpoints binaires frontières de secteur (`192 o < 200 o`), seek silencieux chunké avant/arrière (`seekToTick` / `seekToSector`), correctif `b.coreFireTimer` dans `initBossCombatState` | `0` diff bit-à-bit vs lecture linéaire sur `15 288` ticks ; seek arrière S3 `14000 → 9000` accéléré `16.1×` PC / `12.1×` Redmi (`S3 → S2` `301×–306×`), dérive audio post-seek `≤ 7 ms` | `src/core/sectorCheckpoint.js`, `src/gameplay/sectorCheckpointRuntime.js`, `src/app/replaySeek.js` |
| **Suite 4 (WIP)** | Accès menus produit (`#start-screen` & `#end-screen`), lecteur style VLC icônes SVG en chunk lazy `replayBar-*.js` (`4.3 KiB` brotli), validation bundle prod Rolldown `dist/` | `task replay:verify:prod` `7/7 PASS` Desktop + Redmi (`0` requête boot ajoutée), `task probe:ui` WCAG PASS, `task verify` 100 % PASS | `src/ui/replayBar.js`, `src/ui/replayFileIo.js`, `src/ui/startScreen.js`, `src/ui/endScreen.js`, `src/ui/uiShell.js`, `src/app/appController.js`, `src/main.js` |

---

## 2. Audit Factuel de l'Architecture Actuelle (Ce qui Tient vs Ce qui est Bancal)

### 2.1 Ce qui EST propre et formellement vérifié

- **Le noyau déterministe de simulation** (`src/core/rng.js`, `src/core/tickInputQueue.js`, `src/core/replayFormat.js`, `src/core/sectorCheckpoint.js`, `src/gameplay/physics.js`) : fonction déterministe `S(t+1) = F(S(t), I(t), RNG(t))`, isolée du DOM et vérifiée bit-à-bit.
- **La FSM de Mission** ([`src/core/gameFsm.js`](../../src/core/gameFsm.js), voir [Machine à États (FSM SSOT)](./machine-a-etats-fsm.md)) : `13` états finis avec table `TRANSITIONS` et `STATE_SPEC` déclarative.
  - **Limite héritée** : `PAUSED_PHOTO` a été inséré dans cette FSM de mission alors que c'est un mode caméra/UI, tandis que **Pause**, **Replay**, **Seek** et **Attract-Mode** vivent en dehors.

### 2.2 Ce qui N'EST PAS régi par une FSM (Couche Modes & Session)

Il n'existe **aucune FSM globale de session/modes applicatifs**. À la place, **6 machines locales et drapeaux booléens globaux** se partagent `state` et le DOM sans arbitre unique :

| Composant | État privé / drapeaux mutés | Effet de bord / ownership |
| :--- | :--- | :--- |
| `src/core/gameFsm.js` | `state.fsm.current` (13 états dont `PAUSED_PHOTO`) | Cycle mission + `simFrozen` |
| `src/app/replayController.js` | `active`, `attract`, `loopReplay`, `seeker.isSeeking()` | Replay JSON v1 + Attract-Mode (`beforePhysicsStep`) |
| `src/app/replayRecorder.js` | `mode` (`idle\|record\|record_done\|replay\|replay_done`), `seeker.isSeeking()`, **`state.debugClockPaused`** | Capture live + Replay `IBR2` (`tickInputHandler` / `afterPhysicsTick`) |
| `src/ui/pauseMenu.js` | `open`, `mode` (`pause\|settings`), **`state.userPaused`**, `body.game-paused` | Modal Pause/Réglages (`z-index: 30`) |
| `src/ui/replayBar.js` | **`state.userPaused`**, `state.debugSpeedMul`, lit `state.debugClockPaused`, `body.replay-deck-open` | Lecteur transport VLC (`z-index: 920`) |
| `src/gameplay/photoMode.js` | `PAUSED_PHOTO`, `orbitControls.enabled`, `body.photo-mode` | Caméra libre + `#photo-banner` + `#touch-photo-bar` |
| `src/main.js` | `replayBarRef`, monkey-patch `sim.startMission` / `sim.retrySector`, adaptateur `kind = 'json' \| 'ibr2'` | Colle impérative entre les 6 composants |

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
   `13 (fsm) × 2 (attract) × 2 (replay.active) × 5 (recorder.mode) × 2 (seeking) × 2 (userPaused) × 2 (debugClockPaused) × 3 (pauseMenu)` = **`15 600` états implicites**. Seule une quinzaine de combinaisons sont légitimes ; le reste constitue des états zombies atteignables dès qu'un joueur combine plusieurs modes.
2. **Propriété partagée sur les verrous d'horloge** :
   - `state.userPaused` est écrit par `pauseMenu`, `replayBar` et `appController`.
   - `state.debugClockPaused` est écrit par `debugClock` (`F6`), `replayRecorder` (`replay_done`) et `replaySeek`.
   - `loop.js:isSimFrozen()` fait un `OR` de 4 drapeaux indépendants : si l'un reste à `true`, la simulation reste gelée même quand l'UI bascule un autre drapeau.
3. **Effets visuels impératifs non dérivés de l'état** :
   - Aucun invariant d'entrée/sortie ne garantit que revenir à `TITLE` remet à zéro `gfx.desaturate`, `gfx.exposurePulse`, `#transition-veil`, `#damage-vignette`, `orbitControls`, `#pause-screen` et `#replay-playback-bar`.
4. **Double moteur de replay en doublon** :
   - `replayController` (JSON v1 ST4D / attract) et `replayRecorder` (`IBR2` live/playback) dupliquent `checkpoints`, `seeker` et `onCutSeeked`, collés par des branchements `kind === 'ibr2' ? ... : ...` dans `src/main.js`.

### 2.4 Catalogue des 5 deadlocks / écrans figés identifiés en test humain

| # | Combinaison réelle | Symptôme observé | Cause racine exacte |
| :---: | :--- | :--- | :--- |
| **1** | Mode Photo (`P` / `SHARE` / `Touchpad`) à `00:00` (`STAGE_INTRO`) ou warp | Écran figé assombri / voile gris sur tout le HUD et le bouton `RESUME` | `#transition-veil` (`z-index: 15`) passe au-dessus de `#hud` (`10`) et reste figé à son opacité de fondu en `PAUSED_PHOTO` |
| **2** | Fin d'un replay court (`replay_done`) → clic `▶ Play` sur le lecteur VLC | Simulation 100 % figée, bouton `▶` inopérant | `replayRecorder` pose `debugClockPaused = true` tandis que `userPaused = false` ; `replayBar` bascule `userPaused` sans jamais lever `debugClockPaused` ni relancer |
| **3** | Mode Photo actif → Stop `■` / Seek / Restart / Nouvelle mission | Caméra bloquée, `#photo-banner` et `orbitControls` coincés | `returnToMissionSelect()` et `startMission()` forcent `state.fsm` sans quitter `PAUSED_PHOTO` |
| **4** | Quitter vers le titre pendant mort (`DYING_*`), warp ou Pause | Écran désaturé gris permanent ou modal bloquant | `returnToMissionSelect()` ne réinitialise ni `gfx.desaturate`, ni `gfx.exposurePulse`, ni `#transition-veil`, ni `pauseMenu.closeModal()` |
| **5** | Pause (`ESC`/`OPTIONS`) pendant replay + clic lecteur VLC (`z-index: 920`) ou `RETRY SECTOR` depuis écran de fin d'un replay | Superposition Pause/Deck ou retry bloqué en mode replay | `#replay-playback-bar` (`920`) perce `#pause-screen` (`30`) ; `sim.retrySector` ne démonte pas le replay actif |

---

## 3. Architecture Cible Prouvable (`AppSessionFSM` + Model-Checking)

Au lieu d'empiler des patchs sur les `15 600` états implicites, la refonte cible réduit l'espace d'états par construction :

### 3.1 Séparation stricte en 2 FSM orthogonales (SSOT)

1. **`MissionFSM` (`src/core/gameFsm.js`)** — *domaine simulation pur* :
   - Conserve uniquement le cycle de mission (`TITLE`, `STAGE_INTRO`, `CORRIDOR_PLAY`, `BOSS_*`, `STAGE_WARP`, `DYING_*`, `GAME_OVER`, `VICTORY`).
   - **Retire `PAUSED_PHOTO`** de la simulation : la physique ne connaît ni Pause, ni Photo, ni Replay ; elle reçoit ou non des ticks `stepPhysics(FIXED_DT)`.
2. **`AppSessionFSM` (`src/core/sessionFsm.js`)** — *module pur `src/core/`, zéro DOM, zéro Three.js* :
   - **9 états mutuellement exclusifs** régissant l'intégralité de l'application :
     - `TITLE_IDLE`
     - `TITLE_ATTRACT`
     - `LIVE_PLAY` *(capture automatique active)*
     - `LIVE_PAUSED`
     - `REPLAY_PLAY` *(moteur unifié JSON / IBR2)*
     - `REPLAY_PAUSED`
     - `REPLAY_ENDED` *(état explicite de fin de bande — `PLAY` transite atomiquement vers `REPLAY_PLAY` depuis tick `0`)*
     - `REPLAY_SEEKING` *(verrouille Pause, Photo et inputs combat par table)*
     - `PHOTO_INSPECT` *(stocke `returnSession ∈ {LIVE_PLAY, REPLAY_PLAY, REPLAY_PAUSED}` ; interdit depuis `TITLE_*` et `REPLAY_SEEKING`)*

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
    REPLAY_PLAY --> TITLE_IDLE : "EXIT_REPLAY"
    REPLAY_PAUSED --> TITLE_IDLE : "EXIT_REPLAY"
    REPLAY_ENDED --> TITLE_IDLE : "EXIT_REPLAY"
    REPLAY_SEEKING --> TITLE_IDLE : "EXIT_REPLAY"

    PHOTO_INSPECT --> LIVE_PLAY : "EXIT_PHOTO (ret=LIVE)"
    PHOTO_INSPECT --> REPLAY_PLAY : "EXIT_PHOTO (ret=REPLAY_PLAY)"
    PHOTO_INSPECT --> REPLAY_PAUSED : "EXIT_PHOTO (ret=REPLAY_PAUSED)"
    PHOTO_INSPECT --> TITLE_IDLE : "ABORT_TO_TITLE / EXIT_REPLAY"
```

### 3.2 Projection déclarative unique (`SESSION_SPEC`)

- Suppression des booléens concurrents (`state.userPaused`, `state.debugClockPaused` hors `F6`, `state.attractMode`).
- Une table déclarative `SESSION_SPEC[sessionState]` dicte en O(1) :
  - `simClock`: `'RUN' | 'FROZEN'`
  - `inputOwner`: `'MENU' | 'FLIGHT' | 'PAUSE' | 'PHOTO' | 'REPLAY_DECK' | 'NONE'`
  - `showReplayDeck`: `boolean`
  - `showPauseModal`: `boolean`
  - `showTouchFlight`: `boolean`
  - `allowTransitionVeil`: `boolean`
- Une seule fonction `applySessionTransition(from, to)` applique systématiquement `onExit(from)` puis `onEnter(to)` (garantissant qu'entrer en `TITLE_IDLE` nettoie toujours `desaturate`, `exposurePulse`, `transitionVeil`, `damageVignette`, `orbitControls`, `#pause-screen`, `#end-screen` et `#replay-playback-bar`).

### 3.3 Preuve formelle exécutée en CI (`task test:unit`, `< 5 ms`)

Sur un automate à `9` états et ~`15` événements, un **model-checker BFS exhaustif** dans `tests/session_fsm.test.mjs` prouve mathématiquement sur **100 % de l'espace atteignable** :

1. **Sûreté (*Safety*)** : aucun état atteignable ne viole les invariants d'exclusion mutuelle (jamais `Pause + Photo`, jamais `Replay + Capture`, jamais `TITLE + simClock=RUN`, jamais `PHOTO_INSPECT + allowTransitionVeil=true`).
2. **Vivacité / Absence de deadlock (*Liveness*)** :
   - Depuis **tout état atteignable** `s`, il existe un chemin de longueur `≤ 2` vers `TITLE_IDLE` (aucun état puits).
   - Depuis **tout état figé** (`LIVE_PAUSED`, `REPLAY_PAUSED`, `REPLAY_ENDED`, `PHOTO_INSPECT`), une action utilisateur explicite (`RESUME` / `PLAY` / `EXIT_PHOTO`) ramène dans un état actif (`simClock === 'RUN'`).
3. **Déterminisme & Fermeture** : toute paire `(s, ev)` hors table est un no-op strict prouvé (ex. `PAUSE` ou `ENTER_PHOTO` pendant `REPLAY_SEEKING`).
4. **Invariant statique (comme `game_fsm.test.mjs`)** : test AST/grep garantissant **0 écriture directe** des drapeaux d'état de session hors `src/core/sessionFsm.js`.
