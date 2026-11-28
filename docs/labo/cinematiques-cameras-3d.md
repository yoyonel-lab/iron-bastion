# Labo 3D : Caméras & Cinématiques Boss C²

Visualisez en temps réel **les trajectoires 3D, les frustums caméra (FOV dynamique), la sphère anti-clipping Arwing (`r = 7.5 m`) et la vue PiP joueur** des cinématiques d'entrée de boss (**S1 Iron Bastion**, **S2 Canyon Goliath**, **S3 Mecha-Boa**) sur les 3 actes `BOSS_APPROACH (0–3.0 s)` → `BOSS_REVEAL (3.0–5.3 s)` → `BOSS_COMBAT (5.3–7.0 s)`.

Le simulateur exécute directement les modules SSOT du moteur (`src/core/cameraSpecs.js`, `src/gameplay/cameraDirector.js`, `src/core/bossApproach.js`, `src/core/gameFsm.js`) et superpose en direct le **Nouveau C² Arc Gros Plan (cyan, contre-plongée `z = -13.5..-15.5 m` & téléobjectif `34–37 mm`)** à l'ancien **`Legacy ORBIT_BOSS z = -12` (rouge)** : cliquez sur **`Test Clipping (x=+12)`** pour observer la traversée de l'aile de l'Arwing dans l'ancien modèle contre le contournement sphérique `>= 7.5 m` du nouveau système.

<ThreeCameraCinematicsViewer :height="460" />

> Pour les spécifications formelles, les 6 invariants vérifiés en WebGL2 (`task probe:camera`) et l'arbitrage exclusif `Player / Photo Mode (P) / F6 3rd-Cam`, consultez [Explication : Caméras, Cinématiques Boss & Arbitrage](../explanation/cameras-et-cinematiques.md) et [ADR-0002 — Camera Director SSOT & Cinématiques Boss C²](../adr/0002-camera-director-and-boss-cinematics.md).
