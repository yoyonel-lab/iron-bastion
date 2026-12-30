// @ts-check
import * as THREE from 'three';
import { COMBO_MAX_MULT } from '../core/scoringSpec.js';
import { isAzertyLocale, detectAzertyLayout } from '../core/keyboardLayout.js';
import { resolveFlightHints, isCriticalVitals, formatCriticalBannerText } from './statusStrings.js';
import { setCachedText, setCachedClass } from './domFast.js';
import { createScorePopFlight } from './scorePopFlight.js';

const _projPos = new THREE.Vector3();
const _tmpWorld = new THREE.Vector3();
const SECTOR_FADE_SEC = 6.0;
const HINT_FADE_SEC = 20.0;
const CRIT_COMMS_COOLDOWN_SEC = 12.0;
const EDGE_MARGIN_PX = 24;
const SHIELD_CRITICAL_PCT = 30;

/**
 * @typedef {object} HudOverlaysController
 * @property {(opts: { state: any, arenas: any, activeBoss: any, camera: THREE.Camera|null|undefined, sectorTagKey: string, isBossUi: boolean, isBossCombat: boolean, isCoreExposed: boolean, isCritical?: boolean, visualDt?: number }) => void} update Steps combo, sector chip fade, critical alerts, flight hints, and off-screen chevrons.
 * @property {(delta: number, wx: number, wy: number, wz: number) => void} enqueueScorePop Spawns a world-projected score popup (purely visual; zero score/combo mutation).
 * @property {(state: any) => void} resetRunTrackers Resets run trackers, critical overlays, and popup pool.
 * @property {() => { bestCombo: number, damageTaken: number }} getRunMetrics Returns last observed peak combo and rounded cumulative shield damage.
 */

function renderHintChildren(doc, container, items) {
  if (!container) return;
  if (typeof doc?.createElement !== 'function' || typeof container.replaceChildren !== 'function') {
    container.textContent = items.map((it) => `${it.keys.join(' ')} ${it.label}`).join(' · ');
    return;
  }
  container.replaceChildren(
    ...items.map((it) => {
      const span = doc.createElement('span');
      for (let i = 0; i < it.keys.length; i++) {
        const kbd = doc.createElement('kbd');
        kbd.textContent = it.keys[i];
        span.appendChild?.(kbd);
      }
      if (typeof doc.createTextNode === 'function') span.appendChild?.(doc.createTextNode(` ${it.label}`));
      else span.textContent = `${it.keys.join(' ')} ${it.label}`;
      return span;
    })
  );
}

function projectToEdge(worldPos, camera, w, h) {
  _projPos.copy(worldPos).project(camera);
  const behind = _projPos.z > 1;
  let nx = behind ? -_projPos.x : _projPos.x;
  let ny = behind ? -_projPos.y : _projPos.y;
  if (!behind && Math.abs(nx) <= 0.92 && Math.abs(ny) <= 0.92) return null;
  const mag = Math.hypot(nx, ny) || 1;
  const dx = nx / mag;
  const dy = -ny / mag;
  const scale = Math.min(
    Math.max(40, w * 0.5 - EDGE_MARGIN_PX) / Math.max(0.001, Math.abs(dx)),
    Math.max(40, h * 0.5 - EDGE_MARGIN_PX) / Math.max(0.001, Math.abs(dy))
  );
  return { x: Math.round(w * 0.5 + dx * scale), y: Math.round(h * 0.5 + dy * scale), angle: Math.atan2(dy, dx) };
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

/**
 * Manages transient, zero-layout-thrash HUD overlays (D3):
 * score delta popups, combo multiplier, sector chip auto-fade, contextual hints & off-screen chevrons.
 * @param {object} [opts] Controller dependencies.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Window} [opts.win=globalThis.window] Window host.
 * @param {Navigator} [opts.nav=globalThis.navigator] Navigator for AZERTY layout detection.
 * @param {() => boolean} [opts.isGamepadActive] Returns whether a gamepad is currently active.
 * @param {() => string} [opts.getGamepadFamily] Returns active gamepad glyph family (`'xbox'` | `'playstation'`).
 * @param {((kind: 'shield'|'airframe') => void)|null} [opts.onCriticalAlert=null] Optional throttled alert callback on critical entry.
 * @param {((isCritical: boolean) => void)|null} [opts.onCriticalChange=null] Optional callback when critical state flips.
 * @returns {HudOverlaysController}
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
  const $ = (id) => doc?.getElementById(id);
  const elSectorChip = $('hud-sector-chip'),
    elNoHitBadge = $('hud-nohit-badge'),
    elScoreCombo = $('score-combo'),
    elScoreVal = $('score-val'),
    elScoreBox = /** @type {HTMLElement|null} */ (doc?.querySelector?.('.score-box') || null);
  const elPopLayer = $('score-pop-layer'),
    elOffscreenLayer = $('offscreen-layer'),
    elHints = $('hud-hints');
  const elCritVignette = $('crit-vignette'),
    elDamageArc = $('damage-arc'),
    elCritBanner = $('crit-banner'),
    elCritBannerText = $('crit-banner-text');

  const popPool = /** @type {HTMLElement[]} */ (elPopLayer?.children ? [...elPopLayer.children] : []);
  const chevPool = /** @type {HTMLElement[]} */ (elOffscreenLayer?.children ? [...elOffscreenLayer.children] : []);
  const domCache = Object.create(null);
  const popFlight = createScorePopFlight({ popPool, elScoreVal, elScoreBox, win });
  const chevTfCache = new Array(chevPool.length).fill('');
  const chevActiveCache = new Array(chevPool.length).fill(false);
  const setCls = (el, k, c, on) => setCachedClass(domCache, el, k, c, on);

  let isAzerty = isAzertyLocale(nav);
  detectAzertyLayout(nav, (isAz) => {
    isAzerty = isAz;
  });

  let lastScore = 0,
    lastSimTime = 0,
    lastShield = 100,
    lastBestCombo = 1,
    lastDamageTaken = 0;
  let sectorKey = '',
    sectorVisibleTime = 0,
    hintKey = '';
  let quietFlightTime = 0,
    prevChevActive = 0,
    wasCritical = false,
    critCommsCooldown = 0;

  function resetRunTrackers(state) {
    lastScore = state.score || 0;
    lastSimTime = state.simTime || 0;
    lastShield = state.shield ?? 100;
    lastBestCombo = Math.max(1, state.bestCombo || 1);
    lastDamageTaken = Math.max(0, Math.round(state.runStats?.damageTaken ?? state.sectorDamageTaken ?? 0));
    sectorVisibleTime = quietFlightTime = 0;
    wasCritical = false;
    critCommsCooldown = 0;
    setCls(elScoreCombo, 'comboHide', 'is-hidden', true);
    setCls(elNoHitBadge, 'noHitHide', 'is-hidden', true);
    setCls(elCritVignette, 'critVig', 'active', false);
    setCls(elDamageArc, 'dmgArc', 'active', false);
    setCls(elCritBanner, 'critBanHide', 'is-hidden', true);
    setCls(elSectorChip, 'sectCrit', 'is-crit', false);
    popFlight.reset();
  }

  function enqueueScorePop(delta, wx, wy, wz) {
    if (!delta || delta <= 0) return;
    popFlight.enqueue(delta, wx, wy, wz, true);
  }

  function updateScoreCombo(state, visualDt, camera) {
    lastScore = state.score || 0;
    lastBestCombo = Math.max(1, state.bestCombo || 1);
    lastDamageTaken = Math.max(0, Math.round(state.runStats?.damageTaken ?? state.sectorDamageTaken ?? 0));
    popFlight.step(visualDt, camera);
    if (elScoreCombo) {
      const mult = Math.max(1, state.comboMult || 1);
      const showCombo = mult >= 2;
      setCls(elScoreCombo, 'comboHide', 'is-hidden', !showCombo);
      if (showCombo) {
        setCachedText(domCache, elScoreCombo, 'comboTxt', `\u00d7${mult} COMBO`);
        setCls(elScoreCombo, 'comboHot', 'is-hot', mult >= COMBO_MAX_MULT);
      }
    }
    if (elNoHitBadge) {
      const fsmCur = state.fsm?.current;
      const inCombatPhase =
        !fsmCur ||
        fsmCur === 'CORRIDOR_PLAY' ||
        fsmCur === 'BOSS_APPROACH' ||
        fsmCur === 'BOSS_REVEAL' ||
        fsmCur === 'BOSS_COMBAT';
      const showNoHit = Boolean(
        state.started &&
        !state.ended &&
        !state.attractMode &&
        inCombatPhase &&
        (state.sectorDamageTaken || 0) === 0
      );
      setCls(elNoHitBadge, 'noHitHide', 'is-hidden', !showNoHit);
    }
  }

  function updateSectorFade(nextKey, dt, isBossUi, isCritical) {
    if (!elSectorChip) return;
    setCls(elSectorChip, 'sectHide', 'is-hidden', Boolean(isBossUi));
    setCls(elSectorChip, 'sectCrit', 'is-crit', Boolean(isCritical && !isBossUi));
    if (isBossUi) return;
    if (isCritical) {
      sectorVisibleTime = 0;
      setCls(elSectorChip, 'sectFade', 'is-faded', false);
      return;
    }
    if (nextKey !== sectorKey) {
      sectorKey = nextKey;
      sectorVisibleTime = 0;
    } else sectorVisibleTime += dt;
    setCls(elSectorChip, 'sectFade', 'is-faded', sectorVisibleTime >= SECTOR_FADE_SEC);
  }

  function updateCriticalOverlays(state, dt, isCritical, isBossUi) {
    const sh = Math.round(state.shield ?? 100);
    const af = state.shipDamage?.perf?.integrityPct ?? 100;
    if (critCommsCooldown > 0) critCommsCooldown = Math.max(0, critCommsCooldown - dt);
    setCls(elCritVignette, 'critVig', 'active', isCritical);
    if (elDamageArc) {
      setCls(elDamageArc, 'dmgArc', 'active', isCritical || (state.damageFlashTimer || 0) > 0);
      setCls(elDamageArc, 'dmgArcR', 'is-right', (state.shipDamage?.perf?.driftX || 0) > 0.5);
    }
    if (elCritBanner) {
      setCls(elCritBanner, 'critBanHide', 'is-hidden', !isCritical);
      setCls(elCritBanner, 'critBanBoss', 'in-boss', Boolean(isBossUi));
      if (isCritical && elCritBannerText)
        setCachedText(domCache, elCritBannerText, 'critBanTxt', formatCriticalBannerText(sh, af));
    }
    if (isCritical !== wasCritical) {
      onCriticalChange?.(isCritical);
      if (isCritical && critCommsCooldown === 0) {
        critCommsCooldown = CRIT_COMMS_COOLDOWN_SEC;
        onCriticalAlert?.(sh <= SHIELD_CRITICAL_PCT ? 'shield' : 'airframe');
      }
    }
    wasCritical = isCritical;
  }

  function updateHints(state, dt, isBoss, isCoreExposed, isCritical) {
    const sh = state.shield ?? 100;
    if (!elHints) {
      lastShield = sh;
      return;
    }
    quietFlightTime = sh < lastShield - 1 || isCritical ? 0 : quietFlightTime + dt;
    lastShield = sh;
    const pad = Boolean(isGamepadActive());
    const fam = pad ? getGamepadFamily() || 'xbox' : '';
    const nextKey = `${isBoss ? 1 : 0}:${isCoreExposed ? 1 : 0}:${isCritical ? 1 : 0}:${pad ? 1 : 0}:${fam}:${isAzerty ? 1 : 0}`;
    if (nextKey !== hintKey) {
      hintKey = nextKey;
      quietFlightTime = 0;
      renderHintChildren(
        doc,
        elHints,
        resolveFlightHints({
          isBoss,
          isCoreExposed,
          isCritical,
          isGamepad: pad,
          gamepadFamily: fam || 'xbox',
          isAzerty,
        })
      );
      setCls(elHints, 'hintCrit', 'is-crit', isCritical);
    }
    setCls(elHints, 'hintFade', 'is-faded', !isCritical && quietFlightTime >= HINT_FADE_SEC);
  }

  function updateOffscreenChevrons(arenas, activeBoss, camera, isBossCombat) {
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
      const tf = `translate3d(${Math.round(edge.x * 0.5) * 2}px, ${Math.round(edge.y * 0.5) * 2}px, 0) rotate(${(Math.round(edge.angle * 20) / 20).toFixed(2)}rad)`;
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
    if (simTime < lastSimTime - 0.5 || (state.score || 0) < lastScore) resetRunTrackers(state);
    const dt = Math.max(0, Math.min(0.25, simTime - lastSimTime));
    lastSimTime = simTime;
    const popDt = typeof visualDt === 'number' ? Math.max(0, Math.min(0.08, visualDt)) : dt;
    const crit =
      typeof isCritical === 'boolean'
        ? isCritical
        : isCriticalVitals(Math.round(state.shield ?? 100), state.shipDamage?.perf?.integrityPct ?? 100);
    updateScoreCombo(state, popDt, camera);
    updateSectorFade(sectorTagKey, dt, isBossUi, crit);
    updateCriticalOverlays(state, dt, crit, isBossUi);
    updateHints(state, dt, isBossCombat, isCoreExposed, crit);
    updateOffscreenChevrons(arenas, activeBoss, camera, isBossCombat);
  }

  return {
    update,
    enqueueScorePop,
    resetRunTrackers,
    getRunMetrics: () => ({ bestCombo: lastBestCombo, damageTaken: lastDamageTaken }),
  };
}
