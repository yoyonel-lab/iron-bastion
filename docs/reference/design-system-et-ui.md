# Référence : Design System « Deep Flight » & UI DOM

Spécification technique de l'interface DOM superposée au canvas WebGL2 (**9 écrans** issus de la maquette de référence `docs/design/mockup.html`, zéro framework UI externe, zéro variable hors tokens).

---

## 1. Source unique des tokens (`styles/tokens.css`)

### Tokens sémantiques fixes (17 valeurs `:root`, parité stricte écran 09)

| Catégorie                    | Token                       | Valeur                                                    | Rôle sémantique                                                   |
| :--------------------------- | :-------------------------- | :-------------------------------------------------------- | :---------------------------------------------------------------- |
| **Surfaces**                 | `--bg0` / `--bg1` / `--bg2` | `#04070d` / `#0b1322` / `#060b14`                         | Fonds profonds Deep Flight & contrôles natifs                     |
| **Encre**                    | `--ink` / `--mut` / `--dim` | `#eaf4ff` / `#b9c9db` / `#8ca2b8`                         | Hiérarchie typographique primaire / secondaire / tertiaire        |
| **Panneaux & traits**        | `--panel` / `--panel2`      | `rgba(9, 18, 32, 0.88)` / `rgba(6, 13, 26, 0.95)`         | Références verre sombre écran 09                                  |
| **Filets**                   | `--line` / `--line2`        | `rgba(140, 200, 255, 0.18)` / `rgba(140, 200, 255, 0.32)` | Bordures 1 px et séparateurs                                      |
| **États** _(couleur = état)_ | `--cyan` / `--cyan2`        | `#38d6ff` / `#8debff`                                     | Nominal, focus clavier, CTA primaire, bouclier                    |
| **États**                    | `--green`                   | `#3be8a8`                                                 | Intégrité airframe, état `SAFE`, victoire, FPS nominal            |
| **États**                    | `--amber`                   | `#ffb020`                                                 | Boost, bombes, lock-on, avertissement `CAUTION`, rang             |
| **États**                    | `--red`                     | `#ff4d5e`                                                 | État critique (`≤ 30 %` bouclier / `≤ 40 %` coque), échec, danger |
| **États**                    | `--hostile`                 | `#ff7a3d`                                                 | Menaces boss, chevrons hors-écran, assauts directs                |

### Polices & échelle spatiale

- **Polices** : `--fd` (`Chakra Petch`, titres / labels / chips), `--fb` (`Barlow`, corps & comms), `--fm` (`Share Tech Mono`, `font-variant-numeric: tabular-nums` sur **100 %** des chiffres).
- **Chanfrein & grille** : `--cut: 14px` (`12px` sur HUD compact, `16px` sur modales), pas `4 / 8 / 12 / 16 / 24 / 32 px` (`--sp-1` à `--sp-8`).
- **SSOT Focus, Sélection & Désélection** : voir la référence exhaustive [SSOT Focus, Sélection & Désélection UI](./ui-focus-selection-ssot.md) (tokens `--focus-*`, parité Clavier `:focus-visible` ↔ Manette `body.gamepad-nav :focus`, règles `clip-path` et audit empirique des `180` contrôles).

---

## 2. Surfaces configurables & Presets `UI_THEME_PRESETS`

Déclarés dans `src/core/settings.js` et synchronisés en temps réel sur `:root` par `src/ui/settingsPanel.js` (`PAUSED → SYSTEM`).

| Preset (`hudStyle`) | Cible par défaut                                                               | `hudBgOpacity` (`--hud-vitals-alpha` & touch fills) | `uiModalOpacity` (`--ui-modal-alpha`) | `replayBgOpacity` (`--replay-bg-alpha`) | `--ui-panel-alpha` | `--ui-backdrop-alpha` |      `uiBlur`      | Halo texte auto (`--hud-text-shadow`) |
| :------------------ | :----------------------------------------------------------------------------- | :-------------------------------------------------: | :-----------------------------------: | :-------------------------------------: | :----------------: | :-------------------: | :----------------: | :-----------------------------------: |
| **`MINIMAL`**       | **Mobile / tactile** (`pointer: coarse`)                                       |    `0.15` (`15 %`, `--touch-btn-bg-alpha: 0.14`)    |            `0.68` (`68 %`)            |             `0.20` (`20 %`)             |       `0.58`       |        `0.45`         | `Off` (`0 px` GPU) |      **Actif** (`hudOp < 0.78`)       |
| **`GLASS`**         | **Desktop**                                                                    |    `0.25` (`25 %`, `--touch-btn-bg-alpha: 0.23`)    |            `0.78` (`78 %`)            |             `0.25` (`25 %`)             |       `0.66`       |        `0.52`         | `On` (`5 / 10 px`) |      **Actif** (`hudOp < 0.78`)       |
| **`SOLID`**         | Haut contraste WCAG (1 clic)                                                   |    `0.90` (`90 %`, `--touch-btn-bg-alpha: 0.75`)    |            `0.96` (`96 %`)            |             `0.75` (`75 %`)             |       `0.82`       |        `0.63`         | `On` (`5 / 10 px`) |                `none`                 |
| **`CUSTOM`**        | Sliders utilisateur (`0–100 %` HUD & Touch, `35–100 %` Modal, `0–95 %` Replay) |             Libre (`0 %` = contour pur)             |                 Libre                 |                  Libre                  |   `0.85 × modal`   |    `0.66 × modal`     |       Libre        |        Auto si `hudOp < 0.78`         |

- **Migration `UI_THEME_VERSION = 3`** (`src/core/settings.js`) : les anciens `localStorage` (`iron_bastion_v6_settings`) en preset `MINIMAL` ou `GLASS` sont rafraîchis vers les défauts v3 (`MINIMAL` `15 %` HUD & Touch / `20 %` Replay sur tactile ; `GLASS` `25 %` sur desktop), tandis que les styles explicites `SOLID` et `CUSTOM` sont préservés (et toute personnalisation post-v3 persiste ensuite). Tous les éléments en jeu (Vitals, Score, Comms, Boss, FPS, boutons tactiles `BOMB`/`BANK`/`BRAKE`/`BOOST`/`FIRE` et stick) suivent `--hud-vitals-alpha` / `--touch-btn-bg-alpha` / `--touch-fire-bg-alpha` / `--hud-inset-alpha`.
- **Compteur FPS (`showFps`)** : `true` par défaut partout (pilule compacte `FPS` uniquement sur `≤ 480 px` et tactile `max-height: 520 px`, écart `6 px` au-dessus de `#touch-btn-photo` / `#touch-btn-pause` à `top: 98px`), désactivable via `PAUSED → SYSTEM → FPS Counter`.

|                        Mobile `MINIMAL` (`15 %` HUD & Touch)                         |                        Slider `0 %` (Contour pur, zéro fond)                         |
| :----------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------: |
| ![HUD et Touch MINIMAL 15% sur Redmi](/images/ui/redmi-hud-touch-minimal-15pct.webp) | ![HUD et Touch 0% contour pur sur Redmi](/images/ui/redmi-hud-touch-clear-0pct.webp) |

---

## 3. Catalogue des composants (`styles/components.css`)

| Composant          | Sélecteur                                              | Rôle & propriétés clés                                                                                                                                                                |
| :----------------- | :----------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Panneau chanfreiné | `.cut` / `.cut.strong`                                 | `clip-path` chanfreiné + coins cyan `::before`/`::after`, fond live `--ui-panel-bg` / `--ui-modal-bg`, zéro `backdrop-filter` en `body.touch-mode`                                    |
| Puces d'état       | `.chip` (`.safe`, `.warn`, `.crit`, `.cy`, `.hostile`) | Étiquette majuscule + point lumineux `.dot`, fond `--hud-badge-bg`                                                                                                                    |
| Jauges             | `.bar` / `.bar.seg` + `<i>`                            | Hauteur `9 px`, chanfrein `4 px`, mise à jour **uniquement** par `transform: scaleX(...)` (`0` layout), segments airframe 10 crans                                                    |
| Boutons CTA        | `.btn`, `.btn.ghost`, `.btn.danger`                    | Hauteur min `44 px`, chanfrein `10 px`, glow réservé au CTA primaire et confirmation danger                                                                                           |
| Sélecteur segmenté | `.seg button`                                          | Groupe déclaratif `[data-setting]` (`button[data-val]`) relié directement à `src/core/settingsStore.js` (`0` `<select>` caché `.sr-control`), `aria-pressed`, cible `44 px` en mobile |
| Interrupteur       | `.toggle`                                              | Contrôle déclaratif `[data-setting-bool]`, `role="switch"` + `aria-checked`, zone tactile `44 × 44 px` via `::before { inset: -11px 0 }`                                              |
| Touche clavier     | `kbd`                                                  | Mono tabulaire `--fm`, bordure inférieure `2 px`, contraste adapté sur `.btn` clair et `.btn.ghost` sombre                                                                            |

---

## 4. Correspondance des 9 écrans ↔ DOM & modules

|   #    | Écran                                            | Conteneur DOM                                                                                                                                                                              | Modules pilotes                                                                                                                                                                                                                                                                            |
| :----: | :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **01** | Briefing & lancement                             | `#start-screen.bf-screen` (`#brief-preview-frame` 16:10 + 6 vignettes `assets/previews/*.webp`, cartes secteur & boss dynamiques)                                                          | `src/ui/startScreen.js`, `src/ui/uiShell.js`, `src/ui/menuNav.js`, `src/ui/versionBadge.js`, `src/core/keyboardLayout.js`                                                                                                                                                                  |
| **02** | HUD — vol & combat                               | `#hud` (`.hud-top-left`, `#hud-sector-chip`, `.score-box`, `#score-pop-layer`, `#telemetry-badge`, `#hud-hints`, `#comms-box`)                                                             | `src/ui/hud.js`, `src/ui/hudOverlays.js`, `src/ui/scorePopFlight.js`, `src/ui/comms.js`, `src/ui/domFast.js`, `src/app/profilerProvider.js`                                                                                                                                                |
| **03** | HUD — état critique                              | `#hud` + `#crit-vignette`, `#damage-arc`, `#crit-banner`                                                                                                                                   | `src/ui/hud.js`, `src/ui/hudOverlays.js`, `src/ui/statusStrings.js`                                                                                                                                                                                                                        |
| **04** | Combat de boss                                   | `#boss-panel`, `#boss-core-chip`, `#lock-hud` (`.lock-tag` transparent + glow ambre), `#offscreen-layer`                                                                                   | `src/ui/hud.js`, `src/ui/hudOverlays.js`                                                                                                                                                                                                                                                   |
| **05** | Transition de secteur                            | `#sector-banner.sector-transition`                                                                                                                                                         | `src/ui/sectorBanner.js`, `src/app/outboxConsumer.js`, `src/ui/hud.js`                                                                                                                                                                                                                     |
| **06** | Pause & réglages (5 onglets) + Controls Guide 3D | `#pause-screen` + `#settings-drawer` (`GRAPHICS`, `CONTROLS`, `AUDIO`, `SHIP`, `SYSTEM`) + `#controls-showcase-modal` (`#cs-test-canvas` 3D live + `CLAVIER/SOURIS`, `MANETTE`, `TACTILE`) | `src/ui/pauseMenu.js`, `src/ui/menuNav.js`, `src/ui/settingsPanel.js`, `src/ui/controlsShowcaseModal.js`, `src/ui/controlsDiagrams.js`, `src/graphics/controlsTestStage.js`, `src/ui/uiShell.js`, `src/core/settingsStore.js`, `src/core/arwingLiveries.js`, `src/graphics/shipPreview.js` |
| **07** | Rapport — victoire                               | `#end-screen.victory` (`#end-victory-body`, rang `S/A/B/C`, décomposition score)                                                                                                           | `src/ui/endScreen.js`, `src/app/outboxConsumer.js`, `src/ui/statusStrings.js`                                                                                                                                                                                                              |
| **08** | Rapport — échec                                  | `#end-screen.defeat` (`#end-defeat-body`, conseil contextuel selon cause de mort)                                                                                                          | `src/ui/endScreen.js`, `src/app/outboxConsumer.js`, `src/ui/statusStrings.js`                                                                                                                                                                                                              |
| **09** | Système de design & Mode Photo                   | `styles/tokens.css`, `styles/components.css`, `styles/main.css`, `#photo-hud`                                                                                                              | `src/ui/photoOverlay.js`, `src/gameplay/photoMode.js`, vérifié par `scripts/probe_ui_design.mjs` (`task probe:ui`)                                                                                                                                                                         |

- **Briefing dynamique & vignettes (`src/ui/startScreen.js`)** : `BRIEFING_CATALOG` (6 entrées : 3 secteurs + 3 assauts boss directs) met à jour en direct titre, eyebrow, description, touche CTA (`LAUNCH MISSION`) et aperçu WebP `640×400` (`assets/previews/*.webp`) au survol, focus clavier ou déplacement par flèches.
- **Popups de points magnétiques & `LOCK` lumineux (`src/ui/scorePopFlight.js`, `styles/main.css`)** : à chaque destruction (`SIM_EVENT.SCORE_POP`), `+<points>` (fond transparent, glow subtil cyan / ambre `≥500` / vert `≥2000`) apparaît sur la position écran projetée de l'ennemi, puis suit une courbe de Bézier accélérée vers `#score-val` (pulse d'absorption à l'arrivée, `contain: strict`, `0` reflow). `#lock-hud .lock-tag` adopte le même rendu transparent + glow ambre subtil.

---

## 5. Budgets mesurés, Responsive & Accessibilité

- **Surface HUD (`1440×900` ref.)** : Corridor **8.27 %** · Boss **11.84 %** (budget `≤ 12 %`).
- **Contrastes WCAG sur fonds effectifs** :
  - Fond sombre : **88/88 sondes ≥ 4.5:1** (`min 5.57:1`).
  - Ciel plein soleil (`rgb(220,238,255)`) en mode **`SOLID`** (alpha nu sans ombre) : **15/15 sondes ≥ 4.5:1** (`min 5.80:1`).
  - Modes translucides **`GLASS` / `MINIMAL`** : lisibilité ciel clair assurée par le halo sombre automatique `--hud-text-shadow`.
- **Accessibilité & Navigation 100 % clavier (`src/ui/menuNav.js`)** :
  - Focus clavier cyan universel (`outline: 2px solid var(--cyan)`, focus inset `.seg button:focus-visible` non rogné par `clip-path`, halo `.d1-slider:has(input:focus-visible)`).
  - `#start-screen` : navigation spatiale 2D (`↑↓←→`, `Tab`/`Shift+Tab`, `Home`/`End`, `Enter`/`Space`) incluant la barre supérieure (`BGM`/`SFX`/`⚙`/`KEYBOARD`), le CTA, les 3 secteurs et les 3 boss ; raccourcis directs `1–6`.
  - `#pause-screen` & `#end-screen` : `role="dialog" aria-modal="true"`, piège de focus `Tab`/`Shift+Tab` ignorant les `<details>` fermés, navigation ligne par ligne (`↑↓` + auto-scroll), groupes segmentés/footer (`←→`), ajustement natif des sliders (`←→`), changement d'onglet rapide (`←→` sur onglets, `Q`/`E`/`PageUp`/`PageDown`/`[`/`]`), `Esc` pour fermer et restaurer le focus.
  - **Mobile portrait** : `#start-screen`, `#pause-screen` et `#end-screen` restent utilisables en portrait (`390×844` vérifié sans overflowX ni chevauchement, cibles `≥ 44 px`) ; `#rotate-overlay` n'apparaît qu'en vol actif (`#hud.visible` non pausé).
  - **`@media (prefers-reduced-motion: reduce)` + toggle SYSTEM `REDUCE MOTION` (`body.reduce-motion`)** : pré-coché selon la préférence OS, persistant dans `iron_bastion_v6_settings` ; masque les scanlines (`.bf-scanlines`, `.sect-scanlines`, `.rep-scanlines`, `.pause-scanlines`), fige le shimmer, coupe les pulsations (`.is-pulsing`, absorption `#score-val`), remplace les trajectoires magnétiques par un fondu sur place (`scorePopFlight.js`) et réduit toutes les transitions non essentielles.
  - **Échelle UI (`--ui-scale` : `0.9` / `1.0` / `1.1`) & Contraste système** : réglage `UI SCALE` dans `PAUSED → SYSTEM`, support `@media (prefers-contrast: more)` (renforcement des alphas et bordures) et `@media (forced-colors: active)` (bordures `CanvasText`/`ButtonText`, états ON `Highlight`/`HighlightText`, focus `outline: 3px solid Highlight`).
- **Porte développeur** : `.hud-dev-bar` et les inspecteurs `F2 / F4 / F5 / F6 / F7` sont masqués par défaut hors `body.debug-unlocked` (`Ctrl+Shift+D` ou `?debug=1`).

---

## 6. Contrat Dual-Channel UI ↔ Moteur (`ADR-0004`)

### 6.1 Domaines réactifs `SETTING_DOMAINS` (`src/core/settingsStore.js`)

Toute modification passe par `settingsStore.patch(partial, opts)` ou `settingsStore.applyPreset(name)`. Seuls les abonnés du domaine touché sont notifiés (`0` recalcul WebGL sur un patch `audio`, `controls` ou `ui`) :

| Domaine        | Clés gouvernées                                                                                                                                                                                                                                                                                                       | Abonnés principaux                                                                                                                                         |
| :------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`graphics`** | `preset`, `resScale`, `resCeiling`, `dprCap`, `msaa`, `pomMode`, `aoMode`, `aoIntensity`, `giMode`, `giQuality`, `giIntensity`, `staticShadowMode`, `staticShadowStrength`, `waterReflectionMode`, `shipReflectionMode`, `sunMode`, `cloudMode`, `bloomStr`, `bloomDiv`, `exposure`, `grain`, `ca`, `ibl`, `fpsFloor` | `GraphicEngine.applySettings()` (`src/graphics/GraphicEngine.js`), `src/app/dynamicResScaler.js`                                                           |
| **`audio`**    | `preset`, `volMaster`, `volSfx`, `volBgm`, `volComms`, `sfxSubGain`, `sfxReverbMix`, `sfxDelayMix`, `audioSpatial`, `audioDucking`, `audioMaxVoices`                                                                                                                                                                  | `AudioEngine.applySettings()` (`src/audio/AudioEngine.js`)                                                                                                 |
| **`controls`** | `touchScale`, `touchOpacity`, `touchLeftHanded`, `haptics`, `autoFire`, `gamepadStickDeadzone`, `gamepadTriggerDeadzone`, `gamepadSensitivity`, `gamepadCurve`, `keyBindings`                                                                                                                                         | `src/input/touchControls.js`, `src/input/haptics.js`, `src/input/gamepad.js`, `src/input/keyboardMouse.js`, `src/input/steer.js`, `src/ui/uiShell.js`      |
| **`ui`**       | `hudStyle`, `hudBgOpacity`, `uiModalOpacity`, `replayBgOpacity`, `uiBlur`, `reduceMotion`, `uiScale`, `showFps`, `telemetry`, `replayCloud`                                                                                                                                                                           | `src/ui/settingsPanel.js` (variables CSS `:root`, `body.reduce-motion`, `--ui-scale`, `#telemetry-badge`), `src/ui/replayBar.js`, `src/app/replayCloud.js` |

_(Compatibilité benchmarks : `settingsStore.settings === window.__IRON_BASTION__.settings` ; `window.__IRON_BASTION__.applySettings(rebuild)` délègue à `settingsStore.commit({ rebuildTarget })`.)_

### 6.2 Catalogue des 31 commandes `CMD.*` (`src/core/commandBus.js`)

Émises par `src/ui/uiShell.js`, `src/input/keyboardMouse.js`, `src/input/touchControls.js` et `src/input/gamepad.js` ; consommées centralement par `src/app/appController.js` (`10.9 ns/dispatch`, `~0 B` GC) :

| Groupe                    | Commandes `CMD.*`                                                                                                                                   | Cible dans `AppController`                                                                                 |
| :------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| **Mission**               | `MISSION_START`, `MISSION_RETRY`, `MISSION_ABORT`, `MISSION_NEXT_SECTOR`, `TRANSITION_SKIP`                                                         | `sim.startMission`, `sim.retrySector`, `sim.skipTransition`, `returnToMissionSelect`                       |
| **Modales & Navigation**  | `PAUSE_TOGGLE`, `SETTINGS_TOGGLE`, `UI_PAUSE_CYCLE_TAB`, `UI_DIALOG_KEY`, `UI_START_NAV_KEY`, `UI_OPEN_CONTROLS_SHOWCASE`, `UI_OPEN_CONTROLS_REMAP` | `uiShell.pauseMenu`, `uiShell.settingsPanel`, `controlsShowcaseModal`, `uiShell`                           |
| **Replays & Historique**  | `REPLAY_WATCH_LAST`, `REPLAY_SAVE_IBR2`, `REPLAY_IMPORT_BYTES`, `REPLAY_EXIT`, `REPLAY_OPEN_HISTORY`, `REPLAY_PLAY_CLOUD`                           | `replaySession` (`src/app/replaySession.js`) + modale `#my-replays-modal` (`src/ui/replayHistoryModal.js`) |
| **Mode Photo**            | `PHOTO_TOGGLE`, `PHOTO_NEXT_TARGET`, `PHOTO_RESET_VIEW`, `PHOTO_TOGGLE_CHROME`                                                                      | `photoMode` (`src/gameplay/photoMode.js`) + `photoOverlay` (barre `#touch-photo-bar` desktop + mobile)     |
| **Audio / Input / Comms** | `AUDIO_TOGGLE_BGM`, `AUDIO_TOGGLE_MUTE`, `INPUT_TOGGLE_MOUSE_AIM`, `COMMS_DISMISS`                                                                  | `AudioEngine`, `state.mouseAim`, `uiShell.comms`                                                           |
| **Inspecteurs Debug**     | `DEBUG_TOGGLE_PROFILER`, `DEBUG_TOGGLE_ST4D`, `DEBUG_TOGGLE_ANALYSIS`, `DEBUG_TOGGLE_SHADOWS`, `DEBUG_TOGGLE_GI`                                    | Chargement paresseux des modules debug + `uiShell`                                                         |

_(Modale `#my-replays-modal` : réutilise les tokens partagés `--ui-backdrop-bg`, `--ui-modal-bg` et `--ui-blur` pour `MINIMAL`/`GLASS`/`SOLID`, construit 100 % du DOM par `textContent` sans `innerHTML`, affiche les chips `LOCAL` / `QUEUED` / `SIM vX ⚠`, et s'intègre dans le dépilement `Escape` prioritaire `replayBar → my-replays-modal → endScreen/settings` avec restauration du focus.)_

_(Profils périphériques SSOT : `src/core/keyboardLayout.js` pour AZERTY/QWERTY et `src/core/gamepadProfile.js` pour les glyphes dynamiques PlayStation DualShock 4/5 vs Xbox/Générique ; boutons tactiles `◀ BANK` / `BANK ▶` ISO `Hold / 2×` et `#btn-fullscreen` dédiés dans `#touch-controls`.)_

### 6.3 Verrous statiques CI (`eslint.config.mjs`)

- **`src/ui/**/*.js`** : `no-restricted-imports` bloque `../graphics/**`, `../audio/**`, `../gameplay/**`, `../physics/**`, `../entities/**`, `../app/**`, `../input/**` _(seule exception : `src/ui/shadowInspectorPanel.js` pour les constantes de presets `debugClock`)_.
- **`src/graphics/**/*.js`** : `no-restricted-imports` bloque `../ui/*`.
- **`no-restricted-globals: ['document']`** : interdit tout accès DOM global dans `src/gameplay/**`, `src/physics/**`, `src/main.js`, `src/app/outboxConsumer.js`, `src/app/appController.js`, `src/app/profilerProvider.js`, `src/app/dynamicResScaler.js`, `src/input/actions.js`, `src/input/keyboardMouse.js` et `src/input/gamepad.js`.
- **Agrégateur Profiler F2 (`src/app/profilerProvider.js`)** : fournit un snapshot réutilisable unique à `src/ui/hud.js` (qui n'a plus aucune référence directe vers `renderer`, `postfx`, `staticShadows`, `waterReflections`, `waterPenetration`, `auditVram` ou `sound`).

Pour comprendre l'architecture Dual-Channel, les microbenchmarks V8 et les résultats A/B complets, consulter [Architecture UI & Performance DOM/Blink](../explanation/architecture-ui-et-perf-blink.md) et [ADR-0004](../adr/0004-architecture-dual-channel-ui-moteur.md).
