// @ts-check
/**
 * ST4D (Space-Time 4D, F4) debug visualizer: renders compound ship OBBs, enemy/boss/obstacle hitboxes,
 * temporal enemy & boss trajectory tubes with Bishop-frame cross-sections, boss beams, and water splash footprints.
 *
 * @module graphics/st4dDebugOverlay
 */

import * as THREE from 'three';
import { BOSS_BEAM_SPEC } from '../core/worldSpecs.js';
import {
  COMBAT_HITBOX,
  createOOBBox,
  createShipCompoundObb,
  forEachObstacleHitbox,
  obbIntersectsObb,
  obbIntersectsYawBox,
  updateShipCompoundFromQuats,
} from '../physics/geometry.js';
import { SHIP_HITBOX_PARTS, forEachBossHitbox } from '../physics/entityHitboxes.js';
import { HIT_ZONE_SPEC, forEachEnemyHitbox } from '../physics/enemyHitboxes.js';
import { getObstacleClassSpec, isObstacleReachable } from '../physics/sceneryHitboxSpecs.js';
import { FIXED_DT, clamp } from '../core/math.js';
import { createWaterFootprintDebug } from './waterFootprintDebug.js';
import { renderV2RailDebugOverlay } from './v2RailDebugViz.js';

const GHOST_BOX_OPACITY = 0.22;
const DEFAULT_LINE_OPACITY = 0.9;
const BOSS_TRAIL_MIN_STEP_M = 0.35;

const KIND_HEX = {
  xfoil: 0xf59e0b,
  skimmer: 0x38bdf8,
  frigate: 0xf43f5e,
  crawler: 0x22d3ee,
  gunship: 0xf97316,
  interceptor: 0xe879f9,
  wasp: 0x4ade80,
  piranha: 0x22d3ee,
  cayman: 0xfacc15,
  boss: 0xff4d6d,
  obstacle: 0xfb923c,
  player: 0x22f3a8,
  playerHit: 0xff2e4c,
};
const [MAX_OBS_BOXES, MAX_LINE_VERTS, TUBE_RAD_SEGS, MAX_TUBE_RINGS, MAX_TIPS, BOSS_TRAIL_CAP, MAX_PREDICT_TICKS] =
  [512, 24000, 8, 8191, 192, 72, 600];
const MAX_TUBE_VERTS = MAX_TUBE_RINGS * TUBE_RAD_SEGS;
const RING_COS = /* @__PURE__ */ Float32Array.from({ length: TUBE_RAD_SEGS }, (_, i) =>
  Math.cos((i / TUBE_RAD_SEGS) * Math.PI * 2)
);
const RING_SIN = /* @__PURE__ */ Float32Array.from({ length: TUBE_RAD_SEGS }, (_, i) =>
  Math.sin((i / TUBE_RAD_SEGS) * Math.PI * 2)
);

/**
 * Computes temporal trajectory tube opacity `[0.10..0.88]` from time offset `dt` (`s`; `< 0` = past trail, `>= 0` = future path).
 *
 * @param {number} dt - Time offset relative to current entity age in seconds (`s`).
 * @returns {number} Normalized tube alpha.
 */
export const computeTemporalTubeAlpha = (dt) =>
  dt < 0 ? 0.88 - 0.78 * clamp(-dt / 0.18, 0, 1) : 0.88 - 0.74 * clamp(dt / 2.8, 0, 1);

const _m4 = /* @__PURE__ */ new THREE.Matrix4();
const _qSeg = /* @__PURE__ */ new THREE.Quaternion();
const [_up, _refX] = [/* @__PURE__ */ new THREE.Vector3(0, 1, 0), /* @__PURE__ */ new THREE.Vector3(1, 0, 0)];
const [_vBoss, _vMid, _vDir, _vScale, _tCurr, _tPrev, _tNext, _nVec, _bVec, _predPos] = Array.from(
  { length: 10 },
  () => /* @__PURE__ */ new THREE.Vector3()
);
const [_cA, _cB, _cWhite] = [
  /* @__PURE__ */ new THREE.Color(),
  /* @__PURE__ */ new THREE.Color(),
  /* @__PURE__ */ new THREE.Color(0xffffff),
];
const _predSim = {
  kind: 'xfoil',
  pattern: 'weave',
  currPos: _predPos,
  baseX: 0,
  baseY: 0,
  floorY: 0,
  age: 0,
  patternOffset: 0,
  animPitch: 0,
  isDiving: false,
  spiderLift: 0,
  caimanJaw: 0,
};
const _obbCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
/** @type {{ center: THREE.Vector3, quat: THREE.Quaternion, axes: THREE.Vector3[], half: number[] }} */
const _yawBoxObb = /** @type {any} */ (createOOBBox)(1, 1, 1);
const OBB_EDGES = [0, 1, 1, 3, 3, 2, 2, 0, 4, 5, 5, 7, 7, 6, 6, 4, 0, 4, 1, 5, 2, 6, 3, 7];

function putLineVert(verts, cols, p, c) {
  const o = verts.count++ * 3;
  verts.arr[o] = p.x;
  verts.arr[o + 1] = p.y;
  verts.arr[o + 2] = p.z;
  cols.arr[o] = c.r;
  cols.arr[o + 1] = c.g;
  cols.arr[o + 2] = c.b;
}

function emitCornerEdges(verts, cols, color) {
  for (let i = 0; i < OBB_EDGES.length && verts.count + 2 <= MAX_LINE_VERTS; i += 2) {
    putLineVert(verts, cols, _obbCorners[OBB_EDGES[i]], color);
    putLineVert(verts, cols, _obbCorners[OBB_EDGES[i + 1]], color);
  }
}

function pushBoxWireEdges(verts, cols, cx, cy, cz, sx, sy, sz, color) {
  const [hx, hy, hz] = [sx * 0.5, sy * 0.5, sz * 0.5];
  for (let i = 0; i < 8; i++)
    _obbCorners[i].set(cx + (i & 4 ? hx : -hx), cy + (i & 2 ? hy : -hy), cz + (i & 1 ? hz : -hz));
  emitCornerEdges(verts, cols, color);
}

function pushObbWireEdges(verts, cols, obb, color) {
  const [u0, u1, u2] = obb.axes;
  const [hx, hy, hz] = obb.half;
  for (let i = 0; i < 8; i++) {
    _obbCorners[i]
      .copy(obb.center)
      .addScaledVector(u0, i & 4 ? hx : -hx)
      .addScaledVector(u1, i & 2 ? hy : -hy)
      .addScaledVector(u2, i & 1 ? hz : -hz);
  }
  emitCornerEdges(verts, cols, color);
}

function addBoxInstance(inst, boxCount, verts, cols, cx, cy, cz, sx, sy, sz, color, rotY = 0) {
  const hasYaw = Boolean(rotY && Math.abs(rotY) > 1e-4);
  if (boxCount.n < MAX_OBS_BOXES) {
    if (hasYaw) _m4.compose(_vMid.set(cx, cy, cz), _qSeg.setFromAxisAngle(_up, rotY), _vScale.set(sx, sy, sz));
    else _m4.makeScale(sx, sy, sz).setPosition(cx, cy, cz);
    inst.setMatrixAt(boxCount.n, _m4);
    inst.setColorAt(boxCount.n++, color);
  }
  if (!hasYaw) return pushBoxWireEdges(verts, cols, cx, cy, cz, sx, sy, sz, color);
  const [c, s] = [Math.cos(rotY), Math.sin(rotY)];
  _yawBoxObb.center.set(cx, cy, cz);
  _yawBoxObb.axes[0].set(c, 0, -s);
  _yawBoxObb.axes[1].set(0, 1, 0);
  _yawBoxObb.axes[2].set(s, 0, c);
  _yawBoxObb.half[0] = sx * 0.5;
  _yawBoxObb.half[1] = sy * 0.5;
  _yawBoxObb.half[2] = sz * 0.5;
  pushObbWireEdges(verts, cols, _yawBoxObb, color);
}

function addObbInstance(inst, boxCount, verts, cols, obb, color) {
  if (boxCount.n < MAX_OBS_BOXES) {
    _m4.compose(obb.center, obb.quat, _vScale.set(obb.half[0] * 2, obb.half[1] * 2, obb.half[2] * 2));
    inst.setMatrixAt(boxCount.n, _m4);
    inst.setColorAt(boxCount.n++, color);
  }
  pushObbWireEdges(verts, cols, obb, color);
}

function computeStaticEnemyPoints(e, stepEnemyMotion) {
  const pts = [[e.currPos.x, e.currPos.y, e.currPos.z]];
  if (!stepEnemyMotion || e.fleeing) return pts;
  _predPos.copy(e.currPos);
  Object.assign(_predSim, {
    kind: e.kind,
    pattern: e.pattern,
    baseX: e.baseX,
    baseY: e.baseY,
    floorY: e.floorY || 0,
    age: e.age,
    patternOffset: e.patternOffset,
    animPitch: e.animPitch || 0,
    isDiving: Boolean(e.isDiving),
    spiderLift: e.spiderLift || 0,
    caimanJaw: e.caimanJaw || 0,
  });
  for (let s = 1; s <= MAX_PREDICT_TICKS; s++) {
    _predSim.age += FIXED_DT;
    stepEnemyMotion(_predSim, FIXED_DT);
    pts.push([_predPos.x, _predPos.y, _predPos.z]);
    if (_predPos.z > 14) break;
  }
  return pts;
}

const subPt = (out, a, b) => out.set(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function computePointTangent(pts, k, out) {
  if (k === 0) subPt(out, pts[1], pts[0]);
  else if (k === pts.length - 1) subPt(out, pts[k], pts[k - 1]);
  else {
    subPt(_tPrev, pts[k], pts[k - 1]);
    subPt(_tNext, pts[k + 1], pts[k]);
    if (_tPrev.lengthSq() > 1e-10) _tPrev.normalize();
    if (_tNext.lengthSq() > 1e-10) _tNext.normalize();
    out.addVectors(_tPrev, _tNext);
    if (out.lengthSq() < 1e-6) out.copy(_tPrev);
  }
  const lenSq = out.lengthSq();
  if (lenSq < 1e-10) return false;
  out.multiplyScalar(1 / Math.sqrt(lenSq));
  return true;
}

function stepBishopFrame(tVec, nVec, bVec, isFirst) {
  const ref = Math.abs(tVec.y) < 0.9 ? _up : _refX;
  if (isFirst) nVec.crossVectors(ref, tVec).normalize();
  else {
    nVec.addScaledVector(tVec, -nVec.dot(tVec));
    if (nVec.lengthSq() < 1e-4) nVec.crossVectors(ref, tVec);
    nVec.normalize();
  }
  bVec.crossVectors(tVec, nVec);
}

function appendTubeRing(tb, pt, r, n, b, col, alpha) {
  const vBase = tb.ringCount++ * TUBE_RAD_SEGS;
  for (let j = 0; j < TUBE_RAD_SEGS; j++) {
    const [nx, ny, nz] = [
      n.x * RING_COS[j] + b.x * RING_SIN[j],
      n.y * RING_COS[j] + b.y * RING_SIN[j],
      n.z * RING_COS[j] + b.z * RING_SIN[j],
    ];
    const vIdx = vBase + j;
    const o = vIdx * 3;
    tb.pos[o] = pt[0] + nx * r;
    tb.pos[o + 1] = pt[1] + ny * r;
    tb.pos[o + 2] = pt[2] + nz * r;
    tb.norm[o] = nx;
    tb.norm[o + 1] = ny;
    tb.norm[o + 2] = nz;
    tb.col[o] = col.r;
    tb.col[o + 1] = col.g;
    tb.col[o + 2] = col.b;
    tb.alpha[vIdx] = alpha;
  }
  return vBase;
}

function appendTubeQuadStrip(tb, pB, cB) {
  const idx = tb.idx;
  let k = tb.idxCount;
  for (let j = 0; j < TUBE_RAD_SEGS; j++) {
    const jN = (j + 1) & (TUBE_RAD_SEGS - 1);
    idx[k++] = pB + j;
    idx[k++] = pB + jN;
    idx[k++] = cB + j;
    idx[k++] = pB + jN;
    idx[k++] = cB + jN;
    idx[k++] = cB + j;
  }
  tb.idxCount = k;
}

function emitTubeWithGradient(pts, baseHex, radius, tb, startInst, endInst, tipCounter, alphaAtRing) {
  if (pts.length < 2) return;
  _cB.setHex(baseHex);
  const startCol = _cB.clone().lerp(_cWhite, 0.45);
  const endCol = _cB.clone().multiplyScalar(0.32);
  const denom = Math.max(1, pts.length - 1);
  let prevBase = -1;
  for (let i = 0; i < pts.length && tb.ringCount < MAX_TUBE_RINGS; i++) {
    if (!computePointTangent(pts, i, _tCurr)) continue;
    stepBishopFrame(_tCurr, _nVec, _bVec, prevBase < 0);
    const u = i / denom;
    if (u < 0.45) _cA.copy(startCol).lerp(_cB, u / 0.45);
    else _cA.copy(_cB).lerp(endCol, (u - 0.45) / 0.55);
    const currBase = appendTubeRing(tb, pts[i], radius, _nVec, _bVec, _cA, alphaAtRing(i, denom));
    if (prevBase >= 0) appendTubeQuadStrip(tb, prevBase, currBase);
    prevBase = currBase;
  }
  if (tipCounter.n >= MAX_TIPS) return;
  const [p0, pLast] = [pts[0], pts[pts.length - 1]];
  _m4.makeScale(radius * 1.65, radius * 1.65, radius * 1.65).setPosition(p0[0], p0[1], p0[2]);
  startInst.setMatrixAt(tipCounter.n, _m4);
  startInst.setColorAt(tipCounter.n, _cA.copy(_cB).lerp(_cWhite, 0.5));
  subPt(_vDir, pLast, pts[pts.length - 2]);
  const len = _vDir.length();
  if (len > 1e-4) _vDir.divideScalar(len);
  else _vDir.set(0, 0, 1);
  _m4.compose(
    _vMid.set(pLast[0], pLast[1], pLast[2]),
    _qSeg.setFromUnitVectors(_up, _vDir),
    _vScale.set(radius * 1.9, radius * 2.4, radius * 1.9)
  );
  endInst.setMatrixAt(tipCounter.n, _m4);
  endInst.setColorAt(tipCounter.n++, _cA.copy(_cB).multiplyScalar(0.5));
}

function updateBossTrail(bossTrail, level, pos) {
  if (bossTrail.level !== level) {
    bossTrail.level = level;
    bossTrail.pts.length = 0;
  }
  const last = bossTrail.pts[bossTrail.pts.length - 1];
  if (
    !last ||
    Math.abs(last[0] - pos.x) + Math.abs(last[1] - pos.y) + Math.abs(last[2] - pos.z) > BOSS_TRAIL_MIN_STEP_M
  ) {
    bossTrail.pts.push([pos.x, pos.y, pos.z]);
    if (bossTrail.pts.length > BOSS_TRAIL_CAP) bossTrail.pts.shift();
  }
  return bossTrail.pts;
}

const makeDynAttr = (arr, itemSize) => new THREE.BufferAttribute(arr, itemSize).setUsage(THREE.DynamicDrawUsage);

function makeOverlayInst(geo, mat, count) {
  const inst = new THREE.InstancedMesh(geo, mat, count);
  inst.count = 0;
  inst.frustumCulled = false;
  return inst;
}

function flushInst(inst, count) {
  inst.count = count;
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
}

function createTubeMeshAndBuf() {
  const tubeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.42,
    metalness: 0.12,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    fog: false,
  });
  tubeMat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTubeAlpha;\nvarying float vTubeAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTubeAlpha = aTubeAlpha;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vTubeAlpha;')
      .replace(
        '#include <opaque_fragment>',
        'outgoingLight += diffuseColor.rgb * 0.42;\ndiffuseColor.a *= vTubeAlpha;\n#include <opaque_fragment>'
      );
  };
  tubeMat.customProgramCacheKey = () => 'st4d-tube-temporal-alpha-v2';
  const [pos, norm, col, alpha, idx] = [
    new Float32Array(MAX_TUBE_VERTS * 3),
    new Float32Array(MAX_TUBE_VERTS * 3),
    new Float32Array(MAX_TUBE_VERTS * 3),
    new Float32Array(MAX_TUBE_VERTS),
    new Uint16Array(MAX_TUBE_VERTS * 6),
  ];
  const attrs = [
    makeDynAttr(pos, 3),
    makeDynAttr(norm, 3),
    makeDynAttr(col, 3),
    makeDynAttr(alpha, 1),
    makeDynAttr(idx, 1),
  ];
  const tubeGeo = new THREE.BufferGeometry();
  ['position', 'normal', 'color', 'aTubeAlpha'].forEach((n, i) => tubeGeo.setAttribute(n, attrs[i]));
  tubeGeo.setIndex(attrs[4]);
  tubeGeo.setDrawRange(0, 0);
  const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
  tubeMesh.frustumCulled = false;
  tubeMesh.userData.openEnded = tubeMesh.userData.continuousTube = true;
  return { tubeMesh, tubeGeo, attrs, tubeBuf: { pos, norm, col, alpha, idx, ringCount: 0, idxCount: 0 } };
}

function renderBossBeams(b, tb, startInst, endInst, tipCounter) {
  if (b.beamState !== 'FIRE' && b.beamState !== 'CHARGE') return;
  const isFire = b.beamState === 'FIRE';
  const rad = isFire
    ? b.isSerpentine
      ? COMBAT_HITBOX.beamRadiusSerpentine
      : COMBAT_HITBOX.beamRadiusStandard
    : 0.45;
  const [beamHex, alpha, L] = [isFire ? 0xff2e4c : 0xfbbf24, isFire ? 0.55 : 0.35, BOSS_BEAM_SPEC.length];
  for (const o of b.beamOrigins || (b.beamOrigin ? [b.beamOrigin] : [])) {
    _vDir.copy(b.beamTarget).sub(o);
    if (_vDir.lengthSq() < 1e-6) continue;
    _vDir.normalize();
    emitTubeWithGradient(
      [
        [o.x, o.y, o.z],
        [o.x + _vDir.x * L, o.y + _vDir.y * L, o.z + _vDir.z * L],
      ],
      beamHex,
      rad,
      tb,
      startInst,
      endInst,
      tipCounter,
      () => alpha
    );
  }
}

/**
 * Creates the ST4D 4D hitbox/trajectory/water-footprint debug overlay attached to `scene`.
 *
 * @param {{
 *   scene: THREE.Scene,
 *   state: any,
 *   kin?: any,
 *   arwing?: any,
 *   physicsEngine?: any,
 *   arenas: any,
 *   sceneryList: any[],
 *   canyonSceneryList?: any[],
 *   jungleSceneryList?: any[],
 *   extraSceneryLists?: Record<number, any[]> | null,
 *   boss?: any,
 *   canyonBoss?: any,
 *   boaBoss?: any,
 *   orbitControls?: any,
 *   stepEnemyMotion?: Function | null,
 * }} opts - Scene, state, entity lists, and optional motion predictor.
 * @returns {{
 *   root: THREE.Group,
 *   tubeMesh: THREE.Mesh,
 *   shipBoxMesh: THREE.Mesh,
 *   shipPartsInst: THREE.InstancedMesh,
 *   shipObb: any,
 *   shipCompound: any,
 *   isEnabled: () => boolean,
 *   setEnabled: (next: boolean) => boolean,
 *   toggle: () => boolean,
 *   update: (renderScrollZ?: number) => void,
 *   getStaticTrajectory: (e: any) => number[][],
 *   recordWaterEntry: (x: number, waterY: number, z: number, wS: number, hS: number, hx: number, hz: number, tag: string) => void,
 *   getWaterFootprints: () => Array<Record<string, any>>,
 * }} ST4D debug overlay controller.
 */
export function createSt4dDebugOverlay({
  scene,
  state,
  kin = null,
  arwing = null,
  physicsEngine = null,
  arenas,
  sceneryList,
  canyonSceneryList = [],
  jungleSceneryList = [],
  extraSceneryLists = null,
  boss = null,
  canyonBoss = null,
  boaBoss = null,
  orbitControls = null,
  stepEnemyMotion = null,
}) {
  const root = new THREE.Group();
  root.name = 'st4d-debug-overlay';
  root.visible = false;
  scene.add(root);

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const ghostMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: GHOST_BOX_OPACITY,
    depthWrite: false,
    fog: false,
  });
  const tipMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const shipBoxMat = new THREE.MeshBasicMaterial({
    color: KIND_HEX.player,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const shipBoxMesh = new THREE.Mesh(unitBox, shipBoxMat);
  shipBoxMesh.visible = shipBoxMesh.frustumCulled = false;

  const shipCompound = createShipCompoundObb(
    physicsEngine?.shipParts?.length > 0 ? physicsEngine.shipParts.map((p) => p.spec) : SHIP_HITBOX_PARTS
  );
  const shipCap = Math.max(24, shipCompound.parts.length);
  const shipPartsInst = makeOverlayInst(unitBox, ghostMat, shipCap);
  const shipObb = shipCompound.broad;
  const partOverlapFlags = new Uint8Array(shipCap);

  const obsInst = makeOverlayInst(unitBox, ghostMat, MAX_OBS_BOXES);
  const { tubeMesh, tubeGeo, attrs: tubeAttrs, tubeBuf } = createTubeMeshAndBuf();
  const startInst = makeOverlayInst(new THREE.SphereGeometry(1, 10, 10), tipMat, MAX_TIPS);
  const endInst = makeOverlayInst(new THREE.ConeGeometry(1, 2.2, 8), tipMat, MAX_TIPS);

  const [posArr, colArr] = [new Float32Array(MAX_LINE_VERTS * 3), new Float32Array(MAX_LINE_VERTS * 3)];
  const [posAttr, colAttr] = [makeDynAttr(posArr, 3), makeDynAttr(colArr, 3)];
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', posAttr);
  lineGeo.setAttribute('color', colAttr);
  lineGeo.setDrawRange(0, 0);
  const lines = new THREE.LineSegments(
    lineGeo,
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: DEFAULT_LINE_OPACITY,
      fog: false,
    })
  );
  lines.frustumCulled = false;
  root.add(obsInst, tubeMesh, startInst, endInst, lines, shipBoxMesh, shipPartsInst);

  const staticTrails = new Map();
  const bossTrail = { level: -1, pts: [] };
  const waterFootprints = createWaterFootprintDebug();
  const baseOrbitMaxDist = orbitControls?.maxDistance ?? 95;
  let savedOrbitMaxDist = baseOrbitMaxDist;
  let orbitMaxRaised = false;
  let badgeEl = null;
  let v2RailBadgeActive = false;
  let enabled = false;

  const getBadge = () => {
    if (typeof document === 'undefined') return null;
    if (!badgeEl || !badgeEl.isConnected) badgeEl = document.getElementById('st4d-debug-pill');
    return badgeEl;
  };
  const syncOrbitMaxDist = (wantWide) => {
    if (!orbitControls) return;
    if (wantWide && !orbitMaxRaised) {
      savedOrbitMaxDist = Number.isFinite(orbitControls.maxDistance)
        ? orbitControls.maxDistance
        : baseOrbitMaxDist;
      orbitControls.maxDistance = 380;
      orbitMaxRaised = true;
    } else if (!wantWide && orbitMaxRaised) {
      orbitControls.maxDistance = savedOrbitMaxDist;
      orbitMaxRaised = false;
    }
  };

  const recordWaterEntry = (x, waterY, z, wS, hS, hx, hz, tag) =>
    waterFootprints.record(x, waterY, z, wS, hS, hx, hz, tag, state?.worldScrollZ || 0, state?.simTime || 0);

  function setEnabled(next) {
    enabled = Boolean(next);
    root.visible = enabled;
    syncOrbitMaxDist(enabled && Boolean(state?.v2Rail));
    if (!enabled) {
      staticTrails.clear();
      bossTrail.pts.length = 0;
    }
    const badge = getBadge();
    if (badge) {
      badge.style.display = enabled ? '' : 'none';
      if (enabled) badge.textContent = 'ST4D DEBUG: ON (F4)';
    }
    v2RailBadgeActive = false;
    return enabled;
  }

  function getStaticTrajectoryEntry(e) {
    const key = `${e.kind}:${e.poolIdx}`;
    const c = staticTrails.get(key);
    const [floorY, fleeing] = [e.floorY || 0, Boolean(e.fleeing)];
    if (c && c.genId === e.genId && c.floorY === floorY && c.fleeing === fleeing) return c;
    const entry = {
      genId: e.genId,
      floorY,
      fleeing,
      startAge: e.age || 0,
      pts: computeStaticEnemyPoints(e, stepEnemyMotion),
    };
    staticTrails.set(key, entry);
    return entry;
  }

  function computePlayerObb() {
    const pos = arwing?.shipRoot?.position || kin?.shipPos;
    if (!pos) return false;
    const srcParts = physicsEngine?.shipParts;
    if (srcParts)
      for (let i = 0; i < shipCompound.parts.length; i++)
        shipCompound.parts[i].active = Boolean(srcParts[i]?.active);
    updateShipCompoundFromQuats(
      shipCompound,
      pos,
      arwing?.attitudePivot?.quaternion || kin?.currAttitudeQuat || null,
      arwing?.rollSpinPivot?.quaternion || kin?.currRollQuat || null
    );
    partOverlapFlags.fill(0);
    return true;
  }

  function resolveShipPartHex(part, partHit) {
    if (partHit) return KIND_HEX.playerHit;
    const rec = state.shipDamage?.parts?.[part.id === 'nose' || part.id === 'fuselage' ? 'core' : part.id];
    if (rec && rec.maxHp > 0) {
      const r = rec.hp / rec.maxHp;
      if (r < 0.3) return 0xf97316;
      if (r < 0.65) return 0xfacc15;
    }
    return part.critical ? 0x38f8c4 : KIND_HEX.player;
  }

  function renderPlayerBox(verts, cols, hasShip, isOverlap) {
    if (!hasShip) return ((shipBoxMesh.visible = false), (shipPartsInst.count = 0));
    shipBoxMesh.visible = true;
    shipBoxMesh.position.copy(shipObb.center);
    shipBoxMesh.quaternion.copy(shipObb.quat);
    shipBoxMesh.scale.set(shipObb.half[0] * 2, shipObb.half[1] * 2, shipObb.half[2] * 2);
    shipBoxMat.color.setHex(isOverlap || state.damageFlashTimer > 0 ? KIND_HEX.playerHit : KIND_HEX.player);
    const flashAll = state.damageFlashTimer > 0 && !isOverlap;
    let instIdx = 0;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (!part.active) continue;
      const col = _cA.setHex(resolveShipPartHex(part, Boolean(partOverlapFlags[i] || flashAll)));
      const obb = part.obb;
      _m4.compose(obb.center, obb.quat, _vScale.set(obb.half[0] * 2, obb.half[1] * 2, obb.half[2] * 2));
      shipPartsInst.setMatrixAt(instIdx, _m4);
      shipPartsInst.setColorAt(instIdx++, col);
      pushObbWireEdges(verts, cols, obb, col);
    }
    flushInst(shipPartsInst, instIdx);
  }

  function markPartsOverlap(testFn) {
    let any = false;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (part.active && testFn(part.obb)) {
        partOverlapFlags[i] = 1;
        any = true;
      }
    }
    return any;
  }

  const testShipYawBoxOverlap = (cx, cy, cz, hx, hy, hz, rotY) =>
    obbIntersectsYawBox(shipObb, cx, cy, cz, hx, hy, hz, rotY) &&
    markPartsOverlap((obb) => obbIntersectsYawBox(obb, cx, cy, cz, hx, hy, hz, rotY));
  const testShipObbOverlap = (targetObb) =>
    obbIntersectsObb(shipObb, targetObb) && markPartsOverlap((obb) => obbIntersectsObb(obb, targetObb));

  function updateObstacles(verts, cols, boxCount, hasShip) {
    if ((state.fsm?.activePhase ?? state.phase) !== 1 && !state.bossApproachActive) return false;
    const list = extraSceneryLists?.[state.level]?.length
      ? extraSceneryLists[state.level]
      : state.level === 3
        ? jungleSceneryList
        : state.level === 2
          ? canyonSceneryList
          : sceneryList;
    let anyOverlap = false;
    for (const s of list) {
      if (!s.mesh?.visible || s.approachCleared || s.v2Culled || !isObstacleReachable(s)) continue;
      forEachObstacleHitbox(
        s,
        (cx, cy, cz, hx, hy, hz, _dmg, rotY = 0, obsClass = null) => {
          addBoxInstance(
            obsInst,
            boxCount,
            verts,
            cols,
            cx,
            cy,
            cz,
            hx * 2,
            hy * 2,
            hz * 2,
            _cA.setHex(getObstacleClassSpec(obsClass).debugHex),
            rotY
          );
          if (hasShip && testShipYawBoxOverlap(cx, cy, cz, hx, hy, hz, rotY)) anyOverlap = true;
        },
        s.mesh.position || s.currPos
      );
    }
    return anyOverlap;
  }

  function renderEnemyHitboxes(e, hex, verts, cols, boxCount, hasShip) {
    let anyOverlap = false;
    let emitted = false;
    const ePos = e.mesh?.position || e.currPos;
    forEachEnemyHitbox(
      e,
      (eObb, part) => {
        emitted = true;
        addObbInstance(
          obsInst,
          boxCount,
          verts,
          cols,
          eObb,
          _cA.setHex(HIT_ZONE_SPEC[part.role]?.debugHex ?? hex)
        );
        if (hasShip && testShipObbOverlap(eObb)) anyOverlap = true;
        return false;
      },
      ePos,
      e.mesh?.quaternion || e.currQuat,
      true
    );
    if (!emitted)
      pushBoxWireEdges(
        verts,
        cols,
        ePos.x,
        ePos.y,
        ePos.z,
        e.radius * 2,
        e.radius * 2,
        e.radius * 2,
        _cA.setHex(hex)
      );
    return anyOverlap;
  }

  function resolveVisibleBoss() {
    const lvl = state.level;
    const cand =
      lvl === 1
        ? boss
        : lvl === 2
          ? canyonBoss
          : lvl === 3
            ? boaBoss
            : [boss, canyonBoss, boaBoss].find((b) => b?.root?.visible) || null;
    return lvl <= 3 && (state.fsm?.activePhase ?? state.phase) === 2 ? cand : cand?.root?.visible ? cand : null;
  }

  function updateActiveBoss(verts, cols, boxCount, tipCounter, hasShip) {
    const b = resolveVisibleBoss();
    if (!b) return false;
    (b.headGroup || b.bridgeCoreGroup || b.root).getWorldPosition(_vBoss);
    emitTubeWithGradient(
      updateBossTrail(bossTrail, state.level, _vBoss),
      KIND_HEX.boss,
      0.75,
      tubeBuf,
      startInst,
      endInst,
      tipCounter,
      (i, n) => computeTemporalTubeAlpha(-((n - i) / Math.max(1, n)) * 0.4)
    );
    let anyOverlap = false;
    forEachBossHitbox(b, (bObb, meta) => {
      const hex =
        meta.kind === 'core'
          ? 0xff2e4c
          : meta.kind === 'barbette'
            ? 0xf97316
            : (HIT_ZONE_SPEC[meta.role]?.debugHex ?? KIND_HEX.boss);
      addObbInstance(obsInst, boxCount, verts, cols, bObb, _cA.setHex(hex));
      if (hasShip && meta.physical && testShipObbOverlap(bObb)) anyOverlap = true;
      return false;
    });
    renderBossBeams(b, tubeBuf, startInst, endInst, tipCounter);
    return anyOverlap;
  }

  function updateEnemiesAndBoss(verts, cols, boxCount, tipCounter, hasShip) {
    const activeKeys = new Set();
    let anyOverlap = false;
    for (const pool of arenas.enemyPoolList) {
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        activeKeys.add(`${e.kind}:${e.poolIdx}`);
        const hex = KIND_HEX[e.kind] ?? 0xf59e0b;
        const entry = getStaticTrajectoryEntry(e);
        const nowAge = e.age || 0;
        emitTubeWithGradient(
          entry.pts,
          hex,
          e.kind === 'frigate' ? 0.65 : 0.36,
          tubeBuf,
          startInst,
          endInst,
          tipCounter,
          (idx) => computeTemporalTubeAlpha(entry.startAge + idx * FIXED_DT - nowAge)
        );
        if (renderEnemyHitboxes(e, hex, verts, cols, boxCount, hasShip)) anyOverlap = true;
      }
    }
    for (const key of staticTrails.keys()) if (!activeKeys.has(key)) staticTrails.delete(key);
    return updateActiveBoss(verts, cols, boxCount, tipCounter, hasShip) || anyOverlap;
  }

  function update(renderScrollZ) {
    if (!enabled) return;
    const verts = { arr: posArr, count: 0, max: MAX_LINE_VERTS };
    const cols = { arr: colArr };
    const boxCount = { n: 0 };
    const tipCounter = { n: 0 };
    tubeBuf.ringCount = tubeBuf.idxCount = 0;
    const hasShip = computePlayerObb();
    const obsOverlap = updateObstacles(verts, cols, boxCount, hasShip);
    const enemyOverlap = updateEnemiesAndBoss(verts, cols, boxCount, tipCounter, hasShip);
    renderPlayerBox(verts, cols, hasShip, obsOverlap || enemyOverlap);
    waterFootprints.render(verts, cols, arenas, state, pushBoxWireEdges, renderScrollZ);
    syncOrbitMaxDist(Boolean(state?.v2Rail));
    if (state?.v2Rail && (state.fsm?.activePhase ?? 1) === 1) {
      v2RailBadgeActive = true;
      renderV2RailDebugOverlay({
        state,
        kin,
        renderScrollZ,
        verts,
        cols,
        emitTube: (pts, hex, radius, alpha) =>
          emitTubeWithGradient(pts, hex, radius, tubeBuf, startInst, endInst, tipCounter, () => alpha),
      });
    } else if (v2RailBadgeActive) {
      v2RailBadgeActive = false;
      const badge = getBadge();
      if (badge && badge.textContent?.startsWith('F4 RAIL V2')) badge.textContent = 'ST4D DEBUG: ON (F4)';
    }
    flushInst(obsInst, boxCount.n);
    const vCount = tubeBuf.ringCount * TUBE_RAD_SEGS;
    tubeGeo.setDrawRange(0, tubeBuf.idxCount);
    const sizes = [vCount * 3, vCount * 3, vCount * 3, vCount, tubeBuf.idxCount];
    for (let i = 0; i < tubeAttrs.length; i++) {
      tubeAttrs[i].clearUpdateRanges?.();
      if (sizes[i] > 0) tubeAttrs[i].addUpdateRange?.(0, sizes[i]);
      tubeAttrs[i].needsUpdate = true;
    }
    flushInst(startInst, tipCounter.n);
    flushInst(endInst, tipCounter.n);
    lineGeo.setDrawRange(0, verts.count);
    posAttr.needsUpdate = colAttr.needsUpdate = true;
  }

  return {
    root,
    tubeMesh,
    shipBoxMesh,
    shipPartsInst,
    shipObb,
    shipCompound,
    isEnabled: () => enabled,
    setEnabled,
    toggle: () => setEnabled(!enabled),
    update,
    getStaticTrajectory: (e) => getStaticTrajectoryEntry(e).pts,
    recordWaterEntry,
    getWaterFootprints: () => waterFootprints.getSnapshot(state),
  };
}
