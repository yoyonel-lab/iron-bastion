# Architecture Performance Mobile (`TBDR`, Goulots & Solutions)

Comprendre pourquoi un rendu Three.js fluide sur desktop s'effondre à ~30 FPS sur un GPU mobile à tuiles (**ARM Mali-G610 MC4**) et comment chaque goulot a été levé.

> [!TIP]
> Les chiffres bruts par campagne et le dashboard interactif se trouvent dans [Référence : Benchmarks Mobiles](../reference/benchmarks-mobiles.md) ; la procédure de test local dans [Comment profiler en local](../how-to/profiler-en-local.md).

## 1. Décomposition du budget `16.67 ms` (`60 FPS`) avant optimisation

```mermaid
flowchart LR
  Frame["Frame 60Hz (Budget 16.67 ms)"] --> CPU["CPU Main Thread (~8.9 ms @ 4x)"]
  Frame --> GPU["GPU (3.11-3.86 ms Iris Xe -> ~24-30 ms Mali-G610)"]
  Frame --> AUD["WebAudio Thread (17.4% coeur continu)"]

  CPU --> Sub["Three.js Submit: 5.7-6.6 ms (212-258 draw calls)"]
  CPU --> DOM["DOM Layout + Paint: ~1.9 ms (172 ms / 1.5s)"]
  CPU --> Sim["Physics + Interp: ~0.7-1.1 ms"]

  GPU --> Bloom["UnrealBloomPass: 1.89-2.20 ms (13 passes RGBA16F)"]
  GPU --> Scene["RenderPass 3D: 0.78-1.98 ms"]
  GPU --> Grade["OutputPass + Cinematic: 0.40-0.50 ms"]
```

## 2. Répartition GPU & DOM mesurée (Avant vs Après)

```mermaid
xychart-beta
  title "Coût GPU par passe sur Iris Xe (ms) — Avant vs Après"
  x-axis ["Scene (RenderPass)", "Bloom (UnrealBloomPass)", "Grade (Output+Cinematic)", "Total GPU"]
  y-axis "Temps GPU (ms)" 0 --> 3.8
  bar [0.78, 2.20, 0.44, 3.42]
  bar [0.63, 0.89, 0.36, 1.88]
```

```mermaid
xychart-beta
  title "Événements DOM / Blink sur 1,5 s (ms) — Avant vs Après dirty-check HUD"
  x-axis ["Layout", "Paint", "PrePaint", "Layerize", "UpdateLayoutTree"]
  y-axis "Durée cumulée (ms)" 0 --> 80
  bar [75.97, 40.42, 31.33, 14.29, 10.13]
  bar [3.27, 2.29, 19.17, 0.0, 0.0]
```

## 3. Les 5 mécanismes de goulot sur Android TBDR (`Mali-G610 MC4`)

1. **Bande passante `HalfFloatType` (`RGBA16F`, `8 octets/px`)** : chaque `RenderTarget` non fusionné impose aux GPUs TBDR un flush/reload LPDDR5 coûteux. Passer `BALANCED`/`HIGH` à `ULTRA` multiplie les pixels `RGBA16F` par `3×` à `11.3×` (+ `MSAA 4×`).
2. **`UnrealBloomPass` (13 passes mip H/V)** : représentait `55–64 %` du budget GPU ; le passage de `bloomDiv: 4 → 8` (sur `MOBILE` et `BALANCED` depuis C5) divise par 4 la surface traitée, complété sur `MOBILE` par `uFastBloom` linéaire 4-taps fusionné dans `CinematicLensPass`.
3. **Relief Mapping (`pomMode: 1`)** : exécuter `dFdx/dFdy` + `6+1` pas sur chaque fragment proche (`< 145 m`) sature les ALUs en couloir (`pomMode: 0` garde les normales/roughness PBR tout en épargnant le raymarch).
4. **Re-layout Blink par `style.width` sur le HUD** : remplacé par `transform: scaleX(...)` et dirty-check (`src/ui/hud.js`), réduisant `Layout` de `75.97 ms → 3.27 ms` (`-92 %` de layouts en Phase A2).
5. **Quantification VSync (`120 Hz` / `60 Hz`), DVFS & HyperOS Smart FPS** : sans appui tactile prolongé, HyperOS bascule l'écran à `60 Hz`, et tout dépassement du pas `8.33 ms` saute aux paliers `16.7 / 25 / 33.3 ms`. À chaud (`> 58 °C` batterie), le gouverneur DVFS bride le SoC ; les comparaisons A/B doivent donc être réalisées à état thermique et alimentation (`AC true/false`) identiques.
6. **Contention du thread WebAudio (`5.33 ms` vs `21.3 ms`)** : sous `latencyHint: 'interactive'`, le thread Chromium `AudioOutputDevice` sur SoC MediaTek `MT6886` dispose d'à peine `5.33 ms` (`256` frames @ `48 kHz`) pour mélanger oscillateurs, convolution stéréo `1.25 s` et filtres. Sous forte charge graphique (`FireAnimationFrame` + GPU) et `bt_a2dp`, les préemptions OS provoquent des dépassements de deadline jusqu'à `17.29 ms` (`149` underruns sur `30` cellules = crépitements audibles). Le basculement en `'playback'` (`21.3 ms`) couplé au débranchement des bus BGM inactifs, au `sharedVibLfo` unique et au raccourcissement d'IR réduit le CPU WebAudio cumulé de **`-40.9 %`** (`18 892.8 → 11 159.0 ms`) et supprime `100 %` des underruns (`149 → 0`).
7. **Batching & Instancing décors sur les 3 secteurs (`sceneryLod.js`)** : la conversion en `InstancedMesh` de tous les props répétés S1/S2/S3 (en conservant 100 % des modèles texturés complets, sans dégradation `LOD1` plastique) réduit les draw calls sur `MOBILE` de **`99 → 83` (S1)**, **`138 → 71` (`-48.6 %`, S2)** et **`189 → 118` (`-37.6 %`, S3)**, abaissant le temps de soumission CPU (`Sub`) de `-14 %` à `-27 %` tout en absorbant le fond 360° et la fenêtre étendue anti-popping (`-314..+30 m`, dither IGN `240–306 m`).
8. **Ambient Occlusion TBDR-friendly (`ORMH` + `Uint8` Vertex AO + `1` draw call Contact AO)** : plutôt qu'une passe post-process `SSAO`/`GTAO` (depth resolve + multi-tap + bilateral blur coûtant `3.5–7 ms` sur `Mali-G610 MC4`, incompatible `MSAA 4×` et salissant la lumière directe), l'AO 3 couches ([aoTextures.js](../../src/graphics/aoTextures.js), [aoBaker.js](../../src/graphics/aoBaker.js), [contactAo.js](../../src/graphics/contactAo.js)) élimine toute passe plein écran supplémentaire (`+0` render target, `1` seul draw call instancié pour toutes les ombres de contact au sol/eau, packing `ORMH` qui supprime les textures `height`/`rough` séparées et `111 Ko` de vertex buffer `Uint8` normalisé), préservant les `120 FPS` sur `MOBILE` tout en compensant l'absence de shadow maps sur tactile.
