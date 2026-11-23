# IRON BASTION — Star Fox Inspired 3D Rail-Shooter

Rail-shooter 3D **Three.js `0.170.0`** en ES Modules natifs (sans bundler), boucle découplée physique `60Hz` + rendu haute fréquence débloqué, post-processing fusionné `AgX + CinematicLens`, synthèse **Web Audio API** 100 % procédurale et contrôles multi-plateformes (Clavier/Souris, Tactile mobile, Manette Gamepad).

> Toutes les opérations du projet passent par [Taskfile.yml](Taskfile.yml) (`task <cible>`).

---

## Démarrage rapide

```sh
task play        # Lancer le jeu en local dans le navigateur
task doc         # Démarrer le portail documentaire VitePress
task verify      # Audit sécurité, QA statique, tests unitaires et E2E
```

La liste complète des commandes et variables (`PORT`, `HOST`, `OUT_DIR`, `QR_ARGS`) est centralisée en source unique dans [docs/reference/commandes-taskfile.md](docs/reference/commandes-taskfile.md) (`task --list` en terminal).

---

## Documentation Diátaxis (`docs/`)

- **Portail documentaire** : [docs/index.md](docs/index.md)
- **Tutoriels** : [Premier vol & combat](docs/tutoriels/premier-vol.md) · [Campagne benchmark ADB](docs/tutoriels/campagne-benchmark-adb.md)
- **How-To** : [Contrôles & entrées](docs/how-to/controles-et-entrees.md) · [Profiler, QA & déploiement](docs/how-to/profiler-en-local.md)
- **Référence** : [Commandes Taskfile](docs/reference/commandes-taskfile.md) · [Presets & télémétrie](docs/reference/presets-et-telemetrie.md) · [Benchmarks Mobiles](docs/reference/benchmarks-mobiles.md)
- **Explications** : [Boucle & rendu WebGL2](docs/explanation/boucle-et-rendu-webgl2.md) · [Ambient Occlusion PBR](docs/explanation/ambient-occlusion-pbr.md) · [Eau, Sillages & Éclaboussures](docs/explanation/hydrodynamique-eau-sillages-splashes.md) · [Mémoire & pools](docs/explanation/memoire-et-pools.md) · [Moteur Audio](docs/explanation/moteur-audio-procedural.md) · [Architecture Perf Mobile](docs/explanation/architecture-perf-mobile.md)
- **Labo 3D Interactif** : [Inspecteur 3D](docs/labo/inspecteur-arwing-et-modeles.md) · [Biomes & Océan GGX](docs/labo/biomes-et-shaders.md) · [Scène acoustique 3D](docs/labo/scene-acoustique-3d.md)
