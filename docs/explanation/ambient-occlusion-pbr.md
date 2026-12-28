# Ambient Occlusion Hybride PBR (3 Couches)

Architecture de l'**Ambient Occlusion (AO)** d'**Iron Bastion** : une approche hybride **3 couches (L1 ORMH + L2 Vertex AO + L3 Contact AO)** conçue pour renforcer le volume, les cavités de blindage et l'ancrage au sol/eau de toutes les entités 3D **sans passe post-process SSAO/GTAO**, afin de préserver `110–120 FPS` sur GPU mobile TBDR (`Mali-G610 MC4`). Elle se combine directement avec les [Ombres Statiques Périodiques (0 DC/frame)](./static-shadows.md) qui modulent l'éclairage direct du soleil.

> [!TIP]
> **Inspecter en direct dans le Labo 3D** : ouvrez [Inspecteur 3D (29 modèles)](../labo/inspecteur-arwing-et-modeles.md) (ou [Matériaux, Textures & Éclairage Décors](../reference/materiaux-textures-decors.md) pour isoler les cartes GPU par décor S1–S3) et cliquez sur **`Carte AO (Debug)`** ou basculez **`Full (PBR) / AO Off`** sur l'Arwing, les 9 classes ennemies, les 3 boss et tous les décors.
>
> **Inspecter en jeu local** : lancez `task play` puis ouvrez le tiroir **`F3`** (_Ambient Occlusion_, _AO Intensity_, _AO Debug View_), ou lancez directement **`task play:ao`** (`index.html?aoDebug=1`).

---

## 1. Architecture Globale & Pipeline Shader

```mermaid
flowchart LR
  subgraph BOOT["Boot unique (~42 ms CPU · 111 Ko VRAM)"]
    HF["HeightFields procéduraux<br/>8 matériaux (256×256)"] --> L1["L1 · aoTextures.js<br/>Horizon AO 2-ring → Pack ORMH RGBA8<br/>R=AO · G=Rough · B=Mask · A=Height"]
    MESH["Géométries 3D loftées<br/>Arwing · 9 ennemis · 3 boss · décors"] --> L2["L2 · aoBaker.js<br/>Disques Bunnell (MAX=48) + Ciel + groundY=0<br/>Attribut aAoOcc Uint8 (1 - ao)"]
  end

  subgraph FRAG["Fragment Shader PBR (#include aomap_fragment)"]
    L1 -- "aoMap (channel=0, 0 uv2)" --> COMB["ao = mix(1, aoMap.r, uAoMapStrength)<br/>× mix(1, 1 - aAoOcc, uVertAoIntensity)"]
    L2 -- "vAoOcc (1 octet/sommet)" --> COMB
    COMB --> IDIFF["indirectDiffuse *= evalMultiBounceAo(ao, diffuseColor)<br/>ATVI-TR-19-01 Eq. 33 (RGB 3 rebonds)"]
    COMB --> ISPEC["indirectSpecular *= computeSpecularOcclusion(NoV, ao, rough) × _indirectSpecShadowOcc"]
    COMB --> DDIFF["directDiffuse *= mix(1, ao, 0.34)<br/>(micro-shadowing cavités, 0 impact bloom HDR)"]
    COMB -. "uAoDebug > 0.5" .-> DBG["Sortie Debug Grayscale pur"]
  end

  subgraph WORLD["Monde & Ligne d'Eau (1 draw call)"]
    L3["L3 · contactAo.js<br/>1 InstancedMesh zéro-GC (44 slots)<br/>exp(-alt / H) Arwing · Ennemis (0 sous-marin · Boss via BossShadowMap)"] --> SCENE["Scène 3D finale"]
    WL["waterShaders.js<br/>Waterline AO interne colliers"] --> SCENE
    IDIFF --> SCENE
    ISPEC --> SCENE
    DDIFF --> SCENE
  end
```

### Pourquoi une AO Hybride 3 couches plutôt que SSAO / GTAO ?

| Critère                                | SSAO / GTAO (Screen-Space)                               | AO Hybride 3 Couches (Iron Bastion)                                  |
| :------------------------------------- | :------------------------------------------------------- | :------------------------------------------------------------------- |
| **Passes GPU plein écran**             | `2–3` passes (Depth prepass + Raymarch + Bilateral Blur) | **`0` passe plein écran** (intégré au forward pass)                  |
| **Bande passante TBDR (Mali-G610)**    | Très lourde (lectures depth/normal + store tile)         | **Nulle** (1 seul fetch `ORMH` partagé avec `roughnessMap` et `POM`) |
| **Stabilité temporelle en vol rapide** | Halos de désocclusion & scintillement (`72–126 u/s`)     | **100 % stable**, zéro ghosting, zéro halo                           |
| **Empreinte mémoire (PSS Android)**    | `+20..40 Mo` (render targets + buffers)                  | **`-39.7 Mo` PSS** grâce au compactage `ORMH` (`R/G/B/A` unifié)     |
| **Coût GPU réel (Redmi 120 Hz)**       | `-25 % à -45 %` FPS sur mobile                           | **`+0.48 %`** `gpuTotalMs`, `110–120 FPS` conservés en `MOBILE`      |

### Multi-Bounce AO chromatique RGB (Activision ATVI-TR-19-01, Eq. 33 vs Eq. 12)

Le multi-bounce par canal RGB (`ρ = material.diffuseColor`) est appliqué exclusivement à `reflectedLight.indirectDiffuse` dans `src/graphics/materials.js`, préservant le scalaire `ambientOcclusion` pour `uAoDebug > 0.5`, `directDiffuse`, et l'occlusion spéculaire (`+0` shader `93/95`, `+0 KB` VRAM, `0 ULP` IBR2).

#### Comparaison des approches (Eq. 12 analytique vs Eq. 33 cubique MC)

| Critère                                          | Eq. 12 (§4.2 Neumann analytique `A / (1 - ρ(1 - A))`) | Eq. 33 (App. B cubique MC 3 rebonds — Retenue) |
| :----------------------------------------------- | :---------------------------------------------------- | :--------------------------------------------- |
| **Monotonie stricte en `A ∈ [0,1]`**             | Échec (`899` échecs à `ρ=1`, collapse à `1.0`)        | **Validée (`0` échec, `d/dA ≥ +0.0788`)**      |
| **Haut albedo (`ρ=0.92, A=0.14`, radôme SBX-1)** | `0.670` (sur-éclaircissement / lavage creux)          | **`0.382` (profondeur préservée)**             |
| **Coût GPU Mali-G610**                           | `3× rcp` (SFU)                                        | **Horner FMA pur (`0` division)**              |

#### Mesures WebGL2 Vulkan (zones occluses `A < 0.5`)

- S1 SBX-1 radôme (`deepOccLum`) : `55.08` → Eq.12 `61.36` | **Eq.33 `60.90`** (`chroma 9.79 → 10.82`, `0 %` clipping).
- S1 Corridor (`occLum` / `brightOccLum`) : `53.81 / 133.67` → Eq.12 `59.28 / 147.09` | **Eq.33 `58.51 / 144.35`** (`0 %` clipping).
- S2 Red Canyon (`occLum` / `chroma`) : `70.42 / 37.39` → Eq.12 `80.08 / 40.33` | **Eq.33 `78.06 / 39.60`** (`+10.8 %` lum, teinte terracotta chaude).
- S3 Amazon Jungle (`occLum` / `chroma`) : `40.79 / 29.06` → Eq.12 `42.08 / 30.28` | **Eq.33 `42.08 / 30.32`** (`+4.3 %` chroma émeraude).
- Temps GPU Desktop Vulkan (`5` scènes) : `~0.5 ms` sur les 3 variantes (écart dans le bruit de mesure Vulkan ; le microbench CPU JS `10M` ops mesure la parité arithmétique, non le coût ALU fragment GPU).
- **Matrice mobile réelle Redmi Note 13 Pro+ 5G (`Mali-G610 MC4`, `com.brave.browser` 120 Hz, `30` cellules `task perf:matrix`, `4b58e93` vs `3d9dae6`)** : moyenne globale **`79.89 → 80.05 FPS` (`+0.20 %`, neutre)** — `MOBILE 97.23 → 99.03 FPS`, `PERFORMANCE 101.10 → 104.50 FPS`, `BALANCED 80.83 → 78.70 FPS`, `HIGH 71.98 → 69.80 FPS`, **`ULTRA 48.32 → 48.22 FPS` (`-0.2 %`, zéro régression fragment)**. Les `~5` FMA Horner d'Eq. 33 sont absorbés dans la latence mémoire/texture du Mali-G610.

#### Interaction avec la GI précalculée (`IBGI` v2, `uGiParams.y = 0.78`)

Les captures A/B ci-dessus ont été mesurées avec la **GI de production active** (`giMode = 2`, `2` rebonds, `uGiParams.y = 0.78`). L'architecture sépare deux échelles physiques :

- **`IBGI` v2 (`5×4×32` probes)** modélise l'irradiance incidente **macro-scène** (`~10–15 m`/voxel : océan, ciel, parois canyon) sans résolution dans les creux sub-métriques.
- **`evalMultiBounceAo(A_local, ρ)`** modélise l'inter-réflexion locale **micro/méso-cavité** (`0.05–2 m` : radôme SBX-1, emplantures Arwing, strates rocheuses) selon la factorisation PBR standard `L_indirect ≈ E_gi × ρ × f_mb(A_local, ρ)` (`ATVI-TR-19-01` §4.2).
- **Vérification empirique `GI OFF (0b)` vs `GI ON (2b, mix = 0.78)` avec Eq. 33** : S1 SBX-1 `occLum 127.56 → 128.02` (`deepLum 47.64 → 56.99`, `0 %` clipping) ; S2 Canyon `occLum 75.04 → 77.61` (`deepLum 66.05 → 68.39`, `0 %` clipping). Aucun sur-éclaircissement ni double comptage destructeur aux réglages actuels ; si un futur réglage montait fortement `uGiParams.y` / `uGiParams.x`, un atténuateur `mix(vec3(A), evalMultiBounceAo(A, ρ), ...)` resterait trivial à ajouter.

> [!NOTE]
> **Hors-scope explicite** : `XeGTAO` screen-space (coût TBDR/passes plein écran incompatible `120 Hz` mobile), LUT 4D BC4 (VRAM additionnelle), et ZH-SH9 (hors budget SH/probe) restent explicitement hors-scope.

### Bent Normals Offline (`IBBN` v1) & GTSO Analytique (`ATVI-TR-19-01` App. C Eq. 34–35)

Dans la continuité du baker pur-Rust (`tools/ib-ao-baker`, jalon `R4` · `BAKE_PIPELINE_VERSION = 6`), chaque sommet (`64 734` sommets sur `28` entités) reçoit une **Bent Normal** en espace objet local via raytracing hémisphérique BVH (`64` rayons pondérés par transmittance `1 - occ` incluant `ground_plane`) et déterminisme strict (`jobs=1 == jobs=8` bit-exact, bake total `2.75 s`).

#### Arbitrage Stockage & Format (`IBBN` v1 vs Atlas / `Int8×2`)

| Option                                     | Empreinte disque (`assets/ao/`) | Empreinte VRAM (`geo`/`tex`) | Précision / Qualité                                              | Verdict   |
| :----------------------------------------- | :------------------------------ | :--------------------------- | :--------------------------------------------------------------- | :-------- |
| **Atlas `RGBA8` (11 atlas)**               | Explosion WebP RGBA8            | `+2.06 MB` pic S3            | Artefacts filtrage mipmaps aux coutures octaédriques `\|x\|+\|y\|=1` | Rejeté    |
| **Attribut vertex `Int8×2` (`2 B/v`)**     | `126.4 KB` raw                  | `+0.12 MB` total             | Pas `~0.9°` (risque banding spéculaire `roughness ≤ 0.15`, non aligné 4 o) | Rejeté    |
| **Attribut vertex `Int16×2` (`SNorm16×2`, `IBBN` v1)** | **`254.0 KB` raw (`147.5 KB` `.br`)** | **`+0.25 MB` total (`+252 KB`)** | **Précision `0.0035°`, aligné 4 o WebGL2, `0` banding, `+0` WebGLProgram** | **Retenu** |

- **Sentinel WebGL2 `(0, 0)`** : `encodeOctahedralI16` pousse `(0, 0) → (1, 0)` (`0.0017°`), préservant `(0, 0)` comme sentinelle d'attribut non lié pour les géométries dynamiques non bakées (repli automatique sur `objectNormal`).
- **Routage GI & GTSO analytique (`ATVI-TR-19-01` App. C Eq. 34–35)** :
  - `evalPrecomputedGi(vStaticShadowPos, vBentNormW)` reçoit la bent normal monde dans les deux chemins `USE_GI_VERTEX` et `USE_GI_FRAG` (`src/graphics/aoLightingShader.js`).
  - `evalGtsoSpecularOcclusion(nDotV, bentDotR, ao, roughness)` remplace Lagarde `[Ld14]` sur `reflectedLight.indirectSpecular` (`θ_v = acos(sqrt(1 - A))`, lobe GGX `u = 0.01`, `0 KB` LUT, `ao=0 → 0`, `ao=1 → 1`, monotonie stricte validée en JS pur), tout en conservant `*_indirectSpecShadowOcc` et la vue scalaire `uAoDebug`.
  - **Coût GPU/VRAM mesuré** : `+0` WebGLProgram (`89` `HIGH` / `75` `MOBILE`, `dup = 0`, `unkeyed = 0`), `+0.25 MB` géométrie VRAM totale (`+65 KB` Arwing, `+31 KB` S1, `+47 KB` S2, `+106 KB` S3), `0 ULP` sur replays `IBR2`.
  - **Benchmarks A/B GPU/FPS (Desktop `1920×1080` Vulkan + Redmi Note 13 Pro+ 5G `com.brave.browser` `120 Hz`)** :
    - **Desktop `1920×1080` Vulkan `HIGH` (ABBA 4 legs, 6 stages)** : `60.14 → 60.12 FPS` (`1% Low 57.0 → 59.5`), `gpu.scene` (`EXT_disjoint_timer_query_webgl2`) `6.41 → 6.60 ms` (`+0.20 ms` / `+3.0 %`, coût ALU GTSO maîtrisé).
    - **Redmi Note 13 Pro+ 5G Mali-G610 `120 Hz` (matrice canonique 30 cellules, `ThermalStatus 0→0`)** : global **`76.32 FPS`** (`MOBILE 101.9`, `PERFORMANCE 95.3`, `BALANCED 73.0`, `HIGH 66.3`, `ULTRA 45.1 FPS`) ; A/B appairé 9 cellules en régime frais (`MOBILE/HIGH/ULTRA` × `S1..S3`) neutre (`89.5/60.5/32.1 → 94.9/61.3/40.9 FPS`).
  - **Optimisation ALU GTSO & purge CPU staging (`#284`, Epic `#281`)** : `evalGtsoSpecularOcclusion` remplace les `3× acos + 1× atan + 2× cos` matériels par des approximations polynomiales/rationnelles (`_gtsoAcosP`/`_gtsoAtanP`, identités exactes `cos(θ_v) = √(1-A)` et `cos(θ_r) = inversesqrt(1+x²)`, early-out `ao ≥ 1.0`, erreur max `<= 0.17/255` incl. zone `(0.95, 1.0)` sur 470k points, `0` sampler, `0 B` VRAM) — gains confirmés en **4-leg ABBA** sur Mali-G610 S3 (`BALANCED +6.9 %` FPS / `+11.1 %` 1% Low ; `HIGH +8.1 %` FPS à `+14.8 %` pixels DRS = `+24.1 %` débit pixel, `+57.5 %` 1% Low ; Desktop Vulkan `HIGH` `gpu.scene -4.6 % à -13.5 %`). Parallèlement, `attachCpuReleaseOnUpload()` libère les `Uint8Array` CPU des atlas R8 après upload GL et les caches `IBUV`/`IBBN` + promesses `window.__*_PROMISE__` sont purgés post-hydratation S1–S3 (`BALANCED` S3 Heap `35.8 → 23.85 MB`, `-33.4 %`).
  - **Gate Phase 2 Baked AO « GLOBAL »** : l'architecture `ADR-0019` (`28 → 11` atlas sectoriels + swap VRAM inter-secteurs) maintient déjà la VRAM dans le budget et Mali-G610 sature côté ALU/pixels (non sur les binds texture AO) ; aucun packing multi-secteurs global supplémentaire n'est activé sans feu vert explicite.

---

## 2. Cartes Procédurales ORMH & Contact AO (Inspecteur Live)

Les 8 familles de matériaux embarquent leur **AO micro-surface** dans le canal **`R`** d'une unique `DataTexture` `RGBA8` **ORMH** (`R = AO`, `G = Roughness`, `B = Mask`, `A = Height` pour le Relief POM `6+1`). Three.js r170 lisant `aoMap` sur `channel = 0` (`uv`), **aucune duplication `uv2`** n'est nécessaire et les trois maps partagent **une seule ligne de cache GPU**.

Basculez entre les canaux ci-dessous pour visualiser les cartes réelles générées au boot par [src/graphics/aoTextures.js](../../src/graphics/aoTextures.js) et [src/graphics/textures.js](../../src/graphics/textures.js) :

<AoMapsGallery />

---

## 3. Comparaisons Visuelles WebGL2 (`AO Off` vs `AO Full` vs `AO Debug`)

Toutes les captures ci-dessous sont issues de la sonde formelle WebGL2 `task probe:ao` ([scripts/probe_ao.mjs](../../scripts/probe_ao.mjs), servie via `./scripts/serve.sh` sans cache).

### 3.1 Arwing MK-IV — Creux de voilure, jonctions G-Diffusers & lignes de panneaux

|              AO Off (`aoMode = 0`)              |            AO Full (`aoMode = 2`, PBR)            |            Carte AO Debug (`?aoDebug=1`)            |
| :---------------------------------------------: | :-----------------------------------------------: | :-------------------------------------------------: |
| ![Arwing AO Off](/images/ao/arwing-ao-off.webp) | ![Arwing AO Full](/images/ao/arwing-ao-full.webp) | ![Arwing AO Debug](/images/ao/arwing-ao-debug.webp) |

### 3.2 Secteur 01 — Corridor Offshore, Plateformes & Contact AO sur Océan

|                   AO Off (`aoMode = 0`)                   |                 AO Full (`aoMode = 2`, PBR)                 |                 Carte AO Debug (`?aoDebug=1`)                 |
| :-------------------------------------------------------: | :---------------------------------------------------------: | :-----------------------------------------------------------: |
| ![Corridor S1 AO Off](/images/ao/s1-corridor-ao-off.webp) | ![Corridor S1 AO Full](/images/ao/s1-corridor-ao-full.webp) | ![Corridor S1 AO Debug](/images/ao/s1-corridor-ao-debug.webp) |

### 3.3 Bosses Multi-Phases — _Canyon Goliath_ (S2) & _Mecha-Boa_ articulé (S3)

|                Boss S2 _Canyon Goliath_ — AO Full                |                      Boss S2 — Carte AO Debug                      |
| :--------------------------------------------------------------: | :----------------------------------------------------------------: |
| ![Canyon Goliath AO Full](/images/ao/boss2-goliath-ao-full.webp) | ![Canyon Goliath AO Debug](/images/ao/boss2-goliath-ao-debug.webp) |

| Boss S3 _Mecha-Boa_ (ombre directionnelle `uBossShadowMap`, 0 blob Contact AO) — AO Full |                 Boss S3 — Carte AO Debug                  |
| :--------------------------------------------------------------------------------------: | :-------------------------------------------------------: |
|                 ![Mecha-Boa AO Full](/images/ao/boss3-boa-ao-full.webp)                  | ![Mecha-Boa AO Debug](/images/ao/boss3-boa-ao-debug.webp) |

---

## 4. Détail Technique des 3 Couches & Invariants

### Couche L1 — Micro-Surface ORMH ([src/graphics/aoTextures.js](../../src/graphics/aoTextures.js))

- **`computeHeightFieldAO(height, size, opts)`** : échantillonne 2 anneaux de 8 rayons (16 taps périodiques) sur le `heightField` procédural. Pour chaque voisin plus élevé que le texel courant (`dh > 0`), l'angle d'horizon contribue à l'occlusion cavité.
- **`packOrmhTexture(ao, rough, height, size)`** : emballe `R = AO`, `G = Roughness`, `B = 255`, `A = Height` en `RGBA8` (`LinearSRGBColorSpace`, `channel = 0`).
- **Actif même en `MOBILE` (`pomMode = 0`)** : lorsque le Parallax Relief `6+1` est coupé sur mobile, `aoMap` continue de souligner rivets, joints de tôle, strates rocheuses et nervures de feuillage gratuitement.

### Couche L2 — Macro-Géométrie Vertex AO ([src/graphics/aoBaker.js](../../src/graphics/aoBaker.js))

- **Disques d'angle solide de Bunnell (2005)** : chaque sous-mesh contribue jusqu'à `MAX_OCCLUDERS = 48` disques stockés dans un buffer `Float32Array` contigu L1-cache (`7` floats/disque : centre, normale, rayon²).
- **Gradient ciel + ancrage eau (`groundY = 0`)** : combine l'auto-occlusion structurelle entre pièces (ailes/fuselage, tourelles/pont, arches/piliers), l'orientation hémisphérique `n.y` et l'assombrissement de base au niveau de la ligne de flottaison pour les décors ancrés.
- **Invariant anti-mesh-noir (`aAoOcc = 1 - ao`)** : WebGL2 initialise tout attribut vertex non lié à `(0, 0, 0, 1)`. En stockant l'occlusion inversée `occ = 1 - ao` dans un `Uint8BufferAttribute(occ, 1, true)` (`1 octet / sommet`), un mesh non baké reçoit automatiquement `occ = 0 → ao = 1.0` (100 % éclairé, zéro régression visuelle).
- **Couplage PBR ([src/graphics/materials.js](../../src/graphics/materials.js))** :
  - `reflectedLight.indirectDiffuse *= ao`
  - `reflectedLight.indirectSpecular *= computeSpecularOcclusion(NdotV, ao, roughness) * _indirectSpecShadowOcc` (approximation de Lagarde anti-reflets brillants dans les creux + occlusion spéculaire d'ombre statique `_directSunVis` / `SPECULAR_OCCLUSION_SPEC`)
  - `reflectedLight.directDiffuse *= mix(1.0, ao, 0.34)` (micro-shadowing cavités lisible en plein soleil, sans toucher à `totalEmissiveRadiance` ni au Bloom HDR).

### Couche L3 — Contact AO Monde & Waterline ([src/graphics/contactAo.js](../../src/graphics/contactAo.js))

- **1 seul `InstancedMesh` zéro-GC (`44` slots)** : utilise `contactAoMap` (`64×64` radial doux) avec atténuation exponentielle selon l'altitude `exp(-alt / H)` et projection stricte sur le plan d'eau via le contrat unifié [src/core/altitudeContract.js](../../src/core/altitudeContract.js) (`renderFloorY` interpolé `effAlpha` pour l'Arwing, `evalFloorYAtZ(entity.z)` par entité pour les ennemis — garantissant que les ennemis du bassin bas S3 projettent sur `y = 0 m` même avant la chute cascade).
- **Waterline Wetness spatiale (`uWaterAltProfile`)** : [src/graphics/aoLightingShader.js](../../src/graphics/aoLightingShader.js) et [src/graphics/surfaceFxShader.js](../../src/graphics/surfaceFxShader.js) évaluent l'altitude de la bande mouillée capillaire **per-pixel** le long de `Z`, supprimant le snap `7 m` sur les rives et ponts S3.
- **Périmètre strict & anti-double-ombre** : s'applique uniquement à l'**Arwing** et aux **9 classes ennemies** (`enemyPoolList`, **jamais** sur `debrisPool`). Les **3 boss** (`boss1_hull`, `boss2_hull`, `boss3_hull`) ont `castContactAo = false` : ils sont déjà ombrés par `uBossShadowMap` (`512²`) / `uStaticShadowMap` dès le preset `MOBILE`, évitant toute double-ombre floue.
- **Clipping sous-marin (`computeSubmergeFade`)** : pour l'Arwing et les ennemis en piqué ou en chute sous l'eau, l'opacité décroît linéairement entre `surfaceY + 0.2` et `surfaceY - 0.6` (`0` blob fantôme posé sur l'eau quand l'entité est immergée).
- **Waterline AO** : [src/graphics/waterShaders.js](../../src/graphics/waterShaders.js) ajoute un assombrissement interne sur le bord intérieur des colliers d'écume des rochers, plateformes et coques de boss.

### Invariant Géométrie & UV — Projection Métrique Boîte (`applyMetricBoxUvs`) & Ponts S2

L'AO micro-surface `L1` (`armorOrmh`, joints `2 px` + chanfrein/cavité `5 px` sur `256×256` répété `2×2`) et le Relief Mapping (`buildCotangentFrame`) exigent des coordonnées UV **non dégénérées et quasi-isotropes** sur les structures architecturales larges :

- **Piège historique sur les ponts S2 (`createCanyonBridge`)** : un tablier de `72 m × 7,2 m` lofté le long de `Z` avec `uScale = 1` projetait `33,84 m` sur `Δu = 0,125` (`0,53 m/texel`, anisotropie `37,6 : 1`), transformant la rainure centrale (`u = 0,5`, `px = 0..5`) en une bande sombre de `~2,7 m` sous le tablier. En parallèle, les caps avant/arrière d'`appendCreasedHull` émettaient un `v` constant (`0` / `1`), produisant `16` triangles UV dégénérés (bande floue verticale sur la poutre frontale) et l'absence de sommets près des piliers (`x = ±17,5`) empêchait `bakeGroupVertexAO` de baker l'AO de jonction (`vVertAo` plat à `0,745`).
- **Correction architecturale (`+0` draw call)** :
  1. **Caps planaires non dégénérés** dans [src/entities/loft.js](../../src/entities/loft.js) : `appendCreasedHull` projette les faces avant/arrière en `(x, y)` normalisé par l'envergure de la station (aire UV > 0 garantie sur toute coque loftée).
  2. **Projection boîte métrique 1:1 (`applyMetricBoxUvs`)** dans [src/entities/loft.js](../../src/entities/loft.js) : re-projette chaque triangle sur son plan cardinal dominant (`|n.y| → (x, z)`, `|n.z| → (x, y)`, `|n.x| → (z, y)`) à l'échelle `1.0 UV = tileMeters` (avec décalage `offset = 0.04` évitant l'alignement d'arêtes sur `px = 0`).
  3. **Tablier S2 lofté selon `X` + stations de jonction** dans [src/entities/canyonScenery.js](../../src/entities/canyonScenery.js) : `createCanyonBridge` découpe la portée `[-36..+36]` avec stations autour des piliers (`±17,5`), applique `applyMetricBoxUvs(deckGeo, 9.6, 0.04)` (dalles `1,2 m × 1,2 m`, anisotropie `≤ 1,5 : 1`) et élève `maxOccluders: 96` pour baker une véritable AO de jonction piliers/tablier (`vVertAo = 0,529` aux piliers vs `0,745` en travée libre).
- **Verrous unitaires** : [tests/loft.test.mjs](../../tests/loft.test.mjs) (aire UV non nulle sur tous les caps + `applyMetricBoxUvs`) et [tests/ao_pipeline.test.mjs](../../tests/ao_pipeline.test.mjs) (`degenerateUvTris === 0`, `maxAnisotropy <= 1.5`, gradient AO pilier > travée centrale).

| Invariant Pont S2 (`createCanyonBridge`)              |            Avant             |                  Après                  |
| :---------------------------------------------------- | :--------------------------: | :-------------------------------------: |
| Largeur bande sombre sous tablier (WebGL2 `AO Debug`) |    `66 px` (`-72,3` luma)    |    **`7 px`** (joints fins `1,2 m`)     |
| Triangles UV dégénérés / anisotropie max              |    `16` tris · `37,6 : 1`    |        **`0` tri · `≤ 1,5 : 1`**        |
| `vVertAo` jonction pilier vs travée centrale          |    `0,745 / 0,745` (plat)    |           **`0,529 / 0,745`**           |
| Coût runtime (`DC` / boot CPU / VRAM `aAoOcc`)        | `5 DC` · `0,67 ms` · `360 o` | **`5 DC` (`+0`) · `0,95 ms` · `888 o`** |

### Calibration `maxOccluders` (`aoBaker.js`) & Blend Progressif Anti-Pop-In (`R3.3`)

- **Calibration `maxOccluders` (Bunnell disc-occlusion)** dans [src/graphics/aoBaker.js](../../src/graphics/aoBaker.js) :
  - **`48`** _(défaut runtime)_ : budget rapide `< 1 ms` par assemblage pour les décors et ennemis standards (repli vertex AO avant hydratation ou sous-pièces dynamiques).
  - **`96`** : jonctions architecturales intermédiaires (`createCanyonBridge` piliers/tablier dans [src/entities/canyonScenery.js](../../src/entities/canyonScenery.js)).
  - **`512`** : assemblages héros S1 (`createOilRig` / `createRadarBastion` SBX-1 dans [src/entities/scenery.js](../../src/entities/scenery.js)) et inspecteur rayons interactif (`inspectGroupVertexAO`).
- **Blend continu anti-pop-in (`+0` shader, `0 ULP` IBR2)** : lors du commit asynchrone d'un atlas R8 par `bakedAoSectorManager.js`, `materials.js` remplace le saut binaire par `mix(vVertAo, texture2D(uBakedAoMap, vAoUv).r, uBakedAoWeight)` avec une rampe render-only de **`220 ms`** (`stepBlend(effRenderDt)` hors simulation physique ; snap instantané `1.0` sur `whenBakedAoReady()` / captures déterministes ; garde `validateBakedAoBindings` active dès `uBakedAoWeight > 0.0`). Le verrou GPU WebGL2 `readPixels` ([scripts/lib/gpu_ao_mip_probe.mjs](../../scripts/lib/gpu_ao_mip_probe.mjs)) prouve **`0,00 %`** de bleeding cross-quadrant (`180/180` samples exacts aux LODs `0/1/2/4/6`, `TEXTURE_IMMUTABLE_LEVELS = 3`) sur Desktop Vulkan et Redmi Note 13 Pro+ 5G Mali-G610.

---

## 5. Benchmarks Empiriques A/B (Laptop Vulkan + Redmi Note 13 Pro+ 5G)

### Coût de Boot & Mémoire Géométrique (`task probe:ao` + `task perf:boot`)

| Métrique                                                               |              Valeur mesurée               |
| :--------------------------------------------------------------------- | :---------------------------------------: |
| Assemblages bakés au boot (Arwing + 9 ennemis + 3 boss + décors S1–S3) | **`100` assemblages (`113 899` sommets)** |
| Temps total de bake CPU au boot                                        |               **`42.4 ms`**               |
| Mémoire GPU Vertex AO (`Uint8` 1 octet/sommet)                         |              **`111.2 Ko`**               |
| Textures GPU totales (`ORMH` unifié)                                   |    **`31` textures** (`TTI 1661.8 ms`)    |

### A/B Smartphone Cible : Redmi Note 13 Pro+ 5G (`120 Hz`, `task perf:matrix`)

Comparaison entre la baseline pré-AO (`0fe519c`) et le build AO 3 couches (`2026-11-23T22-54-55-614Z`) :

| Preset / Métrique                                   | Pré-AO (`0fe519c`) |     AO 3 Couches      |           Delta            |
| :-------------------------------------------------- | :----------------: | :-------------------: | :------------------------: |
| **`MOBILE`** (S1–S3 + 3 Boss)                       | `113.1–119.4 FPS`  | **`110.1–120.1 FPS`** |   Stable (`120 Hz` tenu)   |
| **`BALANCED`**                                      |  `97.3–118.2 FPS`  | **`90.2–119.0 FPS`**  |        Quasi neutre        |
| **`HIGH`**                                          |  `89.3–118.4 FPS`  | **`86.8–119.1 FPS`**  |        Quasi neutre        |
| **`ULTRA`** (Boss 3 trace `2500 ms`) — `gpuTotalMs` |    `13 044 ms`     |    **`13 107 ms`**    |       **`+0.48 %`**        |
| **Mémoire Process Android (`PSS`)**                 |     `299.2 Mo`     |    **`259.5 Mo`**     | **`-39.7 Mo` (`-13.3 %`)** |

---

## 6. Commandes d'Inspection & Débogage

| Action                                 | Commande / Raccourci                                            | Résultat                                                                                                |
| :------------------------------------- | :-------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| **Inspecter en Labo 3D (29 modèles)**  | [Labo : Inspecteur 3D](../labo/inspecteur-arwing-et-modeles.md) | Boutons **`Full (PBR) / Off / Carte AO (Debug)`**, slider `Intensité` et stats `aAoOcc` par modèle      |
| **Jouer et régler l'AO à la volée**    | `task play` puis touche **`F3`**                                | Contrôles _Ambient Occlusion_ (`Off / Baked / Full`), _AO Intensity_ (`0..1.5`) et _AO Debug View_      |
| **Lancer directement en vue Debug AO** | `task play:ao`                                                  | Ouvre le jeu avec `?aoDebug=1` (sortie AO en niveaux de gris purs sur toute la scène)                   |
| **Sonde automatisée + 18 captures**    | `task probe:ao`                                                 | Capture les triples `Off / Full / Debug` sur S1, S2, S3 et les 3 boss dans `/tmp/iron-bastion-ao-probe` |
