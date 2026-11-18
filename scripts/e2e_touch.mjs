import {
  getFreePort,
  startStaticServer,
  openSession,
  waitForGame,
  captureScreenshot,
  createTouchDevice,
  sleep,
} from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e';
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
      touchX: s.touchX, touchY: s.touchY, fireHeld: s.fireHeld, rmbHeld: s.rmbHeld,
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
    };
  })()`);

async function tap(touch, evalJS, id) {
  const p = await centerOf(evalJS, id);
  await touch.down(0, p.x, p.y);
  await sleep(80);
  await touch.up(0);
}

async function hold(touch, evalJS, touchId, id) {
  const p = await centerOf(evalJS, id);
  await touch.down(touchId, p.x, p.y);
}

async function flightPhase(session, touch, report) {
  const { evalJS } = session;
  await tap(touch, evalJS, 'btn-play');
  await sleep(1500);
  report.domFlight = await snapDom(evalJS);
  report.before = await snapState(evalJS);

  await touch.down(1, 150, 260);
  await sleep(60);
  await touch.move(1, 220, 260);
  await hold(touch, evalJS, 2, 'touch-btn-fire');
  await hold(touch, evalJS, 3, 'touch-btn-boost');
  await sleep(2500);
  report.flight = await snapState(evalJS);
  report.shots.push(await captureScreenshot(session.call, outDir, 'touch_flight.png'));

  await session.evalJS(`(() => {
    window.__swipeLog = [];
    const z = document.getElementById('touch-action-zone');
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      z.addEventListener(t, (e) => window.__swipeLog.push([t, Math.round(e.timeStamp), Math.round(e.clientX), Math.round(e.clientY)]));
    }
  })()`);
  await touch.down(4, 600, 110);
  await touch.move(4, 690, 112);
  // Chrome aligns pointermove to animation frames; SwiftShader runs ~2 FPS, so wait for delivery.
  await sleep(1200);
  report.swipe = await snapState(evalJS);
  report.swipeLog = await evalJS('window.__swipeLog');
  await touch.up(4);

  await touch.up(1);
  await touch.up(2);
  await touch.up(3);
  await sleep(200);
  report.released = await snapState(evalJS);
}

async function photoPhase(session, touch, report) {
  const { evalJS } = session;
  await tap(touch, evalJS, 'touch-btn-photo');
  await sleep(400);
  report.domPhoto = await snapDom(evalJS);
  report.photo = await snapState(evalJS);
  report.shots.push(await captureScreenshot(session.call, outDir, 'touch_photo.png'));
  await tap(touch, evalJS, 'touch-photo-resume');
  await sleep(300);
  report.resumed = await snapState(evalJS);
}

const canvasFits = (s) =>
  s.rectW === s.innerW &&
  s.rectH === s.innerH &&
  s.left === 0 &&
  s.top === 0 &&
  s.bufW === s.internalW &&
  s.bufH === s.internalH;

async function setViewport(call, v) {
  await call('Emulation.setDeviceMetricsOverride', {
    width: v.width,
    height: v.height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(1500);
}

/** Regression: the WebGL canvas must always fill the viewport (rotation / resize / fullscreen). */
async function canvasPhase(session, report) {
  const { evalJS, call } = session;
  report.canvasInitial = await snapCanvas(evalJS);
  await setViewport(call, { width: 700, height: 320 });
  report.canvasSmaller = await snapCanvas(evalJS);
  await setViewport(call, PORTRAIT);
  report.canvasPortrait = await snapCanvas(evalJS);
  await setViewport(call, LANDSCAPE);
  report.canvasRestored = await snapCanvas(evalJS);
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
    const dom = await snapDom(session.evalJS);
    const canvas = await snapCanvas(session.evalJS);
    const shot = await captureScreenshot(session.call, outDir, 'touch_portrait.png');
    return { dom, canvas, shot, errors: session.errors };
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
    releaseClearsInput: land.released.touchX === 0 && land.released.fireHeld === false,
    photoModeOnTouch:
      land.domPhoto.photoMode === true && land.domPhoto.photoBar === 'flex' && land.photo.simPaused,
    photoResumeOnTouch: land.resumed.simPaused === false,
    rotateOverlayInPortrait: portrait.dom.touchMode === true && portrait.dom.rotate === 'flex',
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
