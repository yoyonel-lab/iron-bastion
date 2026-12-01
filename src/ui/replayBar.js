const REPLAY_SPEEDS = Object.freeze([0.5, 1, 2, 4]);
const SECTOR_LEVELS = Object.freeze([1, 2, 3]);

function makeControlBtn(doc, label, onClick) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.style.cssText =
    'background:rgba(15,25,38,0.9);color:#d7eeff;border:1px solid rgba(87,230,255,0.42);border-radius:5px;padding:3px 7px;font:600 11px/1.2 monospace;cursor:pointer;touch-action:manipulation;white-space:nowrap;';
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return btn;
}

function styleBtnActive(btn, active, warmAccent = false) {
  const inactiveBorder = warmAccent ? 'rgba(68,245,154,0.68)' : 'rgba(87,230,255,0.28)';
  btn.style.borderColor = active ? '#57e6ff' : inactiveBorder;
  btn.style.background = active ? 'rgba(26,74,98,0.94)' : 'rgba(15,25,38,0.88)';
  btn.style.color = active ? '#ffffff' : warmAccent ? '#9ffad0' : '#cfe8ff';
}

export function formatReplayTime(ticks, tickHz = 60) {
  const safeHz = tickHz > 0 ? tickHz : 60;
  const totalSec = Math.max(0, Math.floor((Number(ticks) || 0) / safeHz));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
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

function triggerBinaryDownload(doc, bytes, filename) {
  if (typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') return false;
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const href = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = filename || 'iron-bastion.ibr2';
  doc.body?.appendChild?.(a);
  a.click?.();
  a.remove?.();
  setTimeout(() => URL.revokeObjectURL?.(href), 1000);
  return true;
}

function createTimelineRow(doc, { unlockAudio, controller, onScrubStateChange, onSync }) {
  const row = doc.createElement('div');
  row.id = 'replay-timeline-row';
  row.style.cssText = 'display:flex;align-items:center;gap:5px;width:100%;';

  const sectorBtns = SECTOR_LEVELS.map((lvl) => {
    const btn = makeControlBtn(doc, `S${lvl}`, () => {
      unlockAudio();
      Promise.resolve(controller?.seekToSector?.(lvl))
        .catch(() => {})
        .finally(() => onSync());
    });
    btn.id = `replay-btn-s${lvl}`;
    btn.dataset.sector = String(lvl);
    row.appendChild(btn);
    return btn;
  });

  const scrubber = doc.createElement('input');
  scrubber.type = 'range';
  scrubber.id = 'replay-scrubber';
  scrubber.min = '0';
  scrubber.max = '0';
  scrubber.step = '1';
  scrubber.value = '0';
  scrubber.style.cssText =
    'flex:1;min-width:110px;height:14px;accent-color:#57e6ff;cursor:pointer;touch-action:manipulation;';

  scrubber.addEventListener('input', () => {
    onScrubStateChange(true, Number(scrubber.value) || 0);
  });
  scrubber.addEventListener('change', () => {
    const target = Number(scrubber.value) || 0;
    onScrubStateChange(false, target);
    unlockAudio();
    Promise.resolve(controller?.seekToTick?.(target))
      .catch(() => {})
      .finally(() => onSync());
  });

  const timeEl = doc.createElement('span');
  timeEl.id = 'replay-time-label';
  timeEl.style.cssText =
    'color:#9fd8ff;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:80px;text-align:right;';
  timeEl.textContent = '00:00 / 00:00';

  row.appendChild(scrubber);
  row.appendChild(timeEl);
  return { row, sectorBtns, scrubber, timeEl };
}

function syncTimelineRow(tl, timeline, isScrubbing, scrubPreviewTick) {
  if (!tl || !timeline) return;
  const totalTicks = Math.max(0, timeline.totalTicks || 0);
  const currentTick = Math.max(0, Math.min(timeline.tick || 0, totalTicks));
  const startLvl = timeline.startLevel || 1;
  const maxLvl = timeline.maxLevel || startLvl;
  const cachedLevels = new Set((timeline.checkpoints || []).map((c) => c.level));

  tl.scrubber.max = String(totalTicks);
  if (!isScrubbing) tl.scrubber.value = String(currentTick);
  tl.scrubber.disabled = totalTicks <= 0;

  const displayTick = isScrubbing ? scrubPreviewTick : currentTick;
  const prefix = timeline.seeking ? 'SEEK ' : '';
  tl.timeEl.textContent = `${prefix}${formatReplayTime(displayTick)} / ${formatReplayTime(totalTicks)}`;

  for (let i = 0; i < SECTOR_LEVELS.length; i++) {
    const lvl = SECTOR_LEVELS[i];
    const btn = tl.sectorBtns[i];
    const visible = lvl >= startLvl && lvl <= maxLvl;
    btn.style.display = visible ? '' : 'none';
    if (!visible) continue;
    styleBtnActive(btn, (timeline.level || 1) === lvl, cachedLevels.has(lvl));
  }
}

/**
 * Compact replay playback bar mounted ONLY during `?replay=...` (non-capture, non-attract).
 * Enables zero-console testing of timeline scrubbing, S1/S2/S3 checkpoint jumps, IBR2 export/import,
 * Pause/Resume, 0.5x/1x/2x/4x speed, Restart, audio unlock, and live WebAudio <-> simTime drift telemetry.
 */
export function createReplayBar({
  state,
  audio,
  getLoopRef = () => null,
  onRestart = null,
  controller = null,
  doc = globalThis.document,
}) {
  let disposed = false;
  let lastRenderMs = -1;
  let isScrubbing = false;
  let scrubPreviewTick = 0;

  const bar = doc.createElement('div');
  bar.id = 'replay-playback-bar';
  bar.style.cssText =
    'position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:920;display:flex;flex-direction:column;align-items:center;gap:5px;max-width:min(560px,94vw);padding:6px 10px;background:rgba(6,13,22,0.92);border:1px solid rgba(87,230,255,0.48);border-radius:10px;font:11px/1.25 monospace;color:#d7eeff;backdrop-filter:blur(6px);pointer-events:auto;';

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

  const timelineUi = controller
    ? createTimelineRow(doc, {
        unlockAudio,
        controller,
        onScrubStateChange: (active, previewTick) => {
          isScrubbing = active;
          scrubPreviewTick = previewTick;
          syncControls();
        },
        onSync: () => syncControls(),
      })
    : null;

  const controlsRow = doc.createElement('div');
  controlsRow.id = 'replay-controls-row';
  controlsRow.style.cssText =
    'display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:5px;width:100%;';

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

  let exportBtn = null;
  let importBtn = null;
  let importInput = null;
  if (controller) {
    exportBtn = makeControlBtn(doc, 'Exp', () => {
      Promise.resolve(controller.exportIbr2?.())
        .then((res) => {
          if (res?.bytes) triggerBinaryDownload(doc, res.bytes, res.filename);
        })
        .catch(() => {});
    });
    exportBtn.id = 'replay-btn-export';
    exportBtn.title = 'Export replay (.ibr2)';

    importInput = doc.createElement('input');
    importInput.type = 'file';
    importInput.id = 'replay-file-import';
    importInput.accept = '.ibr2,.bin,.gz';
    importInput.style.display = 'none';
    importInput.addEventListener('change', () => {
      const file = importInput.files?.[0];
      importInput.value = '';
      if (!file || typeof file.arrayBuffer !== 'function') return;
      unlockAudio();
      file
        .arrayBuffer()
        .then((buf) => controller.importIbr2?.(new Uint8Array(buf)))
        .catch(() => {})
        .finally(() => syncControls());
    });

    importBtn = makeControlBtn(doc, 'Imp', () => importInput.click?.());
    importBtn.id = 'replay-btn-import';
    importBtn.title = 'Import replay (.ibr2)';
  }

  const badgeEl = doc.createElement('span');
  badgeEl.id = 'replay-audio-badge';
  badgeEl.style.cssText = 'color:#7de3ff;padding-left:2px;white-space:nowrap;';

  controlsRow.appendChild(unlockBtn);
  controlsRow.appendChild(pauseBtn);
  for (const b of speedBtns) controlsRow.appendChild(b);
  controlsRow.appendChild(restartBtn);
  if (exportBtn) controlsRow.appendChild(exportBtn);
  if (importBtn) controlsRow.appendChild(importBtn);
  if (importInput) controlsRow.appendChild(importInput);
  controlsRow.appendChild(badgeEl);

  if (timelineUi) bar.appendChild(timelineUi.row);
  bar.appendChild(controlsRow);
  doc.body?.appendChild?.(bar);

  function syncControls() {
    if (disposed) return;
    const bgm = audio?.getBgmState?.() ?? null;
    const timeline = controller?.getTimelineState?.() ?? null;
    const paused = Boolean(state.userPaused || state.debugClockPaused) && !timeline?.seeking;
    const speed = state.debugSpeedMul ?? 1;
    unlockBtn.style.display = bgm?.audioCtxState === 'running' ? 'none' : '';
    pauseBtn.textContent = paused ? 'Play' : 'Pause';
    styleBtnActive(pauseBtn, paused);
    for (let i = 0; i < REPLAY_SPEEDS.length; i++) {
      styleBtnActive(speedBtns[i], Math.abs(speed - REPLAY_SPEEDS[i]) < 0.01);
    }
    if (exportBtn) exportBtn.style.display = timeline?.canExportIbr2 ? '' : 'none';
    syncTimelineRow(timelineUi, timeline, isScrubbing, scrubPreviewTick);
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
