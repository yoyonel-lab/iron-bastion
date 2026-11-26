---
aside: false
pageClass: wide-benchmarks
---

# Référence : Benchmarks Mobiles & Historique (`Redmi Note 13 Pro+ 5G`)

Tableau de bord interactif des campagnes de profiling Android exécutées sur smartphone réel via ADB + Brave/Chrome CDP (scénario standardisé [iron-bastion-matrix-auto.json](../../benchmarks/scenarios/iron-bastion-matrix-auto.json) piloté par **6 cuts replay 100 % humains** de `12–15 s` — vraies interactions joueur, explosions, débris, barrel rolls et combats Boss, `godMode: false`).

### Cuts Replay de Référence (`BENCHMARK_REPLAY_CUTS` — [src/app/debugApi.js](../../src/app/debugApi.js))

| Stage | Source Replay | Fenêtre (`ticks @ 60 Hz`) | Contenu gameplay mesuré |
| :--- | :--- | :---: | :--- |
| **`1_sector1_corridor`** | `replays/sector1.replay.json` | `6 s → 21 s` (`360–1260`) | `12` kills, `2` G-Rings, `~7.2` explosions, `~4.5` débris actifs |
| **`2_boss1_iron_bastion`** | `replays/sector1.replay.json` | `52 s → 64 s` (`3120–3840`) | `7` barbettes/générateurs détruits, `~6.6` explosions, `~15.4` tirs |
| **`3_sector2_canyon`** | `replays/sector2.replay.json` | `6 s → 21 s` (`360–1260`) | `17` kills, `2` G-Rings, `~9.5` explosions, `~6.2` débris actifs |
| **`4_boss2_goliath`** | `replays/sector2.replay.json` | `52 s → 67 s` (`3120–4020`) | `8` barbettes/générateurs détruits, `~6.4` explosions, ombre dynamique Goliath |
| **`5_sector3_amazon`** | `replays/sector3.replay.json` | `6 s → 21 s` (`360–1260`) | `18` kills, `2` G-Rings, `~10.4` explosions, `~7.3` débris actifs |
| **`6_boss3_mecha_boa`** | `replays/sector3.replay.json` | `52 s → 67 s` (`3120–4020`) | `4` sous-systèmes détruits, `~22.8` tirs, Mecha-Boa `17` segments + éclaboussures |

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

### Observations sur les presets sur smartphone

- **`MOBILE`** (`588×264`, `155k px`) : `118.1–120.3 FPS` (`1% Low 60.2–119 FPS`, `Sim CPU 0.24–0.42 ms`, `0` underrun audio) validé post-optimisation audio mobile — défaut recommandé sur tactile.
- **`PERFORMANCE`** (`678×305`, `207k px`) : `116.3–119.9 FPS` (`Sim CPU 0.24–0.41 ms`, CPU audio `-60.8 %` en secteur 01, `0` underrun).
- **`BALANCED`** (`1017×457`, `bloomDiv: 8`, scaler `fpsFloor: 60`) : `104.1–119.9 FPS` (`Sim CPU 0.26–0.48 ms`, `0` underrun).
- **`HIGH`** (`1220×548`) : `82.5–115.7 FPS` (`HIGH/sector1`: `67.8 → 111.4 FPS`, `0` underrun).
- **`ULTRA`** (`1582×711` / `1028×462`, `MSAA 4×`) : saturé par la bande passante TBDR (`24.6–57.8 FPS` selon scène), CPU audio `-35.9 %` en trace finale, réservé au desktop.

## Stockage résilient & reconstruction

- **Brut immuable** : `benchmarks/runs/<runId>/` (`profile.v1.json`, `matrix_flat.csv`, `summary.md`, `scenario.resolved.json`, `traces/*.trace.json.gz`).
- **Index SQLite local** (`benchmarks/benchmarks.sqlite`, hors Git) reconstructible via `task perf:db:rebuild` et consultable via `task perf:db:status`.
- Pour comprendre *pourquoi* ces goulots apparaissent sur GPU mobile TBDR, lire [Architecture Performance Mobile](../explanation/architecture-perf-mobile.md).
