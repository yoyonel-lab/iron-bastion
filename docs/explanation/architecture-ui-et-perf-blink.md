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

## 2. Flux de données Dual-Channel (Canal Chaud vs Canal Froid)

La simulation physique (`src/gameplay/*`), les entrées (`src/input/actions.js`, `src/input/keyboardMouse.js`, `src/input/gamepad.js`), l'orchestrateur (`src/app/appController.js`, `src/app/outboxConsumer.js`) et `src/main.js` ne touchent **jamais** `document` (verrou ESLint `no-restricted-globals`). L'architecture sépare deux canaux selon leur fréquence :

```mermaid
flowchart LR
  subgraph Hot["Canal Chaud (60-120 Hz, 0 alloc)"]
    SIM["Simulation 60 Hz (src/gameplay/*)"] -->|"SIM_EVENT"| OB["Outbox RingBuffer (src/core/outbox.js)"]
    SIM -->|"state / arenas"| LOOP["Boucle rAF (src/app/loop.js)"]
    OB -->|"drain()"| CONS["outboxConsumer.js (headless)"]
    CONS --> SCR["endScreen.js / sectorBanner.js / comms.js"]
    PROF["profilerProvider.js (F2)"] --> HUD["hud.js + hudOverlays.js + scorePopFlight.js"]
    LOOP -->|"updateHud()"| HUD
    HUD --> FAST["domFast.js (nodeValue in-place + cache)"]
    SCR --> FAST
    FAST --> DOM["DOM #hud (contain: layout style)"]
  end

  subgraph Cold["Canal Froid / Tiede (0-30 Hz)"]
    UI["uiShell.js + settingsPanel.js (src/ui/*)"] -->|"CMD.*"| BUS["commandBus.js (10.9 ns/ev)"]
    INP["keyboardMouse.js / gamepad.js (src/input/*)"] -->|"CMD.*"| BUS
    BUS --> CTL["appController.js (src/app/)"]
    UI -->|"patch()"| STORE["settingsStore.js (4 domaines)"]
    STORE -->|"graphics"| GFX["GraphicEngine.applySettings()"]
    STORE -->|"audio"| AUD["AudioEngine.applySettings()"]
    STORE -->|"ui"| UI
  end
```

- **Canal Chaud — Événements discrets (`SIM_EVENT`)** : `src/app/outboxConsumer.js` (100 % headless, `30.5 ns/ev`) consomme le RingBuffer `src/core/outbox.js` et délègue les écrans de fin (`S/A/B/C`) à `src/ui/endScreen.js`, les transitions à `src/ui/sectorBanner.js`, la radio à `src/ui/comms.js` et les popups/vignettes à `src/ui/hud.js`.
- **Canal Chaud — Échantillonnage continu & F2** : `src/ui/hud.js`, `src/ui/hudOverlays.js` et `src/ui/scorePopFlight.js` projettent l'état courant à chaque `rAF` via `src/ui/domFast.js` (pool fixe de 10 popups Bézier, `0` `getBoundingClientRect` en combat). Les compteurs hardware `F2` sont agrégés hors UI dans `src/app/profilerProvider.js`.
- **Canal Froid / Tiède — Commandes & Réglages** : `src/ui/uiShell.js` centralise tous les bindings DOM boutons/focus/pills et émet des commandes entières `CMD.*` (`src/core/commandBus.js`, `10.9 ns/dispatch`, incluant `TRANSITION_SKIP`) routées par `src/app/appController.js`. `src/ui/settingsPanel.js` (`[data-setting]` / `[data-setting-bool]`) patche `src/core/settingsStore.js`, qui ne réveille que les domaines concernés (`0` recalcul WebGL lors d'un réglage audio). `src/ui/menuNav.js` pilote la navigation 100 % ISO clavier et manette (grilles 2D, sliders, selects, accordéons), `src/core/keyboardLayout.js` fournit la détection AZERTY unique et `src/core/gamepadProfile.js` centralise la détection DualShock 4/5 vs Xbox/Standard.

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

## 6. Découplage « Dual-Channel » UI ↔ Moteur & KPI mesurés (ADR-0004)

Afin que les futures évolutions UI/UX n'exigent plus d'intervenir sur les moteurs WebGL2, Audio, Physique ou Input, les lots **P0 → P3** ont introduit un découplage strict verrouillé par ESLint (`eslint.config.mjs`) avec **zéro surcoût mesuré** sur le hot path :

| Axe | Métrique | Sens optimal | Avant (`3bba119`) | Après (`P0–P3`) | Delta | Verdict |
| :--- | :--- | :-: | :-: | :-: | :-: | :--- |
| **Couplage DOM** | `document.*` hors `src/ui/` (`main`, `outbox`, `photo`, `input`) | `↓` plus bas = mieux | `36` | **`0`** *(+1 `visibilityState`)* | **`-97.2 %`** | **Progression (`+`)** |
| **Couplage UI→Moteur** | Deps moteur `settingsPanel.js` / `hud.js` (F2) | `↓` plus bas = mieux | `20` / `7` | **`1`** / **`1`** | **`-92.6 %`** | **Progression (`+`)** |
| **Dette & DOM mort** | `uiPanelRef` (`src/`) / `.sr-control` (`index.html`) | `↓` plus bas = mieux | `43` / `22` | **`2`** (`0` `main.js`) / **`0`** | **`-95.3 %`** / **`-100 %`** | **Progression (`+`)** |
| **Isolation Settings (V8)** | Recalculs GPU sur `10k` patchs volume audio | `↓` plus bas = mieux | `10 000` | **`0`** | **`-100 %`** | **Progression (`+`)** |
| **Workstation Vulkan A/B** | `DOM Nodes` / `Heap MOBILE` / `CPU HIGH` (`12` stages) | `↓` plus bas = mieux | `4 754` / `24.27 MB` / `5.63 ms` | **`4 435`** / **`21.57 MB`** / **`5.45 ms`** | **`-6.7 %`** / **`-11.1 %`** / **`-0.18 ms`** | **Progression (`+`)** |
| **Redmi (`P0–P3`) — FPS** | `MOBILE FPS` (`6` stages) | `↑` plus haut = mieux | `114.20` | **`114.67`** | **`+0.47 FPS`** | **Progression (`+`)** |
| **Redmi (`P0–P3`) — DOM/Trace** | `DOM Nodes` / `blinkMs/s` / `gpuRasterMs/s` (`12` stages) | `↓` plus bas = mieux | `5 586` / `19.28` / `69.49` | **`4 782`** / **`17.12`** / **`51.28`** | **`-14.4 %`** / **`-11.2 %`** / **`-26.2 %`** | **Progression (`+`)** |
| **Redmi (`P0–P3`) — Stress** | `HIGH FPS` / `1% Low` *(pic `166 ms` S1 + `+1.1 °C`)* | `↑` plus haut = mieux | `85.40 / 37.33` | `80.63 / 33.33` | `-4.77 / -4.00 FPS` | **Régression (`-`, thermique + pic S1)** |

*(Les recettes d'extension UI/Settings/Commands sont détaillées dans [How-To : Personnaliser & Auditer l'UI](../how-to/personnaliser-et-auditer-ui.md), les tables `SETTING_DOMAINS` / `CMD.*` dans [Référence : Design System & UI](../reference/design-system-et-ui.md) et l'arbitrage complet dans [ADR-0004](../adr/0004-architecture-dual-channel-ui-moteur.md).)*
