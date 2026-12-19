# ADR-0021 · Graphe de Cohérence Topologique (`IBCG` v1), Gate CI Anti-Goodhart & Observatoire VitePress

- **Statut** : Accepté
- **Date** : 2026-12-18
- **Issue / PRs** : `#155` (PR 1 `#156` Socle AST/CI + PR 2 Observatoire `IBCG` v1, Diátaxis & `postmortem`)
- **Portée** : `scripts/lib/coherence_analyzer.mjs`, `scripts/lib/coherence_svg.mjs`, `scripts/coherence_graph.mjs`, `scripts/build_coherence_history.mjs`, `docs/.vitepress/theme/utils/coherenceHistoryCodec.js`, `docs/.vitepress/theme/components/CoherenceGraphViewer.vue`, `eslint.config.mjs`, `Taskfile.yml`, `.github/workflows/ci.yml`

---

## 1. Contexte & Problème Empirique

À mesure qu'**Iron Bastion** a franchi **`175` modules / `~59 166` LOC** en `src/`, les règles `eslint.config.mjs` par répertoire ne suffisaient plus à détecter deux dérives silencieuses accélérées par les itérations rapides :

1. **Cycle inter-couches 4 nœuds (SCC)** actif : `scenery.js → materials.js → giSystem.js → giBinary.js → scenery.js` (import direct de `CORRIDOR_MIN_Z/MAX_Z/SPAN` depuis `entities/scenery.js` au lieu de `core/worldSpecs.js`).
2. **Fuite DAG `core → physics`** active : `src/core/hitboxes.js` importait `../physics/geometry.js` (`../physics/*` absent de `no-restricted-imports` sur `src/core`).
3. **Surcharge de hubs (`d_eff > 7`)** : `59 / 175` modules dépassaient la falaise de tangle (`d_eff > 7`, modèle _The Decoherence Trap_), tandis que des contrats implicites (`outbox`, `domIds`, `*Mat`, `window.__*`) échappaient à l'arbre ESM.

Sans mesure topologique objective avant/après chaque prompt ou PR, toute campagne de refactoring (`#145`–`#151`) risquait de créer de nouveaux cycles ou d'exploser le fan-out en croyant alléger un fichier.

---

## 2. Options Évaluées & Arbitrage (Tradeoffs)

| Option                                                                                                      | Ce qu'on achète (Gains)                                                                                                                               | Prix payé (Coûts & Limites)                                                                                                         |  Verdict   |
| :---------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- | :--------: |
| **A. Dépendance tierce** (`dependency-cruiser` / `madge` + Graphviz)                                        | Règles prêtes à l'emploi                                                                                                                              | `+40–80` paquets npm, aucun modèle _walk-cost_ / micro-paradigmes, pas de pack LLM ≤ 40 lignes ni historique binaire VitePress      |   Rejeté   |
| **B. Gate CI sur seuil scalaire `C_struct`**                                                                | Un seul nombre bloquant en CI                                                                                                                         | **Vulnérable à la loi de Goodhart** : fusionner des fichiers en God-files réduit les arêtes à `0` tout en détruisant l'architecture |   Rejeté   |
| **C. Analyseur AST `espree` natif (`IBCG` v1) + Gate strict SCC/DAG + `C_struct` 6 axes advisory (Retenu)** | **`0` dep npm**, exécution `< 500 ms`, Context Pack LLM ≤ 40 lignes, SVG 3 panneaux, historique 55 snapshots `16.5 KiB` gzippé, Observatoire Canvas2D | Table heuristique des 9 micro-paradigmes à maintenir ; `~1 100` LOC d'outillage + viewer sous couverture `≥ 80 %`                   | **Retenu** |

---

## 3. Décision & Architecture Retenue

1. **Analyseur AST & Modèle 6 Axes (`scripts/lib/coherence_analyzer.mjs`)** :
   - Parse 100 % des modules `src/**/*.js` via `espree` (déjà présent), résout le graphe ESM, détecte les composantes fortement connexes (Tarjan SCC), les violations DAG `FORBIDDEN_LAYER_EDGES`, les paires de couches bidirectionnelles et 4 canaux de couplage implicite (`outbox`, `domIds`, `matKeys`, `windowGlobals`).
   - Calcule `C_struct ∈ [-1, +1]` combinant **6 axes anti-Goodhart** : `S_tangle` (`25 %`), `S_walk` (`25 %`), `S_acyclic` (`20 %`), `S_mass` (`15 %`, pénalise les monolithes `> 600` LOC `×1.0` et `> 1 000` LOC `×1.6`), `S_boundary` (`10 %`), `S_cohesion` (`5 %`).
2. **Gate CI Anti-Goodhart (`task coherence:check`)** :
   - Branché dans `.github/workflows/ci.yml` (`qa-static`).
   - **Échoue uniquement** sur `SCC > 0` (cycle) ou `DAG_Violations > 0` (fuite inter-couches). `C_struct` et `ΔWalkCost_touched` restent **advisory** (affichés en bilan A/B).
3. **Format Binaire Historique `IBCG` v1 (`docs/public/data/coherence-history.bin`)** :
   - Clone strict du patron `IBBH` v1 (`ADR-0013`) : Magic `'IBCG'` LE (`0x47434249`), version `1`, header `12` octets, `CRC32` IEEE-802.3, JSON minifié indexé par tables de chaînes et gzippé niveau 9 (`55` snapshots `pre-01` `2026-11-16` → `HEAD`, `22 → 175` modules = **`16 914` o / `16.5 KiB`**).
   - Chargement lazy dans l'Observatoire VitePress [`CoherenceGraphViewer.vue`](../labo/graphe-coherence-architecture.md) (Canvas2D sombre HiDPI, 0 lib externe).
4. **Couplage Vélocité ↔ Cohérence (`scripts/postmortem.mjs`)** :
   - Croise les KPIs de vitesse agent (`TTFF`, `TTFE`, `edits`) avec `ΔC_struct` si un snapshot pré-prompt existe ou via `--with-coherence`, signalant toute « vitesse empruntée à la décohérence » (`ΔC_struct < -0.02`).

---

## 4. Résultats Empiriques Mesurés (PR #156 — Premier A/B du Système sur Lui-Même)

Suppression chirurgicale du cycle 4 nœuds (`CORRIDOR_BOUNDS` lu depuis `src/core/worldSpecs.js`) et de la fuite `core/hitboxes.js → physics/geometry.js` (+ durcissement `eslint.config.mjs`) :

| Métrique                                                 | Direction |  Avant (`v0.29.0`)   |      Après (PR `#156`)      |      Delta       |       Verdict       |
| :------------------------------------------------------- | :-------: | :------------------: | :-------------------------: | :--------------: | :-----------------: |
| **`C_struct` (6 axes)**                                  |     ↑     |       `0.0211`       |        **`0.3132`**         |  **`+0.2921`**   | **Progression (+)** |
| **Cycles SCC**                                           |     ↓     |    `1` (4 nœuds)     |           **`0`**           |     **`-1`**     | **Progression (+)** |
| **Fuites DAG**                                           |     ↓     | `1` (`core→physics`) |           **`0`**           |     **`-1`**     | **Progression (+)** |
| **Poids binaire `coherence-history.bin` (55 snapshots)** |     ↓     |          —           | **`16.5 KiB`** (`16 914` o) | Cible `< 40 KiB` | **Progression (+)** |
| **Dépendances npm ajoutées**                             |     ↓     |         `0`          |           **`0`**           |       `0`        |   **Neutre (=)**    |

---

## 5. Invariants & Suivi

- `task coherence:check` obligatoire dans `qa-static` (CI GitHub Actions) et `task verify`.
- Protocole pré/post prompt (`task coherence:snap:pre` → `task coherence:context -- <files>` → `task coherence:diff` / `task coherence:diff:svg`) inscrit dans `GEMINI.md`.
- Couverture unitaire `≥ 80 %` lignes/branches/fonctions sur `coherence_analyzer.mjs`, `coherence_svg.mjs`, `coherence_graph.mjs`, `coherenceHistoryCodec.js` et `build_coherence_history.mjs`.
