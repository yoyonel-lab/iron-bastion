# Hydrodynamique : Eau, Sillages, Colliers & Éclaboussures

Architecture bout-en-bout des **interactions eau** dans **Iron Bastion** : détection physique déterministe (`60 Hz`), événements outbox sans drift replay, rendu WebGL2 zéro-allocation (océan GGX, colliers d'obstacles, sillages en V Arwing & ennemis, embruns billboards, gerbes multi-nappes), synthèse hydro-acoustique WebAudio (`playWaterSplash`) et vérification formelle in-game `F4`.

> [!TIP]
> **Cliquer sur n'importe quelle capture** de cette page (ou du portail) pour l'ouvrir en **grand format plein écran** (zoom `1:1` et navigation `← / →`).
>
> **Tester en direct** : [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md) · Sonde WebGL2 : `task probe:water` · Overlay physique eau en jeu : touche **`F4`**.

---

## 1. Architecture Physique → Outbox → Rendu & Audio

```mermaid
flowchart LR
  subgraph SIM["Physique 60 Hz (Déterministe · 0 Three.js)"]
    WS["src/core/waterSurface.js<br/>getAmazonRiverBounds · isOverWater<br/>computeSplashProfile · computeWakeSpeedProfile"]
    TRIG["Déclencheurs Simulation<br/>Débris · Ennemis · Crash Arwing<br/>Boss S1 / S2 / S3"] --> WS
    WS -- "SIM_EVENT.VFX_WATER_SPLASH<br/>SIM_EVENT.AUDIO_WATER_SPLASH" --> OUT["src/core/outbox.js<br/>Ring Buffer (+0 drift replay)"]
  end

  subgraph CONS["Consommateur & Routage (src/app/outboxConsumer.js)"]
    OUT --> AUD["AudioEngine -> SoundEngine.js<br/>playWaterSplash() 3 couches<br/>Throttle 80 ms + spatialisation"]
    OUT --> VFX["src/graphics/waterVfx.js<br/>24 gerbes multi-nappes<br/>+ 24 anneaux d'écume coaxiaux"]
    OUT --> F4["src/graphics/waterFootprintDebug.js<br/>Jauge F4 : Magenta 1:1 / Cyan / Jaune"]
  end

  subgraph SURF["Rendu Surface & Sillages Continus (0 GC/frame)"]
    ENV["src/graphics/environment.js<br/>ocean-ggx-v4-refl (S1/S2/S3)"]
    REFL["src/graphics/waterReflections.js<br/>Planar 1/4-res lazy proxies<br/>Off / Half-Rate / Full-Rate"]
    PEN["src/graphics/waterPenetration.js<br/>Stencil 1-bit + GreaterDepth<br/>Rooster-Tail 82° + Rides oceanMat"]
    COL["src/graphics/waterShaders.js<br/>Colliers obstacles + Waterline AO"]
    WAKE["src/graphics/waterVfx.js<br/>V-Wake Arwing (1 call)<br/>enemyWakeInst 24 slots (1 call)<br/>Embruns billboards 96 slots (1 call)"]
    REFL --> ENV
    PEN --> ENV
  end
```

---

## 2. Cartes Procédurales Eau (`oceanNormalMap` & `oceanFoamMap`)

Tous les effets hydrodynamiques (océan, colliers d'obstacles, sillages Arwing/ennemis, embruns, gerbes et anneaux d'impact) échantillonnent **deux `DataTexture` `256×256` RGBA8** générées au boot dans [src/graphics/textures.js](../../src/graphics/textures.js) (`512 Ko` VRAM total) :

- **`oceanNormalMap`** : houle + clapot FBM convertis en normales tangentes par filtre Sobel.
- **`oceanFoamMap`** : pack 4 canaux dédié aux VFX eau (`R` = dentelle cellulaire Worley, `G` = écume fine haute fréquence, `B` = houle / crête, `A` = brume radiale pour billboards).

<WaterMapsGallery />

---

## 3. Surface Eau Multi-Biomes (`ocean-ggx-v4-refl`), Réflexions Planaires & Géométrie SSOT

La surface d'eau ([src/graphics/environment.js](../../src/graphics/environment.js)) combine normales bi-couches, spéculaire **GGX**, optique de Fresnel diélectrique (`IOR 1.333–1.34`, `F0 = 0.0204`), diffusion sous-surfacique de crête (*wave-crest SSS*), réflexions planaires 1/4-res ([src/graphics/waterReflections.js](../../src/graphics/waterReflections.js)) et transitions fluides entre les 3 secteurs (`uBiomeMix`, `uJungleMix`) :

| Secteur | Plan d'eau (`y`) | Rendu & optique eau | Détection eau SSOT ([src/core/waterSurface.js](../../src/core/waterSurface.js)) |
| :--- | :---: | :--- | :--- |
| **S1 — Archipel Offshore** | `y = 0 m` | Océan agité (`roughness 0.42`, `coherence 0.72`, `distort 0.068`, `blur 2.4 tx`), route solaire GGX | `getWaterSurfaceFactor = 1.0` sur tout le couloir |
| **S2 — Red Canyon** | `y = 0 m` | Fleuve limoneux turbide (`roughness 0.64`, `coherence 0.62`, `distort 0.058`, `blur 2.0 tx`) | `getWaterSurfaceFactor = 1.0` sur tout le chenal |
| **S3 — Amazonie Guyane** | `y = 14 m` (`plateauY`) | Fleuve tanique sombre (`roughness 0.54`, `coherence 0.68`, `distort 0.032`, `blur 1.3 tx`), reflets canopée atténués (`F0 = 0.0204`) | `getAmazonRiverBounds(z)` : `center = 7.5 sin(0.014z) + 3.5 cos(0.031z)`, `halfWidth = 15.5 + 2.2 sin(0.043z)` — coupe automatiquement sillages/splashes au-dessus des berges (`isOverWater`) |

### 3.1 Réflexions Planaires 1/4-res sur Proxies Fusionnés (`waterReflections.js`)

Plutôt qu'un SSR ray-marché coûteux et troué sous les ponts/arches, [src/graphics/waterReflections.js](../../src/graphics/waterReflections.js) rend une **caméra miroir directe à base droite (`det = +1`)** — 100 % compatible roulis `6-DOF` et `PHOTO ORBIT 360°` sans inversion de winding — vers un `WebGLRenderTarget` basse résolution :

- **Proxies compacts paresseux (`1` draw call / type de décor)** : géométries fusionnées par secteur construites uniquement à la demande (`position` Float32, `normal` Int8 normalisé, `aReflColor` Uint8 normalisé), excluant les particules transparentes et les rives externes S3 (`|x| > 42`). Inclut ciel live, décors/obstacles, ennemis proches, Arwing et Boss S1–S3 ; exclut délibérément les tirs/explosions émissifs.
- **Reprojection matricielle & 3-tap blur anisotrope** : `oceanMat` projette chaque pixel via `uWaterReflMatrix * vWorldPos` (zéro glissement sur les frames sautées en Half-Rate) et applique un flou 3 taps orienté par la normale des vagues capillaires.
- **Paliers par preset (`waterReflectionMode`, réglable via `F3` `#set-water-refl` et inspectable via `?waterReflDebug=1`)** :
  - `0` — **Off (IBL + SSS)** : `MOBILE`, `PERFORMANCE` (`0 Ko` RT, `0` DC, `0 ms` boot).
  - `1` — **Planar Half-Rate (`256×144`, 1 frame/2, full-rate en Photo Mode)** : `BALANCED`.
  - `2` — **Planar Full-Rate** : `HIGH` (`320×180`), `ULTRA` (`384×216`).
- **Validation dédiée** : `task play:water-reflections` (`?waterReflDebug=1`), `task probe:water-reflections` (sonde formelle WebGL2), `task perf:water-reflections` (benchmark Vulkan A/B), sélecteur F3 `#set-water-debug` et section *Water Passes* dans le Profiler `F2`.

### 3.2 Pénétration d'Objets & Pseudo-Réfraction Sous-Marine (`waterPenetration.js`, `0` FBO)

Lorsqu'un **débris ennemi/vaisseau** coule ou que l'Arwing plonge une pointe d'aile sous `waterY` en inclinaison `~82°` ([src/graphics/waterPenetration.js](../../src/graphics/waterPenetration.js)), 4 micro-couches sans copie FBO prennent le relais (`0` DC au repos) :

1. **Masque Stencil 1-bit + Passe `GreaterDepth`** : `oceanMesh` (`renderOrder = 10`, bonus Early-Z) n'active `stencilWrite = true` (`DEPTH24_STENCIL8` sur `hdr_main`, `+0 Ko` VRAM) que lorsqu'au moins un objet est immergé ; `submergedMat` (`stencil == 1` + `GreaterDepth`, zéro X-ray derrière les opaques) rend la silhouette immergée avec ondulation Snell progressive (`0` décalage à `depth = 0`), absorption **Beer-Lambert** par biome (S1 turquoise `4.2 m`, S2 limon ocre `2.1 m`, S3 tanin sombre `2.4 m`), caustiques bi-couches et ménisque d'écume.
2. **Lame *Rooster-Tail* (aile 82°)** : ruban courbe vertical au point de coupe `(cutX, waterY, cutZ)` (`1` DC actif, `0` au repos) + spray injecté dans `mistInst` (`+0` DC).
3. **Drag hydrodynamique, inertie Boss & Boil débris** ([src/gameplay/combatSystem.js](../../src/gameplay/combatSystem.js)) : à l'entrée dans l'eau (`isOverWater()` — évite le freinage sur les berges sèches S3), les fragments légers freinent fortement (`vel.y *= 0.24`, gravité sous-marine `4.8 u/s²`) tandis que les sous-pièces et éclats de noyau Boss (`34.0 u/s²` en vol, TTL `3.4–4.4 s`) déclenchent un splash massif (`density = 1.28`) et plongent avec inertie (`vel.y *= 0.40`, `9.5 u/s²`) jusqu'à `-4.3 m` sous un bouillonnement de cavitation (`+0` DC, `0` drift replay).
4. **Rides analytiques `uWaterRipples[4]` dans `oceanMat`** : déforment localement `wnCachedOcean` (reflets planaires + spéculaire GGX), court-circuitées à `0` ALU au repos (`activeRipples == 0`) et sur `MOBILE` (gain net Mali-G610 `-7.0 %` `gpuTotalMs` combiné au bonus Early-Z de `oceanMesh.renderOrder = 10`). Inspectable en fausses couleurs (profondeur Beer-Lambert + heatmap rides) via `task play:water-penetration` (`?waterPenDebug=1`), le sélecteur F3 `#set-water-debug`, la sonde `task probe:water-penetration` et le Profiler `F2`.
5. **Grille métrique `4 m × 4 m` anti-aliasée analytiquement (`?waterPenDebug=1`)** : plutôt qu'un `smoothstep` fixe en espace monde (générateur de Moiré dès que le footprint pixel dépasse l'épaisseur de ligne aux angles rasants), `evalWaterPenDebugColor` s'appuie sur le module partagé [src/graphics/analyticalGrid.js](../../src/graphics/analyticalGrid.js) (`evalGridDeriv` via dérivées anisotropes L2 `dFdx`/`dFdy` + `evalPristineGrid` par intégrale boîte périodique float32-safe `fract(uv + 0.5*w)`). Passé la limite de Nyquist (`deriv >= 1.0`), le filtre converge analytiquement vers la densité surfacique exacte `2w - w²` (`RMS = 0.000000`, zéro Moiré), couplé au brouillard horizon linéaire `USE_FOG` dans [src/graphics/environment.js](../../src/graphics/environment.js).

| S1 — Océan Offshore GGX | S2 — Rivière Red Canyon | S3 — Fleuve Miroir Amazonie |
| :---: | :---: | :---: |
| ![Océan S1 GGX](/images/water/s1-ocean-ggx.webp) | ![Rivière Red Canyon S2](/images/water/s2-canyon-river.webp) | ![Fleuve Amazonie S3](/images/water/s3-amazon-mirror.webp) |

---

## 4. Sillages Rasants (`V-Wake`), Embruns & Ennemis (`waterVfx.js`)

### 4.1 Arwing MK-IV : Double Ruban V-Wake & Embruns aux Saumons d'Aile

En vol rasant (**`alt ≤ 7.8 u`**, pic d'intensité à `1.6 u`), [src/graphics/waterVfx.js](../../src/graphics/waterVfx.js) anime deux systèmes couplés à la position 3D réelle des saumons d'aile (roulis, tangage et perte d'aile pris en compte, figés en Mode Photo) :

1. **Double ruban V-Wake (`1` draw call)** : géométrie paramétrique (`buildTwinWakeGeometry`) traçant deux lames d'écume blanche (`bladeCore` à `u = 0.20`), un sillon interne sombre (`troughShadow`) et une traînée en dentelle (`oceanFoamMap.r/g`) qui dérive avec `uScrollZ`.
2. **Pool d'embruns volumétriques (`96` billboards caméra, `1` draw call, `0` au repos)** : particules d'écume projetées vers l'extérieur selon l'inclinaison de l'aile basse, silencieuses en stationnaire Boss Phase 2 ou au-dessus des berges S3.
3. **Réception d'ombres portées ISO colliers** : les 5 passes dynamiques (`wakeMesh`, `enemyWakeInst`, `mistInst`, `splashColInst`, `splashRingInst`) échantillonnent `evalStaticShadowFactor()` (`mix(0.55, 1.0, s)`) de façon strictement ISO avec les colliers d'écume statiques ([static-shadows.md](./static-shadows.md), verrouillé par [src/core/shadowPolicy.js](../../src/core/shadowPolicy.js)).

Les dimensions et l'opacité suivent `computeWakeSpeedProfile(forwardSpeed)` ([src/core/waterSurface.js](../../src/core/waterSurface.js)) :

| Régime de vol | Vitesse (`u/s`) | Intensité | Largeur (`widthMul`) | Hauteur (`heightMul`) | Longueur (`lengthMul`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Stationnaire / Boss Hover** | `≤ 4` | `0.00` (coupé) | `0.00` | `0.00` | `0.00` |
| **Aérofrein (Brake)** | `34` | `0.50` | `0.69` | `0.62` | `0.68` |
| **Croisière (Cruise)** | `72` | `1.00` | `1.00` | `1.00` | `1.00` |
| **Turbo Boost** | `126` | `1.35` | `1.44` | `1.54` | `1.46` |

### 4.2 Sillages Ennemis Unifiés (`enemyWakeInst`)

Un unique `InstancedMesh` **`enemyWakeInst` (`24` slots, `1` draw call max, `0` au repos)** projette strictement à l'horizontale sur le plan d'eau (zéro clipping au roulis) les sillages de toutes les classes proches de l'eau :

- **Surface permanents** : `skimmer` (`halfSpan 1.45`, `len 14.5`), `crawler` (`1.95 / 15.5`), `piranha` (`1.85 / 15.0`).
- **Aériens rasants (`alt ≤ 6.5 u`, pic `1.4 u`)** : `xfoil`, `interceptor`, `frigate`, `gunship`, `wasp`, `cayman`.

| Sillage V-Wake Arwing rasant (`alt = 3.6 u`) | Embruns asymétriques aile basse en roulis |
| :---: | :---: |
| ![Arwing V-Wake rasant S1](/images/water/s1-arwing-vwake.webp) | ![Embruns asymétriques en virage S1](/images/water/s1-arwing-bank-spray.webp) |

---

## 5. Colliers d'Écume Obstacles & Boss (`waterShaders.js`)

Tous les obstacles ancrés ou flottants (`seastack`, `oilrig`, `bastion`, `canyoncliff`, `butte`, `bridge`, `boulder`, `islet`, `snag`, `carbet`, `raft`, `junglearch`, cascades, coque `IronBastionBoss`) utilisent `createRadialCollarGeometry` + `createWaterCollarMaterial` ([src/graphics/waterShaders.js](../../src/graphics/waterShaders.js)) :

- **Projection horizontale anti-clipping (vertex shader)** : chaque sommet de collier est verrouillé sur `waterLevelY + 0.09` (`0 m` en S1/S2, `14 m` sur le plateau S3), empêchant tout Z-clipping même lorsque radeaux, pirogues ou boss en naufrage tanguent.
- **Rendu multicouche (fragment shader)** : halo turquoise peu profond (`uShallowColor`), double onde déferlante concentrique animée (`wPhaseA/B`), étirement aval dans le courant (`vDownstreamBias * uCurrentStretch`), **Waterline AO interne** (assombrissement de contact coque/eau) et fondu anti-popping `IGN 240–306 m` à `+0` draw call sur les batches instanciés.

| Collier de coque *Iron Bastion* (S1) | Collier anti-clipping radeau/îlot (S3) |
| :---: | :---: |
| ![Collier Iron Bastion S1](/images/water/s1-boss-collar.webp) | ![Collier radeau Amazonie S3](/images/water/s3-raft-collar.webp) |

---

## 6. Éclaboussures 1:1 (`Splashes`), Physique & Boss S1–S3

### 6.1 Équation Physique `computeSplashProfile` & Enveloppe Temporelle SSOT

Chaque entrée dans l'eau (débris ennemis/Arwing, ennemis rasants/surface, crash joueur, naufrage *Iron Bastion* S1, pales/nacelle et plongeon fluvial *Canyon Goliath* S2, émergence + brassage + effondrement multi-anneaux *Mecha-Boa* S3) passe par **`SIM_EVENT.VFX_WATER_SPLASH`** sans altérer le déterminisme replay.

Les dimensions sont calibrées **1:1 sur l'empreinte physique réelle** `rObj = sqrt(objHx × objHz)` et la vitesse verticale d'impact `impactVy` ([src/core/waterSurface.js](../../src/core/waterSurface.js)) :

- `speedNorm = clamp(|impactVy| / 18.0, 0.35, 2.2)`
- `width = clamp(rObj × (0.95 + 0.22 × speedNorm) × densityMul^0.45, 0.35, 18.0)`
- `height = clamp((0.65 + rObj × 1.45) × (0.52 + 0.55 × speedNorm) × densityMul, 0.65, 26.0)`

Le rendu utilise un pool pré-alloué de **`24` slots** (`2` draw calls max en éruption, `0` au repos) : **gerbes verticales multi-nappes** (montée rapide jusqu'à `u = 0.26`, retombée gravitaire `u^1.65`) + **anneaux d'écume cellulaire coaxiaux** ancrés au référentiel eau (`renderScrollZ`).

| Impacts débris & anneaux coaxiaux (S1) | Splash rivière turquoise (S2) | Éruption naufrage *Iron Bastion* (S1) |
| :---: | :---: | :---: |
| ![Impacts eau et anneaux coaxiaux S1](/images/water/s1-splash-impact.webp) | ![Éclaboussure rivière Red Canyon S2](/images/water/s2-canyon-splash.webp) | ![Naufrage Iron Bastion S1](/images/water/s1-boss-sinking.webp) |

---

## 7. Synthèse Audio Hydro-Acoustique (`playWaterSplash`)

Routée par `SIM_EVENT.AUDIO_WATER_SPLASH` → [AudioEngine.js](../../src/audio/AudioEngine.js) → `SoundEngine.playWaterSplash(panX, dist, scale)` ([src/audio/SoundEngine.js](../../src/audio/SoundEngine.js)), chaque éclaboussure synthétise **3 couches WebAudio procédurales** sans aucun fichier `.wav`/`.mp3` :

| Couche | Paramètres exacts (`SoundEngine.js`) | Rôle perceptif |
| :--- | :--- | :--- |
| **1. Cavité sub-basse** | `_playSubPunch`: `96 Hz → 42 Hz` (`0.22 s`), atténué par distance | Déplacement de masse d'eau / plongeon sourd |
| **2. Claque de surface** | `_playTransient`: `1850 Hz`, `Q = 1.35`, `22 ms` | Impact initial coque/eau |
| **3. Gerbe filtrée** | Bruit rose `bandpass` (`Q = 1.25`), balayage exponentiel `1450 → 260 Hz` (`0.44–0.88 s`) | Retombée des gouttelettes et écume |

- **Anti-saturation & hygiène graphe** : throttling strict `80 ms` (évite l'avalanche sonore sous pluie de débris), quota `audioMaxVoices` (`_canSpawnVoice(false)`), spatialisation `panX/dist` et déconnexion garantie via `bindEndedDisconnect`.

---

## 8. Budgets Draw Calls / Mémoire & Debug Physique `F4`

### Budget GPU / Mémoire (Zéro Allocation par Frame)

| Système | Pool / Géométrie | Draw Calls (Actif / Repos) | Fichier |
| :--- | :---: | :---: | :--- |
| Surface Eau GGX | 1 mesh `920×920` | `1` / `1` | [environment.js](../../src/graphics/environment.js) |
| Réflexions Planaires | RT `256×144..384×216` + proxies lazy low-poly S3 ([étude A/B](./reflexions-eau-s3-optimisation)) | `3–11` (`BALANCED` 1f/2, `HIGH`/`ULTRA`) / `0` (`MOBILE`/`PERF`) | [waterReflections.js](../../src/graphics/waterReflections.js) |
| Pénétration & Réfraction | Stencil 1-bit + `12` slots débris + Rooster-Tail | `1–4` en immersion / `0` au repos | [waterPenetration.js](../../src/graphics/waterPenetration.js) |
| Colliers d'écume | Instanciés par décor + boss | `+0` sur batches instanciés | [waterShaders.js](../../src/graphics/waterShaders.js) |
| V-Wake Arwing | Double ruban paramétrique | `1` / `0` | [waterVfx.js](../../src/graphics/waterVfx.js) |
| Embruns Arwing | `96` billboards instanciés | `1` / `0` | [waterVfx.js](../../src/graphics/waterVfx.js) |
| Sillages Ennemis | `24` slots `enemyWakeInst` | `1` / `0` | [waterVfx.js](../../src/graphics/waterVfx.js) |
| Splashes + Anneaux | `24` gerbes + `24` anneaux | `2` / `0` | [waterVfx.js](../../src/graphics/waterVfx.js) |

### Vérification Live `F4` (`waterFootprintDebug.js`)

En jeu (`task play`), la touche **`F4`** active l'overlay physique incluant [src/graphics/waterFootprintDebug.js](../../src/graphics/waterFootprintDebug.js) (`24` slots circulaires, TTL `2.2 s`, `+0` draw call) :

- **Ambre (`#fbbf24`)** : boîtes filaires temps réel des débris en chute libre (`computeDebrisFootprintXZ`).
- **Magenta (`#ff00ff`)** : empreinte horizontale 1:1 exacte de l'objet à l'entrée dans l'eau (`2·objHx × 2·objHz` + ellipse inscrite).
- **Cyan (`#22d3ee`)** : rayon & règle graduée de hauteur en temps réel de la gerbe (`evalSplashLiveEnvelope` SSOT partagé avec le shader).
- **Jaune (`#facc15`)** : rayon instantané de l'anneau d'écume cellulaire coaxial + lecture numérique dans la pilule `#st4d-debug-pill`.
