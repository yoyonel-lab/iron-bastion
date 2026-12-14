# ADR-0019 : Binding R8 Baked AO par Atlas Partagés & Auto-Gating UV2 (`+0` Shader, `+0` Draw Call)

- **Statut** : Accepté
- **Date** : 2026-12-14
- **Portée** : `materials.js`, `aoAtlasUnwrapper.js`, `aoTextures.js`, `textures.js`, `vramAudit.js`, `bake_ao_atlases.mjs`, `ArwingRig.js`, `scenery.js`, `canyonScenery.js`, `jungleScenery.js`, `enemies.js`, `amazonEnemies.js`, `enemyDebris.js`, `*Boss.js`

## 1. Contexte

La PR #112 (`feat/s1-radar-bastion-sbx1`) a livré le pipeline Per-Pixel BVH Baked AO R8 (`aoAtlasUnwrapper.js`, `bake_ao_atlases.mjs`, `extractRedR8FromTexture`, `uBakedAoMap`/`uBakedAoWeight` dans `materials.js`) sur SBX-1 uniquement, où `radarBastionMat` et `radomeMat` étaient quasi-exclusifs.

Le déploiement sur l'ensemble des entités (Arwing MK-IV, 3 Boss, 9 ennemis, décors stables S1/S2/S3) fait face à trois verrous matériels et moteur :

1. **Budget shaders saturé (`93/95`, `dup=0`)** : interdiction absolue d'ajouter `#ifdef USE_BAKED_AO` ou de dupliquer des matériaux (`MeshStandardMaterial`) par entité.
2. **Marge VRAM `MOBILE` serrée (`39.34 / 42.00 MB`, marge `2.66 MB`)** : chaque atlas `256²` R8 mipmappé coûte `85.3 KB`, `128²` R8 coûte `21.3 KB`, `512²` R8 coûte `341.3 KB`.
3. **Invariant Three.js `0.187.0` (`WebGLRenderer.setProgram`)** : quand deux meshes consécutifs partagent le même `MeshStandardMaterial` (`material.id === _currentMaterialId`), `refreshMaterial` reste `false` et `WebGLUniforms.upload()` n'est **pas** rappelé. Muter `uBakedAoMap` dans `mesh.onBeforeRender` sur un matériau partagé (`darkDeckMat`, `yellowModuleMat`, `canyonBridgeMat`, `woodPlankMat`, `crawlerDarkMat`, `darkMetalMat`, etc.) échoue silencieusement.

## 2. Décision

### 2.1 Auto-Gating UV2 dans `materials.js` (`+0` shader, `+0` matériau)

Dans le fragment shader PBR existant (`buildAoMapFrag`) :

```glsl
float _macroAo=(uBakedAoWeight>0.5&&vAoUv.x>0.0005)?texture2D(uBakedAoMap,vAoUv).r:vVertAo;
```

- Tout mesh muni d'un attribut `aAoUv` (généré avec `gutterPx >= 2` sur `size <= 512`, garantissant `u >= 2/512 = 0.0039 > 0.0005`) lit l'atlas R8 par pixel. L'unwrapper (`aoAtlasUnwrapper.js`) lève explicitement une erreur si `rx + (gutterPx / size) * rw <= 2 × BAKED_AO_UV_GATE_MIN` (`0.001`), verrouillant l'invariant à la construction.
- Tout mesh **sans** `aAoUv` partageant le même matériau (rochers procéduraux, berges/îlots organiques, volets animés, moignons de fracture) reçoit la valeur générique WebGL2 `(0.0, 0.0)` et retombe sans couture sur `vVertAo` (vertex AO Bunnell).
- **Garde d'appairage atlas ↔ UV2 (`validateBakedAoBindings`)** : chaque mesh unwrappé est taggé (`mesh.userData.aoAtlasId`), permettant de vérifier en dev/tests que le `uBakedAoMap.value.name` lié correspond exactement à l'atlas attendu.

### 2.2 Stratégie de Binding à Deux Niveaux (Résident Global + Atlas Secteur Lazy-Swapped)

1. **Atlas résident global (`arwing_mk4_ao.webp`, `256²` R8 = `85.3 KB`)** : lié aux 6 matériaux exclusifs de l'Arwing (`whiteMat..frameMat`). Toujours résident.
2. **Atlas Monde par secteur (`s1_world_ao.webp`, `s2_world_ao.webp`, `s3_world_ao.webp`, `512²` R8 = `341.3 KB` max)** : emballe les gros décors stables + le boss du secteur en sous-rectangles UV2 disjoints (`subRect: [rx, ry, rw, rh]` via `unwrapAoAtlasGeometries`). Tous les matériaux partagés actifs du secteur lient cet unique atlas via `bindBakedAoAtlasToMaterials()`. Deux entités partageant un matériau dans le même secteur (ex. `CanyonBridge` + `CanyonGoliathBoss` sur `canyonBridgeMat`/`yellowModuleMat`, ou `Carbet` + `RiverRaft` sur `woodPlankMat`/`thatchRoofMat`) lisent chacune leur quadrant sans conflit ni changement d'état GL. **Règle anti-bleeding mipmap (Lots 2–4)** : chaque quadrant remplit son fond hors-charts par la moyenne AO du quadrant (jamais `255` blanc pur) et borne la dilatation strictement à l'intérieur du quadrant avec gouttière de bordure `>= 4 px`.
3. **Atlas Ennemis par secteur (`s1_enemies_ao.webp`, `s2_enemies_ao.webp`, `s3_enemies_ao.webp`, `256²` R8 = `85.3 KB`, 4 tuiles `128²`)** : résout les matériaux partagés inter-ennemis (`crawlerDarkMat` en S2, `darkMetalMat` en S3) et partage la référence `bakedAoUniforms` avec les clones `dmgMat` de `enemyDebris.js`.
4. **Cycle de vie lazy par secteur** : seul le secteur actif maintient ses atlas Monde + Ennemis en VRAM ; l'ancien secteur est délié et `dispose()` lors du passage S1 → S2 → S3.
5. **Audit VRAM honnête** : `vramAudit.js` comptabilise explicitement `mat.userData.bakedAoUniforms.uBakedAoMap.value`.

### 2.3 Bilan Budget VRAM `MOBILE` (`42.00 MB` max)

| Composant résident pic | Format / Taille | VRAM R8 mipmappée | Delta vs PR #112 |
| :--- | :--- | :---: | :---: |
| PR #112 (`s1_radar_bastion` seul) | `256²` R8 | `85.3 KB` | — |
| Global `arwing_mk4` | `256²` R8 | `85.3 KB` | `+85.3 KB` |
| Secteur actif Monde (`Sx_world`, incl. SBX-1 en S1) | `512²` R8 | `341.3 KB` | `+256.0 KB` |
| Secteur actif Ennemis (`Sx_enemies`, 4× `128²`) | `256²` R8 | `85.3 KB` | `+85.3 KB` |
| **Pic total Baked AO actif** | **3 textures R8** | **`512.0 KB` (`0.50 MB`)** | **`+426.7 KB` (`+0.42 MB`)** |
| **Total `MOBILE` projeté** | — | **`39.76 / 42.00 MB`** | **Marge restante `2.24 MB`** |

## 3. Compromis (Tradeoffs)

| Option évaluée | Ce qu'on achète | Prix / Limite acceptée |
| :--- | :--- | :--- |
| **A. Atlas Partagés Secteur + Auto-Gating `vAoUv.x` (Retenue)** | `+0` shader (`93/95`, `dup=0`), `+0` matériau, `+0` draw call, `InstancedMesh` natif, mix baked/unbaked sur même matériau, pic `0.50 MB` VRAM | `subRect` UV2 déterministe + règle anti-bleeding inter-quadrants à maintenir par secteur ; `dispose()`/rebind à la transition S1→S2→S3 ; un atlas `512²` charge le secteur d'un bloc (~40–55 KB WebP) ; coût boot unwrap Arwing mesuré **`38.2 ms`** desktop à froid (**`0.0 ms`** en cache sur instances suivantes, ~80–120 ms estimé mobile ; précalcul offline des `aAoUv` envisageable en lot ultérieur si le budget boot mobile l'exige) |
| **B. Swap `uBakedAoMap` via `mesh.onBeforeRender`** | Atlas individuels libres par entité | **Incompatible** Three.js `0.187.0` (`refreshMaterial=false` sur matériau identique) ; forcer le re-upload imposerait des hacks GL fragiles et du state-thrashing |
| **C. `material.clone()` par entité** | Binding trivial 1:1 par entité | Viole la contrainte zéro duplication matériau, force `refreshMaterial=true` (re-upload complet PBR/lumières/ombres), casse `rebindSector3MaterialTextures` et risque perte `onBeforeCompile` |
| **D. `sampler2DArray` WebGL2 + `aAoLayer`** | Un seul sampler global multi-couches | Résolution uniforme forcée (4× VRAM gaspillée sur ennemis `128²` dans un array `256²`), `vec3` VBO (+50 % mémoire attribut), réécriture shader + inspecteur 2D |

## 4. Plan de Déploiement Empilé (Lots 1 → 5)

1. **Lot 1 (Socle + Arwing MK-IV)** : ADR-0019, auto-gating `vAoUv.x`, `subRect` dans `aoAtlasUnwrapper.js`, suivi `vramAudit.js`, `arwing_mk4_ao.webp` (`256²` R8, `groundPlane: null`), validation visuelle A/B.
2. **Lot 2 (Monde S1 + Boss 1)** : `s1_world_ao.webp` (`512²` R8 : SBX-1 + Oil Rig + Iron Bastion Boss + Sea Stacks).
3. **Lot 3 (Mondes S2/S3 + Boss 2/3)** : `s2_world_ao.webp` (Canyon Goliath + Canyon Bridge) & `s3_world_ao.webp` (Mecha-Boa + Carbet + River Raft/Pirogue + Jungle Arch) + swap VRAM inter-secteurs.
4. **Lot 4 (9 Ennemis S1/S2/S3)** : `s1/s2/s3_enemies_ao.webp` (`256²` R8 chacun = 4× `128²`) + partage `bakedAoUniforms` vers `enemyDebris.js` `dmgMat`.
5. **Lot 5 (Inspecteur, Docs, QA & Matrice Perf)** : `SceneryMaterialsInspector.vue`, Diátaxis + `README.md`, `task audit:gpu`, `task verify`, matrice Desktop + Android ADB Brave 120 Hz + vidéos `.mp4`.
