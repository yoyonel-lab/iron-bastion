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
| Efficacité packing UV2 (`pipeline v3`)      | `fillPct ~30 %` (`18.9–38.0 %`), cliffs `59.6 cm/px`, plateau `147.5 cm/px`                        | `fillPct >= 45 %` en Phase 2                      | `↑`          |
| Parité physique `IBR2`                      | `4/4` replays `0 ULP`                                                                              | `0 ULP` strict                                    | `=`          |
| Sécurité OOM tests (`scripts/test_unit.sh`) | Incident `48 GiB` OOM (`2026-12-15 00:25:39`, `assert.equal(DataTexture)` + `OOMPolicy=stop` tmux) | Plafond `4 GiB` cgroup + `0` `assert.equal(*Map)` | `↓`          |

### Décisions d'architecture verrouillées

1. **Séquencement ROI max / zéro double travail** : `W0` (blindage OOM) → `R1` (`#111` Multi-Bounce AO) → `R2` (`#119-B` Ombres) → `R3` (`#118` + `119-A` Phase 2 AO fusionné) + `T1..T3` (migration outillage **Rust**).
2. **Fusion `119-A` dans `#118`** : les optimisations UV2/AO de `#119` (packer Skyline/MaxRects + rotation, `maxPatchTris`, blend `mix(vVertAo, bakedAo)`, suppression Pillow) sont intégrées au **pipeline v4** de `#118` pour éviter un double re-bake des 28 atlas (`v3 → v4 → v5`).
3. **Langage compilé unique pour `tools/` : Rust** (`rustc 1.100.1` / `cargo` installés localement) :
   - **Acheté** : workspace Cargo unifié (`tools/`) couvrant calcul BVH/AO (`rayon` + `webp` crate pur-Rust sans Pillow), binaire `IBR2`, DSP audio `ib-soundbank`, et daemon RPi4 `ib-poller` (`aarch64-unknown-linux-musl` statique, `< 10 MB` RSS, zéro GC).
   - **Cédé** : temps de compile initial + courbe emprunts + pont export binaire mesh Node → Rust (les géométries Three.js restent SSOT dans `src/entities/`).
   - **Reste en Node.js** : probes CDP/WebGL2/ADB (`~29.5k LOC`), tests unitaires, et solveur `st4d` (`0 ULP` obligatoire avec `src/gameplay/physics.js`).

---

## 2. Tableau de Bord & Journal Horodaté

### 2.1 État d'avancement des chantiers

| ID         | Chantier                                                                                      | Issue / ADR                  | Statut | Branche / PR / Commit            | Cible clé                                                         | Maj                |
| :--------- | :-------------------------------------------------------------------------------------------- | :--------------------------- | :----: | :------------------------------- | :---------------------------------------------------------------- | :----------------- |
| **`W0`**   | Blindage OOM (`MemoryMax=4G` cgroup + `assertSameRef`)                                        | Post-mortem OOM `2026-12-15` | `[x]`  | `fix/test-oom-cgroup-guard`      | `0` risque OOM OS/tmux, `72` assertions textures/uniforms purgées | `2026-12-15 09:19` |
| **`R1`**   | Multi-Bounce AO (Jimenez SIGGRAPH 2016)                                                       | `#111`                       | `[ ]`  | `feat/multi-bounce-ao`           | `+0` shader, `+0 KB` VRAM, sublime 28 atlas Phase 1               | `2026-12-15 09:00` |
| **`R2`**   | Tech debt Ombres (purge `shadowMap` mort + RT depth-only + `sampler2DShadow`)                 | `#119` _(partie B)_          | `[ ]`  | `perf/shadows-depth-only-hw-pcf` | PCF 2×2 HW + VRAM RT color récupérée + 0 code mort                | `2026-12-15 09:00` |
| **`R3.1`** | Phase 2 AO — Lot 1 : Swap VRAM inter-secteurs (`load → bind → dispose`)                       | `#118` · `ADR-0019`          | `[ ]`  | `perf/ao-p2-sector-vram-swap`    | `-0.85` à `-1.00 MB` VRAM `MOBILE` (marge `>= 1.75 MB`)           | `2026-12-15 09:00` |
| **`R3.2`** | Phase 2 AO — Lot 2 : Packer Skyline/MaxRects + rotation + `subRect` (`pipeline v4`)           | `#118` + `#119` _(partie A)_ | `[ ]`  | `perf/ao-p2-skyline-subrect-v4`  | `fillPct >= 45 %`, HTTP `-50 %`, parité visuelle vs Phase 1       | `2026-12-15 09:00` |
| **`R3.3`** | Phase 2 AO — Lot 3 : Blend `mix(vVertAo, bakedAo)` + garde SSOT `evalDirectSunVisibility`     | `#118` + `#119` _(partie A)_ | `[ ]`  | `feat/ao-p2-blend-and-ssot`      | `0` pop-in hydratation async, parité JS/GLSL verrouillée          | `2026-12-15 09:00` |
| **`T1`**   | Rust Workspace `tools/` — Pilote 1 : `ib-ibr2` (parseur/validateur/inspecteur binaire `IBR2`) | Étude Rust `2026-12-15`      | `[ ]`  | `feat/tools-rust-workspace-ibr2` | Socle Cargo + CI + parité bit-exacte avec `replay_check`          | `2026-12-15 09:00` |
| **`T2`**   | Rust `tools/` — Pilote 2 : `ib-ao-baker` (BVH `rayon` + encodeur WebP pur-Rust, adieu Pillow) | `#118` + `#119`              | `[ ]`  | `perf/tools-rust-ao-baker`       | Bake 28 atlas `< 1.5 s`, `0` dep `python3+Pillow`, SHA-256 locked | `2026-12-15 09:00` |
| **`T3`**   | Rust `tools/` — Wave 2 : `ib-poller` (RPi4 ARM64) + `ib-postmortem` + `ib-soundbank`          | Étude Rust `2026-12-15`      | `[ ]`  | `feat/tools-rust-ops-audio`      | Daemon RPi4 `< 10 MB` RSS, parseur AGY `< 100 ms`, WAV 10×        | `2026-12-15 09:00` |

### 2.2 Journal chronologique horodaté

| Date / Heure (CET) |  ID  | Événement / Mesure                                                                                                                                                                                                                                                                                                                                                            | Commit / Ref                |
| :----------------- | :--: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------- |
| `2026-12-15 00:17` |  —   | **MEP `v0.24.0`** (Phase 1 ADR-0019 S1+S2+S3 complète, 28/28 atlas R8, `MOBILE 41.12 MB`, `progs 93/95`, `0 ULP`) LIVE `IN SYNC` sur o2switch.                                                                                                                                                                                                                                | `0cb9621` / `v0.24.0`       |
| `2026-12-15 00:25` | `W0` | Incident OOM `48 GiB` (`29.5 GiB` RAM + `18.5 GiB` swap) sur `tmux-spawn-*.scope` (`assert.equal(DataTexture)` Myers diff `O(N×D)`). Correctif ponctuel dans `tests/ao_pipeline.test.mjs` (`278.8 MB` pic).                                                                                                                                                                   | PR `#117`                   |
| `2026-12-15 09:00` | Plan | Validation humaine du séquencement `W0 → R1 → R2 → R3 (fusion #118+#119-A) + T1..T3 Rust`. Création de cette SSOT + prompts post-`/clear`.                                                                                                                                                                                                                                    | `main` (`roadmap`)          |
| `2026-12-15 09:19` | `W0` | Livré `fix/test-oom-cgroup-guard` : garde cgroup `MemoryMax=4G`/`MemorySwapMax=0`/`OOMPolicy=kill` (+ fallback `--max-old-space-size=1024`), `assertSameRef`/`assertNotSameRef` (`72` migrations sur 5 tests, `0` reste), mismatch `DataTexture` `64²/32²` `OOM-kill >512M` → `0.42 ms`/`+0.86 MB`, `ao_pipeline` `215.3 MB`, suite complète `601.1 MB`, `task qa:fast` vert. | `fix/test-oom-cgroup-guard` |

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

### `R1` — `#111` Multi-Bounce Ambient Occlusion (Jimenez SIGGRAPH 2016)

- **Pourquoi** : `UX / Qualité Rendu` — supprimer l'assombrissement gris terne de l'AO scalaire sur surfaces claires/saturées en capitalisant sur les 28 atlas Phase 1.
- **Périmètre** :
  1. `src/graphics/materials.js` : fonction GLSL `multiBounceAo(float visibility, vec3 albedo)` (polynôme cubique Jimenez 2016) appliquée à `reflectedLight.indirectDiffuse`, vue `AO : debug` conservée scalaire.
  2. `tests/ao_pipeline.test.mjs` : tests contrat shader + monotonie/bornes (`visibility=0 → 0`, `visibility=1 → 1`, `multiBounce >= visibility`, teinte chromatique sur albedo saturé).
  3. `docs/explanation/ambient-occlusion-pbr.md` : documenter la formule et le bilan A/B.
- **Sortie** : `+0` shader (`progs <= 95`, `dup = 0`), `+0 KB` VRAM, `0 ULP` IBR2, captures A/B Desktop (S1 Arwing+SBX-1, S2 Canyon, S3 Jungle, Inspector) + benchmark ADB Mali-G610 (`com.brave.browser` 120 Hz) prouvant impact FPS neutre.

### `R2` — `#119-B` Tech Debt Ombres (Purge code mort + RT Depth-Only + `sampler2DShadow`)

- **Pourquoi** : `Performance / VRAM / Clean Architecture` — éliminer le pipeline shadowMap Three.js mort, récupérer la VRAM du color attachment `RedFormat` jamais lu, et passer au PCF 2×2 hardware (`sampler2DShadow` + `LinearFilter`).
- **Périmètre** :
  1. Audit préalable dans `src/core/settings.js`, `src/graphics/GraphicEngine.js`, `src/graphics/environment.js`, `src/graphics/staticShadows.js` : mesurer exactement la VRAM actuelle du RT `RedFormat` avant toute coupe.
  2. Suppression propre du chemin `renderer.shadowMap` Three.js mort (`shouldEnableShadows() === false`).
  3. Passage du `WebGLRenderTarget` ombres en depth-only (si supporté WebGL2 sans color attachment, vérifier compatibilité Three.js + Mali-G610) + `sampler2DShadow` + `LinearFilter` (`compareFunction: LessEqualCompare`).
  4. Validation A/B visuelle (acné/peter-panning/douceur) + benchmark ADB Mali-G610 (`task perf:sun:adb` / `task perf:matrix`) + `task audit:vram`.
- **Sortie** : delta VRAM `MOBILE` mesuré (progression attendue), `progs <= 95`, `dup = 0`, 0 régression FPS/1% Low sur Mali-G610 120 Hz, `task verify` vert.

### `R3` — `#118` + `#119-A` Phase 2 AO ADR-0019 (Lots stackés)

- **Pourquoi** : `Performance / VRAM / Qualité Texel` — redonner `>= 1.75 MB` de marge VRAM `MOBILE`, réduire les requêtes HTTP, et doubler la densité texel effective des décors géants (`fillPct 30 % → >= 45 %`).
- **Découpage en 3 lots stackés** (règle Stacked-Lots : `qa:fast` + ABBA ciblé entre lots, `task verify` + `task perf:matrix` complet 1× en fin de stack) :
  - **`R3.1` (Lot 1)** : Cycle lazy VRAM inter-secteurs (`load → bind → dispose`) dans `src/graphics/GraphicEngine.js` + `src/graphics/textures.js` (`arwing_mk4` global, `sector-1/2/3` swappés sans pop-in). Cible : `-0.85` à `-1.00 MB` VRAM `MOBILE`.
  - **`R3.2` (Lot 2)** : Packer Skyline/MaxRects + rotation 90° + plafond `maxPatchTris` adaptatif + mutualisation `subRect` par secteur (`BAKE_PIPELINE_VERSION = 4`) dans `src/graphics/aoAtlasUnwrapper.js` + `scripts/bake_ao_atlases.mjs`. Re-bake unique v3→v4 + comparaison visuelle A/B contre référence Phase 1.
  - **`R3.3` (Lot 3)** : Blend progressif `mix(vVertAo, bakedAo, uAoWeight)` (zéro saut d'hydratation async) + test SSOT verrouillant `evalDirectSunVisibility` JS/GLSL + sync `ADR-0019` & `README.md`.

### `T1..T3` — Migration Outillage Critique vers Rust (`tools/`)

- **Pourquoi** : `Sécurité Mémoire / Performance CLI / Zéro Dépendance Python` — sortir le calcul CPU/binaire/daemon de Node/Python vers des binaires compilés sûrs sans toucher au runtime WebGL2 navigateur.
- **`T1` (Pilote 1 — Socle Cargo + `ib-ibr2`)** : créer `tools/Cargo.toml` (workspace), crate `tools/ib-ibr2` (parseur/validateur/inspecteur `IBR2` / `ST4T` / `IBT1` zero-copy), cibles `Taskfile.yml`, parité 100 % sur `tests/replays/*.ibr2`.
- **`T2` (Pilote 2 — `ib-ao-baker`)** : crate `tools/ib-ao-baker` (BVH + raycasting `rayon` + encodage WebP lossless pur-Rust, suppression définitive de `python3 + Pillow`). Pont d'export binaire léger depuis Node (SSOT géométries Three.js conservée). Cible : bake 28 atlas `< 1.5 s`, déterminisme SHA-256 garanti `jobs=1 == jobs=N`.
- **`T3` (Wave 2 — `ib-poller`, `ib-postmortem`, `ib-soundbank`)** : daemon RPi4 ARM64 statique (`< 10 MB` RSS), analyseur logs JSONL AGY (`< 100 ms`), pré-rendu audio DSP (`10×` plus rapide).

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

### Prompt `R1` — Issue `#111` Multi-Bounce AO (Jimenez SIGGRAPH 2016)

```text
[Session neuve — Tâche R1 (#111) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R1 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `gh issue view 111`.
Objectif : livrer `#111` (Multi-Bounce AO Jimenez 2016) sur branche `feat/multi-bounce-ao` depuis `main`.
Budget Token-Ops strict : <= 35 tours racine, lectures ciblées (`rg -n` + tranches), routing `Model: "flash_lite"` pour tests/doc si >2 fichiers, jamais `flash`/`inherit`/`pro`.
Invariants stricts : `+0` shader (`progs <= 95`, `dup = 0`), `+0 KB` VRAM, `0 ULP` IBR2, vue `AO : debug` toujours scalaire.
Vérif en 1 passe : `node --test tests/ao_pipeline.test.mjs tests/graphics.test.mjs`, `task replay:check`, `task audit:vram`, captures A/B Desktop (S1 Arwing+SBX-1, S2 Canyon, S3 Jungle, Inspector) inspectées visuellement, bench ADB Mali-G610 (`com.brave.browser` 120 Hz si connecté, sinon microbench + mention explicite gap), `task verify` 1× en fin de lot.
Mettre à jour `docs/explanation/ambient-occlusion-pbr.md` + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Rend tableau A/B (`↑/↓` + verdict), liens cliquables des preuves visuelles et proposition de commit (zéro commit/push auto).
```

### Prompt `R2` — Issue `#119-B` Tech Debt Ombres (Purge + Depth-Only RT + `sampler2DShadow`)

```text
[Session neuve — Tâche R2 (#119-B) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R2 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `gh issue view 119`.
Scope STRICT : UNIQUEMENT la partie Ombres (`119-B` : purge `renderer.shadowMap` mort + RT depth-only sans color `RedFormat` + `sampler2DShadow` PCF 2×2 HW). Ne PAS toucher au packer UV2/AO (`119-A` est réservé à R3/#118).
Branche : `perf/shadows-depth-only-hw-pcf` depuis `main`.
Budget Token-Ops strict : <= 40 tours racine, `Model: "flash_lite"` pour recherches/edits mécaniques, lectures par tranches.
Étape 0 obligatoire : mesurer la baseline VRAM exacte du RT ombres (`task audit:vram`) + baseline FPS/GPU `task perf:sun:adb` (ou ADB Mali-G610 `com.brave.browser` 120 Hz) AVANT d'éditer.
Vérif : parité visuelle ombres Desktop + Mali-G610 (vérifier absence d'acné/artefacts WebGL2 depth-only FBO), `task audit:vram` A/B, `task verify` 1× en fin de lot.
Mettre à jour la doc ombres impactée + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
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
Vérif : tests cycle `load → bind → dispose` + transition S1→S2→S3 + `task audit:vram` A/B + capture transition vidéo/PNG + `task qa:fast` (protocole stacked-lots).
Mettre à jour `docs/adr/0019-baked-ao-r8-shared-atlas-binding.md` + tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Rend tableau A/B (`↑/↓` + verdict) + proposition de commit (zéro commit/push auto).
```

### Prompt `R3.2` — Issue `#118` + `#119-A` Phase 2 AO Lot 2 (Skyline/MaxRects + `subRect` `pipeline v4`)

```text
[Session neuve — Tâche R3.2 (#118 + #119-A Lot 2) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche R3 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `gh issue view 118` + `gh issue view 119`.
Scope : remplacer `packChartsShelf` par Skyline/MaxRects avec rotation 90° + plafond `maxPatchTris` adaptatif + mutualisation `subRect` intra-secteur (`BAKE_PIPELINE_VERSION = 4`), re-bake déterministe unique, parité visuelle A/B vs référence Phase 1.
Branche : stacked `perf/ao-p2-skyline-subrect-v4` depuis `R3.1` (ou `main` si R3.1 mergée).
Budget Token-Ops strict : <= 40 tours racine, routing `Model: "flash_lite"` pour edits mécaniques/tests, lectures ciblées.
Invariants : `0` overlap UV2 / `0` back-fold (`28/28` entités), `jobs=1 == jobs=N` bit-exact, `fillPct >= 45 %`, `progs <= 95` (`dup = 0`), `0 ULP` IBR2, parité visuelle validée sur 3 biomes + Inspector.
Mettre à jour `ADR-0019`, `README.md`, et tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Rend tableau A/B (`↑/↓` + verdict : `fillPct`, `cm/px`, requêtes HTTP, VRAM) + proposition de commit (zéro commit/push auto).
```

### Prompt `T1` — Socle Workspace Rust `tools/` + Pilote 1 `ib-ibr2`

```text
[Session neuve — Tâche T1 (Rust tools/ + ib-ibr2) du plan docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md]
Lis UNIQUEMENT §1, §2 et la fiche T1..T3 (§3) de docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md + `docs/adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md` (tranches format binaire).
Objectif : initialiser le workspace Cargo `tools/` (Rust `1.100.1` déjà installé) avec la première crate `tools/ib-ibr2` (CLI parseur/validateur/inspecteur binaire `IBR2`, zéro `unsafe`, zéro panique sur entrée corrompue) + cibles `Taskfile.yml` (`task tools:build`, `task tools:test`).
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
Invariants : déterminisme strict `1 thread == N threads` (bit-exact raw R8 + WebP), parité RMSE `< 0.5 / 255` vs baker JS sur les 28 atlas, `task ao:bake:check` vert, benchmark wall-time & pic RSS A/B (JS `~8.9 s` vs Rust cible `< 1.5 s`, `↑/↓` + verdict).
Mettre à jour `Taskfile.yml`, `ADR-0019`, et tableau §2.1 & journal §2.2 de `docs/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust.md`.
Zéro commit/push auto : rend tableau A/B et proposition de commit.
```
