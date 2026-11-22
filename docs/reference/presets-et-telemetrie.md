# Référence : Presets, Capacités & Spécifications

Valeurs normatives extraites des modules sources (`src/core/settings.js`, `src/core/arena.js`, `src/audio/`, `src/entities/`).

## 1. Presets Graphiques & Audio (`src/core/settings.js`)

| Paramètre | `MOBILE` (auto tactile) | `PERFORMANCE` | `BALANCED` | `HIGH` (défaut desktop) | `ULTRA` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `resScale` (%) | `65` | `75` | `90` | `100` | `125` |
| `dprCap` | `'1.0'` | `'1.0'` | `'1.25'` | `'1.35'` | `'1.75'` |
| `msaa` | `0` | `0` | `0` | `0` | `4` |
| `pomMode` (Relief `6+1`) | `0` | `0` | `1` | `1` | `1` |
| `bloomStr` / `bloomDiv` | `0.16` / `8` | `0.16` / `4` | `0.22` / **`8`** | `0.26` / `4` | `0.28` / `2` |
| `grain` / `ca` | `0` / `0` | `0.025` / `0.0006` | `0.04` / `0.001` | `0.048` / `0.0012` | `0.048` / `0.0012` |
| `ibl` | `0.45` | `0.45` | `0.56` | `0.62` | `0.65` |
| `fpsFloor` (scaler dynamique) | `60` | `60` | `60` | `60` | `60` |
| `sfxReverbMix` | `0` | `0.18` | `0.22` | `0.22` | `0.22` |
| `audioMaxVoices` | `16` | `24` | `32` | `32` | `32` |

*(Sur PC non tactile en `HIGH`/`ULTRA`, les ombres directionnelles `sunLight` et `anisotropy = 8` sont activées.)*

## 2. Pools & Batching (`src/core/arena.js`)

| Pool / Ressource | Capacité | Batching GPU / Source |
| :--- | :--- | :--- |
| Projectiles (`projectilePool`) | `180` | 5 `THREE.InstancedMesh` (`single`, `hyper`, `homing`, `enemy`, `ricochet`), upload `addUpdateRange` |
| Ennemis (`enemyPools`) | `78` (`14 xfoil`, `6 skimmer`, `4 frigate`, `8 crawler`, `6 gunship`, `14 interceptor`, `12 wasp`, `8 piranha`, `6 cayman`) | Géométries pré-fusionnées `aPartId` + swap matériau paresseux (`+0` draw call intact) + `freezeStaticMatrices` |
| G-Rings (`ringPools`) | `10` (`5 standard`, `5 upgrade`) | Géométries/matériaux partagés + `freezeStaticMatrices` |
| Fireballs (`fireballPool`) | `40` (jusqu'à `7` puffs/slot) | 3 `THREE.InstancedMesh` (`fbCore`, `fbShock`, `fbPuff`) |
| Débris Unifiés (`debrisPool`) | `36` (6 Arwing + 30 fragments ennemis / 3 sous-éléments boss) | 1 matériau `vertexColors` partagé (`0` draw call au repos) · cap actif adaptatif `16` (`MOBILE`/`PERF`) / `30` (desktop) · pièces Arwing sanctuarisées |

### Silhouette HUD Intégrité Cellule (0-Reflow)

Le panneau supérieur gauche intègre une silhouette vectorielle SVG 7 zones (`#airframe-svg` : `core`, `gdiff_l/r`, `wing_inner_l/r`, `wing_tip_l/r`) et un badge `#airframe-status` mis à jour exclusivement par commutation de classes CSS via `domCache` (`src/ui/hud.js`) afin de garantir **0 reflow Blink** en vol :

| Classe CSS | Seuil | Visuel |
| :--- | :--- | :--- |
| `.af-intact` | `HP >= 65%` | Cyan translucide (`#57e6ff`) |
| `.af-worn` | `30% <= HP < 65%` | Ambre (`#ffbe4d`) |
| `.af-crit` | `HP < 30%` | Rouge critique (`#ff4c65`) |
| `.af-lost` | Pièce arrachée | Contour fantôme pointillé rouge (`stroke-dasharray: 2.5 2`) |

## 3. Partitions MIDI (`SoundEngine`)

| Secteur / Phase | Constante | BPM | PPQ | Pistes | Source |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Sector 01 — Corridor | `PHASE1_BGM_SCORE` | `162` | `256` | `9` | [src/audio/phase1BgmData.js](../../src/audio/phase1BgmData.js) |
| Sector 01 — Boss *Iron Bastion* | `BOSS_BGM_SCORE` | `160` | `192` | `7` | [src/audio/bossBgmData.js](../../src/audio/bossBgmData.js) |
| Sector 02 — Corridor *Red Canyon* | `LEVEL2_BGM_SCORE` | `128` | `120` | `8` | [src/audio/level2BgmData.js](../../src/audio/level2BgmData.js) |
| Sector 02 — Boss *Canyon Goliath* | `BOSS2_BGM_SCORE` | `88` | `120` | `7` | [src/audio/level2BgmData.js](../../src/audio/level2BgmData.js) |
| Sector 03 — Corridor *Guiana Amazon* | `LEVEL3_BGM_SCORE` | `116` | `120` | `7` | [src/audio/level3BgmData.js](../../src/audio/level3BgmData.js) |
| Sector 03 — Boss *Mecha-Boa* | `BOSS3_BGM_SCORE` | `152` | `120` | `7` | [src/audio/level3BgmData.js](../../src/audio/level3BgmData.js) |

## 4. Catalogue des Vaisseaux, Bosses & Décors (23 modèles)

| Modèle | Module source | Meshes (draw calls) | Notes géométriques |
| :--- | :--- | :--- | :--- |
| **Arwing MK-IV** | `src/entities/ArwingRig.js` | `15` (fusionné depuis `36`) | G-Diffuser `buildLoftedHull` (`12.6°`), verrière `MeshPhysicalMaterial`, tuyère octogonale |
| **Venom X-Foil** | `src/entities/enemies.js` | `3` (fusionné depuis `17`) | 4 ailes en X + membranes cyan/violet |
| **Crimson Spire Frigate** | `src/entities/enemies.js` | `3` | Frégate lourde à double flèche + nacelles |
| **Hydro-Skimmer** | `src/entities/enemies.js` | `3` | Catamaran rasant la surface de l'eau |
| **Canyon Interceptor** | `src/entities/enemies.js` | `3` (fusionné depuis `6`) | Chasseur léger à flèche inversée |
| **River Crawler** | `src/entities/enemies.js` | `4` | Barge amphibie + tourelle double canon |
| **Canyon Gunship** | `src/entities/enemies.js` | `4` (fusionné depuis `9`) | Canonnière bimoteur à rotors animés |
| **Jungle Canopy Wasp** | `src/entities/enemies.js` | `3` | Intercepteur émeraude/or double paire d'ailes |
| **River Piranha Skimmer** | `src/entities/enemies.js` | `3` | Hydroglisseur blindé Guyane |
| **Cayman Canopy Gunship** | `src/entities/enemies.js` | `4` | Canonnière lourde vert olive double canon |
| **Iron Bastion Boss** | `src/entities/IronBastionBoss.js` | `24` (fusionné depuis `31`) | 3 dômes Fresnel + 4 barbettes + volets blindés |
| **Canyon Goliath Boss** | `src/entities/CanyonGoliathBoss.js` | `28` (fusionné depuis `43`) | 4 nacelles + 4 lames + canon plasma central |
| **Mecha-Boa Boss** | `src/entities/AmazonBoaBoss.js` | Multi-segments (`16`) | Écailles `boaScaleMap` POM + 4 réacteurs + 4 tourelles venin |
| **Décors & G-Rings (10)** | `scenery.js` / `canyonScenery.js` / `jungleScenery.js` | Fusionnés / partagés | Oil Rig (`9` meshes), Radar Bastion, Red Canyon Bridge/Butte, Plateau/Cascade Amazonie, îlots, arches, G-Rings Gold & Hyper |

> Pour manipuler ces 23 modèles en WebGL2 temps réel, rendez-vous dans le [Labo Inspecteur 3D](../labo/inspecteur-arwing-et-modeles.md).
