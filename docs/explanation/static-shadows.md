# Ombres Portées Statiques, Boss Low-Poly & Poisson Stratifié IGN (Shadow Mapping)

Architecture complète des **ombres portées** d'**Iron Bastion** :
1. **Passe profondeur statique autonome** ([src/graphics/staticShadows.js](../../src/graphics/staticShadows.js)) : **bake canonique périodique (`355 m`)** en Phase 1 et **bake one-shot arène** en Phase 2 (`0 DC / frame` en vol), couplé à la suppression totale du `renderer.shadowMap` natif par frame.
2. **Passe dynamique Boss low-poly (`1` DC / frame)** ([src/graphics/bossShadows.js](../../src/graphics/bossShadows.js)) : active uniquement en Phase 2 sur les boss mobiles **S2 *Canyon Goliath*** (`1` mesh fusionné, `180` tris) et **S3 *Mecha-Boa*** (`1` `InstancedMesh` de `17` segments, `544` tris au lieu de `92` DC / `7 060` tris), rendue dans une mini *DepthTexture* dédiée (`256²` ou `512² DEPTH16`, allouée à la demande, `0` coût en Phase 1 et sur Boss 1).
3. **Filtrage Stratified Vogel / Poisson Disk + rotation IGN par pixel** : brise 100 % des marches/bandes de texels en une pénombre douce (`1`-tap `MOBILE`/`PERFORMANCE`, `4`-taps `BALANCED`, `8`-taps `HIGH`/`ULTRA`).

> [!TIP]
> **Inspecter en direct dans le Labo 3D** : ouvrez [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md) et basculez **`Off / On (PCF) / Masque (Debug)`** pour voir les ombres des plateformes, ponts et arches balayer l'eau et l'Arwing en temps réel.
>
> **Inspecter en jeu local** : lancez `task play` puis ouvrez le tiroir **`F3`** (*Static Shadows*, *Shadow Strength*, *Shadow Debug View*), ou lancez directement **`task play:shadows`** (`index.html?shadowDebug=1`).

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
2. **Raccord périodique sans couture (`355 m`)** : tous les obstacles de `[+45 - 100, +45]` sont dupliqués en **instances fantômes** décalées de `-355 m` dans la passe de bake. En vol, le shader replie `sPos.z = mod(worldPos.z - uStaticShadowScrollZ + 310.0, 355.0) - 310.0` où `uStaticShadowScrollZ` suit une paire d'ancres latérales opposées en phase via `lerp(prevPos.z, currPos.z, alpha)` (`0.000 m` de dérive au wrap `30 → 45 m`, en slow-mo, Photo Orbit ou Boss Reveal).
3. **Transitions non-périodiques & Ombres Dynamiques Boss Low-Poly** :
   - **Cascade S3 (`plateauY: 14 → 0`)** : fondu doux de `uStaticShadowParams.x` vers `0` dans la brume (`0` bake pendant la chute), puis **1 seul re-bake** une fois le bassin bas stabilisé.
   - **Boss Approach** : re-bake événementiel uniquement lorsqu'un obstacle central est retiré (`approachCleared`, max `2–3×`).
   - **Phase 2 Boss Arena** : bascule `uStaticShadowParams.y = 0` + **1 bake one-shot** (`décors latéraux + bossBackdrop S3 + coque statique Iron Bastion S1`), complété sur **S2 *Canyon Goliath*** (`1` DC, `180` tris) et **S3 *Mecha-Boa*** (`1` DC instancié ×17, `544` tris) par une **mini *DepthTexture* dédiée** (`256²` / `512² DEPTH16`) en *inner-hull proxy* (`~0.86×` pour éviter toute auto-acné).
4. **Portabilité Desktop + Mali-G610 & Stratified Vogel/Poisson IGN** : `DepthTexture` (`NearestFilter`, `sampler2D` sans `compareFunction`), `polygonOffset (1.8 / 2.5)` + *Normal Offset* et *Slope-Scaled Bias*. En mode PCF (`BALANCED` `4`-taps, `HIGH`/`ULTRA` `8`-taps), un disque stratifié de Vogel (angle d'or `2.39996 rad`, couronnes radiales `sqrt((i + 0.5) / N)`) est tourné par pixel par **Interleaved Gradient Noise (IGN)** (`gl_FragCoord.xy`) sur un rayon de `2.35–2.55` texels, supprimant tout crénelage/banding tout en préservant l'IBL, le bloom HDR et l'[Ambient Occlusion PBR 3 Couches](./ambient-occlusion-pbr.md).

### Budgets VRAM & Filtrage par Preset

| Preset | Map Statique (VRAM) | Map Boss S2/S3 (VRAM lazy) | Filtrage PCF | Draw calls (Phase 1 / Boss S2-S3) |
| :--- | :---: | :---: | :---: | :---: |
| **`MOBILE` / `PERFORMANCE`** | `512 × 1024 DEPTH16` (**`1 Mo`**) | `256 × 256 DEPTH16` (**`128 Ko`**) | 1-tap | **`0` / `+1`** |
| **`BALANCED`** | `512 × 2048 DEPTH16` (**`2 Mo`**) | `256 × 256 DEPTH16` (**`128 Ko`**) | **4-taps Stratified Vogel + IGN** | **`0` / `+1`** |
| **`HIGH` / `ULTRA`** | `1024 × 2048 DEPTH24` (**`8 Mo`**) | `512 × 512 DEPTH16` (**`512 Ko`**) | **8-taps Stratified Vogel + IGN** | **`0` / `+1`** |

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

## 5. Commandes d'Inspection & Débogage

| Action | Commande / Raccourci | Résultat |
| :--- | :--- | :--- |
| **Prévisualiser en Labo 3D** | [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md) | Boutons **`Off / On (PCF) / Masque (Debug)`** + slider contraste sur S1, S2 et S3 |
| **Régler à la volée en jeu** | `task play` puis touche **`F3`** | Contrôles *Static Shadows* (`Off / Fast / High`), *Shadow Strength* (`0..1.00`) et *Shadow Debug View* |
| **Vue Debug directe** | `task play:shadows` | Ouvre le jeu avec `?shadowDebug=1` (masque d'ombres pur sur toute la scène) |
| **Sonde formelle + 18 captures** | `task probe:shadows` | Vérifie `bakesInCruise === 0`, `bakesInBossCombat === 0`, `nativeShadowMap === false` et capture `Off / On / Debug` |
