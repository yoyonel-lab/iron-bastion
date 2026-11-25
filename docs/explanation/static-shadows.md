# Ombres Portées Statiques, Boss Low-Poly & Poisson Stratifié IGN (Shadow Mapping)

Architecture complète des **ombres portées** d'**Iron Bastion** :
1. **Passe profondeur statique autonome** ([src/graphics/staticShadows.js](../../src/graphics/staticShadows.js)) : **bake canonique périodique (`355 m`)** en Phase 1 et **bake one-shot arène** en Phase 2 (`0 DC / frame` en vol), couplé à la suppression totale du `renderer.shadowMap` natif par frame.
2. **Passe dynamique Boss low-poly (`1` DC / frame)** ([src/graphics/bossShadows.js](../../src/graphics/bossShadows.js)) : active uniquement en Phase 2 sur les boss mobiles **S2 *Canyon Goliath*** (`1` mesh fusionné, `180` tris) et **S3 *Mecha-Boa*** (`1` `InstancedMesh` de `17` segments, `544` tris au lieu de `92` DC / `7 060` tris), rendue dans une mini *DepthTexture* dédiée (`256²` ou `512² DEPTH16`, allouée à la demande, `0` coût en Phase 1 et sur Boss 1).
3. **Filtrage Stratified Vogel / Poisson Disk + rotation IGN par pixel** : brise 100 % des marches/bandes de texels en une pénombre douce (`1`-tap `MOBILE`/`PERFORMANCE`, `4`-taps `BALANCED`, `8`-taps `HIGH`/`ULTRA`).

> [!TIP]
> **Inspecter en direct dans le Labo 3D** : ouvrez [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md) et basculez **`Off / On (PCF) / Masque (Debug)`** pour voir les ombres des plateformes, ponts et arches balayer l'eau et l'Arwing en temps réel.
>
> **Inspecter en jeu local** : lancez `task play` puis ouvrez le tiroir **`F3`** (*Static Shadows*, *Shadow Strength*, *Shadow Debug View*), **`task play:shadows`** (`?shadowDebug=1`), ou ouvrez le **Shadow Inspector complet (`F6`)** via **`task play:shadow-debug`** (`?shadowInspector=1&noattract=1`).

---

## 1. Architecture Globale & Cycle de Bake

```mermaid
flowchart LR
  subgraph MERGE["Boot unique (src/graphics/staticShadows.js)"]
    LOD["Templates sceneryLod.js<br/>S1 (4) · S2 (7) · S3 (9)<br/>+ Boss1 Hull · S3 Backdrop"] --> PROXY["buildMergedShadowGeometry()<br/>1 BufferGeometry position-only / prototype<br/>(filtre foam/HDR/mist/transparent)"]
  end

  subgraph BAKE["Passe Profondeur Autonome (1x par secteur / événement)"]
    PROXY --> SCENE["corridorShadowScene<br/>overrideMaterial: depth-only<br/>+ polygonOffset (1.8 / 2.5)"]
    SCENE -- "Phase 1: 355m + ghosts -355m<br/>Phase 2: Arène statique" --> RT["WebGLRenderTarget DepthTexture<br/>MOBILE: 512x1024 DEPTH16 (1 Mo)<br/>BALANCED: 512x2048 DEPTH16 (2 Mo)<br/>HIGH/ULTRA: 1024x2048 DEPTH24 (8 Mo)"]
  end

  subgraph BOSS["Passe Dynamique Boss Low-Poly (Phase 2 S2/S3 uniquement · 1 DC)"]
    BPROXY["src/graphics/bossShadows.js<br/>S2 Goliath: 1 Mesh (180 tris)<br/>S3 Mecha-Boa: 1 InstancedMesh x17 (544 tris)"] --> BRT["Mini DepthTexture DEPTH16<br/>256x256 (128 Ko) ou 512x512 (512 Ko)<br/>Caméra ortho serrée + texel snap"]
  end

  subgraph RUNTIME["Rendu en vol (0 DC Phase 1 · +1 DC Boss S2/S3)"]
    RT -- "uStaticShadowMap (NearestFilter)" --> FRAG["evalStaticShadowFactor()<br/>Repli mod(z - deltaZ, 355m) + min(static, boss)<br/>Normal Offset + Slope Bias<br/>Stratified Vogel/Poisson + rotation IGN (1 / 4 / 8 taps)"]
    BRT -- "uBossShadowMap (early-out hors UV)" --> FRAG
    FRAG --> PBR["materials.js (Décors, Arwing, Ennemis, Boss)<br/>directDiffuse *= s · directSpecular *= s"]
    FRAG --> OCEAN["environment.js (oceanMat)<br/>direct*, GGX glint, riverTint S2, jungleSurface S3"]
    FRAG --> FOAM["waterShaders.js (colliers d'écume)<br/>mix(0.55, 1.0, s)"]
  end
```

### Pourquoi un Bake Canonique Périodique `355 m` plutôt que `renderer.shadowMap` ou Step-Update ?

| Critère | `renderer.shadowMap` natif (pré-lot) | Step-Update glissant (80–100 m) | Bake Canonique Périodique `355 m` (retenu) |
| :--- | :---: | :---: | :---: |
| **Draw calls / frame en vol** | `17` (Arwing) à `116` (`+99` Mecha-Boa) | `0` sur 98 % frames, 1 passe toutes les `0.8–1.4 s` | **`0` DC / frame** (1 bake par secteur) |
| **Décors ombrés** | `0` (Arwing/Boss uniquement, hors-champ à 11°) | 100 % décors | **100 % décors + Arwing + ennemis + boss** |
| **Risque micro-spike `1% Low`** | Constant chaque frame | Possible au recadrage | **Nul** (zéro bake en croisière ni combat boss) |
| **Densité texels (`1024×2048`)** | `8.8 cm` (arène `90×70 m` fixe) | `15–20 cm/texel` | **`9.6 × 15.9 cm/texel`** (couloir `355 m`), **`10.3 cm`** (arène) |
| **Shadow swimming** | Oui en mouvement | Mitigé par texel snapping | **Strictement nul** (caméra shadow fixe en vol) |

---

## 2. Comparaisons Visuelles WebGL2 (`Off` vs `On (PCF)` vs `Masque Debug`)

Toutes les captures ci-dessous proviennent de la sonde formelle WebGL2 `task probe:shadows` ([scripts/probe_static_shadows.mjs](../../scripts/probe_static_shadows.mjs), servie via `./scripts/serve.sh` sans cache).

### 2.1 Secteur 01 — Plateforme Offshore & Passage Arwing MK-IV

| Ombres Off | Ombres Statiques On (`PCF 4-taps`) | Masque Debug (`?shadowDebug=1`) |
| :---: | :---: | :---: |
| ![S1 Oil Rig Off](/images/shadows/s1-oilrig-off.webp) | ![S1 Oil Rig On](/images/shadows/s1-oilrig-on.webp) | ![S1 Oil Rig Debug](/images/shadows/s1-oilrig-debug.webp) |

### 2.2 Secteur 02 — Red Canyon (Pont & Falaises grès rouge)

| Ombres Off | Ombres Statiques On (`PCF 4-taps`) | Masque Debug (`?shadowDebug=1`) |
| :---: | :---: | :---: |
| ![S2 Canyon Off](/images/shadows/s2-canyon-off.webp) | ![S2 Canyon On](/images/shadows/s2-canyon-on.webp) | ![S2 Canyon Debug](/images/shadows/s2-canyon-debug.webp) |

### 2.3 Secteur 03 — Guyane Amazonie (Arche Moussue, Canopée & Rivière)

| Ombres Off | Ombres Statiques On (`PCF 4-taps`) | Masque Debug (`?shadowDebug=1`) |
| :---: | :---: | :---: |
| ![S3 Jungle Off](/images/shadows/s3-jungle-off.webp) | ![S3 Jungle On](/images/shadows/s3-jungle-on.webp) | ![S3 Jungle Debug](/images/shadows/s3-jungle-debug.webp) |

### 2.4 Arènes Boss Phase 2 — *Iron Bastion* (S1), *Canyon Goliath* (S2) & *Mecha-Boa* (S3)

| Boss S1 *Iron Bastion* — Ombres On (`0` DC statique) | Boss S1 — Masque Debug |
| :---: | :---: |
| ![Boss 1 On](/images/shadows/boss1-arena-on.webp) | ![Boss 1 Debug](/images/shadows/boss1-arena-debug.webp) |

| Boss S2 *Canyon Goliath* — Off | Boss S2 — On (`1` DC low-poly `180` tris) | Boss S2 — Masque Debug |
| :---: | :---: | :---: |
| ![Boss 2 Off](/images/shadows/boss2-arena-off.webp) | ![Boss 2 On](/images/shadows/boss2-arena-on.webp) | ![Boss 2 Debug](/images/shadows/boss2-arena-debug.webp) |

| Boss S3 *Mecha-Boa* — On (`1` DC instancié `17` segments / `544` tris) | Boss S3 — Masque Debug |
| :---: | :---: |
| ![Boss 3 On](/images/shadows/boss3-arena-on.webp) | ![Boss 3 Debug](/images/shadows/boss3-arena-debug.webp) |

---

## 3. Choix Techniques Clés & Invariants

1. **Base lumière alignée couloir & élévation `26°`** : `computeShadowSunDirection()` conserve l'azimut exact de `SUN_DIR` (`src/core/math.js`) mais relève l'élévation de `10.97°` (ratio `5.16×` qui plongeait 100 % des rivières S2/S3 dans l'ombre des falaises gauches) à **`26°`** (ratio `~2×`). La base `(uRight, vUp, zBack)` aligne la grande dimension de la texture (`1024`/`2048`) sur l'axe `Z` du couloir (`uRight.z === 0`).
2. **Light Frustum Optimization universelle, Depth Clamping (Pancaking) & 2D OBB Rotating Calipers ([src/core/shadowFrustumObb.js](../../src/core/shadowFrustumObb.js))** :
   - **Vertex-Shader Depth Clamping portable WebGL2** (`gl_Position.z = max(gl_Position.z, -gl_Position.w)`) : appliqué à **100 % des shadow maps** (Statique périodique, Statique arène, Boss dynamiques S1/S2/S3), plaquant les occluders amont sur le plan `near` sans clipping (`~2×` plus de précision `DEPTH16`, zéro *Peter-Panning*).
   - **Couloir périodique `355 m` serré (`collectPeriodicTightBounds`)** : serre dynamiquement les bornes `X`/`Y` sur l'union des casters actifs du secteur et des récepteurs jouables (`casterPadSun = 4 m, receiverPadFar = 4 m`), tout en verrouillant `Z` sur la période canonique `355 m`.
   - **Frustum statique orienté (2D OBB / Rotating Calipers)** en `arena-oneshot` (`BOSS_COMBAT`) : calcule l'enveloppe convexe 2D en espace lumière des récepteurs + casters actifs filtrés (`z ∈ [-185, +40]`, `-31 %` d'instances en arène S2), puis oriente la caméra-lumière sur l'angle d'aire minimale (`fitOrientedArenaOrthoCamera`).
   - **Frustums dynamiques Boss (`projectBoxCornersLight`)** : projection exacte des 8 sommets de la `Box3` transformée dans le repère lumière + `span` verrouillé sur le diamètre de la sphère englobante (zéro respiration de texels en rotation) + texel snapping + `near/far` serré sur le rayon vers `plateauY` (l'Arwing MK-IV conserve sa **L3 Contact AO / proximity shadow** dans [src/graphics/contactAo.js](../../src/graphics/contactAo.js), à `0` DC shadow map).
   - **Raccord périodique sans couture (`355 m`)** en Phase 1 : tous les obstacles de `[+45 - 100, +45]` sont dupliqués en **instances fantômes** décalées de `-355 m` dans la passe de bake. En vol, le shader replie `sPos.z = mod(worldPos.z - uStaticShadowScrollZ + 310.0, 355.0) - 310.0` où `uStaticShadowScrollZ` suit une paire d'ancres latérales opposées en phase via `lerp(prevPos.z, currPos.z, alpha)` (`0.000 m` de dérive au wrap `30 → 45 m`, en slow-mo, Photo Orbit ou Boss Reveal).
3. **Transitions non-périodiques & Ombres Dynamiques Boss Low-Poly** :
   - **Cascade S3 (`plateauY: 14 → 0`)** : fondu doux de `uStaticShadowParams.x` vers `0` dans la brume (`0` bake pendant la chute), puis **1 seul re-bake** une fois le bassin bas stabilisé.
   - **Boss Approach** : re-bake événementiel uniquement lorsqu'un obstacle central est retiré (`approachCleared`, max `<= 4×`, `O(1)` en croisière).
   - **Phase 2 Boss Arena** : bascule `uStaticShadowParams.y = 0` + **1 bake one-shot 2D OBB** (`décors latéraux visibles z ∈ [-185, +40] + bossBackdrop S3 + coque statique Iron Bastion S1`), complété sur **S2 *Canyon Goliath*** (`1` DC, `180` tris) et **S3 *Mecha-Boa*** (`1` DC instancié `<= 17` segments / `544` tris, culling sous-marin + `updateWorldMatrix(true, false)` sans parcours enfants) par une **mini *DepthTexture* dédiée** (`256²` / `512² DEPTH16`) en *inner-hull proxy* (`~0.86×` pour éviter toute auto-acné).
4. **Portabilité Desktop + Mali-G610, VRAM `RedFormat` & PCF adaptatif distance** : `DepthTexture` + attachement couleur minimal `RedFormat` (`1 o/px` au lieu de `RGBA8` `4 o/px` → **`-6.75 à -10.75 Mo` VRAM**), `polygonOffset (1.8 / 2.5)` + *Normal Offset* et *Slope-Scaled Bias*. Le filtrage Stratified Vogel/Poisson + rotation **IGN** bascule automatiquement en `1`-tap au-delà de **`125 m`** (texel sous-pixel → **-50 à -70 %** bande passante canopée S3 & océan lointain), partage la matrice de rotation avec la passe Boss (early-out si déjà ombré statiquement, plafonnée à `4`-taps), et calibre `HIGH` mobile sur `1024×2048 DEPTH16 + 4-taps` (`4×` moins de bande passante Mali-G610, `8`-taps + `DEPTH24` conservés sur Desktop `HIGH` et `ULTRA`). Les compteurs temps réel (**`Frame DC / Tris / Obj`**, **`Last Static Bake`**, **`Shadow Map / PCF`**, **`VRAM / CPU`**) sont exposés en direct dans le **Hardware Profiler `[F2]`** ([src/ui/hud.js](../../src/ui/hud.js)).

### Budgets VRAM & Filtrage par Preset

| Preset | Map Statique (VRAM `R8` + Depth) | Map Boss S2/S3 (VRAM lazy) | Filtrage PCF (`<= 125 m` / `> 125 m`) | Draw calls (Phase 1 / Boss S2-S3) |
| :--- | :---: | :---: | :---: | :---: |
| **`MOBILE` / `PERFORMANCE`** | `512 × 1024 DEPTH16` (**`1.5 Mo`**) | `256 × 256 DEPTH16` (**`192 Ko`**) | `1`-tap / `1`-tap | **`0` / `+1`** |
| **`BALANCED`** | `512 × 2048 DEPTH16` (**`3.0 Mo`**) | `256 × 256 DEPTH16` (**`192 Ko`**) | **4-taps Vogel + IGN** / `1`-tap | **`0` / `+1`** |
| **`HIGH` (Mobile / Desktop)** | `1024 × 2048` `D16` (**`6.0 Mo`**) / `D24` (**`10.0 Mo`**) | `256²` (`192 Ko`) / `512²` (`768 Ko`) | **4-taps** (Mob) / **8-taps** (PC) / `1`-tap | **`0` / `+1`** |
| **`ULTRA`** | `1024 × 2048` `D16` (Mob) / `D24` (PC) | `512 × 512 DEPTH16` (**`768 Ko`**) | **8-taps Vogel + IGN** / `1`-tap | **`0` / `+1`** |

---

## 4. Benchmarks Empiriques A/B (CPU Local + Redmi Note 13 Pro+ 5G `120 Hz`)

### Microbench CPU Local & Sonde WebGL2 (`task probe:shadows`)

| Métrique | Valeur mesurée |
| :--- | :---: |
| Fusion géométries depth-only au boot (S1 + S2 + S3 + Boss1 Hull + S3 Backdrop) | **`21.11 ms`** (unique au boot) |
| Temps CPU par bake événementiel (`4 / 7 / 9` DC instanciés) | **`0.08–0.16 ms`** (`0.3–0.5 ms` GPU warm) |
| Coût CPU en croisière (`5 000` frames, double ancre anti-glissement `355 m`) | **`1.13 µs / frame`** · **`0` bake** |
| Passe dynamique Boss low-poly (Phase 2 S2/S3 uniquement) | **`1` DC** · `180` tris (S2) / `544` tris (S3) · **`0.3–0.5 ms`** |
| Delta Draw Calls en vol Phase 1 (`Off` vs `On`) | **`0` DC** (`87 → 87` S1, `0` shadow pass en croisière) |

### A/B Smartphone Cible : Redmi Note 13 Pro+ 5G (`120 Hz`, `task perf:matrix`)

Comparaison moyenne sur les **6 stages** entre la baseline AO 3 couches (`2026-11-23T22-54-55-614Z`, châssis froid : `skin 39.8 → 47.7 °C`, `battery 33.7 → 35.9 °C`) et le build complet **Ombres Statiques + Boss Low-Poly S2/S3 + Stratified Vogel/Poisson IGN** (`2026-11-24`, mesuré après 3 matrices consécutives : `skin 47.2 → 53.2 °C`, `battery 40.9 → 42.3 °C`, fenêtre trace identique `2500 ms`) :

| Preset | Frame time moy. 6 stages (Avant → Après) | **Coût net / frame** | FPS moy. 6 stages | Delta Prep CPU (dont Boss S2/S3) | Boss S2/S3 (`frameMs`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`MOBILE`** (`512×1024` 1-tap + Boss `256²`) | `8.66 → 8.72 ms` | **`+0.06 ms`** *(négligeable)* | `115.6 → 114.7` | `+0.15 ms` (`+0.32 ms` Boss) | `8.83 → 8.53 ms` |
| **`PERFORMANCE`** (`512×1024` 1-tap + Boss `256²`) | `11.38 → 9.31 ms` | **`-2.07 ms`** *(neutre)* | `89.4 → 108.0` | `+0.18 ms` (`+0.36 ms` Boss) | `12.07 → 8.92 ms` |
| **`BALANCED`** (`512×2048` **4-taps IGN** + Boss `256²`) | `9.01 → 9.73 ms` | **`+0.72 ms`** *(léger)* | `112.0 → 104.9` | `+0.18 ms` (`+0.37 ms` Boss) | `8.54 → 9.21 ms` (`+0.67 ms`) |
| **`HIGH`** (`1024×2048` **8-taps IGN** + Boss `512²`) | `9.77 → 11.78 ms` | **`+2.01 ms`** *(8 taps + thermique)* | `103.5 → 88.1` | `+0.25 ms` (`+0.45 ms` Boss) | `9.71 → 11.23 ms` (`+1.52 ms`) |
| **`ULTRA`** (Boss 3 trace `2500 ms`, DPR dyn.) | `23.57 → 23.35 ms` | **`+2.83 %` `gpuTotalMs`** (`13 107 → 13 478 ms`) | `45.8 → 47.3` (Boss 3 `57.9`) | `+0.22 ms` (`+0.41 ms` Boss) | `18.57 → 16.89 ms` |

- **Empreinte mémoire navigateur (PSS Redmi)** : `+7.2 Mo` mesuré sur la session complète (aligné sur le plafond `8.5 Mo` VRAM en `HIGH`/`ULTRA`, `1.0–2.1 Mo` en `MOBILE`/`BALANCED`).
- **Buckets trace `ULTRA` Boss 3 (`2500 ms`)** : `gpuTotalMs` `+2.83 %`, `gpuWebGLMs` `1 668.1 → 1 764.9 ms` (`+5.8 %`), `gpuSchedulerRunTaskMs` `3 160.5 → 3 063.3 ms` (**`-3.1 %`**).

### Synthèse par Plateforme (Mobile Android vs Desktop PC)

- **Android Mobile (Mali-G610 `120 Hz`, prouvé)** : quasi gratuit en `MOBILE`/`PERFORMANCE` (`+0.06 ms`), léger en `BALANCED` (`+0.72 ms`, `4`-taps IGN), modéré en `HIGH` (`+2.01 ms`, `8`-taps IGN + `512²` Boss, accentué par châssis chaud `53 °C`), et `+2.83 %` `gpuTotalMs` en `ULTRA` Boss 3.
- **Desktop PC (`HIGH` / `ULTRA`)** : **`0` DC** en Phase 1 et **`+1` DC** en Boss S2/S3 (`0.3–0.5 ms`, prouvé en probe Vulkan Linux) au lieu de **`17` à `116` DC/frame** avec l'ancien `renderer.shadowMap` natif `2048²` (`-17` à **`-115` DC/frame** économisés). *Note : le gain FPS exact sur GPU Desktop dédié n'a pas été benché séparément.*

---

## 5. Shadow Inspector In-Game (`F6`), Passe Fullscreen Micro-Patchs (*Atty et al. 2006*) & Prédicats Occluder / Ombre

Pour diagnostiquer visuellement et formellement la répartition des texels de profondeur (*lixels*), les frustums et les transitions d'entrée Boss (S1/S2/S3) **à coût zéro hors debug**, un **Shadow Inspector dédié (`F6`)** a été intégré :

- **Horloge déterministe & Timeline (`src/app/debugClock.js`)** : `Play/Pause` (`Space`, protégé contre `skipTransition` via capture + `SHADOW_INSPECTOR_KEYS` dans [src/input/keyboardMouse.js](../../src/input/keyboardMouse.js)), pas-à-pas `±1 / ±5 / ±30` frames (`[` / `]`), vitesse `0.1×..2×`, scrubber déterministe sur 8 presets (`S1/S2/S3 Boss Entry`, `S3 Waterfall`, `Boss Combat`) + ring buffer `180` frames en jeu libre.
- **3e Caméra libre & Frustums 3D (`src/graphics/shadowDebugger.js`)** : allocation 100 % paresseuse, `debugCamera` + `OrbitControls` indépendants (la `Player Cam` reste figée sur sa pose gameplay, observable en incrustation **`Player PiP`**), wireframes 3D **Cyan** (Camera-View joueur), **Ambre** (Camera-Light Statique + zone ghost `-355 m`), **Magenta** (Camera-Light Boss), marqueurs d'ancres périodiques + **Depth PiP** (Static `1:2` + Boss `1:1` + empreinte projetée du frustum joueur).
- **Passe Fullscreen Micro-Patchs GPU — Zéro Géométrie 3D (`src/graphics/shadowLixelViz.js`)** : inspirée directement de **L. Atty, N. Holzschuch, M. Lapierre, J.-M. Hasenfratz, C. Hansen & F. X. Sillion, *« Soft Shadow Maps: Efficient Sampling of Light Source Visibility »*, Computer Graphics Forum, 2006, 25(4), pp. 725–741 (`inria-00281374`)** :
  - **Zéro cube 3D / `InstancedMesh`** : 1 seul quad plein écran lisant un `sceneDepthRT` 24-bit non-MSAA + une **pyramide d'accélération Min/Max 2 niveaux** (`4×4` puis `4×4` → grille grossière `16×16` en `RGBA16F`, mise en cache par `bakesTotal`, `0` reconstruction par frame en statique, libérée dès `Patch: Off` ou fermeture `F6`).
  - **`Projeté`** (`1` lecture/px) : passe de shadow-mapping plein écran affichant les cellules 1:1 alignées avec la caméra-lumière directement sur les **occluders** (`|z - d| <= tol`, or/ambre) et les **receivers ombrés** (`z > d`, cyan modulé par l'écart bloqueur→récepteur `z_R - z_O`).
  - **`Micro-Patchs`** (Section 3.2, Fig. 1 droite, Fig. 3b & Fig. 10c d'*Atty et al.*) : **traversée hiérarchique de grille 2 niveaux** (saut des blocs `16×16` vides ou hors intervalle `[minD, maxD]` en `1` lecture, descente fine locale `<= 36` pas uniquement dans les blocs traversés, segmentée analytiquement sur le plan de wrap `355 m` en mode périodique), intersectant chaque micro-patch **plan 2D strictement parallèle au plan near/far de la caméra-lumière** (`z_light = d_{i,j}`) avec **compositing front-to-back** (jusqu'à 5 couches semi-transparentes, **zéro clipping sur les `355 m` même en grille native `1×`**), depth-testé contre `sceneDepthRT` (+ grille `16×/8×/4×/2×/1×`, **`Masquer Occl`** actif par défaut pour remplacer les occluders réels par leurs micro-patchs flottants tout en conservant la scène réelle dans `Player PiP` — comparaison côte à côte Fig. 1 gauche/droite — et toggle **`X-Ray`**).
  - **`Patchs + Sol`** : combine les micro-patchs flottants des occluders et l'empreinte projetée des receivers ombrés au sol/eau dans la même passe.

### 5.1 Captures WebGL2 du Shadow Inspector (`task probe:shadow-inspector`)

| S1 `Light Eye` (`3rd Cam`, 0 clipping / 0 ombre orpheline) | S2 Approche `Micro-Patchs` (`1×` natif, `periodic-355m`, 0 clipping) |
| :---: | :---: |
| ![S1 Light Eye 3rd Cam](/images/shadows/inspector-s1-light-eye.webp) | ![S2 Periodic 1x Micro-Patchs](/images/shadows/inspector-s1-boss-proxy.webp) |

| S2 Falaises `Micro-Patchs` (`16×`, `Masquer Occl`, 0.0 m dérive) | S2 *Goliath* `Micro-Patchs` (`8×`, `Masquer Occl`, ISO Fig. 1 droite) | S3 *Mecha-Boa* `Micro-Patchs` (`8×`, `Masquer Occl`, queue continue) |
| :---: | :---: | :---: |
| ![S2 Micro-Patchs](/images/shadows/inspector-s2-micropatch-dda.webp) | ![S2 Goliath Micro-Patchs](/images/shadows/inspector-s2-micropatch-surface.webp) | ![S3 Boa Micro-Patchs](/images/shadows/inspector-s3-boa-micropatch.webp) |

### 5.2 Matrice des 4 Prédicats (Visibilité Occluder vs Shadow Map vs Receiver) & Règle `3rd Cam`

L'observation en `3rd Cam: Light Eye` à `> 306 m` a mis en évidence une désynchronisation conceptuelle critique entre les 4 prédicats qui décident de l'affichage d'un occluder et de son ombre :

| # | Prédicat | Fichier | En `Player Cam` (Jeu & `Player PiP`) | En `3rd Cam` (Inspecteur `F6`) |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Visibilité CPU Occluder** | [src/gameplay/sector.js](../../src/gameplay/sector.js) + [src/entities/sceneryLod.js](../../src/entities/sceneryLod.js) | Hero `z ∈ (-255, +16)` (+ horizon `(-314, -250]`), Instanciés `z ∈ (-314, +30)` (`+16..+45` est derrière le dos du joueur à `z = +13.5`) | Étendu via `state.debugThirdCamActive` à **`z ∈ (-314, +46)`** (`DEBUG_THIRD_CAM_MAX_Z`) → **100 % des occluders de la shadow map sont visibles** |
| **2** | **Dissolve GPU Horizon Occluder** | [src/graphics/materials.js](../../src/graphics/materials.js) (`applyHorizonDissolve`) + [src/graphics/waterShaders.js](../../src/graphics/waterShaders.js) | Tramage IGN `240 → 306 m` sur `length(mvPosition.xyz)` | **Bypassé** via `SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable = 1.0` + `scene.fog.far = 1600` (restaurés dans `Player PiP` et au retour `Player Cam`) |
| **3** | **Rendu dans la Shadow Map** | [src/graphics/staticShadows.js](../../src/graphics/staticShadows.js) + [src/graphics/bossShadows.js](../../src/graphics/bossShadows.js) | Static `periodic`: `!approachCleared && kind !== 'waterfall'` sur `[-310, +45)` ; `arena-oneshot`: ajoute `&& mesh.visible` ; Boss: `root.visible && computeBossHorizonFade(worldZ) > 0` | Identique (référentiel Monde indépendant de la caméra) |
| **4** | **Application Ombre Receiver** | [src/graphics/staticShadows.js](../../src/graphics/staticShadows.js) (`evalStaticShadowFactor`) | `distFade = 1 - smoothstep(225, 295, horizonDist)` (s'efface *avant* le dissolve `240–306 m` → 0 ombre orpheline) | Bypassé via `uStaticShadowDebugOpt.z = 1.0` (restauré dans `Player PiP`) |

> [!IMPORTANT]
> **Invariant architectural garanti** : en `Player Cam`, les ombres s'atténuent (`225–295 m`) **avant** que les occluders ne se dissolvent (`240–306 m`) et la tranche arrière `+16..+45 m` est hors-champ derrière la caméra (`z = +13.5`). En `3rd Cam`, les prédicats #1, #2 et #4 sont tous désolidarisés de la distance à la `debugCamera` (`fog.far = 1600`, `uHorizonDissolveDisable = 1`, span CPU `[-314, +46]`) afin d'observer la scène complète `355 m` sans aucune ombre orpheline ni occluder clippé.

### 5.3 Post-Mortem des Bugs Corrigés via l'Inspecteur `F6` (Lot 4)

| # | Bug diagnostiqué & prouvé | Cause racine | Correction |
| :---: | :--- | :--- | :--- |
| **B1a/b** | **Ombres S2 & S3 figées `72 m` en retard en `BOSS_COMBAT`** | `periodic = (phase === 1)` basculait en `arena-oneshot` dès `t = 0` de `BOSS_REVEAL` (avant les `72 m` de freinage Hermite) et `bossSettled` ne testait que `boss?.root?.visible` (Boss S1). | `isScrolling = phase === 1 \|\| bossApproachActive` maintient `periodic` et `uStaticShadowScrollZ` jusqu'à l'arrêt complet ; `bossSettled` résolu sur le boss actif S1/S2/S3 → 1 bake `arena-oneshot` exact (`0.0 m` dérive). |
| **B1c** | **Cascade de fond S3 (`bossBackdrop`) désynchronisée en `BOSS_REVEAL`** | Marquée `phase2Only: true`, absente puis figée `72 m` trop loin. | Incluse dans le bake `periodic` dès `z >= -265 m` (`includeWhenScrolling: true`) → suit `uStaticShadowScrollZ` en lockstep `0.0 m` jusqu'au bake final `BOSS_COMBAT`. |
| **B1d** | **Tempête `bakes=12` durant `BOSS_APPROACH`** | `countClearedSlots` re-bakait à chaque obstacle central masqué au loin (`z <= -255 m`). | Bucketing par palier de 4 (`resolveClearedBucket`) → `12` bakes réduits à `<= 4`. |
| **B2a/b/c** | **Pop S2, absence S1 en approche, queue pointillée & frustum immergé S3** | `bossPass` verrouillé sur `phase === 2`, pas de proxy S1, segments immergés inclus dans le fit S3 et capsules de queue trop courtes. | Proxy S1 temporaire (`72` tris, `1` DC en approche → `0` DC en combat), fondu horizon `240–306 m` sur S1/S2/S3, clamp `y + r >= plateauY - 0.5` et capsules S3 `zLen = 5.1`, `gRad >= 0.46`. |
| **B3/B4** | **Ancres `< 42 m` & audit leaks GPU** | `collectAnchorCandidates` filtrait `>= 28 m` (< `ARENA_CLEAR_HALF_X = 42 m`). | Ancres strictement `>= 42 m` et `!approachCleared`, `resetState()` sur transitions + test automatisé **20 cycles `F6`/presets/élévation : `texDelta = 0`, `geoDelta = 0`**. |

### 5.4 Vérification Performance Post-Inspecteur (`F6` fermé = `0` coût · `F6` ouvert `1842×1092` = `60 FPS`)

- **Microbench CPU local (`5 000` frames)** : **`0.97 µs / frame`** en croisière (`dbgAllocatedWhileClosed: false` → `0` allocation), `8.41 ms` boot fusion, `9.8 µs` proxy S1 approche, `14.6 µs` S3 Mecha-Boa.
- **Accélération hiérarchique Min/Max (`F6` ouvert à `1842×1092`, S2 `periodic-355m`, Intel Iris Xe Vulkan)** :
  - Avant (parcours linéaire `240` pas sans hiérarchie, `Grid: 1x`) : `27 FPS` (`36.4 ms`) + clipping après `~24 m`.
  - Après (pyramide Min/Max `16×16` 2 niveaux, `Grid: 1x`) : **`60.0 FPS`** (`gpuSync = 3.73 ms`, `uncapped = 267.9 FPS`, soit seulement **`+0.48 ms`** vs `Projeté` `3.25 ms` et **`9.8×` plus rapide**) avec **0 clipping sur `355 m`** (`Micro-Patchs 8×` : `3.49 ms`, `Patchs + Sol 1×` : `4.65 ms`).
- **Workstation Vulkan (`task perf:mobile`, Intel Iris Xe, CPU `4×`)** : `2_high_preset` **`52.9 FPS`** (`18.91 ms`, `87` DC), `3_mobile_clean` **`51.9 FPS`** (`19.28 ms`, `74` DC), `8_mobile_boss1` **`48.3 FPS`** (`74` DC), `9_mobile_boss2` **`40.8 FPS`** (`80` DC), `MinorGC` Audio OFF **`7.38 ms / 1.5 s`**.
- **Redmi Note 13 Pro+ 5G (`ADB` réel, `MT6886` + Mali-G610 MC4, `120 Hz`)** :
  - **PSS mémoire navigateur** : `325.3 Mo` (pré-ombres `dccfb3b`) → `335.2 Mo` (avant opti `RGBA8`) → **`304.6–317.5 Mo`** (**`-17.7 à -30.6 Mo` PSS**, sous la baseline pré-ombres !).
  - **`BALANCED` (`1017×457`, 4-taps IGN + PCF adaptatif `> 125 m`)** : S3 Amazon `82.9 → 99.1 FPS` (**`+16.2 FPS`**, pic max `124.7 → 58.2 ms`), Boss 3 Mecha-Boa `86.5 → 99.7 FPS` (**`+13.2 FPS`**), moyenne 6 stages **`108.1 FPS`** (`+0.25 ms` vs `111.2 FPS` pré-ombres).
  - **`HIGH` (`1220×548`, `DEPTH16` + 4-taps IGN mobile)** : S1 Corridor `87.1 → 98.5 FPS` (`+11.4 FPS` en pleine résolution `1220×548`, pic `116.4 → 49.9 ms`), S2 Canyon `92.9 → 96.7 FPS`, Boss 2 `100.8 → 103.0 FPS`, pic S3 Amazon `199.5 → 99.8 ms` (**`-99.7 ms`**).
  - **Trace Chrome GPU (`2500 ms` matrice 5×6)** : `gpuTotalMs` `13 451 → 12 318 ms` (**`-8.4 %`**), `gpuWebGLMs` `1 649 → 1 419 ms` (**`-13.9 %`**).

---

## 6. Matrice Exhaustive des Entités (Shadow Caster / L3 Contact AO / Shadow Receiver)

Les rôles d'ombres et d'AO de **100 % des objets instanciés du jeu** sont déclarés explicitement dans la source unique [src/core/shadowPolicy.js](../../src/core/shadowPolicy.js) (`SHADOW_POLICY_MATRIX`) et **verrouillés automatiquement en CI** par [tests/shadow_policy.test.mjs](../../tests/shadow_policy.test.mjs) (introspection directe de la scène réelle + support de l'override explicite `userData.shadowCaster = false` dans `isOpaqueCasterMaterial`).

> [!NOTE]
> `renderer.shadowMap.enabled` est **`false`** sur tous les presets : aucun `castShadow`/`receiveShadow` natif Three.js n'est utilisé. Les trois mécanismes actifs sont **Cast SM** (Shadow Map Statique ou Boss `1` DC), **Cast AO (L3)** (ombre de proximité au sol/eau dans [src/graphics/contactAo.js](../../src/graphics/contactAo.js)) et **Recv SM** (`evalStaticShadowFactor()` dans le fragment shader).

| Catégorie | Objet / Élément | Cast SM | Cast AO (L3) | Recv SM | Détail / Matériau |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Joueur** | **Arwing MK-IV** — coque, ailes, G-Diffusers, gouvernes, `fractureStubs` (`17` meshes) | **NON** | **OUI** (`alt <= 18.5 m`) | **OUI** | `MeshStandardMaterial` + `applyAmbientOcclusion` |
| Joueur FX | Verrière cockpit, tuyères/Mach diamonds, `contrails`, `rollRibbon`, **`rollVortex` (motion-blur Barrel Roll)**, **`rcsThrusters`**, `hexMat`, réticules | **NON** | **NON** | **NON** | `MeshPhysicalMaterial` transparent / `MeshBasicMaterial` / `ShaderMaterial` / `LineBasicMaterial` |
| **Boss S1** | ***Iron Bastion*** — coque, pont, tourelles, volets (`19` meshes) | **OUI** (`Boss 72t` approche → `Static 2 504t` combat) | **OUI** | **OUI** | Relais `1` DC approche → `0` DC `arena-oneshot` |
| Boss S1 | Collier d'écume coque (`hullCollar`) | **NON** | **NON** | **OUI** | `foamCollarMat` (`ShaderMaterial` transparent) |
| **Boss S2** | ***Canyon Goliath*** — blindage, châssis, barbettes, volets (`15` meshes) | **OUI** (`Boss 180t`, `1` DC) | **OUI** | **OUI** | Proxy inner-hull `~0.86×` + fondu horizon `240–306 m` |
| **Boss S3** | ***Mecha-Boa*** — tête, mâchoires, `16` segments, barbettes, volets (`63` meshes) | **OUI** (`Boss 17×32t = 544t`, `1` DC) | **OUI** (tête + 1 seg/2) | **OUI** | `InstancedMesh` proxy + culling sous-marin `y + r < plateauY - 0.5` |
| Boss FX | Dômes Fresnel, cœurs énergie, yeux, crocs, télégraphes, **`beamGroup`**, **`eyeBeams`** (S1/S2/S3) | **NON** | **NON** | **NON** | `MeshBasicMaterial` / `ShaderMaterial` |
| **Ennemis** | **9 classes ennemies** (`xfoil`, `skimmer`, `frigate`, `crawler`, `gunship`, `interceptor`, `wasp`, `piranha`, `cayman`) — blindages/corps | **NON** | **OUI** (`alt <= 10..15.5 m`) | **OUI** | `MeshStandardMaterial` + `applyAmbientOcclusion` |
| Ennemis FX | Yeux, visières, réacteurs, cœurs énergie (`MeshBasicMaterial`) | **NON** | **NON** | **NON** | Émissifs non ombrés |
| **Collectibles** | **G-Rings** (`standard` / `upgrade`) — anneau métallique | **NON** | **NON** | **OUI** | `MeshStandardMaterial` (`stdMat` / `upgMat`) |
| Collectibles | G-Rings — cœur lumineux interne | **NON** | **NON** | **NON** | `MeshBasicMaterial` |
| **Débris** | **Débris arrachés** Arwing / Ennemis / Boss (`debrisPool`, `36` slots) | **NON** | **NON** | **OUI** | `MeshStandardMaterial` (`debrisMat`, vertexColors) |
| **Combat VFX** | **Munitions / Tirs** (`180` slots : `single`, `hyper`, `homing`, `enemy`, `ricochet`) | **NON** | **NON** | **NON** | `MeshBasicMaterial` (`InstancedMesh`) |
| **Combat VFX** | **Explosions / Fireballs & Ricochets** (`40` slots : `fbCore`, `fbShock`, `fbPuff`) | **NON** | **NON** | **NON** | `MeshBasicMaterial` transparent (`InstancedMesh`) |
| **Eau VFX** | **VFX Eau dynamiques** ([src/graphics/waterVfx.js](../../src/graphics/waterVfx.js) : `wakeMesh` V-wake Arwing, `enemyWakeInst`, `mistInst`, `splashColInst`, `splashRingInst`) | **NON** | **NON** | **OUI** *(ISO colliers)* | `ShaderMaterial` transparent + `evalStaticShadowFactor` (`mix(0.55, 1.0, s)`) |
| **VFX Divers** | **Speed Lines** (`speedLines`) & **L3 Contact AO Blobs** (`contactAo.mesh`) | **NON** | *(est L3)* | **NON** | `LineBasicMaterial` / `ShaderMaterial` |
| **Environnement** | **Océan / Rivière GGX** (`oceanMesh`, `oceanMat`) | **NON** (`skipMaterials`) | **NON** | **OUI** | `evalStaticShadowFactor` sur direct + GGX glint + river/jungle tint |
| **Environnement** | **Dôme Ciel 360°** (`skyDome`) & **Anneaux Vista Horizon** (`vistaRings[0..2]`) | **NON** | **NON** | **NON** | `ShaderMaterial` / `MeshBasicMaterial` |
| **Décors S1–S3** | Structures opaques **S1** (`oilrig`, `bastion`, `seastack`), **S2** (`canyoncliff`, `butte`, `boulder`, `bridge`), **S3** (`junglebank`, `carbet`, `raft`, `islet`, `snag`, `junglearch`) | **OUI** (`Static`, `4 / 7 / 10` batches) | **NON** | **OUI** | `MeshStandardMaterial` opaques |
| **Décors Eau** | Colliers d'écume statiques S1/S2/S3 (`foamCollarMat`, `riverFoamMat`, `jungleWaterFoamMat`) | **NON** | **NON** | **OUI** | `ShaderMaterial` transparent (`mix(0.55, 1.0, s)`) |
| **Décors FX** | Fumées S1 (`sharedSmokeMat`), flares/strobes (`hdrFlareMat`/`hdrStrobeMat`), lanternes S3 (`cabinLanternMat`), brumes (`jungleMistMat`) | **NON** | **NON** | **NON** | Filtrés auto par `isOpaqueCasterMaterial` |
| **S3 Cascade** | Cascade transition (`waterfallRig`, `kind: 'waterfall'`) — falaises/canopée/écume | **NON** *(exclu bake)* | **NON** | **OUI** *(fondu `waterfallFade → 0`)* | `0` bake pendant la chute |
| **S3 Cascade** | **Chutes d'eau animées** (`waterfallMat` sur `waterfallRig` & `bossBackdrop`) | **NON** | **NON** | **NON** | `ShaderMaterial` animé |
| **S3 Boss Bg** | Cascade de fond Boss (`bossBackdrop`, `z = -148 m`) — **falaises + canopée opaques (`1 116` tris)** | **OUI** (`Static extra`, dès `z >= -265 m`) | **NON** | **OUI** | Chute d'eau & brumes filtrées auto ; écume pied `Recv = OUI` |
| **Debug UI** | Overlays **`F4`** (`st4dDebugOverlay`, `waterFootprintDebug`) & **`F6`** (`shadowDebugger`, `shadowLixelViz`) | **NON** | **NON** | **NON** | Allocation paresseuse, `0` coût fermés |

---

## 7. Commandes d'Inspection & Débogage

| Action | Commande / Raccourci | Résultat |
| :--- | :--- | :--- |
| **Prévisualiser en Labo 3D** | [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md) | Boutons **`Off / On (PCF) / Masque (Debug)`** + slider contraste sur S1, S2 et S3 |
| **Shadow Inspector complet (`F6`)** | `task play:shadow-debug` (ou touche **`F6`** en jeu) | Horloge `Play/Step/Scrub`, 3e caméra + Frustums + `Player PiP`, Depth PiP, **Micro-Patchs Fullscreen (`Projeté / Micro-Patchs / Patchs + Sol`)** et sliders biais/soleil live |
| **Régler à la volée en jeu** | `task play` puis touche **`F3`** | Contrôles *Static Shadows* (`Off / Fast / High`), *Shadow Strength* (`0..1.00`) et *Shadow Debug View* |
| **Vue Debug directe** | `task play:shadows` | Ouvre le jeu avec `?shadowDebug=1` (masque d'ombres pur sur toute la scène) |
| **Sonde Shadow Inspector + Anti-Leak** | `task probe:shadow-inspector` | Vérifie S1/S2/S3 Boss Entry, Micro-Patchs (`Projeté / Micro-Patchs / Patchs + Sol` + `Grid: 1x` 0-clip), `Light Eye`, bench GPU & **20 cycles anti-leak (`0` tex/`0` geo)** |
| **Verrou & Audit GPU/VRAM** | `task audit:vram` (et `[F2]` `GPU VRAM Est.`) | Inventorie RenderTargets / Textures / Géométries par preset (`MOBILE 34.2 Mo` → `ULTRA 126.3 Mo`), bloque tout gaspillage (`RGBA` depth-only, depth 2D inutile, attributs shadow superflus, leak `F6`) |
| **Sonde formelle + 18 captures** | `task probe:shadows` | Vérifie `bakesInCruise === 0`, `bakesInBossCombat === 0`, `nativeShadowMap === false` et capture `Off / On / Debug` |
