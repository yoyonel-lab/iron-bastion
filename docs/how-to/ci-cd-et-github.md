# Comment connecter GitHub Actions (CI/CD automatique o2switch)

Ce guide explique comment configurer le dépôt GitHub distant et activer le pipeline [.github/workflows/ci.yml](../../.github/workflows/ci.yml) pour exécuter automatiquement la QA, la sécurité, VitePress et le déploiement atomique sur o2switch.

## 1. Architecture du workflow (`.github/workflows/ci.yml` — 22 jobs cloud)

Toolchain mutualisé via `.github/actions/setup-toolchain` : actions GitHub Node 24 épinglées par commit SHA immuable (`persist-credentials: false`, audité par `zizmor`), binaires épinglés `Task` `3.54.0` + `gitleaks` `8.30.1` vérifiés par SHA256 et mis en cache (`~/.local/ci-bin`, `x64`/`arm64`), Node `24`, cache `npm` et cache VitePress.

1. **`qa-static`** _(t=0)_ : `task check` (`gitleaks`, `sanitize_docs`, `check_docker_nonroot`, **`check_blind_sleeps`** verrou strict `0`, **`[taskfile:parity]`** via `scripts/audit_taskfile.mjs --check`, `node --check`, `py_compile`, CDN), `task format:check`, `task lint`, **`task lint:python`** (`ruff 0.17.6` lint + format + `C90 <= 15`), `task cognitive` (`<= 15`), **`task security:shell`** (ShellCheck), `task cve`, `task test:world:invariants`, **`task audit:visibility:check`** (verrou PVS BVH 6/6 régimes `0 DEAD`), `task test:gameplay:feasibility`, `task replay:check` (parité headless), parité `docs/data/st4d.constants.json` et les 4 verrous d'assets pré-bakés : **`task gi:bake:check`** (`assets/gi/sectors.gi.bin`), **`task ao:bake:check`** (atlas R8 + `assets/ao/uv2.bin`), **`task tex:bake:check`** (`assets/textures/proc/*.ibtx` + `manifest.json`) et **`task bake:water-shadows:check`** (`assets/shadows/`). _Note outillage_ : `cwebp` n'est requis qu'en **local** pour régénérer les packs via `task tex:bake` ; il n'est **pas** requis en CI pour `task tex:bake:check` (vérification SHA-256 disque, intégrité `IBTX` et parité `rawSha256` source).
2. **`qa-security`** _(t=0, parallèle sans `npm ci`, cache `~/.cache/iron-bastion-security`)_ : **`task security:ci`** (`zizmor`), **`task security:sast`** (`Opengrep` JS+PHP), **`task security:osv`** (`osv-scanner` 422 packages) et **`task security:taint:php`** (`Psalm --taint-analysis` PHP 8.3) — masqué sous le chemin critique `qa-unit`.
3. **`qa-unit`** _(t=0)_ : `task test:unit` (inclut le fuzzing property-based `fast-check` dans `tests/security_fuzz.test.mjs`) avec verrou de couverture `c8 >= 80 %` par fichier (lignes, branches, fonctions).
4. **`build-docs`** _(t=0)_ : `DOCS_BASE=/iron-bastion/docs/ task doc:check` (privacy, `gitleaks` + build VitePress + scan `dist`), `task build:prod` (bundle Rolldown minifié/tree-shaké + split `vendor-three` + CSS minifié + bundle dashboard Web Awesome + pré-compression statique `.br`/`.gz` dans `dist/`), et publication des artifacts **`docs-dist`** et **`game-dist`** (`retention-days: 14`), consommés sans rebuild par `e2e-docs` et par le poller CD du Raspberry Pi 4.
5. **`e2e-desktop` (`7` shards : `1/7` à `7/7`), `e2e-touch`, `e2e-controls` & `e2e-s4-glsl`** _(t=0)_ : `task test:e2e` shardé par secteur/boss/transitions, `task test:e2e:touch` (multi-touch paysage/portrait/photo), `task test:e2e:controls` (parité ISO DualShock 4 / Xbox / AZERTY / souris / coexistence BT Android) et `task test:e2e:s4-glsl` (compilation et link des shaders WebGL2 S4) dans Chrome headless.
6. **`replay-webgl-parity` (`4` shards : `sector1`, `sector2`, `sector3`, `campaign`)** _(t=0)_ : `task replay:verify -- --only <target>` verrouillant la parité bit-à-bit Headless ↔ WebGL2.
7. **`qa-telemetry`** _(t=0)_ : `task build:prod` + `task test:e2e:telemetry` (Docker `php:8.3-apache` **100 % non-root** `--user uid:gid --cap-drop=ALL --security-opt=no-new-privileges`, `Listen 8080`, `.htaccess` HTTPS/isolation + CSP jeu stricte sans `unsafe-inline` (`script-src 'self'` pur en `dist/`, préchargement externalisé dans `src/app/bootPrefetch.js`) + lint PHP + sécurité auth/sessions révocables/CSRF/rate-limit/writeKey + migrations SQLite `v1→v8`/`v4→v8`/rollback + Chrome E2E jeu & dashboard 0 erreur CSP) + **`task test:e2e:replays`** (API replays + assertion `stat(replaysDir).uid === host uid`) + **`task security:fuzz:http`** (`ffuf` + `SecLists`) + **`task security:api:audit`** (14 contrôles défensifs HTTP/headers/CSP/SQLite).
8. **`e2e-docs`** _(`needs: build-docs`)_ : télécharge `docs-dist` et exécute `DOCS_BASE=/iron-bastion/docs/ task test:e2e:docs` (`dev` + `preview` en parallèle sur 22 routes).
9. **`qa-ui-detect`** _(`needs: build-docs`, non-bloquant, `< +20 s`, `0 s` sur le chemin critique)_ : télécharge `docs-dist`, met en cache le binaire Rust `impeccable` `0.1.57` vérifié SHA-256 (`~/.impeccable/bin/0.1.57`), puis exécute `task ui:detect -- --fail-on none --format github --sarif-out /tmp/iron-bastion-ui-detect.sarif --json-out /tmp/iron-bastion-ui-detect.json --summary-file "${GITHUB_STEP_SUMMARY}" --concurrency 2` (scan live URL + contrôle `--report-unused-ignores`). Publie l'artifact `ui-detect-sarif` (`retention-days: 14`).
10. **CD atomique o2switch (`iron-bastion-deploy.timer` sur Raspberry Pi 4)** :
    - Sur `main`, dès que les 22 jobs cloud passent au vert, le timer `systemd --user` du Raspberry Pi 4 whitelisté (**`0 Mo` RAM au repos**, zéro Docker/.NET/Node, tick `60 s`) détecte le nouveau SHA via `gh api`, récupère les artifacts `docs-dist` et `game-dist` déjà audités, génère `version.json`, synchronise par `rsync` dans **`~/iron-bastion-releases/<TS>`** (hors `public_html/`), exécute `php api/migrate.php up`, bascule atomiquement le symlink `public_html/iron-bastion -> ../iron-bastion-releases/<TS>`, recycle les workers LiteSpeed (`pkill -TERM -u "$USER" lsphp`), vérifie les 18 codes HTTP (`200`/`401`/`403`/`405` incl. bundles hashés, replays, dashboard et assets Web Awesome) avec rollback automatique du symlink en cas d'échec, purge l'ancien dossier webroot `.releases` s'il existe (`404`/`403` vérifié), puis publie le commit status GitHub **`o2switch-deploy (RPi4)`**.

## 2. Préparation avant un `git push`

- Vérifier localement la chaîne complète :

```sh
task check
task qa:fast                    # Boucle dev rapide (SKIP_SLOW_TESTS=1 ; couverture >= 80 % vérifiée dans test:unit/verify/CI)
task security:all               # Suite sécurité locale complète (8 outils, ~30 s)
task test:e2e:telemetry:prod    # Parité production dist/ + sécurité PHP/SQLite/Chrome
task verify                     # Auto Vulkan + TEST_CONCURRENCY=4 + E2E_JOBS=2 en local (SwiftShader séquentiel si CI=true)
task verify:cool                # Mode silence/basse chauffe laptop (E2E_GPU=vulkan TEST_CONCURRENCY=2 E2E_JOBS=1)
task verify:ci                  # Parité CI stricte en local (CI=true E2E_GPU=swiftshader E2E_JOBS=1)
# Post-MEP o2switch (lecture seule TLS/HSTS) :
task security:prod:tls
```

Variables d'environnement supportées par `scripts/lib/cdp.mjs`, `scripts/test_unit.sh` et `scripts/run_verify.mjs` :

| Variable           |                      Défaut local (Linux + GPU Vulkan)                      | Défaut CI (`CI=true`) | Rôle                                                                                                   |
| :----------------- | :-------------------------------------------------------------------------: | :-------------------: | :----------------------------------------------------------------------------------------------------- |
| `E2E_GPU`          | `vulkan` _(auto si `/dev/dri/renderD*` + ICD matériel hors `lvp_icd.json`)_ |     `swiftshader`     | Backend WebGL2 Chromium (`vulkan` \| `swiftshader`).                                                   |
| `TEST_CONCURRENCY` |            `clamp(floor(nproc/2), 2, 4)` _(ex. `4` sur 8 cœurs)_            |      Défaut Node      | Borne les workers `node --test` pour limiter chauffe/ventilos.                                         |
| `E2E_JOBS`         |                       `2` _(si `vulkan`, sinon `1`)_                        |          `1`          | Parallélisme des 4 suites E2E (`OUT_DIR` isolés `/tmp/iron-bastion-e2e/{verify,touch,controls,docs}`). |

> [!IMPORTANT] Verrou CI Anti-Blind-Sleeps (strict `0`)
> `task check` / `task check:fast` exécutent [`scripts/check_blind_sleeps.mjs`](../../scripts/check_blind_sleeps.mjs) en mode **strict `0`** (aucun fichier ratchet autorisé). Tout `sleep` / `usleep` / `time.sleep` / `thread::sleep` / `new Promise(...setTimeout...)` / `timers/promises` sans annotation lexicale `sleep-allow: <bench-window|anti-bruteforce|blender-job-poll|frame-yield>` bloque la CI. Privilégier les primitives événementielles canoniques (`scripts/lib/cdp.mjs`, `adb_cdp.mjs`, `obs_env.mjs`, `docker_apache.mjs`, `tests/helpers/asyncWait.mjs`) détaillées dans [Matrice des couches & verrous CI](../reference/matrice-couches-et-apis.md).

> [!IMPORTANT] Verrou CI Anti-Dérive Taskfile (`[taskfile:parity]`)
> `task check`, `task check:fast` et `task audit:taskfile` exécutent [`scripts/audit_taskfile.mjs`](../../scripts/audit_taskfile.mjs) `--check` contre la façade [Taskfile.yml](../../Taskfile.yml) et ses **9 modules** `taskfiles/*.yml` (`dev`, `qa`, `graphics`, `replays`, `perf`, `probes`, `blender`, `ops`, `docs` — `includes:` avec `dir: .` + `flatten: true`). Le garde bloque la CI en cas de dépassement du budget racine (`≤ 180 L`), de la surface publique (`≤ 65`), de la longueur d'un `desc:` (`≤ 110`), de bloc shell multiligne (`0`), d'appel shell récursif `task ...` (`0`), de divergence parse ↔ runtime ou de désynchronisation documentaire avec [commandes-taskfile.md](../reference/commandes-taskfile.md) (`0` tâche manquante, `0` fantôme).

## 3. Prérequis CD sur le Raspberry Pi 4 (0 secret GitHub Actions requis)

Le workflow `.github/workflows/ci.yml` étant 100 % cloud (`22` jobs) et le déploiement piloté en _pull_ depuis le Raspberry Pi 4 whitelisté (`o2switch-ssh-whitelist`), **aucun secret SSH GitHub Actions n'est requis** :

| Prérequis RPi4                                | Rôle                                                                                                                       |
| :-------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| `gh auth login` _(scopes `repo`, `workflow`)_ | Lecture des runs `main` verts, téléchargement artifact `docs-dist`, publication du commit status `o2switch-deploy (RPi4)`. |
| `~/.ssh/config` (`Host o2switch`)             | Clé SSH dédiée o2switch (accès non-interactif `BatchMode=yes`, IP box whitelistée dans cPanel).                            |
| `python3`, `git`, `rsync`, `ssh`, `gh`        | Dépendances système standard (zéro Node, zéro Docker, zéro .NET).                                                          |
| `loginctl enable-linger $USER`                | Maintien du timer `systemd --user` actif après reboot sans session SSH ouverte.                                            |

## 4. Installation & exploitation du poller CD zéro-RAM (`scripts/rpi4_deploy_poller.py`)

Plutôt qu'un runner GitHub Actions .NET résident (`~650 Mo` disque / `178–448 MiB` RAM / `3m05s` par deploy), le poller versionné `scripts/rpi4_deploy_poller.py` (contrat CI `ruff.toml` verrouillé sur `target-version = "py39"` pour rester compatible avec le Python `3.9` système Debian du RPi4) tourne en _oneshot_ `systemd --user` toutes les `60 s` (**`0 Mo` RAM entre ticks**, **`1.0 s`** en veille, **`~14 s` / `7.4 s` CPU** en déploiement warm). Il pousse un heartbeat JSON (`iron-bastion-data/cd_status.json`, hors webroot, `chmod 600`) vers o2switch toutes les `10 min` (`IB_CD_HEARTBEAT_INTERVAL_SEC=600`) et immédiatement sur chaque déploiement ou erreur (avec `logTail` tronqué + métriques CPU/Temp/RAM/Disk + historique des 20 derniers runs), affiché en privé dans l'onglet **`CD / RPi4`** et le badge permanent du header de `api/dashboard.php` (`OK` `< 20 min`, `STALE` `20–35 min`, `DOWN` `> 35 min`, `ERROR`). Pour mettre à jour le poller depuis le poste dev sans risque de régression syntaxique, utiliser **`task rpi4:sync-poller`** (exécute `python3 -m py_compile` sur le RPi4 avant remplacement atomique) :

```sh
# 1. Copier le script versionné sur le Raspberry Pi 4 :
mkdir -p "$HOME/iron-bastion-cd" "$HOME/.local/state/iron-bastion-cd" "$HOME/.config/systemd/user"
cp scripts/rpi4_deploy_poller.py "$HOME/iron-bastion-cd/deploy_poller.py"
chmod +x "$HOME/iron-bastion-cd/deploy_poller.py"

# 2. Créer les unités systemd --user (%h = $HOME) :
cat > "$HOME/.config/systemd/user/iron-bastion-deploy.service" <<'EOF'
[Unit]
Description=Iron Bastion zero-RAM atomic o2switch CD poller
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 %h/iron-bastion-cd/deploy_poller.py
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
EOF

cat > "$HOME/.config/systemd/user/iron-bastion-deploy.timer" <<'EOF'
[Unit]
Description=Poll GitHub Actions main green runs every 60s for Iron Bastion o2switch deploy

[Timer]
OnBootSec=30s
OnUnitActiveSec=60s
AccuracySec=5s
Persistent=true

[Install]
WantedBy=timers.target
EOF

# 3. Activer le timer persistant :
sudo loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now iron-bastion-deploy.timer

# Exploitation courante sur le Raspberry Pi 4 :
systemctl --user list-timers iron-bastion-deploy.timer --no-pager
journalctl --user -u iron-bastion-deploy.service -n 30 --no-pager
systemctl --user start iron-bastion-deploy.service   # Force un tick immédiat
python3 "$HOME/iron-bastion-cd/deploy_poller.py" --force  # Re-déploie le dernier SHA vert
```

## 5. Versioning SemVer, `version.json` & Releases {#versioning-releases}

Iron Bastion fonctionne en **ESM natif sans bundler en développement local** (`task play`) et déploie un **bundle production Rolldown (`dist/`) pré-compressé `.br`/`.gz`** sur o2switch (`task build:prod`, voir [ADR-0008](../adr/0008-prod-bundle-rolldown-immutable-cache-o2switch.md)). La traçabilité runtime repose sur un manifeste **`version.json` hybride** (jamais commité dans Git, `Cache-Control: no-store`) :

- **Local (`task play` / `task serve`)** : `scripts/serve.sh` génère `GET /version.json` à la volée en mémoire depuis `package.json` + Git (`commitShort`, `commitDate`, `branch`, `dirty`) sans salir `git status`.
- **Docker télémétrie (`task telemetry:serve`)** : conteneur `php:8.3-apache` lancé 100 % **non-root** via `scripts/lib/docker_apache.mjs` (`--user uid:gid`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `HOME=/tmp`, `Listen 8080`, `PORT >= 1024` requis sous Linux `--network host`, `apache2-foreground -C LoadModule` sans `a2enmod`). `version.json` éphémère monté en `:ro` dans `/run/ib-version/version.json` et exposé sur `/version.json` via Apache `Alias` ; dépôt monté `:ro` dans `/var/www/html` ; `.telemetry/` et `.telemetry/replays/` créés strictement sous `uid:gid` hôte (`0` fichier `root:root`). Verrouillé en CI par `scripts/check_docker_nonroot.mjs` (`task check`).
- **Production o2switch (`task o2switch:deploy`)** : `scripts/deploy_o2switch.sh` résout la release active précédente (`readlink -f`) pour effectuer une synchronisation incrémentale **`rsync --link-dest`** (hardlinks sur fichiers inchangés de `dist/` et `docs/`, économisant bande passante et espace disque tout en gardant un rollback indépendant), injecte un `version.json` immuable dans `releases/<TS>/version.json` (`releaseId`, `deployedAt`, `commitSha`, `commitDate`). Un `task o2switch:rollback` restaure automatiquement le `version.json` de la release précédente.
- **Surfaces exposées** : badge discret `#start-screen` / `#splash-screen`, section `Build Info` dans `F2` Profiler, footer + bouton copie dans `F3` Settings, `bgm.html`, navbar VitePress, `window.__IRON_BASTION__.getVersionInfo()`, `console.info`, télémétrie SQLite (`app_version`, `git_sha`, `release_id`) et CLI `task version` / `task version:prod`.

### Politique de montée de version (SemVer 2.0.0)

| Type        |     Transition      | Quand l'appliquer                                                                                                                                                  | Commits associés                       |
| :---------- | :-----------------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------- |
| **`patch`** | `0.X.Y → 0.X.(Y+1)` | Correctifs bugs/sécu, durcissement CI/déploiement, optimisations perf internes sans nouvelle fonctionnalité ni changement de contrat                               | `fix:`, `perf:`, `ci:`, `docs:`        |
| **`minor`** | `0.X.Y → 0.(X+1).0` | Nouvelle capacité utilisateur/UI/API, migration SQLite, montée de stack runtime (ex. PHP 8.1 → 8.3), ou changement cassant de format/contrat tant que `MAJOR == 0` | `feat:`, `BREAKING CHANGE:` sous `0.x` |
| **`major`** |  `0.X.Y → 1.0.0+`   | Jalon stable `1.0.0`, puis tout changement cassant du format binaire `IBR2` ou des contrats API publics                                                            | `BREAKING CHANGE:` dès `MAJOR >= 1`    |

Pour préparer et publier une nouvelle release SemVer :

```sh
task release:preview                 # Simule le bump auto + aperçu CHANGELOG.md
task release:bump TYPE=minor         # Met à jour package.json + CHANGELOG.md (0 auto-commit)
# Après validation humaine :
git commit -m "chore(release): vX.Y.Z"
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push --follow-tags               # Aligne version.json (gitDescribe) et les futures plages release:preview
```

## 6. Portail documentaire GitHub Pages (`.github/workflows/docs-pages.yml`)

En complément du miroir o2switch (`/iron-bastion/docs/`), le workflow [.github/workflows/docs-pages.yml](../../.github/workflows/docs-pages.yml) publie automatiquement le portail **VitePress** (Labo 3D Three.js, Dashboard Benchmarks `IBBH`, MathJax SVG, Mermaid) sur **GitHub Pages** (`https://yoyonel-lab.github.io/iron-bastion/`) à chaque push sur `main` ou via `workflow_dispatch` :

- **Zéro secret requis** : authentification OIDC native (`permissions: pages: write, id-token: write`), actions épinglées par SHA immuable (`configure-pages`, `upload-pages-artifact`, `deploy-pages`).
- **Base path dynamique** : la sortie `steps.pages.outputs.base_path` de `actions/configure-pages` alimente `DOCS_BASE` (`/iron-bastion/` par défaut ou `/` sur domaine custom) lors de `task doc:check` (privacy + `gitleaks` + build VitePress + audit `dist/`), puis crée `.nojekyll`.
- **Activation initiale (1 fois)** : dans GitHub `Settings → Pages → Build and deployment → Source`, sélectionner **`GitHub Actions`** (ou `gh api -X POST repos/yoyonel-lab/iron-bastion/pages -f build_type=workflow`).
