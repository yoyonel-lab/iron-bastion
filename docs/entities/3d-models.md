# Inspecteur 3D Interactif (Vaisseaux, Bosses & Mégastructures)

Cette page embarque directement les constructeurs procéduraux du moteur (`src/entities/*.js`, `src/graphics/textures.js` et `src/graphics/materials.js`) dans des canevas **Three.js + OrbitControls** temps réel. Vous pouvez inspecter les **14 modèles 3D**, activer/désactiver le **Relief Mapping POM (`6+1`)**, les **animations procédurales**, le mode **Wireframe**, et vérifier le budget exact de **draw calls (`meshes`)** et **triangles**.

---

## 1. Banc CAD & Télémétrie de Vol — Arwing MK-IV (Star Fox Zero / 2026 HD)

Testez en temps réel la **vue éclatée CAD (`0..100%`)** des 7 sous-ensembles matériaux pré-fusionnés, les **surfaces de contrôle articulées** (`ailerons` + `rudders`), la **postcombustion plasma (`shockDiamond`)**, le **Tonneau Défensif (`rollSpinPivot` + bouclier hexagonal `rollRibbon`)** et les **5 angles de caméra** :

<ThreeArwingInspector :height="460" />

---

## 2. Catalogue 3D Interactif — Escadrilles Ennemies & Chasseur

Sélectionnez un appareil dans la liste déroulante pour inspecter son maillage lofté (`buildLoftedHull` / `buildSweptAirfoil`) et ses surfaces de contrôle articulées :

<ThreeModelViewer initial-model="xfoil" :height="460" />

### Architecture géométrique des vaisseaux

| Modèle | Module source | Draw Calls (`meshes`) | Caractéristiques de modélisation |
| :--- | :--- | :--- | :--- |
| **Arwing MK-IV (Star Fox Zero / 2026 HD)** | `src/entities/ArwingRig.js` | `15` (fusionné par matériau) | Cône de nez titane (`slateMat`), fuselage flèche à épine dorsale haute + insignes rouges d'escadron (`redTrimMat`) et chevrons dorés, verrière saphir sombre multi-montants (`MeshPhysicalMaterial` clearcoat), **monolithes G-Diffuser bleu cobalt 3D (`buildLoftedHull` inclinés à `12.6°`)** avec tranchée d'accélérateur mi-flanc et canons laser avant, ailes en flèche à 3 dents de bord d'attaque, baies d'actionneurs grises et **pointes d'ailes jaune vif (`yellowTipMat`)**, ailerons/gouvernes mobiles, tuyère vectorielle octogonale + cône de Mach |
| **Venom X-Foil** | `src/entities/enemies.js` | `3` (fusionné depuis `17`) | Cœur bio-mécanique facetté, 4 ailes en X avec membranes énergétiques cyan/violet segmentées |
| **Crimson Spire Frigate** | `src/entities/enemies.js` | `3` | Frégate lourde à double flèche dorsale/ventrale, nacelles latérales et tuyères ioniques |
| **Hydro-Skimmer** | `src/entities/enemies.js` | `3` | Catamaran d'assaut rasant la surface de l'eau avec sillages d'écume |
| **Canyon Interceptor** | `src/entities/enemies.js` | `3` (fusionné depuis `6`) | Chasseur léger à ailes en flèche inversée pour les embuscades du canyon |
| **River Crawler** | `src/entities/enemies.js` | `4` | Barge blindée amphibie à tourelle double canon plasma |
| **Canyon Gunship** | `src/entities/enemies.js` | `4` (fusionné depuis `9`) | Canonnière lourde bimoteur à rotors annulaires et tir en éventail |

---

## 3. Bosses de Fin de Secteur (Dreadnought & Forteresse Aérienne)

Inspectez les deux bosses multi-phases avec leurs dômes de bouclier Fresnel/additifs, rotors énergétiques, tourelles AA et cœurs blindés :

<ThreeModelViewer initial-model="goliath" :height="460" />

- **Sector 01 — Porte-Avions Cuirassé *Iron Bastion*** (`src/entities/IronBastionBoss.js`) :
  - **Sub-phase A** : 3 générateurs de bouclier sous dômes Fresnel (`fresnelDomeMat`) + 4 tourelles AA doubles à recul dynamique (`barbettes`).
  - **Sub-phase B** : ouverture des volets blindés (`shutterL`/`shutterR`) exposant le cœur du pont (`coreSphere`).
- **Sector 02 — Forteresse Aérienne *Canyon Goliath*** (`src/entities/CanyonGoliathBoss.js`) :
  - Silhouette cruciforme en lévitation avec 4 nacelles propulsives radiales, 4 lames broyeuses diagonales à émetteurs plasma verts (`finTips`), 4 tourelles rotatives et un **canon laser plasma central** (`CHARGE` &rarr; viseur télégraphe &rarr; `FIRE`).

---

## 4. Mégastructures & Décors Procéduraux (Relief Mapping POM `6+1`)

Basculez la case **Relief POM** dans la barre d'outils pour observer l'effet du shader de **Steep Cotangent Parallax Mapping (`6+1` pas)** sur les textures Sobel de roche et de blindage :

<ThreeModelViewer initial-model="oilrig" :height="460" />

- **Offshore Oil Rig** (`src/entities/scenery.js`) : 4 jambes en béton/acier permettant le passage en rase-mottes sous le tablier (`deckY = 12.2`), treillis croisés, réservoirs sphériques, grue, derrick, balise stroboscopique rouge et torchère HDR animée avec panache de fumée.
- **Marine Radar Bastion** (`src/entities/scenery.js`) : îlot fortifié avec parabole radar rotative et collerette d'écume.
- **Red Canyon Bridge & Arizona Butte** (`src/entities/canyonScenery.js`) : pont métallique enjambant la rivière (passage dessus/dessous entre les piles) et pitons de grès rouge stratifiés.
- **G-Rings** (`src/entities/scenery.js`) : anneaux toriques d'or (réparation bouclier `+28%`) et anneaux bleus Hyper (amélioration d'arme + bouclier).
