---
aside: false
pageClass: wide-benchmarks
---

# Référence : Benchmarks Mobiles & Historique (`Redmi Note 13 Pro+ 5G`)

Tableau de bord interactif des campagnes de profiling Android exécutées sur smartphone réel via ADB + Brave/Chrome CDP (scénario standardisé [iron-bastion-matrix-auto.json](../../benchmarks/scenarios/iron-bastion-matrix-auto.json)).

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

### Observations sur les presets sur smartphone

- **`MOBILE`** (`588×264`, `155k px`) : `114.1–119.9 FPS` (`1% Low 59.9–119 FPS`, `Sim CPU 0.28–0.44 ms`) validé post-refonte 3 moteurs + solveur SAT/MTV — défaut recommandé sur tactile.
- **`PERFORMANCE`** (`678×305`, `207k px`) : `109.1–120.3 FPS` (`Sim CPU 0.31–0.56 ms`), sensible à la montée thermique (`> 61 °C`).
- **`BALANCED`** (`1017×457`, `bloomDiv: 8`, scaler `fpsFloor: 60`) : `110.2–120.2 FPS` (`Sim CPU 0.28–0.56 ms`, `Sub 2.40–4.13 ms`).
- **`HIGH`** (`1220×548`) : `90.7–108.3 FPS` (`Sim CPU 0.37–0.59 ms`).
- **`ULTRA`** (`1582×711` / `1028×462`, `MSAA 4×`) : saturé par la bande passante TBDR (`23.1–56.2 FPS` selon scène), réservé au desktop.

## Stockage résilient & reconstruction

- **Brut immuable** : `benchmarks/runs/<runId>/` (`profile.v1.json`, `matrix_flat.csv`, `summary.md`, `scenario.resolved.json`, `traces/*.trace.json.gz`).
- **Index SQLite local** (`benchmarks/benchmarks.sqlite`, hors Git) reconstructible via `task perf:db:rebuild` et consultable via `task perf:db:status`.
- Pour comprendre *pourquoi* ces goulots apparaissent sur GPU mobile TBDR, lire [Architecture Performance Mobile](../explanation/architecture-perf-mobile.md).
