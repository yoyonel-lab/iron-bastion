# Collisions, Physique SAT/MTV & Debug ST4D

Comprendre la séparation stricte entre le **Moteur Physique** (SSOT mathématique/géométrique), la **Simulation Gameplay** et le **Rendu Debug ST4D 3D** (`F4`) dans **Iron Bastion**.

> [!TIP]
> Pour inspecter les couloirs, volumes de collision et trajectoires figées en 3D temps réel, ouvrez [Labo : Cartographie Spatio-Temporelle 3D](../labo/cartographie-spatiotemporelle-3d.md) ou pressez `F4` en vol.

## 1. Architecture SSOT des collisions (`src/physics/`)

Toute détection et résolution de collision est centralisée dans trois modules purs découplés du rendu Three.js :

```mermaid
flowchart LR
  DATA["src/physics/entityHitboxes.js<br/>OBSTACLE_CLASS (5 classes)<br/>13 types décors S1/S2/S3<br/>SCENERY_BROADPHASE"] --> GEO["src/physics/geometry.js<br/>OOBBox · AABox · YawBox · Sphere · Segment<br/>SAT 15 axes + MTV"]
  GEO --> PHYS["src/physics/PhysicsEngine.js<br/>Balayage sous-ticks + Solveur MTV<br/>Réactions dynamiques décors (0-GC)"]
  DATA --> DBG["src/graphics/st4dDebugOverlay.js<br/>Overlay 3D F4 (boîtes colorées par classe<br/>+ tubes ouverts alpha temporel)"]
  GEO --> DBG
  PHYS --> SIM["src/gameplay/physics.js<br/>sector · combat · collisions · boss"]
  BOA["src/physics/boaKinematics.js<br/>Cinématique serpent Mecha-Boa"] --> SIM
```

- **Rétro-compatibilité** : [src/core/hitboxes.js](../../src/core/hitboxes.js) ré-exporte les primitives, `OBSTACLE_CLASS`, `OBSTACLE_CLASS_SPEC` et descripteurs canoniques de [src/physics/geometry.js](../../src/physics/geometry.js).
- **Identité stricte `Debug == Physique == Gameplay == ST4D`** : `PhysicsEngine.js`, `st4dDebugOverlay.js` et `st4dModel.js` consomment tous `forEachObstacleHitbox`, `getObstacleClassSpec` et `obbIntersectsYawBox`.

### Classes physiques d'obstacles (`OBSTACLE_CLASS`)

Les décors du couloir ne sont pas équivalents : une infrastructure acier (`oilrig`, `bridge`) cisaille et repousse durement, alors qu'un radeau fluvial (`raft`/`pirogue`) glisse sous le choc et qu'une cime de palmier (`islet` couronne) freine à peine.

```mermaid
flowchart TD
  OBS["Impact décor (forEachObstacleHitbox)"] --> CLS{"OBSTACLE_CLASS"}
  CLS -->|"heavy_structure"| HS["Acier / Béton (oilrig, bridge, bastion)<br/>Rebond 1.0× · Sévérité aile 1.0 · Statique"]
  CLS -->|"rock_terrain"| RT["Roche / Falaise (butte, boulder, seastack, cliff, arch, waterfall)<br/>Rebond 0.95× · Sévérité aile 0.90 · Statique"]
  CLS -->|"timber_structure"| TS["Bois / Pilotis (carbet, snag, tronc islet)<br/>Rebond 0.68× · Sévérité aile 0.55 · Sway amorti"]
  CLS -->|"floating_vessel"| FV["Embarcation flottante (raft, pirogue)<br/>Rebond 0.45× · Sévérité aile 0.25 · Buoyant Push + roulis"]
  CLS -->|"foliage_canopy"| FC["Feuillage (couronne palmier islet)<br/>Rebond 0.22× · Sévérité aile 0.05 · Sway léger"]
```

| Classe (`OBSTACLE_CLASS`) | Décors couverts (S1 / S2 / S3) | Rebond MTV | Trauma / Jolt | Sévérité aile (`partDamageSeverity`) | Réaction dynamique décor | Couleur F4 |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| **`heavy_structure`** | `oilrig`, `bridge` (+pylônes), `bastion` | `1.00×` | `1.00×` | `1.00` | `static` | `#fb923c` orange |
| **`rock_terrain`** | `seastack`, `butte` (3 niveaux), `boulder`, `canyoncliff`, `junglearch`, `islet` (butte), `waterfall` (parois) | `0.95×` | `0.95×` | `0.90` | `static` | `#ea580c` terracotta |
| **`timber_structure`** | `carbet` (hutte + ponton OBB pivotés), `snag` (2 troncs pivotés), `islet` (tronc) | `0.68×` | `0.72×` | `0.55` | `sway` (inclinaison amortie) | `#facc15` or |
| **`floating_vessel`** | `raft`, `pirogue` (OBB pivotée) | `0.45×` | `0.50×` | `0.25` | `buoyant_push` (dérive X + tangage/roulis sur eau) | `#38bdf8` bleu ciel |
| **`foliage_canopy`** | `islet` (couronne palmier) | `0.22×` | `0.30×` | `0.05` | `sway` (frémissement léger) | `#4ade80` vert |

### Décomposition Multi-OBB de l'Arwing joueur (8 OBBs + Broadphase `O(1)`)

L'ancienne OBB monolithique (`63.6 u³`) est remplacée par une hiérarchie à 2 niveaux dans [entityHitboxes.js](../../src/physics/entityHitboxes.js) (`SHIP_HITBOX_PARTS`) et [geometry.js](../../src/physics/geometry.js) (`createShipCompoundObb`) :

```mermaid
flowchart TD
  BROAD["Enveloppe Broadphase O(1)<br/>shipCompound.broad (recalculée si aile perdue)"] -->|"Rejet rapide si séparé"| SKIP["0 test SAT supplémentaire"]
  BROAD -->|"Chevauchement"| CORE["Noyau critique (×1.0)<br/>nose · fuselage"]
  BROAD -->|"Chevauchement"| GDIFF["Lames G-Diffuser (×0.90)<br/>gdiff_l · gdiff_r (±12.6°)"]
  BROAD -->|"Chevauchement"| WINGS["Ailes delta balayées (×0.75 / ×0.60)<br/>wing_inner_l/r · wing_tip_l/r (désactivables via setShipPartActive)"]
```

- **-83 % de volume fantôme** (`63.6 u³ → ~10.1 u³`) : l'air vide devant les ailes en flèche ne déclenche plus de collision.
- **Prêt pour la perte progressive d'ailes** : chaque sous-OBB porte `id`, `group`, `critical`, `damageScale`, `active` ; `setShipPartActive('right_wing_tip', false)` retire instantanément sa collision, rétrécit la broadphase et la masque en `F4`.
- **Surlignage localisé en `F4`** : seule la ou les sous-OBB réellement en contact passent en rouge `#ff2e4c`.

### Hitboxes & Hurtboxes Multi-Zones des 9 Classes Ennemies (`ENEMY_HITBOXES`)

Chaque classe ennemie remplace l'ancienne sphère unique (`e.radius`) par des sous-OBB orientées déclarées dans [entityHitboxes.js](../../src/physics/entityHitboxes.js) (`forEachEnemyHitbox`), mises à l'échelle par `e.baseScale` (bug d'écrasement d'échelle S3 corrigé dans [GraphicEngine.js](../../src/graphics/GraphicEngine.js)) et filtrées par sphère broadphase `O(1)` :

```mermaid
flowchart TD
  BOLT["Tir joueur (segment prevPos -> currPos)<br/>ou Arwing 8-OBB"] --> BP{"Broadphase sphère O(1)<br/>getEnemyBroadphaseRadius(e)"}
  BP -->|"Hors rayon"| MISS["Rejet immédiat"]
  BP -->|"Dans rayon"| NP["Itération forEachEnemyHitbox(e)<br/>obbIntersectsSegmentT (plus proche t)"]
  NP -->|"weakpoint (#fde047 or)"| WP["Dégâts ×1.5 · Étincelle critique<br/>ex: cœur cyan Mygale, œil XFoil, cockpit Gunship"]
  NP -->|"body (couleur classe)"| BD["Dégâts ×1.0 · Impact standard<br/>ex: châssis Mygale, coque Frigate"]
  NP -->|"limb (#94a3b8 gris)"| LB["Dégâts ×0.65 · Impact réduit<br/>ex: 4 pattes articulées Mygale, ailes/rotors"]
  NP -->|"Air vide entre pattes / sillages"| PASS["Passe à travers (0 dégât fantôme)"]
```

| Classe ennemie | Échelle `baseScale` | Point faible (`×1.5` or) | Corps (`×1.0`) | Membres / Ailes (`×0.65` gris) | Exclusions / Spécificités |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **`cayman` (Mecha-Mygale)** | `1.22×` | `core` (dôme plasma dorsal) | `chassis`, `mandibles` | `leg_upper_0..3` + `leg_lower_0..3` (8 OBBs coudées) | **Arche sous le ventre & espaces entre pattes traversables**, `spiderLift` synchronisé |
| **`xfoil`** | `1.00×` | `eye` | `core` | `foil_diag_a/b` (±35.5°) | Encoches V vides non-solides |
| **`skimmer`** | `1.00×` | `canopy` | `bridge`, `pontoon_l/r` | — | **Sillage d'eau (`z > 2`) exclu** |
| **`frigate`** | `1.00×` | `dorsal_fin` | `hull` | `ventral_fin`, `pod_l/r` | Silhouette plate + ailerons dédiés |
| **`crawler`** | `1.00×` | `visor` | `turret`, `hull` | — | **Sillage exclu** |
| **`gunship`** | `1.00×` | `cockpit` | `hull` | `wing_l/r`, `rotor_l/r` | Rotors larges latéraux (`×0.65`) |
| **`interceptor`** | `1.00×` | `eye` | `core` | `wing_l/r` (flèche inversée ±42°) | Ailes en flèche avant orientées |
| **`wasp` (Toucan / Ara)** | `1.26×` / `1.24×` | `beak_head` / `head` | `body` | `wing_l/r` (profil dédié par `variant`) | Correction `rig.rotation.y = π` |
| **`piranha` (Mecha-Caïman)** | `1.24×` | `jaw_head` (mâchoire) | `torso` | `fin_l/r` | **Sillage d'eau exclu** |

### Descripteurs et primitives unifiés

| Cible | Forme & Primitive | Règles / Réponse | Source |
| :--- | :--- | :--- | :--- |
| **Vaisseau joueur** (`SHIP_HITBOX_PARTS`) | **8 `OOBBox` orientées** (`nose`, `fuselage`, `gdiff_l/r`, `wing_inner_l/r`, `wing_tip_l/r`, `~10.1 u³`) + broadphase `O(1)` (`SHIP_HITBOX`) | Orientées par `currAttitudeQuat × currRollQuat × localQuat`, remontée `getLastHitPart()`, hooks `setShipPartActive` | [entityHitboxes.js](../../src/physics/entityHitboxes.js), [geometry.js](../../src/physics/geometry.js) |
| **Décors solides S1/S2/S3** (13 types classés) | `OOBBox` vaisseau vs `AABox` / `YawBox` (OBB pivotée `rotY`), balayage sous-ticks `[0.25, 0.5, 0.75, 1.0]` | `damagePlayer(dmg, true, 'terrain', pos, traumaScale)` (`terrainInvulnTimer = 0.22 s`, non bloqué par `rollTimer`), **MTV** (`MAX_MTV_PASSES = 3`) modulé par `reboundScale` + réaction `buoyant_push`/`sway` | [entityHitboxes.js](../../src/physics/entityHitboxes.js), [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Tirs ennemis → Joueur** | `obbIntersectsSegment(shipObb, prevPos, currPos, 0.45)` | `damagePlayer(11)` (`projectile` ou `boss_bolt` si phase boss ; `invulnTimer = 0.65 s`, dévié avec `AUDIO_DEFLECT` + micro-shake `0.18` si `rollTimer > 0`) | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Ennemis → Joueur** (abordage) | Broadphase sphère `O(1)` → 8 OBBs Arwing vs multi-OBB ennemi (`forEachEnemyHitbox`) | `damagePlayer(18, false, 'enemy')`, destruction instantanée + shake/haptique `enemy` ; arche sous les pattes Mygale traversable | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js), [combatSystem.js](../../src/gameplay/combatSystem.js) |
| **G-Rings → Joueur** | `obbIntersectsSphere(shipObb, r.currPos, 2.0)` | `+500` score, `+28` shield, upgrade laser optionnel | [combatSystem.js](../../src/gameplay/combatSystem.js) |
| **Tirs joueur → Ennemis / Boss** | Ennemis : `raycastPlayerBoltEnemy` (`obbIntersectsSegmentT`, plus proche `t`) ; Boss : `segmentIntersectsSphere` | Multiplicateurs ennemis : `weakpoint ×1.5`, `body ×1.0`, `limb ×0.65` ; Boss `shieldGens 4.6`, `bridgeCore 4.8`, `barbettes 2.6` — zéro tunneling à `198 u/s` | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js), [collisions.js](../../src/gameplay/collisions.js) |
| **Rayon / Corps Boss → Joueur** | `obbIntersectsSegment` (rayon `9.0` ou `7.5` Boa) ; `obbIntersectsSphere` tête/anneaux Boa | `damagePlayer(16)` (`boss_beam`, cooldown `0.35 s`) ; `applyBoaBodyImpact` `damagePlayer(14..20)` (`boss_physical`, cooldown `0.55 s`, knockback `±24 X / ±16 Y u/s`) | [bossSystem.js](../../src/gameplay/bossSystem.js) |

### Réponse multi-axes aux impacts (`IMPACT_SPEC` & trauma zéro-latence)

Tout contact joueur alimente de façon uniforme le tremblement caméra, le sursaut de cellule (`shipJolt`) et l'haptique via `IMPACT_SPEC` ([combatSystem.js](../../src/gameplay/combatSystem.js)) :

| Type d'impact | Trauma | Sursaut cellule (`shipJolt`) | Événement haptique (`outbox`) | Déclencheur principal |
| :--- | :--- | :--- | :--- | :--- |
| `terrain` | `0.82` | `0.28 u` | `HAPTIC_IMPACT` | Portiques `oilrig` / `bridge` / `junglearch` ([sector.js](../../src/gameplay/sector.js)) |
| `enemy` | `0.76` | `0.25 u` | `HAPTIC_IMPACT` | Abordage vaisseau ennemi ([combatSystem.js](../../src/gameplay/combatSystem.js)) |
| `boss_physical` | `0.88` | `0.34 u` | `HAPTIC_IMPACT` | Tête / anneaux Mecha-Boa + recul vélocité ([bossSystem.js](../../src/gameplay/bossSystem.js)) |
| `boss_beam` | `0.80` | `0.26 u` | `HAPTIC_IMPACT` | Rayon central boss ([bossSystem.js](../../src/gameplay/bossSystem.js)) |
| `boss_bolt` | `0.68` | `0.22 u` | `HAPTIC_DAMAGE` | Projectile émis en phase boss (`fromBoss`) |
| `projectile` | `0.58` | `0.18 u` | `HAPTIC_DAMAGE` | Tir ennemi corridor |

- **Latence 0-tick** : [physics.js](../../src/gameplay/physics.js) exécute `cameraRig.stepCorridorCamera` *après* `sector.stepScenery`, `bossSystem` et `combatSystem` pour intégrer immédiatement le `trauma` du tick courant.
- **Oscillation quadratique & vecteurs pré-alloués** : `stepCameraShake` ([cameraRig.js](../../src/gameplay/cameraRig.js)) échantillonne `perlin1D` à `26 Hz` (`tAmp = min(1, trauma * 1.45)`, carré `tSq`), produit une rotation (`maxRad = 0.031416 rad`), un décalage caméra `kin.camShake` (`(0.85, 0.70, 0.45) u` max) et un sursaut opposé à `hitPos` sur `kin.shipJolt` amorti exponentiellement (`-16/s` sous trauma, `-18/s` au repos). [GraphicEngine.js](../../src/graphics/GraphicEngine.js) interpole `camPrevShake → camShake` et `shipPrevJolt → shipJolt` à chaque frame rendue sans allocation GC.
- **Continuité pendant l'invulnérabilité et le tonneau** : `handleInvulnOrDeflect` préserve les rebonds et impacts sans double perte de bouclier — rebond décor sous `terrainInvulnTimer` (`×0.35`), choc ennemi/boss sous `invulnTimer` ou roulis (`×0.50`), et déviation de projectile sous `rollTimer` (`trauma +0.18`, `HAPTIC_LOCK`).

---

## 2. Résolution des instabilités OBB / AABB (SAT 15 axes + MTV)

### Pourquoi l'ancien solveur était instable

1. **Bug d'epsilon non normalisé sur axes croisés** : dans l'ancien `isSeparatingAxis`, un axe produit vectoriel `u_i × e_j` presque colinéaire (`lenSq >= 1e-10`, donc `len` proche de `1e-5`) gardait une tolérance fixe `+ 1e-5` non mise à l'échelle par `len`. Cela dilatait la boîte jusqu'à `1e-5 / 1e-5 = 1.0 u` fantôme quand l'Arwing volait à plat.
2. **Rebond heuristique aveugle (`±0.45 u`)** : sans Vecteur de Translation Minimale (MTV), une collision latérale sur tablier pouvait repousser verticalement, ou laisser l'OBB (`7.18 u`) coincée plusieurs ticks dans un pilier.

### Pipeline mathématique normalisé actuel

1. **Broadphase AABB en `O(1)`** : `obbIntersectsAabb` projette d'abord l'OBB sur les 3 axes monde `(1,0,0)`, `(0,1,0)`, `(0,0,1)` (rejet immédiat si séparation).
2. **15 axes SAT strictement normalisés** :
   - Axes croisés quasi-parallèles (`lenSq < 1e-8`) ignorés proprement (redondants avec les axes de faces).
   - Fast-path booléen (`!outMtv`) : si `dist <= rSum`, retour `true` sans `Math.sqrt` ni division ; sinon test mis à l'échelle `dist - rSum <= SAT_EPS * Math.sqrt(lenSq)` (`SAT_EPS = 1e-6`).
   - Calcul MTV (`outMtv`) avec biais anti-bascule arête/face (`EDGE_BIAS = 1e-4`).
3. **Séparation itérative compatible rail `shipPos.z = 0`** :
   - Jusqu'à `MAX_MTV_PASSES = 3` passes à `t = 1.0` pour résoudre les chevauchements multiples (pilier + tablier).
   - Si impact frontal pur (`|nz| >= 0.75`), choix de l'échappement XY minimal (`penY <= penX` ou tablier large `hx > 2*hy`, borné par `MAX_HEADON_STEP = 2.6 u`) puis rebond vélocité normalisé (`REBOUND_SPEED_X = 26 u/s`, `REBOUND_SPEED_Y = 18 u/s`).

---

## 3. Intégration des vues debug ST4D in-game (`F4`)

```text
Clavier F4 / Bouton #btn-st4d-debug / ?st4d=1
   └─▶ keyboardMouse.js -> ui.toggleSt4dDebug() -> st4dDebug.toggle()
                                                         │
src/app/loop.js : animate()                              ▼
   stepSimulation(60Hz) ─▶ applyInterpolatedTransforms(alpha) ─▶ onAfterInterpolate()
                                                                     └─▶ st4dDebug.update()
```

- **Trajectoires ennemies statiques (Couche 1)** : `computeStaticEnemyPoints` déroule `stepEnemyMotion` au pas exact `FIXED_DT = 1/60 s` (`max 600` ticks jusqu'à `z > 14`) et fige les tubes (`< 1e-4 u` d'écart vérifié dans [tests/st4d_debug_overlay.test.mjs](../../tests/st4d_debug_overlay.test.mjs)). Les tubes sont assemblés en **maillage tubulaire continu par transport parallèle (repère de Bishop)** dans un unique `BufferGeometry` pré-alloué (`0-GC`, `1` draw call, `depthWrite = false`) : **zéro disque interne**, **zéro jour/fente sur les courbes** et **zéro bande sombre de double-blend**, avec interpolation linéaire GPU de la couleur et de l'opacité le long de la courbe.
- **Dégradé couleur + Profil de transparence temporelle (`aTubeAlpha`)** :
  - **Couleur** : gradient début (éclairci `+45 %` blanc au spawn) → milieu (teinte de classe) → fin (assombri `×0.32` au despawn) identique au Labo 3D.
  - **Opacité $\alpha(\Delta t)$** (attribut vertex GPU `aTubeAlpha`, interpolé linéairement entre anneaux) centrée sur le **présent** ($\Delta t = t_{\text{anneau}} - t_{\text{now}} = 0$) :
    - **Passé ($\Delta t < 0$)** : très transparent (`α = 0.10`, rampe rapide sur `0.18 s` juste derrière le présent).
    - **Présent ($\Delta t = 0$)** : pic d'opacité maximale (`α = 0.88`, transparence minimale).
    - **Futur ($\Delta t > 0$)** : transparence croissante proportionnellement à la distance au présent (`α` décroît linéairement de `0.88` à `0.14` sur `2.8 s`).

```mermaid
xychart-beta
    title "Opacite alpha(dt) des tubes ST4D F4 (Passe / Present / Futur)"
    x-axis "Ecart temporel dt = t_seg - t_now (s)" ["-1.0", "-0.5", "-0.18", "-0.09", "0 (NOW)", "+0.7", "+1.4", "+2.1", "+2.8", "+3.5"]
    y-axis "Opacite alpha (1 - transparence)" 0 --> 1
    line [0.10, 0.10, 0.10, 0.49, 0.88, 0.70, 0.51, 0.33, 0.14, 0.14]
```

- **Obstacles & OBB Joueur** : `updateObstacles` lit `forEachObstacleHitbox` sur `s.mesh.position` (interpolée à `alpha`), colore chaque boîte selon sa classe `OBSTACLE_CLASS` (`orange`, `terracotta`, `or`, `bleu ciel`, `vert`), et passe la boîte orientée `shipBoxMesh` en rouge vif (`#ff2e4c`) dès qu'un chevauchement `obbIntersectsYawBox` ou `damageFlashTimer > 0` est actif.
