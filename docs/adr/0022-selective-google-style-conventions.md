# ADR-0022 · Adoption Sélective des Google Style Guides (Docstrings, JSDoc, Docs, Shell)

- **Statut** : Accepté
- **Date** : 2026-12-23
- **Issue** : `#210`
- **Portée** : `ruff.toml`, `tools/Cargo.toml`, `jsconfig.json`, `eslint.config.mjs`, `.pre-commit-config.yaml`, `scripts/*.py`, `src/**/*.js`, conventions de contribution Markdown & Shell

---

## 1. Contexte & Constat Empirique

L'évaluation de [google.github.io/styleguide](https://google.github.io/styleguide/) sur **Iron Bastion** montre que le dépôt dispose déjà d'un outillage strict de formatage et d'analyse statique :

| Langage              | Volume dépôt               | Outillage déjà actif                                                                                                                                                                                                        | Google Guide dispo           | Constat                                                                              |
| :------------------- | :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- | :----------------------------------------------------------------------------------- |
| **JS / MJS**         | 608 fichiers / ~268,8k LOC | `eslint.config.mjs` (SonarJS, DAG, `cognitive <= 15`, `eslint-plugin-jsdoc`), `.prettierrc.json` (`printWidth: 115`, `singleQuote: true`, `trailingComma: es5`), `jsconfig.json` (`checkJs: true`, `244/245` `src/**/*.js`) | `jsguide` (héritage Closure) | **Conflit frontal** (`80 col` vs `115`, `goog.module` hors-sujet en ESM)             |
| **TS**               | 12 fichiers / 303 LOC      | Aucun (`vendor/webawesome` uniquement)                                                                                                                                                                                      | `tsguide`                    | **N/A** (0 code TS first-party)                                                      |
| **Markdown / Docs**  | ~179 fichiers / ~17,5k LOC | `task doc:check` (privacy + VitePress strict + `gitleaks`)                                                                                                                                                                  | `docguide`                   | **Fort fit** (concision, orienté lecteur, doc à côté du code)                        |
| **CSS / HTML / Vue** | 55 fichiers / ~28,9k LOC   | Prettier (`scripts/format.sh`)                                                                                                                                                                                              | `htmlcssguide`               | **Moyen** (conflit `80 col` vs Prettier)                                             |
| **Rust**             | 23 fichiers / ~10,8k LOC   | `cargo fmt` + `clippy -D warnings` (`task qa:rust`)                                                                                                                                                                         | Non standardisé              | **Inutile** (`rustfmt`/`clippy` font foi)                                            |
| **Python**           | 10 fichiers / ~3,9k LOC    | `ruff.toml` (`py39`, `line-length = 110`, McCabe `<= 15`)                                                                                                                                                                   | `pyguide`                    | **Fort fit docstrings** (`ruff` intègre `pydocstyle = "google"`)                     |
| **PHP**              | 16 fichiers / ~3,0k LOC    | `declare(strict_types=1);` (pas de `phpcs`/`phpstan`)                                                                                                                                                                       | Aucun guide PHP              | **N/A** (standard écosystème = PSR-12 / PHPStan)                                     |
| **Shell (Bash)**     | 20 fichiers / ~1,2k LOC    | `shellcheck -x -P SCRIPTDIR` (`scripts/security_shell.sh`)                                                                                                                                                                  | `shellguide`                 | **Bon fit partiel** (`local`, `main`, seuil ~100 LOC ; garder `#!/usr/bin/env bash`) |

Le déficit mesuré porte sur la **documentation des contrats**, pas sur le formatage :

- `src/` (avant PR `#218`) : **1 463 exports** (239 fichiers) pour **138 lignes** `@param` / `@returns` / `@return` / `@type` / `@typedef` (`112` fichiers opt-in `@ts-check`). Après PR `#218` (`9b3e322`) : **100 % des exports documentés** (`+6 123` tags JSDoc) et **`244/245` fichiers** sous contrôle TypeScript (seule exception : `src/audio/SoundEngine.js`, `#219`).
- `scripts/*.py` : `ruff check --select D` (`convention="google"`) relevait **69 alertes** (`62` `D103` + `7` structurelles `D205` / `D212` / `D415`).
- `scripts/*.sh` : **3 scripts** dépassent 100 LOC (`deploy_o2switch.sh` 305, `test_unit.sh` 105, `telemetry_o2switch.sh` 104).

---

## 2. Options Évaluées & Arbitrage (Tradeoffs)

| Option                                                                             | Ce qu'on achète (Gains)                                                                                               | Prix payé (Coûts & Limites)                                                                                                                                        |  Verdict   |
| :--------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------: |
| **A. Adoption intégrale** (`80 col`, `jsguide`, `htmlcssguide`, `pyguide` complet) | Norme externe unique                                                                                                  | Churn massif (~269k LOC JS/MJS), conflit direct avec Prettier `115` / Ruff `110`, règles Closure caduques en ESM, friction `iso-code-compaction`, `0` gain runtime |   Rejeté   |
| **B. Adoption sélective (doc & contrats)**                                         | Garde-fou CI Python `pydocstyle = "google"`, conventions JSDoc/docguide/shellguide sans reformatage, `0` churn global | Backlog initial borné (`62` `D103` suivis en `#210`) ; mix assumé Google + standards écosystème                                                                    | **Retenu** |
| **C. Statu quo**                                                                   | `0` effort                                                                                                            | Aucun garde-fou CI sur docstrings Python ; hétérogénéité persistante des contrats JSDoc                                                                            | Non retenu |

---

## 3. Charte Retenue par Langage

### Python (`scripts/`) — Appliqué en CI

- **Règle active** : `[lint.pydocstyle] convention = "google"` + sélection `"D"` dans `ruff.toml`, en conservant `line-length = 110` et `target-version = "py39"`.
- **Format** : triple guillemets doubles `"""`, ligne de résumé impérative/concise dès la première ligne terminée par un point, ligne vide avant le corps détaillé, sections `Args:`, `Returns:`, `Raises:` si non trivial.
- **Déploiement** : l'ensemble des règles Google `pydocstyle` (structurelles + `D103`) est actif et vérifié en CI sur les 10 scripts Python (`0` erreur après revue fonction par fonction).

### JavaScript / MJS (`src/`, `scripts/`, `tests/`) — Verrouillé en local & CI

- **Rejeté** : `80 col`, règles Closure (`goog.module`/`goog.require`), remplacement de Prettier ou d'ESLint/SonarJS.
- **Retenu** :
  - `jsconfig.json` : **`"checkJs": true`** sur `src/**/*.js` (seule exception explicite : `// @ts-nocheck` en tête de `src/audio/SoundEngine.js`, suivi dans `#219`).
  - `eslint.config.mjs` : **`eslint-plugin-jsdoc`** (`mode: 'typescript'`, `--max-warnings=0`) sur `src/**/*.js` avec `jsdoc/require-jsdoc` (`publicOnly: { ancestorsOnly: true }`), `jsdoc/check-param-names`, `jsdoc/check-tag-names` et `jsdoc/require-returns-check`.
  - `.pre-commit-config.yaml` : hooks scopés `python-lint` (`task lint:python` sur `^scripts/.*\.py$|^ruff\.toml$`) et `typecheck` (`task typecheck` sur `^src/.*\.js$|^jsconfig\.json$`).

### Markdown / Documentation (`docs/`, `README.md`) — Principes `docguide` + Diátaxis

- Phrases courtes, orientées lecteur, une idée par paragraphe, pas de duplication code↔doc.
- La structure Diátaxis et `task doc:check` (privacy + VitePress strict + `gitleaks`) restent la référence.

### Shell (`scripts/*.sh`) — Sous-ensemble `shellguide`

- **Retenu** sur les nouveaux scripts : variables `local`, point d'entrée `main`, quoting strict (`shellcheck` actif), évaluation d'un portage Python/Rust au-delà de ~100 LOC.
- **Rejeté** : remplacement de `#!/usr/bin/env bash` par `#!/bin/bash` (on garde `env` pour portabilité).

### Rust (`tools/`) & PHP (`api/`) — Hors Google

- **Rust** : `missing_docs = "deny"` (`tools/Cargo.toml`) + `cargo fmt` + `clippy -D warnings` (`task qa:rust`, PR `#211`).
- **PHP** : `declare(strict_types=1);` actif ; référence écosystème **PSR-12 / PHPStan** si un outillage PHP est ajouté ultérieurement.

---

## 4. Résultats A/B (Python `ruff` — Revue Complète `#210`)

| Métrique (`scripts/*.py`)                               | Direction |     Avant (`main`)     |           Après (`wt-styleguide-210`)            |   Delta   |       Verdict       |
| :------------------------------------------------------ | :-------: | :--------------------: | :----------------------------------------------: | :-------: | :-----------------: |
| Erreurs structurelles `D205` / `D212` / `D415` (Google) |     ↓     |          `7`           |                     **`0`**                      | **`-7`**  | **Progression (+)** |
| `D103` (`undocumented-public-function`, revue humaine)  |     ↓     |          `62`          |                     **`0`**                      | **`-62`** | **Progression (+)** |
| Total alertes Google `pydocstyle` (`ruff --select D`)   |     ↓     |          `69`          |                     **`0`**                      | **`-69`** | **Progression (+)** |
| Règles `D` actives en CI (`task lint:python`)           |     ↑     |          `0`           | **100 % (`convention="google"`, `D103` inclus)** | **Actif** | **Progression (+)** |
| Bug de doc repéré en revue (`pack_bgm_soundbank.py`)    |     ↓     | `1` (`27-zone` périmé) |               **`0`** (`28-zone`)                | **`-1`**  | **Progression (+)** |
| Churn hors scope (JS/CSS/Rust/PHP)                      |     ↓     |          `0`           |                       `0`                        |    `0`    |   **Neutre (=)**    |

---

## 5. Suivi

- **Phase 3** (terminée via PR `#218` + verrou `checkJs` / `eslint-plugin-jsdoc`) : `244/245` fichiers `src/**/*.js` sous `tsc`, `100 %` des exports documentés, garde CI & pre-commit actifs.
- **Phase 4** (opportuniste) : appliquer le sous-ensemble `shellguide` aux nouveaux scripts Bash ; réévaluer le découpage de `scripts/deploy_o2switch.sh` (305 LOC) seulement lors d'une évolution dédiée.
- **Follow-ups** : `#212` (Rust), `#217`/`#219`/`#223`/`#224` (audits Vagues 1–4, dont `SoundEngine.js` en `#219`), `#235` (notes mineures revue GLM PR `#218`).
