# ADR-0024 — Level Design Non-Linéaire, Contrat d'Altitude Spatial Unifié & Schema v2

- **Statut** : Accepté & Clôturé (**Epic `#262` `4/4` phases livrées** : Phase 1 `#263`, PR 2A `#270`, PR 2B `#273`, Phase 3 `#265`/`#279` & **Phase 4 `#266`** — secteur vitrine `sector_04.json` v2 natif `2` forks / `4` routes / `5` actes, balises 3D diégétiques lazy `v2ForkBeacons.js`, guidage caméra adaptatif & HUD Deep Flight `#hud-fork-guide`, `0 ULP` sur `4/4` `.ibr2`)
- **Date** : 2026-12-26
- **Issues / Epic** : Epic `#262` · Phase 1 `#263` (Audit, Pacing & ADR) · Débloque Phase 2 `#264` (**PR 2A** Gate Socle S3 + **PR 2B** Moteur v2), Phase 3 `#265` (Blender Studio v2) et Phase 4 `#266` (Contenu `sector_04` v2 & UX)

## Contexte & Audit Factuel de l'Existant (`S1–S4`)

L'audit complet du code (`src/`, `assets/studio/levels/`, `blender/iron_bastion_studio/`), une capture live WebGL2 **Desktop `1920×1080` Vulkan** sur la descente cascade du Secteur 3 (`94` ticks consécutifs à `60 Hz`, `0` erreur console) et l'instrumentation déterministe du pacing (`task audit:pacing`) exposent **trois verrous structurels** qui empêchent toute évolution vers un level design non-linéaire tant qu'ils ne sont pas traités par contrat :

1. **Couplage rigide au rail 1D rectiligne sur Z** (`CORRIDOR_SPAN = 355 m`, boîte constante `±26 m`, `z_ship = 0`).
2. **Désynchronisation visuelle active sur S3 (`state.plateauY`)** : `128` occurrences dans `41` fichiers de `src/` (`302` occurrences dans `90` fichiers hors `docs/` et `dist/`), dont **18 consommateurs graphiques/rendu** appliquant quatre politiques incompatibles (translation monde en bloc, lag `60 Hz` non interpolé par `effAlpha`, snaps binaires à `7 m`, et hypothèse d'un unique plancher plat scalaire).
3. **Découplage chronologique total `phaseTimer` vs `worldScrollZ`** : les vagues et G-Rings se déclenchent exclusivement au chronomètre (`state.phaseTimer`) tandis que les décors et set-pieces (cascade S3) avancent à `worldScrollZ`, créant un écart de distance parcourue de **`2,83×`** entre freinage et boost et une dérive de **`28,68 s`** (`61,0 %` de la Phase 1) sur le déclenchement de la chute S3.

---

## 1. Cartographie Sourcée des Couplages au Rail 1D Z

| Domaine                       | Fichier & Lignes                                                                                                            | Symbole / Constante vérifiée                                                                                               | Couplage rectiligne / Contrainte v2                                                                                                                                               |
| :---------------------------- | :-------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bornes couloir SSOT**       | `src/core/worldSpecs.js` (`L33–L48`)                                                                                        | `CORRIDOR_BOUNDS` (`boundX: 26`, `minY: 2.2`, `maxY: 20.5`, `plateauY: 14`, `minZ: -310`, `maxZ: 45`, `spanZ: 355`)        | Boîte AABB constante alignée sur `-Z` ; recyclage modulo `355 m` incompatible avec des actes non périodiques ou courbes 3D sans repère curviligne.                                |
| **Scrolling, wrap & cascade** | `src/gameplay/sector.js` (`L43, L106, L245–L365`)                                                                           | `BOSS_BACKDROP_CULL_Z` (`{ 3: -140, DEFAULT: -180 }`), `getWaterfallFloorY(z)`, `stepWaterfallDrop`, `stepPhase1Director`  | Décors translatés `+dz` puis recyclés `z -= 355` ; chute S3 unique hard-codée (`startZ = -1480`, `42 m`, `kin.shipPos.y += dY` cosmétique) ; vagues/rings sur `phaseTimer += dt`. |
| **Trajectoires ennemies**     | `src/gameplay/patterns.js` (`L106–L210`)                                                                                    | `PATTERN_STEPS` (`10` patterns dont `bezier`)                                                                              | Clamp vertical `minY/maxY` sur plancher plat ; seul `pattern === 'bezier'` consomme `evaluateBezierCurve` (`0` courbe S1–S3, `2` en S4).                                          |
| **Thrust & caméra**           | `src/gameplay/cameraRig.js` (`L20–L27, L192, L249–L273`)                                                                    | `BASE_CRUISE_SPEED = 72`, `MAX_BOOST_SPEED = 126`, `BRAKE_TARGET_SPEED = 34`, `worldScrollZ += worldSpeed * dt`            | Clamp joueur strict `±boundX` et `floor + [minY, maxY]` avec `floor = state.plateauY \|\| 0` ; zéro tangente/roll de centerline.                                                  |
| **Physique & collisions**     | `src/physics/PhysicsEngine.js` (`L239–L241`)                                                                                | `clamp(kin.shipPos.x + sepX, ±boundX)`, `floor = state.plateauY \|\| 0`                                                    | Résolution OBB et clamp couloir exprimés en coordonnées cartésiennes globales `(x, y, z = 0)` autour d'un sol scalaire unique.                                                    |
| **PVS analytique BVH**        | `src/core/visibilityPvs.js` (`L20, L145–L156, L359–L360`)                                                                   | `buildCameraVolumePoses` (`x ∈ [-26, 26]`, `y ∈ floorY + [2.2, 20.5]`, `z = 0`)                                            | Volume caméra `Ω_cam` échantillonné dans la boîte rectiligne ; occludeurs soleil supposés `< CORRIDOR_SPAN`.                                                                      |
| **Ombres Hero Focus**         | `src/graphics/bossShadows.js` (`L598–L599`)                                                                                 | `_heroTransMat4.makeTranslation(0, 0, -(currentZ - heroBakeZ))`                                                            | Commentaire invariant explicite : _« Phase 1 corridor scenery slots only scroll along Z (X/Y fixed between periodic bakes) »_.                                                    |
| **FSM & transitions**         | `src/core/gameFsm.js` (`L76–L85`), `src/core/transitionContract.js`                                                         | `CORRIDOR_PLAY → BOSS_APPROACH (3.0 s) → BOSS_REVEAL (2.3 s) → BOSS_COMBAT`                                                | Séquence linéaire unique par secteur ; pas de notion d'acte/segment ni de bifurcation réconvergente.                                                                              |
| **Replays binaires IBR2**     | `src/core/replayFormat.js` (`L7, L10, L13, L19`)                                                                            | `IBR2_VERSION = 2`, `SIM_COMPAT_VERSION = 1`, `IBR2_TICK_HZ = 60`, `8 B/tick`                                              | `replays/campaign.ibr2` et `sector1..3.ibr2` verrouillés à **`0 ULP`** : aucune dérive autorisée sur le chemin `schemaVersion: 1`.                                                |
| **Schema & LUT Bézier**       | `src/core/levelSchema.js` (`L10, L83–L103`), `src/gameplay/levelLoader.js` (`L131–L180`)                                    | `LEVEL_SCHEMA_VERSION = 1` (`levelSchema.js`), `compileBezierCurve(def, 64)` (`levelLoader.js`, `Float64Array` zéro-alloc) | LUT arc-length déterministe déjà présent et prêt à être réutilisé pour une spline 3D de corridor en `v2`.                                                                         |
| **Blender 5.3.0 Studio**      | `blender/iron_bastion_studio/ops_level.py` (`L691`), `blender/iron_bastion_studio/gizmos_corridor.py` (`L9–L11, L115–L123`) | `IB_Level_Guides` (cage rectiligne `±26 × [2.2..20.5] × [-310..45]`)                                                       | Exporte/live-sync `schemaVersion: 1` (`22 / 36 / 168 / 14` props pour S1–S4) ; aucune primitive spline couloir, acte ou gate.                                                     |

---

## 2. Audit Exhaustif des 18 Consommateurs Graphiques de `state.plateauY` (Bug S3)

Les **4 classes de défauts** identifiées sur les 18 consommateurs graphiques/rendu (hors 2 inspecteurs debug `shadowDebugger.js` / `giInspector.js` et consommateurs simulation `sector.js`, `cameraRig.js`, `cameraDirector.js`, `cameraSpecs.js`, `PhysicsEngine.js`, `combatSystem.js`, `combatDebris.js`, `combatVfx.js`, `transitionDirector.js`, `missionDirector.js`, `sectorCheckpointRuntime.js`, `hud.js`) sont :

- **(A) Décorrélation spatiale (translation monde en bloc)** : l'élément suit `state.plateauY` global alors que les props 3D physiques sont ancrés sur la marche spatiale binaire `getWaterfallFloorY(z) ∈ {14, 0}`.
- **(B) Lag d'interpolation `60 Hz` vs `120+ Hz`** : `state.plateauY` est lu sans interpolation `effAlpha` dans `src/app/loop.js`, produisant des sauts discrets jusqu'à **`0,576 m` à `120 Hz`** (`0,863 m` à `240 Hz`) face au vaisseau/caméra interpolés.
- **(C) Snap binaire brutal à `7 m` (et littéral `14.0`)** : bascule instantanée `14,0 m → 0,0 m` en 1 tick (`16,67 ms`) dès `plateauY < 7`.
- **(D) Hypothèse de plancher plat scalaire unique** : shader/bake/AO/GI suppose une altitude unique pour toute la scène, incompatible avec un relief continu ou deux niveaux simultanément visibles.

|  #  | Fichier & Lignes                                                    | Consommateur / Symbole                                        | Formule / Seuil vérifié                                                                          |    Défauts    |
| :-: | :------------------------------------------------------------------ | :------------------------------------------------------------ | :----------------------------------------------------------------------------------------------- | :-----------: |
|  1  | `src/app/loop.js` (`L309, L351`)                                    | Dispatch `updateBiome` & `volumetricClouds`                   | `state.plateauY \|\| 0` (non interpolé par `effAlpha`, contrairement à `renderScrollZ`)          |    **(B)**    |
|  2  | `src/graphics/backdrop.js` (`L349, L392–L399`)                      | `vistaBackdrop` (`vista-ring-amazon`, `r = 368 m`)            | `rings[2].position.y = plateauY` (translation verticale en bloc de l'horizon 360°)               |  **(A)(B)**   |
|  3  | `src/graphics/parallaxCurtains.js` (`L347, L351`)                   | `biome-parallax-impostors` & `backWall`                       | `uParallaxFloorY = plateauY`, `backWall.uFloorY = plateauY` (forêt lointaine translatée en bloc) |  **(A)(B)**   |
|  4  | `src/graphics/jungleWildlife.js` (`L250, L253`)                     | `s3-jungle-wildlife` & `motes`                                | `uWildFloorY = plateauY`, `motes.uFloorY = plateauY` (nuées déplacées en bloc)                   |  **(A)(B)**   |
|  5  | `src/graphics/cloudSky.js` (`L216`)                                 | `volumetricClouds.update` (via `loop.js:309`)                 | Câblage résiduel `cloudArgs.plateauY` vers `update: () => {}` (no-op depuis ADR-0016)            |   _(mort)_    |
|  6  | `src/graphics/surfaceFxShader.js` (`L15–L16, L41–L43`)              | `syncWaterlineUniforms` (`uWaterlineParams.x`)                | `plateauY >= 7 ? 14.0 : 0.0` (bande mouillée capillaire snapée `14 → 0` en 1 tick)               |  **(C)(D)**   |
|  7  | `src/graphics/surfaceFxShader.js` (`L53–L57`)                       | `syncRiverMistUniforms` (`uRiverMistParams.y`)                | `plateauY >= 7 ? 14.0 : 0.0` (brume fluviale téléportée de `14 m` sur les ponts/rives)           |  **(C)(D)**   |
|  8  | `src/graphics/waterReflections.js` (`L41–L42, L308`)                | `waterReflections.update` (`uWaterReflMeta.x`)                | `waterY = plateauY >= 7 ? 14.0 : 0.0` + `needsInitialRender = true`                              |  **(C)(D)**   |
|  9  | `src/graphics/shipReflections.js` (`L284`)                          | `shipReflections.decideCaptureMode`                           | `waterY = (state?.plateauY \|\| 0) >= 7 ? 14.0 : 0.0` (seuil littéral brut + recapture 6 faces)  |  **(C)(D)**   |
| 10  | `src/graphics/staticShadows.js` (`L70–L71, L391, L442`)             | `staticShadows.update` & `syncWaterSoftShadow`                | `py = plateauY >= 7 ? 14 : 0` (rebake sec au seuil `7 m`) ; fondu eau sur `rawPy` non interpolé  | **(B)(C)(D)** |
| 11  | `src/graphics/staticShadowGeometry.js` (`L23–L24, L450, L521`)      | `collectPeriodicTightBounds` & `resolveLowerBasinBucket`      | Constantes `S3_PLATEAU_Y = 14`, `S3_PLATEAU_MID_Y = 7`, buckets binaires haut/bas                |  **(C)(D)**   |
| 12  | `src/graphics/bossShadows.js` (`L165, L202, L507, L582, L598–L599`) | `fitBossOrthoCamera`, `fitHeroFocusCamera`, `updateHeroFocus` | `rayDrop(maxY - plateauY)`, clé bake `round(plateauY*10)`, translation Hero Z-only (`ΔX=ΔY=0`)   |    **(D)**    |
| 13  | `src/graphics/giSystem.js` (`L150, L452`)                           | `precomputedGi.update` (`U.uGiParams.value.z`)                | `uGiParams.z = state.plateauY \|\| 0` (plancher GI uniforme sur tout le frustum, non interpolé)  |  **(B)(D)**   |
| 14  | `src/graphics/contactAo.js` (`L60, L144, L212`)                     | `contactAo.update` (Arwing + tous ennemis)                    | `sy = state?.plateauY \|\| 0` (projette les ennemis du bassin bas sur `y = 14 m` avant la chute) |  **(B)(D)**   |
| 15  | `src/graphics/waterVfx.js` (`L450, L480–L495`)                      | `waterVfx.update` (sillages, spray, brume)                    | `waterY = state.plateauY \|\| 0` (hauteur unique pour joueur + ennemis à des Z différents)       |  **(B)(D)**   |
| 16  | `src/graphics/waterPenetration.js` (`L512, L517`)                   | `waterPenetration.update` (`uWaterY`)                         | `waterY = state.plateauY \|\| 0` (plan de coupe immergé global non interpolé)                    |  **(B)(D)**   |
| 17  | `src/graphics/arwingVisuals.js` (`L441`)                            | `updateSpeedLines` (`uYOff`)                                  | `uYOff: state.plateauY \|\| 0` (lignes de vitesse en marches `60 Hz`)                            |    **(B)**    |
| 18  | `src/graphics/sceneVisualSystems.js` (`L383, L437`)                 | `stepPyroContinuous` & `interpolateArenas`                    | Passe `state.plateauY \|\| 0` brut aux boules de feu/reflets eau pyrotechnie                     |  **(B)(D)**   |

> **Note debug (`+2` visualizers)** : `src/graphics/shadowDebugger.js` (`L171, L270, L282`) et `src/graphics/giInspector.js` (`L415`) consomment également `state.plateauY` pour l'overlay F6/F7 et seront alignés sur le même contrat en PR 2A.

---

## 3. Preuve Empirique Live — Descente Cascade S3 (`1920×1080` Vulkan)

Capturée en WebGL2 natif Vulkan (`./scripts/serve.sh`, preset `HIGH`, `0` erreur console, `94` ticks consécutifs `60 Hz` de `wfZ = -60,4 m` à `+50,0 m`) :

| Instant clé | `simTime` | `wfZ` | `plateauY` | `vistaRing` / `backWall` / `motes` / `GI` | `waterline` / `mist` / `waterRefl` / `shipRefl` / `staticShad` | Props visibles (`y=14` / `y=0`) | `|ΔY|` tick (`lag 120 Hz`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Pré-lèvre** | `19,950 s` | `-43,6 m` | `14,000 m` | **`14,000 m`** | **`14,000 m`** | `22` haut / **`106` bas** | `0,000 m` (`0,000 m`) |
| **2. Avant snap `7 m`** | `20,667 s` | `+8,0 m` | **`7,953 m`** | **`7,953 m`** _(dérive)_ | **`14,000 m`** _(figé haut)_ | `4` haut / **`133` bas** | `1,025 m` (`0,512 m`) |
| **3. Après snap `7 m` (+1 tick)** | `20,683 s` | `+9,2 m` | **`6,802 m`** | **`6,802 m`** _(dérive)_ | **`0,000 m`** _(SNAP `-14 m`)_ | `2` haut / **`133` bas** | **`1,151 m` (`0,576 m`)** |
| **4. Bassin bas stabilisé** | `21,067 s` | `+36,8 m` | `0,000 m` | `0,000 m` | `0,000 m` | `0` haut / `138` bas | `0,000 m` (`0,000 m`) |

![S3 pré-lèvre : plateauY = 14 m, 106 props du bassin bas déjà visibles sous un horizon/parallax/brume verrouillé à 14 m](/images/level-design/s3-waterfall-01-pre-lip-14m.webp)
_1. Pré-lèvre (`t = 19,950 s`, `wfZ = -43,6 m`, `plateauY = 14,0 m`) : `106` props du bassin inférieur (`y = 0 m`, dont l'arche de pierre) sont déjà visibles dans le frustum pendant que `vista-ring-amazon`, `parallaxCurtains`, la brume fluviale et les ombres restent verrouillés à `14,0 m`._

![S3 1 tick avant snap 7 m : plateauY = 7,953 m, vista/parallax glissent tandis que brume/waterline/reflets restent à 14 m](/images/level-design/s3-waterfall-02-before-snap-7p95m.webp)
_2. Frame 57 (`t = 20,667 s`, `wfZ = +8,0 m`, `plateauY = 7,953 m`) : les montagnes Tepui et rideaux parallax ont chuté de `6,05 m` en bloc tandis que la brume fluviale et la bande mouillée restent accrochées à `14,0 m` en haut des piliers du pont._

![S3 1 tick après snap 7 m : plateauY = 6,802 m, téléportation instantanée -14 m de la brume/waterline/reflets/ombres](/images/level-design/s3-waterfall-03-after-snap-6p80m.webp)
_3. Frame 58 (`t = 20,683 s`, `16,67 ms` plus tard, `plateauY = 6,802 m`) : passage sous le seuil `7 m` — saut binaire instantané `-14,0 m` de la brume fluviale (le haut du pont s'éclaircit brutalement, le fleuve en bas se voile), de la bande mouillée, des reflets et du rebake `staticShadows`, plus décrochage `-1,151 m` de l'horizon et du vaisseau._

![Différence tri-part Frame 57 vs Frame 58 amplifiée x4 mettant en évidence la chute de l'horizon et le snap -14 m](/images/level-design/s3-waterfall-snap-7m-diff4x.webp)
_Preuve tri-part `Frame 57 (7,953 m) | Frame 58 (6,802 m) | DIFF ×4` sur `16,67 ms` : les contours lumineux orange/magenta sur tout l'horizon Tepui (`vista-ring-amazon`), la canopée `parallaxCurtains` et le voile de brume autour du pont confirment visuellement la double désynchronisation (glissement continu + snap `-14 m`)._

![S3 bassin inférieur stabilisé à 0 m avec vagues chronologiques en plein rétablissement](/images/level-design/s3-waterfall-04-lower-basin-0m.webp)
_4. Bassin bas (`t = 21,067 s`, `wfZ = +36,8 m`, `plateauY = 0,0 m`) : retour en régime plat, mais la vague chronologique `phaseTimer` traverse la caméra en pleine récupération post-cascade._

---

## 4. Baseline Chiffrée Pacing & Rejouabilité (`S1–S4`, `task audit:pacing`)

Mesurée de façon 100 % déterministe à `60 Hz` par [scripts/audit_level_pacing.mjs](../../scripts/audit_level_pacing.mjs) (`task audit:pacing`, répliquant l'intégrateur de poussée/carburant de `src/gameplay/cameraRig.js` et le directeur Phase 1 de `src/gameplay/sector.js`) :

| Secteur           | Schema | Durée active (s) | Évén./s | Ennemis/s | Gap max / Tail idle (s) | `worldScrollZ` Brake / Cruise / Boost (m) | Ratio Boost/Brake | Wraps `355 m` (Cruise) | Patterns (`H` bits) | Ennemis (`H` bits) | Bézier % | Branches |
| :---------------- | :----: | :--------------: | :-----: | :-------: | :---------------------: | :---------------------------------------: | :---------------: | :--------------------: | :-----------------: | :----------------: | :------: | :------: |
| **S1 (`ocean`)**  |  `v1`  |     `47,017`     | `0,340` |  `0,702`  |      `4,80 / 4,80`      |        `1603,3 / 3385,2 / 4541,4`         |   **`2,833×`**    |        `9,54×`         |    `1` (`0,000`)    |   `3` (`1,200`)    | `0,0 %`  |   `1`    |
| **S2 (`canyon`)** |  `v1`  |     `47,017`     | `0,340` |  `1,000`  |      `4,80 / 4,80`      |        `1603,3 / 3385,2 / 4541,4`         |   **`2,833×`**    |        `9,54×`         |    `4` (`1,863`)    |   `3` (`1,440`)    | `0,0 %`  |   `1`    |
| **S3 (`jungle`)** |  `v1`  |     `47,017`     | `0,362` |  `1,042`  |      `4,80 / 4,80`      |        `1603,3 / 3385,2 / 4541,4`         |   **`2,833×`**    |        `9,54×`         |    `4` (`1,875`)    |   `3` (`1,372`)    | `0,0 %`  |   `1`    |
| **S4 (`canyon`)** |  `v1`  |     `31,017`     | `0,322` |  `0,451`  |      `5,00 / 3,00`      |        `1059,3 / 2233,2 / 3036,0`         |   **`2,866×`**    |        `6,29×`         |    `4` (`1,788`)    |   `2` (`0,863`)    | `42,9 %` |   `1`    |

### Enseignements quantitatifs clés

1. **Dérive set-piece S3 (`Δ = 28,68 s`)** : la chute cascade (`startZ = -1480`) se déclenche à **`t = 14,37 s`** en boost, **`20,40 s`** en cruise et **`43,05 s`** en freinage — elle entre en collision aléatoire avec les vagues `3`, `5` ou `10` (à `3,95 s` du boss en brake !).
2. **Monotonie spatiale & chronologique** : les 3 secteurs campagne ont **exactement la même grille temporelle** (`47,0 s`, `11` vagues toutes les `4,0 s`, `5` G-Rings toutes les `8,5 s`, `4,8 s` de temps mort final avant le boss), `9,54` boucles identiques du même ruban de `355 m`, `0` embranchement (`branchCount = 1`) et `0,0 rad/m` de courbure. En S1, `100 %` des ennemis utilisent un unique pattern (`H = 0,000 bits`).

---

## 5. Étude Comparative Chiffrée — Scénarios A / B / C & Arbitrage Déclenchement

### 5.1 Comparatif Architectural (Scénarios A, B, C)

| Critère (Direction optimale)                          | **Scénario A (Retenu)** : Rail 3D curviligne + embranchements locaux réconvergents                                                                                                               | **Scénario B** : Graphe macro DAG (sous-secteurs & boss alternatifs)                                             | **Scénario C** : Hybride Rail + Arènes semi-ouvertes (All-Range 360°)                                        |
| :---------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| **Ce qu'on achète (Gains)**                           | Actes nommés, spline 3D `(x(s), y(s), roll(s))`, profils continus d'altitude/largeur/vitesse, `2–3` gates risque/récompense réconvergeant avant le boss. Réutilise `compileBezierCurve` Float64. | Rejouabilité macro forte (routes menant à des biomes/boss distincts).                                            | Liberté spatiale 360° sur certaines phases, sensations dogfight libre.                                       |
| **Prix exact (Coûts / Limites)**                      | Reste un rail-shooter (pas de demi-tour libre) ; impose un repère curviligne sans torsion et la migration PVS/culling/ombres sur `s`.                                                            | Multiplication `×2–3` des assets 3D, biomes, boss et matrices QA/replays.                                        | Refonte majeure de `PhysicsEngine`, `patterns`, `cameraRig`, PVS 3D, HUD radar et IA 360°.                   |
| **Complexité moteur/physique (`↓`)**                  | **Modérée** (repère Bishop `(s, u, v)` ; OBB/clamps inchangés en repère local `(u, v)`).                                                                                                         | **Élevée** (multi-FSM, transitions dynamiques multi-boss, préchargement inter-secteurs).                         | **Très élevée** (changement de paradigme physique, caméra 6-DOF, ciblage hors-frustum).                      |
| **Surcoût Sim CPU / frame (`↓`)**                     | **`≤ +0,10 ms`** (1 lookup LUT Float64 `O(log N)` + interpolation Bishop zéro-alloc par tick).                                                                                                   | `+0,15 à +0,30 ms` (gestion pools multi-biomes).                                                                 | `+0,60 à +1,50 ms` (broadphase 3D non-structurée, IA steering 360°).                                         |
| **Budget GPU / VRAM & Warm-up `#257` (`↓`)**          | **`+0 MB` VRAM** (réutilise les biomes/atlas existants, `0` shader/RT supplémentaire ; neutre pour `#257`).                                                                                      | **`+15 à +40 MB` VRAM** (pré-chargement multi-secteurs / multi-boss → aggrave `#257` sur Mobile Brave `120 Hz`). | **`+20 à +50 MB` VRAM** (skybox/arènes 360° + shadow frustums dynamiques omnis → risque `120 Hz` Mali-G610). |
| **Effort Blender 5.3.0 Studio (`#228`/`#234`) (`↓`)** | **Moyen** (`ops_level.py` spline/actes/gates + `gizmos_corridor.py` tube 3D).                                                                                                                    | **Élevé** (éditeur de graphe multi-scènes + live-sync multi-fichiers).                                           | **Très élevé** (volumes de navigation 3D, waypoints spatiaux, arènes 360°).                                  |
| **Risque déterminisme `IBR2 0 ULP` (`↓`)**            | **Faible** (`schemaVersion: 1` isolé bit-exact ; `v2` déterministe en Float64 `60 Hz`).                                                                                                          | **Moyen** (matrice de replays multi-branches explosive à maintenir en CI).                                       | **Élevé** (dérive flottante quaternions/caméra 360°, seek checkpoints complexifié).                          |

**Décision** : **Scénario A retenu** — meilleur ratio valeur gameplay / risque / compatibilité Mobile `120 Hz` (`#257`) et Blender Studio (`#234`). Le format `schemaVersion: 2` reste extensible vers un DAG macro (Scénario B) après v1.0 sans casser les niveaux v2.

### 5.2 Arbitrage du Modèle de Déclenchement (`s` pur vs Hybride)

| Modèle                                                                                           | Ce qu'on achète (`↑`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Prix exact / Risques (`↓`)                                                                                                                                                                              |  Verdict   |
| :----------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------: |
| **Option 1 — Distance curviligne `s` (`worldScrollZ`) pure**                                     | Synchronisation géométrique parfaite (`100 %` déterministe sur l'espace) ; le boost accélère réellement l'arrivée au boss (`0` dérive cascade).                                                                                                                                                                                                                                                                                                                                       | Sous boost soutenu (`126 u/s`), les vagues compressent de **`×1,75`** (empilement d'ennemis, risque de saturation pools/difficulté injuste) ; sous freinage (`34 u/s`), temps morts **`×2,1`** (ennui). |   Rejeté   |
| **Option 2 (Retenue) — Hybride (`s` géométrie/actes/gates + horloge locale segment `segTimer`)** | **Zéro dérive spatiale** sur les set-pieces, dénivelés, gates d'embranchement et transitions d'actes (tous ancrés sur `s`) ; **densité de combat calibrée** (`enemies/s` stable quel que soit le boost/brake) grâce à l'horloge locale `segTimer` déclenchée à l'entrée du segment ; garde-fou anti-stall natif (`minSpeed >= 34 u/s` ⇒ borne supérieure de durée garantie) + fenêtre `sWindow: [sMin, sMax]` pour empêcher une vague de chevaucher un set-piece (comme la chute S3). | Double clé d'authoring dans `segments[]` (`startS`/`endS` pour l'espace, `offsetSec` ou `atS` optionnel par vague), légèrement plus riche à valider dans `levelSchema.js` et Blender Studio.            | **Retenu** |

---

## 6. Décisions Verrouillées par ADR-0024

### 6.1 Contrat Spatial & Interpolé Unifié d'Altitude (PR 2A — `#264`)

Pour éradiquer les 4 classes de défauts S3 avant tout code v2, **PR 2A** remplace le broadcast ad-hoc du scalaire global `state.plateauY` par un **contrat d'altitude spatial unique** (`FloorProfile`, `0-GC`, partagé sim + rendu) :

```js
// Contrat PR 2A (pure core, 0-GC, compatible v1 S1-S3 et v2)
const altitudeFrame = {
  prevCameraFloorY: 0, // Altitude sol à la position joueur/caméra au tick N-1 (m)
  currCameraFloorY: 0, // Altitude sol à la position joueur/caméra au tick N (m)
  renderFloorY: 0,     // lerp(prevCameraFloorY, currCameraFloorY, effAlpha) — calculé 1× dans loop.js
  evalFloorYAtZ(zWorld), // Profil spatial exact au point zWorld (v1 S3: rampe lissée ou step cascade; v2: spline y(s))
  isDualTierActive,    // true quand un dénivelé (ex. lèvre cascade) est dans le frustum [-310, 45]
  transitionZWorld,    // Position Z monde de la lèvre (pour shaders eau/brume/waterline sans snap 7 m)
};
```

#### Plan de migration exact des 18 consommateurs en PR 2A

| Groupe de consommateurs                  | Fichiers                                                                                                                                                                                       | Contrat PR 2A (fin de la désynchro S3)                                                                                                                                                                                                                                                                                                                                                                         |
| :--------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Interpolateur central**                | `src/app/loop.js`                                                                                                                                                                              | Calculer `renderFloorY = lerp(state.prevPlateauY, state.plateauY, effAlpha)` 1 fois/frame (`0` lag `120/240 Hz`) et supprimer le champ mort `cloudArgs.plateauY` (`cloudSky.js`).                                                                                                                                                                                                                              |
| **Décors lointains & ambiance**          | `src/graphics/backdrop.js`, `src/graphics/parallaxCurtains.js`, `src/graphics/jungleWildlife.js`                                                                                               | **Fin de la translation verticale en bloc** : ancrer l'horizon Tepui (`vista-ring-amazon`) au repère monde fixe du bassin cible (ou offset amorti indépendant du drop local `14 m`) ; évaluer `parallaxCurtains` et `jungleWildlife` par instance via `step/smoothstep(worldZ, transitionZ)` en vertex shader (chaque arbre/nuée reste rivé à son plateau réel : haut derrière la lèvre, bas devant la lèvre). |
| **Shaders eau, brume & reflets**         | `src/graphics/surfaceFxShader.js`, `src/graphics/waterReflections.js`, `src/graphics/shipReflections.js`                                                                                       | **Élimination du snap binaire `7 m` et du littéral `14.0`** (`shipReflections.js:284`) : injecter `(uWaterTransitionZ, uUpperWaterY, uLowerWaterY)` dans `surfaceFxShader` (`waterY(wp.z)` per-pixel sans snap global) ; transitions de plans de reflets pilotées par `renderFloorY` avec fondu croisé propre (hystérésis/crossfade, zéro pop sur 1 tick).                                                     |
| **Ombres statiques & Hero Focus**        | `src/graphics/staticShadows.js`, `src/graphics/staticShadowGeometry.js`, `src/graphics/bossShadows.js`                                                                                         | Remplacer le seuil binaire `S3_PLATEAU_MID_Y = 7` par des bornes couvrant `[minFloorY, maxFloorY]` actifs dans le frustum ; généraliser `_heroTransMat4.makeTranslation(dx, dy, dz)` pour lever l'invariant Z-only (`bossShadows.js:598`).                                                                                                                                                                     |
| **GI, Contact AO, VFX Eau & SpeedLines** | `src/graphics/giSystem.js`, `src/graphics/contactAo.js`, `src/graphics/waterVfx.js`, `src/graphics/waterPenetration.js`, `src/graphics/arwingVisuals.js`, `src/graphics/sceneVisualSystems.js` | `contactAo` et `waterVfx` (sillages ennemis) évaluent `evalFloorYAtZ(entity.z)` par entité (plus de projection sur le plateau `14 m` pour les ennemis du bassin bas) ; `arwingVisuals`, `waterPenetration`, `giSystem` et `sceneVisualSystems` consomment `renderFloorY` interpolé par `effAlpha` (et `giSystem` utilise le `worldY` local par zone sur dénivelé).                                             |

**Critère de sortie PR 2A** : diff visuel tri-part (`LEGACY | APRÈS | DIFF ×4`) + vidéo `1920×1080` Vulkan sur la descente S3 montrant `0` snap `7 m`, `0` glissement de l'horizon/parallax, `0` lag `120 Hz` et **`0 ULP` sur `replays/campaign.ibr2` + `sector1..3.ibr2`** (la simulation `v1` garde exactement les mêmes valeurs `state.plateauY` par tick ; seul le rendu consomme `prevPlateauY`/`currPlateauY` + ancrage spatial).

#### Validation Empirique Live — PR 2A (`1920×1080` Vulkan `HIGH`, `0` erreur console)

Implémentée via [src/core/altitudeContract.js](../../src/core/altitudeContract.js) (`createAltitudeFrame`, `syncAltitudeFrame`, `evalFloorYAtZ`, `evalSmoothFloorYAtZ`, `computePlanarReflectionTransition`, `0-GC`, couverture `100 %` lignes / `92,3 %` branches), `state.prevPlateauY` dans `savePrevState()` (`0 ULP` vérifié sur `campaign.ibr2` & `sector1..3.ibr2`), purge du câblage mort `cloudArgs.plateauY`, et migration des `17` consommateurs graphiques actifs + `2` overlays debug (`shadowDebugger.js`, `giInspector.js`).

| Instant clé S3 (`60 Hz`, `HIGH` Vulkan)                | LEGACY (`plateauY` scalaire)                                                                                                | APRÈS PR 2A (`AltitudeFrame` unifié)                                                                                                                                                                   | Verdict visuel & télémétrie                                       |
| :----------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------- |
| **Pré-lèvre (`wfZ = -43,6 m`, `py = 14 m`)**           | Horizon Tepui à `14 m`, brume & waterline du pont bas bloquées à `14 m`, arc gorge 2.5D masqué hors arène Boss              | Tepuis ancrés bassin (`0 m`), `uWaterAltProfile` & parallax évalués per-pixel/per-instance (`14 m` amont / `0 m` aval) + arc gorge 2.5D `gorgeBackdrop` actif sur tout S3 (`z = -252 m`, `scale 1,32`) | **Progression (+)** — amont cohérent, horizon continu sur tout S3 |
| **Traversée `7 m` (`f56 → f57`, `7,95 → 6,80 m`)**     | Snap `-14 m` sur brume/waterline/reflets, rebake forcé `staticShadows` (`6 → 7`), `1-tick MAE = 16,83` (`% > 16 = 43,30 %`) | **`0` snap `7 m`**, **`0` rebake `staticShadows`** (`6 → 6`), crossfade planaire fluide, `1-tick MAE = 13,29` (`-21,0 %`), `% > 16 = 33,43 %` (`-22,8 %`)                                              | **Progression (+)** — zéro saut binaire                           |
| **Bassin bas stabilisé (`wfZ = +36,8 m`, `py = 0 m`)** | Régime plat `0 m` sans arc gorge 2.5D                                                                                       | Régime plat `0 m` avec arc gorge 2.5D persistant dans l'axe du fleuve (glissant vers `z = -148 m / scale 1,0` à l'approche Boss)                                                                       | **Progression (+)** — continuité paysagère S3 complète            |

![Couloir S3 plateau supérieur : arc gorge Tepui 2.5D persistant dès le début du secteur](/images/level-design/pr2a-s3-gorge-corridor.webp)
_Couloir S3 (`SECTOR 03 // GUIANA AMAZON // PLATEAU`, `1920×1080` Vulkan `HIGH`) : l'imposteur panoramique 2.5D `s3-gorge-backdrop-25d` (`gorge_s3_backdrop.webp`, `28` tris, `0 o` VRAM additionnel) est désormais parenté sur `worldPropsGroup` (`list.gorgeBackdrop`), présent du début du plateau supérieur jusqu'au combat Boss (fondu `hFade 390–470 m`, glissement `z = -252 → -148 m`, `scale = 1,32 → 1,0`)._

![Tri-Part PR 2A Pré-lèvre 14m : LEGACY | APRÈS | DIFF x4](/images/level-design/pr2a-tripart-pre-lip-14m.webp)
_Pré-lèvre (`wfZ = -43,6 m`, `py = 14 m`, `LEGACY | APRÈS | DIFF ×4`) : le plateau supérieur est strictement identique (noir en diff), tandis que l'arc gorge Tepui 2.5D persistant, la canopée parallax et la brume du bassin bas s'ancrent exactement sur leur altitude réelle (`0 m`)._

![Tri-Part PR 2A Avant seuil 7m (7.95m) : suppression du voile de brume 14m sur le pont bas](/images/level-design/pr2a-tripart-before-snap-7p95m.webp)
_Frame 56 (`py = 7,95 m`, `LEGACY | APRÈS | DIFF ×4`) : à gauche (Legacy), la brume fluviale reste accrochée à `14 m` sur le tablier du pont ; au centre (PR 2A), la brume reste collée au fleuve (`0 m`) et la forêt parallax ne coule plus en bloc._

![Tri-Part PR 2A Après seuil 7m (6.80m) : zéro snap et zéro rebake d'ombres](/images/level-design/pr2a-tripart-after-snap-6p80m.webp)
_Frame 57 (`py = 6,80 m`, `+16,67 ms`) : continuité parfaite entre f56 et f57 sans téléportation `-14 m` ni rebake `staticShadows` (`bakes = 6 → 6`)._

![Diff 1-tick PR 2A (f56 7.95m vs f57 6.80m) : seul le mouvement caméra/vaisseau apparaît](/images/level-design/pr2a-after-1tick-7m-diff4x.webp)
_Comparatif inter-frames `PR 2A f56 (7,95 m) | PR 2A f57 (6,80 m) | DIFF 1-TICK ×4` : `MAE -21,0 %`, `% px Δ > 16 : -22,8 %`, zéro flash de brume sur le pont et zéro chute d'horizon._

![Tri-Part PR 2A Bassin bas 0m : arc gorge 2.5D persistant dans l'axe du fleuve](/images/level-design/pr2a-tripart-lower-basin-0m.webp)
_Bassin bas stabilisé (`wfZ = +36,8 m`, `py = 0 m`) : panneau `DIFF ×4` noir sur la scène de premier plan, tandis que l'arc gorge Tepui 2.5D apparaît continûment à travers l'arche du fleuve._

### 6.2 Schéma JSON `schemaVersion: 2` & Coexistence Stricte `v1` (`0 ULP`)

Le schéma `schemaVersion: 2` étend `src/core/levelSchema.js` (qui reste en chunk lazy `isDynamicEntry: true`, **`0 B` sur le boot S1–S3**) sans jamais modifier la sémantique d'un fichier `schemaVersion: 1` :

```json
{
  "schemaVersion": 2,
  "id": 4,
  "key": "s4",
  "name": "SECTOR 04 // CANYON FORK",
  "biome": "canyon",
  "bossArchetype": "canyon_goliath",
  "corridorSpline": {
    "lutStepsPerSeg": 64,
    "frameMode": "bishop_parallel_transport",
    "points": [
      {
        "co": [0, 14, 0],
        "handleLeft": [0, 14, 60],
        "handleRight": [0, 14, -60],
        "rollDeg": 0,
        "halfWidth": 26,
        "minY": 2.2,
        "maxY": 20.5,
        "speedMul": 1.0
      },
      {
        "co": [95, 2, -1200],
        "handleLeft": [40, 10, -900],
        "handleRight": [150, -4, -1500],
        "rollDeg": -12,
        "halfWidth": 20,
        "minY": 2.2,
        "maxY": 18.0,
        "speedMul": 1.15
      }
    ]
  },
  "segments": [
    {
      "id": "act1_approach",
      "kind": "corridor",
      "startS": 0,
      "endS": 900,
      "pacing": { "waveLeadSec": 1.8, "maxDurationSec": 22.0 },
      "waves": [{ "offsetSec": 2.0, "sWindow": [120, 820], "enemies": [] }],
      "rings": [{ "atS": 420, "u": -10, "v": 7.5, "isUpgrade": true }]
    },
    {
      "id": "act2_fork",
      "kind": "branch_split",
      "startS": 900,
      "reconvergeS": 1850,
      "telegraphLeadS": 320,
      "gates": [
        { "branchId": "high_ridge", "uRange": [-26, 0], "vRange": [9, 20.5], "label": "RIDGE // HIGH RISK" },
        { "branchId": "low_gorge", "uRange": [0, 26], "vRange": [2.2, 11], "label": "GORGE // FAST LANE" }
      ],
      "branches": {
        "high_ridge": { "splineDelta": [], "waves": [], "rings": [], "rewardBonus": 1500 },
        "low_gorge": { "splineDelta": [], "waves": [], "rings": [], "speedMul": 1.2 }
      }
    }
  ],
  "bossArena": { "anchorS": 2600, "backdropCullS": 180, "clearHalfX": 42, "coreHp": 120 },
  "scenery": { "props": [] },
  "bezierCurves": []
}
```

#### Invariants verrouillés pour `schemaVersion: 2` (PR 2B — `#264`)

1. **Repère curviligne sans torsion (Bishop / Parallel Transport)** : interdit Frenet-Serret (qui retourne brutalement la normale aux points d'inflexion d'une courbe en S). Le repère orthonormé `(T(s), R(s), U(s))` est pré-calculé dans un **LUT chordal uniforme `Float64Array`** (`lutStepsPerSeg` par défaut `64`, clamp `8..256` — pas de quadrature Gauss-Legendre 5 pts ; quota `corridorSpline.points` : **`2..64`**) à la compilation du niveau (`compileCorridorSpline`, `0` allocation en hot-path), avec `roll(s)` interpolé par spline cubique.
   - **Parité cross-stack CI Python ↔ JS** : verrouillée par `tests/corridor_spline_parity.test.mjs` (`≤ 1e-12` sur `totalLength`, `pos`, `tan`, `up`, `right`, `rollRad`, `halfWidth`, `minY`, `maxY`, `speedMul`, module `corridor_math.py` autonome sans `bpy`). Trois divergences documentées sur entrées dégradées inatteignables en niveaux valides : (i) `Math.hypot` vs `math.sqrt` (~`1 ULP`/pas), (ii) fallback vecteur nul sur tangente/normale dégénérée, (iii) `NaN lutStepsPerSeg`.
2. **Physique & PVS en coordonnées locales `(s, u, v)`** : `kin.shipLocal = (u, v)` reste borné dans `[-halfWidth(s), +halfWidth(s)] × [minY(s), maxY(s)]` ; `PhysicsEngine.js` conserve ses tests OBB exacts, et `visibilityPvs.js` échantillonne `Ω_cam` le long de `s` plutôt que sur un unique axe Z.
3. **Isolation stricte `v1` (`IBR2 0 ULP`) & tolérance round-trip `v2`** :
   - Tout niveau `schemaVersion === 1` (`sector_01..03.json`) emprunte strictement le chemin historique (zéro modification d'ordre d'opérations flottantes) ⇒ **`0 ULP`** garanti en CI sur `replays/campaign.ibr2` et `sector1..3.ibr2`, et parité **SHA-256 bit-exacte** sur `sector_01..03.json`.
   - En `schemaVersion: 2`, le round-trip Blender ↔ JSON est borné à la précision **float32 / `round(5)`** (sérialisation des courbes/profils Blender).
   - `SIM_COMPAT_VERSION` reste `1` pour les replays `v1` ; les replays d'un niveau `v2` consignent `levelSchemaVersion: 2` et le hash du niveau dans les métadonnées `IBR2` (sans modifier le format binaire `8 B/tick`).
4. **Télégraphie des embranchements & couverture `u = 0`** : `telegraphLeadS >= 315 m` (soit **`≥ 2,5 s`** d'anticipation même à boost maximal `126 u/s`), au moins une gate couvrant `u = 0` (`gates:u0Coverage`, compatible à la fois avec les splits horizontaux `[-hw, 0]/[0, hw]` et verticaux `[-20, 20]` + `vRange`), et fallback `defaultBranchId` déterministe à la frontière `u = 0`.
5. **Budget Live-Sync `< 16 ms`** : le seuil `< 16 ms` désigne le temps CPU de hot-rebuild **`applyMs`** (`lastLevelPatchApplyMs` pour `patch`/`replace`, `lastLevelTeleportApplyMs` pour `teleport`) ; le coût de rendu visuel `renderMs` (`≤ 1 frame`) est mesuré séparément.
6. **Stratégie de livraison en 2 PR séquentielles (Phase 2 `#264`)** :
   - **PR 2A (Gate Socle)** : contrat `FloorProfile` + `renderFloorY` (`effAlpha`) + remédiation des 18 consommateurs S3 → **mergé sur `main` (`#270`, `a23c341`)**.
   - **PR 2B (Moteur v2)** : `schemaVersion: 2`, `compileCorridorSpline` (Bishop LUT `0-GC` Float64 dans `src/core/corridorSpline.js`), directeur hybride (`src/gameplay/v2RailRuntime.js` : `s` + `segTimer` + `sWindow`), gates/embranchements réconvergents C¹ (`telegraphLeadS >= 315`, frontière `u = 0` déterministe), adaptation `(s, u, v)` (`sector.js`, `cameraRig.js`, `cameraDirector.js`, `patterns.js`, `PhysicsEngine.js`, `visibilityPvs.js`, `altitudeContract.js`) et métadonnées `IBR2` v2 (`levelSchemaVersion: 2`, `levelHash`, `8 B/tick` inchangé).

#### Validation Empirique Live — PR 2B (`task play:v2` / `?demo=v2-rail3d`, `1920×1080` Vulkan `HIGH`, `60 FPS`, `0` erreur console)

Implémentée via [src/core/corridorSpline.js](../../src/core/corridorSpline.js) (`compileCorridorSpline`, `evaluateCorridorSpline` `0-GC`, projection horizontale sans double-roll + rotation tangentielle `yaw` des décors/ponts/G-Rings), [src/gameplay/v2RailRuntime.js](../../src/gameplay/v2RailRuntime.js), découplage `waterFloorY = 0` vs `renderFloorY = floorY(s)` dans [src/core/altitudeContract.js](../../src/core/altitudeContract.js), culling d'instances `v2Culled` dans [src/entities/sceneryLod.js](../../src/entities/sceneryLod.js), extension `schemaVersion: 2` dans [src/core/levelSchema.js](../../src/core/levelSchema.js) et secteur vitrine jouable [src/core/v2DemoLevel.js](../../src/core/v2DemoLevel.js) (`task play:v2` / `?demo=v2-rail3d&noattract=1`, tous deux lazy `isDynamicEntry: true`, **`0 B`** ajoutés au boot statique S1–S3) :

| Instant clé (`task play:v2`, `HIGH` Vulkan `60 FPS`) | `s` (`m`)  | Segment / Branche                 | `floorY` vol / `waterFloorY` (`m`)  | `halfWidth` (`m`) | `roll` rail / cam (`°`) |        `speedMul`         | Télégraphie / Score             |
| :--------------------------------------------------- | :--------: | :-------------------------------- | :---------------------------------: | :---------------: | :---------------------: | :-----------------------: | :------------------------------ |
| **1. Courbe 3D S-bend (`act1`)**                     |  `246,19`  | `act1_sbend_entry`                |    `0,00 / 0,00` (`shipY 8,40`)     |      `22,40`      |     `-8,39 / -7,66`     |         `1,012×`          | `false` / `500`                 |
| **2. Télégraphie fork (`<= 340 m`)**                 |  `548,73`  | `act1_sbend_entry`                |    `0,00 / 0,00` (`shipY 8,40`)     |      `22,00`      |    `-13,94 / -13,79`    |         `1,020×`          | `true (131,3 m)` / `1 500`      |
| **3A. Branche `high_ridge` (`u <= 0`)**              |  `935,34`  | `act2_island_fork` / `high_ridge` | **`+13,44 / 0,00`** (`shipY 20,84`) |      `15,00`      |  **`-13,14 / -14,26`**  |         `1,009×`          | **`+1 500` bonus (`3 500`)**    |
| **3B. Branche `low_gorge` (`u > 0`)**                |  `935,45`  | `act2_island_fork` / `low_gorge`  |  **`0,00 / 0,00`** (`shipY 3,60`)   |      `16,00`      |   **`+6,50 / +5,46`**   | **`1,231×`** (`89,1 u/s`) | Sillages eau ailes (`2 000`)    |
| **4. Reconvergence C¹ (`act3`)**                     | `1 515,43` | `act3_reconverge_finale`          |    `0,00 / 0,00` (`shipY 7,40`)     |      `22,00`      |  **`+12,06 / +11,70`**  |         `1,007×`          | `0` flip normal sur inflexion S |

![Couloir courbe 3D Bishop PR 2B en WebGL2 Vulkan 1080p](/images/level-design/pr2b-01-corridor-scurve-3d.webp)
_1. Courbe 3D Bishop (`s = 246,2 m`, `roll = -8,39°`, `60 FPS`) : falaises canyon, pont aqueduc orienté tangentiellement à la courbe et colliers d'écume `100 %` affleurants sur `waterFloorY = 0 m`._

![Télégraphie embranchement >= 315 m en WebGL2 Vulkan 1080p](/images/level-design/pr2b-02-fork-telegraph.webp)
_2. Télégraphie verrouillée (`telegraphLeadS = 340 m >= 315 m`) devant l'île rocheuse centrale : double G-Ring d'entrée (anneau bleu haut gauche vers `high_ridge` vs anneau or bas droite vers `low_gorge`) + appel HUD `NAV : SPLIT AHEAD`._

![Comparatif côte à côte des branches high_ridge vs low_gorge en WebGL2 Vulkan](/images/level-design/pr2b-03-branch-high-vs-low.webp)
_3. Comparatif live des deux routes autour de l'île centrale (`s = 935 m`, `0` collision terrain, `0` rocher fantôme `v2Culled`) : à gauche `LEFT // HIGH RIDGE` (`floorY +13,44 m`, arche viaduc `24 m`, `+1 500` pts) vs à droite `RIGHT // FAST GORGE` (`floorY 0 m`, `89,1 u/s`, sillages d'eau sous les ailes et slalom rochers)._

![Reconvergence C1 post-fork act3_finale avec roll inversé sans flip normal](/images/level-design/pr2b-04-reconvergence-c1.webp)
_4. Reconvergence C¹ (`s = 1 515,4 m`, `act3_reconverge_finale`) : inversion fluide du banking (`-13,1° → +12,1°`) au point d'inflexion S puis alignement rectiligne vers le pont final et l'arène Boss Canyon Goliath (`anchorS = 2 060 m`, `0` pop-out décor entre `BOSS_REVEAL` et `BOSS_COMBAT`)._

#### Validation Empirique Live — Phase 4 (`#266` — Secteur `sector_04.json` v2 natif, Balises 3D & UX Deep Flight)

Livraison finale clôturant l'Epic `#262` (`4/4` phases) :

- **Secteur vitrine natif v2 (`assets/studio/levels/sector_04.json`)** : spline Bishop `7` points (`totalLength = 3 158,33 m`, `floorY 0..8 m`, `rollDeg -14..+14°`, `halfWidth 19..26 m`, `speedMul 0,96..1,15×`, piste droite vers `bossArena.anchorS = 2 500 m`), **`5` actes nommés** et **`2` embranchements `branch_split`** (`act2_island_fork` : `high_ridge +1 500` vs `low_gorge 1.22×` ; `act4_spire_split` : `upper_skyway +2 000` vs `lower_trench +500 / 1.26×` ⇒ **`4` routes jouables**), round-trip validé en réel dans **Blender `5.3.0`** (`ops_level.py`, `3 158 m / 5 segs / 76 props`, `0` mutation destructive) et synchronisé en source unique sur `task play:v2`, `#level4`, `#s4`, `#boss4` et la carte Sector 04 de l'écran titre (`0 B` au boot statique S1–S3).
- **Balises diégétiques 3D (`src/graphics/v2ForkBeacons.js`, chunk lazy `0 B` boot, `7` meshes / `0-GC`)** : portails holographiques orientés en repère Bishop `(s, u, v)` (`Amber #ffb020` bonus / `Emerald #3be8a8` vitesse / `Cyan #38d6ff` neutre), pylône central `u = 0`, `3` stations de chevrons d'approche visibles dès `telegraphLeadS = 340 m` (`≥ 2,5 s` à `126 u/s` boost), et surbrillance live de la voie visée (`telegraphAimedBranchId`).
- **Guidage caméra adaptatif (`src/gameplay/cameraDirector.js`)** : ouverture FOV douce (`focal -2,0 mm`), léger recul/élévation (`camZ +1,4 m`, `camY +0,55 m`) + biais latéral amorti à l'approche d'une fourche, puis lissage du roll sur reconvergence C¹ (`reconvergeBlend`), strictement isolé sur `state.v2Rail && activePhase === 1` (**`0 ULP`** sur S1–S3).
- **Indicateur HUD Deep Flight (`#hud-fork-guide`, `ADR-0003`)** : quantification `10 m`, `0` écriture DOM redondante (`domFast.js`), `contain: layout style`, zéro token hors `tokens.css`, responsive Desktop `1920×1080` & Mobile Touch `844×390` (`0` overflow / `0` chevauchement).

| Indicateur `task audit:pacing` (S4)         | Direction |   Avant (`v1`)    |                                Après Phase 4 (`v2` natif)                                 |       Verdict       |
| :------------------------------------------ | :-------: | :---------------: | :---------------------------------------------------------------------------------------: | :-----------------: |
| **Routes / embranchements**                 |    `↑`    |  `1` (`0` fork)   |                                **`4` routes (`2` forks)**                                 | **Progression (+)** |
| **Courbure 3D (moy. / pic rad/m)**          |    `↑`    | `0,0000 / 0,0000` |                                  **`0,0011 / 0,04795`**                                   | **Progression (+)** |
| **Densité événements / ennemis (/s)**       |    `↑`    |  `0,322 / 0,451`  | **`0,667 / 0,485 (0,485–0,557)`** (`+107 %` évén., `+7,5 % à +23,5 %` enn./s selon route) | **Progression (+)** |
| **Temps mort max / tail idle (s)**          |    `↓`    |   `5,00 / 3,00`   |                             **`3,934 / 3,616`** (`0 s > 4 s`)                             | **Progression (+)** |
| **Dérive spatiale Boost/Brake (`anchorS`)** |    `↓`    |     `2,866×`      |                      **`1,000×`** (`2 500,5 / 2 500,4 / 2 501,0 m`)                       | **Progression (+)** |
| **Parité `IBR2` S1–S3 (`4/4` `.ibr2`)**     |    `↓`    |      `0 ULP`      |                            **`0 ULP` + SHA-256 S1–S3 intact**                             |   **Neutre (=)**    |

![Phase 4 — Télégraphie Fork 1 : balises 3D Bishop, chevrons d'approche, FOV élargi et HUD Deep Flight visant High Ridge](/images/level-design/phase4-01-s4-fork1-telegraph-beacons.webp)
_1. Télégraphie Fork 1 (`act2_island_fork`, `1920×1080` Vulkan) : portail gauche ambre `HIGH RIDGE (+1500)` en surbrillance + pylône central `u = 0` + `#hud-fork-guide` aligné sous la puce secteur._

![Phase 4 — Bascule visée à droite : portail émeraude Fast Gorge allumé et HUD synchronisé](/images/level-design/phase4-02-s4-fork1-aim-switch-right.webp)
_2. Bascule visée à droite : le braquage clavier/stick allume instantanément le portail émeraude `FAST GORGE (1.22X)` et bascule `.is-aimed` dans `#hud-fork-guide`._

![Phase 4 — Télégraphie Fork 2 sur plateau élevé : chevrons dorés Upper Skyway vs Lower Trench](/images/level-design/phase4-03-s4-fork2-spire-telegraph.webp)
_3. Télégraphie Fork 2 (`act4_spire_split`, plateau surélevé) : chevrons d'approche holographiques et choix `UPPER SKYWAY (+2000)` vs `LOWER TRENCH (+500 / 1.26X)`._

![Phase 4 — Comparatif Upper Skyway surélevé et transition arène Boss Canyon Goliath après reconvergence C1](/images/level-design/phase4-04-s4-branch-vs-boss-arena.webp)
_4. Traversée `UPPER SKYWAY` (`floorY = 18,13 m`, `+2 000` pts) et reconvergence C¹ fluide vers le combat Boss `GOLIATH CANYON DREADNOUGHT` (`anchorS = 2 500 m`)._

![Phase 4 — HUD Deep Flight #hud-fork-guide et balises 3D sur viewport Mobile Tactile 844x390](/images/level-design/phase4-05-s4-mobile-hud-fork-guide.webp)
_5. Mobile tactile paysage (`844×390`) : `#hud-fork-guide` net et centré (`0` débordement, `0` chevauchement avec les vitaux et commandes tactiles)._

---

## 7. Recalibrage Chiffré PERT / RAID / ROI pour l'Epic `#262`

Suite aux mesures empiriques de Phase 1 (`18` consommateurs `plateauY` audités à la ligne, lag `120 Hz` mesuré à `0,576 m`, dérive waterfall `28,68 s`, réutilisation confirmée du LUT Float64 `levelLoader.js`, et `cloudSky.js` identifié comme no-op), les prévisions initiales de l'Epic `#262` sont recalibrées :

### 7.1 Estimation PERT 3-Points Recalibrée

| Phase                         | Pré-Phase 1 (`O / M / P`) | Recalibré Post-Phase 1 (`O / M / P`) |  Écart (`M`)  | Justification empirique                                                                                                                                                                                                                                                                                                    |
| :---------------------------- | :-----------------------: | :----------------------------------: | :-----------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1 (`#263`)**          |       `2 / 3 / 5 j`       |       **Livré (`~1 j` réel)**        |   `-2,0 j`    | Audit exhaustif, probe Vulkan 1080p, `task audit:pacing` et ADR-0024 bouclés.                                                                                                                                                                                                                                              |
| **Phase 2A (`#264` — PR 2A)** |       `2 / 3 / 5 j`       |       **Livré (`< 1 j` réel)**       |   `-2,0 j`    | `altitudeContract.js` `0-GC`, `17` consommateurs S3 migrés + `gorgeBackdrop` persistant, `0` snap `7 m`, `0 ULP`.                                                                                                                                                                                                          |
| **Phase 2B (`#264` — PR 2B)** |     `3,5 / 5,5 / 9 j`     |       **Livré (`< 1 j` réel)**       |   `-4,5 j`    | `corridorSpline.js` (Bishop LUT Float64 `0-GC`), `v2RailRuntime.js`, `v2DemoLevel.js` lazy, `v2RailDebugViz.js` `F4`.                                                                                                                                                                                                      |
| **Phase 3 (`#265`)**          |       `3 / 5 / 8 j`       |       **Livré (`< 1 j` réel)**       |   `-4,0 j`    | Addon v2 (`corridor_math.py` LUT chordal uniforme, CI `tests/corridor_spline_parity.test.mjs` `≤ 1e-12`, `ops_level.py`, `gizmos_corridor.py`), `level.patch` v2 CPU `applyMs < 16 ms` (`3,4–6,5 ms` live, `renderMs` suivi séparément), compilateur v1+v2 atomique & E2E Split-Screen `task blender:phase3_level_v2:e2e`. |
| **Phase 4 (`#266`)**          |      `3 / 4,5 / 7 j`      |       **Livré (`< 1 j` réel)**       |   `-3,5 j`    | `sector_04.json` v2 natif (`5` actes / `2` forks / `4` routes, round-trip Blender `5.3.0`), `v2ForkBeacons.js` lazy `0 B` boot, caméra adaptative, `#hud-fork-guide` Deep Flight, `task probe:phase4:e2e` & sync Diátaxis + `README.md`.                                                                                   |
| **Bilan Epic `#262` (`4/4`)** |    `13,5 / 21 / 34 j`     |     **Clôturé (`4/4` livrées)**      | **`-16,0 j`** | 100 % des critères Go/No-Go atteints : `branches 1 → 4`, `dérive S4 2,866× → 1,000×`, `snap 7 m S3 → 0`, `0 ULP` `4/4` `.ibr2`, `main ≤ 900 KB`, `0 B` fuite boot S1–S3.                                                                                                                                                   |

### 7.2 Ajustements RAID & Cibles ROI

- **R1 (Désynchro S3)** : confirmé **100 % reproductible** (`1,151 m/tick` + snap `-14 m` à `t = 20,683 s`) ; périmètre exact verrouillé sur `17` consommateurs actifs + `1` no-op à purger.
- **R3 (PVS / Ombres courbes)** : aggravé par l'invariant Z-only découvert dans `src/graphics/bossShadows.js` (`L598`) et les bornes fixes de `src/core/visibilityPvs.js` (`L145`) → explicitement intégrés au backlog PR 2A/2B.
- **R7 (Nouveau — Dérive chronologique vs spatiale)** : mesurée à **`Δ = 28,68 s`** sur S3 ; éliminée par le modèle **Hybride (`s` + `segTimer` + `sWindow`)**.
- **Baseline → Cible ROI (Phase 4)** : `branches: 1 → ≥ 2` (`↑`), `dérive set-piece S3: 28,68 s → 0,00 s` (`↓`), `snap binaire 7 m: -14 m → 0 m` (`↓`), `lag 120 Hz plateauY: 0,576 m → 0,000 m` (`↓`), `parité IBR2 v1: 0 ULP` (`↓`), `surcoût Sim CPU: ≤ +0,10 ms` (`↓`).

---

## Conséquences & Garde-Fous CI

- **Nouvelle cible Taskfile** : `task audit:pacing` ([scripts/audit_level_pacing.mjs](../../scripts/audit_level_pacing.mjs)) + test unitaire [tests/level_pacing_audit.test.mjs](../../tests/level_pacing_audit.test.mjs) verrouillent la baseline `60 Hz` S1–S4 et mesureront les gains objectifs A/B en Phase 2B et Phase 4.
- **Gel des budgets boot (`dist/main` & `totalBrotliMaxKB`)** : plafond gelé à `mainChunkMaxKB = 900` (`921 600 B`) et `totalBrotliMaxKB = 1440` (`1 474 560 B`) dans [scripts/check_boot_budgets.mjs](../../scripts/check_boot_budgets.mjs) ; **interdiction de tout relèvement silencieux de plafond** sans ADR dédiée et validation humaine explicite (toute nouvelle fonctionnalité Phase 4+ reste strictement lazy `isDynamicEntry: true`).
- **Zéro impact runtime/prod en Phase 1** : aucun fichier `src/` modifié ; `0 B` ajoutés à `dist/`, `0 ULP` sur `replays/campaign.ibr2` et `sector1..3.ibr2`, `SCC = 0`, `DAG = 0`.
