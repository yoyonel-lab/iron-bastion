<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';

const props = defineProps({
  initialModel: { type: String, default: 'arwing' },
  height: { type: Number, default: 420 },
});

const models = [
  { id: 'arwing', label: 'Arwing MK-IV', dist: 9 },
  { id: 'xfoil', label: 'Venom X-Foil', dist: 7.5 },
  { id: 'frigate', label: 'Crimson Frigate', dist: 16 },
  { id: 'interceptor', label: 'Canyon Interceptor', dist: 7.5 },
  { id: 'crawler', label: 'Canyon Crawler', dist: 8.5 },
  { id: 'gunship', label: 'Canyon Gunship', dist: 12 },
  { id: 'bastion', label: 'Iron Bastion Boss', dist: 46 },
  { id: 'goliath', label: 'Canyon Goliath Boss', dist: 38 },
];

const selected = ref(props.initialModel);
const autoRotate = ref(true);
const wireframe = ref(false);
const stats = ref({ meshes: 0, tris: 0 });
const containerRef = ref(null);

let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let currentRoot = null;
let rafId = 0;
let resizeObs = null;
let builders = null;

function countGeometry(root) {
  let meshes = 0;
  let tris = 0;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    meshes++;
    const geo = obj.geometry;
    tris += geo.index ? geo.index.count / 3 : (geo.attributes.position?.count || 0) / 3;
  });
  stats.value = { meshes, tris: Math.round(tris) };
}

function applyWireframe(root, enabled) {
  if (!root) return;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) m.wireframe = enabled;
  });
}

function loadModel(id) {
  if (!scene || !builders) return;
  if (currentRoot) {
    scene.remove(currentRoot);
    currentRoot = null;
  }
  const entry = models.find((m) => m.id === id) || models[0];
  currentRoot = builders.build(entry.id);
  scene.add(currentRoot);
  applyWireframe(currentRoot, wireframe.value);
  countGeometry(currentRoot);

  const d = entry.dist;
  camera.position.set(d * 0.72, d * 0.38, d * 0.72);
  controls.target.set(0, 0, 0);
  controls.update();
}

watch(selected, (id) => loadModel(id));
watch(wireframe, (v) => applyWireframe(currentRoot, v));
watch(autoRotate, (v) => {
  if (controls) controls.autoRotate = v;
});

onMounted(async () => {
  const el = containerRef.value;
  if (!el) return;

  const [
    THREE,
    { OrbitControls },
    { buildTextures },
    { createMaterialLibrary },
    { createArwingRig },
    enemies,
    { createIronBastionBoss },
    { createCanyonGoliathBoss },
  ] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/materials.js'),
    import('../../../../src/entities/ArwingRig.js'),
    import('../../../../src/entities/enemies.js'),
    import('../../../../src/entities/IronBastionBoss.js'),
    import('../../../../src/entities/CanyonGoliathBoss.js'),
  ]);

  const textures = buildTextures();
  const materials = createMaterialLibrary(textures, { value: 0.0 });

  builders = {
    build(id) {
      if (id === 'arwing') return createArwingRig(textures).shipRoot;
      if (id === 'xfoil') return enemies.createXFoilMesh(textures);
      if (id === 'frigate') return enemies.createFrigateMesh(textures);
      if (id === 'interceptor') return enemies.createInterceptorMesh(textures);
      if (id === 'crawler') return enemies.createCrawlerMesh(textures);
      if (id === 'gunship') return enemies.createGunshipMesh(textures);
      if (id === 'bastion') {
        const b = createIronBastionBoss(materials);
        b.root.visible = true;
        b.root.position.set(0, -6, 0);
        return b.root;
      }
      const g = createCanyonGoliathBoss(materials);
      g.root.visible = true;
      g.root.position.set(0, -5, 0);
      return g.root;
    },
  };

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1422);
  scene.add(new THREE.GridHelper(40, 20, 0x264b73, 0x162942));

  const sun = new THREE.DirectionalLight(0xffdfb0, 2.4);
  sun.position.set(-14, 18, 12);
  scene.add(sun);
  scene.add(new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.9));

  const w = el.clientWidth || 640;
  const h = props.height;
  camera = new THREE.PerspectiveCamera(45, w / h, 0.2, 300);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.toneMapping = THREE.AgXToneMapping;
  el.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.autoRotate = autoRotate.value;
  controls.autoRotateSpeed = 1.4;

  loadModel(selected.value);

  resizeObs = new ResizeObserver(() => {
    if (!renderer || !camera || !el) return;
    const nw = el.clientWidth || 640;
    camera.aspect = nw / h;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, h);
  });
  resizeObs.observe(el);

  const tick = () => {
    rafId = requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  };
  tick();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId);
  resizeObs?.disconnect();
  controls?.dispose();
  renderer?.dispose();
  if (renderer?.domElement?.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
});
</script>

<template>
  <div class="three-viewer-card">
    <div class="three-viewer-toolbar">
      <select v-model="selected" class="tv-select" aria-label="Modèle 3D">
        <option v-for="m in models" :key="m.id" :value="m.id">{{ m.label }}</option>
      </select>
      <label class="tv-check"><input v-model="autoRotate" type="checkbox" /> Rotation</label>
      <label class="tv-check"><input v-model="wireframe" type="checkbox" /> Wireframe</label>
      <span class="tv-stats">{{ stats.meshes }} meshes &middot; {{ stats.tris }} tris</span>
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
  gap: 12px;
  padding: 10px 14px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 13px;
}
.tv-select {
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}
.tv-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.tv-stats {
  margin-left: auto;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--vp-c-text-2);
}
.three-viewer-canvas {
  width: 100%;
  cursor: grab;
}
.three-viewer-canvas:active {
  cursor: grabbing;
}
</style>
