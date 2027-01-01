# ADR-0027 — Clipmap Toroïdal GPU pour le Terrain Sector 04 (`1× → 5×`)

- **Statut** : Accepté (**Issue `#341` — Phases 0 à 4 livrées et vérifiées sur Desktop Vulkan `1920×1080` & Redmi Note 13 Pro+ 5G `Brave 120 Hz`**)
- **Date** : 2027-01-01
- **Portée** : `s4TerrainClipmap.js`, `s4TerrainQuadtree.js`, `s4IslandStage.js`, `s4IslandDemoLevel.js`, `replayWiring.js`, `s4FoliageQuadtree.js`, `s4FoliageAssets.js`, `s4BeachAssets.js`, `scripts/test_s4_webgl2_glsl.mjs`, `scripts/perf_s4_walkthrough.mjs`, `tests/s4_terrain_quadtree.test.mjs`

---

## 1. Contexte Empirique (Phase 0 — Baseline Vulkan `1920×1080`)

Le terrain volcanique Sector 04 (`s4TerrainQuadtree.js`) repose aujourd'hui à l'échelle canonique `1×` (`2800×2400 m`) sur une heightmap statique `1024²` (`~2.74 m/texel`). Dès que l'île est agrandie vers `5×` (`14000×12000 m`, surface `25×`), une texture unique `1024²` se dilate à `~13.68 m/texel`, détruisant les micro-crêtes basaltiques, les ravines et la précision du Contact AO autour du corridor joueur.

Les mesures empiriques Phase 0 à **`1920×1080` Vulkan** (Desktop) fixent l'enveloppe budgétaire de référence avant toute modification runtime :

| Passe / Métrique                        |     Mesure Phase 0 | Unité / Contexte                         |
| :-------------------------------------- | -----------------: | :--------------------------------------- |
| `gpu.scene` (canonique)                 |          `6.20 ms` | Frame scène complète `1920×1080` Vulkan  |
| `gpu.grade` (canonique)                 |          `1.51 ms` | Post-FX / color grading                  |
| `VRAM` totale scène                     |        `114.52 MB` | Baseline avant clipmap (`1×`)            |
| Terrain `Plage` / `Cirque` (sub-stage)  | `2.592 / 2.149 ms` | Coût terrain seul selon point de vue     |
| Végétation `Plage` (sub-stage)          |          `3.421 ms` | Palmiers + broussailles + herbe côtière  |
| Océan `Horizon` (sub-stage)             |          `3.460 ms` | Océan S1-ISO + réflexions planaires      |

**Contrainte cible (`#341`)** : conserver une résolution effective **`≤ 3.0 m/texel`** en champ proche à `5×`, avec un surcoût VRAM borné (`≤ 13 MB` Desktop, `≤ 3.25 MB` Mobile), des mises à jour incrémentales **zero-GC** (`≤ 16 KiB` par déplacement diagonal de `1` texel sur Ring 0), et une parité **`1×` strictement inchangée** (`enabled: false`, `0 B` VRAM).

---

## 2. Architecture Retenue : Clipmap Toroïdal GPU (3 Slices `DataArrayTexture`)

```mermaid
flowchart LR
  Macro["HeightGrid Float32 Macro (1024²)"] --> SSOT["createS4ClipmapHeightSampler (CPU SSOT 0 ULP)"]
  Noise["Micro-Détail C2 Quintic (Math.imul, 0 trig)"] --> SSOT
  Mask["IslandMask.a + Grille AO (32 m)"] --> Ring0["Slice 0 : Ring 0 Near (2.93 m/texel)"]
  SSOT --> Ring0
  SSOT --> Ring1["Slice 1 : Ring 1 Mid (5.86 m/texel)"]
  SSOT --> Ring2["Slice 2 : Macro Statique (Île entière)"]
  Ring0 --> Tex["3 × DataArrayTexture (Height R16F, Normal RG8, AO R8)"]
  Ring1 --> Tex
  Ring2 --> Tex
```

### 2.1 Configuration & Budgets VRAM (`resolveS4ClipmapSpec`)

| Paramètre             | `1×` (canonique) | `5×` Desktop (`HIGH`/`ULTRA`) | `5×` Mobile (`TBDR_MOBILE` / `MOBILE`) |
| :-------------------- | ---------------: | ----------------------------: | -------------------------------------: |
| `enabled`             |          `false` |                        `true` |                                 `true` |
| `ringSize` × `slices` |  `—` (`0` alloc) |                  `1024² × 3`  |                           `512² × 3`   |
| `l0TexelM` (Ring 0)   |     `2.737 m`    |   **`2.9296875 m`** (`≤ 3 m`) |            **`2.9296875 m`** (`≤ 3 m`) |
| `l1TexelM` (Ring 1)   |     `2.737 m`    |                   `5.859375 m`|                            `5.859375 m`|
| Couverture Ring 0     |   `2800 × 2400`  |          `3000 m` (r=`1.5 km`)|                   `1500 m` (r=`750 m`) |
| `frustumBiasRatio`    |            `0.0` |                         `0.0` |                                 `0.35` |
| `heightTex` (`R16F`)  |            `0 B` |                     `6.00 MB` |                              `1.50 MB` |
| `normalTex` (`RG8`)   |            `0 B` |                     `6.00 MB` |                              `1.50 MB` |
| `aoTex` (`R8`, S0)    |            `0 B` |                     `1.00 MB` |                              `0.25 MB` |
| **VRAM Totale**       |        **`0 B`** | **`13.00 MB`** (`+11.35 %`)   |                          **`3.25 MB`** |

### 2.2 Adressage Toroïdal Modulo Global & Bandes en L

- Chaque texel monde entier `(wxIdx, wzIdx)` est adressé via `posMod(wxIdx, N)` et `posMod(wzIdx, N)`, aligné sur `THREE.RepeatWrapping` : un point fixe du terrain conserve en permanence la même adresse texel dans le ring.
- À chaque `update(camLocalX, camLocalZ, renderer, fwdX, fwdZ)`, seules les colonnes `|dx|` et lignes `|dz|` nouvellement découvertes sont réévaluées dans des buffers scratch préalloués (`stripCap = 64`, zero-GC), découpées en au plus **2 sous-rectangles contigus par axe**, et téléversées via `gl.texSubImage3D` avec `UNPACK_ALIGNMENT = 1` (sauvegardé et restauré).
- Les décalages `|dx| >= 64` ou `|dz| >= 64` basculent proprement vers un remplissage complet de slice (`fullRefills++`).
- Transition inter-anneaux cible : `S4_CLIPMAP_BLEND_START = 0.85` → `S4_CLIPMAP_BLEND_END = 0.98`.

### 2.3 Contrat CPU SSOT (`0 ULP` Cross-Device)

- `evalS4MicroDetailHeight` utilise exclusivement un hachage entier `Math.imul` et un bruit de valeur quintique `C²` (`t³(t(6t−15)+10)`), **zéro trigonométrie** (`sin`/`cos`/`pow`).
- **Rivage exact** : rampe `smoothstep(1.2, 12.0, baseElev)` garantissant `0.0 m` de déplacement sous `1.2 m` d'altitude (aucune dérive de trait de côte ni de réflexion océan S1-ISO).
- **Atténuation Nyquist** : `3` octaves (`56 m`, `26 m`, `12 m`), chacune atténuée par `smoothstep(2.5 × nyquistTexelM, 4.0 × nyquistTexelM, wavelength)` afin d'éviter tout aliasing et de garantir l'accord Ring 0 / Ring 1 dans `[0.85, 0.98]`.
- À `detailAmp === 0` (`1×`), `createS4ClipmapHeightSampler().sampleHeight(x, z)` reproduit `createHeightSampler` à l'identique.
- `evalHeightAndNormal(x, z, nyquistTexelM, out)` évalue la hauteur et la normale par différences finies `Float32` centrées (`step = max(1.2, nyquistTexelM * 0.5)`) sans allocation.

---

## 3. Arbitrage & Tradeoffs (Clipmap Toroïdal vs Virtual Heightmap LRU)

| Critère                              | Clipmap Toroïdal GPU (Retenu)                        | Virtual Heightmap + Cache de Pages LRU |
| :----------------------------------- | :--------------------------------------------------- | :------------------------------------- |
| **Gains concrets**                   | Adressage `O(1)` sans indirection (`1` lookup UV), `0` page-fault stall, upload incrémental minuscule (`~10 KiB` pour shift `1` texel Ring 0), complexité shader minimale. | Couverture adaptative ultra-large (`> 50 km`) si des zones très éparses nécessitent du détail simultané. |
| **Coût / Compromis accepté**         | Mémoire fixe continue autour de la caméra (`13 MB` Desktop / `3.25 MB` Mobile) et recalcul complet en cas de téléportation (`|dx| ≥ 64`). | Texture d'indirection supplémentaire, latence de streaming/éviction LRU, risque de pops/holes lors des flybys rapides et code de maintenance nettement plus lourd. |
| **Compatibilité TBDR / Vulkan**      | Native WebGL2 (`DataArrayTexture` + `texSubImage3D` + `RepeatWrapping`), `0` shader branch complexe. | Pression ALU/bandwidth accrue (double lookup page-table + atlas + bordures). |

Pour un corridor aérien rapide (Arwing) à l'échelle `1× → 5×` (`14×12 km`), le **Clipmap Toroïdal GPU** offre un meilleur ratio **qualité visuelle / déterminisme `0 ULP` / simplicité d'intégration**.

---

## 4. Garde-Fous & Validation Empirique (Phases 3–4)

- `computeS4HeightTexelSpacingM(bounds, heightGridSize, maxDepth, clipmapSpec)` expose `clipmapEnabled`, `effectiveTexelX` et `effectiveTexelZ` (rétrocompatible).
- Vérifications unitaires (`tests/s4_terrain_quadtree.test.mjs`, `43/43` verts) : parité bit-à-bit des bandes en L toroïdales (shift `+3, -2`, wrap `+N+7`, téléport `+5000`), sauvegarde/restauration GL (`TEXTURE_BINDING_2D_ARRAY`, `UNPACK_ALIGNMENT=1`, `UNPACK_FLIP_Y_WEBGL=false`), Contact AO `32 m`, parité `estimateTextureBytes`, garde de capacité `copyCellsToMesh` et invariants GLSL 300 es (`highp sampler2DArray`, blend `[0.85, 0.98]`, préservation exacte `s4-reunion-island-v12-lambert` à `1×`).
- **Preuve visuelle tri-part `1×` (`16` frames `1920×1080` Vulkan, `uTime=0`)** : `MAE = 0.0000`, `PSNR = 114.06 dB`, `% Δ > 0 = 0.0000%`, `maxChannelDiff = 1`, `L2 = 0.0000` (`glError = 0`).
- **Benchmarks A/B & `5×` (`14×12 km`, `texel = 2.93 m`, `glError = 0`)** :

| Plateforme / Scénario | FPS moy / p50 (`↑`) | `gpu.scene` / `grade` (`↓`) | VRAM auditée complète (`↓`) | Verdict |
| :--- | ---: | ---: | ---: | :--- |
| **Desktop `1920×1080` Vulkan — ABBA `1×` vs `main @ v0.59.0`** | `123.7 / 115.3` | `6.09 / 1.51 ms` (`Δ +0.01 ms`, `drift 0%`) | `127.61 MB` (`≤ 130 MB`) | **Neutre (`=`)** |
| **Desktop `1920×1080` Vulkan — `5×` (`14×12 km`, `1024²×3`)** | `118.2–128.6 / 100.9` | `7.27 / 1.49 ms` (`Terrain Plage 2.13 / Cirque 1.77 ms`) | `128.36 MB` (`+0.75 MB` net `≤ 130 MB`) | **Progression (`+`)** |
| **Redmi Note 13 Pro+ 5G (`Brave`, `--quadtree 0`) — `5× HIGH`** | `106.7 / 59.6` | `—` (timer ext absente Mali) | `58.3 MB` (`≤ 64 MB`) | **Progression (`+`)** |
| **Redmi Note 13 Pro+ 5G (`Brave`, `--quadtree 0`) — `5× MOBILE`** | `61.2 / 59.6` | `—` (timer ext absente Mali) | `40.3 MB` (`≤ 42 MB`) | **Progression (`+`)** |

| Vue `5×` (`?demo=s4-island&s4Scale=5`, `14 × 12 km`, `2.93 m/texel`, `0` couture) | Capture WebP |
| :--- | :---: |
| **Baie volcanique & Océan S1-ISO (`s = 640 m`)** | ![Secteur 04 5x baie volcanique et océan S1-ISO](/images/s4/s4_5x_clipmap_bay.webp) |
| **Cirque & massif du Piton (`s = 5260 m`)** | ![Secteur 04 5x cirque volcanique et crêtes clipmap](/images/s4/s4_5x_clipmap_cirque.webp) |
