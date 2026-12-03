export const REPLAY_SPEED_MIN = 0.25;
export const REPLAY_SPEED_MAX = 4;
export const REPLAY_SPEED_STEP = 0.05;
export const REPLAY_SPEED_PRESETS = Object.freeze([0.25, 0.5, 1, 1.5, 2, 4]);

export const REPLAY_OPACITY_MIN = 0;
export const REPLAY_OPACITY_MAX = 0.95;
export const REPLAY_OPACITY_STEP = 0.05;
export const REPLAY_OPACITY_PRESETS = Object.freeze([
  Object.freeze({ value: 0.1, label: '10%', caption: 'Clear' }),
  Object.freeze({ value: 0.2, label: '20%', caption: 'Glass' }),
  Object.freeze({ value: 0.45, label: '45%', caption: 'Mid' }),
  Object.freeze({ value: 0.8, label: '80%', caption: 'Solid' }),
]);

/** Clamps and snaps replay playback speed to `[0.25, 4.00]` in `0.05x` increments. */
export function clampReplaySpeed(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 1;
  const clamped = Math.max(REPLAY_SPEED_MIN, Math.min(REPLAY_SPEED_MAX, n));
  return Math.round(clamped * 20) / 20;
}

/** Clamps and snaps replay player background opacity to `[0, 0.95]` in `5%` increments. */
export function clampReplayOpacity(raw, fallback = 0.25) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(REPLAY_OPACITY_MIN, Math.min(REPLAY_OPACITY_MAX, n));
  return Math.round(clamped * 20) / 20;
}

/** Formats fine playback speed readout matching YouTube Player (`1.00x`, `1.25x`). */
export function formatReplaySpeedReadout(speed) {
  return `${clampReplaySpeed(speed).toFixed(2)}x`;
}

/** Formats compact playback speed summary (`Normal`, `0.5x`, `1.25x`, `2x`). */
export function formatReplaySpeedSummary(speed) {
  const s = clampReplaySpeed(speed);
  if (Math.abs(s - 1) < 0.005) return 'Normal';
  return `${s.toFixed(2).replace(/\.?0+$/, '')}x`;
}

/** Formats compact speed badge shown on the replay bar (`1x`, `1.25x`, `0.5x`). */
export function formatReplaySpeedBadge(speed) {
  const s = clampReplaySpeed(speed);
  return `${s.toFixed(2).replace(/\.?0+$/, '')}x`;
}

function makeSubHeader(doc, id, title, onBack) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.id = id;
  btn.classList?.add?.('replay-sub-hdr');
  btn.setAttribute?.('aria-label', `Back from ${title}`);
  const chevron = doc.createElement('span');
  chevron.classList?.add?.('replay-sub-back-ico');
  chevron.textContent = '‹';
  const lbl = doc.createElement('span');
  lbl.textContent = title;
  btn.appendChild(chevron);
  btn.appendChild(lbl);
  btn.addEventListener('click', () => {
    btn.blur?.();
    onBack();
  });
  return btn;
}

function makeStepRow(doc, { decId, incId, sliderId, min, max, step, ariaLabel, onDelta, onInput }) {
  const row = doc.createElement('div');
  row.classList?.add?.('replay-fine-row');

  const decBtn = doc.createElement('button');
  decBtn.type = 'button';
  decBtn.id = decId;
  decBtn.classList?.add?.('replay-step-btn');
  decBtn.textContent = '−';
  decBtn.setAttribute?.('aria-label', `Decrease ${ariaLabel}`);
  decBtn.addEventListener('click', () => {
    decBtn.blur?.();
    onDelta(-step);
  });

  const slider = doc.createElement('input');
  slider.type = 'range';
  slider.id = sliderId;
  slider.classList?.add?.('replay-fine-slider');
  slider.min = String(min);
  slider.max = String(max);
  slider.step = String(step);
  slider.setAttribute?.('aria-label', ariaLabel);
  slider.addEventListener('input', () => onInput(Number.parseFloat(slider.value)));

  const incBtn = doc.createElement('button');
  incBtn.type = 'button';
  incBtn.id = incId;
  incBtn.classList?.add?.('replay-step-btn');
  incBtn.textContent = '+';
  incBtn.setAttribute?.('aria-label', `Increase ${ariaLabel}`);
  incBtn.addEventListener('click', () => {
    incBtn.blur?.();
    onDelta(step);
  });

  row.appendChild(decBtn);
  row.appendChild(slider);
  row.appendChild(incBtn);
  return { row, decBtn, slider, incBtn };
}

function createSpeedPane(doc, { getSpeed, onSpeedChange, onBack }) {
  const pane = doc.createElement('div');
  pane.id = 'replay-settings-speed';
  pane.classList?.add?.('replay-settings-pane', 'is-hidden');

  const hdr = makeSubHeader(doc, 'replay-speed-back', 'Playback speed', onBack);
  const readout = doc.createElement('div');
  readout.id = 'replay-speed-readout';
  readout.classList?.add?.('replay-fine-readout');
  readout.textContent = '1.00x';

  const stepper = makeStepRow(doc, {
    decId: 'replay-speed-dec',
    incId: 'replay-speed-inc',
    sliderId: 'replay-speed-slider',
    min: REPLAY_SPEED_MIN,
    max: REPLAY_SPEED_MAX,
    step: REPLAY_SPEED_STEP,
    ariaLabel: 'playback speed',
    onDelta: (d) => onSpeedChange(clampReplaySpeed(getSpeed() + d)),
    onInput: (v) => onSpeedChange(clampReplaySpeed(v)),
  });

  const pillsRow = doc.createElement('div');
  pillsRow.classList?.add?.('replay-preset-pills');
  const speedBtns = REPLAY_SPEED_PRESETS.map((spd) => {
    const wrap = doc.createElement('div');
    wrap.classList?.add?.('replay-pill-col');
    const b = doc.createElement('button');
    b.type = 'button';
    b.classList?.add?.('replay-pill');
    b.dataset.speed = String(spd);
    b.textContent = spd === 1 ? '1.0' : String(spd);
    b.title = `Playback speed ${spd}x`;
    b.setAttribute?.('aria-label', `Playback speed ${spd}x`);
    b.addEventListener('click', () => {
      b.blur?.();
      onSpeedChange(spd);
    });
    wrap.appendChild(b);
    if (spd === 1) {
      const cap = doc.createElement('span');
      cap.classList?.add?.('replay-pill-cap');
      cap.textContent = 'Normal';
      wrap.appendChild(cap);
    }
    pillsRow.appendChild(wrap);
    return b;
  });

  pane.appendChild(hdr);
  pane.appendChild(readout);
  pane.appendChild(stepper.row);
  pane.appendChild(pillsRow);
  return { pane, readout, slider: stepper.slider, speedBtns };
}

function createOpacityPane(doc, { getOpacity, onOpacityChange, onBack }) {
  const pane = doc.createElement('div');
  pane.id = 'replay-settings-opacity';
  pane.classList?.add?.('replay-settings-pane', 'is-hidden');

  const hdr = makeSubHeader(doc, 'replay-opacity-back', 'Background opacity', onBack);
  const readout = doc.createElement('div');
  readout.id = 'replay-opacity-readout';
  readout.classList?.add?.('replay-fine-readout');
  readout.textContent = '25%';

  const stepper = makeStepRow(doc, {
    decId: 'replay-opacity-dec',
    incId: 'replay-opacity-inc',
    sliderId: 'replay-opacity-slider',
    min: REPLAY_OPACITY_MIN,
    max: REPLAY_OPACITY_MAX,
    step: REPLAY_OPACITY_STEP,
    ariaLabel: 'replay background opacity',
    onDelta: (d) => onOpacityChange(clampReplayOpacity(getOpacity() + d)),
    onInput: (v) => onOpacityChange(clampReplayOpacity(v)),
  });

  const pillsRow = doc.createElement('div');
  pillsRow.classList?.add?.('replay-preset-pills');
  const opacityBtns = REPLAY_OPACITY_PRESETS.map((preset) => {
    const wrap = doc.createElement('div');
    wrap.classList?.add?.('replay-pill-col');
    const b = doc.createElement('button');
    b.type = 'button';
    b.classList?.add?.('replay-pill');
    b.dataset.opacity = String(preset.value);
    b.textContent = preset.label;
    b.title = `Background opacity ${preset.label}`;
    b.setAttribute?.('aria-label', `Background opacity ${preset.label}`);
    b.addEventListener('click', () => {
      b.blur?.();
      onOpacityChange(preset.value);
    });
    const cap = doc.createElement('span');
    cap.classList?.add?.('replay-pill-cap');
    cap.textContent = preset.caption;
    wrap.appendChild(b);
    wrap.appendChild(cap);
    pillsRow.appendChild(wrap);
    return b;
  });

  pane.appendChild(hdr);
  pane.appendChild(readout);
  pane.appendChild(stepper.row);
  pane.appendChild(pillsRow);
  return { pane, readout, slider: stepper.slider, opacityBtns };
}

function makeMainRow(doc, { id, label, valId, onClick }) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.id = id;
  btn.classList?.add?.('replay-menu-row');
  btn.setAttribute?.('role', 'menuitem');
  const k = doc.createElement('span');
  k.classList?.add?.('replay-menu-k');
  k.textContent = label;
  const vWrap = doc.createElement('span');
  vWrap.classList?.add?.('replay-menu-v');
  const valEl = doc.createElement('span');
  valEl.id = valId;
  const chev = doc.createElement('span');
  chev.classList?.add?.('replay-menu-chev');
  chev.textContent = '›';
  vWrap.appendChild(valEl);
  vWrap.appendChild(chev);
  btn.appendChild(k);
  btn.appendChild(vWrap);
  btn.addEventListener('click', () => {
    btn.blur?.();
    onClick();
  });
  return { btn, valEl };
}

/**
 * YouTube-inspired floating Settings Popover mounted inside `#replay-playback-bar`:
 * - Root menu: Playback speed summary + Background opacity summary
 * - Speed sub-panel: live `1.00x` readout, `-` / fine slider (`0.25x..4.00x`, step `0.05x`) / `+`, & preset pills
 * - Opacity sub-panel: live `%` readout, `-` / fine slider (`0%..95%`, step `5%`) / `+`, & Clear/Glass/Mid/Solid pills
 * - Hierarchical `<Escape>`: sub-panel -> root menu -> close popover
 */
export function createReplaySettingsMenu({
  doc = globalThis.document,
  getSpeed = () => 1,
  onSpeedChange = () => {},
  getOpacity = () => 0.25,
  onOpacityChange = () => {},
  onOpenChange = () => {},
}) {
  let open = false;
  let view = 'main';
  let lastSyncedSpeed = Number.NaN;
  let lastSyncedOpacity = Number.NaN;

  const popover = doc.createElement('div');
  popover.id = 'replay-settings-popover';
  popover.classList?.add?.('replay-settings-popover', 'is-hidden');
  popover.setAttribute?.('role', 'menu');
  popover.setAttribute?.('aria-label', 'Replay Player Settings');

  const mainPane = doc.createElement('div');
  mainPane.id = 'replay-settings-main';
  mainPane.classList?.add?.('replay-settings-pane');

  const speedRow = makeMainRow(doc, {
    id: 'replay-menu-speed',
    label: 'Playback speed',
    valId: 'replay-menu-speed-val',
    onClick: () => setView('speed'),
  });
  const opacityRow = makeMainRow(doc, {
    id: 'replay-menu-opacity',
    label: 'Background opacity',
    valId: 'replay-menu-opacity-val',
    onClick: () => setView('opacity'),
  });
  mainPane.appendChild(speedRow.btn);
  mainPane.appendChild(opacityRow.btn);

  const speedPane = createSpeedPane(doc, {
    getSpeed,
    onSpeedChange: (spd) => {
      onSpeedChange(spd);
      sync();
    },
    onBack: () => setView('main'),
  });
  const opacityPane = createOpacityPane(doc, {
    getOpacity,
    onOpacityChange: (op) => {
      onOpacityChange(op);
      sync();
    },
    onBack: () => setView('main'),
  });

  popover.appendChild(mainPane);
  popover.appendChild(speedPane.pane);
  popover.appendChild(opacityPane.pane);

  function syncVisibility() {
    popover.classList?.toggle?.('is-hidden', !open);
    mainPane.classList?.toggle?.('is-hidden', view !== 'main');
    speedPane.pane.classList?.toggle?.('is-hidden', view !== 'speed');
    opacityPane.pane.classList?.toggle?.('is-hidden', view !== 'opacity');
  }

  function setView(nextView) {
    view = nextView === 'speed' || nextView === 'opacity' ? nextView : 'main';
    syncVisibility();
    sync();
  }

  function openMenu(nextView = 'main') {
    const prev = open;
    open = true;
    view = nextView === 'speed' || nextView === 'opacity' ? nextView : 'main';
    syncVisibility();
    sync();
    if (!prev) onOpenChange(true);
  }

  function closeMenu() {
    if (!open) return false;
    open = false;
    view = 'main';
    syncVisibility();
    onOpenChange(false);
    return true;
  }

  function toggleMenu(nextView = 'main') {
    if (open && view === nextView) {
      closeMenu();
      return false;
    }
    openMenu(nextView);
    return true;
  }

  function handleEscape() {
    if (!open) return false;
    if (view !== 'main') {
      setView('main');
      return true;
    }
    closeMenu();
    return true;
  }

  function sync() {
    const spd = clampReplaySpeed(getSpeed());
    const op = clampReplayOpacity(getOpacity());
    if (spd === lastSyncedSpeed && op === lastSyncedOpacity) return;
    lastSyncedSpeed = spd;
    lastSyncedOpacity = op;
    speedRow.valEl.textContent = formatReplaySpeedSummary(spd);
    opacityRow.valEl.textContent = `${Math.round(op * 100)}%`;

    speedPane.readout.textContent = formatReplaySpeedReadout(spd);
    speedPane.slider.value = String(spd);
    for (let i = 0; i < speedPane.speedBtns.length; i++) {
      const b = speedPane.speedBtns[i];
      const on = Math.abs(spd - REPLAY_SPEED_PRESETS[i]) < 0.005;
      b.classList?.toggle?.('on', on);
      b.setAttribute?.('aria-pressed', String(on));
    }

    opacityPane.readout.textContent = `${Math.round(op * 100)}%`;
    opacityPane.slider.value = String(op);
    for (let i = 0; i < opacityPane.opacityBtns.length; i++) {
      const b = opacityPane.opacityBtns[i];
      const on = Math.abs(op - REPLAY_OPACITY_PRESETS[i].value) < 0.025;
      b.classList?.toggle?.('on', on);
      b.setAttribute?.('aria-pressed', String(on));
    }
  }

  syncVisibility();
  sync();

  return {
    element: popover,
    speedBtns: speedPane.speedBtns,
    opacityBtns: opacityPane.opacityBtns,
    isOpen: () => open,
    getView: () => view,
    open: openMenu,
    close: closeMenu,
    toggle: toggleMenu,
    setView,
    handleEscape,
    sync,
  };
}
