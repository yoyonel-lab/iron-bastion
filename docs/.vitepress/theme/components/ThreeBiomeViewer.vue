<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';
import skyCloudsPanoUrl from '../../../../assets/clouds/sky-clouds-pano.webp?url';
import skyCloudsPanoLiteUrl from '../../../../assets/clouds/sky-clouds-pano-lite.webp?url';

const props = defineProps({
  height: { type: Number, default: 380 },
});

const biomeMix = ref(0);
const jungleMix = ref(0);
const scrollSpeed = ref(72);
const shipAlt = ref(3.0);
const shadowView = ref('on'); // 'off' | 'on' | 'debug'
const shadowStrength = ref(0.72);
const cloudMode = ref(2); // 0 = Legacy 2D, 2 = Pano 2.5D, 3 = Ultra
const containerRef = ref(null);

let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let envRef = null;
let volumetricClouds = null;
let waterVfx = null;
let arwing = null;
let textures = null;
let staticShadows = null;
let shadowSettings = null;
let viewerLoop = null;
let resizeObs = null;

function syncCloudControls() {
  if (!volumetricClouds) return;
  volumetricClouds.syncSettings({ preset: cloudMode.value >= 3 ? 'ULTRA' : 'HIGH', cloudMode: Number(cloudMode.value) });
}

function syncShadowControls() {
  if (!staticShadows || !shadowSettings) return;
  shadowSettings.staticShadowMode = shadowView.value === 'off' ? 0 : 2;
  shadowSettings.staticShadowStrength = Number(shadowStrength.value);
  staticShadows.syncSettings(shadowSettings);
  staticShadows.setDebug(shadowView.value === 'debug');
}

watch([biomeMix, jungleMix], ([c, j]) => {
  if (envRef) envRef.updateBiome(Number(c), Number(j));
});
watch([shadowView, shadowStrength], syncShadowControls);
watch(cloudMode, syncCloudControls);

onMounted(async () => {
  const el = containerRef.value;
  if (!el) return;

  const [
    THREE,
    { OrbitControls },
    { buildTextures },
    { createMaterialLibrary, syncAoUniforms },
    { createEnvironment },
    { createVolumetricCloudSystem },
    { createWaterVfx },
    { createStaticShadowSystem, CORRIDOR_SHADOW_MAX_Z, CORRIDOR_SHADOW_SPAN },
    { createArwingRig },
    { createOffshoreOilRig, createSeaStack },
    { createCanyonBridge, createCanyonCliff },
    { createJungleArch, createJungleBank },
    { createSceneryLodSystem },
  ] = await Promise.all([
    import('../utils/viewerSharedDeps.js').then((m) => m.THREE),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/materials.js'),
    import('../../../../src/graphics/environment.js'),
    import('../../../../src/graphics/cloudSky.js'),
    import('../../../../src/graphics/waterVfx.js'),
    import('../../../../src/graphics/staticShadows.js'),
    import('../../../../src/entities/ArwingRig.js'),
    import('../../../../src/entities/scenery.js'),
    import('../../../../src/entities/canyonScenery.js'),
    import('../../../../src/entities/jungleScenery.js'),
    import('../../../../src/entities/sceneryLod.js'),
  ]);

  const w = el.clientWidth || 640;
  const h = props.height;

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 320);

  camera = new THREE.PerspectiveCamera(60, w / h, 0.3, 620);
  camera.position.set(0, 7.8, 11.5);

  textures = buildTextures();
  syncAoUniforms({ aoMode: 2, aoIntensity: 1.0 }, false);
  const mats = createMaterialLibrary(textures, { value: 0.0 });
  envRef = createEnvironment(scene, renderer, textures, { ibl: 0.62 });
  volumetricClouds = createVolumetricCloudSystem({
    settings: { preset: 'HIGH', cloudMode: Number(cloudMode.value) },
    maxAnisotropy: renderer.capabilities?.getMaxAnisotropy?.() || 1,
    resolvePanoUrl: (u) => (u.includes('lite') ? skyCloudsPanoLiteUrl : skyCloudsPanoUrl),
  });
  envRef.updateBiome(Number(biomeMix.value), Number(jungleMix.value));
  waterVfx = createWaterVfx(scene, textures, { preset: 'HIGH' });

  shadowSettings = {
    preset: 'BALANCED',
    staticShadowMode: shadowView.value === 'off' ? 0 : 2,
    staticShadowStrength: Number(shadowStrength.value),
    waterSoftShadow: false,
  };
  staticShadows = createStaticShadowSystem(renderer, shadowSettings);

  // Representative scrolling scenery per biome so static shadows sweep live across water & Arwing
  const buildSectorDemo = (level, builders) => {
    const group = new THREE.Group();
    scene.add(group);
    const lod = createSceneryLodSystem(group);
    const list = [];
    for (const b of builders) {
      const batch = lod.registerInstancedGroup(b.tpl, b.placements.length);
      for (const p of b.placements) {
        const proxy = new THREE.Object3D();
        proxy.position.set(p.x, 0, p.z);
        proxy.scale.setScalar(p.scale || 1);
        proxy.rotation.y = p.rotY || 0;
        const item = { mesh: proxy, currPos: proxy.position.clone(), kind: b.kind };
        list.push(item);
        batch.slots.push(item);
      }
    }
    list.shadowBatches = lod.batches;
    list.syncInstances = lod.sync;
    list.group = group;
    staticShadows.registerSectorCasters({ level, sceneryList: list });
    return list;
  };

  const rigTpl = createOffshoreOilRig(mats);
  const { lod0Root: rigRoot, flareFlame, strobe, puffs } = rigTpl.userData;
  rigRoot.remove(flareFlame, strobe, puffs[0].parent);

  const sectorDemos = {
    1: buildSectorDemo(1, [
      {
        kind: 'oilrig',
        tpl: rigTpl,
        placements: [
          { x: 0, z: -26, scale: 1.32 },
          { x: -12, z: -146, scale: 1.32 },
          { x: 10, z: -266, scale: 1.32 },
        ],
      },
      {
        kind: 'seastack',
        tpl: createSeaStack(mats, true),
        placements: [
          { x: -32, z: -42, scale: 1.38 },
          { x: 34, z: -96, scale: 1.38 },
          { x: -34, z: -200, scale: 1.38 },
        ],
      },
    ]),
    2: buildSectorDemo(2, [
      {
        kind: 'bridge',
        tpl: createCanyonBridge(mats),
        placements: [
          { x: 0, z: -32, scale: 1.0 },
          { x: 0, z: -208, scale: 1.0 },
        ],
      },
      {
        kind: 'canyoncliff',
        tpl: createCanyonCliff(mats, 0),
        placements: [
          { x: -42, z: -20, scale: 1.4 },
          { x: -42, z: -110, scale: 1.4 },
          { x: -42, z: -200, scale: 1.4 },
          { x: 42, z: -60, scale: 1.4 },
        ],
      },
    ]),
    3: buildSectorDemo(3, [
      {
        kind: 'junglearch',
        tpl: createJungleArch(mats),
        placements: [
          { x: 0, z: -30, scale: 1.0 },
          { x: 0, z: -205, scale: 1.0 },
        ],
      },
      {
        kind: 'junglebank',
        tpl: createJungleBank(mats, 0, false),
        placements: [
          { x: -31, z: -22, scale: 1.3 },
          { x: -31, z: -96, scale: 1.3 },
          { x: -31, z: -176, scale: 1.3 },
          { x: 31, z: -56, scale: 1.3 },
        ],
      },
    ]),
  };

  arwing = createArwingRig(textures);
  arwing.shipRoot.scale.setScalar(0.68);
  arwing.shipRoot.position.set(0, Number(shipAlt.value), 0);
  scene.add(arwing.shipRoot);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 5.2, -12);
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 4;
  controls.maxDistance = 45;
  controls.update();

  resizeObs = new ResizeObserver(() => {
    if (!renderer || !camera || !el) return;
    const nw = el.clientWidth || 640;
    camera.aspect = nw / h;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, h);
  });
  resizeObs.observe(el);

  syncShadowControls();
  let last = performance.now();
  let scrollZ = 0;
  const demoState = { level: 1, plateauY: 0, fsm: { activePhase: 1, current: 'CORRIDOR' } };

  const tick = (now) => {
    const dt = Math.min(0.05, (now - last) * 0.001);
    last = now;
    const t = now * 0.001;
    const dz = Number(scrollSpeed.value) * dt;
    scrollZ += dz;
    const lvl = Number(jungleMix.value) > 0.5 ? 3 : Number(biomeMix.value) > 0.5 ? 2 : 1;
    demoState.level = lvl;

    for (const [k, list] of Object.entries(sectorDemos)) {
      const isCur = Number(k) === lvl;
      list.group.visible = isCur;
      if (!isCur) continue;
      for (const s of list) {
        s.currPos.z += dz;
        if (s.currPos.z > CORRIDOR_SHADOW_MAX_Z) s.currPos.z -= CORRIDOR_SHADOW_SPAN;
        s.mesh.position.copy(s.currPos);
      }
      list.syncInstances({ phase: 1, scrolling: true });
    }

    envRef.skyUniforms.uTime.value = t;
    envRef.skyUniforms.uScrollZ.value = scrollZ;
    envRef.oceanUniforms.uTime.value = t;
    envRef.oceanUniforms.uScrollZ.value = scrollZ;
    envRef.updateBiome(Number(biomeMix.value), Number(jungleMix.value));
    if (arwing) {
      arwing.shipRoot.position.y = Number(shipAlt.value);
      arwing.attitudePivot.position.y = Math.sin(t * 3.4) * 0.12;
      arwing.attitudePivot.rotation.z = Math.sin(t * 1.4) * 0.18;
      arwing.plumeGroup.scale.set(1, 1, 1.1 + Math.sin(t * 42) * 0.12);
    }
    if (waterVfx && arwing) {
      waterVfx.update({
        dt,
        state: {
          level: lvl,
          biomeMix: Number(biomeMix.value),
          jungleMix: Number(jungleMix.value),
          worldSpeed: Number(scrollSpeed.value),
          plateauY: 0,
        },
        arwing,
        renderScrollZ: scrollZ,
      });
    }
    staticShadows?.update({ state: demoState });
    controls.update();
    renderer.render(scene, camera);
  };
  viewerLoop = startViewportLoop(el, tick);
});

onBeforeUnmount(() => {
  volumetricClouds?.dispose?.();
  volumetricClouds = null;
  staticShadows?.dispose?.();
  staticShadows = null;
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene, textures, renderer });
});
</script>

<template>
  <div class="three-viewer-card">
    <div class="three-viewer-toolbar">
      <label class="tv-slider">
        <span>Canyon (S02) : <b>{{ Number(biomeMix).toFixed(2) }}</b></span>
        <input v-model="biomeMix" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="tv-slider">
        <span>Amazonie (S03) : <b>{{ Number(jungleMix).toFixed(2) }}</b></span>
        <input v-model="jungleMix" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="tv-slider">
        <span>Vitesse corridor : <b>{{ scrollSpeed }} m/s</b></span>
        <input v-model="scrollSpeed" type="range" min="0" max="140" step="4" />
      </label>
      <label class="tv-slider">
        <span>Altitude Arwing : <b>{{ Number(shipAlt).toFixed(1) }} m</b></span>
        <input v-model="shipAlt" type="range" min="2.2" max="12" step="0.2" />
      </label>
      <div class="tv-group">
        <span>Nuages 360° :</span>
        <button type="button" :class="['tv-btn', { active: cloudMode === 0 }]" @click="cloudMode = 0">
          Legacy 2D
        </button>
        <button type="button" :class="['tv-btn', { active: cloudMode === 2 }]" @click="cloudMode = 2">
          Pano 2.5D
        </button>
        <button type="button" :class="['tv-btn', { active: cloudMode === 3 }]" @click="cloudMode = 3">
          Ultra (4×)
        </button>
      </div>
      <div class="tv-group">
        <span>Ombres Statiques :</span>
        <button type="button" :class="['tv-btn', { active: shadowView === 'off' }]" @click="shadowView = 'off'">
          Off
        </button>
        <button type="button" :class="['tv-btn', { active: shadowView === 'on' }]" @click="shadowView = 'on'">
          On (PCF)
        </button>
        <button type="button" :class="['tv-btn', { active: shadowView === 'debug' }]" @click="shadowView = 'debug'">
          Masque (Debug)
        </button>
      </div>
      <label class="tv-slider">
        <span>Contraste ombre : <b>{{ Number(shadowStrength).toFixed(2) }}</b></span>
        <input v-model="shadowStrength" type="range" min="0" max="1" step="0.05" />
      </label>
    </div>
    <div ref="containerRef" class="three-viewer-canvas" :style="{ height: height + 'px' }"></div>
  </div>
</template>

<style scoped>
.three-viewer-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  overflow: hidden;
  margin: 16px 0;
  background: #0b1422;
}
.three-viewer-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px 18px;
  padding: 10px 14px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 13px;
}
.tv-slider,
.tv-group {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tv-btn {
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
  cursor: pointer;
}
.tv-btn.active {
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  color: #fff;
}
.three-viewer-canvas {
  width: 100%;
  cursor: grab;
}
.three-viewer-canvas:active {
  cursor: grabbing;
}
</style>
