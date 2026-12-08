/**
 * Global zero-dependency interactive Lightbox for all documentation images & SVGs (`.vp-doc img`).
 * Features:
 * - Auto-fit upscaling/downscaling to fill ~90% of the viewport cleanly (even SVGs on QHD/4K screens)
 * - Continuous zoom (`0.25x`..`6x`) via mouse wheel (cursor-anchored), `+`/`-` buttons, keyboard, double-click, and 2-finger pinch
 * - Smooth drag-to-pan (`grab` / `grabbing`) without accidental backdrop close
 * - Gallery navigation (`ArrowLeft`, `ArrowRight`, `Escape`, `0` Fit, `1` 1:1)
 */
const MIN_SCALE = 0.25;
const MAX_SCALE = 6.0;
const WHEEL_FACTOR = 1.15;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function resolveIntrinsicSize(imgEl, sourceImg) {
  const nw = imgEl.naturalWidth || sourceImg?.naturalWidth || sourceImg?.clientWidth || 960;
  const nh = imgEl.naturalHeight || sourceImg?.naturalHeight || sourceImg?.clientHeight || 540;
  return { w: Math.max(1, nw), h: Math.max(1, nh) };
}

function computeFitScale(stageRect, natW, natH) {
  const padW = Math.max(200, stageRect.width - 120);
  const padH = Math.max(160, stageRect.height - 36);
  const fit = Math.min(padW / natW, padH / natH);
  // Allow upscaling crisp SVGs and clean screenshots up to 3.0x so they fill QHD/4K monitors nicely
  return clamp(fit, MIN_SCALE, 3.0);
}

export function setupImageLightbox() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};

  let overlay = null;
  let stageEl = null;
  let viewportEl = null;
  let imgEl = null;
  let captionEl = null;
  let counterEl = null;
  let zoomPctBtn = null;
  let prevBtn = null;
  let nextBtn = null;
  let gallery = [];
  let activeIdx = 0;

  let natW = 960;
  let natH = 540;
  let fitScale = 1;
  let scale = 1;
  let tx = 0;
  let ty = 0;

  let dragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragOrigTx = 0;
  let dragOrigTy = 0;
  let pinchStartDist = 0;
  let pinchStartScale = 1;

  function applyTransform() {
    if (!imgEl || !zoomPctBtn) return;
    imgEl.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    zoomPctBtn.textContent = `${Math.round(scale * 100)}%`;
    overlay.classList.toggle('is-zoomed', scale > fitScale * 1.03);
  }

  function centerAtScale(nextScale) {
    if (!viewportEl) return;
    const rect = viewportEl.getBoundingClientRect();
    scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    tx = (rect.width - natW * scale) * 0.5;
    ty = (rect.height - natH * scale) * 0.5;
    applyTransform();
  }

  function zoomAroundPoint(nextScale, clientX, clientY) {
    if (!viewportEl) return;
    const rect = viewportEl.getBoundingClientRect();
    const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const ratio = clamped / scale;
    tx = px - (px - tx) * ratio;
    ty = py - (py - ty) * ratio;
    scale = clamped;
    applyTransform();
  }

  function zoomByFactor(factor) {
    if (!viewportEl) return;
    const rect = viewportEl.getBoundingClientRect();
    zoomAroundPoint(scale * factor, rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
  }

  function resetFit() {
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    fitScale = computeFitScale(rect, natW, natH);
    centerAtScale(fitScale);
  }

  function onWheel(e) {
    if (!overlay?.classList.contains('is-open')) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? WHEEL_FACTOR : 1 / WHEEL_FACTOR;
    zoomAroundPoint(scale * factor, e.clientX, e.clientY);
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    if (e.target.closest('.doc-lb-nav') || e.target.closest('.doc-lb-topbar')) return;
    dragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragOrigTx = tx;
    dragOrigTy = ty;
    viewportEl.classList.add('is-dragging');
    viewportEl.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
    tx = dragOrigTx + dx;
    ty = dragOrigTy + dy;
    applyTransform();
  }

  function onPointerUp(e) {
    if (!dragging) return;
    dragging = false;
    viewportEl.classList.remove('is-dragging');
    try {
      viewportEl.releasePointerCapture?.(e.pointerId);
    } catch {
      /* ignore if pointer capture already released */
    }
  }

  function onTouchStart(e) {
    if (e.touches.length !== 2) return;
    const [a, b] = e.touches;
    pinchStartDist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1;
    pinchStartScale = scale;
  }

  function onTouchMove(e) {
    if (e.touches.length !== 2 || !pinchStartDist) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
    const cx = (a.clientX + b.clientX) * 0.5;
    const cy = (a.clientY + b.clientY) * 0.5;
    zoomAroundPoint(pinchStartScale * (dist / pinchStartDist), cx, cy);
  }

  function bindOverlayEvents() {
    overlay.querySelector('.doc-lb-close').addEventListener('click', close);
    overlay.querySelector('.doc-lb-zoom-out').addEventListener('click', () => zoomByFactor(1 / 1.3));
    overlay.querySelector('.doc-lb-zoom-in').addEventListener('click', () => zoomByFactor(1.3));
    overlay.querySelector('.doc-lb-fit').addEventListener('click', resetFit);
    overlay.querySelector('.doc-lb-one').addEventListener('click', () => centerAtScale(1.0));
    zoomPctBtn.addEventListener('click', resetFit);

    viewportEl.addEventListener('wheel', onWheel, { passive: false });
    viewportEl.addEventListener('pointerdown', onPointerDown);
    viewportEl.addEventListener('pointermove', onPointerMove);
    viewportEl.addEventListener('pointerup', onPointerUp);
    viewportEl.addEventListener('pointercancel', onPointerUp);
    viewportEl.addEventListener('touchstart', onTouchStart, { passive: true });
    viewportEl.addEventListener('touchmove', onTouchMove, { passive: false });

    viewportEl.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (Math.abs(scale - fitScale) > 0.08) resetFit();
      else zoomAroundPoint(Math.max(fitScale * 2.1, 2.0), e.clientX, e.clientY);
    });

    viewportEl.addEventListener('click', (e) => {
      if (dragMoved) {
        dragMoved = false;
        return;
      }
      if (e.target === viewportEl) close();
    });

    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      step(-1);
    });
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      step(1);
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
  }

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'doc-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Visionneuse capture grand format');
    overlay.innerHTML = `
      <div class="doc-lb-topbar">
        <span class="doc-lb-counter"></span>
        <span class="doc-lb-caption"></span>
        <div class="doc-lb-actions">
          <button type="button" class="doc-lb-btn doc-lb-zoom-out" title="Dézoomer (-)">−</button>
          <button type="button" class="doc-lb-btn doc-lb-pct" title="Ajuster à l'écran (0)">100%</button>
          <button type="button" class="doc-lb-btn doc-lb-zoom-in doc-lb-zoom" title="Zoomer (+)">+</button>
          <button type="button" class="doc-lb-btn doc-lb-fit" title="Ajuster à l'écran (0)">Ajuster</button>
          <button type="button" class="doc-lb-btn doc-lb-one" title="Taille native 1:1 (1)">1:1</button>
          <button type="button" class="doc-lb-btn doc-lb-close" title="Fermer (Échap)">✕</button>
        </div>
      </div>
      <div class="doc-lb-stage">
        <button type="button" class="doc-lb-nav doc-lb-prev" aria-label="Image précédente">‹</button>
        <div class="doc-lb-viewport">
          <img class="doc-lb-img" alt="" draggable="false" />
        </div>
        <button type="button" class="doc-lb-nav doc-lb-next" aria-label="Image suivante">›</button>
      </div>
      <div class="doc-lb-hint">Molette : zoomer · Glisser : déplacer · Double-clic : zoom 2× · ←/→ : naviguer · Échap : fermer</div>
    `;
    document.body.appendChild(overlay);
    stageEl = overlay.querySelector('.doc-lb-stage');
    viewportEl = overlay.querySelector('.doc-lb-viewport');
    imgEl = overlay.querySelector('.doc-lb-img');
    captionEl = overlay.querySelector('.doc-lb-caption');
    counterEl = overlay.querySelector('.doc-lb-counter');
    zoomPctBtn = overlay.querySelector('.doc-lb-pct');
    prevBtn = overlay.querySelector('.doc-lb-prev');
    nextBtn = overlay.querySelector('.doc-lb-next');
    bindOverlayEvents();
    return overlay;
  }

  function renderActive() {
    const item = gallery[activeIdx];
    if (!item || !imgEl) return;
    const src = item.currentSrc || item.src;
    imgEl.onload = () => {
      const dim = resolveIntrinsicSize(imgEl, item);
      natW = dim.w;
      natH = dim.h;
      imgEl.style.width = `${natW}px`;
      imgEl.style.height = `${natH}px`;
      resetFit();
    };
    imgEl.src = src;
    imgEl.alt = item.alt || '';
    captionEl.textContent = item.alt || item.title || '';
    counterEl.textContent = gallery.length > 1 ? `${activeIdx + 1} / ${gallery.length}` : '1 / 1';
    const multi = gallery.length > 1;
    prevBtn.style.display = multi ? '' : 'none';
    nextBtn.style.display = multi ? '' : 'none';
    if (imgEl.complete) {
      const dim = resolveIntrinsicSize(imgEl, item);
      natW = dim.w;
      natH = dim.h;
      imgEl.style.width = `${natW}px`;
      imgEl.style.height = `${natH}px`;
      window.requestAnimationFrame(resetFit);
    }
  }

  function open(targetImg) {
    ensureOverlay();
    gallery = Array.from(document.querySelectorAll('.vp-doc img')).filter(
      (el) => (el.naturalWidth > 0 || el.clientWidth > 0) && !el.closest('.doc-lightbox')
    );
    activeIdx = Math.max(0, gallery.indexOf(targetImg));
    overlay.classList.add('is-open');
    document.documentElement.classList.add('doc-lightbox-open');
    renderActive();
  }

  function close() {
    if (!overlay) return;
    dragging = false;
    overlay.classList.remove('is-open', 'is-zoomed');
    document.documentElement.classList.remove('doc-lightbox-open');
  }

  function step(delta) {
    if (gallery.length <= 1) return;
    activeIdx = (activeIdx + delta + gallery.length) % gallery.length;
    renderActive();
  }

  function onResize() {
    if (!overlay?.classList.contains('is-open')) return;
    resetFit();
  }

  function onKeyDown(e) {
    if (!overlay?.classList.contains('is-open')) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === '+' || e.key === '=') zoomByFactor(1.25);
    else if (e.key === '-') zoomByFactor(1 / 1.25);
    else if (e.key === '0') resetFit();
    else if (e.key === '1') centerAtScale(1.0);
  }

  function decorateImages() {
    const imgs = document.querySelectorAll('.vp-doc img');
    for (const img of imgs) {
      if (img.dataset.lbBound === '1') continue;
      img.dataset.lbBound = '1';
      img.classList.add('doc-zoomable-img');
      if (!img.title) img.title = 'Cliquer pour agrandir & zoomer';
      img.addEventListener('click', () => open(img));
    }
  }

  const rescan = () => {
    window.requestAnimationFrame(decorateImages);
  };
  decorateImages();
  const mo = new MutationObserver(() => decorateImages());
  mo.observe(document.body, { childList: true, subtree: true });
  return rescan;
}
