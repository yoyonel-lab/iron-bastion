# Gestion Mémoire, Batching Statique & Pools (`ArenaPool`)

## 1. Stratégie Zero-GC sur la Boucle Chaude

Le moteur pré-alloue toutes les entités dynamiques, leurs géométries, matériaux et vecteurs de travail au démarrage (`createWorldArenas` dans [src/core/arena.js](../../src/core/arena.js)) afin d'éliminer toute allocation GPU/Three.js ou `Array.splice` pendant la simulation `60Hz` et le rendu.

### Structure `ArenaPool` (`Int16Array` en `O(1)`)

Chaque pool repose sur trois tableaux typés de capacité fixe :
- `freeStack` (`Int16Array`) : pile LIFO des indices libres.
- `activeIndices` (`Int16Array`) : tableau compact des slots actifs (parcouru sans trou).
- `slotToActivePos` (`Int16Array`) : table inverse permettant une libération *swap-and-pop* en **`O(1)`**.

Si un pool atteint sa capacité maximale, `acquire()` recycle de manière déterministe le slot actif le plus ancien (`activeIndices[0]`) et incrémente `genId` pour invalider instantanément toute référence externe obsolète (ex. verrouillage homing sur un ennemi recyclé).

### Capacités pré-allouées au boot

| Pool | Capacité | Rendu & Batching GPU | Source |
| :--- | :--- | :--- | :--- |
| **Projectiles** (`projectilePool`) | `180` | **4 `THREE.InstancedMesh`** (`single`, `hyper`, `homing`, `enemy`) avec upload partiel `addUpdateRange(0, count * 16)` | `src/core/arena.js` |
| **Ennemis** (`enemyPools`) | `52` (`14 xfoil`, `6 skimmer`, `4 frigate`, `8 crawler`, `6 gunship`, `14 interceptor`) | Géométries pré-fusionnées par matériau (`buildPreMergedEnemyGeos`) + `freezeStaticMatrices` | `src/entities/enemies.js` |
| **G-Rings** (`ringPools`) | `10` (`5 standard`, `5 upgrade`) | Géométries/matériaux partagés (`gRingShared`) + `freezeStaticMatrices` | `src/entities/scenery.js` |
| **Fireballs** (`fireballPool`) | `40` (jusqu'à 7 puffs/slot) | 3 géométries partagées (`fbCoreGeo`, `fbShockGeo`, `fbPuffGeo`) + `MeshBasicMaterial` | `src/core/arena.js` |

---

## 2. Fusion Statique par Matériau (`mergeStaticParts`) & `freezeStaticMatrices`

Pour éliminer le goulot CPU de soumission WebGL (`RenderSubmit`) sur mobile, les sous-maillages statiques partageant un même matériau sont fusionnés au chargement via `mergeStaticGeometry` / `mergeStaticParts` ([src/entities/loft.js](../../src/entities/loft.js)), et leurs matrices locales sont figées (`matrixAutoUpdate = false`) :

| Entité / Groupe | Meshes avant fusion | Meshes après fusion | Gain Draw Calls |
| :--- | :--- | :--- | :--- |
| **Arwing MK-IV** (`src/entities/ArwingRig.js`) | `36` | **`12`** | **-66 %** (`-24` draw calls/frame) |
| **Canyon Gunship** (`src/entities/enemies.js`) | `9` | **`4`** | **-55 %** par gunship |
| **Canyon Interceptor** (`src/entities/enemies.js`) | `6` | **`3`** | **-50 %** par interceptor |
| **Venom X-Foil** (`src/entities/enemies.js`) | `17` | **`3`** | **-82 %** par x-foil |
| **Offshore Oil Rig** (`src/entities/scenery.js`) | `26` | **`9`** | **-65 %** par plateforme |
| **Iron Bastion Boss** (`src/entities/IronBastionBoss.js`) | `31` | **`24`** | **-23 %** + culling décor hors arène |
| **Canyon Goliath Boss** (`src/entities/CanyonGoliathBoss.js`) | `43` | **`28`** | **-35 %** + culling décor hors arène |

---

## 3. Machine à États `LIFE_STATE`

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

## 4. Cycles de Vie par Catégorie

- **Vaisseaux ennemis** : acquis via `acquireEnemy(kind)`, activés dans l'écran pour `z ∈ [-155, -2]`, libérés sur destruction (`hp <= 0`), dépassement caméra (`z > 14`) ou `releaseAll()`.
- **Bosses** (`IronBastionBoss`, `CanyonGoliathBoss`) : construits une seule fois au boot ; affichés (`root.visible = true`) en Phase 2 avec réinitialisation des générateurs de bouclier, tourelles barbettes, volets blindés et rayon plasma central.
- **Décors & Obstacles** (`sceneryList`, `canyonSceneryList`) : recyclage spatial infini (`currPos.z -= CORRIDOR_SPAN` dès que `z > CORRIDOR_MAX_Z`) et culling automatique hors de `z ∈ [-255, 16]` en Phase 1 (`z ∈ [-180, 14]` en Phase 2 Boss).
- **Projectiles** : acquis dans `projectilePool`, orientés selon leur quaternion de tir (`_projMat4.compose`) et copiés dans les 4 `InstancedMesh` globaux en **4 draw calls fixes maximum** quel que soit le nombre de tirs à l'écran.
