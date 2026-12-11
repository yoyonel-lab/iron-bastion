# ADR-0016 : Ciel & Nuages Panoramiques 2.5D Double-Couche Seamless 360° (`sky-dome-360-v3`)

- **Statut** : **Accepté**
- **Date** : 2026-12-06
- **Portée** : `src/core/cloudBudgets.js`, `src/graphics/cloudSky.js`, `src/graphics/environment.js`, `src/graphics/GraphicEngine.js`, `src/core/settings.js`, `src/app/loop.js`, `src/app/debugApi.js`, `src/main.js`, `assets-src/clouds/` (sources build-time), `assets/clouds/sky-clouds-pano.webp`, `assets/clouds/sky-clouds-pano-lite.webp`

---

## 1. Contexte & Problématique

Avant cette décision, le ciel d'**Iron Bastion** (`sky-dome-360-v2` dans `src/graphics/environment.js`) rendait deux nappes plates de bruit fBm procédural 2D dans `skyMat`. Ce rendu produisait un ciel plat, peu contrasté et des bandes horizontales diffuses, loin du volume atmosphérique et de la lisibilité chromatique des rail-shooters AAA modernes (ex. _Star Fox_ Switch 2, _Forza Horizon_, _Zelda: Tears of the Kingdom_).

Une étude préliminaire (_Rapport GLM — Ciel & Nuages Volumétriques_) avait proposé un raymarcher volumétrique hémisphérique 3D (texel 3D Worley/Perlin + 2 RenderTargets de reprojection temporelle). L'audit technique de cette proposition et l'évaluation des architectures AAA sur matériels contraints (Nintendo Switch / Switch 2, GPU mobiles TBDR `Mali-G610 MC4`, WebGL2 sans TAA global) ont mis en évidence des contraintes déterminantes propres à Iron Bastion :

1. **Absence de TAA global / motion vectors** : Iron Bastion utilise `FXAA 3.11` + `Specular AA` (`ADR-0005`) et `MSAA 4x` en `ULTRA`, sans passe TAA plein écran ni buffer de vélocité par pixel. Tout raymarching sous-échantillonné (jitter Bayer/IGN, 16–32 pas) expose immédiatement son bruit ou des artefacts de ghosting lors des tonneaux (_Barrel Roll_) et rotations rapides en Mode Photo.
2. **Partage multi-caméras de `skyMat`** : dans Iron Bastion, `skyMat` est rendu simultanément par **4 caméras** distinctes :
   - `mainCamera` (jeu + Mode Photo 360°),
   - `waterReflections` (caméra miroir planaire 1/4-res),
   - `shipReflections` (CubeCamera 6 faces pour les reflets métalliques de l'Arwing),
   - `PMREMGenerator` au boot (IBL `scene.environment`, qui doit rester **100 % invariant**).
     Un historique de reprojection en espace écran/caméra échoue ou corrompt les réflexions planaires et cubemaps multi-vues.
3. **Bugs structurels relevés dans l'étude GLM initiale** : l'audit des extraits GLSL/JS de référence a identifié 7 défauts bloquants (bruit `perlin3` 2D ignorant `Y`, hash `worley3` biaisé + aliasing `freq²`, dalle plane non bornée à l'horizon, intégration Beer-Lambert sans `dt` + double comptage scattering, reprojection `uViewPrev` inutilisée + clamp historique-contre-historique, boucle de feedback WebGL2 sur 2 RTs au lieu de 3, mot-clé HLSL `saturate()` invalide en GLSL3).
4. **Budget matériel strict (`task audit:gpu`)** : plafond `<= 95` programmes GLSL, `0` doublon, `0` leak, VRAM `MOBILE <= 42 MB`, `BALANCED <= 60 MB`, `HIGH <= 96 MB`, `ULTRA <= 160 MB` (rehaussés depuis `55/72/130 MB` pour accueillir les textures PBR photogrammétrie CC0 S1–S3 sans toucher au cap `MOBILE`), cible `120 Hz` fluide sur smartphone TBDR sans aucun popping ni vibration.

---

## 2. Étude Comparative AAA (Switch / Switch 2 & Mobile) et Prototypes Empiriques

### 2.1 Inspirations AAA & Switch / Switch 2

| Titre / Moteur de référence                                | Technique nuages / ciel                                                                                                                             | Enseignement clé pour Iron Bastion                                                                                                                                                              |
| :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **_Star Fox_ (Switch 2 — cibles visuelles S1/S2/S3)**      | Ciel céruléen vibrant + mur continu de cumulus photographiques/peints rétro-éclairés reposant derrière les falaises/îles + couche de dérive médiane | En rail-shooter à basse altitude (`y = 8..54 m`), le joueur **ne traverse jamais** les nuages : la beauté des silhouettes et la stabilité parfaite à `60–120 FPS` priment sur le raymarching 3D |
| **_Forza Horizon_ (Playground Games)**                     | Panoramas HDR photographiques 360° haute résolution + grading solaire dynamique & ombres projetées                                                  | Un atlas photographique 360° capturé/compilé offre un réalisme d'éclairage interne (multi-scattering, silver lining) inatteignable en 24 pas de bruit Worley                                    |
| **_Mario Kart 8 / World_ & _Zelda: BotW / TotK_ (Switch)** | Couches panoramiques 2.5D + nappes de parallaxe lointaines à très faible coût ALU/fillrate                                                          | Zéro overdraw, zéro tri alpha dynamique, zéro popping sur hardware mobile/Tegra                                                                                                                 |
| **_Ace Combat 7_ (`trueSKY`) / UE5 Volumetric Clouds**     | Raymarching volumétrique temporel amorti sur 16 frames + TAA/DLSS obligatoire                                                                       | Nécessaire **uniquement** quand le joueur vole _à travers_ les nuages en dogfight libre 6-DOF avec TAA/motion vectors dédiés                                                                    |

### 2.2 Quatre prototypes testés empiriquement (rejets documentés)

Quatre architectures ont été implémentées, rendues en WebGL2 réel et évaluées visuellement en vol avant convergence :

| Prototype                                                                  | Résultat empirique & cause d'abandon                                                                                                                                                  |
| :------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Raymarcher hémisphérique octaédrique** (`512×512` RT + Worley/Perlin) | **Rejeté** : texels flous/boueux à basse résolution, effet « crêpes empilées » à l'horizon, rayures IGN / blocs Bayer `8×8` visibles sans TAA global, coût RT + bandwidth TBDR        |
| **2. Billboards 6-way pré-bakés (nuages multi-ellipsoïdes)**               | **Rejeté** : silhouettes « champignons » artificielles issues d'ellipsoïdes empilés, popping au wrap `Z` du couloir et micro-vibrations lors des flips de tri alpha                   |
| **3. Billboards photo streaming + 3D POM**                                 | **Rejeté** : rotation caméra des quads générant encore de subtiles dérives/glissements ; anneau lointain fixe perçu comme « peint en 2D » lorsqu'il manque de couches parallaxe       |
| **4. Cumulus 3D opaques sculptés (maillages triangulés)**                  | **Rejeté** : sous le budget triangles mobile (`<= 25k` tris/stage), les sphères basses résolutions paraissent facettées/artificielles comparées à des volumes nuageux photographiques |

---

## 3. Décision Retenue

Adopter une architecture **Panoramique Photographique 2.5D Double-Couche Seamless 360°** directement évaluée dans le fragment shader du dôme céleste **`sky-dome-360-v3`** ([src/graphics/environment.js](../../src/graphics/environment.js) + [src/graphics/cloudSky.js](../../src/graphics/cloudSky.js)), pilotée par une source unique de budgets **[src/core/cloudBudgets.js](../../src/core/cloudBudgets.js)** :

1. **Atlas panoramiques 360° pré-composités sans halo (`assets/clouds/`)** :
   - **Full (`2048×512`, `189.9 Ko` WebP, `5.33 Mo` VRAM RGBA8 mipmappé)** : utilisé en `BALANCED` / `HIGH` / `ULTRA`.
   - **Lite (`1024×256`, `75.9 Ko` WebP, `1.33 Mo` VRAM RGBA8 mipmappé)** : utilisé en `MOBILE` / `PERFORMANCE` (et garde `TBDR_MOBILE`).
   - Pipeline build-time (pré-calculé hors runtime navigateur) versionné et reproductible en une commande (`task clouds:build` → `scripts/build_cloud_pano.py`, prérequis Python 3 + Pillow + `cwebp`) : détourage par différence chromatique + décontamination du bleu de ciel résiduel + recadrage serré (`getbbox()`) supprimant toute bande vide à la base (éliminant la coupure horizontale au-dessus du pont S2 Red Canyon) + composition cyclique 360° + **dilatation RGB périodique 6 passes** dans les pixels `alpha = 0` garantissant des mipmaps 100 % exempts de franges sombres ou bleutées. _(Provenance & reproductibilité : les 6 sources cumulus brutes `cloud_raw_01..06.jpg` — `2.5 Mo` — sont versionnées dans `assets-src/clouds/` hors du dossier runtime `assets/`, donc jamais copiées dans `dist/` par `build_prod.mjs`, tout en permettant de régénérer bit-à-bit les 2 WebP finaux *from scratch* après un simple `git clone`.)_
2. **Échantillonnage `textureGrad` anti-couture `±π` (`sampleCloudPanoBand`) & filtrage anisotrope** :
   - La coordonnée azimutale `uRaw = atan(dir.x, -dir.z) / 2π + 0.5 + drift` subit une discontinuité de `1.0` à la couture `±π` (et lors du wrap `fract`). Sans garde, les dérivées matérielles `dFdx/dFdy` sélectionnent le niveau mip maximal (`1×1`), créant une ligne verticale visible.
   - `sampleCloudPanoBand` sélectionne la **dérivée horizontale de moindre amplitude entre `uRaw` et sa version déphasée d'un demi-tour `fract(uRaw + 0.5)`** (`dudx = abs(dFdx(uRaw)) < abs(dFdx(fract(uRaw + 0.5))) ? dFdx(uRaw) : dFdx(fract(uRaw + 0.5))`, idem en `Y`) puis appelle `textureGrad(uCloudPano, vec2(u, v), vec2(dudx, dFdx(v)), vec2(dudy, dFdy(v)))` : **0 couture sur 360°**, y compris en Mode Photo et réflexions `CubeCamera`.
   - Filtrage anisotrope matériel calibré par palier (`anisotropy`: `1×` en `LITE`, `2×` en `HIGH`, `4×` en `ULTRA`, borné à `renderer.capabilities.getMaxAnisotropy()`) pour préserver la netteté du mur cumulus sous incidence rasante à l'horizon.
3. **Deux bandes 2.5D en parallaxe + voile cirrus zénithal** :
   - **Bande 0 (Mur cumulus lointain)** : ancrée bas sur l'horizon (`lvFar = (y + 0.015) / 0.41`) afin que les bases nuageuses reposent organiquement derrière les falaises, piliers et mesas S1/S2/S3, dérive lente.
   - **Bande 1 (Cumulus médians/hauts)** : décalage azimutal (`+0.37`) + vitesse de dérive `2.5×` supérieure, donnant une profondeur 2.5D continue sans aucun popping, sans wrap de géométrie et sans tri alpha.
   - **Plafond Cirrus (`evalHighCirrusCeiling`)** : voiles de haute altitude doux au-dessus de `dir.y > 0.14` (fondu `smoothstep(0.14, 0.42, dir.y)`, actif à partir de `uCloudMode > 1.5`), enrichis d'une **3e octave haute fréquence** en `ULTRA` (`uCloudMode > 2.5`).
4. **Éclairage solaire dynamique, palettes S1/S2/S3 & couplage Océan/Soleil** :
   - `gradeCloudPanoRgb` et le dégradé ciel `skyMat` sont calibrés en **espace linéaire véritable pour `AgX + sRGB OETF`** (préservant `42 %` du micro-contraste photo, ombres profondes ardoise/terracotta/azur, liséré argenté HG côté `SUN_DIR` boosté `1.28×` en `ULTRA` via `uCloudMode > 2.5`).
   - **Atténuation Beer-Lambert du disque solaire** : la densité cumulée des deux bandes atténue physiquement le disque HDR (`sky-dome-360-v3`) lorsqu'un cumulus passe devant le soleil.
   - **Ombres nuageuses analytiques ancrées 1:1 sur l'océan** (`OCEAN_CLOUD_SHADOW_FRAG_PARS`, `bindOceanCloudShadowUniforms`, `OCEAN_CLOUD_SHADOW_SPEC`) : projections ancrées en coordonnées monde (`p.y -= scrollZ`, suppression de tout glissement au boost/frein, dérive vent `1.8 m/s`, phases trigonométriques wrappées `mod(..., CLOUD_TWO_PI)` immunisées contre la dérive `fp16`/`fp32`, `uCloudShadowStrength = 0.36` modulé avec les ombres solides sur l'eau et les creux de houle par le multiplicateur unifié `uWaterShadowStrength` (`0%–100%`, défaut `60%` dans `F3 → GRAPHICS → ADVANCED → WATER SHADOWS`), découplées des planchers d'ombres solides `oceanSolidShadowCached` dans `environment.js`, `+0` RT, `+0` texture, actives en `BALANCED`/`HIGH`/`ULTRA`).
   - **Vues Debug temps réel (`?cloudDebug=1|2|3` · `task play:clouds` · `task play:water-shadows` · `F3 → SYSTEM`)** : coût nul hors debug (`1` bandes B0/B1/Cirrus + repères `fwidth()` pointillés `±π` et plafond `B0`, `2` masque ombres nuages océan + contour pénombre, `3` split-screen A/B `Legacy 2D | Pano 2.5D`, et `task play:water-shadows` en niveaux de gris `?shadowDebug=1` sur le replay campagne).
5. **Modes & Budgets SSOT (`src/core/cloudBudgets.js`)** :
   - `CLOUD_MODE.LEGACY_2D (0)` : repli procédural legacy (`?cloudMode=0` pour A/B strict).
   - `CLOUD_MODE.PANO_LITE (1)` : défaut `MOBILE` / `PERFORMANCE` (panorama `1024×256` `1.33 Mo` VRAM, Bandes 0 + 1, aniso `1×`, sans cirrus ni ombres océan).
   - `CLOUD_MODE.PANO_HIGH (2)` : défaut `BALANCED` / `HIGH` (panorama `2048×512` `5.33 Mo` VRAM, Bandes 0 + 1, cirrus 2-taps, ombres océan, aniso `2×`).
   - `CLOUD_MODE.PANO_ULTRA (3)` : défaut `ULTRA` (panorama `2048×512` `5.33 Mo` VRAM, Bandes 0 + 1, **cirrus fin 3-taps `uCloudMode > 2.5`**, **silver lining `1.28×`**, ombres océan, **aniso `4×`**).

---

## 4. Invariants Vérifiés

- **Invariance PMREM IBL & GI** : durant le bake `PMREMGenerator` au boot, `uCloudMode` reste forcé à `0.0` (comme `uSunDiscScale = 0.0`). Aucune perturbation de `scene.environment` ni du binaire `assets/gi/sectors.gi.bin`.
- **Multi-caméras `100 %` natif** : les réflexions planaires eau (`waterReflections.js`) et les réflexions cubemap de l'Arwing (`shipReflections.js`) bénéficient automatiquement du ciel 2.5D sans passe ni synchronisation supplémentaire.
- **Zéro surcharge géométrique & RenderTarget** : **`+0` draw call**, **`+0` triangle**, **`+0` RenderTarget**, **`+0` programme GLSL** (`sky-dome-360-v3` remplace `sky-dome-360-v2` in-place).
- **Dégradation propre & boot headless Node** : `createVolumetricCloudSystem` gère le chargement asynchrone WebP avec annulation de courses (_stale-load disposal_), fallback silencieux en erreur réseau ou environnement sans `Image`/`document`, et `dispose()` complet dans `GraphicEngine`.

---

## 5. Benchmarks Empiriques A/B & Audit VRAM

> [!IMPORTANT]
> **Couverture matérielle complète** : les mesures ci-dessous sont **empiriquement prouvées** à la fois sur **Desktop Vulkan (`1280×720`, 60 Hz)**, via `node ./scripts/audit_vram.mjs`, ET sur smartphone réel **Redmi Note 13 Pro+ 5G (`ARM Mali-G610 MC4`, `com.brave.browser` `120 Hz`, `0` erreur GL)** en A/B isolé nuages et en matrice complète `5×6` (`2026-12-08T12-38-45-820Z`).

### 5.1 A/B Rendu Temps Réel (`Legacy 2D v2` `?cloudMode=0` vs `Sky Panorama 2.5D` `?cloudMode=1/2/3`, Desktop Vulkan)

| Scène & Preset             | Métrique                    | Sens optimal | Avant (`Legacy 2D v2`) | Après (`Pano 2.5D`) |       Delta       | Verdict             |
| :------------------------- | :-------------------------- | :----------: | :--------------------: | :-----------------: | :---------------: | :------------------ |
| **S1 Corridor · `MOBILE`** | FPS moyen                   |     `↑`      |         `60.0`         |       `60.0`        |       `0.0`       | **Neutre (=)**      |
| **S1 Corridor · `MOBILE`** | `1% Low` FPS                |     `↑`      |         `58.5`         |       `58.5`        |       `0.0`       | **Neutre (=)**      |
| **S1 Corridor · `MOBILE`** | Render Burst CPU/GPU        |     `↓`      |       `4.62 ms`        |      `2.12 ms`      |    `-2.50 ms`     | **Progression (+)** |
| **S1 Corridor · `MOBILE`** | Draw Calls / Progs / GL Err |     `↓`      |   `62` / `62` / `0`    |  `62` / `62` / `0`  | `+0` / `+0` / `0` | **Neutre (=)**      |
| **S1 Corridor · `HIGH`**   | FPS / `1% Low`              |     `↑`      |    `60.0` / `58.1`     |   `60.0` / `58.5`   |  `0.0` / `+0.4`   | **Neutre (=)**      |
| **S1 Corridor · `HIGH`**   | Render Burst CPU/GPU        |     `↓`      |       `6.76 ms`        |      `3.49 ms`      |    `-3.27 ms`     | **Progression (+)** |
| **S1 Corridor · `HIGH`**   | Draw Calls / Progs / GL Err |     `↓`      |   `75` / `74` / `0`    |  `75` / `74` / `0`  | `+0` / `+0` / `0` | **Neutre (=)**      |
| **S1 Corridor · `ULTRA`**  | FPS / `1% Low`              |     `↑`      |    `60.0` / `46.5`     |   `60.0` / `58.5`   |  `0.0` / `+12.0`  | **Progression (+)** |
| **S1 Corridor · `ULTRA`**  | Render Burst CPU/GPU        |     `↓`      |       `15.86 ms`       |      `3.06 ms`      |    `-12.80 ms`    | **Progression (+)** |
| **S1 Corridor · `ULTRA`**  | Draw Calls / Progs / GL Err |     `↓`      |   `75` / `83` / `0`    |  `75` / `83` / `0`  | `+0` / `+0` / `0` | **Neutre (=)**      |
| **S3 Amazon · `MOBILE`**   | FPS / `1% Low`              |     `↑`      |    `60.0` / `58.8`     |   `60.0` / `58.5`   |  `0.0` / `-0.3`   | **Neutre (=)**      |
| **S3 Amazon · `MOBILE`**   | Render Burst CPU/GPU        |     `↓`      |       `3.11 ms`        |      `2.53 ms`      |    `-0.58 ms`     | **Progression (+)** |
| **S3 Amazon · `MOBILE`**   | Draw Calls / Progs / GL Err |     `↓`      |   `91` / `75` / `0`    |  `91` / `75` / `0`  | `+0` / `+0` / `0` | **Neutre (=)**      |
| **S3 Amazon · `HIGH`**     | FPS / `1% Low`              |     `↑`      |    `60.0` / `58.5`     |   `60.0` / `58.5`   |   `0.0` / `0.0`   | **Neutre (=)**      |
| **S3 Amazon · `HIGH`**     | Render Burst CPU/GPU        |     `↓`      |       `3.43 ms`        |      `3.38 ms`      |    `-0.05 ms`     | **Neutre (=)**      |
| **S3 Amazon · `HIGH`**     | Draw Calls / Progs / GL Err |     `↓`      |   `104` / `83` / `0`   | `104` / `83` / `0`  | `+0` / `+0` / `0` | **Neutre (=)**      |
| **S3 Amazon · `ULTRA`**    | FPS / `1% Low`              |     `↑`      |    `60.0` / `58.5`     |   `60.0` / `58.1`   |  `0.0` / `-0.4`   | **Neutre (=)**      |
| **S3 Amazon · `ULTRA`**    | Render Burst CPU/GPU        |     `↓`      |       `5.06 ms`        |      `3.02 ms`      |    `-2.04 ms`     | **Progression (+)** |
| **S3 Amazon · `ULTRA`**    | Draw Calls / Progs / GL Err |     `↓`      |   `104` / `83` / `0`   | `104` / `83` / `0`  | `+0` / `+0` / `0` | **Neutre (=)**      |

_Lecture technique_ : remplacer les 2 couches de bruit procédural fBm 5-octaves par 2 lectures de texture mipmappées (`textureGrad`) + 1 hash cirrus allège l'ALU fragment du ciel (réduction ou parité du `burstMs`) tout en préservant exactement `0` draw call, `0` programme GLSL et `0` RenderTarget additionnel.

### 5.2 Audit Officiel VRAM & 6 Stages (`node ./scripts/audit_vram.mjs`)

| Preset                              |     VRAM mesurée     |     Budget max     | Sens optimal |   Programmes   |     RTs      | Verdict                                |
| :---------------------------------- | :------------------: | :----------------: | :----------: | :------------: | :----------: | :------------------------------------- |
| **`MOBILE`** (`pano-lite 1024×256`) |      `28.79 MB`      |     `42.0 MB`      |     `↓`      | `64` (`<= 95`) |     `5`      | **Neutre (=) · PASS** (`+1.33 MB` tex) |
| **`BALANCED`** (`pano 2048×512`)    |      `41.60 MB`      |     `55.0 MB`      |     `↓`      | `71` (`<= 95`) |     `9`      | **Neutre (=) · PASS** (`+5.33 MB` tex) |
| **`HIGH`** (`pano 2048×512`)        |      `53.22 MB`      |     `72.0 MB`      |     `↓`      | `80` (`<= 95`) |     `20`     | **Neutre (=) · PASS** (`+5.33 MB` tex) |
| **`ULTRA`** (`pano 2048×512`)       |     `126.91 MB`      |     `130.0 MB`     |     `↓`      | `86` (`<= 95`) |     `20`     | **Neutre (=) · PASS** (`+5.33 MB` tex) |
| **6 Stages `S1..S3 Boss`**          | `0` dups · `0` leaks | `maxProgs 88 / 95` |     `↓`      |  `0` unkeyed   | `0` wastedKB | **Neutre (=) · 6/6 PASS**              |

### 5.3 Validation Terrain Redmi Note 13 Pro+ 5G (`ARM Mali-G610 MC4`, Brave `120 Hz`, `0` erreur GL)

**A/B isolé nuages (`LEGACY_2D (0)` vs `PANO 2.5D`, `27.2 → 27.6 °C`, VSync-free `gl.finish()` burst)** :

| Preset & Scène                           | Métrique            |      Sens       |        `Legacy 2D (0)`        |           `Pano 2.5D`            |              Delta              | Verdict                                                   |
| :--------------------------------------- | :------------------ | :-------------: | :---------------------------: | :------------------------------: | :-----------------------------: | :-------------------------------------------------------- |
| **`MOBILE` S1 (`588×264`, aniso `1×`)**  | FPS / `1%L` / Burst | `↑` / `↑` / `↓` |  `92.7` / `23.5` / `3.42 ms`  | **`109.7` / `48.8` / `2.42 ms`** |      `+17.0` / `-1.00 ms`       | **Progression (+)**                                       |
| **`MOBILE` S2 / S3**                     | FPS / Burst S3      |    `↑` / `↓`    | `116.9` / `115.6` (`3.03 ms`) |  `115.6` / `113.6` (`2.73 ms`)   |    `-1.3..-2.0` / `-0.30 ms`    | **Neutre (=)**                                            |
| **`HIGH` S1 / S2 / S3 (`aniso 2×`)**     | FPS / `p50`         |    `↑` / `↓`    |   `87.3` / `83.7` / `69.1`    |     `84.6` / `79.9` / `66.2`     | `-2.7..-3.8` (`p50 -0.4 ms` S1) | **Légère baisse (-)** _(+aniso 2× + cirrus + ombres eau)_ |
| **`ULTRA` S2 / S3 (`aniso 4×`, 3-taps)** | FPS / Burst S3      |    `↑` / `↓`    |  `41.1` / `34.3` (`5.88 ms`)  |   `40.7` / `34.7` (`5.82 ms`)    |         `-0.4` / `+0.4`         | **Neutre (=)**                                            |

**Matrice complète `5×6` (`task perf:matrix`, `2026-12-08T12-38-45-820Z` `11d2d52` vs baseline `2026-11-30T20-31-13-107Z` `b54cb33` — cumul Lot A/B/C + Three.js `0.187` + Pyro PBR + Reflets 360° + Nuages 2.5D, trace `2500 ms` identiques)** :

| Preset (`6` stages moy.) | Métrique                                   |      Sens       |      Avant (`b54cb33`)       |            Après (`11d2d52`)            |               Delta               | Verdict                                                                     |
| :----------------------- | :----------------------------------------- | :-------------: | :--------------------------: | :-------------------------------------: | :-------------------------------: | :-------------------------------------------------------------------------- |
| **`MOBILE`**             | FPS / `1%L` / Sim ms                       | `↑` / `↑` / `↓` | `114.5` / `60.0` / `0.71 ms` |      `107.8` / `47.4` / `0.53 ms`       |   `-6.7` / `-12.6` / `-0.18 ms`   | **Légère baisse (-)** _(pic B2 `88.3` à `37.3 °C`, S1/S2/B3 `113–116 FPS`)_ |
| **`PERFORMANCE`**        | FPS / `1%L`                                |       `↑`       |       `109.3` / `50.0`       |          `105.8` / **`53.2`**           |          `-3.5` / `+3.2`          | **Légère baisse (-)** FPS / **Progression (+)** `1%L`                       |
| **`BALANCED`**           | FPS / Sim ms                               |    `↑` / `↓`    |      `91.4` / `0.84 ms`      |       **`91.7`** / **`0.71 ms`**        |        `+0.3` / `-0.13 ms`        | **Neutre (=)**                                                              |
| **`HIGH`**               | FPS / `1%L` / Sim ms                       | `↑` / `↑` / `↓` | `78.6` / `31.9` / `1.17 ms`  | **`80.0`** / **`38.3`** / **`0.77 ms`** |   `+1.5` / `+6.4` / `-0.40 ms`    | **Progression (+)**                                                         |
| **`ULTRA`**              | FPS / `1%L` / Sim ms                       | `↑` / `↑` / `↓` | `44.7` / `17.4` / `2.20 ms`  | **`55.0`** / **`23.1`** / **`1.06 ms`** | **`+10.4`** / `+5.7` / `-1.14 ms` | **Progression (+)**                                                         |
| **Trace Chrome (`/s`)**  | `mainThreadTimelineMs/s` / `gpuRasterMs/s` |       `↓`       |    `1497.9` / `74.0 ms/s`    |     **`1047.0`** / **`15.1 ms/s`**      |       `-30.1 %` / `-79.6 %`       | **Progression (+)**                                                         |

---

## 6. Conséquences & Limites Connues

- **Positif** :
  - Qualité visuelle photographique d'inspiration _Star Fox_ Switch 2 avec palettes distinctes S1 Océan, S2 Red Canyon et S3 Amazonie.
  - Fluidité absolue : `0` popping, `0` vibration, `0` tri alpha, `0` couture à `±π`, réflexions eau & Arwing cohérentes sur 360°.
  - Poids réseau minime (`75.9 Ko` lite / `189.9 Ko` full WebP, servis avec cache HTTP `.htaccess` et copiés automatiquement dans `dist/assets/clouds/` par `build_prod.mjs`).
- **Compromis assumé** :
  - Les nuages sont projetés sur le dôme infini (parallaxe angulaire 2.5D entre deux bandes), donc le joueur ne peut pas traverser physiquement un nuage. Ce compromis est optimal pour les secteurs S1–S3 de rail-shooter à basse altitude. Si un futur Secteur 4 haute altitude / dogfight dans les nuages voit le jour, des volumes localisés ou un raymarcher couplé à un vrai TAA pourront compléter ce socle.
- **Suivi matériel & Pistes Lot 2** :
  - Validation mobile terrain **archivée** (`benchmarks/runs/2026-12-08T12-38-45-820Z_23090RA98G_iron-bastion-matrix-auto/`) sur **Redmi Note 13 Pro+ 5G (`com.brave.browser` `120 Hz`)**, avec vérification visuelle des nuages 2.5D dans les 6 faces du cubemap `shipReflections` (`?shipReflDebug=2`).
  - **Lot 2 (améliorations visuelles ultérieures)** : ré-auteuring de la Bande 1 (deck médian à cœurs cumulus opaques plus sculptés), rééquilibrage de densité azimutale sur 360° (pour le Mode Photo) et couplage direct des ombres océan par échantillonnage alpha du panorama projeté selon `SUN_DIR`.

---

## 7. Références

- Documentation d'architecture détaillée : [Ciel & Nuages Panoramiques 2.5D (Architecture & Audit AAA)](../explanation/ciel-et-nuages-panoramiques-2-5d.md)
- Couplage optique solaire & Beer-Lambert : [Soleil HDR & Optique Atmosphérique (AAA)](../explanation/soleil-hdr-et-optique-atmospherique.md)
- Pipeline WebGL2 global : [Boucle & Rendu WebGL2](../explanation/boucle-et-rendu-webgl2.md)
- Tests unitaires : `tests/cloud_sky.test.mjs`
