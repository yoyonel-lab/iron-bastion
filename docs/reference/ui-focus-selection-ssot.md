# Référence : SSOT Focus, Sélection & Désélection UI/UX

Spécification normative et **audit empirique exhaustif** (`180 / 180` contrôles live vérifiés via `getComputedStyle` sous Chromium) du système unique de focus, de sélection et de désélection de toute l'interface Iron Bastion (Clavier, Manette W3C/DS4/Xbox et Souris/Tactile).

---

## 1. Principe SSOT (Single Source of Truth)

Toute l'interface DOM partage **une seule chaîne de vérité** en 3 couches — aucun écran ni composant individuel ne doit redéfinir son propre `outline` ou `box-shadow` de focus :

1. **Tokens CSS uniques** (`styles/tokens.css`) : couleurs, épaisseurs, offsets, halos et teintes de surface focus.
2. **Règles CSS SSOT verrouillées** (`styles/components.css`) : 4 familles visuelles couvrant 100 % des contrôles interactifs (natifs, `clip-path`, composites `.d1-slider`, segments `.seg`), verrouillées en `!important` pour qu'aucun sélecteur `#id` (ex. `#btn-pause-abort.btn.danger`) ni feuille ultérieure (`styles/main.css`) ne puisse masquer un focus.
3. **Machine d'état de modalité d'entrée** (`src/ui/uiShell.js` + `src/main.js`) : classe `body.gamepad-nav` synchronisant le rendu `:focus` manette 1:1 avec `:focus-visible` clavier, et l'effaçant sur `pointerdown` souris/tactile.

```mermaid
flowchart LR
  K["Clavier (Tab / Flèches / Home / End)"] -->|":focus-visible natif"| SSOT["SSOT CSS Focus (styles/components.css)"]
  G["Manette (rAF gamepad.js → .focus())"] -->|"body.gamepad-nav + :focus"| SSOT
  P["Souris / Tactile (pointerdown)"] -->|"retire body.gamepad-nav"| OFF["Désélection visuelle focus"]
  SSOT -->|"clip-path: none"| M1["OUTLINE_CYAN (outline 2px + glow)"]
  SSOT -->|"clip-path: polygon() sombre"| M2["INSET_CYAN (inset 2px cyan2 + tint)"]
  SSOT -->|"clip-path: polygon() plein"| M3["INSET_BRIGHT (inset 2.5px blanc + lift)"]
  SSOT -->|".seg button"| M4["SEG_CYAN / SEG_BRIGHT (inset 2px / 2.5px)"]
```

---

## 2. Tokens SSOT (`styles/tokens.css`)

| Token                       | Valeur                                                                  | Usage                                                                                                                   |
| :-------------------------- | :---------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `--focus-ring-color`        | `var(--cyan2)` (`#8debff`)                                              | Couleur unique de l'anneau focus standard                                                                               |
| `--focus-ring-width`        | `2px`                                                                   | Épaisseur de l'anneau externe (`outline`)                                                                               |
| `--focus-ring-offset`       | `2px` (`4px` sur `.d1-slider`)                                          | Décalage externe pour séparation nette du bord                                                                          |
| `--focus-ring-glow`         | `0 0 14px rgba(56, 214, 255, 0.45)`                                     | Halo cyan externe sur contrôles non clippés                                                                             |
| `--focus-inset-ring`        | `inset 0 0 0 2px var(--cyan2), inset 0 0 18px rgba(56, 214, 255, 0.34)` | Anneau interne pour surfaces sombres `clip-path` (`.btn.ghost`, `.btn.danger`, `.cut`, `.seg button`)                   |
| `--focus-inset-ring-bright` | `inset 0 0 0 2.5px #ffffff, inset 0 0 16px rgba(255, 255, 255, 0.42)`   | Anneau interne haute visibilité sur surfaces pleines lumineuses (`.btn`, `.btn.danger.is-confirming`, `.seg button.on`) |
| `--focus-surface-bg`        | `rgba(18, 42, 66, 0.88)`                                                | Éclaircissement de fond au focus sur boutons sombres `clip-path`                                                        |

---

## 3. Règles de Sélection, Désélection & Parité d'Entrée

### 3.1 Pourquoi `body.gamepad-nav` est indispensable (heuristique Chromium)

Dans Chromium/Brave, l'API Gamepad est sondée depuis `requestAnimationFrame` (`src/input/gamepad.js`), ce qui **n'active pas** le flag interne `had_keyboard_event` après un clic souris. Par conséquent, `.focus()` appelé par la manette ne déclenche **pas** `:focus-visible`.

| Événement                                                                                                                                            | Effet sur `body.gamepad-nav` | Effet sur le focus DOM                                                                                                                                                                                |
| :--------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activité manette (`onActivityChange({ hasInput: true })`) ou appel `navigate*Gamepad` / `cycleFocus` / `scrubReplayGamepad` / `toggleReplaySettings` | **Ajoutée** (`true`)         | Anneau SSOT visible immédiatement sur tout élément focalisé                                                                                                                                           |
| Déconnexion dernière manette (`onActivityChange({ active: false })`)                                                                                 | **Retirée** (`false`)        | Retour comportement natif clavier/pointeur                                                                                                                                                            |
| Interaction pointeur (`document` `pointerdown`, passif)                                                                                              | **Retirée** (`false`)        | Supprime l'anneau persistant au clic souris/tactile                                                                                                                                                   |
| Activation `A/×` sur bouton deck replay (`replayBar.js`), popover (`replaySettingsMenu.js`) ou ligne My Replays (`replayHistoryModal.js`)            | Conservée (`true`)           | Le focus est **ré-appliqué** après `click()` si le contrôle reste visible et le modal/deck reste ouvert (jamais perdu vers `document.body`)                                                           |
| Ouverture du modal `MY REPLAYS` (`CMD.REPLAY_OPEN_HISTORY`)                                                                                          | Conservée                    | `uiShell.js` ne fait **pas** `blurActiveControl()` avant ouverture → `returnFocusEl` mémorise `#btn-my-replays` / `#btn-end-my-replays` et restaure le focus à la fermeture (`Esc`, `○/B`, `OPTIONS`) |
| Suppression d'un replay dans `MY REPLAYS`                                                                                                            | Conservée                    | Après `refresh()`, le focus bascule automatiquement sur le bouton `▶ PLAY` de la ligne suivante (ou `#btn-my-replays-close` si liste vide)                                                            |
| Ouverture de l'éditeur HSL DOM (`#ship-hsl-editor`) sur `SHIP` (`A/×` en `gamepad-nav` ou `Enter`/`Space` clavier)                                   | Conservée                    | Bloque le popup OS natif `<input type="color">` en `gamepad-nav`, focalise `#set-ship-hsl-h`, et `○/B` ou `ESC` ferme l'éditeur en restaurant le focus sur la puce couleur sans fermer Pause          |

### 3.2 Distinction stricte : « Sélectionné (état métier) » vs « Focalisé (curseur actif) »

Plusieurs widgets possèdent un **état actif persistant** (ex. secteur sélectionné sur le Briefing, preset actif dans Settings, bouton d'onglet courant) distinct du **curseur de navigation** :

| Composant                                                                                                | État actif (non focalisé)                                           | État focalisé (curseur clavier ou manette)                                                                            | Désélection (blur)                                              |
| :------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------- |
| `.mission-card.cut`                                                                                      | `.is-brief-active` : bord `1px` `--cyan`, fond `rgba(9,18,32,0.66)` | **INSET_CYAN** : anneau interne `2px` `--cyan2` + halo interne `18px` + fond `--focus-surface-bg` (instantané `0 ms`) | Retour à l'état `.is-brief-active` (`1px`) ou neutre (`--line`) |
| `.btn` plein (`LAUNCH`, `RESUME`, `RETRY`, `PLAY AGAIN`)                                                 | Dégradé cyan, texte `--bg0`                                         | **INSET_BRIGHT** : anneau interne `2.5px` blanc `#fff` + halo interne blanc + `brightness(1.1)` + `-1px`              | Retour au dégradé nominal                                       |
| `.btn.ghost` (`CLOSE ESC`, `RESTART`, `MISSION SELECT`, `CANCEL`, `NEXT`)                                | Fond sombre `rgba(10,22,38,0.6)`, bord `1px` `--line2`              | **INSET_CYAN** : anneau interne `2px` `--cyan2` + fond `--focus-surface-bg` + texte `#fff`                            | Retour au bord `1px` `--line2`                                  |
| `#btn-pause-abort.btn.danger` (normal)                                                                   | Fond sombre, bord interne `1px` rouge `0.5`                         | **INSET_CYAN** : anneau interne `2px` `--cyan2` (`!important` prime sur `#btn-pause-abort`)                           | Retour au bord `1px` rouge                                      |
| `#btn-pause-abort.btn.danger.is-confirming` (armé)                                                       | Dégradé rouge plein, texte `--bg0`                                  | **INSET_BRIGHT** : anneau interne `2.5px` blanc `#fff` (`!important`)                                                 | Retour au dégradé rouge armé                                    |
| `.seg button` (non actif / `.on`)                                                                        | Transparent ou fond plein `--cyan`                                  | **SEG_CYAN** (`inset 2px --cyan2`) / **SEG_BRIGHT** (`inset 2.5px #fff`)                                              | Retour état `.on` ou neutre                                     |
| `.toggle` / `.livery-btn` / `.pause-tab` / `.replay-pill` / `.chip` / `.d1-select` / `input` / `summary` | Style d'état nominal ou `.on`                                       | **OUTLINE_CYAN** : `outline: 2px solid var(--cyan2)` + `offset: 2px` + `box-shadow: var(--focus-ring-glow)`           | Retour au style nominal sans outline ni glow                    |
| `.d1-slider` (`input[type="range"]`)                                                                     | Piste neutre + poignée blanche                                      | **OUTLINE_CYAN** sur l'input + `.d1-slider:has(...)` (`offset: 4px`) + halo sur `.knob`                               | Retour piste neutre                                             |

### 3.3 Règle anti-latence (`0 ms` sur `box-shadow`)

Les transitions CSS `transition: box-shadow ...` sont **interdites** sur les éléments focalisables (supprimées sur `.mission-card` et `.livery-btn`) : la répétition manette s'exécute à `110 ms` (`MENU_REPEAT_RATE_SEC = 0.11`), une transition `150 ms` créait un retard visuel visible et des faux négatifs d'audit à `t = 0 ms`.

---

## 4. Résultats de l'Audit Empirique Live (Chromium WebGL2)

Sondage automatisé sur l'application réelle servie en HTTP local (`1280×720`, `getComputedStyle` avant focus, sous `body.gamepad-nav :focus`, et sous `:focus-visible` clavier après geste `Tab`) :

| Indicateur empirique                                                     | Direction |                Mesure                | Verdict                                                                  |
| :----------------------------------------------------------------------- | :-------: | :----------------------------------: | :----------------------------------------------------------------------- |
| Contrôles interactifs vivants audités                                    |    `↑`    | **`180`** (`16` écrans/vues/onglets) | **Couverture complète**                                                  |
| Contrôles avec focus manette visible (`t = 0 ms`)                        |    `↑`    |     **`180 / 180` (`100.0 %`)**      | **Progression (+)** (`177/180` avant retrait transition `.mission-card`) |
| Contrôles à focus invisible (`padInvisible`)                             |    `↓`    |               **`0`**                | **OK**                                                                   |
| Divergences Clavier `:focus-visible` ↔ Manette `body.gamepad-nav :focus` |    `↓`    |    **`0 / 180` (`100 %` parité)**    | **OK**                                                                   |
| Contrôles `clip-path` protégés par anneau `inset`                        |    `↑`    |       **`14 / 14` (`100 %`)**        | **OK**                                                                   |
| Conteneurs non-scroll coupant l'`outline` (`overflow: hidden`)           |    `↓`    |               **`0`**                | **OK**                                                                   |

> [!NOTE]
> Les `overflowRisks` signalés sur `#pause-body` (`overflow: hidden auto`) correspondent uniquement aux contrôles situés hors de la fenêtre de défilement avant `scrollIntoView({ block: 'nearest' })` — lors de la navigation réelle, `menuNav.js` fait défiler chaque contrôle dans la zone visible avant focus.

---

## 5. Inventaire Exhaustif des 180 Contrôles Audités (par écran)

Légende des modes SSOT vérifiés par `getComputedStyle` :

- **`OUTLINE_CYAN`** : `outline: 2px solid rgb(141, 235, 255)` + `offset: 2px` + `box-shadow: 0 0 14px rgba(56,214,255,0.45)`
- **`INSET_CYAN`** : `outline: none` + `box-shadow: inset 0 0 0 2px rgb(141, 235, 255), inset 0 0 18px rgba(56,214,255,0.34)` (surfaces sombres `clip-path`)
- **`INSET_BRIGHT`** : `outline: none` + `box-shadow: inset 0 0 0 2.5px #fff, inset 0 0 16px rgba(255,255,255,0.42)` (surfaces pleines `clip-path`)
- **`SEG_CYAN` / `SEG_BRIGHT`** : même anneaux internes sur boutons `.seg button` (inactif / `.on`)

### 5.1 Briefing — `#start-screen` (14 contrôles)

| Balise   | ID                      | Classes                         | Rôle / Libellé                                   |   Mode SSOT    | Clavier |  Manette   |
| :------- | :---------------------- | :------------------------------ | :----------------------------------------------- | :------------: | :-----: | :--------: |
| `button` | `bf-bgm-chip`           | `chip cy bf-chip-btn`           | BGM ON/OFF                                       | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `bf-sfx-chip`           | `chip cy bf-chip-btn`           | SFX ON/OFF                                       | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `bf-settings-chip`      | `chip bf-chip-btn bf-chip-icon` | Ouvrir Settings                                  | `OUTLINE_CYAN` |   ✅    | ✅ (`△/Y`) |
| `button` | `bf-input-chip`         | `chip cy bf-chip-btn`           | Mode d'entrée (`KEYBOARD`/`MOUSE`/`PLAYSTATION`) | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `btn-play`              | `btn`                           | `LAUNCH MISSION` (`clip-path`)                   | `INSET_BRIGHT` |   ✅    |     ✅     |
| `button` | `btn-start-level1`      | `mission-card cut`              | Sector 01 Corridor (`clip-path`)                 |  `INSET_CYAN`  |   ✅    |     ✅     |
| `button` | `btn-start-level2`      | `mission-card cut`              | Sector 02 Red Canyon (`clip-path`)               |  `INSET_CYAN`  |   ✅    |     ✅     |
| `button` | `btn-start-level3`      | `mission-card cut`              | Sector 03 Guiana Amazon (`clip-path`)            |  `INSET_CYAN`  |   ✅    |     ✅     |
| `button` | `btn-start-boss2`       | `chip hostile bf-boss-chip`     | Boss Goliath (`4`)                               | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `btn-start-boss3`       | `chip hostile bf-boss-chip`     | Boss Mecha-Boa (`5`)                             | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `btn-start-boss`        | `chip hostile bf-boss-chip`     | Boss Iron Bastion (`6`)                          | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `btn-watch-last-replay` | `chip cy bf-replay-chip`        | Watch Last Replay (si présent)                   | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `btn-import-replay`     | `chip bf-replay-chip`           | Import `.ibr2`                                   | `OUTLINE_CYAN` |   ✅    |     ✅     |
| `button` | `btn-my-replays`        | `chip cy bf-replay-chip`        | Ouvrir modal My Replays                          | `OUTLINE_CYAN` |   ✅    |     ✅     |

### 5.2 Modal My Replays — `#my-replays-modal` (6 contrôles types par état + `3×N` lignes)

| Balise   | ID                       | Classes                                  | Rôle / Libellé                             |   Mode SSOT    |  Clavier (`T9`)   |    Manette (`T2`)     |
| :------- | :----------------------- | :--------------------------------------- | :----------------------------------------- | :------------: | :---------------: | :-------------------: |
| `button` | `btn-my-replays-refresh` | `chip bf-replay-chip`                    | `REFRESH` (cible `Home`)                   | `OUTLINE_CYAN` |        ✅         |          ✅           |
| `button` | `btn-my-replays-import`  | `chip bf-replay-chip`                    | `IMPORT .IBR2`                             | `OUTLINE_CYAN` |        ✅         |          ✅           |
| `button` | `btn-my-replays-close`   | `btn ghost my-rep-close-btn`             | `CLOSE ESC` (`clip-path`)                  |  `INSET_CYAN`  |        ✅         |  ✅ (`○/B`, `START`)  |
| `button` | _(dynamique / ligne)_    | `chip bf-replay-chip cy my-rep-play-btn` | `▶ PLAY`                                   | `OUTLINE_CYAN` | ✅ (`←→` / `↑↓`)  |      ✅ (`A/×`)       |
| `button` | _(dynamique / ligne)_    | `chip bf-replay-chip my-rep-dl-btn`      | `⬇` Télécharger `.ibr2`                    | `OUTLINE_CYAN` |     ✅ (`←→`)     |      ✅ (`A/×`)       |
| `button` | _(dynamique / ligne)_    | `chip bf-replay-chip my-rep-del-btn`     | `✕` Supprimer (cible `End` dernière ligne) | `OUTLINE_CYAN` | ✅ (`←→` / `End`) | ✅ (`A/×` + recovery) |

### 5.3 Pause & Settings — `#pause-screen` (118 contrôles : 5 onglets + 107 réglages + 5 footer + 1 état armé)

| Zone / Onglet                                   |    Nb     | Contrôles vérifiés (`ID` / famille)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Modes SSOT                                                          |
| :---------------------------------------------- | :-------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| **Barre d'onglets** (`.pause-tabs`)             |    `5`    | `tab-btn-graphics`, `tab-btn-controls`, `tab-btn-audio`, `tab-btn-ship`, `tab-btn-system`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `OUTLINE_CYAN`                                                      |
| **Footer** (`.pause-foot`)                      |  `5 + 1`  | `btn-pause-resume` (`INSET_BRIGHT`), `btn-pause-restart` (`INSET_CYAN`), `btn-pause-abort` (`INSET_CYAN` normal / `INSET_BRIGHT` `.is-confirming`), `btn-pause-abort-cancel` (`INSET_CYAN`), `btn-pause-fullscreen` (`OUTLINE_CYAN`)                                                                                                                                                                                                                                                                                                                                              | `INSET_BRIGHT` / `INSET_CYAN` / `OUTLINE_CYAN`                      |
| **Onglet `GRAPHICS`** (dont `<details>` ouvert) |   `43`    | `btn-gpu-auto`, `5× .preset-btn` (`ULTRA..MOBILE`), `set-res-scale`, `4× DPR` (`.seg`), `3× MSAA` (`.seg`), `tog-fxaa`, `tog-specular-aa`, `set-ao-int`, `tog-gi-enabled`, `summary.adv-summary`, `9× .d1-select` (`set-pom`, `set-ao-mode`, `set-gi-mode`, `set-gi-quality`, `set-shadow-mode`, `set-water-refl`, `set-ship-refl`, `set-sun-mode`, `set-bloom-res`, `set-fps-floor`, `set-fps-cap`), `12× range` (`set-gi-int`, `set-shadow-str`, `set-water-shadow-str`, `set-water-swell-*`, `set-bloom-str`, `set-exposure`, `set-smoke-*`, `set-grain`, `set-ca`, `set-ibl`) | `OUTLINE_CYAN` + `SEG_CYAN` / `SEG_BRIGHT`                          |
| **Onglet `CONTROLS`**                           |   `27`    | `input-mode-pill`, `2× .toggle` (Haptic Feedback, Touch Auto-Fire), `btn-reset-keybindings`, `14× .remap-btn` (`btn-remap-*`), `set-pad-stick-dz`, `set-pad-trig-dz`, `set-pad-sens`, `set-pad-curve`, `btn-reset-gamepad-tuning`, `2× .seg` (Right/Left stick), `set-touch-scale`, `set-touch-opacity`, `ctrl-gamepad-guide` (`tabindex="0"`)                                                                                                                                                                                                                                    | `OUTLINE_CYAN` + `INSET_CYAN` (`.chip`) + `SEG_CYAN` / `SEG_BRIGHT` |
| **Onglet `AUDIO`** (dont `<details>` ouvert)    |   `14`    | `bgm-pill`, `sfx-pill`, `set-vol-master/bgm/sfx/comms`, `3× .toggle` (3D Spatial, Explosion Ducking, Orchestral BGM), `summary.adv-summary`, `set-sfx-sub/rev/del`, `set-aud-voices`                                                                                                                                                                                                                                                                                                                                                                                              | `OUTLINE_CYAN`                                                      |
| **Onglet `SHIP`** (dont `#ship-hsl-editor`)     | `22 + 14` | `3× .ship-cam-btn` (`3/4`, `TOP`, `REAR`), `6× .livery-btn` (Corneria..Emerald), `3× .seg` (Matte/Satin/Metallic), `5× input[color]` (`set-ship-primary/secondary/accent/trim/canopy`), `5× input[text]` hex (`hex-ship-primary/secondary/accent/trim/canopy`), + éditeur HSL DOM `#ship-hsl-editor` (`#btn-ship-hsl-close`, `3× input[range]` `set-ship-hsl-h/s/l`, `10× .ship-hsl-swatch`)                                                                                                                                                                                      | `OUTLINE_CYAN` + `INSET_CYAN` (`.chip`) + `SEG_CYAN` / `SEG_BRIGHT` |
| **Onglet `SYSTEM`** (mode `debug-unlocked`)     |   `22`    | `3× .seg` (Minimal/Glass/Solid), `set-hud-opacity`, `set-ui-modal-opacity`, `set-replay-opacity`, `4× .toggle` (Glass Blur, FPS Counter, Telemetry, Cloud Replay History), `btn-copy-version`, `5× btn-dbg-*` (`F2/F4/F5/F6/F7`), `6× select` debug (`set-ao/water/ship-refl/cloud/aa/wireframe-debug`)                                                                                                                                                                                                                                                                           | `OUTLINE_CYAN` + `SEG_CYAN` / `SEG_BRIGHT`                          |

### 5.4 Barre Replay & Popover Settings — `#replay-playback-bar` (45 contrôles IBR2 · 44 en replay JSON)

| Sous-vue                |  Nb  | Contrôles vérifiés (`ID` / classe)                                                                                                                                                                                                                            |   Mode SSOT    | Clavier | Manette (`T1`) |
| :---------------------- | :--: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------: | :-----: | :------------: |
| **Deck principal**      | `14` | `replay-scrubber` (ligne 0), `replay-btn-pause`, `replay-btn-prev-sector`, `replay-btn-exit`, `replay-btn-next-sector`, `replay-btn-restart`, `replay-btn-s1/s2/s3`, `replay-btn-speed`, `replay-btn-photo`, `replay-btn-cinema`, `replay-btn-audio`, `replay-btn-settings` (ligne 1) | `OUTLINE_CYAN` |   ✅    |       ✅       |
| **Popover `[main]`**    | `6`  | `replay-menu-speed`, `replay-menu-quality`, `replay-menu-all-settings`, `replay-menu-opacity`, `replay-btn-export`, `replay-btn-import`                                                                                                                      | `OUTLINE_CYAN` |   ✅    |       ✅       |
| **Popover `[speed]`**   | `10` | `replay-speed-back`, `replay-speed-dec`, `replay-speed-slider`, `replay-speed-inc`, `6× .replay-pill` (`0.25x..4x`)                                                                                                                                  | `OUTLINE_CYAN` |   ✅    |       ✅       |
| **Popover `[quality]`** | `7`  | `replay-quality-back`, `5× .replay-pill` (`ULTRA/HIGH/BALANCED/PERFORMANCE/MOBILE`), `replay-quality-all-settings`                                                                                                                                   | `OUTLINE_CYAN` |   ✅    |       ✅       |
| **Popover `[opacity]`** | `8`  | `replay-opacity-back`, `replay-opacity-dec`, `replay-opacity-slider`, `replay-opacity-inc`, `4× .replay-pill` (`10%/20%/45%/80%`)                                                                                                                    | `OUTLINE_CYAN` |   ✅    |       ✅       |

### 5.5 Écran de Fin — `#end-screen` (8 contrôles)

| Balise   | ID                                                                                       | Classes                   |   Mode SSOT    |
| :------- | :--------------------------------------------------------------------------------------- | :------------------------ | :------------: |
| `button` | `btn-retry-sector`, `btn-replay`                                                         | `btn` (`clip-path`)       | `INSET_BRIGHT` |
| `button` | `btn-mission-select`, `btn-next-sector`                                                  | `btn ghost` (`clip-path`) |  `INSET_CYAN`  |
| `button` | `btn-end-watch-replay`, `btn-end-save-ibr2`, `btn-end-import-ibr2`, `btn-end-my-replays` | `chip bf-replay-chip`     | `OUTLINE_CYAN` |

### 5.6 Barre Dev HUD — `.hud-dev-bar` (5 contrôles)

`btn-photo-hud`, `btn-profiler`, `btn-settings`, `btn-st4d-debug`, `btn-analysis` (`.dev-btn`) → **`OUTLINE_CYAN`** (`5/5`).

### 5.7 Contrôles Tactiles, Modale Rotation & Inspecteurs Debug (héritage SSOT statique)

Non affichés en session Desktop standard (`display: none` hors `body.touch-mode`, portrait mobile ou raccourcis `F2/F4/F6/F7/?reveal`), mais couverts automatiquement par les mêmes sélecteurs SSOT de `styles/components.css` :

- **HUD tactile & Barre Photo unifiée (`#touch-photo-bar`, `#photo-restore-ui`)** : `9× .touch-btn` (`touch-btn-fire/boost/brake/bank-l/bank-r/bomb/photo/pause`, `btn-fullscreen`), `2× range` optiques (`photo-focal-slider`, `photo-roll-slider`), `7× .touch-pill` (`photo-step-prev`, `photo-step-next`, `touch-photo-next/reset/hide/resume`, `photo-capture-btn`) et la pilule de restauration `#photo-restore-ui` (`SHOW UI [H]`) → héritent `OUTLINE_CYAN` (et la modalité tactile efface `body.gamepad-nav` sur `pointerdown`).
- **Modale portrait** : `#btn-rotate-pause` (`.btn.ghost`) → hérite `INSET_CYAN`.
- **Boutons fermeture mini** : `#btn-close-prof`, `#btn-close-set` (`.close-mini`) → héritent `OUTLINE_CYAN`.
- **Inspecteurs lazy (`src/ui/inspectorDom.js`, `shadowInspectorPanel.js`, `giInspectorPanel.js`, `revealInspector.js`)** : tous les `<button>` / `<input>` créés via `mkBtn()` héritent `OUTLINE_CYAN` sans règle locale.

---

## 6. Tradeoffs & Invariants de Non-Régression

| Décision                                                   | Ce qu'on achète                                                                                                          | Prix / ce qu'on cède                                                                                                   |
| :--------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- |
| **`!important` sur le bloc SSOT Focus (`components.css`)** | Garanti mathématiquement qu'aucun `#id` (`#btn-pause-abort`) ni style ultérieur dans `main.css` ne masque un focus       | Toute future exception visuelle volontaire de focus devra être déclarée dans `components.css` (jamais dans `main.css`) |
| **Classe `body.gamepad-nav` + clear sur `pointerdown`**    | Parité 100 % visuelle Clavier ↔ Manette même dans Chromium/Brave après clic souris ; zéro anneau résiduel au clic souris | 1 listener `pointerdown` passif sur `document` + 1 classe sur `body`                                                   |
| **Zéro `transition: box-shadow` sur widgets focalisables** | Focus instantané (`0 ms`) à la cadence de répétition manette (`110 ms`) + tests `getComputedStyle` déterministes         | Pas de fondu progressif du halo de bordure au survol sur `.mission-card` et `.livery-btn` (`transform` reste fluide)   |

### Invariants obligatoires pour tout futur composant UI

1. **Jamais** d'`outline: none` ou de `box-shadow` focus dans `styles/main.css` — tout passe par `styles/tokens.css` + `styles/components.css`.
2. Tout nouvel élément interactif utilisant `clip-path` **doit** porter `.btn`, `.cut` ou `.seg` (ou être ajouté au bloc `clip-path` de `styles/components.css`) pour utiliser `--focus-inset-ring`.
3. Tout bouton activé par manette qui appelle `.blur()` dans son listener `click` **doit** restaurer le focus dans son handler `activateGamepad()` si le contrôle reste monté et visible.
