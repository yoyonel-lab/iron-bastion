# ADR-0011 : Enregistrement Humain Live, File Tick-Boundary & Format Binaire Compact `IBR2`

- **Statut** : Accepté
- **Date** : 2026-12-01
- **Portée** : `src/core/rng.js`, `src/core/replayFormat.js`, `src/core/sectorCheckpoint.js`, `src/core/tickInputQueue.js`, `src/core/commandBus.js`, `src/core/sessionFsm.js`, `src/gameplay/sectorCheckpointRuntime.js`, `src/gameplay/photoMode.js`, `src/app/replaySeek.js`, `src/app/replayController.js`, `src/app/replayRecorder.js`, `src/app/replaySession.js`, `src/app/appController.js`, `src/app/outboxConsumer.js`, `src/app/loop.js`, `src/audio/SoundEngine.js`, `src/audio/AudioEngine.js`, `src/ui/replayBar.js`, `src/ui/replayFileIo.js`, `src/ui/pauseMenu.js`, `src/ui/sectorBanner.js`, `src/ui/startScreen.js`, `src/ui/endScreen.js`, `src/ui/uiShell.js`, `src/ui/menuNav.js`, `src/main.js`, `src/app/debugApi.js`, `scripts/verify_live_replay.mjs`, `scripts/verify_audio_sync.mjs`, `scripts/verify_seek_checkpoints.mjs`, `scripts/verify_replay_prod.mjs`

## 1. Contexte & Problème

La faisabilité Phase 0 avait démontré qu'un replay 60 Hz piloté par entrées + PRNG Mulberry32 seedé atteignait `100.0000 %` de parité bit-à-bit sur les 6 phases de campagne (`15 288` ticks), mais 3 verrous empêchaient encore d'enregistrer et rejouer une **vraie partie humaine** :

1. **PRNG live non seedé** : `startMission()` humain laissait `state.rng = null` (`Math.random()`).
2. **Mutations asynchrones hors frontière de tick** : les événements DOM clavier/souris, PointerEvent tactiles et le polling manette (120 Hz / 240 Hz rAF) invoquaient directement `pressBankButton`, `triggerBarrelRoll`, `releaseHomingLock`, `triggerNovaBomb`, `skipTransition` entre deux ticks `60 Hz`, rendant le résultat dépendant du timing OS/rAF.
3. **Absence de format compact versionné & dérive de quantification** : sans format binaire compact et sans quantification à l'ingestion (*quantize-on-ingest*), l'arrondi `Int16` d'un stick analogique ou souris au moment de l'export provoquerait une divergence papillon au replay.

## 2. Décision

### 2.1 Seed CSPRNG systématique & Budget Débris Figé

À chaque `startMission()` humain (hors attract-mode / replay), `replayRecorder.beginHumanRun()` génère `runSeed = generateRunSeed()` (`crypto.getRandomValues`, `uint32` non nul), installe `installDeterministicRng(state, runSeed)` (`Mulberry32` isolé gameplay/VFX) et fige `state.debrisBudgetMode` (`'desktop'` | `'mobile'`) dans l'en-tête du run pour préserver la parité cross-device.

### 2.2 File d'Actions Tick-Boundary (`src/core/tickInputQueue.js`) & Quantize-on-Ingest

- Un hook dédié `loop.setTickInputHandler(fn)` s'exécute en tête de `executeSingleTick()`, avant `beforePhysicsStep` (évitant tout conflit avec `replayController` ST4D/attract-mode).
- Tous les adaptateurs (`keyboardMouse.js`, `touchControls.js`, `gamepad.js`) poussent leurs transitions combat dans `tickInputQueue` (paramètre optionnel pour 100 % rétrocompatibilité des tests unitaires isolés).
- `commitLiveTick()` résout les axes continus (`steerX/Y`, `bank`, `boost`, `brake`), les quantifie (`Int16 ±32767` / `Uint8 0..255`), puis écrit la **valeur déquantifiée exacte** dans `state.tickInput` (lu par `resolveSteerInput`, `resolveBankInput`, `cameraRig.stepThrustAndSpeed`) sans muter `keys`. Live et replay consomment ainsi exactement les mêmes flottants IEEE-754 (`0` effet papillon).
- Les cas limites réels sont capturés explicitement dans le bitmask `LIVE_FLAG` (`Uint16`) : clic droit bref `< 220 ms` (promu en `BOMB` au tick boundary), double-tap `bankTap` (promu en `ROLL_L`/`ROLL_R`), `RETRY_SECTOR`, et `CANCEL_INPUTS` (annulation silencieuse sur Pause/Photo/Blur pendant un lock-on actif sans faux tir missile homing au replay).

### 2.3 Format Binaire Compact Versionné `IBR2` + `CompressionStream('gzip')` (`src/core/replayFormat.js`)

> **Spécification normative complète (RFC & Kaitai Struct)** : voir [Format Binaire IBR2](../reference/format-binaire-ibr2.md), `docs/specs/ibr2.ksy`, `docs/specs/ibr2_sector_checkpoint.ksy` et `docs/specs/ibr2-meta.schema.json`.

- **RAM live** : stockage Structure-of-Arrays (SoA) pré-alloué (`Int16Array`/`Uint8Array`/`Uint16Array`, `8 o/tick`, `~144 Ko` pour 5 min, zéro allocation par tick, croissance ×2 amortie).
- **Stockage / Export (`IBR2`)** : en-tête fixe `32 o` LE (`magic='IBR2'`, `version=2`, `headerFlags`, `startLevel`, `tickHz=60`, `seed`, `totalTicks`, `buildHash` FNV-1a, `metaLen`, `crc32` IEEE-802.3) + métadonnées JSON UTF-8 + colonnes SoA (`sx`/`sy` encodés en delta 16-bit split `hi`/`lo`, `boost`, `brake`, `flags` split `hi`/`lo`), compressées nativement via `CompressionStream('gzip')` (auto-détection `0x1f 0x8b` et garde anti-zip-bomb `16 Mo` au décodage).

### 2.4 Synchronisation WebAudio MIDI sur `simTime` (`src/audio/SoundEngine.js`, `src/ui/replayBar.js`)

- **Ancrage & curseurs dérivés de `simTime` / `_bgmLogical`** : lorsque `simTimeSec` est fourni, `_updateSyncedMidiScore()` ancre `st.loopStart = now - songTimeSec / speedMul` (supporte `loopStart < 0` après déverrouillage tardif ou seek) et repositionne les curseurs MIDI par recherche binaire `O(log N)` (`lowerBoundMidiTick`) sur changement de piste, changement de vitesse, reprise de pause ou dérive circulaire `> 45 ms`. En absence de `simTimeSec` (`bgm.html`), le mode libre `ctx.currentTime` reste 100 % rétrocompatible.
- **Flush sans clic & Fast-Forward silencieux** : chaque enveloppe active de note BGM est suivie sans allouer de `GainNode` supplémentaire et coupée proprement (`cancelScheduledValues` + ramp `12 ms`) sur `flushBgmVoices()` (pause, seek, changement de piste ou `speedMul > 2`). À `0.5×` et `2×`, le tempo et les durées MIDI s'adaptent sans altérer la hauteur ; au-delà (`4×`, `fastForwardMuted`) et en seek silencieux (`setSilentSeek` + `outboxConsumer.flushSilentBgm`), l'audio est coupé (`0` voix active, `0` drop) tandis que `_bgmLogical` suit exactement `simTime`, puis se ré-ancre instantanément au retour `<= 2×`.
- **Préchargement Secteur 2 zéro dérive** : `ensureLevel2Scores()` est attendu avant le tick `0` sur tout replay (`launchReplayMode`, `replayController`, `replayRecorder`) et déclenché en arrière-plan dès l'entrée Boss S1 en jeu live, avec recalcul exact dans `_hydrateScoreState()` en filet de sécurité.
- **Barre de contrôle Replay 0-console (`src/ui/replayBar.js`)** : montée uniquement en mode `?replay=...` (0 empreinte en `task play`), exposant timeline interactive (`#replay-scrubber`), saut direct `S1`/`S2`/`S3`, Export/Import `.ibr2`, déverrouillage Audio, Pause/Play, vitesses `0.5×`/`1×`/`2×`/`4×`, Restart et télémétrie live `Δ ms` / `FF-MUTE`.

### 2.5 Mini-Checkpoints Frontières de Secteur (`192 o < 200 o`) & Seek Chunké (`src/core/sectorCheckpoint.js`, `src/gameplay/sectorCheckpointRuntime.js`, `src/app/replaySeek.js`)

- **Format binaire fixe `192 o` (`SECTOR_CHECKPOINT_BYTES = 192`)** : capture uniquement les scalaires de report aux frontières S1/S2/S3 (tick, niveau, FSM, score, shield, boost, bombs, weaponTier, états PRNG `rng`/`vfxRng` exacts via `getRngStates`, cinématique Float64 vaisseau, 7 PV/masque `shipDamage`, 10 compteurs `runStats`, `damageVfxTimer`, état logique `_bgmLogical`) — zéro sérialiseur de scène lourd Option C. Persisté en base64 dans `IBR2.meta.sectorCheckpoints` (100 % rétro-compatible v2, couvert par CRC32).
- **Seek silencieux avant/arrière chunké (`seekToTick` / `seekToSector`)** : saute au checkpoint frontière le plus proche `<= targetTick` (ou poursuit depuis le tick courant si avance dans le même secteur), exécute des tranches bornées (`<= 10 ms` / `<= 360` ticks par rAF) avec jeton d'annulation `jobId` (drag rapide du scrubber sans gel UI), réutilise `setSilentSeek(true)` + `flushSilentBgm()` + `resyncBgm(state.simTime)` de la Suite 3, et corrige la réinitialisation de `b.coreFireTimer` dans `initBossCombatState` pour garantir `0` divergence après redémarrage ou rewind post-boss.

### 2.6 Intégration Produit Menus, Lecteur Style VLC Lazy & Bundle Prod Rolldown (`Suite 4`)

- **Accès produit 0-URL / 0-console** : `#start-screen` expose `WATCH LAST REPLAY` (masqué par défaut si `localStorage` est vide — zéro empreinte) et `IMPORT .IBR2` ; `#end-screen` expose `WATCH REPLAY`, `SAVE .IBR2` et `IMPORT .IBR2`, tous pilotés via `CMD.REPLAY_*` sur `commandBus.js` (frontières ESLint intactes) et navigables au clavier (`Tab`/flèches) et à la manette (`D-pad`/`A`).
- **Lecteur transport style VLC (`src/ui/replayBar.js`)** : chargé dynamiquement (`import('./ui/replayBar.js')` → chunk lazy dédié `assets/replayBar-*.js`, `4.3 KiB` brotli, `0` requête au boot). Barre de seek pleine largeur avec horodatage gauche/droite (`mm:ss` … `mm:ss`), icônes vectorielles SVG sans `innerHTML` (`▶/⏸` Play/Pause, `⏮` Secteur précédent, `■` Stop/Exit vers menu titre sans reload, `⏭` Secteur suivant, `↺` Restart, chapitres `S1/S2/S3`, vitesses `0.5×–4×`, `⬇` Save `.ibr2`, `📂` Open `.ibr2`, `🔊/🔇` Audio). Sur mobile, la classe `body.replay-deck-open` masque automatiquement les contrôles tactiles de vol pour un visionnage dégagé.

### 2.7 Orchestration Session Prouvable (`src/core/sessionFsm.js`, `src/app/replaySession.js`)

- **`AppSessionFSM` (9 états / 12 configurations étendues atteignables)** : réduit l'espace implicite (`6 240` sur 8 axes cœur / `199 680` sur 12 axes UI+moteur) en un automate fermé gouvernant `TITLE_IDLE`, `TITLE_ATTRACT`, `LIVE_PLAY`, `LIVE_PAUSED`, `REPLAY_PLAY`, `REPLAY_PAUSED`, `REPLAY_ENDED`, `REPLAY_SEEKING` et `PHOTO_INSPECT`. `syncStateFromSession` est le point d'écriture unique des 3 drapeaux de session (`state.attractMode`, `state.userPaused`, `state.sessionFrozen`, verrouillé par invariant statique + model-checker BFS `< 5 ms` dans `tests/session_fsm.test.mjs`), tandis que `state.debugClockPaused` demeure le drapeau d'horloge dédié (`F6` / hooks fin & seek replay) et `loop.isSimFrozen()` conserve son `OR` de compatibilité.
- **Adaptateur Replay unifié (`src/app/replaySession.js`)** : extrait la colle JSON v1 / `IBR2` hors de `src/main.js`, résout les 5 deadlocks identifiés (voile Photo, `REPLAY_ENDED` + `▶ Play`, teardown Photo sur seek/stop/abort, reset complet retour titre, empilement `z-index: 29` sous `#pause-screen` `30` + `retrySector` démontant le replay actif), ajoute la garde `onMissionEnd` anti-pollution progression en replay (R9) et les cibles tactiles `44×44 px` `@media (pointer: coarse)` sur le deck VLC (R8).

## 3. Conséquences & Mesures Empiriques

- **Volume campagne 6 phases (`15 288` ticks / `254.8 s`)** : `122.5 Ko` brut `IBR2` → **`17.44 Ko` gzip** (`6.86×` ; extrapolation 5 min = **`20.54 Ko`** vs `343 Ko` Phase 0, soit **`16.7×` plus compact**).
- **Coût CPU capture live** : `10.30 µs/tick` en moyenne sur campagne (`0.062 %` du budget `16.67 ms`).
- **Parité prouvée (`task replay:verify:live`)** :
  - Partie humaine live DOM (clavier/souris + double-tap + lock + pause pendant lock + RMB bombe) → `IBR2+gzip` → session Chromium neuve : **`112/112` ticks (`0` divergence)**.
  - Campagne 6 phases `IBR2+gzip` → session Chromium neuve : **`15 288/15 288` ticks (`0` divergence)**.
  - Cross-device Redmi Note 13 Pro+ 5G ARM64 (`com.brave.browser` 120 Hz, preset ISO `HIGH`) → `IBR2+gzip` → Desktop x86_64 Vulkan (preset ISO `HIGH`) : **`113/113` ticks (`0` divergence)**.
- **Synchro WebAudio prouvée (`task replay:verify:audio`)** :
  - Desktop Vulkan (`HIGH`, `AudioContext` réel `running`) & Redmi Note 13 Pro+ 5G (`com.brave.browser` 120 Hz, ISO `HIGH`) : `11/11` checks PASS sur les 2 plateformes (`Δ ≤ 18 ms` en `1×`/`0.5×`/`2×`/reprise pause/retour `4×→1×`, `0` voix active & `0` drop en pause/`4×`, `level2ScoresLoaded = true` avant tick `0` sur `boss2` cut seek `startTick=3120`, `?replay=last` `0` erreur).
- **Mini-checkpoints `192 o` & Seek chunké prouvés (`task replay:verify:seek`)** :
  - Parité bit-à-bit **`0` diff** (`score`, `shield`, `runStats`, `fsm`, `shipPos`, `rng`, `vfxRng`, `bgmLogical`) sur campagne `15 288` ticks (Desktop Vulkan `8/8 PASS` + Redmi Brave 120 Hz ISO `HIGH` `8/8 PASS` + `?replay=last` Export/Import `.ibr2` OK).
  - Gains latence A/B (Sans checkpoint vs `192 o`) : seek arrière S3 `14000 → 9000` **`1 566.6 ms → 97.1 ms`** (`16.1×` Desktop) / **`4 998.6 ms → 412.8 ms`** (`12.1×` Redmi) ; saut `S3 → S2` **`632.3 ms → 2.1 ms`** (`301×` Desktop) / **`1 929.6 ms → 6.3 ms`** (`306×` Redmi) ; dérive WebAudio post-seek `Δ ≤ 7 ms`.
- **Bundle prod Rolldown & UI produit prouvés (`task replay:verify:prod`)** :
  - `mainPreloads` inchangé (`2` chunks : `vendor-three` + `SoundEngine`), `replayBar-*.js` émis en chunk dynamique lazy (`isDynamicEntry = true`, `12.6 KiB` brut / `4.3 KiB` brotli, `0` chargement au boot). Delta `main-*.js` total vs `main` (`61f9c67`) : `+13.5 KiB` brotli (`204.0 → 217.5 KiB`) pour l'intégralité des Suites 1–4 ; CSS `+124 o` brotli.
  - Parcours complet sur `dist/` (`7/7` checks PASS, `0` erreur console, validé le `2026-12-02` post-durcissement `AppSessionFSM` + `R8`/`R9`) sur **Desktop Vulkan (`1280×720` `HIGH`)** et **Redmi Note 13 Pro+ 5G (`com.brave.browser` 120 Hz ISO `HIGH`, deck `44×44 px` 1 ligne)** : boot vierge, fin de run → `SAVE .IBR2` → `WATCH REPLAY` (chargement lazy VLC deck) → seek → Stop `■` retour titre sans reload → `IMPORT .IBR2` depuis le titre → `?replay=last`.
- **Couverture QA & Sécurité Adversarial/Fuzzing** : `tests/replay_security_fuzz.test.mjs` verrouille en CI `1 200` mutations/buffers aléatoires raw+gzip, zip-bomb `18 MiB`, garde OOM `File.size <= 4 MiB` pré-`arrayBuffer()`, sanitisation `meta` (UTF-8 fatal, profondeur `<= 6`, anti-prototype pollution), `100` injections `NaN`/`±Infinity`/OOB sur les 25 flottants des checkpoints `192 o`, import transactionnel *validate-before-mutate*, isolation `LIVE_FLAG.RETRY_SECTOR { fromReplay: true }` et `250` buffers fuzzés Snappy/WAL. Tous les modules (`sessionFsm.js`, `replaySession.js`, `sectorCheckpoint.js`, `sectorCheckpointRuntime.js`, `replaySeek.js`, `replayController.js`, `replayRecorder.js`, `replayBar.js`, `replayFileIo.js`, `pauseMenu.js`, `photoMode.js`, `sectorBanner.js`, `appController.js`, `startScreen.js`, `endScreen.js`, `uiShell.js`, `SoundEngine.js`, `AudioEngine.js`, `loop.js`, `replayFormat.js`, `tickInputQueue.js`) sont `>= 80 %` lignes/branches/fonctions ; `replays/*.replay.json` ST4D inchangés (`4/4 PASS`).

## 4. Alternatives Étudiées : `IBR2` + Kaitai Struct vs Protocol Buffers / gRPC

### 4.1 Pourquoi `IBR2` + Kaitai Struct a été retenu pour la v2

| Critère | `IBR2` + Kaitai `.ksy` (retenu) | Protocol Buffers (`.proto`) / gRPC |
| :--- | :--- | :--- |
| **Empreinte runtime navigateur** | `0` dépendance npm, `~3.5 Ko` brotli en JS pur (`DataView` / `TypedArray`) | Runtime JS externe (`protobufjs` `~15–25 Ko` br ou `google-protobuf` `> 40 Ko`) + étape de génération `protoc` |
| **Compacité flux 60 Hz (`15 288` ticks)** | `Int16`/`Uint8` natifs, delta 16-bit + plans `hi`/`lo` → **`17.44 Ko`** gzip, **0 alloc GC** | Pas d'`int16`/`uint8` natifs (minimum `sint32` varint), pas de byte-plane split → **+30–60 %** plus lourd + allocations JS (sauf encapsuler un blob `bytes` opaque = réinventer `IBR2` dedans) |
| **Sécurité fichier autonome (`.ibr2`)** | Magic `"IBR2"`, longueur exacte stricte, CRC32 IEEE-802.3 et anti-zip-bomb `16 MiB` natifs | Aucun magic number, aucun CRC32, pas de cadrage longueur (un fichier tronqué peut décoder des champs par défaut `0`) |
| **Compatibilité hébergement actuel** | 100 % client-side (`localStorage` + fichier `.ibr2`), compatible hébergement statique o2switch | gRPC impose HTTP/2 bidirectionnel non disponible en PHP/Apache mutualisé o2switch |
| **Évolutivité de schéma** | Binaire fixe versionné (`v2` → `v3`), complété par le bloc JSON `meta` extensible (`docs/specs/ibr2-meta.schema.json`) | **Supérieur** sur les schémas riches à dizaines de champs optionnels/numérotés rétro et pro-compatibles |
| **Outillage d'inspection & multi-langages** | `ksv` / `ksdump` / `ide.kaitai.io` (hex viewer couplé champ par champ), `ksc` génère décodeurs Python/PHP/Rust/Go/C++ | `protoc` génère **encodeur + décodeur** dans 10+ langages (très mature en RPC/backend) |

### 4.2 Scénarios concrets où transiter vers Protobuf / gRPC (Architecture Hybride)

La décision `IBR2` + Kaitai **ne ferme pas la porte** à Protobuf/gRPC ; elle est réévaluée si l'un des déclencheurs suivants apparaît :

1. **Leaderboard en ligne avec validation anti-triche serveur** : soumission de replays signés, profils pilotes, saisons, médailles, pagination et webhooks → un contrat `.proto` (REST/Protobuf ou gRPC sur serveur dédié/VPS) devient supérieur au JSON ad-hoc pour faire évoluer les messages API sans rupture.
2. **Multijoueur / Ghosts asynchrones ou temps réel (streaming 60 Hz)** : diffusion temps réel de trajectoires ou de sessions spectateur sur réseau (gRPC streaming ou WebTransport/WebSocket binaire) avec négociation de capacités client/serveur.
3. **Unification d'une API télémétrie riche (v2+)** : si l'API `api/` dépasse quelques endpoints SQLite pour devenir un bus d'événements multi-clients (Web, mobile natif, outils CLI/analytics Python/Rust) nécessitant des encodeurs/décodeurs générés symétriquement.

> **Pattern hybride recommandé en cas de transition** : **conserver `IBR2` comme charge utile binaire compacte** des ticks 60 Hz (`bytes ibr2_payload = 5;`) à l'intérieur d'une enveloppe Protobuf gérant l'authentification, les métadonnées évolutives, les signatures et le transport réseau :
>
> ```protobuf
> message ReplaySubmission {
>   string player_id = 1;
>   string season_id = 2;
>   uint32 claimed_score = 3;
>   string build_commit = 4;
>   bytes ibr2_payload = 5; // Flux IBR2+gzip intact (magic + CRC32 + byte-planes)
> }
> ```
>
> Ce découplage cumule le meilleur des deux mondes : **zéro régression sur la compacité/intégrité 60 Hz** (`IBR2` + `.ksy`) et **évolutivité RPC/API industrielle** (`Protobuf` / `gRPC`).
