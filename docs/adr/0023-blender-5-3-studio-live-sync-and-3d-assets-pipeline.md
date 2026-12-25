# ADR-0023 — Intégration Blender 5.3.0 Studio, Pont Live-Sync & Pipeline 3D Assets (Phases 0 → 1)

- **Statut** : Accepté
- **Date** : 2026-12-24
- **Issues / PRs** : Epic `#234`, Phase 0 (`#225`, PR `#236`), Phase 0.5 (`#226`, PR `#242`), Phase 1 (`#227`, PR `#244`), Phase 1.5 (`#249`)

## Contexte

Iron Bastion génère historiquement 100 % de ses `31` entités 3D (`1` Arwing joueur, `9` ennemis S1–S3, `3` boss, `18` décors S1–S3) par géométrie procédurale Three.js (`loft.js`, `arwingGeometry.js`, `enemies.js`, `*Boss.js`, `*Scenery.js`). Pour autoriser une direction artistique interactive dans **Blender 5.3.0** sans rompre le boot rapide, les shaders PBR/AO/dégâts, les hitboxes multi-OBB, ni la baseline topologique (`429` meshes watertight), il faut :

1. Un pont temps réel bidirectionnel local Blender ↔ navigateur sans dépendance npm ni fuite en production.
2. Un round-trip `.blend` ↔ `.glb` fidèle aux attributs custom shaders (`aAoUv`, `aAoOcc`, `aPartId`, `aNozzleMask`) et aux instances (`InstancedMesh` via `sceneryLod.js`).
3. Une gouvernance stricte des tailles Git (`.blend`), budgets de triangles, intégrité UV2 `UVMap_AO` et validation offline (OBB, Rust `ib-ao-baker`, topologie, VRAM).

## Options évaluées & Tradeoffs

### 1. Politique Git des fichiers `.blend` (`assets-src/blender/`)

| Option                                                                                                                                                                                 | Ce qu'on achète (Gains)                                                                                                                        | Prix exact (Coûts / Limites)                                                                                                                  |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (Retenue)** — `31` `.blend` compressés nativement (`compress=True`, `save_version=0`, miniatures 3D `asset_generate_preview()`, `0` texture embarquée) + `blender_assets.cats.txt` | Zéro dépendance Git LFS, édition parallèle par entité sans conflit binaire, miniatures 3D instantanées dans l'Asset Browser, `0 B` en `dist/`. | **`+4.64 MB`** dans Git (plafonné à `≤ 8.00 MB` par `check_boot_budgets.mjs`) ; interdit les backups `.blend1`/`.blend2` et textures packées. |
| **B** — `.blend` non committés (régénérés dans `.cache/studio/`)                                                                                                                       | `+0 B` en Git.                                                                                                                                 | Impossible de versionner les retouches manuelles faites dans Blender.                                                                         |
| **C** — `4` gros `.blend` agrégés par catégorie                                                                                                                                        | `-15 %` d'overhead header Blender.                                                                                                             | Collisions binaires Git sur édits parallèles et export sélectif plus fragile.                                                                 |

### 2. Correspondance des meshes runtime (`Mesh` & `InstancedMesh`)

| Option                                                                                                                                                               | Ce qu'on achète (Gains)                                                                                                                                                                                              | Prix exact (Coûts / Limites)                                                                                                                                                  |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A (Retenue)** — Naming déterministe non-destructif `resolveEntityMeshTargetName` (`userData.ibTargetName` + fallback `${prefix}mNN`) & propagation `sceneryLod.js` | **Zéro renommage** de `mesh.name` : `0` drift sur `mesh_topology_baseline.json` (`429` clés intactes), `0` drift `st4d.constants.json`, `+0` draw call, `+0` recompile shader, compatible `Mesh` et `InstancedMesh`. | Ordre de traversée déterministe requis entre `export_procedural_to_glb.mjs` et `collectEntityMeshTargets()` (verrouillé par `compile_studio_meshes.mjs` sur `31/31` entités). |
| **B** — Renommer `mesh.name` dans tous les builders `src/entities/*.js`                                                                                              | Noms natifs visibles sans helper.                                                                                                                                                                                    | Touche `~15` builders, invalide des centaines de clés `mesh_topology_baseline.json`, surface de conflits élevée.                                                              |

### 3. Transport Live-Sync & Isolation Production

| Option                                                                                                                                                                                                  | Ce qu'on achète (Gains)                                                                                                                                          | Prix exact (Coûts / Limites)                                                                             |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| **A (Retenue)** — Serveur WebSocket RFC 6455 stdlib (`scripts/studio_bridge.mjs` Node + `live_client.py` Python stdlib), auth `STUDIO_BRIDGE_TOKEN`, `/live/*` `O_NOFOLLOW`, stub noop Rolldown en prod | `0` dépendance npm/pip, `0 B` dans `dist/main` (`totalBr = 1400.2 KB`), confinement strict `.cache/studio/live/`, `GLTFLoader` lazy synchronisé par `deps:sync`. | Implémentation RFC 6455 maintenue en interne (couverte par tests unitaires fragmentation/masquage/auth). |
| **B** — Serveur `ws` npm + client embarqué dans `main.js`                                                                                                                                               | Moins de code bas niveau.                                                                                                                                        | Ajoute des dépendances runtime et risque de fuite bundle/sécurité en prod.                               |

## Décision & Invariants CI

1. **Registre SSOT 1:1** : [entity_registry.json](../../blender/iron_bastion_studio/entity_registry.json) et `STUDIO_ENTITY_SPECS` dans [studioContracts.js](../../src/core/studioContracts.js) déclarent les `31` entités (catégorie, secteur, préfixe, `maxTris`, politique UV2, Empties requis, locators runtime), vérifiés 1:1 par [studio_mesh_override.test.mjs](../../tests/studio_mesh_override.test.mjs).
2. **Normalisation attributs glTF ↔ Shaders** :
   - Tous les attributs custom `_ib_part_id`, `_ib_ao_occ`, `_ib_nozzle_mask` sont exportés en `Float32Array` (jamais `Uint8`, crash `io_scene_gltf2` Blender `5.3.0`) avec normalisation explicite `attr.getX(i)` (`[0..1]` pour `aAoOcc` `Uint8` normalisé).
   - `aAoUv` est mappé 1:1 sur `uv1` (`UVMap_AO` dans Blender).
   - Les transformations locales non-identité sont portées par un parent pivot `piv_<name>` afin que la géométrie mesh reste identité (zéro double-transform au ré-export).
3. **Validateur pré-export Blender (`ops_assets.py`)** : bloque l'export si `totalTris > maxTris`, Empty requis manquant, `UVMap_AO` manquant ou triangles UV2 non-adjacents superposés (grille spatiale + SAT 2D avec soudure 3D pour meshes glTF non-indexés).
4. **Compilateur offline (`compile_studio_meshes.mjs`)** : exécute en batch sur les `31` `.glb` : `GLTFLoader` → swap/rollback parity → `obbFitter` → **Rust `ib-ao-baker` strict** (`RIFF....WEBP`, zéro skip silencieux) → ratchet `meshTopology` → VRAM & budgets Brotli (`≤ 450 KB` / entité).
5. **Verrous prod & Flatpak** :
   - `studioLiveBridge.js` et `meshOverrideLoader.js` sont interdits en import statique boot (`check_boot_budgets.mjs`) et stubbés `0 B` dans `dist/` (`build_prod.mjs`).
   - `.htaccess` déclare `model/gltf-binary .glb` + négociation `.glb.br`/`.gz`.
   - `deps:sync` vérifie la parité octet-pour-octet de `vendor/three/examples/jsm/loaders/GLTFLoader.js` avec `node_modules/three`.
   - Tous les scripts `Taskfile.yml` résolvent les chemins relatifs contre `$ROOT` (contournement CWD Flatpak `/app/blender`), utilisent `.cache/studio/` (jamais `/tmp`), passent `--python-exit-code 1` et nettoient via `flatpak kill org.blender.Blender`.

## Conséquences mesurées

- `31 / 31` entités validées, compilées et réversibles (`53 512` tris, `4.64 MB` `.blend` avec miniatures 3D, `888.9 KB` `.glb` Brotli-11, `6 667.3 KB` VRAM estimée, `27 / 27` WebP AO Rust valides).
- Parité visuelle Tri-Part S1–S3 validée (`0` diff géométrique/shading sur les `6` coupes S1–S3 en WebGL2 Vulkan).
- `totalBr` production stable à `1400.2 KB` (`≤ 1410 KB`), `SCC = 0`, `DAG = 0`.

## Amendement Phase 1.5 (`#249` — PBR liés, `material.patch`, Opt-In Prod `.glb`, OBB & `custom:<id>`)

1. **Textures PBR & AO liées en externe (`0 B` packé)** : `task blender:textures:sync` (`scripts/export_studio_textures.mjs`) décode les `24` packs `IBTX` vers `.cache/studio/textures/` (gitignoré) et lie en chemins relatifs `//../../../...` les `13` packs photogrammétriques (`assets/textures/`) + `11` atlas AO R8 (`assets/ao/*.webp`, `UVMap_AO`) dans chaque `Principled BSDF` (`flipY` exact sur les `19` maps `IBTX`, `repeat=(2,2)` sur `arwing_frame`/`arwing_slate`, AO pondéré anti-écrasement `F0` métallique, `Coat Weight = 0.9`, verrière `arwing_glassMat` translucide `BLENDED`, HDRI `city.exr`). Les `31` `.blend` restent à **`5.25 MB ≤ 8.00 MB`** (`13/13` meshes structurels Arwing dont verrière & visière ; faisceaux VFX inactifs des bosses marqués `ibHiddenRest`).
2. **Route WS `material.patch` (`< 16 ms`)** : livrées Arwing (`arwingLiveries.js`) et sliders PBR (`baseColor`, `roughness`, `metalness`, `emissiveIntensity`, `bumpScale`) appliqués en direct dans WebGL2 (`0 B` en `dist/`).
3. **Chargeur prod opt-in `.glb` & lazy `levelSchema.js`** : `assets/studio/meshes/manifest.json` (`<= 450 KB` Br cumulé) + `src/entities/prodMeshOverride.js` stubbé `0 B` en `dist/` tant que `overrides: []` ; `src/core/levelSchema.js` chargé dynamiquement (`isDynamicEntry: true`) uniquement pour `S4+` / `?studio=1` (`totalBr = 1403.7 KB <= 1405 KB`).
4. **Gizmos OBB & Props `custom:<id>`** : overlay wireframe 1-clic `IB_Hitbox_OBB` (`ops_hitboxes.py`, exclu de la validation et des exports `.glb`), `--sync-hitboxes` vers `sync_hitboxes.mjs`, et registre extensible `assets/studio/entities/custom_props.json` + spawner `InstancedMesh` (`src/entities/customPropSpawner.js`, `0 B` en `dist/` si vide).
5. **Phase 1.6 — Studio Workbench 1-Clic & Auto-Push `Ctrl+S` (`#252`)** : mode dev-only `/?studio=1&workbench=1` (`src/app/studioWorkbench.js`, DOM pur, stubbé `0 B` en `dist/`), endpoint local durci `POST /studio/open-blend` (`127.0.0.1`, `sessionToken` obligatoire, allowlist `31` entités + `custom_props.json`, `ws_switch` ou `spawn` auto-connecté), `IB_OT_LoadEntityBlend` in-window avec garde `is_dirty` + `@persistent load_post/save_post` (`Auto-Push on Ctrl+S` debouncé `0.75 s`), et `task blender:workbench`.
