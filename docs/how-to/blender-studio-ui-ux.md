# How-To : Éditer l'UI/UX, les Tokens Deep Flight & les Safe-Zones Caméra 1:1 (`UI/UX Studio Hybride`)

Guide visuel **écran par écran et action par action** pour éditer en direct les tokens CSS Deep Flight et le layout HUD (`< 20 ms`), vérifier le contraste **WCAG AA/AAA** et `prefers-contrast: more`, authoring **1:1 à l'échelle du jeu directement depuis Blender `5.3.0`** (`IB UI` : Biome 3D S1–S3 + Arwing + Boss + caméra Chase `61,93°` + fond HUD DOM/CSS transparent pixel-exact + Safe-Zones `getBoundingClientRect()`) et exploiter la **découverte dynamique `S4+`** sur l'UI produit (`#start-screen`, `#end-screen`, `My Replays`).

## En 30 secondes — Les 4 Questions

| Question                              | Réponse simple et concrète |
| :------------------------------------ | :------------------------- |
| **Qu'est-ce qu'on a fait ?**          | Un studio hybride **1:1 ISO** : **IDE complet dans Blender `5.3.0` (`IB UI`)** mettant en scène le vrai monde 3D (`S1 Ocean / S2 Canyon / S3 Amazon` EEVEE Next `AgX`, Arwing à `y = 6,5 m` `scale = 0,68`, Boss 3D en mode `BOSS`, caméra Chase `20 mm` `vFOV = 61,93°`) coiffé d'un **fond caméra PNG RGBA transparent du vrai DOM/CSS/SVG** (`POST /studio/ui/render`, `1920×1080` `16:9` / `2400×1080` `20:9`), couplé au **Web Studio Overlay** (`?studio=1&uiStudio=1`, `0 B` en `dist/`) et au **SSOT JSON-First** (`assets/studio/ui/{theme,hud_layout,screens}.json`). |
| **À quoi ça sert ?**                  | Régler couleurs Deep Flight (`COLOR_GAMMA`), opacités, flous, chanfreins, marges/échelles HUD (`--hud-pad-x/y`, `--hud-scale`, `--reticle-scale/opacity`, `--airframe-scale`, `--banner-top`) et contrastes **WCAG AA/AAA** directement depuis Blender **ou** le navigateur avec rendu identique à l'échelle 1:1 (`0` FOUC en prod via `compile_ui_tokens.mjs`), et afficher automatiquement tout secteur `S4+` déclaré dans `assets/studio/levels/index.json`. |
| **Comment l'utiliser concrètement ?** | Lancer **`task blender:ui`** (1 commande) → éditer couleurs, opacités, layout HUD ou état (`TITLE / CORRIDOR / BOSS / PAUSE / MOBILE`) dans l'onglet Blender **`IB UI`** (sans scroll, 4 sections visibles simultanément) ou dans **`UI STUDIO`** → activer optionnellement **`Safe-Zones`** (`16:9` / `20:9` mesurés sur le vrai DOM) → cliquer **`Save`** (compile `styles/tokens.css` avec garde WCAG AA) ou **`Rollback`**. |
| **Quels garde-fous protègent prod ?** | `studioUiOverlay.js`, `uiThemeRuntime.js`, `uiSchema.js` et `assets/studio/ui/*` sont **strictement exclus (`0 B`)** de `dist/` (`task boot:budget`), `/studio/ui/{state,render,save,rollback,hud-snapshot}` exigent loopback `127.0.0.1` + `X-Studio-Token` + confinement `realpath` anti-symlink + validation WCAG AA + PNG `IHDR`/`IEND`, et `task blender:ui:check` verrouille la parité SHA-256 en CI. |

```mermaid
flowchart LR
  U["1. task blender:ui"] --> BL["2. Blender 5.3.0 IB UI (Stage 1:1 S1-S3 + Cam 61.93° + COLOR_GAMMA & HUD Sliders)"]
  BL <-->|"POST /studio/ui/render (RGBA 1920x1080 / 2400x1080 + measuredWidgets)"| BR["studio_bridge.mjs + studio_ui_renderer.mjs (127.0.0.1 + token)"]
  BR <-->|"WS ui.patch < 20 ms"| W["3. WebGL2 + Web Studio Overlay (?studio=1&uiStudio=1, 0 B dist/)"]
  BL -->|"Save / Rollback"| COMP["compile_ui_tokens.mjs → styles/tokens.css (WCAG AA + 0 FOUC)"]
```

---

## Prérequis & Lancement 1-Clic

- Extension `Iron Bastion Studio` installée : `task blender:install-ext`
- Ouverture **tout-en-un** (démarre le bridge local `127.0.0.1`, le serveur HTTP, ouvre le jeu WebGL2 avec `UI STUDIO` et lance Blender `5.3.0` sur une scène `S1 Ocean` 1:1 EEVEE Next `AgX` cadrée à `61,93°` avec le vrai HUD DOM/CSS transparent monté en fond caméra et l'onglet **`IB UI`** prêt sans scroll) :

```sh
task blender:ui
```

- En mode CI / headless sans ouverture navigateur : `NO_OPEN=1 task blender:ui`.
- Pour recompiler ou vérifier la parité `styles/tokens.css` ↔ `assets/studio/ui/*.json` :

```sh
task blender:ui:compile
task blender:ui:check
```

---

## Étape 1 — Écran Titre 1:1 (`S1–S4+ STUDIO GAUNTLET`) dans Blender & WebGL2

1. Côté **Blender `5.3.0`** (gauche), `gizmos_safezones.stage_iso_ui_world` charge le biome 3D `S1 Ocean` (nuages 360°, eau ridée, plateformes pétrolières, Arwing MK-IV à `z = 6,5 m`, caméra `IB_UI_Camera` `20 mm` `vFOV = 61,93°`, passepartout `0,92` cadré à gauche du panneau N sans gizmos parasites) et superpose en fond caméra le **vrai `#start-screen` HTML/CSS semi-transparent (`--ui-backdrop-bg`)** avec **`SECTOR 04 // STUDIO GAUNTLET`** sélectionné.
2. Côté **WebGL2** (droite), `#start-screen` charge dynamiquement `assets/studio/levels/index.json` via `src/ui/sectorCatalog.js` et affiche les **4 cartes secteurs** (`CORRIDOR`, `RED CANYON`, `GUIANA AMAZON` et **`STUDIO GAUNTLET` S4**, sans faux raccourci `KEY 4` réservé au Direct Boss Drop), tandis que `UI STUDIO` se docke automatiquement en haut à droite sans masquer les cartes ni `LAUNCH MISSION`.

![Étape 1 — Parité 1:1 Écran Titre S1–S4+ (STUDIO GAUNTLET) : Blender 5.3.0 EEVEE Next 61.93° + fond DOM/CSS transparent vs Iron Bastion WebGL2](/images/studio/phase6-01-title-s4-overlay-16-9.webp)

---

## Étape 2 — Authoring Direct depuis Blender `IB UI` (`< 20 ms`), WCAG AA/AAA & `prefers-contrast: more`

1. Dans la boîte **`Thème & WCAG`** ou **`Layout HUD`** de Blender **`IB UI`**, modifiez directement une couleur sRGB (`Cyan` → `#52e5ff`, `COLOR_GAMMA`), une opacité (`HUD Alpha` → `0,42`) ou une marge (`Pad X` → `34 px`) :
   - Blender pousse immédiatement `ui.patch` en WebSocket vers WebGL2 (`< 1 ms`) et déclenche en tâche de fond non-bloquante `POST /studio/ui/render` qui rafraîchit le fond HUD caméra 1:1 et l'indicateur **`WCAG AA PASS (6.22:1)`**.
2. Côté **WebGL2** (droite), l'onglet **`WCAG`** détaille les 13 paires texte/fond WCAG 2.1 et la case **`Simulate prefers-contrast: more`** (ou le bouton **`HC`** dans Blender) vérifie les surcharges haut contraste (`--hud-bg-alpha: 0.92`, `--mut: #eaf4ff`).

![Étape 2 — Édition live depuis Blender IB UI (#52e5ff, Pad X 34 px) répercutée 1:1 dans Blender et WebGL2 (< 20 ms) + audit WCAG AA/AAA](/images/studio/phase6-02-live-theme-wcag.webp)

---

## Étape 3 — Mode `CORRIDOR` 1:1 & Guides Safe-Zones Mesurés sur le Vrai DOM (`getBoundingClientRect`)

1. Cochez **`Safe-Zones`** (ou cliquez **`Apply`**) dans Blender **`IB UI`** et activez **`Show Safe Zones`** dans l'onglet **`HUD`** de WebGL2.
2. Contrairement à des boîtes statiques approximatives, `studio_ui_renderer.mjs` mesure les coordonnées exactes `getBoundingClientRect()` (`measuredWidgets`) de chaque widget réellement rendu par Chromium (`vitals`, `airframe`, `sectorChip`, `score`, `reticle`, `hints`, `comms`) : les cadres filaires `IB_SZ_*` épousent au pixel près le HUD réel dans Blender comme dans WebGL2 (`UI STUDIO` docké en bas à gauche hors des widgets HUD).

![Étape 3 — Corridor S1 1:1 : fond HUD RGBA pixel-exact + Safe-Zones filaires mesurés sur le vrai DOM dans Blender et WebGL2](/images/studio/phase6-03-corridor-hud-backdrop.webp)

---

## Étape 4 — État `BOSS` 1:1 (Boss Dreadnought 3D + HUD Combat Boss)

1. Dans Blender **`IB UI`**, passez l'état sur **`Boss`** puis cliquez **`Sync`** (ou modifiez directement le menu déroulant) :
   - **Blender** instancie automatiquement le Boss 3D du biome actif (`IB_iron_bastion`, `IB_canyon_goliath` ou `IB_mecha_boa`) à `(0, 68 m, floor_z + 8 m)` devant l'Arwing, ajuste la visée caméra Chase (`lookZ = -58 m`) et monte le vrai HUD Boss (`DREADNOUGHT IRON BASTION 74%`, bannière `CORE BARRICADE ACTIVE`, comms `PEPPY`).
   - **WebGL2** synchronise instantanément l'interface Boss en parité visuelle 1:1.

![Étape 4 — Combat Boss 1:1 : Dreadnought Iron Bastion 3D + plaque de vie Boss + bannière critique synchronisés entre Blender et WebGL2](/images/studio/phase6-04-boss-state-sync.webp)

---

## Étape 5 — Mode `MOBILE 20:9` (`2400×1080`, Stick Virtuel, Boutons Tactiles & Comms Centrées)

1. Sélectionnez **`Mobile`** (`20:9`) dans Blender **`IB UI`** :
   - **Blender** élargit le cadre caméra à **`2400×1080`** (`20:9`), affiche le vrai HUD tactile `touch-mode` (stick virtuel à gauche, `comms-box` centrée en bas sans collision avec `FIRE`, grappe d'actions à droite) et encadre `IB_SZ_touchLeft` / `IB_SZ_touchRight`.
   - **WebGL2** active le cadre ambre **`MOBILE 20:9 SAFE FRAME`** + `touch-mode` contraint en `20:9` avec la même disposition sans chevauchement.

![Étape 5 — Mode Mobile 20:9 1:1 : caméra 2400x1080 + HUD tactile complet + Safe-Zones Touch dans Blender et WebGL2](/images/studio/phase6-05-mobile-20-9-safezones.webp)

---

## Étape 6 — État `PAUSE` Vitre Dépolie, `Save` & `Rollback` Atomique depuis Blender

1. Passez l'état sur **`Pause`** : le tiroir semi-transparent **`PAUSED // SETTINGS`** (`--ui-backdrop-bg`) s'affiche par-dessus l'océan S1 et l'Arwing dans la vue caméra Blender comme dans WebGL2, et la résolution repasse automatiquement en **`16:9`** (`1920×1080`).
2. Cliquez **`Save`** tout en bas de **`IB UI`** (ou dans `UI STUDIO`) : le bridge valide les 3 JSON (`theme.json`, `hud_layout.json`, `screens.json`), impose **WCAG AA PASS** sur la palette standard **et** `highContrast` (sinon HTTP `422 wcag_aa_failed`), crée un snapshot dans `.cache/studio/ui_rollback/` et recompile atomiquement `styles/tokens.css`.
3. Cliquez **`Rollback`** : les JSON et `styles/tokens.css` précédents sont restaurés atomiquement sur disque et resynchronisés en direct vers Blender et WebGL2.

![Étape 6 — Modale PAUSED semi-transparente 1:1 sur scène S1 Ocean et cycle Save puis Rollback atomique depuis Blender IB UI](/images/studio/phase6-06-pause-save-rollback.webp)

---

## Découverte Dynamique `S4+` en UI Produit

Sans toucher `levelLoader.js`, `src/ui/sectorCatalog.js` lit `assets/studio/levels/index.json` au démarrage (avec fallback statique `S1–S3` hors-ligne, identifiants bornés `1..32`) et alimente automatiquement :

- **`#start-screen`** (`src/ui/startScreen.js` + `src/ui/menuNav.js`) : création dynamique des cartes `btn-start-level<N>` (`0 innerHTML`, badge `.rec` positionné en bas à droite sans collision sur 4+ colonnes), briefing, progression `localStorage` (`1..32`) et navigation 2D clavier/manette.
- **`#end-screen`** (`src/ui/statusStrings.js` + `src/ui/endScreen.js`) : enchaînement automatique `NEXT : SECTOR 04` après victoire `S3` dès qu'un secteur `S4+` est déclaré.
- **`My Replays`** (`src/ui/replayHistoryModal.js`) : libellés compacts data-driven (ex. `SEC-04 · STUDIO GAUNTLET`).

---

## Dépannage & Contrats Sécurité

| Symptôme | Cause / Garde-fou | Action |
| :--- | :--- | :--- |
| `Save` retourne HTTP `422` (`wcag_aa_failed`) | Contraste `< 4.5:1` sur la palette standard ou `highContrast` | Ajuster la couleur fautive jusqu'à afficher `WCAG AA PASS` dans `IB UI` ou l'onglet `WCAG` |
| `HUD Snapshot absent` dans Blender | Bridge local non démarré ou aucun rendu encore généré | Lancer via `task blender:ui` ou cliquer **`Render`** dans `IB UI` (`POST /studio/ui/render`) |
| `task blender:ui:check` échoue en CI | `styles/tokens.css` désynchronisé des JSON `assets/studio/ui/` | Lancer `task blender:ui:compile` |
| HTTP `401` / `403` / `429` sur `/studio/ui/*` | Hors `127.0.0.1`, `X-Studio-Token` invalide ou rafale `> 12 renders/s` | Utiliser l'instance lancée par `task blender:ui` (coalescence single-flight automatique) |
