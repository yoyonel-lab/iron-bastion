---
pageClass: wide-benchmarks
---

# Labo 3D : Cartographie Spatio-Temporelle (Ω)

Explorez le parallélépipède extrudé Ω reconstruit par ré-simulation headless déterministe des **3 secteurs** (`Sector 01 Iron Bastion`, `Sector 02 Canyon Goliath`, `Sector 03 Guiana Amazon Mecha-Boa`), alimenté en direct par `docs/data/st4d.constants.json` et `docs/data/st4d.telemetry.json` :

<ThreeSt4dViewer :height="540" />

## Contrôles du visualiseur

### Sélection temporelle Audacity (`0 / 1 / 2` slices maximum)

La timeline inférieure (courbe de densité `P(t)`) pilote la tranche active et l'isolation volumique sur **trois états exclusifs** :

| État | Action utilisateur | Rendu 3D & Timeline |
| :--- | :--- | :--- |
| **0 slice** (`none`) | État initial, double-clic sur la courbe ou bouton **Effacer (0)** | Aucune tranche affichée (`cutPlane` masqué) ; l'ensemble du corridor `[0..T]` reste à 100 % de luminosité. |
| **1 slice** (`point`) | **Clic simple** sur la courbe (ou glissement du curseur `t`) | **Annule immédiatement** toute sélection `[A..B]` précédente et place une unique tranche active `A = t` (quad cyan) sans assombrissement. |
| **2 slices** (`range`) | **Cliquer-glisser** gauche ↔ droite sur la courbe (ou ajustement d'un bord `A`/`B`) | Encadre `[A..B]` (`A <= B`) entre le quad d'entrée (`t`) et le quad de sortie **orange `B`**. L'intérieur reste à 100 % de luminosité/alpha ; l'avant (`< t`) et l'arrière (`> B`) passent en transparence discrète (`8 %`). |

- **Lecture (`Lecture` / `<<` / `×0,25` / `×1`)** : lorsque `[A..B]` est actif, la lecture boucle dans l'intervalle. À mesure que le plan actif avance de `A` vers `B`, les entités déjà dépassées (`< t`) s'atténuent dynamiquement derrière le quad mobile afin de ne conserver en plein éclat que le volume restant `[t..B]`.

### Caméra & Couches

- **Caméra `Orbite`** : clic gauche pour orbiter autour du curseur de profondeur, clic droit / `Maj`+glisser pour pan 1:1, molette pour zoomer vers le curseur, double-clic 3D pour recentrer sur une trajectoire ou un portique, bouton **Recadrer** pour réinitialiser la vue globale.
- **Caméra `Vol`** : suit le vaisseau projeté le long de `Ω` au rythme de `t`.
- **Couches & légende interactive** : active/désactive trajectoires (avec filtrage par type `xfoil`, `skimmer`, `frigate`, `boss` ; dégradé clair spawn → sombre fin), obstacles décor, tirs ennemis, voiles et télégraphies de laser boss, voxels de densité, zones mortes (`≥ 8 s`) et ruban vaisseau + ellipse d'atteignabilité `Δt`.

> Pour la formalisation mathématique, le contrat de provenance (`probe` / `scan` / `derived`) et les tables de valeurs extraites, consultez [Explication : Cartographie spatio-temporelle (ST4D v2)](../explanation/cartographie-spatiotemporelle.md).
