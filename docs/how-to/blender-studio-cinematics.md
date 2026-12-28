# How-To : Éditer les Cinématiques & Caméras sur la Timeline/NLA (`IB Cinematics`)

Guide visuel **écran par écran et action par action** pour importer et éditer dans **Blender `5.3.0`** toutes les séquences cinématiques d'Iron Bastion (intros stages, approches & reveals Boss S1–S3, warp inter-secteurs, victoire/mort) avec **scrubbing Timeline synchronisé live (`< 20 ms`)** sur `debugClock` WebGL2, **marqueurs `SIM_EVENT`**, **gizmos de sécurité `2,2 m` sol / `7,5 m` vaisseau**, **rigs articulés d'aperçu** (ailes Arwing, tourelles Boss, 30 vertèbres Mecha-Boa), **faune S3 (`jungle_wildlife`)** et **piste audio VSE synchronisée**.

## En 30 secondes — Les 4 Questions

| Question                              | Réponse simple et concrète                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Qu'est-ce qu'on a fait ?**          | Un pipeline cinématique **JSON-First SSOT** (`assets/studio/cinematics/*.json`, `14` séquences S1–S3 + spline héro) compilé en `src/core/cinematicsBuiltin.js` (parité canonique + SHA-256 CI), évalué à `60 Hz` en **0 allocation** par `src/core/cinematicPlayer.js` (`SPRING_PROFILE` parité-testé contre `cameraSpecs.js`, `0 ULP` runtime préservé + `SPLINE_KEYFRAMES` directement évalués à l'exécution en `WORLD` / `RELATIVE_SHIP` / `RELATIVE_BOSS`), piloté depuis l'onglet Blender **`IB Cinematics`** (`ops_cinematics.py` + `export_cinematics.py`). |
| **À quoi ça sert ?**                  | Prévisualiser et sculpter dans Blender toutes les caméras cinématiques (`IB_Cinema_Cam` + `IB_Cinema_Target` + focale `mm` 1:1 `vFOV` + `Roll`), poser des marqueurs `SIM_EVENT` (`COMMS_PUSH`, `SECTOR_BANNER`, `TRANSITION_VEIL`, `EXPOSURE_PULSE`, `DESATURATE`, `FOG_NEAR`, `AUDIO_*`, `TIME_SCALE`), vérifier la garde `applyCameraSafetyBounds` (`2,2 m` / `7,5 m`) et synchroniser la piste audio VSE sans jamais casser le déterminisme `IBR2`.                                                                                                            |
| **Comment l'utiliser concrètement ?** | Lancer **`task blender:cinematics`** (1 commande) → choisir une séquence S1–S3 (ou **`Import All`** pour charger les `14` actions NLA) → scroller la Timeline (scrubbing live `< 20 ms` vers WebGL2) → ajuster caméra/marqueurs/rigs → **`Clamp Safety`** si alerte rouge → **`Push Spline Live`** puis **`Save JSON`** → **`task blender:cinematics:compile`**.                                                                                                                                                                                                   |
| **Quels garde-fous protègent prod ?** | `src/core/cinematicSchema.js` et `assets/studio/cinematics/*.json` sont **strictement exclus (`0 B`)** de `dist/` (`task boot:budget`), les séquences S1–S3 par défaut restent en `SPRING_PROFILE` (**`0 ULP` drift `IBR2`** sur `task replay:check`), toute durée inférieure à `MIN_TRANSITION_DWELL_SEC` est rejetée (**`0` violation ADR-0018** sur `task replay:audit:transitions`), et `cinematic.scrub` est durci (`127.0.0.1` + `STUDIO_BRIDGE_TOKEN` + rôle `blender`/`cli` + rate-limit `60/s` scrub / `10/s` + `128 KB` patch).                          |

```mermaid
flowchart LR
  U["1. task blender:cinematics"] --> BL["2. Blender 5.3.0 IB Cinematics (Stage 1:1 S1-S3 + Timeline/NLA + Markers + Rigs + VSE Audio)"]
  BL <-->|"WS cinematic.scrub (< 20 ms, 127.0.0.1 + token + role + rate-limit)"| BR["scripts/studio_bridge.mjs"]
  BR <-->|"debugClock seekToTick + live override"| W["3. Iron Bastion WebGL2 (?studio=1&cinematicStudio=1, 0 B dist/)"]
  BL -->|"Save JSON (confinement realpath)"| JSON["assets/studio/cinematics/*.json"]
  JSON -->|"task blender:cinematics:compile (SHA-256 + ADR-0018)"| BUILTIN["src/core/cinematicsBuiltin.js → cinematicPlayer.js (0-alloc 60 Hz)"]
```

---

## Prérequis & Lancement 1-Clic

- Extension `Iron Bastion Studio` installée : `task blender:install-ext`
- Ouverture **1-clic** (démarre le serveur HTTP dev, le bridge WebSocket `127.0.0.1`, le navigateur WebGL2 en mode `?studio=1&cinematicStudio=1` et Blender `5.3.0` sur le stage 1:1 `s1_boss_reveal` avec l'onglet **`IB Cinematics`**, la Timeline et la piste VSE prêts) :

```sh
task blender:cinematics
```

- Mode headless / sans ouverture navigateur : `NO_OPEN=1 task blender:cinematics`.
- Compilation et contrôle de parité CI SHA-256 :

```sh
task blender:cinematics:compile
task blender:cinematics:check
```

---

## Étape 1 — Stage 1:1 S1 Boss Reveal (`IB_Cinema_Cam`, `IB Cinematics` & Marqueurs `SIM_EVENT`)

1. Au lancement de `task blender:cinematics`, Blender charge le stage 1:1 **S1 Ocean** (obstacles couloir d'arène masqués en parité `cullBossArenaObstaclesOnly`), le rig caméra **`IB_Cinema_Cam`** (`sensor_fit = VERTICAL`, `sensor_height = 24 mm`, parité `vFOV` 1:1 avec Three.js) verrouillé sur **`IB_Cinema_Target`** (`TRACK_TO` + driver `ib_cinema_roll_rad`), les pistes acteurs **`IB_Actor_Arwing`** et **`IB_Actor_Boss`**, ainsi que les marqueurs `SIM_EVENT` (`AUDIO_CROSSFADE_BGM`, `FOG_NEAR`, `EXPOSURE_PULSE`).
2. Cliquez **`Import All`** pour charger les **14 séquences** du jeu dans la piste NLA **`IB_Cinematics`** (`stage_intro`, `s1..s3_boss_approach`, `s1..s3_boss_reveal`, `boss_defeated`, `stage_warp`, `dying_dive`, `dying_detonate`, `game_over`, `victory`, `s1_boss_reveal_hero_spline`).

![Étape 1 — S1 Boss Reveal 1:1 : Blender 5.3.0 IB Cinematics (f60, Markers 3, stage Ocean) synchronisé avec Iron Bastion WebGL2](/images/studio/phase4-01-s1-boss-reveal.webp)

---

## Étape 2 — Scrubbing Timeline Live (`< 20 ms`) synchronisé avec `debugClock` WebGL2

1. Cochez **`Live Scrub (<20ms)`** dans **`IB Cinematics`** puis déplacez la tête de lecture sur la Timeline Blender (ex. `frame 20 → frame 95`, `t = 1,58 s` à `60 fps`).
2. Le handler `frame_change_post` (throttlé `<= 60 Hz`) pousse `cinematic.scrub` via `studio_bridge.mjs` vers `studioLiveBridge.js`, qui pilote `debugClock` (`seekToTick` déterministe) et synchronise `camera` + `kin` sans entrer en `PAUSED_PHOTO` (gate `< 20 ms` appliqué strictement dans `scripts/verify_studio_phase4_e2e.mjs` sur chaque scénario live `01`..`06`).

![Étape 2 — Scrubbing Timeline live f95 (t = 1.58s) : synchronisation immédiate du Dreadnought Iron Bastion dans WebGL2](/images/studio/phase4-02-live-scrub.webp)

---

## Étape 3 — Édition `SPLINE_KEYFRAMES` (`WORLD` / `RELATIVE_SHIP` / `RELATIVE_BOSS`) & Push Live

1. Sélectionnez **`s1_boss_reveal_hero_spline`** (mode `SPLINE_KEYFRAMES`, `coordSpace = RELATIVE_BOSS`, interpolation `CATMULL_ROM` / `SMOOTHERSTEP`, `Roll` `-0.14 rad`, `4` marqueurs dont `COMMS_PUSH`), éditez les clés de `IB_Cinema_Cam` / `IB_Cinema_Target` / `Lens (mm)` / `Roll` puis cliquez **`Push Spline Live`**.
2. `studioLiveBridge.js` installe le patch en mémoire dans `cinematicPlayer.js` (`setCinematicOverride`) sans écraser les profils `SPRING_PROFILE` natifs tant que vous n'avez pas sauvegardé (`Save JSON`) ni recompilé (`task blender:cinematics:compile`). Cliquez **`Reset Live`** pour restaurer immédiatement la séquence `SPRING_PROFILE` d'origine.

![Étape 3 — Mode SPLINE_KEYFRAMES Hero Spline (f45, angle 3/4 + roll) poussé en direct vers WebGL2](/images/studio/phase4-03-spline-keyframes.webp)

---

## Étape 4 — Gizmos de Sécurité `applyCameraSafetyBounds` (`2,2 m` sol / `7,5 m` vaisseau)

1. Laissez **`Gizmos`** activé dans **`IB Cinematics`** pour afficher la grille sol **`IB_Safety_Floor_2_2m`** (`Y = floor + 2,2 m`) et les anneaux wireframe 0-face vaisseau **`IB_Safety_Ship_7_5m`** (`R = 7,5 m`, parentés à `IB_Actor_Arwing`, `display_type = WIRE` non obstruants).
2. Si `IB_Cinema_Cam` descend sous `2,2 m` du sol ou pénètre la sphère de `7,5 m`, le gizmo vire immédiatement au **rouge** avec l'alerte **`VIOLATION!`** dans le panneau N. Cliquez **`Clamp Safety`** pour appliquer exactement `applyCameraSafetyBounds` et ré-insérer la clé sécurisée (`SAFE floor 2.20m / ship 7.50m`).

![Étape 4 — Gizmos de sécurité 2.2 m sol / 7.5 m vaisseau et clamp automatique applyCameraSafetyBounds](/images/studio/phase4-04-safety-bounds.webp)

---

## Étape 5 — S2 Red Canyon & Rigs Articulés d'Aperçu (Ailes Arwing & Tourelles Boss)

1. Chargez **`s2_boss_reveal`** (`Canyon Goliath`) : Blender met automatiquement en scène le biome **Red Canyon**, le rig **`IB_Rig_Arwing`** (ailes/ailerons/gouvernes avec contraintes `LIMIT_ROTATION` animés sur la Timeline) et le rig **`IB_Rig_Boss_Turrets`** (`Turret_0..3` avec contraintes `TRACK_TO` verrouillées sur `IB_Actor_Arwing`).
2. Utilisez **`Rebuild Articulated Rigs`** après toute modification d'acteur pour régénérer proprement les armatures légères d'aperçu.

![Étape 5 — Secteur 2 Red Canyon (Canyon Goliath) : rig articulé tourelles Boss + ailes Arwing synchronisé 1:1](/images/studio/phase4-05-s2-canyon-turrets.webp)

---

## Étape 6 — S3 Guiana Amazon (30 Vertèbres Mecha-Boa, Faune S3 `jungle_wildlife` & Piste Audio VSE)

1. Chargez **`s3_boss_reveal`** (`Mecha-Boa`) : Blender instancie la chaîne articulée **`IB_Rig_MechaBoa_Spine`** (**30 vertèbres** `Vertebra_00..29` + `Head` + `Jaw_Upper` / `Jaw_Lower` ondulant sur la Timeline), charge la faune S3 du catalogue **`jungle_wildlife`** (`32` entités Studio au total, `assets-src/blender/scenery/jungle_wildlife.blend`) et synthétise la piste WAV **`.cache/studio/audio/s3_boss_reveal_markers.wav`** montée dans le **VSE** (`IB_Cinema_Audio`, canal `1`, calée au frame près sur les marqueurs `SIM_EVENT`).
2. Cliquez **`Sync VSE Audio`** après tout ajout de marqueur (`Add Marker`) pour régénérer instantanément les signaux sonores synchronisés dans le Sequencer.

![Étape 6 — Secteur 3 Guiana Amazon (Mecha-Boa 30 vertèbres, faune S3 jungle_wildlife et piste audio VSE synchronisée)](/images/studio/phase4-06-s3-mecha-boa-vse.webp)

---

## Contrats Sécurité, Export & Tradeoffs

| Décision                                                                      | Ce qu'on achète (gains mesurés)                                                                                                                                                                                  | Prix / Limites assumées                                                                                         |
| :---------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **Hybride `SPRING_PROFILE` (défaut S1–S3) + `SPLINE_KEYFRAMES`**              | **`0 ULP` drift `IBR2`** garanti sur les 4 replays existants tout en ouvrant l'édition libre Catmull-Rom / Smootherstep / Roll + marqueurs `SIM_EVENT`                                                           | Deux chemins d'évaluation maintenus dans `cinematicPlayer.js` + `cameraSpecs.js` (couverts par tests unitaires) |
| **Compilateur offline `cinematicsBuiltin.js` (`3.5 KB` brut / `+1.5 KB` Br)** | **`0 B`** de JSON/validateur (`cinematicSchema.js`) en `dist/`, zéro fetch réseau au boot, validation canonique + SHA-256 & ADR-0018 avant build                                                                 | Recompilation `task blender:cinematics:compile` requise après `Save JSON` pour figer en prod                    |
| **WAV VSE synthétisé stdlib Python (`.cache/studio/audio/`)**                 | Zéro dépendance externe (`wave` + `struct`), aperçu audible immédiat des marqueurs `SIM_EVENT` dans le VSE Blender, `0 B` commité                                                                                | Signal de repérage synthétique (non substitué au synthé MIDI `bgm-bank.ibsf.bin` du moteur)                     |
| **Scrub WS durci (`60/s` scrub, `10/s` + `128 KB` patch)**                    | Scrubbing temps réel `< 20 ms` (`2,0–18,5 ms` mesurés) + pistes ISO `assets/studio/cinematics/iso_tracks/*.json` (`0.000 m / 0.00°` cam/boss 1:1) sans fuite réseau (`127.0.0.1` + token + rôle `blender`/`cli`) | Limité au loopback local + session token active ; `iso_tracks` strictement dev-only (`0 B` en `dist/`)          |

## Dépannage rapide

- **Erreur `short_dwell` à l'export / compilation** : la durée `durationSec` d'un état transitionnel est inférieure à `MIN_TRANSITION_DWELL_SEC` (ADR-0018). Allongez `frame_end` dans Blender au moins à la durée nominale (`STAGE_INTRO ≥ 0,50 s`, `BOSS_APPROACH ≥ 2,90 s`, `BOSS_REVEAL ≥ 2,20 s`, `BOSS_DEFEATED ≥ 2,70 s`, `STAGE_WARP ≥ 1,70 s`, `DYING_DETONATE ≥ 0,55 s`).
- **Preuve E2E Split-Screen complète** : `task blender:phase4:e2e` (génère les `6` planches `1920×540` PNG + vidéo H.264 `yuv420p` validée `ffprobe`, nettoyage Flatpak garanti `0` processus résiduel).
