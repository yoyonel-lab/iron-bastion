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

Dans un second terminal, lancez la campagne automatisée (**5 Presets × Stages auto-découverts × 5 s**) :

```sh
task perf:matrix
```

Le workflow exécute automatiquement :

1. Ouverture de Brave en mode paysage et appui `#btn-play` (plein écran + déblocage WebAudio).
2. Activation du mode God et enchaînement des presets `MOBILE` → `ULTRA`.
3. Collecte FPS, `1 % Low`, CPU (`Sim/Prep/Sub`), draw calls, latence audio, traces Chrome `.trace.json.gz` et sondes thermiques.
4. Archivage dans `benchmarks/runs/<runId>/`, indexation SQLite (`benchmarks/benchmarks.sqlite`), export vers `benchmarks-history.json` et anonymisation des identifiants réseau.
5. Nettoyage de l'onglet de test et restauration du téléphone (`rotation`, `localStorage`, `adb forward`).

## Étape 4 : Consulter les résultats

Affichez le résumé SQLite en terminal ou ouvrez le tableau de bord interactif dans VitePress :

```sh
task perf:db:status
task doc
```

Ouvrez ensuite la page [Benchmarks Mobiles & Historique](../reference/benchmarks-mobiles.md).
