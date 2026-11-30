# Comment capturer avec OBS Studio et publier sur YouTube (`yutu`)

Ce guide opérationnel explique pas à pas comment **enregistrer des replays 100 % ou des runs live en `1080p60`** avec l'instrumentation **OBS Studio**, préparer un master propre pour **YouTube**, puis configurer **Google Cloud OAuth 2.0 + `yutu`** pour publier et gérer les vidéos en ligne de commande (sans fuite de secrets).

> Pour comprendre l'architecture interne, les approches qui ont échoué (`captureScreenshot`, `startScreencast`, `tabCapture`, `Xvfb`) et les compromis d'encodage H.264 / VP9 / AV1, consulter l'explication dédiée [Capture OBS Studio, Encodage Vidéo & Compression YouTube](../explanation/encodage-video-obs-et-youtube.md).

---

## 1. Prérequis système & diagnostic (`task obs:check`)

Sur workstation Linux X11 + PipeWire (accélération Intel VA-API ou fallback `x264`), vérifiez que tous les binaires requis sont présents :

```sh
task obs:check
```

Sortie attendue : `"ok": true`, `"missing": []` avec :
- `obs` (`OBS Studio >= 28` avec `obs-websocket v5` intégré)
- `ffmpeg` et `ffprobe` (privilégier le build système `/usr/bin/ffmpeg` avec support VA-API)
- `xdotool`, `xprop`, `xwininfo` (ciblage `Xcomposite` et mode arrière-plan)
- `pactl` (création du sink virtuel PipeWire isolé)
- `DISPLAY` X11 actif et `/dev/dri/by-path/*-render` (ou `/dev/dri/renderD128`) pour VA-API

> [!NOTE]
> L'instrumentation génère un `XDG_CONFIG_HOME` éphémère à chaque run : votre configuration personnelle `~/.config/obs-studio/` n'est **jamais** lue ni modifiée.

---

## 2. Capturer un replay 100 % ou un run live via OBS Studio

### Chaîne complète en 1 commande (`task replay:youtube`)

Une fois `yutu` configuré (section 4 ci-dessous), une seule commande enchaîne capture `1080p60` (`VA-API CQP 24`, sans rescale `16:10`), mastering YouTube (`hqdn3d + libx264 CRF 16`), extraction miniature `< 2 Mo` et upload `yutu` avec titre/description générés automatiquement :

```sh
# Chaîne complète : record OBS -> compression YouTube -> miniature -> upload YouTube (non répertorié)
task replay:youtube TARGET=campaign

# Variantes utiles
task replay:youtube TARGET=campaign PRIVACY=public               # publier directement en public
task replay:youtube TARGET=campaign SKIP_RECORD=1                # réutiliser artifacts/replays/campaign.mp4 existant
task replay:youtube TARGET=campaign SKIP_RECORD=1 DRY_RUN=1      # préparer + vérifier auth yutu sans uploader
```

### Replay automatisé en arrière-plan (`task replay:video`)

```sh
# Replay Secteur 1 (1920x1080 @ 60fps CFR, VA-API CQP 24, 1:1 sans rescale, audio isolé, arrière-plan)
task replay:video TARGET=sector1

# Campagne complète (3 secteurs + 3 boss, ~4 min 26 s wall, 0 focus volé)
task replay:video TARGET=campaign

# Variantes utiles
task replay:video TARGET=sector1 ANALYSIS=1           # avec overlay d'analyse SF6 F5
task replay:video TARGET=sector1 MONITOR_AUDIO=1      # écouter le jeu au casque pendant le record
task replay:video TARGET=sector1 BACKGROUND=0         # garder la fenêtre devant
task replay:video TARGET=sector1 RATE_CONTROL=vbr BITRATE=12000 MAXRATE=16000
task replay:video TARGET=sector1 SNAPSHOTS=1          # activer les 4 PNG SaveSourceScreenshot en cours de record
```

Ce que fait la tâche automatiquement :
1. Démarre `./scripts/serve.sh` (`Cache-Control: no-store`, ISO `task play`).
2. Crée un sink PipeWire dédié (`iron_bastion_rec_<pid>`) et lance Chrome `--app` avec `PULSE_SINK` + `PULSE_PROP=application.name=IronBastionRec` (volume forcé à `100 %`, zéro micro, zéro notification desktop).
3. Attend la fin de précompilation GPU Wave-2 (`wave2CompileEndMs`) avant de lancer l'enregistrement.
4. Abaisse la fenêtre Chrome derrière votre fenêtre active (`BACKGROUND=1` par défaut) et capture via `xcomposite_input` en GPU zero-copy.
5. Déclenche le replay à la Frame 0 exacte (`loadReplayFromUrl`), capture 4 PNG de contrôle formel via `SaveSourceScreenshot`, vérifie la parité `0-diff` sur les 12 métriques gameplay, remuxe `.mkv → .mp4 +faststart` sans ré-encodage, et valide `ffprobe` + `volumedetect -vn`.

### Run manuel / démo libre (`task record:run`)

```sh
# Session libre (écoute casque activée par défaut, arrêt à la fermeture de la fenêtre ou Ctrl+C)
task record:run NAME=demo-live

# Capturer l'inspecteur d'intro Boss ou le mode Debug Ambient Occlusion
task record:run NAME=boss-reveal QUERY="reveal=1"
task record:run NAME=ao-debug QUERY="aoDebug=1"
```

---

## 3. Préparer un master optimisé pour YouTube (`hqdn3d` + `libx264`)

Sans rien modifier au moteur graphique du jeu, un pré-filtrage temporel léger (`hqdn3d`) suivi d'un encodage `libx264` à B-frames (`CRF 16`) limite fortement le ringing et les macroblocs imposés par la re-compression YouTube (`720p60` et `1080p60`) :

```sh
# Export YouTube 1080p60 (pré-filtre temporel léger + x264 High, 3 B-frames, audio copié sans perte)
/usr/bin/ffmpeg -y -i artifacts/replays/campaign.mp4 \
  -vf "hqdn3d=1.5:1.5:4:4" \
  -c:v libx264 -preset medium -crf 16 -pix_fmt yuv420p -g 120 -bf 3 \
  -color_primaries bt709 -color_trc bt709 -colorspace bt709 \
  -c:a copy -movflags +faststart \
  artifacts/replays/campaign_youtube_1080p60.mp4

# Générer une miniature JPEG (< 2 Mo, limite YouTube) depuis un snapshot PNG OBS
/usr/bin/ffmpeg -y -i artifacts/replays/frames/campaign_03_boss.png \
  -q:v 2 artifacts/replays/frames/campaign_thumb.jpg
```

---

## 4. Configurer Google Cloud OAuth 2.0 & `yutu` (1 seule fois)

### Étape 1 — Installer `yutu`

```sh
brew install yutu
mkdir -p ~/.config/yutu
```

### Étape 2 — Créer le projet & l'identifiant OAuth dans Google Cloud Console

Connectez-vous à Google Cloud Console avec le compte propriétaire de votre chaîne YouTube :

1. **Créer le projet** (`console.cloud.google.com/projectcreate`) :
   - Choisir un nom (ex. `yutu-youtube`) et laisser **Organisation : Aucune organisation** → **Créer**.
   - Vérifier dans le sélecteur en haut à gauche que ce nouveau projet est bien sélectionné avant les étapes suivantes.
2. **Activer l'API YouTube Data v3** (`console.cloud.google.com/apis/library/youtube.googleapis.com`) :
   - Cliquer **Activer** (*Enable*) sur ce projet exact.
3. **Configurer l'écran de consentement OAuth** (`console.cloud.google.com/auth/overview`) :
   - **Nom de l'application** : choisir un nom neutre **sans** les mots `youtube`, `yutu` ou `google` (sinon Google rejette la création) — ex. `Iron Bastion Uploader`.
   - **Audience** : **Externe** (*External*).
   - **Adresse e-mail d'assistance & coordonnées** : votre adresse Google.
   - Dans le menu **Audience → Utilisateurs tests**, cliquer **+ Ajouter des utilisateurs** et ajouter votre adresse Google.
4. **Créer l'ID client OAuth** (`console.cloud.google.com/auth/clients/create`) :
   - Type d'application : **Application de bureau** (*Desktop app*).
   - Laisser **décochée** la case *« Utiliser ce client pour un agent basé sur l'IA »* (`yutu` utilise un flux OAuth Desktop localhost standard).
   - Cliquer **Créer** → **Télécharger le fichier JSON**.

### Étape 3 — Installer le fichier secret & authentifier `yutu`

> [!IMPORTANT]
> **`yutu` applique un bac à sable `os.OpenRoot(".")`** : les chemins passés à `-c` et `-t` doivent être **relatifs au répertoire courant** (un chemin absolu provoque `illegal base64 data at input byte 12`). Placez-vous dans `~/.config/yutu` pour `yutu auth`.

```sh
mv ~/Downloads/client_secret_*.json ~/.config/yutu/client_secret.json
chmod 600 ~/.config/yutu/client_secret.json

# Ouvre le navigateur sur localhost:8216 -> autoriser les 2 scopes YouTube -> sélectionner votre chaîne
(cd ~/.config/yutu && yutu auth -c client_secret.json -t youtube.token.json && chmod 600 youtube.token.json)
```

Lors de l'écran de consentement Google :
- Cocher les 2 permissions nécessaires : *Afficher, modifier et supprimer définitivement vos vidéos...* (`youtube.force-ssl`) et *Gérer votre compte YouTube* (`youtube`).
- La permission *Consulter la liste des membres* peut rester décochée.

> [!CAUTION]
> Ne versionnez **jamais** `client_secret.json` ni `youtube.token.json` dans le dépôt Git. Gardez-les exclusivement dans `~/.config/yutu/` en droits `0600`.

---

## 5. Uploader, inspecter et gérer les vidéos avec `yutu`

Pour exécuter `yutu` depuis la racine du dépôt (où se trouve `artifacts/replays/*.mp4`) tout en respectant le sandbox `os.OpenRoot(".")`, injectez les credentials en mémoire via Base64 :

```sh
export YUTU_CREDENTIAL="$(base64 -w0 ~/.config/yutu/client_secret.json)"
export YUTU_CACHE_TOKEN="$(base64 -w0 ~/.config/yutu/youtube.token.json)"

# 1. Vérifier la chaîne authentifiée
yutu channel list --for mine --parts snippet --output json

# 2. Uploader en non répertorié (catégorie 20 = Gaming)
# Attention : ne jamais mettre '<' ou '>' dans --title (erreur YouTube invalidTitle)
yutu video insert \
  --file "artifacts/replays/campaign_youtube_1080p60.mp4" \
  --title "Iron Bastion — 100% Campaign Replay (3 Sectors + 3 Bosses, 1080p60)" \
  --description "Full 100% Campaign replay (1920x1080 @ 60fps, WebGL2 Three.js + procedural WebAudio)." \
  --categoryId 20 \
  --privacy unlisted \
  --forKids=false \
  --tags "iron-bastion,webgl2,threejs,rail-shooter,1080p60" \
  --thumbnail "artifacts/replays/frames/campaign_thumb.jpg" \
  --output json \
  --yes

# 3. Suivre le statut de traitement YouTube (processing -> succeeded)
yutu video list --ids "<VIDEO_ID>" --parts status,processingDetails,contentDetails --output json

# 4. Vérifier tous les codecs réellement publiés par YouTube (avc1, vp09, av01)
yt-dlp -F "https://www.youtube.com/watch?v=<VIDEO_ID>"

# 5. Supprimer une vidéo de test
yutu video delete --ids "<VIDEO_ID>" --yes
```

> [!TIP]
> **Piège navigateur (extensions YouTube / `h264ify`)** : certaines extensions (*Enhancer for YouTube* avec *Force H.264/MP4*, ou *h264ify*) masquent volontairement les flux **`AV1` (`av01`)**, **`VP9` (`vp09`)** et **`1440p60`**, forçant le lecteur sur le vieux flux `avc1` très compressé. Vérifiez toujours vos uploads dans une fenêtre privée sans extension avec *Statistiques avancées* (*Stats for nerds*).
