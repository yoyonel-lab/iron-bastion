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
4. **CD atomique o2switch (`iron-bastion-deploy.timer` sur Raspberry Pi 4)** :
   - Sur `main`, une fois les 16 jobs cloud GitHub Actions verts, le timer `systemd --user` du Raspberry Pi 4 whitelisté (`0 Mo` RAM au repos, zéro Docker/.NET, tick 60 s) détecte le nouveau SHA vert via `gh api`, récupère l'artifact `docs-dist` déjà audité, génère `version.json`, synchronise atomiquement par `rsync` + bascule symlink sur o2switch, vérifie les 12 codes HTTP (`200`/`403`/`405` incl. `assets/gi/sectors.gi.bin`) et publie un commit status GitHub `o2switch-deploy (RPi4)`.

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

## 4. Poller CD zéro-RAM sur Raspberry Pi 4 (contournement whitelist SSH o2switch)

Chez o2switch, le port `22` est bloqué par défaut (`o2switch-ssh-whitelist`, max 5 IP fixes/DynDNS). Plutôt qu'un runner GitHub Actions .NET résident (~500 Mo disque / 126–450 Mo RAM), un timer `systemd --user` (`iron-bastion-deploy.timer`, `60 s`, **`0 Mo` RAM entre deux ticks**) sur le Raspberry Pi 4 whitelisté consomme les runs `main` verts et déploie atomiquement en `~15 s` via `gh` + `rsync` + `ssh o2switch`, puis publie le statut de commit `o2switch-deploy (RPi4)` sur GitHub :

```sh
# Inspection & déclenchement manuel sur le Raspberry Pi 4 :
systemctl --user status iron-bastion-deploy.timer
journalctl --user -u iron-bastion-deploy.service -n 30 --no-pager
systemctl --user start iron-bastion-deploy.service   # Force un tick immédiat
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
