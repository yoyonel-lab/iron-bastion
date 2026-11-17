# Iron Bastion — Documentation

Portail technique du rail-shooter 3D **Iron Bastion** (Three.js `0.170.0` en ES Modules natifs, sans bundler, avec synthèse Web Audio procédurale).

## Pôles documentaires (Diátaxis)

| Pôle | Contenu | Fichier |
|---|---|---|
| **Guide & Contrôles** | Lancement via `Taskfile`, contrôles clavier / souris / tactile / manette, Mode Photo | [Quickstart & Contrôles](guides/quickstart-and-controls.md) |
| **Mémoire & Pools** | `ArenaPool` O(1), pré-allocation GPU/CPU, machine à états `LIFE_STATE`, bilan GC | [Mémoire & Pools](architecture/memory-and-pools.md) |
| **Boucle & Rendu** | Pas fixe `60Hz` + rendu débloqué, interpolation, pipeline `EffectComposer` & biomes | [Boucle & Pipeline de Rendu](architecture/render-and-loop.md) |
| **Vues 3D Live** | Inspecteur Three.js interactif des vaisseaux et bosses directement dans la doc | [Inspecteur 3D Interactif](entities/3d-models.md) |

## Commandes principales (`Taskfile.yml`)

- `task serve` : démarre le serveur HTTP local.
- `task play` : démarre le serveur et ouvre le jeu dans le navigateur.
- `task doc` : démarre le serveur de documentation VitePress (`task doc:build` pour compiler).
- `task qa` : formatage Prettier, ESLint/SonarJS (complexité cognitive `<= 15`), audit CVE, tests unitaires + couverture.
- `task verify` : chaîne complète (`check` + `qa` + E2E WebGL headless + E2E multi-touch).
