import {
  getFreePort,
  startStaticServer,
  openSession,
  waitForGame,
  captureScreenshot,
  createTouchDevice,
  waitFrames,
  waitUntil,
} from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e/controls';
const DESKTOP = { width: 1280, height: 720 };
const MOBILE_LAND = { width: 844, height: 390, mobile: true, touch: true };
const DS4_ID = 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)';
const XBOX_ID = 'Xbox Wireless Controller (XInput STANDARD GAMEPAD)';

async function injectPad(evalJS, id, index = 0) {
  await evalJS(`(() => {
    window.__testPad = {
      id: ${JSON.stringify(id)},
      index: ${index},
      connected: true,
      mapping: 'standard',
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 18 }, () => ({ pressed: false, value: 0 })),
    };
    navigator.getGamepads = () => [window.__testPad];
    window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: window.__testPad }));
  })()`);
}

const t0 = Date.now();
const mark = (msg) => console.error(`[e2e:controls +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

async function padTap(call, evalJS, idx) {
  await evalJS(`(() => { const b = window.__testPad.buttons[${idx}]; b.pressed = true; b.value = 1; })()`);
  await waitFrames(call, 1);
  await evalJS(`(() => { const b = window.__testPad.buttons[${idx}]; b.pressed = false; b.value = 0; })()`);
  await waitFrames(call, 1);
}

async function padSetBtn(evalJS, idx, pressed, value = pressed ? 1 : 0) {
  await evalJS(
    `(() => { const b = window.__testPad.buttons[${idx}]; b.pressed = ${Boolean(pressed)}; b.value = ${value}; })()`
  );
}

async function padSetAxes(evalJS, a0 = 0, a1 = 0, a2 = 0, a3 = 0) {
  await evalJS(`(() => { window.__testPad.axes = [${a0}, ${a1}, ${a2}, ${a3}]; })()`);
}

async function cdpClickEl(call, evalJS, id) {
  const pt = await evalJS(`(() => {
    const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await call('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: pt.x,
    y: pt.y,
    button: 'left',
    clickCount: 1,
  });
  await call('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: pt.x,
    y: pt.y,
    button: 'left',
    clickCount: 1,
  });
  await waitFrames(call, 1);
}

async function runDs4TitleAndFlight(s) {
  const { call, evalJS } = s;
  mark('ds4: inject pad');
  await injectPad(evalJS, DS4_ID, 0);
  await waitFrames(call, 1);
  const start = await evalJS(`({
    chip: document.getElementById('bf-input-chip')?.textContent,
    legend: document.getElementById('bf-gamepad-keys')?.textContent,
    family: window.__IRON_BASTION__.gamepad.getFamily(),
  })`);

  // 2D Title nav via Stick L up into top bar + Triangle opens Settings + Circle closes
  await evalJS(`document.getElementById('btn-play')?.focus()`);
  await padSetAxes(evalJS, 0, -0.9, 0, 0);
  await waitFrames(call, 1);
  await padSetAxes(evalJS, 0, 0, 0, 0);
  await waitFrames(call, 1);
  const topFocusId = await evalJS(`document.activeElement?.id`);

  await padTap(call, evalJS, 3); // Triangle -> Settings
  await waitUntil(evalJS, `document.getElementById('pause-screen').classList.contains('active')`, {
    label: 'ds4 title triangle settings',
  });
  await padTap(call, evalJS, 1); // Circle -> Close
  await waitUntil(evalJS, `!document.getElementById('pause-screen').classList.contains('active')`, {
    label: 'ds4 title circle close',
  });

  // Launch via OPTIONS (9) then skip STAGE_INTRO via Cross (0)
  mark('ds4: launch + skip intro');
  await evalJS(`document.getElementById('btn-play')?.focus()`);
  await padTap(call, evalJS, 9);
  await waitUntil(evalJS, `window.__IRON_BASTION__.state.started`, { label: 'ds4 launch' });
  await padTap(call, evalJS, 0);
  await waitUntil(evalJS, `window.__IRON_BASTION__.state.fsm.current === 'CORRIDOR_PLAY'`, {
    label: 'ds4 cross skip intro',
  });
  await waitFrames(call, 1);

  const hints = await evalJS(`document.getElementById('hud-hints')?.textContent`);

  // Analog R2 boost (55% while pressed=true) must stay analog and never inject Space
  mark('ds4: analog R2/L2 + L1 bank/roll + Circle nova');
  await padSetBtn(evalJS, 7, true, 0.55);
  await waitUntil(
    evalJS,
    `window.__IRON_BASTION__.state.padBoost > 0.45 && window.__IRON_BASTION__.state.worldSpeed > 76`,
    { label: 'ds4 analog R2 boost' }
  );
  const analogBoost = await evalJS(`({
    padBoost: +window.__IRON_BASTION__.state.padBoost.toFixed(3),
    worldSpeed: +window.__IRON_BASTION__.state.worldSpeed.toFixed(1),
  })`);
  await padSetBtn(evalJS, 7, false, 0);

  // Analog L2 brake (55% while pressed=true)
  await padSetBtn(evalJS, 6, true, 0.55);
  await waitUntil(
    evalJS,
    `window.__IRON_BASTION__.state.padBrake > 0.45 && window.__IRON_BASTION__.state.worldSpeed < 69`,
    { label: 'ds4 analog L2 brake' }
  );
  const analogBrake = await evalJS(`({
    padBrake: +window.__IRON_BASTION__.state.padBrake.toFixed(3),
    worldSpeed: +window.__IRON_BASTION__.state.worldSpeed.toFixed(1),
  })`);
  await padSetBtn(evalJS, 6, false, 0);

  // L1 hold -> Wing Bank (+1), then second tap within double-tap window -> Barrel Roll Left
  // Drive the release -> re-press -> sample inside browser rAFs to avoid CDP IPC latency exceeding the 280ms window on 2-vCPU SwiftShader.
  const l1Eval = await call('Runtime.evaluate', {
    expression: `(async () => {
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
      const setL1 = (pressed) => {
        const b = window.__testPad?.buttons?.[4];
        if (!b) return;
        b.pressed = pressed;
        b.value = pressed ? 1 : 0;
      };
      const st = window.__IRON_BASTION__.state;
      setL1(true);
      let bankState = { padBank: 0, rollTimer: 0 };
      for (let i = 0; i < 2; i++) {
        await nextFrame();
        if (st.padBank === 1) {
          bankState = { padBank: st.padBank, rollTimer: st.rollTimer };
          break;
        }
      }
      setL1(false);
      await nextFrame();
      setL1(true);
      let maxRollTimer = 0;
      let rollDir = 0;
      for (let i = 0; i < 3; i++) {
        await nextFrame();
        if (st.rollTimer > maxRollTimer) {
          maxRollTimer = st.rollTimer;
          rollDir = st.rollDir;
        }
        if (maxRollTimer > 0) break;
      }
      const rollState = { rollDir: rollDir || st.rollDir, rollTimer: maxRollTimer };
      setL1(false);
      await nextFrame();
      return { bankState, rollState };
    })()`,
    returnByValue: true,
    awaitPromise: true,
  });
  const { bankState, rollState } = l1Eval.result.value;

  // Circle Nova Bomb
  const bombsBefore = await evalJS(`window.__IRON_BASTION__.state.bombs`);
  await padTap(call, evalJS, 1);
  const bombsAfter = await evalJS(`window.__IRON_BASTION__.state.bombs`);

  return { start, topFocusId, hints, analogBoost, analogBrake, bankState, rollState, bombsBefore, bombsAfter };
}

async function runDs4PhotoAndPause(s) {
  const { call, evalJS } = s;

  // SHARE (8) enters Photo Mode, Right Stick orbits, Triangle cycles target, L3 hides UI, Circle exits
  mark('ds4: photo mode');
  await padTap(call, evalJS, 8);
  await waitUntil(evalJS, `window.__IRON_BASTION__.state.fsm.current === 'PAUSED_PHOTO'`, {
    label: 'ds4 share photo enter',
  });
  const camBefore = await evalJS(`window.__IRON_BASTION__.camera.position.toArray()`);
  await padSetAxes(evalJS, 0, 0, 0.9, 0);
  await waitUntil(evalJS, `Math.abs(window.__IRON_BASTION__.camera.position.x - (${camBefore[0]})) > 0.5`, {
    label: 'ds4 photo right stick orbit',
  });
  const camOrbited = await evalJS(`window.__IRON_BASTION__.camera.position.toArray()`);
  await padSetAxes(evalJS, 0, 0, 0, 0);

  await padTap(call, evalJS, 3); // Triangle -> Next Target
  await padTap(call, evalJS, 10); // L3 -> Hide UI
  const photoMid = await evalJS(`({
    targetIdx: window.__IRON_BASTION__.state.photoTargetIndex,
    chromeHidden: document.getElementById('hud').classList.contains('chrome-hidden'),
    photoBarDisp: getComputedStyle(document.getElementById('touch-photo-bar')).display,
    bannerHint: document.getElementById('photo-keys-hint')?.textContent,
  })`);
  await padTap(call, evalJS, 10); // L3 -> Restore UI
  const photoBarRestoredDisp = await evalJS(
    `getComputedStyle(document.getElementById('touch-photo-bar')).display`
  );
  await padTap(call, evalJS, 1); // Circle -> Exit Photo
  await waitUntil(evalJS, `window.__IRON_BASTION__.state.fsm.current === 'CORRIDOR_PLAY'`, {
    label: 'ds4 circle photo exit',
  });

  // OPTIONS opens Pause, R1 switches to Controls tab, slider adjusts via D-Pad Right, Abort -> Circle cancels
  mark('ds4: pause + xbox hot-swap');
  await padTap(call, evalJS, 9);
  await waitUntil(evalJS, `document.getElementById('pause-screen').classList.contains('active')`, {
    label: 'ds4 pause open',
  });
  await padTap(call, evalJS, 5); // R1 -> controls tab
  await evalJS(`document.getElementById('set-touch-scale')?.focus()`);
  const sliderBefore = await evalJS(`document.getElementById('set-touch-scale').value`);
  await padTap(call, evalJS, 15); // D-Pad Right -> increment slider
  const sliderAfter = await evalJS(`document.getElementById('set-touch-scale').value`);

  await evalJS(`document.getElementById('btn-pause-abort')?.focus()`);
  await padTap(call, evalJS, 0); // Cross -> arm abort confirmation
  const abortArmed = await evalJS(`window.__IRON_BASTION__.getPauseMenu().isAbortConfirming()`);
  await padTap(call, evalJS, 1); // Circle -> cancel abort confirm (stay in pause)
  const abortCanceled = await evalJS(`({
    confirming: window.__IRON_BASTION__.getPauseMenu().isAbortConfirming(),
    stillOpen: document.getElementById('pause-screen').classList.contains('active'),
  })`);
  await padTap(call, evalJS, 1); // Circle -> close pause
  await waitUntil(evalJS, `!document.getElementById('pause-screen').classList.contains('active')`, {
    label: 'ds4 pause close',
  });

  // Hot-swap to Xbox pad verifies dynamic glyph switching
  await evalJS(`(() => {
    const oldPad = window.__testPad;
    navigator.getGamepads = () => [];
    window.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: oldPad }));
  })()`);
  await injectPad(evalJS, XBOX_ID, 0);
  await waitFrames(call, 1);
  const xboxSnap = await evalJS(`({
    family: window.__IRON_BASTION__.gamepad.getFamily(),
    hints: document.getElementById('hud-hints')?.textContent,
  })`);

  return {
    camDeltaX: Math.abs(camOrbited[0] - camBefore[0]),
    photoMid,
    photoBarRestoredDisp,
    sliderBefore: Number(sliderBefore),
    sliderAfter: Number(sliderAfter),
    abortArmed,
    abortCanceled,
    xboxSnap,
  };
}

async function runDesktopKbdMousePhase(s) {
  const { call, evalJS } = s;
  mark('desktop: azerty + mouse photo + keyX');

  // AZERTY 'm' (physical code Semicolon, key 'm') toggles mouseAim
  const aimBefore = await evalJS(`window.__IRON_BASTION__.state.mouseAim`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Semicolon', key: 'm', text: 'm' });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Semicolon', key: 'm' });
  await waitFrames(call, 1);
  const aimAfter = await evalJS(`window.__IRON_BASTION__.state.mouseAim`);

  // Desktop Photo Mode via KeyP + clickable #touch-photo-bar via real mouse clicks
  await call('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyP', key: 'p', text: 'p' });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyP', key: 'p' });
  await waitUntil(evalJS, `window.__IRON_BASTION__.state.fsm.current === 'PAUSED_PHOTO'`, {
    label: 'desktop photo enter',
  });
  await cdpClickEl(call, evalJS, 'touch-photo-next');
  await cdpClickEl(call, evalJS, 'touch-photo-hide');
  const mousePhoto = await evalJS(`({
    targetIdx: window.__IRON_BASTION__.state.photoTargetIndex,
    chromeHidden: document.getElementById('hud').classList.contains('chrome-hidden'),
    barDisp: getComputedStyle(document.getElementById('touch-photo-bar')).display,
  })`);
  await cdpClickEl(call, evalJS, 'photo-restore-ui');
  const barRestoredDisp = await evalJS(`getComputedStyle(document.getElementById('touch-photo-bar')).display`);
  mousePhoto.barRestoredDisp = barRestoredDisp;
  await cdpClickEl(call, evalJS, 'touch-photo-resume');
  await waitUntil(evalJS, `window.__IRON_BASTION__.state.fsm.current === 'CORRIDOR_PLAY'`, {
    label: 'mouse photo resume',
  });

  // KeyX dismisses comms box without opening pause
  await evalJS(`document.getElementById('comms-box').classList.add('active')`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyX', key: 'x', text: 'x' });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyX', key: 'x' });
  await waitFrames(call, 1);
  const pauseNotOpened = await evalJS(`!document.getElementById('pause-screen').classList.contains('active')`);

  return { aimToggled: aimBefore === false && aimAfter === true, mousePhoto, pauseNotOpened };
}

async function runAndroidBtCoexistence(url) {
  mark('android: touch + BT DS4 coexistence');
  const s = await openSession(`${url}?touch=1&noattract=1`, 'CONTROLS_BT_COEXIST', MOBILE_LAND);
  try {
    await waitForGame(s.evalJS);
    const touch = createTouchDevice(s.call);
    const playPt = await s.evalJS(`(() => {
      const r = document.getElementById('btn-play').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await touch.down(0, playPt.x, playPt.y);
    await waitFrames(s.call, 1);
    await touch.up(0);
    await waitUntil(
      s.evalJS,
      `window.__IRON_BASTION__.state.started && document.body.classList.contains('touch-mode')`,
      { label: 'mobile touch start' }
    );
    const beforePad = await s.evalJS(`({
      touchMode: document.body.classList.contains('touch-mode'),
      autoFire: window.__IRON_BASTION__.state.autoFire,
    })`);

    // Bluetooth DS4 input auto-hides touch overlay and disables touch autoFire
    await injectPad(s.evalJS, DS4_ID, 0);
    await padTap(s.call, s.evalJS, 0); // Cross press triggers pad input override
    await waitUntil(s.evalJS, `!document.body.classList.contains('touch-mode')`, {
      label: 'bt pad hides touch overlay',
    });
    const duringPad = await s.evalJS(`({
      touchMode: document.body.classList.contains('touch-mode'),
      autoFire: window.__IRON_BASTION__.state.autoFire,
      controlsDisp: getComputedStyle(document.getElementById('touch-controls')).display,
    })`);

    // Touching screen wakes touch-mode right back up
    await touch.down(1, 140, 260);
    await waitFrames(s.call, 2);
    await touch.up(1);
    await waitUntil(s.evalJS, `document.body.classList.contains('touch-mode')`, {
      label: 'touch wakes back after bt pad',
    });
    const afterTouchWake = await s.evalJS(`document.body.classList.contains('touch-mode')`);
    return { beforePad, duringPad, afterTouchWake, errors: s.errors };
  } finally {
    s.close();
  }
}

function evaluate(ds4Flight, ds4PhotoPause, desktop, btCoexist, desktopErrors) {
  return {
    ds4DetectedAndPlaystationGlyphs:
      ds4Flight.start.family === 'playstation' &&
      ds4Flight.start.chip === 'DUALSHOCK' &&
      ds4Flight.start.legend.includes('L1 R1 L2 R2') &&
      ds4Flight.hints.includes('R2') &&
      ds4Flight.hints.includes('L1'),
    ds4Title2DNavReachesTopBar: ds4Flight.topFocusId === 'bf-bgm-chip',
    ds4AnalogBoostPure:
      ds4Flight.analogBoost.padBoost > 0.45 &&
      ds4Flight.analogBoost.padBoost < 0.6 &&
      ds4Flight.analogBoost.worldSpeed > 75 &&
      ds4Flight.analogBoost.worldSpeed < 115,
    ds4AnalogBrakePure:
      ds4Flight.analogBrake.padBrake > 0.45 &&
      ds4Flight.analogBrake.padBrake < 0.6 &&
      ds4Flight.analogBrake.worldSpeed < 70,
    ds4BankAndDoubleTapRoll:
      ds4Flight.bankState.padBank === 1 &&
      ds4Flight.bankState.rollTimer === 0 &&
      ds4Flight.rollState.rollDir === 1 &&
      ds4Flight.rollState.rollTimer > 0,
    ds4NovaBombWorks: ds4Flight.bombsAfter === ds4Flight.bombsBefore - 1,
    ds4PhotoOrbitTargetChromeAndExit:
      ds4PhotoPause.camDeltaX > 0.5 &&
      ds4PhotoPause.photoMid.targetIdx === 1 &&
      ds4PhotoPause.photoMid.chromeHidden === true &&
      ds4PhotoPause.photoMid.photoBarDisp === 'none' &&
      ds4PhotoPause.photoBarRestoredDisp === 'flex' &&
      ds4PhotoPause.photoMid.bannerHint.includes('[SHARE]'),
    ds4PauseTabsSliderAndAbortCancel:
      ds4PhotoPause.sliderAfter > ds4PhotoPause.sliderBefore &&
      ds4PhotoPause.abortArmed === true &&
      ds4PhotoPause.abortCanceled.confirming === false &&
      ds4PhotoPause.abortCanceled.stillOpen === true,
    xboxHotSwapGlyphs: ds4PhotoPause.xboxSnap.family === 'xbox' && ds4PhotoPause.xboxSnap.hints.includes('RT'),
    azertyMAndKeyXComms: desktop.aimToggled === true && desktop.pauseNotOpened === true,
    desktopMousePhotoBarWorks:
      desktop.mousePhoto.targetIdx === 1 &&
      desktop.mousePhoto.chromeHidden === true &&
      desktop.mousePhoto.barDisp === 'none' &&
      desktop.mousePhoto.barRestoredDisp === 'flex',
    androidTouchBtPadCoexistence:
      btCoexist.beforePad.touchMode === true &&
      btCoexist.beforePad.autoFire === true &&
      btCoexist.duringPad.touchMode === false &&
      btCoexist.duringPad.autoFire === false &&
      btCoexist.duringPad.controlsDisp === 'none' &&
      btCoexist.afterTouchWake === true,
    zeroConsoleErrors: desktopErrors.length === 0 && btCoexist.errors.length === 0,
  };
}

async function main() {
  const httpPort = await getFreePort();
  const srv = startStaticServer(httpPort);
  const baseUrl = `http://127.0.0.1:${httpPort}/index.html`;
  let activeSession = null;
  const onSignal = (sig) => {
    try {
      activeSession?.close?.();
    } catch {}
    try {
      srv.kill();
    } catch {}
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const s = (activeSession = await openSession(`${baseUrl}?noattract=1`, 'CONTROLS_DESKTOP', DESKTOP));
    let ds4Flight;
    let ds4PhotoPause;
    let desktop;
    let desktopErrors = [];
    try {
      await waitForGame(s.evalJS);
      ds4Flight = await runDs4TitleAndFlight(s);
      ds4PhotoPause = await runDs4PhotoAndPause(s);
      desktop = await runDesktopKbdMousePhase(s);
      await captureScreenshot(s.call, outDir, 'controls_e2e_final.png');
      desktopErrors = s.errors;
    } finally {
      activeSession = null;
      s.close();
    }
    const btCoexist = await runAndroidBtCoexistence(baseUrl);
    const checks = evaluate(ds4Flight, ds4PhotoPause, desktop, btCoexist, desktopErrors);
    console.log(JSON.stringify({ ds4Flight, ds4PhotoPause, desktop, btCoexist, checks }, null, 2));
    if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
