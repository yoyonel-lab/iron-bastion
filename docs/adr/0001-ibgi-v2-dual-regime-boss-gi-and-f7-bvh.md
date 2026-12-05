# ADR-0001 — GI pré-bakée bi-régime `IBGI v2` (`corridor` / `arena`), verrouillage de phase SSOT & refonte Inspecteur F7

- **Statut** : Accepté & déployé (`assets/gi/sectors.gi.bin` v2)
- **Date** : 2026-11-28
- **Quadrants liés** : [Explications — GI Ambient Cube & Stockage `IBGI v2`](../explanation/gi-ambient-cube-calcul-et-stockage.md) · [Explications — Placement Sondes GI & `IBGI v2`](../explanation/placement-sondes-gi-omega.md) · [How-To — Profiler & F7](../how-to/profiler-en-local.md) · [Référence — Benchmarks Multi-Plateformes](../reference/benchmarks-mobiles.md)

---

## 1. Contexte & constats empiriques

Un audit WebGL2 en direct couplant la Global Illumination BVH (`src/graphics/giSystem.js`, `src/graphics/giBinary.js`), l'overlay debug 3D (`src/graphics/giInspector.js`) et les cinématiques d'entrée/combat boss (`BOSS_APPROACH` → `BOSS_REVEAL` → `BOSS_COMBAT`) + la chute de cascade S3 (`plateauY : 14 → 0`) a mis en évidence **7 défauts couplés** :

1. **Ancres de phase GI dans la zone nettoyée (`36 m` vs `42 m`)** : `giSystem.js` utilisait un seuil local `36 m` au lieu de la source unique `ARENA_CLEAR_HALF_X = 42 m` (`src/core/bossApproach.js`). Les ancres S1 (`|x| = 37, 39`) et S3 (`|x| = 36, 38`) se figeaient sur `approachCleared = true` durant `BOSS_APPROACH`, provoquant un téléport de **`-141.7 m`** et une dérive cumulée jusqu'à **`176.2 m`**.
2. **Faux positif de wrap à l'arrêt** : la garde `Math.abs(currPos.z - prevPos.z) < 1e-6` interprétait `worldSpeed === 0` (`BOSS_REVEAL` fin de freinage, `BOSS_COMBAT`, `PAUSED_PHOTO`) comme un wrap périodique `355 m`.
3. **Ombres & émetteurs HDR fantômes en arène boss** : le volume GI unique `IBGI v1` conservait les portiques centraux (`oilrig`, `bridge`, `junglearch`) et leurs balises HDR (`hdrFlare`, `hdrStrobe`, `cabinLantern`) alors que le couloir central (`|x| < 42 m`) est nettoyé avant `BOSS_REVEAL`. Le boss traversait des bandes d'ombre fantômes (swing d'irradiance S1 jusqu'à **`2.5×`**).
4. **Corruption du lattice F7 à l'ouverture tardive** : ouvrir `F7` pendant `BOSS_REVEAL`/`BOSS_COMBAT` reconstruisait le lattice depuis des slots mutés/nettoyés (`Reloc : 10 vs 5` S1, `24 vs 3` S2, `43 vs 17` S3).
5. **Brouillard wireframe & saturation S3 dans F7** : `InstancedMesh(BoxGeometry, wireframe: true)` rendait `11 884` boîtes triangulées (avec diagonales) en S3 sans filtrer les slots nettoyés ni le `y` par slot lors de la cascade S3 (décrochage vertical de `14 m`).
6. **Biais `Arwing ΔE` en 2-Bounce** : `traceAmbientCubeBvh` ignorait `options.rays` et comparait le GPU 2-Bounce contre un Ground Truth 1-Bounce.
7. **Désynchronisation F4/F6** : le scrub timeline `F6` ne réinvalidaient pas le cache BVH `F7`, et `F4` masquait les hitboxes boss durant `BOSS_APPROACH` ainsi que les obstacles restants durant `BOSS_REVEAL`.

---

## 2. Options considérées

| Option | Description | Verdict | Motif principal |
| :--- | :--- | :---: | :--- |
| **Option A (retenue)** | Pré-bake binaire **`IBGI v2` bi-régime** (`corridor` + `arena` périodique `355 m`), verrouillage ancres `ARENA_CLEAR_HALF_X` + `wrappedThisTick`, F7 `LineSegments` 1-DC + séparation canonique/live | **Retenue** | **`0 ms`** bake runtime, **`32.0 KiB`** VRAM constants (`+0 KiB`), **`+0` draw call**, éclairage arène physiquement exact quelle que soit la phase de fin de Phase 1. |
| **Option B** | Re-bake CPU BVH à la volée à l'entrée de `BOSS_APPROACH` / `BOSS_COMBAT` | Rejetée | Gel CPU ARM mesuré à **`1 470 ms`** sur S3 (`60 692` triangles) sur Mali-G610 / MT6886 ; incompatible avec le budget `0 ms` runtime. |
| **Option C** | Désactiver la GI (`giMode = 0`) dès `BOSS_APPROACH` / Phase 2 | Rejetée | Transition visuelle brutale (`HemisphereLight` plate) et perte des rebonds colorés des falaises S2, seastacks S1 et berges S3 sur le boss et l'Arwing. |

---

## 3. Décision retenue

### 3.1 Verrouillage de phase SSOT & garde de wrap explicite
- `src/graphics/giSystem.js` importe `ARENA_CLEAR_HALF_X` (`42 m`) directement depuis `src/core/bossApproach.js` pour `pickGiPhaseAnchorPair` (ancres périphériques garanties : `seastack` S1 `|x| ∈ {46, 54}`, `canyoncliff` S2 `|x| ∈ {42, 46}`, `junglebank` S3 `|x| = 56`).
- `src/gameplay/cameraRig.js` remet `wrappedThisTick = false` dans `savePrevState`, `src/gameplay/sector.js` pose `wrappedThisTick = true` uniquement dans `wrapSceneryItem`, et `src/graphics/giSystem.js` + `src/graphics/staticShadows.js` consomment `wrappedThisTick || |Δz| > CORRIDOR_SPAN * 0.5`.

### 3.2 Format binaire `IBGI v2` bi-régime (`corridor` ↔ `arena`)
- `src/graphics/giBinary.js` passe à `GI_BIN_VERSION = 2` et encode `regime ∈ {0: corridor, 1: arena}` à l'offset `+64` de chaque entrée 80 octets (aucune augmentation de la taille d'entrée). `computeGiSourceHash` intègre `ARENA_CLEAR_HALF_X`.
- `scripts/bake_gi_assets.mjs` génère les **6 variantes** (`S1/S2/S3 × corridor/arena`) dans `assets/gi/sectors.gi.bin` (`372.5 KiB` bruts, `bfBad = 0` sur les 6 variantes) en extrayant pour `arena` uniquement les slots `|x| >= ARENA_CLEAR_HALF_X` (`0` portique, `0` émetteur HDR central).
- Au runtime, `resolveGiRegime(state, sceneryList)` bascule la paire de textures GPU unique (`32.0 KiB` constants) vers `arena` dès que `activePhase === 2`, `fsm ∈ {BOSS_REVEAL, BOSS_COMBAT, BOSS_DEFEATED}`, ou que plus aucun portique actif ne subsiste devant le joueur en `BOSS_APPROACH`.

### 3.3 Refonte Inspecteur F7 & parité F4/F6
- `src/graphics/giInspector.js` découple strictement :
  - le **lattice canonique** (`ensureCanonicalPack`, basé sur `reg.canonicalPosMap` + `regime`) qui reste 1:1 avec `IBGI v2` même sur ouverture tardive ;
  - le **BVH live** (`ensureLiveBvhPack`, filtré par `excludeCleared`, `visibleOnly` en `BOSS_COMBAT`, `useSlotY` lors du split d'altitude cascade S3 `y ∈ {0, 14}`, `includeGhostWraps: false`), rendu en **1 draw call `THREE.LineSegments`** (`12` arêtes AABB sans diagonales, `customProgramCacheKey: 'gi-inspector-bvh-lines-v2'`, profondeur auto BFS plafonnée à `<= 1 200` boîtes + mode `All Leaves`, culling visible `z ∈ [-265, +32]`).
- `src/graphics/giProbeBaker.js` honore `options.rays` (`32` / `64` / `96`) et `giInspector.js` décode `vol1bHalf` via `unpackGiVolumeHalfFloatToCubes` pour évaluer un Ground Truth **2-Bounce** fidèle dans `Arwing ΔE`.
- `src/app/debugClock.js` + `src/main.js` ajoutent `onTimelineSeek` pour invalider le cache F7 au scrub F6 ; `src/graphics/st4dDebugOverlay.js` aligne la visibilité des hitboxes boss (`BOSS_APPROACH`) et obstacles (`BOSS_REVEAL`).

---

## 4. Conséquences & vérification empirique

### Gains mesurés (WebGL2 Vulkan Desktop + Redmi Note 13 Pro+ 5G · Mali-G610 MC4)
- **Zéro dérive & zéro téléport** en cinématiques boss S1/S2/S3 (`maxDrift = 0.005 m`, `maxStepJump = 1.20 m/tick`, `0` saut `> 5 m`).
- **Stabilité irradiance boss** : swing `BOSS_REVEAL` ramené à **`0.0 %`** (S1/S2) et **`4.0 %`** (S3) ; **`0`** portique et **`0`** émetteur fantôme.
- **Lisibilité F7** : boîtes BVH arène réduites de `11 884 → 1 079` (S3), `1 105 → 96` (S1), `1 149 → 469` (S2) en `LineSegments` nets ; parité `Reloc` 100 % identique (`0 === 0` en arène) ; `0` décrochage vertical sur la cascade S3.
- **Budget GPU & mémoire** : **`32.0 KiB`** VRAM constants (`+0 KiB`), **`+0` draw call**, `0` leak textures/géométries (`task probe:gi`, `task audit:vram`), temps de chargement binaire `2.2 ms` Desktop / `2.5 ms` ARM (`+0.8 ms` one-shot au boot pour `372.5 KiB` au lieu de `186.3 KiB`).

### Invariants verrouillés en CI
- `task gi:bake:check` vérifie le magic/version `IBGI v2`, les 6 variantes, le checksum FNV-1a et `computeGiSourceHash`.
- `task test:unit` couvre le round-trip `IBGI v2`, `resolveGiRegime`, `wrappedThisTick`, le split altitude `useSlotY`, la parité 2B `ΔE` et l'invalidation F7.
- `task probe:gi` verrouille l'invariant `bossCinematicLocked` sur S1, S2 et S3 (`maxDrift < 0.05 m`, `maxStepJump < 5 m`, `liveEmitters === 0`, `livePortals === 0`, `relocMatch === true`, `gtBounces === 2`).

### Périmètre explicitement différé
- La rationalisation/unification des systèmes de caméra (dont le lissage des transitions de caméra d'entrée boss) est volontairement isolée dans une PR ultérieure dédiée afin de ne pas mélanger cinématique caméra et pipeline GI/BVH.
