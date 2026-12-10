/** Shared lightweight DOM builders for lazy floating developer inspectors (F6/F7/Reveal). */
export function el(doc, tag, css = '', text = '') {
  const node = doc.createElement(tag);
  if (css) node.style.cssText = css;
  if (text) node.textContent = text;
  return node;
}

export function mkBtn(doc, label, onClick, pad = '3px 7px', fontSize = 10) {
  const b = el(
    doc,
    'button',
    `background:rgba(16,28,44,0.92);color:#d7eeff;border:1px solid rgba(87,230,255,0.34);border-radius:4px;padding:${pad};font:600 ${fontSize}px/1.25 monospace;cursor:pointer;`,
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

export const mkSectionTitle = (doc, title) =>
  el(
    doc,
    'div',
    'font:700 10px/1.2 monospace;letter-spacing:0.06em;color:#7de3ff;text-transform:uppercase;margin:6px 0 3px;border-top:1px solid rgba(87,230,255,0.18);padding-top:5px;',
    title
  );

export const mkRow = (doc) =>
  el(doc, 'div', 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:3px;');

export function mkBtnGroup(doc, row, specs, onPick) {
  return specs.map(([id, lbl, accent]) => {
    const btn = mkBtn(doc, lbl, () => onPick(id));
    row.appendChild(btn);
    return { id, btn, accent };
  });
}

export function mkSlider(doc, label, min, max, step, value, fmt, onChange, lblW = 76, valW = 86) {
  const wrap = el(doc, 'div', 'display:flex;align-items:center;gap:6px;margin:2px 0;font:10px/1.2 monospace;');
  const inp = el(doc, 'input', 'flex:1;accent-color:#57e6ff;cursor:pointer;');
  Object.assign(inp, {
    type: 'range',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
  });
  const valEl = el(
    doc,
    'span',
    `min-width:${valW}px;text-align:right;color:#e6f6ff;white-space:nowrap;`,
    fmt(value)
  );
  inp.addEventListener('input', () => {
    const v = Number(inp.value);
    valEl.textContent = fmt(v);
    onChange(v);
  });
  wrap.appendChild(el(doc, 'span', `width:${lblW}px;color:#b4d6ee;white-space:nowrap;`, label));
  wrap.appendChild(inp);
  wrap.appendChild(valEl);
  return {
    wrap,
    inp,
    valEl,
    setValue: (v) => {
      inp.value = String(v);
      valEl.textContent = fmt(v);
    },
  };
}
