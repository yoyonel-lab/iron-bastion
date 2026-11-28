# ADR-0003 : Design System « Deep Flight » natif, Transparence adaptative & Zero-Layout-Churn DOM

- **Statut** : Accepté (`2026-11-28`)
- **Portée** : `styles/tokens.css`, `styles/components.css`, `styles/main.css`, `index.html`, `assets/previews/*.webp`, `src/core/settings.js`, `src/ui/domFast.js`, `src/ui/hud.js`, `src/ui/hudOverlays.js`, `src/ui/scorePopFlight.js`, `src/ui/comms.js`, `src/ui/startScreen.js`, `src/ui/menuNav.js`, `src/ui/pauseMenu.js`, `src/ui/settingsPanel.js`, `src/app/outboxConsumer.js`, `scripts/probe_ui_design.mjs`
- **Références** : [Design System & UI](../reference/design-system-et-ui.md) · [Architecture UI & Perf Blink](../explanation/architecture-ui-et-perf-blink.md) · [Benchmarks Multi-Plateformes](../reference/benchmarks-mobiles.md)

---

## 1. Contexte

La v0.5.0 d'Iron Bastion combinait des panneaux HUD historiques à opacité fixe, un tiroir de réglages plat `F3`, une fenêtre comms canvas 2D et des styles dispersés dans `styles/main.css`. L'implantation du nouveau design validé (**9 écrans**, maquette `docs/design/mockup.html`) devait simultanément :
1. Respecter le zéro-bundler / zéro-dépendance runtime du dépôt (ES Modules natifs).
2. Garantir l'accessibilité clavier/manette/mobile (`44 px`, focus-trap, `prefers-reduced-motion`) et la lisibilité sur ciel clair plein soleil.
3. Maintenir `120 Hz` sur GPU mobile TBDR (`Redmi Note 13 Pro+ 5G`, `Mali-G610 MC4`) sans régression Blink DOM ni surcoût `backdrop-filter`.

---

## 2. Options évaluées

| Option | Avantages | Rejet / Limite |
| :--- | :--- | :--- |
| **A. Introduire un framework UI (Preact / Lit / Tailwind)** | Composants réactifs standardisés | **Rejetée** : casse l'architecture zéro-bundler, ajoute une couche de réconciliation VDOM et un pipeline de build obligatoire pour le jeu. |
| **B. Opacité opaque unique (`0.85 / 0.95`) + FPS caché par défaut** | Contraste alpha nu maximal sans ombre portée, conformité littérale règle #7 | **Rejetée** après essai réel sur Redmi Note 13 Pro+ 5G : masque trop la scène 3D sur petit écran et prive le joueur mobile du retour FPS immédiat. |
| **C. Tokens CSS natifs + presets transparence adaptatifs + `domFast.js` + `contain` (Retenue)** | `0` dépendance runtime, migration mobile `MINIMAL 28 %` sans blur GPU, mode `SOLID` WCAG 100 % en 1 clic, `-87.1 %` layouts Blink | Demande une discipline stricte vérifiée par sonde (`task probe:ui`) et tests unitaires (`tests/hud_design.test.mjs`, `tests/pause_reports.test.mjs`). |

---

## 3. Décisions retenues

1. **Couche CSS en 3 fichiers stricts** : `styles/tokens.css` (17 tokens `:root` SSOT + variables live de surface), `styles/components.css` (primitives partagées `.cut`, `.chip`, `.bar`, `.btn`, `.seg`, `.toggle`), `styles/main.css` (mise en page des 9 écrans et breakpoints). Interdiction de définir ou référencer des variables hors `styles/tokens.css` et de placer des styles inline dans `index.html`.
2. **Transparence réduite par défaut & configurable** (`UI_THEME_PRESETS`, `UI_THEME_VERSION = 2`) :
   - Mobile (`pointer: coarse`) : **`MINIMAL`** (`HUD 28 %`, `Modal 68 %`, `uiBlur: false`) auto-appliqué y compris sur les anciens profils `localStorage`.
   - Desktop : **`GLASS`** (`HUD 58 %`, `Modal 78 %`, `uiBlur: true`).
   - Accessibilité plein soleil : **`SOLID`** (`HUD 90 %`, `Modal 96 %`, `15/15 ≥ 4.5:1` sans ombre) sélectionnable en 1 clic, et `--hud-text-shadow` activé automatiquement dès `hudOp < 0.78`.
3. **Compteur FPS léger visible par défaut (`showFps: true`)** : pilule compacte `FPS` sur mobile/étroit (écart `6 px` au-dessus des boutons tactiles `PHOTO` / `II`) et toggle dans `PAUSED → SYSTEM`, tandis que la barre dev `.hud-dev-bar` et les inspecteurs `F2/F4/F5/F6/F7` restent strictement verrouillés derrière `Ctrl+Shift+D` / `?debug=1`.
4. **Zero-Layout-Churn DOM (`src/ui/domFast.js` + CSS `contain`)** : toute mise à jour texte dans la boucle `rAF` mute le nœud `Text` existant in-place (`firstChild.nodeValue`) derrière un cache strict ; tous les conteneurs HUD portent `contain: layout style` (`contain: strict` sur `#offscreen-layer` et `#score-pop-layer` pour les popups de score magnétiques `src/ui/scorePopFlight.js`).
5. **Menus 100 % clavier, Briefing dynamique & Portrait mobile** : `src/ui/menuNav.js` unifie la navigation 2D de l'écran titre et la navigation par lignes/groupes/onglets de la modale Pause/Settings (skip `<details>` fermés) ; `src/ui/startScreen.js` pilote les aperçus WebP `assets/previews/*.webp` et descriptions dynamiques ; `#rotate-overlay` est restreint au vol actif pour permettre l'usage des menus et réglages en portrait mobile.

---

## 4. Invariants vérifiés en CI & Sondes

- `tests/hud_design.test.mjs` : couverture `100 %` sur `src/ui/domFast.js`, test espion prouvant **0 écriture DOM redondante** sur 30 frames boss+combo stables, et cycle complet de `src/ui/scorePopFlight.js` (projection 3D → courbe Bézier → pulse d'absorption → `SIM_EVENT.SCORE_POP`).
- `tests/menu_nav.test.mjs`, `tests/pause_reports.test.mjs` & `tests/settings.test.mjs` : grille clavier 2D, briefing dynamique 6 cibles, navigation modale complète (`↑↓←→`/`Q`/`E`/`Tab`/`Esc`), presets `MINIMAL`/`GLASS`/`SOLID` et migration `UI_THEME_VERSION = 2`.
- `task probe:ui` (`scripts/probe_ui_design.mjs`) : parité 17/17 tokens, couverture HUD `≤ 12 %`, contrastes `SOLID` et `GLASS`, parcours clavier (`11/11`) et manette (`4/4`), `prefers-reduced-motion`, `390×844` sans overflow ni chevauchement.

---

## 5. Conséquences mesurées (Redmi Note 13 Pro+ 5G, 30 runs ADB)

Comparaison empirique (`benchmarks/scenarios/iron-bastion-matrix-auto.json`, `finalTrace.durationMs = 2500 ms`) :
- **Blink Layouts (30 stages)** : `5 102` (`0dbbcc5`) → `22 141` (`D6`) → **`2 863`** (`D7`, **`-87.1 %`** vs D6, **`-43.9 %`** vs v0.5.0).
- **FPS moyen (5 presets)** : `86.3` → `89.8` → **`95.3 FPS`** (**`+10.5 %`** vs v0.5.0).
- **1% Low moyen (5 presets)** : `39.4` → `41.7` → **`50.2 FPS`** (**`+27.3 %`** vs v0.5.0 ; `MOBILE`: `56.6 → 79.6 FPS`, **`+40.6 %`**).
- **Jank `> 16.7 ms`** : `2 710` → `2 387` → **`1 971`** (**`-27.3 %`** vs v0.5.0).
