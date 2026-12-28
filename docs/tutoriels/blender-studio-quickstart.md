# Tutoriel : Blender Studio Quickstart (1-Clic)

Éditer n'importe lequel des **32 modèles 3D** d'Iron Bastion (Arwing, ennemis, boss, décors & faune S3) avec aperçu WebGL2 temps réel, **zéro copier-coller de token**, **zéro clic Connect** et **mise à jour live à chaque `Ctrl+S`**.

## 1. Lancer le Studio Workbench (`task blender:workbench`)

Un seul ordre démarre le serveur HTTP dev, le pont WebSocket local (`127.0.0.1`) avec token de session aléatoire et ouvre votre navigateur sur le **Studio Workbench** :

```sh
task blender:workbench
```

- **Sélecteur 32 entités** : basculez instantanément entre `Ships` (`1`), `Enemies S1–S3` (`9`), `Bosses S1–S3` (`3`) et `Scenery & Faune S1–S3` (`19`, incluant `jungle_wildlife`) sur un plateau analytique WebGL2 avec les vrais shaders du moteur.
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

## 9. Régler les FX, Post-FX & Banc Sandbox 1-Clic (`task blender:fx:studio`)

Ouvrez en **1 commande** la scène Arwing MK-IV dans Blender `5.3.0` (onglet dédié **`IB FX`**), le bridge WebSocket local et le **jeu WebGL2 automatiquement démarré en Mode Photo** (`?studio=1&fxStudio=1`, `0` clic dans le navigateur) :

```sh
task blender:fx:studio
```

1. **Vérifier le statut live** : l'en-tête **`IB FX`** affiche **`✓ FX OK (0.6ms)`** dès que le jeu WebGL2 est synchronisé (si vous fermez l'onglet du navigateur, le statut bascule en **`Jeu WebGL2 non connecte`** avec un bouton 1-clic **`Ouvrir Jeu WebGL2`**).

![Étape 1 FX Studio — Blender 5.3.0 sur la scène Arwing MK-IV (onglet IB FX) synchronisé en direct avec Iron Bastion WebGL2 ouvert automatiquement en Mode Photo](/images/studio-phase5/01_canonical_live.webp)

2. **Profils, sliders Post-FX & Couleurs HDR live (`< 1 ms`)** : choisissez un profil (`Canonical`, `Cinematic Warm`, `High Contrast Cyber`, `Clean HUD`), déplacez **Exposition AgX / Bloom Kawase / Ombres-Chaud / Roll-Blast** ou changez une couleur **`Role HDR`** (`Arwing Engine`, `Boss Muzzle`…).

![Étape 2 FX Studio — Profil High Contrast Cyber, sliders AgX/Bloom/Grading et teinte HDR Arwing Engine répercutés instantanément dans WebGL2](/images/studio-phase5/02_postfx_cyber_hdr_live.webp)

3. **Comparateur `FXAA Split-View` 1-clic** : cochez **`FXAA Split-View`** pour afficher la ligne cyan verticale comparant FXAA ON (gauche) vs OFF (droite) en direct.

![Étape 3 FX Studio — Toggle FXAA Split-View actif avec ligne cyan verticale dans WebGL2](/images/studio-phase5/03_fxaa_split_view.webp)

4. **Banc Sandbox 1-clic au ralenti (`0.25×`..`1.0×`)** : cliquez **`0.25x`** puis testez **`Fireball`**, **`Blast Wave`**, **`Roll Warp`**, **`Boss Beam`** et **`Water Splash`** (zéro effet de bord sur les replays `IBR2`), puis **`Save`** (écrit `assets/studio/vfx/*.json`) ou **`Reset`** (retour prod).

![Étape 4 FX Studio — Trigger 1-clic Fireball PBR au ralenti 0.25x depuis Blender vers WebGL2](/images/studio-phase5/04_sandbox_fireball_025x.webp)

![Étape 5 FX Studio — Trigger 1-clic Boss Beam HDR au ralenti 0.25x depuis Blender vers WebGL2](/images/studio-phase5/07_sandbox_boss_beam_025x.webp)

![Étape 6 FX Studio — Sauvegarde JSON et Reset Canonique 1-clic restaurant l'état de production](/images/studio-phase5/09_save_reset_canonical.webp)

## 10. Éditer l'UI/UX 1:1, Contraste WCAG & Safe-Zones Caméra 1-Clic (`task blender:ui`)

Ouvrez en **1 commande** l'IDE **1:1 ISO `IB UI`** dans Blender `5.3.0` (Biome 3D S1–S3 EEVEE Next `AgX` + Arwing + caméra Chase `61,93°` + fond HUD DOM/CSS transparent pixel-exact) synchronisé avec le **Web Studio Overlay** (`?studio=1&uiStudio=1`, `0 B` en prod) :

```sh
task blender:ui
```

1. **Vérifier l'écran titre 1:1 & les 4 cartes secteurs (`S1–S4+`)** : Blender et WebGL2 affichent en parité 1:1 la verrière `#start-screen` avec `S4 STUDIO GAUNTLET` chargé dynamiquement depuis `assets/studio/levels/index.json`.

![Étape 1 UI Studio — Parité 1:1 Écran Titre S1–S4+ (STUDIO GAUNTLET) entre caméra Blender 61.93° et WebGL2](/images/studio/phase6-01-title-s4-overlay-16-9.webp)

2. **Éditer directement depuis Blender `IB UI` (`< 20 ms`) & vérifier WCAG AA/AAA** : modifiez couleurs sRGB (`COLOR_GAMMA`), opacités ou marges HUD (`Pad X/Y`, `HUD Scale`) dans **`IB UI`** sans quitter Blender, et contrôlez le ratio WCAG 2.1 + **`HC` (`prefers-contrast: more`)**.

![Étape 2 UI Studio — Édition live depuis Blender IB UI (#52e5ff, Pad X 34 px) et contrôleur WCAG AA/AAA](/images/studio/phase6-02-live-theme-wcag.webp)

3. **Activer les Safe-Zones DOM 1:1, prévisualiser `BOSS` / `MOBILE 20:9` & persister (`Save` / `Rollback`)** : cochez **`Safe-Zones`** (mesurés par `getBoundingClientRect()` sur le vrai DOM), testez l'état **`Boss`** (Boss 3D + HUD Boss) ou **`Mobile`** (`2400×1080` + commandes tactiles), puis cliquez **`Save`** ou **`Rollback`**.

![Étape 3 UI Studio — HUD Corridor 16:9 transparent + Safe-Zones DOM 1:1 dans Blender et WebGL2](/images/studio/phase6-03-corridor-hud-backdrop.webp)

![Étape 4 UI Studio — Mode Mobile 20:9 (2400x1080 + HUD tactile complet + Safe-Zones Touch) synchronisé 1:1](/images/studio/phase6-05-mobile-20-9-safezones.webp)

## 11. Éditer les Cinématiques & Caméras S1–S3 sur la Timeline/NLA (`task blender:cinematics`)

Ouvrez en **1 commande** le studio cinématique **`IB Cinematics`** dans Blender `5.3.0` (Stage 1:1 S1–S3, rig `IB_Cinema_Cam` / `IB_Cinema_Target` + focale `mm` 1:1 `vFOV` + `Roll`, marqueurs `SIM_EVENT`, gizmos sécurité `2,2 m / 7,5 m`, rigs articulés Arwing/Boss/30 vertèbres Mecha-Boa, piste audio VSE) synchronisé avec `debugClock` WebGL2 (`< 20 ms`) :

```sh
task blender:cinematics
```

1. **Importer & scroller les 14 séquences S1–S3 (`< 20 ms`)** : cliquez **`Load Sequence`** ou **`Import All`** (piste NLA `IB_Cinematics`), cochez **`Live Scrub (<20ms)`** et déplacez la tête de lecture pour piloter `debugClock` WebGL2 en direct.

![Étape 1 Cinématiques — Stage 1:1 S1 Boss Reveal (IB Cinematics, f60, marqueurs SIM_EVENT) synchronisé avec WebGL2](/images/studio/phase4-01-s1-boss-reveal.webp)

2. **Sculpter en `SPLINE_KEYFRAMES` & contrôler les gizmos de sécurité (`2,2 m / 7,5 m`)** : chargez `s1_boss_reveal_hero_spline`, poussez le patch via **`Push Spline Live`**, vérifiez les gizmos `IB_Safety_Floor_2_2m` / `IB_Safety_Ship_7_5m` et cliquez **`Clamp Safety`** en cas d'alerte rouge.

![Étape 2 Cinématiques — Hero Spline SPLINE_KEYFRAMES poussé en direct vers WebGL2](/images/studio/phase4-03-spline-keyframes.webp)

![Étape 3 Cinématiques — Gizmos de sécurité applyCameraSafetyBounds (2.2 m sol / 7.5 m vaisseau) et clamp automatique](/images/studio/phase4-04-safety-bounds.webp)

3. **Rigs articulés (ailes Arwing, tourelles Boss, 30 vertèbres Mecha-Boa), faune S3 & audio VSE** : basculez sur `s2_boss_reveal` ou `s3_boss_reveal` pour inspecter les tourelles `TRACK_TO`, les `30` vertèbres articulées, la faune S3 `jungle_wildlife` et la piste sonore VSE synchronisée sur les marqueurs (`Sync VSE Audio`).

![Étape 4 Cinématiques — S3 Guiana Amazon (Mecha-Boa 30 vertèbres, faune S3 et piste audio VSE synchronisée)](/images/studio/phase4-06-s3-mecha-boa-vse.webp)

> Pour le pipeline complet d'authoring 3D, l'édition de niveaux JSON-First (`S4+`), l'éditeur de biomes S1–S3, les **9 étapes FX & Post-FX Studio + Sandbox** (Phase 5), le guide complet **UI/UX Studio Hybride & Safe-Zones** (Phase 6), les contrats sécurité du bridge et la publication prod opt-in (`--publish`), consultez [Authoring 3D Blender Studio](../how-to/blender-studio-authoring-3d.md), [Architecture Pipeline 3D](../explanation/blender-studio-pipeline-3d.md), [Level Editor Blender Studio](../how-to/blender-studio-level-editor.md), [Biome Editor Blender Studio](../how-to/blender-studio-biome-editor.md), [FX & Post-FX Studio](../how-to/blender-studio-fx-postfx.md), [UI/UX Studio Hybride & Safe-Zones](../how-to/blender-studio-ui-ux.md) et la [Référence des commandes Taskfile](../reference/commandes-taskfile.md).
