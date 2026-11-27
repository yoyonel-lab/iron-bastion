# Plan Technique GI : Champ de Radiance & Référence d'Évaluation (Vardis et al. vs Iron Bastion)

> **Date** : 2026-11-27 18:06  
> **Référence scientifique** : K. Vardis, A.-A. Vasilakis & G. Papaioannou — *Illumination-driven Light Probe Placement* (Eurographics 2021, [PDF Eurographics](https://diglib.eg.org/server/api/core/bitstreams/06e7d905-7403-4f6e-bab6-4f3541e064a7/content), Figure 2)  
> **Périmètre** : Pipeline GI précalculée (`src/graphics/giProbeBaker.js`, `src/graphics/giSceneExtractor.js`, `src/graphics/giInspector.js`, `scripts/bake_gi_assets.mjs`, `scripts/bench_gi_bvh.mjs`, `scripts/bench_gi_placement.mjs`)  
> **Statut** : **Déscopé / Archivé (2026-11-27)** — ROI visuel joueur quasi nul face au vrai goulot GI mobile (**Phase G · G1–G4**, régression fragment `-10` à `-24 FPS` sur Mali-G610). Faits empiriques décisifs : impact écran `1B → 2B` imperceptible (`SSIM = 0.9997–1.0000`, `mean ΔLum = 0.16–0.44 %`), émissifs HDR trop faibles pour piloter `uGiSliceLut` (`emMax = 0.078 / 0.005 / 0.017` mesurés sur `bench_gi_bvh.mjs`), erreur résiduelle S2/S3 bornée par la résolution XY `5×4`, et graphe sparse non déployable sur TBDR mobile. Priorité basculée sur [Plan d'action — Phase G](./action-plan.md).

---

## 1. Correspondance directe : Vardis et al. (Fig. 2) vs Iron Bastion

Dans Vardis et al. (Fig. 2, phase **Setup**), le placement de sondes repose sur deux briques clés avant la boucle de **Simplification** :

1. **`Compute Radiance Field`** : placer un jeu dense initial de *N* sondes, calculer leur champ de radiance, puis les relier en un graphe non-dirigé.
2. **`Compute Radiance Field Evaluation Reference`** : disperser *M* *Evaluation Points* (EPs) dans les zones visibles et le long des trajectoires dynamiques, puis calculer la radiance de référence à chaque EP en échantillonnant ses *k* sondes denses les plus proches.

```mermaid
flowchart LR
  subgraph VARDIS["Vardis et al. (EG 2021 · Setup + Simplification)"]
    V1["Place N dense LPs"] --> V2["Compute Radiance Field<br/>(N sondes + graphe)"]
    V3["Place M EPs<br/>(zones visibles / traj.)"] --> V4["Compute Evaluation Reference<br/>(k-NN sur champ dense)"]
    V2 --> V4
    V4 --> V5["Simplification itérative<br/>(élagage graphe par erreur YCoCg)"]
  end

  subgraph IB["Iron Bastion (état actuel · Option A BVH)"]
    I1["Grille curviligne fixe 5×4×32<br/>(640 sondes, heuristique portiques)"] --> I2["bakeGiProbeVolume / traceAmbientCubeBvh<br/>(64 rayons BVH · 1B & 2B · NEE HDR)"]
    I3["EPs stratifiés (320/450)<br/>+ trajectoire ST4D Arwing"] --> I4["Vérité terrain raycastée directe<br/>(traceAmbientCubeBvh 48r / AABB 32r · 1B)"]
    I4 --> I5["Scoring J_v2 (YCoCg SMAPE + LeakP + Pop95)<br/>& optimiseur 10 params (AABB seul)"]
  end
```

### Matrice d'équivalence dans le dépôt

| Brique Vardis et al. | Équivalent actuel dans Iron Bastion | Différence structurelle |
| :--- | :--- | :--- |
| **`Compute Radiance Field`**<br>Champ de radiance sur *N* sondes denses + graphe non-dirigé. | **Prod BVH** : `bakeGiProbeVolume` / `traceAmbientCubeBvh` (`src/graphics/giProbeBaker.js:603-712`, `64` rayons Fibonacci, 1-Bounce & 2-Bounce, ciel Rayleigh/Mie, soleil ombré BVH, sol/rivière/berges, NEE émissifs HDR) exécuté offline par `scripts/bake_gi_assets.mjs:67-116` (`task gi:bake`).<br>**Bench Hitbox** : `evalRgbCubeAndBackface` (`scripts/bench_gi_placement.mjs:338-369`, `32` rayons sur AABB ST4D, 1-Bounce). | Calculé directement sur la **grille curviligne finale fixe `5 × 4 × 32` (`640` sondes)** : aucun champ dense sur-échantillonné ni graphe non-structuré (Delaunay/k-NN écarté pour conserver l'interpolation trilinéaire matérielle `O(1)` sur Mali-G610 TBDR ; voir [Placement Sondes GI dans Ω](../explanation/placement-sondes-gi-omega.md)). |
| **`Compute Radiance Field Evaluation Reference`**<br>*M* EPs proches des trajectoires + référence via *k*-NN du champ dense. | **Offline BVH** : `sampleRealTriTestPoints` (`320` EPs stratifiés : `180` portiques + `140` couloir) + `buildFlightPathGt` (trajectoire réelle Arwing ST4D sur `1.25` période) dans `scripts/bench_gi_bvh.mjs:108-154`.<br>**Offline Optimizer** : `sampleStratifiedTestPoints` (`450` EPs) + `flightGT` dans `scripts/bench_gi_placement.mjs:670-695`.<br>**Live Inspecteur `F7`** : `evaluateHalfFloatVsBvhDeltaE` (`1` EP = position Arwing) dans `src/graphics/giInspector.js:94-139`. | **Plus strict que Vardis sur la vérité terrain** : au lieu d'approximer la référence par *k*-NN d'un cache dense, on lance directement un **raycast vérité terrain** à chaque EP (`traceAmbientCubeBvh` `48` rayons ou `evalRgbCubeAndBackface` `32` rayons), puis on score via les métriques YCoCg de Vardis (`SMAPE_Y`, `P95_Y`, `SMAPE_C`) + `LeakP`, `BF_Bloq`, `Pop95`. |
| **`Simplification`**<br>Suppression itérative des sondes de moindre coût sur graphe. | Descente de coordonnées `optimizeCurvilinear5x4` sur `10` hyperparamètres dans `scripts/bench_gi_placement.mjs:838-882` + pincement par tranche `pinchSliceAgainstBvh` et relocalisation résiduelle `< 0.35 m`. | Topologie fixe (`5 × 4 × 32`, `32.0 KiB`, `+0` draw call) : on déforme les tranches (`uGiSliceLut`) plutôt que d'élaguer un graphe de tétraèdres. |

---

## 2. Audit factuel : 4 écarts identifiés dans l'implémentation actuelle

Tous les constats ci-dessous sont **empiriquement vérifiés par lecture directe du code** (aucune extrapolation) :

1. **Placement encore piloté par la géométrie/AABB, pas par le Radiance Field réel** :
   - `buildAdaptiveZSlices` (`src/graphics/giProbeBaker.js:75-118`) place des gaussiennes uniquement sur les bornes géométriques des **portiques** (`p.z ± p.halfZ`). Les gradients lumineux réels hors portiques — émissifs HDR (`hdrFlare`, `hdrStrobe`, `cabinLantern`), ombres portées de buttes S2 ou de canopées S3 — ne pilotent pas la densité en `Z`.
   - L'optimiseur `optimizeCurvilinear5x4` (`scripts/bench_gi_placement.mjs:838-882`) tourne uniquement sur les **hitboxes AABB ST4D** (`32` rayons, sans émissifs ni sous-pièces fines). Les profils `SECTOR_GI_PROFILES` (`src/graphics/giProbeBaker.js:16-47`) sont ensuite figés sans ré-optimisation sur le vrai BVH triangles Three.js (`scripts/bench_gi_bvh.mjs`).
2. **Asymétrie 1-Bounce vs 2-Bounce sur la référence d'évaluation** :
   - `scripts/bench_gi_bvh.mjs:130` et `scripts/bench_gi_bvh.mjs:150` appellent `traceAmbientCubeBvh(x, y, z, bvhScene, { dirs: GT_DIRS_48 })` **sans `prevCubes`** → vérité terrain **1-Bounce** uniquement.
   - `src/graphics/giInspector.js:99` appelle `traceAmbientCubeBvh(x, yRel, zCanon, bvhScene, { rays })` **sans `prevCubes`** alors que le volume GPU évalué en mode par défaut (`bounces = 2`) est **2-Bounce** → biais systématique (~`0.8 %` à `2.4 %` ΔLum max selon secteur) dans le `ΔE` live affiché sous `F7`.
3. **Absence de champ dense pré-caché (Setup découpé pour optimisation BVH rapide)** :
   - Évaluer un candidat dans `scripts/bench_gi_bvh.mjs` re-bake l'ensemble des `640` sondes sur le BVH (`~158 ms` en 1-Bounce et `~320 ms` en 2-Bounce sur S3 `60 692` triangles). Sans champ dense précalculé (ou cache de gradient 1D/3D) payé **une seule fois** en phase Setup comme chez Vardis, une recherche multi-passes sur le vrai BVH S3 reste coûteuse.
4. **Absence de simplification par graphe non-structuré** :
   - Écart **architecturalement assumé** pour garantir `O(1)` trilinéaire matériel et `32.0 KiB` VRAM sur Mali-G610 TBDR, mais le plafond théorique d'erreur d'un placement sparse libre à `640` sondes n'a pas encore été mesuré comme borne inférieure de référence.

---

## 3. Options de plan d'attaque (à arbitrer avant GO)

### Option 1 — True Illumination-Driven `uGiSliceLut` sur BVH réel *(Recommandée · `+0` coût GPU, `32.0 KiB` inchangé)*

- **Objectif (`Performance` / `UX-Visuel` / `Architecture`)** : conserver strictement le contrat GPU WebGL2 (`5 × 4 × 32` + `uGiSliceLut` `256 × 1` `RGBA16F`, `32.0 KiB`, `+0` draw call, `0 ms` runtime bake) tout en rendant la densité longitudinale `zSlices` et les profils `SECTOR_GI_PROFILES` réellement **pilotés par le Radiance Field BVH** (incluant émissifs HDR, ombres portées fines et canopées S3).
- **Architecture proposée** :
  1. **Phase Setup (BVH une seule fois par secteur)** : calculer un champ dense de sondage 1D/3D (ex. `256` tranches × grille réduite ou champ dense `9 × 6 × 64` caché en mémoire) sur le vrai BVH triangles Three.js (`1-Bounce` + `2-Bounce` + NEE HDR), puis mesurer le gradient perceptuel longitudinal en espace **YCoCg** (`|∂Y/∂z| + λ·‖∂(Co,Cg)/∂z‖₂`).
  2. **Densité `zSlices` hybride (géométrie + illumination)** : combiner la densité portique actuelle avec le profil de gradient radiométrique réel mesuré sur les `256` bacs périodiques avant inversion de CDF (`buildAdaptiveZSlices`).
  3. **Optimiseur BVH hors-ligne** : optimiser les hyperparamètres `SECTOR_GI_PROFILES` (et optionnellement les poids `w_geom` vs `w_illum`) contre `J_v2` calculé sur les **vrais EPs BVH** (`320` EPs stratifiés + trajectoire ST4D), avec ré-export `IBGI` v1 via `task gi:bake`.
- **Fichiers pressentis** : `src/graphics/giProbeBaker.js`, `scripts/bench_gi_bvh.mjs`, `scripts/bake_gi_assets.mjs`, `assets/gi/sectors.gi.bin`, `tests/giOptionABaker.test.mjs`, `docs/explanation/placement-sondes-gi-omega.md`.
- **Critères de succès mesurables** :
  - Baisse nette de `J_v2`, `SMAPE_Y`, `P95_Y` et `SMAPE_C` sur S1 / S2 / S3 dans `task gi:bench:bvh` (notamment S3 où `P95_Y = 16.6 %` et S2 où `SMAPE_C = 11.4 %`).
  - Maintien strict de `BF_Bloq = 0.0 %`, `OutΩ = 0.0 %`, `VRAM = 32.0 KiB`, `+0` draw call, `0 ms` bake runtime.
  - Validation visuelle WebGL2 (`task probe:gi` : `SSIM`, `FLIP`, `ΔE` + inspection PNG) et non-régression GPU (`task perf:gi`, `task perf:gi:adb` si Redmi connecté).

---

### Option 2 — Alignement de la Référence d'Évaluation 2-Bounce *(Quick Win · Intégrité métrique)*

- **Objectif (`Clean Code / Rigueur métrique`)** : supprimer le biais 1-Bounce vs 2-Bounce dans l'évaluation BVH et dans l'Inspecteur live `F7`.
- **Architecture proposée** :
  1. Dans `scripts/bench_gi_bvh.mjs` : produire une référence **2-Bounce** cohérente (via passage d'un volume dense ou du volume 1-Bounce de référence en `prevCubes` lors du tracé GT 2-Bounce, ou comparaison stricte 1B-vs-1B ET 2B-vs-2B clairement séparées dans les tableaux).
  2. Dans `src/graphics/giInspector.js` (`evaluateHalfFloatVsBvhDeltaE`) : lorsque `bounces === 2`, fournir un sampler de rebond (`prevCubes` depuis `vol1bHalf` décodé ou `evalCpuCurvilinearGiHalf(..., 1, ...)`) à `traceAmbientCubeBvh` afin que le `ΔE` live compare bien **2-Bounce GPU vs 2-Bounce BVH**.
- **Fichiers pressentis** : `src/graphics/giProbeBaker.js`, `src/graphics/giInspector.js`, `scripts/bench_gi_bvh.mjs`, `tests/giOptionABaker.test.mjs`, `tests/giSystem.test.mjs`.
- **Critères de succès mesurables** :
  - Élimination du biais systématique 1B/2B dans `F7` et affichage distinct des scores 1-Bounce vs 2-Bounce dans `task gi:bench:bvh`.
  - `task qa:fast` + `task probe:gi` verts, couverture `≥ 80 %` préservée.

---

### Option 3 — Benchmark R&D : Simplification Graphe façon Vardis *(Borne inférieure théorique)*

- **Objectif (`R&D / Architecture`)** : quantifier offline l'écart entre notre grille curviligne `O(1)` (`640` sondes) et un placement **sparse non-structuré** issu d'une vraie boucle Setup dense (*N* ≈ `2 000–4 000` sondes) → Simplification itérative Vardis jusqu'à `640` sondes (ou `320` sondes).
- **Architecture proposée** :
  1. Nouveau script benchmark isolé (aucun impact runtime WebGL2) : placement dense dans Ω, calcul unique du Radiance Field BVH, référence EP sur *k*-NN dense + GT raycastée directe, puis décimation gloutonne (priority queue lazy) par coût YCoCg (`SMAPE_Y` / `SMAPE_C`).
  2. Tableau A/B comparant `C8_TRI_ZERO_BLOCK (640 · O(1) GPU)` vs `Vardis Sparse (640)` vs `Vardis Sparse (320)` pour savoir si notre grille curviligne capture déjà `> 90 %` du gain théorique ou s'il existe une marge substantielle.
- **Fichiers pressentis** : nouveau script de benchmark + cible dédiée dans `Taskfile.yml` + section dédiée dans `docs/explanation/placement-sondes-gi-omega.md`.
- **Critères de succès mesurables** :
  - Mesure reproductible du plafond théorique (`J_v2`, `SMAPE_Y`, `P95_Y`, `SMAPE_C`) sans modifier le moteur de rendu.

---

### Option 4 — Documentation architecturale seule *(Docs/CI)*

- **Objectif (`Docs`)** : enrichir `docs/explanation/placement-sondes-gi-omega.md` avec le mapping explicite de la Figure 2 de Vardis et al. (*Compute Radiance Field* / *Compute Radiance Field Evaluation Reference* / *Simplification*) et la justification documentée des choix actuels et écarts connus.
- **Validation** : `task doc:check` + `DOCS_BASE=/iron-bastion/docs/ task doc:build` + `task test:e2e:docs`.

---

## 4. Ordre d'exécution recommandé & portes de validation (`Taskfile`)

Si l'objectif est d'améliorer concrètement la qualité GI sans coût GPU, l'enchaînement optimal est :

1. **Lot 1 — Option 2 (Référence 2-Bounce fiable)** : fiabiliser la règle de mesure avant d'optimiser.
2. **Lot 2 — Option 1 (Illumination-Driven `uGiSliceLut` sur BVH réel)** : exploiter le vrai champ de radiance BVH + émissifs HDR pour optimiser `zSlices` et `SECTOR_GI_PROFILES` à `32.0 KiB` / `+0` DC constant.
3. **Lot 3 *(optionnel)* — Option 3 (Borne théorique Vardis)** : vérifier l'écart résiduel vs graphe sparse libre.

### Commandes de vérification canoniques (après implémentation)

```bash
task gi:bench:bvh        # Benchmark BVH triangles réels A/B (J_v2, SMAPE_Y, P95_Y, SMAPE_C, LeakP, BF_Bloq)
task gi:bake             # Régénération offline assets/gi/sectors.gi.bin (IBGI v1)
task gi:bake:check       # Vérification hash SSOT binaire GI
task qa:fast             # Format, lint, complexité cognitive, tests unitaires rapides
task probe:gi            # Sonde WebGL2 live (SSIM, FLIP, ΔE, F7, inspection visuelle PNG)
task perf:gi             # Benchmark GPU Desktop A/B (GI Off vs 1B vs 2B)
task perf:gi:adb         # Benchmark matériel cible Redmi Note 13 Pro+ 5G (si connecté)
task doc:check           # Confidentialité + build VitePress + gitleaks dist/
task test:e2e:docs       # E2E VitePress (dev + preview)
task verify              # Porte finale complète avant demande d'approbation commit
```

---

## 5. Portée empirique honnête

| Élément | Statut | Justification |
| :--- | :--- | :--- |
| Audit des fonctions GI actuelles (`giProbeBaker.js`, `giSceneExtractor.js`, `giInspector.js`, `bench_gi_bvh.mjs`, `bench_gi_placement.mjs`) et des 4 écarts vs Vardis Fig. 2 | **Empiriquement établi** | Vérifié par lecture directe des sources et de `docs/explanation/placement-sondes-gi-omega.md`. |
| Gains attendus des Options 1, 2 et 3 (`J_v2`, `P95_Y`, `SMAPE_C`, biais `F7`, borne théorique) | **Hypothétique / Non exécuté** | Aucun code ni benchmark exécuté à ce stade ; devra être prouvé en A/B terminal + sonde WebGL2 après GO. |
