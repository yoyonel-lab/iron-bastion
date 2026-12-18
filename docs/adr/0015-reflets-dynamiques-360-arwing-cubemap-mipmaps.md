# ADR-0015 — Reflets Dynamiques 360° Arwing (CubeMap Time-Slicé WebGL2 Natif), RoughnessMap Calibrée & IBL Studio Hangar

- **Statut** : Accepté
- **Date** : 2026-12-06
- **Portée** : `src/graphics/shipReflections.js`, `src/graphics/waterReflections.js`, `src/graphics/pyroVfx.js`, `src/entities/ArwingRig.js`, `src/graphics/textures.js`, `src/graphics/shipPreview.js`, `src/graphics/GraphicEngine.js`, `src/graphics/vramAudit.js`, `src/core/gpuBudgets.js`, `src/core/settings.js`, `src/core/settingsStore.js`, `src/ui/settingsPanel.js`, `index.html`, `scripts/probe_ship_reflections.mjs`, `scripts/bench_ship_reflections.mjs`

---

## 1. Contexte & Problème

Avant cette décision, `scene.environment` (`src/graphics/environment.js`) était pré-baké **une seule fois au démarrage** sur le ciel/océan du Secteur 1 (`uBiomeMix = 0, uJungleMix = 0`) :

1. La coque PBR et la verrière clearcoat de l'Arwing (`glassMat`, `whiteMat`, `blueMat`, `slateMat`, `frameMat`) ne reflétaient ni le **décor** (arches S1, falaises/ponts S2, jungle/cascades S3), ni les **boss**, ni les **vaisseaux ennemis**, ni la couleur réelle du **ciel** ou de l'**eau** en Secteurs 2 et 3.
2. Les textures ORMH procédurales (`arwingWhiteOrmhMap`, `arwingBlueOrmhMap`) stockaient un canal G `roughness` non branché en `roughnessMap` (et non normalisé pour le modèle multiplicatif Three.js `roughnessFactor *= texel.g`).
3. L'aperçu 3D du Hangar (`src/graphics/shipPreview.js`) n'avait aucun IBL (`scene.environment = null`), rendant les finitions `METALLIC` et la verrière ternes dans l'onglet `SHIP`.

---

## 2. Options évaluées

| Option                                                                                                                            | Avantages                                                                                                                                                                                             | Limites / Verdicts                                                                                                                                                                  |
| :-------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. SSR (Screen-Space Reflections)**                                                                                             | Pas de seconde scène                                                                                                                                                                                  | Pré-passe depth/normal + raymarch screen-space, incompatible TBDR Mali-G610, artefacts hors-écran. **Rejetée.**                                                                     |
| **B. `PMREMGenerator.fromCubemap()` dynamique**                                                                                   | Prefiltering GGX exact                                                                                                                                                                                | Dans Three.js `0.187.0`, `MIN_SIZE = 256` force `256×256×6` HalfFloat + `_sourceTarget` = **`8.4 Mo` VRAM** même pour un cube `32 px`, plus 13 passes GGX par refresh. **Rejetée.** |
| **C. `WebGLCubeRenderTarget` time-slicé (`1 face/step`) + mipmaps matériels WebGL2 (`gl.generateMipmap`) + scène proxy partagée** | **`56 Ko` (`32 px`) à `1.41 Mo` (`128 px`)**, `0` allocation GC, `0` géométrie dupliquée, reflets réels Ciel + Eau + Décor + Boss + Ennemis, compatible `ENVMAP_TYPE_PMREM` natif r187 (`textureLod`) | Box-filter matériel vs convolution GGX complète (visuellement imperceptible sur un chasseur en vol rapide). **Retenue.**                                                            |

---

## 3. Décision & Architecture retenue

### 3.1 Scène proxy partagée + plan d'eau léger (`src/graphics/waterReflections.js`)

- `waterReflections.prepareExternalProxyScene()` réutilise la scène proxy low-poly existante (`reflectionScene` : `skyMat`, décors instanciés S1–S3, 3 boss, 32 ennemis). Si `waterReflections` a déjà synchronisé les matrices sur le même `(simTime, level, waterY)`, le coût CPU de synchronisation est nul (`0` re-sync).
- Un plan d'eau léger (`shipReflWaterFloor`, `2` triangles, attribut `position` seul — 100 % conforme au contrat `GPU_PASS_CONTRACTS.waterRefl`, clé de cache shader `ship-refl-water-floor-v1`) est activé **uniquement** pendant la capture cubemap vaisseau pour refléter l'océan/fleuve biome sous les ailes et le fuselage (`-Y`).
- Le proxy `arwingMesh` est masqué pendant la capture cubemap (**zéro auto-occlusion**).

### 3.2 Capture 360° amortie (`src/graphics/shipReflections.js`)

- Capture complète 6 faces uniquement au boot, changement de preset/secteur/niveau d'eau, ou à l'entrée en Photo Orbit (puis **0 passe** tant que la scène est figée `simFrozen`).
- En vol nominal : **1 face par pas** (`nextFace = 0..5`), avec `mipmapsAutoUpdate = (face === 5)` → **1 seul `gl.generateMipmap(GL_TEXTURE_CUBE_MAP)` matériel** par cycle de 6 faces.
- Après initialisation GPU (`setupRenderTarget`), la texture est marquée `isPMREMTexture = true` avec descripteurs de mips explicites (`buildCubeMipDescriptors(size)`), permettant au shader standard r187 (`ENVMAP_TYPE_PMREM`) d'échantillonner directement via `textureLod(envMap, reflectVec, roughnessToMip(roughness))` sans allouer `PMREMGenerator`.
- Liaison exclusive sur les matériaux PBR de l'Arwing via `arwing.setEnvMap(tex, maxLod)` (`0` recompilation redondante) ; en mode `0` (`Off`), `envMap = null` restaure instantanément `scene.environment`.

### 3.3 Paliers SSOT (`GPU_SHIP_REFL_BUDGETS`) & UI

| Mode (`shipReflectionMode`) | Preset par défaut       | Résolution |             Cadence              |   Format   | VRAM estimée (`6` faces + mips + D24) |
| :-------------------------: | :---------------------- | :--------: | :------------------------------: | :--------: | :-----------------------------------: |
|             `0`             | — (manuel)              |    Off     |                —                 | Static IBL |                `0 Ko`                 |
|             `1`             | `MOBILE`, `PERFORMANCE` |  `32×32`   | 1 face / 2 frames (`12` f/cycle) |  `RGBA8`   |              **`56 Ko`**              |
|             `2`             | `BALANCED`              |  `64×64`   | 1 face / 2 frames (`12` f/cycle) |  `RGBA8`   |             **`224 Ko`**              |
|             `3`             | `HIGH`                  |  `64×64`   |   1 face / frame (`6` f/cycle)   | `RGBA16F`* |             **`352 Ko`**              |
|             `4`             | `ULTRA`                 | `128×128`  |   1 face / frame (`6` f/cycle)   | `RGBA16F`* |             **`1408 Ko`**             |

_\* Repli automatique en `RGBA8` (`UnsignedByteType`) si `EXT_color_buffer_float` est indisponible._

- Contrôle live dans `F3 → GRAPHICS` (`#set-ship-refl`, domaine `SETTING_DOMAINS.graphics`), override URL `?shipRefl=0..4`, vues debug dédiées `F3 → SYSTEM` (`#set-ship-refl-debug` / `?shipReflDebug=1` Chrome miroir isolé / `?shipReflDebug=2` Chrome + croix 2D 6 faces / `?shipReflDebug=3` défaut `task play:ship-reflections` + **cube 3D englobant `7.4 m`** dans le monde 3D ; voir [Reflets 360° Arwing & Vues Debug](../explanation/reflexions-vaisseau-360.md)), télémétrie `shipReflMode`, suivi VRAM 6 faces dans `estimateRenderTargetBytes()` (`vramAudit.js`), enregistrement `gpuManager` (`owner: 'shipReflections'`).

### 3.4 Qualité de surface & Hangar Preview

- **RoughnessMap & NormalMaps panneaux (`src/graphics/textures.js` + `src/entities/ArwingRig.js`)** : canal G de `arwingWhiteOrmhMap` (`[0.78..1.0]`) et `arwingBlueOrmhMap` (`[0.74..1.0]`) recalibré en facteur multiplicatif + `arwingWhiteNormalMap` / `arwingBlueNormalMap` (panneaux/rivets/nervures pré-bakés `w1-*.ibtx`), couplés en `#152` à un vernis double-lobe `MeshPhysicalMaterial` (`clearcoat` modulé par `MATTE`/`SATIN`/`METALLIC` sur `HIGH`/`ULTRA`, classe coque figée au boot en `MeshStandardMaterial` sur `MOBILE`/`PERFORMANCE`), verrière F-22 `iridescence` (`needsUpdate` au basculement à chaud `MOBILE↔HIGH`), `frameMat`/`slateMat` titane/gunmetal usiné CC0 (`Metal032`, `~2.0 Mo` VRAM GPU `256²` / `~0.5 Mo` `-lite 128²`) et chauffe thermique tuyère `uBoostHeat` (`+0` DC, `0` GC ; delta réel programmes WebGL2 : `+2` sur `HIGH`/`ULTRA` [`-phys`, `-nozzle-v1`, variante `USE_IRIDESCENCE`], `+1` sur `MOBILE`/`PERFORMANCE` [`-nozzle-v1`]).
- **Pourquoi pas de POM coque (Option 2 rejetée)** : un prototype `applyReliefMapping` sur `whiteMat`/`blueMat` a produit des artefacts organiques/étirements sur les UV non-uniformes des lofts courbes à fort angle rasant, pour un gain marginal en vol vs `+1` shader POM ; le relief rectiligne `normalMap` + vernis `clearcoat` offre un meilleur ratio fidélité/coût.
- **Hangar Studio IBL** (`src/graphics/shipPreview.js`) : PMREM studio 64 px (2 softboxes + sol hangar) généré paresseusement à l'ouverture de l'onglet `SHIP`.

### 3.5 Partie 2 — Reflets & Éclairage Dynamique Pyrotechnique sur Coque & Verrière (`0` FBO, `0` DC, `0` VRAM, `0` GC)

- **`SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` (`src/graphics/pyroVfx.js`)** : 2 slots analytiques pré-alloués (`uShipExploPosRad[2]`, `uShipExploCol[2]`) mis à jour dans `commitTopExplosionLights` à portée étendue (`<= 48 m`, 1 slot sur `MOBILE`/`PERFORMANCE`, 2 slots sur `BALANCED`/`HIGH`/`ULTRA`) couvrant les 3 palettes pyro (Kérosène ambre-or, Nova Cyan, Boss Crimson).
- **Évaluateur PBR dédié `evalShipExploPbrLight()` (`SHIP_EXPLO_LIGHT_FRAG_PARS`)** : early-out immédiat au repos (`uShipExploPosRad[0].w <= 0.01`), Fresnel Schlick `F0 = mix(0.04, albedo, metalness)`, exposant spéculaire modulé par `material.roughness` (respecte `MATTE` / `SATIN` / `METALLIC` / `Clearcoat`) et rebond diffus modulé par `ambientOcclusion`.
- **Injection ciblée (`src/entities/ArwingRig.js`)** :
  - `10` matériaux PBR coque (`applyShipHullExploReflection`) : réutilise directement `vStaticShadowPos` & `vStaticShadowNorm` émis par `applyAmbientOcclusion` (`0` varying ajouté ; programme unifié `arwing-part-dmg-v2-explo-v1` partagé avec `plainSlateMat`/`plainBlueMat`/`plainRedMat` pour rester strictement sous le budget `<= 95` programmes compilés).
  - Verrière clearcoat (`applyCanopyExploReflection`, programme `arwing-canopy-explo-v1`) : spéculaire rasant serré (`roughness 0.06`).
  - `hdrCyanMat` (`MeshBasicMaterial`, sans normales) reste intouché (`arwing-part-dmg-v1`).

---

## 4. Résultats Empiriques A/B (Desktop Vulkan — Intel Iris Xe, `1280×720`)

Mesurés via `task perf:ship-reflections` (`scripts/bench_ship_reflections.mjs`, `2400 ms` par palier, `serve.sh` ISO, Parties 1+2 actives) et vérifiés visuellement via `task probe:ship-reflections` (`12` PNG + screencast H.264 + `0` erreur WebGL/VRAM) :

| Preset (`OFF` → `ON`)                |   FPS (`↑`)   | 1% Low (`↑`)  | Pass Ship Refl (`↓`) | DC amortis (`↓`) |             VRAM Ship Refl (`↓`)             |                Verdict                |
| :----------------------------------- | :-----------: | :-----------: | :------------------: | :--------------: | :------------------------------------------: | :-----------------------------------: |
| `MOBILE` (`0` → `1` Eco `32 px` 1/2) | `60.0 → 60.0` | `59.5 → 59.5` |  `0.000 → 0.250 ms`  |   `0.0 → 3.4`    | `0 → 56 Ko` (`27.31 Mo` total / `42 Mo` max) | **Neutre (=) FPS / Gain visuel (+)**  |
| `BALANCED` (`0` → `2` `64 px` 1/2)   | `60.0 → 60.0` | `59.5 → 59.5` |  `0.000 → 0.086 ms`  |   `0.0 → 3.4`    |                 `0 → 224 Ko`                 | **Neutre (=) FPS / Gain visuel (+)**  |
| `HIGH` (`0` → `3` `64 px` Full)      | `60.0 → 60.0` | `59.5 → 59.5` |  `0.000 → 0.336 ms`  |   `0.0 → 6.9`    |                 `0 → 352 Ko`                 | **Neutre (=) FPS / Gain visuel (+)**  |
| `ULTRA` (`0` → `4` `128 px` Full)    | `56.3 → 60.0` | `20.0 → 59.5` |  `0.000 → 0.202 ms`  |   `0.0 → 6.9`    |                `0 → 1408 Ko`                 | **Progression (+) / Gain visuel (+)** |

> **Statut matériel Android (Redmi Note 13 Pro+ 5G / Mali-G610)** : appareil ADB non connecté lors de cette validation — le palier `MOBILE` (`32 px` Eco, `56 Ko`, `1/2-rate`) reste **à valider sur cible réelle** via `com.brave.browser` (`120 Hz`).

---

## 5. Invariants & Suivi

- **Tests unitaires** (`tests/ship_reflections.test.mjs`) : verrouillage des 5 paliers `GPU_SHIP_REFL_BUDGETS`, `buildCubeMipDescriptors`, estimation VRAM 6 faces, cycle initial 6 faces + time-slicing 1 face/frame + mipmap sur face 5, masquage auto-occlusion, pause Photo Orbit, fallback `UnsignedByteType`, zéro warning `PASS_GEO_EXTRA_ATTRS`, liaison 0-GC `SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` (`<= 48 m`, cap 1 slot `MOBILE`) et compilation sûre coque + verrière sans toucher `hdrCyanMat`.
