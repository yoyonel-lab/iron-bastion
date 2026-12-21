# Parallax Occlusion Mapping (POM) — Implémentation & Inventaire Complet

Cette page explique le fonctionnement du **Parallax Occlusion Mapping (POM)** dans Iron Bastion, son implémentation shader WebGL2 dans [src/graphics/materials.js](../../src/graphics/materials.js), l'inventaire exhaustif de **tous les éléments du jeu** (joueur, ennemis, boss, décors S1–S3, environnement/VFX) avec leur statut POM exact, et les **tri-vues comparatives** (`POM ON | POM OFF | DIFF |ON − OFF| ×4`) pour chaque élément actif.

---

## 1. Principe, Formalisme & Implémentation Shader (`applyReliefMapping`)

### 1.1 Intuition géométrique & Coupe du raymarch

Le _normal mapping_ classique incline la normale d'éclairage sans jamais déplacer la surface : sous un angle rasant, la texture reste visuellement plate. Le **Parallax Occlusion Mapping (POM)** résout cette limite en lançant un **rayon de vue** dans l'espace tangent (`TBN`) à travers une carte de hauteur $h(u,v) \in [0, 1]$ (profondeur $z = 1 - h$).

La traversée s'effectue en trois temps : **marche linéaire adaptative** (`6..16` pas) centrée sur le plan de référence $z = 0.5$ (le relief ressort _et_ creuse sans dérive latérale globale), **dichotomie binaire de Policarpo** (`4` bissections pour éliminer tout effet d'escalier), puis **auto-ombrage soft de Tatarchuk** (`6` taps vers le soleil pour creuser les interstices).

![Coupe géométrique du raymarch POM AAA et de l'auto-ombrage Tatarchuk](/images/pom/pom-raymarch-cross-section.svg)

### 1.2 Formalisme mathématique & Budget adaptatif GPU

Toutes les formules ci-dessous sont les expressions exactes évaluées dans [src/graphics/reliefPomShader.js](../../src/graphics/reliefPomShader.js) :

1. **Atténuation distance × minification isotrope** — utilise l'axe mineur `min(||∂u/∂x||, ||∂u/∂y||)` avec une référence `512.0` et des seuils reculés au brouillard d'horizon (`185–255 m`, `lodFade = 6.0..8.0`) afin d'éviter toute déformation géométrique en milieu de couloir lorsque le mode opt-in est actif :

$$f(d, \ell) = \underbrace{\big(1 - \operatorname{smoothstep}(185,\, 255,\, d)\big)}_{f_d(d)\;\text{— distance vue (m)}} \cdot \underbrace{\big(1 - \operatorname{smoothstep}(6.0,\, 8.0,\, \ell)\big)}_{f_{\text{mip}}(\ell)\;\text{— niveau mip mineur }\ell}$$

2. **Décalage maximal (soft offset-limiting) & plan centré** — le terme $|v_z| + 0.35$ empêche le _swimming_ en angle rasant sans écraser le relief de face ($s_{\text{eff}} = 0.042 \times m_{\text{mat}}$, avec $m_{\text{mat}} \in \{1.0,\, 1.4,\, 1.5\}$) :

$$\Delta \mathbf{u}_{\max} = -\frac{s_{\text{eff}} \cdot f(d,\ell)}{|v_z| + 0.35}\,\mathbf{v}_{xy}, \qquad \mathbf{u}_0 = \mathbf{u}_{\text{base}} - \frac{1}{2}\,\Delta \mathbf{u}_{\max}$$

3. **Budget adaptatif de pas linéaires** — concentre les échantillons aux angles rasants ($\theta \to 0^\circ$) et proches ($f_d \to 1$), avec un plancher garanti à `6` pas :

$$N(\theta, f_d) = \operatorname{clamp}\!\Big(\operatorname{mix}(16,\, 8,\, \sin\theta) \cdot \operatorname{mix}(0.5,\, 1.0,\, f_d),\; 6,\; 16\Big)$$

4. **Auto-ombrage soft de Tatarchuk continu $C^1$** — early-out perf à $f \le 0.05$ couplé au fondu continu $w_s = \operatorname{smoothstep}(0.05,\, 0.65,\, f)$ (vaut exactement `0` à `0.05`, `0` POP de luminance). Pour $t_k = k / 6$ ($k \in \{1..6\}$) le long du rayon solaire tangent :

$$\text{occ} = \max_{k=1..6} \Big[\max\!\big(0,\; z^*(1 - t_k) - z(\mathbf{u}_k)\big)\cdot(1.4 - 0.65\,t_k)\cdot 4.2\Big], \qquad S = \operatorname{mix}\!\big(1,\; \operatorname{clamp}(1 - \text{occ},\, 0.20,\, 1),\; w_s\big)$$

Le facteur $S$ module l'éclairage direct (`directDiffuse` et `directSpecular`) ainsi qu'un assombrissement de crevasse sur l'ambiante via $\operatorname{mix}(0.68,\, 1.0,\, S)$.

![Courbes d'atténuation distance x mip et budget adaptatif GPU du POM](/images/pom/pom-attenuation-budget-curves.svg)

### 1.3 Contrats d'implémentation shader

| Étape                    | Mécanisme                                                 | Paramètres clés                                                                                                                                 | Coût / Garantie GPU                             | Source                                                                                                          |
| :----------------------- | :-------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **Gating compile-time**  | `#ifdef USE_RELIEF` + `customProgramCacheKey`             | `pomMode = 0` → `relief-mapping-off-v1`                                                                                                         | `0` ALU, `0` tap quand OFF                      | [GraphicEngine.js](../../src/graphics/GraphicEngine.js)                                                         |
| **Repère tangent**       | `buildCotangentFrame` via `dFdx` / `dFdy`                 | Aucun attribut `tangent` requis sur les meshes                                                                                                  | `0` octet VBO supplémentaire                    | [reliefPomShader.js](../../src/graphics/reliefPomShader.js)                                                     |
| **Raymarch + Policarpo** | `traceReliefUv` sur `uReliefHeightMap` (`R8`)             | `6..16` linéaires (`textureLod(..., _hLod)`, `_hLod = clamp(_rLod * 0.5, 0, 2)` sur mipmaps R8 3 niveaux) + `4` binaires                        | `10..20` taps R8 (sans shimmer jusqu'à 120 m)   | [reliefPomShader.js](../../src/graphics/reliefPomShader.js) · [aoTextures.js](../../src/graphics/aoTextures.js) |
| **Auto-ombrage soft**    | `traceReliefShadow` (Tatarchuk)                           | `6` taps `SUN_DIR`, `_sFade = smoothstep(0.05, 0.65, _rFade)`, cutoff `0.05`, plancher `0.20`                                                   | `0` ou `6` taps R8 (`0` POP)                    | [reliefPomShader.js](../../src/graphics/reliefPomShader.js)                                                     |
| **Re-sampling PBR**      | `textureGrad(map, reliefUv, ddx, ddy)` + AF `TBDR_MOBILE` | Synchronisé sur `albedo`, `roughness`, `normal`, `AO` · Aniso `4×` sur `TBDR_MOBILE` `HIGH`/`ULTRA` (`1×` en `MOBILE`/`PERFORMANCE`/`BALANCED`) | `0` aliasing de discontinuité & netteté rasante | [reliefPomShader.js](../../src/graphics/reliefPomShader.js) · [gpuProfile.js](../../src/core/gpuProfile.js)     |
| **Micro-détail proche**  | Normale secondaire haute fréquence                        | `uv × 3.1`, fade `smoothstep(140, 220 m)` × `0.30`, cutoff `0.002` (roches & tôles)                                                             | `1` tap sur `9` matériaux                       | [reliefPomShader.js](../../src/graphics/reliefPomShader.js)                                                     |

### 1.4 Ressources PBR Photogrammétrie CC0 (Poly Haven)

Sept packs photogrammétrie CC0 (`rock_s1`, `rock_s1_dark`, `rock_s2` en `1024²` albedo/normal + `512²` ORMH-lite desktop, les autres packs en `512²` desktop ; tous en `256²` `-lite` mobile) sont bakés par `task textures:bake` ([bake_pbr_textures.py](../../scripts/bake_pbr_textures.py), miroir GitHub Release `assets-src-v1` vérifié par SHA-256) avec heightmap 16-bit normalisée en `8-bit` (`alpha_quality = 100`, garde anti-effondrement `range ≥ 64`, `std ≥ 8`). Leur cycle VRAM est piloté par secteur via `syncSectorPhotogrammetry` ([graphicsAssetsInit.js](../../src/graphics/graphicsAssetsInit.js) + [photogrammetryTextures.js](../../src/graphics/photogrammetryTextures.js)) : `disposePhotogrammetryPack` libère les packs des secteurs inactifs (`0` octet S2/S3 au boot S1, garde asynchrone `isStale`) et ré-hydrate proprement au retour secteur ou seek replay :

| Préfixe        | Source Poly Haven (CC0)                         |   Secteur   | Matériaux liés                                                                          |
| :------------- | :---------------------------------------------- | :---------: | :-------------------------------------------------------------------------------------- |
| `rock_s1`      | `rock_boulder_dry` (`1024²` + `512²` ORMH-lite) |     S1      | `reliefRockMat` (Sea Stacks `M5` calcaire clair)                                        |
| `rock_s1_dark` | `marble_cliff_03` (`1024²` + `512²` ORMH-lite)  |     S1      | `reliefRockDarkMat` (Sea Stacks `M4` granit gris-bleu)                                  |
| `oilrig_s1`    | `metal_plate` _(blanchi `30 %`)_                |     S1      | `oilRigMat`, `radarBastionMat` (Oil Rig & coque SBX-1)                                  |
| `rock_s2`      | `dark_rock_02` (`1024²` + `512²` ORMH)          | S2 _(lazy)_ | `canyonRockMat`, `canyonButteMat`, `canyonBoulderMat`                                   |
| `bridge_s2`    | `cracked_concrete_wall`                         | S2 _(lazy)_ | `canyonBridgeStoneMat` (Piles de pont S2)                                               |
| `bark_s3`      | `tree_bark_03`                                  | S3 _(lazy)_ | `jungleSnagMat`, `jungleTrunkMat`, `isletTrunkMat`, `carbetTrunkMat`, `raftTrunkMat`    |
| `mossrock_s3`  | `aerial_rocks_02`                               | S3 _(lazy)_ | `jungleMossRockMat`, `waterfallRockMat` _(UVs métriques isotropes `applyMetricBoxUvs`)_ |

### Activation par preset & contrôles

| Surface                                                                                         | Comportement POM                                                                                                                                                                                                                                                                                                                     |
| :---------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tous les presets (`ULTRA` → `MOBILE`)** ([settingsSpecs.js](../../src/core/settingsSpecs.js)) | `pomMode = 0` par défaut (`USE_RELIEF` compilé-out, `0` surcoût raymarch, `0` popping) : les `normalMap` + Baked AO R8 + Static Shadows assurent ~95 % du relief perçu à `72 m/s` ; sur S2 (`rock_s2` `dark_rock_02` `1024²` + `512²` ORMH), la normale de micro-détail `uReliefDetail` `3.1×` reste active hors POM (`pomMode = 0`) |
| **Mode opt-in `PARALLAX RELIEF = On`** ([settingsPanel.js](../../src/ui/settingsPanel.js))      | Active `pomMode = 1` (`USE_RELIEF = 1`, `uParallaxScale = 0.042`) avec fondu zéro-déformation reculé au brouillard d'horizon (`185–255 m`) + mipmaps R8 3 niveaux                                                                                                                                                                    |
| **Arwing MK-IV (vaisseau joueur)** ([ArwingRig.js](../../src/entities/ArwingRig.js))            | Sans POM (`normalMap` + `ORMH` + `clearcoat` + `iridescence` + Baked AO + GTSO) — rendu 100 % inchangé quelle que soit la valeur de `pomMode`                                                                                                                                                                                        |
| **Labo 3D VitePress**                                                                           | Toggle interactif dans [Matériaux & Textures Décors](../reference/materiaux-textures-decors.md) (`?pom=0\|1`) et [Inspecteur 3D](../labo/inspecteur-arwing-et-modeles.md)                                                                                                                                                            |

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

| Élément                               | Matériaux utilisés                                                                                                                                                                                                                                                                |     POM     | Tri-vue (`POM ON \| POM OFF \| DIFF ×4`)                                                |
| :------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------: | :-------------------------------------------------------------------------------------- |
| **Plateformes pétrolières (Oil Rig)** | `oilRigMat` (`oilrig_s1` `metal_plate` CC0, `scale ×1.4` + `detailNormal`) — hors écume & balises HDR                                                                                                                                                                             |   **OUI**   | ![S1 Oil Rig — POM ON vs OFF vs DIFF x4](/images/pom/s1-oil-rig.webp)                   |
| **Bastion Radar SBX-1**               | **OUI** : coque & piliers (`radarBastionMat` / `oilRigMat`, `metal_plate` CC0 `×1.4` + `detailNormal`) · **NON** : dôme géodésique composite lisse (`radomeMat`)                                                                                                                  | **PARTIEL** | ![S1 Radar Bastion SBX-1 — POM ON vs OFF vs DIFF x4](/images/pom/s1-radar-bastion.webp) |
| **Pitons rocheux (Sea Stacks)**       | `reliefRockMat` (`rock_s1` `rock_boulder_dry` CC0 `1024²` + `512²` ORMH-lite, `scale ×1.5` + `detailNormal`) & `reliefRockDarkMat` (`rock_s1_dark` `marble_cliff_03` CC0 `1024²` + `512²` ORMH-lite, `scale ×1.5` + `detailNormal`) — 4 variantes fracturées, hors colliers écume |   **OUI**   | ![S1 Sea Stack — POM ON vs OFF vs DIFF x4](/images/pom/s1-sea-stack.webp)               |
| **Anneaux G-Ring / Portes**           | `MeshStandardMaterial` dédiés                                                                                                                                                                                                                                                     |   **NON**   | —                                                                                       |

### 2.4 Décors Secteur 2 — Canyon ([canyonScenery.js](../../src/entities/canyonScenery.js))

| Élément                                                            | Matériaux utilisés                                                                                                                                                |   POM   | Tri-vue (`POM ON \| POM OFF \| DIFF ×4`)                                          |
| :----------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-----: | :-------------------------------------------------------------------------------- |
| **Falaises du canyon (Canyon Cliffs)**                             | `canyonRockMat` (`rock_s2` `dark_rock_02` CC0 `1024²` + `512²` ORMH, `scale ×1.4` + `uReliefDetail` `3.1×`)                                                       | **OUI** | ![S2 Canyon Cliff — POM ON vs OFF vs DIFF x4](/images/pom/s2-canyon-cliff.webp)   |
| **Buttes & Mesas**                                                 | `canyonButteMat` (`rock_s2` `dark_rock_02` CC0 `1024²` + `512²` ORMH, `scale ×1.4` + `uReliefDetail` `3.1×`), `canyonCliffMat`, `canyonMesaMat`                   | **OUI** | ![S2 Desert Butte — POM ON vs OFF vs DIFF x4](/images/pom/s2-desert-butte.webp)   |
| **Rochers de rivière (Boulders)**                                  | `canyonBoulderMat` (`rock_s2` `dark_rock_02` CC0 `1024²` + `512²` ORMH, `scale ×1.4` + `uReliefDetail` `3.1×`)                                                    | **OUI** | ![S2 River Boulder — POM ON vs OFF vs DIFF x4](/images/pom/s2-river-boulder.webp) |
| **Ponts du canyon (Tablier, piles béton fissuré, modules jaunes)** | `canyonBridgeMat`, `canyonBridgeYellowMat`, `canyonBridgeStoneMat` (`bridge_s2` `cracked_concrete_wall` CC0, `scale ×1.5` + `detailNormal`) — hors colliers écume | **OUI** | ![S2 Canyon Bridge — POM ON vs OFF vs DIFF x4](/images/pom/s2-canyon-bridge.webp) |

> [!NOTE]
> Sur S2, `rock_s2` (`dark_rock_02` CC0 `1024²` + `512²` ORMH) et la normale de micro-détail proche `uReliefDetail` (`3.1×`) restent actifs même lorsque `pomMode = 0` (`USE_RELIEF` désactivé, zéro raymarch, zéro popping).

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

![Impact pixel empirique du POM sur la campagne — énergie L2 pondérée et PSNR](/images/pom/pom-campaign-l2-energy.svg)

| Stage (`replays/campaign.ibr2`)            |  Frames   | `MAE` (`0..255`) | `PSNR` (dB) |    `% Δ>0`    |   `% Δ>8`    |  `maxD`   | `L2` pondéré/f | Part énergie L2 |
| :----------------------------------------- | :-------: | :--------------: | :---------: | :-----------: | :----------: | :-------: | :------------: | :-------------: |
| **S1 Corridor** (Ocean / Oil Rig / Stacks) |   `48`    |     `0.0638`     |   `58.60`   |   `5.14 %`    |   `0.05 %`   |   `73`    |     `1.17`     |    `0.94 %`     |
| **S1 Boss** (Iron Bastion)                 |   `19`    |     `0.0833`     |   `51.75`   |   `5.39 %`    |   `0.23 %`   |   `162`   |     `4.81`     |    `1.53 %`     |
| **S2 Corridor** (Canyon / Ponts)           |   `47`    |   **`0.6895`**   | **`42.58`** | **`35.20 %`** | **`1.79 %`** |   `117`   |  **`23.61`**   |  **`18.55 %`**  |
| **S2 Boss** (Goliath + falaises arène)     |   `34`    |   **`0.7052`**   | **`43.00`** | **`34.32 %`** | **`1.50 %`** |   `112`   |  **`19.43`**   |  **`11.05 %`**  |
| **S3 Corridor** (Jungle Amazon)            |   `48`    |   **`0.9845`**   | **`38.48`** | **`35.39 %`** | **`4.11 %`** |   `148`   |  **`60.22`**   |  **`48.33 %`**  |
| **S3 Boss** (Mecha-Boa + berges)           |   `68`    |   **`0.3013`**   | **`44.19`** | **`15.15 %`** | **`1.13 %`** |   `127`   |  **`17.23`**   |  **`19.60 %`**  |
| **Global campagne**                        | **`264`** |   **`0.4878`**   | **`45.88`** | **`22.35 %`** | **`1.58 %`** | **`162`** |  **`22.65`**   |   **`100 %`**   |

> **Note de mesure** : Ce relevé campagne a été capturé sur la baseline historique antérieure à l'activation POM S1 (`oilRigMat` / `radarBastionMat` `metal_plate`, `rock_face_03` puis refonte `rock_boulder_dry` / `marble_cliff_03`) et `bridge_s2` ; sur cette baseline, **S3 concentre `67.9 %`** de l'énergie pixel POM, **S2 `29.6 %`**, et **S1 `2.5 %`**. Les tri-vues isolées ci-dessus intègrent les packs CC0 du secteur correspondant (capture S1 Sea Stack issue de la passe `rock_face_03` avant passage aux 4 variantes fracturées `rock_boulder_dry` / `marble_cliff_03`).
