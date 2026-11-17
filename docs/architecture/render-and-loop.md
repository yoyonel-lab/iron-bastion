# Boucle de Jeu & Pipeline de Rendu

## Boucle découplée (`FIXED_DT = 1/60`)

Implémentée dans `src/core/loop.js` :
- `requestAnimationFrame` n'est jamais bridé (support natif `60Hz`, `120Hz`, `144Hz`, `240Hz+`).
- La simulation physique (`stepPhysics`) tourne à pas fixe `1/60s` avec accumulateur borné (`Math.min(realDt, 0.1)`).
- Le rendu interpole (`alpha = accumulator / FIXED_DT`) les positions (`lerpVectors`) et rotations (`slerpQuaternions`) dans `src/gameplay/interpolation.js`.
- Un ring-buffer `Float64Array(120)` calcule FPS moyen, frame time (ms) et `1% low` sans allocation.

## Cinématique & Caméra

- Ressorts analytiques **critiquement amortis** (`zeta = 1.0`, zéro rebond) dans `src/core/math.js`.
- Rig Arwing à 3 niveaux (`shipRoot` -> `attitudePivot` -> `rollSpinPivot`) découplant les réticules de visée du Barrel Roll (`src/entities/ArwingRig.js`).

## Pipeline Graphique WebGL2

- **Tone mapping** : `THREE.AgXToneMapping`, `HalfFloatType` `EffectComposer` (`src/graphics/postfx.js`).
- **Passes** : `RenderPass` -> `UnrealBloomPass` (seuil HDR `1.08`) -> `OutputPass` -> `CinematicLensPass` (grain 35mm, aberration chromatique, vignette `cos^4`).
- **Matériaux** : Relief Mapping cotangent `6+1` pas (`src/graphics/materials.js`).
- **Biomes** : Océan GGX (`Sector 01`) et Red Canyon (`Sector 02`) interpolés via `updateBiome(mix)` (`src/graphics/environment.js`).
