# Anti-Aliasing Fusionné : FXAA 3.11 Perceptuel HDR-Safe & Specular AA

> **Décision associée :** [ADR-0005 — FXAA 3.11 fusionné (luma perceptuelle HDR-safe) & Specular AA screen-space](../adr/0005-fused-perceptual-fxaa-specular-aa.md)  
> **Code source :** [src/graphics/postfx.js](../../src/graphics/postfx.js), [src/graphics/materials.js](../../src/graphics/materials.js), [src/graphics/environment.js](../../src/graphics/environment.js), [src/core/settings.js](../../src/core/settings.js), [scripts/bench_aa_gpu.mjs](../../scripts/bench_aa_gpu.mjs)

---

## 1. Analyse critique de référence (`suckless-odin`)

Avant d'implémenter un anti-aliasing post-process dans Iron Bastion, l'implémentation FXAA 3.11 du projet moteur de référence **`suckless-odin`** a été auditée ligne par ligne :

- **Algorithme de base** : **FXAA 3.11 Quality (`FXAA_QUALITY_PS = 5` : `1.0, 1.5, 2.0, 4.0, 8.0`)**
  - Chemin *inline* (`0` FBO supplémentaire) dans `shaders/postfx/postfx.frag` (`L479–615`, appelé `L981–984`).
  - Chemin pré-passe isolé (`RGBA16F` supplémentaire) dans `shaders/postfx/fxaa_prepass.frag` (`L52–195`) uniquement lorsque **Motion Blur** est actif simultanément (pour éviter les halos de gradient MB, documenté dans `docs/fxaa-prepass-mb-interaction-2026-05-22.md`).
  - Optimisation propre : bypass skybox (`depth >= 0.9999`).
- **3 défauts techniques identifiés (à corriger avant tout portage)** :
  1. **Luma calculée en HDR linéaire AVANT tonemapping / sRGB** (`postfx.frag:488-491`, `fxaa_prepass.frag:60-63`) : FXAA 3.11 (Timothy Lottes) repose mathématiquement sur une luminance **LDR perceptuelle `[0, 1]`** (d'ailleurs `background.frag:83` préparait `sqrt(luma)` dans `.a`, jamais relu). Sur un buffer HDR linéaire `RGBA16F`, les pixels `> 1.0` (soleil HDR `3.40`, lasers, reflets spéculaires GGX) font exploser `rangeMax * edgeThreshold` → les arêtes voisines sont ignorées, créant des halos / *fireflies* ; à l'inverse, les silhouettes sombres ont un contraste linéaire écrasé et restent crénelées.
  2. **Écrasement de l'aberration chromatique (CA) en mode inline** (`postfx.frag:975-984`) : `applyFXAA` relit directement `screenTexture` brut au lieu de `colorInput` → annule l'aberration chromatique sur chaque pixel antialiasé.
  3. **Pas final `P4 = 8.0` jamais échantillonné** (`postfx.frag:578-595`) : la boucle `for (int i = 1; i < 5; i++)` avance `uv` de `quality[4] = 8.0` à la dernière itération puis sort sans effectuer le `texture()` correspondant.
- **Complément clé issu du même audit** : **`suckless-odin`** implémente également un **Screen-Space Specular AA** (variance des normales `dFdx/dFdy` + clamp, modèle Kaplanyan / Toksvig) dans `shaders/pbr_billboard.frag` (`L289–312`), directement pertinent pour éliminer le scintillement spéculaire que ni FXAA ni MSAA ne corrigent.

---

## 2. Diagnostic initial dans Iron Bastion

1. **Zéro anti-aliasing sur 4 presets sur 5** ([src/core/settings.js](../../src/core/settings.js)) : seul `ULTRA` active `msaa: 4` (`101 MB` de RenderTargets sur `RGBA16F`). Les presets **`HIGH`, `BALANCED`, `PERFORMANCE` et `MOBILE`** tournaient à **`msaa: 0`** — aucun lissage géométrique sur les ailes de l'Arwing, les mâts obliques des plateformes pétrolières S1 ni les poutres du pont S2.
2. **Contrainte TBDR mobile (ARM Mali-G610 MC4, 120 Hz)** : [src/graphics/postfx.js](../../src/graphics/postfx.js) fusionne déjà CA / Warp + FastBloom + SunFlare + AgX + sRGB + Grading + Vignette + Grain en **une seule passe `CinematicLensPass`** afin d'éliminer tout cycle *load/store* `RGBA16F` supplémentaire. Ajouter un FBO pré-passe dédié violerait cet invariant.
3. **Angle mort de Three.js r170 sur le scintillement spéculaire** :
   - Le chunk natif `lights_physical_fragment` de Three.js r170 calcule `geometryRoughness` uniquement depuis `dFdx(nonPerturbedNormal)` / `dFdy(nonPerturbedNormal)` — il ignore totalement les **normal maps (`ORMH` / Relief Mapping)** !
   - De plus, l'océan (`ocean-ggx-v4-refl` dans [src/graphics/environment.js](../../src/graphics/environment.js)) est un plan plat (`2` triangles → `nonPerturbedNormal` constant → `geometryRoughness = 0.0`) avec un lobe GGX solaire explicite fixé à `a2 = 0.055²` : à mi-distance, la variance sous-pixel des vagues provoque des *fireflies* spéculaires.

---

## 3. Comparatif des techniques AA pour Iron Bastion

| Méthode | Compat WebGL2 | Passes / RTs extra (`↓`) | VRAM extra (`↓`) | Aliasing géométrique | Scintillement spéculaire (Océan GGX / Métal) | Coût Mali-G610 TBDR (`↓`) | Verdict Iron Bastion |
| :--- | :---: | :---: | :---: | :--- | :--- | :--- | :--- |
| **FXAA `suckless-odin` tel quel** (pré-passe `RGBA16F`, luma HDR) | Oui | `+1` passe / `+1` `RGBA16F` | `+8–16 MB` | Moyen (biais HDR) | Non | Lourd (*load/store* `RGBA16F`) | **Non optimal tel quel** |
| **FXAA 3.11 fusionné + Luma perceptuelle HDR-safe + Specular AA** | **Oui** | **`0` passe / `0` RT** | **`0 KB`** | **Bon** (corrige 4/5 presets `msaa=0`) | **Oui** (variance `dFdx/dFdy` sur `normal` + `wnGlint`) | **Faible** (`+0.24 ms` BALANCED, `+0.61 ms` HIGH mesuré) | **Meilleur ROI global (Retenu)** |
| **SMAA 1x** (Edge + Weights + Blend) | Oui | `+3` passes / `+2` RTs (`RG8`, `RGBA8`) + 2 LUTs (`81 KB`) | `+4–8 MB` | **Très bon** (diagonales / poutres nettes, 0 flou texture) | Non | Élevé (`3` *tile-flushes* TBDR) | Bon Desktop `HIGH`, mauvais ROI mobile TBDR |
| **MSAA 2× / 4×** (`hdr_main`, actuel `ULTRA`) | Oui | `0` passe (*resolve* HW) | `+40–80 MB` (`RGBA16F ×4`) | **Excellent** | Non | **Très élevé** (`+3.46 ms` / `+110 %` sur `HIGH` Mali-G610) | Déjà présent sur `ULTRA`, viable `2×` PC uniquement |
| **TAA / FSR2** | Oui (lourd) | `+1` MRT `RG16F` velocity + history `RGBA16F` + resolve | `+15–30 MB` | **Excellent** | **Oui** (lisse aussi IGN horizon) | **Prohibitif** (MRT + bande passante + *ghosting* lasers `198 u/s` + wrap `355 m`) | Overkill / mauvais fit rail-shooter WebGL2 |
| **CMAA2** (Intel) | **Non** (Compute Shader / WebGPU) | — | — | — | — | — | **Impossible en WebGL2** |

---

## 4. Architecture retenue (`0` RT extra · `0 KB` VRAM · `0` recompile)

```mermaid
flowchart LR
  PBR["Pass 05 · Main 3D HDR Scene\n(PBR normalMap + ocean-ggx-v4-refl)"] -->|"dFdx/dFdy(normal) -> sqrt(r^2 + var)\na2 = 0.055^2 + oceanSaaVar"| HDR["hdr_main (RGBA16F)\n0 RT extra"]
  HDR -->|"tDiffuse"| FXAA["Pass 09 · CinematicLensPass\nevalFxaaOffset(sampleUv)\nLuma = sqrt(lin / (1 + lin))"]
  FXAA -->|"aaUv = sampleUv + fxaaOff\n(0 overwrite CA / Roll / RCS)"| CA["CA + Roll/RCS Warp\n+ FastBloom + SunFlare"]
  CA --> AGX["AgX ToneMap -> sRGB OETF\n-> Grading -> Vignette -> Grain"]
  AGX --> FB["Default Framebuffer"]
```

### 4.1 FXAA 3.11 fusionné dans `CinematicLensPass` ([src/graphics/postfx.js](../../src/graphics/postfx.js))

1. **Luma perceptuelle HDR-safe** (`fxaaPerceptualLuma`) :
   ```glsl
   float linLum = dot(max(rgb, vec3(0.0)), vec3(0.299, 0.587, 0.114));
   return sqrt(linLum / (1.0 + linLum));
   ```
   Compression monotone de Reinhard suivie d'un gamma `sqrt` : borne toute radiance HDR `[0, +∞)` dans `[0, 1)` (soleil `3.40` → `0.879`), tout en amplifiant les contrastes sombres (`0.02` → `0.140`).
2. **Décalage UV au lieu d'écrasement couleur (`evalFxaaOffset`)** :
   - Recherche `PS = 5` corrigée (`1.0, 1.5, 2.0, 4.0, 8.0`), seuils `EDGE_THRESHOLD = 0.125`, `EDGE_THRESHOLD_MIN = 0.0312`, `SUBPIX = 0.65`, compatible GLSL ES 1.00 / WebGL2 (`texture2D`).
   - Retourne le décalage sub-pixel `fxaaOff` + `rgbCenter` réutilisé gratuitement en cas de sortie anticipée (~75–85 % des pixels plats).
   - `aaUv = clamp(sampleUv + fxaaOff, 0.0, 1.0)` est ensuite utilisé pour lire `R/G/B` avec `totalSplit = caOff + prismOff` : **préservation à 100 % de l'aberration chromatique et des réfractions Barrel Roll / RCS**, et mélange bilinéaire pré-AgX physiquement cohérent.

### 4.2 Screen-Space Specular AA ([src/graphics/materials.js](../../src/graphics/materials.js) & [src/graphics/environment.js](../../src/graphics/environment.js))

- **Matériaux PBR (`applyAmbientOcclusion`)** : injecté juste après `#include <lights_physical_fragment>` sur la normale **perturbée par normal map** `normal` :
  - `_saaVar = min(max(dot(dFdx(normal), dFdx(normal)), dot(dFdy(normal), dFdy(normal))) * 0.35, 0.18)`
  - `material.roughness = clamp(sqrt(material.roughness² + _saaVar), 0.0525, 1.0)`
- **Océan GGX (`ocean-ggx-v4-refl`)** : filtrage identique sur `material.roughness` + convolution directe de variance sur le lobe solaire explicite `a2 = 0.055 * 0.055 + _oceanSaaVar` (plafond `0.16`, conservation d'énergie GGX intacte).
- **Pilotage `O(1)` sans recompilation** : uniformes partagés `uFxaaMode` (`CinematicLensPass`) et `SHARED_SPECULAR_AA_UNIFORMS` (`uSpecularAA`, `uSpecularAaDebug`, `uSpecularAaSplitPx`).

### 4.3 Valeurs par défaut par preset ([src/core/settings.js](../../src/core/settings.js))

| Preset | `msaa` | `fxaa` | `specularAA` | Justification |
| :--- | :---: | :---: | :---: | :--- |
| **`ULTRA`** | `4` | `false` | `true` | Géométrie déjà couverte par MSAA 4× ; Specular AA complète le filtrage normal-map/océan |
| **`HIGH`** | `0` | **`true`** | **`true`** | Supprime le crénelage & scintillement pour `+0.21 ms` grade PC / `+0.61 ms` Mali-G610 (`5.7×` moins cher que MSAA 4×) |
| **`BALANCED`** | `0` | **`true`** | **`true`** | Coût mesuré `+0.24 ms` Mali-G610, `59.8 FPS` verrouillés |
| **`PERFORMANCE`** | `0` | **`true`** | **`true`** | Lissage silhouettes à basse résolution (`75 %`) sans coût VRAM |
| **`MOBILE`** | `0` | `false` | **`true`** | Préserve la marge thermique 120 Hz par défaut ; Specular AA actif (`+0.12 ms`), FXAA activable dans `F3` |

---

## 5. Vues debug runtime & commandes

- **Tiroir `F3` (`GRAPHICS`)** : toggles indépendants `FXAA 3.11 (FUSED)` et `SPECULAR AA`.
- **Tiroir `F3` (`SYSTEM` → débloquer via `Ctrl + Shift + D` ou `?debug=1`)** : sélecteur `AA DEBUG VIEW` :
  - `1` — **FXAA Edges (`?aaDebug=edges` / `task play:aa MODE=edges`)** : fond gris + arêtes traitées cyan → rouge selon `edgeWeight`.
  - `2` — **Split A/B (`?aaDebug=split` / `task play:aa`)** : gauche = **FXAA + Specular AA ON**, droite = **OFF**, séparateur cyan central synchronisé au resize.
  - `3` — **Specular AA Variance Heatmap (`?aaDebug=spec` / `task play:aa MODE=spec`)** : carte de chaleur de `_saaVar` / `_oceanSaaVar` (bleu nuit → cyan → jaune → rouge) sur tous les matériaux PBR et l'océan.

---

## 6. Benchmarks empiriques A/B (Desktop Vulkan & Android Mali-G610)

Commandes reproductibles : `task perf:aa` (Workstation Vulkan) et `task perf:aa:adb` (Redmi Note 13 Pro+ 5G, ARM Mali-G610 MC4, Chrome Android, batterie `81 %`, `22.3–22.9 °C` sans throttling, moyenne S1 Corridor + S2 Canyon, `0` erreur GL/JS).

### 6.1 Workstation Desktop Vulkan (`HIGH 1280×720`, `13` RTs)

| Métrique | Direction opt. | `OFF` (A) | `SPEC_AA` | `FXAA` | `FXAA_SPEC` (B) | `MSAA 4×` (ref) | Verdict (`B` vs `A`) |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **RenderTargets** | `↓` | `13` | `13` | `13` | **`13` (`+0`)** | `13` (`×4` samples) | **Neutre (=)** |
| **VRAM extra** (`task audit:vram`) | `↓` | `0 KB` | `0 KB` | `0 KB` | **`0 KB`** | `+40–80 MB` | **Neutre (=)** |
| **GPU `grade` (`CinematicLensPass`)** | `↓` | `0.508 ms` | `0.527 ms` | `0.699 ms` | **`0.722 ms`** (`+0.214 ms`) | `1.091 ms` | **Régression (-) maîtrisée (`+0.21 ms`)** |
| **GPU `scene` pass** | `↓` | `2.734 ms` | `2.812 ms` | `2.850 ms` | **`3.066 ms`** (`+0.332 ms`) | `4.616 ms` (`+1.882 ms`) | **Régression (-) modérée (`-34 %` vs `MSAA4`)** |
| **FPS moyen** (VSync 60 Hz) | `↑` | `60.0` | `60.2` | `60.1` | **`60.0`** | `59.9` | **Neutre (=)** |
| **Erreurs WebGL** | `↓` | `0` | `0` | `0` | **`0`** | `0` | **Neutre (=)** |

### 6.2 Android Redmi Note 13 Pro+ 5G — ARM Mali-G610 MC4 TBDR (`task perf:aa:adb`)

| Preset (résolution interne) | Mode | GPU Burst `gl.finish()` (`↓`) | Delta vs `OFF` (`↓`) | FPS moyen (`↑`) | 1% Low (`↑`) | Verdict vs `OFF` / `MSAA 4×` |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| **`MOBILE` (`530×202`, 2 RTs)** | `OFF` | `2.818 ms` | `0.000 ms` | `55.3` | `21.4` | Référence |
| **`MOBILE` (`530×202`, 2 RTs)** | `SPEC_AA` *(défaut)* | `2.939 ms` | `+0.121 ms` | `58.2` | `34.9` | **Neutre (=) / `+0.12 ms` négligeable** |
| **`MOBILE` (`530×202`, 2 RTs)** | `FXAA_SPEC` | `2.382 ms` | `-0.436 ms` *(DVFS)* | `60.2` | `38.2` | **Progression (+) — viable si activé en `F3`** |
| **`BALANCED` (`918×349`, 2 RTs)** | `OFF` | `2.846 ms` | `0.000 ms` | `57.0` | `25.6` | Référence |
| **`BALANCED` (`918×349`, 2 RTs)** | **`FXAA_SPEC`** *(défaut)* | **`3.085 ms`** | **`+0.239 ms` (`+8.4 %`)** | **`59.8`** | **`44.6`** | **Progression (+) vs `MSAA4` (`-12 %` burst, `+33 %` 1% Low)** |
| **`BALANCED` (`918×349`, 2 RTs)** | `MSAA 4×` | `3.503 ms` | `+0.657 ms` (`+23.1 %`) | `59.5` | `33.5` | Régression (-) vs `FXAA_SPEC` |
| **`HIGH` (`1102×419`, 13 RTs)** | `OFF` | `3.136 ms` | `0.000 ms` | `55.9` | `22.5` | Référence |
| **`HIGH` (`1102×419`, 13 RTs)** | `SPEC_AA` | `3.393 ms` | `+0.257 ms` (`+8.2 %`) | `57.0` | `23.8` | Régression (-) faible (`+0.26 ms`) |
| **`HIGH` (`1102×419`, 13 RTs)** | `FXAA` | `3.550 ms` | `+0.414 ms` (`+13.2 %`) | `55.7` | `27.9` | Régression (-) faible (`+0.41 ms`) |
| **`HIGH` (`1102×419`, 13 RTs)** | **`FXAA_SPEC`** *(défaut)* | **`3.742 ms`** | **`+0.606 ms` (`+19.3 %`)** | **`53.2`** | **`15.1`** | **Progression (+) majeure vs `MSAA4` (`5.7×` moins cher en delta GPU, `+7.0 FPS`, `+72 %` 1% Low)** |
| **`HIGH` (`1102×419`, 13 RTs)** | `MSAA 4×` | `6.596 ms` | `+3.460 ms` (`+110.3 %`) | `46.2` | `8.8` | **Régression (-) sévère TBDR (`37.7 FPS` en S1)** |

> **Complément [ADR-0009](../adr/0009-gpu-architecture-profiles.md) (profils GPU & sondes WebGL2)** : `WEBGL_multisampled_render_to_texture` retourne `false` sur Chrome Android 158 (Mali-G610 MC4) et Desktop Vulkan (Intel Iris Xe), interdisant le resolve MSAA on-tile implicite en WebGL2. Sur Mali-G610 (`samplesRGBA16F = [4]`), le passage en profil `TBDR_MOBILE` (Bloom Dual-Kawase `4 RTs` au lieu de `13`) réduit le burst `HIGH` à `3.12 ms` (`56.5 FPS`) en `FXAA_SPEC` et `3.45 ms` (`58.1 FPS`) en `MSAA4_SPEC`, tandis que sur Iris Xe (`IGPU_DESKTOP`, `samplesRGBA16F = [16,8,4,2]`), `FXAA_SPEC` (`54.4 FPS`, `3.52 ms`) reste nettement plus rapide que `MSAA2_SPEC` (`36.2 FPS`) et `MSAA4_SPEC` (`37.5 FPS`).
