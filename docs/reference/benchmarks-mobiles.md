---
aside: false
pageClass: wide-benchmarks
---

# Référence : Benchmarks Multi-Plateformes & Historique

Tableau de bord interactif consolidant **tout l'historique des campagnes de profiling** exécutées sur matériel réel (sans mock) :
- **Smartphone Android (`Redmi Note 13 Pro+ 5G`, `23090RA98G`, `Mali-G610 MC4`, 120 Hz)** via ADB + Brave/Chrome CDP (`task perf:matrix`),
- **Workstation Desktop (`Linux`, `Intel Iris Xe Vulkan`, 60 Hz)** via Chromium WebGL2 Vulkan (`task perf:matrix:desktop`).

Toutes les campagnes utilisent le même scénario standardisé [iron-bastion-matrix-auto.json](../../benchmarks/scenarios/iron-bastion-matrix-auto.json) (**5 presets `MOBILE..ULTRA` × 6 cuts replay 100 % humains**, `godMode: false`) et le même schéma canonique `profile.v1.json` (`1.0.0`). Le tableau de bord permet de filtrer par **plateforme**, **scénario**, **stage**, **métrique** (`FPS`, `1% Low`, `Frame ms`, `CPU`, `Draw Calls`, `Tris`, `Audio`, `Heap`, `PSS`, `Trace GPU /s` normalisé) et d'afficher/masquer les **5 presets simultanément** sur toute la chronologie.

### Cuts Replay de Référence (`BENCHMARK_REPLAY_CUTS` — [src/app/debugApi.js](../../src/app/debugApi.js))

| Stage | Source Replay | Fenêtre (`ticks @ 60 Hz`) | Contenu gameplay mesuré |
| :--- | :--- | :---: | :--- |
| **`1_sector1_corridor`** | `replays/sector1.ibr2` | `6 s → 21 s` (`360–1260`) | `12` kills, `2` G-Rings, `~7.2` explosions, `~4.5` débris actifs |
| **`2_boss1_iron_bastion`** | `replays/sector1.ibr2` | `52 s → 64 s` (`3120–3840`) | `7` barbettes/générateurs détruits, `~6.6` explosions, `~15.4` tirs |
| **`3_sector2_canyon`** | `replays/sector2.ibr2` | `6 s → 21 s` (`360–1260`) | `17` kills, `2` G-Rings, `~9.5` explosions, `~6.2` débris actifs |
| **`4_boss2_goliath`** | `replays/sector2.ibr2` | `52 s → 67 s` (`3120–4020`) | `8` barbettes/générateurs détruits, `~6.4` explosions, ombre dynamique Goliath |
| **`5_sector3_amazon`** | `replays/sector3.ibr2` | `6 s → 21 s` (`360–1260`) | `18` kills, `2` G-Rings, `~10.4` explosions, `~7.3` débris actifs |
| **`6_boss3_mecha_boa`** | `replays/sector3.ibr2` | `52 s → 67 s` (`3120–4020`) | `4` sous-systèmes détruits, `~22.8` tirs, Mecha-Boa `17` segments + éclaboussures |

<PerfBenchmarkDashboard />

---

## Relevés Empiriques (`Redmi Note 13 Pro+ 5G` — `23090RA98G`, `Mali-G610 MC4`)

| État / Scénario (Téléphone réel) | FPS (`1% low`) | Frame | Sim / Prep / Sub (ms) | Calls / Tris | Résolution interne |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Pré-refonte `SoundEngine` (`e3b0dd3`) | **27.9** (`12`) | `35.88 ms` | — | `205` / — | `resScale 70`, `bloomDiv 4` |
| Pré-fusion `OutputPass` (`old_mobile_b4`) | **32.1** (`15.1`) | `31.15 ms` | `0.87 / 0.15 / 5.33` | `212 / 12k` | `694×264` (`bloomDiv 4`) |
| Intermédiaire (`new_mobile_b8`) | **41.8** (`24`) | `23.91 ms` | `0.82 / 0.12 / 3.98` | `169 / 12k` | `723×325` (`bloomDiv 8`) |
| `1_device_initial` (`resScale 65`, `bloomDiv 8`) | **80.1** (`30`) | `12.49 ms` | `0.50 / 0.21 / 3.68` | `99 / 9k` | `588×264` (`bloomDiv 8`) |
| `3_new_mobile_b8` (`resScale 80`, `bloomDiv 8`) | **60.6** (`59.5`) | `16.50 ms` | `0.80 / 0.18 / 4.83` | `96 / 9k` | `723×325` (`bloomDiv 8`) |
| `8_level2_mobile` (*Red Canyon*) | **60.1** (`59.9`) | `16.63 ms` | `0.65 / 0.13 / 4.64` | `131 / 8k` | `723×325` (`bloomDiv 8`) |
| `9_boss1_mobile` (*Iron Bastion Boss*) | **60.5** (`59.9`) | `16.54 ms` | `1.12 / 0.12 / 4.15` | `79 / 9k` | `723×325` (`bloomDiv 8`) |
| Post-optimisation audio mobile (`2026-11-19`) | **118.1–120.3** (`60.2–119`) | `8.31–8.47 ms` | `0.24 / 0.08 / 2.62–3.46` | `80–189` / `9k–90k` | `588×264` (`21.3 ms` DSP, `0` underrun) |
| Post-Lot Eau / Sillages Ennemis / Boss S2–S3 (`2026-11-23`) | **113.1–119.4** (`40.2–117.6`) | `8.38–8.84 ms` | `0.36–0.80 / 0.21–0.41 / 2.30–3.02` | `68–181` / `10k–115k` | `588×264` (`ocean-ggx-v3`, `enemyWakeInst`, splashes 1:1, `mainThread -3.8 %`) |
| Post-AO Hybride 3 Couches (`ORMH` + Vertex AO + Contact AO) (`2026-11-23`) | **110.1–120.1** (`59.9–119.0`) | `8.33–9.09 ms` | `0.39–0.92 / 0.20–0.40 / 2.46–3.06` | `71–190` / `13k–115k` | `588×264` (`gpuTotal +0.48 %`, `PSS 259.5 MB` vs `299.2 MB`) |
| Post-Wing Bank + Barrel Roll Motion-Vortex & Réfraction Screen-Space (`2026-11-24`) | **98.0–119.5** (`30.0–117.6`) | `8.37–10.20 ms` | `0.46–0.80 / 0.22–0.48 / 2.39–3.28` | `70–183` / `13k–115k` | `588×264` (`gpuTotal -6.6 %/s`, `gpuWebGL -10.7 %/s`, `+0` FBO / `+0` draw call hors roll ; `PERFORMANCE 103.7–118.3 FPS`) |
| Post-RCS 6-DOF (10 Tuyères + Souffle d'Air Réfracté Screen-Space) (`2026-11-24`) | **116.1–119.7** (`59.9–119.0`) | `8.36–8.61 ms` | `0.37–0.84 / 0.23–0.40 / 2.34–3.01` | `71–173` / `13k–115k` | `588×264` (`120 Hz` tenu sur les 6 stages, `0` draw call au repos / `+1` actif, `+0` FBO, `mainThread -5.1 %/s` vs `0fe519c`) |
| Post-Ombres Portées Statiques `355 m` + Boss Low-Poly `1` DC + Poisson IGN (`2026-11-24`) | **108.8–119.9** (`59.5–119.0`) | `8.34–9.19 ms` | `0.41–1.25 / 0.22–0.66 / 2.63–4.28` | `66–191` / `11k–115k` | `588×264` (`+0.06 ms` MOBILE 1-tap, `+0.72 ms` BALANCED 4-taps IGN, `ULTRA gpuTotal +2.83 %`) |
| Post-Gouvernance GPU Lots 1–3 (`0` dup GLSL, S3 `-50 %` tris, Cascade, Boa `-64` DC, IBL `64×64`) (`2026-11-26`) | **109.3–119.1** (`40.2–117.6`) | `8.39–9.15 ms` | `0.52–0.92 / 0.32–0.56 / 2.30–3.57` | `50–131` / `10k–59k` | `588×264` (`VRAM 19.03→12.72 MB -33.2 %`, `Boss 3 90 DC 1%L 117.6`, `PERF S3 73.8→102.9 FPS`, `gpuWebGL -15.6 %/s`) |
| Post-Audio Lifecycle Hardening (5 bugs, `prebaked=0`, `0` deadlock `120 s`, `audio_budget`) (`2026-11-26`) | **106.0–118.8** (`40.0–60.2`) | `8.42–9.43 ms` | `0.53–1.04 / 0.33–0.61 / 2.30–3.73` | `50–131` / `10k–59k` | `588×264` (`30/30` running, `audioDropped 28→10 -64.3 %`, `prebaked 0 B` live, `BALANCED S3 91.1`, `RSS 378.6 MB`) |
| Post-GI Continue + Rationalisation GPU (`105→76` progs `-27.6 %`, `-287 KB` VBO, 0 onglet orphelin) (`2026-11-26`) | **99.0–119.3** (`40.0–117.6`) | `8.38–10.10 ms` | `0.57–0.87 / 0.35–0.60 / 2.34–3.68` | `50–130` / `10k–59k` | `588×264` (`MOBILE 1%L 72.6 (+47.6 %)`, `BALANCED 94.9`, `HIGH 81.2`, `gpuWebGL -27.7 %/s`, `VRAM boot 12.46 MB`) |
| Post-GI `IBGI v2` Bi-Régime (`corridor`/`arena`), ancres SSOT `42 m` & F7 `LineSegments` (`2026-11-28`, `task perf:gi:adb`) | **110.3–116.0** (`59.9`) | `8.30 ms` | `0.61–0.91 / 0.43–0.56 / 2.63–3.61` | `78–133` / — | `588×264` (`GI_2B` burst `1.80–3.09 ms`, `HIGH 1220×548: 62.6–82.8 FPS`, `VRAM GI 32.0 KiB`, `Load 2.5 ms`, `0` bake runtime) |
| Post-Camera Director SSOT & Cinématiques Boss C² (`cameraSpecs`, `0` alloc, garde `updateProjectionMatrix`) (`2026-11-28`) | **99.1–118.9** (`40.0–119.0`) | `8.41–10.09 ms` | `0.59–0.88 / 0.38–0.60 / 2.22–3.62` | `50–130` / `10k–59k` | `588×264` (`MOBILE 1%L 63.2 (+30.3 %)`, `PERF 104.1 (+3.1 %)`, `HIGH 78.8 (+9.6 %)`, `ULTRA 46.5 (+3.1 %)`, `gpuTotal -4.6 %/s`, `Heap -2.7 %`) |
| Post-Design System Deep Flight (D1–D7) & Zero-Layout-Churn Blink (`domFast`, `contain: layout style`, `MINIMAL 28 %`) (`2026-11-28`) | **115.7–119.3** (`59.9–119.0`) | `8.38–8.65 ms` | `0.50–0.76 / 0.36–0.53 / 2.05–3.07` | `50–130` / `10k–59k` | `588×264` (`MOBILE 1%L 79.6 (+40.6 % vs D6)`, `PERF 116.1`, `BALANCED 109.7`, `HIGH 85.3`, `Layouts 22141→2863 (-87.1 %)`, `Jank>16.7 -27.3 %`) |
| Post-FXAA 3.11 + Specular AA + Dual-Kawase 2-Mip Bloom + Zero-Realloc DRS + Honest `1% Low` ([ADR-0006](../adr/0006-zero-realloc-drs-kawase-bloom-honest-1pct.md), `2026-11-29`) | **97.9–115.0** `PERF` · **79.8–106.7** `BAL` · **65.2–87.0** `HIGH` (`1%L 30–59.9`) | `8.70–15.3 ms` | `0.71–1.41 / 0.42–1.48 / 2.32–4.49` | `49–134` / `10k–59k` | `678×305` → `1220×548` (`4` RTs Dual-Kawase vs `13`, `BAL 99.0 FPS / 1%L 53.2 / jank>50 -88 %`, `HIGH 79.9–82.0 / 1%L 35–36.7 / jank>50 -40 à -80 %`, `ULTRA 43.7` à `38.2 °C`, `0` realloc DRS `msaa=0`) |
| Post-Quick Wins Moteurs Lot A+C (`R4` TBDR MSAA→FXAA, `R2` eau half-rate, `R6` GC, `R9` cache boss, Audio `A1/A2/A5/A10/A12/A13`, `2026-12-04`) | **113.0** `MOB` · **92.7** `HIGH S2` · **38.0 / 30.4** `ULTRA S1/S3` | `8.8–32.9 ms` | `0.60–3.52 / 0.48–2.17 / 2.40–6.64` | `76–140` / `10k–66k` | `ULTRA 1978×888` (`FPS ×2.2–2.3`, `p95 291→58 ms` / `299→66 ms`, `VRAM 53.7 MB`), `HIGH reflDc -50 %` (`14→7`, `9→4.5`) |

## Relevés Empiriques Workstation (`Linux` — `Intel Iris Xe Vulkan`, `1280×720`, VSync `60 Hz`)

| Preset (`task perf:matrix:desktop`, 6 cuts humains) | FPS (`1% low`) | Frame | Sim / Prep / Sub (ms) | GPU Scene / Bloom / Grade (ms) | Calls / Tris | Résolution interne |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`MOBILE`** | **60.1** (`59.5`) | `16.6 ms` | `1.6 / 0.5 / 3.1` | `2.04–4.54 / — / 0.65–0.79` | `58–126` / `10k–59k` | `832×468` |
| **`PERFORMANCE`** | **60.2** (`59.5`) | `16.6 ms` | `1.6 / 0.4 / 3.1` | `2.26–4.08 / 0.54–0.97 / 0.72–0.85` | `71–139` / `10k–59k` | `832×468` |
| **`BALANCED`** | **60.1** (`59.5`) | `16.6 ms` | `1.6 / 0.8 / 2.8` | `2.95–5.08 / — / 0.84–1.13` | `59–129` / `10k–59k` | `832×468–1024×576` |
| **`HIGH`** | **60.1** (`59.5`) | `16.6 ms` | `1.6 / 1.0 / 3.0` | `3.12–4.40 / 0.44–0.92 / 0.68–1.11` | `72–142` / `10k–59k` | `832×468–1152×648` |
| **`ULTRA`** | **59.8** (`59.5`) | `16.7 ms` | `1.6 / 1.1 / 3.1` | `4.11–6.09 / 1.24–2.16 / 0.58–0.88` | `72–142` / `10k–59k` | `1088×612–1472×828` |

### Observations sur les presets sur smartphone

- **`MOBILE`** (`588×264`, `155k px`) : `118.1–120.3 FPS` (`1% Low 60.2–119 FPS`, `Sim CPU 0.24–0.42 ms`, `0` underrun audio) validé post-optimisation audio mobile — défaut recommandé sur tactile.
- **`PERFORMANCE`** (`678×305`, `207k px`) : `116.3–119.9 FPS` (`Sim CPU 0.24–0.41 ms`, CPU audio `-60.8 %` en secteur 01, `0` underrun).
- **`BALANCED`** (`1017×457`, `bloomDiv: 8`, scaler `fpsFloor: 60`) : `104.1–119.9 FPS` (`Sim CPU 0.26–0.48 ms`, `0` underrun).
- **`HIGH`** (`1220×548`) : `82.5–115.7 FPS` (`HIGH/sector1`: `67.8 → 111.4 FPS`, `0` underrun).
- **`ULTRA`** (`1978×888`, `FXAA + Specular AA` forcé sans `WEBGL_multisampled_render_to_texture` depuis Lot A `R4`) : `30.4–38.0 FPS` (`p95 58–66 ms`, VRAM `53.7 MB`) au lieu de `13.7–16.5 FPS` (`p95 291–299 ms`, `MSAA 4×` hors-tuile) ; reste un preset vitrine Desktop/dGPU.

### Campagne A/B ciblée Lot A + Lot C (`2026-12-04` — Avant `12d0eff` vs Après)

| Plateforme & Scénario | Métrique | Direction | Avant | Après | Delta | Verdict |
|---|---|---:|---:|---:|---:|---|
| **Redmi Brave 120 Hz** · `s1_ultra` (`R4`+`R6`) | `FPS` / `1% Low` / `p95` | `↑` / `↑` / `↓` | `16.5` / `3.0` / `291.0 ms` | **`38.0` / `10.9` / `58.2 ms`** | `+130 %` / `+263 %` / `-80.0 %` | **Progression (+)** |
| **Redmi Brave 120 Hz** · `s3_ultra` (`R4`+`R6`) | `FPS` / `1% Low` / `p95` | `↑` / `↑` / `↓` | `13.7` / `2.9` / `299.3 ms` | **`30.4` / `8.0` / `66.5 ms`** | `+122 %` / `+176 %` / `-77.8 %` | **Progression (+)** |
| **Redmi Brave 120 Hz** · `s3_high` (`R2`+`R6`) | `reflDc` / `reflMs` / `prepMs` | `↓` | `14.0` / `0.80` / `1.60 ms` | **`7.0` / `0.42` / `1.29 ms`** | `-50.0 %` / `-47.5 %` / `-19.4 %` | **Progression (+)** |
| **Redmi Brave 120 Hz** · `s3_high` (`2.2 s`) | `FPS` / `1% Low` / `p95` | `↑` / `↑` / `↓` | `57.4` / `26.7` / `24.9 ms` | `54.5` / `14.1` / `33.3 ms` | `-5.1 %` / `-47 %` / `+34 %` | **Régression (-)** *(variance thermique 1 frame post-`ULTRA` ×2.3 FPS)* |
| **Redmi Brave 120 Hz** · `s2_boss_high` (`R9`+`R2`) | `reflDc` / `reflMs` / `prepMs` | `↓` | `9.0` / `0.55` / `1.27 ms` | **`4.52` / `0.28` / `0.92 ms`** | `-49.8 %` / `-49.1 %` / `-27.6 %` | **Progression (+)** |
| **Redmi Brave 120 Hz** · `s1_mobile` (`R6`) | `prepMs` / `subMs` | `↓` | `0.62` / `3.51 ms` | **`0.48` / `2.62 ms`** | `-22.6 %` / `-25.4 %` | **Progression (+)** |
| **Iris Xe Vulkan** · `HIGH` 4 stages (`R2`) | `reflDc` (`S1/S2/S3/B3`) | `↓` | `10 / 13 / 14 / 7` | **`4.9 / 6.5 / 7.1 / 3.5`** | `-50.0 %` | **Progression (+)** |
| **Node microbench** · `R6` (`waterVfx` / `hud` / `contactAo`) | Heap KB / uploads frozen | `↓` | `4576` / `7353 KB` / `5000` | **`1995` / `4239 KB` / `0`** | `-56 %` / `-42 %` / `-100 %` | **Progression (+)** |
| **Node microbench** · `R9` (`bossShadows` S2 fixe 500f) | Draw calls | `↓` | `500` | **`1`** | `-99.8 %` | **Progression (+)** |
| **Node microbench** · Lot C (`A1` / `A10` / `A12` / `A5`) | Heap / timers / boot / offsets | `↓` / `↓` / `↓` / `↑` | `5955 KB` / `24` / `7` / `1` | **`15.2 KB` / `1` / `0` / `16`** | `-99.7 %` / `-95.8 %` / `-100 %` / `×16` | **Progression (+)** |

## Stockage résilient & reconstruction

- **Brut immuable** : `benchmarks/runs/<runId>/` (`profile.v1.json`, `matrix_flat.csv`, `summary.md`, `scenario.resolved.json`, `traces/*.trace.json.gz`).
- **Archive Docs binaire `IBBH` v1 (`docs/public/data/benchmarks-history.bin`)** : remplace l'ancien JSON de `2 282,9 Ko` (jadis inliné dans le JS VitePress) par un conteneur binaire gzippé + CRC32 de **`140,9 Ko` (`-93,8 %`)** chargé paresseusement côté client (`PerfBenchmarkDashboard.vue`, chunk JS réduit de `~1 430 Ko` à **`23,9 Ko`**, **`-98,3 %`**, anonymisé et vérifié par `scripts/sanitize_docs.mjs`, voir [ADR-0013](../adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh.md)).
- **Index SQLite local** (`benchmarks/benchmarks.sqlite`, hors Git) reconstructible via `task perf:db:rebuild` et consultable via `task perf:db:status`.
- Pour comprendre *pourquoi* ces goulots apparaissent sur GPU mobile TBDR, lire [Architecture Performance Mobile](../explanation/architecture-perf-mobile.md).
