# Capture OBS Studio, Encodage Vidéo & Compression YouTube

Cette page explique **pourquoi** le pipeline de capture vidéo custom a été remplacé par une instrumentation **OBS Studio**, **quelles approches ont échoué** (avec mesures empiriques à l'appui), **pourquoi** l'encodage vidéo d'un jeu WebGL2 avec eau animée et grain filmique est difficile face à YouTube, et **comment** l'architecture retenue résout chaque contrainte sans modifier le moteur graphique.

> Pour les commandes prêtes à l'emploi (OBS, encodage YouTube, Google Cloud OAuth & `yutu`), consulter le guide opérationnel [Capture OBS Studio & Upload YouTube](../how-to/capture-obs-et-upload-youtube.md).

---

## 1. Post-mortem : pourquoi les recorders custom ont échoué

Avant d'instrumenter OBS Studio, 4 approches custom ont été évaluées et mesurées sur workstation Linux X11 (Intel Core i7-1355U, GPU Intel Iris Xe, écran `1920×1080 @ 60 Hz`, PipeWire `1.4.2`) :

| Approche testée | Résolution / Cadence obtenue | Audio | Cause technique d'échec | Verdict |
| :--- | :---: | :---: | :--- | :---: |
| **1. CDP `Page.captureScreenshot` → `ffmpeg image2pipe`** *(ancien `record_replay_video.mjs`)* | `1280×720 @ 60 fps` (`~5×` plus lent que temps réel : `~21 min` pour 4m15s) | Aucun | Readback synchrone JPEG/Base64 frame par frame sur le thread principal ; incompatible avec une capture audio temps réel | **Supprimé** |
| **2. CDP `Page.startScreencast` + VA-API** | `1920×1080 @ 20.6 fps` *(saccadé, `685 Mo` / `22.3 Mb/s`)* | Hack WebAudio | Compression JPEG + encodage Base64 + transit WebSocket par frame + contention iGPU → effondrement à 20 fps en 1080p | **Abandonné** |
| **3. Chrome headless `tabCapture` + `MediaRecorder`** | `1280×718 @ 58–60 fps` (~`40 fps` en 1080p) | WebAudio | Fenêtre headless rogne 2 px (`718`), flux VFR `16000/1` cassant les filtres `h264_vaapi` (`code 218`), flags Chrome fragiles, hacks CORS/DataURL | **Abandonné** |
| **4. OBS offscreen dans `Xvfb :99` + `xshm_input`** | `1920×1080 @ 36.4 fps`, **`rSkip=99`**, CPU `28.9 %` | Isolé OK | `Xvfb` ne fournit pas de compositeur OpenGL matériel → le compositeur OBS retombe sur `llvmpipe` (CPU), saccades garanties | **Écarté** |
| **5. OBS Studio sur `:0.0` + `Xcomposite` + `BACKGROUND=1` + VA-API** | **`1920×1080 @ 60.0 fps CFR`**, **`rSkip=0, oSkip=0`**, CPU `1.3–3.1 %` | **`AAC 48 kHz 2ch` isolé** | Pipeline C++ natif zero-copy GPU (`texture-from-pixmap`), encodage matériel dédié, zéro fenêtre au premier plan, parité **`0` diff / 12 métriques** (`campaign` `92 900`) | **Retenu** |

**Leçon d'ingénierie** : réinventer un enregistreur vidéo temps réel dans Node.js + Chrome accumule des bugs de conteneur, de VFR et de readback GPU qu'OBS Studio résout nativement en C++. Les sondes CDP headless restent idéales pour les **tests E2E / captures PNG CI** (`e2e_verify.mjs`, `probe_ao.mjs`, `probe_water_vfx.mjs`), mais pas pour la production vidéo temps réel.

---

## 2. Architecture de l'instrumentation OBS Studio

```mermaid
flowchart TD
  CLI["scripts/record_obs.mjs\n(--mode replay | live | check)"] --> SRV["scripts/serve.sh\n(127.0.0.1, Cache-Control: no-store)"]
  CLI --> SINK["PipeWire Null Sink éphémère\n(iron_bastion_rec_pid, vol 100%)"]
  SINK -->|"PULSE_SINK + PULSE_PROP"| CHR["Chromium Visible --app\n(Vulkan GPU, --disable-backgrounding-occluded-windows)"]
  CHR -->|"X11 Xcomposite\n(GPU zero-copy même recouvert)"| OBS["OBS Studio 30.2.3\n(XDG_CONFIG_HOME temporaire isolé)"]
  SINK -->|".monitor (audio jeu seul)"| OBS
  CLI <-->|"scripts/lib/obs_ws.mjs\n(obs-websocket v5 + SHA-256)"| OBS
  CLI <-->|"CDP (Wave-2 ready, Frame 0,\nparité 12 métriques)"| CHR
  OBS -->|"VA-API H.264 + AAC 48 kHz"| MKV["Capture .mkv\n(crash-safe)"]
  MKV -->|"ffmpeg -c copy +faststart (< 0.5s)"| MP4["artifacts/replays/<target>.mp4"]
  MP4 --> PROBE["ffprobe + volumedetect -vn (~0.3s)"]
```

### Détails critiques résolus empiriquement

1. **Isolation totale (`XDG_CONFIG_HOME` éphémère)** (`scripts/lib/obs_env.mjs`, `scripts/lib/obs_ws.mjs`, `0` dépendance npm) :
   - OBS génère un profil `IronBastion`, une scène `Game` et une configuration `obs-websocket` (port libre + secret aléatoire 24 octets) dans un répertoire temporaire détruit en `finally`.
   - Piège OBS Qt résolu : dans `global.ini`, **`FirstRun=true`** (et non `false`) + `LastVersion=503447555` empêchent la fenêtre modale *Auto-Configuration Wizard* de bloquer `StartRecord` ; `SysTrayEnabled=true` + `SysTrayWhenStarted=true` avec `--minimize-to-tray` empêchent la fenêtre OBS de voler le focus.
   - Attente active `waitObsReady()` sur `GetRecordStatus` pour éviter l'erreur WebSocket `207 (OBS is not ready)` au démarrage.
2. **Mode arrière-plan sans perte de FPS (`BACKGROUND=1`)** :
   - Sur X11 avec compositeur (MATE/Marco), `xdotool windowlower` place Chrome plein écran `1920×1080` derrière votre fenêtre active puis `windowactivate` rend le focus immédiatement.
   - Les flags `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding` et `--disable-background-timer-throttling` maintiennent `requestAnimationFrame` à `60.0 Hz` exacts pendant que `xcomposite_input` lit directement la texture GPU offscreen de la fenêtre recouverte (**zéro fuite des fenêtres de premier plan**).
   - En mode visible (`headless: false`), `scripts/lib/cdp.mjs` retire `--no-sandbox` et `--disable-gpu-sandbox` afin de supprimer la bannière blanche Chrome de `56 px` en haut d'écran (`1920×1080` exact au lieu de `1920×1024`).
3. **Isolation & calibrage audio PipeWire** :
   - Un `module-null-sink` dédié isole totalement le jeu (zéro micro, zéro notification). En mode `live`, un `module-loopback` optionnel (`MONITOR_AUDIO=1`) renvoie le son vers votre casque sans rien réinjecter dans la capture.
   - Piège PipeWire/WirePlumber résolu : sans `PULSE_PROP=application.name=IronBastionRec`, Chromium hérite du volume applicatif mémorisé pour `"Google Chrome"` sur le bureau (ex. `17 %` = `-46.2 dB`, rendant l'audio quasi inaudible à `-70 dB`). Le nom d'application dédié + `ensureSinkInputsFullVolume()` garantissent `100 %` (`0.00 dB`, niveau mesuré `-22.6 dB` moyen / `-4.6 dB` crête).
4. **Synchronisation Frame 0 & post-vérification rapide** :
   - Chrome charge `?noattract=1`, attend `wave2CompileEndMs` (zéro micro-gel de compilation shader pendant la vidéo), attend `OBS_WEBSOCKET_OUTPUT_STARTED`, puis déclenche `window.__IRON_BASTION__.loadReplayFromUrl(...)`.
   - Les snapshots formels utilisent `SaveSourceScreenshot` côté OBS (zéro blocage de la boucle WebGL2).
   - L'analyse audio post-record passe `-vn` à `ffmpeg -af volumedetect` pour éviter de décoder les frames H.264 : **`~95 s` → `319 ms`** sur une campagne de 4m17s (`~298×` plus rapide).
5. **Anti-saccades & robustesse (`CQP 24`, `1:1`, `SNAPSHOTS=0`, `SIGINT`)** :
   - Sur écran laptop `16:10` (`1920×1200`), `--fullscreen` imposait `+11 %` de pixels WebGL2 et un rescale bicubic GPU côté OBS ; combiné à la boucle rate-control `VA-API VBR` sur le Secteur 3 (jungle), `gpu_encode_frame` montait à `35–52 ms` (`oSkip=1333`). Passer par défaut à `RATE_CONTROL=cqp` (`QP=24`) + `FULLSCREEN=0` (`1920×1080` exact `1:1`) + `SNAPSHOTS=0` (évite les pics `SaveSourceScreenshot` en cours de capture ; miniature extraite post-encodage par `ffmpeg -ss`) réduit les drops S2+S3 de `~1220` à `5` (`-99.6 %`).
   - `recordReplayTarget()` intercepte `SIGINT`/`SIGTERM` pour arrêter proprement OBS, fermer Chrome, décharger le sink PipeWire et supprimer tout `.mkv` partiel.
   - `task replay:youtube` (`scripts/publish_youtube.mjs`) orchestre la chaîne complète en une seule commande : pré-vérification OAuth `yutu` → capture OBS → mastering `hqdn3d + libx264` → extraction miniature → upload `yutu video insert`.

---

## 3. Pourquoi l'encodage & la compression YouTube sont difficiles sur Iron Bastion

### Le défi physique : mer GGX animée + grain filmique 60 Hz

Sans modifier le moteur graphique du jeu, la sortie WebGL2 d'Iron Bastion cumule deux motifs très coûteux en entropie vidéo :
- **Océan `ocean-ggx-v3` + écume + reflets spéculaires** couvrant ~50 % de l'écran en mouvement permanent à `60 Hz`.
- **Grain filmique procédural (`CinematicLensPass`, `uGrainIntensity = 0.048`)** qui varie à chaque frame sur l'ensemble du viewport (ciel, mer, décors).

En compression inter-frame (H.264 / VP9 / AV1), le bruit haute fréquence non corrélé d'une image à l'autre empêche la réutilisation de blocs (vecteurs de mouvement) : l'encodeur doit dépenser massivement son bitrate sur le résidu haute fréquence ou augmenter brutalement le quantizer `QP` (créant macroblocs et ringing autour du HUD et des antennes dans le ciel).

### Comparaison empirique des profils d'encodage testés (même rendu jeu)

| Profil d'encodage (workstation Intel Iris Xe) | B-frames | Débit mesuré | Poids `4m17s` | Drops OBS | CPU OBS | Qualité locale (VLC) | Comportement YouTube |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`VA-API CQP 24` (`--fullscreen 0 --snapshots 0`)** *(défaut retenu)* | `0` | `31–37 Mb/s` | `~1.0–1.2 Go` | **`0–5`** *(S2+S3)* | `2.0–3.0 %` | Très propre (`1:1`) | Master idéal avant `hqdn3d + libx264` (`task replay:youtube`) |
| **`VA-API VBR 12 000 / 16 000`** *(ancien défaut)* | `0` | `12.1–12.6 Mb/s` | `375 Mo` | `0 → 1333` *(S3 sur écran 16:10)* | `1.7–3.1 %` | Saccades S3 si VBR saturé | Remplacé par `CQP 24` (`--fullscreen 0` évite le rescale `1920×1200`) |
| **`obs_x264 CRF 18` live (`veryfast`)** | `2` | `20.0 Mb/s` | `~640 Mo` | **`oSkip=22`** | `40–49 %` | Propre mais saccadé | **À écarter** : CPU insuffisant en capture live 60 fps |
| **`VA-API CQP 18` → `libx264 medium CRF 18 -tune film`** | `2` | `26.9 Mb/s` | `~860 Mo` | `oSkip=6` *(pic disk)* | `2.5–3.9 %` | Quasi lossless | Prouve que même le meilleur H.264 demande `> 20 Mb/s` sur grain brut |
| **Upscale `2560×1440@60` (`VA-API 24 Mb/s`)** | `0` | `24.5 Mb/s` | `755 Mo` | — | — | Léger flou d'upscale | Force YouTube en **`vp09` (`itag 308`, `9.6 Mb/s`)** (propre mais lourd) |
| **`hqdn3d=1.5:1.5:4:4` + `libx264 slow/medium CRF 16`** *(retenu pour YouTube)* | **`2–3`** | `15–20 Mb/s` | ~`400–550 Mo` | **`0`** *(depuis capture VA-API)* | — | **Très propre** | **Net même en `720p60 AV1` (`av01 398`) et `1080p60`**, zéro ringing autour du HUD/ciel |

### Trois pièges YouTube identifiés empiriquement

1. **YouTube `avc1` (`itag 298` `720p60` ~`2.5–3 Mb/s`, `itag 299` `1080p60` ~`4.5–5 Mb/s`) vs `vp09` / `av01`** :
   - Même avec un master local `720p60` quasi lossless (`16.5 Mb/s`, `libx264 slow CRF 16`), YouTube en `avc1 (298)` génère du ringing autour du HUD et des antennes dans le ciel.
   - YouTube publie en différé les flux modernes **`AV1` (`av01`, `itag 398/399`)** et **`VP9` (`vp09`, `itag 302/303/308`)** — vérifiables directement en CLI via `yt-dlp -F <url>`.
2. **Extensions navigateur forçant H.264 (`Enhancer for YouTube` / `h264ify`)** :
   - Une extension bloquant VP9/AV1 cache totalement `1440p60`, `vp09` et `av01` dans le lecteur YouTube, donnant l'illusion d'une vidéo bloquée en `avc1` dégradé alors que les flux VP9/AV1 sont bien en ligne.
3. **Intérêt du pré-filtre temporel `hqdn3d=1.5:1.5:4:4` côté `ffmpeg` uniquement** :
   - Sans modifier le moteur graphique du jeu, un léger débruitage spatio-temporel appliqué uniquement lors de la passe d'export YouTube (`libx264 CRF 16`, B-frames) supprime le bruit haute fréquence inutile à la compression et permet au transcodeur YouTube (`AV1`/`VP9`) de préserver la netteté du HUD, du ciel et des vagues dès `720p60`.
