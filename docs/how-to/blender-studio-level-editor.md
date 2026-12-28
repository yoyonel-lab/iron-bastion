# How-To : Éditer les Niveaux S1–S3 & Créer un Secteur S4+ dans Blender 5.3.0

Guide visuel **étape par étape** pour visualiser et éditer les couloirs S1, S2, S3 dans **Blender `5.3.0`** (`IB_Level_Editor`), manipuler les trajectoires **Bézier `60 Hz`**, pousser vos modifications en direct (`level.patch` + `Teleport Game to Blender Z`), et créer un nouveau **Secteur S4+ jouable de bout en bout sans écrire une seule ligne de JavaScript**.

```mermaid
flowchart LR
  S1["1. Load S1..S3 JSON + Guides Couloir"] --> S2["2. +Prop / +Ring / +Bézier Wave"]
  S2 --> S3["3. Push Live (level.patch) & Teleport Z"]
  S3 --> S4["4. 1-Clic New Sector S4+"]
  S4 --> S5["5. task blender:bake:levels (0-drift + Visibility + ST4D)"]
```

## Prérequis

- Extension `Iron Bastion Studio` installée : `task blender:install-ext`
- Studio démarré (serveur dev + Studio Bridge WS + Blender `5.3.0`) :

```bash
task blender:studio
```

Ouvrez l'URL imprimée dans le terminal (`?studio=1&studioPort=4174&studioToken=<token>`) puis ouvrez le panneau **`N` → `Iron Bastion`** dans Blender et cliquez sur **`Connect / Disconnect`** (`Status: LIVE`).

---

## Étape 1 — Charger un secteur JSON (`S1`–`S3`) et afficher les guides couloir

Dans la section **`Level Editor (Phase 2 — Live)`** du panneau `N` :

1. Choisissez le numéro de secteur (**`Sector` = `1`, `2` ou `3`**) et cliquez sur **`Load`**.
2. Blender importe le fichier **JSON-First SSOT** (`assets/studio/levels/sector_01..03.json`) et génère automatiquement quatre collections non-destructives :
   - `IB_Level_Guides` : **Cage Couloir 3D** (`X ∈ [-26, 26]`, `Y ∈ [2.2, 20.5]`, `Z ∈ [-310, 45]`), **plan rouge `BOSS_BACKDROP_CULL_Z`** (`-180 m` S1/S2, `-140 m` S3), **couloirs ambre `ARENA_CLEAR_HALF_X`** (`±42 m`), et plan `plateauY` / lèvre cascade en S3.
   - `IB_Level_Props` : décors instanciés depuis le catalogue `assets-src/blender/*.blend`.
   - `IB_Level_Rings` : anneaux G-Rings (dorés = upgrade arme, cyan = boost).
   - `IB_Level_Waves` : marqueurs de vagues ennemies + courbes 3D **`CURVE` (`BEZIER`)**.
3. Le bouton **`Guides`** affiche ou masque `IB_Level_Guides` à tout moment sans affecter l'export JSON.

![Étape 1 — Secteur 1 chargé dans Blender 5.3.0 avec cage couloir 3D, plan BOSS_BACKDROP_CULL_Z et couloirs ARENA_CLEAR_HALF_X face au rendu Iron Bastion WebGL2 Vulkan](/images/studio/10-level-editor-s1-guides.webp)

---

## Étape 2 — Placer des props, éditer une courbe Bézier `60 Hz` & pousser en direct (`Teleport Z`)

1. Positionnez le **3D Cursor** (Shift + clic droit) dans le couloir ou glissez-déposez un asset depuis le **Blender Asset Browser (`Iron Bastion`)**.
2. Dans **`Level Editor`** :
   - Sélectionnez un décor (`oilrig`, `bastion`, `seastack`, `bridge`, `butte`, `carbet`…) → cliquez **`+Prop`**.
   - Sélectionnez un ennemi (`xfoil`, `interceptor`, `gunship`, `wasp`, `frigate`) → cliquez **`+Bézier`** : Blender crée une vraie courbe **`BEZIER`** 3D éditable en Edit Mode (`Tab` pour déplacer les poignées `handle_left`/`handle_right`) et un marqueur de vague lié.
   - Cliquez **`+Ring`** pour ajouter un G-Ring au curseur.
3. Cliquez sur **`Push Live`** : Blender sérialise la scène en Level Schema v1 et diffuse un message `level.patch` vers Iron Bastion WebGL2 (reconstruction instantanée du couloir + compilation de la LUT longueur d'arc Float64 `60 Hz`).
4. Cliquez sur **`Teleport Z`** (`Teleport Game to Blender Z`) : le jeu téléporte immédiatement le scroll du couloir à la coordonnée `Z` exacte de l'objet actif ou du 3D Cursor Blender.

![Étape 2 — Ajout live d'un prop + courbe Bézier ennemie dans Blender 5.3.0, Push Live level.patch et Teleport Game to Blender Z (-155 m) synchronisé dans Iron Bastion WebGL2](/images/studio/11-level-editor-bezier-live-teleport.webp)

---

## Étape 3 — Workflow historique v1 (S1–S3 / compatibilité legacy)

> [!NOTE]
> Cette section documente l'ancien générateur `schemaVersion: 1` (`New S4+`). Le secteur vitrine actif `assets/studio/levels/sector_04.json` utilise désormais le **workflow natif `schemaVersion: 2`** décrit dans la section [Authoring & Live-Sync `schemaVersion: 2` dans Blender 5.3.0](#authoring-live-sync-schemaversion-2-dans-blender-530-phase-3-265) ci-dessous.

1. Dans **`Level Editor`**, choisissez le **Biome** (`Ocean`, `Red Canyon` ou `Guiana Jungle`) et le **Boss Archetype** (`Iron Bastion`, `Canyon Goliath` ou `Mecha-Boa`).
2. Cliquez sur **`New S4+`** :
   - Génère automatiquement `assets/studio/levels/sector_04.json` (props, 2 courbes Bézier S-swoop, 6 vagues, 4 G-Rings, arène Boss, comms) et met à jour `assets/studio/levels/index.json` (`builtin: false`).
   - Charge immédiatement S4 dans la Vue 3D Blender avec tous ses guides.
3. Cliquez sur **`Push Live`** (ou ouvrez directement `http://127.0.0.1:8080/#level4` dans votre navigateur) : Iron Bastion charge dynamiquement `sector_04.json` via `levelLoader.js`, lance la Phase 1 avec les escadrilles Bézier `60 Hz`, puis enchaîne sur le combat Boss Phase 2 jusqu'à **`VICTORY`** sans modifier le code JS.

![Étape 3a — Secteur 4 (Red Canyon + 2 courbes Bézier) généré en 1 clic dans Blender 5.3.0 et joué en direct dans Iron Bastion WebGL2](/images/studio/12-level-editor-s4-generated.webp)

![Étape 3b — Arène Boss du Secteur 4 (plan BOSS_BACKDROP_CULL_Z dans Blender 5.3.0 face au combat Canyon Goliath Phase 2 live dans Iron Bastion WebGL2)](/images/studio/13-level-editor-s4-boss-playable.webp)

---

## Étape 4 — Exporter, baker & vérifier la non-régression (0-Drift `IBR2`)

Après vos modifications dans Blender, cliquez sur **`Export JSON`** puis lancez le pipeline de bake unifié :

```bash
task blender:bake:levels
```

Cette commande exécute en séquence :

| Étape                          | Commande                      | Rôle                                                                                                                           |
| :----------------------------- | :---------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| **1. Validation & Pre-Bundle** | `task blender:levels:compile` | Valide `assets/studio/levels/sector_*.json` (`levelSchema.js`) et compile le pre-bundle sync S1–S3 `src/core/levelsBuiltin.js` |
| **2. Audit Visibilité BVH**    | `task audit:visibility:check` | Vérifie qu'aucun décor déplacé n'introduit d'entité morte derrière `BOSS_BACKDROP_CULL_Z`                                      |
| **3. Sync ST4D**               | `task st4d:sync`              | Met à jour le manifeste et la télémétrie ST4D                                                                                  |
| **4. Parité 0-Drift `IBR2`**   | `task replay:check`           | Garantit `0` dérive sur `replays/sector1..3.ibr2` et `replays/campaign.ibr2`                                                   |

### Props Custom Extensibles (`custom:<id>`) sans édition JS (Phase 1.5D)

- Lors du chargement d'un secteur, `IB_Level_Editor` bascule automatiquement le viewport en **`Material Preview`** afin d'afficher les décors texturés.
- Pour ajouter un nouveau décor custom dans `S4+` sans écrire de JS : ouvrez votre scène prop dans Blender, saisissez un identifiant dans **`Custom`** puis cliquez sur **`Register`** (`IB_OT_RegisterCustomProp`) — l'opérateur exporte `assets/studio/entities/<slug>.glb` et `assets-src/blender/custom/<slug>.blend`, met à jour `assets/studio/entities/custom_props.json` et expose `custom:<slug>` dans le sélecteur **`+Prop`** (spawner générique `InstancedMesh` lazy dans `src/entities/customPropSpawner.js`, `0 B` au boot S1–S3).

![Phase 1.5D — Enregistrement d'un prop custom (Custom: beacon_pylon -> Register) dans le panneau N Level Editor de Blender 5.3.0 en Material Preview](/images/blender-studio/phase15-level-custom-props.webp)

### Vérification Split-Screen automatisée

```bash
task blender:check
task blender:phase15:e2e
task blender:phase2:e2e
task blender:phase3_level_v2:e2e
```

---

## Authoring & Live-Sync `schemaVersion: 2` dans Blender 5.3.0 (Phase 3 `#265`)

L'addon `IB_Level_Editor` (`ops_level.py`, `corridor_math.py`, `gizmos_corridor.py`) prend en charge en aller-retour **`schemaVersion: 1`** (`sector_01..03.json`, **bit-exact SHA-256**) et **`schemaVersion: 2`** (courbe 3D Bishop `IB_Corridor_Spline` à LUT chordal uniforme `lutStepsPerSeg` `8..256`, quota `2..64` points, tolérance aller-retour **float32 / `round(5)`**, profils par point `rollDeg`/`halfWidth`/`minY`/`maxY`/`speedMul`, actes `segments`, fourches `branch_split` verrouillées `telegraphLeadS >= 315 m`, couverture gate `u = 0` & `defaultBranchId`, `bossArena.anchorS`, props `(s, u, v)` + `branchId`/`exclusiveBranch`), avec parité numérique Python ↔ JS vérifiée en CI (`tests/corridor_spline_parity.test.mjs`, `≤ 1e-12`) et synchronisation live CPU `applyMs < 16 ms` (`renderMs` / `≤ 1 frame` visuel) vers Iron Bastion WebGL2 (hot-rebuild déterministe de `state.v2Rail`, décors et visualiseur `F4` sans recharger la page).

```mermaid
flowchart LR
  V1["1. New S4+ v2 (IB_Corridor_Spline + Tube Bishop)"] --> V2["2. Courbure 3D & Profils (FloorY/Roll/Width)"]
  V2 --> V3["3. Split Act & +Branch Fork (>= 315m, u = 0)"]
  V3 --> V4["4. Patch Live (CPU applyMs < 16 ms) & Seek S (F4 + Gameplay)"]
  V4 --> V5["5. Export JSON confiné & task blender:levels:check"]
```

### Pas-à-pas visuel (Blender 5.3.0 GUI | Iron Bastion WebGL2 Vulkan)

1. **Créer un secteur `v2` & afficher le tube Bishop 3D (`New S4+ v2` → `Push Live` → `Seek S`)** :
   - Cliquez sur **`New S4+ v2`** (`ib_studio.level_new_v2_sector`) : Blender génère la courbe Bézier 3D `IB_Corridor_Spline`, les marqueurs `IB_Level_Segments`, les props projetés sur le rail et `13` guides 3D dans `IB_Level_Guides` (`IB_Guide_V2_BishopTube`, `Centerline`, `SegPortal_*`, `Telegraph_*`, `ForkGate_*`, `Reconverge_*`, `Branch_*`, `BossAnchor`, `BossCullPlane`).
   - Cliquez sur **`Push Live`** puis **`Seek S`** (`ib_studio.level_teleport_s`) : Iron Bastion bascule sur le secteur `v2` avec `F4` (`v2RailDebugViz`) synchronisé en `< 2 ms`.

![Phase 3 Étape 1 — Nouveau secteur v2 + tube Bishop 3D dans Blender 5.3.0 face au rendu WebGL2 F4](/images/studio-level-v2/01-v2-new-sector-bishop-tube.webp)

2. **Courber le corridor 3D en direct (`Apply Profile` / édition Bézier → `Patch Live`)** :
   - Sélectionnez un point de contrôle (`Pt`) dans la section **Schema v2** du panneau `N` (le sélecteur synchronise automatiquement `Floor Y`, `Roll °`, `Half-W`, `Speed×`) ou déplacez une poignée en `Edit Mode`, puis cliquez sur **`Patch Live`** (`ib_studio.level_push_live(patch_only=True)`).
   - Le pont WS authentifié (`studio_bridge.mjs`, quota lourd `6/s` / plafond `512 KiB`) valide `corridorSpline` et hot-rebuild `state.v2Rail` en **`5,1 ms`** sans perdre les vagues déjà tirées ni la progression du segment.

![Phase 3 Étape 2 — Courbure live de la spline corridor 3D (dx = +65 m, 5.1 ms) répercutée dans Blender et Iron Bastion F4](/images/studio-level-v2/02-v2-live-curve-bend.webp)

3. **Ajuster dénivelé, banking `rollDeg` et largeur `halfWidth` en temps réel** :
   - Réglez **`Floor Y`** (ex. `18 m`), **`Roll °`** (`-24°`), **`Half-W`** (`16 m`) et **`Speed×`** (`1,18×`) puis cliquez sur **`Apply Profile`** (`ib_studio.level_v2_edit_point_profile`) : les côtes inclinées du tube Bishop se mettent à jour dans Blender et la caméra/hauteur de vol s'alignent en **`6,4 ms`** dans WebGL2.

![Phase 3 Étape 3 — Dénivelé (floorY = 18 m), banking (-24°) et largeur (16 m) répercutés en direct dans Blender et WebGL2 (6.4 ms)](/images/studio-level-v2/03-v2-live-elevation-roll-width.webp)

4. **Créer & calibrer un embranchement `branch_split` (`+Branch Fork`, `telegraphLeadS >= 315 m`, `u = 0`)** :
   - Cliquez sur **`Split Act`** (`ib_studio.level_v2_split_segment`) ou **`+Branch Fork`** (`ib_studio.level_v2_add_branch_split`) puis **`Edit Branch Delta`** (`ib_studio.level_v2_edit_branch_delta`) : l'addon verrouille automatiquement `telegraphLeadS >= 315 m`, le pilier central `u = 0` et la reconvergence C¹ (`du = dv = 0` aux bornes).
   - La mise à jour est reflétée en **`3,4 ms`** aussi bien sur l'overlay `F4` (`FORK IN 40m`, tunnels magenta `high_ridge` / vert `low_gorge`) qu'en vue gameplay pure (`F4` désactivé).

![Phase 3 Étape 4a — Embranchement branch_split live (telegraph 340 m >= 315 m, u = 0, 3.4 ms) en vue F4 Rail 3D](/images/studio-level-v2/04-v2-live-branch-split-f4.webp)

![Phase 3 Étape 4b — Même embranchement live en vue gameplay pure (F4 OFF, route high_ridge à floorY = 30.1 m)](/images/studio-level-v2/05-v2-live-branch-split-gameplay.webp)

5. **Non-régression stricte `v1` (`sector_01..03.json`)** :
   - Recharger `Sector = 1` (`Load` → `Push Live`, **`6,5 ms`**) restaure la cage rectiligne `IB_Guide_CorridorCage` + `22` props côté Blender et désactive proprement `state.v2Rail === null` côté WebGL2, avec parité SHA-256 intacte sur `sector_01..04.json` (`task blender:levels:check`) et `0 ULP` sur `4/4` replays `.ibr2`.

![Phase 3 Étape 5 — Non-régression v1 sector_01.json (cage rectiligne + 22 props, state.v2Rail === null en WebGL2)](/images/studio-level-v2/06-v1-s1-non-regression.webp)

### Tester le secteur vitrine natif `sector_04.json` (`schemaVersion: 2`) en jeu (`task play:v2`)

Le secteur `assets/studio/levels/sector_04.json` (**`SECTOR 04 // BISHOP CANYON FORK`**) est désormais le secteur vitrine natif **`schemaVersion: 2`** (validé par `validateLevelDefinition`, `task blender:levels:check` et round-trip **Blender `5.3.0`** `ops_level.py` : `7` points spline `3 158 m`, `floorY 0..8 m`, `5` actes nommés, **`2` embranchements `branch_split` = `4` routes jouables**, `76` props, `anchorS = 2 500 m`) tout en isolant `100 %` les secteurs `schemaVersion: 1` (`0 ULP` sur `4/4` replays `.ibr2` S1–S3 et `0 B` ajoutés au boot statique) :

1. **Lancer le Secteur 04 depuis n'importe quel point d'entrée** (source unique `assets/studio/levels/sector_04.json` avec repli offline `src/core/v2DemoLevel.js` lazy) :
   ```bash
   task play:v2
   ```
   Ou cliquez directement sur la carte **`SECTOR 04 // BISHOP CANYON FORK`** sur l'écran titre, ou ouvrez `#level4` / `#s4` / `#boss4`.
2. **Suivre les balises diégétiques 3D et l'indicateur Deep Flight (`#hud-fork-guide`)** :
   - Dès `340 m` avant chaque fourche (`telegraphLeadS >= 315 m`, soit `≥ 2,5 s` d'anticipation même à boost max `126 u/s`), `src/graphics/v2ForkBeacons.js` (chunk lazy `0 B` au boot, `7` meshes `0-GC`) projette dans le repère Bishop `(s, u, v)` les portails gauche/droite (ambre `#ffb020` = bonus score, émeraude `#3be8a8` = voie rapide), le pylône central `u = 0` et `3` stations de chevrons d'approche.
   - Simultanément, la caméra adaptative (`cameraDirector.js`) élargit doucement le champ de vision (`focal -2,0 mm`, `camZ +1,4 m`) et l'indicateur HUD Deep Flight `#hud-fork-guide` affiche les deux voies et la distance quantifiée par pas de `10 m` sans écriture DOM redondante (`domFast.js`).

![Phase 4 — Télégraphie Fork 1 : balises 3D Bishop et HUD Deep Flight visant High Ridge](/images/level-design/phase4-01-s4-fork1-telegraph-beacons.webp)

![Phase 4 — Bascule visée à droite : portail émeraude Fast Gorge et HUD synchronisé](/images/level-design/phase4-02-s4-fork1-aim-switch-right.webp)

3. **Enchaîner les 2 fourches (`4` routes) jusqu'à l'arène Boss Canyon Goliath** :
   - **Fork 1 (`act2_island_fork`, `s = 680 → 1 240 m`)** : `HIGH RIDGE (+1500)` surélevé (`+13,5 m`, viaduc exclusif) vs `FAST GORGE (1.22X)` slalom rivière.
   - **Acte 3 (`act3_canopy_breather`, `1 240 → 1 620 m`)** : montée continue sur plateau canyon (`floorY 6..8 m`) et comms d'annonce.
   - **Fork 2 (`act4_spire_split`, `1 620 → 2 160 m`)** : `UPPER SKYWAY (+2000)` crête haute précision vs `LOWER TRENCH (+500 / 1.26X)` tranchée haute vitesse.
   - **Reconvergence C¹ & Boss (`2 160 → 2 500 m`)** : amortissement de roll `reconvergeBlend` puis alignement droit sur l'arène `GOLIATH CANYON DREADNOUGHT`.

![Phase 4 — Télégraphie Fork 2 sur plateau surélevé : chevrons dorés Upper Skyway vs Lower Trench](/images/level-design/phase4-03-s4-fork2-spire-telegraph.webp)

![Phase 4 — Traversée Upper Skyway et transition fluide vers le combat Boss Canyon Goliath](/images/level-design/phase4-04-s4-branch-vs-boss-arena.webp)

![Phase 4 — Lisibilité Mobile Tactile 844x390 : #hud-fork-guide et balises 3D sans chevauchement](/images/level-design/phase4-05-s4-mobile-hud-fork-guide.webp)

4. **Valider en continu par sonde E2E automatisée** :

   ```bash
   task probe:phase4:e2e
   ```

   Vérifie en live WebGL2 Vulkan `1920×1080` + Mobile Touch `844×390` les `4` routes, la bascule d'aim clavier/gamepad, les balises 3D, la caméra adaptative, l'arène Boss et génère le screencast H.264 `.mp4`.

5. **Visualiser les courbes, segments et portails en 3D in-game (`task play:v2:debug` / `F4` + `P`)** :
   - `task play:v2:debug` active automatiquement l'overlay ST4D `F4` (`src/graphics/v2RailDebugViz.js`, chunk lazy `0 B` au boot) : tubes 3D colorés par segment/branche, sections `[±halfWidth, minY..maxY]` inclinées par `roll(s)`, portails `TELEGRAPH` / `FORK SPLIT` (`u = 0`) / `RECONVERGE C¹` / `BOSS ANCHOR`, et caméra libre 3D **`P`** étendue à `380 m` de rayon d'orbite.

![Visualisation debug 3D in-game des trajectoires, segments et embranchements réconvergents (F4 + Orbite P)](/images/level-design/pr2b-05-debug-trajectories-3d.webp)
