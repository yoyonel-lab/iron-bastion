# How-To : Éditer les FX & Post-FX en Direct dans Blender 5.3.0 (`FX & Post-FX Studio`)

Guide visuel **écran par écran et action par action** pour régler en direct le rendu cinéma (AgX, Bloom Kawase, Grading, Vignette/CA/Grain, couleurs HDR, fumées Pyro, gerbes d'eau) et tester les **5 effets 3D en 1 clic au ralenti** depuis **Blender `5.3.0`** vers **Iron Bastion WebGL2**.

## En 30 secondes — Les 4 Questions

| Question                              | Réponse simple et concrète                                                                                                                                                                                                                                                                                                                             |
| :------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Qu'est-ce qu'on a fait ?**          | Un panneau dédié **`IB FX → FX & Post-FX Studio`** dans Blender `5.3.0` relié en direct (`< 1 ms`) au moteur WebGL2 + ses deux fichiers de référence JSON (`assets/studio/vfx/{postfx_profiles,vfx_catalog}.json`).                                                                                                                                    |
| **À quoi ça sert ?**                  | Ajuster à l'œil la lumière HDR, le bloom, les teintes cinéma et rejouer chaque FX (explosion, onde de choc, tonneau plasma, laser boss, gerbes d'eau) **au ralenti (`0.1×..1.0×`)** sans modifier le code ni relancer le jeu — avec **`+0` draw call**, **`0` alloc/frame** et **`0` drift `IBR2`**.                                                   |
| **Comment l'utiliser concrètement ?** | Lancer **`task blender:fx:studio`** (1 commande) → ouvrir l'onglet **`IB FX`** (`N`) → choisir un profil ou déplacer un slider → tester les 5 boutons **Sandbox** → cliquer **`Save`** (persiste en JSON) ou **`Reset`** (retour prod).                                                                                                                |
| **Est-ce intuitif (UI/UX) ?**         | Oui : onglet dédié **`IB FX`** sans pollution des autres éditeurs, organisé en **4 blocs pliables clairs** (**Profil & Actions**, **Post-FX Cinéma**, **Couleurs HDR/Pyro/Eau**, **Banc Sandbox 5 boutons + raccourcis Ralenti `0.25× / 0.5× / 1.0×`**), pastille d'état live (`✓ FX OK (0.1ms)`) et boutons non tronqués (`Push` · `Save` · `Reset`). |

```mermaid
flowchart LR
  U["1. task blender:fx:studio"] --> P1["2. Onglet IB FX : Profil & Sliders (< 1 ms)"]
  P1 --> P2["3. FXAA Split-View (comparaison live)"]
  P2 --> P3["4. Banc Sandbox : 5 FX 1-clic + Ralenti 0.25x..1.0x"]
  P3 --> P4["5. Save JSON → task blender:vfx:compile | Reset 1-clic"]
```

---

## Prérequis & Lancement 1-Clic

- Extension `Iron Bastion Studio` installée : `task blender:install-ext`
- Ouverture **tout-en-un** (démarre le bridge WebSocket local, le serveur HTTP, **ouvre automatiquement le navigateur sur le jeu WebGL2 en Mode Photo `fxStudio=1` sans aucun clic**, et lance Blender `5.3.0` sur la scène `arwing_mk4` directement sur l'onglet **`IB FX`**) :

```sh
task blender:fx:studio
```

- Si vous fermez l'onglet navigateur en cours de session, le panneau **`IB FX`** bascule automatiquement en **`Jeu WebGL2 non connecte`** et affiche un bouton 1-clic **`Ouvrir Jeu WebGL2`** (et reste accessible via l'icône globe à droite du statut vert).
- Pour lancer en mode sans ouverture automatique du navigateur (ex. CI/SSH) : `NO_OPEN=1 task blender:fx:studio`.

---

## Étape 1 — Vue d'accueil `IB FX` & Profil `Canonical (Prod)`

1. Dans la Vue 3D Blender, l'onglet **`IB FX`** affiche immédiatement **`FX & Post-FX Studio`**.
2. La pastille en tête confirme la connexion temps réel (**`✓ FX OK (0.6ms)`**).
3. Les **4 blocs** sont lisibles d'un seul coup d'œil sans scroll : **Profil & Actions**, **Post-FX Cinéma**, **Couleurs HDR, Pyro & Eau** (replié par défaut) et **Banc Sandbox (Test 1-Clic)**.

![Étape 1 — Vue d'accueil Canonique : panneau dédié IB FX dans Blender 5.3.0 synchronisé en direct avec Iron Bastion WebGL2](/images/studio-phase5/01_canonical_live.webp)

---

## Étape 2 — Profil `High Contrast Cyber`, Sliders Post-FX & Couleurs HDR Live

1. Sélectionnez **`High Contrast Cyber`** dans le menu **Profil** (les 4 profils JSON `canonical`, `cinematic_warm`, `high_contrast_cyber`, `clean_hud` sont chargés et poussés immédiatement).
2. Ajustez **Exposition AgX** (`1.28`), **Bloom Kawase** (`1.85`), **Ombres / Chaud** et **Contraste S-Curve** (`0.28`).
3. Dépliez **`Couleurs HDR, Pyro & Eau`**, choisissez le rôle **`Arwing Engine`** et poussez la teinte HDR (`4.60×`) : les réacteurs de l'Arwing changent de couleur et de bloom en **`0.1 ms`** (`0` recompilation shader, `0` allocation).

![Étape 2 — Profil High Contrast Cyber, sliders AgX/Bloom/Grading et couleur HDR Arwing Engine mis à jour en direct dans WebGL2](/images/studio-phase5/02_postfx_cyber_hdr_live.webp)

---

## Étape 3 — Comparateur `FXAA Split-View` 1-Clic

1. Cliquez sur le bouton bascule **`FXAA Split-View`** (passe en surbrillance bleue, statut **`✓ FXAA SPLIT OK`**).
2. Le jeu WebGL2 affiche une **ligne verticale cyan centrale** comparant en direct l'anti-aliasing **FXAA actif (gauche)** contre **FXAA désactivé (droite)**.

![Étape 3 — Bascule FXAA Split-View 1-clic depuis Blender avec ligne verticale cyan de comparaison live dans WebGL2](/images/studio-phase5/03_fxaa_split_view.webp)

---

## Étape 4 — Banc Sandbox 1-Clic & Ralenti `0.25×` (Les 5 FX)

Dépliez **`Banc Sandbox (Test 1-Clic)`** (et repliez _Post-FX Cinéma_ si besoin d'espace). Cliquez sur **`0.25x`** dans la barre **Ralenti** pour inspecter chaque effet au quart de sa vitesse réelle.

> **Garantie zéro-drift `IBR2`** : le curseur `Ralenti` (`fx.timeScale`) est **strictement ignoré** si un enregistrement ou une lecture de replay `IBR2` est actif, et remis à `1.0×` à la déconnexion ou au `Reset`.

### 4.1 — `Fireball` (Pyro PBR au ralenti `0.25×`)

Cliquez sur **`Fireball`** : déclenche une explosion pyro PBR complète (cœur HDR, onde de choc, fumée érodée `R8` et éclairage dynamique sur l'océan).

![Étape 4.1 — Trigger 1-clic Fireball PBR au ralenti 0.25x depuis Blender vers Iron Bastion WebGL2](/images/studio-phase5/04_sandbox_fireball_025x.webp)

### 4.2 — `Blast Wave` (Onde de choc réfractée `Nova Cyan` à `0.25×`)

Passez la palette sur **`Nova Cyan`** et cliquez sur **`Blast Wave`** : déclenche l'anneau de réfraction écran (`uBlastWave`) et la détonation plasma.

![Étape 4.2 — Trigger 1-clic Blast Wave Nova Cyan au ralenti 0.25x : anneau de réfraction post-FX visible en direct](/images/studio-phase5/05_sandbox_blast_wave_025x.webp)

### 4.3 — `Roll Warp` (Distorsion plasma de tonneau à `0.25×`)

Cliquez sur **`Roll Warp`** : déclenche l'anneau de réfraction plasma autour de l'Arwing (`uRollWarp`).

![Étape 4.3 — Trigger 1-clic Roll Warp au ralenti 0.25x : distorsion plasma autour de l'Arwing](/images/studio-phase5/06_sandbox_roll_warp_025x.webp)

### 4.4 — `Boss Beam` (Faisceau laser HDR à `0.25×`)

Cliquez sur **`Boss Beam`** : fait jaillir un faisceau laser HDR cramoisi/or + orbe de charge synchronisés sur les couleurs `FACTION_ENERGY` (`bossMuzzle`, `bossCoreCrimson`, `bossBeacon`).

![Étape 4.4 — Trigger 1-clic Boss Beam HDR au ralenti 0.25x : faisceau laser HDR traversant la scène](/images/studio-phase5/07_sandbox_boss_beam_025x.webp)

### 4.5 — `Water Splash` (Gerbes d'eau 3D à vitesse `1.0×`)

Cliquez sur **`1.0x`** puis **`Water Splash`** : génère 3 colonnes d'éclaboussures 3D + anneaux d'écume et brume balistique sur la surface de l'océan.

![Étape 4.5 — Trigger 1-clic Water Splash à 1.0x : gerbes 3D et anneaux d'écume sur l'océan](/images/studio-phase5/08_sandbox_water_splash_1x.webp)

---

## Étape 5 — Sauvegarde JSON (`Save`), Compilation CI & `Reset` Canonique

1. Cliquez sur **`Save`** (`ib_studio.fx_save_json`) : écrit atomiquement dans `assets/studio/vfx/postfx_profiles.json` et `assets/studio/vfx/vfx_catalog.json` (confinement strict `realpath` + liste blanche de noms, symlinks refusés).
2. Recompilez le module runtime compact vérifié par `SHA-256` en CI :

```sh
task blender:vfx:compile   # génère src/core/vfxBuiltin.js
task blender:vfx:check     # vérifie la parité SHA-256 (CI)
```

3. Cliquez sur **`Reset`** (`ib_studio.fx_reset`) : restaure instantanément le profil `Canonical (Prod)`, les couleurs HDR, Pyro, Eau, `FXAA Normal`, `Ralenti 1.0×` et efface tout effet transitoire du Sandbox (**`✓ Reset FX OK (0.5ms)`**).

![Étape 5 — Sauvegarde JSON vérifiée et Reset Canonique 1-clic restaurant l'état officiel de production](/images/studio-phase5/09_save_reset_canonical.webp)

---

## Contrats WebSocket & Sécurité

| Message WS     | Rôles autorisés  | Rate-Limit | Effet moteur                                                                                                           |
| :------------- | :--------------- | :--------: | :--------------------------------------------------------------------------------------------------------------------- |
| `fx.patch`     | `blender`, `cli` |  `60 / s`  | Mute `ACTIVE_VFX`, `FACTION_ENERGY` (`HDR_COLOR_BINDINGS`), `PALETTE_COLORS` et uniforms `postfx` in-place (`0` alloc) |
| `fx.reset`     | `blender`, `cli` |  `20 / s`  | Restaure `all \| postfx \| factionEnergy \| pyro \| water \| sandbox`                                                  |
| `fx.trigger`   | `blender`, `cli` |  `15 / s`  | Déclenche `fireball \| blast_wave \| roll_warp \| boss_beam \| water_splash`                                           |
| `fx.timeScale` | `blender`, `cli` |  `30 / s`  | Règle le ralenti Sandbox `0.1×..1.0×` (bloqué si replay `IBR2` actif)                                                  |
| `fx.fxaaSplit` | `blender`, `cli` |  `30 / s`  | Bascule `on \| off \| edge \| split` (`uFxaaMode`)                                                                     |

- **Coût production `dist/`** : `vfxSchema.js`, `studioVfxPatch.js`, `studioFxSandbox.js` et les profils non-canoniques sont intégralement éliminés (`0 B` en `dist/`, vérifié par `task boot:budget` `<= 1415 KB` Brotli).
- **Preuve E2E automatisée** : `task blender:phase5:e2e` rejoue les 9 scénarios ci-dessus dans Blender `5.3.0` + Chromium WebGL2 Vulkan et génère la vidéo Split-Screen H.264.
