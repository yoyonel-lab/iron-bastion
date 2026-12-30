# Direction Artistique & Audio

> **Socle technique (`Implémenté v0.53.1`)** : AgX + FXAA 3.11 / Specular AA, ciel panoramique 2.5D 360° (`sky-dome-360-v3`, [ADR-0016](../adr/0016-ciel-nuages-panoramiques-2-5d.md)), pyrotechnie corps noir (`pyro-unified-v1`, [ADR-0014](../adr/0014-pyrotechnie-volumetrique-pbr-lots-1-a-3.md)), GI pré-bakée `IBGI v2`, Baked AO R8 (`ADR-0019`), et audio hybride MIDI/SoundFont (`IBSF v1`, [ADR-0017](../adr/0017-standard-midi-bgm-assets-and-smf-parser.md)).

---

## 1. Identité Visuelle des `3` Biomes Implémentés (`Implémenté v0.53.1`)

| Biome           | Atmosphère & Ciel 2.5D                           | Matériaux & Signature visuelle                                                 | Lisibilité combat                                   |
| :-------------- | :----------------------------------------------- | :----------------------------------------------------------------------------- | :-------------------------------------------------- |
| **S1 — Ocean**  | Ciel clair marin, cumulus lumineux, soleil franc | Océan GGX + houle Gerstner 4 ondes, plateformes `oilrig_s1`, pitons rocheux.   | Contraste maximal chasseurs sombres / ciel bleu.    |
| **S2 — Canyon** | Horizon chaud ambré, voiles secs                 | Grès rouge photogrammétrie `rock_s2`, arches, ponts `bridge_s2`.               | Séparation chaude décor / tirs cyan-blanc-or.       |
| **S3 — Amazon** | Brume humide tropicale, verrière stratifiée      | Écorce `bark_s3`, mousses `mossrock_s3`, cascade `14 m`, lucioles & aras 2.5D. | Projectiles brillants détachés de la canopée verte. |

|        S1 — Ciel Panoramique 2.5D (`v0.53.1`)         |         S2 — Ciel Panoramique 2.5D (`v0.53.1`)         |         S3 — Ciel Panoramique 2.5D (`v0.53.1`)         |
| :---------------------------------------------------: | :----------------------------------------------------: | :----------------------------------------------------: |
| ![S1 Ciel 2.5D](/images/clouds/s1-after-pano25d.webp) | ![S2 Ciel 2.5D](/images/clouds/s2-canyon-pano25d.webp) | ![S3 Ciel 2.5D](/images/clouds/s3-amazon-pano25d.webp) |

---

## 2. Direction Artistique S4 — Île de la Réunion (`Cible v1.0.0`)

**Principe d'efficacité** : construire une **progression chromatique spectaculaire en 5 palettes** tout en réutilisant le pipeline shader existant (eau Gerstner, ciel 2.5D, nuages/brume, pyrotechnie corps noir, GI pré-bakée chaude).

|           Acte            | Palette dominante (Sol / Air / Accent)                        | Éclairage / GI                                    | Briques moteur réutilisées (`v0.53.1`)                    |
| :-----------------------: | :------------------------------------------------------------ | :------------------------------------------------ | :-------------------------------------------------------- |
|   **I — Océan Indien**    | Bleu indigo profond / horizon turquoise / écume blanche       | Soleil rasant chaud, reflets GGX francs.          | Eau Gerstner 4 ondes + `sky-dome-360-v3`.                 |
|  **II — Plage Basalte**   | Sable noir humide / lagon émeraude / corail & rouleaux        | Soleil zénithal franc, spéculaire sable mouillé.  | Stencil eau + bande mouillée + `Rooster-Tail`.            |
| **III — Forêt des Hauts** | Vert émeraude profond / brume bleutée / basalte humide        | Rayons filtrés canopée, GI fraîche ombragée.      | Impostors 2.5D `parallaxCurtains.js` + feuillage S3.      |
|   **IV — Tube de Lave**   | Basalte charbon / magma orange-or / incandescence blanche     | **GI chaude pré-bakée**, zéro horde `PointLight`. | Émissif corps noir `pyro-unified-v1` + fumées curl-noise. |
|  **V — Caldeira (Boss)**  | Anthracite volcanique / lave cramoisie / arcs thermiques cyan | Contraste extrême boss découpé sur cœur ardent.   | Arène circulaire + `uBlastWave` + reflets coque pyro.     |

---

## 3. Livrées PBR & Migration IP Visuelle

Source : [arwingLiveries.js](../../src/core/arwingLiveries.js).

- **Contenu actuel (`Implémenté v0.53.1`)** : **`6` presets de livrées** (`CORNERIA`, `STAR_WOLF`, `STEALTH`, `VALKYRIE`, `CRIMSON_ACE`, `EMERALD_VIPER`) + mode `CUSTOM`, et **`3` finitions PBR** (`MATTE`, `SATIN`, `METALLIC`).
- **Exigence `Cible v1.0.0`** :
  - Renommer les presets liés à l'univers tiers vers la charte originale retenue (`CORNERIA` → `ALIZE` / `Pétrel-7`, `STAR_WOLF` → `BLACK_SQUALL`, voir [Index GDD](./index.md)).
  - Lier chaque livrée et finition au système de **progression / unlocks** décrit dans [Équilibrage & Progression](./equilibrage-et-progression.md).

![Livrée PBR Live dans Blender Studio](/images/blender-studio/phase15-arwing-livery-live.webp)

---

## 4. Règles HUD, Diégétique & Mode Photo (`Implémenté v0.53.1`)

- **HUD « Deep Flight » (`ADR-0003`)** : transparence adaptative mobile (`MINIMAL` / `GLASS` / `SOLID`), zéro layout churn DOM (`domFast.js`), mode `Clean HUD [H]` pour la lisibilité replay/capture.
- **Information diégétique prioritaire** : l'état structurel du vaisseau (ailes manquantes, dérive, fumée moteur, chauffe tuyère `uBoostHeat`) et l'imminence des attaques boss (charge rayon, anneaux de télégraphe) doivent être compréhensibles **sans lire un seul texte**.
- **Accessibilité & Safe-Zones** : support `Reduce Motion`, `UI Scale`, `forced-colors` et safe-zones `16:9` / `20:9` validées par l'outillage UI Studio Blender.

---

## 5. Direction Musicale & Audio Procédural

### Partitions Standard MIDI Actuelles (`Implémenté v0.53.1`, [ADR-0017](../adr/0017-standard-midi-bgm-assets-and-smf-parser.md))

Banque orchestrale **`FluidR3_GM` `IBSF v1`** (`354.7 KB` brut / `231 KB` Brotli), synthétisée via `Int32Array` basse latence (`-31.4 %` CPU WebAudio vs synthé pur sur mobile).

| Fichier      |   Tempo   | Pistes | Usage                      | Statut                 |
| :----------- | :-------: | :----: | :------------------------- | :--------------------- |
| `level1.mid` | `162 BPM` |  `9`   | Couloir S1 — Ocean Bastion | `Implémenté (v0.53.1)` |
| `boss1.mid`  | `160 BPM` |  `7`   | Boss S1 — `iron_bastion`   | `Implémenté (v0.53.1)` |
| `level2.mid` | `128 BPM` |  `8`   | Couloir S2 — Red Canyon    | `Implémenté (v0.53.1)` |
| `boss2.mid`  | `88 BPM`  |  `7`   | Boss S2 — `canyon_goliath` | `Implémenté (v0.53.1)` |
| `level3.mid` | `116 BPM` |  `7`   | Couloir S3 — Guiana Amazon | `Implémenté (v0.53.1)` |
| `boss3.mid`  | `152 BPM` |  `7`   | Boss S3 — `mecha_boa`      | `Implémenté (v0.53.1)` |

### Pistes Cibles S4 — Île de la Réunion (`Cible v1.0.0`)

| Fichier cible    | Direction musicale proposée                                                               | Pacing / Transition                                                                       |
| :--------------- | :---------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| **`level4.mid`** | Fusion percussions **maloya** / pulsations organiques + synthé héroïque spatial épique.   | Modulation de densité / tempo au fil des Actes I→IV (océan aérien → tension tunnel lave). |
| **`boss4.mid`**  | Climax orchestral + chœurs / cuivres / percussions tribales vulcaniennes haute intensité. | Rupture dramatique au passage P2→P3 (résurrection Pyro-Phénix).                           |
