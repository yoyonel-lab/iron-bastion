import * as THREE from 'three';
import { resolveFlightHints, isCriticalVitals, formatCriticalBannerText } from './statusStrings.js';

const _projPos = new THREE.Vector3();
const SECTOR_FADE_SEC = 6.0;
const HINT_FADE_SEC = 20.0;
const COMBO_WINDOW_SEC = 3.5;
const CRIT_COMMS_COOLDOWN_SEC = 12.0;
const EDGE_MARGIN_PX = 24;

function renderHintChildren(doc, container, items) {
  if (!container) return;
  if (typeof doc?.createElement !== 'function' || typeof container.replaceChildren !== 'function') {
    container.textContent = items.map((it) => `${it.keys.join(' ')} ${it.label}`).join(' · ');
    return;
  }
  const nodes = items.map((it) => {
    const span = doc.createElement('span');
    for (let i = 0; i < it.keys.length; i++) {
      const kbd = doc.createElement('kbd');
      kbd.textContent = it.keys[i];
      span.appendChild?.(kbd);
    }
    if (typeof doc.createTextNode === 'function') {
      span.appendChild?.(doc.createTextNode(` ${it.label}`));
    } else {
      span.textContent = `${it.keys.join(' ')} ${it.label}`;
    }
    return span;
  });
  container.replaceChildren(...nodes);
}

function projectToEdge(worldPos, camera, w, h) {
  _projPos.copy(worldPos).project(camera);
  let nx = _projPos.x;
  let ny = _projPos.y;
  const behind = _projPos.z > 1;
  if (!behind && Math.abs(nx) <= 0.92 && Math.abs(ny) <= 0.92) return null;
  if (behind) {
    nx = -nx;
    ny = -ny;
  }
  const mag = Math.hypot(nx, ny) || 1;
  const dx = nx / mag;
  const dy = -ny / mag;
  const halfW = Math.max(40, w * 0.5 - EDGE_MARGIN_PX);
  const halfH = Math.max(40, h * 0.5 - EDGE_MARGIN_PX);
  const scale = Math.min(halfW / Math.max(0.001, Math.abs(dx)), halfH / Math.max(0.001, Math.abs(dy)));
  return {
    x: Math.round(w * 0.5 + dx * scale),
    y: Math.round(h * 0.5 + dy * scale),
    angle: Math.atan2(dy, dx),
  };
}

function collectBossPoints(activeBoss) {
  const pts = [];
  if (activeBoss.subPhase === 'A' && Array.isArray(activeBoss.shieldGens)) {
    for (let i = 0; i < activeBoss.shieldGens.length && pts.length < 6; i++) {
      const g = activeBoss.shieldGens[i];
      if (g?.alive && g.group?.getWorldPosition) pts.push(g.group);
    }
    return pts;
  }
  if (activeBoss.bridgeCoreGroup?.getWorldPosition) pts.push(activeBoss.bridgeCoreGroup);
  return pts;
}

function collectOffscreenPoints(arenas, activeBoss, isBossCombat) {
  if (isBossCombat && activeBoss) return collectBossPoints(activeBoss);
  const enemies = arenas?.allEnemySlots;
  if (!Array.isArray(enemies)) return [];
  const pts = [];
  for (let i = 0; i < enemies.length && pts.length < 16; i++) {
    const e = enemies[i];
    if (e?.alive && e.mesh?.visible && e.mesh.position.z < 5) pts.push(e.mesh);
  }
  return pts;
}

const _tmpWorld = new THREE.Vector3();

/**
 * Manages transient, zero-layout-thrash HUD overlays (D3):
 * - Score delta popups & combo multiplier
 * - Sector chip 6s auto-fade
 * - Contextual hint bar (AZERTY/Gamepad/Boss/Critical) + 20s quiet auto-fade
 * - Off-screen hostile edge chevrons (pooled, transform-only)
 */
export function createHudOverlays({
  doc = globalThis.document,
  win = globalThis.window,
  nav = globalThis.navigator,
  isGamepadActive = () => false,
  onCriticalAlert = null,
  onCriticalChange = null,
} = {}) {
  const elSectorChip = doc?.getElementById('hud-sector-chip');
  const elScoreCombo = doc?.getElementById('score-combo');
  const elPopLayer = doc?.getElementById('score-pop-layer');
  const elOffscreenLayer = doc?.getElementById('offscreen-layer');
  const elHints = doc?.getElementById('hud-hints');
  const elCritVignette = doc?.getElementById('crit-vignette');
  const elDamageArc = doc?.getElementById('damage-arc');
  const elCritBanner = doc?.getElementById('crit-banner');
  const elCritBannerText = doc?.getElementById('crit-banner-text');

  const popPool = elPopLayer?.children ? [...elPopLayer.children] : [];
  const chevPool = elOffscreenLayer?.children ? [...elOffscreenLayer.children] : [];

  let isAzerty = Boolean(nav?.language?.toLowerCase?.().startsWith('fr'));
  if (typeof nav?.keyboard?.getLayoutMap === 'function') {
    nav.keyboard
      .getLayoutMap()
      .then((map) => {
        isAzerty = map?.get?.('KeyW') === 'z' || map?.get?.('KeyQ') === 'a';
      })
      .catch(() => {});
  }

  let lastScore = 0;
  let lastSimTime = 0;
  let lastShield = 100;
  let comboCount = 0;
  let bestCombo = 1;
  let damageTaken = 0;
  let comboTimer = 0;
  let popCursor = 0;
  let sectorKey = '';
  let sectorVisibleTime = 0;
  let hintKey = '';
  let quietFlightTime = 0;
  let prevChevActive = 0;
  let wasCritical = false;
  let critCommsCooldown = 0;
  let lastCritBannerText = '';

  function resetRunTrackers(state) {
    lastScore = state.score || 0;
    lastSimTime = state.simTime || 0;
    lastShield = state.shield ?? 100;
    comboCount = 0;
    bestCombo = 1;
    damageTaken = 0;
    comboTimer = 0;
    sectorVisibleTime = 0;
    quietFlightTime = 0;
    wasCritical = false;
    critCommsCooldown = 0;
    lastCritBannerText = '';
    elScoreCombo?.classList?.add('is-hidden');
    elCritVignette?.classList?.remove('active');
    elDamageArc?.classList?.remove('active');
    elCritBanner?.classList?.add('is-hidden');
    elSectorChip?.classList?.remove('is-crit');
  }

  function triggerScorePop(delta) {
    if (popPool.length === 0) return;
    const node = popPool[popCursor % popPool.length];
    popCursor++;
    node.textContent = `+${delta}`;
    node.classList?.remove('is-pop');
    node.classList?.add('is-pop');
  }

  function updateScoreCombo(state, dt) {
    const score = state.score || 0;
    if (score > lastScore) {
      const delta = score - lastScore;
      comboCount = comboTimer > 0 ? Math.min(9, comboCount + 1) : 1;
      if (comboCount > bestCombo) bestCombo = comboCount;
      comboTimer = COMBO_WINDOW_SEC;
      triggerScorePop(delta);
    } else if (comboTimer > 0) {
      comboTimer = Math.max(0, comboTimer - dt);
      if (comboTimer === 0) comboCount = 0;
    }
    lastScore = score;
    if (!elScoreCombo) return;
    const showCombo = comboCount >= 2;
    elScoreCombo.classList?.toggle('is-hidden', !showCombo);
    if (showCombo) {
      elScoreCombo.textContent = `\u00d7${comboCount} COMBO`;
      elScoreCombo.classList?.toggle('is-hot', comboCount >= 4);
    }
  }

  function updateSectorFade(nextKey, dt, isBossUi, isCritical) {
    if (!elSectorChip) return;
    elSectorChip.classList?.toggle('is-hidden', Boolean(isBossUi));
    elSectorChip.classList?.toggle('is-crit', Boolean(isCritical && !isBossUi));
    if (isBossUi) return;
    if (isCritical) {
      sectorVisibleTime = 0;
      elSectorChip.classList?.remove('is-faded');
      return;
    }
    if (nextKey !== sectorKey) {
      sectorKey = nextKey;
      sectorVisibleTime = 0;
    } else {
      sectorVisibleTime += dt;
    }
    elSectorChip.classList?.toggle('is-faded', sectorVisibleTime >= SECTOR_FADE_SEC);
  }

  function syncCriticalBanner(isCritical, isBossUi, sh, af) {
    if (!elCritBanner) return;
    elCritBanner.classList?.toggle('is-hidden', !isCritical);
    elCritBanner.classList?.toggle('in-boss', Boolean(isBossUi));
    if (!isCritical || !elCritBannerText) return;
    const txt = formatCriticalBannerText(sh, af);
    if (txt !== lastCritBannerText) {
      lastCritBannerText = txt;
      elCritBannerText.textContent = txt;
    }
  }

  function updateCriticalOverlays(state, dt, isCritical, isBossUi) {
    const sh = Math.round(state.shield ?? 100);
    const af = state.shipDamage?.perf?.integrityPct ?? 100;
    if (critCommsCooldown > 0) critCommsCooldown = Math.max(0, critCommsCooldown - dt);

    elCritVignette?.classList?.toggle('active', isCritical);
    if (elDamageArc) {
      elDamageArc.classList?.toggle('active', isCritical || (state.damageFlashTimer || 0) > 0);
      elDamageArc.classList?.toggle('is-right', (state.shipDamage?.perf?.driftX || 0) > 0.5);
    }
    syncCriticalBanner(isCritical, isBossUi, sh, af);
    if (isCritical !== wasCritical) {
      onCriticalChange?.(isCritical);
      if (isCritical && critCommsCooldown === 0) {
        critCommsCooldown = CRIT_COMMS_COOLDOWN_SEC;
        onCriticalAlert?.(sh <= 30 ? 'shield' : 'airframe');
      }
    }
    wasCritical = isCritical;
  }

  function updateHints(state, dt, isBoss, isCoreExposed, isCritical) {
    const sh = state.shield ?? 100;
    if (sh < lastShield - 0.5) {
      damageTaken += lastShield - sh;
    }
    if (!elHints) {
      lastShield = sh;
      return;
    }
    if (sh < lastShield - 1 || isCritical) quietFlightTime = 0;
    else quietFlightTime += dt;
    lastShield = sh;

    const pad = Boolean(isGamepadActive());
    const nextKey = `${isBoss ? 1 : 0}:${isCoreExposed ? 1 : 0}:${isCritical ? 1 : 0}:${pad ? 1 : 0}:${isAzerty ? 1 : 0}`;
    if (nextKey !== hintKey) {
      hintKey = nextKey;
      quietFlightTime = 0;
      const items = resolveFlightHints({ isBoss, isCoreExposed, isCritical, isGamepad: pad, isAzerty });
      renderHintChildren(doc, elHints, items);
      elHints.classList?.toggle('is-crit', isCritical);
    }
    elHints.classList?.toggle('is-faded', !isCritical && quietFlightTime >= HINT_FADE_SEC);
  }

  function updateOffscreenChevrons(state, arenas, activeBoss, camera, isBossCombat) {
    if (chevPool.length === 0 || !camera) return;
    const w = win?.innerWidth || 1280;
    const h = win?.innerHeight || 720;
    const targets = collectOffscreenPoints(arenas, activeBoss, isBossCombat);
    let used = 0;
    for (let i = 0; i < targets.length && used < chevPool.length; i++) {
      const obj = targets[i];
      if (typeof obj.getWorldPosition === 'function') obj.getWorldPosition(_tmpWorld);
      else _tmpWorld.copy(obj.position);
      const edge = projectToEdge(_tmpWorld, camera, w, h);
      if (!edge) continue;
      const node = chevPool[used++];
      node.style.transform = `translate3d(${edge.x}px, ${edge.y}px, 0) translate(-50%, -50%) rotate(${edge.angle.toFixed(2)}rad)`;
      node.classList?.add('active');
    }
    for (let i = used; i < prevChevActive; i++) {
      chevPool[i].classList?.remove('active');
    }
    prevChevActive = used;
  }

  function update({
    state,
    arenas,
    activeBoss,
    camera,
    sectorTagKey,
    isBossUi,
    isBossCombat,
    isCoreExposed,
    isCritical = undefined,
  }) {
    const simTime = state.simTime || 0;
    if (simTime < lastSimTime - 0.5 || (state.score || 0) < lastScore) {
      resetRunTrackers(state);
    }
    const dt = Math.max(0, Math.min(0.25, simTime - lastSimTime));
    lastSimTime = simTime;

    const crit =
      typeof isCritical === 'boolean'
        ? isCritical
        : isCriticalVitals(Math.round(state.shield ?? 100), state.shipDamage?.perf?.integrityPct ?? 100);

    updateScoreCombo(state, dt);
    updateSectorFade(sectorTagKey, dt, isBossUi, crit);
    updateCriticalOverlays(state, dt, crit, isBossUi);
    updateHints(state, dt, isBossCombat, isCoreExposed, crit);
    updateOffscreenChevrons(state, arenas, activeBoss, camera, isBossCombat);
  }

  return {
    update,
    resetRunTrackers,
    getRunMetrics: () => ({ bestCombo, damageTaken: Math.round(damageTaken) }),
  };
}
