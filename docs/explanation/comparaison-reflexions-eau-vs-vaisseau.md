# Comparaison : Réflexions Surfaces d'Eau vs Reflets Vaisseau (Arwing)

> **Voir les deux systèmes en jeu** :
> - **Eau (Planar 2D)** : `task play:water-reflections` (`?waterReflDebug=1`) · détails dans [Contact-Hardening & Contact Eau](./reflexions-eau-clapotis-contact.md) et [Optimisation Eau S3](./reflexions-eau-s3-optimisation.md).
> - **Vaisseau (CubeMap 360° + Pyro)** : `task play:ship-reflections` (`?shipReflDebug=3`) · détails dans [Reflets 360° Arwing & Vues Debug](./reflexions-vaisseau-360.md) et [ADR-0015](../adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps.md).

Cette page compare les deux moteurs de **réflexions / reflets temps réel** d'**Iron Bastion** : celui des **surfaces d'eau** (océan S1, fleuve S2, Amazone S3 — `src/graphics/waterReflections.js`) et celui du **vaisseau joueur Arwing** (coque + verrière — `src/graphics/shipReflections.js` + `src/graphics/pyroVfx.js`). Elle explique **pourquoi** deux stratégies distinctes ont été retenues, **ce qui les rapproche** (scène proxy mutualisée à zéro duplication) et **ce qui les éloigne**.

---

## 1. Motivation physique & géométrique : pourquoi deux méthodes ?

C'est la **géométrie du réflecteur** qui impose la technologie de capture :

1. **Surfaces d'eau (`y = waterY`) → Planar Reflection 2D** :
   - Toute la surface réfléchissante appartient à **un unique plan horizontal infini** (normale moyenne `+Y`).
   - Une seule caméra virtuelle miroir placée sous le plan (`y' = 2·waterY - y`) produit un reflet **géométriquement exact** pour tout l'écran en une seule passe : parallaxe vraie et contact au millimètre entre un pilier, un boss ou l'Arwing et son reflet sur l'eau.
2. **Coque & verrière Arwing → CubeMap 360° time-slicé + canal Pyro analytique** :
   - L'Arwing est un **volume 3D convexe et mobile** (roulis, tangage, barrel roll, `11` matériaux PBR) dont les normales pointent dans **toutes les directions (`4π` sr)** simultanément.
   - Une caméra miroir planaire ne peut pas résoudre une surface courbe multi-facettes : un **CubeMap 6 faces (`±X/±Y/±Z`)** centré sur `arwing.rollSpinPivot` capture l'environnement 360° complet (ciel, eau, décors, boss, ennemis), complété par un canal analytique `0`-FBO pour les explosions pyrotechniques proches (`<= 48 m`).

```mermaid
flowchart TB
  PROXY["Scène Proxy Low-Poly Mutualisée\nreflectionScene · waterReflections.js\nCiel + Décors S1..S3 + 3 Boss + 32 Ennemis\nContrat GPU_PASS_CONTRACTS.waterRefl <= 25k tris"]

  PROXY -->|"Passe Eau :\narwingMesh VISIBLE\nshipReflWaterFloor MASQUÉ"| WCAM["Caméra Miroir Planaire\ny' = 2·waterY - y"]
  WCAM --> WRT["RT 2D RGBA8\n256x144 / 320x180 / 384x216"]
  WRT --> WBLUR["Pyramide Flou Contact-Hardening\nblurMidRT + blurFarRT"]
  WBLUR --> OCEAN["oceanMat (Surface Eau)\nProjection 2D + Vagues + Fresnel IOR 1.333\n+ SHARED_EXPLO_LIGHT_UNIFORMS"]

  PROXY -->|"Passe Vaisseau (0 re-sync CPU) :\narwingMesh MASQUÉ (0 auto-occlusion)\nshipReflWaterFloor VISIBLE (2 tris)"| SCAM["CubeCamera 360°\nTime-slicée 1 face / pas (0..5)"]
  SCAM -->|"Face 5 : gl.generateMipmap()\nWebGL2 natif (0 PMREMGenerator)"| SRT["WebGLCubeRenderTarget\n32 / 64 / 128 px · 56 Ko..1.4 Mo"]
  SRT --> SHIP["11 Matériaux PBR Arwing\ntextureLod(reflect, roughness)\n+ SHARED_SHIP_EXPLO_LIGHT_UNIFORMS"]
```

---

## 2. Tableau comparatif complet

| Axe | Surfaces d'Eau (`waterReflections.js`) | Vaisseau Arwing (`shipReflections.js` + `pyroVfx.js`) |
| :--- | :--- | :--- |
| **Techno de capture** | **Planar Reflection 2D** : 1 caméra virtuelle miroir sous le plan `y = waterY` (base main droite `det = +1`, clipping sous-marin) | **CubeMap 360° temps réel (`WebGLCubeRenderTarget`)** : `CubeCamera` 6 directions `±X/±Y/±Z` centrée sur `arwing.rollSpinPivot` |
| **Projection / Échantillonnage** | **Projectif écran 2D** (`uWaterReflMatrix * worldPos` → UV 2D perturbés par les normales de vagues Gerstner/capillaires) | **Directionnel 3D infini** (`reflect(-V, N)` → `textureLod(envMap, dir, roughnessToMip)` via `ENVMAP_TYPE_PMREM` natif Three.js `0.187.0`) |
| **Parallaxe & Contact** | **Exacte** : un pilier, une rive ou l'Arwing touche son reflet pile à `y = waterY` | **Approximative (infini local)** : fidèle pour ciel, eau, arches, boss et ennemis ; léger décalage si objet collé à `< 3 m` |
| **RenderTargets & Format** | **4 RTs 2D `RGBA8`** (`renderTarget` + `blurMidRT`, `blurFarTmpRT`, `blurFarRT`) : `256×144` (`BALANCED`), `320×180` (`HIGH`), `384×216` (`ULTRA`) | **1 seul RT Cube** (`6` faces + mipmaps matériels + D24) : `32 px RGBA8` (`MOBILE`/`PERF`), `64 px RGBA8` (`BALANCED`), `64 px RGBA16F` (`HIGH`), `128 px RGBA16F` (`ULTRA`) |
| **Budget VRAM** | `0 Ko` (`MOBILE`/`PERF` Off) → `~350..800 Ko` (`BALANCED`..`ULTRA`) | **`56 Ko`** (`MOBILE` actif) → `224 Ko` (`BALANCED`) → `352 Ko` (`HIGH`) → `1408 Ko` (`ULTRA`) |
| **Cadence (Amortissement)** | Tout le plan en **1 passe** : `Off` (`MOBILE`), `1/2` frame (`BALANCED`), `1/1` frame (`HIGH`/`ULTRA`) + passes de flou pyramide | **Time-slicé 1 face / pas** (`0..5`, cycle `6` faces : `1/2` frame en `MOBILE`/`BALANCED`, `1/1` en `HIGH`/`ULTRA`) + **`0` passe** figé en Photo Orbit |
| **Flou / Rugosité (Roughness)** | **Contact-Hardening multi-échelle** : mélange `uWaterReflMap` (net au contact) → `Mid` → `Far` (flou progressif) + 3-tap capillaire calibré par biome (`ocean`/`canyon`/`amazon`) | **Mipmaps matériels WebGL2** (`gl.generateMipmap` sur face `5` uniquement, `0` `PMREMGenerator` `8.4 Mo`) + `roughnessMap` ORMH aviation + finitions `MATTE`/`SATIN`/`METALLIC`/`Clearcoat` |
| **Optique / Matériau** | Diélectrique pur eau (`IOR ≈ 1.333–1.34`, `F0 ≈ 0.0204`), Fresnel Schlick atténué par turbidité/clapotis + SSS crêtes de vagues | Métal + diélectrique + vernis (`11` matériaux PBR : `F0 = mix(0.04, albedo, metalness)`, verrière clearcoat `roughness = 0.06`) |
| **Politique `MOBILE` (Mali-G610)** | **Planar OFF** (`0 Ko`, `0 DC`) : repli analytique ciel + Fresnel + reflets pyro analytiques (trop coûteux en fillrate plein écran) | **Actif dès `MOBILE`** (`32 px` Eco, `56 Ko`, 1 face / 2 frames) : surface projetée réduite (chasseur `3–12 %` écran) + budget VRAM minuscule |
| **Explosions Pyro** | **Analytique 0-FBO** : `SHARED_EXPLO_LIGHT_UNIFORMS` (`uExploPosRad[2]`/`uExploCol[2]`, `evalExploSurfaceLight`) dans `oceanMat` | **Analytique 0-FBO** : `SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` (`<= 48 m`, 1 slot `MOBILE`, 2 slots `BALANCED`..`ULTRA`, `evalShipExploPbrLight`) sur `10` matériaux coque + verrière |
| **Occultation Spéculaire Soleil** | **Double masque `0` RT (`WATER_SPECULAR_OCCLUSION_SPEC`)** : `evalDirectSunVisibility` (`0.0` en ombre pleine) × `evalWaterPlanarSunOcclusion(planarRefl.objMask)` coupe les glints GGX fantômes derrière les décors sur `œil → eau → soleil` ; `indirectSpecular` découplé de l'ombre nuageuse. *(Compromis `MOBILE`/`PERF` : planar Off → seule l'ombre statique `26°` masque, bande `10.97°–26°` résiduelle assumée pour budget TBDR.)* | **Couplage ombre/IBL (`SPECULAR_OCCLUSION_SPEC`)** : `evalDirectSunVisibility` coupe `directSpecular` + `clearcoatSpecularDirect` à `0.0` sous pont/oilrig et module `indirectSpecular` / `clearcoatSpecularIndirect` (`mix(0.52, 1.0, vis)`). *(Compromis cubemap : face soleil figée `6–12` frames atténuée à `≤ 52 %`, `uSunDiscScale` préservé pour Mode Debug 3.)* |
| **Vues Debug dédiées** | `?waterReflDebug=1` (`task play:water-reflections`) : buffer 2D brut plein écran (+ `?waterPenDebug=1` rides & pénétration) | `?shipReflDebug=1\|2\|3` (`task play:ship-reflections`) : `1` Chrome isolé, `2` +Croix 2D 6 faces, `3` +Cube 3D englobant `7.4 m` |
| **Compromis principal** | Parallaxe & contact irréprochables, mais limité à un seul plan et désactivé sur `MOBILE` | Marche à 360° sur surfaces courbes dès `MOBILE`, mais latence `6–12` frames entre faces opposées et box-filter mipmap vs convolution GGX complète |

---

## 3. Ce qui les rapproche (Mutualisation & Disciplines communes)

1. **Scène proxy 100 % partagée (`0` géométrie dupliquée)** : `shipReflections.js` appelle `waterReflections.prepareExternalProxyScene()`. Si la passe eau vient de synchroniser les matrices des décors instanciés, boss et 32 ennemis sur le même `(simTime, level, waterY)`, le coût CPU de synchronisation pour le vaisseau est **strictement nul**.
2. **Contrat de géométrie strict (`GPU_PASS_CONTRACTS.waterRefl`)** : la scène proxy est plafonnée à `<= 25 000` triangles et aux seuls attributs `['position', 'normal', 'aReflColor']`, vérifié en CI par `task audit:gpu`.
3. **Explosions Pyro 100 % analytiques (`0` FBO / `0` draw call / `0` GC)** : ni la passe eau ni le cubemap vaisseau ne re-rendent les particules volumétriques pyro (trop lourdes en overdraw). Les deux consomment des uniforms partagés pré-alloués mis à jour dans `pyroVfx.js` (`commitTopExplosionLights`).
4. **Gouvernance SSOT & Zero-Leak** : budgets centralisés dans `src/core/gpuBudgets.js`, suivi VRAM exhaustif dans `src/graphics/vramAudit.js`, clés de cache shaders explicites (`0` programme dupliqué) et compatibilité complète avec le Mode Photo 360° (`P`).

---

## 4. Ce qui les éloigne (Spécialisations)

1. **Les deux bascules inversées sur la scène proxy** :
   - **Passe Eau** : `arwingMesh` est **visible** (on veut voir le chasseur se refléter dans l'eau), et `shipReflWaterFloor` est **masqué** (l'eau ne se reflète pas dans elle-même).
   - **Passe Vaisseau** : `arwingMesh` est **masqué** (zéro auto-occlusion), et `shipReflWaterFloor` (`2` triangles, shader biome léger) est **visible** pour refléter l'océan ou le fleuve sous les ailes (`-Y`).
2. **Contrôle de la rugosité (Contact-Hardening vs Mipmaps PBR)** :
   - L'eau a besoin d'un flou qui dépend de la **distance au point de contact** (`d = 0` net au pied d'un pilier, flou au loin) → pyramide de 3 textures 2D pré-floutées (`Mid`/`Far`) interpolées dans `oceanMat`.
   - L'Arwing a besoin d'un flou qui dépend de la **rugosité du matériau local** (`roughness 0.06` sur la verrière vs `0.65` sur un panneau mat) → `gl.generateMipmap` matériel WebGL2 échantillonné via `textureLod(envMap, reflectVec, roughnessToMip)`.
3. **Stratégie `MOBILE` opposée** :
   - L'eau occupe jusqu'à `50 %` des pixels de l'écran et le rendu planaire + pyramide de flou sature la bande passante TBDR du Mali-G610 → **désactivé** sur `MOBILE`/`PERFORMANCE` (`waterReflectionMode = 0`).
   - Le CubeMap vaisseau en `32 px` Eco (`RGBA8`, 1 face / 2 frames) ne pèse que **`56 Ko`** de VRAM et s'applique uniquement sur les pixels du chasseur → **actif par défaut dès `MOBILE`** (`shipReflectionMode = 1`).

---

## 5. Comparaison visuelle : Rendu live & Vues Debug

| Eau — Rendu Planaire S1 (`320×180` + Contact-Hardening) | Vaisseau — CubeMap 360° Live S1 (`64 px` + `roughnessMap`) |
| :---: | :---: |
| ![Reflets Eau S1 Live](/images/water/cgx-01-s1-vol-after.webp) | ![Reflets Arwing S1 Live](/images/ship-reflections/s1-ocean-cube64-live.webp) |

| Vue Debug Eau — Buffer Planaire 2D (`?waterReflDebug=1`) | Vue Debug Vaisseau — Cube 3D Englobant + Croix 2D (`?shipReflDebug=3`) |
| :---: | :---: |
| ![Debug Eau Buffer 2D](/images/water/cgx-00-s1-debug-blur-after.webp) | ![Debug Vaisseau Cube 3D](/images/ship-reflections/s1-debug-mode3-3d-cubecage.webp) |
