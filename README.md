# IRON BASTION — Star Fox Inspired 3D Rail-Shooter

Rail-shooter 3D **Three.js `0.170.0`** en ES Modules natifs (sans bundler), boucle découplée physique `60Hz` + rendu haute fréquence débloqué, post-processing fusionné `AgX + CinematicLens`, synthèse **Web Audio API** 100 % procédurale et contrôles multi-plateformes (Clavier/Souris, Tactile mobile, Manette Gamepad).

> Toutes les opérations du projet passent par [Taskfile.yml](Taskfile.yml) (`task <cible>`).

---

## Démarrage rapide (`Taskfile.yml`)

| Commande | Rôle |
| :--- | :--- |
| `task` | Lister toutes les tâches disponibles |
| `task play` | Lancer le serveur HTTP local et ouvrir le jeu |
| `task bgm` | Ouvrir le lecteur audio standalone `bgm.html` |
| `task serve:lan` | Exposer le jeu sur le réseau local (`0.0.0.0:8080`) avec QR-Codes de test mobile |
| `task doc` | Démarrer le serveur de documentation VitePress (inspecteurs 3D & benchmarks live) |
| `task doc:check` | Compiler et vérifier le build strict VitePress |
| `task qa` | Exécuter Prettier (`format:check`), ESLint/SonarJS, complexité cognitive, audit CVE et tests unitaires |
| `task verify` | Chaîne complète (`check` + `qa` + E2E WebGL + E2E multi-touch) |
| `task perf:mobile` | Simuler la cible Redmi Note 13 Pro+ 5G sur workstation (CPU `4×`, DPR `3`, Vulkan + Trace CDP) |
| `task perf:adb` | Profiler en direct sur appareil Android connecté via ADB |
| `task perf:matrix` | Exécuter la matrice standardisée **5 Presets × 4 Stages × 5s** sur Android, archiver (SQLite + `.gz`) et mettre à jour VitePress |
| `task perf:archive` | Archiver un run existant (`RUN_DIR=/tmp/... task perf:archive`) dans `benchmarks/` et exporter vers `docs/` |
| `task perf:db:rebuild` | Reconstruire `benchmarks/benchmarks.sqlite` et `docs/data/benchmarks-history.json` depuis les `profile.v1.json` |
| `task perf:db:status` | Interroger les moyennes historiques enregistrées dans `benchmarks/benchmarks.sqlite` |

---

## Profiling Mobile Android : Scénario d'exécution post-`/clear`

Ce dépôt intègre les scénarios, l'archivage résilient et le tableau de bord VitePress en liaison directe avec le skill global **`android-game-profiler`**.

### 1. Lancer après un `/clear` (avec l'agent IA)
Après réinitialisation de contexte (`/clear`), il suffit de demander :
- *"Utilise le skill `android-game-profiler` pour lancer la matrice de benchmark sur mon Redmi Note 13 Pro+ 5G."*

L'agent exécute alors automatiquement le workflow suivant :
1. **Connexion ADB** : vérifie une session existante (`--status`), sinon demande le `IP:PORT` de *Débogage sans fil* (déjà appairé sur le poste) ou bascule sur câble USB (`--usb`) si le Wi-Fi filtre ADB.
2. **Serveur LAN & déverrouillage** : démarre `task serve:lan` si le port `8080` est libre, contrôle que le téléphone est réveillé et déverrouillé (`mWakefulness=Awake`, `isKeyguardShowing=false` — sinon te demande de le déverrouiller).
3. **Matrice `task perf:matrix`** :
   - Verrouille l'écran en paysage (`ROTATION_90`), ouvre Brave (`com.brave.browser`) sur l'IP LAN, tape `#btn-play` via CDP (plein écran + déblocage WebAudio).
   - Active le **mode God** (`invulnTimer = 1e9`, `shield = 100`, maintien des bosses actifs) et joue [benchmarks/scenarios/iron-bastion-matrix-5x4x5s.json](benchmarks/scenarios/iron-bastion-matrix-5x4x5s.json) (`MOBILE`, `PERFORMANCE`, `BALANCED`, `HIGH`, `ULTRA` × 4 stages × 5 s, avec rechargement propre par preset).
   - Collecte FPS / 1% Low, CPU `Sim/Prep/Sub`, Draw Calls / Triangles, latence Audio `Base/Output`, métriques Blink, Trace Chrome CDP (`2.5 s`) et sondes thermiques/mémoire Android.
4. **Nettoyage idempotent garanti** : ferme uniquement l'onglet de test dans Brave (onglets personnels conservés), restaure `localStorage`, libère la rotation écran (`free`) et retire `adb forward`.
5. **Archivage & mise à jour documentation** : ingère le run dans `benchmarks/runs/<runId>/` (`profile.v1.json`, `matrix_flat.csv`, `summary.md`, `scenario.resolved.json`, `traces/*.trace.json.gz`), indexe `benchmarks/benchmarks.sqlite` et régénère [docs/data/benchmarks-history.json](docs/data/benchmarks-history.json).

### 2. Exécution directe via `Taskfile.yml` (sans agent)
Une fois le smartphone connecté en ADB et déverrouillé :

```bash
# Terminal 1 : serveur de développement LAN
task serve:lan

# Terminal 2 : exécution matrice 5×4×5s + archivage SQLite + sync docs VitePress
task perf:matrix

# Consulter l'historique SQL ou ouvrir le dashboard graphique VitePress
task perf:db:status
task doc
```

*(Si le skill est installé dans un autre chemin que `$HOME/.gemini/config/skills/android-game-profiler`, surcharger `ANDROID_PROFILER_DIR=/chemin/du/skill task perf:matrix`.)*

---

## Documentation technique

- Portail VitePress (`task doc`) : [docs/index.md](docs/index.md)
- Performance mobile & simulateur : [docs/architecture/mobile-performance.md](docs/architecture/mobile-performance.md)
- Dashboard Benchmarks & analyse empirique Redmi Note 13 Pro+ 5G : [docs/architecture/mobile-benchmarks.md](docs/architecture/mobile-benchmarks.md)
