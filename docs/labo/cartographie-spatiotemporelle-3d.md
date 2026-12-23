---
pageClass: wide-benchmarks
---

# Labo 3D : Cartographie Spatio-Temporelle (Ω)

Explorez le parallélépipède extrudé Ω reconstruit par ré-simulation headless déterministe des **3 secteurs** (`Sector 01 Iron Bastion`, `Sector 02 Canyon Goliath`, `Sector 03 Guiana Amazon Mecha-Boa`), alimenté en direct par `docs/data/st4d.constants.json` et `docs/public/data/st4d.telemetry.bin` :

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
- **Couches & légende interactive** : active/désactive trajectoires (avec filtrage par type `xfoil`, `skimmer`, `frigate`, `boss` ; dégradé clair spawn → sombre fin), obstacles décor (AABox réelles tabliers + pieds), tirs ennemis, voiles et télégraphies de laser boss, **Densité (isosurface)** (2 coques Surface Nets ambre/rouge sans saturation additive), **Zones mortes (≥ 8 s)**, **Contours volumes (isolignes)** (coupes temporelles `Z`, nervures d'altitude `Y` et silhouettes Fresnel), ruban vaisseau + ellipse d'atteignabilité `Δt`, **`Probes GI (5×4×32 · C8 BVH)`** (maillage volumique GI Option A résolu contre les vrais triangles Three.js), **`Debug BVH & Émissifs GI`** (maillages Three.js réels, boîtes feuilles BVH dans $\Omega$ et balises émissives HDR SSOT) et **`Couche Visibilité PVS`** (audit géométrique des décors couloir P1 + arène Boss P2).

### Couche `Couche Visibilité PVS` & Infobulle au survol

La case **`Couche Visibilité PVS`** projette dans $\Omega$ chaque entité extraite du secteur actif (couloir `Phase 1` à son instant de passage et arène `Phase 2 Boss` sur $[t_{P2}, T]$) selon son utilité géométrique calculée par `evaluateScenePvs` (`src/core/visibilityPvs.js`) :

| Couleur | Classes PVS | Signification |
| :--- | :--- | :--- |
| **Vert** (`#22c55e`) | `HERO` / `LOW_ROI` | Entité directement visible depuis le volume caméra `Ω_cam`. |
| **Ambre** (`#f59e0b`) | `SECONDARY` / `PHOTO_ONLY` | Jamais vue en direct (`0 %`), mais justifiée par son ombre portée, son reflet eau planaire ou le Mode Photo `Ω_photo`. |
| **Rouge** (`#ef4444`) | `DEAD` | **0 %** sur les trois canaux primaires/ombre/reflet (géométrie intégralement gaspillée). |

Le survol à la souris affiche une infobulle temps réel (`entityId`, `kind`/`regime`, badge de classe, `PVS Primary / Shadow / Refl`, `Triangles` et `WasteScore`) tout en respectant les plans de coupe temporels actifs.

### Couches `Probes GI (5×4×32 · C8 BVH)` & `Debug BVH & Émissifs GI`

La case **`Probes GI (5×4×32 · C8 BVH)`** exécute en direct le pipeline Option A (`extractSectorTriangleScene` + `buildCurvilinearProbeLattice`) sur la vraie géométrie triangles Three.js de chaque secteur (`640` sondes par période de `355 m`) et affiche le dénombrement canonique + la garde minimale exacte :

| Couleur | Catégorie | Signification géométrique |
| :--- | :--- | :--- |
| **Jaune** (`#fde047`) | Axe central | Colonne centrale ($u = 0$, niveau médian $i_y = 1$) suivant l'axe lissé des portiques. |
| **Vert** (`#4ade80`) | Intérieur portique | Volume navigable sous les tabliers ($u \in \{-0.5, 0, +0.5\}$, $i_y \in \{0, 1, 2\}$). |
| **Cyan** (`#22d3ee`) | Côtés extérieurs | Couloirs d'esquive latéraux hors piliers ($u = \pm 1.0$, $i_y \in \{0, 1, 2\}$). |
| **Violet** (`#c084fc`) | Plafond $\Omega$ | Strate supérieure ($i_y = 3$) couvrant l'espace au-dessus des tabliers. |
| **Orange** (`#f97316`) | Relocalisées BVH | Sondes dont la position théorique pénétrait ou rasait une sous-pièce fine ($\text{SDF} < 0.35\text{ m}$ ou $\text{backface} > 25\ \%$ malgré le pincement de tranche) et repoussées hors solide (`5` en S1, `3` en S2, `17` en S3 ; le segment orange relie la position théorique à la position finale). |
| **Rouge** (`#ef4444`) | Bloquées / BF>25% | Sondes piégées dans un triangle solide ou exposées à $> 25\ \%$ de rayons *backface* (`0 / 0` sur les trois secteurs en `C8_TRI_ZERO_BLOCK`). |

La case **`Debug BVH & Émissifs GI`** superpose directement dans $\Omega$ :
- les **vrais maillages triangles Three.js** (semi-transparents avec leurs albédos SSOT, permettant de voir les sous-pièces non-collisionnables qui dépassent des hitboxes orange : superstructures `oilrig`, saillies `butte`, canopées `junglebank`),
- les **boîtes feuilles BVH** (`#34d399`, filaire vert-cyan) chevauchant $\Omega$,
- les **émetteurs HDR SSOT** (`hdrFlare`, `hdrStrobe`, `cabinLantern`) en sphères lumineuses + halos.

### Lecture correcte des zones mortes et de la projection 4D → 3D

- **Pourquoi une trajectoire peut traverser visuellement une zone morte** : en repère `Plan de manœuvre (x, y)`, l'axe longitudinal de `Ω` est le **temps `t`** et non la profondeur spatiale `z`. Les **tubes** tracent `(e.x(t), e.y(t), t)` sur toute la vie de l'ennemi (`z ∈ [-155, +14] u`), y compris lorsqu'il est encore loin *devant* le vaisseau (`z < -10 u`). À l'inverse, **Zones mortes (≥ 8 s)** et **Murs (< 15 %)** n'évaluent que la **tranche physique balayée autour du vaisseau** (`z ∈ [cz - hz, cz + hz] = [-3.74, +1.80] u`), dilatée par la OOBBox `SHIP_HITBOX` (`hx = 3.59 u`, `hy = 0.80 u`, `cy = +0.41 u`) contre les AABox réelles des décors (`oilrig`, `bridge`, `junglearch`).
- **Portée et limites du replay headless** :
  - La sonde simule un vaisseau immobile à plat (roulis/tangage nuls, sans tir ni nova) : un tonneau ou tangage prononcé augmente l'encombrement vertical effectif de la OOBBox.
  - En Phase 2 du Secteur 03 (`Mecha-Boa`), seule la tête (`fr.boss`) est enregistrée dans `docs/public/data/st4d.telemetry.bin` ; les 10 anneaux du corps ne sont pas inclus dans la tranche de collision.

> Pour la formalisation mathématique, le contrat de provenance (`probe` / `scan` / `derived`) et les tables de valeurs extraites, consultez [Explication : Cartographie spatio-temporelle (ST4D v2)](../explanation/cartographie-spatiotemporelle.md). Pour la littérature scientifique, les métriques (`SMAPE_Y/C`, `LeakP`, `BF_Bloq`, `Pop95/Max`, $J_{v2}$) et les résultats A/B du maillage GI `5×4×32`, consultez [Explication : Placement des Sondes GI dans $\Omega$](../explanation/placement-sondes-gi-omega.md).
