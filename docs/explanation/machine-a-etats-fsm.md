# Machine à États Finis (FSM SSOT) — Cycle de Vie Joueur & Mission

Cette page explique l'architecture **Single Source of Truth (SSOT)** de la Finite State Machine régissant toutes les phases du vaisseau joueur et de la mission dans **Iron Bastion** ([`src/core/gameFsm.js`](../../src/core/gameFsm.js)), son isolation inter-couches, ses preuves empiriques WebGL2 et ses benchmarks A/B.

---

> [!NOTE]
> `src/core/gameFsm.js` gouverne exclusivement le cycle **Mission / Joueur**. La couche supérieure (**Modes Applicatifs, Pause, Photo, Replays, Seek**) est gouvernée de façon orthogonale et prouvée par model-checking BFS via `src/core/sessionFsm.js` (`AppSessionFSM`) : voir [Audit & Architecture Prouvable : Modes Applicatifs, Replays & FSM de Session](./architecture-modes-et-fsm-session.md).

## 1. Pourquoi une FSM SSOT dans `src/core/gameFsm.js`

Avant cette refonte, le cycle de vie joueur/mission dépendait de **12+ drapeaux et timers mutés dans 8 modules** (`started`, `ended`, `dying`, `shipDestroyed`, `canRetrySector`, `simPaused`, `weaponsHold`, `cinematicCam`, `phase`, `bossRevealT < 0.99`, `transition.*`, `levelTransitionTimer` mort) ainsi que d'une machine parallèle à 9 sous-drapeaux privés dans `transitionDirector.js`.

La centralisation dans [`src/core/gameFsm.js`](../../src/core/gameFsm.js) résout structurellement cette dispersion :

- **Module fondateur pur (couche `src/core/`)** : zéro Three.js, zéro DOM, zéro allocation par tick. Importable directement par `gameplay`, `input`, `graphics`, `ui` et `app` tout en respectant strictement les règles `no-restricted-imports` de [`eslint.config.mjs`](../../eslint.config.mjs).
- **13 états mutuellement exclusifs (`GAME_STATE`) & 18 événements typés (`GAME_EVENT`)** : les transitions illégales (ex. activer Photo Mode pendant `BOSS_APPROACH` ou `DYING_DIVE`, ou déclencher `SHIELD_DEPLETED` sur `TITLE` / `GAME_OVER`) sont rejetées en O(1) par la table figée `TRANSITIONS`.
- **Table déclarative de capacités (`STATE_SPEC`)** : chaque couche lit `getStateCaps(state.fsm.current)` (`canFire`, `canRoll`, `canLock`, `canBomb`, `invulnerable`, `bossAiActive`, `bossVulnerable`, `cameraMode`, `worldTick`, `shipVisible`, `plumeVisible`, `simFrozen`) au lieu de recombiner des booléens ad hoc.
- **Projections héritées atomiques & invariant statique** : `syncStateFromFsm(state)` maintient la compatibilité du contrat `window.__IRON_BASTION__` (E2E, ST4D, matrice ADB) sans surcharge de getter. Un test statique dans [`tests/game_fsm.test.mjs`](../../tests/game_fsm.test.mjs) garantit **0 écriture directe** sur ces champs dérivés hors `src/core/gameFsm.js`.
- **Ledger de transitions & contrat SSOT (`ADR-0018`)** : en complément du ring-buffer `state.fsm.history` (`16` slots), `state.fsm.ledger` ([`src/core/transitionContract.js`](../../src/core/transitionContract.js)) enregistre jusqu'à `96` transitions `(from, to, event, fromLevel, toLevel, simTime, dwellSec, bossSubPhase)` avec bitmasks par secteur (`S1`/`S2`/`S3`), détection d'anomalies (`SHORT_DWELL`, `TRANSITION_SKIPPED`, `DEBUG_BYPASS`, `INVALID_LEVEL_STEP`), scan binaire serveur PHP et verrouillage des skips joueur (Politique `1A+2A+3A`).

---

## 2. Graphe des 13 États & Transitions

```mermaid
stateDiagram-v2
    [*] --> TITLE

    TITLE --> STAGE_INTRO : "START_MISSION (corridor)"
    TITLE --> BOSS_APPROACH : "START_MISSION (boss_direct / #boss*)"

    STAGE_INTRO --> CORRIDOR_PLAY : "INTRO_COMPLETE (0.55s)"

    CORRIDOR_PLAY --> BOSS_APPROACH : "PHASE1_COMPLETE (phase1Duration - 3s)"
    CORRIDOR_PLAY --> BOSS_COMBAT : "ENTER_BOSS_DIRECT (?debug=1 uniquement)"
    CORRIDOR_PLAY --> DYING_DIVE : "SHIELD_DEPLETED (shield <= 0)"
    CORRIDOR_PLAY --> PAUSED_PHOTO : "PAUSE_PHOTO (P / touch / START)"

    BOSS_APPROACH --> BOSS_REVEAL : "APPROACH_COMPLETE (3.00s) / SKIP"
    BOSS_REVEAL --> BOSS_COMBAT : "BOSS_ARMED (2.30s) / SKIP"

    BOSS_COMBAT --> BOSS_DEFEATED : "BOSS_CORE_DESTROYED"
    BOSS_COMBAT --> DYING_DIVE : "SHIELD_DEPLETED (shield <= 0)"
    BOSS_COMBAT --> PAUSED_PHOTO : "PAUSE_PHOTO (P / touch / START)"
    BOSS_COMBAT --> CORRIDOR_PLAY : "ENTER_SECTOR_DIRECT (debug L2/L3)"

    BOSS_DEFEATED --> STAGE_WARP : "BOSS_SUNK_NEXT_STAGE (2.80s, L1->L2 / L2->L3)"
    BOSS_DEFEATED --> VICTORY : "BOSS_SUNK_FINAL (2.80s, L3 final)"

    STAGE_WARP --> CORRIDOR_PLAY : "WARP_COMPLETE (1.80s) / SKIP"

    DYING_DIVE --> DYING_DETONATE : "DEATH_IMPACT (1.65s ou floorY)"
    DYING_DETONATE --> GAME_OVER : "DEATH_COMPLETE (0.60s)"

    GAME_OVER --> STAGE_INTRO : "RETRY_SECTOR (checkpoint) / START_MISSION"
    VICTORY --> STAGE_INTRO : "START_MISSION (new run)"

    PAUSED_PHOTO --> CORRIDOR_PLAY : "RESUME_PHOTO (returnState = CORRIDOR_PLAY)"
    PAUSED_PHOTO --> BOSS_COMBAT : "RESUME_PHOTO (returnState = BOSS_COMBAT)"
```

> [!NOTE]
> Les sous-automates locaux d'IA Boss (`beamState: IDLE/CHARGE/FIRE`, `BOA_ATK_FLOW: STALK/WINDUP/LUNGE/CONSTRICT`, `subPhase: A/B/SINKING`) restent volontairement encapsulés dans [`src/gameplay/bossSystem.js`](../../src/gameplay/bossSystem.js) et strictement gatés par `caps.bossAiActive` / `caps.bossVulnerable`.

---

## 3. Table SSOT des Capacités (`STATE_SPEC`)

| État (`GAME_STATE`) | `phase` | `worldTick` | `cameraMode` | `canFire` / `Lock` / `Bomb` | `canRoll` | `invulnerable` | `bossAi` / `Vuln` | `canPausePhoto` | `shipVis` / `plumeVis` | Durée (s) |
|---|---:|---|---|---|---|---|---|---|---|---:|
| `TITLE` | `1` | `IDLE` | `CHASE` | `false` | `false` | `true` | `false` | `false` | `true` / `true` | `0` |
| `STAGE_INTRO` | `1` | `PLAY` | `CHASE` | `false` | `false` | `true` *(fige grace)* | `false` | `false` | `true` / `true` | `0.55` |
| `CORRIDOR_PLAY` | `1` | `PLAY` | `CHASE` | **`true`** | **`true`** | `false` *(timer)* | `false` | **`true`** | `true` / `true` | `0` |
| `BOSS_APPROACH` | `1` | `PLAY` | `CHASE` | `false` | `true` | `true` | `false` | `false` | `true` / `true` | `3.00` |
| `BOSS_REVEAL` | `2` | `PLAY` | `ORBIT_BOSS` | `false` | `true` | `true` | `false` | `false` | `true` / `true` | `2.30` |
| `BOSS_COMBAT` | `2` | `PLAY` | `CHASE` | **`true`** | **`true`** | `false` *(timer)* | **`true`** | **`true`** | `true` / `true` | `0` |
| `BOSS_DEFEATED` | `2` | `PLAY` | `CHASE` | `false` | `false` | `true` | `false` | `false` | `true` / `true` | `2.80` |
| `STAGE_WARP` | `1` | `PLAY` | `CHASE` | `false` | `false` | `true` | `false` | `false` | `true` / `true` | `1.80` |
| `DYING_DIVE` | *héritée* | `DYING` | `DEATH_CAM` | `false` | `false` | `true` | `false` | `false` | `true` / `false` | `1.65` |
| `DYING_DETONATE` | *héritée* | `DYING` | `DEATH_CAM` | `false` | `false` | `true` | `false` | `false` | `false` / `false` | `0.60` |
| `GAME_OVER` | *héritée* | `ENDED_AMBIENT` | `ENDED_AMBIENT` | `false` | `false` | `true` | `false` | `false` | `false` / `false` | `0` |
| `VICTORY` | *héritée* | `ENDED_AMBIENT` | `ENDED_AMBIENT` | `false` | `false` | `true` | `false` | `false` | `true` / `true` | `0` |
| `PAUSED_PHOTO` | *returnState* | `FROZEN` | `PHOTO_ORBIT` | `false` | `false` | `true` | `false` | **`true`** *(resume)* | `true` / `true` | `0` |

> [!IMPORTANT]
> La refonte corrige également l'ancien limbo de `1.0 s` en fin de `bossApproach` où `onBossArm()` réactivait le boss pendant que `transition.active` maintenait `weaponsHold = true`. Avec `BOSS_APPROACH (3.00 s, 216 m) + BOSS_REVEAL (2.30 s, dont 2.00 s de freinage Hermite C¹ sur 72 m = 288 m total) = 5.30 s`, l'armement du joueur et celui du boss coïncident exactement à l'entrée en `BOSS_COMBAT` (synchronisé dans `docs/data/st4d.constants.json` via `task st4d:sync`).

---

## 4. Vérification Formelle WebGL2 & Captures

Mesures relevées en direct dans Chrome headless WebGL2 servi par `./scripts/serve.sh` (`Cache-Control: no-store`, ISO `task play`), synchronisées sur `requestAnimationFrame` (`0` erreur console) :

| Étape | `fsm.current` (`prev`) | `lvl/ph` | `shipPos (x,y,z)` | `camPos (x,y,z)` | `weaponsHold` / `reticle` | `shipVis` / `plumeVis` | État HUD / Overlay |
|---|---|---|---:|---:|---|---|---|
| Titre | `TITLE` (`null`) | `1 / 1` | `0, 6.5, 0` | `0, 8.8, 13.5` | `false` / `false` | `true` / `true` | `#hud` masqué, `#prof-fsm=TITLE` |
| Intro stage | `STAGE_INTRO` (`TITLE`) | `1 / 1` | `0, 6.5, 0` | `0, 8.8, 13.5` | `true` / `false` | `true` / `true` | `WEAPONS HOLD`, `100% · SAFE` (`2.50s`) |
| Jeu couloir | `CORRIDOR_PLAY` (`STAGE_INTRO`) | `1 / 1` | `0, 6.5, 0` | `0, 8.8, 13.5` | `false` / `true` | `true` / `true` | `SINGLE`, `projActive=4`, `#prof-fsm=CORRIDOR_PLAY` |
| Pause Photo | `PAUSED_PHOTO` (`CORRIDOR_PLAY`) | `1 / 1` | `0, 6.5, 0` | `0, 8.8, 13.5` | `true` / `false` | `true` / `true` | `photo-mode`, `simPaused=true` |
| Approche Boss | `BOSS_APPROACH` (`CORRIDOR_PLAY`) | `1 / 1` | `0, 6.5, 0` | `0, 8.8, 13.5` | `true` / `false` | `true` / `true` | `INCOMING IRON BASTION`, Photo bloqué |
| Reveal Boss | `BOSS_REVEAL` (`BOSS_APPROACH`) | `1 / 2` | `8.82, 6.5, 0` | `13.51, 10.88, -10.64` | `true` / `false` | `true` / `true` | `ORBIT_BOSS`, `bossRevealT=0.33`, `projActive=0` |
| Combat Boss | `BOSS_COMBAT` (`BOSS_REVEAL`) | `1 / 2` | `8.82, 6.5, 0` | `4.95, 8.8, 13.49` | `false` / `true` | `true` / `true` | `TWIN`, `IRON BASTION // SHIELD GENS`, `projActive=18` |
| Mort Boss | `BOSS_DEFEATED` (`BOSS_COMBAT`) | `1 / 2` | `8.82, 6.5, 0` | `4.94, 8.8, 13.5` | `true` / `false` | `true` / `true` | `WEAPONS HOLD`, `SINKING` |
| Warp Stage 2 | `STAGE_WARP` (`BOSS_DEFEATED`) | `2 / 1` | `8.82, 6.5, 0` | `4.94, 8.8, 13.5` | `true` / `false` | `true` / `true` | `#sector-banner` actif, `100% · SAFE` (`2.48s`) |
| Game Over | `GAME_OVER` (`DYING_DETONATE`) | `2 / 1` | `6.92, 0.5, -9.35` | `-1.94, 10.84, 18.96` | `true` / `false` | `false` / `false` | `MISSION FAILED`, `#hud` masqué |
| Retry Stage 2 | `STAGE_INTRO` (`GAME_OVER`) | `2 / 1` | `0, 6.5, 0` | `-0.04, 8.81, 13.5` | `true` / `false` | `true` / `true` | `level=2`, `phaseInvuln=2.50s`, `#end-screen` off |
| Victoire finale | `VICTORY` (`BOSS_DEFEATED`) | `3 / 2` | `0, 6.5, 0` | `-0.7, 9.32, 14.69` | `true` / `false` | `true` / `true` | `AMAZONIAN CANOPY LIBERATED` |

### Captures WebGL2 inspectées

![État CORRIDOR_PLAY avec panneau Profiler F2 affichant FSM State: CORRIDOR_PLAY](/images/gameplay/fsm-corridor-profiler.webp)

![État PAUSED_PHOTO depuis CORRIDOR_PLAY : simulation gelée, projectiles figés en vol, OrbitControls actif](/images/gameplay/fsm-paused-photo.webp)

![État STAGE_WARP : transition couverte Secteur 01 vers Secteur 02 Red Canyon avec bannière secteur](/images/gameplay/fsm-stage-warp.webp)

![État VICTORY : fin de campagne Secteur 03 Guiana Amazon sur scène 3D ambiante](/images/gameplay/fsm-victory.webp)

---

## 5. Benchmarks A/B (Baseline `6e67755` → FSM SSOT)

### Microbenchmark Simulation Node (`3 × 1 200` ticks, `--expose-gc`, hors contention)

| Scénario | Avant (`6e67755`) | Après FSM SSOT (`895a439`) | Delta |
|---|---:|---:|---:|
| `L1_corridor` | `20.78 µs/tick` | **`13.40 µs/tick`** | **`-35.5%`** |
| `Boss1_bastion` | `16.90 µs/tick` | **`15.33 µs/tick`** | **`-9.3%`** |
| `L2_canyon` | `10.31 µs/tick` | **`7.89 µs/tick`** | **`-23.5%`** |
| `L3_amazon` | `13.19 µs/tick` | **`10.79 µs/tick`** | **`-18.2%`** |
| `Boss3_boa` | `21.19 µs/tick` | **`20.35 µs/tick`** | **`-4.0%`** |

### Laptop Vulkan (`task perf:mobile`, Intel Iris Xe, CPU 4×, DPR 3×) & ST4D

| Métrique | Avant (`6e67755`) | Après FSM SSOT (`895a439`) | Delta |
|---|---:|---:|---:|
| `1_mobile_auto` (`588×265`) | `60.2 FPS` (`1%L 59.5`) · Sim `0.63 ms` | **`60.4 FPS`** (`1%L 59.5`) · Sim `0.64 ms` | Parité (`60 Hz` lock) |
| `2_high_preset` (`1220×549`) | `60.4 FPS` · Sim `0.67 ms` · Sub `4.41 ms` | **`60.4 FPS`** · Sim **`0.57 ms`** · Sub **`3.89 ms`** | Sim **`-14.9%`**, Sub **`-11.8%`** |
| `7_mobile_level2` (`723×326`) | `60.5 FPS` · Sim `0.65 ms` · Sub `5.60 ms` | **`60.4 FPS`** · Sim **`0.60 ms`** · Sub **`5.16 ms`** | Sim **`-7.7%`**, Sub **`-7.9%`** |
| Trace 1.5 s Audio ON `MinorGC` / `Layout` | `3.63 ms` / `3.49 ms` | **`3.31 ms`** / **`2.79 ms`** | **`-8.8%`** / **`-20.1%`** |
| ST4D Headless Replay (`16 413` steps S1–S3) | `156.91 µs/step` | **`157.68 µs/step`** (`0` erreur, `probe=44`) | Parité (`+0.5%`) |

### Smartphone cible : Redmi Note 13 Pro+ 5G (`23090RA98G`, Android 16, Brave, `task perf:matrix` 5×6)

Run archivé `2026-11-20T14-22-08-139Z_23090RA98G_iron-bastion-matrix-auto` (`ebd1133`) comparé à la dernière archive baseline `2026-11-20T12-51-53-092Z_23090RA98G_iron-bastion-matrix-auto` (`775fc1d`) :

| Preset | S1 Corridor | B1 Bastion | S2 Canyon | B2 Goliath | S3 Amazon | B3 Mecha-Boa |
|---|---:|---:|---:|---:|---:|---:|
| **`MOBILE`** | `118.2 → 116.5` | `119.3 → 119.5` | `118.4 → 119.7` | `117.5 → 119.3` | `119.6 → 119.5` | `120.1 → 118.9` |
| **`PERFORMANCE`** | `118.1 → 117.3` | `102.2 → 119.5` | `119.1 → 118.3` | `118.6 → 118.9` | `116.0 → 104.8` | `111.9 → 118.6` |
| **`BALANCED`** | `108.5 → 118.6` | `111.1 → 119.8` | `118.3 → 118.1` | `119.3 → 118.1` | `116.2 → 115.9` | `117.4 → 118.8` |
| **`HIGH`** | `106.1 → 95.0` | `118.2 → 118.9` | `112.6 → 112.9` | `117.6 → 116.9` | `97.1 → 100.1` | `106.5 → 104.5` |
| **`ULTRA`** | `24.6 → 23.6` | `39.8 → 39.9` | `56.0 → 53.2` | `59.5 → 59.1` | `52.9 → 51.5` | `54.8 → 51.2` |

Trace Chrome normalisée par seconde (`2.5 s` vs `2.5 s`, même fenêtre) : `mainThreadTimelineMs/s` **`-7.9%`** (`764.1 → 703.4 ms/s`), `animationFrameMs/s` **`-7.5%`** (`365.4 → 338.2 ms/s`), `gpuTotalMs/s` **`-1.1%`** (`5115.6 → 5061.4 ms/s`), heap `BALANCED` `-5.7 à -23.8 MB` sur les 6 stages.

## Vérification formelle anti-régression (Monde 3D & Ground Truth)

Pour prouver formellement l'absence de régression positionnelle ou d'état après toute refonte, deux commandes Taskfile s'appuient sur `scripts/verify_world.mjs` (ré-simulation déterministe 60 Hz capturant vaisseau, caméra, 3 boss, 9 pools ennemis, G-Rings, projectiles et décors des 3 biomes) :

- **`task test:world:invariants`** (également exécuté dans `tests/world_invariants.test.mjs`) : vérifie les invariants structurels par état FSM sur le runflow complet `perf:matrix` (6 stages × `6.75 s`, franchissant la frontière de spawn G-Ring `6.5 s`), les campagnes naturelles S1/S2/S3 (`0 → 55 s`), la séquence mort/retry et le gel en `PAUSED_PHOTO` (dont `ringActive === 0` sur tout état boss, isolation stricte des biomes inactifs et visibilité unique du boss actif).
- **`BASE_REF=6e67755 task test:world:diff`** : compare bit-à-bit toutes les positions et états du monde 3D contre une référence Git ground truth dans un `git worktree` isolé. Contre `6e67755` (pré-FSM), le diff confirme **`0` régression** sur les 6 stages `perf:matrix` (et met en évidence le correctif intentionnel sur la suppression des G-Rings résiduels en entrée de boss ainsi que la fin du limbo `weaponsHold` à `4.5 s`).
