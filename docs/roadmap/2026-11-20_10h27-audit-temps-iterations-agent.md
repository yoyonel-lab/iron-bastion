# Audit & Optimisation des Temps d'Itérations Agent

> **Date** : 2026-11-20 10:27  
> **Périmètre** : Chaîne de vérification locale (`Taskfile.yml`, `scripts/`, `GEMINI.md`)  
> **Statut** : Analyse empirique (aucun code/script modifié)

---

## 1. Matrice des Temps Empiriques (Mesurés en Terminal)

Mesures effectuées séquentiellement sur le workspace avec `date +%s%3N` (`rc=0` sur toutes les commandes) :

| Tâche | Temps Mesuré | Goulot / Périmètre Réel |
|---|---:|---|
| `task test:e2e` | **177 796 ms (~2m58s)** | 7 sessions Chrome headless + SwiftShader WebGL **séquentielles** (`r1..r6`, `rTr`) dans `scripts/e2e_verify.mjs` |
| `task qa` (`deps` parallèles) | **35 732 ms (~35.7s)** | Lance 5 tâches simultanément -> contention CPU/disque rend `qa` **1.82x plus lent** que la somme séquentielle (**19.6s**) |
| `task test:e2e:touch` | **32 288 ms (~32.3s)** | Chrome headless + SwiftShader + multi-touch CDP + paysage / portrait / photo |
| `task test:e2e:docs` | **19 245 ms (~19.2s)** | VitePress `dev` + `preview` en parallèle, 2 sessions Chrome x 10 routes |
| `task test:unit` (avec cov) | **12 599 ms (~12.6s)** | 23 fichiers `tests/*.test.mjs` ; chemin critique = `tests/st4d.test.mjs` (**12.5s** seul) |
| `node --test` (sans cov) | **13 317 ms (~13.3s)** | Confirme que le surcoût de couverture est négligeable ; `st4d.test.mjs` domine |
| `task doc:privacy` | **6 131 ms (~6.1s)** | `sanitize_docs.mjs` + `gitleaks dir .` (~5.7s) |
| `task check` | **4 618 ms (~4.6s)** | `node --check` + `gitleaks dir .` (~5.7s isolé) + `sanitize_docs` + 2x `curl` CDN |
| `task doc:build` | **3 997 ms (~4.0s)** | Build statique VitePress |
| `task st4d:extract` | **3 768 ms (~3.8s)** | Probes + scan `src/` -> `docs/data/st4d.constants.json` |
| `task st4d:replay` | **3 407 ms (~3.4s)** | Simulation headless 60Hz Secteurs 1–3 -> `docs/data/st4d.telemetry.json` |
| `task lint` | **2 569 ms (~2.6s)** | ESLint + SonarJS sur `src`, `scripts`, `tests` |
| `task format:check` | **1 672 ms (~1.7s)** | Vérification Prettier |
| `task cognitive` | **1 497 ms (~1.5s)** | **2e passe ESLint complète** sur `src/**/*.js` (`cognitive-complexity: ['warn', 0]`) |
| `task cve` | **1 236 ms (~1.2s)** | 2x `npm audit --json` + `fetch` OSV.dev + grep statique |

- **Total `task verify`** (`check` + `qa` + `test:e2e` + `test:e2e:touch` + `test:e2e:docs`) : **~269.6s (~4m 30s)** par passe.
- **Ajout `task doc:check`** (`doc:privacy` + `doc:build` + `gitleaks` sur `dist/`) : **+~15.8s**.

---

## 2. Causes Racines de la Lenteur

1. **Portail par défaut trop large (`GEMINI.md`)** : Imposer `task verify` (~4m30s) à chaque modification force 7 démarrages Chrome SwiftShader WebGL + E2E VitePress même pour des changements purs dans `src/core/`, `src/gameplay/`, `tests/` ou `docs/`.
2. **Boots Chrome séquentiels dans `test:e2e` (66% du temps de `verify`)** : `scripts/e2e_verify.mjs` exécute `for (const c of selected) await c.run()` séquentiellement (~25s x 7 = 177.8s). Le sharding `E2E_SHARD` existe déjà pour la CI (`.github/workflows/ci.yml`), mais n'est pas exploité en local. De plus, 7 processus Chrome distincts sont lancés au lieu de réutiliser 1 instance multi-onglets.
3. **Contention CPU dans `task qa` (`deps:` parallèles)** : `Taskfile.yml` lance `format:check`, `lint`, `cognitive`, `cve` et `test:unit` en parallèle. Comme `node --test` lance déjà 23 workers, ajouter 2 ESLint + Prettier + npm sature le CPU (**35.7s en parallèle vs 19.6s en séquentiel**).
4. **Chemin critique unitaire = `tests/st4d.test.mjs` (12.5s)** :
   - `ST4D extractConstants` : **5 770 ms**
   - `ST4D headlessReplay` : **5 306 ms**
   - `Frozen static enemy tubes` : **1 431 ms**
   - Les 22 autres fichiers de test (y compris les mocks Three.js ~1.5s) terminent avant `st4d.test.mjs`.
5. **Scans redondants** :
   - `gitleaks dir .` tourne **3 fois** sur `verify` + `doc:check` (`check.sh`, `doc:privacy`, `doc:check` sur `dist/`), soit **~17s** cumulées.
   - `eslint` tourne **2 fois** dans `qa` (`lint` 2.6s + `cognitive` 1.5s).
   - `cve` + `curl` CDN tournent à chaque `verify` même si `package-lock.json` et `index.html` n'ont pas changé.

---

## 3. Matrice de Vérification Ciblée par Type de Modification

| Type de Modification | Vérif Minimale Suffisante | Temps Actuel Ciblé | Lancer `verify` complet ? |
|---|---|---:|---|
| **Logique pure** (`src/core`, `src/gameplay`, `src/physics`, `src/input`, `src/audio`) | `node --test tests/<cible>.test.mjs` en boucle -> `format:check` + `lint` + `test:unit` | **~1–4s** boucle / **~17s** gate | Uniquement fin PR/jalon si `loop`/`graphics` touchés |
| **Rendu / Entités / HUD / Tactile** (`src/graphics`, `src/entities`, `src/ui`, `index.html`, `styles/`) | `format:check` + `lint` + `test:unit` + E2E ciblé (`test:e2e` OU `test:e2e:touch`) | **~50s–195s** selon E2E | Oui en fin de jalon |
| **Docs / VitePress** (`docs/`, `*.md`) | `doc:privacy` + `doc:build` + `test:e2e:docs` | **~29.4s** | Sauter `test:e2e` & `test:e2e:touch` |
| **ST4D** (`scripts/st4d/`, `ThreeSt4dViewer.vue`) | `st4d:sync` + `node --test tests/st4d.test.mjs` + `test:e2e:docs` | **~39s** | Sauter `test:e2e` & `test:e2e:touch` |
| **Dépendances / Sécurité** (`package.json`, `.htaccess`) | `check` + `cve` | **~5.8s** | Oui si code runtime impacté |

---

## 4. Leviers d'Optimisation (Classés par ROI)

1. **[ROI ÉLEVÉ : -120s] Paralléliser `e2e_verify.mjs` (ou réutiliser 1 Chrome)** : Exécuter les 3 shards (`E2E_SHARD=1/3`, `2/3`, `3/3`) en parallèle ou un pool de 3–4 instances Chrome au lieu de 7 séquentielles (**178s -> ~45–60s**).
2. **[ROI ÉLEVÉ : -16s] Supprimer la contention `deps:` dans `task qa`** : Passer `qa` en exécution séquentielle (`cmds:`) (**35.7s -> 19.6s**, prouvé empiriquement).
3. **[ROI ÉLEVÉ : -9s en boucle rapide] Séparer `test:unit:fast` vs `test:st4d`** : Exclure `tests/st4d.test.mjs` du run d'édition rapide (**12.6s -> ~3–4s**).
4. **[ROI MOYEN : -10s] Scoper `gitleaks` + `OFFLINE_AUDIT=1` en boucle locale** : `gitleaks git --staged` / `sanitize_docs.mjs` en boucle rapide ; `gitleaks dir` et `cve` / `curl` réservés à `doc:check` / pré-PR ou modif `package-lock.json`.
5. **[ROI MOYEN : -1.5s] Fusionner `cognitive` dans `lint`** : Une seule passe ESLint + SonarJS au lieu de deux.
6. **[PROCESS] Règle de vérification proportionnelle dans `GEMINI.md`** : Remplacer `task verify` systématique par un gate proportionnel au périmètre modifié (boucle rapide -> E2E/docs ciblé -> `task verify` 1 seule fois avant commit/PR).

---

## 5. Temps d'Itérations Espérés (Avant vs Après Leviers 1–6)

> **Note méthodologique** : Les temps *Avant* sont **prouvés empiriquement** (mesurés en terminal). Les temps *Après* sont **projetés** par addition des composantes mesurées hors goulots supprimés.

| Scénario d'Itération | Avant (Mesuré) | Après Leviers 1–6 (Projeté) | Gain |
|---|---:|---:|---:|
| **Boucle rapide logique pure** (`format` + `lint` + `test:unit:fast`) | 35.7s (`task qa`) | **~7–8s** | **~4.5x** |
| **Itération Docs / VitePress** (`sanitize` + `doc:build` + `e2e:docs`) | 29.4s (ou 285s si `verify`) | **~23.4s** | **~1.25x à 12x** |
| **Itération Rendu / UI + E2E ciblé** (gate + 1 E2E shardé) | 213.5s (`qa` + `e2e`) | **~62–77s** | **~2.8x à 3.4x** |
| **`task verify` complet** (1x avant commit/PR) | **269.6s (~4m 30s)** | **~95–130s (~1m 35s – 2m 10s)** | **~2.1x à 2.8x** |
| **Feature complète typique** (2 boucles édition + 1 `verify` final) | **~5m 41s** (avec `qa`) / **~13m 29s** (avec `verify`) | **~1m 50s – 2m 25s** | **~60% à 83%** |
