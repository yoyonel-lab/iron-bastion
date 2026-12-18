# How-To : Évaluer la Cohérence Topologique d'une PR (`task coherence:*`)

Guide opérationnel pour utiliser la chaîne `IBCG` v1 avant et après chaque modification d'architecture dans `src/`, réduire les tokens exploratoires d'un agent LLM et lire le triptyque SVG `Avant | Après | Mouvements`.

---

## 1. Catalogue des 7 Tâches `Taskfile.yml`

| Commande | Rôle | Sortie |
| :--- | :--- | :--- |
| `task coherence:report` | Audit complet du graphe `src/` (`C_struct`, 6 axes, SCC, fuites DAG, top hubs `d_eff > 7`) | Markdown ou JSON (`-- --json`) |
| `task coherence:snap:pre` | Fige un snapshot topologique pré-prompt éphémère (`0` pollution Git) | `/tmp/iron-bastion-coherence-pre.json` |
| `task coherence:context -- <files>` | Génère un **Context Pack LLM ≤ 40 lignes** (voisinage 1-hop, paradigme, alertes `d_eff > 7`, couches interdites, contrats implicites) | Stdout Markdown ultra-compact |
| `task coherence:diff` | Compare l'état courant au snapshot pré-prompt (ou `origin/main` via `-- --base origin/main`) | Table A/B `↑`/`↓` + `ΔWalkCost_touched` |
| `task coherence:diff:svg` | Génère la planche SVG 3 panneaux (**AVANT \| APRÈS \| MOUVEMENTS**) | `/tmp/iron-bastion-coherence-diff.svg` |
| `task coherence:check` | Gate CI strict : échoue **uniquement** si `SCC > 0` ou `DAG_Violations > 0` (`C_struct` advisory) | Exit `0` ou `1` |
| `task coherence:history:build` | Régénère le dataset historique binaire `IBCG` v1 sur tous les tags SemVer + `HEAD` | `docs/public/data/coherence-history.bin` |

---

## 2. Protocole Pré / Post Prompt (Humain ou Agent LLM)

### Avant la première édition dans `src/`

```bash
task coherence:snap:pre
task coherence:context -- src/graphics/materials.js src/entities/scenery.js
```

Le **Context Pack** indique en `< 40` lignes :
- les imports sortants/entrants directs (`imports` / `importedBy`) ;
- les alertes actives (`TANGLE(d_eff=…)`, `HEAVY(… LOC)`, `IN_SCC_CYCLE`) ;
- les contrats implicites partagés (`outbox`, `domIds`, `matKeys`, `windowGlobals`) ;
- les couches interdites par `eslint.config.mjs` (`forbiddenLayers`).

### Après les éditions (avant commit / PR)

```bash
task coherence:check
task coherence:diff
task coherence:diff:svg
```

- Inclure la table A/B générée (`C_struct`, 6 axes, `ΔWalkCost_touched`, `Cycles_SCC`, `DAG_Violations`, `Tangle_Hubs_gt7`) dans le bilan final.
- Si un post-mortem de session est exécuté, `task postmortem` détecte automatiquement `/tmp/iron-bastion-coherence-pre.json` (ou `-- --with-coherence`) et croise la vélocité avec `ΔC_struct`.

---

## 3. Lire le Triptyque SVG & l'Observatoire Diff

La planche `/tmp/iron-bastion-coherence-diff.svg` (et le **Mode Diff / Morphing** de l'[Observatoire VitePress](/labo/graphe-coherence-architecture)) code chaque mouvement d'arête par couleur :

| Couleur / Style | Type de mouvement | Interprétation |
| :--- | :--- | :--- |
| **Vert pointillé** (`#22c55e`) | `-pruned` | Arête supprimée (détangling / coupure de fuite) |
| **Cyan** (`#38bdf8`) | `+dag-ok` | Nouvelle arête conforme au DAG et au même paradigme |
| **Violet** (`#a78bfa`) | `+cross-paradigm` | Nouvelle arête conforme au DAG mais traversant un paradigme différent (surtaxe `travel`) |
| **Orange** (`#f59e0b`) | `+violation` | Nouvelle fuite inter-couches interdite (**bloque `coherence:check`**) |
| **Rouge** (`#ff4d6d`) | `+cycle` | Nouvelle arête fermant un cycle SCC (**bloque `coherence:check`**) |

### Importer un snapshot local dans l'Observatoire

1. Produire un snapshot JSON : `task coherence:report -- --json > /tmp/snap-after.json`
2. Ouvrir **[Observatoire Cohérence Architecture](/labo/graphe-coherence-architecture)**.
3. Cliquer sur **Importer JSON** (ou glisser-déposer le fichier sur le graphe) : l'Observatoire bascule automatiquement en **Mode Diff / Morphing** face au dernier tag archivé.
