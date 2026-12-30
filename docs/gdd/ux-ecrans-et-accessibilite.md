# UX, Écrans & Accessibilité

> **État documentaire** (`v0.54.0 → Cible v1.0.0`) : les `13` états FSM, les constantes tactiles et les options d'accessibilité actuelles proviennent directement du code source ([gameFsm.js](../../src/core/gameFsm.js), [missionDirector.js](../../src/gameplay/missionDirector.js), [settings.js](../../src/core/settings.js), [settingsSpecs.js](../../src/core/settingsSpecs.js), [touchControls.js](../../src/input/touchControls.js)). Les écrans et réglages de confort `v1.0.0` sont rattachés au [Lot C `#314`](https://github.com/yoyonel-lab/iron-bastion/issues/314).

---

## 1. Flux d'Écrans & Machine à États UX _(Parcours Nominal Simplifié)_

La machine à états simulation ([gameFsm.js](../../src/core/gameFsm.js)) expose **`13` états live** (`Implémenté v0.54.0`). Le diagramme ci-dessous montre le **parcours nominal simplifié** ; en pratique, `PAUSE_PHOTO` (`canPausePhoto: true`) est autorisé depuis **`11` états** (tous les états hors `TITLE` et `PAUSED_PHOTO` lui-même, soit `12` états avec `canPausePhoto: true` pour basculer entrée/sortie), et `RESUME_PHOTO` retourne dynamiquement à `fsm.returnState`. La cible **`v1.0.0`** sépare explicitement le menu de pause jouable (`PAUSED_MENU`) du mode photo libre (`PAUSED_PHOTO`) et ajoute les vues résultats détaillés, leaderboard et unlocks.

```mermaid
flowchart TD
  TITLE["TITLE (Attract Mode)"] -->|"START_MISSION"| STAGE_INTRO["STAGE_INTRO (0.55 s)"]
  STAGE_INTRO -->|"INTRO_COMPLETE"| CORRIDOR_PLAY["CORRIDOR_PLAY"]
  CORRIDOR_PLAY -->|"PHASE1_COMPLETE"| BOSS_APPROACH["BOSS_APPROACH (3.0 s)"]
  BOSS_APPROACH -->|"APPROACH_COMPLETE"| BOSS_REVEAL["BOSS_REVEAL (2.3 s)"]
  BOSS_REVEAL -->|"BOSS_ARMED"| BOSS_COMBAT["BOSS_COMBAT"]
  BOSS_COMBAT -->|"BOSS_CORE_DESTROYED"| BOSS_DEFEATED["BOSS_DEFEATED (2.8 s)"]
  BOSS_DEFEATED -->|"BOSS_SUNK_NEXT_STAGE"| STAGE_WARP["STAGE_WARP (1.8 s)"]
  STAGE_WARP -->|"WARP_COMPLETE"| CORRIDOR_PLAY
  BOSS_DEFEATED -->|"BOSS_SUNK_FINAL"| VICTORY["VICTORY"]

  CORRIDOR_PLAY -->|"SHIELD_DEPLETED"| DYING_DIVE["DYING_DIVE (1.65 s)"]
  BOSS_COMBAT -->|"SHIELD_DEPLETED"| DYING_DIVE
  DYING_DIVE -->|"DEATH_IMPACT"| DYING_DETONATE["DYING_DETONATE (0.6 s)"]
  DYING_DETONATE -->|"DEATH_COMPLETE"| GAME_OVER["GAME_OVER (canRetrySector)"]
  GAME_OVER -->|"RETRY_SECTOR"| STAGE_INTRO
  GAME_OVER -->|"Retour Titre"| TITLE
  VICTORY -->|"Rejouer / Titre"| TITLE

  CORRIDOR_PLAY -.->|"PAUSE_PHOTO"| PAUSED_PHOTO["PAUSED_PHOTO (Camera Libre)"]
  BOSS_COMBAT -.->|"PAUSE_PHOTO"| PAUSED_PHOTO
  PAUSED_PHOTO -.->|"RESUME_PHOTO (returnState)"| CORRIDOR_PLAY
  PAUSED_PHOTO -.->|"RESUME_PHOTO (returnState)"| BOSS_COMBAT

  subgraph V1["Cible v1.0.0 — Lot C #314 (UI / Meta)"]
    PAUSED_MENU["PAUSED_MENU (distinct de PAUSED_PHOTO)"]
    RESULTS["Resultats Detailles (Score, Combo, Rang S/A/B/C)"]
    META["Leaderboard IBR2 & Unlocks (Livrees / Medailles)"]
  end

  CORRIDOR_PLAY -.->|"Pause joueur (v1.0.0)"| PAUSED_MENU
  BOSS_COMBAT -.->|"Pause joueur (v1.0.0)"| PAUSED_MENU
  PAUSED_MENU -.->|"Mode Photo"| PAUSED_PHOTO
  VICTORY -.->|"Fin de run"| RESULTS
  GAME_OVER -.->|"Bilan tentative"| RESULTS
  RESULTS -.->|"Comparaison"| META
  META -.-> TITLE
```

| Écran / Vue                               | Statut                 | Rôle produit & navigation clé                                                                       |
| :---------------------------------------- | :--------------------- | :-------------------------------------------------------------------------------------------------- |
| **Écran Titre (`TITLE`)**                 | `Implémenté (v0.54.0)` | Attract mode 3D temps réel, accès direct jeu / réglages / replays / hangar.                         |
| **Pause Photo (`PAUSED_PHOTO`)**          | `Implémenté (v0.54.0)` | Gel simulation (`simFrozen`), orbite libre, focale `18–120 mm`, capture PNG propre.                 |
| **Menu Pause (`PAUSED_MENU`)**            | `Cible v1.0.0`         | Distinct de `PAUSED_PHOTO` : Reprendre, Réglages confort, Mode Photo, Recommencer secteur, Quitter. |
| **Résultats détaillés (`VICTORY`/`END`)** | `Implémenté (A1–A3)`   | Décomposition réelle `state.score`, badge `NEW RECORD`, bannière unlocks, `CHALLENGE GHOST` / `COPY CHALLENGE`. |
| **Leaderboard & Unlocks**                 | `Unlocks A3 / Cloud B` | Records locaux & unlocks (`6` livrées / `3` finitions / `6` médailles) livrés ; leaderboard public `.ibr2` Lot B. |

|               Écran Titre Attract Mode (`v0.54.0`)                |               Modale Pause / Replay (`v0.54.0`)                |
| :---------------------------------------------------------------: | :------------------------------------------------------------: |
| ![Title Attract Mode](/images/warmup/01-title-attract-ready.webp) | ![Pause Modal Replay](/images/ui/replay-lot1-pause-modal.webp) |

---

## 2. Politique Checkpoints, Continue & Fin de Run (`Cible v1.0.0`)

Ancrage moteur (`Implémenté v0.54.0`) :

- **`canRetrySector`** ([gameFsm.js](../../src/core/gameFsm.js)) : actif uniquement dans l'état `GAME_OVER`, autorise la reprise du secteur courant (`RETRY_SECTOR`).
- **`END_SCREEN_GUARD_SEC = 0.45 s`** ([missionDirector.js](../../src/gameplay/missionDirector.js)) : garde anti-validation accidentelle sur les écrans terminaux (`GAME_OVER` / `VICTORY`) afin d'éviter qu'un appui combat résiduel ne passe l'écran.

| Mode de reprise (`Cible v1.0.0`) | Comportement gameplay                              | Éligibilité classement / rang                                             |
| :------------------------------- | :------------------------------------------------- | :------------------------------------------------------------------------ |
| **Retry Secteur (continue)**     | Relance le secteur courant (`canRetrySector`).     | Entraînement & déblocage campagne ; **hors leaderboard campagne global**. |
| **Run Campagne Complet (S1→S4)** | Chaînage intégral sans continue ni `RETRY_SECTOR`. | **Éligible leaderboard global** `.ibr2` & rang `S` campagne.              |

> **Garde-fou `IBR2`** : le bit `LIVE_FLAG.RETRY_SECTOR` (`1 << 9`, octet haut `0x02` du flux par tick `flags`, [replayFormat.js](../../src/core/replayFormat.js)) est scanné **côté client** (`scanReplayLifecycleFlags`) **et côté serveur** (`api/src/replay_validator.php` : `IB_REPLAY_LIVE_RETRY_HIGH_BIT = 0x02`, `SKIP_TRANSITION` (`0x40`), `BOSS_DEBUG_JUMP` (`0x04`)) — tout replay avec `retry_ticks > 0` reste archivé (`archive_ghost`) mais est exclu du classement (`ranked_eligible`), sans modifier le format `8 B/tick`.

---

## 3. Accessibilité & Confort Vestibulaire (`Implémenté v0.54.0` vs `Cible v1.0.0`, Lot C `#314`)

### Capacités déjà livrées (`Implémenté v0.54.0`)

Sources : [settings.js](../../src/core/settings.js), [settingsSpecs.js](../../src/core/settingsSpecs.js), [touchControls.js](../../src/input/touchControls.js).

| Réglage / Constante       | Valeur / Plage (`v0.54.0`)                                     | Effet accessibilité / ergonomie                                       |
| :------------------------ | :------------------------------------------------------------- | :-------------------------------------------------------------------- |
| `prefers-reduced-motion`  | Détection OS/navigateur auto (`reduceMotion`)                  | Coupe scanlines, shimmer, pulsations et transitions décoratives.      |
| `hudStyle`                | `MINIMAL` / `GLASS` / `SOLID` / `CUSTOM`                       | Lisibilité adaptative (défaut `MINIMAL` sur tactile `TBDR_MOBILE`).   |
| `hudBgOpacity`            | `0.0–1.0`                                                      | Contraste de fond HUD réglable indépendamment du style.               |
| `uiScale`                 | `0.9` / `1.0` / `1.1` (`90 / 100 / 110 %`)                     | Mise à l'échelle globale HUD, menus et barre replay (socle pré-v1.0). |
| `touchScale` / `Opacity`  | Multiplicatif / opaque réglable                                | Adaptation tailles de mains et lisibilité sur scènes lumineuses.      |
| `touchLeftHanded`         | `true` / `false`                                               | Inversion gauche/droite du stick virtuel et de la zone d'actions.     |
| `haptics` / `autoFire`    | `true` (global `settings.js` ; `autoFire` appliqué en tactile) | Réduction fatigue pouce et coupure vibrations à la demande.           |
| `STICK_RADIUS_PX`         | `56 px` (base avant `touchScale`)                              | Amplitude stick flottant prévisible.                                  |
| `SWIPE_MIN_PX`            | `56 px`                                                        | Course horizontale minimale du swipe Barrel-Roll.                     |
| `SWIPE_MAX_MS`            | `600 ms`                                                       | Durée maximale du swipe Barrel-Roll.                                  |
| `SWIPE_AXIS_RATIO`        | `1.5`                                                          | Ratio horizontal/vertical anti-faux-positif.                          |
| `TOUCH_STICK_DEADZONE`    | `0.14`                                                         | Zone morte radiale filtrant le micro-jitter du pouce.                 |
| Remappage AZERTY / QWERTY | `keyBindings` + détection conflits                             | Aucune touche bloquée en dur, support multi-layouts natif.            |

### Additions requises (`Cible v1.0.0`, Lot C `#314`)

| Option (`Cible v1.0.0`)             | Plage / Presets                                      | Contrat technique (`0 ULP` sim)                                                                                    |
| :---------------------------------- | :--------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| **`screenShakeScale`**              | `0–100 %`                                            | Atténue visuellement le trauma caméra (dont rayon boss `trauma +0.35`). Forcé à `0 %` si `prefers-reduced-motion`. |
| **`railRollComfort`**               | `0–100 %`                                            | Atténue le roulis caméra sur spline Bishop `v2` (Actes III–IV S4). Strictement visuel (`0 ULP` simulation).        |
| **Palette daltonienne télégraphes** | `Off` / `Protanopie` / `Deutéranopie` / `Tritanopie` | Double encodage systématique **forme + couleur + audio** sur les rayons boss, lock-on et alertes critiques.        |
| **Échelle HUD étendue**             | `85–125 %` (paliers discrets `5 %`)                  | Extension de `UI_SCALE_OPTIONS` (`90/100/110 %` → `9` paliers `0.85..1.25` par pas de `0.05`).                     |

---

## 4. Ergonomie Mobile `120 Hz` & Budget Latence Input (`Cible v1.0.0`)

Cible matérielle de référence : **Redmi Note 13 Pro+ 5G** sous **`com.brave.browser` (`120 Hz` natif)**.

- **Fenêtre d'esquive rayon boss (`0.5 s`)** : à vitesse nominale `72 u/s`, `0.5 s` correspond à **`36 u`** de déplacement longitudinal sur une demi-largeur couloir `±26 u`. La simulation reste strictement identique entre plateformes (`0 ULP` `IBR2`), tandis que le mobile bénéficie d'un **télégraphe visuel et audio renforcé** (contraste crête + signal stéréo anticipé) pour compenser la visibilité partielle sous les pouces.
- **Double pouce simultané (`steer + lock-on`)** : `autoFire: true` par défaut en tactile pour libérer le pouce droit vers la charge Lock-on, le Barrel-Roll (`SWIPE_MIN_PX = 56 px`) et la Nova Bomb sans perdre la cadence laser.
- **Safe-zones `20:9`** : respect des encoches/caméras frontales et gestes système Android latéraux/inférieurs.
- **Lisibilité compacte** : score pops compacts non bloquants au centre du réticule et indicateur synthétique de la cellule `7` pièces dans le HUD périphérique `MINIMAL`.

| Budget latence théorique cible (`Cible v1.0.0`) | Simulation (`60 Hz`) |        Affichage        | Total maximal cible |
| :---------------------------------------------- | :------------------: | :---------------------: | :-----------------: |
| **Mobile `120 Hz` (Brave Android)**             |     `≤ 16.6 ms`      | `≤ 8.3 ms` (`1` frame)  |    **`≤ 25 ms`**    |
| **Desktop / Mobile `60 Hz`**                    |     `≤ 16.6 ms`      | `≤ 16.6 ms` (`1` frame) |    **`≤ 33 ms`**    |

> _Note rigueur_ : ce tableau fixe un **budget cible théorique** (`1` tick sim + `1` frame d'affichage). Sa validation en **Lot C `#314`** exige une **mesure empirique input-to-photon (`P50 / P95 / P99`)** en régime thermique stable (après chauffe) combinant steering + lock-on + tir.

|                  HUD Tactile Minimal Mobile (`v0.54.0`)                   |                     Safe-Zones Mobile `20:9` (`v0.54.0`)                      |
| :-----------------------------------------------------------------------: | :---------------------------------------------------------------------------: |
| ![Redmi HUD Touch Minimal](/images/ui/redmi-hud-touch-minimal-15pct.webp) | ![Mobile 20:9 Safezones](/images/studio/phase6-05-mobile-20-9-safezones.webp) |

---

## 5. Politique de Localisation (`Cible v1.0.0`)

- **État vérifié (`v0.54.0`)** : interface en jeu, libellés HUD et communications radio en **anglais (`en`)** par défaut (libellés encore inline dans `src/ui/statusStrings.js`).
- **Contrat cible (`v1.0.0`, Lot C `#314`)** : externalisation des tables de chaînes UI/comms vers des dictionnaires statiques (`en` par défaut + pack **`fr`**), préférence persistée (`settings.lang`), **fallback automatique vers `en`** sur clé manquante, budget longueur HUD/comms anti-débordement, et test CI vérifiant la complétude `fr ≡ en` (`0` impact simulation, `0 ULP` `IBR2`).
- **Hors périmètre `v1.0.0`** : traductions additionnelles (`es`, `de`, `ja`) classées **`Post-1.0`**.
