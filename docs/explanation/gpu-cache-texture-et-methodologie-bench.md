# Localité du Cache Texture GPU (`L1/L2/DRAM`) & Méthodologie de Profiling Multi-Plateformes

Étude empirique et guide méthodologique répondant à une question clé d'architecture GPU sur **Iron Bastion** : **augmenter le rayon du disque Poisson (`Poisson Rad` / `pcfRadiusMul`) change-t-il le nombre de taps ou les performances réelles sur Desktop (Intel Iris Xe) et Mobile (ARM Mali-G610 MC4) ?**

---

## 1. Réponse Directe (TL;DR)

> [!TIP]
> **Question : augmenter/diminuer `Poisson Rad` (`F6`) change-t-il le nombre de taps ou les performances ?**
> 1. **Nombre de taps : NON, zéro changement.** Le nombre de lectures `texture2D` est fixé uniquement par `effPcf` dans [src/graphics/staticShadows.js](../../src/graphics/staticShadows.js) (`1` tap en `MOBILE`/`PERFORMANCE` ou `> 125 m`, `4` taps en `BALANCED`/`HIGH` mobile, `8` taps en `HIGH`/`ULTRA` Desktop). `Poisson Rad` (`uStaticShadowDebugOpt.y`) ne change **que l'écartement en texels** (`2.35 × rMul` en statique, `2.55 × rMul` en Boss).
> 2. **Performances en jeu réel (`0.25x → 3.00x`, plage du slider `F6`) : OUI mais négligeable** — **`+0.043 ms` (`+2.65 %`)** sur PC Intel Iris Xe `HIGH` (`1.616 → 1.658 ms`), **`+0.16 ms` (`+1.62 %`)** sur Redmi Mali-G610 `HIGH` (`9.88 → 10.04 ms`) et **`-0.04 ms`** (bruit) sur Mali `ULTRA` (`35.09 → 35.05 ms`).
> 3. **Sous le capot (cache texture L1/L2 GPU pur, Protocole A) : OUI, massif aux rayons extrêmes** — à nombre de taps strictement identique (`8` taps + rotation `IGN`), passer de `1.00x` à `3.00x` coûte **`+31 %` (Intel)** / **`+35 %` (Mali)** sur la seule passe shadow, et explose à **`5.44×` (Intel)** / **`31.8×` (Mali)** à `128x` (rupture de cohérence `2×2` quad due à `IGN` → misses L1 → L2 → DRAM).
> 4. **Règle pratique : la plage Sweet Spot `[0.75x – 1.50x]` (`~1.8 – ~3.5 tx`), centrée sur `1.00x` (`~2.4 tx`)**, reste sur le plateau L1 quasi gratuit (`-1.2 %` à `+7.7 %` sur Intel Iris Xe) tout en lissant l'aliasing sans révéler le grain IGN. Le slider **`Poisson Rad`** dans `F6` affiche désormais directement l'équivalence en texels (`1.00x (~2.4tx)`).

![Zoom dense 0x à 8x : 16 points/courbe, Sweet Spot 0.75x-1.50x et taps PCF 1/4/8](/images/shadows/gpu-pcf-radius-taps-zoom.svg)

---

## 2. Méthodologie d'Instrumentation Multi-Plateformes

Mesurer une différence de **cache L1/L2 GPU** en WebGL2 sans accès privilégié aux compteurs matériels bas niveau (`perf` kernel / RenderDoc / Arm Streamline root) exige une discipline expérimentale stricte. Toute l'instrumentation est automatisée dans [scripts/bench_shadow_cache.mjs](../../scripts/bench_shadow_cache.mjs) (`task perf:shadow-cache` et `task perf:shadow-cache:adb`).

```mermaid
flowchart LR
  subgraph PIPE["Orchestrateur Node.js (scripts/bench_shadow_cache.mjs)"]
    CTRL["7 rondes entrelacées Fisher-Yates<br/>(annule dérive thermique & DVFS)"]
    PROT_A["Protocole A — Sonde Cache Isolée<br/>1024×2048 non-compressible → 1024×1024<br/>Même shader · seul uRadiusMul change"]
    PROT_B["Protocole B — Jeu Réel Figé<br/>S2 Goliath tick 360 · Player Cam · F6 off<br/>Boucle synchrone postfx.render() (hors VSync)"]
  end

  subgraph PC["Workstation Linux (Intel Iris Xe RPL-U · Vulkan ANGLE)"]
    TQ["EXT_disjoint_timer_query_webgl2<br/>TIME_ELAPSED_EXT (ns GPU exacts)"]
    SYS["DRM sysfs Linux<br/>rps_act_freq_mhz (1300 MHz)<br/>throttle_reason_status = 0"]
  end

  subgraph MOB["Redmi Note 13 Pro+ 5G (ARM Mali-G610 MC4 · ADB Chrome)"]
    FENCE["GPU Fence Hors-VSync<br/>N passes (~35 ms) + readPixels(1×1) + gl.finish()<br/>(validé R² > 0.999 vs TimerQuery sur Intel)"]
    TH["ADB dumpsys thermalservice<br/>Thermal Status = 0 · GPU/SKIN/BAT °C<br/>(sysfs Mali bloqué SELinux sans root)"]
  end

  CTRL --> PROT_A
  CTRL --> PROT_B
  PROT_A --> TQ
  PROT_A --> FENCE
  PROT_B --> TQ
  PROT_B --> FENCE
  TQ --> SYS
  FENCE --> TH
```

### Les 6 Pièges Classiques Neutralisés par le Protocole

| # | Piège microbenchmark GPU | Conséquence sans précaution | Parade implémentée dans `bench_shadow_cache.mjs` |
| :---: | :--- | :--- | :--- |
| **1** | **Fast-Clear / HiZ / AFBC** | Une texture profondeur remplie par `gl.clear()` est compressée en 1 bit/tuile par Intel HiZ et Mali AFBC : `texture()` renvoie une constante sans toucher L2/DRAM. | Passe préalable `DEPTH_FILL_FS` écrivant un bruit haute fréquence `gl_FragDepth ∈ [0.02, 0.98]` sur les `1024×2048` texels → données **100 % non-compressibles**. |
| **2** | **Working set résidant en L2/L3** | Un quad `512×512` (`1 Mo`) reste chaud en L3 Intel (`4–12 Mo`) entre passes consécutives. | Viewport `1024×1024` avec stride `vec2(1.0, 2.0)` + décalage inter-passe `uPassIdx * vec2(13, 29)` balayant **100 % des `8 Mo` (`D24`) / `4 Mo` (`D16`)** à chaque passe. |
| **3** | **Variables confondantes (ALU / DCE)** | Compiler un shader différent par rayon ou laisser le compilateur éliminer un rendu inutilisé fausse la mesure. | **Exact même binaire shader** sur tout le sweep (seul `uniform float uRadiusMul` varie) + `gl.enable(gl.BLEND)` (`ONE, ONE`) + `readPixels(1×1)`. **100 % du delta = sous-système mémoire/cache.** |
| **4** | **VSync & absence de TimerQuery sur Mali** | `requestAnimationFrame` est verrouillé sur `60/120 Hz` et `EXT_disjoint_timer_query_webgl2` retourne `false` sur Android Mali Chrome/Brave. | **Double chronométrage** : `TIME_ELAPSED_EXT` sur Intel + rafale calibrée (`N` passes ≈ `35 ms`) terminée par `gl.readPixels(1×1) + gl.finish()`. Sur Intel, `fenceMs - gpuTimerMs` reste constant (`~0.07 ms`, `R² > 0.999`), validant la précision de la fence sur Mali. |
| **5** | **DVFS & dérive thermique linéaire** | Mesurer `0x` à froid (`300 MHz`) puis `128x` à chaud (`throttle`) crée de faux écarts. | Pré-chauffe GPU `1 200 ms` (Intel verrouillé à `1300 MHz`, `throttle=0`), **7 rondes entrelacées** (permutation Fisher-Yates déterministe), agrégation par **médiane + IQR** (`p75 - p25`) et contrôle `dumpsys thermalservice` avant/après. |
| **6** | **Limites privilèges OS (SELinux Android 16)** | Sur smartphone non-rooté, `/sys/class/misc/mali0/device/gpuinfo` et `devfreq/*/cur_freq` sont protégés par SELinux. | Transparence totale : on mesure `rps_act_freq_mhz` sur Linux Desktop et `dumpsys thermalservice` + `WEBGL_debug_renderer_info` (`com.android.chrome`) sur Android, sans extrapolation sur des compteurs hardware inaccessibles. |

---

## 3. Résultats Empiriques — Protocole A (Sonde Cache Texture Isolée)

![Courbes empiriques localité cache L1/L2/DRAM Intel Iris Xe vs ARM Mali-G610](/images/shadows/gpu-cache-locality-curve.svg)

### 3.1 Balayage Haute Densité (`24` points : Sweet Spot `[0.75x–1.50x]` + Falaise L1 → L2/L3 → DRAM)

Les courbes ci-dessus sont **générées automatiquement depuis les JSON bruts** via [scripts/render_shadow_cache_charts.mjs](../../scripts/render_shadow_cache_charts.mjs) sur une grille dense de **`24` rayons** (`0x, 0.25x, 0.5x, 0.75x, 0.9x, 1.0x, 1.15x, 1.3x, 1.5x, 1.75x, 2.0x, 2.5x, 3.0x, 3.5x, 5x, 8x, 12x, 16x, 24x, 32x, 48x, 64x, 96x, 128x`). Extrait des jalons clés (`8-tap D24 IGN ON` · `1024×2048 → 1 Mpx`) :

| `rMul` | Écartement (`tx`) | **Intel Iris Xe** `gpuMs` (`48` passes) | **Intel** vs `1x` | **Mali-G610** `fenceMs` (run dense `24` passes / run pic OPP `31` passes) | Régime cache observé |
| :---: | :---: | :---: | :---: | :---: | :--- |
| **`0.00x`** | `0.00` | `0.1960 ms` | `-1.6 %` | `1.225 ms` / `0.648 ms` | Plancher L1 (100 % hit) |
| **`0.50x`** | `1.18` | `0.2075 ms` | `+4.2 %` | `1.288 ms` / `0.758 ms` | Plateau L1 |
| **`0.75x`** *(Sweet Spot min)* | **`~1.8 tx`** | **`0.1968 ms`** | **`-1.2 %`** | **`1.304 ms`** | **Borne basse Sweet Spot (anti-crénelage)** |
| **`0.90x`** | `~2.1 tx` | `0.1975 ms` | `-0.9 %` | `1.217 ms` | Plateau L1 |
| **`1.00x`** *(défaut)* | **`~2.4 tx`** | **`0.1992 ms`** | **`0.0 %`** | **`1.283 ms` / `0.581 ms`** | **Sweet Spot nominal (ligne L1 `64 B`)** |
| **`1.30x`** | `~3.1 tx` | `0.2089 ms` | `+4.9 %` | `1.125 ms` | Plateau L1 |
| **`1.50x`** *(Sweet Spot max)* | **`~3.5 tx`** | **`0.2146 ms`** | **`+7.7 %`** | **`1.329 ms`** | **Borne haute Sweet Spot (`< +8 %` L1)** |
| **`2.00x`** | `~4.7 tx` | `0.2241 ms` | `+12.5 %` | `1.258 ms` / `0.742 ms` | Sortie 1ère ligne L1 |
| **`3.00x`** | `~7.1 tx` | `0.2592 ms` | `+30.1 %` | `1.208 ms` / `0.784 ms` | Misses L1 modérés |
| **`3.50x`** *(max slider `F6`)* | **`~8.2 tx`** | **`0.2717 ms`** | **`+36.4 %`** | **`1.413 ms`** | Max UI `F6` |
| **`8.00x`** | `18.8` | `0.3769 ms` | `+89.2 %` | `1.633 ms` / `0.855 ms` | Chaque tap hors ligne L1 |
| **`16.0x`** | `37.6` | `0.6685 ms` | `+235.6 %` | **`3.963 ms` / `2.045 ms`** (`3.1–3.5×`) | **Falaise capacité L1** |
| **`32.0x`** | `75.2` | `0.9213 ms` | `+362.5 %` | **`5.218 ms` / `4.436 ms`** (`4.1–7.6×`) | Débordement L1 → L2/L3 |
| **`64.0x`** | `150.4` | `1.0333 ms` | `+418.7 %` | **`7.246 ms` / `6.790 ms`** (`5.6–11.7×`) | Thrash L2 |
| **`128.0x`** | `300.8` | **`1.0672 ms`** | **`+435.7 %` (`5.4×`)** | **`17.18 ms` / `18.47 ms`** (**`13.4–31.8×`**) | **Plafond L3 (Intel) / LPDDR5 (Mali)** |

> [!NOTE]
> Sur **ARM Mali-G610**, le gouverneur DVFS MediaTek adapte dynamiquement la fréquence GPU entre paliers OPP selon l'historique thermique/charge (d'où `0.58 ms` au pic froid sur 29 conditions vs `1.28 ms` en palier intermédiaire sur la campagne dense de 86 conditions, mais avec la **même signature de falaise L1 → L2 → LPDDR5** dès `12x–16x` jusqu'à `17–18.5 ms`). Sur **Intel Iris Xe**, le verrouillage à `1300 MHz` (`rps_act_freq_mhz = 1300`, `throttle = 0`) donne une courbe parfaitement reproductible au millième de milliseconde.

### 3.2 Découverte Clé : Coût de Cohérence Quad/Warp de la Rotation `IGN` (`IGN ON` vs `IGN OFF`)

![Mécanisme de cohérence cache L1 sur quad 2x2 SIMD : IGN OFF vs IGN ON](/images/shadows/gpu-ign-quad-coherence.svg)

| `rMul` (`tx`) | **Intel** `IGN OFF` | **Intel** `IGN ON` | **Taxe IGN (Intel)** | **Mali** `IGN OFF` | **Mali** `IGN ON` | **Taxe IGN (Mali)** |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`1.00x`** (`2.35`) | `0.1824 ms` | `0.1959 ms` | **`+7.4 %`** | `0.445 ms` | `0.581 ms` | **`+30.4 %`** |
| **`3.00x`** (`7.05`) | `0.1885 ms` | `0.2560 ms` | **`+35.8 %`** | `0.461 ms` | `0.784 ms` | **`+70.0 %`** |
| **`8.00x`** (`18.8`) | `0.1937 ms` | `0.3769 ms` | **`+94.6 %` (`1.95×`)** | `0.513 ms` | `0.855 ms` | **`+66.7 %`** |
| **`32.0x`** (`75.2`) | `0.2180 ms` | `0.9183 ms` | **`+321 %` (`4.21×`)** | `0.952 ms` | `4.436 ms` | **`+366 %` (`4.66×`)** |
| **`128.0x`** (`300.8`) | `0.2507 ms` | `1.0663 ms` | **`+325 %` (`4.25×`)** | `1.123 ms` | **`18.471 ms`** | **`+1545 %` (`16.45×`)** |

**Explication microarchitecturale** : les GPU exécutent les fragments par **quads `2×2`** regroupés en **warps de `16` threads** (Mali Valhall) ou **waves SIMD16/32** (Intel EU). Sans rotation par pixel (`IGN OFF`), tous les threads du warp ajoutent le même décalage `(dx, dy)` et atterrissent sur des texels contigus (`1` texel d'écart) : **1 seule ligne de cache `64 B`** dessert tout le quad, même à `128x`. Avec **`IGN ON`**, chaque pixel du quad tourne dans une direction différente : dès que le rayon dépasse ~`2.5` texels, les `16` threads du warp éclatent sur **`4` à `16` lignes de cache disjointes**, sérialisant les requêtes mémoire.

### 3.3 Validation Empirique `DEPTH16` vs `DEPTH24` & `1 / 4 / 8` Taps

| Configuration (`IGN ON` sauf `1`-tap) | **Intel** `1.00x` → `3.00x` → `32.0x` | **Mali-G610** `1.00x` → `3.00x` → `32.0x` → `128.0x` | Enseignement |
| :--- | :---: | :---: | :--- |
| **`1-tap D24`** (`MOBILE`/`> 125 m`) | `0.076 ms` *(fixe)* | `0.290 ms` *(fixe)* | `-61 %` Intel / `-50 %` Mali vs `8-tap` |
| **`4-tap D16`** (`HIGH` / `BALANCED` Mobile) | `0.154 → 0.169 → 0.391 ms` (`+9.9 %` à `3x`) | **`0.439 → 0.477 → 2.377 → 8.484 ms` (`+8.8 %` à `3x`)** | Divise par **`2.18×`** le coût pire cas sur Mali vs `8-tap D24` |
| **`8-tap D16`** (`ULTRA` Mobile) | `0.184 → 0.253 → 0.759 ms` (`-17.4 %` à `32x` vs `D24`) | `0.587 → 0.652 → 4.219 → 17.752 ms` (`+12.2 %` à `3x`) | Empreinte divisée par `2` (`4 Mo` vs `8 Mo`) → absorbe mieux `3x` |
| **`8-tap D24`** (`HIGH` / `ULTRA` Desktop) | `0.196 → 0.256 → 0.918 ms` (`+30.7 %` à `3x`) | `0.581 → 0.784 → 4.436 → 18.471 ms` (`+35.0 %` à `3x`) | Optimal Desktop (`DEPTH24` + `L3` large) |

---

## 4. Résultats Empiriques — Protocole B (Scène Réelle *Iron Bastion* S2 Boss Goliath)

Mesuré sur la scène complète figée (`s2_boss_entry`, tick `360`, `Player Cam`, `F6` fermé, `5` rondes entrelacées × `10` frames hors VSync) :

| `Poisson Rad` (`tx`) | **Intel Iris Xe `HIGH`** (`1216×684`, `8-tap`, `gpuMs` exact) | **Mali-G610 `HIGH`** (`1047×398`, `4-tap D16`, `fenceMs`) | **Mali-G610 `ULTRA`** (`1785×678`, `8-tap D16`, `fenceMs`) |
| :---: | :---: | :---: | :---: |
| **`0.25x`** (`0.59`) | `1.598 ms` (`-1.07 %`) | `9.87 ms` (`-0.10 %`) | `34.88 ms` (`-0.60 %`) |
| **`1.00x`** *(défaut, `2.35`)* | **`1.616 ms`** (`0.00 %`) | **`9.88 ms`** (`0.00 %`) | **`35.09 ms`** (`0.00 %`) |
| **`2.00x`** (`4.70`) | `1.614 ms` (`-0.11 %`) | `9.76 ms` (`-1.21 %`) | `33.64 ms` (`-4.13 %`) |
| **`3.00x`** *(max slider `F6`, `7.05`)* | **`1.658 ms` (`+0.043 ms` / `+2.65 %`)** | **`10.04 ms` (`+0.16 ms` / `+1.62 %`)** | **`35.05 ms` (`-0.04 ms` / `-0.11 %`)** |
| **`16.0x`** (`37.6`) | `1.624 ms` (`+0.50 %`) | `9.68 ms` (`-2.02 %`) | `36.14 ms` (`+2.99 %`) |
| **`64.0x`** (`150.4`) | `1.630 ms` (`+0.87 %`) | `9.22 ms` (`-6.68 %`)* | `32.13 ms` (`-8.44 %`)* |

*\*Pourquoi `64.0x` (`150 tx` ≈ `18 m` de rayon) devient paradoxalement plus rapide en scène réelle sur Mali : les samples débordent hors du frustum statique (clampés sur une bordure unique chaude en cache) et déclenchent plus fréquemment l'**early-out de la passe Boss** (`if (factor > 1.0 - strength + 0.02)`), sautant les `4` taps de `uBossShadowMap`.*

---

## 5. Recommandations & Reproductibilité

- **Plage recommandée pour `Poisson Rad`** : **`0.75x – 1.50x`** (`1.8 – 3.5` texels). Notre valeur par défaut **`1.00x` (`2.35 tx`)** se situe exactement au bord optimal du plateau L1 sur **Intel Iris Xe** (`0 %` de pénalité) et **ARM Mali-G610**, tout en masquant le grain IGN.
- **Pourquoi le preset Mobile `HIGH` reste en `4-tap DEPTH16` + LOD `1-tap > 125 m`** : empiriquement validé sur Mali-G610 (`+8.8 %` à `3x` et `2.18×` moins sensible aux misses L1/L2 que `8-tap D24`).
- **Reproduire la campagne sur votre poste ou smartphone ADB** :

```sh
# 1. Workstation Desktop (Vulkan ANGLE + EXT_disjoint_timer_query_webgl2 + DRM sysfs)
task perf:shadow-cache

# 2. Smartphone Android connecté via ADB (Chrome expose Mali-G610)
task perf:shadow-cache:adb -- --serial <DEVICE_IP:PORT> --browser com.android.chrome

# 3. Protocole B in-game multi-presets sur Android (HIGH 4-tap + ULTRA 8-tap)
task perf:shadow-cache:adb -- --serial <DEVICE_IP:PORT> --browser com.android.chrome --skip-a --presets HIGH,ULTRA
```
