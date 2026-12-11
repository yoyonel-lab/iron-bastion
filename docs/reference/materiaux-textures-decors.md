# Matériaux, Textures & Éclairage des Décors (S1–S3)

Inventaire exhaustif et inspecteur WebGL2 temps réel des **matériaux PBR**, **textures procédurales**, **UVs** et **calculs d'éclairage** (Soleil, Hemi, IBL PMREM, GI, AO, POM, Specular AA, Wetness) appliqués aux éléments de décors d'Iron Bastion.

> [!NOTE]
> Cette page charge directement les générateurs live du moteur ([textures.js](../../src/graphics/textures.js), [materials.js](../../src/graphics/materials.js), [palette.js](../../src/graphics/palette.js) et `src/entities/*Scenery.js`). Toute évolution de shader, résolution ou texture se reflète instantanément ici.

---

## 1. Inspecteur 3D Interactif par Élément de Décor

Sélectionnez un décor (S1 Océan, S2 Canyon, S3 Jungle), basculez l'éclairage (`Biome In-Game` vs `Studio 3-Points`), `IBL`, `POM`, `AO` ou `Wireframe`, puis **cliquez une carte matériau** pour isoler ses meshes et inspecter ses cartes GPU (`Albedo`, `Normal`, `AO`, `Roughness`, `Height`) et alertes d'audit.

<SceneryMaterialsInspector />

---

## 2. Pipeline PBR, IBL & Calculs d'Éclairage (`HIGH` vs `ULTRA`)

![Pipeline PBR et Éclairage d'un Fragment de Décor](/images/materials/pbr-lighting-pipeline.svg)

| Étape / Composant        | Implémentation réelle                                                                                                                                                                                                        | `HIGH`                      | `ULTRA`                     | Source                                                  |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------- | :-------------------------- | :------------------------------------------------------ |
| **ToneMapping & Espace** | `AgXToneMapping`, `SRGBColorSpace`, `exposure = 1.0`                                                                                                                                                                         | `1.0`                       | `1.0`                       | [GraphicEngine.js](../../src/graphics/GraphicEngine.js) |
| **Résolution textures**  | `resolveProceduralTextureSize()` (`256²`/`128²`) + `resolveRockTextureSize()` (`512²` WebP photogrammétrie `rock_s1` desktop `HIGH`/`ULTRA`, `256²` `-lite` mobile)                                                          | `512²` (`rock_s1`) / `256²` | `512²` (`rock_s1`) / `256²` | [gpuBudgets.js](../../src/core/gpuBudgets.js)           |
| **Anisotropie**          | `min(gpuProfile.maxAnisotropy ?? 8, hwMax)`                                                                                                                                                                                  | `≤ 8×`                      | `≤ 8×`                      | [gpuProfile.js](../../src/core/gpuProfile.js)           |
| **Soleil Direct**        | `DirectionalLight(2.4)` + `PCFSoftShadowMap (1024²)` × `evalStaticShadowFactor`                                                                                                                                              | `staticShadow=2` (`0.72`)   | `staticShadow=2` (`0.74`)   | [environment.js](../../src/graphics/environment.js)     |
| **Ambiante & GI**        | `HemisphereLight(0.55)` mixé avec `evalPrecomputedGi` (IBGI v2) × `AO`                                                                                                                                                       | `giQ=1` (`Frag`/`Vert`)     | `giQ=2` (`Frag`/`Vert`)     | [materials.js](../../src/graphics/materials.js)         |
| **IBL (PMREM)**          | `bakePmremEnvironment()` baké **1× au boot en S1** (mer `#1c425c`, `uCloudMode=0`, `uSunDiscScale=0`)                                                                                                                        | `ibl = 0.62`                | `ibl = 0.65`                | [environment.js](../../src/graphics/environment.js)     |
| **POM / Relief v2**      | Raymarch `10` steps sur `ormhMap.a` + **4-step soft self-shadowing** (`uReliefSunDir`) + **`textureGrad`** anti-flou mipmap + micro-detail normal (`×3.1`, fade `14→44 m`), `scaleMult = 2.6` sur `reliefRockMat` (`0.0416`) | `0.016` (`0.0416` rock)     | `0.016` (`0.0416` rock)     | [materials.js](../../src/graphics/materials.js)         |
| **AO 3 Couches**         | `aoMap.r` (L1 ORMH) × `aAoOcc` (L2 Vertex Bunnell) × micro-shadow direct `0.34` + Contact AO (L3)                                                                                                                            | `aoMode = 2`                | `aoMode = 2`                | [aoTextures.js](../../src/graphics/aoTextures.js)       |
| **Waterline Wetness**    | `y < 1.75 m` : assombrissement albedo `× 0.56` + rugosité forcée `≤ 0.22`                                                                                                                                                    | Actif (`wet = 1`)           | Actif (`wet = 1`)           | [materials.js](../../src/graphics/materials.js)         |
| **Specular AA**          | Variance normale `dFdx/dFdy` (Toksvig-like, cap `0.18`) injectée dans `material.roughness`                                                                                                                                   | Actif                       | Actif                       | [materials.js](../../src/graphics/materials.js)         |
| **Horizon Dissolve**     | Dither IGN (`discard`) entre `240 m` et `306 m` + `THREE.Fog` (`95 m → 315 m`)                                                                                                                                               | Actif                       | Actif                       | [materials.js](../../src/graphics/materials.js)         |

---

## 3. Matrice des Textures Procédurales & Canaux ORMH

Toutes les surfaces PBR sont packées en **ORMH RGBA8** (`R = AO`, `G = Roughness`, `B = 255`, `A = Height`) + `map` sRGB + `normalMap` Sobel.

| Texture Set                                   | Taille (`HIGH`/`ULTRA`) | `repeat`           | Générateur procédural ([textures.js](../../src/graphics/textures.js))                                                   | NormalMap                 | Constat d'audit                                                                         |
| :-------------------------------------------- | :---------------------- | :----------------- | :---------------------------------------------------------------------------------------------------------------------- | :------------------------ | :-------------------------------------------------------------------------------------- |
| **`rock_s1` (Poly Haven CC0 `seaside_rock`)** | `512²` (`256²` `-lite`) | `1×1` (UV `4.5 m`) | Photogrammétrie CC0 côtière packée build-time via `task textures:bake` (`albedo`, `normal` `512²` + `ormh-lite` `256²`) | NormalGL natif (`512²`)   | Hydraté en async sur `reliefRockMat` (`S1 · Sea Stack`), fallback procédural instantané |
| **`rock` (procédural fallback / S2–S3)**      | `256²`                  | `1×1`              | Worley 2 échelles (fissures) + strates brisées + grain minéral (`buildRockMaps`), rough `0.52..0.98`                    | Sobel `4.2`               | Utilisé en fallback S1 et temporairement sur S2/S3 avant migration CC0 dédiée           |
| **`armor`**                                   | `256²`                  | `2×2`              | Panneaux `64 px` + rivets + `fbm8_4`, acier `(74..112)`, rough `0.46..0.88`                                             | Sobel `2.8`               | Réutilisé tel quel sur le **pont du Canyon** (`canyonBridgeMat`)                        |
| **`foliage`**                                 | `256²`                  | `2×2`              | Sin/Cos croisés (`14π`, `18π`) + `fbm6_3`, rough `0.74..0.96`                                                           | Sobel `3.0` (`repeat=1`!) | **Désalignement UV** (`map` `2×2` vs `normal` `1×1`) + réutilisé sur **terre/herbe**    |
| **`bark`**                                    | `256²`                  | `1×1`              | `0.55·sin(32πu + 4.2·fbm8) + 0.45·fbm8`, rough `0.82..0.98`                                                             | **Aucune (`sobel=0`)**    | Reçoit **`rockNormalMap`** dans `materials.js` !                                        |
| **`oceanNormal` / `oceanFoam`**               | `256²`                  | Shader             | 2 sinusoïdes + `fbm12` (normal) · 2 Worley + 3 fBM (foam RGBA)                                                          | Sobel `2.2`               | Dédié eau & colliers écume                                                              |

### Galerie live des cartes ORMH & Albedo

<AoMapsGallery />

---

## 4. Matrice Exhaustive Matériaux ↔ Entités de Décors

| Matériau ([materials.js](../../src/graphics/materials.js))  | `SURFACE_HEX`                     | TexSet                         | Rough / Metal              | Emissive              | POM / Wet / GI                                         | Entités & Géométries consommatrices                                                                                                                                         |
| :---------------------------------------------------------- | :-------------------------------- | :----------------------------- | :------------------------- | :-------------------- | :----------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`reliefRockMat`**                                         | `#eef2f6` (hydraté)               | `rock_s1` CC0 (`512²`)         | `0.84 / 0.04`              | —                     | POM v2 (`×2.6` + detail) · Wet · FragGI · VertexColors | **S1** `createSeaStack` (1 enveloppe manifold `352 tris`, smooth normals, `applyMetricBoxUvs(4.5 m)`, `0` face interne)                                                     |
| **`canyonRockMat`**                                         | `#ffffff` (hydraté)               | `rock_s2` CC0 (`512²`)         | `0.92 / 0.04`              | —                     | POM v2 (`×2.2` + detail) · Wet · FragGI · VertexColors | **S2** `createCanyonCliff` (1 mesa manifold `16×10`), `createDesertButte` (1 spire manifold `16×9`), `createRiverBoulder` (sphère indexée lissée `16×10`, `0` face interne) |
| **`canyonCliffMat`**                                        | `#c26e42`                         | `rock`                         | `0.98 / 0.04`              | —                     | POM · Wet · FragGI                                     | **S2** `CanyonGoliathBoss` (coque / volets)                                                                                                                                 |
| **`canyonMesaMat`**                                         | `#8c472b`                         | `rock`                         | `0.98 / 0.03`              | —                     | POM · Wet · FragGI                                     | **S2** `CanyonGoliathBoss`                                                                                                                                                  |
| **`canyonBridgeMat`**                                       | `#dfb056`                         | `armor`                        | `0.46 / 0.36`              | —                     | POM · Wet · FragGI                                     | **S2** tablier trapézoïdal or brut / bronze `createCanyonBridge` (loft 72 m, `applyMetricBoxUvs`)                                                                            |
| **`reliefArmorMat`**                                        | `#c2ccd8`                         | `armor`                        | `0.62 / 0.54`              | —                     | POM · Wet · FragGI                                     | **S1** `createRadarBastion`, `IronBastionBoss`                                                                                                                              |
| **`oilRigMat`**                                             | `#ffffff` (hydraté)               | `oilrig_s1` CC0 (`512²`)       | `0.52 / 0.28`              | —                     | Wet · FragGI · VertexColors                            | **S1** `createOffshoreOilRig` (4 variantes V0–V3 par matrices 4×4, `InstancedMesh`) · **S2** piliers Maya/Cités d'Or `createCanyonBridge` (patine turquoise, calcaire solaire, cuivre martelé, 1 DC) |
| **`yellowModuleMat`**                                       | `#c7922c`                         | `armorNoRough`                 | `0.56 / 0.38`              | —                     | POM · Wet · FragGI                                     | **S1** `createRadarBastion` · **S2** mâts balises `createCanyonBridge` (sur socles `darkDeckMat`)                                                                           |
| **`jungleMossRockMat`**                                     | `#d2d4b4`                         | `rock`                         | `0.96 / 0.04`              | `#1c2216`             | POM · Wet · VertGI                                     | **S3** `createJungleArch` (38 m), `createWaterfallPlateau` (**`box(180, 15, 22)` UV `[0..1]`**)                                                                             |
| **`jungleCanopyDeep/Mid/SunMat`**                           | `#2a883d` / `#4fc849` / `#a6e84b` | `foliage`                      | `0.92..0.80 / 0.04`        | `#09260f..#1c4512`    | POM · — · VertGI                                       | **S3** `createJungleBank`, `createJungleIslet`, `createJungleArch`                                                                                                          |
| **`jungleEarthMat` / `jungleGrassMat`**                     | `#7c5c38` / `#569c2c`             | `foliageNoRough`               | `0.94..0.88 / 0.02`        | `#16120a` / `#0e1d06` | — · Wet(earth) · VertGI                                | **S3** berges, îlots, socle carbet (**reçoit `foliageMap`**)                                                                                                                |
| **`jungleTrunkMat` / `jungleSnagMat`**                      | `#7c5a42` / `#e6e0cf`             | `bark` (+ `rockNormal`)        | `0.96..0.92 / 0.03..0.02`  | —                     | POM · Wet · VertGI                                     | **S3** troncs, chicots, pilotis carbets, radeaux                                                                                                                            |
| **`woodPlankMat` / `thatchRoofMat`**                        | `#a47c54` / `#d4a259`             | `barkNoRough` (+ `rockNormal`) | `0.86..0.92 / 0.03..0.01`  | `#1a1108` / `#221608` | — · Wet(plank) · VertGI                                | **S3** `createRiversideCarbet`, `createRiverRaft`                                                                                                                           |
| **`cabinDarkMat` / `tropicalFlowerMat`**                    | `#1e1712` / `#ff4628`             | Aucune                         | `0.95 / 0` · `0.55 / 0.05` | — / `#3b0b04`         | — · — · VertGI                                         | **S3** ouvertures carbet / fleurs tropicales                                                                                                                                |
| **`foamCollarMat` / `riverFoamMat` / `jungleWaterFoamMat`** | Shader custom                     | `oceanFoamMap`                 | —                          | —                     | Shader                                                 | Colliers d'écume S1/S2/S3 ([waterShaders.js](../../src/graphics/waterShaders.js))                                                                                           |

---

## 5. Synthèse des 6 Causes Racines à Traiter (`HIGH` / `ULTRA`)

1. **Plafond `256×256` identique en `HIGH` et `ULTRA`** : aucune montée en résolution ni détail micro-surface sur desktop/flagship.
2. **Densité texel & UV étirés** : zéro mapping triplanar/world-space sur les rochers, falaises (`box(180,15,22)`) et piliers de ponts — une seule tuile `256²` s'étire sur 15 à 180 m.
3. **Générateur `rock` trop pauvre** : bruit gris uniforme + sinus mou, sans strates fracturées, fissures Worley/Voronoi ni variations chromatiques (sédiments, mousse, coulures).
4. **Réutilisations incohérentes** : `bark` → `rockNormalMap`, `earth`/`grass` → `foliageMap` (avec `repeat` normal désaligné), `woodPlank`/`thatchRoof` → `barkMap`, `canyonBridgeMat` → `armorMap` riveté.
5. **IBL PMREM figé sur S1** : jamais rebaké pour S2 Canyon (roche ocre) ni S3 Jungle (canopée verte), et baké sans disque solaire ni nuages.
6. **Contraste aplati & silhouettes low-poly** : `roughness 0.96–0.98` + `emissive` plat sur S3 + rochers `cyl` 7 côtés / `ico(2.6, 1)`.
