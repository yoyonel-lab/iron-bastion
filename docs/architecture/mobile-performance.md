# Performance Mobile & Profiling Cible (Redmi Note 13 Pro+ 5G)

Cette page documente le simulateur de cible mobile (`task perf:mobile`), l'analyse empirique CPU / GPU / DOM / WebAudio réalisée sur workstation, les causes de la chute à ~35 FPS sur smartphone Android, et les réglages optimisés pour viser **60 FPS stables** en conservant le maximum de qualité visuelle.

> [!TIP]
> Voir aussi le tableau de bord interactif multi-presets (`MOBILE` → `ULTRA`) et les mesures ADB automatisées dans [Benchmarks Mobiles & Historique](./mobile-benchmarks.md).

## 1. Simulateur de Cible Mobile (`task perf:mobile`)

Le script [scripts/perf_mobile.mjs](../../scripts/perf_mobile.mjs) pilote Google Chrome via CDP (Chrome DevTools Protocol) avec rendu WebGL2 matériel (Vulkan ANGLE) et profilage par passe (`EXT_disjoint_timer_query_webgl2` + `Tracing.start`) :

```bash
task perf:mobile
# Options : CPU_RATE=4 SAMPLE_MS=2200 SWIFTSHADER=1 task perf:mobile
```

| Paramètre émulé | Valeur cible (`Redmi Note 13 Pro+ 5G`) | Mécanisme CDP |
| :--- | :--- | :--- |
| Modèle / UA | `23090RA98G` (Android 14 Chrome Mobile) | `Emulation.setUserAgentOverride` |
| Résolution logique / DPR | `904×407` paysage, `deviceScaleFactor: 3` | `Emulation.setDeviceMetricsOverride` |
| Entrées tactiles | Multi-touch (5 points), `(pointer: coarse)` | `Emulation.setTouchEmulationEnabled` |
| CPU Main Thread | Throttling `4×` (Dimensity 7200-Ultra vs i7-1355U) | `Emulation.setCPUThrottlingRate` |
| GPU (Workstation) | Intel Iris Xe (96 EUs, Vulkan) + timer queries WebGL2 | `--use-gl=angle --use-angle=vulkan` |

> [!NOTE]
> **Simulateur Workstation vs Mesures Réelles ADB (`task perf:adb`)** :
> - `task perf:mobile` (Workstation) mesure le **CPU Main Thread (`4×`)**, **DOM Layout/Paint**, **Draw Calls** et **GPU Intel Iris Xe** (~1800 GFLOPS, ~8× plus rapide que le Mali-G610 MC4).
> - `task perf:adb` mesure **en direct sur le vrai Redmi Note 13 Pro+ 5G** (`ANGLE ARM Mali-G610 MC4 OpenGL ES 3.2`) les vrais FPS, `Sim/Prep/Sub`, et la trace Chrome Android (`gpu:*`, `webaudio:*`, `devtools.timeline:*`). (`EXT_disjoint_timer_query_webgl2` est désactivé par le driver Android.)

---

## 1b. Mesures Réelles sur Redmi Note 13 Pro+ 5G (`task perf:adb`)

Comparaison empirique sur le smartphone (`23090RA98G`, `ANGLE Mali-G610 MC4`, `DPR 3`) :

| État / Scénario (Téléphone réel) | FPS (1% low) | Frame | Sim / Prep / Sub (ms) | Calls / Tris | Résolution interne |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Commit `e3b0dd3` (avant refonte `SoundEngine`) | **27.9** (12) | `35.88 ms` | — | `205` / — | `resScale 70`, `bloomDiv 4` |
| Avant fusion `OutputPass` + batching complet (`old_mobile_b4`) | **32.1** (15.1) | `31.15 ms` | `0.87 / 0.15 / 5.33` | `212 / 12k` | `694×264` (`bloomDiv 4`) |
| Intermédiaire (`new_mobile_b8` + batching Oil Rigs) | **41.8** (24) | `23.91 ms` | `0.82 / 0.12 / 3.98` | `169 / 12k` | `723×325` (`bloomDiv 8`) |
| **Après revue complète** `1_device_initial` (`resScale 65`, `bloomDiv 8`) | **80.1** (30) | **`12.49 ms`** | `0.50 / 0.21 / 3.68` | **`99 / 9k`** | `588×264` (`bloomDiv 8`) |
| **Après revue complète** `3_new_mobile_b8` (`resScale 80`, `bloomDiv 8`) | **60.6** (**59.5**) | **`16.50 ms`** | `0.80 / 0.18 / 4.83` | **`96 / 9k`** | `723×325` (`bloomDiv 8`) |
| **Après revue complète** `8_level2_mobile` (Red Canyon) | **60.1** (**59.9**) | **`16.63 ms`** | `0.65 / 0.13 / 4.64` | **`131 / 8k`** | `723×325` (`bloomDiv 8`) |
| **Après revue complète** `9_boss1_mobile` (Iron Bastion Boss) | **60.5** (**59.9**) | **`16.54 ms`** | `1.12 / 0.12 / 4.15` | **`79 / 9k`** | `723×325` (`bloomDiv 8`) |

**Impact mesuré des optimisations sur la trace Chrome Android (1,5 s)** :
- **Batching Oil Rigs** (`212 → 169` draw calls) : `GpuChannel::ExecuteDeferredRequest` réduit de **`770.75 ms → 561.31 ms` (-27 %)**, `CommandBuffer::Flush` **`494.07 → 389.92 ms` (-21 %)**, `SharedImageStub` **`261.60 → 159.91 ms` (-39 %)**.
- **Fast-path `CinematicLensPass`** (`ca: 0, grain: 0`, 1 lecture texture au lieu de 3) : surcoût du shader réduit de **`6.01 ms → 1.43 ms`** sur Mali-G610.
- **Note thermique** : après plusieurs runs consécutifs, le Dimensity 7200-Ultra throttle (`Sim` passe de `0.82 ms` à `3.54 ms`, `Sub` de `3.98 ms` à `7.22 ms`).

---

## 2. Où passe le temps par frame (Avant Optimisation)

```mermaid
flowchart LR
  Frame["Frame 60Hz (Budget 16.67 ms)"] --> CPU["CPU Main Thread (~8.9 ms @ 4x)"]
  Frame --> GPU["GPU (3.11-3.86 ms Iris Xe -> ~24-30 ms Mali-G610)"]
  Frame --> AUD["WebAudio Thread (17.4% coeur continu)"]

  CPU --> Sub["Three.js Submit: 5.7-6.6 ms (212-258 draw calls)"]
  CPU --> DOM["DOM Layout + Paint: ~1.9 ms (172 ms / 1.5s)"]
  CPU --> Sim["Physics + Interp: ~0.7-1.1 ms"]

  GPU --> Bloom["UnrealBloomPass: 1.89-2.20 ms (13 passes RGBA16F)"]
  GPU --> Scene["RenderPass 3D: 0.78-1.98 ms"]
  GPU --> Grade["OutputPass + Cinematic: 0.40-0.50 ms"]
```

### Mesures comparatives Avant / Après (Workstation Vulkan + CPU 4×)

| Scénario | Sim / Prep / Sub (CPU ms) | GPU Scene / Bloom / Grade (ms) | Total GPU (Iris Xe) | GPU projeté Mali-G610 (~7,8×) | Draw Calls / Tris | Résolution interne |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Avant** `1_mobile_auto` (`bloomDiv: 4`) | `0.81 / 0.12 / 6.00` | `0.78 / 2.20 / 0.44` | **3.42 ms** | ~26.7 ms (~37 FPS) | `212 / 12k` | `678×305` |
| **Avant** `3_mobile_clean` (`resScale: 85`) | `0.60 / 0.09 / 5.66` | `0.82 / 1.89 / 0.40` | **3.11 ms** | ~24.3 ms (~41 FPS) | `212 / 12k` | `768×346` |
| **Avant** `2_high_preset` (`dprCap: 1.35`) | `0.70 / 0.13 / 6.02` | `1.98 / 1.39 / 0.49` | **3.86 ms** | ~30.1 ms (~33 FPS) | `212 / 12k` | `1220×549` |
| **Après** `1_mobile_auto` (`bloomDiv: 8`) | `0.69 / 0.10 / 5.59` | `0.63 / 0.89 / 0.36` | **1.88 ms** | **~14.7 ms (60 FPS)** | `212 / 12k` | `633×285` |
| **Après** `3_mobile_clean` (`resScale: 80`) | `0.57 / 0.08 / 5.48` | `0.77 / 0.95 / 0.51` | **2.23 ms** | ~17.4 ms (~57 FPS) | `212 / 12k` | `723×326` |
| **Après** `7_mobile_level2` (Canyon) | `0.66 / 0.09 / 6.30` | `1.19 / 1.11 / 0.47` | **2.77 ms** | ~21.6 ms (~46 FPS) | `223 / 9k` | `723×326` |
| **Après** `8_mobile_boss1` (Iron Bastion) | `1.01 / 0.07 / 6.59` | `1.21 / 1.01 / 0.48` | **2.70 ms** | ~21.1 ms (~47 FPS) | `258 / 16k` | `723×326` |

### Répartition GPU par passe (Iris Xe, Phase 1 Mobile)

```mermaid
xychart-beta
  title "Coût GPU par passe sur Iris Xe (ms) — Avant vs Après"
  x-axis ["Scene (RenderPass)", "Bloom (UnrealBloomPass)", "Grade (Output+Cinematic)", "Total GPU"]
  y-axis "Temps GPU (ms)" 0 --> 3.8
  bar [0.78, 2.20, 0.44, 3.42]
  bar [0.63, 0.89, 0.36, 1.88]
```

### Trace Chrome Main Thread & DOM (Fenêtre 1,5 s, F2 fermé)

```mermaid
xychart-beta
  title "Événements DOM / Blink sur 1,5 s (ms) — Avant vs Après dirty-check HUD"
  x-axis ["Layout", "Paint", "PrePaint", "Layerize", "UpdateLayoutTree"]
  y-axis "Durée cumulée (ms)" 0 --> 80
  bar [75.97, 40.42, 31.33, 14.29, 10.13]
  bar [3.27, 2.29, 19.17, 0.0, 0.0]
```

---

## 3. Diagnostic des 4 Goulots Principaux

1. **GPU — `UnrealBloomPass` sur `HalfFloatType` (55–64 % du coût GPU)** :
   - [src/graphics/postfx.js](../../src/graphics/postfx.js) exécute 13 passes intermédiaires (`RGBA16F`) pour le bloom (5 mips × H/V blur + seuil + composite). Sur GPU mobile TBDR (Mali-G610), chaque changement de RenderTarget provoque un flush/load mémoire LPDDR5.
   - Passer `bloomDiv` de `4` à `8` divise par **4** le nombre de pixels traités dans la chaîne de bloom tout en conservant le halo HDR sur les lasers, réacteurs et torchères.
   - Désactiver `bloomPass.enabled` quand `bloomStr <= 0.001` évite d'exécuter les 13 passes à vide.

2. **CPU Main Thread — Soumission WebGL (`5,5–6,6 ms/frame` @ 4× CPU)** :
   - La scène ne contient que `9k–16k` triangles mais génère **`212–258` draw calls/frame** (~40–62 triangles par draw call). La physique (`Sim = 0.57–1.01 ms`) et l'interpolation (`Prep = 0.07–0.12 ms`) sont négligeables à côté de la soumission Three.js (`Sub`).
   - Piste future si besoin sur Boss / Canyon : fusionner (`mergeGeometries`) ou instancier (`InstancedMesh`) les sous-parties statiques des plateformes pétrolières et falaises.

3. **DOM Layout / Paint chaque frame (`172 ms` → `24,7 ms` sur 1,5 s, soit `-85,6 %`)** :
   - [src/ui/hud.js](../../src/ui/hud.js) réécrivait `style.width`, `style.background` et `textContent` à chaque `requestAnimationFrame`. Le dirty-check ajouté réduit `Layout` de `75,97 ms` à `3,27 ms` et `Paint` de `40,42 ms` à `2,29 ms`.

4. **WebAudio DSP continu (`17,4 %` d'un cœur audio)** :
   - [src/audio/SoundEngine.js](../../src/audio/SoundEngine.js) gardait le `ConvolverNode` (convolution stéréo temps réel) et le graphe moteur actifs en permanence, avec `latencyHint: 'interactive'`.

---

## 4. Réglages `MOBILE` optimisés (Qualité maximale @ 60 FPS)

Implémentés dans [src/core/settings.js](../../src/core/settings.js) (`PRESETS.MOBILE`) et appliqués automatiquement sur appareil tactile (`isCoarsePointer`) :

| Paramètre | Avant | Optimisé (`MOBILE`) | Impact visuel & perf |
| :--- | :--- | :--- | :--- |
| `resScale` | `85` | **`80`** (`fpsFloor: 60` actif jusqu'à `65`) | Netteté préservée, -11 % pixels scène |
| `dprCap` / `msaa` | `'1.0'` / `0` | **`'1.0'` / `0`** + `antialias: false` backbuffer | Évite le buffer 3× DPR (`2712×1220`) et le MSAA backbuffer |
| `pomMode` | `0` | **`0`** | Désactive le raymarch parallax 6+1 steps (normals/roughness PBR conservés) |
| `bloomDiv` / `bloomStr` | `4` / `0.16` | **`8`** / **`0.16`** | Halo HDR conservé, **-50 % à -60 % coût GPU Bloom** |
| `grain` / `ca` / `ibl` | `0.02` / `0.0006` / `0.45` | **`0.02` / `0.0005` / `0.45`** | Grain 35mm, split-toning, AgX et reflets IBL conservés |
| `sfxReverbMix` | `0.22` | **`0`** (`ConvolverNode` déconnecté) | Slapback delay conservé, supprime la convolution stéréo |
| `audioMaxVoices` | `32` | **`16`** (`[état: actuel]` `latencyHint: 'interactive'` depuis A1 ; `[état: cible historique]` `'playback'`) | Réduit les réveils audio Android sans pénalité de latence (`-210 ms`) |
| `muted` | Gain à `0` | **`ctx.suspend()`** | `0 %` CPU audio quand coupé |
