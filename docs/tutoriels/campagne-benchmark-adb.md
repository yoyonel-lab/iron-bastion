# Tutoriel : Lancer une campagne benchmark ADB

Ce tutoriel explique pas à pas comment exécuter une campagne complète sur smartphone Android (**Redmi Note 13 Pro+ 5G** ou équivalent) et mettre à jour le tableau de bord VitePress.

## Prérequis

- Smartphone Android appairé en **Débogage sans fil ADB** ou relié en USB (`adb devices`).
- Navigateur cible **Brave** (`com.brave.browser` par défaut, ou `ANDROID_BROWSER=...`).
- Dépendances et skill `android-game-profiler` disponibles sur le poste.

## Étape 1 : Servir le jeu sur le réseau local

Dans un premier terminal, démarrez le serveur LAN et affichez l'endpoint HTTP local :

```sh
task serve:lan
```

*(Pour afficher uniquement le QR-Code d'ouverture manuelle sur smartphone : `task qr`.)*

## Étape 2 : Préparer l'appareil Android

1. Vérifiez que le smartphone est actif et **déverrouillé** (`mWakefulness=Awake`, écran sans verrouillage).
2. Connectez ADB sans fil ou USB (`ADB wireless` sur le port affiché dans *Options pour les développeurs*).

## Étape 3 : Exécuter la matrice et archiver les résultats

Dans un second terminal, lancez la campagne automatisée (**5 Presets × 6 cuts replay 100 % humains de `10 s`** issus de `replays/sector{1,2,3}.ibr2`, définis dans `BENCHMARK_REPLAY_CUTS` de [src/app/debugApi.js](../../src/app/debugApi.js)) :

```sh
task perf:matrix
```

### Cibler un appareil spécifique (multi-devices ADB, Smart TV / Google TV)

Lorsque plusieurs appareils Android sont connectés en parallèle (ex. smartphone + Smart TV Android) ou pour restreindre les presets/navigateurs sans modifier le scénario par défaut, passez les options du profiler après `--` (`CLI_ARGS` relayé à `adb_profile_run.mjs`) :

```sh
# Cibler un appareil et un navigateur précis (ex. Smart TV / Google TV)
task perf:matrix MATRIX_OUT=/tmp/iron-bastion-tv-latest -- \
  --serial <IP_APPAREIL>:<PORT_ADB> \
  --browser com.android.chrome \
  --presets MOBILE,PERFORMANCE
```

Options utiles relayées via `--` :

- `--serial <SERIAL>` : sélectionne l'appareil cible parmi `adb devices` (auto-détecté si un seul appareil prêt).
- `--browser <PKG>` : paquet Chromium cible (`com.brave.browser` par défaut, `com.android.chrome`, `com.brave.browser_nightly`, etc.) exposant le socket `@chrome_devtools_remote`.
- `--presets <CSV|all>` : sous-ensemble de presets (recommandé sur Smart TV à faible RAM, ex. `MOBILE,PERFORMANCE`).
- `--no-rotate` : conserve l'orientation native (appliqué automatiquement sur écrans nativement paysage `width > height` comme les TV).

> **Compatibilité & rétrocompatibilité** : sans arguments après `--`, `task perf:matrix` reste strictement identique au comportement historique (1 appareil auto-détecté, `com.brave.browser`, tous presets). Sur Android TV / Google TV sans navigateur préinstallé, vérifiez l'ABI système (`adb -s <SERIAL> shell getprop ro.product.cpu.abi`, souvent `armeabi-v7a` 32-bit) avant de sideloader un APK Chromium/Brave.

Le workflow exécute automatiquement :

1. Ouverture de Brave en mode paysage et appui `#btn-play` (plein écran + déblocage WebAudio).
2. Enchaînement des presets `MOBILE` → `ULTRA` sur les **6 cuts d'action réelle (`godMode: false`, 0 mort certifiée)** : pilotage actif, barrel rolls, G-Rings, kills ennemis, explosions avec arrachement de pièces, débris, sillages d'eau et combats Boss Tiers 1–3 (`playReplayCut`, avance rapide silencieuse au tick de début et boucle propre en fin de cut).
3. Collecte FPS, `1 % Low`, CPU (`Sim/Prep/Sub`), draw calls, latence audio, traces Chrome `.trace.json.gz` et sondes thermiques.
4. Archivage dans `benchmarks/runs/<runId>/`, indexation SQLite (`benchmarks/benchmarks.sqlite`), export binaire vers `docs/public/data/benchmarks-history.bin` (`IBBH` gzippé) et anonymisation des identifiants réseau.
5. Nettoyage de l'onglet de test et restauration du téléphone (`rotation`, `localStorage`, `adb forward`).

## Étape 4 : Consulter les résultats

Affichez le résumé SQLite en terminal ou ouvrez le tableau de bord interactif dans VitePress :

```sh
task perf:db:status
task doc
```

Ouvrez ensuite la page [Benchmarks Mobiles & Historique](../reference/benchmarks-mobiles.md).
