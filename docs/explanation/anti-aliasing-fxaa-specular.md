# Anti-Aliasing Fusionné : FXAA 3.11 Perceptuel HDR-Safe & Specular AA

> **Décision associée :** [ADR-0005 — FXAA 3.11 fusionné (luma perceptuelle HDR-safe) & Specular AA screen-space](../adr/0005-fused-perceptual-fxaa-specular-aa.md)  
> **Code source :** [src/graphics/postfx.js](../../src/graphics/postfx.js), [src/graphics/materials.js](../../src/graphics/materials.js), [src/graphics/environment.js](../../src/graphics/environment.js), [src/core/settings.js](../../src/core/settings.js), [scripts/bench_aa_gpu.mjs](../../scripts/bench_aa_gpu.mjs)

---

## 1. Intuition HDR & Audit de référence (`suckless-odin`)

**FXAA 3.11** (Timothy Lottes) détecte les arêtes par contraste local de luminance (`range ≥ max(0.0312, 0.125 · rMax)`) et suppose mathématiquement une luminance **LDR perceptuelle dans `[0, 1]`**. Sur un buffer HDR linéaire `RGBA16F` où le soleil atteint `3.40` (lasers, spéculaires GGX), la luma linéaire fait exploser le seuil `0.125 · rMax` (`0.425` → arêtes voisines ignorées, halos/_fireflies_), tandis que les silhouettes sombres restent écrasées près de `0`.

Iron Bastion résout ce biais avant toute détection d'arête dans [src/graphics/postfx.js](../../src/graphics/postfx.js) via une compression monotone **Reinhard + `sqrt`** strictement bornée dans $[0, 1)$ :

$$L_{\text{lin}} = 0.299\,R + 0.587\,G + 0.114\,B, \qquad L_{\text{perc}} = \sqrt{\frac{L_{\text{lin}}}{1 + L_{\text{lin}}}} \in [0,\, 1)$$

![Courbe de luma perceptuelle HDR-safe FXAA 3.11 et correctifs d'audit](/images/aa/aa-hdr-luma-and-fixes.svg)

L'audit ligne par ligne de l'implémentation de référence `suckless-odin` (`FXAA 3.11 Quality`, `PS = 5` : `1.0, 1.5, 2.0, 4.0, 8.0`) a mis en évidence **3 défauts corrigés avant portage** (panneau B ci-dessus) ainsi que la pertinence d'un **Screen-Space Specular AA** (modèle Kaplanyan/Toksvig par variance `dFdx`/`dFdy`) pour éliminer le scintillement spéculaire que ni FXAA ni MSAA ne traitent.

---

## 2. Diagnostic initial & Angle mort Three.js r170

Avant l'introduction du pipeline fusionné, trois contraintes rendaient le rendu vulnérable à la fois au **crénelage géométrique** (ailes Arwing, mâts Oil Rig, poutres S2) et au **scintillement spéculaire** (océan GGX, tôles & roches normal-mappées) :

![Angle mort spéculaire Three.js r170 et 3 verrous d'architecture Iron Bastion](/images/aa/aa-diagnostic-blindspot.svg)

Le chunk natif `lights_physical_fragment` de Three.js r170 n'évalue `geometryRoughness` que sur la normale géométrique non perturbée (`nonPerturbedNormal`) : sur un plan d'océan à 2 triangles, sa dérivée est **identiquement nulle** malgré des vagues sous-pixel très vives (`a² = 0.055²`).

---

## 3. Comparatif & Compromis des techniques AA

| Méthode                         | Passes / RTs extra (`↓`) | VRAM extra (`↓`) |   Géométrie   | Spéculaire |    Coût Mali-G610 TBDR (`↓`)     | Verdict                   |
| :------------------------------ | :----------------------: | :--------------: | :-----------: | :--------: | :------------------------------: | :------------------------ |
| **FXAA fusionné + Specular AA** |      **`0` / `0`**       |    **`0 KB`**    |    **Bon**    |  **Oui**   |  **Faible** (`+0.24..0.61 ms`)   | **Retenu (meilleur ROI)** |
| **MSAA 2× / 4×** (`hdr_main`)   |    `0` _(resolve HW)_    |   `+40–80 MB`    | **Excellent** |    Non     | **Très élevé** (`+3.46 ms` HIGH) | `ULTRA` uniquement        |
| **SMAA 1x**                     |     `+3` / `+2` RTs      |    `+4–8 MB`     | **Très bon**  |    Non     |    Élevé (`3` _tile-flushes_)    | Mauvais ROI mobile TBDR   |
| **TAA / FSR2**                  |    `+1` MRT + history    |   `+15–30 MB`    | **Excellent** |  **Oui**   |  Prohibitif (_ghosting_ lasers)  | Hors scope WebGL2         |
| **CMAA2**                       |     Compute / WebGPU     |        —         |       —       |     —      |                —                 | Incompatible WebGL2       |

---

## 4. Architecture retenue (`0` RT extra · `0 KB` VRAM · `0` recompile)

L'anti-aliasing est exécuté **sans aucun FBO intermédiaire** : le Specular AA s'injecte directement dans la passe 3D HDR (`Pass 05`), et FXAA 3.11 calcule un simple **décalage UV** (`aaUv = sampleUv + fxaaOff`) dans la passe unique `CinematicLensPass` (`Pass 09`), préservant 100 % de l'aberration chromatique et des warps Barrel Roll / RCS.

![Pipeline fusionné 0-RT et courbe de filtrage Specular AA](/images/aa/aa-pipeline-and-specular-aa.svg)

### 4.1 Formalisme Screen-Space Specular AA ([materials.js](../../src/graphics/materials.js) & [environment.js](../../src/graphics/environment.js))

Injecté juste après `#include <lights_physical_fragment>` sur la **normale perturbée par normal map** $\mathbf{n}$ (modèle Toksvig/Kaplanyan borné) :

$$\sigma^2_{\text{SAA}} = \min\!\Big(0.35 \cdot \max\!\big(\|\partial_x \mathbf{n}\|^2,\; \|\partial_y \mathbf{n}\|^2\big),\; 0.18\Big), \qquad r_{\text{eff}} = \operatorname{clamp}\!\Big(\sqrt{r_0^2 + \sigma^2_{\text{SAA}}},\; 0.0525,\; 1.0\Big)$$

Sur l'océan (`ocean-ggx-v4-refl`), la même variance $\sigma^2_{\text{ocean}}$ (plafonnée à `0.16`) est convoluée directement dans le lobe spéculaire solaire explicite :

$$a^2_{\text{eff}} = 0.055^2 + \sigma^2_{\text{ocean}}$$

### 4.2 Paramètres FXAA 3.11 & Presets ([postfx.js](../../src/graphics/postfx.js) · [settings.js](../../src/core/settings.js))

- **FXAA 3.11 (`evalFxaaOffset`)** : recherche `PS = 5` (`1.0, 1.5, 2.0, 4.0, 8.0`), seuils `0.125` / `0.0312`, subpix `0.65`, sortie anticipée gratuite sur `~75–85 %` des pixels plats ; pilotage `O(1)` sans recompilation via `uFxaaMode` et `SHARED_SPECULAR_AA_UNIFORMS`.

| Preset            | `msaa` |   `fxaa`   | `specularAA` | Justification                                                            |
| :---------------- | :----: | :--------: | :----------: | :----------------------------------------------------------------------- |
| **`ULTRA`**       |  `4`   |  `false`   |    `true`    | Géométrie couverte par MSAA 4× ; Specular AA filtre normal maps & océan  |
| **`HIGH`**        |  `0`   | **`true`** |  **`true`**  | `5.7×` moins cher en delta GPU que MSAA 4× sur Mali-G610 (`+0.61 ms`)    |
| **`BALANCED`**    |  `0`   | **`true`** |  **`true`**  | `+0.24 ms` sur Mali-G610, `59.8 FPS` verrouillés                         |
| **`PERFORMANCE`** |  `0`   | **`true`** |  **`true`**  | Lisse les silhouettes en `75 %` scale à `0 KB` VRAM                      |
| **`MOBILE`**      |  `0`   |  `false`   |  **`true`**  | Préserve la marge thermique 120 Hz (`+0.12 ms`) ; FXAA activable en `F3` |

---

## 5. Vues debug runtime & commandes

Activables via **`F3 → GRAPHICS`** (toggles `FXAA 3.11` & `SPECULAR AA`) ou **`F3 → SYSTEM`** (`Ctrl + Shift + D` / `?debug=1`) :

| Mode                  | Commande / URL                               | Visualisation                                                                                     |
| :-------------------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| **FXAA Edges**        | `task play:aa MODE=edges` (`?aaDebug=edges`) | Fond gris + arêtes traitées cyan → rouge selon `edgeWeight`                                       |
| **Split A/B**         | `task play:aa` (`?aaDebug=split`)            | Gauche = `FXAA + Specular AA ON` · Droite = `OFF` (séparateur cyan dynamique)                     |
| **Specular Variance** | `task play:aa MODE=spec` (`?aaDebug=spec`)   | Heatmap de $\sigma^2_{\text{SAA}}$ / $\sigma^2_{\text{ocean}}$ (bleu nuit → cyan → jaune → rouge) |

---

## 6. Benchmarks empiriques A/B (Desktop Vulkan & Android Mali-G610)

Commandes reproductibles : `task perf:aa` (Workstation Vulkan) et `task perf:aa:adb` (Redmi Note 13 Pro+ 5G, Mali-G610 MC4 TBDR, moyenne S1 Corridor + S2 Canyon, `0` erreur GL/JS) :

![Benchmarks empiriques A/B FXAA_SPEC vs MSAA 4x sur Mali-G610 TBDR et Desktop Vulkan](/images/aa/aa-benchmarks-ab-gpu.svg)

### 6.1 Workstation Desktop Vulkan (`HIGH`, `13` RTs)

| Métrique                              | Sens |     `OFF` (A) |     `SPEC_AA` |        `FXAA` |             `FXAA_SPEC` (B) |         `MSAA 4×` (ref) | Verdict (`B` vs `A`)                     |
| :------------------------------------ | :--: | ------------: | ------------: | ------------: | --------------------------: | ----------------------: | :--------------------------------------- |
| **RenderTargets / VRAM extra**        | `↓`  | `13` / `0 KB` | `13` / `0 KB` | `13` / `0 KB` |           **`13` / `0 KB`** | `13 (×4)` / `+40–80 MB` | **Neutre (=)**                           |
| **GPU `grade` (`CinematicLensPass`)** | `↓`  |    `0.508 ms` |    `0.527 ms` |    `0.699 ms` | **`0.722 ms`** (`+0.21 ms`) |              `1.091 ms` | **Régression (-) maîtrisée**             |
| **GPU `scene` pass**                  | `↓`  |    `2.734 ms` |    `2.812 ms` |    `2.850 ms` | **`3.066 ms`** (`+0.33 ms`) | `4.616 ms` (`+1.88 ms`) | **Progression (+) vs `MSAA4` (`-34 %`)** |
| **FPS moyen** (VSync 60 Hz)           | `↑`  |        `60.0` |        `60.2` |        `60.1` |                  **`60.0`** |                  `59.9` | **Neutre (=)**                           |

### 6.2 Android Redmi Note 13 Pro+ 5G — ARM Mali-G610 MC4 TBDR (`task perf:aa:adb`)

| Preset (résolution interne)       | Mode                                |                 GPU Burst (`↓`) |     Delta vs `OFF` (`↓`) |                    FPS (`↑`) |                 1% Low (`↑`) | Verdict                                                    |
| :-------------------------------- | :---------------------------------- | ------------------------------: | -----------------------: | ---------------------------: | ---------------------------: | :--------------------------------------------------------- |
| **`MOBILE` (`530×202`, 2 RTs)**   | `OFF` / `SPEC_AA` / `FXAA_SPEC`     |     `2.82` / `2.94` / `2.38 ms` |     `+0.12` / `-0.44 ms` |     `55.3` / `58.2` / `60.2` |     `21.4` / `34.9` / `38.2` | **Neutre (=) / viable en `F3`**                            |
| **`BALANCED` (`918×349`, 2 RTs)** | `OFF` / **`FXAA_SPEC`** / `MSAA 4×` | `2.85` / **`3.09`** / `3.50 ms` | **`+0.24`** / `+0.66 ms` | `57.0` / **`59.8`** / `59.5` | `25.6` / **`44.6`** / `33.5` | **Progression (+) vs `MSAA4` (`+33 %` 1% Low)**            |
| **`HIGH` (`1102×419`, 13 RTs)**   | `OFF` / **`FXAA_SPEC`** / `MSAA 4×` | `3.14` / **`3.74`** / `6.60 ms` | **`+0.61`** / `+3.46 ms` | `55.9` / **`53.2`** / `46.2` |  `22.5` / **`15.1`** / `8.8` | **Progression (+) majeure vs `MSAA4` (`5.7×` moins cher)** |

> **Complément [ADR-0009](../adr/0009-gpu-architecture-profiles.md)** : `WEBGL_multisampled_render_to_texture` étant indisponible en WebGL2 sur Mali-G610 et Intel Iris Xe, le resolve MSAA on-tile implicite est impossible. En profil `TBDR_MOBILE` (Bloom Dual-Kawase `4 RTs`), le burst `HIGH` descend à `3.12 ms` (`56.5 FPS`) en `FXAA_SPEC`, tandis que sur Iris Xe (`IGPU_DESKTOP`), `FXAA_SPEC` (`54.4 FPS`) reste largement devant `MSAA2`/`MSAA4` (`36–37.5 FPS`).
