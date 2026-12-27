/**
 * Headless bootstrap for the real Iron Bastion simulation (Sectors 1, 2, 3).
 *
 * Instantiates state, kinematics, camera rig, arenas, scenery, and all 3 bosses
 * without WebGLRenderer or Web Audio. Zero gameplay constants are duplicated here.
 */
import * as THREE from 'three';
import { installDeterministicRng } from '../../src/core/rng.js';
import { createWorldArenas } from '../../src/entities/worldArenas.js';
import { createGameState } from '../../src/gameplay/state.js';
import { createArwingRig } from '../../src/entities/ArwingRig.js';
import { SHIP_HITBOX_PARTS } from '../../src/physics/entityHitboxes.js';
import { spawnCorridorScenery, createSpeedLines } from '../../src/entities/scenery.js';
import { spawnCanyonScenery } from '../../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../../src/entities/AmazonBoaBoss.js';
import { createSimulation } from '../../src/gameplay/physics.js';

function dummyTexture() {
  const tex = new THREE.DataTexture(new Uint8Array(16 * 4).fill(200), 4, 4);
  tex.needsUpdate = true;
  return tex;
}

function materialProxy() {
  const cache = new Map();
  return new Proxy(
    {},
    {
      get(_t, key) {
        if (typeof key !== 'string') return undefined;
        if (!cache.has(key)) cache.set(key, new THREE.MeshBasicMaterial({ name: `st4d-${key}` }));
        return cache.get(key);
      },
    }
  );
}

/** Installs a deterministic mulberry32 PRNG on Math.random for reproducible replays. */
export function seedMathRandom(seed = 0xc0ffee) {
  let s = seed >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a complete headless Iron Bastion simulation instance (Sectors 1, 2, 3).
 * @param {object} [opts]
 * @param {number} [opts.aspect=16/9] Camera aspect ratio.
 * @param {number} [opts.seed=0xc0ffee] Deterministic PRNG seed.
 */
export function createHeadlessGame({
  aspect = 16 / 9,
  seed = 0xc0ffee,
  settings = null,
  extraSceneryLists = null,
} = {}) {
  seedMathRandom(seed);

  const { state, kin, keys } = createGameState();
  installDeterministicRng(state, seed);
  const scene = new THREE.Scene();
  const dynamicGroup = new THREE.Group();
  scene.add(dynamicGroup);

  const mats = materialProxy();
  const textures = { venomMap: dummyTexture(), armorMap: dummyTexture() };

  const arwing = createArwingRig({ arwingWhiteMap: dummyTexture(), arwingBlueMap: dummyTexture() });
  arwing.hitboxParts = SHIP_HITBOX_PARTS;
  const arwingRoot = arwing.shipRoot || arwing.root || arwing.group;
  if (arwingRoot) scene.add(arwingRoot);

  const boss = createIronBastionBoss(mats);
  const canyonBoss = createCanyonGoliathBoss(mats);
  const boaBoss = createAmazonBoaBoss(mats);
  scene.add(boss.root, canyonBoss.root, boaBoss.root);

  const sceneryList = spawnCorridorScenery(dynamicGroup, mats);
  const canyonSceneryList = spawnCanyonScenery(dynamicGroup, mats);
  const jungleSceneryList = spawnJungleScenery(dynamicGroup, mats);
  const speedLines = createSpeedLines(scene, 16);
  const arenas = createWorldArenas(dynamicGroup, textures);

  const camera = new THREE.PerspectiveCamera(61.9, aspect, 0.3, 620);
  camera.setFocalLength(20);
  camera.position.set(0, 8.8, 13.5);

  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };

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
    extraSceneryLists,
    camera,
    orbitControls,
    settings,
  });

  return {
    scene,
    state,
    kin,
    keys,
    sim,
    arenas,
    camera,
    arwing,
    boss,
    canyonBoss,
    boaBoss,
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    extraSceneryLists,
    dynamicGroup,
    mats,
    speedLines,
  };
}

/**
 * Configures an immortal neutral probe ship (player weapons/roll/nova disabled)
 * so replays capture pure game-generated pressure across all sectors.
 */
export function installProbeShip(state) {
  state.autoFire = false;
  state.fireHeld = false;
  state.rmbHeld = false;
  return () => {
    state.shield = 100;
    state.trauma = 0;
    state.traumaTime = 0;
  };
}
