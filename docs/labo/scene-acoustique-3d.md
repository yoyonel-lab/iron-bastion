# Labo Audio : Scène Acoustique 3D Temps Réel

Auditionnez directement les **6 instruments orchestraux** (`PeriodicWave` et modélisation physique) et les **5 effets spatialisés 3D** tout en visualisant en WebGL2 :

- Le trajet acoustique direct (cyan) et les **4 premières réflexions pariétales** (`11 ms, 19 ms, 29 ms, 43 ms`, ambre) vers l'Arwing.
- Le filtrage passe-bas combinant **l'absorption atmosphérique ISO** et le **Pinna Shadowing**.
- Les **24 piliers spectraux FFT** pilotés par le bus `master`.

<ThreeAudioStage :height="430" />

> Pour comprendre le graphe WebAudio, les formants et l'hygiène `bindEndedDisconnect`, consultez [Explication : Moteur Audio Procédural](../explanation/moteur-audio-procedural.md).
