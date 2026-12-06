# Arwing V2 — Design, Proportions, Budget GPU & Ancres Géométriques

> **Source de vérité code** : [`src/entities/ArwingRig.js`](../../src/entities/ArwingRig.js) · **Échelle monde** : `ARWING_WORLD_SCALE = 0.68` (`shipRoot.scale.setScalar(0.68)`).

## 1. Intention Design & Proportions (V1 HD → V2)

Le modèle **V1 HD** (`fc66a95`) avait une envergure supérieure à sa longueur (`10.56 m × 9.27 m`, ratio `1.14`), rendant les pointes d'ailes particulièrement exposées aux chocs dans les corridors et décors serrés.

La refonte **Arwing V2** s'inspire de la silhouette flèche du blueprint classique Arwing tout en conservant une identité HD originale (carlingue furtive facettée, triple tuyère à pétales titane, canards/strakes vortex et tranchées lumineuses G-Diffuser) :

- **Envergure réduite de `-27.1 %`** (`10.56 m → 7.70 m` en repère local, soit `7.18 m → 5.24 m` en repère monde `×0.68`) : empreinte latérale nettement plus agile dans les obstacles.
- **Flèche arrière prononcée** : les pointes jaunes reculent jusqu'à `z = +3.68` (nettement derrière la tuyère centrale `z = +2.44`), recréant la silhouette « A » effilée.
- **Nez aiguille allongé** : pointe ardoise étirée à `z = -6.05` (`+0.40 m` local) et fuselage affiné (`hw max 0.72` vs `0.78`).
- **Lames G-Diffuser verticales rehaussées** : crête portée à `y = +2.02` (`+22 %`), rapprochées à `|x| = 1.02` avec angle en V `14°` (`0.24 rad`) encadrant la verrière.

### Comparatif empirique V1 HD vs V2 (repère local rig)

| Métrique | Direction | V1 HD (`fc66a95`) | V2 (actuel) | Delta | Verdict |
|---|---:|---:|---:|---:|---|
| Envergure X (local / monde `×0.68`) | `↓` | `10.56 m` / `7.18 m` | **`7.70 m`** / **`5.24 m`** | `-27.1 %` | Progression (+) |
| Longueur Z (local / monde `×0.68`) | `↑` | `9.27 m` / `6.30 m` | **`9.73 m`** / **`6.62 m`** | `+5.0 %` | Progression (+) |
| Hauteur Y (local / monde `×0.68`) | `↑` | `2.15 m` / `1.46 m` | **`2.52 m`** / **`1.71 m`** | `+17.2 %` | Progression (+) |
| Ratio Envergure / Longueur (`X / Z`) | `↓` (cible `~0.78`) | `1.14` | **`0.79`** | `-30.7 %` | Progression (+) |
| Ratio Hauteur / Longueur (`Y / Z`) | `↑` (cible `~0.28`) | `0.23` | **`0.26`** | `+13.0 %` | Progression (+) |
| Draw Calls visibles (vol normal) | `↓` | `16 DC` | **`16 DC`** | `0` | Neutre (=) |
| Triangles totaux / visibles | `↓` | `7 066` / `6 314` | **`7 066`** / **`6 314`** | `0` | Neutre (=) |

---

## 2. Anatomie GPU, Draw Calls & Mémoire (mesures empiriques)

| Ressource | Mesure | Détail technique |
|---|---:|---|
| **Draw Calls visibles (croisière)** | **16 DC** | 7 coque fusionnée (`mergeStaticParts`) + 2 cockpit + 4 gouvernes + 3 VFX vol |
| **Draw Calls conditionnels (cachés)** | **15 DC** | 12 stubs fracture (`6 pièces × coque+braise`) + 3 VFX (RCS 10-jets, vortex barrel-roll, shroud) |
| **Géométries / Matériaux uniques** | **20 / 18** | Masquage dégâts & détachement 100 % GPU via `aPartId` + `uPartHealth[7]` (`+0 DC`) |
| **Triangles / Vertices** | **7 066 / 20 942** | Dont `frame` = `3 440 tris` (49 %, 3 tuyères Lathe + 32 pétales + grilles) |
| **VBO / IBO Géométrie** | **781.6 KB** | RAM + VRAM combiné |
| **Textures dédiées Arwing** | **~2.33 MB VRAM** | `arwingWhiteMap` 512² (`1.33 MB`) + `WhiteOrmh` 256² + `BlueMap` 256² + `BlueOrmh` 256² (`3 × 0.33 MB`, mipmaps) |
| **Empreinte VRAM totale** | **~3.1 MB** | Compatible budget mobile 60 FPS |

### Détail des 7 buckets fusionnés (`rollSpinPivot.children[0..6]`)

| Index | Bucket | Matériau | Triangles | Rôle |
|---:|---|---|---:|---|
| 0 | `whiteParts` | `MeshStandardMaterial` + `arwingWhiteMap` + `ORMH` | 608 | Fuselage, épaules, ailes intérieures/médianes |
| 1 | `blueParts` | `MeshStandardMaterial` + `arwingBlueMap` + `ORMH` | 416 | Lames G-Diffuser + carénages ventraux dague |
| 2 | `slateParts` | `MeshStandardMaterial` | 832 | Nez ardoise, nervures, strakes vortex, volets supérieurs |
| 3 | `yellowParts` | `MeshStandardMaterial` | 112 | Pointes d'ailes jaunes + chevrons joues |
| 4 | `redParts` | `MeshStandardMaterial` | 96 | Bandes escadrille dorsales |
| 5 | `frameParts` | `MeshStandardMaterial` | 3 440 | Tuyères Lathe, pétales titane, quille, canons, colliers RCS |
| 6 | `cyanParts` | `MeshBasicMaterial` (HDR) | 66 | Bandes énergie G-Diffuser + HUD cockpit |

---

## 3. Bounds Exacts par Pièce (`ARWING_PART_INDEX`) & Ancres Physiques (OBB / Replays)

> Mesurés directement depuis les vertices `aPartId` de `createArwingRig()` après refonte V2. À utiliser pour resynchroniser `ARWING_ANCHORS`, `arwingHitboxes.js` (`task hitboxes:sync`) et `st4d` (`task st4d:sync`).

| Pièce (`aPartId`) | Local Min `[x, y, z]` | Local Max `[x, y, z]` | Local Size `[x, y, z]` | Monde `×0.68` Center | Monde `×0.68` Half-Extents |
|---|---|---|---|---|---|
| `core` (`0`) | `[-1.020, -0.480, -6.050]` | `[+1.020, +0.880, +2.759]` | `[2.040, 1.360, 8.809]` | `[0.000, +0.136, -1.119]` | `[0.694, 0.462, 2.995]` |
| `gdiff_l` (`1`) | `[-1.500, -0.496, -3.750]` | `[-0.535, +2.022, +3.620]` | `[0.965, 2.518, 7.370]` | `[-0.692, +0.519, -0.044]` | `[0.328, 0.856, 2.506]` |
| `gdiff_r` (`2`) | `[+0.535, -0.496, -3.750]` | `[+1.500, +2.022, +3.620]` | `[0.965, 2.518, 7.370]` | `[+0.692, +0.519, -0.044]` | `[0.328, 0.856, 2.506]` |
| `wing_inner_l` (`3`) | `[-2.936, -0.291, -0.150]` | `[-1.040, +0.180, +2.720]` | `[1.896, 0.471, 2.870]` | `[-1.352, -0.038, +0.874]` | `[0.645, 0.160, 0.976]` |
| `wing_inner_r` (`4`) | `[+1.040, -0.291, -0.150]` | `[+2.936, +0.180, +2.720]` | `[1.896, 0.471, 2.870]` | `[+1.352, -0.038, +0.874]` | `[0.645, 0.160, 0.976]` |
| `wing_tip_l` (`5`) | `[-3.850, +0.016, +1.760]` | `[-2.880, +0.372, +3.680]` | `[0.970, 0.357, 1.920]` | `[-2.288, +0.132, +1.850]` | `[0.330, 0.121, 0.653]` |
| `wing_tip_r` (`6`) | `[+2.880, +0.016, +1.760]` | `[+3.850, +0.372, +3.680]` | `[0.970, 0.357, 1.920]` | `[+2.288, +0.132, +1.850]` | `[0.330, 0.121, 0.653]` |

### Ancres fonctionnelles V2 (repère local `rollSpinPivot`)

| Ancre | Coordonnées locales `[x, y, z]` | Coordonnées monde `×0.68` |
|---|---|---|
| Pointe du nez (`noseTip`) | `[0.00, -0.06, -6.05]` | `[0.00, -0.04, -4.11]` |
| Canons laser G-Diffuser (`muzzleWing`) | `[±1.23, +0.20, -3.20]` | `[±0.84, +0.14, -2.18]` |
| Tuyère centrale (`triPlume[0]`) | `[0.00, +0.03, +2.34]` | `[0.00, +0.02, +1.59]` |
| Tuyères latérales (`triPlume[1,2]`) | `[±0.88, -0.02, +2.30]` | `[±0.60, -0.01, +1.56]` |
| Coude aile / jointure pointe (`wingInnerKink`) | `[±2.88, +0.05, +1.76]` | `[±1.96, +0.03, +1.20]` |
| Pointe d'aile & traînées (`wingTip` / `contrails`) | `[±3.85, +0.36, +3.52]` | `[±2.62, +0.24, +2.39]` |
| RCS roulis (`L_UP/DN`, `R_UP/DN`) | `[±2.86, +0.095/-0.025, +2.08]` | `[±1.94, +0.06/-0.02, +1.41]` |
| RCS strafe (`SIDE_L/R`) | `[±1.30, +0.15, +0.45]` | `[±0.88, +0.10, +0.31]` |
| RCS rétro-freinage (`BRAKE_L/R`) | `[±1.62, -0.025, +0.28]` | `[±1.10, -0.02, +0.19]` |
| RCS boost (`BOOST_L/R`) | `[±1.22, +0.06, +2.38]` | `[±0.83, +0.04, +1.62]` |

---

## 4. Système Livrées, Matériaux PBR & Hangar 3D (`SHIP`)

> **Modules SSOT** : [`src/core/arwingLiveries.js`](../../src/core/arwingLiveries.js) · [`src/graphics/textures.js`](../../src/graphics/textures.js) · [`src/graphics/shipPreview.js`](../../src/graphics/shipPreview.js) · [`src/core/settingsStore.js`](../../src/core/settingsStore.js) (domaine réactif `ship`).

### 4.1 Architecture zéro-rebuild (`+0 DC`, `5.97 µs/appel`)

- **Textures neutres & `roughnessMap` ORMH calibrée** (`buildArwingWhiteMaps`, `buildArwingBlueMaps` dans `src/graphics/textures.js`) : les coutures de panneaux, trappes et bandes anodisées sont encodées en luminance neutre, et le canal G (`roughness`) des maps ORMH (`arwingWhiteOrmhMap` `[0.78..1.0]`, `arwingBlueOrmhMap` `[0.74..1.0]`) est branché en `roughnessMap` sur `whiteMat`, `blueMat` et `plainBlueMat` (`+0 Ko` VRAM) pour briser les reflets le long des tôles sans dénaturer `MATTE` / `SATIN` / `METALLIC`.
- **Mutation in-place (`rig.applyLivery(settings)`)** : met à jour `color`, `emissive`, `roughness`, `metalness` et `envMapIntensity` sur les 6 matériaux de carlingue (`whiteMat`, `blueMat`, `plainBlueMat`, `yellowTipMat`, `redTrimMat`, `glassMat`) sans aucune allocation géométrique ni draw call supplémentaire.
- **6 Presets intégrés (`ARWING_LIVERIES`)** : `CORNERIA` (défaut), `STAR_WOLF`, `STEALTH`, `VALKYRIE`, `CRIMSON_ACE`, `EMERALD_VIPER`, plus le mode `CUSTOM` activé automatiquement dès modification d'un des 5 sélecteurs couleur (`shipPrimary`, `shipSecondary`, `shipAccent`, `shipTrim`, `shipCanopy`).
- **3 Finis matériaux PBR (`ARWING_FINISHES`)** : `MATTE` (`roughness 0.50–0.54`, `envMul 0.55`), `SATIN` (`roughness 0.24–0.26`, `envMul 0.90`), `METALLIC` (`roughness 0.14–0.16`, `metalness 0.62–0.92`, `envMul 1.25`).

### 4.2 Prévisualisation 3D Hangar intégrée (`src/graphics/shipPreview.js`)

L'onglet **`SHIP`** du menu Pause/Réglages (`#pause-tab-ship`) embarque un viewport WebGL2 interactif isolé :
- **Initialisation paresseuse (lazy)** : `0` contexte WebGL, `0` VRAM et `0` tick rAF au boot ou en vol ; la boucle de rendu ne tourne que lorsque la modale Pause est ouverte **et** sur l'onglet `SHIP` (`onTabChange(open, tab)`).
- **Contrôles 360°** : drag souris/tactile pour l'orbite (`yaw`/`pitch`), molette souris (`wheel`, `passive: false`, scroll modal isolé) et pinch-to-zoom 2 doigts (`dist ∈ [3.8, 15.0]`), plus 3 presets caméra (`3/4`, `TOP`, `REAR`).
- **Éclairage studio 3 points + IBL Hangar `64 px`** (`HemisphereLight` + key/fill/rim `DirectionalLight` + `buildStudioEnvironment()` PMREM procédural `64 px` à 2 softboxes + sol sombre) pour rendre immédiatement lisibles les reflets `Matte / Satin / Metallic`, la verrière clearcoat et les livrées sombres.

### 4.3 Coque Électrique/Magnétique d'Infusion (`energyShell`, `arwing-energy-shell-v1`)

- **Géométrie conforme fusionnée** (`1 136` tris, `3 408` sommets) issue des buckets fuselage + ailes + G-Diffusers (`buildArwingEnergyShell` dans `src/entities/ArwingRig.js`), attachée à `rollSpinPivot` avec `castShadow = false` / `receiveShadow = false`.
- **Budget zéro au repos** : `visible = false` (`+0` draw call) hors collecte ; activée (`+1` draw call) uniquement durant les `0.68 s` d'infusion d'un G-Ring (`SIM_EVENT.VFX_RING_COLLECT`).
- **Rendu & masquage structurel** : inflation normale anti-z-fighting, Fresnel de silhouette, balayage longitudinal nez → queue et filaments électromagnétiques HDR (Or = bouclier, Cyan = upgrade laser, Émeraude = réparation d'aile), avec respect strict de `aPartId` / `uPartHealth[7]`.

### 4.4 Reflets Dynamiques 360° Temps Réel (`shipReflections.js` · [ADR-0015](../adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps.md) · [Explication & Vues Debug](../explanation/reflexions-vaisseau-360.md))

- **Couverture totale de la cellule (`11` matériaux PBR)** : `rig.setEnvMap(tex, maxLod)` lie le cubemap live sur la coque (`whiteMat`), les G-Diffusers (`blueMat`, `plainBlueMat`), le châssis (`frameMat`, `slateMat`, `plainSlateMat`), les liserés (`yellowTipMat`, `redTrimMat`, `plainRedMat`), les moignons (`charredStubMat`) et la verrière clearcoat (`glassMat`) — seuls les émissifs purs `MeshBasicMaterial` restent exclus.
- **Scène proxy partagée (`0` géométrie dupliquée)** : réutilise `reflectionScene` de `waterReflections.js` (`skyMat` S1–S3, décors instanciés, 3 boss, 32 ennemis, `arwingMesh` masqué anti auto-occlusion) enrichie d'un plan d'eau biome `2` tris (`shipReflWaterFloor`, actif uniquement pendant la passe cubemap).
- **Paliers `GPU_SHIP_REFL_BUDGETS` (`shipReflectionMode` `0..4`, `F3 → GRAPHICS` `#set-ship-refl`, `?shipRefl=0..4`)** : `0` Off (Static IBL), `1` `MOBILE`/`PERFORMANCE` (`32 px` RGBA8, 1 face / 2 frames, `56 Ko`), `2` `BALANCED` (`64 px` RGBA8, 1 face / 2 frames, `224 Ko`), `3` `HIGH` (`64 px` HalfFloat, 1 face / frame, `352 Ko`), `4` `ULTRA` (`128 px` HalfFloat, 1 face / frame, `1408 Ko`).
- **Vue Debug dédiée (`F3 → SYSTEM` `#set-ship-refl-debug`, `?shipReflDebug=1|2|3`, `task play:ship-reflections`)** : Mode `1` bascule les `11` matériaux PBR en **chrome miroir pur** (`metalness 1.0`, `roughness 0.0`, restauration 1:1 sans perte) ; Mode `2` ajoute la **croix dépliée 4×3 des 6 faces cubemap** en bas à droite ; Mode `3` projette un **cube 3D englobant dans le monde 3D** autour de l'Arwing (`ship-refl-debug-3dcube-v1`, faces internes + arêtes colorées par axe X/Y/Z, `0` coût / `0` VRAM quand désactivée).
- **Reflets pyrotechniques dynamiques (Partie 2, `0` FBO / `0` DC / `0` VRAM / `0` GC)** : les `10` matériaux PBR coque (`applyShipHullExploReflection`, réutilisant `vStaticShadowPos`/`vStaticShadowNorm`) et la verrière (`applyCanopyExploReflection`) échantillonnent `SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` (`<= 48 m`, 1 slot `MOBILE`, 2 slots `BALANCED`..`ULTRA`, 3 palettes Kérosène / Nova Cyan / Boss Crimson) via `evalShipExploPbrLight()` modulé par `roughness`, `metalness` et `ambientOcclusion`.


