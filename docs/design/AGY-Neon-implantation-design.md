# IRON BASTION — Pack d'implémentation du design (maquette → jeu)

> **Complément de** `AGY-Neon-prompts.md` (P0–P7). Ce pack fait implémenter à AGY Neon
> le NOUVEAU design défini dans la maquette `iron-bastion-ui-mockup.html`.
> P2/P3/P4 du pack P sont **remplacés** par D2/D3/D5. P5 (statusStrings), P6 (a11y)
> et P7 (i18n) restent valables **après** le pack D.

## Mode opératoire (vous)

1. **Déposez les références dans le dépôt du jeu** (AGY Neon doit pouvoir les ouvrir) :
   - `docs/design/mockup.html` ← `iron-bastion-ui-mockup.html`
   - `docs/design/captures/01-briefing.png … 09-design-system.png` ← `apercu-maquette/`
   - (option) `docs/design/audit.pdf` ← l'audit UI/UX
2. **Une phase D = une session AGY Neon [High]**. Coller **D0 en tête**, puis le prompt
   de la phase. Ne passez à la phase suivante que si les CRITÈRES sont validés.
3. **Boucle de vérification imposée** à chaque session (voir bloc D-Vérif dans D0) :
   l'agent capture l'écran modifié, le compare à la capture de la maquette
   correspondante, et livre fichiers modifiés + captures avant/après + commit.
4. **Si une phase dérape**, collez : « Reviens au contexte D0. Liste ce qui est déjà
   conforme / non conforme aux CRITÈRES, corrige uniquement les écarts, ne touche à
   rien d'autre. »
5. Commits attendus : `design(d1): socle tokens`, `design(d3): hud vitals`… — un
   commit par phase, rollback facile.

---

## D0 — Contexte design (à coller en tête de CHAQUE session)

```
CONTEXTE — IMPLÉMENTATION DU DESIGN IRON BASTION

Tu implémentes le NOUVEAU design validé, défini par une maquette HTML autonome :
- RÉFÉRENCE ABSOLUE : docs/design/mockup.html (9 écrans + panneau NOTES UX + écran 09 « Système de design »)
- CIBLES VISUELLES : docs/design/captures/01..09 (rendus 1600x900 de la maquette)
- AVANT/APRÈS du jeu actuel : iron-bastion/captures/ (état v0.5.0)

CE QU'EST LA MAQUETTE : un design board. Extrais UNIQUEMENT le contenu des
<div class="frame"> (les écrans du jeu) et le panneau NOTES UX de chaque écran.
Le chrome du board (nav gauche, header, fond) ne fait PAS partie du design du jeu.

SOURCE DE VÉRITÉ DES VALEURS : le bloc :root de mockup.html (lignes 14-24).
NE JAMAIS inventer une couleur/taille absente de cette source. Écran 09 = spécification.

JEU (inchangé par rapport au contexte P0) : rail-shooter three.js/WebGL2, UI DOM
superposée au canvas : #start-screen, #hud, #pause-screen (à créer, cf. D5),
#settings-drawer, #profiler-panel, #comms-box, #boss-panel, #sector-banner,
#end-screen. Fichiers autorisés : src/ui/*, styles/main.css + styles/tokens.css
(à créer). JAMAIS src/gameplay/*, src/graphics/*, src/audio/*, src/entities/*.

CORRESPONDANCE ÉCRAN MAQUETTE → ÉLÉMENTS DU JEU :
  01 Briefing   → #start-screen
  02 HUD vol    → #hud (blocs vitals, score, comms, hints)
  03 Critique   → #hud en état dégradé (teinte rouge, bannières)
  04 Boss       → #boss-panel
  05 Transition → #sector-banner
  06 Pause/Rég. → #pause-screen + #settings-drawer
  07/08 Rapports→ #end-screen (victoire / échec)
  09 Système    → styles/tokens.css (source des valeurs)

BOUCLE DE VÉRIFICATION (obligatoire en fin de session) :
  1. Lancer le jeu en local, ouvrir l'écran concerné.
  2. Capture 1600x900 (Playwright ou manuelle) de l'écran réel.
  3. Comparaison côte à côte avec docs/design/captures/0X-*.png : écarts listés.
  4. Contraste : tout texte nouveau ≥ 4.5:1 sur son fond EFFECTIF (y compris ciel
     clair derrière les panneaux — tester le corridor plein soleil).
  5. Rapport : fichiers modifiés, critères validés/restants, 2 captures.
  6. Commit design(dx): …
  7. Tester clavier + souris + manette + viewport 390x844 avant de déclarer fini.
```

---

## D1 — Socle : tokens, polices, composants partagés

```
OBJECTIF : installer le système de design (écran 09 de la maquette) sans changer
encore aucun écran. Après D1 le jeu doit rester visuellement cohérent.

1) STYLES/TOKENS.CSS (nouveau fichier, chargé AVANT main.css) — reproduire EXACTEMENT
   le :root de mockup.html :
   --bg0:#04070D; --bg1:#0B1322; --bg2:#060B14;
   --ink:#EAF4FF; --mut:#B9C9DB; --dim:#8CA2B8;
   --panel:rgba(9,18,32,.88); --panel2:rgba(6,13,26,.95);
   --line:rgba(140,200,255,.18); --line2:rgba(140,200,255,.32);
   --cyan:#38D6FF; --cyan2:#8DEBFF; --green:#3BE8A8; --amber:#FFB020;
   --red:#FF4D5E; --hostile:#FF7A3D;
   Polices : Chakra Petch (display/labels), Barlow (corps), Share Tech Mono
   (chiffres) — import Google Fonts + font-display:swap + fallbacks système
   ('Segoe UI', ui-monospace). Les chiffres HUD passent en mono tabulaire.

2) MIGRATION DES VARIABLES EXISTANTES (styles/main.css) — pointer les anciens noms
   vers les nouveaux tokens pour ne pas casser les 185 règles :
   --slate-bg → var(--panel) ; --slate-border → var(--line) ; --cyan → #38D6FF ;
   --emerald → var(--green) ; --amber → #FFB020 ; --crimson → var(--red) ;
   --text-main → var(--ink) ; --text-dim → var(--mut) (éclaircie : corrige le
   contraste). --cobalt conservé seulement si un radar est implémenté (D3), sinon
   retiré proprement.

3) COMPOSANTS PARTAGÉS (nouveau styles/components.css, classes non appliquées
   encore) — valeurs exactes de l'écran 09 :
   - .cut : chamfer 14px → clip-path:polygon(var(--cut) 0,100% 0,100% calc(100% -
     var(--cut)),calc(100% - var(--cut)) 100%,0 100%,0 var(--cut)) ;
     fond var(--panel), hairline inset 1px var(--line), blur 6px.
   - variante .cut.strong : fond var(--panel2), opacité 0.95 (cartes modales).
   - .btn : chamfer 10px, même clip-path à 10px, gradient cyan, glow 22px à 35%.
   - .btn.ghost : fond sombre translucide + inset var(--line2).
   - .bar : hauteur 9px, piste rgba(255,255,255,.07), remplissage gradient
     (cyan / fuel ambré / hp vert / low rouge pulsant), variante .seg avec
     repeating-linear-gradient(90deg,transparent 0 calc(10% - 3px),
     rgba(4,10,18,.9) calc(10% - 3px) 10%).
   - .chip (safe/warn/crit/hostile) : 10px Chakra Petch uppercase, letter-spacing
     .12em, bordure 1px de la couleur, pastille 6px.
   - kbd : mono 11px, fond rgba(140,200,255,.10), bordure var(--line), radius 3px.
   - Échelle d'espacement : 4/8/12/16/24/32px uniquement.
   - GLOW : réservé aux états (menaces, verrouillage, CTA) — jamais sur du texte
     passif ; jamais de drop-shadow grise.

4) INTERDITS : nouvelle couleur hors tokens ; framework CSS ; librairie externe ;
   toucher aux écrans (ce sera D2+).

CRITÈRES : le jeu démarre, tous les écrans actuels fonctionnent, aucun texte n'est
devenu moins lisible (le passage --text-dim → --mut AMÉLIORE les ratios) ; tokens.css
contient valeurs identiques au :root de la maquette ; comparaison avant/après fournie.
```

---

## D2 — Écran titre « Briefing & lancement » (maquette 01)

```
OBJECTIF : reconstruire #start-screen selon la maquette écran 01 — lis les NOTES UX
du panneau droit de cet écran dans mockup.html avant de coder.

STRUCTURE (2 colonnes sur fond du jeu vivant, panneau gauche opacité .88) :
  - Colonne gauche : carte briefing .cut.strong — sur-titre « CORNERIA DEFENSE
    FORCE // OPÉRATION IRON BASTION » (label --mut), titre « IRON BASTION »
    (Chakra Petch 700, letter-spacing .12em) + « ARWING MK-IV » (--dim),
    bloc mission active (« MISSION BRIEFING · SECTOR 01 », titre CORRIDOR RUN,
    2 lignes de pitch en Barlow), CTA principal « LANCER LA MISSION [ENTRÉE] »
    + note secondaire « LAST RUN · FAILED — RETRY THE CORRIDOR ».
  - Carte « CONTROL SCHEME » à droite : table 2 colonnes (labels --mut, touches
    en kbd mono alignées droite), rangées : FLIGHT STICK, AIM, FIRE/HOMING,
    BARREL ROLL, BOOST/BRAKE, NOVA BOMB, PHOTO DRIFT, GAMEPAD — 1 ligne/action,
    aucune tronquée (cf. P2 si besoin).
  - Rangée de cartes secteur sous le briefing : SECTOR 01 CORRIDOR (état
    ACCOMPLI + points de progression), 02 RED CANYON, 03 GUIANA AMAZON —
    cartes .cut 190x74 environ, hover visible, clic = lance la mission.
  - Rangée « BOSS ASSAULT — DIRECT » : chips hostiles GOLIATH / MECHA-BOA /
    IRON BASTION (couleur --hostile, kbd raccourcis).
  - Chips d'état en haut à droite de la frame : BGM ON · SFX ON · v0.5.0 GDBCCS.
  - Header du jeu conservé en overlay mais les puces/réglages au-dessus du
    calque titre (déjà corrigé par P1) et en style tokens.

RÈGLES : composition « le monde 3D reste le héros » — les panneaux couvrent le
minimum ; pas de fond plein derrière toute la frame ; utilise les classes D1
(.cut, .btn, .chip, kbd) au lieu de CSS ad hoc.

CRITÈRES : comparaison côte à côte avec captures/01-briefing.png : hiérarchie,
chamfers, espacements conformes ; tout est atteignable souris ET clavier
(1/2/3 = secteurs dans l'ordre visuel) ; 390x844 : colonnes empilées, scroll
propre, aucun débordement horizontal.
```

---

## D3 — HUD de vol & combat (maquettes 02 et 04)

```
OBJECTIF : reconstruire #hud + #boss-panel selon les maquettes 02 et 04 — lis les
NOTES UX de ces deux écrans.

BLOC VITALS (haut gauche, .cut ~260px) :
  - rangées : SHIELD // G-DIFF, TURBO BOOST, AIRFRAME — chaque ligne :
    label Chakra Petch 600 10px (--mut), barre 9px + variante .seg, valeur mono
    15px alignée droite (--ink), puce d'état (SAFE/CUTION/CRITICAL) visible
    UNIQUEMENT hors nominal (couleur = état, cf. règle d'or).
  - sous 70% : label contextuel --amber (« BOUCLIER FAIBLE ») ; sous 30% :
    --red + pulsation (seule pulsation active à l'écran).
  - ligne armes : TWIN · BOMBS ●●● (pips ambrés 9px) + DRIFT traduit (« DÉRIVE G »).
  - SUPPRIMÉS du HUD : MODE KEYBOARD, BGM/SFX ON, badge FPS (réservés pause +
    overlay debug).
SCORE (haut droit, .cut) : « SCORE » label --mut, valeur Share Tech Mono 40px
  --ink avec glow discret 18px à 45% (glow autorisé : CTA/score actif) ;
  « MISSION CLOCK » mono 14px --mut dessous.
BANNIÈRE SECTEUR (haut centre) : « ▸ SECTOR 01 // CORRIDOR ◂ » label cyan + ligne
  d'objectif courant en dessous (--mut) — se masque après 6s (cf. P5).
COMMS (bas droite, .cut 520px min) : avatar hexagonal 34px (initiale du pilote,
  fond --cobalt si gardé sinon --cyan), nom du pilote + tag (WINGMAN/TACTICAL/
  URGENT), message Barlow 2 lignes max, « [Échap : passer] » discret —
  réutilise les exigences P5 (statusStrings, anti-troncature).
HINTS CONTEXTUELS (bas centre) : rangée de kbd/labels (« SPACE Boost · S Barrel
  roll · RMB hold = lock ») — flou/s'estompe après 20s de vol sans incident.
REPÈRES HORS CHAMP : marqueurs de bord d'écran (chevrons --hostile) pour cibles
  et objectif hors vue ; pop de score « +100 » mono 16px --cyan2 qui flotte et
  disparaît (animation transform/opacity uniquement).
BOSS (maquette 04, #boss-panel .cut pleine largeur centrée ~560px) : eyebrow
  « HOSTILE CAPITAL SHIP DETECTED » --hostile, nom « DREADNOUGHT IRON BASTION »
  Chakra Petch, barre de phase segmentée avec marqueurs de phases (0/50/100%),
  % mono à droite, « MISSION CLOCK » dessous, rangée de chips de phase
  (E-FURRETS / PS-TARGE / HS-CORE), meter « CORE BARRICADE » avec pips restants.
CRITÈRES : HUD ≤ ~12% de la surface à 1440x900 ; chiffres mono tabulaires (aucune
  largeur qui danse) ; aucune information supprimée sans être disponible ailleurs ;
  comparaison conforme aux captures 02 et 04 ; 60 FPS maintenu (aucune animation
  layout — transform/opacity seulement).
```

---

## D4 — États critiques & transition de secteur (maquettes 03 et 05)

```
OBJECTIF : états dégradés lisibles et transition de secteur cinématique — lis les
NOTES UX des écrans 03 et 05.

CRITIQUE (déclenché : bouclier ≤ 30% ou airframe ≤ 40%) :
  - teinte rouge : radial-gradient(ellipse, transparent 40%,
    rgba(180,30,45,.34) 100%) sur un calque au-dessus du canvas, sous le HUD.
  - bannière centrale .cut : « ▲ G-DIFFUSER CRITICAL — FALL BACK » (fond
    var(--panel2), bordure --red, texte --ink, icône --red) — l'action est
    dans le message (règle d'or), pas un simple signal.
  - vitals passent en CAUTION/CRITICAL (chips + barres low pulsantes),
    « OBJECTIF REPLACÉ : LE SCORE AU CENTRE » : l'objectif courant s'affiche
    sous la bannière (ex. « Atteindre la barrière du secteur — 380 m »).
  - comms pilote passe au style URGENT (avatar/bordure --red).
  - hint bas : « [É] hold — air-brake régénère le bouclier » (action + raccourci).
TRANSITION (chargement de secteur) :
  - calque .bg sombre plein écran + vignette, score garde sa position (haut
    droit) pendant la transition.
  - panneau central .cut ~600px : eyebrow « SECTOR TRANSITION » (--cyan),
    titre « SECTOR 02 » Chakra Petch 700 34px, sous-titre « RED CANYON » cyan,
    1 ligne de description Barlow (--mut), filet, « HUD REINSÉRÉ DANS 2.5 S »
    (compte à rebours mono).
  - le HUD principal est masqué pendant la transition ; réinsertion sans flash.
CRITÈRES : chaque état critique est testé en provoquant des dégâts ; contraste
vérifié sur ciel clair (le rouge rgba(180,30,45,.34) ne fait pas tomber les
textes sous 4.5:1) ; comparaison conforme aux captures 03 et 05.
```

---

## D5 — Pause, réglages & rapports de mission (maquettes 06, 07, 08)

```
OBJECTIF : portage des écrans 06/07/08 — lis leurs NOTES UX.

PAUSE (#pause-screen, maquette 06 — remplace le prompt P1 qui est incorporé ici) :
  - fond assombri + flou ; carte .cut.strong centrée ~640px ; en-tête : « PAUSED »
    Chakra Petch + chips « SECTOR 01 // CORRIDOR · 02:14 · SCORE 000500 » +
    « ESC + RESUME » à droite (--dim).
  - onglets : GRAPHICS / CONTROLS / AUDIO / SYSTEM (reprend la structure P3 :
    presets ULTRA/HIGH/BALANCED/PERF/MOBILE, libellés joueur, debug caché derrière
    ?debug=1 ou Ctrl+Maj+D).
  - contrôles : segmented (ex. preset), sliders avec valeur mono à droite,
    toggles 2 états, tout en classes D1.
  - boutons : RESUME [Échap] (primary), RESTART SECTOR (ghost), ABORT MISSION
    (danger, confirmation inline « Confirmer l'abandon ? [Q] »), chip
    FULLSCREEN [F11] en pied.
  - en pause : dt=0, volume BGM → 30% progressif, rappel des contrôles de vol.
RAPPORT VICTOIRE (#end-screen, maquette 07) : eyebrow « MISSION COMPLETE »
  (--green), titre « IRON BASTION SUNK », sous-titre 1 ligne ; médaille de rang
  (hexagone --amber, lettre A) + « RATING — ACCURACY 68% · DAMAGE TAKEN … ·
  BOMBS LOST 1 » ; rangée de 6 chips de stats (TIME/KILLS/ACCURACY/DAMAGE/
  BOMBS/SCORE — valeurs mono) ; décomposition du score (Base score, Combo bonus,
  No-hit bonus, Boss/sectors, TOTAL en cyan) en lignes mono ; boutons FLY AGAIN
  [ENTRÉE] (primary) / MISSION SELECT (ghost) / NEXT: SECTOR 02 (ghost).
RAPPORT ÉCHEC (maquette 08) : eyebrow « ARWING CRITICAL » (--red), titre
  « MISSION FAILED », sous-titre « G-Diffuser offline in Sector 01 · Score:
  000500 » ; bloc TIP (fond --panel2, bordure --cyan, icône losange) donnant un
  conseil concret lié à la mort ; 3 stats (MISSION TIME, KILLS, BEST COMBO,
  SCORE) ; boutons RETRY SECTOR 01 [ENTRÉE] / NEW RUN / MISSION SELECT.
  Le tip provient de statusStrings.js (P5) selon la cause de la mort.
CRITÈRES : aucun débordement à 1440x900 ni 390x844 (cartes scrollables) ;
pause/rapports = role="dialog" aria-modal ; Échap bascule pause/reprise ; le
timer d'objectif ne s'écoule plus en pause ; comparaison conforme aux captures
06/07/08.
```

---

## D6 — Contrôle qualité design global

```
OBJECTIF : vérifier l'ensemble contre les 9 captures et les règles d'or (écran 09).

CHECKLIST (l'agent doit cocher avec preuve/capture pour chaque point) :
  1. Côte à côte mockup/jeu pour les 9 écrans : écarts résiduels listés puis corrigés.
  2. Règles d'or écran 09 : couleur=état ; HUD ≤12% ; mono tabulaire ; une seule
     pulsation ; glow limité ; alerte = action ; debug invisible ; contraste ≥4.5:1.
  3. Contrastes re-mesurés sur fonds EFFECTIFS (ciel clair, teinte rouge) — script
     ou devtools, ratios consignés dans le rapport.
  4. Accessibilité : focus-visible cyan sur tout, ordre de tabulation, cibles ≥44px,
     aria sur dialogues, prefers-reduced-motion (pulsations/onde désactivées).
  5. Parcours complets : titre→mission→pause→reprise→fin victoire→fin échec→retry,
     au clavier seul ; manette ; 390x844.
  6. Perf : pas d'animation de layout ; FPS stables ; test reduced-motion.
  7. Nettoyage : CSS mort supprimé, aucun style inline résiduel issu du portage,
     variables hors tokens interdites (grep de vérification fourni).
RAPPORT FINAL : tableau écran-par-écran conforme/écarts, captures finales, liste
des évolutions suggérées pour la suite (radar, photo orbit, i18n).
```

---

## Après le pack D

- **P5** (statusStrings, comms) : si non déjà intégré via D3/D5.
- **P6** (a11y approfondie) puis **P7** (i18n FR/EN).
- Évolutions hors périmètre design actuel : radar circulaire, mode photo,
  profilage F2 stylé avec les mêmes tokens.
