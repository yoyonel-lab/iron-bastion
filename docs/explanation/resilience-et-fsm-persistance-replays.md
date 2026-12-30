# Résilience & Machine à États de Persistance des Replays (`IBR2`)

> **Statut** : **Implémenté et vérifié** (client Hybride `src/app/replayCloud.js` + `src/main.js`, upgrade serveur atomique `api/src/replay_repository.php`, tests unitaires Node + Docker PHP 8.3).
>
> **Paramètres arbitrés & actifs** : seuil `MIN_INTERRUPTED_UPLOAD_TICKS = 300` (`5.0 s` @ `60 Hz`), plafond `KEEPALIVE_MAX_RAW_BYTES = 56 KiB`, checkpoint périodique `PERIODIC_CHECKPOINT_INTERVAL_TICKS = 1200` (`20.0 s` @ `60 Hz`).
>
> **Couverture Diátaxis** : complète [Machine à États Mission (`MissionFSM`)](machine-a-etats-fsm.md), [Audit Modes & FSM de Session (`AppSessionFSM`)](architecture-modes-et-fsm-session.md), [Replays 100 % Humains & Cloud](replays-100-humains.md) et [ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md).

---

## 1. Séparation des 3 Machines à États Orthogonales

| Machine à états | Périmètre | Source |
| :--- | :--- | :--- |
| **`MissionFSM`** (`13` états) | Cycle de combat gameplay (`CORRIDOR_PLAY`, `BOSS_COMBAT`, `VICTORY`, `GAME_OVER`…) | `src/core/gameFsm.js` |
| **`AppSessionFSM`** (`9` états) | Modes UI/applicatifs (`TITLE_IDLE`, `LIVE_PLAY`, `PAUSED`, `REPLAY_PLAY`, `PHOTO_INSPECT`…) | `src/core/sessionFsm.js` |
| **`ReplayPersistenceFSM`** (`9` états) | Cycle de vie d'un `run_id` de la capture RAM (`8 o/tick`) au stockage SQLite/disque o2switch, sous **toutes** les pannes (quit brutal, background kill, crash/reset, offline, quotas) | `src/app/replayRecorder.js` · `src/app/replayCloud.js` · `api/src/replay_repository.php` |

---

## 2. Diagramme FSM — `ReplayPersistenceFSM` (Cible Hybride)

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> RECORDING : startMission() [nouveau run_id]

    RECORDING --> RECORDING : tick 60Hz (RAM SoA 8 o/t)\n+ checkpoint WAL périodique (si activé)
    RECORDING --> DISCARDED : quit / abort [totalTicks < seuil]
    RECORDING --> SNAPSHOT_LOCAL : VICTORY | GAME_OVER | ABORT | RETRY
    RECORDING --> WAL_QUEUED : visibilitychange(hidden)\n[totalTicks ≥ seuil, outcome=INTERRUPTED]
    RECORDING --> UPLOADING_KEEPALIVE : pagehide [totalTicks ≥ seuil]\n(WAL synchrone + fetch keepalive si ≤ 56 KiB)

    WAL_QUEUED --> RECORDING : retour onglet (visible)\n[run toujours vivant, flush différé]
    WAL_QUEUED --> UPLOADING_FETCH : boot suivant (+3.4s) | online\n[run_id ≠ activeRunId]

    SNAPSHOT_LOCAL --> LOCAL_ONLY : replayCloud=false | localhost sans ?replayCloud=1
    SNAPSHOT_LOCAL --> WAL_QUEUED : écriture write-ahead (ib_replay_outbox_v1)

    WAL_QUEUED --> UPLOADING_FETCH : uploadNow() / flushOutbox() [gzip + POST]
    UPLOADING_KEEPALIVE --> SERVER_PARTIAL : 201/200 (ou onglet fermé → confirmé au prochain boot)
    UPLOADING_KEEPALIVE --> WAL_QUEUED : > 56 KiB | offline | échec avant mort onglet

    UPLOADING_FETCH --> SERVER_TERMINAL : 201/200 [VICTORY | GAME_OVER | ABORT]
    UPLOADING_FETCH --> SERVER_PARTIAL : 201/200 [INTERRUPTED]
    UPLOADING_FETCH --> WAL_QUEUED : retryable (0, 408, 429, 5xx) & attempts < 8
    UPLOADING_FETCH --> LOCAL_ONLY : rejet permanent (413, 422, 403) | attempts ≥ 8

    SERVER_PARTIAL --> SERVER_TERMINAL : upgrade serveur même run_id\n(reprise → fin de run)
    SERVER_TERMINAL --> SERVER_TERMINAL : upgrade GAME_OVER [RETRY_SECTOR, ticks > old]
    SERVER_TERMINAL --> [*]
    LOCAL_ONLY --> [*]
    DISCARDED --> [*]
```

---

## 3. Matrice Exhaustive des 22 Scénarios (Actuel `v0.13.2` vs Cible Hybride)

> **Légende preuves** : **Empirique** = prouvé en live sur prod o2switch ou Docker · **Unitaire** = prouvé par test Node/PHP · **Limite physique** = contrainte navigateur/OS indépassable.

### A. Sorties Nominales (4 scénarios)

| ID | Scénario | Événement réel | Actuel (`v0.13.2`) | Cible (Hybride) |
| :--- | :--- | :--- | :--- | :--- |
| **A1** | Fin de secteur / campagne gagnée | `FSM → VICTORY` | Snapshot → WAL → gzip async → `POST` `201` (immédiat) | Identique (`SERVER_TERMINAL`) |
| **A2** | Mort du vaisseau (+ éventuel `RETRY SECTOR`) | `FSM → GAME_OVER` | Snapshot → WAL → gzip async → `POST` `201` (immédiat) | Identique (`SERVER_TERMINAL` + gel `record_ended` `0` tick mort sur `#end-screen` ; si `RETRY SECTOR` prolonge le même `run_id`, reprise `'record'` et upgrade atomique serveur `GAME_OVER → run plus long`) |
| **A3** | Abandon via menu Pause | `onAbortMission()` (`TITLE`) | Snapshot (`totalTicks > 0`) → `scheduleRunUpload` → `POST` `201` | Identique (`outcome = ABORT` explicite, `SERVER_TERMINAL` immuable) |
| **A4** | Retry secteur en cours de partie (hors écran de fin) | `onRestartSector()` / `sim.retrySector()` | **Non archivé** : `startMission` écrase le buffer courant sans uploader le run interrompu | Si depuis `#end-screen` (`GAME_OVER`) : poursuit le **même `run_id`** (`noteRetrySector()`) et met à jour la ligne serveur en fin de run (`ticks > old`) |

### B. Ruptures Volontaires / Quit Brutal (4 scénarios)

| ID | Scénario | Événement réel | Actuel (`v0.13.2`, prouvé en prod) | Cible (Hybride) |
| :--- | :--- | :--- | :--- | :--- |
| **B1** | Quit brutal très court (`< seuil`) | `pagehide` / fermeture onglet | **Jeté** (`< 600` ticks / `10 s`) : `0` POST, `0` outbox | **Jeté** sous le seuil validé (Arbitrage #1 : `3 s` ou `5 s` vs `10 s`), évite le bruit micro-sessions |
| **B2** | Quit brutal `≥ seuil`, **joueur ne revient jamais** | `pagehide` / fermeture onglet / navigation ailleurs | **PERDU côté serveur** : écrit en `localStorage` uniquement, `0` POST → invisible au dashboard | **Reçu immédiatement** : écrit WAL synchrone **+** `fetch(..., { keepalive: true })` (si `≤ 56 KiB`, ~`115 s` de vol brut) → `HTTP 201` sur o2switch dès fermeture onglet *(caveat iOS Safari : voir C2)* |
| **B3** | Quit brutal `≥ seuil`, **joueur rouvre le jeu plus tard** | `pagehide` puis nouveau boot | Envoyé uniquement à la réouverture (`+3.4 s`) → `201` | Déjà reçu via B2 (`keepalive`) ; au reboot, `flushOutbox()` rejoue si non acquitté → serveur répond `200` idempotent (`UNIQUE(run_id)`) et purge l'outbox (**0 doublon**) |
| **B4** | Quit brutal juste après `VICTORY`/`GAME_OVER` (`< 120 ms` pendant `requestIdleCallback`/gzip) | `pagehide` pendant `scheduled` | `flushPendingSync()` écrit WAL synchrone, `0` POST → reporté au prochain boot | `flushPendingSync()` écrit WAL **+** tente `fetch({ keepalive: true })` si `≤ 56 KiB` → reçu immédiatement même en fermeture réflexe |

### C. Cycle Mobile & Arrière-Plan (3 scénarios)

| ID | Scénario | Événement réel | Actuel (`v0.13.2`) | Cible (Hybride) |
| :--- | :--- | :--- | :--- | :--- |
| **C1** | Switch d'onglet / app en arrière-plan **puis reprise et fin `VICTORY`/`GAME_OVER`** | `visibilitychange(hidden)` → `visible` → fin de run | WAL `INTERRUPTED` différé par `getActiveRunId`, écrasé par `VICTORY` en fin de run (OK) | **Identique + blindé serveur** : `visibilitychange(hidden)` n'envoie PAS `keepalive` (écrit WAL seulement) ; même si un `INTERRUPTED` atteint le serveur, le serveur autorise l'**upgrade** `INTERRUPTED → VICTORY/GAME_OVER/ABORT` sur même `(run_id, player_hash)` |
| **C2** | Switch d'onglet / app background mobile **puis OS Android/iOS tue l'onglet** *(inclut **iOS Safari** où la fermeture d'onglet n'émet souvent que `visibilitychange(hidden)` sans `pagehide`, et où le quota `keepalive` par page est restreint)* | `visibilitychange(hidden)` → kill OS (sans `pagehide`) | Sauvé en WAL lors du `hidden` → flushé au prochain boot uniquement | Sauvé en WAL sur `hidden` ; si `pagehide` fire avant kill → `keepalive` immédiat (`≤ 56 KiB`) ; sinon (dont iOS Safari) fallback WAL flushé au prochain boot (**0 perte dès que le joueur revient**) |
| **C3** | Verrouillage écran smartphone en plein vol | `visibilitychange(hidden)` (+ `blur`) | Pause/annulation inputs (`CANCEL_INPUTS`), WAL écrit si `≥ 10 s` | Identique (WAL écrit si `≥ seuil`, reprise propre ou flush au prochain boot) |

### D. Crashs Durs & Matériel (3 scénarios)

| ID | Scénario | Événement réel | Actuel (`v0.13.2`) | Cible (Hybride) |
| :--- | :--- | :--- | :--- | :--- |
| **D1** | Crash onglet / OOM GPU-RAM / `kill -9` navigateur | **Aucun événement JS** (`pagehide` ne fire pas) | **100 % PERDU** (sauf si le joueur avait mis en pause avant) | **Limite physique sans checkpoint** ; **avec checkpoint périodique** en vol (Arbitrage #3, ex. toutes les `15–30 s` en WAL `localStorage`), perte bornée à `≤ Δt` et flush auto au prochain boot |
| **D2** | Reset PC / BSOD / coupure courant / batterie `0 %` | **Aucun événement JS** | **100 % PERDU** | Même règle que D1 : **0 réseau possible au moment du crash** (limite physique), récupération `≤ Δt` au redémarrage navigateur si checkpoint périodique activé |
| **D3** | Reload forcé (`F5` / `Ctrl+R`) en plein vol | `pagehide` puis immédiat re-boot | WAL écrit → flushé `~3.4 s` après le reload | `keepalive` immédiat (si `≤ 56 KiB`) + WAL ; dédupliqué `200` idempotent au reboot |

### E. Défaillances Réseau & Serveur (4 scénarios)

| ID | Scénario | Événement réel | Actuel (`v0.13.2`) | Cible (Hybride) |
| :--- | :--- | :--- | :--- | :--- |
| **E1** | Hors-ligne (`navigator.onLine === false`) en vol + fin | `fetch` court-circuité (`offline`) | Reste en WAL (`QUEUED`), flush auto sur événement `online` ou boot suivant | Identique (`keepalive` ignoré si `onLine === false`, WAL préservé) |
| **E2** | Coupure réseau / timeout en plein `POST` | `fetch` reject (`status = 0`, `network_error`) | Retryable : reste en WAL (`attempts++`, max `8`), flush sur `online`/boot | Identique |
| **E3** | Erreur transitoire serveur (`429`, `500`–`503`) ou challenge Tiger Protect (`307`) | HTTP `429`/`5xx` ou cookie `o2s-chl` | `credentials: 'same-origin'` passe `o2s-chl` ; `429`/`5xx` restent en WAL (retry) | Identique (`keepalive` utilise aussi `credentials: 'same-origin'`) |
| **E4** | Rejet permanent (`413 > 512 KiB`, `422` corrompu, `403` `write_key` / origine) | HTTP `4xx` non-retryable | Retiré de l'outbox (`status = 'rejected'`), reste en local (`LOCAL_ONLY`) | Identique (+ garde `write_key` vérifiée : une session non encore créée côté SQLite est déjà acceptée par `ib_verify_replay_session_write_key`) |

### F. Stockage, Vie Privée & Concurrence (4 scénarios)

| ID | Scénario | Événement réel | Actuel (`v0.13.2`) | Cible (Hybride) |
| :--- | :--- | :--- | :--- | :--- |
| **F1** | Run long `> 56 KiB` brut sur `pagehide` (ex. `> ~115 s` de vol non compressé) | Plafond navigateur `64 KiB` pour `keepalive` / `sendBeacon` | WAL uniquement (jusqu'à `900 Ko` base64) | `keepalive` sauté proprement (`payload > 56 KiB` marge headers multipart) → fallback WAL `localStorage` → compressé gzip (`~18 KiB` / 4 min) et envoyé au boot suivant |
| **F2** | `localStorage` plein (`QuotaExceededError`) ou bloqué | `setItem()` lève une exception | Éviction FIFO des plus vieilles entrées outbox ; si toujours impossible, `false` silencieux | Identique **+** sur `pagehide`, `keepalive` reste tenté directement depuis les bytes en RAM même si `localStorage` échoue |
| **F3** | Navigation privée / effacement `localStorage` après fermeture | `localStorage` détruit à la fermeture de la fenêtre privée | **100 % PERDU** (WAL détruit avant le reboot) | **Sauvé côté serveur** dès `pagehide` via `keepalive` (`≤ 56 KiB`) avant destruction de la session privée |
| **F4** | Double onglet ouvert sur la même origine | Deux instances partagent `ib_replay_outbox_v1` | Dédup serveur `UNIQUE(run_id)` + `inFlight` local par onglet | Identique : `UNIQUE(run_id)` + `player_hash` garantit zéro corruption ; au pire 1 `200` idempotent |

---

## 4. Invariants Techniques Requis (Cible Hybride)

1. **Enveloppe `keepalive` strictement bornée** :
   - `IBR2` brut = `32 o` header + `~400 o` meta JSON + `8 o/tick` (`480 o/s`).
   - Exemple mesuré en prod (`15.45 s` / `927` ticks) : `7 685 o` brut (`8 670 o` multipart) — **13 %** du plafond `64 KiB`.
   - Plafond conservateur `KEEPALIVE_MAX_RAW_BYTES = 56 * 1024` (`~115 s` de vol continu) afin que le corps `multipart/form-data` complet (champs + boundaries + binaire) reste toujours `< 64 KiB`.
   - Appel : `fetch(endpoint, { method: 'POST', body: formData, credentials: 'same-origin', keepalive: true })` **uniquement** sur `pagehide` (pas sur `visibilitychange`), après écriture synchrone WAL.
2. **Upgrade serveur `INTERRUPTED` & `GAME_OVER` post-`RETRY_SECTOR` (`api/src/replay_repository.php`)** :
   - Sur `MISSION_UI_END`, `replayRecorder.pauseRecordingAtMissionEnd()` bascule en `record_ended` afin de n'enregistrer **aucun tick mort** (`ENDED_AMBIENT`) pendant la lecture de `#end-screen`, tout en reprenant l'enregistrement (`'record'`) sur le même `run_id` si le joueur clique `RETRY SECTOR` (`noteRetrySector()`).
   - Côté SQLite (`ib_should_upgrade_replay`), si la ligne existante appartient au **même `player_hash`**, l'**UPDATE atomique** (+ nouveau blob SHA-256 + `ib_unlink_unreferenced_blobs()` sur l'ancien `sha256` dans la même transaction) est autorisé dans deux cas :
     1. `existing.outcome === 'INTERRUPTED'` et le nouvel upload a soit un outcome terminal (`VICTORY` / `GAME_OVER` / `ABORT`), soit `total_ticks > existing.total_ticks` ;
     2. `existing.outcome === 'GAME_OVER'` et `new.total_ticks > existing.total_ticks` (run prolongé après `RETRY_SECTOR` sur le même `run_id`).
   - Les issues terminales **`VICTORY` et `ABORT` restent strictement immuables** (un ancien `INTERRUPTED` ou `GAME_OVER` retardataire ne peut jamais écraser un `VICTORY`).
3. **Budget main-thread zéro stutter** :
   - `snapshotRecordingCopy()` : `~0.03 ms` (TypedArray `.slice()`).
   - `encodeReplayBinary()` synchrone : `< 0.5 ms` pour `≤ 60 KiB`.
   - Checkpoint périodique asynchrone **gzippé** (`checkpointAsync`, `CompressionStream('gzip')`) actif toutes les `20 s` (`1 200` ticks) sur toutes les phases de vol (y compris Boss) : couvre jusqu'à `2 h` de run sous la borne `512 KiB`, réduit les écritures `localStorage` de `~5–6×` et garde `0` allocation sur `1 199 / 1 200` ticks.

---

## 5. Arbitrages Produit Validés & Implémentés

| # | Paramètre | Valeur retenue | Alternative écartée | Tradeoffs (Gain vs Prix) |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Seuil minimal `INTERRUPTED`** (`MIN_INTERRUPTED_UPLOAD_TICKS`) | **`300` ticks (`5.0 s`)** | `600` ticks (`10.0 s`) | **Gain** : capture les tests/parties courtes interrompues dès `5 s`. **Prix** : davantage de petits runs `INTERRUPTED` (`~2.5 KiB` brut pièce) dans le dashboard (filtrables par `outcome` / `min_score`). |
| **2** | **Transport sur `pagehide`** | **Hybride** : WAL synchrone + `fetch({ keepalive: true })` si `≤ 56 KiB` + upgrade serveur `INTERRUPTED → terminal/longer` | Outbox WAL seul (`v0.13.2`) | **Gain** : visible immédiatement au dashboard dès fermeture onglet même sans retour joueur ni `localStorage` persistant (`+0.016 ms` p50). **Prix** : runs `> ~115 s` bruts restent en fallback outbox (`64 KiB` navigateur) + logique d'upgrade SQLite côté PHP. |
| **3** | **Checkpoint périodique en vol** (protection crash OOM / `kill -9` / reset PC) | **Activé toutes les `20 s`** (`1 200` ticks, WAL `ib_replay_outbox_v1`, `getActiveRunId` diffère le flush) | Désactivé (`pause`/`hidden`/`pagehide` seul) | **Gain** : survit à un crash navigateur, OOM ou coupure courant (perte max `20 s`, flushé au redémarrage). **Prix** : 1 écriture `localStorage` synchrone (`0.30 ms` p50 pour `20 s` de vol) toutes les `20 s`. |
