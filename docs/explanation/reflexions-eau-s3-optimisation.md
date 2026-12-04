# Optimisation des Réflexions Eau S3 — Proxys Low-Poly & Validation A/B

Cette étude documente le refactoring ciblé de la passe de **réflexions planaires eau** du **Secteur 3 (Amazonie)**, depuis le constat empirique initial jusqu'à la validation visuelle (`PSNR`) et matérielle (`EXT_disjoint_timer_query_webgl2`).

---

## 1. Motivations & Diagnostic Empirique

Lors du sharding `1:1` de la suite E2E WebGL2, le profilage par secteur a mis en évidence une asymétrie géométrique massive entre le Secteur 3 et les Secteurs 1–2 :

| Secteur | Batches décor (`shadowBatches`) | Triangles décor brut | Triangles passe réflexion `320×180` (avant) |
| :--- | :---: | :---: | :---: |
| **S1 — Océan** | `4` | `7 668` | `7 804` |
| **S2 — Red Canyon** | `7` | `7 232` | `~7 200` |
| **S3 — Amazonie** | `10` | **`112 034`** *(`15×` S1/S2)* | **`81 542`** *(`10.5×` S1)* |

### Pourquoi `81 542` triangles dans un RenderTarget `320×180` ?

1. [waterReflections.js](../../src/graphics/waterReflections.js) fusionnait auparavant **100 % de la géométrie brute** des `shadowBatches` (`src.templateGroup`) dans la scène de réflexion planaire.
2. En Secteur 3 ([jungleScenery.js](../../src/entities/jungleScenery.js)), chaque berge `createJungleBank` embarque **`42` frondes de palmiers *swept-airfoil*** (`~2 016` tris/berge) et `7` icosaèdres subdivisés (`detail=1`) — soit `2 712` tris × `24` berges internes + `2 296` tris × `12` berges externes = **`92 640` triangles** rien que pour les berges, plus `7 890` tris pour `createJungleIslet`.
3. Dans un buffer planaire **`320×180`** filtré par un flou capillaire `3`-taps sur une rivière tannin (clarté `0.22`), ces frondes individuelles sont **entièrement sub-pixel** tout en consommant **`9.2 %`** du budget GPU de toute la frame S3 (`0.373 ms / 4.044 ms` sur Intel Iris Xe Vulkan) et **`1.07 Mo`** de buffers géométriques.

---

## 2. Architecture du Refactoring

```mermaid
flowchart LR
  JS["jungleScenery.js<br/>createJungleBank / createJungleIslet"] -->|passe principale| MAIN["InstancedMesh LOD0/LOD1<br/>Géométrie complète (intouchée)"]
  JS -->|reflectionTemplateGroup| PROX["createJungleBankReflectionProxy (~240 tris)<br/>createJungleIsletReflectionProxy (~130 tris)"]
  PROX --> WR["waterReflections.js<br/>src.reflectionTemplateGroup || src.templateGroup"]
  WR --> RT["RT Planaire 320x180 / 256x144<br/>17 394 tris (-78.7 %)"]
```

- **Découplage générique ([src/graphics/waterReflections.js](../../src/graphics/waterReflections.js))** : `buildSectorRecord()` consomme `src.reflectionTemplateGroup || src.templateGroup` — zéro couplage spécifique au Secteur 3 dans le moteur de réflexion.
- **Proxys silhouette-matchés ([src/entities/jungleScenery.js](../../src/entities/jungleScenery.js))** :
  - `createJungleBankReflectionProxy(mats, variant, outerTerrain)` : conserve les coordonnées, échelles, troncs (cylindres `4–5` faces), canopées *Kapok* et buissons (`IcosahedronGeometry(..., 0)`) et remplace les `42` frondes *swept-airfoil* par des volumes de couronne `detail=0` de mêmes couleurs (`jungleCanopyDeepMat` / `MidMat` / `SunMat`) → **`~240` tris** au lieu de `2 712` (`-91 %`).
  - `createJungleIsletReflectionProxy(mats, variant)` : même silhouette îlot/tronc/couronne → **`~130` tris** au lieu de `1 578` (`-92 %`).
  - Les éléments héroïques au centre de la rivière (`createJungleArch`, `createRiversideCarbet`, `createRiverRaft`, `createFloodedSnags`, `Arwing`, `Mecha-Boa`) conservent leur géométrie de réflexion intacte.

---

## 3. Résultats Empiriques A/B (GPU Matériel & Qualité Visuelle)

Protocole : **5 rondes entrelacées `AB/BA` × 40 passes** (`200` passes/mode) dans la même session WebGL2 sur **Intel Iris Xe (Vulkan)** avec `EXT_disjoint_timer_query_webgl2` asynchrone (`rAF`) + barrière `gl.readPixels`, preset `HIGH` (`1280×720`, `RT 320×180`).

### A. Intel Iris Xe Vulkan (GPU Matériel)

| Métrique (médiane 5 rondes `AB/BA`) | Avant (`81 542` tris) | Après (`17 394` tris) | Gain mesuré |
| :--- | :---: | :---: | :---: |
| **Triangles passe réflexion S3** | `81 542` | **`17 394`** | **`-64 148` (`-78.7 %`, `4.7×`)** |
| **Draw calls passe réflexion S3** | `11` | `11` | `0` |
| **VRAM géométrie `reflectionScene`** | `1 072.7 KB` | **`461.8 KB`** | **`-610.9 KB` (`-57.0 %`)** |
| **Build lazy entrée S3 (`buildMs`)** | `102.8 ms` | **`24.6 ms`** | **`-78.2 ms` (`-76.1 %`, `4.2×`)** |
| **GPU passe réflexion isolée (`TimerQuery`)** | **`0.373 ms`** *(9.2 % frame)* | **`0.110 ms`** *(2.8 % frame)* | **`-0.263 ms` (`-70.5 %`, `3.4×`)** |
| **Fence sync passe réflexion (`readPixels`)** | `0.478 ms` | **`0.270 ms`** | **`-0.208 ms` (`-43.5 %`)** |
| **GPU frame S3 complète (`TimerQuery`)** | **`4.044 ms`** | **`3.875 ms`** | **`-0.169 ms` (`-4.2 %` toute la frame)** |
| **Fence sync frame S3 complète** | `6.440 ms` | **`6.180 ms`** | **`-0.260 ms` (`-4.0 %`)** |
| **Diff pixels Vol Beauty (`meanRGB` / `PSNR`)** | *référence* | **`0.70 / 255` · `38.64 dB`** | `0.73 %` > `15/255` |
| **Diff pixels Orbit Bas Beauty (`meanRGB` / `PSNR`)** | *référence* | **`0.54 / 255` · `37.54 dB`** | `1.10 %` > `15/255` |

### B. SwiftShader CPU (CI) & Périmètre Matériel

| Métrique (3 rondes `AB/BA`, `TimerQuery`) | Avant | Après | Delta |
| :--- | :---: | :---: | :---: |
| **Passe réflexion isolée SwiftShader** | `15.38 ms` | **`5.82 ms`** | **`-9.56 ms` (`-62.2 %`, `2.6×`)** |
| **Frame S3 complète SwiftShader** | `1 719.0 ms` | `1 766.5 ms` | *non-goulot (`0.9 % → 0.3 %` de la frame)* |

> [!NOTE]
> - **Hardware gap initial (Android)** : Redmi Note 13 Pro+ 5G (Mali-G610) non connecté lors de ce lot (`MOBILE` désactive de toute façon les réflexions planaires à `0 ms` ; le gain GPU/VRAM s'applique sur `BALANCED`, `HIGH` et `ULTRA`).
> - **Analyse CI SwiftShader & suite (Lots GPU 2–3)** : bien que la passe réflexion accélère de **`-62.2 %`** sous SwiftShader, la frame S3 complète restait dominée à `99.1 %` par la passe principale `1280×720` (`118.6k` tris) et la compilation paresseuse Wave 2 en arrière-plan. Les Lots GPU 2–3 ultérieurs (`0` doublon GLSL, palmes S3 `12` tris ramenant la passe principale à `58.8k` tris, cascade fusionnée `-10`/`-5` DC et épine Mecha-Boa `-64` DC) ont réduit le shard CI `5/7` SwiftShader de `39.1–43.3 s` à `~27 s` et la VRAM `MOBILE` Redmi à `12.72 MB`.

---

## 4. Validation Visuelle A/B (`AVANT` | `APRÈS` | `DIFF ×10`)

Cliquez sur n'importe quelle image pour ouvrir le **Lightbox `1:1`**.

### A. Vol Corridor S3 — Rendu Beauty (`HIGH`)
![Comparaison Vol Beauty S3 Avant vs Après](/images/water/s3-refl-ab-flight-beauty.webp)

### B. Vol Corridor S3 — Buffer Réflexion Brut (`?waterReflDebug=1`)
![Comparaison Vol Debug S3 Avant vs Après](/images/water/s3-refl-ab-flight-debug.webp)

### C. Photo Orbit Ras-de-l'Eau S3 — Rendu Beauty (`HIGH`)
![Comparaison Orbit Beauty S3 Avant vs Après](/images/water/s3-refl-ab-orbit-beauty.webp)

### D. Photo Orbit Ras-de-l'Eau S3 — Buffer Réflexion Brut (`?waterReflDebug=1`)
![Comparaison Orbit Debug S3 Avant vs Après](/images/water/s3-refl-ab-orbit-debug.webp)

---

## 5. Captures Pleine Résolution (`1280×720`)

| Vol Beauty — AVANT (`81 542` refl tris) | Vol Beauty — APRÈS (`17 394` refl tris) |
| :---: | :---: |
| ![Vol Beauty AVANT](/images/water/s3-refl-flight-before.webp) | ![Vol Beauty APRÈS](/images/water/s3-refl-flight-after.webp) |

| Orbit Ras-de-l'Eau — AVANT (`81 542` refl tris) | Orbit Ras-de-l'Eau — APRÈS (`17 394` refl tris) |
| :---: | :---: |
| ![Orbit Beauty AVANT](/images/water/s3-refl-orbit-before.webp) | ![Orbit Beauty APRÈS](/images/water/s3-refl-orbit-after.webp) |

---

## 6. Cadence Half-Rate Pilotée par Profil GPU (`R2`, `2026-12-04`)

En complément de la réduction géométrique (`81.5k → 17.4k` tris), `resolveWaterReflectionSpec(settings, gpuProfile)` ([waterReflections.js](../../src/graphics/waterReflections.js)) exploite désormais la politique `waterReflectionHalfRateNonUltra` définie dans [gpuProfile.js](../../src/core/gpuProfile.js) :

- **`TBDR_MOBILE` & `IGPU_DESKTOP` hors `ULTRA`** (`mode: 2`, preset `HIGH`) : cadence résolue à **`interval: 2`** (réutilisation directe de la mécanique half-rate existante du `mode: 1`, flou capillaire masquant le délai d'une frame).
- **`ULTRA` & `DGPU_DESKTOP`** : cadence conservée à **`interval: 1`** (full-rate).

| Plateforme (`HIGH`) | Métrique | Direction | Avant (`interval: 1`) | Après (`interval: 2`) | Delta | Verdict |
|---|---|---:|---:|---:|---:|---|
| **Intel Iris Xe Vulkan** (`S1/S2/S3/B3`) | `reflDc` (draws/frame) | `↓` | `10 / 13 / 14 / 7` | **`4.9 / 6.5 / 7.1 / 3.5`** | **`-50.0 %`** | **Progression (+)** |
| **Redmi Note 13 Pro+ 5G** (`S3 HIGH`) | `reflDc` / `reflMs` | `↓` | `14.0` / `0.80 ms` | **`7.0` / `0.42 ms`** | **`-50.0 %` / `-47.5 %`** | **Progression (+)** |
| **Redmi Note 13 Pro+ 5G** (`S2 Boss HIGH`) | `reflDc` / `reflMs` | `↓` | `9.0` / `0.55 ms` | **`4.52` / `0.28 ms`** | **`-49.8 %` / `-49.1 %`** | **Progression (+)** |
