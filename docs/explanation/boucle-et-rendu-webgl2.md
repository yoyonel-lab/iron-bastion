# Boucle de jeu & Architecture des 3 Moteurs

Comprendre le découplage entre les trois moteurs centralisés (**Physic**, **Graphic**, **Audio**) qui permet à **Iron Bastion** de maintenir un déterminisme physique à `60 Hz` tout en rendant à `60–240 Hz+` sous un budget mobile strict.

> [!TIP]
> Pour manipuler le shader atmosphérique, l'océan GGX et les transitions de biomes en temps réel, ouvrez [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md).

## 1. Séparation des 3 moteurs & frontières ESLint

Les responsabilités sont isolées et garanties par `no-restricted-imports` dans [eslint.config.mjs](../../eslint.config.mjs) :

```mermaid
flowchart LR
  LOOP["src/app/loop.js<br/>Boucle 60Hz + rAF uncapped"] --> PHYS["Physic Engine<br/>src/physics/ (geometry · PhysicsEngine · boaKinematics)<br/>+ src/gameplay/ (state · simulation)"]
  PHYS -- "SIM_EVENT Ring Buffer<br/>src/core/outbox.js" --> OUT["src/app/outboxConsumer.js"]
  OUT --> AUD["Audio Engine<br/>src/audio/AudioEngine.js<br/>-> SoundEngine.js"]
  LOOP --> GFX["Graphic Engine<br/>src/graphics/GraphicEngine.js<br/>(renderer · postfx · interpolation · st4dDebug)"]
  PHYS -. "SSOT hitbox / poses" .-> GFX
```

| Moteur | Périmètre | Modules principaux | Invariant d'isolation (`eslint.config.mjs`) |
| :--- | :--- | :--- | :--- |
| **Physic** | Primitives `OOBBox` / `AABox` / `Sphere` / `Segment`, SAT 15 axes + MTV, cinétique (`stepBoaKinematics`, `cameraRig`), collisions | [geometry.js](../../src/physics/geometry.js), [PhysicsEngine.js](../../src/physics/PhysicsEngine.js), [boaKinematics.js](../../src/physics/boaKinematics.js), [physics.js](../../src/gameplay/physics.js) | Aucun import vers `graphics`, `audio`, `ui`, `app`, `input` |
| **Graphic** | `WebGLRenderer`, scène, caméra, matériaux/textures, PostFX, interpolation visuelle `alpha` et overlay ST4D | [GraphicEngine.js](../../src/graphics/GraphicEngine.js), [postfx.js](../../src/graphics/postfx.js), [materials.js](../../src/graphics/materials.js), [st4dDebugOverlay.js](../../src/graphics/st4dDebugOverlay.js) | Aucun import vers `audio`, `input`, `gameplay`, `app` |
| **Audio** | Synthèse WebAudio procédurale et routage centralisé des événements outbox / UI / comms | [AudioEngine.js](../../src/audio/AudioEngine.js), [SoundEngine.js](../../src/audio/SoundEngine.js) | Aucun import vers `graphics`, `physics`, `gameplay`, `ui`, `app`, `entities` |
| **FSM SSOT** | Automate fini 13 états (`GAME_STATE` / `GAME_EVENT` / `STATE_SPEC` / `TRANSITIONS`), source unique des capacités (`canFire`, `canRoll`, `invulnerable`, `bossVulnerable`, `cameraMode`) | [gameFsm.js](../../src/core/gameFsm.js) *(voir [Machine à États (FSM SSOT)](./machine-a-etats-fsm.md))* | Aucun import vers les couches supérieures (JS pur, zéro Three.js/DOM) |

## 2. Boucle découplée simulation `60Hz` / rendu débloqué

```mermaid
flowchart LR
  RAF["requestAnimationFrame(animate)<br/>Uncapped (60 / 120 / 144 / 240Hz+)"] --> DT["realDt = (now - last) / 1000<br/>Ring-Buffer Float64Array(120)"]
  DT --> INP["pollInputs(dt)<br/>Gamepad + Photo Orbit"]
  INP --> ACC{"!simPaused &<br/>accumulator >= 1/60"}
  ACC -- "Oui (boucle while)" --> STEP["sim.savePrevState()<br/>sim.stepPhysics(1/60)<br/>accumulator -= 1/60"]
  STEP --> ACC
  ACC -- "Non" --> ALPHA["alpha = accumulator / FIXED_DT"]
  ALPHA --> PREP["applyInterpolatedTransforms(alpha)<br/>GraphicEngine (lerp/slerp + InstancedMesh)"]
  PREP --> REND["postfx.render()<br/>pollGpuQueries()"]
  REND --> HUD["hud.updateHud(now)<br/>Dirty-check DOM (200ms telemetry)"]
```

- **Déterminisme gameplay (`src/app/loop.js` + `src/gameplay/physics.js`)** : les collisions, trajectoires homing, ressorts et vagues avancent par pas exacts `FIXED_DT = 1/60 s`, quel que soit le taux de rafraîchissement réel de l'écran. La caméra ([cameraRig.js](../../src/gameplay/cameraRig.js)) est évaluée *après* les systèmes de décor, boss et combat pour appliquer le `trauma` d'impact dès le tick courant.
- **Fluidité visuelle ([GraphicEngine.js](../../src/graphics/GraphicEngine.js))** : `applyInterpolatedTransforms` interpole chaque entité entre `prevPos`/`currPos` (`lerpVectors`), `prevQuat`/`currQuat` (`slerpQuaternions`), ainsi que `camShake` (position caméra) et `shipJolt` (`arwing.shipRoot.position`), via `alpha = accumulator / FIXED_DT` sans allocation mémoire.
- **Séparation logique / effets ([outbox.js](../../src/core/outbox.js))** : la simulation pousse des événements dans un ring buffer `SIM_EVENT` consommé par [outboxConsumer.js](../../src/app/outboxConsumer.js), puis routé vers `AudioEngine.processOutboxEvent`, haptics (`HAPTIC_DAMAGE`, `HAPTIC_IMPACT`, `HAPTIC_LOCK`, `HAPTIC_BOMB`) et DOM.

## 3. Cinématique de vol et ressorts critiquement amortis (`zeta = 1.0`)

`stepCriticallyDampedSpring(val, vel, target, omega, dt)` ([src/core/math.js](../../src/core/math.js)) utilise une résolution analytique exacte (`expTerm = Math.exp(-omega * dt)`) offrant une convergence rapide sans dépassement ni rebond :

- **Cadrage fractionnaire** : la caméra suit une fraction du déplacement (`0.56 X`, `0.68 Y` à `omega = 7.0`) en visant un ancrage lointain (`Z = -52`, `omega = 8.5`) pour stabiliser l'horizon.
- **Focale dynamique** : `20 mm` croisière, `16 mm` en Turbo Boost, `25 mm` en Aérofrein (`omega = 5.5`).
- **Hiérarchie Arwing à 3 étages** ([src/entities/ArwingRig.js](../../src/entities/ArwingRig.js)) : `shipRoot` (translation + réticules `Z = -30` / `-65` indépendants du tonneau), `attitudePivot` (tangage, lacet, respiration `0.55 Hz`), `rollSpinPivot` (tonneau `360°` en `0.42 s` + ruban cyan).

## 4. Pourquoi fusionner `AgX + CinematicLensPass`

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
- **Mappage mipmap Sobel & Effets Eau (`ocean-ggx-v3` + ressac obstacles + sillage rasant + gerbes d'impact)** : `buildOceanNormalMap` (houle + clapot FBM Sobel) alimente la surface océan/rivière legacy `ocean-ggx-v3` ([src/graphics/environment.js](../../src/graphics/environment.js), normales bi-couches, spéculaire GGX, rivière Red Canyon, reflets canopée Guyane + SSOT géométrie fleuve Amazonie [src/core/waterSurface.js](../../src/core/waterSurface.js)), tandis que `buildOceanFoamMap` (`256×256` RGBA8 : dentelle cellulaire Worley `R`, écume fine `G`, houle `B`, brume radiale `A`) dans [src/graphics/textures.js](../../src/graphics/textures.js) alimente les VFX eau. Les colliers d'obstacles (`seastack`, `oilrig`, `bastion`, `canyoncliff`, `butte`, `bridge`, `boulder`, `islet`, `snag`, `carbet`, `raft`, `junglearch`, cascades, coque `IronBastionBoss`) utilisent [src/graphics/waterShaders.js](../../src/graphics/waterShaders.js) (`createRadialCollarGeometry` + `createWaterCollarMaterial` instancié avec déferlantes concentriques, halo turquoise peu profond, étirement aval, projection horizontale anti-clipping sur le plan d'eau et IGN `240–306 m`, `+0` draw call sur les batches). En vol rasant (`alt ≤ 7.8 u`), [src/graphics/waterVfx.js](../../src/graphics/waterVfx.js) pilote un double ruban de sillage en V Arwing (`1` draw call), un batch instancié unifié `enemyWakeInst` (`24` slots, `1` draw call, `0` au repos) projeté strictement à l'horizontale sur le plan d'eau (zéro clipping au roulis) pour tous les ennemis de surface (`skimmer`, `crawler`, `piranha`) et rasants aériens (`alt ≤ 6.5 u`), et un pool instancié d'embruns volumétriques (`96` billboards caméra, `1` draw call, `0` au repos, en stationnaire Boss Phase 2 ou sur berge S3) calés sur la position 3D réelle des saumons d'aile (roulis/dégâts pris en compte, figés en Mode Photo) et proportionnels en largeur, hauteur et longueur à la vitesse longitudinale (`computeWakeSpeedProfile` : Frein `34` < Croisière `72` < Turbo Boost `126 u/s`, nul sous `4 u/s`). Enfin, les impacts eau (débris ennemis/Arwing, ennemis rasants/surface, crash joueur, naufrage `IronBastionBoss` S1, pales diagonales & nacelle basse en combat + plongeon fluvial `CanyonGoliathBoss` S2, émergence sous-marine + brassage de combat + effondrement articulé multi-anneaux `Mecha-Boa` S3 via `stepBoaDeathCollapse`) transitent via `SIM_EVENT.VFX_WATER_SPLASH` / `AUDIO_WATER_SPLASH` (`+0` drift replay) vers un pool instancié de `24` gerbes multi-nappes + anneaux d'écume cellulaire coaxiaux (`2` draw calls max en éruption, `0` au repos) dont l'empreinte largeur et la hauteur d'éruption sont calibrées 1:1 sur le rayon réel `sqrt(objHx * objHz)` et la vitesse de chute (`computeSplashProfile`), vérifiables en direct dans le mode debug physique `F4` ([waterFootprintDebug.js](../../src/graphics/waterFootprintDebug.js)).

## 5. Décors 360°, Instancing Multi-Biomes & Anti-Popping Horizon

- **Background 360° double couche** ([src/graphics/backdrop.js](../../src/graphics/backdrop.js), [src/graphics/environment.js](../../src/graphics/environment.js)) :
  1. **Atlas panoramique procédural `1024×384` RGBA8 (`uHorizonTex`)** : 3 bandes empilées (Archipel Offshore S1, Red Canyon S2, Tepuis Amazonie S3) échantillonnées directement dans `skyMat` (`+0` draw call) avec fondu atmosphérique seamless et support du crossfade de biome.
  2. **Anneaux Vista 3D statiques (`r = 374 m`, `+1` draw call par biome actif)** : silhouettes organiques crantées vertex-colored positionnées au-delà de `CORRIDOR_MIN_Z = -310 m`, suivant `plateauY` en S3, couplées à un `oceanMesh` recentré (`920×920 @ z = -60`) pour couvrir 360° même en Mode Photo.
- **Instancing complet S1 / S2 / S3** ([src/entities/sceneryLod.js](../../src/entities/sceneryLod.js)) : tous les décors répétés (`seastack`, `canyoncliff`, `butte`, `boulder`, `junglebank`, `carbet`, `raft`, `islet`, `snag`) sont rendus via `InstancedMesh` en géométrie texturée complète sur la fenêtre étendue Phase 1 (`-314 m..+30 m`), avec clones d'approche horizon pour les héros (`oilrig`, `bastion`, `bridge`, `junglearch`) et respect strict du culling d'arène Boss en Phase 2.
- **Anti-popping silhouette par dither distance (`IGN 240–306 m`)** : `applyHorizonDissolve` ([src/graphics/materials.js](../../src/graphics/materials.js)) injecte un fondu Interleaved Gradient Noise sur `#include <clipping_planes_fragment>` (early-out gratuit sous `240 m`, `100 %` discard au-delà de `306 m` avant écriture Z-buffer) sur **100 % des matériaux décors, 9 classes ennemies, G-Rings, 3 boss et la chute d'eau S3** (`createWaterfallMaterial` dans [src/entities/jungleScenery.js](../../src/entities/jungleScenery.js)), sans aucun draw call additionnel (`+0` call).
- **Horizon Spawn Ingress SSOT zéro-allocation** ([src/graphics/spawnIngress.js](../../src/graphics/spawnIngress.js)) : les 9 classes ennemies et les G-Rings émergent visuellement au-delà de la dissolution horizon (`z <= -285 m`) puis convergent vers leur pose physique exacte à l'entrée dans l'arène, sans modifier le déterminisme des hitboxes ni allouer par frame.
- **Approche Boss continue ancrée S1 / S2 / S3** ([src/core/bossApproach.js](../../src/core/bossApproach.js)) : sur les 3 secteurs (`hasAnchoredApproach(1|2|3)`), le boss (S1/S2) ou le décor d'arène falaise + cascade (`bossBackdrop` S3 à `z = -436 m`, 100 % dissous) avance `1:1` avec `worldScrollZ` durant `BOSS_APPROACH` (`3.0 s` @ `72 u/s` = `216 m`), puis décélère sans coupure via une courbe Hermite C¹ durant `BOSS_REVEAL` (`2.0 s`, `72 → 0 u/s` = `72 m`, total `288 m`), avec interpolation sub-frame `alpha` dans [GraphicEngine.js](../../src/graphics/GraphicEngine.js). En S3, le Mecha-Boa reste immergé puis surgit du lagon devant la cascade pendant le freinage. Inspectable en boucle via `task play:reveal LEVEL=1|2|3` ([src/ui/revealInspector.js](../../src/ui/revealInspector.js), coût zéro hors `?reveal=`).
