# Pilote Humain & Solveur 100 % (`human_pilot.mjs` & `solve_100pct.mjs`)

Cette page détaille **sans boîte noire** comment est conçu le bot qui génère les replays 100 % (`replays/*.ibr2`) : son arbre de décision à chaque tick `60 Hz`, son contrat moteur, ses limites réelles (**perception vs actuation**), l'analyse d'un cas concret observé en jeu (Boss Secteur 1) et la méthode d'exploration des solutions.

> Pour la parité bit-à-bit, le PRNG isolé et le cloud `MY REPLAYS`, consulter [Replays 100 % Humains & Cloud](replays-100-humains.md) ; pour le démarrage progressif et l'Attract-Mode, voir [Démarrage Progressif & Audit Boot](demarrage-progressif-et-boot.md).

---

## 1. Nature exacte du système : ce que c'est (et ce que ce n'est pas)

Le solveur **n'utilise ni apprentissage par renforcement (RL), ni Monte-Carlo (MCTS), ni tirage stochastique**. Il est **100 % déterministe** et repose sur deux briques :

1. **Un pilote heuristique réactif 60 Hz** (`scripts/st4d/human_pilot.mjs`) : arbre de priorités + évitement d'obstacles par grille locale + régulateur proportionnel-dérivé (**PD**) + filtre moteur humain.
2. **Un explorateur par grille d'hyperparamètres** (`scripts/st4d/solve_100pct.mjs`) : teste séquentiellement **4 profils de pilotage** (`STRATEGY_GRID`) sur une seed déterministe fixe et conserve le premier run atteignant `100 %` (`PERFECT`) validé par l'auditeur indépendant `validateHumanReplay` (`src/core/replay.js`).

### Honnêteté d'architecture : Perception vs Actuation

| Dimension | Mécanisme réel dans le code | Ce que ça implique |
| :--- | :--- | :--- |
| **Actuation (sortie vers le jeu)** | N'émet **pas** d'événements DOM (`KeyboardEvent`, `MouseEvent`, `TouchEvent`). Écrit dans le **bus d'inputs manette normalisé** (`state.padX`, `state.padY`, `state.padBoost`, `state.padBrake`, `state.fireHeld`, `state.rmbHeld` + `sim.releaseHomingLock()`, `sim.triggerBarrelRoll()`, `sim.triggerNovaBomb()`), **exactement le même canal** que `src/input/gamepad.js`. | **Aucune triche physique ou moteur** : zéro écriture sur `kin.shipPos`, `kin.shipVel`, `hp`, `shield` ou god-mode. Une manette physique envoyant la même courbe `(padX, padY, boutons)` post-deadzone produit bit-à-bit la même partie. *(La couche DOM/tactile est testée séparément par `task test:e2e:touch`.)* |
| **Perception (entrée de décision du bot)** | Ne lit pas l'image WebGL2. Interroge **directement l'état mémoire 3D du moteur** (`currPos`, `prevPos`, `hp`, `forEachObstacleHitbox`, `b.beamTarget`, `b.strikeAimX`, ainsi que `physicsEngine.raycastPlayerBoltBoss` pour vérifier si un angle de tir est dégagé). | **Omniscience 3D assumée**, bridée uniquement par une latence d'apparition (`reactionMs = 200 ms`) et par le filtre moteur humain (`createHumanMotor`). |

**Portée exacte de la preuve :** un replay validé est un **TAS contraint physiquement humain** (*Tool-Assisted Speedrun* sous contraintes motrices réalistes). Il prouve formellement qu'**il existe une trajectoire manette légale faisant 100 % sans bombe et sans mort** (équivalent d'un joueur expert qui connaît le niveau par cœur), mais ne modélise pas un joueur humain découvrant le niveau à l'aveugle au 1er essai.

---

## 2. Architecture de décision à `60 Hz` (`scripts/st4d/human_pilot.mjs`)

Le pilote **n'a pas de FSM propre** : il s'appuie directement sur les capacités de la FSM du jeu (`getStateCaps(g.state.fsm.current)` dans `src/core/gameFsm.js`) et exécute une **cascade déterministe de règles** à chaque tick (`stepFrame(g, tick)`).

```mermaid
flowchart LR
  T["Tick 60 Hz\nstepFrame()"] --> FSM{"Boss vulnérable ?"}

  FSM -- Non (Couloir) --> C1["1. Priorité cible\nRing urgent > Ennemi >=200ms > Centre"]
  C1 --> C2["2. Grille sûre 2D\n(3.5u × 2.4u) + Roll bolt <0.58s"]

  FSM -- Oui (Boss) --> B1["1. Cible 100 %\ng2(S1) > Barbettes > Gens > Core"]
  B1 --> B2["2. Angle dégagé (7 offsets)\n+ Esquive Beam/Boa + Guard Core"]

  C2 & B2 --> PD["3. Régulateur PD\nkp/kd + aimYaw/Pitch"]
  PD --> MOT["4. Filtre moteur humain\nslew<=5.04/s · rev<3.5Hz · lock>=0.25s"]
  MOT --> OUT["Sortie 0.01\n{ sx, sy, flags }"]
```

### Détail des briques de décision

1. **Latence de perception (`seenAt`)** : chaque ennemi (`kind:poolIdx:genId`) et projectile entrant (`p:poolIdx:genId`) est ignoré pendant `reactTicks = round(0.200 / FIXED_DT) = 12 ticks` (`200 ms`) après son entrée dans la fenêtre visible (`z >= -42 m`, `tHit <= 0.58 s` en couloir / S1–S2 ; fenêtre élargie à la bouche des canons `z >= -68 m` et déclenchement du tonneau calé sur la durée réelle du roll `tHit <= 0.36 s < 0.42 s` face au Mecha-Boa).
2. **Interception balistique linéaire (`predictEnemyIntercept` & `leadBoaTarget`)** : estime le temps de vol du laser joueur `tof = clamp(distZ / (198 + vz), 0, 0.72)` en couloir et `tof = clamp(|z| / 198, 0.05, 0.34)` sur les barbettes ondulantes du Mecha-Boa (vitesse lissée via `prevBossPos`), et vise la position extrapolée `(currPos + vel * tof)`.
3. **Évitement d'obstacles & esquives Boss (`avoidCorridorHazards`, `dodgeBoaBody`)** : extrait les boîtes de collision (`forEachObstacleHitbox`) dans la fenêtre avant `lookZ`, les dilate d'une marge de sécurité (`+3.4 u` en X, `+2.3 u` en Y). Si la ligne droite vers la cible est coupée, balaye une grille 2D `(x ∈ [-22, 22], pas 3.5 u)` × `(y ∈ [floorY+2.4, floorY+19.6], pas 2.4 u)` et retient le point sûr minimisant `dist(cible) + 0.35 * dist(vaisseau)`. Face au Mecha-Boa en `CONSTRICT` (anneaux et tête balayant `y ∈ [3.0, 13.4]`), le pilote passe au-dessus des anneaux (`y = 19.5`) et choisit un côté de fuite anti-blocage mur (`escapeSide`) sur `WINDUP`/`LUNGE`.
4. **Contrôleur PD avec compensation de visée (`computeDesiredStick`)** :
   - Compense l'inclinaison dynamique du nez du vaisseau (`aimYaw`, `aimPitch`) projetée à la distance `targetZ`.
   - Calcule la consigne stick `clamp(effDx * kpX - shipVel.x * kdX, -1, 1)` (et une variante centrée sur le réticule `computeBoaReticleStick` pour l'ondulation du Mecha-Boa).
   - Garde noyau (`coreRisk`) : bloque le tir si une salve risque de tuer le Core alors qu'il reste des barbettes, tout en autorisant le tir confirmé par raycast exclusivement sur une barbette (`volley.hitsBarbette && !volley.hitsCore`).
5. **Filtre moteur humain (`createHumanMotor`)** : garantit par construction le passage de l'auditeur indépendant :
   - Norme du pas stick par tick bornée à `maxStickRate * 0.84 * dt` (marge contre la quantification `0.01`).
   - Fenêtre glissante de `60 ticks` (`1 s`) par axe bloquant tout changement de signe au-delà de `floor(maxReversalHz) - 1`.
   - Verrouillage temporel sur `LOCK` (`>= minLockTicks`) et sur `ROLL` (`>= minRollGapTicks`).

---

## 3. Étude de cas : pourquoi l'Arwing reste à droite sur le Boss Secteur 1 (`t = 57 s → 65 s`)

En observant le replay `replays/sector1.ibr2` en dernière phase du Boss *Iron Bastion*, le vaisseau se cale à fond à droite (`x ≈ 21..25`) pendant ~8 secondes alors que le Core central est déjà ouvert, avant de piquer brusquement vers le centre et de détruire le Boss en `2.5 s`. **Il n'y a aucun aléatoire ni timeout derrière ce changement** — voici la trace exacte mesurée tick par tick :

| Instant | État Boss | Position Arwing | Cause déterministe exacte |
| :--- | :--- | :---: | :--- |
| **`t = 56.0 s`** | `gens=[]`, `subPhase='B'` (Core ouvert à `x = +3.4`), **`b3` encore vivante (`75 HP` à `x = +11.7`)** | `x = -4.7` | Pour viser le `100 %` (`4/4` barbettes), `pickBossTarget` donne toujours priorité à `pickLowestHpBarbette` avant le Core. |
| **`t = 57.0 s → 64.5 s`** | `b3` masquée de face par la coque pivotée (`bossRotY = 0.38 rad`) | **`x = +19..+23`** | `findClearBossVantage` teste `VANTAGE_DX_STATIC = [0, ±5, ±10, ±16]` : seul l'angle oblique droit passe le raycast vers `b3` (`vantageOff = true`). Le pilote exécute un balayage latéral oblique (`sin(tick * 0.085) * 4.5`) afin d'incliner `aimYaw` vers `b3` sans rester bloqué à `aimYaw ≈ 0`, détruisant `b3` rapidement tout en gardant `probeBossVolley` actif pour ne pas tuer le Core avant la dernière barbette. |
| **`t = 65.0 s`** | **`b3` explose (`bars=[]`)** | `x = +18.8`, `stick = (-0.21, +0.22)` | Dès le tick exact où `b3.alive` passe à `false`, `pickLowestHpBarbette` retourne `null` : la cascade bascule immédiatement sur `core (x = +3.4)` et active `LOCK`. |
| **`t = 65.5 s → 68.0 s`** | `coreHp : 220 → 0` | `x = +14.8 → +0.8` | Le vaisseau fonce au centre (`stick.x = -1.0`) et détruit le Core en `2.5 s` (`BOSS_DEFEATED`). |

---

## 4. Exploration & Recherche de Solutions (`scripts/st4d/solve_100pct.mjs`)

Pour chacune des 4 cibles (`sector1`, `sector2`, `sector3`, `campaign`), le solveur exécute une boucle déterministe :

1. **Grille de 4 stratégies (`STRATEGY_GRID`)** évaluées dans l'ordre sur une seed fixe (`1337 + startLevel * 100`) :
   - `nobomb_base` (`maxBombs: 0`, gains PD nominaux)
   - `nobomb_lead` (`maxBombs: 0`, gains PD et anticipation balistique renforcés)
   - `nobomb_campaign` (`maxBombs: 0`, surcharges `perLevel[2]` et `perLevel[3]` adaptées au canyon Tier 3 et au Mecha-Boa)
   - `bomb1_fallback` (`maxBombs: 1`, filet de sécurité uniquement si aucune stratégie No-Bomb n'atteint `PERFECT`)
2. **Critère d'arrêt strict (`evaluateRunStats`)** : un run est `PERFECT` si et seulement si `deaths === 0`, `bossesDefeated`, `enemiesKilled === enemiesSpawned`, `ringsCollected === ringsSpawned`, `barbettesDestroyed` et `gensDestroyed` sont tous à `100 %`. Dès qu'une stratégie atteint `PERFECT`, la recherche s'arrête. *(Les 4 replays versionnés passent tous en `0` Nova Bomb.)*
3. **Encodage Binaire `IBR2` & Double Vérification** :
   - La timeline 60 Hz brute (`[{ sx, sy, flags }]`) est quantifiée en colonnes SoA `IBR2` (`Int16` delta-encodés `[-32767, +32767]`, `Uint8` boost/brake, `Uint16` `LIVE_FLAG`) via `replayFramesToIbr2Columns`, puis rejouée dans `createReplayRecorder` pour capturer les mini-checkpoints secteur `192 o` (`S2`/`S3`) et l'empreinte `meta.expected`.
   - Le binaire `IBR2` (gzip niveau 9 + CRC32) est rejoué **de zéro** dans un moteur headless vierge (`verifyReplayHeadless` via `createIbr2Player`).
   - L'auditeur indépendant `validateHumanReplay` contrôle a posteriori toute la timeline échantillonnée tick par tick (`peakStickRate`, `peakReversalHz`, `minLockHoldSec`, `minRollGapSec`) avant d'écrire `replays/<mode>.ibr2` et la trace compagnon binaire `replays/<mode>.trace.bin` (`IBT1`).

---

## 5. Que représente un fichier `replays/*.ibr2` ?

Un replay binaire `IBR2` (voir [Format Binaire IBR2](../reference/format-binaire-ibr2.md) et [ADR-0013](../adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh.md)) ne stocke **aucune position ni état du monde** — uniquement un en-tête `32 o` (magic `IBR2`, graine PRNG, `totalTicks`, `buildHash`, CRC32), un bloc `meta` JSON compact (`<= 16 KiB` incluant `mode`, `humanProfile`, `expected`, `sectorCheckpoints` `192 o`) et les colonnes SoA 60 Hz (`8 o/tick` brut, `~1,2 o/tick` gzippé) :

- `sx`, `sy` : axes stick analogique `Int16` (`[-32767, +32767]`, delta-encodés en plans d'octets hi/lo).
- `boost`, `brake` : gâchettes `Uint8` (`[0..255]`).
- `flags` : masque binaire `Uint16` `LIVE_FLAG` (`FIRE`, `LOCK`, `ROLL_L`, `ROLL_R`, `BOMB`, `AUTO_FIRE`, `BANK_L`, `BANK_R`, etc.).
- `meta.expected` : empreinte de contrôle (score, kills, rings, barbettes, générateurs, boss, bouclier, état FSM final) vérifiée en CI par `task replay:check` et en navigateur WebGL2 par `task replay:verify` / `task replay:adb`.
- `meta.sectorCheckpoints` : mini-checkpoints binaires `192 o` (S2/S3 dans `campaign.ibr2`) permettant un saut secteur à froid en **`~40 ms` (`0` tick simulé)** sur mobile.

---

## 6. Overlay d'Analyse Live style Street Fighter VI (`F5` / `?analysis=1`)

Pour observer en direct pendant un replay (ou en vol humain) **les commandes exactes exécutées** et **la branche de décision active du bot**, lancez `task replay:watch` (ou `TARGET=campaign task replay:watch`), appuyez sur **`F5`**, ou cliquez sur l'icône `◉` du HUD :

- **Bande *Input History* (gauche, Canvas 2D)** : historique vertical 60 Hz (`frames | flèche 8-way / N | boutons FIRE / LOCK / BST / BRK / RL / RR / NOVA`) fonctionnant aussi bien sur les replays que sur les entrées joueur en direct.
- **Contrôleur virtuel + *Frame Meter* `90 F` (`1.5 s`, bas-centre, Canvas 2D)** : gate analogique `(padX, padY)`, pastilles boutons lumineuses et ruban couleur frame par frame (`CORR`, `BOSS-A`, `BOSS-B`, `LOCK`, `ROLL`, `AVOID`, `GUARD`).
- **Graphe Décision Bot & FSM (droite, SVG statique 0-reflow)** : illumine par commutation de classe CSS le nœud actif (`HUMAN`, `TRANS`, `RING`, `ENEMY`, `CRUISE`, `BARB`, `GEN`, `CORE`) et affiche la cible, ses HP, le point visé et les modificateurs actifs (`VANTAGE`, `GUARD CORE`, `AVOID OBS`, `DODGE BEAM/BOA/BOLT`, `MOTOR CAP`).
- **Architecture Option A (zéro impact boot/mobile)** : `scripts/st4d/solve_100pct.mjs` génère les fichiers sidecar RLE `replays/*.trace.bin` (`IBT1` binaire gzippé, `2–10 Ko`, `-90 %` vs JSON), chargés **en lazy-fetch uniquement lorsque `F5` est ouvert** (`src/core/analysisTrace.js` + `src/ui/analysisOverlay.js`). Quand l'overlay est fermé : `0` fetch, `0` dessin Canvas, `0` reflow DOM.
