#!/usr/bin/env node
// @ts-check
/**
 * Deterministic 60 Hz ISO Reference Track Baker for Blender Studio Cinematics.
 * Reproduces `debugClock.loadPreset('s*_boss_entry')` across ticks `0..318` using
 * the real game simulation, boss rigs, camera director, and `applyInterpolatedTransforms`.
 *
 * Usage:
 *   node scripts/bake_cinematics_iso_tracks.mjs          # bake/overwrite JSON tracks
 *   node scripts/bake_cinematics_iso_tracks.mjs --check  # verify byte-for-byte parity
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as THREE from 'three';
import { FIXED_DT } from '../src/core/math.js';
import { ARWING_SCALE } from '../src/core/worldSpecs.js';
import { installDeterministicRng, clearDeterministicRng } from '../src/core/rng.js';
import { createGameState } from '../src/gameplay/state.js';
import { createSimulation } from '../src/gameplay/physics.js';
import { createOutbox } from '../src/core/outbox.js';
import { SHIP_HITBOX_PARTS } from '../src/physics/entityHitboxes.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { applyInterpolatedTransforms, restoreBossIngressVisuals } from '../src/graphics/sceneVisualSystems.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'assets/studio/cinematics/iso_tracks');

/** Matches `debugClock.js` preset initialization exactly. */
const PRESET_SEED = 0x5a0d0001;
const PRESET_INVULN_SEC = 9999;
const TOTAL_TICKS = 319; // ticks 0..318 (180 approach + 138 reveal)
const APPROACH_END_TICK = 180;
const REVEAL_END_TICK = 318;
const CAMERA_ASPECT = 16 / 9;
const CAMERA_LOOK_DIST = 40;
const GOLIATH_HULL_PIVOT_Y = 9.8;

const SECTOR_SPECS = Object.freeze([
  { sector: 1, key: 's1', presetId: 's1_boss_entry', biomeMix: 0, jungleMix: 0, bossKey: 'boss' },
  { sector: 2, key: 's2', presetId: 's2_boss_entry', biomeMix: 1, jungleMix: 0, bossKey: 'canyonBoss' },
  { sector: 3, key: 's3', presetId: 's3_boss_entry', biomeMix: 0, jungleMix: 1, bossKey: 'boaBoss' },
]);

const _forward = new THREE.Vector3();
const _target = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _mat = new THREE.Matrix4();
const _invRoot = new THREE.Matrix4();
const _goliathOffset = new THREE.Matrix4().makeTranslation(0, -GOLIATH_HULL_PIVOT_Y, 0);

/** Minimal headless DOM canvas stub for procedural builders referencing `document.createElement('canvas')`. */
function ensureHeadlessDom() {
  if (typeof globalThis.document !== 'undefined') return;
  const noop = () => {};
  const ctx = new Proxy(
    {
      canvas: { width: 64, height: 64 },
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      measureText: () => ({ width: 8 }),
    },
    { get: (t, k) => (k in t ? t[k] : noop) }
  );
  /** @type {any} */ (globalThis).document = {
    createElement: () => ({ width: 64, height: 64, getContext: () => ctx }),
  };
}

/** Rounds a finite number to 4 decimals without `-0`. */
function r4(v) {
  if (!Number.isFinite(v)) return 0;
  const n = Number(v.toFixed(4));
  return Object.is(n, -0) ? 0 : n;
}

/** Builds an isolated headless simulation world identical to runtime boot defaults. */
function createHeadlessWorld() {
  ensureHeadlessDom();
  const scene = new THREE.Scene();
  const tex = createNullTextures();
  const mats = createMaterialLibrary(tex);
  const arwing = createArwingRig(tex, { preset: 'HIGH' });
  arwing.shipRoot.scale.setScalar(ARWING_SCALE);
  arwing.hitboxParts = SHIP_HITBOX_PARTS;
  arwing.shipRoot.position.set(0, 6.5, 0);
  scene.add(arwing.shipRoot);

  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  for (const b of [boss, canyonBoss, boaBoss]) {
    b.root.visible = false;
    scene.add(b.root);
  }

  const dynGroup = new THREE.Group();
  scene.add(dynGroup);
  const sceneryList = spawnCorridorScenery(dynGroup, mats);
  const canyonSceneryList = spawnCanyonScenery(dynGroup, mats);
  const jungleSceneryList = spawnJungleScenery(dynGroup, mats);
  const arenas = createWorldArenas(dynGroup, tex, { deferSectors: false });
  const camera = new THREE.PerspectiveCamera(61.9, CAMERA_ASPECT, 0.3, 620);
  camera.setFocalLength(20);
  camera.userData._appliedFocal = 20;
  camera.userData._appliedAspect = CAMERA_ASPECT;
  camera.position.set(0, 8.8, 13.5);
  const orbitControls = { enabled: false, update() {} };

  const { state, kin, keys } = createGameState();
  const outbox = createOutbox(256);
  const sim = createSimulation({
    state,
    kin,
    keys,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    camera,
    orbitControls,
    outbox,
    settings: null,
    resolveLocationHash: () => '',
  });
  return {
    state,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    camera,
    orbitControls,
    outbox,
    sim,
  };
}

/** Captures boss world transform tuned to each `.blend` file's baked pivot convention. */
function captureBossPose(spec, activeBoss) {
  activeBoss.root.updateMatrixWorld(true);
  if (spec.sector === 1) {
    activeBoss.carrierHull.matrixWorld.decompose(_pos, _quat, _scale);
    _euler.setFromQuaternion(_quat, 'XYZ');
    return [r4(_pos.x), r4(_pos.y), r4(_pos.z), r4(_euler.x), r4(_euler.y), r4(_euler.z)];
  }
  if (spec.sector === 2) {
    // `canyon_goliath.blend` bakes `carrierHull`'s rest Y=9.8 offset into its vertices.
    _mat.multiplyMatrices(activeBoss.carrierHull.matrixWorld, _goliathOffset);
    _mat.decompose(_pos, _quat, _scale);
    _euler.setFromQuaternion(_quat, 'XYZ');
    return [r4(_pos.x), r4(_pos.y), r4(_pos.z), r4(_euler.x), r4(_euler.y), r4(_euler.z)];
  }
  const rp = activeBoss.root.position;
  const rr = activeBoss.root.rotation;
  return [r4(rp.x), r4(rp.y), r4(rp.z), r4(rr.x), r4(rr.y), r4(rr.z)];
}

/** Captures articulated Mecha-Boa head + 16 spine segment transforms relative to `boaBoss.root`. */
function captureBoaRigPose(boaBoss) {
  boaBoss.root.updateMatrixWorld(true);
  _invRoot.copy(boaBoss.root.matrixWorld).invert();

  _mat.multiplyMatrices(_invRoot, boaBoss.headGroup.matrixWorld);
  _mat.decompose(_pos, _quat, _scale);
  const boaHead = [r4(_pos.x), r4(_pos.y), r4(_pos.z), r4(_quat.x), r4(_quat.y), r4(_quat.z), r4(_quat.w)];

  const boaSegs = boaBoss.spineSegments.map((seg) => {
    _mat.multiplyMatrices(_invRoot, seg.group.matrixWorld);
    _mat.decompose(_pos, _quat, _scale);
    const g = r4(seg.girth);
    return [r4(_pos.x), r4(_pos.y), r4(_pos.z), r4(_quat.x), r4(_quat.y), r4(_quat.z), r4(_quat.w), g, g, 1];
  });
  return { boaHead, boaSegs };
}

/** Captures one deterministic frame matching WebGL2's rendered camera, Arwing, and boss poses. */
function captureFrame(spec, world, activeBoss) {
  const { camera, kin, arwing } = world;
  camera.updateMatrixWorld(true);
  _forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
  _target.copy(camera.position).addScaledVector(_forward, CAMERA_LOOK_DIST);

  const rollRad = kin.camRoll || 0;
  const cam = [
    r4(camera.position.x),
    r4(camera.position.y),
    r4(camera.position.z),
    r4(_target.x),
    r4(_target.y),
    r4(_target.z),
    r4(camera.fov),
    r4(rollRad),
  ];
  const sr = arwing.shipRoot.rotation;
  const arwingPose = [r4(kin.shipPos.x), r4(kin.shipPos.y), r4(kin.shipPos.z), r4(sr.x), r4(sr.y), r4(sr.z)];
  const bossPose = captureBossPose(spec, activeBoss);
  const bossScale = r4(activeBoss.root.scale.x || 1);
  /** @type {Record<string, any>} */
  const frame = { cam, arwing: arwingPose, boss: bossPose, ...(bossScale !== 1 ? { bossScale } : {}) };
  if (spec.sector === 3) Object.assign(frame, captureBoaRigPose(activeBoss));
  return frame;
}

/** Steps one sector's `s*_boss_entry` preset across ticks `0..318` and returns baked frames. */
export function bakeSectorTicks(spec) {
  const world = createHeadlessWorld();
  const {
    state,
    kin,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    arenas,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    camera,
    orbitControls,
    outbox,
    sim,
  } = world;
  const activeBoss = world[spec.bossKey];

  installDeterministicRng(state, PRESET_SEED);
  try {
    state.invulnTimer = PRESET_INVULN_SEC;
    sim.startBossReveal(spec.sector);
    state.biomeMix = spec.biomeMix;
    state.jungleMix = spec.jungleMix;
    state.invulnTimer = PRESET_INVULN_SEC;
    state.phaseInvulnTimer = 0;
    outbox.flush?.();

    const interpArgs = {
      alpha: 1.0,
      liveTime: 0,
      renderDt: FIXED_DT,
      state,
      kin,
      arwing,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      renderCamera: camera,
      orbitControls,
      sceneryList,
      canyonSceneryList,
      jungleSceneryList,
      speedLines: null,
      arenas,
      preset: 'HIGH',
    };

    const frames = [];
    for (let tick = 0; tick < TOTAL_TICKS; tick++) {
      if (tick > 0) {
        restoreBossIngressVisuals(boss, canyonBoss, boaBoss);
        sim.syncActiveBossMatrices();
        sim.savePrevState();
        sim.stepPhysics(FIXED_DT);
      }
      interpArgs.liveTime = state.simTime || 0;
      applyInterpolatedTransforms(interpArgs);
      frames.push(captureFrame(spec, world, activeBoss));
    }
    return frames;
  } finally {
    clearDeterministicRng(state);
  }
}

/** Builds approach (`0..180`) and reveal (`180..318`) ISO track payloads for one sector. */
function buildSectorTrackPayloads(spec) {
  const allFrames = bakeSectorTicks(spec);
  const approach = {
    schemaVersion: 1,
    id: `${spec.key}_boss_approach`,
    sector: spec.sector,
    fsmState: 'BOSS_APPROACH',
    fps: 60,
    frameStart: 0,
    frameEnd: APPROACH_END_TICK,
    baseFloor: 0,
    frames: allFrames.slice(0, APPROACH_END_TICK + 1),
  };
  const reveal = {
    schemaVersion: 1,
    id: `${spec.key}_boss_reveal`,
    sector: spec.sector,
    fsmState: 'BOSS_REVEAL',
    fps: 60,
    frameStart: 0,
    frameEnd: REVEAL_END_TICK - APPROACH_END_TICK,
    baseFloor: 0,
    frames: allFrames.slice(APPROACH_END_TICK, REVEAL_END_TICK + 1),
  };
  return [approach, reveal];
}

/** Serializes a track payload deterministically (compact single-line per frame for low diff noise). */
function serializeTrack(track) {
  const header = JSON.stringify({
    schemaVersion: track.schemaVersion,
    id: track.id,
    sector: track.sector,
    fsmState: track.fsmState,
    fps: track.fps,
    frameStart: track.frameStart,
    frameEnd: track.frameEnd,
    baseFloor: track.baseFloor,
  }).slice(0, -1);
  const frameLines = track.frames.map((f) => `    ${JSON.stringify(f)}`).join(',\n');
  return `${header},"frames":[\n${frameLines}\n]}\n`;
}

/** Writes file atomically using temp file + rename. */
function writeAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function persistOrCheckTrack(filePath, content, checkOnly) {
  if (checkOnly) {
    const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    if (current !== content) {
      throw new Error(`ISO track drift detected: ${path.relative(REPO_ROOT, filePath)}`);
    }
    return;
  }
  writeAtomic(filePath, content);
}

/** Generates (or verifies with `--check`) all 6 ISO boss reference tracks. */
export function bakeAllIsoTracks({ outDir = DEFAULT_OUT_DIR, checkOnly = false } = {}) {
  if (!checkOnly) fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  for (const spec of SECTOR_SPECS) {
    for (const track of buildSectorTrackPayloads(spec)) {
      const filePath = path.join(outDir, `${track.id}.json`);
      const content = serializeTrack(track);
      persistOrCheckTrack(filePath, content, checkOnly);
      results.push({ id: track.id, frames: track.frames.length, bytes: Buffer.byteLength(content), filePath });
    }
  }
  return results;
}

const isCli = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  const checkOnly = process.argv.includes('--check');
  const rows = bakeAllIsoTracks({ checkOnly });
  let totalBytes = 0;
  for (const r of rows) {
    totalBytes += r.bytes;
    console.log(
      `[iso-tracks] ${checkOnly ? 'OK' : 'WROTE'} ${r.id.padEnd(18)} ${String(r.frames).padStart(3)} frames, ${(r.bytes / 1024).toFixed(1).padStart(6)} KB`
    );
  }
  console.log(`[iso-tracks] TOTAL: ${rows.length} tracks, ${(totalBytes / 1024).toFixed(1)} KB`);
}
