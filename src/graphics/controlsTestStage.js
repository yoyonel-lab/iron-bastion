// @ts-check
import * as THREE from 'three';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';

const CAMERA_MODES = Object.freeze({
  chase: Object.freeze({ pos: [0, 1.75, 6.1], look: [0, 0.2, -3.6], fov: 40 }),
  hero: Object.freeze({ pos: [3.6, 1.95, 5.2], look: [0, 0.15, -0.8], fov: 36 }),
});
const STUDIO_LIGHTS = [
  [0xfff6ea, 2.45, 6, 9, 7],
  [0x66b8ff, 1.15, -7, 4, -5],
  [0x88e5ff, 1.35, 0, 5, -9],
];
const STUDIO_PANELS = [
  [0xfff3e0, 5, 8.5, 6],
  [0x52c8ff, -7, 4.5, -6],
];
const LASER_POOL_SIZE = 10;
const LASER_SPEED_MPS = 58;
const LASER_CULL_Z_M = -48;
const ROLL_DURATION = 0.44;
const NOVA_DURATION = 0.7;
const FIRE_COOLDOWN = 0.13;
const DEMO_DURATION = 0.72;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const approach = (cur, target, rate) => cur + (target - cur) * clamp(rate, 0, 1);

const SKY_VERT = `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const SKY_FRAG = `
varying vec3 vDir;
uniform float uBoost;
void main() {
  float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 deep = vec3(0.014, 0.032, 0.075);
  vec3 mid = vec3(0.035, 0.105, 0.215);
  vec3 horizon = vec3(0.11, 0.42, 0.66) * (1.0 + uBoost * 0.25);
  float band = pow(1.0 - abs(vDir.y - 0.02), 5.0);
  vec3 col = mix(deep, mid, smoothstep(0.18, 0.55, 1.0 - h)) + horizon * band * 0.65;
  float sun = pow(max(0.0, dot(normalize(vDir), normalize(vec3(0.18, 0.16, -0.96)))), 36.0);
  col += vec3(0.55, 0.9, 1.0) * sun * 0.55;
  gl_FragColor = vec4(col, 1.0);
}`;

const GRID_VERT = `varying vec2 vWorldXZ; varying float vDist;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldXZ = wp.xz;
  vDist = length(wp.xz - vec2(0.0, 4.0));
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const GRID_FRAG = `${ANALYTICAL_GRID_FRAG_PARS}
varying vec2 vWorldXZ;
varying float vDist;
uniform float uScroll;
uniform float uBoost;
void main() {
  vec2 uvMinor = vec2(vWorldXZ.x * 0.5, (vWorldXZ.y - uScroll) * 0.5);
  vec2 uvMajor = uvMinor * 0.25;
  float gMin = evalPristineGrid(uvMinor, evalGridDeriv(uvMinor), 0.032);
  float gMaj = evalPristineGrid(uvMajor, evalGridDeriv(uvMajor), 0.038);
  float fade = exp(-vDist * 0.048) * smoothstep(52.0, 12.0, vDist);
  float lane = exp(-abs(vWorldXZ.x) * 0.26) * 0.35;
  vec3 base = vec3(0.015, 0.048, 0.105) * (0.4 + lane);
  vec3 cMin = vec3(0.11, 0.58, 0.85) * gMin * 0.55;
  vec3 cMaj = vec3(0.32, 0.9, 1.0) * gMaj * (0.95 + uBoost * 0.35);
  vec3 col = base + cMin + cMaj;
  gl_FragColor = vec4(col, clamp((0.35 + gMin * 0.55 + gMaj * 0.9) * fade, 0.0, 0.96));
}`;

const NOVA_VERT = `varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const NOVA_FRAG = `
varying vec2 vUv;
uniform float uProg;
uniform float uAlpha;
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float ring = exp(-pow((r - 0.78) * 11.0, 2.0));
  float inner = exp(-r * r * 6.5) * (1.0 - uProg * 0.55);
  float ripple = exp(-pow((r - 0.52) * 14.0, 2.0)) * 0.55;
  vec3 col = mix(vec3(0.28, 0.92, 1.0), vec3(1.0, 0.74, 0.24), clamp(ring + inner, 0.0, 1.0));
  col += vec3(1.0, 0.96, 0.88) * inner * 1.1;
  float a = clamp((ring * 1.15 + ripple + inner * 0.95) * uAlpha * (1.0 - smoothstep(0.88, 1.0, r)), 0.0, 1.0);
  gl_FragColor = vec4(col * 1.4, a);
}`;

/**
 * @typedef {Object} ControlsTestSim
 * @property {number} x
 * @property {number} y
 * @property {number} z
 * @property {number} pitch
 * @property {number} yaw
 * @property {number} rollAngle
 * @property {number} bankAngle
 * @property {number} rollTimer
 * @property {number} rollDir
 * @property {number} boostMix
 * @property {number} brakeMix
 * @property {number} fireCooldown
 * @property {number} fireFlash
 * @property {number} lockCharge
 * @property {boolean} lockHolding
 * @property {number} homingWave
 * @property {number} novaTimer
 * @property {number} commsPulse
 * @property {number} gridOffset
 * @property {number} elapsed
 * @property {number} lasersFired
 * @property {number} homingFired
 * @property {number} novasFired
 * @property {string | null} demoAction
 * @property {number} demoTimer
 * @property {number} lastLaserSide
 * @property {number} steerX
 * @property {number} steerY
 */

/**
 * Pure deterministic state for the Star Wing Controls Test-Flight 3D sandbox.
 * @returns {ControlsTestSim} Initialized zeroed simulation snapshot.
 */
export function createControlsTestSim() {
  return {
    x: 0,
    y: 0,
    z: 0,
    pitch: 0,
    yaw: 0,
    rollAngle: 0,
    bankAngle: 0,
    rollTimer: 0,
    rollDir: 0,
    boostMix: 0,
    brakeMix: 0,
    fireCooldown: 0,
    fireFlash: 0,
    lockCharge: 0,
    lockHolding: false,
    homingWave: 0,
    novaTimer: 0,
    commsPulse: 0,
    gridOffset: 0,
    elapsed: 0,
    lasersFired: 0,
    homingFired: 0,
    novasFired: 0,
    demoAction: null,
    demoTimer: 0,
    lastLaserSide: 1,
    steerX: 0,
    steerY: 0,
  };
}

function applyDemoOverride(sim, out) {
  if (!sim.demoAction || sim.demoTimer <= 0) return;
  const t = 1 - sim.demoTimer / DEMO_DURATION;
  const a = sim.demoAction;
  if (a === 'steer') {
    out.steerX = Math.sin(t * Math.PI * 2) * 0.85;
    out.steerY = Math.cos(t * Math.PI * 2) * 0.55;
  } else if (a === 'fire') out.fire = true;
  else if (a === 'lock') out.lock = t < 0.72;
  else if (a === 'boost') out.boost = 1;
  else if (a === 'brake') out.brake = 1;
}

/**
 * Triggers a scripted `0.72 s` showcase demo action (`'steer' | 'fire' | 'lock' | 'boost' | 'brake' | 'roll' | 'nova' | 'comms'`).
 * @param {ControlsTestSim | null | undefined} sim - Sandbox simulation state.
 * @param {string | null | undefined} action - Demo action identifier.
 * @returns {boolean} True if triggered.
 */
export function triggerControlsTestDemo(sim, action) {
  if (!sim || !action) return false;
  sim.demoAction = action;
  sim.demoTimer = DEMO_DURATION;
  if (action === 'roll') {
    sim.rollTimer = ROLL_DURATION;
    sim.rollDir = sim.rollDir >= 0 ? -1 : 1;
  } else if (action === 'nova') {
    sim.novaTimer = NOVA_DURATION;
    sim.novasFired++;
  } else if (action === 'comms') {
    sim.commsPulse = 0.55;
  }
  return true;
}

function stepWeapons(sim, inp, stepDt) {
  let spawnedLaser = false;
  if (inp.fire && sim.fireCooldown <= 0) {
    sim.fireCooldown = FIRE_COOLDOWN;
    sim.fireFlash = 1;
    sim.lasersFired++;
    sim.lastLaserSide = -sim.lastLaserSide;
    spawnedLaser = true;
  }
  if (inp.lock) {
    sim.lockHolding = true;
    sim.lockCharge = Math.min(1, sim.lockCharge + stepDt * 2.2);
    return { spawnedLaser, releasedHoming: false };
  }
  const releasedHoming = sim.lockHolding && sim.lockCharge >= 0.25;
  if (releasedHoming) {
    sim.homingFired++;
    sim.homingWave = 1;
  }
  sim.lockHolding = false;
  sim.lockCharge = Math.max(0, sim.lockCharge - stepDt * 4);
  return { spawnedLaser, releasedHoming };
}

/**
 * Pure step function (0 allocations): updates Arwing attitude, roll, boost, lasers, homing & nova.
 * @param {ControlsTestSim} sim - Mutable sandbox state.
 * @param {{
 *   steerX?: number, steerY?: number, bank?: number, boost?: number, brake?: number,
 *   fire?: boolean, lock?: boolean, rollDir?: number, nova?: boolean, comms?: boolean,
 * } | null} [rawInput=null] - Normalized control inputs.
 * @param {number} [dt=1/60] - Step duration (`s`, clamped `[0.001, 0.05]`).
 * @param {{ reduceMotion?: boolean }} [opts={}] - Accessibility motion reduction flag.
 * @returns {{ spawnedLaser: boolean, releasedHoming: boolean }} Weapon edge events for VFX pool emission.
 */
export function stepControlsTestSim(sim, rawInput = null, dt = 1 / 60, { reduceMotion = false } = {}) {
  const stepDt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0.001, 0.05);
  sim.elapsed += stepDt;
  if (sim.demoTimer > 0) {
    sim.demoTimer = Math.max(0, sim.demoTimer - stepDt);
    if (sim.demoTimer === 0) sim.demoAction = null;
  }

  const inp = {
    steerX: clamp(Number(rawInput?.steerX) || 0, -1, 1),
    steerY: clamp(Number(rawInput?.steerY) || 0, -1, 1),
    bank: clamp(Number(rawInput?.bank) || 0, -1, 1),
    boost: clamp(Number(rawInput?.boost) || 0, 0, 1),
    brake: clamp(Number(rawInput?.brake) || 0, 0, 1),
    fire: Boolean(rawInput?.fire),
    lock: Boolean(rawInput?.lock),
    rollDir: Number(rawInput?.rollDir) || 0,
    nova: Boolean(rawInput?.nova),
    comms: Boolean(rawInput?.comms),
  };
  applyDemoOverride(sim, inp);
  sim.steerX = inp.steerX;
  sim.steerY = inp.steerY;

  if (inp.rollDir !== 0 && sim.rollTimer <= 0.08) {
    sim.rollTimer = ROLL_DURATION;
    sim.rollDir = inp.rollDir > 0 ? 1 : -1;
  }
  if (inp.nova && sim.novaTimer <= 0.15) {
    sim.novaTimer = NOVA_DURATION;
    sim.novasFired++;
  }
  if (inp.comms) sim.commsPulse = 0.55;

  sim.x = approach(sim.x, inp.steerX * 1.95, stepDt * 7.5);
  sim.y = approach(sim.y, inp.steerY * 0.82, stepDt * 7.5);
  sim.z = approach(sim.z, -inp.boost * 0.65 + inp.brake * 0.55, stepDt * 6.5);
  sim.pitch = approach(sim.pitch, inp.steerY * 0.42, stepDt * 9);
  sim.yaw = approach(sim.yaw, -inp.steerX * 0.32, stepDt * 9);
  sim.bankAngle = approach(sim.bankAngle, inp.bank !== 0 ? -inp.bank * 1.42 : -inp.steerX * 0.48, stepDt * 11);

  if (sim.rollTimer > 0) {
    sim.rollTimer = Math.max(0, sim.rollTimer - stepDt);
    sim.rollAngle = -sim.rollDir * (1 - sim.rollTimer / ROLL_DURATION) * Math.PI * 2;
  } else {
    sim.rollAngle = 0;
  }

  sim.boostMix = approach(sim.boostMix, inp.boost, stepDt * 8);
  sim.brakeMix = approach(sim.brakeMix, inp.brake, stepDt * 8);
  sim.fireCooldown = Math.max(0, sim.fireCooldown - stepDt);
  sim.fireFlash = Math.max(0, sim.fireFlash - stepDt * 6);
  sim.homingWave = Math.max(0, sim.homingWave - stepDt * 1.8);
  sim.novaTimer = Math.max(0, sim.novaTimer - stepDt);
  sim.commsPulse = Math.max(0, sim.commsPulse - stepDt);

  const speed = reduceMotion ? 0 : 18 + sim.boostMix * 32 - sim.brakeMix * 10;
  sim.gridOffset = (sim.gridOffset + speed * stepDt) % 16;
  return stepWeapons(sim, inp, stepDt);
}

function buildStudioEnvironment(renderer) {
  if (!renderer?.getContext || typeof THREE.PMREMGenerator !== 'function') return null;
  const envScene = new THREE.Scene();
  const disposables = [];
  const track = (r) => (disposables.push(r), r);
  envScene.add(
    new THREE.Mesh(
      track(new THREE.SphereGeometry(24, 16, 10)),
      track(new THREE.MeshBasicMaterial({ color: 0x0b1a30, side: THREE.BackSide }))
    )
  );
  const panelGeo = track(new THREE.PlaneGeometry(14, 4.5));
  for (const [color, x, y, z] of STUDIO_PANELS) {
    const p = new THREE.Mesh(panelGeo, track(new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })));
    p.position.set(x, y, z);
    p.lookAt(0, 0, 0);
    envScene.add(p);
  }
  const pmrem = track(new THREE.PMREMGenerator(renderer));
  const cubeRT = track(new THREE.WebGLCubeRenderTarget(64, { type: THREE.UnsignedByteType }));
  new THREE.CubeCamera(0.1, 40, cubeRT).update(renderer, envScene);
  const envRT = pmrem.fromCubemap(cubeRT.texture);
  for (const r of disposables) r.dispose();
  return envRT;
}

function buildLaserPool(scene) {
  const coreGeo = new THREE.CylinderGeometry(0.036, 0.036, 2.9, 8).rotateX(Math.PI / 2);
  const haloGeo = new THREE.CylinderGeometry(0.13, 0.13, 3.2, 8).rotateX(Math.PI / 2);
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xeaffff,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0x22e4ff,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  return Array.from({ length: LASER_POOL_SIZE }, () => {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(coreGeo, coreMat), new THREE.Mesh(haloGeo, haloMat));
    g.visible = false;
    scene.add(g);
    return { mesh: g, active: false, z: 0 };
  });
}

function buildStarStreaks(scene) {
  const count = 48;
  const geo = new THREE.BoxGeometry(0.032, 0.032, 1.35);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x9cecff,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const slots = [];
  for (let i = 0; i < count; i++) {
    const a = (i * 2.39996) % (Math.PI * 2);
    const r = 3.2 + (i % 11) * 0.85;
    slots.push({ x: Math.cos(a) * r, y: Math.abs(Math.sin(a)) * r * 0.55 + 0.15, z: -((i * 0.95) % 44) });
  }
  scene.add(mesh);
  return { mesh, slots, dummy: new THREE.Object3D() };
}

function buildTestScene(arwing, renderer) {
  const scene = new THREE.Scene();
  const envRT = buildStudioEnvironment(renderer);
  if (envRT?.texture) {
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.95;
  }
  scene.add(new THREE.HemisphereLight(0xd6eeff, 0x162942, 1.45));
  for (const [color, intensity, x, y, z] of STUDIO_LIGHTS) {
    const l = new THREE.DirectionalLight(color, intensity);
    l.position.set(x, y, z);
    scene.add(l);
  }
  const flashLight = new THREE.PointLight(0x4ef6ff, 0, 14);
  scene.add(flashLight);

  const skyUniforms = { uBoost: { value: 0 } };
  scene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(75, 24, 16),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: skyUniforms,
        side: THREE.BackSide,
        depthWrite: false,
      })
    )
  );

  const gridUniforms = { uScroll: { value: 0 }, uBoost: { value: 0 } };
  const grid = new THREE.Mesh(
    new THREE.PlaneGeometry(110, 95).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({
      vertexShader: GRID_VERT,
      fragmentShader: GRID_FRAG,
      uniforms: gridUniforms,
      transparent: true,
      depthWrite: false,
    })
  );
  grid.position.set(0, -1.75, -34);
  scene.add(grid);

  const streaks = buildStarStreaks(scene);
  const lasers = buildLaserPool(scene);

  const lockGroup = new THREE.Group();
  const lockOuter = new THREE.Mesh(
    new THREE.RingGeometry(0.68, 0.78, 6),
    new THREE.MeshBasicMaterial({
      color: 0x38ffbc,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const lockInner = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.4, 4),
    new THREE.MeshBasicMaterial({
      color: 0x9cf7ff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  lockGroup.add(lockOuter, lockInner);

  const homingOrb = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 16, 12),
    new THREE.MeshBasicMaterial({
      color: 0x62ffda,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  const novaUniforms = { uProg: { value: 0 }, uAlpha: { value: 0 } };
  const novaDisc = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({
      vertexShader: NOVA_VERT,
      fragmentShader: NOVA_FRAG,
      uniforms: novaUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  scene.add(lockGroup, homingOrb, novaDisc);

  arwing.shipRoot.scale.setScalar(0.84);
  if (arwing.reticleNear) arwing.reticleNear.visible = false;
  if (arwing.reticleFar) arwing.reticleFar.visible = false;
  scene.add(arwing.shipRoot);
  return {
    scene,
    envRT,
    skyUniforms,
    gridUniforms,
    streaks,
    lasers,
    lockGroup,
    lockOuter,
    lockInner,
    homingOrb,
    novaDisc,
    novaUniforms,
    flashLight,
  };
}

function updateArwingSubsystems(arwing, sim) {
  const u = arwing.triPlumeUniforms;
  if (u) {
    u.uTime.value = sim.elapsed;
    u.uThrust.value = 0.78 + sim.boostMix * 0.7 - sim.brakeMix * 0.35;
    u.uBoostMix.value = sim.boostMix;
    u.uBrakeMix.value = sim.brakeMix;
    u.uHoverMix.value = 0.14;
  }
  if (arwing.ailerons?.length === 2) {
    arwing.ailerons[0].rotation.x = clamp(sim.pitch * 0.8 + sim.steerX * 0.45, -0.55, 0.55);
    arwing.ailerons[1].rotation.x = clamp(sim.pitch * 0.8 - sim.steerX * 0.45, -0.55, 0.55);
  }
  if (arwing.rudders?.length === 2) {
    arwing.rudders[0].rotation.y = arwing.rudders[1].rotation.y = clamp(sim.yaw * 0.9, -0.45, 0.45);
  }
  if (arwing.contrailMat) arwing.contrailMat.opacity = 0.16 + sim.boostMix * 0.24;

  const rollActive = sim.rollTimer > 0;
  const rv = arwing.rollVortex;
  if (rv?.uniforms) {
    rv.group.visible = rv.shroud.visible = rv.disc.visible = rollActive;
    if (rollActive) {
      const p = 1 - sim.rollTimer / ROLL_DURATION;
      rv.uniforms.uTime.value = sim.elapsed * 3.0;
      rv.uniforms.uProgress.value = p;
      rv.uniforms.uOpacity.value = Math.sin(p * Math.PI) * 0.95;
      rv.uniforms.uDeflectFlash.value = Math.sin(p * Math.PI) * 0.8;
      rv.uniforms.uPhaseMode.value = 0;
    }
  }
  const sh = arwing.energyShell;
  if (sh?.uniforms) {
    const shellAlpha = rollActive ? Math.sin((1 - sim.rollTimer / ROLL_DURATION) * Math.PI) : 0;
    sh.mesh.visible = shellAlpha > 0.02;
    sh.uniforms.uTime.value = sim.elapsed;
    sh.uniforms.uIntensity.value = shellAlpha * 1.1;
  }
  const rcs = arwing.rcsThrusters;
  if (rcs?.uniforms?.uJetPower?.value) {
    const pArr = rcs.uniforms.uJetPower.value;
    pArr.fill(0);
    pArr[4] = Math.max(0, sim.steerX);
    pArr[5] = Math.max(0, -sim.steerX);
    pArr[6] = pArr[7] = sim.brakeMix;
    pArr[8] = pArr[9] = sim.boostMix;
    rcs.uniforms.uTime.value = sim.elapsed;
    rcs.mesh.visible = sim.boostMix > 0.05 || sim.brakeMix > 0.05 || Math.abs(sim.steerX) > 0.15;
  }
}

/**
 * Lazy WebGL2 3D Star Wing Test-Flight stage inside Controls Showcase.
 * Manages studio PMREM lighting, analytical grid, star streaks, weapon VFX pools, and `webglcontextlost` recovery.
 * @param {{
 *   canvas?: HTMLCanvasElement | null,
 *   container?: HTMLElement | null,
 *   getSettings?: () => import('../core/types.js').Settings,
 *   createArwingRig?: any,
 *   gpuProfile?: import('../core/types.js').GpuProfile | null,
 *   createRenderer?: (c: HTMLCanvasElement) => THREE.WebGLRenderer,
 *   win?: Window & typeof globalThis,
 * }} [opts={}] - Stage DOM, factory, and settings hooks.
 * @returns {{
 *   setActive: (next: boolean) => void,
 *   isActive: () => boolean,
 *   isLoopRunning: () => boolean,
 *   setInputProvider: (fn: ((dt: number) => any) | null) => void,
 *   setOnFrame: (fn: ((sim: ControlsTestSim) => void) | null) => void,
 *   toggleCamera: () => 'chase' | 'hero',
 *   getCameraMode: () => 'chase' | 'hero',
 *   triggerDemo: (action: string) => boolean,
 *   syncLivery: (settings: import('../core/types.js').Settings) => void,
 *   getSimSnapshot: () => ControlsTestSim,
 *   resize: () => void,
 *   dispose: () => void,
 * }} Controls test stage controller.
 */
export function createControlsTestStage({
  canvas,
  container = null,
  getSettings = () => ({}),
  createArwingRig = null,
  gpuProfile = null,
  createRenderer = (c) =>
    new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true, powerPreference: 'low-power' }),
  win = globalThis.window,
} = {}) {
  const sim = createControlsTestSim();
  let renderer = null;
  let camera = null;
  let arwing = null;
  let rig = null;
  let active = false;
  let contextLost = false;
  let rafId = 0;
  let lastTs = 0;
  /** @type {'chase' | 'hero'} */
  let camMode = 'chase';
  let inputProvider = null;
  let onFrame = null;
  let laserCursor = 0;

  function resize() {
    if (!renderer || !camera || !canvas) return;
    const rect = (container || canvas).getBoundingClientRect();
    const w = Math.max(260, Math.round(rect.width || 680));
    const h = Math.max(110, Math.round(rect.height || 196));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function ensureInit() {
    if (renderer || !canvas || typeof createArwingRig !== 'function') return Boolean(renderer);
    try {
      renderer = createRenderer(canvas);
    } catch (_) {
      return false;
    }
    renderer.setPixelRatio(Math.min(win?.devicePixelRatio || 1, gpuProfile?.id === 'TBDR_MOBILE' ? 1.25 : 1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x030914, 1);
    camera = new THREE.PerspectiveCamera(40, 680 / 196, 0.2, 120);
    arwing = createArwingRig({});
    arwing.applyLivery(getSettings());
    rig = buildTestScene(arwing, renderer);
    resize();
    return true;
  }

  function spawnTwinLaser() {
    for (const side of [-1, 1]) {
      const slot = rig.lasers[laserCursor % LASER_POOL_SIZE];
      laserCursor++;
      slot.active = true;
      slot.z = sim.z - 1.5;
      slot.mesh.visible = true;
      slot.mesh.position.set(sim.x + side * 1.18, sim.y - 0.06, slot.z);
    }
  }

  function updateVfx(dt, reduceMotion) {
    rig.skyUniforms.uBoost.value = sim.boostMix;
    rig.gridUniforms.uScroll.value = sim.gridOffset;
    rig.gridUniforms.uBoost.value = sim.boostMix;

    const { mesh, slots, dummy } = rig.streaks;
    const dz = reduceMotion ? 0 : (24 + sim.boostMix * 52 - sim.brakeMix * 12) * dt;
    const stretch = 1 + sim.boostMix * 2.8;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      s.z += dz;
      if (s.z > 6) s.z -= 44;
      dummy.position.set(s.x, s.y, s.z);
      dummy.scale.set(1, 1, stretch);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;

    for (const slot of rig.lasers) {
      if (!slot.active) continue;
      slot.z -= LASER_SPEED_MPS * dt;
      slot.mesh.position.z = slot.z;
      if (slot.z < LASER_CULL_Z_M) {
        slot.active = false;
        slot.mesh.visible = false;
      }
    }

    rig.lockGroup.position.set(sim.x, sim.y, sim.z - 5.4);
    rig.lockOuter.rotation.z = sim.elapsed * 2.8;
    rig.lockInner.rotation.z = -sim.elapsed * 4.2;
    const lockOp = sim.lockCharge > 0.05 ? 0.35 + sim.lockCharge * 0.65 : 0;
    rig.lockOuter.material.opacity = lockOp;
    rig.lockInner.material.opacity = lockOp * 0.9;
    rig.lockGroup.scale.setScalar(1.35 - sim.lockCharge * 0.55);

    rig.homingOrb.position.set(sim.x, sim.y, sim.z - 1.6 - (1 - sim.homingWave) * 32);
    rig.homingOrb.material.opacity = sim.homingWave;

    if (sim.novaTimer > 0) {
      const p = 1 - sim.novaTimer / NOVA_DURATION;
      rig.novaDisc.position.set(sim.x, sim.y + 0.1, sim.z - 4.8 - p * 10);
      rig.novaDisc.lookAt(camera.position);
      rig.novaDisc.scale.setScalar(1.8 + p * 10.5);
      rig.novaUniforms.uProg.value = p;
      rig.novaUniforms.uAlpha.value = Math.sin(Math.min(1, p) * Math.PI);
    } else {
      rig.novaUniforms.uAlpha.value = 0;
    }

    const novaFlash = sim.novaTimer > 0 ? (sim.novaTimer / NOVA_DURATION) * 8 : 0;
    rig.flashLight.position.set(sim.x, sim.y + 0.4, sim.z - 2.2);
    rig.flashLight.color.setHex(novaFlash > 0 ? 0xffb840 : 0x4ef6ff);
    rig.flashLight.intensity = Math.max(sim.fireFlash * 4.5, novaFlash);
  }

  function renderFrame(dt) {
    if (contextLost || !renderer || !rig || !camera || !arwing) return;
    const settings = getSettings() || {};
    const reduceMotion = Boolean(settings.reduceMotion);
    const input = inputProvider ? inputProvider(dt) : null;
    const { spawnedLaser } = stepControlsTestSim(sim, input, dt, { reduceMotion });
    if (spawnedLaser) spawnTwinLaser();

    arwing.shipRoot.position.set(sim.x, sim.y, sim.z);
    arwing.attitudePivot.rotation.set(sim.pitch, sim.yaw, sim.bankAngle + sim.rollAngle);
    arwing.attitudePivot.position.y = reduceMotion ? 0 : Math.sin(sim.elapsed * 2.4) * 0.045;
    updateArwingSubsystems(arwing, sim);

    const preset = CAMERA_MODES[camMode] || CAMERA_MODES.chase;
    camera.position.set(preset.pos[0] + sim.x * 0.25, preset.pos[1] + sim.y * 0.2, preset.pos[2]);
    camera.lookAt(preset.look[0] + sim.x * 0.35, preset.look[1] + sim.y * 0.25, preset.look[2]);
    const targetFov = preset.fov + sim.boostMix * 7 - sim.brakeMix * 4;
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }
    updateVfx(dt, reduceMotion);
    renderer.render(rig.scene, camera);
    onFrame?.(sim);
  }

  function stopLoop() {
    if (rafId) {
      win?.cancelAnimationFrame?.(rafId);
      rafId = 0;
    }
  }

  function ensureLoop() {
    if (!active || contextLost || rafId || !win?.requestAnimationFrame) return;
    lastTs = 0;
    rafId = win.requestAnimationFrame(tick);
  }

  function tick(ts) {
    if (!active || contextLost) return (rafId = 0);
    const dt = lastTs ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 0.016;
    lastTs = ts;
    renderFrame(dt);
    rafId = win?.requestAnimationFrame ? win.requestAnimationFrame(tick) : 0;
  }

  function setActive(next) {
    const want = Boolean(next);
    if (want === active) return;
    active = want;
    if (active) {
      if (!ensureInit()) return (active = false);
      resize();
      arwing.applyLivery(getSettings());
      lastTs = 0;
      if (!contextLost) {
        renderFrame(0.016);
        ensureLoop();
      }
    } else stopLoop();
  }

  const onContextLost = (e) => {
    e?.preventDefault?.();
    contextLost = true;
    stopLoop();
  };
  const onContextRestored = () => {
    contextLost = false;
    if (!active || !renderer) return;
    resize();
    renderFrame(0.001);
    ensureLoop();
  };
  canvas?.addEventListener?.('webglcontextlost', onContextLost);
  canvas?.addEventListener?.('webglcontextrestored', onContextRestored);

  return {
    setActive,
    isActive: () => active,
    isLoopRunning: () => Boolean(rafId),
    setInputProvider: (fn) => {
      inputProvider = typeof fn === 'function' ? fn : null;
    },
    setOnFrame: (fn) => {
      onFrame = typeof fn === 'function' ? fn : null;
    },
    toggleCamera: () => {
      camMode = camMode === 'chase' ? 'hero' : 'chase';
      if (active) renderFrame(0.001);
      return camMode;
    },
    getCameraMode: () => camMode,
    triggerDemo: (action) => triggerControlsTestDemo(sim, action),
    syncLivery: (settings) => {
      if (!arwing) return;
      arwing.applyLivery(settings);
      if (active) renderFrame(0.001);
    },
    getSimSnapshot: () => ({ ...sim }),
    resize,
    dispose: () => {
      setActive(false);
      canvas?.removeEventListener?.('webglcontextlost', onContextLost);
      canvas?.removeEventListener?.('webglcontextrestored', onContextRestored);
      rig?.envRT?.dispose?.();
      rig?.scene?.traverse?.((o) => {
        o.geometry?.dispose?.();
        [o.material].flat().forEach((m) => m?.dispose?.());
      });
      rig = null;
      renderer?.dispose?.();
      renderer = null;
    },
  };
}
