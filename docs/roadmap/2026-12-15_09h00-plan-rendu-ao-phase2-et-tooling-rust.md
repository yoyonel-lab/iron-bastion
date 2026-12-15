# Plan de Campagne — Rendu (AO Phase 2, Multi-Bounce, Ombres) & Migration Outillage Rust

> **Créé le** : `2026-12-15 09:00` (CET) · **Base de référence** : `main@0cb9621` (**`v0.24.0`** LIVE `IN SYNC` sur o2switch)
> **Légende** : `[ ]` À faire · `[~]` En cours · `[x]` Fait & vérifié · `[!]` Bloqué
> **Règle de continuité (Post-`/clear`)** : ce fichier est la **SSOT (Single Source of Truth)** inter-sessions. Toute nouvelle session lit uniquement le **Tableau de bord (§2)** + la **Fiche de sa tâche (§3)**, exécute dans son budget Token-Ops, puis **met à jour le tableau + le journal horodaté (§2.2)** avant demande de commit.

---

## 1. Vision Globale & Décisions Actées (`2026-12-15`)

### Baseline empirique `v0.24.0` (`main@0cb9621`)

| Indicateur                                  | Valeur `v0.24.0`                                                                                   | Seuil / Budget                                    | Sens optimal |
| :------------------------------------------ | :------------------------------------------------------------------------------------------------- | :------------------------------------------------ | :----------- |
| Atlas AO R8 Phase 1 (`S1+S2+S3`)            | `28/28` (`15×256²` mip + `13×128²` no-mip, `v3`)                                                   | `0` drift SHA-256, `0` overlap UV2                | `=`          |
| VRAM `MOBILE` totale                        | `41.12 MB` (dont `1 487.5 KB` AO R8)                                                               | `< 42.00 MB` (marge `0.88 MB`)                    | `↓`          |
| WebGL Programs                              | `93 / 95` (`dup = 0`, `unkeyed = 0`, `0` leak)                                                     | `<= 95`, `dup = 0`                                | `↓`          |
| Efficacité packing UV2 (`pipeline v3`)      | `fillPct ~30 %` (`18.9–38.0 %`), cliffs `59.6 cm/px`, plateau `147.5 cm/px`                        | `fillPct >= 50 %` (stretch `>= 55 %`) en Phase 2  | `↑`          |
| Parité physique `IBR2`                      | `4/4` replays `0 ULP`                                                                              | `0 ULP` strict                                    | `=`          |
| Sécurité OOM tests (`scripts/test_unit.sh`) | Incident `48 GiB` OOM (`2026-12-15 00:25:39`, `assert.equal(DataTexture)` + `OOMPolicy=stop` tmux) | Plafond `4 GiB` cgroup + `0` `assert.equal(*Map)` | `↓`          |

### Décisions d'architecture verrouillées

1. **Séquencement ROI max / zéro double travail** : `W0` (blindage OOM) → `R1` (`#111` Multi-Bounce AO `ATVI-TR-19-01`) → `R2` (`#119-B` Ombres) → `R3` (`#118` + `119-A` Phase 2 AO fusionné) + `T1..T3` (migration outillage **Rust**) → `R4` _(optionnel)_ (Bent Normals bakées offline + GTSO analytique `ATVI-TR-19-01`).
2. **Fusion `119-A` dans `#118`** : les optimisations UV2/AO de `#119` (packer Skyline/MaxRects + rotation, `maxPatchTris`, blend `mix(vVertAo, bakedAo)`, suppression Pillow) sont intégrées au **pipeline v4** de `#118` pour éviter un double re-bake des 28 atlas (`v3 → v4 → v5`).
3. **Alignement `ATVI-TR-19-01` (memo Activision 2019, suite `#111`)** :
   - **Retenu en `R1` (`+0 KB` VRAM, `+0` shader)** : Multi-Bounce AO — comparaison A/B entre **Eq. 12** (§4.2 analytique `A / (1 - ρ(1 - A))`) et **Eq. 33** (Appendix B polynôme cubique MC 3 rebonds, coefficients identiques 2016/2019).
   - **Retenu en `R4` (post-`R3` + `T2` Rust)** : **Bent Normals bakées hors-ligne** (gratuites dans la même boucle BVH que `ib-ao-baker`) + lookup `evalPrecomputedGi(wp, bentNormal)` + **GTSO analytique cône-cône** (App. C Eq. 34–35, `0 KB` VRAM) en remplacement de Lagarde `[Ld14]`. Stockage par défaut envisagé : vertex `Int8×2` octahedral (`~+220 KB`, fallback `SNorm16×2` `~+440 KB` ou canal atlas sur mégacharts), **à trancher sur mesure VRAM + A/B qualité post-`R3`**.
   - **Écarté explicitement (tradeoffs TBDR 120 Hz)** : `XeGTAO` screen-space (`+3.5–7 ms`, depth resolve incompatible `MSAA 4×` mobile), **LUT 4D GTSO** (`32⁴ BC4` non universel sur Mali-G610 / `1 MB` R8), et **Directional GTAO ZH/SH9** (incompatibilité directe avec `uGiVolume` Ambient Cube 6 faces HL2).
4. **Langage compilé unique pour `tools/` : Rust** (`rustc 1.100.1` / `cargo` installés localement) :
   - **Acheté** : workspace Cargo unifié (`tools/`) couvrant calcul BVH/AO (`rayon` + `webp` crate pur-Rust sans Pillow), binaire `IBR2`, DSP audio `ib-soundbank`, et daemon RPi4 `ib-poller` (`aarch64-unknown-linux-musl` statique, `< 10 MB` RSS, zéro GC).
   - **Cédé** : temps de compile initial + courbe emprunts + pont export binaire mesh Node → Rust (les géométries Three.js restent SSOT dans `src/entities/`).
   - **Reste en Node.js** : probes CDP/WebGL2/ADB (`~29.5k LOC`), tests unitaires, et solveur `st4d` (`0 ULP` obligatoire avec `src/gameplay/physics.js`).

---

## 2. Tableau de Bord & Journal Horodaté

### 2.1 État d'avancement des chantiers

| ID         | Chantier                                                                                      | Issue / ADR                  | Statut | Branche / PR / Commit            | Cible clé                                                                         | Maj                |
| :--------- | :-------------------------------------------------------------------------------------------- | :--------------------------- | :----: | :------------------------------- | :-------------------------------------------------------------------------------- | :----------------- |
| **`W0`**   | Blindage OOM (`MemoryMax=4G` cgroup + `assertSameRef`)                                        | Post-mortem OOM `2026-12-15` | `[x]`  | `fix/test-oom-cgroup-guard`      | `0` risque OOM OS/tmux, `72` assertions textures/uniforms purgées                 | `2026-12-15 09:19` |
| **`R1`**   | Multi-Bounce AO (`ATVI-TR-19-01`, 2019 — Eq. 12 vs Eq. 33)                                    | `#111`                       | `[x]`  | `feat/multi-bounce-ao`           | `+0` shader, `+0 KB` VRAM, sublime 28 atlas Phase 1                               | `2026-12-15 10:12` |
| **`R2`**   | Tech debt Ombres (purge `shadowMap` mort + RT depth-only + `sampler2DShadow` + A/B taps IGN)  | `#119` _(partie B)_          | `[x]`  | `perf/shadows-depth-only-hw-pcf` | `MOBILE -0.56 MB` (`40.56 MB`), `HIGH -2.25 MB`, HW 2×2 PCF `1/2/4` taps, `F6` OK | `2026-12-15 11:44` |
| **`R3.1`** | Phase 2 AO — Lot 1 : Swap VRAM inter-secteurs (`load → bind → dispose`)                       | `#118` · `ADR-0019`          | `[x]`  | `perf/ao-p2-sector-vram-swap`    | `MOBILE 40.56 → 39.58 MB` (`-0.98 MB`, marge `2.42 MB`), `texLeak = 0`, `0 ULP`   | `2026-12-15 14:35` |
| **`R3.2`** | Phase 2 AO — Lot 2 : Packer Skyline/MaxRects + rotation + `subRect` (`pipeline v4`)           | `#118` + `#119` _(partie A)_ | `[ ]`  | `perf/ao-p2-skyline-subrect-v4`  | `fillPct >= 50 %` (stretch `55 %`), HTTP `-50 %`, `0 %` bleeding                  | `2026-12-15 09:58` |
| **`R3.3`** | Phase 2 AO — Lot 3 : Blend `mix(vVertAo, bakedAo)` + garde SSOT `evalDirectSunVisibility`     | `#118` + `#119` _(partie A)_ | `[ ]`  | `feat/ao-p2-blend-and-ssot`      | `0` pop-in hydratation async, parité JS/GLSL verrouillée                          | `2026-12-15 09:00` |
| **`T1`**   | Rust Workspace `tools/` — Pilote 1 : `ib-ibr2` (parseur/validateur/inspecteur binaire `IBR2`) | Étude Rust `2026-12-15`      | `[ ]`  | `feat/tools-rust-workspace-ibr2` | Socle Cargo + CI + parité bit-exacte avec `replay_check`                          | `2026-12-15 09:00` |
| **`T2`**   | Rust `tools/` — Pilote 2 : `ib-ao-baker` (BVH `rayon` + encodeur WebP pur-Rust, adieu Pillow) | `#118` + `#119`              | `[ ]`  | `perf/tools-rust-ao-baker`       | Bake 28 atlas `< 1.5 s`, `0` dep `python3+Pillow`, SHA-256 locked                 | `2026-12-15 09:00` |
| **`T3`**   | Rust `tools/` — Wave 2 : `ib-poller` (RPi4 ARM64) + `ib-postmortem` + `ib-soundbank`          | Étude Rust `2026-12-15`      | `[ ]`  | `feat/tools-rust-ops-audio`      | Daemon RPi4 `< 10 MB` RSS, parseur AGY `< 100 ms`, WAV 10×                        | `2026-12-15 09:00` |
| **`R4`**   | _(Optionnel, post-`R3`/`T2`)_ Bent Normals offline + GTSO analytique (`ATVI-TR-19-01` App. C) | `#111` _(extension 2019)_    | `[ ]`  | `feat/bent-normals-gtso`         | Reflets cavités vs Lagarde `[Ld14]`, A/B vertex vs texel, `0` LUT                 | `2026-12-15 09:58` |

### 2.2 Journal chronologique horodaté

| Date / Heure (CET) |   ID   | Événement / Mesure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Commit / Ref                     |
| :----------------- | :----: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------- |
| `2026-12-15 00:17` |   —    | **MEP `v0.24.0`** (Phase 1 ADR-0019 S1+S2+S3 complète, 28/28 atlas R8, `MOBILE 41.12 MB`, `progs 93/95`, `0 ULP`) LIVE `IN SYNC` sur o2switch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `0cb9621` / `v0.24.0`            |
| `2026-12-15 00:25` |  `W0`  | Incident OOM `48 GiB` (`29.5 GiB` RAM + `18.5 GiB` swap) sur `tmux-spawn-*.scope` (`assert.equal(DataTexture)` Myers diff `O(N×D)`). Correctif ponctuel dans `tests/ao_pipeline.test.mjs` (`278.8 MB` pic).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | PR `#117`                        |
| `2026-12-15 09:00` |  Plan  | Validation humaine du séquencement `W0 → R1 → R2 → R3 (fusion #118+#119-A) + T1..T3 Rust`. Création de cette SSOT + prompts post-`/clear`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `main` (`roadmap`)               |
| `2026-12-15 09:19` |  `W0`  | Livré `fix/test-oom-cgroup-guard` : garde cgroup `MemoryMax=4G`/`MemorySwapMax=0`/`OOMPolicy=kill` (+ fallback `--max-old-space-size=1024`), `assertSameRef`/`assertNotSameRef` (`72` migrations sur 5 tests, `0` reste), mismatch `DataTexture` `64²/32²` `OOM-kill >512M` → `0.42 ms`/`+0.86 MB`, `ao_pipeline` `215.3 MB`, suite complète `601.1 MB`, `task qa:fast` vert.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `fix/test-oom-cgroup-guard`      |
| `2026-12-15 09:51` |  Plan  | Audit complet PDF `ATVI-TR-19-01` (15 p.) + commentaires `#111` : alignement `R1` (A/B Eq. 12 analytique vs Eq. 33 cubique MC 3-bounce), ajout jalon optionnel `R4` (Bent Normals bakées offline dans `T2` + GTSO analytique App. C), exclusion documentée `XeGTAO` screen-space / LUT 4D BC4 / ZH-SH9.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `main` (`roadmap`)               |
| `2026-12-15 09:58` |  Plan  | Tri factuel review externe Mistral vs `#118`/`#119`/code : alignement `fillPct >= 50 %` (stretch `55 %`) + audit mips/bleeding + déterminisme packer dans `R3.2`, mesure hitch `maxFrameMs`/étalement upload `extractRedR8FromTexture` dans `R3.1`, protocole A/B chiffré dans `R1`, CI Rust (`dtolnay/rust-toolchain` + `Swatinem/rust-cache`) dans `T1`, arbitrage RMSE vs rebump SHA-256 dans `T2`, A/B vertex (`Int8×2`/`SNorm16×2`) vs texel mégacharts dans `R4`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `main` (`roadmap`)               |
| `2026-12-15 10:12` |  `R1`  | Livré `#111` Multi-Bounce AO (`ATVI-TR-19-01` **Eq. 33** retenue vs Eq. 12) dans `src/graphics/materials.js` : SSOT JS→GLSL, monotonie stricte `0` échec (`d/dA ≥ +0.0788`), zéro lavage haut albedo (`ρ=0.92, A=0.14 → 0.382` vs `0.670` Eq. 12), S2 Canyon `occLum +10.8 %`, S1 Corridor `brightOccLum 133.67 → 144.35`, S3 Jungle `chroma +4.3 %`, `0 %` clipping (GI `0b`/`2b`), vue `uAoDebug` scalaire préservée, `progs 93/95` (`+0`), `+0 KB` VRAM, `0 ULP` IBR2, matrice Redmi Note 13 Pro+ 5G Mali-G610 `30` cellules archivée et neutre (`79.89 → 80.05 FPS` global, `ULTRA 48.32 → 48.22 FPS`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `feat/multi-bounce-ao`           |
| `2026-12-15 10:58` |  Plan  | Audit factuel analyse ombres Mali-G610 (Mistral) vs code/Three.js r187 : enrichissement `R2` (A/B `2 vs 4 taps` IGN G610 + prérequis WebGL2 `sampler2DShadow` sur `fallbackTex` & `F6` `shadowLixelViz` via `WebGLSampler` + arbitrage FBO depth-only WebGL2 vs `RedFormat` car `setupRenderTarget` r187 exige `renderTarget.texture`) ; cadrage hors-scope documenté (bake visibilité soleil `T2` écarté : océan/Arwing/couloir instancié/mégacharts `59.6–147.5 cm/px`/`2×` VRAM AO ; Micro-Patchs _Atty 2006_ = diagnostic `F6` uniquement ; faux PCSS statique incompatible 1-tap `sampler2DShadow`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `main` (`roadmap`)               |
| `2026-12-15 11:44` |  `R2`  | Livré `#119-B` Ombres sur `perf/shadows-depth-only-hw-pcf` : purge complète `renderer.shadowMap` / `shouldEnableShadows` / `enableMeshShadows` / `sunLight.shadow.*` ; vrai **FBO depth-only WebGL2** (`count: 0`, `drawBuffers([NONE])` via API publique r187 `initTexture` + `setRenderTargetFramebuffer`, fallback auto `RedFormat`) → `colorKB = 0` (`MOBILE 41.12 → 40.56 MB` `-0.56 MB`, `BALANCED -1.06 MB`, `HIGH/ULTRA -2.25 MB`, `progs 93/95`, `dup = 0`) ; **`sampler2DShadow` PCF 2×2 HW** (`LinearFilter` + `LessEqualCompare` + `fallbackTex` `DepthTexture` 1×1 pré-vidée `1.0`) + **`WebGLSampler`** (`COMPARE_NONE`/`NEAREST`) dans `shadowLixelViz.js` (`F6` Depth PiP & Micro-Patchs 100 % préservés, `0` leak) ; A/B Mali-G610 (`perf:shadow-cache:adb --pcf-sweep` 7 rounds entrelacés) verrouille **`1 / 2 / 4` taps IGN HW 2×2** (`4 vs 8`: `HIGH -1.04 ms / -6.7 %`, `ULTRA -1.09 ms / -3.1 %` ; `2 vs 4`: `BALANCED -0.81 ms / -6.6 %`) + `perf:sun:adb` `gpuBurstMs -15 %` à `-23 %` (`glErr = 0`), `0 ULP` IBR2, durcissement haptique OFF + idempotence exacte dans `scripts/lib/adb_cdp.mjs`.                                                                 | `perf/shadows-depth-only-hw-pcf` |
| `2026-12-15 14:35` | `R3.1` | Livré `#118` Phase 2 AO Lot 1 sur `perf/ao-p2-sector-vram-swap` : `bakedAoSectorManager.js` (cycle lazy `load → bind → dispose` S1=`7`, S2=`8`, S3=`12` + `arwing_mk4` résident global, jeton anti-race, étalement upload `1` MOBILE / `2` Desktop, repli atomique `FALLBACK_BAKED_AO_R8`/`vVertAo`, réutilisation canvas `{ willReadFrequently: true }` dans `aoTextures.js`) câblé dans `GraphicEngine.js`, `textures.js`, `loop.js`, `main.js`, `debugApi.js`, `audit_vram.mjs`, `probe_ao.mjs`. Résultats `task audit:vram` : `MOBILE 40.56 → 39.58 MB` (**`-0.98 MB`**, marge **`2.42 MB`**), `S1 39.65 MB`, `S2 39.61 MB`, pic `S3 40.03 MB` (marge `1.97 MB`), `BALANCED -0.98 MB`, `HIGH -0.97 MB`, `ULTRA -0.98 MB`, `progs = 88/95` (`91` ULTRA, `dupProgs = 0`, `unkeyed = 0`), `texLeak = 0` sur cycles `S1→S2→S3→S1`, `4/4` replays `IBR2` `0 ULP`, `maxFrameMs = 16.8 ms` (`1% Low 59.5 FPS` Desktop Vulkan + screencast `.mp4` `12.77 s` vérifié ; Redmi Note 13 Pro+ 5G Mali-G610 Brave 120 Hz `MOBILE` `S1 80.2 FPS` / `S2 110.2 FPS` `1%L 59.9` `max 25.0 ms` / `S3 105.2 FPS` `1%L 59.9` `max 16.7 ms` `0` hitch), `task qa:fast` + `doc:build` + `security:sast` verts. | `perf/ao-p2-sector-vram-swap`    |

---

## 3. Fiches Détaillées & Critères de Sortie

### `W0` — Blindage OOM Tests & Purge des bombes `assert.equal(*Map)`

- **Pourquoi** : `Security / Infra / DX` — empêcher définitivement tout processus de test Node de saturer RAM+swap et tuer `tmux`/OS.
- **Périmètre** :
  1. `scripts/test_unit.sh` : wrapper optionnel `systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=kill` (détection auto `command -v systemd-run` + fallback `NODE_OPTIONS="--max-old-space-size=1024"` en CI/conteneur sans systemd).
  2. Helper partagé `tests/helpers/assertSameRef.mjs` (`assertSameRef(actual, expected, label)` qui compare `Object.is` et formate uniquement `.uuid` / `.name` / `constructor.name` sans jamais sérialiser de `TypedArray` dans Myers diff).
  3. Remplacement des ~80 occurrences `assert.equal(.*Map)` / textures dans `tests/ao_pipeline.test.mjs` (`53`) et `tests/graphics.test.mjs` (`27`).
  4. Test de non-régression prouvant qu'un échec `assertSameRef(tex64, tex32)` throw en `< 5 ms` et `< 5 MB` de delta RSS.
- **Sortie** : `task qa:fast` vert, pic RSS `< 350 MB`, 0 occurrence restante `assert\.(strictE|e)qual\(.*(Map|Texture)` dans `tests/`, zéro impact prod.

### `R1` — `#111` Multi-Bounce Ambient Occlusion (`ATVI-TR-19-01`, 2019)

- **Pourquoi** : `UX / Qualité Rendu` — supprimer l'assombrissement gris terne de l'AO scalaire sur surfaces claires/saturées en capitalisant sur les 28 atlas Phase 1.
- **Périmètre** :
  1. `src/graphics/materials.js` : évaluer en A/B par canal RGB (`ρ = albedo`) les 2 formulations d'`ATVI-TR-19-01` (`+0 KB` VRAM, `+0` shader, `~2–5 ALU`) — **Eq. 33** (Appendix B, polynôme cubique MC 3 rebonds, coefficients identiques à SIGGRAPH 2016 : `a = 2.0404 ρ - 0.3324`, `b = -4.7951 ρ + 0.6417`, `c = 2.7552 ρ + 0.6903`) vs **Eq. 12** (§4.2, analytique Neumann/Stewart-Langer `A / (1 - ρ·(1 - A))`) — trancher sur protocole mesurable : luminance moyenne des zones occluses (`A < 0.5`) dans l'Inspector (S1 radôme SBX-1, S2 canyon, S3 jungle), absence de clipping/sur-éclaircissement à `albedo > 0.8`, et monotonie stricte en `visibility`. Appliquée à `reflectedLight.indirectDiffuse`, vue `AO : debug` conservée scalaire.
  2. `tests/ao_pipeline.test.mjs` : tests contrat shader + monotonie/bornes (`visibility=0 → 0`, `visibility=1 → 1`, `multiBounce >= visibility`, teinte chromatique sur albedo saturé).
  3. `docs/explanation/ambient-occlusion-pbr.md` : documenter `ATVI-TR-19-01` (Eq. 12 vs Eq. 33), le choix retenu, le bilan A/B et le cadrage hors-scope (`XeGTAO` screen-space / ZH-SH9).
- **Sortie** : `+0` shader (`progs <= 95`, `dup = 0`), `+0 KB` VRAM, `0 ULP` IBR2, captures A/B Desktop (S1 Arwing+SBX-1, S2 Canyon, S3 Jungle, Inspector) + benchmark ADB Mali-G610 (`com.brave.browser` 120 Hz) prouvant impact FPS neutre.

### `R2` — `#119-B` Tech Debt Ombres (Purge code mort + RT Depth-Only + `sampler2DShadow` + A/B Taps IGN)

- **Pourquoi** : `Performance / VRAM / Clean Architecture` — éliminer le pipeline shadowMap Three.js mort, arbitrer la récupération VRAM du color attachment `RedFormat` jamais lu, passer au PCF 2×2 hardware (`sampler2DShadow` + `LinearFilter`), et mesurer la réduction de taps IGN sur Mali-G610.
- **Périmètre** :
  1. Audit préalable dans `src/core/settings.js`, `src/graphics/GraphicEngine.js`, `src/graphics/environment.js`, `src/graphics/staticShadows.js` : mesurer exactement la VRAM actuelle du RT `RedFormat` + baseline FPS/GPU avant toute coupe.
  2. Suppression propre du chemin `renderer.shadowMap` Three.js mort (`shouldEnableShadows() === false`).
  3. Passage au **PCF 2×2 hardware** (`sampler2DShadow` + `LinearFilter` + `compareFunction: LessEqualCompare`, natif Three.js r187) en gérant les **2 prérequis WebGL2 vérifiés** :
     - **`fallbackTex`** (`staticShadows.js`) : remplacer la `DataTexture RGBAFormat` par une `DepthTexture` 1×1 compare (sinon mismatch sampler WebGL2).
     - **`F6` Shadow Inspector** (`shadowLixelViz.js` : `Depth PiP` + `Micro-Patchs`) : lit `rt.depthTexture` en **`sampler2D` brut** (interdit si `TEXTURE_COMPARE_MODE = COMPARE_REF_TO_TEXTURE`) → isoler via `WebGLSampler` (`gl.createSampler()` avec `COMPARE_NONE` uniquement quand `F6` actif, `0` coût jeu normal) ou toggle temporaire `texParameteri` autour de la passe `F6`.
  4. **Arbitrage explicite RT depth-only (contrainte Three.js r187)** : `WebGLTextures.setupRenderTarget` exige `renderTarget.texture` (`count: 0` non supporté nativement). Trancher entre **(A)** FBO depth-only WebGL2 custom (`drawBuffers([NONE])` : `-0.5 MB` `MOBILE` / `-2.0 MB` `HIGH`, coût couplage Three.js + test Mali-G610) et **(B)** conserver `WebGLRenderTarget` `RedFormat` minimal (`colorWrite: false`, 100 % portable, `0` hack WebGL2).
  5. **Protocole A/B taps IGN Mali-G610** : mesurer `2 vs 4 taps` IGN sur mobile (`4 vs 8` PC) avec `sampler2DShadow` (option Vogel disk uniquement si banding observé ; faux PCSS Boss uniquement si probant en A/B, `~3 ALU`, `0` tap extra).
  6. **Invariants & hors-scope verrouillés** : conserver `DEPTH_COMPONENT16` sur mobile (déjà actif via `depth24: false`), `0` `discard`/alpha-test dans la passe cast (`createDepthMat`), `0` passe plein-écran d'ombre. **Écartés explicitement** : (a) bake offline de visibilité soleil dans `T2` (ne supprime pas `uStaticShadowMap` à cause de l'océan/Arwing/couloir instancié, mégacharts `59.6–147.5 cm/px` trop flous, `RG8` double la VRAM AO en concurrence avec `R4`), (b) faux PCSS statique (incompatible lecture depth brute en 1-tap `sampler2DShadow`), (c) Micro-Patchs _Atty 2006_ = outil diagnostic `F6` uniquement (pas soft-shading runtime).
  7. Validation A/B visuelle (Desktop + `F6` Depth PiP / Micro-Patchs + acné/peter-panning/douceur) + benchmark ADB Mali-G610 (`task perf:sun:adb` / `task perf:matrix`) + `task audit:vram`.
- **Sortie** : bilan A/B VRAM `MOBILE` & FPS/1% Low Mali-G610 `120 Hz` (`2 vs 4 taps`), `F6` 100 % fonctionnel, `progs <= 95`, `dup = 0`, `0` code mort Three.js shadow, `task verify` vert.

### `R3` — `#118` + `#119-A` Phase 2 AO ADR-0019 (Lots stackés)

- **Pourquoi** : `Performance / VRAM / Qualité Texel` — redonner `>= 1.75 MB` de marge VRAM `MOBILE`, réduire les requêtes HTTP, et doubler la densité texel effective des décors géants (`fillPct 30 % → >= 50 %`, stretch `>= 55 %`).
- **Découpage en 3 lots stackés** (règle Stacked-Lots : `qa:fast` + ABBA ciblé entre lots, `task verify` + `task perf:matrix` complet 1× en fin de stack) :
  - **`R3.1` (Lot 1)** : Cycle lazy VRAM inter-secteurs (`load → bind → dispose`) dans `src/graphics/GraphicEngine.js` + `src/graphics/textures.js` (`arwing_mk4` global, `sector-1/2/3` swappés sans pop-in). Mesure explicite du **hitch frame-time (`maxFrameMs` / 1% Low)** à la transition `S1→S2→S3` sur Mali-G610 (`loadWebpTexture` + `extractRedR8FromTexture` + upload mipmaps en rafale `Promise.all`) avec étalement/pré-décodage progressif (1–2 atlas/frame) si pic détecté. Cible : `-0.85` à `-1.00 MB` VRAM `MOBILE`.
  - **`R3.2` (Lot 2)** : Packer Skyline/MaxRects déterministe (tri par clé stable, zéro itération `Map` non triée) + rotation 90° + plafond `maxPatchTris` adaptatif + mutualisation `subRect` par secteur (`BAKE_PIPELINE_VERSION = 4`) dans `src/graphics/aoAtlasUnwrapper.js` + `scripts/bake_ao_atlases.mjs`. Re-bake unique v3→v4 + **audit empirique mips 3–5 / bleeding (`55–180 m`)** de `#118` (`GL_TEXTURE_MAX_LOD` vs `mipmaps: false` vs gutter adaptatif + test CI multi-mips) + comparaison visuelle A/B contre référence Phase 1. Cible : `fillPct >= 50 %` (DoD `#118`, stretch `>= 55 %`).
  - **`R3.3` (Lot 3)** : Blend progressif `mix(vVertAo, bakedAo, uAoWeight)` (zéro saut d'hydratation async) + test SSOT verrouillant `evalDirectSunVisibility` JS/GLSL + doc calibration `maxOccluders` (`48` runtime vs `512` inspecteur dans `aoBaker.js`) + sync `ADR-0019` & `README.md`.

### `T1..T3` — Migration Outillage Critique vers Rust (`tools/`)

- **Pourquoi** : `Sécurité Mémoire / Performance CLI / Zéro Dépendance Python` — sortir le calcul CPU/binaire/daemon de Node/Python vers des binaires compilés sûrs sans toucher au runtime WebGL2 navigateur.
- **`T1` (Pilote 1 — Socle Cargo + `ib-ibr2`)** : créer `tools/Cargo.toml` (workspace), crate `tools/ib-ibr2` (parseur/validateur/inspecteur `IBR2` / `ST4T` / `IBT1` zero-copy), cibles `Taskfile.yml`, **job CI Rust dans `.github/workflows/ci.yml`** (`dtolnay/rust-toolchain` pin + `Swatinem/rust-cache` + `cargo clippy -- -D warnings` + `cargo test`), parité 100 % sur `tests/replays/*.ibr2`.
- **`T2` (Pilote 2 — `ib-ao-baker`)** : crate `tools/ib-ao-baker` (BVH + raycasting parallèle `rayon` + encodage WebP lossless pur-Rust supprimant définitivement `python3 + Pillow`). Pont d'export binaire léger depuis Node (SSOT géométries Three.js conservée). **Arbitrage parité/SHA-256** : valider d'abord `RMSE < 0.5 / 255` raw R8 contre le baker JS, puis incrémenter `BAKE_PIPELINE_VERSION` et verrouiller les nouveaux SHA-256 pur-Rust (encodage WebP Rust ≠ octets Pillow) avec déterminisme strict `jobs=1 == jobs=N`. Cible : bake 28 atlas `< 1.5 s`.
- **`T3` (Wave 2 — `ib-poller`, `ib-postmortem`, `ib-soundbank`)** : daemon RPi4 ARM64 statique (`< 10 MB` RSS, build cross `aarch64-unknown-linux-musl` via `cross`/`cargo-zigbuild` ou runner ARM en CI), analyseur logs JSONL AGY (`< 100 ms`), pré-rendu audio DSP (`10×` plus rapide).

### `R4` _(Optionnel, post-`R3` & `T2`)_ — Bent Normals Offline & GTSO Analytique (`ATVI-TR-19-01`)

- **Pourquoi** : `UX / Qualité Rendu Directionnel & Spéculaire` — exploiter gratuitement les rayons BVH déjà lancés par `tools/ib-ao-baker` (`T2`) pour calculer la **bent normal** `b` (§5 Eq. 18, `ATVI-TR-19-01`), corriger l'échantillonnage GI (`evalPrecomputedGi(wp, b)`) et remplacer l'heuristique Lagarde `[Ld14]` (`computeSpecularOcclusion`) par le **GTSO analytique cône-cône** (Appendix C Eq. 34–35, `u = 0.01`, `0 KB` LUT) sur matériaux lisses/métalliques (`Arwing`, `SBX-1`).
- **Tradeoffs & plan B explicite (à arbitrer post-`R3`)** :
  - **Stockage `b` — piste par défaut vs plan B mégacharts** : attribut vertex octahedral `Int8×2` (`~+220 KB`, fallback `SNorm16×2` `~+440 KB` si banding sur `roughness <= 0.25`) vs bent normal par texel (canal atlas sur mégacharts géants `s2_canyon_cliff` `59.6 cm/px` / `s3_waterfall_plateau` `147.5 cm/px`, ou subdivision conditionnelle des triangles > seuil) si l'interpolation par sommet facette GI/GTSO. Arbitrage final conditionné à la marge VRAM mesurée post-`R3` + A/B visuel obligatoire.
  - **Hors scope permanent** : `XeGTAO` screen-space (budget TBDR `120 FPS` + `MSAA 4×`), LUT 4D `32⁴ BC4` (non universelle mobile Mali-G610 / `1 MB` R8), et **Directional GTAO ZH/SH9** (notre GI `uGiVolume` est un Ambient Cube 6 faces HL2, pas SH9).
- **Sortie** : delta VRAM conforme budget (`MOBILE < 41.0 MB`), `+0` shader (`progs <= 95`), `0` régression FPS/1% Low sur Mali-G610 120 Hz (`task perf:matrix`), comparatif visuel A/B Lagarde vs GTSO sur métaux `roughness <= 0.25` ET A/B vertex vs haute fréquence sur mégacharts (zéro facette, zéro banding).

---

## 4. Prompts de Continuité Post-`/clear` (Token-Ops)

> **Usage** : après `/clear` ou ouverture d'une nouvelle session, copier-coller exactement le bloc correspondant à la tâche suivante. Chaque prompt pointe vers cette SSOT (`docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`) pour reconstruire la vision globale en **1 seule lecture ciblée** sans brûler le contexte.

### Prompt `W0` — Blindage OOM Tests & `assertSameRef`

```text
[Session neuve — Tâche W0 du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT les sections §1, §2 et la fiche W0 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md (read_file par tranche).
Objectif : livrer W0 sur une nouvelle branche `fix/test-oom-cgroup-guard` depuis `main`.
Budget Token-Ops strict : <= 25 tours racine, 1 seul worker `Model: "flash_lite"` si >2 fichiers édités (jamais `flash`/`inherit`/`pro`), lectures ciblées `rg -n` + tranches, `tail -n 30` sur logs.
Livrables W0 :
1. Garde OOM cgroup dans `scripts/test_unit.sh` (`systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=kill` avec fallback portable `NODE_OPTIONS="--max-old-space-size=1024"`).
2. Helper `tests/helpers/assertSameRef.mjs` + migration des ~80 `assert.equal(.*Map)` dans `tests/ao_pipeline.test.mjs` et `tests/graphics.test.mjs` (zéro diff Myers sur `TypedArray`).
3. Test de non-régression prouvant qu'un mismatch `DataTexture` 64² vs 32² échoue en < 50 ms / < 5 MB delta RSS.
4. Vérif : `task qa:fast` + mesure pic RSS (< 350 MB) + tableau A/B (`↑/↓` + verdict) + mise à jour horodatée du tableau §2.1 & journal §2.2 dans `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Zéro `git commit`/`git push` auto : propose le commit et attends validation humaine.
```

### Prompt `R1` — Issue `#111` Multi-Bounce AO (`ATVI-TR-19-01`, 2019)

```text
[Session neuve — Tâche R1 (#111) sur branche déjà active `feat/multi-bounce-ao`]
Contexte minimal (NE PAS relire tout le plan ni re-fetcher `#111` : tout est synthétisé ici + fiche R1).
Lis UNIQUEMENT en parallèle :
1. `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md` lignes 79-87 (fiche R1).
2. `src/graphics/materials.js` lignes 220-280 (injection AO `indirectDiffuse` + `AO_OPAQUE_FRAG` debug).

Objectif (`#111`, réf. principale **Activision `ATVI-TR-19-01`, 2019**) :
- Implémenter Multi-Bounce AO par canal RGB (`ρ = material.diffuseColor`) dans `src/graphics/materials.js` sur `reflectedLight.indirectDiffuse` (garder `ambientOcclusion` scalaire en vue `uAoDebug > 0.5`).
- Comparatif A/B mesurable entre les 2 formules de `ATVI-TR-19-01` :
  - **Eq. 12 (§4.2, analytique Neumann/Stewart-Langer)** : `A / (1.0 - rho * (1.0 - A))`
  - **Eq. 33 (App. B, cubique MC 3 rebonds)** : `a = 2.0404*rho - 0.3324`, `b = -4.7951*rho + 0.6417`, `c = 2.7552*rho + 0.6903`, `max(vec3(A), ((A*a + b)*A + c)*A)`
- Trancher sur protocole chiffré : luminance moyenne en zones occluses (`A < 0.5` sur S1 radôme SBX-1, S2 canyon, S3 jungle), zéro clipping/sur-éclaircissement à `albedo > 0.8`, monotonie stricte en `visibility`, puis figer le gagnant.

Budget Token-Ops strict : `<= 30` tours racine, lectures ciblées (`StartLine`/`EndLine`), `Model: "flash_lite"` si >2 fichiers édités (tests/doc), jamais `flash`/`inherit`/`pro`, `tail -n 30` sur logs.
Invariants stricts : `+0` shader (`progs <= 95`, `dup = 0`), `+0 KB` VRAM, `0 ULP` IBR2, vue `AO : debug` scalaire, `max` complexité cognitive `<= 15`.
Vérif en 1 passe :
1. Tests ciblés `node --test tests/ao_pipeline.test.mjs tests/graphics.test.mjs` (contrat shader + bornes `0→0`/`1→1` + `multiBounce >= visibility` + teinte chromatique RGB + monotonie).
2. `task replay:check` + `task audit:vram`.
3. Captures A/B Desktop (S1 Arwing+SBX-1, S2 Canyon, S3 Jungle, Inspector) inspectées visuellement + bench ADB Mali-G610 (`com.brave.browser` 120 Hz si connecté, sinon microbench + mention gap) + screencast `.mp4` si probe E2E.
4. Sync `docs/explanation/ambient-occlusion-pbr.md` (réf. `ATVI-TR-19-01`, choix Eq. 12 vs Eq. 33, cadrage hors-scope `XeGTAO`/ZH-SH9) + `R1` `[x]` dans §2.1/§2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
5. `DOCS_BASE=/iron-bastion/docs/ task doc:build && task security:sast` puis `task verify` **1×** en fin de lot.
Rend tableau A/B (`↑/↓` + verdict), liens cliquables preuves visuelles + proposition de commit (zéro `git commit`/`git push` auto).
```

### Prompt `R2` — Issue `#119-B` Tech Debt Ombres (Purge + Depth-Only RT + `sampler2DShadow` + A/B Taps)

```text
[Session neuve — Tâche R2 (#119-B) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R2 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `gh issue view 119`.
Scope STRICT : UNIQUEMENT la partie Ombres (`119-B` : purge `renderer.shadowMap` mort + `sampler2DShadow` PCF 2×2 HW + arbitrage RT depth-only vs `RedFormat` + A/B `2 vs 4 taps` IGN Mali-G610). Ne PAS toucher au packer UV2/AO (`119-A` est réservé à R3/#118) ni ajouter de bake visibilité soleil dans `T2` (hors-scope documenté).
Branche : `perf/shadows-depth-only-hw-pcf` depuis `main`.
Budget Token-Ops strict : <= 40 tours racine, `Model: "flash_lite"` pour recherches/edits mécaniques, lectures par tranches.
Points techniques obligatoires (vérifiés r187/WebGL2) :
1. Étape 0 : mesurer baseline VRAM RT ombres (`task audit:vram`) + baseline FPS/GPU `task perf:sun:adb` (Mali-G610 `com.brave.browser` 120 Hz si connecté) AVANT d'éditer.
2. `sampler2DShadow` : migrer `fallbackTex` en `DepthTexture` 1×1 compare ET préserver `F6` (`shadowLixelViz.js` `Depth PiP` / `Micro-Patchs` qui lit `rt.depthTexture` en `sampler2D` brut) via `WebGLSampler` (`COMPARE_NONE` en debug uniquement, `0` coût jeu normal) ou toggle `texParameteri`.
3. RT depth-only : Three.js r187 `setupRenderTarget` exige `renderTarget.texture` — trancher empiriquement (FBO depth-only WebGL2 custom `drawBuffers([NONE])` vs `RedFormat` minimal portable) avec tradeoffs explicites.
4. A/B taps IGN : comparer `2 vs 4 taps` mobile (`4 vs 8` PC) avec PCF 2×2 HW, en conservant `DEPTH_COMPONENT16` mobile, `0` discard cast, `0` pass plein-écran.
Vérif : parité visuelle ombres + `F6` Desktop & Mali-G610 (zéro acné/artefacts WebGL2), `task audit:vram` A/B, `task verify` 1× en fin de lot.
Mettre à jour `docs/explanation/static-shadows.md` + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Rend tableau A/B (`↑/↓` + verdict) + proposition de commit (zéro commit/push auto).
```

### Prompt `R3.1` — Issue `#118` Phase 2 AO Lot 1 (Swap VRAM Inter-Secteurs)

```text
[Session neuve — Tâche R3.1 (#118 Lot 1) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R3 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `gh issue view 118`.
Scope STRICT : Lot 1 uniquement — cycle lazy VRAM inter-secteurs (`arwing_mk4` global, `sector-1/2/3` `load → bind → dispose` sans pop-in ni leak WebGL). Ne PAS toucher au packer UV2 ni re-baker les 28 `.webp` dans ce lot.
Branche : `perf/ao-p2-sector-vram-swap` depuis `main`.
Budget Token-Ops strict : <= 40 tours racine, routing `Model: "flash_lite"` sur lots >2 fichiers, lectures par tranches.
Invariants : `progs <= 95` (`dup = 0`), `0` fuite GPU (`audit:vram`), `0 ULP` IBR2, objectif pic `MOBILE` VRAM `-0.85` à `-1.00 MB` (marge `>= 1.75 MB`).
Vérif : tests cycle `load → bind → dispose` + transition S1→S2→S3 avec mesure explicite du pic frame-time (`maxFrameMs` / 1% Low sur Mali-G610 ; étaler `extractRedR8FromTexture` + upload 1–2 atlas/frame si hitch) + `task audit:vram` A/B + capture transition vidéo/PNG + `task qa:fast` (protocole stacked-lots).
Mettre à jour `docs/adr/0019-baked-ao-r8-shared-atlas-binding.md` + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Rend tableau A/B (`↑/↓` + verdict) + proposition de commit (zéro commit/push auto).
```

### Prompt `R3.2` — Issue `#118` + `#119-A` Phase 2 AO Lot 2 (Skyline/MaxRects + `subRect` `pipeline v4`)

```text
[Session neuve — Tâche R3.2 (#118 + #119-A Lot 2) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R3 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `gh issue view 118` + `gh issue view 119`.
Scope : remplacer `packChartsShelf` par Skyline/MaxRects déterministe (tri stable par clé, zéro dépendance ordre `Map`) avec rotation 90° + plafond `maxPatchTris` adaptatif + mutualisation `subRect` intra-secteur (`BAKE_PIPELINE_VERSION = 4`), re-bake déterministe unique, audit empirique mips 3–5 / bleeding (`GL_TEXTURE_MAX_LOD` vs gutter adaptatif + test CI multi-mips), parité visuelle A/B vs référence Phase 1.
Branche : stacked `perf/ao-p2-skyline-subrect-v4` depuis `R3.1` (ou `main` si R3.1 mergée).
Budget Token-Ops strict : <= 40 tours racine, routing `Model: "flash_lite"` pour edits mécaniques/tests, lectures ciblées.
Invariants : `0` overlap UV2 / `0` back-fold / `0 %` mip bleeding (`28/28` entités), `jobs=1 == jobs=N` bit-exact, `fillPct >= 50 %` (DoD `#118`, stretch `>= 55 %`), `progs <= 95` (`dup = 0`), `0 ULP` IBR2, parité visuelle validée sur 3 biomes + Inspector.
Mettre à jour `ADR-0019`, `README.md`, et tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Rend tableau A/B (`↑/↓` + verdict : `fillPct`, `cm/px`, requêtes HTTP, VRAM) + proposition de commit (zéro commit/push auto).
```

### Prompt `T1` — Socle Workspace Rust `tools/` + Pilote 1 `ib-ibr2`

```text
[Session neuve — Tâche T1 (Rust tools/ + ib-ibr2) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche T1..T3 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `docs/adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md` (tranches format binaire).
Objectif : initialiser le workspace Cargo `tools/` (Rust `1.100.1` déjà installé) avec la première crate `tools/ib-ibr2` (CLI parseur/validateur/inspecteur binaire `IBR2`, zéro `unsafe`, zéro panique sur entrée corrompue) + cibles `Taskfile.yml` (`task tools:build`, `task tools:test`) + job CI Rust dans `.github/workflows/ci.yml` (`dtolnay/rust-toolchain` + `Swatinem/rust-cache` + `clippy`/`test`).
Branche : `feat/tools-rust-workspace-ibr2` depuis `main`.
Budget Token-Ops strict : <= 35 tours racine, lectures ciblées, `Model: "flash_lite"` pour tests/boilerplate si >2 fichiers.
Invariants : parité 100 % sur tous les `.ibr2` de `tests/replays/` contre `scripts/replay_check.mjs`, fuzz/corruption tests, benchmark temps & RSS Node vs Rust (`↑/↓` + verdict), `cargo clippy -- -D warnings` + `cargo test` verts, `task qa:fast` vert.
Mettre à jour `README.md` (si socle `tools/` ajouté) + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Zéro commit/push auto : rend tableau A/B et proposition de commit.
```

### Prompt `T2` — Pilote 2 Rust `tools/ib-ao-baker` (BVH `rayon` + WebP pur-Rust, adieu Pillow)

```text
[Session neuve — Tâche T2 (Rust ib-ao-baker) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche T1..T3 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `scripts/bake_ao_atlases.mjs` (tranches BVH/raycast/encode).
Objectif : créer `tools/ib-ao-baker` dans le workspace Rust `tools/` (BVH + raycasting parallèle `rayon` + encodage WebP lossless pur-Rust supprimant `python3 + Pillow`) alimenté par un export binaire léger depuis Node (SSOT géométries Three.js conservée).
Branche : `perf/tools-rust-ao-baker` depuis `main` (pré-requis : `T1` mergée).
Budget Token-Ops strict : <= 40 tours racine, `Model: "flash_lite"` pour tests/fixtures si >2 fichiers, lectures par tranches.
Invariants : parité raw R8 `RMSE < 0.5 / 255` vs baker JS sur les 28 atlas avant migration manifest, puis bump `BAKE_PIPELINE_VERSION` + nouveaux SHA-256 pur-Rust verrouillés (`1 thread == N threads` bit-exact, `task ao:bake:check` vert), benchmark wall-time & pic RSS A/B (JS `~8.9 s` vs Rust cible `< 1.5 s`, `↑/↓` + verdict).
Mettre à jour `Taskfile.yml`, `ADR-0019`, et tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Zéro commit/push auto : rend tableau A/B et proposition de commit.
```

### Prompt `R4` _(Optionnel, post-`R3` & `T2`)_ — Bent Normals Offline & GTSO Analytique (`ATVI-TR-19-01`)

```text
[Session neuve — Tâche R4 (ATVI-TR-19-01 Bent Normals + GTSO) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R4 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md.
Pré-requis : `R3` (Phase 2 AO) et `T2` (`tools/ib-ao-baker` Rust) mergées dans `main`.
Objectif : ajouter le calcul de bent normal offline dans `ib-ao-baker`, arbitrer le stockage via A/B (vertex octahedral `Int8×2` `~+220 KB` / fallback `SNorm16×2` `~+440 KB` si banding `roughness <= 0.25` vs canal atlas haute fréquence sur mégacharts géants), router `evalPrecomputedGi(wp, bentNormal)` et remplacer Lagarde `[Ld14]` par le GTSO analytique cône-cône (`ATVI-TR-19-01` App. C Eq. 34–35, `0 KB` LUT) sur branche `feat/bent-normals-gtso`.
Budget Token-Ops strict : <= 40 tours racine, routing `Model: "flash_lite"` si >2 fichiers, lectures par tranches.
Invariants : budget VRAM `MOBILE < 41.0 MB`, `+0` shader (`progs <= 95`, `dup = 0`), `0 ULP` IBR2, bench ADB Mali-G610 120 Hz (`task perf:matrix`) sans régression FPS/1% Low, captures A/B Lagarde vs GTSO (métaux `Arwing`, `SBX-1`) + A/B vertex vs haute fréquence sur mégacharts (`s2_canyon_cliff`, `s3_waterfall_plateau` : zéro facette, zéro banding).
Mettre à jour `docs/explanation/ambient-occlusion-pbr.md` + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Zéro commit/push auto : rend tableau A/B (`↑/↓` + verdict) et proposition de commit.
```
