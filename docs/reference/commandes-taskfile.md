# Référence : Commandes `Taskfile.yml`

Source unique des tâches déclarées dans [Taskfile.yml](../../Taskfile.yml) (`task <cible>`). Variables globales surchargeables : `PORT=8080`, `HOST=127.0.0.1`, `OUT_DIR=/tmp/iron-bastion-e2e`, `QR_ARGS=""`.

## Exécution locale & LAN

| Commande                      | Description                                                                                                                                   |
| :---------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `task`                        | Lister toutes les tâches disponibles (`task --list`)                                                                                          |
| `task play`                   | Démarrer le serveur HTTP local et ouvrir le jeu                                                                                               |
| `task play:ao`                | Lancer le jeu directement en vue Debug Ambient Occlusion (`?aoDebug=1`, niveaux de gris purs)                                                 |
| `task play:aa`                | Lancer le jeu en vue Debug Anti-Aliasing (`MODE=split\|edges\|spec`, défaut `split`, `?aaDebug=...`)                                          |
| `task play:shadows`           | Lancer le jeu directement en vue Debug Ombres Statiques (`?shadowDebug=1`, masque d'ombres pur)                                               |
| `task play:water-reflections` | Lancer le jeu en vue Debug Buffer Réflexions Eau Planaires (`?waterReflDebug=1`)                                                              |
| `task play:water-penetration` | Lancer le jeu en vue Debug Pénétration Eau & Rides analytiques (`?waterPenDebug=1`)                                                           |
| `task play:shadow-debug`      | Ouvrir le Shadow Inspector in-game `F6` (`?shadowInspector=1&noattract=1`, horloge, 3e caméra, frustums, Depth PiP & Micro-Patchs fullscreen) |
| `task play:gi`                | Lancer le jeu directement en vue Debug GI Irradiance RGB (`?giDebug=1`)                                                                       |
| `task play:gi-debug`          | Ouvrir l'Inspecteur GI in-game `F7` (`?giInspector=1&noattract=1`, sondes 3D, `ΔE` BVH live, vues debug `uGiSliceLut`)                        |
| `task play:reveal`            | Inspecter les intros Boss en boucle avec slow-mo et comparateur Legacy/Ingress (`LEVEL=1\|2\|3`)                                              |
| `task bgm`                    | Ouvrir le lecteur audio standalone `bgm.html` (alias `music`, `soundtrack`)                                                                   |
| `task presentation`           | Ouvrir la présentation technique autonome `presentation.html` (28 slides, alias `slides`, `talk`)                                             |
| `task serve`                  | Démarrer le serveur HTTP local sans ouvrir le navigateur (`HOST`, `PORT`)                                                                     |
| `task serve:lan`              | Servir sur le réseau local (`0.0.0.0:PORT`) avec QR-Codes LAN                                                                                 |
| `task qr`                     | Afficher les QR-Codes ASCII des endpoints de test LAN (`QR_ARGS` optionnel)                                                                   |
| `task qr:prod`                | Afficher les QR-Codes ASCII des endpoints HTTPS de production (`O2SWITCH_URL`)                                                                |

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
| `task replay:audit` | Auditer formellement l'atteignabilité 100 % humaine (ennemis, G-Rings, barbettes/générateurs boss) sur S1–S3 |
| `task replay:solve` | Résoudre et générer les replays humains 100 % (`replays/*.replay.json` + `replays/SUMMARY.md`) |
| `task replay:check` | Vérifier en headless la conformité humaine et la parité 100 % des replays versionnés |
| `task replay:verify` | Vérifier la parité bit-à-bit Headless ↔ WebGL2 live dans Chromium (`0` diff, `0` erreur) |
| `task replay:verify:live` | Prouver en WebGL2 live (+ Redmi ADB Brave 120 Hz ISO `HIGH` si connecté) l'enregistrement humain → binaire `IBR2+gzip` → reload → `0` divergence (`MODE=all\|human\|campaign\|cross-device`) |
| `task replay:verify:audio` | Prouver en WebAudio réel (Desktop Vulkan + Redmi Brave 120 Hz ISO `HIGH` si connecté) la synchro MIDI `simTime` (pause/reprise, `0.5×`/`1×`/`2×`/`4×`, preload S2, `?replay=last`) |
| `task replay:verify:seek` | Prouver les mini-checkpoints secteur (`192 o < 200 o`), le seek chunké bit-à-bit, la timeline UI (`S1/S2/S3`, scrubber, `.ibr2`) et les gains A/B (Desktop Vulkan + Redmi Brave 120 Hz ISO `HIGH`) |
| `task replay:verify:prod` | Prouver le bundle prod Rolldown (`dist/`), le chunk lazy `replayBar`, le lecteur VLC et l'UI menus/export/import (Desktop Vulkan + Redmi Brave 120 Hz ISO `HIGH`) |
| `task replay:last` | Rejouer dans le navigateur la dernière partie humaine enregistrée localement (`?replay=last`, alias `play:last`) |
| `task replay:inspect` | Inspecteur CLI/TUI métier `.ibr2` (zéro dépendance, extraction lecture seule Brave/Chrome/Chromium LevelDB ou `FILE=...`, 4 onglets : Synthèse, Timeline/Sparklines synchronisées + Hex SoA, Checkpoints `192 o` + `Δ` + Hex 4 blocs, Anatomie Binaire/Compression + preuve A/B SoA vs AoS) + pivot `ksv`/`ksdump` (`VIEW=auto\|tui\|domain\|summary\|timeline\|checkpoints\|anatomy\|ksv\|dump\|json\|checkpoint\|none`, `SOURCE=auto\|browser\|downloads`, `SECTOR=2\|3`) |
| `task replay:reference:build` | Générer l'étalon binaire déterministe `replays/campaign.reference.ibr2` (`15 288` ticks, S1–S3, `score=92900`, `VICTORY`, checkpoints `192 o` S2/S3) depuis `replays/campaign.replay.json` |
| `task replay:inspect:demo` | Ouvrir l'inspecteur TUI `IBR2` directement sur l'étalon canonique 3 secteurs `replays/campaign.reference.ibr2` (`VIEW=...`) |
| `task replay:demo:cast` | Enregistrer la capture terminale asciinema v2 reproductible (`docs/public/demos/ibr2-inspector-demo.cast`, ~3.6 s via horloge virtuelle, 4 onglets + pivot live `ksv`) |
| `task replay:demo:play` | Rejouer dans le terminal la capture asciinema v2 de l'inspecteur TUI `IBR2` (`SPEED=1`, nécessite `asciinema`) |
| `task replay:demo:gif` | Générer `.cast` asciinema v2 puis convertir en GIF animé haute netteté via `agg` (`docs/public/demos/ibr2-inspector-demo.gif`) |
| `task replay:adb` | Jouer et vérifier les replays 100 % sur smartphone Android via ADB (`--only sector1 --live` pour temps réel à l'écran) |
| `task obs:check` | Vérifier les prérequis d'enregistrement OBS Studio (`obs`, `obs-websocket`, VA-API, X11, PipeWire, `ffmpeg`/`ffprobe`) |
| `task replay:video` | Enregistrer une vidéo `1080p60` + audio stéréo isolé via OBS Studio d'un replay 100 % (`TARGET`, `WIDTH=1920`, `HEIGHT=1080`, `FPS=60`, `FORMAT=mp4\|mkv`, `ENCODER=vaapi\|hevc_vaapi\|x264`, `RATE_CONTROL=cqp\|vbr`, `QP=24`, `FULLSCREEN=0\|1`, `SNAPSHOTS=0\|1`, `AUDIO=isolated\|desktop\|off`, `ANALYSIS=0\|1`, `BACKGROUND=1\|0`, `VIDEO_OUT`) |
| `task replay:youtube` | Chaîne complète 1 commande : vérif auth `yutu` → capture OBS `1080p60 CQP` → mastering YouTube `hqdn3d + libx264 CRF 16` → miniature `< 2 Mo` → upload YouTube (`youtube:publish` ; `TARGET=campaign`, `PRIVACY=unlisted\|public\|private`, `CRF=16`, `PRESET=medium`, `SKIP_RECORD=0\|1`, `SKIP_ENCODE=0\|1`, `DRY_RUN=0\|1`, `TITLE`) |
| `task record:run` | Enregistrer un run live/manuel en `1080p60` + audio isolé via OBS Studio (alias `play:record` ; `NAME`, `QUERY`, `RATE_CONTROL=vbr\|cqp`, `BITRATE=12000`, `MAXRATE=16000`, `MONITOR_AUDIO=1\|0`, `FORMAT=mp4\|mkv`, `ENCODER=vaapi\|hevc_vaapi\|x264`) |
| `task replay:watch` | Lancer le jeu en local avec un replay 100 % et l'overlay SF6 `F5` (alias `play:replay` ; `TARGET=sector1\|sector2\|sector3\|campaign`, `ANALYSIS=1\|0`) |
| `task test:e2e` | Test E2E WebGL Phase 1 & Boss avec captures PNG |
| `task test:e2e:touch` | Test E2E tactile multi-touch (paysage / portrait / photo) |
| `task test:e2e:controls` | Test E2E parité ISO contrôles (DualShock 4, Xbox, Clavier AZERTY, Souris Photo, coexistence Tactile+BT) |
| `task test:e2e:docs` | Test E2E VitePress (`dev` + `preview`) : schémas Mermaid, labos 3D, `0` erreur Vue/JS |
| `task probe:water` | Sonde formelle WebGL2 (`serve.sh` ISO) : coordonnées, uniforms eau, draw calls et captures PNG S1/S2/S3 |
| `task probe:water-reflections` | Sonde formelle WebGL2 (`serve.sh` ISO) : réflexions eau planaires (`Off / Half / Full`), optique S1/S2/S3, Photo Orbit `360°`, `?waterReflDebug=1` et captures PNG |
| `task probe:water-penetration` | Sonde formelle WebGL2 (`serve.sh` ISO) : pénétration eau (`82°`, débris Stencil 1-bit, *Rooster-Tail*, rides, `?waterPenDebug=1`, F3/F2) et captures PNG |
| `task probe:ao` | Sonde formelle WebGL2 (`serve.sh` ISO) : stats bake AO, Contact AO et captures triples `Off / Full / Debug` S1–S3 |
| `task probe:roll` | Sonde formelle WebGL2 (`serve.sh` ISO) : inclinaison ailes (`A`/`E`), rétrécissement OBB, double-tap Barrel Roll, motion-vortex + réfraction screen-space & déviation tir |
| `task probe:shadows` | Sonde formelle WebGL2 (`serve.sh` ISO) : ombres statiques périodiques `355 m`, boss low-poly `1` DC & Poisson stratifié IGN (captures `Off / On / Debug`) |
| `task probe:shadow-inspector` | Sonde formelle WebGL2 (`serve.sh` ISO) : Shadow Inspector `F6`, transitions S1/S2/S3 Boss Entry, Micro-Patchs fullscreen (`Projeté / Micro-Patchs / Patchs + Sol`, `1×` 0-clip), `Light Eye`, bench GPU & audit anti-leak 20 cycles |
| `task probe:gi` | Sonde formelle WebGL2 (`serve.sh` ISO) : GI curviligne `uGiSliceLut` (`Off / 1B / 2B`, `SSIM`/`FLIP`/`ΔE`, vues debug, Inspecteur `F7`, anti-leak) + captures PNG S1–S3 |
| `task probe:camera` | Sonde formelle WebGL2 (`serve.sh` ISO) : continuité C¹/C² caméras Boss S1–S3, anti-clipping Arwing, warps, FOV `120 Hz` (0 churn projectionMatrix) & arbitrage Photo/F6 + captures PNG |
| `task probe:ui` | Sonde formelle UI Design System (`serve.sh` ISO) : parité 17/17 tokens `:root`, contrastes WCAG (`GLASS` + `SOLID`), couverture HUD `≤ 12 %`, parcours clavier/manette, `reduced-motion` & captures `1600×900` + `390×844` |
| `task audit:vram` | Audit formel GPU/VRAM WebGL2 (`serve.sh` ISO) : inventaire RenderTargets/Textures/Géométries/Shaders par preset (`MOBILE..ULTRA`), détection anti-patterns (`0` gaspillage, `0` doublon GLSL, `0` unkeyed, `0` leak `F6`) |
| `task audit:gpu` | Alias gouvernance complète GPU (`audit:vram` : budgets SSOT `gpuBudgets.js`, shaders compilés, contrats passes, `byOwner`, anti-leak `F6`) |
| `task qa` | Chaîne `format:check` + `lint` + `cve` + `test:unit` |
| `task verify` | Chaîne complète `check` + `qa` + `test:gameplay:feasibility` + `replay:check` + `test:e2e` + `test:e2e:touch` + `test:e2e:docs` |

## Documentation & Benchmarks

| Commande | Description |
| :--- | :--- |
| `task doc` | Alias `task doc:serve` (ou `task docs`) : serveur VitePress interactif |
| `task doc:privacy` | Vérifier l'absence de secrets/IP/chemins (`sanitize_docs` + `gitleaks` incrémental `< 0.5 s` en local, complet en CI / `GITLEAKS_FULL=1`) |
| `task doc:privacy:full` | Exécuter l'audit `gitleaks` complet sur tout le dépôt + `docs/.vitepress/dist` |
| `task doc:build` | Compiler le site statique VitePress dans `docs/.vitepress/dist` |
| `task doc:check` | `doc:privacy` + `doc:build` + scan `gitleaks` sur `docs/.vitepress/dist` |
| `task perf:shadow-cache` | Benchmark microarchitectural localité cache texture L1/L2/DRAM GPU (`Poisson Rad`, `IGN`, `D16/D24`) sur Workstation Vulkan |
| `task perf:shadow-cache:adb` | Même benchmark localité cache texture GPU sur smartphone Android connecté via ADB (`--serial`, `--browser`, `--presets`) |
| `task perf:water-reflections` | Benchmark Vulkan Desktop A/B des réflexions eau (`Off` vs `On`) sur coupes replay 100 % (`MOBILE/BALANCED/HIGH/ULTRA`) |
| `task perf:gi` | Benchmark Vulkan Desktop A/B de la GI curviligne `uGiSliceLut` (`GI Off` vs `1-Bounce` vs `2-Bounce`, coupes replay S1–S3, `HIGH`/`MOBILE`, GPU timer) |
| `task perf:gi:adb` | Benchmark Android ADB (Redmi Mali-G610 TBDR) A/B de la GI curviligne `uGiSliceLut` (`GI Off` vs `1-Bounce` vs `2-Bounce`, FPS, VSync-free `gl.finish()`, bake ARM & thermique) |
| `task perf:sun` | Benchmark Vulkan Desktop A/B de l'optique solaire HDR (`SUN_OFF` vs `SUN_DISC` vs `SUN_FLARE` sur vue soleil direct & coupes replay S1/S3, GPU timer + `gl.finish()`) |
| `task perf:sun:adb` | Benchmark Android ADB (Redmi Mali-G610 TBDR) A/B de l'optique solaire HDR (`SUN_OFF` vs `SUN_DISC` vs `SUN_FLARE`, FPS, VSync-free `gl.finish()` & thermique) |
| `task perf:aa` | Benchmark Vulkan Desktop A/B de Fused FXAA 3.11 + Specular AA (`OFF` vs `SPEC_AA` vs `FXAA` vs `FXAA_SPEC` vs `MSAA4`, GPU timer + `gl.finish()`) |
| `task perf:aa:adb` | Benchmark Android ADB (Redmi Mali-G610 TBDR) A/B de Fused FXAA 3.11 + Specular AA (FPS, VSync-free `gl.finish()` & thermique) |
| `task perf:mobile` | Simuler Redmi Note 13 Pro+ 5G sur workstation (CPU `4×`, DPR `3`, Vulkan + trace) |
| `task perf:boot` | Profiler le démarrage complet, les ~75 premières frames (Wave 2), le clic `#btn-play`, CPU V8, IO & VRAM (`--warm`, `--adb`, `--browser`) |
| `task perf:boot:adb` | Profiler le boot complet + premières frames + clic Play sur Desktop Vulkan ET smartphone Android connecté via ADB |
| `task perf:adb` | Profiler en direct sur Android connecté via ADB (`--browser`, `--socket` optionnels) |
| `task perf:matrix` | Matrice complète Android + archivage SQLite + export docs anonymisé (`MATRIX_OUT` et `-- --serial <ID> --browser <PKG> --presets <LIST> --no-rotate` optionnels) |
| `task perf:matrix:desktop` | Matrice complète Workstation Vulkan local (`5` presets × `6` stages) + archivage SQLite + export docs |
| `task perf:archive` | Archiver un `RUN_DIR` existant dans `benchmarks/` et exporter vers `docs/` |
| `task perf:db:rebuild` | Reconstruire `benchmarks/benchmarks.sqlite` et `benchmarks-history.json` |
| `task perf:db:status` | Afficher le résumé SQLite des campagnes archivées |
| `task st4d:extract` | Extraire le manifeste dynamique ST4D (`docs/data/st4d.constants.json`) depuis `src/` |
| `task st4d:replay` | Exécuter la ré-simulation headless 3 secteurs (`docs/public/data/st4d.telemetry.json`) |
| `task st4d:sync` | Régénérer manifeste et télémétrie ST4D (`st4d:extract` + `st4d:replay`) |
| `task hitboxes:sync` | Recalculer automatiquement les multi-OBB (`Arwing` 14 OBB + `10` ennemis + `12` décors) depuis les meshes 3D (`obbFitter.js`) vers `src/physics/entityHitboxes.js` |
| `task hitboxes:check` | Vérifier en CI la parité zéro-dérive entre les géométries 3D réelles et les multi-OBB SSOT (`scripts/sync_hitboxes.mjs --check`) |
| `task gi:bench:placement` | Évaluer et optimiser en headless le placement des sondes GI dans $\Omega$ (`C0 → C8_ZERO_BLOCK`, scores `SMAPE_Y/C`, `LeakP`, `BF_Bloq`, `Pop95/Max`, $J_{v2}$ sur S1/S2/S3 ; `-- --json` pour export JSON) |
| `task gi:bench:bvh` | Auditer les pénétrations sous-pièces fines et exécuter le baker GI Option A sur vrais triangles Three.js (BVH + émissifs SSOT + 1/2 rebonds ; `-- --json` pour export JSON) |
| `task gi:bake` | Pré-baker offline le binaire GI `IBGI` v1 (`assets/gi/sectors.gi.bin`, `186.3 KiB`, S1/S2/S3 1B+2B + `uGiSliceLut` + ancres canoniques) pour un coût CPU runtime de `0 ms` |
| `task gi:bake:check` | Vérifier en CI la fraîcheur et parité hash SSOT de `assets/gi/sectors.gi.bin` (0 dérive géométrie) |

## Versioning, Déploiement & Bundles IA

| Commande                 | Description                                                                                                                  |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `task version`           | Afficher la version locale, la branche, le commit Git et sa date (`FORMAT=line\|json`)                                       |
| `task version:prod`      | Interroger `version.json` en production (`O2SWITCH_URL`) et comparer au `HEAD` local (`IN SYNC` / `DRIFT`)                   |
| `task release:preview`   | Simuler le prochain bump SemVer et le bloc `CHANGELOG.md` depuis les Conventional Commits (`TYPE=auto\|patch\|minor\|major`) |
| `task release:bump`      | Mettre à jour `package.json` et `CHANGELOG.md` sans auto-commit ni auto-tag (`TYPE=auto\|patch\|minor\|major`)               |
| `task build:prod`        | Construire le bundle de production `dist/` (Rolldown minifié/tree-shaké + vendor split + CSS minifié + `.br`/`.gz`)          |
| `task serve:prod`        | Construire et servir `dist/` localement pour validation pré-déploiement (`PORT=8080`)                                        |
| `task play:prod`         | Construire, servir `dist/` et ouvrir le bundle de production directement dans le navigateur (`PORT=8080`)                    |
| `task o2switch:dry-run`  | Préparer/auditer (`gitleaks` repo + dist + `build:prod`) et simuler `rsync` vers o2switch                                    |
| `task o2switch:deploy`   | `check` + `build:prod` + génération `version.json` immuable + déploiement atomique `releases/<ts>` + symlink + HTTP `200`    |
| `task o2switch:rollback` | Basculer atomiquement le symlink o2switch vers la release précédente (restaure aussi son `version.json`)                     |
| `task o2switch:status`   | Vérifier la release active, les codes HTTP et comparer `version.json` prod vs `HEAD` local                                   |
| `task telemetry:serve`   | Lancer le serveur télémétrie + dashboard en local via Docker `php:8.1-apache` (`http://127.0.0.1:8088/api/dashboard.php`)    |
| `task telemetry:pull`    | Télécharger un snapshot cohérent (`sqlite3 .backup`) de la DB télémétrie depuis o2switch vers `.telemetry/telemetry.sqlite`  |
| `task telemetry:report`  | Pull + rapport CLI synthétique (builds, GPU/mobile, sessions récentes) ; `telemetry:report:local` sur snapshot local         |
| `task telemetry:init-token` | Générer (ou afficher via `-- --show`, renouveler via `-- --rotate`) le token privé du dashboard sur o2switch (`umask 077`) |
| `task telemetry:migrate` | Appliquer les migrations SQLite en attente sur o2switch avec backup auto (`telemetry:migrate:status` pour l'état)            |
| `task test:e2e:telemetry` | Suite E2E Docker `php:8.1-apache` + Chrome (lint PHP, `.htaccess` HTTPS, auth/CSRF/rate-limit, migrations, dashboard)       |
| `task test:e2e:telemetry:prod` | Construire `dist/` (`build:prod`) et exécuter la suite E2E Docker complète sur le bundle production avant déploiement  |
| `task security:shell`    | Audit statique Bash de tous les `scripts/**/*.sh` via ShellCheck (`-x`, seuil `warning`)                                     |
| `task security:ci`       | Audit sécurité des workflows GitHub Actions (`.github/`) via `zizmor` (injections, SHA pinning, tokens)                      |
| `task security:sast`     | Audit SAST multi-langage JS + PHP (`src/`, `scripts/`, `api/`) via `Opengrep` (open-source, 0 login/télémétrie)              |
| `task security:osv`      | Audit SCA complet de `package-lock.json` et répertoires `vendor/` contre Google OSV via `osv-scanner`                        |
| `task security:audit:php` | Audit SAST Semgrep Docker sur `api/` (`p/php`, `p/security-audit`, `p/owasp-top-ten`)                                       |
| `task security:taint:php` | Analyse taint inter-procédurale PHP 8.1 sur `api/` (SQLi, XSS, Redirect, File) via `Psalm --taint-analysis` (Docker)        |
| `task security:fuzz:js`  | Fuzzing property-based JS (`fast-check`) sur `IBGI v2`, `localStorage` settings et replays (`FUZZ_RUNS=300`)                 |
| `task security:fuzz:http` | Fuzzing HTTP/`.htaccess`/params en local Docker `php:8.1-apache` via `ffuf` + `SecLists` (JAMAIS sur o2switch)              |
| `task security:api:audit` | Audit défensif headers, CSP, cookies, CSRF, limites HTTP, intégrité SQLite & CSV de `api/` (Docker local)                   |
| `task security:prod:tls` | Audit passif lecture seule TLS 1.2/1.3, certificat, HSTS et headers sur `O2SWITCH_URL` via `testssl.sh` (Docker)             |
| `task security:all`      | Exécuter toute la suite sécurité locale (`shell`, `ci`, `sast`, `osv`, `taint:php`, `fuzz:js`, `fuzz:http`, `api:audit`)     |
| `task review:pack`       | Empaqueter les diffs de branche via Repomix (`pack_review.sh`)                                                               |
| `task repo:pack`         | Empaqueter le dépôt complet via Repomix (`pack_repo.sh`, alias `review:pack-all`)                                            |
