# Collisions, Physique SAT/MTV & Debug ST4D

Comprendre la séparation stricte entre le **Moteur Physique** (SSOT mathématique/géométrique), la **Simulation Gameplay** et le **Rendu Debug ST4D 3D** (`F4`) dans **Iron Bastion**.

> [!TIP]
> Pour inspecter les couloirs, volumes de collision et trajectoires figées en 3D temps réel, ouvrez [Labo : Cartographie Spatio-Temporelle 3D](../labo/cartographie-spatiotemporelle-3d.md) ou pressez `F4` en vol.

## 1. Architecture SSOT des collisions (`src/physics/`)

Toute détection et résolution de collision est centralisée dans deux modules purs découplés du rendu Three.js :

```mermaid
flowchart LR
  GEO["src/physics/geometry.js<br/>OOBBox · AABox · Sphere · Segment<br/>SAT 15 axes + MTV"] --> PHYS["src/physics/PhysicsEngine.js<br/>Balayage sous-ticks + Solveur MTV<br/>Requêtes combat unifiées"]
  GEO --> DBG["src/graphics/st4dDebugOverlay.js<br/>Overlay 3D F4 (boîtes + tubes)"]
  PHYS --> SIM["src/gameplay/physics.js<br/>sector · combat · collisions · boss"]
  BOA["src/physics/boaKinematics.js<br/>Cinématique serpent Mecha-Boa"] --> SIM
```

- **Rétro-compatibilité** : [src/core/hitboxes.js](../../src/core/hitboxes.js) ré-exporte les primitives et descripteurs canoniques de [src/physics/geometry.js](../../src/physics/geometry.js).
- **Identité stricte `Debug == Physique == Gameplay`** : `st4dDebugOverlay.js` et `PhysicsEngine.js` consomment tous deux `forEachObstacleHitbox`, `updateShipObbFromQuats` et `obbIntersectsAabb` depuis `src/physics/geometry.js`.

### Descripteurs et primitives unifiés

| Cible | Forme & Primitive | Règles / Réponse | Source |
| :--- | :--- | :--- | :--- |
| **Vaisseau joueur** (`SHIP_HITBOX`) | `OOBBox` `7.18 × 1.60 × 5.54 u` (centre local `(0, 0.41, -0.97)`) | Orientée par `currAttitudeQuat × currRollQuat` (tonneau tranche `0.80 u` horizontalement) | [geometry.js](../../src/physics/geometry.js) |
| **Décors portiques** (`oilrig` ×1.32, `bridge`, `junglearch`) | `OOBBox` vaisseau vs `AABox` tablier + piliers, balayage sous-ticks `[0.25, 0.5, 0.75, 1.0]` | `damagePlayer(16..18, true)` (`terrainInvulnTimer = 0.22 s`, non bloqué par `rollTimer`), séparation itérative **MTV** (`MAX_MTV_PASSES = 3`) + rebond normalisé | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Autres décors** (`seastack`, `bastion`, `butte`, `boulder`, `carbet`, `raft`, `islet`, `snag`) | Seuil de proximité couloir | Audio flyby uniquement (`FLYBY_KINDS`) | [sector.js](../../src/gameplay/sector.js) |
| **Tirs ennemis → Joueur** | `obbIntersectsSegment(shipObb, prevPos, currPos, 0.45)` | `damagePlayer(11)` (`invulnTimer = 0.65 s`, dévié avec `AUDIO_DEFLECT` si `rollTimer > 0`), zéro tunneling | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Ennemis → Joueur** (abordage) | `obbIntersectsSphere` / `obbIntersectsSegment` (`e.prevPos → e.currPos`, rayon `e.radius`) | `damagePlayer(18)`, destruction instantanée de l'ennemi | [combatSystem.js](../../src/gameplay/combatSystem.js) |
| **G-Rings → Joueur** | `obbIntersectsSphere(shipObb, r.currPos, 2.0)` | `+500` score, `+28` shield, upgrade laser optionnel | [combatSystem.js](../../src/gameplay/combatSystem.js) |
| **Tirs joueur → Ennemis / Boss** | `segmentIntersectsSphere(p.prevPos, p.currPos, target, hitRadius)` | `e.radius + 1.15`, `shieldGens 4.6`, `bridgeCore 4.8`, `barbettes 2.6` — zéro tunneling à `198 u/s` | [collisions.js](../../src/gameplay/collisions.js) |
| **Rayon / Corps Boss → Joueur** | `obbIntersectsSegment` (rayon `9.0` ou `7.5` Boa) ; `obbIntersectsSphere` tête/anneaux Boa | `damagePlayer(16)` (rayon, cooldown `0.35 s`) ; `damagePlayer(14..20)` (Boa, cooldown `0.75 s`) | [bossSystem.js](../../src/gameplay/bossSystem.js) |

---

## 2. Résolution des instabilités OBB / AABB (SAT 15 axes + MTV)

### Pourquoi l'ancien solveur était instable

1. **Bug d'epsilon non normalisé sur axes croisés** : dans l'ancien `isSeparatingAxis`, un axe produit vectoriel `u_i × e_j` presque colinéaire (`lenSq >= 1e-10`, donc `len` proche de `1e-5`) gardait une tolérance fixe `+ 1e-5` non mise à l'échelle par `len`. Cela dilatait la boîte jusqu'à `1e-5 / 1e-5 = 1.0 u` fantôme quand l'Arwing volait à plat.
2. **Rebond heuristique aveugle (`±0.45 u`)** : sans Vecteur de Translation Minimale (MTV), une collision latérale sur tablier pouvait repousser verticalement, ou laisser l'OBB (`7.18 u`) coincée plusieurs ticks dans un pilier.

### Pipeline mathématique normalisé actuel

1. **Broadphase AABB en `O(1)`** : `obbIntersectsAabb` projette d'abord l'OBB sur les 3 axes monde `(1,0,0)`, `(0,1,0)`, `(0,0,1)` (rejet immédiat si séparation).
2. **15 axes SAT strictement normalisés** :
   - Axes croisés quasi-parallèles (`lenSq < 1e-8`) ignorés proprement (redondants avec les axes de faces).
   - Fast-path booléen (`!outMtv`) : si `dist <= rSum`, retour `true` sans `Math.sqrt` ni division ; sinon test mis à l'échelle `dist - rSum <= SAT_EPS * Math.sqrt(lenSq)` (`SAT_EPS = 1e-6`).
   - Calcul MTV (`outMtv`) avec biais anti-bascule arête/face (`EDGE_BIAS = 1e-4`).
3. **Séparation itérative compatible rail `shipPos.z = 0`** :
   - Jusqu'à `MAX_MTV_PASSES = 3` passes à `t = 1.0` pour résoudre les chevauchements multiples (pilier + tablier).
   - Si impact frontal pur (`|nz| >= 0.75`), choix de l'échappement XY minimal (`penY <= penX` ou tablier large `hx > 2*hy`, borné par `MAX_HEADON_STEP = 2.6 u`) puis rebond vélocité normalisé (`REBOUND_SPEED_X = 26 u/s`, `REBOUND_SPEED_Y = 18 u/s`).

---

## 3. Intégration des vues debug ST4D in-game (`F4`)

```text
Clavier F4 / Bouton #btn-st4d-debug / ?st4d=1
   └─▶ keyboardMouse.js -> ui.toggleSt4dDebug() -> st4dDebug.toggle()
                                                         │
src/app/loop.js : animate()                              ▼
   stepSimulation(60Hz) ─▶ applyInterpolatedTransforms(alpha) ─▶ onAfterInterpolate()
                                                                     └─▶ st4dDebug.update()
```

- **Trajectoires ennemies statiques (Couche 1)** : `computeStaticEnemyPoints` déroule `stepEnemyMotion` au pas exact `FIXED_DT = 1/60 s` (`max 600` ticks jusqu'à `z > 14`) et fige les tubes `InstancedMesh` (`< 1e-4 u` d'écart vérifié dans [tests/st4d_debug_overlay.test.mjs](../../tests/st4d_debug_overlay.test.mjs)).
- **Obstacles & OBB Joueur** : `updateObstacles` lit `forEachObstacleHitbox` sur `s.mesh.position` (interpolée à `alpha`) et colore la boîte orientée `shipBoxMesh` en cyan-vert (`#22f3a8`) ou rouge vif (`#ff2e4c`) dès qu'un chevauchement `obbIntersectsAabb` ou `damageFlashTimer > 0` est actif.
