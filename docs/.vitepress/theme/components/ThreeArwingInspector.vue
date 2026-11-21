<template>
  <div class="arwing-inspector-card">
    <div class="inspector-toolbar">
      <div class="toolbar-group">
        <span class="toolbar-label">Caméras :</span>
        <button class="ctrl-btn" :class="{ active: camPreset === 'hero' }" @click="setCamera('hero')">
          3/4 Avant (Star Fox Zero)
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'chase' }" @click="setCamera('chase')">
          Poursuite (Gameplay)
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'cockpit' }" @click="setCamera('cockpit')">
          Cockpit & Verrière
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'side' }" @click="setCamera('side')">
          Profil G-Diffuser
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'top' }" @click="setCamera('top')">
          Plan Voilure
        </button>
      </div>
      <div class="toolbar-group">
        <button class="ctrl-btn roll-btn" @click="triggerBarrelRoll">Tonneau Défensif (G-Diffuser)</button>
        <button class="ctrl-btn" :class="{ active: showHitboxes }" @click="toggleHitboxes">
          Hitboxes 8-OBB : {{ showHitboxes ? 'ON' : 'OFF' }}
        </button>
        <button v-if="showHitboxes" class="ctrl-btn" :class="{ active: showBroadphase }" @click="showBroadphase = !showBroadphase">
          Broadphase : {{ showBroadphase ? 'ON' : 'OFF' }}
        </button>
        <button class="ctrl-btn" :class="{ active: showReticles }" @click="toggleReticles">
          Réticules 3D : {{ showReticles ? 'ON' : 'OFF' }}
        </button>
      </div>
    </div>

    <div class="sliders-bar">
      <label class="slider-ctrl">
        <span>Vue Éclatée CAD : <strong>{{ Math.round(explode * 100) }}%</strong></span>
        <input v-model.number="explode" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="slider-ctrl">
        <span>Poussée Plasma : <strong>{{ Math.round(thrust * 100) }}%</strong></span>
        <input v-model.number="thrust" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="slider-ctrl">
        <span>Roulis / Ailerons : <strong>{{ bank.toFixed(2) }}</strong></span>
        <input v-model.number="bank" type="range" min="-1" max="1" step="0.04" @input="autoFly = false" />
      </label>
      <label class="slider-ctrl">
        <span>Lacet / Gouvernes : <strong>{{ yaw.toFixed(2) }}</strong></span>
        <input v-model.number="yaw" type="range" min="-1" max="1" step="0.04" @input="autoFly = false" />
      </label>
      <button class="ctrl-btn" :class="{ active: autoFly }" @click="autoFly = !autoFly">
        Vol Démo : {{ autoFly ? 'ON' : 'OFF' }}
      </button>
    </div>

    <div ref="canvasWrap" class="canvas-wrap" :style="{ height: height + 'px' }">
      <div class="hud-overlay">
        <span class="hud-chip">7 Buckets Matériaux Fusionnés</span>
        <span class="hud-chip">G-Diffuser Cant : ±12.6°</span>
        <span class="hud-chip">Hitboxes SSOT : 8 OBBs (~10.1 u³)</span>
        <span class="hud-chip">Envergure : 10.56 m</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';
import { createPhysicsHitboxOverlay } from '../utils/physicsHitboxOverlay.js';

defineProps({
  height: { type: Number, default: 440 },
});

const canvasWrap = ref(null);
const camPreset = ref('hero');
const explode = ref(0);
const thrust = ref(0.85);
const bank = ref(0);
const yaw = ref(0);
const autoFly = ref(true);
const showReticles = ref(true);
const showHitboxes = ref(true);
const showBroadphase = ref(false);

let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let rig = null;
let textures = null;
let viewerLoop = null;
let resizeObs = null;
let rollTimer = 0;
let bucketMeshes = [];
let hitboxOverlay = null;
let shipCompound = null;

function setCamera(preset) {
  camPreset.value = preset;
  if (!camera || !controls) return;
  if (preset === 'hero') {
    camera.position.set(5.4, 2.5, -6.2);
    controls.target.set(0, 0.25, -0.4);
  } else if (preset === 'chase') {
    camera.position.set(0, 2.2, 8.2);
    controls.target.set(0, 0.2, -1.5);
  } else if (preset === 'cockpit') {
    camera.position.set(2.1, 1.45, -2.1);
    controls.target.set(0, 0.52, -0.45);
  } else if (preset === 'side') {
    camera.position.set(7.8, 0.9, 0.2);
    controls.target.set(0, 0.25, -0.2);
  } else if (preset === 'top') {
    camera.position.set(0, 9.5, 0.4);
    controls.target.set(0, 0, -0.3);
  }
  controls.update();
}

function triggerBarrelRoll() {
  rollTimer = 0.55;
}

function toggleReticles() {
  showReticles.value = !showReticles.value;
  if (rig) {
    rig.reticleNear.visible = showReticles.value;
    rig.reticleFar.visible = showReticles.value;
  }
}

function toggleHitboxes() {
  showHitboxes.value = !showHitboxes.value;
  if (hitboxOverlay) hitboxOverlay.group.visible = showHitboxes.value;
}

onMounted(async () => {
  const el = canvasWrap.value;
  if (!el) return;

  const [THREE, { OrbitControls }, { buildTextures }, { createArwingRig }] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/entities/ArwingRig.js'),
  ]);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070d18);
  scene.fog = new THREE.FogExp2(0x070d18, 0.018);

  camera = new THREE.PerspectiveCamera(42, el.clientWidth / el.clientHeight, 0.1, 160);
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(el.clientWidth, el.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  el.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  scene.add(new THREE.HemisphereLight(0xb8d8ff, 0x1a263a, 1.55));
  const keyLight = new THREE.DirectionalLight(0xfff4e2, 2.4);
  keyLight.position.set(12, 18, -10);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x4ea8ff, 1.35);
  rimLight.position.set(-14, 8, 14);
  scene.add(rimLight);

  const grid = new THREE.GridHelper(28, 28, 0x1e3a5f, 0x0f1f36);
  grid.position.y = -1.35;
  scene.add(grid);

  textures = buildTextures();
  rig = createArwingRig(textures);
  rig.reticleNear.position.set(0, 0.1, -6.5);
  rig.reticleFar.position.set(0, 0.1, -11.0);
  scene.add(rig.shipRoot);

  hitboxOverlay = createPhysicsHitboxOverlay(THREE);
  hitboxOverlay.group.visible = showHitboxes.value;
  shipCompound = hitboxOverlay.createShipCompoundObb();
  scene.add(hitboxOverlay.group);

  // Capture static merged bucket meshes for CAD exploded view offsets
  const children = rig.rollSpinPivot.children;
  // Offsets: [white, blue, slate, yellow, red, frame, cyan, pilotVisor, canopy]
  const explodeDirs = [
    [0, 0, 0],
    [0, 0.85, 0],
    [0, 0.35, -1.2],
    [0, 0.45, 0.85],
    [0, 0.95, 0.35],
    [0, -0.75, 0],
    [0, 0.55, 0.55],
    [0, 1.25, -0.15],
    [0, 1.65, -0.25],
  ];
  bucketMeshes = children.slice(0, 9).map((mesh, idx) => ({
    mesh,
    dir: explodeDirs[idx] || [0, 0, 0],
  }));

  setCamera('hero');

  const clock = new THREE.Clock();
  const animate = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.getElapsedTime();

    if (autoFly.value) {
      bank.value = Number((Math.sin(t * 1.4) * 0.65).toFixed(2));
      yaw.value = Number((Math.cos(t * 1.1) * 0.55).toFixed(2));
    }

    // Apply CAD exploded view offsets
    const ex = explode.value;
    for (const item of bucketMeshes) {
      item.mesh.position.set(item.dir[0] * ex, item.dir[1] * ex, item.dir[2] * ex);
      item.mesh.updateMatrix();
    }

    // Attitude & control surfaces
    rig.attitudePivot.rotation.z = -bank.value * 0.55;
    rig.attitudePivot.rotation.y = -yaw.value * 0.25;
    rig.attitudePivot.rotation.x = Math.sin(t * 1.8) * 0.06;

    rig.ailerons[0].rotation.x = bank.value * 0.48;
    rig.ailerons[1].rotation.x = -bank.value * 0.48;
    rig.rudders[0].rotation.y = yaw.value * 0.45;
    rig.rudders[1].rotation.y = yaw.value * 0.45;

    // Barrel roll spin + G-Diffuser hex shield
    if (rollTimer > 0) {
      rollTimer = Math.max(0, rollTimer - dt);
      const prog = 1 - rollTimer / 0.55;
      rig.rollSpinPivot.rotation.z = prog * Math.PI * 2;
      rig.rollRibbon.visible = true;
      rig.rollRibbon.rotation.z = t * 8;
      rig.hexMat.opacity = Math.sin(prog * Math.PI) * 0.55;
    } else {
      rig.rollSpinPivot.rotation.z = 0;
      rig.rollRibbon.visible = false;
    }

    // Plasma afterburner thrust scaling
    const pulse = 1 + Math.sin(t * 42) * 0.08;
    const th = 0.35 + thrust.value * 1.15;
    rig.plumeGroup.scale.set(0.85 + thrust.value * 0.3, 0.85 + thrust.value * 0.3, th * pulse);
    rig.shockDiamond.scale.set(0.78, 0.78, (1.4 + thrust.value * 1.2) * pulse);

    // Sync live 8-OBB physics hitboxes with current bank/yaw/barrel-roll attitude and CAD scale
    if (showHitboxes.value && hitboxOverlay && shipCompound) {
      hitboxOverlay.syncShip(
        shipCompound,
        rig.shipRoot.position,
        rig.attitudePivot.quaternion,
        rig.rollSpinPivot.quaternion,
        showBroadphase.value,
        rig.shipRoot.scale.x
      );
    }

    controls.update();
    renderer.render(scene, camera);
  };
  viewerLoop = startViewportLoop(el, animate);

  resizeObs = new ResizeObserver(() => {
    if (!el || !renderer || !camera) return;
    camera.aspect = el.clientWidth / el.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(el.clientWidth, el.clientHeight);
  });
  resizeObs.observe(el);
});

onBeforeUnmount(() => {
  hitboxOverlay?.dispose();
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene, textures, renderer });
});
</script>

<style scoped>
.arwing-inspector-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: #070d18;
  margin: 18px 0;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
}
.inspector-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(12, 20, 36, 0.95);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
}
.toolbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.toolbar-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
  margin-right: 4px;
}
.sliders-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 8px 14px;
  background: rgba(8, 14, 26, 0.92);
  border-bottom: 1px solid rgba(120, 170, 255, 0.12);
}
.slider-ctrl {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #cbd5e1;
}
.slider-ctrl input[type='range'] {
  width: 90px;
  accent-color: #38bdf8;
}
.ctrl-btn {
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(30, 46, 74, 0.75);
  color: #dbeafe;
  border: 1px solid rgba(120, 170, 255, 0.25);
  cursor: pointer;
  transition: all 0.15s ease;
}
.ctrl-btn:hover {
  background: rgba(45, 72, 115, 0.9);
  border-color: #60a5fa;
}
.ctrl-btn.active {
  background: #2563eb;
  color: #ffffff;
  border-color: #60a5fa;
}
.roll-btn {
  border-color: rgba(56, 189, 248, 0.45);
  color: #e0f2fe;
}
.canvas-wrap {
  position: relative;
  width: 100%;
}
.hud-overlay {
  position: absolute;
  left: 12px;
  bottom: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  pointer-events: none;
}
.hud-chip {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-family: var(--vp-font-family-mono);
  background: rgba(7, 12, 22, 0.82);
  color: #93c5fd;
  border: 1px solid rgba(120, 170, 255, 0.22);
}
</style>
