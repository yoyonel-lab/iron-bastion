# ADR-0005 : Anti-Aliasing Fusionné (FXAA 3.11 Perceptuel HDR-Safe & Specular AA Screen-Space)

- **Statut :** Accepté
- **Date :** 2026-11-29
- **Portée :** [postfx.js](../../src/graphics/postfx.js), [materials.js](../../src/graphics/materials.js), [environment.js](../../src/graphics/environment.js), [GraphicEngine.js](../../src/graphics/GraphicEngine.js), [settings.js](../../src/core/settings.js), [settingsStore.js](../../src/core/settingsStore.js), [settingsPanel.js](../../src/ui/settingsPanel.js), [bench_aa_gpu.mjs](../../scripts/bench_aa_gpu.mjs)
- **Référence détaillée :** [Explication · Anti-Aliasing Fusionné : FXAA 3.11 & Specular AA](../explanation/anti-aliasing-fxaa-specular.md)

---

## 1. Contexte & Problème

1. **Couverture AA incomplète** : seuls les utilisateurs en preset `ULTRA` bénéficiaient d'un anti-aliasing (`msaa: 4`, `+40–80 MB` de VRAM `RGBA16F`). Les 4 autres presets (`HIGH`, `BALANCED`, `PERFORMANCE`, `MOBILE`) tournaient à `msaa: 0` → crénelage géométrique prononcé sur l'Arwing, les mâts obliques S1 et les ponts S2.
2. **Angle mort spéculaire** : Three.js r170 ne calcule `geometryRoughness` que depuis la normale géométrique non perturbée (`nonPerturbedNormal`), laissant intacts les scintillements haute fréquence des normal maps (`ORMH` / Relief) et de l'océan GGX (`ocean-ggx-v4-refl`, lobe solaire fixe `a2 = 0.055²`).
3. **Contrainte TBDR mobile (ARM Mali-G610 MC4)** : toute passe post-FX supplémentaire sur `RGBA16F` coûte un cycle complet de *tile load/store* et dégrade fortement la stabilité `60/120 Hz`.

---

## 2. Options évaluées

1. **FXAA 3.11 pré-passe `RGBA16F` brut (style `suckless-odin` tel quel)** — *Rejeté* :
   - Ajoute `+1` RenderTarget `RGBA16F` (`+8–16 MB` VRAM) + *load/store* TBDR.
   - Calcule la luma en HDR linéaire avant tonemapping (halos / seuils faussés par le soleil HDR `3.40` et lasers).
   - Écrase l'aberration chromatique en mode inline et omet l'échantillon final `P4 = 8.0`.
2. **SMAA 1x (3 passes : Edge / Blend Weights / Neighborhood Blend)** — *Rejeté comme solution universelle* :
   - Plus net sur les diagonales longues, mais impose `+3` passes plein écran, `+2` RTs intermédiaires (`RG8` + `RGBA8`) et `2` LUTs (`81 KB`) — coût TBDR défavorable sur Mali-G610.
3. **MSAA 2× / 4× généralisé sur `hdr_main`** — *Rejeté hors `ULTRA`* :
   - Mesuré sur Redmi Note 13 Pro+ 5G (`HIGH 1102×419`) : `+3.460 ms` (`+110.3 %` GPU burst), chute à `46.2 FPS` (`37.7 FPS` en S1, `1% Low 8.8`), `+40–80 MB` VRAM, et ne traite pas l'aliasing spéculaire.
4. **TAA / FSR2** — *Rejeté* :
   - Exige un MRT vélocité `RG16F`, buffer historique `RGBA16F`, jitter caméra et gestion des discontinuités de wrap `355 m` / lasers `198 u/s` (*ghosting*). Coût mémoire et complexité disproportionnés en WebGL2.
5. **CMAA2 (Intel)** — *Impossible* : requiert Compute Shaders / Image Load-Store (absent de WebGL2).
6. **FXAA 3.11 fusionné dans `CinematicLensPass` (luma perceptuelle HDR-safe) + Specular AA `dFdx/dFdy`** — ***Retenu***.

---

## 3. Décision

- **Fusionner FXAA 3.11 Quality (`PS = 5` corrigé)** dans `CinematicLensPass` ([src/graphics/postfx.js](../../src/graphics/postfx.js)) via `evalFxaaOffset` :
  - Luma perceptuelle compressée HDR-safe : `sqrt(linLum / (1.0 + linLum))` (borne `[0, 1)` sans passe LDR intermédiaire).
  - Composition par décalage UV (`aaUv = sampleUv + fxaaOff`) préservant 100 % la CA et les warps Barrel Roll / RCS, avec réutilisation gratuite de `rgbCenter` sur pixels plats.
  - **`0` passe extra, `0` RT extra, `0 KB` VRAM**.
- **Injecter un Specular AA screen-space** (`dFdx/dFdy` sur `normal` perturbée et `wnGlint` océan) dans [src/graphics/materials.js](../../src/graphics/materials.js) et [src/graphics/environment.js](../../src/graphics/environment.js) (`uSpecularAA`, `0` texture fetch, `0` recompile).
- **Activer par défaut** : `fxaa: true` sur `HIGH` / `BALANCED` / `PERFORMANCE` (`false` sur `ULTRA` déjà MSAA 4× et `MOBILE` pour préserver la marge thermique 120 Hz) ; `specularAA: true` sur tous les presets.
- **Exposer les contrôles & vues debug** : toggles `FXAA 3.11 (FUSED)` / `SPECULAR AA` dans `F3 → GRAPHICS`, sélecteur `AA DEBUG VIEW` (`Off | FXAA Edges | Split A/B | Specular Variance`) dans `F3 → SYSTEM` (`Ctrl+Shift+D`), paramètres URL `?aaDebug=edges|split|spec` et cibles Taskfile `play:aa`, `perf:aa`, `perf:aa:adb`.

---

## 4. Conséquences & Mesures vérifiées

- **VRAM & Passes (`task audit:vram`)** : `+0 KB` VRAM, `+0` RenderTarget, `+0` Draw Call, `0` fuite shader.
- **Desktop Vulkan (`HIGH 1280×720`)** : `grade` `+0.214 ms` (`0.508 → 0.722 ms`), `60.0 FPS` verrouillés, `scene` `-34 %` vs `MSAA 4×`.
- **Android Redmi Note 13 Pro+ 5G (Mali-G610 MC4, `task perf:aa:adb`)** :
  - `BALANCED` (`918×349`) : `+0.239 ms` (`+8.4 %` burst), **`59.8 FPS`**, `1% Low 44.6` (vs `33.5` en `MSAA 4×`).
  - `HIGH` (`1102×419`) : `+0.606 ms` (`+19.3 %` burst), **`53.2 FPS`** vs `46.2 FPS` (`+3.460 ms` / `+110.3 %`) en `MSAA 4×` → **`5.7×` moins coûteux en delta GPU que MSAA 4×**.
  - `MOBILE` (`530×202`) : `SPEC_AA` seul = `+0.121 ms` (`58.2 FPS`).
- **Compromis assumé** : FXAA lisse légèrement les micro-contrastes 1-px sur textures fines (atténué par `SUBPIX = 0.65` et désactivable en 1 clic dans `F3`).
