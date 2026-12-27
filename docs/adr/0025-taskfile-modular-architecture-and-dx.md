# ADR-0025 — Architecture Modulaire `Taskfile.yml`, Rationalisation des 253 Tâches & Ergonomie DX

- **Statut** : Accepté (**Phases 1 `#275`, 2 `#276` & 3 `#277` livrées** — audit `253/253`, découpage `Taskfile.yml` `1 676 → 56 L` + `9` modules `taskfiles/*.yml`, `16 → 0` inlines multilignes, `14 → 0` appels shell récursifs, `task --list` `254 → 57 L` / `56` phares, `summary:` structurés sur `23` workflows phares, doc Diátaxis `100 %` (`252/252`, `0` manquante, `0` fantôme) & verrou CI `[taskfile:parity]` via `scripts/audit_taskfile.mjs --check` câblé dans `scripts/check.sh`)
- **Date** : 2026-12-27
- **Issues / Epic** : Epic `#274` · Phase 1 `#275` (Audit, Matrice `253/253` & ADR) · Débloque Phase 2 `#276` (Découpage modulaire, extraction inlines & nettoyage) et Phase 3 `#277` (Ergonomie DX, Diátaxis & verrou CI)
- **Matrice intégrale `253/253` (générée)** : [Audit & Rationalisation `Taskfile.yml` (Phase 1 — `#275`)](../roadmap/2026-12-27-audit-taskfile-phase1.md)

---

## 1. Contexte & Audit Empirique Complet

L'exécution outillée de `scripts/audit_taskfile.mjs --json --with-git --with-dry` contre `Taskfile.yml` et le runtime local `go-task 3.55.0` (version CI minimale épinglée : `go-task 3.54.0` dans `.github/workflows/ci.yml` & `docs-pages.yml`, validée `21/21` verte) établit une baseline factuelle complète (`100 %` des tâches vérifiées, parité parse ↔ runtime `253 == 253`) :

| Indicateur mesuré                                            |        Valeur actuelle | Constat / Impact DX & Maintenabilité                                                                                                                                                    |
| :----------------------------------------------------------- | ---------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lignes & structure `Taskfile.yml`                            |              `1 676 L` | Monolithe unique (`version: "3"`), `0` `includes:` — tous les domaines métier sont mélangés dans un seul God Object.                                                                    |
| Tâches totales (parse == `task --list-all --json`)           |                  `253` | `252` cibles validées `ok` sous `task --dry --silent` + `1` ignorée par garde dynamique (`clouds:build`, `preconditions: sh:`), **`0` cible cassée**.                                   |
| Sortie brute `task --list`                                   |           `254` lignes | `0` tâche `internal: true`, `0` `summary:`, `8` `aliases:` — mur de texte illisible pour un développeur humain ; flags entassés sur une ligne dans `desc:`.                             |
| Fragmentation nominale                                       |          `45` préfixes | Top : `blender` (`33`), `replay` (`26`), `perf` (`23`), `probe` (`20`), `(root)` (`17`), `play` (`17`), `test` (`13`), `security` (`11`), `tools` (`11`) + `8` préfixes bake éclatés.   |
| Logique shell inline & appels récursifs                      |       `16` multilignes | `16` blocs `- \|` (dont `blender:check` `30 L`, `blender:biome:render` `29 L`, `replay:demo:gif` `19 L`) + `6` tâches exécutant `14` appels shell `task ...` (toutes dans `blender:*`). |
| Scripts `scripts/` hors `Taskfile.yml` (hors `lib/`)         |                   `15` | `14` `helper-referenced` (appelés par d'autres scripts/tests/CI) + **`1` `potentially-orphan`** (`scripts/extract_builtin_levels.mjs`, `0` appelant détecté).                           |
| Dépendances externes détectées                               |            `14` tâches | `5` tâches `perf:*` couplées à `$HOME/.gemini/config/skills/android-game-profiler`, `2` tâches `rpi4:*` (`RPI4_HOST`), `7` tâches `blender:*` (`flatpak` fallback).                     |
| Surface d'impact dépôt (blast radius)                        |       `1 398` mentions | `docs/` (`1 122`), `scripts/` (`111`), `.github/` (`48` mentions / **`42` cibles CI uniques**), `GEMINI.md` (`47`), `README.md` (`39`), `.agents/` (`31`).                              |
| Parité documentaire (`docs/reference/commandes-taskfile.md`) | `232 / 253` (`91,7 %`) | **`21` tâches existantes non documentées** (dont les `7` tâches `coherence:*`, `6` `probe:shadow*`, `verify:ci`/`cool`, `test:unit:fast`, `blender:biome:s2/s3/view`), `0` fantôme.     |

---

## 2. Architecture Cible : Façade Légère + 9 Domaines Métier

```mermaid
flowchart TB
  Root["Taskfile.yml (Façade <= 180 L)<br/>vars/env globaux + includes (dir: .) + quickstart"]

  subgraph Domains["taskfiles/*.yml (9 domaines métier isolés)"]
    Dev["taskfiles/dev.yml<br/>(29 -> ~6 publiques)"]
    Qa["taskfiles/qa.yml<br/>(57 -> ~22 publiques)"]
    Graphics["taskfiles/graphics.yml<br/>(25 -> bake:* unifié)"]
    Replays["taskfiles/replays.yml<br/>(26 -> ~5 publiques)"]
    Perf["taskfiles/perf.yml<br/>(23 -> ~3 publiques)"]
    Probes["taskfiles/probes.yml<br/>(20 -> internal/param)"]
    Blender["taskfiles/blender.yml<br/>(33 -> ~3 publiques)"]
    Ops["taskfiles/ops.yml<br/>(34 -> ~10 publiques)"]
    Docs["taskfiles/docs.yml<br/>(6 -> ~3 publiques)"]
  end

  Scripts["scripts/ (inlines extraits & lintés)<br/>run_blender.sh · pipeline.sh · perf_run_matrix.sh · shellcheck"]
  Gate["Garde CI Phase 3 (check_taskfile_parity)<br/>100 % parité task --list-all <-> commandes-taskfile.md <-> CI"]

  Root --> Dev & Qa & Graphics & Replays & Perf & Probes & Blender & Ops & Docs
  Blender & Perf & Replays & Ops --> Scripts
  Root -.-> Gate
```

### Répartition cible par module `taskfiles/<domaine>.yml`

| Domaine    | Fichier cible            | Tâches actuelles | LOC actuelles | `keep-public` | `group-param` | `mark-internal` | `deprecate-alias` | `remove` |
| :--------- | :----------------------- | ---------------: | ------------: | ------------: | ------------: | --------------: | ----------------: | -------: |
| `qa`       | `taskfiles/qa.yml`       |               57 |           277 |            22 |             0 |              34 |                 1 |        0 |
| `ops`      | `taskfiles/ops.yml`      |               34 |           185 |            10 |             0 |              24 |                 0 |        0 |
| `blender`  | `taskfiles/blender.yml`  |               33 |           234 |             3 |             4 |              23 |                 0 |        3 |
| `dev`      | `taskfiles/dev.yml`      |               29 |           153 |             6 |            13 |               9 |                 1 |        0 |
| `replays`  | `taskfiles/replays.yml`  |               26 |           214 |             5 |             0 |              21 |                 0 |        0 |
| `graphics` | `taskfiles/graphics.yml` |               25 |           117 |             0 |            16 |               8 |                 0 |        1 |
| `perf`     | `taskfiles/perf.yml`     |               23 |           120 |             3 |             0 |              20 |                 0 |        0 |
| `probes`   | `taskfiles/probes.yml`   |               20 |            80 |             0 |             2 |              12 |                 0 |        6 |
| `docs`     | `taskfiles/docs.yml`     |                6 |            32 |             3 |             0 |               2 |                 1 |        0 |
| **Total**  | **`9` modules**          |          **253** |     **1 412** |        **52** |        **35** |         **153** |             **3** |   **10** |

> **Note `graphics` & `probes` en racine** : les `16` tâches `graphics` regroupées (`group-param`) exposeront `2–3` points d'entrée publics unifiés (`bake:all`, `bake:assets`, `bake:check`) et `probes` exposera `probe:run` (`TARGET=...`) ou restera accessible en `task --list-all` — portant la surface publique finale de `task --list` autour de **`~45–55` entrées lisibles** (`-78 %` à `-82 %` par rapport aux `253` entrées actuelles).

---

## 3. Arbitrages d'Architecture & Tradeoffs

| Décision                                                                    | Ce qu'on achète (Gains mesurables)                                                                                                                                                                                                                                                                                                                                                    | Prix / Coût cédé (Tradeoffs acceptés)                                                                                                                                                                                                                                    |
| :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. `includes:` avec `dir: .` + `flatten: true`** (`taskfiles/*.yml`)      | Isolation physique en `9` fichiers `< 280 L`, `Taskfile.yml` racine `≤ 180 L` (`-89 %`), **conservation `100 %` des noms existants** (`play`, `qa`, `lint`, `blender:studio`, `42/42` CI) sans double préfixe `qa:lint` ni rupture des chemins relatifs `./scripts/...`.                                                                                                              | Indirection multi-fichiers lors de la recherche d'une définition (mitigé par `task --list-all --json` qui expose `location.taskfile:line`) ; vigilance sur l'unicité des noms à travers les `9` modules (vérifiée nativement par `go-task`).                             |
| **2. Visibilité DX via `desc:` omis + `summary:`** _(décision finale)_      | `task --list` passe de `254` lignes illisibles à `57` lignes (`56` phares, `-77,6 %`), tout en gardant `100 %` des `196` tâches secondaires/CI directement appelables (`task deps:sync`, `task verify:ci`) et inspectables via `task --list-all` / `task --summary`. `internal: true` reste réservé aux sous-tâches `deps:`-only car `go-task v3` interdit l'appel CLI direct dessus. | Une tâche sans `desc:` disparaît de `task --list` par défaut : exige une documentation exhaustive dans `docs/reference/commandes-taskfile.md` (verrouillée à `100 %` par `[taskfile:parity]`) et un rappel `task --list-all` dans `default`.                             |
| **3. Regroupement paramétré sélectif (`35` tâches)**                        | Réduit la prolifération de `13` vues debug `play:*` vers `play:debug MODE=...`, de `8` préfixes bake (`ao`, `gi`, `tex`, `textures`, `bake`, `clouds`, `parallax`, `waterfall`) vers `bake:*`, et de `4` cibles `blender:biome:*` vers `blender:biome`.                                                                                                                               | Légère verbosité sur les variantes rares (`MODE=shadows` vs `play:shadows`) ; requiert des `summary:` clairs avec exemples et validation explicite des valeurs `MODE`. Les raccourcis quotidiens (`play`, `play:v2`, `qa`, `verify`, `doc`) restent courts et intouchés. |
| **4. Politique d'`aliases:` de transition (zéro rupture sur `1 398` refs)** | `0` casse sur les `42` tâches CI, les `111` appels dans `scripts/`, les habitudes dev et les `1 122` mentions `docs/` pendant la bascule Phase 2 → Phase 3.                                                                                                                                                                                                                           | Surface nominale double temporaire sur les tâches regroupées/renommées ; suppression définitive des aliases obsolètes planifiée seulement après synchro complète en Phase 3.                                                                                             |
| **5. Extraction des `16` blocs shell multilignes vers `scripts/`**          | Fin du shell non linté dans le YAML (`0` bloc complexe inline), couverture `shellcheck` (`task security:shell`) et suppression de `6` copier-coller (`run_blender()`, `ROOT="$(pwd)"`, bloc `ARCHIVE=1`, dispatch binaire Rust/Node).                                                                                                                                                 | Création de `9` petits wrappers dédiés dans `scripts/` (`scripts/blender/run_blender.sh`, `scripts/blender/pipeline.sh`, `scripts/perf_run_matrix.sh`, `scripts/run_rust_or_fallback.sh`, etc.), soit une couche d'indirection supplémentaire mais lintée et testable.   |

---

## 4. Plan d'Extraction des `16` Blocs Multilignes & `6` Appels Shell Récursifs

L'audit empirique identifie exactement **`16` tâches avec blocs multilignes (`- |`)** et **`6` tâches Blender avec `14` appels shell récursifs `task ...`** :

| Groupe / Motif dupliqué                                                                            | Tâches concernées (`16` multilignes)                                                                                                                                                                     | Action d'extraction Phase 2 (`#276`)                                                                                                                                                                                                                                 |
| :------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Wrapper Blender Flatpak + `ROOT="$(pwd)"`** (`6` duplications, jusqu'à `30 L` par tâche)         | `blender:check` (`30 L`), `blender:biome:render` (`29 L`), `blender:seed:all` (`13 L`), `blender:install-ext` (`12 L`), `blender:export:all` (`12 L`), `blender:seed:spike` / `export:spike` (supprimés) | `scripts/blender/run_blender.sh` (détection `blender` vs `flatpak run org.blender.Blender`, `set -euo pipefail`, linté `shellcheck`) + `scripts/blender/check_studio.sh` et `scripts/blender/pipeline.sh` (`install-ext \| seed-all \| export-all \| render-biome`). |
| **Ingestion conditionnelle `ARCHIVE=1`** (`2` duplications identiques)                             | `perf:matrix` (`13 L`), `perf:matrix:desktop` (`14 L`)                                                                                                                                                   | `scripts/perf_run_matrix.sh` avec garde explicite si `ANDROID_PROFILER_DIR` absent + ingestion `ARCHIVE=1`.                                                                                                                                                          |
| **Dispatch binaire Rust `./tools/target/release/ib-*` vs fallback Node/Python** (`3` duplications) | `bgm:soundbank:pack` (`12 L`), `postmortem` (`12 L`), `postmortem:history` (`12 L`), plus `tools:poller:build` (`11 L`)                                                                                  | `scripts/run_rust_or_fallback.sh` (`shellcheck` vert) + `scripts/build_poller_rust.sh` (build cross-target poller).                                                                                                                                                  |
| **Prérequis CLI `asciinema` / `agg`** (`2` blocs)                                                  | `replay:demo:play` (`13 L`), `replay:demo:gif` (`19 L`)                                                                                                                                                  | `scripts/replay_demo_render.sh` (`play \| gif`, vérif `asciinema` / `agg`) + `scripts/play_debug.sh` pour la façade unifiée `play:debug MODE=...`.                                                                                                                   |
| **Miroir archive `.tar.zst` GitHub Release** (`1` bloc)                                            | `textures:src:mirror` (`11 L`)                                                                                                                                                                           | Extraire vers `scripts/mirror_textures_src.sh` (`shellcheck` vert).                                                                                                                                                                                                  |
| **Appels shell récursifs `task ...`** (`6` tâches, `14` appels)                                    | `blender:check`, `blender:seed:spike`, `blender:spike:verify`, `blender:seed:all`, `blender:phase1:verify`, `blender:bake:levels`                                                                        | Remplacer par `cmds: [{ task: ... }]` YAML natif (supprime les sous-processus shell imbriqués ; garde `STUDIO_BRIDGE_PORT=0` uniquement là où requis).                                                                                                               |

---

## 5. Cartographie Sans Rupture des `42/42` Cibles CI

Toutes les **`42` cibles uniques** invoquées par `.github/workflows/ci.yml` (`42`) et `.github/workflows/docs-pages.yml` (`2` : `coherence:history:build`, `doc:check`) ont été cartographiées :

- **Verrou absolu Phase 2 (`#276`)** : aucune de ces `42` cibles ne peut être supprimée ni changer de contrat CLI/exit-code sans mise à jour synchronisée dans la même PR et vérification verte sur GitHub Actions.
- **Tâches CI concernées par un regroupement `graphics`** (`6` cibles : `ao:bake:check`, `gi:bake:check`, `tex:bake:check`, `bake:water-shadows:check`, `boot:preload:check`, `hitboxes:check`) : conservées comme cibles/aliases valides en Phase 2 (`flatten: true` dans `taskfiles/graphics.yml`), avec migration optionnelle des workflows vers `bake:check` uniquement après preuve verte.
- **Tâches CI masquées de `task --list`** (ex. `coherence:history:build`, `boot:budget`, `st4d:extract`, `security:ci`, `security:api:audit`, `security:fuzz:http`, `security:osv`, `security:sast`, `security:shell`, `security:taint:php`) : **restent `100 %` exécutables directement en CLI et CI** grâce à la stratégie retenue ci-dessous (`desc:` omis + `summary:`, sans `internal: true`).

> [!IMPORTANT]
> **Règle empirique `go-task v3` (vérifiée sur `3.54.0` CI & `3.55.0` local)** : dans `go-task v3`, une tâche marquée `internal: true` ne peut **pas** être appelée directement depuis la ligne de commande (`task <internal>` retourne une erreur `task is internal`) — alors qu'une tâche **sans `desc:`** est masquée de `task --list` tout en restant appelable en CLI et visible dans `task --list-all` ! En Phase 2, **seules les sous-tâches appelées exclusivement via `deps:` / `cmds: [{ task: ... }]`** peuvent recevoir `internal: true` ; les tâches appelables en CLI/CI (`42` CI + utilitaires avancés) sont masquées de `task --list` en déplaçant leur documentation dans `summary:` (et `desc:` omis) afin de préserver **100 % d'invocabilité directe `task <nom>`**.

---

## 6. Examen Critique des Candidats `remove` (`10`) & Scripts Hors Taskfile (`15`)

1. **`3` spikes Phase 0.5 Blender (suppression confirmée en Phase 2)** : `blender:seed:spike`, `blender:export:spike`, `blender:spike:verify` — explicitement supplantés par `blender:seed:all`, `blender:export:all`, `blender:phase1:verify` (`0` ref CI).
2. **`6` sondes d'ombres ponctuelles (`probe:shadow-transitions`, `probe:shadow-curve`, `probe:shadow-fill`, `probe:shadows:rt`, `probe:shadows:rt-campaign`, `probe:shadows:hero`)** : `0` ref CI, absentes de `commandes-taskfile.md`, mais `1` à `6` mentions dans `docs/explanation/` / `docs/roadmap/`. **Arbitrage Phase 2** : vérifier avant suppression si les scripts associés (`scripts/probe_shadow_*.mjs`) sont encore utilisés comme référence visuelle ou archivés ; si conservés, les reléguer en `taskfiles/probes.yml` (hors `task --list`) plutôt que casser des guides existants.
3. **`textures:manifest`** (`0` ref repo, `2026-12-19`) : utile pour régénérer `assets/textures/pbr-manifest.json` hors-ligne → **arbitrage Phase 2** : ne pas supprimer brutalement, fusionner en `bake:textures:manifest` (ou flag `--manifest-only` dans `bake:textures`).
4. **Script `scripts/extract_builtin_levels.mjs`** (`1` seul script classé `potentially-orphan` sur `15` non-`lib` hors Taskfile) : auditer son historique Git en Phase 2 avant toute suppression (règle zéro suppression d'orphelin sans grep `docs/`, ADRs et CI).

---

## 7. Conséquences & Verrous Qualité (Phases 2 & 3)

- **Phase 1 (`#275`)** : livrée sans aucune modification de `Taskfile.yml` (`0` risque de régression), avec `scripts/audit_taskfile.mjs` + `tests/audit_taskfile.test.mjs` (`>= 80 %` coverage `c8`, `0` erreur ESLint/Prettier) et matrice complète `253/253`.
- **Phase 2 (`#276`)** : implémentation des `9` modules `taskfiles/*.yml`, extraction des `16` inlines vers des scripts `shellcheck`-clean, nettoyage/regroupement selon cet ADR et comparatif A/B chiffré (`↑`/`↓`).
- **Phase 3 (`#277`)** : ajout `summary:` DX, refonte de `docs/reference/commandes-taskfile.md` comblant les `21` tâches manquantes, synchronisation des `1 122` mentions `docs/`, et câblage du garde CI `check_taskfile_parity` dans `task check` / `task doc:check` (budget lignes racine `≤ 180 L`, `0` tâche publique non documentée, `0` nouveau bloc multiligne non justifié).
