# Comment profiler, tester et déployer le projet

Ce guide regroupe les procédures opérationnelles courantes via `Taskfile.yml`.

## 1. Simuler la cible mobile sur workstation (`task perf:mobile`)

[scripts/perf_mobile.mjs](../../scripts/perf_mobile.mjs) pilote Chrome via CDP avec rendu WebGL2 Vulkan ANGLE et `EXT_disjoint_timer_query_webgl2` :

```sh
task perf:mobile
# Variantes :
CPU_RATE=4 SAMPLE_MS=2200 SWIFTSHADER=1 task perf:mobile
```

| Paramètre émulé | Cible (`Redmi Note 13 Pro+ 5G`) | Mécanisme CDP |
| :--- | :--- | :--- |
| Modèle / UA | `23090RA98G` (Android 14 Mobile) | `Emulation.setUserAgentOverride` |
| Résolution / DPR | `904×407` paysage, `deviceScaleFactor: 3` | `Emulation.setDeviceMetricsOverride` |
| Tactile | Multi-touch `5` points, `(pointer: coarse)` | `Emulation.setTouchEmulationEnabled` |
| CPU Main Thread | Throttling `4×` | `Emulation.setCPUThrottlingRate` |
| GPU Workstation | Vulkan ANGLE + timer queries WebGL2 | `--use-gl=angle --use-angle=vulkan` |

> [!NOTE]
> `task perf:mobile` mesure le CPU throttlé, le DOM Blink, les draw calls et la GPU workstation (beaucoup plus rapide qu'un Mali-G610). Pour mesurer les vrais FPS et le comportement thermique SoC, exécutez [le tutoriel ADB réel](../tutoriels/campagne-benchmark-adb.md).

## 2. Profiler le démarrage de l'application (`task perf:boot`)

Mesure en cold no-cache ou warm-cache le temps jusqu'au splash (`FP/FCP`), le waterfall ES modules, les jalons `window.__BOOT_METRICS__`, la 1ère frame WebGL2, le démarrage de l'attract-mode et les hotspots CPU V8 :

```sh
# Desktop Vulkan (cold no-cache)
task perf:boot

# Desktop Vulkan + Redmi Note 13 Pro+ 5G via ADB (cold puis warm)
task perf:boot -- --adb
task perf:boot -- --warm --adb
```

## 3. Replays 100 % humains, validation mobile & capture vidéo

Tous les replays versionnés (`replays/*.replay.json`) sont pilotés via `Taskfile.yml`. Après toute modification de mécanique gameplay (ex. barrel roll, hitboxes, vitesses), re-générer et re-valider avec :

```sh
# 1. Auditer l'atteignabilité 100 % sur S1, S2, S3
task replay:audit

# 2. Re-résoudre et regénérer replays/*.replay.json + replays/SUMMARY.md
task replay:solve

# 3. Vérifier conformité humaine & 100 % en headless (inclus dans task verify)
task replay:check

# 4. Vérifier la parité bit-à-bit 0-diff dans Chromium WebGL2
task replay:verify

# 5. Vérifier sur smartphone Android connecté en ADB (rapide ou temps réel à l'écran)
task replay:adb
task replay:adb -- --only sector1 --live

# 6. Exporter une vidéo déterministe 1280x720@60 (MP4 H.264 ou WebM VP9 dans artifacts/replays/)
task replay:video TARGET=sector1 FPS=60 FORMAT=mp4
```

Paramètres URL disponibles en direct après `task play` :
- `?replay=replays/sector1.replay.json` : lance le replay en lecture visible temps réel.
- `?replay=replays/sector1.replay.json&capture=1` : charge en mode stepping déterministe (`stepDeterministicFrame`).
- `?noattract=1` : désactive le replay de campagne en fond du menu.

## 4. Auditionner le studio audio standalone (`bgm.html`)

```sh
task bgm
```

Permet de basculer entre les 6 partitions BGM, ajuster les gains Master/BGM/Sub/Reverb/Delay, l'EQ 3 bandes (`120 Hz / 1.2 kHz / 4.8 kHz`) et le mute/pan/gain par piste instrument.

## 5. Installer les hooks de sécurité et exécuter la QA

```sh
# Activer le hook Git pre-commit (gitleaks staged, sanitize_docs, format, lint)
task hooks:install

# Vérification rapide + audit privacy/gitleaks + QA complète
task check
task qa

# Chaîne complète incluant E2E WebGL & multi-touch + build strict docs
task verify
task doc:check
```

## 6. Déployer atomiquement ou effectuer un rollback (o2switch)

```sh
# 1. Simulation sans écriture distante (exécute gitleaks + build + rsync --dry-run)
task o2switch:dry-run

# 2. Déploiement atomique (releases/<ts> + symlink + vérification HTTP 200)
task o2switch:deploy

# 3. Retour instantané vers la release précédente en cas d'anomalie
task o2switch:rollback

# 4. Vérifier le symlink actif et les codes HTTP publics
task o2switch:status
```
