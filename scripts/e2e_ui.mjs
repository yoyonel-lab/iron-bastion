#!/usr/bin/env node
/**
 * Comprehensive real-Chromium UI/UX E2E suite (Issue #170).
 * Validates Start Screen, F3 Settings (5 tabs), Controls Showcase (3 tabs),
 * My Replays modal, Live Replay Bar (.ibr2), In-Game Pause menu, CSS/a11y
 * layout invariants, zero console/network errors, and optional MP4 screencast.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  captureScreenshot,
  getFreePort,
  openSession,
  startStaticServerReady,
  waitForGame,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';
import { createCdpVideoRecorder } from './lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWPORT = { width: 1440, height: 900 };
const STORAGE_KEY = 'iron_bastion_v6_settings';
const t0 = Date.now();
const mark = (msg) => console.error(`[e2e:ui +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

function parseCliArgs(argv) {
  let outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e/ui';
  let rootDir = REPO_ROOT;
  let record = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) outDir = path.resolve(argv[++i]);
    else if (arg === '--root' && argv[i + 1]) rootDir = path.resolve(argv[++i]);
    else if (arg === '--record') record = true;
  }
  return { outDir, rootDir, record };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

async function dispatchKey(call, key, code, keyCode) {
  const payload = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...payload });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', ...payload });
}

async function clickSelector(evalJS, selector) {
  const ok = await evalJS(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  assert(ok, `Element not found for click: ${selector}`);
}

async function setRangeInput(evalJS, id, val) {
  const res = await evalJS(`(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) return null;
    el.value = ${JSON.stringify(String(val))};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { value: el.value, ariaValueText: el.getAttribute('aria-valuetext') || '' };
  })()`);
  assert(res !== null, `Range input not found: #${id}`);
  return res;
}

async function checkLayoutInvariants(ctx, modalSelector, label) {
  const data = await ctx.evalJS(`(() => {
    const doc = document.documentElement;
    const iw = window.innerWidth;
    const ih = window.innerHeight;
    const overflowX = doc.scrollWidth - iw;
    const modal = ${modalSelector ? `document.querySelector(${JSON.stringify(modalSelector)})` : 'null'};
    const rect = modal ? modal.getBoundingClientRect() : null;
    return {
      innerWidth: iw,
      innerHeight: ih,
      scrollWidth: doc.scrollWidth,
      overflowX,
      buttons: document.querySelectorAll('button').length,
      inputs: document.querySelectorAll('input, select').length,
      modalFound: Boolean(modal),
      rect: rect
        ? {
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            right: Math.round(rect.right),
            bottom: Math.round(rect.bottom),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : null,
    };
  })()`);

  assert(
    data.overflowX <= 1,
    `[${label}] Horizontal overflow: scrollWidth=${data.scrollWidth} > ${data.innerWidth}`
  );
  if (modalSelector) {
    assert(data.modalFound && data.rect, `[${label}] Modal not found: ${modalSelector}`);
    const r = data.rect;
    assert(r.width > 0 && r.height > 0, `[${label}] Modal collapsed: ${JSON.stringify(r)}`);
    assert(
      r.left >= -1 && r.top >= -1 && r.right <= data.innerWidth + 1 && r.bottom <= data.innerHeight + 1,
      `[${label}] Modal out of viewport: ${JSON.stringify(r)} vs ${data.innerWidth}x${data.innerHeight}`
    );
  }
  ctx.report.screens[label] = {
    overflowX: data.overflowX,
    buttons: data.buttons,
    inputs: data.inputs,
    rect: data.rect,
  };
  return data;
}

async function captureAndRecord(ctx, filename) {
  const shotPath = await captureScreenshot(ctx.call, ctx.outDir, filename);
  if (ctx.recorder) await ctx.recorder.captureStill(ctx.call);
  ctx.report.screenshots.push(filename);
  return shotPath;
}

async function measureCanvasVariance(call, evalJS, selector) {
  const rect = await evalJS(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height };
  })()`);
  assert(rect && rect.width > 16 && rect.height > 16, `Canvas invalid rect: ${selector}`);
  const shot = await call('Page.captureScreenshot', {
    format: 'png',
    clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 },
  });
  const stats = await call('Runtime.evaluate', {
    expression: `new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = Math.min(img.width, 160);
        c.height = Math.min(img.height, 90);
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, c.width, c.height);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let sum = 0, sumSq = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          sum += lum;
          sumSq += lum * lum;
          n++;
        }
        const mean = sum / Math.max(1, n);
        resolve({ width: img.width, height: img.height, mean: +mean.toFixed(2), variance: +(sumSq / Math.max(1, n) - mean * mean).toFixed(2) });
      };
      img.src = 'data:image/png;base64,${shot.data}';
    })`,
    awaitPromise: true,
    returnByValue: true,
  });
  return stats?.result?.value || { width: 0, height: 0, mean: 0, variance: 0 };
}

async function testGraphicsTab(ctx) {
  mark('Settings Tab 1: GRAPHICS');
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="graphics"]');
  await waitFrames(ctx.call, 2);

  const isSoftwareGl = process.env.E2E_GPU === 'swiftshader' || Boolean(process.env.CI);
  const presets = isSoftwareGl
    ? ['ULTRA', 'HIGH', 'BALANCED', 'PERFORMANCE', 'MOBILE']
    : ['ULTRA', 'HIGH', 'BALANCED', 'PERFORMANCE', 'MOBILE', 'HIGH'];

  for (let i = 0; i < presets.length; i++) {
    const preset = presets[i];
    await clickSelector(ctx.evalJS, `.preset-btn[data-preset="${preset}"]`);
    if (!isSoftwareGl || i === presets.length - 1) {
      await waitFrames(ctx.call, 1);
    }
  }

  const gfxState = await ctx.evalJS(`(() => {
    const gpuName = document.getElementById('gpu-profile-name')?.textContent?.trim() || '';
    const saved = Boolean(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}));
    const details = document.querySelector('#pause-tab-graphics details');
    if (details && !details.open) details.open = true;
    return { gpuName, saved, hasDetails: Boolean(details) };
  })()`);
  assert(gfxState.gpuName.length > 0, 'GPU profile banner name empty');
  assert(gfxState.saved, 'Settings not persisted to localStorage');
  assert(gfxState.hasDetails, 'Advanced Graphics accordion missing');

  await setRangeInput(ctx.evalJS, 'set-res-scale', 85);
  await setRangeInput(ctx.evalJS, 'set-ao-int', 1.2);
  await waitFrames(ctx.call, 2);

  await checkLayoutInvariants(ctx, '#settings-drawer', '01_f3_graphics');
  await captureAndRecord(ctx, '01_f3_graphics.png');
  ctx.report.checks.graphics = { gpuName: gfxState.gpuName, persisted: gfxState.saved };
}

async function testControlsTab(ctx) {
  mark('Settings Tab 2: CONTROLS');
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="controls"]');
  await waitFrames(ctx.call, 2);

  const before = await ctx.evalJS(`(() => {
    const btns = [...document.querySelectorAll('.remap-btn[data-remap-action]')];
    const first = btns[0];
    return {
      count: btns.length,
      firstId: first?.id || '',
      firstKbd: first?.querySelector('.remap-kbd')?.textContent?.trim() || '',
    };
  })()`);
  assert(before.count >= 6 && before.firstId, `Expected >=6 remap rows, got ${before.count}`);

  await clickSelector(ctx.evalJS, `#${before.firstId}`);
  await waitFrames(ctx.call, 1);
  await dispatchKey(ctx.call, 'u', 'KeyU', 85);
  await waitFrames(ctx.call, 1);
  const remapped = await ctx.evalJS(
    `document.querySelector('#${before.firstId} .remap-kbd')?.textContent?.trim() || ''`
  );
  assert(remapped === 'U', `Expected remapped key label 'U', got '${remapped}'`);

  await clickSelector(ctx.evalJS, '#btn-reset-keybindings');
  await waitFrames(ctx.call, 1);
  const restored = await ctx.evalJS(
    `document.querySelector('#${before.firstId} .remap-kbd')?.textContent?.trim() || ''`
  );
  assert(restored === before.firstKbd, `Expected reset key '${before.firstKbd}', got '${restored}'`);

  await setRangeInput(ctx.evalJS, 'set-pad-stick-dz', 0.22);
  await setRangeInput(ctx.evalJS, 'set-pad-sens', 1.15);
  await waitFrames(ctx.call, 2);

  await checkLayoutInvariants(ctx, '#settings-drawer', '02_f3_controls');
  await captureAndRecord(ctx, '02_f3_controls.png');
  ctx.report.checks.controls = { remapRows: before.count, remapped, restored };
}

async function testAudioTab(ctx) {
  mark('Settings Tab 3: AUDIO');
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="audio"]');
  await waitFrames(ctx.call, 2);

  await clickSelector(ctx.evalJS, '#bgm-pill');
  await waitFrames(ctx.call, 1);
  const bgmOff = await ctx.evalJS(`document.getElementById('bgm-pill')?.textContent?.trim() || ''`);
  await clickSelector(ctx.evalJS, '#bgm-pill');
  await waitFrames(ctx.call, 1);

  const m = await setRangeInput(ctx.evalJS, 'set-vol-master', 0.6);
  const b = await setRangeInput(ctx.evalJS, 'set-vol-bgm', 0.5);
  const s = await setRangeInput(ctx.evalJS, 'set-vol-sfx', 0.7);
  assert(m.ariaValueText.includes('60%'), `Master aria-valuetext mismatch: ${m.ariaValueText}`);
  assert(b.ariaValueText.includes('50%'), `BGM aria-valuetext mismatch: ${b.ariaValueText}`);
  assert(s.ariaValueText.includes('70%'), `SFX aria-valuetext mismatch: ${s.ariaValueText}`);

  await checkLayoutInvariants(ctx, '#settings-drawer', '03_f3_audio');
  await captureAndRecord(ctx, '03_f3_audio.png');
  ctx.report.checks.audio = { bgmOff, master: m.ariaValueText, bgm: b.ariaValueText, sfx: s.ariaValueText };
}

async function testShipTab(ctx) {
  mark('Settings Tab 4: SHIP');
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="ship"]');
  await waitFrames(ctx.call, 6);

  await clickSelector(ctx.evalJS, '.livery-btn[data-livery="STAR_WOLF"]');
  await waitFrames(ctx.call, 2);

  // Open HSL editor via Enter on primary color swatch and adjust Hue slider
  await ctx.evalJS(`(() => {
    const inp = document.querySelector('input[data-ship-color="shipPrimary"]');
    inp?.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await waitFrames(ctx.call, 2);
  await setRangeInput(ctx.evalJS, 'set-ship-hsl-h', 210);
  await waitFrames(ctx.call, 2);
  await clickSelector(ctx.evalJS, '#btn-ship-hsl-close');
  await waitFrames(ctx.call, 2);

  // Valid & invalid hex input validation
  const hexCheck = await ctx.evalJS(`(() => {
    const inp = document.querySelector('input[data-ship-hex="shipPrimary"]');
    if (!inp) return null;
    inp.value = '#11AACC';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    const validInvalid = inp.getAttribute('aria-invalid');
    const validVal = inp.value;
    inp.value = '#ZZZZZZ';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const badInvalid = inp.getAttribute('aria-invalid');
    inp.dispatchEvent(new Event('blur', { bubbles: true }));
    return { validInvalid, validVal, badInvalid, restoredVal: inp.value, afterBlurInvalid: inp.getAttribute('aria-invalid') };
  })()`);
  assert(hexCheck && hexCheck.validVal === '#11AACC', `Valid hex failed: ${JSON.stringify(hexCheck)}`);
  assert(hexCheck.badInvalid === 'true', `Invalid hex not flagged: ${JSON.stringify(hexCheck)}`);
  assert(hexCheck.restoredVal === '#11AACC' && hexCheck.afterBlurInvalid === 'false', `Hex fallback failed`);

  await waitFrames(ctx.call, 4);
  const canvasStats = await measureCanvasVariance(ctx.call, ctx.evalJS, '#ship-preview-canvas');
  assert(canvasStats.variance > 0, `Ship preview WebGL canvas empty (variance=${canvasStats.variance})`);

  await checkLayoutInvariants(ctx, '#settings-drawer', '04_f3_ship');
  await captureAndRecord(ctx, '04_f3_ship.png');
  ctx.report.checks.ship = { hexCheck, canvasStats };
}

async function testSystemTab(ctx) {
  mark('Settings Tab 5: SYSTEM');
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="system"]');
  await waitFrames(ctx.call, 2);

  await clickSelector(ctx.evalJS, '#tog-reduce-motion');
  await waitFrames(ctx.call, 1);
  const reducedOn = await ctx.evalJS(`document.body.classList.contains('reduce-motion')`);
  assert(reducedOn, 'Reduced Motion toggle did not add body.reduce-motion');
  await clickSelector(ctx.evalJS, '#tog-reduce-motion');
  await waitFrames(ctx.call, 1);

  await clickSelector(ctx.evalJS, '[data-setting="uiScale"] button[data-val="1.1"]');
  await waitFrames(ctx.call, 1);
  const scaleApplied = await ctx.evalJS(`document.documentElement.style.getPropertyValue('--ui-scale').trim()`);
  await clickSelector(ctx.evalJS, '[data-setting="uiScale"] button[data-val="1"]');
  await waitFrames(ctx.call, 1);

  const fpsCapRes = await ctx.evalJS(`(() => {
    const sel = document.getElementById('set-fps-cap');
    if (!sel) return null;
    sel.value = '60';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const lbl60 = document.getElementById('val-fps-cap')?.textContent?.trim() || '';
    sel.value = '0';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return { lbl60, restored: document.getElementById('val-fps-cap')?.textContent?.trim() || '' };
  })()`);
  assert(fpsCapRes && fpsCapRes.lbl60.includes('60'), `FPS cap update failed: ${JSON.stringify(fpsCapRes)}`);

  await checkLayoutInvariants(ctx, '#settings-drawer', '05_f3_system');
  await captureAndRecord(ctx, '05_f3_system.png');
  ctx.report.checks.system = { reducedOn, scaleApplied, fpsCapRes };
}

async function testStartAndSettings(ctx) {
  mark('Scenario 1: Start Screen & Pre-Flight Settings (F3 / 5 tabs)');
  const startVisible = await ctx.evalJS(`document.getElementById('start-screen')?.classList.contains('active')`);
  assert(startVisible, 'Start screen not active on boot');
  await checkLayoutInvariants(ctx, null, '00_start_screen');

  // Open via button click, close via ESC, verify focus restoration
  await ctx.evalJS(`document.getElementById('bf-settings-chip')?.focus()`);
  await clickSelector(ctx.evalJS, '#bf-settings-chip');
  await waitUntil(ctx.evalJS, `document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'settings open via button',
  });
  await dispatchKey(ctx.call, 'Escape', 'Escape', 27);
  await waitUntil(ctx.evalJS, `!document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'settings close via ESC',
  });
  const focusRestored = await ctx.evalJS(`document.activeElement?.id || ''`);
  assert(
    focusRestored === 'bf-settings-chip',
    `Expected focus restored to bf-settings-chip, got '${focusRestored}'`
  );

  // Re-open via F3
  await dispatchKey(ctx.call, 'F3', 'F3', 114);
  await waitUntil(ctx.evalJS, `document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'settings open via F3',
  });

  await testGraphicsTab(ctx);
  await testControlsTab(ctx);
  await testAudioTab(ctx);
  await testShipTab(ctx);
  await testSystemTab(ctx);

  // Close settings cleanly
  await dispatchKey(ctx.call, 'Escape', 'Escape', 27);
  await waitUntil(ctx.evalJS, `!document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'settings final close',
  });
}

async function testControlsShowcase(ctx) {
  mark('Scenario 2: Controls Showcase Modal (3 tabs)');
  await clickSelector(ctx.evalJS, '#bf-controls-showcase');
  await waitUntil(ctx.evalJS, `document.getElementById('controls-showcase-modal')?.classList.contains('active')`, {
    label: 'controls showcase open',
  });
  await waitFrames(ctx.call, 4);

  const tabStats = {};
  for (const tab of ['keyboard', 'gamepad', 'touch']) {
    await clickSelector(ctx.evalJS, `#cs-tab-${tab}`);
    await waitFrames(ctx.call, 3);
    const info = await ctx.evalJS(`(() => ({
      svgs: document.querySelectorAll('#cs-stage-${tab} svg').length,
      canvasW: document.getElementById('cs-test-canvas')?.width || 0,
      hidden: document.getElementById('cs-panel-${tab}')?.classList.contains('is-hidden'),
    }))()`);
    assert(
      !info.hidden && info.svgs >= 1 && info.canvasW > 0,
      `Showcase tab ${tab} invalid: ${JSON.stringify(info)}`
    );
    await checkLayoutInvariants(ctx, '#controls-showcase-modal .cs-card', `06_controls_showcase_${tab}`);
    tabStats[tab] = info;
  }

  await clickSelector(ctx.evalJS, '#cs-tab-keyboard');
  await waitFrames(ctx.call, 2);
  await captureAndRecord(ctx, '06_controls_showcase.png');

  await clickSelector(ctx.evalJS, '#btn-showcase-close');
  await waitUntil(
    ctx.evalJS,
    `!document.getElementById('controls-showcase-modal')?.classList.contains('active')`,
    {
      label: 'controls showcase close',
    }
  );
  ctx.report.checks.controlsShowcase = tabStats;
}

async function testReplaysAndReplayBar(ctx) {
  mark('Scenario 3: My Replays Modal & Live Replay Bar (.ibr2)');
  await clickSelector(ctx.evalJS, '#btn-my-replays');
  await waitUntil(ctx.evalJS, `document.getElementById('my-replays-modal')?.classList.contains('active')`, {
    label: 'my replays open',
  });
  await waitFrames(ctx.call, 3);

  for (const [k, c, kc] of [
    ['Home', 'Home', 36],
    ['End', 'End', 35],
    ['ArrowDown', 'ArrowDown', 40],
    ['ArrowUp', 'ArrowUp', 38],
  ]) {
    await dispatchKey(ctx.call, k, c, kc);
    await waitFrames(ctx.call, 1);
  }
  const modalStatus = await ctx.evalJS(
    `document.getElementById('my-replays-status-chip')?.textContent?.trim() || ''`
  );
  assert(modalStatus.length > 0, 'My Replays status chip empty');
  await checkLayoutInvariants(ctx, '#my-replays-modal .my-rep-card', '07_my_replays');
  await captureAndRecord(ctx, '07_my_replays.png');
  await clickSelector(ctx.evalJS, '#btn-my-replays-close');
  await waitUntil(ctx.evalJS, `!document.getElementById('my-replays-modal')?.classList.contains('active')`, {
    label: 'my replays close',
  });

  // Launch deterministic bundled sector1.ibr2 replay via query param
  const replayUrl = `${ctx.baseUrl}/index.html?replay=replays/sector1.ibr2&analysis=0`;
  await ctx.call('Page.navigate', { url: replayUrl });
  await waitForGame(ctx.evalJS);
  await waitUntil(
    ctx.evalJS,
    `Boolean(document.getElementById('replay-playback-bar') && Number(document.getElementById('replay-scrubber')?.max || 0) > 0)`,
    { timeoutMs: 30000, label: 'replay playback bar mounted' }
  );
  await waitFrames(ctx.call, 4);
  const playerBadge = await ctx.evalJS(`document.getElementById('replay-audio-badge')?.textContent?.trim() || ''`);
  assert(playerBadge.includes('S1') && !playerBadge.includes('BGM '), `Unexpected player badge: '${playerBadge}'`);

  // Play/Pause toggle
  await clickSelector(ctx.evalJS, '#replay-btn-pause');
  await waitFrames(ctx.call, 2);
  const pausedState = await ctx.evalJS(`Boolean(window.__IRON_BASTION__?.state?.userPaused)`);
  assert(pausedState, 'Replay Play/Pause toggle did not pause');

  // Scrub bar seek
  const scrubRes = await ctx.evalJS(`(() => {
    const el = document.getElementById('replay-scrubber');
    const target = Math.min(180, Math.floor(Number(el.max) * 0.25));
    el.value = String(target);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { target, max: Number(el.max) };
  })()`);
  await waitFrames(ctx.call, 4);

  // Speed change via popover
  await clickSelector(ctx.evalJS, '#replay-btn-speed');
  await waitFrames(ctx.call, 2);
  await clickSelector(ctx.evalJS, '#replay-settings-speed .replay-pill[data-speed="2"]');
  await waitFrames(ctx.call, 2);
  const speedText = await ctx.evalJS(`document.getElementById('replay-btn-speed')?.textContent?.trim() || ''`);
  assert(speedText === '2x', `Expected replay speed '2x', got '${speedText}'`);

  // Opacity control via popover
  await clickSelector(ctx.evalJS, '#replay-speed-back');
  await waitFrames(ctx.call, 1);
  await clickSelector(ctx.evalJS, '#replay-menu-opacity');
  await waitFrames(ctx.call, 1);
  await clickSelector(ctx.evalJS, '#replay-settings-opacity .replay-pill[data-opacity="0.45"]');
  await waitFrames(ctx.call, 2);
  const opacityReadout = await ctx.evalJS(
    `document.getElementById('replay-opacity-readout')?.textContent?.trim() || ''`
  );
  assert(opacityReadout.includes('45%'), `Expected opacity readout 45%, got '${opacityReadout}'`);

  // Lot 1 (#300): Graphics quality preset switching (all 5 presets) inside Replay popover
  await clickSelector(ctx.evalJS, '#replay-opacity-back');
  await waitFrames(ctx.call, 1);
  await clickSelector(ctx.evalJS, '#replay-menu-quality');
  await waitFrames(ctx.call, 1);
  const qualityPresets = ['ULTRA', 'BALANCED', 'PERFORMANCE', 'MOBILE', 'HIGH'];
  for (const preset of qualityPresets) {
    await clickSelector(ctx.evalJS, `#replay-settings-quality .replay-pill[data-preset="${preset}"]`);
    await waitFrames(ctx.call, 2);
    const activePreset = await ctx.evalJS(`window.__IRON_BASTION__?.settings?.preset || ''`);
    assert(activePreset === preset, `Expected replay quality preset '${preset}', got '${activePreset}'`);
  }

  // Lot 1 (#300): All Settings opens Pause Modal with RESTART REPLAY (does NOT kill replay)
  await clickSelector(ctx.evalJS, '#replay-quality-all-settings');
  await waitUntil(ctx.evalJS, `document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'all settings pause modal open from replay',
  });
  const pauseLabels = await ctx.evalJS(`({
    title: document.getElementById('pause-title')?.textContent?.trim() || '',
    restart: document.getElementById('btn-pause-restart')?.textContent?.trim() || '',
    abort: document.getElementById('btn-pause-abort')?.textContent?.trim() || '',
  })`);
  assert(pauseLabels.title === 'REPLAY PAUSED', `Expected REPLAY PAUSED, got '${pauseLabels.title}'`);
  assert(pauseLabels.restart === 'RESTART REPLAY', `Expected RESTART REPLAY, got '${pauseLabels.restart}'`);
  assert(pauseLabels.abort === 'EXIT REPLAY', `Expected EXIT REPLAY, got '${pauseLabels.abort}'`);
  await clickSelector(ctx.evalJS, '#btn-pause-restart');
  await waitUntil(ctx.evalJS, `!document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'restart replay closes pause modal',
  });
  await waitFrames(ctx.call, 4);
  const stillReplay = await ctx.evalJS(
    `Boolean(document.getElementById('replay-playback-bar') && typeof window.__IRON_BASTION__?.replayRecorder?.isRecording === 'function' && !window.__IRON_BASTION__.replayRecorder.isRecording())`
  );
  assert(stillReplay, 'RESTART REPLAY killed replay session or started live recording');

  // Lot 1/3 (#300/#302): 3-state Cinema cycle (Normal -> Clean -> Pure -> Normal) via button + KeyH
  await clickSelector(ctx.evalJS, '#replay-btn-cinema');
  await waitFrames(ctx.call, 2);
  assert(await ctx.evalJS(`document.body.classList.contains('replay-clean-hud')`), 'Clean HUD button failed');
  await dispatchKey(ctx.call, 'h', 'KeyH', 72);
  await waitFrames(ctx.call, 2);
  assert(
    await ctx.evalJS(
      `document.body.classList.contains('replay-clean-hud') && document.body.classList.contains('replay-pure-cinema')`
    ),
    'KeyH did not advance Clean -> Pure Cinema'
  );
  await dispatchKey(ctx.call, 'h', 'KeyH', 72);
  await waitFrames(ctx.call, 2);
  assert(
    await ctx.evalJS(
      `!document.body.classList.contains('replay-clean-hud') && !document.body.classList.contains('replay-pure-cinema')`
    ),
    'KeyH did not cycle Pure Cinema -> Normal HUD'
  );

  const mouseAimBefore = await ctx.evalJS(`Boolean(window.__IRON_BASTION__?.state?.mouseAim)`);
  await dispatchKey(ctx.call, 'm', 'KeyM', 77);
  await waitFrames(ctx.call, 1);
  const mouseAimAfter = await ctx.evalJS(`Boolean(window.__IRON_BASTION__?.state?.mouseAim)`);
  assert(mouseAimBefore === mouseAimAfter, 'KeyM leaked mouseAim toggle during replay');

  await dispatchKey(ctx.call, ' ', 'Space', 32);
  await waitFrames(ctx.call, 2);
  assert(await ctx.evalJS(`Boolean(window.__IRON_BASTION__?.state?.userPaused)`), 'Space did not pause replay');
  const tickBeforeArrow = Number(await ctx.evalJS(`document.getElementById('replay-scrubber')?.value || 0`));
  await dispatchKey(ctx.call, 'ArrowRight', 'ArrowRight', 39);
  await waitUntil(
    ctx.evalJS,
    `Number(document.getElementById('replay-scrubber')?.value || 0) >= ${tickBeforeArrow + 250} && !document.getElementById('replay-time-label')?.textContent?.includes('SEEK')`,
    {
      timeoutMs: 10000,
      label: 'ArrowRight +5s advances replay into CORRIDOR_PLAY',
    }
  );
  const tickAfterArrow = Number(await ctx.evalJS(`document.getElementById('replay-scrubber')?.value || 0`));
  await dispatchKey(ctx.call, '.', 'Period', 190);
  await waitFrames(ctx.call, 4);
  const tickAfterStepFwd = Number(await ctx.evalJS(`document.getElementById('replay-scrubber')?.value || 0`));
  assert(tickAfterStepFwd === tickAfterArrow + 1, `Period +1f failed: ${tickAfterArrow} -> ${tickAfterStepFwd}`);
  await dispatchKey(ctx.call, ',', 'Comma', 188);
  await waitFrames(ctx.call, 4);
  const tickAfterStepBack = Number(await ctx.evalJS(`document.getElementById('replay-scrubber')?.value || 0`));
  assert(tickAfterStepBack === tickAfterArrow, `Comma -1f failed: ${tickAfterStepFwd} -> ${tickAfterStepBack}`);
  await dispatchKey(ctx.call, ']', 'BracketRight', 221);
  await waitFrames(ctx.call, 1);
  const steppedSpeed = await ctx.evalJS(`document.getElementById('replay-btn-speed')?.textContent?.trim() || ''`);
  assert(steppedSpeed !== '1x', `BracketRight did not change replay speed (got '${steppedSpeed}')`);
  await dispatchKey(ctx.call, '[', 'BracketLeft', 219);
  await waitFrames(ctx.call, 1);

  await clickSelector(ctx.evalJS, '#replay-btn-photo');
  await waitUntil(ctx.evalJS, `document.body.classList.contains('photo-mode')`, {
    label: 'photo mode from replay deck button',
  });
  await dispatchKey(ctx.call, 'Escape', 'Escape', 27);
  await waitUntil(ctx.evalJS, `!document.body.classList.contains('photo-mode')`, {
    label: 'exit photo mode back to replay',
  });

  await checkLayoutInvariants(ctx, '#replay-playback-bar', '08_replay_bar');
  await captureAndRecord(ctx, '08_replay_bar.png');

  // Lot 4 (#303): Inline My Replays open -> pauses active replay -> Escape cancels & resumes
  await dispatchKey(ctx.call, ' ', 'Space', 32);
  await waitUntil(ctx.evalJS, `!window.__IRON_BASTION__?.state?.userPaused`, {
    label: 'replay playing before inline My Replays',
  });
  await clickSelector(ctx.evalJS, '#replay-btn-settings');
  await waitFrames(ctx.call, 2);
  const popScroll = await ctx.evalJS(`(() => {
    const el = document.getElementById('replay-settings-popover');
    return el ? { sh: el.scrollHeight, ch: el.clientHeight } : null;
  })()`);
  assert(
    popScroll && popScroll.sh <= popScroll.ch + 2,
    `Replay popover overflows vertically: ${JSON.stringify(popScroll)}`
  );
  await clickSelector(ctx.evalJS, '#replay-btn-my-replays');
  await waitUntil(
    ctx.evalJS,
    `Boolean(document.getElementById('my-replays-modal')?.classList.contains('active') && window.__IRON_BASTION__?.state?.userPaused)`,
    { label: 'inline My Replays opens & pauses active replay' }
  );
  await dispatchKey(ctx.call, 'Escape', 'Escape', 27);
  await waitUntil(
    ctx.evalJS,
    `Boolean(!document.getElementById('my-replays-modal')?.classList.contains('active') && !window.__IRON_BASTION__?.state?.userPaused)`,
    { label: 'Escape cancels inline My Replays & resumes replay' }
  );

  // Lot 4 (#303): Mobile landscape (915x412) popover 0-scroll check before Takeover
  await ctx.call('Emulation.setDeviceMetricsOverride', {
    width: 915,
    height: 412,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await clickSelector(ctx.evalJS, '#replay-btn-settings');
  await waitFrames(ctx.call, 2);
  const mobilePopScroll = await ctx.evalJS(`(() => {
    const el = document.getElementById('replay-settings-popover');
    const r = el?.getBoundingClientRect();
    return el && r ? { sh: el.scrollHeight, ch: el.clientHeight, top: Math.round(r.top) } : null;
  })()`);
  assert(
    mobilePopScroll && mobilePopScroll.sh <= mobilePopScroll.ch + 2 && mobilePopScroll.top >= 0,
    `Mobile 915x412 replay popover overflows: ${JSON.stringify(mobilePopScroll)}`
  );
  await clickSelector(ctx.evalJS, '#replay-btn-takeover');
  await waitFrames(ctx.call, 1);
  const mobileConfirmScroll = await ctx.evalJS(`(() => {
    const el = document.getElementById('replay-settings-popover');
    const r = el?.getBoundingClientRect();
    return el && r ? { sh: el.scrollHeight, ch: el.clientHeight, top: Math.round(r.top) } : null;
  })()`);
  assert(
    mobileConfirmScroll && mobileConfirmScroll.sh <= mobileConfirmScroll.ch + 2 && mobileConfirmScroll.top >= 0,
    `Mobile 915x412 replay popover overflows in confirming state: ${JSON.stringify(mobileConfirmScroll)}`
  );
  await clickSelector(ctx.evalJS, '#replay-btn-takeover-cancel');
  await clickSelector(ctx.evalJS, '#replay-btn-settings');
  await ctx.call('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await waitFrames(ctx.call, 2);

  // Lot 4 (#303): Explicit Takeover Practice/Sandbox (2-step confirm, cancel, confirm -> HUD badge + Pause + clean abort)
  const progressBeforeTakeover = await ctx.evalJS(`localStorage.getItem('iron_bastion_progress_v1')`);
  const lastReplayBeforeTakeover = await ctx.evalJS(`localStorage.getItem('iron_bastion_last_replay_ibr2')`);
  await clickSelector(ctx.evalJS, '#replay-btn-settings');
  await waitFrames(ctx.call, 2);
  await clickSelector(ctx.evalJS, '#replay-btn-takeover');
  await waitFrames(ctx.call, 1);
  const confirmUi = await ctx.evalJS(`({
    confirming: document.getElementById('replay-btn-takeover')?.classList.contains('is-confirming'),
    cancelShown: !document.getElementById('replay-btn-takeover-cancel')?.classList.contains('is-hidden'),
    hintShown: !document.getElementById('replay-takeover-hint')?.classList.contains('is-hidden'),
  })`);
  assert(
    confirmUi.confirming && confirmUi.cancelShown && confirmUi.hintShown,
    `Takeover 1st click did not enter confirm state: ${JSON.stringify(confirmUi)}`
  );
  await clickSelector(ctx.evalJS, '#replay-btn-takeover-cancel');
  await waitFrames(ctx.call, 1);
  assert(
    await ctx.evalJS(`!document.getElementById('replay-btn-takeover')?.classList.contains('is-confirming')`),
    'Takeover cancel did not reset confirm state'
  );
  const simTimeBeforeTakeover = Number(await ctx.evalJS(`window.__IRON_BASTION__?.state?.simTime || 0`));
  await clickSelector(ctx.evalJS, '#replay-btn-takeover');
  await waitFrames(ctx.call, 1);
  await clickSelector(ctx.evalJS, '#replay-btn-takeover');
  await waitUntil(
    ctx.evalJS,
    `Boolean(window.__IRON_BASTION__?.state?.takeoverMode && !document.getElementById('replay-playback-bar') && !document.getElementById('takeover-hud-badge')?.classList.contains('is-hidden'))`,
    { timeoutMs: 10000, label: 'Takeover transitions cleanly into PRACTICE live play' }
  );
  await waitUntil(
    ctx.evalJS,
    `Number(window.__IRON_BASTION__?.state?.simTime || 0) > ${simTimeBeforeTakeover + 0.1}`,
    { timeoutMs: 10000, label: 'Takeover live simTime continues advancing from exact tick' }
  );
  const takeoverCheck = await ctx.evalJS(`({
    takeoverMode: Boolean(window.__IRON_BASTION__?.state?.takeoverMode),
    recording: Boolean(window.__IRON_BASTION__?.replayRecorder?.isRecording?.()),
    badge: document.getElementById('takeover-hud-badge')?.textContent?.trim() || '',
  })`);
  assert(
    takeoverCheck.takeoverMode && !takeoverCheck.recording && takeoverCheck.badge.includes('PRACTICE'),
    `Takeover invariants failed: ${JSON.stringify(takeoverCheck)}`
  );
  await dispatchKey(ctx.call, 'Escape', 'Escape', 27);
  await waitUntil(ctx.evalJS, `document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'Pause opens during Practice Takeover',
  });
  const practicePauseTitle = await ctx.evalJS(`document.getElementById('pause-title')?.textContent?.trim() || ''`);
  assert(practicePauseTitle === 'PRACTICE PAUSED', `Expected PRACTICE PAUSED, got '${practicePauseTitle}'`);
  await clickSelector(ctx.evalJS, '#btn-pause-abort');
  await waitFrames(ctx.call, 1);
  await clickSelector(ctx.evalJS, '#btn-pause-abort');
  await waitUntil(ctx.evalJS, `document.getElementById('start-screen')?.classList.contains('active')`, {
    timeoutMs: 15000,
    label: 'Abort Practice Takeover returns cleanly to Start Screen',
  });
  const takeoverAfterAbort = await ctx.evalJS(`Boolean(window.__IRON_BASTION__?.state?.takeoverMode)`);
  const progressAfterTakeover = await ctx.evalJS(`localStorage.getItem('iron_bastion_progress_v1')`);
  const lastReplayAfterTakeover = await ctx.evalJS(`localStorage.getItem('iron_bastion_last_replay_ibr2')`);
  assert(!takeoverAfterAbort, 'takeoverMode was not cleared on returnToMissionSelect');
  assert(progressBeforeTakeover === progressAfterTakeover, 'Takeover unexpectedly mutated campaign progress');
  assert(lastReplayBeforeTakeover === lastReplayAfterTakeover, 'Takeover unexpectedly mutated local last replay');
  ctx.report.checks.replays = {
    modalStatus,
    scrubRes,
    speedText,
    opacityReadout,
    pauseLabels,
    playerBadge,
    popScroll,
    mobilePopScroll,
    takeoverCheck,
    practicePauseTitle,
  };
}

async function testInGamePause(ctx) {
  mark('Scenario 4: In-Game Pause Menu (#pause-screen)');
  await clickSelector(ctx.evalJS, '#btn-play');
  await waitUntil(
    ctx.evalJS,
    `Boolean(document.getElementById('hud')?.classList.contains('visible') && (window.__IRON_BASTION__?.state?.simTime || 0) > 0.25)`,
    { timeoutMs: 25000, label: 'gameplay HUD visible & simTime running' }
  );

  // Pause via ESC
  await dispatchKey(ctx.call, 'Escape', 'Escape', 27);
  await waitUntil(ctx.evalJS, `document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'in-game pause open',
  });
  const tPaused1 = Number(await ctx.evalJS(`window.__IRON_BASTION__.state.simTime`));
  await waitFrames(ctx.call, 12);
  const tPaused2 = Number(await ctx.evalJS(`window.__IRON_BASTION__.state.simTime`));
  assert(Math.abs(tPaused2 - tPaused1) < 1e-4, `simTime not frozen while paused: ${tPaused1} -> ${tPaused2}`);

  // Switch tab inside pause
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="controls"]');
  await waitFrames(ctx.call, 2);
  await clickSelector(ctx.evalJS, '.pause-tab[data-tab="graphics"]');
  await waitFrames(ctx.call, 2);

  // Abort -> Cancel stays paused
  await clickSelector(ctx.evalJS, '#btn-pause-abort');
  await waitFrames(ctx.call, 1);
  const cancelVisible = await ctx.evalJS(
    `!document.getElementById('btn-pause-abort-cancel')?.classList.contains('is-hidden')`
  );
  assert(cancelVisible, 'Abort confirm Cancel button did not appear');
  await clickSelector(ctx.evalJS, '#btn-pause-abort-cancel');
  await waitFrames(ctx.call, 2);
  const stillPaused = await ctx.evalJS(`document.getElementById('pause-screen')?.classList.contains('active')`);
  assert(stillPaused, 'Cancel abort unexpectedly closed Pause');

  await checkLayoutInvariants(ctx, '#settings-drawer', '09_pause_ingame');
  await captureAndRecord(ctx, '09_pause_ingame.png');

  // Resume -> simTime advances
  await clickSelector(ctx.evalJS, '#btn-pause-resume');
  await waitUntil(ctx.evalJS, `!document.getElementById('pause-screen')?.classList.contains('active')`, {
    label: 'pause resumed',
  });
  await waitUntil(ctx.evalJS, `window.__IRON_BASTION__.state.simTime > ${tPaused2 + 0.15}`, {
    timeoutMs: 10000,
    label: 'simTime resumes advancing',
  });
  const tResumed = Number(await ctx.evalJS(`window.__IRON_BASTION__.state.simTime`));
  ctx.report.checks.inGamePause = {
    tPaused1: +tPaused1.toFixed(3),
    tPaused2: +tPaused2.toFixed(3),
    tResumed: +tResumed.toFixed(3),
  };
}

async function main() {
  const { outDir, rootDir, record } = parseCliArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });
  const port = await getFreePort();
  const server = await startStaticServerReady(port, rootDir);
  const baseUrl = `http://127.0.0.1:${port}`;
  let session = null;
  let recorder = null;
  let cleanupPromise = null;
  const withTimeout = (p, ms = 3000) =>
    Promise.race([
      Promise.resolve(p).catch(() => {}),
      new Promise((r) => AbortSignal.timeout(ms).addEventListener('abort', r, { once: true })),
    ]);
  const cleanup = () =>
    (cleanupPromise ||= (async () => {
      if (recorder) await withTimeout(recorder.detach());
      if (session) await withTimeout(session.close());
      server.kill();
    })());
  const onSignal = (sig) => {
    cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const report = {
    ok: false,
    rootDir: path.basename(rootDir),
    viewport: VIEWPORT,
    screens: {},
    checks: {},
    screenshots: [],
    video: null,
    errors: [],
    durationSec: 0,
  };

  try {
    session = await openSession(`${baseUrl}/index.html`, 'e2e:ui', VIEWPORT);
    const boot = await waitForGame(session.evalJS);
    assert(boot && boot.gameLoaded && boot.canvasW > 0, `Game failed to boot: ${JSON.stringify(boot)}`);

    if (record) {
      recorder = createCdpVideoRecorder({
        outPath: path.join(outDir, 'ui_walkthrough.mp4'),
        width: VIEWPORT.width,
        height: VIEWPORT.height,
      });
      await recorder.attach(session.ws, session.call);
    }

    const ctx = { ...session, outDir, baseUrl, recorder, report };
    await testStartAndSettings(ctx);
    await testControlsShowcase(ctx);
    await testReplaysAndReplayBar(ctx);
    await testInGamePause(ctx);

    if (recorder) {
      report.video = await recorder.finish();
      assert(report.video?.ok, `Screencast MP4 validation failed: ${JSON.stringify(report.video)}`);
    }

    report.errors = [...session.errors];
    assert(report.errors.length === 0, `Console/Network errors detected:\n${report.errors.join('\n')}`);
    report.ok = true;
    report.durationSec = +((Date.now() - t0) / 1000).toFixed(2);
    fs.writeFileSync(path.join(outDir, 'ui_report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    report.errors = session ? [...session.errors, String(err.message || err)] : [String(err.message || err)];
    report.durationSec = +((Date.now() - t0) / 1000).toFixed(2);
    try {
      fs.writeFileSync(path.join(outDir, 'ui_report.json'), JSON.stringify(report, null, 2) + '\n');
    } catch {
      // ignore report write error
    }
    console.error('[e2e:ui] FAILED:', err);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

await main();
