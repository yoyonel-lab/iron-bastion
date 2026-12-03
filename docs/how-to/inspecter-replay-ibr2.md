# Guide d'utilisation : Inspecteur CLI/TUI `IBR2` (`task replay:inspect`)

> **Objectif** : inspecter n'importe quel replay binaire `.ibr2` (issu du `localStorage` navigateur ou exporté en fichier) sans quitter le terminal, comprendre chaque écran et ses raccourcis, et basculer instantanément au niveau hexadécimal Kaitai (`ksv`).
> **Référence wire format** : [Spécification binaire `IBR2`](../reference/format-binaire-ibr2.md) · **Commandes** : [Taskfile](../reference/commandes-taskfile.md)

---

## 1. Démarrage rapide & Démo sur l'étalon 3 secteurs

![Démo TUI IBR2 — 4 onglets métier & pivot live ksv](/demos/ibr2-inspector-demo.gif)

> **Replay étalon inclus** : `replays/campaign.reference.ibr2` (`15 288` ticks, `04:14.80`, campagne 3 secteurs `100 %` générée depuis `replays/campaign.replay.json`, `17.6 Ko` gzip ← `120.2 Ko` brut, `2.04×` / `-51.1 %` vs AoS naïf, checkpoints `192 o` `S2` & `S3`).
> **Rejouer la capture terminale en local** : `task replay:demo:play` (vitesse réglable `SPEED=2`, régénérable en ~4 s via `task replay:demo:cast` / `task replay:demo:gif`).

```bash
# Ouvrir directement le TUI sur l'étalon canonique 3 secteurs (zéro prérequis)
task replay:inspect:demo

# Terminal interactif (TTY) : ouvre le TUI sur le dernier replay navigateur (Brave/Chrome/Chromium)
task replay:inspect

# Inspecter un fichier .ibr2 exporté précis
task replay:inspect FILE=~/Downloads/iron-bastion-run.ibr2

# Sortie pipable / scripts / CI (couleurs coupées automatiquement hors TTY ou avec NO_COLOR=1)
task replay:inspect VIEW=domain
task replay:inspect:demo VIEW=anatomy

# Régénérer l'étalon binaire ou la capture Asciinema (.cast + .gif agg)
task replay:reference:build
task replay:demo:gif
```

### Navigation globale (valable sur tous les écrans)

| Touche | Action |
| :---: | :--- |
| `←` / `→` (`Tab` / `Shift+Tab`) | Changer d'onglet (`1 Synthèse` ↔ `2 Timeline` ↔ `3 Checkpoints` ↔ `4 Anatomie Binaire`) |
| `1` / `2` / `3` / `4` | Accès direct à un onglet |
| `↑` / `↓` | Déplacer le curseur sur les éléments actifs / défiler |
| `PgUp` / `PgDn` (`b` / `Space`) | Sauter par page dans toutes les vues et listes |
| `Home` / `End` (`g` / `G`) | Aller au tout début / toute fin |
| `Enter` | Action contextuelle sur l'élément sélectionné (indiquée dans le bandeau `▸` en bas) |
| `k` | Pivot immédiat vers `ksv` Hex/Kaitai (`docs/specs/ibr2.ksy`), puis retour automatique au TUI |
| `c` | Pivot immédiat vers `ksv` sur le checkpoint secteur actif (`docs/specs/ibr2_sector_checkpoint.ksy`) |
| `q` / `Ctrl+C` | Quitter proprement en restaurant le terminal (`rawMode` + curseur) |

---

## 2. Onglet `1 Synthèse` — Fiche d'identité & points d'entrée rapides

### Rôle
L'onglet **Synthèse** est l'équivalent d'un `ffprobe` métier pour Iron Bastion : en un coup d'œil, il valide l'intégrité binaire du fichier, résume le contexte de la partie et offre des raccourcis directs vers les vues détaillées ou l'hexadécimal `ksv`, **sans dupliquer** les courbes détaillées de l'onglet 2.

### Blocs affichés
1. **Conteneur & Intégrité** : source (`browser-leveldb` ou `file`), taille compressée `gzip` vs brute + ratio `×`, densité en `o/tick` (`32 o` en-tête + `meta` + colonnes SoA), statut **`CRC32 ✓`** et `buildHash`.
2. **Session & Déterminisme** : `seed` PRNG, secteur de départ, durée (`ticks` + `mm:ss.cc @ 60Hz`), score final, état FSM de fin, build/commit, périphérique (`kb_mouse` / `gamepad` / `touch`) et drapeaux de déterminisme (`debris`, `jumpBoss`, `fixedStep`).
3. **Profil Combat & Télémétrie** : pourcentages d'utilisation (`FIRE`, `LOCK`, `BOOST`, `BRAKE`, `AUTO`), compteurs d'actions (`ROLL L/R`, `BOMB`, `LOCK_REL`, `RETRY`, `SKIP`) et pic de vitesse stick (`u/s` + RMS `X/Y`).
4. **Jalons Majeurs** : uniquement les événements structurants du run (**franchissements de secteurs `S1 -> S2` / `S2 -> S3`**, **Nova Bombs**, **Retry secteur**, **Boss debug jump**) pour éviter le bruit des dizaines de tonneaux/locks.
5. **Checkpoints Secteur `192 o`** : résumé sur une ligne de chaque frontière capturée (`S2 Canyon`, `S3 Amazon` : score, shield/minShield, tier, bombes, kills, piste BGM, intégrité des pièces).

### Interactions dans `1 Synthèse`
- Le curseur **`▶`** saute **uniquement sur les lignes actionnables** (repérées par un point `·` à gauche — jamais de ligne morte).
- Le bandeau jaune `▸ Enter → ...` au-dessus du pied de page indique toujours l'action exacte avant appui :
  - Sur **Conteneur / Intégrité / Raw IBR2** + `Enter` → ouvre **`ksv`** directement sur le binaire `IBR2`.
  - Sur **Profil Combat / Jalons / Voir Timeline** + `Enter` → bascule vers **`2 Timeline & Sparklines`**.
  - Sur un jalon **`S1 -> S2`** / **`S2 -> S3`** ou un **Checkpoint `S2`/`S3`** + `Enter` → bascule vers **`3 Checkpoints`** pré-positionné sur ce secteur.

---

## 3. Onglet `2 Timeline & Sparklines` — Oscilloscope synchronisé & Hex par tick

### Rôle
L'onglet **Timeline & Sparklines** corrèle en temps réel les **6 canaux d'inputs** sur toute la durée du run avec le **journal chronologique des événements** et permet d'inspecter les **octets bruts SoA** de n'importe quel tick sans quitter le TUI.

### Éléments affichés
1. **Sparklines synchronisées (`48` buckets)** : `steerX`, `steerY`, `boost`, `brake`, `FIRE`, `LOCK`. Une **colonne curseur inversée** traverse verticalement les 6 courbes en suivant l'événement sélectionné.
2. **Règle temporelle (`temps [00→fin]`)** : marqueurs de franchissement secteur (`2`, `3`) + curseur jaune **`▲`** + horodatage exact et `%` de progression du run.
3. **Barre de filtres `[f]`** : compteurs en direct pour `Tous`, `Secteurs`, `Bomb/Roll`, `Lock`.
4. **Inspecteur d'octets bruts par tick (`Enter` ou `h`)** : affiche pour le tick courant :
   - **Décodé** : `steerX`/`steerY` en `[-1..+1]` + delta 16-bit `Δ0x....`, `boost`/`brake` en `[0..1]`.
   - **ΔStick & Actions** : valeur hexadécimale et **offset exact (`@0x....`)** dans `last_replay.raw.ibr2` pour chacun des **8 plans SoA** (`X hi/lo`, `Y hi/lo`, `boost`, `brake`, `flags hi/lo`) + décodage `LIVE_FLAG` (`→ ROLL_L | BANK_L`).
   > **Pourquoi les 8 octets d'un même tick ont des adresses éloignées (`@0x052a`, `@0x2675`, ..., `@0xee37`) ?**
   > Parce que `IBR2` range les données par **colonnes homogènes (Structure-of-Arrays / SoA)** afin d'atteindre `~23×` en gzip : les 8 plans sont espacés exactement de `N = totalTicks` octets. L'adresse `@0x....` permet de sauter directement au bon octet dans `ksv` (`[k]`).
5. **Timeline Chronologique paginée** : tous les événements discrets (`mm:ss.cc`, `tick`, badge action).

### Interactions dans `2 Timeline & Sparklines`
- `↑` / `↓` · `PgUp` / `PgDn` · `Home` / `End` : défile la timeline et déplace **en direct** le curseur `▲` dans les sparklines (ainsi que le panneau Hex SoA s'il est ouvert).
- `Enter` : sur un événement d'input (`ROLL`, `BOMB`, `LOCK_RELEASE`, etc.) → ouvre/ferme l'**Inspecteur Hex SoA** du tick ; sur une frontière secteur (`[SECTOR_BOUNDARY]`) → saute vers l'onglet **`3 Checkpoints`** sur ce secteur.
- `h` : ouvre/ferme l'**Inspecteur Hex SoA** sur *n'importe quel* événement (y compris une frontière secteur) ; `Esc` le referme.
- `f` : change le filtre actif (`Tous` → `Secteurs` → `Bomb/Roll` → `Lock`).
- `k` : descend directement dans `ksv` sur le fichier complet `IBR2`.

---

## 4. Onglet `3 Checkpoints 192 o` — Instantané d'état moteur & Diff inter-secteurs

### Pourquoi un onglet dédié en plus de Tab 2 (`Secteurs`) ?

| Dimension | Onglet `2 Timeline` (filtre `Secteurs`) | Onglet `3 Checkpoints 192 o` |
| :--- | :--- | :--- |
| **Source binaire** | Colonnes SoA `ibr2.ksy` (`8 o/tick`, commandes joueur) | Blobs `192 o` `ibr2_sector_checkpoint.ksy` (`0xC1`, état moteur) |
| **Contenu** | Horodatage du passage (`01:11.11`, `t=4267`) + inputs à cet instant | **Photographie complète de l'état moteur** : jauges `Shield`/`Boost`, PV des **7 segments Arwing** + pièces détachées, **`runStats`** (`kills`, `rings`, `barbettes`, `gens`, `bosses`, `deaths`), **BGM logique** (`track`, `xfade`, `simTime`), **PRNG** (`rng`/`vfxRng`) + `scrollZ`/`speed` `Float64` |
| **Utilité** | Comprendre **ce que le joueur a saisi** à l'instant `t` | Auditer la progression entre secteurs (**`Δ S2 → S3`**) et diagnostiquer toute dérive **seek / PRNG / BGM** |
| **Pivot `ksv`** | `k` → ouvre `ibr2.ksy` | `Enter` / `c` → ouvre **`ibr2_sector_checkpoint.ksy`** |

### Éléments affichés
1. **Jauges visuelles** (`█░`) : `Shield` (vert/jaune/rouge + `minShield` le plus bas atteint) et `Boost`.
2. **Bilan Delta inter-secteurs (`Δ S2 → S3`)** : écart exact de score, shield, kills/spawned, rings, bombes et temps écoulé entre deux frontières consécutives.
3. **Intégrité structurelle Arwing (7 segments)** : `core`, `L/R-inner`, `L/R-outer`, `L/R-tip` + masque `shipDetachedMask`.
4. **Télémétrie moteur** : `runStats`, séquenceur `BGM` logique (`track`, `xfadeDurMs`, `simTime`), et états `PRNG` (`rng`, `vfxRng`).
5. **Hexdump `192 o` inline (`h`)** : découpe les `192` octets bruts du checkpoint sélectionné en **4 blocs normatifs** (`Header & PRNG [0x00..0x17]`, `Float64 Bit-Exact [0x18..0x57]`, `Float32 & BGM [0x58..0x9f]`, `HP, Stats & Timers [0xa0..0xbf]`).

### Interactions dans `3 Checkpoints 192 o`
- `↑` / `↓` (ou `s`) : bascule entre `S2 Canyon` et `S3 Amazon` (ou fait défiler le hexdump quand `[h]` est actif).
- `PgUp` / `PgDn` · `Home` / `End` : défilement rapide.
- `h` : affiche/masque le **hexdump `192 o` par blocs** du checkpoint actif (`Esc` pour refermer).
- `Enter` (ou `c`) : ouvre **`ksv`** sur les `192 o` bruts avec `docs/specs/ibr2_sector_checkpoint.ksy`, puis revient au TUI.

---

## 5. Onglet `4 Anatomie Binaire` — Compression, Entropie & Marges SSOT

### Rôle
L'onglet **Anatomie Binaire** audite l'efficacité réelle du format `IBR2` sur le fichier chargé (hors-TTY : `task replay:inspect VIEW=anatomy`).

### Métriques affichées
1. **Tableau par bloc & plan SoA** (`header`, `meta`, `sx_hi/lo`, `sy_hi/lo`, `boost`, `brake`, `flg_hi/lo`) :
   - **Brut → Defl. (`o`) + Ratio (`×`) + Part DEFLATE (`█░`)** : contribution réelle de chaque plan après DEFLATE brut (sans surcoût d'en-tête gzip 18 o par colonne).
   - **Entropie de Shannon `H` (`0..8` bits/o)** : `0` = constant, `8` = bruit incompressible ; le profil détaillé compare `DEFLATE` au plancher théorique `N×H/8` pour isoler le gain LZ77.
   - **`0x00%` & `RLE`** : taux de zéros et longueur moyenne des plages identiques consécutives (valide le choix delta + plans `hi`/`lo`).
   - **`Uniq / 256`** : nombre d'octets distincts utilisés par le plan.
2. **Preuve A/B live (`IBR2 SoA+Delta` vs `AoS Naïf sans delta`)** : re-compresse en mémoire les mêmes `N` ticks en AoS entrelacé `8 o/tick` sans delta pour mesurer le gain net exact sur *ce* replay (fichier complet + colonnes seules).
3. **Marges normatives SSOT & `localStorage`** : jauges `%` par rapport aux plafonds `replayFormat.js` (`metaLen / 16 Ko`, `totalTicks / 432 000`, `raw / 16 Mio` anti-zip-bomb, `packed / 4 Mio` OOM, `localStorage base64 / 5 Mio`).

### Interactions dans `4 Anatomie Binaire`
- `↑` / `↓` : sélectionne un bloc/plan (`header`, `meta`, `sx_hi`…`flg_lo`).
- `PgUp` / `PgDn` · `Home` / `End` : fait défiler la vue si le terminal est compact.
- `Enter` / `h` : déplie/replie le **profil du plan** (`@offset..@end`, comparaison Shannon/LZ77, **Top-5 octets fréquents**, 16 premiers octets hex).
- `k` : pivote dans `ksv` sur le binaire complet.

---

## 6. Utiliser `MY REPLAYS` & la synchro Cloud locale ([ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md))

```bash
# Lancer le jeu en local ISO prod (Docker PHP 8.1 + SQLite + ?replayCloud=1&telemetry=1)
task play

# Lancer sans Docker (serveur statique pur : MY REPLAYS reste utilisable en mode LOCAL / OFFLINE)
task play:static

# Valider bout-en-bout l'auto-upload, MY REPLAYS (LOCAL + SYNC), MINIMAL/GLASS/SOLID et deep-links cloud
task replay:verify:cloud
```

- **Depuis le menu titre ou `#end-screen`** : cliquer **`MY REPLAYS`** ouvre `#my-replays-modal` (fermable via `Esc` sans fermer `#end-screen`).
- **Synchronisation transparente (zéro bouton manuel `SYNC`)** : chaque partie terminée (`VICTORY`/`GAME_OVER`), interrompue (`TITLE`) ou pré-existante en local est synchronisée automatiquement en arrière-plan dès que le serveur est joignable (`CLOUD · N / 20`, lecture 1-clic `▶ PLAY`, export `⬇`). En mode hors-ligne, l'outbox `QUEUED` (`ib_replay_outbox_v1`) et le slot `LOCAL` restent jouables puis se résorbent silencieusement à la reconnexion.
- **Suppression côté joueur (`✕`, soft-delete serveur)** : cliquer **`✕`** retire immédiatement le replay de la liste du joueur (et vide le slot local s'il correspond), tandis que le backend o2switch marque uniquement `player_deleted_at` (soft-delete, migration `008`) sans supprimer la ligne SQLite ni le binaire `.ibr2` sur disque — tout ce qui a été uploadé reste consultable et rejouable côté Admin.
- **Deep-links & compatibilité** : `?replay=last` rejoue le slot local ; `?replay=cloud:<id>` télécharge et lance directement un replay cloud autorisé (avec bandeau ambre `⚠ SIM vX ≠ vY — DESYNC POSSIBLE` si `simVersion` diffère du build courant).
- **Opt-out** : désactiver **`Cloud Replays`** dans `F3 → SYSTEM` (`settings.replayCloud = false`) coupe l'auto-upload sans affecter les replays locaux ni `IMPORT .IBR2`.

---

## 7. Dashboard Admin : Observer, filtrer & télécharger les Replays Joueurs

L'onglet **`Replays`** du dashboard d'administration (`api/dashboard.php`, authentification obligatoire par cookie révocable `ib_dash_auth` `HttpOnly` / `SameSite=Strict` + CSP stricte sans `unsafe-inline`) permet d'inspecter les runs `.ibr2` de tous les joueurs sans exposer d'URL publique :

- **Observabilité & quotas** : bandeau temps réel affichant le nombre de replays stockés (`N / 5 000`), les blobs uniques dédupliqués SHA-256, l'occupation disque hors webroot (`0600`) et la baseline `SIM v1` (`IB_REPLAY_CURRENT_SIM_VERSION` alignée sur `SIM_COMPAT_VERSION`).
- **Filtres combinables** : période globale (`24h`, `7d`, `30d`, `All`), secteur (`S1..S3`), score minimum, `app_version`, `sim_version`, profil GPU (`DGPU_DESKTOP`, `IGPU_DESKTOP`, `TBDR_MOBILE`, etc.), préfixe `player_hash` (cliquable directement sur chaque ligne sans jamais exposer le hash complet `64` hex), issue (`VICTORY`/`GAME_OVER`), visibilité joueur (`All visibility` / `Visible to player` / `Hidden by user` — les runs supprimés côté joueur restent conservés et identifiés par le badge **`HIDDEN`**), recherche texte, tri (`Newest`, `Highest score`, `Longest run`, `Largest file`, `Oldest`) et pagination SQL.
- **Action `Watch`** : ouvre un nouvel onglet `../index.html?replay=cloud:<id>&scope=admin` qui télécharge le binaire via `fetch('./api/replays.php?action=download&id=...', { credentials: 'same-origin' })` (cookie `ib_dash_auth`) et lance le lecteur WebGL2 VLC (`src/app/replayController.js` + `src/ui/replayBar.js`). En cas de divergence `sim_version`, un badge `SIM vX ⚠` apparaît dans le tableau et le bandeau ambre `⚠ SIM vX ≠ vY — DESYNC POSSIBLE` s'affiche dans la barre de lecture.
- **Action `.ibr2` & inspection CLI locale** : télécharge `iron-bastion-<id>.ibr2` (session admin requise, `401` pour tout anonyme) pour analyse hors-ligne dans l'inspecteur TUI/Kaitai :

```bash
# Inspecter un replay téléchargé depuis le dashboard admin (commande prête à copier dans le panneau JSON de la ligne)
task replay:inspect FILE=~/Downloads/iron-bastion-<id>.ibr2

# Valider bout-en-bout en Docker PHP 8.1 + Chromium WebGL2 (401 anonyme, login admin, filtres, Watch tiers, mismatch sim_version, download + CLI inspect)
task replay:verify:admin
```

- **Suppression modération** : le panneau dépliable **`JSON`** de chaque ligne expose les métadonnées complètes (sans `player_hash` brut) et un bouton **`Delete replay`** protégé par jeton CSRF (supprime la ligne SQLite et délie le blob `.ibr2` sur disque dès que sa référence SHA-256 tombe à `0`).
