# Démarrage Progressif, Attract-Mode & Audit Boot (`B0 → B7`)

Cette page explique l'architecture de **démarrage progressif** d'Iron Bastion (splash screen HTML/CSS instantané, compilation GPU en 2 vagues, Attract-Mode silencieux derrière le menu) ainsi que l'audit approfondi **boot, premières frames, bundle Rolldown, migration binaire & garde-fous CI (`B0 → B7`)**.

> Pour l'architecture des replays 100 % humains, le format binaire `IBR2` et l'historique cloud `MY REPLAYS`, consulter [Replays 100 % Humains & Cloud](replays-100-humains.md). Pour le bundle prod et les formats binaires, voir [ADR-0008](../adr/0008-prod-bundle-rolldown-immutable-cache-o2switch.md) et [ADR-0013](../adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh.md).

---

## 1. Démarrage Progressif, Splash Screen & Attract-Mode

Pour afficher un retour visuel quasi instantané (`< 170 ms` Desktop, `< 380 ms` Redmi) puis animer le menu par la campagne complète sans bloquer la 1ère frame, le démarrage est découpé en **4 phases progressives** (zéro changement visuel).

![Démarrage Progressif — Splash Inline, Compilation 2 Vagues et Attract-Mode](/images/boot/progressive-boot-timeline.svg)

### Optimisations Boot Mesurées (Zéro Changement Visuel)

1. **Waterfall ES Modules (`index.html`)** : `<script type="importmap">` statique (supprime le `fetch(HEAD)` bloquant), **`147`** `<link rel="modulepreload">` auto-synchronisés en dev ESM (`task boot:preload:sync`) et prefetch de `replays/campaign.ibr2` (`17,9 KiB`) dès le `<head>`.
2. **Nuages procéduraux (`src/graphics/environment.js`)** : `buildCloudNoiseTexture()` (`512` Desktop / `256` `MOBILE`) remplace `7,34 M` d'appels `Math.sin/cos` + allocations `[x, y]` par des tables `Float32Array` ISO bit-à-bit (**`-500` à `-545 ms`**).
3. **Textures PBR & Panorama 360° (`src/core/math.js`, `src/graphics/backdrop.js`)** : cache LUT direct dans `tileNoise2D` et inversion de boucle zéro-alloc dans `buildHorizonPanoramaTexture` (**`-250` à `-450 ms`**).
4. **Compilation GPU en 2 vagues (`src/graphics/GraphicEngine.js`, `src/main.js`)** : la Vague 1 ne compile que les **`33–43`** shaders visibles de Frame 1 (vs `95`) ; la Vague 2 précompile S2/S3/Boss `+250 ms` après le menu (`expandUniqueMaterialTargets` + `compileAsync` ou pacing `rAF`, détaillé en §2 `B1`).

![Splash Screen HTML/CSS inline à FCP avant hydratation JS](/images/boot/ui-boot-splash-screen.webp)

### Isolation de l'Attract-Mode & Interruption Joueur (`0 ms`)

- **Silencieux derrière le menu blurré** : `state.attractMode = true` filtre dans `outboxConsumer.js` audio, haptique, comms, HUD, vignette et transitions ; `loop.js` saute `hud.updateHud()` tout en gardant les PostFX 3D actifs.
- **Interruption propre à `0 ms`** : tout lancement (`#btn-play`, `1–6`, `Enter`, Gamepad `Start`) exécute `replay.stopReplay()` avant `rawStartMission()` — remise à `0` des entrées (`0` drift), restauration `state.rng` / `autoFire` et recalage complet des décors S1/S2/S3 (`resetAllCorridorScenery()`).

---

## 2. Audit Approfondi Boot, Premières Frames & Bundle (`B0 → B7`)

Après l'ajout des systèmes PBR (AO 3 couches, ombres statiques périodiques 355 m + PCF Poisson, Water VFX, Shadow Inspector `F6`), un audit instrumenté (`task perf:boot:adb`, baseline `8449812`) puis une passe de récupération `v0.10.0` (PR `#59`) ont résolu les goulots CPU/GPU/IO en **8 jalons (`B0 → B7`)** verrouillés en CI.

![Gains Empiriques Boot et Bundle B0 à B7 — Shaders, Rolldown, Binaire et Récupération v0.10.0](/images/boot/boot-audit-b0-b7-gains.svg)

### Causes Racines & Correctifs `B0 → B4`

| Étape | Goulot identifié (Baseline `8449812`) | Correctif appliqué | Gain principal |
| :--- | :--- | :--- | :--- |
| **`B0` · Mesures** | Visibilité boot insuffisante sur mobile | `scripts/profile_boot.mjs` + `task perf:boot:adb` (75 frames, spikes, CPU V8, IO, VRAM `auditVram`) | Instrumentation reproductible PC + Redmi |
| **`B1` · Shaders** | `checkShaderErrors = true` (`3.53 s` Redmi) + Wave 2 sur Groups boss (`+17..24` progs/frame, `KHR_parallel=false`) + matériaux cachés ignorés | `checkShaderErrors = false` hors `?shaderDebug=1`, éclatement en feuilles uniques (`expandUniqueMaterialTargets`), pacing `rAF` (`2`/f PC · `1`/2f `MOBILE`) | Frame 0 **`-79.3 %`**, Wave 2 spike **`-95.1 %`** Redmi |
| **`B2` · Clic Play** | `SoundEngine.init()` synchrone au clic `#btn-play` (`64.7 ms` PC / `59 ms` Redmi : 270k samples + FFT `ConvolverNode`) | `prewarmBuffers()` pur-JS sur titre, bus S2/S3 lazy, attachement différé `ConvolverNode`, pré-init `AudioContext` sur `pointerdown` | Clic `#btn-play` `-22 %`, `0` shader tardif |
| **`B3` · IO Lazy** | `9` modules debug (`158.8 KB`, `3.81 MB` géom. `st4d`), `level2BgmData.js` (`224 KB`) et seulement `10` `modulepreload` au boot | Imports dynamiques sur raccourcis/flags, chargement lazy S2 (`ensureLevel2Scores()`), passage à `37` (puis `145` auto-sync en `B7`) `modulepreload` | **`-388 KB`** IO, **`-3.81 MB`** VRAM Géom. |
| **`B4` · CPU / VRAM** | `tileNoise2D` (`Map.get`), `computeHeightFieldAO`, `Math.hypot` et textures haute résol. inutiles sur `MOBILE` | LUT directe bitmask pow2 + offsets `Int32Array` ISO bit-à-bit, résol. `MOBILE` (`128²` PBR, `256²` nuages, `512×64` horizon) | **`-60 %`** CPU `gfx`, **`-9.68 MB`** VRAM Mobile |

### Résultats Empiriques `A → B4` (`task perf:boot:adb`, Cold No-Cache)

| Cible & Métrique | Sens | Avant (`8449812`) | Après `B0→B4` | Gain (`A → B4`) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **IO / Réseau (PC & Redmi)** | `↓` | `104 req · 3 107.8 KB` (`dbg 159 KB`) | **`92 req · 2 719.7 KB`** (`dbg 0 KB`) | **`-12 req · -12.5 %`** | Progression (+) |
| **Desktop Vulkan — `NetEnd` Cold / Warm** | `↓` | `960–1 015 ms` / `771.1 ms` | **`826.5 ms` / `723.4 ms`** | **`-13.9 %` à `-18.6 %`** | Progression (+) |
| **Desktop Vulkan — Wave 2 max spike** | `↓` | `84.6 ms` (`9` spikes `≥ 22 ms`) | **`23.7 ms`** (`0` spike `≥ 25 ms`) | **`-72.0 %`** | Progression (+) |
| **Desktop Vulkan — Clic `#btn-play` / Steady** | `↓` | `71.8–85.9 ms` / `16.8 · 29.9` | **`67.0 ms` / `16.7 · 19.2`** | **`-22 %` / 60 FPS lock** | Progression (+) |
| **Desktop Vulkan — GPU VRAM (`auditVram`)** | `↓` | `48.16 MB` (`Geo 8.30 MB`) | **`44.34 MB`** (`Geo 4.48 MB`) | **`-3.82 MB` (`-7.9 %`)** | Progression (+) |
| **Redmi (`MOBILE`) — `createGraphicEngine`** | `↓` | `1 218.6–1 661.1 ms` | **`489.4 ms`** | **`-59.8 %` à `-70.5 %`** | Progression (+) |
| **Redmi (`MOBILE`) — CPU `boot()` total** | `↓` | `1 401.2–1 896.9 ms` | **`699.5 ms`** | **`-50.1 %` à `-63.1 %`** | Progression (+) |
| **Redmi (`MOBILE`) — Frame 0 (`f=0` / bake)** | `↓` | `2 783.7 ms` (`bake 125.7 ms`) | **`576.0 ms`** (`bake 18.4 ms`) | **`-79.3 %` (`-85.4 %`)** | Progression (+) |
| **Redmi (`MOBILE`) — TTI (`firstFrameReadyMs`)** | `↓` | `5 780.4 ms` *(cold launcher: `7 661`)* | **`3 057.0 ms`** | **`-47.1 %` à `-60.1 %`** | Progression (+) |
| **Redmi (`MOBILE`) — Wave 2 max spike** | `↓` | `667.3–792.8 ms` (`12` `≥ 50 ms`) | **`38.7 ms`** (**`0` `≥ 50 ms`**) | **`-94.2 %` à `-95.1 %`** | Progression (+) |
| **Redmi (`MOBILE`) — GPU VRAM (`auditVram`)** | `↓` | `28.69 MB` (`Tex 16.85 / Geo 8.30`) | **`19.01 MB`** (`10.98 / 4.49`) | **`-9.68 MB` (`-33.7 %`)** | Progression (+) |

### Étape `B5` — Bundle Production Rolldown, Cache `immutable` & `.br`/`.gz` ([ADR-0008](../adr/0008-prod-bundle-rolldown-immutable-cache-o2switch.md))

Pour éliminer le waterfall ESM sur o2switch tout en gardant `task play` zéro-build en local, `task build:prod` génère `dist/` via Rolldown (tree-shaking Three.js, split `vendor-three` + `SoundEngine`, chunks lazy dont `replayBar-*.js` `6.8 KiB` brotli chargé uniquement à l'ouverture d'un replay → `0` requête boot, pré-compression Brotli q11 / Gzip 9, cache `immutable` 1 an).

| Métrique (Chrome Headless Vulkan live, localhost Cold) | Sens | Avant (Dev ESM natif) | Après (Prod `dist/`) | Gain | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`moduleEvalStartMs`** | `↓` | `1 023.8 ms` | **`179.1 ms`** | **`-82.5 %` (`-844.7 ms`)** | Progression (+) |
| **`firstFrameReadyMs`** | `↓` | `1 896.3 ms` | **`888.6 ms`** | **`-53.1 %` (`-1 007.7 ms`)** | Progression (+) |
| **Requêtes HTTP boot (total / JS / CSS)** | `↓` | `131 / 123 / 3` | **`9 / 3 / 1`** | **`-93.1 %` / `-97.6 %` / `-66.7 %`** | Progression (+) |
| **Payload brut transféré boot** | `↓` | `3 712.8 KB` | **`2 056.9 KB`** | **`-44.6 %`** | Progression (+) |

### Étape `B6` — Migration 100 % Binaire `IBR2` / `IBT1` ([ADR-0013](../adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh.md))

Le dernier JSON chargé au boot (`campaign.replay.json`, `143,9 Ko` brut / `41,4 Ko` gzip), les 3 replays sectoriels et les traces IA `F5` (`*.trace.json`) ont été unifiés sur `IBR2` (`replays/*.ibr2`) et `IBT1` (`replays/*.trace.bin`) avec whitelist `.htaccess` stricte (`^replays/[a-z0-9_-]+\.ibr2$` = `200`, tout autre `*.ibr2` = `403`).

| Métrique (A/B `main @ v0.6.0` → `IBR2/IBT1`) | Sens | Avant (JSON) | Après (Binaire) | Gain | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Boot Attract `campaign` (brut / wire gzip)** | `↓` | `143,9 Ko` / `41,4 Ko` | **`17,9 Ko`** `.ibr2` | **`-87,6 %` brut / `-56,8 %` wire** | Progression (+) |
| **Total `dist/replays/` (4 étalons)** | `↓` | `260,1 Ko` (+ `.br`/`.gz`) | **`36,5 Ko`** (`0` double-gzip) | **`-86,0 %`** | Progression (+) |
| **Sidecars IA `F5` (`replays/*.trace.*`)** | `↓` | `186,8 Ko` JSON | **`19,3 Ko`** (`IBT1`) | **`-89,7 %`** | Progression (+) |
| **Décodage `campaign` (`gunzip+decode`, sync)** | `↓` | `1,02 ms` (`JSON.parse`) | **`0,57 ms`** (`IBR2`) | **`-44,1 %`** | Progression (+) |
| **Seek froid S3 (`t=8314`) sur Redmi Brave** | `↓` | Simulation `8 314` ticks | **`39,7 ms` (`0` tick, CP `192 o`)** | **`-99 %` CPU** | Progression (+) |
| **Parité WebGL2 live (`task replay:verify`)** | `↑` | `4/4` PASS | **`4/4` PASS (`0` diff, `0` err)** | `=` | Neutre (=) |

### Étape `B7` — Récupération Boot `v0.10.0` (`O0 → O6`) & Garde-Fous CI

Après les ajouts visuels `v0.7 → v0.10` (IBGI v2, Pyrotechnie PBR volumétrique, Reflets 360° Arwing, Panorama nuages 360° 2.5D et Three.js r187), six lots sans régression visuelle ont ramené le boot sous contrôle et verrouillé la CI :

| Lot | Action appliquée (`PR #59`) | Gain / Verrou CI |
| :--- | :--- | :--- |
| **`O0` · Outillage** | Restauration des exports `scripts/lib/adb_cdp.mjs` + mode `--dist`, séparation `NetEnd(preTTI)` et `--check-budgets` (`task perf:boot:dist`). | Profiling Dev + Prod + ADB unifié |
| **`O1` · Hitboxes SSOT** | Réutilisation directe de `SHIP_HITBOX_PARTS` et précalcul `BOSS_AUTO_HITBOXES` (3 boss) via `task hitboxes:sync` ; retrait d'`obbFitter` / `arwingHitboxes` / `bossHitboxes` du boot. | **`-110` à `-138 ms`** dans `buildWorldEntities` |
| **`O2–O3` · Textures ISO** | LUT pow2 + `d² < r²` (`pyroVfx.js`), tables d'axes (`environment.js`), boucle scalaire (`backdrop.js`), `buildTileFbm2DField` partagé + hoisting `computeHeightFieldAO` + `DataTexture` `flipY=true` (`textures.js`). | **`-92` à `-168 ms`** dans `createGraphicEngine` (parité ISO) |
| **`O4` · Audio Async** | `SoundEngine.prewarmBuffersAsync()` time-slicé (`< 3 ms`/tranche, sûr sur clic `#btn-play` immédiat). *(En Cold vierge, le GPU peut encore bloquer `f1–f3` sur la barrière swapchain Vulkan ; `0` spike en Warm.)* | Supprime le stall JS de **`57.2 ms`** |
| **`O5` · Réseau & Preload** | Auto-sync des `<link rel="modulepreload">` (`task boot:preload:sync`), préchargement GI/`IBUV`/`IBBN`/`IBTX`/replay/Google Fonts externalisé dans [src/app/bootPrefetch.js](../../src/app/bootPrefetch.js) (`0` `<script>` inline en `dist/`, CSP `script-src 'self'` pur), `loading="lazy"` sur `#brief-preview-img`. | Waterfall Dev ESM aplati + CSP jeu stricte |
| **`O6` · Verrous CI** | `scripts/check_script_imports.mjs` (`task check`), `task hitboxes:check` + `task boot:preload:check` (`qa-static`), `task boot:budget` (`main ≤ 900 KB`, `vendor-three ≤ 640 KB`, `SoundEngine ≤ 115 KB`, `bgm-bank.ibsf.bin.br ≤ 250 KB`, `bgm/*.mid.br ≤ 18 KB`, `aoUv2BinBrotliMaxKB ≤ 165 KB`, `aoBentBinBrotliMaxKB ≤ 165 KB`, `procTexWave1_256MaxKB ≤ 490 KB`, `procTexWave1_128MaxKB ≤ 200 KB`, `totalBrotliMaxKB ≤ 1380 KB` — `1 323.5 KB` mesurés post-`IBBN v1` `#177`). | Zéro régression silencieuse en PR |

| Métrique (Desktop Vulkan `HIGH`, `v0.10.0` `dist/`) | Sens | Avant Cold / Warm | Après `O0→O6` Cold / Warm | Gain | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **FCP / Splash** | `↓` | `288 / 189.8 ms` · Warm `68 / 49.4 ms` | **`240 / 168.3 ms`** · Warm **`56 / 42.1 ms`** | **`-17 %` / `-18 %`** | Progression (+) |
| **CPU `createGraphicEngine`** | `↓` | `396.6 ms` · Warm `393.0 ms` | **`298.0 ms`** · Warm **`225.0 ms`** | **`-24.9 %` / `-42.7 %`** | Progression (+) |
| **CPU `buildWorldEntities`** | `↓` | `294.0 ms` · Warm `242.3 ms` | **`155.5 ms`** · Warm **`131.5 ms`** | **`-47.1 %` / `-45.7 %`** | Progression (+) |
| **TTI (`firstFrameReadyMs`)** | `↓` | `1 356.1 ms` · Warm `923.2 ms` | **`1 122.3 ms`** · Warm **`569.7 ms`** | **`-17.2 %` / `-38.3 %`** | Progression (+) |
| **Dev ESM `TTI` (Cold / Warm)** | `↓` | `2 259.7 / 1 948.5 ms` | **`1 988.3 / 1 759.8 ms`** | **`-12.0 %` / `-9.7 %`** | Progression (+) |
| **Spikes Pre-Play ≥ 50 ms no-CDP (Warm)** | `↓` | `0` | **`0`** (`max 26.2 ms`) | `=` | Neutre (=) |
| **GPU VRAM (`auditVram`, incl. nuages 2.5D)** | `↓` | `48.93 MB` | **`48.93 MB`** | `0.00 MB` | Neutre (=) |

### Étape `B8` — Boot Perf v2 (`.htaccess` LiteSpeed, Shaders `f0`, Hydratation S2/S3 & Split Bundle)

Après l'audit boot complet post-`v0.12.0` (Desktop Vulkan + Redmi Note 13 Pro+ 5G `com.brave.browser` 120 Hz + prod o2switch), cinq chantiers ciblés ont résolu le dépassement `TTI` Desktop Cold (`1 289 ms > 1 200 ms`), le coût `f0` mobile et la régression réseau `.htaccess` sur LiteSpeed :

| Chantier | Action appliquée (`Boot Perf v2`) | Gain / Verrou CI |
| :--- | :--- | :--- |
| **`P0` · `.htaccess` o2switch PowerBoost** | Retrait des antislashs dans `RewriteCond %{REQUEST_FILENAME}.br/.gz -f` + `Header merge Vary "Accept-Encoding"` + fallback `o2switch-PowerBoost-v3` (`HTTPS=on` + `Accept-Encoding` strippé à vide par le frontal + requête navigateur `Sec-Fetch-Dest`/`Mozilla/` → sert `.br` q11 pour `js|mjs|css|bin|svg|mid`, hors `.html`/`.json`). | Test régression `tests/build_prod.test.mjs` + parité taille exacte `.br`/`.gz` sur `4` assets dans `task test:e2e:telemetry:prod` + vérif live o2switch (`~-550 KB` wire cold boot) |
| **`P0` · Shaders `f0` & Passes Différées** | `IGPU_DESKTOP` passé sur `bloomPolicy: 'kawase-non-ultra'` + `pmremSize: 64` (`-7` shaders `f0` PC, alignement CubeUV `64 px` avec `shipReflections`) ; décalage hors-TTI sur boot normal (`staticShadows` sur `f1` partout, `waterReflections` `f2` + `shipReflections` `f3` sur mobile ; modes déterministes/capture 100 % synchrones via `forceSync`) ; `inst.visible = inst.count > 0` sur les `5` batches `pyroVfx` et `5` `boltVariants`. | `f0` PC `43p → 36p` (`337.8 ms`), Redmi `32p → 28p` (`341.3 ms` Warm / `628.8 ms` Cold), `bake=0 ms` |
| **`P1` · CPU `gfx` & `world`** | Horizon Strip 0 + Vista Ring 0 seuls au boot (`Strips/Rings 1–2` hydratés par micro-tranche Wave 2), `cloudNoise` `128²` `MOBILE` / `256²` `cloudMode >= 2`, ORMH Arwing/Venom alignés sur `sz` (`128²` `MOBILE`), textures S3 (`foliage`/`bark`/`boaScale`) 1/tranche, split géométries ennemis S1 vs S2 (zéro bake AO S2 au boot), `debrisPool`/`debrisGeos` lazy (`Proxy`), pools/décors S2/S3 différés en micro-tranches `spawn`/`register` avec garde synchrone. | `world` PC `-30.9 %` (`161 → 111.3 ms`), `world` Redmi `-39.0 %` (`303 → 184.8 ms`), `0` spike Warm PC `>= 50 ms` (`max 35.8 ms`) |
| **`P1` · Bundle & Waterfall** | `<link rel="modulepreload">` sur `assets/main-*.js` en tête de `dist/index.html`, import dynamique lazy de `SoundEngine.js` dans `src/audio/AudioEngine.js` + split lazy de `7` contrôleurs hors-boot (`src/app/lazyBootAdapters.js`, `src/core/debugGate.js`) ; préchargement `new Image()` du panorama nuages (`sky-clouds-pano*.webp`) dans `src/app/bootPrefetch.js` consommé sans double requête par `src/graphics/cloudSky.js`. | `main-*.js` `949.3 → 889.7 KB` (verrou CI abaissé à `<= 900 KB`, `135` `modulepreload`, `26` chunks) |
| **`P2` · `#btn-play` & Outillage** | Garde anti-rebake `staticShadows` redondant au lancement S1 Phase 1 + préchauffe audio post-TTI (`t=40 ms`) + `task perf:boot:prod:adb` en `--adb-only` par défaut (WAF TigerProtect bloque Chrome headless Desktop). | `#btn-play` Redmi Warm `67.0 → 41.9 ms` (`-37.5 %`, `+0p`) |

| Métrique (`task perf:boot:adb -- --dist --check-budgets`, `Boot Perf v2`) | Sens | Avant (`v0.12.0`) | Après (`Boot Perf v2`) | Delta | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Desktop `dist` Cold · `TTI`** | `↓` | `1 289.0 ms` (`FAIL`) | **`1 154.5 ms`** (`PASS <=1200`) | **`-10.4 %` (`-134.5 ms`)** | Progression (+) |
| **Desktop `dist` Cold · `gfx` / `world`** | `↓` | `360.0 / 161.0 ms` | **`278.6 / 111.3 ms`** | **`-22.6 %` / `-30.9 %`** | Progression (+) |
| **Desktop `dist` Warm · `TTI` / Spikes `>=50ms`** | `↓` | `674.0 ms` / `0` | **`617.0 ms` / `0`** (`max 35.8 ms`) | **`-8.5 %` / `=`** | Progression (+) |
| **Redmi Brave 120 Hz `dist` Cold · `TTI` (LAN)** | `↓` | `2 740.0 ms` | **`1 847.0 ms`** (`<= 1 900`) | **`-32.6 %` (`-893.0 ms`)** | Progression (+) |
| **Redmi Brave 120 Hz `dist` Cold · `world` / `f0`** | `↓` | `303.0 / 985.0 ms (32p)` | **`184.8 / 628.8 ms (28p)`** | **`-39.0 %` / `-36.2 %`** | Progression (+) |
| **Redmi Brave 120 Hz `dist` Warm · `TTI` / `f0`** | `↓` | `2 171.0 / 712.0 ms` | **`1 647.8 / 341.3 ms (28p)`** | **`-24.1 %` / `-52.1 %`** | Progression (+) |
| **Redmi Brave 120 Hz `dist` · `VRAM` (`MOBILE`)** | `↓` | `18.40 MB` | **`17.15 MB`** | **`-6.8 %` (`-1.25 MB`)** | Progression (+) |
| **Bundle `dist/assets/main-*.js` (raw)** | `↓` | `949.3 KB` (`<= 950`) | **`889.7 KB`** (`<= 900`) | **`-59.6 KB` (`-6.3 %`)** | Progression (+) |
| **GPU Audit (`HIGH` VRAM / `6`-stage progs / dups)** | `↓` | `<=72 MB` / `<=95` / `0` | **`52.79 MB` / `83` / `0`** | **`PASS` (`0` waste)** | Progression (+) |

### Étape `B9` — Pré-baking Binaire Boot `IBUV` v1 (#138/#140) & `IBTX` v1 (#141) ([ADR-0020](../adr/0020-boot-prebake-ibuv-ibtx-binary-packs.md))

Pour éliminer du chemin critique boot le coût CPU de l'unwrap UV2 AO (28 entités), le calcul des Bent Normals (`#177`) et la génération procédurale des textures PBR (`buildTextures`), trois packs binaires offline sont préchargés dès le `<head>` via [src/app/bootPrefetch.js](../../src/app/bootPrefetch.js) avec repli runtime déterministe et verrous CI stricts (`totalBrotliMaxKB <= 1380 KB` — `1 323.5 KB` mesurés post-`IBBN v1`) :

| Chantier | Action appliquée (`v0.28.1 → #177`) | Gain / Verrou CI |
| :--- | :--- | :--- |
| **`IBUV` v1 · UV2 AO (`#138/#140`)** | Pré-calcul binaire `assets/ao/uv2.bin` (`507.0 KB` brut / `145.8 KB` `.br`, décodage `0.52 ms`, `0 ULP` sur `28/28` entités) + fallback 1B `hintPpm` / MaxRects `O(R_new × R)` (`timeoutMs = 1200`) + defer S2/S3 + Google Fonts sur `window.load`. | `worldMs` Cold **`-81.6 %`** (`872.4 → 160.5 ms`), `task ao:bake:check`, `aoUv2BinBrotliMaxKB <= 165` |
| **`IBBN` v1 · Bent Normals (`#177`)** | Pré-calcul binaire `assets/ao/bent.bin` (`254.0 KB` brut / `147.5 KB` `.br`, vertex octahedral `SNorm16×2` espace objet, sentinelle `(0,0)` → repli `objectNormal`, garde `geomHash` FNV-1a) produit par `tools/ib-ao-baker` (`BAKE_PIPELINE_VERSION = 6`, `2.75 s`). | GI directionnelle + GTSO analytique (`+0` shader, `+0.25 MB` VRAM geo), `task ao:bake:check`, `aoBentBinBrotliMaxKB <= 165` |
| **`IBTX` v1 · Textures Procédurales (`#141`)** | Packs single-request `assets/textures/proc/w{1,2}-{256,128}.ibtx` (`w1-256` `473.9 KB`, `w1-128` `186.3 KB`, `100 % WebP -lossless -exact -z 9`), SSOT taille unique (`gpuBudgets.js`), `createImageBitmap` hors main-thread, `timeoutMs = 200` + fallback Option C `0-GC`, télémétrie `_meta.prebakedHitRate` / `prebakedSizeMismatch`, `.htaccess` `max-age=3600, stale-while-revalidate=86400`. | `gfxMs` Desktop Cold **`-24.5 %`**, Redmi Cold **`-453.1 ms`** (`14 → 1` req), océan `MAE = 0.0000`, `task tex:bake:check`, `procTexWave1_256MaxKB <= 490`, `procTexWave1_128MaxKB <= 200` |

| Métrique (`dist/` Vulkan & Redmi Brave 120 Hz, `IBUV` v1 + `IBTX` v1) | Sens | Avant (`main` / `v0.28.1`) | Après (`IBUV` + `IBTX` + Opt C) | Delta | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Desktop Vulkan Cold · `worldMs`** _(PR #140)_ | `↓` | `872.4 ms` | **`160.5 ms`** _(PASS `<= 210`)_ | **`-81.6 %` (`5.4×`)** | Progression (+) |
| **Desktop Vulkan Cold · `TTI`** _(PR #140)_ | `↓` | `2 129.3 ms` | **`1 193.9 ms`** _(PASS `<= 1 200`)_ | **`-43.9 %` (`-935.4 ms`)** | Progression (+) |
| **Desktop Vulkan Warm · `worldMs` / `TTI`** _(PR #140)_ | `↓` | `886.9` / `1 558.4 ms` | **`146.9` / `828.4 ms`** | **`-83.4 %` / `-46.8 %`** | Progression (+) |
| **Desktop Vulkan Cold · `gfxMs`** _(PR #141)_ | `↓` | `460.3 ms` _(FAIL `<= 370`)_ | **`347.6 ms`** _(PASS `<= 370`)_ | **`-24.5 %` (`-112.7 ms`)** | Progression (+) |
| **Desktop Vulkan Warm · `gfxMs` / `TTI`** _(PR #141)_ | `↓` | cap `290` / `1 200 ms` | **`277.7` / `936.7 ms`** _(PASS)_ | `PASS` | Progression (+) |
| **Mobile ADB Cold · `gfxMs`** _(Redmi Brave 120 Hz, PR #141)_ | `↓` | `1 163.4 ms` _(`14` req)_ | **`710.3 ms`** _(`1` req `IBTX`)_ | **`-453.1 ms` (`-38.9 %`)** | Progression (+) |
| **Node Fallback `buildTextures(256, deferS3 / all)`** _(PR #141)_ | `↓` | `245.55` / `508.75 ms` | **`97.91` / `138.22 ms`** | **`-60.1 %` / `-72.8 %`** | Progression (+) |
| **48f `campaign.ibr2` Océan `MAE` / Global `PSNR`** _(PR #141)_ | `↓ / ↑` | `1.908` / `49.29 dB` _(q92)_ | **`0.0000` / `52.63 dB`** _(lossless)_ | **Bit-exact / `+3.34 dB`** | Progression (+) |
| **GPU VRAM Desktop / Mobile ADB** | `↓` | `61.98` / `24.42 MB` | **`61.98` / `24.42 MB`** | **`0.00 MB`** | Neutre (=) |
