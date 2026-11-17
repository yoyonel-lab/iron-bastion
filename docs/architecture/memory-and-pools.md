# Gestion Mémoire, Pools & Cycles de Vie

## Stratégie Zero-GC sur la boucle chaude

Le moteur pré-alloue les entités de gameplay, leurs géométries, matériaux et vecteurs temporaires au démarrage (`createWorldArenas` dans `src/core/arena.js`) afin d'éviter toute allocation GPU/Three.js ou `Array.splice` pendant la simulation `60Hz` et le rendu.

### `ArenaPool` (`Int16Array` O(1))

Chaque pool repose sur trois tableaux typés de capacité fixe :
- `freeStack` (`Int16Array`) : pile des indices libres.
- `activeIndices` (`Int16Array`) : liste compacte des slots actifs (parcourue sans trou).
- `slotToActivePos` (`Int16Array`) : table inverse permettant une suppression swap-and-pop en `O(1)`.

Si un pool est saturé, `acquire()` recycle de manière déterministe le slot actif le plus ancien (`activeIndices[0]`) et incrémente `genId` pour invalider toute référence obsolète (ex. cible d'un projectile homing).

### Capacités pré-allouées

| Pool | Capacité | Géométries / Matériaux | Source |
|---|---|---|---|
| **Projectiles** (`projectilePool`) | `180` | 3 géométries, 4 matériaux partagés | `src/core/arena.js` |
| **Ennemis** (`enemyPools`) | `52` (`14 xfoil`, `6 skimmer`, `4 frigate`, `8 crawler`, `6 gunship`, `14 interceptor`) | Meshes pré-construits au boot | `src/core/arena.js` |
| **G-Rings** (`ringPools`) | `10` (`5 standard`, `5 upgrade`) | Meshes pré-construits | `src/core/arena.js` |
| **Fireballs** (`fireballPool`) | `40` (7 puffs par slot) | 3 géométries partagées | `src/core/arena.js` |

## Machine à états `LIFE_STATE`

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

## Cycles de vie par catégorie

- **Vaisseaux ennemis** : activés via `acquireEnemy(kind)`, culled par `z ∈ [-260, 20]`, libérés sur mort (`hp <= 0`), sortie arrière (`z > 16`) ou `releaseAll()`.
- **Bosses** (`IronBastionBoss`, `CanyonGoliathBoss`) : instance unique créée au boot ; affichée (`root.visible = true`) en Phase 2 et réinitialisée par `reset()`.
- **Décors & Obstacles** (`sceneryList`, `canyonSceneryList`) : jamais détruits ; recyclage spatial infini (`currPos.z -= CORRIDOR_SPAN` quand `z > CORRIDOR_MAX_Z`) et masquage selon le biome actif.
- **Munitions** : `projectilePool.acquire()` avec swap de géométrie/matériau par variante (`single`, `hyper`, `homing`, `enemy`) ; libération sur expiration (`life <= 0`), sortie de corridor ou impact.

## Allocations runtime restantes (hors boucle chaude 3D)

1. **Web Audio** (`src/audio/SoundEngine.js`) : nœuds éphémères (`createOscillator`, `createBufferSource`, `createGain`) par SFX avec `.stop()`, bornés par un budget de voix (`audioMaxVoices`, défaut `32`) et suivis via `getStats()`.
2. **Mode Photo** (`src/gameplay/photoMode.js`) : `getPhotoSubjects()` clône les positions uniquement sur appui `P`/`Tab`/`R`.
3. **Resize / MSAA** (`src/graphics/postfx.js`) : `buildComposer()` libère explicitement les anciens `WebGLRenderTarget` et `EffectComposer` via `.dispose()`.
