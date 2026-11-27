import * as THREE from 'three';
import { forEachObstacleHitbox } from '../../../../src/physics/geometry.js';

export const ST4D_VIEW = {
  timeUnitsPerSecond: 5.5,
  gridRx: 56,
  gridRy: 28,
  maxVoxelInstances: 70000,
  hw: 26,
  hh: 12,
  colors: {
    enemy: 0xf59e0b,
    xfoil: 0xf59e0b,
    frigate: 0xf43f5e,
    skimmer: 0x38bdf8,
    crawler: 0x22d3ee,
    gunship: 0xf97316,
    interceptor: 0xe879f9,
    wasp: 0x4ade80,
    piranha: 0x22d3ee,
    cayman: 0xfacc15,
    boss: 0xff4d6d,
    bolt: 0x22d3ee,
    beam: 0xef4444,
    tele: 0xfef3c7,
    ship: 0xe2e8f0,
    reach: 0x93c5fd,
    safe: 0x4ade80,
    obstacle: 0xfb923c,
  },
};

/** Extracts normalized dynamic bindings from st4d.constants.json (zero hardcoded game constants). */
export function extractBindings(constants) {
  const fixedDt = constants.pipeline?.fixedDt?.value ?? 1 / 60;
  const bx = constants.envelope?.boundsX ?? { min: -1, max: 1 };
  const by = constants.envelope?.boundsY ?? { min: 0, max: 1 };
  const boltDmg = constants.weapons?.enemyBolt?.damage ?? 11;
  return {
    fixedDt,
    stageT: constants.pipeline?.phase1Duration?.value ?? 50,
    bx,
    by,
    w2: (bx.max - bx.min) / 2,
    h2: (by.max - by.min) / 2,
    cx: (bx.max + bx.min) / 2,
    cy: (by.max + by.min) / 2,
    boltVsPlayer: constants.hitboxes?.boltVsPlayer?.value ?? 1.85,
    shipCoreRadius: constants.hitboxes?.shipVsEnemy?.value ?? 1.45,
    shipRamDamage: constants.hitboxes?.shipRamDamage?.value ?? 18,
    beamR2: constants.bossScans?.beamHitRadiusSquared?.standard ?? 9,
    beamR2Serp: constants.bossScans?.beamHitRadiusSquared?.serpentine ?? 7.5,
    enemyBoltDamage: boltDmg,
    dangerUnit: Math.max(1, boltDmg),
    beamDamage: constants.bossScans?.beamDamage?.value ?? 16,
    sliceDt: constants.derived?.gridSliceDt?.value ?? 8 * fixedDt,
    steerVx: constants.envelope?.steerSpeedX?.value ?? 20,
    steerVy: constants.envelope?.steerSpeedY?.value ?? 15,
    shipObb: constants.obstacles?.shipAirframeObb ?? { cx: 0, cy: 0.41, cz: -0.97, hx: 3.59, hy: 0.8, hz: 2.77 },
    oilrigScale: constants.obstacles?.oilrigScale?.value ?? 1.32,
    beamRayLength: constants.obstacles?.beamRayLength?.value ?? 160,
    obstacles: constants.obstacles || {},
  };
}

/** Decodes a compact flat telemetry run (st4d.telemetry.v2) into structured frames. */
export function decodeTelemetryRun(run, kindList = [], obsKindList = ['oilrig', 'bridge', 'junglearch']) {
  const frames = [];
  for (const f of run.frames) {
    let i = 17;
    const nE = f[i++];
    const enemies = [];
    for (let k = 0; k < nE; k++) {
      enemies.push({
        id: f[i++],
        kind: kindList[f[i++]] ?? '?',
        x: f[i++],
        y: f[i++],
        z: f[i++],
        r: f[i++],
        fire: f[i++],
        flags: f[i++],
      });
    }
    const nB = f[i++];
    const bolts = [];
    for (let k = 0; k < nB; k++) {
      bolts.push({
        id: f[i++],
        fp: f[i++],
        x: f[i++],
        y: f[i++],
        z: f[i++],
        vx: f[i++],
        vy: f[i++],
        vz: f[i++],
        dmg: f[i++],
        life: f[i++],
      });
    }
    const nR = f[i++];
    const rings = [];
    for (let k = 0; k < nR; k++) {
      rings.push({ x: f[i++], y: f[i++], z: f[i++], upg: f[i++] });
    }
    const beamCount = f[i++] || 0;
    const beamCode = f[i++] || 0;
    const beams = [];
    for (let k = 0; k < beamCount; k++) {
      beams.push({
        ox: f[i++],
        oy: f[i++],
        oz: f[i++],
        tx: f[i++],
        ty: f[i++],
        tz: f[i++],
      });
    }
    const hasBoss = f[i++] || 0;
    const boss = hasBoss ? { x: f[i++], y: f[i++], z: f[i++] } : null;
    const nO = f[i++] || 0;
    const obstacles = [];
    for (let k = 0; k < nO; k++) {
      obstacles.push({
        kind: obsKindList[f[i++]] ?? 'obstacle',
        x: f[i++],
        y: f[i++],
        z: f[i++],
        spanX: f[i++],
        deckY: f[i++],
        halfZ: f[i++],
      });
    }
    const q = new THREE.Quaternion(f[11], f[12], f[13], f[14]);
    frames.push({
      t: f[0],
      phase: f[1],
      speed: f[2],
      scrollZ: f[3],
      floorY: f[4],
      ship: { x: f[5], y: f[6], z: f[7] },
      cam: { cx: f[8], cy: f[9], cz: f[10], q, qInv: q.clone().invert(), focal: f[15] },
      bossSub: f[16],
      enemies,
      bolts,
      rings,
      beamCode,
      beams,
      boss,
      obstacles,
    });
  }
  return frames;
}

let _filmCam = null;
let _projVec = null;

function fovRadFor(focal, aspect = 16 / 9) {
  if (!_filmCam) _filmCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
  _filmCam.aspect = aspect;
  _filmCam.setFocalLength(focal || 20);
  return (_filmCam.fov * Math.PI) / 180;
}

/** Projects a world point into either floor-relative maneuver plane [-1,1]^2 or camera NDC. */
export function projectPoint(px, py, pz, frame, repere, bindings, aspect = 16 / 9) {
  if (repere === 'plane') {
    const localY = py - (frame.floorY || 0);
    return {
      nx: (px - bindings.cx) / bindings.w2,
      ny: (localY - bindings.cy) / bindings.h2,
    };
  }
  if (!_projVec) _projVec = new THREE.Vector3();
  _projVec.set(px - frame.cam.cx, py - frame.cam.cy, pz - frame.cam.cz).applyQuaternion(frame.cam.qInv);
  const z = -_projVec.z;
  if (z < 0.5) return null;
  const tanV = Math.tan(fovRadFor(frame.cam.focal, aspect) / 2);
  const tanH = tanV * aspect;
  return { nx: _projVec.x / z / tanH, ny: _projVec.y / z / tanV };
}

function stampCellCircle(dens, collOcc, Rx, Ry, Rt, cellT, nx, ny, t, radiusN, weight, markColl) {
  const k = Math.floor(t / cellT);
  if (k < 0 || k >= Rt || nx < -1 || nx > 1 || ny < -1 || ny > 1) return;
  const cellX = 2 / Rx;
  const cellY = 2 / Ry;
  const cx = Math.floor(((nx + 1) / 2) * Rx);
  const cy = Math.floor(((ny + 1) / 2) * Ry);
  const rx = Math.max(0, Math.round(radiusN / cellX));
  const ry = Math.max(0, Math.round(radiusN / cellY));
  for (let dx = -rx; dx <= rx; dx++) {
    for (let dy = -ry; dy <= ry; dy++) {
      const gx = cx + dx;
      const gy = cy + dy;
      if (gx < 0 || gx >= Rx || gy < 0 || gy >= Ry) continue;
      const u = dx / Math.max(0.5, rx);
      const v = dy / Math.max(0.5, ry);
      if (u * u + v * v > 1.2) continue;
      const idx = (k * Ry + gy) * Rx + gx;
      if (weight > 0) dens[idx] = Math.min(250, dens[idx] + weight);
      if (markColl && collOcc) collOcc[idx] = 1;
    }
  }
}

/** Emits exact world-space AABBs matching src/physics/geometry.js:forEachObstacleHitbox (SSOT). */
export function getObstacleBoxes(o, bindings) {
  const isPortal = o.kind === 'oilrig' || o.kind === 'bridge' || o.kind === 'junglearch';
  const sc = isPortal ? (o.kind === 'oilrig' ? (bindings.oilrigScale ?? 1.32) : 1) : o.spanX || 1;
  const ud =
    o.kind === 'oilrig'
      ? { legSpanX: o.spanX, deckY: o.deckY, legSpanZ: o.halfZ }
      : isPortal
        ? { pierSpanX: o.spanX, deckY: o.deckY, deckHalfZ: o.halfZ }
        : o.kind === 'seastack' || o.kind === 'butte'
          ? { height: o.deckY, radius: o.halfZ }
          : o.kind === 'raft'
            ? { isPirogue: Boolean(o.deckY) }
            : { height: o.deckY };
  const rotY = isPortal || o.kind === 'seastack' || o.kind === 'butte' ? 0 : o.halfZ || 0;
  const proxy = {
    kind: o.kind,
    currPos: { x: o.x, y: o.y, z: o.z },
    mesh: { scale: { x: sc }, rotation: { y: rotY }, userData: ud },
  };
  const boxes = [];
  let idx = 0;
  forEachObstacleHitbox(proxy, (cx, cy, cz, hx, hy, hz, dmg, boxRotY = 0) => {
    const absC = Math.abs(Math.cos(boxRotY));
    const absS = Math.abs(Math.sin(boxRotY));
    const ex = boxRotY ? hx * absC + hz * absS : hx;
    const ez = boxRotY ? hx * absS + hz * absC : hz;
    const part =
      o.kind === 'oilrig'
        ? idx === 0
          ? 'deck'
          : 'leg'
        : isPortal
          ? idx === 0
            ? 'deck'
            : idx <= 2
              ? 'pier'
              : 'pylon'
          : `${o.kind}_${idx}`;
    boxes.push({ part, cx, cy, cz, hx: ex, hy, hz: ez, dmg });
    idx++;
  });
  return boxes;
}

function stampAabbBox(dens, collOcc, Rx, Ry, Rt, cellT, fr, box, repere, bindings, weight, markColl) {
  const k = Math.floor(fr.t / cellT);
  if (k < 0 || k >= Rt) return;
  let nx0, nx1, ny0, ny1;
  if (repere === 'plane') {
    const floorY = fr.floorY || 0;
    nx0 = (box.cx - box.hx - bindings.cx) / bindings.w2;
    nx1 = (box.cx + box.hx - bindings.cx) / bindings.w2;
    ny0 = (box.cy - box.hy - floorY - bindings.cy) / bindings.h2;
    ny1 = (box.cy + box.hy - floorY - bindings.cy) / bindings.h2;
  } else {
    const zProj = Math.min(-0.8, box.cz);
    const pMin = projectPoint(box.cx - box.hx, box.cy - box.hy, zProj, fr, repere, bindings);
    const pMax = projectPoint(box.cx + box.hx, box.cy + box.hy, zProj, fr, repere, bindings);
    if (!pMin || !pMax) return;
    nx0 = Math.min(pMin.nx, pMax.nx);
    nx1 = Math.max(pMin.nx, pMax.nx);
    ny0 = Math.min(pMin.ny, pMax.ny);
    ny1 = Math.max(pMin.ny, pMax.ny);
  }
  if (nx1 < -1 || nx0 > 1 || ny1 < -1 || ny0 > 1) return;
  const gx0 = Math.max(0, Math.floor(((Math.max(-1, nx0) + 1) / 2) * Rx));
  const gx1 = Math.min(Rx - 1, Math.floor(((Math.min(1, nx1) + 1) / 2) * Rx));
  const gy0 = Math.max(0, Math.floor(((Math.max(-1, ny0) + 1) / 2) * Ry));
  const gy1 = Math.min(Ry - 1, Math.floor(((Math.min(1, ny1) + 1) / 2) * Ry));
  const sliceOff = k * Rx * Ry;
  for (let gy = gy0; gy <= gy1; gy++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const idx = sliceOff + gy * Rx + gx;
      if (weight > 0) dens[idx] = Math.min(250, dens[idx] + weight);
      if (markColl && collOcc) collOcc[idx] = 1;
    }
  }
}

function stampFrameBeams(dens, collOcc, Rx, Ry, Rt, cellT, fr, repere, bindings, isSerp) {
  if (fr.beamCode !== 2 || !fr.beams.length) return;
  const wBeam = Math.max(1, Math.ceil(bindings.beamDamage / bindings.dangerUnit));
  const hitR = Math.sqrt(isSerp ? bindings.beamR2Serp : bindings.beamR2);
  const shipCz = bindings.shipObb?.cz ?? -0.97;
  const shipHz = bindings.shipObb?.hz ?? 2.77;
  const rayLen = bindings.beamRayLength ?? 160;

  for (const bm of fr.beams) {
    const dx = bm.tx - bm.ox;
    const dy = bm.ty - bm.oy;
    const dz = bm.tz - bm.oz;
    const len = Math.hypot(dx, dy, dz) || 1;
    const ex = bm.ox + (dx / len) * rayLen;
    const ey = bm.oy + (dy / len) * rayLen;
    const ez = bm.oz + (dz / len) * rayLen;

    const s = projectPoint(bm.ox, bm.oy, bm.oz, fr, repere, bindings);
    const e = projectPoint(bm.tx, bm.ty, bm.tz, fr, repere, bindings);
    if (s && e) {
      const rN = repere === 'plane' ? hitR / bindings.w2 : Math.max(0.05, hitR / Math.max(4, fr.cam.cz - bm.tz));
      for (let i = 0; i <= 14; i++) {
        const u = i / 14;
        stampCellCircle(
          dens,
          null,
          Rx,
          Ry,
          Rt,
          cellT,
          s.nx + (e.nx - s.nx) * u,
          s.ny + (e.ny - s.ny) * u,
          fr.t,
          rN,
          wBeam,
          false
        );
      }
    }

    if (repere === 'ndc') {
      if (s && e) {
        const rN = Math.max(0.05, hitR / Math.max(4, fr.cam.cz - bm.tz));
        for (let i = 0; i <= 14; i++) {
          const u = i / 14;
          stampCellCircle(
            dens,
            collOcc,
            Rx,
            Ry,
            Rt,
            cellT,
            s.nx + (e.nx - s.nx) * u,
            s.ny + (e.ny - s.ny) * u,
            fr.t,
            rN,
            0,
            true
          );
        }
      }
      continue;
    }

    const zMin = Math.min(bm.oz, ez);
    const zMax = Math.max(bm.oz, ez);
    if (zMax < shipCz - shipHz || zMin > shipCz + shipHz) continue;
    const tPlane = Math.abs(ez - bm.oz) > 1e-4 ? Math.min(1, Math.max(0, (shipCz - bm.oz) / (ez - bm.oz))) : 0;
    const hx = bm.ox + (ex - bm.ox) * tPlane;
    const hy = bm.oy + (ey - bm.oy) * tPlane;
    const p = projectPoint(hx, hy, shipCz, fr, repere, bindings);
    if (p) stampCellCircle(dens, collOcc, Rx, Ry, Rt, cellT, p.nx, p.ny, fr.t, hitR / bindings.w2, 0, true);
  }
}

function stampObstaclePortal(dens, collOcc, Rx, Ry, Rt, cellT, fr, o, repere, bindings, sweepPad) {
  const shipCz = bindings.shipObb?.cz ?? -0.97;
  const shipHz = bindings.shipObb?.hz ?? 2.77;
  const boxes = getObstacleBoxes(o, bindings);
  for (const box of boxes) {
    if (Math.abs(box.cz - shipCz) > box.hz + shipHz + sweepPad) continue;
    const w = Math.max(1, Math.ceil(box.dmg / bindings.dangerUnit));
    stampAabbBox(dens, collOcc, Rx, Ry, Rt, cellT, fr, box, repere, bindings, w, true);
  }
}

/** Computes voxel danger grid, player-plane collision occupancy, pacing, eroded safe-spots, and flood-fill wall metrics. */
export function computeSt4dGrid(frames, repere, bindings, isSerp = false, tauSafe = 8) {
  const Rx = ST4D_VIEW.gridRx;
  const Ry = ST4D_VIEW.gridRy;
  const runT = frames[frames.length - 1]?.t || 1;
  const Rt = Math.max(8, Math.ceil(runT / bindings.sliceDt));
  const cellT = runT / Rt;
  const dens = new Float32Array(Rx * Ry * Rt);
  const collOcc = new Uint8Array(Rx * Ry * Rt);
  const ramW = Math.max(1, Math.ceil(bindings.shipRamDamage / bindings.dangerUnit));
  const shipCz = bindings.shipObb?.cz ?? -0.97;
  const shipHz = bindings.shipObb?.hz ?? 2.77;
  const sampleDt = frames.length > 1 ? runT / (frames.length - 1) : 0.05;

  for (const fr of frames) {
    const sweepPad = fr.speed * sampleDt * 0.55;
    for (const e of fr.enemies) {
      const inPlaneZ = repere === 'ndc' || Math.abs(e.z - shipCz) <= shipHz + e.r + sweepPad;
      if (!(e.flags & 1) && !inPlaneZ) continue;
      const p = projectPoint(e.x, e.y, e.z, fr, repere, bindings);
      if (!p) continue;
      const rN = repere === 'plane' ? e.r / bindings.w2 : Math.max(0.04, e.r / Math.max(4, fr.cam.cz - e.z));
      stampCellCircle(dens, collOcc, Rx, Ry, Rt, cellT, p.nx, p.ny, fr.t, rN, ramW, inPlaneZ);
    }
    for (const b of fr.bolts) {
      if (b.fp) continue;
      const p = projectPoint(b.x, b.y, b.z, fr, repere, bindings);
      if (!p) continue;
      const rN =
        repere === 'plane'
          ? bindings.boltVsPlayer / bindings.w2
          : Math.max(0.03, bindings.boltVsPlayer / Math.max(4, fr.cam.cz - b.z));
      const dz = Math.abs(b.vz) * sampleDt * 0.55 + bindings.boltVsPlayer;
      const inPlaneZ = repere === 'ndc' || Math.abs(b.z - shipCz) <= shipHz + dz;
      stampCellCircle(
        dens,
        collOcc,
        Rx,
        Ry,
        Rt,
        cellT,
        p.nx,
        p.ny,
        fr.t,
        rN,
        Math.max(1, Math.ceil(b.dmg / bindings.dangerUnit)),
        inPlaneZ
      );
    }
    if (fr.boss && Math.abs(fr.boss.z - shipCz) <= shipHz + 3.2) {
      const bp = projectPoint(fr.boss.x, fr.boss.y, fr.boss.z, fr, repere, bindings);
      if (bp) stampCellCircle(dens, collOcc, Rx, Ry, Rt, cellT, bp.nx, bp.ny, fr.t, 3.2 / bindings.w2, 0, true);
    }
    for (const o of fr.obstacles || []) {
      stampObstaclePortal(dens, collOcc, Rx, Ry, Rt, cellT, fr, o, repere, bindings, sweepPad);
    }
    stampFrameBeams(dens, collOcc, Rx, Ry, Rt, cellT, fr, repere, bindings, isSerp);
  }

  const pacing = computePacing(dens, Rx, Ry, Rt);
  const { safes, safeField } = computeErodedSafeData(collOcc, Rx, Ry, Rt, cellT, tauSafe, bindings);
  const unfair = computeUnfairSlices(collOcc, Rx, Ry, Rt, bindings);
  return { dens, safeField, Rx, Ry, Rt, runT, cellT, pacing, safes, unfair };
}

function computePacing(dens, Rx, Ry, Rt) {
  const pacing = new Float32Array(Rt);
  const stride = Rx * Ry;
  for (let k = 0; k < Rt; k++) {
    let s = 0;
    for (let idx = k * stride; idx < (k + 1) * stride; idx++) s += dens[idx];
    pacing[k] = s;
  }
  return pacing;
}

function computeObbCellOffsets(Rx, Ry, bindings) {
  const obb = bindings.shipObb || { cx: 0, cy: 0.41, hx: 3.59, hy: 0.8 };
  const cellX = (2 * bindings.w2) / Rx;
  const cellY = (2 * bindings.h2) / Ry;
  const dxMax = Math.max(1, Math.round(obb.hx / cellX));
  // OBB spans [shipPos.y + cy - hy, shipPos.y + cy + hy], so hazard at j blocks shipPos.y in [j - (cy + hy), j + (hy - cy)]
  const dyMin = -Math.max(0, Math.round((obb.cy + obb.hy) / cellY));
  const dyMax = Math.max(0, Math.round((obb.hy - obb.cy) / cellY));
  return { dxMin: -dxMax, dxMax, dyMin, dyMax };
}

function dilateObbSlice(occ, srcOffset, Rx, Ry, offs, out, dstOffset = 0) {
  const sliceSize = Rx * Ry;
  out.fill(0, dstOffset, dstOffset + sliceSize);
  let any = false;
  for (let j = 0; j < Ry; j++) {
    for (let i = 0; i < Rx; i++) {
      if (!occ[srcOffset + j * Rx + i]) continue;
      any = true;
      for (let dy = offs.dyMin; dy <= offs.dyMax; dy++) {
        const gj = j + dy;
        if (gj < 0 || gj >= Ry) continue;
        for (let dx = offs.dxMin; dx <= offs.dxMax; dx++) {
          const gi = i + dx;
          if (gi >= 0 && gi < Rx) out[dstOffset + gj * Rx + gi] = 1;
        }
      }
    }
  }
  return any;
}

function computeErodedSafeData(collOcc, Rx, Ry, Rt, cellT, tauSafe, bindings) {
  const offs = computeObbCellOffsets(Rx, Ry, bindings);
  const sliceSize = Rx * Ry;
  const dilVol = new Uint8Array(sliceSize * Rt);
  for (let k = 0; k < Rt; k++) {
    dilateObbSlice(collOcc, k * sliceSize, Rx, Ry, offs, dilVol, k * sliceSize);
  }

  const minSteps = Math.max(1, Math.ceil(tauSafe / cellT));
  const safeField = new Float32Array(sliceSize * Rt);
  const safes = [];

  for (let j = 0; j < Ry; j++) {
    for (let i = 0; i < Rx; i++) {
      let best = 0;
      let bestStart = 0;
      let cur = 0;
      let start = 0;
      for (let k = 0; k <= Rt; k++) {
        const free = k < Rt && dilVol[k * sliceSize + j * Rx + i] === 0;
        if (free) {
          if (cur === 0) start = k;
          cur++;
          continue;
        }
        if (cur >= minSteps) {
          for (let kk = start; kk < k; kk++) {
            safeField[kk * sliceSize + j * Rx + i] = 1;
          }
        }
        if (cur > best) {
          best = cur;
          bestStart = start;
        }
        cur = 0;
      }
      const dur = best * cellT;
      if (dur >= tauSafe) safes.push({ i, j, k0: bestStart, k1: bestStart + best, dur });
    }
  }
  safes.sort((a, b) => b.dur - a.dur);
  return { safes, safeField };
}

function largestFreeComponent(dil, Rx, Ry) {
  const seen = new Uint8Array(Rx * Ry);
  let bestArea = 0;
  const stack = [];
  for (let p0 = 0; p0 < Rx * Ry; p0++) {
    if (dil[p0] || seen[p0]) continue;
    stack.length = 0;
    stack.push(p0);
    seen[p0] = 1;
    let area = 0;
    while (stack.length) {
      const p = stack.pop();
      area++;
      const i = p % Rx;
      const j = (p / Rx) | 0;
      if (i > 0 && !dil[p - 1] && !seen[p - 1]) {
        seen[p - 1] = 1;
        stack.push(p - 1);
      }
      if (i < Rx - 1 && !dil[p + 1] && !seen[p + 1]) {
        seen[p + 1] = 1;
        stack.push(p + 1);
      }
      if (j > 0 && !dil[p - Rx] && !seen[p - Rx]) {
        seen[p - Rx] = 1;
        stack.push(p - Rx);
      }
      if (j < Ry - 1 && !dil[p + Rx] && !seen[p + Rx]) {
        seen[p + Rx] = 1;
        stack.push(p + Rx);
      }
    }
    if (area > bestArea) bestArea = area;
  }
  return bestArea;
}

function computeUnfairSlices(collOcc, Rx, Ry, Rt, bindings) {
  const offs = computeObbCellOffsets(Rx, Ry, bindings);
  const unfair = [];
  const sliceSize = Rx * Ry;
  const dil = new Uint8Array(sliceSize);
  for (let k = 0; k < Rt; k++) {
    const any = dilateObbSlice(collOcc, k * sliceSize, Rx, Ry, offs, dil, 0);
    unfair.push({ k, freeFrac: any ? largestFreeComponent(dil, Rx, Ry) / sliceSize : 1 });
  }
  return unfair;
}
