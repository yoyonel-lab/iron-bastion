# Référence : Commandes `Taskfile.yml`

Source unique des tâches déclarées dans [Taskfile.yml](../../Taskfile.yml) (`task <cible>`). Variables globales surchargeables : `PORT=8080`, `HOST=127.0.0.1`, `OUT_DIR=/tmp/iron-bastion-e2e`, `QR_ARGS=""`.

## Exécution locale & LAN

| Commande | Description |
| :--- | :--- |
| `task` | Lister toutes les tâches disponibles (`task --list`) |
| `task play` | Démarrer le serveur HTTP local et ouvrir le jeu |
| `task bgm` | Ouvrir le lecteur audio standalone `bgm.html` (alias `music`, `soundtrack`) |
| `task serve` | Démarrer le serveur HTTP local sans ouvrir le navigateur (`HOST`, `PORT`) |
| `task serve:lan` | Servir sur le réseau local (`0.0.0.0:PORT`) avec QR-Codes LAN |
| `task qr` | Afficher les QR-Codes ASCII des endpoints de test LAN (`QR_ARGS` optionnel) |
| `task qr:prod` | Afficher les QR-Codes ASCII des endpoints HTTPS de production (`O2SWITCH_URL`) |

## Qualité, Sécurité & Hooks

| Commande | Description |
| :--- | :--- |
| `task hooks:install` | Installer le hook Git `.git/hooks/pre-commit` (`pre-commit install`) |
| `task check` | Syntaxe Node, TODO/FIXME, `gitleaks`, `sanitize_docs --check`, CDN Three.js `200` |
| `task format` / `task format:check` | Écrire ou vérifier le formatage Prettier (`./scripts/format.sh`) |
| `task lint` | Exécuter ESLint + limites de couches + SonarJS |
| `task cognitive` | Vérifier la complexité cognitive par fonction (`<= 15`) |
| `task cve` | Auditer `npm audit` (prod + dev), `OSV.dev three@0.170.0` et règles `.htaccess` |
| `task test:unit` | Tests unitaires `node --test` avec couverture `c8 >= 80 %` par fichier |
| `task test:world:invariants` | Vérifier formellement tous les invariants physiques 3D (S1/S2/S3, boss, mort/retry, photo) |
| `task test:world:diff` | Comparer les trajectoires/états 3D contre une ref Git (`BASE_REF=...`) |
| `task test:gameplay:feasibility` | Simuler un joueur humain (`220 ms` latence, vitesses réelles) sur les 3 boss (Tiers 1–3) & couloirs S1–S3 (preuve de faisabilité & TTK) |
| `task test:e2e` | Test E2E WebGL Phase 1 & Boss avec captures PNG |
| `task test:e2e:touch` | Test E2E tactile multi-touch (paysage / portrait / photo) |
| `task test:e2e:docs` | Test E2E VitePress (`dev` + `preview`) : schémas Mermaid, labos 3D, `0` erreur Vue/JS |
| `task qa` | Chaîne `format:check` + `lint` + `cognitive` + `cve` + `test:unit` |
| `task verify` | Chaîne complète `check` + `qa` + `test:gameplay:feasibility` + `test:e2e` + `test:e2e:touch` + `test:e2e:docs` |

## Documentation & Benchmarks

| Commande | Description |
| :--- | :--- |
| `task doc` | Alias `task doc:serve` (ou `task docs`) : serveur VitePress interactif |
| `task doc:privacy` | Vérifier l'absence de secrets/IP/chemins (`sanitize_docs` + `gitleaks dir .`) |
| `task doc:build` | Compiler le site statique VitePress dans `docs/.vitepress/dist` |
| `task doc:check` | `doc:privacy` + `doc:build` + scan `gitleaks` sur `docs/.vitepress/dist` |
| `task perf:mobile` | Simuler Redmi Note 13 Pro+ 5G sur workstation (CPU `4×`, DPR `3`, Vulkan + trace) |
| `task perf:adb` | Profiler en direct sur Android connecté via ADB (`--browser`, `--socket` optionnels) |
| `task perf:matrix` | Matrice complète Android + archivage SQLite + export docs anonymisé |
| `task perf:archive` | Archiver un `RUN_DIR` existant dans `benchmarks/` et exporter vers `docs/` |
| `task perf:db:rebuild` | Reconstruire `benchmarks/benchmarks.sqlite` et `benchmarks-history.json` |
| `task perf:db:status` | Afficher le résumé SQLite des campagnes archivées |
| `task st4d:extract` | Extraire le manifeste dynamique ST4D (`docs/data/st4d.constants.json`) depuis `src/` |
| `task st4d:replay` | Exécuter la ré-simulation headless 3 secteurs (`docs/public/data/st4d.telemetry.json`) |
| `task st4d:sync` | Régénérer manifeste et télémétrie ST4D (`st4d:extract` + `st4d:replay`) |

## Déploiement & Bundles IA

| Commande | Description |
| :--- | :--- |
| `task o2switch:dry-run` | Préparer/auditer (`gitleaks` repo + dist) et simuler `rsync` vers o2switch |
| `task o2switch:deploy` | `check` + déploiement atomique `releases/<ts>` + symlink + HTTP `200` |
| `task o2switch:rollback` | Basculer atomiquement le symlink o2switch vers la release précédente |
| `task o2switch:status` | Vérifier la release active et les codes HTTP sur o2switch |
| `task review:pack` | Empaqueter les diffs de branche via Repomix (`pack_review.sh`) |
| `task repo:pack` | Empaqueter le dépôt complet via Repomix (`pack_repo.sh`, alias `review:pack-all`) |
