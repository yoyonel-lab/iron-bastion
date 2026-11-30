# How-To : Modifier un Mesh 3D & Resynchroniser les Multi-OBB

Procédure standard pour faire évoluer la géométrie 3D d'un vaisseau, ennemi, décor ou boss sans jamais introduire de dérive entre le rendu visuel et le moteur physique.

> [!TIP]
> Pour comprendre les choix algorithmiques (Andrew Convex Hull, Rotating Calipers, clipping Sutherland–Hodgman et arbitrage offline vs runtime), consultez [ADR-0007 : Dérivation Automatique Multi-OBB](../adr/0007-geometry-derived-multi-obb-hitboxes.md).

---

## 1. Quand relancer la synchronisation ?

| Modèle 3D modifié | Pipeline concerné | Action requise |
| :--- | :--- | :--- |
| **Arwing joueur** (`src/entities/ArwingRig.js`) | `arwingHitboxes.js` → `SHIP_HITBOX_PARTS` (14 OBBs) | `task hitboxes:sync` + `task st4d:sync` |
| **Ennemis couloir** (`src/entities/enemies.js`) | `enemyHitboxes.js` → `ENEMY_HITBOXES` (10 classes) | `task hitboxes:sync` + `task st4d:sync` |
| **Décors collidables** (`scenery.js`, `canyonScenery.js`, `jungleScenery.js`) | `sceneryHitboxes.js` → `SCENERY_HITBOX_PROFILES` + `SCENERY_BROADPHASE` (12 types) | `task hitboxes:sync` + `task st4d:sync` |
| **3 Boss** (`IronBastionBoss.js`, `CanyonGoliathBoss.js`, `AmazonBoaBoss.js`) | `bossHitboxes.js` (`attachBossAutoHitboxes` au boot) | **Automatique** au démarrage (`0` génération de fichier requise) ; relancer `task qa:fast` |

---

## 2. Workflow complet en 4 étapes

### Étape 1 — Modifier la géométrie 3D en respectant les contrats d'extraction

Avant de lancer la dérivation, vérifier les 3 conventions lues par [src/core/obbFitter.js](../../src/core/obbFitter.js) :

1. **Marquage `aPartId` / nœuds nommés** : sur les modèles démembrables (Arwing et ennemis), chaque sous-pièce doit conserver son identifiant `aPartId` (ou son nœud `wingL`/`wingR` dans `userData.anim`) afin que `arwingHitboxes.js` et `enemyHitboxes.js` associent chaque OBB au bon `detachBit` et rôle (`weakpoint`, `body`, `limb`).
2. **Exclusion VFX et nœuds masqués** : les effets purement lumineux doivent utiliser `blending: THREE.AdditiveBlending` et les orbes/télégraphes inactifs au repos doivent rester `visible = false` (`!obj.visible`) pour ne pas gonfler les OBBs.
3. **Cylindres 1-segment** : si vous découpez verticalement un tronc ou une patte composée d'un cylindre à 1 seul segment de hauteur, utilisez `clipTrianglesByPlaneY(tris, cutY)` (Sutherland–Hodgman) plutôt qu'un filtrage par sommets.

### Étape 2 — Regénérer les Multi-OBB SSOT et la télémétrie ST4D

```bash
task hitboxes:sync
task st4d:sync
```

- `task hitboxes:sync` exécute [scripts/sync_hitboxes.mjs](../../scripts/sync_hitboxes.mjs) (`~160 ms`) et réécrit proprement les tables gelées `SHIP_HITBOX_PARTS`, `SHIP_HITBOX`, `ENEMY_HITBOXES`, `SCENERY_HITBOX_PROFILES` et `SCENERY_BROADPHASE` dans [src/physics/entityHitboxes.js](../../src/physics/entityHitboxes.js).
- `task st4d:sync` met à jour `docs/data/st4d.constants.json` et `docs/public/data/st4d.telemetry.json` si les dimensions ou trajectoires de test ont changé.

### Étape 3 — Vérifier zéro-dérive, tests & couverture

```bash
task hitboxes:check
task qa:fast
```

- `task hitboxes:check` vérifie bit-à-bit que les OBBs présents dans `src/physics/entityHitboxes.js` correspondent exactement aux géométries 3D actuelles (`exit 0`).
- `tests/obb_fitter.test.mjs` valide également le containment réel des sommets Arwing (`≥ 95 %`) et la dérivation dynamique des 3 boss.

### Étape 4 — Inspecter visuellement en WebGL2 live (`F4`)

```bash
task play
```

1. Presser **`F4`** en vol (ou lancer avec `?st4d=1`) pour afficher en temps réel toutes les OBBs orientées colorées par rôle (`weakpoint` or, `body` classe, `limb` gris, `armor` acier, décors par `OBSTACLE_CLASS`).
2. Vérifier en mode **Photo Orbit** (`P` + souris) :
   - Aucune fuite de boîte sur les effets additifs / sillages / faisceaux.
   - Les ouvertures traversables (`oilrig`, `bridge`, `junglearch`, `waterfall`, arche sous-ventre `cayman`) restent bien dégagées.
   - Les volets fermés des boss (`shutterL/R`) recouvrent totalement le noyau central en Phase A.
