# Plan d'optimisation relief/POM & S2 Canyon (suivi)

> **Date** : 2026-12-11 22:25  
> **Origine** : A/B perf stack #78 (PR #76 → #83), base `v0.14.0` (`e2d46eb`) vs queue `512c3d9`  
> **Objectif** : `Performance/FPS` — compenser la régression S2 Canyon **sans aucune dégradation visuelle** (optimisation pure)  
> **Statut** : 🟢 Lot 1 (`D → B → G`) terminé et mesuré sur branche `perf/relief-pom-s2` — **D & G conservés**, **B rejetée** (−5,7 % Mali) ; Lot 2 (`C + I → E → H`) prêt à reprendre

---

## 1. Constat mesuré (Redmi Note 13 Pro+ 5G, Brave 120 Hz, `task perf:matrix`)

Runs archivés dans `benchmarks/runs/2026-12-11T20-*` (commit `350bf3d`).

| Métrique                            | Dir | Base `v0.14.0`   | Queue `512c3d9`    | Δ                 | Verdict                                                                                               |
| ----------------------------------- | --- | ---------------- | ------------------ | ----------------- | ----------------------------------------------------------------------------------------------------- |
| Bruit (même code, 2 runs)           | —   | 82,85            | 83,22              | +0,4 %            | Neutre (=)                                                                                            |
| FPS moyen global (30 cellules)      | ↑   | 83,22            | 80,30              | −3,5 %            | Régression (-)                                                                                        |
| Frame p95 (ms)                      | ↓   | 22,20            | 23,59              | +6,3 %            | Régression (-)                                                                                        |
| CPU Prep (ms)                       | ↓   | 1,27             | 1,44               | +13 %             | Régression (-)                                                                                        |
| Textures / Triangles                | ↓   | 39,6 / 39,8 k    | 52,1 / 42,7 k      | +31 % / +7 %      | Régression (-)                                                                                        |
| S2 HIGH / BALANCED / ULTRA (FPS)    | ↑   | 77 / 84,8 / 55,7 | 62,5 / 74,1 / 47,2 | −19 / −13 / −15 % | Régression (-)                                                                                        |
| S1 corridor PERFORMANCE (FPS)       | ↑   | 81,3             | 106,7              | +31 %             | Progression (+)                                                                                       |
| Prod o2switch vs queue locale (FPS) | ↑   | 80,30            | 76,57              | −4,6 %            | Régression (-) — expliquée par résolution interne +23 % px (HTTPS vs HTTP), CPU/tris/calls identiques |
| Desktop Vulkan GPU scene (ms)       | ↓   | 5,41             | 5,51               | +2 %              | Neutre (=) — FPS cappés VSync 60                                                                      |

**Bisect S2 HIGH (résolution fixe 1098×493, 1 échantillon/point, bruit ≈ ±5 %)** : base 73,2 → #76 68,1 (−7 %) → #77 69,6 → #79 65,3 (−6 %) → #80 63,1 → #81 63,1 → #82 64,0 → #83 62,8. Érosion cumulée, marches principales **#76** (POM v2) et **#79** (occluders S2/S3).

## 2. Cause racine probable (lecture du code)

Le shader relief/POM ([materials.js](../../src/graphics/materials.js), `RELIEF_FRAG_PARS` / `RELIEF_MAP_FRAG` / `RELIEF_NORM_FRAG`) est **partagé par tous les matériaux `relief=1`**, dont `canyonCliffMat` / `canyonMesaMat` (S2) — d'où l'impact S2 de #76 pourtant ciblée S1. Delta base → queue :

- Ray-march : **6 → 10** taps `textureLod(uReliefHeightMap, uv, 0.0)` au **mip 0** (cache texture Mali saturé à distance).
- Nouveau `traceReliefShadow` : **+4 taps**, exécuté même sur pixels déjà à l'ombre / dos au soleil.
- Detail normal (`uReliefDetail`) : **+1 tap** < 44 m.
- `pomScaleMult` ×2,2–2,6 → offsets UV plus grands → plus de cache misses.

## 3. Pistes d'optimisation (sans dégradation visuelle)

> **Révision v2 (revue externe GLM + re-vérification code, 2026-12-11 22h40)** : A rétrogradée (gain ≈ nul, cf. ci-dessous), H/I/J ajoutées, D reformulée, F re-chiffrée. « Bit-exact » = **par device/driver uniquement**, à prouver par diff PNG (seuils §5), jamais supposé.
>
> **Correction A (vérifiée dans le code)** : `_staticShadow` ne descend jamais à 0 (plancher `1 − strength` = 0,28 avec `defaultStrength: 0.72`, `evalDirectSunVisibility` dans [staticShadows.js](../../src/graphics/staticShadows.js)) → la diffuse directe à l'ombre statique reste à 28 % × `reliefSelfShadow`. Seul `_geoSunVis == 0` (face dos au soleil) annule le terme — cas **déjà** couvert par l'early-out existant `lt.z <= 0.05` de `traceReliefShadow`. Les fetches sont des `textureLod(…, 0.0)` explicites (pas de dérivées implicites) et les divisions sont gardées (`max(lt.z, 0.32)`) → pas de NaN. Bilan : A n'apporte quasiment rien.

| #   | Optimisation                                                                                                                                                                                                                                                                                                                                                                              | ISO visuel                                                                       | Gain attendu (Mali)                                                                                                                  | Prix / ce qu'on cède                                                                                                                | Statut                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| A   | ~~`traceReliefShadow` paresseux si `_staticShadow·_geoSunVis > 0`~~ — seul cas exact (`_geoSunVis == 0`) déjà couvert par l'early-out `lt.z <= 0.05`                                                                                                                                                                                                                                      | Bit-exact (à prouver)                                                            | **≈ nul** (révisé)                                                                                                                   | —                                                                                                                                   | ⏸️ Abandonnée (remplacée par H) |
| B   | ~~`uReliefDetail` uniform → `#define` (supprime branche uniforme + code mort)~~ — **rejetée sur ABBA Mali-G610** : `D` 64,50 vs `D+B` 60,85 FPS (**−3,65 FPS / −5,66 %**, `cpuSub` +0,28 ms) bien que +0 prog et 0/255 bit-exact (recompilation CFG aplati sur `canyonRockMat` = pression registres Valhall)                                                                              | Bit-exact prouvé (0/255)                                                         | **Régression (−5,66 %)** mesurée                                                                                                     | Revertée proprement vers D                                                                                                          | ❌ Rejetée (Lot 1)              |
| C   | Early-out ray-march si `length(maxOff)` (déplacement UV réel, **inclut l'angle** `vt.z`) < ½ texel                                                                                                                                                                                                                                                                                        | ISO perceptuel (non bit-exact)                                                   | Moyen sur plans lointains                                                                                                            | Uniform taille texel ; **fondu continu** autour du seuil (pas de coupure dure → front visible en mouvement) ; validation pixel-diff | ⬜ À faire                      |
| D   | Hauteur en texture **R8 dédiée** au lieu du canal `.a` de l'ORMH RGBA (`packHeightR8Texture` + `extractHeightR8FromTexture`, sans mipmaps car `textureLod(..., 0.0)`)                                                                                                                                                                                                                     | **Bit-exact prouvé** (0/255 maxDiff, PSNR ∞ dB sur S1/S2/Bridge/S3)              | **+3,03 FPS (+4,86 %)** en ABBA 3×3 S2 HIGH (62,43 → 65,47 FPS, distribution disjointe)                                              | +0,50 MB VRAM (`63,93 / 96 MB` HIGH), extraction alpha 1× au load WebP                                                              | ✅ Fait (Lot 1)                 |
| E   | Nombre de pas POM adaptatif à l'angle (`mix(10, 4, abs(vt.z))`, standard POM)                                                                                                                                                                                                                                                                                                             | Quasi-ISO (non bit-exact)                                                        | Fort de face, faible en rasant (parois canyon)                                                                                       | Risque shimmer aux changements de palier → pas continu (`ld` dérivé du nombre de pas flottant) ; planche avant/après obligatoire    | ⬜ À faire                      |
| F   | Proxies réflexion eau : depuis #79 les rochers S2/S3 (`shadowBatches`) entrent dans les reflets ([waterReflections.js](../../src/graphics/waterReflections.js), `buildSectorRecord`) → géométrie simplifiée. RT mode 2 = 320×180 (HIGH) / 384×216 (ULTRA) ≈ 11–17 % des pixels de la passe principale Redmi, mais `proxyMat` simple → coût surtout vertex/draw                            | Imperceptible (non bit-exact)                                                    | Faible (< 2 % estimé, à mesurer)                                                                                                     | +1 géométrie LOD en RAM                                                                                                             | ⬜ Basse priorité               |
| G   | CPU Prep : cache matrices `Float64Array` 0-ULP par slot dans [sceneryLod.js](../../src/entities/sceneryLod.js) (skip `updateMatrix()` / `multiplyMatrices()` sur slots immobiles & translation pure, skip upload `instanceMatrix` sur batchs statiques)                                                                                                                                   | **Bit-exact 0-ULP prouvé** (`Float64Array` + tests + 0/255 Vulkan)               | ABBA S2 HIGH **Neutre (−0,46 %)** (GPU-bound, pic max −8,3 ms) ; microbench CPU `sync` **−19,1 %** (scroll) / **−57,5 %** (statique) | +115 LOC + cache `Float64Array` par slot                                                                                            | ✅ Fait (Lot 1)                 |
| H   | **Horizon map relief** (horizon mapping) : pré-calculer au chargement, en espace texture, l'angle d'horizon du heightfield sur 8 directions (2 RGBA8) → auto-ombre = 1–2 fetches + interpolation au lieu de 4 taps. Espace texture → indépendant de l'orientation des instances (rochers tournés). ⚠️ Pas dans un canal de la static shadow map (espace monde, résolution ≫ texel relief) | Non bit-exact (terminateur légèrement plus doux) — régression minimale contrôlée | Moyen–fort sur toutes les surfaces relief éclairées                                                                                  | +2 textures RGBA8 par jeu relief (VRAM) + bake boot (CPU/worker)                                                                    | ⬜ À faire                      |
| I   | Hauteur au **mip correspondant au footprint** dans le march lointain (au lieu de mip 0)                                                                                                                                                                                                                                                                                                   | Non bit-exact (profil de hauteur filtré ; réduit aussi l'aliasing)               | Moyen à distance                                                                                                                     | À combiner avec C (même zone), pas isolément ; planche avant/après                                                                  | ⬜ À faire                      |
| J   | **Policy résolution prod** : HTTPS o2switch = +23 % pixels internes vs HTTP LAN (ULTRA 1143×514 vs 1029×462). Investiguer DPR/viewport/resScale (hors rendu, aucune piste A–I n'y touche)                                                                                                                                                                                                 | N/A                                                                              | Jusqu'à ≈ +10 % FPS prod si aligné (à prouver)                                                                                       | Choix produit : garder la résolution prod (plus net) ou l'aligner                                                                   | ⬜ À investiguer                |

**Exclu (dégrade la qualité)** : compression ASTC/KTX2 des +31 % de textures (lossy), réduction du nombre de pas sans adaptativité, retrait d'occluders.

## 4. Reprise par un agent (handoff)

- **Branche de départ** : tête du stack #78 = `feat/gring-pbr-gold-silver` (PR #83). Stack : #76 → #77 → #79 → #80 → #81 → #82 → #83 (base `main` = `v0.14.0`). Décision branche (nouvelle PR au-dessus de #83 vs commit sur #83) **non tranchée** : demander à l'humain.
- **Baseline de comparaison** : `512c3d9` (queue déployée prod o2switch). Runs de référence : `benchmarks/runs/2026-12-11T20-24-52-726Z_*` (Redmi local), `2026-12-11T20-38-15-760Z_*` (Redmi prod), `2026-12-11T20-13-20-884Z_*` (Desktop). Runs `v0.14.0` non archivés dans le repo (re-générables via `git worktree` + `task serve:lan PORT=8081` + `task perf:matrix PORT=8081`).
- **Prod** : `task perf:matrix CLI_ARGS="--url https://<prod>/iron-bastion/index.html?debug=1 ..."` (`?debug=1` requis pour exposer l'API de bench hors LAN, cf. `src/core/debugGate.js`). Attention : résolution interne prod ≠ LAN → ne comparer prod qu'à prod.
- **Pièges rencontrés** :
  - Hook `adb-taskfile-guard` : bloque toute commande contenant `adb` hors `task` (y compris l'analyse offline CSV / `compare_profiles.mjs`). Lire les CSV depuis `benchmarks/runs/<runId>/matrix_flat.csv`.
  - `perf:matrix` modifie `docs/public/data/benchmarks-history.bin` (archivage) → `git checkout -f` nécessaire avant de changer de commit dans un worktree.
  - Résolution adaptative (DRS) : seul **HIGH** a une résolution fixe sur S2 → utiliser HIGH pour les A/B de cellule ; BALANCED/ULTRA varient (904–1503 px).
  - Thermique : laisser redescendre CPU HAL < 40 °C entre runs (≈ 5 min) ; `WRITE_SETTINGS` haptics refusé (best-effort, non bloquant).
- **Commit/push** : jamais sans validation humaine explicite (cf. `GEMINI.md`).

## 5. Protocole de validation (quand repris)

1. Ordre : **D → B → G** (bit-exact attendu), puis **C + I** (ensemble), puis **E**, puis **H** ; **F** en dernier ; **J** en parallèle (hors rendu). **Mesurer après chaque piste** (gain isolé par piste).
2. ISO visuel, par device : `tests/render_determinism.test.mjs` + PNG S1/S2/S3 avant/après + diff. Seuils : diff max ≤ 1/255 par canal = bit-exact ; sinon PSNR > 60 dB = identique à l'œil ; en dessous → planche avant/après et validation humaine.
3. Gain : S2 × BALANCED/HIGH/ULTRA en **3 répétitions ABBA** (`task perf:matrix` avec `--presets BALANCED,HIGH,ULTRA --stages 3_sector2_canyon`), puis matrice complète `task serve:lan` + `task perf:matrix` et A/B vs `512c3d9`.
4. Cibles (moyenne des échantillons disponibles) :

| Preset S2          | Dir | Base (moy.)               | Queue (moy.)       | Écart à combler |
| ------------------ | --- | ------------------------- | ------------------ | --------------- |
| HIGH               | ↑   | 74,2 (72,5 / 77,0 / 73,2) | 62,7 (62,5 / 62,8) | +18 %           |
| BALANCED           | ↑   | 85,0 (85,6 / 84,8 / 84,7) | 74,7 (74,1 / 75,2) | +14 %           |
| ULTRA              | ↑   | 55,6 (55,4 / 55,7)        | 47,2               | +18 %           |
| Global 30 cellules | ↑   | 83,0                      | 80,3               | +3,4 %          |

Aucune fourchette de gain n'est garantie avant mesure : les estimations externes (ex. « +11–19 % avec A–D ») reposent sur A, désormais ≈ nul. Hypothèse de travail : D + C/I + E + H nécessaires pour viser la parité BALANCED/HIGH ; ULTRA probablement juste sous la base.

## 6. Résultats Lot 1 (`D → B → G`, 2026-12-12, branche `perf/relief-pom-s2`)

Run archivé 30 cellules : `benchmarks/runs/2026-12-12T22-53-01-437Z_23090RA98G_iron-bastion-matrix-auto` vs baseline locale `512c3d9` (`2026-12-11T20-24-52-726Z_23090RA98G_iron-bastion-matrix-auto`), Redmi Note 13 Pro+ 5G Brave 120 Hz.

| Métrique (matrice 30 cellules)  | Dir   | Baseline `512c3d9` | Lot 1 (`D+G`)      | Δ                           | Verdict                      |
| ------------------------------- | ----- | ------------------ | ------------------ | --------------------------- | ---------------------------- |
| FPS moyen global (30 cellules)  | ↑     | 80,30              | **81,76**          | **+1,46 (+1,82 %)**         | Progression (+)              |
| 1% Low global (FPS)             | ↑     | 38,14              | **38,38**          | +0,24 (+0,63 %)             | Progression (+)              |
| Frame avg / p95 (ms)            | ↓     | 13,82 / 23,59      | **13,48 / 22,75**  | **−2,42 % / −3,55 %**       | Progression (+)              |
| CPU Prep / Sub (ms)             | ↓     | 1,44 / 3,83        | **1,35 / 3,53**    | **−6,61 % / −7,80 %**       | Progression (+)              |
| S2 Canyon BALANCED (1017×457)   | ↑     | 74,1               | **76,5**           | **+2,4 (+3,2 %)**           | Progression (+)              |
| S2 Canyon HIGH (1098×493)       | ↑     | 62,5               | **66,0**           | **+3,5 (+5,6 %)**           | Progression (+)              |
| S2 Canyon ULTRA (1029×462, p95) | ↑ / ↓ | 47,2 (41,5 ms)     | **49,9 (33,3 ms)** | **+2,7 (+5,7 %) / −8,2 ms** | Progression (+)              |
| Textures GPU moy. (VRAM HIGH)   | ↓     | 52,13 (63,43 MB)   | 54,93 (63,93 MB)   | +2,80 (+0,50 MB)            | Coût maîtrisé (budget 96 MB) |

- **ABBA isolés S2 HIGH (`1098×493`)** : **D** `+3,03 FPS (+4,86 %, 62,43 → 65,47, 3×3)` → gardée ; **B** `−3,65 FPS (−5,66 %, 64,50 → 60,85, ABBA)` → revertée ; **G** `−0,30 FPS (−0,46 %, 65,60 → 65,30, ABBA)` Neutre sur GPU-bound S2 mais `−19,1 %` (scroll) / `−57,5 %` (statique + 0 upload GPU) sur microbench CPU → gardée.
- **Lot 2 suivant** : `C + I` (early-out ray-march + mipmap sur R8), puis `E` (pas adaptatifs continus), puis `H` (horizon map relief).
