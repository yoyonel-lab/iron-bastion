# Spécification du Format Binaire `IBR2` (RFC & Kaitai Struct)

> **Statut** : Normatif (`v2`) · **Nature** : Format binaire maison (*custom*) encapsulé dans **gzip standard (RFC 1952)** · **Endianness** : Little-Endian (`LE`)
> **Implémentation SSOT** : `src/core/replayFormat.js` · `src/core/sectorCheckpoint.js`
> **Spécifications machine** : `docs/specs/ibr2.ksy` (Kaitai Struct) · `docs/specs/ibr2_sector_checkpoint.ksy` (Kaitai Struct) · `docs/specs/ibr2-meta.schema.json` (JSON Schema Draft 2020-12)
> **Verrou anti-drift & conformité exécutable CI** : `tests/docDrift.test.mjs` (constantes/enums/tailles) · `tests/ibr2_spec_conformance.test.mjs` (décodage binaire exécutable des `.ksy` + validation JSON Schema sur buffers réels)

---

## 1. Fiche d'identité & Objectifs

`IBR2` (*Iron Bastion Replay v2*) est un format binaire compact et déterministe conçu pour enregistrer une **sortie humaine complète à 60 Hz** (clavier/souris, tactile ou manette) et la rejouer au **tick et au pixel près** entre architectures (`x86_64` ↔ `ARM64`) sans dépendance externe.

| Propriété | Valeur normative |
| :--- | :--- |
| **Extension de fichier** | `.ibr2` (ex. `iron-bastion-3434647502-185t.ibr2`) |
| **Type MIME conseillé** | `application/octet-stream` (ou `application/vnd.iron-bastion.replay+gzip`) |
| **Enveloppe de transport** | **Brut** (`49 42 52 32` = `"IBR2"`) ou **gzip RFC 1952** (`1F 8B`, auto-détecté) |
| **Ordre des octets** | Little-Endian (`LE`) pour tous les entiers/flottants multi-octets d'en-tête |
| **Taille fixe d'en-tête** | `32 octets` (`IBR2_HEADER_BYTES = 32`) |
| **Coût brut par tick** | `8 octets / tick` (`IBR2_BYTES_PER_TICK = 8`, soit `144 Ko` brut / 5 min @ 60 Hz) |
| **Taille typique gzip** | `~17.4 Ko` pour `15 288 ticks` (campagne complète 3 secteurs, ratio `~7×`) |
| **Intégrité** | `CRC32` IEEE 802.3 (polynôme `0xEDB88320`) sur `[meta + colonnes SoA]` |
| **Clé `localStorage`** | `iron_bastion_last_replay_ibr2` (dernier run local base64) · `ib_player_token` (identité opaque 256-bit) · `ib_replay_outbox_v1` (file d'attente cloud offline, voir [ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md)) |

### Vue d'ensemble du conteneur

```mermaid
flowchart LR
  FILE["Fichier .ibr2"] --> DETECT{"Octets 0..1 == 0x1F 0x8B ?"}
  DETECT -- "Oui (gzip RFC 1952)" --> GUNZIP["DecompressionStream('gzip')\nPlafond anti-zip-bomb <= 16 MiB"]
  DETECT -- "Non (raw IBR2)" --> RAW["Flux binaire IBR2 brut"]
  GUNZIP --> RAW
  RAW --> HDR["En-tête fixe 32 o\nMagic 'IBR2' + v2 + seed + totalTicks + CRC32"]
  RAW --> META["Métadonnées UTF-8 JSON\n0 .. 16 384 o (dont checkpoints 192 o base64)"]
  RAW --> SOA["Colonnes SoA (8 x N octets)\nsx/sy delta hi+lo | boost | brake | flags hi+lo"]
  HDR -. "Vérifie CRC32 IEEE-802.3 sur [32 .. EOF]" .-> META
  HDR -. "Longueur exacte = 32 + metaLen + 8*N" .-> SOA
```

---

## 2. Structure binaire globale (`IBR2`)

Une fois décompressé (si enveloppé gzip), un flux `IBR2` est strictement contigu et sa taille totale en octets **DOIT** être exactement égale à :

```text
totalBytes = 32 + metaLen + (totalTicks × 8)
```

Toute différence d'un seul octet en plus ou en moins est rejetée par le décodeur (`IBR2 length mismatch`).

### 2.1 Schéma de l'en-tête fixe (`32 octets`, offsets `0..31`)

Représentation bit-à-bit au format RFC IETF (32 bits par ligne) :

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|      'I'      |      'B'      |      'R'      |      '2'      |  0x00..0x03
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|  version (=2) |  headerFlags  |  startLevel   |    tickHz     |  0x04..0x07
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                        seed (uint32 LE)                       |  0x08..0x0B
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                     totalTicks (uint32 LE)                    |  0x0C..0x0F
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                     buildHash (uint32 LE)                     |  0x10..0x13
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                      metaLen (uint32 LE)                      |  0x14..0x17
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    payloadCrc32 (uint32 LE)                   |  0x18..0x1B
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                     reserved (=0, uint32 LE)                  |  0x1C..0x1F
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

### 2.2 Table normative des champs d'en-tête

| Offset | Taille | Champ | Type | Contraintes & Valeurs | Rôle |
| :---: | :---: | :--- | :--- | :--- | :--- |
| `0..3` | 4 o | `magic` | `ASCII[4]` | Exactement `"IBR2"` (`49 42 52 32`, `0x32524249` LE) | Signature du format |
| `4` | 1 o | `version` | `uint8` | Exactement `2` (`IBR2_VERSION`) | Version majeure du wire format |
| `5` | 1 o | `headerFlags` | `uint8` | Bitmask `IBR2_HEADER_FLAG` (cf. §2.3) | Options de déterminisme de la session |
| `6` | 1 o | `startLevel` | `uint8` | `1`, `2` ou `3` | Secteur initial (`1`=Orbital, `2`=Canyon, `3`=Amazon) |
| `7` | 1 o | `tickHz` | `uint8` | `≥ 1` (nominal : `60`) | Cadence fixe de la boucle physique |
| `8..11` | 4 o | `seed` | `uint32 LE` | `[0 .. 2³² − 1]` (CSPRNG non nul en jeu live) | Graine des PRNG `rng` et `vfxRng` |
| `12..15` | 4 o | `totalTicks` | `uint32 LE` | `0 .. 432 000` (max 2 h @ 60 Hz) | Nombre `N` d'échantillons par colonne SoA |
| `16..19` | 4 o | `buildHash` | `uint32 LE` | FNV-1a 32-bit de `meta.commitShort` (ou `0`) | Empreinte courte du build ayant enregistré le run |
| `20..23` | 4 o | `metaLen` | `uint32 LE` | `0 .. 16 384` (`IBR2_MAX_META_BYTES`) | Longueur exacte en octets UTF-8 du bloc `meta` |
| `24..27` | 4 o | `payloadCrc32` | `uint32 LE` | IEEE 802.3 CRC32 (poly `0xEDB88320`) | Somme de contrôle sur les octets `[32 .. EOF]` |
| `28..31` | 4 o | `reserved` | `uint32 LE` | Écrit à `0` en v2 | Réservé aux évolutions futures |

> **Calcul de `buildHash` (FNV-1a 32-bit)** : offset basis `0x811C9DC5`, prime `0x01000193`, appliqué octet par octet sur `commitShort` ASCII (`0` si chaîne vide).

### 2.3 Bitmask `headerFlags` (offset `5`, `1 octet`)

| Bit | Masque | Constante JS | Signification |
| :---: | :---: | :--- | :--- |
| `0` | `0x01` | `MOBILE_DEBRIS` | `1` = budget débris `'mobile'`, `0` = `'desktop'` (fige la parité cross-device) |
| `1` | `0x02` | `JUMP_TO_BOSS` | `1` = départ direct à l'arène Boss du secteur `startLevel` |
| `2` | `0x04` | `FIXED_VISUAL_STEP` | `1` = cadence visuelle verrouillée sur le pas fixe `1/tickHz` |
| `3..7` | `0xF8` | *(réservé)* | Écrit à `0` en `v2` |

---

## 3. Colonnes SoA (`8 × N octets`) & Quantification

À partir de l'offset `32 + metaLen`, les `N = totalTicks` ticks sont stockés en **Structure-of-Arrays (SoA)** par **plans d'octets homogènes** afin de maximiser la compression DEFLATE/gzip :

```text
Offset relatif au début des colonnes (off0 = 32 + metaLen) :
  [0*N .. 1*N - 1]   sx_delta_hi[N]   (uint8)  Octet fort  (diff >>> 8) du delta 16-bit de steerX
  [1*N .. 2*N - 1]   sx_delta_lo[N]   (uint8)  Octet faible (diff & 0xFF) du delta 16-bit de steerX
  [2*N .. 3*N - 1]   sy_delta_hi[N]   (uint8)  Octet fort  (diff >>> 8) du delta 16-bit de steerY
  [3*N .. 4*N - 1]   sy_delta_lo[N]   (uint8)  Octet faible (diff & 0xFF) du delta 16-bit de steerY
  [4*N .. 5*N - 1]   boost[N]         (uint8)  Poussée [0..255] -> [0.0 .. 1.0]
  [5*N .. 6*N - 1]   brake[N]         (uint8)  Aérofrein [0..255] -> [0.0 .. 1.0]
  [6*N .. 7*N - 1]   flags_hi[N]      (uint8)  Octet fort  (flags >>> 8) de LIVE_FLAG (brut, non-delta)
  [7*N .. 8*N - 1]   flags_lo[N]      (uint8)  Octet faible (flags & 0xFF) de LIVE_FLAG (brut, non-delta)
```

### 3.1 Pourquoi des plans d'octets delta (`hi`/`lo`) ?

Sur un vaisseau piloté à 60 Hz, la direction `steerX`/`steerY` varie lentement d'un tick au suivant :
- Le **delta 16-bit** `(cur - prev) & 0xFFFF` vaut presque toujours `0` ou un très petit entier signé.
- En séparant l'octet fort (`hi`) et l'octet faible (`lo`), le plan `hi` devient une longue séquence de `0x00` / `0xFF`, que DEFLATE/gzip compresse en quelques octets (`122 Ko → 17.4 Ko` sur une campagne complète de `15 288` ticks).

### 3.2 Formules exactes de quantification & reconstruction

**Axes bipolaires (`sx`, `sy` ∈ `[-1, +1]`, `AXIS_SCALE = 32767`)** :
- Quantification à l'ingestion (*quantize-on-ingest*) : `q = Math.round(clamp(v, -1, 1) * 32767)` (`Int16 ∈ [-32767, +32767]`).
- Encodage delta (`prev = 0` initial) : `diff = ((q & 0xFFFF) - prev) & 0xFFFF`, puis `hi[i] = diff >>> 8`, `lo[i] = diff & 0xFF`, `prev = q & 0xFFFF`.
- Décodage (`prev = 0` initial) :
  ```text
  diff   = (hi[i] << 8) | lo[i]
  prev   = (prev + diff) & 0xFFFF
  q[i]   = (prev << 16) >> 16               // extension de signe 16 -> 32 bits
  steer  = clamp(q[i], -32767, 32767) / 32767.0 + 0
  ```

**Gâchettes unipolaires (`boost`, `brake` ∈ `[0, 1]`, `UNIT_SCALE = 255`)** :
- Quantification : `q = Math.round(clamp(v, 0, 1) * 255)` (`Uint8 ∈ [0, 255]`).
- Déquantification : `val = clamp(q, 0, 255) / 255.0`.

### 3.3 Bitmask `LIVE_FLAG` (`16 bits` par tick, plans `flags_hi` / `flags_lo`)

Reconstruit par `flags[i] = (flags_hi[i] << 8) | flags_lo[i]` (non delta-encodé) :

| Bit | Masque | Plan | Constante JS | Effet au tick boundary |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `0x0001` | `lo` | `FIRE` | Tir laser principal maintenu |
| `1` | `0x0002` | `lo` | `LOCK` | Maintien du viseur charge / lock-on homing |
| `2` | `0x0004` | `lo` | `ROLL_L` | Impulsion tonneau (*barrel roll*) gauche |
| `3` | `0x0008` | `lo` | `ROLL_R` | Impulsion tonneau (*barrel roll*) droite |
| `4` | `0x0010` | `lo` | `BOMB` | Impulsion Nova Bomb |
| `5` | `0x0020` | `lo` | `AUTO_FIRE` | État du tir automatique (mode tactile) |
| `6` | `0x0040` | `lo` | `SKIP_TRANSITION` | Demande de saut de transition inter-secteur |
| `7` | `0x0080` | `lo` | `BANK_L` | Inclinaison (*bank*) aile gauche maintenue |
| `8` | `0x0100` | `hi` | `BANK_R` | Inclinaison (*bank*) aile droite maintenue |
| `9` | `0x0200` | `hi` | `RETRY_SECTOR` | Reprise du secteur courant |
| `10` | `0x0400` | `hi` | `BOSS_DEBUG_JUMP` | Saut debug vers le Boss |
| `11` | `0x0800` | `hi` | `CANCEL_INPUTS` | Annulation silencieuse des entrées (Pause/Photo/Blur sans faux tir lock-on) |
| `12..15` | `0xF000` | `hi` | *(réservé)* | Écrit à `0` en `v2` |

---

## 4. Exemple réel annoté (Hex Dump `104 octets`, `3 ticks`)

Dump généré directement par `encodeReplayBinary()` (`src/core/replayFormat.js`) pour `seed = 0x12345678`, `startLevel = 1`, `tickHz = 60`, `fixedVisualStep = true`, `meta = {"buildVersion":"0.1.0","commitShort":"65a9af5"}`, et 3 ticks (`sx = [0, +0.5, +0.5]`, `sy = [0, -0.25, 0]`, `boost = [0, 1.0, 0.5]`, `brake = [0, 0, 0]`, `flags = [FIRE, FIRE|ROLL_L, FIRE|BOMB]`) :

```text
Offset  Hexadecimal                                      Décodage humain
0000:   49 42 52 32  02  04  01  3c  78 56 34 12  03 00 00 00
        ^^^^^^^^^^^  ^^  ^^  ^^  ^^  ^^^^^^^^^^^  ^^^^^^^^^^^
        "IBR2"       v2  flg L1  60  seed=0x12345678  N=3 ticks

0010:   c8 f1 74 d5  30 00 00 00  87 10 4e 65  00 00 00 00
        ^^^^^^^^^^^  ^^^^^^^^^^^  ^^^^^^^^^^^  ^^^^^^^^^^^
        FNV1a("65a9af5")  metaLen=48  CRC32=0x654e1087  reserved=0

0020:   7b 22 62 75 69 6c 64 56 65 72 73 69 6f 6e 22 3a  {"buildVersion":
0030:   22 30 2e 31 2e 30 22 2c 22 63 6f 6d 6d 69 74 53  "0.1.0","commitS
0040:   68 6f 72 74 22 3a 22 36 35 61 39 61 66 35 22 7d  hort":"65a9af5"}

0050:   00 40 00  00 00 00  00 e0 20  00 00 00  00 ff 80  00
        ^^^^^^^^  ^^^^^^^^  ^^^^^^^^  ^^^^^^^^  ^^^^^^^^  ^^
        sx_hi     sx_lo     sy_hi     sy_lo     boost     brake[0]
        (0,+16384,0)        (0,-8192,+8192)     (0,255,128)

0060:   00 00  00 00 00  01 05 11
        ^^^^^  ^^^^^^^^  ^^^^^^^^
        brake  flags_hi  flags_lo (0x0001, 0x0005, 0x0011)
```

---

## 5. Métadonnées UTF-8 (`meta`) & JSON Schema

Le bloc optionnel `[32 .. 32 + metaLen − 1]` contient un objet JSON encodé en UTF-8 (`metaLen = 0` signifie `{}`). Son contrat est formalisé par `docs/specs/ibr2-meta.schema.json` :

| Clé JSON | Type | Rôle |
| :--- | :--- | :--- |
| `simVersion` | `integer ≥ 1` | Version explicite de compatibilité simulation (`SIM_COMPAT_VERSION = 1`, [ADR-0012](../adr/0012-centralized-ibr2-replay-storage-and-admin-playback.md)). Un écart avec le build courant déclenche un bandeau non bloquant `⚠ SIM vX ≠ vY — DESYNC POSSIBLE` dans `MY REPLAYS` et `#replay-playback-bar`. |
| `levelSchemaVersion` | `1 \| 2` _(opt.)_ | Présent uniquement sur un niveau `schemaVersion: 2` (`ADR-0024` PR 2B, rail 3D Bishop & forks) ; omis sur `v1` (`0` octet modifié sur S1–S3). |
| `levelId` | `integer 1..99` _(opt.)_ | Identifiant logique du secteur `v2` (préserve l'en-tête binaire `startLevel ∈ {1,2,3}` et `8 B/tick`). |
| `levelHash` | `string /^[0-9a-f]{8}$/` _(opt.)_ | Empreinte déterministe FNV-1a 32-bit du niveau `schemaVersion: 2` compilé (`computeLevelContentHash`). |
| `runId` | `string` (`^[a-zA-Z0-9_-]{8,64}$`) | Identifiant unique de sortie utilisé pour l'idempotence serveur (`UNIQUE(run_id)`) et la déduplication local ↔ outbox ↔ cloud. |
| `buildVersion` | `string` | Version sémantique de l'application (`"0.5.0"` ou `"dev"`) |
| `commitShort` | `string` | SHA court Git source de `header.buildHash` |
| `gpuProfile` | `string` | Profil GPU détecté à l'enregistrement (`TBDR_MOBILE`, `IGPU_DESKTOP`, `DGPU_DESKTOP`, `SOFTWARE`, …) |
| `recordedAt` | `string` (ISO-8601) | Horodatage UTC de début d'enregistrement |
| `inputDevice` | `string` | Modalité d'entrée active au lancement (`"kb_mouse"`, `"touch"`, `"gamepad"`) |
| `finalScore` | `integer ≥ 0` | Score joueur au moment de l'export |
| `endFsm` | `string \| null` | État FSM gameplay à l'export (`"VICTORY"`, `"GAME_OVER"`, `"PLAYING"`, etc.) |
| `sectorCheckpoints` | `Record<"1"\|"2"\|"3", string>` | Mini-checkpoints binaires `192 o` encodés en **256 caractères base64** exacts (sans padding `=`) |
| `events` | `Array<{ t: int, k: string, l?: int }>` _(opt.)_ | Jalons métier de timeline (Lot 3 `#302`, `src/core/replayMarkers.js`) : tableau borné à `≤ 64` entrées (`MAX_REPLAY_META_EVENTS = IBR2_MAX_META_KEYS`), `k ∈ {"sector","boss","bomb","hit","death","retry"}`, tick `t ∈ [0, totalTicks]`, niveau optionnel `l ∈ [1, 99]`. Strictement optionnel (`SIM_COMPAT_VERSION = 1` inchangé, `100 %` rétro-compatible avec les `.ibr2` existants comme `replays/campaign.ibr2`). |

---

## 6. Sous-format Mini-Checkpoint Secteur (`192 octets`, magic `0xC1`)

Pour permettre les sauts instantanés (`S1`/`S2`/`S3`) et le seek arrière rapide (`12×–300×`) sans sérialiser le graphe de scène Three.js, le moteur capture un **mini-checkpoint fixe de `192 octets`** à chaque franchissement de frontière de secteur (`src/core/sectorCheckpoint.js`, spécification Kaitai `docs/specs/ibr2_sector_checkpoint.ksy`).

```mermaid
flowchart LR
  S1["Run 60 Hz (S1 -> S2)"] --> CAP["captureSectorCheckpoint()\n192 octets exacts (0xC1)"]
  CAP --> B64["Base64 (256 chars exacts)\nIBR2.meta.sectorCheckpoints['2']"]
  B64 --> SEEK["Seek utilisateur vers tick T >= tick(S2)"]
  SEEK --> REST["restoreSectorCheckpoint()\nPRNG + Float64 + HP + runStats + BGM"]
  REST --> SIM["Ré-simulation silencieuse bornée <= 10 ms/rAF\nParité bit-à-bit 0 diff"]
```

### 6.1 Découpage exhaustif des `192 octets` (`[0..191]`)

| Bloc | Offsets | Champ(s) | Type (LE) | Unité / Domaine |
| :--- | :---: | :--- | :--- | :--- |
| **Header & PRNG (24 o)** | `0` | `magicVer` | `uint8` | Exactement `0xC1` (`SECTOR_CHECKPOINT_MAGIC`) |
| | `1` | `level` | `uint8` | `1..3` |
| | `2` | `fsmStateId` | `uint8` | `0=STAGE_INTRO`, `1=STAGE_WARP`, `2=CORRIDOR_PLAY`, `3=BOSS_COMBAT` |
| | `3` | `bombs` | `uint8` | `0..255` |
| | `4` | `weaponTier` | `uint8` | `1..3` |
| | `5` | `flags` | `uint8` | Bitmask `CHECKPOINT_FLAG` (cf. §6.2) |
| | `6` | `bgmTrackId` | `uint8` | `0=null`, `1=phase1`, `2=boss1`, `3=level2`, `4=boss2`, `5=level3`, `6=boss3` |
| | `7` | `shipDetachedMask` | `uint8` | Masque 7 bits (`& 0x7F`) des pièces détachées de l'Arwing |
| | `8..11` | `tick` | `uint32` | Tick exact à la capture |
| | `12..15` | `score` | `uint32` | Score cumulé |
| | `16..19` | `rngState` | `uint32` | État interne exact du PRNG gameplay |
| | `20..23` | `vfxRngState` | `uint32` | État interne exact du PRNG VFX |
| **Float64 Bit-Exact (64 o)** | `24..31` | `simTime` | `float64` | Temps logique cumulé (s) |
| | `32..39` | `worldScrollZ` | `float64` | Position longitudinale du corridor |
| | `40..47` | `worldSpeed` | `float64` | Vitesse corridor (unités/s) |
| | `48..55` | `shipPosX` | `float64` | Position X Arwing |
| | `56..63` | `shipPosY` | `float64` | Position Y Arwing |
| | `64..71` | `shipVelX` | `float64` | Vitesse X Arwing |
| | `72..79` | `shipVelY` | `float64` | Vitesse Y Arwing |
| | `80..87` | `bgmTrackStartSimTime` | `float64` | `simTime` d'ancrage de la piste BGM active |
| **Float32 & BGM (72 o)** | `88..91` | `shield` | `float32` | Bouclier `0..100` |
| | `92..95` | `boost` | `float32` | Jauge boost `0..100` |
| | `96..99` | `biomeMix` | `float32` | Mix biome S1→S2 `[0, 1]` |
| | `100..103` | `jungleMix` | `float32` | Mix biome S2→S3 `[0, 1]` |
| | `104..127` | `pitch`, `pitchVel`, `yaw`, `yawVel`, `bank`, `bankVel` | `6 × float32` | Attitudes & vitesses angulaires (rad, rad/s) |
| | `128..143` | `rollAngle`, `rollTimer`, `rollCooldown`, `fireCooldown` | `4 × float32` | Tonneau & cadence tir (rad, s) |
| | `144..151` | `trauma`, `traumaTime` | `2 × float32` | Shake caméra `[0, 1]` & horloge bruit (s) |
| | `152..155` | `bgmXfadeRemSec` | `float32` | Durée restante du crossfade BGM (s) |
| | `156..159` | `bgmXfadeDurMs` | `uint32` | Durée totale du crossfade BGM en **ms** (décodé `/ 1000`) |
| **HP, Stats & Timers (32 o)** | `160..166` | `shipPartHp[0..6]` | `7 × uint8` | PV des 7 segments Arwing (`core..wing_tip_r`) |
| | `167` | `minShield` | `uint8` | Bouclier minimum atteint (`runStats.minShield`) |
| | `168..175` | `enemiesSpawned`, `enemiesKilled`, `ringsSpawned`, `ringsCollected` | `4 × uint16` | Compteurs `runStats` |
| | `176..180` | `barbettesDestroyed`, `gensDestroyed`, `bossesDefeated`, `bombsUsed`, `deaths` | `5 × uint8` | Compteurs combat/boss `runStats` |
| | `181` | `damageVfxTimerTicks` | `uint8` | Flash dégâts quantifié à 60 Hz (`round(sec × 60)`, décodé `/ 60`) |
| | `182..191` | `rollDurationMs`, `rollBufferTimerMs`, `fireHoldTimeMs`, `rmbHoldTimeMs`, `phaseInvulnMs` | `5 × uint16` | Timers gameplay en **ms** (décodés `/ 1000`) |

### 6.2 Bitmask `CHECKPOINT_FLAG` (offset `5` du checkpoint)

| Bit | Masque | Constante JS | Signification |
| :---: | :---: | :--- | :--- |
| `0` | `0x01` | `WAS_BOOSTING` | Boost actif au tick précédent |
| `1` | `0x02` | `WAS_BRAKING` | Aérofrein actif au tick précédent |
| `2` | `0x04` | `RMB_HELD` | Bouton lock / charge maintenu |
| `3` | `0x08` | `REPLAY_PREV_LOCK` | État lock précédent (détection front descendant) |
| `4` | `0x10` | `ROLL_DIR_POS` | `1` → `rollDir = +1`, `0` → `-1` |
| `5` | `0x20` | `ROLL_BUF_DIR_POS` | `1` → `rollBufferDir = +1`, `0` → `-1` |
| `6` | `0x40` | `BGM_PLAYING` | Séquenceur BGM logique actif |
| `7` | `0x80` | `BGM_IS_BOSS` | Piste BGM active = thème Boss |

---

## 7. Règles de Validation, Sécurité & Politique de Versioning

Le pipeline d'import (`src/ui/replayFileIo.js` → `src/app/replaySession.js` → `src/core/replayFormat.js` → `src/core/sectorCheckpoint.js` → `src/app/replaySeek.js`) applique une défense en profondeur **fail-fast et transactionnelle** (zéro mutation d'état jeu/UI tant que le payload n'est pas intégralement validé) :

| Couche / Vérification | Seuil normatif | Erreur / Comportement en cas d'échec |
| :--- | :--- | :--- |
| **Garde OOM pré-lecture (`File.size`)** | `1 o ≤ file.size ≤ 4 MiB` (`IBR2_MAX_IMPORT_BYTES`) | Rejet avant `file.arrayBuffer()` (zéro allocation RAM sur fichier géant) + sanitisation nom export |
| **Garde anti-zip-bomb (`gzip`)** | Entrée `≤ 16 MiB` et flux décompressé `≤ 16 MiB` en streaming | `IBR2 stream exceeded safety limit` (annulation immédiate du stream sur bombe `18 MiB` compressée en `~18 Ko`) |
| **En-tête, Magic & Réservés** | `≥ 32 o`, `"IBR2"`, `version === 2`, `headerFlags & ~0x07 === 0`, `reserved === 0` | Rejet immédiat par champ |
| **Bornes domaine** | `startLevel ∈ [1..3]`, `tickHz === 60`, `metaLen ≤ 16 384`, `totalTicks ≤ 432 000` | Erreur explicite par champ |
| **Longueur & Intégrité CRC32** | `byteLength === 32 + metaLen + totalTicks × 8` + `CRC32([32..EOF]) === payloadCrc32` | `IBR2 length mismatch` / `IBR2 CRC32 mismatch` *(en `.ibr2` gzippé, le CRC32 RFC 1952 couvre en plus les 32 o d'en-tête `[0..EOF]`)* |
| **Hygiène `meta` UTF-8 & JSON** | `TextDecoder('utf-8', { fatal: true })`, racine objet non-tableau, profondeur `≤ 6`, `≤ 64` clés/éléments | Rejet UTF-8 invalide / stack DoS ; suppression récursive de `__proto__`, `constructor`, `prototype` |
| **Checkpoints `192 o` (`0xC1`)** | Base64 strict `256 chars` avant `atob()`, `weaponTier ∈ [1..3]`, `tick ≤ totalTicks`, `level === clé`, **25 flottants finis & bornés** | Zéro empoisonnement `NaN`/`±Infinity`/coordonnées extrêmes dans Three.js ou WebAudio ; checkpoint invalide ignoré proprement |
| **Couplage moteur & Import transactionnel** | Pré-décodage avant teardown UI/Photo/Replay, masquage `LIVE_FLAG_MASK`, `RETRY_SECTOR` `{ fromReplay: true }` | Un `.ibr2` hostile ne détruit jamais la session active, ne détourne pas `AppSessionFSM` en `LIVE_PLAY`, et garde `0` coordonnée `NaN` |

> **Couverture fuzzing & tests adversariaux CI** : `tests/replay_security_fuzz.test.mjs` exécute à chaque CI **1 200 mutations/buffers aléatoires** (raw & gzip), une **vraie zip-bomb gzip `18 MiB`**, un test OOM `File.size = 2 GiB`, **100 injections `NaN`/`±Infinity`/OOB** sur les 25 flottants de checkpoint + **300 buffers `192 o`**, des attaques **prototype pollution / UTF-8 / `tickHz` à CRC32 valide**, un **replay hostile `0xFFFF` / `-32768`** exécuté 180 ticks dans le moteur réel, et **250 buffers fuzzés** sur le décompresseur Snappy/WAL (`scripts/lib/leveldb_ibr2.mjs`).

### Politique d'évolution (`v2` → `v3`)

- **Évolutions rétrocompatibles en `v2`** : ajout de clés optionnelles dans `meta` (JSON) ou utilisation des bits réservés (`headerFlags` bits `3..7`, `LIVE_FLAG` bits `12..15`) sans casser les lecteurs existants.
- **Évolutions cassantes (`v3`)** : toute modification de taille d'en-tête, de stride `8 o/tick`, ou de quantification impose d'incrémenter `version` (`3`) et de publier un nouveau schéma `.ksy`.
- **Transition future vers Protocol Buffers / gRPC (scénarios réseau)** : `IBR2` + Kaitai reste optimal pour le **flux binaire autonome 60 Hz** (0 dépendance runtime, magic + CRC32, plans `hi`/`lo` delta). En cas d'évolution vers un **leaderboard anti-triche en ligne**, des **ghosts/multijoueur streaming** ou une **API télémétrie multi-clients**, la stratégie documentée dans [ADR-0011 §4](../adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md#4-alternatives-etudiees-ibr2-kaitai-struct-vs-protocol-buffers-grpc) consiste à **encapsuler le blob `IBR2+gzip` intact (`bytes ibr2_payload`) dans une enveloppe Protobuf/gRPC** plutôt que de remplacer les colonnes SoA par des varints.

---

## 8. Inspection humaine : CLI/TUI Métier Iron Bastion & Pivot Kaitai Struct

L'inspecteur `task replay:inspect` (`scripts/inspect_ibr2.mjs`, zéro dépendance npm) combine une **couche d'analyse métier pure** (`scripts/lib/ibr2_domain_analysis.mjs`) et un **rendu Arbre ANSI / TUI interactif** (`scripts/lib/ibr2_tui.mjs`) avec un **pivot instantané vers `ksv` / `ksdump`** pour descendre au niveau hexadécimal et Kaitai brut.

### 8.1 En une commande Taskfile (extraction auto depuis le navigateur)

```bash
# Terminal interactif (TTY) : ouvre le TUI métier Iron Bastion avec pivot clavier ksv
# Hors TTY / pipe / CI      : affiche l'arbre métier complet (respecte NO_COLOR=1)
task replay:inspect

# Vues métier non-interactives (scriptables / pipables)
task replay:inspect VIEW=domain        # Arbre complet (conteneur, CRC32, télémétrie, sparklines, timeline, CPs)
task replay:inspect VIEW=summary       # Alias de VIEW=domain
task replay:inspect VIEW=timeline      # Sparklines multi-buckets + timeline chronologique complète
task replay:inspect VIEW=checkpoints   # Décodage inline des checkpoints 192 o (jauges, Δ inter-secteurs, 7 segments, BGM, PRNG)
task replay:inspect VIEW=anatomy       # Audit compression DEFLATE/Shannon par plan SoA, preuve A/B SoA vs AoS, marges SSOT

# Pivot direct Kaitai Struct (hexadécimal / YAML / JSON / checkpoint binaire)
task replay:inspect VIEW=ksv
task replay:inspect VIEW=dump
task replay:inspect VIEW=json
task replay:inspect VIEW=checkpoint SECTOR=2

# Ouvrir immédiatement la démo sur l'étalon 3 secteurs (15 288 ticks, S1–S3 + checkpoints S2/S3)
task replay:inspect:demo

# Inspecter un fichier .ibr2 précis exporté depuis le jeu
task replay:inspect FILE=~/Downloads/iron-bastion-run.ibr2
```

### 8.2 Raccourcis clavier du TUI interactif (`VIEW=auto` sur TTY / `VIEW=tui`)

> Guide complet écran par écran (rôle, métriques SoA, lecture des offsets et workflow) : [Guide Inspecteur CLI/TUI `IBR2`](../how-to/inspecter-replay-ibr2.md).

| Touche | Action |
| :---: | :--- |
| `←` / `→` (`Tab` / `1..4`) | Basculer entre les 4 onglets : **`1 Synthèse`**, **`2 Timeline`**, **`3 Checkpoints (192 o)`**, **`4 Anatomie Binaire`** |
| `↑` / `↓` · `PgUp` / `PgDn` · `Home` / `End` | Naviguer / défiler par ligne, par page ou aux extrémités sur tous les onglets (synchronise le curseur `▲` des sparklines en Tab 2) |
| `Enter` | Action contextuelle (drill-down vers `ksv` / onglet cible, ou panneau Hex SoA / profil plan) |
| `h` / `Esc` | Afficher / masquer le panneau **Hex inline** (8 plans SoA en Tab 2, 4 blocs `192 o` en Tab 3, profil Top-5 octets en Tab 4) |
| `f` | Filtrer la timeline en Tab 2 (`Tous` / `Secteurs` / `Bomb/Roll` / `Lock`) |
| `k` | **Pivot instantané `ksv` (`IBR2`)** : suspend proprement le TUI (`rawMode`), ouvre `ksv` sur `last_replay.raw.ibr2` + `docs/specs/ibr2.ksy`, puis revient au TUI |
| `c` (`s` cycle secteur) | **Pivot instantané `ksv` (Checkpoint)** : ouvre `ksv` sur le checkpoint actif (`S2`/`S3`) + `docs/specs/ibr2_sector_checkpoint.ksy`, puis revient au TUI |
| `q` / `Ctrl+C` | Quitter proprement en restaurant le terminal (`rawMode` + curseur) |

### 8.3 Inspection manuelle (Kaitai Web IDE ou `ksc`)

Pour ouvrir et inspecter n'importe quel fichier `.ibr2` octet par octet dans **Kaitai Web IDE** (`https://ide.kaitai.io/`) ou générer un parser (Python, Rust, Go, C++, JS) via `kaitai-struct-compiler` :

```bash
# 1. Décompresser l'enveloppe gzip (si le fichier commence par 1f 8b)
gunzip -c iron-bastion-run.ibr2 > iron-bastion-run.raw.ibr2

# 2. Charger docs/specs/ibr2.ksy + iron-bastion-run.raw.ibr2 dans Kaitai Web IDE
#    (ou compiler un parser dédié : ksc -t python docs/specs/ibr2.ksy)
```

Pour inspecter un mini-checkpoint extrait de `meta.sectorCheckpoints["2"]` :

```bash
# Décoder le base64 (256 chars -> 192 octets exacts) et charger docs/specs/ibr2_sector_checkpoint.ksy
printf '%s' "<BASE64_256_CHARS>" | base64 -d > checkpoint_s2.bin
```

> **Contrat d'isolation Takeover Practice / Sandbox (Lot 4 `#303`)** : la reprise en vol live depuis un replay (`Play from here (Practice)`, `state.takeoverMode = true`) détache le pilote replay et le PRNG déterministe (`clearDeterministicRng`) sans jamais démarrer `replayRecorder.beginHumanRun()`, sans écrire dans `iron_bastion_last_replay_ibr2`, sans rien pousser vers Replay Cloud et sans muter `iron_bastion_progress_v1` (y compris en cas de `RETRY SECTOR`). `SIM_COMPAT_VERSION = 1` et la parité `0 ULP` des sorties classées restent strictement inchangés.
>
> **Couverture transversale Diátaxis** : pour l'architecture d'exécution, les personas et l'isolation multi-joueurs, voir [Replays 100 % Humains & Cloud](../explanation/replays-100-humains.md) et [ADR-0011](../adr/0011-live-replay-tick-queue-and-ibr2-binary-format.md).
