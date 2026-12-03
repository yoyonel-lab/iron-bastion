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
  const total = Math.max(1, Number(container.dataset.histFrames) || vals.reduce((a, b) => a + b, 0));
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
    svg.appendChild(
      svgEl('line', { x1: padL, x2: W - padR, y1: y.toFixed(1), y2: y.toFixed(1), class: 'hist-grid' })
    );
    const rawTick = isLog ? Math.round(Math.pow(10, frac * maxLog) - 1) : Math.round(frac * maxVal);
    svg.appendChild(
      svgEl(
        'text',
        { x: padL - 6, y: (y + 4).toFixed(1), 'text-anchor': 'end', class: 'hist-axis' },
        String(rawTick)
      )
    );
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
      svgEl(
        'text',
        { x: cx.toFixed(1), y: H - 22, 'text-anchor': 'middle', class: 'hist-axis' },
        `${BUCKET_META[i].ms}ms`
      )
    );
    svg.appendChild(
      svgEl(
        'text',
        { x: cx.toFixed(1), y: H - 8, 'text-anchor': 'middle', class: 'hist-axis-sub' },
        BUCKET_META[i].fps
      )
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
  const pageInput = form.querySelector('#filter-page-input, #replay-page-input');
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

const VALID_TABS = ['sessions', 'replays', 'builds', 'hardware'];
const tabGroup = document.getElementById('dash-tabs');
if (tabGroup) {
  const urlTab = new URLSearchParams(window.location.search).get('tab') || '';
  const attrTab = tabGroup.getAttribute('active') || '';
  const saved =
    (VALID_TABS.includes(urlTab) && urlTab) ||
    (VALID_TABS.includes(attrTab) && attrTab) ||
    window.location.hash.slice(1) ||
    window.sessionStorage?.getItem('ib_dash_tab') ||
    '';
  if (saved && VALID_TABS.includes(saved)) {
    customElements.whenDefined('wa-tab-group').then(() => {
      tabGroup.active = saved;
    });
  }
  const sessionsFilterBar = document.getElementById('sessions-filter-bar');
  const syncWindowLinksForTab = (name) => {
    if (sessionsFilterBar) {
      sessionsFilterBar.hidden = name === 'replays';
    }
    document.querySelectorAll('.seg-group a.seg-btn').forEach((link) => {
      try {
        const u = new URL(link.getAttribute('href') || '', window.location.href);
        if (name === 'replays') {
          u.searchParams.set('tab', 'replays');
          u.searchParams.set('r_page', '1');
          u.hash = '#replays';
        } else {
          u.searchParams.delete('tab');
          u.hash = `#${name}`;
        }
        link.setAttribute('href', `${u.search}${u.hash}`);
      } catch {}
    });
  };
  if (saved && VALID_TABS.includes(saved)) {
    syncWindowLinksForTab(saved);
  }
  tabGroup.addEventListener('wa-tab-show', (ev) => {
    const name = ev.detail?.name;
    if (!name || !VALID_TABS.includes(name)) return;
    try {
      window.sessionStorage?.setItem('ib_dash_tab', name);
    } catch {}
    syncWindowLinksForTab(name);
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

document.documentElement.dataset.dashReady = '1';
