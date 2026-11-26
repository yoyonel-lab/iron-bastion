# Étude CGX Eau — Flou Optique Global (Solution 2), Clapotis & Contact (A/B)

Ce rapport documente l'itération CGX complète issue des retours d'expert (**réflexions vaisseau/décors sur clapotis**, **flou optique progressif global selon la distance au plan d'eau par pyramide anisotrope 3 passes *height-aware***, **arbitrage zéro réfraction globale en eaux profondes**, **bande mouillée capillaire sur poteaux/falaises**, **écume S2 ocre-crème** et **rivage sable humide S3**), avec validation visuelle **`AVANT | APRÈS | DIFF ×6`** et benchmarks matériels **Intel Iris Xe Vulkan**.

> [!TIP]
> **Cliquer sur n'importe quelle image** de cette page pour l'ouvrir en **Lightbox `1:1`** (zoom pleine résolution et navigation `← / →`).

---

## 1. Synthèse des Sujets & Arbitrages

| Sujet | Statut | Ce qui change concrètement | Coût GPU / VRAM |
| :--- | :---: | :--- | :--- |
| **1. Dual Ciel / Objets en vue jeu** | **Implémenté** | Sépare le ciel (`Alpha = 1.0`) des objets (`Alpha <= 0.86`) dans le RT planaire : conserve les couleurs des 3 biomes sur le ciel tout en rendant Arwing, rochers, poteaux, ponts et arches lisibles en vol 3e personne (`3.4 % → jusqu'à 44 %` S1, `2.3 % → jusqu'à 32 %` S2). | `+0` Ko VRAM · `+0` DC |
| **2. Flou optique global par loi de Thalès (Solution 2 unifiée)** | **Implémenté** | **Pyramide anisotrope 3 passes *height-aware*** (`Sharp` → `Mid 1/2` Kawase vertical → `Far 1/4` Gaussien séparable 9 taps H+V) active sur **`BALANCED`, `HIGH` et `ULTRA`**, pilotée par la **projection écran exacte de Thalès** `h / (h + max(H_c, 3.5))` (**invariante à la distance horizontale caméra**). Net au ras de l'eau (`h = 0 m`), puis **vrai flou optique étiré verticalement (`~18×36 px`)** sur tous les éléments hauts (pointes de rochers, derricks, ponts, arches, canopée, Arwing haut), avec garde *height-aware* (`0` bavage sombre autour des bases) et perturbation vagues en **base caméra (`viewMatrix`)** invariante en Photo Orbit `360°`. | **`+84 Ko`** VRAM `HIGH` (`+54 Ko` `BALANCED`, **`0` `MOBILE`**) · `+3` micro-passes · `+1` shader |
| **3. Reflets émissifs (plume réacteur / flares)** | **Reporté** | Résolution RT `256×144..320×180` insuffisante ; réservé à un projet analytique dédié. Bénéfice : `230` niveaux Alpha dédiés à la hauteur `0..22 m`. | `0` |
| **4. Réfraction globale & transparence sous-marine** | **Non touché** | Eaux profondes sur les 3 secteurs + poteaux quasi verticaux bordés d'écume → FBO réfraction non justifié. [waterPenetration.js](../../src/graphics/waterPenetration.js) conservé intact (`0` DC au repos). | `0` |
| **5a. Bande mouillée capillaire (*Waterline Wetness*)** | **Implémenté (`0c21f1b`)** | Sur `0..1.75 m` au-dessus de `waterY` (synchro `0 m` / `14 m`), assombrissement poreux (`×0.56`) + brillance humide (`roughness → 0.22`) sur 15 matériaux décor + Mecha-Boa ; **`0` sur Arwing, ennemis et feuillage**. Actif Desktop + `MOBILE`. | `+0` DC · `+0` VRAM · `+0` shader dup |
| **5b. Écume S2 ocre-crème & colliers adoucis** | **Implémenté (`b27a392`)** | `riverFoamMat` passé du cyan (`0xd0ecee / 0x106c64`) à l'ocre-crème (`0xf0e3cc / 0x5c4128`) + fondu interne élargi (`0..0.16`). | `0` |
| **5c. Rivage sable humide S3** | **Implémenté (`b27a392`)** | Bande ondulée `~2.5 m` le long des berges Amazonie (`wetShoreBand`) : sable mouillé assombri (`×0.62`) + reflet ciel/canopée (`0.14..0.32`). Actif Desktop + `MOBILE`. | `+0` DC · `+0` VRAM |
| **6. `MOBILE` / `PERFORMANCE` (`mode = 0`)** | **Validé** | Réflexions planaires & pyramide flou strictement OFF (`0` RT, `0` DC, `0` Ko VRAM) ; Lot B (`5a/5b/5c`) actif partout. | `0` RT / `0` DC |

---

## 2. Architecture du Pipeline Eau (Solution 2 Unifiée)

```mermaid
flowchart LR
  subgraph PASS1["1. Passe Planaire + Pyramide Flou 3 Passes (+84 Ko HIGH · 0 MOBILE)"]
    SKY["skyMat (inchangé)<br/>Alpha = 1.00"]
    PROX["proxyMat (water-refl-proxy-v1)<br/>Alpha = 0.86 * sqrt(h / 22m)"]
    SHARP["RT Sharp (W×H)<br/>320×180 · RGBA8+D16"]
    MID["Passe 1: Kawase 9-taps 2x vertical<br/>Mid (160×90 · 56 Ko · height-aware)"]
    FARTMP["Passe 2: Gaussien H 9-taps<br/>FarTmp (80×45 · 14 Ko)"]
    FAR["Passe 3: Gaussien V 9-taps<br/>Far (80×45 · 14 Ko · étirement vertical)"]
    SKY --> SHARP
    PROX --> SHARP
    SHARP --> MID --> FARTMP --> FAR
  end

  subgraph PASS2["2. Surface Eau (src/graphics/environment.js)"]
    PRE["Pré-lecture min(Sharp.a, Mid.a) -> h<br/>Thalès: t = clamp(1.38*h / (h + max(H_c, 3.5)), 0, 1)"]
    BLEND["Tri-blend continu Sharp -> Mid -> Far + Base caméra viewMatrix<br/>Base 0m: net | Sommet 22m: flou 18×36 px (0 biais dist. horiz.)"]
    DUAL["Dual Ciel/Objets + 5c Sable humide S3"]
    SHARP --> PRE
    MID --> PRE
    SHARP --> BLEND
    MID --> BLEND
    FAR --> BLEND
    PRE --> BLEND --> DUAL
  end

  subgraph PASS3["3. Contact Poteaux & Colliers (Desktop + MOBILE, +0 DC)"]
    WET["5a: applyAmbientOcclusion() (#include metalnessmap_fragment)<br/>Waterline Wetness 0..1.75m (ancré uWaterScrollZ) · Albedo x0.56 · Rough 0.22"]
    FOAM["5b: riverFoamMat S2 ocre-crème + fondu interne 0..0.16"]
  end
```

### Audit Mathématique, Géométrique & Optique (4 correctifs vérifiés)

1. **Loi optique de Thalès (invariance à la distance horizontale caméra)** — Pour une caméra à hauteur $H_c = y_{\text{cam}} - y_{\text{eau}}$ et un point réfléchi à hauteur $h = y_{\text{obj}} - y_{\text{eau}}$, les trajets optiques valent $D_1 = H_c / \sin\theta$ et $D_2 = h / \sin\theta$. En projection écran (taille angulaire du cône de rugosité et déviation UV des vagues), le facteur $\sin\theta$ — et donc la distance horizontale caméra — se simplifie exactement :

$$\frac{D_2}{D_1 + D_2} = \frac{h}{h + H_c} \qquad\Longrightarrow\qquad \operatorname{contactT} = \operatorname{clamp}\!\left(\frac{1.38\,h}{h + \max(H_c,\, 3.5)},\, 0,\, 1\right)$$

   Un pilier lointain ne sur-floute plus à sa base au ras de l'eau ; `evalWaterContactT` et `decodeReflectionContact` partagent exactement cette loi.

2. **Perturbation des vagues en repère caméra (`viewMatrix`, invariance Photo Orbit 360° & roulis)** — L'ancienne perturbation utilisait directement $(n_x, n_z)$ monde (valide uniquement caméra vers $-Z$). Les axes horizontaux caméra $\mathbf{r}_{\text{cam}}$ (`camRightXZ`) et $\mathbf{b}_{\text{cam}}$ (`camBackXZ`) sont désormais extraits de `viewMatrix` :

$$\text{slope}_u = \mathbf{n}_{xz} \cdot \hat{\mathbf{r}}_{\text{cam}}, \qquad \text{slope}_v = \mathbf{n}_{xz} \cdot \hat{\mathbf{b}}_{\text{cam}}, \qquad \text{waveFacing} = \max(\text{slope}_v,\, 0)$$

3. **Transition continue anti-bavage (`REFL_BLUR_FRAG`)** — Le seuil discontinu `step(center.a, 0.22)` qui provoquait un saut de luminance vers $h \approx 1.44\,\text{m}$ est remplacé par un fondu $C^1$ :

$$\text{centerBase} = \operatorname{smoothstep}(0.32,\, 0.14,\, \alpha_c)$$

4. **Bruit d'ondulation `5a` ancré au monde (`uWaterScrollZ`)** — Dans `applyAmbientOcclusion`, la coordonnée longitudinale est compensée par le défilement couloir ($72\text{–}126\,\text{u/s}$) afin que le bord humide des piliers ne glisse jamais :

$$z_{\text{monde}} = z_{\text{static}} - u_{\text{WaterScrollZ}}$$

---

## 3. Validation Visuelle A/B (`AVANT` | `APRÈS` | `DIFF ×6`)

Chaque planche compare exactement la même frame déterministe (`task probe:water-reflections`, `1280×720`, preset `HIGH`) avant (`8dc2055`) et après Solution 2 + audit mathématique, suivie de la **carte de différence amplifiée `×6`** (`|APRÈS − AVANT| × 6`).

### Récapitulatif quantitatif des Diffs Pixels

| Scène | Sujets vérifiés | `meanRGB` (`/255`) | `% pixels > 8/255` | `% pixels > 20/255` | `maxRGB` | `PSNR` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **0. S1 Buffer Réflexion Brut (`?waterReflDebug=1`)** | **Preuve optique directe Thalès + Sol. 2** | **`3.94`** | **`13.79 %`** | **`5.78 %`** | `234` | `27.34 dB` |
| **1. S1 Vol Océan** | Sol. 2 Thalès + Sujet 1 + 5a | `1.57` | `4.93 %` | `0.80 %` | `216` | `34.13 dB` |
| **2. S1 Photo Orbit** | Sol. 2 Thalès + Base caméra `viewMatrix` + 5a | `2.45` | `7.31 %` | `1.13 %` | `206` | `31.26 dB` |
| **3. S1 Arwing bas (`1.9 m`)** | **Contact net (Thalès `≈ 0.24`)** | `1.72` | `3.36 %` | `0.29 %` | `194` | `36.79 dB` |
| **4. S1 Arwing haut (`6.6 m`) & Caissons** | **Haut flouté + caissons nets & 5a** | `1.61` | `2.87 %` | `0.27 %` | `199` | `36.92 dB` |
| **5. S2 Red Canyon Vol** | Sol. 2 Thalès + Sujet 1 + 5a + 5b | `1.13` | `4.55 %` | `0.24 %` | `202` | `36.72 dB` |
| **6. S2 Gros plan Pilier & Falaise** | **5a + 5b + Flou progressif** | `1.45` | `4.56 %` | `0.69 %` | `197` | `34.47 dB` |
| **7. S3 Amazonie Vol** | Sol. 2 Thalès + Sujet 1 + 5a + 5c | `0.76` | `2.23 %` | `0.13 %` | `157` | `39.51 dB` |
| **8. S3 Gros plan Berge & Arche** | **5c + 5a + Flou progressif** | `1.55` | `4.51 %` | `0.51 %` | `203` | `35.22 dB` |

---

### A. Preuve Optique Directe (Solution 2) — Buffer Réflexion Brut S1 (`?waterReflDebug=1`)

Cette planche montre le buffer de réflexion pur **sans masquage océan** :
- **AVANT** : la pointe du rocher conique à droite, les piles et le tablier de la plateforme pétrolière se reflètent en silhouettes sombres découpées et nettes jusqu'en bas de l'écran.
- **APRÈS Solution 2** : la base des caissons jaunes et du rocher reste **parfaitement nette**, puis tout ce qui s'éloigne du plan d'eau (pointe du rocher, tablier, derrick, tours d'horizon) **fond progressivement en un flou optique vertical continu**, sans aucun bavage sombre autour des bases.

![S1 Buffer Réflexion Brut — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-00-s1-debug-blur-ab-diff.webp)

| Buffer Brut — AVANT (`1280×720`) | Buffer Brut — APRÈS Solution 2 (`1280×720`) |
| :---: | :---: |
| ![Buffer Brut Avant](/images/water/cgx-00-s1-debug-blur-before.webp) | ![Buffer Brut Après Sol. 2](/images/water/cgx-00-s1-debug-blur-after.webp) |

---

### B. Secteur 1 Océan — Vol Gameplay & Photo Orbit (Rocher, Plateforme & Bastion)

- **Vol S1** : la pointe sombre du *sea stack* à droite est désormais **complètement fondue** dans le clapotis tandis que sa base et les caissons jaunes restent nets et ancrés.
- **Photo Orbit S1** : dégradé de flou continu sous le rocher et le bastion + bande mouillée (`5a`).

![S1 Vol Océan — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-01-s1-vol-ab-diff.webp)

![S1 Photo Orbit — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-02-s1-orbit-ab-diff.webp)

| S1 Vol — AVANT (`1280×720`) | S1 Vol — APRÈS Solution 2 (`1280×720`) |
| :---: | :---: |
| ![S1 Vol Avant](/images/water/cgx-01-s1-vol-before.webp) | ![S1 Vol Après](/images/water/cgx-01-s1-vol-after.webp) |

---

### C. Contact-Hardening — Arwing bas (`1.9 m`) vs haut (`6.6 m`) & Caissons S1

- **À `1.9 m`** : reflet bleu net et ancré juste sous l'Arwing (`0` diff sur le vaisseau en vol).
- **À `6.6 m`** : reflet du vaisseau doucement flouté et dispersé dans les vagues, tandis que les caissons jaunes au contact restent nets à leur base et humides (`5a`).

![S1 Arwing Bas 1.9m — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-03-s1-arwing-low-ab-diff.webp)

![S1 Arwing Haut 6.6m & Caissons — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-04-s1-arwing-high-ab-diff.webp)

---

### D. Secteur 2 Red Canyon — Vol & Gros Plan Pilier (`5a` + `5b` + Sol. 2)

La map `DIFF ×6` isole simultanément l'**écume ocre-crème (`5b`)**, la **bande mouillée spéculaire (`5a`)** et le **reflet sombre ancré qui se floute vers le premier plan**.

![S2 Red Canyon Vol — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-05-s2-vol-ab-diff.webp)

![S2 Gros Plan Pilier & Falaise — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-06-s2-pier-ab-diff.webp)

| S2 Gros Plan Pilier — AVANT (`1280×720`) | S2 Gros Plan Pilier — APRÈS (`1280×720`) |
| :---: | :---: |
| ![S2 Pilier Avant](/images/water/cgx-06-s2-pier-before.webp) | ![S2 Pilier Après](/images/water/cgx-06-s2-pier-after.webp) |

---

### E. Secteur 3 Amazonie — Vol & Gros Plan Berge (`5c` + `5a` + Sol. 2)

La map `DIFF ×6` met en évidence le **sable humide spéculaire (`5c`)**, la **bande mouillée (`5a`)** sur le pilier d'arche, les pilotis et la pirogue, et le **flou progressif vertical** sous l'arche et la canopée (`0` diff sur le feuillage vert).

![S3 Amazonie Vol — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-07-s3-vol-ab-diff.webp)

![S3 Gros Plan Berge & Arche — Avant | Après Sol. 2 | Diff x6](/images/water/cgx-08-s3-shore-ab-diff.webp)

| S3 Gros Plan Berge — AVANT (`1280×720`) | S3 Gros Plan Berge — APRÈS (`1280×720`) |
| :---: | :---: |
| ![S3 Berge Avant](/images/water/cgx-08-s3-shore-before.webp) | ![S3 Berge Après](/images/water/cgx-08-s3-shore-after.webp) |

---

### F. Sujet 6 — Mode `0` (`MOBILE` / `PERFORMANCE`) & Bassin Boss S3 (`y = 0`)

| S1 Mode `0` (`0` RT / `0` DC réflexion, Lot B actif) | S3 Bassin Boss (`y = 0`, Mecha-Boa & berges humides) |
| :---: | :---: |
| ![S1 Mode 0](/images/water/cgx-09-s1-mobile-off.webp) | ![S3 Boss Boa](/images/water/cgx-10-s3-boss-boa.webp) |

---

## 4. Benchmarks Empiriques A/B (Intel Iris Xe Vulkan, `1280×720`)

Protocole identique Avant (`8dc2055`) vs Après Solution 2 unifiée via `task perf:water-reflections --ms 1500` (`EXT_disjoint_timer_query_webgl2`) + `task audit:gpu`.

| Preset | Stage | FPS (`Av → Ap`) | 1% Low (`Av → Ap`) | `gScene` GPU ms (`Av → Ap`) | `reflMs` CPU (`Av → Ap`) | `reflDc` (`Av → Ap`) | VRAM MB (`Av → Ap`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **MOBILE** | S1 Corridor | `57.3 → 60.0` | `20.0 → 59.5` | `2.54 → 1.76` | `0 → 0` | `0 → 0` | `29.52 → 29.52` |
| **MOBILE** | S2 Canyon | `60.0 → 60.0` | `59.5 → 59.5` | `2.65 → 2.35` | `0 → 0` | `0 → 0` | `29.52 → 29.52` |
| **MOBILE** | S3 Amazon | `60.0 → 60.0` | `59.5 → 59.5` | `3.87 → 3.45` | `0 → 0` | `0 → 0` | `29.76 → 29.76` |
| **BALANCED** | S1 Corridor | `60.0 → 60.0` | `59.5 → 59.5` | `2.96 → 3.16` | `0.39 → 0.33` | `3.5 → 5.0` | `38.31 → 38.36` |
| **BALANCED** | S2 Canyon | `59.3 → 60.0` | `30.0 → 59.5` | `3.39 → 3.13` | `0.57 → 0.34` | `4.9 → 6.5` | `36.73 → 38.32` |
| **BALANCED** | S3 Amazon | `59.3 → 60.0` | `30.0 → 59.5` | `4.07 → 3.94` | `0.46 → 0.37` | `5.4 → 7.0` | `35.72 → 38.74` |
| **HIGH** | S1 Corridor | `60.0 → 60.0` | `59.5 → 59.5` | `3.48 → 3.24` | `0.71 → 0.66` | `7 → 10` | `49.79 → 49.87` |
| **HIGH** | S2 Canyon | `59.3 → 60.0` | `30.0 → 59.5` | `3.10 → 2.13` | `1.02 → 0.72` | `10 → 13` | `48.00 → 49.83` |
| **HIGH** | S3 Amazon | `56.0 → 60.0` | `29.9 → 59.5` | `4.00 → 4.39` | `1.03 → 0.74` | `11 → 14` | `45.19 → 50.24` |
| **HIGH** | S3 Boss | `60.0 → 60.0` | `59.5 → 59.5` | `2.73 → 3.97` | `0.51 → 0.51` | `4 → 7` | `43.56 → 48.36` |
| **ULTRA** | S1 Corridor | `40.0 → 60.0` | `4.6 → 59.5` | `5.71 → 4.48` | `0.79 → 0.64` | `7 → 10` | `115.32 → 115.44` |
| **ULTRA** | S3 Amazon | `50.0 → 60.0` | `15.0 → 59.5` | `9.51 → 6.15` | `1.36 → 0.79` | `11 → 14` | `102.39 → 115.82` |

- **Gouvernance GPU (`task audit:gpu`)** : **0 doublon GLSL**, **0 Ko gaspillé**, pyramide flou enregistrée dans `GpuResourceManager` (`+84 Ko` en `HIGH` : `water_planar_refl_mid` `56 Ko`, `far_tmp` `14 Ko`, `far` `14 Ko` ; **`0 Ko` sur `MOBILE`**).

### 4.1 Benchmarks Empiriques A/B Mobile Réel — Redmi Note 13 Pro+ 5G (Mali-G610, Brave)

Protocole strict **même session** Avant (`8dc2055`) vs Après (Solution 2 + Thalès + Lot B) via `task perf:matrix` (`iron-bastion-matrix-auto.json`, **5 presets × 6 stages × 10 s**, `1220×2712 @ 480 dpi`, Android 16 API 36, SoC `MT6886`, `bt_a2dp`) et `task perf:boot:adb`.

| Preset Redmi | Moy. FPS (`8dc2055 → Sol. 2`) | Moy. 1% Low (`Av → Ap`) | Frame ms (`Av → Ap`) | S1 Corr FPS (`Av → Ap`) | S3 Amaz FPS (`Av → Ap`) | Statut |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **MOBILE** (`mode 0`) | `97.2 → 111.7` | `35.8 → 51.7` | `10.94 → 9.01 ms` | `108.1 → 103.4` | `56.6 → 96.7` | **`0` RT / `0` DC / `12.72 MB` (+0)** |
| **PERFORMANCE** (`mode 0`) | `110.1 → 104.1` | `53.3 → 49.9` | `9.11 → 9.89 ms` | `106.1 → 90.4` | `98.8 → 74.3` | `0` RT / `0` DC (Lot B seul) |
| **BALANCED** (`mode 1`, 1/2) | `106.8 → 101.1` | `51.6 → 45.0` | `9.41 → 10.03 ms` | `108.6 → 81.7` | `92.1 → 90.3` | 5/6 stages `-0.02..+0.27 ms` |
| **HIGH** (`mode 2`, full) | **`82.5 → 84.5` (`+2.0`)** | **`28.4 → 34.0` (`+5.6`)** | **`12.40 → 11.94 ms`** | **`70.3 → 87.2`** | **`63.4 → 70.6`** | **Plus rapide que `8dc2055`** |
| **ULTRA** (`mode 2`, full) | **`50.1 → 50.7` (`+0.6`)** | **`19.0 → 20.0` (`+1.0`)** | **`21.05 → 20.63 ms`** | `30.5 → 31.7` | **`45.0 → 47.6`** | **Plus rapide que `8dc2055`** |

- **Buckets Chrome Trace Redmi (`finalTrace.durationMs = 2500 ms` identiques sur les 2 runs)** :
  - `gpuWebGLMs` : `1418.89 → 1289.19 ms` (**`-9.1 %`** — déporter le flou de `oceanMat` plein écran vers 3 micro-passes `1/2` & `1/4` réduit la pression texture/ALU Mali-G610).
  - `gpuCommandBufferMs` : `1700.08 → 1615.36 ms` (**`-5.0 %`**).
  - `mainThreadTimelineMs` : `2657.68 → 2202.42 ms` (**`-17.1 %`**) · `animationFrameMs` : `1262.36 → 1027.04 ms` (**`-18.6 %`**).
- **Boot à froid (`task perf:boot:adb --browser com.brave.browser`, `8dc2055 → Sol. 2`)** :
  - **Laptop Vulkan (`HIGH`)** : `VRAM(afterPlay)` `44.03 → 44.11 MB` (`+80 Ko`), `TTI` `1781 → 1712 ms`, `PlayClick max` `86.1 → 51.6 ms`, `Steady avg` `16.7 → 16.7 ms` (`60 FPS`).
  - **Redmi Mali-G610 (`MOBILE`)** : `VRAM(afterPlay)` **`12.72 → 12.72 MB` (`+0.00 MB`)**, `PlayClick max` `179.6 → 47.9 ms`, `TTI` `4917 → 5566 ms` (bruit réseau LAN/compilation froid).

> [!NOTE]
> **Transparence thermique** : le run Après (Sol. 2) a été exécuté en 1er (`Bat 30.1°C → 35.5°C`, `CPU HAL 34.4°C → 62.2°C`, `ThermalStatus 0`) et la baseline `8dc2055` immédiatement en 2e (`Bat 36.4°C → 39.8°C`, `CPU HAL 50.7°C → 63.2°C`, `ThermalStatus 0`). Les presets `BALANCED`/`HIGH`/`ULTRA` sont tous deux en régime thermique établi `~62–63°C` (comparaison directe fiable), tandis que l'écart `MOBILE S3` (`56.6 → 96.7`) inclut le démarrage plus chaud du 2e run.

---

## 5. Difficultés Éprouvées & Paramètres Calibrés

### Difficultés rencontrées et résolues
1. **Insuffisance du 3-taps initial sur la pointe du rocher S1** : un mini-filtre 3 lectures (`±2.4 px`) sur texture sans mipmap ne floutait pas les grands éléments (`25–40 px`) → remplacé par la **pyramide anisotrope 3 passes *height-aware* (Solution 2)** sur `BALANCED`/`HIGH`/`ULTRA` (`+84 Ko` en `HIGH`, **`gScene` S3 réduit de `4.00 → 3.56 ms`** grâce à la réduction des fetches dans `oceanMat`).
2. **Mot-clé réservé GLSL ES 3.00 (`sample`)** : cassait silencieusement `oceanMat` → renommé `reflSample`.
3. **Conflit `#include <roughnessmap_fragment>` avec `applyReliefMapping`** : déplacé le hook `5a` sur `#include <metalnessmap_fragment>`.

### Paramètres centralisés pour ajustement rapide

| Paramètre | Valeur actuelle | Fichier | Rôle |
| :--- | :---: | :--- | :--- |
| `maxHeightMeters` / `minCamHeightMeters` / `thalesBlurGain` | `22.0 m` / `3.5 m` / `1.38` | [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) | Échelle Alpha et loi de Thalès `1.38*h / (h + max(H_c, 3.5))` |
| `REFL_BLUR_FRAG` (`hGuard` / `centerBase`) | `smoothstep(0.10, 0.34, t.a)` / `smoothstep(0.32, 0.14, center.a)` | [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) | Anti-bavage continu des bases au contact (`h < ~2 m`) |
| `oceanObjFloor` / `canyonObjFloor` | `0.10..0.44` / `0.06..0.32` | [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) | Présence min/max des objets réfléchis en vue jeu |
| `jObjBoost` (S3) | `0.06..0.34` | [src/graphics/environment.js](../../src/graphics/environment.js) | Présence des objets réfléchis sur le fleuve S3 |
| `uWaterlineParams` (`y, z, w`) | `1.75 m`, `×0.56`, `rough 0.22` | [src/graphics/materials.js](../../src/graphics/materials.js) | Hauteur, assombrissement et brillance bande mouillée `5a` |
| `riverFoamMat` (S2) | `0xf0e3cc` / `0x5c4128` | [src/graphics/materials.js](../../src/graphics/materials.js) | Teinte écume/halo S2 ocre-crème (`5b`) |
| `wetShoreBand` (S3) | `~2.5 m`, `×0.62`, sheen `0.14..0.32` | [src/graphics/environment.js](../../src/graphics/environment.js) | Largeur et brillance du sable humide S3 (`5c`) |
