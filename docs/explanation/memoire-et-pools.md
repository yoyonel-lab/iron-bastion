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
