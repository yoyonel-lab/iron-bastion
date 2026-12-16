# Audit Ombres S1–S3, Ground Truth Raytracé (BVH) & Pistes d'Évolution

Ce document synthétise l'audit empirique complet de la chaîne d'ombres portées d'**Iron Bastion** (**PR #131**), la méthode de **vérification _Ground Truth_ par lancer de rayons BVH (0 bias)** sur `16` vues couvrant les trois secteurs (**S1**, **S2**, **S3** et leurs **3 Boss**), puis l'évaluation par **tradeoffs** et **ROI** des architectures candidates pour la suite (finesse texel sur les structures héroïques et ombres douces pré-raytracées sur l'eau).

> [!TIP]
> **Doc d'architecture de référence** : pour le pipeline existant (`0 DC/frame` périodique `355 m`, passe Boss low-poly `1 DC`, filtrage Vogel/Poisson IGN et matrice `SHADOW_POLICY_MATRIX`), voir [Ombres Portées Statiques, Boss Low-Poly & Poisson Stratifié IGN](./static-shadows.md).
>
> **Inspection locale** : `task play:shadow-debug` (Shadow Inspector `F6`), `task play:shadows` (`?shadowDebug=1`) et `task probe:shadows` (sonde formelle).

---

## 1. Audit des Récepteurs & 5 Bugs Corrigés (PR #131)

L'audit croisé du code (`src/core/shadowPolicy.js`, `src/graphics/materials.js`, `src/graphics/staticShadows.js`, `src/graphics/waterReflections.js`, `src/graphics/environment.js`) confirme que **tous les décors opaques de S1, S2 et S3 sont à la fois _Occluders_ et _Receivers_**. L'impression d'absence d'ombres sur les plateformes **S1** provenait de **3 causes racines** (5 corrections atomiques dans la PR #131) :

![Audit Ombres PR #131 — Les 3 Causes Racines (Avant → Après)](/images/shadows/shadow-audit-bugs-vs-fixes.svg)

|   #   | Bug détecté                                                                                       | Fichier(s) & Cause racine                                                                                                                                               | Correction PR #131                                                                                                                          |                 Coût runtime                 |
| :---: | :------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------: |
| **1** | **Ombres inversées à 180°** sur les Oil Rigs S1 (`#1` et `#3`)                                    | `src/graphics/staticShadows.js` utilisait `slot.mesh.matrix` seul en ignorant `slot.partMats[0]` (`rotY = π`)                                                           | Helper `composeSlotShadowMatrix()` (`out.copy(mesh.matrix).multiply(partMats[0])`)                                                          | `0 DC` · `0 GC` · `+49 ns/rig` (1-shot bake) |
| **2** | **Reflets eau planaires inversés à 180°** sur les mêmes Oil Rigs S1                               | `src/graphics/waterReflections.js` (`syncReflectionScene()`) avait exactement la même omission sur `partMats`                                                           | Même composition de matrice locale lors de la sync réflexion                                                                                |               `0 DC` · `0 GC`                |
| **3** | **Peter-panning `~2.4 m`** effaçant les ombres fines (canots `0.68 m`, torchère, hélipad)         | `depthBias = 0.00155` NDC appliqué sur un frustum corridor `far = 350 m` → décalage `0.54 m` le long du rayon, soit `~2.4 m` projeté au sol à `18°` d'élévation solaire | **Biais en mètres monde** divisé par `shadowFar` : `0.10 m / far` (`DEPTH24`) et `0.16 m / far` (`DEPTH16`), + `normalOffset = 0.72× texel` |    `0 DC` · `0` alu shader supplémentaire    |
| **4** | **Masque Debug incohérent** (PBR affichait l'AO blanc pendant que l'eau affichait le Shadow Mask) | `src/graphics/materials.js` évaluait `if (uAoDebug)` avant `uShadowDebugView`                                                                                           | Priorité stricte `Shadow Mask / Lixel 1:1 > uAoDebug` unifiée sur PBR + Océan + Écume                                                       |               `0` coût en vol                |
| **5** | **Dessous de pont blanc en Shadow Mask** + `waterPenetration` hors debug                          | `evalStaticShadowFactor()` renvoyait `1.0` quand `ndl <= -0.28` ; `waterPenetration` ignorait `uShadowDebugView`                                                        | Atténuation physique `_geoSunVis` en mode `Shadow Mask` (le mode `Lixel 1:1` garde `_staticShadow` brut) + alignement `waterPenetration`    |             `0` coût hors debug              |

### Preuve Visuelle Avant / Après (Biais Monde & `MOBILE DEPTH16`)

![Avant / Après PR #131 — Biais Monde vs Peter-Panning sur S1](/images/shadows/rt-gt-before-after-bias-s1.webp)

![Preuve Visuelle Finale — Rendu Lit, Shadow Mask Unifié & Preset MOBILE DEPTH16](/images/shadows/rt-gt-s1-lit-and-mobile-d16.webp)

> [!NOTE]
> **Statut empirique (PR #131)** : **Empiriquement prouvé** sur Desktop Chromium Vulkan (`HIGH 1024×2048 DEPTH24` et `MOBILE 512×1024 DEPTH16` — `2.8 ms` bake, `0` acné d'ombre) et validé par `task verify` complet (`19/19` checks CI verts). Profilage matériel **Redmi Note 13 Pro+ 5G (ADB)** non exécuté sur cette session (téléphone non branché).

---

## 2. Pipeline de Vérification Ground Truth Raytracé (BVH)

Pour mesurer objectivement la fidélité des ombres WebGL2 sans jugement subjectif, un raytracer CPU **0-bias** a été construit directement au-dessus du BVH existant du moteur (`src/core/triangleBvh.js`) :

![Pipeline de Vérification Ground Truth par Lancer de Rayons BVH](/images/shadows/bvh-raytracing-gt-pipeline.svg)

### Stratégie Technique & Parité Géométrique

1. **Extraction live 1:1 (CDP)** : chaque vue capture la matrice caméra exacte, le FOV et l'ensemble des triangles opaques en coordonnées monde (incluant `InstancedMesh`, `partMats` et les copies périodiques `-355 m`), filtrés avec les mêmes règles qu'`isOpaqueCasterMaterial`.
2. **BVH plat zero-GC** : `buildTriangleBvh()` construit un BVH dans des `Float32Array` contigus parcourus avec une pile fixe `Int32Array(96)` (Möller-Trumbore + slabs AABB). Un seul build suffit par secteur (`S1 : 16.9k tris`, `S2 : 13.9k tris`, `S3 : 56.3k tris`).
3. **Double rayon 0-bias (`640×360`)** :
   - Rayon primaire caméra → intersection la plus proche `(P, N)` entre le BVH et le plan d'eau analytique `y = plateauY`.
   - Si `N · L ≤ 0.05` : face dos au soleil (auto-ombre).
   - Sinon : rayon d'ombre `anyHitBvh(P + N·ε, SUN_DIR)` avec `ε = 8 mm` (aucun texel, aucun biais shadow map).
4. **Diff quantitatif sans biais PostFX** : le rendu WebGL2 est capturé en sortie brute (`renderer.render(scene, camera)` sans vignette, `waterShadowStrength = 1.0`, `waterSwellHeight = 0`), puis comparé au masque RT au seuil physique `0.72` (à mi-chemin entre l'eau ombrée `0.22` / PBR ombré `0.50` sRGB et le lit `1.00`).
   - **Rouge (`FN`)** : ombre présente dans le raytracing mais absente en WebGL2 (peter-panning, géométrie ignorée ou texel trop gros).
   - **Cyan (`FP`)** : ombre présente en WebGL2 mais absente en raytracing (over-bias, aliasing de bord ou proxy simplifié).

### Performance & Instrumentation Future

| Mode d'exécution                                                       |             Statut             |                                    Temps mesuré / projeté                                    | Usage recommandé                                                |
| :--------------------------------------------------------------------- | :----------------------------: | :------------------------------------------------------------------------------------------: | :-------------------------------------------------------------- |
| **Mono-thread Node V8** (actuel)                                       |    **Empiriquement prouvé**    |                         `150–670 ms / vue` (`~6.5 s` les `16` vues)                          | Audit ponctuel de PR / tuning biais                             |
| **Multi-thread `worker_threads` + `SharedArrayBuffer`** (`8–12` cœurs) | _Projeté (architecture prête)_ | `< 1 s` les `16` vues · `3–6 s / secteur` pour un bake Option C `1024×2048` à `16–32` rayons | Gate CI (`task probe:shadows:rt`) + générateur offline Option C |

---

## 3. Résultats Empiriques A/B sur 16 Vues (S1, S2, S3 + 3 Boss)

### Synthèse A/B Globale (Avant vs Après Correction Biais Monde — `HIGH 1024×2048 DEPTH24`)

| Métrique (moyenne 16 vues `640×360`)         | Direction optimale | Avant PR #131 (`NDC 0.00155`) | Après PR #131 (`0.10 m / far`) |    Delta    |       Verdict       |
| :------------------------------------------- | :----------------: | :---------------------------: | :----------------------------: | :---------: | :-----------------: |
| **Match Global WebGL2 vs RT BVH**            |        `↑`         |           `97.97 %`           |         **`98.45 %`**          | `+0.48 pt`  | **Progression (+)** |
| **Shadow IoU**                               |        `↑`         |           `96.84 %`           |         **`97.48 %`**          | `+0.64 pt`  | **Progression (+)** |
| **Faux Négatifs (`FN` — ombres manquantes)** |        `↓`         |           `1.23 %`            |          **`0.88 %`**          | **`-28 %`** | **Progression (+)** |
| **Faux Positifs (`FP` — ombres en trop)**    |        `↓`         |           `0.79 %`            |          **`0.68 %`**          | **`-14 %`** | **Progression (+)** |
| **Acné d'ombre (`HIGH 24b` & `MOBILE 16b`)** |        `↓`         |              `0`              |            **`0`**             |     `0`     |   **Neutre (=)**    |

### Détail par Vue & Planches Raytraced Ground Truth

#### Secteur 1 — Océan, Oil Rigs, Radar Bastion & Boss 1

| Vue S1                          | Match (`↑`) | Shadow IoU (`↑`) |  `FN` Avant → Après (`↓`)   |       Verdict       |
| :------------------------------ | :---------: | :--------------: | :-------------------------: | :-----------------: |
| `s1_01_oilrig_v0`               |  `98.23 %`  |    `96.10 %`     | `1.71 % → 0.94 %` (`-45 %`) | **Progression (+)** |
| `s1_02_oilrig_v1` _(flip 180°)_ |  `97.01 %`  |    `94.80 %`     | `2.09 % → 1.25 %` (`-40 %`) | **Progression (+)** |
| `s1_03_bastion`                 |  `97.17 %`  |    `94.50 %`     | `1.68 % → 0.86 %` (`-49 %`) | **Progression (+)** |
| `s1_04_seastack`                |  `99.35 %`  |    `99.10 %`     | `1.09 % → 0.45 %` (`-59 %`) | **Progression (+)** |
| `s1_05_boss1` _(Iron Bastion)_  |  `99.42 %`  |    `97.98 %`     | `0.40 % → 0.30 %` (`-25 %`) | **Progression (+)** |

![Planche Raytraced Ground Truth — Secteur 1 (Océan & Plateformes)](/images/shadows/rt-gt-plate-s1.webp)

#### Secteur 2 — Canyon, Pont, Falaises & Boss 2 (`Canyon Goliath`)

| Vue S2                    | Match (`↑`) | Shadow IoU (`↑`) | Remarque technique                                                                      |       Verdict       |
| :------------------------ | :---------: | :--------------: | :-------------------------------------------------------------------------------------- | :-----------------: |
| `s2_01_bridge`            |  `98.81 %`  |    `98.40 %`     | Ombre tablier + arches 1:1 sur rivière                                                  | **Progression (+)** |
| `s2_02_cliff`             |  `99.94 %`  |    `99.91 %`     | Quasi identique au raytracing                                                           |   **Neutre (=)**    |
| `s2_03_butte`             |  `99.92 %`  |    `99.89 %`     | Contact roche / rivière exact                                                           |   **Neutre (=)**    |
| `s2_04_boulder`           |  `99.94 %`  |    `99.92 %`     | Zéro décalage visible                                                                   |   **Neutre (=)**    |
| `s2_05_boss2` _(Goliath)_ |  `92.72 %`  |    `89.60 %`     | Écart attendu : `4` dômes émissifs (non-receivers) + proxy low-poly `180` tris (`1 DC`) |   **Neutre (=)**    |

![Planche Raytraced Ground Truth — Secteur 2 (Canyon & Goliath)](/images/shadows/rt-gt-plate-s2.webp)

#### Secteur 3 — Jungle, Arches, Carbets & Boss 3 (`Mecha-Boa`)

| Vue S3                      | Match (`↑`) | Shadow IoU (`↑`) | Remarque technique                                                                 |       Verdict       |
| :-------------------------- | :---------: | :--------------: | :--------------------------------------------------------------------------------- | :-----------------: |
| `s3_01_arch`                |  `99.48 %`  |    `99.25 %`     | Arche végétale + rive alignées                                                     | **Progression (+)** |
| `s3_02_carbet`              |  `99.65 %`  |    `99.40 %`     | Pilotis & toiture cohérents                                                        | **Progression (+)** |
| `s3_03_raft`                |  `99.87 %`  |    `99.78 %`     | Radeau & caisses au contact                                                        |   **Neutre (=)**    |
| `s3_04_islet`               |  `99.85 %`  |    `99.74 %`     | Îlot & végétation exacts                                                           |   **Neutre (=)**    |
| `s3_05_snag`                |  `99.79 %`  |    `99.68 %`     | Chicots immergés cohérents                                                         |   **Neutre (=)**    |
| `s3_06_boss3` _(Mecha-Boa)_ |  `96.05 %`  |    `94.10 %`     | Écart attendu : `3` dômes émissifs + chute d'eau translucide + proxy `17` segments |   **Neutre (=)**    |

![Planche Raytraced Ground Truth — Secteur 3 (Jungle & Mecha-Boa)](/images/shadows/rt-gt-plate-s3.webp)

> [!IMPORTANT]
> **Diagnostic résiduel sur S1 (`~1.2 %` `FN` restants)** : le biais monde est désormais réglé au plancher sans acné (`0.10 m`). Le résidu visible sur les bords des **Oil Rigs** et **Radar Bastions** est purement **géométrique / résolution** : la shadow map corridor couvre `355 m` de long en `1024×2048` (`HIGH`, **`15.6 cm/texel`**) ou `512×1024` (`MOBILE`, **`31.2 cm/texel`**). Pour monter d'un cran sur la netteté et obtenir des ombres douces réalistes sur l'eau, il faut changer d'échelle spatiale — c'est l'objet des pistes ci-dessous.

---

## 4. Pistes d'Évolution & Analyse Tradeoffs (Gains vs Prix Cédé)

Quatre architectures majeures ont été évaluées face aux contraintes réelles d'**Iron Bastion** : **instancing avec `rotY` distincts**, **récepteurs 3D dynamiques** (Arwing, ennemis, G-Rings, débris), **transition Phase 1 → Phase 2 Boss**, et **budget mobile `120 Hz` sur Mali-G610 MC4**.

![Architecture des Pistes d'Évolution — Résolution, Ombres Douces & Budget Mobile](/images/shadows/shadow-roadmap-architectures.svg)

### Tableau Comparatif Complet des Tradeoffs

| Piste d'évolution                                                          | Ce qu'on achète (Gains concrets)                                                                                                                                                                                                                                                                                                                     | Prix exact cédé (Coûts, VRAM, limites)                                                                                                                                                                                                                                                                        |                  Impact Mobile `Mali-G610`                   |            Verdict             |
| :------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------: | :----------------------------: |
| **1. Hero Focus 1-Slot** _(réutilise `uBossShadowMap` inactif en Phase 1)_ | • Finesse texel **`3×` meilleure** (`15.6 → 5.2 cm/tx` en `512²`, **`2.7 cm/tx`** en `1024²` ULTRA)<br>• **`+0 KB` VRAM**, **`+0` sampler**, **`+0` uniform**, **`+0` pipeline/DC**, **`0 DC/frame`** pendant l'approche (scrollé par delta `Z`)<br>• Capture aussi l'ombre des **Sea Stacks voisins**<br>• Rend la main au Boss dès `BOSS_APPROACH` | • Un seul héros focus actif à la fois (l'Oil Rig / Bastion le plus proche devant le joueur)<br>• Transition / re-bake discret (`~1–2 ms` sur 1 frame) lors du changement de héros cible<br>• Uniquement pour structures héroïques (ne change pas l'aliasing lointain)                                         |      **`Neutre (=)`** (`0` VRAM, `0` tap shader ajouté)      |      **#1 Meilleur ROI**       |
| **2. Option C — BVH `R8` Pré-Raytracé Soft Shadow (Eau / Rivière)**        | • **Pénombre physique douce** (_contact-hardening_, `16–32` rayons BVH par texel sur disque solaire)<br>• **Zéro aliasing** sur l'océan S1, la rivière S2 et le fleuve S3<br>• **`1` tap bilinéaire `R8`** au lieu de `4` taps PCF Poisson + projection `mat4` → **gain FPS direct sur Mali-G610**                                                   | • `+2 MB` VRAM lazy (1 secteur actif `1024×2048 R8`)<br>• `~200–350 KB` WebP lossless/q95 par secteur sur disque<br>• Requiert 2 maps par secteur (Phase 1 périodique + Phase 2 arène) avec crossfade propre<br>• Nécessite un re-bake offline (`task bake:water-shadows`) si un décor est déplacé            |   **`Progression (+)`** (`-75 %` taps fragment sur l'eau)    |    **#2 Top Eau & Mobile**     |
| **3. Atlas Archétypes Local (`1024²`, 4 tuiles `512²`)**                   | • **Tous les héros** (Rig v0, Rig v1, Bastion + slot libre) nets simultanément (`~5.2 cm/tx`)<br>• **Zéro pop** de transition entre deux plateformes voisines<br>• `0 DC/frame` à vie (1 bake au chargement du secteur), `0 KB` d'asset sur disque                                                                                                   | • `+2 à +4 MB` VRAM dédiée (`DEPTH16` / `DEPTH24`)<br>• `+1` sampler + `+1` matrice dans le shader PBR<br>• **Auto-ombrage uniquement** (les Sea Stacks voisins restent sur la shadow map corridor)                                                                                                           | **`Régression légère (-)`** (`+1` texture lookup PBR + VRAM) | **#3 Si pop visible en Var 1** |
| **4. Option D — PCSS Runtime GPU**                                         | • Ombres douces dynamiques en temps réel sur toute la scène                                                                                                                                                                                                                                                                                          | • `16–32` taps _blocker search_ + filtrage variable **par pixel** → effondrement FPS garanti sur GPU mobile TBDR (`Mali-G610`)                                                                                                                                                                                |                 **`Régression sévère (-)`**                  |         **Non retenu**         |
| **5. Option B — Bake UV2 par entité (façon Baked AO `R8`)**                | • Soft shadows BVH parfaits sur géométrie statique pure                                                                                                                                                                                                                                                                                              | • **Casse l'instancing** : `14` Sea Stacks + `16` Cliffs + `36` Jungle Banks ont tous un `rotY` et des voisins uniques → `~100` maps uniques (`+25–50 MB` VRAM/poids)<br>• **Récepteurs 3D dynamiques** (Arwing, ennemis, G-Rings) privés d'ombres<br>• **Ombres fantômes** lors de l'arrivée du Boss Phase 2 |                 **`Régression sévère (-)`**                  |           **Rejeté**           |

> [!TIP]
> **Synergie clé : Hero Focus (#1) + Option C (#2) sont 100 % orthogonaux.**
>
> - **Hero Focus** règle l'aliasing **3D** sur les structures héroïques (`oilrig`, `bastion`, pont S2, arche/carbet S3) et leurs récepteurs dynamiques à coût VRAM nul.
> - **Option C** sublime le plan d'**eau** (océan/rivière, ~45 % des pixels écran) avec de vraies pénombres pré-raytracées tout en **allégeant** le fragment shader mobile.
>
> **Pourquoi `#1 Hero Focus` passe devant `#3 Atlas Archétypes (1024²)` en ROI ?**
> `#3` offre un vrai avantage sur les scènes multi-héros simultanés (`0` switch pop, `0` re-bake runtime, aucun conflit Boss P2). En revanche, comme chaque archétype (`oilrig`, `bastion`) est **instancié et défile en `Z`**, projeter l'atlas `#3` sur l'**eau, l'Arwing et les ennemis** impose une boucle de `K` tests bounding-box/matrice par fragment sur `Mali-G610 120 Hz` (sinon on perd la projection sur l'eau/dynamiques et on retombe sur de l'auto-ombrage seul), en plus de `+2–4 MB` VRAM et `+1 sampler2DShadow`. `#1` obtient la même finesse `5.2–5.9 cm/tx` pour `+0 KB` VRAM et `+0` coût fragment en recyclant `uBossShadowMap` inactif en Phase 1.

---

## 5. Priorisation & Matrice ROI Recommandée

![Matrice ROI & Densité de Texels — Priorisation Technique](/images/shadows/shadow-roi-matrix.svg)

### Ordre d'Exécution Recommandé

| Priorité | Lot                                        | Objectif mesurable (Critères de sortie)                                                                                                                                                                                                                                                                  |          Statut          |
| :------: | :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------: |
| **Done** | **PR #131 — Correctifs & Biais Monde**     | `Match ≥ 98.4 %`, `FN` S1 coupé `-40 % à -59 %`, `0` acné `HIGH` + `MOBILE DEPTH16`                                                                                                                                                                                                                      |   **Livré (CI 19/19)**   |
|  **#1**  | **Hero Focus 1-Slot (`uBossShadowMap`)**   | **Implémenté** (`feat/poc-hero-focus-shadow-slot`) : Boundary MAE `±3 px` `9.6→7.0%` (`oilrig_v0`), `13.5→9.4%` (`oilrig_v1`), `10.6→6.3%` (`bastion`) · priorité empreinte écran `(R/dist)×frustum×1.15` (`task probe:shadows:hero` : couverture `99.5%` S1/S2/S3, close-up lock `96%+`) · `+0 KB` VRAM |    **Livré (Lot #1)**    |
|  **#2**  | **Option C — BVH `R8` Soft Shadow Eau**    | `16–32` rayons BVH (`worker_threads`), `1` tap `R8` remplaçant `4` taps PCF dans `oceanMat`, gain FPS vérifié en ABBA sur Redmi `Mali-G610` 120 Hz                                                                                                                                                       | **Recommandé en second** |
|  **#3**  | **Outillage `task probe:shadows:rt`**      | Parallélisation `worker_threads` (`< 1 s` les 16 vues) + seuil non-régression automatisable avant PR                                                                                                                                                                                                     | **Quick-win outillage**  |
|  **#4**  | **Atlas Archétypes `1024²`** _(optionnel)_ | Uniquement si les tests visuels du Lot #1 montrent un « pop » de netteté gênant lorsque 2 plateformes sont visibles simultanément                                                                                                                                                                        |     **Conditionnel**     |

---

## 6. Voir Aussi

- [Audit Visuel des Métriques Frontière RT 16 SPP (±3 px) & Ombres Fines](./audit-metriques-frontiere-ombres-16spp.md) — **30 preuves visuelles**, benchmark multi-thread `worker_threads` (`3.09×` speedup), calibration duale PBR/Eau et commande `task probe:shadows:rt`.
- [Ombres Portées Statiques, Boss Low-Poly & Poisson Stratifié IGN](./static-shadows.md) — architecture complète du bake périodique `355 m`, passe Boss `1 DC` et Shadow Inspector `F6`.
- [Ambient Occlusion PBR (3 Couches)](./ambient-occlusion-pbr.md) — pourquoi l'AO `R8` fonctionne en UV2 par archétype (invariance à la rotation) contrairement aux ombres directionnelles du soleil.
- [Cache Texture GPU & Méthodologie Bench](./gpu-cache-texture-et-methodologie-bench.md) — impact bande passante Mali-G610 des taps PCF vs texture `R8` bilinéaire.
