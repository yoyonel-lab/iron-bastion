const MIN_SCALE = 0.25;
const MAX_SCALE = 20;
const DRAG_THRESHOLD_PX = 4;
const VIEWPORT_SCAN_DELAYS_MS = [60, 200, 600, 1200];

let activeListeners = null;
let cloneSeq = 0;

function rewriteSvgScopedIds(clonedSvg, sourceId) {
  if (!sourceId) return;
  const cloneId = `${sourceId}-v${++cloneSeq}`;
  clonedSvg.setAttribute('id', cloneId);
  clonedSvg.querySelectorAll('style').forEach((styleEl) => {
    styleEl.textContent = styleEl.textContent.replaceAll(sourceId, cloneId);
  });
  for (const el of clonedSvg.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      if (attr.value.includes(sourceId)) {
        attr.value = attr.value.replaceAll(sourceId, cloneId);
      }
    }
  }
}

function createSvgLayerWrapper(sourceSvg) {
  const clonedSvg = sourceSvg.cloneNode(true);
  rewriteSvgScopedIds(clonedSvg, sourceSvg.getAttribute('id'));

  if (!clonedSvg.getAttribute('viewBox')) {
    const w = parseFloat(clonedSvg.getAttribute('width')) || sourceSvg.getBoundingClientRect().width || 800;
    const h = parseFloat(clonedSvg.getAttribute('height')) || sourceSvg.getBoundingClientRect().height || 450;
    clonedSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }

  clonedSvg.removeAttribute('width');
  clonedSvg.removeAttribute('height');
  clonedSvg.style.maxWidth = 'none';
  clonedSvg.style.width = '100%';
  clonedSvg.style.height = '100%';
  clonedSvg.style.display = 'block';
  clonedSvg.style.userSelect = 'none';
  clonedSvg.style.touchAction = 'none';

  const zoomGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  zoomGroup.setAttribute('class', 'mermaid-zoom-layer');
  while (clonedSvg.firstChild) {
    zoomGroup.appendChild(clonedSvg.firstChild);
  }
  clonedSvg.appendChild(zoomGroup);

  return { svgEl: clonedSvg, zoomGroup };
}

function createCardMarkup() {
  const card = document.createElement('div');
  card.className = 'mermaid-card';

  const header = document.createElement('div');
  header.className = 'mermaid-header';
  header.innerHTML = `
    <div class="mermaid-badge">
      <svg class="mermaid-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
        <path fill="currentColor" d="M3 3h8v8H3V3m10 0h8v8h-8V3M3 13h8v8H3v-8m10 0h8v8h-8v-8Z"/>
      </svg>
      <span>Schéma interactif</span>
      <span class="mermaid-zoom-pct">100%</span>
    </div>
    <div class="mermaid-hint">Clic : Plein écran · Glisser : Pan · Molette : Zoom</div>
    <div class="mermaid-toolbar">
      <button type="button" class="mermaid-btn btn-zoom-in" title="Zoomer (+)" aria-label="Zoomer">+</button>
      <button type="button" class="mermaid-btn btn-zoom-out" title="Dézoomer (-)" aria-label="Dézoomer">−</button>
      <button type="button" class="mermaid-btn btn-reset" title="Réinitialiser (100%)" aria-label="Réinitialiser">↻</button>
      <button type="button" class="mermaid-btn btn-fullscreen" title="Plein écran (Échap pour fermer)" aria-label="Plein écran">⛶</button>
    </div>
  `;

  const viewport = document.createElement('div');
  viewport.className = 'mermaid-viewport';

  card.appendChild(header);
  card.appendChild(viewport);
  return { card, header, viewport };
}

function getOrCreateBackdrop() {
  let backdrop = document.querySelector('.mermaid-modal-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.className = 'mermaid-modal-backdrop';
    document.body.appendChild(backdrop);
  }
  return backdrop;
}

function attachInteraction(card, header, viewport, state) {
  const pctEl = header.querySelector('.mermaid-zoom-pct');
  const fsBtn = header.querySelector('.btn-fullscreen');
  const pointers = new Map();
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartTx = 0;
  let dragStartTy = 0;
  let lastPinchDist = 0;
  let hasMoved = false;

  const screenToSvgRoot = (clientX, clientY) => {
    const ctm = state.svgEl?.getScreenCTM();
    if (!ctm) return { x: clientX, y: clientY };
    const pt = state.svgEl.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    return pt.matrixTransform(ctm.inverse());
  };

  const applyTransform = () => {
    if (!state.zoomGroup) return;
    state.zoomGroup.setAttribute('transform', `translate(${state.tx}, ${state.ty}) scale(${state.scale})`);
    pctEl.textContent = `${Math.round(state.scale * 100)}%`;
  };

  const zoomAt = (factor, clientX, clientY) => {
    const rect = viewport.getBoundingClientRect();
    const cx = clientX ?? rect.left + rect.width / 2;
    const cy = clientY ?? rect.top + rect.height / 2;
    const pt = screenToSvgRoot(cx, cy);
    const nextScale = Math.min(Math.max(MIN_SCALE, state.scale * factor), MAX_SCALE);
    const ratio = nextScale / state.scale;
    state.tx = pt.x - (pt.x - state.tx) * ratio;
    state.ty = pt.y - (pt.y - state.ty) * ratio;
    state.scale = nextScale;
    applyTransform();
  };

  const resetTransform = () => {
    state.scale = 1;
    state.tx = 0;
    state.ty = 0;
    applyTransform();
  };

  const setFullscreen = (open) => {
    const backdrop = getOrCreateBackdrop();
    card.classList.toggle('is-fullscreen', open);
    backdrop.classList.toggle('is-visible', open);
    document.body.classList.toggle('has-mermaid-modal', open);
    fsBtn.textContent = open ? '✕' : '⛶';
    fsBtn.title = open ? 'Fermer (Échap)' : 'Plein écran (Échap pour fermer)';
    resetTransform();
  };

  viewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomAt(e.deltaY < 0 ? 1.15 : 0.87, e.clientX, e.clientY);
    },
    { passive: false }
  );

  viewport.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, a')) return;
    viewport.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      hasMoved = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      dragStartTx = state.tx;
      dragStartTy = state.ty;
      viewport.classList.add('is-dragging');
    } else if (pointers.size === 2) {
      hasMoved = true;
      const [a, b] = [...pointers.values()];
      lastPinchDist = Math.hypot(b.x - a.x, b.y - a.y);
    }
  });

  viewport.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      if (lastPinchDist > 0 && dist > 0) {
        zoomAt(dist / lastPinchDist, (a.x + b.x) / 2, (a.y + b.y) / 2);
      }
      lastPinchDist = dist;
      return;
    }

    if (pointers.size === 1) {
      if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > DRAG_THRESHOLD_PX) {
        hasMoved = true;
      }
      if (!hasMoved) return;
      const p0 = screenToSvgRoot(dragStartX, dragStartY);
      const p1 = screenToSvgRoot(e.clientX, e.clientY);
      state.tx = dragStartTx + (p1.x - p0.x);
      state.ty = dragStartTy + (p1.y - p0.y);
      applyTransform();
    }
  });

  const endPointer = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
    if (pointers.size === 0) {
      viewport.classList.remove('is-dragging');
      if (e.type === 'pointerup' && !hasMoved && !card.classList.contains('is-fullscreen')) {
        setFullscreen(true);
      }
    }
  };

  viewport.addEventListener('pointerup', endPointer);
  viewport.addEventListener('pointercancel', endPointer);
  viewport.addEventListener('dblclick', () => {
    if (!hasMoved) setFullscreen(!card.classList.contains('is-fullscreen'));
  });

  header.querySelector('.btn-zoom-in').addEventListener('click', () => zoomAt(1.3));
  header.querySelector('.btn-zoom-out').addEventListener('click', () => zoomAt(0.77));
  header.querySelector('.btn-reset').addEventListener('click', resetTransform);
  fsBtn.addEventListener('click', () => setFullscreen(!card.classList.contains('is-fullscreen')));

  getOrCreateBackdrop().addEventListener('click', () => {
    if (card.classList.contains('is-fullscreen')) setFullscreen(false);
  });

  return { applyTransform, setFullscreen };
}

function findRenderedMermaidSvg(originalEl) {
  const svg = originalEl.querySelector(':scope > svg');
  if (!svg || svg.getAttribute('aria-roledescription') === 'error') return null;
  return svg;
}

function mountOrUpdateSvg(originalEl, viewport, state, applyTransform) {
  const sourceSvg = findRenderedMermaidSvg(originalEl);
  if (!sourceSvg) return false;
  const wrapped = createSvgLayerWrapper(sourceSvg);
  state.svgEl = wrapped.svgEl;
  state.zoomGroup = wrapped.zoomGroup;
  viewport.replaceChildren(wrapped.svgEl);
  applyTransform();
  return true;
}

function initMermaidViewer(originalEl) {
  if (originalEl.dataset.mermaidViewerInit) return;
  const sourceSvg = findRenderedMermaidSvg(originalEl);
  if (!sourceSvg) return;

  originalEl.dataset.mermaidViewerInit = 'true';
  const state = { scale: 1, tx: 0, ty: 0, svgEl: null, zoomGroup: null };
  const { card, header, viewport } = createCardMarkup();
  const { applyTransform, setFullscreen } = attachInteraction(card, header, viewport, state);

  mountOrUpdateSvg(originalEl, viewport, state, applyTransform);
  originalEl.style.display = 'none';
  originalEl.after(card);

  const themeSyncObserver = new MutationObserver(() => {
    mountOrUpdateSvg(originalEl, viewport, state, applyTransform);
  });
  themeSyncObserver.observe(originalEl, { childList: true });

  card._closeFullscreenIfOpen = () => {
    if (card.classList.contains('is-fullscreen')) setFullscreen(false);
  };
}

export function scanMermaidDiagrams() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.mermaid').forEach(initMermaidViewer);
}

export function setupMermaidInteractive() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (activeListeners) activeListeners.abort();
  activeListeners = new AbortController();

  const onEscape = (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.mermaid-card.is-fullscreen').forEach((card) => {
      card._closeFullscreenIfOpen?.();
    });
  };
  window.addEventListener('keydown', onEscape, { signal: activeListeners.signal });

  const scheduleScan = () => {
    scanMermaidDiagrams();
    for (const ms of VIEWPORT_SCAN_DELAYS_MS) {
      setTimeout(scanMermaidDiagrams, ms);
    }
  };

  const domObserver = new MutationObserver(scanMermaidDiagrams);
  domObserver.observe(document.documentElement, { childList: true, subtree: true });
  activeListeners.signal.addEventListener('abort', () => domObserver.disconnect());

  scheduleScan();
  return scheduleScan;
}
