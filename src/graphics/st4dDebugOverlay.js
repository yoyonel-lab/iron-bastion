import * as THREE from 'three';
import { BOSS_BEAM_SPEC } from '../core/worldSpecs.js';
import {
  COMBAT_HITBOX,
  HIT_ZONE_SPEC,
  SHIP_HITBOX_PARTS,
  createOOBBox,
  createShipCompoundObb,
  forEachBossHitbox,
  forEachEnemyHitbox,
  forEachObstacleHitbox,
  getObstacleClassSpec,
  isObstacleReachable,
  obbIntersectsObb,
  obbIntersectsYawBox,
  updateShipCompoundFromQuats,
} from '../physics/geometry.js';
import { FIXED_DT, clamp } from '../core/math.js';
import { createWaterFootprintDebug } from './waterFootprintDebug.js';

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

const MAX_OBS_BOXES = 512;
const MAX_LINE_VERTS = 24000;
const TUBE_RAD_SEGS = 8;
const MAX_TUBE_RINGS = 8191;
const MAX_TUBE_VERTS = MAX_TUBE_RINGS * TUBE_RAD_SEGS;
const MAX_TUBE_INDICES = MAX_TUBE_RINGS * TUBE_RAD_SEGS * 6;
const MAX_TIPS = 192;
const BOSS_TRAIL_CAP = 72;
const TUBE_SAMPLE_STRIDE = 1;
const MAX_PREDICT_TICKS = 600;
const TUBE_ALPHA_PAST = 0.1;
const TUBE_ALPHA_PRESENT = 0.88;
const TUBE_ALPHA_FAR_FUTURE = 0.14;
const TUBE_PAST_FADE_SEC = 0.18;
const TUBE_FUTURE_HORIZON_SEC = 2.8;

const RING_COS = new Float32Array(TUBE_RAD_SEGS);
const RING_SIN = new Float32Array(TUBE_RAD_SEGS);
for (let i = 0; i < TUBE_RAD_SEGS; i++) {
  const ang = (i / TUBE_RAD_SEGS) * Math.PI * 2;
  RING_COS[i] = Math.cos(ang);
  RING_SIN[i] = Math.sin(ang);
}

/**
 * Temporal opacity curve for F4 trajectory tubes centered on the present (`dtFromNow = 0`):
 * - Past (`dtFromNow < 0`): heavily transparent ghost trail (`0.10`), with a short ramp behind present.
 * - Present (`dtFromNow = 0`): peak opacity (`0.88`).
 * - Future (`dtFromNow > 0`): transparency grows proportionally to distance from present down to `0.14`.
 */
export function computeTemporalTubeAlpha(dtFromNow) {
  if (dtFromNow < 0) {
    const pastT = clamp(-dtFromNow / TUBE_PAST_FADE_SEC, 0, 1);
    return TUBE_ALPHA_PRESENT + (TUBE_ALPHA_PAST - TUBE_ALPHA_PRESENT) * pastT;
  }
  const futT = clamp(dtFromNow / TUBE_FUTURE_HORIZON_SEC, 0, 1);
  return TUBE_ALPHA_PRESENT + (TUBE_ALPHA_FAR_FUTURE - TUBE_ALPHA_PRESENT) * futT;
}

const _m4 = new THREE.Matrix4();
const _vBoss = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vScale = new THREE.Vector3();
const _qSeg = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _refX = new THREE.Vector3(1, 0, 0);
const _tCurr = new THREE.Vector3();
const _tPrev = new THREE.Vector3();
const _tNext = new THREE.Vector3();
const _nVec = new THREE.Vector3();
const _bVec = new THREE.Vector3();
const _cA = new THREE.Color();
const _cB = new THREE.Color();
const _cWhite = new THREE.Color(0xffffff);
const _predPos = new THREE.Vector3();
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

function pushBoxWireEdges(verts, cols, cx, cy, cz, sx, sy, sz, color) {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const x0 = cx - hx;
  const x1 = cx + hx;
  const y0 = cy - hy;
  const y1 = cy + hy;
  const z0 = cz - hz;
  const z1 = cz + hz;
  const edges = [
    x0,
    y0,
    z0,
    x1,
    y0,
    z0,
    x1,
    y0,
    z0,
    x1,
    y0,
    z1,
    x1,
    y0,
    z1,
    x0,
    y0,
    z1,
    x0,
    y0,
    z1,
    x0,
    y0,
    z0,
    x0,
    y1,
    z0,
    x1,
    y1,
    z0,
    x1,
    y1,
    z0,
    x1,
    y1,
    z1,
    x1,
    y1,
    z1,
    x0,
    y1,
    z1,
    x0,
    y1,
    z1,
    x0,
    y1,
    z0,
    x0,
    y0,
    z0,
    x0,
    y1,
    z0,
    x1,
    y0,
    z0,
    x1,
    y1,
    z0,
    x1,
    y0,
    z1,
    x1,
    y1,
    z1,
    x0,
    y0,
    z1,
    x0,
    y1,
    z1,
  ];
  for (let i = 0; i < edges.length; i += 3) {
    if (verts.count >= MAX_LINE_VERTS) return;
    const o = verts.count * 3;
    verts.arr[o] = edges[i];
    verts.arr[o + 1] = edges[i + 1];
    verts.arr[o + 2] = edges[i + 2];
    cols.arr[o] = color.r;
    cols.arr[o + 1] = color.g;
    cols.arr[o + 2] = color.b;
    verts.count++;
  }
}

const _obbCorners = Array.from({ length: 8 }, () => new THREE.Vector3());
const OBB_EDGE_PAIRS = [
  [0, 1],
  [1, 3],
  [3, 2],
  [2, 0],
  [4, 5],
  [5, 7],
  [7, 6],
  [6, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

function pushObbWireEdges(verts, cols, obb, color) {
  const [u0, u1, u2] = obb.axes;
  const [hx, hy, hz] = obb.half;
  let idx = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        _obbCorners[idx]
          .copy(obb.center)
          .addScaledVector(u0, sx * hx)
          .addScaledVector(u1, sy * hy)
          .addScaledVector(u2, sz * hz);
        idx++;
      }
    }
  }
  for (let i = 0; i < OBB_EDGE_PAIRS.length; i++) {
    if (verts.count + 2 > MAX_LINE_VERTS) return;
    const a = _obbCorners[OBB_EDGE_PAIRS[i][0]];
    const b = _obbCorners[OBB_EDGE_PAIRS[i][1]];
    let o = verts.count * 3;
    verts.arr[o] = a.x;
    verts.arr[o + 1] = a.y;
    verts.arr[o + 2] = a.z;
    cols.arr[o] = color.r;
    cols.arr[o + 1] = color.g;
    cols.arr[o + 2] = color.b;
    o += 3;
    verts.arr[o] = b.x;
    verts.arr[o + 1] = b.y;
    verts.arr[o + 2] = b.z;
    cols.arr[o] = color.r;
    cols.arr[o + 1] = color.g;
    cols.arr[o + 2] = color.b;
    verts.count += 2;
  }
}

const _yawBoxObb = createOOBBox(1, 1, 1);

function addBoxInstance(inst, boxCount, verts, cols, cx, cy, cz, sx, sy, sz, color, rotY = 0) {
  const hasYaw = Boolean(rotY && Math.abs(rotY) > 1e-4);
  if (boxCount.n < MAX_OBS_BOXES) {
    if (hasYaw) {
      _vMid.set(cx, cy, cz);
      _qSeg.setFromAxisAngle(_up, rotY);
      _vScale.set(sx, sy, sz);
      _m4.compose(_vMid, _qSeg, _vScale);
    } else {
      _m4.makeScale(sx, sy, sz);
      _m4.setPosition(cx, cy, cz);
    }
    inst.setMatrixAt(boxCount.n, _m4);
    inst.setColorAt(boxCount.n, color);
    boxCount.n++;
  }
  if (hasYaw) {
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    _yawBoxObb.center.set(cx, cy, cz);
    _yawBoxObb.axes[0].set(c, 0, -s);
    _yawBoxObb.axes[1].set(0, 1, 0);
    _yawBoxObb.axes[2].set(s, 0, c);
    _yawBoxObb.half[0] = sx * 0.5;
    _yawBoxObb.half[1] = sy * 0.5;
    _yawBoxObb.half[2] = sz * 0.5;
    pushObbWireEdges(verts, cols, _yawBoxObb, color);
  } else {
    pushBoxWireEdges(verts, cols, cx, cy, cz, sx, sy, sz, color);
  }
}

function addObbInstance(inst, boxCount, verts, cols, obb, color) {
  if (boxCount.n < MAX_OBS_BOXES) {
    _vScale.set(obb.half[0] * 2, obb.half[1] * 2, obb.half[2] * 2);
    _m4.compose(obb.center, obb.quat, _vScale);
    inst.setMatrixAt(boxCount.n, _m4);
    inst.setColorAt(boxCount.n, color);
    boxCount.n++;
  }
  pushObbWireEdges(verts, cols, obb, color);
}

function activeSceneryList(state, sceneryList, canyonSceneryList, jungleSceneryList) {
  if (state.level === 3) return jungleSceneryList;
  if (state.level === 2) return canyonSceneryList;
  return sceneryList;
}

function activeBossForLevel(state, boss, canyonBoss, boaBoss) {
  const b = state.level === 3 ? boaBoss : state.level === 2 ? canyonBoss : boss;
  if ((state.fsm?.activePhase ?? state.phase) === 2) return b;
  return b?.root?.visible ? b : null;
}

/** Computes a static frozen polyline from an enemy's current state to despawn (z > 14). */
function computeStaticEnemyPoints(e, stepEnemyMotion) {
  const pts = [[e.currPos.x, e.currPos.y, e.currPos.z]];
  if (!stepEnemyMotion || e.fleeing) return pts;
  _predSim.kind = e.kind;
  _predSim.pattern = e.pattern;
  _predPos.copy(e.currPos);
  _predSim.baseX = e.baseX;
  _predSim.baseY = e.baseY;
  _predSim.floorY = e.floorY || 0;
  _predSim.age = e.age;
  _predSim.patternOffset = e.patternOffset;
  _predSim.animPitch = e.animPitch || 0;
  _predSim.isDiving = Boolean(e.isDiving);
  _predSim.spiderLift = e.spiderLift || 0;
  _predSim.caimanJaw = e.caimanJaw || 0;

  for (let s = 1; s <= MAX_PREDICT_TICKS; s++) {
    _predSim.age += FIXED_DT;
    stepEnemyMotion(_predSim, FIXED_DT);
    if (s % TUBE_SAMPLE_STRIDE === 0 || _predPos.z > 14) {
      pts.push([_predPos.x, _predPos.y, _predPos.z]);
    }
    if (_predPos.z > 14) break;
  }
  return pts;
}

function computePointTangent(pts, k, out) {
  if (k === 0) {
    out.set(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]);
  } else if (k === pts.length - 1) {
    out.set(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1], pts[k][2] - pts[k - 1][2]);
  } else {
    _tPrev.set(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1], pts[k][2] - pts[k - 1][2]);
    _tNext.set(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1], pts[k + 1][2] - pts[k][2]);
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
  if (isFirst) {
    nVec.crossVectors(Math.abs(tVec.y) < 0.9 ? _up : _refX, tVec).normalize();
  } else {
    nVec.addScaledVector(tVec, -nVec.dot(tVec));
    if (nVec.lengthSq() < 1e-4) {
      nVec.crossVectors(Math.abs(tVec.y) < 0.9 ? _up : _refX, tVec);
    }
    nVec.normalize();
  }
  bVec.crossVectors(tVec, nVec);
}

function appendTubeRing(tubeBuf, pt, radius, nVec, bVec, col, alpha) {
  const vBase = tubeBuf.ringCount * TUBE_RAD_SEGS;
  const pos = tubeBuf.pos;
  const norm = tubeBuf.norm;
  const cols = tubeBuf.col;
  const alphas = tubeBuf.alpha;
  for (let j = 0; j < TUBE_RAD_SEGS; j++) {
    const c = RING_COS[j];
    const s = RING_SIN[j];
    const nx = nVec.x * c + bVec.x * s;
    const ny = nVec.y * c + bVec.y * s;
    const nz = nVec.z * c + bVec.z * s;
    const vIdx = vBase + j;
    const o = vIdx * 3;
    pos[o] = pt[0] + nx * radius;
    pos[o + 1] = pt[1] + ny * radius;
    pos[o + 2] = pt[2] + nz * radius;
    norm[o] = nx;
    norm[o + 1] = ny;
    norm[o + 2] = nz;
    cols[o] = col.r;
    cols[o + 1] = col.g;
    cols[o + 2] = col.b;
    alphas[vIdx] = alpha;
  }
  tubeBuf.ringCount++;
  return vBase;
}

function appendTubeQuadStrip(tubeBuf, prevBase, currBase) {
  const idx = tubeBuf.idx;
  let k = tubeBuf.idxCount;
  for (let j = 0; j < TUBE_RAD_SEGS; j++) {
    const jNext = (j + 1) & (TUBE_RAD_SEGS - 1);
    const p0 = prevBase + j;
    const p1 = prevBase + jNext;
    const c0 = currBase + j;
    const c1 = currBase + jNext;
    idx[k++] = p0;
    idx[k++] = p1;
    idx[k++] = c0;
    idx[k++] = p1;
    idx[k++] = c1;
    idx[k++] = c0;
  }
  tubeBuf.idxCount = k;
}

function pushTipMarkers(startInst, endInst, tipCounter, pts, radius, baseColor) {
  if (tipCounter.n >= MAX_TIPS || pts.length < 2) return;
  const p0 = pts[0];
  const pPrev = pts[pts.length - 2];
  const pLast = pts[pts.length - 1];

  _cA.copy(baseColor).lerp(_cWhite, 0.5);
  _m4.makeScale(radius * 1.65, radius * 1.65, radius * 1.65);
  _m4.setPosition(p0[0], p0[1], p0[2]);
  startInst.setMatrixAt(tipCounter.n, _m4);
  startInst.setColorAt(tipCounter.n, _cA);

  _vDir.set(pLast[0] - pPrev[0], pLast[1] - pPrev[1], pLast[2] - pPrev[2]);
  const len = _vDir.length();
  if (len > 1e-4) _vDir.divideScalar(len);
  else _vDir.set(0, 0, 1);
  _qSeg.setFromUnitVectors(_up, _vDir);
  _vMid.set(pLast[0], pLast[1], pLast[2]);
  _vScale.set(radius * 1.9, radius * 2.4, radius * 1.9);
  _m4.compose(_vMid, _qSeg, _vScale);
  _cA.copy(baseColor).multiplyScalar(0.5);
  endInst.setMatrixAt(tipCounter.n, _m4);
  endInst.setColorAt(tipCounter.n, _cA);
  tipCounter.n++;
}

function emitTubeWithGradient(pts, baseHex, radius, tubeBuf, startInst, endInst, tipCounter, alphaAtRing) {
  if (pts.length < 2) return;
  _cB.setHex(baseHex);
  const startCol = _cB.clone().lerp(_cWhite, 0.45);
  const endCol = _cB.clone().multiplyScalar(0.32);
  const denom = Math.max(1, pts.length - 1);
  let prevBase = -1;

  for (let i = 0; i < pts.length; i++) {
    if (tubeBuf.ringCount >= MAX_TUBE_RINGS) break;
    if (!computePointTangent(pts, i, _tCurr)) continue;
    stepBishopFrame(_tCurr, _nVec, _bVec, prevBase < 0);
    const u = i / denom;
    if (u < 0.45) _cA.copy(startCol).lerp(_cB, u / 0.45);
    else _cA.copy(_cB).lerp(endCol, (u - 0.45) / 0.55);
    const alpha = alphaAtRing(i, denom);
    const currBase = appendTubeRing(tubeBuf, pts[i], radius, _nVec, _bVec, _cA, alpha);
    if (prevBase >= 0) appendTubeQuadStrip(tubeBuf, prevBase, currBase);
    prevBase = currBase;
  }
  pushTipMarkers(startInst, endInst, tipCounter, pts, radius, _cB);
}

function updateBossTrail(bossTrail, level, pos) {
  if (bossTrail.level !== level) {
    bossTrail.level = level;
    bossTrail.pts.length = 0;
  }
  const last = bossTrail.pts[bossTrail.pts.length - 1];
  if (!last || Math.abs(last[0] - pos.x) + Math.abs(last[1] - pos.y) + Math.abs(last[2] - pos.z) > 0.35) {
    bossTrail.pts.push([pos.x, pos.y, pos.z]);
    if (bossTrail.pts.length > BOSS_TRAIL_CAP) bossTrail.pts.shift();
  }
  return bossTrail.pts;
}

/**
 * In-game 3D ST4D debug overlay rendering exact obstacle collision portals
 * (oilrig, bridge, junglearch) and static frozen volumetric trajectory tubes
 * with temporal color gradients, spawn spheres, and end cones.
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
  boss = null,
  canyonBoss = null,
  boaBoss = null,
  stepEnemyMotion = null,
}) {
  const root = new THREE.Group();
  root.name = 'st4d-debug-overlay';
  root.visible = false;
  scene.add(root);

  const shipBoxMat = new THREE.MeshBasicMaterial({
    color: KIND_HEX.player,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const shipBoxMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shipBoxMat);
  shipBoxMesh.visible = false;
  shipBoxMesh.frustumCulled = false;

  const shipPartsMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const dynamicShipSpecs =
    physicsEngine?.shipParts?.length > 0 ? physicsEngine.shipParts.map((p) => p.spec) : SHIP_HITBOX_PARTS;
  const shipCompound = createShipCompoundObb(dynamicShipSpecs);
  const shipPartsInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    shipPartsMat,
    Math.max(24, shipCompound.parts.length)
  );
  shipPartsInst.count = 0;
  shipPartsInst.frustumCulled = false;

  const shipObb = shipCompound.broad;
  const partOverlapFlags = new Uint8Array(Math.max(24, shipCompound.parts.length));

  const obsInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false }),
    MAX_OBS_BOXES
  );
  obsInst.count = 0;
  obsInst.frustumCulled = false;

  const tubeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.42,
    metalness: 0.12,
    transparent: true,
    opacity: 1.0,
    depthWrite: false,
  });
  tubeMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTubeAlpha;\nvarying float vTubeAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTubeAlpha = aTubeAlpha;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vTubeAlpha;')
      .replace('#include <opaque_fragment>', 'diffuseColor.a *= vTubeAlpha;\n#include <opaque_fragment>');
  };
  tubeMat.customProgramCacheKey = () => 'st4d-tube-temporal-alpha-v2';

  const tubePosArr = new Float32Array(MAX_TUBE_VERTS * 3);
  const tubeNormArr = new Float32Array(MAX_TUBE_VERTS * 3);
  const tubeColArr = new Float32Array(MAX_TUBE_VERTS * 3);
  const tubeAlphaArr = new Float32Array(MAX_TUBE_VERTS);
  const tubeIdxArr = new Uint16Array(MAX_TUBE_INDICES);
  const tubeGeo = new THREE.BufferGeometry();
  const tubePosAttr = new THREE.BufferAttribute(tubePosArr, 3);
  const tubeNormAttr = new THREE.BufferAttribute(tubeNormArr, 3);
  const tubeColAttr = new THREE.BufferAttribute(tubeColArr, 3);
  const tubeAlphaAttr = new THREE.BufferAttribute(tubeAlphaArr, 1);
  const tubeIdxAttr = new THREE.BufferAttribute(tubeIdxArr, 1);
  tubePosAttr.setUsage(THREE.DynamicDrawUsage);
  tubeNormAttr.setUsage(THREE.DynamicDrawUsage);
  tubeColAttr.setUsage(THREE.DynamicDrawUsage);
  tubeAlphaAttr.setUsage(THREE.DynamicDrawUsage);
  tubeIdxAttr.setUsage(THREE.DynamicDrawUsage);
  tubeGeo.setAttribute('position', tubePosAttr);
  tubeGeo.setAttribute('normal', tubeNormAttr);
  tubeGeo.setAttribute('color', tubeColAttr);
  tubeGeo.setAttribute('aTubeAlpha', tubeAlphaAttr);
  tubeGeo.setIndex(tubeIdxAttr);
  tubeGeo.setDrawRange(0, 0);

  const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
  tubeMesh.frustumCulled = false;
  tubeMesh.userData.openEnded = true;
  tubeMesh.userData.continuousTube = true;
  const tubeBuf = {
    pos: tubePosArr,
    norm: tubeNormArr,
    col: tubeColArr,
    alpha: tubeAlphaArr,
    idx: tubeIdxArr,
    ringCount: 0,
    idxCount: 0,
  };

  const startInst = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    MAX_TIPS
  );
  startInst.count = 0;
  startInst.frustumCulled = false;

  const endInst = new THREE.InstancedMesh(
    new THREE.ConeGeometry(1, 2.2, 8),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    MAX_TIPS
  );
  endInst.count = 0;
  endInst.frustumCulled = false;

  const posArr = new Float32Array(MAX_LINE_VERTS * 3);
  const colArr = new Float32Array(MAX_LINE_VERTS * 3);
  const lineGeo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(posArr, 3);
  const colAttr = new THREE.BufferAttribute(colArr, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  lineGeo.setAttribute('position', posAttr);
  lineGeo.setAttribute('color', colAttr);
  lineGeo.setDrawRange(0, 0);

  const lines = new THREE.LineSegments(
    lineGeo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 })
  );
  lines.frustumCulled = false;
  root.add(obsInst, tubeMesh, startInst, endInst, lines, shipBoxMesh, shipPartsInst);

  const staticTrails = new Map();
  const bossTrail = { level: -1, pts: [] };
  const waterFootprints = createWaterFootprintDebug();
  let enabled = false;

  function recordWaterEntry(x, waterY, z, widthScale, heightScale, objHx, objHz, tag) {
    waterFootprints.record(
      x,
      waterY,
      z,
      widthScale,
      heightScale,
      objHx,
      objHz,
      tag,
      state?.worldScrollZ || 0,
      state?.simTime || 0
    );
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    root.visible = enabled;
    if (!enabled) {
      staticTrails.clear();
      bossTrail.pts.length = 0;
    }
    const badge = typeof document !== 'undefined' ? document.getElementById('st4d-debug-pill') : null;
    if (badge) {
      badge.style.display = enabled ? '' : 'none';
      if (enabled) badge.textContent = 'ST4D DEBUG: ON (F4)';
    }
    return enabled;
  }

  function toggle() {
    return setEnabled(!enabled);
  }

  function getStaticTrajectoryEntry(e) {
    const key = `${e.kind}:${e.poolIdx}`;
    const cached = staticTrails.get(key);
    const floorY = e.floorY || 0;
    const fleeing = Boolean(e.fleeing);
    if (cached && cached.genId === e.genId && cached.floorY === floorY && cached.fleeing === fleeing) {
      return cached;
    }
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

  function getStaticTrajectory(e) {
    return getStaticTrajectoryEntry(e).pts;
  }

  function syncActiveFlagsFromPhysics() {
    const srcParts = physicsEngine?.shipParts;
    if (!srcParts) return;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      shipCompound.parts[i].active = Boolean(srcParts[i]?.active);
    }
  }

  function computePlayerObb() {
    const pos = arwing?.shipRoot?.position || kin?.shipPos;
    if (!pos) return false;
    syncActiveFlagsFromPhysics();
    const attQuat = arwing?.attitudePivot?.quaternion || kin?.currAttitudeQuat || null;
    const rollQuat = arwing?.rollSpinPivot?.quaternion || kin?.currRollQuat || null;
    updateShipCompoundFromQuats(shipCompound, pos, attQuat, rollQuat);
    partOverlapFlags.fill(0);
    return true;
  }

  function resolveShipPartHex(part, partHit) {
    if (partHit) return KIND_HEX.playerHit;
    const dmgParts = state.shipDamage?.parts;
    if (dmgParts) {
      const key = part.id === 'nose' || part.id === 'fuselage' ? 'core' : part.id;
      const rec = dmgParts[key];
      if (rec && rec.maxHp > 0) {
        const ratio = rec.hp / rec.maxHp;
        if (ratio < 0.3) return 0xf97316;
        if (ratio < 0.65) return 0xfacc15;
      }
    }
    return part.critical ? 0x38f8c4 : KIND_HEX.player;
  }

  function renderPlayerBox(verts, cols, hasShip, isOverlap) {
    if (!hasShip) {
      shipBoxMesh.visible = false;
      shipPartsInst.count = 0;
      return;
    }
    const isHit = isOverlap || state.damageFlashTimer > 0;
    const broadHex = isHit ? KIND_HEX.playerHit : KIND_HEX.player;
    shipBoxMesh.visible = true;
    shipBoxMesh.position.copy(shipObb.center);
    shipBoxMesh.quaternion.copy(shipObb.quat);
    shipBoxMesh.scale.set(shipObb.half[0] * 2, shipObb.half[1] * 2, shipObb.half[2] * 2);
    shipBoxMat.color.setHex(broadHex);

    const flashAll = state.damageFlashTimer > 0 && !isOverlap;
    let instIdx = 0;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (!part.active) continue;
      const partHit = Boolean(partOverlapFlags[i] || flashAll);
      const hex = resolveShipPartHex(part, partHit);
      const obb = part.obb;
      _vScale.set(obb.half[0] * 2, obb.half[1] * 2, obb.half[2] * 2);
      _m4.compose(obb.center, obb.quat, _vScale);
      shipPartsInst.setMatrixAt(instIdx, _m4);
      shipPartsInst.setColorAt(instIdx, _cA.setHex(hex));
      instIdx++;
      pushObbWireEdges(verts, cols, obb, _cA.setHex(hex));
    }
    shipPartsInst.count = instIdx;
    shipPartsInst.instanceMatrix.needsUpdate = true;
    if (shipPartsInst.instanceColor) shipPartsInst.instanceColor.needsUpdate = true;
  }

  function testShipCompoundObstacleOverlap(cx, cy, cz, hx, hy, hz, rotY) {
    if (!obbIntersectsYawBox(shipObb, cx, cy, cz, hx, hy, hz, rotY)) return false;
    let any = false;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (!part.active) continue;
      if (obbIntersectsYawBox(part.obb, cx, cy, cz, hx, hy, hz, rotY)) {
        partOverlapFlags[i] = 1;
        any = true;
      }
    }
    return any;
  }

  function testShipCompoundObbOverlap(targetObb) {
    if (!obbIntersectsObb(shipObb, targetObb)) return false;
    let any = false;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (!part.active) continue;
      if (obbIntersectsObb(part.obb, targetObb)) {
        partOverlapFlags[i] = 1;
        any = true;
      }
    }
    return any;
  }

  function updateObstacles(verts, cols, boxCount, hasShip) {
    if ((state.fsm?.activePhase ?? state.phase) !== 1 && !state.bossApproachActive) return false;
    const list = activeSceneryList(state, sceneryList, canyonSceneryList, jungleSceneryList);
    let anyOverlap = false;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.mesh?.visible || !isObstacleReachable(s)) continue;
      const obsPos = s.mesh.position || s.currPos;
      forEachObstacleHitbox(
        s,
        (cx, cy, cz, hx, hy, hz, _dmg, rotY = 0, obsClass = null) => {
          const hex = getObstacleClassSpec(obsClass).debugHex;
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
            _cA.setHex(hex),
            rotY
          );
          if (hasShip && testShipCompoundObstacleOverlap(cx, cy, cz, hx, hy, hz, rotY)) {
            anyOverlap = true;
          }
        },
        obsPos
      );
    }
    return anyOverlap;
  }

  function renderEnemyHitboxes(e, hex, verts, cols, boxCount, hasShip) {
    let anyOverlap = false;
    let emitted = false;
    const ePos = e.mesh?.position || e.currPos;
    const eQuat = e.mesh?.quaternion || e.currQuat;
    forEachEnemyHitbox(
      e,
      (eObb, part) => {
        emitted = true;
        const partHex = HIT_ZONE_SPEC[part.role]?.debugHex ?? hex;
        addObbInstance(obsInst, boxCount, verts, cols, eObb, _cA.setHex(partHex));
        if (hasShip && testShipCompoundObbOverlap(eObb)) anyOverlap = true;
        return false;
      },
      ePos,
      eQuat,
      true
    );
    if (!emitted) {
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
    }
    return anyOverlap;
  }

  function renderBossBeams(b, tipCounter) {
    if (b.beamState !== 'FIRE' && b.beamState !== 'CHARGE') return;
    const origins = b.beamOrigins || (b.beamOrigin ? [b.beamOrigin] : []);
    const isFire = b.beamState === 'FIRE';
    const fireRad = b.isSerpentine ? COMBAT_HITBOX.beamRadiusSerpentine : COMBAT_HITBOX.beamRadiusStandard;
    const rad = isFire ? fireRad : 0.45;
    const beamHex = isFire ? 0xff2e4c : 0xfbbf24;
    const alpha = isFire ? 0.55 : 0.35;
    for (let i = 0; i < origins.length; i++) {
      const orig = origins[i];
      _vDir.copy(b.beamTarget).sub(orig);
      if (_vDir.lengthSq() < 1e-6) continue;
      _vDir.normalize();
      const beamLen = BOSS_BEAM_SPEC.length;
      const beamPts = [
        [orig.x, orig.y, orig.z],
        [orig.x + _vDir.x * beamLen, orig.y + _vDir.y * beamLen, orig.z + _vDir.z * beamLen],
      ];
      emitTubeWithGradient(beamPts, beamHex, rad, tubeBuf, startInst, endInst, tipCounter, () => alpha);
    }
  }

  function renderBossHitboxesAndBeams(b, verts, cols, boxCount, tipCounter, hasShip) {
    let anyOverlap = false;
    forEachBossHitbox(b, (bObb, meta) => {
      let partHex = HIT_ZONE_SPEC[meta.role]?.debugHex ?? KIND_HEX.boss;
      if (meta.kind === 'core') partHex = 0xff2e4c;
      else if (meta.kind === 'barbette') partHex = 0xf97316;
      addObbInstance(obsInst, boxCount, verts, cols, bObb, _cA.setHex(partHex));
      if (hasShip && meta.physical && testShipCompoundObbOverlap(bObb)) anyOverlap = true;
      return false;
    });
    renderBossBeams(b, tipCounter);
    return anyOverlap;
  }

  function updateEnemiesAndBoss(verts, cols, boxCount, tipCounter, hasShip) {
    const activeKeys = new Set();
    const segStepSec = FIXED_DT * TUBE_SAMPLE_STRIDE;
    let anyOverlap = false;
    for (const pool of arenas.enemyPoolList) {
      for (let i = 0; i < pool.activeCount; i++) {
        const e = pool.slots[pool.activeIndices[i]];
        const key = `${e.kind}:${e.poolIdx}`;
        activeKeys.add(key);
        const hex = KIND_HEX[e.kind] ?? 0xf59e0b;
        const entry = getStaticTrajectoryEntry(e);
        const rad = e.kind === 'frigate' ? 0.65 : 0.36;
        const nowAge = e.age || 0;
        const startAge = entry.startAge;
        emitTubeWithGradient(entry.pts, hex, rad, tubeBuf, startInst, endInst, tipCounter, (ringIdx) =>
          computeTemporalTubeAlpha(startAge + ringIdx * segStepSec - nowAge)
        );
        if (renderEnemyHitboxes(e, hex, verts, cols, boxCount, hasShip)) anyOverlap = true;
      }
    }
    for (const key of staticTrails.keys()) {
      if (!activeKeys.has(key)) staticTrails.delete(key);
    }

    const b = activeBossForLevel(state, boss, canyonBoss, boaBoss);
    if (b) {
      const anchor = b.headGroup || b.bridgeCoreGroup || b.root;
      anchor.getWorldPosition(_vBoss);
      const pts = updateBossTrail(bossTrail, state.level, _vBoss);
      emitTubeWithGradient(
        pts,
        KIND_HEX.boss,
        0.75,
        tubeBuf,
        startInst,
        endInst,
        tipCounter,
        (ringIdx, totalRings) =>
          computeTemporalTubeAlpha(-((totalRings - ringIdx) / Math.max(1, totalRings)) * 0.4)
      );
      if (renderBossHitboxesAndBeams(b, verts, cols, boxCount, tipCounter, hasShip)) anyOverlap = true;
    }
    return anyOverlap;
  }

  function flushTubeGeometry() {
    const vCount = tubeBuf.ringCount * TUBE_RAD_SEGS;
    tubeGeo.setDrawRange(0, tubeBuf.idxCount);
    tubePosAttr.clearUpdateRanges?.();
    tubeNormAttr.clearUpdateRanges?.();
    tubeColAttr.clearUpdateRanges?.();
    tubeAlphaAttr.clearUpdateRanges?.();
    tubeIdxAttr.clearUpdateRanges?.();
    if (vCount > 0) {
      tubePosAttr.addUpdateRange?.(0, vCount * 3);
      tubeNormAttr.addUpdateRange?.(0, vCount * 3);
      tubeColAttr.addUpdateRange?.(0, vCount * 3);
      tubeAlphaAttr.addUpdateRange?.(0, vCount);
    }
    if (tubeBuf.idxCount > 0) tubeIdxAttr.addUpdateRange?.(0, tubeBuf.idxCount);
    tubePosAttr.needsUpdate = true;
    tubeNormAttr.needsUpdate = true;
    tubeColAttr.needsUpdate = true;
    tubeAlphaAttr.needsUpdate = true;
    tubeIdxAttr.needsUpdate = true;
  }

  function flushInstances(tipCounter, boxCount, verts) {
    obsInst.count = boxCount.n;
    obsInst.instanceMatrix.needsUpdate = true;
    if (obsInst.instanceColor) obsInst.instanceColor.needsUpdate = true;
    flushTubeGeometry();
    startInst.count = tipCounter.n;
    startInst.instanceMatrix.needsUpdate = true;
    if (startInst.instanceColor) startInst.instanceColor.needsUpdate = true;
    endInst.count = tipCounter.n;
    endInst.instanceMatrix.needsUpdate = true;
    if (endInst.instanceColor) endInst.instanceColor.needsUpdate = true;
    lineGeo.setDrawRange(0, verts.count);
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  function update(renderScrollZ) {
    if (!enabled) return;
    const verts = { arr: posArr, count: 0, max: MAX_LINE_VERTS };
    const cols = { arr: colArr };
    const boxCount = { n: 0 };
    const tipCounter = { n: 0 };
    tubeBuf.ringCount = 0;
    tubeBuf.idxCount = 0;
    const hasShip = computePlayerObb();
    const obsOverlap = updateObstacles(verts, cols, boxCount, hasShip);
    const enemyOverlap = updateEnemiesAndBoss(verts, cols, boxCount, tipCounter, hasShip);
    renderPlayerBox(verts, cols, hasShip, obsOverlap || enemyOverlap);
    waterFootprints.render(verts, cols, arenas, state, pushBoxWireEdges, renderScrollZ);
    flushInstances(tipCounter, boxCount, verts);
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
    toggle,
    update,
    getStaticTrajectory,
    recordWaterEntry,
    getWaterFootprints: () => waterFootprints.getSnapshot(state),
  };
}
