import * as THREE from 'three';
import { isAzertyLocale, detectAzertyLayout } from '../core/keyboardLayout.js';
import { resolveFlightHints, isCriticalVitals, formatCriticalBannerText } from './statusStrings.js';
import { setCachedText, setCachedClass } from './domFast.js';
import { createScorePopFlight } from './scorePopFlight.js';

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
  getGamepadFamily = () => 'xbox',
  onCriticalAlert = null,
  onCriticalChange = null,
} = {}) {
  const elSectorChip = doc?.getElementById('hud-sector-chip');
  const elScoreCombo = doc?.getElementById('score-combo');
  const elScoreVal = doc?.getElementById('score-val');
  const elScoreBox = doc?.querySelector?.('.score-box') || null;
  const elPopLayer = doc?.getElementById('score-pop-layer');
  const elOffscreenLayer = doc?.getElementById('offscreen-layer');
  const elHints = doc?.getElementById('hud-hints');
  const elCritVignette = doc?.getElementById('crit-vignette');
  const elDamageArc = doc?.getElementById('damage-arc');
  const elCritBanner = doc?.getElementById('crit-banner');
  const elCritBannerText = doc?.getElementById('crit-banner-text');

  const popPool = elPopLayer?.children ? [...elPopLayer.children] : [];
  const chevPool = elOffscreenLayer?.children ? [...elOffscreenLayer.children] : [];
  const domCache = Object.create(null);
  const popFlight = createScorePopFlight({ popPool, elScoreVal, elScoreBox, win });
  const chevTfCache = new Array(chevPool.length).fill('');
  const chevActiveCache = new Array(chevPool.length).fill(false);

  let isAzerty = isAzertyLocale(nav);
  detectAzertyLayout(nav, (isAz) => {
    isAzerty = isAz;
  });

  let lastScore = 0;
  let lastSimTime = 0;
  let lastShield = 100;
  let comboCount = 0;
  let bestCombo = 1;
  let damageTaken = 0;
  let comboTimer = 0;
  let queuedScoreDelta = 0;
  let sectorKey = '';
  let sectorVisibleTime = 0;
  let hintKey = '';
  let quietFlightTime = 0;
  let prevChevActive = 0;
  let wasCritical = false;
  let critCommsCooldown = 0;

  function registerComboHit() {
    comboCount = comboTimer > 0 ? Math.min(9, comboCount + 1) : 1;
    if (comboCount > bestCombo) bestCombo = comboCount;
    comboTimer = COMBO_WINDOW_SEC;
  }

  function resetRunTrackers(state) {
    lastScore = state.score || 0;
    lastSimTime = state.simTime || 0;
    lastShield = state.shield ?? 100;
    comboCount = 0;
    bestCombo = 1;
    damageTaken = 0;
    comboTimer = 0;
    queuedScoreDelta = 0;
    sectorVisibleTime = 0;
    quietFlightTime = 0;
    wasCritical = false;
    critCommsCooldown = 0;
    setCachedClass(domCache, elScoreCombo, 'comboHide', 'is-hidden', true);
    setCachedClass(domCache, elCritVignette, 'critVig', 'active', false);
    setCachedClass(domCache, elDamageArc, 'dmgArc', 'active', false);
    setCachedClass(domCache, elCritBanner, 'critBanHide', 'is-hidden', true);
    setCachedClass(domCache, elSectorChip, 'sectCrit', 'is-crit', false);
    popFlight.reset();
  }

  function enqueueScorePop(delta, wx, wy, wz) {
    if (!delta || delta <= 0) return;
    queuedScoreDelta += delta;
    registerComboHit();
    popFlight.enqueue(delta, wx, wy, wz, true);
  }

  function updateScoreCombo(state, dt, visualDt, camera) {
    const score = state.score || 0;
    if (score > lastScore) {
      const unqueued = score - lastScore - queuedScoreDelta;
      queuedScoreDelta = 0;
      if (unqueued > 0) {
        registerComboHit();
        popFlight.enqueue(unqueued, 0, 0, 0, false);
      }
    } else if (comboTimer > 0) {
      comboTimer = Math.max(0, comboTimer - dt);
      if (comboTimer === 0) comboCount = 0;
    }
    lastScore = score;
    popFlight.step(visualDt, camera);
    if (!elScoreCombo) return;
    const showCombo = comboCount >= 2;
    setCachedClass(domCache, elScoreCombo, 'comboHide', 'is-hidden', !showCombo);
    if (showCombo) {
      setCachedText(domCache, elScoreCombo, 'comboTxt', `\u00d7${comboCount} COMBO`);
      setCachedClass(domCache, elScoreCombo, 'comboHot', 'is-hot', comboCount >= 4);
    }
  }

  function updateSectorFade(nextKey, dt, isBossUi, isCritical) {
    if (!elSectorChip) return;
    setCachedClass(domCache, elSectorChip, 'sectHide', 'is-hidden', Boolean(isBossUi));
    setCachedClass(domCache, elSectorChip, 'sectCrit', 'is-crit', Boolean(isCritical && !isBossUi));
    if (isBossUi) return;
    if (isCritical) {
      sectorVisibleTime = 0;
      setCachedClass(domCache, elSectorChip, 'sectFade', 'is-faded', false);
      return;
    }
    if (nextKey !== sectorKey) {
      sectorKey = nextKey;
      sectorVisibleTime = 0;
    } else {
      sectorVisibleTime += dt;
    }
    setCachedClass(domCache, elSectorChip, 'sectFade', 'is-faded', sectorVisibleTime >= SECTOR_FADE_SEC);
  }

  function syncCriticalBanner(isCritical, isBossUi, sh, af) {
    if (!elCritBanner) return;
    setCachedClass(domCache, elCritBanner, 'critBanHide', 'is-hidden', !isCritical);
    setCachedClass(domCache, elCritBanner, 'critBanBoss', 'in-boss', Boolean(isBossUi));
    if (!isCritical || !elCritBannerText) return;
    setCachedText(domCache, elCritBannerText, 'critBanTxt', formatCriticalBannerText(sh, af));
  }

  function updateCriticalOverlays(state, dt, isCritical, isBossUi) {
    const sh = Math.round(state.shield ?? 100);
    const af = state.shipDamage?.perf?.integrityPct ?? 100;
    if (critCommsCooldown > 0) critCommsCooldown = Math.max(0, critCommsCooldown - dt);

    setCachedClass(domCache, elCritVignette, 'critVig', 'active', isCritical);
    if (elDamageArc) {
      setCachedClass(domCache, elDamageArc, 'dmgArc', 'active', isCritical || (state.damageFlashTimer || 0) > 0);
      setCachedClass(domCache, elDamageArc, 'dmgArcR', 'is-right', (state.shipDamage?.perf?.driftX || 0) > 0.5);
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
    const fam = pad ? getGamepadFamily() || 'xbox' : '';
    const nextKey = `${isBoss ? 1 : 0}:${isCoreExposed ? 1 : 0}:${isCritical ? 1 : 0}:${pad ? 1 : 0}:${fam}:${isAzerty ? 1 : 0}`;
    if (nextKey !== hintKey) {
      hintKey = nextKey;
      quietFlightTime = 0;
      const items = resolveFlightHints({
        isBoss,
        isCoreExposed,
        isCritical,
        isGamepad: pad,
        gamepadFamily: fam || 'xbox',
        isAzerty,
      });
      renderHintChildren(doc, elHints, items);
      setCachedClass(domCache, elHints, 'hintCrit', 'is-crit', isCritical);
    }
    setCachedClass(domCache, elHints, 'hintFade', 'is-faded', !isCritical && quietFlightTime >= HINT_FADE_SEC);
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
      const idx = used++;
      const node = chevPool[idx];
      const qx = Math.round(edge.x * 0.5) * 2;
      const qy = Math.round(edge.y * 0.5) * 2;
      const qa = (Math.round(edge.angle * 20) / 20).toFixed(2);
      const tf = `translate3d(${qx}px, ${qy}px, 0) rotate(${qa}rad)`;
      if (chevTfCache[idx] !== tf) {
        chevTfCache[idx] = tf;
        node.style.transform = tf;
      }
      if (!chevActiveCache[idx]) {
        chevActiveCache[idx] = true;
        node.classList?.add('active');
      }
    }
    for (let i = used; i < prevChevActive; i++) {
      if (chevActiveCache[i]) {
        chevActiveCache[i] = false;
        chevPool[i].classList?.remove('active');
      }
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
    visualDt = undefined,
  }) {
    const simTime = state.simTime || 0;
    if (simTime < lastSimTime - 0.5 || (state.score || 0) < lastScore) {
      resetRunTrackers(state);
    }
    const dt = Math.max(0, Math.min(0.25, simTime - lastSimTime));
    lastSimTime = simTime;
    const popDt = typeof visualDt === 'number' ? Math.max(0, Math.min(0.08, visualDt)) : dt;

    const crit =
      typeof isCritical === 'boolean'
        ? isCritical
        : isCriticalVitals(Math.round(state.shield ?? 100), state.shipDamage?.perf?.integrityPct ?? 100);

    updateScoreCombo(state, dt, popDt, camera);
    updateSectorFade(sectorTagKey, dt, isBossUi, crit);
    updateCriticalOverlays(state, dt, crit, isBossUi);
    updateHints(state, dt, isBossCombat, isCoreExposed, crit);
    updateOffscreenChevrons(state, arenas, activeBoss, camera, isBossCombat);
  }

  return {
    update,
    enqueueScorePop,
    resetRunTrackers,
    getRunMetrics: () => ({ bestCombo, damageTaken: Math.round(damageTaken) }),
  };
}
