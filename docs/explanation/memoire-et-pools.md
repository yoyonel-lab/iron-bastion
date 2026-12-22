# Gestion Mémoire, Batching Statique & Pools (`ArenaPool`)

Comprendre comment **Iron Bastion** garantit zéro pause Garbage Collector en combat dense tout en limitant les draw calls WebGL2 sur mobile.

> [!TIP]
> Les capacités exactes et budgets par entité sont recensés dans [Référence : Presets & Spécifications](../reference/presets-et-telemetrie.md).

## 1. Stratégie Zero-GC (`ArenaPool` `Int16Array`)

Toutes les entités dynamiques et vecteurs temporaires sont pré-alloués au démarrage (`createWorldArenas` dans [src/core/arena.js](../../src/core/arena.js)) afin d'éviter `new THREE.Vector3()`, `.splice()` ou allocation GPU pendant le jeu :

- `freeStack` (`Int16Array`) : pile LIFO des indices libres en `O(1)`.
- `activeIndices` (`Int16Array`) : tableau dense des slots actifs, itéré sans trou.
- `slotToActivePos` (`Int16Array`) : index inverse autorisant un *swap-and-pop* en **`O(1)`**.
- **Recyclage déterministe avec `genId`** : à saturation, `acquire()` recycle le plus ancien slot actif et incrémente `genId`, invalidant automatiquement tout verrouillage homing obsolète.

## 2. Batching GPU : Fusion statique & `InstancedMesh`

Sur GPU mobile comme sur WebGL2 desktop, soumettre des dizaines de petits maillages coûte bien plus cher en CPU (`RenderSubmit`) que le tracé des triangles eux-mêmes :

- **`mergeStaticParts` & `freezeStaticMatrices`** ([src/entities/loft.js](../../src/entities/loft.js)) : fusionne au chargement les sous-maillages partageant un même matériau et fige `matrixAutoUpdate = false` (Arwing `36 → 15/12` meshes, Venom X-Foil `17 → 3`, Offshore Oil Rig `26 → 9`).
- **Projectiles, Fireballs & VFX Eau instanciés** : jusqu'à `180` projectiles rendus en **4 `InstancedMesh` max** avec upload partiel (`addUpdateRange(0, count * 16)`), explosions via `fbInsts` (`3` `InstancedMesh`), et VFX hydrodynamiques pré-alloués dans [src/graphics/waterVfx.js](../../src/graphics/waterVfx.js) (`96` slots embruns billboards + ruban V-wake Arwing + `24` slots sillages ennemis horizontaux `enemyWakeInst` + `24` slots gerbes verticales / anneaux d'écume d'impact, `0` draw call au repos et zéro allocation/frame).
- **Pré-compilation shaders** : `precompileSceneShaders` (`renderer.compile`) compile les programmes des boss dès le chargement pour supprimer le gel `1000 ms` à l'approche du secteur boss.

## 3. Machine à États `LIFE_STATE` & Culling

```mermaid
stateDiagram-v2
    [*] --> FREE: Boot (ArenaPool)
    FREE --> ACTIVE_OFFSCREEN: acquire() [genId++]
    ACTIVE_OFFSCREEN --> ACTIVE_IN_SCREEN: z dans fenetre visible [mesh.visible = true]
    ACTIVE_IN_SCREEN --> ACTIVE_OFFSCREEN: hors fenetre [mesh.visible = false]
    ACTIVE_IN_SCREEN --> DYING: destruction / transition
    ACTIVE_IN_SCREEN --> FREE: impact / hors-champ / releaseAll()
    ACTIVE_OFFSCREEN --> FREE: hors-champ / saturation / releaseAll()
    DYING --> FREE: fin animation
```

- **Ennemis** : visibles uniquement pour `z ∈ [-155, -2]` ; libérés dès destruction (`hp <= 0`) ou dépassement caméra (`z > 14`).
- **Décors** (`sceneryList`, `canyonSceneryList`, `jungleSceneryList`) : recyclage spatial continu sur le corridor et culling strict hors `z ∈ [-255, 16]` (couloir) ou `z ∈ [-180, 14]` (arène boss).

## 4. Gouvernance GPU/VRAM & Verrou anti-gaspillage (`vramAudit.js`)

Au-delà des pools CPU/JS, chaque `WebGLRenderTarget`, `Texture` et `BufferGeometry` alloué sur GPU est audité automatiquement par [src/graphics/vramAudit.js](../../src/graphics/vramAudit.js), verrouillé en CI par [tests/vram_budget.test.mjs](../../tests/vram_budget.test.mjs) (`task test:unit`) + la sonde live `task audit:vram` ([scripts/audit_vram.mjs](../../scripts/audit_vram.mjs)), et exposé en temps réel dans le **Hardware Profiler `F2`** (`GPU VRAM Est.`) :

- **7 anti-patterns bloqués en dur (CI rouge dès le moindre octet gaspillé)** :
  1. `DEPTH_ONLY_RT_RGBA` : toute cible profondeur (`shadow_static`, `shadow_boss`, `debug_scene_depth`) doit utiliser `THREE.RedFormat` (`1 o/px`) au lieu de `RGBAFormat` (`4 o/px`).
  2. `UNUSED_RT_DEPTH_BUFFER` : toute passe 2D plein écran (`hdr_pingpong`, 11 cibles `UnrealBloomPass`, pyramide Min/Max) doit avoir `depthBuffer: false` (`-3.8 à -8.8 Mo` VRAM économisés dans [src/graphics/postfx.js](../../src/graphics/postfx.js)).
  3. `UNUSED_RT_STENCIL_BUFFER` : `stencilBuffer: false` sur toutes les cibles sans masque stencil.
  4. `OVERPROVISIONED_RT_CHANNELS` : la pyramide Min/Max `F6` doit utiliser `THREE.RGFormat` (`RG16F`, `4 o/px`) au lieu de `RGBA16F` (`8 o/px`).
  5. `SHADOW_GEO_EXTRA_ATTRS` : les géométries des scènes d'ombres (`shadowScene`, `bossScene`) doivent être strictement `position`-only (aucun `normal`, `uv`, `color`).
  6. `EAGER_DEBUG_ALLOC` : `F6` fermé = **`0` allocation GPU** (`texLeak = 0`, `geoLeak = 0` vérifiés sur 5 cycles ouverture/fermeture).
  7. `ZERO_SIZE_RT` : aucune cible dégénérée `0×0`.
- **Budgets par stage & grille océan SSOT (`src/core/gpuBudgets.js`)** : `GPU_OCEAN_GRID_TIERS` (`MOBILE 56×72`, `MID 76×96`, `HIGH 96×120` = `23 040` tris) est partagé entre [src/graphics/environment.js](../../src/graphics/environment.js) et `GPU_STAGE_BUDGETS` (`S1`: `53 040` / `48 040` tris, `S2`: `58 040` tris, `S3_BOSS`: `71 040` tris avec amphithéâtre V3 + forêt 2.5D + faune GPU, `S3_AMAZON`: `130 000` tris), validé sur les 6 stages par `task audit:gpu`.

| Preset (`1280×720`) | VRAM Mesurée (`task audit:vram`) | Plafond CI | RenderTargets | Textures / Géo | Gaspillage / Alertes |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`MOBILE`** | **`34.23 Mo`** | `<= 42 Mo` | `9.11 Mo` (`4` RTs) | `16.85 Mo` / `8.26 Mo` | **`0 Ko` / `0`** |
| **`BALANCED`** | **`42.54 Mo`** | `<= 55 Mo` | `17.43 Mo` (`4` RTs) | `16.85 Mo` / `8.26 Mo` | **`0 Ko` / `0`** |
| **`HIGH`** | **`53.85 Mo`** | `<= 72 Mo` | `28.73 Mo` (`15` RTs) | `16.85 Mo` / `8.26 Mo` | **`0 Ko` / `0`** |
| **`ULTRA`** | **`126.28 Mo`** | `<= 130 Mo` | `101.16 Mo` (`15` RTs) | `16.85 Mo` / `8.26 Mo` | **`0 Ko` / `0`** |

## 5. Purge des Micro-Allocations Par Frame (`R6`, `2026-12-04`)

Quatre sources de pression GC en régime établi ont été éliminées sans aucun impact sur la simulation déterministe :

1. **VFX Eau ([waterVfx.js](../../src/graphics/waterVfx.js))** : remplacement de 13 appels `Number(x.toFixed(2/3))` par frame par des arrondis arithmétiques (`Math.round(x * 1000) / 1000`) — zéro string allouée (`-56.4 %` heap, `-21.9 %` CPU sur `5 000` frames).
2. **HUD ([hud.js](../../src/ui/hud.js) & [statusStrings.js](../../src/ui/statusStrings.js))** : objets de statut bouclier/cellule gelés (`Object.freeze`), cache des entiers avant formatage (`shPctInt`, `boPctInt`, `afPctInt`, `scoreInt`, `clockSec`, `setBarScale` quantifié `q`) et objet scratch `overlayArgs` réutilisé (`-42.3 %` heap, `-29.1 %` CPU sur `5 000` frames).
3. **Boucle rendu ([loop.js](../../src/app/loop.js))** : pré-allocation des 9 sacs d'arguments (`frameParams`, `interpArgs`, `waterVfxArgs`, `waterPenArgs`, `contactAoArgs`, `staticShadowArgs`, `precomputedGiArgs`, `waterReflArgs`, `sunFlareArgs`) mutés en place dans `renderFrame()`.
4. **Contact AO gelé ([contactAo.js](../../src/graphics/contactAo.js))** : saut complet du rebuild et des uploads GPU `InstancedMesh` tant que `simFrozen` (`PAUSED_PHOTO`) et l'état/pose/réglages sont inchangés (`5 000 → 0` uploads GPU, `-100 %`).
5. **Physique zéro-closure & cache pose Arwing (`P4`, `P5` dans [PhysicsEngine.js](../../src/physics/PhysicsEngine.js))** : les `5` sites chauds d'émission OBB (`forEachObstacleHitbox`, `forEachEnemyHitbox` ×2, `forEachBossHitbox` ×2) utilisent des handlers pré-alloués à contexte scratch (`0` closure/tick), et `syncShipObb()` vérifie directement les `11` scalaires IEEE-754 `(pos, attQuat, rollQuat)` + invalidation pièces (`0 ULP` garanti, `30–50` syncs redondants/tick éliminés).
6. **SpeedLines GPU & textures compactes (`R7`, `R10a`)** : les traînées de vitesse suppriment `408` écritures float + `1` `bufferSubData`/frame via vertex shader `speed-lines-gpu-v1`, et `GPU_TEXTURE_SIZE_TIERS` étend les maps procédurales `128²` aux presets `PERFORMANCE`/`BALANCED` sur `TBDR_MOBILE` (`-75 %` VRAM/bande passante maps).
