import '../../vendor/webawesome/components/card/card.js';
import '../../vendor/webawesome/components/badge/badge.js';
import '../../vendor/webawesome/components/button/button.js';
import '../../vendor/webawesome/components/select/select.js';
import '../../vendor/webawesome/components/option/option.js';
import '../../vendor/webawesome/components/input/input.js';
import '../../vendor/webawesome/components/callout/callout.js';
import '../../vendor/webawesome/components/copy-button/copy-button.js';
import '../../vendor/webawesome/components/divider/divider.js';

const JSON_TOKEN_RE =
  /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:])/g;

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

document.querySelectorAll('wa-select[data-auto-submit]').forEach((el) => {
  el.addEventListener('change', () => {
    const form = el.form || el.closest('form');
    if (form) form.submit();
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
