---
name: iron-bastion-project-planning
description: >-
  Guides zero-code project planning, scoping, and GitHub Epic/Sub-Issue creation in Iron Bastion
  (`yoyonel-lab/iron-bastion`, Project #1 "Road to v1.0.0" & Project #2 "Blender 5.3.0 Studio").
  Trigger whenever the user asks for project management, planning without code edits, creating an
  Issue or Epic with phased sub-issues, PERT 3-point estimation, RAID risk registers, ROI/tradeoffs
  envelopes, or GitHub Project board structuring ("gestion de projet", "planification", "créer une
  issue", "créer un epic", "découper un chantier", "0 modification de code").
---

# Iron Bastion — Project Planning, Epics & GitHub Issues

Playbook reproductible de **gestion de projet sans modification de code** : diagnostic factuel du dépôt, découpage en Epic + sous-issues natives GitHub, cadrage prévisionnel non-polluant (PERT 3-points + RAID + Enveloppe de Gains & Tradeoffs), et câblage propre dans les GitHub Projects `yoyonel-lab`.

- **Templates prêts à l'emploi & IDs exacts Project #1/#2** : lire [references/templates.md](./references/templates.md) au moment de rédiger et câbler les tickets.
- **Référence canonique** : Epic `#257` (`#260` → `#258` → `#259`) dans `yoyonel-lab/iron-bastion`.

---

## 1. Garde-Fous Non-Négociables

1. **Zéro modification de code (`READ-ONLY` sur le repo)** : ne jamais éditer `src/`, `scripts/`, `tests/`, `docs/` ou `Taskfile.yml`. Vérifier `git status --short` vide en fin de tâche.
2. **Séparation stricte Faits vs Hypothèses** :
   - **Empiriquement vérifié dans le code** : uniquement des chemins relatifs, symboles, constantes, durées FSM et tailles disque réellement lus pendant la session.
   - **Hypothèses pré-Phase 1 / Non mesuré** : toute durée live (`ms`, FPS, `p95`), charge PERT ou gain attendu doit être explicitement tagué comme prévision à recalibrer après Phase 1.
3. **Zéro chemin absolu local dans GitHub** : utiliser uniquement des chemins relatifs (`src/...`, `assets/...`), jamais de chemin machine-local ni d'URI locale.
4. **Invariants Iron Bastion dans les DoD & Risques** : inclure selon le domaine `IBR2 0 ULP`, profilage **Desktop `1920×1080` Vulkan** + **Mobile Redmi Note 13 Pro+ 5G (`com.brave.browser` `120 Hz` ADB)**, diff visuel **tri-part (`LEGACY | APRÈS | DIFF ×4`)** pour `src/graphics/`, `task verify`, et sync **Diátaxis + `README.md`**.

---

## 2. Protocole en 5 Étapes

### Étape 1 — Découverte Factuelle en Parallèle (`< 60 s`)
- **GitHub** : `gh label list`, `gh issue list --state open`, `gh issue list --state all --search "<sujet>"` (anti-doublon), `gh project list --owner yoyonel-lab`.
- **Codebase** : `rg -n` ciblé + `read_file` par tranches sur les fichiers concernés + `du -sh`/`ls -lh` sur `assets/` si pertinent.

### Étape 2 — Arbitrage de Granularité (Tradeoffs)
- **Mono-domaine (`XS`/`S`/`M`, 1 PR)** → **1 Issue autonome**.
- **Multi-domaines (`L`/`XL`)** → **`[Epic]` + `2–4` sous-issues séquentielles** :
  - **Phase 1** : fusionner *bilan statique* + *instrumentation / mesure baseline* (évite le double travail et pilote la suite par les chiffres).
  - **Phase 2** : *implémentation / réduction du plancher technique pur* (A/B isolé, zéro mélange UX).
  - **Phase 3** : *UX / intégration / scénarios adaptatifs + ADR & Diátaxis*, calibrés sur les mesures post-Phase 2.
- Si la granularité est ouverte, présenter un tableau comparatif **Tradeoffs** (gains vs coûts) avant de créer les sous-issues.

### Étape 3 — Rédaction Non-Polluante (consulter [references/templates.md](./references/templates.md))
- **`[Epic]`** : Objectif + `> [!NOTE]` rigueur factuelle → Feuille de Route & checklist → **Cadrage Prévisionnel** : `> [!TIP]` exécutif **≤ 3 lignes visibles** + `<details><summary>` replié contenant **PERT 3-points (`O/M/P`)**, **Registre RAID** et **Enveloppe de Gains (`↑`/`↓`) & Tradeoffs** → État Factuel du Code → DoD global.
- **Sous-Issue** : `Epic parent` + `Dépend de` → Objectif → Livrables en checkboxes (+ tableau Tradeoffs si arbitrages) → DoD mesurable.

### Étape 4 — Création, Anti-Race, Liaison Sub-Issues Natives & Board
- **Garde anti-race** : après toute création parallèle de sous-issues, toujours résoudre `{number, id, title}` via `gh api` **avant** de lier les sous-issues ou d'écrire les cross-références.
- Lier nativement dans l'ordre des phases via `POST repos/yoyonel-lab/iron-bastion/issues/<EPIC>/sub_issues -F sub_issue_id=<REST_ID>`.
- Ajouter Epic + sous-issues au **Project #1** (`Road to v1.0.0`) ou **Project #2** (`Blender 5.3.0 Studio`) et positionner `Status` (`Backlog`/`Todo`) + `Size`/champs (voir IDs exacts dans [references/templates.md](./references/templates.md)).

### Étape 5 — Vérification & Recalibrage Vivant
1. Vérifier l'ordre des sous-issues (`gh api .../issues/<EPIC>/sub_issues`) et `git status --short` vide.
2. Retourner un tableau récapitulatif court (`Rôle | Issue | Taille | Statut | Dépendance`).
3. À clôture de Phase 1 puis de l'Epic : conserver les prévisions PERT/ROI et ajouter **`Réel mesuré`** pour calibrer les futures estimations.
