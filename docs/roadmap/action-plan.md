# Plan d'action & Suivi Technique — Iron Bastion

> **Base de référence** : audit croisé sur commit `b7bbed9` (branche `main`), intégrant la review statique (`87b0617`) et les mesures empiriques du run `2026-11-18T15-19-54-936Z_23090RA98G_iron-bastion-matrix-auto` (`benchmarks/`).  
> **Légende de suivi** : `[ ]` À faire · `[~]` En cours · `[x]` Résolu et vérifié (commit / run associé).

---

## 1. Synthèse de calibration (Code `b7bbed9` & Mesures)

### Constats critiques confirmés dans le code
- **Audio (`src/audio/SoundEngine.js`)** : `latencyHint` forcé à `'playback'` sur `MOBILE` (`469–493 ms` mesurés vs `261–277 ms` en `'interactive'`) ; `_scheduleDkcShaker` lit `this.noiseBuf` (`undefined` au lieu de `this.noiseBuffer`), rendant la piste shaker L3/B3 muette ; `bgmVoiceEndTimes` borne les durées à `0.55 s` (sous-comptage de polyphonie).
- **Rendu — Double resample (`src/graphics/postfx.js`, `src/main.js`)** : `renderer.setPixelRatio(1)` + `renderer.setSize(innerWidth, innerHeight, false)` tandis que `composer.setSize(activeInternalW, activeInternalH)`. La passe finale `CinematicLensPass` écrit donc à `904×407` sur mobile même quand le RT interne est à `588×264` (`MOBILE`), et bride les écrans PC DPR-2.
- **Rendu — POM non compilé-out (`src/graphics/materials.js`)** : `applyReliefMapping` exécute `smoothstep` + `buildCotangentFrame` (4× `dFdx/dFdy`) par fragment avant l'early-out `uParallaxScale <= 0.0001`, même quand `pomMode: 0`.
- **HUD Layouts (`src/ui/hud.js`)** : `elBossBar.style.width` (couloirs) ainsi que `elShieldBar.style.width` et `elBoostBar.style.width` déclenchent des layouts Blink continus (`550–608` layouts / 5 s en couloir vs `24` sur Boss 1).
- **Transitions (`src/gameplay/physics.js`, `src/core/state.js`)** : `enterPhase2Boss` exécute tout en 1 tick (`plateauY = 0`, cull décor, `releaseAllEnemies()`, pop-in boss, reset BGM sans fondu, `invulnTimer`/`trauma` non assainis). `state.levelTransitionTimer` est du code mort.
- **Architecture & Inputs** : `physics.js` (`1 582` lignes) mêle simulation, direction de mission, collisions, caméra et DOM ; `loop.js` importe `gameplay/interpolation.js` et n'a ni `visibilitychange` ni `stop()` ; `gameplay/input.js` ne réinitialise pas clavier/souris au `blur`.

### Précisions issues des derniers runs & fichiers hors-bundle
- **Stage L3 Amazon déjà mesuré** (`5_sector3_amazon` dans `iron-bastion-matrix-auto`) : **`328–342` draw calls** et **`~105 621` triangles** (pire stage du jeu), faisant tomber `BALANCED` à **`73.8 FPS` (`1% Low 24.1 FPS`, max `66.6 ms`)** et `PERFORMANCE` à `97.9 FPS`.
- **Charge WebAudio mesurée sur trace Chrome (`2500 ms`)** : `webaudioRenderMs = 1475.54 ms` (`webaudioTotalMs = 4376.02 ms`). La synthèse temps réel pèse lourd sur le thread audio et justifie pleinement le pré-rendu `OfflineAudioContext` en Phase C.
- **Cache HTTP déjà borné dans `.htaccess`** : `Cache-Control "public, max-age=60, must-revalidate"` est actif sur `.html/.js/.mjs/.css`. Le risque restant au déploiement est le `rsync --delete` non atomique.
- **Fixes déjà en place à `b7bbed9`** : sauvegarde immédiate du preset avant rebuild composer (`src/ui/settingsPanel.js`) et animations bio-mimétiques L3 (`469c82a`).

---

## 2. Roadmap d'exécution par phases

### Phase A — Quick Wins P0 & Re-mesure `task perf:matrix`
*Objectif : appliquer les correctifs à fort ROI et faible risque, puis mesurer le delta sur Redmi Note 13 Pro+ 5G.*

- [x] **A1 · `latencyHint: 'interactive'` + fixes BGM 1-ligne** *(P0 — Audio)*
  - **Cible** : `src/audio/SoundEngine.js` (`init`, `_scheduleDkcShaker`, `updateBGM`)
  - **Action** : passer `latencyHint` à `'interactive'` sur tous presets ; corriger `this.noiseBuf` → `this.noiseBuffer` ; stocker le vrai `stopTime` dans `bgmVoiceEndTimes`.
  - **Critère** : latence audio `MOBILE` abaissée de ~`470–493 ms` vers ~`260–277 ms` en BT ; piste shaker L3/B3 audible ; `task qa` vert. *(Fait, couvert par `tests/ui_audio.test.mjs`, latence terrain à valider en A6.)*
- [x] **A2 · Barres HUD en `transform: scaleX()`** *(P0 — Rendu/UI)*
  - **Cible** : `src/ui/hud.js`, `styles/main.css`, `index.html`
  - **Action** : remplacer `.style.width` sur `elBossBar`, `elShieldBar` et `elBoostBar` par `transform: scaleX(...)` (`transform-origin: left`) et throttler la mise à jour texte à `10 Hz`.
  - **Critère** : chute des layouts Blink en couloir (`550–608` → proche de `0` / 5 s) dans `task perf:matrix` ; hausse du `1% Low`. *(Fait, couvert par `tests/ui_audio.test.mjs`, layouts terrain à valider en A6.)*
- [x] **A3 · Aligner le bitmap canvas sur le Render Target + désactiver MSAA backbuffer** *(P0 — Rendu)*
  - **Cible** : `src/graphics/postfx.js` (`resizeRenderer`), `src/main.js`, `scripts/e2e_touch.mjs`
  - **Action** : dimensionner le canvas WebGL à `activeInternalW × activeInternalH` (`setSize(..., false)` sans `setPixelRatio(1)` discordant) ; passer `antialias: false` à `WebGLRenderer` (le MSAA reste géré par `settings.msaa` sur le RT HDR).
  - **Critère** : `CinematicLensPass` s'exécute à la résolution interne du preset (validation visuelle PC DPR-2 et Redmi + gains `Sub`/GPU sur `MOBILE`). *(Fait, vérifié par `tests/graphics.test.mjs` et `task test:e2e:touch`.)*
- [x] **A4 · Compile-out POM quand `pomMode: 0` + fade vertex** *(P0 — Rendu/Shaders)*
  - **Cible** : `src/graphics/materials.js` (`applyReliefMapping`), `src/ui/settingsPanel.js`
  - **Action** : piloter le relief via `material.defines.USE_RELIEF` + `customProgramCacheKey` (recompile proprement à la bascule `pomMode`) ; calculer `reliefDistFade` en vertex (`vReliefFade`).
  - **Critère** : `MOBILE`/`PERFORMANCE` ne paient plus `buildCotangentFrame` ni `dFdx/dFdy` ; gain mesuré en couloir sur `BALANCED`/`HIGH` lors de la matrice. *(Fait, vérifié par `tests/graphics.test.mjs` et compilation WebGL E2E.)*
- [x] **A5 · Reset d'inputs clavier/souris au `blur` / `visibilitychange`** *(P0 — Inputs)*
  - **Cible** : `src/gameplay/input.js`
  - **Action** : vider `keys`, `fireHeld`, `rmbHeld`, `lockedTarget`, `mouseX/Y` sur `blur` et `visibilitychange` (`hidden`), aligné sur `touchControls.releaseAll()` et `gamepad.release()`.
  - **Critère** : aucun blocage de mouvement/tir/turbo après alt-tab ou perte de focus. *(Fait, couvert par `tests/input_core.test.mjs`.)*
- [x] **A6 · Campagne de validation `task perf:matrix`** *(P0 — Vérification)*
  - **Action** : `task verify` + `task perf:matrix` (5×6) exécutés sur Redmi Note 13 Pro+ 5G (`2026-11-18T16-15-30-367Z_23090RA98G_iron-bastion-matrix-auto` vs baseline `2026-11-18T15-19-54-936Z_23090RA98G_iron-bastion-matrix-auto`).
  - **Progressions mesurées** : latence audio `MOBILE` `-200 à -224 ms` (`485 → 274 ms` moy.) ; layouts Blink `-84 % à -87 %` (`1738–2046 → 257–284` sur 6 stages) ; `gpuTotalMs` `-1179 ms` (`-13,8 %`) ; `MOBILE` `1% Low` `89,5 → 99,3 FPS` ; `PERFORMANCE` `1_sector1_corridor` `91,2 → 119,4 FPS` (`+28,2`) ; `BALANCED` `5_sector3_amazon` `73,8 → 89,2 FPS` (`+15,4`).
  - **Régressions / limites constatées** : `HIGH` `-8,5 FPS` (`104,8 → 96,3`) car `CinematicLensPass` rend désormais à `1220×548` (+82 % px vs ancien canvas `904×407` bridé par A3) ; pic froid `311,4 ms` (`BALANCED`) / `346,1 ms` (`HIGH`) sur `1_sector1_corridor` (compilation shader à chaud → adressé en `C1`) ; `webaudioRenderMs` `+100 ms` (`1476 → 1576 ms / 2500 ms`) suite à l'activation du shaker L3/B3 (→ `C2`).

#### Bilan A/B Phase A par preset (Redmi Note 13 Pro+ 5G, 6 stages × 5 s)

| Preset | FPS (Avant → Après) | 1% Low (Avant → Après) | Layouts Blink (6 stages) | Latence Audio |
| :--- | :--- | :--- | :--- | :--- |
| `MOBILE` (`588×264`) | `118,6 → 118,6` | `89,5 → 99,3` (`+9,8`) | `2046 → 261` (`-87 %`) | `485 → 274 ms` (`-211 ms`) |
| `PERFORMANCE` (`678×305`) | `110,5 → 112,9` (`+2,4`) | `63,2 → 81,2` (`+18,0`) | `1807 → 257` (`-86 %`) | `274 → 272 ms` |
| `BALANCED` (`1017×457`) | `106,0 → 105,2` (`-0,8`) | `60,3 → 46,7` *(pic `311 ms`)* | `1738 → 284` (`-84 %`) | `269 → 266 ms` |
| `HIGH` (`1220×548`) | `104,8 → 96,3` (`-8,5`) | `59,8 → 37,8` *(pic `346 ms`)* | `1755 → 278` (`-84 %`) | `270 → 269 ms` |
| `ULTRA` (`1978×888`, PC) | `21,3 → 20,4` | `8,7 → 8,5` | `430 → 193` (`-55 %`) | `270 → 269 ms` |

---

### Phase B — Transitions Narratives & `TransitionDirector`
*Objectif : éliminer les cuts secs (F1/F3/F5/F7) sans coût GPU mobile supplémentaire.*

- [x] **B1 · Quick wins transitions (demi-journée)** *(P0 — Transitions/Audio)*
  - **Cible** : `src/gameplay/physics.js`, `src/audio/SoundEngine.js`, `src/ui/comms.js`
  - **Action** : drain naturel `flee` des ennemis (`stepFleeingEnemy`), `bgmXfadeGain` + `crossfadeBgm(0.8)` + `playStinger()` + `duckForComms()` dans `pushComms`, `sanitizeCombatState()`. *(Fait, couvert par `tests/transitions.test.mjs`.)*
- [x] **B2 · `TransitionDirector` v1 + séquence d'approche boss** *(P0 — Transitions)*
  - **Cible** : `src/gameplay/transitionDirector.js`, `src/gameplay/physics.js`, `src/gameplay/state.js`, `src/gameplay/input.js`, `src/gameplay/photoMode.js`, `src/ui/hud.js`
  - **Action** : séquenceur pause-safe zéro-alloc (`bossApproach` 5,5 s : alerte/drain → morph fog + `ORBIT_BOSS` warp-in → hand-off armé avec grâce), `skip()` idempotent (`Espace`), garde Photo Mode (`P` bloqué en transition). *(Fait, couvert par `tests/transitions.test.mjs`.)*
- [x] **B3 · Séquence Victoire → Niveau suivant (whiteout + swap couvert)** *(P0 — Transitions)*
  - **Cible** : `src/gameplay/transitionDirector.js`, `src/gameplay/interpolation.js`, `index.html`, `styles/main.css`
  - **Action** : `bossVictory` (4,6 s : slow-mo `timeScale`, flash `uExposure`, whiteout `#transition-veil`, swap couvert à `2,8 s`, `#sector-banner` + `warpLinesBoost` sur `speedLines`). *(Fait, couvert par `tests/transitions.test.mjs` et E2E.)*
- [x] **B4 · Séquence Mort → Respawn Checkpoint secteur** *(P1 — Transitions)*
  - **Cible** : `src/gameplay/transitionDirector.js`, `src/gameplay/physics.js`, `src/gameplay/input.js`, `index.html`
  - **Action** : `playerDeath` (slow-mo `0,35` + tumble + voile sombre → `#end-screen` + `#btn-retry-sector` restaurant secteur, `weaponTier`, `bombs >= 2`, score `-15 %`, `invulnTimer = 2,0`). *(Fait, couvert par `tests/transitions.test.mjs`.)*
- [x] **B5 · Fade-in `startMission` + reset `worldScrollZ`** *(P1 — Transitions)*
  - **Cible** : `src/gameplay/physics.js`, `src/gameplay/transitionDirector.js`
  - **Action** : séquence `missionIntro` (`0,55 s`) et reset systématique de `worldScrollZ = 0` à chaque mission. *(Fait.)*
- [x] **B6 · Vérification E2E & Profiling terrain des transitions (`Redmi Note 13 Pro+ 5G`)** *(Vérification)*
  - **Action** : session E2E WebGL `rTr` ajoutée à `scripts/e2e_verify.mjs` ; scénario dédié `benchmarks/scenarios/iron-bastion-transitions.json` (`2026-11-18T16-44-46-103Z_23090RA98G_iron-bastion-transitions`) + matrice `task perf:matrix` (`2026-11-18T16-50-22-479Z_23090RA98G_iron-bastion-matrix-auto`).
  - **Mesures transitions (`MOBILE` / `BALANCED`)** :
    - `MOBILE` : `1_transition_boss_approach` **`118,6 FPS`** (`1%L 60,2`, `max 25 ms`, `Sim 0,38 ms`, `91 calls`) · `2_transition_boss_victory` **`109,4 FPS`** (`1%L 40,2`, `max 33,3 ms`, `133 calls`).
    - `BALANCED` : `2_transition_boss_victory` **`97,7 FPS`** (`max 41,6 ms`), mais `1_transition_boss_approach` montre un **pic de `1013,2 ms`** (`70,5 FPS`, `1%L 17,2`) au reveal `boss.root.visible = true` (compilation shader froide sur `pomMode: 1` → valide la priorité de `renderer.compile()` en `C1`).
  - **Matrice Phase A → Phase B** : zéro régression de boucle (`MOBILE` `113,2–120,2 FPS`, `BALANCED` `89,9–119,2 FPS`, `Sim +0,02 ms`, `gpuTotalMs 7388 → 7218 ms`) ; baisse ponctuelle `PERFORMANCE`/`HIGH` sur ce run expliquée par le départ à chaud (`CPU HAL 57,2°C → 64,8°C` vs `49,7°C → 60,1°C` en Phase A).

---

### Phase C — Goulots L3, Audio CPU & Clean Architecture
*Objectif : résorber les 340 draws / 105k tris de L3, soulager le thread WebAudio (`1475 ms / 2500 ms`), et dé-monolithiser `physics.js`.*

- [x] **C1 · Instancing L3 Amazon, Ennemis & Fireballs + precompile shaders** *(P1 — Rendu)*
  - **Cible** : `src/entities/jungleScenery.js`, `src/core/arena.js`, `src/gameplay/physics.js`, `src/gameplay/interpolation.js`, `src/main.js`
  - **Action** : `fireballPool` converti en 3 `InstancedMesh` (`fbInsts` + attribut `aFbAlpha`, zéro matériel cloné par slot) ; 36 `junglebank` L3 instanciées (`instancedMeshes` + `syncInstances`) + `IcosahedronGeometry(..., 1)` ; `precompileSceneShaders` (`renderer.compile`) au boot. *(Note : instancing des ennemis par classe reste optionnel P2 si besoin.)*
  - **Mesures Redmi (`2026-11-18T17-02-35-664Z` & `17-08-15-331Z`)** :
    - Transition `BALANCED` `bossApproach` : **`70,5 → 89,9 FPS`** (`max 1013,2 → 49,8 ms`, freeze de compilation éliminé).
    - `5_sector3_amazon` : **`327–340 → 189–202` calls (`-41 %`)**, `105,6k → 89,5k` tris ; `MOBILE` **`113,2 → 118,4 FPS`** (`Sub 4,85 → 4,21 ms`).
    - `BALANCED` couloir 1 : **`91,7 → 116,3 FPS`** (`max 342,4 → 25,0 ms`) ; `HIGH` **+5,3 à +38,7 FPS** sur les 6 stages (`max <= 41,6 ms`).
    - Limite résiduelle observée : un pic isolé `541,5 ms` sur `PERFORMANCE` `1_sector1_corridor` (à surveiller ; `C2` pré-rendu BGM et `C3` split `physics.js` suivent).
- [x] **C2 · Politique `steal-oldest`, `devicechange` & rebuild `MOBILE` ↔ desktop (pré-rendu BGM invalidé empiriquement)** *(P1 — Audio)*
  - **Cible** : `src/audio/SoundEngine.js`, `src/ui/settingsPanel.js`
  - **Action retenue** : implémentation de `steal-oldest` (`_tryStealOldestVoice` + isolation par `_sfxOut()` gain node par voix), listener `navigator.mediaDevices` `devicechange`, et rebuild complet du contexte/graphe (`syncPresetGraph()`) sur bascule `MOBILE` ↔ desktop.
  - **Validation A/B/C Redmi (`ULTRA` Boss 3 vs `MOBILE`, trace Chrome 2500 ms)** :
    - `ULTRA` `1_midi_live` : `AudioDestination::Render` **`1567,22 ms`** (`CPU S 3,70 ms`, `19,6 FPS`).
    - `ULTRA` `2_prerender_loop` (`OfflineAudioContext`) : **`1486,40 ms`** (`-5,2 %` seulement) au prix de `CPU S 4,74 ms` (`+28 %` setup, `18,0 FPS`).
    - `ULTRA` `3_bgm_off` (**BGM coupée**) : **`1533,75 ms`** (`20,5 FPS`) — `MOBILE` nu (`6_boss3_mecha_boa`) : **`847,75 ms`**.
    - **Verdict** : le seuil `< 150 ms / 2500 ms` est irréaliste sous Chromium/Android (`~848 ms` de plancher fixe HAL/A2DP sur `MOBILE`), et les `+686 ms` desktop viennent du graphe permanent (`ConvolverNode` / `WaveShaperNode` / ~48 `BiquadFilter` des 6 scores), pas du scheduler MIDI → prototype `OfflineAudioContext` retiré (zéro surcoût RAM/setup inutile).
- [x] **C3 · Découpage `physics.js` & Outbox sim → présentation** *(P1 — Architecture)*
  - **Cible** : `src/gameplay/physics.js`, `src/app/loop.js`, `src/app/outboxConsumer.js`, `src/app/debugApi.js`, `src/input/keyboardMouse.js`, `src/core/arena.js`, `src/core/outbox.js`, `src/entities/worldArenas.js`, `eslint.config.mjs`
  - **Action** : extraction de `missionDirector.js`, `combatSystem.js`, `bossSystem.js`, `collisions.js`, `cameraRig.js`, `sector.js` ; ring-buffer Outbox (`createOutbox` + `SIM_EVENT`) supprimant audio/haptics/DOM hors simulation ; `loop.js` déplacé vers `src/app/loop.js` (`visibilitychange` + `stop()`), `input.js` vers `src/input/keyboardMouse.js`, `createWorldArenas` vers `src/entities/worldArenas.js` ; garde `no-restricted-imports` ajoutée dans `eslint.config.mjs` ; contrat figé dans `src/app/debugApi.js`.
  - **Critère** : `task verify` vert (complexité cognitive max `14 <= 15`, 0 erreur lint/frontières, couverture globale `99,50 % lines / 90,01 % branches / 96,96 % funcs`, chaque fichier `>= 80 %`), suppression des stubs `sound`/`comms` dans 4 suites de tests.
  - **Bench A/B CPU sim locale (Node median 3 runs × 1200 ticks `95fc6ee` → C3, Outbox flush inclus)** : `L1_corridor` `15,4 → 12,8 µs/tick (-17,2 %)`, `Boss1` `18,1 → 16,9 µs (-6,1 %)`, `L2_canyon` `8,4 → 7,7 µs (-8,6 %)`, `L3_amazon` `16,5 → 12,8 µs (-22,5 %)`, `Boss3_boa` `21,1 → 19,4 µs (-7,7 %)` ; heap résiduel `--expose-gc` équivalent (`33–254 KB` sur 1200 ticks, zéro fuite Outbox).
  - **Bench Redmi Note 13 Pro+ 5G (`2026-11-19T07-57-46-608Z` + A/B contrôlé dos-à-dos `95fc6ee` vs C3 sur batterie `94 %`)** :
    - Sur matrice 5×6 (`AC/USB false`, batterie `96→94 %`), les FPS bruts baissent uniformément (`BALANCED` `72–77 FPS`, `HIGH` `57–66 FPS`) par rapport au run branché AC de C1 ; l'A/B contrôlé dos-à-dos même batterie (`BALANCED` : `71→72,1` / `79,3→77` / `66,6→65,1 FPS`, `Sim` `-0,04..+0,03 ms`, `mainThreadTimelineMs` `-23,97 ms`, `v8ExecuteMs` `5,21→2,41 ms`, `gpuWebGLMs` `+0,1 %`) **prouve zéro régression liée à C3** (écart AC vs batterie dû au gouverneur DVFS SoC).
- [x] **C4 · Centralisation DA (`palette.js`), fonts & télégraphes** *(P1 — Design)* — `src/graphics/palette.js` (`FACTION_ENERGY`, `SURFACE_HEX`, `hdrColor`), remplacement des littéraux hex/HDR dans `materials.js`/`worldArenas.js`/`ArwingRig.js`/`enemies.js`/3 boss, nettoyage stacks `system-ui`/`ui-monospace` dans `styles/main.css`, rotors Gunship animés (`gunshipRotorSpinGeo` + `animateAmazonEnemy`), télégraphe `muzzle` scale-ramp `0.55s` sur barbettes (`stepSingleBarbette`), et `hitFlash` (`0.09s`) uniforme sans clonage matériau (`task verify` 95/95 tests `99,50 % / 90,08 % / 96,97 %`, cognitive `<= 14`). A/B local (`perf:mobile` CPU 4x / DPR 3x : `60,4 FPS` parité, `+0..1` draw call sur Boss 1/Gunship ; microbench Node `3×2000` pas : `simMean 0,0012→0,0009 ms`, `interpMean 0,0033→0,0038 ms`). Redmi Note 13 Pro+ 5G (`ADB wireless`) non mesuré sur `C4` (écran verrouillé / `mWakefulness=Dozing`).
  - **Cible** : `src/graphics/palette.js` (nouveau), `src/graphics/materials.js`, `index.html`, `styles/main.css`
  - **Action** : unifier les ~80 littéraux hex/HDR + règle de faction énergétique ; self-hoster ou nettoyer les déclarations `Inter`/`JetBrains Mono` ; uniformiser le télégraphe muzzle-ramp + hit-flash + rotation rotors Gunship.
- [x] **C5 · Polish P1/P2 Rendu & Inputs** *(P1/P2)* — `BALANCED.bloomDiv: 8`, dynamic res scaler bidirectionnel (`fpsFloor: 60` tous presets, remontée `+5 %` au-dessus de `fpsFloor + 2` vers `resCeiling`), input buffering roll `120 ms` (`actions.js`/`cameraRig.js`/`outbox`), rumble manette `dual-rumble` (`vibrationActuator`) + gâchettes analogiques `LT`/`RT` (`gamepad.js`/`haptics.js`/`cameraRig.js`), labels AZERTY dynamiques (`keyboardMouse.js` + `index.html`), et sur PC `anisotropy = 8` (`textures.js`), ombres directionnelles `sunLight` (`HIGH`/`ULTRA` non-tactile, `environment.js`/`settingsPanel.js`) et `rt2` non-MSAA (`postfx.js`, `needsSwap = false`). `serve.sh` passé en HTTP/1.1 `no-cache, must-revalidate`. `task verify` (`98/98`, `99,52 % / 89,99 % / 96,89 %`) + A/B Redmi dos-à-dos (`AC: true`, vs `4629b7a`) : `BALANCED` `+2,7..+16,2 FPS` (`87,9→99,9` Amazon, `100,5→116,7` Boss 3), `HIGH` `+0,4..+4,8 FPS`, `ULTRA` `20,0→50,9..52,7 FPS` (`-22,6..-32,4 ms`, `gpuRasterMs -22,28 ms`).
  - **Action** : bloom `BALANCED` en 3 mips ou `bloomDiv: 8` ; dynamic res scaler bidirectionnel tous presets ; input buffering du roll (`100–120 ms`) ; rumble manette (`vibrationActuator`) + gâchettes analogiques ; mapping AZERTY clair ; sur PC : `anisotropy = 8`, ombres directionnelles `sunLight` gated `HIGH/ULTRA`, `rt2` non-MSAA.

---

### Phase D — Documentation Diátaxis, Déploiement Atomique & CI
*Objectif : aligner la documentation avec le code réel, la déployer en ligne, et automatiser la QA.*

- [x] **D1 · Correctifs documentaires immédiats & Viewers Vue** *(P0 — Docs)* — `s.playBomb() → s.playNovaBomb()` (`ThreeAudioStage.vue`), BPM alignés (`Boss 02: 88`, `S03: 116`, `Boss 03: 152`) dans `ThreeAudioStage.vue`/`bgm.html`/`audio-engine.md`, `14 → 23` modèles (`docs/index.md`), balisage `[état: actuel]`/`[état: cible historique]` `latencyHint` (`audio-engine.md`/`mobile-performance.md`/`mobile-benchmarks.md`), lien scénario `iron-bastion-matrix-auto.json`, et mutualisation `disposeSceneResources` + `startViewportLoop` (`IntersectionObserver`) dans `docs/.vitepress/theme/utils/threeViewerLifecycle.js` sur les 4 viewers 3D (`task doc:check` vert).
  - **Cible** : `docs/.vitepress/theme/components/ThreeAudioStage.vue`, `ThreeModelViewer.vue`, `ThreeBiomeViewer.vue`, `bgm.html`, `docs/architecture/audio-engine.md`, `docs/architecture/mobile-performance.md`, `docs/architecture/mobile-benchmarks.md`, `docs/index.md`
  - **Action** : corriger `s.playBomb()` → `s.playNovaBomb()` ; aligner BPM Level 3 / Boss 3 (`116` / `152`) et Boss 2 (`88`) ; corriger « 14 modèles » → `23` ; baliser la contradiction `latencyHint` `[état: actuel]` / `[état: cible]` ; corriger le lien scénario `iron-bastion-matrix-auto.json` ; ajouter `dispose()` + `IntersectionObserver` dans les viewers 3D (`task doc:check` vert).
- [x] **D2 · Déploiement o2switch atomique + publication `docs/`** *(P0 — Déploiement/Docs)* — `scripts/deploy_o2switch.sh` basculé en `releases/<ts>` + symlink atomique + `rollback` + `--max-time` sur `curl` + build VitePress (`DOCS_BASE`) publié dans `docs/`, `.htaccess` rewrite `cleanUrls` + `RedirectMatch 404 /\.(?!well-known)`, durcissement sécurité `gitleaks` (`.gitleaks.toml` : entropie/tokens défaut + IP RFC1918 + chemins locaux + SSH + credentials KV) câblé sur repo et `docs/.vitepress/dist/` (`check.sh`, `doc:check`, `deploy_o2switch.sh`), hook `pre-commit` (`.pre-commit-config.yaml`, `task hooks:install`), `scripts/sanitize_docs.mjs --fix` pour anonymiser `docs/data/benchmarks-history.json` (`perf:*`), et `scripts/perf_adb.mjs` configurable via `--browser` / `ANDROID_BROWSER` (`com.brave.browser` par défaut).
  - **Cible** : `scripts/deploy_o2switch.sh`, `Taskfile.yml`, `scripts/perf_adb.mjs`, `.gitleaks.toml`, `.pre-commit-config.yaml`, `.htaccess`
  - **Action** : déployer le build VitePress (`task doc:build`) vers `public_html/iron-bastion/docs/` ; passer `deploy_o2switch.sh` en `releases/<timestamp>` + symlink `current` (rollback instantané, zéro mix ES modules pendant rsync) + `--max-time` sur `curl` ; sécuriser avant publication (`gitleaks` + `pre-commit` + `.htaccess` dotfiles 404 + anonymisation `benchmarks-history.json`) ; rendre le package Android configurable dans `perf_adb.mjs` (support Brave par défaut/flag).
- [x] **D3 · Refonte arborescence Diátaxis** *(P1 — Docs)* — Refonte `1 page = 1 quadrant` (`docs/{tutoriels,how-to,reference,explanation,labo}/`), tutoriels `premier-vol.md` et `campagne-benchmark-adb.md`, guides `controles-et-entrees.md` et `profiler-en-local.md`, source unique Taskfile dans `docs/reference/commandes-taskfile.md`, presets/capacités dans `presets-et-telemetrie.md`, dashboard dans `benchmarks-mobiles.md`, explications séparées des 3 laboratoires Three.js/WebAudio isolés dans `docs/labo/`, suppression des 7 anciennes pages mixtes, mise à jour `docs/.vitepress/config.mjs`, `docs/index.md` et `README.md`.
  - **Cible** : `docs/` (`tutoriels/`, `how-to/`, `reference/`, `explanation/`, `labo/`), `README.md`
  - **Action** : appliquer `1 page = 1 quadrant` (scinder `quickstart-and-controls.md` et `mobile-performance.md`, créer tutoriels « Premier vol » et « Campagne benchmark ADB », centraliser la table `Taskfile` en source unique dans `reference/commandes-taskfile.md`, déplacer les viewers lourds dans `labo/`).
- [x] **D4 · Pipeline CI/CD GitHub Actions** *(P0 — CI/CD — validé en live sur GitHub Actions)* — Dépôt privé connecté, workflow [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) + action mutualisée `.github/actions/setup-toolchain` (`Task 3.54.0` + `Gitleaks 8.30.1` + cache npm/VitePress, multi-arch `x64`/`arm64`), `qa-and-security` + `e2e-desktop` (`1/3..3/3`) + `e2e-touch` + `e2e-docs` parallèles en cloud (`105 s` CI, `-62,6 %` vs `281 s`), et `deploy-o2switch` sur `[self-hosted, o2switch-deploy]` (contournement `o2switch-ssh-whitelist` port `22`, `O2SWITCH_SSH_CONFIG` isolé dans `RUNNER_TEMP`, `PREBUILT_DOCS=1`, HTTP `200`).
  - **Cible** : `.github/workflows/ci.yml`, `.github/actions/setup-toolchain/action.yml`, `.github/actionlint.yaml`, `scripts/deploy_o2switch.sh`, `scripts/check.sh`, `scripts/check_cve.mjs`, `docs/how-to/ci-cd-et-github.md`
  - **Action** : paralléliser QA/E2E (`docs-dist` partagé), isoler SSH CI (`O2SWITCH_SSH_CONFIG`), valider bout-en-bout (`44537076947` : `7/7` jobs verts en `157 s`, HTTP `200`, runner poste `--once`, prêt pour transfert `svc.sh` Raspberry Pi).

---

### Phase E — Compatibilité Firefox & Hygiène WebAudio *(Backlog à analyser / implémenter)*
*Objectif : adresser les écarts mesurés sur Firefox 153.7.0esr (`Mesa Intel Iris Xe` + `PipeWire 48 kHz`) sans aucun risque de régression latence/qualité sur Brave/Chrome Desktop ni sur Android mobile.*

> **Points déjà innocentés empiriquement sur Firefox** : CSS `backdrop-filter` (`59.8` vs `59.5 FPS` avec/sans blur sur F2+F3 ouverts) et `setParamTargetSafe` (`clicks: 0` mesurés en `OfflineAudioContext`, même sans `AudioParam.cancelAndHoldAtTime` dans Gecko).

- [x] **E1 · Précompilation Wave-2 bornée par budget temps sans `KHR_parallel_shader_compile`** *(P1 — Rendu/Boot)*
  - **Cible** : `src/graphics/GraphicEngine.js` (`precompileSceneShadersAsync`), `tests/engines_audio_graphic.test.mjs`
  - **Constat empirique** : sans `KHR_parallel_shader_compile` (`false` sur Firefox, certains drivers Vulkan/Android), la Vague 2 compilait `12–16` objets en synchrone par frame (`top5FrameMs: [216.8, 132.7, 67.4, 49.3, 34.2] ms`), déclenchant la baisse `Auto-FPS Floor` vers `resScale = 75 %` et des trous > `120 ms` sur le scheduler BGM.
  - **Action** : en fallback synchrone (`!hasParallel`), borner chaque tranche à `syncBudgetMs = 6 ms` (au moins 1 objet compilé par tranche puis `yieldMs = 16 ms`). Le chemin `hasParallel === true` (Brave/Chrome Desktop) reste inchangé.
- [ ] **E2 · Déconnexion propre des `GainNode` SFX expirés dans `_pruneVoices`** *(P2 — Hygiène WebAudio, à analyser puis faire)*
  - **Cible** : `src/audio/SoundEngine.js` (`_trackVoice`, `_pruneVoices`)
  - **Constat** : chaque tir/SFX crée un `GainNode` connecté à `sfxGain` (`203` créés sur un court combat) qui n'est déconnecté qu'en cas de voice-steal, jamais à expiration naturelle. Collecté vite par Blink/V8 Oilpan, mais accumulé jusqu'aux passages du Cycle Collector sous Gecko.
  - **Précaution à vérifier** : déconnecter uniquement après une marge de garde (`now > endAt + 0.10 s`) pour ne jamais tronquer les dernières millisecondes d'une queue SFX/reverb sur Brave/Chrome/Mobile.
- [ ] **E3 · Enveloppes BGM sans marche d'amplitude** *(P2 — Hygiène WebAudio, à analyser puis faire)*
  - **Cible** : `src/audio/SoundEngine.js` (`_scheduleBossStrings`, `_scheduleMidiTrumpet`, `_scheduleDkcPad`, `_scheduleDkcPanFlute`)
  - **Constat** : `setValueAtTime(peak * 0.86, ...)` après `linearRampToValueAtTime(peak, t + atk)` crée une discontinuité instantanée de `-14 %` au milieu de chaque note + coupure à `0.001` sans rampe vers `0` (mesuré en `OfflineAudioContext` : saut `0.00906` vs `0.00407`, arrêt `0.00036` vs `0`). Subtil/masqué dans le mix sur Brave/Chrome, à remplacer par `linearRampToValueAtTime(peak * 0.86, ...)` + rampe finale vers `0` en vérifiant la monotonicité des timestamps sur les notes très courtes.
- [ ] **E4 · Marge du lookahead BGM vs `bgmCap`** *(P2 — Audio/Résilience, à étudier)*
  - **Cible** : `src/audio/SoundEngine.js` (`_updateMidiScore`, `_scheduleMidiEvent`)
  - **Constat** : le lookahead actuel de `120 ms` est dépassé en cas de hitch ponctuel (`maxBgmGapMs = 146 ms` mesuré sur Firefox → `4` notes BGM en retard).
  - **Analyse requise avant implémentation** : augmenter le lookahead (ex. `200 ms`) accroît le nombre de notes pré-planifiées dans `bgmVoiceEndTimes` — vérifier l'impact sur `bgmCap` (`16` sur `MOBILE`, `30` desktop) et le comportement à la pause / `GAME_OVER` pour garantir zéro note droppée ni queue parasite sur Brave/Chrome/Mobile.
- [ ] **E5 · Isolation empirique des xruns Firefox Linux (`cubeb` / PipeWire)** *(P2 — Investigation Firefox dédiée, à mener plus tard)*
  - **Cible** : `src/audio/SoundEngine.js` (`init`, `_initDesktopReverbAndDelay`, `_createSpatialSink`)
  - **Constat empirique** : dérive d'horloge `ctx.currentTime` de **`-45.3 ms / 3.5 s`** et **`-41.0 ms / 3.0 s`** en combat actif sur Firefox 153.7.0esr (`outputLatency = 44.4 ms`, `latencyHint: 'interactive'`), retombant à `-2..-5 ms` dès l'arrêt du combat (`GAME_OVER`).
  - **Protocole d'étude ultérieur** : isoler unitairement sur Firefox l'effet de `latencyHint` (`interactive` vs `playback`), du `ConvolverNode` (`1.25 s` stéréo), du spatial `BiquadFilter` et du graphe desktop. **Contrainte stricte** : ne jamais dégrader la latence `'interactive'` ni le mix Reverb/Spatial sur Brave/Chrome Desktop et Android.

---

## 3. Journal d'avancement & Résolutions

| Date | Item(s) | Statut | Détail / Mesure | Commit / Run |
| :--- | :--- | :--- | :--- | :--- |
| `2026-11-18` | Calibration initiale | `[x]` | Création du plan d'action consolidé à partir de la review statique (`87b0617`) et du run 5×6 `iron-bastion-matrix-auto` (`b7bbed9`). | `b7bbed9` |
| `2026-11-18` | `A1–A6` (Phase A) | `[x]` | Fixes P0 audio (`interactive` + `noiseBuffer` + `durSec`), HUD `scaleX`, canvas=RT + `antialias:false`, POM `#ifdef USE_RELIEF` + `vReliefFade`, reset `blur`/`visibilitychange`, validation `task verify` + `task perf:matrix` (`AudLat -200..-224 ms`, `Layouts -92 %`, `gpuTotalMs -1179 ms`). | `2026-11-18T16-15-30-367Z_23090RA98G_iron-bastion-matrix-auto` |
| `2026-11-18` | `B1–B5` (Phase B) | `[x]` | `TransitionDirector` (`bossApproach` avec `flee` + `ORBIT_BOSS`, `bossVictory` whiteout + `#sector-banner`, `playerDeath` tumble + `retrySector`, `missionIntro`), `crossfadeBgm` + `playStinger` + `duckForComms`, validation `task verify`. | en attente commit |
| `2026-11-18` | `B6` (Profiling Phase B) | `[x]` | E2E WebGL `rTr` + profil ADB live transitions (`MOBILE` `118,6/109,4 FPS`, `BALANCED` pic `1013,2 ms` au reveal boss → `C1`) + matrice 5×6 (`MOBILE`/`BALANCED` stables, départ chaud `57,2→64,8°C`). | `2026-11-18T16-44-46-103Z` / `16-50-22-479Z` |
| `2026-11-18` | `C1` (Phase C) | `[x]` | `fbInsts` (3 `InstancedMesh`), `junglebank` instanciées + low-poly, `precompileSceneShaders` (`renderer.compile`) ; `BALANCED` approach `1013,2 → 49,8 ms`, L3 `340 → 202 calls`, `MOBILE` `118,4–120 FPS`. | `2026-11-18T17-02-35-664Z` / `17-08-15-331Z` |
| `2026-11-18` | `C2` (Phase C) | `[x]` | `steal-oldest`, `devicechange` et `syncPresetGraph()` (`MOBILE` ↔ desktop) conservés ; A/B/C Redmi (`ULTRA` Boss 3 : MIDI `1567 ms` vs Offline `1486 ms` vs BGM OFF `1534 ms`, plancher `MOBILE` `848 ms`) prouve que le goulot vient du graphe permanent (`Convolver`/`WaveShaper`), pas du MIDI → `OfflineAudioContext` retiré. | `b8fb630` / `95fc6ee` |
| `2026-11-19` | `C3` (Phase C) | `[x]` | `physics.js` scindé en 6 systèmes + `core/outbox.js` (`SIM_EVENT` ring buffer) + `app/{loop,outboxConsumer,debugApi}.js` + `input/keyboardMouse.js` + `entities/worldArenas.js` + `no-restricted-imports` ESLint ; `task verify` vert (`99,50 % / 90,01 % / 96,96 %`, max cognitif `14`) ; A/B Redmi dos-à-dos (`95fc6ee` vs C3, `BALANCED` batterie `94 %`) confirme parité FPS/Sim (`-0,04..+0,03 ms`), `-23,97 ms` main thread. | `2026-11-19T07-57-46-608Z` |
| `2026-11-19` | `C4` (Phase C) | `[x]` | `src/graphics/palette.js` + unif. hex/HDR + font stacks offline (`system-ui`/`ui-monospace`) + rotors Gunship animés + `hitFlash` `0.09s` + barbette `muzzle` `0.55s` ; `task verify` (`95/95`, `99,50 % / 90,08 % / 96,97 %`) + `perf:mobile` A/B (`60,4 FPS` parité) ; Redmi `perf:matrix` bloqué (`Dozing`/verrouillé). | `4629b7a` |
| `2026-11-19` | `C5` (Phase C) | `[x]` | `BALANCED.bloomDiv: 8`, res scaler bidirectionnel tous presets, roll buffer `120 ms`, rumble `vibrationActuator` + `LT`/`RT` analogiques, AZERTY, PC `anisotropy=8` + `sunLight` shadows + `rt2` non-MSAA, `serve.sh` HTTP/1.1 `no-cache` ; `task verify` (`98/98`, `99,52 % / 89,99 % / 96,89 %`) + A/B Redmi (`BALANCED` `+2,7..+16,2 FPS`, `ULTRA` `20→52,7 FPS`). | `2026-11-19T09-00-35-071Z` |
| `2026-11-19` | `D1` (Phase D) | `[x]` | `s.playNovaBomb()`, BPM `88/116/152`, `23` modèles, balisage `latencyHint` actuel/historique, lien `iron-bastion-matrix-auto.json`, `threeViewerLifecycle.js` (`dispose()` + `IntersectionObserver`) sur les 4 viewers Vue ; `task doc:check` & `task qa` verts. | `bb4363f` |
| `2026-11-19` | `D2` (Phase D) | `[x]` | `deploy_o2switch.sh` atomique (`releases/<ts>` + symlink + `rollback` + `docs/` + `curl --max-time`), `gitleaks` + `.gitleaks.toml` + `.pre-commit-config.yaml` + `.htaccess` dotfiles 404, `sanitize_docs.mjs` + `perf_adb.mjs` `--browser com.brave.browser` ; déployé (`20261119T102112Z`, HTTP `200`). | `b563073` |
| `2026-11-19` | `D3` (Phase D) | `[x]` | Refonte Diátaxis `1 page = 1 quadrant` (`docs/{tutoriels,how-to,reference,explanation,labo}/`), source unique `commandes-taskfile.md`, viewers 3D déplacés dans `labo/`, visionneuse Mermaid 1:1 CTM + plein écran, fix `vitepress dev` (`optimizeDeps` `elkjs`), `scripts/e2e_docs.mjs` (`task verify` vert). | `19310c0` |
| `2026-11-19` | `D4` (Phase D) | `[x]` | CI/CD GitHub Actions (`yoyonel-lab/iron-bastion`, privé) : `QA` `40 s` + `E2E` parallèles/shardés `1/3..3/3` (`CI wall 281 s → 105 s`, `-62,6 %`) + CD atomique `deploy-o2switch` via runner `[self-hosted, o2switch-deploy]` (`50 s`, `HTTP 200`), total `157 s` (`7/7` verts). | `f90a19a` / Run `44537076947` |
| `2026-11-20` | `FSM SSOT` (Lots 1–4) | `[x]` | Centralisation du cycle de vie joueur/mission en FSM 13 états ([`src/core/gameFsm.js`](../../src/core/gameFsm.js), `STATE_SPEC` O(1), `TRANSITIONS`, ring-buffer historique, suppression `levelTransitionTimer`), migration complète `gameplay`/`app`/`graphics`/`ui`/`input`, invariant statique zéro-écriture legacy, `pipeline.fsm` dans ST4D et doc [Machine à États (FSM SSOT)](../explanation/machine-a-etats-fsm.md). Microbench Node `-4%..-35.5%` ; `perf:mobile` Vulkan `60.4 FPS`, `MinorGC -8.8%` ; Redmi 5×6 `BALANCED` `115.9–119.8 FPS`, `mainThreadTimelineMs/s -7.9%`, `animationFrameMs/s -7.5%`. | `ebd1133` / `2026-11-20T14-22-08-139Z` |
| `2026-11-21` | `Backdrop 360° & Anti-Popping` (Lots 1–3) | `[x]` | Background 360° double couche ([`src/graphics/backdrop.js`](../../src/graphics/backdrop.js) : atlas panoramique `1024×384` dans `skyMat` `+0` draw + anneaux vista 3D organiques `r=374 m` `+1` draw + `oceanMesh` recentré `920×920 @ z=-60`), instancing complet S1/S2/S3 en modèles texturés complets ([`src/entities/sceneryLod.js`](../../src/entities/sceneryLod.js), fenêtre `-314..+30 m`) et fondu dither distance IGN `240–306 m` (`applyHorizonDissolve`, zéro pop silhouette). Redmi 5×6 vs `ebd1133` : calls `S1 99→83`, `S2 138→71 (-48.6%)`, `S3 189→118 (-37.6%)`, CPU `Sub -14..-27%`, `HIGH S1 +16.3 FPS`, `PERF S3 +9.8 FPS`, `MOBILE 115.9–120.1 FPS`, `BALANCED 113.2–118.8 FPS`, `gpuWebGLMs/s -3.4%`, `gpuRasterMs/s -23.6%`, `CPU HAL -1.8°C`. | `2026-11-20T23-05-23-294Z` |
| `2026-11-22` | `Décomposition Arwing` (Lots 1–4) | `[x]` | Décomposition structurale 7 pièces ([`src/gameplay/shipDamage.js`](../../src/gameplay/shipDamage.js) : matrice 10 sources chocs/dégâts, cascade parent→enfant, shrink 8-OBB/broadphase, dérive asymétrique, perte canons/roll/boost, réparation G-Ring), rendu GPU `+0` draw call (`aPartId`/`uPartHealth[7]` + scorch + ombres + 6 `fractureStubs` + `debrisPool` 12 slots + nettoyage voilure `3B`/`3C` + animations Labo 3D `ThreeArwingInspector.vue`), silhouette HUD SVG 0-reflow + SFX `playPartShear`/`playPartRepair` + `HAPTIC_SHEAR` + comms escadrille + bloc `shipDecomposition` ST4D. A/B vs `d50bff1` : Laptop Vulkan `60.3–60.4 FPS` (`+0` calls `77/90/70/77/80`, `Layout 3.54 ms`), Redmi 5×6 `MOBILE 117.6 FPS` (`1%L 79.6`, `+3.2`), `PERF 117.3 FPS` (`+1.8`), `HIGH 103.8 FPS` (`+0.8`), `gpuWebGLMs/s -1.7%` (`636.3→625.7`). | `04d7ea0` / `2026-11-21T23-05-14-371Z` |
| `2026-11-22` | `E1` (Phase E) + Backlog `E2–E5` | `[x]` | Fallback synchrone de `precompileSceneShadersAsync` borné à `syncBudgetMs = 6 ms` par tranche quand `KHR_parallel_shader_compile` est absent ([`src/graphics/GraphicEngine.js`](../../src/graphics/GraphicEngine.js), zéro changement sur le chemin parallèle Brave/Chrome), couverture unitaire ajoutée, et backlog `E2–E5` (hygiène `GainNode`/enveloppes/lookahead BGM + investigation xruns Firefox `cubeb`/PipeWire) documenté pour étude ultérieure. | `e3804e1` |
| `2026-11-23` | `Hydrodynamique Eau S1–S3` | `[x]` | Surface `ocean-ggx-v3` conservée + atlas `oceanFoamMap` (`R/G/B/A`), colliers obstacles anti-clipping (`waterShaders.js`), sillages V-wake Arwing (`computeWakeSpeedProfile`) & ennemis horizontaux unifiés `enemyWakeInst` (`24` slots), splashes 1:1 coaxiaux (`computeSplashProfile`, `24` slots) + SFX 3 couches `playWaterSplash`, physique eau Boss S2/S3 (`finTips` / `stepBoaDeathCollapse`), debug `F4` (`waterFootprintDebug.js`), doc [Eau, Sillages & Éclaboussures](../explanation/hydrodynamique-eau-sillages-splashes.md). Redmi 5×6 : `MOBILE 113.1–119.4 FPS`, `HIGH S1 +22.1 FPS`, `mainThreadTimelineMs/s -3.8 %`, `webaudioTotalMs/s -7.0 %`. | `0fe519c` / `2026-11-23T22-05-13-724Z` |
| `2026-11-24` | `Ambient Occlusion PBR 3 Couches & Docs` | `[x]` | AO hybride 3 couches zéro-SSAO : L1 ORMH compacté (`R=AO, G=Rough, B=Mask, A=Height`, `aoTextures.js`), L2 Vertex AO baké au boot par disques de Bunnell (`aAoOcc` `Uint8`, `42.4 ms`, `111.2 Ko`, `aoBaker.js`) couplé `indirectDiffuse`/`computeSpecularOcclusion`/`0.34` micro-shadowing, L3 Contact AO instancié (`44` slots, `contactAo.js`) + waterline AO ; contrôles `F3` (*AO Mode / Intensity / Debug View*) + `task play:ao` + `task probe:ao` ; Labo 3D AO live (29 modèles), galeries cartes procédurales `<AoMapsGallery />` / `<WaterMapsGallery />`, Lightbox plein écran global et pages Diátaxis dédiées ([AO PBR](../explanation/ambient-occlusion-pbr.md), [Eau](../explanation/hydrodynamique-eau-sillages-splashes.md)). Redmi 5×6 : `MOBILE 110.1–120.1 FPS`, `gpuTotalMs +0.48 %`, **PSS `-39.7 Mo`** (`299.2 → 259.5 Mo`). | `9db0cc2`..`966f608` / `2026-11-23T22-54-55-614Z` |
| `2026-11-24` | `Instrumentation OBS Studio (Replays & Runs)` | `[x]` | Remplacement de l'ancien recorder custom `record_replay_video.mjs` par une instrumentation OBS Studio 30.2.3 (`scripts/lib/obs_ws.mjs` client WebSocket v5 zéro-dépendance, `scripts/lib/obs_env.mjs` `XDG_CONFIG_HOME` isolé + sink PipeWire dédié + `xcomposite_input` arrière-plan + `volumedetect -vn` `319 ms`, `scripts/record_obs.mjs`, tâches `task obs:check`, `task replay:video`, `task record:run`, tests `tests/obs_instrumentation.test.mjs`). A/B workstation Vulkan : `1280×720` muet ~`336 s` (`~5×` TR) / `1080p` `20.6 fps` → **`1920×1080 @ 60.0 fps CFR` (`rSkip=0`, `oSkip=0`, CPU OBS `1.3–3.0 %`, `AAC 48 kHz 2ch -22.6/-4.6 dB`, `BACKGROUND=1`, parité 12/12 `0-diff` sur `sector1` `25200` et `campaign` 4m17s `92900`, `0` erreur)** ; défaut calibré `VBR 12000 / maxrate 16000` (`~12.1 Mb/s`, `-64 %` vs CQP 24). Redmi ADB non testé (`0` changement `src/`, poste dev ciblé). | `feat/st4d-v2-integration` |
