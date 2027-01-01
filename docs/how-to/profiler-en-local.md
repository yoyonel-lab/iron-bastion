# Comment profiler, tester et déployer le projet

Ce guide regroupe les procédures opérationnelles courantes via `Taskfile.yml`.

## 1. Simuler la cible mobile sur workstation (`task perf:mobile`)

[scripts/perf_mobile.mjs](../../scripts/perf_mobile.mjs) pilote Chrome via CDP avec rendu WebGL2 Vulkan ANGLE, `EXT_disjoint_timer_query_webgl2` et les **cuts de replay 100 % humains** (`BENCHMARK_REPLAY_CUTS` via `playReplayCut`, sans God Mode : vraies interactions, barrel rolls, explosions, débris et combats Boss) :

```sh
task perf:mobile
# Variantes :
CPU_RATE=4 SAMPLE_MS=2200 SWIFTSHADER=1 task perf:mobile
```

| Paramètre émulé  | Cible (`Redmi Note 13 Pro+ 5G`)             | Mécanisme CDP                        |
| :--------------- | :------------------------------------------ | :----------------------------------- |
| Modèle / UA      | `23090RA98G` (Android 14 Mobile)            | `Emulation.setUserAgentOverride`     |
| Résolution / DPR | `904×407` paysage, `deviceScaleFactor: 3`   | `Emulation.setDeviceMetricsOverride` |
| Tactile          | Multi-touch `5` points, `(pointer: coarse)` | `Emulation.setTouchEmulationEnabled` |
| CPU Main Thread  | Throttling `4×`                             | `Emulation.setCPUThrottlingRate`     |
| GPU Workstation  | Vulkan ANGLE + timer queries WebGL2         | `--use-gl=angle --use-angle=vulkan`  |

> [!NOTE]
> `task perf:mobile` mesure le CPU throttlé, le DOM Blink, les draw calls et la GPU workstation (beaucoup plus rapide qu'un Mali-G610). Pour mesurer les vrais FPS et le comportement thermique SoC, appliquez le **workflow dual** :
>
> 1. **Boucle interne rapide (10 s)** : sonde ciblée sur 1 preset/stage (`HIGH` S1 ou `task perf:aa:adb`) pour itérer vite sur un shader, le DRS ou un bloom.
> 2. **Validation fin de cycle (`task perf:matrix`)** : matrice officielle `5` presets × `6` stages (`iron-bastion-matrix-auto.json`) archivée dans `benchmarks/` + `docs/public/data/benchmarks-history.bin` (seule garantie pour détecter les effets croisés inter-presets, ex. bande passante `ULTRA` `msaa = 4` vs `msaa = 0`). Voir [le tutoriel ADB réel](../tutoriels/campagne-benchmark-adb.md).
>
> En jeu (**`F2`**, bouton `#btn-profiler` ou `F3 → SYSTEM → F2 PERF`), le **Hardware Profiler** affiche en direct :
>
> - le **`1% Low` honnête** (moyenne exacte des `ceil(n × 0.01)` pires frames), le pic **`max Xms`** sur `RenderSubmit`, et le suffixe **`(DRS/<allocW>)`** sur la résolution interne dès que le DRS sub-viewport abaisse l'échelle sans réallouer de RenderTarget ;
> - **`CPU Work (rAF)`** : durée murale du dernier callback `rAF` hors veille VSync (`lastWorkCpuMs`) suivie de `(Σ cpuTot)` (`Sim60Hz + ScenePrep + RenderSubmit`) ;
> - **`GPU Offscreen`**, **`GPU Scene`**, **`GPU Bloom`**, **`GPU Grade+Grain`** et **`GPU Total`** (`ms` + `%` du budget `16.67 ms` à `60 Hz`, via `EXT_disjoint_timer_query_webgl2` — coût `0` quand `[F2]` est fermé ; en `MOBILE`/`BALANCED` `FastBloom` inline, `GPU Bloom` affiche `N/A` tandis que les autres passes et `GPU Total` restent mesurées) ;
> - **`Headroom 60Hz`** : marge face au budget `16.67 ms` (`+X.Xms · ~Yfps GPU|CPU`), alignée 1:1 avec `computeStageHeadroom` de `task perf:matrix:desktop` (`bottleneck = max(Σ CPU, GPU Total)`).

![Hardware Profiler F2 en vol S1 preset HIGH : GPU Offscreen, GPU Total (43 % budget 60 Hz) et Headroom +9.5 ms (~140 fps, goulot GPU)](/images/gameplay/f2-profiler-headroom-high.webp)

![Hardware Profiler F2 en vol S1 preset MOBILE (FastBloom) : GPU Total 2.88 ms (17 %) et bascule goulot CPU (+12.4 ms, ~233 fps)](/images/gameplay/f2-profiler-headroom-mobile.webp)

## 2. Profiler le démarrage & les premières frames (`task perf:boot` / `task perf:boot:dist` / `task perf:boot:adb`)

Mesure en cold no-cache ou warm-cache le `TTFB`, le temps jusqu'au splash (`FP/FCP`), le waterfall réseau (`wire` / `raw`, `vendor-three`, `bgm`, `0` module debug en prod), les jalons `window.__BOOT_METRICS__`, la 1ère frame WebGL2 (`f=0`), les spikes Wave 2 sur les ~75 premières frames, le clic `#btn-play` (avec profil CPU V8 dédié), la RAM et la VRAM GPU (`auditVram()`) :

```sh
# Desktop Vulkan Dev ESM (cold no-cache puis warm)
task perf:boot
task perf:boot -- --warm

# Bundle production dist/ (Rolldown) + verrou budgets CI (TTI <= 1200 ms cold, 0 spike >= 50 ms warm)
task perf:boot:dist -- --check-budgets
task perf:boot:dist -- --warm --check-budgets

# Desktop Vulkan + Redmi Note 13 Pro+ 5G via ADB (com.brave.browser 120 Hz par défaut, haptique coupée, idempotent)
task perf:boot:adb -- --dist --check-budgets
task perf:boot:adb -- --dist --warm --check-budgets

# Production live o2switch sur Redmi Brave 120 Hz (--adb-only par défaut car WAF TigerProtect bloque Chrome headless Desktop)
task perf:boot:prod:adb
task perf:boot:prod:adb -- --warm

# Parité .htaccess pré-compressé .br/.gz (taille exacte + MIME) en Docker Apache PHP 8.3
task test:e2e:telemetry:prod
```

### 2b. Profiler la mise en régime par stage (`task perf:warmup` / `task perf:warmup:adb`)

[scripts/perf_warmup.mjs](../../scripts/perf_warmup.mjs) mesure frame par frame (`frames 0..600+`, fenêtre `[0..5 s]` vs régime établi `[10..15 s]`) la mise en régime des stages `S1`, `S2` et `S3` en mode campagne continue (`Boot → S1 → S2 → S3`) et accès directs (`#level1`, `#level2`, `#level3`, `retrySector`, seek `.ibr2`), en cache froid (`no-store`) et chaud (`public, max-age=3600`, hit-rate vérifié) :

- **Métriques canoniques** : `TTVC` (_Time To Visual Complete_, `↓`), `TTSS` (_Time To Steady State_ sur fenêtre glissante de `60` frames avec `Δprograms == 0`, `↓`), `maxFrameMs`, `p95`/`p99`, `hitches >25 ms / >50 ms`, `ΔWebGLProgram`, Top-5 contributeurs synchrones CPU/GPU vs I/O asynchrones, et inventaire SSOT disque/VRAM.
- **Indicateurs Phase 3 (`stageReadiness`, ADR-0026)** : `stagingHoldMs`, `stagingHoldReason` (`already_ready`, `ready`, `timeout`, `bypass`, `cancelled`), `postHoldTtss60Ms`, `postHoldTtss120Ms`, `postHoldMaxFrameMs`, `postHoldHitches50Ms` et `postHoldFrames`.
- **Instrumentation zéro overhead** : `src/core/warmupTelemetry.js` reste strictement inactif hors `?warmupProbe=1` (`NOOP` zéro allocation en production).

```sh
# Desktop 1920x1080 Vulkan (HIGH, ULTRA x cold, warm x campaign, direct)
task perf:warmup

# Mobile Android ADB Brave 120 Hz (MOBILE, PERFORMANCE, haptique coupée, idempotence 100 %)
task perf:warmup:adb

# Capture vidéo E2E + planches WebP des entrées adaptatives (Desktop Vulkan ou Mobile ADB)
task perf:warmup -- --e2e-demo
task perf:warmup:adb -- --e2e-demo

# Inventaire SSOT disque/VRAM uniquement (sans navigateur)
task perf:warmup -- --inventory-only --out-dir /tmp/iron-bastion-warmup-inv

# Sector 04 (1× ou 5× Clipmap GPU ADR-0027) avec découpe gpu.scene par sous-étage
task perf:s4:walkthrough -- --no-vsync --lock-res --quadtree 0 --s4-scale 5 --substage-gpu
task perf:s4:walkthrough:adb -- --quadtree 0 --s4-scale 5 --preset HIGH
```

## 3. Replays 100 % humains, validation mobile & capture vidéo

Tous les replays versionnés (`replays/*.ibr2`) sont pilotés via `Taskfile.yml`. Après toute modification de mécanique gameplay (ex. barrel roll, hitboxes, vitesses), re-générer et re-valider avec :

```sh
# 1. Auditer l'atteignabilité 100 % sur S1, S2, S3
task replay:audit

# 2. Re-résoudre et regénérer replays/*.ibr2 + replays/*.trace.bin + replays/SUMMARY.md
task replay:solve

# 3. Vérifier conformité humaine & 100 % en headless (inclus dans task verify)
task replay:check

# 4. Vérifier la parité bit-à-bit 0-diff dans Chromium WebGL2
task replay:verify

# 4b. Vérifier le pipeline cloud ADR-0012 (auto-upload, MY REPLAYS, LOCAL + SYNC, deep-link, mobile 800x360)
task replay:verify:cloud

# 5. Vérifier sur smartphone Android connecté en ADB (rapide ou temps réel à l'écran)
task replay:adb
task replay:adb -- --only sector1 --live

# 6. Vérifier l'environnement OBS Studio (obs-websocket, VA-API, X11, PipeWire)
task obs:check

# 7. Enregistrer un replay 100 % en 1920x1080@60 + audio isolé via OBS Studio (arrière-plan par défaut)
task replay:video TARGET=sector1
task replay:video TARGET=campaign FORMAT=mp4 ANALYSIS=0 BACKGROUND=1

# 8. Enregistrer un run live/manuel (écoute casque active par défaut, arrêt à la fermeture ou Ctrl+C)
task record:run NAME=demo-live
task record:run NAME=boss-reveal QUERY="reveal=1"
```

Options utiles de `task replay:video` et `task record:run` :

- `WIDTH=1920 HEIGHT=1080 FPS=60` : résolution et cadence CFR OBS (plein écran sans bordure en `1080p`).
- `ENCODER=vaapi|hevc_vaapi|x264` + `RATE_CONTROL=vbr|cqp` + `BITRATE=12000 MAXRATE=16000` : encodage matériel Intel VA-API H.264 calibré YouTube `1080p60 SDR` (`12 Mb/s`, ~`380 Mo` pour `4m17s` ; `CQP` ou `hevc_vaapi` / `x264` surchargeables).
- `AUDIO=isolated|desktop|off` + `MONITOR_AUDIO=0|1` : sink virtuel PipeWire dédié (`PULSE_SINK` + `PULSE_PROP=application.name=IronBastionRec`, zéro micro/notification) ; `MONITOR_AUDIO=1` renvoie aussi l'audio dans le casque sans polluer la piste capturée.
- `BACKGROUND=1|0` : en mode `replay`, place automatiquement la fenêtre Chrome sous la fenêtre active (`Xcomposite` continue de capturer en `60 fps` sans voler le focus).
- `FORMAT=mp4|mkv` : OBS enregistre en `.mkv` anti-corruption puis remuxe sans perte (`-c copy -movflags +faststart`) vers `.mp4` YouTube.

> Pour le guide complet **OBS Studio + préparation master YouTube (`hqdn3d`/`libx264`) + configuration Google OAuth2 & `yutu`**, voir [Capture OBS & Upload YouTube](capture-obs-et-upload-youtube.md).

Paramètres URL disponibles en direct après `task play` :

- **Gate production `window.__IRON_BASTION__` (`src/app/debugApi.js`)** : l'API mutable de diagnostic est exposée par défaut uniquement sur loopback (`localhost`, `127.0.0.1`, `::1`, `*.local`) et hôtes LAN privés RFC1918 (ADB Wi-Fi), ou explicitement déverrouillée sur domaine public HTTPS via un flag de diagnostic (`?debug=1`, `?capture=1`, `?giInspector=1`, `?shadowDebug=1`, `?shadowInspector=1`, `?shaderDebug=1`, `?aoDebug=1`, `?wireframe=1`, `?bootprof=1`, `?replay=...`) — gate client-side (non frontière serveur).
- `?replay=replays/sector1.ibr2` : lance le replay en lecture visible temps réel (`&analysis=1` ouvre l'overlay SF6 `F5`).
- `?replay=last` : rejoue directement le dernier run humain sauvegardé en `localStorage` (`task replay:last`).
- `?replay=cloud:<id>` : charge et lance un replay archivé sur `api/replays.php` (ajouter `&scope=admin` depuis une session dashboard authentifiée).
- `?replayCloud=1` / `?noReplayCloud=1` : force ou désactive l'auto-upload cloud sur `localhost` (`task play` active `?replayCloud=1` automatiquement).
- `?replay=replays/sector1.ibr2&capture=1` : charge en mode stepping déterministe (`stepDeterministicFrame`).
- `?noattract=1` : désactive le replay de campagne en fond du menu.
- `?reveal=1|2|3` : monte la barre d'inspection d'intro Boss ([src/ui/revealInspector.js](../../src/ui/revealInspector.js), coût zéro hors `?reveal=`).
- `?aoDebug=1` : affiche directement le buffer Ambient Occlusion en niveaux de gris purs (ou via **`task play:ao`**, et commutable en jeu dans **`F3`** _AO Debug View_).
- `?warmupProbe=1` : active le collecteur léger `window.__WARMUP_TELEMETRY__` (`src/core/warmupTelemetry.js`) pour tracer les jalons de mise en régime par stage (`photogrammetry`, `bakedAo`, `waterSoftShadow`, `pmrem`, `staticShadows`, `waterReflections`, `precomputedGi`, `lazyBiome`, `wave2`).
- `?wireframe=1` : active la vue fil de fer sur la géométrie opaque (décors, ennemis, boss, Arwing) tout en gardant ciel, océan et VFX transparents pleins (également commutable dans **`F3 → SYSTEM → Debug → WIREFRAME DEBUG VIEW`** après `Ctrl+Shift+D` / `?debug=1`, et via `window.__IRON_BASTION__.setWireframe(bool)`).
- `?aaDebug=edges|split|spec` : active les vues debug Anti-Aliasing (**`task play:aa MODE=split|edges|spec`**, ou dans **`F3 → SYSTEM`** après `Ctrl+Shift+D` / `?debug=1`) : arêtes FXAA cyan/rouge, écran scindé A/B (gauche ON / droite OFF) ou heatmap variance Specular AA.
- `?giDebug=1` : affiche directement l'irradiance RGB de la Global Illumination curviligne `uGiSliceLut` (**`task play:gi`**, ou commutable en jeu dans **`F3`** _GI Debug View_).
- `?giInspector=1&noattract=1` : ouvre directement le **GI Inspector (`F7`)** (**`task play:gi-debug`**) avec overlay 3D `640` sondes `5×4×32` (régime actif `[CORRIDOR|ARENA]` `IBGI` v2), BVH live `LineSegments` 1-DC sans diagonales (`Hidden | BVH Auto | BVH + Emit | All Leaves`, synchronisé cascade S3 et scrub `F6`), émetteurs HDR, bascule `Off / 1-Bounce / 2-Bounce`, 5 vues debug shader et mesure live `ΔE` contre vérité terrain BVH (`1B|2B`).
- `?shadowDebug=1` : affiche le masque d'ombres portées pur (**`task play:shadows`**, ou **`task play:water-shadows`** directement sur le replay campagne pour inspecter l'ancrage 1:1 des ombres nuages/piliers sur l'océan en niveaux de gris).
- `?waterReflDebug=1` : affiche le buffer brut des réflexions eau planaires (**`task play:water-reflections`**, commutable via **`F3`** _Water Debug_).
- `?shipRefl=0..4` / `?shipReflDebug=1|2|3` : force le palier de reflets 360° Arwing (`0` Off, `1` Eco `32 px`, `2` `64 px 1/2`, `3` `64 px Full`, `4` `128 px Ultra`) ou ouvre la vue debug dédiée (**`task play:ship-reflections`**, commutable via **`F3 → SYSTEM`** _Ship Refl Debug View_ : `1` Chrome miroir isolé, `2` Chrome + croix 2D 6 faces cubemap, `3` défaut + **cube 3D englobant `7.4 m` dans le monde 3D** ; guide détaillé : [Reflets 360° Arwing & Vues Debug](../explanation/reflexions-vaisseau-360.md)).
- `?cloudMode=0|1|2|3` / `?cloudDebug=1|2|3` : force le mode de ciel/nuages panoramiques 2.5D (`0` Legacy 2D `v2`, `1` `PANO_LITE` `1024×256` aniso `1×`, `2` `PANO_HIGH` `2048×512` aniso `2×` + cirrus + ombres océan `0.36 × WATER SHADOWS`, `3` `PANO_ULTRA` aniso `4×` + cirrus 3-taps + silver lining `1.28×`) ou ouvre la vue debug dédiée (**`task play:clouds MODE=1|2|3`**, commutable dans **`F3 → SYSTEM`** _Cloud Debug View_ : `1` Bandes B0/B1/Cirrus + repère couture `±π`, `2` Masque Ombres Nuages Océan + contour pénombre, `3` Split-screen A/B `Legacy 2D | Pano 2.5D` ; inspection runtime via `window.__IRON_BASTION__.getCloudStats()` et régénération build-time bit-à-bit depuis `assets-src/clouds/` via `task clouds:build` — voir [Ciel & Nuages Panoramiques 2.5D](../explanation/ciel-et-nuages-panoramiques-2-5d.md) et [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md)).
- `?waterPenDebug=1` : affiche la vue debug pénétration eau & rides analytiques sur grille `4 m` anti-aliasée analytiquement (**`task play:water-penetration`**, commutable via **`F3`** _Water Debug_).
- `?shadowInspector=1&noattract=1` : ouvre directement le **Shadow Inspector (`F6`)** (**`task play:shadow-debug`**) avec horloge déterministe (`Space` Play/Pause, `[` / `]` step `±1f` / `Shift` `±5f`), 3e caméra + frustums + `Player PiP`, **vue color-codée Rôles Ombres (`Tous / Occluders / Receivers`) + recensement live des passes**, Depth PiPs et passe fullscreen **Micro-Patchs** (_Projeté / Micro-Patchs / Patchs + Sol_, grilles lixels anti-aliasées analytiquement).

### Sondes visuelles, audit VRAM & contrôles formels WebGL2 (`probe:*`, `audit:vram`)

```sh
# Audit & Verrou GPU/VRAM par preset (MOBILE..ULTRA) + sweep 6 stages (S1–S3 + 3 Boss, shaders, 0 VBO mort, 0 leak F6)
task audit:gpu

# Audit WebGL2 Vulkan headless des appels GL/frame (?glAudit=1 : useProgram, bindTexture, bindVAO, uniform*, draw*) + gate UBO N2
task audit:gl-calls

# Audit hybride de visibilité géométrique S1–S3 (PVS BVH analytique < 3 s + ID-Buffer GPU Vulkan sur replays/campaign.ibr2)
task audit:visibility:check          # Verrou CI 6/6 régimes (--bvh --fail-on-dead, exit 2 si DEAD > 0)
task audit:visibility -- --bvh
task audit:visibility -- --all --fail-on-dead
task audit:visibility -- --bvh --sector 3 --regime boss

# Audit topologique & géométrique global headless Node (56 entités / 429 meshes, soudure ε=1e-4, 2-manifold ∂M = ∅, BVH self-intersections, ratchet baseline)
task audit:topology
task audit:topology:fast
CLI_ARGS="--markdown" task audit:topology
CLI_ARGS="--write-baseline" task audit:topology
# Note : THREE.InstancedMesh est audité sur sa géométrie prototype uniquement (placements inter-instances non expansés).
# Note : renommer un matériau peut déplacer un mesh entre STRICT et SHEET (heuristique nom) — relancer `task audit:topology` et revoir `--write-baseline` si volontaire.

# Matrice complète Workstation Vulkan local (5 presets × 6 cuts humains -> benchmarks/ + dashboard VitePress)
task perf:matrix:desktop

# Mode VSync-independent (uncapped) + comparateur A/B (seuil ±3 % / bruit 0.15 ms ; `--fail-on-regression` exit 2 ; fallback legacy avg si baseline pré-Option C)
UNCAPPED=1 task perf:matrix:desktop
task perf:matrix:desktop -- --compare /tmp/base/profile.v1.json /tmp/cand/profile.v1.json --fail-on-regression

# Sonde Global Illumination curviligne uGiSliceLut (Off/1B/2B, SSIM/FLIP/ΔE, Debug, Inspecteur F7, anti-leak)
task probe:gi
task gi:bake:check
task perf:gi
task perf:gi:adb -- --serial <DEVICE_IP:PORT> --browser com.android.chrome

# Sonde Ambient Occlusion (Off / Full / Debug sur S1–S3 + 3 Boss, stats bake & Contact AO)
task probe:ao

# Sondes Hydrodynamique Eau (surface GGX, réflexions planaires, pénétration/rides & ?waterPenDebug=1)
task probe:water
task probe:water-reflections
task probe:water-penetration
task perf:water-reflections

# Sonde & Benchmark Reflets Dynamiques 360° Arwing (Ciel/Eau/Décor/Ennemis S1–S3, Chrome/Cube Cross, Hangar IBL)
task probe:ship-reflections
task perf:ship-reflections

# Sonde Ombres Statiques + Boss Low-Poly (Off / On / Debug sur S1–S3 + 3 Boss)
task probe:shadows

# Sonde Shadow Inspector F6 (S1/S2/S3 Boss Entry, Rôles Ombres + Recensement, Micro-Patchs 1x 0-clip, Light Eye, bench GPU, anti-leak 20 cycles)
task probe:shadow-inspector

# Benchmark empirique localité cache texture L1/L2/DRAM GPU (Workstation Vulkan + Redmi ADB Chrome)
task perf:shadow-cache
task perf:shadow-cache:adb -- --serial <DEVICE_IP:PORT> --browser com.android.chrome

# Benchmark A/B Anti-Aliasing Fusionné (FXAA 3.11 + Specular AA vs OFF vs MSAA4, Desktop Vulkan + Redmi ADB)
task perf:aa
task perf:aa:adb -- --serial <DEVICE_IP:PORT> --browser com.brave.browser

# Benchmark A/B Pyrotechnie Volumétrique Lots Pyro-1..3 (6 stages S1–Boss 3, gl.finish() VSync-free, Desktop Vulkan + Redmi ADB Brave 120 Hz)
task perf:pyro -- --compare-ref main --presets HIGH,MOBILE
task perf:pyro:adb -- --serial <DEVICE_IP:PORT> --browser com.brave.browser --presets MOBILE,HIGH

# Lancer le jeu directement en vues debug (Shadow Inspector F6, GI Inspector F7, GI Debug, AO, AA, Réflexions / Pénétration Eau)
task play:shadow-debug
task play:gi-debug
task play:gi
task play:ao
task play:aa
task play:water-shadows
task play:water-reflections
task play:water-penetration
```

Classes d'actifs géométriques audités :

- `STRICT_CLOSED_2_MANIFOLD` : objets fermés étanches (Arwing, ennemis, rochers massifs, obus).
- `TERRAIN_SKIRT_OPEN_BOTTOM` : terrains de couloir et reliefs avec jupe de raccordement ouverts en bas.
- `OPEN_MANIFOLD_SHEET` : feuillages alpha-cutout, cascades, bannières et surfaces minces ou ouvertes.

> [!TIP]
> **Lecture de `task audit:visibility`** : la Voie A (`--bvh`) évalue en `< 3 s` (Node headless) l'occlusion analytique `src/core/visibilityPvs.js` sur le volume caméra `Ω_cam` + `Ω_photo`, tandis que la Voie B (`--gpu`) rend un **ID-Buffer** 24-bit sur l'intégralité de `replays/campaign.ibr2` (`--step 12` par défaut) sous Chromium Vulkan. Chaque entité reçoit une classe (`DEAD`, `PHOTO_ONLY`, `SECONDARY` ombre/reflet uniquement, `LOW_ROI` < 0,3 % écran pour `> 2000` tris, `HERO`) et un score de gaspillage `wasteScore = tris × (1 - max(pvsPrimary, 0.5·pvsShadow, 0.5·pvsRefl))`. La cible **`task audit:visibility:check`** (`--bvh --fail-on-dead`) agit comme **verrou CI/QA 6/6 régimes** (échoue si `DEAD > 0`).

> [!TIP]
> En vol, combinez **`F2`** (_Hardware Profiler_ : `Frame DC / Tris / Obj`, `Last Static Bake`, `Shadow Map / PCF`, `Shadow VRAM / CPU`, `GPU VRAM Est.`) et **`F6`** (_Shadow Inspector_ : vue `Rôles Ombres`, recensement par passe, `Depth PiP`, `Micro-Patchs`). Pour le guide illustré complet des codes couleurs, des réglages `F6` et du rapprochement `F2` ↔ `F6`, consultez [Ombres Portées & Shadow Inspector](../explanation/static-shadows.md).

### Inspecter en boucle les approches Boss (`task play:reveal`)

```sh
# S1 Iron Bastion (défaut), S2 Canyon Goliath ou S3 Mecha-Boa
task play:reveal LEVEL=1
task play:reveal LEVEL=2
task play:reveal LEVEL=3
```

Raccourcis actifs dans l'inspecteur :

- **`1` / `2` / `3`** : basculer instantanément vers l'approche Boss S1, S2 ou S3.
- **`R`** : relancer la séquence (`BOSS_APPROACH 3.0 s` → freinage Hermite C¹ `BOSS_REVEAL 2.0 s` → `BOSS_COMBAT`).
- **`T`** : basculer en direct **A/B `INGRESS` vs `LEGACY`** (`state.debugBossIngressOff`).
- **`0.25x` / `0.5x` / `1x`** : ralenti de contrôle visuel (`state.debugSpeedMul`), **Loop ON/OFF**, et **`P`** pour figer en Mode Photo.

## 4. Auditionner le studio audio (`bgm.html`), éditer les `.mid` et vérifier la banque `IBSF`

```sh
# Ouvrir la console studio standalone (6 partitions .mid, bascule ORCHESTRAL / RETRO SYNTH, EQ & mixeur)
task bgm

# Vérifier l'intégrité, la synchro timing SSOT et le round-trip bit-à-bit des 6 partitions Standard MIDI
task bgm:midi:verify

# Regénérer la banque orchestrale IBSF v1 (28 zones IMA-ADPCM) depuis FluidR3_GM.sf2 (MIT)
task bgm:soundbank:pack
```

Les 6 partitions (`assets/bgm/{level1,boss1,level2,boss2,level3,boss3}.mid`) sont au format **Standard MIDI File Type 1** : elles s'ouvrent directement dans tout DAW (MuseScore, Qtractor, LMMS, FL Studio, Ableton). Sous Qtractor (Linux), démarrer `timidity -iA` puis relier `Qtractor / Master` → `TiMidity / TiMidity port 0` dans `View → Connections (F8) → MIDI` pour une écoute directe sur `FluidR3_GM.sf2`. Après toute modification MIDI, lancer `task bgm:midi:verify` et `task st4d:sync`.

## 5. Installer les hooks de sécurité et exécuter la QA

```sh
# Activer le hook Git pre-commit (gitleaks staged, sanitize_docs, format, lint)
task hooks:install

# Vérification rapide + audit privacy/gitleaks + QA complète
task check
task qa

# Chaîne complète incluant E2E WebGL & multi-touch + build strict docs
task verify       # Local rapide : auto Vulkan + TEST_CONCURRENCY<=4 + E2E_JOBS=2
task verify:cool  # Mode silence laptop : Vulkan + TEST_CONCURRENCY=2 + E2E_JOBS=1
task verify:ci    # Reproduction CI stricte : CI=true + E2E_GPU=swiftshader + E2E_JOBS=1
task doc:check
```

## 6. Déployer atomiquement ou effectuer un rollback (o2switch)

```sh
# 1. Simulation sans écriture distante (exécute gitleaks + build + rsync --dry-run)
task o2switch:dry-run

# 2. Déploiement atomique (releases/<ts> + symlink + vérification HTTP 200)
task o2switch:deploy

# 3. Retour instantané vers la release précédente en cas d'anomalie
task o2switch:rollback

# 4. Vérifier le symlink actif et les codes HTTP publics
task o2switch:status
```

## 7. Régénérer les atlas nuages 360° (build-time, _from scratch_)

Les 6 cumulus sources bruts (`cloud_raw_01.jpg .. cloud_raw_06.jpg`, `2.5 Mo`) sont versionnés dans [assets-src/clouds/](../../assets-src/clouds) — **volontairement hors de `assets/`** afin de ne jamais être copiés dans le bundle de production `dist/` par [build_prod.mjs](../../scripts/build_prod.mjs).

```sh
# Prérequis : Python 3 + Pillow + cwebp (libwebp)
# Régénère bit-à-bit assets/clouds/sky-clouds-pano.webp (2048×512) & -lite.webp (1024×256)
task clouds:build

# Optionnel : tester un autre lot de 6 photos cumulus sans écraser les sources
task clouds:build INPUTS_DIR=/chemin/lot-6-cumulus CLOUDS_OUT_DIR=/tmp/test-clouds
```

Voir [Ciel & Nuages Panoramiques 2.5D](../explanation/ciel-et-nuages-panoramiques-2-5d.md) et [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md).
