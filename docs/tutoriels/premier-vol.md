# Tutoriel : Premier vol et combat

Ce tutoriel vous guide étape par étape pour lancer **Iron Bastion**, maîtriser votre premier vol dans le Sector 01 et vaincre le boss *Iron Bastion*.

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

> Pour le détail complet des raccourcis, du lecteur replay et du tactile/manette, consultez [Configurer contrôles et entrées](../how-to/controles-et-entrees.md).
