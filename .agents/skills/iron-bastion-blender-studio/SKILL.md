---
name: iron-bastion-blender-studio
description: >-
  Guides Blender 5.3.0 Studio integration, Live-Sync bridge (`scripts/studio_bridge.mjs`,
  `src/app/studioLiveBridge.js`), Blender addon (`blender/iron_bastion_studio/`), asset/level/biome/
  cinematics/FX authoring pipelines, and mandatory Split-Screen E2E visual verification reports
  (Blender GUI + Iron Bastion WebGL2 PNG plates & synchronized H.264 MP4). Trigger on EVERY step
  or lot touching Blender integration in Iron Bastion.
---

# Iron Bastion — Blender 5.3.0 Studio & Split-Screen E2E Runbook

Playbook opérationnel pour tout lot touchant l'intégration Blender (`blender/`, `scripts/blender/`, `scripts/studio_bridge.mjs`, `src/app/studioLiveBridge.js`, `src/core/studioContracts.js`, `assets-src/blender/`, `assets/studio/`).

## 1. Contraintes Empiriques Blender 5.3.0 Flatpak (Invariants)

1. **Résolution binaire** : toujours résoudre via `BLENDER_BIN="$(command -v blender || echo 'flatpak run org.blender.Blender')"` (jamais hardcoder un chemin machine).
2. **CWD Sandbox (`/app/blender`)** : en Flatpak, le CWD interne est `/app/blender` — toujours passer des chemins absolus calculés dynamiquement (`ROOT="$(pwd)"`, `"$ROOT/..."`).
3. **Interdiction `/tmp` partagé** : le `/tmp` Flatpak est isolé du host — tous les échanges temporaires Node ↔ Blender passent par `ws://127.0.0.1` ou `.cache/studio/` dans le repo (gitignoré).
4. **Codes de sortie stricts** : toujours passer `--python-exit-code 1` (sinon Blender retourne `0` même sur exception Python) et `--factory-startup` dans les tests CI headless (`task blender:check`).
5. **Gestion stricte des processus (Zéro Orphelin)** : tuer le wrapper `flatpak` en Node (`proc.kill()`) NE ferme PAS le processus Blender dans le sandbox. Toujours exécuter `flatpak kill org.blender.Blender` dans `finally` ET vérifier `flatpak ps | grep -i blender` = `0` processus en fin de run.
6. **Manifeste Extension (`blender_manifest.toml`)** : toute valeur sous `[permissions]` est plafonnée à `64` caractères max par Blender `5.3.0`.
7. **Zéro fuite Prod (`0 B` en `dist/`)** : tout code dev-only Studio (`studioLiveBridge.js`, `studioUiOverlay.js`) doit être stubbé noop dans `scripts/build_prod.mjs` et verrouillé dans `scripts/check_boot_budgets.mjs`.

## 2. Protocole Obligatoire de Rapport E2E Split-Screen (par lot)

Chaque lot Blender DOIT livrer un **rapport Markdown horodaté, simple, concis et factuel** dans `<Artifact Directory>/YYYY-MM-DD_HHhMM_<lot>_e2e_report.md` prouvant **visuellement les 2 côtés à la fois (`BLENDER GUI | IRON BASTION WEBGL2`)** :

### Recette Capture Split-Screen Fiable

1. **Zéro Splash Screen Blender** : générer un `.blend` vierge dans `.cache/studio/` en `--background`, puis ouvrir Blender GUI (`DISPLAY=:0.0`, `--window-geometry 0 0 1280 720`, `--factory-startup <blank.blend>`). Ne pas utiliser `Xvfb` (échoue sur shaders GLSL Blender `5.3.0`).
2. **Cadrage & Panneau N visibles** : dans la Vue 3D Blender, activer `space.show_region_ui = True`, `region.active_panel_category = "Iron Bastion"`, passer en vue caméra (`view_perspective = "CAMERA"`, `view_camera_zoom = 22.0`) et placer les objets/proxies aux coordonnées réelles converties (`three_to_blender`).
3. **Appel des vrais opérateurs** : piloter via `bpy.ops.ib_studio.*` dans un timer `bpy.app.timers` (ne pas concurrencer `_timer_pump()` sur `client.poll_incoming()`).
4. **Capture PNG sans corruption** : `bpy.ops.screen.screenshot(filepath=...)` écrit le PNG de façon asynchrone — après `bpy.ops.wm.redraw_timer(type="DRAW_WIN_SWAP", iterations=2)`, attendre côté Node le trailer PNG `IEND` (`00 00 00 00 49 45 4E 44 AE 42 60 82`) + stabilité de taille avant d'invoquer `ffmpeg`.
5. **Composition Split-Screen & Vidéo** :
   - Assembler via `ffmpeg` : `[0:v]scale=960:540[L];[1:v]scale=960:540[R];[L][R]hstack=inputs=2[OUT]` (`1920×540` — **ne pas utiliser `drawtext`**, absent du build `ffmpeg` local).
   - Encoder la séquence en H.264 `yuv420p` (`+faststart`, `30 fps` CFR) et valider via `probeVideoMetadata()` (`ffprobe`).
6. **Inspection visuelle obligatoire** : lire **chaque** planche Split-Screen PNG via `read_file` pour vérifier la parité visuelle 1:1 et l'absence de splash/menu bloquant avant de rédiger le rapport.

### Structure du Rapport (Compatible Zed IDE Markdown Preview)

- Médias stockés dans `<Artifact Directory>/<lot>_media/` (chemins **relatifs** `./<lot>_media/*.png` et `./<lot>_media/*.mp4` dans le `.md`, **jamais** de chemin absolu local, **jamais** de LaTeX `$...$`).
- Sections minimales :
  1. En-tête horodaté (`Date`, `Issue`, `Environnement`, `Statut PASS/FAIL` + preuve `0` processus Blender résiduel).
  2. Tableau factuel des scénarios exécutés (mesures empiriques, erreurs console, deltas caméra/assets/perf).
  3. Lien vers la vidéo Split-Screen `.mp4` (avec métadonnées `ffprobe`).
  4. Planches Split-Screen PNG légendées (`Gauche = Blender GUI | Droite = Iron Bastion WebGL2`).
- Dans la réponse chat : fournir le lien cliquable direct du rapport + liens cliquables directs de la vidéo `.mp4` et de chaque PNG.

## 3. Gates Qualité Fin de Lot

- `task blender:check` (tests Node + Blender `5.3.0` `--factory-startup`)
- `task blender:install-ext` (build & install extension `.zip` dans `.cache/studio/`)
- `task build:prod && task boot:budget` (`0 B` de fuite dev-only, budget Brotli respecté)
- `task coherence:check` (`SCC=0`, `DAG=0`) et `task qa:fast` (coverage `≥ 80%`, `0` erreur ESLint/Ruff/tsc)
- `flatpak ps | grep -i blender` → `0` processus résiduel.

## 4. Synchronisation Obligatoire Board GitHub, Epic & Issues (Projet #2)

À **chaque début de phase/lot** et à **chaque merge de PR** du chantier Blender Studio (`https://github.com/orgs/yoyonel-lab/projects/2`, **Epic `#234`**, issues `#225`–`#233`) :

1. **Board Projet #2 (`PVT_kwDOEwM6NM4Bw6zS`)** : passer la carte de la phase active en `In Progress` au démarrage, puis en `Done` dès le merge de la PR (`gh project item-edit`). Garder `#234` en `In Progress` jusqu'à fermeture de la Phase 7 (`#233`).
2. **Issue de la phase (`#225`–`#233`)** : cocher (`- [x]`) **uniquement** les livrables et portes Go/No-Go empiriquement livrés/validés avant fermeture (aucune case non cochée restante sur une issue fermée sans explication explicite).
3. **Epic `#234`** : cocher (`- [x]`) la phase terminée dans la roadmap de `#234` dès le merge de sa PR.
