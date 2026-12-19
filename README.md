# IRON BASTION — Star Fox Inspired 3D Rail-Shooter

[![version](https://img.shields.io/github/v/tag/yoyonel-lab/iron-bastion?label=version&sort=semver&color=38bdf8)](CHANGELOG.md)
[![license](https://img.shields.io/github/license/yoyonel-lab/iron-bastion?color=34d399)](LICENSE)
[![ci-cd](https://github.com/yoyonel-lab/iron-bastion/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yoyonel-lab/iron-bastion/actions/workflows/ci.yml)
[![docs-pages](https://github.com/yoyonel-lab/iron-bastion/actions/workflows/docs-pages.yml/badge.svg?branch=main)](https://yoyonel-lab.github.io/iron-bastion/)
[![prod o2switch](https://img.shields.io/website?url=https%3A%2F%2F2026-pydbsrt.fr%2Firon-bastion%2F&up_message=online&down_message=offline&label=prod%20o2switch)](https://2026-pydbsrt.fr/iron-bastion/)
[![deployed](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2F2026-pydbsrt.fr%2Firon-bastion%2Fversion.json&query=%24.version&prefix=v&label=deployed&color=22c55e)](https://2026-pydbsrt.fr/iron-bastion/version.json)

Rail-shooter 3D **Three.js `0.187.0`** en ES Modules natifs (zéro bundler en dev, bundle Rolldown immuable en prod), architecture **3 moteurs découplés** (`PhysicsEngine` déterministe `60 Hz` sans Three.js, `GraphicEngine` WebGL2 haute fréquence débloqué, `AudioEngine` Web Audio 100 % procédural) pilotée par une **FSM SSOT** (`13` états) et contrôles multi-plateformes (Clavier/Souris, Tactile multi-touch mobile, Manette Gamepad + rumble).

**Accès en ligne** : **[Jouer (WebGL2)](https://2026-pydbsrt.fr/iron-bastion/)** · **[Documentation & Labo 3D (GitHub Pages)](https://yoyonel-lab.github.io/iron-bastion/)** · **[Miroir Docs o2switch](https://2026-pydbsrt.fr/iron-bastion/docs/)** · **[SoundEngine / BGM](https://2026-pydbsrt.fr/iron-bastion/bgm.html)**

|             Sector 01 — Ocean Oil-Rig & G-Ring             |                Sector 02 — Red Canyon & Goliath                 |                 Sector 03 — Guiana Amazon                  |
| :--------------------------------------------------------: | :-------------------------------------------------------------: | :--------------------------------------------------------: |
| ![Sector 01](docs/public/images/shadows/s1-oilrig-on.webp) | ![Boss Goliath](docs/public/images/shadows/boss2-arena-on.webp) | ![Sector 03](docs/public/images/shadows/s3-jungle-on.webp) |

> Toutes les opérations du projet passent par [Taskfile.yml](Taskfile.yml) (`task <cible>`).

---

## Architecture & points clés

| Domaine                      | Résumé                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rendu WebGL2, GI & AA**    | Pipeline fusionné `AgX + FXAA perceptuel / Specular AA`, **POM AAA** (`6..16 + 4` pas Policarpo, auto-ombrage 6-tap Tatarchuk, fade distance × mip, `6` packs photogrammétrie CC0 S1–S3 + UVs cylindriques sans couture), ciel/nuages panoramiques 2.5D 360° & soleil HDR physique (`sky-dome-360-v3`, `+0` DC / `+0` RT), SpeedLines 100 % GPU (`speed-lines-gpu-v1`), pré-baking binaire boot (`IBGI v2`, `IBUV v1`, `IBBN v1` Bent Normals `SNorm16×2`, `IBTX v1` lossless, `IBSF v1`, `ADR-0020`), AO PBR 3 couches + GTSO analytique `ATVI-TR-19-01`, ombres statiques périodiques `355 m`, cap FPS thermique opt-in (`60/90/120 Hz`) et bundle prod Rolldown. |
| **Pyrotechnie Volumétrique** | Shader unifié `pyro-unified-v1` (5 passes, octogones TBDR, textures séparées `153 Ko`), explosions PBR corps noir + 3 palettes (Kérosène, Nova Cyan, Boss Crimson), fumées curl-noise, étincelles velocity-stretched, flammes multi-langues, lumières océan (`0` `PointLight`), `uBlastWave` PostFX et sliders live `SMOKE BRIGHTNESS`/`OPACITY`.                                                                                                                                                                                                                                             |
| **Eau & Hydrodynamique**     | Océan et fleuves GGX S1–S3, **houle 3D Gerstner 4 ondes S1/S2** (grille corridor-dense, crêtes écumeuses, colliers/sillages/flottaison synchronisés, S3 calme), réflexions planaires paresseuses avec flou anisotrope 3 passes (loi de Thalès), pénétration eau zéro-FBO (stencil 1-bit + _Rooster-Tail_ + sillages 1:1).                                                                                                                                                                                                                                                                     |
| **Arwing V2 & Visuels**      | Géométrie swept-arrow haute définition (`ArwingRig.js`), **matériaux PBR AAA** (`normalMap` panneaux/rivets/nervures `w1-*.ibtx`, vernis aérospatial double-lobe `clearcoat` modulé par fini sur `HIGH`/`ULTRA`, verrière furtive F-22 `iridescence`, titane/gunmetal usiné CC0 `Metal032` et chauffe thermique tuyère `uBoostHeat` 0-GC), **reflets dynamiques 360° temps réel** (`ADR-0015`), livrées PBR (`6` presets + `CUSTOM`, Hangar 3D) et réticule SVG 1:1.                                                                                                                          |
| **Physique, Binaire & ST4D** | Multi-OBB auto-dérivés des meshes 3D (`39` volumes, verrou CI), 4 replays binaires **`IBR2`** 100 % déterministes `0`-bombe (checkpoints `192 o`, lecteur YouTube, parseur/validateur CLI pur-Rust `tools/ib-ibr2` `#![forbid(unsafe_code)]`), traces **`IBT1`**, datasets **`ST4T`/`IBBH`** et cartographie `Ω`.                                                                                                                                                                                                                                                                             |
| **Audio & Perf Matérielle**  | Moteur Web Audio **hybride Orchestral (`FluidR3_GM` MIT `IBSF v1` `231 Ko` `.br`) / Synthé** sur **6 partitions Standard MIDI (`.mid`, éditables DAW, `Int32Array` `ADR-0017`)** (`-73 %` latence Android, `-31,4 %` CPU WebAudio / `+4,8 %` FPS Redmi 120 Hz), télémétrie anonyme `PHP 8.3 + SQLite` et **`64` runs** matériels archivés (**Redmi Note 13 Pro+ 5G Mali-G610** & **Workstation Vulkan**).                                                                                                                                                                                     |

<details>
<summary>Spécifications techniques détaillées (shaders, inspecteurs F2–F7, pipeline binaire, benchmarks)</summary>

- **Optique, Nuages 2.5D, GI & AO** : ciel panoramique photographique 2.5D double-couche seamless 360° (`sky-dome-360-v3`, `textureGrad` anti-couture `±π`, atlas WebP `2048×512` full / `1024×256` lite mobile + ombres océan analytiques, `ADR-0016`), limb darkening Eddington/Hestroffer-Magnan, Mie double-lobe HG, transmittance nuages Beer-Lambert, lens flare anamorphique WebGL2 single-pass TBDR (`ANY_SAMPLES_PASSED_CONSERVATIVE`), `IBGI` v2 `5×4×32` Ambient Cubes (HL2, 4-fetch GPU) sur BVH triangles réels (`uGiSliceLut`, verrou `task gi:bake:check`), **Per-Pixel BVH AO Atlas R8 (`11` atlas sectoriels `subRect` couvrant `28` entités S1+S2+S3 + Arwing global, blend progressif `220 ms` anti-pop-in `mix(vVertAo, bakedAo)`, verrou GPU WebGL2 `readPixels` `0 %` bleed mips 0..2 prouvé sur Desktop Vulkan & Mali-G610, Multi-Bounce AO chromatique RGB `ATVI-TR-19-01` Eq. 33, `+0` shader `88/95`, `ADR-0019`)**, _Shadow Inspector `F6`_ (_Micro-Patchs Atty 2006_), _GI Inspector `F7`_ lazy, audit VRAM `task audit:gpu` (`ADR-0001`, `ADR-0005`, `ADR-0008`).
- **Pyrotechnie PBR (`ADR-0014`)** : `pyroVfx.js` + `pyroContinuous.js` (`0` GC, `GPU_PYRO_BUDGETS` SSOT par preset), érosion `R8` Early Discard, advection flowmap 2-phases centrée (`HIGH`) / 1-phase monotone (`MOBILE`), tri Shell Ciura 0-GC, couplage splash eau basse altitude, bench 6 stages `task perf:pyro` / `task perf:pyro:adb`.
- **Reflets Dynamiques 360° Arwing (`ADR-0015`)** : `shipReflections.js` réutilisant la scène proxy `waterReflections.js` + plan d'eau biome (`2` tris), capture amortie 1 face/pas + `gl.generateMipmap` matériel WebGL2 (`56 Ko` `32 px` Eco sur `MOBILE` → `352 Ko` `64 px` HalfFloat `HIGH` → `1.4 Mo` `128 px` `ULTRA`, `0` alloc `PMREMGenerator`), **reflets analytiques PBR d'explosions pyro** (`SHARED_SHIP_EXPLO_LIGHT_UNIFORMS`, `0` FBO / `0` VRAM, 3 palettes sur coque + verrière), 3 vues debug dédiées (`1` Chrome, `2` Croix 2D 6 faces, `3` Cube 3D englobant `7.4 m` via `task play:ship-reflections`), `roughnessMap` ORMH calibrée, IBL studio Hangar, `task probe:ship-reflections` & `task perf:ship-reflections`.
- **Hydrodynamique** : houle 3D Gerstner SSOT 4 ondes S1/S2 (`WATER_SWELL_SPEC` JS↔GLSL à phase invariante `∂φ/∂biomeMix = 0`, maillage corridor-dense `56×72`→`96×120`, whitecaps crêtes, curseurs live `F3` _Water Shadows (`60 %` défaut) / Wave Height / Speed / Whitecaps_, flottaison visuelle craft surface/radeaux, zéro-clipping colliers/sillages/pénétration), pyramide de flou optique (`+84 Ko` HIGH, `0 Ko` MOBILE), bande mouillée capillaire `5a`, éclaboussures/rides 1:1.
- **Simulation & Replays** : `14` OBB Arwing V2 + `10` ennemis + `3` boss + `12` décors (`task hitboxes:check`, `ADR-0007`), verrous transitions S1–S3 (`transitionContract.js`, ledger `96` slots 0-GC, scan binaire PHP, `task replay:audit:transitions`, `ADR-0018`), parité bit-à-bit Headless ↔ WebGL2 (`task replay:check` + `task replay:verify`), formats binaires `IBR2` / `IBT1` / `ST4T` / `IBBH` (`ADR-0011`–`0013`), persistance cloud hybride (`pagehide` `keepalive ≤ 56 KiB` + fallback WAL `localStorage`, seuil `5 s`, checkpoint `20 s` anti-crash, upgrade atomique serveur `INTERRUPTED → terminal`, FSM 22 scénarios), enregistrement OBS 1080p60 (`task replay:video`).
- **Télémétrie, Cohérence Architecture, Outillage Rust & CI** : dashboard Web Awesome 3.15 (`ADR-0010`), monitoring CD RPi4 privé (pastille header + onglet **`CD / RPi4`**, `cd_status.json` hors webroot `0600`, plafond `128 KiB`, seuils `STALE` `20 min` / `DOWN` `35 min`), **gouvernance topologique `IBCG` v1 (Sweet Spot `0.7081`, `0` super-hub `d_eff ≥ 15`, `0` fichier `> 1 000` LOC, `-98.4% walkCost`, `55` snapshots `19.5 KiB`)** (`task coherence:*`, gate CI strict `SCC = 0` / `DAG = 0`, 6 axes anti-Goodhart, Context Pack LLM ≤ 40 lignes, historique binaire & Observatoire VitePress, `ADR-0021`), workspace Cargo Rust `tools/` (`ib-ibr2` `#![forbid(unsafe_code)]`, `555 KiB`, MSRV `1.88`, parité `IBR2` + `ib-ao-baker` BVH SAH `rayon` & WebP lossless pur-Rust sans Pillow + Wave 2 `#175` : `ib-poller` ARM64 musl `678 KiB` / `2.0 MB` RSS, `ib-postmortem` `18.8 ms` parité 5 axes, `ib-soundbank` SF2→IBSF `12.0×` bit-exact + WAV, `task qa:rust` / `tools:ao-baker:build` / `tools:ibr2:bench` / `tools:wave2:bench`), `20` jobs GitHub Actions (`qa-rust`, `zizmor`, `Opengrep`, `osv-scanner` incluant `tools/Cargo.lock` RUSTSEC, `Psalm`, `ffuf`, `gitleaks`, couverture `>= 80 %` par fichier).

</details>

---

## Contrôles & mappings visuels

![Mapping Clavier AZERTY/QWERTY et Souris](docs/public/images/controls/layout-keyboard-mouse.svg)

<details>
<summary><strong>Manette PlayStation (DualShock / DualSense) &amp; Xbox</strong> — afficher le schéma complet</summary>

![Mapping Manette PlayStation DualShock et Xbox](docs/public/images/controls/layout-gamepad.svg)

</details>

<details>
<summary><strong>Tactile Mobile Paysage (Android / iOS)</strong> — afficher le schéma complet</summary>

![Mapping Tactile Mobile Paysage](docs/public/images/controls/layout-mobile-touch.svg)

</details>

Guide complet (banc d'essai 3D interactif **Controls Guide** façon Star Wing avec Arwing pilotable en direct Clavier-Souris / Manette / Tactile + schémas CAD live, remappage clavier + détection conflits, sliders deadzone/sensibilité/courbe manette, navigation menus, manettes & adaptateurs USB **DS2/DS3/DS4**, accessibilité `Reduce Motion` / `UI Scale` / `forced-colors`, cellule endommagée, lecteur replay YouTube, `?touch=1`) : **[Contrôles, Tactile & Manette](https://yoyonel-lab.github.io/iron-bastion/how-to/controles-et-entrees)** · **[Personnaliser & Auditer l’UI](https://yoyonel-lab.github.io/iron-bastion/how-to/personnaliser-et-auditer-ui)**.

---

## Démarrage rapide

**Prérequis** : `Node.js >= 24`, [`go-task`](https://taskfile.dev/) (`task`), optionnel `Rust/Cargo` (workspace CLI `tools/`), optionnel `Docker` (télémétrie & replays PHP 8.3 locaux).

```sh
task play        # Lancer le jeu en local dans le navigateur
task doc         # Démarrer le portail documentaire VitePress (MathJax SVG + Labo 3D)
task verify      # Audit sécurité, QA statique, tests unitaires (>= 80 %) et E2E
```

Référence complète des cibles et variables (`PORT`, `HOST`, `OUT_DIR`, `QR_ARGS`) : **[Commandes Taskfile](https://yoyonel-lab.github.io/iron-bastion/reference/commandes-taskfile)** (`task --list` en terminal).

---

## Documentation (Portail VitePress)

La documentation complète (MathJax vectoriel, diagrammes Mermaid, **Labo 3D Three.js** et **Dashboard Benchmarks interactif**) est hébergée sur **[GitHub Pages](https://yoyonel-lab.github.io/iron-bastion/)** _(miroir live : [o2switch](https://2026-pydbsrt.fr/iron-bastion/docs/))_ :

| Section Diátaxis                                                                                       | Contenu clé                                                                                                                                                                                                                                                                                                                                                           |
| :----------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Tutoriels](https://yoyonel-lab.github.io/iron-bastion/tutoriels/premier-vol)**                      | Premier vol & combat · Campagne benchmark ADB sur smartphone réel                                                                                                                                                                                                                                                                                                     |
| **[How-To (Guides)](https://yoyonel-lab.github.io/iron-bastion/how-to/controles-et-entrees)**          | Contrôles · Inspecteur CLI/TUI `IBR2` · Hitboxes OBB · Audit UI · Profiling · OBS/YouTube · CI/CD & GitHub Pages                                                                                                                                                                                                                                                      |
| **[Référence](https://yoyonel-lab.github.io/iron-bastion/reference/commandes-taskfile)**               | Commandes Taskfile · Format binaire `IBR2` · Arwing V2 · **[Matériaux & Textures Décors](https://yoyonel-lab.github.io/iron-bastion/reference/materiaux-textures-decors)** · Design System · Presets & télémétrie · **[Benchmarks Multi-Plateformes](https://yoyonel-lab.github.io/iron-bastion/reference/benchmarks-mobiles)**                                       |
| **[Explications](https://yoyonel-lab.github.io/iron-bastion/explanation/boucle-et-rendu-webgl2)**      | WebGL2 · FXAA/Specular AA · Soleil HDR · Nuages 2.5D 360° · Reflets 360° Arwing · GI `IBGI` · AO PBR · Ombres `F6` · Eau S1–S3 · FSM · ST4D (`Ω`) · Audio · Perf mobile                                                                                                                                                                                               |
| **[ADR (`21` décisions)](https://yoyonel-lab.github.io/iron-bastion/adr/)**                            | Décisions d'architecture `ADR-0001` à `ADR-0021` (GI `IBGI v2`, caméras, Design System, FXAA, OBB, Rolldown, SQLite, migration binaire, pyrotechnie PBR, reflets 360° Arwing, ciel/nuages 2.5D, BGM Standard MIDI `IBSF v1`, verrous transitions S1–S3, Baked AO R8 atlas partagés, pré-baking boot `IBUV v1` / `IBTX v1`, graphe de cohérence topologique `IBCG` v1) |
| **[Labo 3D Interactif](https://yoyonel-lab.github.io/iron-bastion/labo/inspecteur-arwing-et-modeles)** | Inspecteur 3D (`29` modèles Three.js) · Caméras & cinématiques 3D · Biomes GGX · Pyrotechnie PBR 3D · Scène acoustique 3D · Cartographie ST4D 3D · **Observatoire Cohérence Architecture (`IBCG` v1)**                                                                                                                                                                |

**Suivi & gouvernance (dépôt)** : [Plan d’action technique](docs/roadmap/action-plan.md) · [Changelog](CHANGELOG.md) · [Politique de sécurité](SECURITY.md) · [Sources VitePress (`docs/`)](docs/index.md)
