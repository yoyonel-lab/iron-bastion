# Soleil HDR Régulé, Optique Atmosphérique & Lens Flare (Audit AAA)

Architecture du rendu solaire dans **Iron Bastion** : réactivation et régulation HDR du disque solaire dans le shader de ciel (`sky-dome-360-v3`, évolution de `sky-dome-360-v2` avec [nuages panoramiques 2.5D 360°](./ciel-et-nuages-panoramiques-2-5d.md) — voir [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md), [src/graphics/environment.js](../../src/graphics/environment.js)) couplé à un lens flare anamorphique piloté par **occlusion 3D WebGL2 asynchrone** dans `CinematicLensPass` ([src/graphics/postfx.js](../../src/graphics/postfx.js)), calibré pour préserver `0` saturation d'écran, `100 %` d'invariance IBL/GI et un coût GPU nul sur mobile TBDR (`Mali-G610 MC4`).

> [!TIP]
> Pour tester le ciel Rayleigh/Mie, les transitions S1/S2/S3 et le disque solaire en direct, ouvrez le [Labo : Biomes, Ciel & Océan GGX](../labo/biomes-et-shaders.md).

---

## 1. Contexte historique & invariance de l'éclairage (`SUN_DIR`)

Lors des premiers prototypes (`1c8fd56`), le halo solaire du ciel était volontairement plafonné à `<= 0.96` linéaire (sans disque solaire visible) afin d'éviter un délavage plein écran par le seuil `UnrealBloomPass` (`1.08`).

Même sans disque dessiné à l'écran, la direction canonique **`SUN_DIR = normalize(-0.58, 0.19, -0.79)`** ([src/core/math.js](../../src/core/math.js), `36.3°` gauche, `+11°` d'élévation) pilotait déjà l'intégralité de l'éclairage physique du moteur :
- **Éclairage direct PBR** (`sunLight`, `DirectionalLight` intensité `2.4`) et **reflets spéculaires GGX océan** (`ocean-ggx-v4-refl`).
- **Ombres statiques périodiques `355 m` & Boss shadows** ([static-shadows.md](./static-shadows.md)).
- **Auto-ombrage directionnel des nuages** (`evalCloudLayer`), **IBL PMREM** (`PMREMGenerator`) et **GI précalculée 1B/2B** ([placement-sondes-gi-omega.md](./placement-sondes-gi-omega.md)).

L'enjeu était donc d'ajouter un disque solaire réaliste et une optique de caméra AAA **sans jamais modifier `SUN_DIR`** (zéro invalidation du binaire `assets/gi/sectors.gi.bin` ni des ombres statiques) et **sans altérer le bake PMREM IBL**.

---

## 2. Audit R&D & Industrie AAA — Qualité / Coût / TBDR Mobile

Évaluation des approches de référence de la littérature temps réel et de l'industrie AAA face aux contraintes WebGL2 + GPU mobile TBDR (`Mali-G610 MC4`, budget `< 0.05 ms` en `MOBILE`, `<= 95` shader programs) :

| Technique / Référence | Principe | Coût GPU / RT | Verdict pour Iron Bastion |
| :--- | :--- | :--- | :--- |
| **Hillaire (EGSR 2020 — UE5 SkyAtmosphere)** | Raymarching multi-scattering + LUTs 2D (`Transmittance`, `MultiScat`, `SkyView`) | `+3–4` RT, `~0.15–0.9 ms` | **Différé (S1–S3)** : non nécessaire tant que les 3 secteurs actuels utilisent une direction solaire fixe (`SUN_DIR`). **Candidat #1 à terme** dès l'introduction d'un stage spatial/orbital, d'un cycle jour/nuit continu ou d'une transition atmosphère → espace. |
| **Bruneton & Neyret (EGSR 2008)** | Tables 4D précalculées Rayleigh/Mie multi-scattering | `~4–8 Mo` VRAM 3D LUT | **Différé** : lourd en bande passante VRAM mobile TBDR ; dépassé en flexibilité par Hillaire (2020) si un futur stage exige un ciel planétaire multi-altitude. |
| **Hošek–Wilkie (SIGGRAPH 2012)** | Modèle analytique ajusté par polynômes sur mesures physiques | `~0.03 ms`, `+0` RT | Bon compromis analytique pour ciel diurne réaliste, mais moins adapté aux palettes stylisées S2/S3 et ne couvre pas le vol spatial ni la nuit. |
| **Limb Darkening Eddington / Hestroffer-Magnan + Double-Lobe HG Mie** | Assombrissement centre-bord spectral RGB + fonction de phase Henyey-Greenstein analytique + AA `fwidth()` | **`+0` DC, `+0` RT, `~0.01 ms`** | **Retenu (tous presets)** : meilleur ratio qualité/coût, 100 % analytique, zéro `pow()` pour le Mie, compatible Mali-G610. |
| **Bloom + Ghosts FFT / Dual-Kawase (Jimenez SIGGRAPH 2014 / Spencer 1995)** | Passe bloom dédiée + downsamples ghosts multi-tap | `+2–4` RT, `~0.4–1.0 ms` | Trop lourd en bande passante mémoire sur TBDR mobile. |
| **Anamorphic Glare + Ghosts analytiques dans `CinematicLensPass` + Occlusion WebGL2 (`ANY_SAMPLES_PASSED_CONSERVATIVE`)** | Quad 2 triangles `depthTest: true` en query asynchrone (1 frame, zéro stall, zéro readback depth) → uniforme `uSunFlare` dans la passe de grading existante | **`+0` RT, `+1` DC (`HIGH`/`ULTRA`), `0 ms` sur `MOBILE`** | **Retenu (`HIGH`/`ULTRA`)** : vraie occlusion 3D derrière piliers/buttes/boss sans FBO supplémentaire ni coût mobile. |
| **Screen-Space God Rays (Mitchell — GPU Gems 3)** | Radial blur 16–32 taps sur masque d'occlusion demi-résolution | `+1–2` RT, `~0.5–1.2 ms` | Hors budget TBDR ; les ombres statiques + brouillard + Mie assurent déjà la profondeur atmosphérique. |

---

## 3. Architecture retenue (`sky-dome-360-v2` + `CinematicLensPass`)

```mermaid
flowchart LR
  PMREM["Boot PMREM IBL<br/>uSunDiscScale = 0.0"] --> LIVE["Runtime RenderPass<br/>skyMat GLSL3 (uSunDiscScale = 1.0)"]
  LIVE --> OCC{"Preset HIGH / ULTRA<br/>& soleil dans frustum ?"}
  OCC -- "Oui" --> QRY["Quad 4 sommets (r=520)<br/>ANY_SAMPLES_PASSED_CONSERVATIVE<br/>(colorWrite=false, depthWrite=false)"]
  OCC -- "Non (MOBILE/BAL/PERF)" --> SKIP["0 DC · uSunFlare.w = 0"]
  QRY --> LERP["Poll async non-bloquant (frame N+1)<br/>Lissage exp(-dt * 16) -> uSunFlare"]
  LIVE --> BLOOM["UnrealBloomPass (seuil 1.08)<br/>ou FastBloom MOBILE (seuil 1.05)"]
  BLOOM --> LENS["CinematicLensPass (HDR linéaire)<br/>+ evalSunLensFlare() avant AgXToneMapping"]
  LERP --> LENS
  SKIP --> LENS
```

### 3.1 Optique solaire dans `skyMat` ([src/graphics/environment.js](../../src/graphics/environment.js))
- **Migration WebGL2 `THREE.GLSL3` (`sky-dome-360-v2`)** : active `fwidth(alpha)` nativement sans extension dépréciée `OES_standard_derivatives`.
- **Henyey-Greenstein normalisé au pic sans `pow()`** :
  $$P_{\text{HG,norm}}(\cos\theta, g) = \left(\frac{1 - g}{\sqrt{1 + g^2 - 2g\cos\theta}}\right)^3$$
  Évalué via `inversesqrt` + 2 multiplications : lobe large calibré par biome (`g = 0.72` marin S1, `0.77` poussiéreux S2 Canyon, `0.67` tropical clair S3 Amazonie) + auréole serrée (`g = 0.935`), strictement plafonné `<= 0.96` linéaire avant nuages pour interdire tout délavage bloom.
- **Assombrissement centre-bord spectral (Eddington / Hestroffer-Magnan) & SSOT `SUN_OPTICS_SPEC`** :
  - Seuils centralisés dans `SUN_OPTICS_SPEC` ([src/graphics/environment.js](../../src/graphics/environment.js), verrouillé par `tests/graphics.test.mjs`) : distance angulaire par corde `alpha = length(dir - uSunDir)` (sans singularité de dérivée `acos` près de `1.0`), rayon angulaire `SUN_RADIUS = 0.0215 rad` (~`2.46°` de diamètre apparent), anti-aliasing adaptatif borné `aa = clamp(fwidth(alpha) * 1.25, 0.0011, 0.02)`.
  - **Invariant flux uniforme GLSL ES 3.00** : `alpha` et `fwidth(alpha)` sont impérativement évalués **en amont** de la branche divergente `if (uSunDiscScale > 0.001 && sunDot > 0.94 && y > -0.02)`. Sans cet ordre, les quads GPU 2×2 à cheval sur le cercle `sunDot == 0.94` (`19,95°` autour du soleil) lisent des lanes inactifs dans `fwidth(alpha)` et injectent un arc pointillé rouge-orangé (`limbDark` au bord). L'invariant d'ordre et la marge angulaire `radiusRad + aaMax << sqrt(2 * (1 - coronaMinDot))` sont verrouillés en test unitaire.
  - Profil spectral $\mu = \sqrt{1 - (r/R)^2}$ et $I(\mu) = 1 - u_{\text{RGB}}(1 - \mu^{0.65})$ avec $u_{\text{RGB}} = (0.36, 0.56, 0.78)$ : le bleu s'atténue plus fort au limbe que le rouge → cœur blanc-or incandescent et bord doré-ambré physique.
- **Nuages & Transmittance Beer-Lambert** : liséré argenté HG (`g = 0.84`, plafonné `<= 1.02`) + atténuation du disque par épaisseur optique cumulée $\tau = 1.15\,\alpha_{\text{high}} + 1.45\,\alpha_{\text{low}}$ via $\exp(-0.85\,\tau)$, plafonné `<= 3.40` HDR linéaire pour un cœur lumineux sous AgX et un bloom strictement localisé (`seuil 1.08`).
- **Invariance IBL & GI** : `uSunDiscScale` reste à `0.0` durant `PMREMGenerator` au boot puis passe à `1.0` après `pmremGen.dispose()` ; aucune sonnerie/artefact dans la cubemap diffuse/spéculaire.

### 3.2 Occlusion 3D WebGL2 asynchrone, Renderpass TBDR unique & Lens Flare ([src/graphics/postfx.js](../../src/graphics/postfx.js))
- **Alignement pixel `0.00 px` à toute altitude** : le `skyDome` étant une sphère `r = 520` centrée à l'origine monde (`vWorldDir = position`), le soleil est projeté exactement au point monde **`P_sun = SUN_DIR * 520.0`** (et non `camera.position + SUN_DIR * d`), garantissant un alignement exact du streak et du test d'occlusion en S1 (`y = 8–24`), S2 (`y = 44`), S3 plateau (`y = 54`) et Mode Photo.
- **Query asynchrone zéro-stall en renderpass TBDR unique (`-1.10 ms` / `+6.1 FPS` sur `ULTRA` Mali-G610)** : le quad 4 sommets `position`-only (`48 octets`, `colorWrite: false, depthWrite: false, depthTest: true`, `renderOrder = 9999`) est **attaché inline à `scene` uniquement pendant `RenderPass`** (via `onBeforeRender` → `gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, q)` et `onAfterRender` → `gl.endQuery`, puis détaché dans `finally`). Cela évite un second `renderer.render()` séparé qui forçait un **2e `gl.blitFramebuffer` MSAA 4x** (`+2.23 ms` mesurés sur Mali-G610 `ULTRA`) et garde le depth buffer 100 % chaud dans la SRAM on-chip de la tuile. Le résultat est collecté en frame `N+1` uniquement si `gl.QUERY_RESULT_AVAILABLE` est vrai (max `3` queries en vol, purge systématique dans `disposeComposerPasses()`).
- **Lissage temporel & rendu HDR pré-AgX** : la visibilité binaire `rawVis ∈ {0, 1}` est lissée par `1 - exp(-dt * 16)` (zéro scintillement derrière un pilier fin) et injectée dans `evalSunLensFlare` avant `applyAgXToneMap` (streak anamorphique horizontal + 2 ghosts optiques chromatiques en miroir par rapport au centre `(0.5, 0.5)`, zéro réinjection dans `UnrealBloomPass`).
- **Réglage utilisateur explicite `Sun Optics` (`sunMode` dans `F3 SETTINGS` & `PRESETS`)** :
  - `0 = Off` (`uSunDiscScale = 0`, halo ciel seul)
  - `1 = Disc Only` (disque Eddington + HG Mie + Beer-Lambert, `+0` DC — défaut `MOBILE`, `PERFORMANCE`, `BALANCED`)
  - `2 = Disc + Anamorphic Flare` (disque + occlusion WebGL2 inline + flare/ghosts — défaut `HIGH`, `ULTRA`)

---

## 4. Preuves visuelles comparatives (WebGL2 Vulkan, `glErr: 0`)

| S1 — `HIGH` Ciel dégagé (`vis = 1.000`, sat. `0.079 %`) | S2 — `HIGH` Occulté derrière mesa (**`vis = 0.000`**, sat. `0.076 %`) | S2 — `HIGH` Crête Red Canyon (`vis = 1.000`, sat. `0.076 %`) |
| :---: | :---: | :---: |
| ![S1 HIGH clair](/images/sun/01_s1_high_clear.webp) | ![S2 HIGH occulté](/images/sun/02_s2_high_occluded.webp) | ![S2 HIGH canyon](/images/sun/03_s2_high_canyon.webp) |

| S3 — `HIGH` Amazonie `y=54` (`uvY=0.365`, aligné `0.00 px`) | S1 — `ULTRA` MSAA 4x (`vis = 1.000`, `0` erreur GL) | S1 — `MOBILE` FastBloom (`vis = 0`, `+0` DC, `0` délavage) |
| :---: | :---: | :---: |
| ![S3 HIGH Amazonie](/images/sun/04_s3_high_amazon.webp) | ![S1 ULTRA MSAA 4x](/images/sun/05_s1_ultra_msaa4.webp) | ![S1 MOBILE FastBloom](/images/sun/06_s1_mobile_fastbloom.webp) |

---

## 5. Benchmarks empiriques fins & Matrice 5×6 Android

### 5.1 A/B Isolé `SUN_OFF` vs `SUN_DISC` vs `SUN_FLARE` (`task perf:sun` & `task perf:sun:adb`, VSync-free `gl.finish()`)

Mesuré dos-à-dos sur **Desktop Vulkan (`1280×720`)** et **Redmi Note 13 Pro+ 5G (`ARM Mali-G610 MC4`, `26.9 °C` constant, `0` erreur GLSL3/WebGL2)** sur 3 scènes (pire cas caméra face au soleil dégagé `0_sun_stress_clear`, S1 Corridor et S3 Amazon) :

| Plateforme & Preset | Scène | `SUN_OFF` (FPS / burst) | `SUN_DISC` (FPS / burst) | `SUN_FLARE` (FPS / burst) | `flareVis` |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Desktop `MOBILE`** | `0_sun_stress_clear` | `59.9` / `2.92 ms` | `60.0` / `1.07 ms` | `60.0` / `0.88 ms` | `1.000` |
| **Desktop `HIGH`** | `0_sun_stress_clear` | `60.1` / `1.19 ms` | `60.1` / `1.13 ms` | `59.9` / `1.58 ms` | `1.000` |
| **Desktop `HIGH`** | `5_sector3_amazon` | `60.0` / `1.77 ms` | `60.1` / `1.75 ms` | `60.0` / `1.77 ms` (`+0.01`) | `0.000` |
| **Desktop `ULTRA`** | `0_sun_stress_clear` | `60.3` / `1.57 ms` | `60.0` / `1.65 ms` | `60.0` / `2.75 ms` (`G +0.33`) | `1.000` |
| **Desktop `ULTRA`** | `5_sector3_amazon` | `60.0` / `2.23 ms` | `60.1` / `2.60 ms` | `60.0` / `2.27 ms` (`+0.03`) | `0.000` |
| **Mali-G610 `MOBILE`** | `0_sun_stress_clear` | `56.5` / `3.14 ms` | **`59.3` / `2.83 ms`** | `59.7` / `3.05 ms` | `1.000` |
| **Mali-G610 `HIGH`** | `0_sun_stress_clear` | `60.1` / `3.48 ms` | `60.0` / `2.76 ms` | **`60.2` / `2.93 ms`** | `1.000` |
| **Mali-G610 `HIGH`** | `1_sector1_corridor` | `45.9` / `4.95 ms` | `58.0` / `3.60 ms` | **`60.2` / `3.00 ms`** | `1.000` |
| **Mali-G610 `ULTRA`** *(2 passes MSAA avant opti)* | `0_sun_stress_clear` | `36.5` / `3.80 ms` | `38.6` / `4.33 ms` | `31.0` / `4.72 ms` *(2e resolve)* | `1.000` |
| **Mali-G610 `ULTRA`** *(single-pass inline)* | `0_sun_stress_clear` | `37.1` / `4.67 ms` | `38.3` / `4.91 ms` | **`37.1` / `4.18 ms` (`+6.1 FPS`)** | `1.000` |
| **Mali-G610 `ULTRA`** *(single-pass inline)* | `5_sector3_amazon` | `22.4` / `6.14 ms` | `22.2` / `7.54 ms` | **`21.8` / `6.97 ms`** | `0.000` |

### 5.2 Matrice Complète 5×6 Android (`task perf:matrix`, Redmi Note 13 Pro+ 5G `120 Hz`)

Comparaison A/B entre le run archivé **`2026-11-27T23-14-12-320Z`** (Soleil AAA + Flare + TBDR single-pass, `27.1 → 33.0 °C`) et la baseline Phase G **`2026-11-27T20-50-34-298Z`** (`26.7 → 33.5 °C`, `finalTrace` `2500 ms` identiques) :

| Preset (`sunMode` défaut) | FPS moy. (Avant → Après) | `1% Low` moy. | Draw Calls moy. | CPU `Sub` ms | Verdict |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`MOBILE`** (`sunMode: 1`) | `105.8 → 114.2` (`+8.4`) | `47.5 → 66.6` | `83.7 → 83.5` (`+0`) | `3.08 → 2.67` | **0 régression** (`S3 101.2`, `B3 119.8 FPS`) |
| **`PERFORMANCE`** (`sunMode: 1`) | `95.3 → 100.8` (`+5.5`) | `34.1 → 45.0` | `96.3 → 96.5` | `3.34 → 3.26` | **0 régression** |
| **`BALANCED`** (`sunMode: 1`) | `85.7 → 100.2` (`+14.5`) | `33.4 → 45.0` | `83.3 → 83.7` | `3.23 → 2.81` | **0 régression** |
| **`HIGH`** (`sunMode: 2`) | `71.0 → 73.6` (`+2.6`) | `26.2 → 27.4` | `96.7 → 97.2` (`+0.5`) | `3.48 → 3.43` | **0 régression** (`S1 73.3`, `S2 75.3`, `S3 58.4`) |
| **`ULTRA`** (`sunMode: 2`, MSAA 4x) | `43.5 → 46.7` (`+3.2`) | `16.7 → 19.6` | `96.2 → 97.2` (`+1.0`) | `4.73 → 4.36` | **0 régression** (`S2 50.1`, `S3 43.5`, `B3 48.6`) |

- **Trace Chrome normalisée (`/s`, fenêtre `2500 ms`)** : `gpuTotalMs/s 5638.6 → 5211.2` (`-7.6 %`), `gpuRasterMs/s 152.7 → 49.1` (`-67.8 %`), pic thermique HAL CPU/GPU `63.6 → 61.8 °C` (`-1.8 °C`), `PSS` fin `307.7 → 291.8 Mo` (`delta +0.35 Mo` = `0` leak). *(Note méthodologique : le run baseline avait démarré à `sfVsyncHz = 60` avant de monter à `120 Hz`, expliquant une partie du gain FPS sur `MOBILE`/`BALANCED`.)*

### 5.3 Verrou VRAM & Shaders (`task audit:vram`)
- **4 presets `PASS`** : `MOBILE` `29.25 / 42 Mo` (`54` progs), `BALANCED` `38.08 / 55 Mo` (`60` progs), `HIGH` `49.58 / 72 Mo` (`69` progs), `ULTRA` `122.24 / 130 Mo` (`76` progs).
- **Post-6-stages** : `progs: 78 / 95` (`+1` vs baseline `77`), `dupProgs: 0`, `unkeyed: 0`, `wastedKB: 0`, `texLeak: 0`, `geoLeak: 0`.

---

## 6. Évolutivité & Perspectives (Nuit, Espace, Saisons, Météo)

`SUN_DIR` fixe est une **simplification actuelle des Secteurs 1–3**, pas une contrainte figée du moteur. L'architecture livrée reste compatible avec les évolutions envisagées pour les prochains niveaux :

- **Stage Nuit / Crépuscule** : `skyMat` lit déjà `uniform vec3 uSunDir` et `uSunDiscScale` dynamiquement (aucune direction codée en dur en GLSL). Le même shader peut rendre une lune (limb darkening atténué / albédo froid), un ciel étoilé ou un soleil rasant crépusculaire, avec la même occlusion 3D WebGL2 (`ANY_SAMPLES_PASSED_CONSERVATIVE`).
- **Météo (Pluie, Tempêtes, Ouragans) & Saisons** : la transmittance Beer-Lambert (`exp(-0.85 * cloudTau)`) et les lobes HG (`gWide`, `wideAmp`, `haloTint`) sont déjà paramétrés par biome. Une tempête ou un ouragan peut densifier `cloudTau` (extinction naturelle du disque solaire et du flare), basculer la teinte atmosphérique et injecter des éclairs temporaires sans casser le pipeline bloom/AgX.
- **Combat spatial / Transit atmosphère → orbite (héritage Star Fox)** : dans l'espace pur, le disque solaire Eddington + lens flare anamorphique par occlusion 3D fonctionne tel quel (sur fond étoilé/nébuleuse avec `cloudTau = 0` et `mieHalo = 0`). Si un stage combine **vol atmosphérique + ascension orbitale** ou **cycle jour/nuit continu**, les LUTs 2D compactes d'**Hillaire (EGSR 2020)** (`Transmittance 256×64` + `SkyView 192×108`) deviendront alors l'extension naturelle de `skyMat`, en couplant :
  1. Injection d'une `sunDir` dynamique par niveau/horloge dans `environment.js` et `postfx.js` (au lieu de la constante globale `SUN_DIR`).
  2. Stratégie GI/ombres adaptée au cycle (interpolation de 2 volumes GI jour/nuit ou mise à jour amortie des ombres statiques).

