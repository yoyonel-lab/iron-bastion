# Android Game Profile Report (`iron-bastion-transitions`)

- **Schema**: `1.0.0` | **Run ID**: `2026-11-18T17-02-35-664Z_23090RA98G_iron-bastion-transitions` | **UTC**: `2026-11-18T17:02:35.664Z`
- **Device**: Xiaomi 23090RA98G (Redmi Note 13 Pro+ 5G) | Android 16 (API 36) | SoC `MT6886` | 1220x2712 @ 480dpi
- **Browser**: `com.brave.browser` (`Chrome/157.0.8103.79`) | GL: `Brave` | VSync: `120Hz` | Audio: `bt_a2dp(80), speaker(2), bt_a2dp(80)`
- **Git**: commit `c717ab2` | branch `main` | dirty `7`
- **Hardware Delta**: Bat 100%→100% (38.8°C→38.8°C) | CPU HAL 54.479°C→65.137°C | ThermalStatus 0→0 | PSS 251207KB→278703KB

| Preset | Stage | FPS (1% Low) | Frame avg/p95/max (ms) | Res | CPU Sim/Prep/Sub (ms) | Calls/Tris | Aud Lat (Base/Out ms) | Layouts | Heap |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MOBILE | 1_transition_boss_approach | 118.7 (60.2) | 8.42/8.4/25 | 588x264 | 0.38/0.17/2.88 | 73/9765 | 277 (5.3/272) | 122 | 24.82MB |
| MOBILE | 2_transition_boss_victory | 108.7 (40.2) | 9.2/16.6/25 | 588x264 | 0.38/0.14/3.43 | 112/11038 | 277 (5.3/272) | 87 | 24.48MB |
| BALANCED | 1_transition_boss_approach | 89.9 (40) | 11.13/16.7/49.8 | 1017x457 | 0.53/0.14/3.53 | 88/9793 | 269 (5.3/272) | 118 | 16.49MB |
| BALANCED | 2_transition_boss_victory | 99 (30.1) | 10.1/16.7/41.5 | 1017x457 | 0.57/0.15/3.83 | 123/11080 | 277 (5.3/272) | 92 | 17.84MB |

## Chrome Trace Normalized Buckets (2500ms, 42149 events)

```json
{
  "gpuTotalMs": 11769.86,
  "gpuSchedulerRunTaskMs": 3193.51,
  "gpuCommandBufferMs": 1541.75,
  "gpuWebGLMs": 1359.72,
  "gpuRasterMs": 76.87,
  "mainThreadTimelineMs": 3190.2,
  "animationFrameMs": 1463.8,
  "functionCallMs": 1448.42,
  "v8ExecuteMs": 3.32,
  "webaudioTotalMs": 4050.11,
  "webaudioRenderMs": 1365.56,
  "blinkMs": 79.85
}
```
