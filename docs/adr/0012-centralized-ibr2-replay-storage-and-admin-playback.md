# ADR-0012 · Stockage Centralisé des Replays Binaires `IBR2`, Quotas & Lecture Admin Sécurisée

- **Statut** : Accepté (Lots 1–3 livrés)
- **Date** : 2026-12-03
- **Portée** : Lot 1 (`api/migrations/007_replays_store.sql`, `api/src/migrator.php`, `api/src/replay_validator.php`, `api/src/replay_repository.php`, `api/replays.php`, `api/.htaccess`, `.htaccess`, `scripts/deploy_o2switch.sh`, `scripts/rpi4_deploy_poller.py`, `scripts/lib/docker_api_sandbox.mjs`, `scripts/test_telemetry_docker.mjs`, `tests/telemetry.test.mjs`, `tests/replays_api.test.mjs`), Lot 2 (`src/core/replayFormat.js`, `src/core/settings.js`, `src/core/settingsStore.js`, `src/core/commandBus.js`, `src/app/replayCloud.js`, `src/app/replayController.js`, `src/app/replayRecorder.js`, `src/app/replaySession.js`, `src/ui/replayHistoryModal.js`, `src/ui/replayBar.js`, `src/ui/startScreen.js`, `src/ui/endScreen.js`, `src/ui/uiShell.js`, `scripts/serve_telemetry_local.mjs`, `scripts/verify_replay_cloud_e2e.mjs`, `tests/replay_cloud_client.test.mjs`), Lot 3 (`api/migrations/008_replays_soft_delete.sql`, `api/dashboard.php`, `api/views/dashboard.php`, `api/src/analytics.php`, `api/src/replay_repository.php`, `api/src/replay_validator.php`, `api/assets/dashboard.js`, `api/assets/dashboard.css`, `scripts/lib/screencast.mjs`, `scripts/verify_replay_admin_e2e.mjs`, `tests/replays_api.test.mjs`)

## 1. Contexte & Objectifs

[ADR-0010](./0010-telemetry-server-security-and-sqlite-architecture.md) a durci le serveur télémétrie PHP 8.1 / SQLite sur o2switch, et [ADR-0011](./0011-live-replay-tick-queue-and-ibr2-binary-format.md) a livré le format déterministe compact `IBR2+gzip` (`17.44 Ko` gzip pour une campagne 6 phases de `254.8 s`, parité `100 %` cross-device) stocké jusque-là uniquement dans `localStorage` (un seul dernier run).

Deux besoins produit et observabilité motivent une persistance serveur historisée sur o2switch :

1. **Historique joueur** : chaque joueur retrouve et rejoue ses runs récents depuis le même navigateur/poste, sans création de compte ni collecte d'adresse IP en base.
2. **Observabilité admin (`api/dashboard.php`)** : l'administrateur authentifié liste, filtre et rejoue les runs de tous les joueurs dans le vrai lecteur WebGL2 VLC, sans exposer publiquement les binaires de tiers.

## 2. Décisions d'Architecture Arbitrées

| Axe | Décision retenue | Justification |
| :--- | :--- | :--- |
| **1. Identité joueur** | **Option 1B — Token opaque 256-bit `localStorage`** (`ib_player_token`) hashé serveur en `SHA-256` (`player_hash`, préfixe domaine `ib-player-v1\|`) | **Zéro fuite CGNAT / réseau d'entreprise**, **zéro IP persistée** en table `replays` (RGPD), survit aux transitions 4G↔Wi-Fi. L'IP n'intervient que dans `rate_limit` éphémère (`10 min`). |
| **2. Transport & Stockage** | **Option 2A — `POST multipart/form-data`** + stockage hors webroot `~/iron-bastion-data/replays/<aa>/<sha256>.ibr2` | Compatibilité maximale avec ModSecurity OWASP CRS sur o2switch (évite le risque de blocage CRS `920420` sur `application/octet-stream`). Déduplication SHA-256, fan-out 256 dossiers, permissions `0700`/`0600` (`umask 0077`), écriture atomique `tmp + rename`, préservé nativement lors du swap atomique `scripts/deploy_o2switch.sh` (dossier parent de `public_html`). |
| **3. Fiabilité upload mobile** | **Option 3B — Upload `fetch()` dès `VICTORY`/`GAME_OVER` + Outbox locale & retry au boot/`online`** (Lot 2) | Évite le plafond navigateur `64 KiB` de `sendBeacon`/`fetch keepalive` (bloquant sur longs runs `> 15 min` ou raw) et le caractère asynchrone de `CompressionStream('gzip')` sur `pagehide`. Idempotence garantie côté serveur par `UNIQUE(run_id)`. |
| **4. Compatibilité `sim_version`** | **Option 4B — Entier explicite `SIM_COMPAT_VERSION` (`meta.simVersion`)** + `app_version` + `git_sha` | Évite les faux positifs d'incompatibilité sur les MEP purement UI/CSS/docs. Un replay enregistré sur une ancienne `sim_version` reste téléchargeable et lisible avec bandeau d'avertissement de désync possible. |
| **5. Lecture Admin** | **Option 5A — Deep-link nouvel onglet** `../index.html?replay=cloud:<id>&scope=admin` | Conserve `ib_dash_auth` (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/iron-bastion/api`) intact : `index.html` charge le binaire via `fetch('api/replays.php?action=download&id=...', { credentials: 'same-origin' })`. Zéro token en URL, zéro exposition publique (`401`/`403` fail-closed), WebGL2 + WebAudio plein écran sans contention iframe. |
| **6. Opt-out utilisateur** | **Toggle séparé (`settings.replayCloud`)** indépendant de `settings.telemetry` (Lot 2) | Permet à un joueur de désactiver la télémétrie analytique tout en conservant son historique de replays cloud (ou l'inverse). |

## 3. Quotas, Limites & Variables de Configuration (Contrat Explicite)

Toutes les limites ci-dessous sont appliquées **côté serveur (fail-closed)** dans `api/src/replay_validator.php`, `api/src/replay_repository.php` et `api/replays.php`. Les valeurs par défaut sont dimensionnées pour l'hébergement mutualisé o2switch et surchageables par variables d'environnement :

| Paramètre | Défaut prod | Variable d'environnement | Borne sécurité | Comportement au dépassement |
| :--- | :---: | :--- | :---: | :--- |
| **Taille max fichier uploadé (`.ibr2` gzip)** | **`512 KiB`** (`524 288 o`) | `IB_REPLAY_MAX_UPLOAD_BYTES` | `16 KiB .. 4 MiB` | Rejet HTTP **`413 Payload Too Large`** avant toute écriture disque. Couvre ~`2 h` de gameplay compressé (`~20.5 Ko` / 5 min mesuré). |
| **Taille max décompressée (anti-zip-bomb)** | **`4 MiB`** (`4 194 304 o`) | — (constante fixe) | `4 MiB` | Inflation gzip bornée côté PHP (`@gzdecode(..., max + 1)`). Rejet HTTP **`413`** (parité `IBR2_MAX_IMPORT_BYTES`). |
| **Métadonnées JSON `IBR2`** | **`16 KiB`**, profondeur `<= 8` | — (spec `IBR2`) | `16 384 o` | Rejet HTTP **`422 Unprocessable Entity`**. |
| **Durée run (`totalTicks` @ 60 Hz)** | **`1 .. 432 000`** (`0.02 s .. 2 h`) | — (spec `IBR2`) | `1 .. 432 000` | Runs vides (`0` tick) ou hors borne rejetés en **`422`**. |
| **Quota global disque replays** | **`250 MiB`** (`262 144 000 o`) | `IB_REPLAY_MAX_TOTAL_BYTES` | `1 MiB .. 2 GiB` | Pruning FIFO automatique des runs les plus anciens (lignes SQLite + suppression physique des blobs `.ibr2` non référencés). |
| **Nombre max de fichiers/entrées global** | **`5 000` runs** | `IB_REPLAY_MAX_FILES` | `10 .. 50 000` | Pruning FIFO automatique des entrées les plus anciennes + `PRAGMA incremental_vacuum`. |
| **Historique max par joueur** | **`20` runs / joueur** | `IB_REPLAY_MAX_PER_PLAYER` | `1 .. 200` | Pruning FIFO automatique des anciens runs du même `player_hash` lors d'un nouvel upload. |
| **Rétention (TTL)** | **`90 jours`** | `IB_REPLAY_TTL_DAYS` | `1 .. 365 j` | Colonne `expires_at` indexée ; purge automatique opportuniste et à l'insertion + GC des blobs orphelins. |
| **Rate-limit upload** | **`15` uploads / `10 min` / IP** | — (scope `replay_upload`) | Atomique SQLite | Rejet HTTP **`429 Too Many Requests`** + header `Retry-After: 600`. |
| **Rate-limit téléchargement / liste** | **`120` req / `10 min` / IP** | — (scope `replay_read`) | Atomique SQLite | Rejet HTTP **`429`** ; tentatives admin invalides comptées dans le scope `auth` (`15` / `15 min`). |

### Limitations connues & documentées

1. **Navigation privée / effacement `localStorage`** : le `player_token` étant stocké uniquement côté navigateur (`1B`), un effacement du stockage local crée une nouvelle identité ; l'historique précédent reste consultable côté Admin (jusqu'à expiration TTL `90 j`) et le joueur peut toujours exporter localement ses `.ibr2`.
2. **Contrôle ModSecurity o2switch (à confirmer au post-MEP)** : `multipart/form-data` est la voie la plus sûre vis-à-vis d'OWASP CRS, mais le déploiement en prod doit valider empiriquement un upload réel `.ibr2` (`post_max_size`, `upload_max_filesize`, règles WAF actives).
3. **Validation serveur ≠ re-simulation physique complète** : le serveur PHP vérifie strictement le format binaire `IBR2` (magic, version, flags, longueur exacte, CRC32 IEEE-802.3, JSON `meta` UTF-8) et extrait les métadonnées depuis le binaire lui-même (jamais depuis les champs POST déclaratifs), mais ne ré-exécute pas la simulation 60 Hz côté PHP (anti-triche leaderboard hors portée, voir [ADR-0011 §4.2](./0011-live-replay-tick-queue-and-ibr2-binary-format.md)).
4. **Déduplication SHA-256** : deux runs identiques bit-à-bit partagent le même blob `.ibr2` sur disque ; le fichier n'est supprimé (`unlink`) que lorsque le nombre de lignes SQLite référençant son `sha256` tombe à `0`.

## 4. Contrat API & Schéma SQLite (`Migration 007`)

### Table `replays` (`api/migrations/007_replays_store.sql` + `008_replays_soft_delete.sql`)

Colonnes principales : `id` (PK hex 24 chars), `run_id` (`UNIQUE`), `session_id`, `player_hash` (SHA-256 hex 64), `sha256` (hex 64), `file_relpath` (`replays/<aa>/<sha256>.ibr2`), `size_bytes`, `raw_bytes`, `is_gzip`, `app_version`, `git_sha`, `sim_version`, `build_hash`, `seed`, `sector_id` (`1..3`), `tick_hz`, `total_ticks`, `duration_ms`, `score`, `outcome`, `debris_mode`, `device_type`, `gpu_profile`, `checkpoint_count`, `created_at` (ISO-8601 UTC), `expires_at` (Unix epoch), `player_deleted_at` (ISO-8601 UTC nullable — soft-delete joueur, migration `008`).

Garde `write_key` cross-session : si `session_id` référence une session existante dans `sessions` protégée par `write_key_hash`, l'upload exige `write_key` correspondant (`403` sinon), empêchant d'attacher un replay forgé à la session d'un tiers.

Index : `(player_hash, created_at DESC)`, `(created_at DESC)`, `(expires_at ASC)`, `(sha256)`, `(session_id)`, `(sim_version, created_at DESC)`, `(outcome, created_at DESC)`.

### Endpoints `api/replays.php`

| Méthode & Action | Auth requise | Réponses |
| :--- | :--- | :--- |
| `POST /api/replays.php` (`multipart/form-data`, fichier `replay` + `player_token` + `run_id`) | Same-origin strict (`Origin` / `Sec-Fetch-Site`) + rate-limit | `201` créé, `200` idempotent (`run_id` + même joueur), `403` origine invalide ou collision `run_id` cross-player, `413` taille/zip-bomb, `422` binaire/CRC/token invalide, `429` rate-limit |
| `GET /api/replays.php?action=list` | Header `X-IB-Player-Token` (scope joueur, `<= 20`) **ou** session Admin (`ib_dash_auth` / `Bearer`, `scope=admin`) | `200` JSON paginé, `401` non authentifié, `429` rate-limit |
| `GET /api/replays.php?action=download&id=<hex>` | Propriétaire (`X-IB-Player-Token`) **ou** session Admin (`ib_dash_auth` / `Bearer`) | `200` `application/octet-stream` (`Content-Disposition: attachment`, `no-store`, `nosniff`), `401` unauth, `403` IDOR cross-player, `404` absent |
| `POST /api/replays.php` (`action=player_delete`, `id=<hex>`, `X-IB-Player-Token`) | Same-origin strict + propriétaire (`player_hash`) | `200` soft-delete (`player_deleted_at` horodaté : masqué côté joueur, binaire `.ibr2` conservé côté Admin), `401` sans token, `403` origine ou IDOR cross-player, `404` absent |
| `POST /api/replays.php` (`action=delete`, `id=<hex>`, `csrf=<token>`) | Session Admin (`ib_dash_auth` / `Bearer`) + CSRF valide | `200` JSON `{ ok: true, deleted }`, `401` unauth, `403` CSRF invalide, `404` absent |

### Contrat Client, Outbox & Cohérence Locale (Lot 2)

- **Identité & stockage navigateur** : token opaque 256-bit `ib_player_token` (créé paresseusement), outbox offline FIFO `ib_replay_outbox_v1` (max `6` runs / `900 Ko` base64, `8` tentatives, flush auto au boot `+2.2 s` et sur événement `online`), toggle opt-out `settings.replayCloud` (domaine `ui`, indépendant de `settings.telemetry`, exposé dans `F3 → SYSTEM`).
- **Auto-upload transparent (`src/app/replayCloud.js`)** : en fin de sortie (`VICTORY`/`GAME_OVER`), sur abandon vers le menu (`TITLE`), ou à l'ouverture de `MY REPLAYS` si un replay local pré-existant n'est pas encore archivé, `replayRecorder.snapshotRecordingCopy()` fige les TypedArrays SoA (`~0.03 ms` sur le main thread), puis la compression gzip et le `POST multipart/form-data` s'exécutent en différé sans aucun bouton manuel `SYNC`. Désactivé par défaut sur `localhost` sauf `?replayCloud=1` (injecté automatiquement par `task play` via `scripts/serve_telemetry_local.mjs`).
- **Cohérence `WATCH LAST REPLAY` ↔ `MY REPLAYS` & Soft-Delete joueur (`src/ui/replayHistoryModal.js`, migration `008_replays_soft_delete.sql`)** : la modale fusionne les runs serveur actifs (`player_deleted_at IS NULL`, `<= 20`), la file `QUEUED` (outbox) et un éventuel slot local hors-ligne (`LOCAL`), avec déduplication stricte par `run_id` puis empreinte `(seed, total_ticks, score, sector_id)`. Le bouton **`✕`** supprime le run localement pour le joueur (vide le slot local / outbox et envoie `POST action=player_delete` côté serveur), mais le backend applique un **soft-delete (`player_deleted_at`)** qui conserve 100 % des lignes SQLite et blobs `.ibr2` sur o2switch pour l'observabilité Admin (badge `HIDDEN` + filtre `r_vis=hidden` dans `api/dashboard.php`).
- **Lecture cloud & compatibilité `sim_version`** : lecture 1-clic depuis `MY REPLAYS` ou deep-link `?replay=cloud:<id>` (`&scope=admin` pour le futur Lot 3) via `replayController.loadCloudReplay()`. En cas d'écart `meta.simVersion !== SIM_COMPAT_VERSION`, le lecteur reste utilisable avec badge ambre `⚠ SIM vX ≠ vY — DESYNC POSSIBLE` dans la liste et la barre `#replay-playback-bar`.

## 5. Découpage en 3 Lots / PRs

1. **Lot 1 (livré) — Backend & Sécurité** : ADR-0012, migration `007_replays_store.sql` (`IB_LATEST_SCHEMA_VERSION = 7`), validateur binaire PHP `IBR2` + anti-zip-bomb + CRC32 + garde `write_key`, repository stockage atomique SHA-256 + quotas/TTL/pruning, endpoint `api/replays.php`, durcissement `api/.htaccess` & `.htaccess`, vérifs `deploy_o2switch.sh` / `rpi4_deploy_poller.py`, tests Docker `tests/replays_api.test.mjs` + SAST Semgrep/Psalm/Opengrep.
2. **Lot 2 (livré) — Client Upload, Outbox Mobile, `MY REPLAYS` & Cohérence Locale** : `SIM_COMPAT_VERSION`, toggle `settings.replayCloud`, `src/app/replayCloud.js` (`ib_player_token`, upload différé fin de run/abandon, outbox offline retry boot/`online`), modale `src/ui/replayHistoryModal.js` (`MINIMAL`/`GLASS`/`SOLID`, Escape unwind, auto-sync local transparent dédupliqué sans bouton manuel `SYNC`, suppression joueur `✕`), chargement `?replay=cloud:<id>(&scope=admin)`, `task play` ISO Docker + `task replay:verify:cloud`, et synchro Diátaxis Lot 2.
3. **Lot 3 (livré) — Dashboard Admin Replays, Soft-Delete Joueur & E2E Vidéo Desktop/ADB** : migration `008_replays_soft_delete.sql` (`IB_LATEST_SCHEMA_VERSION = 8`, `player_deleted_at`), onglet **Replays Joueurs** paginé et filtrable dans `api/dashboard.php` / `api/views/dashboard.php` (secteur, période, score min, `app_version`, `sim_version`, `gpu_profile`, préfixe `player_hash`, issue, visibilité `r_vis` + badge `HIDDEN`, tri), bandeau quotas/stockage SHA-256, badges `SIM vX ⚠` alignés avec `SIM_COMPAT_VERSION`, actions par ligne **Watch** (nouvel onglet `../index.html?replay=cloud:<id>&scope=admin` via cookie `ib_dash_auth` sans URL publique), **Download `.ibr2`** (+ commande `task replay:inspect` copiable) et suppression modération protégée par CSRF, verrouillés en E2E Docker WebGL2 Desktop + Redmi ADB avec screencasts MP4 (`task replay:verify:admin:adb`). *(Smoke-test ModSecurity post-MEP à confirmer lors du déploiement o2switch.)*
