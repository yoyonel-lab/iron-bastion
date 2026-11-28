# Explication : Architecture UI & Performance DOM/Blink

Cette page explique **pourquoi** l'interface **Deep Flight** d'Iron Bastion est structurée en couches découplées sans framework et **comment** l'élimination des mutations DOM redondantes a divisé les layouts Blink par **7.7×** (`-87.1 %`) tout en augmentant le `1% Low` mobile de **+40.6 %** sur matériel réel.

---

## 1. Les 8 règles d'or de l'interface (Écran 09)

Le design Deep Flight repose sur un contrat visuel strict hérité des cockpits avioniques :

1. **Couleur = état** : jamais décorative (`--cyan` nominal, `--green` sûr, `--amber` attention/lock, `--red` critique, `--hostile` boss).
2. **HUD `≤ 12 %`** de l'écran : le centre du champ de vision reste libre pour le pilotage 3D (`8.27 %` en couloir, `11.84 %` en boss).
3. **Mono tabulaire** (`Share Tech Mono` + `tabular-nums`) sur tous les compteurs pour supprimer toute gigue horizontale.
4. **Une seule pulsation à la fois** : `#shield-bar` critique a priorité sur `#airframe-bar` et `#boss-core-chip` (zéro sapin de Noël).
5. **Glow réservé** aux CTA, verrous ambre et menaces actives — jamais sur le texte passif.
6. **Alerte = action** : chaque bannière critique indique la manœuvre (`G-DIFFUSER CRITICAL — FALL BACK`, `CORE EXPOSED — HIT THE CORE`, hint `C / LT hold`).
7. **Outils de debug masqués par défaut** : `.hud-dev-bar` et les inspecteurs `F2/F4/F5/F6/F7` exigent `Ctrl+Shift+D` ou `?debug=1`. *Surcharge produit validée* : la pilule légère `#telemetry-badge` (`FPS`) reste active par défaut (compacte `93 FPS` sur mobile, désactivable dans `PAUSED → SYSTEM`).
8. **Lisibilité en plein soleil** : mode **`SOLID`** garanti `≥ 4.5:1` sans ombre sur ciel clair ; modes translucides par défaut (**`GLASS` 58 %** desktop, **`MINIMAL` 28 %** mobile) compensés par `--hud-text-shadow` automatique dès `hudOp < 0.78`.

---

## 2. Flux de données unidirectionnel (Simulation → Présentation)

La simulation physique (`src/gameplay/*`) ne touche **jamais** le DOM (règle ESLint `no-restricted-imports`). Deux canaux alimentent l'UI :

```mermaid
flowchart LR
  SIM["Simulation 60 Hz (src/gameplay/*)"] -->|"Evenements discrets (SIM_EVENT)"| OB["Outbox RingBuffer (src/core/outbox.js)"]
  SIM -->|"Etat courant (state, boss, arenas)"| LOOP["Boucle rAF (src/app/loop.js)"]
  OB -->|"drain()"| CONS["outboxConsumer.js (Fin, Transition, Vignette, ScorePop)"]
  LOOP -->|"updateHud()"| HUD["hud.js (Vitals, Score, Boss, FPS)"]
  HUD --> OVL["hudOverlays.js (Combo, Hints, Chevrons, Critique)"]
  OVL --> POP["scorePopFlight.js (Bézier 3D→SCORE, contain:strict)"]
  CONS --> COMMS["comms.js (Radio 2 lignes)"]
  HUD --> FAST["domFast.js (nodeValue in-place + cache)"]
  OVL --> FAST
  POP --> FAST
  COMMS --> FAST
  FAST --> DOM["DOM #hud (contain: layout style)"]
```

- **Événements discrets** (`MISSION_UI_START`, `MISSION_UI_END`, `SECTOR_BANNER`, `COMMS_PUSH`, `DAMAGE_VIGNETTE`, `SCORE_POP`) : traités par `src/app/outboxConsumer.js` pour les changements d'écran, rapports de fin (`S/A/B/C`), transitions cinématiques et coordonnées 3D des points gagnés.
- **Échantillonnage continu & vol magnétique** : `src/ui/hud.js`, `src/ui/hudOverlays.js` et `src/ui/scorePopFlight.js` projettent l'état courant à chaque `rAF` en passant systématiquement par un cache d'état (`src/ui/domFast.js`). Les popups `+<points>` utilisent un pool fixe de 10 nœuds, mettent en cache la position cible `#score-val` par taille de viewport (`0` `getBoundingClientRect` en combat) et n'écrivent rien quand aucun popup n'est en vol.
- **Menus & Navigation 100 % clavier** : `src/ui/menuNav.js` pilote la grille 2D de l'écran de briefing (`src/ui/startScreen.js`) et la navigation par lignes/groupes/onglets dans la modale Pause/Settings (`src/ui/pauseMenu.js`, ducking BGM `30 %`), découplé de `src/input/` ; `src/ui/settingsPanel.js` synchronise les variables CSS live (`--hud-vitals-alpha`, `--ui-modal-alpha`, `--ui-panel-alpha`, `--ui-backdrop-alpha`).

---

## 3. Diagnostic empirique : pourquoi Blink déclenchait `22 141` layouts

Lors de la première passe de profiling sur **Redmi Note 13 Pro+ 5G** (`5 presets × 6 stages = 30 runs`, `task perf:matrix`), les FPS progressaient déjà grâce à la suppression du `backdrop-filter` mobile (`gpuRasterMs -59.6 %`), mais deux compteurs Blink signalaient un goulot caché :
- `blinkLayoutCount` : **`5 102 → 22 141`** (`×4.3`, soit `~1 layout` à **chaque frame** en couloir et en boss).
- `domNodes` (métrique CDP `Nodes`) : **`3 518 → 9 494`** (`×2.7`).

L'inspection du code et des traces Chrome a isolé **4 causes racines exactes** :

1. **Mutation `textContent` non cachée sur `#score-combo`** (`src/ui/hudOverlays.js`) : dès `comboCount ≥ 2`, `elScoreCombo.textContent = ...` s'exécutait `110×/s` avec la **même chaîne**. Dans Blink, assigner `textContent` détruit le nœud `Text` existant, en alloue un nouveau (d'où la montée `domNodes`) et invalide le layout parent.
2. **Boucle `syncPipStrip` non cachée sur `#boss-barricade-pips`** (`src/ui/hud.js`) : les 4 `<s>` de barricade boss recevaient `style.display` et `classList.toggle` à chaque frame pendant tout le combat de boss.
3. **Chevrons hors-écran & jauges non isolés** : `translate(-50%, -50%)` dans `transform` dépendait de la boîte de layout, et l'absence de `contain: layout style` propageait chaque changement de texte (`#score-val`, `#mission-clock`, `#tel-fps`, `#comms-text`) vers le conteneur `#hud`.
4. **Allocations de nœuds `Text` répétées** : même sur des valeurs réellement modifiées (machine à écrire radio `~38 Hz`, horloge, score, FPS), `el.textContent = val` créait en continu des nœuds `Text` détachés en attente de GC.

---

## 4. Solution : `domFast.js` + CSS Containment (`contain`)

Le lot d'optimisation **D7** applique quatre mécanismes complémentaires (zéro changement visuel) :

- **Mutation in-place (`writeTextInPlace` dans `src/ui/domFast.js`)** : quand `el.firstChild?.nodeType === 3 && el.childNodes.length === 1`, modifie directement `el.firstChild.nodeValue = val` → **0 allocation de nœud DOM**, 0 pression GC.
- **Cache strict texte / style / classe** (`setCachedText`, `setCachedStyle`, `setCachedClass`) : `0` appel DOM sur les frames stables (`hud.js`, `hudOverlays.js`, `outboxConsumer.js`), plus cache dédié sur `bossBarricadeKey` et `bossPhaseKey`.
- **Chevrons hors-écran découplés** : centrage via `margin: -9px 0 0 -7px` en CSS, `transform` quantifié (`2 px` / `0.05 rad`) sans pourcentage, et `contain: strict` sur `#offscreen-layer`.
- **Confinement CSS (`styles/main.css`)** : `contain: layout style` posé sur les conteneurs HUD indépendants (`.hud-top-left`, `.score-box`, `#telemetry-badge`, `.sector-chip`, `#boss-panel`, `#crit-banner`, `#comms-box`, `#hud-hints`, `#lock-hud`), et `contain: strict` sur les couches plein écran `#offscreen-layer` et `#score-pop-layer`, confinant toute mutation à sa boîte locale.

---

## 5. Gains mesurés A/B/C sur Redmi Note 13 Pro+ 5G (30 runs)

Comparaison sur scénario identique (`benchmarks/scenarios/iron-bastion-matrix-auto.json`, `finalTrace.durationMs = 2500 ms`) entre la baseline pré-redesign **`0dbbcc5`**, l'état post-redesign avant correctif Blink (**`D6`**), et l'état post-optimisation (**`D7`**) :

| Métrique (moyenne ou somme 30 stages) | `0dbbcc5` (v0.5.0) | `D6` (avant Blink fix) | **`D7` (final)** | Delta `D6 → D7` | Delta `0dbbcc5 → D7` |
| :--- | :-: | :-: | :-: | :-: | :-: |
| **Blink Layouts (somme)** | `5 102` | `22 141` | **`2 863`** | **`-87.1 %`** | **`-43.9 %`** |
| **FPS moyen (5 presets)** | `86.3` | `89.8` | **`95.3`** | **`+5.5 FPS (+6.2 %)`** | **`+9.0 FPS (+10.5 %)`** |
| **1% Low moyen (5 presets)** | `39.4` | `41.7` | **`50.2`** | **`+8.4 FPS (+20.2 %)`** | **`+10.8 FPS (+27.3 %)`** |
| **MOBILE — FPS / 1% Low** | `112.6 / 63.2` | `113.3 / 56.6` | **`117.5 / 79.6`** | **`+4.2 / +23.0 (+40.6 %)`** | **`+4.9 / +16.4`** |
| **BALANCED — FPS / 1% Low** | `89.2 / 34.0` | `102.1 / 51.6` | **`109.7 / 56.6`** | **`+7.6 / +5.0`** | **`+20.5 / +22.6`** |
| **Jank > 16.7 ms (somme)** | `2 710` | `2 387` | **`1 971`** | **`-17.4 %`** | **`-27.3 %`** |
| **DOM Nodes (moyenne)** | `3 518` | `9 494` | **`7 220`** | **`-24.0 %`** | `+3 702` |

Pour les spécifications exactes des tokens et composants, consulter [Référence : Design System & UI](../reference/design-system-et-ui.md) et [ADR-0003](../adr/0003-design-system-deep-flight-et-perf-dom.md).
