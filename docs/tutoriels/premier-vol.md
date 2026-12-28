# Tutoriel : Premier vol et combat

Ce tutoriel vous guide étape par étape pour lancer **Iron Bastion**, maîtriser votre premier vol dans le Sector 01 et vaincre le boss _Iron Bastion_.

## 1. Démarrer le jeu en local

Lancez le serveur HTTP local via `Taskfile` :

```sh
task play
```

Le navigateur s'ouvre sur la scène 3D en direct.

## 2. Choisir votre point d'entrée

Sur l'écran titre, utilisez les touches numérotées ou les boutons pour démarrer :

1. Appuyez sur `1` pour lancer le **Sector 01 — Corridor maritime** (recommandé pour débuter).
2. Utilisez `2` (**Red Canyon**) ou `5` (**Guiana Amazon**) une fois les bases acquises.
3. Les touches `3`, `4` et `6` lancent directement les combats de boss.

## 3. Prendre les commandes en vol

1. Dirigez l'Arwing MK-IV avec `WASD` / `ZQSD` ou les `Flèches`.
2. Tirez les lasers jumeaux avec `J`, `F` ou `Clic Gauche`.
3. Passez dans un **G-Ring** (sphère de collecte `r = 3.6 u`, `+500 pts`, `+28 %` bouclier) : le **G-Ring doré (Standard)** soigne la cellule (`+40 HP`) et réattache **1** aile/G-Diffuser arraché, tandis que le **G-Ring cyan (Upgrade)** réattache jusqu'à **2** pièces (`+60 HP`) et fait évoluer l'armement (`SINGLE` → `TWIN` → `HYPER LASER`). À la traversée, le champ magnétique de l'anneau flashe en HDR, poursuit l'Arwing et se resserre sur la carlingue pour lui infuser son énergie.

## 4. Dévier les tirs et verrouiller une escadrille

1. **Incliner les ailes** : maintenez `A` (gauche) ou `E` (droite) en AZERTY (`Q` / `E` en QWERTY) pour passer sur la tranche (`~81°`) entre les piliers, ou combinez avec la direction du même sens pour un virage rapide (`×1.32`).
2. **Barrel Roll défensif** : effectuez un **double appui rapide** (`2× A` ou `2× E` en `<= 280 ms`) pour déclencher la vrille protectrice (vortex motion-blur + diffraction prismatique) et dévier les tirs ennemis.
3. Maintenez `K`, `G` ou `Clic Droit` (`>= 220 ms`) pour acquérir un verrouillage **Homing**, puis relâchez pour tirer le missile.
4. En situation critique, déclenchez une **Nova Bomb** avec `B`, `L` ou un `Clic Droit` bref.
5. Utilisez `Espace` (Turbo Boost `126 m/s`) et `C` (Aérofrein `34 m/s`) pour ajuster votre timing d'approche.

## 5. Figer l'action en Mode Photo

1. Appuyez sur `P` à tout moment pour figer la simulation `60Hz` tout en gardant les vagues, nuages et post-effets actifs.
2. Orbitez librement avec `WASD` / souris et changez de sujet avec `Tab`.
3. Appuyez sur `P` ou `Échap` pour reprendre le vol sans saut temporel.

## 6. Revoir et partager votre première sortie (Replay `.ibr2`)

1. Dès la fin de votre sortie (victoire ou défaite), cliquez **`▶ WATCH REPLAY`** sur l'écran de rapport pour revoir votre vol avec le lecteur style VLC (`0.5×` à `4×`, barre de seek, chapitres `S1/S2/S3` et Mode Photo `P`).
2. Cliquez **`⬇ SAVE .IBR2`** pour enregistrer le fichier compact (`~17–20 Ko`) sur votre appareil et le partager à un ami (qui pourra l'ouvrir sur PC ou mobile via **`📂 IMPORT .IBR2`**).
3. De retour sur l'écran titre, **`▶ WATCH LAST REPLAY`** permet à tout moment de revoir votre dernière partie stockée localement dans votre navigateur (100 % privé, jamais mutualisé sur serveur).

## 7. Piloter le Secteur 04 en rail 3D curviligne et choisir ses branches (`task play:v2`)

Pour piloter immédiatement **`SECTOR 04 // BISHOP CANYON FORK`** (`assets/studio/levels/sector_04.json`, **`schemaVersion: 2`** natif : rail 3D Bishop, variations continues d'altitude `floorY`, **`2` embranchements = `4` routes**, balises holographiques 3D et indicateur HUD Deep Flight) :

1. Cliquez sur la carte **`SECTOR 04`** depuis l'écran titre ou lancez directement :
   ```sh
   task play:v2
   ```
2. **Acte 1 (`0 → 680 m`) — Courbe en S 3D** : suivez les G-Rings à travers le virage incliné (`-14°`) et passez sous le pont aqueduc orienté tangentiellement au canyon.
3. **Fourche 1 télégraphiée (`340 m` d'avance → split à `680 m`)** : des portails 3D holographiques et le bandeau HUD `#hud-fork-guide` s'illuminent en temps réel sur la voie visée :
   - **Gauche (`u <= 0`)** → **`HIGH RIDGE (+1500)`** (portail ambre, `+13,5 m` d'altitude, viaduc `24 m`, bonus `+1 500 pts`).
   - **Droite (`u > 0`)** → **`FAST GORGE (1.22X)`** (portail émeraude, slalom rapide au ras du fleuve avec sillages sous les ailes).
4. **Acte 3 (`1 240 → 1 620 m`) & Fourche 2 (`1 620 → 2 160 m`)** : montez sur le plateau canyon puis choisissez entre **`UPPER SKYWAY (+2000)`** (crête haute précision à gauche) et **`LOWER TRENCH (+500 / 1.26X)`** (tranchée rapide à droite).
5. **Acte 5 (`2 160 → 2 500 m`) — Reconvergence C¹ & Boss** : la caméra amortit le roll en douceur avant l'affrontement contre le _Canyon Goliath_ (`Échap → Retry Sector` pour explorer les 3 autres combinaisons de routes).

![Télégraphie 3D holographique et bandeau HUD Deep Flight devant la fourche 1 du Secteur 04](/images/level-design/phase4-01-s4-fork1-telegraph-beacons.webp)

![Comparatif live des deux branches : High Ridge à gauche vs Fast Gorge à droite](/images/level-design/pr2b-03-branch-high-vs-low.webp)

6. **Inspecter les courbes 3D, tunnels et segments en Mode Debug (`F4` + Orbite 3D `P`)** :
   - Lancez `task play:v2:debug` (ou appuyez sur **`F4`** en vol) pour afficher en hologramme 3D tous les tubes de trajectoires, sections inclinées `roll(s)` et portails de fourches, puis **`P`** pour survoler le canyon en orbite libre jusqu'à `380 m`.

![Mode Debug 3D des trajectoires, segments, portail de fourche et tunnels Bishop (F4 + Orbite aérienne P)](/images/level-design/pr2b-05-debug-trajectories-3d.webp)

> Pour le détail complet des raccourcis, du lecteur replay et du tactile/manette, consultez [Configurer contrôles et entrées](../how-to/controles-et-entrees.md) et l'[ADR-0024](../adr/0024-level-design-v2-altitude-contract-and-3d-rail.md).
