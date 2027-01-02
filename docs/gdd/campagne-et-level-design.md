# Campagne & Level Design

> **Cible durée campagne `v1.0.0` : `12–18 min`** (`4` secteurs core). Les secteurs **S1–S3** (`rail v1`) sont **`Implémenté (v0.53.1)`** ([levelsBuiltin.js](../../src/core/levelsBuiltin.js)). Le **Secteur 04 — Île de la Réunion / Piton de la Fournaise** exploite le moteur **Rail 3D `v2`** (`schemaVersion: 2`, spline Bishop) déjà présent dans [corridorSpline.js](../../src/core/corridorSpline.js) et [v2RailRuntime.js](../../src/gameplay/v2RailRuntime.js) (`Cible v1.0.0`).

---

## 1. Arc Campagne `v1.0.0` (`4` Secteurs Core)

```mermaid
flowchart LR
  S1["S1 : Ocean Bastion (v1 · ~50 s + Boss)"] --> S2["S2 : Red Canyon (v1 · ~50 s + Boss)"]
  S2 --> S3["S3 : Guiana Amazon (v1 · ~50 s + Boss)"]
  S3 --> S4["S4 : Reunion / Piton de la Fournaise (v2 · ~4-5 min + Boss)"]
  S4 --> END["Fin Campagne v1.0.0 (12-18 min)"]
  END -.->|"Differe"| S5["S5+ / Endless / Boss Rush (Post-1.0)"]
```

| Secteur | Identifiant / Biome                                         |     Moteur rail      |     Couloir     | Vagues / Ennemis        |     Anneaux (Up.)     |     Props     | Boss & spécificité majeure                                  | Statut                 |
| :-----: | :---------------------------------------------------------- | :------------------: | :-------------: | :---------------------- | :-------------------: | :-----------: | :---------------------------------------------------------- | :--------------------- |
| **S1**  | `SECTOR 01 // IRON BASTION` (`ocean`)                       |       `v1` (Z)       |     `50 s`      | `11` vagues (`33` enn.) |       `5` (`3`)       |     `22`      | `iron_bastion` (pas de rayon central ; apprentissage doux). | `Implémenté (v0.53.1)` |
| **S2**  | `SECTOR 02 // RED CANYON` (`canyon`)                        |       `v1` (Z)       |     `50 s`      | `11` vagues (`47` enn.) |       `5` (`3`)       |     `36`      | `canyon_goliath` (`1` rayon central télégraphié).           | `Implémenté (v0.53.1)` |
| **S3**  | `SECTOR 03 // GUIANA AMAZON` (`jungle`)                     |       `v1` (Z)       |     `50 s`      | `11` vagues (`49` enn.) |       `5` (`3`)       |     `168`     | `mecha_boa` + cascade `dropHeight 14 m` à `startZ -1480`.   | `Implémenté (v0.53.1)` |
| **S4**  | **Archipels Océan Indien (Réunion · Maurice · Madagascar)** | **`v2` (Bishop 3D)** | **`240–300 s`** | **`5` Actes chaînés**   | **Calibrés par acte** | **Biomes ×5** | **Climax Caldeira `90–120 s` (`Pyro-Phénix` prov.)**.       | **`Cible v1.0.0`**     |
| **S5+** | Secteurs additionnels / routes secrètes                     |   `v2` (Bishop 3D)   |        —        | —                       |           —           |       —       | Extension post-release.                                     | `Post-1.0`             |

> **Composition exacte des vagues S1–S3 (`Implémenté v0.53.1`, [levelsBuiltin.js](../../src/core/levelsBuiltin.js))** :
>
> - **S1** (`33`) : `22` `xfoil`, `8` `skimmer`, `3` `frigate`.
> - **S2** (`47`) : `25` `interceptor`, `14` `crawler`, `8` `gunship`.
> - **S3** (`49`) : `29` `wasp`, `12` `piranha`, `8` `cayman`.
>
> **Différenciation structurelle S1–S3 vs S4** : S1, S2 et S3 partagent un squelette commun **`50 s` / `11` vagues** sur rail `v1` (varie la densité et le biome) ; **S4** rompt volontairement ce gabarit via une structure en `5` actes asymétriques, dénivelés Bishop `v2` et bifurcation réconvergente `C¹`.

|          S1 — Ocean Oil-Rig (`v0.53.1`)          |           S2 — Red Canyon (`v0.53.1`)           |               S3 — Gorge & Cascade (`v0.53.1`)                |
| :----------------------------------------------: | :---------------------------------------------: | :-----------------------------------------------------------: |
| ![S1 Oil-Rig](/images/shadows/s1-oilrig-on.webp) | ![S2 Canyon](/images/shadows/s2-canyon-on.webp) | ![S3 Gorge](/images/level-design/pr2a-s3-gorge-corridor.webp) |

---

## 2. Secteur 04 — Archipels de l'Océan Indien : Réunion · Maurice · Madagascar (`Cible v1.0.0`)

**Intention produit & DA** : offrir une traversée lumineuse et réaliste inspirée de **La Réunion, l'Île Maurice, Madagascar et l'Océan Indien** (rendu PBR tropical réaliste inspiré **Far Cry 6 / GTA 6** : lagon turquoise bathymétrique, plages de sable blanc-doré chaud, reliefs vert émeraude & cascades, flamboyants rouge-orangé, ciel azur lumineux), tout en exploitant **`schemaVersion: 2`** (rail 3D Bishop, clipmap GPU `1×→5×` `v0.60.0`, dénivelés, bifurcation `C¹`).

**Budget temps cible** : `~240–300 s` de couloir (Actes I–IV) + `~90–120 s` de combat final (Acte V) = **`~5.5–7 min`** pour S4 seul.

```mermaid
flowchart TD
  A1["Acte I : Approche Ocean Indien (45-60 s · Tension 3/10)"] --> A2["Acte II : Lagon Turquoise & Plage Sable Clair (45-60 s · Tension 5/10)"]
  A2 --> Fork{"Bifurcation v2 C1 (Acte III)"}
  Fork -->|"Route Haute : Crete"| A3H["Canopee ouverte / Bonus G-Rings"]
  Fork -->|"Route Basse : Ravine"| A3B["Passage serre / Cascades & Score"]
  A3H --> A3M["Reconvergence C1 (Fin Acte III · Tension 7/10)"]
  A3B --> A3M
  A3M --> A4["Acte IV : Tunnel & Veine de Lave (60-75 s · Tension 9/10)"]
  A4 --> A5["Acte V : Caldeira (90-120 s · Boss Final 10/10)"]
```

|  Acte   | Environnement Océan Indien              | Durée cible | Rail 3D `v2` & Cinématique                                    | Rythme / Menaces clés                                                                                                         | Éléments visuels / Shaders (insp. Far Cry 6 / GTA 6)                |
| :-----: | :-------------------------------------- | :---------: | :------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
|  **I**  | **Approche Océan Indien**               |  `45–60 s`  | Survol maritime dégagé face aux massifs vert émeraude.        | Patrouilles aériennes, montée progressive, premier lock-on longue portée.                                                     | Houle **Gerstner 4 ondes**, barrière corail, ciel azur 2.5D.        |
| **II**  | **Lagon Turquoise & Plage Sable Clair** |  `45–60 s`  | Trajectoire rasante sur lagon translucide et bancs de sable.  | Batteries côtières rasantes, esquives latérales, anneaux bas sur l'écume.                                                     | Bathymétrie lagon, sable blanc-doré mouillé, cocotiers/flamboyants. |
| **III** | **Cirques & Forêt Tropicale des Hauts** |  `60–75 s`  | Montée rase-canopée + courbes Bishop serrées + **fork `v2`**. | **Route haute crête** (G-Rings, lisibilité) vs **route basse ravine** (cascades, risque/score).                               | Clipmap `≤ 2.93 m/tx`, HLOD flore SSS, cascades, pistes ocre.       |
| **IV**  | **Cavité & Veine de Lave (Piton)**      |  `60–75 s`  | Plongée souterraine, dénivelé & **roulis contrôlé**.          | Chutes de roche, colonnes magmatiques, virages aveugles télégraphiés _(conditionnel GO `#337`)_.                              | Émissif magma corps noir (`pyro-unified-v1`), **GI chaude**.        |
|  **V**  | **Caldeira (Arène Boss)**               | `90–120 s`  | Transition d'arène circulaire + caméra `C²` boss.             | Affrontement `3` phases contre **`Pyro-Phénix`** (`Ignis-Salamander` → `Post-1.0`, voir [Bestiaire](./bestiaire-et-boss.md)). | Arène caldeira, éclairs thermiques, fumées curl-noise.              |

### Table des Densités, Couloirs & Courbes de Vitesse S4 (`Cible v1.0.0`, [Epic `#311`](https://github.com/yoyonel-lab/iron-bastion/issues/311))

|  Acte   |  Ennemis / min  |  Props / min   |          Enveloppe couloir (`±X` · `Y`)          | Vitesse nominale / boost | Note de rythme / repère                                     |
| :-----: | :-------------: | :------------: | :----------------------------------------------: | :----------------------: | :---------------------------------------------------------- |
|  **I**  |     `28–36`     |    `18–26`     |              `±34 u` · `[3, 28] u`               |   `72 u/s` / `126 u/s`   | Approche océan dégagée, lecture longue portée.              |
| **II**  |     `38–48`     |    `32–44`     |             `±28 u` · `[2.5, 22] u`              |   `72 u/s` / `126 u/s`   | Ras-de-lagon & plage sable clair, esquives nerveuses.       |
| **III** |     `42–54`     |    `70–95`     | `±26 u` (crête) / `±18 u` (ravine) · `[4, 34] u` |   `72 u/s` / `126 u/s`   | Montée Bishop + **fork `v2`** (`telegraphLeadS ≥ 315 m`).   |
| **IV**  |     `46–58`     |    `40–55`     |              `±18 u` · `[3, 18] u`               |   `72 u/s` / `126 u/s`   | Tube de lave, roulis contrôlé, **zéro obstacle `< 2.0 s`**. |
|  **V**  | Boss `3` phases | Arène caldeira |              `±40 u` · `[4, 32] u`               |    Vitesse arène boss    | Sas de respiration **`2–3 s`** + puits central caldeira.    |

### Courbe de Tension Émotionnelle S4

- **Acte I (3/10)** : respiration lumineuse après S3 ; l'archipel vert émeraude et son lagon turquoise grandissent à l'horizon.
- **Acte II (5/10)** : vitesse ressentie amplifiée par le rase-mottes sur le lagon clair, l'écume et le sable blanc-doré mouillé.
- **Acte III (7/10)** : montée vertigineuse et choix tactique lisible (**fork `v2`** annoncé `telegraphLeadS ≥ 315 m`, `~4.4 s` à `72 u/s`, `~2.5 s` en boost `126 u/s`, avant la fourche).
- **Acte IV (9/10)** : claustrophobie maîtrisée, contraste thermique fort, dénivelés 3D intenses.
- **Acte V (10/10)** : ouverture brutale sur la caldeira, musique de climax et combat final `3` phases.

---

## 3. Socle Rail 3D `v2` & Contrat Déterministe (`Implémenté v0.53.1`)

Sources : [levelSchema.js](../../src/core/levelSchema.js), [v2DemoLevel.js](../../src/core/v2DemoLevel.js), [corridorSpline.js](../../src/core/corridorSpline.js), [v2RailRuntime.js](../../src/gameplay/v2RailRuntime.js), [v2RailDebugViz.js](../../src/graphics/v2RailDebugViz.js).

- **Géométrie** : spline 3D **Bishop Parallel Transport** en Float64 LUT (`0-GC` runtime) — évite les flips de Frenet dans les boucles/plongées du tunnel de lave.
- **Bifurcations `v2`** : segments hybrides (`s` + `segTimer` + `sWindow`) avec reconvergence **`C¹`**, préavis déterministe `telegraphLeadS ≥ 315 m` (`~4.4 s` à `72 u/s`, `~2.5 s` en boost `126 u/s`) et choix verrouillé à la frontière **`u = 0`**.
- **Déterminisme `IBR2`** : **`0 ULP`** sur S1–S3 ; pour `schemaVersion: 2`, les métadonnées `levelSchemaVersion: 2` et `levelHash` sont scellées dans le flux replay.
- **Outillage authoring** : visualiseur 3D lazy **`F4`** + éditeur `IB_Level_Editor` Blender (`level.patch` < `16 ms`, `task play:v2`).

|                       Tube Rail 3D Bishop (`v0.53.1`)                        |                       Fork Live en Vol Gameplay (`v0.53.1`)                        |
| :--------------------------------------------------------------------------: | :--------------------------------------------------------------------------------: |
| ![Bishop Tube V2](/images/studio-level-v2/01-v2-new-sector-bishop-tube.webp) | ![Fork Gameplay V2](/images/studio-level-v2/05-v2-live-branch-split-gameplay.webp) |

> _Captures techniques preuve moteur Rail 3D `v2` (`v0.53.1`) — pas la direction artistique finale S4._

---

## 4. Garde-Fous Level Design `v1.0.0`

- **Plancher d'altitude garanti** : utiliser systématiquement `altitudeContract.js` sur la transition Océan → Plage → Ravines (Actes I–III) afin d'éviter tout clipping ou snap brutal.
- **Clarté en courbe aveugle (Acte IV)** : aucun obstacle létal ne doit apparaître à moins de `2.0 s` de distance à vitesse Boost (`126 u/s`) en sortie de virage du tube de lave.
- **Gate Go/No-Go Vertical Slice Acte IV ([Lot D `#315`](https://github.com/yoyonel-lab/iron-bastion/issues/315))** : prototyper l'Acte IV seul (tube de lave) avec seuils **`≥ 60 FPS` soutenus `Mali-G610`**, **`1% Low ≥ 45 FPS`**, respect **`GPU_VRAM_BUDGET_MB`**, règle **`≥ 2.0 s` en courbe aveugle** et validation **confort roll** avant d'engager les `5` actes (**GO `5` actes** vs **repli : S4 en `3` actes** `Océan → Forêt+fork → Caldeira`, tube de lave reporté en `Post-1.0` — [Lot E `#316`](https://github.com/yoyonel-lab/iron-bastion/issues/316)).
- **Beat de respiration Acte IV → Acte V** : ménager un sas de **`2–3 s`** avec repère visuel fixe (puits central de la caldeira) à la sortie du tunnel avant le déclenchement du combat `Pyro-Phénix`.
- **Budget perf Mobile TBDR** : plafonner les lumières dynamiques du tube de lave (`0` `PointLight` supplémentaires en masse ; privilégier GI chaude pré-bakée + émissif analytique `pyro-unified-v1`).
