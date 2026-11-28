# How-To : Personnaliser, Étendre et Auditer l'UI

Guide opérationnel pour régler l'opacité/FPS en jeu, ajouter un panneau conforme au Design System **Deep Flight** et exécuter l'audit automatisé `task probe:ui`.

---

## 1. Régler la transparence, le flou et le compteur FPS en jeu

1. En vol, ouvrir le menu pause (`Échap`, bouton `START` manette ou bouton tactile `II`).
2. Sélectionner l'onglet **`SYSTEM`** (`←` / `→` au clavier ou `LB` / `RB` à la manette).
3. Ajuster les contrôles live (appliqués instantanément sans rechargement et persistés dans `localStorage`) :
   - **`INTERFACE STYLE`** : basculer en 1 clic entre **`MINIMAL`** (`28 %` HUD, `68 %` Modal, sans blur — défaut mobile), **`GLASS`** (`58 %` HUD, `78 %` Modal — défaut desktop) et **`SOLID`** (`90 %` HUD, `96 %` Modal — contraste WCAG maximal en plein soleil).
   - **`HUD BACKGROUND`** (`0 % → 100 %`) et **`MENU & MODAL OPACITY`** (`35 % → 100 %`) : réglage fin ; passe automatiquement le style en `CUSTOM`.
   - **`GLASS BLUR`** : désactiver sur GPU mobile pour économiser la passe `backdrop-filter`.
   - **`FPS COUNTER`** : afficher ou masquer `#telemetry-badge` (actif par défaut ; compact `FPS` sur mobile/étroit).
4. Pour activer les inspecteurs développeur (`F2` Profiler, `F4` ST4D, `F5` Pilot Pipeline, `F6` Shadows, `F7` GI) : presser **`Ctrl+Shift+D`** ou lancer avec `?debug=1`.

---

## 2. Ajouter un panneau ou widget UI conforme

Respecter ces règles avant d'ouvrir une PR touchant `index.html`, `styles/*` ou `src/ui/*` :

1. **Zéro valeur hors tokens** : réutiliser exclusivement les variables de `styles/tokens.css` (`--ink`, `--mut`, `--cyan`, `--hud-vitals-bg`, `--ui-panel-bg`, `--ui-modal-bg`, `--hud-text-shadow`, etc.) et les classes partagées de `styles/components.css` (`.cut`, `.chip`, `.bar`, `.btn`, `.seg`, `.toggle`).
2. **Zéro style inline** dans `index.html` : utiliser `.is-hidden` pour masquer un élément et `styles/main.css` pour la mise en page.
3. **Zéro layout-thrash en vol** :
   - Pour tout texte mis à jour dans la boucle `rAF`, passer par `setCachedText` / `writeTextInPlace` (`src/ui/domFast.js`) afin d'éviter la recréation de nœuds `Text`.
   - Pour les barres et positions animées, n'animer que `transform` et `opacity` (`0` animation de `width`/`height`/`top`/`left`).
   - Poser `contain: layout style` sur le conteneur racine du widget HUD.
4. **Accessibilité obligatoire** :
   - Ne jamais supprimer le contour `:focus-visible` cyan hérité de `styles/components.css`.
   - Garantir une cible tactile `≥ 44 × 44 px` sur les boutons mobiles et modales (`role="dialog" aria-modal="true"` + focus-trap `Tab` si modale).
   - Couper toute pulsation ou transition longue sous `@media (prefers-reduced-motion: reduce)`.
5. **Couches ESLint** : ne jamais importer `src/gameplay/*`, `src/graphics/*` ou `src/audio/*` depuis `src/ui/*` hors injection de dépendances depuis `src/main.js`.

---

## 3. Lancer la boucle de vérification UI automatisée

### Sonde design complète (9 écrans + contrastes + 390×844 + clavier/manette)

```bash
OUT_DIR=/tmp/iron-bastion-ui-audit task probe:ui -- --tag after --gpu vulkan --frames 120
```

La sonde `scripts/probe_ui_design.mjs` lance un serveur statique isolé (`Cache-Control: no-store`) et vérifie automatiquement :
- **Parité des 17 tokens `:root`** (`tokenDiffs: []`) et chargement des 3 polices (`Chakra Petch`, `Barlow`, `Share Tech Mono`).
- **Couverture HUD `≤ 12 %`** en couloir et en combat de boss.
- **Contrastes WCAG** sur ciel plein soleil (`rgb(220,238,255)`) et fond sombre — en modes `GLASS` par défaut **et** `SOLID` (`15/15 ≥ 4.5:1`).
- **Parcours complets** au clavier seul (`11/11` étapes : Titre → Mission → Pause → Onglet → Reprise → Victoire → Focus-trap `Tab` → Défaite → Retry) et à la manette (`4/4` : `A`, `START`, `RB`, `B`).
- **`prefers-reduced-motion: reduce`** via CDP (`shieldBarAnim: "none"`, `shimmerAnim: "none"`, `coreChipAnim: "none"`).
- **Responsive `390×844`** (`overflowX: false`, `topHudOverlap: false`, `minTargetHeight >= 44`).
- **Captures PNG** de tous les écrans dans `OUT_DIR` pour inspection visuelle.

### Validation QA complète avant commit

```bash
task qa
task test:e2e:touch
```

Pour un benchmark matériel réel sur smartphone Android connecté en ADB (incluant `blinkLayoutCount`, `1% Low` et traces Chrome), suivre [Campagne benchmark ADB](../tutoriels/campagne-benchmark-adb.md) ou exécuter `task perf:matrix`.
