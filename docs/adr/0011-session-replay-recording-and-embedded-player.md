# ADR-0011 : Enregistrement Exhaustif de Sessions Replay 60 Hz & Lecteur Embarqué Dashboard

- **Statut** : Accepté
- **Date** : 2026-12-01
- **Portée** : `src/core/sessionRecorder.js`, `src/app/sessionReplayUploader.js`, `src/app/replayController.js`, `src/app/loop.js`, `src/main.js`, `api/replay.php`, `api/src/replay_store.php`, `api/migrations/007_session_replays.sql`, `api/dashboard.php`, `api/views/dashboard.php`, `api/assets/dashboard.js`, `scripts/telemetry_replay.mjs`
- **Références** : [ADR-0010](./0010-telemetry-server-security-and-sqlite-architecture.md) · [Replays 100 % & Démarrage](../explanation/replays-et-demarrage-progressif.md) · [Presets & Télémétrie](../reference/presets-et-telemetrie.md)

## Contexte

Pour reproduire des blocages gameplay, crashes JS/WebGL ou comportements joueurs réels sans capture vidéo (inviable sur mobile en bande passante et coût CPU), Iron Bastion dispose déjà d'une simulation déterministe 60 Hz (`iron-bastion.replay.v1`, Mulberry32 PRNG) et d'un serveur de télémétrie SQLite durci ([ADR-0010](./0010-telemetry-server-security-and-sqlite-architecture.md)).

L'objectif est d'enregistrer **exhaustivement** chaque run joueur réel à coût quasi nul en vol, de le stocker de façon sécurisée sur o2switch avec un quota généreux (`1 Gio`), et de pouvoir le rejouer en 1 clic soit directement dans le dashboard WebGL2 (avec contrôles de transport style VLC), soit en local via Taskfile.

## Décision

### 1. Enregistrement client zéro-allocation 60 Hz (`src/core/sessionRecorder.js`)
- **Tampons pré-alloués** (`84 Ko` de `TypedArray` : ticks, sticks quantifiés `Int8Array`, bitmask `Uint8Array`), **0 allocation GC** dans la boucle physique 60 Hz (microbenchmark local : `0.74 µs/tick`).
- **Capture delta analogique + événements exacts** : capture le stick si delta `≥ 4 %` ou heartbeat `20 Hz`, et capture **100 % exact** à 60 Hz de tous les flags (`FIRE`, `BOOST`, `BRAKE`, `LOCK`, impulsions `ROLL_L`, `ROLL_R`, `BOMB` latchées dans `actions.js` / `combatSystem.js`), plus les marqueurs (`damage`, `phase`, `boss`, `js_error`, `webgl_lost`, `victory`, `game_over`) et checkpoints d'intégrité toutes les `5 s`.
- **Upload asynchrone hors-vol** (`src/app/sessionReplayUploader.js`) : installe une graine Mulberry32 déterministe sur chaque run humain, compresse en `gzip` via `CompressionStream('gzip')` (hors boucle 60 Hz) à la fin du run (`GAME_OVER`, `VICTORY`, `QUIT`, `HIDDEN`, `ERROR`) et envoie via `fetch(..., { keepalive: true })` avec `X-IB-Write-Key`.

### 2. Stockage serveur durci (`api/replay.php`, `api/src/replay_store.php`, `007_session_replays.sql`)
- **Sécurité** : contrôle `Origin` fail-closed, vérification de `write_key_hash` en base (`sessions`), validation des octets magiques gzip (`1f 8b`) **sans décompression serveur** (zéro risque zip-bomb), plafond `64 Ko` gzip/run, limite `20` runs/session.
- **Stockage & Quota** : fichiers shardés sur disque `replays/YYYY-MM/<sessionId>_r<runIndex>.replay.json.gz`, indexés dans la table SQLite `session_replays` (migration `007`), avec purge FIFO automatique au-delà de `IB_REPLAY_MAX_BYTES` (`1 Gio` par défaut ≈ `52 000` runs pires cas de 3 min, soit `> 2 600 h` de gameplay).
- **Téléchargement authentifié** : `?format=replays` et `?action=download_replay&id=<id>` derrière la session cookie `dash_sessions` (ou Bearer token), streaming sécurisé via `fopen`/`fpassthru`.

### 3. Lecteur WebGL2 embarqué style VLC dans le Dashboard & CLI 1-commande
- **Sécurité CSP** : `api/dashboard.php` ajoute uniquement `frame-src 'self'` tout en conservant `frame-ancestors 'none'` et `X-Frame-Options: DENY`. Le dashboard charge `../index.html?noTelemetry=1&analysis=1&embedReplay=1` en même origine.
- **Zéro token en URL** : `dashboard.js` télécharge le `.replay.json.gz` via le cookie `HttpOnly` (`credentials: 'same-origin'`), décompresse côté client (`DecompressionStream('gzip')`) et injecte le JSON par `postMessage` avec vérification stricte `ev.origin === window.location.origin`.
- **Barre de transport VLC** : scrubber interactif avec repères de marqueurs, timecode `MM:SS` (clic = temps restant), `▶/⏸`, `⏮ -5s`, `⏹`, `⏭ +5s`, boucle `🔁`, plein écran `⛶`, vitesses `0.25×`–`2×`, Mute + Volume WebAudio (`0–100 %`), raccourcis clavier (`Space`, `←`, `→`, `M`, `L`, `F`, `Esc`).
- **Arrêt strict en fin de replay** : `replayController.js` (`pauseOnFinish: true`) fige `state.debugClockPaused = true` au dernier tick enregistré (avec coupure de la boucle fixe dans `loop.js`), coupe l'audio moteur et émet `ib:replay-ended`, empêchant toute reprise involontaire en jeu live.
- **CLI local 1-commande** : `task telemetry:replay` et `task telemetry:replay:audit` (`scripts/telemetry_replay.mjs`) pour rejouer ou auditer les checkpoints/marqueurs d'un run local ou distant.

## Conséquences & Métriques

| Métrique | Direction | Mesure | Verdict |
| :--- | :---: | :--- | :---: |
| Coût CPU enregistrement 60 Hz (`recordTick`) | `↓` | `0.74 µs/tick` (`0` alloc GC) | Progression (+) |
| Taille gzip run 3 min pire cas (sinusoïde) | `↓` | `20.6 Ko` (`~52 000` runs / `1 Gio`) | Progression (+) |
| Taille gzip run réel 21.5 s | `↓` | `422 o` | Progression (+) |
| Semgrep SAST PHP/JS (`api/`) | `↓` | `0` finding (`24` fichiers) | Neutre (=) |
| Complexité cognitive JS max | `↓` | `15` (limite `15`) | Neutre (=) |
