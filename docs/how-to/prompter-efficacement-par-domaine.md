# Prompter efficacement par domaine (Guide Humain Iron Bastion)

Ce guide opérationnel rassemble des **façons de faire concrètes, testées sur Iron Bastion** pour démarrer une session agent en `< 30 s`, limiter les allers-retours inutiles et obtenir des preuves vérifiables dès le premier cycle.

Pour mesurer l'impact réel de tes prompts d'une session à l'autre (`TTFF`, `TTFE` par domaine, `MTTR`), voir le guide compagnon [Post-Mortem Efficacité Agent](/how-to/postmortem-efficacite-agent) (`task postmortem` / `task postmortem:history`).

---

## 1. Anatomie d'un prompt haute vélocité (Avant vs Après)

Un prompt rapide lève **4 ambiguïtés dès le premier message** : **Domaine**, **Symptôme/Cible concrète**, **Contraintes terrain**, **Niveau d'autonomie**.

| Style de prompt                                                                                                                                                                                                                                                                                  |             Temps avant 1er edit (`TTFE`)             | Risque de recadrage |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------: | :-----------------: |
| ❌ _« Le player replay gêne un peu sur mobile et Escape marche pas partout, nettoie l'UI. »_                                                                                                                                                                                                     | `> 180 s` (exploration large, questions/suppositions) |        Élevé        |
| ✅ _« `[UI/UX]` 1. Escape sort de tous les écrans/sous-menus. 2. Replay bar mobile : transparence élevée par défaut + réglage live. 3. Vitesse style YouTube (slider fin + presets). Captures jointes. Autonomie : code + tests ciblés + preuve WebGL2 `800×360`, attends mon go pour commit. »_ |   **`15–45 s`** (ciblage immédiat, `0` malentendu)    |     Très faible     |

---

## 2. Recettes prêtes à l'emploi par domaine

### A. `[UI/UX]` — HUD, Menus, Modales, Tactile, Responsive

**Quand l'utiliser** : retouche HUD, modale Pause/Settings, écran Titre/Fin, lecteur Replay, navigation clavier/manette, accessibilité.
**Ce qui divise le temps par 2** : joindre **1 capture annotée** (flèches / rectangles sur les zones précises) + préciser les viewports cibles (`1600×900` desktop, `800×360` ou `390×844` mobile).

```text
[UI/UX]
Objectif :
1. <élément précis pointé sur la capture> : <comportement attendu>
2. <interaction clavier/tactile attendue, ex. Escape / Tab / touch>

Contraintes :
- Viewports à vérifier en live : Desktop 1600×900 + Mobile paysage 800×360
- Zéro régression contraste SOLID (WCAG) et zéro backdrop-filter en touch-mode
- Fichiers probables : src/ui/, styles/main.css, styles/tokens.css

Autonomie :
- Code + tests ciblés (`node --test tests/pause_reports.test.mjs ...`) + PNG inspectés
- Attends ma validation avant commit/push
```

---

### B. `[RENDERER]` — Moteur WebGL2, Shaders GLSL, Ombres, GI, AO, Eau, Bloom

**Quand l'utiliser** : pipeline graphique, shaders, post-processing, VRAM, artefacts visuels, optimisations GPU Mali-G610 / Vulkan.
**Ce qui divise le temps par 2** : indiquer le **secteur + instant exact** (ou URL debug `?giDebug=1`, `?aoDebug=1`, `?shadowDebug=1`, `?waterReflDebug=1`, `?shipReflDebug=1|2|3`, `?wireframe=1`), le **preset** (`MOBILE`/`HIGH`/`ULTRA`) et si tu veux un **A/B FPS/VRAM**.

```text
[RENDERER]
Symptôme / Objectif :
- Secteur 02 (Red Canyon), pont principal : <artefact observé / effet visé> (capture jointe)
- Preset cible : HIGH desktop + MOBILE Mali-G610

Contraintes :
- Zéro draw call supplémentaire en régime établi, zéro alloc par frame
- Vérification formelle via `task probe:shadows` (ou `probe:gi` / `probe:water-reflections`) avec `--gpu vulkan`
- Rapport A/B obligatoire (`FPS`, `1% Low`, VRAM, captures avant/après)

Autonomie :
- Diag court (< 60 s) avec hypothèse avant gros refactor shader, puis implémentation + sonde PNG
```

---

### C. `[GAMEPLAY]` — Physique, Collisions Multi-OBB, Ennemis, Boss, Caméra

**Quand l'utiliser** : hitboxes, trajectoires, phases de boss, comportements ennemis, cinématique caméra, contrôles de vol.
**Ce qui divise le temps par 2** : nommer le **secteur**, l'**état FSM** (`CORRIDOR_PLAY`, `BOSS_REVEAL`, `BOSS_COMBAT`) et préciser si la **parité déterministe des replays** doit rester intacte.

```text
[GAMEPLAY]
Objectif :
- Secteur 03 Boss Mecha-Boa (`BOSS_COMBAT` sous-phase B) : <ajustement hitbox / pattern / caméra>

Contraintes :
- Conserver 100 % déterminisme fixed-dt (`src/gameplay/` pur, zéro import Three.js/DOM)
- Vérifier : `task test:world:invariants` + `task replay:check` (ou `task test:gameplay:feasibility`)
- Si constantes/durées changent : lancer `task st4d:sync`

Autonomie :
- Implémentation + tests unitaires ciblés + preuve invariants, puis attends mon go pour commit
```

---

### D. `[GAMEDESIGN]` — Équilibrage, Rythme, Lisibilité, Prototypage

**Quand l'utiliser** : difficulté, TTK boss, lisibilité d'un combat, cadence d'événements, ergonomie d'un nouvel écran avant de coder l'intégration complète.
**Ce qui divise le temps par 2** : demander explicitement un **cadrage / options chiffrées d'abord** (évite que l'agent code 500 lignes dans la mauvaise direction).

```text
[GAMEDESIGN]
Question / Objectif :
- <problème ressenti en jeu, ex. "Phase 2 Goliath trop punitive sur mobile tactile">

Attendu (Phase 1 — Cadrage rapide < 60 s) :
- Propose 2 à 3 options chiffrées (impact TTK, lisibilité, coût dev) sans encore éditer le code
- Base-toi sur les chiffres réels (`task test:gameplay:feasibility` / constantes actuelles)
- J'arbitre une option, puis on passe en implémentation
```

---

### E. `[CORE/TECH]` — Architecture, FSM, CommandBus, Settings, Perf CPU/GC, IBR2

**Quand l'utiliser** : refactoring couches ESLint, `AppSessionFSM`, `SettingsStore`, format binaire `IBR2`, réduction GC/allocations, outillage CLI/DX.
**Ce qui divise le temps par 2** : préciser la **contrainte d'architecture** (frontières `eslint.config.mjs`, complexité cognitive `≤ 15`, couverture `≥ 80 %`) et la métrique A/B attendue.

```text
[CORE/TECH]
Objectif :
- Refactorer / ajouter <module> dans `src/core/` (ou `scripts/lib/`) pour <but précis>

Contraintes :
- Module pur zéro I/O / zéro Three.js, complexité cognitive <= 15, couverture >= 80 %
- Microbenchmark A/B reproductible (`µs/op`, `heapDeltaKb`) avant/après
- Boucle interne : `node --test tests/<cible>.test.mjs` uniquement (pas de `qa:fast` avant le 1er edit)

Autonomie :
- Code + tests + benchmark A/B + sync docs Diátaxis impactés
```

---

### F. `[AUDIO]` — SoundEngine, WebAudio, BGM MIDI, Synchro Replay

**Quand l'utiliser** : synthé SFX/BGM, synchro `simTime`, latence mobile, ducking pause/comms, budget voix.

```text
[AUDIO]
Objectif :
- <symptôme ou ajout, ex. "resync BGM après changement vitesse fine 1.25x">

Contraintes :
- Zéro allocation dans la boucle audio, respect des verrous budget PCM/voies (`tests/audio_budget.test.mjs`) et parité MIDI/IBSF (`task bgm:midi:verify`)
- Vérification : `node --test tests/midi_parser.test.mjs tests/bgm_soundbank.test.mjs tests/audio_sync.test.mjs tests/audio_budget.test.mjs` (+ `task replay:verify:audio` si impact synchro live)
```

---

### G. `[ADB / REDMI]` — Validation & Profiling Matériel Android (`Brave 120 Hz`)

**Quand l'utiliser** : preuve visuelle/tactile réelle ou benchmark Mali-G610 sur **Xiaomi Redmi Note 13 Pro+ 5G**.
**Ce qui évite 2 allers-retours** : donner dès le premier message l'**`IP:PORT` principal** (+ **`IP:PORT` + code 6 chiffres** si 1re association Wi-Fi) et les contraintes bureau (`haptics OFF`, son coupé).

```text
[ADB / REDMI]
Appareil : Redmi Note 13 Pro+ 5G — <IP:PORT>
(Si 1re association Wi-Fi : pair <PAIR_IP:PAIR_PORT> code <6_CHIFFRES>)

Contraintes bureau :
- Haptique OFF (`haptics: false` + `navigator.vibrate` neutralisé) et audio muet
- Navigateur obligatoire : `com.brave.browser` (120 Hz)
- Nettoyage ADB complet obligatoire en fin de run (`wm user-rotation free`, 0 onglet/forward résiduel)

À mesurer / capturer :
- <écrans à capturer + métriques A/B FPS / 1% Low / Sim CPU ms / Heap>
```

---

### H. `[PR / CI / REVIEW]` — Commits SoC, Pull Request & Intégration d'une Review

**Quand l'utiliser** : clôturer un lot, pousser une PR illustrée, traiter une review externe (GLM, Copilot, pair).

```text
[PR / CI]
Go pour :
1. Découper en commits SoC (Conventional Commits) sur une branche `feat/...`
2. Pousser et créer la PR (description avec captures WebP + tableau A/B + labels adaptés)
3. Suivre les jobs CI/CD GitHub Actions jusqu'au vert et me remonter tout échec avec cause exacte
```

Pour soumettre une review tierce sans bruit :

````text
[REVIEW]
Vérifie chaque point de cette review (distingue : pertinent à fixer vs faux positif vs choix produit), applique uniquement les fixes pertinents, re-vérifie tests/terrain puis propose les commits :
<coller la review dans un bloc ``` ... ```>
````

---

## 3. Réflexes humains pendant une session (piloter & accélérer)

| Situation observée                                                          | Phrase réflexe (1 ligne)                                                                          | Effet immédiat                    |
| :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ | :-------------------------------- |
| L'agent explore trop longtemps (`> 60 s`) ou lance `qa:fast` avant de coder | _« Stop exploration : donne ton plan en 3 lignes et édite d'abord, tests ciblés ensuite. »_       | Coupe immédiatement le cold-start |
| Tu veux valider l'approche avant tout code                                  | _« Diag seul (< 60 s) : 3 options max, n'édite rien encore. »_                                    | Zéro code jeté                    |
| Un fix touche le rendu mobile / tactile                                     | _« Re-vérifie sur Redmi `<IP:PORT>` (haptics OFF) avant commit. »_                                | Élimine toute extrapolation       |
| Une grosse feature touche 2 sujets indépendants                             | _« Sépare en 2 PR : garde PR #X verte et ouvre une branche dédiée depuis `main` pour la suite. »_ | Historique Git et reviews propres |

---

## 4. Boucle d'amélioration continue (1 fois / semaine ou fin d'EPIC)

1. Exécuter `task postmortem` à la fin d'une session dense pour voir quels tours ont dépassé `TTFF > 60 s` ou généré des recadrages.
2. Exécuter `task postmortem:history` pour repérer quel domaine (`GAMEPLAY`, `UI/UX`, `CORE/TECH`, `ADB`) a le `TTFE` le plus lent.
3. Si un anti-pattern revient sur 2 sessions consécutives (`PREMATURE_FULL_QA`, `EXCESSIVE_FULL_READS`, `SERIAL_DISCOVERY`), ajouter ou ajuster la règle correspondante dans `GEMINI.md` — puis vérifier sur les 3 sessions suivantes que le KPI redescend.
