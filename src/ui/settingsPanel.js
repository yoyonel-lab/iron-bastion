import {
  ARWING_LIVERIES,
  SHIP_TACTICAL_SWATCHES,
  hexToHsl,
  hslToHex,
  normalizeHexColor,
} from '../core/arwingLiveries.js';
import {
  DEFAULT_KEY_BINDINGS,
  blurActiveControl,
  deriveReplaySurfaceAlphas,
  isBindableKeyCode,
  resolveSunMode,
  sanitizeUiScale,
} from '../core/settings.js';
import {
  KEY_BINDING_SPECS,
  detectAzertyLayout,
  detectKeyBindingConflicts,
  formatKeyCode,
  isAzertyLocale,
  isDefaultKeyBindings,
} from '../core/keyboardLayout.js';
import { OCEAN_CLOUD_SHADOW_SPEC } from '../core/cloudBudgets.js';
import { CMD } from '../core/commandBus.js';
import { evaluateGpuSettingsAdvice } from '../core/gpuProfile.js';
import { createLiveAnnouncer } from './a11yAnnouncer.js';

const HUD_TRANSLUCENT_SHADOW = '0 1px 3px rgba(4, 7, 13, 0.95), 0 0 6px rgba(4, 7, 13, 0.72)';
const fmtPct = (v) => `${Math.round(Number(v) * 100)}%`;
const fmtFixed2 = (v) => Number(v).toFixed(2);

// [slug, key, fmt, flags(c=markCustom,t=markThemeCustom), def]
const SLIDER_DEFS = [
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

const SELECT_DEFS = [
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

// Compact 1-line-per-row schema (tab -> spec lines):
// sl:  "sl|slug|TITLE|min,max,step,val,initLbl|desc|last?"
// sel: "sel|slug|TITLE|val:Label;...|selVal,initLbl|last?"
// tog: "tog|TITLE|aria|attrs(k=v;...)|desc|extra(last,descId=...)"
// seg: "seg|TITLE|aria|val:Label*;...|attrs(k=v;...)|desc|extra(cls=...,btnCls=...,attr=...)"
const TAB_SCHEMAS = {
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
        'sel|pom|PARALLAX RELIEF|0:Off (Normals);1:6+1 Steep Relief|1,On',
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
    'sel|aa-debug|AA DEBUG VIEW|0:Off (Final);1:FXAA Edges (Cyan / Red);2:Split A/B (Left ON | Right OFF);3:Specular AA Variance Heatmap|0,Off|last',
  ],
};

const mk = (doc, tag, cls = '', text = '', attrs = null) => {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
  return n;
};

const parseKv = (str) =>
  str
    ? Object.fromEntries(
        str
          .split(';')
          .filter(Boolean)
          .map((p) => {
            const i = p.indexOf('=');
            return i >= 0 ? [p.slice(0, i), p.slice(i + 1)] : [p, true];
          })
      )
    : {};

const mkRow = (doc, title, desc, ctrl, { last = false, forId = null, cls = '', descId = null } = {}) => {
  const row = mk(doc, 'div', `p-row${cls ? ` ${cls}` : ''}${last ? ' p-row-last' : ''}`);
  const pk = mk(doc, 'div', 'p-k');
  pk.appendChild(mk(doc, forId ? 'label' : 'span', 'lbl', title, forId ? { for: forId } : null));
  if (desc) pk.appendChild(mk(doc, 'p', '', desc, descId ? { id: descId } : null));
  row.append(pk, ctrl);
  return row;
};

const mkToggle = (doc, aria, attrs = {}) =>
  mk(doc, 'button', 'toggle on', '', {
    type: 'button',
    role: 'switch',
    'aria-checked': 'true',
    'aria-label': aria,
    ...attrs,
  });

const ROW_RENDERERS = {
  sl(doc, [, slug, title, rng, desc = '', last]) {
    const [min, max, step, value, initLbl] = rng.split(',');
    const id = `set-${slug}`;
    const w = mk(doc, 'div', 'd1-slider', '', { 'data-slider': id });
    for (const c of ['track', 'fill', 'knob']) w.appendChild(mk(doc, 'span', c, '', { 'aria-hidden': 'true' }));
    w.append(
      mk(doc, 'input', '', '', { id, type: 'range', min, max, step, value, 'aria-valuetext': initLbl }),
      mk(doc, 'span', 'pct mono', initLbl, { id: `val-${slug}` })
    );
    return mkRow(doc, title, desc, w, { forId: id, last: last === 'last' });
  },
  sel(doc, [, slug, title, opts, init, last]) {
    const [selVal, initLbl] = init.split(',');
    const id = `set-${slug}`;
    const w = mk(doc, 'div', 'p-ctrl-inline');
    const sel = mk(doc, 'select', 'd1-select', '', { id });
    for (const part of opts.split(';')) {
      const idx = part.indexOf(':');
      const v = part.slice(0, idx);
      const o = mk(doc, 'option', '', part.slice(idx + 1), { value: v });
      if (v === selVal) o.setAttribute('selected', '');
      sel.appendChild(o);
    }
    w.append(sel, mk(doc, 'span', 'mono p-val', initLbl, { id: `val-${slug}` }));
    return mkRow(doc, title, '', w, { forId: id, last: last === 'last' });
  },
  tog(doc, [, title, aria, attrStr, desc = '', extraStr]) {
    const ex = parseKv(extraStr);
    return mkRow(doc, title, desc, mkToggle(doc, aria, parseKv(attrStr)), {
      last: Boolean(ex.last),
      descId: ex.descId || null,
    });
  },
  seg(doc, [, title, aria, items, attrStr, desc = '', extraStr]) {
    const ex = parseKv(extraStr);
    const attrName = ex.attr || 'data-val';
    const btnCls = ex.btnCls || '';
    const g = mk(doc, 'div', 'seg', '', { role: 'group', 'aria-label': aria, ...parseKv(attrStr) });
    for (const raw of items.split(';')) {
      const on = raw.endsWith('*');
      const clean = on ? raw.slice(0, -1) : raw;
      const i = clean.indexOf(':');
      const [val, lbl] = i >= 0 ? [clean.slice(0, i), clean.slice(i + 1)] : [clean, clean];
      const cls = `${btnCls}${on ? (btnCls ? ' active on' : 'on') : ''}`;
      g.appendChild(mk(doc, 'button', cls, lbl, { type: 'button', [attrName]: val }));
    }
    return mkRow(doc, title, desc, g, { cls: ex.cls || '' });
  },
  btns(doc, [, title, desc, btnList, wrapCls]) {
    const btns = btnList.split(';').map((b) => {
      const [id, cls, lbl, tip] = b.split(',');
      return mk(doc, 'button', cls, lbl, { type: 'button', id, title: tip });
    });
    if (wrapCls === 'single') return mkRow(doc, title, desc, btns[0]);
    const w = mk(doc, 'div', wrapCls);
    for (const b of btns) w.appendChild(b);
    return mkRow(doc, title, desc, w);
  },
};

const renderRowStr = (doc, line) => {
  const parts = line.split('|');
  return ROW_RENDERERS[parts[0]](doc, parts);
};

function renderKeyRemap(doc) {
  const card = mk(doc, 'div', 'pause-remap-card', '', {
    id: 'ctrl-key-remap',
    'aria-label': 'Keyboard Remapping',
  });
  const head = mk(doc, 'div', 'pause-guide-head');
  const headRight = mk(doc, 'div', 'p-ctrl-inline');
  headRight.append(
    mk(doc, 'span', 'chip cy', 'QWERTY AUTO', { id: 'ctrl-kbd-layout-chip' }),
    mk(doc, 'button', 'chip bf-chip-btn', 'RESET KEYS', {
      type: 'button',
      id: 'btn-reset-keybindings',
      title: 'Restore default keyboard bindings (preserves AZERTY/QWERTY auto)',
    })
  );
  head.append(mk(doc, 'span', 'lbl small pause-ref-title', 'KEYBOARD BINDINGS (CLICK TO REMAP)'), headRight);
  const conflictBanner = mk(doc, 'div', 'remap-conflict-banner is-hidden', '', {
    id: 'ctrl-remap-conflict',
    role: 'alert',
  });
  const statusHint = mk(doc, 'div', 'remap-status is-hidden', '', {
    id: 'ctrl-remap-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const grid = mk(doc, 'div', 'remap-grid');
  for (const spec of KEY_BINDING_SPECS) {
    const btn = mk(doc, 'button', 'remap-btn', '', {
      type: 'button',
      id: `btn-remap-${spec.action}`,
      'data-remap-action': spec.action,
      'aria-pressed': 'false',
      'aria-label': `${spec.label}: ${formatKeyCode(spec.defaultCode, false)}`,
    });
    btn.append(
      mk(doc, 'span', 'remap-act', spec.label),
      mk(doc, 'kbd', 'remap-kbd', formatKeyCode(spec.defaultCode, false))
    );
    grid.appendChild(btn);
  }
  card.append(head, conflictBanner, statusHint, grid);
  return card;
}

function renderFlightRef(doc) {
  const ref = mk(doc, 'div', 'pause-flight-ref', '', { 'aria-label': 'Flight Controls Reminder' });
  const grid = mk(doc, 'div', 'pause-ref-grid');
  for (const spec of [
    'STEER|WASD;ZQSD;ARROWS|ctrl-steer-kbd',
    'FIRE / LOCK|LMB;J;RMB hold|ctrl-fire-kbd',
    'BANK / ROLL|Q;E;×2|ctrl-roll-kbd',
    'BOOST / BRAKE|SPACE;C|ctrl-boost-kbd',
    'NOVA / COMMS|B;L;X|ctrl-nova-kbd',
    'PHOTO / PAUSE|P;ESC|ctrl-photo-kbd',
    'GAMEPAD|A B X Y;LB RB LT RT;VIEW / MENU|ctrl-gamepad-ref|wide',
  ]) {
    const [k, kbds, id, wide] = spec.split('|');
    const row = mk(doc, 'div', wide ? 'pause-ref-wide' : '');
    const v = mk(doc, 'span', 'v', '', id ? { id } : null);
    for (const t of kbds.split(';')) v.appendChild(mk(doc, 'kbd', '', t));
    row.append(mk(doc, 'span', 'k', k), v);
    grid.appendChild(row);
  }
  ref.append(mk(doc, 'div', 'lbl small pause-ref-title', 'FLIGHT CONTROLS REMINDER'), grid);
  return ref;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const mkSvg = (doc, tag, attrs = null, text = '') => {
  const n = typeof doc.createElementNS === 'function' ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text) n.textContent = text;
  return n;
};

const PAD_SVG_SHAPES = [
  // L2/R2 + L1/R1 sculpted shoulders
  ['path', { d: 'M242 54 C244 43 272 43 276 54 Z', class: 'pad-trig' }],
  ['path', { d: 'M404 54 C408 43 436 43 438 54 Z', class: 'pad-trig' }],
  ['path', { d: 'M234 61 C238 52 276 52 282 59 L280 65 L234 65 Z', class: 'pad-bumper' }],
  ['path', { d: 'M398 59 C404 52 442 52 446 61 L446 65 L400 65 Z', class: 'pad-bumper' }],
  // Authentic DualShock 4 outer shell (symmetrical around x=340)
  [
    'path',
    {
      d: 'M280 60 H400 C432 60 452 72 460 100 L474 156 C480 182 464 202 442 200 C426 198 416 184 408 164 L396 144 C388 156 362 158 352 146 H328 C318 158 292 156 284 144 L272 164 C264 184 254 198 238 200 C216 202 200 182 206 156 L220 100 C228 72 248 60 280 60 Z',
      class: 'pad-body',
    },
  ],
  // Grip contour seams & face-plate divider lines
  ['path', { d: 'M206 168 C218 180 242 184 260 176', class: 'pad-seam' }],
  ['path', { d: 'M474 168 C462 180 438 184 420 176', class: 'pad-seam' }],
  [
    'path',
    { d: 'M292 60 V102 C292 106 296 109 300 109 H380 C384 109 388 106 388 102 V60', class: 'pad-touchpad' },
  ],
  ['rect', { x: 296, y: 63, width: 88, height: 42, rx: 4, class: 'pad-seam' }],
  // SHARE & OPTIONS vertical pill buttons
  ['rect', { x: 277, y: 68, width: 8, height: 15, rx: 4, class: 'pad-meta' }],
  ['rect', { x: 395, y: 68, width: 8, height: 15, rx: 4, class: 'pad-meta' }],
  // D-Pad recessed well + rounded cross
  ['circle', { cx: 254, cy: 96, r: 23, class: 'pad-well' }],
  [
    'path',
    {
      d: 'M249 79 H259 V91 H271 V101 H259 V113 H249 V101 H237 V91 H249 Z',
      class: 'pad-dpad',
    },
  ],
  // Face buttons recessed well + 4 buttons (△ ○ × □)
  ['circle', { cx: 426, cy: 96, r: 23, class: 'pad-well' }],
  ['circle', { cx: 426, cy: 79, r: 7.5, class: 'pad-face' }],
  ['circle', { cx: 443, cy: 96, r: 7.5, class: 'pad-face pad-face-amber' }],
  ['circle', { cx: 426, cy: 113, r: 7.5, class: 'pad-face pad-face-cy' }],
  ['circle', { cx: 409, cy: 96, r: 7.5, class: 'pad-face' }],
  // Left & Right analog stick double-ring collars + thumb caps
  ['circle', { cx: 300, cy: 132, r: 20, class: 'pad-well' }],
  ['circle', { cx: 300, cy: 132, r: 15, class: 'pad-stick' }],
  ['circle', { cx: 300, cy: 132, r: 9.5, class: 'pad-seam' }],
  ['circle', { cx: 380, cy: 132, r: 20, class: 'pad-well' }],
  ['circle', { cx: 380, cy: 132, r: 15, class: 'pad-stick pad-stick-dim' }],
  ['circle', { cx: 380, cy: 132, r: 9.5, class: 'pad-seam' }],
  // Speaker dots & Home button
  ['circle', { cx: 334, cy: 118, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 340, cy: 118, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 346, cy: 118, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 337, cy: 122, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 343, cy: 122, r: 1.2, class: 'pad-dot' }],
  ['circle', { cx: 340, cy: 134, r: 5.5, class: 'pad-meta' }],
];

const PAD_SVG_CALLOUTS = [
  ['M174 34 H259 V47', 166, 37, 'end', 'L1 / L2  (LB / LT)', 'Bank·Roll · Brake (binary DS2)', 'pad-k-amber'],
  ['M174 71 H277', 166, 70, 'end', 'SHARE  (VIEW)', 'Photo Mode · Hide UI', ''],
  ['M174 98 H237', 166, 101, 'end', 'D-PAD', 'Menu & Backup Steer', ''],
  ['M174 132 H290', 166, 135, 'end', 'L-STICK / L3', 'Flight Steer (DZ 18%)', 'pad-k-cy', 'pad-svg-dz-label'],
  ['M340 34 V74', 340, 17, 'middle', 'TOUCHPAD', 'Photo Mode · Hide HUD', ''],
  ['M506 34 H421 V47', 514, 37, 'start', 'R1 / R2  (RB / RT)', 'Bank·Roll · Boost (binary DS2)', 'pad-k-amber'],
  ['M506 71 H403', 514, 70, 'start', 'OPTIONS  (MENU)', 'Pause · Resume · Retry', ''],
  ['M506 98 H448', 514, 101, 'start', '× ○ □ △  (A B X Y)', 'Fire · Bomb · Lock · Comms', 'pad-k-cy'],
  ['M506 132 H390', 514, 135, 'start', 'R-STICK / R3', 'Photo Orbit · Reset View', ''],
];

function buildGamepadSvg(doc) {
  const svg = mkSvg(doc, 'svg', {
    viewBox: '0 0 680 212',
    class: 'pad-diagram-svg',
    role: 'img',
    'aria-label': 'DualShock and Xbox controller technical button layout',
  });
  for (const [tag, attrs] of PAD_SVG_SHAPES) svg.appendChild(mkSvg(doc, tag, attrs));
  for (const [x, y, glyph] of [
    [426, 82, '△'],
    [443, 99, '○'],
    [409, 99, '□'],
    [426, 116, '×'],
  ])
    svg.appendChild(mkSvg(doc, 'text', { x, y, 'text-anchor': 'middle', class: 'pad-glyph' }, glyph));
  for (const [d, x, y, anchor, keyTxt, actTxt, cls, actId] of PAD_SVG_CALLOUTS) {
    svg.appendChild(mkSvg(doc, 'path', { d, class: 'pad-leader' }));
    svg.appendChild(mkSvg(doc, 'text', { x, y, 'text-anchor': anchor, class: `pad-k ${cls}`.trim() }, keyTxt));
    const actAttrs = { x, y: anchor === 'middle' ? y + 11 : y + 13, 'text-anchor': anchor, class: 'pad-act' };
    if (actId) actAttrs.id = actId;
    svg.appendChild(mkSvg(doc, 'text', actAttrs, actTxt));
  }
  return svg;
}

const PAD_COMPAT_CARDS = [
  {
    cls: 'pad-compat-card is-native',
    title: 'NATIVE · DS4 / DUALSENSE / XBOX',
    rows: [
      ['ok', '✓', 'Auto glyphs (× ○ □ △ / A B X Y)'],
      ['ok', '✓', 'Analog L2/R2 boost & brake'],
      ['ok', '✓', 'Dual-rumble haptics active'],
    ],
  },
  {
    cls: 'pad-compat-card is-adapter',
    title: 'USB ADAPTER · DS2 / DS3 / GENERIC',
    rows: [
      ['warn', '⚠', 'Xbox glyphs shown (cosmetic)'],
      ['warn', '⚠', 'L2/R2 often binary (on/off)'],
      ['off', '✕', 'No rumble · SELECT/START OK'],
    ],
  },
];

function renderGamepadGuide(doc) {
  const wrap = mk(doc, 'div', 'pause-gamepad-guide', '', {
    id: 'ctrl-gamepad-guide',
    tabindex: '0',
    'aria-label': 'Gamepad Map and USB Adapters Compatibility',
  });
  const head = mk(doc, 'div', 'pause-guide-head');
  head.append(
    mk(doc, 'span', 'lbl small pause-ref-title', 'GAMEPAD MAP & ADAPTERS (DS2 / DS3 / DS4 / XBOX)'),
    mk(doc, 'span', 'chip amber is-hidden', 'GENERIC ADAPTER DETECTED', {
      id: 'ctrl-gamepad-adapter-hint',
      role: 'status',
    })
  );
  const grid = mk(doc, 'div', 'pad-compat-grid');
  for (const cardSpec of PAD_COMPAT_CARDS) {
    const card = mk(doc, 'div', cardSpec.cls);
    card.appendChild(mk(doc, 'div', 'pad-compat-title', cardSpec.title));
    const ul = mk(doc, 'ul', 'pad-compat-list');
    for (const [tone, icon, label] of cardSpec.rows) {
      const li = mk(doc, 'li');
      li.append(mk(doc, 'span', `pad-st is-${tone}`, icon, { 'aria-hidden': 'true' }), mk(doc, 'span', '', label));
      ul.appendChild(li);
    }
    card.appendChild(ul);
    grid.appendChild(card);
  }
  wrap.append(head, buildGamepadSvg(doc), grid);
  return wrap;
}

function renderLiveries(doc) {
  const shortNames = {
    CORNERIA: 'Corneria',
    STAR_WOLF: 'Star Wolf',
    STEALTH: 'Stealth',
    VALKYRIE: 'Valkyrie',
    CRIMSON_ACE: 'Crimson Ace',
    EMERALD_VIPER: 'Emerald',
  };
  const lGrid = mk(doc, 'div', 'livery-grid', '', { role: 'group', 'aria-label': 'Arwing Livery Preset' });
  for (const [key, liv] of Object.entries(ARWING_LIVERIES)) {
    const on = key === 'CORNERIA';
    const b = mk(doc, 'button', `livery-btn${on ? ' on' : ''}`, '', {
      type: 'button',
      'data-livery': key,
      'aria-pressed': String(on),
    });
    const sw = mk(doc, 'span', 'livery-swatches', '', { 'aria-hidden': 'true' });
    for (const hex of [liv.shipPrimary, liv.shipSecondary, liv.shipAccent]) {
      sw.appendChild(mk(doc, 'i', '', '', { style: `background: ${hex}` }));
    }
    b.append(sw, mk(doc, 'span', 'livery-name', shortNames[key] || liv.label));
    lGrid.appendChild(b);
  }
  return mkRow(
    doc,
    'ARWING LIVERY PRESET',
    'Live paint scheme & material profile — 0 rebuild, instant preview',
    lGrid,
    {
      cls: 'p-row-col',
    }
  );
}

function parseShipHexInput(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return normalizeHexColor(trimmed.startsWith('#') ? trimmed : `#${trimmed}`, null);
}

const SHIP_COLOR_ZONES = Object.freeze([
  ['primary', 'shipPrimary', 'PRIMARY HULL', '#eef3fa'],
  ['secondary', 'shipSecondary', 'G-DIFFUSERS', '#1640c4'],
  ['accent', 'shipAccent', 'WINGTIPS', '#ffd800'],
  ['trim', 'shipTrim', 'SQUADRON TRIM', '#e61e2a'],
  ['canopy', 'shipCanopy', 'CANOPY TINT', '#081a38'],
]);
const SHIP_ZONE_LABEL = Object.freeze(Object.fromEntries(SHIP_COLOR_ZONES.map(([, key, lbl]) => [key, lbl])));
const SHIP_HSL_SLIDERS = Object.freeze([
  ['h', 'HUE', '0', '360', '5', '°'],
  ['s', 'SAT', '0', '100', '2', '%'],
  ['l', 'LIGHT', '0', '100', '2', '%'],
]);

function renderShipColorEditor(doc) {
  const editor = mk(doc, 'div', 'ship-hsl-editor is-hidden', '', {
    id: 'ship-hsl-editor',
    role: 'region',
    'aria-label': 'HSL Color Editor',
    'aria-hidden': 'true',
  });
  const head = mk(doc, 'div', 'ship-hsl-head');
  head.append(
    mk(doc, 'span', 'ship-hsl-preview', '', { id: 'ship-hsl-preview', 'aria-hidden': 'true' }),
    mk(doc, 'span', 'ship-hsl-zone lbl small', 'PRIMARY HULL', { id: 'ship-hsl-zone' }),
    mk(doc, 'span', 'ship-hsl-hex mono', '#EEF3FA', { id: 'ship-hsl-hex' }),
    mk(doc, 'button', 'chip bf-chip-btn ship-hsl-close', 'DONE', {
      id: 'btn-ship-hsl-close',
      type: 'button',
      'aria-label': 'Close HSL Color Editor',
    })
  );
  const sliders = mk(doc, 'div', 'ship-hsl-sliders');
  for (const [ch, lbl, min, max, padStep, unit] of SHIP_HSL_SLIDERS) {
    const id = `set-ship-hsl-${ch}`;
    const row = mk(doc, 'div', 'ship-hsl-row');
    const slider = mk(doc, 'div', `d1-slider ship-hsl-slider ship-hsl-${ch}`, '', { 'data-slider': id });
    for (const c of ['track', 'fill', 'knob'])
      slider.appendChild(mk(doc, 'span', c, '', { 'aria-hidden': 'true' }));
    slider.append(
      mk(doc, 'input', '', '', {
        id,
        type: 'range',
        min,
        max,
        step: '1',
        value: '0',
        'data-pad-step': padStep,
        'data-hsl-ch': ch,
        'aria-label': lbl,
        'aria-valuetext': `0${unit}`,
      }),
      mk(doc, 'span', 'pct mono', `0${unit}`, { id: `val-ship-hsl-${ch}` })
    );
    row.append(mk(doc, 'label', 'ship-hsl-lbl lbl small', lbl, { for: id }), slider);
    sliders.appendChild(row);
  }
  const swatches = mk(doc, 'div', 'ship-hsl-swatches', '', {
    role: 'group',
    'aria-label': 'Tactical Paint Swatches',
  });
  for (const [hex, name] of SHIP_TACTICAL_SWATCHES) {
    const upper = hex.toUpperCase();
    swatches.appendChild(
      mk(doc, 'button', 'ship-hsl-swatch', '', {
        type: 'button',
        'data-ship-swatch': hex,
        'aria-label': `${name} (${upper})`,
        'aria-pressed': 'false',
        title: `${name} (${upper})`,
        style: `--swatch: ${hex}`,
      })
    );
  }
  editor.append(head, sliders, swatches);
  return editor;
}

function renderShipColors(doc) {
  const wrap = mk(doc, 'div', 'ship-paint-wrap');
  const cGrid = mk(doc, 'div', 'color-grid');
  for (const [slug, key, lbl, hex] of SHIP_COLOR_ZONES) {
    const id = `set-ship-${slug}`;
    const hexId = `hex-ship-${slug}`;
    const upper = hex.toUpperCase();
    const chip = mk(doc, 'div', 'color-chip');
    const meta = mk(doc, 'span', 'color-meta');
    meta.append(
      mk(doc, 'label', 'color-lbl', lbl, { for: hexId }),
      mk(doc, 'input', 'color-hex color-hex-input mono', '', {
        id: hexId,
        type: 'text',
        'data-ship-hex': key,
        value: upper,
        maxlength: '7',
        spellcheck: 'false',
        autocomplete: 'off',
        'aria-label': `${lbl} hex color`,
        'aria-invalid': 'false',
      }),
      mk(doc, 'span', 'sr-control', upper, { id: `val-ship-${slug}`, 'aria-hidden': 'true' })
    );
    chip.append(
      mk(doc, 'input', '', '', {
        id,
        type: 'color',
        'data-ship-color': key,
        value: hex,
        'aria-label': `${lbl} color picker`,
        'aria-expanded': 'false',
        'aria-controls': 'ship-hsl-editor',
      }),
      meta
    );
    cGrid.appendChild(chip);
  }
  wrap.append(cGrid, renderShipColorEditor(doc));
  return mkRow(
    doc,
    'CUSTOM PAINT & CANOPY',
    'Pick, use A/Enter for HSL sliders & swatches, or type #RRGGBB — auto-switches to Custom',
    wrap,
    {
      cls: 'p-row-col',
      last: true,
    }
  );
}

function renderSpecialItem(doc, item) {
  if (item.details) {
    const d = mk(doc, 'details', 'adv-details');
    const g = mk(doc, 'div', 'adv-grid');
    for (const r of item.rows) g.appendChild(renderRowStr(doc, r));
    d.append(mk(doc, 'summary', 'adv-summary', item.details), g);
    return d;
  }
  if (item.setRow) {
    const row = mk(doc, 'div', 'set-row');
    row.append(
      mk(doc, 'label', 'set-label', item.setRow[0]),
      mkToggle(doc, item.setRow[0], { 'data-setting-bool': item.setRow[1] })
    );
    return row;
  }
  if (item.keyRemap) return renderKeyRemap(doc);
  if (item.flightRef) return renderFlightRef(doc);
  if (item.gamepadGuide) return renderGamepadGuide(doc);
  return item.liveries ? renderLiveries(doc) : renderShipColors(doc);
}

/** Populates `[data-settings-mount]` slots in `index.html` in-place via pure DOM nodes. */
export function mountSettingsDom(doc = globalThis.document) {
  if (!doc?.querySelectorAll || typeof doc.createElement !== 'function') return 0;
  let mounted = 0;
  for (const slot of Array.from(doc.querySelectorAll('[data-settings-mount]'))) {
    const items = TAB_SCHEMAS[slot.dataset?.settingsMount];
    const parent = slot.parentNode;
    if (!items || !parent) continue;
    for (const item of items)
      parent.insertBefore(typeof item === 'string' ? renderRowStr(doc, item) : renderSpecialItem(doc, item), slot);
    parent.removeChild(slot);
    mounted++;
  }
  return mounted;
}

function setControlPair(ctrlId, valId, value, label, isRange = false) {
  const ctrl = document.getElementById(ctrlId);
  if (ctrl) {
    ctrl.value = value;
    if (isRange) ctrl.setAttribute?.('aria-valuetext', String(label));
  }
  const lbl = document.getElementById(valId);
  if (lbl) lbl.textContent = label;
}

function getControlLabel(id, fallback) {
  const lbl = typeof document.querySelector === 'function' ? document.querySelector(`label[for="${id}"]`) : null;
  return lbl?.textContent?.trim() || fallback;
}

function syncUiThemeVars(settings) {
  const rs = document.documentElement?.style;
  const hudOp = Math.max(0, Math.min(1, Number(settings.hudBgOpacity ?? 0.25)));
  const modalOp = Math.max(0.35, Math.min(1, Number(settings.uiModalOpacity ?? 0.78)));
  const repOp = Math.max(0, Math.min(0.95, Number(settings.replayBgOpacity ?? 0.25)));
  const blurOn = settings.uiBlur !== false;
  if (rs?.setProperty) {
    const rep = deriveReplaySurfaceAlphas(repOp);
    const props = [
      ['--hud-vitals-alpha', hudOp.toFixed(2)],
      ['--hud-alert-alpha', hudOp <= 0.01 ? '0.00' : Math.min(0.96, hudOp * 1.15).toFixed(2)],
      ['--hud-bg-alpha', Math.min(0.96, hudOp * 0.86).toFixed(2)],
      ['--hud-badge-alpha', Math.min(0.92, hudOp * 0.72).toFixed(2)],
      ['--hud-inset-alpha', (hudOp * 0.45).toFixed(2)],
      ['--touch-btn-bg-alpha', Math.min(0.75, hudOp * 0.9).toFixed(2)],
      ['--touch-fire-bg-alpha', Math.min(0.55, hudOp * 0.85).toFixed(2)],
      ['--touch-stick-bg-alpha', Math.min(0.45, hudOp * 0.75).toFixed(2)],
      ['--ui-modal-alpha', modalOp.toFixed(2)],
      ['--ui-panel-alpha', Math.min(0.96, modalOp * 0.85).toFixed(2)],
      ['--ui-backdrop-alpha', Math.min(0.86, modalOp * 0.66).toFixed(2)],
      ['--replay-bg-alpha', rep.bg],
      ['--replay-btn-alpha', rep.btn],
      ['--replay-popover-alpha', rep.popover],
      ['--replay-blur', blurOn && repOp > 0.05 ? '5px' : '0px'],
      ['--hud-blur', blurOn && hudOp > 0.04 ? '5px' : '0px'],
      ['--ui-blur', blurOn ? '10px' : '0px'],
      ['--ui-scale', String(sanitizeUiScale(settings.uiScale))],
      ['--hud-text-shadow', hudOp < 0.78 ? HUD_TRANSLUCENT_SHADOW : 'none'],
    ];
    for (const [k, v] of props) rs.setProperty(k, v);
  }
  document.body?.classList?.toggle('show-fps', settings.showFps !== false);
  document.body?.classList?.toggle('reduce-motion', Boolean(settings.reduceMotion));
}

function syncD1Sliders() {
  for (const wrap of document.querySelectorAll('.d1-slider')) {
    const input = wrap.querySelector('input[type="range"]');
    if (!input) continue;
    const [min, max, val] = [
      Number.parseFloat(input.min),
      Number.parseFloat(input.max),
      Number.parseFloat(input.value),
    ];
    const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    wrap.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
  }
}

const parseSettingValue = (raw, type) =>
  type === 'int'
    ? Number.parseInt(raw, 10)
    : type === 'float'
      ? Number.parseFloat(raw)
      : type === 'bool'
        ? raw === 'true'
        : raw;

function syncShipHexField(inp, upper) {
  const hexEl = inp.id ? document.getElementById(inp.id.replace('set-', 'hex-')) : null;
  if (!hexEl || document.activeElement === hexEl) return;
  if (hexEl.value !== upper) hexEl.value = upper;
  hexEl.classList?.remove?.('is-invalid');
  hexEl.setAttribute?.('aria-invalid', 'false');
}

function syncShipColorControls(settings) {
  for (const inp of document.querySelectorAll('input[data-ship-color]')) {
    const hex = settings[inp.dataset.shipColor];
    if (typeof hex !== 'string') continue;
    if (inp.value.toLowerCase() !== hex.toLowerCase()) inp.value = hex;
    const upper = hex.toUpperCase();
    const valEl = inp.id ? document.getElementById(inp.id.replace('set-', 'val-')) : null;
    if (valEl) valEl.textContent = upper;
    syncShipHexField(inp, upper);
  }
}

function syncGroupsAndToggles(settings) {
  for (const grp of document.querySelectorAll('[data-setting]')) {
    const curVal = String(settings[grp.dataset.setting]);
    for (const btn of grp.querySelectorAll('button[data-val]')) {
      const on = btn.dataset.val === curVal;
      btn.classList.toggle('on', on);
      btn.setAttribute?.('aria-pressed', String(on));
    }
  }
  for (const btn of document.querySelectorAll('[data-setting-bool]')) {
    const on = settings[btn.dataset.settingBool] !== false;
    btn.classList.toggle('on', on);
    btn.setAttribute?.('aria-checked', String(on));
  }
  const giTog = document.getElementById('tog-gi-enabled');
  if (giTog) {
    const on = (settings.giMode ?? 2) > 0;
    giTog.classList.toggle('on', on);
    giTog.setAttribute?.('aria-checked', String(on));
  }
  for (const btn of document.querySelectorAll('.livery-btn[data-livery]')) {
    const on = btn.dataset.livery === settings.shipLivery;
    btn.classList.toggle('on', on);
    btn.setAttribute?.('aria-pressed', String(on));
  }
  syncShipColorControls(settings);
}

function createShipColorEditor(settingsStore, say) {
  let open = false;
  let activeKey = null;
  let triggerEl = null;
  const hsl = { h: 0, s: 0, l: 50 };

  function syncChipStates() {
    for (const inp of document.querySelectorAll('input[data-ship-color]')) {
      const on = open && inp.dataset.shipColor === activeKey;
      inp.setAttribute?.('aria-expanded', String(on));
      inp.closest?.('.color-chip')?.classList?.toggle?.('is-editing', on);
    }
  }

  function sync(settings, { forceHsl = false } = {}) {
    if (!open || !activeKey) return;
    const editor = document.getElementById('ship-hsl-editor');
    if (!editor) return;
    const fallback = ARWING_LIVERIES.CORNERIA[activeKey] || ARWING_LIVERIES.CORNERIA.shipPrimary;
    const hex = normalizeHexColor(settings?.[activeKey], fallback);
    if (forceHsl || hslToHex(hsl.h, hsl.s, hsl.l) !== hex) {
      const parsed = hexToHsl(hex);
      hsl.h = parsed.h;
      hsl.s = parsed.s;
      hsl.l = parsed.l;
    }
    const upper = hex.toUpperCase();
    const preview = document.getElementById('ship-hsl-preview');
    if (preview?.style) preview.style.background = hex;
    const zoneEl = document.getElementById('ship-hsl-zone');
    if (zoneEl) zoneEl.textContent = SHIP_ZONE_LABEL[activeKey] || activeKey;
    const hexEl = document.getElementById('ship-hsl-hex');
    if (hexEl) hexEl.textContent = upper;
    editor.style?.setProperty?.('--hsl-h', String(hsl.h));
    editor.style?.setProperty?.('--hsl-s', `${hsl.s}%`);
    editor.style?.setProperty?.('--hsl-l', `${hsl.l}%`);
    for (const [ch, , , , , unit] of SHIP_HSL_SLIDERS) {
      setControlPair(`set-ship-hsl-${ch}`, `val-ship-hsl-${ch}`, hsl[ch], `${hsl[ch]}${unit}`, true);
    }
    for (const btn of document.querySelectorAll('.ship-hsl-swatch[data-ship-swatch]')) {
      const match = btn.dataset.shipSwatch?.toLowerCase() === hex;
      btn.classList?.toggle?.('on', match);
      btn.setAttribute?.('aria-pressed', String(match));
    }
  }

  function openFor(key, el = null, { focusSlider = true } = {}) {
    const editor = document.getElementById('ship-hsl-editor');
    if (!editor || !key) return false;
    activeKey = key;
    triggerEl = el || document.querySelector?.(`input[data-ship-color="${key}"]`) || triggerEl;
    open = true;
    editor.classList?.remove?.('is-hidden');
    editor.setAttribute?.('aria-hidden', 'false');
    syncChipStates();
    sync(settingsStore.get(), { forceHsl: true });
    syncD1Sliders();
    if (focusSlider) {
      document.getElementById('set-ship-hsl-h')?.focus?.();
      editor.scrollIntoView?.({ block: 'nearest' });
    }
    say(SHIP_ZONE_LABEL[key] || key, 'HSL editor opened');
    return true;
  }

  function close({ restoreFocus = true } = {}) {
    if (!open) return false;
    open = false;
    const editor = document.getElementById('ship-hsl-editor');
    editor?.classList?.add?.('is-hidden');
    editor?.setAttribute?.('aria-hidden', 'true');
    syncChipStates();
    const target = triggerEl;
    activeKey = null;
    if (restoreFocus && target) {
      target.focus?.();
      target.scrollIntoView?.({ block: 'nearest' });
    }
    say('HSL Color Editor', 'Closed');
    return true;
  }

  for (const [ch, lbl, , , , unit] of SHIP_HSL_SLIDERS) {
    document.getElementById(`set-ship-hsl-${ch}`)?.addEventListener('input', (e) => {
      if (!open || !activeKey) return;
      hsl[ch] = Math.round(Number.parseFloat(e.target.value) || 0);
      const hex = hslToHex(hsl.h, hsl.s, hsl.l);
      settingsStore.patch({ [activeKey]: hex }, { markShipCustom: true });
      say(`${SHIP_ZONE_LABEL[activeKey] || activeKey} ${lbl}`, `${hsl[ch]}${unit} (${hex.toUpperCase()})`);
    });
  }
  for (const btn of document.querySelectorAll('.ship-hsl-swatch[data-ship-swatch]')) {
    btn.addEventListener('click', () => {
      if (!open || !activeKey) return;
      const hex = normalizeHexColor(btn.dataset.shipSwatch, null);
      if (!hex) return;
      const parsed = hexToHsl(hex);
      hsl.h = parsed.h;
      hsl.s = parsed.s;
      hsl.l = parsed.l;
      settingsStore.patch({ [activeKey]: hex }, { markShipCustom: true });
      say(SHIP_ZONE_LABEL[activeKey] || activeKey, btn.getAttribute?.('aria-label') || hex.toUpperCase());
    });
  }
  document.getElementById('btn-ship-hsl-close')?.addEventListener('click', () => close({ restoreFocus: true }));

  return { openFor, close, sync, isOpen: () => open, getActiveKey: () => activeKey };
}

function bindShipControls(settingsStore, say) {
  const shipColorEditor = createShipColorEditor(settingsStore, say);
  for (const btn of document.querySelectorAll('.livery-btn[data-livery]')) {
    btn.addEventListener('click', () => {
      settingsStore.applyShipLiveryPreset(btn.dataset.livery);
      say('Arwing Livery', btn.textContent?.trim() || btn.dataset.livery);
    });
  }
  for (const inp of document.querySelectorAll('input[data-ship-color]')) {
    const key = inp.dataset.shipColor;
    inp.addEventListener('click', (e) => {
      if (document.body?.classList?.contains?.('gamepad-nav')) {
        e.preventDefault?.();
        shipColorEditor.openFor(key, inp);
      }
    });
    inp.addEventListener('keydown', (e) => {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault?.();
        shipColorEditor.openFor(key, inp);
      }
    });
    inp.addEventListener('input', (e) => {
      settingsStore.patch({ [key]: e.target.value }, { markShipCustom: true });
      if (shipColorEditor.isOpen() && shipColorEditor.getActiveKey() !== key) {
        shipColorEditor.openFor(key, inp, { focusSlider: false });
      }
      say(inp.getAttribute?.('aria-label') || key, String(e.target.value).toUpperCase());
    });
  }
  bindShipHexInputs(settingsStore, say);
  return shipColorEditor;
}

function bindDeclarativeControls(settingsStore, announcer) {
  const say = (label, value) => announcer?.announce?.(`${label}: ${value}`);
  for (const [slug, key, fmt, flags] of SLIDER_DEFS) {
    document.getElementById(`set-${slug}`)?.addEventListener('input', (e) => {
      const val = Number.parseFloat(e.target.value);
      settingsStore.patch(
        { [key]: val },
        { markCustom: flags.includes('c'), markThemeCustom: flags.includes('t') }
      );
      say(getControlLabel(`set-${slug}`, key), fmt(val));
    });
  }
  for (const [slug, key, fmt, flags] of SELECT_DEFS) {
    document.getElementById(`set-${slug}`)?.addEventListener('change', (e) => {
      const val = Number.parseInt(e.target.value, 10);
      settingsStore.patch({ [key]: val }, { markCustom: flags.includes('c') });
      say(getControlLabel(`set-${slug}`, key), fmt(val));
    });
  }
  for (const grp of document.querySelectorAll('[data-setting]')) {
    const { setting: key, type, custom, rebuild } = grp.dataset;
    const grpLabel = grp.getAttribute?.('aria-label') || key;
    for (const btn of grp.querySelectorAll('button[data-val]')) {
      btn.addEventListener('click', () => {
        if (type === 'theme') settingsStore.applyThemePreset(btn.dataset.val);
        else
          settingsStore.patch(
            { [key]: parseSettingValue(btn.dataset.val, type) },
            { markCustom: custom === '1', rebuildTarget: rebuild === '1' }
          );
        say(grpLabel, btn.textContent?.trim() || btn.dataset.val);
      });
    }
  }
  for (const btn of document.querySelectorAll('[data-setting-bool]')) {
    const { settingBool: key, custom, themeCustom } = btn.dataset;
    btn.addEventListener('click', () => {
      const next = settingsStore.get()[key] === false;
      settingsStore.patch({ [key]: next }, { markCustom: custom === '1', markThemeCustom: themeCustom === '1' });
      say(btn.getAttribute?.('aria-label') || key, next ? 'On' : 'Off');
    });
  }
  document.getElementById('tog-gi-enabled')?.addEventListener('click', () => {
    const next = (settingsStore.get().giMode ?? 2) > 0 ? 0 : 2;
    settingsStore.patch({ giMode: next }, { markCustom: true });
    say('Global Illumination', next > 0 ? 'On' : 'Off');
  });
  return bindShipControls(settingsStore, say);
}

function bindShipHexInputs(settingsStore, say) {
  for (const inp of document.querySelectorAll('input[data-ship-hex]')) {
    const key = inp.dataset.shipHex;
    const label = inp.getAttribute?.('aria-label') || key;
    const setInvalid = (bad) => {
      inp.classList?.toggle?.('is-invalid', bad);
      inp.setAttribute?.('aria-invalid', String(bad));
    };
    const restoreFallback = () => {
      const fallback =
        normalizeHexColor(settingsStore.get()[key], ARWING_LIVERIES.CORNERIA[key]) ||
        ARWING_LIVERIES.CORNERIA.shipPrimary;
      inp.value = fallback.toUpperCase();
      setInvalid(false);
      return fallback.toUpperCase();
    };
    inp.addEventListener('input', () => {
      const parsed = parseShipHexInput(inp.value);
      if (!parsed) return setInvalid(true);
      setInvalid(false);
      settingsStore.patch({ [key]: parsed }, { markShipCustom: true });
      say(label, parsed.toUpperCase());
    });
    const commitOrFallback = () => {
      const parsed = parseShipHexInput(inp.value);
      if (parsed) {
        inp.value = parsed.toUpperCase();
        setInvalid(false);
        return;
      }
      const restored = restoreFallback();
      say(label, `Invalid hex, restored ${restored}`);
    };
    inp.addEventListener('change', commitOrFallback);
    inp.addEventListener('blur', commitOrFallback);
  }
}

function syncGpuProfileBanner(settings, gpuProfile, effectiveMsaa, bloomMode) {
  const advice = evaluateGpuSettingsAdvice(settings, gpuProfile, { effectiveMsaa, bloomMode });
  const banner = document.getElementById('gpu-profile-banner');
  if (banner) {
    banner.classList.toggle('is-warn', advice.level === 'warn');
    const lbl = gpuProfile?.label.toUpperCase() || '';
    const arch = gpuProfile?.architecture.toUpperCase() || '';
    const badge = !gpuProfile ? 'GPU AUTO' : lbl.includes(arch) ? lbl : `${lbl} · ${arch}`;
    const pairs = [
      ['gpu-profile-badge', badge],
      ['gpu-profile-name', advice.gpuName],
      ['gpu-profile-summary', advice.summary],
      ['gpu-profile-advice', `${advice.level === 'warn' ? '⚠' : '✓'} ${advice.message}`],
    ];
    for (const [id, text] of pairs) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }
  }
  return advice;
}

const SPEC_BY_ACTION = Object.freeze(Object.fromEntries(KEY_BINDING_SPECS.map((s) => [s.action, s])));

function formatConflictSummary(conflicts, isAzerty) {
  const parts = [];
  for (const [code, actions] of Object.entries(conflicts.byCode)) {
    const names = actions.map((a) => SPEC_BY_ACTION[a]?.shortLabel || a).join(', ');
    parts.push(`${formatKeyCode(code, isAzerty)} → ${names}`);
  }
  return parts.length ? `⚠ KEY CONFLICT: ${parts.join(' · ')}` : '';
}

function syncRemapButton(btn, bindings, conflicts, capturingAction, isAzerty) {
  const action = btn.dataset.remapAction;
  const spec = SPEC_BY_ACTION[action];
  if (!spec) return;
  const isCap = capturingAction === action;
  const conflictPeers = conflicts.byAction[action] || null;
  const keyLbl = formatKeyCode(bindings[action] || spec.defaultCode, isAzerty);
  btn.classList?.toggle?.('is-capturing', isCap);
  btn.classList?.toggle?.('is-conflict', Boolean(conflictPeers));
  btn.setAttribute?.('aria-pressed', String(isCap));
  const kbd = btn.querySelector?.('.remap-kbd');
  if (kbd) kbd.textContent = isCap ? 'PRESS KEY…' : keyLbl;
  const peerNames = conflictPeers?.map((a) => SPEC_BY_ACTION[a]?.label || a).join(', ');
  const aria = isCap
    ? `${spec.label}: listening for key, press Escape to cancel`
    : peerNames
      ? `${spec.label}: ${keyLbl} (conflict with ${peerNames})`
      : `${spec.label}: ${keyLbl}`;
  btn.setAttribute?.('aria-label', aria);
  btn.title = peerNames ? `Conflict with ${peerNames}` : `Remap ${spec.label}`;
}

function createKeyRemapController(settingsStore, announcer) {
  let capturingAction = null;
  let isAzerty = isAzertyLocale(globalThis.navigator);
  const setStatus = (msg) => {
    const el = document.getElementById('ctrl-remap-status');
    if (!el) return;
    el.textContent = msg;
    el.classList?.toggle?.('is-hidden', !msg);
  };

  function syncUI(settings = settingsStore.get()) {
    const bindings = settings?.keyBindings || DEFAULT_KEY_BINDINGS;
    const conflicts = detectKeyBindingConflicts(bindings);
    const chip = document.getElementById('ctrl-kbd-layout-chip');
    if (chip) chip.textContent = isAzerty ? 'AZERTY AUTO' : 'QWERTY AUTO';
    const banner = document.getElementById('ctrl-remap-conflict');
    if (banner) {
      const msg = formatConflictSummary(conflicts, isAzerty);
      banner.textContent = msg;
      banner.classList?.toggle?.('is-hidden', !msg);
    }
    const resetBtn = document.getElementById('btn-reset-keybindings');
    resetBtn?.classList?.toggle?.('cy', !isDefaultKeyBindings(bindings));
    for (const btn of document.querySelectorAll('.remap-btn[data-remap-action]'))
      syncRemapButton(btn, bindings, conflicts, capturingAction, isAzerty);
    const dzSvg = document.getElementById('pad-svg-dz-label');
    if (dzSvg)
      dzSvg.textContent = `Flight Steer (DZ ${Math.round((settings?.gamepadStickDeadzone ?? 0.18) * 100)}%)`;
  }

  function cancelKeyCapture() {
    if (!capturingAction) return false;
    capturingAction = null;
    setStatus('');
    syncUI();
    return true;
  }

  function startCapture(action) {
    if (!SPEC_BY_ACTION[action]) return;
    if (capturingAction === action) {
      cancelKeyCapture();
      announcer?.announce?.(`${SPEC_BY_ACTION[action].label} remap cancelled`);
      return;
    }
    capturingAction = action;
    const msg = `Listening for ${SPEC_BY_ACTION[action].label} — press any key (ESC to cancel)`;
    setStatus(msg);
    syncUI();
    announcer?.announce?.(msg);
  }

  function handleCaptureKeydown(e) {
    if (!capturingAction) return false;
    e.preventDefault?.();
    e.stopPropagation?.();
    const action = capturingAction;
    const btn = document.getElementById(`btn-remap-${action}`);
    if (e.code === 'Escape') {
      cancelKeyCapture();
      btn?.focus?.();
      announcer?.announce?.('Key remap cancelled');
      return true;
    }
    if (!isBindableKeyCode(e.code, action)) {
      const msg = `${formatKeyCode(e.code, isAzerty)} is reserved — press another key or ESC to cancel`;
      setStatus(msg);
      announcer?.announce?.(msg);
      return true;
    }
    capturingAction = null;
    setStatus('');
    const cur = settingsStore.get().keyBindings || DEFAULT_KEY_BINDINGS;
    settingsStore.patch({ keyBindings: { ...cur, [action]: e.code } });
    const nextBindings = settingsStore.get().keyBindings;
    const conflicts = detectKeyBindingConflicts(nextBindings);
    const keyLbl = formatKeyCode(e.code, isAzerty);
    const peers = conflicts.byAction[action]?.map((a) => SPEC_BY_ACTION[a]?.label || a).join(', ');
    announcer?.announce?.(
      peers
        ? `${SPEC_BY_ACTION[action].label}: ${keyLbl} — conflict with ${peers}`
        : `${SPEC_BY_ACTION[action].label}: ${keyLbl}`
    );
    btn?.focus?.();
    return true;
  }

  for (const btn of document.querySelectorAll('.remap-btn[data-remap-action]')) {
    btn.addEventListener('click', () => startCapture(btn.dataset.remapAction));
  }
  document.getElementById('btn-reset-keybindings')?.addEventListener('click', () => {
    cancelKeyCapture();
    settingsStore.resetKeyBindings?.();
    announcer?.announce?.('Keyboard bindings reset to defaults');
  });
  document.getElementById('btn-reset-gamepad-tuning')?.addEventListener('click', () => {
    settingsStore.resetGamepadTuning?.();
    announcer?.announce?.('Gamepad deadzone, sensitivity and curve reset to defaults');
  });
  detectAzertyLayout(globalThis.navigator, (az) => {
    isAzerty = az;
    syncUI();
  });
  globalThis.window?.addEventListener?.('blur', cancelKeyCapture);

  return {
    syncUI,
    cancelKeyCapture,
    handleCaptureKeydown,
    isCapturingKey: () => Boolean(capturingAction),
  };
}

/** Pure UI controller for F2 Hardware Profiler & F3 Settings Drawer. */
export function initSettingsAndProfiler({
  settingsStore,
  commandBus = null,
  setAoDebug = null,
  getAoDebug = () => false,
  setWaterDebug = null,
  getWaterDebug = () => 0,
  setShipReflDebug = null,
  getShipReflDebug = () => 0,
  setCloudDebug = null,
  getCloudDebug = () => 0,
  setAaDebug = null,
  getAaDebug = () => 0,
  getGpuProfile = () => null,
  getEffectiveMsaa = () => null,
  getBloomMode = () => '',
  onSettingsOpen = null,
}) {
  mountSettingsDom(document);
  const announcer = createLiveAnnouncer(document, {
    id: 'settings-live-announcer',
    host: document.getElementById?.('settings-drawer') || document.body,
  });
  const keyRemap = createKeyRemapController(settingsStore, announcer);
  let profilerOpen = false;
  let settingsOpen = false;
  let pauseMenu = null;

  const debugSelects = [
    ['ao-debug', () => (getAoDebug() ? 1 : 0), (v) => setAoDebug?.(v === '1'), ['Off', 'Debug']],
    [
      'water-debug',
      () => Number(getWaterDebug()) || 0,
      (v) => setWaterDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Planar', 'Penetration'],
    ],
    [
      'ship-refl-debug',
      () => Number(getShipReflDebug()) || 0,
      (v) => setShipReflDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Chrome', 'Chrome + Cube', '3D Cube Cage'],
    ],
    [
      'cloud-debug',
      () => Number(getCloudDebug()) || 0,
      (v) => setCloudDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Sky & Bands', 'Ocean Shadows', 'Split A/B'],
    ],
    [
      'aa-debug',
      () => Number(getAaDebug()) || 0,
      (v) => setAaDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Edges', 'Split A/B', 'Spec Var'],
    ],
  ];

  function toggleProfiler(force) {
    profilerOpen = force !== undefined ? force : !profilerOpen;
    document.getElementById('profiler-panel')?.classList?.toggle('open', profilerOpen);
    document.body?.classList?.toggle('profiler-open', profilerOpen);
  }

  function toggleSettings(force) {
    if (pauseMenu) return (settingsOpen = pauseMenu.toggleSettings(force));
    const prev = settingsOpen;
    settingsOpen = force !== undefined ? force : !settingsOpen;
    const drawer = document.getElementById('settings-drawer');
    drawer?.classList?.toggle('open', settingsOpen);
    if (settingsOpen) {
      if (!prev) onSettingsOpen?.();
      drawer?.querySelector?.('.preset-btn, input, select')?.focus?.();
    } else {
      blurActiveControl();
    }
    return settingsOpen;
  }

  function syncSettingsUI() {
    const settings = settingsStore.get();
    for (const [slug, key, fmt, , def] of SLIDER_DEFS) {
      const raw = settings[key] ?? def ?? 0;
      setControlPair(`set-${slug}`, `val-${slug}`, raw, fmt(raw), true);
    }
    for (const [slug, key, fmt, , def, read] of SELECT_DEFS) {
      const raw = read ? read(settings) : (settings[key] ?? def ?? 0);
      setControlPair(`set-${slug}`, `val-${slug}`, String(raw), fmt(raw));
    }
    for (const [slug, get, , labels] of debugSelects) {
      const v = get();
      setControlPair(`set-${slug}`, `val-${slug}`, String(v), labels[v] || 'Off');
    }
    syncUiThemeVars(settings);
    const gpuProfile = getGpuProfile?.() ?? null;
    const advice = syncGpuProfileBanner(
      settings,
      gpuProfile,
      getEffectiveMsaa?.() ?? null,
      getBloomMode?.() ?? ''
    );
    for (const b of document.querySelectorAll('.preset-btn')) {
      const on = b.dataset.preset === settings.preset;
      b.classList.toggle('active', on);
      b.classList.toggle('on', on);
      b.classList.toggle('recommended', Boolean(gpuProfile) && b.dataset.preset === advice.recommendedPreset);
      b.setAttribute?.('aria-pressed', String(on));
    }
    syncGroupsAndToggles(settings);
    shipColorEditor?.sync?.(settings);
    syncD1Sliders();
    keyRemap.syncUI(settings);
  }

  const bindClick = (id, fn, blur = false) =>
    document.getElementById(id)?.addEventListener('click', () => {
      fn();
      if (blur) blurActiveControl();
    });
  bindClick('btn-profiler', () => toggleProfiler(), true);
  bindClick('btn-close-prof', () => toggleProfiler(false), true);
  bindClick('btn-settings', () => toggleSettings(), true);
  bindClick('btn-close-set', () => toggleSettings(false), true);
  bindClick('btn-gpu-auto', () => {
    const gp = getGpuProfile?.();
    if (gp) settingsStore.applyGpuProfileDefaults(gp);
  });
  for (const btn of document.querySelectorAll('.preset-btn')) {
    btn.addEventListener('click', () => {
      settingsStore.applyPreset(btn.dataset.preset);
      announcer.announce(`Quality Preset: ${btn.textContent?.trim() || btn.dataset.preset}`);
    });
  }
  for (const [slug, , set, labels] of debugSelects) {
    document.getElementById(`set-${slug}`)?.addEventListener('change', (e) => {
      set(e.target.value);
      syncSettingsUI();
      announcer.announce(`${getControlLabel(`set-${slug}`, slug)}: ${labels[Number(e.target.value)] || 'Off'}`);
    });
  }

  const shipColorEditor = bindDeclarativeControls(settingsStore, announcer);
  settingsStore.subscribe('all', syncSettingsUI);
  syncSettingsUI();

  const api = {
    toggleProfiler,
    toggleSettings,
    applySettingsToEngine: (rebuildTarget = false) =>
      settingsStore.commit({ rebuildTarget: Boolean(rebuildTarget) }),
    syncSettingsUI,
    attachPauseMenu: (menu) => {
      pauseMenu = menu;
    },
    isProfilerOpen: () => profilerOpen,
    isSettingsOpen: () => (pauseMenu ? pauseMenu.isOpen() : settingsOpen),
    isCapturingKey: () => keyRemap.isCapturingKey(),
    handleCaptureKeydown: (e) => keyRemap.handleCaptureKeydown(e),
    cancelKeyCapture: () => keyRemap.cancelKeyCapture(),
    isShipColorEditorOpen: () => Boolean(shipColorEditor?.isOpen?.()),
    closeShipColorEditor: (opts) => Boolean(shipColorEditor?.close?.(opts)),
    getShipPreviewElements: () => ({
      canvas: document.getElementById('ship-preview-canvas'),
      container: document.getElementById('ship-preview-wrap'),
    }),
    bindShipPreviewControls: (onCamPreset) => {
      const btns = document.querySelectorAll('.ship-cam-btn[data-cam]');
      for (const btn of btns) {
        btn.addEventListener('click', () => {
          for (const b of btns) b.classList.toggle('on', b === btn);
          onCamPreset(btn.dataset.cam);
        });
      }
    },
  };

  const dispatchOr = (cmd, fb) => (commandBus?.hasHandler?.(cmd) ? commandBus.dispatch(cmd) : fb());
  const dbgBtns = [
    ['btn-dbg-profiler', CMD.DEBUG_TOGGLE_PROFILER, () => toggleProfiler(), false],
    ['btn-dbg-st4d', CMD.DEBUG_TOGGLE_ST4D, () => api.toggleSt4dDebug?.(), false],
    ['btn-dbg-analysis', CMD.DEBUG_TOGGLE_ANALYSIS, () => api.toggleAnalysis?.(), false],
    ['btn-dbg-shadows', CMD.DEBUG_TOGGLE_SHADOWS, () => api.toggleShadowInspector?.(), true],
    ['btn-dbg-gi', CMD.DEBUG_TOGGLE_GI, () => api.toggleGiInspector?.(), true],
  ];
  for (const [id, cmd, fb, close] of dbgBtns) {
    bindClick(
      id,
      () => {
        if (close) toggleSettings(false);
        dispatchOr(cmd, fb);
      },
      close
    );
  }
  return api;
}
