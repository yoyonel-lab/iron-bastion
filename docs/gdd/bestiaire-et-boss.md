# Bestiaire & Boss

> **Référence SSOT `v0.53.1`** : `9` archétypes ennemis ([patterns.js](../../src/gameplay/patterns.js)) et `3` boss actifs ([levelsBuiltin.js](../../src/core/levelsBuiltin.js)). Le Boss Final du Secteur 04 (Île de la Réunion) est **`Arbitré — Cible v1.0.0 : Pyro-Phénix`** (les archétypes ennemis S4 restent `Proposition à valider — Cible v1.0.0`).

---

## 1. Catalogue des `9` Ennemis S1–S3 (`Implémenté v0.53.1`)

Constantes communes ([combatProjectiles.js](../../src/gameplay/combatProjectiles.js) / [combatSystem.js](../../src/gameplay/combatSystem.js)) : tir ennemi **`11` dmg** (`56–60 u/s`), dégât d'éperonnage (**ram**) **`18` dmg**.

| Archétype     | Secteur |  HP  | Vitesse  | Milieu  | Rôle tactique                                    |
| :------------ | :-----: | :--: | :------: | :-----: | :----------------------------------------------- |
| `frigate`     |   S1    | `95` | `30 u/s` | Aérien  | Tank lourd ; cible prioritaire Lock-on / Nova.   |
| `cayman`      |   S3    | `80` | `32 u/s` | Aérien  | Croiseur jungle blindé ; pression soutenue.      |
| `gunship`     |   S2    | `70` | `32 u/s` | Aérien  | Canonnière canyon ; contrôle de couloir.         |
| `piranha`     |   S3    | `44` | `38 u/s` | Surface | Skimmer fluvial rapide ; rase la surface calme.  |
| `crawler`     |   S2    | `42` | `38 u/s` | Surface | Unité sol canyon ; trajectoire rasante.          |
| `skimmer`     |   S1    | `36` | `42 u/s` | Surface | Glisseur marin ; force le balayage vertical bas. |
| `xfoil`       |   S1    | `24` | `42 u/s` | Aérien  | Chasseur léger d'initiation (vagues nombreuses). |
| `wasp`        |   S3    | `24` | `48 u/s` | Aérien  | Essaim rapide jungle ; teste le tracking/combo.  |
| `interceptor` |   S2    | `20` | `48 u/s` | Aérien  | Intercepteur véloce ; force réflexes & esquive.  |

### Archétypes Volcaniques Proposés — S4 Réunion (`Proposition à valider — Cible v1.0.0`)

| Candidat ennemi S4 | Actes | Milieu / Behavior                                                       | HP cible | Réutilisation technique                 |
| :----------------- | :---: | :---------------------------------------------------------------------- | :------: | :-------------------------------------- |
| `petrel_drone`     | I–II  | Chasseur marin rasant en formation V (piqué depuis la houle).           | `24–28`  | Pattern `xfoil`/`interceptor` + spline. |
| `coastal_turret`   |  II   | Batterie fixe plage noire tirant des salves courbes télégraphiées.      |   `50`   | Prop statique + Multi-OBB + muzzle FX.  |
| `canopy_mantis`    |  III  | Traqueur embusqué sous la canopée (surgit latéralement dans les hauts). | `36–44`  | Pattern `wasp` + offset spline `v2`.    |
| `magma_wyrmlet`    |  IV   | Drone thermique serpentant sur les parois du tube de lave.              |   `48`   | Mouvement orbital autour de la spline.  |
| `basalt_boulder`   |  IV   | Chute de roche volcanique destructible (obstacle / bonus score).        |   `30`   | Décor destructible + débris pyro.       |

---

## 2. Les `3` Boss Actifs S1–S3 (`Implémenté v0.53.1`)

| Boss (`levelsBuiltin.js`) | Secteur | Core HP | Boucliers / Générateurs | Barbettes | Attaque signature / Machine à états                                                                      |
| :------------------------ | :-----: | :-----: | :---------------------: | :-------: | :------------------------------------------------------------------------------------------------------- |
| **`iron_bastion`**        |   S1    |  `220`  |        `100` HP         |  `75` HP  | Pas de rayon central. Initiation claire : détruire générateurs puis barbettes puis cœur.                 |
| **`canyon_goliath`**      |   S2    |  `280`  |        `120` HP         |  `95` HP  | `1` rayon central : `IDLE 4.8 s` (Phase A) / `3.6 s` (Phase B) → `CHARGE 1.55 s` (poursuite coupée `0.5 s` avant tir, `trauma +0.35`) → `FIRE 1.05 s` (`16` dmg/tick). Télégraphe bouche barbette `0.55 s` (cadence `1.85 s` S1 / `1.35 s` S2+). |
| **`mecha_boa`**           |   S3    |  `320`  |        `105` HP         |  `95` HP  | IA serpentine (`bossSystem.js`) : `STALK 1.05 s → WINDUP 0.72 s → LUNGE 3.4 s → CONSTRICT 3.4 s` (enrage Phase B : `0.88 / 0.62 / 3.8 / 2.85 s`) + **2 rayons oculaires** (`CHARGE 1.25 s` A / `1.15 s` B, `FIRE 1.0 s`).                       |

|             S1 Boss — Iron Bastion (`v0.53.1`)              |             S2 Boss — Canyon Goliath (`v0.53.1`)              |             S3 Boss — Mecha-Boa (`v0.53.1`)              |
| :---------------------------------------------------------: | :-----------------------------------------------------------: | :------------------------------------------------------: |
| ![Boss 1 Iron Bastion](/images/shadows/boss1-arena-on.webp) | ![Boss 2 Canyon Goliath](/images/shadows/boss2-arena-on.webp) | ![Boss 3 Mecha-Boa](/images/shadows/boss3-arena-on.webp) |

![Combat Boss Armé et Tir](/images/gameplay/lot3-boss-armed-fire.webp)

---

## 3. Boss Final S4 — Cœur du Volcan (`Arbitré — Cible v1.0.0 : Pyro-Phénix`)

**Décision verrouillée (`Cible v1.0.0`)** : **`Pyro-Phénix`** retenu pour la campagne `v1.0.0` (arène caldeira circulaire `90–120 s`, **`3` phases distinctes**, montée musicale `boss4.mid`) avec contrat strict :

- **Règle anti-hover** : orbites rapides + piqués traversants — jamais de hover statique type `canyon_goliath`.
- **Ailes destructibles** en miroir de la cellule `7` pièces du joueur.
- **Faux-KO / résurrection P3** en supernova avant la phase finale.
- **`Ignis-Salamander`** archivé en **`Post-1.0`** (S5 / Boss Rush).

```mermaid
stateDiagram-v2
  [*] --> IntroC2 : Transition Acte IV → Caldeira
  IntroC2 --> Phase1 : Cibles externes armees (100% → 66% HP)
  Phase1 --> Phase2 : Rupture ailes / Piques traversants (66% → 33% HP)
  Phase2 --> TransitionP3 : Faux-KO / Resurrection Supernova
  TransitionP3 --> Phase3 : Climax ultime haute pression (33% → 0% HP)
  Phase3 --> Defeat : Explosion corps noir + Ralenti victoire
  Defeat --> [*]
```

### Comparatif des `2` Concepts Évalués (Traçabilité d'Arbitrage)

| Critère                    | Option A — **Pyro-Phénix** (Aérien / Résurrection P3)                                   | Option B — **Ignis-Salamander** (Amphibie Lave / Paroi)                                   |
| :------------------------- | :-------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| **Fantasy & silhouette**   | Grand rapace biomécanique enflammé en vol libre dans le puits magmatique.               | Dragon-salamandre massif agrippé aux parois de la caldeira et plongeant dans la lave.     |
| **Phase 1 (100→66 %)**     | Vol de croisière, serres & ailes blindées à briser, salves plumes incandescentes.       | Ancrage paroi/bassin, barbettes dorsales, jets de scories horizontaux.                    |
| **Phase 2 (66→33 %)**      | Piqués rasants rapides, tourbillon de braises forçant le **Barrel-Roll** latéral.       | Plongée lave → éruption geysers verticaux + balayage thermique en croix.                  |
| **Phase 3 (33→0 %)**       | **Résurrection apparente** en supernova (faux KO dramatique) → aile/cœur en surchauffe. | Montée du niveau de lave, poursuite verticale haletante + morsure finale rapprochée.      |
| **Lisibilité télégraphes** | Excellente silhouette découpée contre le plafond sombre de la caldeira.                 | Très forte interaction environnementale (lave + parois basaltiques).                      |
| **Coût animation / rig**   | Rig ailes articulées + trails de feu (effort moyen-élevé).                              | IK pattes sur parois courbes + splash magma + déformation corps (effort **élevé**).       |
| **Perf TBDR Mobile**       | Favorable : 1 silhouette aérienne, budget overdraw maîtrisé via octogones pyro.         | Plus exigeant : interactions constantes surface lave + parois + particules de contact.    |
| **Réutilisation code**     | Dérive les patterns de vol + feux continus `pyroContinuous.js`.                         | Capitalise sur `mecha_boa` (corps segmenté) et les splashes hydrodynamiques adaptés lave. |

### Tradeoffs de Décision (Boss Final S4)

| Option retenue       | Ce qu'on achète                                                                          | Prix exact / Ce qu'on cède                                                                      |
| :------------------- | :--------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------- |
| **Pyro-Phénix**      | Climax iconique ultra-lisible, faux KO P3 mémorable, risque animation/TBDR bas.          | Moins de continuité physique avec le sol magmatique et l'esthétique reptilienne de `mecha_boa`. |
| **Ignis-Salamander** | Combat tellurique viscéral intégré à la chambre magmatique, réutilise l'ADN segmenté S3. | Coût rig/collision paroi nettement supérieur et risque d'overdraw lave sur Mali-G610.           |

> **Arbitrage acté (`Cible v1.0.0`)** : **`Pyro-Phénix`** est verrouillé pour `v1.0.0` (règle anti-hover, ailes destructibles miroir joueur, faux-KO / résurrection P3) afin de tenir le budget animation et TBDR mobile Mali-G610. **`Ignis-Salamander`** est conservé dans le backlog **`Post-1.0`** (S5 / Boss Rush).
