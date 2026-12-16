/**
 * Hero Focus Target Selection Scoring Probe (A/B: Legacy +32m Focal vs Screen-Footprint x Frustum).
 * Simulates a deterministic 355m corridor fly-through across S1, S2, and S3 and scores:
 *   1. screenCoveragePct (↑): % of oracle 1-slot on-screen hero solid-angle budget captured
 *   2. closeUpLockPct    (↑): % of foreground frames (R/dist >= 0.25) locking the largest visible hero
 *   3. weightedTexelCm   (↓): screen-footprint-weighted shadow resolution (5.9cm focused vs 15.6cm corridor)
 *   4. switchesPerCycle  (↓): hero re-bakes per 355m cycle
 *   5. meanSwitchSize    (↓): mean apparent size (R/dist) at switch instant (smaller = less visible pop)
 */
import * as THREE from 'three';
import { createDomMock } from '../tests/helpers/mocks.mjs';
import { buildTextures } from '../src/graphics/textures.js';
import { createMaterialLibrary } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import {
  CORRIDOR_SHADOW_MAX_Z,
  CORRIDOR_SHADOW_MIN_Z,
  HERO_FOCUS_KINDS,
  scoreHeroFocusCandidate,
} from '../src/graphics/staticShadows.js';

const SPAN_Z = CORRIDOR_SHADOW_MAX_Z - CORRIDOR_SHADOW_MIN_Z;
const CAM = { camX: 0, camY: 12, camZ: 4, fx: 0, fy: 0, fz: -1, tanHalfH: Math.tan(Math.PI / 6) * (16 / 9) };
const PROJ_CAM = new THREE.PerspectiveCamera(60, 16 / 9, 1, 400);
PROJ_CAM.position.set(CAM.camX, CAM.camY, CAM.camZ);
PROJ_CAM.lookAt(CAM.camX, CAM.camY, CAM.camZ - 10);
PROJ_CAM.updateMatrixWorld(true);
PROJ_CAM.updateProjectionMatrix();
const _projCorner = new THREE.Vector3();
const [TEXEL_CORRIDOR_CM, HERO_MAP_SIZE] = [15.6, 512];
const MULTI_HERO_NDC_MIN = 0.04;
const heroTexelCm = (radius) => {
  const spanM = Math.max(12, Math.ceil((2 * radius + 2.4) / 2) * 2);
  return Math.min(TEXEL_CORRIDOR_CM, (spanM / HERO_MAP_SIZE) * 100);
};

function computeProjectedViewportArea(minX, minY, minZ, maxX, maxY, maxZ) {
  let [x0, y0, x1, y1, inFront] = [1, 1, -1, -1, 0];
  for (let i = 0; i < 8; i++) {
    _projCorner.set(i & 1 ? maxX : minX, i & 2 ? maxY : minY, i & 4 ? maxZ : minZ);
    if (_projCorner.z < CAM.camZ - 1) inFront++;
    _projCorner.project(PROJ_CAM);
    if (_projCorner.z > 1) continue;
    [x0, x1] = [Math.min(x0, _projCorner.x), Math.max(x1, _projCorner.x)];
    [y0, y1] = [Math.min(y0, _projCorner.y), Math.max(y1, _projCorner.y)];
  }
  if (!inFront) return 0;
  const [cx0, cx1] = [Math.max(-1, x0), Math.min(1, x1)];
  const [cy0, cy1] = [Math.max(-1, y0), Math.min(1, y1)];
  return cx1 > cx0 && cy1 > cy0 ? ((cx1 - cx0) * (cy1 - cy0)) / 4 : 0;
}

function extractHeroes(sceneryList) {
  const box = new THREE.Box3();
  const sphere = new THREE.Sphere();
  const heroes = [];
  for (const slot of sceneryList) {
    if (!HERO_FOCUS_KINDS.has(slot?.kind) || !slot.mesh) continue;
    slot.mesh.updateMatrixWorld(true);
    box.setFromObject(slot.mesh);
    box.getBoundingSphere(sphere);
    const radius = Math.max(4, Number.isFinite(sphere.radius) ? sphere.radius : 10);
    const z0 = slot.currPos?.z ?? slot.mesh.position.z;
    heroes.push({
      slot,
      kind: slot.kind,
      x: slot.currPos?.x ?? slot.mesh.position.x,
      y: slot.currPos?.y ?? slot.mesh.position.y,
      z0,
      minX: box.min.x,
      maxX: box.max.x,
      minY: box.min.y,
      maxY: box.max.y,
      relMinZ: box.min.z - z0,
      relMaxZ: box.max.z - z0,
      radius,
    });
  }
  return heroes;
}

function wrapZ(z) {
  let out = z;
  while (out > CORRIDOR_SHADOW_MAX_Z) out -= SPAN_Z;
  while (out < CORRIDOR_SHADOW_MIN_Z) out += SPAN_Z;
  return out;
}

function pickLegacy(cands, prevSlot) {
  let [best, bestScore] = [null, Infinity];
  for (const c of cands) {
    if (c.z < CORRIDOR_SHADOW_MIN_Z + 5 || c.z > CORRIDOR_SHADOW_MAX_Z - 2) continue;
    const d = Math.hypot(c.x - 0, c.z - -28);
    if (d >= 175) continue;
    const sc = c.slot === prevSlot ? Math.max(0, d - 14) : d;
    if (sc < bestScore) [best, bestScore] = [c, sc];
  }
  return best;
}

function pickFootprint(cands, prevSlot) {
  let [best, bestScore] = [null, 0];
  for (const c of cands) {
    if (c.z < CORRIDOR_SHADOW_MIN_Z + 5 || c.z > CORRIDOR_SHADOW_MAX_Z - 2) continue;
    const sc = scoreHeroFocusCandidate({
      sx: c.x,
      sy: c.y,
      sz: c.z,
      radius: c.radius,
      ...CAM,
      isPrev: c.slot === prevSlot,
    });
    if (sc && sc.score > bestScore) [best, bestScore] = [c, sc.score];
  }
  return best;
}

function buildFrameCandidates(heroes, step) {
  let [oracle, totalVisW] = [null, 0];
  const cands = heroes.map((h) => {
    const z = wrapZ(h.z0 + step);
    const vis = scoreHeroFocusCandidate({ sx: h.x, sy: h.y, sz: z, radius: h.radius, ...CAM, isPrev: false });
    // Independent oracle: true PerspectiveCamera NDC viewport area of the hero's world AABB
    const solidAngleW = computeProjectedViewportArea(h.minX, h.minY, z + h.relMinZ, h.maxX, h.maxY, z + h.relMaxZ);
    const item = { ...h, z, vis, solidAngleW };
    totalVisW += solidAngleW;
    if (solidAngleW > (oracle?.solidAngleW || 0)) oracle = item;
    return item;
  });
  return { cands, oracle, totalVisW };
}

function accumulateFrameTexel(cands, chosenSlot) {
  let sum = 0;
  for (const c of cands) {
    if (c.solidAngleW > 0)
      sum += c.solidAngleW * (chosenSlot === c.slot ? heroTexelCm(c.radius) : TEXEL_CORRIDOR_CM);
  }
  return sum;
}

function accumulateFrameMetrics(st, oracle, chosen, cands) {
  let visHeroes = 0;
  for (const c of cands) {
    if (c.solidAngleW >= MULTI_HERO_NDC_MIN) visHeroes++;
  }
  if (visHeroes >= 2) st.multiHeroFrames++;
  if (chosen && st.prevSlot && chosen.slot !== st.prevSlot) {
    st.switches++;
    st.switchSizeSum += chosen.vis?.footprint || 0;
  }
  st.prevSlot = chosen?.slot || null;
  if (oracle?.solidAngleW > 0) {
    st.oracleW += oracle.solidAngleW;
    st.capturedW += chosen?.solidAngleW || 0;
    if ((oracle.vis?.footprint || 0) >= 0.25) {
      st.closeFrames++;
      if (chosen?.slot === oracle.slot) st.closeHits++;
    }
  }
  st.weightedTexSum += accumulateFrameTexel(cands, chosen?.slot);
}

function evaluateSelector(heroes, picker) {
  const frames = Math.round(SPAN_Z);
  const st = {
    prevSlot: null,
    switches: 0,
    switchSizeSum: 0,
    oracleW: 0,
    capturedW: 0,
    totalVisW: 0,
    weightedTexSum: 0,
    closeFrames: 0,
    closeHits: 0,
    multiHeroFrames: 0,
  };
  for (let step = 0; step < frames; step++) {
    const { cands, oracle, totalVisW } = buildFrameCandidates(heroes, step);
    st.totalVisW += totalVisW;
    accumulateFrameMetrics(st, oracle, picker(cands, st.prevSlot), cands);
  }
  return {
    screenCoveragePct: st.oracleW > 0 ? +(100 * (st.capturedW / st.oracleW)).toFixed(1) : 100,
    closeUpLockPct: st.closeFrames > 0 ? +(100 * (st.closeHits / st.closeFrames)).toFixed(1) : 100,
    weightedTexelCm: st.totalVisW > 0 ? +(st.weightedTexSum / st.totalVisW).toFixed(2) : TEXEL_CORRIDOR_CM,
    switchesPerCycle: st.switches,
    meanSwitchSize: st.switches > 0 ? +(st.switchSizeSum / st.switches).toFixed(3) : 0,
    multiHeroFramesPct: +((100 * st.multiHeroFrames) / frames).toFixed(1),
  };
}

const dom = createDomMock();
const textures = buildTextures();
const mats = createMaterialLibrary(textures, { value: 0 });
const group = new THREE.Group();
const sectors = [
  { id: 'S1', list: spawnCorridorScenery(group, mats) },
  { id: 'S2', list: spawnCanyonScenery(group, mats) },
  { id: 'S3', list: spawnJungleScenery(group, mats) },
];

const report = sectors.map(({ id, list }) => {
  const heroes = extractHeroes(list);
  return {
    sector: id,
    heroCount: heroes.length,
    legacy: evaluateSelector(heroes, pickLegacy),
    footprint: evaluateSelector(heroes, pickFootprint),
  };
});
console.log(JSON.stringify({ ok: true, spanM: SPAN_Z, sectors: report }, null, 2));
dom.restore?.();
