# Comment connecter GitHub Actions (CI/CD automatique o2switch)

Ce guide explique comment configurer le dépôt GitHub distant et activer le pipeline [.github/workflows/ci.yml](../../.github/workflows/ci.yml) pour exécuter automatiquement la QA, la sécurité, VitePress et le déploiement atomique sur o2switch.

## 1. Architecture du workflow (`.github/workflows/ci.yml`)

Toolchain mutualisé via `.github/actions/setup-toolchain` : binaires épinglés `Task` `3.54.0` + `gitleaks` `8.30.1` mis en cache (`~/.local/ci-bin`), cache `npm` et cache VitePress.

1. **`qa-and-security`** *(t=0)* :
   - Exécute `task check` (`gitleaks`, `sanitize_docs`, syntaxe `node --check` parallèle, CDN), `task qa` (Prettier, ESLint/SonarJS, complexité cognitive `<= 15`, `npm audit`/OSV, tests unitaires `>= 80 %` en parallèle), **`task test:world:invariants`** + **`task test:gameplay:feasibility`** (preuve de battabilité joueur humain `220 ms` sur 3 boss × 3 tiers + 3 corridors), `task st4d:extract`, puis `DOCS_BASE=/iron-bastion/docs/ task doc:check`.
   - Publie l'artifact `docs-dist` (`docs/.vitepress/dist`) consommé sans rebuild par `e2e-docs` et `deploy-o2switch`.
2. **`e2e-desktop` (`matrix.shard: 1/3, 2/3, 3/3`) & `e2e-touch`** *(en parallèle dès t=0)* :
   - Exécutent `E2E_SHARD=<shard> task test:e2e` (3 shards WebGL sans contention SwiftShader) et `task test:e2e:touch` dans Chrome headless.
3. **`e2e-docs`** *(`needs: qa-and-security`)* :
   - Télécharge l'artifact `docs-dist` et exécute `task test:e2e:docs` (`dev` + `preview` en parallèle).
4. **`deploy-o2switch`** *(`needs: [qa-and-security, e2e-desktop, e2e-touch, e2e-docs]`, `runs-on: [self-hosted, o2switch-deploy]`, branche `main` uniquement)* :
   - Exécuté sur un hôte dont l'IP est autorisée dans cPanel (`o2switch-ssh-whitelist`), sur `push` vert sur `main` ou manuellement via `workflow_dispatch` (`deploy_o2switch: true`), sans réinstaller `npm ci` (`with-npm-ci: false`) et en réutilisant l'artifact `docs-dist` (`PREBUILT_DOCS=1`, avec re-scan `gitleaks` + `sanitize_docs`).
   - Monte une configuration SSH isolée dans `${RUNNER_TEMP}/o2switch-ssh` (`O2SWITCH_SSH_CONFIG`, nettoyée en `always()`, sans toucher à `~/.ssh`) et invoque `task o2switch:deploy` (release atomique + symlink + contrôle HTTP `200`).

## 2. Préparation avant le premier `git push`

- Si le dépôt GitHub est **public** : les anciens commits contiennent encore des occurrences d'IP LAN sur l'historique avant D2. Il est recommandé de créer d'abord un dépôt **privé** ou de purger l'historique (`git filter-repo`) avant publication publique.
- Vérifier localement la chaîne complète :

```sh
task check
task qa
task verify
```

## 3. Secrets GitHub Actions requis pour la CD auto

Dans **Settings → Secrets and variables → Actions → Repository secrets** :

| Secret | Description |
| :--- | :--- |
| `O2SWITCH_SSH_KEY` | Clé privée SSH dédiée au déploiement CI (sans mot de passe) |
| `O2SWITCH_HOST` | Nom d'hôte SSH du serveur o2switch |
| `O2SWITCH_USER` | Compte utilisateur cPanel SSH |
| `O2SWITCH_KNOWN_HOSTS` | Empreinte publique du serveur (`ssh-keyscan <host>`) |
| `O2SWITCH_REMOTE_PUBLIC_HTML` | *(Optionnel)* Chemin cible (défaut `public_html/iron-bastion`) |
| `O2SWITCH_URL` | *(Optionnel)* URL publique pour le smoke check HTTP `200` |

## 4. Runner `self-hosted` pour `deploy-o2switch` (contournement whitelist SSH o2switch)

Chez o2switch, le port `22` est bloqué par défaut (`o2switch-ssh-whitelist`, max 5 IP fixes/DynDNS). Exécuter uniquement `deploy-o2switch` sur un runner `self-hosted` (poste de travail ou Raspberry Pi Always-On whitelisté) conserve la clé dédiée, les 6 jobs cloud et le déploiement atomique :

```sh
mkdir -p "$HOME/actions-runner/iron-bastion" && cd "$HOME/actions-runner/iron-bastion"
# Télécharger actions/runner (linux-x64 sur PC ou linux-arm64 sur Raspberry Pi) puis :
TOKEN="$(gh api -X POST repos/<org>/<repo>/actions/runners/registration-token --jq '.token')"
./config.sh --url "https://github.com/<org>/<repo>" --token "$TOKEN" \
  --name "$(hostname)-o2switch-deploy" --labels "o2switch-deploy" --work "_work" --unattended
sudo ./svc.sh install && sudo ./svc.sh start   # Sur Raspberry Pi / serveur Always-On (ou ./run.sh en test)
```

## 5. Versioning SemVer, `version.json` & Releases {#versioning-releases}

Iron Bastion fonctionne en **ESM natif sans bundler** : la traçabilité runtime repose sur un manifeste **`version.json` hybride** (jamais commité dans Git, `Cache-Control: no-store`) :

- **Local (`task play` / `task serve`)** : `scripts/serve.sh` génère `GET /version.json` à la volée en mémoire depuis `package.json` + Git (`commitShort`, `commitDate`, `branch`, `dirty`) sans salir `git status`.
- **Docker télémétrie (`task telemetry:serve`)** : `version.json` éphémère monté en lecture seule dans `/run/ib-version/version.json` et exposé sur `/version.json` via une directive Apache `Alias` (le dépôt reste monté `:ro` dans `/var/www/html`).
- **Production o2switch (`task o2switch:deploy`)** : `scripts/deploy_o2switch.sh` injecte un `version.json` immuable dans `releases/<TS>/version.json` (`releaseId`, `deployedAt`, `commitSha`, `commitDate`). Un `task o2switch:rollback` restaure automatiquement le `version.json` de la release précédente.
- **Surfaces exposées** : badge discret `#start-screen` / `#splash-screen`, section `Build Info` dans `F2` Profiler, footer + bouton copie dans `F3` Settings, `bgm.html`, navbar VitePress, `window.__IRON_BASTION__.getVersionInfo()`, `console.info`, télémétrie SQLite (`app_version`, `git_sha`, `release_id`) et CLI `task version` / `task version:prod`.

Pour préparer une nouvelle release SemVer :

```sh
task release:preview                 # Simule le bump auto + aperçu CHANGELOG.md
task release:bump TYPE=minor         # Met à jour package.json + CHANGELOG.md (0 auto-commit)
```
