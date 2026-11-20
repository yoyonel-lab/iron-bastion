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
| **Décors portiques** (`oilrig` ×1.32, `bridge`, `junglearch`) | `OOBBox` vaisseau vs `AABox` tablier + piliers, balayage sous-ticks `[0.25, 0.5, 0.75, 1.0]` | `damagePlayer(16..18, true, 'terrain')` (`terrainInvulnTimer = 0.22 s`, non bloqué par `rollTimer`), étincelles (`spawnFireball`), **MTV** (`MAX_MTV_PASSES = 3`) + rebond + shake/haptique `terrain` | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Autres décors** (`seastack`, `bastion`, `butte`, `boulder`, `carbet`, `raft`, `islet`, `snag`) | Seuil de proximité couloir | Audio flyby uniquement (`FLYBY_KINDS`) | [sector.js](../../src/gameplay/sector.js) |
| **Tirs ennemis → Joueur** | `obbIntersectsSegment(shipObb, prevPos, currPos, 0.45)` | `damagePlayer(11)` (`projectile` ou `boss_bolt` si phase boss ; `invulnTimer = 0.65 s`, dévié avec `AUDIO_DEFLECT` + micro-shake `0.18` si `rollTimer > 0`) | [PhysicsEngine.js](../../src/physics/PhysicsEngine.js) |
| **Ennemis → Joueur** (abordage) | `obbIntersectsSphere` / `obbIntersectsSegment` (`e.prevPos → e.currPos`, rayon `e.radius`) | `damagePlayer(18, false, 'enemy')`, destruction instantanée + shake/haptique `enemy` (même si roulis ou i-frames à `×0.5`) | [combatSystem.js](../../src/gameplay/combatSystem.js) |
| **G-Rings → Joueur** | `obbIntersectsSphere(shipObb, r.currPos, 2.0)` | `+500` score, `+28` shield, upgrade laser optionnel | [combatSystem.js](../../src/gameplay/combatSystem.js) |
| **Tirs joueur → Ennemis / Boss** | `segmentIntersectsSphere(p.prevPos, p.currPos, target, hitRadius)` | `e.radius + 1.15`, `shieldGens 4.6`, `bridgeCore 4.8`, `barbettes 2.6` — zéro tunneling à `198 u/s` | [collisions.js](../../src/gameplay/collisions.js) |
| **Rayon / Corps Boss → Joueur** | `obbIntersectsSegment` (rayon `9.0` ou `7.5` Boa) ; `obbIntersectsSphere` tête/anneaux Boa | `damagePlayer(16)` (`boss_beam`, cooldown `0.35 s`) ; `applyBoaBodyImpact` `damagePlayer(14..20)` (`boss_physical`, cooldown `0.55 s`, knockback `±24 X / ±16 Y u/s`) | [bossSystem.js](../../src/gameplay/bossSystem.js) |

### Réponse multi-axes aux impacts (`IMPACT_SPEC` & trauma zéro-latence)

Tout contact joueur alimente de façon uniforme le tremblement caméra, le sursaut de cellule (`shipJolt`) et l'haptique via `IMPACT_SPEC` ([combatSystem.js](../../src/gameplay/combatSystem.js)) :

| Type d'impact | Trauma | Sursaut cellule (`shipJolt`) | Événement haptique (`outbox`) | Déclencheur principal |
| :--- | :--- | :--- | :--- | :--- |
| `terrain` | `0.82` | `0.28 u` | `HAPTIC_IMPACT` | Portiques `oilrig` / `bridge` / `junglearch` ([sector.js](../../src/gameplay/sector.js)) |
| `enemy` | `0.76` | `0.25 u` | `HAPTIC_IMPACT` | Abordage vaisseau ennemi ([combatSystem.js](../../src/gameplay/combatSystem.js)) |
| `boss_physical` | `0.88` | `0.34 u` | `HAPTIC_IMPACT` | Tête / anneaux Mecha-Boa + recul vélocité ([bossSystem.js](../../src/gameplay/bossSystem.js)) |
| `boss_beam` | `0.80` | `0.26 u` | `HAPTIC_IMPACT` | Rayon central boss ([bossSystem.js](../../src/gameplay/bossSystem.js)) |
| `boss_bolt` | `0.68` | `0.22 u` | `HAPTIC_DAMAGE` | Projectile émis en phase boss (`fromBoss`) |
| `projectile` | `0.58` | `0.18 u` | `HAPTIC_DAMAGE` | Tir ennemi corridor |

- **Latence 0-tick** : [physics.js](../../src/gameplay/physics.js) exécute `cameraRig.stepCorridorCamera` *après* `sector.stepScenery`, `bossSystem` et `combatSystem` pour intégrer immédiatement le `trauma` du tick courant.
- **Oscillation quadratique & vecteurs pré-alloués** : `stepCameraShake` ([cameraRig.js](../../src/gameplay/cameraRig.js)) échantillonne `perlin1D` à `26 Hz` (`tAmp = min(1, trauma * 1.45)`, carré `tSq`), produit une rotation (`maxRad = 0.031416 rad`), un décalage caméra `kin.camShake` (`(0.85, 0.70, 0.45) u` max) et un sursaut opposé à `hitPos` sur `kin.shipJolt` amorti exponentiellement (`-16/s` sous trauma, `-18/s` au repos). [GraphicEngine.js](../../src/graphics/GraphicEngine.js) interpole `camPrevShake → camShake` et `shipPrevJolt → shipJolt` à chaque frame rendue sans allocation GC.
- **Continuité pendant l'invulnérabilité et le tonneau** : `handleInvulnOrDeflect` préserve les rebonds et impacts sans double perte de bouclier — rebond décor sous `terrainInvulnTimer` (`×0.35`), choc ennemi/boss sous `invulnTimer` ou roulis (`×0.50`), et déviation de projectile sous `rollTimer` (`trauma +0.18`, `HAPTIC_LOCK`).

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
