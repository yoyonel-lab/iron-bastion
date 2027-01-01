# Changelog

All notable changes to **Iron Bastion** are documented in this file.

## [0.60.0] - 2027-01-01

### Features

- **s4**: GPU toroidal terrain clipmap (1x->5x, <=2.93m/tx, 0 ULP) & ADR-0027 (#341) (#345) (`29eaa75`)
## [0.59.0] - 2027-01-01

### Features

- **s4**: Sector 04 Réunion Island & scale-invariant HLOD impostor/cluster vegetation (#338) (#339) (`74e49ba`)

### Performance

- **postfx,s4**: specialize grade shader variants, FXAA 3.11 Console, single resize & Plage coastal gating (#340) (#343) (`f31e05a`)
## [0.58.2] - 2026-12-31

### Performance

- **benchmarks**: archive a1f771f Redmi 120Hz & Desktop Vulkan baselines + iso-baseline rule (`63a24f5`)
- **loop,drs,profiler**: PAUSED_PHOTO render-on-demand, iGPU supersampling guard & F2 idle refresh (#335) (`a1f771f`)
## [0.58.1] - 2026-12-31

### Bug Fixes

- **ui,ghost**: gate cosmetic locks & ghost UI off by default (#333) and upgrade ghost to real Arwing Mk-IV Fresnel hologram (#334) (`8fa0322`)
## [0.58.0] - 2026-12-30

### Features

- **progression,ghost**: Lot A3 (#312) — local records, cosmetic unlocks & lazy 3D ghost (?replay=<id>) (#327) (`cdf4e82`)
- **ibr2,api**: Lot A2 (#312) — key-freeze SSOT, season hashes, RETRY_SECTOR 0x02 & PHP 3-level trust (#326) (`525259d`)
- **scoring**: Lot A1 (#312) — deterministic combo/deflect/no-hit SSOT & IBR2 SIM v2 (#325) (`852789d`)
## [0.57.0] - 2026-12-30

### Features

- **ui**: add task ui:detect live runner, non-blocking CI SARIF gate & Diátaxis sync (#323) (#331) (`35f73d2`)
## [0.56.0] - 2026-12-30

### Features

- **replay**: Lot 4 (#303) — Switch Inline My Replays, Takeover Practice/Sandbox isolé, E2E & Docs Diátaxis (#328) (`ef02ca1`)
## [0.55.2] - 2026-12-30

### Bug Fixes

- **ui**: resolve WCAG AA contrast, heading parity & calibrate impeccable config (#322) (#324) (`846b597`)
## [0.55.1] - 2026-12-30

### Bug Fixes

- **vfx**: anchor S3 waterfall splashes, mist, wakes and submerged shaders to spatial water Y (#330) (`0257810`)
- **replay**: lock deferred-sector scenery basePos, boss seek parity, media-player end & GAME_OVER upgrades (#329) (`98958a9`)
## [0.55.0] - 2026-12-30

### Features

- **replay**: Lot 3 (#302) — Mode Cinéma [H], Auto-Hide 3s, Marqueurs Hybrides & Boucle A↔B, Outils F5/F2 (#319) (`7b43698`)
## [0.54.1] - 2026-12-30

### Bug Fixes

- **studio**: guard Blender JSON fallback loaders against RecursionError (#317) (`a38fb3c`)

### Documentation

- **gdd**: freeze v1.0.0 pre-prod specs, add UX/accessibility page & strengthen CI parity (#311) (#318) (`65b8f29`)
## [0.54.0] - 2026-12-30

### Features

- **photo**: Replay Player Lot 2 — Mode Photo Universel, Optiques, Step ±1f & Capture PNG (#301) (#307) (`b9e2cf7`)
- **replay**: Replay Player Lot 1 — hybrid graphics presets, cross-input parity & transport shortcuts (#300) (#305) (`bc87793`)

### Bug Fixes

- **ci**: allow trailing space in Mermaid 13 minified parser gitleaks allowlist (#310) (`3d372e6`)

### Refactoring

- **cleanup**: deslop dead exports, duplicate PRNGs, any casts and deep nesting (#308) (`8d81939`)

### Documentation

- **gdd**: add modular Living GDD for v1.0.0 roadmap and S4 Reunion Piton de la Fournaise (#306) (`130d560`)

### Other Changes

- **deps**: batch bump actions, fast-check v5, mermaid v13 & dev patches (Closes #287, #288, #289) (#309) (`5bbb637`)
## [0.53.1] - 2026-12-29

### Bug Fixes

- **v2,boot**: lazy-isolate v2 rail runtime from S1-S3 boot and fix 9 PR #273 audit regressions (#304) (`60ab701`)
## [0.53.0] - 2026-12-29

### Features

- **perf**: stage warm-up telemetry, GPU/CPU/VRAM floor reduction & UX amortization (Epic #257) (#298) (`f78f896`)
## [0.52.1] - 2026-12-28

### Features

- **level-design,qa**: lean v2 fork core engine, exact-byte budgets & engine-faithful pacing audit (#295) (`ded5979`)
## [0.52.0] - 2026-12-28

### Features

- **hud**: display VSync-independent CPU work, GPU offscreen/total and 60Hz headroom in F2 profiler (#297) (`84e791a`)
## [0.51.0] - 2026-12-28

### Features

- **perf**: add VSync-independent Desktop Vulkan GPU/headroom telemetry, --uncapped mode & --compare CLI (`300bdaf`)

### Bug Fixes

- **perf**: address PR #294 external review (legacy compare fallback, mode mismatch guard, query cap & tests) (`83ab696`)

### Other Changes

- **docs**: sync coherence-history.bin for v0.50.1 & enforce clean-repo release rule (`5ffbb83`)
## [0.50.1] - 2026-12-28

### Performance

- **mem**: purge post-upload CPU staging buffers with webglcontextrestored recovery (#284) (`a018882`)
- **shaders**: replace GTSO transcendentals with bounded polynomials and guard S3 riverMist (#284) (`a6fe4d5`)
- **s3**: eliminate mid-flight shader relinks, cull buried plateau ocean, and instance jungle arches (#283) (`512722a`)
- **ui**: eliminate per-frame HUD bar CSS transitions & redundant reticle style writes (#282) (`bb4ad96`)
- **graphics**: freeze static & inactive matrixWorld subtrees with single inter-pass sync (#282) (`9582cd7`)
- **graphics**: stagger planar water vs ship cubemap offscreen passes (#282) (`e7d6704`)

### Bug Fixes

- **perf,graphics**: address PR #293 adversarial review (bit-exact riverMist, AO restore retry, S4+ purge guard & verbatim GLSL test) (`a62a1c9`)

### Refactoring

- **graphics,ci**: DRY matrix-freeze helpers under 900 KB main budget & adjust Brotli ceiling (+1 KB) (#282) (`db28fff`)

### Documentation

- **perf**: add Phase 3 GTSO/heap unit tests, Diataxis notes, and AO global gate (#284) (`df84d82`)
- **graphics**: document Phase 1 offscreen staggering, matrixWorld freeze & sync st4d manifest (#282) (`5b11fe6`)
## [0.50.0] - 2026-12-27

### Features

- **studio**: Phase 6 — 1:1 ISO Hybrid UI/UX Studio, Blender Camera Safe-Zones & S4+ UI Discovery (#232) (#280) (`939c098`)
- **studio-v2**: Blender 5.3.0 Level Schema v2 Bishop authoring, 3D gizmos & <16ms Live-Sync (#265) (#279) (`45fcb34`)

### Documentation

- **skills**: add gh single-quoted heredoc & REST PR-patch guardrails to project-planning (`8f47eaa`)
## [0.49.1] - 2026-12-27

### Refactoring

- **taskfile**: modularize God Object into 9 domains, 0 inlines & 100% CI doc parity (#274) (#278) (`0710028`)
## [0.49.0] - 2026-12-27

### Features

- **level-design**: deliver Level Schema v2 3D Bishop rail, hybrid segments, C1 branches & F4 3D visualizer (PR 2B — #264) (#273) (`dbb7f1b`)
## [0.48.0] - 2026-12-26

### Features

- **studio**: Phase 5 — FX & Post-FX Studio live sync, 1-click launcher & VFX Sandbox (#231) (#272) (`defcb8d`)
## [0.47.0] - 2026-12-26

### Features

- **studio**: add 80% ISO Blender Biome Studio preview, S3 impostors, Cycles HQ and clean exit launcher (#271) (`83529c8`)

### Refactoring

- **altitude**: unify spatial/interpolated floor contract, fix S3 waterfall desync & persist S3 gorge backdrop (PR 2A / #264) (#270) (`a23c341`)

## [0.46.0] - 2026-12-26

### Features

- **studio**: Phase 3 Biomes & Environnements S1–S3 (Blender Biome Studio, synced GPU shadows & Terres+Eaux LUT) (#269) (`85246e3`)

### Documentation

- **level-design**: add Phase 1 audit, S3 plateauY proof, 60Hz pacing baseline & ADR-0024 (#263) (#268) (`f25c78c`)

## [0.45.3] - 2026-12-26

### Refactoring

- **ci**: enforce strict 0 blind-sleep lock, drop ratchet & document guardrails (#245 Lot 5) (#267) (`d0b92cf`)

## [0.45.2] - 2026-12-26

### Refactoring

- **ci**: eliminate remaining 61 blind sleeps in Lot 4 (runtime, PHP, Rust, benches) + fix X11 close race (#261) (`2efbbb7`)

### Other Changes

- **agents**: add zero-code project planning skill and GEMINI guardrail (`3f4860d`)
- **release**: sync coherence-history.bin through v0.45.1 and include it in release git-add hint (`d28f9be`)

## [0.45.1] - 2026-12-25

### Refactoring

- **scripts**: eliminate blind sleeps in WebGL2 probes, boot profiler & OBS (Issue #245 Lot 2B) (#256) (`d23c672`)

## [0.45.0] - 2026-12-25

### Features

- **studio**: Phase 1.6 — 1-Click 31-Entity WebGL2 Workbench, Blender Switch & Ctrl+S Auto-Push (#252) (#255) (`c764811`)
- **scripts**: eliminate blind sleeps in Lot 2A CDP/E2E suites (#245) (#254) (`4b37bfe`)

## [0.44.1] - 2026-12-25

### Refactoring

- **scripts**: Issue #245 PR 2/5 (Lot 1) — event-driven server & IPC readiness (#253) (`7b5b709`)

## [0.44.0] - 2026-12-25

### Features

- **studio**: Phase 1.5 — PBR Blender Materials, Live material.patch, Opt-In Prod GLB, OBB Gizmos & Custom Props (#249) (#251) (`419583e`)

## [0.43.2] - 2026-12-25

### Refactoring

- **tests**: eliminate blind sleeps in tests/ + add check_blind_sleeps CI ratchet (#245 Lot 3) (#250) (`8508781`)

## [0.43.1] - 2026-12-24

### Bug Fixes

- **graphics**: unpack indexed crease normals, align foliage normal repeat & sync Kawase threshold (#224) (#248) (`bc8c7be`)

## [0.43.0] - 2026-12-24

### Features

- **studio**: Blender 5.3.0 Phase 2 — Level Editor 3D, JSON-First SSOT & S4+ (#228) (#247) (`c132763`)

## [0.42.1] - 2026-12-24

### Refactoring

- **typing**: Lot D — 100% ts-check, core/types sync & constant hygiene (#246) (`4549ee6`)

## [0.42.0] - 2026-12-24

### Features

- **studio**: Phase 1 — Blender 5.3.0 3D assets pipeline for all 31 entities (#227) (#244) (`5abddd4`)

### Bug Fixes

- **audit-210**: Wave 3-4 P1 bugs (FSM, telemetry, cloud proxy, debugApi, VRAM SSOT & GPU scopes) (#243) (`74d78df`)

## [0.41.1] - 2026-12-24

### Bug Fixes

- **audit-210**: Lots A-C bug fixes, GPU/listener disposals & Rust bounds (#240) (#241) (`00f5e27`)

## [0.41.0] - 2026-12-24

### Features

- **studio**: Phase 0.5 — Blender 5.3.0 3D round-trip spike, live GLB hot-swap, instant procedural rollback, session-token auth & shared entity registry (#242, closes #226) (`a4344c2`)
- **photo**: bind middle-mouse drag to pan with autoscroll guard and mouse hints (#238) (`51a468f`)

### Bug Fixes

- **arwing**: sharpen lathe nozzle rim normals and tone down idle thermal tint (#237) (`6802102`)

## [0.40.0] - 2026-12-23

### Features

- **studio**: Phase 0 — Blender 5.3.0 extension & live WebSocket bridge (#236) (`3e92d28`)

### Bug Fixes

- **dev**: disable browser caching in local Docker Apache dev server (task play) (`64020eb`)

### Documentation

- **src**: complete JSDoc, enable @ts-check (244/245) and extract magic constants (#210) (#218) (`9b3e322`)
- **standards**: enforce Python Google pydocstyle, Rust missing_docs & add ADR-0022 (#210) (#211) (`fc1337f`)

### Other Changes

- **standards**: enforce checkJs, eslint-plugin-jsdoc & pre-commit doc guards (#210) (#239) (`946f7fd`)

## [0.39.1] - 2026-12-23

### Bug Fixes

- **geometry/s1-enemies**: watertight S1 structures/S2 bridge & Rule #6 Goliath/enemies/debris (#216) (#222) (`98e5598`)
- **geometry/s3**: PR-B — Watertight 2-Manifold Flore & Décors S3 Amazonie (F4/F5) + rebake AO (#215) (#221) (`a0b4e37`)
- **geometry/arwing**: PR-A — Watertight 2-Manifold Arwing MK-IV (F1/F2) + rebake AO (#214) (#220) (`8a40a23`)

## [0.39.0] - 2026-12-23

### Features

- **qa/labo**: global watertight 2-manifold & BVH topology evaluator + Labo 3D overlay (#203) (#208) (`6ca095b`)

### Bug Fixes

- **graphics/vfx**: enforce transparent renderOrder contract for S3 backdrops and additive energy FX (#213) (`a5c5714`)

## [0.38.0] - 2026-12-23

### Features

- **audit/st4d**: global S1-S3 visibility evaluator (PVS BVH + GPU ID-Buffer), ST4D layer & Boss S3 culling fix (#202) (#206) (`f249264`)

### Bug Fixes

- **deps/docs**: replace markdown-it-mathjax3 with direct mathjax-full SVG plugin to eliminate domutils CVEs (#209) (`3d35df5`)

## [0.37.0] - 2026-12-22

### Features

- **s3**: refonte photoréaliste cascade Boss S3 — Tépuys 3D étanches + FX RGBA + gorge 2.5D (#201) (#205) (`f61dc46`)

## [0.36.2] - 2026-12-22

### Other Changes

- **deps**: bump typescript from 5.9.3 to 6.0.3 (#204) (`234fc32`)
- **ci**: ignore typescript >=7.0.0 in Dependabot (`d22d4a8`)

## [0.36.1] - 2026-12-22

### Other Changes

- **deps**: bump prettier from 3.10.1 to 3.10.3 (#107) (`a3670c9`)
- **deps**: bump mermaid from 12.4.0 to 12.4.1 (#108) (`7f71900`)
- **deps**: bump eslint from 10.16.0 to 10.17.0 (#193) (`499af87`)

## [0.36.0] - 2026-12-22

### Features

- **s3**: dense Amazonia overhaul, 3D foliage cards, 2.5D impostor forest, GPU wildlife & VRAM hardening (#199) (`f21b0d8`)

## [0.35.0] - 2026-12-21

### Features

- **s1**: fractured coastal sea-stacks (4 variants), dual 1024px PBR & 3-sector VRAM lifecycle (#196) (`4f46324`)

## [0.34.0] - 2026-12-20

### Features

- **s2,graphics,physics**: overhaul S2 fractured rock monoliths, 1024px photogrammetry and contour waterline collars (#191) (#192) (`73cab3e`)

### Bug Fixes

- **graphics**: eliminate S2 mobile POM/LOD popping and enable 4x AF on mobile HIGH/ULTRA (#188) (#190) (`cd107a8`)

## [0.33.0] - 2026-12-19

### Features

- **graphics**: bake offline octahedral bent normals in ib-ao-baker and enable analytical GTSO (#177) (#187) (`5f013dd`)

### Performance

- **graphics**: add opt-in GL call audit (UBO N2 NO-GO) and harden webglcontextrestored (#128) (#186) (`32f5dd0`)

## [0.32.0] - 2026-12-19

### Features

- **tools**: add Rust Wave 2 crates ib-poller, ib-postmortem, and ib-soundbank (#175) (#184) (`bd0219e`)

## [0.31.3] - 2026-12-19

### Performance

- **tools**: add pure-Rust ib-ao-baker crate (rayon BVH + VP8L WebP) and drop Pillow (#174) (`c9ceca5`)

### Documentation

- **graphics**: document WebGL2 RenderState governance and fix stale r170/RedFormat refs (#127) (`acaca5c`)

## [0.31.2] - 2026-12-19

### Other Changes

- **quality**: enable progressive tsc --noEmit and @ts-check JSDoc on src/core and src/graphics (#150) (`b074a37`)
- **infra**: generalize systemd cgroup MemoryMax OOM guard to verify, E2E and build runners (#176) (`2ae0aa8`)

## [0.31.1] - 2026-12-19

### Performance

- **graphics**: suspend main WebGL2 loop on pause/modals and throttle secondary previews (#126) (`19e053e`)

### Refactoring

- **coherence**: move aoAtlasLayout to core, split >700 LOC modules and add microWrappers guardrail (#173) (`94bebdb`)

### Documentation

- **architecture**: add 9-layer DAG, inter-component APIs and CI guardrails Diataxis pages (`4edf960`)

### Other Changes

- **pause**: close >=80% coverage gaps on debugApi, replayWiring and controlsTestStage (#126) (`f920ed7`)

## [0.31.0] - 2026-12-19

### Features

- **docs**: add live IBCG v1 Coherence Observatory, 55-snapshot history, ADR-0021 & postmortem coupling (#155) (`17e6b74`)
- **architecture**: add IBCG topological coherence graph, SVG diff & cut active DAG leaks (#155) (`dd22ddd`)

### Performance

- **ci**: keep e2e_ui on MOBILE preset under SwiftShader to cut CI runtime (`cb6b13f`)
- **dx**: accelerate local test & verify loop with Vulkan E2E and CPU throttling (`5a1d919`)

### Bug Fixes

- **ci**: target split enemyHitboxes and sceneryHitboxSpecs modules in sync_hitboxes.mjs (`229cbd1`)
- **e2e**: guard toFixed(1) rounding boundary in e2e_controls analog boost/brake waits (`ffe0ca4`)
- **coherence**: refine paradigm classifier, peer implicit summaries, SVG layer labels & >=80% CLI branch coverage (#155) (`900263d`)

### Refactoring

- **architecture**: de-tangle core/graphics/physics/app hubs and split top heavyweights for +0.70 coherence (`c639960`)
- **ui,graphics**: split settingsPanel & textures, unify PBR_SPECS SSOT and pbr-manifest (`1fa11c0`)
- **architecture**: split materials, staticShadows, ArwingRig and combatSystem monoliths (#145, #161) (`4117459`)
- **architecture,audio**: cut graphics->entities edges & split SoundEngine into <=580 LOC modules (#160, #147) (`241b597`)
- **architecture**: eliminate ui->app leak & decompose main.js and GraphicEngine.js hubs (#158, #148, #159) (`c3c1879`)

### Documentation

- **coherence**: document 0.0211 -> 0.7081 Sweet Spot campaign, sync README and refresh IBCG history (`2ed06f0`)
- **coherence**: sync 55-snapshot/S_mass figures & add Sweet Zone Pareto playbook (#155) (`aca5a5e`)

### Other Changes

- **e2e**: add comprehensive real-browser UI/UX E2E suite (Closes #170) (`6a19769`)
- **coherence**: make history CLI --limit test shallow-clone safe for CI (#155) (`16eeecd`)
- **coherence**: make CLI diff test shallow-clone safe for CI (#155) (`afc46ac`)

## [0.30.0] - 2026-12-18

### Features

- **graphics**: Arwing MK-IV AAA PBR upgrade (panel normalMaps, aerospace clearcoat, F-22 canopy, Metal032 CC0 & boost heat) (#152) (#154) (`9938a73`)

## [0.29.0] - 2026-12-18

### Features

- **graphics**: POM AAA shader, R8 clearRect fix, CC0 S1–S3 photogrammetry & seamless cylinder UVs (#144) (`fd21804`)

### Documentation

- **diataxis**: sync boot IBUV/IBTX, ADR-0020, POM AAA CC0, DASHR R&D figures & README (#143) (`0d45679`)

## [0.28.2] - 2026-12-17

### Performance

- **boot**: prebake procedural textures in lossless IBTX packs + 0-GC fallback (#141) (`c5566cb`)

## [0.28.1] - 2026-12-17

### Performance

- **boot**: precompute IBUV v1 AO UV2 binary, optimize MaxRects/aoBaker & defer S2/S3 boot assets (#138) (#140) (`53083b7`)

## [0.28.0] - 2026-12-16

### Features

- **probes**: add campaign BVH RT ground-truth vs ISO-BVH video & tracking probe (`38994ee`)
- **shadows**: bake 1-tap BVH R8 soft water shadows with lazy sector loader (Option C) (`535ceea`)
- **shadows**: Hero Focus 1-slot reusing uBossShadowMap in Phase 1 with screen-footprint priority & scoring probe (`dd02c7d`)
- **tooling**: add multi-threaded 16 SPP BVH shadow ground-truth probe (task probe:shadows:rt) (`9f40047`)

### Bug Fixes

- **shadows**: guard depth passes with try/finally and add AABB Z-filter + continuous MAE/IoU to RT probe (`09d9593`)
- **shadows**: address PR #137 review with continuous water crossfade, S3-only bounds, Boa thrash guard & A/B verification (`deb78db`)
- **shadows**: use exact merged 3D meshes for S1 & S2 Boss SM & sync shadow_debugger test (`0b5cd86`)
- **shadows**: real 3D S3 waterfall, S1 Boss water shadow, tight Boss/Arena SM fits & transition/fill probes (`150f848`)
- **shadows**: hash full triangle buffers + webp SHA-256, count mipmap VRAM, guard P1/P2 race & retry (`38cbf72`)
- **shadows**: eliminate S2 periodic Z-seam (175m ghost margin), add R8 mipmaps & CI check (`028bed2`)
- **shadows**: restore read-only manifest check, prove anchor parity, and fix VitePress labo 404 (`dfa5468`)
- **shadows**: address review feedback (BOSS_APPROACH fade-out, independent NDC oracle, strict tests & docs) (`bd925f5`)
- **shadows**: prioritize Shadow Mask over AO Debug and align terminator & water penetration (`77f37fc`)
- **shadows**: scale static shadow bias in world meters to eliminate corridor peter-panning (`b332e47`)
- **shadows**: apply partMats rotation in static shadow & water reflection passes (`feb0f86`)

### Documentation

- **shadows**: add 16 SPP boundary metrics visual audit and 30 WebP proof plates (`38c4657`)
- **shadows**: add raytraced BVH ground-truth audit, proofs & ROI roadmap (`7a1688e`)

### Other Changes

- **shadows**: add per-hero texel & multi-hero overlap signal to probe + accurate shader wording (`6bb65c1`)
- **perf**: make perf:matrix ephemeral by default and persist PR profiling rule (`cafcd5f`)
- **shadows**: add regression tests for partMats flip, debug precedence & world-space bias (`372b1c7`)

## [0.27.0] - 2026-12-15

### Features

- **tools**: add Rust workspace and pure-Rust IBR2 parser/validator CLI (ib-ibr2) (`e81df2d`)

### Bug Fixes

- **tools**: address PR #130 review (MSRV 1.88, strict encoder, tolerant inspector mode, error source & bench clarity) (`f953933`)

### Other Changes

- **tools**: wire Rust Taskfile targets, A/B benchmark, qa-rust CI job and T1 docs (`020b955`)

## [0.26.0] - 2026-12-15

### Features

- **ao**: add 220ms render-only anti-pop-in AO blend & align evalDirectSunVisibility SSOT (#118 R3.3) (`952bded`)
- **ao**: bake pipeline v4 — 11 intra-sector WebP atlases & orphan cleanup (#118 R3.2) (`40211ee`)

### Performance

- **ao**: deterministic MaxRects/OBB unwrapper, 28->11 subRect SSOT & 3-level R8 mip cap (#118 #119-A R3.2) (`c01b290`)
- **ao**: lazy inter-sector VRAM swap for R8 baked AO atlases (#118 R3.1) (`23db5ad`)

### Bug Fixes

- **ao**: address PR #129 review — blend dt clamp, discriminating GPU bleed probe & docs closure (`fa95e84`)
- **security**: allowlist Python **pycache**/*.pyc in gitleaks & set PYTHONDONTWRITEBYTECODE=1 (`c8831b4`)
- **ao**: address PR #124 review — in-flight dedup, mip-2 gutter invariant & WebGL2 immutable-levels audit (`78a6548`)
- **ao**: address PR #123 review — failure observability, whenReady timeout, enemy rebind & partial preset guard (#118 R3.1) (`33155b3`)

### Documentation

- **ao**: close Phase 2 AO (R3.3), document maxOccluders calibration & archive 30-cell Mali-G610 matrix (`c170f76`)
- **ao**: sync Labo 3D viewers, ADR-0019, README, ST4D & roadmap for R3.2 (#118) (`ad8904c`)
- **ao**: sync ADR-0019, ST4D constants and roadmap SSOT for R3.1 (#118) (`338a2f0`)

### Other Changes

- **ao**: lock JS/GLSL evalDirectSunVisibility parity & WebGL2 GPU readPixels mip-cap anti-bleed (`b0fb735`)
- **ao**: cover R3.2 MaxRects/OBB determinism, subRect SSOT & 0% multi-mip bleed (#118 R3.2) (`f3b491a`)
- **ao**: cover inter-sector VRAM swap lifecycle, race guards and anti-leak audit (#118 R3.1) (`45537d9`)

## [0.25.1] - 2026-12-15

### Performance

- **shadows**: depth-only WebGL2 FBO, HW 2x2 PCF (sampler2DShadow) & shadowMap purge (#119-B) (#122) (`da26536`)

## [0.25.0] - 2026-12-15

### Features

- **ao**: Multi-Bounce AO chromatique RGB (ATVI-TR-19-01 Eq. 33) (#111) (#121) (`d6fc842`)

## [0.24.1] - 2026-12-15

### Bug Fixes

- **test**: add cgroup OOM guard and assertSameRef for texture assertions (`4a958b0`)

### Documentation

- **roadmap**: add timestamped rendering AO Phase 2 and Rust tooling plan (`a873d0a`)

### Other Changes

- **test**: harden assertSameRef RSS warmup and document test_unit env vars (`9840dd4`)

## [0.24.0] - 2026-12-15

### Features

- **docs,test**: wire S3 baked AO in 3D viewers, add S3 AO tests and sync ADR-0019/README (`4949ece`)
- **ao**: bake 12 independent S3 R8 AO atlases (7 scenery, Boa boss, 4 enemies) (`28a555c`)
- **ao**: add 8 independent Phase 1 R8 baked AO atlases for Sector 2 & parallelize baker (2.88x) (`8d2465e`)
- **ao**: add S1 Boss (256²) & S1 enemies (128²) R8 baked AO atlases (`9367609`)
- **ao**: share bakedAoUniforms across enemy damage material clones (`2e07fa7`)
- **ao**: add 256² R8 baked AO atlas for S1 Sea Stacks (reliefRockMat) (`cb396e0`)
- **docs**: add BVH pixel AO click raytracer with depth testing in 3D inspector (`82fe956`)
- **ao**: unify S1 Oil Rig assembly with 256² R8 baked AO (-6 DC) (`fbd3bb5`)
- **ao**: add shared R8 atlas binding (ADR-0019) and Arwing MK-IV baked AO (`a224520`)
- **scenery**: rebuild S1 Radar Bastion as SBX-1 with per-pixel R8 BVH AO pipeline (`8a2a856`)

### Bug Fixes

- **test**: make parallel AO baker determinism test Pillow-free via --raw (`2e56d66`)
- **ao**: harden baker/unwrapper from external review (matrix hash, SSOT curve, F1/F2/T2/T7) (`887fd7a`)
- **st4d**: keep raw task st4d:extract formatting on st4d.constants.json (`d3d3d91`)
- **ao**: harden worker exit/atomic WebP writes, guard indexed geos & sync ADR-0019 (`159b6ad`)
- **ao**: prevent coplanar quad splits across UV2 chart boundaries (pipeline v3) (`843cfd2`)
- **ao**: disable mipmaps on 128² atlases, enforce untagged aAoUv guard & deterministic manifest (`d9340c4`)
- **ao**: preserve real subRect gutterPx, unify AO SSOT constants & add BVH parity tests (`c30c8ea`)
- **scenery**: preserve exact Oil Rig leg taper for 0 ULP hitbox & IBR2 replay parity (`a04e0b7`)
- **scenery**: keep line-count parity in createRadarBastion for st4d manifest (`7fe6a1f`)
- **ao**: address PR #113 review (named hull binding, UV2 gate guard, atlas validator) (`afecd6e`)
- **ao**: harden ao:bake:check freshness locks and address PR #112 review (`d123634`)

### Documentation

- **ao**: wire S2 R8 baked AO atlases in 3D viewers and sync ADR-0019 (`2cc51c7`)
- **rules**: enforce Phase 1 per-entity Baked AO R8 baseline rule in GEMINI.md (`42a4cca`)
- **ao**: wire S1 Boss/enemy R8 AO in 3D viewers & sync ADR-0019 (`eb65a9e`)
- **adr**: amend ADR-0019 for Phase 1 per-entity reference baseline & Phase 2 conditional packing (`bd1a634`)

### Other Changes

- **st4d**: sync st4d.constants.json for Carbet merged crate (-1 DC) (`c519a9b`)

## [0.23.0] - 2026-12-14

### Features

- **dashboard,ux**: add Errors/FSM tab, deduplicate Hardware, lock tab layout (0px jump), fix filters/FOUC & persist prefs (`fb4ea1e`)
- **replays,ops**: add read-only prod replay pull & 60Hz batch transition audit (task replay:audit:prod) (`5b742ae`)

### Bug Fixes

- **dashboard**: eliminate issue double-counting, lazy-load Errors tab, add LIMIT_REACHED & prefs unit tests (`00a3861`)
- **replays,docs**: harden symlink check, surface limitReached in prod audit & sync ADR-0018 (`2e1c296`)

## [0.22.0] - 2026-12-14

### Features

- **fsm,replays,telemetry**: add transition lifecycle guards, SSOT S1-S3 contract & PHP/SQLite audit (ADR-0018) (`e5aab65`)

### Other Changes

- **api,fsm**: harden PHP flag scan bounds, cover upgrade/sessions audit & JS-PHP parity (ADR-0018) (`af70739`)

## [0.21.1] - 2026-12-13

### Bug Fixes

- **api,e2e**: wrap telemetry SQLite writes in ib_tx, set busy_timeout first and dump Apache logs on E2E failure (`3e416dd`)

## [0.21.0] - 2026-12-13

### Features

- **s2**: add subtle POM canyonBridgeStoneMat, seamless pier UVs, and restore exact bridge OBBs (`9dc14c3`)
- **s2**: upgrade canyon bridge Cites d'Or PBR geometry and integrity checks (`6054302`)
- **graphics**: add ambientCG CC0 PBR gold/silver G-Rings and PMREM sun specular (`181e852`)
- **lighting**: re-bake PMREM IBL per biome (S1/S2/S3) with zero VRAM overhead (`9370e94`)
- **scenery**: upgrade S2 canyon rocks to smooth manifold sandstone with canyonRockMat PBR (`906c0a4`)
- **scenery**: refactor S1 Offshore Oil Rig to 7 shared geos, InstancedMesh 4x4 variants & integrity tests (`fb28d38`)
- **graphics**: raise HIGH/ULTRA PBR VRAM budgets & add oilRigMat POM v2 hydration (`c4d7cd9`)
- **assets**: switch S1 Sea Stack PBR set to Poly Haven CC0 seaside_rock (`02542c9`)
- **graphics**: upgrade S1 Sea Stack manifold geometry, POM v2 & PBR hydration (`3c5f064`)
- **docs**: add interactive SceneryMaterialsInspector component (`5be3506`)

### Performance

- **benchmarks**: archive rebased #95 Redmi 120Hz matrix on main v0.20.0+ (`d6d4acd`)
- **graphics**: continuous adaptive POM ray-march steps (Lot 2 E; C+I & H rejected on Mali) (`03664c3`)
- **graphics**: dedicated R8 relief height maps and 0-ULP sceneryLod matrix cache (Lot 1 D+G) (`52c5270`)
- **benchmarks**: archive stack #78 A/B (v0.14.0 vs 512c3d9) Redmi local/prod + Desktop (`a638ffa`)
- **benchmarks**: archive S2 sandstone Desktop Vulkan and Redmi 120Hz A/B matrices (`7da7b52`)
- **benchmarks**: archive Desktop Vulkan & Redmi 120Hz matrix for PR #77 (`749b302`)
- **benchmarks**: archive Desktop Vulkan & Redmi 120Hz matrix for PR #76 (`22761d2`)

### Bug Fixes

- **postfx**: keep numeric dprCap invariant under browser zoom-out (Lot 3 J2) (`40e890b`)
- **lighting**: add PMREM biome hysteresis and re-tag gpuManager on re-bake (`6329141`)
- **ci**: sync st4d.constants.json for S2 rocks and satisfy Opengrep formatstring rule (`6611021`)
- **textures**: normalize 16-bit I;16 displacement maps to RGBA WebP height and bake rock_s2 CC0 (`91d4e43`)
- **materials**: matte S2/S3 organic surfaces and guard buildRockMaps null fbm6_3 (`5523a5c`)
- **lighting**: align sun and static shadow elevation to 18 deg and clamp backlit normal-map leaks (`4d04731`)
- **graphics**: restore legacy buildRockMaps, disable POM on oilRigMat & harden OBB/partMats guards (`b1fea96`)
- **shadows**: preserve shadowBatches in finalizeScenery for S2/S3 deferred hydration (`22e163d`)
- **ci**: resync docs/data/st4d.constants.json after Oil Rig hitbox sync (`28e2918`)
- **graphics**: scale POM self-shadow stepUv by startDepth (`ba88e12`)
- **graphics**: bind uReliefSunDir to SUN_DIR SSOT, drop unused 512px ORMH & add hydration tests (`414b4ea`)
- **ci**: keep canonical task st4d:extract output in st4d.constants.json (`cdbfad4`)

### Documentation

- **roadmap**: add relief/POM S2 optimization backlog (v2, GLM review) and agent handoff notes (`31b9563`)
- **reference**: document canyonRockMat PBR and wire rock_s2 in SceneryMaterialsInspector (`94e4b3f`)
- **reference**: sync Oil Rig V0-V3 inspector, Diataxis docs, ADR-0016, ST4D & renderer skill (`57b6dea`)
- **reference**: sync Diataxis docs, ST4D manifest, inspector & renderer skill (`b395e85`)
- **reference**: add scenery materials, textures & lighting audit page (`76b2e1e`)
- **rules**: add stacked-lots fast-iteration & pre-verify protocol in GEMINI.md (#104) (`3227a81`)

### Other Changes

- **st4d**: sync G-Ring triangle count in st4d.constants.json (`0eea65a`)
- **physics,gi**: sync S2 rock multi-OBB hitboxes, re-bake GI and regenerate 100% replays (`3cb3675`)
- **assets**: bake Poly Haven CC0 rusty_metal_02 subtle PBR set & brighten rock_s1 albedo (`814681c`)
- **assets**: add Poly Haven CC0 rock_face_03 baker & WebP PBR sets (`5501907`)
- **skills**: add iron-bastion-renderer workspace skill (`b641f28`)
- **deps**: bump eslint from 10.15.0 to 10.16.0 (#52) (`249585c`)
- **deps**: bump mermaid from 12.3.0 to 12.4.0 (#51) (`1f2c106`)

## [0.20.0] - 2026-12-13

### Features

- **ui,input**: add interactive Controls Showcase modal with live triple-input flight test (#84) (`1e1fec3`)
- **ui,graphics**: add SSOT CAD control diagrams and lazy 3D Star Wing test-flight stage (#84) (`7dd1ce6`)

### Bug Fixes

- **ui,a11y**: add gamepad D-Pad modal nav, touch pointer capture, portrait pad bar & review fixes (#84) (`8e751f5`)

### Other Changes

- **ui,docs**: cover Controls Showcase 3D flight test and sync Diataxis docs (#84) (`cb282fb`)

## [0.19.0] - 2026-12-13

### Features

- **input**: map Right Stick and L2/R2 to 3D SHIP hangar orbit without breaking panel scroll (#100) (`be53bf1`)
- **ui**: add DOM/gamepad HSL color picker and tactical swatches synced 1:1 with hex and mouse (#100) (`2a0fd56`)
- **ui**: support 2D GROUP_SEL navigation across SHIP tab grids and HSL editor (#100) (`1cca996`)

### Refactoring

- **ui**: harden SHIP right-stick scroll cone, centralize DEFAULT_SHIP_COLOR, and drop non-native aria-expanded (#100) (`7a3c40a`)

## [0.18.0] - 2026-12-13

### Features

- **ui,controls**: add CONTROLS key remap, conflict banner, gamepad sliders, tests & docs (Closes #89) (`9d49970`)
- **input**: support remappable keyboard bindings & conflict detection (`dd15615`)
- **controls**: persist controls tuning & wire gamepad deadzone/curve (`0f13ba5`)

### Bug Fixes

- **controls**: reserve Tab/modifiers and scope remapped photo & transition-skip keys (`33c35bc`)

## [0.17.0] - 2026-12-13

### Features

- **controls,ui,docs**: add DS2/DS3/DS4 CAD gamepad map, adapter hint, focus lock, Deep Flight scrollbars, gamepad scroll & docs (Closes #92) (`d5765f4`)
- **a11y,ui**: enforce WCAG AA micro-text contrasts, UI Scale (0.9-1.1), and forced-colors mode (Closes #94) (`ead1034`)
- **a11y,ui**: add Reduce Motion toggle and complete prefers-reduced-motion coverage (Closes #88) (`063e896`)
- **ship,ui**: add validated #RRGGBB hex inputs for Arwing colors with keyboard nav guards (Closes #91) (`d41f0de`)
- **ux,pause**: restore focus to last modified setting and reopen closed details on pause reopen (Closes #90) (`d34b9bb`)
- **a11y,settings**: announce settings & replay slider values via aria-valuetext and throttled aria-live (Closes #87) (`da32e92`)

### Bug Fixes

- **a11y,gamepad,ui**: cache matchMedia in scorePopFlight, exclude Switch/8BitDo from generic adapter hint, and add 100vh modal fallback (`ddae711`)
- **pause,ship**: reset focus memory on restart/abort and use SSOT Corneria fallback hex (`29da8eb`)

## [0.16.0] - 2026-12-13

### Features

- **a11y,replay**: add Home/End and intra-row Left/Right keyboard nav in My Replays (#93) (`0ee96a6`)
- **gamepad,ui**: navigate My Replays modal with gamepad & unify SSOT focus ring (#86) (`9526c32`)
- **gamepad,replay**: pilot replay bar & settings popover with gamepad (#85) (`199233f`)

## [0.15.0] - 2026-12-13

### Features

- **cd,admin**: add RPi4 deploy poller heartbeat monitoring & Admin Dashboard CD tab (#96) (`cc3a597`)

## [0.14.0] - 2026-12-10

### Features

- **replays**: hybrid pagehide keepalive upload, 20s crash WAL & atomic INTERRUPTED server upgrade (#75) (`c0b797a`)

## [0.13.3] - 2026-12-10

### Bug Fixes

- **ci**: rename HOST to RPI4_HOST in rpi4:sync-poller task (`cd10fc8`)
- **ci,cd**: lock Ruff target-version to py39 for RPi4 poller and add atomic rpi4:sync-poller task (#72) (`e361491`)

## [0.13.2] - 2026-12-10

### Refactoring

- **runtime,api**: ISO 100% functional compaction (-34.4% App Runtime LOC) (#74) (`c989e2a`)

## [0.13.1] - 2026-12-10

### Performance

- **boot**: Boot Perf v2 — Redmi Cold TTI < 1.9s, Desktop gate PASS, lazy bundle split & LiteSpeed .br fix (#71) (`000865c`)

### Bug Fixes

- **htaccess**: restore static .br delivery behind o2switch-PowerBoost-v3 (#73) (`f87be68`)

## [0.13.0] - 2026-12-10

### Features

- **audio**: migrate BGM to Standard MIDI (.mid), flat Int32Array parser & IBSF orchestral bank (#69) (`ff790e9`)

### Bug Fixes

- **audio,ops**: guard SoundEngine volComms for Labo 3D & fix .htaccess .br/.gz RewriteCond (#70) (`6d05927`)

## [0.12.0] - 2026-12-09

### Features

- **water,clouds**: unify ocean shadow attenuator (WATER SHADOWS 60% default) and decouple cloud/solid floors (#68) (`1712920`)

## [0.11.5] - 2026-12-09

### Performance

- **engines,dx**: P2 render, physics 0-ULP, audio, deploy --link-dest & zero-warning VitePress (#67) (`fc63061`)

## [0.11.4] - 2026-12-09

### Refactoring

- **gi,bench**: deduplicate GI probe placement, counterbalance GPU bench order, add atomic matrix checkpoints and GIxAO audit (M4, M5, M8, m7) (#66) (`46daa8f`)

## [0.11.3] - 2026-12-09

### Bug Fixes

- **telemetry,replays**: isolate replay playback telemetry & harden cloud replay outbox WAL + interrupted runs (#65) (`cd2ac84`)
- **security,deploy**: exclude docs/ from root game CSP via env=!IS_DOCS and clarify off-webroot check log (`d7d7919`)

### Other Changes

- **security**: ignore local .ruff_cache and .telemetry in .gitleaks.toml allowlist (`c059349`)

## [0.11.2] - 2026-12-09

### Bug Fixes

- **security,gpu,a11y**: close P1 audits (strict CSP, prod debug gate, GPU stage budgets, C-06, A4) (#64) (`e7bef35`)

### Documentation

- **rules**: enforce mandatory post-merge SemVer release preview in GEMINI.md (`8d96d06`)

## [0.11.1] - 2026-12-09

### Bug Fixes

- **graphics**: eliminate phantom sun specular leaks on water & Arwing wings (SSOT shadow/planar occlusion) (#63) (`50a082f`)

## [0.11.0] - 2026-12-09

### Features

- **water**: 3D Gerstner swell relief, Beaufort 4 whitecaps, 1:1 cloud shadows & TBDR mobile mesh cap (#62) (`bbe7145`)

### Bug Fixes

- **docker,security**: run all Docker containers non-root with cap-drop ALL and add CI guardrail (#61) (`b68ae07`)

### Documentation

- **explanation**: split replays & boot docs with dark-slate SVGs, live UI proofs & B7 (O0-O6) (#60) (`3e17a1c`)

## [0.10.1] - 2026-12-08

### Performance

- **boot,ci**: precompute boss/arwing SSOT hitboxes, accelerate procedural textures, time-slice audio prewarm, and add CI boot regression gates (#59) (`d11d61d`)

## [0.10.0] - 2026-12-08

### Features

- **graphics**: 2.5D dual-layer seamless 360° panoramic sky clouds (sky-dome-360-v3) + ADR-0016 (#57) (`6e42da2`)

## [0.9.0] - 2026-12-06

### Features

- **graphics**: Part 2 pyro hull/canopy PBR reflections & 3D cubemap debug cage (ADR-0015) (#56) (`e6e4d7e`)
- **graphics**: dynamic 360° Arwing hull/canopy reflections, debug view, calibrated roughnessMap & Hangar IBL (ADR-0015) (#54) (`97e4daa`)

## [0.8.0] - 2026-12-06

### Features

- **vfx**: volumetric PBR pyrotechnics pipeline (Lots Pyro-1..3) (#53) (`40c7fb8`)

### Documentation

- **gi**: document Ambient Cube (HL2) lighting, IBGI v2 binary format, and 4-fetch GPU storage (#49) (`6eb013b`)

### Other Changes

- **deps**: upgrade Three.js to 0.187.0, ESLint stack, and patch minimatch CVE (#50) (`d57369d`)

## [0.7.1] - 2026-12-04

### Performance

- **physics,replay**: deduplicate boss matrix updates and boss-only replay seek (Lot B P1+P3) (#47) (`7145234`)
- **graphics,audio**: zero-risk rendering, GC, and WebAudio quick wins (Lot A + C) (#45) (`f1f1b55`)

### Bug Fixes

- **audio,gpu**: harden Gecko/Floorp WebAudio channel layout, latency and WebGL renderer probe (#48) (`17889c9`)

### Documentation

- **readme,ci**: add visual control SVG layouts, scannable README and GitHub Pages VitePress deploy (#46) (`1ef4be4`)
- **readme**: add live o2switch prod status and deployed version badges (`750ff6a`)

## [0.7.0] - 2026-12-04

### Features

- **binary**: migrate replays, AI traces & heavy docs datasets to binary (IBR2/IBT1/ST4T/IBBH) (#44) (`7ddf1c5`)

## [0.6.0] - 2026-12-03

### Features

- **api,ci**: upgrade PHP runtime stack from 8.1 to 8.3 with native json_validate (`ec6b5cb`)
- **dx**: add automatic Taskfile deps:sync guard against package-lock drift (`f8cc99a`)
- **replays**: replace manual Sync with transparent auto-sync and local/soft-delete action (`976156c`)
- **api**: add migration 008 player soft-delete, replay filters/sorting & Admin Replays tab (`c247953`)
- **ui**: add My Replays modal with local/cloud consistency, 1-click sync, and input guards (`274634d`)
- **replays**: add IBR2 cloud client, deferred upload, offline outbox, and simVersion compat (`2292d15`)
- **api**: add migration 007 and centralized IBR2 replay endpoint (`25e3623`)
- **dx**: add zero-dep agent post-mortem analyzer (task postmortem) & fast-feedback SLA (`5754610`)
- **replay**: add YouTube-style settings popover with fine speed slider, presets & live opacity (`c94f4fc`)
- **ui,settings**: unify ultra-translucent HUD, touch & replay background opacity defaults (`21261b0`)
- **input,ui**: enforce universal Escape unwind across all screens, modals, submenus & overlays (`2d9691d`)
- **replay**: add deterministic campaign.reference.ibr2 builder and fast asciinema/agg demo pipeline (`b3e40fb`)
- **cli**: build zero-dep 4-tab IBR2 domain TUI with directional nav and ksv pivots (`b19eef9`)
- **replay**: add pure IBR2 domain analysis, tick SoA hex & binary anatomy module (`bbd8559`)
- **security**: add defense-in-depth Taskfile security suite and fast-check JS fuzzing (`8761fd3`)
- **session**: add provable AppSessionFSM (9 states), unify replay session glue, fix 5 mode deadlocks (`65a9af5`)
- **ui**: [WIP] redesign replay bar as VLC-style SVG transport deck and add start/end replay menus (`8086f3d`)
- **replay**: [WIP] add menu replay commands and recorder export/availability helpers (`1c91e72`)
- **ui**: add timeline scrubber, S1-S3 sector jumps, and .ibr2 export/import to replay bar (`5430357`)
- **replay**: add chunked silent forward/backward seek and IBR2 checkpoint persistence (`b1dd31a`)
- **replay**: add 192B binary sector checkpoints with PRNG/BGM state and boss reset fix (`32ba4a0`)
- **replay**: add zero-console replay playback bar and wire audio sync in main (`7aee690`)
- **audio**: sync WebAudio MIDI playback and crossfade to simTime with voice flush and S2 preload (`578609b`)
- **replay**: replace phase-0 spike with live replayRecorder, localStorage persistence, and task replay:last (`ab8b9ed`)
- **replay**: add IBR2 binary/gzip codec, CSPRNG run seed, and tick-boundary input queue (`63e1963`)
- **replay**: add fixed-tick visual sync and logical simTime BGM tracker (`a1592e5`)
- **telemetry**: redesign dashboard with graphite theme, tabs, filters, and pagination (`94214d4`)
- **video**: harden OBS CQP defaults and add single-command YouTube publish pipeline (yutu) (`73ae4fc`)
- **gring,arwing,labo**: proximity-reactive G-Ring energy, conformal electric ship shell & Labo 3D PBR/Bloom (`65ed089`)
- **telemetry**: track GPU architecture profiles and active AA/bloom/GI config (`6f2f1d9`)
- **graphics**: add GPU architecture profiles, auto-preset persistence, and F3 UI (`55d4e5c`)
- **physics**: refine scenery multi-OBB slicing to cut empty-air void (`3f5589b`)
- **physics**: sync 14 Arwing V2 multi-OBB hitboxes, worldSpecs anchors, and V2 unit tests (`b62a506`)
- **arwing**: integrate V2 swept-arrow model, PBR liveries, 3D hangar, and vector reticle (`2ee95f9`)
- **physics**: add geometry-derived multi-OBB fitter and hitbox sync (`bce7357`)
- **input**: achieve ISO control parity across DualShock 4, touch, AZERTY keyboard, and mouse (`79b30e8`)
- **graphics**: add fused HDR-safe FXAA 3.11, screen-space Specular AA, debug views, and ADR-0005 (`95ae44a`)
- **ui**: add dynamic briefing previews/descriptions and 100% keyboard menu navigation (`630fb78`)
- **ui**: spawn glowing transparent world-projected kill scores with magnetic homing & transparent LOCK glow (`964ba45`)
- **ui**: allow mobile portrait access to briefing, settings & reports and restrict rotate overlay to active flight (`812b5d2`)
- **app**: wire pause freeze, mission reports, and keyboard/gamepad/touch pause controls (`307410a`)
- **ui**: add pause controller, mission report telemetry, and live UI theme settings (`68e4bc8`)
- **graphics**: AAA regulated HDR sun disc, WebGL2 occlusion-queried flare & Diataxis docs (#5) (`0dbbcc5`)
- **ui,gi**: add lazy F7 GI Inspector, F3 GI controls & IBGI head preload (`cb728e0`)
- **gi**: integrate 0-ms prebaked curvilinear uGiSliceLut GI into PBR pipeline (`f16fc96`)
- **gi**: add IBGI v1 binary codec, offline baker & prebaked S1-S3 asset (`2590ad4`)
- **labo**: wire Option A triangle BVH probes & BVH/mesh/emissive debug layer in ST4D 3D viewer (`ec248c0`)
- **gi**: add Option A real Three.js triangle BVH extractor, SSOT emissive baker & benchmark (`a58fc62`)
- **core**: add flat typed-array triangle BVH with backface raycast and exact Voronoi SDF (`39444d5`)
- **labo**: add C8_ZERO_BLOCK 5x4x32 GI probe lattice & hide fly-mode center sphere in ST4D viewer (`d179716`)
- **gi**: add headless GI probe placement benchmark & optimizer (task gi:bench:placement) (`445e19c`)
- **telemetry**: track app_version, git_sha, and release_id via SQLite migration 004 and breakdown views (`2b303a3`)
- **ui**: display runtime build version in start screen, F2 profiler, F3 settings, and bgm.html (`076494b`)
- **version**: add SemVer 0.5.0 SSOT generator, hybrid version.json, deploy hooks, and release CLI (`9ab3c68`)
- **water**: add Thales height-aware 3-pass reflection blur pyramid, camera-basis waves, and Laptop+Redmi A/B benchmarks (`3bdb66c`)
- **water**: harmonize S2 ochre river foam, soften collars, and add S3 wet-shore sand band (`be52aa2`)
- **water**: add zero-DC capillary waterline wetness band on scenery and pillars (`bd81076`)
- **water**: add alpha height-encoded contact-hardening and dual sky/object reflections (`ad80894`)
- **graphics**: add centralized GpuResourceManager, SSOT gpuBudgets, shader duplicate audit, and task audit:gpu (`0240619`)
- **debug**: add water penetration debug view, F3/F2 telemetry and WebGL2 probe (`56ee7fe`)
- **graphics**: add zero-FBO water penetration refraction, rooster-tail & ripples (`1fd8b59`)
- **graphics**: add physically-based lazy planar water reflections (`5421d96`)
- **telemetry**: replace native tooltip with wa-tooltip and add expandable 12-bucket SVG histogram panel (`69fe35f`)
- **telemetry**: migrate telemetry dashboard UI to self-hosted Web Awesome 3.15 components (`0f15b3f`)
- **telemetry**: add versioned SQLite migration runner (001-003) and drop redundant raw_json column (`a0e770e`)
- **telemetry**: enrich hardware/browser/network/battery probes with idempotent SQLite v2 migration (`d2bb47d`)
- **telemetry**: add anonymous session profiling with layered PHP/SQLite API, CSP dashboard, CLI report, Docker E2E, and Semgrep audit (`54e84df`)
- **perf**: drive benchmark and profiling suites with high-action 100%-human replay cuts (`c5db228`)
- **debug**: show texel spread equivalent alongside Poisson Rad scale in F6 inspector (`7c9b6c0`)
- **debug**: add clutter-free F6 Shadow Role View and live pass participation census (`5998b54`)
- **shadows**: make dynamic water VFX shadow receivers ISO with foam collars and add Shadow Policy SSOT lock (`464dce2`)
- **vram**: add GPU/VRAM audit engine, CI budget/waste lock, F2 shadow/VRAM profiler, and strip unused 2D RT buffers (`c78d2b4`)
- **debug**: add lazy F6 Shadow Inspector with deterministic 60Hz clock, hierarchical Min/Max micro-patches, and WebGL2 probe (`1e4d368`)
- **graphics**: add periodic static shadows, 1-DC low-poly boss shadows, and stratified Poisson IGN PCF (`2c1c8f5`)
- **vfx,physics**: add 10-port 6-DOF Arwing RCS thrusters and screen-space air-blast refraction (`6104444`)
- **vfx**: add barrel roll motion-vortex shield and screen-space refraction/diffraction (`41fec20`)
- **controls**: add Star Fox wing banking (A/E, Q/E, LB/RB) and double-tap barrel roll (`4506371`)
- **video**: replace custom CDP recorder with isolated OBS Studio 1080p60 VA-API instrumentation (`a610e33`)
- **graphics**: implement 3-layer hybrid PBR ambient occlusion (ORMH, Bunnell vertex AO, instanced contact AO) (`9db0cc2`)
- **debug**: add zero-GC F4 physical water-entry footprint overlay and water VFX tests (`80a8fc0`)
- **boss,physics**: add S2 Goliath blade/death river splashes and S3 Boa emergence/articulated death collapse (`99f9d19`)
- **water,audio**: add 1:1 physical splashes, unified horizontal enemy wakes, and spatialized splash SFX (`8290308`)
- **water**: add Arwing V-wake spray VFX and fix raft collar Z-clipping (`1a6f3c6`)
- **graphics,entities**: add animated breaking-wave obstacle collars, turquoise shallow halos, boss hull surf, and hydrofoil enemy wakes (`fd1bde1`)
- **graphics,core**: upgrade ocean/river shader (v4) with 3-octave normals, Worley foam atlas, turquoise SSS, and waterSurface SSOT (`269c8b0`)
- **gameplay,graphics**: add continuous anchored boss approach (S1-S3) with C1 Hermite braking and play:reveal inspector (`10cdf71`)
- **graphics,gameplay**: add SSOT zero-alloc horizon spawn ingress for all 9 enemy classes and G-Rings (`c3d5177`)
- **graphics,entities**: apply IGN horizon dissolve (240-306m) across all enemy, G-Ring, and boss reveal materials (`6b6092f`)
- **ui,replay,st4d**: add F5 SF6 analysis overlay, 4-column pilot pipeline SVG, lazy traces, and replay:watch task (`9faf203`)
- **boot,ui,docs**: add splash screen, attract-mode campaign replay, boot profiler, optimizations, and Diataxis docs (`7c2726c`)
- **replay**: add 100% human solver, desktop/ADB replay player, video capture, and Redmi benchmark (`5762461`)
- **combat**: add zero-draw-call enemy dismemberment shader and 3D fragmentation debris (`01b5e5d`)
- **physics**: add enemy structural decomposition SSOT and OBB limb detachment (`3aa4c5a`)
- **ui,audio,input,gameplay**: add zero-reflow HUD airframe SVG silhouette, procedural shear/repair SFX, haptics, and squadron damage comms (`ed81f67`)
- **docs**: add live Arwing structural damage, cascade shear, and radial debris explosion animations to 3D Labo inspector (`b4b58da`)
- **graphics,entities,gameplay**: add zero-draw-call GPU Arwing part masking, scorch shading, fracture stubs, clean wing mesh, and 3D debris pool (`f24fd84`)
- **gameplay,physics,st4d**: add localized 7-part Arwing structural decomposition, shock matrix, and handling degradation (`70237d5`)
- **vfx,audio**: add cold armor ricochet sparks, oblique tracers, throttled soft SFX, and reticle feedback (`3aae269`)
- **ci**: add predictive human gameplay feasibility sim, CI gates, and ST4D docs (`267b8a3`)
- **physics**: unify SSOT boss hitboxes, orient Goliath frontward, and clear Boa coils (`efb6400`)
- **physics,gameplay,debug**: add multi-zone animated OBB hitboxes for all 9 enemy classes and fix S3 baseScale (`65a4df5`)
- **physics,gameplay,debug**: add multi-zone animated OBB hitboxes for all 9 enemy classes and fix S3 baseScale (`9b00ea6`)
- **physics,debug,docs**: decompose Arwing into 8 compound OBBs and stitch continuous F4 trajectory tubes (`c1e8407`)
- **debug,docs**: remove F4 tube internal discs, add temporal opacity curve, and color-code obstacle classes (`c8d5173`)
- **physics,gameplay,st4d**: add typed collidable scenery classes with dynamic recoil across Sectors 1-3 (`d74fcd8`)
- **graphics**: add 360-degree multi-biome panorama envmap and 3D vista rings (`fd6e0fa`)
- **fsm**: add pure SSOT game FSM in src/core/gameFsm.js and remove dead levelTransitionTimer (`0b2e692`)
- **gameplay,ui**: add phase invulnerability grace, fix stage godmode leak, lock boss transition weapons, and reset worldSpeed on retry (`6aae83c`)
- **gameplay,ui**: overhaul playerDeath plunge sequence, diegetic game over, and no-store play server (`775fc1d`)
- **gameplay,graphics**: add multi-axis impact screen shake, ship jolt, and Boa knockback (`280cac0`)
- **input,app**: add HAPTIC_IMPACT outbox event and dual-rumble waveform (`7559b93`)
- **st4d**: smooth Surface Nets isosurfaces, contour isolines, and exact OBB/AABB collision-plane zones mortes (`b2c1e9f`)
- **docs/st4d**: audacity 0/1/2-slice A-B selection, orange slice B quad and live playback range dimming (`bea7beb`)
- **st4d**: add ST4D telemetry pipeline, 3D viewer and CI/Taskfile integration (`76fd49d`)
- **physics**: centralize PhysicsEngine, Boa kinematics and normalized SAT/MTV OBB-AABB solver (`33aee58`)
- **docs**: add CTM Mermaid pan/zoom viewer, fix vitepress dev elkjs pre-bundling, and add docs E2E suite (`19310c0`)
- **deploy**: switch o2switch to atomic releases with docs/ publication and brave default (`b563073`)
- **input**: add roll buffer, dual-rumble gamepad haptics, analog triggers and AZERTY layout labels (C5) (`eda70bc`)
- **gameplay**: add barbette muzzle ramp telegraph, hit-flash pulse and gunship rotor spin (C4) (`e76d860`)
- **audio**: add steal-oldest voice eviction, devicechange recovery, and preset graph rebuild (`b8fb630`)
- **transitions**: add TransitionDirector, boss orbit warp-in, whiteout swaps and sector retry (`8ad6fb5`)
- **audio**: add BGM crossfade bus, approach/victory stingers and comms ducking (`2ca2e49`)
- **gameplay**: add articulated animations and bio-mimetic wave patterns for Level 3 mechs (`469c82a`)
- **entities**: add custom Amazonian flying/river mechs (Mecha-Toucan, Mecha-Ara, Mecha-Caiman, Mecha-Spider) (`87b0617`)
- **bench**: dynamic stage discovery and 5x6 mobile matrix run (`f7e1ec9`)
- **gameplay**: integrate Sector 03 Amazon biome, waterfall drop, enemy pool wiring, Mecha-Boa AI, and HUD (`64f22ed`)
- **entities**: add Amazonia jungle scenery (banks, carbets, rafts, waterfall), jungle squadrons, and Mecha-Boa boss (`32f0436`)
- **graphics**: add Guiana flora/bark/boa procedural maps, terrain/wood materials, and Amazon river reflection shader (`f78dcc1`)
- **audio**: add Donkey Kong Country-style SNES synth instruments and Sector 03 BGM scores (`60b4d77`)
- **perf**: archive mobile ADB benchmarks in SQLite, add VitePress dashboard and workflow docs (`f2fcc65`)
- **audio**: add Titania and Titania Boss BGM scores for Sector 02 and Goliath boss (`ec2f75c`)
- **entities**: redesign Arwing MK-IV 3D model with Star Fox Zero/2026 G-Diffuser blades and yellow wingtips (`fc9e842`)
- **audio**: add PeriodicWave synthesis, physical percussion modeling, and pinna 3D spatialization (`204f55e`)
- **boss2**: add HDR weak-point glow, periodic central plasma beam, and Direct Goliath Boss [4] shortcut (`9fc4275`)
- **audio**: integrate Asteroids & BossBGM01 MIDI scores with multi-track mixer, 3-band EQ, and boss beam SFX (`38d785a`)
- **ui**: expose WebAudio mixer controls in F3 settings and live voice/latency profiling in F2 (`1d0d9dc`)
- **audio**: add dedicated sub-bass bus, ducking, 3-layer SFX, and 3D air-absorption spatialization (`767d5c5`)
- **input**: add full keyboard-only controls for menus, combat, audio and photo orbit (`e21a096`)
- **level2**: add Red Canyon biome, Goliath boss and attack patterns (`e52e244`)
- **ui**: add fullscreen viewport manager, mobile shell, touch HUD and MOBILE preset (`e3b0dd3`)
- **input**: add steering, actions, haptics, gamepad, touch controls and device probe (`502d46b`)
- **audio**: overhaul procedural Web Audio turbine, combat SFX & 16-bar synth-brass BGM (`cf7fa8e`)

### Performance

- **arwing**: replace exp/pow/trig in energyShell shader with fast polynomials (`aec5ee0`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G matrix for Arwing V2 + multi-OBB (`0f839bd`)
- **deploy**: add Rolldown prod bundle, immutable cache, and pre-compressed .br/.gz for o2switch (`24315b0`)
- **postfx**: zero-realloc DRS, Dual-Kawase 2-mip mobile bloom, honest 1% low & ADR-0006 (`0dc5bcb`)
- **ui**: eliminate per-frame Blink HUD layouts, in-place Text updates & CSS containment (-87% layouts, +20% 1% Low) (`220d928`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G perf:matrix A/B campaign (`4679522`)
- **graphics**: precompile shaders against HDR target and strip unused basic VBOs (`f5569e1`)
- **audio**: switch mobile latencyHint from playback to balanced (-73% Android latency 421->116ms with 0 underruns) (`1c7e7c4`)
- **s3,gpu**: halve S3 triangles, upgrade & batch waterfall, instance Mecha-Boa spine (-64 DC), shrink Mobile IBL (-6.3 MB VRAM), and sync Diataxis docs (`7bface9`)
- **shaders**: eliminate 21 duplicate WebGL2 programs, share waterfallMat via gpuManager, and enforce strict 0-dup audit:gpu (`2267a4b`)
- **water,docs**: add low-poly S3 planar reflection proxies (-70.5% GPU, -78.7% tris) and dedicated A/B report (`1467a5d`)
- **ci**: decouple build-docs/qa jobs, parallelize e2e_docs dev+preview, and shard e2e_desktop 1:1 with warm shader cache (`3115422`)
- **boot**: accelerate procedural texture/AO/sky CPU build and tune MOBILE texel budget (B4) (`5abee3c`)
- **boot**: lazy-load debug tools and Sector 2 BGM, expand modulepreload (B3) (`0085a0c`)
- **boot**: eliminate Wave 2 shader freezes and Play-click WebAudio stall (B1+B2) (`2048ae2`)
- **bench**: extend boot profiler with first-75-frames, play-click CPU, IO & VRAM telemetry (`cfdb396`)
- **bench**: add 24-point cross-platform GPU L1/L2 texture cache benchmark and data-driven SVG chart generator (`010e08d`)
- **shadows**: tighten light frustums across static periodic and dynamic boss passes (`ad97e36`)
- **shadows**: add Depth Clamping, 2D OBB Rotating Calipers arena fit, RedFormat VRAM, adaptive PCF, and S1-S3 fixes (`3b38a1b`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G matrix run for 6-DOF RCS propulsion (`abbd980`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G matrix run for wing-bank and roll VFX (`1f6de10`)
- **security**: make local gitleaks scans incremental (<0.25s) and skip binary/vendor/duplicate dist blobs (`fbbb7e5`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G A/B matrix for 3-layer AO (`0421326`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G A/B matrix for water VFX, enemy wakes, and Boss S2/S3 (`0fe519c`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G A/B matrix for Lot 2 animated water collars (`c326f81`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G A/B matrix for Lot 1 water surface overhaul (`572c4f9`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G A/B matrix for horizon ingress and continuous boss approach (`bf337eb`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G A/B matrix for F5 SF6 analysis overlay (`bba84d6`)
- **graphics**: time-budget sync Wave-2 shader precompile and document Firefox/WebAudio backlog (`952bbf9`)
- **bench**: archive Redmi Note 13 Pro+ 5G A/B matrix for enemy destruction and VFX polish (`71bf4d4`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G perf:matrix run for Ship Decomposition Lot 3 (`04d7ea0`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G perf:matrix run for Ship Decomposition Lot 2 (`3256400`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G perf:matrix run for Ship Decomposition Lot 1 (`7d2a031`)
- **benchmarks**: archive cold-start Redmi Note 13 Pro+ 5G perf:matrix run (`d50bff1`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G perf:matrix run for corridor culling Option A (`a07371d`)
- **physics,st4d,ci**: make bank scenery pure visual, cull out-of-corridor obstacles, and lock zero-waste in CI (`eda0978`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G perf:matrix run for Lots 1-4 (`1b6539a`)
- **graphics,entities**: instance corridor scenery and add IGN horizon dissolve to eliminate popping (`4d1b1ff`)
- **docs,st4d**: convert gameplay screenshots to WebP, serve ST4D telemetry statically, and silence lazy chunk warning (`6367c47`)
- **benchmarks,docs**: archive Redmi Note 13 Pro+ 5G 5x6 A/B matrix after FSM SSOT refactor (`b85ecda`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G 5x6 A/B matrix after death & transitions overhaul (`27e0be0`)
- **ci,taskfile**: add change-scoped qa:fast gate, sequential qa, and concurrent E2E verify (`c90b072`)
- **benchmarks**: archive Redmi Note 13 Pro+ 5G audio optimization 5x6 A/B matrix (`d9113e4`)
- **audio**: eliminate mobile WebAudio underruns, active-score bus routing, shared vibrato LFO and click-free voice stealing (`75cfc61`)
- **benchmarks**: archive post-refactor Redmi Note 13 Pro+ 5G matrix run (`a891326`)
- **ci**: parallelize QA/E2E pipelines, share toolchain caches, and reuse docs artifact (`9e52828`)
- **docs**: pause offscreen Three.js viewers and dispose GPU resources cleanly (D1) (`bb4363f`)
- **render**: use fast bloom on balanced, non-MSAA rt2, bidirectional res scaler, PC anisotropy and shadows (C5) (`90dfc5f`)
- **render**: instance fireball pool and L3 jungle banks and precompile shaders at boot (`e2e8737`)
- **p0**: apply Phase A audio/render/HUD/input fixes and archive 5x6 A/B matrix (`b17bc73`)
- **mobile**: add MOBILE preset, HUD dirty-check, and CDP/ADB profiling suites (`a2ef327`)
- **entities**: pre-merge static 3D meshes, freeze matrices, and optimize InstancedMesh projectile uploads (`061c015`)
- **graphics**: fuse AgX tone-mapping into CinematicLensPass, fix POM TBN, and enable normal mipmaps (`98f2753`)
- **arena,gfx**: add pre-allocated Arena pools, offscreen culling, baked clouds & boost flight speed (`cf45d43`)

### Bug Fixes

- **deploy,api**: move o2switch releases off-webroot to ~/iron-bastion-releases (I-1) (`d2aed74`)
- **deploy,dx**: add post-swap auto-rollback, safe dry-run release CLI, Three.js parity & engines.node (`f150ef5`)
- **api,telemetry**: guard concurrent SQLite migrations inside IMMEDIATE tx & align telemetry fetch credentials (`0aad525`)
- **docs**: pre-bundle three postprocessing addons in VitePress optimizeDeps (`108a69a`)
- **ci**: harden e2e_docs dev 504 reload, Chrome profile rmSync retries & Google Fonts net blips (`82d946d`)
- **replays,cd**: send same-origin credentials for host WAF cookie & recycle lsphp with SIGTERM (`774a9f8`)
- **api**: guard replays table creation in migration 008 for legacy v7 prod DBs (`67ea960`)
- **ui**: deduplicate replay surface alphas, align GLASS token (0.23), scope mobile comms & guard menu sync (`e31ca33`)
- **cli**: prevent TUI line wrap with truncateAnsi and show repo-relative paths (`d45368b`)
- **ci**: handle Chrome ERR_CERT_VERIFIER_CHANGED without requestUrl and raise 3D labo E2E timeout (`39895a8`)
- **security**: harden settings prototype lookups, PHP SQL/redirect guards, and .htaccess headers (`b8f4c8d`)
- **cli**: replace raw Node stack traces with actionable hints in scripts/inspect_ibr2.mjs (`161112d`)
- **security**: harden IBR2 binary/checkpoint/file ingestion, transactional import, and engine coupling (`630dbae`)
- **sim**: eliminate nondeterminism and cross-run state leaks for 60Hz replay (`aa87a06`)
- **telemetry**: harden server auth, SQLite storage, HTTPS rules, pagination, and CI/CD parity (`7a1a87e`)
- **deploy**: bundle dashboard Web Awesome assets to prevent o2switch 429 and fix lsphp OPcache reload (`0b01032`)
- **deploy**: copy vendor/webawesome into dist/ for telemetry dashboard (`18bf7bb`)
- **video**: sanitize angle brackets in YouTube description for API v3 (`40a0dfc`)
- **replay**: clear transition veil, banner, vignette, and exposure pulse after silent cut seek (`a4526fd`)
- **bench**: enforce Brave 120Hz on Android ADB scripts and archive 120Hz Redmi matrix (`f693f0e`)
- **ci**: restore test:e2e:controls task in Taskfile.yml and verify (`c941b0d`)
- **ui**: replace innerHTML with DOMParser in reticleOverlay for static security gate (`2a35cb5`)
- **ci**: ignore transient Chromium ERR_CERT_VERIFIER_CHANGED on external Google Fonts in CDP harness (`c6993d4`)
- **ci**: sync boss-label during corridor flight and refresh ST4D manifest line refs (`f4c6e06`)
- **camera**: recompute camera FOV on aspect/orientation resize when focal length is cached (`c344759`)
- **camera**: interpolate 120Hz focal length, arbitrate Photo/F6 OrbitControls and fix F6 rewind (`a3cf7fc`)
- **gi**: add IBGI v2 dual-regime boss arena GI, SSOT phase anchors & clean F7 BVH lines (`3dab13c`)
- **gi**: fix F7 debug shader defines, phase lock at intensity 0 & rationalize F3/F6/F7 UI (#6) (`16f8a98`)
- **docs,labo**: sort benchmark dashboard runs, fix ST4D InstancedMesh leaks & sync GI/shadow docs (`2da8a53`)
- **determinism,settings,deploy**: restore boss visuals in debugApi, clamp GI settings & check GI asset (`7e44354`)
- **gi**: harden IBGI parser bounds/checksum, bake-param hash & NEE-only emissives (`7235587`)
- **gi**: zero-GC update, 32 KiB GPU pair, YCoCg ΔE, Δ vs Hemi & read-only BVH (`a3dbcf1`)
- **ao**: eliminate stretched S2 bridge underside AO band via X-span loft and metric UVs (`2cf51ac`)
- **loft**: add planar end-cap UVs and applyMetricBoxUvs helper (`4d8335e`)
- **ao**: remove redundant boss Contact AO blobs and clip submerged entities (`19fdcb9`)
- **scripts**: harden Android ADB orphan tab cleanup and add desktop Vulkan matrix runner (`e7b16a6`)
- **graphics**: restore anchored boss fractional interpolation before physics ticks (`e6227f0`)
- **loop,graphics**: restore render-only boss ingress offset before physics steps (`571c0a9`)
- **shadows**: widen static shadow backface cutoff to prevent sun-elevation light leaks (`2bcdcbc`)
- **benchmarks**: rebuild full 35-run history in docs/data/benchmarks-history.json (`0467e9e`)
- **audio**: release _prebaked PCM leak, fix 120s preset-switch clock deadlock, disconnect pruned voice buses, add dispose(), audio_budget lock, and mobile docs (`8dc2055`)
- **graphics**: add analytical box-filtered AA for debug grids and checkerboards (`f37d579`)
- **gameplay**: add heavy-mass ballistics, water impact & core burst to boss debris (`57150b4`)
- **telemetry**: reload lsphp OPcache on deploy, add local Docker dev server, and full-width syntax-highlighted JSON row (`00794f7`)
- **shadows**: clamp periodic 355m shadow projection to active corridor Z span [-314, +46] (`eb21a7a`)
- **ci**: resolve incremental gitleaks allowlist paths and pipeline SwiftShader touch swipe (`f8e8b91`)
- **replay**: adapt human pilot boss beam/boa dodging and re-solve 100% campaign replay (`e4cd38d`)
- **ci,deploy,haptics**: enforce CDP HTTP>=400/Log error gates, ship replays to o2switch, and guard vibrate activation (`38bda1c`)
- **vfx**: use per-boss exact subpart debris and arcade hit-flash with critical fissures (`a23f8ff`)
- **vfx**: hide speedLines when forward Z scroll is zero in boss arenas (`8ecb9eb`)
- **gameplay**: halt scenery on GAME_OVER, drain fleeing entities, and anchor crash camera (`ffc99fb`)
- **e2e**: dispatch touch swipe down/move back-to-back without inter-frame delay (`0868920`)
- **e2e,ci**: replace magic E2E sleeps with rAF/state waits, raise CDP timeout, and serialize CI shard runners (`5b2beb9`)
- **deploy**: sort o2switch releases by ISO timestamp and never prune active release (`936772d`)
- **gameplay**: release active G-rings on boss transition and sector entry (`2007d88`)
- **st4d**: derive manifest sourceRoot from package.json name instead of checkout folder (`4fa8c87`)
- **cd**: force IPv4, extend SSH ConnectTimeout to 15s and preserve SSH diagnostic stderr (`7f8d63b`)
- **ci**: isolate DOCS_BASE per VitePress mode in e2e_docs (`34bc657`)
- **audio-ui,docs**: align Nova Bomb API, BGM BPMs, model count and benchmark scenario link (D1) (`5063b14`)
- **settings**: persist preset immediately before composer rebuild and archive Android matrix run (`b7bbed9`)
- **deps**: resolve minimatch and picomatch CVE advisories via npm overrides (`063ba27`)
- **audio**: disconnect finished WebAudio voices, isolate BGM ducking, and prune dead synth code (`d23e29f`)

### Refactoring

- **core**: unify world specs, combat anchors, water SSOT, and GI palette (`9a32675`)
- **arch**: add ProfilerProvider, wire Dual-Channel bootstrap, and lock UI/Engine ESLint boundaries (P3) (`897a63b`)
- **arch**: introduce AppCommandBus, AppController, UiShell, and keyboardLayout SSOT (P2) (`5f4bb28`)
- **ui**: isolate end-screen, sector-banner, and photo-overlay DOM from engine/gameplay (P1) (`ea0b87b`)
- **arch**: decouple UI settings via domain SettingsStore and closed engine facades (P0) (`a54272a`)
- **camera**: extract SSOT cameraSpecs and CameraDirector with C2 boss close-up arc (`52abad3`)
- **graphics**: share basic-material dead-VBO inspection between stripper and vramAudit (`ca08383`)
- **gi,docs**: rename uGiSpineLut/spine/spline to uGiSliceLut/axis/curvilinear (`37ac9b7`)
- **water**: restore legacy ocean-ggx-v3 surface while retaining foam atlas for water VFX (`808d506`)
- **test,e2e**: use event-driven Chrome DevTools readiness, single-browser docs E2E, and seeded PRNG (`ed1eebb`)
- **app,graphics,ui,input**: consume SSOT FSM capabilities across all layers and enforce static SSOT invariant (`895a439`)
- **gameplay**: route simulation, transitions, combat, boss, sector, and photoMode through SSOT FSM (`e66c0a9`)
- **engines**: centralize GraphicEngine, AudioEngine and F4 debug overlay with ESLint layer boundaries (`f9ed984`)
- **design**: centralize palette tokens and offline font stacks (C4) (`3956b73`)
- **sim**: split physics into 6 subsystems wired via allocation-free Outbox (`273b5c3`)
- **arch**: enforce layer boundaries and relocate loop, worldArenas, keyboardMouse, debugApi (`6973056`)
- **soc**: modularize ES modules, vendor Three.js r170 + CDN fallback, harden .htaccess & deploy o2switch (`5522247`)

### Documentation

- **governance**: add MIT LICENSE, SECURITY.md & SemVer versioning rules in GEMINI.md (`38ad62a`)
- **ci**: sync CI/CD how-to (SIGTERM, 18 HTTP checks, 14d retention), ADR-0010 note & README badge (`8c45fc0`)
- **replays**: document SHA-256 00..ff sharding, Tiger Protect credentials, lsphp SIGTERM & migration 008 guard (`a05ada0`)
- **replays**: sync ADR-0012, all 4 Diataxis quadrants & GEMINI.md E2E video proof rule (`430b0f9`)
- **replays**: sync ADR-0012 and all 4 Diataxis quadrants for Lot 2 cloud replays (`88de098`)
- **adr**: add ADR-0012 centralized IBR2 replay storage and quotas (`ddcdf4f`)
- **dx**: add Diataxis agent post-mortem & domain prompting How-To playbooks (`221af2c`)
- **ui**: sync Diataxis controls, design-system tokens & Redmi/desktop WebP visual proofs (`2a6d676`)
- **replay**: embed animated IBR2 TUI demo (.cast + .gif) in Diataxis guide and VitePress E2E (`adec211`)
- **replay**: add interactive IBR2 TUI guide and sync RFC, Taskfile & VitePress E2E (`1f40459`)
- **security**: sync Diataxis reference, CI how-to, and ADR-0010 for security suite (`020a86c`)
- **security**: document IBR2 defense-in-depth locks and sync Kaitai spec (`e8b70d4`)
- **replay**: add normative IBR2 RFC, Kaitai Struct specs, executable CI conformance, and task replay:inspect (`c42b5ba`)
- **replay**: document player personas, localStorage isolation, and dated Redmi verification (`ec5df82`)
- **architecture**: [WIP] document replay suites history, session-modes audit, and provable AppSessionFSM target (`cb3bc6b`)
- **replay**: [WIP] sync Diataxis docs for Suite 4 replay menus and prod verification (`821d59d`)
- **replay**: document 192B sector checkpoints, chunked seek, and timeline UI across Diataxis docs (`f6e278c`)
- **replay**: document simTime WebAudio sync and replay playback bar across Diataxis docs (`4915055`)
- **replay**: add ADR-0011 and sync Diataxis docs and ST4D manifest (`06c4500`)
- **physics**: sync Diataxis 4 quadrants, ADR-0007, and ST4D telemetry (`76743b5`)
- **presentation**: add visual ST4D (Omega) cartography slide with 3D Labo, pipeline SVG & F4 overlay (28 slides) (`7ed8bc3`)
- **presentation**: add visual FXAA/SpecAA & Dual-Kawase vs Gaussian slides (27 slides) (`de441e1`)
- **arch**: document Dual-Channel UI/Engine architecture across Diataxis quadrants & ADR-0004 (`013df52`)
- **ui**: sync Diataxis reference, architecture & ADR-0003 with keyboard nav, previews, magnetic score & portrait menus (`eb34376`)
- **ui**: add Diataxis Deep Flight design system reference, Blink perf explanation, audit how-to & ADR-0003 (`6775944`)
- **camera**: add Diataxis guide, ADR-0002, interactive 3D Cinematics Labo and viewer rules (`1c8a0c9`)
- **ci**: version RPi4 zero-RAM CD poller and sync Diataxis CI/CD & roadmap docs (`c0ee17d`)
- **readme**: document precomputed IBGI v1 GI, F7 inspector, CI replay locks & multi-platform benchmarks (`a87e87e`)
- **gi**: add timestamped Vardis radiance-field analysis and roadmap plan (`0586d1c`)
- **benchmarks**: archive post-review Redmi Note 13 Pro+ 5G perf:matrix (2026-11-27T16-53) (`a153a18`)
- **gi,benchmarks**: sync GI spec, archive Redmi perf:matrix & track Mali-G610 mitigation TODO (`d874aaf`)
- **gi**: sync Diataxis docs, F7/Taskfile references and ST4D manifest (`c2ac71a`)
- **ao**: document metric box UV invariant and S2 bridge AO fix (`7ea5776`)
- **gi**: document Option A real-triangle BVH audit, ST4D BVH debug layer & A/B results (`4401aef`)
- **gi**: document Ω-anchored probe placement, literature metrics, J_v2 & C0-C8 A/B results (`ccbead9`)
- **benchmarks**: archive Redmi + Workstation runs and add multi-platform evolution dashboard (`98a16e6`)
- **roadmap**: track render-to-physics determinism and CI replay locks (`c914b4a`)
- **version**: add VitePress navbar version badge and document versioning workflow (`ae7cb58`)
- **readme,index**: sync README and docs index with all 22 Diataxis pages (`2f25669`)
- **vitepress**: enable compile-time MathJax SVG equations and update water CGX & A/B reports (`01293c3`)
- **water**: add formatted A/B visual report with DIFF x6 plates in VitePress portal (`f47a5c1`)
- **water**: document contact-hardening reflections, zero global refraction decision, and waterline wetness (`de657d7`)
- **diataxis**: document analytical grid AA, water debug views and probes (`c128b2a`)
- **diataxis**: document boss heavy-mass debris, water reflections & penetration (`95830ad`)
- **boot**: record B0-B4 empirical boot, Wave 2, CPU & VRAM A/B results (`ad96d55`)
- **boot**: document empirical boot/first-frames audit and B0+B1+B2 A/B results (`828c94a`)
- **perf**: document replay-cut benchmark strategy and 6-stage action slices (`8449812`)
- **shadows**: document periodic Z-span clamp and B5 rear phantom shadow post-mortem (`e224d00`)
- **perf**: document GPU texture cache locality study, dense Sweet Spot curves, and profiling methodology (`b1c3746`)
- **shadows**: add illustrated Diataxis guide for F6 Shadow Inspector, Role View, and F2 profiler telemetry (`62a4fea`)
- **shadows**: document exhaustive shadow caster/receiver/AO matrix and water VFX shadow reception (`2a1a710`)
- **diataxis**: align shadow frustum optimization, F6 inspector, and VRAM governance across Diataxis docs (`128b857`)
- **shadows**: document F6 Shadow Inspector, OBB/Depth Clamping, VRAM lock, 4-predicate matrix, and Redmi A/B benchmarks (`b261196`)
- **diataxis,labo**: document 6-DOF RCS thrusters, air refraction, damage coupling and 3D inspector (`6f1fb81`)
- **diataxis,st4d**: sync wing-bank/roll constants, Arwing inspector vortex, and controls guides (`dccfb3b`)
- **diataxis**: add OBS Studio, video encoding post-mortem, and Google OAuth/yutu YouTube guides (`aac5ac0`)
- **diataxis**: document OBS Studio recording pipeline, VBR 12 Mbps profile, background mode, and A/B benchmarks (`7496167`)
- **diataxis**: align README, roadmap, how-to profiler, and cross-links for AO and Water (`cd12367`)
- **diataxis**: add dedicated AO & Water guides, live texture map galleries, Labo 3D AO controls, and screenshot lightbox (`966f608`)
- **diataxis,st4d**: document water VFX, enemy wakes, Boss S2/S3 water physics, and F4 footprints (`fcd0d7c`)
- **diataxis**: document updated human pilot mechanics and play:reveal inspection workflow (`718b3d5`)
- **diataxis,e2e**: document continuous boss approach & horizon ingress A/B benchmarks and update transition E2E timing (`ca16b58`)
- **explanation**: add dedicated human pilot & 100% solver architecture page with Boss S1 case study (`96e85f4`)
- **st4d,qa**: render reference specs dynamically from SSOT probes and add CI doc-drift lock (`bbb7e31`)
- **labo**: add interactive enemy dismemberment and 3D fragmentation preview with ST4D sync (`c4c85be`)
- **st4d,roadmap**: export shipDecomposition ST4D manifest, complete Diataxis decomposition docs, and lock full verify (`b12d6bc`)
- **st4d,benchmarks**: document 360 backdrop and horizon dissolve with Redmi 5x6 A/B archive (`51fe811`)
- **st4d**: sync st4d.constants.json line offsets after G-ring fix (`ef473b9`)
- **diataxis,st4d**: expose FSM manifest in ST4D, add FSM explanation page with WebGL2 proofs and A/B benchmarks (`ebd1133`)
- **diataxis,st4d**: document phase invulnerability, weapons hold, laptop/Redmi A/B metrics, and sync ST4D (`018969b`)
- **diataxis,st4d**: sync ST4D manifest and document multi-axis impact shakes & haptics (`2179647`)
- **diataxis**: document mobile WebAudio optimizations, latencyHint trade-offs and A/B benchmarks (`8b0a44e`)
- **st4d**: document 0/1/2-slice Audacity controls and GPU range dimming (`85649e4`)
- **diataxis**: document 3-engine architecture, SAT/MTV physics SSOT, ST4D and benchmarks (`f28e299`)
- **roadmap**: mark D4 GitHub Actions CI/CD and atomic CD verified (run 44537076947) (`2ccd9d1`)
- **diataxis**: restructure documentation by quadrant with single Taskfile reference and isolated labo/ (D3) (`62859fc`)
- **roadmap**: record C3 local/Redmi A/B benchmarks and mark C3 complete (`6facc14`)
- **roadmap**: record Phase C2 A/B Redmi audio findings and mark C2 complete (`95fc6ee`)
- **bench**: archive C1 transition/matrix runs and update action plan (`23ddc83`)
- **roadmap**: add calibrated P0/P1/P2 action plan and progress tracker (`ba57a8d`)
- **level3**: update interactive 3D viewers and architecture guides for Sector 03 Amazon and Mecha-Boa (`152a5be`)
- **audio**: add 4-score BGM sequencer to Three.js 3D acoustic stage and update audio docs (`dd2356b`)
- **entities**: add Three.js CAD exploded-view Arwing inspector and update 3D model docs (`5eadb94`)
- **audio**: add interactive Three.js 3D acoustic stage and document spectral/spatial synthesis (`9320972`)
- add audio-engine & mobile-performance guides and live 3D biome/prop viewers (`4f097ae`)
- **audio**: document WebAudio voice budget, F2 audio profiler, and F3 mixer settings (`1d760b3`)
- add architecture, memory pools, controls and live 3D viewer guides (`bfa9609`)

### Other Changes

- **security**: upgrade actions to node24 SHAs, pin scanner digests/checksums & add Dependabot (`1cac40c`)
- **replays**: raise replayCloud, replayController & replaySession branch coverage above 80% (`2c829a8`)
- **replays**: add Desktop + Redmi ADB admin/cloud E2E with MP4 screencasts & soft-delete tests (`ad1d032`)
- **replays**: add Docker ISO task play preflight and Desktop/Redmi WebGL2 cloud replay E2E (`9a7f684`)
- **replays**: add Docker replay API tests, deploy preservation and review pack scope (`3bd9461`)
- **dx**: cover 5-axis post-mortem analyzer, domain classification & CLI (`dd722fb`)
- **ui**: cover direct UI Escape fallbacks & v2->v3 SOLID/CUSTOM theme preservation (`c275c31`)
- **ui**: cover universal Escape hierarchy, translucent HUD/touch vars & YouTube replay menu (`db2d377`)
- **github**: run CI checks on stacked PRs targeting any branch (`79bcd2d`)
- **replay**: cover IBR2 domain analyzer, TUI nav, binary anatomy and CLI views (`6210764`)
- **security**: harden GitHub Actions with SHA pinning, env inputs, zizmor, and parallel qa-security job (`821f60b`)
- **security**: add 1,750-case IBR2 fuzzing & adversarial test suite (`b217e17`)
- **pack**: exclude scripts, vitepress runtime, ST4D telemetry, BgmData, and design mockup from repo:pack (`78156cd`)
- **replay**: [WIP] add product replay UI unit tests and Rolldown dist verification (`637beb2`)
- **replay**: add bit-for-bit seek parity tests and Desktop/Redmi A/B verification task (`46981b8`)
- **audio**: add simTime MIDI sync unit tests and Desktop/Redmi live verification task (`34129fd`)
- **replay**: cover loop fixedVisualStep and live IBR2/tickInputQueue parity >= 80% (`f9df367`)
- **spike**: add 60Hz ground-truth recorder and 6-phase state/pixel oracle harness (`186d7d2`)
- **deps**: override cross-spawn to 7.1.2 to resolve GHSA-ghv9-86vm-4v8m (`1e864e0`)
- **e2e**: eliminate CDP IPC double-tap jitter in e2e_controls L1 barrel-roll check (`6cc2eed`)
- **st4d**: sync ST4D manifests for refined scenery OBBs and cover settings/cameraRig branches (`2f4f35a`)
- **replays**: regenerate 100% 0-bomb campaign replay, S1 vantage trace, and V2 feasibility (`b6e67a3`)
- **replays**: calibrate Sector 3 Mecha-Boa continuous fire and regenerate 100% replay (`7982dad`)
- **replays**: calibrate human pilot S1/S2 and fix Iron Bastion b3 flank-strafe (`66dce16`)
- **replays**: recalibrate human pilot for multi-OBB and regenerate 100% strict replays (`5b562aa`)
- **e2e**: add controls parity CDP suite and fix Xbox Wireless gamepad detection (`de715f4`)
- **security**: remove stray root files and redact private LAN IPs in benchmark archives (`3bba119`)
- **ui**: add 6 in-engine WebP sector and boss briefing preview vignettes (`4c47766`)
- **d6**: finalize 9-screen audit, translucent UI defaults, mobile FPS badge & a11y cleanup (`0363f00`)
- **d5**: cover pause menu, mission reports, touch pause/HUD, and UI contrast probe (`367ab6f`)
- **d5**: implement screens 06-08, live CSS HUD tokens, and translucent mobile layout (`07e569c`)
- **d4**: implement Screen 03 critical alerts and Screen 05 cinematic sector transition (`bbe7db4`)
- **d3**: rebuild flight HUD, boss plate, comms, hints, and off-screen markers (`0beea09`)
- **d2**: rebuild briefing start-screen from Screen 01 mockup (`212864a`)
- **d1**: add design system tokens, shared components, and HUD tabular mono (`34575a5`)
- **camera**: add cameraDirector unit suite, WebGL2 probe:camera and sync ST4D constants (`6f4c5b6`)
- **deploy**: replace self-hosted runner job with 0-RAM RPi4 systemd CD poller (`da05a42`)
- **deploy**: avoid redundant gitleaks scans on RPi4 self-hosted deploy-o2switch (`7a33eae`)
- **gi**: enforce task gi:bake:check hash parity in qa-static (`de81068`)
- **gi,ci**: add WebGL2 GI probe, Desktop/ADB GPU benchmark, Taskfile & deploy sync (`b930570`)
- **st4d**: sync st4d.constants.json (`eedb1ab`)
- **replays**: enforce headless replay:check and sharded WebGL2 replay:verify in GitHub Actions (`7a65b54`)
- **determinism**: add adversarial render-cadence invariance lock across S1-S3 replays (`cfd6b68`)
- **replays**: update solved sector2, sector3 and campaign replays and traces (`335a6cb`)
- **ui**: cover water debug and telemetry toggle branches in settingsPanel (`f17a31c`)
- **ao**: add unit tests and WebGL2 probe for 3-layer ambient occlusion pipeline (`e75390f`)
- **bench**: archive Redmi Note 13 Pro+ 5G matrix for water Lot 3 (`47e4f09`)
- **replays,st4d**: resync 4/4 100% 0-bomb replays and ST4D manifest for 3.0s continuous boss approach (`bc4b83c`)
- **world**: add deterministic world invariants verifier and git ground-truth diff tasks (`35279e2`)
- **rules**: persist WebGL2 visual verification, ST4D/docs preview gates, and trace normalization in GEMINI.md (`6e67755`)
- **docs**: expand content width, add collapsible sidebars and reader fullscreen mode (`169f4c8`)
- **cd**: route atomic o2switch deploy through labeled self-hosted runner (`f90a19a`)
- **github**: add CI/CD workflow, offline audit mode, and GitHub CD guide (`c88c066`)
- **security**: add gitleaks policy, pre-commit hooks, dotfiles guard and scrub docs IPs (`c672ec0`)
- test,bench,docs: cover C5 features, archive Redmi A/B matrix and close C5 in action-plan (`2d68c51`)
- test,docs: cover C4 telegraphs/rotors and record C4 metrics in action-plan (`4629b7a`)
- **rules**: require post-refactoring benchmarks, A/B reporting, and phase goal framing (`39fb6a1`)
- **sim**: migrate simulation tests to Outbox and add app/collisions coverage (`887fae0`)
- **coverage**: enforce >=80% per-file coverage gate and cover UI/postfx/audio branches (`7b82e33`)
- **bench**: add WebGL transition E2E, ADB transition scenario and Phase B matrix results (`c717ab2`)
- **tooling**: add core-only repomix bundle tasks (repo:pack, review:pack) and ignore rules (`ca1c69e`)
- **level3**: add Sector 03 unit/simulation coverage, arena pool checks, and Level 3 E2E verification (`87420a5`)
- **task**: add standalone BGM/FX audition player with EQ and per-track mixer (task bgm) (`1fe5abd`)
- **docs**: add VitePress, Mermaid and Taskfile doc targets (`fac87c1`)
- add Level 2 Red Canyon, keyboard input, graphics and E2E coverage (`92c708d`)
- **mobile**: add unit tests and emulated multi-touch E2E suite (`90d7f12`)
- **taskfile**: add LAN server, QR-code endpoint generator and touch E2E task (`da1669b`)
- **qa**: add Prettier, ESLint/SonarJS cognitive <= 15, OSV/npm CVE check & unit tests >= 80% coverage (`72e1943`)
- **taskfile**: extract inline scripts out of Taskfile into dedicated scripts/ (`0fc3b02`)
- **milestone**: baseline v5 Iron Bastion (craft design, boss anim, 60Hz kinematics) (`1c8fd56`)
