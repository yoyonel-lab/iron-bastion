# Labo 3D : Pyrotechnie (Explosions, Feux & Fumées)

Inspecteur **100 % ISO au moteur réel** (`src/graphics/pyroVfx.js` : `createPyroBatches` + `syncPyroBatches`, **Lot Pyro-1 · Option A PBR Volumétrique Lisse**). Comparez en temps réel **AVANT (icosaèdres flat)** vs **APRÈS (shader unifié `pyro-unified-v1`)** avec caméra orbitale libre, lecture/pause et timeline `T` :

<ClientOnly>
  <ThreePyroViewer :height="480" />
</ClientOnly>

## Brique moteur active (`Lot Pyro-1` · `src/graphics/pyroVfx.js`)

| Contrat | Valeur Lot Pyro-1 |
|---|---|
| Draw calls pyrotechnie | **3** (`fbCore`, `fbShock`, `fbPuff` — `+0` vs baseline) |
| Programmes shader | **1 unifié** (`pyro-unified-v1` — `+0` programme GPU vs baseline) |
| Géométrie | Octogone circonscrit (`r = 1.082392`, `-21.5 %` overdraw TBDR) |
| Textures procédurales | `cloudTex` (`RGBA8 128²`) + `flowTex` curl tileable (`RG8 128²`) + `noiseTex` séparée (`R8 128²`, Early Discard) · **~153 Ko VRAM** |
| Shading & Couplage | Normale hémisphérique 3D + RE Engine anti-shingling + corps noir + in-scattering vertex (2 lumières) + soft-fade eau (`uWaterY`) |

> **Lots suivants à venir** : **Lot Pyro-2** (étincelles velocity-stretched `sparkBatch` + traînées fumée/feux continus Oil Rig, avaries Arwing, agonie) et **Lot Pyro-3** (lumière dynamique d'explosion sur l'eau/falaises + splash + distorsion Nova/Boss).
