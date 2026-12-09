# Ciel & Nuages Panoramiques 2.5D Seamless 360° (`sky-dome-360-v3`)

Comment **Iron Bastion** rend un ciel et des masses cumulus d'inspiration _Star Fox_ Switch 2 directement dans `skyMat` (`sky-dome-360-v3`) pour **`+0` draw call**, **`+0` triangle**, **`+0` RenderTarget** et **zéro popping / vibration**.

> [!TIP]
> Pour tester la bascule `Legacy 2D / Pano 2.5D / Ultra 4×` en direct dans votre navigateur, ouvrez le [Labo 3D : Biomes & Ciel Panoramique 2.5D](../labo/biomes-et-shaders.md). Pour l'audit complet du raymarching volumétrique et des 4 prototypes rejetés, voir [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md).

---

## 1. Le saut visuel & pourquoi le 2.5D bat le raymarching ici

### 1.1 Avant / Après (`?cloudMode=0` vs `?cloudMode=2`)

|        Avant — `sky-dome-360-v2` (bruit fBm 2D plat)        |  Après — `sky-dome-360-v3` (panorama photographique 2.5D)   |
| :---------------------------------------------------------: | :---------------------------------------------------------: |
| ![Avant S1 Legacy 2D](/images/clouds/s1-before-legacy.webp) | ![Après S1 Pano 2.5D](/images/clouds/s1-after-pano25d.webp) |

### 1.2 Cohérence chromatique sur les 3 secteurs

|            Sector 01 — Océan céruléen             |        Sector 02 — Red Canyon (`0` coupure pont)        |               Sector 03 — Guiana Amazon               |
| :-----------------------------------------------: | :-----------------------------------------------------: | :---------------------------------------------------: |
| ![S1 Océan](/images/clouds/s1-after-pano25d.webp) | ![S2 Red Canyon](/images/clouds/s2-canyon-pano25d.webp) | ![S3 Amazonie](/images/clouds/s3-amazon-pano25d.webp) |

### 1.3 Pourquoi un dôme 2.5D plutôt que du raymarching 3D ?

![Coupe verticale enveloppe de vol vs dôme 360° 2.5D](/images/clouds/sky-dome-altitude-25d.svg)

- **Vol basse altitude (`8–54 m`)** : comme dans _Star Fox_ (Switch 2), _Forza Horizon_ ou _Zelda: TotK_, le vaisseau **ne traverse jamais** les nuages. Des cumulus pré-sculptés offrent un multi-scattering photographique impossible à obtenir en 24 pas de bruit Worley.
- **Zéro TAA requis** : Iron Bastion utilise `FXAA 3.11 + Specular AA` ([ADR-0005](../adr/0005-fused-perceptual-fxaa-specular-aa.md)) sans motion vectors ni historique temporel → aucun bruit Bayer/IGN ni ghosting en _Barrel Roll_.
- **4 caméras servies gratuitement** : `skyMat` est partagé à l'identique entre la caméra principale, les réflexions eau, le cubemap 360° Arwing et le bake PMREM (`uCloudMode = 0` au boot).

_(Détail de l'audit GLM et des 4 prototypes rejetés V1–V4 : [ADR-0016 §1–2](../adr/0016-ciel-nuages-panoramiques-2-5d.md).)_

---

## 2. Un seul shader (`skyMat`), 4 caméras servies gratuitement

![Pipeline visuel : 1 shader skyMat partagé par 4 caméras et l'océan](/images/clouds/sky-pipeline-4cams.svg)

### Preuve visuelle : réflexions eau & cubemap 360° Arwing gratuites

Parce que `waterReflections.js` et `shipReflections.js` réutilisent **la même instance `skyMat`**, les nouveaux nuages 2.5D apparaissent automatiquement sur le plan d'eau et dans les **6 faces du cubemap Arwing** — sans passe ni géométrie additionnelle :

|         Reflet planaire eau + Soleil HDR (`waterReflections`)          |                 Cubemap 360° Arwing (`?shipReflDebug=2`, 6 faces live)                 |
| :--------------------------------------------------------------------: | :------------------------------------------------------------------------------------: |
| ![Reflet eau nuages 2.5D](/images/clouds/s1-boss-wide-water-refl.webp) | ![Cubemap 6 faces Arwing avec nuages 2.5D](/images/clouds/s1-ship-cubemap-debug2.webp) |

### Découpage minimal (3 modules clés)

- **[src/core/cloudBudgets.js](../../src/core/cloudBudgets.js)** _(JS pur)_ : SSOT des 4 modes (`0..3`), anisotropie (`1×/2×/4×`), VRAM estimée et garde `TBDR_MOBILE`.
- **[src/graphics/cloudSky.js](../../src/graphics/cloudSky.js)** : chargement WebP async sans fuite (_stale-load disposal_), `resolvePanoUrl` (utilisé par le [Labo 3D Biomes](../labo/biomes-et-shaders.md)) et helpers GLSL partagés (`CLOUD_PANO_SKY_GLSL`, `OCEAN_CLOUD_SHADOW_FRAG_PARS`).
- **[src/graphics/environment.js](../../src/graphics/environment.js)** : remplace `sky-dome-360-v2` in-place (`+0` programme), fige `uCloudMode = 0` pendant le bake PMREM, puis pilote les 4 caméras et les ombres nuageuses océan. _(Câblage presets/URL : `GraphicEngine.js`, `settingsStore.js`, `main.js`.)_

---

## 3. Détails Techniques Clés

### 3.1 Atlas panoramique 360° & dilatation RGB sans halo

Pré-calculé hors runtime (build-time) en une commande sans argument via `task clouds:build` ([scripts/build_cloud_pano.py](../../scripts/build_cloud_pano.py)) :

- **Sources brutes versionnées (build-time, exclues de `dist/`)** : 6 cumulus HD dans [assets-src/clouds/](../../assets-src/clouds) (`2.5 Mo`) — garantissent une régénération bit-à-bit _from scratch_ à tout moment.
- **Sorties runtime versionnées (déployées dans `dist/assets/clouds/`)** : `sky-clouds-pano.webp` (`2048×512`, `190 Ko`) et `sky-clouds-pano-lite.webp` (`1024×256`, `76 Ko`).

![Anatomie réelle de l'atlas sky-clouds-pano.webp : bandes 0/1 et zoom dilatation RGB 6 passes](/images/clouds/atlas-anatomy-360.webp)

- **Détourage chromatique** : extrait la densité alpha douce en retirant la dominante bleue résiduelle des bords.
- **Recadrage serré (`getbbox()`)** : élimine les lignes transparentes en base (supprime la bande vide observée au-dessus du pont en Secteur 2).
- **Ancrage horizon bas (`lvFar = (y + 0.015) / 0.41`)** : fait plonger les bases nuageuses derrière falaises, îlots et mesas dans la brume d'horizon.
- **Wrap 360° + dilatation RGB 6 passes** : propage la couleur des bords dans les texels `alpha = 0` pour empêcher tout liseré gris/bleu dans les mipmaps GPU.

### 3.2 Anti-couture `±π` par `textureGrad` & anisotropie

Sur la sphère céleste, `atan2(dx, -dz)` saute de `1.0 → 0.0` à `±π` : un `texture()` standard voit `|dFdx| ≈ 1.0` et bascule sur le mipmap `1×1` (couture verticale). Dans `sampleCloudPanoBand` ([src/graphics/cloudSky.js](../../src/graphics/cloudSky.js)), on choisit la dérivée écran minimale entre `uRaw` et sa version déphasée d'un demi-tour `fract(uRaw + 0.5)`, complétée par un filtrage anisotrope dynamique (`1×` / `2×` / `4×`) :

![Comparaison texture() avec couture ±π vs textureGrad() à dérivée minimale et filtrage anisotrope](/images/clouds/seam-texturegrad-25d.svg)

```glsl
float duA = dFdx(uRaw), duB = dFdx(fract(uRaw + 0.5));
float dudx = abs(duA) < abs(duB) ? duA : duB;
float dvA = dFdy(uRaw), dvB = dFdy(fract(uRaw + 0.5));
float dudy = abs(dvA) < abs(dvB) ? dvA : dvB;
return textureGrad(uCloudPano, vec2(fract(uRaw), v), vec2(dudx, dFdx(v)), vec2(dudy, dFdy(v)));
```

### 3.3 Empilement optique, grading solaire & couplage Océan

![Empilement optique 2.5D : parallaxe 3 strates, grading biomes, Beer-Lambert Soleil HDR et ombres océan](/images/clouds/cloud-layers-lighting-25d.svg)

- **Parallaxe 3 strates** : **Bande 0** (mur horizon `y ∈ [-0.015, 0.395]`, `1.0×`), **Bande 1** (cumulus médians `+0.37` azimut, `2.5×`), et **plafond Cirrus** (`dir.y > 0.14`, 2-taps `HIGH` / 3-taps `ULTRA`).
- **Grading solaire & Biomes (`gradeCloudPanoRgb`)** : teinte l'atlas selon `SUN_DIR` et le secteur (`S1` Océan, `S2` Canyon, `S3` Amazonie) avec liséré argenté (_silver lining_, boosté `1.28×` en `ULTRA`).
- **Atténuation Soleil HDR** : l'opacité combinée atténue exponentiellement (Beer-Lambert) le disque solaire avant post-traitement, préservant la régulation bloom ([Soleil HDR](./soleil-hdr-et-optique-atmospherique.md)).
- **Ombres nuageuses Océan** : `OCEAN_CLOUD_SHADOW_FRAG_PARS` projette des ombres analytiques mouvantes (`~80–130 m`, base `OCEAN_CLOUD_SHADOW_SPEC.defaultStrength = 0.36`, atténuées globalement avec les ombres solides sur l'eau et les creux de houle via le curseur unifié **`WATER SHADOWS`** `0%–100%`, défaut **`60%`**, dans **`F3 → GRAPHICS → ADVANCED`**) en phase sur `oceanMat` (`BALANCED`/`HIGH`/`ULTRA`, `+0` texture), inspectables en direct via **`?cloudDebug=2`** (`task play:clouds`) et auditées A/B via **`task probe:cloud-shadows`** / **`task probe:cloud-shadows:adb`** :

|                      Rendu PBR live (ombres nuages visibles sur S1 Océan)                      |                      Vue Debug `?cloudDebug=2` (masque ombres + contour pénombre)                       |
| :--------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------: |
| ![Ombres de nuages en temps réel sur S1 Océan](/images/clouds/s1-ocean-cloud-shadows-pbr.webp) | ![Vue Debug cloudDebug=2 masque ombres nuages océan](/images/clouds/s1-ocean-cloud-shadows-debug2.webp) |

---

## 4. Budgets par Preset & Vues Debug (`?cloudMode=` · `?cloudDebug=`)

| Presets                      |     Mode SSOT      | Atlas WebP chargé                                 |   VRAM    | Aniso | Couches & effets actifs                                                                                          |
| :--------------------------- | :----------------: | :------------------------------------------------ | :-------: | :---: | :--------------------------------------------------------------------------------------------------------------- |
| **`MOBILE` · `PERFORMANCE`** | `1` (`PANO_LITE`)  | `sky-clouds-pano-lite.webp` (`1024×256`, `76 Ko`) | `1.33 Mo` | `1×`  | Bandes 0 + 1 (`2.5×`), sans cirrus, sans ombres eau                                                              |
| **`BALANCED` · `HIGH`**      | `2` (`PANO_HIGH`)  | `sky-clouds-pano.webp` (`2048×512`, `190 Ko`)     | `5.33 Mo` | `2×`  | Bandes 0 + 1 + cirrus 2-taps (`> 1.5`) + ombres eau (`0.36 × WATER SHADOWS`)                                     |
| **`ULTRA`**                  | `3` (`PANO_ULTRA`) | `sky-clouds-pano.webp` (`2048×512`, `190 Ko`)     | `5.33 Mo` | `4×`  | Bandes 0 + 1 + **cirrus fin 3-taps (`> 2.5`)** + **silver lining `1.28×`** + ombres eau (`0.36 × WATER SHADOWS`) |

> **Garde `TBDR_MOBILE`** : `resolveCloudBudget()` plafonne automatiquement le premier boot mobile sur `PANO_LITE` (`1.33 Mo`, aniso `1×`) tant que le joueur ne bascule pas explicitement vers `HIGH` / `ULTRA`.

### Vues Debug temps réel (`?cloudDebug=1|2|3` · coût `0` hors debug)

| `?cloudDebug=1` · Bandes `B0` cyan / `B1` or / `Cirrus` violet _(pointillé vert `±π` · blanc plafond `B0 y=0.41`)_ |           `?cloudDebug=3` · Split A/B live (`Legacy 2D` gauche \| `Pano 2.5D` + ombres droite)           |
| :----------------------------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------------: |
|    ![Vue Debug cloudDebug=1 bandes B0 B1 Cirrus et couture pi](/images/clouds/s1-cloud-debug1-bands-seam.webp)     | ![Vue Debug cloudDebug=3 Split A/B Legacy 2D vs Pano 2.5D](/images/clouds/s1-cloud-debug3-split-ab.webp) |

_(La vue **`?cloudDebug=2`** — masque ombres nuages sur l'océan + contour pénombre — est illustrée en §3.3 ci-dessus.)_

### Vérification express (CLI, URL & UI)

|                     En jeu · `F3 → SYSTEM` (`CLOUD DEBUG VIEW`)                      | Bac à sable · [Labo 3D Biomes](../labo/biomes-et-shaders.md) (`Legacy 2D` · `Pano 2.5D` · `Ultra 4×`) |
| :----------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------: |
| ![Menu F3 SYSTEM Cloud Debug View en jeu](/images/clouds/f3-system-cloud-debug.webp) |     ![Labo 3D Biomes sélecteur Nuages 360° temps réel](/images/clouds/labo3d-biomes-clouds.webp)      |

- **CLI Taskfile** : `task play:clouds MODE=1|2|3` _(défaut `MODE=2`, ouvre directement `?cloudDebug=`)_.
- **Paramètres URL** : `?cloudMode=0|1|2|3` _(force `Legacy 2D` / `LITE` / `HIGH` / `ULTRA`)_ · `?cloudDebug=1|2|3` _(alias `sky` / `shadows` / `split`)_.
- **Inspection console** (`window.__IRON_BASTION__.getCloudStats()`) :

```json
{
  "mode": 2,
  "label": "Sky Panorama 2.5D",
  "panoUrl": "assets/clouds/sky-clouds-pano.webp",
  "panoReady": true,
  "anisotropy": 2,
  "vramEstimateBytes": 5592405,
  "oceanShadowStrength": 0.36,
  "debugMode": 2
}
```

---

## 5. Benchmarks Empiriques (Desktop Vulkan, Redmi 120 Hz & VRAM)

![Synthèse benchmarks empiriques : Desktop Vulkan GPU Burst, Redmi Note 13 Pro+ 5G 120 Hz et gouvernance VRAM](/images/clouds/cloud-benchmarks-ab.svg)

### 5.1 A/B Isolé (`Legacy 2D v2` vs `Pano 2.5D`)

| Plateforme & Preset                       | Métrique            |  Sens optimal   |    `Legacy 2D v2` (`0`)     |      `Pano 2.5D` (`1/2/3`)       |           Delta           | Verdict                                               |
| :---------------------------------------- | :------------------ | :-------------: | :-------------------------: | :------------------------------: | :-----------------------: | :---------------------------------------------------- |
| **Desktop Vulkan · S1 `MOBILE`**          | FPS / GPU Burst     |    `↑` / `↓`    |     `60.0` / `4.62 ms`      |      `60.0` / **`2.12 ms`**      |  `0.0` / **`-2.50 ms`**   | **Progression (+)**                                   |
| **Desktop Vulkan · S1 `HIGH` (`2×`)**     | GPU Burst           |       `↓`       |          `6.76 ms`          |          **`2.88 ms`**           |      **`-3.88 ms`**       | **Progression (+)**                                   |
| **Desktop Vulkan · S1 `ULTRA` (`4×`)**    | `1% Low` / Burst    |    `↑` / `↓`    |     `46.5` / `15.86 ms`     |      **`58.5` / `1.93 ms`**      | **`+12.0` / `-13.93 ms`** | **Progression (+)**                                   |
| **Redmi 120 Hz · S1 `MOBILE` (`1×`)**     | FPS / `1%L` / Burst | `↑` / `↑` / `↓` | `92.7` / `23.5` / `3.42 ms` | **`109.7` / `48.8` / `2.42 ms`** | **`+17.0` / `-1.00 ms`**  | **Progression (+)**                                   |
| **Redmi 120 Hz · S1/S2/S3 `HIGH` (`2×`)** | FPS (`p50` S1)      |       `↑`       |    `87.3 / 83.7 / 69.1`     | `84.6 / 79.9 / 66.2` (`-0.4 ms`) |       `-2.7..-3.8`        | **Légère baisse (-)** _(+aniso 2× + cirrus + ombres)_ |
| **Redmi 120 Hz · S2/S3 `ULTRA` (`4×`)**   | FPS / Burst S3      |    `↑` / `↓`    |  `41.1 / 34.3` (`5.88 ms`)  |    `40.7 / 34.7` (`5.82 ms`)     |      `-0.4` / `+0.4`      | **Neutre (=)**                                        |

### 5.2 Matrice complète Redmi `5×6` (`2026-12-08T14-45`) & Gouvernance GPU/VRAM

Run complet archivé `2026-12-08T14-45-57-553Z` sur **Redmi Note 13 Pro+ 5G (`ARM Mali-G610 MC4`, Brave `120 Hz`, ombres océan `0.56` + `?cloudDebug=`)** comparé à la référence `2026-11-30` (historique interactif complet : [Benchmarks Multi-Plateformes](../reference/benchmarks-mobiles.md)) :

| Indicateur (`6` stages moy.)                      | Sens optimal |  Référence (`2026-11-30`)  |   Actuel (`2026-12-08T14-45`)   |        Delta         | Verdict                                  |
| :------------------------------------------------ | :----------: | :------------------------: | :-----------------------------: | :------------------: | :--------------------------------------- |
| **`MOBILE` / `PERFORMANCE`** (FPS)                |     `↑`      |     `114.2` / `104.0`      |      `112.3` / **`104.6`**      |   `-1.9` / `+0.6`    | **Neutre (=)** _(`1%L` `59.9` / `+1.7`)_ |
| **`BALANCED` / `HIGH`** _(ombres `0.56` ON)_      |     `↑`      |      `98.5` / `78.1`       |       `94.3` / **`79.1`**       | `-4.2` / **`+1.0`**  | **Neutre (=)** _(`1%L` `41.8` / `+1.0`)_ |
| **`ULTRA`** _(ombres `0.56` + cirrus 3-taps)_     |     `↑`      |   `43.1` (`1%L` `15.3`)    |  **`57.3`** (`1%L` **`25.2`**)  | **`+14.2` / `+9.9`** | **Progression (+)**                      |
| **Trace `mainThreadTimelineMs/s`** (`2.50 s` iso) |     `↓`      |       `1262.9 ms/s`        |        **`1012.7 ms/s`**        |    **`-19.8 %`**     | **Progression (+)**                      |
| **Invariants GPU** (DC / RTs / Progs / GL Err)    |     `↓`      |          Baseline          |  **`+0` / `+0` / `+0` / `0`**   |         `0`          | **Neutre (=) · PASS**                    |
| **Audit VRAM (`audit_vram.mjs`)**                 |     `↓`      | Plafonds `42/55/72/130 Mo` | `28.8 / 41.6 / 53.2 / 126.9 Mo` |     Sous plafond     | **Neutre (=) · PASS**                    |
