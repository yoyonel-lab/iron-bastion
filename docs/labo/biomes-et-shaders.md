# Labo 3D : Biomes, Ciel Rayleigh/Mie & Océan GGX

Testez en direct le shader atmosphérique (`skyMat`), l'atlas panoramique 360° (`uHorizonTex`) et les anneaux vista 3D (`backdrop.js`), l'océan GGX (`ocean-ggx-v3`, normales Sobel bi-couches + sentier spéculaire GGX + reflets canopée Guyane), les **ombres statiques périodiques `355 m`** (`Off / On (PCF) / Masque Debug`) projetées en temps réel sur l'eau et l'Arwing, le **double sillage V + panaches d'embruns** de l'Arwing en vol rasant (curseur *Altitude Arwing* `2.2–12 m`), le filtrage IBL (`PMREMGenerator`) et la transition de biome entre **Sector 01 (Océan)**, **Sector 02 (Red Canyon)** et **Sector 03 (Guyane Amazonie)** :

<ThreeBiomeViewer :height="420" />

> Pour l'architecture complète du pipeline WebGL2, des ombres statiques `0 DC / frame`, des sillages ennemis horizontaux (`enemyWakeInst`), des gerbes d'impact 1:1 (`computeSplashProfile`, Boss S2/S3) et du mode debug physique `F4` (empreintes d'entrée dans l'eau), consultez [Explication : Boucle & Rendu WebGL2](../explanation/boucle-et-rendu-webgl2.md), [Explication : Ombres Statiques (0 DC/frame)](../explanation/static-shadows.md) et [Explication : Collisions & Debug ST4D](../explanation/collisions-et-debug-st4d.md).
