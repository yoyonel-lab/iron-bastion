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
  ['≤8.5', '120+', 'fast'],
  ['8.5-11.5', '~90', 'fast'],
  ['11.5-14.5', '~75', 'fast'],
  ['14.5-17.5', '~60', 'ok'],
  ['17.5-20.5', '50-55', 'warn'],
  ['20.5-25', '40-48', 'warn'],
  ['25-34', '30-40', 'warn'],
  ['34-50', '20-30', 'warn'],
  ['50-80', 'spike', 'slow'],
  ['80-120', 'stut', 'slow'],
  ['120-200', 'freeze', 'slow'],
  ['>200', 'hang', 'slow'],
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
  const [W, H, padL, padR, padT, padB] = [960, 225, 48, 16, 26, 42];
  const [plotW, plotH] = [W - padL - padR, H - padT - padB];
  const slotW = plotW / BUCKET_META.length;
  const barW = Math.floor(slotW * 0.64);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'hist-svg', role: 'img' });
  const add = (tag, attrs, text = null) => svg.appendChild(svgEl(tag, attrs, text));

  for (let t = 0; t <= 4; t++) {
    const frac = t / 4;
    const y = padT + plotH * (1 - frac);
    const tick = isLog ? Math.round(10 ** (frac * maxLog) - 1) : Math.round(frac * maxVal);
    add('line', { x1: padL, x2: W - padR, y1: y.toFixed(1), y2: y.toFixed(1), class: 'hist-grid' });
    add('text', { x: padL - 6, y: (y + 4).toFixed(1), 'text-anchor': 'end', class: 'hist-axis' }, String(tick));
  }

  BUCKET_META.forEach(([ms, fps, cls], i) => {
    const v = vals[i];
    const ratio = v <= 0 ? 0 : isLog ? Math.log10(v + 1) / Math.max(0.001, maxLog) : v / maxVal;
    const barH = v > 0 ? Math.max(3, ratio * plotH) : 0;
    const [x, cx, y] = [padL + i * slotW + (slotW - barW) / 2, padL + (i + 0.5) * slotW, padT + plotH - barH];
    if (v > 0) {
      const pct = ((v / total) * 100).toFixed(v / total >= 0.1 ? 0 : 1);
      add('rect', {
        x: x.toFixed(1),
        y: y.toFixed(1),
        width: barW,
        height: barH.toFixed(1),
        rx: 4,
        class: `hist-bar-${cls}`,
      });
      add(
        'text',
        { x: cx.toFixed(1), y: Math.max(13, y - 5).toFixed(1), 'text-anchor': 'middle', class: 'hist-val' },
        `${v} (${pct}%)`
      );
    }
    add('text', { x: cx.toFixed(1), y: H - 22, 'text-anchor': 'middle', class: 'hist-axis' }, `${ms}ms`);
    add('text', { x: cx.toFixed(1), y: H - 8, 'text-anchor': 'middle', class: 'hist-axis-sub' }, fps);
  });

  container.replaceChildren(svg);
  container.dataset.histScaleMode = scaleMode;
}

function mkSpan(cls, text) {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function classifyJsonToken(tok) {
  if (tok.startsWith('"')) return tok.endsWith(':') ? 'jk' : 'js';
  if (tok === 'true' || tok === 'false' || tok === 'null') return 'jb';
  return /^[{}[\],:]$/.test(tok) ? 'jp' : 'jn';
}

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
      frag.append(mkSpan('jk', tok.slice(0, colonIdx)), mkSpan('jp', tok.slice(colonIdx)));
    } else {
      frag.appendChild(mkSpan(cls, tok));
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
  await new Promise((r) => queueMicrotask(r));
  const pageInput = form.querySelector('#filter-page-input, #replay-page-input');
  if (pageInput) pageInput.value = '1';
  if (typeof form.requestSubmit === 'function') form.requestSubmit();
  else form.submit();
}

const PREFS_KEY = 'ib_dash_prefs_v1';
const VALID_TABS = ['sessions', 'replays', 'errors', 'builds', 'hardware', 'cd'];
const SESSIONS_ONLY_TABS = new Set(['builds', 'hardware', 'errors']);

function readPrefs() {
  try {
    const raw = window.localStorage?.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePrefs(patch) {
  try {
    const next = { ...readPrefs(), ...patch };
    window.localStorage?.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {}
}

function clearPrefs() {
  try {
    window.localStorage?.removeItem(PREFS_KEY);
    window.sessionStorage?.removeItem('ib_dash_tab');
  } catch {}
}

function maybeRestoreOrResetPrefs() {
  const sp = new URLSearchParams(window.location.search);
  if (sp.get('reset') === '1') {
    clearPrefs();
    sp.delete('reset');
    const clean = `${window.location.pathname}${sp.toString() ? `?${sp}` : ''}`;
    window.history?.replaceState?.(null, '', clean);
    return false;
  }
  if (window.location.search !== '') {
    const patch = {};
    if (sp.has('days')) patch.days = sp.get('days');
    if (sp.has('per_page')) patch.per_page = sp.get('per_page');
    if (sp.has('r_per_page')) patch.r_per_page = sp.get('r_per_page');
    if (sp.has('hw_split')) patch.hw_split = sp.get('hw_split');
    if (sp.has('tab') && VALID_TABS.includes(sp.get('tab'))) patch.tab = sp.get('tab');
    if (Object.keys(patch).length > 0) savePrefs(patch);
    return false;
  }
  const prefs = readPrefs();
  const q = new URLSearchParams();
  if (prefs.days && prefs.days !== '30') q.set('days', String(prefs.days));
  if (prefs.per_page && prefs.per_page !== '20') q.set('per_page', String(prefs.per_page));
  if (prefs.r_per_page && prefs.r_per_page !== '20') q.set('r_per_page', String(prefs.r_per_page));
  if (prefs.hw_split === '1') q.set('hw_split', '1');
  const prefTab = VALID_TABS.includes(prefs.tab) ? prefs.tab : '';
  if (prefTab && prefTab !== 'sessions') q.set('tab', prefTab);
  if ([...q.keys()].length > 0) {
    const hash = prefTab ? `#${prefTab}` : window.location.hash;
    window.location.replace(`${window.location.pathname}?${q}${hash}`);
    return true;
  }
  return false;
}

if (!maybeRestoreOrResetPrefs()) {
  document.querySelectorAll('[data-reset-prefs]').forEach((el) => el.addEventListener('click', clearPrefs));
  document
    .querySelectorAll('a[data-hw-split]')
    .forEach((el) => el.addEventListener('click', () => savePrefs({ hw_split: el.dataset.hwSplit || '0' })));
  document
    .querySelectorAll('wa-select[data-auto-submit]')
    .forEach((el) => el.addEventListener('change', () => submitFilterForm(el)));
  document
    .querySelectorAll('wa-input[data-auto-clear-submit]')
    .forEach((el) => el.addEventListener('wa-clear', () => submitFilterForm(el)));
}

const tabGroup = document.getElementById('dash-tabs');
if (tabGroup) {
  const pickTab = (v) => (VALID_TABS.includes(v) ? v : '');
  const saved =
    pickTab(new URLSearchParams(window.location.search).get('tab') || '') ||
    pickTab(tabGroup.getAttribute('active') || '') ||
    pickTab(window.location.hash.slice(1)) ||
    pickTab(window.sessionStorage?.getItem('ib_dash_tab') || '') ||
    pickTab(readPrefs().tab || '');
  const sessionsFilterBar = document.getElementById('sessions-filter-bar');
  const filterTabInput = document.getElementById('filter-tab-input');
  const moreFiltersEl = document.querySelector('#sessions-filter-bar .more-filters');
  const sessionsOnlyEls = document.querySelectorAll('[data-sessions-only]');
  const syncWindowLinks = (name) => {
    if (sessionsFilterBar) sessionsFilterBar.hidden = name === 'replays' || name === 'cd';
    if (filterTabInput) filterTabInput.value = name || 'sessions';
    const hideSessOnly = SESSIONS_ONLY_TABS.has(name);
    sessionsOnlyEls.forEach((el) => {
      el.hidden = hideSessOnly;
    });
    if (moreFiltersEl) {
      moreFiltersEl.summary = hideSessOnly
        ? 'More filters (ref, commit, preset)'
        : 'More filters (ref, commit, preset, page size)';
    }
    document.querySelectorAll('header .seg-group a.seg-btn').forEach((link) => {
      try {
        const u = new URL(link.getAttribute('href') || '', window.location.href);
        if (name === 'replays') {
          u.searchParams.set('tab', 'replays');
          u.searchParams.set('r_page', '1');
        } else if (name && name !== 'sessions') {
          u.searchParams.set('tab', name);
        } else {
          u.searchParams.delete('tab');
        }
        u.hash = `#${name}`;
        link.setAttribute('href', `${u.search}${u.hash}`);
      } catch {}
    });
  };
  if (saved) {
    customElements.whenDefined('wa-tab-group').then(() => {
      tabGroup.active = saved;
    });
    syncWindowLinks(saved);
  }
  const onSelectTab = (name) => {
    try {
      window.sessionStorage?.setItem('ib_dash_tab', name);
    } catch {}
    savePrefs({ tab: name });
    syncWindowLinks(name);
    const u = new URL(window.location.href);
    if (name === 'sessions') u.searchParams.delete('tab');
    else u.searchParams.set('tab', name);
    window.history?.replaceState?.(null, '', `${u.pathname}${u.search}#${name}`);
  };
  tabGroup.addEventListener('wa-tab-show', (ev) => {
    const name = pickTab(ev.detail?.name || '');
    if (name) onSelectTab(name);
  });
  document.querySelectorAll('[data-open-tab]').forEach((el) => {
    el.addEventListener('click', (ev) => {
      const target = pickTab(el.getAttribute('data-open-tab') || '');
      if (!target) return;
      ev.preventDefault();
      customElements.whenDefined('wa-tab-group').then(() => {
        tabGroup.active = target;
        tabGroup.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      });
      onSelectTab(target);
    });
  });
}

function bindRowToggle(selector, attr, onToggle) {
  document.querySelectorAll(selector).forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = document.getElementById(btn.getAttribute(attr) || '');
      if (!row) return;
      const open = row.hidden;
      row.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      onToggle(btn, row, open);
    });
  });
}

bindRowToggle('button[data-toggle-hist]', 'data-toggle-hist', (_btn, row, open) => {
  const chart = open ? row.querySelector('.hist-chart') : null;
  if (chart && !chart.dataset.histScaleMode) renderHistogramSvg(chart, 'linear');
});

bindRowToggle('wa-button[data-toggle-detail]', 'data-toggle-detail', (btn, row, open) => {
  btn.variant = open ? 'brand' : 'neutral';
  if (open) highlightJsonPre(row.querySelector('pre[data-json-highlight]'));
});

document.querySelectorAll('wa-button[data-hist-scale]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.getAttribute('data-hist-scale') || 'linear';
    const row = document.getElementById(btn.getAttribute('data-hist-target') || '');
    if (!row) return;
    renderHistogramSvg(row.querySelector('.hist-chart'), mode);
    row.querySelectorAll('wa-button[data-hist-scale]').forEach((b) => {
      b.variant = b.getAttribute('data-hist-scale') === mode ? 'brand' : 'neutral';
    });
  });
});

document.querySelectorAll('form[data-confirm]').forEach((form) => {
  form.addEventListener('submit', (ev) => {
    if (!window.confirm(form.getAttribute('data-confirm') || 'Confirm action?')) ev.preventDefault();
  });
});

document.documentElement.dataset.dashReady = '1';
