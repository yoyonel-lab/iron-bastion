---
aside: false
pageClass: wide-benchmarks
---

# Benchmarks Mobiles & Historique (`Redmi Note 13 Pro+ 5G`)

Tableau de bord interactif des campagnes de profiling Android exécutées sur smartphone réel via ADB + Brave/Chrome CDP (scénario standardisé [iron-bastion-matrix-auto.json](../../benchmarks/scenarios/iron-bastion-matrix-auto.json)).

<PerfBenchmarkDashboard />

---

## Analyse Empirique : Presets, Goulots & Recommandations

Mesures réalisées sur **Xiaomi Redmi Note 13 Pro+ 5G (`23090RA98G`, Dimensity 7200-Ultra `MT6886`, Mali-G610 MC4, Android 16 API 36, Brave `Chrome/157.0.8103.79`)**.

### 1. Peut-on utiliser `BALANCED`, `HIGH` ou `ULTRA` sur smartphone ?

- **`MOBILE` (`588×264`, `155k px`) — Défaut recommandé** : `118.6–120.2 FPS` (`1% Low 60.2–119 FPS`) sur l'ensemble des 4 stages, même après montée thermique.
- **`PERFORMANCE` (`678×305`, `207k px`) — Alternative nette + audio réactif** : `115.3–120.1 FPS` (`1% Low 59.9–119 FPS`) à température modérée (`35→53.8°C`), avec `-220 ms` de latence audio (`'interactive'` vs `'playback'`). À surveiller à chaud (`61.7°C` : décrochage ponctuel observé à `48 FPS` / `1% Low 12` sur `4_boss2_goliath`).
- **`BALANCED` (`1017×457`, `465k px`) & `HIGH` (`1220×548`, `669k px`) — Déconseillés par défaut** : la moyenne sur Boss (`108–119 FPS` à tiède) masque un stutter net dès les couloirs (`69.4` / `63.3 FPS`, **`1% Low 24 FPS`**, pics `50–66.5 ms`) qui s'aggrave à chaud (`39.5–47.9 FPS`, **`1% Low 12–15 FPS`**, pics `100–191 ms`). *(Runs de 5 s/stage : tenue en session continue > 3 min non encore testée.)*
- **`ULTRA` (`1978×888` + `MSAA 4×`) — Injouable sur mobile** : `20.9–22.0 FPS` (`1% Low 8.6–9.3 FPS`, pics `116–133 ms`).

### 2. Origine des 5 goulots mesurés

1. **Explosion du pixel fillrate en framebuffer `RGBA16F`** ([src/graphics/postfx.js](../../src/graphics/postfx.js)) :
   - Le `WebGLRenderTarget` HDR est en `HalfFloatType` (8 octets/pixel). Par rapport à `MOBILE` (`1×`), `BALANCED` traite **`3.0×`** pixels, `HIGH` **`4.3×`**, et `ULTRA` **`11.3×` × `4× MSAA`**, saturant la bande passante LPDDR5 et les tuiles TBDR du Mali-G610 MC4.
2. **Relief / Parallax Mapping (`pomMode: 1`) dès `BALANCED` et `HIGH`** ([src/graphics/materials.js](../../src/graphics/materials.js)) :
   - En couloir (`1_sector1_corridor`, `3_sector2_canyon`), les plateformes et parois proches (`< 145 m`) couvrent une large part de l'écran et exécutent par pixel `dFdx/dFdy` + matrice cotangente + **6+1 itérations** sur `uReliefHeightMap`. En phase Boss (`2_boss1_iron_bastion`), ces décors sont cullés (`73–95` draw calls contre `118`), expliquant pourquoi `BALANCED`/`HIGH` chutent d'abord en couloir.
3. **Post-FX (`UnrealBloomPass` + `CinematicLensPass`)** ([src/graphics/postfx.js](../../src/graphics/postfx.js)) :
   - `bloomDiv` passe de `8` (`MOBILE`) à `4` (`PERFORMANCE..HIGH`, `4×` pixels sur 13 passes `RGBA16F`) puis `2` (`ULTRA`, `16×`).
   - Dès `ca > 0` ou `grain > 0` (`PERFORMANCE` à `ULTRA`), `CinematicLensPass` quitte le fast-path à 1 texture pour exécuter 3 lectures `texture2D` + double `hash12` par pixel.
4. **Re-layout DOM continu sur les couloirs (~`600` layouts / 5 s)** ([src/ui/hud.js](../../src/ui/hud.js)) :
   - En phase 1, `setStyle(elBossBar, 'width', ...)` met à jour `style.width` au fil de `phaseTimer` quasi à chaque frame (`602–604` layouts / 5 s contre `24` sur Boss 1). Utiliser `transform: scaleX(...)` supprimerait ce layout Blink.
5. **Thermique SoC, quantification VSync `120 Hz` & HyperOS Smart FPS** :
   - La montée thermique CPU/GPU HAL (`33.6→61.7°C` en campagne précédente) déclenche du DVFS qui fait glisser `HIGH` de `63–110 FPS` à `39.5–62.1 FPS`.
   - Sur Android non-rooté, `requestAnimationFrame` est calé sur le VSync SurfaceFlinger (`8.33 ms` à `120 Hz`) : tout dépassement saute aux paliers `16.7 / 25 / 33.3 / 50 ms` (`60 / 40 / 30 / 24 FPS`). De plus, HyperOS `is_smart_fps=1` redescend l'écran à `60 Hz` après quelques secondes sans contact tactile.

### 3. Diagnostic Latence Audio (`493–509 ms` en `MOBILE` vs `261–277 ms` en `PERFORMANCE..ULTRA` — `[état: historique pré-A1]`)

- **Routage Bluetooth A2DP actif (`bt_a2dp`)** : ajoute ~`256–272 ms` d'`outputLatency` sans fil (encodage + buffer casque).
- **`[état: cible historique]` `latencyHint: 'playback'` en preset `MOBILE`** ([src/audio/SoundEngine.js](../../src/audio/SoundEngine.js)) : ajoutait ~`185–210 ms` (`21.3 ms` `baseLatency` + `472–488 ms` `outputLatency`). **`[état: actuel]` (depuis A1/C2)** : `latencyHint: 'interactive'` appliqué sur tous presets (`261–277 ms` sur A2DP BT).

### 4. Pistes d'optimisation (historique pré-Phase A → appliquées)

- `[x]` Passer `MOBILE` à `latencyHint: 'interactive'` tout en gardant `convolver` désactivé et `bloomDiv: 8` / `pomMode: 0` (Phase A1).
- `[x]` Remplacer `elBossBar.style.width` par `transform: scaleX(...)` dans [src/ui/hud.js](../../src/ui/hud.js) pour éliminer les ~`120` layouts/s en couloir (Phase A2).
- `[x]` Tester un profil intermédiaire mobile (`BALANCED` avec `bloomDiv: 8`, `fpsFloor: 60` bidirectionnel — Phase C5).

---

## Stockage résilient & rejeu

1. **Source de vérité immuable** (`benchmarks/runs/<runId>/`) :
   - `profile.v1.json` (`schemaVersion: "1.0.0"`), `scenario.resolved.json`, `matrix_flat.csv`, `summary.md`.
   - `traces/*.trace.json.gz` (traces Chrome compressées gzip niveau 9, conservées hors Git, ouvrables dans Perfetto UI / `chrome://tracing` après décompression).
2. **Index analytique SQLite** (`benchmarks/benchmarks.sqlite`, hors Git) :
   - Reconstructible à tout moment depuis les fichiers JSON à plat :
     ```bash
     task perf:db:rebuild
     ```
3. **Lancer et archiver une nouvelle matrice 5 Presets × 4 Stages × 5s** :
   ```bash
   task serve:lan   # dans un terminal dédié
   task perf:matrix
   ```
4. **Consulter les moyennes historiques en SQL** :
   ```bash
   task perf:db:status
   ```
