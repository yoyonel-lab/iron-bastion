# Référence : Design System « Deep Flight » & UI DOM

Spécification technique de l'interface DOM superposée au canvas WebGL2 (**9 écrans** issus de la maquette de référence `docs/design/mockup.html`, zéro framework UI externe, zéro variable hors tokens).

---

## 1. Source unique des tokens (`styles/tokens.css`)

### Tokens sémantiques fixes (17 valeurs `:root`, parité stricte écran 09)

| Catégorie | Token | Valeur | Rôle sémantique |
| :--- | :--- | :--- | :--- |
| **Surfaces** | `--bg0` / `--bg1` / `--bg2` | `#04070d` / `#0b1322` / `#060b14` | Fonds profonds Deep Flight & contrôles natifs |
| **Encre** | `--ink` / `--mut` / `--dim` | `#eaf4ff` / `#b9c9db` / `#8ca2b8` | Hiérarchie typographique primaire / secondaire / tertiaire |
| **Panneaux & traits** | `--panel` / `--panel2` | `rgba(9, 18, 32, 0.88)` / `rgba(6, 13, 26, 0.95)` | Références verre sombre écran 09 |
| **Filets** | `--line` / `--line2` | `rgba(140, 200, 255, 0.18)` / `rgba(140, 200, 255, 0.32)` | Bordures 1 px et séparateurs |
| **États** *(couleur = état)* | `--cyan` / `--cyan2` | `#38d6ff` / `#8debff` | Nominal, focus clavier, CTA primaire, bouclier |
| **États** | `--green` | `#3be8a8` | Intégrité airframe, état `SAFE`, victoire, FPS nominal |
| **États** | `--amber` | `#ffb020` | Boost, bombes, lock-on, avertissement `CAUTION`, rang |
| **États** | `--red` | `#ff4d5e` | État critique (`≤ 30 %` bouclier / `≤ 40 %` coque), échec, danger |
| **États** | `--hostile` | `#ff7a3d` | Menaces boss, chevrons hors-écran, assauts directs |

### Polices & échelle spatiale

- **Polices** : `--fd` (`Chakra Petch`, titres / labels / chips), `--fb` (`Barlow`, corps & comms), `--fm` (`Share Tech Mono`, `font-variant-numeric: tabular-nums` sur **100 %** des chiffres).
- **Chanfrein & grille** : `--cut: 14px` (`12px` sur HUD compact, `16px` sur modales), pas `4 / 8 / 12 / 16 / 24 / 32 px` (`--sp-1` à `--sp-8`).

---

## 2. Surfaces configurables & Presets `UI_THEME_PRESETS`

Déclarés dans `src/core/settings.js` et synchronisés en temps réel sur `:root` par `src/ui/settingsPanel.js` (`PAUSED → SYSTEM`).

| Preset (`hudStyle`) | Cible par défaut | `hudBgOpacity` (`--hud-vitals-alpha`) | `uiModalOpacity` (`--ui-modal-alpha`) | `--ui-panel-alpha` | `--ui-backdrop-alpha` | `uiBlur` | Halo texte auto (`--hud-text-shadow`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`MINIMAL`** | **Mobile / tactile** (`pointer: coarse`) | `0.28` (`28 %`) | `0.68` (`68 %`) | `0.58` | `0.45` | `Off` (`0 px` GPU) | **Actif** (`hudOp < 0.78`) |
| **`GLASS`** | **Desktop** | `0.58` (`58 %`) | `0.78` (`78 %`) | `0.66` | `0.52` | `On` (`6 / 10 px`) | **Actif** (`hudOp < 0.78`) |
| **`SOLID`** | Haut contraste WCAG (1 clic) | `0.90` (`90 %`) | `0.96` (`96 %`) | `0.82` | `0.63` | `On` (`6 / 10 px`) | `none` |
| **`CUSTOM`** | Sliders utilisateur (`0–100 %` HUD, `35–100 %` Modal) | Libre | Libre | `0.85 × modal` | `0.66 × modal` | Libre | Auto si `hudOp < 0.78` |

- **Migration `UI_THEME_VERSION = 2`** (`src/core/settings.js`) : les anciens `localStorage` (`iron_bastion_v6_settings`) migrent automatiquement vers `MINIMAL` sur tactile et `GLASS` allégé sur desktop tout en préservant ensuite toute personnalisation explicite.
- **Compteur FPS (`showFps`)** : `true` par défaut partout (pilule compacte `FPS` uniquement sur `≤ 480 px` et tactile `max-height: 520 px`, écart `6 px` au-dessus de `#touch-btn-photo` / `#touch-btn-pause` à `top: 98px`), désactivable via `PAUSED → SYSTEM → FPS Counter`.

---

## 3. Catalogue des composants (`styles/components.css`)

| Composant | Sélecteur | Rôle & propriétés clés |
| :--- | :--- | :--- |
| Panneau chanfreiné | `.cut` / `.cut.strong` | `clip-path` chanfreiné + coins cyan `::before`/`::after`, fond live `--ui-panel-bg` / `--ui-modal-bg`, zéro `backdrop-filter` en `body.touch-mode` |
| Puces d'état | `.chip` (`.safe`, `.warn`, `.crit`, `.cy`, `.hostile`) | Étiquette majuscule + point lumineux `.dot`, fond `--hud-badge-bg` |
| Jauges | `.bar` / `.bar.seg` + `<i>` | Hauteur `9 px`, chanfrein `4 px`, mise à jour **uniquement** par `transform: scaleX(...)` (`0` layout), segments airframe 10 crans |
| Boutons CTA | `.btn`, `.btn.ghost`, `.btn.danger` | Hauteur min `44 px`, chanfrein `10 px`, glow réservé au CTA primaire et confirmation danger |
| Sélecteur segmenté | `.seg button` | Miroir interactif des `<select>` cachés (`data-sync-select`), `aria-pressed`, cible `44 px` en mobile |
| Interrupteur | `.toggle` | `role="switch"` + `aria-checked`, zone tactile `44 × 44 px` via `::before { inset: -11px 0 }` |
| Touche clavier | `kbd` | Mono tabulaire `--fm`, bordure inférieure `2 px`, contraste adapté sur `.btn` clair et `.btn.ghost` sombre |

---

## 4. Correspondance des 9 écrans ↔ DOM & modules

| # | Écran | Conteneur DOM | Modules pilotes |
| :-: | :--- | :--- | :--- |
| **01** | Briefing & lancement | `#start-screen.bf-screen` (`#brief-preview-frame` 16:10 + 6 vignettes `assets/previews/*.webp`, cartes secteur & boss dynamiques) | `src/ui/startScreen.js`, `src/ui/menuNav.js`, `src/ui/versionBadge.js` |
| **02** | HUD — vol & combat | `#hud` (`.hud-top-left`, `#hud-sector-chip`, `.score-box`, `#score-pop-layer`, `#telemetry-badge`, `#hud-hints`, `#comms-box`) | `src/ui/hud.js`, `src/ui/hudOverlays.js`, `src/ui/scorePopFlight.js`, `src/ui/comms.js`, `src/ui/domFast.js` |
| **03** | HUD — état critique | `#hud` + `#crit-vignette`, `#damage-arc`, `#crit-banner` | `src/ui/hud.js`, `src/ui/hudOverlays.js`, `src/ui/statusStrings.js` |
| **04** | Combat de boss | `#boss-panel`, `#boss-core-chip`, `#lock-hud` (`.lock-tag` transparent + glow ambre), `#offscreen-layer` | `src/ui/hud.js`, `src/ui/hudOverlays.js` |
| **05** | Transition de secteur | `#sector-banner.sector-transition` | `src/app/outboxConsumer.js`, `src/ui/hud.js` |
| **06** | Pause & réglages (4 onglets) | `#pause-screen` + `#settings-drawer` (`GRAPHICS`, `CONTROLS`, `AUDIO`, `SYSTEM`) | `src/ui/pauseMenu.js`, `src/ui/menuNav.js`, `src/ui/settingsPanel.js` |
| **07** | Rapport — victoire | `#end-screen.victory` (`#end-victory-body`, rang `S/A/B/C`, décomposition score) | `src/app/outboxConsumer.js`, `src/ui/statusStrings.js` |
| **08** | Rapport — échec | `#end-screen.defeat` (`#end-defeat-body`, conseil contextuel selon cause de mort) | `src/app/outboxConsumer.js`, `src/ui/statusStrings.js` |
| **09** | Système de design | `styles/tokens.css`, `styles/components.css`, `styles/main.css` | Vérifié par `scripts/probe_ui_design.mjs` (`task probe:ui`) |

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
  - `@media (prefers-reduced-motion: reduce)` désactive les pulsations (`.is-pulsing`, absorption `#score-val`), shimmers, trajectoires magnétiques (remplacées par fondu doux sur place) et transitions.
- **Porte développeur** : `.hud-dev-bar` et les inspecteurs `F2 / F4 / F5 / F6 / F7` sont masqués par défaut hors `body.debug-unlocked` (`Ctrl+Shift+D` ou `?debug=1`).

Pour comprendre l'architecture des modules UI et l'optimisation des layouts Blink, consulter [Architecture UI & Performance DOM/Blink](../explanation/architecture-ui-et-perf-blink.md).
