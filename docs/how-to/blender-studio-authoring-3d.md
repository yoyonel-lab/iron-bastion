# How-To : Éditer les Assets 3D en Direct avec Blender 5.3.0 Studio

Guide visuel **étape par étape** pour installer l'extension **Iron Bastion Studio**, éditer n'importe laquelle des `31` entités 3D dans Blender `5.3.0`, pousser la géométrie en direct dans Iron Bastion WebGL2, revenir au procédural, et parcourir le **Blender Asset Browser**.

```mermaid
flowchart LR
  S1["1. task blender:install-ext"] --> S2["2. task blender:studio -- <.blend>"]
  S2 --> S3["3. Navigateur ?studio=1 + P (Photo Mode)"]
  S3 --> S4["4. Panneau N : Connect -> Validate -> Export & Push"]
  S4 --> S5["5. Rollback Procedural (1 clic)"]
```

## Prérequis

- **Blender `5.3.0`** installé nativement (`blender`) ou en Flatpak (`org.blender.Blender`).
- **Node.js `20+`** et `task` (`go-task`).

---

## Étape 1 — Installer ou mettre à jour l'extension Blender

```bash
task blender:install-ext
```

Construit `.cache/studio/iron_bastion_studio.zip` et l'active dans le dépôt utilisateur Blender `5.3.0` (`user_default`). À relancer après toute mise à jour de `blender/iron_bastion_studio/`.

---

## Étape 2 — Lancer le Studio sur un `.blend` et ouvrir le jeu

Lancez le serveur jeu (`127.0.0.1:8080`), le Studio Bridge WebSocket (`127.0.0.1:4174`) et Blender `5.3.0` en une seule commande (les chemins relatifs sont résolus automatiquement pour Flatpak) :

```bash
task blender:studio -- assets-src/blender/ships/arwing_mk4.blend
```

Autres cibles prêtes à l'emploi :

| Catégorie | Exemple de commande |
| :--- | :--- |
| **Vaisseau joueur** | `task blender:studio -- assets-src/blender/ships/arwing_mk4.blend` |
| **Ennemi S1** | `task blender:studio -- assets-src/blender/enemies/xfoil.blend` |
| **Boss S1** | `task blender:studio -- assets-src/blender/bosses/iron_bastion.blend` |
| **Décor S1 instancié** | `task blender:studio -- assets-src/blender/scenery/oilrig.blend` |

Ouvrez ensuite dans votre navigateur l'URL complète imprimée dans le terminal :

```text
http://127.0.0.1:8080/?studio=1&studioPort=4174&studioToken=<token>
```

::: tip Cadrage rapide dans le jeu
1. Lancez la mission puis appuyez sur **`P`** (Photo Orbit Mode) pour tourner librement autour du modèle.
2. Pour sauter directement à un boss, exécutez `window.__IRON_BASTION__.enterPhase2Boss()` dans la console DevTools avant d'appuyer sur **`P`**.
:::

---

## Étape 3 — Connecter le panneau `N`, valider et pousser en direct

Dans la Vue 3D de Blender `5.3.0` :

1. Appuyez sur **`N`** pour afficher le panneau latéral droit → ouvrez l'onglet **`Iron Bastion`**.
2. Cliquez sur **`Connect / Disconnect`** → le voyant passe à **`Status: LIVE`**.
3. Dans **`Assets 3D (Live)`**, **`Entity`** et **`Repo Root`** sont pré-remplis automatiquement à l'ouverture (les `31` entités du jeu sont disponibles dans le menu déroulant).
4. Modifiez le maillage (Edit Mode / Sculpt) en conservant les Empties requis (`anchor_*`, `rcs_*`, `wp_*`, `pivot_anim`).
5. Cliquez sur **`Validate Asset`** (contrôle budget triangles `maxTris`, Empties requis, couche `UVMap_AO` sans chevauchement) puis **`Export & Push Mesh`**.

### Écran 3a — Vaisseau joueur (`arwing_mk4`) : Blender GUI ↔ WebGL2 Live

![Split-Screen Arwing MK-IV — Gauche : Blender 5.3.0 panneau N Iron Bastion en Status LIVE et Push GLB ; Droite : Iron Bastion WebGL2 Vulkan](/images/studio/01-split-arwing-live.webp)

### Écran 3b — Ennemi S1 (`xfoil`) : hot-swap sur pool ennemis

![Split-Screen X-Foil — Gauche : X-Foil Interceptor dans Blender 5.3.0 (192 tris, UV2 AO) ; Droite : hot-swap temps réel dans le couloir S1](/images/studio/02-split-xfoil-enemy.webp)

### Écran 3c — Boss S1 (`iron_bastion`) : 32 meshes & weakpoints

![Split-Screen Iron Bastion Boss — Gauche : Iron Bastion Carrier 32 meshes et weakpoints dans Blender 5.3.0 ; Droite : Boss S1 en Photo Orbit WebGL2](/images/studio/03-split-iron-bastion-boss.webp)

### Écran 3d — Décor S1 instancié (`oilrig`) : hot-swap sur `InstancedMesh`

![Split-Screen Offshore Oil Rig — Gauche : Oil Rig dans Blender 5.3.0 ; Droite : hot-swap en place sur les InstancedMesh du couloir S1](/images/studio/04-split-oilrig-instanced.webp)

---

## Étape 4 — Revenir au procédural en 1 clic (`Rollback Procedural`)

Dans la section **`Assets 3D (Live)`**, cliquez sur **`Rollback Procedural`** : le jeu restaure immédiatement la géométrie procédurale d'origine (`_proceduralGeo`) sans recharger la page ni recompiler de shader.

![Split-Screen Rollback Procédural — Gauche : Status Rollback requested (oilrig) dans Blender 5.3.0 ; Droite : géométrie procédurale restaurée dans Iron Bastion](/images/studio/05-split-oilrig-rollback.webp)

---

## Étape 5 — Parcourir et ouvrir les 31 entités dans le Blender Asset Browser

Le dossier `assets-src/blender/` contient le catalogue `blender_assets.cats.txt` (`VERSION 1`) et `31` collections `IB_<entity_id>` avec leurs **miniatures 3D pré-générées** :

1. **Enregistrement automatique** : `task blender:studio` enregistre automatiquement la bibliothèque **`Iron Bastion`** pointant sur `assets-src/blender`. *(En ouverture manuelle hors `task` : **Edit → Preferences → File Paths → Asset Libraries → `+`** → sélectionnez `assets-src/blender` et nommez-la `Iron Bastion`.)*
2. Ouvrez un panneau **`Asset Browser`** (ex. en scindant la Vue 3D), sélectionnez **`Iron Bastion`** dans le menu déroulant en haut à gauche, et passez en vue **Miniatures** (`Display Mode: Thumbnails`).
3. **Pour afficher ou éditer une autre entité que celle ouverte** :
   - **Glisser-déposer (Drag & Drop)** n'importe quelle miniature (`IB_iron_bastion`, `IB_xfoil`, `IB_oilrig`, `IB_mecha_boa`…) vers la Vue 3D pour l'instancier dans la scène active.
   - **Clic droit sur une miniature → `Open Blend File`** pour ouvrir directement son fichier `.blend` source et l'éditer/exporter en live.

![Blender Asset Browser — Miniatures 3D des 31 entités Iron Bastion en bas et scène multi-entités assemblée (Iron Bastion Boss, X-Foil, Mecha-Boa, Oil Rig) dans la Vue 3D en haut](/images/studio/06-blender-asset-browser.webp)

---

## Étape 6 — Chaîne CLI automatisée (Seed, Export, Compile, Verify)

| Action | Commande |
| :--- | :--- |
| Re-générer les `31` `.blend` compressés + catalogue Asset Browser | `task blender:seed:all` |
| Valider (`maxTris`, Empties, UV2) & ré-exporter les `31` `.glb` | `task blender:export:all` |
| Compiler & auditer les `.glb` (parité, OBB, Rust AO, topologie, VRAM, budgets) | `task blender:compile:meshes` |
| Exécuter les tests contrat Node + Blender headless | `task blender:check` |
| Porte complète Phase 1 (seed → export → compile → check) | `task blender:phase1:verify` |

---

## Dépannage rapide (Flatpak Linux)

- **Chemins relatifs** : `task blender:studio` résout les chemins `.blend` relatifs contre `$(pwd)` (le sandbox Flatpak démarre dans `/app/blender`). En appel manuel, passez un chemin absolu.
- **Processus Blender résiduel** : nettoyé automatiquement par `task blender:*` ; en cas d'arrêt brutal : `flatpak kill org.blender.Blender` puis `flatpak ps | grep -i blender` (`0` résultat attendu).
- **Port `4174` occupé** : `STUDIO_BRIDGE_PORT=4175 task blender:studio -- assets-src/blender/ships/arwing_mk4.blend`.
