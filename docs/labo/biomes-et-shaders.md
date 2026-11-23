# Labo 3D : Biomes, Ciel Rayleigh/Mie & Océan GGX

Testez en direct le shader atmosphérique (`skyMat`), l'atlas panoramique 360° (`uHorizonTex`) et les anneaux vista 3D (`backdrop.js`), l'océan/rivière `ocean-starfox-v4` (normales 3 octaves, SSS turquoise, dentelle d'écume cellulaire Worley `oceanFoamMap`, reflets ciel/nuages Fresnel et sentier spéculaire GGX double lobe), le **double sillage V + panaches d'embruns** de l'Arwing en vol rasant (curseur *Altitude Arwing* `2.2–12 m`), le filtrage IBL (`PMREMGenerator`) et la transition de biome entre **Sector 01 (Océan Céruléen)**, **Sector 02 (Red Canyon — Rivière Turquoise & Rapides)** et **Sector 03 (Guyane Amazonie)** :

<ThreeBiomeViewer :height="420" />

> Pour l'architecture complète du pipeline WebGL2 et des ressorts analytiques, consultez [Explication : Boucle & Rendu WebGL2](../explanation/boucle-et-rendu-webgl2.md).
