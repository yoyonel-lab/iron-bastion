# ADR-0006 : DRS Zéro-Réallocation, Bloom Dual-Kawase 2-Mip Mobile & Télémétrie `1% Low` Honnête

- **Statut** : Accepté
- **Date** : 2026-11-29
- **Périmètre** : `src/graphics/kawaseBloom.js`, `src/graphics/postfx.js`, `src/graphics/GraphicEngine.js`, `src/core/settings.js`, `src/app/dynamicResScaler.js`, `src/ui/hud.js`, `src/app/profilerProvider.js`, `src/main.js`

---

## 1. Contexte & diagnostic empirique (`Redmi Note 13 Pro+ 5G`, Mali-G610 MC4)

En session live mobile (`HIGH`, Brave, `1102×419`), le HUD affichait un FPS moyen élevé (`~57–60 FPS`) alors que le ressenti joueur présentait des saccades périodiques régulières. L'instrumentation WebGL2/CDP a révélé **quatre causes racines distinctes** :

1. **Réallocation de RenderTargets en boucle par le Dynamic Resolution Scaler (`DRS`)** : toutes les `1.5 s`, `dynamicResScaler.js` appelait `settingsStore.patch({ resScale })`, déclenchant `resizeRenderer()` (réallocation des `13` RenderTargets `RGBA16F` + swapchain), `scene.traverse()` (`syncReliefDefines`) et `localStorage.setItem()` synchrone — générant des pics mesurés de **`67.9 ms`** et **`45.8 ms`** suivis d'une remontée `+5 %` `2.5 s` plus tard.
2. **Saturation de file de tuiles TBDR par `UnrealBloomPass` (`11` RTs / `13` passes)** : sur Mali-G610 en `HIGH`, les 12 changements de FBO consécutifs d'`UnrealBloomPass` provoquaient des décrochages `postfx.render()` de **`55–57 ms`** (`48` frames `> 25 ms` en `6 s`). Un repli sur `FastBloom` inline 4-taps (`±4 px`, `0` RT) a supprimé les décrochages (`59.9 FPS`, `1% Low 32.8`) mais produisait des **fantômes en croix 4 points** visibles autour des tirs lasers et des réacteurs.
3. **Piège `scissorTest = true` sur ARM Mali-G610 TBDR** : activer `hdrRenderTarget.scissorTest = true` lors d'un DRS sub-viewport empêche le *full-RT fast-clear / Transaction Elimination*, forçant des lectures DRAM tuile par tuile (*read-modify-write*) mesurées à **`65.2 ms` `maxSubMs`** (`33` frames `> 25 ms`). Conserver `scissorTest = false` (viewport-only) a chuté `maxSubMs` à **`8.3 ms` (`-87 %`)**.
4. **Sous-estimation du `1% Low` dans le HUD** : `hud.js` prenait `sorted[n - 1 - Math.floor(n * 0.02)]`, écartant les `2` pires frames d'une fenêtre de `120` frames et masquant les spikes `> 100 ms`.

En parallèle, la matrice complète `task perf:matrix` a révélé un **5ᵉ invariant matériel** sur `ULTRA` (`msaa = 4`) : avec MSAA actif, un DRS viewport-only laisse `glBlitFramebuffer` résoudre les 4× échantillons sur toute la surface ceiling (`1582×710`) + `UnrealBloomPass` à pleine taille (`791×355`), divisant les FPS par `2` (`46.5 → 26.0 FPS`) à `65 %` d'échelle.

---

## 2. Options évaluées

| Option | RTs PostFX (`↓`) | Passes Bloom (`↓`) | Qualité halo lasers | Stabilité Mali-G610 (`HIGH`) | Décision |
| :--- | :---: | :---: | :--- | :--- | :--- |
| **A. Conserver `UnrealBloomPass` + DRS realloc** | `13` | `13` | Doux (5 mips) | Faible (`1%L 10.4`, pics `163.7 ms`) | Rejeté |
| **B. `FastBloom` 4-taps inline sur `HIGH` mobile** | `2` | `0` | Dégradé (4 points X) | Excellente (`59.9 FPS`, `1%L 32.8`) | Conservé sur `MOBILE`/`BALANCED` uniquement |
| **C. Dual-Kawase 2-Mip ARM + DRS Hybride (`msaa=0` viewport / `msaa>0` resize) + `1% Low` vrai** | **`4`** (`2` bloom) | **`3`** (+0 composite) | **Doux multi-échelle (iso-Unreal)** | **Excellente (`59.3–82.0 FPS`, `0` frame `> 45 ms`)** | **Retenu** |

---

## 3. Décision retenue

### 3.1 Politique Bloom 3 niveaux (`resolveBloomMode` dans `src/core/settings.js`)
- **`'off'`** : `bloomStr <= 0.001` (`0` RT bloom alloué).
- **`'fast'`** : `bloomDiv >= 8` (`MOBILE`, `BALANCED`) — 4-taps inline dans `CinematicLensPass`, **`0` RT bloom alloué** (`2` RTs PostFX au total).
- **`'kawase'`** : pointeur tactile `(pointer: coarse)` et `preset !== 'ULTRA'` (`HIGH`, `PERFORMANCE` mobile) — **`KawaseBloomPass`** (`src/graphics/kawaseBloom.js`) :
  - **2 RTs `HalfFloatType`** (`depthBuffer: false, stencilBuffer: false, samples: 0`) : `kawase_mip1` (`1/4` res) et `kawase_mip2` (`1/8` res, `~285 Ko` cumulés en `HIGH`).
  - **3 passes** (`NoBlending` 100 % overwrite sur `down1` et `down2`, `AdditiveBlending` 8-taps tent ARM SIGGRAPH 2015 `up` de `mip2 → mip1` superposant halo large sur cœur serré).
  - **Composite fusionné `+0` passe** dans `CinematicLensShader` (`tBloom * uKawaseBloomStr` avant `applyAgXToneMap`), échantillonné à `sampleUv` (compatible déformation Barrel Roll & DRS zéro-realloc).
- **`'unreal'`** : Desktop (`HIGH`, `ULTRA`, `PERFORMANCE`) et Mobile `ULTRA` (`UnrealBloomPass` 11 RTs, alloué paresseusement et disposé dès sortie du mode `'unreal'`).

### 3.2 DRS hybride zéro-réallocation (`msaa === 0`) & hystérésis (`msaa > 0`)
- **`msaa === 0` (`MOBILE`, `PERFORMANCE`, `BALANCED`, `HIGH`)** : `onDynamicScale` contourne `settingsStore.patch`, `localStorage`, `scene.traverse` et `resizeRenderer`. `postfx.setDynamicScale(resScale)` met à jour `hdrRenderTarget.viewport` (en maintenant **`scissorTest = false`** pour le fast-clear TBDR Mali) et `uViewportUvScale` sur `CinematicLensPass` et `KawaseBloomPass` (`0` réallocation RT).
- **`msaa > 0` (`ULTRA`)** : `postfx.setDynamicScale(resScale)` redimensionne le RT de fond sous hystérésis élargie (`down < floor - 4` cooldown `2.0 s`, `up >= floor - 1 && low1 >= floor - 12` cooldown `4.0 s`) pour réduire réellement la bande passante `glBlitFramebuffer` 4× MSAA et `UnrealBloomPass` (`26.0 → 43.7–56.5 FPS`).

### 3.3 Pool de requêtes `sunProbe` & télémétrie honnête
- **`createSunOcclusionProbe`** (`src/graphics/postfx.js`) : pool réutilisable plafonné à `4` `WebGLQuery` + bascule permanente `mesh.visible` au lieu d'`add/remove` dans `scene` par frame.
- **Honest `1% Low` + `maxDtMs`** (`src/ui/hud.js`, `src/app/profilerProvider.js`) : moyenne exacte des `Math.max(1, Math.ceil(n * 0.01))` pires frames (sans exclure les pics), exposition de `max Xms` dans F2 et suffixe `(DRS/alloc)` quand le scaler réduit la résolution interne.

---

## 4. Résultats empiriques mesurés (`Redmi Note 13 Pro+ 5G`, Brave)

### 4.1 Probe ciblé 10 s live `HIGH` S1 Corridor (`1102×419`)

| Métrique | Dir. opt. | AVANT (`13` RTs Unreal + DRS realloc) | APRÈS (`4` RTs Dual-Kawase + DRS viewport) | Delta | Verdict |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Avg FPS** | `↑` | `57.1` | **`59.3`** | `+2.2 (+3.9 %)` | **Progression (+)** |
| **True 1% Low FPS** | `↑` | `10.4` | **`32.8`** | **`+22.4 (×3.15)`** | **Progression (+)** |
| **p95 / p99 dt (ms)** | `↓` | `20.5 / 44.1` | **`16.7 / 25.0`** | **`-18.5 % / -43.3 %`** | **Progression (+)** |
| **Max dt (ms)** | `↓` | `163.7` | **`41.6`** | **`-122.1 ms (-74.6 %)`** | **Progression (+)** |
| **Max `postfx.render()` (ms)** | `↓` | `57.2` | **`7.1`** | **`-50.1 ms (-87.6 %)`** | **Progression (+)** |
| **Jitter moyen (ms)** | `↓` | `4.54` | **`0.56`** | **`-87.7 %`** | **Progression (+)** |
| **Frames > 25 / > 45 ms** | `↓` | `14 / 5` | **`3 / 0`** | **`-78.6 % / -100 %`** | **Progression (+)** |
| **Réallocations RT DRS** | `↓` | `2` (`67.9 + 45.8 ms`) | **`0`** | **`-100 %`** | **Progression (+)** |

### 4.2 Matrice officielle `task perf:matrix` (`iron-bastion-matrix-auto`, 6 stages × 10 s)

*(AVANT `0dbbcc5` batterie `29.6 → 34.6°C` sans FXAA/Kawase vs APRÈS `2026-11-29T18-09-36-956Z` batterie `35.7 → 38.2°C` avec FXAA + SpecAA + Dual-Kawase.)*

| Preset | Dir. opt. | FPS avg (AVANT → APRÈS) | 1% Low (AVANT → APRÈS) | Jank > 33 / > 50 ms (AVANT → APRÈS) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`PERFORMANCE`** | `↑ / ↓` | `104.1 → 108.3` (`+4.0 %`) | `49.0 → 50.0` | `22/6 → 8/1` (`-64 % / -83 %`) | **Progression (+)** |
| **`BALANCED`** | `↑ / ↓` | `89.2 → 99.0` (`+11.0 %`) | `34.0 → 53.2` (`+56.4 %`) | `51/8 → 10/1` (`-80 % / -88 %`) | **Progression (+)** |
| **`HIGH`** | `↑ / ↓` | `78.8 → 79.9` (`82.0` froid) | `31.7 → 35.0` (`36.7` froid) | `48/10 → 30/6` (`26/2` froid) | **Progression (+)** |
| **`ULTRA`** | `↑ / ↓` | `46.5 → 43.7` *(vs `26.0` avant fix)* | `19.2 → 16.3` | `346/51 → 338/94` (`max 224.5 → 207.9 ms`) | **Régression (-) (thermique `+3.6°C`)** |

---

## 5. Invariants verrouillés en CI

- `tests/settings.test.mjs` : routage 3 niveaux `resolveBloomMode()` (`off`, `fast`, `kawase`, `unreal`, surcharge explicite).
- `tests/graphics.test.mjs` : `0` réallocation RT et `scissorTest === false` sur DRS `msaa = 0` (`Unreal` & `Kawase`), resize RT effectif sur DRS `msaa = 4`, cycle complet `KawaseBloomPass` (`4` RTs, `uKawaseBloomStr`, `dispose` propre vers `fast` `2` RTs).
- `tests/ui_audio.test.mjs` : `1% Low` honnête sur les pires frames et exposition `maxDtMs` / `(DRS/alloc)`.
- `task audit:vram` : `0` shader custom non-clé (`kawase-bloom-down1-v1`, `kawase-bloom-down2-v1`, `kawase-bloom-up-v1`, `bloom-highpass-drs-v1`), `0` doublon GLSL, `0` waste depth/stencil sur RTs 2D.
