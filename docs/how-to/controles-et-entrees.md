# Comment configurer contrôles, tactile et manette

Ce guide décrit les méthodes de pilotage ISO supportées par **Iron Bastion** (Clavier AZERTY/QWERTY, Souris, Tactile et Manette DualShock 4 / DualSense / Xbox / W3C Standard) et leurs priorités d'arbitrage temps réel (`Clavier > Tactile > Manette > Souris`). Toutes les actions combat discrètes transitent par la file tick-boundary `src/core/tickInputQueue.js`, consommée de manière déterministe en frontière de tick `60 Hz` indépendamment du taux de rafraîchissement (`60 / 120 / 240 Hz`).

## Écran interactif Controls Guide & Banc d'essai 3D (façon Star Wing)

Accessible directement depuis le **Briefing** (`CONTROLS GUIDE ↗` dans le panneau `.ctl-panel`) et depuis **`PAUSED → CONTROLS → OPEN CONTROLS GUIDE`** (`#controls-showcase-modal`, `src/ui/controlsShowcaseModal.js` + `src/ui/controlsDiagrams.js` + `src/graphics/controlsTestStage.js` lazy-loaded) :

- **Arwing 3D pilotable immédiatement dès l'ouverture** : vos vraies commandes (touches remappées T5, souris LMB/RMB/molette, manette avec deadzone/courbe/sensibilité réelles, ou stick/boutons tactiles sur le schéma smartphone) pilotent votre Arwing 3D (livrée live) en temps réel : **Steer**, **Wing Bank ±81°**, **Barrel Roll 360°** (`2× <= 280 ms`), **Boost/Brake** (`triPlumeUniforms` + grille/étoiles), **Twin Lasers**, **Homing Lock** et **Nova Bomb** (`CAM: CHASE / HERO` via `P` ou `SHARE`).
- **3 onglets live à hauteur stable** (`1 · KEYBOARD / MOUSE`, `2 · GAMEPAD`, `3 · TOUCH`) avec bascule automatique selon le périphérique utilisé en direct, navigation APG `←`/`→` sur la barre d'onglets, `D-Pad` + `×`/`A` pour piloter tous les boutons UI à la manette (`L-Stick` réservé au vol 3D) et barre de boutons tactiles `≥ 44 px` en mobile portrait.
- **Schémas CAD interactifs synchronisés temps réel** : touches remappées (`settings.keyBindings`) + détection **AZERTY / QWERTY**, schéma CAD DualShock/Xbox partagé (glyphes dynamiques, deadzone `%`, badge adaptateur USB générique), et schéma smartphone paysage jouable reflétant `touchLeftHanded` et `autoFire`.
- **Lien visuel bidirectionnel (`data-action`)** : chaque manœuvre exécutée allume en temps réel sa touche/bouton sur le schéma CAD, et cliquer une carte manœuvre déclenche une démonstration directe sur l'Arwing 3D.
- **Pile de fermeture sûre** : `Échap` ou `START`/`OPTIONS` (manette, laissant `○`/`B` libre pour tester la Nova Bomb) ferme uniquement la modale sans fermer Pause derrière et restaure le focus appelant ; **`REMAP KEYS →`** ouvre directement Réglages sur l'onglet `CONTROLS`.

## Clavier & Souris (Desktop / AZERTY & QWERTY)

![Mapping Clavier AZERTY/QWERTY et Souris](/images/controls/layout-keyboard-mouse.svg)

### Navigation menus (écran titre, pause/réglages et fin de mission)

- `1` à `6` : lancement direct des secteurs (`1` Sector 01 Corridor, `2` Red Canyon, `3` Guiana Amazon) ou des boss (`4` Canyon Goliath, `5` Mecha-Boa, `6` Iron Bastion).
- `Flèches` + `Tab`/`Shift+Tab` + `Home`/`End` + `Entrée`/`Espace` (`R` en fin de mission) : navigation 2D complète sur l'écran titre (incluant BGM, SFX, Réglages et mode d'entrée), navigation ligne à ligne dans Pause/Réglages (`PgUp`/`PgDn`, `[`/`]`, `A`/`E` ou `Q`/`E` pour les onglets, `←`/`→` sur sliders et groupes) et écrans de rapport.

### Pilotage, combat & audio

- **Vol** : `WASD` (QWERTY) / `ZQSD` (AZERTY) / `Flèches`. Les accélérations et changements de direction brusques déclenchent automatiquement les **propulseurs d'air RCS latéraux et verticaux** (flancs G-Diffusers et épaules d'ailes, avec léger souffle réfracté screen-space).
- **Tir laser** : `J`, `F` ou `Clic Gauche`.
- **Verrouillage Homing** : maintenir `K`, `G` ou `Clic Droit` (`>= 220 ms`), puis relâcher.
- **Inclinaison des ailes (Wing Bank)** : maintenir `A` (gauche) / `E` (droite) en AZERTY (`Q` / `E` en QWERTY). Penche l'Arwing à `~81°` (`1.42 rad`, `0` dérive seule) avec impulsion RCS en couple opposé (amorce + contre-jet d'arrêt) pour rétrécir sa largeur physique 8-OBB (`7.13 u → 1.82 u`, `-74.5 %`) entre les piliers, et confère un boost de virage latéral **`×1.32`** lorsqu'il est combiné à la direction dans le même sens.
- **Barrel Roll défensif** : **double appui rapide** (`<= 280 ms`, même sens, répétitions clavier OS ignorées) sur `A` / `E` (AZERTY) ou `Q` / `E` (QWERTY), avec buffer d'entrée `120 ms` avant fin de cooldown. Active le couple RCS amorce/contre-freinage, le vortex motion-blur + distorsion/diffraction prismatique screen-space et dévie les projectiles standards (`projectile`, `boss_bolt`) avec ricochet visuel (les rayons lourds `boss_beam` et les décors `terrain` doivent être esquivés physiquement).
- **Turbo Boost / Aérofrein** : `Espace` (`126 m/s`, `16 mm`, post-combustion auxiliaire arrière G-Diffusers `BOOST_L/R`) / `C` (`34 m/s`, `25 mm`, rétro-propulseurs d'air avant sur bords d'attaque `BRAKE_L/R`).
- **Nova Bomb** : `B`, `L`, `Clic Droit` bref ou `Clic Molette`.
- **Passer une transition cinématique** : `Espace`.
- **Fermer une communication radio** : `X` ou clic direct sur la boîte radio `#comms-box`.
- **Saut direct au boss en vol (dev)** : `Shift + B`.
- **Remappage clavier & détection de conflits (`PAUSED → CONTROLS → KEYBOARD BINDINGS`)** : chaque action de vol (`Steer Up/Down/Left/Right`, `Fire`, `Homing Lock`, `Bank/Roll L/R`, `Boost`, `Air Brake`, `Nova Bomb`, `Photo Mode`, `Dismiss Comms`, `Pause Menu`) est remappable par capture de touche physique (`KeyboardEvent.code`, annulation par `Échap`, garde-fou touches système `Tab`/`Shift`/`Ctrl`/`Alt`/`F1–F12`/`Meta`). Les doublons affichent une bannière d'alerte (`⚠ KEY CONFLICT`) + surbrillance ambre sur les actions concernées ; le bouton **`RESET KEYS`** rétablit les défauts en préservant la détection automatique **AZERTY / QWERTY** (`src/core/keyboardLayout.js`), et les badges du Briefing et du rappel de vol se mettent à jour en temps réel.
- **Raccourcis système** : `M` (mode Clavier / Visée Souris, compatible AZERTY & QWERTY), `N` (BGM ON/OFF), `V` (Mute global), `P` ou bouton `P PHOTO` (Mode Photo), `F2` (Hardware Profiler HUD — CPU/GPU, Shadow Passes DC/Tris/Obj & audit GPU VRAM Est.), `F3` (Réglages), `F4` (Overlay 3D ST4D), `F5` (Overlay d'Analyse SF6 — Input History, Stick, Frame Meter & Graphe Décision Bot/FSM, ou via `?analysis=1`), `F6` (Shadow Inspector — horloge `60 Hz` `Space` Play/Pause & `[` / `]` pas-à-pas, 3e caméra, frustums, Depth PiP & Micro-Patchs fullscreen, ou via `?shadowInspector=1`), `F7` (GI Inspector — sondes 3D `5×4×32`, `ΔE` BVH live, vues debug `uGiSliceLut`, ou via `?giInspector=1`), `Échap` (Pause en vol, fermer panneau, annuler capture remap ou quitter Mode Photo).

## Contrôles Tactiles (Android / iOS)

![Mapping Tactile Mobile Paysage](/images/controls/layout-mobile-touch.svg)

- **Détection automatique** via `(pointer: coarse)` ou au premier événement tactile ; forçage possible via `?touch=1`. Lorsqu'une manette Bluetooth active envoie une commande sur mobile, l'overlay tactile se masque automatiquement (`autoFire` coupé) et réapparaît instantanément au premier toucher d'écran.
- **Joystick virtuel flottant** : zone morte radiale `14 %`, courbe `x^1.25`, configurable côté gauche ou droit (mode gaucher dans `PAUSED → CONTROLS`).
- **Boutons & gestes ISO** :
  - `FIRE` (tir auto + maintien pour homing).
  - `BOOST` / `BRAKE` (maintien ; `BOOST` ou tap court sur la zone d'action passe aussi les transitions cinématiques).
  - `◀ BANK` / `BANK ▶` : maintien = **Wing Bank ±81°** (rétrécissement 8-OBB & virage `×1.32`), double appui rapide (`<= 280 ms`) = **Barrel Roll directionnel** (100 % ISO `A/E` & `L1/R1`), en plus du **swipe latéral** instantané sur la zone d'action.
  - `BOMB`, `PHOTO`, `II` (Pause) et bouton dédié plein écran `⛶` (`#btn-fullscreen`).
- **Shell immersif** : passage automatique en plein écran, verrouillage paysage (`screen.orientation.lock('landscape')`) et `navigator.wakeLock`.

## Manette Standard — DualShock 4 (PS4) / DualSense / Xbox (Gamepad API)

![Mapping Manette PlayStation DualShock et Xbox](/images/controls/layout-gamepad.svg)

Détection automatique à chaud ou dès le premier input sur une manette déjà branchée, avec profil de glyphes dynamiques (`src/core/gamepadProfile.js`) : **PlayStation** (`× ○ □ △ / L1 R1 L2 R2 / SHARE / OPTIONS`, badge `DUALSHOCK`) ou **Xbox / Générique** (`A B X Y / LB RB LT RT / VIEW / MENU`, badge `GAMEPAD`).

| Contrôle DualShock 4 (Xbox)       | Vol & Combat                                                       | Transitions           | Mode Photo                        | Écran Titre                                    | Pause / Réglages                                     |
| :-------------------------------- | :----------------------------------------------------------------- | :-------------------- | :-------------------------------- | :--------------------------------------------- | :--------------------------------------------------- |
| **Stick L / D-Pad**               | Steer X/Y (DZ `18 %`, `x^1.25`)                                    | Steer X/Y             | Orbit caméra (Yaw/Pitch)          | Navigation grille **2D** (incl. BGM/SFX/⚙/Aim) | Navigation lignes + **sliders & selects** (`←/→`)    |
| **Stick R**                       | —                                                                  | —                     | Orbit caméra prioritaire          | Défilement libre (`↑/↓`)                       | Défilement libre panneau (`↑/↓`)                     |
| **`×` (`A`)**                     | Tir laser (hold)                                                   | **Passer transition** | **Capture PNG propre (`C`)**      | Activer / Lancer briefing                      | Activer bouton / toggle / `<details>` / `<select>`   |
| **`○` (`B`)**                     | Nova Bomb                                                          | —                     | **Quitter Mode Photo**            | —                                              | Annuler confirmation Abort ou **Fermer / Reprendre** |
| **`□` (`X`)**                     | Verrouillage Homing (hold → relâcher)                              | —                     | **Reset vue + optiques (`R`)**    | **Ouvrir Controls Guide 3D**                   | —                                                    |
| **`△` (`Y`)**                     | **Fermer comms radio**                                             | —                     | **Cible suivante (`Tab`)**        | **Ouvrir Réglages (`⚙`)**                      | —                                                    |
| **`L1` / `R1` (`LB` / `RB`)**     | Wing Bank (`Hold`) & Barrel Roll (`2× <= 280 ms`, buffer `120 ms`) | Roll (`2×`)           | **`◀1f`/`1f▶` (Replay)** ou Zoom  | —                                              | Onglet précédent / suivant                           |
| **`L2` / `R2` (`LT` / `RT`)**     | Aérofrein / Boost **analogiques purs** (`0..1`, DZ `8 %`)          | —                     | Zoom Out / Zoom In progressif     | Défilement haut / bas (DS2)                    | Défilement haut / bas panneau (DS2)                  |
| **`SHARE` (`VIEW`) / `Touchpad`** | **Entrer en Mode Photo**                                           | **Mode Photo**        | **Masquer / Afficher HUD (`H`)**  | Ouvrir Réglages                                | —                                                    |
| **`OPTIONS` (`MENU`)**            | **Menu Pause**                                                     | Menu Pause            | **Quitter Mode Photo**            | Lancer mission                                 | **Fermer / Reprendre**                               |
| **`L3` / `R3` (`LS` / `RS`)**     | —                                                                  | —                     | `L3` Masquer HUD · `R3` Reset vue | —                                              | —                                                    |

- **Vibrations** : retour `dual-rumble` manette (`vibrationActuator.playEffect`, avec fallback Firefox `hapticActuators[0].pulse`) et vibrations mobiles (`navigator.vibrate`) différenciant arrachements structuraux (`shear`), chocs physiques (`impact`), impacts projectiles (`damage`) et actions (`roll`, `lock`, `bomb`), activables/désactivables dans `PAUSED → CONTROLS`.

### Manettes legacy & adaptateurs USB (DualShock 2 / DS3 / Génériques)

Les manettes **PlayStation 2 (DualShock 2)** et **DualShock 3** utilisées via un adaptateur USB (PS2→USB, Twin USB Joystick, dongle générique) fonctionnent intégralement tant que l'adaptateur respecte l'ordre de boutons **W3C Standard Gamepad** (`0` Croix, `1` Rond, `2` Carré, `3` Triangle, `4/5` L1/R1, `6/7` L2/R2, `8/9` SELECT/START, `10/11` L3/R3, `12–15` D-Pad) :

| Aspect matériel                             | DualShock 4 / DualSense / Xbox natif                                                                                                                                    | DS2 / DS3 via adaptateur USB générique                                                                                                                                       |
| :------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Actions vol, menus, photo & replays**     | 100 % natives                                                                                                                                                           | **100 % disponibles** (ordre W3C standard ; pas besoin du stick droit en vol, fallback stick gauche en mode Photo)                                                           |
| **Détection & glyphes UI**                  | Auto-détectés (`× ○ □ △` pour Sony VID `054c`, `A B X Y` pour Xbox/XInput)                                                                                              | ID générique (`USB Gamepad`, `Twin USB`…) → repli cosmétique sur glyphes Xbox + badge discret **`GENERIC ADAPTER DETECTED`** dans `PAUSED → CONTROLS` et le panneau briefing |
| **Gâchettes `L2` / `R2` (Frein / Boost)**   | **Analogiques progressives** (`0..1`, deadzone `8 %`)                                                                                                                   | Souvent exposées en **binaire (tout-ou-rien)** par l'adaptateur — `readTriggerValue` accepte les deux modes sans blocage                                                     |
| **Vibrations (`dual-rumble`)**              | Actives (`vibrationActuator` / `hapticActuators`)                                                                                                                       | **Indisponibles** (non exposées par la majorité des adaptateurs PS2→USB ; le réglage _Haptic Feedback_ reste actif sur mobile)                                               |
| **Boutons `Home` / `Touchpad` (`16`/`17`)** | Présents (`Touchpad` = Photo / Masquer HUD)                                                                                                                             | Absents — intégralement doublés par `SELECT` (`8`) et `START` (`9`)                                                                                                          |
| **Dérive stick (vieilles manettes)**        | Deadzone radiale réglable (`5 %–35 %`, défaut `18 %`), triggers (`2 %–30 %`, défaut `8 %`), sensibilité (`0.50×–1.60×`) & courbe (`0.80–2.20`) dans `PAUSED → CONTROLS` | Augmenter `GAMEPAD STICK DEADZONE` jusqu'à `35 %` pour supprimer le drift des DS2/DS3 vieillissantes (`RESET GAMEPAD` rétablit les défauts)                                  |

> Un résumé rapide est également consultable directement en jeu dans **`PAUSED → CONTROLS → GAMEPADS & ADAPTERS (DS2 / DS3 / DS4 / XBOX)`** (`src/core/gamepadProfile.js`, `src/input/gamepad.js`, `src/input/haptics.js`).

## Pilotage en cellule endommagée & Réparation G-Ring

- **Contre-braquer une dérive asymétrique (`DRIFT L` / `DRIFT R`)** : perdre une pointe ou une aile d'un seul côté tire l'Arwing vers le côté cassé (`±2.2` à `±6.8 u/s`). Maintenez un léger contre-braquage opposé ; perdre la pièce symétrique annule la dérive (`0 u/s`) au prix d'une autorité réduite.
- **Gérer un G-Diffuser hors service (`G-DIFF -1` / `-2`)** : le Turbo Boost se vide plus vite (`+15 %` / `+35 %`), se recharge moins vite (`-25 %` / `-45 %`), le Barrel Roll devient plus lent (`CD 0.23 s` / `0.55 s`) et le canon latéral du côté arraché ne tire plus (le canon central nez reste toujours opérationnel).
- **Réparer en vol** : traversez les **G-Rings** (or : `+1` pièce ré-assemblée, hyper : `+2` pièces) pour reconstruire progressivement la cellule de l'intérieur vers l'extérieur (`G-Diffuser → Aile → Pointe`) et retrouver la pleine maniabilité. Surveillez la silhouette SVG dans le coin supérieur gauche (`cyan` intact, `ambre` usé, `rouge` critique, `pointillé` arraché).

## Mode Photo Universel (`P` · `📷` · `PHOTO` · `SHARE` / `Touchpad`)

- **Accès universel (Live + Replay, hors `TITLE` et `REPLAY_SEEKING`)** : `P`, bouton HUD `PHOTO`, bouton `📷` du lecteur Replay, ou `SHARE`/`Touchpad` (`□`/`X` en Replay) fige la simulation `60 Hz` depuis **tous les 11 états gameplay** (`STAGE_INTRO`, `CORRIDOR_PLAY`, `BOSS_APPROACH`, `BOSS_REVEAL`, `BOSS_COMBAT`, `BOSS_DEFEATED`, `STAGE_WARP`, `DYING_DIVE`, `DYING_DETONATE`, `GAME_OVER`, `VICTORY`) ainsi que **`REPLAY_ENDED`**. Le temps de transition exact (`returnStateTime`, `0 ULP` IBR2), l'état `shipDestroyed` (vaisseau détruit en `DYING_DETONATE`/`GAME_OVER`) et la session de retour (`LIVE_PLAY` / `REPLAY_PLAY` / `REPLAY_PAUSED` / `REPLAY_ENDED`) sont restaurés intégralement à la sortie ; `#end-screen`, `#boss-bar`, `#offscreen-layer` et `#score-pop-layer` se masquent automatiquement en Mode Photo pour dégager la scène 3D.
- **Orbite, Zoom & Optiques Photo** :
  - **Orbite & Pan** : `WASD`/`ZQSD`/`Flèches`, glisser souris (`LMB` orbite, `Shift+LMB`/`MMB` pan), tactile, ou Stick L/R manette ; `+`/`-`, `Q`/`E`, `PageUp`/`PageDown`, molette, pincement ou `L2`/`R2` manette pour le zoom (`3.5 m – 95 m`).
  - **Focale `18–120 mm`** : curseur `#photo-focal-slider` ou `[` / `]` (`±2 mm`, défaut `40 mm`, focale gameplay restaurée à la sortie).
  - **Roll `-45° .. +45°`** : curseur `#photo-roll-slider` ou `U` / `O` (`±5°`, défaut `0°`, angle néerlandais préservé pendant l'orbite souris/clavier/manette, restauré à la sortie).
- **Step-Frame `±1 tick` en Replay sans perte de cadrage** (`#photo-step-group`, masqué en vol Live) :
  - **`1f▶` (`.` ou `R1`/`RB`)** : avance de `+1 tick` (`< 1 ms` côté simulation, hors rendu GPU, via `stepDeterministicFrame(1)`) en préservant exactement la position caméra, la cible, la focale et le roll.
  - **`◀1f` (`,` ou `L1`/`LB`)** : recule de `-1 tick` via `seekToTick(t - 1, { keepPaused: true, preservePhotoCamera: true })` sans quitter `PHOTO_INSPECT` ni perdre le cadrage.
- **Barre Photo unifiée Desktop + Mobile + Manette (`#touch-photo-bar`) & Capture PNG propre** :
  - Regroupe `FOV`, `ROLL`, `◀1f / T <tick> / 1f▶` (Replay uniquement), `TARGET` (`Tab`/`△`), `RESET` (`R`/`□`/`R3`, remet cadrage + `40 mm` + `0°`), **`PNG`** (`C`/`×`), `HIDE UI` (`H`/`SHARE`/`L3`) et `EXIT` (`P`/`Échap`/`○`/`OPTIONS`).
  - **`PNG` (`C`)** : exécute `renderCurrentFrame()` puis `canvas.toBlob('image/png')` à la demande (`0` coût FPS/VRAM hors capture, pas de `preserveDrawingBuffer: true`) et télécharge **`iron-bastion-photo-s<lvl>-<tick>.png`** 100 % sans HUD.
  - **`HIDE UI` (`H`)** : masque instantanément `#photo-banner`, `#telemetry-badge`, le HUD et `#touch-photo-bar` (`body.photo-chrome-hidden`), laissant uniquement la pilule discrète `SHOW UI [H]` (`#photo-restore-ui`) en bas à droite pour éviter tout blocage sur mobile/souris.

|               Barre Photo unifiée en Replay (`FOV` · `ROLL` · `±1f` · `PNG`)               |                 Orbite libre + Focale `85 mm` + Roll `+18°` après step `±1f`                 |
| :----------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------: |
| ![Barre Photo unifiée Corridor Desktop 1920x1080](/images/ui/photo-lot2-corridor-bar.webp) | ![Optiques Photo 85mm Roll +18° après step ±1f](/images/ui/photo-lot2-optics-roll-step.webp) |
|                 Capture PNG WebGL2 propre (`0` pixel HUD/DOM, `1920×1080`)                 |                     Mode `HIDE UI [H]` (`#photo-banner` & barre masqués)                     |
|        ![Capture PNG propre WebGL2 sans HUD](/images/ui/photo-lot2-clean-png.webp)         | ![Photo Mode HIDE UI complet avec pilule SHOW UI](/images/ui/photo-lot2-chrome-hidden.webp)  |
|                   Mode Photo universel en `BOSS_REVEAL` (S1 Dreadnought)                   |                  Mode Photo universel en `BOSS_DEFEATED` (explosion finale)                  |
|      ![Mode Photo universel sur BOSS_REVEAL](/images/ui/photo-lot2-boss-reveal.webp)       |     ![Mode Photo universel sur BOSS_DEFEATED](/images/ui/photo-lot2-boss-defeated.webp)      |
|               Mode Photo universel en `DYING_DIVE` (vol Live, `±1f` masqué)                |           Mode Photo depuis `REPLAY_ENDED` (`#end-screen` masqué automatiquement)            |
|     ![Mode Photo universel sur DYING_DIVE Live](/images/ui/photo-lot2-dying-dive.webp)     |          ![Mode Photo depuis REPLAY_ENDED](/images/ui/photo-lot2-replay-ended.webp)          |
|                   Barre Photo unifiée Mobile Tactile paysage (`844×390`)                   |                                                                                              |
|   ![Barre Photo unifiée Mobile tactile 844x390](/images/ui/photo-lot2-mobile-touch.webp)   |                                                                                              |

## Replays & Lecteur Transport Style YouTube (`task play` · `task play:prod` · `task replay:last` · `task replay:watch`)

Les replays sont accessibles directement depuis les menus du jeu sans URL ni console, ainsi que via les commandes Taskfile :

- **Écran Titre (`#start-screen`)** :
  - `▶ WATCH LAST REPLAY` : affiché uniquement lorsqu'une partie précédente est enregistrée dans `localStorage` (`0` empreinte visuelle avant la première sortie).
  - `📂 IMPORT .IBR2` : ouvre directement un fichier `.ibr2` exporté localement.
- **Écran de Fin (`#end-screen`, Victoire / Défaite)** : `▶ WATCH REPLAY` (rejoue instantanément la sortie qui vient de se terminer), `⬇ SAVE .IBR2` (télécharge le fichier compressé `IBR2+gzip` avec ses mini-checkpoints secteur), `📂 IMPORT .IBR2` et `MISSION SELECT [ESC]` (`Échap` ramène au menu titre).
- **Lecteur Replay (`#replay-playback-bar`, style YouTube translucide, chargé en lazy)** : masque les commandes de vol tactiles sur mobile (`body.replay-deck-open`) tout en conservant le bouton Plein Écran `⛶` (`#btn-fullscreen`), applique un fond translucide (`20 %` mobile / `25 %` desktop), et expose :
  - **Barre de seek enrichie & marqueurs hybrides 0-latence (`src/core/replayMarkers.js`)** : horodatage courant à gauche (`00:00`), curseur `#replay-scrubber` (prévisualisation au glisser, seek silencieux chunké au relâcher, `0` gel UI, `0` divergence bit-à-bit), **repères cliquables (`#replay-marker-layer`)** colorés par événement (frontières `S2/S3` cyan, `Boss` magenta, `Nova Bomb` or, `Crit Hit` corail, `Death` rouge, `Retry` orange — scan binaire `< 1 ms` des flags `IBR2` + `meta.events` optionnelle + découverte live sur les anciens `.ibr2`), **bande de surbrillance `[A, B]`** (`#replay-ab-range`) et durée totale à droite (`04:14`).
  - **Deck principal complet (`1` ligne, accès 1-clic legacy + Cinéma + Photo)** :
    - Gauche : `▶ / ⏸` (`#replay-btn-pause`), `⏮` (`#replay-btn-prev-sector`), `■` (`#replay-btn-exit`), `⏭` (`#replay-btn-next-sector`), `↺` (`#replay-btn-restart`) + chapitres secteur **`S1` · `S2` · `S3`** (bordure vert émeraude sur checkpoint `192 o` en cache).
    - Droite : pilule vitesse `1x` (`#replay-btn-speed`), **`📷` Photo Mode** (`#replay-btn-photo`, accès direct Desktop & Mobile), **`👁` Mode Cinéma 3 états** (`#replay-btn-cinema`, cycle `Normal → Clean Cinema → Pure Cinema`), `🔊 / 🔇` (`#replay-btn-audio`) et **`⚙` Menu Replay** (`#replay-btn-settings`).
  - **Mode Cinéma 3 états (`[H]` / `👁` / `SELECT`) & Auto-Hide doux (`3 s`)** :
    - **État 0 · `Normal`** : HUD de vol + Replay Deck visibles.
    - **État 1 · `Clean Cinema`** (`body.replay-clean-hud`) : masque le HUD de vol, bannières, réticules et boss bar tout en gardant le Replay Deck et le badge FPS `#telemetry-badge`.
    - **État 2 · `Pure Cinema`** (`body.replay-clean-hud` + `body.replay-pure-cinema`) : masque le HUD, `#telemetry-badge` **et** le Replay Deck pour un cadre 3D 100 % dégagé ; tout mouvement de souris, tap tactile, commande manette **ou arrivée en fin de bande (`REPLAY_ENDED`)** réveille automatiquement le deck. En session replay, la fin de partie reste en **mode Media Player pur** (scène 3D dégagée + HUD + deck, sans ouvrir la modale `#end-screen`).
    - **Auto-Hide `3 s` (`AUTO_HIDE_IDLE_MS = 3000`)** : en lecture active, le deck s'efface en fondu après `3 s` d'inactivité ; **jamais déclenché** en pause, en fin de replay, pendant un seek/scrub, au survol du deck ou lorsque le popover `⚙` est ouvert.
  - **Popover hybride `⚙` (`src/ui/replaySettingsMenu.js`)** :
    - **Playback speed** (`#replay-menu-speed`) : curseur fin `0.25×` à `4.00×` (pas `0.05×`), boutons `−`/`+` et presets (`0.25`, `0.5`, `1.0 Normal`, `1.5`, `2`, `4`). `≤ 2×` joue le MIDI sans altérer la hauteur ; `> 2×` passe en `FF-MUTE` puis ré-ancre instantanément au retour `≤ 2×`.
    - **Graphics quality** (`#replay-menu-quality`) : bascule rapide en 2 clics sur les **5 presets** (`ULTRA`, `HIGH`, `BALANCED`, `PERF`, `MOBILE`) via `settingsStore.applyPreset()` avec re-rendu immédiat même en pause (`requestPausedRender`), plus bouton **`All Settings…`**.
    - **All Settings…** (`#replay-menu-all-settings`) : ouvre directement la modale complète 5 onglets (`#pause-screen`, titre `REPLAY PAUSED`, bouton **`RESTART REPLAY`** qui redémarre le replay sans jamais lancer de run live, et `EXIT REPLAY`).
    - **Background opacity** (`#replay-menu-opacity`) : `0 %` à `95 %` (presets `10 %` / `20 %` / `45 %` / `80 %`), synchronisé avec `PAUSED → SYSTEM → REPLAY PLAYER BACKGROUND`.
    - **Loop & `A↔B` (`#replay-loop-section`)** : boutons **`Set A`** (`I`), **`Set B`** (`O`, écart mini `6` ticks, permutation auto si `B < A`), **`Clear`** (`Shift+L`) et toggle **`Loop`** (`L`, rebouclage auto en fin de replay `REPLAY_ENDED` tout en préservant la vitesse). Jamais déclenché en pause, en Mode Photo ou pendant un glisser du curseur (`scrubbing` ; un seek volontaire au-delà de `B` — glisser timeline, saut de chapitre secteur `S1–S3` / `L1/R1` ou avance `+1f` en Mode Photo — suspend le retour à `A` tant que la lecture n'est pas repassée sous `B`).
    - **Outils & HUD (`#replay-tools-section`, accessibles sans `?debug=1`)** : toggles directs **`Input (F5)`** (afficheur d'entrées style SF6 repositionné au-dessus du deck) et **`Perf (F2)`** (Hardware Profiler live décalant automatiquement le graphe F5 pour éviter tout chevauchement).
    - **Switch Replay inline (`My Replays…`) & Fichiers `.ibr2`** : le pied du popover réunit **`My Replays…`** (`#replay-btn-my-replays`, ouvre l'archive `#my-replays-modal` directement par-dessus le replay mis en pause — annuler par `Échap`/`B`/clic hors carte reprend la lecture, lancer un autre replay bascule instantanément sans retour à l'écran titre en nettoyant boucle `A↔B`, marqueurs et Mode Photo), `⬇` export `.ibr2` et `📂` import `.ibr2`.
    - **Takeover Explicite — Mode Practice / Sandbox (`Play from here (Practice)`)** : bouton `#replay-btn-takeover` avec **confirmation explicite en 2 clics** (`CONFIRM PRACTICE?` + `Cancel` + rappel `UNRANKED · NO CLOUD · NO PROGRESS`, navigable clavier/souris/tactile/manette). La confirmation rend immédiatement le pilotage live au **tick `T` exact** sans réinitialiser la scène ni les entités, démonte le deck replay et active une **isolation sandbox stricte (`state.takeoverMode = true`)** : badge HUD ambre **`PRACTICE // TAKEOVER`**, pause **`PRACTICE PAUSED`**, écran de fin non-classé **`PRACTICE // TAKEOVER`** / **`UNRANKED · PRACTICE (NO CLOUD)`**, **0 enregistrement local**, **0 upload Cloud**, **0 mutation de `iron_bastion_progress_v1`** (y compris après `RETRY SECTOR`). Démarrer une nouvelle mission ou revenir au titre réinitialise `takeoverMode = false`.
  - **Bandeau joueur adaptatif** : affiche par défaut `S<n> CORRIDOR/BOSS · <score>` + indicateur actif `A↔B` / `LOOP` + rappels contextuels Desktop (`[Space] · [P] Photo · [H] Clean · [F3]`, `CLEAN CINEMA`, `PURE CINEMA`) ou Tactile ; la télémétrie technique BGM (`sim`, `ctx`, `Δ ms`, `R<n>`) reste disponible dès que `debug-unlocked` est actif (`Ctrl+Shift+D` ou `?debug=1`).
- **Raccourcis clavier & manette dédiés au Mode Replay** (avec isolation des inputs de combat et de `M` Visée Souris) :
  - **Clavier** : `Espace` (Play/Pause), `←` / `→` (Seek `±5 s`), `,` / `.` (Step `±1 frame`, met automatiquement en pause si en lecture), `[` / `]` (Vitesse `−` / `+`), `0`–`9` (Saut `0 %`–`90 %`), **`H`** (Cycle Cinéma 3 états `Normal → Clean → Pure`), **`I`** (`Set A`), **`O`** (`Set B`), **`L`** (Toggle `Loop` fin / **`Shift+L`** `Clear A↔B`), `P` (Mode Photo universel sur tous états gameplay + `REPLAY_ENDED`, bloqué uniquement pendant `REPLAY_SEEKING`), `F5` (Input Display), `F2` (Perf Profiler), `F3` / `Échap` (Modale Pause / All Settings, y compris en `REPLAY_ENDED`, bloquée pendant `REPLAY_SEEKING`).
  - **Manette (Xbox & PlayStation unifiés)** : `×`/`A` (Activer focus ou Play/Pause), `○`/`B` (Retour popover ou Play/Pause), **`□`/`X` ou `Touchpad`** (Mode Photo), **`△`/`Y`** (Popover `⚙`, incluant `My Replays…` & `Play from here (Practice)`), **`OPTIONS`/`START`** (Modale Full Settings / Pause), **`SHARE`/`SELECT`** (Cycle Cinéma 3 états `[H]`), `L1`/`R1` (`LB`/`RB`) Secteur `−1`/`+1`, **`L2`/`R2` (`LT`/`RT`)** Seek `±5 s` en lecture ou `±1 frame` en pause.
- **Touche `Échap` universelle (tous niveaux & sous-menus)** : dépile proprement du plus interne au plus externe : sous-menu Réglages Replay → popover Replay → annulation confirmation Abort → section avancée `<details>` ouverte → fermeture modale `My Replays` (avec reprise du replay si ouvert inline) → fermeture modale Pause/Réglages → inspecteurs debug (`F7`/`F6`/`F5`/`F4`/`F2`/`?reveal=`) → Mode Photo → annulation d'un seek chunké en cours (`cancelSeek` en `REPLAY_SEEKING`, ou sortie replay en repli) → retour Menu Titre depuis Victoire/Défaite → Pause/Réglages en vol ou en replay (y compris `REPLAY_ENDED`, avec `RESTART REPLAY` & `EXIT REPLAY`) → fermeture Comms → ouverture/fermeture Réglages sur Écran Titre.

|                    Deck Replay complet (`S1–S3` + `📷` + `👁` + repères timeline)                     |                   Popover `⚙` — Qualité Graphique rapide (5 presets)                    |
| :--------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------: |
| ![Deck Replay avec marqueurs hybrides Desktop 1920x1080](/images/ui/replay-lot3-markers-normal.webp) |   ![Popover Qualité Graphique 5 presets](/images/ui/replay-lot1-quality-popover.webp)   |
|                     Mode `Clean Cinema` (`[H]` état 1 — HUD masqué, deck actif)                      |                 Mode `Pure Cinema` (`[H]` état 2 — scène 3D 100 % pure)                 |
|                ![Mode Clean Cinema replay](/images/ui/replay-lot3-cinema-clean.webp)                 |           ![Mode Pure Cinema replay](/images/ui/replay-lot3-cinema-pure.webp)           |
|                       Popover `⚙` : Boucle `A↔B` surlignée + Outils `F5`/`F2`                        |            Outil joueur `Input Display (F5)` sans `?debug=1` (zéro overlap)             |
|                ![Boucle A-B et popover complet](/images/ui/replay-lot3-loop-ab.webp)                 |  ![Input Display F5 en replay sans debug](/images/ui/replay-lot3-tools-f5-input.webp)   |
|                          Outil joueur `Perf Profiler (F2)` sans `?debug=1`                           |              Mobile tactile paysage (`915×412`, popover + `A↔B` + `F5/F2`)              |
|         ![Perf Profiler F2 en replay sans debug](/images/ui/replay-lot3-tools-f2-perf.webp)          |  ![Lecteur Replay Lot 3 mobile paysage](/images/ui/replay-lot3-mobile-landscape.webp)   |
|                            Modale Pause / All Settings (`RESTART REPLAY`)                            |                     Mode Photo ouvert depuis le bouton `📷` du deck                     |
|            ![Modale Pause Replay RESTART REPLAY](/images/ui/replay-lot1-pause-modal.webp)            |     ![Mode Photo depuis bouton deck replay](/images/ui/replay-lot1-photo-mode.webp)     |
|             Fin de Replay (`REPLAY_ENDED`) — Media Player pur sans modale `#end-screen`              |    Rewind timeline post-défaite Boss S3 → Couloir S3 intact (`basePos`, `ΔZ = 0 m`)     |
|         ![Fin de replay Media Player pur S3 Boss](/images/ui/replay-ended-media-player.webp)         | ![Rewind couloir S3 intact apres defaite Boss](/images/ui/replay-s3-rewind-intact.webp) |
|         Popover `⚙` Lot 4 : `My Replays…` & `Play from here (Practice)` (`0` scroll)                 |         Switch inline `My Replays` ouvert par-dessus le replay mis en pause              |
| ![Popover Lot 4 avec My Replays et Takeover](/images/ui/replay-lot4-popover-actions.webp)            | ![Modale My Replays ouverte inline sur replay](/images/ui/replay-lot4-inline-my-replays.webp) |
|         Confirmation Takeover 2 clics (`CONFIRM PRACTICE?` + avertissement isolé)                    |         Reprise live au tick exact `T` : badge HUD `PRACTICE // TAKEOVER`                |
| ![Confirmation 2 clics Play from here Practice](/images/ui/replay-lot4-takeover-confirm.webp)        | ![HUD Practice Takeover en vol live](/images/ui/replay-lot4-takeover-hud.webp)           |
|                  Pause en mode Practice (`PRACTICE PAUSED` + chip dédié)                             |         Écran de fin non-classé (`PRACTICE // TAKEOVER` · `UNRANKED · NO CLOUD`)         |
| ![Modale Pause en mode Practice Takeover](/images/ui/replay-lot4-takeover-pause.webp)                | ![Écran de fin non-classé Practice Takeover](/images/ui/replay-lot4-takeover-endscreen.webp) |
|              Mobile tactile paysage (`915×412`, popover Lot 4 complet `0` scroll)                    |                                                                                          |
| ![Popover Replay Lot 4 mobile paysage sans scroll](/images/ui/replay-lot4-mobile-popover.webp)       |                                                                                          |

### Stockage local, vie privée & partage `.ibr2`

- **100 % local au navigateur** : votre dernière sortie est sauvegardée automatiquement dans `localStorage` (`iron_bastion_last_replay_ibr2`, ~`20 Ko` compressés) — **aucun replay n'est envoyé ni mutualisé sur le serveur**.
- **Un seul slot automatique (`last`)** : chaque nouvelle partie remplacera la précédente en mémoire locale ; cliquez `⬇ SAVE .IBR2` sur l'écran de fin ou dans le lecteur pour archiver définitivement un run ou le partager à un autre joueur (compatible PC ↔ mobile via `📂 IMPORT .IBR2`).
- **Navigation privée** : le slot `last` reste disponible tant que la fenêtre privée est ouverte, puis est effacé automatiquement par le navigateur à la fermeture.
