# Iron Bastion — Living Game Design Document (GDD)

> [!IMPORTANT]
> **Document vivant de conception produit** (`v0.54.0 → Cible v1.0.0`). Chaque fait, valeur chiffrée ou décision porte un marqueur d'état strict : **`Implémenté (v0.54.0)`** (prouvé dans le code source), **`Cible v1.0.0`** (périmètre produit verrouillé avant la release stable) ou **`Post-1.0`** (explicitement différé hors `v1.0.0`). La parité des chiffres clés est verrouillée en CI par [tests/gdd_parity.test.mjs](../../tests/gdd_parity.test.mjs).

| Fiche                                                              | Domaine                                         | Statut principal                        |
| :----------------------------------------------------------------- | :---------------------------------------------- | :-------------------------------------- |
| [Core Loop & Game Feel](./core-loop-et-game-feel.md)               | 3C, Arsenal, dégâts structurels (7 pièces)      | `Implémenté (v0.53.1)`                  |
| [Campagne & Level Design](./campagne-et-level-design.md)           | Arc `12–18 min`, S1–S3 `v1`, S4 Réunion v2      | `Implémenté (S1–S3)` / `Cible v1.0.0`   |
| [Bestiaire & Boss](./bestiaire-et-boss.md)                         | 9 ennemis, 3 boss actifs, Boss Final S4         | `Implémenté (S1–S3)` / `Proposition S4` |
| [Direction Artistique & Audio](./direction-artistique-et-audio.md) | 4 biomes, migration IP, livrées PBR, MIDI       | `Implémenté (S1–S3)` / `Cible v1.0.0`   |
| [Équilibrage & Progression](./equilibrage-et-progression.md)       | Scoring gelé, IBR2, budgets GPU, FTUE, Go/No-Go | `Audit v0.54.0` / `Cible v1.0.0`        |
| [UX, Écrans & Accessibilité](./ux-ecrans-et-accessibilite.md)      | FSM `13` états, confort, mobile `120 Hz`, i18n  | `Implémenté (v0.54.0)` / `Cible v1.0.0` |

---

## 1. Vision & Piliers de Conception

**Pitch** : Rail-shooter 3D nerveux haute fréquence (`60 Hz` déterministe, rendu débloqué jusqu'à `120 Hz+` mobile/desktop) combinant **lisibilité arcade immédiate**, **dégradation physique réelle de la cellule** (7 pièces détachables), **replays binaires vérifiables** (`IBR2`, `0 ULP`) et **traversée tropicale grand spectacle** dans l'Océan Indien (**La Réunion · Île Maurice · Madagascar**, rendu réaliste inspiré **Far Cry 6 / GTA 6**).

```mermaid
flowchart LR
  V["Vision v1.0.0 (Arcade 3D Haute Frequence)"] --> P1["Pilier 1 : Pilotage Tactile & Nerf 3C"]
  V --> P2["Pilier 2 : Lisibilite & Diegetique"]
  V --> P3["Pilier 3 : Maitrise & Score Verifiable"]
  V --> P4["Pilier 4 : Identite IP 100% Originale"]
  P1 --> M1["Boucle Micro : Tir / Barrel-Roll / Lock"]
  P2 --> M2["Cellule 7 Pieces & Telegraphes Boss"]
  P3 --> M3["Replays IBR2, Combo Reel, Ghost & Unlocks"]
  P4 --> M4["Campagne 4 Secteurs (S1 a S4 Reunion)"]
  M1 --> R["Cible Release v1.0.0 (12-18 min)"]
  M2 --> R
  M3 --> R
  M4 --> R
```

| Pilier                               | Promesse joueur                                                               | Preuve / Mécanique clé                                                                   | Statut                               |
| :----------------------------------- | :---------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------- | :----------------------------------- |
| **1. Pilotage nerveux & universel**  | Réactivité immédiate clavier/souris, manette et tactile `120 Hz`.             | Cruise `72 u/s`, Boost `126 u/s`, Barrel-Roll `0.42 s`, double-tap `0.28 s`.             | `Implémenté (v0.53.1)`               |
| **2. Lisibilité & dégâts physiques** | Chaque impact raconte une histoire visible et modifie le comportement du vol. | Hiérarchie `7` pièces détachables, dérive, perte canons d'ailes, réparation G-Ring.      | `Implémenté (v0.53.1)`               |
| **3. Maîtrise & équité compétitive** | Aucune victoire ou record opaque : tout run est reproductible bit-à-bit.      | Simulation `60 Hz` déterministe `IBR2`, combo réel, rangs `S/A/B/C`, Ghost replay.       | `Partiel (IBR2 OK)` / `Cible v1.0.0` |
| **4. IP 100 % originale**            | Univers propre autonome avant publication `v1.0.0` (zéro dette d'hommage).    | Chasseur, escadrille, faction, noms de boss et livrées renommés hors références tierces. | `Cible v1.0.0`                       |

|             Sector 01 — Ocean Bastion (`v0.53.1`)             |             Sector 03 — Guiana Amazon (`v0.53.1`)             |          Cellule Joueur — Baked AO R8 (`v0.53.1`)          |
| :-----------------------------------------------------------: | :-----------------------------------------------------------: | :--------------------------------------------------------: |
| ![Sector 01 Ocean Oil-Rig](/images/shadows/s1-oilrig-on.webp) | ![Sector 03 Guiana Amazon](/images/shadows/s3-jungle-on.webp) | ![Baked AO Cellule Joueur](/images/ao/arwing-ao-full.webp) |

---

## 2. Migration vers une IP 100 % Originale (`Cible v1.0.0`)

En `v0.53.1`, plusieurs identifiants techniques ou de livrées portent encore des placeholders d'hommage (`Arwing`, `Fox`, `Slippy`, `Corneria`, `Cornerian`, `STAR_WOLF` dans [arwingLiveries.js](../../src/core/arwingLiveries.js)). La cible **`v1.0.0`** impose une identité 100 % originale pour la distribution publique.

> [!TIP]
> **Arbitré — Cible v1.0.0 (Option A-D retenue, sous réserve de trademark check pré-code)** : la nomenclature Maritime / Australe ancrée sur La Réunion est sélectionnée avant le lot de renommage `src/` + `docs/` + UI. Les Options B et C restent tracées comme alternatives écartées.

| Entité                          | Placeholder actuel (`v0.53.1`) | Option A-D (Retenue)                | Option B — Aérospatiale / Solaire | Option C — Neutre / Tactique |
| :------------------------------ | :----------------------------- | :---------------------------------- | :-------------------------------- | :--------------------------- |
| **Chasseur joueur**             | `Arwing` / `Arwing V2`         | **`Pétrel-7`** (oiseau endémique)   | `Vespera`                         | `Bastion-IX`                 |
| **Escadrille**                  | Star Fox Team                  | **`Escadrille Alizé`**              | `Escadrille Stratos`              | `Escadrille Kestrel`         |
| **Faction / Flotte**            | `Cornerian` / `Corneria`       | **`Fédération Australe`**           | `Coalition Aegis`                 | `Pacte Orbital`              |
| **Commandant / Pilote**         | `Fox`                          | **`Capt. Valérie Moreau`**          | `Cmdt. Kenji Sato`                | `Lt. Solène Duval`           |
| **Ingénieur / Support radio**   | `Slippy`                       | **`Toma (Télémétrie)`**             | `Mina (Avionique)`                | `Rami (Structures)`          |
| **Livrée rivale (`STAR_WOLF`)** | `STAR_WOLF`                    | **`BLACK_SQUALL`** (alt. `KESTREL`) | `ECLIPSE`                         | `NIGHT_TALON`                |

> **Garde-fou migration** : renommer d'abord les labels UI, textes narratifs, métadonnées publiques et `README.md` (`Cible v1.0.0`) ; les symboles internes JS/fichiers (`ArwingRig.js`) peuvent être aliasés ou migrés en lot isolé sans casser les formats binaires `IBR2` / `IBUV`.

---

## 3. Périmètre Produit : `v1.0.0` vs `Post-1.0`

| Capacité / Contenu                                                  | Statut                 | Justification / Source                                                                                                          |
| :------------------------------------------------------------------ | :--------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| Moteur 3 couches (`Physics 60 Hz`, `WebGL2`, `WebAudio MIDI`)       | `Implémenté (v0.53.1)` | [Architecture 9 Couches](../explanation/architecture-couches-et-communications.md)                                              |
| Campagne S1 (`Ocean`) → S2 (`Canyon`) → S3 (`Amazon`) sur rail v1   | `Implémenté (v0.53.1)` | [levelsBuiltin.js](../../src/core/levelsBuiltin.js) (`~50 s` couloir/secteur + boss)                                            |
| Moteur Rail 3D `v2` (spline Bishop + forks réconvergents)           | `Implémenté (v0.53.1)` | [corridorSpline.js](../../src/core/corridorSpline.js), [ADR-0024](../adr/0024-level-design-v2-altitude-contract-and-3d-rail.md) |
| **Secteur 04 — Île de la Réunion / Piton de la Fournaise (`v2`)**   | `Cible v1.0.0`         | 5 actes sur spline Bishop (`~5.5–7 min`), climax campagne `12–18 min`                                                           |
| **Migration IP 100 % originale** (vaisseau, faction, livrées)       | `Cible v1.0.0`         | Zéro dépendance sémantique Star Fox avant release publique                                                                      |
| **Vrai Combo × Multiplicateur + Barrel-Roll Deflect + No-Hit**      | `Cible v1.0.0`         | Calculé dans `state.score` (`0 ULP` IBR2)                                                                                       |
| **Records locaux + Leaderboard public vérifié `.ibr2`**             | `Cible v1.0.0`         | `localStorage` + API PHP/SQLite existante ([ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md))       |
| **Politique versioning IBR2 (`tuningHash` + saisons)**              | `Cible v1.0.0`         | `schemaVersion` + `tuningHash` en header `.ibr2`, invalidation/saisons avant PR leaderboard                                     |
| **Options confort/accessibilité (`shake`, `roll v2`)**              | `Cible v1.0.0`         | Réduction `screen shake`, atténuation `roll 3D v2` anti motion sickness S4, daltonisme télégraphes                              |
| **Progression & Unlocks** (`6` livrées + `3` finitions + médailles) | `Cible v1.0.0`         | Déblocage par rangs/objectifs sur presets existants ([arwingLiveries.js](../../src/core/arwingLiveries.js))                     |
| **Ghost / Défi Replay** (`?replay=<id>`)                            | `Cible v1.0.0`         | Réutilise le lecteur binaire `IBR2` déjà en prod                                                                                |
| **FTUE progressif en S1**                                           | `Cible v1.0.0`         | Onboarding contextuel (tir, barrel-roll, lock-on, G-Ring) sans mur de texte                                                     |
| Modes de difficulté (`Cadet / Standard / Ace`)                      | `Post-1.0`             | Risque de dilution de l'équilibrage et du leaderboard unique en `v1.0.0`                                                        |
| Boss Rush dédié & Mode Endless                                      | `Post-1.0`             | Nécessitent des règles de scoring/pacing séparées                                                                               |
| Secteurs additionnels `S5+` & embranchements multi-chemins globaux  | `Post-1.0`             | S4 valide déjà `schemaVersion: 2` en production avant extension de la galaxie                                                   |

---

## 4. Matrice des Arbitrages (Tradeoffs)

| Décision produit                                     | Ce qu'on achète (gains concrets)                                                                                                                          | Prix exact / Ce qu'on cède (coûts & limites)                                                                                                                                    |
| :--------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **IP 100 % originale avant `v1.0.0`**                | Sécurité juridique, identité mémorable propre, cohérence avec la Réunion (S4), press kit publiable.                                                       | Perte du raccourci nostalgique immédiat (`Arwing`/Star Fox) + passe de renommage UI/docs/assets à absorber avant tag `v1.0.0`.                                                  |
| **S4 Réunion sur Rail 3D `v2` en `v1.0.0`**          | Preuve de production réelle du moteur `schemaVersion: 2` (Bishop, dénivelé, tube de lave, fork), durée totale portée à `12–18 min`, climax visuel unique. | Coût de production élevé (`5` actes, `2` pistes MIDI, `1` boss final inédit, shaders lave/chaleur) et risque de perf TBDR mobile sur le tube de lave à budgéter dès le départ.  |
| **4 piliers rejouabilité (sans difficulté/endless)** | Profondeur immédiate via code existant (`IBR2`, SQLite, `6` livrées), leaderboard unique lisible, zéro fragmentation des rangs `S/A/B/C`.                 | Moins de segmentation casual/hardcore au lancement ; un joueur débutant devra s'appuyer sur le FTUE S1 et la tolérance de la cellule `7` pièces plutôt que sur un mode `Cadet`. |

---

## 5. Feuille de Route Exécutive GitHub (`Epic #311`)

Parent : **[Epic `#311` — Road to v1.0.0](https://github.com/yoyonel-lab/iron-bastion/issues/311)**.

| Lot / Issue                                                                     | Périmètre synthétique                                                                                                | Dépendance clé |
| :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------- | :------------- |
| **[Lot A `#312`](https://github.com/yoyonel-lab/iron-bastion/issues/312)**      | Scoring déterministe (Combo / Deflect / No-Hit), Unlocks & versioning `IBR2` _(Done `v0.58.1`)_                      | Pré-prod GDD   |
| **[Socle S4 `#341`](https://github.com/yoyonel-lab/iron-bastion/issues/341)**   | Clipmap GPU toroïdal `1×→5×` (`≤ 2.93 m/tx`, `0 ULP`) & HLOD flore (`#338`, `#340`) _(Done `v0.60.0`)_               | —              |
| **[Lot D1 `#315`](https://github.com/yoyonel-lab/iron-bastion/issues/315)**     | **DA Océan Indien** (Réunion · Maurice · Madagascar · tech Far Cry 6 / GTA 6), Île 3D & Vol `Océan → Lagon → Relief` | Validation DA  |
| **[Vol Cirque `#344`](https://github.com/yoyonel-lab/iron-bastion/issues/344)** | Sensation de vitesse, vol rase-canopée & pitch caméra 3D dans les Cirques S4                                         | Socle `#341`   |
| **[Lot C1 `#314`](https://github.com/yoyonel-lab/iron-bastion/issues/314)**     | Menu Pause dédié (`PAUSED_MENU`) & confort vestibulaire (`shake` / `roll v2`)                                        | —              |
| **[Lot D2 `#337`](https://github.com/yoyonel-lab/iron-bastion/issues/337)**     | Ascension Cirques/Forêt + Crash-Test Tube de Lave (`Mali-G610` GO `5` actes vs `3`)                                  | `#315`, `#314` |
| **[Lot E `#316`](https://github.com/yoyonel-lab/iron-bastion/issues/316)**      | Sector 04 complet (`5` actes ou repli `3` actes), 2 MIDI & Boss Final (`Pyro-Phénix` prov.)                          | Verdict `#337` |
| **[Lot B `#313`](https://github.com/yoyonel-lab/iron-bastion/issues/313)**      | Migration IP 100 % originale (`Pétrel-7`, `Escadrille Alizé`, `Fédération Australe`)                                 | Arbitrage noms |
| **[Lot C2 `#336`](https://github.com/yoyonel-lab/iron-bastion/issues/336)**     | FTUE one-shot S1, FR/EN, daltonisme & HUD `85–125 %`                                                                 | `#314`         |

---

## 6. Liens Techniques Référents

- [Architecture 9 couches & APIs](../reference/matrice-couches-et-apis.md)
- [Level Design v2 & Contrat Altitude (ADR-0024)](../adr/0024-level-design-v2-altitude-contract-and-3d-rail.md)
- [Format binaire IBR2](../reference/format-binaire-ibr2.md)
- [Benchmarks multi-plateformes (Redmi 120 Hz & Vulkan)](../reference/benchmarks-mobiles.md)
