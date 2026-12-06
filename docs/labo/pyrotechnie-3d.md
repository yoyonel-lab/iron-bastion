# Labo 3D : Pyrotechnie (Explosions, Feux & Fumées)

Inspecteur **100 % ISO au moteur réel** (`src/graphics/pyroVfx.js` + `src/graphics/pyroContinuous.js` : **Lots Pyro-1..3**). Comparez en temps réel **AVANT (icosaèdres flat & cône Oil Rig)** vs **APRÈS (shader unifié `pyro-unified-v1`)** avec caméra orbitale libre, lecture/pause et timeline `T` :

<ClientOnly>
  <ThreePyroViewer :height="480" />
</ClientOnly>

## Briques moteur actives (`Lots Pyro-1..3` · `src/graphics/pyroVfx.js`)

| Contrat | Valeur Lots Pyro-1..3 |
|---|---|
| Draw calls pyrotechnie | **3** (`fbCore`, `fbShock`, `fbPuff` unifié avec fumées continues) + **2** (`fbSpark`, `fbFlame`) — **gain net de DC en S1** grâce au remplacement des 5 meshes par Oil Rig |
| Programmes shader | **1 seul unifié** (`pyro-unified-v1`, `uPassMode 0..4` — `+0` programme GPU vs baseline) |
| Géométrie | Octogone circonscrit (`r = 1.082392`, `-21.5 %` overdraw TBDR) |
| Textures procédurales | `cloudTex` (`RGBA8 128²`) + `flowTex` curl tileable (`RG8 128²`) + `noiseTex` séparée (`R8 128²`, Early Discard) · **~153 Ko VRAM** |
| Lot Pyro-1 (Explosions) | Normale hémisphérique 3D + RE Engine anti-shingling + corps noir + in-scattering vertex (2 lumières) + soft-fade eau (`uWaterY`) |
| Lot Pyro-2 (Étincelles & Feux) | `sparkBatch` velocity-stretched (braises chaudes & ricochets acier froid, gravité + extinction eau), `flameBatch` multi-langues (Oil Rigs S1, générateurs Boss détruits) & traînées fumée PBR continues (agonie, débris, ailes brisées), budgets `GPU_PYRO_BUDGETS` par preset (`0 GC`) |
| Lot Pyro-3 (Scène, Eau & PostFX) | Lumières dynamiques top-2 `SHARED_EXPLO_LIGHT_UNIFORMS` sur océan GGX (`0` `PointLight`, `+0` DC, `maxOceanLights: 1` sur `MOBILE`), couplage splash/geyser eau sur explosions basse altitude, distorsion radiale `uBlastWave` dans `cinematicPass` (Nova Bomb & mort Boss) + 3 palettes (`Kérosène`, `Plasma Cyan Nova`, `Plasma Crimson Boss S3`) |
| Réglages runtime (`F3 → GRAPHICS` & Labo) | **`SMOKE BRIGHTNESS`** (`0.05` noir suie → `0.95` blanc vapeur, défaut `0.40`, uniform `uSmokeTint`) & **`SMOKE OPACITY`** (`25 %` transparent → `140 %` opaque, défaut `100 %`, uniform `uSmokeOpacity` préservant l'éclat des cœurs incandescents) — `0` DC / `0` recompilation |
