# ADR-0014 — Pyrotechnie Volumétrique PBR 2.5D, Étincelles Velocity-Stretched, Feux Continus & Intégration Scène/PostFX (Lots Pyro-1..3)

- **Statut** : Accepté
- **Date** : 2026-12-05
- **Portée** : `src/graphics/pyroVfx.js`, `src/graphics/pyroContinuous.js`, `src/core/gpuBudgets.js`, `src/entities/worldArenas.js`, `src/gameplay/combatSystem.js`, `src/gameplay/bossSystem.js`, `src/gameplay/missionDirector.js`, `src/graphics/environment.js`, `src/graphics/postfx.js`, `src/graphics/GraphicEngine.js`, `src/core/settings.js`, `src/core/settingsStore.js`, `src/ui/settingsPanel.js`, `index.html`, `scripts/bench_pyro_gpu.mjs`, `docs/labo/pyrotechnie-3d.md`

---

## 1. Contexte

Avant ce chantier, toutes les explosions (`fbCore`, `fbShock`, `fbPuff`), les torches des plateformes pétrolières S1 (`flareFlame`, `smokeGroup`) et les avaries Arwing/ennemis utilisaient des primitives flat (`IcosahedronGeometry` / `ConeGeometry` + `MeshBasicMaterial` à fondu alpha linéaire) :

1. **Rendu plat & découpes franches** : absence de relief directionnel, aucune érosion organique, aucune suie sombre hors bloom, aucune étincelle balistique, et cônes rigides sur les Oil Rigs S1.
2. **Contraintes GPU & Déterminisme strictes** :
   - Budget `GPU_SHADER_BUDGET.maxPrograms <= 95` (`0` doublon GLSL).
   - Zéro allocation GC en boucle chaude (`0 GC`).
   - Parité bit-for-bit obligatoire sur les 15 288 ticks de replays binaires `.ibr2` (`tests/sector_checkpoint.test.mjs`).
   - Fillrate contraint sur Secteur 3 (Amazon, 61k tris canopée + réflexions eau) et sur Mali-G610 TBDR (Redmi Note 13 Pro+ 5G `120 Hz`).

---

## 2. Décisions d'Architecture (3 Lots)

### Lot Pyro-1 — Shader Unifié PBR 2.5D & Érosion `R8` (`+0` shader program, `+0` draw call)
- **Maillage octogonal circonscrit** (`PYRO_OCTAGON_RADIUS = 1.082392`, 9 sommets, zéro attribut `normal`) : réduit l'overdraw TBDR de `-21.5 %` vs quad carré.
- **3 textures procédurales strictement séparées** (~153 Ko VRAM total) :
  1. `cloudTex` (`RGBA8 128²`, cumulus multi-lobes adouci, bordure alpha strictement nulle).
  2. `flowTex` (`RG8 128²`, curl-noise analytique sans divergence 100 % tileable, zéro couture diagonale).
  3. `noiseTex` (`R8 128²`, FBM isotrope 4 octaves) — **volontairement non packée** dans `RGBA8` pour conserver le gain `4×` bande passante UMA lors de l'Early Discard avant toute lecture de flowmap/cumulus.
- **Shader unifié `pyro-unified-v1`** (`uPassMode 0..4`) : normale hémisphérique 3D orientée contre `SUN_DIR`, Wrap Diffuse, AO ciel vers le bas, anti-shingling `edgeBlend`, courbe corps noir feu → suie hors bloom (`< 0.85`), in-scattering per-vertex sur les 2 plus fortes explosions actives et soft-fade analytique plan d'eau (`uWaterY`, zéro depth texture).
- **Optimisation fillrate par preset (`GPU_PYRO_BUDGETS`)** : early discard radial (`distSq >= 0.9216`), sous-marin (`vWorldY <= uWaterY - 0.1`) et anneau shockwave avant tout fetch texture ; flowmap single-phase sur `MOBILE`/`PERFORMANCE` ; fenêtre double-phase 1-fetch élargie `[0.18..0.82]` sur `HIGH`/`ULTRA`.
- **Déterminisme `.ibr2`** : le budget exact d'appels `nextVfxRandom(state)` est préservé ; les attributs additionnels dérivent d'un hash pur `detFrac`.

### Lot Pyro-2 — Étincelles Velocity-Stretched, Flammes Multi-Langues & Fumées Continues (`0 GC`, `-14` DC en S1)
- **Ring-buffers 0-GC (`src/graphics/pyroContinuous.js`)** : `sparks`, `trails` et `flames` pré-alloués avec PRNG strictement cosmétique (zéro impact sur `state.vfxRngState`).
- **Extension sans nouveau programme GPU (`pyro-unified-v1`)** :
  - `uPassMode = 3.0` (`fbSparkBatch`) : étincelles/braises étirées selon la projection écran de leur vitesse 3D, gravité, drag, extinction sous `waterY` (chaudes corps noir pour explosions/débris/avaries, acier bleu-blanc pour ricochets).
  - `uPassMode = 4.0` (`fbFlameBatch`) : flammes multi-langues (curl-noise `RG8` + 2 octaves `R8` scrollantes) ancrées en O(1) sur les torchères Oil Rigs S1 (remplaçant le cône + 4 icosaèdres = `-5` DC par plateforme) et sur les générateurs Boss détruits.
  - **Fumées continues fusionnées dans `fbPuffBatch`** (`+0` draw call fumée, tri back-to-front unifié) avec `scrollMul` dédié par émetteur.
- **Réglage runtime `SMOKE BRIGHTNESS`** (`0.14 → 0.72`, défaut `0.40`) dans le menu Graphics (`settings.js`, `settingsStore.js`, `settingsPanel.js`, `index.html`) + **Labo 3D isolateur 7 scènes & 5 toggles de couches** (`docs/labo/pyrotechnie-3d.md`).

### Lot Pyro-3 — Intégration Scène, Eau & PostFX (`0` `PointLight`, `+0` pass PostFX, `+0` FBO)
- **Lumière dynamique sur l'océan (`SHARED_EXPLO_LIGHT_UNIFORMS`)** : les 2 plus fortes explosions actives sont injectées dans `environment.js` (`evalExploSurfaceLight`, chemin rapide 0-`pow()`, early-out sol sec `landMask > 0.88`, 1 seule lumière sur `MOBILE`/`PERFORMANCE`).
- **Couplage eau (`combatSystem.js`)** : toute explosion basse altitude (`y < plateauY + 6.5` au-dessus de l'eau, avec cooldown `0.08 s` hors `big`) déclenche un geyser d'écume + anneaux radiaux via `emitWaterSplash`.
- **Distorsion radiale PostFX (`uBlastWave`) & 3 palettes signatures** : onde de réfraction radiale dans `CinematicLensPass` sur Nova Bomb et mort Boss (`0` pass additionnel, pas de split RGB 3-fetches sur `MOBILE`) + palettes **`Kérosène`** (`0`), **`Plasma Cyan`** (`1`, Nova Bomb) et **`Plasma Crimson`** (`2`, Boss S3 Mecha-Boa).

---

## 3. Vérification & Benchmarks (`task perf:pyro` / `task perf:pyro:adb`)

- **`task audit:gpu`** : `progs: 82/95` (`-3` progs vs `main`), `dupProgs: 0`, `unkeyed: 0`, `wastedKB: 0`, `texLeak: 0`, `geoLeak: 0`, `S1_CORRIDOR`: `80` DC (`-14` vs baseline), 6/6 stages `PASS`.
- **`task perf:pyro -- --compare-ref main --presets HIGH,MOBILE`** (Desktop Chrome Vulkan `1280×720`, Three.js `0.187.0`, `DRS=off`, 5 grosses explosions simultanées) :
  - `HIGH` moyenne 6 stages : `-2.7 %` (`1.087 → 1.057 ms`), `pyroDeltaMs` moyen `0.049 ms`, triangles `-8.9 %`.
  - `MOBILE` moyenne 6 stages : `-2.4 %` (`0.636 → 0.621 ms`, `59.9–60.0 FPS`), `5_sector3_amazon` `-14.6 %` (`pyroDeltaMs = 0.016 ms`), `4_boss2_goliath` `-9.8 %`.
  - Validation matérielle Redmi Note 13 Pro+ 5G (`task perf:pyro:adb`, `com.brave.browser` 120 Hz) à exécuter dès appareil connecté.
