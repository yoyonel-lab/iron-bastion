# ADR-0018 : Verrous de Transitions de Scènes, Contrat SSOT S1–S3 & Audit Bout-en-Bout

- **Statut** : Accepté
- **Date** : 2026-12-10
- **Portée** : `transitionContract.js`, `gameFsm.js`, `missionDirector.js`, `collisions.js`, `physics.js`, `debugGate.js`, `keyboardMouse.js`, `gamepad.js`, `touchControls.js`, `replayFormat.js`, `replayRecorder.js`, `sessionTelemetry.js`, `replay_validator.php`, `replay_repository.php`, `validator.php`, `repository.php`, `009_transition_audit.sql`, `dashboard.php`, `audit_transitions.mjs`, `check_replays.mjs`

## 1. Contexte

La FSM SSOT (`src/core/gameFsm.js`) unifiait déjà les 13 états joueur/mission, mais plusieurs contournements permettaient encore à un run (local, distant ou replay) de sauter des scènes critiques sans détection :

1. `Shift+B` (`BOSS_DEBUG_JUMP`) restait actif en production pour tout joueur.
2. `SKIP_TRANSITION` (`Space` / `Pad A` / `Tap` / `Boost`) enchaînait jusqu'à 4 sauts en 1 pression (`while (isTransition && guard < 4)`), sautant `BOSS_APPROACH` + `BOSS_REVEAL` ou `BOSS_DEFEATED` + `STAGE_WARP` en 0 tick.
3. Une arête raccourci `STAGE_INTRO --PHASE1_COMPLETE--> BOSS_APPROACH` permettait de sauter `CORRIDOR_PLAY`.
4. Le ring-buffer historique (`HISTORY_CAP = 16`) perdait les premières transitions d'une campagne complète S1→S3 (~25 transitions) et ne suivait ni le niveau (`1..3`), ni les sous-phases boss (`A → B → SINKING`), ni la durée réelle de séjour (`dwellSec`).
5. Les boutons *Boss Assault Direct Drop* (`#boss*`) entraient directement en `BOSS_COMBAT` sans jouer `BOSS_APPROACH` ni `BOSS_REVEAL`.
6. Le serveur PHP (`api/src/replay_validator.php`) et la télémétrie (`api/src/validator.php`) ne vérifiaient ni les flags binaires bruts (`SKIP_TRANSITION`, `BOSS_DEBUG_JUMP`), ni les jalons S1–S3 atteints.

## 2. Décision (Politique 1A + 2A + 3A)

1. **Contrat SSOT & Ledger pré-alloué (`src/core/transitionContract.js` + `src/core/gameFsm.js`)** :
   - Bitmask par niveau (`LEVEL_MILESTONE`, 10 bits) couvrant `STAGE_INTRO`, `STAGE_WARP_IN`, `CORRIDOR_PLAY`, `BOSS_APPROACH`, `BOSS_REVEAL`, `BOSS_COMBAT_A`, `BOSS_COMBAT_B`, `BOSS_DEFEATED`, `STAGE_EXIT_WARP`, `FINAL_VICTORY`, plus `DEATH_MILESTONE` (`DYING_DIVE`, `DYING_DETONATE`, `GAME_OVER`, `RETRY_SECTOR`).
   - Ledger pré-alloué de `96` slots (`0` allocation GC/tick) capturant `(from, to, event, fromLevel, toLevel, simTime, dwellSec, bossSubPhase)` et vérifiant les invariants (durée minimale `MIN_TRANSITION_DWELL_SEC`, progression niveaux `1→2→3`, absence de skip/bypass).
   - Préservation du ledger lors d'un `RETRY_SECTOR` afin de conserver les jalons des secteurs précédents.
   - Suppression de l'arête illégale `STAGE_INTRO --PHASE1_COMPLETE--> BOSS_APPROACH`.
   - Mode `strictMode` fail-fast (throw) en tests/CI ; mode non-bloquant avec marquage d'anomalies + remontée télémétrie en production.
2. **Verrouillage des entrées joueur (Politique 1A)** :
   - Suppression de tout skip cinématique depuis les entrées joueur (Clavier `Space`, Manette `A`, Tactile `Tap`/`Boost`) en local comme en production. `sim.skipTransition()` reste réservé aux tests unitaires/probes et marque systématiquement `TRANSITION_SKIPPED` dans le ledger.
   - `Shift+B` (`BOSS_DEBUG_JUMP`) strictement verrouillé derrière le paramètre explicite `?debug=1` (`hasExplicitDebugFlag`).
3. **Boss Direct Drop cinématique (Politique 2A)** :
   - `startMission({ startLevel, jumpToBoss: true })` (et `#boss*`) démarre sous `runMode: 'boss_direct'` et entre désormais par `BOSS_APPROACH (3.0 s) → BOSS_REVEAL (2.3 s) → BOSS_COMBAT (A → B) → BOSS_DEFEATED → STAGE_WARP / VICTORY`.
4. **Validation Replays & Serveur PHP (Politique 3A)** :
   - `replayRecorder.js` embarque `meta.transitionAudit` dans `IBR2 v2` (rétrocompatible, zéro changement de header binaire) et cross-checke l'audit recalculé en lecture 60 Hz contre les métadonnées.
   - `api/src/replay_validator.php` scanne directement les bit-planes binaires `flags` décompressés (`ib_scan_ibr2_lifecycle_flags`, infalsifiable via JSON) pour compter `skipped_ticks` et `debug_jump_ticks`, vérifie la cohérence `VICTORY` (durée minimale et masques S1–S3), et persiste `run_mode`, `transition_valid`, `transition_masks`, `skipped_ticks`, `debug_jump_ticks`, `transition_anomalies` (migration `009_transition_audit.sql`).
   - En cas d'anomalie, le serveur conserve le replay (`HTTP 201`, Politique 3A) avec `transition_valid = 0` et affiche un badge d'alerte `FSM ⚠` dans le dashboard admin (`api/views/dashboard.php`).
   - La télémétrie session (`sessionTelemetry.js` + `api/src/validator.php`) remonte `transition_masks`, `transition_anomalies`, `skipped_transitions`, `last_transition_anomaly`.
5. **Verrous CI & CLI** :
   - `task replay:check` (`scripts/st4d/check_replays.mjs`) exige `transitionAudit.ok === true`, `skipTicks === 0`, `debugJumpTicks === 0` sur les 4 replays de référence (`sector1`, `sector2`, `sector3`, `campaign` → masques `1fd-1fe-2fe`).
   - Nouvelle cible `task replay:audit:transitions` (`scripts/audit_transitions.mjs`) pour auditer en headless 60 Hz tout replay local ou exporté du cloud.

## 3. Compromis (Tradeoffs)

| Dimension | Ce qu'on achète | Prix / Limite acceptée |
| :--- | :--- | :--- |
| **Ledger pré-alloué (`96` slots) en `core/`** | `0` allocation/tick, partageable moteur + replays + tests, couvre toute campagne + retries | ~3–4 Ko RAM statique par session, maintien du contrat si ajout d'un état FSM |
| **Scan binaire PHP des `flags` + `meta.transitionAudit`** | Détection serveur infalsifiable des skips/debug-jumps, rétrocompatibilité `IBR2 v2` intacte | PHP ne rejoue pas Three.js : la preuve physique complète 60 Hz reste côté Node (`task replay:audit:transitions` en local et `task replay:audit:prod` en lecture seule sur tous les replays stockés en prod) |
| **Politique 1A (skip interdit en jeu)** | Garantie 100 % que tous les runs locaux et distants traversent chaque cinématique S1–S3 | Impossible de passer une cinématique au clavier/manette/tactile en jeu normal |
| **Politique 3A (stockage + flag `transition_valid=0`)** | Capture forensic des bugs terrain réels chez les joueurs distants + badge `FSM ⚠` admin | Les replays non-canoniques consomment le quota joueur (géré par FIFO/TTL existant) ; post-MEP, tout replay pré-1A contenant d'anciens bits `SKIP_TRANSITION` ré-uploadé/re-scanné affichera légitimement `FSM ⚠` (comportement attendu, non une régression). |
