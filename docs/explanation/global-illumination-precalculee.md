# Global Illumination Précalculée (Ambient Cube 3D & PMREM Biome)

Architecture du système de **Global Illumination (GI) précalculée** d'**Iron Bastion** : une solution **0 draw call / frame** combinant un volume de sondes **Ambient Cube 3D calibré (`4 × 3 × 32 = 384` sondes, `18,0 Kio` VRAM)** appliqué **exclusivement aux entités dynamiques et aux boss** (Arwing, ennemis, *Iron Bastion*, *Canyon Goliath*, *Mecha-Boa* — décors statiques **100 % intacts**, zéro assombrissement, `0` ALU/fetch sur `~85 %` des pixels écran) et un **re-bake PMREM spéculaire in-place par secteur (`+0 Ko` VRAM)**. Elle se couple directement à l'[Ambient Occlusion Hybride PBR (3 Couches)](./ambient-occlusion-pbr.md) et aux [Ombres Statiques Périodiques (`355 m`)](./static-shadows.md) sans ajouter un seul programme GLSL (`0` doublon).

> [!TIP]
> **Inspecter en jeu local** : lancez `task play` puis ouvrez le tiroir **`F3`** (*Global Illumination*, *GI Intensity*, *GI Debug View* : `Off / GI Irradiance Buffer / 3D Probe Lattice (384)`), ou lancez directement **`task play:gi`** (`index.html?giDebug=2`) ou `?giDebug=1`.

---

## 1. Architecture & Pipeline WebGL2

```mermaid
flowchart LR
  subgraph BAKE["Bake CPU Secteur (1 fois/secteur · 0 stall GPU · 0 readPixels)"]
    SC["Proxies creux décors<br/>OilRig · Bridge · Arch · Falaises · Canopée<br/>+ Émissifs L2 (Torchère · Lanternes)"] --> RAY["giProbeBaker.js<br/>Quincunx 5 rayons/face · Float32Array plat<br/>4(X) × 3(Y) × 32(Z) = 384 sondes"]
    RAY --> PACK["Pack RGBA16F (Uint16Array)<br/>18.0 Kio · R/G/B=Irradiance · A=skyVis"]
  end

  subgraph GPU["Ressources GPU (22 Ko total · +0 programme GLSL)"]
    PACK --> TEX3D["Data3DTexture WebGL2<br/>32(S:Z) × 4(T:X) × 18(R:6×3Y)<br/>Repeat S · Clamp T/R · LinearFilter"]
    SKY["environment.js<br/>Re-bake PMREM in-place S1/S2/S3<br/>64² MOBILE · 128² Desktop (+0 Ko)"] --> SPEC["IBL Spéculaire Biome"]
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
| **Portée (Dynamiques seuls)** | Sondes 3D sur **Arwing, ennemis et 3 boss** ; **décors statiques 100 % intacts** (`early-out` uniform) | Zéro assombrissement du décor, zéro *light bleeding* sur tabliers fins (`1,5 m`), zéro coût fragment sur `~85 %` des pixels GPU mobile (`Mali-G610`) |
| **Grille calibrée `4×3×32`** | `X ∈ [-22, +22]`, `Y = [2.6, 9.5, 19.5] m`, `Z = 32` tranches (pas `11,1 m`) = **`384` sondes (`18,0 Kio`)** | `0` sonde dans les falaises ; couche `9,5 m` isole totalement le vol sous pont/rig/arche (`14,5 m`) du ciel ouvert au-dessus (`19,5 m`) |
| **Verrouillage scroll Boss** | `periodic = phase === 1 \|\| bossApproachActive`, suivi monotone `renderScrollZ - bakedWorldScrollZ` | Zéro glissement ou saut des sondes pendant l'approche et le freinage `BOSS_REVEAL` |
| **IBL Spéculaire (`I1`)** | Re-bake **in-place** du même `envRT` au changement de secteur (`64²` `MOBILE`, `128²` Desktop) | Reflets métalliques cohérents S1 / S2 / S3, **`+0 Ko` VRAM** (et `-4,5 Mo` desktop vs ancien `256²`) |
| **Sources (`L2`)** | Soleil + Ciel analytique + 1er rebond décors/eau + **émissifs statiques** (torchères *Oil Rig* S1, lanternes *Carbets* S3) | Accents chauds localisés dans le bake CPU à **`+0` coût runtime** |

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

| Ressource / Métrique | Valeur mesurée (`task audit:gpu`) | Plafond SSOT | Statut |
| :--- | :---: | :---: | :---: |
| **Texture 3D sondes (`giProbes`)** | **`18,0 Kio`** (`32×4×18` `RGBA16F`) | `<= 25 Ko` | PASS |
| **Géométrie Debug Lattice (masquée en vol)** | `4 Ko` (`0` DC en vol, `1` DC si `giDebug=2`) | `0` DC en vol | PASS |
| **Programmes GLSL ajoutés** | **`+0`** (`92` max en `HIGH/ULTRA`, `0` doublon) | `<= 95`, `0` doublon | PASS |
| **VRAM totale `MOBILE / BALANCED / HIGH / ULTRA`** | `25,00 / 33,82 / 45,32 / 117,98 Mo` | `42 / 55 / 72 / 130 Mo` | PASS |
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

- Baker pur JS (0 Three.js, testable Node.js) : [src/core/giProbeBaker.js](../../src/core/giProbeBaker.js)
- Volume WebGL2 `Data3DTexture`, uniforms & Debug Lattice : [src/graphics/giProbes.js](../../src/graphics/giProbes.js)
- Injection PBR unifiée (`#include <lights_fragment_maps>`) : [src/graphics/materials.js](../../src/graphics/materials.js)
- PMREM multi-biome in-place (`S1/S2/S3`) : [src/graphics/environment.js](../../src/graphics/environment.js)
- Tests unitaires & sonde visuelle : [tests/gi_pipeline.test.mjs](../../tests/gi_pipeline.test.mjs), `task probe:gi`, `task play:gi`, `task audit:gpu`
