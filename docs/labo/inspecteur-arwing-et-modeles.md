# Labo 3D : Inspecteur Arwing & 29 Modèles Loftés (Hitboxes Physique SSOT)

Laboratoire WebGL2 interactif exécutant directement les constructeurs géométriques (`src/entities/*.js`, `src/graphics/textures.js`, `src/graphics/materials.js`) **et les primitives exactes du moteur physique** (`src/physics/geometry.js` : 8 OBBs Arwing, multi-zones ennemis `weakpoint ×1.5 / body ×1.0 / limb ×0.65`, 5 classes d'obstacles décors) avec pause automatique hors écran (`IntersectionObserver`) et libération GPU (`dispose()`).

> Pour les tableaux complets de draw calls et triangles, consultez [Référence : Presets & Spécifications](../reference/presets-et-telemetrie.md), [Collisions, Physique SAT/MTV & Debug ST4D](../explanation/collisions-et-debug-st4d.md) et [Ambient Occlusion Hybride PBR (3 Couches)](../explanation/ambient-occlusion-pbr.md).
>
> Chaque banc ci-dessous inclut un **environnement IBL Studio PBR (`PMREMGenerator` 4 softboxes + dôme horizon)**, un éclairage 3-points + **Bloom HDR sélectif** (`seuil > 1.02`, activables en direct via `IBL Studio` et `Bloom HDR`), un **sélecteur Ambient Occlusion live (`Full (PBR) / Off / Carte AO (Debug)`)**, un slider `Intensité` (`0..1.5`) et la télémétrie en temps réel de l'attribut baké `aAoOcc`.
>
> En sélectionnant **`G-Rings (Standard & Upgrade)`** dans la section 4, inspectez le tore **Or 24K / Titane-Cyan** avec champ magnétique interne réactif à la proximité (`Proximité Vaisseau 0–100 %`), la sphère de collecte SSOT (`r = 3.6 u`) et déclenchez en direct la séquence d'**activation magnétique + contraction d'aura** (`Or`, `Or + Réparation Aile`, `Cyan`). Dans la section 1 (**Arwing MK-IV**), testez également la **coque électrique/magnétique conforme** (`Infusion Bouclier (Or)`, `Infusion Laser (Cyan)` et `Réparer (+G-Ring)`).
>
> Inclut également le toggle **« Inspection Topologique »** (`showTopology`, `modelTopologyOverlay.js` + `src/core/meshTopology.js`) : overlay 3D live sur les 29 modèles et entités du jeu mettant en évidence les boucles de bord ouvertes `∂M` (**rouge**), arêtes non-manifold et sommets _bow-tie_ (**jaune**), conflits d'orientation / winding / shells inversés (**magenta**), auto-intersections BVH (**violet**), ainsi qu'un badge live de Watertight (`WATERTIGHT (∂M = ∅)` / `PATHOLOGIES TOPO`).

## 1. Banc CAD, Décomposition Structurale & Télémétrie — Arwing MK-IV (8 OBBs SSOT)

Inspectez la vue éclatée (`0..100 %`), les **8 OBBs physiques synchronisées en temps réel** (incluant inclinaison sur la tranche/roulis/lacet/tonneau + enveloppe broadphase `O(1)`), les ailerons/gouvernes, la postcombustion plasma, le **tableau RCS 6-DOF à 10 tuyères** (`rcsThrusters`, réactif au roulis, Barrel Roll, Boost/Frein et coupé par pièce détachée), le Barrel Roll (`rollVortex` motion-blur procédural), ainsi que les **animations live de détérioration structurale** (carbonisation shader `uPartHealth[7]`, arrachement en cascade avec débris 3D en vrille, stubs de fracture, biais de roulis asymétrique, réparation G-Ring et **explosion radiale en débris**) :

<ThreeArwingInspector :height="460" />

## 2. Escadrilles Ennemies, Démembrement & Défragmentation 3D (Focus Mecha-Mygale `cayman`)

Testez en direct le **démembrement pré-mort** (`✂` par membre `LIMB` avec masquage GPU `aPartId`/`uPartMask` à `+0` draw call intact et suppression instantanée de la sous-OBB physique), la phase d'**agonie en vrille enflammée** (`LIFE_STATE.DYING`) et la **défragmentation radiale en fragments 3D loftés** (`enemyDebris.js`) sur les 10 variantes ennemies :

<ThreeModelViewer initial-model="cayman" :height="460" />

## 3. Bosses Multi-Phases (_Iron Bastion_, _Canyon Goliath_, _Mecha-Boa_)

<ThreeModelViewer initial-model="boa" :height="460" />

## 4. Mégastructures & Décors Procéduraux (5 Classes Physiques & Relief POM `6+1`)

<ThreeModelViewer initial-model="islet" :height="460" />
