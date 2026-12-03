# Post-Mortem Efficacité Agent & Prompting (`task postmortem`)

Ce guide documente le système empirique de post-mortem d'Iron Bastion (`scripts/lib/postmortem_analyzer.mjs` + `scripts/postmortem.mjs`), zéro dépendance npm, basé directement sur les journaux horodatés `transcript.jsonl` des sessions Antigravity.

---

## 1. Commandes Taskfile

```bash
# Post-mortem détaillé de la dernière session Iron Bastion
task postmortem

# Post-mortem d'une session précise (préfixe d'ID) ou export JSON / fichier
task postmortem -- --id 1d1efe1a --out /tmp/postmortem.md
task postmortem -- --json

# Agrégation multi-sessions par domaine métier (UI/UX, CORE, RENDERER, GAMEPLAY, AUDIO, ADB...)
task postmortem:history
task postmortem:history -- --limit 20
```

---

## 2. Les 5 axes mesurés empiriquement

| Axe                                     | Métriques clés                                                                                                                                                 | Direction |                          Cible projet                          |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------: | :------------------------------------------------------------: |
| **1. Feedbacks rapides & utiles**       | `TTFF` (Time To First Feedback), `maxSilentGapSec`                                                                                                             |     ↓     |              `TTFF ≤ 60 s`, silence max `≤ 90 s`               |
| **2. Compréhension par domaine**        | `TTFE` (Time To First Edit), `preEditReads` ventilés par `UI/UX`, `CORE/TECH`, `RENDERER`, `GAMEPLAY`, `AUDIO`, `DESIGN`, `REPLAY/CLI`, `CI/INFRA/ADB`, `DOCS` |     ↓     |                         `TTFE ≤ 60 s`                          |
| **3. Profil de démarrage (Cold-Start)** | Parallélisme 3 premiers tours (`tools/step`), `%` lectures ciblées (`StartLine/EndLine`), détection `PREMATURE_FULL_QA` & `EXCESSIVE_FULL_READS`               |   ↑ / ↓   | `≥ 2.0 tools/step`, `≥ 60 %` ciblées, `0` QA complet prématuré |
| **4. Vitesse de récupération (`MTTR`)** | Détection auto erreurs outils, exit non-nul, échecs CI, recadrages utilisateur → temps & tours jusqu'au retour au vert                                         |     ↓     |                  `MTTR ≤ 45 s`, `0` recadrage                  |
| **5. Levier des prompts utilisateur**   | `Prompt Leverage Score` (`0–100` : visuel annoté, liste numérotée, domaine explicite, contraintes terrain, périmètre d'action)                                 |     ↑     |                          `≥ 70 / 100`                          |

---

## 3. Protocole de démarrage rapide (Côté Agent — gravé dans `GEMINI.md`)

1. **SLA Feedback `≤ 60 s`** : ne jamais dépasser `90 s` de silence ; renvoyer un point d'étape factuel avant tout job long (sonde WebGL2, CI, ADB).
2. **Découverte ciblée en parallèle** : préférer `rg -n` + tranches `read_file(StartLine, EndLine)` par lots (`≥ 2` outils/tour) plutôt que la lecture intégrale séquentielle de gros fichiers (`main.js`, `styles/main.css`).
3. **Boucle interne `< 2 s`** : ne jamais lancer `task qa:fast` ou `task verify` complet **avant le 1er edit** ; exécuter `node --test <fichier-ciblé>` en boucle interne, puis les gates complets une seule fois en sortie.

---

## 4. Comment mieux prompter / requêter (Côté Utilisateur)

Pour le playbook complet avec **recettes prêtes à copier-coller par domaine** (`UI/UX`, `RENDERER`, `GAMEPLAY`, `GAMEDESIGN`, `CORE/TECH`, `AUDIO`, `ADB/Redmi`, `PR/CI`) et réflexes de pilotage en cours de session, consulter le guide dédié : **[Prompter efficacement par domaine](/how-to/prompter-efficacement-par-domaine)**.

Les sessions les plus rapides et sans recadrage réunissent **4 signaux simples** (gabarit rapide) :

```text
[DOMAINE : UI/UX | RENDERER | GAMEPLAY | CORE | AUDIO | ADB]
Objectif :
1. <comportement attendu 1>
2. <comportement attendu 2>

Contraintes & terrain :
- Cible : Desktop Vulkan 1600x900 / Redmi ADB <IP:PORT> (Brave 120 Hz, haptics OFF)
- Captures jointes : <flèches / zones à corriger>

Autonomie attendue :
- [diag seul | code + tests ciblés | code + commits SoC + PR + suivi CI]
```

### Leviers à plus fort impact mesuré sur Iron Bastion

- **Capture annotée (flèches/cadres)** dès le 1er message UI/3D : supprime presque toute ambiguïté visuelle et divise par 2 le temps avant 1er edit.
- **Contraintes terrain d'entrée** (`ADB IP:PORT`, `code appairage` si 1re connexion Wi-Fi, `haptics OFF`, preset cible) : évite un aller-retour bloquant sur matériel.
- **Périmètre explicite en 1 ligne** (`diag seul` vs `code + vérif locale` vs `commits SoC + PR + CI`) : élimine les pauses inutiles ou la sur-exécution.
