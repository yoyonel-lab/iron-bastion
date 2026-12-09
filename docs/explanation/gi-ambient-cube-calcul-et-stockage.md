# GI Précalculée : Calcul Radiométrique, Valve Ambient Cube (HL2) & Stockage `IBGI v2`

Architecture complète du **transport lumineux indirect** d'**Iron Bastion** : comment l'illumination globale précalculée est **raytracée offline** sur la vraie géométrie triangles Three.js (64 rayons Fibonacci, 2 rebonds, *Next-Event Estimation* HDR), **encodée** dans une base directionnelle **Valve Ambient Cube (*Half-Life 2*)**, **sérialisée** dans le format binaire zero-copy **`IBGI v2`** (`372.5 KiB`, bi-régime `corridor`/`arena`), **repackée** sur GPU en `Data3DTexture 5×4×198` + `uGiSliceLut 258×1` (**4 fetches matériels**, zéro couture `355 m`) et **couplée** au pipeline PBR Three.js sans surcoût mobile (`+0` draw call, `0 ms` bake runtime).

> [!TIP]
> **Complément direct de l'article géométrique** :
> - *Où* placer les `640` sondes dans $\Omega$, comment éviter les pénétrations et optimiser la fonction de coût $J_{v2}$ → [Placement des Sondes GI dans $\Omega$](./placement-sondes-gi-omega.md).
> - *Comment* l'éclairage de chaque sonde est calculé, stocké, lu sur GPU et mélangé au PBR → **cette page**.
> - *Pourquoi* le bi-régime `corridor ↔ arena` et le verrou de phase `42 m` ont été introduits → [ADR-0001](../adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh.md).

```mermaid
flowchart LR
  subgraph OFF["1. Bake Offline (Node.js · task gi:bake)"]
    GEO["Vraies géométries Three.js<br/>S1 / S2 / S3 × corridor & arena<br/>giSceneExtractor.js"] --> BVH["Triangle BVH + Émetteurs HDR<br/>6 270 / 5 616 / 60 692 tris"]
    BVH --> RAY["traceAmbientCubeBvh()<br/>64 rayons Fibonacci · 1B → 2B<br/>+ NEE HDR ombrée BVH"]
    RAY --> BIN["encodePrebakedGiBinary()<br/>assets/gi/sectors.gi.bin<br/>IBGI v2 · 372.5 KiB · FNV-1a"]
  end

  subgraph RT["2. Chargement Runtime (< 0.5 ms · 0 ms bake)"]
    BIN --> PARSE["parsePrebakedGiBinary()<br/>Vues zero-copy Uint16Array"]
    PARSE --> PACK["packGiVolume3dWithWrap (5×4×198)<br/>packLinearSliceLutHalf (258×1)<br/>Scratch zéro-GC · 32.95 KiB VRAM"]
  end

  subgraph GPU["3. Shading WebGL2 (0 DC/frame)"]
    PACK --> SAMP["evalPrecomputedGi()<br/>1 fetch LUT + 3 fetches sampler3D<br/>cX·n.x² + cY·n.y² + cZ·n.z²"]
    SAMP --> PBR["#include aomap_fragment<br/>mix(hemi, gi·albedo, 0.78) × AO<br/>Soleil direct & PMREM intacts"]
  end
```

---

## 1. Base directionnelle : Valve Ambient Cube (*Half-Life 2*, McTaggart 2004)

Chaque sonde GI doit mémoriser la lumière indirecte arrivant de **toutes les directions de la sphère $4\pi$** pour pouvoir éclairer n'importe quelle surface quelle que soit sa normale monde $\mathbf{n}$. Iron Bastion retient la base **Ambient Cube** introduite par Valve dans *Half-Life 2* (*Radiosity Normal Mapping*, Gary McTaggart, GDC 2004).

![Base directionnelle Valve Ambient Cube (Half-Life 2)](/images/gi/ambient-cube-hl2-basis.svg)

### 1.1 Encodage par projection $\cos^2$ (`projectToAmbientCube`)

Une *Ambient Cube* stocke exactement **`6` couleurs RGB linéaires** (`18` flottants par sonde) correspondant aux six demi-axes orthogonaux du repère monde :

| Indice face `f` | Direction | Rôle physique typique en corridor | Offset tranche dans `uGiVolume` (`5×4×198`) |
| :---: | :---: | :--- | :---: |
| **`0`** | `$+X$` | Flanc droit / face exposée au soleil latéral | `0 .. 32` (`base = 0.5`) |
| **`1`** | `$-X$` | Flanc gauche / parois ou falaises en ombre portée | `33 .. 65` (`base = 33.5`) |
| **`2`** | `$+Y$` | Voûte céleste Rayleigh/Mie ou **occlusion nette sous un tablier de portique** | `66 .. 98` (`base = 66.5`) |
| **`3`** | `$-Y$` | **Rebond coloré du sol** : océan turquoise S1, canyon ocre S2, rivière & berges vertes S3 | `99 .. 131` (`base = 99.5`) |
| **`4`** | `$+Z$` | Lumière venant de l'avant du couloir (vers le joueur) | `132 .. 164` (`base = 132.5`) |
| **`5`** | `$-Z$` | Lumière venant du fond du couloir (vers l'horizon) | `165 .. 197` (`base = 165.5`) |

Lors du lancer des $N = 64$ rayons de direction unitaire $\mathbf{d}_i = (d_x, d_y, d_z)$ et de radiance incidente mesurée $\mathbf{L}_i$ (`projectToAmbientCube` dans [src/graphics/giProbeBaker.js](../../src/graphics/giProbeBaker.js)), chaque rayon alimente simultanément **3 faces** (une par axe, sélectionnée par le signe de $d_x, d_y, d_z$) avec un poids directionnel **$\cos^2$** égal au carré de la composante axiale :

$$w_x = d_x^2, \qquad w_y = d_y^2, \qquad w_z = d_z^2$$

$$\mathbf{C}_f = \frac{\sum_{i \in \mathcal{H}_f} w_{\text{axis}(f)}(\mathbf{d}_i)\, \mathbf{L}_i}{\sum_{i \in \mathcal{H}_f} w_{\text{axis}(f)}(\mathbf{d}_i)}, \qquad f \in \{0,\dots,5\}$$

où $\mathcal{H}_f$ désigne l'hémisphère correspondant au signe de la face $f$.

### 1.2 Reconstruction GPU & convention radiométrique $L_{\text{avg}} = E / \pi$

À l'exécution (`evalPrecomputedGi` dans [src/graphics/giSystem.js](../../src/graphics/giSystem.js)), pour une normale monde normalisée $\mathbf{n} = (n_x, n_y, n_z)$, le shader ne lit que **3 faces sur 6** (celles qui pointent dans le même octant que $\mathbf{n}$) et les combine par les carrés des composantes :

$$\mathbf{L}_{\text{avg}}(\mathbf{n}) = n_x^2\,\mathbf{C}_{\operatorname{sign}(n_x)} + n_y^2\,\mathbf{C}_{\operatorname{sign}(n_y)} + n_z^2\,\mathbf{C}_{\operatorname{sign}(n_z)}$$

Deux propriétés mathématiques rendent cette formule particulièrement propre en PBR :

1. **Partition exacte de l'unité** : puisque $\|\mathbf{n}\| = 1$, on a $n_x^2 + n_y^2 + n_z^2 = 1$ pour **toute** orientation 3D. Un champ lumineux uniforme $\mathbf{C}_f = \mathbf{L}_0$ est reconstruit exactement à $\mathbf{L}_0$ sans erreur de normalisation.
2. **Convention radiométrique $L_{\text{avg}} = E / \pi$** : chaque face stocke la **radiance incidente moyenne** (homogène à l'irradiance $E$ divisée par $\pi$, identique à la convention des `envMap` diffuses Three.js). La radiance diffuse réfléchie par une surface lambertienne d'albédo $\rho$ (`material.diffuseColor`) vaut donc directement :

$$\mathbf{L}_o(\mathbf{n}) = \frac{\rho}{\pi}\, E(\mathbf{n}) = \rho \cdot \mathbf{L}_{\text{avg}}(\mathbf{n})$$

Il n'y a donc **aucune division supplémentaire par $\pi$** dans le fragment shader — et aucun risque de facteur $\pi$ manquant ou doublé.

### 1.3 Pourquoi Valve Ambient Cube plutôt que SH L2 ou Octahedral DDGI sur mobile TBDR ?

| Critère | **Valve Ambient Cube (HL2)** *(retenu)* | Spherical Harmonics **SH L2** (`9` coeffs) | Octahedral Irradiance (**DDGI** `6×6` / sonde) | Cubemap classique (`8×8×6` / sonde) |
| :--- | :---: | :---: | :---: | :---: |
| **Données / sonde (`RGBA16F`)** | **`6` texels** (`48 B`) | `7` texels packés (`~56 B`) | `36–64` texels (`288–512 B`) | `384` texels (`3 KiB`) |
| **Empreinte `640` sondes** | **`30.94 KiB`** (`Data3DTexture`) | `~36–45 KiB` | `184–327 KiB` | `1.92 MiB` |
| **Fetches texture / évaluation** | **`3` fetches trilinéaires** (`sampler3D`) | `7` à `9` fetches (`3D` ou `2DArray`) | `8` sondes × `1` fetch manuel (boucle `8×`) | Hors budget |
| **Ringing négatif (balises HDR)** | **Impossible** ($C_f \ge 0$, $n_k^2 \ge 0$) | **Oui** (artefacts noirs / teintes inversées près des sources contrastées, nécessite fenêtrage Hanning) | Non | Non |
| **ALU reconstruction** | **`3` MAD** (`cX*n2.x + cY*n2.y + cZ*n2.z`) | Polynômes quadratiques `~25` ops + clamp `max(0)` | Projection octaédrique + trilinéaire manuel | Lookup cube |
| **Adéquation Mali-G610 TBDR** | **Idéale** (tient intégralement en cache L1/L2) | Pression registres & fetches `2.5×` supérieure | Coût fragment prohibitif sans RT hardware | Inadapté |

---

## 2. Calcul radiométrique offline : Raytracing BVH, 2-Bounce & NEE HDR

Tout le calcul physique s'exécute **offline en Node.js** (`task gi:bake` → [scripts/bake_gi_assets.mjs](../../scripts/bake_gi_assets.mjs)) sur la **vraie géométrie Three.js** des 3 secteurs — jamais sur des boîtes approximatives. Le coût de bake au boot et aux changements de secteur en jeu est strictement **`0 ms`**.

![Pipeline radiométrique offline : 64 rayons BVH, 2-Bounce et NEE HDR](/images/gi/gi-raytracing-2bounce-nee.svg)

### 2.1 Extraction de scène SSOT & Triangle BVH ([giSceneExtractor.js](../../src/graphics/giSceneExtractor.js))

Pour chaque secteur (`S1`, `S2`, `S3`) et chaque régime (`corridor` ou `arena`), `extractSectorTriangleScene` parcourt `sceneryList.shadowBatches` (instances + héros `oilrig`, `bastion`, `bridge`, `junglearch`) :

- **Repliement périodique sans bord (`ghostMargin = 55 m`)** : tout slot situé à moins de `55 m` des bornes canoniques `z = -310 m` ou `z = +45 m` est dupliqué à `±355 m` dans le BVH. Les rayons tirés par une sonde proche de la couture périodique voient ainsi exactement le décor de la période voisine — **zéro discontinuité d'éclairage à la couture `355 m → 0 m`**.
- **Classification matériaux SSOT (`classifyMaterial`)** :
  - Tout `MeshBasicMaterial` dont un canal linéaire dépasse `1.05` (`hdrFlare`, `hdrStrobe`, `cabinLantern`) est marqué `TRI_FLAG_EMISSIVE` et agrégé en **émetteur surfacique** `(centre pondéré par aire, aire totale A, rayon englobant r ≥ 0.35 m, radiance linéaire R,G,B)`.
  - Tout matériau opaque caste-ombre (`isOpaqueCasterMaterial`) est marqué `TRI_FLAG_SOLID` avec son **albédo linéaire**, son **émissif PBR** (`mat.emissive * emissiveIntensity`) et sa **`metalness`**.
- **Séparation bi-régime (`corridor` vs `arena`)** : pour la variante `arena`, tout slot de couloir central vérifiant `|baseX| < ARENA_CLEAR_HALF_X` (`42 m`, SSOT [src/core/bossApproach.js](../../src/core/bossApproach.js)) est exclu avant la construction du BVH. Les boss et l'Arwing reçoivent ainsi uniquement les rebonds réels du décor périphérique (`seastack`, `canyoncliff`, `junglebank`), sans aucune ombre ni balise fantôme ([ADR-0001](../adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh.md)).

### 2.2 Lancer des `64` rayons Fibonacci (`traceAmbientCubeBvh`)

À la position de chaque sonde $\mathbf{P} = (x, y, z)$, `buildFibonacciSphereDirs(64)` génère `64` directions quasi-uniformes sur la sphère unité par angle d'or $\varphi_g = \pi(3 - \sqrt{5})$. Chaque rayon est lancé jusqu'à `maxT = 75 m` contre les triangles solides uniquement (`GI_BAKE_PARAMS.primarySolidOnly = true`) et aboutit à l'un des **3 cas mutuellement exclusifs** :

#### Cas 1 — Impact sur le plan Eau / Sol (`y = 0`, `evalFloorRadiance`)
Si le rayon plonge vers le bas ($d_y < -0.02$) et atteint le plan $y = 0$ à $t_g = -y / d_y \in (0.05,\; t_{\text{hit}})$ avant tout triangle solide :
1. Un **shadow-ray soleil** de `64 m` est lancé depuis $(g_x, 0.2, g_z)$ dans la direction `SUN_DIR` (`anyHitBvh`).
2. La radiance de rebond retournée dépend du biome (`BIOME_GI_SSOT`) et de l'ombrage : `waterLit` vs `waterShadow` sur S1/S2 ; en S3 (Amazonie), un masque lissé par `getAmazonRiverBounds(z)` (`src/core/waterSurface.js`) interpole en continu entre **rivière** (`waterLit/Shadow`) et **berges végétales** (`landLit/Shadow`).

#### Cas 2 — Impact sur un triangle solide BVH (`shadeBvhSurfaceHit`)
- **Garde *backface*** : si le rayon frappe l'envers d'un triangle (`hit.backface`), on retourne une radiance quasi-nulle `[0.02, 0.02, 0.02]` et on incrémente `backHits` (utilisé pour garantir `BF_Bloq = 0 %` sur les 6 variantes).
- **Éclairage direct du point d'impact** : depuis $\mathbf{H} = \mathbf{P} + t\mathbf{d} + 0.12\,\mathbf{N}$ (biais anti-auto-intersection le long de la normale $\mathbf{N}$), un shadow-ray vers `SUN_DIR` (`64 m`) évalue la visibilité solaire :
  $$\text{sunVis} = \begin{cases} \max(0, \mathbf{N}\cdot\mathbf{L}_{\text{sun}}) \cdot \dfrac{I_{\text{sun}}}{\pi} & \text{si non ombré}\;(I_{\text{sun}} = 2.4) \\ 0 & \text{si ombré} \end{cases}$$
- **Éclairage indirect du point d'impact (`1-Bounce` vs `2-Bounce`)** :
  - **Passe 1 (`1-Bounce`)** : `fill` est le gradient hémisphérique analytique du biome entre `hemiGround` et `hemiSky` selon $0.5 + 0.5\,N_y$.
  - **Passe 2 (`2-Bounce`)** : `sampleBounceVolume` ré-échantillonne les `640` *Ambient Cubes* fraîchement bakés en Passe 1 par **interpolation trilinéaire curviligne** (les 8 sondes encadrant $\mathbf{H}$, évaluées dans la direction $\mathbf{N}$), puis mélange :
    $$\mathbf{fill}_{2B} = 0.35\,\mathbf{fill}_{\text{hemi}} + 0.65\,\mathbf{b}_2(\mathbf{H}, \mathbf{N})$$
- **Radiance réfléchie par le triangle** : les métaux absorbant leur composante diffuse, l'albédo est modulé par $\text{diffMul} = 1.0 - 0.5\,\text{metalness}$ :
  $$\mathbf{L}_{\text{hit}} = \mathbf{E}_{\text{mat}} + (\boldsymbol{\rho}\cdot\text{diffMul}) \cdot \left(\mathbf{C}_{\text{sun}}\,\text{sunVis} + 0.55\,\mathbf{fill}\right)$$

#### Cas 3 — Rayon libre vers le ciel (`evalSkyRadiance`)
Si le rayon ne rencontre ni triangle ni plan sol, il évalue le **dôme Rayleigh/Mie SSOT** synchronisé 1:1 avec [src/graphics/environment.js](../../src/graphics/environment.js) : interpolation `skyHorizon → skyMid → skyZenith` (et `skyAbyss` sous l'horizon), additionnée du halo Mie solaire à double lobe ($\cos^{12}\theta\cdot 0.34 + \cos^{140}\theta\cdot 0.38$, clampé $\le 0.96$ afin d'éviter tout pic HDR dans la GI diffuse).

### 2.3 *Next-Event Estimation* (NEE) déterministe des émetteurs HDR (`addEmissiveNee`)

Avec seulement `64` rayons par sonde, laisser les rayons primaires frapper aléatoirement de petites balises lumineuses (`hdrFlare`, `hdrStrobe`, `cabinLantern`) produirait un bruit violent (*fireflies*) : une sonde toucherait la balise à pleine puissance HDR tandis que sa voisine à `3 m` la manquerait totalement.

La solution classique en transport radiométrique (appliquée ici dans `addEmissiveNee`) consiste à **séparer complètement les deux intégrales** :

1. Les `64` rayons primaires **ignorent** les triangles `TRI_FLAG_EMISSIVE` (`primarySolidOnly = true`) → zéro double comptage, zéro *firefly*.
2. Une passe dédiée boucle de façon **100 % déterministe** sur chaque émetteur HDR dans un rayon `emissiveMaxDist = 34 m` :
   - Lance un rayon de visibilité `anyHitBvh` de la sonde $\mathbf{P}$ vers le centre de l'émetteur (arrêté à `dist - r - 0.15 m`). S'il est occulté par un pilier ou un tablier, contribution = `0`.
   - Calcule l'angle solide sous-tendu (borné pour la stabilité à proximité immédiate) et applique le boost artistique SSOT (`×2.2`) :
     $$\Omega_{\text{em}} = \min\!\left(0.65,\; \frac{A_{\text{em}}}{4\pi\,(d^2 + r_{\text{em}}^2)}\right), \qquad \Delta\mathbf{C}_{f} = \mathbf{L}_{\text{em}} \cdot \Omega_{\text{em}} \cdot 2.2 \cdot d_{\text{axis}(f)}^2$$

### 2.4 Paramètres SSOT verrouillés par hash (`GI_BAKE_PARAMS` & `BIOME_GI_SSOT`)

Toute modification d'une seule de ces constantes dans [src/graphics/giBinary.js](../../src/graphics/giBinary.js) invalide immédiatement `computeGiSourceHash` et échoue `task gi:bake:check` en CI jusqu'à ré-exécution de `task gi:bake` :

| Paramètre SSOT | Valeur | Rôle physique |
| :--- | :---: | :--- |
| `rays` | `64` | Nombre de rayons Fibonacci par sonde (et pour le Ground Truth `F7`). |
| `primarySolidOnly` | `true` | Exclut les balises HDR des rayons primaires (passe NEE dédiée, 0 *firefly*). |
| `surfaceBounceScale` | `0.55` | Gain d'énergie du terme indirect réfléchi sur une surface solide. |
| `bounceHemiMix` / `bounceGiMix` | `0.35` / `0.65` | Mélange `HemisphereLight` / volume `1-Bounce` lors de la Passe 2 (`2-Bounce`). |
| `emissiveMaxDist` | `34.0 m` | Portée maximale des balises HDR en NEE. |
| `emissiveNeeMaxSolidAngle` | `0.65 sr` | Plafond d'angle solide anti-explosion près d'un émetteur. |
| `emissiveNeeGain` | `2.2` | Boost artistique intentionnel (`+120 %`) des balises HDR dans la GI. |
| `sunIntensity` / `maxT` | `2.4` / `75.0 m` | Intensité solaire SSOT et portée de lancer primaire (`64 m` pour les shadow-rays). |

---

## 3. Stockage Disque : Spécification du Format Binaire `IBGI v2`

Les `6` variantes pré-bakées (`S1/S2/S3 × [corridor | arena]`, chacune incluant `1-Bounce` **et** `2-Bounce`) sont emballées dans un unique fichier binaire Little-Endian aligné 16-bit : **`assets/gi/sectors.gi.bin`** (**`381 432 octets` = `372.5 KiB`** bruts), préchargé dès `<head>` dans `index.html`.

![Carte mémoire du format binaire IBGI v2](/images/gi/gi-ibgi-v2-binary-layout.svg)

### 3.1 En-tête global (`24 octets`, offsets `0x00 .. 0x17`)

| Offset | Taille | Type | Champ | Valeur / Rôle |
| :---: | :---: | :---: | :--- | :--- |
| `0x00` | `4 B` | `uint32 LE` | `magic` | `0x49474249` (`"IBGI"` ASCII) |
| `0x04` | `4 B` | `uint32 LE` | `version` | `2` (format bi-régime `corridor` / `arena`) |
| `0x08` | `4 B` | `uint32 LE` | `count` | `6` (`3` secteurs × `2` régimes ; borné `1 .. 64`) |
| `0x0C` | `4 B` | `uint32 LE` | `bounces` | `2` (chaque entrée embarque `vol1bHalf` **et** `vol2bHalf`) |
| `0x10` | `4 B` | `uint32 LE` | `payloadFnv1a` | Checksum **FNV-1a 32-bit** couvrant les octets `24 .. EOF` |
| `0x14` | `4 B` | `uint32 LE` | `sourceHash` | Empreinte **SSOT** (géométrie + `ARENA_CLEAR_HALF_X` + `SECTOR_GI_PROFILES` + `GI_BAKE_PARAMS`) |

### 3.2 Table des variantes (`6 × 80 = 480 octets`, offsets `0x18 .. 0x1F7`)

Chaque entrée de `80` octets décrit une variante `(level, regime)` et pointe sur ses trois blocs `RGBA16F` :

| Offset relatif | Type | Champ | Rôle |
| :---: | :---: | :--- | :--- |
| `+0` | `uint32` | `level` | Secteur (`1`, `2`, `3`) |
| `+4` | `float32` | `floorY` | Altitude plancher canonique (`0` S1/S2, `14` S3) |
| `+8 .. +20` | `4 × float32` | `y0, y1Frac, underDeckMargin, yTop` | Profil vertical curviligne chargé dans `uGiYParams` |
| `+24 .. +28` | `2 × float32` | `bakedAnchorZ, bakedAnchorAltZ` | Positions `Z` canoniques de la paire d'ancres périphériques (`|x| ≥ 42 m`) |
| `+32 .. +48` | `5 × uint32` | `probeCount, relocatedCount, backfaceBadCount, solidTriCount, emissiveEmitterCount` | Statistiques de bake vérifiées à l'ouverture de l'Inspecteur `F7` |
| `+52 .. +60` | `3 × uint32` | `lutOff, v1Off, v2Off` | Offsets absolus (alignés pairs `off & 1 === 0`) des payloads `Uint16Array` |
| `+64` | `uint32` | `regime` | `0 = corridor`, `1 = arena` |
| `+68 .. +79` | `12 B` | `reserved` | Padding zéro réservé aux évolutions rétrocompatibles |

### 3.3 Payloads `RGBA16F` Half-Float (`6 × 63 488 = 380 928 octets`)

Chaque variante occupe exactement **`62.0 KiB`** (`63 488 B`) sur disque :

1. **`sliceLutHalf`** : `256 × 4 × uint16` = **`2 048 B`** (`2.0 KiB`) — `uGiSliceLut` brute en IEEE-754 *half-float*.
2. **`vol1bHalf`** : `5 × 4 × (6 × 32) × 4 × uint16` = **`30 720 B`** (`30.0 KiB`) — volume `1-Bounce` (`packGiVolumeHalfFloat`, ordre mémoire `(((face * 32 + iz) * 4 + iy) * 5 + ix) * 4`, canal `.a = 1.0`).
3. **`vol2bHalf`** : `5 × 4 × (6 × 32) × 4 × uint16` = **`30 720 B`** (`30.0 KiB`) — volume `2-Bounce`.

$$\text{Total fichier} = 24 + 6 \times 80 + 6 \times (2\,048 + 2 \times 30\,720) = 504 + 380\,928 = \mathbf{381\,432\text{ octets}\;(372.5\text{ KiB})}$$

### 3.4 Parsing zero-copy & défense en profondeur ([giBinary.js](../../src/graphics/giBinary.js))

`parsePrebakedGiBinary` valide le `magic`, la `version`, les bornes de `count`, le checksum `payloadFnv1a` et l'alignement pair de chaque offset (`validateIbgiSliceBounds`), puis crée des **vues `Uint16Array` directes sur l'`ArrayBuffer`** (`0` copie, `< 0.5 ms` sur ARM). En cas de binaire tronqué ou corrompu (testé par fuzzing *property-based* `task security:fuzz:js`), le parseur lève une erreur interceptée proprement par `giSystem.js` qui retombe sur `GI Off` sans bloquer le jeu.

---

## 4. Stockage GPU WebGL2 & Sampling 4-Fetch (`Data3DTexture` + `uGiSliceLut`)

Sur GPU mobile TBDR (`Mali-G610 MC4`), la première implémentation (`DataArrayTexture 5×4×192` + `2 texelFetch` LUT) exigeait **8 fetches par pixel** (`2` LUT + `2 × 3` couches $Z$ + interpolation manuelle + branchements de wrap), provoquant `-10` à `-23 FPS` en fragment shader. La refonte **Phase G** (`src/graphics/giSystem.js`) divise le nombre de fetches par **`2`** (**`8 → 4`**) et supprime **100 % des branchements** grâce à trois transformations CPU one-shot au chargement de variante :

![Layout GPU WebGL2 : Data3DTexture 5x4x198 et uGiSliceLut 258x1](/images/gi/gi-data3d-wrap-packing.svg)

### 4.1 Astuce #1 — Repack `5×4×192 → 5×4×198 Data3DTexture` (`packGiVolume3dWithWrap`)

Une `DataArrayTexture` ne filtre jamais entre deux couches $Z$ adjacentes. Une `Data3DTexture` (`sampler3D`, 100 % core WebGL2) effectue en revanche **l'interpolation trilinéaire `(X, Y, Z)` en un seul fetch matériel** — à condition d'empêcher la tranche `31` d'une face de baver sur la tranche `0` de la face suivante, tout en assurant la continuité périodique `tranche 31 ↔ tranche 0` à la couture `355 m`.

`packGiVolume3dWithWrap` résout les deux problèmes d'un coup en ajoutant **`1` tranche de garde par face** (`32 + 1 = 33` tranches, soit `6 × 33 = 198` couches au total, **`30.94 KiB`** VRAM) :

- Chaque face $f \in \{0,\dots,5\}$ occupe le bloc `[33f .. 33f + 32]` ; la couche `33f + 32` est la **copie exacte de la couche `33f + 0`**.
- Dans le shader, l'indice continu est `izF = mod(uZ * 32.0 + 31.5, 32.0) ∈ [0, 32)`.
- La coordonnée normalisée 3D vaut `R = (33f + 0.5 + izF) / 198.0`, ce qui confine le centre d'échantillonnage dans l'intervalle **`[33f + 0.5, 33f + 32.5)`** :
  - Pour `izF ∈ [0, 31]`, le GPU interpole entre deux tranches intérieures de la face $f$.
  - Pour `izF ∈ [31, 32)` (traversée de la couture `355 m`), le GPU interpole nativement entre la tranche `31` et la tranche de garde `32` (`= copie de 0`).
  - L'échantillon ne franchit **jamais** `33f + 32.5` → **fuite inter-faces mathématiquement impossible**.

### 4.2 Astuce #2 — Dépliage monotone `uGiSliceLut 256×1 → 258×1` (`packLinearSliceLutHalf`)

Dans le binaire `IBGI`, `.r` (`uZ`) reboucle brutalement de `0.99 → 0.01` au passage de la couture, ce qui empêchait le filtrage linéaire matériel (un `LinearFilter` aurait interpolé `0.50` au lieu de `0.00` !).

`packLinearSliceLutHalf` déplie `.r` de façon **monotone** (ajoutant `+1.0` au saut de période) et ajoute **`2` texels de garde** aux extrémités (`258 × 1` `RGBA16F`, **`2.02 KiB`** VRAM) :
- Texel `0` (garde gauche) = copie du bin `255` avec `uZ - 1.0`.
- Texel `257` (garde droite) = copie du bin `0` avec `uZ + 1.0`.

Un unique `textureLod(uGiSliceLut, vec2((sCanon * 256.0 + 1.0) / 258.0, 0.5), 0.0)` matériel suivi de `fract(sl.r)` remplace les `2 texelFetch` et le branchement de wrap.

### 4.3 Listing GLSL exact (`evalPrecomputedGi` · [src/graphics/giSystem.js](../../src/graphics/giSystem.js))

```glsl
vec3 evalPrecomputedGi( vec3 worldPos, vec3 worldNormal ) {
  // 1) Coordonnée canonique périodique sCanon ∈ [0, 1) sur la période 355 m
  float sCanon = fract( ( worldPos.z - uGiScrollZ + 310.0 ) * ( 1.0 / 355.0 ) );

  // 2) Fetch #1 : LUT 1D linéaire (258×1 RGBA16F) -> uZ, centerX, deckY, halfW
  vec4 sl = textureLod( uGiSliceLut, vec2( ( sCanon * 256.0 + 1.0 ) * ( 1.0 / 258.0 ), 0.5 ), 0.0 );
  float uZ = fract( sl.r );

  // 3) Coordonnée latérale X curviligne (5 colonnes -> centre texels [0.1 .. 0.9])
  float xNorm = clamp( ( worldPos.x - ( sl.g - sl.a ) ) / max( 2.0 * sl.a, 1.0 ), 0.0, 1.0 );
  float uX = xNorm * 0.8 + 0.1;

  // 4) Coordonnée verticale Y non uniforme sans branchement (4 strates -> [0.125 .. 0.875])
  float yRel = worldPos.y - uGiParams.z;
  float y0 = uGiYParams.x;
  float y1 = sl.b * uGiYParams.y;
  float y2 = max( y1 + 1.5, sl.b - uGiYParams.z );
  float y3 = uGiYParams.w;
  float yIdx = clamp( ( yRel - y0 ) / max( y1 - y0, 0.01 ), 0.0, 1.0 )
             + clamp( ( yRel - y1 ) / max( y2 - y1, 0.01 ), 0.0, 1.0 )
             + clamp( ( yRel - y2 ) / max( y3 - y2, 0.01 ), 0.0, 1.0 );
  float uY = yIdx * 0.25 + 0.125;

  // 5) Fetches #2, #3, #4 : 3 lectures trilinéaires matérielles (Ambient Cube HL2)
  float izF = mod( uZ * 32.0 + 31.5, 32.0 );
  vec3 n  = normalize( worldNormal );
  vec3 n2 = n * n;
  const float INV_GI_D = 1.0 / 198.0;
  vec3 cX = textureLod( uGiVolume, vec3( uX, uY, ( ( n.x >= 0.0 ? 0.5   : 33.5  ) + izF ) * INV_GI_D ), 0.0 ).rgb;
  vec3 cY = textureLod( uGiVolume, vec3( uX, uY, ( ( n.y >= 0.0 ? 66.5  : 99.5  ) + izF ) * INV_GI_D ), 0.0 ).rgb;
  vec3 cZ = textureLod( uGiVolume, vec3( uX, uY, ( ( n.z >= 0.0 ? 132.5 : 165.5 ) + izF ) * INV_GI_D ), 0.0 ).rgb;
  return cX * n2.x + cY * n2.y + cZ * n2.z;
}
```

### 4.4 Paire VRAM constante zéro-GC & verrouillage de phase double-ancre

- **Paire GPU unique (`32.95 KiB` constants)** : le runtime alloue une seule paire `(activeVolumeTex 5×4×198, activeSliceLutTex 258×1)` et deux tableaux scratch persistants (`volume3dScratch`, `sliceLutScratch`). Changer de secteur (`S1→S2→S3`), basculer `corridor ↔ arena` ou switcher `1-Bounce ↔ 2-Bounce` recharge les buffers sur place sans allouer d'objet ni de texture GPU (`0` allocation GC, `0` leak VRAM).
- **Verrouillage de phase (`0.000 m` de dérive)** : le couloir défile en continu sur des milliers de mètres (`worldScrollZ > 5 000 m`), alors que le volume GI est périodique sur `355 m`. Pour éviter toute dérive flottante ou téléport au wrap, `pickGiPhaseAnchorPair` (partagé entre le baker et le runtime) choisit **deux décors périphériques** situés au-delà de `ARENA_CLEAR_HALF_X = 42 m` et séparés d'environ `~177 m` (`seastack` S1, `canyoncliff` S2, `junglebank` S3). À chaque frame, l'ancre se trouvant dans l'intérieur sûr `[-298, +33]` et n'ayant pas wrappé (`!slot.wrappedThisTick`) fournit directement `uGiScrollZ = renderZ(anchor, alpha) - bakedAnchorZ`.

---

## 5. Couplage PBR Three.js, Tiers Compilés (`Vertex` vs `Frag 4F`) & Presets

La GI s'injecte dans le hook partagé `applyAmbientOcclusion` de [src/graphics/materials.js](../../src/graphics/materials.js) sur `#include <aomap_fragment>`, partagé par tous les `MeshStandardMaterial` (Arwing, 9 ennemis, 3 boss, décors) avec **`0` draw call supplémentaire**.

![Couplage PBR dans aomap_fragment et tiers compilés Vertex vs Fragment](/images/gi/gi-pbr-coupling-vertex-vs-frag.svg)

### 5.1 Séparation énergétique stricte dans `#include <aomap_fragment>`

1. **Éclairage direct (Soleil)** : `directDiffuse` et `directSpecular` sont modulés uniquement par les [Ombres Statiques & Boss](./static-shadows.md) (`_staticShadow`) et le micro-shadowing AO (`0.34`). La GI ne les touche pas.
2. **Spéculaire indirect (`PMREM scene.environment`)** : `indirectSpecular` (reflets métalliques du ciel/horizon) est intégralement préservé et modulé par `computeSpecularOcclusion(dotNV, ao, roughness)`.
3. **Diffus indirect (`IBGI v2`)** : la GI remplace **`78 %`** (`GI_DEFAULT_MIX = 0.78`) du diffus indirect plat (`HemisphereLight` + base diffuse IBL) **avant** la multiplication par l'[Ambient Occlusion 3 couches](./ambient-occlusion-pbr.md) :
   ```glsl
   reflectedLight.indirectDiffuse = mix(
     reflectedLight.indirectDiffuse,
     _giIrrad * material.diffuseColor * uGiParams.x,
     clamp( uGiParams.y, 0.0, 1.0 )
   );
   reflectedLight.indirectDiffuse *= ambientOcclusion;
   ```
   Conserver **`22 %`** de la `HemisphereLight` plate garantit un plancher anti-noir absolu dans les cavités extrêmes et lisse naturellement les transitions de crossfade entre biomes (`biomeMix` / `jungleMix`).

### 5.2 Audit empirique du couplage `GI × AO` sous tabliers (`task probe:gi`)

Une matrice factorielle WebGL2 2×2 (`(GI Off / 2B) × (AO Off / Full)`) sur vues figées sous les tabliers `S1 oilrig`, `S2 bridge` et `S3 junglearch` (masque cavités PBR neutres extrait du buffer `ao_debug`, `AO < 0.76` ; `scripts/lib/gi_ao_audit.mjs`) vérifie l'absence de double-occlusion destructrice :

| Secteur (tablier) | Pixels cavité (`AO < 0.76`) | `P10` Luma `AO seul → GI×AO` (`↑`) | Noirs écrasés `< 15/255` `AO seul → GI×AO` (`↓`) | Chroma `AO seul → GI×AO` (`↑`) | Ratio double-occlusion `L(GI×AO) / min(L_GI, L_AO)` (`↑`) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **S1** (`oilrig`) | `9 748` (`16.92 %`) | `15.65 → 21.74` | `8.73 % → 0.46 %` (`-8.27 pp`) | `7.86 → 10.54` | `1.025` | **Sain** *(rebond océan relève les cavités)* |
| **S2** (`bridge`) | `2 806` (`4.87 %`) | `4.58 → 4.86` | `55.88 % → 54.78 %` (`-1.10 pp`) | `7.30 → 7.17` | `1.019` | **Sain** *(sous-face acier sombre déjà `51.96 %` à `GI=0, AO=0`)* |
| **S3** (`junglearch`) | `7 145` (`12.40 %`) | `23.66 → 29.66` | `0.49 % → 1.44 %` (`+0.95 pp`) | `17.23 → 19.90` | `1.010` | **Sain** *(rebond canopée préservé)* |

L'invariant `giAoNoExcessiveCrush` verrouille automatiquement ces seuils (`GI_AO_AUDIT_SPEC`) dans `task probe:gi` : aucune atténuation artificielle de l'AO sur la part GI n'est nécessaire dans `materials.js`.

### 5.3 Compilation conditionnelle (`#ifdef`) & matrice des presets

Sur GPU mobile Mali Valhall, déclarer un `sampler3D` inutilisé dans un fragment shader suffit à augmenter la pression sur les registres et réduire l'occupation des warps. `resolveGiShaderMode` pilote donc **4 tiers compilés distincts** via `mat.defines` (`syncGiMaterialDefines` dans `materials.js`), verrouillés à **`0` doublon GLSL** :

| Preset (`src/core/settings.js`) | `giMode` | `giQuality` | Tier GLSL compilé | Coût fragment GI | Raison architecturale |
| :--- | :---: | :---: | :--- | :---: | :--- |
| **`ULTRA`** | `2` (`2-Bounce`) | `2` (`Frag 4F`) | `#define USE_GI_FRAG` | `4` fetches / pixel | Précision maximale par pixel sur grands triangles (Desktop / GPU puissants). |
| **`HIGH`** | `2` (`2-Bounce`) | `1` (`Vertex`) | `#define USE_GI_VERTEX` | **`0` fetch fragment** | Conserve le `2-Bounce` complet en évaluant `evalPrecomputedGi` par sommet (`vGiIrrad`), `-35 %` burst Mali S3 (`SSIM = 0.9886–0.9995`). |
| **`BALANCED`** | `1` (`1-Bounce`) | `1` (`Vertex`) | `#define USE_GI_VERTEX` | **`0` fetch fragment** | Volume `1-Bounce` + Vertex GI pour maintenir `> 69 FPS` sur S3 Amazon mobile. |
| **`PERFORMANCE`** | `1` (`1-Bounce`) | `1` (`Vertex`) | `#define USE_GI_VERTEX` | **`0` fetch fragment** | Même coût runtime zéro-fragment. |
| **`MOBILE`** | `1` (`1-Bounce`) | `1` (`Vertex`) | `#define USE_GI_VERTEX` | **`0` fetch fragment** | Préserve **`101–116 FPS`** sur Redmi Note 13 Pro+ 5G (120 Hz). |
| **GI Off (`F3` / `F7`)** | `0` (`Off`) | — | Aucun `#define` GI | **`0` ALU / `0` registre** | Restaure 100 % de l'occupation Valhall (`+11.8` à `+13.9 FPS` mesurés sur Mali-G610). |

---

## 6. Preuves Visuelles WebGL2 Live & Diagnostic (`F7` GI Inspector)

Toutes les captures ci-dessous proviennent directement du moteur WebGL2 live (`task probe:gi`, Vulkan `1280×720`, servi sans cache via `./scripts/serve.sh`).

### 6.1 Secteur 01 — Iron Bastion : Effet PBR, Irradiance pure & Grille Curviligne

Sous le tablier massif des portiques `oilrig`, la GI coupe la lumière zénithale (`+Y`) tout en renvoyant le rebond bleu-vert de l'océan (`-Y`) sur la sous-face du tablier et les piliers :

| GI Off (`HemisphereLight` plate) | GI 2-Bounce (`PBR Final`) |
| :---: | :---: |
| ![S1 GI Off](/images/gi/s1-gi-off.webp) | ![S1 GI 2-Bounce](/images/gi/s1-gi-on.webp) |

| Vue Debug `Irradiance` (`uGiDebug = 1`) — $L_{\text{avg}}(\mathbf{n})$ pure | Vue Debug `Slice Grid` (`uGiDebug = 3`) — Maillage curviligne `5×4×32` |
| :---: | :---: |
| ![S1 Irradiance RGB](/images/gi/s1-gi-irrad.webp) | ![S1 Curvilinear Slice Grid](/images/gi/s1-gi-grid.webp) |

### 6.2 Secteur 02 — Red Canyon : *Color Bleeding* Ocre (`-Y`) vs Voûte Bleue (`+Y`)

La vue `Irradiance` expose immédiatement la directionnalité de l'*Ambient Cube* : la sous-face du pont capte le rebond chaud ocre/terracotta du canyon (`-Y`), tandis que les crêtes supérieures des falaises et le dessus de l'Arwing reçoivent le ciel bleu froid (`+Y`) :

| GI Off | GI 2-Bounce (`PBR Final`) | `Irradiance` RGB pure (`uGiDebug = 1`) |
| :---: | :---: | :---: |
| ![S2 GI Off](/images/gi/s2-gi-off.webp) | ![S2 GI 2-Bounce](/images/gi/s2-gi-on.webp) | ![S2 Irradiance](/images/gi/s2-gi-irrad.webp) |

### 6.3 Secteur 03 — Guiana Amazon : Rebond Canopée Verte & Rivière

Au cœur des `60 692` triangles de feuillage et berges, la face `-Y` et les faces latérales captent la teinte verte de la canopée et les `11` lanternes HDR (`cabinLantern`), ancrant le pont `junglearch` et les piliers dans le biome :

| GI Off | GI 2-Bounce (`PBR Final`) | `Irradiance` RGB pure (`uGiDebug = 1`) |
| :---: | :---: | :---: |
| ![S3 GI Off](/images/gi/s3-gi-off.webp) | ![S3 GI 2-Bounce](/images/gi/s3-gi-on.webp) | ![S3 Irradiance](/images/gi/s3-gi-irrad.webp) |

### 6.4 Inspecteur GI `F7` : Sondes 3D, BVH Live, Émetteurs HDR & Bi-Régime `ARENA`

L'Inspecteur `F7` ([giInspector.js](../../src/graphics/giInspector.js), [giInspectorPanel.js](../../src/ui/giInspectorPanel.js), 100 % *lazy*, zéro coût fermé) permet d'auditer en direct les `640` sondes, le BVH triangles en `LineSegments` 1-DC, les sphères d'émetteurs HDR orange, la bascule `[CORRIDOR] ↔ [ARENA]` et l'erreur radiométrique **`Arwing ΔE`** (comparaison en espace `YCoCg` entre la grille GPU et un raytracing BVH *Ground Truth* 64 rayons tiré à la position exacte du vaisseau) :

| S2 `[CORRIDOR]` — Sondes + BVH + Émetteur HDR (`SMAPE_Y 2.89%`) | S3 `[CORRIDOR]` — `60 692` tris · `11` Émetteurs · `Reloc 17` | S1 `BOSS_COMBAT [ARENA]` — `0` portique / `0` émetteur (`SMAPE_Y 1.21%`) |
| :---: | :---: | :---: |
| ![F7 S2 Corridor](/images/gi/f7-s2-bvh-probes-irrad.webp) | ![F7 S3 Corridor](/images/gi/f7-s3-corridor-inspector.webp) | ![F7 S1 Boss Arena](/images/gi/f7-s1-boss-arena.webp) |

### 6.5 Guide des 5 vues Shader Debug (`F7` / `evalGiDebugColor`)

| Mode `uGiDebug` | Nom dans `F7` | Formule affichée (`giSystem.js`) | Ce qu'il permet de diagnostiquer |
| :---: | :--- | :--- | :--- |
| `0` | **`PBR Final`** | Sortie PBR complète | Rendu joueur normal (`#ifdef USE_GI_DEBUG` non compilé). |
| `1` | **`Irradiance`** | `giIrrad` | Radiance incidente brute $L_{\text{avg}}(\mathbf{n})$ (valide la directionnalité des 6 faces et l'absence de couture `355 m`). |
| `2` | **`GI × AO`** | `giIrrad * ambientOcclusion` | Vérifie la synergie entre macro-ombrage GI (portiques) et micro-cavités AO L1/L2. |
| `3` | **`Slice Grid`** | Isolignes `(uX, yIdx, izF)` + cyan/ambre | Visualise l'alignement réel des `32` tranches adaptatives et du pincement `uGiSliceLut` sur les portiques. |
| `4` | **`Δ vs Hemi`** | `abs(giIrrad * albedo - flatIndirect) * 2.5` | Met en évidence exactement où la GI apporte un gain visuel par rapport à l'ancienne `HemisphereLight` plate. |

---

## 7. Commandes Taskfile & Références croisées

```bash
task gi:bake               # Pré-baker offline assets/gi/sectors.gi.bin (IBGI v2 · 6 variantes · 372.5 KiB)
task gi:bake:check         # Vérifier en CI le checksum FNV-1a + sourceHash SSOT (0 dérive)
task gi:bench:bvh          # Audit BVH triangles réels Three.js + temps bake 1B/2B + NEE HDR
task play:gi-debug         # Lancer le jeu avec l'Inspecteur GI F7 ouvert (sondes, BVH, ΔE live)
task probe:gi              # Sonde WebGL2 live (SSIM, FLIP, ΔE, verrou phase S2, cinématiques boss ARENA)
task perf:gi               # Benchmark GPU Vulkan Desktop A/B (GI Off vs 1-Bounce vs 2-Bounce)
task perf:gi:adb           # Benchmark GPU Android ADB 120 Hz (Brave · Redmi Note 13 Pro+ 5G · Mali-G610)
```

> **Articles liés** :
> - [Placement des Sondes GI dans $\Omega$ (Géométrie Curviligne & Scoring $J_{v2}$)](./placement-sondes-gi-omega.md)
> - [ADR-0001 — GI bi-régime `IBGI v2`, verrouillage de phase SSOT & refonte F7](../adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh.md)
> - [Boucle & Rendu WebGL2](./boucle-et-rendu-webgl2.md) · [Ambient Occlusion PBR (3 Couches)](./ambient-occlusion-pbr.md) · [Ombres Portées Statiques](./static-shadows.md)
> - [Labo 3D : Cartographie Spatio-Temporelle ($\Omega$)](../labo/cartographie-spatiotemporelle-3d.md) · [Commandes Taskfile](../reference/commandes-taskfile.md)
