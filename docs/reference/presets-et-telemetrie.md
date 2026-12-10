# Référence : Presets, Capacités & Spécifications

Valeurs normatives **générées automatiquement** depuis les modules sources (`src/core/settings.js`, `src/entities/worldArenas.js`, `src/audio/`, `src/entities/`) via `task st4d:sync` → `docs/data/st4d.constants.json` et verrouillées contre tout drift en CI (`tests/st4d.test.mjs` + `tests/docDrift.test.mjs`).

## 1. Presets Graphiques & Audio (`src/core/settings.js`)

<ReferenceSpecsTables section="presets" />

### 1.1 Profils d'Architecture GPU & Télémétrie (`src/core/gpuProfile.js` · [ADR-0009](../adr/0009-gpu-architecture-profiles.md))

Au démarrage WebGL2, `probeWebGLGpuProfile()` classe le matériel en 4 profils (`TBDR_MOBILE`, `IGPU_DESKTOP`, `DGPU_DESKTOP`, `SOFTWARE`, avec repli heuristique sous masquage Brave Shields) pour appliquer automatiquement au premier boot le preset optimal, la politique Bloom (`kawase-non-ultra` / `unreal` / `fast`), le plafond d'anisotropie (`1×` / `8×` / `16×`), la résolution PMREM (`64` / `256`) et le snapping natif des samples `RGBA16F` (`resolveSupportedMsaaSamples()`).

- **Overrides URL QA** : `?gpuProfile=tbdr|igpu|dgpu|software|auto`, `?aa=off|spec|fxaa|msaa2|msaa4`, `?shipRefl=0..4` et `?cloudMode=0..3`.
- **UI `F3 → GRAPHICS`** : bandeau matériel détecté, marqueur `★` sur le preset recommandé, conseils dynamiques, bouton `AUTO (GPU)` (`resetToGpuOptimal()`), sélecteur **`SHIP REFLECTIONS`** (`GPU_SHIP_REFL_BUDGETS`, [ADR-0015](../adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps.md)), sélecteur thermique opt-in **`FPS CAP (THERMAL)`** (`FPS_CAP_OPTIONS = [0, 60, 90, 120]`, défaut `Native (rAF)`, borne automatiquement le plancher DRS sans modifier la simulation `60 Hz`), budgets pyrotechnie par preset (`GPU_PYRO_BUDGETS`, [ADR-0014](../adr/0014-pyrotechnie-volumetrique-pbr-lots-1-a-3.md)) et réglages live **`SMOKE BRIGHTNESS`** (`0.05` → `0.95`, défaut `0.40`) & **`SMOKE OPACITY`** (`25 %` → `140 %`, défaut `100 %`).
- **Télémétrie SQLite & Replays Cloud** (`api/migrations/001..008`, voir [ADR-0010](../adr/0010-telemetry-server-security-and-sqlite-architecture.md) et [ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md)) : enregistre `gpu_profile_id`, `gpu_profile_arch`, `gpu_profile_source`, `has_multisampled_rtt`, `effective_msaa`, `fxaa`, `specular_aa`, `bloom_mode`, `aniso_active`, `gi_mode` et `water_refl_mode` par session (visibles dans le dashboard paginé et l'export CSV/JSON), protégé par `write_key_hash`, sessions serveur révocables `dash_sessions`, rate-limit atomique et `auto_vacuum = INCREMENTAL`. `src/app/sessionTelemetry.js` isole strictement la lecture de replays (`SESSION_STATE.REPLAY_*` et `PHOTO_INSPECT` ouvert depuis un replay) de la comptabilisation gameplay (`playing_sec`, `played`, `bestScore`, `inputs`, `runStats`, `lastOutcome` et `perf.scope = 'gameplay'`). L'archivage automatique et transparent des replays `.ibr2` (zéro bouton manuel `SYNC`) est gouverné par un toggle dédié `settings.replayCloud` dans `F3 → SYSTEM` (indépendant de `settings.telemetry`), avec identité joueur opaque `ib_player_token`, outbox offline write-ahead `ib_replay_outbox_v1` en `localStorage` (écrite avant le `POST`, checkpoint périodique `20 s` / `1 200` ticks en vol, `visibilitychange(hidden)` en WAL seul, et `pagehide` hybride WAL + `fetch({ keepalive: true })` `≤ 56 KiB` dès `≥ 5 s` / `300 ticks` marqués `INTERRUPTED`, avec upgrade atomique serveur `INTERRUPTED → VICTORY/GAME_OVER/ABORT` sur même `run_id`) et suppression côté joueur par **soft-delete serveur (`player_deleted_at`)** préservant tous les binaires uploadés pour l'administration (override URL `?replayCloud=1` / `?noReplayCloud=1`). Côté administration (`api/dashboard.php`), l'onglet **`Replays`** expose la liste paginée/filtrable de tous les joueurs (y compris runs masqués `HIDDEN` via `r_vis`, secteur, période, score min, `app_version`, `sim_version` alignée sur `IB_REPLAY_CURRENT_SIM_VERSION`, `gpu_profile`, préfixe `player_hash`, issue dont `INTERRUPTED`, tri), le suivi de quota SHA-256 (stockage content-addressed shardé `replays/<aa>/<sha256>.ibr2` sur 256 sous-dossiers `00..ff` à zéro collision et refcount SQLite avant `unlink`, requêtes `credentials: 'same-origin'` compatibles cookie Tiger Protect `o2s-chl` et recyclage `pkill -TERM lsphp` au déploiement), la lecture sécurisée **`Watch`** (`../index.html?replay=cloud:<id>&scope=admin` via cookie `ib_dash_auth`), le téléchargement **`.ibr2`** pour `task replay:inspect` et la suppression modération protégée par CSRF (vérifiés en E2E Docker Desktop + Redmi ADB avec screencasts MP4 via `task replay:verify:admin:adb`).

*(Sur PC non tactile en `HIGH`/`ULTRA`, `anisotropy = 8` est activée ; le `renderer.shadowMap` natif est désactivé sur tous les presets (`shouldEnableShadows() === false`) au profit des [Ombres Portées Statiques, Boss Low-Poly & Light Frustum Optimization](../explanation/static-shadows.md) en `RedFormat` + Depth Clamping + 2D OBB — `staticShadowMode = 1` Fast 1-tap `1.5 Mo` en `MOBILE`/`PERFORMANCE`, `2` Stratified Vogel/Poisson IGN + PCF adaptatif `> 125 m` `3.0–10.0 Mo` en `BALANCED`/`HIGH`/`ULTRA`, inspectables via `?shadowDebug=1` et `F6` `?shadowInspector=1`. L'Arwing MK-IV utilise l'ombre de proximité **L3 Contact AO** à `0` DC shadow map. Le **Bloom 3 niveaux** (`resolveBloomMode()` — [ADR-0006](../adr/0006-zero-realloc-drs-kawase-bloom-honest-1pct.md)) route `MOBILE`/`BALANCED` sur `FastBloom` inline `0` RT, `HIGH`/`PERFORMANCE` sur pointeur tactile vers **Dual-Kawase 2-Mip** (`2` RTs / `3` passes fusionnées dans `CinematicLensPass`), et Desktop/`ULTRA` vers `UnrealBloomPass` (`11` RTs lazy). Le **DRS** est zéro-réallocation par sub-viewport sur `msaa = 0` (`scissorTest = false`) et redimensionne le RT sous hystérésis sur `ULTRA` (`msaa = 4`), tandis que le HUD/Profiler `F2` calcule le **`1% Low` honnête** (moyenne exacte du 1 % des pires frames) + `maxDtMs` et affiche `(DRS/<allocW>)` lors d'un abaissement d'échelle. Les [Réflexions Eau Planaires](../explanation/hydrodynamique-eau-sillages-splashes.md) s'adaptent via `waterReflectionMode` (`0` Off en `MOBILE`/`PERFORMANCE`, `1` Half-Rate `256×144` en `BALANCED`, `2` Full-Rate `320×180`/`384×216` en `HIGH`/`ULTRA`, inspectables via `?waterReflDebug=1` et `?waterPenDebug=1`, commutable dans `F3` et télémétré dans le Profiler `F2`). Les [Nuages Panoramiques 2.5D 360°](../explanation/ciel-et-nuages-panoramiques-2-5d.md) (`sky-dome-360-v3`, [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md)) se règlent via `cloudMode` (`0` Legacy 2D, `1` `PANO_LITE` `1024×256` `1.33 Mo` aniso `1×` en `MOBILE`/`PERFORMANCE` + garde `TBDR_MOBILE`, `2` `PANO_HIGH` `2048×512` `5.33 Mo` aniso `2×` + cirrus + ombres océan en `BALANCED`/`HIGH`, `3` `PANO_ULTRA` aniso `4×` + cirrus fin 3-taps `>2.5` + silver lining `1.28×` en `ULTRA`, inspectables via `?cloudMode=0..3` et `getCloudStats()`). L'Ambient Occlusion hybride 3 couches — `aoMode = 2` Full, `aoIntensity = 1.0` — reste active par défaut sur les 5 presets via `?aoDebug=1`, et la gouvernance VRAM est verrouillée en CI par `task audit:vram` (`MOBILE 28.79 Mo` → `ULTRA 126.91 Mo`, `88/95` progs, `0` warning de gaspillage).)*

## 2. Pools & Batching (`src/entities/worldArenas.js` + `src/core/arena.js`)

<ReferenceSpecsTables section="pools" />

### Silhouette HUD Intégrité Cellule (0-Reflow)

Le panneau supérieur gauche intègre une silhouette vectorielle SVG 7 zones (`#airframe-svg` : `core`, `gdiff_l/r`, `wing_inner_l/r`, `wing_tip_l/r`) et un badge `#airframe-status` mis à jour exclusivement par commutation de classes CSS via `domCache` (`src/ui/hud.js`) afin de garantir **0 reflow Blink** en vol :

| Classe CSS | Seuil | Visuel |
| :--- | :--- | :--- |
| `.af-intact` | `HP >= 65%` | Cyan translucide (`#57e6ff`) |
| `.af-worn` | `30% <= HP < 65%` | Ambre (`#ffbe4d`) |
| `.af-crit` | `HP < 30%` | Rouge critique (`#ff4c65`) |
| `.af-lost` | Pièce arrachée | Contour fantôme pointillé rouge (`stroke-dasharray: 2.5 2`) |

## 3. Partitions MIDI (`SoundEngine`)

<ReferenceSpecsTables section="bgm" />

## 4. Catalogue des Modèles 3D — Vaisseaux, Bosses & Décors (29 modèles)

- **Draw calls (intact)** : nombre réel de `THREE.Mesh` visibles envoyés au GPU pour **1 instance intacte** au repos.
- **Meshes arbre** : nombre total de `THREE.Mesh` dans la hiérarchie (inclut les sous-meshes cachés par défaut : moignons de fracture `fractureStubs`, faisceaux boss, effets conditionnels).
- **Fusionné (`aPartId`)** : plusieurs sous-pièces statiques concaténées en un seul `BufferGeometry` (`mergeStaticGeometry` dans `src/entities/loft.js`) pour minimiser les draw calls tout en permettant le masquage/démembrement GPU par pièce.
- **Instancié (partagé)** : une seule géométrie + matériau réutilisée par toutes les occurrences du couloir via `THREE.InstancedMesh` (`src/entities/sceneryLod.js`) — toutes les copies d'une classe coûtent 1 seul draw call par sous-pièce.

<ReferenceSpecsTables section="models" />

> Pour manipuler ces 29 modèles en WebGL2 temps réel (hitboxes SSOT, démembrement, défragmentation 3D), rendez-vous dans le [Labo Inspecteur 3D](../labo/inspecteur-arwing-et-modeles.md).
