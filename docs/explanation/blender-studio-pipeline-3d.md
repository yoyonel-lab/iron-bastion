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

| Catégorie | Nb | Entités | Handle Runtime (`__IRON_BASTION__`) |
| :--- | ---: | :--- | :--- |
| **Ships** | `1` | `arwing_mk4` | `api.arwing.rollSpinPivot` |
| **Enemies (S1–S3)** | `9` | `xfoil`, `frigate`, `skimmer`, `crawler`, `interceptor`, `gunship`, `wasp`, `piranha`, `cayman` | `api.arenas.enemyPools[kind]` (hydratation lazy auto) |
| **Bosses (S1–S3)** | `3` | `iron_bastion`, `canyon_goliath`, `mecha_boa` | `api.boss`, `api.canyonBoss`, `api.boaBoss` |
| **Scenery S1** | `4` | `oilrig`, `radar_bastion`, `sea_stack`, `gring` | `api.sceneryList` (`lodSys.batches` + hero) & `arenas.ringPools` |
| **Scenery S2** | `4` | `canyon_cliff`, `canyon_butte`, `canyon_bridge`, `canyon_boulder` | `api.canyonSceneryList` (`lodSys.batches` + hero) |
| **Scenery S3** | `10` | `jungle_bank`, `jungle_islet`, `jungle_carbet`, `jungle_raft`, `jungle_snags`, `jungle_treehouse`, `jungle_lily`, `jungle_arch`, `waterfall`, `boss_backdrop` | `api.jungleSceneryList` (`lodSys.batches`, hero, `waterfallRig`, `bossBackdrop`) |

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

## 6. Sécurité & Zéro Fuite Production

- **Authentification & confinement** : token par session `STUDIO_BRIDGE_TOKEN`, allowlist `Origin` local/LAN, validation stricte `validateStudioMeshReloadUrl()` (`/live/<entityId>.glb` même host+port + rôle `blender`), ouverture fichiers `O_NOFOLLOW` bloquant les symlinks, et confinement `resolve_confined_live_glb()` côté Python.
- **Zéro impact `dist/main`** : `build_prod.mjs` remplace `./studioLiveBridge.js` et `./studioWorkbench.js` par des modules virtuels noop (`0 B`), et `check_boot_budgets.mjs` interdit `studioLiveBridge.js`, `studioWorkbench.js`, `meshOverrideLoader.js` et tout fichier `.blend` dans `dist/`.

## Phase 1.6 — Architecture Workbench 1-Clic & Auto-Push `Ctrl+S`

- **Workbench dev-only (`src/app/studioWorkbench.js`, `/?studio=1&workbench=1`)** : construit 100 % en DOM pur (`0` `innerHTML`, `0` finding Opengrep SAST) et monté paresseusement depuis `debugWiring.js` (interdit partout ailleurs via `eslint.config.mjs`). Réutilise directement les builders, matériaux PBR, Baked AO R8 et `shadowBatches` instanciés du moteur (`31/31` entités), avec adaptation dynamique de `camera.near/far` pour les décors monumentaux (`waterfall`, `boss_backdrop`).
- **Endpoint local durci `POST /studio/open-blend` (`scripts/studio_bridge.mjs`)** : loopback `127.0.0.1`/`::1` uniquement, CORS local/LAN (`OPTIONS`), `sessionToken` obligatoire comparé en temps constant (`crypto.timingSafeEqual`), corps borné (`4 KiB`), allowlist stricte des `31` `entityId` + `assets/studio/entities/custom_props.json`, confinement `path.resolve` + `lstatSync` anti-symlink et `spawn` par tableau d'arguments sans shell. Bascule en `ws_switch` (`studio.open_entity`) si un client Blender est connecté, sinon démarre Blender avec `IB_STUDIO_AUTO_CONNECT=1`.
- **Persistance WebSocket & `Ctrl+S` dans Blender (`ops_assets.py`, `__init__.py`)** : `_timer_pump` enregistré `persistent=True` + handlers `@persistent load_post` et `save_post`. `IB_OT_LoadEntityBlend` bloque si `bpy.data.is_dirty` (hors `force=True`), recharge avec `open_mainfile(load_ui=False)` et restaure les propriétés Studio + `Material Preview` sans couper `_live_client`. Sur `Ctrl+S`, `_on_save_post` programme un timer différé debouncé (`0.75 s`, garde anti-réentrance) exécutant `Validate Asset → Export & Push Mesh`.
