# Replays 100 % Humains, Format `IBR2` & Cloud `MY REPLAYS`

Cette page explique l'architecture du pipeline **déterministe 60 Hz** (isolation PRNG, file d'entrées tick-boundary, enregistreur binaire `IBR2`, historique cloud multi-joueurs `MY REPLAYS`, stockage content-addressed o2switch et parité bit-à-bit des 4 étalons `100 %`).

> Pour le solveur IA (`human_pilot.mjs`, arbre 60 Hz, étude Boss S1), consulter [Pilote Humain & Solveur 100 %](pilote-humain-et-solveur.md). Pour la matrice exhaustive des pannes (`pagehide`, offline, crash/reset) et la `ReplayPersistenceFSM`, consulter [Résilience & FSM Persistance Replays](resilience-et-fsm-persistance-replays.md). Pour le démarrage progressif, l'Attract-Mode et les audits boot `B0 → B6`, consulter [Démarrage Progressif & Audit Boot](demarrage-progressif-et-boot.md). Pour les commandes opérationnelles, consulter [Profiler, Replays & QA](../how-to/profiler-en-local.md) et la [Référence Taskfile](../reference/commandes-taskfile.md).

---

## 1. Déterminisme 60 Hz, Enregistrement `IBR2` & Cloud `MY REPLAYS`

À chaque partie humaine (`startMission()`), `generateRunSeed()` (`src/core/rng.js`) tire un `uint32` CSPRNG non nul (`state.runSeed`) et installe deux flux `mulberry32` étanches : **`state.rng`** (gameplay : cadence de tir ennemie, barbettes boss) et **`state.vfxRng`** (cosmétique : débris, fumées, ricochets). Combinée à l'enregistrement de `debrisBudgetMode` dans l'en-tête `IBR2`, cette séparation garantit `0` divergence entre presets (`MOBILE` vs `ULTRA`) et architectures CPU (`ARM64` ↔ `x86_64`).

![Pipeline Déterministe 60 Hz — Isolation PRNG, Enregistreur IBR2 et Synchro MIDI](/images/replays/determinism-ibr2-pipeline.svg)

### Capture Live `IBR2`, Checkpoints `192 o` & Synchro MIDI ([ADR-0011](../adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md) · [Spec RFC & Kaitai](../reference/format-binaire-ibr2.md))

- **File tick-boundary (`src/core/tickInputQueue.js`)** : clavier/souris, tactile et manette sont quantifiés dès l'ingestion (`Int16` `steerX/Y`, `Uint8` `boost`/`brake`, `Uint16` `LIVE_FLAG` + `CANCEL_INPUTS`) et consommés uniquement en tête de `executeSingleTick()`.
- **Recorder SoA zéro-alloc (`src/app/replayRecorder.js`)** : `8 o/tick` en RAM (`~144 Ko` / 5 min, `~10.3 µs/tick`), autosave navigateur (`pause`, fin de run, `pagehide`) rejouable via **`task replay:last`** (`?replay=last`), export `IBR2+gzip` natif (**`17,9 KiB` / `18 321 o`** pour les `15 288` ticks de campagne).
- **Checkpoints `192 o` & Seek chunké (`src/core/sectorCheckpoint.js`, `src/app/replaySeek.js`)** : capture des scalaires de report aux entrées `S2`/`S3` (`meta.sectorCheckpoints`), associée à un seek avant/arrière par tranches `≤ 10 ms` (`0` gel UI, `12×–16×` en scrub arrière `S3`, `300×` sur saut `S3 → S2`, prouvé via `task replay:verify:seek`).
- **WebAudio MIDI calé sur `simTime` (`src/audio/SoundEngine.js`, `src/ui/replayBar.js`)** : tempo adapté sans dérive de pitch à `0.5×`/`2×`, flush sans clic (`12 ms`), coupure propre `FF-MUTE` (`0` voix) à `4×` et en seek silencieux (`task replay:verify:audio`).

![Lecteur Replay VLC en vol Secteur 1 avec checkpoints S1/S2/S3 et synchro MIDI](/images/replays/ui-replay-bar-desktop.webp)

> [!TIP]
> **Pourquoi ni le ping, ni un lag GPU, ni les variations de FPS (30 → 120 Hz) ne peuvent désynchroniser un replay**
> 1. **Zéro réseau pendant le vol** : l'enregistrement est 100 % local en RAM (`8 o/tick`), l'upload cloud n'intervient qu'après la sortie.
> 2. **Horloge physique fixe `60 Hz` (`FIXED_DT = 1/60 s`)** : le replay ne stocke aucun timestamp mural ni position 3D ; un lag GPU ralentit ou rattrape par ticks entiers (`loop.js`), et le rendu interpole visuellement (`alpha`) sans jamais être lu par la simulation.
> 3. **Quantize-on-Ingest synchrone** : en tête de chaque `executeSingleTick()`, le jeu applique **exactement les 8 octets quantifiés** qui sont écrits dans le buffer replay (y compris `CANCEL_INPUTS` sur pause/blur). Les changements physiques ultérieurs sont gardés par `SIM_COMPAT_VERSION`.

### Historique Cloud `MY REPLAYS` & Isolation Multi-Joueurs ([ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md))

Chaque navigateur associe le slot local instantané (`iron_bastion_last_replay_ibr2`) à un historique cloud isolé (`≤ 20` runs/joueur, TTL `90 j`, désactivable dans `F3 → SYSTEM`). L'identité repose uniquement sur un token opaque 256-bit (`ib_player_token`) hashé en `SHA-256` (`player_hash`) côté serveur — sans compte ni IP persistée.

![Architecture Cloud MY REPLAYS et Isolation Multi-Joueurs](/images/replays/cloud-replays-isolation.svg)

| Scénario, UI & Stockage | Aperçu live *(clic → Lightbox)* |
| :--- | :---: |
| **1. Première visite** — `WATCH LAST REPLAY` masqué, chunk lazy `replayBar-*.js` non chargé (`0` req boot), `MY REPLAYS` / `IMPORT .IBR2` prêts.<br>*Stockage* : `localStorage` vierge avant la 1re sortie ou ouverture `MY REPLAYS`. | ![Première visite : start-screen sans WATCH LAST REPLAY](/images/replays/scenario-1-first-visit.webp) |
| **2. Fin de sortie (`#end-screen`)** — `WATCH REPLAY` ouvre le lecteur VLC (`0.5×–4×`, seek, Mode Photo `P`) ; `SAVE .IBR2` exporte le binaire ; upload non bloquant (`CLOUD SYNCED` / `OFFLINE · QUEUED`).<br>*Stockage* : snapshot SoA (`~0.03 ms`), écriture **write-ahead dans `ib_replay_outbox_v1` avant le `POST`** (et checkpoint synchrone `flushPendingSync()` sur `pagehide`/`hidden` en cas de fermeture rapide) puis gzip vers `api/replays.php` (idempotent `run_id`). | ![End-screen avec badge CLOUD SYNCED, WATCH REPLAY et SAVE .IBR2](/images/replays/scenario-2-end-screen-synced.webp) |
| **3. Run local / interrompu / hors-ligne** — Auto-sync transparent dès reconnexion ou ouverture `MY REPLAYS` (zéro bouton manuel), dédupliqué par `run_id` ou `(seed, ticks, score, sector)`. En cas de fermeture brutale en pleine partie (`≥ 5 s` / `300 ticks`), `pagehide` écrit en WAL et envoie immédiatement un `fetch({ keepalive: true })` best-effort (`≤ 56 KiB`) avec fallback outbox + upgrade serveur atomique `INTERRUPTED → terminal`, complété par un checkpoint WAL toutes les `20 s` anti-crash (voir [Résilience & FSM](resilience-et-fsm-persistance-replays.md)). La lecture d'un replay est exclue des métriques gameplay télémétrie (`playing_sec`, `played`, `bestScore`).<br>*Stockage* : reste jouable hors-ligne avec badges `LOCAL` / `QUEUED` (`CLOUD OFF · 1 LOCAL`). | ![Modale MY REPLAYS — runs locaux et file offline QUEUED](/images/replays/ui-my-replays-modal.webp) |
| **4. Suppression (`✕`) & Admin** — Ligne masquée instantanément côté joueur + slot local vidé ; conservée côté Admin (`api/dashboard.php`, badge `HIDDEN`, `Watch` WebGL2).<br>*Stockage* : soft-delete `player_deleted_at` (migration `008`) ; `404` joueur, traçabilité Admin intacte. | ![Dashboard Admin onglet Replays : badge HIDDEN, SIM v2 et Watch](/images/replays/scenario-4-admin-hidden.webp) |
| **5. Dérive simulation (`sim_version`)** — Replay toujours lisible, signalé par badge ambre `SIM vX ⚠` et bandeau `DESYNC POSSIBLE` dans `#replay-playback-bar`.<br>*Stockage* : `SIM_COMPAT_VERSION` (`src/core/replayFormat.js`) aligné sur `IB_REPLAY_CURRENT_SIM_VERSION` côté PHP. | ![Lecteur VLC avec bandeau ambre SIM v2 ≠ v1 — DESYNC POSSIBLE](/images/replays/scenario-5-sim-mismatch.webp) |
| **6. Partage entre amis / opt-out** — `401`/`403` strict sur token tiers ; partage uniquement par export `SAVE .IBR2` (`~17,9 KiB`) → `IMPORT .IBR2` (`0` diff). Opt-out `F3 → SYSTEM` coupe le cloud en gardant le local.<br>*Stockage* : cloisonnement `player_hash` serveur ; respect de `settings.replayCloud`. | ![Réglages F3 → SYSTEM : Cloud Replay History désactivé indépendamment de la télémétrie](/images/replays/scenario-6-f3-optout.webp) |

### Stockage Content-Addressed Hors Webroot (`replays/<aa>/<sha256>.ibr2`)

![Stockage Content-Addressed Hors Webroot, Refcount SQLite et WAF o2switch](/images/replays/content-addressed-storage-o2switch.svg)

- **Sharding `00..ff` hors webroot** : `../iron-bastion-data/replays/<aa>/<sha256>.ibr2` (`0700`/`0600`) répartit `5 000` runs sur `256` dossiers (~`20` fichiers/dossier) en gardant le hash complet 64 hex (`0` troncature, `0` path-traversal).
- **Déduplication & refcount SQLite** : chaque joueur garde sa ligne indépendante pointant vers un blob atomique unique (`tmp → 0600 → rename`) ; `unlink()` n'est appelé que lorsque `COUNT(*) WHERE sha256 = ?` vaut `0`.
- **WAF & OPcache o2switch** : `fetch(..., { credentials: 'same-origin' })` passe le cookie `o2s-chl` Tiger Protect sans boucle `307`, et `scripts/deploy_o2switch.sh` recycle `lsphp` (`pkill -TERM`) à chaque MEP.

---

## 2. Pipeline Replay 100 % Humain (`replays/*.ibr2`)

Les 4 étalons officiels (`replays/*.ibr2`, **`36,5 KiB`** cumulés) sont générés par le solveur sous `scripts/st4d/`, contrôlés par un auditeur moteur indépendant puis rejoués à l'identique sur Headless Node, Desktop Vulkan, Redmi Brave 120 Hz et OBS Studio `1080p60`.

![Pipeline Replay 100 % Humain — Solveur ST4D, Parité Cross-CPU et Capture OBS 1080p60](/images/replays/human-replay-qa-obs-pipeline.svg)

### Contrat de Contraintes Humaines (`src/core/replay.js`)

L'auditeur indépendant `validateHumanReplay()` contrôle chaque binaire `replays/*.ibr2` (zéro triche, zéro god-mode) :

| Contrainte | Seuil appliqué | Raison |
| :--- | :---: | :--- |
| Latence réaction (`reactionMs`) | `≥ 200 ms` | Temps de réaction humain réaliste |
| Vitesse stick (`maxStickRate`) | `≤ 6.0 / s` | Interdit les téléportations instantanées du manche |
| Inversions (`maxReversalHz`) | `≤ 3.5 Hz` | Interdit le jitter micro-oscillatoire inhumain |
| Maintien Homing Lock (`minLockHoldSec`) | `≥ 0.25 s` | Cohérent avec `lockChargeSec = 0.22 s` |
| Écart Barrel Rolls (`minRollGapSec`) | `≥ 0.60 s` | Respecte le cooldown et la cadence naturelle |
| Budget Nova Bombs | `0` sur les 4 cibles | Priorité No-Bomb (légal jusqu'à `3`) |

### Parité Bit-à-Bit Multi-Plateformes & 4 Étalons 100 % (`src/app/replayController.js`)

- **Sync boss-seul `P3` (`syncActiveBossMatrices()`)** : injection verrouillée avant `sim.savePrevState()` + `sim.stepPhysics(FIXED_DT)` avec mise à jour des seuls nœuds du boss actif (`0` en couloir, `49–101` en arène au lieu de `1 074`) → **`-75 %` à `-85 %`** sur le scrub Node et **`-67 %` à `-72 %`** sur Redmi Brave 120 Hz (`0` diff).
- **Isolation mobile tactile** : `state.autoFire` est sauvegardé, neutralisé pendant la lecture puis restauré en sortie.
- **Snapshot atomique (`finalActual`)** : en `--live`, l'état final est figé à `tick === totalTicks` avant toute transition `rAF`.

| Étalon | Poids & Durée (`60 Hz`) | Score & Cibles `100 %` | Plateformes (`0` diff / 12 métriques) |
| :--- | :---: | :--- | :--- |
| **`sector1`** | `5,2 KiB` · `65,4 s` (`3 926 t`) | **`25 200`** — `35/35` · `6` G-Rings · `4` barb. · `3` gén. · `1` boss | Headless · Desktop Vulkan · Redmi ADB + **`--live` (`59.1 FPS`)** · **OBS `1080p60`** |
| **`sector2`** | `5,5 KiB` · `66,7 s` (`4 000 t`) | **`32 980`** — `47/47` · `6` G-Rings · `4` barb. · `4` gén. · `1` boss | Headless · Desktop Vulkan · Redmi ADB |
| **`sector3`** | `7,9 KiB` · `106,8 s` (`6 408 t`) | **`34 720`** — `49/49` · `6` G-Rings · `4` barb. · `4` gén. · `1` boss | Headless · Desktop Vulkan · Redmi ADB |
| **`campaign`** | `17,9 KiB` · `254,8 s` (`15 288 t`) | **`92 900`** — `131/131` · `18` G-Rings · `12` barb. · `11` gén. · `3` boss | Headless · Desktop Vulkan · Redmi ADB · **OBS `1080p60`** |

> [!NOTE]
> **Capture vidéo `1080p60` depuis les replays (`task replay:video`)** : l'instrumentation OBS Studio (`scripts/record_obs.mjs`, sandbox `XDG_CONFIG_HOME`, `obs-websocket v5`, `VA-API CQP 24` `1:1` + audio PipeWire isolé `IronBastionRec`, parité `0` diff / 12 métriques) est documentée en détail dans [OBS, Encodage & YouTube](encodage-video-obs-et-youtube.md) et le guide [Capture OBS & Upload YouTube](../how-to/capture-obs-et-upload-youtube.md).
