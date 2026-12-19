# ADR-0020 : Pré-baking Binaire Boot `IBUV` v1 (UV2 AO) & `IBTX` v1 (Textures Procédurales Lossless)

- **Statut** : Accepté _(livré PR #138/#140 `v0.28.1` + PR #141 `v0.28.2`)_
- **Date** : 2026-12-17
- **Portée** : `aoUv2Binary.js`, `aoAtlasUnwrapper.js`, `aoAtlasLayout.js`, `aoBaker.js`, `proceduralTextureSpecs.js`, `proceduralTexturePrebake.js`, `textures.js`, `aoTextures.js`, `GraphicEngine.js`, `bootPrefetch.js`, `gpuBudgets.js`, `bake_ao_atlases.mjs`, `bake_procedural_textures.mjs`, `check_boot_budgets.mjs`, `.htaccess`, `ci.yml`, `Taskfile.yml`, `assets/ao/uv2.bin`, `assets/textures/proc/*.ibtx`

## 1. Contexte

Après le déploiement complet du Baked AO R8 sur les 28 entités S1/S2/S3 ([ADR-0019](./0019-baked-ao-r8-shared-atlas-binding.md)) et l'enrichissement des matériaux PBR procéduraux, deux goulots CPU bloquaient le chemin critique du boot :

1. **Unwrap UV2 runtime (`worldMs`)** : le dépliage déterministe MaxRects + OBB 2D des 28 entités coûtait **`872.4 ms`** Cold (`886.9 ms` Warm) sur Desktop Vulkan, repoussant le `TTI` Cold à **`2 129.3 ms`** (`> 1 200 ms`).
2. **Génération procédurale CPU (`gfxMs`)** : `buildTextures()` exécutait Worley/FBM/Sobel sur le thread principal (`460.3 ms` Cold Desktop Vulkan `> 370 ms`, `1 163.4 ms` Cold Redmi Note 13 Pro+ 5G Brave 120 Hz avec `14` requêtes si servi fichier par fichier).

## 2. Décision

Déporter hors-ligne les deux calculs déterministes dans deux formats binaires compacts préchargés dès le `<head>` par [bootPrefetch.js](../../src/app/bootPrefetch.js), avec repli runtime déterministe et verrous CI stricts.

![Anatomie binaire IBUV v1 et IBTX v1, course prefetch head et gains Cold Boot A/B](/images/boot/adr0020-ibuv-ibtx-architecture.svg)

### 2.1 Contrat `IBUV` v1 (`assets/ao/uv2.bin`) — PR #138 / #140

- **Décodeur sans dépendance** ([aoUv2Binary.js](../../src/graphics/aoUv2Binary.js)) : en-tête `12` octets + `28` entrées alignées sur `4` octets exposant des vues `Float32Array` zéro-copie de `aAoUv` (`507.0 KB` brut / `145.8 KB` Brotli-11, décodage `0.52 ms`, parité `0 ULP`).
- **Résilience** : `loadPrecomputedAoUv2()` fait la course avec `timeoutMs = 1200` et retombe sans bloquer sur le chemin 1B (`hintPpm` + MaxRects bit-exact), tout en installant la map décodée pour S2/S3 si le fetch termine plus tard.

### 2.2 Contrat `IBTX` v1 (`assets/textures/proc/w{1,2}-{256,128}.ibtx`) — PR #141

- **Pack single-request** ([proceduralTextureSpecs.js](../../src/graphics/proceduralTextureSpecs.js)) : en-tête `8` octets + payloads WebP `100 % lossless -exact -z 9` (`14` textures Wave 1 boot critique, `8` Wave 2 S3), générés par `task tex:bake` avec `manifest.json` SHA-256 :
  - `w1-256.ibtx` : **`473.9 KB`** · `w1-128.ibtx` : **`186.3 KB`** · `w2-256.ibtx` : **`548.1 KB`** · `w2-128.ibtx` : **`192.0 KB`**.
- **SSOT taille & décodage asynchrone** : `resolvePrefetchProcTexSize()` délègue à `resolveProceduralTextureSize()` ([gpuBudgets.js](../../src/core/gpuBudgets.js)) ; décodage hors thread via `createImageBitmap` (`premultiplyAlpha: 'none'`, `colorSpaceConversion: 'none'`), extraction `heightMap` R8 depuis `ormh.a`.
- **Borne `timeoutMs = 200` + Fallback Option C `0-GC`** : au-delà de `200 ms`, repli sans rebind shader sur le générateur optimisé (`245.55 → 97.91 ms`, `-60.1 %`). Observabilité exposée via `_meta.prebakedHitRate` et `_meta.prebakedSizeMismatch` (`console.warn` si divergence pré-WebGL2).

### 2.3 Pivot Encodage `q92 → 100 % Lossless -exact` (Preuve Tri-Parties 48 Frames)

L'essai initial en WebP lossy `-q 92` a introduit des étincelles spéculaires GGX parasites sur l'océan S1 (`oceanNormalMap` / `oceanFoamMap` quantifiés dans les hautes fréquences normales). Le passage en **`100 % WebP -lossless -exact -z 9`** (préservant intégralement les canaux RGB et alpha-data ORMH/foam) élimine totalement la dérive :

| Métrique (48 frames `campaign.ibr2`, `LEGACY v0.28.1 \| APRÈS \| DIFF ×4`) |    Sens     |          WebP `-q 92`          |            `IBTX` v1 `-lossless -exact`            |             Delta              |       Verdict       |
| :------------------------------------------------------------------------- | :---------: | :----------------------------: | :------------------------------------------------: | :----------------------------: | :-----------------: |
| **Zone spéculaire océan S1 (`MAE` / `maxChannelDiff`)**                    |     `↓`     |         `1.908` / `71`         |                 **`0.0000` / `0`**                 |    **`-100 %` (bit-exact)**    | **Progression (+)** |
| **Global 48f `MAE` / `PSNR` / `L1/frame`**                                 | `↓ / ↑ / ↓` | `0.1417` / `49.29 dB` / `129k` | **`0.0193` / `52.63 dB` / `13k`** _(HUD FPS seul)_ | **`-86.4 %` MAE / `+3.34 dB`** | **Progression (+)** |

### 2.4 En-têtes `.htaccess` & Garde-fous CI

- **`.htaccess`** : `AddType application/octet-stream .bin .ibr2 .ibtx` et `Cache-Control "public, max-age=3600, stale-while-revalidate=86400"` sur `\.(bin|ibr2|ibtx|mid|json|webp|png|woff2)(\.(br|gz))?$`.
- **Verrous CI (`qa-static` & `task boot:budget`)** :
  - `task ao:bake:check` vérifie `assets/ao/uv2.bin` (`IBUV` v1) et `assets/ao/bent.bin` (`IBBN` v1, `#177` — Bent Normals `SNorm16×2`, `254.0 KB` brut / `147.5 KB` `.br`, SHA-256, `geomHash`, `vertCounts`, `hintPpm`).
  - `task tex:bake:check` vérifie `assets/textures/proc/*.ibtx` et `manifest.json` (`sha256`, taille disque, intégrité `decodeIbtxPack`, `rawSha256` source) **sans exiger `cwebp` en CI** (`cwebp` requis en local pour `task tex:bake` uniquement).
  - `scripts/check_boot_budgets.mjs` mesure les fichiers réels sur disque dans `dist/` (`aoUv2BinBrotliMaxKB = 165`, `aoBentBinBrotliMaxKB = 165`, `procTexWave1_256MaxKB = 490`, `procTexWave1_128MaxKB = 200`, `totalBrotliMaxKB = 1380` — relevé de `1220` lors de l'ajout `IBBN` v1 `#177`, `1 323.5 KB` mesurés).

## 3. Compromis (Tradeoffs)

| Option évaluée                                                                                                 | Ce qu'on achète                                                                                                                                                                                                                                                                                         | Prix / Limite acceptée                                                                                                                                                                                                                                                                   |
| :------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Packs single-request `IBUV` v1 + `IBTX` v1 `100 % lossless -exact` + Fallback Option C `0-GC` (Retenue)** | **`worldMs` Cold `-81.6 %`** (`872.4 → 160.5 ms`), **`gfxMs` Desktop Cold `-24.5 %`** (`460.3 → 347.6 ms`), **`gfxMs` Redmi Cold `-453.1 ms`** (`1 163.4 → 710.3 ms`, `14 → 1` req), **parité visuelle bit-exacte** (`0.0000` océan, `0 ULP` UV2), `0.00 MB` VRAM en plus, `0` dépendance `cwebp` en CI | `+473.9 KB` (`w1-256.ibtx`) ou `+186.3 KB` (`w1-128.ibtx`) téléchargés au Cold boot (`~+280 KB` vs lossy `-q 92`), maintenance de 2 bakers offline (`ao:bake`, `tex:bake`), repli possible sur `Option C` si réseau lent `> 200 ms` ou mismatch TBDR pré-WebGL2 (`prebakedSizeMismatch`) |
| **B. `IBTX` v1 WebP lossy `-q 92`**                                                                            | Payload Wave 1 plus léger (`~190 KB` en `256²`)                                                                                                                                                                                                                                                         | **Rejetée** : étincelles GGX spéculaires visibles sur l'océan S1 (`maxChannelDiff = 71`, `MAE = 1.908` en zone eau) et altération des canaux données normales/ORMH                                                                                                                       |
| **C. 14 fichiers `.webp` séparés sans pack `IBTX`**                                                            | Aucun conteneur custom à maintenir                                                                                                                                                                                                                                                                      | **Rejetée** : `14` requêtes HTTP concurrentes au boot sur mobile (`gfxMs = 1 163.4 ms` sur Redmi Brave 120 Hz, contention TLS/H2 + scheduler navigateur)                                                                                                                                 |
| **D. Génération 100 % runtime (Option C seule sans pré-baking)**                                               | Zéro octet réseau supplémentaire                                                                                                                                                                                                                                                                        | **Rejetée** : laisse `97.91 ms` CPU Node (`> 250 ms` sur SoC mobile) sur le chemin critique boot et ne résout pas `worldMs` (`872 ms` d'unwrap UV2)                                                                                                                                      |

## 4. Résultats Empiriques A/B

| Métrique                                                          | Sens |  Avant (`main` / `v0.28.1`)  | Après (`IBUV` v1 + `IBTX` v1 + Opt C) |            Delta            |       Verdict       |
| :---------------------------------------------------------------- | :--: | :--------------------------: | :-----------------------------------: | :-------------------------: | :-----------------: |
| **Desktop Vulkan Cold · `worldMs`** _(PR #140)_                   | `↓`  |          `872.4 ms`          |  **`160.5 ms`** _(budget `<= 210`)_   |   **`-81.6 %` (`5.4×`)**    | **Progression (+)** |
| **Desktop Vulkan Warm · `worldMs` / `TTI`** _(PR #140)_           | `↓`  |    `886.9` / `1 558.4 ms`    |       **`146.9` / `828.4 ms`**        |  **`-83.4 %` / `-46.8 %`**  | **Progression (+)** |
| **Desktop Vulkan Cold · `gfxMs`** _(PR #141)_                     | `↓`  | `460.3 ms` _(FAIL `<= 370`)_ |   **`347.6 ms`** _(PASS `<= 370`)_    | **`-24.5 %` (`-112.7 ms`)** | **Progression (+)** |
| **Mobile ADB Cold · `gfxMs`** _(Redmi Brave 120 Hz, PR #141)_     | `↓`  |  `1 163.4 ms` _(`14` req)_   |   **`710.3 ms`** _(`1` req `IBTX`)_   | **`-453.1 ms` (`-38.9 %`)** | **Progression (+)** |
| **Node Fallback `buildTextures(256, deferS3 / all)`** _(PR #141)_ | `↓`  |    `245.55` / `508.75 ms`    |       **`97.91` / `138.22 ms`**       |  **`-60.1 %` / `-72.8 %`**  | **Progression (+)** |
| **GPU VRAM Desktop / Mobile ADB**                                 | `↓`  |     `61.98` / `24.42 MB`     |       **`61.98` / `24.42 MB`**        |        **`0.00 MB`**        |   **Neutre (=)**    |
