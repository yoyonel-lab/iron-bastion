# Inspecteur 3D Interactif

Cette vue charge directement les modules source du jeu (`src/entities/*.js` et `src/graphics/textures.js`) dans un canvas **Three.js + OrbitControls** embarqué dans VitePress.

<ThreeModelViewer initial-model="arwing" :height="460" />

## Modèles disponibles

- **Arwing MK-IV** (`src/entities/ArwingRig.js`) : fuselage lofté, verrière multi-panneaux, sponsors G-Diffuser, ailes en W.
- **Escadrilles Venom & Canyon** (`src/entities/enemies.js`) : X-Foil, Frégate Crimson, Interceptor, Crawler, Gunship.
- **Bosses** (`src/entities/IronBastionBoss.js`, `src/entities/CanyonGoliathBoss.js`) : porte-avions Iron Bastion et Canyon Goliath.
