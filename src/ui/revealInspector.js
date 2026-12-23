// @ts-check
import { GAME_STATE } from '../core/gameFsm.js';
import { el, mkBtn } from './inspectorDom.js';

const SPEEDS = [0.25, 0.5, 1];
/** @type {ReadonlyArray<[number, string]>} */
const BOSS_LABELS = [
  [1, 'S1 Bastion'],
  [2, 'S2 Goliath'],
  [3, 'S3 Boa'],
];
const REVEAL_INVULN_HOLD_SEC = 9999;
const COMBAT_LOOP_HOLD_SEC = 1.6;

/**
 * @typedef {object} RevealInspectorController
 * @property {(lvl: number) => void} triggerLevel Restarts boss reveal cinematic for sector level 1..3.
 * @property {(dt: number) => void} tick Advances combat-hold loop timer and refreshes telemetry readout.
 * @property {() => void} render Updates telemetry readout from active boss root transform.
 * @property {() => void} destroy Removes keyboard listener and inspector bar DOM node.
 * @property {HTMLDivElement} bar Root inspector bar element.
 * @property {HTMLButtonElement[]} buttons Mounted control buttons.
 */

/**
 * Lightweight ingame Boss Reveal Inspector bar mounted ONLY when `?reveal=1|2|3` is passed.
 * @param {object} opts Inspector dependencies.
 * @param {any} opts.state Mutable simulation state.
 * @param {any} opts.sim Simulation controller exposing `startBossReveal(level)`.
 * @param {any} opts.boss Sector 1 boss instance.
 * @param {any} opts.canyonBoss Sector 2 boss instance.
 * @param {any} opts.boaBoss Sector 3 boss instance.
 * @param {number} [opts.initialLevel=1] Initial boss sector (`1`, `2`, or `3`).
 * @param {(() => void)|null} [opts.onExit=null] Optional callback when exiting inspector via button or `Escape`.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Window} [opts.win=globalThis.window] Window host for hotkey listener.
 * @returns {RevealInspectorController}
 */
export function createRevealInspector({
  state,
  sim,
  boss,
  canyonBoss,
  boaBoss,
  initialLevel = 1,
  onExit = null,
  doc = globalThis.document,
  win = globalThis.window,
}) {
  let activeLevel = initialLevel === 2 || initialLevel === 3 ? initialLevel : 1;
  let loopEnabled = true,
    combatHoldSec = 0;
  state.debugSpeedMul = 1;
  state.debugBossIngressOff = false;

  const bar = el(
    doc,
    'div',
    'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:900;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;max-width:640px;padding:6px 10px;background:rgba(6,13,22,0.88);border:1px solid rgba(87,230,255,0.45);border-radius:8px;font:11px/1.3 monospace;color:#d7eeff;backdrop-filter:blur(6px);'
  );
  bar.id = 'reveal-inspector-bar';
  const infoEl = el(doc, 'span', 'color:#7de3ff;min-width:280px;');

  const btn = (lbl, fn) => mkBtn(doc, lbl, fn, '3px 8px', 11);
  const triggerLevel = (lvl) => {
    activeLevel = lvl;
    combatHoldSec = 0;
    state.invulnTimer = REVEAL_INVULN_HOLD_SEC;
    sim.startBossReveal(lvl);
    syncButtons();
  };

  const lvlBtns = BOSS_LABELS.map(([lvl, label]) => btn(label, () => triggerLevel(lvl)));
  const replayBtn = btn('Replay (R)', () => triggerLevel(activeLevel));
  const loopBtn = btn('Loop: ON', () => {
    loopEnabled = !loopEnabled;
    combatHoldSec = 0;
    syncButtons();
  });
  const modeBtn = btn('Mode: INGRESS (T)', () => {
    state.debugBossIngressOff = !state.debugBossIngressOff;
    triggerLevel(activeLevel);
  });
  const speedBtns = SPEEDS.map((spd) =>
    btn(`${spd}x`, () => {
      state.debugSpeedMul = spd;
      syncButtons();
    })
  );

  const styleToggle = (b, on) => {
    b.style.borderColor = on ? '#57e6ff' : 'rgba(87,230,255,0.28)';
    b.style.background = on ? 'rgba(26,74,98,0.92)' : 'rgba(15,25,38,0.85)';
  };

  function syncButtons() {
    lvlBtns.forEach((b, i) => styleToggle(b, activeLevel === i + 1));
    speedBtns.forEach((b, i) => styleToggle(b, state.debugSpeedMul === SPEEDS[i]));
    loopBtn.textContent = loopEnabled ? 'Loop: ON' : 'Loop: OFF';
    styleToggle(loopBtn, loopEnabled);
    modeBtn.textContent = state.debugBossIngressOff ? 'Mode: LEGACY (T)' : 'Mode: INGRESS (T)';
    styleToggle(modeBtn, !state.debugBossIngressOff);
  }

  const exitBtn = onExit
    ? btn('Exit (ESC)', () => {
        destroy();
        onExit();
      })
    : null;
  if (exitBtn) {
    exitBtn.style.borderColor = 'rgba(255,107,107,0.52)';
    exitBtn.style.color = '#ffb0b8';
  }

  const allButtons = [...lvlBtns, replayBtn, loopBtn, modeBtn, ...speedBtns, ...(exitBtn ? [exitBtn] : [])];
  for (const node of [...allButtons, infoEl]) bar.appendChild?.(node);
  doc.body?.appendChild?.(bar);
  syncButtons();

  const onKeyDown = (e) => {
    if (state.fsm?.current === GAME_STATE.PAUSED_PHOTO) return;
    if (e.code === 'Escape' && onExit) {
      destroy();
      onExit();
    } else if (e.code === 'KeyR') triggerLevel(activeLevel);
    else if (e.code === 'KeyT') {
      state.debugBossIngressOff = !state.debugBossIngressOff;
      triggerLevel(activeLevel);
    } else if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') triggerLevel(Number(e.code[5]));
  };
  win?.addEventListener?.('keydown', onKeyDown);

  function renderTelemetry() {
    const root = activeLevel === 3 ? boaBoss?.root : activeLevel === 2 ? canyonBoss?.root : boss?.root;
    const p = root ? root.position : { x: 0, y: 0, z: 0 };
    infoEl.textContent = `${state.fsm?.current || ''} | t=${(state.bossRevealT ?? 1).toFixed(2)} | z=${p.z.toFixed(1)} y=${p.y.toFixed(1)} sc=${(root ? root.scale.x : 1).toFixed(2)} | P=Photo`;
  }

  function tick(dt) {
    if (state.fsm?.current === GAME_STATE.BOSS_COMBAT) {
      state.invulnTimer = REVEAL_INVULN_HOLD_SEC;
      if (loopEnabled && (combatHoldSec += dt) >= COMBAT_LOOP_HOLD_SEC) return triggerLevel(activeLevel);
    } else combatHoldSec = 0;
    renderTelemetry();
  }

  function destroy() {
    win?.removeEventListener?.('keydown', onKeyDown);
    bar.remove?.();
  }

  triggerLevel(activeLevel);
  return { triggerLevel, tick, render: renderTelemetry, destroy, bar, buttons: allButtons };
}
