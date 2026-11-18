# Android Game Profile Report (`iron-bastion-transitions`)

- **Schema**: `1.0.0` | **Run ID**: `2026-11-18T16-44-46-103Z_23090RA98G_iron-bastion-transitions` | **UTC**: `2026-11-18T16:44:46.103Z`
- **Device**: Xiaomi 23090RA98G (Redmi Note 13 Pro+ 5G) | Android 16 (API 36) | SoC `MT6886` | 1220x2712 @ 480dpi
- **Browser**: `com.brave.browser` (`Chrome/157.0.8103.79`) | GL: `Brave` | VSync: `120Hz` | Audio: `bt_a2dp(80), speaker(2), bt_a2dp(80)`
- **Git**: commit `b17bc73` | branch `main` | dirty `16`
- **Hardware Delta**: Bat 100%→100% (37.3°C→37.3°C) | CPU HAL 49.676°C→64.418°C | ThermalStatus 0→0 | PSS 202639KB→298520KB

| Preset | Stage | FPS (1% Low) | Frame avg/p95/max (ms) | Res | CPU Sim/Prep/Sub (ms) | Calls/Tris | Aud Lat (Base/Out ms) | Layouts | Heap |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MOBILE | 1_transition_boss_approach | 118.6 (60.2) | 8.43/8.4/25 | 588x264 | 0.38/0.13/2.96 | 91/9812 | 277 (5.3/272) | 122 | 22.84MB |
| MOBILE | 2_transition_boss_victory | 109.4 (40.2) | 9.14/16.6/33.3 | 588x264 | 0.43/0.12/3.49 | 133/10987 | 269 (5.3/264) | 88 | 26.82MB |
| BALANCED | 1_transition_boss_approach | 70.5 (17.2) | 14.18/25/1013.2 | 1017x457 | 0.67/0.17/3.66 | 104/9259 | 269 (5.3/264) | 78 | 15.94MB |
| BALANCED | 2_transition_boss_victory | 97.7 (40) | 10.24/16.7/41.6 | 1017x457 | 0.5/0.14/3.78 | 138/10201 | 269 (5.3/256) | 89 | 20.55MB |

## Chrome Trace Normalized Buckets (2500ms, 42786 events)

```json
{
  "gpuTotalMs": 11595.18,
  "gpuSchedulerRunTaskMs": 3112.06,
  "gpuCommandBufferMs": 1460.41,
  "gpuWebGLMs": 1246.6,
  "gpuRasterMs": 115.25,
  "mainThreadTimelineMs": 2952.01,
  "animationFrameMs": 1373.67,
  "functionCallMs": 1355.58,
  "v8ExecuteMs": 3.93,
  "webaudioTotalMs": 4038.7,
  "webaudioRenderMs": 1362.97,
  "blinkMs": 71.74
}
```
