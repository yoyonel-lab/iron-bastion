# ADR-0004 : Architecture « Dual-Channel » UI ↔ Moteur (`SettingsStore`, `AppCommandBus`, `UiShell` & Verrous ESLint)

- **Statut** : Accepté (`2026-11-29`)
- **Portée** : `src/core/settingsStore.js`, `src/core/commandBus.js`, `src/core/keyboardLayout.js`, `src/app/appController.js`, `src/app/dynamicResScaler.js`, `src/app/profilerProvider.js`, `src/app/outboxConsumer.js`, `src/app/debugApi.js`, `src/ui/uiShell.js`, `src/ui/endScreen.js`, `src/ui/sectorBanner.js`, `src/ui/photoOverlay.js`, `src/ui/settingsPanel.js`, `src/ui/hud.js`, `src/ui/startScreen.js`, `src/ui/hudOverlays.js`, `src/graphics/GraphicEngine.js`, `src/audio/AudioEngine.js`, `src/audio/SoundEngine.js`, `src/gameplay/photoMode.js`, `src/gameplay/state.js`, `src/input/keyboardMouse.js`, `src/input/gamepad.js`, `src/input/actions.js`, `src/main.js`, `eslint.config.mjs`
- **Références** : [Architecture UI & Perf Blink](../explanation/architecture-ui-et-perf-blink.md) · [Design System & UI](../reference/design-system-et-ui.md) · [ADR-0003](./0003-design-system-deep-flight-et-perf-dom.md)

---

## 1. Contexte

Suite au déploiement du Design System Deep Flight ([ADR-0003](./0003-design-system-deep-flight-et-perf-dom.md)), un audit architectural du couplage UI ↔ moteurs a mis en évidence 4 points de friction qui ralentissaient toute évolution d'interface et menaçaient la maintenabilité :

1. **Panier de réglages couplé (`settingsPanel.js`)** : 20 dépendances directes vers les sous-systèmes WebGL/Audio/PostFX/Ombres/GI/Eau ; chaque slider audio re-déclenchait l'ensemble de la cascade graphique (`applySettingsToEngine`). De plus, `index.html` conservait 22 contrôles cachés `.sr-control` hérités de l'ancien tiroir.
2. **Fuites DOM hors `src/ui/`** : `52` appels `document.*` répartis hors `src/ui/` (`src/main.js`, `src/app/outboxConsumer.js`, `src/gameplay/photoMode.js`, `src/input/actions.js`, `src/input/keyboardMouse.js`), interdisant l'exécution headless pure et la refactorisation libre du DOM.
3. **Orchestration impérative par sac mutable (`uiPanelRef`)** : `43` occurrences de `uiPanelRef` dans `src/`, des callbacks en toile d'araignée entre `main.js`, `keyboardMouse.js`, `gamepad.js`, `startScreen.js` et `pauseMenu.js`, et 3 détecteurs AZERTY dupliqués (`getLayoutMap`).
4. **HUD Profiler (`F2`) sur-couplé** : `src/ui/hud.js` recevait 7 références internes moteur (`renderer`, `postfx`, `staticShadows`, `waterReflections`, `waterPenetration`, `auditVram`, `sound`) uniquement pour formater les chaînes du panneau F2.

---

## 2. Options évaluées

| Option | Coût runtime | Découplage / SoC | Décision |
| :--- | :--- | :--- | :--- |
| **A. Event Bus universel sur tout le moteur (y compris 60–120 Hz)** | Élevé (allocations objets/closures sur le hot path, pression GC mobile) | Maximal | **Rejetée** : enfreint le budget `0 B` GC et `120 Hz` sur GPU mobile TBDR. |
| **B. Refactoring ad-hoc sans contrat ni garde-fous statiques** | Nul | Fragile (régression garantie à la prochaine feature UI) | **Rejetée** : aucune barrière contre la réintroduction de `document.*` ou d'imports croisés. |
| **C. Architecture « Dual-Channel » zéro-allocation + Verrous ESLint (Retenue)** | **Négligeable** (`10.9 ns/dispatch` sur `AppCommandBus`, `30.5 ns/ev` sur `Outbox`, `0 B` GC en vol, `0` recalcul GPU sur patch audio) | **Strict et vérifié en CI** (séparation complète `core` / `app` / `ui` / `input` / `gameplay` / `graphics` / `audio`) | **Acceptée** |

---

## 3. Décisions retenues (Lots P0 → P3)

### Canal Chaud (`60–120 Hz`, `0` allocation)
- **Simulation → Présentation** : `src/core/outbox.js` (RingBuffer struct-of-arrays zéro-allocation) consommé par `src/app/outboxConsumer.js` (sans aucune référence `document.*`, déléguant les écrans à `src/ui/endScreen.js` et `src/ui/sectorBanner.js`) et lecture directe en lecture seule de `state` / `arenas` par `src/ui/hud.js` via `src/ui/domFast.js`.
- **Agrégateur Profiler F2 (`src/app/profilerProvider.js`)** : regroupe et formate dans un snapshot réutilisable (zéro allocation par tick) les compteurs de `renderer`, `postfx`, `arenas`, `state`, `sound`, `staticShadows`, `waterReflections`, `waterPenetration` et `auditVram`, retirant 7 dépendances moteur de `src/ui/hud.js`.

### Canal Froid / Tiède (`0–30 Hz`, déclaratif & typé)
- **`SettingsStore` par domaines (`src/core/settingsStore.js`)** : découpe les réglages en 4 domaines (`graphics`, `audio`, `ui`, `controls`), ne notifie que les abonnés touchés (`gfxRuns = 0` lors d'un changement de volume audio), et préserve l'identité référentielle de `settings` (`window.__IRON_BASTION__.applySettings` → `settingsStore.commit()`). `src/app/dynamicResScaler.js` isole la boucle d'auto-scaling de résolution, et les façades `GraphicEngine.applySettings()` / `AudioEngine.applySettings()` / `SoundEngine.setPauseDuck()` encapsulent les moteurs.
- **UI Settings déclarative (`src/ui/settingsPanel.js`)** : 20 dépendances réduites à 1 dépendance principale (`settingsStore`), pilotage déclaratif `[data-setting]` / `[data-setting-bool]`, et suppression des `22` nœuds fantômes `.sr-control` dans `index.html`.
- **`AppCommandBus` (`src/core/commandBus.js`) + `AppController` (`src/app/appController.js`)** : 23 commandes entières typées (`CMD.*`, incluant `TRANSITION_SKIP`) acheminant toutes les intentions discrètes (start, retry, abort, skip, pause, settings, photo, audio pills, debug panels, navigation modale) avec `10.9 ns/dispatch`. Remplace intégralement le sac `uiPanelRef` dans `src/main.js`.
- **`UiShell` (`src/ui/uiShell.js`) & écrans dédiés (`src/ui/endScreen.js`, `src/ui/sectorBanner.js`, `src/ui/photoOverlay.js`)** : centralise tous les bindings boutons/focus/pills DOM dans `src/ui/`. `src/core/keyboardLayout.js` (AZERTY) et `src/core/gamepadProfile.js` (DualShock 4/5 vs Xbox/Standard) constituent les sources uniques de vérité partagées entre `src/input/` et `src/ui/`.
- **Monomorphisme V8 (`src/gameplay/state.js`)** : déclaration explicite des flags runtime (`userPaused`, `debugClockPaused`, `debugSpeedMul`, `debugThirdCamActive`, `debugBossIngressOff`) dans l'état initial.

### Diagramme Dual-Channel

```mermaid
flowchart LR
  subgraph Cold["Canal Froid / Tiede (0-30 Hz)"]
    UI["UiShell + SettingsPanel (src/ui/*)"] -->|"CMD.*"| BUS["AppCommandBus (src/core/commandBus.js)"]
    INP["KeyboardMouse / Gamepad (src/input/*)"] -->|"CMD.*"| BUS
    UI -->|"patch()"| STORE["SettingsStore (src/core/settingsStore.js)"]
    BUS --> CTL["AppController (src/app/appController.js)"]
    STORE -->|"domain: graphics"| GFX["GraphicEngine"]
    STORE -->|"domain: audio"| AUD["AudioEngine"]
    STORE -->|"domain: ui"| UI
  end

  subgraph Hot["Canal Chaud (60-120 Hz, 0 alloc)"]
    SIM["Simulation (src/gameplay/*)"] -->|"SIM_EVENT"| OB["Outbox RingBuffer (src/core/outbox.js)"]
    OB --> CONS["outboxConsumer (src/app/outboxConsumer.js)"]
    CONS --> SCR["endScreen / sectorBanner / hud / comms"]
    PROF["ProfilerProvider (src/app/profilerProvider.js)"] --> HUD["hud.js + domFast.js"]
  end
```

---

## 4. Verrous statiques CI (`eslint.config.mjs`) & Tests

- **`no-restricted-imports` sur `src/ui/**/*.js`** : interdit l'import de `../graphics/**`, `../audio/**`, `../gameplay/**`, `../physics/**`, `../entities/**`, `../app/**`, `../input/**` (seule exception explicite : `src/ui/shadowInspectorPanel.js` pour les constantes de presets `debugClock`).
- **`no-restricted-imports` sur `src/graphics/**/*.js`** : interdit l'import de `../ui/*`.
- **`no-restricted-globals: ['document']`** sur `src/gameplay/**/*.js`, `src/physics/**/*.js`, `src/app/{outboxConsumer,appController,profilerProvider,dynamicResScaler}.js`, `src/input/{actions,keyboardMouse,gamepad}.js` et `src/main.js`.
- **Couverture unitaire `>= 80 %` par fichier** : suites dédiées `tests/settingsStore.test.mjs`, `tests/ui_screens.test.mjs` et `tests/dual_channel_arch.test.mjs` (`99.44 %` lignes / `89.71 %` branches / `96.34 %` fonctions globalement).

---

## 5. Résultats mesurés (Couplage, Microbenchmarks V8 & A/B WebGL2)

### Réduction du couplage statique (`3bba119` → `P0–P3`)

| Indicateur | Avant (`3bba119`) | Après (`P0–P3`) | Delta |
| :--- | :-: | :-: | :-: |
| Contrôles fantômes `.sr-control` (`index.html`) | `22` | **`0`** | **`-100 %`** |
| Références `uiPanelRef` dans `src/` | `43` | **`2`** *(compat optionnelle `debugApi.js`, `0` dans `main.js`)* | **`-95.3 %`** |
| `document.*` dans `main.js`, `outboxConsumer.js`, `photoMode.js`, `actions.js`, `keyboardMouse.js` | `36` | **`0`** *(+1 lecture `win.document.visibilityState`)* | **`-97.2 %`** |
| Détecteurs AZERTY `getLayoutMap` dupliqués | `3` | **`1`** *(SSOT `src/core/keyboardLayout.js`)* | **`-66.7 %`** |
| Dépendances moteur dans `settingsPanel.js` / `hud.js` (F2) | `20` / `7` | **`1`** (`settingsStore`) / **`1`** (`profilerProvider`) | **`-92.6 %`** |

### Microbenchmarks V8 (Node.js local)

| Composant | Opérations | Latence / Isolation | Allocation / Effet de bord |
| :--- | :-: | :-: | :-: |
| `SettingsStore.patch({ volBgm })` | `10 000` | `audioRuns = 10 000` · **`gfxRuns = 0`** · **`uiRuns = 0`** | `0` recalcul WebGL/Bloom/PostFX sur réglage audio |
| `AppCommandBus.dispatch(CMD.*)` | `500 000` | **`10.9 ns / dispatch`** | `0.025 B/ev` amorti (`~0 B` steady-state) |
| `Outbox` + `outboxConsumer` (headless) | `100 000` | **`30.5 ns / event`** | `0` appel DOM sur la chaîne de dispatch |

### Benchmark A/B WebGL2 live (`MOBILE` + `HIGH`, 12 stages replay, `finalTrace = 2500 ms`)

#### Workstation Vulkan (`Intel Iris Xe`, A/B contrôlé `3bba119` vs `P0–P3`)

| Métrique (12 stages `MOBILE` + `HIGH`) | Sens optimal | Avant (`3bba119`) | Après (`P0–P3`) | Delta | Verdict |
| :--- | :-: | :-: | :-: | :-: | :--- |
| `MOBILE` / `HIGH` — FPS (1% Low, VSync 60 Hz) | `↑` plus haut = mieux | `60.18 (59.5)` / `60.23 (59.5)` | `60.17 (59.5)` / `60.25 (59.5)` | `-0.01` / `+0.02` | **Neutre (`=`, VSync lock)** |
| `HIGH` — CPU total `Sim+Prep+Sub` (ms) | `↓` plus bas = mieux | `5.63` (`1.52/1.05/3.06`) | **`5.45`** (`1.49/1.05/2.91`) | **`-0.18 ms` (`-3.2 %`)** | **Progression (`+`)** |
| `MOBILE` — JS Heap moyen (MB) | `↓` plus bas = mieux | `24.27` | **`21.57`** | **`-2.70 MB` (`-11.1 %`)** | **Progression (`+`)** |
| `DOM Nodes` (moy. 12 stages) | `↓` plus bas = mieux | `4 754` | **`4 435`** | **`-319` (`-6.7 %`)** | **Progression (`+`)** |
| `Blink Layouts` (somme 12 stages) | `↓` plus bas = mieux | `698` | `701` | `+3` (`+0.4 %`) | **Neutre (`=`, bruit)** |
| `Draw Calls` (`MOBILE` / `HIGH`) | `↓` plus bas = mieux | `87.5 / 102.67` | `87.5 / 102.67` | `0` | **Neutre (`=`, ISO)** |
| Trace `/s` — `blinkMs/s` | `↓` plus bas = mieux | `7.61` | `7.90` | `+0.29 ms/s` (`+3.8 %`) | **Légère régression (`-`, bruit)** |
| Trace `/s` — `gpuTotalMs/s` | `↓` plus bas = mieux | `1 236.52` | **`1 196.41`** | **`-40.11 ms/s` (`-3.2 %`)** | **Progression (`+`)** |

#### Redmi Note 13 Pro+ 5G (`Mali-G610 MC4`, ADB réel `3bba119` vs `P0–P3`)

| Métrique Redmi (`12` stages `MOBILE` + `HIGH`) | Sens optimal | Avant (`3bba119`) | Après (`P0–P3`) | Delta | Verdict |
| :--- | :-: | :-: | :-: | :-: | :--- |
| `MOBILE` — FPS moyen | `↑` plus haut = mieux | `114.20` | **`114.67`** | **`+0.47 FPS` (`+0.4 %`)** | **Progression (`+`)** |
| `MOBILE` — 1% Low FPS | `↑` plus haut = mieux | `56.62` | `54.97` | `-1.65 FPS` (`-2.9 %`) | **Légère régression (`-`)** |
| `MOBILE` — CPU total `Sim+Prep+Sub` (ms) | `↓` plus bas = mieux | `3.56` (`0.66/0.45/2.45`) | **`3.53`** (`0.65/0.42/2.46`) | **`-0.03 ms` (`-0.8 %`)** | **Progression (`+`)** |
| `MOBILE` — Jank > 16.7 ms | `↓` plus bas = mieux | `78` | **`70`** | **`-8` (`-10.3 %`)** | **Progression (`+`)** |
| `HIGH` — FPS moyen / 1% Low *(pic isolé `166 ms` S1)* | `↑` plus haut = mieux | `85.40 / 37.33` | `80.63 / 33.33` | `-4.77 / -4.00 FPS` | **Régression (`-`, thermique + pic S1)** |
| `HIGH` — JS Heap moyen (MB) | `↓` plus bas = mieux | `32.17` | **`29.79`** | **`-2.38 MB` (`-7.4 %`)** | **Progression (`+`)** |
| `DOM Nodes` (moy. 12 stages) | `↓` plus bas = mieux | `5 586` | **`4 782`** | **`-804` (`-14.4 %`)** | **Progression (`+`)** |
| `Blink Layouts` (somme 12 stages) | `↓` plus bas = mieux | `1 457` | **`1 455`** | **`-2` (`-0.1 %`)** | **Neutre / Progression (`=`)** |
| `PSS` final (KB) | `↓` plus bas = mieux | `330 828` | **`325 824`** | **`-5 004 KB` (`-1.5 %`)** | **Progression (`+`)** |
| Trace `/s` — `blinkMs/s` | `↓` plus bas = mieux | `19.28` | **`17.12`** | **`-2.16 ms/s` (`-11.2 %`)** | **Progression (`+`)** |
| Trace `/s` — `mainThreadMs/s` | `↓` plus bas = mieux | `1 432.73` | **`1 345.93`** | **`-86.80 ms/s` (`-6.1 %`)** | **Progression (`+`)** |
| Trace `/s` — `gpuRasterMs/s` | `↓` plus bas = mieux | `69.49` | **`51.28`** | **`-18.21 ms/s` (`-26.2 %`)** | **Progression (`+`)** |
| Trace `/s` — `gpuTotalMs/s` | `↓` plus bas = mieux | `4 221.39` | **`4 081.50`** | **`-139.89 ms/s` (`-3.3 %`)** | **Progression (`+`)** |
| Trace `/s` — `v8ExecuteMs/s` | `↓` plus bas = mieux | `2.54` | **`1.86`** | **`-0.68 ms/s` (`-26.8 %`)** | **Progression (`+`)** |
| Contexte thermique (`Bat` / `Skin` fin) | `↓` plus froid = mieux | `22.5→26.1 °C` / `40.7 °C` | `23.6→27.1 °C` / `41.5 °C` | `+1.1 °C` départ | **Condition défavorable (`-`)** |
