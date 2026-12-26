---
title: "Référence — Matrice des 9 Couches, Contrats & Verrous CI"
description: "Référence technique complète des 9 couches d'Iron Bastion, de leurs règles d'import, des contrats d'API frontières et des verrous de CI (v0.31.0)."
---

# Référence — Matrice des 9 Couches, Contrats & Verrous CI

> [!NOTE] Objectif de référence
> Ce document répertorie de manière exhaustive les règles d'importation validées par [`eslint.config.mjs`](../../eslint.config.mjs), les modules frontières clés et les verrous CI garantissant l'intégrité architecturale.

---

## 1. Matrice des droits d'import (SSOT `eslint.config.mjs`)

| Couche | Dossier | Rôle principal | Imports autorisés | Imports interdits | Accès DOM `document` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Core** | `src/core/` | Constantes, specs, FSM, types purs | `./core/*` uniquement | `../physics/*`, `../entities/*`, `../gameplay/*`, `../graphics/*`, `../audio/*`, `../input/*`, `../ui/*`, `../app/*` | Non restreint (pur par convention) |
| **2. Physics** | `src/physics/` | Collisions, OBB, SAT, vecteurs | `../core/*`, `./physics/*` | `../graphics/*`, `../audio/*`, `../ui/*`, `../app/*`, `../input/*`, `../entities/*` | Interdit (`eslint`) |
| **3. Entities** | `src/entities/` | Modèles 3D, Arwing, Ennemis, Boss | `../core/*`, `../physics/*`, `../graphics/*`, `./entities/*` | `../gameplay/*`, `../audio/*`, `../ui/*`, `../app/*`, `../input/*` | Non restreint (pur 3D) |
| **4. Gameplay** | `src/gameplay/` | Logique de simulation & combat | `../core/*`, `../physics/*`, `../entities/*`, `../input/actions.js`, `./gameplay/*` | `../audio/*`, `../ui/*`, `../graphics/*`, `../app/*`, périphériques `../input/*` (`haptics`, `gamepad`, `touchControls`, `keyboardMouse`) | Interdit (`eslint`) |
| **5. Graphics** | `src/graphics/` | Three.js, shaders, PBR, post-FX | `../core/*`, `../physics/*`, `./graphics/*` | `../audio/*`, `../input/*`, `../app/*`, `../gameplay/*`, `../ui/*`, `../entities/*` | Non restreint (WebGL2/canvas) |
| **6. Audio** | `src/audio/` | Moteur Web Audio & synthèse | `../core/*`, `./audio/*` | `../graphics/*`, `../physics/*`, `../gameplay/*`, `../ui/*`, `../app/*`, `../entities/*` | Non restreint (WebAudio) |
| **7. Input** | `src/input/` | Clavier, manette, tactile, actions | `../core/*`, `./input/*` | `../gameplay/*`, `../audio/*`, `../ui/*`, `../graphics/*`, `../app/*`, `../physics/*` | Interdit sur `actions`, `keyboardMouse`, `gamepad` (autorisé sur `touchControls`) |
| **8. UI** | `src/ui/` | Présentation pure, state, CSS | `../core/*`, `./ui/*` | `../gameplay/*`, `../physics/*`, `../entities/*`, `../graphics/*`, `../audio/*`, `../input/*`, `../app/*` | Autorisé (monopole DOM) |
| **9. App** | `src/app/` | Composition Root & orchestration | Toutes les couches (`core` à `ui`) | Aucune restriction d'import descendante | Interdit sur `outboxConsumer`, `appController`, `profilerProvider`, `dynamicResScaler`, `src/main.js` (autorisé sur boot/adapters) |

---

## 2. Catalogue des APIs & Contrats de frontière

| Module / Fichier | Rôle / Contrat | Producteurs principaux | Consommateurs principaux |
| :--- | :--- | :--- | :--- |
| [`src/core/outbox.js`](../../src/core/outbox.js) | Définition des types d'événements (`SIM_EVENT`) | Simulation (`gameplay/`) | [`src/app/outboxConsumer.js`](../../src/app/outboxConsumer.js) |
| [`src/app/outboxConsumer.js`](../../src/app/outboxConsumer.js) | Dépile l'outbox et route vers audio/ui/haptics | Outbox / Simulation | [`src/app/appController.js`](../../src/app/appController.js) |
| [`src/input/actions.js`](../../src/input/actions.js) | Actions normalisées (roll, fire, lock) | Adaptateurs input (`keyboard`, `gamepad`) | Boucle de jeu principale |
| [`src/app/sectorEntitiesRegistry.js`](../../src/app/sectorEntitiesRegistry.js) | Manifeste statique des entités et boss par secteur | Définition des mondes | [`src/app/sectorLifecycle.js`](../../src/app/sectorLifecycle.js) |
| [`src/ui/settingsSchema.js`](../../src/ui/settingsSchema.js) | Schéma déclaratif des sliders et sélecteurs UI | Panneau de configuration | Panneau paramètres & persistance |

---

## 3. Verrous automatisés en CI

| Verrou CI | Commande Taskfile associée | Invariant vérifié | Type d'échec |
| :--- | :--- | :--- | :--- |
| **ESLint DAG & DOM** | `task lint` | Respect strict des restrictions d'import à 9 couches et du monopole de `document`. | **Bloquant CI** (`exit != 0`) |
| **IBCG Topologie** | `task coherence:check` | Absence totale de cycles SCC et de fuites de DAG sur le graphe de dépendances. | **Bloquant CI** (`exit != 0`) |
| **Contrats PBR & Hitboxes** | `task hitboxes:check` & tests unitaires `pbr-manifest` | Parité géométrie 3D ↔ multi-OBB (`scripts/sync_hitboxes.mjs --check`) et intégrité SHA-256 `assets/textures/pbr-manifest.json`. | **Bloquant CI** (`exit != 0`) |
| **Anti-Blind-Sleeps (strict `0`)** | `task check` / `task check:fast` | [`scripts/check_blind_sleeps.mjs`](../../scripts/check_blind_sleeps.mjs) : strict `0` attente aveugle (`sleep`, `usleep`, `time.sleep`, `thread::sleep`, `new Promise(...setTimeout...)`, `timers/promises`) sur JS/MJS/TS/PY/PHP/RS/SH/YAML ; seules les 4 catégories lexicales `sleep-allow: <bench-window\|anti-bruteforce\|blender-job-poll\|frame-yield>` sont autorisées et tout fichier ratchet est interdit. | **Bloquant CI** (`exit != 0`) |

### Primitives événementielles canoniques (zéro `sleep` aveugle)

| Module | Primitives événementielles SSOT | Remplace |
| :--- | :--- | :--- |
| [`scripts/lib/cdp.mjs`](../../scripts/lib/cdp.mjs) | `waitServerReady`, `startStaticServerReady`, `waitProcessExit`, `waitForPageTarget`, `waitCdpEvent`, `navigateAndWaitLoad`, `waitFrames`, `waitUntil`, `waitSimDelta` | Boucles `sleep` bind HTTP, process exit, navigation & rendu WebGL2 |
| [`scripts/lib/adb_cdp.mjs`](../../scripts/lib/adb_cdp.mjs) | `findAndroidTarget`, `wakeAndroidDisplay120Hz`, `openAndroidSession`, `startServeSh` | Attentes arbitraires ouverture onglet Brave ADB & DevTools |
| [`scripts/lib/obs_env.mjs`](../../scripts/lib/obs_env.mjs) | `findWindowByClass` (`xprop -root -spy`), `waitPulseAudioSinkInput` (`pactl subscribe`) | Polling X11 fenêtre Chromium & attachement sink PulseAudio/PipeWire |
| [`scripts/lib/docker_apache.mjs`](../../scripts/lib/docker_apache.mjs) | `waitApacheDockerReady`, `waitIpv6DadSettled` | Boucles `sleep` démarrage conteneur PHP 8.3/Apache & IPv6 DAD |
| [`tests/helpers/asyncWait.mjs`](../../tests/helpers/asyncWait.mjs) | `flushMicrotasks`, `createDeferred`, `createConditionWaiter` | `setTimeout(..., 10..200)` dans les tests unitaires `node:test` |

---

## Voir aussi
- [`/explanation/architecture-couches-et-communications`](/explanation/architecture-couches-et-communications)
- [`/explanation/coherence-topologique-et-dette`](/explanation/coherence-topologique-et-dette)
- [`/reference/commandes-taskfile`](/reference/commandes-taskfile)
