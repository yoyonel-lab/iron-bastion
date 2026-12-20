# Placement des Sondes GI dans $\Omega$ : Géométrie Curviligne, Littérature & Scoring $J_{v2}$

Conception, formalisation mathématique et validation empirique du maillage volumique de sondes d'illumination globale précalculée (**`5 × 4 × 32` · `C8_ZERO_BLOCK`**) ancré sur le volume de manœuvre réel $\Omega$ des trois secteurs d'**Iron Bastion**.

> [!TIP]
> Inspectez ce maillage `5 × 4 × 32` en 3D temps réel (avec code couleur par rôle, vecteurs de relocalisation et dénombrement canonique des `640` sondes par période de `355 m`) dans le [Labo 3D : Cartographie Spatio-Temporelle ($\Omega$)](../labo/cartographie-spatiotemporelle-3d.md) en activant la couche **`Probes GI (5×4×32 · C8 BVH)`**.
>
> Pour le **calcul radiométrique détaillé** (64 rayons BVH, 2-Bounce, NEE HDR), l'encodage **Valve Ambient Cube (_Half-Life 2_)**, la spécification octet-par-octet **`IBGI v2`**, le layout GPU **`Data3DTexture 5×4×198`** et le couplage PBR avec captures comparatives WebGL2, voir l'article compagnon : [GI Précalculée : Calcul Radiométrique, Valve Ambient Cube & Stockage `IBGI v2`](./gi-ambient-cube-calcul-et-stockage.md).

---

## 1. Problématique : pourquoi la grille cartésienne droite échoue dans $\Omega$

### 1.1 Ancrage sur le volume navigable réel $\Omega$

L'analyse [ST4D v2](./cartographie-spatiotemporelle.md) établit les bornes exactes atteintes par l'Arwing en Phase 1 au-dessus du plancher courant (`floorY(t)`), directement extraites de `src/gameplay/cameraRig.js` dans `docs/data/st4d.constants.json` :

$$\Omega = \left\{ (x, y_{\text{rel}}, s) \;\middle|\; x \in [-26,\; +26]\text{ u},\; y_{\text{rel}} \in [2.2,\; 20.5]\text{ u},\; s \in [0,\; 355)\text{ m (périodique)} \right\}$$

À la vitesse nominale de croisière ($72\text{ u/s}$), une période décor complète de **$355\text{ m}$** correspond à $\approx 4{,}93\text{ s}$ et se répète périodiquement sur toute la Phase 1 ($50\text{ s}$). C'est exactement dans ce volume — **sous les tabliers**, **sur les côtés latéraux des portiques** et **au-dessus des tabliers** jusqu'au plafond $y_{\text{rel}} = 20{,}5\text{ u}$ — que le vaisseau, les ennemis et les tirs évoluent et échantillonnent l'irradiance ambiante.

### 1.2 Géométrie réelle des obstacles par secteur (hitboxes ST4D)

L'extraction périodique (`getObstacleBoxes`) révèle des contraintes topologiques très différentes entre les trois biomes :

| Secteur                | Portiques / période ($355\text{ m}$) |                   Hauteur tablier (`deck`)                   | Obstacles secondaires dans $\Omega$                                 | Piège géométrique principal                                                                                                      |
| :--------------------- | :----------------------------------: | :----------------------------------------------------------: | :------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------- |
| **S1 — Iron Bastion**  |            `4` (`oilrig`)            |            `y ∈ [16.1, 20.1] u` (`spanX = 13.86`)            | `bastion`, `seastack`, pieds `[0, 16.1]`                            | Slalom prononcé des portiques ($x = 0 \to -16 \to +15 \to 0$) + tablier épais montant jusqu'à `20.1 u`.                          |
| **S2 — Red Canyon**    |            `2` (`bridge`)            | `y ∈ [14.5, 16.0] u` (piliers `±17.5 u`, pylônes `≤ 20.4 u`) | `boulder ≤ 3.6 u`, `butte ≤ 21.3 u`                                 | Fort contraste ombre/soleil au-dessus et en dessous du tablier (`y = 14.5..16.0`) + rochers bas (`≤ 3.6 u`) et buttes latérales. |
| **S3 — Guiana Amazon** |          `2` (`junglearch`)          |           `y ∈ [14.5, 16.6] u` (piliers `±17.5 u`)           | `raft ≤ 3.3 u`, `carbet ≤ 7.1 u`, `islet ≤ 12.7 u`, `snag ≤ 19.6 u` | Encombrement latéral et bas très dense (`58` boîtes périodiques : radeaux, carbets, îlots, troncs émergents).                    |

### 1.3 Échecs mesurés de la grille cartésienne droite (`C0 : 4 × 3 × 32`)

Une grille cartésienne uniforme `4 × 3 × 32` centrée sur $x \in [-22, +22]$, $y \in \{2.6,\; 9.5,\; 19.5\}$, pas longitudinal uniforme $\Delta s = 355 / 32 \approx 11{,}1\text{ m}$ (`18.0 KiB`) souffre de **quatre défauts structurels** démontrés par le benchmark :

1. **Sondes bloquées dans les solides (`2.6 %` à `4.7 %`)** : les piliers, rochers bas (`y = 2.6 < 3.6`), carbets et tabliers `oilrig` (`y = 19.5 ∈ [16.1, 20.1]`) avalent directement des sondes qui renvoient une irradiance noire / _backface_ et contaminent toute la cellule trilinéaire voisine.
2. **Fuite lumineuse et d'ombre (`LeakP` jusqu'à `7.9 %` sur S1)** : avec seulement `3` couches verticales et un pas uniforme de `11.1 m` en $Z$, la cellule trilinéaire chevauche systématiquement les entrées/sorties de portiques et l'épaisseur du tablier, faisant baver le ciel lumineux sous le tablier ou l'ombre du tablier au-dessus.
3. **Découplage vis-à-vis du slalom S1** : les colonnes fixes en $X$ ignorent le déport latéral des portiques `oilrig` ($x \in [-16, +15]$), laissant des portiques coupés en biais entre deux colonnes.
4. **Haute erreur en zones sombres (`P95_Y` jusqu'à `18.5 %` sur S1, `15.1 %` sur S2)** et dégradation du _color bleeding_ (`SMAPE_C` jusqu'à `9.8 %` sur S2).

---

## 2. Architecture curviligne `5 × 4 × 32` + LUT 1D `uGiSliceLut` (`C8_ZERO_BLOCK`)

Pour couvrir intégralement le volume libre **sous les portiques**, **sur les côtés des portiques** et **au plafond de $\Omega$** sans surcoût GPU ni tétraèdres coûteux, la grille quitte le repère cartésien droit au profit d'un **repère curviligne périodique guidé par les portiques**.

```mermaid
flowchart LR
  ST4D["Hitboxes ST4D périodiques<br/>(355 m · S1 / S2 / S3)"] --> Z["1. Densité adaptative Z<br/>32 tranches CDF inversée<br/>(gaussiennes bords portiques)"]
  ST4D --> SP["2. Axe portiques lissé<br/>centerX(s), deckY(s), spanX(s)<br/>clampés dans Ω"]
  Z --> GRID["3. Grille curviligne 5 × 4 × 32<br/>5 colonnes u ∈ {-1,-0.5,0,+0.5,+1}<br/>4 altitudes [y0, y1, y2, yTop]"]
  SP --> GRID
  GRID --> PINCH["4. Pincement par tranche<br/>optimisation locale (cx, halfW)<br/>pour maximiser la garde SDF"]
  PINCH --> RELOC["5. Relocalisation résiduelle<br/>si SDF < 0.35 m uniquement<br/>(≤ 3 pas · poussée ≤ 2.6 m)"]
  RELOC --> LUT["6. Encodage GPU zéro surcoût<br/>Volume 5×4×32 (30 KiB)<br/>+ uGiSliceLut 256×1 RGBA16F (2 KiB)"]
```

### 2.1 Discrétisation adaptative longitudinale ($N_z = 32$)

Au lieu d'un pas constant de $11{,}1\text{ m}$, la densité longitudinale $w(s)$ est calculée sur `256` bacs périodiques ($s \in [0, 355)$) par superposition de gaussiennes centrées sur les **discontinuités d'éclairage** (bords d'entrée/sortie et centre de chaque portique $p$) :

$$w(s) = \min\!\left(w_{\max},\; w_{\text{base}} + \sum_{p} \left[ A_{\text{edge}}\, e^{-\frac{\Delta_{\text{per}}(s,\, s_p - h_p)^2}{2\sigma_{\text{edge}}^2}} + A_{\text{edge}}\, e^{-\frac{\Delta_{\text{per}}(s,\, s_p + h_p)^2}{2\sigma_{\text{edge}}^2}} + A_{\text{mid}}\, e^{-\frac{\Delta_{\text{per}}(s,\, s_p)^2}{2\sigma_{\text{mid}}^2}} \right] \right)$$

où $\Delta_{\text{per}}(a, b) \in [-177.5, +177.5]$ est la distance circulaire modulo $355\text{ m}$ et $\sigma_{\text{mid}} = \max(3.0,\, 0.7\,h_p)$. Les `32` tranches $s_{i_z}$ sont obtenues par inversion exacte de la fonction de répartition cumulée (CDF) normalisée de $w(s)$, concentrant les tranches aux frontières ombre/lumière des portiques tout en gardant un maillage continu dans le corridor ouvert.

### 2.2 Repère latéral curviligne (`5` colonnes) & stratification verticale (`4` niveaux)

Pour chaque tranche $i_z \in \{0,\dots,31\}$ :

- **Axe central lissé** : entre deux portiques successifs (avec palier constant sur $[s_p - h_p - 2.5,\; s_p + h_p + 2.5]$ autour de chaque portique), `evalPortalAxis(s)` interpole par _smoothstep_ cubique $3u^2 - 2u^3$ le centre $c_x^{\text{port}}(s)$, la hauteur de tablier $y_{\text{deck}}(s)$ et la demi-portée $w_{\text{span}}(s)$.
- **5 colonnes uniformes en espace local** : $u \in \{-1.0,\; -0.5,\; 0.0,\; +0.5,\; +1.0\}$ donnant :
  $$x(i_z, i_x) = c_x(i_z) + u_{i_x}\cdot \text{halfW}(i_z)$$
  avec $\text{halfW}_0 = \min(\text{outerMult}\cdot w_{\text{span}},\; \text{capHalfW})$ et $c_{x,0} = \text{clamp}(\text{axisFollow}\cdot c_x^{\text{port}},\; -(26 - \text{halfW}_0),\; +(26 - \text{halfW}_0))$.
  - $u = 0$ : colonne centrale sous portique (axe central jaune au niveau $i_y = 1$).
  - $u = \pm 0.5$ : flancs intérieurs sous portique (vert).
  - $u = \pm 1.0$ : côtés extérieurs hors piliers, couvrant les couloirs d'esquive latéraux dans $\Omega$ (cyan).
- **4 niveaux verticaux adaptatifs** :
  $$y(i_z) = \left[\; y_0,\quad y_{\text{deck}}(i_z)\cdot f_{y1},\quad \max(y_1 + 1.5,\; y_{\text{deck}}(i_z) - m_{\text{deck}}),\quad y_{\text{top}} \;\right]$$
  Les niveaux `0..2` encadrent le volume sous-tablier (au-dessus des obstacles bas jusqu'au ras sous le tablier), tandis que le niveau `3` ($y_{\text{top}}$) couvre le ciel navigable **au-dessus** des tabliers (`violet`), éliminant l'effondrement de précision constaté sur la variante `5 × 3` (`C4`) dans les Secteurs 02 et 03.

### 2.3 Pincement par tranche (`pinchSliceGrid`) & relocalisation résiduelle (`< 0.35 m`)

Plutôt que de déplacer aveuglément des dizaines de sondes hors grille (ce qui briserait la régularité trilinéaire), `C8_ZERO_BLOCK` applique un filtrage géométrique en **deux temps** :

1. **Pincement par tranche (déformation compatible LUT 1D)** : si au moins une des `20` sondes (`5 × 4`) d'une tranche $i_z$ présente une distance signée $\text{SDF}(p) < 0.35\text{ m}$ vis-à-vis des AABox d'obstacles, une recherche discrète teste $25$ paires locales $(\Delta\text{halfW} \in \{0, -1.5, -3.0, -4.5, +1.5\},\; \Delta c_x \in \{0, \pm 1.5, \pm 3.0\})$ bornées dans $\Omega$, et retient la paire minimisant le nombre de sondes en conflit puis maximisant la garde minimale $\min \text{SDF}$. Parce que seules les deux scalaires $(c_x, \text{halfW})$ de la tranche changent, la grille reste **100 % régulière et encodable dans la LUT 1D sans aucun surcoût shader**.
2. **Relocalisation résiduelle SDF (dernier recours)** : uniquement si une sonde individuelle reste encore à $\text{SDF} < 0.35\text{ m}$ après pincement (obstacle ponctuel isolé tel qu'un tronc/îlot du Secteur 03), un échappement itératif (`≤ 3` itérations, poussée bornée à `≤ 2.6 m`, cible $\text{SDF} \ge 0.65\text{ m}$, clampée dans $[-25.8, +25.8] \times [2.2, 20.5]$) repousse cette sonde hors du solide suivant la normale de face la plus proche. En pratique, le pincement résout **100 % des collisions sur S1 et S2 (`0` relocalisée)** et ne laisse que **`2` sondes relocalisées sur `640` en S3 (`0.31 %`)**.

### 2.4 Contrat mémoire GPU : `32.0 KiB` total et `+0` fetch shader

Parce que les 5 colonnes $u \in \{-1, -0.5, 0, +0.5, +1\}$ sont uniformément espacées autour de $c_x(s)$ avec demi-largeur $\text{halfW}(s)$, toute la transformation curviligne par tranche tient dans **une seule texture LUT 1D `RGBA16F` de taille `256 × 1` (`uGiSliceLut`)** :

| Canal `uGiSliceLut` (`256 × 1`, `RGBA16F`) | Grandeur encodée | Rôle dans le fragment shader                                         |
| :----------------------------------------: | :--------------- | :------------------------------------------------------------------- |
|                    `.r`                    | `uZ(s) ∈ [0, 1)` | Coordonnée longitudinale adaptative (remplace l'ancienne `uGiZLut`). |
|                    `.g`                    | `centerX(s)`     | Centre latéral de la tranche (incluant le pincement).                |
|                    `.b`                    | `deckY(s)`       | Altitude de tablier locale pour l'indexation verticale non uniforme. |
|                    `.a`                    | `halfW(s)`       | Demi-largeur locale de la tranche (incluant le pincement).           |

- **Empreinte VRAM** : `5 × 4 × 32 × 6 faces × 8 octets (RGBA16F)` = **`30.0 KiB`** + `uGiSliceLut (256 × 1 × 8 o)` = **`2.0 KiB`** → **`32.0 KiB` au total** (zéro LUT X séparée, `+0` fetch texture additionnel par pixel par rapport à une LUT Z simple).

---

## 3. État de l'art scientifique & industrie analysé

Le choix des métriques de scoring ne repose pas sur une heuristique ad-hoc ; il a été audité contre la littérature publiée en illumination globale temps réel par sondes :

| Référence (Auteurs, Conférence / Journal)                                                                                           | Apport clé étudié                                                                                                                                                                                                                                                             | Intégration dans Iron Bastion (`J_v2` & maillage)                                                                                                                                                                                                                                            |
| :---------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vardis, Vasilakis & Papaioannou** (_Eurographics 2021_) — _Illumination-driven Light Probe Placement_                             | Critique du `RMSE` linéaire (insensible aux erreurs relatives dans les zones sombres) ; introduction du **SMAPE** et séparation **luminance (`Y`) vs chrominance (`Co, Cg`)** en espace **YCoCg** pour distinguer erreurs d'ombres indirectes et erreurs de _color bleeding_. | Adoption directe de `SMAPE_Y`, `P95_Y` (pire `5 %` sous/près portiques) et `SMAPE_C` en espace YCoCg exact.                                                                                                                                                                                  |
| **Wang, Khiat, Kry & Nowrouzezahrai** (_McGill / I3D 2019_) — _Fast Non-uniform Radiance Probe Placement and Tracing_               | Placement non uniforme optimisant couverture spatiale, discontinuités de visibilité, gradients d'éclairage et réduction du biais d'angle rasant / rayons invalides.                                                                                                           | Adaptation non uniforme en $Z$ sur les discontinuités de portiques + optimisation hors-ligne (`C7_OPT`) + pénalisation `BF_Bloq`.                                                                                                                                                            |
| **Majercik et al.** (_NVIDIA, JCGT 2019_) — _Dynamic Diffuse Global Illumination with Ray-Traced Irradiance Fields (DDGI)_          | Formalisation du **light/shadow leaking** par visibilité mutuelle, détection des sondes invalides via le **ratio de rayons _backface_** (`> 25 %`), et **relocalisation bornée** des sondes hors géométrie.                                                                   | Adoption exacte du seuil `backfaceRatio > 25 %` (`BF_Bloq`), de la métrique `LeakP`, et de la relocalisation SDF bornée en dernier recours (`C8`).                                                                                                                                           |
| **Silvennoinen & Lehtinen** (_SIGGRAPH Asia 2017_) — _Real-time GI by Precomputed Local Reconstruction from Sparse Radiance Probes_ | Critère central de **visibilité mutuelle point ↔ sonde** comme déterminant de la qualité de reconstruction locale.                                                                                                                                                            | Calcul exact de `LeakP` par lancer de rayon segment `point → sonde` pondéré par les poids trilinéaires $\alpha_k$.                                                                                                                                                                           |
| **Remedy Entertainment** (_SIGGRAPH Advances in Real-Time Rendering — Quantum Break_)                                               | Placement automatisé dans l'espace libre navigable maximisant la surface visible tout en excluant les intérieurs solides et _backfaces_.                                                                                                                                      | Ancrage strict dans l'espace libre $\Omega$ (`OutΩ = 0 %`) + contrainte `BF_Bloq = 0 %`.                                                                                                                                                                                                     |
| **Robert Cupisz** (_Unity, GDC 2012_) — _Light Probe Interpolation Using Tetrahedral Tessellations_                                 | Analyse de la stabilité d'interpolation et continuité spatiale des tétraèdres de Delaunay vs grilles régulières.                                                                                                                                                              | **Arbitrage architectural** : les tétraèdres de Delaunay exigent une recherche barycentrique CPU/SSBO coûteuse sur GPU mobile TBDR ; notre grille curviligne + LUT 1D conserve l'interpolation trilinéaire matérielle `O(1)` tout en mesurant la continuité temporelle (`Pop95` / `PopMax`). |
| **Andersson et al.** (_NVIDIA, HPG 2020_) — **FLIP** & **SSIM**                                                                     | Métriques perceptuelles pleine image (post-tonemap) de référence pour évaluer la qualité finale rendue à l'écran.                                                                                                                                                             | **Réservé à la phase WebGL2 finale** : trop lent pour une boucle d'optimisation hors-ligne sur 640 sondes, mais prévu en validation finale une fois le Baker Option A et le shader intégrés.                                                                                                 |

---

## 4. Formalisation mathématique des métriques & fonction de coût $J_{v2}$

Toute l'évaluation est exécutée de manière reproductible par `scripts/bench_gi_placement.mjs` (`task gi:bench:placement`).

### 4.1 Représentation radiométrique & conversion `RGB → YCoCg`

Chaque sonde et chaque point de référence stocke une _Ambient Cube_ à $6$ faces ($\pm X, \pm Y, \pm Z$, `18` flottants RGB) intégrée sur `32` directions quasi-uniformes (spirale de Fibonacci) avec pondération directionnelle $\cos^2$ par axe. Pour chaque face $f \in \{0,\dots,5\}$, la conversion réversible `RGB → YCoCg` sépare luminance et chrominance :

$$C_o = R - B, \qquad t = B + \tfrac{1}{2} C_o, \qquad C_g = G - t, \qquad Y = t + \tfrac{1}{2} C_g$$

### 4.2 Définition exacte des `8` métriques élémentaires

Pour un point de test $p$ d'irradiance de référence $\mathbf{G}(p)$ et d'irradiance reconstruite par interpolation trilinéaire $\widehat{\mathbf{E}}(p) = \sum_{k=1}^{8} \alpha_k(p)\, \mathbf{E}(\text{probe}_k)$ :

1. **Erreur relative de luminance `SMAPE_Y` (%)** (sur l'ensemble stratifié proche portiques $\mathcal{P}_{\text{port}}$, `250` points, et global $\mathcal{P}_{\text{glob}}$, `450` points) :
   $$\text{SMAPE}_Y(p) = \frac{100}{6} \sum_{f=0}^{5} \frac{\left|\widehat{Y}_f(p) - Y_f^{\text{gt}}(p)\right|}{\left|\widehat{Y}_f(p)\right| + \left|Y_f^{\text{gt}}(p)\right| + 0.04}$$
2. **Queue d'erreur pire `5 %` en zone portique `P95_Y` (%)** : 95e centile de $\text{SMAPE}_Y(p)$ sur $\mathcal{P}_{\text{port}}$ (capture les poches critiques juste sous un tablier ou près d'un pilier).
3. **Erreur relative de chrominance `SMAPE_C` (%)** (_color bleeding_ sur $\mathcal{P}_{\text{port}}$) :
   $$\text{SMAPE}_C(p) = \frac{100}{6} \sum_{f=0}^{5} \frac{\left\| (\widehat{C}_{o,f}, \widehat{C}_{g,f}) - (C_{o,f}^{\text{gt}}, C_{g,f}^{\text{gt}}) \right\|_2}{\left\| (\widehat{C}_{o,f}, \widehat{C}_{g,f}) \right\|_2 + \left\| (C_{o,f}^{\text{gt}}, C_{g,f}^{\text{gt}}) \right\|_2 + 0.06}$$
4. **Fuite lumineuse / d'ombre `LeakP` (%)** : fraction moyenne du poids trilinéaire provenant de sondes **occultées** par au moins un obstacle sur le segment $p \leftrightarrow \text{probe}_k$ :
   $$\text{LeakP} = \frac{100}{|\mathcal{P}_{\text{port}}|} \sum_{p \in \mathcal{P}_{\text{port}}} \sum_{k=1}^{8} \alpha_k(p) \cdot \mathbb{1}\!\left[\text{segmentOccluded}(p, \text{probe}_k)\right]$$
5. **Sondes invalides / bloquées `BF_Bloq` (%)** :
   $$\text{BF\_Bloq} = \frac{100}{N_{\text{probes}}} \max\!\left(\#\left\{i : \text{SDF}(q_i) \le 0.15\text{ m}\right\},\; \#\left\{i : \text{backfaceRatio}(q_i) > 0.25\right\}\right)$$
6. **Sondes hors volume navigable `OutΩ` (%)** : fraction de sondes dépassant $[-26.5, +26.5] \times [1.8, 20.8]$.
7. **Stabilité temporelle en vol `Pop95` & `PopMax` ($\times 100$)** : le long de la **vraie trajectoire de vol ST4D** sur `1.25` période ($443.75\text{ m}$, traversant obligatoirement la **couture périodique `355 m → 0 m`**), on mesure le saut d'erreur de luminance entre deux frames consécutives $e_n = \bar{L}(\widehat{\mathbf{E}}_n) - \bar{L}(\mathbf{G}_n)$ :
   $$\Delta_n = \left|e_n - e_{n-1}\right|, \qquad \text{Pop95} = 100 \cdot Q_{0.95}(\Delta), \qquad \text{PopMax} = 100 \cdot \max_n \Delta_n$$
   avec luminance Rec.709 moyenne sur les 6 faces $\bar{L} = \frac{1}{6}\sum_f (0.2126 R_f + 0.7152 G_f + 0.0722 B_f)$.

### 4.3 Biais métriques découverts et corrigés en cours d'étude

Deux pièges classiques d'évaluation ont été identifiés et éliminés avant de lancer l'optimiseur :

- **Biais du `RMSE` linéaire** : une erreur absolue de `0.06` dans une zone sombre sous tablier (`L = 0.12`, soit `+50 %` d'éclaircissement visible) pèse identiquement à `0.06` en plein ciel (`L = 0.90`, imperceptible). Le passage au `SMAPE` en espace `YCoCg` corrige immédiatement cette cécité.
- **Biais d'un comptage `unusedPct` sur tirage uniforme** : échantillonner des points uniformément dans le couloir puis compter les sondes « non touchées » pénalisait artificiellement les tranches adaptatives resserrées autour des portiques (`32–43 %` d'apparente « inutilité » alors qu'elles réduisent drastiquement l'erreur là où le gradient lumineux existe). L'évaluation utilise désormais un **échantillonnage stratifié déterministe** (`seed = 1337`, `250` points en zone portique $|s - s_p| < h_p + 12\text{ m}$ + `200` points en corridor ouvert, tous à $\text{SDF} \ge 0.5\text{ m}$) couplé à `OutΩ`.

### 4.4 Fonction de coût composite $J_{v2}(\theta)$ _(plus bas = meilleur)_

$$J_{v2}(\theta) = 1.4\,\text{SMAPE}_Y + 0.45\,\text{P95}_Y + 0.6\,\text{SMAPE}_C + 0.5\,\text{SMAPE}_{Y,\text{glob}} + 1.8\,\text{LeakP} + 2.5\,\text{BF\_Bloq} + 0.8\,\text{Out}\Omega + 1.5\,\text{Pop95} + 0.4\,\text{PopMax}$$

La hiérarchie des poids reflète directement la sévérité visuelle en jeu :

- **Pénalités structurelles prioritaires** : `2.5` sur `BF_Bloq` (une sonde dans un mur corrompt toute sa cellule en noir) et `1.8` sur `LeakP` (fuites de lumière/ombre à travers les tabliers).
- **Fidélité perceptuelle & fluidité** : `1.5` sur `Pop95` (continuité temporelle à `72 u/s` et couture `355 m`), `1.4` sur `SMAPE_Y`, `0.6` sur `SMAPE_C` (_color bleeding_), `0.5` sur `SMAPE_Y_glob` et `0.45` sur `P95_Y`.

---

## 5. Optimiseur hors-ligne & résultats empiriques A/B (`C0 → C8`)

### 5.1 Espace de recherche & paramètres découverts par secteur

La fonction `optimizeCurvilinear5x4` (`scripts/bench_gi_placement.mjs`) consomme directement les primitives SSOT du moteur (`GI_PLACEMENT_SPEC`, `buildAdaptiveZSlices`, `evalPortalAxis`, `buildCurvilinearSliceGrid`, `pinchSliceGrid`, `buildTrilinearSliceLocator`, `isOutsideOmega` dans `src/graphics/giProbeBaker.js`, repère canonique $z \in [-310, +45)$) et exécute une **descente de coordonnées en 2 passes** sur `10` hyperparamètres (`outerMult`, `capHalfW`, `axisFollow`, `y0`, `y1Frac`, `underDeckMargin`, `yTop`, `zBase`, `zEdgeSig`, `zEdgeAmp`), suivie de l'étape déterministe `C8_ZERO_BLOCK` (pincement par tranche + relocalisation résiduelle `< 0.35 m`) et d'une ligne de contrôle `SSOT_PROD_PROFILE` évaluant directement `SECTOR_GI_PROFILES`.

| Paramètre                  |   S1 (`oilrig`)    |   S2 (`bridge`)    | S3 (`junglearch`)  | Explication physique découverte par l'optimiseur                                                                                                                                                      |
| :------------------------- | :----------------: | :----------------: | :----------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outerMult`                |       `1.48`       |       `1.38`       |       `1.32`       | Écarte les colonnes extérieures au-delà des piliers pour couvrir les couloirs d'esquive latéraux sans taper les falaises/îlots.                                                                       |
| `capHalfW`                 |      `24.0 u`      |      `24.5 u`      |      `22.0 u`      | Resserre légèrement S3 (`22.0 u`) pour éviter les îlots et carbets latéraux denses.                                                                                                                   |
| `axisFollow`               |       `0.50`       |       `1.00`       |       `1.00`       | **Découverte clé S1** : suivre à `50 %` le slalom extrême (`±16 u`) garde les `5` colonnes intégralement dans $\Omega$ (`OutΩ = 0 %`) tout en s'alignant sur les portiques.                           |
| `y0`                       |      `4.5 u`       |      `4.5 u`       |      `4.5 u`       | **Découverte clé S2/S3** : remonter la strate basse de `2.8 u` à `4.5 u` dégage proprement les rochers (`boulder ≤ 3.6 u`) et radeaux (`raft ≤ 3.3 u`).                                               |
| `y1Frac`                   |       `0.58`       |       `0.58`       |       `0.65`       | Place la couche médiane dans la zone de vol principale sous tablier.                                                                                                                                  |
| `underDeckMargin`          |      `1.4 u`       |      `2.0 u`       |      `1.4 u`       | Maintient la 3e couche juste sous la face inférieure du tablier pour capturer la transition d'ombre nette sans pénétrer le solide.                                                                    |
| `yTop`                     |      `20.5 u`      |      `18.5 u`      |      `18.5 u`      | **Découverte clé S1 vs S2/S3** : `20.5 u` passe au-dessus du tablier épais `oilrig` (`[16.1, 20.1]`), tandis que `18.5 u` serre au plus près les tabliers `bridge`/`junglearch` (`≤ 16.6 u`).         |
| `zCfg (baseW / sig / amp)` | `0.55 / 4.8 / 9.5` | `0.18 / 3.2 / 6.5` | `0.55 / 3.2 / 6.5` | S2 (`2` portiques espacés) concentre fortement les tranches sur les ponts (`baseW = 0.18`) ; S1 (`4` portiques) et S3 (obstacles denses) gardent plus de résolution entre portiques (`baseW = 0.55`). |

### 5.2 Évolution complète des scores A/B (`task gi:bench:placement`)

Tous les chiffres ci-dessous proviennent de l'exécution directe de `task gi:bench:placement` sur `docs/public/data/st4d.telemetry.bin` et `docs/data/st4d.constants.json` :

#### Sector 01 — Iron Bastion (`boxes = 19`, `portals = 4`)

| Configuration                          | VRAM (KiB) | `SMAPE_Y` (%) | `P95_Y` (%) | `SMAPE_C` (%) | `LeakP` (%) | `BF_Bloq` (%) | `OutΩ` (%) |  `Pop95`   |  `PopMax`  | **$J\_{v2}$** | Gain vs `C0`  |
| :------------------------------------- | :--------: | :-----------: | :---------: | :-----------: | :---------: | :-----------: | :--------: | :--------: | :--------: | :-----------: | :-----------: |
| `C0: 4×3 droite [-22] unif (ancien)`   |   `18.0`   |     `5.5`     |   `18.5`    |     `9.1`     |    `7.9`    |     `4.7`     |   `0.0`    |   `4.00`   |   `6.48`   |    `57.9`     |       —       |
| `C4: 5×3 curviligne sous-tablier`      |   `24.5`   |     `5.3`     |   `11.6`    |     `8.7`     |    `0.8`    |     `0.0`     |   `9.4`    |   `4.47`   |   `7.59`   |    `38.5`     |   `-33.5 %`   |
| `C6: 5×4 curviligne + yTop=20.5 + inΩ` |   `32.0`   |     `4.6`     |   `11.7`    |     `7.9`     |    `2.2`    |     `0.0`     |   `0.0`    |   `4.22`   |   `7.59`   |    `31.4`     |   `-45.8 %`   |
| `C7_OPT`                               |   `32.0`   |     `4.1`     |   `10.6`    |     `7.4`     |    `1.2`    |     `0.0`     |   `0.0`    |   `3.87`   |   `7.00`   |    `27.4`     |   `-52.7 %`   |
| **`C8_ZERO_BLOCK (reloc=0)`**          | **`32.0`** |   **`4.1`**   | **`10.6`**  |   **`7.4`**   |  **`1.2`**  |   **`0.0`**   | **`0.0`**  | **`3.87`** | **`7.00`** |  **`27.4`**   | **`-52.7 %`** |

#### Sector 02 — Red Canyon (`boxes = 39`, `portals = 2`)

| Configuration                          | VRAM (KiB) | `SMAPE_Y` (%) | `P95_Y` (%) | `SMAPE_C` (%) | `LeakP` (%) | `BF_Bloq` (%) | `OutΩ` (%) |  `Pop95`   |  `PopMax`  | **$J\_{v2}$** |       Gain vs `C0`       |
| :------------------------------------- | :--------: | :-----------: | :---------: | :-----------: | :---------: | :-----------: | :--------: | :--------: | :--------: | :-----------: | :----------------------: |
| `C0: 4×3 droite [-22] unif (ancien)`   |   `18.0`   |     `5.6`     |   `15.1`    |     `9.8`     |    `5.2`    |     `4.2`     |   `0.0`    |   `3.40`   |   `5.48`   |    `49.8`     |            —             |
| `C4: 5×3 curviligne sous-tablier`      |   `24.5`   |     `6.7`     |   `21.3`    |    `10.6`     |    `7.2`    |     `3.3`     |   `0.0`    |   `3.12`   |   `5.75`   |    `56.3`     | `+13.1 %` _(régression)_ |
| `C6: 5×4 curviligne + yTop=20.5 + inΩ` |   `32.0`   |     `4.2`     |   `10.5`    |     `8.1`     |    `3.2`    |     `2.5`     |   `0.0`    |   `3.12`   |   `5.75`   |    `36.2`     |        `-27.3 %`         |
| `C7_OPT`                               |   `32.0`   |     `3.6`     |    `7.4`    |     `7.6`     |    `1.6`    |     `0.8`     |   `0.0`    |   `3.06`   |   `5.35`   |    `26.1`     |        `-47.6 %`         |
| **`C8_ZERO_BLOCK (reloc=0)`**          | **`32.0`** |   **`3.6`**   |  **`7.5`**  |   **`7.7`**   |  **`1.1`**  |   **`0.0`**   | **`0.0`**  | **`3.06`** | **`5.35`** |  **`23.6`**   |      **`-52.6 %`**       |

#### Sector 03 — Guiana Amazon (`boxes = 58`, `portals = 2`)

| Configuration                          | VRAM (KiB) | `SMAPE_Y` (%) | `P95_Y` (%) | `SMAPE_C` (%) | `LeakP` (%) | `BF_Bloq` (%) | `OutΩ` (%) |  `Pop95`   |  `PopMax`  | **$J\_{v2}$** |       Gain vs `C0`       |
| :------------------------------------- | :--------: | :-----------: | :---------: | :-----------: | :---------: | :-----------: | :--------: | :--------: | :--------: | :-----------: | :----------------------: |
| `C0: 4×3 droite [-22] unif (ancien)`   |   `18.0`   |     `4.9`     |   `14.0`    |     `7.7`     |    `4.9`    |     `2.6`     |   `0.0`    |   `4.84`   |   `8.19`   |    `45.7`     |            —             |
| `C4: 5×3 curviligne sous-tablier`      |   `24.5`   |     `6.0`     |   `17.1`    |     `9.4`     |    `7.4`    |     `2.1`     |   `0.0`    |   `3.98`   |   `6.52`   |    `51.1`     | `+11.8 %` _(régression)_ |
| `C6: 5×4 curviligne + yTop=20.5 + inΩ` |   `32.0`   |     `3.9`     |    `9.0`    |     `6.4`     |    `3.3`    |     `1.6`     |   `0.0`    |   `3.98`   |   `6.52`   |    `33.6`     |        `-26.5 %`         |
| `C7_OPT`                               |   `32.0`   |     `3.4`     |    `7.9`    |     `5.8`     |    `1.0`    |     `0.5`     |   `0.0`    |   `3.95`   |   `5.86`   |    `24.6`     |        `-46.2 %`         |
| **`C8_ZERO_BLOCK (reloc=2)`**          | **`32.0`** |   **`3.4`**   |  **`7.7`**  |   **`5.8`**   |  **`1.0`**  |   **`0.0`**   | **`0.0`**  | **`3.95`** | **`6.13`** |  **`23.4`**   |      **`-48.8 %`**       |

> [!IMPORTANT]
> Ce tableau démontre aussi la **sensibilité discriminante** de $J_{v2}$ : la proposition intermédiaire `C4` (`5 × 3` uniquement sous-tablier), qui semblait pourtant intuitive sur S1 (`-33.5 %`), est **immédiatement démasquée comme régression** sur S2 (`+13.1 %`) et S3 (`+11.8 %`) à cause de l'absence de strate au-dessus des tabliers (`yTop`). L'ajout de la 4e strate verticale (`C6`) inverse aussitôt la courbe, et l'optimisation + pincement (`C8_ZERO_BLOCK`) divise $J_{v2}$ par **`~2`** sur les 3 secteurs avec **`0.0 %` de sondes bloquées** et **`0.0 %` hors $\Omega$**.

### 5.3 Dénombrement canonique des `640` sondes par période (`355 m`) — passe AABB pure

Résultat de la passe AABB pure (`bench_gi_placement.mjs`, avant audit triangles réels) — le [Labo 3D ST4D](../labo/cartographie-spatiotemporelle-3d.md) (`st4dGiProbesDraft.js`) a depuis basculé sur **Option A · BVH triangles réels**, portant les relocalisations live à `5 / 3 / 17` (voir §6) :

| Type de sonde (code couleur Labo 3D)           | S1 (`oilrig`) | S2 (`bridge`) | S3 (`junglearch`) | Rôle volumique                                                                                          |
| :--------------------------------------------- | :-----------: | :-----------: | :---------------: | :------------------------------------------------------------------------------------------------------ |
| **Axe central** (`#fde047`, jaune)             |     `32`      |     `32`      |       `32`        | Colonne centrale $u = 0$, strate médiane $i_y = 1$ suivant l'axe lissé des portiques.                   |
| **Intérieur portique** (`#4ade80`, vert)       |     `256`     |     `256`     |       `254`       | Sous-volume central et flancs intérieurs ($u \in \{-0.5, 0, +0.5\}$, $i_y \in \{0, 1, 2\}$).            |
| **Côtés extérieurs** (`#22d3ee`, cyan)         |     `192`     |     `192`     |       `192`       | Couloirs latéraux hors piliers ($u = \pm 1.0$, $i_y \in \{0, 1, 2\}$).                                  |
| **Plafond $\Omega$** (`#c084fc`, violet)       |     `160`     |     `160`     |       `160`       | Strate supérieure ($i_y = 3$, $y_{\text{top}}$) au-dessus des tabliers.                                 |
| **Relocalisées** (`#f97316`, orange + vecteur) |      `0`      |      `0`      |        `2`        | Sondes qui étaient à $\text{SDF} < 0.35\text{ m}$ après pincement et ont été repoussées hors solide.    |
| **Dans obstacle** (`#ef4444`, rouge)           |    **`0`**    |    **`0`**    |      **`0`**      | Sondes à $\text{SDF} \le 0.15\text{ m}$ (objectif strict = `0`).                                        |
| **Total (1 période = `355 m`)**                |   **`640`**   |   **`640`**   |     **`640`**     | Dont sondes proches d'une paroi ($0.15 < \text{SDF} < 1.0\text{ m}$) : `66` (S1), `12` (S2), `22` (S3). |

---

## 6. Option A — Baker GI sur vraie géométrie triangles Three.js (BVH) & émissifs SSOT

Afin de valider le placement au-delà des hitboxes AABB simplifiées et de préparer l'éclairage précalculé réel, le baker **Option A** (`src/core/triangleBvh.js`, `src/graphics/giSceneExtractor.js`, `src/graphics/giProbeBaker.js`) instancie en headless la **vraie géométrie Three.js** (`src/entities/scenery.js`, `src/entities/canyonScenery.js`, `src/entities/jungleScenery.js`) et les **vrais matériaux/lumières SSOT** (`src/graphics/materials.js`, `src/graphics/environment.js`).

### 6.1 Ce que le BVH triangles réels révèle (sous-pièces fines manquées par les hitboxes)

L'audit systématique (`auditLatticeAgainstTriangles`, `task gi:bench:bvh`) mesure sur chaque sonde la distance euclidienne exacte point → triangle (algorithme de Voronoi d'Ericson accéléré par BVH) et le ratio de rayons _backface_ (`48` rayons Fibonacci). Pour dégager les sous-pièces décoratives épaisses non-collisionnables (canopées S3, saillies `butte` S2), l'échappement résiduel Option A (`relocateProbeAwayFromTriangles` dans `src/graphics/giProbeBaker.js`) utilise `minClear = 0.35 m`, `targetClear = 0.55 m` et une recherche radiale progressive `r ∈ {0.85, 1.65, 2.5, 3.6, 4.8} m` avec arrêt anticipé dès qu'une position libre est trouvée (étendant la borne AABB `≤ 2.6 m` de §2.3). Il démontre que les hitboxes ST4D seules laissaient passer des **pénétrations dans les sous-pièces décoratives non-collisionnables** _(tableau historique Option A sur la géométrie initiale pré-refonte monolithes S2 ; depuis la refonte S2, la géométrie BVH compte `21 664` tris en `corridor` et `13 088` tris en `arena` avec `0` reloc et `0` sonde `bfBad`)_ :

| Secteur                | Triangles solides / émissifs (BVH) |   Émetteurs HDR réels extraits    | Pénétrations sous-pièces AVANT résolution BVH (`C8_NO_TRI`) | Sous-pièces fautives identifiées                                                                          | Pénétrations APRÈS résolution BVH (`C8_TRI_ZERO_BLOCK`) |
| :--------------------- | :--------------------------------: | :-------------------------------: | :---------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------- | :-----------------------------------------------------: |
| **S1 — Iron Bastion**  |    `6 270` / `120` (`21.5 ms`)     |  `10` (`hdrFlare`, `hdrStrobe`)   |            **`6`** (`blocked = 2`, `bfBad = 5`)             | Superstructures supérieures `oilrig` (`yellowModule` `modA`, `armor` citernes à `y = 20.5 u`)             |     **`0`** (`reloc = 5`, garde min **`0.405 m`**)      |
| **S2 — Red Canyon**    |     `5 616` / `32` (`6.5 ms`)      |      `2` (`hdrStrobe` ponts)      |           **`12`** (`blocked = 1`, `bfBad = 11`)            | Saillies rocheuses 3D `butte` (`canyonCliff` / `canyonMesa`, `bf = 0.52..0.90`)                           |     **`0`** (`reloc = 3`, garde min **`0.397 m`**)      |
| **S3 — Guiana Amazon** |    `60 692` / `144` (`43.9 ms`)    | `11` (`cabinLantern`, `hdrFlare`) |           **`58`** (`blocked = 23`, `bfBad = 42`)           | Canopées en surplomb `junglebank` (`jungleCanopyDeep/Mid`, `tropicalFlower`, `jungleTrunk` à `x = ±22 u`) |     **`0`** (`reloc = 17`, garde min **`0.356 m`**)     |

> [!IMPORTANT]
> Sur le Secteur 03 (`60 692` triangles réels), le pincement par tranche `(cx, halfW)` résout à lui seul **`41` des `58` pénétrations** directement dans `uGiSliceLut` à coût shader nul, ne laissant que **`17`** relocalisations résiduelles pour atteindre **`0` sonde bloquée** et **`0` sonde _backface_** (`minClearance = 0.356 m`).

### 6.2 Résultats A/B sur Vérité Terrain BVH Triangles Réels (`task gi:bench:bvh`)

Évalué sur `320` points stratifiés libres + trajectoire de vol réelle ST4D (`1.25` période avec couture `355 m`), avec éclairage ciel Rayleigh/Mie SSOT (`environment.js`), soleil shadow-ray BVH, rebond sol/rivière/berges, `mat.emissive` et _Next-Event Estimation_ (NEE) ombrée BVH des émetteurs HDR (`hdrFlare`, `hdrStrobe`, `cabinLantern`) :

| Secteur | Config                         | Reloc |   Garde min   | `SMAPE_Y`  |   `P95_Y`   |  `SMAPE_C`  |  `LeakP`   | `BF_Bloq`  | `OutΩ` |  `Pop95`   |     **$J\_{v2}$**     | Bake 1-b (ms) | Bake 2-b (ms / ΔLum max) |
| :------ | :----------------------------- | :---: | :-----------: | :--------: | :---------: | :---------: | :--------: | :--------: | :----: | :--------: | :-------------------: | :-----------: | :----------------------: |
| **S1**  | `C0` (`4×3` droite)            |  `0`  |   `0.089 m`   |   `5.6%`   |   `16.0%`   |   `6.1%`    |   `4.5%`   |   `0.8%`   |  `0%`  |   `4.70`   |        `40.8`         |    `28.2`     |            —             |
| **S1**  | `C8_NO_TRI` _(sans audit BVH)_ |  `0`  |   `0.064 m`   |   `4.5%`   |   `9.0%`    |   `4.9%`    |   `0.6%`   |   `0.8%`   |  `0%`  |   `4.47`   |        `28.2`         |    `56.6`     |            —             |
| **S1**  | **`C8_TRI_ZERO_BLOCK`**        |  `5`  | **`0.405 m`** | **`4.5%`** | **`8.5%`**  | **`4.9%`**  | **`0.7%`** | **`0.0%`** |  `0%`  | **`4.47`** | **`26.3`** (`-35.5%`) |  **`55.5`**   |  `116.9 ms` (`+1.96%`)   |
| **S2**  | `C0` (`4×3` droite)            |  `0`  |   `0.082 m`   |   `7.2%`   |   `16.3%`   |   `14.1%`   |   `4.0%`   |   `2.9%`   |  `0%`  |   `3.54`   |        `50.3`         |    `38.9`     |            —             |
| **S2**  | `C8_NO_TRI` _(sans audit BVH)_ |  `0`  |   `0.131 m`   |   `5.2%`   |   `11.7%`   |   `11.7%`   |   `1.9%`   |   `1.7%`   |  `0%`  |   `3.01`   |        `37.3`         |    `85.6`     |            —             |
| **S2**  | **`C8_TRI_ZERO_BLOCK`**        |  `3`  | **`0.397 m`** | **`5.2%`** | **`11.4%`** | **`11.4%`** | **`1.4%`** | **`0.0%`** |  `0%`  | **`3.06`** | **`31.9`** (`-36.6%`) |  **`84.5`**   |  `174.1 ms` (`+0.80%`)   |
| **S3**  | `C0` (`4×3` droite)            |  `0`  |   `0.030 m`   |   `8.6%`   |   `18.4%`   |   `11.2%`   |   `8.9%`   |   `9.1%`   |  `0%`  |   `4.08`   |        `77.8`         |    `89.7`     |            —             |
| **S3**  | `C8_NO_TRI` _(sans audit BVH)_ |  `0`  |   `0.006 m`   |   `6.6%`   |   `16.9%`   |   `8.6%`    |   `3.4%`   |   `6.6%`   |  `0%`  |   `3.64`   |        `55.2`         |    `165.7`    |            —             |
| **S3**  | **`C8_TRI_ZERO_BLOCK`**        | `17`  | **`0.356 m`** | **`6.7%`** | **`16.6%`** | **`8.9%`**  | **`1.6%`** | **`0.0%`** |  `0%`  | **`3.64`** | **`35.7`** (`-54.1%`) |  **`158.1`**  |  `320.3 ms` (`+2.38%`)   |

---

## 7. Intégration WebGL2 temps réel (`uGiSliceLut`), pré-bake binaire `IBGI` v2 bi-régime (`0 ms` runtime) & Inspecteur GI (`F7`)

### 7.1 Architecture GPU WebGL2 & pré-bake binaire offline (`0 ms` bake runtime, `32.0 KiB`/secteur)

Le runtime `src/graphics/giSystem.js` + `src/graphics/giBinary.js` charge de façon asynchrone le binaire pré-baké offline **`assets/gi/sectors.gi.bin`** (`372.5 KiB` bruts au format **`IBGI` v2** pour les **6 variantes** `3 secteurs × 2 régimes [corridor | arena]` × 1-Bounce + 2-Bounce + `uGiSliceLut` + profils + ancres canoniques, préchargé dès `<head>` dans `index.html`) et l'injecte dans le hook PBR partagé `applyAmbientOcclusion` de `src/graphics/materials.js` (`#include <aomap_fragment>`), sans ajouter de _varying_, de variante shader ni de passe de rendu :

- **Zéro bake CPU au boot et aux transitions de secteur (`task gi:bake` / `task gi:bake:check`)** : `scripts/bake_gi_assets.mjs` génère `assets/gi/sectors.gi.bin` (format `IBGI` v2 avec champ `regime ∈ {0: corridor, 1: arena}`, **checksum payload FNV-1a** en offset `16`, validation stricte des bornes `count` / offsets + fallback propre `GI off` sur binaire corrompu, et empreinte SSOT `computeGiSourceHash` couvrant géométrie + `ARENA_CLEAR_HALF_X` + `SECTOR_GI_PROFILES` + `GI_BAKE_PARAMS`, vérifiée par `tests/giSystem.test.mjs` et `task gi:bake:check`). Les rayons primaires du baker intersectent exclusivement les occluders solides (`primarySolidOnly = true`), tandis que les balises HDR compactes contribuent uniquement par _Next-Event Estimation_ (NEE) ombrée BVH avec boost artistique intentionnel `×2.2` (`GI_BAKE_PARAMS.emissiveNeeGain`, angle solide borné `0.65 sr`), éliminant tout double comptage / _firefly_ discret. Les modules BVH (`src/core/triangleBvh.js`, `src/graphics/giSceneExtractor.js`, `src/graphics/giProbeBaker.js`) sont **100 % exclus du graphe de boot** (`dbg=0KB/0f`) et importés uniquement en _lazy_ à l'ouverture de l'Inspecteur `F7`.
- **Bi-régime périodique `corridor` ↔ `arena` (zéro fantôme durant les cinématiques boss)** : lors de `BOSS_APPROACH` (dès que tous les portiques centraux devant le joueur sont dégagés par `ARENA_CLEAR_HALF_X = 42 m`), `BOSS_REVEAL` et `BOSS_COMBAT`, `resolveGiRegime` bascule instantanément la paire de textures GPU (`32.0 KiB` constants, zéro VRAM supplémentaire) vers la variante `arena` pré-bakée exclusivement sur le décor périphérique (`|x| >= 42 m`, `0` portique, `0` émetteur HDR central). L'éclairage indirect du boss et de l'Arwing reste ainsi physiquement cohérent et exempt d'ombres ou flares fantômes quelle que soit la phase de fin de Phase 1.
- **`uGiVolume` (`Data3DTexture` `5 × 4 × 198` `RGBA16F`, `30.9 KiB`)** : 6 faces Ambient Cube × 33 tranches (`32` + `1` tranche de garde périodique par face), vues zero-copy `Uint16Array` sur le buffer `IBGI`, filtrage trilinéaire matériel en `(X, Y, Z)` (**zéro fuite inter-faces**, **zéro couture à `355 m`**, 100 % core WebGL2).
- **`uGiSliceLut` (`DataTexture` `258 × 1` `RGBA16F`, `2.0 KiB`)** : `uZ` déroulé + 2 texels de garde permettant un filtrage linéaire matériel 1-fetch pour mapper `zCanon = mod(worldPos.z - uGiScrollZ + 310, 355) - 310` vers `(uZ, centerX, deckY, halfW)`.
- **Verrouillage de phase double-ancre SSOT (`0.000 m` de dérive)** : `pickGiPhaseAnchorPair` (SSOT partagé entre `scripts/bake_gi_assets.mjs` et `src/graphics/giSystem.js`) sélectionne exclusivement des ancres périphériques au-delà de `ARENA_CLEAR_HALF_X` (`42 m`, `src/core/bossApproach.js` : `seastack` S1, `canyoncliff` S2, `junglebank` S3), garantissant qu'aucune ancre n'est jamais gelée par `approachCleared` pendant les entrées boss. La garde de wrap repose sur le flag explicite `slot.wrappedThisTick` (et non un seuil `|Δz| < 1e-6`), supprimant tout faux positif à l'arrêt (`BOSS_REVEAL`, `BOSS_COMBAT`, `PAUSED_PHOTO`).
- **Couplage PBR physique (`E/π`)** : `uGiVolume` stocke la radiance incidente moyenne normalisée $L_{\text{avg}} = E / \pi$ (convention Valve Ambient Cube / `envMap` Three.js, de sorte que la radiance diffuse réfléchie vaut directement $L_o = \rho \cdot L_{\text{avg}}$ sans division supplémentaire par $\pi$). Le hook remplace `78 %` de `reflectedLight.indirectDiffuse` (hemi/IBL plat) par `_giIrrad * material.diffuseColor * uGiParams.x` avant multiplication par l'AO L1/L2 (`ambientOcclusion`), préservant intégralement le soleil direct, le spéculaire IBL et les émissifs HDR.
- **Inspecteur GI lazy (`F7`, `?giInspector=1`, `task play:gi-debug`) & réglages joueur (`F3`, `task play:gi`)** : `src/graphics/giInspector.js` + `src/ui/giInspectorPanel.js`, coût `0` fermé (GPU + cache BVH CPU libérés à la fermeture), séparation stricte entre **lattice canonique** (construit sur `canonicalPosMap` + régime actif, garanti 1:1 avec `IBGI` v2 même sur ouverture tardive en `BOSS_REVEAL`/`BOSS_COMBAT`) et **BVH live** (`THREE.LineSegments` 12 arêtes sans diagonales en 1 draw call, filtré sur `excludeCleared`, `visibleOnly` en `BOSS_COMBAT` et `useSlotY` sur la cascade S3, profondeur auto BFS `≤ 1 200` boîtes + mode `All Leaves`, culling visible `z ∈ [-265, +32]`). Bascule `Off / 1-Bounce / 2-Bounce`, `Vertex / Frag 4F` et **source unique (SSOT)** des 5 vues shader debug (`PBR Final`, `Irradiance`, `GI × AO`, `Slice Grid`, `Δ vs Hemi`, recompilation automatique `#define USE_GI_DEBUG` via `onShaderModeChange`, phase `uGiScrollZ` maintenue verrouillée même à `intensity = 0` ou `mode = Off`). Le tiroir **Settings `F3`** (`src/ui/settingsPanel.js`) conserve uniquement les réglages persistants joueur (`Global Illumination`, `GI Quality`, `GI Intensity`) et expose un raccourci direct `F7 GI` dans la section _Developer & Debug Inspectors_.
  - **Lecture de `Arwing ΔE` vs vue shader `Δ vs Hemi`** : `Arwing ΔE` mesure l'erreur colorimétrique entre notre grille GI `5×4×32` (`GPU RGB`, `evalCpuCurvilinearGiHalf`) et un raytracing BVH _Ground Truth_ tiré en direct (`BVH GT (1B|2B)`, `64` rayons `traceAmbientCubeBvh` avec parité 2-Bounce via `unpackGiVolumeHalfFloatToCubes(vol1bHalf)`) sur les 6 normales `(±X, ±Y, ±Z)` à la position exacte de l'Arwing, en espace **YCoCg** (§4.1–4.2) : **`SMAPE_Y`** = erreur de luminance (`< 5 %` excellent, `5–15 %` bon), **`SMAPE_C`** = erreur de chrominance/teinte. À l'inverse, la vue shader **`Δ vs Hemi`** (`abs(giIrrad * albedo - flatIndirect) * 2.5`) visualise l'écart d'éclairage apporté par la GI par rapport à l'ancienne `HemisphereLight` plate.

### 7.2 Gain Boot A/B : Bake runtime vs Pré-bake binaire `IBGI` v1 (`task perf:boot:adb`)

Mesuré en **cold no-cache** sur **Desktop Vulkan (`Intel Iris Xe`)** et **Android ADB (`Redmi Note 13 Pro+ 5G · Mali-G610 MC4`, Chrome)** :

| Plateforme (Cold No-Cache)         | Métrique Boot                     | Avant _(bake runtime)_  |  Après _(binaire `IBGI` v1)_  |           Gain A/B           |
| :--------------------------------- | :-------------------------------- | :---------------------: | :---------------------------: | :--------------------------: |
| **Desktop Vulkan** (`HIGH`)        | Hotspot CPU `giSystem`            |  `328.9 ms` _(top 1)_   |    **`0.0 ms`** _(absent)_    |  **`-328.9 ms` (`-100 %`)**  |
| **Desktop Vulkan** (`HIGH`)        | Frame 0 (`f0`)                    |       `744.4 ms`        |        **`304.7 ms`**         | **`-439.7 ms` (`-59.1 %`)**  |
| **Desktop Vulkan** (`HIGH`)        | **TTI** (Time to Interactive)     |      `2 464.3 ms`       |       **`1 844.9 ms`**        | **`-619.4 ms` (`-25.1 %`)**  |
| **Desktop Vulkan** (`HIGH`)        | Wave 2 End (`~75` frames)         |      `2 887.5 ms`       |       **`2 232.0 ms`**        | **`-655.5 ms` (`-22.7 %`)**  |
| **Desktop Vulkan** (`HIGH`)        | PlayClick max / VRAM              | `95.4 ms` / `43.84 MB`  |  **`55.7 ms`** / `43.84 MB`   | **`-39.7 ms`** / `+0.00 MB`  |
| **Redmi Mali-G610 ADB** (`MOBILE`) | Hotspot CPU `giSystem`            |  `304.7 ms` _(top 1)_   |    **`0.0 ms`** _(absent)_    |  **`-304.7 ms` (`-100 %`)**  |
| **Redmi Mali-G610 ADB** (`MOBILE`) | Frame 0 (`f0`)                    |       `898.5 ms`        |        **`553.5 ms`**         | **`-345.0 ms` (`-38.4 %`)**  |
| **Redmi Mali-G610 ADB** (`MOBILE`) | **TTI** (Time to Interactive)     |      `3 132.0 ms`       |       **`2 375.5 ms`**        | **`-756.5 ms` (`-24.2 %`)**  |
| **Redmi Mali-G610 ADB** (`MOBILE`) | Wave 2 End (`~75` frames)         |      `4 311.7 ms`       |       **`3 448.4 ms`**        | **`-863.3 ms` (`-20.0 %`)**  |
| **Redmi Mali-G610 ADB** (`MOBILE`) | Gel transition S3 (`60 692` tris) | `1 470.0 ms` _(freeze)_ | **`0.0 ms`** (`0.5 ms` parse) | **`-1 470.0 ms` (`-100 %`)** |
| **Redmi Mali-G610 ADB** (`MOBILE`) | PlayClick max / VRAM              | `48.4 ms` / `12.44 MB`  |  **`38.7 ms`** / `12.44 MB`   |  **`-9.7 ms`** / `+0.00 MB`  |

### 7.3 Évaluation perceptuelle WebGL2 & benchmark GPU Desktop (`task probe:gi` & `task perf:gi`)

Mesuré en WebGL2 réel (Chromium Vulkan Desktop, `1280×720`, servi via `./scripts/serve.sh` ISO `task play`) :

| Secteur                |   `DC Off → On`    | Load `IBGI` / Bake runtime |    VRAM    | `SSIM` (`Off vs 2B`) | `ΔE` moyen / max (`Off vs 2B`) | `FLIP` moyen / `P95` | `SSIM` (`1B vs 2B`) | `ΔE` live Arwing (`SMAPE_Y` / `SMAPE_C`) |
| :--------------------- | :----------------: | :------------------------: | :--------: | :------------------: | :----------------------------: | :------------------: | :-----------------: | :--------------------------------------: |
| **S1 — Iron Bastion**  |  `94 → 94` (`+0`)  |   **`0.3 ms`** / **`0`**   | `32.0 KiB` |       `0.9734`       |        `2.26` / `26.37`        | `0.0344` / `0.1725`  |      `0.9999`       |           `3.08 %` / `2.95 %`            |
| **S2 — Red Canyon**    |  `69 → 69` (`+0`)  |   **`0.3 ms`** / **`0`**   | `32.0 KiB` |       `0.9960`       |        `0.48` / `8.60`         | `0.0065` / `0.0291`  |      `1.0000`       |           `5.04 %` / `11.30 %`           |
| **S3 — Guiana Amazon** | `109 → 109` (`+0`) |   **`0.3 ms`** / **`0`**   | `32.0 KiB` |       `0.9872`       |        `1.65` / `13.29`        | `0.0217` / `0.0837`  |      `0.9997`       |           `4.65 %` / `5.67 %`            |

Benchmark GPU Desktop A/B après pré-bake (`task perf:gi`, coupes replay 100 % humaines, `EXT_disjoint_timer_query_webgl2`, `loadMs = 0.3 ms`, `bakesTotal = 0`) :

| Preset     | Secteur (replay) | `GI_OFF` (FPS / 1% Low / GPU Scene) | `GI_1B` (FPS / 1% Low / GPU Scene) | `GI_2B` (FPS / 1% Low / GPU Scene) |   Δ Draw Calls   |
| :--------- | :--------------- | :---------------------------------: | :--------------------------------: | :--------------------------------: | :--------------: |
| **HIGH**   | S1 Offshore      |     `60.0` / `59.5` / `3.07 ms`     |    `60.0` / `59.5` / `3.40 ms`     |    `60.0` / `59.5` / `2.50 ms`     |  `+0` (`98→98`)  |
| **HIGH**   | S2 Red Canyon    |     `60.0` / `59.5` / `2.55 ms`     |    `60.0` / `59.5` / `3.12 ms`     |    `60.0` / `59.5` / `2.64 ms`     |  `+0` (`91→91`)  |
| **HIGH**   | S3 Guiana Amazon |     `60.0` / `59.5` / `3.84 ms`     |    `60.0` / `59.5` / `4.93 ms`     |    `60.0` / `59.5` / `3.60 ms`     | `+0` (`145→147`) |
| **MOBILE** | S1 Offshore      |     `60.0` / `59.5` / `1.27 ms`     |    `60.0` / `59.9` / `1.11 ms`     |    `60.0` / `59.5` / `1.37 ms`     |  `+0` (`84→84`)  |
| **MOBILE** | S2 Red Canyon    |     `60.0` / `59.5` / `1.54 ms`     |    `60.0` / `59.5` / `1.89 ms`     |    `60.0` / `59.5` / `1.99 ms`     |  `+0` (`78→78`)  |
| **MOBILE** | S3 Guiana Amazon |     `60.0` / `59.5` / `2.13 ms`     |    `60.0` / `59.5` / `2.81 ms`     |    `60.0` / `59.5` / `2.93 ms`     | `+0` (`132→133`) |

Audit GPU/VRAM (`task audit:vram`) : `61` programmes GLSL (`<= 95`), `0` doublon, `0` unkeyed, `0 KiB` gaspillage, `0` leak textures/géométries après 5 cycles ouverture/fermeture `F7`. Alignement phase double-ancre vérifié à `worldScrollZ = 4 947.24 m` en S2 : **`minPortalErr = 0.0000 m`** (`1 085` feuilles BVH superposées 1:1).

### 7.4 Validation matériel cible Android TBDR (Redmi Note 13 Pro+ 5G · Mali-G610 MC4)

Mesuré en plein écran paysage réel après pré-bake `IBGI` v1 (`task perf:gi:adb`, Android 16 API 36, SoC `MT6886`, `ANGLE (ARM, Mali-G610 MC4, OpenGL ES 3.2)`, `shaderDebug=1`, **`0` erreur WebGL**, `Thermal Status = 0`, batterie `30.5 °C → 30.9 °C`, **`loadMs = 0.5 ms`**, **`bakesTotal = 0`** sur tous les secteurs) :

| Preset (Résolution)             | Secteur          | `GI_OFF` (FPS / Burst `gl.finish()`) | `GI_1B` (FPS / Burst `gl.finish()`) | `GI_2B` (FPS / Burst `gl.finish()`) |        Bake ARM runtime         | Δ DC |
| :------------------------------ | :--------------- | :----------------------------------: | :---------------------------------: | :---------------------------------: | :-----------------------------: | :--: |
| **MOBILE** (`588×264`)          | S1 Offshore      |         `102.9` / `2.09 ms`          |         `103.9` / `1.76 ms`         |         `116.8` / `1.91 ms`         |  **`0 ms`** _(was `264.6 ms`)_  | `+0` |
| **MOBILE** (`588×264`)          | S2 Red Canyon    |         `106.8` / `1.85 ms`          |         `118.3` / `2.12 ms`         |         `117.3` / `1.72 ms`         |  **`0 ms`** _(was `281.7 ms`)_  | `+0` |
| **MOBILE** (`588×264`)          | S3 Guiana Amazon |          `78.9` / `2.86 ms`          |         `79.4` / `2.62 ms`          |         `96.2` / `2.85 ms`          | **`0 ms`** _(was `1 470.0 ms`)_ | `+0` |
| **HIGH** (`1220×548`)           | S1 Offshore      |          `71.9` / `1.88 ms`          |         `81.0` / `2.53 ms`          |         `80.9` / `2.30 ms`          |           **`0 ms`**            | `+0` |
| **HIGH** (`1220×548`)           | S2 Red Canyon    |          `64.1` / `2.14 ms`          |         `66.6` / `3.65 ms`          |         `68.3` / `2.48 ms`          |           **`0 ms`**            | `+0` |
| **HIGH** (`976×438`–`1159×521`) | S3 Guiana Amazon |          `53.7` / `2.70 ms`          |         `53.9` / `2.50 ms`          |         `58.9` / `3.03 ms`          |           **`0 ms`**            | `+0` |

> [!NOTE]
> **Bilan matériel Mali-G610 TBDR (pré-bake `IBGI` v1)** : le gel CPU ARM de **`1 470 ms`** à l'entrée du Secteur 03 ainsi que le pic boot de **`304.7 ms`** sont **totalement éliminés** (`0.5 ms` de parsing zero-copy une seule fois pour toute la campagne), avec **`+0` draw call**, **`32.0 KiB`** VRAM constants (`1` paire GPU réutilisée sur S1–S3 × 1B/2B) et une baisse du `JS Heap` sur `5/5` presets.

### 7.5 Bi-régime `IBGI` v2 (`corridor` ↔ `arena`), cinématiques Boss & refonte Inspecteur F7

Pour formaliser l'arbitrage architectural complet (options A/B/C et invariants CI), voir [ADR-0001 — GI bi-régime `IBGI v2`, verrouillage de phase SSOT & refonte F7](../adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh.md).

```mermaid
flowchart LR
  P1["Phase 1 · CORRIDOR_PLAY<br/>Regime = corridor<br/>(6 270 / 21 664 / 60 692 tris)"] --> AP["BOSS_APPROACH<br/>Nettoyage |x| &lt; 42 m<br/>Ancres SSOT |x| &gt;= 42 m"]
  AP -->|"hasActivePortalAhead() === false"| AR["BOSS_REVEAL / BOSS_COMBAT<br/>Regime = arena (swap 32 KiB)<br/>(700 / 13 088 / 10 860 tris · 0 emetteur)"]
  AR -->|"Transition secteur suivant"| P1
```

#### Audit A/B empirique sur les cinématiques Boss & cascade S3 (`task probe:gi`)

| Métrique (S1 / S2 / S3)                             |              Avant (`IBGI` v1)               |               Après (`IBGI` v2 + refonte F7)                |
| :-------------------------------------------------- | :------------------------------------------: | :---------------------------------------------------------: |
| Ancres vulnérables à `ARENA_CLEAR_HALF_X` (`42 m`)  |      S1 (`37, 39 m`) · S3 (`36, 38 m`)       |   **Aucune** (`46/54 m` S1 · `42/46 m` S2 · `56/56 m` S3)   |
| Téléports GI (`> 5 m`) en approche/reveal boss      |           **`-141.7 m`** (S1 & S3)           | **`0`** (`maxStepJump = 1.20 m/tick`, `maxDrift = 0.005 m`) |
| Swing irradiance boss en `BOSS_REVEAL`              |   S1 **`~60 %`** (`2.5×`) · S2/S3 strobing   |      S1 **`0.0 %`** · S2 **`0.0 %`** · S3 **`4.0 %`**       |
| Portiques / émetteurs HDR fantômes en `BOSS_COMBAT` |       S1 `4/10` · S2 `2/2` · S3 `2/11`       |                **`0 / 0`** sur S1, S2 et S3                 |
| Parité lattice F7 à l'ouverture tardive (`Reloc`)   | S1 `10 vs 5` · S2 `24 vs 3` · S3 `43 vs 17`  |   S1 **`0 === 0`** · S2 **`0 === 0`** · S3 **`0 === 0`**    |
| Boîtes BVH affichées en arène boss (`F7`)           | `1 105` / `1 149` / **`11 884`** (wireframe) |  **`96`** / **`469`** / **`1 079`** (`LineSegments` 1-DC)   |
| Cascade S3 (`plateauY 14 → 0`) BVH berges           |        Décrochage vertical **`14 m`**        |  **Synchronisé 1:1** (`useSlotY` haut `14 m` & bas `0 m`)   |
| Parité `Arwing ΔE` en mode 2-Bounce                 |               GT `1B` (biaisé)               |       GT **`2B`** (`unpackGiVolumeHalfFloatToCubes`)        |

#### Validation matériel A/B `IBGI` v1 → `IBGI` v2 (`GI_2B`, `0` erreur WebGL, `0` bake runtime)

| Plateforme                           | Preset / Secteur                  |         `GI_2B` FPS (`1% Low`)         |  GPU Scene / Burst `gl.finish()`  |       Draw Calls       |    VRAM GI     | Load `IBGI` v2 |
| :----------------------------------- | :-------------------------------- | :------------------------------------: | :-------------------------------: | :--------------------: | :------------: | :------------: |
| **Desktop Vulkan** (`Intel Iris Xe`) | `MOBILE` S1 / S2 / S3             |            `60.0` (`59.5`)             |      `1.73 / 2.10 / 1.76 ms`      | `84 / 77 / 133` (`+0`) | **`32.0 KiB`** |    `2.2 ms`    |
| **Desktop Vulkan** (`Intel Iris Xe`) | `HIGH` S1 / S2 / S3               |            `60.0` (`59.5`)             |      `2.61 / 3.29 / 4.76 ms`      | `99 / 91 / 147` (`+0`) | **`32.0 KiB`** |    `2.2 ms`    |
| **Redmi Mali-G610 ADB** (`120 Hz`)   | `MOBILE` S1 / S2 / S3 (`588×264`) |  **`116.0 / 110.3 / 111.0`** (`59.9`)  | `1.86 / 1.80 / 3.09 ms` _(burst)_ | `82 / 78 / 133` (`+0`) | **`32.0 KiB`** |    `2.5 ms`    |
| **Redmi Mali-G610 ADB** (`120 Hz`)   | `HIGH` S1 / S2 / S3 (`1220×548`)  | **`82.8 / 74.0 / 62.6`** (`30.0–40.0`) | `2.16 / 2.30 / 3.11 ms` _(burst)_ | `96 / 91 / 147` (`+0`) | **`32.0 KiB`** |    `2.5 ms`    |

#### Matrice complète 5 presets × 6 stages (`task perf:matrix` Redmi ADB — coût fragment Mali-G610 documenté)

Mesuré en campagne complète `task perf:matrix` (`2026-11-27T16-03-28-667Z_23090RA98G_iron-bastion-matrix-auto`, GI 2-Bounce active par défaut + fixes Zero-GC/VRAM) contre le dernier baseline Redmi pré-GI (`2026-11-26T20-46-26-732Z`, `git=1a41234`, `finalTrace.durationMs = 2500 ms` identique) :

| Preset _(moy. 6 stages)_    | FPS moy. (`1a41234` sans GI → GI 2B) |   `1% Low`    | S3 Amazon _(pire stage)_ |      `JS Heap` (MB)       |
| :-------------------------- | :----------------------------------: | :-----------: | :----------------------: | :-----------------------: |
| **MOBILE** (`588×264`)      |       `113.1 → 107.6` (`-5.5`)       | `72.6 → 51.7` | `107.1 → 83.3` (`-23.8`) | `35.08 → 34.46` (`-0.62`) |
| **PERFORMANCE** (`678×305`) |     `104.4 → 107.6` (**`+3.1`**)     | `51.6 → 46.7` |  `92.9 → 83.4` (`-9.5`)  | `27.64 → 22.44` (`-5.20`) |
| **BALANCED** (`1017×457`)   |       `94.9 → 84.8` (`-10.2`)        | `38.4 → 35.1` | `75.7 → 61.0` (`-14.7`)  | `24.84 → 23.40` (`-1.44`) |
| **HIGH** (`1220×548`)       |       `81.2 → 69.5` (`-11.7`)        | `35.0 → 25.9` | `63.7 → 53.4` (`-10.3`)  | `26.52 → 25.30` (`-1.22`) |
| **ULTRA**                   |        `46.5 → 45.6` (`-0.9`)        | `18.8 → 18.2` |  `34.8 → 39.0` (`+4.2`)  | `25.82 → 24.90` (`-0.92`) |

> [!WARNING]
> **Régression fragment GPU Mali-G610 documentée (coût GI 2-Bounce par défaut)** : alors que le CPU/main-thread (`-3.0 %`), `gpuWebGLMs/s` (`-15.6 %`) et le `JS Heap` (`-0.62` à `-5.20 MB`) progressent, l'activation par défaut de la GI (`2` `texelFetch` sur `uGiSliceLut` + `6` fetches `sampler2DArray` par fragment) coûte **`~10–12 FPS`** sur `BALANCED` (`94.9 → 84.8`) et `HIGH` (`81.2 → 69.5`), ainsi que **`-23.8 FPS`** sur `MOBILE S3 Amazon` (`107.1 → 83.3 FPS`, restant `> 80 FPS`), tandis que **`HIGH S3 Amazon` passe sous `60 FPS` (`63.7 → 53.4 FPS`)**. Un plan d'atténuation dédié (**G1 · Mitigation coût fragment GI Mali-G610**) est suivi dans [Plan d'action](../roadmap/action-plan.md).

---

## 8. Portée empirique honnête & étapes suivantes

Afin de maintenir une séparation stricte entre faits mesurés et travaux à venir :

| Périmètre                                                                                                                                                                                                                               | Statut                                      | Preuve / Commande                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Placement `C8_ZERO_BLOCK` dans $\Omega$** sur hitboxes ST4D (`C0 → C8`, `SMAPE_Y/C`, `LeakP`, `BF_Bloq`, `Pop95/Max`, $J_{v2}$)                                                                                                       | **Empiriquement prouvé**                    | `task gi:bench:placement` + inspection 3D visuelle dans le [Labo 3D ST4D](../labo/cartographie-spatiotemporelle-3d.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Bake GI Option A offline sur vraie géométrie triangles Three.js (BVH) & export `IBGI` v2 (`assets/gi/sectors.gi.bin`)** (`0` pénétration sous-pièces fines, 6 variantes `corridor`/`arena`, 1 & 2 rebonds, NEE HDR, verrou hash SSOT) | **Empiriquement prouvé**                    | `task gi:bake`, `task gi:bake:check`, `task gi:bench:bvh` + tests unitaires `tests/triangleBvh.test.mjs`, `tests/giOptionABaker.test.mjs`, `tests/giSystem.test.mjs` (`c8 ≥ 80 %`).                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Shader WebGL2 curviligne `uGiSliceLut` + verrouillage phase double-ancre (`0.000 m`) + Inspecteur GI `F7` lazy (probes + BVH + `ΔE`) + `SSIM`/`FLIP` + Boot/Runtime Desktop Vulkan A/B**                                              | **Empiriquement prouvé (Desktop)**          | `task probe:gi`, `task perf:gi`, `task perf:boot`, `task audit:vram` (`TTI -25.1 %`, `f0 -59.1 %`, `0` bake runtime, `0` leak F7) + inspection visuelle PNG S1/S2/S3 & `F7`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Validation Boot + Runtime matériel cible mobile TBDR (Redmi Note 13 Pro+ 5G · Mali-G610 MC4 via ADB)**                                                                                                                                | **Empiriquement prouvé (Mobile)**           | `task perf:boot:adb` (`TTI -24.2 %`, `f0 -38.4 %`, `0 ms` hotspot GI) + `task perf:gi:adb` (`0 ms` transition S3) + `task perf:matrix` (`2026-11-27T16-03-28-667Z` puis Phase G `2026-11-27T20-50-34-298Z`).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Mitigation coût fragment GI mobile TBDR (`Phase G · G1–G4`)**                                                                                                                                                                         | **Empiriquement prouvé (Desktop + Mobile)** | `Data3DTexture` (`5×4×198`) + LUT linéaire dépliée (`258×1`, `8 → 4` fetches), chemin **Vertex GI** (`0` fetch fragment, `giQuality` par preset + `F3`/`F7`), compile-out `#ifdef USE_GI_VERTEX / USE_GI_FRAG / USE_GI_DEBUG` (`75/95` progs, `0` doublon). A/B dos-à-dos Redmi (`24–25.6 °C`) : `GI_OFF` `+11.8..+13.9 FPS` (occupation Valhall restaurée), `MOBILE S3 89.2 → 101.4 FPS` (`1%L 40 → 59.9`, `burst -35 %`), `BALANCED S3 61.2 → 69.5 FPS` (`burst -20 %`), `HIGH S2 62.9 → 75.2 FPS`, `HIGH S3 55.4 → 61.2 FPS` (`1%L 13.4 → 29.9`, `+41 %` pixels) ; Desktop Vulkan `gpuSceneMs` S3 `-37 %` à `-47 %`, `SSIM = 0.9886–0.9995`. |

Pour régénérer l'asset binaire et reproduire les benchmarks complets :

```bash
task gi:bake                     # Générer assets/gi/sectors.gi.bin (IBGI v2, 372.5 KiB, 6 variantes S1-S3 corridor/arena)
task gi:bake:check               # Vérifier en CI la parité hash SSOT de assets/gi/sectors.gi.bin
task gi:bench:placement          # Tableaux S1 / S2 / S3 (hitboxes ST4D, C0 → C8_ZERO_BLOCK)
task gi:bench:bvh                # Audit BVH triangles réels Three.js + bake Option A + émissifs SSOT
task probe:gi                    # Sonde WebGL2 live (SSIM/FLIP/ΔE, S1-S3, phase S2, F7 BVH/anti-leak)
task perf:gi                     # Benchmark GPU Vulkan Desktop A/B (GI Off vs 1-Bounce vs 2-Bounce)
task perf:gi:adb                 # Benchmark GPU Mali-G610 Android ADB A/B (FPS, gl.finish(), 0 ms bake)
task perf:boot:adb               # Profiler Boot Cold No-Cache A/B sur Desktop Vulkan + Android ADB
task play:gi-debug               # Lancer le jeu avec l'Inspecteur GI F7 ouvert
```

> Voir aussi : [GI : Calcul Ambient Cube & Stockage `IBGI v2`](./gi-ambient-cube-calcul-et-stockage.md) · [Référence : Commandes Taskfile](../reference/commandes-taskfile.md) · [Cartographie spatio-temporelle (ST4D v2)](./cartographie-spatiotemporelle.md) · [Labo 3D : Cartographie Spatio-Temporelle ($\Omega$)](../labo/cartographie-spatiotemporelle-3d.md).
