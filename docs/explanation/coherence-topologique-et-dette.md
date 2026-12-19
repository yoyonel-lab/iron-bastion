# Cohérence Topologique & Piège de la Décohérence (`IBCG` v1)

> [!NOTE] Architecture & Matrice des Couches
> Retrouvez l'explication complète des 9 couches et des flux dans [`/explanation/architecture-couches-et-communications`](/explanation/architecture-couches-et-communications) et la [`/reference/matrice-couches-et-apis`](/reference/matrice-couches-et-apis).

> Explorer la topologie réelle d'**Iron Bastion** sur `55` snapshots Git (`pre-01` `2026-11-16` → `HEAD`, `22 → 224` modules) : **[Observatoire Interactif de Cohérence Architecture](/labo/graphe-coherence-architecture)**.

---

## 1. Le Piège de la Décohérence (_The Decoherence Trap_)

Inspiré de [_The Decoherence Trap_](https://maevyn.codes/decoherence), la **décohérence architecturale** n'est pas l'usure passive du temps : c'est l'accumulation de modèles localement valides mais mutuellement incompatibles ou redondants. Elle croît **avec le taux de changement (`Δchange`)** et s'accélère quand un développeur ou un agent IA modifie un module dans un contexte local étroit sans voir le graphe global.

Trois mécanismes mathématiques issus de la simulation de Maevyn structurent le modèle `IBCG` d'Iron Bastion :

1. **Falaise de tangle (`d_eff > 7`)** — Coût cognitif de séjour sur un nœud :
   ```text
   dwell(d_eff) = (1 + d_eff / 3) × (1 + 5 × (max(0, d_eff − 7) / 6)^1.8)
   ```
   Au-delà de `7` arêtes effectives (les feuilles pures `src/core/*` avec `outDeg ≤ 1` ne comptent que leur `outDeg`), la pénalité explose de façon super-linéaire.
2. **Surtaxe de saut de paradigme (angle d'or `137.508°`)** — Coût de traversée d'une arête `(u, v)` :
   ```text
   travel(u, v) = 1.5 + (0.5 × hueDistance(layer(u), layer(v)) + 0.5 × hueDistance(paradigm(u), paradigm(v))) / 90
   ```
   Plus un appel traverse de couches (`core..app`) ou de micro-paradigmes distincts (`glsl-shader-material` vs `dom-ui-view`), plus la marche cognitive coûte cher.
3. **Taxe d'intégration globale** — Coût cumulé des paradigmes rencontrés sur une marche aléatoire déterministe :
   ```text
   integration = 1.02^(P_feature − 1) × 1.002^(P_active − 1)
   ```

---

## 2. Pipeline `IBCG` v1 & Architecture des 6 Axes Anti-Goodhart

```mermaid
flowchart LR
  SRC["src/**/*.js (AST espree)"] --> ESM["Graphe ESM + Couches (9)"]
  SRC --> IMP["Contrats Implicites (outbox, domIds, matKeys, globals)"]
  ESM --> SCC["Tarjan SCC + Fuites DAG"]
  ESM --> WALK["Marches Déterministes (Mulberry32)"]
  SCC --> GATE["Gate CI Strict (SCC=0, DAG=0)"]
  WALK --> AXES["Score C_struct (6 Axes Advisory)"]
  IMP --> AXES
  AXES --> OBS["Observatoire VitePress IBCG v1 (19.5 KiB)"]
```

### Pourquoi 6 axes (Garde-fou Loi de Goodhart) ?

Optimiser un scalaire unique en CI est dangereux : fusionner tous les fichiers en un seul monolithe ramènerait le nombre d'arêtes à `0` tout en ruinant la maintenabilité. `C_struct ∈ [-1, +1]` équilibre donc **6 axes complémentaires** (zone cible **Sweet Spot `[+0.60, +0.80]`**) :

| Axe              | Poids  | Ce qu'il mesure                                                                                               | Effet Anti-Goodhart                                                     |
| :--------------- | :----: | :------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------- |
| **`S_tangle`**   | `25 %` | Part des modules sous la falaise `d_eff ≤ 7` et sévérité de l'excès                                           | Pénalise les hubs centraux surchargés (`main.js`, `GraphicEngine.js`)   |
| **`S_walk`**     | `25 %` | Coût moyen de 200 marches aléatoires déterministes (`dwell` + `travel` + `integration`)                       | Mesure le coût réel d'exploration d'une feature par un humain ou un LLM |
| **`S_acyclic`**  | `20 %` | Absence de cycles Tarjan SCC, de violations DAG et de paires de couches bidirectionnelles                     | Maintient un flux de dépendances strict `app → … → core`                |
| **`S_mass`**     | `15 %` | Pénalité sur la masse LOC concentrée dans des fichiers **`> 600` LOC (`×1.0`)** et **`> 1 000` LOC (`×1.6`)** | **Bloque le hack « God-file »** qui tricherait sur `S_tangle`           |
| **`S_boundary`** | `10 %` | Densité des couplages implicites hors ESM (`outbox`, `domIds`, `*Mat`, `window.__*`)                          | Empêche de cacher des dépendances dans des chaînes magiques             |
| **`S_cohesion`** | `5 %`  | Part d'arêtes intra-couche / intra-paradigme                                                                  | Favorise les sous-systèmes cohérents sans interdire les façades         |

---

## 3. Étude de Cas Empirique : Premier A/B PR `#156`

Sur la base `v0.29.0`, l'analyseur `IBCG` a immédiatement isolé deux fuites structurelles invisibles aux linters locaux :

- Un **cycle 4 nœuds** (`scenery.js → materials.js → giSystem.js → giBinary.js → scenery.js`), coupé en lisant `CORRIDOR_BOUNDS` directement depuis `src/core/worldSpecs.js`.
- Une **fuite DAG `core → physics`** (`src/core/hitboxes.js → ../physics/geometry.js`), résolue et verrouillée dans `eslint.config.mjs`.

| Indicateur     | Direction | Avant (`v0.29.0`) |    Après (PR `#156`)     |       Verdict       |
| :------------- | :-------: | :---------------: | :----------------------: | :-----------------: |
| **`C_struct`** |     ↑     |     `0.0211`      | **`0.3132`** (`+0.2921`) | **Progression (+)** |
| **Cycles SCC** |     ↓     |        `1`        |         **`0`**          | **Progression (+)** |
| **Fuites DAG** |     ↓     |        `1`        |         **`0`**          | **Progression (+)** |

---

## 4. Campagne Sweet Spot (`0.0211 → 0.7081`) : Ce que la Nouvelle Architecture Apporte Concrètement

> **Synthèse d'impact (PRs #156 à #169)** : La refactorisation topologique d'**Iron Bastion** a transformé un monolithe couplé (`C_struct = 0.0211`, `walkCost = 5 272`) en un DAG strict de `9` couches étanches atteignant le **Sweet Spot** (`C_struct = 0.7081`, `walkCost = 84.55`, division par `62×` du coût de marche cognitive).

### Avant / Après en 1 phrase

De **6 fichiers géants** (`main.js` 1 367 LOC / 74 imports, `SoundEngine.js` 2 368 LOC, `materials.js`, `settingsPanel.js`, `textures.js`, `settings.js`, avec `d_eff = 21+`, cycles SCC et fuites DAG) à un **DAG strict 9 couches étanches** (`0` cycle, `0` fuite DAG, `0` couche bidirectionnelle, `0` fichier `> 1 000` LOC, `0` super-hub `d_eff ≥ 15`).

### Tableau récapitulatif Avant (`v0.29.0`) vs Après (Campagne `#156` → `#169`)

| Indicateur                          | Direction (`↑`/`↓`) | Avant (`v0.29.0`) | Après (`PR #169`) |                  Verdict                   |
| :---------------------------------- | :-----------------: | :---------------: | :---------------: | :----------------------------------------: |
| **`C_struct`**                      |         `↑`         |     `0.0211`      |     `0.7081`      |      **Progression (+)** (`+0.6870`)       |
| **`walkCost`**                      |         `↓`         |      `5 272`      |      `84.55`      |       **Progression (+)** (`-98.4%`)       |
| **`d_eff max`**                     |         `↓`         |       `21+`       |       `14`        | **Progression (+)** (`0` super-hub `≥ 15`) |
| **Cycles SCC / Fuites DAG / Bidir** |         `↓`         |   `1 / 1 / >0`    |    `0 / 0 / 0`    |            **Progression (+)**             |
| **Fichiers `> 1 000 LOC`**          |         `↓`         |        `6`        |        `0`        |            **Progression (+)**             |
| **`task verify` local** (PR `#167`) |         `↓`         |      `9m55s`      |      `2m41s`      |        **Progression (+)** (`-73%`)        |

---

### 5 Gains Concrets Expliqués Simplement pour un Humain

1. **Lecture & compréhension (`1 fichier = 1 responsabilité`)** :
   Modules plats et isolés de `200–450` LOC (`src/ui/settingsSchema.js`, `src/graphics/reliefPomShader.js`, `src/physics/enemyHitboxes.js`, `src/audio/sfxBank.js`). Fini le défilement infini dans des monolithes de 2 000+ lignes.
2. **Vitesse d'itération (Humain + LLM)** :
   Contexte LLM divisé par `3–5×`. La commande `task coherence:context -- <fichier>` fournit instantanément un pack ciblé de moins de 40 lignes. Couvrance de test unitaire à `99.24%` (lignes) / `90.39%` (branches) sur `104` tests, et exécution `task verify` accélérée de `-73%` (PR `#164`).
3. **Couplages propres & fin des « tunnels/barrels »** :
   Frontières strictes validées par ESLint et la CI (`core ↛ physics`, `ui ↛ app`, `graphics ↛ entities` via injection de dépendances dans `src/app/` + `src/core/worldSpecs.js`). Élimination totale des imports circulaires en tonneau (`waterCollar.js`, `enemyHitboxes.js` / `sceneryHitboxSpecs.js`, `keyBindings.js` / `settingsSpecs.js`).
4. **Vrais SSOT (Single Source of Truth)** :
   - `PBR_SPECS` (`sector` + `pbrPack`) combiné à `assets/textures/pbr-manifest.json` (SHA-256 CI).
   - `SETTINGS_SECTIONS` synchronisant `197/197` IDs DOM sans dérive.
   - `SECTOR_MANIFEST` + `sectorEntitiesRegistry.js` unifiant le chargement des entités.
5. **Preuves empiriques zéro régression** :
   - _3D WebGL2 / IBR2_ : `PSNR 74.97 dB` & `0 ULP` d'écart sur les replayers.
   - _Mobile ADB (Redmi Note 13 Pro+ 5G, Brave 120 Hz)_ : `30/30` cellules validées (`79.4 → 78.4 FPS` Neutre, `-23.9 MB` PSS).
   - _Desktop Vulkan (`1920×1080`)_ : `0` delta sur les `drawCalls`, `programs` et `geometries`.
   - _UI/UX E2E Chromium (Issue `#170`)_ : `0` erreur, `0` pixel de différence sur `12` états graphiques critiques.

---

## 5. Tradeoffs du Modèle & de la Refactorisation

| Gains (Ce qu'on achète)                                                                           | Prix exact payé (Ce qu'on cède)                                                                                       |
| :------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------- |
| Mesure reproductible `< 500 ms` à chaque PR sans dépendance npm externe                           | `+49` fichiers modulaires supplémentaires (`175 → 224` modules distincts à administrer)                               |
| Détection immédiate des couplages implicites (`*Mat`, `outbox`, DOM)                              | Discipline rigoureuse de synchronisation CI (`index.html` modulepreload, `sync_hitboxes`, `pbr-manifest`, ESLint DAG) |
| Historique complet `55` snapshots (`pre-01 → HEAD`) empaqueté en `19.5 KiB` (`IBCG` v1 + `CRC32`) | Léger surcoût bundle : `+3.3 KB` Brotli (`1 174.1 / 1 220 KB` budget)                                                 |

## Voir aussi

- [How-To · Remonter dans la Sweet Zone `[+0.60, +0.80]` & Évaluer une PR (`task coherence:*`)](/how-to/evaluer-coherence-pr#comment-remonter-dans-la-sweet-zone-0-60-0-80-methodes-pratiques-anti-patterns)
- [ADR-0021 · Graphe de Cohérence Topologique `IBCG`](/adr/0021-topological-coherence-graph-ibcg)
- [Labo · Observatoire Cohérence Architecture](/labo/graphe-coherence-architecture)
