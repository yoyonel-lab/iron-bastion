# ADR-0007 : Dérivation Automatique Multi-OBB depuis la Géométrie 3D (Rotating Calipers + OBBTree Sutherland–Hodgman)

- **Statut** : Accepté
- **Date** : 2026-11-30
- **Périmètre** : `src/core/obbFitter.js`, `src/entities/arwingHitboxes.js`, `src/entities/enemyHitboxes.js`, `src/entities/bossHitboxes.js`, `src/entities/sceneryHitboxes.js`, `src/physics/entityHitboxes.js`, `src/entities/IronBastionBoss.js`, `src/entities/CanyonGoliathBoss.js`, `src/entities/AmazonBoaBoss.js`, `scripts/sync_hitboxes.mjs`, `tests/obb_fitter.test.mjs`, `Taskfile.yml`

---

## 1. Contexte & diagnostic empirique

Historiquement, les boîtes orientées (OBB) de l'Arwing, des 10 classes d'ennemis, des 3 boss et des 12 prototypes de décors collidables étaient saisies **manuellement** en constantes numériques dans `src/physics/entityHitboxes.js` et `src/physics/geometry.js`. Dès qu'un mesh 3D évoluait (refonte HD de l'Arwing MK-IV, mise à l'échelle `baseScale` S3 `1.22–1.26×`, pivot `hullRig` à `180°` du Goliath, géométries composites de décors), les hitboxes dérivaient silencieusement.

L'audit empirique contre les sommets réels des `BufferGeometry` Three.js a mesuré des écarts majeurs :

- **Arwing MK-IV (8 OBB manuels)** : seulement **`73.1 %`** des sommets réels contenus dans les boîtes après refonte HD (`26.9 %` de la cellule hors hitbox).
- **10 classes d'ennemis (à `baseScale` réel)** : containment compris entre **`59.9 %`** (`interceptor`) et **`85.1 %`** (`wasp_toucan`), moyenne **`75.4 %`**, avec jusqu'à **`1.17 u`** d'erreur sur `wasp_toucan`.
- **12 décors collidables** : containment entre **`0.0 %`** (`pirogue` totalement hors cible) et **`85.8 %`** (`islet`), moyenne **`51.5 %`** (`waterfall` falaises `8.5 %`, `snag` `31.3 %`, `junglearch` `37.2 %`, `carbet` signe `hutOffsetX` inversé).
- **3 Boss** : ~250 lignes d'offsets manuels dans `entityHitboxes.js` nécessitant une maintenance manuelle à chaque ajustement de tourelle, volet, lame diagonale ou anneau dorsal.

---

## 2. État de l'art & options évaluées

| Méthode de calcul d'OBB | Complexité | Volume mort / Fidélité | Compatibilité formes non-convexes (ailes delta, portiques, pattes) | Décision |
| :--- | :---: | :--- | :--- | :--- |
| **A. AABB / OBB unique par PCA** *(Gottschalk et al., SIGGRAPH 1996 — covariance des sommets/triangles)* | `O(N)` | Sensible à la densité non uniforme de sommets ; échoue à aligner les arêtes droites de polygones symétriques | Mauvaise (1 seule boîte englobe le vide devant les ailes delta ou sous les arches) | **Rejeté** |
| **B. MVBB 3D exact** *(O'Rourke 1985 `O(n³)`)* / **Approximation `(1+ε)`** *(Barequet & Har-Peled 2001)* | `O(n³)` / `O(n + 1/ε⁴·⁵)` | Optimal sur un nuage convexe unique | Insuffisant seul sans décomposition multi-boîtes ; coût élevé et axes arbitraires non alignés aux axes de roulis/symétrie du jeu | **Rejeté** |
| **C. Hybride Enveloppe Convexe 2D (Andrew) + Rotating Calipers (Toussaint 1983) + OBBTree récursif par clipping exact Sutherland–Hodgman (`Z` & `Y`)** | `O(N log N)` | **95.9 % → 100.0 %** de containment sur tous les modèles ; extraction exacte des angles de flèche/dièdre (`rotZ`) | **Excellente** : partitionne par `aPartId` / nœud Three.js, découpe proprement les trapèzes en flèche et cylindres 1-segment, préserve les arches et ouvertures traversables | **Retenu** |

### Pourquoi l'architecture hybride **Offline SSOT + Boot Boss** ?

| Catégorie d'entités | Stratégie de calcul | Coût CPU au boot | Justification |
| :--- | :--- | :---: | :--- |
| **Arwing (14 OBBs), 10 Ennemis (56 OBBs), 12 Décors** | Pré-calcul déterministe offline via `task hitboxes:sync` écrit dans `src/physics/entityHitboxes.js`, verrouillé en CI par `task hitboxes:check` & `tests/obb_fitter.test.mjs` | **`0.00 ms`** | Géométries de prototypes statiques ; évite toute construction temporaire de 23 meshes Three.js au démarrage mobile tout en garantissant `0` dérive par CI |
| **3 Boss (`IronBastion`, `CanyonGoliath`, `AmazonBoa`)** | Calcul dynamique one-shot via `attachBossAutoHitboxes(boss)` directement dans les 3 constructeurs de boss | **`15.82 ms`** *(total 3 boss)* | Hiérarchie multi-nœuds articulés (`shieldGens`, `barbettes`, `shutterL/R`, `core`, `hullRig`, `headGroup`, `spineInsts`) déjà instanciée en mémoire ; zéro duplication de constantes |

---

## 3. Décision retenue & algorithmes (`src/core/obbFitter.js`)

```mermaid
flowchart LR
  MESH["BufferGeometry Three.js<br/>(aPartId · nœuds animés · visible)"] --> EXT["Extraction triangles monde/local<br/>(exclusion VFX additifs & !visible)"]
  EXT --> CLIP["Clipping exact Sutherland-Hodgman<br/>clipTrianglesBySlabZ (ailes/coques)<br/>clipTrianglesByPlaneY (cylindres 1-seg)"]
  CLIP --> CH["Enveloppe convexe 2D<br/>Andrew Monotone Chain O(N log N)"]
  CH --> RC["Rotating Calipers 2D<br/>(Toussaint 1983) → angle cant/dièdre"]
  RC --> SPLIT["Split OBBTree glouton<br/>(si ratio gain volume ≥ seuil)"]
  SPLIT --> OUT1["SSOT statique (sync_hitboxes.mjs)<br/>Arwing 14 · Ennemis 10 · Décors 12"]
  SPLIT --> OUT2["Dynamique boot (bossHitboxes.js)<br/>Bastion 14 · Goliath 19 · Boa 27"]
```

### Invariants géométriques garantis

1. **Clipping exact des triangles sur cylindres 1-segment (`clipTrianglesByPlaneY`)** : sur un cylindre à 1 segment vertical (tronc de palmier `islet`, tibias d'araignée `cayman`), les sommets n'existent qu'aux bouchons inférieur et supérieur. Filtrer par sommets échouait ; le découpage exact des arêtes par plan `Y = cutY` préserve l'exactitude des tranches.
2. **Exclusion stricte des VFX & objets masqués** : les matériaux `AdditiveBlending` (plumes réacteurs, halos, faisceaux laser) et les maillages `!obj.visible` (ex. `tipOrb` masqués sur les pointes de lames du Goliath) sont ignorés lors de l'extraction.
3. **Préservation des ouvertures traversables & classes physiques** :
   - Portiques creux (`oilrig`, `bridge`, `junglearch`) et chute d'eau (`waterfall`) découpés par composants structurels (`deck`, `leg`/`pier`, falaises latérales) sans boucher la zone de passage.
   - Arche sous-ventre de la Mecha-Mygale (`cayman`) préservée via décomposition fémur + tibia par patte (`4 × 2` OBBs) + cœur dorsal + châssis.
   - Filtre par cône diagonal `45°` sur les 4 lames du `CanyonGoliath` pour isoler les lames fines des nacelles cardinales.
   - Scellement des volets (`shutterL/R`, `pad: 0.22`) pour empêcher tout tir en Phase A de traverser un interstice frontal vers le noyau sous `BOSS_BOLT_VULN_PAD`.
4. **Bornage corridor `Ω`** : les boîtes de décors émises par `emitIfReachable` restent clampées verticalement à `[baseY, baseY + CORRIDOR_MAX_REACH_Y]` et latéralement à `[-CORRIDOR_BOUND_X - 8, +CORRIDOR_BOUND_X + 8]`.

---

## 4. Résultats empiriques A/B mesurés (Local Node / WebGL2 Vulkan)

| Métrique | Dir. opt. | Avant (Manuel) | Après (Auto-OBB) | Delta | Verdict |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Containment Arwing** (sommets réels) | `↑` | `73.1 %` (`8` OBB) | **`99.4 %`** (`14` OBB) | `+26.3 pts` | **Progression (+)** |
| **Containment 10 Ennemis** (`min → moy`) | `↑` | `59.9 % → 75.4 %` | **`95.9 % → 99.6 %`** | `+36.0 / +24.2 pts` | **Progression (+)** |
| **Containment 12 Décors** (`min → moy`) | `↑` | `0.0 % → 51.5 %` | **`100.0 % → 100.0 %`** | `+100.0 / +48.5 pts` | **Progression (+)** |
| **Lignes de hitboxes manuelles `entityHitboxes.js`** | `↓` | ~540 lignes manuelles boss/décors | **`0`** *(généré/dynamique)* | `-540 LOC` | **Progression (+)** |
| **Dérivation boot 3 Boss** (`attachBossAutoHitboxes`) | `↓` | `0 ms` *(constantes dérivées)* | **`15.82 ms`** *(one-shot)* | `+15.82 ms` | **Neutre (=)** |
| **Vérification CI complète** (`task hitboxes:check`) | `↓` | Absent | **`158.4 ms`** | `+158.4 ms` CLI | **Neutre (=)** |
| **Raycast SAT `cayman`** (10 OBBs, 20k itér.) | `↓` | — | **`0.832 µs/query`** | — | **Progression (+)** |
| **Raycast SAT `CanyonGoliath`** (19 OBBs, 10k itér.) | `↓` | — | **`8.393 µs/query`** | — | **Neutre (=)** |
| **`sim.stepPhysics(1/60)` S1** (1 200 ticks) | `↓` | — | **`25.69 µs/step`** (`0.15 %` frame) | — | **Progression (+)** |
| **Couverture 6 modules OBB** (`line / branch / func`) | `↑` | `77.8 %` func *(code mort)* | **`99.88 % / 88.93 % / 100.00 %`** | `+22.2 pts` func | **Progression (+)** |
| **`task audit:gpu`** (6 stages VRAM/Shader/Leaks) | `↓` | — | **`0` warnings, `0` leaks, `79/95` progs** | — | **Neutre (=)** |
| **`task perf:matrix` Android** (Redmi Note 13 Pro+ 5G) | `↑ / ↓` | — | **Non testé** *(ADB absent lors de la session)* | — | **Bloqué / Untested** |

---

## 5. Invariants verrouillés en CI

- **`tests/obb_fitter.test.mjs`** :
  - Recouvrement exact d'un rectangle tourné par `convexHull2D` + `minAreaRect2D` (Rotating Calipers).
  - Réduction de volume par `fitMultiObbFromPoints` / `fitMultiObbFromTriangles` + clipping Sutherland–Hodgman sur entrées vides et non-convexes.
  - **Verrou zéro-dérive** entre `computeArwingHitboxParts()` / `computeAllEnemyHitboxProfiles()` / `computeAllSceneryHitboxProfiles()` et les constantes exportées dans `src/physics/entityHitboxes.js` (`≥ 95 %` de containment Arwing).
  - Vérification de `attachBossAutoHitboxes()` sur les 3 boss (`IronBastion`, `CanyonGoliath`, `AmazonBoa`).
- **`task hitboxes:check`** (`node scripts/sync_hitboxes.mjs --check`) : échoue immédiatement (exit ≠ 0) si un mesh 3D a changé sans resynchronisation `task hitboxes:sync`.
- **Couverture ≥ 80 % par fichier** : `obbFitter.js` (`99.68 %`), `arwingHitboxes.js` (`100 %`), `enemyHitboxes.js` (`99.56 %`), `bossHitboxes.js` (`100 %`), `sceneryHitboxes.js` (`100 %`), `entityHitboxes.js` (`100 %`).

---

## 6. Suites SSOT intégrées & limites connues

- **Purge des constantes mortes & harmonisation SSOT (`worldSpecs.js`, Lots R1–R4)** :
  - `src/core/worldSpecs.js` centralise `ARWING_SCALE`, `ARWING_ANCHORS`, `BOSS_BEAM_SPEC`, `CORRIDOR_BOUNDS` et `GRING_SPEC`.
  - Les bouches laser Arwing (`combatSystem.js`) sont dérivées de `ARWING_ANCHORS × ARWING_SCALE` et **tournées par `currAttitudeQuat × currRollQuat`** (tirs alignés sur les ailes en banking/Barrel Roll).
  - Les faisceaux boss (`CanyonGoliathBoss`, `AmazonBoaBoss`, `PhysicsEngine`, `st4dDebugOverlay`) partagent `BOSS_BEAM_SPEC` (`length = 130`, `hitRadius = 2.2` Goliath / `1.35` Boa), supprimant les `30 m` invisibles et le rayon surdimensionné `2×–6×`.
  - `worldArenas.js` dérive `e.radius` de `getEnemyBroadphaseRadius()`, `PhysicsEngine.intersectsRingPlayer()` applique `GRING_SPEC` (`3.6 u` + garde Z `0.45 u`), `OBSTACLE_HITBOX` et `7/11` champs morts de `COMBAT_HITBOX` sont supprimés, et `bossShadows.js` / `contactAo.js` / `waterVfx.js` / `waterPenetration.js` / `shipDamage.js` consomment tous les mêmes SSOT géométriques.
- **Limite matérielle** : le profiling mobile (`task perf:matrix` sur Redmi Note 13 Pro+ 5G) reste à exécuter dès reconnexion ADB pour valider empiriquement l'impact `0 ms` en vol sur Mali-G610.
