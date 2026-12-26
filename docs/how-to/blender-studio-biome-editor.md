# How-To : Visualiser & Éditer les Biomes S1–S3 dans Blender 5.3.0 (`Biome Studio`)

Guide visuel **écran par écran et action par action** pour visualiser et éditer en direct les **3 biomes d'Iron Bastion** (**`S1 Ocean`**, **`S2 Red Canyon`**, **`S3 Guiana Amazon`**) dans **Blender `5.3.0`** : ciel gradient live + plan d'eau/rivière dans la Vue 3D Blender, lampe **`IB_Studio_Sun`** avec **ombres statiques GPU re-bakées en temps réel**, contrôles **ISO Labo 3D** (`Nuages`, `Ombres`, `Contraste`), palettes PBR **`Rock`/`Cliff`** et cartes **Terres+Eaux (LUT R8 `128×256`)**.

```mermaid
flowchart LR
  B1["1. 1-Clic S1 Ocean | S2 Canyon | S3 Amazon"] --> B2["2. Rotation IB_Studio_Sun (ombres GPU re-bakées &lt;1 ms)"]
  B2 --> B3["3. Ciel / Fog / Eau / Houle / PBR Rock &amp; Cliff"]
  B3 --> B4["4. Terres+Eaux : Guides (Bézier + Îlot) → LUT Push"]
  B4 --> B5["5. Contrôles Labo (Shadows Debug / Clouds) · Save JSON · Reset"]
```

## Prérequis

- Extension `Iron Bastion Studio` installée : `task blender:install-ext`
- Ouverture directe **0 clic** (80 % ISO avec caméra Labo `60°`, nuages 360°, décors PBR + imposteurs S3, sans splash ; fermeture fenêtre ou `Ctrl+C` propre `exit 0` sans traceback via `scripts/studio_launch.sh` & `scripts/serve.sh`) :

```sh
task blender:biome:s1   # S1 Ocean
task blender:biome:s2   # S2 Red Canyon
task blender:biome:s3   # S3 Guiana Amazon (imposteurs forêt/feuillages/gorge)
```

![Ouverture 0-clic S3 Guiana Amazon dans Blender 5.3.0 : caméra Labo 60°, imposteurs forêt S3 et panneau Iron Bastion](/images/studio-phase3/10_blender_biome_s3_0click_gui.webp)

- Ou démarrage générique du Studio complet (`task blender:studio`), puis dans Blender : **`N` → `Iron Bastion` → `Biome Studio (S1–S3)`**.

---

## Étape 1 — Charger `S1 Ocean` en 1 clic (aperçu 3D Blender + WebGL2)

Dans **`Biome Studio (S1–S3)`** :

1. Vérifiez que **`Live <16ms`**, **`Sync Sector`** et **`Labo Stage`** sont cochés (cliquez **`Labo Cam`** pour cadrer exactement la caméra `/labo/biomes-et-shaders` à `vFOV 60°`).
2. Cliquez sur **`S1 Ocean`** (`ib_studio.biome_select`) :
   - **Dans Blender** : affiche le **World 360°** (gradient ciel + nuages photographiques `assets/clouds/sky-clouds-pano.webp` + disque solaire aligné sur `IB_Studio_Sun`, `AgX`), le plan d'eau ridé **`IB_Biome_WaterFloor`**, les décors PBR linkés en lecture seule (**Arwing MK-IV** + **Oil Rigs** / **Sea Stacks** / **Canyon Bridge** / **Jungle Arch** dans `IB_Biome_LaboStage`) et les **ombres EEVEE portées** de **`IB_Studio_Sun`** (`SUN_DIR` canonique à gauche-avant).
   - **Dans Iron Bastion WebGL2** : synchronise le Secteur 1 Ocean (`Live Biome OK`).

![Étape 1 — 1-clic S1 Ocean : aperçu ciel+eau+soleil dans Blender 5.3.0 face au Secteur 1 Ocean WebGL2](/images/studio-phase3/01_s1_ocean_live.webp)

### Aperçu 80 % ISO dans Blender 5.3.0 (`Labo Stage` + `Labo Cam` · S1 / S2 / S3)

Avec **`Labo Stage`** actif et **`Labo Cam`** (`vFOV 60°`), Blender affiche en temps réel le ciel 360° (`assets/clouds/sky-clouds-pano.webp`), le disque solaire orienté selon `IB_Studio_Sun`, l'eau ridée, les décors PBR linkés (`Arwing`, `Oil Rigs`, `Sea Stacks`, `Canyon Bridge`, `Jungle Arch`) ainsi que les **imposteurs de forêt S3** (`parallax_s3_atlas.webp`, `foliage_s3_atlas.webp`, `gorge_s3_backdrop.webp` et back-walls latéraux) et les ombres EEVEE portées :

![Comparaison 80 % ISO Blender 5.3.0 EEVEE vs Docs Labo 3D sur S1 Ocean, S2 Red Canyon et S3 Guiana Amazon avec imposteurs S3](/images/studio-phase3/09_blender_80iso_s1_s2_s3.webp)

---

## Étape 2 — Orienter `IB_Studio_Sun` (`R`) → Ombres statiques re-bakées en direct

1. Sélectionnez **`IB_Studio_Sun`** dans la Vue 3D Blender et tournez-la (`R`, **sans cliquer `Push`**).
2. Le timer persistant `_timer_pump` (`sync_sun_lamp_live`) pousse `lighting.sunDir` en `< 1 ms` (`Live Biome OK (ocean 0.7ms)`).
3. `staticShadows.setSunDirectionOverride()` re-bake immédiatement la shadowmap GPU sur le nouvel angle et coupe la shadowmap eau pré-bakée figée (`s1_p1.webp`) : **les ombres des plates-formes et rochers pivotent en parfaite cohérence avec le soleil**.

![Étape 2 — Rotation live de IB_Studio_Sun via _timer_pump (0.7 ms) : les ombres statiques sur l'océan et les oil-rigs pivotent en direct](/images/studio-phase3/02_s1_sun_shadows_live.webp)

---

## Étape 3 — Ajuster Ciel, Fog, Eau, Houle & Palette PBR (`Rock` / `Cliff`)

Modifiez les couleurs **`Zen` / `Mid` / `Hor` / `Sun` / `Fog` / `Water`**, les sliders **`Swell` / `Foam` / `Mist`** et les palettes PBR **`Rock` / `Cliff`** (`reliefRockMat`, `reliefRockDarkMat`, `canyonRockMat`, `canyonButteMat`, `canyonBoulderMat`, `canyonCliffMat`) :

- La Vue 3D Blender (ciel + plan d'eau) et Iron Bastion WebGL2 (ciel, eau, rochers teintés en direct) se mettent à jour simultanément sans recompiler de shader.

![Étape 3 — Sliders coucher de soleil et palette PBR Rock (rochers S1 teintés en direct) synchronisés entre Blender et WebGL2](/images/studio-phase3/03_s1_sunset_pbr_rock.webp)

---

## Étape 4 — Sculpter **Terres+Eaux** (`Guides` → `LUT Push`, R8 `128×256`)

1. Cliquez sur **`Guides`** (`ib_studio.biome_create_landwater`) : crée la courbe Bézier **`IB_River_Channel`** et l'îlot **`IB_Islet_01`** dans `IB_LandWater_Guides`.
2. Éditez la courbe (`Tab`), déplacez les îlots (`G`/`S`) et réglez **`River HW`**.
3. Cliquez sur **`LUT Push`** (`ib_studio.biome_compile_lut`) :
   - Compile la LUT R8 `128×256` (`32 KiB`), **la texture en direct sur `IB_Biome_WaterFloor` dans Blender** ET l'envoie vers WebGL2 (`uLandWaterMode = 2`, `isOverWater()` `0,065 µs`, `bake_water_shadows.mjs`).

![Étape 4 — Terres+Eaux : courbe Bézier et îlot compilés en LUT R8 128×256 affichée simultanément sur le sol Blender et l'eau WebGL2](/images/studio-phase3/04_s1_landwater_lut.webp)

---

## Étape 5 — Basculer en 1 clic sur `S2 Canyon` et `S3 Amazon` (`Sync Sector`)

Avec **`Sync Sector`** coché, cliquer **`S2 Canyon`** ou **`S3 Amazon`** met à jour l'aperçu 3D Blender **et saute automatiquement dans le vrai Secteur 2 ou Secteur 3 WebGL2** :

- **`S2 Canyon`** : ciel ocre, ponts, mesas, falaises rouges (`Cliff` PBR éditable en direct) et rivière de canyon.
- **`S3 Amazon`** : `IB_Biome_WaterFloor` à `Z = 14 m` avec la rivière sinueuse et les berges vertes visibles dans Blender face à la jungle, aux carbets et à la brume fluviale WebGL2.

![Étape 5a — 1-clic S2 Canyon : ciel canyon Blender et saut automatique dans le vrai Secteur 2 Red Canyon WebGL2](/images/studio-phase3/05_s2_canyon_live.webp)

![Étape 5b — 1-clic S3 Amazon : rivière et berges vertes prévisualisées dans Blender face au vrai Secteur 3 Guiana Amazon WebGL2](/images/studio-phase3/06_s3_amazon_live.webp)

---

## Étape 6 — Contrôles ISO Labo 3D (`Clouds` / `Shadows`), `Save JSON` & `Reset`

Comme dans le **[Labo 3D Biomes & Shaders](/labo/biomes-et-shaders)**, basculez directement depuis Blender :

- **`Clouds`** : `Legacy 2D | Pano 2.5D | Ultra`
- **`Shadows`** : `Off | On (PCF) | Debug` (masque d'ombres statiques en direct) + **`Contrast`** (`0..1`)
- **`Save JSON`** : écrit vos réglages dans `assets/studio/biomes/{ocean,canyon,amazon}.json` (recompiler ensuite via `task blender:biomes:compile`).
- **`Reset`** : restaure instantanément le biome canonique (`SUN_DIR` + shadowmaps eau pré-bakées + matériaux d'origine).

![Étape 6a — Contrôles ISO Labo : Shadows Debug et Clouds Legacy 2D pilotés en direct depuis Blender](/images/studio-phase3/07_labo_shadows_debug.webp)

![Étape 6b — 1-clic Reset : restauration canonique du Secteur 1 Ocean, du soleil SUN_DIR et des ombres pré-bakées](/images/studio-phase3/08_reset_canonical_s1.webp)

---

## Étape 7 — Rendu Raytracé Haute Qualité (`Cycles HQ` & `task blender:biome:render`)

Pour produire un rendu **Cycles Path-Traced GI** avec vrais reflets raytracés sur l'eau ridée (Arwing, arche, lanternes, canopée) et ombres douces physiques :

1. **En 1 clic dans Blender** (panneau `Biome Studio (S1–S3)`) : cliquez sur **`Cycles HQ`** (`ib_studio.biome_cycles_preset`), qui configure `Cycles`, `64 spp` adaptatif (`threshold = 0.02`), **`OpenImageDenoise`**, `AgX` et **`transparent_max_bounces = 32`** *(obligatoire pour éviter les carrés noirs alpha sur les 4 ceintures d'imposteurs forêt S3)*, puis appuyez sur **`F12`**. Cliquez **`EEVEE RT`** pour revenir instantanément au viewport temps réel.
2. **Ou en 1 commande CLI headless** (défaut `BIOME=amazon`, sortie `.cache/studio/renders/biome_<key>_cycles_hq.png`) :

```sh
task blender:biome:render BIOME=ocean   # S1 Ocean (1280×720, 64 spp)
task blender:biome:render BIOME=canyon  # S2 Red Canyon (1280×720, 64 spp)
task blender:biome:render BIOME=amazon  # S3 Guiana Amazon (défaut)
# Exemple aperçu rapide (~25–35 s) avec sortie personnalisée :
task blender:biome:render BIOME=canyon SAMPLES=32 RES_X=960 RES_Y=540 OUT=/tmp/s2.png
```

![Étape 7 — Rendu Cycles Path-Traced GI HQ de S3 Guiana Amazon (1280×720, 64 spp, OpenImageDenoise, Transparent=32)](/images/studio-phase3/11_blender_s3_cycles_raytraced_hq.webp)

| Moteur | Ce qu'on gagne | Coût / Limites mesurées |
| :--- | :--- | :--- |
| **EEVEE Next (défaut, GPU)** | Interactif temps réel sur GPU (`~15–35 ms/frame`), luminosité proche du jeu WebGL2 | Reflets & GI approchés (screen-space) |
| **Cycles HQ (100 % CPU Flatpak)** | Vrais reflets raytracés (Arwing, arche, lanternes, canopée), GI multi-rebonds, `0` artefact alpha (`T=32`) | **100 % CPU** dans Flatpak sur Intel Iris Xe (`CUDA`/`HIP` absents, `ONEAPI` exige Intel Arc Xe-HPG) : `~30 s` (`960×540 32 spp`), **`1m52s`** (`1280×720 64 spp`), `~4–6 min` (`1080p 128 spp`) ; eau plus sombre sous canopée par vraie occlusion GI |

---

## Commandes CI & Garde-fous sécurité

```sh
task blender:biome:s1        # Ouvrir S1 Ocean (0 clic, 80 % ISO, sortie propre exit 0)
task blender:biome:s2        # Ouvrir S2 Red Canyon (0 clic, 80 % ISO, sortie propre exit 0)
task blender:biome:s3        # Ouvrir S3 Guiana Amazon + imposteurs S3 (0 clic, sortie propre exit 0)
task blender:biome:render    # Rendu headless Cycles Path-Traced GI HQ (BIOME=amazon|ocean|canyon)
task blender:biomes:compile  # Valider assets/studio/biomes/{ocean,canyon,amazon}.json -> src/core/biomesBuiltin.js
task blender:biomes:check    # Parité SHA-256 CI
task blender:check           # Tests Node (biome_phase3.test.mjs) + Blender 5.3.0 headless
task blender:phase3:e2e      # Preuve Split-Screen E2E S1–S3 (8 planches PNG + H.264 MP4 ffprobe, 0 orphelin)
```

- **Sécurité bridge** : `biome.patch` rejette tout rôle autre que `blender`/`cli`, borne à `60 msg/s`, valide les bornes RGB/LUT (`<= 32 KiB`) et bloque toute traversée de chemin (`..`, `\\`).
- **Zéro fuite production** : `src/core/studioBiomePatch.js` et `src/app/studioLiveBridge.js` sont stubbés `0 B` dans `dist/`.
