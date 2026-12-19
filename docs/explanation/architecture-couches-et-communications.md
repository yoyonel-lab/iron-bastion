---
title: "Architecture en 9 couches, Communications & Gouvernance des Couplages"
description: "Explication détaillée de l'architecture modulaire à 9 couches strictes, des 5 patterns de communication inter-couches et des verrous anti-dérive d'Iron Bastion (v0.31.0)."
---

# Architecture en 9 couches, Communications & Gouvernance des Couplages

> [!NOTE] Version et métriques de référence (`v0.31.0`)
> L'architecture d'Iron Bastion repose sur un graphe topologique strict validé à `C_struct = 0.7081`, avec **0 cycle SCC** et **0 fuite de dépendance DAG** sur 224 modules et 780 arêtes ESM.

---

## 1. Le DAG strict à 9 couches et la Composition Root (`src/app/`)

Le code source d'Iron Bastion (`src/`) est strictement cloisonné en **9 couches hiérarchiques** dans lesquelles chaque dossier ne peut importer que des dossiers situés **au même niveau ou en dessous** (descendant strict), avec un isolement total entre branches sœurs.

```mermaid
flowchart TB
    app["9. app/ (Composition Root & Orchestration)"]
    ui["8. ui/ (Présentation pure, State, CSS)"]
    input["7. input/ (Adapteurs de saisie: Clavier, Manette, Tactile)"]
    audio["6. audio/ (Moteur Audio Web Audio / Synthèse)"]
    graphics["5. graphics/ (Three.js, Shaders, PBR, Post-FX)"]
    gameplay["4. gameplay/ (Logique de simulation, Combat, Boss FSM)"]
    entities["3. entities/ (Modèles 3D, Arwing, Ennemis, Décors)"]
    physics["2. physics/ (Collisions, OBB, SAT, Vecteurs)"]
    core["1. core/ (SSOT purs, Specs, Constantes, FSM)"]

    app --> ui
    app --> input
    app --> audio
    app --> graphics
    app --> gameplay
    app --> entities
    app --> physics
    app --> core

    ui --> core
    input --> core
    audio --> core
    graphics --> physics
    graphics --> core
    gameplay --> physics
    gameplay --> entities
    gameplay --> core
    entities --> graphics
    entities --> physics
    entities --> core
    physics --> core
```

### Le rôle de `src/app/` comme Composition Root
La couche `src/app/` fait office de **Composition Root**. C'est le seul endroit autorisé à instancier les moteurs, connecter les bus d'événements, orchestrer les abonnements et lier les couches aveugles entre elles sans jamais violer l'asymétrie des dépendances.

---

## 2. Les 5 modèles de communication / APIs entre composants

Pour maintenir le découplage strict entre les couches (notamment entre la simulation pure `gameplay/` / `physics/` et la présentation `graphics/`, `audio/`, `ui/`), Iron Bastion utilise 5 patterns bien définis :

### 1. Contrats SSOT purs (`src/core/`)
Les spécifications fondamentales sont centralisées dans `src/core/` (ex: [`src/core/worldSpecs.js`](../../src/core/worldSpecs.js), [`src/core/keyBindings.js`](../../src/core/keyBindings.js), [`src/core/settingsSpecs.js`](../../src/core/settingsSpecs.js)). Aucun état mutable global n'y réside : uniquement des constantes immuables (`Object.freeze`) et des fonctions pures de calcul géométrique ou de configuration.

### 2. Bus d'actions d'entrée normalisé (`src/input/`)
Les périphériques (clavier, souris, manette gamepad, commandes tactiles) traduisent les entrées brutes en un contrat d'actions normalisé ([`src/input/actions.js`](../../src/input/actions.js), ex: `triggerBarrelRoll`, `pressBankButton`, `setFire`) manipulé par la boucle principale sans connaître la nature physique du contrôleur.

### 3. Outbox événementielle (`src/app/outboxConsumer.js`)
La simulation [`src/gameplay/`](../../src/gameplay/) ne touche jamais directement l'audio, le rendu graphique ou l'UI. Elle produit des événements dans une `outbox` consommée à chaque frame par [`src/app/outboxConsumer.js`](../../src/app/outboxConsumer.js).

```mermaid
sequenceDiagram
    participant Sim as gameplay/ (Simulation)
    participant Outbox as Core Outbox
    participant Consumer as app/outboxConsumer.js
    participant Audio as audio/ (AudioEngine)
    participant UI as ui/ / haptics

    Sim->>Outbox: Émet SIM_EVENT (ex: HAPTIC_EXPLOSION, COMMS_PUSH)
    Note over Sim,Outbox: Zéro import direct audio/UI/graphics depuis la simulation
    Consumer->>Outbox: Dépile les événements à chaque tick
    Consumer->>Audio: Déclenche les sons / BGM
    Consumer->>UI: Met à jour les bannières, popups et retours haptiques
```

### 4. Injection de dépendances & Registres déclaratifs
Les secteurs, entités et ressources sont déclarés via des manifestes immuables (ex: [`src/app/sectorEntitiesRegistry.js`](../../src/app/sectorEntitiesRegistry.js)) et initialisés de manière asynchrone par [`src/app/sectorLifecycle.js`](../../src/app/sectorLifecycle.js).

```mermaid
flowchart LR
    Manifest["sectorEntitiesRegistry.js (Manifeste statique)"] --> Lifecycle["sectorLifecycle.js (Cycle de vie)"]
    Lifecycle --> Entities["entities/ (Arwing, Boss, Décors)"]
    Lifecycle --> Graphics["graphics/ (GPU, AO R8, Shaders)"]
    App["appController.js (Composition Root)"] --> Lifecycle
```

### 5. UI pure pilotée par schéma (`src/ui/`)
L'interface [`src/ui/settingsSchema.js`](../../src/ui/settingsSchema.js) définit de façon purement déclarative les curseurs et sélecteurs. Le DOM est strictement isolé (`eslint.config.mjs` interdit l'accès à `document` en dehors de `src/ui/` et des adaptateurs de boot).

---

## 3. Les 3 verrous anti-dérive

1. **Linting ESLint des frontières (`eslint.config.mjs`)** : Interdiction formelle d'importer une couche supérieure ou transverse interdite, et restriction stricte de l'objet global `document`.
2. **IBCG (Iron Bastion Coherence Graph)** : Analyse statique continue du graphe de dépendances pour détecter les cycles SCC et les fuites DAG (`task coherence:check`).
3. **Contrats binaires et d'intégrité (SHA-256)** : Vérification stricte des budgets de préfetch, des textures AO R8 et des formats de relecture IBR2 en CI.

---

## 4. Tradeoffs assumés

| Ce qu'on achète (Gains) | À quel prix (Coûts & Contraintes) |
| :--- | :--- |
| **Modularité totale et testabilité unitaire** : chaque composant s'isole facilement. | **Verbosité accrue** : passage obligatoire par des manifests et des adaptateurs d'outbox. |
| **Stabilité architecturale** : 0 cycle SCC garanti en CI (`task coherence:check`). | **Rigidité des imports** : impossibilité d'accéder à l'état global depuis les sous-couches. |
| **Performance mobile 120 Hz** : séparation nette entre calculs de simulation et rendu lourd. | **Discipline stricte** : interdiction absolue de contourner le Composition Root (`src/app/`). |

---

## Pour aller plus loin
- Consulter la [`/reference/matrice-couches-et-apis`](/reference/matrice-couches-et-apis)
- Étudier la [`/explanation/coherence-topologique-et-dette`](/explanation/coherence-topologique-et-dette)
- Guide méthodologique : [`/how-to/evaluer-coherence-pr`](/how-to/evaluer-coherence-pr)
- ADRs de référence : [`/adr/0004-architecture-dual-channel-ui-moteur`](/adr/0004-architecture-dual-channel-ui-moteur) et [`/adr/0021-topological-coherence-graph-ibcg`](/adr/0021-topological-coherence-graph-ibcg)
