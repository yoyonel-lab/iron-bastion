# Architecture Caméras, Cinématiques Boss & Arbitrage Multi-Caméras

Conception de l'architecture caméra unifiée d'**Iron Bastion** : séparation entre spécifications pures (`src/core/cameraSpecs.js`), directeur cinématique temps réel (`src/gameplay/cameraDirector.js`), interpolation haute fréquence `120 Hz` (`src/graphics/GraphicEngine.js`) et arbitrage exclusif entre caméra joueur, Mode Photo (`P`) et 3e caméra debug (`F6`).

> [!TIP]
> Pour l'arbitrage architectural détaillé (options évaluées, invariants formels et compromis), voir [ADR-0002 — Camera Director SSOT & Cinématiques Boss C²](../adr/0002-camera-director-and-boss-cinematics.md).
> Pour visualiser en 3D les trajectoires, frustums, PiP joueur et le comparatif A/B Legacy vs C², ouvrir le [Labo 3D : Caméras & Cinématiques Boss](../labo/cinematiques-cameras-3d.md).

---

## 1. Pipeline unifié : de la FSM au rendu haute fréquence (`120 Hz`)

Toutes les poses caméra gameplay dérivent d'une **source unique de vérité (`src/core/cameraSpecs.js`)** pilotée par `state.fsm.current` (`src/core/gameFsm.js`) et appliquée par un seul écrivain (`src/gameplay/cameraDirector.js`).

```mermaid
flowchart LR
  FSM["gameFsm (SSOT)<br/>CHASE / ORBIT_BOSS / DEATH_CAM / ENDED_AMBIENT"] --> SPECS["src/core/cameraSpecs.js<br/>Profils gelés + Enveloppe C² + Garde Arwing"]
  SPECS --> DIR["src/gameplay/cameraDirector.js<br/>Ressorts amortis critiques + Trauma Perlin + Snap"]
  DIR -->|"kin.camPrevPos/camPos<br/>kin.camPrevQuat/camQuat<br/>kin.prevFocal/focal"| GFX["src/graphics/GraphicEngine.js<br/>Lerp/Slerp alpha + garde epsilon FOV"]
  GFX --> ARB["Arbitrage Caméra Active (src/app/loop.js)<br/>Player Camera vs Photo Mode (P) vs F6 3rd-Cam"]
```

### Séparation des responsabilités (couches ESLint)

- **`src/core/cameraSpecs.js`** _(couche `core`, zéro Three.js, zéro allocation)_ : constantes gelées (`CAMERA_MODE`, `CAMERA_LIMITS`, `CHASE_CAMERA_SPEC`, `BOSS_APPROACH_CAMERA_SPEC`, `BOSS_REVEAL_PROFILES[1|2|3]`, `DEATH_CAMERA_SPEC`, `GAME_OVER_CAMERA_SPEC`, `VICTORY_CAMERA_SPEC`), enveloppe quintique `evalBossRevealEnvelope(u)`, garde de sécurité `applyCameraSafetyBounds` et solveur pur `computeDesiredCameraPose`.
- **`src/gameplay/cameraDirector.js`** _(couche `gameplay`, écrivain unique de `kin.cam*`, `kin.look*`, `kin.focal*`)_ : ressorts amortis critiques 3D, trauma Perlin 1D pré-alloué (`traumaOut`), `resetCameraKinematics` atomique (pose + vitesses de ressort + `lookAt` exact à `0.00°`), et `captureCameraSnapshot` / `restoreCameraSnapshot` complets pour le rewind `F6` (`src/app/debugClock.js`).
- **`src/gameplay/cameraRig.js`** : recentré sur la cinématique Arwing (`stepThrustAndSpeed`, `stepShipRig`, `stepShipAttitude`, `stepShipRoll`, `triggerBarrelRoll`) tout en déléguant la caméra en façade à `createCameraDirector`.
- **`src/graphics/GraphicEngine.js` & `src/app/loop.js`** : interpolation sub-frame `alpha` de la position, du quaternion **et de la focale (`prevFocal → focal`)** avec garde epsilon (`CAMERA_LIMITS.focalUpdateEps = 1e-4`) évitant tout recalcul `updateProjectionMatrix()` redondant en vol stable.

---

## 2. Cinématiques d'entrée Boss C² : 3 actes sans clipping ni coup de fouet

### 2.1 Limites de l'ancien modèle (`ORBIT_BOSS` statique)

Auparavant, l'entrée dans `BOSS_REVEAL` faisait sauter instantanément la cible caméra de `z = +13.5 m` à `z = -12.0 m` (`Δz = -25.5 m` en traversant le plan `z = 0` de l'Arwing), générant :

- une pointe de vitesse linéaire jusqu'à **`75.1 m/s`** et d'accélération à **`1 127.8 m/s²`**,
- un clipping direct dans l'aile de l'Arwing (`distance min = 1.76 m`) lorsque le joueur volait côté droit (`x = +12`),
- un retour brutal de **`28.99 m`** au tick exact (`t = 320`) où `BOSS_COMBAT` déverrouille les armes.

### 2.2 Nouvelle chorégraphie en 3 actes (`BOSS_APPROACH` → `BOSS_REVEAL` → `BOSS_COMBAT`) : arc fer à cheval gros plan

```mermaid
flowchart LR
  A["Acte 1 · BOSS_APPROACH (3.0 s)<br/>Dégagement latéral hors aile (±15.5–16.5 m)<br/>puis avancée z → +1.5 m · focale 20→25–26 mm"] --> B["Acte 2 · BOSS_REVEAL (2.3 s)<br/>Arc C² gros plan contre-plongée (z -13.5..-15.5 m<br/>focale 34–37 mm · +33–49 % vs Legacy) puis<br/>retour en fer à cheval autour de la sphère 7.5 m"]
  B --> C["Acte 3 · BOSS_COMBAT<br/>Caméra déjà revenue à ~4.2–4.8 m de CHASE<br/>Armes déverrouillées sans choc ni clipping"]
```

| Secteur / Boss                                        | Côté & élévation gros plan (`offsetX / offsetY / camZ`) | Dérive orbitale (`driftX`) | Cible regard (`lookY`) |  Focale pic (`vs Legacy 26 mm`)   |      Garde sphérique Arwing      |
| :---------------------------------------------------- | :-----------------------------------------------------: | :------------------------: | :--------------------: | :-------------------------------: | :------------------------------: |
| **S1 — Iron Bastion** _(proue cuirassé rase-vagues)_  |                `+16.5 / +6.2 / -14.5 m`                 |          `+4.5 m`          |        `12.2 m`        | **`35.0 mm`** (`1.39×` gros plan) | `>= 8.99 m` (`7.88 m` à `x=+12`) |
| **S2 — Canyon Goliath** _(colosse en contre-plongée)_ |                `-16.0 / +5.0 / -15.5 m`                 |          `-4.5 m`          |        `14.5 m`        | **`37.0 mm`** (`1.49×` gros plan) |           `>= 11.49 m`           |
| **S3 — Mecha-Boa** _(lagune rase-flots + cascade)_    |                `+15.5 / +4.6 / -13.5 m`                 |          `+4.0 m`          |        `9.8 m`         | **`34.0 mm`** (`1.33×` gros plan) |           `>= 11.58 m`           |

L'enveloppe quintique `evalBossRevealEnvelope(u)` découple la plongée axiale (`weight = smootherstep(0, 0.28, u) * (1 - smootherstep(0.56, 0.90, u))`) et le dégagement latéral (`weightLat = 1 - smootherstep(0.70, 0.96, u)`). La caméra contourne ainsi l'extrémité d'aile de l'Arwing (`resolveHeroFlankX`, marge radiale `>= 10.5 m`) pour plonger **plus près du boss que le Legacy (`z = -13.2..-15.2 m` à `34–37 mm`)**, puis revient en arc fer à cheval sans jamais pénétrer la sphère de sécurité `7.5 m` (`applyCameraSafetyBounds` sphérique 3D + plancher `>= plateauY + 2.2 m`).

---

## 3. Arbitrage exclusif (`Player` / `Photo Mode P` / `F6 3rd-Cam`) & Rewind `F6`

- **Exclusivité `OrbitControls`** : lorsque le joueur active le Mode Photo (`P`, `src/gameplay/photoMode.js`) alors que la 3e caméra debug `F6` (`src/graphics/shadowDebugger.js`) est ouverte, `onBeforePhotoEnter` appelle `shadowDebugger.setPhotoSuspend(true)` (qui désactive `debugOrbit` et recâble `postfx` sur `playerCamera`), puis `onAfterPhotoExit` restaure la 3e caméra `F6` à la sortie — éliminant tout conflit de deux `OrbitControls` concurrents sur le même `<canvas>`.
- **Cohérence caméra active (`src/app/loop.js`)** : `activeCamera = postfx.getCamera?.() || camera` est propagé de façon uniforme au LOD décor (`updateSceneryVisuals`), aux réflexions eau planaires (`waterReflections`) et à la réfraction vortex (`updateRollRefractionUniforms`).
- **Snapshot complet `F6`** : `src/app/debugClock.js` capture et restaure désormais l'intégralité du vecteur d'état caméra (`camPos`, `camPrevPos`, `camVel`, `lookPos`, `lookVel`, `camQuat`, `camPrevQuat`, `camRoll`, `camRollVel`, `focal`, `prevFocal`, `focalVel`).

---

## 4. Validation empirique A/B (`task probe:camera`)

Mesuré en WebGL2 réel (Chromium Vulkan Desktop, `./scripts/serve.sh` ISO `task play`) :

| Métrique mesurée                                        |       Avant (`cameraRig.js`)       |        Après (`cameraSpecs` + `cameraDirector`)         |             Évolution A/B              |
| :------------------------------------------------------ | :--------------------------------: | :-----------------------------------------------------: | :------------------------------------: |
| Erreur d'orientation Frame 0 (`initialPitchErrDeg`)     |              `1.22°`               |                       **`0.00°`**                       |              **`-100 %`**              |
| Gros plan Boss (`minCamZ` / focale pic S1/S2/S3)        |       `-12.0 m` / `26.0 mm`        | **`-14.2 / -15.2 / -13.2 m` · `34.8 / 36.7 / 33.8 mm`** | **`+33 %` à `+49 %` taille apparente** |
| Vitesse linéaire max en `BOSS_REVEAL` (S1 / S2 / S3)    |    `71.65 / 75.08 / 75.08 m/s`     |             **`52.20 / 55.43 / 52.04 m/s`**             |         **`-26 %` à `-31 %`**          |
| Accélération max en `BOSS_REVEAL` (S1 / S2 / S3)        | `1 075.6 / 1 127.8 / 1 127.8 m/s²` |            **`145.3 / 151.2 / 141.2 m/s²`**             |       **`-86.5 %` à `-87.5 %`**        |
| Vitesse angulaire max (S1 / S2 / S3)                    |      `50.9 / 48.5 / 48.7 °/s`      |              **`33.7 / 35.8 / 33.3 °/s`**               |         **`-26 %` à `-34 %`**          |
| Distance min Arwing (scénario adversarial `x = +12`)    |     `1.76 m` _(clipping aile)_     |                      **`7.88 m`**                       |      **`+348 %` (`0` clipping)**       |
| Distance au point `CHASE` à `t = 0` de `BOSS_COMBAT`    |     `27.65 / 28.99 / 28.99 m`      |               **`4.21 / 4.80 / 4.60 m`**                |         **`-83 %` à `-85 %`**          |
| Résidu de vitesse ressort après `enterLevel2 / 3`       |        `20.59 / 21.58 m/s`         |                 **`0.000 / 0.000 m/s`**                 |              **`-100 %`**              |
| Appels `updateProjectionMatrix()` sur 30 frames stables |           `30` (`100 %`)           |                         **`0`**                         |              **`-100 %`**              |
| Microbenchmark CPU caméra (`200 000` ticks)             |          `1.0832 µs/tick`          |                  **`0.4009 µs/tick`**                   |     **`-63.0 %`** (`0` alloc/tick)     |

### Validation mobile réelle (`task perf:matrix` — Redmi Note 13 Pro+ 5G, Mali-G610 MC4, 120 Hz)

Comparaison A/B sur 30 cuts replay réels (`5 presets × 6 stages`, Brave CDP, fenêtre trace identique `2500 ms`) :

| Preset (`6` stages moy.) |       FPS Avant → Après       |    `1% Low` Avant → Après     | `Sim CPU` Avant → Après |     `JS Heap` Avant → Après     |
| :----------------------- | :---------------------------: | :---------------------------: | :---------------------: | :-----------------------------: |
| **`MOBILE`**             |  `111.9 → 112.6` (`+0.6 %`)   |   `48.5 → 63.2` (`+30.3 %`)   |    `0.79 → 0.77 ms`     |        `33.3 → 34.3 MB`         |
| **`PERFORMANCE`**        |  `101.0 → 104.1` (`+3.1 %`)   |   `41.7 → 49.0` (`+17.5 %`)   |    `1.03 → 0.98 ms`     |        `24.6 → 23.0 MB`         |
| **`BALANCED`**           | `98.0 → 89.2` (`-9.0 %` DVFS) |         `40.1 → 34.0`         |    `0.97 → 1.17 ms`     |        `26.0 → 24.0 MB`         |
| **`HIGH`**               |   `71.9 → 78.8` (`+9.6 %`)    |   `30.0 → 31.7` (`+5.7 %`)    |    `1.38 → 1.24 ms`     |        `22.6 → 23.4 MB`         |
| **`ULTRA`**              |   `45.1 → 46.5` (`+3.1 %`)    |   `18.1 → 19.2` (`+6.1 %`)    |    `2.49 → 2.46 ms`     |        `25.5 → 23.6 MB`         |
| **Global 30 cuts**       | **`85.6 → 86.3` (`+0.8 %`)**  | **`35.7 → 39.4` (`+10.4 %`)** |  **`1.33 → 1.33 ms`**   | **`26.4 → 25.7 MB` (`-2.7 %`)** |

Trace Chrome normalisée (`2500 ms`) : `gpuTotalMs/s 4071.1 → 3882.7 ms/s (-4.6 %)`, `gpuWebGLMs/s 365.9 → 355.4 ms/s (-2.9 %)`, `+0` draw call.

---

## 5. Phase 4 (`#230`) — Cinématiques JSON-First SSOT, Évaluateur Pur `0-Alloc` & Blender `IB Cinematics`

L'architecture `cameraSpecs` / `cameraDirector` / `transitionDirector` est étendue de façon **100 % non-destructive** par un pipeline cinématique data-driven :

- **SSOT JSON-First (`assets/studio/cinematics/*.json`)** : `14` séquences couvrant l'ensemble des transitions S1–S3 (`stage_intro`, `s1..s3_boss_approach`, `s1..s3_boss_reveal`, `boss_defeated`, `stage_warp`, `dying_dive`, `dying_detonate`, `game_over`, `victory`) plus un exemple `SPLINE_KEYFRAMES` (`s1_boss_reveal_hero_spline`). Validées par `src/core/cinematicSchema.js` (`0 B` en `dist/`, garde stricte `durationSec >= MIN_TRANSITION_DWELL_SEC` ADR-0018) et compilées en `src/core/cinematicsBuiltin.js` (`4.0 KB` brut, parité SHA-256 CI via `task blender:cinematics:check`).
- **Évaluateur pur 60 Hz zéro-allocation (`src/core/cinematicPlayer.js`)** :
  - **`SPRING_PROFILE`** (défaut S1–S3) : délègue bit-exactement aux formules existantes (`0 ULP` drift `IBR2`, `0` violation ADR-0018).
  - **`SPLINE_KEYFRAMES`** : évalue sans allocation heap les courbes `LINEAR`, `SMOOTHERSTEP` et `CATMULL_ROM` en repère `WORLD`, `RELATIVE_SHIP` ou `RELATIVE_BOSS`, transmet `rollRadOverride` à `cameraDirector.js`, impose `applyCameraSafetyBounds` (`2,2 m` sol / `7,5 m` vaisseau) et émet de façon monotone les marqueurs `SIM_EVENT` (`COMMS_PUSH`, `SECTOR_BANNER`, `TRANSITION_VEIL`, `EXPOSURE_PULSE`, `DESATURATE`, `FOG_NEAR`, `AUDIO_*`, `TIME_SCALE`) dans `transitionDirector.js`.
- **Atelier Blender `5.3.0` (`IB Cinematics` — `ops_cinematics.py` + `export_cinematics.py`)** : stage 1:1 S1–S3, rig `IB_Cinema_Cam` + `IB_Cinema_Target` + focale `mm` 1:1 `vFOV` + `Roll`, import Timeline/NLA, marqueurs `SIM_EVENT`, gizmos sécurité `2,2 m / 7,5 m`, rigs articulés légers (ailes Arwing, tourelles Boss, 30 vertèbres Mecha-Boa), faune S3 `jungle_wildlife`, piste audio VSE synchro marqueurs et scrubbing live `< 20 ms` (`cinematic.scrub` durci `127.0.0.1` + token + rôle + rate-limit) connecté à `debugClock` WebGL2. Voir le [guide visuel pas-à-pas](../how-to/blender-studio-cinematics.md).
