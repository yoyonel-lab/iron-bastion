---
name: iron-bastion-renderer
description: >-
  Guides rendering, materials, procedural textures, shaders, lighting, shadows, GI/AO, post-FX, and GPU/VRAM
  work in Iron Bastion (`src/graphics/`, Three.js / WebGL2). Trigger whenever starting a refactoring,
  visual innovation, material/texture pipeline change, shader tweak, or GPU perf task on the renderer
  to keep scope tight and iterate fast.
---

# Iron Bastion — Renderer, Materials & Textures

Playbook d'amorçage et d'itération rapide pour le moteur de rendu WebGL2 / Three.js d'Iron Bastion.

## 1. Frontières stables (ne pas hardcoder les fichiers feuilles)

Le contenu de `src/graphics/` évolue vite : s'appuyer sur les **frontières d'architecture** (vérifiées par `eslint.config.mjs`), pas sur une liste figée de fichiers.

- **Périmètre rendu** : `src/graphics/` (orchestration, matériaux, textures/bakers, shaders, ombres, GI/AO, eau, post-FX, VFX, audit VRAM) + géométries/meshes partagés dans `src/entities/` si besoin.
- **Règle d'isolation ESLint (`eslint.config.mjs`)** : `src/graphics/**/*.js` **NE DOIT JAMAIS** importer `../audio/*`, `../input/*`, `../app/*`, `../gameplay/*`, `../ui/*`.
- **Zéro effet de bord simulation** : le rendu est strictement consommateur d'état (read-only vis-à-vis de `src/physics/` et `src/gameplay/`). Ne jamais toucher la physique dans une PR rendu (sinon contrainte `0 ULP` / `IBR2`).

### Découverte rapide (`< 1 s`, toujours exécuter avant d'éditer)

```bash
ls src/graphics/
rg -n "ShaderMaterial|MeshStandardMaterial|MeshPhysicalMaterial|CanvasTexture|DataTexture|onBeforeCompile" src/graphics/
```

Lire les fichiers par tranches ciblées (`rg -n` + lecture partielle) plutôt que de dumper des fichiers complets (`TTFF <= 60 s`).

## 2. Invariants non-négociables

1. **Budget GPU / VRAM & Tiers qualité** (`FAST` / `BALANCED` / `HIGH`) :
   - Cible mobile de référence : **Mali-G610 @ 120 Hz** (Redmi Note 13 Pro+ 5G, Brave). Attention au fragment-bound (eau, shaders complexes, samples multiples, overdraw).
   - Vérifier le budget VRAM via `task audit:vram` (et `tests/vram_budget.test.mjs`).
   - Toute ressource GPU allouée (`Texture`, `BufferGeometry`, `Material`, `WebGLRenderTarget`) doit être libérable proprement (`dispose()` / resource manager GPU).
2. **Hot-loop zéro GC** :
   - Aucune allocation (`new THREE.Vector3()`, objets/tableaux temporaires, destructuring `[a, b, c] = ...`) dans les boucles `update()` / `render()`. Réutiliser des scratch objects module-level.
3. **Compatibilité Node headless (tests unitaires)** :
   - Les bakers procéduraux (textures, AO, matériaux) doivent supporter l'absence de DOM / `OffscreenCanvas` / contexte WebGL2 en Node pour garder `node --test` rapide (`< 2 s`).
4. **Déterminisme rendu & Qualité code** :
   - Préserver `tests/render_determinism.test.mjs`.
   - `eslint.config.mjs` : complexité cognitive `<= 15`, zéro fonctions/branches dupliquées (`sonarjs`), couverture `>= 80 %` lignes/branches/fonctions sur les fichiers modifiés.
5. **Zéro self-occlusion caméra / PiP** :
   - En vue joueur / debug / PiP, masquer tous proxies caméra, frustums et sightlines via un garde partagé.
6. **Zéro géométrie enfouie / faces internes (topologie propre)** :
   - Ne jamais empiler ou fusionner des primitives qui s'interpénètrent à l'intérieur d'un volume opaque (triangles invisibles gaspillés). Sculpter **une seule enveloppe manifold** par déplacement directionnel/lobes et **toujours vérifier en mode Wireframe** dans l'inspecteur.
7. **Parité Océan S4 = S1 (non négociable)** :
   - L'océan de Sector 04 (`s4IslandStage.js`, `s4IslandDemoLevel.js`) DOIT reprendre **littéralement** le rendu océan de S1 comme plancher minimal non négociable : `waterReflections` actif (jamais `setSuspended(true)`), shader `environmentWater.js` intouché (`wA = uWaterNormalAmp`), `water: { ...base.water }` sans override `baseColor`, `S4_OCEAN_INNER_SEGS = 104` (Nyquist S1) et `lockedByStage = 's4-island'` — verrouillé en CI par `tests/s4_terrain_quadtree.test.mjs`.
8. **Zéro Popping Binaire LOD & Vérification Motion Vectors (S4 Flore/Imposteurs — non négociable)** :
   - **STRICTEMENT INTERDIT** d'utiliser un cull vertex binaire 1-frame dans une bande de transition LOD (`_instHash`, `s4InstHash`, `_fadeInCull`, `_fadeOutCull`, `mix(uFadeInRange...)` / `mix(uFadeOutRange...)` → `gl_Position = vec4(2.0)`). Toute transition (`LOD0 ↔ LOD1 ↔ LOD2`) DOIT utiliser un **cross-fade continu par pixel** (`s4ScreenIgn(gl_FragCoord.xy)`), le cull vertex restant strictement hors bande (`[fadeIn.x - pad, fadeOut.y + pad]`).
   - Maintenir la bascule des grappes 7 arbres **`>= 2500 m`** (`[2500, 2750]` m) et les frondes palmiers `LOD0` proches (`< 245 m`) en `THREE.DoubleSide` (`THREE.FrontSide` réservé aux rubans `LOD1` opaques et à l'herbe radiale `360°` CCW).
   - Avant tout commit touchant les shaders LOD/flore S4 : capturer `1080p60` OBS VA-API avec **vecteurs de mouvement `15 fps` (`codecview=mv=pf`) + heatmap pop `|Δt| × 6`** et vérifier les métriques **ROI île uniquement** (hors vagues océan) — verrouillé en CI par `tests/s4_terrain_quadtree.test.mjs`.

## 3. Protocole d'amorçage (limiter le scope, itérer vite)

1. **Verrouiller 1 sous-domaine par lot** :
   - _Matériaux & PBR_ **OU** _Textures & Bakers_ **OU** _Shaders (eau/ciel/VFX)_ **OU** _Ombres/GI/AO_ **OU** _Post-FX/Bloom_.
   - Si un chantier touche plusieurs axes, découper en lots/commits séquentiels indépendants.
2. **Baseline AVANT premier edit** :
   - Perf/VRAM : capturer `task audit:vram` (et probe/bench ciblé si perf).
   - Visuel/Matériaux : capturer un PNG de référence via le probe dédié avant modification.
3. **Boucle interne rapide (`< 5 s`, ne pas lancer `task verify` en boucle)** :
   - Tests unitaires ciblés :
     ```bash
     node --test tests/graphics.test.mjs tests/vram_budget.test.mjs tests/render_determinism.test.mjs
     ```
     _(ajouter selon le sous-domaine : `ao_pipeline`, `static_shadows`, `shadow_policy`, `giSystem`, `water_surface`, `water_reflections`, `ship_reflections`, `pyro_vfx`)_
   - Probes visuels WebGL2 live (choisir le plus proche du changement) :
     - `task probe:ao` · `task probe:shadows` · `task probe:gi` · `task probe:ship-reflections`
     - `task probe:water` · `task probe:water-reflections` · `task probe:water-penetration` · `task probe:cloud-shadows`
     - `task probe:camera` · `task probe:ui -- --gpu vulkan`
   - **Toujours inspecter visuellement les PNG capturés** et produire une **planche Avant/Après côte à côte** pour chaque élément modifié avant de conclure.
4. **Vérification & A/B de clôture (1 seule fois en fin de lot)** :
   - `task audit:vram` + `task audit:gpu` (si pertinent)
   - `task qa:fast` puis `task verify` avant commit/PR
   - Si perf/shader/texture lourde : `task perf:matrix:desktop` + `task serve:lan` + `task perf:matrix` (Android ADB Brave 120 Hz si connecté)
   - Produire le tableau A/B (`↑`/`↓` + `Progression (+)` / `Régression (-)` / `Neutre (=)`).
   - Synchroniser `docs/` (Diátaxis) et `README.md` si contrat visuel/architecture/ADR modifié.
5. **Protocole Non-Régression Visuelle Tri-Parties (obligatoire sur toute opti vitesse / refactoring `src/graphics/`)** :
   - **Avant tout edit** : capturer la baseline Legacy tick-verrouillée (`48` frames sur `replays/campaign.ibr2` couvrant S1/S2/S3 + 3 Bosses, même viewport/preset, photogrammétrie & AO hydratés).
   - **Après implémentation** : re-capturer exactement les mêmes `48` ticks et produire **une vidéo tri-parties MP4** (`LEGACY | APRÈS | DIFF |Legacy - Après| ×4`, validée `ffprobe`) + planches JPEG clés (S1, S2, S3/Boss) inspectées visuellement.
   - **Batterie métriques obligatoire** : `MAE` global, `PSNR`, `% pixels Δ > 0 / > 2 / > 8 / > 16`, `maxChannelDiff`, `L1 cumulé / frame`, et **énergie L2 cumulée pondérée** `Σ (max(|ΔR|,|ΔG|,|ΔB|) / 255)²`.
   - **Gate qualité** : si le panneau Diff `×4` montre une zone non-noire (ex. spéculaire GGX, normal map, ombre), mesurer la boîte locale (`MAE`, `maxD`, `% > 8`), diagnostiquer la cause racine et soit **corriger jusqu'à parité bit-exact**, soit **faire valider explicitement le compromis assumé** par l'utilisateur avant commit.
