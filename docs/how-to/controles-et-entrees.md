# Comment configurer contrôles, tactile et manette

Ce guide décrit les méthodes de pilotage supportées par **Iron Bastion** et leurs priorités d'arbitrage temps réel (`Clavier > Tactile > Manette > Souris`).

## Clavier & Souris (Desktop / AZERTY & QWERTY)

### Navigation menus (écran titre et fin de mission)

- `1` à `6` : lancement direct des secteurs (`1` Sector 01, `2` Red Canyon, `5` Guiana Amazon) ou des boss (`3` Iron Bastion, `4` Canyon Goliath, `6` Mecha-Boa).
- `Flèches` + `Entrée` / `Espace` (`R` en fin de mission) : naviguer, valider et rejouer.

### Pilotage, combat & audio

- **Vol** : `WASD` / `ZQSD` / `Flèches`. Les accélérations et changements de direction brusques déclenchent automatiquement les **propulseurs d'air RCS latéraux et verticaux** (flancs G-Diffusers et épaules d'ailes, avec léger souffle réfracté screen-space).
- **Tir laser** : `J`, `F` ou `Clic Gauche`.
- **Verrouillage Homing** : maintenir `K`, `G` ou `Clic Droit` (`>= 220 ms`), puis relâcher.
- **Inclinaison des ailes (Wing Bank)** : maintenir `A` (gauche) / `E` (droite) en AZERTY (`Q` / `E` en QWERTY). Penche l'Arwing à `~81°` (`1.42 rad`, `0` dérive seule) avec impulsion RCS en couple opposé (amorce + contre-jet d'arrêt) pour rétrécir sa largeur physique 8-OBB (`7.13 u → 1.82 u`, `-74.5 %`) entre les piliers, et confère un boost de virage latéral **`×1.32`** lorsqu'il est combiné à la direction dans le même sens.
- **Barrel Roll défensif** : **double appui rapide** (`<= 280 ms`, même sens, répétitions clavier OS ignorées) sur `A` / `E` (AZERTY) ou `Q` / `E` (QWERTY), avec buffer d'entrée `120 ms` avant fin de cooldown. Active le couple RCS amorce/contre-freinage, le vortex motion-blur + distorsion/diffraction prismatique screen-space et dévie les projectiles standards (`projectile`, `boss_bolt`) avec ricochet visuel (les rayons lourds `boss_beam` et les décors `terrain` doivent être esquivés physiquement).
- **Turbo Boost / Aérofrein** : `Espace` (`126 m/s`, `16 mm`, post-combustion auxiliaire arrière G-Diffusers `BOOST_L/R`) / `C` (`34 m/s`, `25 mm`, rétro-propulseurs d'air avant sur bords d'attaque `BRAKE_L/R`).
- **Nova Bomb** : `B`, `L`, `Clic Droit` bref ou `Clic Molette`.
- **Saut direct au boss en vol** : `Shift + B`.
- **Raccourcis système** : `M` (mode Clavier / Visée Souris), `N` (BGM ON/OFF), `V` (Mute global), `F2` (Hardware Profiler HUD — CPU/GPU, Shadow Passes DC/Tris/Obj & audit GPU VRAM Est.), `F3` (Réglages), `F4` (Overlay 3D ST4D), `F5` (Overlay d'Analyse SF6 — Input History, Stick, Frame Meter & Graphe Décision Bot/FSM, ou via `?analysis=1`), `F6` (Shadow Inspector — horloge `60 Hz` `Space` Play/Pause & `[` / `]` pas-à-pas, 3e caméra, frustums, Depth PiP & Micro-Patchs fullscreen, ou via `?shadowInspector=1`), `F7` (GI Inspector — sondes 3D `5×4×32`, `ΔE` BVH live, vues debug `uGiSliceLut`, ou via `?giInspector=1`), `Échap` (fermer panneau ou quitter Mode Photo).

## Contrôles Tactiles (Android / iOS)

- **Détection automatique** via `(pointer: coarse)` ou au premier événement tactile ; forçage possible via `?touch=1`.
- **Joystick virtuel flottant** : zone morte radiale `14 %`, courbe `x^1.25`, configurable côté gauche ou droit (mode gaucher dans `F3`).
- **Boutons & gestes** : `FIRE` (tir auto + maintien pour homing), `BOOST`, `BRAKE`, `ROLL`, `BOMB`, `PHOTO`, plus **swipe latéral** sur la zone d'action pour déclencher un Barrel Roll.
- **Shell immersif** : passage automatique en plein écran, verrouillage paysage (`screen.orientation.lock('landscape')`) et `navigator.wakeLock`.

## Manette Standard (Gamepad API)

- **Stick gauche / D-Pad** : tangage et roulis.
- **Combat** : `A` Tir, `X` Lock Homing (maintien puis relâcher), `B` Nova Bomb, `LB`/`RB` Inclinaison des ailes (`Hold`) & Barrel Roll (`2× <= 280 ms`, buffer `120 ms`), `RT`/`LT` Boost/Aérofrein analogiques ou digitaux.
- **Vibrations** : retour `dual-rumble` manette (`vibrationActuator`) et vibrations mobiles (`navigator.vibrate`) différenciant arrachements structuraux (`shear`), chocs physiques (`impact` : décor, abordage ennemi, rayon/corps boss), impacts projectiles (`damage`) et actions (`roll`, `lock`, `bomb`), activables/désactivables dans `F3`.
- **Session & Photo** : `Start` pour lancer/rejouer ou basculer en Mode Photo, `Y` pour changer de cible en Mode Photo.

## Pilotage en cellule endommagée & Réparation G-Ring

- **Contre-braquer une dérive asymétrique (`DRIFT L` / `DRIFT R`)** : perdre une pointe ou une aile d'un seul côté tire l'Arwing vers le côté cassé (`±2.2` à `±6.8 u/s`). Maintenez un léger contre-braquage opposé ; perdre la pièce symétrique annule la dérive (`0 u/s`) au prix d'une autorité réduite.
- **Gérer un G-Diffuser hors service (`G-DIFF -1` / `-2`)** : le Turbo Boost se vide plus vite (`+15 %` / `+35 %`), se recharge moins vite (`-25 %` / `-45 %`), le Barrel Roll devient plus lent (`CD 0.23 s` / `0.55 s`) et le canon latéral du côté arraché ne tire plus (le canon central nez reste toujours opérationnel).
- **Réparer en vol** : traversez les **G-Rings** (or : `+1` pièce ré-assemblée, hyper : `+2` pièces) pour reconstruire progressivement la cellule de l'intérieur vers l'extérieur (`G-Diffuser → Aile → Pointe`) et retrouver la pleine maniabilité. Surveillez la silhouette SVG dans le coin supérieur gauche (`cyan` intact, `ambre` usé, `rouge` critique, `pointillé` arraché).

## Mode Photo (`P`)

- `P` ou bouton `PHOTO` : fige la simulation `60Hz` et coupe le moteur audio tout en gardant les shaders et particules actifs.
- `WASD` / `Flèches` / glisser : orbiter autour du sujet ; `+`/`-`, `Q`/`E`, `PageUp`/`PageDown` ou pincement : zoom `3.5 m – 95 m`.
- `Tab` (`TARGET`) : alterner entre `Arwing MK-IV`, ennemi le plus proche, point de repère secteur et boss actif.
- `R` (`RESET`) recadre, `H` masque le HUD, `P`/`Échap` reprend le vol.
