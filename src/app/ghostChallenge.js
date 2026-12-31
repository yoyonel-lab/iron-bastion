// @ts-check
/**
 * Lazy-loaded Ghost Challenge controller (`?replay=<id>` or `?replay=...&mode=ghost`).
 * Integrates an `IBR2` replay input stream into a compact `Float32Array` track + score curve,
 * renders a translucent cyan holographic Ghost Arwing, and updates `#hud-ghost-badge` with 0 GC allocs
 * and zero mutation to live simulation state (`0 ULP` invariant).
 * @module app/ghostChallenge
 */
import * as THREE from 'three';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { LIVE_FLAG, buildChallengeUrl, dequantizeAxis } from '../core/replayFormat.js';
import {
  ARWING_CORE_NOZZLE_ORIGINS,
  DEFAULT_WORLD_SCALE,
  RENDER_ORDER,
  createArwingGhostHullGeometry,
} from '../entities/arwingGeometry.js';

const TICK_HZ = 60;
const DT = 1 / TICK_HZ;
const MAX_LATERAL_SPEED = 26.0;
const MAX_VERTICAL_SPEED = 19.5;
const BANK_TURN_BOOST = 1.32;
const BANK_TILT_ANGLE = 1.42;
const CORRIDOR_CUSHION_X = 2.8;
const CORRIDOR_CUSHION_Y = 2.6;
const VEL_ALPHA = 1 - Math.exp(-9.5 * DT);
const BANK_ALPHA = 1 - Math.exp(-10.0 * DT);
const ROLL_DURATION_SEC = 0.42;
const GHOST_START_Y = 7.5;
const GHOST_WORLD_Z = -3.5;

const GHOST_HULL_VERT = `
varying vec3 vNormalView;
varying vec3 vViewPos;
varying vec3 vLocalPos;
void main() {
  vLocalPos = position;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;
  vNormalView = normalMatrix * normal;
  gl_Position = projectionMatrix * mvPos;
}`;

const GHOST_HULL_FRAG = `
uniform float uTime;
varying vec3 vNormalView;
varying vec3 vViewPos;
varying vec3 vLocalPos;
void main() {
  float ndv = clamp(abs(dot(normalize(vNormalView), normalize(vViewPos))), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 1.85);
  float scan = 0.84 + 0.16 * sin(vLocalPos.y * 38.0 - uTime * 7.5);
  float pulse = smoothstep(0.68, 1.0, sin(vLocalPos.z * 2.4 - uTime * 5.0) * 0.5 + 0.5);
  vec3 core = vec3(0.02, 0.28, 0.56);
  vec3 rim = vec3(0.42, 0.96, 1.0) * 1.35;
  vec3 col = mix(core, rim, clamp(fresnel * 1.2 + pulse * 0.3, 0.0, 1.0)) * scan;
  float alpha = clamp((0.10 + fresnel * 0.78 + pulse * 0.14) * scan, 0.0, 0.92);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const GHOST_PLUME_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const GHOST_PLUME_FRAG = `
uniform float uTime;
varying vec2 vUv;
void main() {
  float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.65);
  float flicker = 0.88 + 0.12 * sin(uTime * 36.0 - vUv.y * 12.0);
  vec3 col = mix(vec3(0.08, 0.68, 1.0), vec3(0.65, 0.98, 1.0), fade);
  gl_FragColor = vec4(col * flicker, fade * 0.72);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function buildMergedPlumeGeometry(worldScale) {
  const cones = ARWING_CORE_NOZZLE_ORIGINS.map(([x, y, z, r, len]) => {
    const scaledLen = len * worldScale;
    return new THREE.CylinderGeometry(0.02 * worldScale, r * worldScale, scaledLen, 10, 1, true)
      .rotateX(Math.PI / 2)
      .translate(x * worldScale, y * worldScale, z * worldScale + scaledLen * 0.5);
  });
  const tv = cones.reduce((s, g) => s + g.attributes.position.count, 0);
  const ti = cones.reduce((s, g) => s + g.index.count, 0);
  const pos = new Float32Array(tv * 3);
  const uv = new Float32Array(tv * 2);
  const idx = new Uint16Array(ti);
  let [vOff, iOff] = [0, 0];
  for (const g of cones) {
    pos.set(g.attributes.position.array, vOff * 3);
    uv.set(g.attributes.uv.array, vOff * 2);
    const srcIdx = g.index.array;
    for (let k = 0; k < srcIdx.length; k++) idx[iOff + k] = srcIdx[k] + vOff;
    vOff += g.attributes.position.count;
    iOff += srcIdx.length;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.setIndex(new THREE.BufferAttribute(idx, 1));
  merged.computeBoundingSphere();
  return merged;
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function applyCushion(val, pos, minB, maxB, cushion) {
  let dist = -1;
  if (pos > maxB - cushion && val > 0) dist = maxB - pos;
  else if (pos < minB + cushion && val < 0) dist = pos - minB;
  if (dist < 0) return val;
  const t = clamp(dist / cushion, 0, 1);
  return val * t * t * (3 - 2 * t);
}

function buildScoreCurve(totalTicks, meta) {
  const n = Math.max(0, totalTicks | 0);
  const curve = new Float32Array(n);
  if (n === 0) return curve;
  const finalScore = Math.max(0, Math.round(Number(meta?.finalScore ?? meta?.score) || 0));
  /** @type {Array<{ tick: number, score: number }>} */
  const anchors = [{ tick: 0, score: 0 }];
  if (Array.isArray(meta?.sectorCheckpoints)) {
    for (const cp of meta.sectorCheckpoints) {
      const t = clamp(Math.round(Number(cp?.tick ?? cp?.totalTicks) || 0), 0, n - 1);
      const s = Math.max(0, Math.round(Number(cp?.score) || 0));
      anchors.push({ tick: t, score: s });
    }
  }
  anchors.push({ tick: n - 1, score: finalScore });
  anchors.sort((a, b) => a.tick - b.tick || a.score - b.score);
  let lastScore = 0;
  for (let i = 0; i < anchors.length; i++) {
    if (anchors[i].score < lastScore) anchors[i].score = lastScore;
    lastScore = anchors[i].score;
  }
  let seg = 0;
  for (let i = 0; i < n; i++) {
    while (seg + 1 < anchors.length && anchors[seg + 1].tick < i) seg++;
    const a = anchors[seg];
    const b = anchors[Math.min(anchors.length - 1, seg + 1)];
    const span = b.tick - a.tick;
    curve[i] = span > 0 ? a.score + ((b.score - a.score) * (i - a.tick)) / span : b.score;
  }
  return curve;
}

function readTickInputs(sxCol, syCol, flagsCol, i) {
  const sx = sxCol ? dequantizeAxis(sxCol[i]) : 0;
  const sy = syCol ? dequantizeAxis(syCol[i]) : 0;
  const flags = flagsCol ? flagsCol[i] | 0 : 0;
  const bankInput = ((flags & LIVE_FLAG.BANK_L) !== 0 ? 1 : 0) - ((flags & LIVE_FLAG.BANK_R) !== 0 ? 1 : 0);
  return { sx, sy, flags, bankInput };
}

function stepRollState(kin, flags) {
  if (kin.rollTimer <= 0 && ((flags & LIVE_FLAG.ROLL_L) !== 0 || (flags & LIVE_FLAG.ROLL_R) !== 0)) {
    kin.rollTimer = ROLL_DURATION_SEC;
    kin.rollDir = (flags & LIVE_FLAG.ROLL_R) !== 0 ? -1 : 1;
  }
  if (kin.rollTimer <= 0) return 0;
  kin.rollTimer = Math.max(0, kin.rollTimer - DT);
  return kin.rollDir * (1 - kin.rollTimer / ROLL_DURATION_SEC) * Math.PI * 2;
}

/**
 * Deterministically integrates a decoded `IBR2` replay into packed `[x, y, bank, roll]`
 * `Float32Array` samples and a piecewise-linear score curve (`0` Three.js scene duplication).
 * @param {any} decodedReplay Decoded IBR2 replay object.
 */
export function extractGhostTrack(decodedReplay) {
  const n = Math.max(0, (decodedReplay?.totalTicks ?? decodedReplay?.sx?.length ?? 0) | 0);
  const samples = new Float32Array(n * 4);
  const scoreCurve = buildScoreCurve(n, decodedReplay?.meta);
  const sxCol = decodedReplay?.sx;
  const syCol = decodedReplay?.sy;
  const flagsCol = decodedReplay?.flags;
  const bX = CORRIDOR_BOUNDS.boundX;
  const minY = CORRIDOR_BOUNDS.minY;
  const maxY = CORRIDOR_BOUNDS.maxY;
  const kin = { x: 0, y: GHOST_START_Y, vx: 0, vy: 0, bank: 0, rollTimer: 0, rollDir: 1 };

  for (let i = 0; i < n; i++) {
    const { sx, sy, flags, bankInput } = readTickInputs(sxCol, syCol, flagsCol, i);
    const baseVx = applyCushion(sx * MAX_LATERAL_SPEED, kin.x, -bX, bX, CORRIDOR_CUSHION_X);
    const desVx = bankInput !== 0 && sx * -bankInput > 0 ? baseVx * BANK_TURN_BOOST : baseVx;
    const desVy = applyCushion(sy * MAX_VERTICAL_SPEED, kin.y, minY, maxY, CORRIDOR_CUSHION_Y);
    kin.vx += (desVx - kin.vx) * VEL_ALPHA;
    kin.vy += (desVy - kin.vy) * VEL_ALPHA;
    kin.x = clamp(kin.x + kin.vx * DT, -bX, bX);
    kin.y = clamp(kin.y + kin.vy * DT, minY, maxY);

    const targetBank = bankInput !== 0 ? bankInput * BANK_TILT_ANGLE : -sx * 0.58;
    kin.bank += (targetBank - kin.bank) * BANK_ALPHA;
    const rollAngle = stepRollState(kin, flags);

    const base = i * 4;
    samples[base] = kin.x;
    samples[base + 1] = kin.y;
    samples[base + 2] = kin.bank;
    samples[base + 3] = rollAngle;
  }

  return {
    totalTicks: n,
    startLevel: Number(decodedReplay?.startLevel ?? decodedReplay?.meta?.sector_id) || 1,
    finalScore: n > 0 ? Math.round(scoreCurve[n - 1]) : 0,
    samples,
    scoreCurve,
  };
}

function buildGhostMesh(uTime) {
  const group = new THREE.Group();
  group.name = 'ghost-arwing';
  const hullGeo = createArwingGhostHullGeometry(DEFAULT_WORLD_SCALE);
  const depthPrePassMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    side: THREE.FrontSide,
  });
  const depthPrePass = new THREE.Mesh(hullGeo, depthPrePassMat);
  depthPrePass.name = 'ghost-arwing-depth';
  depthPrePass.renderOrder = RENDER_ORDER.GHOST_DEPTH;
  depthPrePass.castShadow = false;
  depthPrePass.receiveShadow = false;
  group.add(depthPrePass);

  const hullMat = new THREE.ShaderMaterial({
    vertexShader: GHOST_HULL_VERT,
    fragmentShader: GHOST_HULL_FRAG,
    uniforms: { uTime },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.FrontSide,
    blending: THREE.NormalBlending,
  });
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.name = 'ghost-arwing-hull';
  hull.renderOrder = RENDER_ORDER.GHOST_HULL;
  hull.castShadow = false;
  hull.receiveShadow = false;
  group.add(hull);

  const plumeMat = new THREE.ShaderMaterial({
    vertexShader: GHOST_PLUME_VERT,
    fragmentShader: GHOST_PLUME_FRAG,
    uniforms: { uTime },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const plumes = new THREE.Mesh(buildMergedPlumeGeometry(DEFAULT_WORLD_SCALE), plumeMat);
  plumes.name = 'ghost-arwing-plumes';
  plumes.renderOrder = RENDER_ORDER.GHOST_PLUME;
  plumes.castShadow = false;
  plumes.receiveShadow = false;
  group.add(plumes);
  return group;
}

function disposeGroup(group) {
  if (!group) return;
  const geos = new Set();
  const mats = new Set();
  group.traverse?.((obj) => {
    if (obj.geometry) geos.add(obj.geometry);
    if (Array.isArray(obj.material)) for (const m of obj.material) mats.add(m);
    else if (obj.material) mats.add(obj.material);
  });
  for (const g of geos) g.dispose?.();
  for (const m of mats) m.dispose?.();
}

const fmtDelta = (delta) => {
  const sign = delta >= 0 ? '+' : '-';
  const abs = Math.abs(Math.round(delta));
  return `${sign}${String(abs)
    .padStart(6, '0')
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`;
};

export { buildChallengeUrl };

/**
 * Creates a Ghost Challenge controller managing the translucent Ghost Arwing mesh and `#hud-ghost-badge`.
 * Strictly read-only on `state`: never mutates `state.score`, `state.rng`, or any simulation pool.
 * @param {object} [opts]
 * @param {THREE.Scene|null} [opts.scene=null] Render scene hosting the ghost mesh.
 * @param {any} [opts.state=null] Optional simulation state reference (read-only).
 * @param {Document|null} [opts.doc=globalThis.document] DOM document for `#hud-ghost-badge`.
 */
export function createGhostChallengeController({ scene = null, state = null, doc = globalThis.document } = {}) {
  /** @type {ReturnType<typeof extractGhostTrack>|null} */
  let track = null;
  /** @type {THREE.Group|null} */
  let mesh = null;
  /** @type {string|null} */
  let replayId = null;
  let active = false;
  let lastBadgeDelta = Number.NaN;
  let lastGhostScore = 0;
  let lastSimTime = Number.NaN;
  let lastPlayerScore = Number.NaN;
  let lastFloorY = Number.NaN;
  const uTime = { value: 0 };

  const getBadge = () => doc?.getElementById?.('hud-ghost-badge') || null;

  function syncBadge(delta) {
    const badge = getBadge();
    if (!badge) return;
    const rounded = Math.round(delta);
    if (rounded === lastBadgeDelta) return;
    lastBadgeDelta = rounded;
    const ahead = rounded >= 0;
    badge.textContent = `GHOST ${fmtDelta(rounded)}`;
    badge.classList?.remove?.('is-hidden');
    badge.classList?.toggle?.('is-ahead', ahead);
    badge.classList?.toggle?.('is-behind', !ahead);
  }

  function stop() {
    if (mesh) {
      scene?.remove?.(mesh);
      disposeGroup(mesh);
      mesh = null;
    }
    const badge = getBadge();
    if (badge) {
      badge.textContent = '';
      badge.classList?.add?.('is-hidden');
      badge.classList?.remove?.('is-ahead', 'is-behind');
    }
    track = null;
    replayId = null;
    active = false;
    lastBadgeDelta = Number.NaN;
    lastGhostScore = 0;
    lastSimTime = Number.NaN;
    lastPlayerScore = Number.NaN;
    lastFloorY = Number.NaN;
    uTime.value = 0;
  }

  function start(decodedReplay, opts = {}) {
    stop();
    track = extractGhostTrack(decodedReplay);
    replayId = typeof opts.replayId === 'string' && opts.replayId ? opts.replayId : 'last';
    active = track.totalTicks > 0;
    if (active) {
      mesh = buildGhostMesh(uTime);
      scene?.add?.(mesh);
      syncBadge(Number(state?.score) || 0);
    }
    return {
      active,
      totalTicks: track.totalTicks,
      startLevel: track.startLevel,
      finalScore: track.finalScore,
      replayId,
    };
  }

  function update(simTime, playerScore = state?.score || 0, floorY = 0) {
    if (!active || !track || track.totalTicks === 0) return;
    const tSec = Number(simTime) || 0;
    const pScore = Number(playerScore) || 0;
    const fY = Number(floorY) || 0;
    if (tSec === lastSimTime && pScore === lastPlayerScore && fY === lastFloorY) return;
    lastSimTime = tSec;
    lastPlayerScore = pScore;
    lastFloorY = fY;
    const n = track.totalTicks;
    const fTick = clamp(tSec * TICK_HZ, 0, n - 1);
    const i0 = Math.floor(fTick);
    const i1 = i0 + 1 < n ? i0 + 1 : i0;
    const t = fTick - i0;
    const s = track.samples;
    const b0 = i0 * 4;
    const b1 = i1 * 4;
    const gx = s[b0] + (s[b1] - s[b0]) * t;
    const gy = s[b0 + 1] + (s[b1 + 1] - s[b0 + 1]) * t;
    const gBank = s[b0 + 2] + (s[b1 + 2] - s[b0 + 2]) * t;
    const gRoll = s[b0 + 3] + (s[b1 + 3] - s[b0 + 3]) * t;
    const gScore = track.scoreCurve[i0] + (track.scoreCurve[i1] - track.scoreCurve[i0]) * t;
    lastGhostScore = gScore;
    uTime.value = tSec;
    if (mesh) {
      mesh.position.set(gx, gy + fY, GHOST_WORLD_Z);
      mesh.rotation.set(0, 0, gBank + gRoll);
    }
    syncBadge(pScore - gScore);
  }

  function getSummary(playerScore = state?.score || 0) {
    const pScore = Math.round(Number(playerScore) || 0);
    const gScore = track ? track.finalScore : 0;
    return {
      active,
      ghostScore: gScore,
      lastGhostScore: Math.round(lastGhostScore),
      playerScore: pScore,
      delta: pScore - gScore,
      beaten: pScore >= gScore,
      replayId,
    };
  }

  return {
    start,
    update,
    stop,
    getSummary,
    isActive: () => active,
    getMesh: () => mesh,
    getTrack: () => track,
    getShaderTime: () => uTime.value,
  };
}
