# Sources brutes nuages 360° (build-time uniquement)

Ce dossier contient les **6 photos cumulus sources brutes** (`cloud_raw_01.jpg .. cloud_raw_06.jpg`, `2.5 Mo`) utilisées pour pré-calculer les deux atlas WebP runtime :

- `assets/clouds/sky-clouds-pano.webp` (`2048×512`, `BALANCED` / `HIGH` / `ULTRA`)
- `assets/clouds/sky-clouds-pano-lite.webp` (`1024×256`, `MOBILE` / `PERFORMANCE`)

**Statut déploiement** : dossier volontairement séparé de `assets/` — jamais copié dans `dist/` par `scripts/build_prod.mjs`.

**Régénération *from scratch*** (prérequis : Python 3 + Pillow + `cwebp`) :

```sh
task clouds:build
```

Documentation : `docs/explanation/ciel-et-nuages-panoramiques-2-5d.md` · `docs/adr/0016-ciel-nuages-panoramiques-2-5d.md`.
