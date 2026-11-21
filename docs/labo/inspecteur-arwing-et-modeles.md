# Labo 3D : Inspecteur Arwing & 29 Modèles Loftés (Hitboxes Physique SSOT)

Laboratoire WebGL2 interactif exécutant directement les constructeurs géométriques (`src/entities/*.js`, `src/graphics/textures.js`, `src/graphics/materials.js`) **et les primitives exactes du moteur physique** (`src/physics/geometry.js` : 8 OBBs Arwing, multi-zones ennemis `weakpoint ×1.5 / body ×1.0 / limb ×0.65`, 5 classes d'obstacles décors) avec pause automatique hors écran (`IntersectionObserver`) et libération GPU (`dispose()`).

> Pour les tableaux complets de draw calls et triangles, consultez [Référence : Presets & Spécifications](../reference/presets-et-telemetrie.md) et [Collisions, Physique SAT/MTV & Debug ST4D](../explanation/collisions-et-debug-st4d.md).

## 1. Banc CAD, Décomposition Structurale & Télémétrie — Arwing MK-IV (8 OBBs SSOT)

Inspectez la vue éclatée (`0..100 %`), les **8 OBBs physiques synchronisées en temps réel** (incluant roulis/lacet/tonneau + enveloppe broadphase `O(1)`), les ailerons/gouvernes, la postcombustion plasma, le Barrel Roll (`rollRibbon`), ainsi que les **animations live de détérioration structurale** (carbonisation shader `uPartHealth[7]`, arrachement en cascade avec débris 3D en vrille, stubs de fracture, biais de roulis asymétrique, réparation G-Ring et **explosion radiale en débris**) :

<ThreeArwingInspector :height="460" />

## 2. Escadrilles Ennemies & Hurtboxes Multi-Zones (Focus Mecha-Mygale `cayman`)

<ThreeModelViewer initial-model="cayman" :height="460" />

## 3. Bosses Multi-Phases (*Iron Bastion*, *Canyon Goliath*, *Mecha-Boa*)

<ThreeModelViewer initial-model="boa" :height="460" />

## 4. Mégastructures & Décors Procéduraux (5 Classes Physiques & Relief POM `6+1`)

<ThreeModelViewer initial-model="islet" :height="460" />
