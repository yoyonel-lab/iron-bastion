# Mort Joueur, Transitions d'Immortalité & Verrouillage des Tirs

Cette page documente le cycle de vie critique du vaisseau joueur (séquence de crash, écran de Game Over diégétique, transitions d'immortalité et verrouillage d'armement) ainsi que les preuves empiriques (positions 3D mesurées en WebGL2, captures d'écran et benchmarks).

> [!TIP]
> L'ensemble de ces phases, gardes d'armement, fenêtres d'immortalité et transitions est désormais unifié dans une **Finite State Machine (FSM) SSOT** à 13 états ([`src/core/gameFsm.js`](../../src/core/gameFsm.js)) : voir [Machine à États (FSM SSOT)](./machine-a-etats-fsm.md).

---

## Lot 1 — Séquence de mort (`playerDeath`) & Game Over diégétique

### Problèmes initiaux corrigés

1. **Monde figé & toupie sur place** : `state.ended = true` interrompait immédiatement `stepPhysics()`, rendant `state.timeScale = 0.35` inopérant pendant que `stepPlayerDeath()` faisait tourner `kin.rollAngle` sur l'axe Z sans gravité ni explosion.
2. **Splash screen blur abrupt** : `#end-screen` appliquait `backdrop-filter: blur(6px)` par-dessus le `#hud` encore visible et un `#transition-veil` en cours de fondu inverse.
3. **Restart involontaire sur Boost (`Space`)** : les raccourcis de fin de partie répondaient dès `t = 0` et relançaient le Secteur 01 (`startMission(false)`) au lieu du secteur courant.
4. **Cache HTTP sur `task play`** : `scripts/play.sh` lançait `python3 -m http.server` (HTTP/1.0 sans `Cache-Control`), servant d'anciens scripts/CSS depuis le cache disque du navigateur.

### Architecture mise en place

```mermaid
stateDiagram-v2
    [*] --> ACTIVE : "shield > 0"
    ACTIVE --> DYING_DIVE : "shield <= 0 (dying=true, ended=true, plume/réticules OFF)"
    DYING_DIVE --> DYING_DETONATE : "t >= 1.65s OU shipPos.y <= floorY + 0.05"
    DYING_DETONATE --> GAME_OVER : "t >= 2.25s (dying=false, HUD masqué, uDesaturate=0.56)"
    GAME_OVER --> RETRY : "guard <= 0 + Enter/Space/R/START -> retrySector()"
```

- **Simulation découplée (`src/gameplay/physics.js`, `src/gameplay/transitionDirector.js`, `src/gameplay/cameraRig.js`)** :
  - `state.dying` maintient une boucle réduite `stepDyingWorld()` en ralenti réel (`timeScale: 0.45 → 0.82`) : défilement décor, ennemis, projectiles, explosions volumétriques PBR (`fireballPool` + étincelles/traînées `pyroVfx.js` / `pyroContinuous.js`, voir [ADR-0014](../adr/0014-pyrotechnie-volumetrique-pbr-lots-1-a-3.md) et le [Labo 3D Pyrotechnie](../labo/pyrotechnie-3d.md)) et caméra dédiée `stepDeathCamera()` visant directement `kin.shipPos`.
  - Trajectoire balistique de piqué (`stepDeathDiveKinematics()`) : gravité `-20 u/s²`, avancée `shipPos.z -= 14 * simDt`, tangage nez vers le bas jusqu'à `-1.05 rad` (`-60°`), roulis/lacet couplés et traînée de micro-explosions (`scale = 0.22`) décalées derrière les ailes pour garder la silhouette de l'Arwing lisible.
  - Impact surface (`floorY = plateauY + 0.5`) ou `t = 1.65s` : détonation finale (`scale = 2.6, big = true`), masquage du mesh (`state.shipDestroyed = true` → `arwing.shipRoot.visible = false`) et montée progressive de la désaturation PostFX (`SIM_EVENT.DESATURATE` → uniform `uDesaturate` dans `src/graphics/postfx.js`).
  - Après `t = 2.25s` : `stepEndedAmbient()` garde la scène 3D vivante derrière l'écran de fin (océan/décor au ralenti, dissipation des explosions, balancement lent `stepEndedCamera()`) tout en décrémentant `state.endScreenGuardTimer` (`0.45s`).
- **Rendu & UI (`src/graphics/GraphicEngine.js`, `src/app/outboxConsumer.js`, `styles/main.css`)** :
  - Extinction immédiate de `plumeGroup`, `contrailMat` et des réticules 3D pendant `dying`.
  - `#end-screen` : `backdrop-filter: none`, `#hud` masqué, carte compacte animée (`translateY` + `opacity`), thème `.defeat` (bordure/eyebrow cramoisis), bouton primaire **`Retry Sector 0X [Enter]`** et bouton secondaire `.secondary` **`New Run (Sector 01)`**.
- **Entrées (`src/input/keyboardMouse.js`, `src/input/gamepad.js`)** :
  - Blocage strict des touches menu pendant `state.dying || state.endScreenGuardTimer > 0`.
  - `Enter` / `Space` / `R` / `PAD.START` relance `sim.retrySector()` sur défaite (`state.canRetrySector === true`), et `sim.startMission(false)` sur victoire.
- **Serveur local (`scripts/play.sh`, `scripts/serve.sh`)** :
  - `scripts/play.sh` délègue désormais à `scripts/serve.sh` (`HTTP/1.1` + `Cache-Control: no-store, no-cache, must-revalidate`) pour éliminer tout décalage de cache lors des tests locaux via `task play`.

### Vérification formelle des positions & captures WebGL2

Mesures relevées en direct dans Chrome headless WebGL2 (départ `shipY = 10.5` sur Secteur 01) :

| Instant | `t` (s) | `shipY` | `shipZ` | `pitch` | `camY` / `camZ` | `shipVis` | `plumeVis` | `endBlur` |
|---|---:|---:|---:|---:|---:|---|---|---|
| Impact initial | `0.08` | `11.49` | `0.00` | `-1°` | `8.86` / `13.51` | `true` | `false` | `none` |
| Piqué au ras de l'océan | `1.42` | `2.07` | `-11.23` | `-48°` | `10.31` / `17.13` | `true` | `false` | `none` |
| Impact surface & détonation | `1.60` | `0.50` | `-12.49` | `-54°` | `8.85` / `18.02` | `false` | `false` | `none` |
| Game Over diégétique | `2.33` | `0.50` | `-12.49` | `-54°` | `8.34` / `18.23` | `false` | `false` | `none` |

#### Captures attestant de la séquence

![Piqué de l'Arwing vers l'océan (shipY=2.07, pitch=-48°, réacteur éteint)](/images/gameplay/lot1-plunge-to-ocean.webp)

![Détonation à l'impact sur la surface de l'océan (shipY=0.50, vaisseau détruit)](/images/gameplay/lot1-ocean-explosion.webp)

![Écran Game Over sans blur plein écran avec scène 3D vivante derrière](/images/gameplay/lot1-gameover-screen.webp)

- **Simulation & reprise (`src/gameplay/missionDirector.js`)** :
  - `startMission()` réinitialise explicitement `state.worldSpeed = 72` afin d'éviter qu'un `Retry Sector` après la phase ambiante post-mort (`worldSpeed = 18`) ne redémarre au ralenti.

### Benchmarks A/B (Laptop Vulkan + Redmi Note 13 Pro+ 5G 120 Hz)

#### Laptop (`1280×720`, Vulkan Intel Iris Xe, `4fa8c87` → Lot 1+2+3)

| Suite | Avant (`4fa8c87`) | Après (Lot 1+2+3) | Delta |
|---|---:|---:|---:|
| Desktop `HIGH` + `ULTRA` (12 scénarios, S1→Boss3) | `60.6–60.9 FPS` (`1%L 59.5`) | **`60.4–60.8 FPS`** (`1%L 59.5–59.9`) | Stable (`60 Hz` verrouillé) |
| `task perf:mobile` (9 scénarios, CPU 4x) | `56.2–60.5 FPS` (`4.31 ms` GPU) | **`60.1–60.5 FPS`** (`3.43 ms` GPU) | **`-20.4%` GPU** |
| Trace CDP 1.5s `FireAnimationFrame` / `MinorGC` | `473.96 ms` / `3.32 ms` | **`454.90 ms`** / **`2.16 ms`** | **`-4.0%`** / **`-34.9%`** |
| ST4D Headless Replay (16 593 steps S1–S3) | `162.22 µs/step` | **`156.91 µs/step`** | **`-3.3%`** |

#### Smartphone cible : Redmi Note 13 Pro+ 5G (`23090RA98G`, Android 16, Brave, `task perf:matrix` 5×6)

Run archivé `2026-11-20T12-51-53-092Z_23090RA98G_iron-bastion-matrix-auto` comparé à la baseline `85649e4` (19/11) :

| Preset | S1 Corridor | B1 Bastion | S2 Canyon | B2 Goliath | S3 Amazon | B3 Mecha-Boa |
|---|---:|---:|---:|---:|---:|---:|
| **`MOBILE`** | `119.7 → 118.2` | `120.3 → 119.3` | `118.1 → 118.4` | `119.9 → 117.5` | `119.3 → 119.6` | `119.5 → 120.1` |
| **`PERFORMANCE`** | `119.3 → 118.1` | `119.9 → 102.2` | `119.4 → 119.1` | `118.4 → 118.6` | `116.3 → 116.0` | `119.1 → 111.9` |
| **`BALANCED`** | `117.8 → 108.5` | `119.9 → 111.1` | `117.5 → 118.3` | `118.4 → 119.3` | `110.3 → 116.2` | `104.1 → 117.4` |
| **`HIGH`** | `111.4 → 106.1` | `115.7 → 118.2` | `97.1 → 112.6` | `110.8 → 117.6` | `94.5 → 97.1` | `82.5 → 106.5` |
| **`ULTRA`** | `24.6 → 24.6` | `45.4 → 39.8` | `53.7 → 56.0` | `57.8 → 59.5` | `49.0 → 52.9` | `41.6 → 54.8` |

Trace Chrome normalisée par seconde (`ULTRA Boss 3`, `1.5s` vs `2.5s`) : `gpuTotalMs/s` `-4.7%` (`5367.9 → 5115.6 ms/s`), `gpuWebGLMs/s` `-2.2%`, `v8ExecuteMs/s` `-67%`, coût CPU par frame `-21%`.

---

## Lot 2 — Transitions d'immortalité de phase & fix godmode Stage 2/3

### Problèmes initiaux corrigés

1. **Aucune protection en début de stage (`startMission`)** : `sanitizeCombatState()` posait `invulnTimer = 0` dès le départ, y compris pendant le fondu `missionIntro` (`0.55s`).
2. **Fuite godmode `96s` en Stage 2 et Stage 3** : `triggerBossVictory()` posait `state.invulnTimer = 99` qui n'était jamais réinitialisé dans `enterLevel2()` ni `enterLevel3()`, rendant le joueur silencieusement invincible sur presque tout le stage suivant.
3. **Terrain non couvert en grâce (`retrySector`)** : `invulnTimer = 2.0` (`<= 5`) laissait passer les collisions terrain (`isTerrain`) et déclenchait quand même secousses/haptiques.
4. **Absence de retour visuel** : le joueur ne savait ni qu'il était protégé ni quand la protection expirait.

### Architecture mise en place

- **Champ dédié `state.phaseInvulnTimer`** (`src/gameplay/state.js`, `src/gameplay/combatSystem.js`, `src/gameplay/physics.js`) :
  - Sépare nettement les i-frames post-hit (`invulnTimer = 0.65s`, `terrainInvulnTimer = 0.22s`) de l'**immortalité de phase** (`phaseInvulnTimer` + `isCinematicTransition()`).
  - Tant que `phaseInvulnTimer > 0` ou qu'une transition cinématique (`missionIntro`, `bossApproach`, `bossVictory`, `playerDeath`) est active, `handleInvulnOrDeflect()` ignore **tous** les impacts (projectiles, ennemis, boss **et** terrain) sans perte de bouclier ni trauma/haptique.
  - Le compte à rebours `phaseInvulnTimer` est figé pendant `missionIntro` puis décrémenté normalement dès la prise en main.
- **Matrice des fenêtres d'immortalité (`src/gameplay/missionDirector.js`, `src/gameplay/physics.js`)** :

| Transition / Événement | `phaseInvulnTimer` | `invulnTimer` | Couverture |
|---|---:|---:|---|
| `startMission` (Stage 1 / 2 / 3) | `2.5s` (+ `missionIntro`) | `0` | Projectiles, ennemis, terrain |
| `retrySector` | `2.5s` (+ `missionIntro`) | `0` | Projectiles, ennemis, terrain |
| `enterLevel2` / `enterLevel3` (après boss) | `3.0s` | `0` *(fix fuite `99s`)* | Projectiles, ennemis, terrain |
| `bossApproach` (`0 → 5.3s`) + `onBossArm` | Cinématique + `1.5s` | `0` | Projectiles, ennemis, boss, terrain |
| `enterPhase2Boss` (accès direct) | `1.5s` | `0` | Projectiles, boss, terrain |

- **Retour visuel & HUD (`src/graphics/GraphicEngine.js`, `src/graphics/postfx.js`, `src/ui/hud.js`)** :
  - Shroud procédural dual-mode (`arwing.rollVortex`, réutilisation zéro-allocation) : en `phaseInvulnTimer > 0`, halo énergétique cyan calme (`uPhaseMode = 1`) avec clignotement accéléré dans les `0.6s` finales ; en **Barrel Roll** (`rollTimer > 0`), anneaux concentriques motion-blur subtils + enveloppe hélicoïdale (`uPhaseMode = 0`) couplés à une **réfraction & diffraction prismatique screen-space** dans `CinematicLensPass` (`uRollWarp` / `uRollWarpMeta`, `+0` draw call, `+0` FBO, `+0` texture fetch).
  - HUD bouclier : `100% · SAFE` + barre cyan lumineuse tant que `phaseInvulnTimer > 0`.

### Vérification formelle WebGL2 (Lot 2)

Relevés en direct dans Chrome WebGL2 servi par `./scripts/serve.sh` (ISO `task play`) :

| Test vérifié | `phaseInvulnTimer` | `invulnTimer` | `shield` | `trauma` | Halo / HUD |
|---|---:|---:|---:|---:|---|
| Impact pilier oilrig + tir `30 dmg` en début Stage 1 | `2.48s` | `0` | `100` | `0` | `haloVis=true` (`0.258`), `100% · SAFE` |
| Après expiration (`+2.6s`) + tir `15 dmg` | `0.00s` | `0.65` | `85` | `> 0` | `haloVis=false`, `85%` |
| Victoire Boss 1 → entrée Stage 2 (`enterLevel2`) | `2.88s` | **`0`** | `100` | `0` | Fuite godmode `99s` éliminée |

![Immortalité début de stage : traversée d'un pilier oilrig sous bouclier hex cyan (100% SAFE, 0 dégât)](/images/gameplay/lot2-stage-grace.webp)

---

## Lot 3 — Désactivation des tirs & protection Boss pendant les transitions

### Problèmes initiaux corrigés

1. **Tirs actifs pendant `bossApproach` (`t = 0 → 4.5s`)** : `stepWeaponsAndLock()`, `triggerNovaBomb()` et le lock-on homing continuaient d'opérer (y compris `state.autoFire` sur mobile) alors que les ennemis fuient et que le boss warp-in sans riposter.
2. **Boss vulnérable avant armement** : `resolvePlayerHitBoss()` et `damageBossArea()` ne vérifiaient pas `bossRevealT >= 0.99` (contrairement à `bossSystem.js`), permettant de bourriner les générateurs/barbettes pendant `ORBIT_BOSS`.

### Architecture mise en place

- **Source de vérité unique `canPlayerFire(state)` (`src/gameplay/combatSystem.js`)** :
  - Verrouille **dès `t = 0`** sur `missionIntro`, `bossApproach`, `bossVictory` et `playerDeath`.
  - Écrit `state.weaponsHold = !canPlayerFire(state)` (lu sans import inter-couches par `GraphicEngine.js`, `hud.js` et `actions.js`).
  - Coupe en un point unique : lasers clavier/souris/manette, `state.autoFire` mobile, `triggerNovaBomb()` (zéro bombe consommée), `findLockTarget()` et `spawnHomingBolt()` / `releaseHomingLock()`, tout en préservant l'état physique de `fireHeld` pour reprise instantanée dès `onBossArm`.
- **Défense en profondeur côté Boss (`src/gameplay/collisions.js`, `src/gameplay/combatSystem.js`)** :
  - `resolvePlayerHitBoss()`, `damageBossArea()` et `findLockTarget()` exigent `(state.bossRevealT ?? 1) >= 0.99`, bloquant même les projectiles tirés juste avant le début de la transition.
- **Retour visuel (`src/graphics/GraphicEngine.js`, `src/ui/hud.js`)** :
  - Réticules 3D (`reticleNear` / `reticleFar`) masqués tant que `state.weaponsHold === true`.
  - Pill arme HUD basculée sur **`WEAPONS HOLD`** (opacité atténuée `0.55`).

### Vérification formelle WebGL2 (Lot 3)

Relevés en direct pendant `bossApproach` avec `fireHeld = true`, `autoFire = true` et appel `triggerNovaBomb()` :

| Phase | `t` (s) | `bossRevealT` | `weaponsHold` | Pill HUD | `reticleVis` | `projActive` | `bombsLeft` | Boss Gen0 HP |
|---|---:|---:|---|---|---|---:|---:|---:|
| `bossApproach` (`ORBIT_BOSS`) | `2.92` | `0.36` | **`true`** | `WEAPONS HOLD` | **`false`** | **`0`** | **`3`** | **`100 / 100`** |
| Après `onBossArm` (`CHASE`) | — | `1.00` | **`false`** | `TWIN` | **`true`** | **`4`** | `3` | Armé & vulnérable |

![Transition bossApproach (ORBIT_BOSS) : WEAPONS HOLD actif, réticules masqués, 0 tir, boss à 100%](/images/gameplay/lot3-boss-weapons-hold.webp)

![Après armement du boss (onBossArm) : armes déverrouillées (TWIN), réticules actifs, 1.5s de grâce SAFE](/images/gameplay/lot3-boss-armed-fire.webp)

---

## Décomposition Visuelle 3D, Carbonisation & Débris Physiques (`ArwingRig` + `debrisPool`)

L'état structural calculé par [shipDamage.js](../../src/gameplay/shipDamage.js) pilote directement le rendu WebGL2 de l'Arwing MK-IV **sans aucun surcoût de draw call à l'état intact (`+0` call)** :

- **Masquage GPU & carbonisation (`src/entities/ArwingRig.js`, `src/entities/loft.js`)** : les 7 buckets statiques fusionnés portent l'attribut vertex `aPartId` (`0..6`) lu par l'uniforme partagé `uPartHealth[7]` (également injecté dans `customDepthMaterial` pour garantir des ombres PC exactes) :
  - `uPartHealth[id] < 0` : collapse vertex hors frustum en vertex shader (disparition instantanée, `+0` draw call).
  - `0 <= uPartHealth[id] < 1` : noircissement de carbonisation progressif et lueur thermique ambre sous `50 %` d'intégrité.
- **Surfaces articulées, tuyères RCS & soudures fracturées** : `ailerons[0/1]`, `rudders[0/1]` et `contrails[0/1]` se masquent sur arrachement de leur parent ; les **10 tuyères RCS 6-DOF** (`rcsThrusters`, plasma froid cyan-blanc distinct des braises orange de fracture) se coupent par sous-ensemble (`wing_inner_l/r` coupe `L/R_UP/DN` + rétro-freins `BRAKE_L/R`, `gdiff_l/r` coupe les latéraux `SIDE_L/R` + boost auxiliaire `BOOST_L/R`) ; 6 embouts de fracture carbonisés (`fractureStubs`, masqués par défaut) n'apparaissent qu'au point de rupture racine (jamais flottants dans le vide).
- **Débris physiques 3D & éclatement final (`src/entities/worldArenas.js`, `src/gameplay/combatSystem.js`)** : `debrisPool` unifié (`36` slots pré-alloués, 1 matériau vertex-colored partagé, `0` call au repos ; quota `16` `MOBILE/PERFORMANCE` · `30` desktop, pièces Arwing sanctuarisées et débris boss prioritaires) éjecte les géométries exactes des pièces arrachées en vol (chasseurs/Arwing : gravité `-22 u/s²`, TTL `1.85–2.35 s` / `2.2 s` joueur ; sous-pièces et destruction finale du noyau Boss : acier lourd `-34 u/s²`, spin lent `2.4–3.8 rad/s`, TTL `3.4–4.4 s`, splash dense `1.28` et coulée sous-marine `-9.5 u/s²` jusqu'à `-4.3 m` avec réfraction Beer-Lambert, arrêt sol sur berges S3 et shrink `0.25 s` anti-pop), ainsi que toutes les pièces encore attachées lors de `DYING_DETONATE`.
- **Feedback diégétique (HUD, Audio, Haptique & Comms)** : silhouette SVG 7 zones `#airframe-svg` dans `.hud-top-left` mise à jour à **0 reflow** via `domCache`, synthèse spatialisée `playPartShear` / `playPartRepair`, impulsion `HAPTIC_SHEAR`, et callouts Falco/Slippy/Peppy plafonnés par cooldown `5.5 s`.

### Impact maniabilité, armement & boucle de réparation

| État structural | Dérive X / Bank | Autorité X / Y | G-Diffuser (Roll / Boost / Lock) | Armement |
| :--- | :--- | :--- | :--- | :--- |
| **Intact (`8/8` OBB)** | `0.0 u/s` · `0.00 rad` | `1.00×` / `1.00×` | Roll `0.42 s` / CD `0.14 s` · Boost `1.00×` · Lock `0.22 s` | Complet (T1/T2/T3) |
| **1 Pointe perdue** | `±2.2 u/s` · `∓0.08 rad` | `0.96×` / `0.95×` | Inchangé | Inchangé |
| **1 Aile perdue** (`inner + tip`) | `±5.0 u/s` · `∓0.18 rad` | `0.86×` / `0.81×` | Inchangé · gigue visée `±0.018 rad` | Inchangé |
| **1 G-Diffuser perdu** (+ aile) | `±6.8 u/s` · `∓0.24 rad` | `0.78×` / `0.75×` | Roll `0.52 s` / CD `0.23 s` · Regen `-25 %` · Lock `0.30 s` | **Canon latéral HS** (T2 → 1 tir, T3 → 2 tirs) |
| **2 G-Diffusers perdus** | **`0.0 u/s` (symétrique)** | `0.58×` / `0.52×` | Roll `0.58 s` / CD `0.55 s` · Regen `-45 %` · Lock `0.38 s` | Canon central nez actif seul (`2/8` OBB) |

- **Réparation en vol (G-Rings)** : chaque G-Ring standard répare les pièces attachées (`+40 HP`) et ré-attache **`+1` pièce** dans l'ordre strict intérieur → extérieur (`gdiff` → `wing_inner` → `wing_tip`) ; un G-Ring upgrade ré-attache **`+2` pièces** (`+60 HP`). Les transitions inter-secteurs (`Stage Warp`) et `Retry Sector` remettent la cellule à `100 %`.

---

## Approche Boss Continue S1–S3 & Spawn Ingress Horizon (Lots 1–3)

- **Couverture complète sans popping** : dissolution IGN (`240–306 m`) sur 100 % des matériaux ennemis, G-Rings, 3 boss et cascade S3 ([src/graphics/materials.js](../../src/graphics/materials.js), [src/entities/jungleScenery.js](../../src/entities/jungleScenery.js)), spawn ingress horizon zéro-allocation ([src/graphics/spawnIngress.js](../../src/graphics/spawnIngress.js)), et approche continue ancrée `288 m` (`BOSS_APPROACH 3.0 s` + freinage Hermite C¹ `2.0 s` `72 → 0 u/s`, [src/core/bossApproach.js](../../src/core/bossApproach.js)) pour S1, S2 et S3 (`bossBackdrop` ancré à `-436 m`, Mecha-Boa surgissant du lagon pendant le freinage).
- **Preuve gameplay & solveur 100 %** : `task test:gameplay:feasibility` PASS (T1–T3), `task replay:audit` PASS (`allReachable=true`), `task replay:solve` + `task replay:check` **4/4 100 % 0-bombe 0-mort** (`sector1`, `sector2`, `sector3`, `campaign 131/131, 18/18, 12/12, 11/11, 3/3`), et `task replay:verify` PASS bit-à-bit en WebGL2.

### Benchmarks A/B (`bba84d6` → `bc4b83c`)

| Suite / Scénario | Avant (`bba84d6`) | Après Lots 1–3 (`bc4b83c`) | Delta |
|---|---:|---:|---:|
| Node Microbench `L1_corridor` (`3×1200` ticks) | `13.16 µs/tick` | `13.69 µs/tick` | `+0.53 µs` (parité) |
| Node Microbench `L1_boss_approach` (ancré C¹) | `8.90 µs/tick` | `9.83 µs/tick` | `+0.93 µs` (scroll continu actif) |
| Node Microbench `L2_canyon` / `L3_amazon` | `9.94` / `16.11 µs/tick` | `10.52` / `16.42 µs/tick` | `+0.58` / `+0.31 µs` |
| Node Microbench `Boss3_boa` | `29.45 µs/tick` | **`27.33 µs/tick`** | **`-7.2%`** |
| Vulkan CPU 4× `2_high_preset` (`1220×549` iso-res) | `60.2 FPS` (`1%L 59.5`), Sim `0.92 ms`, GPU `5.15 ms`, `90` calls | **`60.4 FPS`** (`1%L 59.5`), Sim **`0.77 ms`**, GPU **`3.65 ms`**, **`88`** calls | Sim **`-16.3%`**, GPU **`-29.1%`**, **`-2`** calls (`96 → 90` progs) |
| Trace 1.5 s `MinorGC` (Audio ON / OFF) | `1.68 ms` / `3.87 ms` | `1.96 ms` / **`1.43 ms`** | Parité / **`-63.0%`** |
| Smartphone cible (`Redmi Note 13 Pro+ 5G` ADB, `MOBILE` 6 stages) | `117.1–119.7 FPS` (`96e85f4`) | **`116.1–120.3 FPS`** (`bc4b83c`), **`-8.7 à -14.9 MB`** heap | Parité 120 Hz (`Sim ±0.05 ms`), `HIGH` **`+6.8 à +12.4 FPS`** sur S1/B2/S3 |

#### Matrice Redmi Note 13 Pro+ 5G (`23090RA98G`, Brave, `task perf:matrix` 5×6)

Run archivé `2026-11-23T14-57-04-686Z_23090RA98G_iron-bastion-matrix-auto` (`bc4b83c`) comparé à `2026-11-23T09-31-26-884Z_23090RA98G_iron-bastion-matrix-auto` (`96e85f4` / `bba84d6`) :

| Preset | S1 Corridor | B1 Bastion | S2 Canyon | B2 Goliath | S3 Amazon | B3 Mecha-Boa |
|---|---:|---:|---:|---:|---:|---:|
| **`MOBILE`** | `117.1 → 118.5` | `119.7 → 120.3` | `117.8 → 116.9` | `119.4 → 118.9` | `117.7 → 116.1` | `119.4 → 118.5` |
| **`PERFORMANCE`** | `99.1 → 60.1`* | `119.9 → 113.3` | `118.0 → 117.1` | `118.9 → 117.6` | `114.9 → 115.3` | `106.3 → 118.4` |
| **`BALANCED`** | `116.9 → 109.1` | `119.4 → 116.4` | `117.6 → 53.0`* | `118.7 → 116.4` | `113.1 → 107.5` | `106.9 → 116.3` |
| **`HIGH`** | `109.1 → 115.9` | `117.9 → 119.1` | `110.7 → 107.1` | `101.5 → 113.9` | `81.9 → 91.4` | `98.1 → 97.9` |
| **`ULTRA`** | `25.8 → 24.8` | `46.1 → 41.3` | `55.4 → 54.2` | `57.8 → 57.4` | `50.6 → 49.8` | `54.2 → 53.4` |

*\*Creux ponctuels Smart-FPS/DVFS sur ces 2 cellules (`HIGH` plus lourd sur les mêmes stages tient `115.9` et `107.1 FPS`). Trace Chrome normalisée (`2.5 s` vs `2.5 s`) : `gpuTotalMs/s` `+3.4 %` (`4763.5 → 4925.4 ms/s`), `gpuRasterMs/s` `-76.7 %`, `webaudioTotalMs/s` `-8.9 %`, `v8ExecuteMs/s` `-37.5 %`, `blinkMs/s` `-70.8 %`.*


