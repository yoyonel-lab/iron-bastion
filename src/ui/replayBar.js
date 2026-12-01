const REPLAY_SPEEDS = Object.freeze([0.5, 1, 2, 4]);

function makeControlBtn(doc, label, onClick) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.style.cssText =
    'background:rgba(15,25,38,0.9);color:#d7eeff;border:1px solid rgba(87,230,255,0.42);border-radius:5px;padding:4px 9px;font:600 11px/1.25 monospace;cursor:pointer;touch-action:manipulation;';
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return btn;
}

function styleBtnActive(btn, active) {
  btn.style.borderColor = active ? '#57e6ff' : 'rgba(87,230,255,0.28)';
  btn.style.background = active ? 'rgba(26,74,98,0.94)' : 'rgba(15,25,38,0.88)';
  btn.style.color = active ? '#ffffff' : '#cfe8ff';
}

export function formatReplayAudioBadge(bgm, paused) {
  if (!bgm) return 'BGM --';
  const track = bgm.trackKey || 'idle';
  const simStr = Number.isFinite(bgm.songTimeSec) ? `${bgm.songTimeSec.toFixed(2)}s` : '--';
  if (bgm.audioCtxState !== 'running') {
    return `BGM ${track} · sim ${simStr} · AUDIO LOCKED`;
  }
  if (paused) {
    return `BGM ${track} · sim ${simStr} · PAUSED · R${bgm.resyncCount || 0}`;
  }
  if (bgm.fastForwardMuted) {
    return `BGM ${track} · sim ${simStr} · FF-MUTE (${bgm.speedMul}x) · R${bgm.resyncCount || 0}`;
  }
  const ctxStr = Number.isFinite(bgm.audioCtxSongTimeSec) ? `${bgm.audioCtxSongTimeSec.toFixed(2)}s` : '--';
  const drift = Number.isFinite(bgm.driftMs) ? `${bgm.driftMs >= 0 ? '+' : ''}${Math.round(bgm.driftMs)}ms` : '--';
  return `BGM ${track} · sim ${simStr} · ctx ${ctxStr} · Δ ${drift} · R${bgm.resyncCount || 0}`;
}

/**
 * Compact replay playback bar mounted ONLY during `?replay=...` (non-capture, non-attract).
 * Enables zero-console testing of Pause/Resume, 0.5x/1x/2x/4x speed, Restart, audio unlock,
 * and live WebAudio <-> simTime drift telemetry on both Desktop and Mobile touch.
 */
export function createReplayBar({
  state,
  audio,
  getLoopRef = () => null,
  onRestart = null,
  doc = globalThis.document,
}) {
  let disposed = false;
  let lastRenderMs = -1;

  const bar = doc.createElement('div');
  bar.id = 'replay-playback-bar';
  bar.style.cssText =
    'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:920;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;max-width:min(520px,94vw);padding:6px 10px;background:rgba(6,13,22,0.9);border:1px solid rgba(87,230,255,0.48);border-radius:10px;font:11px/1.3 monospace;color:#d7eeff;backdrop-filter:blur(6px);pointer-events:auto;';

  const unlockAudio = () => {
    audio?.init?.();
    if (audio?.sound?.ctx?.state === 'suspended') audio.sound.ctx.resume?.().catch?.(() => {});
  };

  const setPaused = (nextPaused) => {
    unlockAudio();
    const paused = Boolean(nextPaused);
    state.userPaused = paused;
    if (paused) {
      audio?.silenceEngine?.();
      audio?.setPauseDuck?.(true);
    } else {
      audio?.setPauseDuck?.(false);
      getLoopRef?.()?.flushResumeClock?.();
    }
    syncControls();
  };

  const setSpeed = (mul) => {
    unlockAudio();
    state.debugSpeedMul = mul;
    audio?.setSimSpeed?.(mul);
    syncControls();
  };

  const triggerRestart = () => {
    unlockAudio();
    state.userPaused = false;
    state.debugSpeedMul = 1;
    audio?.setPauseDuck?.(false);
    audio?.setSimSpeed?.(1);
    Promise.resolve(onRestart?.()).catch(() => {});
    getLoopRef?.()?.flushResumeClock?.();
    syncControls();
  };

  const unlockBtn = makeControlBtn(doc, 'Audio', () => {
    unlockAudio();
    syncControls();
  });
  unlockBtn.id = 'replay-btn-audio';
  unlockBtn.style.borderColor = '#fbbf24';
  unlockBtn.style.color = '#fde68a';

  const pauseBtn = makeControlBtn(doc, 'Pause', () => setPaused(!state.userPaused));
  pauseBtn.id = 'replay-btn-pause';

  const speedBtns = REPLAY_SPEEDS.map((spd) => {
    const b = makeControlBtn(doc, `${spd}x`, () => setSpeed(spd));
    b.dataset.speed = String(spd);
    return b;
  });

  const restartBtn = makeControlBtn(doc, 'Restart', triggerRestart);
  restartBtn.id = 'replay-btn-restart';

  const badgeEl = doc.createElement('span');
  badgeEl.id = 'replay-audio-badge';
  badgeEl.style.cssText = 'color:#7de3ff;padding-left:4px;white-space:nowrap;';

  bar.appendChild(unlockBtn);
  bar.appendChild(pauseBtn);
  for (const b of speedBtns) bar.appendChild(b);
  bar.appendChild(restartBtn);
  bar.appendChild(badgeEl);
  doc.body?.appendChild?.(bar);

  function syncControls() {
    if (disposed) return;
    const bgm = audio?.getBgmState?.() ?? null;
    const paused = Boolean(state.userPaused || state.debugClockPaused);
    const speed = state.debugSpeedMul ?? 1;
    unlockBtn.style.display = bgm?.audioCtxState === 'running' ? 'none' : '';
    pauseBtn.textContent = paused ? 'Play' : 'Pause';
    styleBtnActive(pauseBtn, paused);
    for (let i = 0; i < REPLAY_SPEEDS.length; i++) {
      styleBtnActive(speedBtns[i], Math.abs(speed - REPLAY_SPEEDS[i]) < 0.01);
    }
    badgeEl.textContent = formatReplayAudioBadge(bgm, paused);
  }

  function render(nowMs = performance.now()) {
    if (disposed) return;
    if (lastRenderMs >= 0 && nowMs - lastRenderMs < 100) return;
    lastRenderMs = nowMs;
    syncControls();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    bar.remove?.();
  }

  syncControls();
  return {
    element: bar,
    render,
    syncControls,
    setPaused,
    setSpeed,
    restart: triggerRestart,
    dispose,
  };
}
