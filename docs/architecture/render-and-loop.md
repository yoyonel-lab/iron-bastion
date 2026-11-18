# Boucle de Jeu & Pipeline Graphique WebGL2

Cette page documente l'architecture de la boucle de simulation découplée (`src/core/loop.js`), la cinématique ressort analytique (`src/core/math.js`), le pipeline HDR post-FX fusionné (`src/graphics/postfx.js`), le Relief Mapping cotangent `6+1` (`src/graphics/materials.js`), et la transition dynamique des biomes (`src/graphics/environment.js`).

---

## 1. Laboratoire 3D Live : Biomes, Ciel Rayleigh/Mie & Océan GGX

Testez en direct le shader atmosphérique (`skyMat`), l'océan spéculaire GGX à double carte normale contrarotative (`oceanMat` avec reflets ciel bleu et canopée verte en Amazonie), l'éclairage IBL pré-calculé (`PMREMGenerator`) et le fondu de biome entre **Sector 01 (Océan Céruléen)**, **Sector 02 (Red Canyon)** et **Sector 03 (Guyane Amazonie)** :

<ThreeBiomeViewer :height="400" />

---

## 2. Boucle Découplée (`FIXED_DT = 1/60`) & Interpolation Haute Fréquence

```mermaid
flowchart LR
  RAF["requestAnimationFrame(animate)<br/>Uncapped (60 / 120 / 144 / 240Hz+)"] --> DT["realDt = (now - last) / 1000<br/>Ring-Buffer Float64Array(120)"]
  DT --> INP["pollInputs(dt)<br/>Gamepad + Photo Orbit"]
  INP --> ACC{"!simPaused &<br/>accumulator >= 1/60"}
  ACC -- "Oui (boucle while)" --> STEP["savePrevState()<br/>stepPhysics(1/60)<br/>accumulator -= 1/60"]
  STEP --> ACC
  ACC -- "Non" --> ALPHA["alpha = accumulator / FIXED_DT"]
  ALPHA --> PREP["applyInterpolatedTransforms(alpha)<br/>lerpVectors + slerpQuaternions + InstancedMesh"]
  PREP --> REND["postfx.render()<br/>pollGpuQueries()"]
  REND --> HUD["hud.updateHud(now)<br/>Dirty-check DOM (200ms telemetry)"]
```

- **Zéro bridage du taux de rafraîchissement** : `requestAnimationFrame` tourne à la fréquence native de l'écran (`60Hz` à `240Hz+`).
- **Déterminisme physique `60Hz`** : collisions, ressorts caméra, tirs, IA et vagues d'ennemis avancent par pas constants `FIXED_DT = 1/60 s`.
- **Interpolation sans allocation (`src/gameplay/interpolation.js`)** : avant le rendu, chaque entité interpole sa pose visuelle entre `prevPos`/`currPos` (`lerpVectors`) et `prevQuat`/`currQuat` (`slerpQuaternions`) selon `alpha = accumulator / FIXED_DT`.

---

## 3. Cinématique de Vol & Ressorts Critiquement Amortis (`zeta = 1.0`)

Implémentés dans `stepCriticallyDampedSpring(val, vel, target, omega, dt)` ([src/core/math.js](../../src/core/math.js)) :
- **Forme analytique exacte** (`expTerm = Math.exp(-omega * dt)`) : convergence rapide **sans aucun dépassement ni rebond** (`zeta = 1.0`).
- **Cadrage fractionnaire du corridor** (`src/gameplay/physics.js`) :
  - La caméra ne suit qu'une fraction du déplacement du vaisseau (`0.56 X`, `0.68 Y` à `omega = 7.0`) et vise un point d'ancrage lointain (`Z = -52`, `omega = 8.5`), gardant l'horizon stable.
  - Roulis sympathique borné à `<= 2.5°` (`0.044 rad`, `omega = 6.0`) et traumatisme d'explosion basse fréquence par bruit de Perlin 1D (`perlin1D`).
  - Focale dynamique pilotée par ressort (`20mm` croisière, `16mm` Turbo Boost, `25mm` Aérofrein à `omega = 5.5`).
- **Hiérarchie Arwing à 3 étages (`src/entities/ArwingRig.js`)** :
  1. `shipRoot` : translation monde + coussin de décélération cubique aux bords du corridor + **réticules 3D découplés** (`Z = -30` et `Z = -65`, insensibles au tonneau).
  2. `attitudePivot` : assiette, lacet, inclinaison en virage (`bank`) et oscillation de respiration à `0.55 Hz`.
  3. `rollSpinPivot` : rotation isolée `360°` du Barrel Roll (`0.42 s`, `easeInOutCubic`) + ruban déflecteur hexagonal cyan.

---

## 4. Pipeline Post-Processing HDR Fusionné (`src/graphics/postfx.js`)

```mermaid
flowchart LR
  SCENE["1. RenderPass<br/>Scène 3D -> hdrRenderTarget (RGBA16F)"] --> SPLIT{"bloomDiv < 8<br/>(Desktop) ?"}
  SPLIT -- "Oui (ULTRA/HIGH/BAL/PERF)" --> BLOOM["2. UnrealBloomPass<br/>Seuil HDR 1.08 (5 mips H/V)<br/>Additif in-place sur rt1"]
  SPLIT -- "Non (MOBILE bloomDiv=8)" --> LENS["3. CinematicLensPass (Fused)<br/>CA + FastBloom HDR 4-taps (>1.05)<br/>+ AgXToneMapping + sRGBTransferOETF<br/>+ Split-Tone + S-Curve + Vignette + Grain 35mm"]
  BLOOM --> LENS
  LENS --> SCREEN["Default Framebuffer (Screen)"]
```

### Optimisations clés du pipeline graphique
1. **Suppression d'`OutputPass` par fusion dans `CinematicLensPass`** :
   `applyAgXToneMap` et `sRGBTransferOETF` sont exécutés directement dans `CinematicLensShader`. Cela élimine **un blit plein écran `RGBA16F` intermédiaire** à chaque frame (gain majeur de bande passante mémoire sur GPU mobile TBDR `Mali-G610 MC4`) et permet au filtre `uFastBloom` mobile d'opérer sur les vraies valeurs HDR linéaires (`> 1.05`) en 4 lectures bilinéaires au lieu de 8.
2. **Gestion stricte des ressources FBO (`disposeComposerPasses`)** :
   Lors d'un changement de preset ou d'échantillonnage MSAA, tous les `WebGLRenderTarget` internes d'`UnrealBloomPass` (11 FBOs `HalfFloatType`) et leurs `ShaderMaterial` sont explicitement libérés, et le double `setSize` initial est court-circuité.
3. **Filtrage bilinéaire + Mipmaps sur les cartes procédurales (`src/graphics/textures.js`)** :
   Les `DataTexture` Sobel (`armorNormalMap`, `rockNormalMap`, `oceanNormalMap`) activent `LinearMipmapLinearFilter` + `generateMipmaps = true`, supprimant le scintillement de l'océan à l'horizon, tandis que les cartes de hauteur (`heightMap`) utilisent `LinearFilter` pour lisser l'intersection sécante du Relief Mapping.
4. **Relief Mapping Cotangent `6+1` optimisé (`src/graphics/materials.js`)** :
   Le repère tangent écran (`buildCotangentFrame` par dérivées `dFdx`/`dFdy`) est calculé **une seule fois par fragment** sur les UV non déformés (`reliefBaseUv`) et partagé entre le raymarching `traceReliefUv` (6 pas linéaires + 1 raffinement sécant avec `prevH` en registre, fondu `55m–145m`) et la perturbation normale.
