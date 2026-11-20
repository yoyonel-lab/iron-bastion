# Mort Joueur, Transitions d'Immortalité & Verrouillage des Tirs

Cette page documente le cycle de vie critique du vaisseau joueur (séquence de crash, écran de Game Over diégétique, transitions d'immortalité et verrouillage d'armement) ainsi que les preuves empiriques (positions 3D mesurées en WebGL2, captures d'écran et benchmarks).

---

## Lot 1 — Séquence de mort (`playerDeath`) & Game Over diégétique

### Problèmes initiaux corrigés

1. **Monde figé & toupie sur place** : `state.ended = true` interrompait immédiatement `stepPhysics()`, rendant `state.timeScale = 0.35` inopérant pendant que `stepPlayerDeath()` faisait tourner `kin.rollAngle` sur l'axe Z sans gravité ni explosion.
2. **Splash screen blur abrupt** : `#end-screen` appliquait `backdrop-filter: blur(6px)` par-dessus le `#hud` encore visible et un `#transition-veil` en cours de fondu inverse.
3. **Restart involontaire sur Boost (`Space`)** : les raccourcis de fin de partie répondaient dès `t = 0` et relançaient le Secteur 01 (`startMission(false)`) au lieu du secteur courant.
4. **Cache HTTP sur `task play`** : `scripts/play.sh` lançait `python3 -m http.server` (HTTP/1.0 sans `Cache-Control`), servant d'anciens scripts/CSS depuis le cache disque du navigateur.

### Architecture mise en place

```mermaid
stateDiagram-v2
    [*] --> ACTIVE : "shield > 0"
    ACTIVE --> DYING_DIVE : "shield <= 0 (dying=true, ended=true, plume/réticules OFF)"
    DYING_DIVE --> DYING_DETONATE : "t >= 1.65s OU shipPos.y <= floorY + 0.05"
    DYING_DETONATE --> GAME_OVER : "t >= 2.25s (dying=false, HUD masqué, uDesaturate=0.56)"
    GAME_OVER --> RETRY : "guard <= 0 + Enter/Space/R/START -> retrySector()"
```

- **Simulation découplée (`src/gameplay/physics.js`, `src/gameplay/transitionDirector.js`, `src/gameplay/cameraRig.js`)** :
  - `state.dying` maintient une boucle réduite `stepDyingWorld()` en ralenti réel (`timeScale: 0.45 → 0.82`) : défilement décor, ennemis, projectiles, explosions (`fireballPool`) et caméra dédiée `stepDeathCamera()` visant directement `kin.shipPos`.
  - Trajectoire balistique de piqué (`stepDeathDiveKinematics()`) : gravité `-20 u/s²`, avancée `shipPos.z -= 14 * simDt`, tangage nez vers le bas jusqu'à `-1.05 rad` (`-60°`), roulis/lacet couplés et traînée de micro-explosions (`scale = 0.22`) décalées derrière les ailes pour garder la silhouette de l'Arwing lisible.
  - Impact surface (`floorY = plateauY + 0.5`) ou `t = 1.65s` : détonation finale (`scale = 2.6, big = true`), masquage du mesh (`state.shipDestroyed = true` → `arwing.shipRoot.visible = false`) et montée progressive de la désaturation PostFX (`SIM_EVENT.DESATURATE` → uniform `uDesaturate` dans `src/graphics/postfx.js`).
  - Après `t = 2.25s` : `stepEndedAmbient()` garde la scène 3D vivante derrière l'écran de fin (océan/décor au ralenti, dissipation des explosions, balancement lent `stepEndedCamera()`) tout en décrémentant `state.endScreenGuardTimer` (`0.45s`).
- **Rendu & UI (`src/graphics/GraphicEngine.js`, `src/app/outboxConsumer.js`, `styles/main.css`)** :
  - Extinction immédiate de `plumeGroup`, `contrailMat` et des réticules 3D pendant `dying`.
  - `#end-screen` : `backdrop-filter: none`, `#hud` masqué, carte compacte animée (`translateY` + `opacity`), thème `.defeat` (bordure/eyebrow cramoisis), bouton primaire **`Retry Sector 0X [Enter]`** et bouton secondaire `.secondary` **`New Run (Sector 01)`**.
- **Entrées (`src/input/keyboardMouse.js`, `src/input/gamepad.js`)** :
  - Blocage strict des touches menu pendant `state.dying || state.endScreenGuardTimer > 0`.
  - `Enter` / `Space` / `R` / `PAD.START` relance `sim.retrySector()` sur défaite (`state.canRetrySector === true`), et `sim.startMission(false)` sur victoire.
- **Serveur local (`scripts/play.sh`, `scripts/serve.sh`)** :
  - `scripts/play.sh` délègue désormais à `scripts/serve.sh` (`HTTP/1.1` + `Cache-Control: no-store, no-cache, must-revalidate`) pour éliminer tout décalage de cache lors des tests locaux via `task play`.

### Vérification formelle des positions & captures WebGL2

Mesures relevées en direct dans Chrome headless WebGL2 (départ `shipY = 10.5` sur Secteur 01) :

| Instant | `t` (s) | `shipY` | `shipZ` | `pitch` | `camY` / `camZ` | `shipVis` | `plumeVis` | `endBlur` |
|---|---:|---:|---:|---:|---:|---|---|---|
| Impact initial | `0.08` | `11.49` | `0.00` | `-1°` | `8.86` / `13.51` | `true` | `false` | `none` |
| Piqué au ras de l'océan | `1.42` | `2.07` | `-11.23` | `-48°` | `10.31` / `17.13` | `true` | `false` | `none` |
| Impact surface & détonation | `1.60` | `0.50` | `-12.49` | `-54°` | `8.85` / `18.02` | `false` | `false` | `none` |
| Game Over diégétique | `2.33` | `0.50` | `-12.49` | `-54°` | `8.34` / `18.23` | `false` | `false` | `none` |

#### Captures attestant de la séquence

![Piqué de l'Arwing vers l'océan (shipY=2.07, pitch=-48°, réacteur éteint)](/images/gameplay/lot1-plunge-to-ocean.png)

![Détonation à l'impact sur la surface de l'océan (shipY=0.50, vaisseau détruit)](/images/gameplay/lot1-ocean-explosion.png)

![Écran Game Over sans blur plein écran avec scène 3D vivante derrière](/images/gameplay/lot1-gameover-screen.png)

### Benchmarks A/B locaux (Lot 1)

| Scénario (Node local, 60 Hz) | Avant | Après Lot 1 | Delta |
|---|---:|---:|---:|
| Simulation active (`stepPhysics`, 3000 ticks, avg / p99) | `0.0044 ms` / `0.0489 ms` | `0.0065 ms` / `0.0399 ms` | `+2.1 µs` / `-9.0 µs` |
| Séquence mort 3 actes + ambient (300 ticks, avg / p99) | *N/A (monde figé)* | `0.0016 ms` / `0.0055 ms` | `1.6 µs`/tick |

> **Note hardware** : aucun smartphone ADB connecté lors de cette passe (`adb devices` vide) ; le profilage sur cible Redmi Note 13 Pro+ 5G (`task perf:matrix`) reste à exécuter dès connexion de l'appareil.
