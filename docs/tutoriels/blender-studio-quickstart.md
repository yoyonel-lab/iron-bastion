# Tutoriel : Blender Studio Quickstart (1-Clic)

Éditer n'importe lequel des **31 modèles 3D** d'Iron Bastion (Arwing, ennemis, boss, décors) avec aperçu WebGL2 temps réel, **zéro copier-coller de token**, **zéro clic Connect** et **mise à jour live à chaque `Ctrl+S`**.

## 1. Lancer le Studio Workbench (`task blender:workbench`)

Un seul ordre démarre le serveur HTTP dev, le pont WebSocket local (`127.0.0.1`) avec token de session aléatoire et ouvre votre navigateur sur le **Studio Workbench** :

```sh
task blender:workbench
```

- **Sélecteur 31 entités** : basculez instantanément entre `Ships` (`1`), `Enemies S1–S3` (`9`), `Bosses S1–S3` (`3`) et `Scenery S1–S3` (`18`) sur un plateau analytique WebGL2 avec les vrais shaders du moteur.
- **Compteurs GPU temps réel** : `Tris`, `Draw Calls` (par frame) et `Meshes`, plus pastille **`LIVE`** dès connexion au bridge.

![Studio Workbench WebGL2 : Arwing MK-IV sur grille analytique, sélecteur 31 entités et compteurs Tris / Draw Calls / Meshes](/images/studio-quickstart/workbench-31-entities.webp)

## 2. Inspecter sous tous les angles, Hitboxes OBB, AO Debug & PBR live

### Presets caméras (`3/4`, `Cockpit`, `Profil`, `Top`, `Reset`)

Cliquez sur les 4 presets caméras (ou orbitez librement à la souris) pour cadrer chaque modèle quelle que soit sa taille (de l'Arwing aux décors monumentaux comme `Waterfall Plateau`).

![Quatre presets caméras live dans le Studio Workbench : 3/4, Cockpit, Profil et Top](/images/studio-quickstart/workbench-camera-presets.webp)

### Inspecteurs `Hitboxes OBB` et `AO Debug`

- **`Hitboxes OBB`** : superpose les boîtes de collision physiques exactes (ex. `14` boîtes sur l'Arwing MK-IV).
- **`AO Debug`** : bascule en vue diagnostic **Baked AO R8** pour vérifier l'occlusion ambiante et les UV2.

![Comparatif inspecteurs Workbench : Gauche Hitboxes OBB 14 boîtes | Droite AO Debug Baked AO R8 actif](/images/studio-quickstart/workbench-obb-and-ao-debug.webp)

### Livrées Arwing & Sliders PBR live (`material.patch`)

Testez en temps réel les **6 livrées** (`Corneria Classic`, `Star Wolf`, `Stealth Carbon`, `Valkyrie Gold`, `Crimson Ace`, `Emerald Viper`), **3 finitions** (`Matte`, `Satin`, `Metallic`) et les curseurs **`Teinte / Rough / Metal / Emissive`** (bouton **`Rst`** pour revenir à l'état d'origine).

![Comparatif matériaux live Workbench : Gauche Livrée Star Wolf Metallic | Droite Sliders PBR live teinte or métallique](/images/studio-quickstart/workbench-livery-pbr-live.webp)

## 3. Ouvrir ou basculer dans Blender en 1 clic (`0` relance)

1. Sélectionnez votre entité dans le Workbench (ex. `Arwing MK-IV` ou `Boss S1 — Iron Bastion`).
2. Cliquez **`Éditer dans Blender`** :
   - Si Blender est fermé, le pont lance **Blender 5.3.0** sur le `.blend` cible en **`Material Preview`** et **auto-connecte** le WebSocket (`Status: LIVE`, `Auto-Push on Ctrl+S` coché).
   - Si Blender est déjà ouvert, la **même fenêtre** bascule instantanément (`ws_switch`) sans relancer Blender ni perdre la connexion WebSocket.

![Switch 1-clic vers Boss S1 Iron Bastion dans la même fenêtre Blender en Material Preview avec connexion LIVE conservée](/images/studio-quickstart/blender-1click-switch.webp)

### Switch depuis le panneau N (`Load`) & garde-fou `is_dirty`

Dans le panneau N **`Iron Bastion`** → **`Assets 3D (Live)`**, choisissez une entité dans `Entity` puis cliquez **`Load`** :

- Si la scène courante a des modifications non sauvegardées (`is_dirty`), le switch est **bloqué** avec le message `Unsaved changes — save (Ctrl+S) or retry with Force` pour éviter toute perte de travail.
- Une fois sauvegardé (ou avec `Force`), la nouvelle entité (ex. `xfoil.blend`) se charge dans la même fenêtre en conservant **`Status: LIVE`**.

![Panneau N Blender : Gauche blocage garde-fou is_dirty sur Iron Bastion | Droite chargement de xfoil.blend dans la même fenêtre avec connexion LIVE conservée](/images/studio-quickstart/blender-load-dirty-guard.webp)

## 4. Modifier la géométrie en `Edit Mode` (`Tab`)

1. Sélectionnez le mesh cible dans la Vue 3D Blender (ex. `arwing_whiteMat`).
2. Appuyez sur **`Tab`** pour passer en **`Edit Mode`** et déplacez, mettez à l'échelle ou extrudez les sommets/arêtes (`G`, `S`, `E`).
3. Repassez en `Object Mode` (`Tab`) pour vérifier la silhouette et les cages physiques **`Toggle OBB Hitboxes`**.

![Arwing MK-IV en Edit Mode dans Blender 5.3.0 avec panneau Iron Bastion Studio actif](/images/studio-quickstart/blender-edit-mode-arwing.webp)

## 5. Ajuster les matériaux (`Material Properties` & graphe `Principled BSDF`)

Dans l'éditeur **Properties** (colonne droite, onglet **`Material Properties`**) et le **Shader Editor** (`Principled BSDF`), éditez `Base Color`, `Metallic`, `Roughness`, `IOR`, `Normal` et `Emission` (textures PBR/AO liées en relatif, `0` image packée).

![Material Properties Principled BSDF et Shader Node Editor de arwing_whiteMat dans Blender 5.3.0](/images/studio-quickstart/blender-material-shading.webp)

## 6. Sauvegarder (`Ctrl+S`) → Hot-Swap live automatique

1. Appuyez simplement sur **`Ctrl+S`** dans Blender.
2. Le handler `@persistent save_post` (`Auto-Push on Ctrl+S`, anti-boucle/debounce `0.75 s`) exécute automatiquement **`Validate Asset`** (budget triangles, UV2 `UVMap_AO`, Empties) puis **`Export & Push Mesh`** (`.glb` confiné dans `.cache/studio/live/`).
3. Le **Studio Workbench WebGL2** met à jour la géométrie en place (`+0` draw call, `+0` recompilation shader) en `< 1 s`.

![Split-Screen Workbench WebGL2 et Blender GUI : déformation des ailes et hot-swap live automatique après Ctrl+S](/images/studio-quickstart/ctrl-s-live-autopush.webp)

## 7. Revenir au modèle d'origine en 1 clic (`Rollback`)

Cliquez **`Rollback`** dans le Workbench (ou **`Rollback Procedural`** dans Blender) pour restaurer instantanément les meshes procéduraux d'origine (`13` meshes restaurés sur l'Arwing MK-IV).

![Split-Screen Workbench WebGL2 et Blender GUI : Rollback procédural 1-clic restaurant la géométrie Arwing d'origine](/images/studio-quickstart/workbench-rollback-live.webp)

## 8. Visualiser & éditer les biomes S1–S3 en direct (`Biome Studio (S1–S3)`)

Ouvrez directement un biome en **0 clic** (caméra Labo `60°`, nuages 360°, décors PBR + imposteurs S3, sans splash, sortie propre `exit 0` sur fermeture ou `Ctrl+C`) :

```sh
task blender:biome:s1   # S1 Ocean
task blender:biome:s2   # S2 Red Canyon
task blender:biome:s3   # S3 Guiana Amazon (imposteurs forêt/feuillages/gorge)
```

![Ouverture 0-clic S3 Guiana Amazon dans Blender 5.3.0 : caméra Labo 60°, imposteurs forêt S3 et panneau Iron Bastion](/images/studio-phase3/10_blender_biome_s3_0click_gui.webp)

Dans le panneau N **`Iron Bastion`** → **`Biome Studio (S1–S3)`** :

1. Basculez en 1 clic **`S1 Ocean`**, **`S2 Canyon`** ou **`S3 Amazon`** (avec **`Labo Stage`** + **`Labo Cam`**), et tournez **`IB_Studio_Sun`** (`R`) pour re-baker les ombres statiques GPU en direct (`< 1 ms`).
2. Ajustez les curseurs Ciel/Fog/Eau/PBR (`Rock`/`Cliff`), contrôles Labo (`Clouds` / `Shadows`), ou sculptez une rivière Bézier + îlots via **`Guides`** → **`LUT Push`**, puis **`Save JSON`** ou **`Reset`**.
3. Pour un **rendu raytracé Cycles GI HQ**, cliquez **`Cycles HQ`** (`64 spp`, `OpenImageDenoise`, `Transparent = 32`) puis **`F12`**, ou lancez en CLI : `task blender:biome:render BIOME=amazon`.

![Biome Studio S1–S3 : sliders coucher de soleil et palette PBR Rock en direct](/images/studio-phase3/03_s1_sunset_pbr_rock.webp)

![Biome Studio S1–S3 : courbe Bézier et îlot compilés via LUT Push dans Blender et WebGL2](/images/studio-phase3/04_s1_landwater_lut.webp)

![Biome Studio S1–S3 : bascule 1-clic vers S3 Amazon avec rivière prévisualisée dans Blender](/images/studio-phase3/06_s3_amazon_live.webp)

![Rendu Cycles Path-Traced GI HQ de S3 Guiana Amazon (1280×720, 64 spp, OpenImageDenoise, Transparent=32)](/images/studio-phase3/11_blender_s3_cycles_raytraced_hq.webp)

> Pour le pipeline complet d'authoring 3D, l'édition de niveaux JSON-First (`S4+`), l'éditeur de biomes S1–S3, les contrats sécurité du bridge et la publication prod opt-in (`--publish`), consultez [Authoring 3D Blender Studio](../how-to/blender-studio-authoring-3d.md), [Architecture Pipeline 3D](../explanation/blender-studio-pipeline-3d.md), [Level Editor Blender Studio](../how-to/blender-studio-level-editor.md), [Biome Editor Blender Studio](../how-to/blender-studio-biome-editor.md) et la [Référence des commandes Taskfile](../reference/commandes-taskfile.md).
