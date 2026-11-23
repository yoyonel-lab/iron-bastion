# Replays 100 % Humains, Attract-Mode & Démarrage Progressif

Cette page explique l'architecture du pipeline **déterministe 60 Hz** (replays 100 % humains, parité multi-plateformes, capture vidéo) ainsi que le **démarrage progressif** (splash screen instantané, optimisations boot et replay de campagne en arrière-plan du menu).

> Pour le fonctionnement interne du bot/solveur (arbre de décision 60 Hz, perception vs actuation, étude de cas Boss S1 et grille de recherche), consulter la page dédiée [Pilote Humain & Solveur 100 %](pilote-humain-et-solveur.md). Pour les commandes opérationnelles, consulter [Profiler, Replays & QA](../how-to/profiler-en-local.md) et la [Référence Taskfile](../reference/commandes-taskfile.md).

---

## 1. Déterminisme 60 Hz & PRNG Isolé (`src/core/rng.js`)

Une partie normale laisse `state.rng = null` et `state.vfxRng = null` (fallback `Math.random()`, `+0` comportement modifié hors replay). En mode replay ou test déterministe, deux générateurs `mulberry32` indépendants sont installés :

- **`state.rng` (gameplay uniquement)** : cadence de tir des ennemis (`e.fireTimer`) et rechargement des barbettes boss.
- **`state.vfxRng` (cosmétique uniquement)** : vitesses/rotations de débris, fumées d'explosions, ricochets.

Pourquoi isoler les deux flux ? Parce que le budget de débris 3D varie selon le preset (`MOBILE` vs `ULTRA`). Sans isolation, une différence de nombre d'appels aléatoires cosmétiques décalerait les tirs ennemis et casserait la parité bit-à-bit entre un smartphone en `MOBILE` et un PC en `ULTRA`.

---

## 2. Pipeline Replay 100 % Humain (`iron-bastion.replay.v1`)

```mermaid
flowchart LR
  A["Audit Atteignabilité\n(audit_100pct.mjs)"] --> B["Solver Humain\n(human_pilot.mjs + solve_100pct.mjs)"]
  B --> C["replays/*.replay.json\n(keyframes compressés 0.01)"]
  C --> D["Auditeur Humain + Headless\n(task replay:check)"]
  C --> E["Lecteur Ingame WebGL2\n(replayController.js)"]
  E --> F["Parité Desktop / Redmi ADB\n(replay:verify / replay:adb)"]
  E --> G["Capture Vidéo 720p60\n(task replay:video)"]
```

### Contrat de Contraintes Humaines (`src/core/replay.js`)
Un auditeur indépendant (`validateHumanReplay`) vérifie chaque fichier `replays/*.replay.json` sans aucune triche ni god-mode :

| Contrainte | Seuil appliqué | Raison |
| :--- | :---: | :--- |
| Latence réaction (`reactionMs`) | `>= 200 ms` | Temps de réaction humain réaliste |
| Vitesse stick analogique (`maxStickRate`) | `<= 6.0 / s` | Interdit les téléportations instantanées du manche |
| Fréquence d'inversions (`maxReversalHz`) | `<= 3.5 Hz` | Interdit le jitter micro-oscillatoire inhumain |
| Maintien Homing Lock (`minLockHoldSec`) | `>= 0.25 s` | Cohérent avec `lockChargeSec = 0.22 s` |
| Écart entre Barrel Rolls (`minRollGapSec`) | `>= 0.60 s` | Respecte le cooldown et la cadence naturelle |
| Budget Nova Bombs | `0` sur les 4 cibles | Priorité No-Bomb (légal jusqu'à `3`) |

### Parité Bit-à-Bit Multi-Plateformes (`src/app/replayController.js`)
- **Injection verrouillée sur le tick `60 Hz`** : `beforePhysicsStep` injecte les entrées immédiatement avant `sim.savePrevState()` + `sim.stepPhysics(FIXED_DT)` et synchronise `scene.updateMatrixWorld(true)` entre ticks consécutifs.
- **Isolation mobile tactile** : sur smartphone (`touchControls` actif), `state.autoFire` est sauvegardé puis neutralisé pendant la lecture du replay, puis restauré à la fin.
- **Snapshot atomique de fin (`finalActual`)** : en mode temps réel (`--live`), l'état final exact est figé à la frontière `tick === totalTicks` avant que la boucle `requestAnimationFrame` ne poursuive la transition suivante.
- **Résultats prouvés (`0` diff sur 12 métriques, `0` erreur console)** :
  - `sector1` : `25200` (`35/35` ennemis, `6/6` G-Rings, `4/4` barbettes, `3/3` gens, `1/1` boss, `0` bomb, `0` mort) — validé Headless, Desktop WebGL2, Redmi ADB Capture et **Redmi ADB `--live` (`70.4 s`, `59.1 FPS`)**.
  - `sector2` (`32980`, `47/47`), `sector3` (`34720`, `49/49`) et `campaign` (`92900`, `131/131`, `18/18`, `12/12`, `11/11`, `3/3`) — validés Headless, Desktop WebGL2 et Redmi ADB Capture.

---

## 3. Démarrage Progressif, Splash Screen & Attract-Mode

```mermaid
flowchart TD
  H["HTML + CSS inline #splash-screen\n(< 170ms Desktop / < 380ms Redmi)"] --> P["importmap statique + modulepreload\n+ prefetch replays/campaign.replay.json"]
  P --> G["createGraphicEngine()\nLUT nuages / bruit / horizon 360°"]
  G --> W["buildWorldEntities()\nS2/S3 & Boss masqués par défaut"]
  W --> A["Attract-Mode silencieux\n(campaign.replay.json en boucle)"]
  A --> F["1ère Frame WebGL2 (33-43 shaders)\n+ #start-screen actif (TTI)"]
  F --> B["Vague 2 asynchrone (+250ms)\nPrécompilation S2/S3/Boss en lots"]
```

### Optimisations Boot Mesurées (Zéro Changement Visuel)
Le profiling initial (`task perf:boot`) a mis en évidence 4 goulots synchrones avant la 1ère frame :

1. **Waterfall ES Modules (`index.html`)** : remplacement du `await fetch(HEAD)` bloquant par un `<script type="importmap">` statique, `10` `<link rel="modulepreload">` sur les branches profondes et un `fetch('replays/campaign.replay.json')` lancé dès le `<head>`.
2. **Nuages procéduraux (`src/graphics/environment.js`)** : `buildCloudNoiseTexture(512)` appelait `Math.sin/cos` et allouait `[x, y]` `7.34M` fois pour seulement `6,164` sommets uniques. Remplacé par des tables `Float32Array(period * period * 2)` bit-à-bit identiques (**`-500 à -545 ms`**).
3. **Textures PBR & Panorama 360° (`src/core/math.js`, `src/graphics/backdrop.js`)** : cache LUT par période dans `tileNoise2D` et inversion de boucle (colonne `az` externe + tuples RGB statiques zéro-alloc) dans `buildHorizonPanoramaTexture` (**`-250 à -450 ms`**).
4. **Compilation GPU en 2 vagues (`src/graphics/GraphicEngine.js`, `src/main.js`)** : `renderer.compile(scene, camera)` compilait tous les objets cachés de la scène (`95` shaders sur Frame 1). La Vague 1 ne compile désormais que les `33–43` shaders visibles de la 1ère frame Secteur 1, puis la Vague 2 précompile par sous-graphes (`compileAsync` par lots de `16` si `KHR_parallel_shader_compile` est présent, sinon tranches synchrones bornées à un budget temps de `6 ms` suivies d'un yield `16 ms` afin d'éviter les gels de frame sur Firefox/GPU sans compilation parallèle) `250 ms` après l'affichage du menu.

### Isolation de l'Attract-Mode & Interruption Joueur
- **Silencieux derrière le menu blurré** : `state.attractMode = true` filtre dans `outboxConsumer.js` tous les événements audio, haptiques, comms, HUD, vignette et voiles de transition ; `loop.js` saute `hud.updateHud()` ; seuls les effets 3D PostFX/brouillard restent actifs.
- **Interruption propre à `0 ms`** : tout lancement de partie (`#btn-play`, `1–6`, `Enter`, Gamepad `Start`) appelle `replay.stopReplay()` avant `rawStartMission()` — remet à zéro `padX/padY/padBoost/padBrake/fireHeld/rmbHeld/keys` (zéro drift résiduel), restaure `state.rng = null` et `autoFire`, puis `sector.resetAllCorridorScenery()` replace tous les décors S1/S2/S3 à leur position initiale exacte.

### Relevés Empiriques A/B (`task perf:boot` — Avant vs Après)

| Cible & Métrique | Avant Cold | Après Cold (No-Cache) | Après Warm (Cache) |
| :--- | :---: | :---: | :---: |
| **Desktop Vulkan — Splash / FCP** | `268 ms` *(menu inactif)* | **`143.6 ms`** | **`168.5 ms`** |
| **Desktop Vulkan — `createGraphicEngine`** | `1055.5 ms` | **`371.6 ms`** (`-64.8 %`) | **`321.4 ms`** |
| **Desktop Vulkan — Shaders Frame 1** | `95` | **`43`** (`-54.7 %`) | **`43`** |
| **Desktop Vulkan — 1ère Frame WebGL2 + TTI** | `2076.7 ms` | **`1649.8 ms`** (`-20.6 %`) | **`1498.4 ms`** |
| **Redmi Note 13 Pro+ 5G — `createGraphicEngine`** | `1790.7 ms` | **`922.0 ms`** (`-48.5 %`) | **`787.8 ms`** |
| **Redmi Note 13 Pro+ 5G — Shaders Frame 1** | `85` | **`58`** (`-31.8 %`) | **`33`** (`-61.2 %`) |
| **Redmi Note 13 Pro+ 5G — 1ère Frame + TTI** | `3708.4 ms` | **`3556.0 ms`** | **`2836.1 ms`** (`-23.5 %`) |
