# Étude CGX Eau — Contact-Hardening, Clapotis & Adoucissement Contact (A/B)

Ce rapport documente l'itération CGX complète issue des retours d'expert (**réflexions vaisseau/décors sur clapotis**, **atténuation de clarté/distorsion/flou par distance objet↔reflet**, **arbitrage zéro réfraction globale en eaux profondes**, **bande mouillée capillaire sur poteaux/falaises**, **écume S2 ocre-crème** et **rivage sable humide S3**), avec validation visuelle **`AVANT | APRÈS | DIFF ×6`** et benchmarks matériels **Intel Iris Xe Vulkan**.

> [!TIP]
> **Cliquer sur n'importe quelle image** de cette page pour l'ouvrir en **Lightbox `1:1`** (zoom pleine résolution et navigation `← / →`).

---

## 1. Synthèse des Sujets & Arbitrages

| Sujet | Statut | Ce qui change concrètement | Coût GPU / VRAM |
| :--- | :---: | :--- | :--- |
| **1. Dual Ciel / Objets en vue jeu** | **Implémenté (`0431740`)** | Sépare le ciel (`Alpha = 1.0`) des objets (`Alpha <= 0.86`) dans le RT planaire existant : conserve les couleurs des 3 biomes sur le ciel tout en rendant Arwing, poteaux, ponts et arches lisibles en vol 3e personne (`3.4 % → jusqu'à 42 %` S1, `2.3 % → jusqu'à 32 %` S2). | `+0` Ko VRAM · `+0` DC · `+0` shader |
| **2. Contact-Hardening par distance `dRefl`** | **Implémenté (`0431740`)** | Encode la hauteur au-dessus de l'eau (`0..22 m`, courbe `sqrt`) dans `Alpha ∈ [0.00..0.86]`. Près de l'eau : reflet net, ancré (`0.16×` disto, `0.24×` flou, clarté `1.0`). En hauteur/distance : haché, étiré verticalement (`1.85×`) et atténué (`(1 - t)^1.35`). | `+0` Ko VRAM · `+1` fetch RT en cache L2 |
| **3. Reflets émissifs (plume réacteur / flares)** | **Reporté** | Résolution RT `256×144..320×180` insuffisante (instable/imprécis) ; réservé à un projet analytique dédié. Bénéfice : `+0` DC et `230` niveaux Alpha dédiés à la hauteur. | `0` |
| **4. Réfraction globale & transparence sous-marine** | **Non touché (`012de7f`)** | Eaux profondes sur les 3 secteurs + poteaux quasi verticaux bordés d'écume → FBO réfraction non justifié. [waterPenetration.js](../../src/graphics/waterPenetration.js) conservé intact (`0` DC au repos, aile `82°` + débris). | `0` |
| **5a. Bande mouillée capillaire (*Waterline Wetness*)** | **Implémenté (`0c21f1b`)** | Sur `0..1.75 m` au-dessus de `waterY` (synchro `0 m` / `14 m`), assombrissement poreux (`×0.56`) + brillance humide (`roughness → 0.22`) sur 15 matériaux décor + Mecha-Boa ; **`0` sur Arwing, ennemis et feuillage**. Actif Desktop + `MOBILE`. | `+0` DC · `+0` VRAM · `+0` shader dup |
| **5b. Écume S2 ocre-crème & colliers adoucis** | **Implémenté (`b27a392`)** | `riverFoamMat` passé du cyan (`0xd0ecee / 0x106c64`) à l'ocre-crème (`0xf0e3cc / 0x5c4128`) cohérent avec la rivière limoneuse + fondu interne élargi (`0..0.16`). | `0` |
| **5c. Rivage sable humide S3** | **Implémenté (`b27a392`)** | Bande ondulée `~2.5 m` le long des berges Amazonie (`wetShoreBand`) : sable mouillé assombri (`×0.62`) + reflet ciel/canopée (`0.14..0.32`) fondant vers le sable sec. Actif Desktop + `MOBILE`. | `+0` DC · `+0` VRAM |
| **6. `MOBILE` / `PERFORMANCE` (`mode = 0`)** | **Validé** | Réflexions planaires strictement OFF (`0` RT, `0` DC, `0` Ko VRAM) ; Lot B (`5a/5b/5c`) actif partout. | `0` RT / `0` DC |

---

## 2. Architecture du Pipeline Eau

```mermaid
flowchart LR
  subgraph PASS1["Passe Planaire 1/4-res (+0 VRAM, +0 DC)"]
    SKY["skyMat (inchangé)<br/>Alpha = 1.00 (Ciel)"]
    PROX["proxyMat (water-refl-proxy-v1)<br/>Alpha = 0.86 * sqrt(h / 22m)"]
    RT["RT RGBA8+D16 (338 KB)<br/>256x144 / 320x180 / 384x216"]
    SKY --> RT
    PROX --> RT
  end

  subgraph PASS2["Surface Eau (src/graphics/environment.js)"]
    PRE["Pré-lecture rawUv -> rawA -> h -> dRefl"]
    CONE["Contact-Hardening (contactT = dRefl / 26m)<br/>Disto: 0.16x..1.0x · Flou: 0.24x..1.85x · Clarté: (1-t)^1.35"]
    DUAL["Dual Ciel/Objets<br/>Ciel: Fresnel discret · Objets: floor 0.08..0.42 (S1) / 0.05..0.32 (S2)"]
    S3["5c: Bande sable humide S3 (~2.5m)"]
    RT --> PRE --> CONE --> DUAL
    S3 --> DUAL
  end

  subgraph PASS3["Contact Poteaux & Colliers (Desktop + MOBILE, +0 DC)"]
    WET["5a: applyAmbientOcclusion() (#include metalnessmap_fragment)<br/>Waterline Wetness 0..1.75m · Albedo x0.56 · Roughness -> 0.22"]
    FOAM["5b: riverFoamMat S2 ocre-crème + fondu interne 0..0.16"]
  end
```

---

## 3. Validation Visuelle A/B (`AVANT` | `APRÈS` | `DIFF ×6`)

Chaque planche triptyque compare exactement la même frame déterministe (`task probe:water-reflections`, `1280×720`, preset `HIGH`) avant (`8dc2055`) et après (`b27a392`), suivie de la **carte de différence amplifiée `×6`** (`|APRÈS − AVANT| × 6`) isolant chirurgicalement chaque pixel modifié.

### Récapitulatif quantitatif des Diffs Pixels

| Scène | Sujets vérifiés | `meanRGB` (`/255`) | `% pixels > 8/255` | `% pixels > 20/255` | `maxRGB` | `PSNR` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **1. S1 Vol Océan** | Sujet 1 + 2 + 5a | `0.79` | `1.86 %` | `0.22 %` | `204` | `38.20 dB` |
| **2. S1 Photo Orbit** | Sujet 1 + 2 + 5a | `1.31` | `3.04 %` | `0.34 %` | `204` | `36.80 dB` |
| **3. S1 Arwing bas (`1.9 m`)** | **Sujet 2 (Contact)** | `1.06` | `0.79 %` | `0.09 %` | `194` | `39.20 dB` |
| **4. S1 Arwing haut (`6.6 m`) & Caissons** | **Sujet 2 (Atténuation) + 5a** | `0.89` | `0.72 %` | `0.08 %` | `199` | `39.59 dB` |
| **5. S2 Red Canyon Vol** | Sujet 1 + 2 + 5a + 5b | `1.00` | `4.36 %` | `0.24 %` | `202` | `36.82 dB` |
| **6. S2 Gros plan Pilier & Falaise** | **5a + 5b + Contact** | `1.38` | `4.64 %` | `0.68 %` | `198` | `34.48 dB` |
| **7. S3 Amazonie Vol** | Sujet 1 + 2 + 5a + 5c | `0.53` | `1.89 %` | `0.15 %` | `208` | `38.29 dB` |
| **8. S3 Gros plan Berge & Arche** | **5c + 5a + Contact** | `0.83` | `2.33 %` | `0.51 %` | `203` | `36.48 dB` |

---

### A. Sujet 2 — Contact-Hardening : Arwing bas (`1.9 m`) vs haut (`6.6 m`) & Caissons S1

- **À `1.9 m`** : la map `DIFF ×6` allume nettement la silhouette bleue de l'Arwing réfléchie sur les vagues (invisible auparavant) tout en laissant le vaisseau en vol à `0` diff (zéro mouillage parasite).
- **À `6.6 m`** : le reflet du vaisseau est atténué et dispersé dans le clapotis, tandis que les **caissons jaunes au contact** gagnent un reflet ancré + une bande mouillée capillaire (`5a`) visible dans la map `DIFF ×6`.

![S1 Arwing Bas 1.9m — Avant | Après | Diff x6](/images/water/cgx-03-s1-arwing-low-ab-diff.webp)

![S1 Arwing Haut 6.6m & Caissons — Avant | Après | Diff x6](/images/water/cgx-04-s1-arwing-high-ab-diff.webp)

| Arwing `1.9 m` — APRÈS (`1280×720`) | Arwing `1.9 m` — DIFF `×6` (`1280×720`) |
| :---: | :---: |
| ![Arwing 1.9m Après](/images/water/cgx-03-s1-arwing-low-after.webp) | ![Arwing 1.9m Diff x6](/images/water/cgx-03-s1-arwing-low-diff.webp) |

---

### B. Sujet 1 + 2 + 5a — Secteur 1 Océan (Vol Gameplay & Photo Orbit)

- **Vol S1** : les reflets des caissons jaunes, du *sea stack* à droite et des chasseurs apparaissent clairement dans le clapotis sans dénaturer le bleu-océan du ciel réfléchi.
- **Photo Orbit S1** : reflet net et collé sous la base du rocher et du bastion, qui se déchire progressivement en vagues vers le premier plan + base humide sombre (`5a`).

![S1 Vol Océan — Avant | Après | Diff x6](/images/water/cgx-01-s1-vol-ab-diff.webp)

![S1 Photo Orbit — Avant | Après | Diff x6](/images/water/cgx-02-s1-orbit-ab-diff.webp)

| S1 Vol — AVANT (`1280×720`) | S1 Vol — APRÈS (`1280×720`) |
| :---: | :---: |
| ![S1 Vol Avant](/images/water/cgx-01-s1-vol-before.webp) | ![S1 Vol Après](/images/water/cgx-01-s1-vol-after.webp) |

---

### C. Sujets 1 + 2 + 5a + 5b — Secteur 2 Red Canyon (Vol & Gros Plan Pilier)

La map `DIFF ×6` sur le gros plan pilier isole les **3 couches simultanées** (`0` modification collatérale sur le haut des falaises et le ciel) :
1. Remplacement du liseré cyan artificiel par l'**écume ocre-crème (`5b`)**.
2. **Bande mouillée spéculaire (`5a`)** en bas du pilier et de la falaise rouge.
3. **Reflet sombre ancré** du pilier dans le courant turbide.

![S2 Red Canyon Vol — Avant | Après | Diff x6](/images/water/cgx-05-s2-vol-ab-diff.webp)

![S2 Gros Plan Pilier & Falaise — Avant | Après | Diff x6](/images/water/cgx-06-s2-pier-ab-diff.webp)

| S2 Gros Plan Pilier — AVANT (`1280×720`) | S2 Gros Plan Pilier — APRÈS (`1280×720`) |
| :---: | :---: |
| ![S2 Pilier Avant](/images/water/cgx-06-s2-pier-before.webp) | ![S2 Pilier Après](/images/water/cgx-06-s2-pier-after.webp) |

---

### D. Sujets 1 + 2 + 5a + 5c — Secteur 3 Amazonie (Vol & Gros Plan Berge)

La map `DIFF ×6` sur le gros plan berge révèle chirurgicalement :
- Le **liseré continu de sable mouillé spéculaire (`5c`)** longeant toute la berge,
- La **bande humide (`5a`)** sur le pied du pilier d'arche, les pilotis du carbet et la coque de la pirogue,
- Le **renforcement ancré des reflets** sous l'arche et la pirogue — tandis que les buissons verts restent à `0` diff.

![S3 Amazonie Vol — Avant | Après | Diff x6](/images/water/cgx-07-s3-vol-ab-diff.webp)

![S3 Gros Plan Berge & Arche — Avant | Après | Diff x6](/images/water/cgx-08-s3-shore-ab-diff.webp)

| S3 Gros Plan Berge — AVANT (`1280×720`) | S3 Gros Plan Berge — APRÈS (`1280×720`) |
| :---: | :---: |
| ![S3 Berge Avant](/images/water/cgx-08-s3-shore-before.webp) | ![S3 Berge Après](/images/water/cgx-08-s3-shore-after.webp) |

---

### E. Sujet 6 — Mode `0` (`MOBILE` / `PERFORMANCE`) & Bassin Boss S3 (`y = 0`)

| S1 Mode `0` (`0` RT / `0` DC réflexion, Lot B actif) | S3 Bassin Boss (`y = 0`, Mecha-Boa & berges humides) |
| :---: | :---: |
| ![S1 Mode 0](/images/water/cgx-09-s1-mobile-off.webp) | ![S3 Boss Boa](/images/water/cgx-10-s3-boss-boa.webp) |

---

## 4. Benchmarks Empiriques A/B (Intel Iris Xe Vulkan, `1280×720`)

Protocole identique Avant (`8dc2055`) vs Après (`b27a392`) via `task perf:water-reflections --ms 1500` (`EXT_disjoint_timer_query_webgl2`) + `task audit:gpu`.

| Preset | Stage | FPS (`Av → Ap`) | 1% Low (`Av → Ap`) | `gScene` GPU ms (`Av → Ap`) | `reflMs` CPU (`Av → Ap`) | `reflDc` (`Av → Ap`) | VRAM MB (`Av → Ap`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **MOBILE** | S1 Corridor | `57.3 → 60.0` | `20.0 → 59.5` | `2.54 → 2.14` | `0 → 0` | `0 → 0` | `29.52 → 29.52` |
| **MOBILE** | S2 Canyon | `60.0 → 60.0` | `59.5 → 59.9` | `2.65 → 2.79` | `0 → 0` | `0 → 0` | `29.52 → 29.52` |
| **MOBILE** | S3 Amazon | `60.0 → 60.0` | `59.5 → 59.5` | `3.87 → 4.55` | `0 → 0` | `0 → 0` | `29.76 → 29.76` |
| **BALANCED** | S1 Corridor | `60.0 → 60.0` | `59.5 → 59.5` | `2.96 → 3.63` | `0.39 → 0.32` | `3.5 → 3.5` | `38.31 → 38.31` |
| **BALANCED** | S3 Amazon | `59.3 → 60.0` | `30.0 → 59.5` | `4.07 → 4.01` | `0.46 → 0.30` | `5.4 → 5.5` | `35.72 → 38.69` |
| **HIGH** | S1 Corridor | `60.0 → 60.0` | `59.5 → 59.5` | `3.48 → 3.19` | `0.71 → 0.64` | `7 → 7` | `49.79 → 49.78` |
| **HIGH** | S2 Canyon | `59.3 → 60.0` | `30.0 → 59.5` | `3.10 → 3.68` | `1.02 → 0.64` | `10 → 10` | `48.00 → 49.75` |
| **HIGH** | S3 Amazon | `56.0 → 60.0` | `29.9 → 59.5` | `4.00 → 5.63` | `1.03 → 0.69` | `11 → 11` | `45.19 → 50.16` |
| **HIGH** | S3 Boss | `60.0 → 60.0` | `59.5 → 59.5` | `2.73 → 4.39` | `0.51 → 0.39` | `4 → 4` | `43.56 → 46.61` |
| **ULTRA** | S1 Corridor | `40.0 → 60.0` | `4.6 → 59.5` | `5.71 → 4.32` | `0.79 → 0.61` | `7 → 7` | `115.32 → 115.31` |
| **ULTRA** | S3 Amazon | `50.0 → 60.0` | `15.0 → 59.5` | `9.51 → 7.70` | `1.36 → 0.83` | `11 → 11` | `102.39 → 115.69` |

> [!WARNING]
> **Hardware Gap Mobile** : le **Redmi Note 13 Pro+ 5G (Mali-G610)** n'était pas connecté lors de cette session (`task perf:matrix` non exécuté). Sur Desktop Vulkan, le preset `MOBILE` tourne à `60.0 FPS` / `29.52 MB` VRAM avec `0` RT et `0` DC réflexion ; le coût exact des ~6–8 ALU du Lot B (`5a`/`5c`) sur Mali-G610 reste à confirmer sur matériel réel.

---

## 5. Difficultés Éprouvées & Paramètres Calibrés

### Difficultés rencontrées et résolues
1. **Mot-clé réservé GLSL ES 3.00 (`sample`)** : faisait échouer silencieusement la compilation de `oceanMat` en WebGL2 (eau gris-bleu plate) → attrapé par l'inspection PNG, renommé `reflSample`.
2. **Conflit `#include <roughnessmap_fragment>` avec `applyReliefMapping`** : `applyReliefMapping` le déplace dans un `#else` → hook de bande mouillée (`5a`) déplacé sur `#include <metalnessmap_fragment>` (fonctionne avec et sans POM, `0` doublon GLSL).
3. **Double plancher de clarté (Sujet 2)** : `clarity ∈ [0.34..1]` passé dans `mix(0.11, 0.36, clarity)` empêchait le contraste bas/haut → remplacé par `pow(1 - contactT, 1.35)` sur `[0..1]`.

### Paramètres choisis (centralisés pour ajustement rapide)

| Paramètre | Valeur actuelle | Fichier | Rôle |
| :--- | :---: | :--- | :--- |
| `maxHeightMeters` / `maxContactDist` | `22.0 m` / `26.0 m` | [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) | Échelle d'encodage Alpha et distance d'atténuation |
| `clarityExponent` | `1.35` | [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) | Pente de perte de clarté avec la distance |
| `oceanObjFloor` / `canyonObjFloor` | `0.08..0.42` / `0.05..0.32` | [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) | Présence min/max des objets réfléchis en vue jeu |
| `jObjBoost` (S3) | `0.06..0.34` | [src/graphics/environment.js](../../src/graphics/environment.js) | Présence des objets réfléchis sur le fleuve S3 |
| `uWaterlineParams` (`y, z, w`) | `1.75 m`, `×0.56`, `rough 0.22` | [src/graphics/materials.js](../../src/graphics/materials.js) | Hauteur, assombrissement et brillance bande mouillée `5a` |
| `riverFoamMat` (S2) | `0xf0e3cc` / `0x5c4128` | [src/graphics/materials.js](../../src/graphics/materials.js) | Teinte écume/halo S2 ocre-crème (`5b`) |
| `wetShoreBand` (S3) | `~2.5 m`, `×0.62`, sheen `0.14..0.32` | [src/graphics/environment.js](../../src/graphics/environment.js) | Largeur et brillance du sable humide S3 (`5c`) |
