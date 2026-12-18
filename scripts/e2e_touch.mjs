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

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e/touch';
const LANDSCAPE = { width: 844, height: 390, mobile: true, touch: true };
const PORTRAIT = { width: 390, height: 844, mobile: true, touch: true };

const centerOf = (evalJS, id) =>
  evalJS(`(() => {
    const r = document.getElementById('${id}').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);

const snapState = (evalJS) =>
  evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    const s = g.state;
    return {
      touchX: s.touchX, touchY: s.touchY, touchBank: s.touchBank, fireHeld: s.fireHeld, rmbHeld: s.rmbHeld,
      autoFire: s.autoFire, simPaused: s.simPaused, rollDir: s.rollDir, rollTimer: s.rollTimer,
      worldSpeed: s.worldSpeed, shipX: g.kin.shipPos.x, projActive: g.arenas.getStats().projActive,
    };
  })()`);

const snapCanvas = (evalJS) =>
  evalJS(`(() => {
    const c = document.querySelector('canvas');
    const r = c.getBoundingClientRect();
    const internal = window.__IRON_BASTION__?.postfx?.getInternalSize?.() || { width: c.width, height: c.height };
    return {
      innerW: window.innerWidth, innerH: window.innerHeight,
      rectW: Math.round(r.width), rectH: Math.round(r.height),
      left: Math.round(r.left), top: Math.round(r.top),
      bufW: c.width, bufH: c.height,
      internalW: internal.width, internalH: internal.height,
    };
  })()`);

const snapDom = (evalJS) =>
  evalJS(`(() => {
    const disp = (id) => getComputedStyle(document.getElementById(id)).display;
    return {
      touchMode: document.body.classList.contains('touch-mode'),
      photoMode: document.body.classList.contains('photo-mode'),
      controls: disp('touch-controls'),
      rotate: disp('rotate-overlay'),
      photoBar: disp('touch-photo-bar'),
      fullscreenBtn: disp('btn-fullscreen'),
      bankLBtn: disp('touch-btn-bank-l'),
      bankRBtn: disp('touch-btn-bank-r'),
    };
  })()`);

async function tap(touch, call, evalJS, id) {
  const p = await centerOf(evalJS, id);
  await touch.down(0, p.x, p.y);
  await waitFrames(call, 1);
  await touch.up(0);
}

async function hold(touch, evalJS, touchId, id) {
  const p = await centerOf(evalJS, id);
  await touch.down(touchId, p.x, p.y);
}

async function flightPhase(session, touch, report) {
  const { call, evalJS } = session;
  await tap(touch, call, evalJS, 'btn-play');
  await waitUntil(
    evalJS,
    'window.__IRON_BASTION__.state.started && getComputedStyle(document.getElementById("touch-controls")).display === "block"',
    { label: 'touch flight start' }
  );
  await waitFrames(call, 2);
  report.domFlight = await snapDom(evalJS);
  report.before = await snapState(evalJS);

  await touch.down(1, 150, 260);
  await waitFrames(call, 1);
  await touch.move(1, 220, 260);
  await hold(touch, evalJS, 2, 'touch-btn-fire');
  await hold(touch, evalJS, 3, 'touch-btn-boost');
  const minShipX = report.before.shipX + 1.2;
  await waitUntil(
    evalJS,
    `(() => { const g = window.__IRON_BASTION__; return g.state.touchX > 0.5 && g.kin.shipPos.x > ${minShipX} && g.state.worldSpeed > 82 && g.arenas.getStats().projActive > 0; })()`,
    { label: 'touch stick + fire + boost' }
  );
  await waitFrames(call, 1);
  report.flight = await snapState(evalJS);
  report.shots.push(await captureScreenshot(call, outDir, 'touch_flight.png'));

  await evalJS(`(() => {
    window.__swipeLog = [];
    const z = document.getElementById('touch-action-zone');
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      z.addEventListener(t, (e) => window.__swipeLog.push([t, Math.round(e.timeStamp), Math.round(e.clientX), Math.round(e.clientY)]));
    }
  })()`);
  // Pipeline touchStart + touchMove without a SwiftShader frame round-trip stall between them
  await Promise.all([touch.down(4, 600, 110), touch.move(4, 690, 112)]);
  await waitUntil(evalJS, 'window.__IRON_BASTION__.state.rollDir === -1', { label: 'touch swipe roll' });
  report.swipe = await snapState(evalJS);
  report.swipeLog = await evalJS('window.__swipeLog');
  await touch.up(4);

  await touch.up(1);
  await touch.up(2);
  await touch.up(3);
  await waitUntil(
    evalJS,
    'window.__IRON_BASTION__.state.touchX === 0 && window.__IRON_BASTION__.state.fireHeld === false',
    {
      label: 'touch release inputs',
    }
  );
  // Hold BANK L to verify touch Wing Bank (+1) then release
  await hold(touch, evalJS, 5, 'touch-btn-bank-l');
  await waitUntil(evalJS, 'window.__IRON_BASTION__.state.touchBank === 1', { label: 'touch bank left hold' });
  report.bankHold = await snapState(evalJS);
  await touch.up(5);
  await waitUntil(evalJS, 'window.__IRON_BASTION__.state.touchBank === 0', { label: 'touch bank release' });
  report.released = await snapState(evalJS);
}

async function photoPhase(session, touch, report) {
  const { call, evalJS } = session;
  await tap(touch, call, evalJS, 'touch-btn-photo');
  await waitUntil(
    evalJS,
    'document.body.classList.contains("photo-mode") && window.__IRON_BASTION__.state.simPaused',
    {
      label: 'touch photo enter',
    }
  );
  await waitFrames(call, 2);
  report.domPhoto = await snapDom(evalJS);
  report.photo = await snapState(evalJS);
  report.shots.push(await captureScreenshot(call, outDir, 'touch_photo.png'));
  await tap(touch, call, evalJS, 'touch-photo-resume');
  await waitUntil(
    evalJS,
    '!document.body.classList.contains("photo-mode") && !window.__IRON_BASTION__.state.simPaused',
    { label: 'touch photo resume' }
  );
  report.resumed = await snapState(evalJS);
}

const canvasFits = (s) =>
  s.rectW === s.innerW &&
  s.rectH === s.innerH &&
  s.left === 0 &&
  s.top === 0 &&
  s.bufW === s.internalW &&
  s.bufH === s.internalH;

async function setViewport(call, evalJS, v) {
  await call('Emulation.setDeviceMetricsOverride', {
    width: v.width,
    height: v.height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await waitUntil(
    evalJS,
    `(() => { const c = document.querySelector('canvas'); const r = c.getBoundingClientRect(); return window.innerWidth === ${v.width} && window.innerHeight === ${v.height} && Math.round(r.width) === ${v.width} && Math.round(r.height) === ${v.height}; })()`,
    { label: `viewport ${v.width}x${v.height}` }
  );
  await waitFrames(call, 2);
}

/** Regression: the WebGL canvas must always fill the viewport (rotation / resize / fullscreen). */
async function canvasPhase(session, report) {
  const { evalJS, call } = session;
  report.canvasInitial = await snapCanvas(evalJS);
  await setViewport(call, evalJS, { width: 700, height: 320 });
  report.canvasSmaller = await snapCanvas(evalJS);
  await setViewport(call, evalJS, PORTRAIT);
  report.canvasPortrait = await snapCanvas(evalJS);
  await setViewport(call, evalJS, LANDSCAPE);
  report.canvasRestored = await snapCanvas(evalJS);
}

async function pauseAndCriticalPhase(session, touch, report) {
  const { call, evalJS } = session;
  // 1. Tap dedicated touch PAUSE button -> verify Screen 06 modal + simTime frozen -> tap RESUME
  await tap(touch, call, evalJS, 'touch-btn-pause');
  await waitUntil(
    evalJS,
    'document.getElementById("pause-screen").classList.contains("active") && window.__IRON_BASTION__.state.userPaused',
    { label: 'touch pause open' }
  );
  const t1 = await evalJS('window.__IRON_BASTION__.state.simTime');
  await waitFrames(call, 8);
  const t2 = await evalJS('window.__IRON_BASTION__.state.simTime');
  report.shots.push(await captureScreenshot(call, outDir, 'touch_pause.png'));
  await tap(touch, call, evalJS, 'btn-pause-resume');
  await waitUntil(
    evalJS,
    '!document.getElementById("pause-screen").classList.contains("active") && !window.__IRON_BASTION__.state.userPaused',
    { label: 'touch pause resume' }
  );
  report.pause = { frozen: t1 === t2, t1, t2, resumed: true };

  // 2. Critical state HUD footprint check on 844x390 landscape phone
  await evalJS(`(() => {
    const g = window.__IRON_BASTION__;
    g.state.phaseInvulnTimer = 0;
    g.state.invulnTimer = 0;
    g.state.shield = 20;
    g.state.shipDamage.perf.integrityPct = 41;
    for (let i = 0; i < 6; i++) g.stepPhysics(1 / 60);
    g.state.invulnTimer = 15;
    g.state.terrainInvulnTimer = 15;
    g.state.shipDamage.perf.integrityPct = 41;
  })()`);
  await waitFrames(call, 6);
  report.shots.push(await captureScreenshot(call, outDir, 'touch_critical.png'));
  report.criticalHud = await evalJS(`(() => {
    const crit = document.getElementById('crit-banner').getBoundingClientRect();
    const vitals = document.querySelector('.hud-top-left');
    const vr = vitals.getBoundingClientRect();
    const hintsDisp = getComputedStyle(document.getElementById('hud-hints')).display;
    const devDisp = getComputedStyle(document.querySelector('.hud-dev-bar')).display;
    return {
      critTop: Math.round(crit.top),
      critBottom: Math.round(crit.bottom),
      vitalsHeight: Math.round(vr.height),
      vitalsOverflowX: vitals.scrollWidth > vitals.clientWidth,
      hintsHidden: hintsDisp === 'none',
      devBarHidden: devDisp === 'none',
    };
  })()`);
}

async function runLandscape(url) {
  const session = await openSession(url, 'TOUCH_LANDSCAPE', LANDSCAPE);
  const report = { shots: [] };
  try {
    report.pre = await waitForGame(session.evalJS);
    report.domStart = await snapDom(session.evalJS);
    await canvasPhase(session, report);
    const touch = createTouchDevice(session.call);
    await flightPhase(session, touch, report);
    await photoPhase(session, touch, report);
    await pauseAndCriticalPhase(session, touch, report);
    report.errors = session.errors;
    return report;
  } finally {
    session.close();
  }
}

async function runPortrait(url) {
  const session = await openSession(url, 'TOUCH_PORTRAIT', PORTRAIT);
  try {
    await waitForGame(session.evalJS);
    await waitUntil(
      session.evalJS,
      'Number.parseFloat(getComputedStyle(document.getElementById("splash-screen")).opacity) === 0',
      { label: 'portrait splash faded' }
    );
    const touch = createTouchDevice(session.call);
    const domStart = await snapDom(session.evalJS);
    const canvas = await snapCanvas(session.evalJS);
    const startShot = await captureScreenshot(session.call, outDir, 'touch_portrait_start.png');

    // Settings modal must be reachable and usable in portrait from intro briefing
    await tap(touch, session.call, session.evalJS, 'bf-settings-chip');
    await waitUntil(session.evalJS, 'document.getElementById("pause-screen").classList.contains("active")', {
      label: 'portrait settings open',
    });
    const domSettings = await snapDom(session.evalJS);
    const settingsShot = await captureScreenshot(session.call, outDir, 'touch_portrait_settings.png');
    await tap(touch, session.call, session.evalJS, 'btn-pause-resume');
    await waitUntil(session.evalJS, '!document.getElementById("pause-screen").classList.contains("active")', {
      label: 'portrait settings closed',
    });

    // Launching flight in portrait brings up the rotate overlay, with Pause escape hatch
    await tap(touch, session.call, session.evalJS, 'btn-play');
    await waitUntil(
      session.evalJS,
      'window.__IRON_BASTION__.state.started && getComputedStyle(document.getElementById("rotate-overlay")).display === "flex"',
      { label: 'portrait rotate overlay in flight' }
    );
    const domFlight = await snapDom(session.evalJS);
    const flightShot = await captureScreenshot(session.call, outDir, 'touch_portrait.png');

    await tap(touch, session.call, session.evalJS, 'btn-rotate-pause');
    await waitUntil(
      session.evalJS,
      'document.getElementById("pause-screen").classList.contains("active") && getComputedStyle(document.getElementById("rotate-overlay")).display === "none"',
      { label: 'portrait rotate overlay hidden when paused' }
    );
    const domPaused = await snapDom(session.evalJS);

    return {
      dom: domFlight,
      domStart,
      domSettings,
      domFlight,
      domPaused,
      canvas,
      shots: [startShot, settingsShot, flightShot],
      errors: session.errors,
    };
  } finally {
    session.close();
  }
}

function evaluate(land, portrait) {
  const checks = {
    touchModeOn: land.domStart.touchMode === true,
    rotateHiddenInLandscape: land.domStart.rotate === 'none',
    canvasFullscreenInitial: canvasFits(land.canvasInitial),
    canvasFullscreenAfterResize: canvasFits(land.canvasSmaller),
    canvasFullscreenAfterRotation: canvasFits(land.canvasPortrait),
    canvasFullscreenAfterRestore: canvasFits(land.canvasRestored),
    canvasFullscreenPortraitLoad: canvasFits(portrait.canvas),
    controlsVisibleInFlight: land.domFlight.controls === 'block',
    stickSteers: land.flight.touchX > 0.5 && land.flight.shipX > land.before.shipX + 1,
    autoFireOn: land.flight.autoFire === true && land.flight.projActive > 0,
    fireButtonHeld: land.flight.fireHeld === true && land.flight.rmbHeld === true,
    boostHeld: land.flight.worldSpeed > 80,
    swipeRolls: land.swipe.rollDir === -1,
    bankButtonsVisibleAndHold:
      land.domFlight.bankLBtn === 'flex' &&
      land.domFlight.bankRBtn === 'flex' &&
      land.bankHold?.touchBank === 1 &&
      land.released?.touchBank === 0,
    fullscreenBtnVisibleOnTouch: land.domFlight.fullscreenBtn === 'flex',
    releaseClearsInput: land.released.touchX === 0 && land.released.fireHeld === false,
    photoModeOnTouch:
      land.domPhoto.photoMode === true && land.domPhoto.photoBar === 'flex' && land.photo.simPaused,
    photoResumeOnTouch: land.resumed.simPaused === false,
    touchPauseWorks: land.pause?.frozen === true && land.pause?.resumed === true,
    critBannerClearsCenter: land.criticalHud?.critBottom > 0 && land.criticalHud?.critBottom <= 105,
    compactMobileVitals: land.criticalHud?.vitalsHeight <= 115 && land.criticalHud?.vitalsOverflowX === false,
    touchChromeClean: land.criticalHud?.hintsHidden === true && land.criticalHud?.devBarHidden === true,
    portraitBriefingAccessible: portrait.domStart.touchMode === true && portrait.domStart.rotate === 'none',
    portraitSettingsAccessible: portrait.domSettings.rotate === 'none',
    rotateOverlayInPortraitFlight: portrait.domFlight.touchMode === true && portrait.domFlight.rotate === 'flex',
    rotateOverlayHiddenWhenPaused: portrait.domPaused.rotate === 'none',
    noConsoleErrors: land.errors.length === 0 && portrait.errors.length === 0,
  };
  return checks;
}

async function main() {
  const httpPort = await getFreePort();
  const srv = startStaticServer(httpPort);
  try {
    const url = `http://127.0.0.1:${httpPort}/index.html?touch=1`;
    const land = await runLandscape(url);
    const portrait = await runPortrait(url);
    const checks = evaluate(land, portrait);
    console.log(JSON.stringify({ land, portrait, checks }, null, 2));
    if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
