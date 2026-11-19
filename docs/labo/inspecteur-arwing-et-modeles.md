# Labo 3D : Inspecteur Arwing & 23 Modèles Loftés

Laboratoire WebGL2 interactif exécutant directement les constructeurs géométriques du moteur (`src/entities/*.js`, `src/graphics/textures.js`, `src/graphics/materials.js`) avec pause automatique hors écran (`IntersectionObserver`) et libération GPU (`dispose()`).

> Pour les tableaux complets de draw calls et triangles, consultez [Référence : Presets & Spécifications](../reference/presets-et-telemetrie.md).

## 1. Banc CAD & Télémétrie — Arwing MK-IV

Inspectez la vue éclatée (`0..100 %`), les ailerons/gouvernes, la postcombustion plasma, le Barrel Roll (`rollRibbon`) et les 5 caméras :

<ThreeArwingInspector :height="460" />

## 2. Escadrilles Ennemies & Chasseur

<ThreeModelViewer initial-model="xfoil" :height="460" />

## 3. Bosses Multi-Phases (*Iron Bastion*, *Canyon Goliath*, *Mecha-Boa*)

<ThreeModelViewer initial-model="boa" :height="460" />

## 4. Mégastructures & Décors Procéduraux (Toggle Relief POM `6+1`)

<ThreeModelViewer initial-model="oilrig" :height="460" />
