/**
 * Global zero-dependency Lightbox for all documentation screenshots (`.vp-doc img`).
 * Click any image to open full-screen with caption, zoom toggle (100% / Fit),
 * keyboard navigation (`ArrowLeft`, `ArrowRight`, `Escape`), and gallery counter.
 */
export function setupImageLightbox() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};

  let overlay = null;
  let imgEl = null;
  let captionEl = null;
  let counterEl = null;
  let zoomBtn = null;
  let prevBtn = null;
  let nextBtn = null;
  let gallery = [];
  let activeIdx = 0;
  let zoomed = false;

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
          <button type="button" class="doc-lb-btn doc-lb-zoom" title="Zoom 1:1 / Ajuster">Zoom 1:1</button>
          <button type="button" class="doc-lb-btn doc-lb-close" title="Fermer (Échap)">✕</button>
        </div>
      </div>
      <div class="doc-lb-stage">
        <button type="button" class="doc-lb-nav doc-lb-prev" aria-label="Image précédente">‹</button>
        <div class="doc-lb-scroll">
          <img class="doc-lb-img" alt="" />
        </div>
        <button type="button" class="doc-lb-nav doc-lb-next" aria-label="Image suivante">›</button>
      </div>
    `;
    document.body.appendChild(overlay);
    imgEl = overlay.querySelector('.doc-lb-img');
    captionEl = overlay.querySelector('.doc-lb-caption');
    counterEl = overlay.querySelector('.doc-lb-counter');
    zoomBtn = overlay.querySelector('.doc-lb-zoom');
    prevBtn = overlay.querySelector('.doc-lb-prev');
    nextBtn = overlay.querySelector('.doc-lb-next');

    overlay.querySelector('.doc-lb-close').addEventListener('click', close);
    zoomBtn.addEventListener('click', toggleZoom);
    imgEl.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleZoom();
    });
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      step(-1);
    });
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      step(1);
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || e.target.classList.contains('doc-lb-stage') || e.target.classList.contains('doc-lb-scroll')) {
        close();
      }
    });
    window.addEventListener('keydown', onKeyDown);
    return overlay;
  }

  function renderActive() {
    const item = gallery[activeIdx];
    if (!item || !imgEl) return;
    zoomed = false;
    overlay.classList.remove('is-zoomed');
    zoomBtn.textContent = 'Zoom 1:1';
    imgEl.src = item.currentSrc || item.src;
    imgEl.alt = item.alt || '';
    captionEl.textContent = item.alt || item.title || '';
    counterEl.textContent = gallery.length > 1 ? `${activeIdx + 1} / ${gallery.length}` : '1 / 1';
    const multi = gallery.length > 1;
    prevBtn.style.display = multi ? '' : 'none';
    nextBtn.style.display = multi ? '' : 'none';
  }

  function open(targetImg) {
    ensureOverlay();
    gallery = Array.from(document.querySelectorAll('.vp-doc img')).filter(
      (el) => el.naturalWidth > 0 && !el.closest('.doc-lightbox')
    );
    activeIdx = Math.max(0, gallery.indexOf(targetImg));
    renderActive();
    overlay.classList.add('is-open');
    document.documentElement.classList.add('doc-lightbox-open');
  }

  function close() {
    if (!overlay) return;
    overlay.classList.remove('is-open', 'is-zoomed');
    document.documentElement.classList.remove('doc-lightbox-open');
  }

  function toggleZoom() {
    if (!overlay) return;
    zoomed = !zoomed;
    overlay.classList.toggle('is-zoomed', zoomed);
    zoomBtn.textContent = zoomed ? 'Ajuster' : 'Zoom 1:1';
  }

  function step(delta) {
    if (gallery.length <= 1) return;
    activeIdx = (activeIdx + delta + gallery.length) % gallery.length;
    renderActive();
  }

  function onKeyDown(e) {
    if (!overlay?.classList.contains('is-open')) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
  }

  function decorateImages() {
    const imgs = document.querySelectorAll('.vp-doc img');
    for (const img of imgs) {
      if (img.dataset.lbBound === '1') continue;
      img.dataset.lbBound = '1';
      img.classList.add('doc-zoomable-img');
      if (!img.title) img.title = 'Cliquer pour agrandir en plein écran';
      img.addEventListener('click', () => open(img));
    }
  }

  let mo = null;
  const rescan = () => {
    window.requestAnimationFrame(decorateImages);
  };
  decorateImages();
  mo = new MutationObserver(() => decorateImages());
  mo.observe(document.body, { childList: true, subtree: true });
  return rescan;
}
