# ADR-0009 : Profils d'Architecture GPU & Chemins de Rendu Runtime (`TBDR_MOBILE` / `IGPU_LEGACY` / `IGPU_DESKTOP` / `DGPU_DESKTOP` / `SOFTWARE`)

- **Statut :** Accepté
- **Date :** 2026-11-30
- **Portée :** [gpuProfile.js](../../src/core/gpuProfile.js), [settings.js](../../src/core/settings.js), [settingsStore.js](../../src/core/settingsStore.js), [postfx.js](../../src/graphics/postfx.js), [environment.js](../../src/graphics/environment.js), [GraphicEngine.js](../../src/graphics/GraphicEngine.js), [settingsPanel.js](../../src/ui/settingsPanel.js), [sessionTelemetry.js](../../src/app/sessionTelemetry.js), [main.js](../../src/main.js), [debugApi.js](../../src/app/debugApi.js), `api/migrations/005_gpu_profile_and_aa.sql`, [bench_aa_gpu.mjs](../../scripts/bench_aa_gpu.mjs)
- **Références liées :** [ADR-0005 · Anti-Aliasing Fusionné](./0005-fused-perceptual-fxaa-specular-aa.md), [ADR-0006 · DRS Zéro-Réallocation & Dual-Kawase](./0006-zero-realloc-drs-kawase-bloom-honest-1pct.md)

---

## 1. Contexte & Faits Matériels Mesurés

Avant cette décision, le moteur ne distinguait les cibles matérielles que via l'heuristique tactile `isCoarsePointer(win)` ([device.js](../../src/core/device.js)), incapable de séparer un iGPU desktop (Intel Iris Xe), un GPU discret (RTX/RX), un TBDR mobile (ARM Mali-G610 MC4) ou un rasterizer logiciel (SwiftShader).

Une sonde WebGL2 en conditions réelles sur **Redmi Note 13 Pro+ 5G** (`ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)`) et **Workstation Linux** (`ANGLE (Intel, Vulkan 1.4.305, Intel Iris Xe RPL-U)`) a établi 4 invariants :

1. **Pas de MSAA implicite on-tile en WebGL2** : `EXT_multisampled_render_to_texture2`, `EXT_multisampled_render_to_texture` et `WEBGL_multisampled_render_to_texture` retournent tous **`false`** sur Chrome Android 158 (Mali-G610) et Desktop Vulkan (Iris Xe). Three.js r170 retombe systématiquement sur `gl.renderbufferStorageMultisample` + `gl.blitFramebuffer`.
2. **Asymétrie des sample counts `RGBA16F`** : Mali-G610 n'expose que `[4]` (aucun support natif `2×`), alors qu'Iris Xe expose `[16, 8, 4, 2]`.
3. **Masquage privacy Brave Shields** : `WEBGL_debug_renderer_info` retourne `"Brave"` sur Android ; la classification doit donc combiner chaîne renderer + capacités WebGL2 non masquables (`MAX_SAMPLES`, `EXT_disjoint_timer_query_webgl2`, `isCoarsePointer`).
4. **Impact empirique `TBDR_MOBILE` (Dual-Kawase `2-RT` + PMREM `64` + anisotropie `1×`)** : sur Mali-G610 `HIGH` (`1102×419`), le passage de `13 RTs` (UnrealBloom 11-RT) à `4 RTs` (Dual-Kawase) fait gagner **`+3.3 FPS` / `-16.7 %` burst** en `FXAA_SPEC` (`53.2 → 56.5 FPS`) et **`+11.9 FPS` / `-47.7 %` burst** en `MSAA4_SPEC` (`46.2 → 58.1 FPS`). Sur Iris Xe (`1280×720`), `FXAA_SPEC` reste supérieur à `MSAA2_SPEC` et `MSAA4_SPEC` (`54.4` vs `36.2` / `37.5 FPS` moyens).

---

## 2. Décision

Introduire un module fondationnel pur [src/core/gpuProfile.js](../../src/core/gpuProfile.js) (zéro Three.js, zéro mutation DOM) exposant :

- **5 profils runtime** (`GPU_PROFILE`) :
  - `TBDR_MOBILE` (Mali, Adreno, PowerVR, iOS Apple GPU, Brave Android masqué) : `bloomPolicy: 'kawase-non-ultra'`, `maxAnisotropy: 1`, `pmremSize: 64`, `preferredHighAa: FXAA + Specular AA`.
  - `IGPU_LEGACY` (Intel HD Graphics 2000–5600 / Gen6–Gen8 `SNB|IVB|HSW|BDW|BYT|CHV`, Intel GMA) : `defaultPreset: 'LEGACY'`, `bloomPolicy: 'kawase-non-ultra'` (`R11F_G11F_B10F` `32 bpp` + `Dual-Kawase 2-RT` + `USE_LEGACY_LENS` + **FXAA 3.11 Console** `uFxaaMode = 4.0` 0-boucle, `directBackbuffer` disponible en option), `resScale: 70`, `drsMinScale: 55`, `fpsFloor: 40`, `maxInternalHeight: 504`, `maxAnisotropy: 1`, `pmremSize: 64`, `body.no-ui-blur` (`backdrop-filter: none`), canvas WebGL2 opaque (`alpha: false`), ombres **Hardware 2×2 Bilinear PCF** (`sampler2DShadow` `1024×2048 DEPTH16`, 1 instruction `sample_c`), **réflexions eau planaires Eco-Legacy** (`waterReflectionMode: 1`, `192×108`, `1` RT `122 Ko`, `0` passes blur, 1 fetch bilinéaire + Fresnel Schlick + SSS crêtes + berges humides S3, alternées 1 frame/2 avec `shipReflections` `32 px`), Early-Z décor (`USE_HORIZON_DISSOLVE` compilé hors), culling horizon `-210 m` / fog `205 m` et graphe audio compact `MOBILE`.
  - `IGPU_DESKTOP` (Intel Iris Xe/UHD/HD 6xx, Radeon iGPU, Apple M base) : `bloomPolicy: 'unreal'`, `maxAnisotropy: 8`, `pmremSize: 256`, `preferredHighAa: FXAA + Specular AA` (avec `MSAA 2×` natif disponible à la demande).
  - `DGPU_DESKTOP` (NVIDIA GeForce/RTX/GTX, AMD RX, Intel Arc discret, Apple M Pro/Max/Ultra) : `bloomPolicy: 'unreal'`, `maxAnisotropy: 16`, `pmremSize: 256`, `preferredHighAa: MSAA 4× + Specular AA`.
  - `SOFTWARE` (SwiftShader, llvmpipe) : `bloomPolicy: 'fast'`, `maxAnisotropy: 1`, `pmremSize: 64`.
- **Snapping MSAA natif (`resolveSupportedMsaaSamples`)** : aligne tout `samples` demandé sur `getInternalformatParameter(RENDERBUFFER, RGBA16F, SAMPLES)` (`2×` → `4×` sur Mali `[4]`, `2×` conservé sur Iris Xe `[16,8,4,2]`, `0` erreur GL).
- **Overrides déterministes QA/Bench** : `?gpuProfile=tbdr|igpu|dgpu|software|auto` et `?aa=off|spec|fxaa|msaa2|msaa4`, exposés sur `window.__IRON_BASTION__.getGpuProfile()`, `getEffectiveMsaa()` et `resetToGpuOptimal()`.
- **Auto-preset premier boot & persistance `gpuProfileId`** ([settings.js](../../src/core/settings.js), [settingsStore.js](../../src/core/settingsStore.js), [main.js](../../src/main.js)) : au premier lancement (`!hasSavedSettings()`) ou changement de GPU (`saved.gpuProfileId !== gpuProfile.id`), `applyGpuProfileDefaults(gpuProfile)` applique et persiste automatiquement le preset optimal du GPU détecté ; tout réglage manuel ultérieur reste préservé au reload.

---

## 3. Vérification empirique Boot / Persistance / Reset (`0` erreur JS/GL)

| Plateforme testée live | Profil détecté | 1er boot auto | Choix manuel → Reload | `resetToGpuOptimal()` | Statut |
|---|---|---|---|---|---|
| **Desktop Iris Xe Vulkan** | `IGPU_DESKTOP` (`intel-igpu`) | `HIGH` · `FXAA+Spec` · `unreal` (`13 RTs`) | `BALANCED` préservé (`2 RTs`) | Retour `HIGH` (`13 RTs`) | **Empirically Proven** |
| **Desktop SwiftShader** | `SOFTWARE` (`software`) | `PERFORMANCE` · `Spec` · `fast` (`2 RTs`) | `BALANCED` préservé (`2 RTs`) | Retour `PERFORMANCE` (`2 RTs`) | **Empirically Proven** |
| **Desktop `?gpuProfile=dgpu`** | `DGPU_DESKTOP` (`override`) | `ULTRA` · `MSAA 4×` · `unreal` (`13 RTs`) | `HIGH` préservé (`msaa=0`) | Retour `ULTRA` (`effMsaa=4`) | **Empirically Proven** *(override)* |
| **Redmi Note 13 Pro+ 5G (Mali-G610)** | `TBDR_MOBILE` (`mali`) | `MOBILE` · `Spec` · `fast` (`2 RTs`) | `HIGH` préservé (`kawase`, `4 RTs`) | Retour `MOBILE` (`2 RTs`) | **Empirically Proven** |

---

## 4. Benchmarks A/B vérifiés (`task perf:aa` & `task perf:aa:adb`)

| Cible & Preset | Mode AA | `effMsaa` | RTs | FPS moy (`↑`) | 1% Low (`↑`) | Burst GPU (`↓`) | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| **Iris Xe** (`IGPU_DESKTOP`, `HIGH 1280×720`) | `FXAA_SPEC` | `0` | `13` | **`54.4`** | **`18.4`** | **`3.52 ms`** | **Référence optimale iGPU** |
| **Iris Xe** (`IGPU_DESKTOP`, `HIGH 1280×720`) | `MSAA2_SPEC` | `2` | `13` | `36.2` | `5.6` | `3.67 ms` | Régression (`-33 %` FPS) |
| **Iris Xe** (`IGPU_DESKTOP`, `HIGH 1280×720`) | `MSAA4_SPEC` | `4` | `13` | `37.5` | `8.7` | `5.09 ms` | Régression (`+45 %` burst) |
| **Mali-G610** (`TBDR_MOBILE`, `HIGH 1102×419`) | `FXAA_SPEC` *(avant, 13 RTs)* | `0` | `13` | `53.2` | `15.1` | `3.74 ms` | Baseline ADR-0005 |
| **Mali-G610** (`TBDR_MOBILE`, `HIGH 1102×419`) | **`FXAA_SPEC` *(après, 4 RTs)*** | `0` | **`4`** | **`56.5`** | **`21.7`** | **`3.12 ms`** | **Progression (+) (`+3.3 FPS`, `-16.7 %` burst)** |
| **Mali-G610** (`TBDR_MOBILE`, `HIGH 1102×419`) | `MSAA4_SPEC` *(avant, 13 RTs)* | `4` | `13` | `46.2` | `8.8` | `6.60 ms` | Baseline ADR-0005 |
| **Mali-G610** (`TBDR_MOBILE`, `HIGH 1102×419`) | **`MSAA4_SPEC` *(après, 4 RTs)*** | `4` | **`4`** | **`58.1`** | **`21.7`** | **`3.45 ms`** | **Progression (+) (`+11.9 FPS`, `-47.7 %` burst)** |

---

## 5. UX `F3 → GRAPHICS` & Télémétrie SQLite (`005_gpu_profile_and_aa.sql`)

- **UI `F3 → GRAPHICS`** ([settingsPanel.js](../../src/ui/settingsPanel.js), `index.html`, [main.css](../../styles/main.css)) : bandeau `#gpu-profile-banner` affichant le profil détecté (`DESKTOP IGPU · IMR`, `MOBILE TBDR`, …), le nom GPU court (`formatGpuRendererShort`), le résumé pipeline actif (`Bloom / AA / Aniso / PMREM`), un bouton `AUTO (GPU)` (`applyGpuProfileDefaults`), le marqueur `★` sur le `.preset-btn` recommandé et un avertissement ambre dynamique dès qu'un réglage s'écarte de la politique GPU (ex. `MSAA 4×` sur iGPU ou TBDR sans RTT).
- **Télémétrie anonyme & Dashboard** ([sessionTelemetry.js](../../src/app/sessionTelemetry.js), `api/migrations/005_gpu_profile_and_aa.sql`, `api/src/validator.php`, `api/src/repository.php`, `api/src/analytics.php`, `api/views/dashboard.php`) :
  - **Hardware** : `gpu_profile_id`, `gpu_profile_arch`, `gpu_profile_source`, `has_multisampled_rtt`.
  - **Config active** : `effective_msaa`, `fxaa`, `specular_aa`, `bloom_mode`, `aniso_active`, `gi_mode`, `water_refl_mode`.
  - Exposés en badge profil + ligne AA/Bloom dans le tableau *Recent Sessions* et dans l'export CSV.

---

## 6. Durcissement Politique TBDR/iGPU (`2026-12-04` — Lot A : `R4` & `R2`)

L'audit des moteurs (`2026-12-04`) a confirmé deux leviers structurels à risque nul sur les profils `TBDR_MOBILE` et `IGPU_DESKTOP` :

1. **Coercition MSAA hors-tuile (`R4` — `resolveEffectiveMsaaSamples` + `shouldFallbackFxaaForMsaa`)** :
   - Sur `TBDR_MOBILE` et `SOFTWARE` dépourvus de `WEBGL_multisampled_render_to_texture` (`allowHdrMsaaWithoutRTT: false && !hasMultisampledRTT`), tout `msaa > 0` (notamment `PRESETS.ULTRA.msaa = 4`) est désormais forcé à `0` dans [postfx.js](../../src/graphics/postfx.js) avec activation automatique de `FXAA` (`uFxaaMode = 1.0`, complété par `Specular AA`).
   - `resolveSupportedMsaaSamples` conserve son contrat matériel pur (`RGBA16F` sample snapping), tandis que `isMsaaActive()` suit la valeur effective : le preset `ULTRA` sur Mali-G610 reste ainsi en **DRS zéro-réallocation** (`applyDynamicViewport`) et évite le coût VRAM/bande passante `+40–80 Mo` du MSAA hors-tuile.
2. **Réflexions planaires half-rate non-ULTRA (`R2` — `waterReflectionHalfRateNonUltra`)** :
   - `GPU_PROFILE_POLICIES.TBDR_MOBILE` et `GPU_PROFILE_POLICIES.IGPU_DESKTOP` exposent `waterReflectionHalfRateNonUltra: true` (`false` sur `DGPU_DESKTOP` et `SOFTWARE`).
   - `resolveWaterReflectionSpec(settings, gpuProfile)` applique `interval: 2` en `mode: 2` hors `ULTRA` (`HIGH` mobile & iGPU), réduisant exactement de **`-50 %`** les draw calls de la passe planaire tout en conservant `interval: 1` en `ULTRA` et sur GPU discret.

### Vérification A/B Empirique (`Redmi Note 13 Pro+ 5G`, `com.brave.browser` 120 Hz)

| Scénario | Métrique | Direction | Avant (`12d0eff`) | Après (`Lot A`) | Delta | Verdict |
|---|---|---:|---:|---:|---:|---|
| **`s1_ultra`** (`R4`) | `effMsaa` / `FPS` / `1% Low` | `↓` / `↑` / `↑` | `4` / `16.5` / `3.0` | **`0` / `38.0` / `10.9`** | `+130 % FPS` / `+263 % 1%L` | **Progression (+)** |
| **`s1_ultra`** (`R4`) | `p95` / `subMs` | `↓` / `↓` | `291.0` / `16.42 ms` | **`58.2` / `6.29 ms`** | `-80.0 %` / `-61.7 %` | **Progression (+)** |
| **`s3_ultra`** (`R4`) | `FPS` / `1% Low` / `p95` | `↑` / `↑` / `↓` | `13.7` / `2.9` / `299.3 ms` | **`30.4` / `8.0` / `66.5 ms`** | `+122 % FPS` / `-77.8 % p95` | **Progression (+)** |
| **`s3_ultra`** (`R4`) | `VRAM F2` (`1978×888`) | `↓` | `> 100 Mo` *(MSAA×4)* | **`53.7 Mo`** (`RT: 43.3`) | `~-50 %` | **Progression (+)** |
| **`s3_high`** (`R2`) | `reflDc` / `reflMs` | `↓` / `↓` | `14.0` / `0.80 ms` | **`7.0` / `0.42 ms`** | `-50.0 %` / `-47.5 %` | **Progression (+)** |

---

## 7. Profil `IGPU_LEGACY` & Optimisations Zéro-Régression Visuelle (`2026-12-07` — Intel HD Graphics 3000)

Les anciens iGPU Intel Gen6–Gen8 (ex. **ThinkPad T420**, `Intel HD Graphics 3000 SNB GT2`, Mesa `22.3.6` OpenGL 3.3, sans Vulkan matériel) étaient classés à tort en `IGPU_DESKTOP` (`HIGH`, `~15,3 FPS` en `1600×900` natif et `20,0 FPS` en `1280×720`).

L'ajout du profil `IGPU_LEGACY` + preset `LEGACY` (`resScale: 70`, `drsMinScale: 55`, `fpsFloor: 40`, `directBackbuffer: false`, mode Direct `RGBA8` optionnel via `MODE=2`) cumule 7 optimisations **100 % sans dégradation visuelle** :

1. **Compositor `body.no-ui-blur` (`backdrop-filter: none !important`)** ([settingsPanel.js](../../src/ui/settingsPanel.js), [components.css](../../styles/components.css), [main.css](../../styles/main.css)) : supprime les 4 passes offscreen Skia (`DirectRenderer::DrawRenderPass` `5,49` → `1,00`/frame) déclenchées inutilement par `backdrop-filter: blur(0px)`.
2. **Canvas WebGL2 opaque explicite (`alpha: false`)** ([GraphicEngine.js](../../src/graphics/GraphicEngine.js)) : contourne le `alpha: true` codé en dur par Three.js r187 pour activer le fast-path opaque du compositeur Chromium.
3. **RenderTargets HDR `R11F_G11F_B10F` (`32 bpp` vs `RGBA16F` `64 bpp`)** ([postfx.js](../../src/graphics/postfx.js), [kawaseBloom.js](../../src/graphics/kawaseBloom.js), [vramAudit.js](../../src/graphics/vramAudit.js)) : divise par 2 la bande passante couleur HDR sur `hdr_main` + `kawase_mip1/2` (`bloomGpu` `-34 %`).
4. **Spécialisations compile-time `USE_LEGACY_LENS` + `USE_LEGACY_SHADOW_FAST` (Hardware 2×2 Bilinear PCF `sampler2DShadow` `1024×2048 DEPTH16`) + `USE_HORIZON_DISSOLVE`** ([postfx.js](../../src/graphics/postfx.js), [staticShadows.js](../../src/graphics/staticShadows.js), [bossShadows.js](../../src/graphics/bossShadows.js), [materials.js](../../src/graphics/materials.js)) : élimine les boucles FXAA Quality/lens flare/grain/PCF8/debug/discard morts sur `LEGACY`, pré-multiplie `srgbToAgxInset` (`gradeGpu` `3,56 ms` → `2,76–3,01 ms`), active le **2×2 Bilinear PCF matériel** (`GL_COMPARE_REF_TO_TEXTURE` + `GL_LINEAR`, 1 seule instruction `sample_c`) sur ombres statiques `1024×2048 DEPTH16` + boss `256²` (`0` coût par frame, bords doux sans crénelage nearest), et réactive le Hardware Early-Z sur 100 % du décor.
5. **CPU & scène** ([GraphicEngine.js](../../src/graphics/GraphicEngine.js), [reticleOverlay.js](../../src/ui/reticleOverlay.js), [waterReflections.js](../../src/graphics/waterReflections.js), [SoundEngine.js](../../src/audio/SoundEngine.js)) : `matrixWorldAutoUpdate = visible` sur boss/décors inactifs, clone léger `skyMat` pour `reflectionScene`, cache DOM + `contain: layout style paint` sur le réticule SVG (`FireAnimationFrame` `-38 %`), et graphe synthé compact `MOBILE` (`-60 %` CPU audio).
6. **Réflexions eau planaires Eco-Legacy (`192×108`, `1` RT `122 Ko`, `0` passes blur) & alternance temporelle** ([waterReflections.js](../../src/graphics/waterReflections.js), [environment.js](../../src/graphics/environment.js), [shipReflections.js](../../src/graphics/shipReflections.js), [settings.js](../../src/core/settings.js)) : `resolveWaterReflectionSpec()` active `skipBlurPyramid: true` sur `LEGACY` (`1` RT au lieu de `4`, `0` passe `runBlurPyramid()`), le shader `USE_LEGACY_WATER` sample `uWaterReflMap` en **1 seul fetch bilinéaire matériel** combiné au Fresnel de Schlick (`evalWaterFresnel`), SSS rétro-éclairé des crêtes (`evalWaterWaveSss`) et assombrissement/brillance des berges S3 ; `shipReflections` démarre déphasé (`framesSinceFace = 1`) pour alterner les frames RTT eau (paires) et vaisseau `32 px` (impaires).
7. **Outillage CDP & Lanceur plein écran HD 3000** ([cdp.mjs](../../scripts/lib/cdp.mjs), `scripts/play.sh`, [postfx.js](../../src/graphics/postfx.js)) : détection auto `google-chrome` / `chromium` / `brave`, repli `vulkan` → `gl`, profil isolé `--ignore-gpu-blocklist --use-gl=angle --use-angle=gl` (`LEGACY_GPU_FLAGS=1`, évite le repli compositeur Skia software qui chutait S3 plein écran à `26 FPS` / `1% 3`), et plafond interne `maxInternalHeight: 504` (`896×504` / `955×504`) pour préserver la fluidité en plein écran `1600×900` et `1080p`.

### Vérification A/B Empirique (`ThinkPad T420`, Intel HD 3000 OpenGL 3.3, fenêtre `1280×720` & plein écran `1600×900` + WebAudio)

| Scénario | Avant (`MODE=1` non optimisé) | Après (`LEGACY` + HW 2×2 PCF + Eco-Legacy Water Refl `192×108`) | Delta |
|---|---:|---:|---:|
| **S1 Ocean** (`1280×720` fenêtre, replay réel) | `42,1 FPS` (`23,8 ms`, `gap 11,5 ms`) | **`58,8–59,9 FPS`** (`16,7–17,0 ms`, `gap 4,5 ms`) | **`+42 %` FPS (60 Hz lock)** |
| **S2 Canyon** (`1280×720` fenêtre, replay réel) | `40,5 FPS` (`24,7 ms`, `gap 11,7 ms`) | **`52,2–58,8 FPS`** (`17,0–19,2 ms`, `1% Low 42,6`) | **`+29 % à +45 %` FPS** |
| **S3 Amazon** (`1280×720`, pire secteur `50k` tris) | `35,0 FPS` (`28,6 ms`, `gradeGpu 3,5 ms`) | **`49,4 FPS`** (`20,2 ms`, `gradeGpu 2,76 ms`, `gap 4,4 ms`) | **`+41 %` FPS (`1% Low +37 %`)** |
| **S1 Ocean** (plein écran `1600×900` + WebAudio) | `~28 FPS` *(avant bypass blocklist / `504p`)* | **`53,1 FPS`** (`955×504`, `122 Ko` water RT, `0` err GL) | **+HW 2×2 PCF + Reflets eau** |
| **S2 Canyon** (plein écran `1600×900` + WebAudio) | `~27 FPS` | **`55,8 FPS`** (**`1% Low 43,1`**, `955×504`, `0` err GL) | **+HW 2×2 PCF + Reflets eau** |
| **S3 Amazon** (plein écran `1600×900` + WebAudio) | `26,0 FPS` (`1% Low 3,0`, Skia SW) | **`46,9 FPS`** (**`1% Low 35,3`**, `wrPass 0,7 ms`, `0` err GL) | **`+80 %` FPS (`1% Low ×11,8`)** |
| **Nuages 2.5D `PANO_LITE` (`cloudMode=1`, `1,33 Mo`)** | `S1 52,0` / `S3 44,7 FPS` *(Legacy 2D v2)* | **`S1 53,6` (`1%L 43,1`) / `S2 54,6` / `S3 45,1 FPS`** (`0` err GL) | **`+1,6 FPS` S1 (`+6,5` `1%L`) & reflets ciel/eau 2.5D** |
| **Compositor Skia (`DrawRenderPass`/frame)** | `5,49` passes/frame (`blur(0px)` actif) | **`1,00` passe/frame** (`backdrop-filter: none`) | **`-82 %` passes Skia** |

### Captures live WebGL2 (`Intel HD Graphics 3000`, plein écran `1600×900` + WebAudio)

| S1 Océan (`53,6 FPS` · HW 2×2 PCF + Reflets `192×108` + Nuages 2.5D) | S2 Canyon (`54,6 FPS` · Pyro + Reflets rivière + Nuages 2.5D) |
| :---: | :---: |
| ![S1 Océan IGPU_LEGACY](/images/legacy/s1-ocean-legacy.webp) | ![S2 Canyon IGPU_LEGACY](/images/legacy/s2-canyon-legacy.webp) |

| S3 Amazone (`45,1 FPS` · Canopée + Pont + Nuages 2.5D `PANO_LITE`) | S3 Amazone — Détail Reflets Eco-Legacy `192×108` & Berges humides (`46,9 FPS`) |
| :---: | :---: |
| ![S3 Amazone IGPU_LEGACY](/images/legacy/s3-amazon-legacy.webp) | ![S3 Amazone Reflets Eco-Legacy](/images/legacy/s3-amazon-water-refl-legacy.webp) |
