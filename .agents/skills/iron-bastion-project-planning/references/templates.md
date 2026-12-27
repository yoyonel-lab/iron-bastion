# Templates & Référence API GitHub — Iron Bastion Project Planning

Référence chargée à la demande par [SKILL.md](../SKILL.md) lors de la rédaction d'un Epic / sous-issues et du câblage dans les GitHub Projects `yoyonel-lab`.

---

## 1. Template `[Epic]` (Formalisme PERT + RAID + Enveloppe ROI non-polluant)

```markdown
## Objectif (`<Axe 1>` + `<Axe 2>`)

<Problème factuel et résultat visé en 2–4 phrases max.>

> [!NOTE]
> **Rigueur factuelle** : l'inventaire technique ci-dessous est issu de l'inspection directe de `src/` et `assets/` (`Empiriquement vérifié dans le code`). Les métriques live (`<métriques>`) restent **`Non mesurées`** à ce stade et seront établies en **Phase 1 (#<P1>)**.

---

## Feuille de Route (Phases Séquentielles)

| Phase       | Issue | Périmètre                                             | Dépendance | Taille | Statut    |
| :---------- | :---- | :---------------------------------------------------- | :--------- | :----: | :-------- |
| **Phase 1** | #<P1> | Instrumentation, baseline chiffrée & bilan exhaustif  | —          |  `M`   | `Backlog` |
| **Phase 2** | #<P2> | Optimisations / implémentation cœur technique         | #<P1>      |  `L`   | `Backlog` |
| **Phase 3** | #<P3> | Intégration UX / scénarios adaptatifs, ADR & Diátaxis | #<P2>      |  `M`   | `Backlog` |

### Checklist d'avancement Epic

- [ ] **Phase 1 (#<P1>)** — <livrable clé mesurable>
- [ ] **Phase 2 (#<P2>)** — <livrable clé mesurable>
- [ ] **Phase 3 (#<P3>)** — <livrable clé mesurable>

---

## Cadrage Prévisionnel — Estimation, Risques & ROI _(Hypothèses pré-Phase 1)_

> [!TIP]
> **Synthèse décisionnelle (à recalibrer après #<P1>)** : charge médiane **`~<M> jours`** (`<O> j` optimiste / `<P> j` pessimiste) · probabilité de réussite **`~<XX–YY> %`** · gain cible principal : **`<cible chiffrée + tradeoff clé>`**.

<details>
<summary><strong>Déplier l'analyse complète : Estimation PERT 3-points, Registre des Risques (RAID) & Enveloppe de Gains / Tradeoffs</strong></summary>

### 1. Estimation 3-Points (PERT) _(DoD Iron Bastion complet inclus)_

| Phase                    | Optimiste (`O`) | Médian (`M`) | Pessimiste (`P`) | Facteur de variance principal      |
| :----------------------- | :-------------: | :----------: | :--------------: | :--------------------------------- |
| **Phase 1 (#<P1>)**      |     `... j`     |   `... j`    |     `... j`      | ...                                |
| **Phase 2 (#<P2>)**      |     `... j`     |   `... j`    |     `... j`      | ...                                |
| **Phase 3 (#<P3>)**      |     `... j`     |   `... j`    |     `... j`      | ...                                |
| **Total Epic `#<EPIC>`** |  **`~... j`**   | **`~... j`** |   **`~... j`**   | _(à confronter au réel à clôture)_ |

### 2. Registre des Risques & Parades (RAID)

|   #    | Risque |       Probabilité       |          Impact          | Stratégie de mitigation |
| :----: | :----- | :---------------------: | :----------------------: | :---------------------- |
| **R1** | ...    | Haute / Moyenne / Basse | Bloquant / Élevé / Moyen | ...                     |

### 3. Enveloppe de Gains Espérés & Tradeoffs _(Projections pré-Phase 1)_

| Métrique                    |   Dir.    | Au pire _(plancher)_ | Modéré _(cible)_ | Au mieux _(optimal)_ |
| :-------------------------- | :-------: | :------------------- | :--------------- | :------------------- |
| `<Métrique 1>`              | `↓` / `↑` | ...                  | **...**          | ...                  |
| **Tradeoff / Coût accepté** |     —     | ...                  | ...              | ...                  |

</details>

---

## État Factuel Initial du Code

<Tableau sourcé avec chemins relatifs `src/...`, constantes réelles, tailles disque, contraintes IBR2 / VRAM / ESLint.>

---

## Critères de Sortie Globaux de l'Epic

- [ ] Toutes les phases (#<P1>..#<PN>) livrées et fermées avec preuves empiriques Desktop (`1920×1080` Vulkan) + Mobile (`Redmi Note 13 Pro+ 5G`, Brave `120 Hz` ADB).
- [ ] Gains prouvés A/B (`↑`/`↓` + verdict), `0 ULP` IBR2, diff tri-part (si `src/graphics/`), `task verify` + docs Diátaxis verts.
```

---

## 2. Template Sous-Issue (`[<Domaine>][Phase N] ...`)

```markdown
> **Epic parent** : #<EPIC>  
> **Dépend de** : #<PREV> — Phase N-1 _(omettre sur Phase 1)_

## Objectif (`<Axes>`)

<But précis, borné et vérifiable.>

---

## 1. Livrables

- [ ] ...
- [ ] ...

_(Si arbitrages d'architecture/UX : ajouter un tableau **Scénario | Gains | Coût / Tradeoffs | Impact IBR2**.)_

---

## 2. Critères de Sortie (DoD)

- [ ] Preuves empiriques A/B (Desktop `1920×1080` Vulkan + Mobile Brave `120 Hz` ADB si applicable) avec direction optimale (`↑`/`↓`) & verdict.
- [ ] Déterminisme IBR2 (`0 ULP`), non-régression visuelle (diff tri-part si `src/graphics/`), `task verify` vert.
- [ ] Synchronisation Diátaxis (`docs/adr/`, `docs/explanation/`, `docs/reference/`, `docs/how-to/`) + `README.md` si applicable.
```

---

## 3. IDs GitHub Projects `yoyonel-lab` (vérifiés via `gh project field-list`)

> Re-vérifier avec `gh project field-list <N> --owner yoyonel-lab --format json` si un champ a évolué.

### Project #1 — `Road to v1.0.0` (`PVT_kwDOEwM6NM4Bvj3V`)

- **Status** (`PVTSSF_lADOEwM6NM4Bvj3VzhtjqeQ`) :
  - `Backlog`: `f75ad846` · `Ready`: `e18bf179` · `In progress`: `47fc9ee4` · `In review`: `aba860b9` · `Done`: `98236657`
- **Size** (`PVTSSF_lADOEwM6NM4Bvj3Vzhtjqpk`) :
  - `XS`: `911790be` · `S`: `b277fb01` · `M`: `86db8eb3` · `L`: `853c8207` · `XL`: `2d0801e2`

### Project #2 — `Iron Bastion — Blender 5.3.0 Studio` (`PVT_kwDOEwM6NM4Bw6zS`)

- **Status** (`PVTSSF_lADOEwM6NM4Bw6zSzhu1KnM`) :
  - `Todo`: `f75ad846` · `In Progress`: `47fc9ee4` · `Done`: `98236657`
- **Phase** (`PVTSSF_lADOEwM6NM4Bw6zSzhu1KpA`) :
  - `Epic`: `57400956` · `Phase 0`: `33018a4b` · `Phase 0.5 Gate`: `e60bf323` · `Phase 1`: `166215c2` · `Phase 2`: `3badee87` · `Phase 3`: `36ef19d5` · `Phase 4`: `3b36060d` · `Phase 5`: `b5ec0eab` · `Phase 6`: `cd7102b7` · `Phase 7`: `fa9e8332`
- **Priority** (`PVTSSF_lADOEwM6NM4Bw6zSzhu1Kts`) :
  - `P0 Critical`: `80b6d609` · `P1 High`: `1d3bb0f9` · `P2 Medium`: `365bcb7b`
- **Risk** (`PVTSSF_lADOEwM6NM4Bw6zSzhu1Kuo`) :
  - `High`: `89e5b9a5` · `Medium`: `2111bb22` · `Low`: `084a5f4d`

---

## 4. Commandes `gh` Canoniques (Anti-Race, Sub-Issues Natives & Board)

> **Garde-fous CLI `gh`** :
>
> - Toujours passer les corps Markdown via `--body-file - <<'EOF'` (**heredoc single-quoted** — jamais `<<EOF` non quoté) pour éviter l'expansion shell de `$HOME` (fuite de chemin absolu local) et des backticks.
> - Pour éditer une Pull Request, préférer `gh api -X PATCH repos/yoyonel-lab/iron-bastion/pulls/<PR> -f title="..." -f body="$BODY"` à `gh pr edit` (cassé par la dépréciation GraphQL `repository.pullRequest.projectCards`).
> - Après création/édition, vérifier `0` fuite de chemin local : `gh api repos/yoyonel-lab/iron-bastion/issues/<N> --jq '.body | test("/(home|Users)/|file:[/]{2}")'` → `false`.

```bash
# 1. Résoudre {number, id, title} après création (obligatoire si créations parallèles)
for n in <N1> <N2> <N3>; do
  gh api "repos/yoyonel-lab/iron-bastion/issues/$n" --jq '{number, id, title}'
done

# 2. Lier les sous-issues natives dans l'ordre exact des phases (REST id, pas GraphQL node_id)
gh api -X POST "repos/yoyonel-lab/iron-bastion/issues/<EPIC_NUM>/sub_issues" -F sub_issue_id=<P1_REST_ID>
gh api -X POST "repos/yoyonel-lab/iron-bastion/issues/<EPIC_NUM>/sub_issues" -F sub_issue_id=<P2_REST_ID>
gh api -X POST "repos/yoyonel-lab/iron-bastion/issues/<EPIC_NUM>/sub_issues" -F sub_issue_id=<P3_REST_ID>

# 3. Ajouter au Project #1 et poser Status=Backlog + Size
IID=$(gh project item-add 1 --owner yoyonel-lab \
  --url "https://github.com/yoyonel-lab/iron-bastion/issues/<NUM>" --format json \
  | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")
gh project item-edit --project-id PVT_kwDOEwM6NM4Bvj3V --id "$IID" \
  --field-id PVTSSF_lADOEwM6NM4Bvj3VzhtjqeQ --single-select-option-id f75ad846
gh project item-edit --project-id PVT_kwDOEwM6NM4Bvj3V --id "$IID" \
  --field-id PVTSSF_lADOEwM6NM4Bvj3Vzhtjqpk --single-select-option-id <SIZE_OPT_ID>

# 4. Vérification finale (ordre sub-issues + arbre git propre)
gh api "repos/yoyonel-lab/iron-bastion/issues/<EPIC_NUM>/sub_issues" --jq '.[] | "#\(.number) \(.title)"'
git status --short
```
