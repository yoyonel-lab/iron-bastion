# ADR-0013 : Migration 100 % Binaire des Replays, Traces IA & Datasets Docs (`IBR2` / `IBT1` / `ST4T` / `IBBH`)

- **Statut** : Accepté
- **Date** : 2026-12-04
- **Portée** : `src/core/replay.js`, `src/core/replayFormat.js`, `src/core/analysisTrace.js`, `src/app/replayController.js`, `src/app/replayRecorder.js`, `src/ui/analysisOverlay.js`, `index.html`, `src/main.js`, `.htaccess`, `scripts/build_prod.mjs`, `scripts/deploy_o2switch.sh`, `scripts/rpi4_deploy_poller.py`, `scripts/sanitize_docs.mjs`, `docs/.vitepress/theme/utils/st4dTelemetryCodec.js`, `docs/.vitepress/theme/utils/benchmarksHistoryCodec.js`, `docs/.vitepress/theme/components/PerfBenchmarkDashboard.vue`

---

## 1. Contexte & Problème

Malgré l'adoption du format binaire `IBR2` ([ADR-0011](./0011-live-replay-tick-queue-and-ibr2-binary-format.md), [ADR-0012](./0012-centralized-ibr2-replay-storage-and-admin-playback.md)) pour les replays joueurs locaux et cloud, **4,86 Mo** de datasets JSON volumineux subsistaient encore dans le dépôt et en production :

1. **Lot A — Replays embarqués (`260,1 Ko` + doublon `17,6 Ko`)** : `replays/{campaign,sector1,sector2,sector3}.replay.json` cohabitaient avec `replays/campaign.reference.ibr2`. À chaque boot PROD, `index.html` préchargeait l'ancien `campaign.replay.json` (`143,9 Ko` brut / `41,4 Ko` gzip) + `JSON.parse()`, sans bénéficier des checkpoints secteur `192 o` déjà intégrés dans `IBR2`.
2. **Lot B — Traces décisionnelles IA dev (`186,8 Ko`)** : `replays/*.trace.json` (`iron-bastion.trace.v1`) répétaient des milliers de chaînes de cibles en clair.
3. **Lot C — Datasets lourds Docs (`4,40 Mo`)** :
   - `docs/public/data/st4d.telemetry.json` (`2 113,6 Ko`) transféré et parsé en JSON pour le Labo 3D ST4D.
   - `docs/data/benchmarks-history.json` (`2 282,9 Ko`) importé statiquement dans `PerfBenchmarkDashboard.vue`, ce qui gonflait le chunk JS VitePress de `reference/benchmarks-mobiles` à **`~1 430 Ko`**.

Un piège sécurité critique bloquait par ailleurs la bascule directe du Lot A : `.htaccess` bloquait globalement tout `*.ibr2` en `HTTP 403` (`<FilesMatch "\.(ibr2|...)$"> Require all denied`).

---

## 2. Décision d'Architecture

Éliminer **100 % des JSON volumineux** (Lots A + B + C) au profit de 4 conteneurs binaires versionnés avec magic ASCII, checksum **CRC32 IEEE-802.3** et compression **gzip** (décompressés nativement par Web `DecompressionStream('gzip')` avec garde anti-zip-bomb bornée) :

```mermaid
flowchart LR
  subgraph GAME["Runtime Jeu (/iron-bastion/)"]
    A["replays/*.ibr2 (36,5 Ko · SSOT)"] -->|"ArrayBuffer -> gunzip + CRC32"| RC["replayController.js\ncreateIbr2Player + CPs 192o"]
    B["replays/*.trace.bin (19,3 Ko · dev-only)"] -->|"Lazy F5 -> IBT1"| AO["analysisOverlay.js"]
  end
  subgraph DOCS["Portail Docs (/iron-bastion/docs/)"]
    C["docs/public/data/st4d.telemetry.bin (406,7 Ko)"] -->|"ST4T v1 (4 plans Int32x100)"| ST["st4dTelemetry.js\nLabo 3D ST4D"]
    D["docs/public/data/benchmarks-history.bin (140,9 Ko)"] -->|"Lazy onMounted -> IBBH v1"| BD["PerfBenchmarkDashboard.vue\nChunk JS 23,9 Ko"]
  end
```

### 2.1 Lot A — Unification SSOT `IBR2` & Sécurité `.htaccess`
- Remplacement des 4 `replays/*.replay.json` et du doublon `replays/campaign.reference.ibr2` par 4 fichiers canoniques `replays/{campaign,sector1,sector2,sector3}.ibr2` (`36,5 Ko` total), incluant `meta.mode`, `meta.expected`, `meta.humanProfile` et `meta.sectorCheckpoints` (`192 o` S2/S3 dans `campaign.ibr2`).
- `src/core/replay.js` ajoute `createIbr2Player(decoded)` piloté par `applyCanonicalReplayFrame` (parité stricte avec `replayRecorder.js`) et étend `validateHumanReplay` au format `IBR2`.
- `src/app/replayController.js` restreint `SAFE_REPLAY_PATH` à `\.ibr2$`, charge en `ArrayBuffer` + `decompressReplayBinary`, et hydrate immédiatement `meta.sectorCheckpoints` au chargement (seek S2/S3 en `0` tick simulé).
- **`.htaccess` fail-closed** : retrait de `ibr2` du `<FilesMatch>` global, remplacé par une règle `RewriteRule` autorisant **exclusivement** `^replays/[a-z0-9_-]+\.ibr2$` (`AddType application/octet-stream .ibr2`, `Cache-Control: max-age=3600`, `no-gzip dont-vary` pour éviter toute double compression) et renvoyant **`403 Forbidden`** sur tout autre `*.ibr2` (`api/`, `iron-bastion-data/`, racine, sous-dossiers).
- `scripts/build_prod.mjs` copie uniquement `replays/*.ibr2` (exclusion de `*.trace.bin` et de la pré-compression `.br`/`.gz` redondante).

### 2.2 Lot B — Traces Décisionnelles Binaires `IBT1` (`replays/*.trace.bin`)
- En-tête `24 o` (`'IBT1'`, version `1`, `seed`, `totalTicks`, `entryCount`, `crc32`), table de chaînes internées pour les libellés cibles (`target`), puis colonnes SoA (`deltaTick` `Uint32`, `branch` `Uint8`, `targetIdx` `Uint16`, `hp`/`aimX10`/`aimY10` `Int16`, `reasons` `Uint8`), gzippées sur disque (`19,3 Ko` au total pour les 4 runs).
- `deriveTraceUrl('replays/foo.ibr2') → 'replays/foo.trace.bin'` (`isSafeTracePath` strict `\.trace\.bin$`).

### 2.3 Lot C — Datasets Docs Binaires (`ST4T` v1 & `IBBH` v1)
- **`ST4T` v1** (`docs/.vitepress/theme/utils/st4dTelemetryCodec.js`) : en-tête `16 o` (`'ST4T'`, v1, `headerJsonLen`, `crc32`), métadonnées JSON + événements, longueurs de frames `Uint16`, puis **4 plans d'octets transposés** d'`Int32` (`Math.round(v * 100)`, précision exacte `0.01` identique bit-à-bit à `r2()`), gzippés (`406,7 Ko`).
- **`IBBH` v1** (`docs/.vitepress/theme/utils/benchmarksHistoryCodec.js`) : en-tête `12 o` (`'IBBH'`, v1, `crc32`) + JSON minifié gzippé (`140,9 Ko`), chargé paresseusement dans `onMounted` par `PerfBenchmarkDashboard.vue` (retire `~1,43 Mo` du bundle JS statique VitePress).
- `scripts/sanitize_docs.mjs` convertit automatiquement tout export temporaire `benchmarks-history.json` en `docs/public/data/benchmarks-history.bin` après anonymisation des IP privées LAN, et audite le contenu binaire décodé à chaque `task doc:privacy`.
- `docs/data/st4d.constants.json` (`78,2 Ko`, `11,3 Ko` gzip) est conservé en JSON lisible car il sert de contrat CI diffable (`git diff --exit-code` + `tests/docDrift.test.mjs`) et alimente les tableaux SSG.

---

## 3. Benchmarks & Analyses Empiriques A/B (Avant `main @ v0.6.0` vs Après)

### 3.1 Tailles & Bundles

| Métrique | Sens | Avant (`main`) | Après (Binaire) | Delta | Verdict |
| :--- | :---: | :--- | :--- | :--- | :--- |
| Boot Attract `campaign` (payload brut / gzip) | `↓` | `143,9 Ko` / `41,4 Ko` | **`17,9 Ko`** `.ibr2` | **`-87,6 %` brut / `-56,8 %` wire** | **Progression (+)** |
| Total `dist/replays/` (4 étalons) | `↓` | `260,1 Ko` (+ `.br`/`.gz`) | **`36,5 Ko`** (0 double-gzip) | **`-86,0 %`** | **Progression (+)** |
| Sidecars trace IA (`replays/*.trace.*`) | `↓` | `186,8 Ko` JSON | **`19,3 Ko`** `.trace.bin` (`IBT1`) | **`-89,7 %`** | **Progression (+)** |
| `st4d.telemetry` (Labo 3D Docs) | `↓` | `2 113,6 Ko` JSON | **`406,7 Ko`** `.bin` (`ST4T`) | **`-80,8 %`** | **Progression (+)** |
| `benchmarks-history` (Docs) | `↓` | `2 282,9 Ko` JSON | **`140,9 Ko`** `.bin` (`IBBH`) | **`-93,8 %`** | **Progression (+)** |
| Chunk JS `benchmarks-mobiles` VitePress | `↓` | `~1 430 Ko` (JSON inliné) | **`23,9 Ko`** (lazy-fetch `.bin`) | **`-98,3 %`** | **Progression (+)** |
| Total datasets migrés (repo) | `↓` | `4 861,0 Ko` (incl. `reference`) | **`616,5 Ko`** | **`-87,3 %`** | **Progression (+)** |

### 3.2 Analyse CPU Décodage (Apples-to-Apples : Brut vs `gunzip+decode` Sync vs Web `DecompressionStream`)

Une comparaison naïve `JSON.parse(chaîne déjà décompressée)` vs `DecompressionStream('gzip') + decode` masque le coût HTTP `gunzip` du JSON. Mesurée à périmètre égal (médianes Node sur 10–30 itérations, hors boucle 60/120 Hz) :

| Artefact | Métrique | Sens | Avant (JSON) | Après (Binaire) | Delta | Verdict |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- |
| **`campaign` (`IBR2`)** | Décodage brut (sans gzip) | `↓` | `0,90 ms` | **`0,56 ms`** | **`-37,8 %`** | **Progression (+)** |
| | `gunzip + decode` (sync, iso) | `↓` | `1,02 ms` | **`0,57 ms`** | **`-44,1 %`** | **Progression (+)** |
| | `DecompressionStream` (async, 1× boot) | `↓` | `1,02 ms` | `1,26 ms` | `+0,24 ms` | **Régression (-)** *(overhead stream JS one-shot)* |
| **`campaign.trace` (`IBT1`)** | `DecompressionStream` (async, lazy F5) | `↓` | `1,25 ms` | **`1,14 ms`** | **`-8,8 %`** | **Progression (+)** |
| **`st4d.telemetry` (`ST4T`)** | Décodage brut (sans gzip) | `↓` | `10,67 ms` | **`8,14 ms`** | **`-23,7 %`** | **Progression (+)** |
| | `gunzip + decode` (sync, iso) | `↓` | `14,18 ms` | **`9,52 ms`** | **`-32,9 %`** | **Progression (+)** |
| | `DecompressionStream` (async, 1× Labo) | `↓` | `14,18 ms` | `21,03 ms` | `+6,85 ms` | **Régression (-)** *(mis en cache RAM)* |
| **`benchmarks-history` (`IBBH`)** | `gunzip + decode` (sync, iso) | `↓` | `8,06 ms` | **`7,67 ms`** | **`-4,8 %`** | **Progression (+)** |
| | `DecompressionStream` (async, lazy) | `↓` | `8,06 ms` | `9,76 ms` | `+1,70 ms` | **Régression (-)** *(non-bloquant, `-1,4 Mo` JS)* |

**Conclusion perf** : les décodeurs binaires purs sont **24 % à 44 % plus rapides** que `JSON.parse` à iso-compression ; le léger surcoût async (`+0,24` à `+6,85 ms`) provient exclusivement du pipeline Web Streams, exécuté **une seule fois au chargement** (`0,00 ms/frame` en gameplay 60/120 Hz) et largement amorti par les économies réseau (`-57 %` à `-98 %`).

### 3.3 Validation Terrain (Desktop Vulkan + Redmi Note 13 Pro+ 5G Brave 120 Hz + Docker Apache)

- **Parité déterministe WebGL2 (`task replay:verify`)** : `4/4` PASS (`campaign.ibr2` `92 900`, `sector1.ibr2` `25 200`, `sector2.ibr2` `32 980`, `sector3.ibr2` `34 720`, `0` diff, `0` erreur console).
- **Redmi Note 13 Pro+ 5G (`com.brave.browser` 120 Hz)** :
  - Attract Mode charge `replays/campaign.ibr2` (`0` requête `.replay.json`, `0` erreur).
  - Seek froid vers Secteur 3 (`t=8314`) via checkpoint `192 o` embarqué : **`39,7 ms` (`0` tick simulé)** vs re-simulation complète de `8 314` ticks auparavant.
  - Overlay `F5` charge `replays/campaign.trace.bin` en direct (`IBT1` vérifié sur Secteur 3 Guiana Amazon).
- **Docker Apache PHP 8.3 (`task test:e2e:telemetry:prod`)** : `GET /replays/campaign.ibr2 = 200` (`application/octet-stream`, magic gzip `0x1f 0x8b`), `GET /api/replays/test.ibr2`, `/api/test.ibr2`, `/iron-bastion-data/replays/test.ibr2`, `/replays/sub/evil.ibr2`, `/test.ibr2` = **`403 Forbidden`**.
- **Docs VitePress (`task test:e2e:docs`)** : `29/29` routes dev + `29/29` preview, `0` issue (`st4d.telemetry.bin` + `benchmarks-history.bin` chargés avec `0` requête `.json` legacy).

---

## 4. Compatibilité Zero-Touch RPi4 (Aucune Intervention Pré-MEP Requise)

Le poller CD RPi4 existant sonde encore l'ancienne URL `campaign.replay.json` en attendant `HTTP 200` (sans parser le corps). Pour **éviter toute intervention manuelle sur le RPi4** avant merge/MEP tout en gardant `0` fichier `.replay.json` dans le dépôt et `dist/`, `.htaccess` réécrit en interne `^replays/campaign\.replay\.json$` vers `replays/campaign.ibr2` (`[L,E=no-gzip:1,E=no-brotli:1]`) :
- Si `replays/campaign.ibr2` est présent et autorisé par l'allowlist `.htaccess` → `HTTP 200` (le vieux poller RPi4 valide automatiquement la MEP **et** prouve que `campaign.ibr2` est servi !).
- Si `replays/campaign.ibr2` est absent ou bloqué `403` par LiteSpeed → `404`/`403` → rollback atomique immédiat.
- Dès que le RPi4 sera ponctuellement mis à jour avec `scripts/rpi4_deploy_poller.py`, il sondera en plus directement `replays/campaign.ibr2 = 200`, `api/forbidden.ibr2 = 403`, `docs/data/st4d.telemetry.bin = 200` et `docs/data/benchmarks-history.bin = 200`.
