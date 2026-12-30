# How-To : Personnaliser, Étendre et Auditer l'UI

Guide opérationnel pour régler l'opacité/FPS en jeu, ajouter un panneau conforme au Design System **Deep Flight** et exécuter l'audit automatisé `task probe:ui`.

---

## 1. Régler la transparence, le flou et le compteur FPS en jeu

1. En vol, ouvrir le menu pause (`Échap`, bouton `START` manette ou bouton tactile `II`).
2. Sélectionner l'onglet **`SYSTEM`** (`←` / `→` au clavier ou `LB` / `RB` à la manette).
3. Ajuster les contrôles live (appliqués instantanément sans rechargement et persistés dans `localStorage`) :
   - **`INTERFACE STYLE`** : basculer en 1 clic entre **`MINIMAL`** (`15 %` HUD, `68 %` Modal, sans blur — défaut mobile), **`GLASS`** (`25 %` HUD, `78 %` Modal — défaut desktop) et **`SOLID`** (`90 %` HUD, `96 %` Modal — contraste WCAG maximal en plein soleil).
   - **`UI SCALE`** : ajuster globalement l'échelle des panneaux UI (**`90 %`** / **`100 %`** / **`110 %`**) via la variable racine `--ui-scale` sans altérer le canvas WebGL ni les coordonnées souris/tactiles.
   - **`HUD BACKGROUND`** (`0 % → 100 %`) et **`MENU & MODAL OPACITY`** (`35 % → 100 %`) : réglage fin ; passe automatiquement le style en `CUSTOM`.
   - **`GLASS BLUR`** : désactiver sur GPU mobile pour économiser la passe `backdrop-filter`.
   - **`REDUCE MOTION`** : pré-coché automatiquement si `@media (prefers-reduced-motion: reduce)` est actif ; masque les scanlines décoratives, fige le shimmer, coupe les pulsations et réduit les transitions (`body.reduce-motion`, persisté dans `iron_bastion_v6_settings`).
   - **`FPS COUNTER`** : afficher ou masquer `#telemetry-badge` (actif par défaut ; compact `FPS` sur mobile/étroit).
   - **Contraste système (`prefers-contrast: more` & `forced-colors: active`)** : surfaces opaques et bordures/focus natifs (`Highlight` / `ButtonText`) appliqués automatiquement en mode haut contraste OS / Windows High Contrast.
4. Pour activer les inspecteurs développeur (`F2` Profiler, `F4` ST4D, `F5` Pilot Pipeline, `F6` Shadows, `F7` GI) ainsi que les vues debug (`AO`, `Water`, `Ship Refl`, `Cloud`, `AA`, **`Wireframe`** / `?wireframe=1`) : presser **`Ctrl+Shift+D`** ou lancer avec `?debug=1`.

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
5. **Couches ESLint (`eslint.config.mjs`)** :
   - Interdiction absolue d'importer `src/graphics/*`, `src/audio/*`, `src/gameplay/*`, `src/physics/*`, `src/entities/*`, `src/app/*` ou `src/input/*` depuis `src/ui/*`.
   - Interdiction absolue d'utiliser `document` dans `src/main.js`, `src/gameplay/*`, `src/physics/*`, `src/app/{outboxConsumer,appController,profilerProvider,dynamicResScaler}.js` et `src/input/{actions,keyboardMouse,gamepad}.js`.

---

## 3. Étendre l'UI sans coupler le moteur (Recettes Dual-Channel)

### 3.1 Ajouter un nouveau réglage utilisateur

1. Déclarer la valeur par défaut (et sa borne dans `PRESETS` si nécessaire) dans `src/core/settings.js`.
2. Ajouter la clé dans le domaine pertinent (`graphics`, `audio`, `controls` ou `ui`) de `SETTING_DOMAINS` dans `src/core/settingsStore.js`.
3. Ajouter le contrôle dans `index.html` avec les attributs déclaratifs :
   - Groupe segmenté : `data-setting="<clé>"` (+ `data-type="int|bool|theme"`, `data-custom="1"`, `data-rebuild="1"` si la cible FBO doit être reconstruite) et `<button data-val="...">`.
   - Interrupteur booléen : `data-setting-bool="<clé>"` (`role="switch"`).
   - Slider / `<select>` : ajouter son descripteur dans `SLIDER_SPECS` ou `SELECT_SPECS` dans `src/ui/settingsPanel.js`.
4. Consommer la clé dans la façade du seul moteur abonné au domaine (`GraphicEngine.applySettings()`, `AudioEngine.applySettings()`, `touchControls.js` ou `settingsPanel.js`).

### 3.2 Ajouter une action (bouton UI, touche clavier ou bouton manette)

1. Ajouter une constante entière dans `CMD` (`src/core/commandBus.js`).
2. Câbler le bouton DOM dans `src/ui/uiShell.js` (et/ou le raccourci dans `src/input/keyboardMouse.js` / `src/input/gamepad.js`) via `commandBus.dispatch(CMD.<MA_COMMANDE>, payload)`.
3. Enregistrer le handler unique dans `src/app/appController.js` via `commandBus.handle(CMD.<MA_COMMANDE>, ...)`.
4. Couvrir le routage dans `tests/dual_channel_arch.test.mjs` (zéro DOM nécessaire côté `AppController`).

### 3.3 Exposer une nouvelle métrique dans le Profiler `F2`

1. Lire et formater la statistique dans `src/app/profilerProvider.js` (en réutilisant l'objet `snap` pour préserver `0` allocation par tick).
2. Afficher le champ depuis `snap` dans `src/ui/hud.js` via `writeProf(...)` (`src/ui/domFast.js`) — ne jamais injecter de sous-système moteur directement dans `hud.js`.

### 3.4 Personnaliser la livrée Arwing ou ajouter un preset (`SHIP`)

- **En jeu** : ouvrir Pause (`ESC`) → onglet **`SHIP`**. Choisir un des 6 presets (`Corneria`, `Star Wolf`, `Stealth`, `Valkyrie`, `Crimson Ace`, `Emerald`), basculer le fini (`Matte` / `Satin` / `Metallic`) ou ajuster les 5 sélecteurs couleur (`Primary Hull`, `G-Diffusers`, `Wingtips`, `Squadron Trim`, `Canopy Tint`). La prévisualisation 3D intégrée supporte l'orbite au glisser, le zoom molette / pinch 2 doigts et les angles `3/4`, `TOP`, `REAR`.
- **Dans le code** : ajouter une entrée dans `ARWING_LIVERIES` (`src/core/arwingLiveries.js`) puis un bouton `.livery-btn[data-livery="<KEY>"]` dans `index.html` (`#pause-tab-ship`). Le domaine réactif `ship` de `src/core/settingsStore.js` met à jour simultanément le vaisseau en vol (`world.arwing.applyLivery`) et le Hangar 3D (`shipPreview.syncLivery`), et persiste le choix dans `localStorage`. Voir aussi [Arwing V2 — Design & Géométrie](../reference/arwing-v2-design-et-geometrie.md).

---

## 4. Lancer la boucle de vérification UI automatisée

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
task test:e2e:controls
```

Pour un benchmark matériel réel sur smartphone Android connecté en ADB (incluant `blinkLayoutCount`, `1% Low` et traces Chrome), suivre [Campagne benchmark ADB](../tutoriels/campagne-benchmark-adb.md) ou exécuter `task perf:matrix`.

---

## 5. Audit déterministe 0-LLM (`task ui:detect` — `impeccable@4.13.22`)

Le wrapper [`scripts/ui_detect.mjs`](../../scripts/ui_detect.mjs) encapsule le binaire Rust épinglé **`impeccable` engine `v0.1.57`** (zéro dépendance npm, zéro LLM, télémétrie forcée à `false`) pour auditer automatiquement les anti-patterns UI/UX, contrastes WCAG, hiérarchies de titres et dérogations obsolètes.

### Commandes principales

```bash
# Audit complet (routes app + docs si dist/ construit + --report-unused-ignores)
task ui:detect

# Passe mobile ciblée en mode URL live
task ui:detect:live VIEWPORT=390x844

# Export SARIF 2.1.0 + JSON + annotations GitHub (mode observation CI)
task ui:detect -- --fail-on none --format github \
  --sarif-out /tmp/iron-bastion-ui-detect.sarif \
  --json-out /tmp/iron-bastion-ui-detect.json

# Vérification négative sur une fixture HTML isolée (doit retourner exit 2)
task --exit-code ui:detect -- --target /tmp/bad-ui.html --fail-on p0
```

### Architecture du pipeline

```mermaid
flowchart LR
  Pin["Binaire engine v0.1.57<br/>SHA-256 fail-closed + 0 symlink"] --> Tel["Télémétrie OFF<br/>config.json + env"]
  Tel --> Srv["Serveur HTTP 127.0.0.1:0<br/>confinement realpath + no-store"]
  Srv --> Live["Scan URL live (Chromium)<br/>app + docs dist/"]
  Tel --> Static["Passe statique<br/>--report-unused-ignores"]
  Live --> Gate["Normalisation URI relative<br/>+ Gate P0 (exit 0 / 2)"]
  Static --> Gate
  Gate --> Out["Text / JSON / SARIF 2.1.0 /<br/>GitHub annotations + Summary"]
```

### Codes de sortie & politique de waivers

|   Code    | Signification                                                                                  |
| :-------: | :--------------------------------------------------------------------------------------------- |
|    `0`    | Aucun finding bloquant sous la politique `--fail-on` (`p0`, `all` ou `none`).                  |
|    `1`    | Erreur opérationnelle (checksum SHA-256 invalide, cible introuvable, symlink refusé, timeout). |
|    `2`    | Au moins un finding bloquant détecté (ex. `low-contrast`, `skipped-heading`, `unused-ignore`). |
| `130/143` | Interruption par signal POSIX (`SIGINT` `130` / `SIGTERM` `143`) avec arrêt des sous-process.  |

- **Politique `.impeccable/config.json`** : chaque exception doit être motivée (`reason`) et ciblée (`files`). Le contrôle statique `--report-unused-ignores` impose **`0` waiver obsolète** (`unused-ignore` est classé `P0`).
- **Confidentialité des rapports** : `normalizeTargetUri` convertit les chemins internes en URI relatives au dépôt (mapping `iron-bastion/docs/<page>.html` → `docs/<page>.md` quand la source existe) et anonymise toute fixture hors dépôt en `external/<nom>` (`0` fuite de chemin machine).

### Tradeoffs assumés

| Choix technique                          | Ce que nous gagnons                                                         | Prix / limites acceptées                                                      |
| :--------------------------------------- | :-------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| **URL live (`127.0.0.1:0`) vs statique** | Contraste réel calculé sur CSS résolu, polices et layout `WxH`.             | Nécessite Chromium headless et un coût CPU/temps supérieur (`~10–20 s` CI).   |
| **Phase 3 non-bloquante en CI**          | Remontée SARIF 2.1.0 et annotations PR sans casser les livraisons en cours. | Ne bloque pas encore le merge (`--fail-on none`) avant calibration finale P0. |
| **Binaire Rust externe `engine 0.1.57`** | Analyse rapide, zéro dep npm, hash SHA-256 épinglé fail-closed.             | Cache CI dédié (~30 Mo) et mise à jour manuelle des digests lors d'un bump.   |
