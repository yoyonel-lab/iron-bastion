# Audit Visuel des Métriques Frontière RT **16 SPP** (±3 px) & Ombres Fines (≤ 5 px)

Pourquoi le `Match %` pleine image ne suffit pas à juger la qualité d'une shadow map, comment notre **Ground Truth Raytracé BVH `16 SPP` (4×4 AA) multi-thread** isole **uniquement** les frontières ombre↔lumière et les ombres fines, et les **30 preuves visuelles** comparant **Pré-PR #131 → PR #131 Corridor (`15.6 cm`) → POC Hero Focus `512²`**.

> [!TIP]
> **Reproduire localement** : lancez **`task probe:shadows:rt`** (`scripts/probe_shadows_rt.mjs` + `scripts/lib/bvhShadowRt.mjs`, `worker_threads` + `SharedArrayBuffer`, sorties dans `artifacts/shadows-rt/`).
>
> **Contexte & feuille de route ROI** : voir [Audit Ombres S1–S3, Ground Truth Raytracé (BVH) & Pistes d'Évolution](./ombres-raytracing-groundtruth-et-pistes.md) et [Ombres Portées Statiques, Boss Low-Poly & Poisson Stratifié IGN](./static-shadows.md).

---

## 1. Pourquoi des Métriques Centrées Frontière + Ground Truth `16 SPP` ?

1. **Le piège du `Match %` pleine image** : ~95 % des pixels d'une scène sont l'océan en plein soleil ou le cœur homogène d'une grande ombre — toutes les méthodes y ont déjà juste. Toute la qualité perçue (aliasing, marches d'escalier, disparition des barreaux de treillis ou des canots) se concentre sur les **frontières ombre↔lumière** et les **ombres fines (`≤ 5 px`)**.
2. **Pourquoi `16 SPP` (4×4 sous-pixels) au lieu de `1 SPP`** : à `1` rayon/pixel, le Ground Truth lui-même présente des marches d'échantillonnage écran `0`/`1` et pénalise injustement le lissage PCF. En tirant **`16` rayons stratifiés par pixel** (`4×4`), on obtient une vérité terrain **continue `[0.0 .. 1.0]`** lisse au sous-pixel.
3. **Calibration duale PBR / Eau** : en mode *Shadow Mask*, les matériaux PBR passent par `ACESFilmicToneMapping` (`0.537` ombré → `0.792` éclairé) alors que l'océan écrit en direct (`0.220` → `1.000`). Le raytracer exporte la fraction surface `mesh16` (`PBR` vs `Eau`) pour normaliser `glVis ∈ [0.0 .. 1.0]` séparément sur les deux surfaces → **zéro faux positif sur les ponts/hélipads éclairés**, et calcul exact de la **`Boundary MAE %`** continue (`|glVis − rt16|`).

---

## 2. Benchmark Multi-Thread BVH `16 SPP` (`worker_threads` + `SharedArrayBuffer`)

Mesuré empiriquement sur CPU hôte (**Intel Core i7-1355U**, `16 904` triangles opaques S1 corridor, `640×360 @ 16 SPP` ≈ `7.1 M` rayons/vue) :

| Étape / Mode | Direction | Mesuré | Gain | Verdict |
| :--- | :---: | :---: | :---: | :---: |
| Build BVH plat zero-GC (`src/core/triangleBvh.js`, `16 904` tris) | `↓` | **`21 ms`** | 1× par secteur | **Neutre (=)** |
| `1` vue `640×360` @ `16 SPP` — **1 thread** | `↓` | `4 138 ms` | Baseline | — |
| `1` vue `640×360` @ `16 SPP` — **10 workers (`SharedArrayBuffer`)** | `↓` | **`1 126 – 1 371 ms`** | **`3.09×` plus rapide** | **Progression (+)** |
| **Total 3 vues S1 @ `16 SPP` multi-thread** | `↓` | **`3.84 s`** | vs `~12.4 s` mono-thread | **Progression (+)** |

---

## 3. Légende Couleurs des Cartes Mesurées

| Couleur | Carte **Zones Mesurées RT 16 SPP** (`01`) | Carte **Erreur Frontière Continue ±3 px** (`03` / `05` / `07`) |
| :--- | :--- | :--- |
| **Blanc** | Contour exact sous-pixel `16 SPP` ombre↔lumière | — |
| **Or / Jaune** | **Ombres fines RT** (`≤ 5 px` : treillis, grue, câbles, canots) | — |
| **Bleu / Cyan clair** | **Bande Frontière RT** (`±3 px` autour du contour AA) | **Aliasing / Bavure (`FP`)** : WebGL2 trop sombre vs `16 SPP` (`diff < −0.18`) |
| **Rouge vif** | — | **Ombre disparue (`FN`)** : WebGL2 trop clair vs `16 SPP` (`diff > +0.18`) |
| **Vert** | — | **Match continu exact** (`|glVis − rt16| ≤ 0.18`) sur la bande frontière |
| **Gris sombre** | Intérieur trivial (océan vide / gros aplats — **100 % ignoré**) | Hors bande frontière (**100 % ignoré** par la métrique) |

---

## 4. Tableau Complet des Comparaisons vs Ground Truth **16 SPP** (Zone Héros Calibrée PBR + Eau)

| Vue Héros (pixels frontière RT) | Métrique | Dir. | Pré-PR #131 | PR #131 Corridor (`15.6 cm`) | POC Hero Focus `512²` | Gain POC vs PR #131 | Gain Cumulé | Verdict |
| :--- | :--- | :-: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. `s1_01_oilrig_v0`** (`48 457 px`) | **Boundary MAE continu** | `↓` | `11.4 %` | `9.6 %` | **`7.0 %`** | **`-27 %`** | **`-39 %`** | **Progression (+)** |
| | Erreur frontière binaire (`FN+FP`) | `↓` | `9.3 %` | `6.9 %` | **`5.0 %`** | **`-28 %`** | **`-46 %`** | **Progression (+)** |
| | Ombres fines perdues (continu / bin) | `↓` | `22.1 %` / `25.9 %` | `17.8 %` / `20.8 %` | **`13.1 %` / `16.8 %`** | **`-26 %` / `-19 %`** | **`-41 %` / `-35 %`** | **Progression (+)** |
| | *(Rappel pleine image : Match / IoU)* | `↑` | `96.26 %` / `93.45 %` | `97.21 %` / `95.10 %` | **`97.65 %` / `95.87 %`** | `+0.44 / +0.77 pt` | `+1.39 / +2.42 pt` | **Progression (+)** |
| **2. `s1_02_oilrig_v1`** (`42 812 px`) | **Boundary MAE continu** | `↓` | `15.8 %` | `13.5 %` | **`9.4 %`** | **`-30 %`** | **`-41 %`** | **Progression (+)** |
| | Erreur frontière binaire (`FN+FP`) | `↓` | `14.6 %` | `11.5 %` | **`8.2 %`** | **`-29 %`** | **`-44 %`** | **Progression (+)** |
| | Ombres fines perdues (continu / bin) | `↓` | `30.0 %` / `34.0 %` | `25.3 %` / `28.8 %` | **`17.8 %` / `21.9 %`** | **`-30 %` / `-24 %`** | **`-41 %` / `-36 %`** | **Progression (+)** |
| | *(Rappel pleine image : Match / IoU)* | `↑` | `94.98 %` / `91.56 %` | `95.84 %` / `93.00 %` | **`96.54 %` / `94.17 %`** | `+0.70 / +1.17 pt` | `+1.56 / +2.61 pt` | **Progression (+)** |
| **3. `s1_03_bastion`** (`46 093 px`) | **Boundary MAE continu** | `↓` | `12.5 %` | `10.6 %` | **`6.3 %`** | **`-41 %`** | **`-50 %`** | **Progression (+)** |
| | Erreur frontière binaire (`FN+FP`) | `↓` | `10.6 %` | `7.9 %` | **`4.9 %`** | **`-38 %`** | **`-54 %`** | **Progression (+)** |
| | Ombres fines perdues (continu / bin) | `↓` | `22.2 %` / `23.8 %` | `20.7 %` / `22.5 %` | **`12.5 %` / `16.7 %`** | **`-40 %` / `-26 %`** | **`-44 %` / `-30 %`** | **Progression (+)** |
| | *(Rappel pleine image : Match / IoU)* | `↑` | `95.61 %` / `91.67 %` | `96.92 %` / `94.10 %` | **`97.73 %` / `95.63 %`** | `+0.81 / +1.53 pt` | `+2.12 / +3.96 pt` | **Progression (+)** |

> [!NOTE]
> **Statut empirique** : **Empiriquement prouvé** sur Desktop Chromium Vulkan (`HIGH 1024×2048 DEPTH24` corridor + `512×512 DEPTH16` Hero Focus POC). La colonne *POC Hero Focus `512²`* correspond au prototype branche `feat/poc-hero-focus-shadow-slot` (`+0 KB` VRAM pic, `0 DC/frame` en approche, `0.3–1.7 ms` 1-shot au switch).

---

## 5. S1 Oil Rig v0 (Standard) — Ground Truth 16 SPP + 6 Vues + Lit

### Planche Synthétique 2×3 (`s1_01_oilrig_v0`)

![S1 Oil Rig v0 — Planche 2×3](/images/shadows/boundary-audit/s1_01_oilrig_v0_00_plate_2x3.webp)

### Ground Truth Raytracé BVH 16 SPP (4×4 AA · Référence Absolue)

![S1 Oil Rig v0 — Ground Truth 16 SPP](/images/shadows/boundary-audit/s1_01_oilrig_v0_00b_rt_groundtruth.webp)

### Masque des Zones Mesurées (RT 16 SPP)

![S1 Oil Rig v0 — Zones Mesurées RT](/images/shadows/boundary-audit/s1_01_oilrig_v0_01_rt_zones.webp)

### Pré-PR #131 (`MAE 11.4 %` · `Err 9.3 %` · `Fines perdues 25.9 %`)

![S1 Oil Rig v0 — Pré-PR #131 Mask](/images/shadows/boundary-audit/s1_01_oilrig_v0_02_pre_pr131_mask.webp)

![S1 Oil Rig v0 — Pré-PR #131 Erreur Frontière](/images/shadows/boundary-audit/s1_01_oilrig_v0_03_pre_pr131_err.webp)

### PR #131 Corridor `15.6 cm` (`MAE 9.6 %` · `Err 6.9 %` · `Fines perdues 20.8 %`)

![S1 Oil Rig v0 — PR #131 Mask](/images/shadows/boundary-audit/s1_01_oilrig_v0_04_pr131_mask.webp)

![S1 Oil Rig v0 — PR #131 Erreur Frontière](/images/shadows/boundary-audit/s1_01_oilrig_v0_05_pr131_err.webp)

### POC Hero Focus `512²` (`MAE 7.0 %` · `Err 5.0 %` · `Fines perdues 16.8 %`)

![S1 Oil Rig v0 — POC Hero Focus Mask](/images/shadows/boundary-audit/s1_01_oilrig_v0_06_poc_hero_mask.webp)

![S1 Oil Rig v0 — POC Hero Focus Erreur Frontière](/images/shadows/boundary-audit/s1_01_oilrig_v0_07_poc_hero_err.webp)

### Rendu Final En Jeu (Lit · POC Hero Focus `512²`)

![S1 Oil Rig v0 — Rendu Lit](/images/shadows/boundary-audit/s1_01_oilrig_v0_08_poc_hero_lit.webp)

---

## 6. S1 Oil Rig v1 (Flipped 180°) — Ground Truth 16 SPP + 6 Vues + Lit

### Planche Synthétique 2×3 (`s1_02_oilrig_v1`)

![S1 Oil Rig v1 — Planche 2×3](/images/shadows/boundary-audit/s1_02_oilrig_v1_00_plate_2x3.webp)

### Ground Truth Raytracé BVH 16 SPP (4×4 AA · Référence Absolue)

![S1 Oil Rig v1 — Ground Truth 16 SPP](/images/shadows/boundary-audit/s1_02_oilrig_v1_00b_rt_groundtruth.webp)

### Masque des Zones Mesurées (RT 16 SPP)

![S1 Oil Rig v1 — Zones Mesurées RT](/images/shadows/boundary-audit/s1_02_oilrig_v1_01_rt_zones.webp)

### Pré-PR #131 (`MAE 15.8 %` · `Err 14.6 %` · `Fines perdues 34.0 %`)

![S1 Oil Rig v1 — Pré-PR #131 Mask](/images/shadows/boundary-audit/s1_02_oilrig_v1_02_pre_pr131_mask.webp)

![S1 Oil Rig v1 — Pré-PR #131 Erreur Frontière](/images/shadows/boundary-audit/s1_02_oilrig_v1_03_pre_pr131_err.webp)

### PR #131 Corridor `15.6 cm` (`MAE 13.5 %` · `Err 11.5 %` · `Fines perdues 28.8 %`)

![S1 Oil Rig v1 — PR #131 Mask](/images/shadows/boundary-audit/s1_02_oilrig_v1_04_pr131_mask.webp)

![S1 Oil Rig v1 — PR #131 Erreur Frontière](/images/shadows/boundary-audit/s1_02_oilrig_v1_05_pr131_err.webp)

### POC Hero Focus `512²` (`MAE 9.4 %` · `Err 8.2 %` · `Fines perdues 21.9 %`)

![S1 Oil Rig v1 — POC Hero Focus Mask](/images/shadows/boundary-audit/s1_02_oilrig_v1_06_poc_hero_mask.webp)

![S1 Oil Rig v1 — POC Hero Focus Erreur Frontière](/images/shadows/boundary-audit/s1_02_oilrig_v1_07_poc_hero_err.webp)

### Rendu Final En Jeu (Lit · POC Hero Focus `512²`)

![S1 Oil Rig v1 — Rendu Lit](/images/shadows/boundary-audit/s1_02_oilrig_v1_08_poc_hero_lit.webp)

---

## 7. S1 Radar Bastion SBX-1 — Ground Truth 16 SPP + 6 Vues + Lit

### Planche Synthétique 2×3 (`s1_03_bastion`)

![S1 Radar Bastion — Planche 2×3](/images/shadows/boundary-audit/s1_03_bastion_00_plate_2x3.webp)

### Ground Truth Raytracé BVH 16 SPP (4×4 AA · Référence Absolue)

![S1 Radar Bastion — Ground Truth 16 SPP](/images/shadows/boundary-audit/s1_03_bastion_00b_rt_groundtruth.webp)

### Masque des Zones Mesurées (RT 16 SPP)

![S1 Radar Bastion — Zones Mesurées RT](/images/shadows/boundary-audit/s1_03_bastion_01_rt_zones.webp)

### Pré-PR #131 (`MAE 12.5 %` · `Err 10.6 %` · `Fines perdues 23.8 %`)

![S1 Radar Bastion — Pré-PR #131 Mask](/images/shadows/boundary-audit/s1_03_bastion_02_pre_pr131_mask.webp)

![S1 Radar Bastion — Pré-PR #131 Erreur Frontière](/images/shadows/boundary-audit/s1_03_bastion_03_pre_pr131_err.webp)

### PR #131 Corridor `15.6 cm` (`MAE 10.6 %` · `Err 7.9 %` · `Fines perdues 22.5 %`)

![S1 Radar Bastion — PR #131 Mask](/images/shadows/boundary-audit/s1_03_bastion_04_pr131_mask.webp)

![S1 Radar Bastion — PR #131 Erreur Frontière](/images/shadows/boundary-audit/s1_03_bastion_05_pr131_err.webp)

### POC Hero Focus `512²` (`MAE 6.3 %` · `Err 4.9 %` · `Fines perdues 16.7 %`)

![S1 Radar Bastion — POC Hero Focus Mask](/images/shadows/boundary-audit/s1_03_bastion_06_poc_hero_mask.webp)

![S1 Radar Bastion — POC Hero Focus Erreur Frontière](/images/shadows/boundary-audit/s1_03_bastion_07_poc_hero_err.webp)

### Rendu Final En Jeu (Lit · POC Hero Focus `512²`)

![S1 Radar Bastion — Rendu Lit](/images/shadows/boundary-audit/s1_03_bastion_08_poc_hero_lit.webp)
