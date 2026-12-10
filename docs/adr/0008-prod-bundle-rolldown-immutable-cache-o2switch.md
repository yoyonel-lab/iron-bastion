# ADR-0008 · Bundle Production Rolldown, Cache Immutable & Pré-Compression `.br`/`.gz` (o2switch)

- **Statut** : Accepté
- **Portée** : `scripts/build_prod.mjs`, `scripts/lib/build_prod_helpers.mjs`, `.htaccess`, `scripts/deploy_o2switch.sh`, `scripts/rpi4_deploy_poller.py`, `.github/workflows/ci.yml`, `scripts/serve.sh`, `Taskfile.yml`

## 1. Contexte empirique

Jusqu'à cette décision, Iron Bastion déployait directement les sources ESM brutes sur o2switch (`o2switch-PowerBoost-v3`) :

- `131` fichiers `src/**/*.js` (`2 147.6 KB` raw) + `vendor/three/build/three.module.js` non minifié et non tree-shaké (`1 283.9 KB` raw), entraînant `123` requêtes HTTP JS au démarrage et un waterfall ESM résiduel (~80 modules non préchargés).
- `.htaccess` appliquait `Cache-Control: public, max-age=60, must-revalidate` sur `.js`/`.css`, provoquant ~120 requêtes conditionnelles `304` après 60 s faute de noms de fichiers hashés.
- En production live, `assets/gi/sectors.gi.bin` (`372.5 KB` local) et le replay embarqué (historiquement JSON `126.0 KB`, migré en `replays/campaign.ibr2` `17.9 KB` binaire gzippé) étaient servis **sans compression** (`content-encoding` absent) et sans `Cache-Control`.
- Les fichiers de debug `replays/*.trace.bin` (historiquement `*.trace.json` `177 KB`) étaient synchronisés inutilement en production.

## 2. Options évaluées

1. **Rester en ESM brut + compression `.htaccess` seule** : réduit `.bin`/`.json` (~307 KB gagnés), mais conserve le waterfall ~120 requêtes JS, Three.js complet non tree-shaké et les revalidations `304` toutes les 60 s.
2. **Bundling + Tree-shaking + Minification + Obfuscation lourde (`javascript-obfuscator`)** : **rejeté** pour un jeu WebGL temps réel 60–120 FPS. Le control-flow flattening et l'encodage de chaînes cassent les optimisations JIT V8 (TurboFan inlining, hidden classes, IC monomorphes) dans les boucles chaudes (`physics`, `OBB`, `WebAudio`), dégradent le framerate/GC, gonflent le payload (+50 % à +250 %) et n'offrent qu'une protection illusoire côté client.
3. **Dev ESM natif zéro-build + Build production `dist/` via Rolldown (`node_modules` déjà présent) + `.br`/`.gz` statiques + cache `immutable`** _(retenu)_ : zéro dépendance npm ajoutée, zéro impact sur `task play` en dev, gains réseau et parse V8 maximaux, zéro pénalité FPS.

## 3. Décision

- **Pipeline `task build:prod`** (`scripts/build_prod.mjs`) :
  - Bundle multi-entry Rolldown (`src/main.js` + module inline extrait de `bgm.html`) avec tree-shaking, minification ES, split `vendor-three-[hash].js` + chunk lazy `SoundEngine-[hash].js` (chargé dynamiquement post-TTI ou au 1er geste, hors `modulepreload` critique) et conservation des `17` chunks dynamiques lazy (`SoundEngine`, `debugApi`, `replayCloud`, `replayHistoryModal`, `replayRecorder`, `replaySession`, `sessionTelemetry`, `shipPreview`, `shadowDebugger`, `giInspector`, `replayBar`, `st4dDebugOverlay`, `vramAudit`, etc. ; budget `main ≤ 900 KB` ; BGM externalisées en Standard MIDI `assets/bgm/*.mid{,.br,.gz}` via [ADR-0017](./0017-standard-midi-bgm-assets-and-smf-parser.md)).
  - Concaténation + minification CSS (`tokens.css` + `components.css` + `main.css` → `assets/app-[hash].css`).
  - Réécriture de `dist/index.html` et `dist/bgm.html` (suppression `importmap` et preloads dev, injection `modulepreload` ciblés, préservation des prefetch `__GI_PREBAKED_PROMISE__` et `__CAMPAIGN_REPLAY_PROMISE__`).
  - Copie des assets runtime uniquement (`assets/gi/**`, `replays/*.ibr2`, `api/**`, `.htaccess`) — exclusion de `replays/*.trace.bin` — plus bundling Rolldown de `api/assets/dashboard.js` et inlining de `vendor/webawesome/styles/webawesome.css` (voir [ADR-0010](./0010-telemetry-server-security-and-sqlite-architecture.md)).
  - Pré-compression statique Brotli q11 (`.br`) et Gzip 9 (`.gz`) sur tous les fichiers compressibles `>= 1 KB` (incluant `api/assets/dashboard.{js,css}`), plus génération de `dist/manifest.json`.
- **`.htaccess` o2switch** : négociation statique `.br` puis `.gz` (`RewriteCond %{REQUEST_FILENAME}.br -f` et `%{REQUEST_FILENAME}.gz -f` **sans antislash** — requis par LiteSpeed `o2switch-PowerBoost-v3`, vérifié en CI via `tests/build_prod.test.mjs` et `task test:e2e:telemetry:prod` ; `AddEncoding` + `ForceType` + `Header merge Vary "Accept-Encoding"`), plus fallback dédié `o2switch-PowerBoost-v3` (le frontal edge strippe `Accept-Encoding` avant Apache/LiteSpeed : sur `HTTPS=on` + `Accept-Encoding` vide + requête navigateur `Sec-Fetch-Dest`/`Mozilla/`, sert directement le `.br` q11 pour `js|mjs|css|bin|svg|mid`, hors `.html`/`.json`), filet `mod_deflate`, `Cache-Control: public, max-age=31536000, immutable` sur les bundles hashés (`-[A-Za-z0-9_-]{8}.(js|css)`), `no-cache` sur `.html` et `no-store` sur `version.json`/`manifest.json`.
- **CI/CD** : GitHub Actions publie l'artifact `game-dist` (`include-hidden-files: true`), consommé sans Node.js par `scripts/rpi4_deploy_poller.py` ; `scripts/deploy_o2switch.sh` synchronise `dist/` et vérifie les URLs hashées issues de `manifest.json`.

## 4. Conséquences mesurées (Chrome Headless Vulkan live + `task build:prod`)

| Métrique                                       | Direction opt. |    Avant (Dev ESM natif)     |                   Après (Prod `dist/`)                   |              Gain               |     Verdict     |
| :--------------------------------------------- | :------------: | :--------------------------: | :------------------------------------------------------: | :-----------------------------: | :-------------: |
| **`moduleEvalStartMs` (localhost)**            |      `↓`       |         `1 023.8 ms`         |                      **`179.1 ms`**                      |           **-82.5 %**           | Progression (+) |
| **`firstFrameReadyMs` (localhost)**            |      `↓`       |         `1 896.3 ms`         |                      **`888.6 ms`**                      |           **-53.1 %**           | Progression (+) |
| **Requêtes HTTP boot (total / JS / CSS)**      |      `↓`       |       `131 / 123 / 3`        |                     **`9 / 3 / 1`**                      | **-93.1 % / -97.6 % / -66.7 %** | Progression (+) |
| **Payload brut transféré boot (localhost)**    |      `↓`       |         `3 712.8 KB`         |                     **`2 056.9 KB`**                     |           **-44.6 %**           | Progression (+) |
| **Site complet pré-compressé `.br` (`dist/`)** |      `↓`       | ~`1 135 KB` (boot seul live) | **`613.7 KB`** (`22` fichiers incl. lazy + GI + replays) |        **-46 % à -53 %**        | Progression (+) |
| **Temps `task build:prod`**                    |      `↓`       |            `0 ms`            |                       **`3.5 s`**                        |      `+3.5 s` en build/CI       |   Neutre (=)    |

## 5. Invariants verrouillés en CI

- Tests unitaires `tests/build_prod.test.mjs` (helpers + build E2E `dist/`, `.br`/`.gz`, absence `*.trace.bin` et `importmap`) et `tests/replay.test.mjs` (contrat de déploiement `dist/`).
- `task play` / `task serve` restent 100 % ESM natif sans étape de build ; `task serve:prod` permet de vérifier `dist/` localement avant déploiement.
