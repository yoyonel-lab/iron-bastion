# Prompt

```sh
agy --conversation=4679d494-8848-45a8-b830-75b1812882b9
```

```md
Build a complete, self-contained 3D rail-shooter game inspired by Star Fox ("Iron Bastion" mission) in a single HTML file using Three.js (v0.170.0 via ES Module importmap with EffectComposer, RenderPass, UnrealBloomPass, OutputPass, ShaderPass, and OrbitControls) and procedural Web Audio API sound synthesis (zero external assets).

### 1. UNCAPPED HIGH-REFRESH RENDERING (120Hz/144Hz/240Hz+) + FIXED 60Hz PHYSICS & LIVE FPS HUD
- Strict Decoupled Game Loop ("Fix Your Timestep" Accumulator Pattern):
  - NEVER cap or throttle `requestAnimationFrame` — let rendering run freely at the monitor's native refresh rate (60Hz, 120Hz, 144Hz, 240Hz+).
  - Run all gameplay simulation, ship kinematics, camera springs, AI, wave timers, and collisions inside a deterministic fixed-timestep loop at `FIXED_DT = 1 / 60` (`accumulator += Math.min(frameDelta, 0.1); while (accumulator >= FIXED_DT) { savePrevState(); stepPhysics(FIXED_DT); accumulator -= FIXED_DT; }`).
  - Render-Frame State Interpolation: Store `prevPos`/`currPos` and `prevQuat`/`currQuat` for the player rig, gameplay camera, enemies, projectiles, and scrolling props; interpolate visual transforms using `alpha = accumulator / FIXED_DT` (`lerpVectors` / `slerpQuaternions`) before `composer.render()` for butter-smooth high-Hz motion.
- Live Performance Telemetry in HUD:
  - Display a real-time badge in the top-right HUD showing smoothed **`FPS` (e.g., `144 FPS`), frame time (`6.9 ms`), and sim rate (`SIM 60Hz` or `PAUSED // PHOTO`)**, updated every `250ms` with `tabular-nums`.

### 2. ROCK-SOLID STAR FOX 64 FLIGHT & CAMERA KINEMATICS (CRITICAL — ZERO ERRATIC MOTION)
- Critically Damped Springs ONLY (`zeta = 1.0`, Zero Bounce / Zero Overshoot):
  - Implement a reusable exact critically-damped spring helper `stepCriticallyDampedSpring(val, vel, target, omega, dt)` (`expTerm = Math.exp(-omega * dt)`). Strictly FORBID under-damped oscillatory springs (`zeta < 1`), high-frequency altitude jitter/buffet, or `Math.random()` camera shake!
- Fractional Corridor Camera Framing & Stable Horizon Anchor:
  - Do NOT track 100% of the ship's X/Y position! Frame the corridor so the world stays calm and readable while the Arwing sweeps gracefully across the screen:
    - `camTargetX = shipRoot.x * 0.42`
    - `camTargetY = 3.1 + (shipRoot.y - 6.5) * 0.36`
    - `camTargetZ = 10.8 + boostOffsetZ` (`+1.1` on Boost, `-0.9` on Brake), driven with `omega = 7.0`.
  - Anchor `lookAt` far down the flight corridor (`lookTarget.set(shipRoot.x * 0.20, 3.3 + (shipRoot.y - 6.5) * 0.18, -52.0)` smoothed at `omega = 8.5`) — NEVER aim the camera directly at the ship's pitching nose!
  - Horizon Stability: Cap sympathetic camera roll to a tiny, barely perceptible `<= 2.5°` (`0.044 rad` max, `omega = 6.0`). Use smooth low-frequency Perlin trauma decay ONLY on heavy explosions (`max ±1.8°` rotational kick). Smoothly adjust lens focal length (`35mm` cruise, `29mm` Boost, `42mm` Brake at `omega = 5.5`).
- 3-Tier Hierarchical Ship Rig (Decoupled Reticles & Barrel Roll):
  1. `shipRoot` (World Position & Stabilized Aim): Moves smoothly in `X in [-18, 18]`, `Y in [2.6, 14.5]` at `Z = 0` (`omega = 9.5` velocity response) with a **soft `2.5m` cubic deceleration cushion** near corridor borders so the ship glides into edges instead of hitting invisible walls abruptly. Project both 3D reticles (`Z = -30` green square, `Z = -65` orange lead square) from `shipRoot` + smoothed aim angles (`±15°` yaw, `±12°` pitch) so reticles NEVER spin or whip around during Barrel Rolls!
  2. `attitudePivot` (Aerodynamic Banking & Control Surfaces): Smoothly pitches (`max ±16°`), yaws (`max ±14°`), and banks gracefully into horizontal velocity (`bankAngle = clamp(-velX * 0.032, -0.68, 0.68)`, `omega = 10.0`), plus a subtle calm idle breathing sway (`0.55 Hz`, `0.04m` amplitude). Proportionally deflect articulated wing ailerons and dorsal rudders based on angular velocity, and flare engine plume length/glow smoothly with thrust.
  3. `rollSpinPivot` (Isolated Barrel Roll): Child of `attitudePivot` holding the Arwing mesh; rotates `360°` (`±2 * Math.PI`) around local `Z` over `0.42s` using a smooth `easeInOutCubic` curve with a lateral dodge impulse on `shipRoot`, zero reticle disturbance, and a clean translucent cyan hexagonal deflection ribbon.
- Clean Input Arbitration (Zero Mouse vs. Keyboard Tug-of-War):
  - Default to crisp Keyboard steering (`WASD` / `ZQSD` / `Arrows`) with smooth analog-like input ramping. Only switch to Mouse Pointer steering if the user explicitly toggles `M` (`MODE: KEYBOARD` <-> `MODE: MOUSE AIM`, shown in HUD) so accidental cursor movement while clicking LMB to fire NEVER fights keyboard flight!

### 3. INTERACTIVE PHOTO & 3D MESH INSPECTION MODE (`P` KEY)
- Pressing `P` toggles **Photo / Inspection Mode**:
  - Freezes the `60Hz` physics/gameplay simulation (`simPaused = true`, flushes `clock.getDelta()` on resume so `accumulator` never spikes) while keeping the uncapped render loop running so water ripples, IBL reflections, thruster shaders, and bloom remain live.
  - Saves the active chase camera pose (`savedPos`, `savedQuat`, `savedFov`), resets camera roll/FOV to neutral `40mm`, and enables Three.js `OrbitControls` (`enableDamping = true`, `dampingFactor = 0.07`, `minDistance = 3.5`, `maxDistance = 95`). Strictly set `orbitControls.enabled = false` during active gameplay so `LMB`/`RMB` weapon clicks NEVER hijack the camera!
  - Press `Tab` while in Photo Mode to cycle `orbitControls.target` smoothly across live 3D subjects: `1. ARWING MK-IV` -> `2. NEAREST ENEMY CRAFT` -> `3. NEAREST OFFSHORE OIL RIG / LANDMARK` -> `4. IRON BASTION BOSS` (if active).
  - Press `H` in Photo Mode to hide/show the UI chrome for clean screenshots, `R` to reset orbit angle, and `P` to restore the exact chase camera pose and resume flight seamlessly.

### 4. ATMOSPHERE, DENSER 3D PERLIN-BILLOW CLOUDS, SUN GLITTER & RETRO FILM GRAIN
- Color Pipeline, Baked IBL & Selective HDR Bloom:
  - `renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75))`, `renderer.toneMapping = THREE.AgXToneMapping`, `renderer.toneMappingExposure = 1.0`.
  - Composer chain: `RenderPass` -> `UnrealBloomPass(halfRes, 0.26, 0.32, 1.08)` -> `OutputPass()` -> custom `CinematicLensPass`.
  - Pre-bake the procedural Rayleigh/Mie sky + cerulean sea once at startup via `THREE.PMREMGenerator` into `scene.environment` (`scene.environmentIntensity = 0.62`). Keep non-emissive albedos `<= 0.90` linear so ONLY HDR emissives (`>= 2.2`: plasma nozzles, lasers, oil-rig gas flares, bridge visor, explosion cores) bloom.
- Off-Axis Sunlight, Ocean Specular Glitter & Denser 3D Clouds:
  - `uSunDir = normalize(vec3(-0.58, 0.19, -0.79))` (~35° port/left, ~11° elevation), `DirectionalLight(0xffcf94, 2.4)` + `HemisphereLight(0x8bb6e0, 0x223a4e, 0.55)` + progressive linear haze `new THREE.Fog(0x98a6be, 95, 320)`.
  - Render a soft warm Mie solar aureole in the left sky (`<= 0.96` linear) and a **shimmering golden-amber GGX sun-glitter reflection path** across wave crests on the left side of the PBR cerulean ocean (`#214b66`, `roughness: 0.23`, dual counter-scrolling wave normal maps).
  - Evaluate 5-octave 3D Gradient Perlin + Billow FBM (`smoothstep(0.34, 0.76, density)`) across two sky strata for fuller, sculpted stratocumulus/cumulus cloud banks with cream-gold lit tops and slate-indigo bases.
- `CinematicLensPass` with Tactile Old-School 35mm Grain:
  - ~5800K warm-cool split-toning, S-curve contrast, `cos^4` vignette (`0.18`), edge radial chromatic aberration (`0.0012 * r^2`), and **pronounced organic 35mm film grain (`uGrainIntensity = 0.048`, dual-frequency halide grain weighted toward midtones/shadows)**.

### 5. HIGH-CRAFT LOFTED 3D MODELS: ICONIC ARWING & VENOMIAN SQUADRONS (ZERO BOXY PRIMITIVES)
- Build a `buildLoftedHull(stations, options)` BufferGeometry skinning helper (`[z, halfWidth, topY, midChineY, bottomY]` cross-sections with crisp crease normals and clean UVs). Strictly FORBID round `SphereGeometry` canopies, blocky `BoxGeometry` shoulder bricks, or flat plank enemies!
- **Player Ship — Star Fox Arwing MK-IV**:
  1. *Chiseled Needle Fuselage*: Long razor-sharp hexagonal lofted nose (`z = -5.0` to `+2.3`) in satin aerospace off-white (`#e8edf5`) with dark panel seams, `"STAR FOX"` lettering, and red squadron emblem on its Canvas2D PBR map.
  2. *Armored Framed Fighter Canopy*: Multi-pane trapezoidal gunmetal frame with sloped tinted reflective glass panels (NEVER a sphere!) and pilot helmet + glowing HUD inside.
  3. *Sculpted Cobalt-Blue G-Diffuser Sponsons (`#365cf5`)*: Mounted at `x = ±1.05`, lofted into sharp forward-pointing dagger prows extending ahead of the wing roots, recessed cyan plasma intake louvers, `"04"` decals, sweeping seamlessly upward at the rear into **tall canted cobalt-blue dorsal stabilizer fins** with rudder flaps.
  4. *Cranked Inverted-Gull "W" Wings*: Inner wing sections angle downward (`anhedral`) from the blue G-Diffuser flanks to an elbow (`x = ±2.05, y = -0.26`), then sweep sharply back (`x = ±5.1, z = +1.85`) as razor-thin tapered white airfoil blades with articulated ailerons.
  5. *Central Vectoring Plasma Tail*: Clustered `LatheGeometry` metallic nozzle(s) with HDR cyan-blue mach-diamond shock cones and smooth exhaust trails.
- **Stylized Enemy Craft & Multi-Layered Fireballs**:
  1. *Venom Bio-Mech X-Foil Interceptor*: Faceted obsidian-gunmetal core with **4 spread dragonfly/X-wing foils** featuring glowing cyan/violet segmented energy membranes, twin forward blasters, and blue ion trails (banking smoothly along curved spline/formation paths).
  2. *Crimson Spire Heavy Frigate*: Broad crimson-and-gunmetal saucer/hammerhead warship with tall dorsal & ventral spires, lateral blue thruster pods, and tracking twin plasma turrets.
  3. *Hydro-Skimmer Strike Craft*: Twin-hull angular sea-skimmer carving white water wakes on `Y = 0`.
  4. *Billowing Fireball Explosions*: Multi-layered expanding fire/smoke puffs + flying sparks + shockwave ring.

### 6. HYBRID OFFSHORE OIL-RIG MEGASCENERY, IRON BASTION BOSS & CONTROLS
- Steep Cotangent Parallax / Relief Mapping (`onBeforeCompile` using `dFdx`/`dFdy` screen-space TBN, 6+1 steps, `uParallaxScale = 0.016`, fade `55m–145m`) + Sobel normal/roughness/AO maps on all architectural surfaces.
- Mix stratified sea-stacks and fluted obelisks with **Offshore Industrial & Naval Structures** (with white shoreline foam collars):
  1. *Deep-Sea Offshore Oil Rigs*: 4 weathered concrete/steel legs spaced wide enough for **low-altitude fly-under clearance**, cross-braced steel lattice trusses, yellow/slate industrial deck modules, pressurized spherical tanks, crane booms, blinking red aviation strobes, and tall derrick towers with **flickering HDR orange gas-flare flames and rising dark smoke**.
  2. *Marine Radar Bastions & Gantries*: Concrete-and-steel sea fortresses with rotating radar dishes and AA turrets, plus machined bronze-gold G-Rings.
- Gameplay & Controls (`WASD` / `ZQSD` / `Arrows` steer; `M` toggle Mouse Aim; `LMB` / `J` tap rapid `SINGLE`->`TWIN`->`HYPER LASER` or HOLD homing Lock-On shot; `Q` / `E` Barrel Roll; `SPACE` Boost; `C` Brake; `RMB` / `B` Nova Bomb; `P` Photo Orbit Mode; `Shift+B` or `#boss` jump to Boss):
  - Phase 1 (~50s Offshore Corridor) -> Phase 2 ("IRON BASTION" carrier at `Z = -58`, yawed `22°`: `Sub-phase A` 3 mechanical Shield Generators inside crystal-clear Fresnel glass domes + 4 recoiling AA barbettes; `Sub-phase B` armored Bridge Core -> chain-reaction sinking Victory).
- Frosted Slate HUD & CRT Squadron/Boss Radio Comms with procedural Web Audio SFX & synth voice bleeps.

### 7. HEADLESS VISUAL & KINEMATIC VERIFICATION (MANDATORY)
- Verify in headless Chromium/Playwright over HTTP with PNG screenshots of: (1) Phase 1 normal flight (confirming stable horizon, 0.42X/0.36Y corridor framing, offshore oil-rig flares, denser clouds, ocean sun glitter, and live FPS HUD), (2) Photo Mode (`KeyP` pressed, orbiting close to inspect the lofted Arwing W-wings/framed canopy and X-Foil enemy), and (3) `#boss` Phase 2, confirming zero console/GLSL errors.
```

# Build

```sh
○ Thought for 4m 26s (The task file defines specific DOM IDs and expectations within the `index.html` file, including a play button and a start screen that has an active class when visible. These are key e...)
● Ran (rtk ls -la && which node python3 google-chrome chromium npx)
● Explored 1 file (Taskfile.yml)
● Edited 1 file (index.html)
● Ran (rtk task verify) failed (ctrl+o to expand)

  task verify running in background. Wait for completion.

○ Thought for 8.4s (The error message, `'tsn' : undeclared identifier`, indicates a missing variable within the shader code. Examination of the referenced Three.js revision (r170) reveals that `#include <n...)
● Explored 1 file (1794838134_task_verify.log)
● Edited 1 file (index.html)
● Ran (rtk task verify) (ctrl+o to expand)

  task verify running. Waiting for completion.

○ Thought for 17.4s (Initial hypothesis: updating camera quaternion calculations within the mission start function will ensure the camera's initial orientation is correctly set. This involves implementing...)
● Explored 2 files (phase1.png, phase2_boss.png)
● Edited 1 file (index.html)
● Explored 1 file (index.html)
● Edited 1 file (index.html)
● Ran (rtk task verify) (ctrl+o to expand)

  task verify running. Waiting for completion.

○ Thought for 43.0s (Examining the provided code, the `cloudFbm` function in `skyMat` is returning values consistently within the range of 0.55 to 0.75. This is due to the `billow` calculation consistently...)
● Explored 3 files (phase1.png, phase2_boss.png, index.html)
● Edited 1 file (index.html)
● Ran (rtk task verify) (ctrl+o to expand)

  task verify running. Waiting for completion.

○ Thought for 6.2s (The previous tool call seems to have been skipped or malformed, failing to utilize the returned images. Examining the returned file data from `read_file` reveals crucial image updates,...)
● Explored 2 files (phase1.png, phase2_boss.png)
● Listed tasks (ctrl+o to expand)

  Waiting for task verify (task-55) to finish Phase 2 capture.

○ Thought for 11.0s (`phase1.png` depicts an Arwing MK-IV with unique wing configuration and G-diffusers. The hero view provides a distinct perspective of the fighter.)
● Explored 2 files (phase1.png, phase2_boss.png)
● Edited 1 file (index.html)
● Ran (rtk task verify) (ctrl+o to expand)

  task verify running. Waiting for completion.

● Explored 2 files (phase1.png, phase2_boss.png)
● Ran (node - <<'EOF' const { spawn } = require("child_process"); const net = require("net"); const fs = require("fs"); const path = require("path"); function getFreePort() { return ne...) (ctrl+o to expand)

▸ Thought for 6s, 178 tokens

  Photo Mode E2E check (task-79) running. Waiting for completion.

○ Thought for 6.7s (Examining the provided images reveals detailed views of an Arwing MK-IV and an enemy fighter. The Arwing image shows precise modeling of the fuselage, panel details, and a squadron stri...)
● Explored 2 files (photo_arwing.png, photo_enemy.png)
● Edited 1 file (index.html)
● Ran (rtk task verify) (ctrl+o to expand)

  task verify running (task-90). Waiting for completion.

● Explored 1 file (phase2_boss.png) (ctrl+o to expand)

▸ Thought for 5s, 165 tokens

  Built complete single-file 3D rail-shooter in index.html using Three.js v0.170.0 importmap + procedural Web Audio API synthesis.

  ### Key Implemented Systems

  • Uncapped Render + Fixed 60Hz Sim + Live Telemetry: Decoupled requestAnimationFrame accumulator (FIXED_DT = 1 / 60) with lerpVectors / slerpQuaternions interpolation for ship, camera, enemies, projectiles,
  rings, and scrolling props; top-right telemetry badge updates FPS, frame ms, and SIM 60Hz / PAUSED // PHOTO every 250ms.
  • Critically Damped Corridor Kinematics: Analytical stepCriticallyDampedSpring (zeta = 1.0), fractional corridor camera framing (0.42X, 0.56Y tracking across Y in [2.6, 14.5]), <= 2.5° sympathetic roll +
  Perlin trauma decay on heavy blasts, dynamic focal length (35mm cruise / 29mm Boost / 42mm Brake), 3-tier Arwing rig (shipRoot with 2.5m cubic border cushion & decoupled 3D reticles, attitudePivot with
  articulated ailerons/rudders & 0.55Hz sway, rollSpinPivot 0.42s Barrel Roll with cyan hex shield), and explicit M Keyboard/Mouse Aim arbitration.
  • Photo & 3D Inspection Mode (P): Freezes 60Hz physics (simPaused = true, flushes clock on resume) while live water/sky/flare/grain shaders keep rendering; enables OrbitControls, Tab subject cycling, R
  reset, H chrome toggle, P chase restore.
  • Atmosphere & Post-FX: AgXToneMapping, HalfFloatType EffectComposer (RenderPass -> UnrealBloomPass threshold 1.08 -> OutputPass -> CinematicLensPass with uGrainIntensity = 0.048, 0.0012 CA, 0.18 cos^4
  vignette), pre-baked PMREMGenerator IBL, 5-octave 3D Perlin-Billow sky clouds, and GGX sun-glitter cerulean ocean.
  • Lofted Craft, Parallax Scenery & Boss: buildLoftedHull / buildSweptAirfoil Arwing MK-IV, Venom X-Foil Interceptors, Crimson Spire Frigates, Hydro-Skimmers, steep cotangent parallax/relief mapping (6+1
  steps, uParallaxScale = 0.016) on offshore oil rigs (with fly-under clearance + HDR gas flares), radar bastions, sea-stacks, and 2-subphase Iron Bastion dreadnought (#boss / Shift+B).

  ### Verification Results

  • Empirically Proven (after final edit) via task verify (Taskfile.yml):
      • node --check passed; zero TODO/FIXME/placeholder; Three.js 0.170.0 CDN HTTP 200.
      • Headless Chromium SwiftShader E2E (1280x720): Phase 1 (phase: 1, bossVisible: false) and Phase 2 (#boss, phase: 2, bossVisible: true) both passed with errors: []. Visually inspected phase1.png and
      phase2_boss.png.
  • Empirically Proven (prior to final 3-line shutter visibility edit):
      • Headless Photo Mode E2E (KeyP, KeyR, Tab target cycling, KeyP resume) passed with errors: [] (simPaused: true -> false, orbitEnabled: true -> false); visually inspected photo_arwing.png and
      photo_enemy.png.
  • Untested: Live Web Audio sound output (browser audio muted/headless), interactive mouse/gamepad feel at 144Hz+ hardware refresh rate, and full Sub-phase A -> Sub-phase B -> Victory playthrough.

  Run locally with task serve or task play. No git commits made.

──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
```

# Résultats

* très joli
* assez lent
* sound design médiocre/minimaliste
