# Quickstart & Contrôles

## 1. Démarrage Rapide (`Taskfile.yml`)

```sh
# Lancer le jeu dans le navigateur
task play

# Lancer le lecteur / mixeur standalone BGM & FX
task bgm

# Servir sur le réseau local avec QR-Codes pour smartphone
task serve:lan
```

Pour exécuter la chaîne qualité et les tests de bout en bout :

```sh
task qa
task verify
```

---

## 2. Contrôles Clavier & Souris (100 % autonome au clavier)

### Menus (Écran titre & fin de mission)
- `1` : **Launch Mission** (Secteur 01 — Corridor maritime).
- `2` : **Sector 02: Red Canyon** (Secteur 02 — Canyon de grès rouge).
- `3` : **Direct Boss Assault** (Boss 1 — Porte-avions *Iron Bastion*).
- `4` : **Direct Goliath Boss** (Boss 2 — Forteresse aérienne *Canyon Goliath*).
- `5` : **Sector 03: Guiana Amazon** (Secteur 03 — Plateau amazonien, cascade & bassin inondé).
- `6` : **Direct Mecha-Boa Boss** (Boss 3 — Serpent mécanique *Mecha-Boa*).
- `Flèches` : naviguer entre les boutons ; `Entrée` / `Espace` : valider (`Entrée` / `Espace` / `R` sur l'écran de fin pour rejouer).

### Vol & Combat
- **Pilotage** : `WASD` / `ZQSD` / `Flèches` (priorité d'arbitrage : `Clavier > Tactile > Manette > Souris`).
- **Tir laser** : `J` ou `F` (ou `Clic Gauche`) — évolue de `SINGLE` &rarr; `TWIN` &rarr; `HYPER LASER` via les G-Rings bleus.
- **Verrouillage Homing** : maintenir `K` ou `G` (ou maintenir `Clic Droit` `>= 220 ms`), relâcher pour tirer un missile à tête chercheuse.
- **Barrel Roll (Déflexion)** : `Q` (gauche) / `E` (droite) — dévie les tirs ennemis avec un ruban hexagonal cyan.
- **Turbo Boost / Aérofrein** : `Espace` (`126 m/s`, focale `16mm`) / `C` (`34 m/s`, focale `25mm`).
- **Nova Bomb** : `B` ou `L` (ou `Clic Droit` bref / `Clic Molette`).
- **Saut direct au Boss en vol** : `Shift + B`.
- **Toggles Audio & Input** : `M` (Mode Clavier / Visée Souris), `N` (Musique BGM), `V` (Mute global).
- **Panneaux Techniques** : `F2` (Profiler matériel CPU/GPU/Arena/WebAudio), `F3` (Réglages graphiques, Mixeur Audio & Tactile), `Échap` (fermer un panneau ou quitter le Mode Photo).

---

## 3. Contrôles Tactiles (Android / iOS) & Manette Bluetooth

- **Activation automatique** : détectée via `(pointer: coarse)`, premier appui tactile, ou paramètre d'URL `?touch=1`.
- **Joystick virtuel flottant** : zone gauche (ou droite en mode gaucher) avec zone morte radiale (`14 %`) et courbe de réponse progressive (`x^1.25`).
- **Boutons d'action** : `FIRE` (tir auto + maintien pour lock-on homing), `BOOST`, `BRAKE`, `ROLL`, `BOMB`, `PHOTO`.
- **Swipe latéral** : glisser rapidement à gauche/droite sur la zone d'action déclenche un **Barrel Roll**.
- **Shell Mobile Immersif** : passage automatique en plein écran, verrouillage d'orientation paysage (`screen.orientation.lock('landscape')`) et maintien de l'écran allumé (`navigator.wakeLock`).
- **Manette Standard (Gamepad API)** : Stick gauche / D-Pad pour voler, `A` Tir, `X` Lock Homing, `B` Nova Bomb, `LB`/`RB` Barrel Roll, `RT`/`LT` Boost/Brake, `Start` Lancer / Mode Photo, `Y` Cible suivante en Mode Photo.

---

## 4. Mode Photo & Inspection 3D (`P`)

- `P` (ou bouton `PHOTO`) : fige la physique `60Hz` et coupe les turbines moteur tout en laissant tourner le rendu haute fréquence (vagues GGX, nuages, torchères, bloom et grain 35mm).
- `Flèches` / `WASD` (ou glisser au doigt / souris) : orbiter autour du sujet.
- `+` / `-` (ou `E` / `Q`, `PageUp` / `PageDown`, pincement) : zoomer / dézoomer (`3.5 m` à `95 m`).
- `Tab` (ou bouton `TARGET`) : alterner entre :
  1. `1. ARWING MK-IV`
  2. `2. NEAREST ENEMY CRAFT`
  3. `3. NEAREST OFFSHORE OIL RIG / CANYON LANDMARK`
  4. `4. IRON BASTION BOSS` / `4. CANYON GOLIATH BOSS`
- `R` (`RESET`) : recadrer la caméra ; `H` (`HIDE UI`) : masquer l'interface pour capture d'écran ; `P` / `Échap` (`RESUME`) : restaurer la caméra de poursuite et reprendre le vol sans saut temporel.
