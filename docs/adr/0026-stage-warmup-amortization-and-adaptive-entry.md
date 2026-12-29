# ADR-0026 — Mise en Régime par Stage S1–S3 (Warm-up) & Entrée Adaptative

- **Statut** : Accepté (**Epic `#257` — Phases 1 `#260`, 2 `#258` & 3 `#259` livrées**)
- **Date** : 2026-12-29
- **Portée** : `stageReadiness.js`, `r8ExtractWorker.js`, `sectorBanner.js`, `sectorLifecycle.js`, `replayWiring.js`, `environment.js`, `warmupTelemetry.js`, `bootPrefetch.js`, `debugApi.js`, `perf_warmup.mjs`, `warmup_metrics.mjs`, `warmup_inventory.mjs`, `warmup_e2e_demo.mjs`, `check_boot_budgets.mjs`

---

## 1. Contexte Empirique (Phase 1 `#260` — Baseline `64/64`)

Si le chemin critique boot initial était déjà verrouillé (`B0 → B9`, [ADR-0020](./0020-boot-prebake-ibuv-ibtx-binary-packs.md)), l'entrée dans les secteurs `S1`, `S2` et `S3` — en campagne continue comme en accès direct (`#level1..3`, `retrySector()`, seek `.ibr2`) — présentait encore des pics synchrones, du pop-in de photogrammétrie/AO et des compilations shader tardives.

L'audit instrumenté Phase 1 (`task perf:warmup` Desktop `1920×1080` Vulkan + `task perf:warmup:adb` Redmi Note 13 Pro+ 5G `com.brave.browser` `120 Hz`, **`64/64`** mesures baseline sur `49` ressources SSOT) a isolé le **Top-5 des goulots** :

1. **Extraction R8 synchrone sur le main thread** lors du décodage des packs Baked AO / textures.
2. **Churn S1** et recompilations `WebGLProgram` tardives (`Δprog = 37` en S1, `ΔWebGLProgram = 2..4` à l'entrée S3).
3. **Bakes PMREM répétés** lors des bascules de biome (sans verrouillage secteur ni cache des `3` biomes).
4. **Uploads GPU groupés** (photogrammétrie + AO + `G-Ring` avec `needsUpdate` redondants) créant des frames `100–333 ms` en accès direct Desktop et `183–274 ms` sur Mobile.
5. **Déclenchement trop tardif** de la préparation S3 (`sector3Spawn` à l'entrée S3) et **absence de contrat de readiness** garantissant un Frame 1 complet sans pop-in.

---

## 2. Architecture Retenue : Phase 2 (Plancher) + Phase 3 (Entrée Adaptative)

```mermaid
flowchart LR
  Boot["Boot / Title (S1 Attract)"] --> Worker["r8ExtractWorker.js (Blob Worker R8)"]
  Boot --> Cache["Cache PMREM 3 Biomes + lockedSectorPmrem"]
  S1["Sector 01 Play"] -->|"BOSS_DEFEATED look-ahead"| S2Prep["Warm-up S2 (zéro churn)"]
  S2Prep --> S2["Sector 02 Play"]
  S2 -->|"delayMs: 2200 (milieu S2)"| S3Prep["scheduleSector3BackgroundWarmup"]
  Direct["Accès Direct #level1..3 / retry / seek"] --> Hold{"stageReadiness.js (5 checks)"}
  S3Prep --> Hold
  Hold -->|"ready == true (0 ms)"| Frame1["Frame 1 complet (0 pop-in, 0 ULP IBR2)"]
  Hold -->|"pending > 300 ms"| Banner["Screen 05 Calibration (WARP GATE)"]
  Banner -->|"ready ou cap 2.4s PC / 3.6s Mob"| Frame1
```

### 2.1 Phase 2 (`#258`) — Réduction du plancher GPU / CPU / VRAM

- **Blob Worker R8** ([r8ExtractWorker.js](../../src/graphics/r8ExtractWorker.js)) : déport hors thread principal de l'extraction des canaux R8.
- **Zéro churn S1** : suppression des réallocations/recompilations redondantes au lancement S1 (`Δprog` `37 → 25`, **`-32.4 %`**).
- **Cache PMREM 3 biomes + `lockedSectorPmrem`** ([environment.js](../../src/graphics/environment.js)) : préservation des environnements par biome sans rebake inutile ; sur tier mobile contraint, éviction ciblée des cubemaps inactifs via `evictInactivePmrem()`.
- **`G-Ring` à `0` `needsUpdate` parasite** et **uploads échelonnés** (photogrammétrie et Baked AO soumis par budget/frame).
- **Look-ahead `BOSS_DEFEATED`** et **décalage S3 Wave-2 (`delayMs: 2200`)** dans [replayWiring.js](../../src/app/replayWiring.js) / [sectorLifecycle.js](../../src/app/sectorLifecycle.js) : la préparation S3 s'exécute au milieu stable de S2 (1 seule frame `sector3Spawn` `~66–83 ms` au lieu d'un stall d'entrée S3 ou d'une queue `TTSS` S1 à `1 350 ms`).

### 2.2 Phase 3 (`#259`) — Arbitrage `A + B + D + E` et rejet de `C` (_Safe Ramp-in_)

| Option                                       |  Décision   | Justification / Tradeoff explicite                                                                                                                                                                                                          |
| :------------------------------------------- | :---------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Contrat `stageReadiness.js` (5 vérif)** | **Retenue** | Vérifie `photo`, `bakedAo`, `pmrem`, `lazyBiome` (S3) et `waterShadow` avant de libérer les ticks de simulation ; les packs photogrammétrie en erreur comptent comme `settled` pour éviter tout deadlock offline.                           |
| **B. Budgets adaptatifs Desktop vs Mobile**  | **Retenue** | `DESKTOP_POLICY` (`maxHoldMs: 2400`, `photo: 2→4/f`, `ao: 2→4/f`, `evictInactivePmrem: false`) vs `MOBILE_POLICY` (`maxHoldMs: 3600`, `photo: 1→2/f`, `ao: 1→2/f`, `evictInactivePmrem: true`).                                             |
| **C. _Safe Ramp-in_ (simulation ralentie)**  | **Rejetée** | Après Phase 2, le résiduel n'est plus que **`83–417 ms << 1.5 s`** : ralentir/interpoler la physique pendant l'entrée ajouterait un risque de rupture de timeline et de dérive **IBR2 (`≠ 0 ULP`)** pour un gain UX nul.                    |
| **D. Mode Calibration Screen 05**            | **Retenue** | Réutilise `#sector-banner` ([sectorBanner.js](../../src/ui/sectorBanner.js)) avec classe `staging-hold` après **`bannerDelayMs: 300 ms`** (`WARP GATE // CALIBRATING · SYNCING SECTOR SYSTEMS · X%`), invisible sur entrée rapide (`0 ms`). |
| **E. Éviction PMREM Mobile**                 | **Retenue** | Libère les cubemaps distants uniquement sur `MOBILE_POLICY` (`evictInactivePmrem: true`) afin de contenir le pic VRAM sur TBDR mobile sans pénaliser les retours instantanés sur Desktop (`direct_retry_S3 = 0 ms`).                        |

### 2.3 Garantie `0 ULP` IBR2

Pendant un _staging hold_, seuls les ticks de simulation sont gelés tandis que `renderFrame` continue à drainer les uploads GPU. **Aucune ligne** de `src/physics/` ou `src/gameplay/` n'est modifiée : les `4/4` replays canoniques `.ibr2` conservent une parité stricte **`0 ULP`**.

---

## 3. Résultats Empiriques A/B (Phase 1 Baseline → Phase 2+3 Final)

![Comparaison A/B TTVC et maxFrameMs — Desktop 1080p Vulkan et Mobile Redmi 120 Hz](/images/warmup/warmup-ab-gains.svg)

### 3.1 Desktop `1920×1080` Vulkan (`HIGH` / `ULTRA`)

| Scénario & Métrique                                | Sens | Phase 1 Baseline |                                      Phase 2+3 Final                                       |           Delta           |       Verdict       |
| :------------------------------------------------- | :--: | :--------------: | :----------------------------------------------------------------------------------------: | :-----------------------: | :-----------------: |
| `direct_level3` (`HIGH` cold) · `TTVC`             | `↓`  |     `583 ms`     |                  **`0 ms`** _(hold 1–68 ms; 853–1003 throttled 1.7 Mbps)_                  |       **`-100 %`**        | **Progression (+)** |
| `direct_level3` (`HIGH` cold) · `maxFrameMs`       | `↓`  |     `333 ms`     |                            **`33.4 ms`** _(`0` hitch `>50ms`)_                             |       **`-90.0 %`**       | **Progression (+)** |
| `direct_level2` (`HIGH` cold) · `TTVC`             | `↓`  |     `267 ms`     |                                 **`0 ms`** _(hold 81 ms)_                                  |       **`-100 %`**        | **Progression (+)** |
| `direct_level2` (`HIGH` cold) · `maxFrameMs`       | `↓`  |     `117 ms`     |                            **`16.8 ms`** _(`0` hitch `>50ms`)_                             |       **`-85.6 %`**       | **Progression (+)** |
| `direct_level1` (`HIGH` cold) · `TTVC`             | `↓`  |     `33 ms`      |                                 **`0 ms`** _(hold 68 ms)_                                  |       **`-100 %`**        | **Progression (+)** |
| `direct_level1` (`HIGH` cold) · `maxFrameMs`       | `↓`  |     `100 ms`     |                                       **`16.8 ms`**                                        |       **`-83.2 %`**       | **Progression (+)** |
| `direct_level1` (`HIGH` cold) · `TTSS`             | `↓`  |     `867 ms`     |                                        **`783 ms`**                                        |       **`-9.7 %`**        | **Progression (+)** |
| `campaign_S1` (`HIGH`/`ULTRA` warm) · `TTSS`       | `↓`  |     `867 ms`     |                **`850 ms`** _(`ULTRA 800 ms`, récupéré de `1350 ms` Ph. 2)_                |  **`-2.0 %` / `-7.7 %`**  | **Progression (+)** |
| `campaign_S1` (`HIGH`/`ULTRA` warm) · `maxFrameMs` | `↓`  |     `100 ms`     |                                     **`50.1–66.6 ms`**                                     | **`-33.4 %` à `-49.9 %`** | **Progression (+)** |
| `campaign_S1` (`HIGH`/`ULTRA` warm) · `Δprog`      | `↓`  |       `37`       |                                          **`25`**                                          |       **`-32.4 %`**       | **Progression (+)** |
| `campaign_S2` (`HIGH`/`ULTRA`) · `TTVC`            | `↓`  |  `1933–1967 ms`  | **`200–233 ms`** _(`rampP95 = 16.8 ms`; 1 frame `sector3Spawn` `~66–83 ms` à `t = 2.2 s`)_ |   **`-88 %` à `-90 %`**   | **Progression (+)** |
| `campaign_S3` (`HIGH`/`ULTRA` cold) · `TTVC/TTSS`  | `↓`  |  `2033–2133 ms`  |                           **`433.3 ms`** _(`rampP95 = 16.8 ms`)_                           |   **`-79 %` à `-80 %`**   | **Progression (+)** |
| `campaign_S3` (`HIGH`/`ULTRA` cold) · `ΔWebGLProg` | `↓`  |       `4`        |                                          **`0`**                                           |       **`-100 %`**        | **Progression (+)** |
| `direct_retry_S3` (`HIGH` cold/warm) · `TTVC/TTSS` | `↓`  |       `—`        |  **`0 ms` / `0 ms`** _(`maxFrameMs = 16.8 ms`, `Δprog = 0`, `hold = 0 ms already_ready`)_  |         `0` stall         |   **Neutre (=)**    |

### 3.2 Mobile ADB `Redmi Note 13 Pro+ 5G` (`com.brave.browser` `120 Hz`, `MOBILE`/`PERFORMANCE`)

| Scénario & Métrique                                | Sens | Phase 1 Baseline |                                 Phase 2+3 Final                                  |         Delta         |       Verdict       |
| :------------------------------------------------- | :--: | :--------------: | :------------------------------------------------------------------------------: | :-------------------: | :-----------------: |
| `campaign_S1` (`MOBILE` cold) · `maxFrameMs`       | `↓`  |    `224.5 ms`    |                                  **`116.4 ms`**                                  |     **`-48.2 %`**     | **Progression (+)** |
| `campaign_S1` (`MOBILE` cold) · `hitchCount50ms`   | `↓`  |       `10`       |                                     **`3`**                                      |     **`-70.0 %`**     | **Progression (+)** |
| `campaign_S1` (`MOBILE` cold) · `Δprog`            | `↓`  |       `37`       |                                     **`25`**                                     |     **`-32.4 %`**     | **Progression (+)** |
| `campaign_S2` (`MOBILE`/`PERF`) · `TTVC`           | `↓`  |  `1854–1921 ms`  |                       **`224–274 ms`** _(`pmrem:bake 1×`)_                       | **`-86 %` à `-88 %`** | **Progression (+)** |
| `campaign_S3` (`MOBILE` warm/cold) · `TTVC`        | `↓`  |  `1796–1871 ms`  |                     **`341–407 ms`** _(`rampP95 = 16.7 ms`)_                     | **`-77 %` à `-82 %`** | **Progression (+)** |
| `campaign_S3` (`MOBILE` warm/cold) · `maxFrameMs`  | `↓`  |  `66.5–108 ms`   |                                **`58.1–58.2 ms`**                                | **`-13 %` à `-46 %`** | **Progression (+)** |
| `campaign_S3` (`MOBILE` warm/cold) · `hitch>50ms`  | `↓`  |      `2–3`       |                                     **`1`**                                      | **`-50 %` à `-67 %`** | **Progression (+)** |
| `campaign_S3` (`MOBILE` warm/cold) · `ΔWebGLProg`  | `↓`  |      `2..4`      |                                     **`0`**                                      |     **`-100 %`**      | **Progression (+)** |
| `direct_level1` (`MOBILE` cold) · `TTVC`           | `↓`  |    `124.9 ms`    |                   **`0 ms`** _(hold `482 ms`, `Δprog 37→25`)_                    |     **`-100 %`**      | **Progression (+)** |
| `direct_level1` (`MOBILE` cold) · `maxFrameMs`     | `↓`  |    `124.9 ms`    |                                  **`74.9 ms`**                                   |     **`-40.0 %`**     | **Progression (+)** |
| `direct_level2` (`MOBILE`/`PERF` cold) · `TTVC`    | `↓`  |   `407–549 ms`   |                         **`0 ms`** _(hold `248–305 ms`)_                         |     **`-100 %`**      | **Progression (+)** |
| `direct_level3` (`MOBILE`/`PERF` cold) · `TTVC`    | `↓`  |   `590–757 ms`   |                         **`0 ms`** _(hold `31–585 ms`)_                          |     **`-100 %`**      | **Progression (+)** |
| `direct_level3` (`MOBILE`/`PERF` cold) · `max`     | `↓`  |   `183–225 ms`   |                               **`91.4–116.4 ms`**                                | **`-36 %` à `-59 %`** | **Progression (+)** |
| `direct_retry_S3` (`MOBILE`/`PERF` warm) · `TTVC`  | `↓`  |       `—`        | **`0 ms`** _(`max 41.6–50.0 ms`, `0` hitch `>50ms`, `Δprog 0`, `already_ready`)_ |       `0` stall       |   **Neutre (=)**    |
| `direct_replay_seek_S3` (`PERF` warm) · `TTVC`     | `↓`  |    `731.7 ms`    |                                  **`357.7 ms`**                                  |     **`-51.1 %`**     | **Progression (+)** |
| `direct_replay_seek_S3` (`PERF` warm) · `maxFrame` | `↓`  |    `274.3 ms`    |                                  **`158.0 ms`**                                  |     **`-42.4 %`**     | **Progression (+)** |
| `direct_replay_seek_S3` (`PERF` warm) · `hitch>50` | `↓`  |       `5`        |                                     **`2`**                                      |     **`-60.0 %`**     | **Progression (+)** |

---

## 4. Compromis (Tradeoffs)

| Ce qu'on achète (Gains mesurés)                                                                                      | Prix / Limite acceptée                                                                                                                                                          |
| :------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`TTVC = 0 ms`** sur tous les accès directs `#level1..3` et `retrySector` (`-77 %` à `-90 %` en campagne S2/S3)     | Un court _staging hold_ borné (`1–81 ms` PC warm/cold, `31–585 ms` Mobile, `853–1019 ms` cold throttled `1.7 Mbps`) retient la frame 1 jusqu'à readiness (max `2.4 s`/`3.6 s`). |
| **`ΔWebGLProgram = 0`** à l'entrée S3 (`-100 %`), **`-32.4 %` `Δprog`** S1, **`-83 %` à `-90 %` `maxFrameMs`** PC    | Une frame isolée `sector3Spawn` (`~66–83 ms`) est déplacée au milieu stable de S2 (`t = 2.2 s`) pour préserver l'ouverture S2 et l'entrée S3.                                   |
| **`0 ULP` IBR2**, **zéro changement géométrie/AO/ombres/PMREM** et éviction VRAM mobile (`evictInactivePmrem: true`) | Légère empreinte bundle supplémentaire (Phases 2+3) : **`915.1 KB` raw / `1 440.7 KB` Brotli** (`mainChunkMaxKB: 900 → 918`, `totalBrotliMaxKB: 1434 → 1444`).                  |

---

## 5. Preuves Visuelles Vérifiées (Planches WebP & Audit Vidéo E2E)

| Écran / Transition                                                                                           | Planche WebP                                                              |
| :----------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ |
| **Title + Attract S1**                                                                                       | ![Title + Attract S1 prêt](/images/warmup/01-title-attract-ready.webp)    |
| **Screen 05 Calibration S3 (`staging-hold`)** (`WARP GATE // CALIBRATING · SECTOR 03 · GUIANA AMAZON · 40%`) | ![Bannière Calibration S3](/images/warmup/02-staging-hold-banner-s3.webp) |
| **Sector 03 Frame 1 stabilisée** (`100 %` photogrammétrie / AO / parallax, zéro pop-in)                      | ![Sector 03 Frame 1 settled](/images/warmup/03-s3-frame1-settled.webp)    |
| **Warp Campagne S1 → S2** (`RED CANYON`)                                                                     | ![Screen 05 Warp S1 vers S2](/images/warmup/04-campaign-warp-s1-s2.webp)  |
| **Warp Campagne S2 → S3** (`GUIANA AMAZON`)                                                                  | ![Screen 05 Warp S2 vers S3](/images/warmup/05-campaign-warp-s2-s3.webp)  |

- **Audit qualité vidéo E2E (`--e2e-demo`)** :
  - **Desktop `1920×1080` Vulkan** : `19.77 s`, `30 fps`, `uniquePktRatio = 98.8 %`, `frozenRatio = 2.36 %` (`coldLevel3 holdMs = 1003 ms`, `retryS3 holdMs = 0 ms`).
  - **Mobile Redmi `2712×1220` Brave `120 Hz`** : `18.56 s`, `57.86 fps`, `uniquePktRatio = 96.5 %`, `frozenRatio = 3.99 %` (`coldLevel3 holdMs = 1019 ms`, `retryS3 holdMs = 0 ms`).
- **Parité visuelle tri-partie (48 frames S1/S2/S3 + 3 Boss)** : `globalMAE = 0.1542`, `minPSNR = 35.89 dB`, `43/48` frames `MAE <= 0.01`, `0` diff sur géométrie 3D / textures / AO / ombres / PMREM.

---

## 6. Invariants & Garde-fous CI

- **Déterminisme** : `task replay:check` (`4/4` `.ibr2` PASS, `0 ULP`, `0` ligne modifiée dans `src/physics/` ou `src/gameplay/`).
- **Profiling reproductible** : `task perf:warmup`, `task perf:warmup:adb` (et capture `--e2e-demo` ; voir [Profiler en local](../how-to/profiler-en-local.md)).
- **Suites unitaires** : `tests/phase2_warmup_r8_pmrem.test.mjs`, `tests/phase2_warmup_scheduler.test.mjs`, `tests/phase2_s3_perf.test.mjs`, `tests/phase3_stage_readiness.test.mjs`, `tests/warmup_telemetry.test.mjs`, `tests/warmup_metrics.test.mjs`.
- **Budgets bundle** : `scripts/check_boot_budgets.mjs` (`mainChunkMaxKB: 918`, `totalBrotliMaxKB: 1444`).
