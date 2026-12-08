# Ciel & Nuages Panoramiques 2.5D Seamless 360° (`sky-dome-360-v3`)

Comprendre comment **Iron Bastion** obtient un ciel et des masses nuageuses d'inspiration AAA / *Star Fox* Switch 2 avec **`+0` draw call**, **`+0` triangle**, **`+0` RenderTarget** et **zéro popping / vibration**, en couplant un panorama photographique 360° double-couche dans `skyMat` (`sky-dome-360-v3`), un échantillonnage `textureGrad` sans couture à `±π`, un éclairage solaire directionnel et des ombres nuageuses analytiques sur l'océan.

> [!TIP]
> Pour la synthèse décisionnelle complète (audit de l'étude volumétrique GLM, 4 prototypes testés et rejetés, invariants CI et bilans VRAM), consultez [ADR-0016 — Ciel & Nuages Panoramiques 2.5D](../adr/0016-ciel-nuages-panoramiques-2-5d.md).

---

## 1. Motivations, Goals & Enseignements AAA (Switch / Switch 2)

### 1.1 Objectifs non négociables
1. **Esthétique & volumes crédibles** : remplacer les bandes fBm plates de `sky-dome-360-v2` par des masses cumulus sculptées, lumineuses et harmonisées aux 3 biomes (S1 Océan céruléen, S2 Red Canyon chaud, S3 Amazonie tropicale).
2. **Fluidité absolue (`60–120+ Hz`)** : **zéro popping**, **zéro glissement/rotation parasite** de billboards, **zéro vibration de tri alpha**, et **zéro bruit temporel** (rayures IGN / damier Bayer) même en *Barrel Roll* ou en Mode Photo 360°.
3. **Coût GPU / VRAM strictement borné** : rester compatible avec le GPU mobile TBDR cible (`Mali-G610 MC4`), sans ajouter de RenderTarget plein écran ni dépasser les budgets `task audit:gpu` (`<= 95` programmes, `<= 42 MB` en `MOBILE`).
4. **Cohérence multi-caméras native** : le ciel doit se refléter à l'identique dans l'océan (`waterReflections.js`) et sur la carlingue PBR de l'Arwing (`shipReflections.js`), tout en laissant le bake `PMREMGenerator` IBL **100 % invariant**.

### 1.2 Pourquoi les AAA sur hardware contraint évitent le raymarching sans TAA

L'analyse des productions Switch / Switch 2 et des moteurs temps réel montre une ligne de fracture nette :

- **Raymarching volumétrique temporel (*Ace Combat 7 trueSKY*, *Horizon Zero Dawn*, UE5 Volumetric Clouds)** : repose sur un échantillonnage temporel amorti sur `16` frames et un **TAA / DLSS plein écran avec motion vectors par pixel**. Sans TAA (cas d'Iron Bastion qui emploie `FXAA 3.11 + Specular AA`, voir [ADR-0005](../adr/0005-fused-perceptual-fxaa-specular-aa.md)), réduire le nombre de pas ou la résolution révèle immédiatement du banding, des texels boueux à l'horizon ou des motifs Bayer/IGN. De plus, la reprojection historique écran-espace ne se partage pas nativement entre 4 caméras (`mainCamera`, caméra miroir eau, 6 faces `CubeCamera`, `PMREMGenerator`).
- **Panoramas 360° & couches 2.5D (*Star Fox* Switch 2, *Forza Horizon*, *Mario Kart*, *Zelda: TotK*)** : dans un rail-shooter où le vaisseau évolue entre `8 m` et `54 m` d'altitude sans jamais pénétrer les cumulus, des couches nuageuses pré-sculptées à haute fréquence interne délivrent un éclairage multi-diffusion naturel, une stabilité parfaite sur 360° et un coût GPU quasi nul.

### 1.3 Chronologie empirique des 4 prototypes rejetés

| Itération | Approche testée | Défaut empirique observé en WebGL2 |
| :---: | :--- | :--- |
| **V1** | Raymarcher hémisphérique octaédrique (`512×512` RT, Worley/Perlin) | Texels flous, effet « pancakes » à l'horizon, rayures IGN/Bayer sans TAA |
| **V2** | Billboards 6-way multi-ellipsoïdes pré-bakés | Formes « champignons » artificielles, pop au wrap `Z`, flips de tri alpha |
| **V3** | Billboards photo streaming + POM 3D | Glissements/rotations parasites face caméra, aspect « toile 2D » sur anneau fixe |
| **V4** | Nuages 3D opaques triangulés (maillages basse résolution) | Aspect facetté/artificiel sous le budget triangles mobile |
| **V5 (Retenu)** | **Panorama 360° photographique 2.5D double-couche dans `skyMat` (`textureGrad`)** | **Volumes photographiques, 0 pop, 0 vibration, +0 DC, +0 tri, +0 RT** |

---

## 2. Architecture & Pipeline de Rendu (`sky-dome-360-v3`)

```mermaid
flowchart LR
  BUD["src/core/cloudBudgets.js<br/>SSOT CLOUD_MODE (0..3)<br/>& garde TBDR_MOBILE"] --> SYS["src/graphics/cloudSky.js<br/>createVolumetricCloudSystem()"]
  SYS -->|"MOBILE / PERF"| LITE["assets/clouds/sky-clouds-pano-lite.webp<br/>1024x256 · 75.9 Ko · 1.33 Mo VRAM"]
  SYS -->|"BAL / HIGH / ULTRA"| FULL["assets/clouds/sky-clouds-pano.webp<br/>2048x512 · 189.9 Ko · 5.33 Mo VRAM"]
  LITE --> UNI["SHARED_CLOUD_UNIFORMS<br/>uCloudPano · uCloudPanoReady · uCloudMode · uCloudShadowStrength"]
  FULL --> UNI
  UNI --> SKY["skyMat (sky-dome-360-v3)<br/>src/graphics/environment.js"]
  SKY -->|"Band 0 (Far) + Band 1 (2.5x Parallax)<br/>+ Cirrus + Beer-Lambert Sun"| CAMS["4 Caméras Automatiques<br/>Main · WaterRefl · ShipCube · PMREM (mode=0)"]
  UNI -->|"bindOceanCloudShadowUniforms"| OCN["ocean-ggx-v4-refl<br/>Ombres nuageuses analytiques sur eau"]
```

### 2.1 Modules et responsabilités (SoC)

| Module | Rôle | Contrainte d'isolation |
| :--- | :--- | :--- |
| [src/core/cloudBudgets.js](../../src/core/cloudBudgets.js) | Source unique de vérité (`CLOUD_MODE`, `CLOUD_MODE_SPECS`, `PRESET_DEFAULT_CLOUD_MODE`, `resolveCloudMode`, `resolveCloudBudget`) | JS pur, zéro import Three.js / DOM |
| [src/graphics/cloudSky.js](../../src/graphics/cloudSky.js) | Blocs GLSL partagés (`CLOUD_PANO_SKY_GLSL`, `OCEAN_CLOUD_SHADOW_FRAG_PARS`), gestionnaire de textures async (`createVolumetricCloudSystem`), prévention des courses de chargement (*stale disposal*) et fallback headless | Couche `graphics`, `dispose()` complet |
| [src/graphics/environment.js](../../src/graphics/environment.js) | Shader `sky-dome-360-v3` : palettes ciel S1/S2/S3, composition Bande 0 + Bande 1 + Cirrus, atténuation solaire Beer-Lambert, invariance PMREM (`uCloudMode = 0.0` au boot), injection ombres nuages sur `oceanMat` | Remplace `sky-dome-360-v2` in-place (`+0` programme) |
| [src/graphics/GraphicEngine.js](../../src/graphics/GraphicEngine.js) | Instanciation, synchronisation presets (`applySettings`), exposition `volumetricClouds` et nettoyage dans `dispose()` | Piloté par `SettingsStore` |
| [src/app/loop.js](../../src/app/loop.js) & [src/main.js](../../src/main.js) | Hook lifecycle par frame (`volumetricClouds.update`, no-op en v3 car la dérive utilise `uTime`/`uScrollZ` de `skyUniforms`) + override URL `?cloudMode=0|1|2|3` via `applyCloudModeUrlOverride` | Complexité cognitive `<= 15` |

---

## 3. Détails Techniques Clés

### 3.1 Pipeline de fabrication de l'atlas 360° sans halo ni coupure horizon
Les textures `sky-clouds-pano.webp` (`2048×512`) et `sky-clouds-pano-lite.webp` (`1024×256`) sont assemblées via `task clouds:build INPUTS_DIR=<dir>` (`scripts/build_cloud_pano.py`, requis Python 3 + Pillow + `cwebp`) à partir de 6 captures cumulus haute définition générées par IA (sources brutes conservées hors dépôt pour ne pas alourdir Git ; le pipeline de compositing/dilatation reste reproductible sur tout lot de 6 cumulus) :
1. **Détourage par différence chromatique & décontamination ciel** : extraction douce de la densité alpha en retirant la dominante bleue résiduelle des bords nuageux.
2. **Recadrage serré (`getbbox()`)** : supprime intégralement les pixels transparents en bas d'image qui provoquaient une bande vide horizontale visible au-dessus du pont en Secteur 2 (Red Canyon).
3. **Ancrage horizon bas (`lvFar = (y + 0.015) / 0.41`)** : fait plonger les bases nuageuses derrière les falaises, îlots et mesas, garantissant une jonction continue avec la brume d'horizon.
4. **Enroulement cyclique 360° + dilatation RGB 6 passes** : les couleurs RGB des bords nuageux sont propagées périodiquement dans les texels `alpha = 0` sur 6 itérations, empêchant tout liseré gris/bleu lorsque le GPU génère et échantillonne les niveaux mipmaps.

### 3.2 Échantillonnage `textureGrad` sans couture à `±π` & filtrage anisotrope
Sur une sphère céleste, la coordonnée horizontale azimutale $u_{\text{raw}} = \frac{\operatorname{atan2}(d_x, -d_z)}{2\pi} + 0.5 + \text{drift}$ subit un saut de $1.0$ à la demi-droite $(d_x = 0, d_z > 0)$ (et lors du wrap `fract`). Un `texture()` standard voit un gradient `dFdx(u) ≈ ±1.0` sur cette colonne de pixels et bascule sur le mipmap `1×1`, créant une couture verticale visible.

Dans `sampleCloudPanoBand` ([src/graphics/cloudSky.js](../../src/graphics/cloudSky.js)), on compare pour chaque axe écran (`dFdx`, `dFdy`) la dérivée de `uRaw` et celle de sa version déphasée d'un demi-tour `fract(uRaw + 0.5)`, puis on sélectionne **la dérivée de plus faible valeur absolue** (`abs(duA) < abs(duB) ? duA : duB`) avant de la transmettre à **`textureGrad(uCloudPano, vec2(u, v), vec2(dudx, dFdx(v)), vec2(dudy, dFdy(v)))`**. Les deux sauts étant espacés de `0.5` tour, l'une des deux dérivées est toujours strictement continue sur `360°`, y compris en Mode Photo et sur les 6 faces de `CubeCamera`. En complément, `loaded.anisotropy` est réglé dynamiquement (`1×` `LITE`, `2×` `HIGH`, `4×` `ULTRA`, borné à `getMaxAnisotropy()`) pour préserver la netteté des cumulus à l'horizon rasant.

### 3.3 Double-bande parallaxe, grading solaire & ombres océan
- **Bande 0 (Mur horizon lointain)** : couvre l'élévation `y ∈ [-0.015, 0.395]` avec dérive lente, offrant un horizon massif et structuré.
- **Bande 1 (Cumulus médians)** : décalée en azimut (`+0.37`), élevée légèrement et animée à **`2.5×`** la vitesse de la Bande 0 pour créer un parallaxe continu sans aucune géométrie mobile.
- **Plafond Cirrus (`evalHighCirrusCeiling`)** : voiles de haute altitude doux au-dessus de `dir.y > 0.14` (fondu `smoothstep(0.14, 0.42, dir.y)`, actifs pour `uCloudMode > 1.5`), enrichis d'une 3e octave haute fréquence en `ULTRA` (`uCloudMode > 2.5`).
- **Grading solaire directionnel (`gradeCloudPanoRgb`)** : combine l'ombrage interne de l'atlas avec l'alignement réel sur `SUN_DIR` (liséré argenté chaud côté soleil, boosté `1.28×` en `ULTRA` via `uCloudMode > 2.5`, teintes ombrées propres à S1 Océan, S2 Red Canyon et S3 Amazonie).
- **Couplage Soleil & Océan** : l'opacité combinée des nuages atténue le disque solaire HDR par loi de Beer-Lambert (préservant la régulation bloom décrite dans [Soleil HDR & Optique Atmosphérique](./soleil-hdr-et-optique-atmospherique.md)), tandis que `OCEAN_CLOUD_SHADOW_FRAG_PARS` module doucement l'éclairement de la surface d'eau en phase avec la dérive du ciel (`HIGH`/`ULTRA`).

---

## 4. Budgets par Preset & Vérification (`?cloudMode=`)

| Preset | `cloudMode` défaut | Atlas WebP chargé | VRAM Texture | Aniso | Couches & effets actifs |
| :--- | :---: | :--- | :---: | :---: | :--- |
| **`MOBILE`** | `1` (`PANO_LITE`) | `sky-clouds-pano-lite.webp` (`1024×256`, `75.9 Ko`) | `1.33 Mo` | `1×` | Bandes 0 + 1 (`2.5×`), sans cirrus, sans ombres eau |
| **`PERFORMANCE`** | `1` (`PANO_LITE`) | `sky-clouds-pano-lite.webp` (`1024×256`, `75.9 Ko`) | `1.33 Mo` | `1×` | Bandes 0 + 1 (`2.5×`), sans cirrus, sans ombres eau |
| **`BALANCED`** | `2` (`PANO_HIGH`) | `sky-clouds-pano.webp` (`2048×512`, `189.9 Ko`) | `5.33 Mo` | `2×` | Bandes 0 + 1 + cirrus 2-taps (`> 1.5`) + ombres eau |
| **`HIGH`** | `2` (`PANO_HIGH`) | `sky-clouds-pano.webp` (`2048×512`, `189.9 Ko`) | `5.33 Mo` | `2×` | Bandes 0 + 1 + cirrus 2-taps (`> 1.5`) + ombres eau |
| **`ULTRA`** | `3` (`PANO_ULTRA`) | `sky-clouds-pano.webp` (`2048×512`, `189.9 Ko`) | `5.33 Mo` | `4×` | Bandes 0 + 1 + **cirrus fin 3-taps (`> 2.5`)** + **silver lining `1.28×`** + ombres eau |

**Comparaison A/B instantanée en navigateur** :
- `?cloudMode=0` : repli sur l'ancien ciel procédural `Legacy 2D v2`.
- `?cloudMode=1` / `2` / `3` : force `PANO_LITE` / `PANO_HIGH` / `PANO_ULTRA`.
- `window.__IRON_BASTION__.getCloudStats()` : retourne le mode actif, la variante texture chargée, l'état de disponibilité (`panoReady`), l'anisotropie active (`anisotropy`) et l'estimation VRAM (`vramEstimateBytes`).

---

## 5. Benchmarks Empiriques (Desktop Vulkan, Redmi Mali-G610 120 Hz & Audit VRAM)

> [!NOTE]
> **Couverture matérielle complète** : benchmarks validés sur **Desktop Vulkan (`1280×720`, 60 Hz)**, via `node ./scripts/audit_vram.mjs` (6 stages + 4 presets), ET sur **Redmi Note 13 Pro+ 5G (`ARM Mali-G610 MC4`, Brave `120 Hz`, `0` erreur GL)** en A/B isolé nuages (`27.2→27.6 °C`) ainsi qu'en matrice complète `5×6` archivée (`2026-12-08T12-38-45-820Z`).

| Plateforme & Preset | Métrique | Sens optimal | `Legacy 2D v2` (`0`) | `Pano 2.5D` (`1/2/3`) | Delta | Verdict |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Desktop · S1 `MOBILE`** | FPS / Burst | `↑` / `↓` | `60.0` / `4.62 ms` | `60.0` / `2.12 ms` | `0.0` / `-2.50 ms` | **Progression (+)** |
| **Desktop · S1 `HIGH` (`2×`)** | Render Burst | `↓` | `6.76 ms` | `2.88 ms` | `-3.88 ms` | **Progression (+)** |
| **Desktop · S1 `ULTRA` (`4×`)** | `1% Low` / Burst | `↑` / `↓` | `46.5` / `15.86 ms` | `58.5` / `1.93 ms` | `+12.0` / `-13.93 ms` | **Progression (+)** |
| **Redmi 120 Hz · S1 `MOBILE` (`1×`)** | FPS / `1%L` / Burst | `↑` / `↑` / `↓` | `92.7` / `23.5` / `3.42 ms` | **`109.7` / `48.8` / `2.42 ms`** | `+17.0` / `-1.00 ms` | **Progression (+)** |
| **Redmi 120 Hz · S1/S2/S3 `HIGH` (`2×`)** | FPS (`p50` S1) | `↑` | `87.3 / 83.7 / 69.1` | `84.6 / 79.9 / 66.2` (`-0.4 ms`) | `-2.7..-3.8` | **Légère baisse (-)** *(+aniso 2× + cirrus + ombres eau)* |
| **Redmi 120 Hz · S2/S3 `ULTRA` (`4×`)** | FPS / Burst S3 | `↑` / `↓` | `41.1 / 34.3` (`5.88 ms`) | `40.7 / 34.7` (`5.82 ms`) | `-0.4` / `+0.4` | **Neutre (=)** |
| **Redmi Matrice `5×6`** (`2026-12-08` vs `2026-11-30`) | `MOBILE / BAL / HIGH / ULTRA` FPS | `↑` | `114.5 / 91.4 / 78.6 / 44.7` | `107.8 / 91.7 / 80.0 / 55.0` | `-6.7 / +0.3 / +1.5 / +10.4` | **Progression (+)** sur `HIGH`/`ULTRA`, `-30.1 %` `mainThread/s` |
| **Tous presets / 6 stages** | Draw Calls / Progs / RTs / GL Err | `↓` | Baseline | `+0` / `+0` / `+0` / `0` | `0` | **Neutre (=)** |
| **Audit VRAM (`audit_vram.mjs`)** | `MOBILE` / `BAL` / `HIGH` / `ULTRA` | `↓` | Budgets `42 / 55 / 72 / 130 MB` | `28.79 / 41.60 / 53.22 / 126.91 MB` | Sous plafond | **Neutre (=) · PASS** |
