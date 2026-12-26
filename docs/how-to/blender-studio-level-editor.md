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

## Étape 3 — Créer un nouveau Secteur `S4+` en 1 clic (0 ligne de JS)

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
```

---

## Tester un secteur `schemaVersion: 2` (Rail 3D Bishop & Fourche réconvergente)

Le moteur supporte nativement les niveaux JSON **`schemaVersion: 2`** (`corridorSpline` en repère Bishop / Parallel Transport Float64 `0-GC`, `segments` hybrides `s + segTimer + sWindow`, et `branch_split` réconvergents C¹ avec `telegraphLeadS >= 315 m`, voir [ADR-0024](../adr/0024-level-design-v2-altitude-contract-and-3d-rail.md)) tout en isolant `100 %` les secteurs `schemaVersion: 1` (`0 ULP` sur les replays `IBR2` S1–S3) :

1. **Lancer le secteur vitrine interactif** (`src/core/v2DemoLevel.js`, chunk lazy `0 B` au boot S1–S3) :
   ```bash
   task play:v2
   ```
2. **Injecter ou tester un JSON `schemaVersion: 2` personnalisé** :
   - Définissez `corridorSpline.points` (`co`, `handleLeft`, `handleRight`, `rollDeg`, `halfWidth`, `minY`, `maxY`, `speedMul`), `segments` (`corridor` ou `branch_split` avec `telegraphLeadS >= 315`, `gates`, `defaultBranchId`, `branches.<id>.splineDelta`) et `bossArena.anchorS`.
   - Les décors ancrés sur l'eau (`canyoncliff`, `butte`, `boulder`, `bridge` avec `groundToWater: true`) conservent leurs colliers d'écume affleurants sur `waterFloorY = 0 m` et s'orientent automatiquement selon la tangente `yaw` de la courbe 3D.

![Couloir courbe 3D Bishop avec pont aqueduc orienté selon la tangente et colliers d'écume sur Y = 0](/images/level-design/pr2b-01-corridor-scurve-3d.webp)

![Reconvergence C1 post-fourche avec banking inversé avant l'arène Boss](/images/level-design/pr2b-04-reconvergence-c1.webp)

3. **Visualiser les courbes, segments et portails en 3D in-game (`task play:v2:debug` / `F4` + `P`)** :
   - `task play:v2:debug` active automatiquement l'overlay ST4D `F4` (`src/graphics/v2RailDebugViz.js`, chunk lazy `0 B` au boot) : tubes 3D colorés par segment/branche, sections `[±halfWidth, minY..maxY]` inclinées par `roll(s)`, portails `TELEGRAPH` / `FORK SPLIT` (`u = 0`) / `RECONVERGE C¹` / `BOSS ANCHOR`, et caméra libre 3D **`P`** étendue à `380 m` de rayon d'orbite.

![Visualisation debug 3D in-game des trajectoires, segments et embranchements réconvergents (F4 + Orbite P)](/images/level-design/pr2b-05-debug-trajectories-3d.webp)
