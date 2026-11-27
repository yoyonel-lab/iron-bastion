/**
 * Shared lightweight DOM builders for lazy floating developer inspectors
 * (`F6` Shadow Inspector & `F7` GI Inspector) — zero CSS/DOM duplication.
 */
export function el(doc, tag, css = '', text = '') {
  const node = doc.createElement(tag);
  if (css) node.style.cssText = css;
  if (text) node.textContent = text;
  return node;
}

export function mkBtn(doc, label, onClick) {
  const b = el(
    doc,
    'button',
    'background:rgba(16,28,44,0.92);color:#d7eeff;border:1px solid rgba(87,230,255,0.34);border-radius:4px;padding:3px 7px;font:600 10px/1.25 monospace;cursor:pointer;',
    label
  );
  b.type = 'button';
  b.addEventListener('click', () => {
    b.blur?.();
    onClick();
  });
  return b;
}

export function setBtnActive(btn, on, accent = '#57e6ff') {
  btn.style.borderColor = on ? accent : 'rgba(87,230,255,0.28)';
  btn.style.background = on ? 'rgba(26,76,102,0.94)' : 'rgba(16,28,44,0.88)';
  btn.style.color = on ? '#ffffff' : '#c6e2f7';
}

export function mkSectionTitle(doc, title) {
  return el(
    doc,
    'div',
    'font:700 10px/1.2 monospace;letter-spacing:0.06em;color:#7de3ff;text-transform:uppercase;margin:6px 0 3px;border-top:1px solid rgba(87,230,255,0.18);padding-top:5px;',
    title
  );
}

export function mkRow(doc) {
  return el(doc, 'div', 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:3px;');
}
