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

## 2. Auditionner le studio audio standalone (`bgm.html`)

```sh
task bgm
```

Permet de basculer entre les 6 partitions BGM, ajuster les gains Master/BGM/Sub/Reverb/Delay, l'EQ 3 bandes (`120 Hz / 1.2 kHz / 4.8 kHz`) et le mute/pan/gain par piste instrument.

## 3. Installer les hooks de sécurité et exécuter la QA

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

## 4. Déployer atomiquement ou effectuer un rollback (o2switch)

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
