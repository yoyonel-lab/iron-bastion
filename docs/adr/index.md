# Registre des Décisions d'Architecture (ADR)

Ce registre consigne les décisions d'architecture structurantes d'**Iron Bastion** : contexte empirique, options évaluées, arbitrage retenu, invariants vérifiés en CI et conséquences mesurées.

| ID | Décision | Statut | Portée |
| :--- | :--- | :---: | :--- |
| [ADR-0001](./0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh.md) | GI pré-bakée bi-régime `IBGI v2` (`corridor` / `arena`), verrouillage de phase SSOT (`42 m`) & refonte Inspecteur F7 | **Accepté** | `giSystem`, `giBinary`, `giInspector`, `staticShadows`, `st4dDebugOverlay` |
| [ADR-0002](./0002-camera-director-and-boss-cinematics.md) | Camera Director SSOT (`cameraSpecs` + `cameraDirector`), cinématiques Boss C² & arbitrage multi-caméras | **Accepté** | `cameraSpecs`, `cameraDirector`, `cameraRig`, `GraphicEngine`, `photoMode`, `shadowDebugger`, `debugClock` |
| [ADR-0003](./0003-design-system-deep-flight-et-perf-dom.md) | Design System « Deep Flight » natif, transparence adaptative mobile (`MINIMAL`/`GLASS`/`SOLID`), FPS défaut & Zero-Layout-Churn DOM (`domFast`) | **Accepté** | `tokens.css`, `components.css`, `main.css`, `settings.js`, `domFast.js`, `hud.js`, `hudOverlays.js`, `pauseMenu.js`, `settingsPanel.js` |
| [ADR-0004](./0004-architecture-dual-channel-ui-moteur.md) | Architecture « Dual-Channel » UI ↔ Moteur (`SettingsStore`, `AppCommandBus`, `UiShell`, `AppController`, `ProfilerProvider`) & Verrous ESLint | **Accepté** | `settingsStore.js`, `commandBus.js`, `keyboardLayout.js`, `appController.js`, `profilerProvider.js`, `uiShell.js`, `outboxConsumer.js`, `eslint.config.mjs` |
