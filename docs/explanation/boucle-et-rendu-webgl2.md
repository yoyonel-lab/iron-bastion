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
- **Hiérarchie Arwing à 3 étages** ([src/entities/ArwingRig.js](../../src/entities/ArwingRig.js)) : `shipRoot` (translation + réticules `Z = -30` / `-65` indépendants du tonneau), `attitudePivot` (tangage, lacet, inclinaison ailes `BANK_TILT_ANGLE = 1.42 rad`, respiration `0.55 Hz`, vortex motion-blur `rollVortex`), `rollSpinPivot` (tonneau `360°` en `0.42 s` + tableau **RCS 6-DOF à 10 tuyères** fusionnées en `1` mesh unique `rcsThrusters` : `0` draw call au repos, `+1` actif, piloté par couple réel `kin.bankAcc`, `kin.shipAccX/Y`, `kin.speedAcc` et profil d'amorce/freinage du Barrel Roll).

## 4. Pourquoi fusionner `AgX + CinematicLensPass`

```mermaid
flowchart LR
  SCENE["1. RenderPass<br/>Scène 3D -> hdrRenderTarget (RGBA16F)<br/>DRS sub-viewport (msaa=0, scissorTest=false)"] --> SPLIT{"resolveBloomMode()<br/>3 niveaux"}
  SPLIT -- "unreal (Desktop / ULTRA)" --> BLOOM["2a. UnrealBloomPass<br/>11 RTs · 5 mips H/V · seuil 1.08"]
  SPLIT -- "kawase (Mobile HIGH/PERF)" --> KAWASE["2b. KawaseBloomPass<br/>2 RTs (1/4 + 1/8) · 3 passes ARM Dual-Kawase"]
  SPLIT -- "fast (MOBILE/BAL bloomDiv>=8)" --> LENS["3. CinematicLensPass (Fused)<br/>FXAA 3.11 HDR-Safe + CA/Warp + tBloom / FastBloom<br/>+ SunFlare + AgX + sRGB + Grading + Vignette + Grain"]
  BLOOM --> LENS
  KAWASE --> LENS
  LENS --> SCREEN["Default Framebuffer (Screen)"]
```

- **Élimination d'un blit plein écran `RGBA16F`, Bloom 3 niveaux (`KawaseBloomPass`) & FXAA 3.11 zéro-passe** : fusionner `evalFxaaOffset` (FXAA 3.11 Quality `PS=5` à luma perceptuelle HDR-safe `sqrt(lin / (1 + lin))`), `tBloom * uKawaseBloomStr`, `applyAgXToneMap` et `sRGBTransferOETF` dans `CinematicLensShader` ([src/graphics/postfx.js](../../src/graphics/postfx.js)) supprime `OutputPass` et toute pré-passe AA/composite dédiée. Sur mobile `HIGH`/`PERFORMANCE`, **`KawaseBloomPass`** ([src/graphics/kawaseBloom.js](../../src/graphics/kawaseBloom.js)) remplace les `11` RTs / `13` passes d'`UnrealBloomPass` par **`2` RTs** (`1/4` + `1/8`, `~285 Ko`) et **`3` passes** Dual-Kawase (down1 5-tap DRS-clamped → down2 5-tap → up 8-tap tent additif sur `mip1`), restaurant un halo laser/réacteur doux iso-`UnrealBloom` à `-82 %` de RTs. Les passes inactives sont disposées paresseusement (`syncBloomMode`), et le **DRS zéro-réallocation** (`setDynamicScale`, `scissorTest = false` pour le fast-clear Mali TBDR sur `msaa = 0` ; resize RT sous hystérésis sur `msaa > 0` `ULTRA`) supprime les gels de réallocation (`67.9 ms → 0 ms`, voir [ADR-0006](../adr/0006-zero-realloc-drs-kawase-bloom-honest-1pct.md)). En complément, un **Specular AA screen-space (`dFdx/dFdy`)** filtre la variance des normales perturbées PBR et de l'océan GGX ([anti-aliasing-fxaa-specular.md](./anti-aliasing-fxaa-specular.md), [ADR-0005](../adr/0005-fused-perceptual-fxaa-specular-aa.md)). Le même 3-tap R/G/B existant absorbe sans FBO ni texture fetch additionnel (`+0` call) la **réfraction/diffraction chromatique du Barrel Roll** (`uRollWarp`, `uRollWarpMeta`) ainsi que les **2 cônes directionnels de souffle d'air RCS** (`uRcsJet0`, `uRcsJet1`, `uRcsDir`, projetés depuis les 2 tuyères 3D les plus actives, `0` ALU au repos).
- **Soleil HDR Régulé, Ciel & Nuages Panoramiques 2.5D (`sky-dome-360-v3` GLSL3) & Lens Flare par Occlusion WebGL2** : disque solaire analytique dans `skyMat` ([environment.js](../../src/graphics/environment.js)) avec assombrissement centre-bord spectral Eddington/Hestroffer-Magnan, AA angulaire `fwidth(alpha)`, Mie double-lobe Henyey-Greenstein sans `pow()` (`<= 0.96` hors cœur), **nuages panoramiques photographiques 2.5D double-couche seamless 360°** ([cloudSky.js](../../src/graphics/cloudSky.js), [cloudBudgets.js](../../src/core/cloudBudgets.js), échantillonnage `textureGrad` anti-couture `±π`, `+0` DC / `+0` RT, variantes `2048×512` full / `1024×256` lite mobile + ombres nuageuses analytiques sur l'océan), transmittance Beer-Lambert (`<= 3.40` HDR) et `uSunDiscScale = 0` / `uCloudMode = 0` durant le bake PMREM IBL (invariance IBL/GI `100 %`). Sur `HIGH`/`ULTRA` uniquement, un **pool réutilisable de `4` requêtes WebGL2** asynchrones `ANY_SAMPLES_PASSED_CONSERVATIVE` (quad permanent basculé via `mesh.visible` sans `scene.add/remove`, aligné `SUN_DIR * 520`, `+0` RT) module un streak anamorphique + 2 ghosts optiques (`evalSunLensFlare` avant AgX dans [postfx.js](../../src/graphics/postfx.js), coût `0` sur `MOBILE`/`BALANCED`/`PERFORMANCE`). Voir les audits R&D/AAA, captures et benchmarks : [Soleil HDR & Optique Atmosphérique (AAA)](./soleil-hdr-et-optique-atmospherique.md), [Ciel & Nuages Panoramiques 2.5D (360°)](./ciel-et-nuages-panoramiques-2-5d.md) et [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md).
- **Relief Mapping `6+1` économique** : `buildCotangentFrame` par dérivées écran `dFdx`/`dFdy` est évalué une seule fois sur `reliefBaseUv` puis partagé entre le raymarch `6+1` (`55 m – 145 m`, lecture `.a` via `textureLod(..., 0.0)` sur les textures `ORMH` sans artefact mipmap) et la normale perturbée ([src/graphics/materials.js](../../src/graphics/materials.js)).
- **Ambient Occlusion Hybride PBR 3 couches (L1 ORMH + L2 Vertex AO + L3 Contact AO)** : micro-surface compactée dans les textures `ORMH` ([aoTextures.js](../../src/graphics/aoTextures.js)), auto-occlusion géométrique bakée au boot par disques de Bunnell dans `aAoOcc` `Uint8` ([aoBaker.js](../../src/graphics/aoBaker.js)) et ombres de contact altitude instanciées (`1` draw call, `44` slots, [contactAo.js](../../src/graphics/contactAo.js), qui assure également l'ombre de proximité de l'Arwing MK-IV sans passe shadow map). Voir le guide dédié avec **cartes AO interactives, captures comparatives et benchmarks** : [Ambient Occlusion Hybride PBR (3 Couches)](./ambient-occlusion-pbr.md).
- **Global Illumination Précalculée Curviligne (`uGiSliceLut` + binaire `IBGI v2` bi-régime, `0 ms` bake runtime)** : chargement asynchrone zero-copy de `assets/gi/sectors.gi.bin` (`372.5 KiB`, 6 variantes `S1/S2/S3 × corridor/arena` × 1-Bounce/2-Bounce pré-bakées offline par BVH triangles réels via `task gi:bake`, [giBinary.js](../../src/graphics/giBinary.js), [giSystem.js](../../src/graphics/giSystem.js)), encodé en **Valve Ambient Cube (HL2)** et injecté dans `#include <aomap_fragment>` (`Data3DTexture` `5×4×198` + `uGiSliceLut` `258×1` `RGBA16F` = `32.95 KiB` VRAM, 4 fetches matériels ou Vertex GI 0-fetch fragment, `+0` DC, verrouillage de phase double-ancre `42 m` à `0.000 m`), complété par un **GI Inspector `F7`** 100 % lazy ([giInspector.js](../../src/graphics/giInspector.js), [giInspectorPanel.js](../../src/ui/giInspectorPanel.js)). Voir les deux guides dédiés : [GI : Calcul Ambient Cube & Stockage `IBGI v2`](./gi-ambient-cube-calcul-et-stockage.md) et [Placement des Sondes GI dans Ω](./placement-sondes-gi-omega.md).
- **Ombres Portées Statiques, Boss Low-Poly & Light Frustum Optimization** : bake canonique périodique `355 m` serré en X/Y en Phase 1 (`0` DC/frame en vol) et bake one-shot **2D OBB Rotating Calipers** en arène Phase 2 ([staticShadows.js](../../src/graphics/staticShadows.js), [shadowFrustumObb.js](../../src/core/shadowFrustumObb.js)), complétés par une passe Boss low-poly `1` DC (`projectBoxCornersLight` + span sphère englobante, [bossShadows.js](../../src/graphics/bossShadows.js)), **Depth Clamping** portable WebGL2, **FBO WebGL2 Depth-Only (`count: 0`) + HW 2×2 PCF `sampler2DShadow`**, filtrage Stratified Vogel/Poisson IGN adaptatif (`> 125 m → 1`-tap) et **Shadow Inspector `F6`** zéro-coût fermé ([shadowDebugger.js](../../src/graphics/shadowDebugger.js), [shadowLixelViz.js](../../src/graphics/shadowLixelViz.js)). Voir le guide complet : [Ombres Portées Statiques, Boss Low-Poly & Poisson Stratifié IGN](./static-shadows.md).
- **Hydrodynamique, Réflexions Planaires & Pénétration Eau (`ocean-ggx-v4-refl`, `waterReflections.js`, `waterPenetration.js`)** : surface multi-biomes Sobel/GGX à optique diélectrique terrestre (`IOR 1.333–1.34`, `F0 = 0.0204`, [environment.js](../../src/graphics/environment.js), [waterSurface.js](../../src/core/waterSurface.js)), réflexions planaires 1/4-res paresseuses sur proxies fusionnés (`det = +1` 6-DOF/Photo Orbit, [waterReflections.js](../../src/graphics/waterReflections.js)), pénétration d'objets sans FBO (`oceanMesh.renderOrder = 10` Early-Z + Stencil 1-bit `DEPTH24_STENCIL8` dynamique + `GreaterDepth` Beer-Lambert/caustiques + *Rooster-Tail* 82° + rides analytiques `uWaterRipples[4]`, [waterPenetration.js](../../src/graphics/waterPenetration.js)), colliers anti-clipping ([waterShaders.js](../../src/graphics/waterShaders.js)), sillages Arwing/ennemis & embruns/splashes instanciés zéro-GC ([waterVfx.js](../../src/graphics/waterVfx.js)), synthèse audio `playWaterSplash` et jauge physique `F4` ([waterFootprintDebug.js](../../src/graphics/waterFootprintDebug.js)). Voir le guide dédié : [Hydrodynamique : Eau, Sillages, Colliers & Éclaboussures](./hydrodynamique-eau-sillages-splashes.md).
- **Gouvernance GPU centralisée (`GpuResourceManager` + SSOT `gpuBudgets.js`)** : registre central ([gpuResourceManager.js](../../src/graphics/gpuResourceManager.js), [gpuBudgets.js](../../src/core/gpuBudgets.js)) des RenderTargets, scènes de passes, matériaux partagés (`waterfallMat`) et owners VRAM (`byOwner`), verrouillé en CI par `task audit:gpu` (`0` doublon GLSL via `gl.getShaderSource`, `0` shader custom non-clé, `maxPrograms <= 95`, `skyMat` en `RawShaderMaterial`, `0` leak `F6`). Sur `MOBILE`, l'IBL est bakée via `CubeCamera` `64×64` (`pmremGen.fromCubemap`), réduisant la VRAM réelle de `19.03 → 12.72 MB` (`-33.2 %`). En Secteur 3, les palmes 12 tris étanches divisent les triangles par 2 (`118.6k → 58.8k`), la cascade fusionne chutes/écumes + brume Fresnel douce instanciée (`-10`/`-5` DC) et l'épine du Mecha-Boa passe en `4 InstancedMesh` (`-64` DC).

## 5. Décors 360°, Instancing Multi-Biomes & Anti-Popping Horizon

- **Background 360° double couche** ([src/graphics/backdrop.js](../../src/graphics/backdrop.js), [src/graphics/environment.js](../../src/graphics/environment.js)) :
  1. **Atlas panoramique procédural `1024×384` RGBA8 (`uHorizonTex`)** : 3 bandes empilées (Archipel Offshore S1, Red Canyon S2, Tepuis Amazonie S3) échantillonnées directement dans `skyMat` (`+0` draw call) avec fondu atmosphérique seamless et support du crossfade de biome.
  2. **Anneaux Vista 3D statiques (`r = 374 m`, `+1` draw call par biome actif)** : silhouettes organiques crantées vertex-colored positionnées au-delà de `CORRIDOR_MIN_Z = -310 m`, suivant `plateauY` en S3, couplées à un `oceanMesh` recentré (`920×920 @ z = -60`) pour couvrir 360° même en Mode Photo.
- **Instancing complet S1 / S2 / S3** ([src/entities/sceneryLod.js](../../src/entities/sceneryLod.js)) : tous les décors répétés (`seastack`, `canyoncliff`, `butte`, `boulder`, `junglebank`, `carbet`, `raft`, `islet`, `snag`) sont rendus via `InstancedMesh` en géométrie texturée complète sur la fenêtre étendue Phase 1 (`-314 m..+30 m`), avec clones d'approche horizon pour les héros (`oilrig`, `bastion`, `bridge`, `junglearch`) et respect strict du culling d'arène Boss en Phase 2.
- **Anti-popping silhouette par dither distance (`IGN 240–306 m`)** : `applyHorizonDissolve` ([src/graphics/materials.js](../../src/graphics/materials.js)) injecte un fondu Interleaved Gradient Noise sur `#include <clipping_planes_fragment>` (early-out gratuit sous `240 m`, `100 %` discard au-delà de `306 m` avant écriture Z-buffer) sur **100 % des matériaux décors, 9 classes ennemies, G-Rings, 3 boss et la chute d'eau S3** (`createWaterfallMaterial` dans [src/entities/jungleScenery.js](../../src/entities/jungleScenery.js)), sans aucun draw call additionnel (`+0` call).
- **Horizon Spawn Ingress SSOT zéro-allocation** ([src/graphics/spawnIngress.js](../../src/graphics/spawnIngress.js)) : les 9 classes ennemies et les G-Rings émergent visuellement au-delà de la dissolution horizon (`z <= -285 m`) puis convergent vers leur pose physique exacte à l'entrée dans l'arène, sans modifier le déterminisme des hitboxes ni allouer par frame.
- **G-Rings PBR, Proximité Réactive & Infusion Électrique Conforme** ([src/entities/scenery.js](../../src/entities/scenery.js), [src/graphics/ringCollectVfx.js](../../src/graphics/ringCollectVfx.js), [src/entities/ArwingRig.js](../../src/entities/ArwingRig.js)) : chaque G-Ring combine un tore métallique PBR (`Or 24K` `roughness 0.16 / metalness 0.94` ou `Titane-Cyan`), un cœur HDR pulsant (`g-ring-core-*-v2`) et une membrane de champ magnétique radial additif (`g-ring-field-*-v2`) dont l'énergie et la vitesse restent calmes à distance puis montent proportionnellement à l'approche et à l'alignement du vaisseau (`uProximity`, `72 m → 8 m`). À la collecte (`SIM_EVENT.VFX_RING_COLLECT`), un pool pré-alloué de `3` slots déclenche un **flash Bloom HDR (`0 → 0.28 s`)**, puis **3 boucles magnétiques** qui poursuivent `arwing.shipRoot.position` et se contractent (`1.32× → 0.36×` sur `0.78 s`), activant une **coque électrique/magnétique conforme au modèle Arwing** (`arwing-energy-shell-v1`, `+0` DC au repos, `+1` DC pendant l'infusion, teinte Or / Cyan / Émeraude réparation, respectant `uPartHealth[7]`).
- **Approche Boss continue ancrée S1 / S2 / S3** ([src/core/bossApproach.js](../../src/core/bossApproach.js)) : sur les 3 secteurs (`hasAnchoredApproach(1|2|3)`), le boss (S1/S2) ou le décor d'arène falaise + cascade (`bossBackdrop` S3 à `z = -436 m`, 100 % dissous) avance `1:1` avec `worldScrollZ` durant `BOSS_APPROACH` (`3.0 s` @ `72 u/s` = `216 m`), puis décélère sans coupure via une courbe Hermite C¹ durant `BOSS_REVEAL` (`2.0 s`, `72 → 0 u/s` = `72 m`, total `288 m`), avec interpolation sub-frame `alpha` dans [GraphicEngine.js](../../src/graphics/GraphicEngine.js). En S3, le Mecha-Boa reste immergé puis surgit du lagon devant la cascade pendant le freinage. Inspectable en boucle via `task play:reveal LEVEL=1|2|3` ([src/ui/revealInspector.js](../../src/ui/revealInspector.js), coût zéro hors `?reveal=`).


## 6. Instrumentation Three.js : GGX PBR, PMREM IBL & chaîne `onBeforeCompile`

Iron Bastion ne réécrit pas un moteur de shading PBR complet en `ShaderMaterial` brut : il **instrumente le `MeshStandardMaterial` natif de Three.js (`0.187.0`)** par chaînage explicite de `onBeforeCompile` (`prevCompile.call(material, shader, renderer)`) et clés de cache déterministes (`customProgramCacheKey`), verrouillés à **`0` doublon GLSL** par `task audit:gpu`.

```mermaid
flowchart LR
  SKY["skyMat 360° (uSunDiscScale = 0)<br/>src/graphics/environment.js"] -->|"PMREMGenerator (boot 1×)"| PMREM["scene.environment (PMREM IBL)<br/>Desktop 256² (~6 MB) · MOBILE 64² (~0.38 MB)"]
  PMREM -->|"indirectSpecular + base diffuse"| PBR["MeshStandardMaterial (GGX Cook-Torrance)<br/>ORMH + normales + Specular AA · src/graphics/materials.js"]
  GI["IBGI v2 (32 KiB / secteur)<br/>Rebonds locaux couloir/arène"] -->|"aomap_fragment (indirectDiffuse)"| PBR
  SH["Ombres statiques 355m + Boss 1-DC"] -->|"aomap_fragment (directDiffuse/Spec)"| PBR
  PBR --> OUT["RenderPass HDR (RGBA16F) -> Kawase/Unreal -> Fused FXAA + AgX"]
```

### Ce que Three.js fournit vs ce que nos hooks GLSL injectent

| Étape / Ancre GLSL Three.js | Module & fonction | Injection concrète | Rôle & budget |
| :--- | :--- | :--- | :--- |
| **Natif Three.js** (`MeshStandardMaterial`) | [materials.js](../../src/graphics/materials.js) | BRDF micro-facettes **Cook-Torrance / GGX** alimentée par nos textures procédurales `ORMH` (Occlusion, Roughness, Metalness, Height) + normales | Cohérence physique métal/diélectrique sur Arwing, 3 boss, 9 ennemis et décors |
| **`PMREMGenerator` → `scene.environment`** | [environment.js](../../src/graphics/environment.js) | Pré-filtrage unique au boot de `skyMat` (`uSunDiscScale = 0`, 0 ringing) : `fromScene(256²)` desktop vs `CubeCamera(64²) + fromCubemap` sur `MOBILE` | Reflets ciel/horizon par rugosité (`indirectSpecular`, `-33.2 %` VRAM boot mobile) |
| `#include <clipping_planes_fragment>` | `applyHorizonDissolve` ([materials.js](../../src/graphics/materials.js)) | Dither *Interleaved Gradient Noise* (`240–306 m`) avant écriture Z et calculs PBR | Zéro popping horizon, early-out gratuit sous `240 m`, `+0` draw call |
| `#include <map_fragment>` / `<roughnessmap_fragment>` / `<normal_fragment_maps>` | `applyReliefMapping` + Specular AA ([materials.js](../../src/graphics/materials.js)) | Cotangent frame unique `dFdx/dFdy` + raymarch `6+1` sur `ORMH.a` (`textureLod(..., 0.0)`) + **Specular AA Kaplanyan/Toksvig** sur variance de normales (`dFdx`/`dFdy`) | Micro-relief PBR sur desktop (`pomMode: 0` sur `MOBILE`) & suppression du scintillement spéculaire |
| `#include <metalnessmap_fragment>` | `applyAmbientOcclusion` ([materials.js](../../src/graphics/materials.js)) | Bande mouillée capillaire `5a` (`uWaterlineParams`) assombrissant l'albédo et abaissant `roughnessFactor` | Transition organique piles/berges ↔ surface d'eau |
| `#include <aomap_fragment>` | `applyAmbientOcclusion` ([materials.js](../../src/graphics/materials.js)) | 1) Ombres statiques/boss sur `directDiffuse/Specular` · 2) **Mix `IBGI v2`** sur `indirectDiffuse` (préserve `indirectSpecular` PMREM) · 3) AO L1 `ORMH.r` × L2 `vVertAo` `Uint8` + micro-shadowing (`0.34`) + `computeSpecularOcclusion` | Point de convergence unique : IBL ciel (lointain) + GI couloir (local) + ombres + AO 3 couches |
| `#include <opaque_fragment>` | `applyAmbientOcclusion` + [enemyDebris.js](../../src/entities/enemyDebris.js) | Overrides debug (`?aoDebug=1`, `?shadowDebug=1`, `?giDebug=1`, `?aaDebug=spec`) + masquage GPU `aPartId/uPartMask`, flash arcade & fissures critiques (`enemy-part-dmg-v3`) | `0` draw call supplémentaire sur cible intacte, partage exact du programme compilé |
| **Spécialisation Eau (`ocean-ggx-v4-refl`)** | [environment.js](../../src/graphics/environment.js) | `MeshStandardMaterial` étendu (`#include <normal_fragment_maps>` + `<dithering_fragment>`) : normales Sobel + **Specular AA sur `a2` GGX**, lobe GGX solaire explicite (`a2 / (π·denom² + 1e-5)`), Fresnel eau (`IOR 1.333`, `F0 = 0.0204`), réflexions planaires & colliers d'écume | Scintillement solaire GGX filtré à l'horizon & masqué par les ombres statiques sur S1/S2/S3 |

> [!TIP]
> **Règle d'or de chaînage** : chaque helper (`applyReliefMapping`, `applyAmbientOcclusion`, `applyHorizonDissolve`, `attachEnemyDamageShader`) capture `prevCompile` avant d'assigner `material.onBeforeCompile` et expose un `customProgramCacheKey` déterministe. `task audit:gpu` inspecte `gl.getShaderSource` en WebGL2 réel et échoue dès qu'un programme GLSL est dupliqué (`maxDuplicatePrograms: 0`).

---

## 7. Reflets Dynamiques 360° Arwing (`shipReflections.js` · [ADR-0015](../adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps.md))

Exécuté immédiatement après `waterReflections.update()` dans `src/app/loop.js`, `createShipReflectionSystem()` capture en temps réel le **ciel biome**, l'**eau sous la coque**, les **décors**, les **3 boss** et jusqu'à **32 ennemis** centrés sur `arwing.rollSpinPivot` :

- **Zéro duplication de scène** : appelle `waterReflections.prepareExternalProxyScene()` qui partage `reflectionScene` (sans re-synchroniser les matrices si la passe planaire eau a déjà tourné sur la même frame), masque `arwingMesh` (zéro auto-occlusion) et active le plan d'eau `shipReflWaterFloor` (`2` tris, attribut `position` seul, conforme `GPU_PASS_CONTRACTS.waterRefl`) uniquement le temps du rendu cubemap.
- **Time-slicing + mipmaps matériels WebGL2 (`0` `PMREMGenerator` runtime)** :
  - Capture complète `6` faces uniquement au boot, changement de secteur/preset ou à l'entrée en Photo Orbit (`0` passe ensuite tant que `simFrozen`).
  - En vol : **1 face par pas** (`nextFace = 0..5`), avec `mipmapsAutoUpdate = (face === 5)` → **1 seul `gl.generateMipmap(GL_TEXTURE_CUBE_MAP)` matériel** par cycle.
  - Après initialisation GPU (`setupRenderTarget`), la texture est balisée `isPMREMTexture = true` + descripteurs `mipmaps` (`buildCubeMipDescriptors(size)`), ce qui permet au shader standard Three.js `0.187.0` (`ENVMAP_TYPE_PMREM`) d'échantillonner `textureLod(envMap, reflectVec, roughnessToMip(roughness))` directement sans déclencher l'allocation `8.4 Mo` de `PMREMGenerator` (`56 Ko` en `32 px` Eco sur `MOBILE`, `352 Ko` en `64 px` HalfFloat sur `HIGH`, `1.4 Mo` en `128 px` sur `ULTRA`).
- **Vues Debug dédiées (`0` coût au repos — détail complet dans [Reflets 360° Arwing & Vues Debug](./reflexions-vaisseau-360.md))** : `?shipReflDebug=1` isole les reflets en **chrome miroir pur** sur les `11` matériaux PBR ; `?shipReflDebug=2` ajoute l'overlay HUD lazy `1` DC affichant la **croix dépliée 4×3 des 6 faces brutes** ; `?shipReflDebug=3` (défaut `task play:ship-reflections`) ajoute un **cube 3D englobant (`7.4 m`, `BackSide` semi-transparent + arêtes codées RGB `±X/±Y/±Z`)** centré sur l'Arwing dans le monde 3D.
- **Reflets analytiques d'explosions sur coque & verrière (`0` FBO / `0` VRAM)** : `SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` (`pyroVfx.js`, portée `<= 48 m`, 3 palettes pyro) injecté dans les `10` matériaux PBR coque (0 varying ajouté) et `glassMat` via `evalShipExploPbrLight()` (Fresnel Schlick + lobe spéculaire piloté par `roughness` + early-out au repos).
- **Optimisations boucle & rendu P2 (`R4b`, `R7`, `R8`, `R10a`, `R12`)** :
  - **`R4b` — Buckets DRS MSAA (`DRS_MSAA_SCALE_BUCKETS = [65, 80, 100, 125]`)** : quantifie l'échelle DRS lorsque le MSAA matériel HDR est actif ([gpuBudgets.js](../../src/core/gpuBudgets.js), [postfx.js](../../src/graphics/postfx.js)) afin d'éviter une réallocation complète du `hdrRenderTarget` + bloom à chaque palier de `5 %`.
  - **`R7` — SpeedLines 100 % vertex shader (`speed-lines-gpu-v1`)** : attributs statiques (`position`, `aStreakMeta`) + 4 uniforms (`uScrollPhase`, `uStreakLenScale`, `uYOff`, `uOpacity`) dans [scenery.js](../../src/entities/scenery.js) & [GraphicEngine.js](../../src/graphics/GraphicEngine.js) (`0` réécriture CPU / `0` `bufferSubData` par frame, `+0` programme shader net).
  - **`R8` — Sync matrices Arwing & caméra unique par frame** : `syncRenderMatrices()` dans [loop.js](../../src/app/loop.js) estampille `arwing.shipRoot` et `activeCamera` (`_matrixFrameId`) une seule fois après `applyInterpolatedTransforms()`, supprimant jusqu'à `4×` traversées redondantes du rig Arwing avant `RenderPass` (`waterPenetration.js`, `waterReflections.js`, `shipReflections.js`, `GraphicEngine.js`).
  - **`R10a` — Textures procédurales `128²` mobile compact** : `resolveProceduralTextureSize()` (`GPU_TEXTURE_SIZE_TIERS` dans [gpuBudgets.js](../../src/core/gpuBudgets.js)) applique `128²` sur `MOBILE` ainsi que `PERFORMANCE`/`BALANCED` sur `TBDR_MOBILE` / pointeur tactile (`-75 %` VRAM/bande passante maps), tout en conservant `256²` sur `HIGH`/`ULTRA`/Desktop.
  - **`R12` — Cap FPS thermique opt-in (`fpsCap`: `0 | 60 | 90 | 120`)** : réglage `F3 → GRAPHICS` ([settings.js](../../src/core/settings.js), [loop.js](../../src/app/loop.js)) sautant uniquement `renderFrame()` entre deux cibles temporelles (`FPS_CAP_EPSILON_MS = 1.5 ms`) tout en laissant la simulation `60 Hz` déterministe intacte et en bornant le plancher DRS (`dynamicResScaler.js`) à `min(fpsFloor, fpsCap)`.

---

## 8. Sonde d'audit appels GL (`?glAudit=1`), Décision `N2` UBO & Résilience `webglcontextrestored`

### Sonde WebGL2 zéro-coût prod ([glAudit.js](../../src/graphics/glAudit.js) · `task audit:gl-calls`)

- **Isolation stricte** : inactive par défaut (`?glAudit=1` absent → `null`, zéro wrapper sur `gl`, zéro surcharge runtime). Lorsqu'elle est active, elle encapsule uniquement l'instance `gl` principale dans [GraphicEngine.js](../../src/graphics/GraphicEngine.js) (jamais `WebGL2RenderingContext.prototype`) via compteurs scalaires et anneaux circulaires pré-alloués de `60` frames (`Uint32Array` / `Float64Array`, zéro allocation par frame), puis restaure exactement les descripteurs initiaux dans `dispose()`.
- **Mesures empiriques headless Chromium Vulkan** (Mesa Intel Iris Xe RPL-U, `HIGH` `1920×1080` DPR `1` et `MOBILE` `904×407` DPR `3` → interne `588×265`, 60 frames stabilisées/stage via [audit_gl_calls.mjs](../../scripts/audit_gl_calls.mjs)) :

| Preset & Viewport | Stage | `useProgram` | `bindTexture` | `bindVAO` | `uniform*` (mat / scal) | `draw*` | `subAvg` (ms) | `uniform` CPU micro / ABBA (ms) | Part CPU submit |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **HIGH** (`1920×1080`) | `1_sector1_corridor` | 47 | 99 | 61 | 367 (`164` / `203`) | 69 | 3.85 | 0.0190 / — | 0.49 % |
| **HIGH** (`1920×1080`) | `2_boss1_iron_bastion` | 35 | 80 | 54 | 289 (`152` / `137`) | 64 | 2.53 | 0.0157 / — | 0.62 % |
| **HIGH** (`1920×1080`) | `3_sector2_canyon` | 45 | 103 | 63 | 394 (`177` / `217`) | 71 | 3.66 | 0.0205 / — | 0.56 % |
| **HIGH** (`1920×1080`) | `4_boss2_goliath` | 36 | 86 | 56 | 327 (`167` / `160`) | 73 | 2.88 | 0.0176 / — | 0.61 % |
| **HIGH** (`1920×1080`) | `5_sector3_amazon` | 59 | 170 | 117 | 622 (`246` / `376`) | 129 | 4.80 | 0.0313 / — | 0.65 % |
| **HIGH** (`1920×1080`) | `6_boss3_mecha_boa` | 50 | 106 | 82 | 443 (`202` / `241`) | 96 | 3.11 | 0.0231 / — | 0.74 % |
| **MOBILE** (`904×407`→`588×265`) | `1_sector1_corridor` | 42 | 90 | 57 | 360 (`158` / `202`) | 64 | 2.64 | 0.0126 / 0.0222 | 0.48 % / 0.84 % |
| **MOBILE** (`904×407`→`588×265`) | `2_boss1_iron_bastion` | 31 | 74 | 51 | 282 (`145` / `137`) | 59 | 2.87 | 0.0102 / — | 0.36 % |
| **MOBILE** (`904×407`→`588×265`) | `3_sector2_canyon` | 41 | 94 | 59 | 391 (`174` / `217`) | 67 | 3.15 | 0.0138 / — | 0.44 % |
| **MOBILE** (`904×407`→`588×265`) | `4_boss2_goliath` | 32 | 79 | 52 | 323 (`164` / `160`) | 69 | 2.25 | 0.0117 / — | 0.52 % |
| **MOBILE** (`904×407`→`588×265`) | `5_sector3_amazon` | 55 | 144 | 113 | 610 (`242` / `367`) | 124 | 3.87 | 0.0211 / 0.0400 | 0.55 % / 1.03 % |
| **MOBILE** (`904×407`→`588×265`) | `6_boss3_mecha_boa` | 46 | 93 | 78 | 433 (`199` / `234`) | 92 | 3.51 | 0.0153 / — | 0.44 % |

### Verdict Gate `N2` (UBO) : **`NO-GO`** (`maxAbba = 1.03 %`, `maxMicro = 0.74 % < 2.0 %`)

| Option | Ce qu'on achète (gains mesurés) | Ce qu'on cède (coût / limites) | Décision |
| :--- | :--- | :--- | :--- |
| **Statu quo (`gl.uniform*` Three.js + `InstancedMesh`)** | `282–622` appels/frame (`0.010–0.040 ms`, `0.36–1.03 %` du CPU submit), zéro bifurcation GLSL, compatibilité `onBeforeCompile` + cache shaders `0` doublon | ~40–80 appels d'uniforms globaux/frame restent soumis par programme actif | **Retenu (`NO-GO` UBO)** |
| **Migration UBO (`N2`)** | Mutualisation d'environ `40–80` uniforms globaux/frame (`~0.005–0.010 ms` théoriques, `< 0.3 %` CPU submit) ; les `145–246` `uniformMatrix*` par objet restent soumis en `MeshStandardMaterial` | Réécriture de blocs GLSL3 `layout(std140)`, gestion manuelle des offsets/alignements 16 octets, divergence Three.js `0.187.0` et risque de régression sur `task audit:gpu` | Rejeté sous le seuil `2 %` |

### Durcissement `webglcontextlost` / `webglcontextrestored` (handles GL bruts)

- **[postfx.js](../../src/graphics/postfx.js)** : écoute `webglcontextlost` / `webglcontextrestored` sur `renderer.domElement`, purge les files `WebGLQuery` (`sunProbe` et `pendingGpuQueries`) **sans** appeler `gl.deleteQuery()` sur contexte perdu, ré-acquiert `EXT_disjoint_timer_query_webgl2` à la restauration et nettoie les listeners dans `dispose()`.
- **[shadowLixelViz.js](../../src/graphics/shadowLixelViz.js)** : invalide le `WebGLSampler` mis en cache (`sampler = null`, `boundGl = null`) sur `webglcontextlost`/`webglcontextrestored` de `gl.canvas` + garde défensive `gl.isContextLost?.()` pour recréation paresseuse au prochain rendu F6.
- **[shipPreview.js](../../src/graphics/shipPreview.js) & [controlsTestStage.js](../../src/graphics/controlsTestStage.js)** : interceptent `webglcontextlost` (`preventDefault()` + arrêt rAF), restaurent le rendu et relancent rAF sur `webglcontextrestored` si actif, avec `removeEventListener` complet dans `dispose()`.
