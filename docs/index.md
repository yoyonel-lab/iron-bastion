# Iron Bastion — Documentation Technique

Portail d'architecture et d'inspection 3D du rail-shooter **Iron Bastion** (**Three.js `0.187.0`** en ES Modules natifs sans bundler, simulation découplée à `60Hz`, rendu haute fréquence débloqué et synthèse **Web Audio API** 100 % procédurale).

---

## Navigation Diátaxis (`1 page = 1 quadrant`)

| Quadrant | Objectif | Pages |
| :--- | :--- | :--- |
| **Tutoriels** *(Apprendre en pratiquant)* | Démarrer et prendre le projet en main étape par étape | [Premier vol & combat](tutoriels/premier-vol.md) · [Campagne benchmark ADB](tutoriels/campagne-benchmark-adb.md) |
| **How-To** *(Résoudre une tâche précise)* | Guides opérationnels orientés action | [Contrôles & entrées](how-to/controles-et-entrees.md) · [Personnaliser & Auditer l'UI](how-to/personnaliser-et-auditer-ui.md) · [Profiler, QA & déploiement](how-to/profiler-en-local.md) · [Capture OBS & Upload YouTube](how-to/capture-obs-et-upload-youtube.md) · [CI/CD GitHub Actions](how-to/ci-cd-et-github.md) |
| **Référence** *(Spécifications exactes)* | Source unique des commandes, presets et relevés | [Commandes Taskfile](reference/commandes-taskfile.md) · [Design System & UI](reference/design-system-et-ui.md) · [Presets & télémétrie](reference/presets-et-telemetrie.md) · [Benchmarks Multi-Plateformes](reference/benchmarks-mobiles.md) |
| **Explications** *(Comprendre l'architecture)* | Choix techniques, invariants et goulots TBDR | [Boucle & 3 Moteurs](explanation/boucle-et-rendu-webgl2.md) · [Anti-Aliasing : FXAA 3.11 & Specular AA](explanation/anti-aliasing-fxaa-specular.md) · [Caméras & Cinématiques Boss](explanation/cameras-et-cinematiques.md) · [Soleil HDR & Optique (AAA)](explanation/soleil-hdr-et-optique-atmospherique.md) · [Ambient Occlusion PBR](explanation/ambient-occlusion-pbr.md) · [Ombres Portées & F6](explanation/static-shadows.md) · [Cache Texture GPU](explanation/gpu-cache-texture-et-methodologie-bench.md) · [Eau, Sillages & Éclaboussures](explanation/hydrodynamique-eau-sillages-splashes.md) · [Contact-Hardening & Contact Eau (A/B)](explanation/reflexions-eau-clapotis-contact.md) · [Optimisation Réflexions Eau S3](explanation/reflexions-eau-s3-optimisation.md) · [Reflets 360° Arwing & Vues Debug](explanation/reflexions-vaisseau-360.md) · [Comparaison : Réflexions Eau vs Vaisseau](explanation/comparaison-reflexions-eau-vs-vaisseau.md) · [Collisions SAT/MTV & Debug ST4D](explanation/collisions-et-debug-st4d.md) · [Machine à États (FSM)](explanation/machine-a-etats-fsm.md) · [Mort, Transitions & Combat](explanation/mort-transitions-et-combat.md) · [Pilote Humain & Solveur IA](explanation/pilote-humain-et-solveur.md) · [Replays 100 % & Démarrage](explanation/replays-et-demarrage-progressif.md) · [OBS, Encodage & YouTube](explanation/encodage-video-obs-et-youtube.md) · [Mémoire & pools](explanation/memoire-et-pools.md) · [Moteur audio](explanation/moteur-audio-procedural.md) · [Architecture perf mobile](explanation/architecture-perf-mobile.md) · [Architecture UI & Perf Blink](explanation/architecture-ui-et-perf-blink.md) · [Cartographie ST4D (Ω)](explanation/cartographie-spatiotemporelle.md) · [Placement Sondes GI (Ω & Métriques)](explanation/placement-sondes-gi-omega.md) |
| **ADR** *(Décisions d'architecture)* | Arbitrages structurants, options rejetées & invariants CI | [Registre des ADR](adr/index.md) · [ADR-0001 · GI `IBGI v2` bi-régime & F7 BVH](adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh.md) · [ADR-0002 · Camera Director & Boss C²](adr/0002-camera-director-and-boss-cinematics.md) · [ADR-0003 · Design System & Perf DOM](adr/0003-design-system-deep-flight-et-perf-dom.md) · [ADR-0004 · Architecture Dual-Channel UI/Moteur](adr/0004-architecture-dual-channel-ui-moteur.md) · [ADR-0005 · FXAA 3.11 Fusionné & Specular AA](adr/0005-fused-perceptual-fxaa-specular-aa.md) |
| **Labo 3D** *(Canevas WebGL2 / WebAudio)* | Démos interactives isolées | [Inspecteur 3D (29 modèles)](labo/inspecteur-arwing-et-modeles.md) · [Biomes & Océan GGX](labo/biomes-et-shaders.md) · [Scène acoustique 3D](labo/scene-acoustique-3d.md) · [Cartographie ST4D 3D](labo/cartographie-spatiotemporelle-3d.md) · [Caméras & Cinématiques Boss 3D](labo/cinematiques-cameras-3d.md) |
| **Suivi Projet** | Feuille de route et journal des campagnes | [Plan d’action technique](roadmap/action-plan.md) |

---

## Accès Rapides

- **Lancer le jeu en local** : `task play` — détail complet dans [Commandes Taskfile (source unique)](reference/commandes-taskfile.md).
- **Inspecter les 29 modèles 3D** : [Labo Inspecteur Arwing & Modèles](labo/inspecteur-arwing-et-modeles.md).
- **Dashboard Multi-Plateformes (Redmi & Workstation)** : [Référence Benchmarks Multi-Plateformes](reference/benchmarks-mobiles.md).
