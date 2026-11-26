# Global Illumination Précalculée (Ambient Cube 3D & PMREM Biome)

Architecture du système de **Global Illumination (GI) précalculée hors-ligne** d'**Iron Bastion** : une solution **0 draw call / frame** et **0 bake CPU runtime** chargeant la ressource binaire précalculée [assets/gi/probes.v2.bin](../../assets/gi/probes.v2.bin) (`138,5 Kio` bruts pour les `7` volumes de campagne, **Z-warping adaptatif `‖ΔE‖` aux entrées/sorties de ponts/arches + relocalisation SDF 3D `minClearance = 1,8 m` + inpainting des sondes piégées + `64` rayons Fibonacci/face × `2` rebonds itératifs**) dans un volume **Ambient Cube 3D (`4 × 3 × 32 = 384` sondes, `18,0 Kio`) + LUT 1D `R16F` (`0,5 Kio`, total `18,5 Kio` VRAM actifs)** appliqué **exclusivement aux entités dynamiques et aux boss** (Arwing, ennemis, *Iron Bastion*, *Canyon Goliath*, *Mecha-Boa* — décors statiques **100 % intacts**, zéro assombrissement, `0` ALU/fetch sur `~85 %` des pixels écran) avec **re-bake PMREM spéculaire in-place synchronisé atomiquement par niveau (`+0 Ko` VRAM)**. Elle se couple directement à l'[Ambient Occlusion Hybride PBR (3 Couches)](./ambient-occlusion-pbr.md) et aux [Ombres Statiques Périodiques (`355 m`)](./static-shadows.md) sans ajouter un seul programme GLSL (`0` doublon).

> [!TIP]
> **Inspecter ou regénérer en local** : lancez **`task gi:bake`** après toute modification des décors S1–S3 (verrou anti-dérive CI sur le hash FNV-1a), **`task play:gi`** (`index.html?giDebug=2`) pour visualiser les `384` sondes 3D, ou **`F3`** (*Global Illumination*, *GI Intensity*, *GI Debug View*).

---

## 1. Architecture & Pipeline WebGL2

```mermaid
flowchart LR
  subgraph OFFLINE["Précalcul Offline Haute Qualité (task gi:bake · ~0.89s)"]
    SC["Décors réels S1/S2/S3 + Boss Proxies<br/>OilRig · Bridge · Arch · Falaises · Canopée<br/>+ Émissifs L2 (Torchère · Lanternes)"] --> RAY["giProbeBaker.js (quality=high)<br/>64 rayons Fibonacci/face × 2 rebonds<br/>4(X) × 3(Y) × 32(Z) = 384 sondes × 7 volumes"]
    RAY --> BIN["assets/gi/probes.v1.bin (IBGI v1)<br/>126.2 Kio · 7×18 Kio RGBA16F + hash FNV-1a"]
  end

  subgraph RUNTIME["Chargement & Switch Runtime (< 0.05 ms · 0 bake CPU)"]
    BIN -- "preload fetch index.html<br/>decode ~1.15 ms (1× au boot)" --> RAM["Map RAM 7 volumes<br/>Swap TypedArray.set (~1.3 µs)<br/>+ Verrou phase ancre décor"]
    RAM --> TEX3D["Data3DTexture WebGL2<br/>32(S:Z) × 4(T:X) × 18(R:6×3Y)<br/>Repeat S · Clamp T/R · LinearFilter"]
    SKY["environment.js<br/>PMREM in-place verrouillé sur state.level<br/>64² MOBILE · 128² Desktop (+0 Ko)"] --> SPEC["IBL Spéculaire Biome"]
  end

  subgraph FRAG["Fragment Shader PBR (#include lights_fragment_maps)"]
    TEX3D -- "Arwing · Ennemis · Boss<br/>(3 fetches trilinear L1)" --> GI["evalPrecomputedGi() × 2.15"]
    CPU["CPU Cube 6×vec4 (~1.2 µs)<br/>Arwing MOBILE/PERF (0 fetch)"] --> GI
    DEC["Décors statiques (uGiRole=0)<br/>Early-out uniform (0 ALU · 0 fetch)"] -. "100 % intacts" .-> AO
    GI --> DIFF["Remplace hemi + iblIrradiance<br/>(100 % conservation énergie PBR)"]
    GI -- "skyVis (.a)" --> SPEC
    DIFF --> AO["#include aomap_fragment<br/>× AO 3 couches (0 double-assombrissement)"]
  end
```

### Arbitrages d'architecture retenus

| Axe | Décision finale | Justification technique |
| :--- | :--- | :--- |
| **Précalcul Offline (`IBGI` v2)** | **`7` volumes précalculés** (`S1/S2/S3` couloirs, S3 plateau `14 m` + bassin `0 m`, `3` arènes Boss) à **`64` rayons Fibonacci/face × `2` rebonds** → `assets/gi/probes.v2.bin` (`138,5 Kio`) | **`25,6×`** plus de rayons + vrai **2e rebond radiosity**, **`0` bake CPU en jeu**, switch secteur en **`~1,3 µs`** (`3 703×` plus rapide que l'ancien bake runtime `3–11 ms`), verrou CI anti-dérive sur hash FNV-1a |
| **Placement Adaptatif, SDF 3D & Inpainting** | **Z-warping par CDF (`‖ΔE‖` + portails ponts/rigs/arches)** mappé par **LUT 1D `R16F` `256×1` (`512 o`)** + **relocalisation SDF 3D (`minClearance = 1,8 m`)** + **inpainting voisins** des sondes piégées | Sondes serrées à `~2–4 m` aux entrées/sorties de ponts/arches (occlusions partielles nettes), **0 sonde dans un solide**, **0 dark bleeding**, zéro branche shader, `?giDebug=2` affiche les vraies positions relocalisées |
| **Synchronisation Atomique `S1→S2→S3`** | `applyBiomeTargets(level, true)` au swap blanc `STAGE_WARP` / `enterLevel*`, `PMREM` & GI analytique verrouillés sur `state.level`, resync phase automatique par slot ancre de flanc | Élimine les **`107`–`214` frames** de dérive Canyon→Amazonie (PMREM/sky/GI figés sur S2 avant pop brutal), `0` frame de désync sur toutes les transitions |
| **Portée (Dynamiques seuls)** | Sondes 3D sur **Arwing, ennemis et 3 boss** ; **décors statiques 100 % intacts** (`early-out` uniform) | Zéro assombrissement du décor, zéro *light bleeding* sur tabliers fins (`1,5 m`), zéro coût fragment sur `~85 %` des pixels GPU mobile (`Mali-G610`) |
| **Grille calibrée `4×3×32`** | `X ∈ [-22, +22]`, `Y = [2.6, 9.5, 19.5] m`, `Z = 32` tranches (pas `11,1 m`) = **`384` sondes (`18,0 Kio`)** | `0` sonde dans les falaises ; couche `9,5 m` isole totalement le vol sous pont/rig/arche (`14,5 m`) du ciel ouvert au-dessus (`19,5 m`) ; suivi continu `state.plateauY` sur la cascade S3 |
| **IBL Spéculaire (`I1`)** | Re-bake **in-place** du même `envRT` verrouillé sur `state.level` (`64²` `MOBILE`, `128²` Desktop) | Reflets métalliques cohérents S1 / S2 / S3 dès Frame 0, **`+0 Ko` VRAM** (et `-4,5 Mo` desktop vs ancien `256²`) |
| **Sources (`L2` + 2e rebond)** | Soleil + Ciel analytique + **2 rebonds décors/eau/boss** + **émissifs statiques** (torchères *Oil Rig* S1, lanternes *Carbets* S3) | Inter-réflexions réalistes sous ponts, arches et falaises à **`+0` coût runtime** |

---

## 2. Modèle Mathématique & Packing `Data3DTexture`

### 2.1 Évaluation Ambient Cube (Valve HL2, 6 faces)

Dans un rail-shooter au-dessus de l'eau, l'irradiance indirecte présente une géométrie « sandwich » : ciel lumineux (`+Y`), reflet eau/rivière en dessous (`-Y`) et parois/canopée colorées sur les flancs (`±X`). L'**Ambient Cube** encode directement les 6 faces orthogonales $\mathbf{C}_{+X}, \mathbf{C}_{-X}, \mathbf{C}_{+Y}, \mathbf{C}_{-Y}, \mathbf{C}_{+Z}, \mathbf{C}_{-Z} \in \mathbb{R}_+^3$ :

$$
\mathbf{E}(\mathbf{N}) = N_x^2\,\mathbf{C}_{x,\operatorname{sgn}(N_x)} + N_y^2\,\mathbf{C}_{y,\operatorname{sgn}(N_y)} + N_z^2\,\mathbf{C}_{z,\operatorname{sgn}(N_z)}, \qquad N_x^2 + N_y^2 + N_z^2 = 1
$$

- **Strictement positif** ($\mathbf{E}(\mathbf{N}) \ge 0$, zéro artefact de *ringing*).
- **3 fetches matériels** uniquement par fragment dynamique, avec normale world-space issue du normal/relief mapping : $\mathbf{N}_w = V_{3\times 3}^{\top}\,\mathbf{N}_{\text{view}}$.
- Calibration d'irradiance Three.js r170 : $\mathbf{E}_{\text{PBR}} = 2.15 \cdot \mathbf{E}(\mathbf{N}) \cdot g_{\text{GI}}$ avec mix continu $\alpha_{\text{GI}} = \operatorname{clamp}(I_{\text{GI}}, 0, 1)$ (fondu linéaire classique $\to$ GI sans saut ni noircissement à $I_{\text{GI}} = 0.05$) et gain d'amplification $g_{\text{GI}} = \max(1, I_{\text{GI}}) \in [1, 1.5]$, pour une parité d'exposition exacte avec `hemiLight + π · PMREM` en ciel ouvert.
- Le canal alpha libre de `RGBA16F` transporte la visibilité ciel directionnelle $v_{\text{sky}} \in [0.05, 1]$ qui module l'IBL spéculaire sous les ponts, plateformes et arches :

$$
\mathbf{L}_{\text{spec}} \leftarrow \mathbf{L}_{\text{spec}} \cdot \operatorname{mix}\!\left(1.0,\; \operatorname{mix}(0.42, 1.0, v_{\text{sky}}),\; \alpha_{\text{GI}}\right)
$$

### 2.2 Packing 1 seul `sampler3D` (`32 × 4 × 18`) sans bavage inter-faces

Les `6` faces et les `3` couches verticales calibrées ($y_{\text{rel}} \in \{2.6,\; 9.5,\; 19.5\}\,\text{m}$, relatives au plan d'eau actif $y_{\text{eau}} \in \{0, 14\}\,\text{m}$) sont empaquetées dans **une unique `THREE.Data3DTexture`** `(W = 32, H = 4, D = 18)` :

$$
u_Z = \begin{cases}
\operatorname{fract}\!\left(\dfrac{z - \Delta z_{\text{scroll}} - z_{\min}}{355}\right) & \text{Couloir \& Approche Boss } (\texttt{RepeatWrapping}) \\[8pt]
\operatorname{clamp}\!\left(\dfrac{z - z_{\min}}{z_{\text{span}}},\,\dfrac{0.5}{32},\,\dfrac{31.5}{32}\right) & \text{Arène Boss fixe } (\texttt{ClampToEdgeWrapping})
\end{cases}
$$

$$
v_X = \frac{0.5 + \operatorname{clamp}\!\left(\frac{x + 22}{44}, 0, 1\right)\cdot 3}{4}, \qquad
y_{\text{idx}}(y_{\text{rel}}) = \begin{cases}
\operatorname{clamp}\!\left(\frac{y_{\text{rel}} - 2.6}{6.9}, 0, 1\right) & y_{\text{rel}} \le 9.5 \\
1 + \operatorname{clamp}\!\left(\frac{y_{\text{rel}} - 9.5}{10.0}, 0, 1\right) & y_{\text{rel}} > 9.5
\end{cases}, \qquad
w_f = \frac{3f + 0.5 + y_{\text{idx}}}{18}
$$

Comme $y_{\text{idx}} \in [0, 2]$, $w_f$ reste strictement dans $\left[\frac{3f + 0.5}{18},\,\frac{3f + 2.5}{18}\right]$ : le filtrage trilinéaire matériel WebGL2 n'interpole **jamais** entre deux faces adjacentes (**0 % de bavage inter-faces**).

---

## 3. Comparaisons Visuelles WebGL2 (`AVANT | APRÈS | DIFF ×6` & Debug)

Captures produites par la sonde formelle `task probe:gi` ([scripts/probe_gi.mjs](../../scripts/probe_gi.mjs), servie via `./scripts/serve.sh` sans cache, HUD masqué). Les décors statiques restent strictement noirs dans `DIFF ×6` (0 assombrissement), tandis que l'Arwing et les boss captent fidèlement les rebonds du biome.

### 3.1 Secteur 01 — Océan & *Offshore Oil Rig*

![S1 Ocean OilRig Avant Apres Diff x6](/assets/gi/01_s1_oilrig_compare.png)

### 3.2 Secteur 02 — *Red Canyon* (Grille `4×3×32` & Rebond falaises ocre)

![S2 Red Canyon Bridge Avant Apres Diff x6](/assets/gi/02_s2_canyon_bridge_compare.png)

![S2 Red Canyon GI Irradiance & 3D Probe Lattice](/assets/gi/02_s2_canyon_bridge_debug.png)

### 3.3 Secteur 03 — *Guiana Amazon* (Rebond canopée/rivière émeraude & Lanternes *Carbet*)

![S3 Guiana Amazon Arch Avant Apres Diff x6](/assets/gi/03_s3_amazon_arch_compare.png)

![S3 Guiana Amazon GI Irradiance & 3D Probe Lattice](/assets/gi/03_s3_amazon_arch_debug.png)

### 3.4 Boss S3 — *Mecha-Boa* articulé (Sondes 3D + PMREM Amazonie)

![S3 Boss Mecha-Boa Avant Apres Diff x6](/assets/gi/04_s3_boa_boss_compare.png)

---

## 4. Budgets GPU, VRAM & Fichiers clés

| Ressource / Métrique | Valeur mesurée (`task audit:gpu` / `task probe:gi`) | Plafond SSOT | Statut |
| :--- | :---: | :---: | :---: |
| **Ressource binaire offline (`assets/gi/probes.v2.bin`)** | **`138,5 Kio`** (`7` volumes `IBGI` v2 : `RGBA16F` + LUT `R16F` + centres Z + offsets 3D) | `<= 256 Kio` | PASS |
| **Textures actives (`giProbes`: 3D + LUT 1D)** | **`18,5 Kio`** (`32×4×18` `RGBA16F` `18,0 Kio` + `256×1` `R16F` `0,5 Kio`) | `<= 25 Ko` | PASS |
| **Bake CPU runtime & latence switch secteur** | **`0` bake runtime** · **`1,3 µs`** / switch (`1,15 ms` decode boot) | `0` bake, `< 5 ms` | PASS |
| **Géométrie Debug Lattice (masquée en vol)** | `4 Ko` (`0` DC en vol, `1` DC si `giDebug=2`) | `0` DC en vol | PASS |
| **Programmes GLSL ajoutés** | **`+0`** (`69` max `HIGH/ULTRA`, `58` `MOBILE`, `0` doublon) | `<= 95`, `0` doublon | PASS |
| **VRAM totale `MOBILE / BALANCED / HIGH / ULTRA`** | `24,72 / 33,54 / 45,04 / 117,69 Mo` | `42 / 55 / 72 / 130 Mo` | PASS |
| **Sampler CPU Arwing (`MOBILE` 0-fetch)** | **`1,2 µs / frame`** (`0` allocation GC) | `< 0,05 ms` | PASS |

### Benchmarks Empiriques A/B (Workstation Vulkan & Redmi Note 13 Pro+ 5G)

| Plateforme / Preset | Baseline (`main`) | GI `4×3×32` Dynamiques + PMREM Biome | Delta |
| :--- | :---: | :---: | :---: |
| **Laptop Vulkan `1280×720`** (`MOBILE / BALANCED / HIGH / ULTRA`) | `60,7 / 59,1 / 61,3 / 61,1 FPS` (`GI Off`) | **`61,1 / 60,8 / 60,7 / 60,3 FPS`** (`+0` DC) | `≈ 0` (60 FPS verrouillés) |
| **Redmi Note 13 Pro+ 5G · `MOBILE`** | `111,7 FPS` (`1%L 51,7`) · `84,5` DC | **`108,8 FPS`** (`1%L 49,2`) · `84,3` DC *(Boss 1/2/3 & S2 à `117–118 FPS`)* | `-2,9 FPS` (`-2,6 %`) |
| **Redmi Note 13 Pro+ 5G · `BALANCED`** | `101,1 FPS` (`1%L 45,0`) · `27,6 Mo` Heap | **`95,5 FPS`** (`1%L 39,0`) · **`25,4 Mo` Heap** | `-5,7 FPS` · `-2,3 Mo` Heap |
| **Redmi Note 13 Pro+ 5G · `HIGH`** | `84,5 FPS` (`1%L 34,0`) · `25,9 Mo` Heap | **`76,1 FPS`** (`1%L 29,0`) · **`25,0 Mo` Heap** | `-8,4 FPS` · `-0,9 Mo` Heap |
| **Redmi Note 13 Pro+ 5G · `ULTRA`** | `50,7 FPS` (`1%L 20,0`) · `27,1 Mo` Heap | **`47,3 FPS`** (`1%L 17,6`) · **`25,7 Mo` Heap** | `-3,4 FPS` · `-1,5 Mo` Heap |
| **Trace Chrome `2500 ms` (`gpuTotalMs` / `gpuWebGLMs`)** | `13 959,7 ms` / `1 289,2 ms` | **`13 760,8 ms`** (`-1,4 %`) / `1 403,8 ms` | `-198,9 ms` `gpuTotal` |

- Baker pur JS (64 rayons Fibonacci/face × 2 rebonds offline + fallback rapide) : [src/core/giProbeBaker.js](../../src/core/giProbeBaker.js)
- Placement adaptatif Z-warp (CDF `‖ΔE‖` + LUT 1D `R16F`), relocalisation SDF 3D & inpainting : [src/core/giProbeAdaptive.js](../../src/core/giProbeAdaptive.js)
- Codec binaire `IBGI` v2 & hash FNV-1a anti-dérive : [src/core/giProbeBinary.js](../../src/core/giProbeBinary.js)
- Invariant universel `O(1)` de synchronisation rendu (`1..N` niveaux & boss, 7 lois dont parité monotone `GI_SCROLL_PHASE_PARITY`, `?syncAssert=1`) : [src/core/renderSyncInvariant.js](../../src/core/renderSyncInvariant.js)
- Générateur CLI offline & binaire versionné : [scripts/bake_gi_probes.mjs](../../scripts/bake_gi_probes.mjs) (`task gi:bake`) → [assets/gi/probes.v2.bin](../../assets/gi/probes.v2.bin)
- Volume WebGL2 `Data3DTexture`, phase scroll autoritaire (`list.scrollPhaseZ`, `0` heuristique slot ancre), barrière `ensureSectorReady(level)` & Debug Lattice : [src/graphics/giProbes.js](../../src/graphics/giProbes.js)
- Injection PBR unifiée (`#include <lights_fragment_maps>`) : [src/graphics/materials.js](../../src/graphics/materials.js)
- PMREM multi-biome in-place verrouillé sur `state.level` (`S1/S2/S3`) : [src/graphics/environment.js](../../src/graphics/environment.js)
- Tests unitaires (dont verrou CI anti-dérive + sync Frame 0 `S2→S3`) & sonde visuelle : [tests/gi_pipeline.test.mjs](../../tests/gi_pipeline.test.mjs), `task gi:bake`, `task probe:gi`, `task play:gi`, `task audit:gpu`
