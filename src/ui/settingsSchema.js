// @ts-check
import { OCEAN_CLOUD_SHADOW_SPEC } from '../core/cloudBudgets.js';
import { resolveSunMode } from '../core/settingsSpecs.js';

/** Default HUD text shadow applied when HUD background opacity is translucent. */
export const HUD_TRANSLUCENT_SHADOW = '0 1px 3px rgba(4, 7, 13, 0.95), 0 0 6px rgba(4, 7, 13, 0.72)';
/**
 * Formats a normalized `[0..1]` scalar as an integer percentage string.
 * @param {number|string} v Scalar value.
 * @returns {string}
 */
export const fmtPct = (v) => `${Math.round(Number(v) * 100)}%`;
/**
 * Formats a number with 2 decimal digits.
 * @param {number|string} v Numeric value.
 * @returns {string}
 */
export const fmtFixed2 = (v) => Number(v).toFixed(2);

/**
 * Declarative slider definitions: `[slug, settingKey, formatter, flags('c'=markCustom, 't'=markThemeCustom), optionalDefault]`.
 * @type {ReadonlyArray<[string, string, (v: number) => string, string, number?]>}
 */
export const SLIDER_DEFS = [
  ['res-scale', 'resScale', (v) => `${v}%`, 'c'],
  ['ao-int', 'aoIntensity', fmtFixed2, 'c'],
  ['gi-int', 'giIntensity', fmtFixed2, 'c', 1.0],
  ['shadow-str', 'staticShadowStrength', fmtFixed2, 'c'],
  ['water-shadow-str', 'waterShadowStrength', fmtPct, '', OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault],
  ['water-swell-h', 'waterSwellHeight', fmtPct, '', 1.0],
  ['water-swell-spd', 'waterSwellSpeed', (v) => `${Number(v).toFixed(2)}x`, '', 1.0],
  ['water-swell-foam', 'waterSwellFoam', fmtPct, '', 1.0],
  ['bloom-str', 'bloomStr', fmtFixed2, 'c'],
  ['exposure', 'exposure', fmtFixed2, 'c'],
  ['smoke-bright', 'smokeBrightness', fmtFixed2, '', 0.4],
  ['smoke-opacity', 'smokeOpacity', fmtPct, '', 1.0],
  ['grain', 'grain', (v) => Number(v).toFixed(3), 'c'],
  ['ca', 'ca', (v) => Number(v).toFixed(4), 'c'],
  ['ibl', 'ibl', fmtFixed2, 'c'],
  ['vol-master', 'volMaster', fmtPct, 'c'],
  ['vol-sfx', 'volSfx', fmtPct, 'c'],
  ['vol-bgm', 'volBgm', fmtPct, 'c'],
  ['vol-comms', 'volComms', fmtPct, 'c'],
  ['sfx-sub', 'sfxSubGain', fmtPct, ''],
  ['sfx-rev', 'sfxReverbMix', fmtPct, ''],
  ['sfx-del', 'sfxDelayMix', fmtPct, ''],
  ['pad-stick-dz', 'gamepadStickDeadzone', fmtPct, '', 0.18],
  ['pad-trig-dz', 'gamepadTriggerDeadzone', fmtPct, '', 0.08],
  ['pad-sens', 'gamepadSensitivity', (v) => `${Number(v).toFixed(2)}x`, '', 1.0],
  ['pad-curve', 'gamepadCurve', fmtFixed2, '', 1.25],
  ['touch-scale', 'touchScale', fmtPct, ''],
  ['touch-opacity', 'touchOpacity', fmtPct, ''],
  ['hud-opacity', 'hudBgOpacity', fmtPct, 't', 0.25],
  ['ui-modal-opacity', 'uiModalOpacity', fmtPct, 't', 0.78],
  ['replay-opacity', 'replayBgOpacity', fmtPct, 't', 0.25],
];

/**
 * Declarative select definitions: `[slug, settingKey, formatter, flags, optionalDefault, optionalReader]`.
 * @type {ReadonlyArray<[string, string, (v: number) => string, string, number?, ((s: Record<string, any>) => number)?]>}
 */
export const SELECT_DEFS = [
  ['pom', 'pomMode', (v) => (v == 0 ? 'Off' : 'On'), 'c'],
  ['ao-mode', 'aoMode', (v) => ['Off', 'Baked', 'Full'][v] || 'Full', 'c'],
  ['gi-mode', 'giMode', (v) => ['Off', '1-Bounce', '2-Bounce'][v] || '2-Bounce', 'c', 2],
  [
    'gi-quality',
    'giQuality',
    (v) => (v === 1 ? 'Vertex' : 'Fragment'),
    'c',
    2,
    (s) => (s.giQuality === 1 ? 1 : 2),
  ],
  ['shadow-mode', 'staticShadowMode', (v) => ['Off', 'Fast', 'High'][v] || 'High', 'c'],
  ['water-refl', 'waterReflectionMode', (v) => ['Off', 'Planar 1/2', 'Planar Full'][v] || 'Planar Full', 'c'],
  [
    'ship-refl',
    'shipReflectionMode',
    (v) => ['Off', 'Cube 32px', 'Cube 64px 1/2', 'Cube 64px Full', 'Cube 128px'][v] || 'Cube 64px Full',
    'c',
  ],
  [
    'sun-mode',
    'sunMode',
    (v) => ['Off', 'Disc Only', 'Disc + Flare'][v] || 'Disc + Flare',
    'c',
    2,
    resolveSunMode,
  ],
  ['bloom-res', 'bloomDiv', (v) => `1/${v}`, 'c'],
  ['fps-floor', 'fpsFloor', (v) => (v == 0 ? 'Off' : `>=${v}`), 'c'],
  ['fps-cap', 'fpsCap', (v) => (v == 0 ? 'Native' : `${v} Hz`), ''],
  ['aud-voices', 'audioMaxVoices', (v) => String(v), ''],
];

/**
 * Declarative Settings Drawer section schemas mounted into `[data-settings-mount]` slots.
 * Row micro-syntax: `sl|...`, `sel|...`, `tog|...`, `seg|...`, `btns|...`, or special object descriptors.
 * @type {Record<string, Array<string|Record<string, any>>>}
 */
export const SETTINGS_SECTIONS = {
  graphics: [
    'sl|res-scale|RESOLUTION SCALE|65,150,5,100,100%|Internal render — direct FPS impact',
    'seg|DPR CAP|DPR Cap|1.0;1.35*;1.75;native:Native|data-setting=dprCap;data-custom=1|Pixel density ceiling',
    'seg|ANTI-ALIASING (MSAA)|Anti-Aliasing MSAA|0:Off*;2:2×;4:4×|data-setting=msaa;data-type=int;data-rebuild=1;data-custom=1|Edge smoothing',
    'tog|FXAA 3.11 (FUSED)|Fused FXAA 3.11|id=tog-fxaa;data-setting-bool=fxaa;data-custom=1|HDR-safe post-FX edge smoothing — 0 extra FBO / 0 KB VRAM',
    'tog|SPECULAR AA|Screen-Space Specular AA|id=tog-specular-aa;data-setting-bool=specularAA;data-custom=1|Normal-variance GGX roughness clamping — kills ocean & metal shimmer',
    'sl|ao-int|AMBIENT OCCLUSION|0,1.50,0.05,1.00,1.00|Contact shadow intensity — depth under structures',
    'tog|GLOBAL ILLUMINATION|Global Illumination|id=tog-gi-enabled|2-bounce light bounce — costly on mobile|last;descId=pause-gi-desc',
    {
      details: 'ADVANCED GRAPHICS & POST-FX',
      rows: [
        'sel|pom|PARALLAX RELIEF|0:Off (Normals);1:6+1 Steep Relief|0,Off',
        'sel|ao-mode|AO MODE|0:Off;1:Baked (Material + Vertex);2:Full (Baked + Contact)|2,Full',
        'sel|gi-mode|GI BOUNCES|0:Off (Flat Hemi);1:1-Bounce (BVH);2:2-Bounce (Multi)|2,2-Bounce',
        'sel|gi-quality|GI QUALITY|1:Vertex (Fast);2:Fragment (4-Fetch 3D)|1,Vertex',
        'sl|gi-int|GI INTENSITY|0,2.00,0.05,1.00,1.00',
        'sel|shadow-mode|STATIC SHADOWS|0:Off;1:Fast (1-tap);2:High (PCF 4-taps)|2,High',
        'sl|shadow-str|SHADOW STRENGTH|0,1.00,0.05,0.72,0.72',
        'sl|water-shadow-str|WATER SHADOWS|0,1.00,0.05,0.60,60%',
        'sel|water-refl|WATER REFLECTIONS|0:Off (IBL + SSS);1:Planar 1/2-Rate;2:Planar Full|2,Planar Full',
        'sl|water-swell-h|WAVE HEIGHT (S1/S2)|0,2.00,0.05,1.00,100%',
        'sl|water-swell-spd|WAVE SPEED|0,2.00,0.05,1.00,1.00x',
        'sl|water-swell-foam|WAVE WHITECAPS|0,2.00,0.05,1.00,100%',
        'sel|ship-refl|SHIP REFLECTIONS|0:Off (Static IBL);1:Cube 32px (Eco);2:Cube 64px (1/2-Rate);3:Cube 64px (Full);4:Cube 128px (Ultra)|3,Cube 64px (Full)',
        'sel|sun-mode|SUN OPTICS|0:Off (Sky Halo Only);1:Disc Only;2:Disc + Flare|2,Disc + Flare',
        'sl|bloom-str|BLOOM STRENGTH|0,0.60,0.02,0.26,0.26',
        'sel|bloom-res|BLOOM RESOLUTION|2:1/2 (Ultra);4:1/4 (Fast);8:1/8 (Mobile)|4,1/4',
        'sl|exposure|EXPOSURE|0.75,1.30,0.01,1.00,1.00',
        'sl|smoke-bright|SMOKE BRIGHTNESS|0.05,0.95,0.01,0.40,0.40',
        'sl|smoke-opacity|SMOKE OPACITY|0.25,1.40,0.05,1.00,100%',
        'sl|grain|FILM GRAIN|0,0.09,0.002,0.048,0.048',
        'sl|ca|CHROMATIC ABERRATION|0,0.0030,0.0002,0.0012,0.0012',
        'sl|ibl|AMBIENT SKY LIGHT|0,1.0,0.02,0.62,0.62',
        'sel|fps-floor|AUTO-FPS TARGET|0:Off;60:>= 60 FPS;90:>= 90 FPS;120:>= 120 FPS|60,>=60',
        'sel|fps-cap|FPS CAP (THERMAL)|0:Native (rAF);60:60 Hz (Eco);90:90 Hz;120:120 Hz|0,Native|last',
      ],
    },
  ],
  controls: [
    'btns|CONTROLS SHOWCASE|Star Wing flight schematic — live Keyboard/Mouse, Gamepad & Touch guide|btn-open-controls-showcase,chip cy bf-chip-btn,OPEN CONTROLS GUIDE,Open interactive Keyboard / Gamepad / Touch visual diagram|single',
    'btns|AIM MODE|Toggle between keyboard steering and mouse reticle aim [M]|input-mode-pill,chip cy bf-chip-btn,MODE: KEYBOARD,Press M to toggle|single',
    'tog|HAPTIC FEEDBACK|Haptic Feedback|data-setting-bool=haptics|Gamepad rumble and mobile vibration on impacts',
    { keyRemap: true },
    'sl|pad-stick-dz|GAMEPAD STICK DEADZONE|0.05,0.35,0.01,0.18,18%|Radial stick deadzone — increase to eliminate drift on aging DS2/DS4 pads',
    'sl|pad-trig-dz|GAMEPAD TRIGGER DEADZONE|0.02,0.30,0.01,0.08,8%|L2/R2 (LT/RT) analog activation threshold for boost & brake',
    'sl|pad-sens|GAMEPAD SENSITIVITY|0.50,1.60,0.05,1.00,1.00x|Stick steering gain multiplier',
    'sl|pad-curve|GAMEPAD RESPONSE CURVE|0.80,2.20,0.05,1.25,1.25|Exponent (1.00 = linear, >1.25 = finer center precision)',
    'btns|GAMEPAD TUNING|Restore default deadzone (18% / 8%), sensitivity (1.00x) and curve (1.25)|btn-reset-gamepad-tuning,chip bf-chip-btn,RESET GAMEPAD,Reset gamepad deadzone & curve defaults|single',
    'tog|TOUCH AUTO-FIRE|Touch Auto-Fire|data-setting-bool=autoFire|Hold FIRE to lock homing missiles on touch screens',
    'seg|TOUCH HANDEDNESS|Touch Handedness|false:Right*;true:Left|data-setting=touchLeftHanded;data-type=bool|Virtual flight stick side on touch screens',
    'sl|touch-scale|TOUCH CONTROL SIZE|0.7,1.4,0.05,1,100%|Virtual stick & button scale',
    'sl|touch-opacity|TOUCH OPACITY|0.3,1,0.05,0.75,75%|Transparency of on-screen flight buttons',
    { flightRef: true },
    { gamepadGuide: true },
  ],
  audio: [
    'btns|AUDIO CHANNELS|Quick mute toggles for music [N] and sound effects [V]|bgm-pill,chip cy bf-chip-btn,BGM: ON,Press N to toggle music;sfx-pill,chip cy bf-chip-btn,SFX: ON,Press V to toggle SFX|p-ctrl-inline',
    'sl|vol-master|MASTER VOLUME|0,1,0.02,0.80,80%|Overall audio output level',
    'sl|vol-bgm|MUSIC (BGM)|0,1,0.02,0.65,65%|Orchestral soundtrack — automatically ducks to 30% in pause',
    'sl|vol-sfx|WEAPONS & SFX|0,1,0.02,0.85,85%|Lasers, explosions, impacts and engine thrusters',
    'sl|vol-comms|SQUADRON COMMS|0,1,0.02,0.90,90%|Wingman radio chirps and alerts',
    'tog|3D SPATIAL AUDIO|3D Spatial Audio|data-setting-bool=audioSpatial|Distance filtering and stereo depth cues',
    'tog|EXPLOSION DUCKING|Explosion Ducking|data-setting-bool=audioDucking|Briefly dips music during heavy impacts and radio comms|last',
    { setRow: ['Orchestral BGM (FluidR3)', 'bgmOrchestral'] },
    {
      details: 'ADVANCED MIXER',
      rows: [
        'sl|sfx-sub|SUB-BASS PUNCH|0,1.5,0.05,0.95,95%',
        'sl|sfx-rev|SPACE REVERB|0,0.5,0.02,0.22,22%',
        'sl|sfx-del|STEREO DELAY|0,0.4,0.02,0.14,14%',
        'sel|aud-voices|MAX SFX VOICES|16:16 (Low CPU);32:32 (Default);48:48 (High);64:64 (Unrestricted)|32,32|last',
      ],
    },
  ],
  ship: [
    { liveries: true },
    'seg|HULL MATERIAL FINISH|Hull Material Finish|MATTE:Matte;SATIN:Satin*;METALLIC:Metallic|data-setting=shipFinish;data-type=str|Surface roughness, metalness & IBL specular reflection',
    { colors: true },
  ],
  'system-top': [
    'seg|INTERFACE STYLE|Interface Style|MINIMAL:Minimal;GLASS:Glass*;SOLID:Solid|data-setting=hudStyle;data-type=theme|Live CSS surface preset for HUD, menus & backdrop blur',
    'seg|UI SCALE|UI Scale|0.9:90%;1:100%*;1.1:110%|data-setting=uiScale;data-type=float|Global interface scale for HUD, menus & replay bar',
    'sl|hud-opacity|HUD & TOUCH BACKGROUND|0,1,0.05,0.25,25%|Background opacity of all in-game HUD panels, comms & touch buttons (0% = clear outline)',
    'sl|ui-modal-opacity|MENU & MODAL OPACITY|0.35,1,0.05,0.78,78%|Pause, briefing & mission report panel transparency',
    'sl|replay-opacity|REPLAY PLAYER BACKGROUND|0,0.95,0.05,0.25,25%|Replay bar opacity — translucent by default to keep scene visible on mobile',
    'tog|GLASS BLUR|Glass Blur|data-setting-bool=uiBlur;data-theme-custom=1|Frosted backdrop blur on HUD & menus — off saves mobile GPU',
    'tog|REDUCE MOTION|Reduce Motion|id=tog-reduce-motion;data-setting-bool=reduceMotion|Disables scanlines, shimmer, decorative pulses & non-essential transitions',
    'tog|FPS COUNTER|FPS Counter|data-setting-bool=showFps|Live frame rate & frame time badge in top-right HUD',
    'tog|ANONYMOUS PERF TELEMETRY|Anonymous Performance Telemetry|data-setting-bool=telemetry|FPS & GPU model only — zero cookies or personal data',
    'tog|CLOUD REPLAY HISTORY|Cloud Replay History|data-setting-bool=replayCloud|Auto-archive .ibr2 runs for My Replays — opaque local token, zero IP stored',
  ],
  'system-debug': [
    'btns|DEVELOPER INSPECTORS|Live hardware profiler, ST4D hitboxes, shadow & GI views|btn-dbg-profiler,chip cy bf-chip-btn,F2 PERF,Hardware Profiler (F2);btn-dbg-st4d,chip bf-chip-btn,F4 ST4D,ST4D 3D Debug (F4);btn-dbg-analysis,chip bf-chip-btn,F5 PILOT,Pilot Pipeline (F5);btn-dbg-shadows,chip bf-chip-btn,F6 SHAD,Shadow Inspector (F6);btn-dbg-gi,chip bf-chip-btn,F7 GI,GI Inspector (F7)|debug-btn-row',
    'sel|ao-debug|AO DEBUG VIEW|0:Off (PBR Final);1:AO Buffer (Grayscale)|0,Off',
    'sel|water-debug|WATER DEBUG VIEW|0:Off (PBR Final);1:Planar Reflection Buffer;2:Penetration & Ripples|0,Off',
    'sel|ship-refl-debug|SHIP REFL DEBUG VIEW|0:Off (PBR Final);1:Mirror Chrome Isolate;2:Chrome + Cube Cross (6 Faces);3:Chrome + 3D World Cube + Cross|0,Off',
    'sel|cloud-debug|CLOUD DEBUG VIEW|0:Off (PBR Final);1:Sky & Bands (+±π Seam);2:Ocean Cloud Shadows Mask;3:Split A/B (Legacy | 2.5D)|0,Off',
    'sel|aa-debug|AA DEBUG VIEW|0:Off (Final);1:FXAA Edges (Cyan / Red);2:Split A/B (Left ON | Right OFF);3:Specular AA Variance Heatmap|0,Off',
    'sel|wireframe-debug|WIREFRAME DEBUG VIEW|0:Off (Solid);1:Wireframe (Geometry Edges)|0,Off|last',
  ],
};

/** Short display names for Arwing livery preset buttons keyed by `ARWING_LIVERIES` key.
 * @type {Readonly<Record<string, string>>}
 */
export const LIVERY_SHORT_NAMES = Object.freeze({
  CORNERIA: 'Corneria',
  STAR_WOLF: 'Star Wolf',
  STEALTH: 'Stealth',
  VALKYRIE: 'Valkyrie',
  CRIMSON_ACE: 'Crimson Ace',
  EMERALD_VIPER: 'Emerald',
});

/** Compact flight-control reminder rows rendered in Settings -> Controls. */
export const FLIGHT_REF_SPECS = Object.freeze([
  'STEER|WASD;ZQSD;ARROWS|ctrl-steer-kbd',
  'FIRE / LOCK|LMB;J;RMB hold|ctrl-fire-kbd',
  'BANK / ROLL|Q;E;×2|ctrl-roll-kbd',
  'BOOST / BRAKE|SPACE;C|ctrl-boost-kbd',
  'NOVA / COMMS|B;L;X|ctrl-nova-kbd',
  'PHOTO / PAUSE|P;ESC|ctrl-photo-kbd',
  'GAMEPAD|A B X Y;LB RB LT RT;VIEW / MENU|ctrl-gamepad-ref|wide',
]);

/**
 * Editable Arwing paint & canopy zones: `[slug, settingKey, label, defaultHex]`.
 * @type {ReadonlyArray<[string, string, string, string]>}
 */
export const SHIP_COLOR_ZONES = Object.freeze([
  ['primary', 'shipPrimary', 'PRIMARY HULL', '#eef3fa'],
  ['secondary', 'shipSecondary', 'G-DIFFUSERS', '#1640c4'],
  ['accent', 'shipAccent', 'WINGTIPS', '#ffd800'],
  ['trim', 'shipTrim', 'SQUADRON TRIM', '#e61e2a'],
  ['canopy', 'shipCanopy', 'CANOPY TINT', '#081a38'],
]);

/**
 * Lookup map from Arwing paint setting key (e.g. `'shipPrimary'`) to human-readable zone title.
 * @type {Readonly<Record<string, string>>}
 */
export const SHIP_ZONE_LABEL = Object.freeze(
  Object.fromEntries(SHIP_COLOR_ZONES.map(([, key, lbl]) => [key, lbl]))
);

/**
 * HSL slider specifications: `[channel, label, min, max, gamepadStep, unit]`.
 * @type {ReadonlyArray<['h'|'s'|'l', string, string, string, string, string]>}
 */
export const SHIP_HSL_SLIDERS = Object.freeze([
  ['h', 'HUE', '0', '360', '5', '°'],
  ['s', 'SAT', '0', '100', '2', '%'],
  ['l', 'LIGHT', '0', '100', '2', '%'],
]);
