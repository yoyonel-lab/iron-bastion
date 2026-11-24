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
  E --> G["Capture OBS Studio 1080p60\n(task replay:video / record:run)"]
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
  - `sector1` : `25200` (`35/35` ennemis, `6/6` G-Rings, `4/4` barbettes, `3/3` gens, `1/1` boss, `0` bomb, `0` mort) — validé Headless, Desktop WebGL2, Redmi ADB Capture, **Redmi ADB `--live` (`70.4 s`, `59.1 FPS`)** et **OBS Studio `1080p60` (`BACKGROUND=1`, `0` frame skippée)**.
  - `sector2` (`32980`, `47/47`), `sector3` (`34720`, `49/49`) et `campaign` (`92900`, `131/131`, `18/18`, `12/12`, `11/11`, `3/3`) — validés Headless, Desktop WebGL2 et Redmi ADB Capture.

### Instrumentation OBS Studio (`scripts/record_obs.mjs`, `scripts/lib/obs_ws.mjs`, `scripts/lib/obs_env.mjs`)
> Pour le post-mortem détaillé des pipelines abandonnés, les profils d'encodage testés (`VA-API`, `obs_x264`, `libx264 -tune film`, `hqdn3d`, `1440p60 vp09`) et les pièges YouTube, consulter [OBS, Encodage & YouTube](encodage-video-obs-et-youtube.md) et le guide [Capture OBS & Upload YouTube](../how-to/capture-obs-et-upload-youtube.md).

L'ancien enregistreur custom CDP (`Page.captureScreenshot` → `ffmpeg image2pipe`, ~5× plus lent que temps réel et sans audio) a été remplacé par une orchestration complète d'**OBS Studio** (`obs-websocket v5` sans dépendance npm) :
- **Isolation totale de la configuration** : OBS démarre dans un `XDG_CONFIG_HOME` éphémère (port WebSocket libre + authentification SHA-256) sans jamais toucher la configuration personnelle de l'utilisateur.
- **Capture GPU zero-copy & arrière-plan** : Chrome visible `--app` (Vulkan GPU, `--disable-backgrounding-occluded-windows`) est capturé via `xcomposite_input` en `1920×1080@60 CFR` (`ffmpeg_vaapi_tex` `VBR 12 000 / maxrate 16 000 kbps`, standard YouTube `1080p60 SDR`), puis abaissé derrière la fenêtre active (`BACKGROUND=1` par défaut en mode replay) sans perte de FPS ni fuite des fenêtres de premier plan.
- **Audio 100 % isolé** : un sink virtuel PipeWire (`pactl load-module module-null-sink`) dédié à `PULSE_PROP=application.name=IronBastionRec` capture exclusivement le synthétiseur WebAudio du jeu en `AAC 48 kHz stéréo` (volume forcé à `100 %`, zéro micro ni notification système).
- **Synchro Frame 0 & remux sans perte** : la lecture du replay est déclenchée via `loadReplayFromUrl` après précompilation Wave-2 et confirmation `OBS_WEBSOCKET_OUTPUT_STARTED` ; le conteneur `.mkv` crash-safe est remuxé sans ré-encodage vers `.mp4 +faststart`, puis vérifié par `ffprobe`, `volumedetect -vn` (`~0.3 s`) et `SaveSourceScreenshot`.

| Pipeline (workstation Intel Iris Xe) | Résolution & Cadence | Audio | Débit / Poids | Drops / CPU OBS | Parité 12 métriques |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Ancien custom CDP (`captureScreenshot` → `image2pipe`) | `1280×720 @ 60 fps` | Aucun | `~336 s` (`~5×` temps réel sur `sector1`) | n/a (CPU saturé) | `0` diff |
| Ancien custom realtime (`startScreencast` 1080p) | `1920×1080 @ 20.6 fps` *(saccadé)* | Hack WebAudio | `22.3 Mb/s` (`685 Mo` campagne) | Effondrement iGPU | `0` diff |
| **OBS Studio (`sector1` `CQP 24`, `BACKGROUND=1`)** | **`1920×1080 @ 60.0 fps CFR`** | **`AAC 48 kHz 2ch` (`-23.4 / -4.6 dB`)** | `32.0 Mb/s` (`275.4 Mo` / `68.9 s`) | **`rSkip=0, oSkip=0`, CPU `1.5–2.9 %`** | **`0` diff (`25200`, `35/35`)** |
| **OBS Studio (`campaign` 3 secteurs `CQP 24`, `BACKGROUND=1`)** | **`1920×1080 @ 60.0 fps CFR`** | **`AAC 48 kHz 2ch` (`-22.6 / -4.6 dB`)** | `31.4 Mb/s` (`962.5 Mo` / `4m17s`) | **`rSkip=0, oSkip=0`, CPU `1.3–3.0 %`** | **`0` diff (`92900`, `131/131`, `3/3`)** |
| **OBS Studio défaut (`VBR 12000 / 16000`, `BACKGROUND=1`)** | **`1920×1080 @ 60.0 fps CFR`** | **`AAC 48 kHz 2ch`** | **`~12.1 Mb/s` (`-64 %`, ~`385 Mo` / `4m17s`)** | **`rSkip=0, oSkip=0`, CPU `1.5–3.0 %`** | **`0` diff** |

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
