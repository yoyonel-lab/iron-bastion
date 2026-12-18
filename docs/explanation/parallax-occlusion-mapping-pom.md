# Parallax Occlusion Mapping (POM) — Implémentation & Inventaire Complet

Cette page explique le fonctionnement du **Parallax Occlusion Mapping (POM)** dans Iron Bastion, son implémentation shader WebGL2 dans [src/graphics/materials.js](../../src/graphics/materials.js), l'inventaire exhaustif de **tous les éléments du jeu** (joueur, ennemis, boss, décors S1–S3, environnement/VFX) avec leur statut POM exact, et les **tri-vues comparatives** (`POM ON | POM OFF | DIFF |ON − OFF| ×4`) pour chaque élément actif.

---

## 1. Principe & Implémentation Shader (`applyReliefMapping`)

Contrairement au _normal mapping_ seul (qui n'incline que les normales sans déplacer les coordonnées UV), le **POM** déplace les UV le long du rayon de vue dans l'espace tangent en raymarchant une carte de hauteur `R8` (`uReliefHeightMap`), puis projette une **auto-ombre de micro-relief** vers le soleil :

1. **Gating compile-time (`#ifdef USE_RELIEF`)** : piloté par `syncReliefDefines()` dans [src/graphics/GraphicEngine.js](../../src/graphics/GraphicEngine.js) + `customProgramCacheKey` (`relief-mapping-v1` vs `relief-mapping-off-v1`). Lorsque `pomMode = 0`, tout le code POM est compilé-out (`0` ALU, `0` tap extra, repli sur `normalMap` + `aoMap` standard).
2. **Atténuation distance × mip (`_rFade`)** : `vReliefFade = 1.0 - smoothstep(55.0, 145.0, length(vViewPosition))` combiné en fragment au niveau de minification `_rLod = log2(max(|dFdx|, |dFdy|) * 256.0)` (`1.0 - smoothstep(2.5, 4.5, _rLod)`) — supprime le _shimmering_ sous-pixel à mi-distance tout en conservant le plein relief en gros plan.
3. **Échelle effective (`effScale`)** : `uParallaxScale` (`DEFAULT_POM_SCALE = 0.042` ON / `0.0` OFF, soit `~0.031` tête-droite après soft offset-limiting `1 / 1.35`, aligné sur la plage UE `0.04–0.08`) × `uReliefScaleMult` (`1.0` défaut sur blindages/ponts, `1.4` Oil Rig / SBX-1 `oilrig_s1` et roches/buttes/boulders S2, `1.5` sea stacks S1 `rock_s1`, piles pont S2 `bridge_s2`, écorces S3 `bark_s3` et roches moussues S3 `mossrock_s3`).
4. **Repère tangent écran (`buildCotangentFrame`)** : construit `TBN` via `dFdx/dFdy` sans attribut `tangent` sur les géométries.
5. **Raymarch AAA (`traceReliefUv`)** :
   - **Offset limiting** `-vt.xy / (abs(vt.z) + 0.35)` (supprime le _swimming_ en angle rasant sans écraser le relief).
   - **`ReferencePlane = 0.5`** (`cUv = baseUv - maxOff * 0.5`) : le relief ressort **et** creuse symétriquement autour de la surface du mesh (zéro décalage latéral global).
   - **Recherche linéaire adaptative `6..16` pas effectifs** (`clamp(mix(16.0, 8.0, |vt.z|) * mix(0.5, 1.0, distFade), 6.0, 16.0)`) sur `uReliefHeightMap` (`R8` extrait avec `ctx.clearRect()` dans [aoTextures.js](../../src/graphics/aoTextures.js), `textureLod(..., 0.0)`), suivie d'une **dichotomie binaire Policarpo (`4` pas)** pour des arêtes nettes sans escaliers.
6. **Auto-ombrage soft (`traceReliefShadow`, Tatarchuk)** : `6` taps le long de `vReliefSunView` (`uReliefSunDir = SUN_DIR`, choix artistique distinct de l'angle élevé `computeShadowSunDirection` des ombres statiques ; calibrage artistique plancher `0.20`, gain `×4.2`, cutoff `_rFade >= 0.35` économisant `6` taps au-delà de la zone proche), multipliant `reflectedLight.directDiffuse`, `directSpecular` et un assombrissement crevasse subtil sur `indirectDiffuse` (`mix(0.68, 1.0, reliefSelfShadow)`).
7. **Re-sampling synchronisé & detail normal** : `map`, `roughnessMap`, `normalMap` et `aoMap` sont tous échantillonnés sur `reliefUv` via `textureGrad(..., _rDdx, _rDdy)`. Les matériaux rocheux et tôles larmées (`reliefRockMat`, `oilRigMat`, `radarBastionMat`, `canyonBridgeStoneMat`, `canyonRockMat`, `canyonButteMat`, `canyonBoulderMat`, `jungleMossRockMat`, `waterfallRockMat`) ajoutent une micro-normale `uv * 3.1` (`smoothstep(14, 44 m)`).

### Ressources PBR Photogrammétrie CC0 (Poly Haven)

Les sets photogrammétrie (`512²` / `256²` `-lite` : `albedo`, `normal`, `ormh-lite` avec `A = Height` source 16-bit normalisée en `8-bit` au bake, `alpha_quality = 100`, garde anti-effondrement `range >= 64` et `std >= 8`) sont générés par `task textures:bake` ([bake_pbr_textures.py](../../scripts/bake_pbr_textures.py), avec miroir immuable GitHub Release `assets-src-v1` vérifié par SHA-256 en fallback automatique / `--from-mirror`) et hydratés en lazy par secteur (`0` octet S2/S3 au boot S1) :

| Préfixe       | Source Poly Haven (CC0)          |   Secteur   | Matériaux liés                                                                          |
| :------------ | :------------------------------- | :---------: | :-------------------------------------------------------------------------------------- |
| `rock_s1`     | `rock_face_03`                   |     S1      | `reliefRockMat` (Sea Stacks)                                                            |
| `oilrig_s1`   | `metal_plate` _(blanchi `30 %`)_ |     S1      | `oilRigMat`, `radarBastionMat` (Oil Rig & coque SBX-1)                                  |
| `rock_s2`     | `cliff_side`                     | S2 _(lazy)_ | `canyonRockMat`, `canyonButteMat`, `canyonBoulderMat`                                   |
| `bridge_s2`   | `cracked_concrete_wall`          | S2 _(lazy)_ | `canyonBridgeStoneMat` (Piles de pont S2)                                               |
| `bark_s3`     | `tree_bark_03`                   | S3 _(lazy)_ | `jungleSnagMat`, `jungleTrunkMat`, `isletTrunkMat`, `carbetTrunkMat`, `raftTrunkMat`    |
| `mossrock_s3` | `aerial_rocks_02`                | S3 _(lazy)_ | `jungleMossRockMat`, `waterfallRockMat` _(UVs métriques isotropes `applyMetricBoxUvs`)_ |

### Activation par preset & contrôles

| Surface                                                                             | Comportement POM                                                                                                                                                          |
| :---------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Presets `ULTRA`, `HIGH`, `BALANCED`** ([settings.js](../../src/core/settings.js)) | `pomMode = 1` (`USE_RELIEF = 1`, `uParallaxScale = 0.042`)                                                                                                                |
| **Presets `PERFORMANCE`, `MOBILE`** ([settings.js](../../src/core/settings.js))     | `pomMode = 0` (`USE_RELIEF` compilé-out, `0` surcoût GPU)                                                                                                                 |
| **Menu `F3` Settings** ([settingsPanel.js](../../src/ui/settingsPanel.js))          | Toggle `POM` (`Off` / `On`)                                                                                                                                               |
| **Labo 3D VitePress**                                                               | Toggle interactif dans [Matériaux & Textures Décors](../reference/materiaux-textures-decors.md) (`?pom=0\|1`) et [Inspecteur 3D](../labo/inspecteur-arwing-et-modeles.md) |

---

## 2. Inventaire Exhaustif & Tri-Vues par Élément (`39 / 53` matériaux `PBR_SPECS`)

> Chaque tri-vue ci-dessous est capturée en WebGL2 Vulkan (`AgX`, `DEFAULT_POM_SCALE = 0.042`, shader POM AAA + photogrammétrie S1/S2/S3) sur l'entité isolée : **Gauche** = `POM ON`, **Centre** = `POM OFF` (`normalMap` seule), **Droite** = `DIFF |ON − OFF| ×4`.

### 2.1 Joueur & Vaisseaux ennemis

| Élément                                                                            | Fichier source                                          | Matériaux utilisés                                                                           |   POM   |
| :--------------------------------------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------- | :-----: |
| **Arwing MK-IV** (vaisseau joueur)                                                 | [ArwingRig.js](../../src/entities/ArwingRig.js)         | `MeshStandardMaterial` + `MeshPhysicalMaterial` (verrière) + `MeshBasicMaterial` (réacteurs) | **NON** |
| **Ennemis S1 & S2** (Interceptor, Gunship, Wingman, Cruiser, Crawler, Hover Drone) | [enemies.js](../../src/entities/enemies.js)             | `MeshStandardMaterial` dédiés + `MeshBasicMaterial` émissifs                                 | **NON** |
| **Ennemis S3** (Piranha Skiff, Canopy Wasp, Swamp Bomber, River Raider)            | [amazonEnemies.js](../../src/entities/amazonEnemies.js) | `MeshStandardMaterial` dédiés + `MeshBasicMaterial` émissifs                                 | **NON** |

### 2.2 Boss (S1, S2, S3)

| Élément                                                                                        | Matériaux utilisés                                                                                                                |   POM   | Tri-vue (`POM ON \| POM OFF \| DIFF ×4`)                                                      |
| :--------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- | :-----: | :-------------------------------------------------------------------------------------------- |
| **Boss S1 — Iron Bastion** ([IronBastionBoss.js](../../src/entities/IronBastionBoss.js))       | `darkDeckMat`, `reliefArmorMat`, `yellowModuleMat` (`×1.0`) — hors cœur/lumières `MeshBasic` & écume                              | **OUI** | ![Boss S1 Iron Bastion — POM ON vs OFF vs DIFF x4](/images/pom/boss-s1-iron-bastion.webp)     |
| **Boss S2 — Canyon Goliath** ([CanyonGoliathBoss.js](../../src/entities/CanyonGoliathBoss.js)) | `goliathArmorMat`, `goliathDeckMat`, `goliathYellowMat`, `canyonCliffMat`, `canyonMesaMat` (`×1.0`) — hors cœur/orbes `MeshBasic` | **OUI** | ![Boss S2 Canyon Goliath — POM ON vs OFF vs DIFF x4](/images/pom/boss-s2-canyon-goliath.webp) |
| **Boss S3 — Amazon Mecha-Boa** ([AmazonBoaBoss.js](../../src/entities/AmazonBoaBoss.js))       | `boaArmorMat`, `boaSaddleMat`, `boaBellyMat` (`×1.0`) — hors cœur/pointes `MeshBasic`                                             | **OUI** | ![Boss S3 Amazon Mecha-Boa — POM ON vs OFF vs DIFF x4](/images/pom/boss-s3-amazon-boa.webp)   |

### 2.3 Décors Secteur 1 — Océan ([scenery.js](../../src/entities/scenery.js))

| Élément                               | Matériaux utilisés                                                                                                                                               |     POM     | Tri-vue (`POM ON \| POM OFF \| DIFF ×4`)                                                |
| :------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------: | :-------------------------------------------------------------------------------------- |
| **Plateformes pétrolières (Oil Rig)** | `oilRigMat` (`oilrig_s1` `metal_plate` CC0, `scale ×1.4` + `detailNormal`) — hors écume & balises HDR                                                            |   **OUI**   | ![S1 Oil Rig — POM ON vs OFF vs DIFF x4](/images/pom/s1-oil-rig.webp)                   |
| **Bastion Radar SBX-1**               | **OUI** : coque & piliers (`radarBastionMat` / `oilRigMat`, `metal_plate` CC0 `×1.4` + `detailNormal`) · **NON** : dôme géodésique composite lisse (`radomeMat`) | **PARTIEL** | ![S1 Radar Bastion SBX-1 — POM ON vs OFF vs DIFF x4](/images/pom/s1-radar-bastion.webp) |
| **Pitons rocheux (Sea Stacks)**       | `reliefRockMat` (`rock_s1` `rock_face_03` CC0, `scale ×1.5` + `detailNormal`) — hors colliers écume                                                              |   **OUI**   | ![S1 Sea Stack — POM ON vs OFF vs DIFF x4](/images/pom/s1-sea-stack.webp)               |
| **Anneaux G-Ring / Portes**           | `MeshStandardMaterial` dédiés                                                                                                                                    |   **NON**   | —                                                                                       |

### 2.4 Décors Secteur 2 — Canyon ([canyonScenery.js](../../src/entities/canyonScenery.js))

| Élément                                                            | Matériaux utilisés                                                                                                                                                |   POM   | Tri-vue (`POM ON \| POM OFF \| DIFF ×4`)                                          |
| :----------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-----: | :-------------------------------------------------------------------------------- |
| **Falaises du canyon (Canyon Cliffs)**                             | `canyonRockMat` (`rock_s2` CC0, `scale ×1.4` + `detailNormal`)                                                                                                    | **OUI** | ![S2 Canyon Cliff — POM ON vs OFF vs DIFF x4](/images/pom/s2-canyon-cliff.webp)   |
| **Buttes & Mesas**                                                 | `canyonButteMat` (`rock_s2` CC0, `scale ×1.4` + `detailNormal`), `canyonCliffMat`, `canyonMesaMat`                                                                | **OUI** | ![S2 Desert Butte — POM ON vs OFF vs DIFF x4](/images/pom/s2-desert-butte.webp)   |
| **Rochers de rivière (Boulders)**                                  | `canyonBoulderMat` (`rock_s2` CC0, `scale ×1.4` + `detailNormal`)                                                                                                 | **OUI** | ![S2 River Boulder — POM ON vs OFF vs DIFF x4](/images/pom/s2-river-boulder.webp) |
| **Ponts du canyon (Tablier, piles béton fissuré, modules jaunes)** | `canyonBridgeMat`, `canyonBridgeYellowMat`, `canyonBridgeStoneMat` (`bridge_s2` `cracked_concrete_wall` CC0, `scale ×1.5` + `detailNormal`) — hors colliers écume | **OUI** | ![S2 Canyon Bridge — POM ON vs OFF vs DIFF x4](/images/pom/s2-canyon-bridge.webp) |

### 2.5 Décors Secteur 3 — Jungle Amazon ([jungleScenery.js](../../src/entities/jungleScenery.js))

| Élément                                                | Matériaux utilisés                                                                                                                                                                                             |     POM     | Tri-vue (`POM ON \| POM OFF \| DIFF ×4`)                                                  |
| :----------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------: | :---------------------------------------------------------------------------------------- |
| **Berges de jungle**                                   | **OUI** : canopée (`jungleCanopy*Mat`) + troncs (`jungleTrunkMat`, `bark_s3` CC0 `×1.5`) · **NON** : terre/herbe/fleurs (`jungleEarthMat`, `jungleGrassMat`, `tropicalFlowerMat`)                              | **PARTIEL** | ![S3 Jungle Bank — POM ON vs OFF vs DIFF x4](/images/pom/s3-jungle-bank.webp)             |
| **Troncs noyés (Flooded Snags)**                       | `jungleSnagMat` (`bark_s3` `tree_bark_03` CC0, `scale ×1.5`)                                                                                                                                                   |   **OUI**   | ![S3 Flooded Snags — POM ON vs OFF vs DIFF x4](/images/pom/s3-flooded-snags.webp)         |
| **Îlots (Islets)**                                     | **OUI** : canopée (`isletCanopy*Mat`) + troncs (`isletTrunkMat`, `bark_s3` CC0 `×1.5`) · **NON** : terre/herbe (`isletEarthMat`, `isletGrassMat`)                                                              | **PARTIEL** | ![S3 Jungle Islet — POM ON vs OFF vs DIFF x4](/images/pom/s3-jungle-islet.webp)           |
| **Carbets (cabanes sur pilotis)**                      | **OUI** : pilotis/troncs (`carbetTrunkMat`, `bark_s3` CC0 `×1.5`) · **NON** : planches, toit chaume, cabine, terre/herbe (`woodPlankMat`, `thatchRoofMat`, `cabinDarkMat`, `carbetEarthMat`, `carbetGrassMat`) | **PARTIEL** | ![S3 Riverside Carbet — POM ON vs OFF vs DIFF x4](/images/pom/s3-carbet.webp)             |
| **Radeaux (River Rafts)**                              | **OUI** : rondins (`raftTrunkMat`, `bark_s3` CC0 `×1.5`) · **NON** : planches/chaume/cabine (`raftPlankMat`, `raftThatchMat`, `raftDarkMat`)                                                                   | **PARTIEL** | ![S3 River Raft — POM ON vs OFF vs DIFF x4](/images/pom/s3-river-raft.webp)               |
| **Arches végétales & roches moussues (Canopy Arches)** | `archCanopy{Deep,Mid,Sun}Mat` + `jungleMossRockMat` (`mossrock_s3` `aerial_rocks_02` CC0 `×1.5`, UVs métriques `6.5 m`)                                                                                        |   **OUI**   | ![S3 Jungle Arch — POM ON vs OFF vs DIFF x4](/images/pom/s3-jungle-arch.webp)             |
| **Plateau & Cascades (Waterfall Plateau)**             | **OUI** : roches (`waterfallRockMat` / `mossrock_s3` CC0 `×1.5`, UVs métriques `9.0 m`) + canopée (`waterfallCanopy*Mat`) · **NON** : brume & chutes d'eau                                                     | **PARTIEL** | ![S3 Waterfall Plateau — POM ON vs OFF vs DIFF x4](/images/pom/s3-waterfall-plateau.webp) |

### 2.6 Environnement, Eau, Ciel, Projectiles & VFX

| Élément                                                                          | Fichier source                                                                                                                                    |   POM   |
| :------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ | :-----: |
| **Océan / Rivières GGX & Houle Gerstner**                                        | [environment.js](../../src/graphics/environment.js)                                                                                               | **NON** |
| **Ciel & Nuages 2.5D 360° / Horizon / Vista Rings**                              | [cloudSky.js](../../src/graphics/cloudSky.js), [backdrop.js](../../src/graphics/backdrop.js)                                                      | **NON** |
| **Colliers d'écume, sillages, brume jungle, pyrotechnie, lasers, débris, items** | [materials.js](../../src/graphics/materials.js), [pyroVfx.js](../../src/graphics/pyroVfx.js), [worldArenas.js](../../src/entities/worldArenas.js) | **NON** |

---

## 3. Impact Pixel Empirique sur la Campagne (`replays/campaign.ibr2`, `HIGH`)

Mesure tick-locked sur `264` frames (`1 Hz` simulé, `640×360` Vulkan, sanity check `POM ON vs POM ON` = `MAE 0.0000` / `maxD 0`) :

| Stage (`replays/campaign.ibr2`)            |  Frames   | `MAE` (`0..255`) | `PSNR` (dB) |    `% Δ>0`    |   `% Δ>8`    |  `maxD`   | `L2` pondéré/f | Part énergie L2 |
| :----------------------------------------- | :-------: | :--------------: | :---------: | :-----------: | :----------: | :-------: | :------------: | :-------------: |
| **S1 Corridor** (Ocean / Oil Rig / Stacks) |   `48`    |     `0.0638`     |   `58.60`   |   `5.14 %`    |   `0.05 %`   |   `73`    |     `1.17`     |    `0.94 %`     |
| **S1 Boss** (Iron Bastion)                 |   `19`    |     `0.0833`     |   `51.75`   |   `5.39 %`    |   `0.23 %`   |   `162`   |     `4.81`     |    `1.53 %`     |
| **S2 Corridor** (Canyon / Ponts)           |   `47`    |   **`0.6895`**   | **`42.58`** | **`35.20 %`** | **`1.79 %`** |   `117`   |  **`23.61`**   |  **`18.55 %`**  |
| **S2 Boss** (Goliath + falaises arène)     |   `34`    |   **`0.7052`**   | **`43.00`** | **`34.32 %`** | **`1.50 %`** |   `112`   |  **`19.43`**   |  **`11.05 %`**  |
| **S3 Corridor** (Jungle Amazon)            |   `48`    |   **`0.9845`**   | **`38.48`** | **`35.39 %`** | **`4.11 %`** |   `148`   |  **`60.22`**   |  **`48.33 %`**  |
| **S3 Boss** (Mecha-Boa + berges)           |   `68`    |   **`0.3013`**   | **`44.19`** | **`15.15 %`** | **`1.13 %`** |   `127`   |  **`17.23`**   |  **`19.60 %`**  |
| **Global campagne**                        | **`264`** |   **`0.4878`**   | **`45.88`** | **`22.35 %`** | **`1.58 %`** | **`162`** |  **`22.65`**   |   **`100 %`**   |

> **Note de mesure** : Ce relevé campagne a été capturé avant l'activation POM S1 (`oilRigMat` / `radarBastionMat` `metal_plate` + `rock_face_03`) et `bridge_s2` ; sur cette baseline, **S3 concentre `67.9 %`** de l'énergie pixel POM, **S2 `29.6 %`**, et **S1 `2.5 %`**. Les tri-vues isolées ci-dessus intègrent toutes les textures CC0 finales (`metal_plate`, `rock_face_03`, `bridge_s2`, `bark_s3`, `mossrock_s3`).
