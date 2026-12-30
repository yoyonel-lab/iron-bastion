# Équilibrage & Progression

> **Rigueur factuelle** : cette fiche commence par un **audit exact des écarts `v0.53.1`** avant de spécifier les **4 piliers de rejouabilité `Cible v1.0.0`** et le **FTUE S1**. Les fonctionnalités hors périmètre `v1.0.0` (difficultés, Boss Rush, Endless) sont explicitement classées `Post-1.0`.

---

## 1. Scoring & Rangs Actuels + Écarts Factuels (`Implémenté v0.53.1`)

Sources : [collisions.js](../../src/gameplay/collisions.js), [missionDirector.js](../../src/gameplay/missionDirector.js), [statusStrings.js](../../src/ui/statusStrings.js), [hudOverlays.js](../../src/ui/hudOverlays.js).

### Gains & Rangs Actifs

| Action / Critère          | Valeur `v0.53.1`                                        | Source SSOT                                |
| :------------------------ | :------------------------------------------------------ | :----------------------------------------- |
| Barbette détruite         | `+600`                                                  | `collisions.js` (`SCORE_BARBETTE`)         |
| Générateur bouclier       | **`+1200`** (moteur)                                    | `collisions.js` (`SCORE_SHIELD_GEN`)       |
| Victoire Boss             | `+5000`                                                 | `missionDirector.js`                       |
| Anneau G-Ring             | `+500`                                                  | `collisions.js` / `combatSystem.js`        |
| **Rang `S` (`STAR ACE`)** | Précision `≥ 75 %`, dégâts `≤ 50`, bombes perdues `= 0` | `statusStrings.js` (`classifyMissionRank`) |
| **Rang `A` (`ACE`)**      | Précision `≥ 60 %`, dégâts `≤ 150`, bombes `≤ 1`        | `statusStrings.js` (`classifyMissionRank`) |
| **Rang `B` (`VETERAN`)**  | Précision `≥ 40 %`, dégâts `≤ 300`                      | `statusStrings.js` (`classifyMissionRank`) |
| **Rang `C` (`PILOT`)**    | Par défaut                                              | `statusStrings.js` (`classifyMissionRank`) |

> [!WARNING]
> **Écarts factuels détectés en `v0.53.1` (à corriger avant `v1.0.0`)** :
>
> 1. **Combo purement cosmétique** : `comboCount` (`×1..×9` dans `hudOverlays.js`) est purement UI. `buildScoreBreakdown` dans `statusStrings.js` découpe rétroactivement le `total` existant sans multiplier `state.score` ni accorder de vrai bonus No-Hit.
> 2. **Divergence constante générateur** : `GEN_DESTROY_PTS = 500` dans [statusStrings.js](../../src/ui/statusStrings.js) contredit `SCORE_SHIELD_GEN = 1200` dans [collisions.js](../../src/gameplay/collisions.js). Unifier dans une SSOT simulation.
> 3. **Absence de persistance joueur** : aucun `Best Score` / rang sauvegardé par secteur en `localStorage`, aucun unlock branché sur les `6` livrées / `3` finitions.
> 4. **Absence de FTUE S1** : aucun guidage contextuel progressif pour les nouveaux joueurs (double-tap Barrel-Roll, charge Lock-on, réparation G-Ring).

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

| Pilier (`Cible v1.0.0`)                    | Spécification fonctionnelle                                                                                                                                                                | Ancrage technique                                                                                                                           |
| :----------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Vrai Combo × Multiplicateur**         | Calculé exclusivement dans la simulation (`state.score`, déterministe `0 ULP` IBR2) : chaîne de kills, fenêtre decaying, **bonus Barrel-Roll Deflect**, **bonus No-Hit** par acte/secteur. | Remplace `hudOverlays.js` UI-only ; unifie `SCORE_SHIELD_GEN` en SSOT.                                                                      |
| **2. Records locaux + Leaderboard public** | `Best Score`, meilleur rang `S/A/B/C` et stats par secteur persistés en `localStorage` + classement public en ligne **strictement adossé aux replays `.ibr2` vérifiés serveur** (`schemaVersion` + `tuningHash` en header `.ibr2`, politique de saisons/invalidation avant PR leaderboard). | Réutilise `api/` PHP 8.3 + SQLite + `replay_validator.php` ([ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md)). |
| **3. Progression & Unlocks**               | Déblocage progressif des **`6` livrées** et **`3` finitions PBR** existantes + **médailles** de maîtrise (ex. rang `S`, No-Hit, route ravine S4, boss sans bombe).                         | Presets déjà prêts dans [arwingLiveries.js](../../src/core/arwingLiveries.js).                                                              |
| **4. Ghost / Défi Replay**                 | Affronter la trajectoire fantôme d'un replay `.ibr2` (record personnel ou ami) et partager un **lien de défi direct `?replay=<id>`**.                                                      | Réutilise `IBR2`, checkpoints `192 o` et la barre replay existante.                                                                         |

> [!NOTE]
> **Invariants & règles à geler en pré-production scoring (`Cible v1.0.0`)** : `state.score` est calculé **100 % côté simulation** (jamais dans l'UI) pour garantir la re-simulation replay `IBR2`. Avant l'implémentation, figer : fenêtre de combo exacte (`3.5 s`), plafond de tier / anti-milking boss Phase B, payoff exact du `Barrel-Roll Deflect`, indicateur No-Hit en cours de run, coût d'opportunité `Nova Bomb`, et politique checkpoint/continue de campagne (restart secteur vs run complet).

|              Écran Victoire (`v0.53.1`)              |                 Barre Replay Desktop (`v0.53.1`)                  |                Modale Mes Replays (`v0.53.1`)                 |
| :--------------------------------------------------: | :---------------------------------------------------------------: | :-----------------------------------------------------------: |
| ![Victory Screen](/images/gameplay/fsm-victory.webp) | ![Replay Bar Desktop](/images/replays/ui-replay-bar-desktop.webp) | ![My Replays Modal](/images/replays/ui-my-replays-modal.webp) |

### Explicitement Différés (`Post-1.0`)

- **Modes de difficulté (`Cadet / Standard / Ace`)** : évite de diviser le leaderboard public et de tripler les passes d'équilibrage `v1.0.0`.
- **Boss Rush dédié** & **Mode Endless** : prévus après stabilisation du meta-loop campagne S1–S4.

---

## 3. FTUE Progressif en Secteur 01 (`Cible v1.0.0`)

Principe : **montrer par la situation, zéro mur de texte**, prompts HUD compacts sensibles au périphérique actif (clavier / manette / tactile). **Exécution one-shot** (flag `localStorage`), **zéro impact sur le score ou le timer**, et désactivation automatique en run **ranked / speedrun**.

| Instant S1 | Situation créée par le level design      | Micro-prompt contextuel                 | Validation joueur                     |
| :--------: | :--------------------------------------- | :-------------------------------------- | :------------------------------------ |
|  `0–8 s`   | Vague `xfoil` centrée faible cadence.    | Esquive + Tir continu (`WASD` / Clic)   | Premiers kills + feedback audio.      |
| `10–20 s`  | Salve lente droit sur le joueur.         | **Barrel-Roll** (`Double-tap` / bouton) | Déflexion visuelle + pop bonus.       |
| `22–34 s`  | Première `frigate` lourde isolée.        | **Lock-on Homing** (Maintenir tir)      | Verrouillage lock + destruction.      |
| `35–48 s`  | Premier **G-Ring** lumineux bien centré. | Traverser l'anneau (Boost / Réparation) | Upgrade canon `T1→T2` + `+28` shield. |

---

## 4. Matrice de Playtest & Télémétrie (`Cible v1.0.0`)

| Critère mesuré                    | Cible `v1.0.0`                                             | Signal de régression / Action                                   |
| :-------------------------------- | :--------------------------------------------------------- | :-------------------------------------------------------------- |
| Durée campagne complète (S1→S4)   | `12–18 min` (run réussi standard)                          | `< 10 min` : densifier S4 ; `> 20 min` : écourter Actes III–IV. |
| Taux de complétion S1 (nouveaux)  | `≥ 75 %` dès la 1ʳᵉ ou 2ᵉ tentative                        | Revoir HP `iron_bastion` ou densité vagues S1.                  |
| Distribution rangs campagne       | `S` `~5–10 %` · `A` `~20–25 %` · `B` `~40 %` · `C` `~25 %` | Ajuster seuils `classifyMissionRank` & multiplicateur combo.    |
| Part de dégâts dans le tube (S4)  | `0` mort injuste (`< 2.0 s` de préavis à `126 u/s`)        | Écarter l'obstacle ou élargir le cône de lecture.               |
| Parité déterministe replay `IBR2` | `100 %` (`0 ULP` S1–S3 ; `levelHash` exact sur S4 `v2`)    | Bloquant CI (`task replay:verify`).                             |
| Stabilité mobile `120 Hz` (Mali)  | Aucune chute sous `60 FPS` soutenus dans Acte IV lave      | Réduire overdraw pyro / density brouillard S4.                  |
