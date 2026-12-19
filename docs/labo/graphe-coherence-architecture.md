# Labo Architecture : Observatoire de Cohérence Topologique (`IBCG` v1)

Explorateur interactif du graphe de dépendances ESM d'**Iron Bastion** sur l'ensemble de son historique Git (**`pre-01` `2026-11-16` → `HEAD`, tous tags SemVer**), chargé en flux binaire gzippé `IBCG` v1 (`docs/public/data/coherence-history.bin`, régénéré automatiquement à chaque release via `task coherence:history:build`, `0` dépendance externe).

<ClientOnly>
  <CoherenceGraphViewer />
</ClientOnly>

## Capacités de l'Observatoire

| Fonctionnalité                              | Description                                                                                                                                                                                                                                                               |
| :------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Layout Organique vs Stratifié 9 Couches** | Vue force-directed déterministe (esthétique _The Decoherence Trap_) ou bandes DAG `core → app` alignées sur `coherence_svg.mjs`.                                                                                                                                          |
| **Double Lentille Couleur**                 | Bascule instantanée entre **9 Couches Architecture** (`core..app`) et **9 Micro-Paradigmes** (`pure-math-spec`, `glsl-shader-material`, `binary-codec`, etc., teintes séparées par angle d'or `137.508°`).                                                                |
| **Contrats Implicites**                     | Superposition des couplages hors ESM : `outbox`, `domIds`, `matKeys` (`*Mat`), `windowGlobals`.                                                                                                                                                                           |
| **Timeline Multi-Tags & Sweet Spot**        | Curseur temporel (`pre-01` → `HEAD`) + lecture animée (physique ressorts 60 fps + ondes d'impact) + courbe `C_struct(tag)` (`Zoom auto` / `[-1, +1]`) avec bande verte **Sweet Spot `[+0.60, +0.80]`**.                                                                   |
| **Mode Diff / Morphing & Import JSON**      | Comparaison animée entre deux tags Git OU import glisser-déposer d'un snapshot local (`task coherence:snap:pre` / `task coherence:report -- --json`) : `-pruned` (vert pointillé), `+dag-ok` (cyan), `+cross-paradigm` (violet), `+violation` (orange), `+cycle` (rouge). |

## Références associées

- [ADR-0021 · Graphe de Cohérence Topologique `IBCG`](/adr/0021-topological-coherence-graph-ibcg)
- [Explication · Cohérence Topologique & Piège de la Décohérence](/explanation/coherence-topologique-et-dette)
- [How-To · Évaluer la Cohérence d'une PR (`task coherence:*`)](/how-to/evaluer-coherence-pr)
