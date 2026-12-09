# Collisions, Physique SAT/MTV & Debug ST4D

Comprendre la séparation stricte entre le **Moteur Physique** (SSOT mathématique/géométrique), la **Simulation Gameplay** et le **Rendu Debug ST4D 3D** (`F4`) dans **Iron Bastion**.

> [!TIP]
> Pour inspecter les couloirs, volumes de collision et trajectoires figées en 3D temps réel, ouvrez [Labo : Cartographie Spatio-Temporelle 3D](../labo/cartographie-spatiotemporelle-3d.md) ou pressez `F4` en vol.

## 1. Architecture SSOT des collisions (`src/physics/`)

Toute détection et résolution de collision est centralisée dans trois modules purs découplés du rendu Three.js :

```mermaid
flowchart LR
  FIT["src/core/obbFitter.js<br/>Andrew 2D Convex Hull · Rotating Calipers<br/>Sutherland-Hodgman OBBTree (Z & Y)"] --> DER["Dérivateurs 3D<br/>arwingHitboxes (14) · enemyHitboxes (10)<br/>sceneryHitboxes (12) · bossHitboxes (3 boot)"]
  DER --> DATA["src/physics/entityHitboxes.js<br/>SSOT synchronisé (task hitboxes:sync)<br/>OBSTACLE_CLASS · SCENERY_HITBOX_PROFILES<br/>ENEMY_HITBOXES · SCENERY_BROADPHASE"]
  DATA --> GEO["src/physics/geometry.js<br/>OOBBox · AABox · YawBox · Sphere · Segment<br/>SAT 15 axes + MTV"]
  GEO --> PHYS["src/physics/PhysicsEngine.js<br/>Balayage sous-ticks + Solveur MTV<br/>Réactions dynamiques décors (0-GC)"]
  DATA --> DBG["src/graphics/st4dDebugOverlay.js<br/>Overlay 3D F4 (boîtes colorées par classe<br/>+ tubes ouverts alpha temporel)"]
  GEO --> DBG
  PHYS --> SIM["src/gameplay/physics.js<br/>sector · combat · collisions · boss"]
  BOA["src/physics/boaKinematics.js<br/>Cinématique serpent Mecha-Boa"] --> SIM
```

- **Rétro-compatibilité** : [src/core/hitboxes.js](../../src/core/hitboxes.js) ré-exporte les primitives, `OBSTACLE_CLASS`, `OBSTACLE_CLASS_SPEC` et descripteurs canoniques de [src/physics/geometry.js](../../src/physics/geometry.js).
- **Dérivation automatique depuis la géométrie 3D** : plus aucune boîte de collision n'est ajustée au jugé. [src/core/obbFitter.js](../../src/core/obbFitter.js) extrait les triangles réels des `BufferGeometry` (excluant VFX additifs et nœuds `!visible`), découpe exactement les trapèzes en flèche (`clipTrianglesBySlabZ`) et cylindres 1-segment (`clipTrianglesByPlaneY`), puis ajuste l'angle optimal via **Andrew Convex Hull + Rotating Calipers (Toussaint 1983)**. Les prototypes statiques (Arwing `14` OBBs, `10` classes ennemies, `12` décors collidables) sont synchronisés offline (`task hitboxes:sync`, vérifiés en CI par `task hitboxes:check`, coût `0 ms` au boot) tandis que les `3` boss dérivent leurs OBBs dynamiquement à la construction via [src/entities/bossHitboxes.js](../../src/entities/bossHitboxes.js) (`15.8 ms` cumulés). Voir [ADR-0007](../adr/0007-geometry-derived-multi-obb-hitboxes.md) et le guide [How-To : Synchroniser les Multi-OBB 3D](../how-to/synchroniser-hitboxes-obb.md).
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

| Classe (`OBSTACLE_CLASS`) | Décors couverts (S1 / S2 / S3)                                                                                 | Rebond MTV | Trauma / Jolt | Sévérité aile (`partDamageSeverity`) | Réaction dynamique décor                           | Couleur F4           |
| :------------------------ | :------------------------------------------------------------------------------------------------------------- | :--------: | :-----------: | :----------------------------------: | :------------------------------------------------- | :------------------- |
| **`heavy_structure`**     | `oilrig`, `bridge` (+pylônes), `bastion`                                                                       |  `1.00×`   |    `1.00×`    |                `1.00`                | `static`                                           | `#fb923c` orange     |
| **`rock_terrain`**        | `seastack`, `butte` (3 niveaux), `boulder`, `canyoncliff`, `junglearch`, `islet` (butte), `waterfall` (parois) |  `0.95×`   |    `0.95×`    |                `0.90`                | `static`                                           | `#ea580c` terracotta |
| **`timber_structure`**    | `carbet` (hutte + ponton OBB pivotés), `snag` (2 troncs pivotés), `islet` (tronc)                              |  `0.68×`   |    `0.72×`    |                `0.55`                | `sway` (inclinaison amortie)                       | `#facc15` or         |
| **`floating_vessel`**     | `raft`, `pirogue` (OBB pivotée)                                                                                |  `0.45×`   |    `0.50×`    |                `0.25`                | `buoyant_push` (dérive X + tangage/roulis sur eau) | `#38bdf8` bleu ciel  |
| **`foliage_canopy`**      | `islet` (couronne palmier)                                                                                     |  `0.22×`   |    `0.30×`    |                `0.05`                | `sway` (frémissement léger)                        | `#4ade80` vert       |

### Décomposition Multi-OBB de l'Arwing joueur (14 OBBs auto-dérivées + Broadphase `O(1)`)

L'ancienne OBB monolithique (`63.6 u³`) puis les 8 boîtes manuelles (`73.1 %` de containment après refonte HD) sont remplacées par **14 sous-OBB orientées dérivées automatiquement** de `ArwingRig.js` par [arwingHitboxes.js](../../src/entities/arwingHitboxes.js) (`99.4 %` des sommets réels contenus), stockées dans [entityHitboxes.js](../../src/physics/entityHitboxes.js) (`SHIP_HITBOX_PARTS`) et instanciées dynamiquement par [geometry.js](../../src/physics/geometry.js) (`createShipCompoundObb`) :

```mermaid
flowchart TD
  BROAD["Enveloppe Broadphase O(1)<br/>shipCompound.broad (recalculée si aile perdue)"] -->|"Rejet rapide si séparé"| SKIP["0 test SAT supplémentaire"]
  BROAD -->|"Chevauchement"| CORE["Noyau critique (×1.0)<br/>nose · fuselage (OBBTree multi-tranches)"]
  BROAD -->|"Chevauchement"| GDIFF["Lames G-Diffuser (×0.90)<br/>gdiff_l · gdiff_r (dièdre exact Rotating Calipers)"]
  BROAD -->|"Chevauchement"| WINGS["Ailes delta balayées (×0.75 / ×0.60)<br/>wing_inner_l/r · wing_tip_l/r (désactivables via setShipPartActive)"]
```

- **Containment `99.4 %` & zéro volume fantôme** : l'air vide devant les ailes en flèche ne déclenche aucune collision, tout en épousant au millimètre le fuselage HD, les nacelles et les ailes en flèche.
- **Décomposition structurale active (`shipDamage.js`, Lot 1)** : chaque sous-OBB mappe sur l'arbre structural 7 pièces (`core` → `gdiff_l/r` `54 HP` → `wing_inner_l/r` `38 HP` → `wing_tip_l/r` `22 HP`). Les dégâts sont pondérés par le type de choc (`terrain × partDamageSeverity × speedMul`, `boss_physical ×1.65`, `enemy ×1.25`, `boss_beam ×0.95`, `boss_bolt ×0.55`, `projectile ×0.35`, renforcés sous `40 %` de bouclier). La perte d'un parent déclenche la cascade enfant, désactive les sous-OBB via `setShipPartActive` (rétrécissement réel de la broadphase), et applique dérive asymétrique (`±2.2 / ±5.0 / ±6.8 u/s`), `bankBias`, perte d'autorité X/Y, dégradation du G-Diffuser (Barrel Roll, Boost, Lock-On) et perte de canon latéral. Les **G-Rings** réparent de l'intérieur vers l'extérieur (`+1` pièce standard, `+2` upgrade) et les warps de secteur remettent la cellule à neuf.
- **Surlignage localisé & état structural en `F4`** : les sous-OBB intactes restent émeraude/cyan, passent ambre (`< 65 %`) puis orange (`< 30 %`) selon leur intégrité, rouge `#ff2e4c` en contact actif, et disparaissent instantanément une fois détachées.

```mermaid
flowchart LR
  CORE["core (nose + fuselage · 100 HP)<br/>Non détachable en vol"]
  CORE --> GL["gdiff_l (54 HP)<br/>G-Diffuser + Canon G + Gouverne G"]
  CORE --> GR["gdiff_r (54 HP)<br/>G-Diffuser + Canon D + Gouverne D"]
  GL --> WL["wing_inner_l (38 HP)<br/>Aile delta G + Aileron G"]
  GR --> WR["wing_inner_r (38 HP)<br/>Aile delta D + Aileron D"]
  WL --> TL["wing_tip_l (22 HP)<br/>Pointe jaune G + Contrail G"]
  WR --> TR["wing_tip_r (22 HP)<br/>Pointe jaune D + Contrail D"]
```

| Source (`impactType` / `obsClass`)                           | Multiplicateur structurel | Boost bouclier `< 40%` | Splash `core → gdiff` |
| :----------------------------------------------------------- | :-----------------------: | :--------------------: | :-------------------: |
| `terrain` · `heavy_structure` (`oilrig`, `bridge`)           | `1.80 × 1.00 × speedMul`  |        `×1.00`         |        `35 %`         |
| `terrain` · `rock_terrain` (`butte`, `boulder`, `waterfall`) | `1.80 × 0.90 × speedMul`  |        `×1.00`         |        `35 %`         |
| `terrain` · `timber_structure` (`carbet`, `snag`, tronc)     | `1.80 × 0.55 × speedMul`  |        `×1.00`         |        `35 %`         |
| `terrain` · `floating_vessel` (`raft`, `pirogue`)            | `1.80 × 0.25 × speedMul`  |        `×1.00`         |        `35 %`         |
| `terrain` · `foliage_canopy` (palmier)                       | `1.80 × 0.05 × speedMul`  |        `×1.00`         |        `35 %`         |
| `boss_physical` (Mecha-Boa tête/anneaux)                     |          `1.65`           |        `×1.00`         |        `40 %`         |
| `enemy` (abordage vaisseau)                                  |          `1.25`           |        `×1.00`         |        `25 %`         |
| `boss_beam` (rayon plasma)                                   |          `0.95`           |        `×1.15`         |        `20 %`         |
| `boss_bolt` (tourelles boss)                                 |          `0.55`           |        `×1.35`         |         `0 %`         |
| `projectile` (tirs couloir)                                  |          `0.35`           |        `×1.40`         |         `0 %`         |

### Hitboxes & Hurtboxes Multi-Zones des 9 Classes Ennemies (`ENEMY_HITBOXES`)

Chaque classe ennemie remplace l'ancienne sphère unique (`e.radius`) par des sous-OBB orientées déclarées dans [entityHitboxes.js](../../src/physics/entityHitboxes.js) (`forEachEnemyHitbox`), mises à l'échelle par `e.baseScale` (bug d'écrasement d'échelle S3 corrigé dans [GraphicEngine.js](../../src/graphics/GraphicEngine.js)) et filtrées par sphère broadphase `O(1)` :

```mermaid
flowchart TD
  BOLT["Tir joueur (segment prevPos -> currPos)<br/>ou Arwing 14-OBB"] --> BP{"Broadphase sphère O(1)<br/>getEnemyBroadphaseRadius(e)"}
  BP -->|"Hors rayon"| MISS["Rejet immédiat"]
  BP -->|"Dans rayon"| NP["Itération forEachEnemyHitbox(e)<br/>obbIntersectsSegmentT (plus proche t)"]
  NP -->|"weakpoint (#fde047 or)"| WP["Dégâts ×1.5 · Étincelle critique<br/>ex: cœur cyan Mygale, œil XFoil, cockpit Gunship"]
  NP -->|"body (couleur classe)"| BD["Dégâts ×1.0 · Impact standard<br/>ex: châssis Mygale, coque Frigate"]
  NP -->|"limb (#94a3b8 gris)"| LB["Dégâts ×0.65 · Impact réduit<br/>ex: 4 pattes articulées Mygale, ailes/rotors"]
  NP -->|"Air vide entre pattes / sillages"| PASS["Passe à travers (0 dégât fantôme)"]
```

| Classe ennemie               | Échelle `baseScale` | Point faible (`×1.5` or)    | Corps (`×1.0`)          | Membres / Ailes (`×0.65` gris)                                                  | Exclusions / Spécificités                                                              |
| :--------------------------- | :-----------------: | :-------------------------- | :---------------------- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------- |
| **`cayman` (Mecha-Mygale)**  |       `1.22×`       | `core` (dôme plasma dorsal) | `chassis`, `mandibles`  | `leg_upper_0..3` + `leg_lower_0..3` (8 OBBs coudées)                            | **Arche sous le ventre & espaces entre pattes traversables**, `spiderLift` synchronisé |
| **`xfoil`**                  |       `1.00×`       | `eye`                       | `core`                  | `foil_diag_a/b` (±35.5°)                                                        | Encoches V vides non-solides                                                           |
| **`skimmer`**                |       `1.00×`       | `canopy`                    | `bridge`, `pontoon_l/r` | —                                                                               | **Sillage d'eau (`z > 2`) exclu**                                                      |
| **`frigate`**                |       `1.00×`       | `dorsal_fin`                | `hull`                  | `ventral_fin`, `pod_l/r`                                                        | Silhouette plate + ailerons dédiés                                                     |
| **`crawler`**                |       `1.00×`       | `visor`                     | `turret`, `hull`        | —                                                                               | **Sillage exclu**                                                                      |
| **`gunship`**                |       `1.00×`       | `cockpit`                   | `hull`                  | `wing_l/r`, `rotor_l/r`                                                         | Rotors larges latéraux (`×0.65`)                                                       |
| **`interceptor`**            |       `1.00×`       | `eye`                       | `core`                  | `wing_l/r` (flèche inversée ±42°)                                               | Ailes en flèche avant orientées                                                        |
| **`wasp` (Toucan / Ara)**    |  `1.26×` / `1.24×`  | `beak_head` / `head`        | `body`                  | `wing_l/r` (profil dédié par `variant`, **suivi live du battement `wingFlap`**) | Correction `rig.rotation.y = π`                                                        |
| **`piranha` (Mecha-Caïman)** |       `1.24×`       | `jaw_head` (mâchoire)       | `torso`                 | `fin_l/r`                                                                       | **Sillage d'eau exclu**                                                                |

#### Décomposition Structurale, Agonie & Défragmentation 3D des Ennemis (`enemyDamage.js` + `enemyDebris.js`)

Les 9 classes ennemies (10 variantes incluant Toucan/Ara) et les sous-éléments destructibles de boss (`shieldGens`, `barbettes`) exploitent un pipeline de destruction à **`+0` draw call sur cible intacte** et **zéro allocation GC 60 Hz** :

```mermaid
flowchart TD
  HIT["Impact joueur (collisions.js / Nova / Abordage)"] --> DMG["enemyDamage.js (SSOT 10 variantes)"]
  DMG -->|"hp > 0 · LIMB >= seuil"| SHEAR["Démembrement pré-mort (7 classes)<br/>e.detachedMask |= bit · OBB sautée en O(1)"]
  SHEAR --> GPU["Masquage +0 draw call<br/>visible=false (nœuds) ou dmgMat paresseux (aPartId/uPartMask)"]
  SHEAR --> POOL["debrisPool 36 slots (1 mat vertexColors)<br/>Cap 16 MOBILE/PERFORMANCE · 30 desktop · Arwing & Boss protégés"]
  DMG -->|"hp <= 0 · Aérien standard z < -18"| DYING["LIFE_STATE.DYING (0.38-0.58 s)<br/>Vrille enflammée 100 % non-bloquante (0 tir/lock/collision)"]
  DYING -->|"fin timer / sol"| SHATTER["Défragmentation 3D fidèle au modèle"]
  DMG -->|"hp <= 0 · Weakpoint / Overkill / Homing / Nova / Surface"| SHATTER
  SHATTER --> POOL
```

- **Masquage GPU paresseux & shader d'impact v2** : un ennemi intact ou mid-HP (`scorch ≤ 0.62`, hors flash) conserve le matériau partagé global (`0` switch matériau, `0` upload d'uniformes, `+0` draw call). Sur impact, `syncEnemyDamageVisuals` commute brièvement (`~0.09 s`) sur le clone pré-alloué (`customProgramCacheKey = enemy-part-dmg-v2-*`, `0` recompile) pour un flash blanc-chaud arcade (`uHitFlash`), puis restaure `baseMat` si l'ennemi reste sain. Sous `38 %` PV (`uScorch > 0.62`) ou en agonie, des fissures incandescentes localisées (`vLocalPos`) remplacent tout voile uniforme.
- **Débris exacts par boss & physique poids lourd (S1/S2/S3)** : chaque générateur, barbette et destruction finale du noyau (`kind = 'core'`, `4–5` fragments) éjecte les géométries exactes du boss (`bastion_*` acier/cyan, `goliath_*` anneaux gyro violets/magenta/terracotta, `boa_*` bobines émeraude/or et tourelles jungle) via `debrisPool` zéro-GC avec **balistique acier lourd** : gravité `34.0 u/s²` en vol (vs `22.0` sur chasseurs), arc initial bas (`vy0 ≈ +5.4..10 u/s`), rotation pondérée (`2.4–3.8 rad/s`), TTL étendu (`3.4 s` mobile / `4.4 s` desktop vs `1.85 / 2.35 s` ennemis) et priorité anti-éviction pour garantir l'impact eau (`~0.9–1.3 s`), un splash dense (`density = 1.28`), une plongée lourde (`9.5 u/s²` sous l'eau) et une disparition naturelle sous `-4.3 m` (avec arrêt au sol `isOverWater()` sur les berges S3 et shrink doux `0.25 s` en fin de vie aérienne).
- **Effets comportementaux pré-mort** : cascade `gunship wing_l/r → rotor_l/r`, biais de roulis sur perte d'aile/nageoire, cadence `-20 %`/nacelle sur `frigate`, hauteur de saut `-20 %`/patte sur Mecha-Mygale (`cayman`).
- **Alignement repère S3 (`rig.rotation.y = π`)** : le tagging `aPartId`, les nœuds articulés (`wingR`/`wingL`) et les géométries de débris S3 compensent la rotation `π` sur Y pour une continuité 1:1 entre OBB, mesh masqué et fragment éjecté.

### Hitboxes Boss SSOT Unifiées Auto-Dérivées & Ricochet Blindage (`bossHitboxes.js` → `forEachBossHitbox`)

Les 3 boss (_Iron Bastion_ `14` OBBs, _Canyon Goliath_ `19` OBBs, _Mecha-Boa_ `27` OBBs) dérivent automatiquement toutes leurs boîtes orientées à la construction via `attachBossAutoHitboxes(boss)` ([bossHitboxes.js](../../src/entities/bossHitboxes.js)) — incluant un filtre par cône diagonal `45°` sur les 4 lames fines du Goliath, l'exclusion des VFX/objets `!visible` et le scellement des volets `shutterL/R` (`pad: 0.22`) — puis les exposent via l'émetteur unique `forEachBossHitbox(b, emit)` dans [entityHitboxes.js](../../src/physics/entityHitboxes.js), lu directement par le raycast laser (`raycastPlayerBoltBoss`), les collisions physiques Boa (`intersectsBoaPhysicalPlayer`), la vue debug `F4` et l'inspecteur docs 3D. Depuis le **Lot B (`P1`)**, un cache de matrices monde borné au tick physique (`syncBossMatrices` / `invalidateBossMatrices` activé pendant `stepPhysics` et remis à zéro en sortie, avec mise à jour locale `bar.group.updateMatrixWorld(true)` par barbette) évite les traversées redondantes du graphe boss lors des salves laser (`91 827 → 7 946` appels sur `Mecha-Boa` en campagne, `-91,3 %`, `0` ULP de divergence et rafraîchissement systématique hors tick pour les outils/tests externes) :

```mermaid
flowchart TD
  BOLT["Tir joueur -> Boss<br/>raycastPlayerBoltBoss (plus proche t)"] --> EMIT["forEachBossHitbox(b)<br/>100 % aligné sur matrices monde Three.js"]
  EMIT -->|"shield_gen (Phase A, #fde047)"| GEN["Dégâts générateur<br/>Goliath fixé à z=-2.0 local · Bastion sans hack +2.0 Y"]
  EMIT -->|"barbette (#f97316)"| BAR["Dégâts tourelle AA"]
  EMIT -->|"core (Phase B, #ff2e4c)"| CORE["Dégâts noyau central<br/>Accessible dès ouverture volets / mâchoires"]
  EMIT -->|"armor / shutters / boa_spine (#64748b)"| ARM["Ricochet cuirasse (0 dégât)<br/>Étincelle bleu-acier + laser ricochet oblique<br/>+ AUDIO_ARMOR_RICOCHET doux/throttlé + réticule contracté"]
  EMIT -->|"physical: true (tête + mâchoires + 16 anneaux Boa)"| PHYS["intersectsBoaPhysicalPlayer<br/>14 OBBs Arwing vs OBBs orientées Boa"]
```

| Boss (Secteur)          | Cibles vulnérables                                                                                                   | Blindage solide & Occlusion (`AUDIO_DEFLECT`, `0` dégât)                                                                               | Spécificités & Correctifs                                                                                                                                                                                       |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Iron Bastion (S1)**   | 3 `shield_gen` (dôme + rotor), 4 `barbette`, `bridge_core` (Phase B)                                                 | `shutter_l/r` mobiles, `hull_main`, `hull_bow`, `bridge_tower` (tous orientés à `22°` yaw)                                             | Suppression du hack `+2.0 Y` ; volets fermés bloquent réellement le noyau                                                                                                                                       |
| **Canyon Goliath (S2)** | 4 `shield_gen` (dômes frontaux `z = -2.0`), 4 `barbette`, `bridge_core` (Phase B)                                    | `shutter_l/r` (`z = -1.75` devant le noyau), `core_hull` (derrière le noyau), croix `arm_l/r/top/bot`, 4 lames diagonales `±45°/±135°` | Rig interne `hullRig` pivoté à **`180°` Y** (`rotation.y = Math.PI`) face au joueur (`+Z`) ; volets, dômes et noyau enfin visibles et dégagés ; rayons affichés en tube `F4` (`CHARGE` ambre / `FIRE` cramoisi) |
| **Mecha-Boa (S3)**      | 4 `shield_gen` dorsales rehaussées sur anneaux `[2,5,8,11]` (`105 HP`), 4 `barbette` sur `[1,4,7,10]`, `bridge_core` | `shutter_l/r` (Phase B), `boa_skull`, `boa_upper_jaw`, `boa_lower_jaw`, **16 OBBs orientées `boa_spine_0..15`**                        | Suppression bug `+4.6 Z` monde non tourné ; bobines dorsales dégagées au-dessus de l'échine (`y ≥ 3.75`) pour garantir la battabilité Tier 1 ; collisions physiques Arwing 100 % SSOT                           |

### Descripteurs et primitives unifiés

| Cible                                               | Forme & Primitive                                                                                                                                                     | Règles / Réponse                                                                                                                                                                                                        | Source                                                                                                                                                                        |
| :-------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vaisseau joueur** (`SHIP_HITBOX_PARTS`)           | **14 `OOBBox` orientées auto-dérivées** (`nose`, `fuselage`, `gdiff_l/r`, `wing_inner_l/r`, `wing_tip_l/r`, `99.4 %` containment) + broadphase `O(1)` (`SHIP_HITBOX`) | Orientées par `currAttitudeQuat × currRollQuat × localQuat`, cache auto-invalidant sur `11` scalaires (`P5`, `0 ULP`), émetteurs zéro-closure (`P4`), remontée `getLastHitPart()`, hooks `setShipPartActive`                                                                                                     | [arwingHitboxes.js](../../src/entities/arwingHitboxes.js), [entityHitboxes.js](../../src/physics/entityHitboxes.js), [geometry.js](../../src/physics/geometry.js)             |
| **Décors solides S1/S2/S3** (12 prototypes couloir) | `OOBBox` vaisseau vs `SCENERY_HITBOX_PROFILES` (`AABox` / `YawBox` auto-dérivés `100 %` containment), balayage sous-ticks `[0.25, 0.5, 0.75, 1.0]`                    | `damagePlayer(dmg, true, 'terrain', pos, traumaScale)` (`terrainInvulnTimer = 0.22 s`, non bloqué par `rollTimer`), **MTV** (`MAX_MTV_PASSES = 3`) modulé par `reboundScale` + réaction `buoyant_push`/`sway`           | [sceneryHitboxes.js](../../src/entities/sceneryHitboxes.js), [entityHitboxes.js](../../src/physics/entityHitboxes.js), [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Tirs ennemis → Joueur**                           | `obbIntersectsSegment(shipObb, prevPos, currPos, 0.45)`                                                                                                               | `damagePlayer(11)` (`projectile` ou `boss_bolt` si phase boss ; `invulnTimer = 0.65 s`, dévié avec `AUDIO_DEFLECT`, ricochet visuel, flash vortex `rollDeflectFlash = 0.18 s` et micro-shake `0.18` si `rollTimer > 0`) | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js)                                                                                                                        |
| **Ennemis → Joueur** (abordage)                     | Broadphase sphère `O(1)` → 14 OBBs Arwing vs multi-OBB ennemi auto-dérivé (`forEachEnemyHitbox`)                                                                      | `damagePlayer(18, false, 'enemy')`, destruction instantanée + shake/haptique `enemy` ; arche sous les pattes Mygale traversable                                                                                         | [enemyHitboxes.js](../../src/entities/enemyHitboxes.js), [PhysicsEngine.js](../../src/physics/PhysicsEngine.js), [combatSystem.js](../../src/gameplay/combatSystem.js)        |
| **G-Rings → Joueur**                                | `obbIntersectsSphere(shipObb, r.currPos, 2.0)`                                                                                                                        | `+500` score, `+28` shield, upgrade laser optionnel                                                                                                                                                                     | [combatSystem.js](../../src/gameplay/combatSystem.js)                                                                                                                         |
| **Tirs joueur → Ennemis / Boss**                    | Ennemis : `raycastPlayerBoltEnemy` (`obbIntersectsSegmentT`, plus proche `t`) ; Boss : `raycastPlayerBoltBoss` (`forEachBossHitbox`)                                  | Ennemis : `weakpoint ×1.5`, `body ×1.0`, `limb ×0.65` ; Boss : cibles vulnérables vs blindage/volets fermés (`AUDIO_DEFLECT`, `0` dégât) — zéro tunneling à `198 u/s`                                                   | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js), [collisions.js](../../src/gameplay/collisions.js)                                                                     |
| **Rayon / Corps Boss → Joueur**                     | `obbIntersectsSegment` (rayon `3.0` ou `2.74` Boa, visualisé en tube `F4`) ; `intersectsBoaPhysicalPlayer` (14 OBBs Arwing vs tête/mâchoires/16 anneaux Boa)          | `damagePlayer(16)` (`boss_beam`, cooldown `0.35 s`) ; `applyBoaBodyImpact` `damagePlayer(14..20)` (`boss_physical`, cooldown `0.55 s`, knockback `±24 X / ±16 Y u/s`)                                                   | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js), [bossSystem.js](../../src/gameplay/bossSystem.js)                                                                     |

### Réponse multi-axes aux impacts (`IMPACT_SPEC` & trauma zéro-latence)

Tout contact joueur alimente de façon uniforme le tremblement caméra, le sursaut de cellule (`shipJolt`) et l'haptique via `IMPACT_SPEC` ([combatSystem.js](../../src/gameplay/combatSystem.js)) :

| Type d'impact   | Trauma | Sursaut cellule (`shipJolt`) | Événement haptique (`outbox`) | Déclencheur principal                                                                         |
| :-------------- | :----- | :--------------------------- | :---------------------------- | :-------------------------------------------------------------------------------------------- |
| `terrain`       | `0.82` | `0.28 u`                     | `HAPTIC_IMPACT`               | Portiques `oilrig` / `bridge` / `junglearch` ([sector.js](../../src/gameplay/sector.js))      |
| `enemy`         | `0.76` | `0.25 u`                     | `HAPTIC_IMPACT`               | Abordage vaisseau ennemi ([combatSystem.js](../../src/gameplay/combatSystem.js))              |
| `boss_physical` | `0.88` | `0.34 u`                     | `HAPTIC_IMPACT`               | Tête / anneaux Mecha-Boa + recul vélocité ([bossSystem.js](../../src/gameplay/bossSystem.js)) |
| `boss_beam`     | `0.80` | `0.26 u`                     | `HAPTIC_IMPACT`               | Rayon central boss ([bossSystem.js](../../src/gameplay/bossSystem.js))                        |
| `boss_bolt`     | `0.68` | `0.22 u`                     | `HAPTIC_DAMAGE`               | Projectile émis en phase boss (`fromBoss`)                                                    |
| `projectile`    | `0.58` | `0.18 u`                     | `HAPTIC_DAMAGE`               | Tir ennemi corridor                                                                           |

- **Latence 0-tick** : [physics.js](../../src/gameplay/physics.js) exécute `cameraRig.stepCorridorCamera` _après_ `sector.stepScenery`, `bossSystem` et `combatSystem` pour intégrer immédiatement le `trauma` du tick courant.
- **Oscillation quadratique & vecteurs pré-alloués** : `stepCameraShake` ([cameraRig.js](../../src/gameplay/cameraRig.js)) échantillonne `perlin1D` à `26 Hz` (`tAmp = min(1, trauma * 1.45)`, carré `tSq`), produit une rotation (`maxRad = 0.031416 rad`), un décalage caméra `kin.camShake` (`(0.85, 0.70, 0.45) u` max) et un sursaut opposé à `hitPos` sur `kin.shipJolt` amorti exponentiellement (`-16/s` sous trauma, `-18/s` au repos). [GraphicEngine.js](../../src/graphics/GraphicEngine.js) interpole `camPrevShake → camShake` et `shipPrevJolt → shipJolt` à chaque frame rendue sans allocation GC.
- **Continuité pendant l'invulnérabilité et le tonneau** : `handleInvulnOrDeflect` préserve les rebonds et impacts sans double perte de bouclier — rebond décor sous `terrainInvulnTimer` (`×0.35`), choc ennemi/boss sous `invulnTimer` (`×0.50`), et déviation fidèle Star Fox des projectiles (`projectile` / `boss_bolt`) sous `rollTimer` (`spawnRicochet`, `rollDeflectFlash = 0.18 s`, `trauma +0.18`, `HAPTIC_LOCK`), tandis que `boss_beam`, `terrain` et les collisions physiques restent non déviés. De plus, l'inclinaison sur la tranche (`BANK_TILT_ANGLE = 1.42 rad`, `Hold A/E` ou `LB/RB`) pivote réellement les 14 sous-OBB et réduit l'envergure horizontale de `7.13 u` à `1.82 u` (`-74.5 %`).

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
- **Empreintes d'entrée dans l'eau & jauge de splash (`F4`)** : [waterFootprintDebug.js](../../src/graphics/waterFootprintDebug.js) trace sans allocation (`24` slots circulaires, `+0` draw call) les boîtes filaires ambre des débris en chute et, à chaque impact eau (`SIM_EVENT.VFX_WATER_SPLASH`), l'empreinte horizontale réelle 1:1 de l'objet en **magenta** (`2·objHx × 2·objHz` + ellipse inscrite), la largeur & hauteur pic temps réel de la gerbe d'eau en **cyan** (`evalSplashLiveEnvelope` SSOT partagé avec `waterVfx.js`), et le rayon temps réel de l'anneau d'écume cellulaire en **jaune** (coaxial au sub-frame via `renderScrollZ`), avec lecture numérique dans la pilule `#st4d-debug-pill` _(voir aussi [Eau, Sillages & Éclaboussures](./hydrodynamique-eau-sillages-splashes.md))_.
- **Culling zéro-gaspillage hors couloir `Ω` & Verrou CI** : séparation stricte entre **décors de rive** purement visuels (`bastion`, `seastack`, `canyoncliff`, `junglebank`, et tout prop centré à `|x| > CORRIDOR_BOUND_X = 26 u` ⇒ **0 hitbox / 0 CPU / 0 télémétrie**) et **obstacles navigables du couloir** (`oilrig` S1 ; `bridge`, `butte` à `|x| ≤ 26`, `boulder` S2 ; `carbet`, `raft`, `islet`, `snag`, `junglearch`, `waterfall` S3, boîtes plafonnées à `≤ 21.3 u`). Le Labo 3D ([st4dSceneBuilder.js](../.vitepress/theme/utils/st4dSceneBuilder.js)) conserve volontairement un rendu **100 % brut non-clippé** comme garde-fou visuel humain. Deux verrous formels CI bloquent toute régression : `auditCorridorObstacleEfficiency` dans `task test:world:invariants` ([verify_world.mjs](../../scripts/verify_world.mjs)) et la suite ST4D ([tests/st4d.test.mjs](../../tests/st4d.test.mjs)).

---

## 4. Simulation prédictive de faisabilité gameplay (`task test:gameplay:feasibility`)

Pour prouver formellement qu'un **joueur humain réel** (sans visée parfaite ni bombes/homing) peut atteindre et détruire tous les ennemis et les **3 boss** à tous les niveaux d'armement (`Single T1`, `Twin T2`, `Hyper T3`), le harnais [scripts/st4d/feasibility_sim.mjs](../../scripts/st4d/feasibility_sim.mjs) pilote la vraie simulation 60 Hz headless avec un **modèle biomécanique humain** :

```mermaid
flowchart LR
  TGT["Cible active monde<br/>(shield_gen / bridge_core / ennemi)"] --> LAG["Buffer latence visuelle-motrice<br/>220 ms (13 ticks @ 60 Hz)"]
  LAG --> JIT["Gigue de visée humaine<br/>±0.50 u (X/Y borné rail)"]
  JIT --> KEY["Commandes clavier réelles<br/>ArrowLeft/Right/Up/Down + Fire"]
  KEY --> SIM["stepPhysics(1/60 s)<br/>steerSpeedX/Y + spawnPlayerLaser<br/>+ raycastPlayerBoltBoss (SSOT)"]
  SIM --> MET["Métriques prédictives<br/>Phase A / Phase B / TTK / Ricochets"]
  MET --> GATE{"TTK <= seuil &<br/>gensLeft == 0 &<br/>coreHp == 0 ?"}
  GATE -->|"Oui (9/9 boss + 3/3 corridors)"| OK["PASS (exit 0)"]
  GATE -->|"Non (occlusion / boss impossible)"| KO["FAIL (diagnostic bloqueurs)"]
```

### Bugs critiques détectés et résolus par la simulation prédictive

1. **Canyon Goliath (Secteur 02) monté dos au joueur (`-Z`)** :
   - **Symptôme** : le châssis (`bridgeCoreGroup` à `z = -6.2`, volets blindés à `z = 0`, 4 dômes réacteurs à `z = -2.0`) était orienté vers `-Z` (loin du joueur), exposant le cône de queue noir au joueur et masquant visuellement la Phase B (`11.2 s` en Tier 1, `79` ricochets).
   - **Correctif** : introduction d'un pivot interne `hullRig` (`rotation.y = Math.PI`, gelé) dans [CanyonGoliathBoss.js](../../src/entities/CanyonGoliathBoss.js) préservé lors des resets `carrierHull.rotation`, avancée des volets `shutterL/R` à `z = -1.75` devant le noyau, et blindage `core_hull` placé proprement derrière `bridgeCoreGroup`. Résultat : Phase B Tier 1 divisée par **1.7×** (`11.2 s → 6.5 s`) et ricochets réduits de **-58 %** (`79 → 33`), avec volets, noyau et dômes désormais face au joueur.
2. **Mecha-Boa (Secteur 03) — Occlusion des bobines dorsales en Tier 1** :
   - **Symptôme** : en laser `Single` (Tier 1), le joueur humain échouait (`> 75 s`, dernière bobine survivante) et mettait `71.6 s` en Tier 2 (`250` ricochets) car les anneaux avant de l'échine et la mâchoire masquaient les bobines arrière (`seg 8, 11`).
   - **Correctif** : rehausse des supports dorsaux (`y = max(3.75, 2.55 × girth + 1.45)`) et rééquilibrage des bobines (`130 → 105 HP`, soit `420 HP` total Phase A) dans [AmazonBoaBoss.js](../../src/entities/AmazonBoaBoss.js) et [bossSystem.js](../../src/gameplay/bossSystem.js), ajustement serré des OBBs crâne/échine et activation des volets de gueule uniquement en Phase B dans [entityHitboxes.js](../../src/physics/entityHitboxes.js). Résultat : **Tier 1 battable en `61.2 s`**, **Tier 2 réduit de `-60 %`** (`71.6 s → 28.5 s`), **Tier 3 réduit de `-58 %`** (`45.9 s → 19.1 s`).

### Comparatif empirique Avant / Après (Profil humain : `220 ms`, `±0.5 u`, laser pur)

```mermaid
xychart-beta
    title "Temps de kill Boss (TTK en secondes) — Avant vs Apres correctifs Option A"
    x-axis ["B1 T1", "B1 T2", "B1 T3", "B2 T1", "B2 T2", "B2 T3", "B3 T1*", "B3 T2", "B3 T3"]
    y-axis "TTK (secondes, limite 75s = echec)" 0 --> 78
    bar [17.4, 12.1, 6.4, 23.8, 15.8, 10.4, 75.0, 71.6, 45.9]
    bar [16.8, 12.2, 6.6, 18.4, 14.9, 9.6, 61.2, 28.5, 19.1]
```

> [!NOTE]
> Sur le graphique ci-dessus, la 1re barre représente le TTK **avant** correctifs (`B3 T1* = 75 s` plafonné = échec timeout) et la 2e barre le TTK **après** correctifs (`task test:gameplay:feasibility`, `exit 0`).

| Boss                    | Arme      | Phase A  | Phase B  |     TTK Avant      | **TTK Après** | Seuil max |  Ricochets (Avant → Après)   |  Statut  |
| :---------------------- | :-------- | :------: | :------: | :----------------: | :-----------: | :-------: | :--------------------------: | :------: |
| **Iron Bastion (S1)**   | T1 Single | `10.5 s` | `6.3 s`  |      `17.4 s`      | **`16.8 s`**  |  `45 s`   |             `62`             | **PASS** |
| **Iron Bastion (S1)**   | T2 Twin   | `7.7 s`  | `4.5 s`  |      `12.1 s`      | **`12.2 s`**  |  `30 s`   |            `113`             | **PASS** |
| **Iron Bastion (S1)**   | T3 Hyper  | `4.4 s`  | `2.2 s`  |      `6.4 s`       |  **`6.6 s`**  |  `18 s`   |             `83`             | **PASS** |
| **Canyon Goliath (S2)** | T1 Single | `11.9 s` | `6.5 s`  |  `23.8 s` _(dos)_  | **`18.4 s`**  |  `45 s`   |     `79 → 33` (`-58 %`)      | **PASS** |
| **Canyon Goliath (S2)** | T2 Twin   | `9.5 s`  | `5.4 s`  |  `15.8 s` _(dos)_  | **`14.9 s`**  |  `30 s`   |     `107 → 57` (`-47 %`)     | **PASS** |
| **Canyon Goliath (S2)** | T3 Hyper  | `7.0 s`  | `2.5 s`  |  `10.4 s` _(dos)_  |  **`9.6 s`**  |  `18 s`   |     `78 → 40` (`-49 %`)      | **PASS** |
| **Mecha-Boa (S3)**      | T1 Single | `42.9 s` | `18.3 s` | **FAIL (`>75 s`)** | **`61.2 s`**  |  `68 s`   | `122 → 130` _(kill complet)_ | **PASS** |
| **Mecha-Boa (S3)**      | T2 Twin   | `24.1 s` | `4.4 s`  |      `71.6 s`      | **`28.5 s`**  |  `55 s`   |     `250 → 76` (`-70 %`)     | **PASS** |
| **Mecha-Boa (S3)**      | T3 Hyper  | `13.4 s` | `5.6 s`  |      `45.9 s`      | **`19.1 s`**  |  `40 s`   |    `249 → 105` (`-58 %`)     | **PASS** |

**Corridors (48 s, Twin T2, latence `220 ms`)** :

| Secteur                  | Ennemis apparus | Kills bot humain | Exposition moyenne |  Score  |  Statut  |
| :----------------------- | :-------------: | :--------------: | :----------------: | :-----: | :------: |
| **Secteur 01 (Océan)**   |      `35`       |       `8`        |      `3.24 s`      | `2 550` | **PASS** |
| **Secteur 02 (Canyon)**  |      `47`       |       `5`        |      `3.55 s`      | `1 820` | **PASS** |
| **Secteur 03 (Amazone)** |      `49`       |       `7`        |      `3.50 s`      | `2 480` | **PASS** |
