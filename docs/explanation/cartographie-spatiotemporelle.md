# Cartographie spatio-temporelle (ST4D v2)

Modélisation volumique de la frame de manœuvre extrudée le long du temps pour **Iron Bastion**, **sans aucune constante de gameplay codée en dur** dans la documentation ou le visualiseur.

> [!TIP]
> Manipulez le parallélépipède extrudé Ω en WebGL2 temps réel (Secteurs 01, 02 et 03, repère manœuvre ↔ trame écran NDC) dans le [Labo 3D : Cartographie Spatio-Temporelle](../labo/cartographie-spatiotemporelle-3d.md).

## 1. Principe directeur : zéro constante statique

Toute grandeur quantitative est produite par l'exécution du code réel du jeu (`src/`) et consommée dynamiquement depuis `docs/data/st4d.constants.json` et `docs/public/data/st4d.telemetry.bin` :

| Provenance  | Définition                                                                                                        | Garantie                                                  |
| :---------- | :---------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------- |
| `probe`     | Exécution directe des modules réels dans Node (bornes atteintes, asymptotes du rig, machines à états boss/armes). | Insensible aux refactors ; détecte toute dérive gameplay. |
| `scan`      | Lecture structurelle ancrée sur les identifiants dans `src/` (fichier + ligne).                                   | Traçabilité exacte vers l'implémentation.                 |
| `derived`   | Formule calculée sur des entrées `probe` / `scan`.                                                                | Recalculable automatiquement à chaque régénération.       |
| `paramètre` | Seuil d'analyse du designer (échelle temporelle, seuil voxels, marge de réaction).                                | Ajustable en curseur sans rebuild.                        |

```mermaid
flowchart LR
  SRC["src/ (moteur réel)"] -->|"probes + scans"| C["docs/data/st4d.constants.json"]
  BOOT["scripts/st4d/bootstrap.mjs<br/>simulation headless 3 secteurs"] -->|"stepPhysics(FIXED_DT)"| T["docs/public/data/st4d.telemetry.bin"]
  C --> V["ThreeSt4dViewer.vue &amp; St4dConstantsPanel.vue"]
  T --> V
  V --> M["Diagnostics : Pacing, Zones mortes, Murs"]
```

## 2. Le volume Ω : frame extrudée le long du temps

Soit `F(t)` la frame de manœuvre de l'Arwing au-dessus du plancher courant (`floorY(t)` — nul sur les Secteurs 01/02, passant du plateau supérieur à la lagune dans le Secteur 03). L'extrusion temporelle définit un **parallélépipède rectangle** :

```
Ω = { (u, v, τ) | u = n_x(p, t), v = n_y(p, t), τ = t · s_t,  p ∈ F(t), t ∈ [0, T_run] }
```

| Repère                         | Normalisation                                                                             | Question traitée                                                                       |
| :----------------------------- | :---------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------- |
| **Plan de manœuvre `(x, y)`**  | `n_x = (x - c_x) / W_2`, `n_y = (y - floorY(t) - c_y) / H_2`                              | Couverture du couloir d'esquive, y compris pendant le drop de la cascade (Secteur 03). |
| **Trame écran projetée (NDC)** | Projection perspective par la caméra enregistrée (`camPos`, `camQuat`, `focal` dynamique) | Lisibilité perçue à l'écran, convergence des tirs, champ frustum réel.                 |

```mermaid
flowchart TD
  subgraph OMEGA["Ω : parallélépipède extrudé (frame × temps)"]
    direction TB
    T0["τ = 0 : entrée secteur"] --> T1["Phase 1 : vagues &amp; anneaux G"] --> T2["Transition bossApproach"] --> T3["Phase 2 : Boss (L1 / L2 / L3)"]
  end
  E["Tubes : trajectoires ennemies (rayon = hitbox)"] -.-> OMEGA
  N["Aiguilles : projectiles ennemis"] -.-> OMEGA
  V["Voiles : lasers boss CHARGE / FIRE (1 ou 2 faisceaux)"] -.-> OMEGA
  X["Voxels : densité pondérée ceil(dmg / unit)"] -.-> OMEGA
  C["Plan de coupe τ = t_playhead + ellipse d'atteignabilité"] -->|"échantillonne"| OMEGA
```

## 3. Valeurs extraites en direct du moteur

Le tableau ci-dessous lit directement `docs/data/st4d.constants.json` et `docs/public/data/st4d.telemetry.bin` :

<St4dConstantsPanel />

## 4. Voxelisation et métriques de diagnostic

- **Grille dérivée** : résolution temporelle `R_t = ceil(T_run / Δt_slice)` avec `Δt_slice = 8 × FIXED_DT` (indexée sur le pas physique du moteur).
- **Pondération par létalité réelle** : `w(entité) = ceil(dégâts(entité) / dégâts(tir ennemi standard))`.
- **Pacing `P(τ)`** : somme de densité par tranche superposée aux événements `outbox` (`AUDIO_BOSS_BEAM_CHARGE`, `AUDIO_BOSS_BEAM_FIRE`).
- **Double grille `dens` vs `collOcc` (`Plan de manœuvre`)** : `dens` projette l'ensemble des menaces actives du couloir (pour `Pacing` et `Densité`), tandis que `collOcc` restreint la détection à la tranche de collision physique balayée du joueur (`z ∈ [cz - hz, cz + hz] = [-3.74, +1.80] u`, y compris après extinction de `e.inScreen` à `z > -2 u`), le rayon boss (`BOSS_BEAM_SPEC.length = 130`) et les boîtes exactes auto-dérivées des décors (`SCENERY_HITBOX_PROFILES`). C'est cette séparation 4D → 3D qui explique qu'une trajectoire lointaine (`z = -130..-20 u`) puisse traverser visuellement une zone morte sur l'axe `t` sans jamais atteindre le vaisseau au passage `z ≈ 0`.
- **Densité lissée (Surface Nets)** : champ de létalité lissé par filtrage séparable 3D puis extrait en deux isosurfaces continues (enveloppe ambre au seuil + cœur rouge haute létalité) avec atténuation Fresnel et isolignes `fwidth` optionnelles sans saturation additive.
- **Zones mortes** : enveloppe des poches continues libres `>= τ_safe` (`8 s` par défaut) sur `collOcc`, dilatée par la vraie OOBBox vaisseau (`SHIP_HITBOX` `hx=3.59, hy=0.80, cy=+0.41`) contre les AABox exactes des obstacles, extraite en isosurface Surface Nets avec isolignes (`Δt = 2 s`, `Δy = 3 u`) et contour Fresnel.
- **Murs d'injustice** : occupation sur `collOcc` dilatée par `SHIP_HITBOX`, puis flood-fill 4-connexe de la plus grande région libre (alerte si `< 15 %`).
- **Isolation GPU d'intervalle `[t..B]` (`applyAbDimming`)** : les matériaux WebGL2 injectent la position monde `vSt4dWorldPos` via `onBeforeCompile` (`uRangeMinZ`, `uRangeMaxZ`, `uOutFactor = 0.08`, `uContours`). En sélection `2 slices` (`[A..B]`), le passage de lecture fait glisser `uRangeMinZ` avec `playhead` (`max(A, t)`) et place un quad de borne orange à `B` afin d'isoler dynamiquement la fenêtre active à coût CPU nul.
- **Conteneur binaire `ST4T` v1 (`docs/public/data/st4d.telemetry.bin`)** : remplace l'ancien JSON de `2 113,6 Ko` par un binaire gzippé + CRC32 de **`406,7 Ko` (`-80,8 %`)** encodant les `520 598` scalaires (précision exacte `0,01` identique bit-à-bit) en 4 plans d'octets `Int32 × 100` transposés (`docs/.vitepress/theme/utils/st4dTelemetryCodec.js` ; décodage sync `14,18 ms → 9,52 ms`, **`-32,9 %`**, voir [ADR-0013](../adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh.md)).
- **Limites connues du modèle** : la sonde de télémétrie vole à plat (roulis/tangage nuls, sans arme ni nova) et `st4d.telemetry.bin` n'encode pas les 10 anneaux du corps du `Mecha-Boa` (Secteur 03, Phase 2 — seule sa tête `fr.boss` est tamponnée).

## 5. Audit de visibilité géométrique PVS (`Ω_cam` + `Ω_photo` & ID-Buffer GPU)

En complément de l'audit de collision et de pacing sur $\Omega$, le moteur expose un pipeline hybride d'audit de visibilité (`scripts/audit_visibility.mjs` / `task audit:visibility`) combinant deux voies complémentaires :

1. **Voie A — PVS BVH analytique (`src/core/visibilityPvs.js` + `src/graphics/visibilitySceneExtractor.js`)** : échantillonne par suite QMC Halton la surface des entités (`64..256` points pondérés par aire) et teste trois canaux physiques contre un `triangleBvh` composé **uniquement d'occludeurs strictement opaques** (`alphaTest === 0`, sans rideaux parallax ni surfaces transparentes) depuis le volume caméra jouable `Ω_cam` (`CORRIDOR_PLAY`, `BOSS_APPROACH`, `BOSS_REVEAL`, `BOSS_COMBAT`) et l'orbite `Ω_photo` : visibilité directe (`pvsPrimary`), ombre portée le long de `-SUN_DIR` vue sur le sol (`pvsShadow`, portée max `SUN_CAST_MAX_DIST = 220 m`) et reflet planaire sur `y = floorY` (`pvsRefl`, plan miroir infini — direction conservatrice). Les caméras d'états terminaux (`DEATH_CAM`, `ENDED_AMBIENT` / `GAME_OVER` / `VICTORY`) sont volontairement exclues de `Ω_cam`.
2. **Voie B — ID-Buffer GPU Vulkan (`480×270`, 24-bit RGB)** : rejoue `replays/campaign.ibr2` (`--step 12` par défaut) pour mesurer la couverture écran réelle (`meanScreenPct`, `screenCoveragePx` en `px·s` à résolution de référence `1920×1080`) et détecter les géométries `LOW_ROI` (`< 0,3 %` d'écran pour `> 2000` triangles). En mode hybride (`--all`), **tout pixel GPU observé oppose un veto au verdict `DEAD` BVH** (déclassement conservateur en `LOW_ROI` + signalement `contradictions[]` bloquant `--fail-on-dead`), protégeant contre toute suppression d'objet réellement visible (y compris hors `Ω_cam`).
3. **Couplage SSOT Boss S3 (`BOSS_BACKDROP_CULL_Z` dans `src/gameplay/sector.js`)** : le plan de culling arrière `BOSS_BACKDROP_CULL_Z[3] = -140` est calibré `1 m` devant la face rocheuse opaque `bossBackdrop` (`z = -148`, face avant `-141`). Tout déplacement futur de la cascade impose un recalibrage via `task audit:visibility -- --bvh --sector 3 --regime boss --fail-on-dead` (verrouillé globalement 6/6 régimes + SLA `< 5 s` par `task audit:visibility:check`).

| Compromis                                                       | Gain obtenu                                                                                                          | Prix / Limite acceptée                                                                                                                                    |
| :-------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **BVH strictement opaque (`alphaTest = 0`) + sonde QMC**        | Exécution headless `< 3 s` sans GPU, zéro faux `DEAD` derrière feuillage alpha-cutout, `doubleSided` respecté        | Ignore les petits trous d'alpha-cutout comme occludeurs et suppose un plan miroir infini `y = floorY` (conservateur) ; exclut `DEATH_CAM`/`ENDED_AMBIENT` |
| **ID-Buffer GPU `480×270` sur replay canonique + veto hybride** | Mesure exacte des pixels rendus (`meanScreenPct`, `px·s`) et empêche toute suppression si `GPU > 0` malgré `BVH = 0` | Nécessite un contexte Chromium Vulkan et couvre la trajectoire du replay `replays/campaign.ibr2` (complété par `Ω_cam` en Voie A)                         |

## 6. Régénération & CI (Taskfile)

```bash
task st4d:extract   # Probes + scans -> docs/data/st4d.constants.json
task st4d:replay    # Ré-simulation 3 secteurs -> docs/public/data/st4d.telemetry.bin
task st4d:sync      # Chaîne complète extract + replay
```

Le job CI vérifie `task st4d:extract` suivi de `git diff --exit-code docs/data/st4d.constants.json` : toute modification de constante gameplay (`cameraRig`, `patterns`, `combatSystem`, `bossSystem`, `sector`, `state`) apparaît automatiquement dans le diff.
