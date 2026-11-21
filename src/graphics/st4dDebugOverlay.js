import * as THREE from 'three';
import {
  createOOBBox,
  createShipObb,
  forEachObstacleHitbox,
  getObstacleClassSpec,
  obbIntersectsYawBox,
  updateShipObbFromQuats,
} from '../physics/geometry.js';
import { FIXED_DT, clamp } from '../core/math.js';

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

const MAX_OBS_BOXES = 256;
const MAX_LINE_VERTS = 16000;
const MAX_TUBE_SEGS = 8192;
const MAX_TIPS = 192;
const BOSS_TRAIL_CAP = 72;
const TUBE_SAMPLE_STRIDE = 1;
const MAX_PREDICT_TICKS = 600;
const TUBE_ALPHA_PAST = 0.1;
const TUBE_ALPHA_PRESENT = 0.88;
const TUBE_ALPHA_FAR_FUTURE = 0.14;
const TUBE_PAST_FADE_SEC = 0.18;
const TUBE_FUTURE_HORIZON_SEC = 2.8;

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

function activeSceneryList(state, sceneryList, canyonSceneryList, jungleSceneryList) {
  if (state.level === 3) return jungleSceneryList;
  if (state.level === 2) return canyonSceneryList;
  return sceneryList;
}

function activeBossForLevel(state, boss, canyonBoss, boaBoss) {
  if ((state.fsm?.activePhase ?? state.phase) !== 2) return null;
  if (state.level === 3) return boaBoss;
  if (state.level === 2) return canyonBoss;
  return boss;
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

function pushTubeSegment(tubeInst, tubeAlphaArr, segCounter, a, b, radius, color, alpha) {
  if (segCounter.n >= MAX_TUBE_SEGS) return;
  _vDir.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const len = _vDir.length();
  if (len < 1e-4) return;
  _vMid.set((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5);
  _vDir.divideScalar(len);
  _qSeg.setFromUnitVectors(_up, _vDir);
  _vScale.set(radius, len, radius);
  _m4.compose(_vMid, _qSeg, _vScale);
  tubeInst.setMatrixAt(segCounter.n, _m4);
  tubeInst.setColorAt(segCounter.n, color);
  tubeAlphaArr[segCounter.n] = alpha;
  segCounter.n++;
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

function emitTubeWithGradient(
  pts,
  baseHex,
  radius,
  tubeInst,
  tubeAlphaArr,
  startInst,
  endInst,
  segCounter,
  tipCounter,
  alphaAtSegment
) {
  if (pts.length < 2) return;
  _cB.setHex(baseHex);
  const startCol = _cB.clone().lerp(_cWhite, 0.45);
  const endCol = _cB.clone().multiplyScalar(0.32);

  for (let i = 1; i < pts.length; i++) {
    const u = (i - 0.5) / Math.max(1, pts.length - 1);
    if (u < 0.45) _cA.copy(startCol).lerp(_cB, u / 0.45);
    else _cA.copy(_cB).lerp(endCol, (u - 0.45) / 0.55);
    const alpha = alphaAtSegment(i, pts.length - 1);
    pushTubeSegment(tubeInst, tubeAlphaArr, segCounter, pts[i - 1], pts[i], radius, _cA, alpha);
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
    opacity: 0.16,
    depthWrite: false,
  });
  const shipBoxMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shipBoxMat);
  shipBoxMesh.visible = false;
  shipBoxMesh.frustumCulled = false;
  const shipObb = createShipObb();

  const obsInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false }),
    MAX_OBS_BOXES
  );
  obsInst.count = 0;
  obsInst.frustumCulled = false;

  const tubeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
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
  tubeMat.customProgramCacheKey = () => 'st4d-tube-temporal-alpha-v1';

  const tubeGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  const tubeAlphaArr = new Float32Array(MAX_TUBE_SEGS);
  const tubeAlphaAttr = new THREE.InstancedBufferAttribute(tubeAlphaArr, 1);
  tubeAlphaAttr.setUsage(THREE.DynamicDrawUsage);
  tubeGeo.setAttribute('aTubeAlpha', tubeAlphaAttr);

  const tubeInst = new THREE.InstancedMesh(tubeGeo, tubeMat, MAX_TUBE_SEGS);
  tubeInst.count = 0;
  tubeInst.frustumCulled = false;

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
  root.add(obsInst, tubeInst, startInst, endInst, lines, shipBoxMesh);

  const staticTrails = new Map();
  const bossTrail = { level: -1, pts: [] };
  let enabled = false;

  function setEnabled(next) {
    enabled = Boolean(next);
    root.visible = enabled;
    if (!enabled) {
      staticTrails.clear();
      bossTrail.pts.length = 0;
    }
    const badge = typeof document !== 'undefined' ? document.getElementById('st4d-debug-pill') : null;
    if (badge) badge.style.display = enabled ? '' : 'none';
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

  function computePlayerObb() {
    const pos = arwing?.shipRoot?.position || kin?.shipPos;
    if (!pos) return false;
    const attQuat = arwing?.attitudePivot?.quaternion || kin?.currAttitudeQuat || null;
    const rollQuat = arwing?.rollSpinPivot?.quaternion || kin?.currRollQuat || null;
    updateShipObbFromQuats(shipObb, pos, attQuat, rollQuat);
    return true;
  }

  function renderPlayerBox(verts, cols, hasShip, isOverlap) {
    if (!hasShip) {
      shipBoxMesh.visible = false;
      return;
    }
    const isHit = isOverlap || state.damageFlashTimer > 0;
    const hex = isHit ? KIND_HEX.playerHit : KIND_HEX.player;
    shipBoxMesh.visible = true;
    shipBoxMesh.position.copy(shipObb.center);
    shipBoxMesh.quaternion.copy(shipObb.quat);
    shipBoxMesh.scale.set(shipObb.half[0] * 2, shipObb.half[1] * 2, shipObb.half[2] * 2);
    shipBoxMat.color.setHex(hex);
    shipBoxMat.opacity = isHit ? 0.36 : 0.16;
    pushObbWireEdges(verts, cols, shipObb, _cA.setHex(hex));
  }

  function updateObstacles(verts, cols, boxCount, hasShip) {
    if ((state.fsm?.activePhase ?? state.phase) !== 1) return false;
    const list = activeSceneryList(state, sceneryList, canyonSceneryList, jungleSceneryList);
    let anyOverlap = false;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.mesh?.visible) continue;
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
          if (hasShip && obbIntersectsYawBox(shipObb, cx, cy, cz, hx, hy, hz, rotY)) {
            anyOverlap = true;
          }
        },
        obsPos
      );
    }
    return anyOverlap;
  }

  function updateEnemiesAndBoss(verts, cols, segCounter, tipCounter) {
    const activeKeys = new Set();
    const segStepSec = FIXED_DT * TUBE_SAMPLE_STRIDE;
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
        emitTubeWithGradient(
          entry.pts,
          hex,
          rad,
          tubeInst,
          tubeAlphaArr,
          startInst,
          endInst,
          segCounter,
          tipCounter,
          (segIdx) => computeTemporalTubeAlpha(startAge + (segIdx - 0.5) * segStepSec - nowAge)
        );
        pushBoxWireEdges(
          verts,
          cols,
          e.currPos.x,
          e.currPos.y,
          e.currPos.z,
          e.radius * 2,
          e.radius * 2,
          e.radius * 2,
          _cA.setHex(hex)
        );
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
        tubeInst,
        tubeAlphaArr,
        startInst,
        endInst,
        segCounter,
        tipCounter,
        (segIdx, totalSegs) => computeTemporalTubeAlpha(-((totalSegs - segIdx) / Math.max(1, totalSegs)) * 0.4)
      );
      pushBoxWireEdges(verts, cols, _vBoss.x, _vBoss.y, _vBoss.z, 9.6, 9.6, 9.6, _cA.setHex(KIND_HEX.boss));
    }
  }

  function flushInstances(segCounter, tipCounter, boxCount, verts) {
    obsInst.count = boxCount.n;
    obsInst.instanceMatrix.needsUpdate = true;
    if (obsInst.instanceColor) obsInst.instanceColor.needsUpdate = true;
    tubeInst.count = segCounter.n;
    tubeInst.instanceMatrix.needsUpdate = true;
    if (tubeInst.instanceColor) tubeInst.instanceColor.needsUpdate = true;
    tubeAlphaAttr.clearUpdateRanges?.();
    if (segCounter.n > 0) tubeAlphaAttr.addUpdateRange?.(0, segCounter.n);
    tubeAlphaAttr.needsUpdate = true;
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

  function update() {
    if (!enabled) return;
    const verts = { arr: posArr, count: 0 };
    const cols = { arr: colArr };
    const boxCount = { n: 0 };
    const segCounter = { n: 0 };
    const tipCounter = { n: 0 };
    const hasShip = computePlayerObb();
    const anyOverlap = updateObstacles(verts, cols, boxCount, hasShip);
    renderPlayerBox(verts, cols, hasShip, anyOverlap);
    updateEnemiesAndBoss(verts, cols, segCounter, tipCounter);
    flushInstances(segCounter, tipCounter, boxCount, verts);
  }

  return {
    root,
    shipBoxMesh,
    shipObb,
    isEnabled: () => enabled,
    setEnabled,
    toggle,
    update,
    getStaticTrajectory,
  };
}
