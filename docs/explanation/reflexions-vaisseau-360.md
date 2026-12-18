# Reflets Dynamiques 360° Arwing & Vues Debug

> **Inspecter en jeu local** : lancez **`task play:ship-reflections`** (ouvre directement le **Mode `3` — Cube 3D englobant** via `?shipReflDebug=3`), ou `task play:ship-reflections MODE=2` (croix 2D 6 faces), ou `task play:ship-reflections MODE=1` (chrome miroir isolé). En vol, le sélecteur est aussi accessible dans **`F3 → SYSTEM`** (*Ship Refl Debug View*) et le palier qualité dans **`F3 → GRAPHICS`** (*Ship Reflections*).

Ce guide explique comment **Iron Bastion** calcule les **réflexions / reflets 360° temps réel** sur les `11` matériaux PBR du vaisseau Arwing (coque + verrière), comment les explosions pyrotechniques éclairent la carlingue sans FBO supplémentaire, et comment lire précisément les **3 vues debug dédiées** (`Mode 1`, `Mode 2`, `Mode 3`). Pour les arbitrages d'architecture complets, voir [ADR-0015](../adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps.md) ; pour le comparatif direct avec les réflexions planaires de l'eau, voir [Comparaison : Réflexions Eau vs Vaisseau](./comparaison-reflexions-eau-vs-vaisseau.md).

---

## 1. Pipeline CubeMap 360° temps réel (`shipReflections.js`)

Avant [ADR-0015](../adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps.md), la coque utilisait uniquement l'IBL statique baké au démarrage sur le Secteur 1 : aucun décor, boss, ennemi ni couleur d'eau des Secteurs 2 et 3 ne se reflétait sur le chasseur.

```mermaid
flowchart LR
  WR["waterReflections.js\nScène Proxy Partagée"] -->|"prepareExternalProxyScene()\n+ shipReflWaterFloor (2 tris)\nArwing masqué (0 auto-occlusion)"| CC["CubeCamera\n1 face / pas (0..5)"]
  CC -->|"Face 5 : gl.generateMipmap()\nWebGL2 natif"| RT["WebGLCubeRenderTarget\n32 / 64 / 128 px\n56 Ko -> 1.4 Mo"]
  RT -->|"ENVMAP_TYPE_PMREM\ntextureLod(roughness)"| SHIP["11 Matériaux PBR Arwing\nCoque + Verrière Clearcoat"]
  PYRO["pyroVfx.js\n2 Slots Analytiques <= 48 m"] -->|"evalShipExploPbrLight()\n0 FBO · 0 VRAM · 0 DC"| SHIP
  RT -.->|"debugMode >= 2"| CROSS["Mode 2 : Croix 2D 4x3\n6 faces brutes HUD"]
  RT -.->|"debugMode == 3"| CUBE3D["Mode 3 : Cube 3D 7.4 m\nBackSide autour de l'Arwing"]
```

Points clés d'architecture :
- **Zéro duplication de scène** : `waterReflections.prepareExternalProxyScene()` réutilise la scène proxy low-poly existante (ciel biome, décors instanciés S1–S3, 3 boss, jusqu'à 32 ennemis). Un plan d'eau léger (`shipReflWaterFloor`, `2` triangles, attribut `position` seul) est activé uniquement durant la passe cubemap pour refléter l'océan ou le fleuve sous la carlingue (`-Y`), tandis que le proxy Arwing est masqué (**zéro auto-occlusion**).
- **Time-slicing + mipmaps matériels WebGL2 (`0` `PMREMGenerator`)** : capture complète des `6` faces uniquement au boot, changement de secteur/preset ou entrée en Photo Orbit (`0` passe ensuite tant que `simFrozen`). En vol nominal, le moteur rend **1 seule face par pas** (`0..5`) et déclenche `gl.generateMipmap(GL_TEXTURE_CUBE_MAP)` uniquement sur la face `5`. Le shader standard Three.js `0.187.0` échantillonne directement `textureLod()` selon la `roughness` de chaque panneau, évitant le coût `8.4 Mo` de `PMREMGenerator`.

| IBL Statique S1 (`Off`) — Secteur 2 Red Canyon | CubeMap 360° Live (`64 px`) — Secteur 2 Red Canyon | CubeMap 360° Live (`64 px`) — Secteur 1 Océan |
| :---: | :---: | :---: |
| ![IBL Statique S2](/images/ship-reflections/s2-canyon-off-static-ibl.webp) | ![CubeMap 64px S2](/images/ship-reflections/s2-canyon-cube64-live.webp) | ![CubeMap 64px S1](/images/ship-reflections/s1-ocean-cube64-live.webp) |

---

## 2. Les 3 Vues Debug dédiées (`?shipReflDebug=1|2|3`)

Les vues debug sont **100 % paresseuses** : quand le mode est `0` (*Off*), aucune géométrie, aucun shader debug ni aucun draw call n'est alloué (**`0` coût CPU / GPU / VRAM au repos**). Tous les objets sont libérés proprement par `dispose()`.

| Mode | Commande Taskfile | Paramètre URL / UI `F3 → SYSTEM` | Ce qui est affiché |
| :---: | :--- | :--- | :--- |
| **`0`** | `task play` | Défaut (`OFF`) | Rendu normal PBR avec livrée + `roughnessMap` aviation. |
| **`1`** | `task play:ship-reflections MODE=1` | `?shipReflDebug=1` · *Chrome Isolate* | Bascule les `11` matériaux PBR de l'Arwing en **chrome miroir pur** (`metalness = 1.0`, `roughness = 0.0`, restauration 1:1 sans perte à la sortie). Isole 100 % l'échantillonnage du cubemap + éclairs pyro sur chaque facette. |
| **`2`** | `task play:ship-reflections MODE=2` | `?shipReflDebug=2` · *Chrome + 2D Cross* | Mode `1` **+** overlay HUD `1` DC en bas à droite (`180..340 px`, ratio `4×3`) montrant les **6 faces brutes `lod=0`** du `WebGLCubeRenderTarget` dépliées en croix horizontale. |
| **`3`** | `task play:ship-reflections` *(défaut)* | `?shipReflDebug=3` · *Chrome + 3D Cube Cage* | Modes `1` + `2` **+** un **cube 3D englobant de `7.4 m` de côté** projeté directement dans le monde 3D autour de l'Arwing (`THREE.BackSide` semi-transparent + arêtes colorées par axe RGB + fil de fer cyan). |

| Mode `2` — Chrome miroir + Croix 2D 6 faces | Mode `3` — Chrome + Croix 2D + Cube 3D englobant (`7.4 m`) |
| :---: | :---: |
| ![Vue Debug Mode 2 Croix 2D](/images/ship-reflections/s1-debug-mode2-chrome-cross.webp) | ![Vue Debug Mode 3 Cube 3D Englobant](/images/ship-reflections/s1-debug-mode3-3d-cubecage.webp) |

### 2.1 Lire la Croix 2D dépliée (`Mode 2`)

L'overlay HUD (`createDebugCrossOverlay` dans `src/graphics/shipReflections.js`) découpe un quad `4` colonnes × `3` lignes et échantillonne `textureLod(uCubeMap, normalize(dir), 0.0)` avec tonemapping Reinhard + gamma `2.2` :

```text
         +---------+
         |   +Y    |   Ligne 0 : Zénith (Ciel & Soleil)
         |  (0,1)  |
+--------+---------+--------+--------+
|   -X   |   +Z    |   +X   |   -Z   |   Ligne 1 : Ceinture horizontale 360°
| (1,0)  |  (1,1)  | (1,2)  | (1,3)  |
+--------+---------+--------+--------+
         |   -Y    |   Ligne 2 : Nadir (Océan / Fleuve biome)
         |  (2,1)  |
         +---------+
```

| Case `(ligne, col)` | Face CubeMap | Direction monde GLSL (`f ∈ [-1, 1]²`) | Contenu visible en vol |
| :---: | :---: | :--- | :--- |
| `(0, 1)` | **`+Y`** | `vec3(f.x, +1.0, f.y)` | Ciel zénithal, plafond d'arches ou canopée S3 |
| `(1, 0)` | **`-X`** | `vec3(-1.0, -f.y, f.x)` | Horizon & décors côté bâbord (gauche) |
| `(1, 1)` | **`+Z`** | `vec3(f.x, -f.y, +1.0)` | Sillage & décors derrière l'Arwing |
| `(1, 2)` | **`+X`** | `vec3(+1.0, -f.y, -f.x)` | Horizon & décors côté tribord (droite) |
| `(1, 3)` | **`-Z`** | `vec3(-f.x, -f.y, -1.0)` | Couloir, arches, ennemis et boss devant le chasseur |
| `(2, 1)` | **`-Y`** | `vec3(f.x, -1.0, -f.y)` | Plan d'eau biome (`shipReflWaterFloor`) sous le fuselage |

### 2.2 Comprendre le Cube 3D Englobant (`Mode 3`)

Le Mode `3` (`createDebugWorldCube` dans `src/graphics/shipReflections.js`) replie exactement les 6 faces de la croix 2D en une **boîte cubique 3D réelle** dans la scène :

- **Position & repère** : `BoxGeometry(7.4, 7.4, 7.4)` centré à chaque frame sur `arwing.rollSpinPivot` (`_probePos`), mais **strictement aligné sur les axes du monde** (le cube ne s'incline pas quand l'Arwing fait un barrel roll — exactement comme un `samplerCube` monde WebGL2). Sa demi-hauteur (`3.7 m`) le maintient au-dessus de la surface de l'océan pour garder la face `-Y` lisible.
- **Rendu interne (`THREE.BackSide`)** : seules les parois intérieures du cube sont visibles (`alpha = 0.84`, `depthWrite = false`, `renderOrder = 55`), ce qui permet d'orbiter en **Mode Photo (`P`)** tout autour du chasseur tout en voyant à travers les parois avant ce que reflètent les parois arrière.
- **Échantillonnage 1:1** : le vertex shader transmet la coordonnée locale `vCubeDir = position` et le fragment shader échantillonne `textureLod(uCubeMap, normalize(vCubeDir), 0.0)` — **exactement la même direction 3D** que le vecteur réfléchi utilisé par la coque chrome à l'intérieur du cube.
- **Code couleur RGB des bordures d'axes** (contour `edge2 > 0.965` + fil de fer cyan `EdgesGeometry` en `renderOrder = 56`) :
  - **Rouge-corail (`±X`)** : faces gauche / droite (bâbord / tribord).
  - **Vert-émeraude (`±Y`)** : faces haut / bas (ciel / océan).
  - **Bleu-cyan (`±Z`)** : faces avant / arrière (couloir / sillage).

> [!TIP]
> **Vérifier un reflet en 5 secondes** : lancez `task play:ship-reflections`, appuyez sur **`P`** (Mode Photo), puis orbitez autour de l'Arwing. Tout objet (pilier pétrolier, falaise, soleil, eau) visible sur une paroi interne du cube 3D doit apparaître au **point miroir exact** sur la facette chrome opposée de la coque et correspondre à la case homologue dans la croix 2D en bas à droite.

---

## 3. Reflets Analytiques PBR d'Explosions Pyro (`0` FBO / `0` VRAM)

Pour éviter de rendre les sprites pyrotechniques dans le cubemap 6 faces (coût fillrate trop élevé sur mobile TBDR), les éclairs d'explosions proches (`<= 48 m`) utilisent un canal analytique PBR dédié (`SHARED_SHIP_EXPLO_LIGHT_UNIFORMS` dans `src/graphics/pyroVfx.js`) :

- **Zéro allocation, zéro pass supplémentaire** : `2` slots analytiques (`1` slot sur `MOBILE`/`PERFORMANCE`, `2` slots sur `BALANCED`..`ULTRA`), mis à jour sans GC dans `commitTopExplosionLights()`, couvrant les `3` palettes pyro (**Kérosène ambre-or**, **Nova Cyan**, **Boss Crimson**).
- **Évaluateur PBR `evalShipExploPbrLight()`** : early-out immédiat hors explosion, Fresnel Schlick `F0 = mix(0.04, albedo, metalness)` et lobe spéculaire gouverné par `material.roughness` — injecté sur les `10` matériaux PBR coque (réutilisant `vStaticShadowPos` / `vStaticShadowNorm` existants, `0` varying ajouté) et sur la verrière clearcoat `glassMat` (`roughness = 0.06`). `hdrCyanMat` (`MeshBasicMaterial`) reste intouché.

| Explosion Kérosène proche tribord — Reflet ambre-or sur coque & verrière | Explosion Nova Cyan proche tribord — Reflet cyan sur coque & verrière |
| :---: | :---: |
| ![Reflet Pyro Kérosène Coque](/images/ship-reflections/s1-pyro-kerosene-hull.webp) | ![Reflet Pyro Nova Cyan Coque](/images/ship-reflections/s1-pyro-nova-cyan-hull.webp) |

---

## 4. RoughnessMap Aviation, IBL Studio Hangar & Paliers `GPU_SHIP_REFL_BUDGETS`

La perception métallique réaliste repose autant sur la variation micro-surfacique que sur la résolution du cubemap :
- **`roughnessMap` ORMH & `normalMap` panneaux (`w1-*.ibtx`)** : le canal G de `arwingWhiteOrmhMap` (`[0.78..1.0]`) et `arwingBlueOrmhMap` (`[0.74..1.0]`) module la brillance par panneau et matifie les joints de tôle, complété par des `normalMap` tangentes rectilignes (panneaux, trappes, rivets, nervures) dérivées du même champ de hauteur.
- **Upgrade PBR AAA Arwing MK-IV (`#152`)** : `whiteMat` & `blueMat` passent en `MeshPhysicalMaterial` (`clearcoat` double-lobe modulé par `shipFinish` : `MATTE=0`, `SATIN=0.90/0.05`, `METALLIC=1.0/0.03`) en `HIGH`/`ULTRA` uniquement (repli `MeshStandardMaterial` sur `MOBILE`/`PERFORMANCE`) ; verrière `glassMat` F-22 (`metalness 0.48`, `iridescence 1.0`, `IOR 1.62`, `240–520 nm`, `0` extra programme) ; `frameMat`/`slateMat` en titane/gunmetal usiné brossé CC0 (`Metal032`, `14.6 Ko` WebP `256²` / `4.4 Ko` `-lite`, placeholders `1×1` zéro recompilation) ; chauffe thermique tuyère `uBoostHeat` couplée 0-GC à `triPlumeUniforms.uBoostMix` (`+0` DC).
- **IBL Studio Hangar (`shipPreview.js`)** : PMREM studio `64 px` généré paresseusement à l'ouverture de l'onglet `SHIP` pour éclairer fidèlement les finitions métalliques et la verrière dans le Hangar 3D.

| Mode (`?shipRefl=`) | Preset par défaut | Résolution | Cadence | Format | VRAM (`6` faces + mips + D24) |
| :---: | :--- | :---: | :---: | :---: | :---: |
| `0` | — *(manuel)* | Off | — | Static IBL | `0 Ko` |
| `1` | `MOBILE`, `PERFORMANCE` | `32×32` | 1 face / 2 frames | `RGBA8` | **`56 Ko`** |
| `2` | `BALANCED` | `64×64` | 1 face / 2 frames | `RGBA8` | **`224 Ko`** |
| `3` | `HIGH` | `64×64` | 1 face / frame | `RGBA16F`\* | **`352 Ko`** |
| `4` | `ULTRA` | `128×128` | 1 face / frame | `RGBA16F`\* | **`1408 Ko`** |

_\* Repli automatique `RGBA8` si `EXT_color_buffer_float` est absent._

![Hangar 3D Studio IBL](/images/ship-reflections/hangar-studio-ibl.webp)

### Sondes & Benchmarks associés
- `task probe:ship-reflections` : sonde formelle WebGL2 (`12` captures PNG S1–S3, Modes Debug `1`/`2`/`3`, Pyro Kérosène + Nova Cyan, `MOBILE 32 px`, UI `#set-ship-refl`, Hangar Studio IBL + screencast H.264).
- `task perf:ship-reflections` : benchmark A/B `Off` vs `On` sur les 4 paliers actifs (`MOBILE` → `ULTRA`).
- `task audit:gpu` : verrouille la VRAM 6 faces (`owner: 'shipReflections'`), le plafond `<= 95` programmes compilés et `0` doublon GLSL.
