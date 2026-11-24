# Référence : Presets, Capacités & Spécifications

Valeurs normatives **générées automatiquement** depuis les modules sources (`src/core/settings.js`, `src/entities/worldArenas.js`, `src/audio/`, `src/entities/`) via `task st4d:sync` → `docs/data/st4d.constants.json` et verrouillées contre tout drift en CI (`tests/st4d.test.mjs` + `tests/docDrift.test.mjs`).

## 1. Presets Graphiques & Audio (`src/core/settings.js`)

<ReferenceSpecsTables section="presets" />

*(Sur PC non tactile en `HIGH`/`ULTRA`, `anisotropy = 8` est activée ; le `renderer.shadowMap` natif est désactivé sur tous les presets (`shouldEnableShadows() === false`) au profit des [Ombres Portées Statiques & Boss Low-Poly](../explanation/static-shadows.md) — `staticShadowMode = 1` Fast 1-tap `1 Mo` en `MOBILE`/`PERFORMANCE`, `2` Stratified Vogel/Poisson IGN `2–8 Mo` en `BALANCED`/`HIGH`/`ULTRA`, inspectables via `?shadowDebug=1`. L'Ambient Occlusion hybride 3 couches — `aoMode = 2` Full, `aoIntensity = 1.0` — reste active par défaut sur les 5 presets via `?aoDebug=1`.)*

## 2. Pools & Batching (`src/entities/worldArenas.js` + `src/core/arena.js`)

<ReferenceSpecsTables section="pools" />

### Silhouette HUD Intégrité Cellule (0-Reflow)

Le panneau supérieur gauche intègre une silhouette vectorielle SVG 7 zones (`#airframe-svg` : `core`, `gdiff_l/r`, `wing_inner_l/r`, `wing_tip_l/r`) et un badge `#airframe-status` mis à jour exclusivement par commutation de classes CSS via `domCache` (`src/ui/hud.js`) afin de garantir **0 reflow Blink** en vol :

| Classe CSS | Seuil | Visuel |
| :--- | :--- | :--- |
| `.af-intact` | `HP >= 65%` | Cyan translucide (`#57e6ff`) |
| `.af-worn` | `30% <= HP < 65%` | Ambre (`#ffbe4d`) |
| `.af-crit` | `HP < 30%` | Rouge critique (`#ff4c65`) |
| `.af-lost` | Pièce arrachée | Contour fantôme pointillé rouge (`stroke-dasharray: 2.5 2`) |

## 3. Partitions MIDI (`SoundEngine`)

<ReferenceSpecsTables section="bgm" />

## 4. Catalogue des Modèles 3D — Vaisseaux, Bosses & Décors (29 modèles)

- **Draw calls (intact)** : nombre réel de `THREE.Mesh` visibles envoyés au GPU pour **1 instance intacte** au repos.
- **Meshes arbre** : nombre total de `THREE.Mesh` dans la hiérarchie (inclut les sous-meshes cachés par défaut : moignons de fracture `fractureStubs`, faisceaux boss, effets conditionnels).
- **Fusionné (`aPartId`)** : plusieurs sous-pièces statiques concaténées en un seul `BufferGeometry` (`mergeStaticGeometry` dans `src/entities/loft.js`) pour minimiser les draw calls tout en permettant le masquage/démembrement GPU par pièce.
- **Instancié (partagé)** : une seule géométrie + matériau réutilisée par toutes les occurrences du couloir via `THREE.InstancedMesh` (`src/entities/sceneryLod.js`) — toutes les copies d'une classe coûtent 1 seul draw call par sous-pièce.

<ReferenceSpecsTables section="models" />

> Pour manipuler ces 29 modèles en WebGL2 temps réel (hitboxes SSOT, démembrement, défragmentation 3D), rendez-vous dans le [Labo Inspecteur 3D](../labo/inspecteur-arwing-et-modeles.md).
