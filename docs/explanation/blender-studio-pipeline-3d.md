# Explication : Architecture Blender 5.3.0 Studio & Pipeline 3D Assets

Cette page détaille l'architecture du chantier **Blender 5.3.0 Studio** (Phases 0, 0.5, 1, 1.5 et 2) reliant Blender au moteur WebGL2 Three.js d'Iron Bastion tout en préservant un coût de **`0 B`** pour le code dev-only dans le bundle de production (`dist/main`).

### Compléments Phase 1.5 (`#249`)

- **Textures PBR & AO liées externes (`0` image packée)** : `task blender:textures:sync` ([export_studio_textures.mjs](../../scripts/export_studio_textures.mjs)) décode les packs `IBTX` vers `.cache/studio/textures/proc/*.webp` et indexe `assets/textures/*.webp` + `assets/ao/*.webp` via liens relatifs `//../../../...` dans les `31` `.blend` (`5.25 MB ≤ 8.0 MB`, viewport `MATERIAL`).
- **Route WS `material.patch`** : sliders PBR live (`baseColor`, `roughness`, `metalness`, `emissiveIntensity`, `bumpScale`) et sélecteur livrées Arwing (`ops_materials.py` → `studioLiveBridge.js`, `< 16 ms`, `0 B` en prod).
- **Chargeur Prod Opt-In `.glb` & Lazy `levelSchema.js`** : `assets/studio/meshes/manifest.json` (`<= 450 KB` Br cumulé) compilé en noop `0 B` quand `overrides` est vide et chunk lazy `prodMeshOverride` dès `>= 1` override publié ; `src/core/levelSchema.js` passe en chunk dynamique `isDynamicEntry: true` (`0 B` boot S1–S3, `totalBr = 1403.3 KB ≤ 1405 KB`).
- **OBB Gizmos & Sync Hitboxes** : overlay wireframe 1-clic `IB_Hitbox_OBB` (`ops_hitboxes.py`, `hitbox_specs.json`) + branchement `compile_studio_meshes.mjs --sync-hitboxes` → `scripts/sync_hitboxes.mjs --studio-overrides`.
- **Props Custom (`custom:<id>`)** : registre `assets/studio/entities/custom_props.json` + validation `levelSchema.js` (`CUSTOM_PROP_KIND_RE`) + spawner `InstancedMesh` lazy (`src/entities/customPropSpawner.js`, `0 B` sans prop custom).

## Vue d'ensemble des flux

```mermaid
flowchart LR
  subgraph BL["Blender 5.3.0 (Extension iron_bastion_studio)"]
    BLEND["assets-src/blender/*.blend (31 entités)"]
    VAL["ops_assets.py (maxTris, Empties, UV2 SAT)"]
    WS_PY["live_client.py (WS RFC 6455 stdlib)"]
  end

  subgraph BR["Pont Local (scripts/studio_bridge.mjs)"]
    WS_NODE["WS 127.0.0.1:4174 + STUDIO_BRIDGE_TOKEN"]
    HTTP_LIVE["GET/HEAD /live/*.glb (O_NOFOLLOW, 32 MiB)"]
  end

  subgraph GAME["Iron Bastion WebGL2 (?studio=1 dev-only)"]
    BRIDGE["studioLiveBridge.js (gen guard + ACK)"]
    LOADER["meshOverrideLoader.js (lazy GLTFLoader)"]
    LOD["Mesh & InstancedMesh (sceneryLod.js)"]
  end

  BLEND --> VAL
  VAL -- "Export GLB confiné" --> HTTP_LIVE
  VAL --> WS_PY
  WS_PY <--> WS_NODE
  WS_NODE <--> BRIDGE
  BRIDGE -- "mesh.reload + rev" --> LOADER
  HTTP_LIVE --> LOADER
  LOADER -- "Swap in-place (+0 DC) / Rollback" --> LOD
```

## 1. Phase 0 — Pont Live-Sync & Synchronisation Caméra

- **Protocole versionné (`v: 1`)** défini dans [studioContracts.js](../../src/core/studioContracts.js) : enveloppes JSON `hello`, `ack`, `ping`/`pong`, `camera.sync`, `camera.request`, `state.snapshot`, `mesh.reload`, `error`.
- **Conversion de repères exacte** : Blender utilise un repère droit **Z-up** (`+Y` avant, `+X` droite) tandis que Three.js utilise **Y-up** (`-Z` avant, `+X` droite) :
  - `three → blender` : `(x, y, z) → (x, -z, y)`
  - `blender → three` : `(x, y, z) → (x, z, -y)`
- **Optique & Roll sans dérive** : la vérité sur le fil est la FOV verticale (`fovDeg`) calculée selon la règle `sensor_fit` de Blender (`AUTO`, `HORIZONTAL`, `VERTICAL`) ; le roll caméra (`rollRad`) est reconstruit par quaternion monde et protégé contre l'écrasement par `OrbitControls` grâce à un garde réversible (`ensureRollGuard`).
- **Non-destructivité Blender** : l'extension crée et pilote une caméra dédiée `IB_Studio_Cam` sans jamais modifier la caméra utilisateur existante.

## 2. Phase 0.5 & Phase 1 — Contrat 3D sur les 31 Entités

### Registre déclaratif unique (SSOT)

Les `31` entités sont déclarées à l'identique dans [entity_registry.json](../../blender/iron_bastion_studio/entity_registry.json) (embarqué dans l'extension Python) et `STUDIO_ENTITY_SPECS` ([studioContracts.js](../../src/core/studioContracts.js)) :

| Catégorie           |   Nb | Entités                                                                                                                                                                          | Handle Runtime (`__IRON_BASTION__`)                                                                     |
| :------------------ | ---: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| **Ships**           |  `1` | `arwing_mk4`                                                                                                                                                                     | `api.arwing.rollSpinPivot`                                                                              |
| **Enemies (S1–S3)** |  `9` | `xfoil`, `frigate`, `skimmer`, `crawler`, `interceptor`, `gunship`, `wasp`, `piranha`, `cayman`                                                                                  | `api.arenas.enemyPools[kind]` (hydratation lazy auto)                                                   |
| **Bosses (S1–S3)**  |  `3` | `iron_bastion`, `canyon_goliath`, `mecha_boa`                                                                                                                                    | `api.boss`, `api.canyonBoss`, `api.boaBoss`                                                             |
| **Scenery S1**      |  `4` | `oilrig`, `radar_bastion`, `sea_stack`, `gring`                                                                                                                                  | `api.sceneryList` (`lodSys.batches` + hero) & `arenas.ringPools`                                        |
| **Scenery S2**      |  `4` | `canyon_cliff`, `canyon_butte`, `canyon_bridge`, `canyon_boulder`                                                                                                                | `api.canyonSceneryList` (`lodSys.batches` + hero)                                                       |
| **Scenery S3**      | `11` | `jungle_bank`, `jungle_islet`, `jungle_carbet`, `jungle_raft`, `jungle_snags`, `jungle_treehouse`, `jungle_lily`, `jungle_arch`, `waterfall`, `boss_backdrop`, `jungle_wildlife` | `api.jungleSceneryList` (`lodSys.batches`, hero, `waterfallRig`, `bossBackdrop`) & `s3-jungle-wildlife` |

### Préservation des shaders, attributs et topologie

1. **Zéro drift topologie** : les meshes procéduraux anonymes ne sont pas renommés dans `src/entities/*.js`. `resolveEntityMeshTargetName(mesh, prefix, idx)` attribue un identifiant déterministe `${prefix}mNN` (tout en conservant les noms explicites `arwing_*` et `bastion_*`), propagé aux `InstancedMesh` par `sceneryLod.js`. Les `429` clés de `mesh_topology_baseline.json` restent intactes.
2. **Zéro double-transform** : dans [export_procedural_to_glb.mjs](../../scripts/export_procedural_to_glb.mjs), toute transformation monde non-identité est placée sur un groupe parent `piv_<name>`, laissant la matrice locale du mesh à l'identité. Au ré-export Blender → runtime, `extractGlbMeshMap()` n'applique donc pas deux fois le décalage du pivot.
3. **Attributs custom Float32 normalisés** :
   - `aAoUv` ↔ `uv1` (`UVMap_AO`).
   - `aPartId` ↔ `_ib_part_id`, `aAoOcc` ↔ `_ib_ao_occ`, `aNozzleMask` ↔ `_ib_nozzle_mask`.
   - Les attributs `Uint8Array` normalisés (comme `aAoOcc` généré par `aoBaker.js`) sont lus via `attr.getX(i)` en `Float32Array` dans `[0..1]` — évitant à la fois le crash `io_scene_gltf2` sur `Uint8` et la saturation noire `36.0` dans le shader vertex AO.
4. **Hot-swap in-place & Rollback instantané** : [meshOverrideLoader.js](../../src/entities/meshOverrideLoader.js) remplace `mesh.geometry` sur place en conservant le `Material` d'origine (`+0` draw call, `+0` recompile shader) et sauvegarde `mesh.userData._proceduralGeo`. Un garde de génération (`meshReloadGen`) annule proprement les chargements concurrents obsolètes.

## 3. Validation Pré-Export & Compilateur Offline

- **Dans Blender (`ops_assets.py`)** :
  - Vérifie `totalTris <= maxTris` et la présence de chaque Empty requis (`anchor_muzzleCenter`, `rcs_BOOST_L`, `wp_core`, `wp_head`, `wp_shieldGen_0`, `anchor_deckY`, `anchor_legSpan`, `anchor_plateauY`, `pivot_anim`).
  - Vérifie la couche `UVMap_AO` sur les meshes non exemptés et détecte les chevauchements UV2 par grille spatiale `32×32` + test SAT 2D avec soudure des sommets 3D (indispensable pour éviter les faux positifs d'adjacence sur maillages glTF non-indexés).
- **En CI / CLI (`scripts/compile_studio_meshes.mjs`)** :
  - Valide en batch les `31` `.glb` ré-exportés par Blender : parse réel `GLTFLoader`, parité swap + rollback `100 %`, génération multi-OBB (`obbFitter`), baking AO par le binaire Rust `ib-ao-baker` (vérification stricte `RIFF....WEBP`), ratchet topologique (`meshTopology.js`), audit VRAM géométrie et budget `.blend` (`≤ 8.0 MB`).

## 4. Preuve Visuelle de Parité S1–S3 (`Procédural | GLB Round-Trip | Diff ×4`)

Chaque entité passée en round-trip **Procédural → `.glb` → Blender `5.3.0` `.blend` → ré-export `.glb` → WebGL2 Vulkan** doit produire **zéro dérive géométrique et zéro dérive de shading** face au rendu procédural natif.

Sur les planches Tri-Part ci-dessous (`Gauche = Procédural | Centre = GLB Blender | Droite = |Diff| ×4`), **100 % des géométries 3D swappées apparaissent en noir pur (`0` diff)** — le seul signal non nul dans le panneau `×4` provient de la houle océanique/fluviale Gerstner (`uTime`) qui continue d'animer la surface de l'eau entre les captures :

![Parité Tri-Part Secteur 1 Corridor — Arwing, Oil Rig, Radar Bastion et Sea Stack en noir pur sur le panneau Diff ×4](/images/studio/07-tripart-s1-corridor.webp)

![Parité Tri-Part Secteur 2 Boss — Canyon Goliath (45 meshes, volets et barbettes) en parité exacte après normalisation Float32 de aAoOcc](/images/studio/08-tripart-s2-boss.webp)

![Parité Tri-Part Secteur 3 Boss — Mecha-Boa (57 meshes) et Boss Waterfall Backdrop en parité exacte](/images/studio/09-tripart-s3-boss.webp)

## 5. Phase 2 — Architecture Niveaux JSON-First SSOT, `levelLoader` & Bézier `60 Hz`

### Modèle hybride Sync Pre-Bundle (S1–S3) + Chargement Dynamique (`S4+`)

- **Source de vérité unique (SSOT)** : chaque secteur est décrit en JSON strict validé par [levelSchema.js](../../src/core/levelSchema.js) (`schemaVersion: 1`) sous `assets/studio/levels/sector_01..0N.json` et référencé dans `assets/studio/levels/index.json` :
  - `corridor` (`boundX`, `minY`, `maxY`, `minZ`, `maxZ`, `spanZ`, `plateauY`), `bossArena` (`backdropCullZ`, `clearHalfX`, `coreHp`, `hasBackdrop`, comms), `waterfall` (optionnel), `pacing` (vagues & G-Rings), `initialEncounter`, `bezierCurves[]`, `waves[]`, `rings[]`, `scenery.props[]`.
- **Zéro RTT boot & 0 drift `IBR2`** : [compile_studio_levels.mjs](../../scripts/compile_studio_levels.mjs) valide les JSON et génère le pre-bundle synchrone `src/core/levelsBuiltin.js` (vérifié par SHA-256 via `task blender:levels:check`). S1 (`22` props), S2 (`36` props) et S3 (`168` props) tournent à **0 drift bit-à-bit** sur `replays/sector1..3.ibr2` et `replays/campaign.ibr2`.
- **Secteurs dynamiques `S4+` sans éditer le JS** : [levelLoader.js](../../src/gameplay/levelLoader.js) supporte un nombre arbitraire de secteurs (`levels.length >= 3`), résout `#levelN` / `#bossN` / `#sN`, et charge à la volée les secteurs additionnels depuis `assets/studio/levels/index.json` (`builtin: false`) ou via `level.patch` en Live-Sync Studio. `campaignChain: false` par défaut protège la parité de la campagne S1→S3.
- **Trajectoires Bézier déterministes `60 Hz`** : `compileBezierCurve()` pré-calcule une table cumulative de longueur d'arc (`Float64Array`, `64` échantillons/segment) à l'enregistrement du niveau ; `evaluateBezierCurve()` évalue position et tangente analytique en `O(log N)` avec **0 allocation heap** dans la boucle fixe `60 Hz` (`patterns.js` → `PATTERN_STEPS.bezier`), garantissant une vitesse constante fidèle aux courbes `BEZIER` Blender.

## 5bis. Phase 3 — Biomes S1–S3 JSON-First, Synchronisation Ombres Live & Terres+Eaux LUT R8

### Architecture `biomeSpec` indexé (`0` alloc/frame, parité bit-exacte S1–S3)

- **SSOT JSON-First + Pre-Bundle sync** : les 3 biomes officiels sont définis sous `assets/studio/biomes/{ocean,canyon,amazon}.json` (`index.json`) et validés par [biomeSchema.js](../../src/core/biomeSchema.js) (importé exclusivement en lazy `isDynamicEntry: true`, `0 B` dans le boot statique S1–S3). [compile_studio_biomes.mjs](../../scripts/compile_studio_biomes.mjs) génère le pre-bundle compact [biomesBuiltin.js](../../src/core/biomesBuiltin.js) (vérifié en CI par SHA-256 via `task blender:biomes:check`).
- **Généralisation uniforme 0-GC (`biomeUniformSync.js`)** : les anciens coefficients codés en dur (`biomeMix` / `jungleMix`) dans `palette.js`, `environment.js`, `environmentWater.js`, `waterUniforms.js`, `waterReflectionShaders.js`, `backdrop.js`, `cloudSky.js`, `parallaxCurtains.js` et `surfaceFxShader.js` sont unifiés derrière `biomeRegistry.js` + `biomeUniformSync.js` (`uSkyC[13]` + `BIOME_WATER_UNIFORMS`). Un garde-fou _dirty-check_ dans `updateBiome()` court-circuite les 35 mises à jour d'uniforms hors transition (`0,000 µs` en régime établi ; `2,32 µs` en transition) avec **parité 3D WebGL2 bit-exacte (`0` pixel d'écart sur 48 frames S1–S3 + 3 Bosses)**.
- **Cohérence Ombres Live (`staticShadows.setSunDirectionOverride`)** : dès que `IB_Studio_Sun` quitte le vecteur canonique `SUN_DIR`, la base directionnelle des ombres GPU est reconstruite et re-bakée en temps réel, tandis que les shadowmaps eau pré-bakées (`s1..s3_p1.webp`, également désactivées sur `level > 3` pour éviter tout fantôme S1) basculent automatiquement sur le PCF dynamique ; `Reset` restaure instantanément le chemin canonique pré-baké.
- **Terres+Eaux unifiés (LUT R8 `128×256`)** : `ops_biome.py` (`IB_PT_BiomeStudio`) rasterise les courbes Bézier rivière et meshes d'îlots Blender en LUT R8 `128×256` (`32 KiB`) prévisualisée en direct sur `IB_Biome_WaterFloor` dans Blender et poussée via `biome.patch`. La même LUT pilote simultanément le shader eau (`uLandWaterMode = 2`, `uLandWaterLut`), `isOverWater()` (`0,065 µs` par échantillon bilinéaire) et le masquage d'ombres dans `scripts/bake_water_shadows.mjs`.
- **Aperçu 80 % ISO, lancement 0 clic & Cycles Path-Traced GI (`biome_preview_stage.py`, `studio_launch.sh`, `render_biome_hq.py`)** : le stage Blender réutilise zéro-copie les assets existants (`assets/clouds/sky-clouds-pano.webp`, collections `.blend` PBR linkées en lecture seule, 4 ceintures d'imposteurs/backdrop S3 `parallax_s3_atlas.webp`, `foliage_s3_atlas.webp`, `gorge_s3_backdrop.webp` et back-walls latéraux) avec `SUN_DIR` canonique aligné (`X < 0`) et caméra `IB_Labo_Cam` `vFOV 60°`. Le lanceur Bash unifié `scripts/studio_launch.sh` + `scripts/serve.sh` garantit une sortie propre (`exit 0`, zéro traceback Python/go-task, `0` orphelin Blender) sur fermeture de fenêtre ou `Ctrl+C`. Un preset 1-clic **`Cycles HQ`** (`ib_studio.biome_cycles_preset`) et `task blender:biome:render` configurent Cycles (`OpenImageDenoise`, `AgX`, `transparent_max_bounces = 32` pour traverser les 4 ceintures d'imposteurs forêt S3 sans artefact noir).

![Phase 3 — Comparaison 80 % ISO Blender 5.3.0 EEVEE vs Docs Labo 3D (S1 Ocean, S2 Canyon, S3 Amazon avec imposteurs)](/images/studio-phase3/09_blender_80iso_s1_s2_s3.webp)

![Phase 3 — S1 Ocean : rotation IB_Studio_Sun et re-bake live des ombres statiques GPU](/images/studio-phase3/02_s1_sun_shadows_live.webp)

![Phase 3 — S3 Guiana Amazon : rivière et berges prévisualisées dans Blender face au vrai Secteur 3 WebGL2](/images/studio-phase3/06_s3_amazon_live.webp)

![Phase 3 — Rendu Cycles Path-Traced GI HQ de S3 Guiana Amazon (1280×720, 64 spp, OpenImageDenoise, Transparent=32)](/images/studio-phase3/11_blender_s3_cycles_raytraced_hq.webp)

### Tradeoffs explicites Phase 3

| Décision                                                                           | Ce que l'on gagne                                                                                                                                                       | Prix payé / limite acceptée                                                                                                                                               |
| :--------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`biomeSpec` uniformes (`uSkyC[13]` + `biomeUniformSync.js`) vs constantes GLSL** | Édition live `< 16 ms` des 3 biomes S1–S3 sans recompiler les shaders, `0` alloc/frame, parité 3D bit-exacte S1–S3                                                      | `+8,8 KB` Brotli total (`1412,4 KB`, plafond `totalBrotliMaxKB` relevé de `1410` à `1415 KB`) ; `biomeSchema.js` isolé en chunk lazy (`isDynamicEntry: true`)             |
| **Aperçu 80 % ISO EEVEE (`biome_preview_stage.py`) vs transpilation GLSL**         | Ouverture 0 clic (`task blender:biome:s1\|s2\|s3`), ciel 360° + eau ridée + décors PBR linkés + imposteurs S3 sans maintenir de second moteur shader (`0 B` en `dist/`) | L'aperçu EEVEE reste à ~80 % ISO (le rendu pixel-exact `sky-dome-360-v3` / `ocean-ggx-v4-refl` reste la fenêtre WebGL2 live)                                              |
| **Cycles Path-Traced GI HQ (`Cycles HQ` / `task blender:biome:render`) vs EEVEE**  | Reflets raytracés physiques (Arwing, arche, lanternes, canopée), GI multi-rebonds, `0` carré noir alpha (`transparent_max_bounces = 32`)                                | Exécution CPU-only sous Flatpak (`CUEW`/CUDA absent) : `~30 s` (`960×540 32 spp`) à `1m52s` (`1280×720 64 spp`) ; eau plus sombre sous la canopée par occlusion GI réelle |
| **LUT R8 `128×256` Terres+Eaux vs formule analytique S3**                          | Rivières/îlots/berges arbitraires dessinables dans Blender, partagés 1:1 shader + `isOverWater()` (`0,065 µs`) + `bake_water_shadows.mjs`                               | Résolution spatiale discrète (`~1,87 m/px` en X, `~1,41 m/px` en Z, `32 KiB` RAM/VRAM) ; S3 garde le chemin analytique exact par défaut                                   |
| **`studioBiomePatch.js` séparé dev-only**                                          | `0 B` de validateur WS dans `dist/` prod ; rate-limit `60/s` + role-check strict côté bridge et jeu                                                                     | Un module supplémentaire à maintenir en miroir de `biomeSchema.js`                                                                                                        |

## 5ter. Phase 5 — FX & Post-FX Studio JSON-First, HDR Live & Banc Sandbox (`#231`)

- **SSOT JSON-First & Tree-Shaking Prod (`0 B` de fuite)** : `assets/studio/vfx/{postfx_profiles,vfx_catalog}.json` sont validés par `src/core/vfxSchema.js` (dev-only) et compilés par `scripts/compile_studio_vfx.mjs` en `src/core/vfxBuiltin.js` (parité `SHA-256` CI via `task blender:vfx:check`). Le runtime n'importe que les buffers plats zéro-allocation `ACTIVE_VFX.{p,w}` + `BUILTIN_PYRO_PACK` + `BUILTIN_FACTION_ENERGY_SPEC`, tandis que les profils non-canoniques, validateurs (`studioVfxPatch.js`) et le contrôleur Sandbox (`studioFxSandbox.js`) sont éliminés (`0 B` en `dist/`, budget Brotli `1415.0 KB <= 1415 KB`).
- **Mutation in-place `0` alloc & `< 1 ms`** : `palette.js` enregistre les `THREE.Color` créés par `hdrColor(FACTION_ENERGY.*)` dans `HDR_COLOR_BINDINGS` (à l'initialisation uniquement, `0` coût/frame), permettant de recolorer en direct réacteurs, tirs, boss et flares sans recréer aucun matériau. `postfx.js` expose `uGrLo` (`coolTint` + `contrast`), `uGrHi` (`warmTint`), `uWpG` (`roll/rcs/blast/sunFlare`) et `uFxaaMode=3.0` (`FXAA Split-View`) sans recompilation shader.
- **Banc Sandbox isolé (`0` drift `IBR2`)** : `studioFxSandbox.js` pilote les 5 déclencheurs 1-clic (`fireball`, `blast_wave`, `roll_warp`, `boss_beam`, `water_splash`) avec `timeScale` `0.1×..1.0×` (`state.fxTs`), strictement ignoré si un enregistrement ou replay `IBR2` est actif.

![Phase 5 — FX & Post-FX Studio : profil High Contrast Cyber, sliders AgX/Kawase/Grading et HDR Arwing Engine live](/images/studio-phase5/02_postfx_cyber_hdr_live.webp)

![Phase 5 — Banc Sandbox 1-clic : Blast Wave Nova Cyan au ralenti 0.25x synchronisé entre Blender et WebGL2](/images/studio-phase5/05_sandbox_blast_wave_025x.webp)

### Tradeoffs explicites Phase 5

| Décision                                                              | Ce que l'on gagne                                                                                                        | Prix payé / limite acceptée                                                                                           |
| :-------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **Buffers plats `ACTIVE_VFX.{p,w}` + `/* @__PURE__ */` tree-shaking** | Budget Brotli `dist/` tenu strictement `<= 1415.0 KB` (`raw -0.6 KB` vs baseline) avec `0` alloc/frame et `+0` draw call | Nécessite une étape `task blender:vfx:compile` (verrouillée `SHA-256` en CI) après sauvegarde JSON                    |
| **Uniforms Post-FX (`uGrLo`/`uGrHi`/`uWpG`) vs recompilation shader** | Live-sync `< 1 ms` sur AgX, Bloom Kawase, Grading, Vignette/CA/Grain, Sun Flare et Warps                                 | `3` uniforms vec3/vec4 supplémentaires dans `CinematicLensShader` (coût GPU mesuré `Neutre (=)` à `1920×1080` Vulkan) |
| **Onglet dédié Blender `IB FX` (`ops_fx.py`) en 4 blocs pliables**    | Zéro scroll, zéro pollution des éditeurs Asset/Level/Biome, prise en main immédiate (bouton `Save`/`Reset` non tronqués) | Un onglet supplémentaire dans la barre latérale `N` à côté de `Iron Bastion`                                          |

## 5quater. Phase 6 — UI/UX Studio Hybride 1:1 ISO, Rastériseur DOM Transparent & Découverte `S4+` (`#232`)

- **SSOT JSON-First & Zéro FOUC Prod** : `assets/studio/ui/{theme,hud_layout,screens}.json` définissent l'intégralité des tokens CSS Deep Flight (standard + `@media (prefers-contrast: more)`), les variables de layout HUD (`--hud-pad-x/y`, `--hud-scale`, `--reticle-scale/opacity`, `--airframe-scale`, `--banner-top`), les rectangles normalisés des widgets (`desktop_16_9` / `mobile_20_9`) et le catalogue d'états (`TITLE`, `CORRIDOR`, `BOSS`, `PAUSE`, `MOBILE`). `scripts/compile_ui_tokens.mjs` valide le schéma (`src/core/uiSchema.js`), impose **WCAG AA** sur les deux palettes et compile atomiquement `styles/tokens.css` (`task blender:ui:check`, `0` FOUC dans `build_prod.mjs`).
- **Rastériseur DOM/CSS Transparent Single-Flight (`scripts/lib/studio_ui_renderer.mjs`)** : le bridge (`POST /studio/ui/render`, quota partagé `12/s`, coalescence single-flight + 1 slot) maintient une session Chromium headless persistante (`0 %` CPU/GPU au repos via `stopLoop()`) qui rend le **vrai HTML/CSS/SVG/Google Fonts** à `1920×1080` (`16:9`) ou `2400×1080` (`20:9`) avec `omitBackground: true` (`alpha = 0` au centre 3D, translucidité glass exacte sur les widgets) et mesure en direct les rectangles `getBoundingClientRect()` (`measuredWidgets`).
- **IDE Blender `5.3.0` 1:1 ISO (`IB UI` — `gizmos_safezones.py` + `ops_ui.py`)** : met en scène le biome 3D `S1/S2/S3` EEVEE Next `AgX` (`ops_biome` + `biome_preview_stage`), l'Arwing MK-IV à l'altitude de croisière exacte (`y = 6,5 m`, `scale = 0,68`), le Boss 3D en état `BOSS` et la caméra `IB_UI_Camera` calée sur `CHASE_CAMERA_SPEC` (`20 mm` sur capteur vertical `24 mm` → `vFOV = 61,93°`), affiche le PNG RGBA réel en fond caméra (`IB_HUD_Snapshot`, `alpha = 1,0`) + les Safe-Zones `measuredWidgets`, et permet d'éditer couleurs (`COLOR_GAMMA`), opacités, layout HUD, contraste WCAG AA et `Save / Rollback / Reset` sans quitter Blender.
- **Web Studio Overlay natif (`0 B` en prod) & Découverte `S4+` (`src/ui/sectorCatalog.js`)** : `src/ui/studioUiOverlay.js` (0 `innerHTML`, dock contextuel non-occlusif, lazy sur `?studio=1`) applique les patches DOM/CSS via `src/ui/uiThemeRuntime.js` en **`< 1 ms`** (`< 20 ms`) avec protection `prefers-contrast: more`, tandis que `sectorCatalog.js` lit `assets/studio/levels/index.json` (`1..32`) pour alimenter `#start-screen`, `#end-screen` (`NEXT : SECTOR 04`) et `My Replays` (`SEC-04 · STUDIO GAUNTLET`) sans toucher `levelLoader.js`.

```mermaid
flowchart LR
  JSON["assets/studio/ui/{theme,hud_layout,screens}.json"] --> COMP["compile_ui_tokens.mjs (WCAG AA + SHA-256)"]
  COMP --> CSS["styles/tokens.css (0 FOUC prod)"]
  BL["Blender 5.3.0 IB UI (Stage 1:1 61.93° + COLOR_GAMMA & HUD Sliders)"] <-->|"POST /studio/ui/render + WS ui.patch"| BR["studio_bridge.mjs + studio_ui_renderer.mjs"]
  BR -->|"RGBA PNG + measuredWidgets"| LIVE[".cache/studio/live/hud_snapshot.png"]
  BR <-->|"WS ui.patch < 20 ms"| OV["studioUiOverlay.js + uiThemeRuntime.js (0 B dist/)"]
```

![Phase 6 — Parité 1:1 Corridor S1 : fond HUD DOM/CSS transparent + Safe-Zones measuredWidgets dans Blender 5.3.0 et WebGL2](/images/studio/phase6-03-corridor-hud-backdrop.webp)

![Phase 6 — Parité 1:1 Combat Boss : Dreadnought 3D + HUD Boss synchronisés entre Blender 5.3.0 et WebGL2](/images/studio/phase6-04-boss-state-sync.webp)

### Tradeoffs explicites Phase 6

| Décision                                                                                                           | Ce que l'on gagne                                                                                                                                                                                                       | Prix payé / limite acceptée                                                                                                                                                                              |
| :----------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rastériseur Chromium headless persistant (`studio_ui_renderer.mjs`) + Stage 3D `61,93°` dans Blender (`IB UI`)** | Fidélité **100 % pixel-exacte** (vrais CSS/SVG/fonts, `alpha = 0` au centre 3D, Safe-Zones `getBoundingClientRect()` `0` dérive) et édition complète directement dans Blender à l'échelle 1:1 du jeu ; `0 B` en `dist/` | `~110–180 ms` de latence sur le rafraîchissement du fond PNG caméra Blender (debouncé `150 ms` hors thread UI + coalescence single-flight ; le jeu WebGL2 connecté reste synchronisé en `< 1 ms` via WS) |
| **Compilation statique `assets/studio/ui/*.json` → `styles/tokens.css` dans `build_prod.mjs`**                     | `0` FOUC au premier paint, `0` fetch JSON en prod, exclusion complète de `assets/studio/ui/` et `uiSchema.js` du bundle                                                                                                 | Recompilation (`task blender:ui:compile` / `Save`) requise après édition manuelle des JSON                                                                                                               |
| **Helper UI dédié `src/ui/sectorCatalog.js` lisant `assets/studio/levels/index.json`**                             | Découverte dynamique `S4+` (`1..32`) sur `#start-screen`, `#end-screen` et `My Replays` sans violation DAG ni couplage `gameplay/levelLoader.js`                                                                        | `+1,8 KB` Brotli en prod (`totalBrotliMaxKB` ajusté `1430 → 1432 KB` pour la nouvelle capacité produit `S4+`) ; fallback statique `S1–S3` si hors-ligne                                                  |
| **Échange PNG confiné dans `.cache/studio/live/hud_snapshot.png`**                                                 | 100 % compatible sandbox Flatpak (`0` `/tmp` partagé), égalité stricte `realpath` anti-symlink, validation `IHDR`/`IEND` EOF + quota partagé `12/s`                                                                     | Fichier PNG local éphémère (`~55–180 KB`) réécrit atomiquement à chaque changement de layout/état                                                                                                        |

## 5quinquies. Phase 4 (`#230`) — Cinématiques & Caméra (`IB Cinematics`, Timeline/NLA, Rigs Articulés & VSE)

- **SSOT JSON-First & Évaluateur Pur `0-Alloc`** : `assets/studio/cinematics/*.json` (`14` séquences S1–S3 + `s1_boss_reveal_hero_spline.json`) validés par `src/core/cinematicSchema.js` (lazy dev-only, `0 B` en `dist/`, garde ADR-0018 `MIN_TRANSITION_DWELL_SEC`), compilés par `scripts/compile_studio_cinematics.mjs` en `src/core/cinematicsBuiltin.js` (SHA-256 CI) et évalués à `60 Hz` par `src/core/cinematicPlayer.js` (`SPRING_PROFILE` bit-exact `0 ULP` + `SPLINE_KEYFRAMES` `WORLD` / `RELATIVE_SHIP` / `RELATIVE_BOSS` + marqueurs `SIM_EVENT` monotones).
- **Atelier Blender `IB Cinematics` (`ops_cinematics.py` + `export_cinematics.py`)** : stage 3D 1:1 S1–S3 (culling des obstacles d'arène), rig `IB_Cinema_Cam` + `IB_Cinema_Target` + focale `mm` 1:1 `vFOV` + `Roll`, import complet Timeline/NLA, marqueurs `SIM_EVENT`, gizmos sécurité `2,2 m / 7,5 m` (`applyCameraSafetyBounds`), rigs articulés (ailes Arwing, tourelles Boss `TRACK_TO`, 30 vertèbres Mecha-Boa), ajout faune S3 `jungle_wildlife` au catalogue (`32` entités), piste audio VSE WAV synthétisée `.cache/studio/audio/` et scrubbing live `< 20 ms` (`cinematic.scrub` durci `60/s` scrub / `10/s` + `128 KB` patch) synchronisé sur `debugClock` WebGL2. Voir le [How-To Cinématiques](../how-to/blender-studio-cinematics.md).

## 6. Sécurité & Zéro Fuite Production

- **Authentification & confinement** : token par session `STUDIO_BRIDGE_TOKEN`, allowlist `Origin` local/LAN, validation stricte `validateStudioMeshReloadUrl()` (`/live/<entityId>.glb` même host+port + rôle `blender`), durcissement `biome.patch` (rôle `blender|cli`, rate-limit `60/s`, validation LUT `<= 128 KiB`, défaut `128×256 = 32 KiB`, et URLs confinées), durcissement `/studio/ui/{state,save,rollback,hud-snapshot}` (loopback `127.0.0.1` + `X-Studio-Token` + confinement `realpath` + rejet `hud_snapshot_ready` côté WS client + validation PNG `IHDR`/`IEND` EOF + `nosniff`), ouverture fichiers `O_NOFOLLOW` bloquant les symlinks, et confinement `resolve_confined_live_glb()` / `resolve_confined_live_png()` côté Python.
- **Zéro impact `dist/main`** : `build_prod.mjs` remplace `./studioLiveBridge.js`, `./studioWorkbench.js` et `../ui/studioUiOverlay.js` par des modules virtuels noop (`0 B`), exclut `assets/studio/ui/` et `assets/studio/cinematics/` de `dist/`, et `check_boot_budgets.mjs` interdit `studioLiveBridge.js`, `studioWorkbench.js`, `studioBiomePatch.js`, `vfxSchema.js`, `studioVfxPatch.js`, `studioFxSandbox.js`, `cinematicSchema.js`, `uiSchema.js`, `studioUiOverlay.js`, `uiThemeRuntime.js`, `meshOverrideLoader.js` et tout fichier `.blend` dans `dist/`.

## Phase 1.6 — Architecture Workbench 1-Clic & Auto-Push `Ctrl+S`

- **Workbench dev-only (`src/app/studioWorkbench.js`, `/?studio=1&workbench=1`)** : construit 100 % en DOM pur (`0` `innerHTML`, `0` finding Opengrep SAST) et monté paresseusement depuis `debugWiring.js` (interdit partout ailleurs via `eslint.config.mjs`). Réutilise directement les builders, matériaux PBR, Baked AO R8 et `shadowBatches` instanciés du moteur (`31/31` entités), avec adaptation dynamique de `camera.near/far` pour les décors monumentaux (`waterfall`, `boss_backdrop`).
- **Endpoint local durci `POST /studio/open-blend` (`scripts/studio_bridge.mjs`)** : loopback `127.0.0.1`/`::1` uniquement, CORS local/LAN (`OPTIONS`), `sessionToken` obligatoire comparé en temps constant (`crypto.timingSafeEqual`), corps borné (`4 KiB`), allowlist stricte des `31` `entityId` + `assets/studio/entities/custom_props.json`, confinement `path.resolve` + `lstatSync` anti-symlink et `spawn` par tableau d'arguments sans shell. Bascule en `ws_switch` (`studio.open_entity`) si un client Blender est connecté, sinon démarre Blender avec `IB_STUDIO_AUTO_CONNECT=1`.
- **Persistance WebSocket & `Ctrl+S` dans Blender (`ops_assets.py`, `__init__.py`)** : `_timer_pump` enregistré `persistent=True` + handlers `@persistent load_post` et `save_post`. `IB_OT_LoadEntityBlend` bloque si `bpy.data.is_dirty` (hors `force=True`), recharge avec `open_mainfile(load_ui=False)` et restaure les propriétés Studio + `Material Preview` sans couper `_live_client`. Sur `Ctrl+S`, `_on_save_post` programme un timer différé debouncé (`0.75 s`, garde anti-réentrance) exécutant `Validate Asset → Export & Push Mesh`.
