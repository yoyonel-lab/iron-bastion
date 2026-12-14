# ADR-0019 : Binding R8 Baked AO par Entité (Phase 1 Référence) & Auto-Gating UV2 (`+0` Shader, `+0` Draw Call)

- **Statut** : Accepté _(amendé en cours de PR #113 : Phase 1 = 1 map `256²` R8 dédiée par entité ; packing `subRect` requalifié en optimisation conditionnelle Phase 2)_
- **Date** : 2026-12-14
- **Portée (PR #113 → S2)** : `materials.js`, `aoAtlasUnwrapper.js`, `aoTextures.js`, `aoBaker.js`, `textures.js`, `vramAudit.js`, `bake_ao_atlases.mjs`, `ArwingRig.js`, `scenery.js`, `canyonScenery.js`, `IronBastionBoss.js`, `CanyonGoliathBoss.js`, `enemies.js`, `sceneryLod.js`, `GraphicEngine.js`, `main.js`, `SceneryMaterialsInspector.vue`, `ThreeModelViewer.vue`

## 1. Contexte

La PR #112 (`feat/s1-radar-bastion-sbx1`) a livré le pipeline Per-Pixel BVH Baked AO R8 (`aoAtlasUnwrapper.js`, `bake_ao_atlases.mjs`, `extractRedR8FromTexture`, `uBakedAoMap`/`uBakedAoWeight` dans `materials.js`) sur SBX-1 uniquement, où `radarBastionMat` et `radomeMat` étaient exclusifs.

Le déploiement sur les autres entités (Arwing MK-IV, décors S1/S2/S3, Boss, ennemis) fait face à trois verrous matériels et moteur :

1. **Budget shaders saturé (`93/95`, `dup=0`)** : interdiction absolue d'ajouter `#ifdef USE_BAKED_AO` ou de dupliquer des matériaux (`MeshStandardMaterial`) par entité.
2. **Marge VRAM `MOBILE` serrée (`39.34 / 42.00 MB` avant PR #113)** : chaque map `256²` R8 mipmappée coûte `85.3 KB` (`512²` R8 = `341.3 KB`, `128²` R8 = `21.3 KB`).
3. **Invariant Three.js `0.187.0` (`WebGLRenderer.setProgram`)** : quand deux meshes consécutifs partagent le même `MeshStandardMaterial` (`material.id === _currentMaterialId`), `refreshMaterial` reste `false` et `WebGLUniforms.upload()` n'est **pas** rappelé. Muter `uBakedAoMap` dans `mesh.onBeforeRender` sur un matériau partagé échoue silencieusement.

## 2. Décision

### 2.1 Auto-Gating UV2 dans `materials.js` (`+0` shader, `+0` matériau)

Dans le fragment shader PBR existant (`buildAoMapFrag`, utilisant la constante SSOT `BAKED_AO_UV_GATE_MIN = 0.0005` exportée par `aoAtlasUnwrapper.js`) :

```glsl
float _macroAo=(uBakedAoWeight>0.5&&vAoUv.x>0.0005)?texture2D(uBakedAoMap,vAoUv).r:vVertAo;
```

- Tout mesh muni d'un attribut `aAoUv` (généré avec `gutterPx >= 2` sur `size <= 512`, garantissant `u >= 2/512 = 0.0039 > 0.0005`) lit la map R8 par pixel. L'unwrapper (`aoAtlasUnwrapper.js`) lève explicitement une erreur si `minU <= 2 × BAKED_AO_UV_GATE_MIN` (`0.001`), verrouillant l'invariant à la construction.
- Tout mesh **sans** `aAoUv` partageant le même matériau (ex. `derrickGeo` de l'Oil Rig, `radarDish` rotatif, volets animés et moignons de fracture de l'Arwing, décors S2/S3 non encore bakés) reçoit la valeur générique WebGL2 `(0.0, 0.0)` et retombe sans couture sur `vVertAo` (vertex AO Bunnell).
- **Garde d'appairage atlas ↔ UV2 (`validateBakedAoBindings`)** : chaque mesh unwrappé est taggé (`mesh.userData.aoAtlasId` / `geometry.userData.aoAtlasId`, propagé sur `InstancedMesh` par `sceneryLod.js`), permettant de vérifier en dev, inspecteur 3D et tests que `uBakedAoMap.value.name` correspond exactement à la map attendue.

### 2.2 Stratégie en Deux Phases (Référence Entité-par-Entité d'abord, Packing Conditionnel ensuite)

1. **Phase 1 — Base de référence dédiée par entité (décision active)** :
   - Chaque entité validée visuellement dispose de sa **propre map `256²` R8 (`85.3 KB`)** :
     - `arwing_mk4_ao.webp` (`whiteMat..frameMat`, résident global, `9.9 cm/px`)
     - `s1_radar_bastion_ao.webp` (`radarBastionMat`, `radomeMat`, `29.2 cm/px`)
     - `s1_oil_rig_ao.webp` (`oilRigMat`, assemblage unifié `0°/180°` + `derrickGeo` en occluder BVH pur, **`-6` Draw Calls**, `44.4 cm/px`)
   - Avantages immédiats : inspection 1:1 propre dans `SceneryMaterialsInspector.vue` (raytrace BVH 64 rayons au clic + depth testing), zéro bleeding inter-quadrants, validation visuelle indépendante entité par entité (prochaines cibles S1 à matériaux disjoints : `s1_sea_stacks_ao.webp` sur `reliefRockMat`, `s1_boss_iron_bastion_ao.webp` sur `darkDeckMat`/`reliefArmorMat`/`yellowModuleMat`).
   - **Audit VRAM honnête** : `vramAudit.js` comptabilise explicitement `mat.userData.bakedAoUniforms.uBakedAoMap.value` (dédupliqué par instance de texture).
2. **Phase 2 — Optimisation conditionnelle par Atlas Partagés (`subRect`, ultérieure)** :
   - Le support `subRect` dans `aoAtlasUnwrapper.js` (emballage à la résolution réelle `packSize = round(size × min(rw, rh))` préservant la gouttière exacte en pixels atlas) est conservé comme socle prêt pour la Phase 2.
   - Déclenché **uniquement après validation de la base de référence Phase 1**, soit lorsque deux entités d'un **même secteur** partagent un matériau (cas réel en S2/S3 : `CanyonBridge` + `CanyonGoliathBoss` sur `yellowModuleMat`, `Carbet` + `RiverRaft` sur `woodPlankMat`/`thatchRoofMat`), soit si la pression VRAM/requêtes HTTP l'exige, avec contrôle de non-régression visuel contre la référence Phase 1 et cycle lazy `dispose()`/rebind inter-secteurs.

### 2.3 Bilan Budget VRAM `MOBILE` (`42.00 MB` max)

| Étape / Composant actif                                                                                       | Format / Taille              |     VRAM R8 mipmappée      |              Total `MOBILE` (`audit:vram`)               |             Marge restante              |
| :------------------------------------------------------------------------------------------------------------ | :--------------------------- | :------------------------: | :------------------------------------------------------: | :-------------------------------------: |
| Baseline PR #112 (`s1_radar_bastion` seul)                                                                    | `1× 256²` R8                 |  `85.3 KB` _(non tracé)_   |                        `39.34 MB`                        |                `2.66 MB`                |
| **Livré PR #113+#115 — Phase 1 S1 complète** (Arwing + SBX-1 + Oil Rig + Sea Stacks + Boss S1 + 3 ennemis S1) | `5× 256²` + `3× 128²` R8     |   `474.7 KB` (`0.46 MB`)   |   `40.02 MB` _(incl. VBO `aAoUv`, `128²` sans mipmap)_   |                `1.98 MB`                |
| **Livré Phase 1 S1+S2 complète** (+ Cliff, Butte, Boulder, Bridge, Goliath, Crawler, Gunship, Interceptor)    | **`9× 256²` + `7× 128²` R8** | **`879.9 KB` (`0.86 MB`)** | **`40.46 MB`** _(incl. VBO `aAoUv`, `128²` sans mipmap)_ | **`1.54 MB`** _(alerte S3 `< 0.80 MB`)_ |
| Projection Phase 2 (si swap secteur S1→S2→S3 + packing)                                                       | `<= 512 KB` pic actif        |        `<= 0.50 MB`        |                 `<= 40.10 MB` _(estimé)_                 |              `>= 1.90 MB`               |

## 3. Compromis (Tradeoffs)

| Option évaluée                                                                                                   | Ce qu'on achète                                                                                                                                                                                           | Prix / Limite acceptée                                                                                                                                                                                                                                                                                        |
| :--------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Phase 1 : 1 map `256²` R8 par entité + Auto-Gating `vAoUv.x`, puis Phase 2 packing conditionnel (Retenue)** | `+0` shader (`93/95`, `dup=0`), `+0` matériau, **`-6` DC** sur Oil Rig unifié, inspection 1:1 propre par objet, `0` bleeding inter-quadrants, base de référence visuelle validée avant toute optimisation | `+85.3 KB` VRAM et `+1` requête HTTP WebP (~12–15 KB) par entité active ; ne résout pas seul les matériaux partagés intra-secteur en S2/S3 (traités en Phase 2 via `subRect` + swap secteur) ; coût boot unwrap à froid mesuré desktop (`~38 ms` Arwing, `0.0 ms` en cache) non encore mesuré sur Android ADB |
| **B. World Atlas `512²` d'emblée avant référence**                                                               | 1 seule requête HTTP par secteur, résout les matériaux partagés S2/S3 dès le départ                                                                                                                       | Introduit couplage multi-entités, complexité anti-bleeding inter-quadrants et régression inspecteur 3D avant même d'avoir validé le rendu AO de référence de chaque objet                                                                                                                                     |
| **C. Swap `uBakedAoMap` via `mesh.onBeforeRender`**                                                              | Maps individuelles même sur matériau partagé                                                                                                                                                              | **Incompatible** Three.js `0.187.0` (`refreshMaterial=false` sur matériau identique)                                                                                                                                                                                                                          |
| **D. `material.clone()` par entité**                                                                             | Binding trivial 1:1 par entité                                                                                                                                                                            | Viole le budget shaders (`93/95`), casse le batching et `rebindSector3MaterialTextures`                                                                                                                                                                                                                       |

## 4. Feuille de Route Empilée (PR #113 & Suite)

1. **PR #113 — Socle + Arwing MK-IV + Oil Rig unifié + Inspecteur BVH (Livré)** :
   - Auto-gating `vAoUv.x > BAKED_AO_UV_GATE_MIN`, `validateBakedAoBindings`, suivi VRAM `vramAudit.js`, `arwing_mk4_ao.webp` (`256²` R8).
   - `s1_oil_rig_ao.webp` (`256²` R8) sur assemblage canonique unifié (`0°/180°`, `derrickGeo` en occluder BVH pur, **`-6` DC**, garde raycast 20 pts piliers, `0 ULP` parité IBR2).
   - Inspecteur 3D `SceneryMaterialsInspector.vue` : raytrace BVH 64 rayons au clic (`inspectGroupBakedAoRays`, SSOT `BAKED_AO_MODEL_PARAMS` & `manifest.json`) avec `depthTest/depthWrite: true`.
2. **Phase 1 S1 complétée (PR #113 + #115 — Livré)** :
   - `s1_sea_stacks_ao.webp` (`256²` R8, `reliefRockMat`, BVH isolé par archétype `tall`/`short`, `28.3 cm/px`).
   - `s1_boss_iron_bastion_ao.webp` (`256²` R8, `darkDeckMat`/`reliefArmorMat`/`yellowModuleMat`, `40.6 cm/px` ; barbettes/rotors/volets destructibles exclus volontairement des occluders statiques pour éviter les empreintes fantômes après destruction).
   - 3 ennemis S1 compacts `128²` R8 (`s1_enemy_xfoil_ao.webp` `5.7 cm/px`, `s1_enemy_skimmer_ao.webp` `7.0 cm/px`, `s1_enemy_frigate_ao.webp` `15.8 cm/px`) en échantillonnage bilinéaire (`mipmaps: false`, `16.0 KB` VRAM/atlas, `0 %` bleeding inter-charts aux mips 2–3) avec partage `sharedBakedAoUniforms` entre `baseMat` et `dmgMat` (`+0` shader, `0` flash AO en dégâts).
   - **Invariant Phase 2 (`validateBakedAoBindings`)** : tout mesh portant `aAoUv` sur un matériau à `uBakedAoWeight > 0.5` **doit** déclarer un tag `aoAtlasId` explicite (détection immédiate d'un sampling involontaire sur matériau partagé).
3. **Phase 1 S2 complétée (8 maps indépendantes, 0 packing — Livré)** :
   - Décors S2 : `s2_canyon_cliff_ao.webp` (`256²` mip, `canyonRockMat`, BVH isolé V0/V1/V2, `59.6 cm/px`), `s2_desert_butte_ao.webp` (`256²` mip, `canyonButteMat`, BVH isolé `tall`/`short`, `25.7 cm/px`), `s2_river_boulder_ao.webp` (`128²` sans mipmap, `canyonBoulderMat`, `13.2 cm/px`), `s2_canyon_bridge_ao.webp` (`256²` mip, `canyonBridgeMat`/`canyonBridgeStoneMat`/`canyonBridgeYellowMat`, `39.7 cm/px`, strobes & mousse exclus).
   - Boss S2 : `s2_boss_canyon_goliath_ao.webp` (`256²` mip, `groundPlane: null` aérien, coque statique `hullRig` + col jaune core sur `goliathArmorMat`/`goliathDeckMat`/`canyonCliffMat`/`canyonMesaMat`/`goliathYellowMat`, `30.4 cm/px` ; barbettes/volets/core destructibles exclus, zéro conflit Boss S1/Bridge, `+0` shader).
   - Ennemis S2 (`128²` sans mipmap) : `s2_enemy_crawler_ao.webp` (`8.2 cm/px`), `s2_enemy_gunship_ao.webp` (`11.9 cm/px`, `gunshipMat` + `gunshipDarkMat`, rotors exclus), `s2_enemy_interceptor_ao.webp` (`6.7 cm/px`), liés via `api.bindS2EnemiesBakedAo` (`enemiesS2` / `sector-2`).
   - Baker parallèle `node:worker_threads` dans `bake_ao_atlases.mjs` (`18.61 s → 6.45 s` sur 8 workers, `2.88×`, écriture atomique `.tmp.webp` + `renameSync`, garde `exit` anti-hang, `0` drift SHA-256) + correctif `pipeline v3` dans `aoAtlasUnwrapper.js` (BFS prioritaire coplanaire `dot > 0.995` sans coupure `maxPatchTris`, garde explicite sur géométrie indexée : splits coplanaires `258 → 35` sur les 16 atlas, `0` sur `CanyonBridge`/`Goliath`/`Cliff`/`Butte`/`OilRig`). **Compromis mesuré `v2 → v3`** : légère perte de densité texel sur 3 atlas S1 re-bakés (`arwing_mk4` `9.9 → 10.4 cm/px`, `fillPct 25.6 → 23.5 %` ; `s1_sea_stacks` `28.3 → 30.7 cm/px` ; `s1_oil_rig` `44.4 → 44.8 cm/px`) acceptée pour supprimer les coutures diagonales AO sur les quads plats.
4. **Phase 1 S3 → Phase 2 (optimisation globale)** : compléter Phase 1 sur S3 (1 map dédiée par entité S3 ; marge `MOBILE` actuelle `1.54 MB`, ~`0.4–0.5 MB` attendus pour S3 — **seuil d'alerte `< 0.80 MB`** déclenchant le swap inter-secteurs Phase 2), puis optimiser en Phase 2 (packing conditionnel `subRect`, swap VRAM inter-secteurs, matrice perf Desktop + Android ADB Brave 120 Hz + vidéos `.mp4`).
