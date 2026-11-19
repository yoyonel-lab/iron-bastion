import * as THREE from 'three';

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
    shipRamDamage: constants.hitboxes?.shipRamDamage?.value ?? 18,
    beamR2: constants.bossScans?.beamHitRadiusSquared?.standard ?? 9,
    beamR2Serp: constants.bossScans?.beamHitRadiusSquared?.serpentine ?? 7.5,
    enemyBoltDamage: boltDmg,
    dangerUnit: Math.max(1, boltDmg),
    beamDamage: constants.bossScans?.beamDamage?.value ?? 16,
    sliceDt: constants.derived?.gridSliceDt?.value ?? 8 * fixedDt,
    steerVx: constants.envelope?.steerSpeedX?.value ?? 20,
    steerVy: constants.envelope?.steerSpeedY?.value ?? 15,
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

function stampDensityCell(dens, Rx, Ry, Rt, cellT, nx, ny, t, radiusN, weight) {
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
      dens[idx] = Math.min(250, dens[idx] + weight);
    }
  }
}

function stampFrameBeams(dens, Rx, Ry, Rt, cellT, fr, repere, bindings, isSerp) {
  if (fr.beamCode !== 2 || !fr.beams.length) return;
  const wBeam = Math.max(1, Math.ceil(bindings.beamDamage / bindings.dangerUnit));
  const hitR = Math.sqrt(isSerp ? bindings.beamR2Serp : bindings.beamR2);
  for (const bm of fr.beams) {
    const s = projectPoint(bm.ox, bm.oy, bm.oz, fr, repere, bindings);
    const e = projectPoint(bm.tx, bm.ty, bm.tz, fr, repere, bindings);
    if (!s || !e) continue;
    const rN = repere === 'plane' ? hitR / bindings.w2 : Math.max(0.05, hitR / Math.max(4, fr.cam.cz - bm.tz));
    for (let i = 0; i <= 14; i++) {
      const u = i / 14;
      stampDensityCell(dens, Rx, Ry, Rt, cellT, s.nx + (e.nx - s.nx) * u, s.ny + (e.ny - s.ny) * u, fr.t, rN, wBeam);
    }
  }
}

function stampObstaclePortal(dens, Rx, Ry, Rt, cellT, fr, o, repere, bindings) {
  const obsCfg = bindings.obstacles || {};
  const isRig = o.kind === 'oilrig';
  const zTol = isRig ? obsCfg.oilrigSpanMargin?.marginZ ?? 1.4 : obsCfg.bridgeHalfZMargin?.value ?? 1.2;
  if (Math.abs(o.z) > o.halfZ + zTol) return;

  const deckDmg = isRig ? obsCfg.oilrigDeck?.damage ?? 16 : obsCfg.bridgeDeck?.damage ?? 16;
  const pierDmg = isRig ? obsCfg.oilrigLeg?.damage ?? 18 : obsCfg.bridgePier?.damage ?? 18;
  const wDeck = Math.max(1, Math.ceil(deckDmg / bindings.dangerUnit));
  const wPier = Math.max(1, Math.ceil(pierDmg / bindings.dangerUnit));
  const deckSpan = isRig ? o.spanX + (obsCfg.oilrigSpanMargin?.marginX ?? 1.4) : bindings.w2;
  const deckWorldY = o.y + o.deckY;

  for (let i = 0; i <= 10; i++) {
    const wx = o.x - deckSpan + (2 * deckSpan * i) / 10;
    const p = projectPoint(wx, deckWorldY, o.z, fr, repere, bindings);
    if (!p) continue;
    const rN = repere === 'plane' ? 1.8 / bindings.w2 : Math.max(0.05, 1.8 / Math.max(4, fr.cam.cz - o.z));
    stampDensityCell(dens, Rx, Ry, Rt, cellT, p.nx, p.ny, fr.t, rN, wDeck);
  }
  const pierMargin = isRig ? obsCfg.oilrigLeg?.marginX ?? 1.85 : obsCfg.bridgePier?.marginX ?? 2.2;
  for (const side of [-1, 1]) {
    const px = o.x + side * o.spanX;
    for (let i = 0; i <= 6; i++) {
      const wy = o.y + (o.deckY * i) / 6;
      const p = projectPoint(px, wy, o.z, fr, repere, bindings);
      if (!p) continue;
      const rN = repere === 'plane' ? pierMargin / bindings.w2 : Math.max(0.04, pierMargin / Math.max(4, fr.cam.cz - o.z));
      stampDensityCell(dens, Rx, Ry, Rt, cellT, p.nx, p.ny, fr.t, rN, wPier);
    }
  }
}

/** Computes voxel danger grid, pacing curve, persistent safe-spots, and dilated flood-fill wall metrics. */
export function computeSt4dGrid(frames, repere, bindings, isSerp = false, tauSafe = 8) {
  const Rx = ST4D_VIEW.gridRx;
  const Ry = ST4D_VIEW.gridRy;
  const runT = frames[frames.length - 1]?.t || 1;
  const Rt = Math.max(8, Math.ceil(runT / bindings.sliceDt));
  const cellT = runT / Rt;
  const dens = new Float32Array(Rx * Ry * Rt);
  const ramW = Math.max(1, Math.ceil(bindings.shipRamDamage / bindings.dangerUnit));

  for (const fr of frames) {
    for (const e of fr.enemies) {
      if (!(e.flags & 1)) continue;
      const p = projectPoint(e.x, e.y, e.z, fr, repere, bindings);
      if (!p) continue;
      const rN = repere === 'plane' ? e.r / bindings.w2 : Math.max(0.04, e.r / Math.max(4, fr.cam.cz - e.z));
      stampDensityCell(dens, Rx, Ry, Rt, cellT, p.nx, p.ny, fr.t, rN, ramW);
    }
    for (const b of fr.bolts) {
      if (b.fp) continue;
      const p = projectPoint(b.x, b.y, b.z, fr, repere, bindings);
      if (!p) continue;
      const rN =
        repere === 'plane'
          ? bindings.boltVsPlayer / bindings.w2
          : Math.max(0.03, bindings.boltVsPlayer / Math.max(4, fr.cam.cz - b.z));
      stampDensityCell(dens, Rx, Ry, Rt, cellT, p.nx, p.ny, fr.t, rN, Math.max(1, Math.ceil(b.dmg / bindings.dangerUnit)));
    }
    for (const o of fr.obstacles || []) {
      stampObstaclePortal(dens, Rx, Ry, Rt, cellT, fr, o, repere, bindings);
    }
    stampFrameBeams(dens, Rx, Ry, Rt, cellT, fr, repere, bindings, isSerp);
  }

  const pacing = computePacing(dens, Rx, Ry, Rt);
  const safes = computeSafeColumns(dens, Rx, Ry, Rt, cellT, tauSafe);
  const unfair = computeUnfairSlices(dens, Rx, Ry, Rt, bindings);
  return { dens, Rx, Ry, Rt, runT, cellT, pacing, safes, unfair };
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

function computeSafeColumns(dens, Rx, Ry, Rt, cellT, tauSafe) {
  const safes = [];
  for (let j = 0; j < Ry; j++) {
    for (let i = 0; i < Rx; i++) {
      let best = 0;
      let cur = 0;
      let start = 0;
      let bestStart = 0;
      for (let k = 0; k < Rt; k++) {
        if (dens[(k * Ry + j) * Rx + i] === 0) {
          if (cur === 0) start = k;
          cur++;
          if (cur > best) {
            best = cur;
            bestStart = start;
          }
        } else {
          cur = 0;
        }
      }
      const dur = best * cellT;
      if (dur >= tauSafe) safes.push({ i, j, k0: bestStart, k1: bestStart + best, dur });
    }
  }
  safes.sort((a, b) => b.dur - a.dur);
  return safes;
}

function dilateOccupied(occ, Rx, Ry, rc) {
  const dil = new Uint8Array(Rx * Ry);
  for (let j = 0; j < Ry; j++) {
    for (let i = 0; i < Rx; i++) {
      if (!occ[j * Rx + i]) continue;
      for (let dy = -rc; dy <= rc; dy++) {
        for (let dx = -rc; dx <= rc; dx++) {
          const gi = i + dx;
          const gj = j + dy;
          if (gi >= 0 && gi < Rx && gj >= 0 && gj < Ry && dx * dx + dy * dy <= rc * rc) {
            dil[gj * Rx + gi] = 1;
          }
        }
      }
    }
  }
  return dil;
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
      if (i > 0 && !dil[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (i < Rx - 1 && !dil[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (j > 0 && !dil[p - Rx] && !seen[p - Rx]) { seen[p - Rx] = 1; stack.push(p - Rx); }
      if (j < Ry - 1 && !dil[p + Rx] && !seen[p + Rx]) { seen[p + Rx] = 1; stack.push(p + Rx); }
    }
    if (area > bestArea) bestArea = area;
  }
  return bestArea;
}

function computeUnfairSlices(dens, Rx, Ry, Rt, bindings) {
  const shipR = bindings.boltVsPlayer / bindings.w2;
  const rc = Math.max(1, Math.round(shipR / (2 / Rx)));
  const unfair = [];
  const occ = new Uint8Array(Rx * Ry);
  const sliceSize = Rx * Ry;
  for (let k = 0; k < Rt; k++) {
    let any = 0;
    for (let p = 0; p < sliceSize; p++) {
      const occBit = dens[k * sliceSize + p] > 0 ? 1 : 0;
      occ[p] = occBit;
      any += occBit;
    }
    if (!any) {
      unfair.push({ k, freeFrac: 1 });
      continue;
    }
    const dil = dilateOccupied(occ, Rx, Ry, rc);
    unfair.push({ k, freeFrac: largestFreeComponent(dil, Rx, Ry) / sliceSize });
  }
  return unfair;
}
