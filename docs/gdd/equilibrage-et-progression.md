# Équilibrage & Progression

> **Rigueur factuelle** : cette fiche commence par un **audit exact des écarts `v0.54.0`** avant de spécifier les **4 piliers de rejouabilité `Cible v1.0.0`** et le **FTUE S1**. Les fonctionnalités hors périmètre `v1.0.0` (difficultés, Boss Rush, Endless) sont explicitement classées `Post-1.0`.

---

## 1. Scoring & Rangs Actuels + Écarts Factuels (`Implémenté v0.54.0`)

Sources : [scoringSpec.js](../../src/core/scoringSpec.js), [collisions.js](../../src/gameplay/collisions.js), [missionDirector.js](../../src/gameplay/missionDirector.js), [statusStrings.js](../../src/ui/statusStrings.js), [hudOverlays.js](../../src/ui/hudOverlays.js).

### Gains & Rangs Actifs

| Action / Critère               | Valeur (`A1` implémenté)                                   | Source SSOT                                |
| :----------------------------- | :--------------------------------------------------------- | :----------------------------------------- |
| Barbette détruite              | `+600` (× multiplicateur combo)                            | `scoringSpec.js` (`SCORE_BARBETTE`)        |
| Générateur bouclier            | **`+1200`** (× multiplicateur combo)                       | `scoringSpec.js` (`SCORE_SHIELD_GEN`)      |
| Victoire Boss                  | `+5000` (plat, non multiplié)                              | `scoringSpec.js` (`BOSS_VICTORY_SCORE`)    |
| Barrel-Roll Deflect            | `+150` (plat, non multiplié ; `+1.5 s` non-boss)           | `scoringSpec.js` (`DEFLECT_BONUS_PTS`)     |
| Bonus No-Hit secteur           | `+2000` (si `damageTaken === 0` et delta `≥ 500`)          | `scoringSpec.js` (`NO_HIT_BONUS_PTS`)      |
| Nova Bomb inutilisée           | `+500` / bombe restante (fin de secteur)                   | `scoringSpec.js` (`UNUSED_BOMB_BONUS_PTS`) |
| Anneau G-Ring / Bonus route v2 | `+500` (plat) / récompense branche v2 (`v2RailRuntime.js`) | `combatSystem.js` (`RING_SCORE_VAL`)       |
| **Rang `S` (`STAR ACE`)**      | Précision `≥ 75 %`, dégâts `≤ 50`, bombes perdues `= 0`    | `statusStrings.js` (`classifyMissionRank`) |
| **Rang `A` (`ACE`)**           | Précision `≥ 60 %`, dégâts `≤ 150`, bombes `≤ 1`           | `statusStrings.js` (`classifyMissionRank`) |
| **Rang `B` (`VETERAN`)**       | Précision `≥ 40 %`, dégâts `≤ 300`                         | `statusStrings.js` (`classifyMissionRank`) |
| **Rang `C` (`PILOT`)**         | Par défaut                                                 | `statusStrings.js` (`classifyMissionRank`) |

> [!NOTE]
> **Statut sous-lot A1 (`#312`, implémenté)** :
>
> 1. **Combo déterministe SSOT (`scoringSpec.js`, `0 ULP` IBR2)** : résolu exclusivement côté simulation `60 Hz` (`×1..×4`, `+1` palier tous les `3` kills, fenêtre `3.5 s`), `hudOverlays.js` est purement visuel (`#hud-nohit-badge` + affichage `×N COMBO`).
> 2. **Divergence `1200` vs `500` fermée** : `GEN_DESTROY_PTS = 500` supprimé de [statusStrings.js](../../src/ui/statusStrings.js) ; `buildScoreBreakdown` lit directement `runStats` (`comboBonusPts`, `deflectBonusPts`, `noHitBonusPts`, `unusedBombBonusPts`, `bossesDefeated * BOSS_VICTORY_SCORE`) avec somme === `state.score` (`0` écart).
> 3. **Statut sous-lot A3 (`#312`, implémenté)** : persistance `Best Score` / rang `S/A/B/C` par secteur et campagne (`iron_bastion_records_v1` avec migration non destructive depuis `iron_bastion_progress_v1`), moteur d'unlocks cosmétiques monotones (`iron_bastion_unlocks_v1` : `6` livrées + `3` finitions PBR + `6` médailles de maîtrise via `src/core/playerProgress.js` — **verrous cosmétiques UI désactivés par défaut via `COSMETIC_LOCKS_ENABLED = false` dans `src/core/featureFlags.js`** ; prérequis avant réactivation : corriger le chevauchement CSS `.is-locked::after` sur `METALLIC` + feedback clic visible ; médailles actives), et Défi Ghost Replay lazy (`?replay=<hexId>` / `?replay=last&mode=ghost` via `src/app/ghostChallenge.js`, `0 ULP` — **points d'entrée UI et URL Ghost Challenge désactivés par défaut via `GHOST_CHALLENGE_ENABLED = false` dans `src/core/featureFlags.js` en attente de la refonte `#333` ; moteur et LOD Arwing Mk-IV Fresnel léger conservés en réserve**). Le Ghost Challenge repose sur une lecture cinématique légère des entrées + courbe de score aux checkpoints (overlay lecture seule non interférent) ; `noBombBoss` vérifie `0` Nova Bomb utilisée sur l'ensemble du run terminé. **Restant (`Lot B/C`)** : leaderboard public `.ibr2` serveur et FTUE S1.

---

## 2. Les `4` Piliers de Rejouabilité (`Cible v1.0.0`)

```mermaid
flowchart LR
  Run["Run deterministe 60 Hz (0 ULP)"] --> Score["1. Combo x Mult + Deflect + No-Hit (state.score)"]
  Score --> End["Fin Secteur / Campagne"]
  End --> Rank["Rang S/A/B/C + Medailles"]
  Rank --> Local["2a. Records locaux (localStorage)"]
  Rank --> Cloud["2b. Leaderboard public verifie (.ibr2)"]
  Rank --> Unlock["3. Unlocks (6 livrees + 3 finitions)"]
  Cloud --> Ghost["4. Ghost / Defi Replay (?replay=id)"]
  Ghost -.-> Run
```

| Pilier (`Cible v1.0.0`)                    | Spécification fonctionnelle                                                                                                                                                                                                                                                                                          | Ancrage technique                                                                                                                           |
| :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Vrai Combo × Multiplicateur**         | Calculé exclusivement dans la simulation (`state.score`, déterministe `0 ULP` IBR2) : chaîne de kills, fenêtre decaying, **bonus Barrel-Roll Deflect**, **bonus No-Hit** par acte/secteur.                                                                                                                           | Remplace `hudOverlays.js` UI-only ; unifie `SCORE_SHIELD_GEN` en SSOT.                                                                      |
| **2. Records locaux + Leaderboard public** | `Best Score`, meilleur rang `S/A/B/C` et stats par secteur persistés en `localStorage` + classement public en ligne **strictement adossé aux replays `.ibr2` vérifiés serveur** (`schemaVersion` + `tuningHash` en header `.ibr2`, politique de saisons/invalidation avant PR leaderboard).                          | Réutilise `api/` PHP 8.3 + SQLite + `replay_validator.php` ([ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md)). |
| **3. Progression & Unlocks**               | Déblocage progressif des **`6` livrées** et **`3` finitions PBR** existantes + **médailles** de maîtrise (ex. rang `S`, No-Hit, route ravine S4, boss sans bombe). _(Verrous UI off via `COSMETIC_LOCKS_ENABLED = false` dans `featureFlags.js` ; prérequis : fix `.is-locked::after` sur `METALLIC` + toast clic.)_ | Presets déjà prêts dans [arwingLiveries.js](../../src/core/arwingLiveries.js).                                                              |
| **4. Ghost / Défi Replay**                 | Affronter la trajectoire fantôme d'un replay `.ibr2` (record personnel ou ami) et partager un **lien de défi direct `?replay=<id>`**. _(Points d'entrée UI + URL off via `GHOST_CHALLENGE_ENABLED = false` dans `featureFlags.js`, en attente de refonte `#333` ; LOD Fresnel Arwing Mk-IV conservé en réserve.)_    | Réutilise `IBR2`, checkpoints `192 o` et la barre replay existante.                                                                         |

> [!IMPORTANT]
> **Règles de Scoring Gelées (`Cible v1.0.0` — [Lot A `#312`](https://github.com/yoyonel-lab/iron-bastion/issues/312))** :
>
> - **Simulation 100 % SSOT (`0 ULP`, `src/core/scoringSpec.js`)** : `state.score` est calculé exclusivement dans la simulation (jamais dans l'UI). Constantes unifiées : `SCORE_SHIELD_GEN = 1200`, `SCORE_BARBETTE = 600`, `BOSS_VICTORY_SCORE = 5000`, `DEFLECT_BONUS_PTS = 150`, `UNUSED_BOMB_BONUS_PTS = 500` (divergence `GEN_DESTROY_PTS = 500` fermée).
> - **Portée exacte du Combo × Multiplicateur (`COMBO_WINDOW_SEC = 3.5 s`)** : paliers entiers **`×1` → `×4` max** (`+1` palier tous les `3` kills). Le multiplicateur s'applique **uniquement aux kills ennemis et aux sous-ensembles destructibles (`barbettes`, `générateurs`)** ; il ne s'applique jamais aux bonus de fin de secteur ni aux deflects.
> - **Règle anti-milking fermée & Payoff Barrel-Roll Deflect** : **`+150` pts** (non multipliés) par projectile dévié. La prolongation du timer combo (**`+1.5 s`**, plafonnée à `3.5 s`) s'applique **strictement aux projectiles d'ennemis non-boss** (`0` prolongation et `0` rafraîchissement sur les projectiles/salves de boss — ferme tout farming en phase boss).
> - **Ordre déterministe dans le tick `60 Hz`** : (1) décrémentation du timer combo → (2) résolution kills/sous-ensembles (avance combo + applique `×1..×4`) et deflects (`+150` plat ; `+1.5 s` uniquement non-boss) → (3) bonus de fin de secteur non multipliés (`NO_HIT_BONUS_PTS = 2000` si `damageTaken === 0` et score `≥ NO_HIT_MIN_SCORE = 500`, badge HUD live `NO-HIT` ; **`+500` pts** par Nova Bomb inutilisée + exigence `bombsLost === 0` pour le rang **`S`**).
> - **Dégâts du rang (`dégâts`)** : cumul brut des dégâts subis sur tout le run (préservé lors de `RETRY_SECTOR`, repli `100 − minShield` strictement sur seek de checkpoint partiel).

### Politique de Versioning `IBR2`, Intégrité & Saisons Leaderboard (`Cible v1.0.0`, Lot A `#312`)

Source : [replayFormat.js](../../src/core/replayFormat.js), [replay_validator.php](../../api/src/replay_validator.php).

| Constante SSOT                | Valeur live (`v0.54.0`) | Rôle contrat replay / classement                               |
| :---------------------------- | :---------------------: | :------------------------------------------------------------- |
| `IBR2_VERSION`                |           `2`           | Version du conteneur binaire `IBR2`.                           |
| `SIM_COMPAT_VERSION`          |           `2`           | Compatibilité déterministe physique/IA `60 Hz` (`A1` scoring). |
| `IBR2_TICK_HZ`                |          `60`           | Fréquence canonique de capture et de re-simulation.            |
| `IBR2_HEADER_BYTES`           |          `32`           | Taille fixe du header binaire little-endian (octets).          |
| `IBR2_BYTES_PER_TICK`         |           `8`           | Empreinte non compressée par tick (`sx/sy/boost/brake/flags`). |
| `IBR2_MAX_META_BYTES`         |         `16384`         | Plafond du bloc JSON de métadonnées UTF-8 (`16 KiB`).          |
| `IBR2_MAX_CLOUD_UPLOAD_BYTES` |        `512 KiB`        | Plafond gzip autorisé pour l'upload cloud serveur.             |

- **Séparation stricte en `3` niveaux de confiance (`A2` implémenté, `#312`)** :
  1. **`archive_ghost` (Archivage / Ghost)** : validation structurelle `replay_validator.php` (jamais bloquante sur anomalies de transition ; `sector_id` étendu à **`1..4`** via `IB_REPLAY_MAX_SECTOR_ID = 4`).
  2. **`ranked_eligible` (Éligibilité soumission classée)** : exige `RETRY_SECTOR = 0` (`IB_REPLAY_LIVE_RETRY_HIGH_BIT = 0x02` haut), `SKIP_TRANSITION = 0` (`0x40` bas), `BOSS_DEBUG_JUMP = 0` (`0x04` haut), `transition_valid = 1`, `run_mode` ∈ `{campaign, sector}`, `sim_version` actif et paire **`(tuningHash, levelHash)`** conforme à la table canonique de la saison active (`season`, `src/core/ibr2SeasonContract.js` ↔ `ib_replay_canonical_seasons()`).
  3. **`certified_top_n` (Certification compétitive)** : `FNV-1a` (`tuningHash`/`levelHash`) est un **sceau de compatibilité** (pas une preuve cryptographique) ; les scores Top-N sont certifiés par **re-simulation headless déterministe**, et tout score non encore re-simulé est explicitement affiché comme **`provisoire / non certifié`** (vs **`certifié`**).
- **Règle de saison** : tout incrément de `SIM_COMPAT_VERSION` ou changement de `tuningHash` ouvre automatiquement une **nouvelle saison Leaderboard** (`s<simVersion>-<tuningHash>`) ; les anciens replays restent lisibles en archive sans polluer le classement actif.

|                HUD Live Combo + NO-HIT (`A1`)                 |             Décomposition Victoire Simulation (`A1`)             |                Modale Mes Replays (`v0.53.1`)                 |
| :-----------------------------------------------------------: | :--------------------------------------------------------------: | :-----------------------------------------------------------: |
| ![HUD Combo NO-HIT](/images/gameplay/a1-hud-combo-nohit.webp) | ![Victory Breakdown](/images/gameplay/a1-victory-breakdown.webp) | ![My Replays Modal](/images/replays/ui-my-replays-modal.webp) |

|             Records & Médailles Start (`A3`)             |         Unlocks Livrées & Finitions (`A3`, _flag off_)         |    Défi Ghost 3D `?replay=<id>` (`A3`, _UI/URL off `#333`_)     |
| :------------------------------------------------------: | :------------------------------------------------------------: | :-------------------------------------------------------------: |
| ![Start Records](/images/gameplay/a3-start-records.webp) | ![Settings Unlocks](/images/gameplay/a3-settings-unlocks.webp) | ![Ghost Challenge 3D](/images/gameplay/a3-ghost-challenge.webp) |

### Explicitement Différés (`Post-1.0`)

- **Modes de difficulté (`Cadet / Standard / Ace`)** : évite de diviser le leaderboard public et de tripler les passes d'équilibrage `v1.0.0`. **Tradeoff assumé** : ce qu'on gagne = intégrité d'un classement unique `S/A/B/C` lisible ; ce qu'on cède = segmentation débutant/vétéran différée (l'architecture pilotée par tables de multiplicateurs + fenêtre beam `0.5 s → 0.65 s` reste prête pour `Post-1.0`).
- **Boss Rush dédié** & **Mode Endless** : prévus après stabilisation du meta-loop campagne S1–S4.

---

## 3. FTUE Progressif en Secteur 01 (`Cible v1.0.0`)

Principe : **montrer par la situation, zéro mur de texte**, prompts HUD compacts sensibles au périphérique actif (clavier / manette / tactile). **Exécution one-shot** (flag `localStorage`), **zéro impact sur le score ou le timer**, et désactivation automatique en run **ranked / speedrun**.

| Instant S1 | Situation créée par le level design       | Micro-prompt contextuel                 | Critère de sortie / auto-skip (`Cible v1.0.0`, `#314`) |
| :--------: | :---------------------------------------- | :-------------------------------------- | :----------------------------------------------------- |
|  `0–8 s`   | Vague `xfoil` centrée faible cadence.     | Esquive + Tir continu (`WASD` / Clic)   | Premiers kills + feedback audio ou `t ≥ 8 s`.          |
| `10–20 s`  | Salve lente droit sur le joueur.          | **Barrel-Roll** (`Double-tap` / bouton) | `≥ 1` deflect ou `t ≥ 20 s`.                           |
| `22–34 s`  | Première `frigate` lourde isolée.         | **Lock-on Homing** (Maintenir tir)      | `≥ 2` lock-ons avant `t = 34 s`.                       |
| `36–46 s`  | Premier **G-Ring** lumineux bien centré.  | Traverser l'anneau (Boost / Réparation) | `≥ 1` G-Ring ou `t ≥ 46 s`.                            |
|  `48 s+`   | Vague dense de clôture avant entrée boss. | **Nova Bomb** (Touche/bouton bombe)     | `≥ 1` Nova Bomb ou entrée `BOSS_APPROACH` (`50 s`).    |

---

## 4. Budgets Performance & VRAM par Secteur (`Implémenté v0.54.0` / `Cible S4`)

Source SSOT : [gpuBudgets.js](../../src/core/gpuBudgets.js).

| Catégorie SSOT           | Contrats actifs                                                                              |
| :----------------------- | :------------------------------------------------------------------------------------------- |
| **`GPU_VRAM_BUDGET_MB`** | `MOBILE: 42 MB` · `PERFORMANCE: 48 MB` · `BALANCED: 60 MB` · `HIGH: 96 MB` · `ULTRA: 160 MB` |
| **`GPU_SHADER_BUDGET`**  | `maxPrograms ≤ 95` · `targetProgramsAfterDedup: 85` · `maxDuplicatePrograms = 0`             |
| **`GPU_PASS_CONTRACTS`** | `shadowStatic ≤ 150 000 tris` · `shadowBoss ≤ 4 000 tris` · `waterRefl ≤ 25 000 tris`        |

| Secteur / Phase                 |             Draw Calls cible (`GPU_STAGE_BUDGETS`)             | Garde-fou TBDR Mobile (`Mali-G610`)                                                                   |
| :------------------------------ | :------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------- |
| `S1_CORRIDOR` / `S1_BOSS`       |                       `≤ 110` / `≤ 100`                        | Grille océan `MOBILE` (`8 064 tris`), `0` `PointLight` dyn.                                           |
| `S2_CANYON` / `S2_BOSS`         |                       `≤ 110` / `≤ 105`                        | Occlusion canyon + ombres statiques amorties.                                                         |
| `S3_AMAZON` / `S3_BOSS`         |                       `≤ 185` / `≤ 200`                        | Impostors 2.5D & cutout alpha maîtrisés (zéro swap LOD).                                              |
| **S4 Réunion (`Cible v1.0.0`)** | **Objectif documentaire ≤ `185`** _(SSOT à ajouter en `#315`)_ | Overdraw pyro plafonné, GI chaude pré-bakée, `0` lampe dynamique supplémentaire dans le tube de lave. |

---

## 5. Matrice de Playtest, Télémétrie & Go/No-Go `v1.0.0`

| Critère mesuré                    | Cible `v1.0.0`                                             | Signal de régression / Action                                   |
| :-------------------------------- | :--------------------------------------------------------- | :-------------------------------------------------------------- |
| Durée campagne complète (S1→S4)   | `12–18 min` (run réussi standard)                          | `< 10 min` : densifier S4 ; `> 20 min` : écourter Actes III–IV. |
| Taux de complétion S1 (nouveaux)  | `≥ 75 %` dès la 1ʳᵉ ou 2ᵉ tentative                        | Revoir HP `iron_bastion` ou densité vagues S1.                  |
| Distribution rangs campagne       | `S` `~5–10 %` · `A` `~20–25 %` · `B` `~40 %` · `C` `~25 %` | Ajuster seuils `classifyMissionRank` & multiplicateur combo.    |
| Part de dégâts dans le tube (S4)  | `0` mort injuste (`< 2.0 s` de préavis à `126 u/s`)        | Écarter l'obstacle ou élargir le cône de lecture.               |
| Parité déterministe replay `IBR2` | `100 %` (`0 ULP` S1–S3 ; `levelHash` exact sur S4 `v2`)    | Bloquant CI (`task replay:verify`).                             |
| Stabilité mobile `120 Hz` (Mali)  | Aucune chute sous `60 FPS` soutenus dans Acte IV lave      | Réduire overdraw pyro / density brouillard S4.                  |

> **Critères Globaux Go / No-Go `v1.0.0`** : `0` régression bloquante (`IBR2` `0 ULP`, `GPU_VRAM_BUDGET_MB`, `GPU_SHADER_BUDGET`, `task verify` vert) **ET** **`≥ 8/10` KPIs playtest au vert sur `2` passes consécutives** avant le tag `v1.0.0`.
