# ADR-0002 — Camera Director SSOT (`cameraSpecs` + `cameraDirector`), cinématiques Boss C² & arbitrage multi-caméras

- **Statut** : Accepté
- **Date** : 2026-11-28
- **Quadrants liés** : [Explications — Architecture Caméras & Cinématiques](../explanation/cameras-et-cinematiques.md) · [Référence — Commandes Taskfile](../reference/commandes-taskfile.md)

---

## 1. Contexte & problèmes mesurés

Un audit WebGL2 en direct du pipeline caméra a identifié **6 défauts structurels** répartis entre `src/gameplay/cameraRig.js`, `src/gameplay/sector.js`, `src/gameplay/missionDirector.js`, `src/gameplay/photoMode.js`, `src/graphics/GraphicEngine.js`, `src/graphics/shadowDebugger.js` et `src/app/debugClock.js` :

1. **Couplage vaisseau/caméra & écritures dispersées** : `cameraRig.js` mêlait physique Arwing et 3 contrôleurs caméra ad-hoc ; `sector.js` et `missionDirector.js` mutaient `kin.camPos`/`kin.focal` sans purger `camVel`, `lookVel`, `focalVel` (`20.59–21.58 m/s` résiduels après `enterLevel2`/`enterLevel3`), et `state.js` initialisait `camQuat = identity()` (`1.22°` d'erreur pitch à la frame 0).
2. **Saut brutal & clipping Arwing en cinématiques Boss** : `ORBIT_BOSS` sautait instantanément de `z = +13.5 m` à `z = -12.0 m` (`75.1 m/s`, `1 127.8 m/s²`), traversant le plan `z = 0` de l'Arwing (`minDist = 1.76 m` en vol bord droit `x = +12`) puis imposant un retour brutal de `28.99 m` au tick exact de début de `BOSS_COMBAT`.
3. **Absence de profil caméra par boss** : un point unique `(14, 11, -12)` cadrait identiquement le cuirassé marin S1, le colosse aérien S2 et le Mecha-Boa aquatique S3.
4. **Escalier FOV `60 Hz` & churn `updateProjectionMatrix()`** : `kin.focal` n'était pas interpolé par `alpha` à `120 Hz` et `camera.setFocalLength(kin.focal)` recalculait la matrice de projection sur `100 %` des frames statiques (`30/30`).
5. **Rewind `F6` incomplet** : `debugClock.js` ne sauvegardait pas `camVel`, `lookPos`, `lookVel`, `camRoll`, `focal` ni `focalVel`.
6. **Conflit double `OrbitControls` (`Photo Mode P` vs `F6 3rd-Cam`)** : activer `P` avec la 3e caméra `F6` ouverte laissait deux `OrbitControls` actifs simultanément sur le même `<canvas>`.

---

## 2. Options considérées

| Option | Description | Verdict | Motif principal |
| :--- | :--- | :---: | :--- |
| **Option A (retenue)** | Extraction SSOT `src/core/cameraSpecs.js` + `src/gameplay/cameraDirector.js`, arc C² en fer à cheval (`evalBossRevealEnvelope` + dégagement latéral hors aile `resolveHeroFlankX`) plongeant en gros plan téléobjectif (`z = -13.5..-15.5 m`, `34–37 mm`) puis contournant la sphère `7.5 m` au retour, `prevFocal` + garde epsilon, et suspension mutuelle `Photo ↔ F6` | **Retenue** | **Gros plan boss `+33–49 %` plus dramatique que le Legacy**, **`-87 %`** d'accélération, **`0` clipping** (`>= 7.88 m` même à `x=+12`), **`0` régression replay 100 %**, **`-63 %`** CPU caméra, **`0`** churn `projectionMatrix`. |
| **Option B** | Rester bloqué derrière l'Arwing (`camZ >= +6.8 m`) avec focale modérée (`24 mm`) | Rejetée | Sûr cinématiquement, mais le boss reste trop loin derrière l'Arwing et perd en impact dramatique / présentation de l'antagoniste. |
| **Option C** | Garder tout dans `cameraRig.js` et seulement baisser `omegaCam` (`7.0 → 3.0`) | Rejetée | Ne corrige ni le clipping `z = 0`, ni le fouet de sortie de `BOSS_REVEAL`, ni les résidus `camVel` sur warp, ni le conflit `Photo ↔ F6`, ni le churn FOV `120 Hz`. |

---

## 3. Décision retenue

1. **SSOT pure (`src/core/cameraSpecs.js`)** : tous les modes, bornes (`CAMERA_LIMITS`), profils par boss (`BOSS_REVEAL_PROFILES[1|2|3]`), courbes C² (`smootherstep`, `evalBossRevealEnvelope`), garde sphérique 3D (`applyCameraSafetyBounds`) et solveur pur (`computeDesiredCameraPose`) vivent dans `src/core/` (zéro Three.js, zéro allocation).
2. **Directeur caméra unique (`src/gameplay/cameraDirector.js`)** : seul écrivain de `kin.cam*`, `kin.look*`, `kin.focal*`, exposant `resetCameraKinematics`, `captureCameraSnapshot` / `restoreCameraSnapshot` et `createCameraDirector`. `src/gameplay/cameraRig.js` reste une façade rétro-compatible dédiée à la physique Arwing.
3. **Chorégraphie Boss C² en 3 actes (Arc Gros Plan)** : dégagement latéral hors aile puis avancée douce durant `BOSS_APPROACH`, plongée héroïque rase-flots / contre-plongée spécifique S1/S2/S3 (`camZ = -13.2..-15.2 m`, `focal = 34–37 mm`) avec retour C² en fer à cheval autour de la sphère `7.5 m` (`minShipDist >= 7.88 m`, `distToChase ≈ 4.2–4.8 m` à `BOSS_COMBAT`).
4. **Rendu haute fréquence & arbitrage** : `GraphicEngine.js` interpole `prevFocal → focal` avec `alpha` et garde `focalUpdateEps = 1e-4` ; `loop.js` propage `activeCamera = postfx.getCamera?.() || camera` ; `photoMode.js` suspend/restaure proprement `shadowDebugger.setPhotoSuspend(...)`.

---

## 4. Conséquences & verrous CI

- **Performance** : microbenchmark CPU caméra **`1.0832 → 0.4009 µs/tick` (`-63.0 %`)**, `0` allocation/tick, **`0`** `updateProjectionMatrix()` superflu en vol stable, `100 %` des replays humains (`task replay:check`) et invariants monde préservés.
- **Verrous automatisés** :
  - `tests/cameraDirector.test.mjs` vérifie les courbes C², les bornes anti-clipping, la parité frame 0, les snapshots, le garde epsilon FOV et l'arbitrage Photo/F6.
  - `task probe:camera` (`scripts/probe_camera.mjs`) valide en WebGL2 réel les 6 invariants formels (`frame0ZeroPitchErr`, `bossCinematicsSmoothAndClear`, `rightEdgeAntiClip`, `sectorWarpZeroResidualVel`, `zeroSteadyProjChurnAndPrevFocal`, `photoF6ExclusiveOrbit`).
