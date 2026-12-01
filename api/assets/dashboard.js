import '../../vendor/webawesome/components/card/card.js';
import '../../vendor/webawesome/components/button/button.js';
import '../../vendor/webawesome/components/select/select.js';
import '../../vendor/webawesome/components/option/option.js';
import '../../vendor/webawesome/components/input/input.js';
import '../../vendor/webawesome/components/callout/callout.js';
import '../../vendor/webawesome/components/copy-button/copy-button.js';
import '../../vendor/webawesome/components/details/details.js';
import '../../vendor/webawesome/components/tab/tab.js';
import '../../vendor/webawesome/components/tab-group/tab-group.js';
import '../../vendor/webawesome/components/tab-panel/tab-panel.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const JSON_TOKEN_RE =
  /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:])/g;

const BUCKET_META = [
  { ms: '≤8.5', fps: '120+', cls: 'hist-bar-fast' },
  { ms: '8.5-11.5', fps: '~90', cls: 'hist-bar-fast' },
  { ms: '11.5-14.5', fps: '~75', cls: 'hist-bar-fast' },
  { ms: '14.5-17.5', fps: '~60', cls: 'hist-bar-ok' },
  { ms: '17.5-20.5', fps: '50-55', cls: 'hist-bar-warn' },
  { ms: '20.5-25', fps: '40-48', cls: 'hist-bar-warn' },
  { ms: '25-34', fps: '30-40', cls: 'hist-bar-warn' },
  { ms: '34-50', fps: '20-30', cls: 'hist-bar-warn' },
  { ms: '50-80', fps: 'spike', cls: 'hist-bar-slow' },
  { ms: '80-120', fps: 'stut', cls: 'hist-bar-slow' },
  { ms: '120-200', fps: 'freeze', cls: 'hist-bar-slow' },
  { ms: '>200', fps: 'hang', cls: 'hist-bar-slow' },
];

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== null) el.textContent = text;
  return el;
}

function renderHistogramSvg(container, scaleMode = 'linear') {
  if (!container) return;
  let buckets = [];
  try {
    buckets = JSON.parse(container.dataset.histBuckets || '[]');
  } catch {}
  const vals = BUCKET_META.map((_, i) => Math.max(0, Number(buckets[i]) || 0));
  const total = Math.max(
    1,
    Number(container.dataset.histFrames) || vals.reduce((a, b) => a + b, 0)
  );
  const maxVal = Math.max(1, ...vals);
  const isLog = scaleMode === 'log';
  const maxLog = Math.log10(maxVal + 1);

  const W = 960;
  const H = 225;
  const padL = 48;
  const padR = 16;
  const padT = 26;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slotW = plotW / BUCKET_META.length;
  const barW = Math.floor(slotW * 0.64);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'hist-svg', role: 'img' });

  // Horizontal gridlines & Y ticks
  const ticks = 4;
  for (let t = 0; t <= ticks; t++) {
    const frac = t / ticks;
    const y = padT + plotH * (1 - frac);
    svg.appendChild(svgEl('line', { x1: padL, x2: W - padR, y1: y.toFixed(1), y2: y.toFixed(1), class: 'hist-grid' }));
    const rawTick = isLog ? Math.round(Math.pow(10, frac * maxLog) - 1) : Math.round(frac * maxVal);
    svg.appendChild(svgEl('text', { x: padL - 6, y: (y + 4).toFixed(1), 'text-anchor': 'end', class: 'hist-axis' }, String(rawTick)));
  }

  // 12 histogram bars + value labels + ms/FPS axis labels
  for (let i = 0; i < BUCKET_META.length; i++) {
    const v = vals[i];
    const ratio = v <= 0 ? 0 : isLog ? Math.log10(v + 1) / Math.max(0.001, maxLog) : v / maxVal;
    const barH = v > 0 ? Math.max(3, ratio * plotH) : 0;
    const x = padL + i * slotW + (slotW - barW) / 2;
    const cx = padL + (i + 0.5) * slotW;
    const y = padT + plotH - barH;

    if (v > 0) {
      svg.appendChild(
        svgEl('rect', {
          x: x.toFixed(1),
          y: y.toFixed(1),
          width: barW,
          height: barH.toFixed(1),
          rx: 4,
          class: BUCKET_META[i].cls,
        })
      );
      const pct = ((v / total) * 100).toFixed(v / total >= 0.1 ? 0 : 1);
      svg.appendChild(
        svgEl(
          'text',
          { x: cx.toFixed(1), y: Math.max(13, y - 5).toFixed(1), 'text-anchor': 'middle', class: 'hist-val' },
          `${v} (${pct}%)`
        )
      );
    }

    svg.appendChild(
      svgEl('text', { x: cx.toFixed(1), y: H - 22, 'text-anchor': 'middle', class: 'hist-axis' }, `${BUCKET_META[i].ms}ms`)
    );
    svg.appendChild(
      svgEl('text', { x: cx.toFixed(1), y: H - 8, 'text-anchor': 'middle', class: 'hist-axis-sub' }, BUCKET_META[i].fps)
    );
  }

  container.replaceChildren(svg);
  container.dataset.histScaleMode = scaleMode;
}

function classifyJsonToken(tok) {
  if (tok.startsWith('"')) return tok.endsWith(':') ? 'jk' : 'js';
  if (tok === 'true' || tok === 'false' || tok === 'null') return 'jb';
  if (/^[{}[\],:]$/.test(tok)) return 'jp';
  return 'jn';
}

/** Pure DOM JSON syntax highlighter (zero innerHTML, strict CSP & XSS safe). */
function highlightJsonPre(pre) {
  if (!pre || pre.dataset.jsonHighlighted === '1') return;
  const raw = pre.textContent || '';
  const frag = document.createDocumentFragment();
  let lastIdx = 0;
  for (const m of raw.matchAll(JSON_TOKEN_RE)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) frag.appendChild(document.createTextNode(raw.slice(lastIdx, idx)));
    const tok = m[0];
    const cls = classifyJsonToken(tok);
    if (cls === 'jk') {
      const colonIdx = tok.lastIndexOf(':');
      const keySpan = document.createElement('span');
      keySpan.className = 'jk';
      keySpan.textContent = tok.slice(0, colonIdx);
      const punctSpan = document.createElement('span');
      punctSpan.className = 'jp';
      punctSpan.textContent = tok.slice(colonIdx);
      frag.appendChild(keySpan);
      frag.appendChild(punctSpan);
    } else {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = tok;
      frag.appendChild(span);
    }
    lastIdx = idx + tok.length;
  }
  if (lastIdx < raw.length) frag.appendChild(document.createTextNode(raw.slice(lastIdx)));
  pre.replaceChildren(frag);
  pre.dataset.jsonHighlighted = '1';
}

async function submitFilterForm(el) {
  const form = el.form || el.closest('form');
  if (!form) return;
  if (el.updateComplete) {
    try {
      await el.updateComplete;
    } catch {}
  }
  await new Promise((resolve) => queueMicrotask(resolve));
  const pageInput = form.querySelector('#filter-page-input');
  if (pageInput) pageInput.value = '1';
  if (typeof form.requestSubmit === 'function') {
    form.requestSubmit();
  } else {
    form.submit();
  }
}

document.querySelectorAll('wa-select[data-auto-submit]').forEach((el) => {
  el.addEventListener('change', () => {
    submitFilterForm(el);
  });
});

document.querySelectorAll('wa-input[data-auto-clear-submit]').forEach((el) => {
  el.addEventListener('wa-clear', () => {
    submitFilterForm(el);
  });
});

const tabGroup = document.getElementById('dash-tabs');
if (tabGroup) {
  const saved = window.location.hash.slice(1) || window.sessionStorage?.getItem('ib_dash_tab') || '';
  if (saved && ['sessions', 'builds', 'hardware', 'replays'].includes(saved)) {
    customElements.whenDefined('wa-tab-group').then(() => {
      tabGroup.active = saved;
    });
  }
  tabGroup.addEventListener('wa-tab-show', (ev) => {
    const name = ev.detail?.name;
    if (!name) return;
    try {
      window.sessionStorage?.setItem('ib_dash_tab', name);
    } catch {}
    if (window.history?.replaceState) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${name}`);
    }
  });
}

document.querySelectorAll('button[data-toggle-hist]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-toggle-hist');
    const row = targetId ? document.getElementById(targetId) : null;
    if (!row) return;
    const willOpen = row.hidden;
    row.hidden = !willOpen;
    btn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      const chart = row.querySelector('.hist-chart');
      if (chart && !chart.dataset.histScaleMode) renderHistogramSvg(chart, 'linear');
    }
  });
});

document.querySelectorAll('wa-button[data-hist-scale]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.getAttribute('data-hist-scale') || 'linear';
    const rowId = btn.getAttribute('data-hist-target');
    const row = rowId ? document.getElementById(rowId) : null;
    if (!row) return;
    renderHistogramSvg(row.querySelector('.hist-chart'), mode);
    row.querySelectorAll('wa-button[data-hist-scale]').forEach((b) => {
      b.variant = b.getAttribute('data-hist-scale') === mode ? 'brand' : 'neutral';
    });
  });
});

document.querySelectorAll('wa-button[data-toggle-detail]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-toggle-detail');
    const row = targetId ? document.getElementById(targetId) : null;
    if (!row) return;
    const willOpen = row.hidden;
    row.hidden = !willOpen;
    btn.setAttribute('aria-expanded', String(willOpen));
    btn.variant = willOpen ? 'brand' : 'neutral';
    if (willOpen) highlightJsonPre(row.querySelector('pre[data-json-highlight]'));
  });
});

document.querySelectorAll('form[data-confirm]').forEach((form) => {
  form.addEventListener('submit', (ev) => {
    const msg = form.getAttribute('data-confirm') || 'Confirm action?';
    if (!window.confirm(msg)) ev.preventDefault();
  });
});

async function fetchAndDecodeReplay(replayId) {
  const res = await fetch(`?action=download_replay&id=${encodeURIComponent(String(replayId))}`, {
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b && typeof DecompressionStream === 'function') {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    const text = await new Response(stream).text();
    return JSON.parse(text);
  }
  return JSON.parse(new TextDecoder().decode(buf));
}

function formatTimecode(ticks) {
  const sec = Math.max(0, Math.floor((Number(ticks) || 0) / 60));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderScrubMarkers(container, payload) {
  if (!container) return;
  container.replaceChildren();
  const total = Math.max(1, Number(payload?.totalTicks) || 1);
  const markers = Array.isArray(payload?.markers) ? payload.markers : [];
  for (const [tick, kind] of markers) {
    const pct = Math.max(0, Math.min(100, ((Number(tick) || 0) / total) * 100));
    const pin = document.createElement('span');
    pin.className =
      kind === 'js_error' || kind === 'webgl_lost'
        ? 'replay-scrub-pin is-err'
        : kind === 'victory'
          ? 'replay-scrub-pin is-ok'
          : 'replay-scrub-pin';
    pin.style.left = `${pct.toFixed(2)}%`;
    container.appendChild(pin);
  }
}

function initEmbeddedReplayModal() {
  const modal = document.getElementById('replay-modal');
  const card = document.getElementById('replay-modal-card');
  const iframe = document.getElementById('replay-iframe');
  const metaEl = document.getElementById('replay-modal-meta');
  const markersBar = document.getElementById('replay-markers-bar');
  const scrubMarkers = document.getElementById('replay-scrub-markers');
  const scrubber = document.getElementById('replay-scrubber');
  const timeCur = document.getElementById('replay-time-cur');
  const timeTotal = document.getElementById('replay-time-total');
  const pauseBtn = document.getElementById('replay-btn-pause');
  const backBtn = document.getElementById('replay-btn-back');
  const stopBtn = document.getElementById('replay-btn-stop');
  const fwdBtn = document.getElementById('replay-btn-fwd');
  const loopBtn = document.getElementById('replay-btn-loop');
  const fsBtn = document.getElementById('replay-btn-fs');
  const muteBtn = document.getElementById('replay-btn-mute');
  const volSlider = document.getElementById('replay-vol');
  const volPct = document.getElementById('replay-vol-pct');
  const closeBtn = document.getElementById('replay-btn-close');
  if (!modal || !iframe) return;

  let activePayload = null;
  let iframeReady = false;
  let paused = false;
  let ended = false;
  let loopEnabled = false;
  let showRemaining = false;
  let scrubbing = false;
  let currentTick = 0;
  let totalTicks = 1;
  let currentSpeed = 1;
  let muted = false;
  let volume = 0.5;
  let baseMetaText = '';

  const postToFrame = (msg) => {
    if (iframe.contentWindow) iframe.contentWindow.postMessage(msg, window.location.origin);
  };

  const syncPlayBtn = () => {
    if (!pauseBtn) return;
    pauseBtn.textContent = paused || ended ? '\u25B6' : '\u23F8';
  };

  const syncTimelineUi = (tick) => {
    currentTick = Math.max(0, Math.min(totalTicks, Number(tick) || 0));
    if (scrubber) {
      scrubber.max = String(Math.max(1, totalTicks));
      if (!scrubbing) scrubber.value = String(currentTick);
      const pct = totalTicks > 0 ? (currentTick / totalTicks) * 100 : 0;
      scrubber.style.background = `linear-gradient(to right, #38bdf8 ${pct.toFixed(1)}%, #27272e ${pct.toFixed(1)}%)`;
    }
    if (timeCur) timeCur.textContent = formatTimecode(currentTick);
    if (timeTotal) {
      timeTotal.textContent = showRemaining
        ? `-${formatTimecode(Math.max(0, totalTicks - currentTick))}`
        : formatTimecode(totalTicks);
    }
  };

  const syncVolumeUi = () => {
    const pct = Math.round(volume * 100);
    if (volSlider) volSlider.value = String(pct);
    if (volPct) volPct.textContent = muted ? '0%' : `${pct}%`;
    if (muteBtn) muteBtn.textContent = muted || pct === 0 ? '\uD83D\uDD07' : '\uD83D\uDD0A';
  };

  const sendLoad = (startTick, startPaused = false) => {
    if (!activePayload) return;
    paused = Boolean(startPaused);
    ended = false;
    syncPlayBtn();
    if (metaEl && baseMetaText) metaEl.textContent = baseMetaText;
    syncTimelineUi(startTick);
    postToFrame({
      type: 'ib:load-replay',
      payload: activePayload,
      startTick,
      paused,
      loop: loopEnabled,
      speed: currentSpeed,
      volume,
      muted,
    });
  };

  const seekTo = (targetTick, keepPaused = paused) => {
    if (!activePayload) return;
    const clamped = Math.max(0, Math.min(Math.max(0, totalTicks - 1), Math.round(targetTick)));
    ended = false;
    paused = Boolean(keepPaused);
    syncPlayBtn();
    if (metaEl && baseMetaText) metaEl.textContent = baseMetaText;
    syncTimelineUi(clamped);
    postToFrame({ type: 'ib:replay-seek', tick: clamped, paused });
  };

  const renderMarkers = (payload) => {
    renderScrubMarkers(scrubMarkers, payload);
    markersBar.replaceChildren();
    const markers = Array.isArray(payload.markers) ? payload.markers : [];
    if (markers.length === 0) {
      const span = document.createElement('span');
      span.className = 'mut';
      span.textContent = 'No event markers recorded for this run.';
      markersBar.appendChild(span);
      return;
    }
    const label = document.createElement('span');
    label.className = 'mut';
    label.textContent = 'Markers (-3s):';
    markersBar.appendChild(label);
    for (const [tick, kind, detail] of markers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = kind === 'js_error' || kind === 'webgl_lost' ? 'chip chip-err replay-chip' : 'chip replay-chip';
      btn.textContent = `${formatTimecode(tick)} ${kind}${detail ? ` (${detail})` : ''}`;
      btn.addEventListener('click', () => {
        if (!activePayload) return;
        seekTo(Math.max(0, (Number(tick) || 0) - 180), false);
      });
      markersBar.appendChild(btn);
    }
  };

  const closeModal = () => {
    if (document.fullscreenElement === card) document.exitFullscreen?.().catch(() => {});
    postToFrame({ type: 'ib:replay-stop' });
    iframe.src = 'about:blank';
    iframeReady = false;
    activePayload = null;
    paused = false;
    ended = false;
    baseMetaText = '';
    modal.hidden = true;
  };

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'ib:embed-ready') {
      iframeReady = true;
      if (activePayload) sendLoad(0, false);
    } else if (ev.data.type === 'ib:replay-progress') {
      if (Number.isFinite(ev.data.totalTicks) && ev.data.totalTicks > 0) totalTicks = ev.data.totalTicks;
      if (!scrubbing) syncTimelineUi(ev.data.tick);
    } else if (ev.data.type === 'ib:replay-ended') {
      ended = true;
      paused = true;
      syncPlayBtn();
      syncTimelineUi(totalTicks);
      if (metaEl && baseMetaText) metaEl.textContent = `${baseMetaText} · ENDED`;
    }
  });

  const openReplay = async (replayId) => {
    modal.hidden = false;
    baseMetaText = '';
    paused = false;
    ended = false;
    currentTick = 0;
    totalTicks = 1;
    syncPlayBtn();
    syncVolumeUi();
    syncTimelineUi(0);
    metaEl.textContent = `Loading replay #${replayId}…`;
    markersBar.replaceChildren();
    scrubMarkers?.replaceChildren();
    iframeReady = false;
    iframe.src = '../index.html?noTelemetry=1&analysis=1&embedReplay=1';
    try {
      const payload = await fetchAndDecodeReplay(replayId);
      activePayload = payload;
      totalTicks = Math.max(1, Number(payload.totalTicks) || 1);
      const m = payload.meta || {};
      baseMetaText = `Run #${m.runIndex ?? 0} · ${m.outcome || 'PARTIAL'} · ${formatTimecode(totalTicks)} (${payload.events.length} kf) · ${m.gitSha || '?'}`;
      metaEl.textContent = baseMetaText;
      renderMarkers(payload);
      syncTimelineUi(0);
      if (iframeReady) sendLoad(0, false);
    } catch (err) {
      metaEl.textContent = `Failed to load replay #${replayId}: ${err?.message || err}`;
    }
  };

  document.querySelectorAll('[data-watch-replay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-watch-replay');
      if (id) openReplay(id);
    });
  });

  scrubber?.addEventListener('pointerdown', () => {
    scrubbing = true;
  });
  scrubber?.addEventListener('input', () => {
    scrubbing = true;
    syncTimelineUi(Number(scrubber.value) || 0);
  });
  scrubber?.addEventListener('change', () => {
    const target = Number(scrubber.value) || 0;
    scrubbing = false;
    seekTo(target, paused && !ended);
  });

  timeTotal?.addEventListener('click', () => {
    showRemaining = !showRemaining;
    syncTimelineUi(currentTick);
  });

  const togglePlayPause = () => {
    if (ended && activePayload) {
      sendLoad(0, false);
      return;
    }
    paused = !paused;
    syncPlayBtn();
    postToFrame({ type: 'ib:replay-pause', paused });
  };

  pauseBtn?.addEventListener('click', togglePlayPause);
  backBtn?.addEventListener('click', () => seekTo(currentTick - 300, paused));
  fwdBtn?.addEventListener('click', () => seekTo(currentTick + 300, paused));
  stopBtn?.addEventListener('click', () => seekTo(0, true));

  const toggleLoop = () => {
    loopEnabled = !loopEnabled;
    loopBtn?.classList.toggle('is-active', loopEnabled);
    loopBtn?.setAttribute('aria-pressed', String(loopEnabled));
    postToFrame({ type: 'ib:replay-loop', loop: loopEnabled });
  };
  loopBtn?.addEventListener('click', toggleLoop);

  const toggleFullscreen = () => {
    if (!card) return;
    if (document.fullscreenElement === card) document.exitFullscreen?.().catch(() => {});
    else card.requestFullscreen?.().catch(() => {});
  };
  fsBtn?.addEventListener('click', toggleFullscreen);

  modal.querySelectorAll('button[data-rp-speed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentSpeed = Number(btn.getAttribute('data-rp-speed')) || 1;
      postToFrame({ type: 'ib:replay-speed', speed: currentSpeed });
      modal.querySelectorAll('button[data-rp-speed]').forEach((b) => {
        b.classList.toggle('is-active', Number(b.getAttribute('data-rp-speed')) === currentSpeed);
      });
    });
  });

  const applyVolume = () => {
    syncVolumeUi();
    postToFrame({ type: 'ib:replay-volume', volume, muted });
  };
  muteBtn?.addEventListener('click', () => {
    muted = !muted;
    applyVolume();
  });
  volSlider?.addEventListener('input', () => {
    volume = Math.max(0, Math.min(1, (Number(volSlider.value) || 0) / 100));
    if (volume > 0 && muted) muted = false;
    applyVolume();
  });

  closeBtn?.addEventListener('click', closeModal);
  modal.addEventListener('click', (ev) => {
    if (ev.target === modal) closeModal();
  });
  window.addEventListener('keydown', (ev) => {
    if (modal.hidden) return;
    if (ev.key === 'Escape' && document.fullscreenElement !== card) {
      closeModal();
      return;
    }
    const tag = ev.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      togglePlayPause();
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      seekTo(currentTick - 300, paused);
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      seekTo(currentTick + 300, paused);
    } else if (ev.key === 'm' || ev.key === 'M') {
      muted = !muted;
      applyVolume();
    } else if (ev.key === 'l' || ev.key === 'L') {
      toggleLoop();
    } else if (ev.key === 'f' || ev.key === 'F') {
      toggleFullscreen();
    }
  });
}

initEmbeddedReplayModal();
