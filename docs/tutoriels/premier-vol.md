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

## 5. Figer l'action en Mode Photo Universel

1. Appuyez sur `P` à tout moment (en couloir, en transition, sur `BOSS_REVEAL`, `BOSS_DEFEATED`, `DYING_DIVE`, `GAME_OVER`, `VICTORY` ou en fin de replay `REPLAY_ENDED`) pour figer la simulation `60 Hz` tout en gardant les vagues, nuages et post-effets actifs.
2. Orbitez librement (`WASD`/`ZQSD`/souris/tactile), réglez la **Focale (`18–120 mm`, `[`/`]`)** et le **Roll (`-45°..+45°`, `U`/`O`)**, changez de sujet avec `Tab`, et en Replay avancez/reculez image par image (**`◀1f` `,` / `1f▶` `.`**) sans perdre votre cadrage.
3. Cliquez **`PNG`** (ou appuyez sur `C`) pour enregistrer une capture WebGL2 propre sans HUD (`iron-bastion-photo-s<lvl>-<tick>.png`), masquez l'interface avec `H` (`SHOW UI [H]` pour la restaurer), ou appuyez sur `P` / `Échap` pour reprendre exactement où vous étiez (`0 ULP`).

![Mode Photo Universel avec réglages optiques, step ±1f et barre unifiée](/images/ui/photo-lot2-corridor-bar.webp)

## 6. Revoir, analyser et partager votre première sortie (Replay `.ibr2`)

1. Dès la fin de votre sortie (victoire ou défaite), cliquez **`▶ WATCH REPLAY`** sur l'écran de rapport pour revoir votre vol avec le lecteur translucide (`0.25×` à `4×`, chapitres `S1/S2/S3`, repères visuels cliquables sur la timeline et Mode Photo `P`).
2. Appuyez sur **`H`** (ou cliquez **`👁`**) pour enchaîner les **3 modes Cinéma** : `Normal` → `Clean Cinema` (HUD masqué, deck visible) → `Pure Cinema` (scène 3D 100 % dégagée, un mouvement de souris ou un tap réveille le deck). En lecture active, le deck s'efface automatiquement après `3 s` d'inactivité.
3. Ouvrez **`⚙`** pour poser une **boucle `A↔B`** (`I` / `O` / `Clear`) ou activer **`Loop`** (`L`), ajuster la qualité graphique en 2 clics, afficher l'**Input Display (`F5`)** et le **Perf Profiler (`F2`)** sans mode debug, basculer sur un autre replay sans revenir à l'écran titre via **`My Replays…`**, ou reprendre les commandes en direct à l'instant exact **`T`** via **`Play from here (Practice)`** (mode **Practice / Sandbox non-classé**, badge HUD `PRACTICE // TAKEOVER`, 0 upload Cloud et 0 modification de progression).
4. Cliquez **`⬇ SAVE .IBR2`** pour enregistrer le fichier compact (`~17–20 Ko`) sur votre appareil et le partager à un ami (qui pourra l'ouvrir sur PC ou mobile via **`📂 IMPORT .IBR2`**).
5. De retour sur l'écran titre, **`▶ WATCH LAST REPLAY`** permet à tout moment de revoir votre dernière partie stockée localement dans votre navigateur (100 % privé, jamais mutualisé sur serveur).

![Lecteur Replay Lot 3 : repères timeline hybrides, boucle A↔B et outils joueur F5/F2](/images/ui/replay-lot3-loop-ab.webp)

![Mode Practice Takeover : reprise du vol en direct au tick exact T avec badge PRACTICE // TAKEOVER](/images/ui/replay-lot4-takeover-hud.webp)

## 7. Piloter le rail 3D curviligne et choisir sa branche (`task play:v2`)

Pour tester immédiatement le moteur **`schemaVersion: 2`** (rail 3D courbe sans torsion Bishop, banking caméra et embranchement réconvergent autour d'une île rocheuse centrale) :

1. Lancez le bac à sable dédié via `Taskfile` :
   ```sh
   task play:v2
   ```
2. **Acte 1 (`0 → 680 m`) — Courbe en S 3D** : suivez les G-Rings à travers le virage incliné (`-14°`) et passez sous l'arche du pont aqueduc orienté perpendiculairement au canyon.
3. **Fourche télégraphiée (`340 m` d'avance → split à `680 m`)** : deux G-Rings apparaissent côte à côte devant l'île centrale :
   - **Braquez à gauche (`u <= 0`)** vers le G-Ring cyan surélevé pour verrouiller **`LEFT // HIGH RIDGE (+1500)`** (`+13,5 m` d'altitude, viaduc géant `24 m`, bonus `+1 500 pts`).
   - **Braquez à droite (`u > 0`)** vers le G-Ring doré au ras de l'eau pour verrouiller **`RIGHT // FAST GORGE (1.22X)`** (slalom rapide `89 u/s` entre les rochers du fleuve avec sillages d'eau sous les ailes).
4. **Acte 3 (`1 360 → 2 060 m`) — Reconvergence C¹ & Boss** : les deux routes se rejoignent sans secousse derrière l'île centrale avant l'affrontement contre le _Canyon Goliath_ (utilisez `Échap → Retry Sector` pour tester l'autre branche).

![Télégraphie de la fourche 3D devant l'île centrale avec double G-Ring gauche/droite](/images/level-design/pr2b-02-fork-telegraph.webp)

![Comparatif live des deux branches : High Ridge à gauche vs Fast Gorge à droite](/images/level-design/pr2b-03-branch-high-vs-low.webp)

5. **Inspecter les courbes 3D, tunnels et segments en Mode Debug (`F4` + Orbite 3D `P`)** :
   - Lancez directement `task play:v2:debug` (ou appuyez sur **`F4`** en plein vol dans `task play:v2`) pour afficher en hologramme 3D tous les tubes de trajectoires (`Cyan` = Acte 1, `Magenta` = `high_ridge`, `Vert` = `low_gorge`, `Or` = Acte 3, `Rouge` = piste Boss), les sections de tunnel inclinées (`roll(s)`) et le portail de fourche bicolore (`u = 0` en blanc).
   - Appuyez ensuite sur **`P`** (Mode Photo / Orbite 3D débridée jusqu'à `380 m`) et dézoomez à la molette pour survoler l'intégralité du canyon et de l'embranchement comme dans un éditeur 3D.

![Mode Debug 3D des trajectoires, segments, portail de fourche et tunnels Bishop (F4 + Orbite aérienne P)](/images/level-design/pr2b-05-debug-trajectories-3d.webp)

> Pour le détail complet des raccourcis, du lecteur replay et du tactile/manette, consultez [Configurer contrôles et entrées](../how-to/controles-et-entrees.md) et l'[ADR-0024](../adr/0024-level-design-v2-altitude-contract-and-3d-rail.md).
