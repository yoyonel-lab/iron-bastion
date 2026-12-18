# Cohérence Topologique & Piège de la Décohérence (`IBCG` v1)

> Explorer la topologie réelle d'**Iron Bastion** sur `55` snapshots Git (`pre-01` `2026-11-16` → `HEAD`, `22 → 175` modules) : **[Observatoire Interactif de Cohérence Architecture](/labo/graphe-coherence-architecture)**.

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
  AXES --> OBS["Observatoire VitePress IBCG v1 (16.5 KiB)"]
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

## 4. Tradeoffs du Modèle

| Gains (Ce qu'on achète)                                                                         | Coûts & Limites (Ce qu'on cède)                                                                                |
| :---------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- |
| Mesure reproductible `< 500 ms` à chaque PR sans dépendance npm externe                         | Les poids des 6 axes sont conventionnels : seule la **tendance `ΔC_struct` + les 6 axes + le graphe** font foi |
| Détection immédiate des couplages implicites (`*Mat`, `outbox`, DOM)                            | La lentille Micro-Paradigmes repose sur une heuristique AST/nommage à ajuster si un nouveau paradigme apparaît |
| Historique complet 55 snapshots (`pre-01 → HEAD`) empaqueté en `16.5 KiB` (`IBCG` v1 + `CRC32`) | Nécessite de relancer `task coherence:history:build` lors des releases majeures pour enrichir la timeline      |

## Voir aussi

- [How-To · Remonter dans la Sweet Zone `[+0.60, +0.80]` & Évaluer une PR (`task coherence:*`)](/how-to/evaluer-coherence-pr#comment-remonter-dans-la-sweet-zone-0-60-0-80-methodes-pratiques-anti-patterns)
- [ADR-0021 · Graphe de Cohérence Topologique `IBCG`](/adr/0021-topological-coherence-graph-ibcg)
- [Labo · Observatoire Cohérence Architecture](/labo/graphe-coherence-architecture)
