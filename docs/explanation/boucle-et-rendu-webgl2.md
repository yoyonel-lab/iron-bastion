# Boucle de jeu & Pipeline WebGL2

Comprendre les choix d'architecture qui permettent à **Iron Bastion** de maintenir un déterminisme physique à `60 Hz` tout en rendant sans plafond à `60–240 Hz+` sous un budget GPU mobile strict.

> [!TIP]
> Pour manipuler le shader atmosphérique, l'océan GGX et les transitions de biomes en temps réel, ouvrez [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md).

## 1. Pourquoi découpler simulation `60Hz` et rendu débloqué

```mermaid
flowchart LR
  RAF["requestAnimationFrame(animate)<br/>Uncapped (60 / 120 / 144 / 240Hz+)"] --> DT["realDt = (now - last) / 1000<br/>Ring-Buffer Float64Array(120)"]
  DT --> INP["pollInputs(dt)<br/>Gamepad + Photo Orbit"]
  INP --> ACC{"!simPaused &<br/>accumulator >= 1/60"}
  ACC -- "Oui (boucle while)" --> STEP["savePrevState()<br/>stepPhysics(1/60)<br/>accumulator -= 1/60"]
  STEP --> ACC
  ACC -- "Non" --> ALPHA["alpha = accumulator / FIXED_DT"]
  ALPHA --> PREP["applyInterpolatedTransforms(alpha)<br/>lerpVectors + slerpQuaternions + InstancedMesh"]
  PREP --> REND["postfx.render()<br/>pollGpuQueries()"]
  REND --> HUD["hud.updateHud(now)<br/>Dirty-check DOM (200ms telemetry)"]
```

- **Déterminisme gameplay (`src/app/loop.js` + `src/gameplay/physics.js`)** : les collisions, trajectoires homing, ressorts et vagues avancent par pas exacts `FIXED_DT = 1/60 s`, quel que soit le taux de rafraîchissement réel de l'écran.
- **Fluidité visuelle (`src/gameplay/interpolation.js`)** : entre deux ticks `60 Hz`, chaque entité interpole sa pose visuelle entre `prevPos`/`currPos` (`lerpVectors`) et `prevQuat`/`currQuat` (`slerpQuaternions`) via `alpha = accumulator / FIXED_DT` sans aucune allocation mémoire.
- **Séparation logique / rendu (`src/core/outbox.js`)** : la simulation pousse des événements dans un ring buffer `SIM_EVENT` consommé par `src/app/outboxConsumer.js`, isolant la physique des effets HUD/Audio/Haptics.

## 2. Cinématique de vol et ressorts critiquement amortis (`zeta = 1.0`)

`stepCriticallyDampedSpring(val, vel, target, omega, dt)` ([src/core/math.js](../../src/core/math.js)) utilise une résolution analytique exacte (`expTerm = Math.exp(-omega * dt)`) offrant une convergence rapide sans dépassement ni rebond :

- **Cadrage fractionnaire** : la caméra suit une fraction du déplacement (`0.56 X`, `0.68 Y` à `omega = 7.0`) en visant un ancrage lointain (`Z = -52`, `omega = 8.5`) pour stabiliser l'horizon.
- **Focale dynamique** : `20 mm` croisière, `16 mm` en Turbo Boost, `25 mm` en Aérofrein (`omega = 5.5`).
- **Hiérarchie Arwing à 3 étages** ([src/entities/ArwingRig.js](../../src/entities/ArwingRig.js)) : `shipRoot` (translation + réticules `Z = -30` / `-65` indépendants du tonneau), `attitudePivot` (tangage, lacet, respiration `0.55 Hz`), `rollSpinPivot` (tonneau `360°` en `0.42 s` + ruban cyan).

## 3. Pourquoi fusionner `AgX + CinematicLensPass`

```mermaid
flowchart LR
  SCENE["1. RenderPass<br/>Scène 3D -> hdrRenderTarget (RGBA16F)"] --> SPLIT{"bloomDiv < 8<br/>(Desktop) ?"}
  SPLIT -- "Oui (ULTRA/HIGH/BAL/PERF)" --> BLOOM["2. UnrealBloomPass<br/>Seuil HDR 1.08 (5 mips H/V)<br/>Additif in-place sur rt1"]
  SPLIT -- "Non (MOBILE bloomDiv=8)" --> LENS["3. CinematicLensPass (Fused)<br/>CA + FastBloom HDR 4-taps (>1.05)<br/>+ AgXToneMapping + sRGBTransferOETF<br/>+ Split-Tone + S-Curve + Vignette + Grain 35mm"]
  BLOOM --> LENS
  LENS --> SCREEN["Default Framebuffer (Screen)"]
```

- **Élimination d'un blit plein écran `RGBA16F`** : fusionner `applyAgXToneMap` et `sRGBTransferOETF` dans `CinematicLensShader` ([src/graphics/postfx.js](../../src/graphics/postfx.js)) supprime la passe `OutputPass` séparée, économisant un cycle load/store massif sur GPU mobile TBDR (`Mali-G610 MC4`).
- **Relief Mapping `6+1` économique** : `buildCotangentFrame` par dérivées écran `dFdx`/`dFdy` est évalué une seule fois sur `reliefBaseUv` puis partagé entre le raymarch `6+1` (`55 m – 145 m`) et la normale perturbée ([src/graphics/materials.js](../../src/graphics/materials.js)).
- **Mappage mipmap Sobel** : les cartes normales activent `LinearMipmapLinearFilter` + mipmaps pour supprimer le scintillement de l'océan à l'horizon ([src/graphics/textures.js](../../src/graphics/textures.js)).
