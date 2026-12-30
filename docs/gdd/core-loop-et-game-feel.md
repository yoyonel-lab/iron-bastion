# Core Loop & Game Feel

> **État documentaire** : toutes les constantes de vol, d'arsenal et de dégâts structurels ci-dessous sont **`Implémenté (v0.53.1)`** et proviennent directement des sources SSOT (`cameraRig.js`, `state.js`, `combatProjectiles.js`, `combatSystem.js`, `shipDamage.js`, `st4d.constants.json`).

---

## 1. Boucles de Gameplay (Micro & Macro)

```mermaid
flowchart TD
  subgraph Micro["Boucle Micro (0.5 - 4 s) — Implémenté v0.53.1"]
    Scan["Lire telegraphes / menaces"] --> Move["Placer cellule / Esquive / Brake-Boost"]
    Move --> Choose{"Action optimale"}
    Choose -->|"Rafale"| Laser["Laser T1-T3 (198 u/s)"]
    Choose -->|"Cible dure / essaim"| Lock["Lock-on Homing (0.22 s -> 48 dmg)"]
    Choose -->|"Urgence / boss"| Bomb["Nova Bomb (120 / 55 dmg)"]
    Choose -->|"Projectile entrant"| Roll["Barrel-Roll (0.42 s, deflect)"]
    Laser --> Hit["Impact + Feedback pyro/audio"]
    Lock --> Hit
    Bomb --> Hit
    Roll --> Hit
  end

  subgraph Macro["Boucle Macro (Run -> Meta) — Cible v1.0.0"]
    Hit --> Score["Score & Combo reel 0 ULP (v1.0.0)"]
    Score --> Ring["G-Ring : +500 / +28 shield / reparer 1 piece"]
    Ring --> Boss["Vaincre Boss de Secteur"]
    Boss --> Rank["Rang S/A/B/C + Medailles"]
    Rank --> Unlock["Unlocks livrees/finitions + Ghost IBR2"]
  end
```

---

## 2. Les 3C : Caméra, Contrôles & Cinématique (`Implémenté v0.53.1`)

Sources : [cameraRig.js](../../src/gameplay/cameraRig.js), [state.js](../../src/gameplay/state.js), [st4d.constants.json](../data/st4d.constants.json).

| Paramètre                    | Valeur exacte (`v0.53.1`)                                | Effet Game Feel                                                                   |
| :--------------------------- | :------------------------------------------------------- | :-------------------------------------------------------------------------------- |
| Vitesse croisière            | `72 u/s`                                                 | Rythme arcade lisible, marge de réaction `~4.3 s` sur profondeur `minZ = -310 u`. |
| Vitesse Boost (max)          | `126 u/s`                                                | `+75 %` de vitesse, sensation de poussée immédiate et chauffe tuyère.             |
| Vitesse Brake (min)          | `34 u/s`                                                 | Ralentissement tactique pour optimiser la fenêtre de tir ou d'esquive.            |
| Focale caméra — Cruise       | `20 mm`                                                  | Compromis lisibilité périphérique / profondeur de perspective.                    |
| Focale caméra — Boost        | `16 mm`                                                  | Grand angle dynamique accentuant le parallaxe et les speed lines GPU.             |
| Focale caméra — Brake        | `25 mm`                                                  | Resserrage focal focalisant la visée sur les points faibles/anneaux.              |
| Bornes couloir `v1`          | `X ∈ [-26, +26]` · `Y ∈ [2.2, 20.5]` · `Z ∈ [-310, +45]` | `spanZ = 355 u` ; plancher garanti par `altitudeContract.js` (S3 gorge).          |
| Barrel-Roll durée / cooldown | `0.42 s` / `0.14 s`                                      | Déflexion de tir rapide sans spam infini.                                         |
| Barrel-Roll impulsion / tilt | `14.5 u/s` / `1.42 rad`                                  | Glissement latéral net ; double-tap `0.28 s` ; bank turn boost `×1.32`.           |
| Jauges initiales             | Shield `100 %` · Boost `100 %` · Bombs `3` · Tier `1`    | Équilibre constant à l'entrée de campagne.                                        |

### Ergonomie Multi-Plateformes (`Implémenté v0.53.1`)

Guide détaillé : [Contrôles, Tactile & Manette](../how-to/controles-et-entrees.md).

| Plateforme           | Entrées principales                                | Spécificité produit                                                   |
| :------------------- | :------------------------------------------------- | :-------------------------------------------------------------------- |
| **Clavier / Souris** | `WASD` / `ZQSD` / Flèches, Espace/Clic, Shift/E    | Remappage AZERTY/QWERTY avec détection de conflits.                   |
| **Manette**          | Stick gauche, gâchettes boost/brake, `X/A/B/Y`     | Support DS2/DS3/DS4/DualSense/Xbox + courbe deadzone & rumble.        |
| **Tactile Mobile**   | Multi-touch paysage natif (`120 Hz` Brave Android) | Stick flottant, boutons dédiés tir/roll/bombe, haptique désactivable. |

|                 Mapping Clavier / Souris (`v0.53.1`)                  |                 Mapping Tactile Mobile (`v0.53.1`)                  |
| :-------------------------------------------------------------------: | :-----------------------------------------------------------------: |
| ![Mapping Clavier Souris](/images/controls/layout-keyboard-mouse.svg) | ![Mapping Tactile Mobile](/images/controls/layout-mobile-touch.svg) |

---

## 3. Arsenal & Outils de Combat (`Implémenté v0.53.1`)

Sources : [combatProjectiles.js](../../src/gameplay/combatProjectiles.js), [combatSystem.js](../../src/gameplay/combatSystem.js).

| Arme / Objet          | Dégâts                     | Vitesse / Portée         | Cadence / Charge              | Rôle tactique & règle spéciale                                                                          |
| :-------------------- | :------------------------- | :----------------------- | :---------------------------- | :------------------------------------------------------------------------------------------------------ |
| **Laser T1 (Simple)** | `12` / bolt                | `198 u/s` · vie `1.15 s` | Cooldown `0.105 s`            | Canon central ; précision chirurgicale constante même ailes détruites.                                  |
| **Laser T2 (Double)** | `12` / bolt × 2            | `198 u/s` · vie `1.15 s` | Cooldown `0.105 s`            | Double canon d'aile ; dépend de l'intégrité des ailes/générateurs.                                      |
| **Laser T3 (Hyper)**  | `16` / bolt × 3            | `198 u/s` · vie `1.15 s` | Cooldown `0.105 s`            | `3` canons (`center + L + R`) ; dégradé dynamiquement si aile/canon arraché.                            |
| **Homing Lock-on**    | `48` / missile             | `135 u/s` (steer `145`)  | Charge `0.22 s` · vie `2.2 s` | Rayon de recherche `34 u` ; idéal pour frégates, barbettes et essaims rapides.                          |
| **Nova Bomb**         | `120` (enn.) / `55` (boss) | Portée avant `Z ≥ -160`  | Stock initial `3`             | Onde de choc anti-essaim et purge de crise ; impacte le rang (`bombsLost`).                             |
| **G-Ring (Anneau)**   | —                          | Traversée couloir        | `5`/secteur (`3` upgrade)     | `+500` score, `+28` shield, **répare/rattache `1` pièce arrachée** (`40` HP intact / `75 %` rattachée). |

---

## 4. Dégâts Structurels : Cellule 7 Pièces (`Implémenté v0.53.1`)

Source : [shipDamage.js](../../src/gameplay/shipDamage.js). Contrairement à une simple barre de vie abstraite, chaque impact atteint une zone réelle de la hiérarchie structurelle.

| Pièce                 | HP Max | Détachable | Parent / Cascade                | Conséquences physiques en vol si perdue                                                                                                         |
| :-------------------- | :----: | :--------: | :------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`                | `100`  |    Non     | Racine                          | Destruction critique = `GAME_OVER`.                                                                                                             |
| `gdiff_l` / `gdiff_r` |  `54`  |    Oui     | → entraîne `wing_inner` + `tip` | Perte `leftCannonOnline`/`rightCannonOnline`, dérive `driftX`, `bankBias` fort, roll/boost/lock dégradés (`GDIFF_TIER_TABLE`, `shipDamage.js`). |
| `wing_inner_l` / `r`  |  `38`  |    Oui     | → entraîne `wing_tip`           | Baisse `steerXMul/YMul`, `turbulence`, `aimJitter`.                                                                                             |
| `wing_tip_l` / `r`    |  `22`  |    Oui     | Feuille                         | Déséquilibre léger (`bankBias`, `driftX`, jitter visée modéré).                                                                                 |

**6 Profils d'impact reconnus (`shipDamage.js`)** : `terrain`, `boss_physical`, `enemy`, `boss_beam`, `boss_bolt`, `projectile`. Chaque profil pondère la répartition des dégâts entre bouclier, pièce touchée et cellule centrale.

|                     Vol Couloir + Profiler (`v0.53.1`)                     |                   Écran Game Over (`v0.53.1`)                   |
| :------------------------------------------------------------------------: | :-------------------------------------------------------------: |
| ![Corridor Gameplay Profiler](/images/gameplay/fsm-corridor-profiler.webp) | ![Game Over Screen](/images/gameplay/lot1-gameover-screen.webp) |

---

## 5. Cibles Game Feel (`Cible v1.0.0`)

- **Hit-stop / retour déflection Barrel-Roll** : signal sonore/étincelle net + pop de bonus déterministe lors d'une vraie déflexion de projectile ennemi (`Cible v1.0.0`).
- **Lecture claire de la dégradation** : micro-icône/alerte radio contextuelle courte (commandant/ingénieur IP originale) à la première pièce arrachée (`Cible v1.0.0`).
- **Parité ressenti Mobile `120 Hz` vs Desktop** : conserver le découplage `PhysicsEngine 60 Hz` interpolé et le rendu débloqué sans introduire de latence tactile sur S4 Réunion (tube de lave).
- **Options accessibilité & confort (`Cible v1.0.0`)** : réglages dédiés pour réduire le `screen shake` (dont `trauma +0.35` du rayon boss), atténuer le `roll 3D v2` (anti motion sickness dans le tube de lave S4), et garantir un contraste/pattern daltonien sur les télégraphes.
- **Ergonomie mobile tactile (`Cible v1.0.0`)** : vérifier la lisibilité du HUD sur petit écran paysage et calibrer la fenêtre d'esquive beam (`0.5 s` après arrêt poursuite) au stick virtuel.
- **Spécification UX & budget latence complets** : voir [UX, Écrans & Accessibilité](./ux-ecrans-et-accessibilite.md) (confort `screenShakeScale` / `railRollComfort`, ergonomie `120 Hz`, safe-zones `20:9`, budget latence `≤ 25 ms` mobile / `≤ 33 ms` `60 Hz`).
