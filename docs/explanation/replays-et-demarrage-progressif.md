# Replays 100 % Humains, Attract-Mode & Démarrage Progressif

Cette page explique l'architecture du pipeline **déterministe 60 Hz** (replays 100 % humains, parité multi-plateformes, capture vidéo) ainsi que le **démarrage progressif** (splash screen instantané, optimisations boot et replay de campagne en arrière-plan du menu).

> Pour le fonctionnement interne du bot/solveur (arbre de décision 60 Hz, perception vs actuation, étude de cas Boss S1 et grille de recherche), consulter la page dédiée [Pilote Humain & Solveur 100 %](pilote-humain-et-solveur.md). Pour les commandes opérationnelles, consulter [Profiler, Replays & QA](../how-to/profiler-en-local.md) et la [Référence Taskfile](../reference/commandes-taskfile.md).

---

## 1. Déterminisme 60 Hz & PRNG Isolé (`src/core/rng.js`)

Au lancement d'une partie humaine (`startMission()`), `generateRunSeed()` génère un `uint32` CSPRNG non nul (`state.runSeed`) et installe deux générateurs `mulberry32` indépendants (les tests isolés sans seed conservent le fallback `Math.random()`) :

- **`state.rng` (gameplay uniquement)** : cadence de tir des ennemis (`e.fireTimer`) et rechargement des barbettes boss.
- **`state.vfxRng` (cosmétique uniquement)** : vitesses/rotations de débris, fumées d'explosions, ricochets.

Pourquoi isoler les deux flux ? Parce que le budget de débris 3D varie selon le preset (`MOBILE` vs `ULTRA`). Sans isolation — et sans enregistrer `debrisBudgetMode` dans l'en-tête binaire `IBR2` — une différence de budget cosmétique décalerait les tirs ennemis entre plateformes.

### Enregistrement Humain Live & Format Binaire `IBR2` ([ADR-0011](../adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md) · [Spec RFC & Kaitai](../reference/format-binaire-ibr2.md))

- **File d'actions tick-boundary (`src/core/tickInputQueue.js`)** : clavier/souris, tactile et manette tamponnent toutes les actions combat asynchrones et les consomment exclusivement en tête de `executeSingleTick()` (`loop.setTickInputHandler`) avec **quantification à l'ingestion** (`Int16` `steerX/Y`, `Uint8` `boost`/`brake`, `Uint16` `LIVE_FLAG` incluant `CANCEL_INPUTS` sur pause/photo/blur).
- **Enregistreur zéro-alloc (`src/app/replayRecorder.js`)** : buffers SoA `8 o/tick` en RAM (`~144 Ko` / 5 min, `~10.3 µs/tick`), persistance locale navigateur automatique (pause, fin de mission, abort, `pagehide`/`visibilitychange`) rejouable en 1 commande via **`task replay:last`** (`?replay=last`), export binaire `IBR2` (en-tête `32 o` + CRC32 + delta 16-bit byte-planes) compressé via `CompressionStream('gzip')` natif (`17.44 Ko` pour les `15 288` ticks de campagne complète, `~20.5 Ko` / 5 min) et vérifié en WebGL2 + cross-device via `task replay:verify:live`.
- **Synchronisation WebAudio MIDI sur `simTime` (`src/audio/SoundEngine.js`, `src/ui/replayBar.js`)** : la position MIDI réelle (`_updateSyncedMidiScore`, `crossfadeBgm`) est dérivée de `simTime` / `_bgmLogical` avec flush sans clic (`12 ms`) sur pause/seek/fast-forward, mise à l'échelle de tempo sans distorsion de pitch à `0.5×` et `2×`, coupure propre `FF-MUTE` (`0` voix, `0` drop) à `4×` et en seek silencieux (`outboxConsumer.flushSilentBgm`), et préchargement `ensureLevel2Scores()` avant le tick `0` (vérifié en WebAudio réel Desktop Vulkan + Redmi Brave 120 Hz via `task replay:verify:audio`).
- **Mini-checkpoints secteur (`192 o < 200 o`) & Seek chunké (`src/core/sectorCheckpoint.js`, `src/gameplay/sectorCheckpointRuntime.js`, `src/app/replaySeek.js`)** : capture légère des seuls scalaires de report aux frontières S1/S2/S3 (PRNG `rng`/`vfxRng`, cinématique Float64, `shipDamage`, `runStats`, `_bgmLogical`, persistés dans `IBR2.meta.sectorCheckpoints`), associée à un seek avant/arrière silencieux par tranches `<= 10 ms` (zéro gel UI, `0` divergence bit-à-bit, `12×–16×` plus rapide en scrub arrière S3 et `300×` sur saut `S3 → S2`, vérifié Desktop Vulkan + Redmi Brave 120 Hz via `task replay:verify:seek`).

### Expérience Joueur, Historique Cloud (`MY REPLAYS`) & Isolation Multi-Joueurs ([ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md))

Depuis **ADR-0012 (Lots 1–2)**, chaque navigateur combine un **slot local instantané** (`iron_bastion_last_replay_ibr2`) et un **historique cloud isolé** (`<= 20` runs / joueur, rétention `90 j`, désactivable dans `F3 → SYSTEM` via `settings.replayCloud`, indépendant de `settings.telemetry`). L'identité repose uniquement sur un token opaque 256-bit stocké dans `localStorage` (`ib_player_token`), hashé côté serveur en `SHA-256` (`player_hash`) sans compte ni IP persistée :

```mermaid
flowchart LR
  subgraph PA["Navigateur Joueur A (PC / Mobile)"]
    RUNA["Run 60 Hz -> SoA RAM\n-> localStorage (slot 'last')"]
    OUTA["Outbox offline (ib_replay_outbox_v1)\nmax 6 runs / 900 Ko · retry boot + online"]
    MODA["Modale MY REPLAYS\n(Cloud + QUEUED + LOCAL + SYNC)"]
    RUNA -->|"snapshot ~0.03 ms + gzip différé"| OUTA
    RUNA -.->|"fusion dédupliquée"| MODA
  end

  subgraph SRV["Serveur o2switch (PHP 8.1 + SQLite + SHA-256)"]
    API["api/replays.php (same-origin, CRC32, anti-zip-bomb)\nblobs hors webroot 0700/0600 · quotas FIFO"]
  end

  subgraph PB["Navigateur Joueur B (autre appareil)"]
    TOK["ib_player_token distinct\n(403 IDOR sur runs Joueur A)"]
    IMPB["IMPORT .IBR2 -> Lecteur VLC\n(parité cross-CPU 0 diff)"]
  end

  OUTA -->|"POST multipart/form-data (X-IB-Player-Token)"| API
  API -->|"GET list/download (owner only)"| MODA
  PA -.->|"export volontaire SAVE .IBR2 (~17-20 Ko)"| IMPB
  API -.->|"isolation stricte player_hash"| TOK
```

| Persona / Scénario réel                                              | Ce que vit le joueur                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Stockage & isolation                                                                                                                    |
| :------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Nouveau visiteur (1re visite)**                                 | Boot vierge inchangé : `WATCH LAST REPLAY` masqué, chunk `replayBar-*.js` (`4.6 KiB` brotli) **non téléchargé** (`0` requête boot), `MY REPLAYS` et `IMPORT .IBR2` disponibles dans la rangée `REPLAYS`.                                                                                                                                                                                                                                                                                             | `localStorage` vide (`0` écriture avant la 1re sortie ou ouverture `MY REPLAYS`).                                                       |
| **2. Fin de sortie (`#end-screen`, `VICTORY` / `GAME_OVER`)**        | `WATCH REPLAY` relance la sortie dans le lecteur VLC (`0.5×–4×`, seek, Mode Photo `P`, audio MIDI synchro) ; `SAVE .IBR2` télécharge le binaire. En parallèle, `replayCloud.scheduleRunUpload()` prend un snapshot SoA (`~0.03 ms`) puis compresse/envoie en différé (`CLOUD SYNCED` ou `OFFLINE · QUEUED`).                                                                                                                                                                                         | Slot local `iron_bastion_last_replay_ibr2` + archivage serveur `api/replays.php` (idempotent par `run_id`, dédupliqué SHA-256).         |
| **3. Run local pré-existant, mis en pause, abandonné ou hors-ligne** | `WATCH LAST REPLAY` est visible **et** la même sortie est **auto-synchronisée en toute transparence** dès que le serveur est joignable (y compris sur abandon vers le menu ou à l'ouverture de `MY REPLAYS`, **zéro bouton manuel `SYNC`**) puis dédupliquée (`run_id` ou empreinte `(seed, total_ticks, score, sector_id)`). Hors-ligne ou `replayCloud = false`, elle reste jouable avec le badge `LOCAL` / `QUEUED`.                                                                              | Cohérence garantie entre `WATCH LAST REPLAY` et `MY REPLAYS` sans friction utilisateur (`CLOUD OFF · 1 LOCAL` ou `OFFLINE · 1 LOCAL`).  |
| **4. Suppression côté joueur (`✕`) & observabilité Admin**           | Le joueur clique **`✕`** dans `MY REPLAYS` : la ligne disparaît immédiatement de son interface et le slot local correspondant est vidé. Côté serveur o2switch, l'endpoint `POST action=player_delete` applique un **soft-delete (`player_deleted_at`, migration `008`)** : la ligne SQLite et le binaire `.ibr2` restent **100 % conservés** pour le Dashboard Admin (`api/dashboard.php`, onglet **Replays**, badge `HIDDEN`, lecture WebGL2 **Watch** via cookie `ib_dash_auth` + export `.ibr2`). | Isolation totale côté joueur (`404` sur download + exclu de `action=list`) ; traçabilité complète préservée côté Admin.                 |
| **5. Évolution de la simulation (`sim_version`)**                    | Un replay archivé sur une ancienne version de simulation reste lisible et téléchargeable, signalé par un badge ambre `V0.x · SIM vX ⚠` dans `MY REPLAYS` / Dashboard Admin et un bandeau `⚠ SIM vX ≠ vY — DESYNC POSSIBLE` dans `#replay-playback-bar`.                                                                                                                                                                                                                                              | Contrôlé par l'entier explicite `SIM_COMPAT_VERSION` (`src/core/replayFormat.js`) aligné avec `IB_REPLAY_CURRENT_SIM_VERSION` côté PHP. |
| **6. Partage entre amis / cross-device**                             | Aucun replay cloud n'est exposé publiquement (`401`/`403` sur `player_token` tiers). Le joueur A clique `⬇` / `SAVE .IBR2` (`~17–20 Ko`) et envoie le fichier au joueur B qui l'ouvre via `IMPORT .IBR2` (`0` divergence ARM64 ↔ x86_64).                                                                                                                                                                                                                                                            | Isolation stricte par `player_hash` côté serveur ; partage uniquement par fichier `.ibr2` volontaire.                                   |
| **7. Navigation privée / opt-out `replayCloud`**                     | Désactiver `Cloud Replays` dans `F3 → SYSTEM` coupe tout upload automatique tout en conservant `WATCH LAST REPLAY`, `LOCAL` dans `MY REPLAYS`, `SAVE .IBR2` et `IMPORT .IBR2`.                                                                                                                                                                                                                                                                                                                       | Respecte le choix utilisateur (`settings.replayCloud`) et la politique `localStorage` du navigateur.                                    |

### Stockage content-addressed hors webroot (`replays/<aa>/<sha256>.ibr2`)

Sur o2switch, les binaires `.ibr2` sont stockés hors `public_html` (dossier parent `iron-bastion-data/replays/`, permissions `0700`/`0600`) selon un partitionnement content-addressed identique à `.git/objects/` :

- **Pourquoi un sous-dossier `<aa>` (`00..ff`, 256 dossiers)** : `<aa>` correspond aux **2 premiers caractères hexadécimaux** du hash SHA-256 du binaire (ex. `replays/88/88cf5ccb…960f6.ibr2`). Au quota maximal de `5 000` replays, chaque sous-dossier ne contient qu'~`20` fichiers au lieu de tout empiler dans un répertoire plat (perf ext4/inodes sur hébergement mutualisé).
- **Zéro risque de collision** : le sous-dossier ne tronque jamais l'identifiant — le nom de fichier conserve l'empreinte SHA-256 complète sur **64 caractères hexadécimaux (256 bits)** (probabilité de collision `~1 / 2^128`), et le chemin est 100 % dérivé du hash validé (zéro path-traversal possible).
- **Déduplication & refcount SQLite** : si deux joueurs envoient exactement les mêmes octets, chacun dispose de sa propre ligne SQLite (`id`, `run_id`, `player_hash`, `player_deleted_at` indépendants) pointant vers le même blob physique ; le fichier n'est supprimé (`unlink`) que lorsque `COUNT(*) WHERE sha256 = ?` tombe à `0`.
- **Transport WAF o2switch & OPcache** : tous les appels `fetch()` same-origin vers `./api/replays.php` passent `credentials: 'same-origin'` afin que le navigateur accepte le cookie challenge anti-bot `o2s-chl` (`307`) d'o2switch Tiger Protect sans boucle `ERR_TOO_MANY_REDIRECTS`, et les scripts CD (`scripts/deploy_o2switch.sh`, `scripts/rpi4_deploy_poller.py`) recyclent les workers LiteSpeed par `pkill -TERM -u "$USER" lsphp` pour vider OPcache et `realpath_cache` à chaque MEP.

---

## 2. Pipeline Replay 100 % Humain (`iron-bastion.replay.v1`)

```mermaid
flowchart LR
  A["Audit Atteignabilité\n(audit_100pct.mjs)"] --> B["Solver Humain\n(human_pilot.mjs + solve_100pct.mjs)"]
  B --> C["replays/*.ibr2\n(keyframes compressés 0.01)"]
  C --> D["Auditeur Humain + Headless\n(task replay:check)"]
  C --> E["Lecteur Ingame WebGL2\n(replayController.js)"]
  E --> F["Parité Desktop / Redmi ADB\n(replay:verify / replay:adb)"]
  E --> G["Capture OBS Studio 1080p60\n(task replay:video / record:run)"]
```

### Contrat de Contraintes Humaines (`src/core/replay.js`)

Un auditeur indépendant (`validateHumanReplay`) vérifie chaque fichier `replays/*.ibr2` sans aucune triche ni god-mode :

| Contrainte                                 |    Seuil appliqué    | Raison                                             |
| :----------------------------------------- | :------------------: | :------------------------------------------------- |
| Latence réaction (`reactionMs`)            |     `>= 200 ms`      | Temps de réaction humain réaliste                  |
| Vitesse stick analogique (`maxStickRate`)  |     `<= 6.0 / s`     | Interdit les téléportations instantanées du manche |
| Fréquence d'inversions (`maxReversalHz`)   |     `<= 3.5 Hz`      | Interdit le jitter micro-oscillatoire inhumain     |
| Maintien Homing Lock (`minLockHoldSec`)    |     `>= 0.25 s`      | Cohérent avec `lockChargeSec = 0.22 s`             |
| Écart entre Barrel Rolls (`minRollGapSec`) |     `>= 0.60 s`      | Respecte le cooldown et la cadence naturelle       |
| Budget Nova Bombs                          | `0` sur les 4 cibles | Priorité No-Bomb (légal jusqu'à `3`)               |

### Parité Bit-à-Bit Multi-Plateformes (`src/app/replayController.js`)

- **Injection verrouillée sur le tick `60 Hz` & sync boss-seul (`P3`)** : `beforePhysicsStep`, `stepOneSilentTick` et `stepOneSilentReplayTick` injectent les entrées immédiatement avant `sim.savePrevState()` + `sim.stepPhysics(FIXED_DT)` et synchronisent uniquement les matrices du boss actif via `sim.syncActiveBossMatrices()` (`0` nœud en couloir, `49–101` en phase boss) au lieu de parcourir les `1 074` nœuds de `scene.updateMatrixWorld(true)` à chaque tick — la scène complète restant synchronisée aux frontières d'initialisation, restauration checkpoint et fin de seek (`-75 %` à `-85 %` sur la latence de scrub Node, `-67 %` à `-72 %` sur Redmi Brave 120 Hz, `0` diff bit-à-bit).
- **Isolation mobile tactile** : sur smartphone (`touchControls` actif), `state.autoFire` est sauvegardé puis neutralisé pendant la lecture du replay, puis restauré à la fin.
- **Snapshot atomique de fin (`finalActual`)** : en mode temps réel (`--live`), l'état final exact est figé à la frontière `tick === totalTicks` avant que la boucle `requestAnimationFrame` ne poursuive la transition suivante.
- **Résultats prouvés (`0` diff sur 12 métriques, `0` erreur console)** :
  - `sector1` : `25200` (`35/35` ennemis, `6/6` G-Rings, `4/4` barbettes, `3/3` gens, `1/1` boss, `0` bomb, `0` mort) — validé Headless, Desktop WebGL2, Redmi ADB Capture, **Redmi ADB `--live` (`70.4 s`, `59.1 FPS`)** et **OBS Studio `1080p60` (`BACKGROUND=1`, `0` frame skippée)**.
  - `sector2` (`32980`, `47/47`), `sector3` (`34720`, `49/49`) et `campaign` (`92900`, `131/131`, `18/18`, `12/12`, `11/11`, `3/3`) — validés Headless, Desktop WebGL2 et Redmi ADB Capture.

### Instrumentation OBS Studio (`scripts/record_obs.mjs`, `scripts/lib/obs_ws.mjs`, `scripts/lib/obs_env.mjs`)

> Pour le post-mortem détaillé des pipelines abandonnés, les profils d'encodage testés (`VA-API`, `obs_x264`, `libx264 -tune film`, `hqdn3d`, `1440p60 vp09`) et les pièges YouTube, consulter [OBS, Encodage & YouTube](encodage-video-obs-et-youtube.md) et le guide [Capture OBS & Upload YouTube](../how-to/capture-obs-et-upload-youtube.md).

L'ancien enregistreur custom CDP (`Page.captureScreenshot` → `ffmpeg image2pipe`, ~5× plus lent que temps réel et sans audio) a été remplacé par une orchestration complète d'**OBS Studio** (`obs-websocket v5` sans dépendance npm) :

- **Isolation totale de la configuration** : OBS démarre dans un `XDG_CONFIG_HOME` éphémère (port WebSocket libre + authentification SHA-256) sans jamais toucher la configuration personnelle de l'utilisateur.
- **Capture GPU zero-copy & arrière-plan** : Chrome visible `--app` (Vulkan GPU, `--disable-backgrounding-occluded-windows`) est capturé via `xcomposite_input` en `1920×1080@60 CFR` (`ffmpeg_vaapi_tex` `VBR 12 000 / maxrate 16 000 kbps`, standard YouTube `1080p60 SDR`), puis abaissé derrière la fenêtre active (`BACKGROUND=1` par défaut en mode replay) sans perte de FPS ni fuite des fenêtres de premier plan.
- **Audio 100 % isolé** : un sink virtuel PipeWire (`pactl load-module module-null-sink`) dédié à `PULSE_PROP=application.name=IronBastionRec` capture exclusivement le synthétiseur WebAudio du jeu en `AAC 48 kHz stéréo` (volume forcé à `100 %`, zéro micro ni notification système).
- **Synchro Frame 0 & remux sans perte** : la lecture du replay est déclenchée via `loadReplayFromUrl` après précompilation Wave-2 et confirmation `OBS_WEBSOCKET_OUTPUT_STARTED` ; le conteneur `.mkv` crash-safe est remuxé sans ré-encodage vers `.mp4 +faststart`, puis vérifié par `ffprobe`, `volumedetect -vn` (`~0.3 s`) et `SaveSourceScreenshot`.

| Pipeline (workstation Intel Iris Xe)                            |        Résolution & Cadence        |                  Audio                   |                  Débit / Poids                  |             Drops / CPU OBS             |           Parité 12 métriques            |
| :-------------------------------------------------------------- | :--------------------------------: | :--------------------------------------: | :---------------------------------------------: | :-------------------------------------: | :--------------------------------------: |
| Ancien custom CDP (`captureScreenshot` → `image2pipe`)          |        `1280×720 @ 60 fps`         |                  Aucun                   |    `~336 s` (`~5×` temps réel sur `sector1`)    |            n/a (CPU saturé)             |                 `0` diff                 |
| Ancien custom realtime (`startScreencast` 1080p)                | `1920×1080 @ 20.6 fps` _(saccadé)_ |              Hack WebAudio               |         `22.3 Mb/s` (`685 Mo` campagne)         |            Effondrement iGPU            |                 `0` diff                 |
| **OBS Studio (`sector1` `CQP 24`, `BACKGROUND=1`)**             |   **`1920×1080 @ 60.0 fps CFR`**   | **`AAC 48 kHz 2ch` (`-23.4 / -4.6 dB`)** |       `32.0 Mb/s` (`275.4 Mo` / `68.9 s`)       | **`rSkip=0, oSkip=0`, CPU `1.5–2.9 %`** |     **`0` diff (`25200`, `35/35`)**      |
| **OBS Studio (`campaign` 3 secteurs `CQP 24`, `BACKGROUND=1`)** |   **`1920×1080 @ 60.0 fps CFR`**   | **`AAC 48 kHz 2ch` (`-22.6 / -4.6 dB`)** |       `31.4 Mb/s` (`962.5 Mo` / `4m17s`)        | **`rSkip=0, oSkip=0`, CPU `1.3–3.0 %`** | **`0` diff (`92900`, `131/131`, `3/3`)** |
| **OBS Studio défaut (`VBR 12000 / 16000`, `BACKGROUND=1`)**     |   **`1920×1080 @ 60.0 fps CFR`**   |           **`AAC 48 kHz 2ch`**           | **`~12.1 Mb/s` (`-64 %`, ~`385 Mo` / `4m17s`)** | **`rSkip=0, oSkip=0`, CPU `1.5–3.0 %`** |               **`0` diff**               |

---

## 3. Démarrage Progressif, Splash Screen & Attract-Mode

```mermaid
flowchart TD
  H["HTML + CSS inline #splash-screen\n(< 170ms Desktop / < 380ms Redmi)"] --> P["importmap statique + modulepreload\n+ prefetch replays/campaign.ibr2"]
  P --> G["createGraphicEngine()\nLUT nuages / bruit / horizon 360°"]
  G --> W["buildWorldEntities()\nS2/S3 & Boss masqués par défaut"]
  W --> A["Attract-Mode silencieux\n(campaign.ibr2 en boucle)"]
  A --> F["1ère Frame WebGL2 (33-43 shaders)\n+ #start-screen actif (TTI)"]
  F --> B["Vague 2 asynchrone (+250ms)\nPrécompilation S2/S3/Boss en lots"]
```

### Optimisations Boot Mesurées (Zéro Changement Visuel)

Le profiling initial (`task perf:boot`) a mis en évidence 4 goulots synchrones avant la 1ère frame :

1. **Waterfall ES Modules (`index.html`)** : remplacement du `await fetch(HEAD)` bloquant par un `<script type="importmap">` statique, `10` `<link rel="modulepreload">` sur les branches profondes et un `fetch('replays/campaign.ibr2')` lancé dès le `<head>`.
2. **Nuages procéduraux (`src/graphics/environment.js`)** : `buildCloudNoiseTexture(512)` appelait `Math.sin/cos` et allouait `[x, y]` `7.34M` fois pour seulement `6,164` sommets uniques. Remplacé par des tables `Float32Array(period * period * 2)` bit-à-bit identiques (**`-500 à -545 ms`**).
3. **Textures PBR & Panorama 360° (`src/core/math.js`, `src/graphics/backdrop.js`)** : cache LUT par période dans `tileNoise2D` et inversion de boucle (colonne `az` externe + tuples RGB statiques zéro-alloc) dans `buildHorizonPanoramaTexture` (**`-250 à -450 ms`**).
4. **Compilation GPU en 2 vagues (`src/graphics/GraphicEngine.js`, `src/main.js`)** : `renderer.compile(scene, camera)` compilait tous les objets cachés de la scène (`95` shaders sur Frame 1). La Vague 1 ne compile désormais que les `33–43` shaders visibles de la 1ère frame Secteur 1, puis la Vague 2 précompile par sous-graphes (`compileAsync` par lots de `16` si `KHR_parallel_shader_compile` est présent, sinon tranches synchrones bornées à un budget temps de `6 ms` suivies d'un yield `16 ms` afin d'éviter les gels de frame sur Firefox/GPU sans compilation parallèle) `250 ms` après l'affichage du menu.

### Isolation de l'Attract-Mode & Interruption Joueur

- **Silencieux derrière le menu blurré** : `state.attractMode = true` filtre dans `outboxConsumer.js` tous les événements audio, haptiques, comms, HUD, vignette et voiles de transition ; `loop.js` saute `hud.updateHud()` ; seuls les effets 3D PostFX/brouillard restent actifs.
- **Interruption propre à `0 ms`** : tout lancement de partie (`#btn-play`, `1–6`, `Enter`, Gamepad `Start`) appelle `replay.stopReplay()` avant `rawStartMission()` — remet à zéro `padX/padY/padBoost/padBrake/fireHeld/rmbHeld/keys` (zéro drift résiduel), restaure `state.rng = null` et `autoFire`, puis `sector.resetAllCorridorScenery()` replace tous les décors S1/S2/S3 à leur position initiale exacte.

### Relevés Empiriques A/B (`task perf:boot` — Avant vs Après)

| Cible & Métrique                                  |        Avant Cold         |    Après Cold (No-Cache)    |     Après Warm (Cache)      |
| :------------------------------------------------ | :-----------------------: | :-------------------------: | :-------------------------: |
| **Desktop Vulkan — Splash / FCP**                 | `268 ms` _(menu inactif)_ |       **`143.6 ms`**        |       **`168.5 ms`**        |
| **Desktop Vulkan — `createGraphicEngine`**        |        `1055.5 ms`        | **`371.6 ms`** (`-64.8 %`)  |       **`321.4 ms`**        |
| **Desktop Vulkan — Shaders Frame 1**              |           `95`            |    **`43`** (`-54.7 %`)     |          **`43`**           |
| **Desktop Vulkan — 1ère Frame WebGL2 + TTI**      |        `2076.7 ms`        | **`1649.8 ms`** (`-20.6 %`) |       **`1498.4 ms`**       |
| **Redmi Note 13 Pro+ 5G — `createGraphicEngine`** |        `1790.7 ms`        | **`922.0 ms`** (`-48.5 %`)  |       **`787.8 ms`**        |
| **Redmi Note 13 Pro+ 5G — Shaders Frame 1**       |           `85`            |    **`58`** (`-31.8 %`)     |    **`33`** (`-61.2 %`)     |
| **Redmi Note 13 Pro+ 5G — 1ère Frame + TTI**      |        `3708.4 ms`        |       **`3556.0 ms`**       | **`2836.1 ms`** (`-23.5 %`) |

---

## 4. Audit Approfondi Boot, Premières Frames & Clic `#btn-play` (2026-11-25)

Avec l'ajout des systèmes PBR avancés (AO 3 couches, ombres statiques périodiques 355 m + PCF Poisson, Water VFX, Shadow Inspector `F6` et 3 secteurs complets), une régression ressentie sur le **temps de chargement** et les **premières dizaines de frames** a été mesurée empiriquement (`task perf:boot:adb`) sur **Desktop Vulkan (Intel Iris Xe RPL-U)** et **Redmi Note 13 Pro+ 5G (ARM Mali-G610 MC4, Chrome Android)** au commit `8449812`.

```mermaid
flowchart LR
  IO["1. IO / ES Modules\n104 req · 3 108 KB\n1015 ms PC / 1365 ms Redmi"] --> CPU["2. CPU Boot Synchrone\nTextures + Env + 3 Secteurs\n629 ms PC / 1542 ms Redmi"]
  CPU --> F0["3. Frame 0 WebGL2\n36-44 progs · onFirstUse\n277 ms PC / 2784 ms Redmi"]
  F0 --> W2["4. Wave 2 Shaders\nKHR_parallel=false · Groups boss\n+62 progs · gels 74 ms PC / 793 ms Redmi"]
  W2 --> PLAY["5. Clic #btn-play\nSoundEngine.init + 2 progs tardifs\n80 ms PC / 107 ms Redmi"]
```

### Cartographie Complète des Ressources (Baseline `8449812`, Cold No-Cache)

| Dimension / Phase                    |                                Desktop Vulkan (`HIGH`, Cold)                                 | Desktop Vulkan (`HIGH`, Warm)  |             Redmi Note 13 Pro+ 5G (`MOBILE`, Cold)              |
| :----------------------------------- | :------------------------------------------------------------------------------------------: | :----------------------------: | :-------------------------------------------------------------: |
| **FCP (Splash visible)**             |                                           `332 ms`                                           |            `108 ms`            |                            `408 ms`                             |
| **IO / Réseau (`lastResourceEnd`)**  |                            `1 015.4 ms` (`104` req, `3 107.8 KB`)                            |           `771.1 ms`           |             `1 364.5 ms` (`104` req, `3 107.8 KB`)              |
| ↳ Répartition IO                     | `three.js 1 341 KB`, `bgmData 400 KB`, `replay 147 KB`, `9 debug 159 KB`, `10/102 preloaded` |              idem              |                              idem                               |
| **CPU `createGraphicEngine`**        |                            `484.9 ms` (`tex 241.5`, `env 188.3`)                             |           `414.6 ms`           |      `1 218.6 ms` (`env 477.8`, `tex 377.2`, `ctx 162.1`)       |
| **CPU `buildWorldEntities`**         |                               `143.7 ms` (3 secteurs + 3 boss)                               |           `114.6 ms`           |                `323.2 ms` (3 secteurs + 3 boss)                 |
| **Frame 0 (`f=0`)**                  |                          **`276.6 ms`** (`44` progs, bake `3.6 ms`)                          |  **`121.8 ms`** (`44` progs)   |         **`2 783.7 ms`** (`36` progs, bake `125.7 ms`)          |
| **TTI (`firstFrameReadyMs`)**        |                                       **`1 953.8 ms`**                                       |        **`1 459.1 ms`**        |                        **`5 780.4 ms`**                         |
| **Wave 2 (`f=1..48`, `dt ≥ 22 ms`)** |                               `10` spikes (max **`74.5 ms`**)                                | `7` spikes (max **`82.6 ms`**) |       **`20` spikes** (**`429 + 396 + 272 + 792.8 ms`**)        |
| **Clic `#btn-play`**                 |                          **`79.9 ms`** (`SoundEngine.init 64.7 ms`)                          |         **`85.9 ms`**          | **`106.5 + 70.7 + 40.3 ms`** (`SoundEngine 59 ms` + `+2` progs) |
| **RAM (JS Heap)**                    |                                       `39.9 → 48.1 MB`                                       |        `62.5 → 77.7 MB`        |                 `45.2 MB` (`181.7 ms` GC pause)                 |
| **`KHR_parallel_shader_compile`**    |                                         **`false`**                                          |          **`false`**           |                           **`false`**                           |

### Les 5 Causes Racines Identifiées

1. **`WebGLProgram.onFirstUse` + `checkShaderErrors = true` (`3.53 s` cumulés sur Redmi, `422 ms` sur Desktop)** : par défaut, `THREE.WebGLRenderer.debug.checkShaderErrors` vaut `true`. Lors du premier `draw` de chaque programme, Three.js exécute `gl.getProgramInfoLog()`, `gl.getShaderInfoLog()` ×2 et `gl.getProgramParameter(LINK_STATUS)` de manière synchrone, forçant un stall CPU↔GPU sur chacun des `106–111` programmes.
2. **Granularité trop grossière de la Wave 2 quand `KHR_parallel_shader_compile = false`** : sur Mesa Vulkan comme sur Mali-G610, `KHR_parallel_shader_compile` est indisponible. Le fallback `precompileTargetsSyncBudget` appelait `renderer.compile(target)` sur des **Groups entiers** (`boss.root`, `canyonBoss.root`, `boaBoss.root`), compilant **`+17` à `+24` programmes d'un seul coup** dans une unique frame (d'où les gels de `48–74 ms` PC et la saturation du compilateur Mali sur `f=17..20` : `429 + 396 + 272 + 792.8 ms`).
3. **Matériaux cachés ignorés par la Wave 2** : `collectCompileTargets()` ne révélait pas temporairement les sous-meshes `visible = false` ou `InstancedMesh.count === 0`. Résultat : `2–3` shaders du Secteur 1 restaient non compilés et déclenchaient un stutter tardif en jeu (`f=47` PC `74.5 ms`, clic `#btn-play` `f=61` Redmi `106.5 ms`).
4. **Initialisation WebAudio synchrone sur le clic `#btn-play` (`64.7 ms` PC / `59.0 ms` Redmi)** : `SoundEngine.init()` exécutait sur la frame du clic `new AudioContext()` + génération JS de `150k` samples bruit/snare + `120k` samples d'IR réverb stéréo (`Math.pow` ×120k + partitionnement FFT `ConvolverNode`) + création des bus pour les 6 musiques.
5. **IO & CPU synchrone sur les 3 secteurs (`1 015–1 365 ms` IO + `629–1 542 ms` CPU)** : seulement `10/102` modules dans `<link rel="modulepreload">`, `9` modules debug/inspecteur (`158.8 KB`) et `4` fichiers `bgmData` (`400.1 KB`) chargés statiquement, ainsi que toutes les textures et décors S1/S2/S3 construits avant `f=0`.

### Feuille de Route & Résultats Empiriques `B0 → B4` (`perf/boot-first-frames`)

- **`B0` (Observabilité)** : enrichissement de `scripts/profile_boot.mjs` et ajout de `task perf:boot:adb` (chronologie ~75 frames, spikes Wave 2, clic Play + CPU V8 dédié, ventilation IO, RAM & VRAM `auditVram()`).
- **`B1` (Shaders & Premières Frames)** : `renderer.debug.checkShaderErrors = false` hors `?shaderDebug=1` / `?shadowDebug=1`, éclatement des cibles Wave 2 en **meshes feuilles dédupliqués par signature matériau** (`expandUniqueMaterialTargets`), prise en compte de `speedLines` et des variantes de débris, et pacing verrouillé sur `requestAnimationFrame` (`1` shader/2 frames sur `MOBILE`, `2` shaders/frame sur Desktop, cache-hits déjà compilés en `f=0` empaquetés sans sleep inutile).
- **`B2` (Clic `#btn-play`)** : pré-calcul pur-JS `SoundEngine.prewarmBuffers()` (bruit, crackle, snares, IR réverb stéréo en `Float32Array` sans `AudioContext` sur écran titre), initialisation paresseuse des bus BGM S2/S3 (`_ensureScoreTrackBuses`), attachement différé du `ConvolverNode.buffer` (FFT hors frame de clic) et pré-init `AudioContext` sur `pointerdown` du menu.
- **`B3` (IO / Réseau & Lazy Debug/BGM)** : suppression des imports statiques des **9 modules debug/inspecteur** (`158.8 KB`, chargés dynamiquement sur `F2/F4/F5/F6` ou `?capture=1`/`?shadowInspector=1`/`?st4d=1`/`?analysis=1`/`?reveal=`, ce qui libère aussi **`3.81 MB` de géométries VRAM** inutilisées de `st4dDebugOverlay` au boot), chargement dynamique de `src/audio/level2BgmData.js` (**`224.0 KB`**) à l'entrée Secteur 2 (`ensureLevel2Scores()`), et passage de `10` à **`37` `<link rel="modulepreload">`** sur les feuilles profondes PostFX/gameplay/graphics dans `index.html`.
- **`B4` (CPU Boot & VRAM Mobile)** : `tileNoise2D` (tableau LUT direct sans `Map.get` + bitmask pow2, ISO bit-à-bit), `computeHeightFieldAO` (offsets `Int32Array` aplatis + bitmask pow2, ISO bit-à-bit), `sampleTileableWorleyEdge` & `createSobelTextures` (distance carrée `d2` + `Math.sqrt` sans `Math.hypot`), et résolution procédurale adaptée sur preset `MOBILE` (`128×128` textures PBR, `256×256` nuages, `512×64` horizon 360° — **`-9.68 MB` VRAM** et **`-60 %` CPU `createGraphicEngine`** sur Redmi).

| Cible & Métrique (`task perf:boot:adb`, Cold No-Cache)           |                    Avant (`8449812` Baseline A)                    |          Après `B0+B1+B2`          |                                Après `B0→B4` (Final)                                |          Gain Total (`A → B4`)          |
| :--------------------------------------------------------------- | :----------------------------------------------------------------: | :--------------------------------: | :---------------------------------------------------------------------------------: | :-------------------------------------: |
| **IO / Réseau (PC & Redmi)**                                     | `104 req · 3 107.8 KB` (`dbg 159 KB / 9f`, `bgm 400 KB`, `10 pre`) |                idem                |         **`92 req · 2 719.7 KB`** (`dbg 0 KB / 0f`, `bgm 176 KB`, `37 pre`)         | **`-12 req` · `-388.1 KB` (`-12.5 %`)** |
| **Desktop Vulkan (`HIGH`) — `NetEnd` Cold / Warm**               |                 `960.3 – 1 015.4 ms` / `771.1 ms`                  |      `933.3 ms` / `834.6 ms`       |                             **`826.5 ms` / `723.4 ms`**                             |        **`-13.9 %` à `-18.6 %`**        |
| **Desktop Vulkan (`HIGH`) — Wave 2 max spike**                   |              `84.6 ms` (`f=14`, `9` spikes `≥ 22 ms`)              |        `25.3 ms` en Wave 2         |  **`23.7 ms`** en Wave 2 (`0` spike Wave 2 `≥ 25 ms`, `f=53: 56.4 ms` = CDP stop)   |          **`-72.0 %` Wave 2**           |
| **Desktop Vulkan (`HIGH`) — Clic `#btn-play` / Steady**          |               `71.8–85.9 ms` / `16.8 avg · 29.9 max`               |     `69.5 ms` / `16.7 · 18.7`      |                        **`67.0 ms` / `16.7 avg · 19.2 max`**                        |        **`-22 %` / 60 FPS lock**        |
| **Desktop Vulkan (`HIGH`) — GPU VRAM (`auditVram`)**             |                     `48.16 MB` (`Geo 8.30 MB`)                     |             `48.14 MB`             |                           **`44.34 MB`** (`Geo 4.48 MB`)                            |        **`-3.82 MB` (`-7.9 %`)**        |
| **Redmi Note 13 Pro+ 5G (`MOBILE`) — `createGraphicEngine`**     |                       `1 218.6 – 1 661.1 ms`                       |            `1 153.7 ms`            |                   **`489.4 ms`** (`env 177.9 ms`, `tex < 130 ms`)                   |        **`-59.8 %` à `-70.5 %`**        |
| **Redmi Note 13 Pro+ 5G (`MOBILE`) — CPU `boot()` total**        |                       `1 401.2 – 1 896.9 ms`                       |            `1 325.7 ms`            |                                   **`699.5 ms`**                                    |        **`-50.1 %` à `-63.1 %`**        |
| **Redmi Note 13 Pro+ 5G (`MOBILE`) — Frame 0 (`f=0` / bake)**    |                   `2 783.7 ms` (`bake 125.7 ms`)                   |    `938.9 ms` (`bake 22.9 ms`)     |                           **`576.0 ms`** (`bake 18.4 ms`)                           |     **`-79.3 %` (`bake -85.4 %`)**      |
| **Redmi Note 13 Pro+ 5G (`MOBILE`) — TTI (`firstFrameReadyMs`)** |             `5 780.4 ms` _(cold launcher: `7 661 ms`)_             |       `2 987.9 – 3 811.5 ms`       |                                  **`3 057.0 ms`**                                   |        **`-47.1 %` à `-60.1 %`**        |
| **Redmi Note 13 Pro+ 5G (`MOBILE`) — Wave 2 max spike**          |           **`667.3 – 792.8 ms`** (`12` spikes `≥ 50 ms`)           | `77.7 – 85.7 ms` (`4–6` `≥ 50 ms`) | **`38.7 ms`** en Wave 2 (**`0` spike Wave 2 `≥ 50 ms`** ! `f106: 90 ms` = CDP stop) |       **`-94.2 %` à `-95.1 %`!!**       |
| **Redmi Note 13 Pro+ 5G (`MOBILE`) — GPU VRAM (`auditVram`)**    |                `28.69 MB` (`Tex 16.85 / Geo 8.30`)                 |             `28.69 MB`             |                       **`19.01 MB`** (`Tex 10.98 / Geo 4.49`)                       |       **`-9.68 MB` (`-33.7 %`)**        |

- **Lazy chunking production (`dist/`)** : le lecteur replay style VLC (`src/ui/replayBar.js`) est chargé exclusivement par `import()` dynamique à l'ouverture d'un replay (`assets/replayBar-*.js`, `4.3 KiB` brotli, absent de `mainPreloads` → `0` requête ajoutée au boot). L'accès produit depuis `#start-screen` (`WATCH LAST REPLAY`, `IMPORT .IBR2`) et `#end-screen` (`WATCH REPLAY`, `SAVE .IBR2`, `IMPORT .IBR2`) est vérifié bout-en-bout sur le bundle prod Rolldown via `task replay:verify:prod`.

### Étape `B5` — Bundle Production Rolldown, Cache `immutable` & Pré-Compression `.br`/`.gz` ([ADR-0008](../adr/0008-prod-bundle-rolldown-immutable-cache-o2switch.md))

Pour éliminer le coût résiduel du waterfall ESM (~120 requêtes JS) et des assets non compressés sur o2switch tout en préservant `task play` en ESM natif zéro-build en local, `task build:prod` génère `dist/` via Rolldown (tree-shaking Three.js, minification JS/CSS, split `vendor-three` + `SoundEngine`, `11` chunks lazy, pré-compression Brotli q11 / Gzip 9 incl. `sectors.gi.bin`, copie directe des `replays/*.ibr2` déjà gzippés sans double compression, cache `immutable` 1 an).

| Métrique (Chrome Headless Vulkan live, localhost Cold) | Direction opt. | Avant (Dev ESM natif) | Après (Prod `dist/`) |                 Gain                  |     Verdict     |
| :----------------------------------------------------- | :------------: | :-------------------: | :------------------: | :-----------------------------------: | :-------------: |
| **`moduleEvalStartMs`**                                |      `↓`       |     `1 023.8 ms`      |    **`179.1 ms`**    |      **`-82.5 %` (`-844.7 ms`)**      | Progression (+) |
| **`firstFrameReadyMs`**                                |      `↓`       |     `1 896.3 ms`      |    **`888.6 ms`**    |     **`-53.1 %` (`-1 007.7 ms`)**     | Progression (+) |
| **Requêtes HTTP boot (total / JS / CSS)**              |      `↓`       |    `131 / 123 / 3`    |   **`9 / 3 / 1`**    | **`-93.1 %` / `-97.6 %` / `-66.7 %`** | Progression (+) |
| **Payload brut transféré boot**                        |      `↓`       |     `3 712.8 KB`      |   **`2 056.9 KB`**   |             **`-44.6 %`**             | Progression (+) |

### Étape `B6` — Migration 100 % Binaire `IBR2` / `IBT1` & Élimination des JSON Replays ([ADR-0013](../adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh.md))

Le dernier reliquat JSON chargé au boot (l'ancien `campaign.replay.json`, `143,9 Ko` brut / `41,4 Ko` gzip) ainsi que les 3 replays sectoriels et les traces `F5` (`*.trace.json`) ont été unifiés sur `IBR2` (`replays/*.ibr2`) et `IBT1` (`replays/*.trace.bin`) avec whitelist `.htaccess` stricte (`^replays/[a-z0-9_-]+\.ibr2$` = `200`, tout autre `*.ibr2` = `403`).

| Métrique (A/B `main @ v0.6.0` → `IBR2/IBT1`)    | Sens |        Avant (JSON)        |          Après (Binaire)           |                Gain                 |     Verdict     |
| :---------------------------------------------- | :--: | :------------------------: | :--------------------------------: | :---------------------------------: | :-------------: |
| **Boot Attract `campaign` (brut / wire gzip)**  | `↓`  |   `143,9 Ko` / `41,4 Ko`   |       **`17,9 Ko`** `.ibr2`        | **`-87,6 %` brut / `-56,8 %` wire** | Progression (+) |
| **Total `dist/replays/` (4 étalons)**           | `↓`  | `260,1 Ko` (+ `.br`/`.gz`) |   **`36,5 Ko`** (0 double-gzip)    |            **`-86,0 %`**            | Progression (+) |
| **Sidecars IA `F5` (`replays/*.trace.*`)**      | `↓`  |      `186,8 Ko` JSON       |       **`19,3 Ko`** (`IBT1`)       |            **`-89,7 %`**            | Progression (+) |
| **Décodage `campaign` (`gunzip+decode`, sync)** | `↓`  |  `1,02 ms` (`JSON.parse`)  |       **`0,57 ms`** (`IBR2`)       |            **`-44,1 %`**            | Progression (+) |
| **Seek froid S3 (`t=8314`) sur Redmi Brave**    | `↓`  |  Simulation `8 314` ticks  | **`39,7 ms` (`0` tick, CP 192 o)** |           **`-99 %` CPU**           | Progression (+) |
| **Parité WebGL2 live (`task replay:verify`)**   | `↑`  |         `4/4` PASS         | **`4/4` PASS (`0` diff, `0` err)** |                 `=`                 |   Neutre (=)    |

### Étape `B7` — Optimisation Boot `v0.10.0` (`O0 → O6`) & Garde-Fous CI Anti-Régression

Suite à l'ajout des systèmes visuels `v0.7 → v0.10` (IBGI v2, Pyrotechnie PBR volumétrique, Reflets 360° Arwing, Panorama nuages 360° et Three.js r187), le boot avait régressé (`buildWorldEntities` doublé à `289–294 ms`, `createGraphicEngine` à `390–397 ms`, `107` modules JS non préchargés, spike JS `57.2 ms` de `prewarmBuffers()`). Six lots sans régression visuelle ont ramené CPU/TTI sous contrôle et verrouillé la CI :

- **`O0`** : restauration des exports compat de `scripts/lib/adb_cdp.mjs` + mode `--dist`, séparation `NetEnd(preTTI)` et `--check-budgets` dans `scripts/profile_boot.mjs` (`task perf:boot:dist`).
- **`O1`** : réutilisation directe de `SHIP_HITBOX_PARTS` et précalcul SSOT `BOSS_AUTO_HITBOXES` (3 boss) via `task hitboxes:sync` (`-110 à -138 ms` dans `buildWorldEntities`, suppression de `obbFitter`/`arwingHitboxes`/`bossHitboxes` du graphe boot).
- **`O2` & `O3`** : LUT pow2 + `d² < r²` sur les 3 textures pyro (`pyroVfx.js`), tables d'axes `buildCloudNoiseTexture` (`environment.js`), boucle scalaire `buildHorizonPanoramaTexture` (`backdrop.js`), `buildTileFbm2DField` partagé + hoisting `computeHeightFieldAO` + `DataTexture` (`flipY=true`) dans `textures.js` (`-92 à -168 ms` dans `createGraphicEngine`, parité pixel ISO).
- **`O4`** : `SoundEngine.prewarmBuffersAsync()` time-slicé (`< 3 ms`/tranche, tolérant au clic `#btn-play` immédiat) supprimant les `57.2 ms` bloquants sur le thread principal. Note : en profil Chrome vierge (`Cold`), le processus GPU peut encore bloquer `f2/f3` sur la barrière swapchain (`RasterImplementation::Finish`) pendant la compilation initiale des 43 pipelines Vulkan (`0` spike en `Warm`).
- **`O5`** : synchronisation automatisée des `145` `<link rel="modulepreload">` dans `index.html` (`task boot:preload:sync`), Google Fonts non-bloquant (CSP-safe), `loading="lazy"` sur `#brief-preview-img`.
- **`O6`** : garde-fous CI bloquants : vérificateur d'imports ESM sur tous les `scripts/*.mjs` (`scripts/check_script_imports.mjs` dans `task check`), `task hitboxes:check` + `task boot:preload:check` dans `qa-static`, et `task boot:budget` (`scripts/check_boot_budgets.mjs`) dans `build-docs` après `task build:prod`.

| Métrique (Desktop Vulkan `HIGH`, `v0.10.0`) | Sens | Avant Cold (`dist/`) | Après Cold (`dist/`) | Avant Warm (`dist/`) | Après Warm (`dist/`) | Verdict |
| :------------------------------------------ | :--: | :------------------: | :------------------: | :------------------: | :------------------: | :-----: |
| **FCP / Splash**                            | `↓`  |   `288 / 189.8 ms`   |   **`240 / 168.3 ms`** |    `68 / 49.4 ms`    |    **`56 / 42.1 ms`** | Progression (+) |
| **CPU `createGraphicEngine`**               | `↓`  |      `396.6 ms`      |    **`298.0 ms`**    |      `393.0 ms`      |    **`225.0 ms`**    | Progression (+) |
| **CPU `buildWorldEntities`**                | `↓`  |      `294.0 ms`      |    **`155.5 ms`**    |      `242.3 ms`      |    **`131.5 ms`**    | Progression (+) |
| **TTI (`firstFrameReadyMs`)**               | `↓`  |     `1 356.1 ms`     |   **`1 122.3 ms`**   |      `923.2 ms`      |    **`569.7 ms`**    | Progression (+) |
| **Dev ESM `TTI` (Cold / Warm)**             | `↓`  | `2 259.7 / 1 948.5 ms` | **`1 988.3 / 1 759.8 ms`** | — | — | Progression (+) |
| **Spikes Pre-Play ≥ 50 ms no-CDP (Warm)**   | `↓`  |          —           |          —           |         `0`          |  **`0` (`max 26.2 ms`)** | Neutre (=) |
