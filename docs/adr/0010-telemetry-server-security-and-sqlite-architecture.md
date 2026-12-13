# ADR-0010 · Durcissement Sécurité, Stockage SQLite & Parité CI/CD du Serveur Télémétrie

- **Statut** : Accepté
- **Portée** : `api/.htaccess`, `api/src/bootstrap.php`, `api/src/auth.php`, `api/src/cd_status.php`, `api/src/db.php`, `api/src/migrator.php`, `api/src/repository.php`, `api/src/validator.php`, `api/src/analytics.php`, `api/telemetry.php`, `api/dashboard.php`, `api/views/`, `api/assets/`, `api/migrations/006_security_sessions_and_write_key.sql`, `src/app/sessionTelemetry.js`, `scripts/build_prod.mjs`, `scripts/lib/build_prod_helpers.mjs`, `scripts/lib/docker_apache.mjs`, `scripts/check_docker_nonroot.mjs`, `scripts/rpi4_deploy_poller.py`, `scripts/deploy_o2switch.sh`, `scripts/test_telemetry_docker.mjs`, `tests/docker_nonroot.test.mjs`, `.github/workflows/ci.yml`

## 1. Contexte empirique

Un audit sécurité/stabilité de la stack télémétrie (`PHP 8.1 + SQLite + Web Awesome 3.15` sur o2switch) a mis en évidence plusieurs défauts critiques reproduits localement en Docker `php:8.1-apache` :

- **Transport & Auth** : `api/.htaccess` déclarait `RewriteEngine On` sans règle HTTPS, contournant la redirection 301 HTTP→HTTPS racine ; zéro HSTS ; cookie d'auth et CSRF statiques non révocables (`hash_hmac` constant) ; aucun rate-limit sur `Authorization: Bearer` ; Open Redirect via `$_SERVER['REQUEST_URI']` ; `Origin` fail-open sur `telemetry.php` et écrasement cross-client possible sur `sessionId`.
- **Stabilité & Stockage** : `IB_LATEST_SCHEMA_VERSION` bloqué à `4` malgré la migration `005` (crash HTTP `500` sur DB v4) ; `PDO::inTransaction()` retournant `false` après `BEGIN IMMEDIATE` (rollback mort) ; `rate_limit` non atomique ; fallback silencieux vers `/tmp/iron-bastion-data` ; SQLite sans `auto_vacuum = INCREMENTAL` menant à un `507` permanent ; troncature silencieuse du dashboard à `1 000` sessions chargées en RAM ; login bloqué par `:not(:defined)` si JS échoue ; `minifyCss()` par regex corrompant `wa-page :is(...)`.
- **Déploiement & CI** : `scripts/rpi4_deploy_poller.py` n'exécutait ni `migrate.php up` ni `pkill -USR1 lsphp` (OPcache stale) ; suite `test_telemetry_docker.mjs` désynchronisée et absente de `.github/workflows/ci.yml`.

## 2. Décisions d'architecture

1. **Isolation transport & headers (`api/.htaccess`, `.htaccess`, `api/src/bootstrap.php`)** :
   - Redirection 301 HTTP→HTTPS dupliquée en tête de `api/.htaccess` + `HSTS` (`max-age=31536000; includeSubDomains`), `X-Frame-Options: DENY` (dédoublonné via `Header unset`), `Referrer-Policy: no-referrer`, blocage explicite des fichiers `*.sqlite-wal`, `*.sqlite-shm`, `*.sqlite-journal`, `*.env`.
   - `display_errors=0`, `try/catch` global dans `dashboard.php`, logs sanitisés via `error_log()`, dérivation sûre de redirection depuis `SCRIPT_NAME` uniquement (`ib_safe_script_path()`).
2. **Sessions serveur révocables, CSRF & anti-abus (`api/migrations/006_security_sessions_and_write_key.sql`, `api/src/auth.php`, `api/src/repository.php`, `src/app/sessionTelemetry.js`)** :
   - Sessions opaques 256 bits hashées SHA-256 dans `dash_sessions` (TTL serveur 14 j + révocation immédiate sur Lock), CSRF aléatoire par session vérifié sur `logout` et `delete` (`403` sur échec), rate-limit atomique `BEGIN IMMEDIATE` appliqué aussi aux tentatives `Bearer`/cookie invalides (`429`).
   - Garde `Origin` fail-closed (schéma + hôte + port exacts) et `writeKey` aléatoire par session client (stocké en `write_key_hash`) empêchant l'écrasement d'une session existante (`403` si clé invalide, rétrocompatible avec anciens clients sans clé).
3. **Stockage SQLite borné & pagination SQL (`api/src/db.php`, `api/src/migrator.php`, `api/src/repository.php`)** :
   - `ib_resolve_data_dir()` fail-closed (jamais `/tmp`), création de fichiers sous `umask 077`.
   - `PRAGMA auto_vacuum = INCREMENTAL` + `incremental_vacuum` + `wal_checkpoint(TRUNCATE)` automatique avant tout `507`.
   - Pagination `LIMIT/OFFSET` + agrégation SQL exacte (`ib_query_dashboard_summary`) sur 100 % des sessions filtrées (fin de la troncature à 1 000).
   - `IB_LATEST_SCHEMA_VERSION = 6` verrouillé contre la migration maximale en test unitaire + suivi booléen explicite `$txOpen` pour rollback garanti.
4. **UI résiliente, build sûr & parité CI/CD (`api/views/login.php`, `scripts/build_prod.mjs`, `scripts/rpi4_deploy_poller.py`, `.github/workflows/ci.yml`)** :
   - Formulaire login 100 % HTML natif (zéro dépendance JS, suppression du blackout `:not(:defined)`), cache-busting `?v=<hash>` sur assets dashboard, pré-compression `.br`/`.gz` de `api/assets/dashboard.{js,css}`, tokenizer CSS single-pass sûr.
   - Parité complète `scripts/rpi4_deploy_poller.py` ↔ `scripts/deploy_o2switch.sh` (`migrate.php up`, recyclage `lsphp` — `pkill -USR1` à l'époque, remplacé depuis par `pkill -TERM -u "$USER" lsphp` dans l'[ADR-0012](./0012-centralized-ibr2-replay-storage-and-admin-playback.md), et vérifications HTTP post-MEP) et monitoring CD privé : le poller pousse un heartbeat JSON hors webroot (`iron-bastion-data/cd_status.json`, `chmod 600`, budget filaire `≤ 96 KiB`) lu par `api/src/cd_status.php` (plafond `128 KiB`, seuils `STALE` `20 min` / `DOWN` `35 min`, états `ERROR`/`CORRUPT`) et affiché via la pastille header + onglet **`CD / RPi4`** de `api/dashboard.php`.
   - Nouveau job CI **`qa-telemetry`** (`task build:prod` + `task test:e2e:telemetry`) + cible locale `task test:e2e:telemetry:prod` + ESLint étendu à `api/assets/**/*.js`.

## 3. Conséquences mesurées (Docker `php:8.1-apache`, 2 000 sessions SQLite)

| Métrique | Direction opt. | Avant | Après | Verdict |
| :--- | :---: | :---: | :---: | :--- |
| **Sessions agrégées / total DB** | `↑` | `1 000 / 2 000` (tronqué) | **`2 000 / 2 000`** (exact) | Progression (+) |
| **Latence requête + agrég. dashboard** | `↓` | `9.99 ms` | **`7.27 ms`** (`-27 %`) | Progression (+) |
| **Pic RAM PHP (`dashboard.php`)** | `↓` | `20 480 KB` | **`2 048 KB`** (`-90 %`) | Progression (+) |
| **Disque récupéré après prune `2 000→500`** | `↑` | `0 %` (`1.12→1.12 MB`) | **`52.9 %`** (`1.55→0.73 MB`) | Progression (+) |
| **Transfert `dashboard.js` / `dashboard.css`** | `↓` | `315 KB` / `10.6 KB` | **`61.0 KB` / `2.5 KB`** (`.br`) | Progression (+) |
| **Semgrep SAST (`api/`, 108 règles)** | `↓` | non vérifié | **`0` finding** | Progression (+) |

## 4. Invariants verrouillés en CI

- `tests/telemetry.test.mjs` : verrouille `IB_LATEST_SCHEMA_VERSION === max(api/migrations/*.sql)`, `writeKey` client et schéma `001..006`.
- `tests/build_prod.test.mjs` : verrouille le tokenizer `minifyCss()` (`wa-page :is(...)`, `data:image/svg+xml`) et la pré-compression `.br` des assets dashboard.
- `qa-telemetry` (`.github/workflows/ci.yml`) & `task test:e2e:telemetry:prod` : verrouillent lint PHP 8.3, `.htaccess` HTTPS/isolation + CSP racine scopée (`index.html`/`bgm.html`) + suppression `X-Powered-By`, `Origin` fail-closed, `writeKey`, sessions révocables, CSRF `403`, rate-limit `Bearer` `429`, migrations `v1→v8` / `v4→v8` / rollback, `incremental_vacuum`, Chrome E2E `0` erreur CSP, SAST (`Semgrep` + `Opengrep` + `Psalm --taint-analysis` avec validation regex des colonnes SQL et garde same-origin sur redirection), fuzzing HTTP local (`task security:fuzz:http` — `ffuf` + `SecLists`), audit défensif HTTP/SQLite (`task security:api:audit`) et contrôle TLS passif post-MEP (`task security:prod:tls`).
- **Exécution Docker 100 % non-root (amendement `v0.10.2`)** : `scripts/lib/docker_apache.mjs` lance tous les conteneurs `php:8.3-apache` (`serve_telemetry_local.mjs`, `docker_api_sandbox.mjs`, `test_telemetry_docker.mjs`) sous `--user uid:gid`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `HOME=/tmp`, `APACHE_RUN_USER/GROUP=#uid` et `Listen 8080` (`apache2-foreground -C LoadModule`, sans `a2enmod` ni port 80), garantissant zéro fichier `root:root` sur les bind-mounts `.telemetry/` / `replays/`. Les scanners Docker (`psalm`, `shellcheck`, `osv-scanner`, `zizmor`, `testssl.sh`, `semgrep`) appliquent les mêmes drapeaux, et `scripts/check_docker_nonroot.mjs` (câblé dans `scripts/check.sh` + `tests/docker_nonroot.test.mjs`) bloque en CI toute commande `docker run`/`docker exec` non durcie.
