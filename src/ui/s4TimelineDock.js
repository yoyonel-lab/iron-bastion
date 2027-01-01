// @ts-check
/**
 * Lazy-loaded interactive flight timeline dock for `?demo=s4-island` (`task play:s4`).
 * Pure presentation layer (`src/ui/`): receives `syncRailFrame` and `stage` callbacks from `src/app/`.
 * @module ui/s4TimelineDock
 */
import { el, mkBtn, setBtnActive } from './inspectorDom.js';

const SPEED_PRESETS = Object.freeze([0.25, 0.5, 1, 2, 4]);
const STEP_METERS = 120;
const FALLBACK_TOTAL_LENGTH = 3590;
const END_MARGIN_METERS = 20;
const BLOCKED_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'wheel',
  'touchstart',
];
const DOCK_CSS =
  'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9998;display:flex;flex-direction:column;' +
  'gap:5px;max-width:calc(100vw - 24px);padding:8px 12px;background:rgba(6,13,22,0.82);' +
  'border:1px solid rgba(87,230,255,0.42);border-radius:12px;backdrop-filter:blur(8px);' +
  'box-shadow:0 8px 28px rgba(0,0,0,0.45);font:11px/1.2 monospace;color:#d7eeff;pointer-events:auto;user-select:none;';
const ROW_CSS = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:center;';
const DIVIDER_CSS = 'width:1px;height:16px;background:rgba(87,230,255,0.22);margin:0 2px;';
const SLIDER_CSS = 'flex:1 1 260px;min-width:180px;height:6px;accent-color:#57e6ff;cursor:pointer;margin:0 4px;';
const READOUT_CSS =
  'min-width:96px;text-align:right;color:#9ce8ff;font:600 11px/1.2 monospace;white-space:nowrap;';

/** Default Sector 04 flight timeline chapters (arc-length `s` in meters). */
export const S4_TIMELINE_CHAPTERS = Object.freeze([
  Object.freeze({ id: 'horizon', key: '1', label: '1 Horizon', s: 200 }),
  Object.freeze({ id: 'approach', key: '2', label: '2 Approche', s: 1600 }),
  Object.freeze({ id: 'shore', key: '3', label: '3 Rivage', s: 2620 }),
  Object.freeze({ id: 'beach', key: '4', label: '4 Plage', s: 2860 }),
  Object.freeze({ id: 'cirque', key: '5', label: '5 Cirque', s: 3320 }),
]);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const findActiveChapter = (s) => {
  let active = S4_TIMELINE_CHAPTERS[0];
  for (const ch of S4_TIMELINE_CHAPTERS) if (s + 40 >= ch.s) active = ch;
  return active;
};
const isTypingTarget = (target) => {
  const tag = target?.tagName?.toUpperCase?.() || '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);
};

/**
 * Mounts the Sector 04 interactive timeline dock (scrub, pause/play, speed, loop, chapters, F8 QT).
 * @param {object} opts Dock dependencies passed from `src/app/replayWiring.js`.
 * @param {any} opts.state Mutable simulation state.
 * @param {any} opts.kin Mutable kinematics object (`shipPos`, `shipPrevPos`).
 * @param {() => void} opts.syncRailFrame Invokes `syncV2RailFrameForScroll(state, kin)`.
 * @param {any} opts.stage S4 island stage controller (`update`, `toggleQuadtreeDebug`, `getQuadtreeStats`).
 * @param {() => number} [opts.getShaderTime] Optional shader clock reader for paused scrubs.
 * @param {Document} [opts.doc=document] DOM document.
 * @param {Window} [opts.win=window] Host window.
 * @returns {{ render: () => void, seekToS: (s: number) => number, setPaused: (p: boolean) => boolean, setSpeed: (m: number) => number, dispose: () => void }}
 */
export function createS4TimelineDock({
  state,
  kin,
  syncRailFrame,
  stage,
  getShaderTime = () => state.simTime || 0,
  doc = document,
  win = window,
}) {
  const maxS = Math.max(
    100,
    Math.floor((state.v2Rail?.spline?.totalLength || FALLBACK_TOTAL_LENGTH) - END_MARGIN_METERS)
  );
  let loopEnabled = true,
    disposed = false,
    scrubbing = false;
  let lastHidden = null,
    lastPaused = null,
    lastLoop = null,
    lastSpeed = null,
    lastQt = null;
  let lastChapterId = '',
    lastMeters = -1,
    lastSil = null;

  const isHidden = () =>
    Boolean(
      state.photoActive ||
      state.photoUiHidden ||
      doc.body?.classList?.contains?.('photo-mode') ||
      doc.body?.classList?.contains?.('clean-hud')
    );

  const dock = el(doc, 'div', DOCK_CSS);
  dock.id = 's4-timeline-dock';
  dock.setAttribute('role', 'region');
  dock.setAttribute('aria-label', 'Sector 04 Timeline');
  for (const ev of BLOCKED_EVENTS) dock.addEventListener(ev, (e) => e.stopPropagation());

  const mkAct = (label, title, action, fn, pad = '3px 7px', fs = 11) => {
    const b = mkBtn(doc, label, fn, pad, fs);
    b.title = title;
    b.dataset.s4Action = action;
    return b;
  };
  const playBtn = mkAct('⏸', 'Pause / Lecture (Backspace)', 'pause', () => setPaused(!state.debugClockPaused));
  const loopBtn = mkAct('🔁', 'Boucle automatique', 'loop', () => setLoop(!loopEnabled));
  const qtBtn = mkAct(
    'F8 QT',
    'Debug Quadtree CDLOD (F8)',
    'qt',
    () => (stage?.toggleQuadtreeDebug?.(), render()),
    '2px 7px',
    10
  );
  const silBtn = mkAct(
    'F9 Sil',
    'Debug Silhouette Blender #ff9900 (F9)',
    'sil',
    () => (stage?.toggleSilhouetteDebug?.(), render()),
    '2px 7px',
    10
  );

  const slider = el(doc, 'input', SLIDER_CSS);
  Object.assign(slider, { type: 'range', min: '0', max: String(maxS), step: '1' });
  slider.value = String(Math.round(clamp(state.worldScrollZ || 0, 0, maxS)));
  slider.setAttribute('aria-label', 'Position le long du rail (m)');
  const endScrub = () => ((scrubbing = false), slider.blur?.());
  slider.addEventListener('pointerdown', () => (scrubbing = true));
  for (const ev of ['pointerup', 'pointercancel', 'change']) slider.addEventListener(ev, endScrub);
  slider.addEventListener('input', () => seekToS(Number(slider.value)));

  const readout = el(doc, 'span', READOUT_CSS, `0 / ${maxS} m`);
  const row1 = el(doc, 'div', ROW_CSS);
  row1.append(
    mkAct('⏮', 'Début (0 m)', 'reset', () => seekToS(0)),
    mkAct('⏪', `Reculer ${STEP_METERS} m ([)`, 'back', () => seekToS((state.worldScrollZ || 0) - STEP_METERS)),
    playBtn,
    mkAct('⏩', `Avancer ${STEP_METERS} m (])`, 'fwd', () => seekToS((state.worldScrollZ || 0) + STEP_METERS)),
    loopBtn,
    slider,
    readout
  );
  const speedBtns = SPEED_PRESETS.map((mul) => {
    const b = mkBtn(doc, `${mul}×`, () => setSpeed(mul), '2px 6px', 10);
    return ((b.dataset.s4Speed = String(mul)), b);
  });
  const chapterBtns = S4_TIMELINE_CHAPTERS.map((ch) => {
    const b = mkBtn(doc, ch.label, () => seekToS(ch.s), '2px 7px', 10);
    return ((b.title = `${ch.label} (${ch.s} m, touche ${ch.key})`), (b.dataset.s4Chapter = ch.id), b);
  });
  const row2 = el(doc, 'div', ROW_CSS);
  row2.append(
    ...speedBtns,
    el(doc, 'span', DIVIDER_CSS),
    ...chapterBtns,
    el(doc, 'span', DIVIDER_CSS),
    qtBtn,
    silBtn
  );
  dock.append(row1, row2);
  doc.body?.appendChild?.(dock);

  function seekToS(targetS) {
    const s = clamp(Number(targetS) || 0, 0, maxS);
    state.worldScrollZ = state.prevWorldScrollZ = s;
    syncRailFrame?.();
    if (Number.isFinite(state.v2Rail?.frame?.floorY)) state.plateauY = state.v2Rail.frame.floorY;
    state.prevPlateauY = state.plateauY;
    kin?.shipPrevPos?.copy?.(kin.shipPos);
    stage?.update?.(state, getShaderTime(), s);
    render();
    return s;
  }
  const setPaused = (paused) => ((state.debugClockPaused = Boolean(paused)), render(), state.debugClockPaused);
  const setLoop = (enabled) => ((loopEnabled = Boolean(enabled)), render(), loopEnabled);
  const setSpeed = (mul) => {
    const n = Number(mul);
    return ((state.debugSpeedMul = Number.isFinite(n) && n > 0 ? n : 1), render(), state.debugSpeedMul);
  };

  function syncButtons(curS, paused, speed, qtOn, silOn) {
    if (lastPaused !== paused) ((lastPaused = paused), (playBtn.textContent = paused ? '▶' : '⏸'));
    if (lastLoop !== loopEnabled) ((lastLoop = loopEnabled), setBtnActive(loopBtn, loopEnabled));
    if (lastSpeed !== speed)
      ((lastSpeed = speed), speedBtns.forEach((b, i) => setBtnActive(b, SPEED_PRESETS[i] === speed)));
    const ch = findActiveChapter(curS);
    if (lastChapterId !== ch.id) {
      lastChapterId = ch.id;
      chapterBtns.forEach((b, i) => setBtnActive(b, S4_TIMELINE_CHAPTERS[i].id === ch.id));
    }
    if (lastQt !== qtOn) ((lastQt = qtOn), setBtnActive(qtBtn, qtOn, '#ffb84d'));
    if (lastSil !== silOn) ((lastSil = silOn), setBtnActive(silBtn, silOn, '#ff9900'));
  }

  function render() {
    if (disposed) return;
    if (state.v2Rail) state.v2Rail.bossApproachTriggered = true;
    const rawS = state.worldScrollZ || 0;
    if (!state.debugClockPaused && rawS >= maxS) {
      if (loopEnabled) return void seekToS(0);
      state.debugClockPaused = true;
      return void seekToS(maxS);
    }
    const hidden = isHidden();
    if (lastHidden !== hidden) ((lastHidden = hidden), (dock.style.display = hidden ? 'none' : 'flex'));
    const curS = Math.round(clamp(rawS, 0, maxS));
    if (lastMeters !== curS) {
      lastMeters = curS;
      if (!scrubbing) slider.value = String(curS);
      readout.textContent = `${curS} / ${maxS} m`;
    }
    syncButtons(
      curS,
      Boolean(state.debugClockPaused),
      state.debugSpeedMul ?? 1,
      Boolean(stage?.getQuadtreeStats?.()?.quadtreeDebug),
      Boolean(stage?.getSilhouetteDebug?.())
    );
  }

  function onKeyDown(ev) {
    if (disposed || ev.ctrlKey || ev.metaKey || ev.altKey || isHidden() || isTypingTarget(ev.target)) return;
    if (ev.code === 'Backspace') return (ev.preventDefault(), void setPaused(!state.debugClockPaused));
    if (ev.code === 'BracketLeft')
      return (ev.preventDefault(), void seekToS((state.worldScrollZ || 0) - STEP_METERS));
    if (ev.code === 'BracketRight')
      return (ev.preventDefault(), void seekToS((state.worldScrollZ || 0) + STEP_METERS));
    if (!ev.repeat && ev.code?.startsWith?.('Digit')) {
      const ch = S4_TIMELINE_CHAPTERS.find((c) => c.key === ev.code.slice(5));
      if (ch) (ev.preventDefault(), seekToS(ch.s));
    }
  }

  const getState = () => {
    const s = clamp(state.worldScrollZ || 0, 0, maxS);
    return {
      s,
      maxS,
      paused: Boolean(state.debugClockPaused),
      speed: state.debugSpeedMul ?? 1,
      loop: loopEnabled,
      hidden: isHidden(),
      qtDebug: Boolean(stage?.getQuadtreeStats?.()?.quadtreeDebug),
      chapter: findActiveChapter(s).id,
    };
  };

  win.addEventListener('keydown', onKeyDown);
  const api = { seekToS, setPaused, setSpeed, setLoop, getState };
  /** @type {any} */ (win).__IRON_BASTION_S4_TIMELINE__ = api;
  render();

  function dispose() {
    if (disposed) return;
    disposed = true;
    win.removeEventListener('keydown', onKeyDown);
    dock.remove();
    if (/** @type {any} */ (win).__IRON_BASTION_S4_TIMELINE__ === api)
      delete (/** @type {any} */ (win).__IRON_BASTION_S4_TIMELINE__);
    state.debugSpeedMul = 1;
    state.debugClockPaused = false;
  }

  return { render, seekToS, setPaused, setSpeed, dispose };
}
