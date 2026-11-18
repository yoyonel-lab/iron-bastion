# Iron Bastion — Documentation Technique

Portail d'architecture et d'inspection 3D temps réel du rail-shooter **Iron Bastion** (**Three.js `0.170.0`** en ES Modules natifs sans bundler, physique découplée à `60Hz`, rendu haute fréquence débloqué et synthèse **Web Audio API** 100 % procédurale).

<ThreeModelViewer initial-model="arwing" :height="380" />

---

## Pôles Documentaires (Architecture Diátaxis)

| Pôle | Contenu technique | Page |
| :--- | :--- | :--- |
| **Guide & Contrôles** | Commandes `Taskfile`, pilotage Clavier / Souris / Tactile / Manette, Mode Photo (`P`), Studio BGM | [Quickstart & Contrôles](guides/quickstart-and-controls.md) |
| **Boucle & Pipeline WebGL2** | Accumulateur `60Hz` + interpolation `alpha`, passe post-FX fusionnée `AgX + CinematicLens`, POM `6+1`, labo 3D des biomes | [Boucle & Pipeline WebGL2](architecture/render-and-loop.md) |
| **Mémoire, Batching & Pools** | `ArenaPool` `O(1)` (`Int16Array`), fusion statique par matériau (`mergeStaticParts`), `freezeStaticMatrices`, `InstancedMesh` | [Mémoire, Batching & Pools](architecture/memory-and-pools.md) |
| **Moteur Audio (`SoundEngine`)** | Synthèse spectrale `PeriodicWave` (Violon, Alto, Trompette, Basse), percussions physiques (Caisse claire 4 couches, Timbales Bessel), spatialisation 3D Pinna + scène 3D Three.js interactive | [Moteur Audio Procédural](architecture/audio-engine.md) |
| **Performance Mobile (`60–80 FPS`)** | Profilage CDP workstation (`task perf:mobile`) et ADB sur **Redmi Note 13 Pro+ 5G** (`task perf:adb`, `Mali-G610 MC4`) | [Performance Mobile](architecture/mobile-performance.md) |
| **Benchmarks Mobiles & Historique** | Tableau de bord interactif multi-presets (`MOBILE` → `ULTRA`), archivage SQLite & traces `.gz` (`task perf:matrix`) | [Benchmarks Mobiles](architecture/mobile-benchmarks.md) |
| **Inspecteur 3D Interactif** | Visionneuse Three.js en direct des 14 modèles loftés (Arwing, escadrilles, Bosses, plateformes, ponts et G-Rings) | [Inspecteur 3D Interactif](entities/3d-models.md) |
| **Plan d’action & Suivi** | Feuille de route P0/P1/P2 calibrée sur le code et les benchmarks (Rendu, Audio, Transitions, Architecture, Docs, CI) | [Plan d’action technique](roadmap/action-plan.md) |

---

## Commandes Opérationnelles (`Taskfile.yml`)

Toutes les opérations du projet sont déclarées dans `Taskfile.yml` :

| Commande | Description |
| :--- | :--- |
| `task play` | Démarre le serveur HTTP statique et ouvre le jeu dans le navigateur |
| `task bgm` | Ouvre le studio d'audition et de mixage multipiste `bgm.html` |
| `task serve:lan` / `task qr` | Sert le jeu sur le LAN avec génération des QR-Codes de test mobile |
| `task doc` / `task doc:check` | Lance le serveur VitePress local ou vérifie le build statique de la documentation |
| `task qa` | Exécute Prettier, ESLint/SonarJS (`complexité cognitive <= 15`), audit CVE et tests unitaires (`node --test`) |
| `task verify` | Exécute `check` + `qa` + tests E2E WebGL (`test:e2e`) + tests E2E multi-touch (`test:e2e:touch`) |
| `task perf:mobile` | Simule la cible Redmi Note 13 Pro+ 5G sur workstation (`CPU 4x`, `DPR 3`, Vulkan + trace CDP) |
| `task perf:adb` | Profile en direct un smartphone Android connecté via ADB (`Chrome DevTools` + trace GPU/WebAudio) |
| `task perf:matrix` | Exécute la matrice **5 Presets × 4 Stages × 5s** via ADB, archive (`benchmarks.sqlite` + `.gz`) et exporte vers `docs/` |
| `task perf:db:rebuild` / `task perf:db:status` | Reconstruit l'index SQLite depuis les `profile.v1.json` ou affiche les moyennes historiques |
