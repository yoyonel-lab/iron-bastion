# Build-Time PBR Texture Sources (CC0)

Sources brutes téléchargées depuis **Poly Haven** (licence **CC0 1.0 Public Domain**, zéro attribution requise, usage commercial libre) et packées en WebP runtime (`assets/textures/`) via `task textures:bake` (`scripts/bake_pbr_textures.py`).

| Set runtime | Asset Poly Haven          | Licence | Canaux packés (`assets/textures/`)                                                                                                                                     |
| :---------- | :------------------------ | :------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rock_s1`   | `seaside_rock` (`1k` PNG)   | CC0 1.0 | `_albedo.webp` (sRGB `512²` / `-lite 256²`) · `_normal.webp` (NormalGL `512²` / `-lite 256²`) · `_ormh-lite.webp` (`256²`, `R=AO, G=Roughness, B=255, A=Displacement`) |
| `oilrig_s1` | `rusty_metal_02` (`1k` PNG) | CC0 1.0 | `_albedo.webp` (sRGB `512²` / `-lite 256²`, dosé `albedo_blend_white: 0.72`) · `_normal.webp` (NormalGL `512²` / `-lite 256²`) · `_ormh-lite.webp` (`256²`)            |
