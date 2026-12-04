# IRON BASTION — Star Fox Inspired 3D Rail-Shooter

[![version](https://img.shields.io/github/v/tag/yoyonel-lab/iron-bastion?label=version&sort=semver&color=38bdf8)](CHANGELOG.md)
[![license](https://img.shields.io/github/license/yoyonel-lab/iron-bastion?color=34d399)](LICENSE)
[![ci-cd](https://github.com/yoyonel-lab/iron-bastion/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yoyonel-lab/iron-bastion/actions/workflows/ci.yml)
[![prod o2switch](https://img.shields.io/website?url=https%3A%2F%2F2026-pydbsrt.fr%2Firon-bastion%2F&up_message=online&down_message=offline&label=prod%20o2switch)](https://2026-pydbsrt.fr/iron-bastion/)
[![deployed](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2F2026-pydbsrt.fr%2Firon-bastion%2Fversion.json&query=%24.version&prefix=v&label=deployed&color=22c55e)](https://2026-pydbsrt.fr/iron-bastion/version.json)

Rail-shooter 3D **Three.js `0.170.0`** en ES Modules natifs (sans bundler), architecture **3 moteurs découplés** (`PhysicsEngine` déterministe `60 Hz` sans Three.js, `GraphicEngine` WebGL2 haute fréquence débloqué, `AudioEngine` Web Audio 100 % procédural) pilotée par une **FSM SSOT** (13 états) et contrôles multi-plateformes (Clavier/Souris, Tactile multi-touch mobile, Manette Gamepad + rumble).

> Toutes les opérations du projet passent par [Taskfile.yml](Taskfile.yml) (`task <cible>`).

---

## Points clés techniques

- **Rendu WebGL2, GI & Post-FX** : pipeline fusionné `AgX + CinematicLens`, **soleil HDR régulé & optique atmosphérique** (`sky-dome-360-v2` GLSL3, limb darkening Eddington/Hestroffer-Magnan, Mie double-lobe HG, transmittance nuages Beer-Lambert, lens flare anamorphique par occlusion WebGL2 single-pass TBDR `ANY_SAMPLES_PASSED_CONSERVATIVE`, réglage `Sun Optics` en `F3`, `task perf:sun`), **GI précalculée curviligne `IBGI` v1** (`5×4×32` Ambient Cubes sur BVH triangles réels, `uGiSliceLut` `32 Ko`/secteur, `0` bake runtime / `0` DC, *GI Inspector `F7`* lazy, verrou SSOT `task gi:bake:check`), **Ambient Occlusion PBR 3 couches** (ORMH + vertex baker + UV métriques pont S2 + contact), **ombres statiques périodiques 355 m** + *Light Frustum OBB* + *Shadow Inspector `F6`* (*Micro-Patchs Atty 2006*), précompilation shaders HDR & gouvernance GPU/VRAM (`0` doublon GLSL, strip VBO morts, `task audit:gpu`).
- **Eau & Hydrodynamique S1–S3** : océan/fleuves GGX multi-biomes, **réflexions planaires paresseuses** avec **pyramide de flou optique anisotrope 3 passes par loi de Thalès** (`+84 Ko` HIGH, `0 Ko` MOBILE), **pénétration eau zéro-FBO** (stencil 1-bit + *Rooster-Tail* + rides), bande mouillée capillaire `5a` et sillages/éclaboussures 1:1.
- **Arwing V2, Livrées PBR & Réticule SVG** : géométrie swept-arrow haute définition (`ArwingRig.js`), **livrées PBR personnalisables** (`6` presets + `CUSTOM`, finitions `MATTE`/`SATIN`/`METALLIC`, aperçu 3D temps réel hangar `shipPreview.js`, `0` draw-call delta), et **réticule vectoriel SVG 1:1** projeté depuis le rayon laser 3D (`reticleOverlay.js`).
- **Simulation Multi-OBB, Replays 100 % & ST4D** : **Multi-OBB auto-dérivés depuis les meshes 3D** (`obbFitter.js` : `14` OBB Arwing V2 + `10` ennemis + `3` boss + `12` décors, verrou CI `task hitboxes:check`, `ADR-0007`), solveur pilote humain + 4 replays 100 % déterministes `0`-bombe bit-à-bit verrouillés en CI (`task replay:check` headless + `task replay:verify` parité WebGL2 shardée, invariance rendu→physique), cartographie spatio-temporelle `Ω` (calques sondes GI & BVH), démembrement et balistique lourde des débris Boss, enregistrement OBS 1080p60 (`task replay:video`).
- **Audio & Perf Multi-Plateformes** : synthèse Web Audio procédurale 3 secteurs + 3 boss (`latencyHint: 'balanced'` sur Android, `-73 %` latence), télémétrie anonyme zéro-alloc (`PHP 8.3 + SQLite + Web Awesome 3.15`) et campagnes matérielles **Redmi Note 13 Pro+ 5G (Mali-G610)** & **Workstation Vulkan** archivées (`46` runs).

---

## Démarrage rapide

```sh
task play        # Lancer le jeu en local dans le navigateur
task doc         # Démarrer le portail documentaire VitePress (MathJax SVG + Labo 3D)
task verify      # Audit sécurité, QA statique, tests unitaires (>= 80 %) et E2E
```

La liste complète des commandes et variables (`PORT`, `HOST`, `OUT_DIR`, `QR_ARGS`) est centralisée en source unique dans [docs/reference/commandes-taskfile.md](docs/reference/commandes-taskfile.md) (`task --list` en terminal).

---

## Documentation Diátaxis (`docs/`)

- **Portail documentaire** : [docs/index.md](docs/index.md)
- **Tutoriels** : [Premier vol & combat](docs/tutoriels/premier-vol.md) · [Campagne benchmark ADB](docs/tutoriels/campagne-benchmark-adb.md)
- **How-To** : [Contrôles & entrées](docs/how-to/controles-et-entrees.md) · [Synchroniser Hitboxes OBB](docs/how-to/synchroniser-hitboxes-obb.md) · [Personnaliser & auditer l'UI](docs/how-to/personnaliser-et-auditer-ui.md) · [Profiler, QA & déploiement](docs/how-to/profiler-en-local.md) · [Capture OBS & Upload YouTube](docs/how-to/capture-obs-et-upload-youtube.md) · [CI/CD GitHub Actions](docs/how-to/ci-cd-et-github.md)
- **Référence** : [Commandes Taskfile](docs/reference/commandes-taskfile.md) · [Arwing V2 Design & Géométrie](docs/reference/arwing-v2-design-et-geometrie.md) · [Presets & télémétrie](docs/reference/presets-et-telemetrie.md) · [Benchmarks Multi-Plateformes](docs/reference/benchmarks-mobiles.md)
- **Explications** :
  - *Rendu, GI, Ombres & Eau* : [Boucle & rendu WebGL2](docs/explanation/boucle-et-rendu-webgl2.md) · [Soleil HDR & Optique Atmosphérique](docs/explanation/soleil-hdr-et-optique-atmospherique.md) · [Placement Sondes GI (Ω & Métriques)](docs/explanation/placement-sondes-gi-omega.md) · [Ambient Occlusion PBR](docs/explanation/ambient-occlusion-pbr.md) · [Ombres Portées & Shadow Inspector F6](docs/explanation/static-shadows.md) · [Cache Texture GPU & Méthodologie Bench](docs/explanation/gpu-cache-texture-et-methodologie-bench.md) · [Eau, Sillages & Éclaboussures](docs/explanation/hydrodynamique-eau-sillages-splashes.md) · [Contact-Hardening & Contact Eau (A/B)](docs/explanation/reflexions-eau-clapotis-contact.md) · [Optimisation Réflexions Eau S3 (A/B)](docs/explanation/reflexions-eau-s3-optimisation.md)
  - *Simulation, ST4D, Audio & Perf* : [Machine à États (FSM)](docs/explanation/machine-a-etats-fsm.md) · [Mort, Transitions & Combat](docs/explanation/mort-transitions-et-combat.md) · [Collisions SAT/MTV & Debug ST4D](docs/explanation/collisions-et-debug-st4d.md) · [Cartographie ST4D (Ω)](docs/explanation/cartographie-spatiotemporelle.md) · [Pilote Humain & Solveur IA](docs/explanation/pilote-humain-et-solveur.md) · [Replays 100 % & Démarrage](docs/explanation/replays-et-demarrage-progressif.md) · [Mémoire & pools](docs/explanation/memoire-et-pools.md) · [Moteur Audio](docs/explanation/moteur-audio-procedural.md) · [Architecture Perf Mobile](docs/explanation/architecture-perf-mobile.md) · [OBS, Encodage & YouTube](docs/explanation/encodage-video-obs-et-youtube.md)
- **Labo 3D Interactif** : [Inspecteur 3D (29 modèles)](docs/labo/inspecteur-arwing-et-modeles.md) · [Biomes & Océan GGX](docs/labo/biomes-et-shaders.md) · [Scène acoustique 3D](docs/labo/scene-acoustique-3d.md) · [Cartographie Spatio-Temporelle 3D](docs/labo/cartographie-spatiotemporelle-3d.md)
- **Suivi Projet** : [Plan d’action technique](docs/roadmap/action-plan.md)
