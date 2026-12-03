import { GAME_STATE } from '../core/gameFsm.js';

const SPEEDS = [0.25, 0.5, 1];
const BOSS_LABELS = [
  [1, 'S1 Bastion'],
  [2, 'S2 Goliath'],
  [3, 'S3 Boa'],
];

function makeBtn(doc, label, onClick) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.style.cssText =
    'background:rgba(15,25,38,0.88);color:#d7eeff;border:1px solid rgba(87,230,255,0.42);border-radius:4px;padding:3px 8px;font:600 11px/1.3 monospace;cursor:pointer;';
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return btn;
}

function resolveBossRoot(level, boss, canyonBoss, boaBoss) {
  if (level === 3) return boaBoss?.root || null;
  if (level === 2) return canyonBoss?.root || null;
  return boss?.root || null;
}

/**
 * Lightweight ingame Boss Reveal Inspector bar mounted ONLY when `?reveal=1|2|3` is passed.
 * Provides instant S1/S2/S3 replay (`R`), slow-mo (`0.25x/0.5x/1x`), Legacy vs Ingress A/B (`T`),
 * auto-loop, and live FSM / boss coordinates telemetry. Zero DOM/CPU footprint in normal play.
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
  let loopEnabled = true;
  let combatHoldSec = 0;
  state.debugSpeedMul = 1;
  state.debugBossIngressOff = false;

  const bar = doc.createElement('div');
  bar.id = 'reveal-inspector-bar';
  bar.style.cssText =
    'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:900;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;max-width:640px;padding:6px 10px;background:rgba(6,13,22,0.88);border:1px solid rgba(87,230,255,0.45);border-radius:8px;font:11px/1.3 monospace;color:#d7eeff;backdrop-filter:blur(6px);';

  const infoEl = doc.createElement('span');
  infoEl.style.cssText = 'color:#7de3ff;min-width:280px;';

  const triggerLevel = (lvl) => {
    activeLevel = lvl;
    combatHoldSec = 0;
    state.invulnTimer = 9999;
    sim.startBossReveal(lvl);
    syncButtons();
  };

  const lvlBtns = BOSS_LABELS.map(([lvl, label]) => makeBtn(doc, label, () => triggerLevel(lvl)));
  const replayBtn = makeBtn(doc, 'Replay (R)', () => triggerLevel(activeLevel));
  const loopBtn = makeBtn(doc, 'Loop: ON', () => {
    loopEnabled = !loopEnabled;
    combatHoldSec = 0;
    syncButtons();
  });
  const modeBtn = makeBtn(doc, 'Mode: INGRESS (T)', () => {
    state.debugBossIngressOff = !state.debugBossIngressOff;
    triggerLevel(activeLevel);
  });
  const speedBtns = SPEEDS.map((spd) =>
    makeBtn(doc, `${spd}x`, () => {
      state.debugSpeedMul = spd;
      syncButtons();
    })
  );

  function styleToggle(btn, on) {
    btn.style.borderColor = on ? '#57e6ff' : 'rgba(87,230,255,0.28)';
    btn.style.background = on ? 'rgba(26,74,98,0.92)' : 'rgba(15,25,38,0.85)';
  }

  function syncButtons() {
    lvlBtns.forEach((b, i) => styleToggle(b, activeLevel === i + 1));
    speedBtns.forEach((b, i) => styleToggle(b, state.debugSpeedMul === SPEEDS[i]));
    loopBtn.textContent = loopEnabled ? 'Loop: ON' : 'Loop: OFF';
    styleToggle(loopBtn, loopEnabled);
    modeBtn.textContent = state.debugBossIngressOff ? 'Mode: LEGACY (T)' : 'Mode: INGRESS (T)';
    styleToggle(modeBtn, !state.debugBossIngressOff);
  }

  const exitBtn = onExit
    ? makeBtn(doc, 'Exit (ESC)', () => {
        destroy();
        onExit();
      })
    : null;
  if (exitBtn) {
    exitBtn.style.borderColor = 'rgba(255,107,107,0.52)';
    exitBtn.style.color = '#ffb0b8';
  }

  const allButtons = [...lvlBtns, replayBtn, loopBtn, modeBtn, ...speedBtns, ...(exitBtn ? [exitBtn] : [])];
  for (const el of [...allButtons, infoEl]) bar.appendChild?.(el);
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
    } else if (e.code === 'Digit1') triggerLevel(1);
    else if (e.code === 'Digit2') triggerLevel(2);
    else if (e.code === 'Digit3') triggerLevel(3);
  };
  win?.addEventListener?.('keydown', onKeyDown);

  function renderTelemetry() {
    const fsmState = state.fsm?.current || '';
    const root = resolveBossRoot(activeLevel, boss, canyonBoss, boaBoss);
    const p = root ? root.position : { x: 0, y: 0, z: 0 };
    const sc = root ? root.scale.x : 1;
    infoEl.textContent = `${fsmState} | t=${(state.bossRevealT ?? 1).toFixed(2)} | z=${p.z.toFixed(1)} y=${p.y.toFixed(1)} sc=${sc.toFixed(2)} | P=Photo`;
  }

  function tick(dt) {
    const fsmState = state.fsm?.current || '';
    if (fsmState === GAME_STATE.BOSS_COMBAT) {
      state.invulnTimer = 9999;
      if (loopEnabled) {
        combatHoldSec += dt;
        if (combatHoldSec >= 1.6) {
          triggerLevel(activeLevel);
          return;
        }
      }
    } else {
      combatHoldSec = 0;
    }
    renderTelemetry();
  }

  function destroy() {
    win?.removeEventListener?.('keydown', onKeyDown);
    bar.remove?.();
  }

  triggerLevel(activeLevel);
  return { triggerLevel, tick, render: renderTelemetry, destroy, bar, buttons: allButtons };
}
