# Référence : Commandes `Taskfile.yml`

Source unique des **265 tâches** déclarées dans la façade [Taskfile.yml](../../Taskfile.yml) et ses **9 modules** `taskfiles/*.yml` (`includes:` avec `dir: .` et `flatten: true`).

- `task` ou `task --list` : affiche uniquement la vitrine des **61 tâches phares** (`desc:` court ≤ 110 car.).
- `task --list-all` : liste les **265 tâches appelables** (phares + avancées / CI).
- `task --summary <nom>` : affiche l'aide détaillée (Usage, Variables/Défauts, Exemples).
- `task audit:taskfile` : vérifie en CI la parité `Taskfile.yml` ↔ `taskfiles/*.yml` ↔ cette page (`0` manquante, `0` fantôme, `0` bloc shell multiligne, `0` appel shell récursif).

Variables globales surchargeables : `PORT=8080`, `HOST=127.0.0.1`, `OUT_DIR=/tmp/iron-bastion-e2e`, `QR_ARGS=""`.

```mermaid
flowchart TB
  Root["Taskfile.yml (55 L)<br/>vars globaux + default + includes (flatten: true)"]

  subgraph Modules["9 modules métier taskfiles/*.yml (265 tâches)"]
    Dev["dev.yml<br/>29 tâches · 7 phares"]
    Qa["qa.yml<br/>60 tâches · 25 phares"]
    Graphics["graphics.yml<br/>26 tâches · 1 phare"]
    Replays["replays.yml<br/>26 tâches · 5 phares"]
    Perf["perf.yml<br/>27 tâches · 5 phares"]
    Probes["probes.yml<br/>20 tâches · 0 phare"]
    Blender["blender.yml<br/>36 tâches · 4 phares"]
    Ops["ops.yml<br/>35 tâches · 10 phares"]
    Docs["docs.yml<br/>5 tâches · 3 phares"]
  end

  Gate["task audit:taskfile<br/>scripts/audit_taskfile.mjs --check<br/>(câblé dans scripts/check.sh)"]

  Root --> Dev & Qa & Graphics & Replays & Perf & Probes & Blender & Ops & Docs
  Root -.-> Gate
```

## Quickstart Dev (`task --list`)

| Besoin quotidien     | Commande                  | Rôle rapide                                                     |
| :------------------- | :------------------------ | :-------------------------------------------------------------- |
| Lister les phares    | `task`                    | Affiche les `61` tâches phares (`task --list`)                  |
| Jouer en local       | `task play`               | Jeu ISO prod (Docker PHP 8.3 + SQLite, fallback statique)       |
| Ouvrir une vue debug | `task play:debug MODE=ao` | Façade unifiée des `13` vues debug WebGL2 (`shadows`, `gi`...)  |
| Piloter le rail v2   | `task play:v2`            | Secteur vitrine `schemaVersion: 2` (Rail 3D Bishop & fourche)   |
| Boucle qualité agent | `task qa:fast`            | `check:fast` + format + lint + typecheck + `unit:fast` + topo   |
| Suite complète       | `task verify`             | Chaîne CI locale complète (auto Vulkan + E2E parallèles)        |
| Parité des bakes     | `task bake:check`         | Vérifie les `6` assets/contrats pré-bakés (hitboxes, GI/AO/tex) |
| Vérifier Taskfile    | `task audit:taskfile`     | Garde anti-dérive `Taskfile.yml` ↔ doc ↔ runtime (`--check`)    |
| Ouvrir un biome 3D   | `task blender:biome`      | Ouvre S1/S2/S3 dans Blender `5.3.0` (`SECTOR=s1\|s2\|s3\|view`) |
| Documentation locale | `task doc`                | Serveur VitePress interactif (MathJax SVG, Mermaid, Labo 3D)    |

> **Garde OOM cgroup (`scripts/oom_guard.sh`)** : `test:unit`, `doc:build`, `ao:bake` (`4G`), `verify`, `verify:ci`, `verify:cool`, `test:e2e`, `test:e2e:ui` et `test:e2e:docs` (`6G`) s'exécutent sous `systemd-run --user --scope` (`MemorySwapMax=0`, `OOMPolicy=kill`) avec fallback `NODE_OPTIONS=--max-old-space-size=...` en CI/conteneur. Surcharges : `OOM_MEMORY_MAX=8G`, `OOM_NODE_MAX_OLD_SPACE_MB=2048` ou `OOM_GUARD=0`.

---

## 1. Exécution locale, Debug & Capture (`taskfiles/dev.yml`)

`29` tâches (`7` phares, `22` avancées / CI) + `default` (`Taskfile.yml` racine).

| Commande                      | Visibilité   | Description                                                                                                                   |
| :---------------------------- | :----------- | :---------------------------------------------------------------------------------------------------------------------------- |
| `task` (`default`)            | Phare        | Lister les tâches phares (`task --list` ; `task --list-all` pour tout afficher)                                               |
| `task serve`                  | Phare        | Démarrer le serveur HTTP local sans ouvrir le navigateur (`HOST`, `PORT`)                                                     |
| `task serve:lan`              | Phare        | Servir sur le réseau local (`0.0.0.0:PORT`) avec QR-Codes LAN                                                                 |
| `task play`                   | Phare        | Lancer le jeu en local ISO prod (Docker PHP 8.3 + SQLite + Replays Cloud, fallback statique si Docker arrêté)                 |
| `task play:static`            | Phare        | Lancer le serveur HTTP statique léger sans Docker (sans API PHP/SQLite)                                                       |
| `task play:debug`             | Phare        | Ouvrir une vue debug unifiée (`MODE=ao\|aa\|shadows\|water-reflections\|ship-reflections\|clouds\|gi\|reveal\|v2`, `VAL=...`) |
| `task play:v2`                | Phare        | Piloter le secteur vitrine `schemaVersion: 2` (`?demo=v2-rail3d`, Rail 3D Bishop & fourche)                                   |
| `task play:s4`                | Phare        | Lancer le démonstrateur Sector 04 Réunion (`?demo=s4-island`, échelle `1×` ou `&s4Scale=5` clipmap GPU `2.93 m/texel`, CDLOD, HLOD flore, `F8`/`F9`) |
| `task qr`                     | Avancée / CI | Afficher les QR-Codes ASCII des endpoints LAN (`QR_ARGS="--ascii\|--invert\|--only touch\|--host <ip>"`)                      |
| `task qr:prod`                | Avancée / CI | Afficher les QR-Codes ASCII des endpoints HTTPS de production (`O2SWITCH_URL`)                                                |
| `task play:ao`                | Avancée / CI | Vue debug Ambient Occlusion en niveaux de gris (`?aoDebug=1`)                                                                 |
| `task play:aa`                | Avancée / CI | Vue debug Anti-Aliasing (`MODE=split\|edges\|spec`, défaut `split`)                                                           |
| `task play:shadows`           | Avancée / CI | Vue debug Ombres statiques (`?shadowDebug=1`)                                                                                 |
| `task play:water-reflections` | Avancée / CI | Vue debug Buffer Réflexions eau planaires (`?waterReflDebug=1`)                                                               |
| `task play:ship-reflections`  | Avancée / CI | Vue debug Reflets vaisseau (`MODE=1` Chrome, `2` Croix 2D, `3` Cube 3D englobant)                                             |
| `task play:clouds`            | Avancée / CI | Vue debug Ciel & ombres nuages océan (`MODE=1` Bandes+`±π`, `2` Masque océan, `3` Split A/B)                                  |
| `task play:water-shadows`     | Avancée / CI | Replay campagne en vue debug ombres eau (`TARGET=campaign`, `ANALYSIS=0`)                                                     |
| `task play:water-penetration` | Avancée / CI | Vue debug pénétration eau & rides analytiques (`?waterPenDebug=1`)                                                            |
| `task play:shadow-debug`      | Avancée / CI | Ouvrir le Shadow Inspector in-game `F6` (3e caméra, frustums, Depth PiP, Micro-Patchs)                                        |
| `task play:gi`                | Avancée / CI | Vue debug GI Irradiance RGB (`?giDebug=1`)                                                                                    |
| `task play:gi-debug`          | Avancée / CI | Ouvrir l'Inspecteur GI in-game `F7` (sondes 3D, `ΔE` BVH live, `uGiSliceLut`)                                                 |
| `task play:reveal`            | Avancée / CI | Inspecter les intros Boss en boucle avec slow-mo (`LEVEL=1\|2\|3`)                                                            |
| `task play:v2:debug`          | Avancée / CI | Secteur vitrine `v2` avec visualisation 3D live des trajectoires et portails (`F4` + `P` orbite)                              |
| `task bgm`                    | Avancée / CI | Ouvrir le lecteur audio standalone `bgm.html` (aliases `music`, `soundtrack`)                                                 |
| `task bgm:midi:verify`        | Avancée / CI | Vérifier l'intégrité, la synchro SSOT et le round-trip des 6 partitions `.mid` (`assets/bgm/*.mid`)                           |
| `task bgm:soundbank:pack`     | Avancée / CI | Extraire la banque orchestrale `IBSF v1` depuis `FluidR3_GM.sf2` (`ib-soundbank` Rust, fallback Python)                       |
| `task presentation`           | Avancée / CI | Ouvrir la présentation technique autonome `presentation.html` (28 slides ; aliases `slides`, `talk`)                          |
| `task adb:inspect`            | Avancée / CI | Inspecter en lecture seule les settings et l'état WebGL2 sur Android ADB                                                      |
| `task obs:check`              | Avancée / CI | Vérifier les prérequis OBS Studio (`obs`, `obs-websocket`, VA-API, X11, PipeWire, `ffmpeg`)                                   |
| `task record:run`             | Avancée / CI | Enregistrer un run live/manuel `1080p60` + audio isolé via OBS Studio (alias `play:record`)                                   |

---

## 2. Qualité, Sécurité, Cohérence & E2E (`taskfiles/qa.yml`)

`60` tâches (`25` phares, `35` avancées / CI).

| Commande                         | Visibilité   | Description                                                                                                       |
| :------------------------------- | :----------- | :---------------------------------------------------------------------------------------------------------------- |
| `task format`                    | Phare        | Formater le code JS/MJS/YAML/MD (Prettier)                                                                        |
| `task format:check`              | Phare        | Vérifier le formatage Prettier sans modifier de fichier                                                           |
| `task lint`                      | Phare        | Exécuter ESLint + frontières de couches + SonarJS                                                                 |
| `task typecheck`                 | Phare        | Vérifier les contrats JSDoc (`// @ts-check`) via `tsc -p jsconfig.json --noEmit`                                  |
| `task cve`                       | Phare        | Auditer `npm audit`, `OSV.dev three` et règles statiques                                                          |
| `task test:unit`                 | Phare        | Exécuter les tests unitaires `node --test` avec couverture `c8 >= 80 %` par fichier                               |
| `task test:e2e`                  | Phare        | Exécuter le test E2E WebGL headless (Phase 1 & Boss) avec captures PNG                                            |
| `task test:e2e:touch`            | Phare        | Exécuter le test E2E tactile multi-touch (paysage / portrait / photo)                                             |
| `task test:e2e:controls`         | Phare        | Exécuter le test E2E parité ISO contrôles (DualShock 4, Xbox, AZERTY, Souris, BT)                                 |
| `task test:e2e:s4-glsl`          | Phare        | Compiler et linker tous les shaders WebGL2 S4 en headless Chromium                                                |
| `task test:e2e:ui`               | Phare        | Exécuter le test E2E UI/UX complet (Start, F3, Replays, Pause, invariants CSS/a11y)                               |
| `task test:e2e:docs`             | Phare        | Exécuter le test E2E VitePress (`dev` + `preview` : Mermaid, labos 3D, `0` erreur)                                |
| `task audit:taskfile`            | Phare        | Verrou CI anti-dérive `Taskfile.yml` (`scripts/audit_taskfile.mjs --check`, doc 100 %, 0 inline)                  |
| `task audit:visibility:check`    | Phare        | Verrou CI PVS BVH 6/6 régimes (`--bvh --fail-on-dead --max-wall-ms 5000`)                                         |
| `task check`                     | Phare        | Syntaxe JS/Python, imports, `check_docker_nonroot`, `check_blind_sleeps`, `audit:taskfile`, `gitleaks`, CDN       |
| `task qa`                        | Phare        | Chaîne séquentielle `format:check`, `lint`, `lint:python`, `typecheck`, `cve`, PVS, `test:unit`, `audit:topology` |
| `task qa:fast`                   | Phare        | Boucle rapide agent (`check:fast`, `format:check`, `lint`, `lint:python`, `typecheck`, `unit:fast`, `topo:fast`)  |
| `task qa:rust`                   | Phare        | Chaîne QA Rust (`tools:lint`, `tools:test`, `tools:ibr2:check`, `tools:soundbank:verify`, `tools:build`)          |
| `task verify`                    | Phare        | Suite complète `check` + `qa` + faisabilité + `replay:check` + tous les E2E (auto Vulkan + parallèles)            |
| `task security:all`              | Phare        | Exécuter toute la suite sécurité locale (`shell`, `ci`, `sast`, `osv`, `taint:php`, `fuzz:js/http`, `api:audit`)  |
| `task hooks:install`             | Phare        | Installer le hook Git `.git/hooks/pre-commit` (`pre-commit install`)                                              |
| `task coherence:diff`            | Phare        | Comparer la topologie ESM vs snapshot pré-prompt ou `origin/main`                                                 |
| `task coherence:check`           | Phare        | Gate CI topologique `IBCG` (cycles `SCC = 0` & fuites `DAG = 0`)                                                  |
| `task audit:topology`            | Phare        | Audit topologique global 56 entités / 429 meshes (2-manifold, winding, BVH + ratchet)                             |
| `task ui:detect`                 | Phare        | Audit UI/UX déterministe 0-LLM (`impeccable` SHA-256, live URL + `--report-unused-ignores`, SARIF 2.1.0)          |
| `task deps:sync`                 | Avancée / CI | Synchroniser `node_modules/` et `vendor/three/.../GLTFLoader.js` avec `package-lock.json`                         |
| `task lint:python`               | Avancée / CI | Auditer et vérifier le formatage Python (`py_compile` + `ruff check/format --check`, `C90 <= 15`)                 |
| `task format:python`             | Avancée / CI | Corriger et formater automatiquement tous les scripts Python via `ruff`                                           |
| `task cognitive`                 | Avancée / CI | Vérifier la complexité cognitive par fonction (`<= 15`)                                                           |
| `task test:unit:fast`            | Avancée / CI | Tests unitaires rapides (`SKIP_SLOW_TESTS=1`, couverture `>= 80 %` vérifiée dans `test:unit`/`verify`/CI)         |
| `task test:world:invariants`     | Avancée / CI | Vérifier les invariants physiques 3D (S1/S2/S3, boss, mort/retry, photo)                                          |
| `task test:world:diff`           | Avancée / CI | Comparer bit-à-bit les positions 3D contre une ref Git (`BASE_REF=HEAD~1`)                                        |
| `task test:gameplay:feasibility` | Avancée / CI | Simuler un joueur humain (`220 ms` latence) sur les 3 boss & couloirs S1–S3 (faisabilité / TTK)                   |
| `task audit:vram`                | Avancée / CI | Audit WebGL2 GPU/VRAM par preset (alias `audit:gpu` : RT, textures, shaders, passes, 0 leak F6)                   |
| `task audit:gl-calls`            | Avancée / CI | Audit WebGL2 Vulkan headless des appels GL/frame (`?glAudit=1`, gate UBO `N2`)                                    |
| `task audit:visibility`          | Avancée / CI | Audit hybride de visibilité S1–S3 (`--bvh` analytique sur `Ω_cam` + `--gpu` ID-Buffer Vulkan)                     |
| `task check:fast`                | Avancée / CI | Variante boucle rapide de `check` (`FAST_CHECK=1`, inclut `audit:taskfile`, sans `gitleaks` ni probe CDN)         |
| `task verify:ci`                 | Avancée / CI | Reproduire la CI à l'identique (`CI=true`, `E2E_GPU=swiftshader`, `E2E_JOBS=1`)                                   |
| `task verify:cool`               | Avancée / CI | Vérification complète basse chauffe (`E2E_GPU=vulkan`, `TEST_CONCURRENCY=2`, `E2E_JOBS=1`)                        |
| `task test:e2e:telemetry`        | Avancée / CI | Suite E2E Docker `php:8.3-apache` non-root + Chrome (lint PHP, `.htaccess`, auth/CSRF, migrations, dashboard)     |
| `task test:e2e:telemetry:prod`   | Avancée / CI | Construire `dist/` (`build:prod`) et exécuter la suite E2E Docker non-root complète sur le bundle prod            |
| `task test:e2e:replays`          | Avancée / CI | Suite intégration/sécurité API replays `IBR2` (Docker PHP 8.3 non-root, quotas, soft-delete, `uid === host uid`)  |
| `task security:shell`            | Avancée / CI | Audit statique Bash (`scripts/**/*.sh`) via ShellCheck                                                            |
| `task security:ci`               | Avancée / CI | Audit sécurité des workflows GitHub Actions (`.github/`) via `zizmor`                                             |
| `task security:audit:php`        | Avancée / CI | Audit SAST Semgrep Docker non-root sur `api/` (`p/php`, `p/security-audit`, `p/owasp-top-ten`)                    |
| `task security:taint:php`        | Avancée / CI | Analyse taint PHP 8.3 sur `api/` (SQLi, XSS, Redirect, File) via `Psalm --taint-analysis`                         |
| `task security:sast`             | Avancée / CI | Audit SAST multi-langage JS + PHP (`src/`, `scripts/`, `api/`) via `Opengrep`                                     |
| `task security:osv`              | Avancée / CI | Audit SCA `package-lock.json` et `tools/Cargo.lock` contre Google OSV via `osv-scanner`                           |
| `task security:fuzz:js`          | Avancée / CI | Fuzzing property-based JS (`fast-check`) sur `IBGI v2`, settings et replays (`FUZZ_RUNS=300`)                     |
| `task security:fuzz:http`        | Avancée / CI | Fuzzing HTTP/`.htaccess`/params local Docker via `ffuf` + `SecLists` (jamais sur o2switch)                        |
| `task security:api:audit`        | Avancée / CI | Audit défensif headers, CSP, cookies, CSRF, limites HTTP & SQLite de `api/` (Docker local)                        |
| `task security:prod:tls`         | Avancée / CI | Audit passif TLS 1.2/1.3, certificat, HSTS et headers sur `O2SWITCH_URL` via `testssl.sh`                         |
| `task coherence:report`          | Avancée / CI | Analyser la cohérence topologique du graphe ESM (`C_struct` 6 axes, SCC, DAG, hubs `deg > 7`)                     |
| `task coherence:snap:pre`        | Avancée / CI | Figer un snapshot topologique pré-prompt éphémère (`/tmp/iron-bastion-coherence-pre.json`)                        |
| `task coherence:diff:svg`        | Avancée / CI | Générer la planche SVG 3 panneaux (`AVANT \| APRÈS \| MOUVEMENTS`) dans `/tmp/iron-bastion-coherence-diff.svg`    |
| `task coherence:context`         | Avancée / CI | Générer un Context Pack LLM compact (≤ 40 lignes) pour une liste de fichiers cibles                               |
| `task coherence:history:build`   | Avancée / CI | Générer l'historique topologique binaire `IBCG v1` (`docs/public/data/coherence-history.bin`)                     |
| `task audit:topology:fast`       | Avancée / CI | Audit topologique rapide Stage 0+1 sans BVH (`< 0.9 s`, ratchet câblé dans `qa:fast`)                             |
| `task audit:pacing`              | Avancée / CI | Audit déterministe `60 Hz` du pacing & rejouabilité S1–S4 (`phaseTimer` vs `worldScrollZ`, diversité)             |
| `task ui:detect:live`            | Avancée / CI | Audit UI/UX `impeccable` en mode URL live avec viewport configurable (`VIEWPORT=1280x800`)                        |

---

## 3. Graphismes, Assets Pré-Bakés & Contrats (`taskfiles/graphics.yml`)

`26` tâches (`1` phare, `25` avancées / CI).

| Commande                        | Visibilité   | Description                                                                                                                   |
| :------------------------------ | :----------- | :---------------------------------------------------------------------------------------------------------------------------- |
| `task bake:check`               | Phare        | Enchaîner les 6 contrôles CI (`hitboxes:check`, `boot:preload:check`, `gi/ao/tex/water-shadows`)                              |
| `task boot:preload:sync`        | Avancée / CI | Synchroniser `<link rel="modulepreload">` dans `index.html` depuis le graphe statique `src/main.js`                           |
| `task boot:preload:check`       | Avancée / CI | Vérifier en CI la parité zéro-dérive des `<link rel="modulepreload">`                                                         |
| `task boot:budget`              | Avancée / CI | Vérifier en CI les budgets boot (`modulepreload`, `0` import lourd, tailles chunks & binaires disque `dist/`)                 |
| `task st4d:extract`             | Avancée / CI | Extraire le manifeste dynamique ST4D vers `docs/data/st4d.constants.json`                                                     |
| `task st4d:replay`              | Avancée / CI | Ré-simuler S1/S2/S3 en headless vers `docs/public/data/st4d.telemetry.bin`                                                    |
| `task st4d:sync`                | Avancée / CI | Régénérer manifeste et télémétrie ST4D (`st4d:extract` + `st4d:replay`)                                                       |
| `task hitboxes:sync`            | Avancée / CI | Recalculer les multi-OBB (`Arwing` 14 + 10 ennemis + 12 décors + 3 boss) depuis les meshes 3D                                 |
| `task hitboxes:check`           | Avancée / CI | Vérifier en CI la parité zéro-dérive meshes 3D ↔ multi-OBB SSOT (`scripts/sync_hitboxes.mjs --check`)                         |
| `task gi:bench:placement`       | Avancée / CI | Évaluer et optimiser le placement des sondes GI `5×4×32` dans `Ω` (`SMAPE YCoCg`, `LeakP`, `Pop95`)                           |
| `task gi:bench:bvh`             | Avancée / CI | Auditer les pénétrations fines et baker GI Option A sur vrais triangles Three.js (BVH + émissifs)                             |
| `task gi:bake`                  | Avancée / CI | Pré-baker `IBGI v2` (`assets/gi/sectors.gi.bin`, S1–S3 1B+2B + `uGiSliceLut`)                                                 |
| `task gi:bake:check`            | Avancée / CI | Vérifier en CI la fraîcheur et parité hash SSOT de `assets/gi/sectors.gi.bin`                                                 |
| `task ao:bake`                  | Avancée / CI | Pré-baker les 11 atlas AO R8 lossless (`ib-ao-baker` pur-Rust) + `uv2.bin` + `bent.bin` (`4G` OOM guard)                      |
| `task ao:bake:check`            | Avancée / CI | Vérifier en CI la fraîcheur et parité hash des atlas AO, `IBUV v1` et `IBBN v1`                                               |
| `task tex:bake`                 | Avancée / CI | Pré-baker les packs `IBTX v1` lossless (`assets/textures/proc/`, `cwebp` requis en local)                                     |
| `task tex:bake:check`           | Avancée / CI | Vérifier en CI SHA-256 disque, intégrité `IBTX v1` et `rawSha256` source (zéro `cwebp` en CI)                                 |
| `task bake:water-shadows`       | Avancée / CI | Pré-baker les maps R8 (`1024×2048` WebP) d'ombres douces eau BVH multi-thread (S1–S3)                                         |
| `task bake:water-shadows:check` | Avancée / CI | Vérifier en CI la fraîcheur et parité hash des maps d'ombres douces eau R8                                                    |
| `task textures:bake`            | Avancée / CI | Télécharger les sources CC0 Poly Haven (ou miroir `assets-src-v1`) et baker les 9 sets PBR WebP (`assets/textures/`)          |
| `task textures:bake:foliage`    | Avancée / CI | Générer l'atlas botanique SDF RGBA S3 (`1024²` + `512² -lite`) via `scripts/bake_foliage_atlas.py`                            |
| `task parallax:bake`            | Avancée / CI | Générer les atlas RGBA 2.5D impostors photoréalistes (`1536×768` + `768×384 -lite`) via `scripts/bake_parallax_curtains.py`   |
| `task waterfall:bake`           | Avancée / CI | Générer les assets lazy cascade S3 (`waterfall_s3_fx.webp` & `gorge_s3_backdrop.webp`) via `scripts/bake_waterfall_assets.py` |
| `task textures:manifest`        | Avancée / CI | Régénérer hors-ligne `assets/textures/pbr-manifest.json` (`bake_pbr_textures.py --manifest-only`)                             |
| `task textures:src:mirror`      | Avancée / CI | Archiver `assets-src/textures/*/` en `.tar.zst` + `.sha256` sur la GitHub Release `assets-src-v1`                             |
| `task clouds:build`             | Avancée / CI | Régénérer les panoramas WebP 360° (`2048×512` & `1024×256 -lite`) depuis `assets-src/clouds/` (Pillow + `cwebp`)              |

---

## 4. Replays Binaires `IBR2`, Inspection & Vidéo (`taskfiles/replays.yml`)

`26` tâches (`5` phares, `21` avancées / CI).

| Commande                        | Visibilité   | Description                                                                                                          |
| :------------------------------ | :----------- | :------------------------------------------------------------------------------------------------------------------- |
| `task replay:check`             | Phare        | Vérifier en headless la conformité humaine, transitions S1–S3 et parité 100 % des replays versionnés                 |
| `task replay:last`              | Phare        | Rejouer dans le navigateur la dernière partie humaine locale (`?replay=last`, alias `play:last`)                     |
| `task replay:inspect`           | Phare        | Inspecteur CLI/TUI métier `.ibr2` (4 onglets + pivot `ksv`/`ksdump`, `VIEW=...`, `SOURCE=...`, `FILE=...`, `SECTOR`) |
| `task replay:youtube`           | Phare        | Chaîne 1 commande OBS `1080p60` → mastering `hqdn3d+libx264` → miniature → upload `yutu` (alias `youtube:publish`)   |
| `task replay:watch`             | Phare        | Lancer le jeu avec un replay 100 % et overlay SF6 `F5` (`TARGET=...`, `ANALYSIS=1\|0`, alias `play:replay`)          |
| `task replay:audit`             | Avancée / CI | Auditer l'atteignabilité 100 % humaine (ennemis, G-Rings, barbettes/générateurs boss) sur S1–S3                      |
| `task replay:solve`             | Avancée / CI | Résoudre et générer les replays humains 100 % (`replays/*.ibr2` + `replays/SUMMARY.md`)                              |
| `task replay:audit:transitions` | Avancée / CI | Auditer en headless `60 Hz` toutes les transitions FSM S1–S3 et flags binaires d'un replay `.ibr2`                   |
| `task replay:pull:prod`         | Avancée / CI | Télécharger en lecture seule `telemetry.sqlite` + tous les blobs `.ibr2` de prod o2switch dans `.telemetry/`         |
| `task replay:audit:prod`        | Avancée / CI | Exécuter `replay:pull:prod` puis auditer tous les replays prod en headless `60 Hz`                                   |
| `task replay:audit:prod:local`  | Avancée / CI | Auditer en headless `60 Hz` les replays prod déjà présents dans `.telemetry/` (sans SSH)                             |
| `task replay:verify`            | Avancée / CI | Vérifier la parité bit-à-bit Headless ↔ WebGL2 live dans Chromium (`0` diff, `0` erreur)                             |
| `task replay:verify:live`       | Avancée / CI | Prouver l'enregistrement humain → `IBR2+gzip` → reload → `0` divergence (Desktop + ADB si connecté)                  |
| `task replay:verify:audio`      | Avancée / CI | Prouver en WebAudio réel la synchro MIDI `simTime` (`0.5×`–`4×`, pause/reprise, `?replay=last`)                      |
| `task replay:verify:seek`       | Avancée / CI | Prouver les mini-checkpoints `192 o`, le seek chunké bit-à-bit et la timeline UI S1–S3                               |
| `task replay:verify:prod`       | Avancée / CI | Prouver le bundle prod `dist/`, le chunk lazy `replayBar`, VLC et import/export                                      |
| `task replay:verify:cloud`      | Avancée / CI | Prouver l'auto-upload `IBR2`, `MY REPLAYS`, thèmes HUD, Escape unwind et deep-links cloud                            |
| `task replay:verify:admin`      | Avancée / CI | Prouver le Dashboard Admin Replays + screencast MP4 Desktop (login, filtres, Watch tiers, download, CSRF)            |
| `task replay:verify:admin:adb`  | Avancée / CI | Suite `replay:verify:admin` sur Desktop Vulkan + Redmi ADB Brave `120 Hz` (double MP4)                               |
| `task replay:reference:build`   | Avancée / CI | Régénérer/vérifier l'étalon déterministe `replays/campaign.ibr2` (`15 288` ticks, S1–S3, checkpoints `192 o`)        |
| `task replay:inspect:demo`      | Avancée / CI | Ouvrir l'inspecteur TUI `IBR2` directement sur `replays/campaign.ibr2` (`VIEW=...`)                                  |
| `task replay:demo:cast`         | Avancée / CI | Enregistrer la capture terminale asciinema v2 (`docs/public/demos/ibr2-inspector-demo.cast`)                         |
| `task replay:demo:play`         | Avancée / CI | Rejouer dans le terminal la capture asciinema v2 (`SPEED=1`, via `scripts/replay_demo_render.sh`)                    |
| `task replay:demo:gif`          | Avancée / CI | Convertir la capture `.cast` en GIF animé net via `agg` (`docs/public/demos/ibr2-inspector-demo.gif`)                |
| `task replay:adb`               | Avancée / CI | Jouer et vérifier les replays 100 % sur smartphone Android via ADB (`--only sector1 --live`)                         |
| `task replay:video`             | Avancée / CI | Enregistrer une vidéo `1080p60` + audio isolé via OBS Studio d'un replay 100 %                                       |

---

## 5. Benchmarks & Matrices GPU (`taskfiles/perf.yml`)

`27` tâches (`5` phares, `22` avancées / CI).

| Commande                       | Visibilité | Description                                                                                                          |
| :----------------------------- | :--------- | :------------------------------------------------------------------------------------------------------------------- |
| `task perf:boot`               | Phare      | Profiler le démarrage, premières frames (~75) et RAM/VRAM (`CLI_ARGS="--adb --warm --dist"`)                         |
| `task perf:matrix`             | Phare      | Lancer la matrice GPU Android ADB Brave `120 Hz` (éphémère `/tmp` ; `ARCHIVE=1` pour archiver SQLite/docs)           |
| `task perf:matrix:desktop`     | Phare      | Lancer la matrice GPU Vulkan Desktop `1920×1080` (`5` presets × `6` stages ; `UNCAPPED=1`, `--compare`, `ARCHIVE=1`) |
| `task perf:s4:walkthrough`     | Phare      | Profiler le survol complet Sector 04 (`1920×1080` Vulkan, courbes GPU/CDLOD/flore SVG+PNG & contact sheet)           |
| `task perf:s4:walkthrough:adb` | Phare      | Profiler le survol complet Sector 04 sur Android ADB (`Brave 120 Hz`, Mali-G610, burst `gl.finish()` flore isolée)   |
| `task perf:water-reflections`  | Avancée / CI | Benchmark Vulkan Desktop A/B des réflexions eau (`MOBILE`..`ULTRA`)                                                  |
| `task perf:ship-reflections`   | Avancée / CI | Benchmark Vulkan Desktop A/B des reflets dynamiques 360° vaisseau                                                    |
| `task perf:gi`                 | Avancée / CI | Benchmark Vulkan Desktop A/B GI curviligne `uGiSliceLut` (`Off` / `1B` / `2B`)                                       |
| `task perf:gi:adb`             | Avancée / CI | Benchmark Mali-G610 Android ADB A/B GI curviligne `uGiSliceLut`                                                      |
| `task perf:sun`                | Avancée / CI | Benchmark Vulkan Desktop A/B optique solaire HDR (`OFF` / `DISC` / `FLARE`)                                          |
| `task perf:sun:adb`            | Avancée / CI | Benchmark Mali-G610 Android ADB A/B optique solaire HDR                                                              |
| `task perf:aa`                 | Avancée / CI | Benchmark Vulkan Desktop A/B Fused FXAA 3.11 + Specular AA                                                           |
| `task perf:aa:adb`             | Avancée / CI | Benchmark Mali-G610 Android ADB A/B Fused FXAA 3.11 + Specular AA                                                    |
| `task perf:pyro`               | Avancée / CI | Benchmark Vulkan Desktop 6 niveaux pyrotechnie volumétrique                                                          |
| `task perf:pyro:adb`           | Avancée / CI | Benchmark Mali-G610 Android ADB 6 niveaux pyrotechnie volumétrique                                                   |
| `task perf:shadow-cache`       | Avancée / CI | Mesurer la localité du cache texture L1/L2 GPU (Poisson, IGN, `DEPTH16` vs `DEPTH24`) Desktop Vulkan                 |
| `task perf:shadow-cache:adb`   | Avancée / CI | Mesurer la localité du cache texture L1/L2 GPU sur Android ADB                                                       |
| `task perf:mobile`             | Avancée / CI | Simuler la cible mobile (CPU `4×`, DPR `3×`, Vulkan GPU + CDP Trace)                                                 |
| `task perf:boot:dist`          | Avancée / CI | Profiler le boot complet sur le bundle production `dist/` (Rolldown)                                                 |
| `task perf:boot:adb`           | Avancée / CI | Profiler le boot complet sur Desktop Vulkan et Android ADB                                                           |
| `task perf:boot:prod:adb`      | Avancée / CI | Profiler le boot sur la production o2switch via Android ADB Brave `120 Hz`                                           |
| `task perf:warmup`             | Avancée / CI | Profiler la mise en régime par stage (`S1`/`S2`/`S3`) Desktop `1920×1080` Vulkan (`TTVC`, `TTSS`, Top-5)             |
| `task perf:warmup:adb`         | Avancée / CI | Profiler la mise en régime par stage (`S1`/`S2`/`S3`) sur Android ADB Brave `120 Hz` (idempotent)                    |
| `task perf:adb`                | Avancée / CI | Profiler en direct sur smartphone Android connecté via ADB (Trace GPU/CPU/Audio)                                     |
| `task perf:archive`            | Avancée / CI | Archiver un dossier `RUN_DIR` dans `benchmarks/` (SQLite + export docs anonymisé)                                    |
| `task perf:db:rebuild`         | Avancée / CI | Reconstruire `benchmarks/benchmarks.sqlite` et `docs/public/data/benchmarks-history.bin`                             |
| `task perf:db:status`          | Avancée / CI | Afficher le résumé SQLite des campagnes archivées                                                                    |

---

## 6. Sondes Formelles WebGL2 (`taskfiles/probes.yml`)

`20` tâches (`0` phare, `20` avancées / CI). Toutes masquées de `task --list` mais appelables directement et visibles dans `task --list-all`.

| Commande                         | Visibilité   | Description                                                                                            |
| :------------------------------- | :----------- | :----------------------------------------------------------------------------------------------------- |
| `task probe:water`               | Avancée / CI | Sonde WebGL2 rendu d'eau S1/S2/S3 + captures PNG                                                       |
| `task probe:water-reflections`   | Avancée / CI | Sonde WebGL2 réflexions eau planaires (`Off`/`Half`/`Full`, Photo Orbit, Debug)                        |
| `task probe:water-penetration`   | Avancée / CI | Sonde WebGL2 pénétration eau (`82°`, Stencil 1-bit, _Rooster-Tail_, rides, `?waterPenDebug=1`)         |
| `task probe:cloud-shadows`       | Avancée / CI | Sonde WebGL2 + MP4 balance ombres nuages océan S1/S2/S3 (luma soleil vs ombre)                         |
| `task probe:cloud-shadows:adb`   | Avancée / CI | Même sonde ombres nuages sur Android ADB Brave `120 Hz` (haptique off, idempotent)                     |
| `task probe:ship-reflections`    | Avancée / CI | Sonde WebGL2 + MP4 reflets dynamiques 360° vaisseau (`MOBILE 32 px`, UI, Hangar IBL, vues `1/2/3`)     |
| `task probe:ao`                  | Avancée / CI | Sonde WebGL2 Ambient Occlusion 3 couches (`Off`/`Full`/`Debug`) S1–S3                                  |
| `task probe:pom-lod`             | Avancée / CI | Sonde WebGL2 S2 Canyon POM / LOD POP (36 frames, delta luminance temporel + MP4 A/B)                   |
| `task probe:roll`                | Avancée / CI | Sonde WebGL2 inclinaison ailes (`A`/`E`), double-tap Barrel Roll, OBB & motion-vortex                  |
| `task probe:shadows`             | Avancée / CI | Sonde WebGL2 ombres statiques périodiques `355 m`, boss low-poly & Poisson IGN (`Off`/`On`/`Debug`)    |
| `task probe:shadow-transitions`  | Avancée / CI | Sonde WebGL2 transitions Ombres/AO/GI (`BOSS_APPROACH→P2`, cascade S3, swaps, retry)                   |
| `task probe:shadow-curve`        | Avancée / CI | Courbe continue pixels Lit vs Shadowed sur tout `replays/campaign.ibr2` (`262 s`) + graphe SVG         |
| `task probe:shadow-fill`         | Avancée / CI | Audit GPU du taux de remplissage des Shadow Maps Hero Focus, Boss & Static (S1–S3)                     |
| `task probe:shadows:rt`          | Avancée / CI | Ground Truth raytracé BVH 16 SPP multi-thread vs WebGL2 (métriques Frontière `±3 px`)                  |
| `task probe:shadows:rt-campaign` | Avancée / CI | Comparatif `4 Hz` BVH Raytraced Ground Truth vs WebGL2 sur `replays/campaign.ibr2` + SVG               |
| `task probe:shadows:hero`        | Avancée / CI | Sonde scoring sélection Hero Focus (A/B Legacy `+32 m` vs empreinte écran × frustum)                   |
| `task probe:shadow-inspector`    | Avancée / CI | Sonde WebGL2 Shadow Inspector `F6` (3e caméra, frustums, Depth PiP, Micro-Patchs, anti-leak)           |
| `task probe:gi`                  | Avancée / CI | Sonde WebGL2 GI curviligne `uGiSliceLut` (`Off`/`1B`/`2B`, `SSIM`/`FLIP`/`ΔE`, `F7`, anti-leak)        |
| `task probe:camera`              | Avancée / CI | Sonde WebGL2 continuité `C¹/C²` caméras Boss S1–S3, anti-clipping, warps, FOV `120 Hz`                 |
| `task probe:ui`                  | Avancée / CI | Sonde UI Design System (`17/17` tokens `:root`, contrastes WCAG, HUD `≤ 12 %`, `1600×900` & `390×844`) |

---

## 7. Blender `5.3.0` Studio (`taskfiles/blender.yml`)

`36` tâches (`4` phares, `32` avancées / CI).

| Commande                           | Visibilité   | Description                                                                                                                      |
| :--------------------------------- | :----------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `task blender:check`               | Phare        | Valider le contrat Studio (suites Node + parité biomes/VFX + `test_addon_suite.py` headless + smoke)                             |
| `task blender:studio`              | Phare        | Démarrer le Studio complet (HTTP dev + Bridge WS + Blender `5.3.0` GUI, sortie propre `exit 0`)                                  |
| `task blender:workbench`           | Phare        | Lancer le Studio Workbench 1-clic (dev + bridge + `/?studio=1&workbench=1`, 31 entités WebGL2)                                   |
| `task blender:biome`               | Phare        | Ouvrir un biome 80 % ISO dans Blender `5.3.0` (`SECTOR=s1\|s2\|s3\|view`, `BIOME=ocean\|canyon\|amazon`)                         |
| `task blender:bridge`              | Avancée / CI | Lancer le bridge WebSocket Live-Sync seul (`ws://127.0.0.1:4174`, cache `.cache/studio/`)                                        |
| `task blender:install-ext`         | Avancée / CI | Construire et installer l'extension Iron Bastion Studio dans Blender `5.3.0`                                                     |
| `task blender:textures:sync`       | Avancée / CI | Décoder les packs `IBTX` et générer `.cache/studio/textures/manifest.json` (liens PBR/AO externes)                               |
| `task blender:seed:all`            | Avancée / CI | Générer les 31 `.blend` compressés + catalogue Asset Browser (`0` image packée)                                                  |
| `task blender:export:all`          | Avancée / CI | Valider et ré-exporter en batch les 31 `.blend` vers `.cache/studio/live/*.glb`                                                  |
| `task blender:compile:meshes`      | Avancée / CI | Compiler et valider les `.glb` Studio (parité runtime, OBB, `ib-ao-baker`, topologie, VRAM, budgets)                             |
| `task blender:phase1:verify`       | Avancée / CI | Chaîne complète Phase 1 (`seed:all` → `export:all` → `compile:meshes` → `blender:check`)                                         |
| `task blender:levels:compile`      | Avancée / CI | Valider `assets/studio/levels/*.json` (`v1` & `v2`, confinement `realpath`/`O_NOFOLLOW`) et compiler `src/core/levelsBuiltin.js` |
| `task blender:levels:check`        | Avancée / CI | Vérifier en CI la parité SHA-256 `assets/studio/levels/*.json` (`v1`/`v2`) ↔ `src/core/levelsBuiltin.js`                         |
| `task blender:bake:levels`         | Avancée / CI | Pipeline complet niveaux Phase 2 (`levels:compile` → `audit:visibility:check` → `st4d:sync` → `replay:check`)                    |
| `task blender:audit:multiview`     | Avancée / CI | Rapport d'audit 4 vues (`3/4`, Front, Side, Top) des 31 `.blend` + comparatif Arwing vs WebGL2                                   |
| `task blender:phase15:e2e`         | Avancée / CI | Preuve Split-Screen E2E Phase 1.5 (Blender Material Preview + PBR/Livery/OBB \| WebGL2 Vulkan)                                   |
| `task blender:phase16:e2e`         | Avancée / CI | Preuve Split-Screen E2E Phase 1.6 (Workbench 31 entités \| Blender GUI, switch 1-clic & `Ctrl+S`)                                |
| `task blender:phase2:e2e`          | Avancée / CI | Preuve Split-Screen E2E Phase 2 (Blender GUI \| WebGL2 Vulkan, S4+ jouable, PNG + MP4)                                           |
| `task blender:phase3_level_v2:e2e` | Avancée / CI | Preuve Split-Screen E2E Phase 3 `#265` (Blender GUI Bishop v2 \| WebGL2 Vulkan F4 + Gameplay, PNG + MP4)                         |
| `task blender:biomes:compile`      | Avancée / CI | Valider `assets/studio/biomes/*.json` et compiler `src/core/biomesBuiltin.js`                                                    |
| `task blender:biomes:check`        | Avancée / CI | Vérifier en CI la parité SHA-256 `assets/studio/biomes/*.json` ↔ `src/core/biomesBuiltin.js`                                     |
| `task blender:biomes:bake`         | Avancée / CI | Baker 360° panoramas WebP (`backdrop` + `cloudSky`) depuis Blender Cycles + chaînage GI                                          |
| `task blender:biomes:view`         | Avancée / CI | Ouvrir directement un biome en mode view (`BIOME=ocean\|canyon\|amazon`, alias fonctionnel de `SECTOR=view`)                     |
| `task blender:biome:s1`            | Avancée / CI | Raccourci historique S1 Ocean (80 % ISO, 0 clic) via `scripts/studio_launch.sh`                                                  |
| `task blender:biome:s2`            | Avancée / CI | Raccourci historique S2 Red Canyon (80 % ISO, 0 clic) via `scripts/studio_launch.sh`                                             |
| `task blender:biome:s3`            | Avancée / CI | Raccourci historique S3 Guiana Amazon (80 % ISO + imposteurs, 0 clic) via `scripts/studio_launch.sh`                             |
| `task blender:biome:render`        | Avancée / CI | Rendre S1/S2/S3 en Cycles Path-Traced GI HQ headless (`OpenImageDenoise`, `BIOME`, `SAMPLES`, `RES_X`, `RES_Y`)                  |
| `task blender:phase3:e2e`          | Avancée / CI | Preuve Split-Screen E2E Phase 3 S1–S3 (Biome Studio \| WebGL2 Vulkan, PNG + MP4)                                                 |
| `task blender:vfx:compile`         | Avancée / CI | Valider `assets/studio/vfx/*.json` et compiler `src/core/vfxBuiltin.js`                                                          |
| `task blender:vfx:check`           | Avancée / CI | Vérifier en CI la parité SHA-256 `assets/studio/vfx/*.json` ↔ `src/core/vfxBuiltin.js`                                           |
| `task blender:fx:studio`           | Avancée / CI | Ouvrir Blender `5.3.0` sur l'onglet `IB FX` (FX & Post-FX Studio) avec Live-Sync + WebGL2                                        |
| `task blender:phase5:e2e`          | Avancée / CI | Preuve Split-Screen E2E Phase 5 (FX & Post-FX Studio \| WebGL2 Vulkan, PNG + MP4)                                                |
| `task blender:ui:compile`          | Avancée / CI | Valider `assets/studio/ui/*.json`, vérifier WCAG AA et compiler `styles/tokens.css` (`0` FOUC)                                   |
| `task blender:ui:check`            | Avancée / CI | Vérifier en CI la parité SHA-256 et WCAG AA `assets/studio/ui/*.json` ↔ `styles/tokens.css`                                      |
| `task blender:ui`                  | Avancée / CI | Ouvrir l'IDE 1:1 ISO `IB UI` dans Blender `5.3.0` (`61,93°` + fond HUD DOM transparent) + Web Studio Overlay                     |
| `task blender:phase6:e2e`          | Avancée / CI | Preuve Split-Screen E2E Phase 6 1:1 ISO (`Blender IB UI 61,93°` \| WebGL2 Vulkan, PNG + MP4)                                     |

---

## 8. Build Prod, Déploiement, Télémétrie & Outils Rust (`taskfiles/ops.yml`)

`35` tâches (`10` phares, `25` avancées / CI).

| Commande                        | Visibilité   | Description                                                                                            |
| :------------------------------ | :----------- | :----------------------------------------------------------------------------------------------------- |
| `task build:prod`               | Phare        | Construire le bundle production Rolldown (`.br`/`.gz`, vendor split, CSS minifié) dans `dist/`         |
| `task play:prod`                | Phare        | Construire `dist/`, lancer le serveur ISO prod (Docker PHP 8.3 + SQLite) et ouvrir le jeu              |
| `task o2switch:dry-run`         | Phare        | Simuler le déploiement statique `rsync` vers o2switch                                                  |
| `task o2switch:deploy`          | Phare        | `check` + `build:prod` + `version.json` immuable + déploiement atomique `releases/<TS>` + HTTP `200`   |
| `task o2switch:rollback`        | Phare        | Basculer atomiquement le symlink o2switch vers la release précédente                                   |
| `task o2switch:status`          | Phare        | Vérifier la release active, les codes HTTP et comparer `version.json` prod vs `HEAD`                   |
| `task version`                  | Phare        | Afficher version locale, branche, commit Git et date (`FORMAT=line\|json`)                             |
| `task release:preview`          | Phare        | Simuler le prochain bump SemVer et le `CHANGELOG.md` (`TYPE=auto\|patch\|minor\|major`, zéro écriture) |
| `task release:bump`             | Phare        | Mettre à jour `package.json`, `CHANGELOG.md` et `coherence-history.bin` sans auto-commit               |
| `task tools:build`              | Phare        | Compiler le workspace CLI Rust `tools/` en release (`ib-ibr2`, `ib-ao-baker`, `ib-poller`, etc.)       |
| `task serve:prod`               | Avancée / CI | Construire et servir `dist/` en HTTP statique local (`PORT=8080`)                                      |
| `task rpi4:sync-poller`         | Avancée / CI | Synchroniser atomiquement `scripts/rpi4_deploy_poller.py` sur le RPi4 (`py_compile` cible préalable)   |
| `task rpi4:sync-poller:rust`    | Avancée / CI | Cross-compiler `ib-poller` (`aarch64-unknown-linux-musl`) et déployer atomiquement sur RPi4            |
| `task version:prod`             | Avancée / CI | Interroger `version.json` en prod (`O2SWITCH_URL`) et comparer au `HEAD` local                         |
| `task telemetry:init-token`     | Avancée / CI | Générer ou afficher le token privé du dashboard télémétrie sur o2switch                                |
| `task telemetry:pull`           | Avancée / CI | Télécharger un snapshot cohérent (WAL backup) de `telemetry.sqlite` depuis o2switch                    |
| `task telemetry:report`         | Avancée / CI | Télécharger `telemetry.sqlite` o2switch et afficher le rapport CLI (GPU/mobile, sessions)              |
| `task telemetry:report:local`   | Avancée / CI | Afficher le rapport CLI télémétrie depuis `.telemetry/telemetry.sqlite`                                |
| `task telemetry:migrate:status` | Avancée / CI | Afficher l'état des migrations SQLite télémétrie sur o2switch                                          |
| `task telemetry:migrate`        | Avancée / CI | Appliquer les migrations SQLite en attente sur o2switch (avec backup automatique)                      |
| `task telemetry:serve`          | Avancée / CI | Lancer le dashboard + jeu en local via Docker `php:8.3-apache` non-root (`http://127.0.0.1:8088`)      |
| `task review:pack`              | Avancée / CI | Empaqueter les diffs de branche en bundle markdown via Repomix                                         |
| `task repo:pack`                | Avancée / CI | Empaqueter le dépôt complet via Repomix (alias `review:pack-all`)                                      |
| `task postmortem`               | Avancée / CI | Analyser l'efficacité agent de la dernière session AGY (`ib-postmortem` Rust, fallback Node)           |
| `task postmortem:history`       | Avancée / CI | Agréger les post-mortems multi-sessions par domaine métier (`ib-postmortem` Rust, fallback Node)       |
| `task tools:ao-baker:build`     | Avancée / CI | Compiler le baker AO pur-Rust `ib-ao-baker` en mode release optimisé                                   |
| `task tools:poller:build`       | Avancée / CI | Compiler le poller RPi4 pur-Rust `ib-poller` (`TARGET=aarch64-unknown-linux-musl` optionnel)           |
| `task tools:postmortem:build`   | Avancée / CI | Compiler l'analyseur post-mortem pur-Rust `ib-postmortem` en release                                   |
| `task tools:soundbank:build`    | Avancée / CI | Compiler l'encodeur/render audio pur-Rust `ib-soundbank` en release                                    |
| `task tools:soundbank:verify`   | Avancée / CI | Valider l'intégrité binaire et décodage ADPCM de `assets/audio/bgm-bank.ibsf.bin` via `ib-soundbank`   |
| `task tools:lint`               | Avancée / CI | Vérifier `rustfmt` et `clippy -D warnings` (`#![forbid(unsafe_code)]`) sur `tools/`                    |
| `task tools:test`               | Avancée / CI | Exécuter les tests unitaires, fuzzing et parité du workspace Rust `tools/`                             |
| `task tools:ibr2:check`         | Avancée / CI | Valider les 4 fixtures `replays/*.ibr2` via `ib-ibr2` (magic, CRC32, bornes, checkpoints `192 o`)      |
| `task tools:ibr2:bench`         | Avancée / CI | Benchmark A/B Node vs Rust `ib-ibr2` (wall-time médiane/p95 + RSS KB)                                  |
| `task tools:wave2:bench`        | Avancée / CI | Benchmark A/B Wave 2 (`ib-poller`, `ib-postmortem`, `ib-soundbank` vs Python/Node)                     |

---

## 9. Documentation VitePress (`taskfiles/docs.yml`)

`5` tâches (`3` phares, `2` avancées / CI).

| Commande                | Visibilité   | Description                                                                                   |
| :---------------------- | :----------- | :-------------------------------------------------------------------------------------------- |
| `task doc`              | Phare        | Démarrer le serveur VitePress interactif en local (aliases `docs`, `doc:serve`)               |
| `task doc:build`        | Phare        | Compiler le site statique VitePress dans `docs/.vitepress/dist` (garde OOM `4G`)              |
| `task doc:check`        | Phare        | Enchaîner `doc:privacy` + `doc:build` + scan `gitleaks` sur `docs/.vitepress/dist`            |
| `task doc:privacy`      | Avancée / CI | Vérifier l'absence de secrets/IP/chemins (`sanitize_docs` + `gitleaks` incrémental `< 0.5 s`) |
| `task doc:privacy:full` | Avancée / CI | Audit complet `gitleaks` sur tout le dépôt et `docs/.vitepress/dist`                          |
