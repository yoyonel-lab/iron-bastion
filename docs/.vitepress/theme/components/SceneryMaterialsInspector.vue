<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';
import { createLabStudioEnvironment, createLabStudioLights } from '../utils/labStudioEnv.js';

const SCENERY_ITEMS = [
  { id: 'seastack', biome: 1, label: 'S1 · Sea Stack (Rocher)', dist: 24 },
  { id: 'oilrig', biome: 1, label: 'S1 · Offshore Oil Rig (V0 Standard)', dist: 38 },
  { id: 'oilrig1', biome: 1, label: 'S1 · Offshore Oil Rig (V1 Miroir)', dist: 38 },
  { id: 'oilrig2', biome: 1, label: 'S1 · Offshore Oil Rig (V2 Derrick Arrière)', dist: 38 },
  { id: 'oilrig3', biome: 1, label: 'S1 · Offshore Oil Rig (V3 Tribord)', dist: 38 },
  { id: 'radar', biome: 1, label: 'S1 · Radar Bastion', dist: 30 },
  { id: 'canyoncliff', biome: 2, label: 'S2 · Canyon Cliff (Falaise)', dist: 42 },
  { id: 'butte', biome: 2, label: 'S2 · Desert Butte (Rocher)', dist: 32 },
  { id: 'bridge', biome: 2, label: 'S2 · Canyon Bridge (Pont)', dist: 46 },
  { id: 'boulder', biome: 2, label: 'S2 · River Boulder (Rocher)', dist: 14 },
  { id: 'junglearch', biome: 3, label: 'S3 · Jungle Arch (Pont/Arche)', dist: 44 },
  { id: 'junglebank', biome: 3, label: 'S3 · Jungle Bank (Berge)', dist: 36 },
  { id: 'islet', biome: 3, label: 'S3 · Jungle Islet (Îlot)', dist: 22 },
  { id: 'snag', biome: 3, label: 'S3 · Flooded Snags', dist: 20 },
  { id: 'carbet', biome: 3, label: 'S3 · Riverside Carbet', dist: 16 },
  { id: 'raft', biome: 3, label: 'S3 · River Raft', dist: 14 },
  { id: 'waterfall', biome: 3, label: 'S3 · Waterfall Plateau (Falaise)', dist: 58 },
];

const BIOME_NAMES = { 1: 'S1 Océan', 2: 'S2 Canyon Arizona', 3: 'S3 Jungle Amazonie' };

const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
const initialFromUrl = urlParams?.get('model') ?? null;
const selectedId = ref(SCENERY_ITEMS.some((x) => x.id === initialFromUrl) ? initialFromUrl : 'seastack');
const lightMode = ref('biome'); // 'biome' | 'studio'
const iblOn = ref(true);
const pomOn = ref(urlParams?.get('pom') !== '0');
const aoParam = urlParams?.get('ao');
const aoView = ref(['full', 'debug', 'off'].includes(aoParam) ? aoParam : 'full'); // 'full' | 'debug' | 'off'
const aoProbeInfo = ref(null);
const wireframe = ref(urlParams?.get('wireframe') === '1');
const autoRotate = ref(true);
const isolatedMatKey = ref(null);
const entityMeta = ref({ tris: 0, meshes: 0, size: [0, 0, 0], biome: 2 });
const inspectedMaterials = ref([]);
const viewportRef = ref(null);

const selectedItem = computed(() => SCENERY_ITEMS.find((x) => x.id === selectedId.value) || SCENERY_ITEMS[0]);
const canvasRefs = new Map();
const setMapCanvas = (key, el) => (el ? canvasRefs.set(key, el) : canvasRefs.delete(key));

let THREE = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let loop = null;
let resizeObserver = null;
let textures = null;
let materials = null;
let matKeyByInstance = new Map();
let texNameByInstance = new Map();
let reliefScaleUniform = { value: 0.016 };
let matsModule = null;
let paletteModule = null;
let aoBakerModule = null;
let aoUnwrapModule = null;
let aoTexModule = null;
let aoManifestByAtlasId = new Map();
let builders = {};
let studioEnvTex = null;
let biomeLights = null;
let studioLights = null;
let currentGroup = null;
let aoRayGroup = null;
let raycaster = null;
let pointerDownXY = null;

function hexOf(c) {
  return c?.isColor ? `#${c.getHexString()}` : null;
}

function drawTexturePreview(canvas, tex, channel = 'rgb') {
  if (!canvas || !tex?.image) return;
  const img = tex.image;
  const w = img.width || 64;
  const h = img.height || 64;
  const sz = 96;
  canvas.width = sz;
  canvas.height = sz;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  if (!img.data) {
    if (channel === 'rgb') {
      ctx.drawImage(img, 0, 0, sz, sz);
      return;
    }
    const tmp = document.createElement('canvas');
    tmp.width = sz;
    tmp.height = sz;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(img, 0, 0, sz, sz);
    const id = tctx.getImageData(0, 0, sz, sz);
    const d = id.data;
    const chIdx = channel === 'r' ? 0 : channel === 'g' ? 1 : 3;
    for (let i = 0; i < sz * sz; i++) {
      const p = i * 4;
      const v = d[p + chIdx];
      d[p] = d[p + 1] = d[p + 2] = v;
      d[p + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return;
  }
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const tctx = tmp.getContext('2d');
  const out = tctx.createImageData(w, h);
  const src = img.data;
  const dst = out.data;
  const isR8 = src.length === w * h;
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    if (isR8) {
      const v = src[i];
      dst[p] = dst[p + 1] = dst[p + 2] = v;
    } else if (channel === 'rgb') {
      dst[p] = src[p];
      dst[p + 1] = src[p + 1];
      dst[p + 2] = src[p + 2];
    } else {
      const v = src[p + (channel === 'r' ? 0 : channel === 'g' ? 1 : 3)];
      dst[p] = dst[p + 1] = dst[p + 2] = v;
    }
    dst[p + 3] = 255;
  }
  tctx.putImageData(out, 0, 0);
  ctx.drawImage(tmp, 0, 0, sz, sz);
}

function detectWarnings(key, m, texNames, uvSpan, maxDim) {
  const w = [];
  if (texNames.map === 'barkMap' && texNames.normalMap === 'rockNormalMap') {
    w.push('bark utilise rockNormalMap (pas de normalMap écorce dédiée)');
  }
  if ((key === 'jungleEarthMat' || key === 'jungleGrassMat') && texNames.map === 'foliageMap') {
    w.push('réutilise foliageMap/foliageNormalMap (pas de texture sol/herbe)');
  }
  if (key === 'canyonBridgeMat' && texNames.map === 'armorMap') {
    w.push('tablier de pont réutilise armorMap sci-fi riveté');
  }
  if (m.map && m.normalMap && m.map.repeat.x !== m.normalMap.repeat.x) {
    w.push(`repeat désaligné : map ${m.map.repeat.x}× vs normal ${m.normalMap.repeat.x}×`);
  }
  if (m.map && uvSpan.maxU <= 1.05 && uvSpan.maxV <= 1.05 && maxDim >= 12) {
    const texW = m.map.image?.width || 256;
    const cmPerTexel = ((maxDim / texW) * 100).toFixed(1);
    w.push(`UV [0..1] étiré sur ~${maxDim.toFixed(0)} m (~${cmPerTexel} cm/texel en ${texW}²)`);
  }
  if (m.emissive && m.emissive.getHex() !== 0) {
    w.push(`emissive plat #${m.emissive.getHexString()} (écrase le contraste ombres)`);
  }
  return w;
}

function inspectGroup(group) {
  const byMat = new Map();
  let totalTris = 0;
  let totalMeshes = 0;
  const box = new THREE.Box3().setFromObject(group);
  const sizeVec = new THREE.Vector3();
  box.getSize(sizeVec);
  const maxDim = Math.max(sizeVec.x, sizeVec.y, sizeVec.z);

  group.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || !obj.material) return;
    totalMeshes++;
    const geo = obj.geometry;
    const tris = geo.index ? geo.index.count / 3 : (geo.attributes.position?.count || 0) / 3;
    totalTris += Math.round(tris);
    const uv = geo.attributes.uv;
    let maxU = 0;
    let maxV = 0;
    if (uv) {
      for (let i = 0; i < uv.count; i++) {
        maxU = Math.max(maxU, Math.abs(uv.getX(i)));
        maxV = Math.max(maxV, Math.abs(uv.getY(i)));
      }
    }
    const hasAoUv = Boolean(geo.attributes?.aAoUv);
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of list) {
      if (!byMat.has(m)) {
        const key = matKeyByInstance.get(m) || m.name || m.type;
        const bakedAoU = m.userData?.bakedAoUniforms;
        const bakedAoTex = hasAoUv && bakedAoU?.uBakedAoWeight?.value > 0.5 ? bakedAoU.uBakedAoMap?.value : null;
        const texNames = {
          map: texNameByInstance.get(m.map) || null,
          normalMap: texNameByInstance.get(m.normalMap) || null,
          aoMap: texNameByInstance.get(m.aoMap) || null,
          roughnessMap: texNameByInstance.get(m.roughnessMap) || null,
          bakedAoMap: bakedAoTex ? texNameByInstance.get(bakedAoTex) || 'bakedAoR8' : null,
        };
        const mapW = m.map?.image?.width || m.normalMap?.image?.width || null;
        byMat.set(m, {
          key,
          mat: m,
          bakedAoTex,
          type: m.type,
          color: hexOf(m.color),
          emissive: m.emissive && m.emissive.getHex() !== 0 ? hexOf(m.emissive) : null,
          roughness: typeof m.roughness === 'number' ? m.roughness.toFixed(2) : '—',
          metalness: typeof m.metalness === 'number' ? m.metalness.toFixed(2) : '—',
          aoInt: typeof m.aoMapIntensity === 'number' ? m.aoMapIntensity.toFixed(2) : '—',
          texRes: mapW ? `${mapW}×${mapW}` : 'Aucune',
          repeat: m.map ? `${m.map.repeat.x}×${m.map.repeat.y}` : '—',
          hasPom: Boolean(m.userData?.reliefHeightUniform),
          hasWet: (m.userData?.wetnessWeightUniform?.value || 0) > 0.01,
          hasBakedAo: Boolean(bakedAoTex),
          giMode: m.userData?.giManaged ? (m.userData.giPreferVertex ? 'Vertex GI' : 'Frag GI') : 'Aucun',
          hasSpecularAA: Boolean(m.userData?.giManaged),
          texNames,
          meshes: 0,
          tris: 0,
          maxU: 0,
          maxV: 0,
        });
      }
      const rec = byMat.get(m);
      if (hasAoUv && !rec.hasBakedAo) {
        const bakedAoU = m.userData?.bakedAoUniforms;
        const bakedAoTex = bakedAoU?.uBakedAoWeight?.value > 0.5 ? bakedAoU.uBakedAoMap?.value : null;
        if (bakedAoTex) {
          rec.bakedAoTex = bakedAoTex;
          rec.hasBakedAo = true;
          rec.texNames.bakedAoMap = texNameByInstance.get(bakedAoTex) || 'bakedAoR8';
        }
      }
      rec.meshes++;
      rec.tris += Math.round(tris);
      rec.maxU = Math.max(rec.maxU, maxU);
      rec.maxV = Math.max(rec.maxV, maxV);
    }
  });

  const rows = [...byMat.values()].map((r) => ({
    ...r,
    uvSpan: r.maxU > 0 || r.maxV > 0 ? `${r.maxU.toFixed(1)} × ${r.maxV.toFixed(1)}` : '—',
    warnings: detectWarnings(r.key, r.mat, r.texNames, { maxU: r.maxU, maxV: r.maxV }, maxDim),
  }));

  entityMeta.value = {
    tris: totalTris,
    meshes: totalMeshes,
    size: [sizeVec.x, sizeVec.y, sizeVec.z],
    biome: selectedItem.value.biome,
  };
  inspectedMaterials.value = rows;

  nextTick(() => {
    for (const r of rows) {
      const m = r.mat;
      if (m.map) drawTexturePreview(canvasRefs.get(`${r.key}:map`), m.map, 'rgb');
      if (m.normalMap) drawTexturePreview(canvasRefs.get(`${r.key}:norm`), m.normalMap, 'rgb');
      if (m.aoMap) {
        drawTexturePreview(canvasRefs.get(`${r.key}:ao`), m.aoMap, 'r');
        drawTexturePreview(canvasRefs.get(`${r.key}:rough`), m.aoMap, 'g');
        drawTexturePreview(canvasRefs.get(`${r.key}:height`), m.aoMap, 'a');
      }
      if (r.bakedAoTex) drawTexturePreview(canvasRefs.get(`${r.key}:bakedAo`), r.bakedAoTex, 'r');
    }
  });
}

function applyLightingMode() {
  if (!scene || !biomeLights || !studioLights) return;
  const isBiome = lightMode.value === 'biome';
  biomeLights.sun.visible = biomeLights.hemi.visible = isBiome;
  studioLights.key.visible =
    studioLights.rim.visible =
    studioLights.bounce.visible =
    studioLights.hemi.visible =
      !isBiome;
  if (isBiome && paletteModule) {
    const pal =
      paletteModule.BIOME_LIGHTING_PALETTE[selectedItem.value.biome] || paletteModule.BIOME_LIGHTING_PALETTE[1];
    biomeLights.sun.color.setHex(pal.sun);
    biomeLights.hemi.color.setHex(pal.hemiSky);
    biomeLights.hemi.groundColor.setHex(pal.hemiGround);
    scene.background = new THREE.Color(pal.fog).multiplyScalar(0.32);
  } else {
    scene.background = new THREE.Color(0x0b1220);
  }
  scene.environment = iblOn.value ? studioEnvTex : null;
  scene.environmentIntensity = iblOn.value ? (isBiome ? 0.62 : 0.85) : 0.0;
}

function applyMaterialToggles() {
  if (!currentGroup || !matsModule) return;
  reliefScaleUniform.value = pomOn.value ? 0.016 : 0.0;
  matsModule.syncAoUniforms(
    { aoMode: aoView.value === 'off' ? 0 : 2, aoIntensity: 1.0 },
    aoView.value === 'debug'
  );
  matsModule.SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable.value = 1.0;

  currentGroup.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    let match = false;
    for (const m of list) {
      if ('wireframe' in m) m.wireframe = wireframe.value;
      if (m.userData?.reliefScaleUniform) {
        const want = pomOn.value;
        const had = Boolean(m.defines?.USE_RELIEF);
        if (want !== had) {
          m.defines = m.defines || {};
          if (want) m.defines.USE_RELIEF = 1;
          else delete m.defines.USE_RELIEF;
          m.needsUpdate = true;
        }
      }
      if (!isolatedMatKey.value || (matKeyByInstance.get(m) || m.name || m.type) === isolatedMatKey.value)
        match = true;
    }
    obj.visible = match;
  });
}

function clearAoProbe() {
  aoProbeInfo.value = null;
  if (!aoRayGroup) return;
  aoRayGroup.parent?.remove(aoRayGroup);
  aoRayGroup.traverse((o) => {
    o.geometry?.dispose?.();
    o.material?.dispose?.();
  });
  aoRayGroup = null;
}

function sampleBakedAoTexel(hit) {
  const geo = hit.object?.geometry;
  const aAoUv = geo?.attributes?.aAoUv;
  const u = hit.object?.material?.userData?.bakedAoUniforms;
  const tex = u?.uBakedAoWeight?.value > 0.5 ? u.uBakedAoMap?.value : null;
  if (!aAoUv || !tex?.image?.data || !hit.face) return null;
  const expectedId = hit.object?.userData?.aoAtlasId || geo?.userData?.aoAtlasId || null;
  if (expectedId && tex.name && tex.name !== expectedId) return null;
  const pos = geo.attributes.position;
  const invMat = new THREE.Matrix4().copy(hit.object.matrixWorld).invert();
  const localPt = hit.point.clone().applyMatrix4(invMat);
  const tri = new THREE.Triangle(
    new THREE.Vector3().fromBufferAttribute(pos, hit.face.a),
    new THREE.Vector3().fromBufferAttribute(pos, hit.face.b),
    new THREE.Vector3().fromBufferAttribute(pos, hit.face.c)
  );
  const bary = new THREE.Vector3();
  tri.getBarycoord(localPt, bary);
  const uCoord =
    aAoUv.getX(hit.face.a) * bary.x + aAoUv.getX(hit.face.b) * bary.y + aAoUv.getX(hit.face.c) * bary.z;
  const vCoord =
    aAoUv.getY(hit.face.a) * bary.x + aAoUv.getY(hit.face.b) * bary.y + aAoUv.getY(hit.face.c) * bary.z;
  const gateMin = aoUnwrapModule?.BAKED_AO_UV_GATE_MIN ?? 0.0005;
  if (uCoord <= gateMin) return null;
  const { width: w, height: h, data } = tex.image;
  const px = Math.max(0, Math.min(w - 1, Math.floor(uCoord * w)));
  const pyRaw = Math.max(0, Math.min(h - 1, Math.floor(vCoord * h)));
  const py = tex.flipY ? h - 1 - pyRaw : pyRaw;
  const stride = tex.format === THREE.RedFormat ? 1 : 4;
  return { ao: data[(py * w + px) * stride] / 255, atlasId: expectedId || tex.name || null };
}

function renderAoProbeOverlay(probe) {
  clearAoProbe();
  if (!probe || !currentGroup || !THREE) return;
  const g = new THREE.Group();
  const [ox, oy, oz] = probe.origin;
  const [nx, ny, nz] = probe.normal;
  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(0.15, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, depthTest: true, depthWrite: true })
  );
  marker.position.set(ox, oy, oz);
  g.add(marker);

  const pos = [ox, oy, oz, ox + nx * 1.6, oy + ny * 1.6, oz + nz * 1.6];
  const col = [0.22, 0.74, 0.97, 0.22, 0.74, 0.97];
  const isBvh = probe.mode === 'bvh-pixel';
  const maxOcc = Math.max(0.06, probe.rays[0]?.occ || 0.06);
  for (const r of probe.rays) {
    let cr, cg, cb;
    if (isBvh && !r.hit) {
      [cr, cg, cb] = [0.18, 0.72, 0.48];
    } else {
      const t = Math.min(1, r.occ / maxOcc);
      [cr, cg, cb] = [0.25 + 0.75 * t, 0.82 * (1 - t * 0.74), 0.22 * (1 - t)];
    }
    pos.push(ox, oy, oz, r.target[0], r.target[1], r.target[2]);
    col.push(cr, cg, cb, cr, cg, cb);
  }
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const lines = new THREE.LineSegments(
    lineGeo,
    new THREE.LineBasicMaterial({ vertexColors: true, depthTest: true, depthWrite: true })
  );
  g.add(lines);
  currentGroup.add(g);
  aoRayGroup = g;
  aoProbeInfo.value = probe;
}

function pickAoVertexAtClient(clientX, clientY) {
  if (aoView.value !== 'debug' || !currentGroup || !renderer || !camera || !aoBakerModule || !raycaster) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  const targets = [];
  currentGroup.traverse((o) => {
    if (o.isMesh && o.visible && o.parent !== aoRayGroup && !o.material?.transparent) targets.push(o);
  });
  const hits = raycaster.intersectObjects(targets, false);
  if (!hits.length) return;
  const hit = hits[0];
  const worldNormal = hit.face?.normal
    ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
    : null;
  const sampled = sampleBakedAoTexel(hit);
  const manifestSpec = sampled?.atlasId ? aoManifestByAtlasId.get(sampled.atlasId) : null;
  const bindingMismatches = aoTexModule?.validateBakedAoBindings?.(currentGroup) || [];
  if (bindingMismatches.length) {
    console.warn('[SceneryMaterialsInspector] Baked AO binding mismatch:', bindingMismatches);
  }
  const probe =
    sampled !== null
      ? aoBakerModule.inspectGroupBakedAoRays(currentGroup, hit.point, {
          worldNormal,
          maxDist: manifestSpec?.maxDist ?? currentGroup.userData?.aoBakeOpts?.radius ?? 7.0,
          groundPlane: manifestSpec ? manifestSpec.groundPlane : { y: 0, strength: 0.36 },
          sampledMapAo: sampled.ao,
        })
      : aoBakerModule.inspectGroupVertexAO(currentGroup, hit.point, {
          ...(currentGroup.userData?.aoBakeOpts || {}),
          worldNormal,
        });
  renderAoProbeOverlay(probe);
}

function loadSelectedScenery() {
  if (!scene || !builders[selectedId.value]) return;
  clearAoProbe();
  if (currentGroup) {
    scene.remove(currentGroup);
    currentGroup.traverse((o) => o.geometry?.dispose?.());
    currentGroup = null;
  }
  isolatedMatKey.value = null;
  const g = builders[selectedId.value](materials);
  g.traverse((o) => {
    if (!o.isMesh) return;
    const isOpaque = !o.material?.transparent && !o.material?.isShaderMaterial && !o.material?.isMeshBasicMaterial;
    o.castShadow = isOpaque;
    o.receiveShadow = isOpaque;
  });
  const box = new THREE.Box3().setFromObject(g);
  const center = new THREE.Vector3();
  box.getCenter(center);
  g.position.set(-center.x, -box.min.y, -center.z);
  scene.add(g);
  currentGroup = g;

  const size = new THREE.Vector3();
  box.getSize(size);
  const dist = selectedItem.value.dist || Math.max(size.x, size.y, size.z) * 1.45;
  camera.position.set(dist * 0.72, Math.max(size.y * 0.65, dist * 0.34), dist * 0.78);
  controls.target.set(0, size.y * 0.42, 0);
  controls.update();

  applyLightingMode();
  applyMaterialToggles();
  inspectGroup(g);
}

function toggleIsolate(key) {
  isolatedMatKey.value = isolatedMatKey.value === key ? null : key;
  applyMaterialToggles();
}

onMounted(async () => {
  if (typeof window === 'undefined' || !viewportRef.value) return;
  const [
    threeMod,
    orbitMod,
    texMod,
    matMod,
    palMod,
    aoMod,
    aoUnwrapMod,
    aoTexMod,
    aoManifestMod,
    s1Mod,
    s2Mod,
    s3Mod,
  ] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/materials.js'),
    import('../../../../src/graphics/palette.js'),
    import('../../../../src/graphics/aoBaker.js'),
    import('../../../../src/graphics/aoAtlasUnwrapper.js'),
    import('../../../../src/graphics/aoTextures.js'),
    import('../../../../assets/ao/manifest.json'),
    import('../../../../src/entities/scenery.js'),
    import('../../../../src/entities/canyonScenery.js'),
    import('../../../../src/entities/jungleScenery.js'),
  ]);
  THREE = threeMod;
  matsModule = matMod;
  paletteModule = palMod;
  aoBakerModule = aoMod;
  aoUnwrapModule = aoUnwrapMod;
  aoTexModule = aoTexMod;
  const manifestData = aoManifestMod?.default || aoManifestMod;
  aoManifestByAtlasId = new Map((manifestData?.atlases || []).map((a) => [`${a.id}_ao`, a]));
  raycaster = new THREE.Raycaster();

  const el = viewportRef.value;
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(el.clientWidth || 720, 420);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  el.innerHTML = '';
  el.appendChild(renderer.domElement);
  renderer.domElement.addEventListener('pointerdown', (e) => {
    pointerDownXY = [e.clientX, e.clientY];
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!pointerDownXY) return;
    const dist = Math.hypot(e.clientX - pointerDownXY[0], e.clientY - pointerDownXY[1]);
    pointerDownXY = null;
    if (dist < 5) pickAoVertexAtClient(e.clientX, e.clientY);
  });

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(48, (el.clientWidth || 720) / 420, 0.2, 600);
  controls = new orbitMod.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  studioEnvTex = createLabStudioEnvironment(THREE, renderer);
  studioLights = createLabStudioLights(THREE, scene);
  biomeLights = {
    sun: new THREE.DirectionalLight(0xffcf94, 2.4),
    hemi: new THREE.HemisphereLight(0x8bb6e0, 0x223a4e, 0.55),
  };
  biomeLights.sun.position.set(60, 85, 50);
  biomeLights.sun.castShadow = true;
  biomeLights.sun.shadow.mapSize.set(1024, 1024);
  Object.assign(biomeLights.sun.shadow.camera, { near: 10, far: 220, left: -34, right: 34, top: 34, bottom: -34 });
  biomeLights.sun.shadow.bias = -0.0006;
  biomeLights.sun.shadow.normalBias = 0.08;
  if (studioLights.key) {
    studioLights.key.castShadow = true;
    studioLights.key.shadow.mapSize.set(1024, 1024);
    Object.assign(studioLights.key.shadow.camera, {
      near: 5,
      far: 180,
      left: -34,
      right: 34,
      top: 34,
      bottom: -34,
    });
    studioLights.key.shadow.bias = -0.0006;
    studioLights.key.shadow.normalBias = 0.08;
  }
  matMod.SHARED_RELIEF_UNIFORMS.uReliefSunDir.value.copy(biomeLights.sun.position).normalize();
  scene.add(biomeLights.sun, biomeLights.hemi);

  const grid = new THREE.GridHelper(90, 30, 0x334155, 0x1e293b);
  grid.position.y = -0.02;
  scene.add(grid);

  textures = texMod.buildTextures({ size: 256, rockSize: 512, deferSector3: false });
  matMod.setActiveGiShaderMode('off');
  materials = matMod.createMaterialLibrary(textures, reliefScaleUniform);
  await Promise.all([
    texMod.hydratePhotogrammetryRockTextures(textures, materials, {
      useLite: false,
      anisotropy: 8,
      urls: {
        albedo: new URL('../../../../assets/textures/rock_s1_albedo.webp', import.meta.url).href,
        normal: new URL('../../../../assets/textures/rock_s1_normal.webp', import.meta.url).href,
        ormh: new URL('../../../../assets/textures/rock_s1_ormh-lite.webp', import.meta.url).href,
      },
    }),
    texMod.hydratePhotogrammetryOilRigTextures(textures, materials, {
      useLite: false,
      anisotropy: 8,
      urls: {
        albedo: new URL('../../../../assets/textures/oilrig_s1_albedo.webp', import.meta.url).href,
        normal: new URL('../../../../assets/textures/oilrig_s1_normal.webp', import.meta.url).href,
        ormh: new URL('../../../../assets/textures/oilrig_s1_ormh-lite.webp', import.meta.url).href,
      },
    }),
    texMod.hydratePhotogrammetryCanyonTextures(textures, materials, {
      useLite: false,
      anisotropy: 8,
      urls: {
        albedo: new URL('../../../../assets/textures/rock_s2_albedo.webp', import.meta.url).href,
        normal: new URL('../../../../assets/textures/rock_s2_normal.webp', import.meta.url).href,
        ormh: new URL('../../../../assets/textures/rock_s2_ormh-lite.webp', import.meta.url).href,
      },
    }),
    texMod.hydrateBakedAoAtlases(textures, materials, {
      urls: {
        s1_radar_bastion: new URL('../../../../assets/ao/s1_radar_bastion_ao.webp', import.meta.url).href,
        s1_oil_rig: new URL('../../../../assets/ao/s1_oil_rig_ao.webp', import.meta.url).href,
        s1_sea_stacks: new URL('../../../../assets/ao/s1_sea_stacks_ao.webp', import.meta.url).href,
        s1_boss_iron_bastion: new URL('../../../../assets/ao/s1_boss_iron_bastion_ao.webp', import.meta.url).href,
        s2_canyon_cliff: new URL('../../../../assets/ao/s2_canyon_cliff_ao.webp', import.meta.url).href,
        s2_desert_butte: new URL('../../../../assets/ao/s2_desert_butte_ao.webp', import.meta.url).href,
        s2_river_boulder: new URL('../../../../assets/ao/s2_river_boulder_ao.webp', import.meta.url).href,
        s2_canyon_bridge: new URL('../../../../assets/ao/s2_canyon_bridge_ao.webp', import.meta.url).href,
        s2_boss_canyon_goliath: new URL('../../../../assets/ao/s2_boss_canyon_goliath_ao.webp', import.meta.url)
          .href,
        s3_jungle_bank: new URL('../../../../assets/ao/s3_jungle_bank_ao.webp', import.meta.url).href,
        s3_flooded_snags: new URL('../../../../assets/ao/s3_flooded_snags_ao.webp', import.meta.url).href,
        s3_jungle_islet: new URL('../../../../assets/ao/s3_jungle_islet_ao.webp', import.meta.url).href,
        s3_riverside_carbet: new URL('../../../../assets/ao/s3_riverside_carbet_ao.webp', import.meta.url).href,
        s3_river_raft: new URL('../../../../assets/ao/s3_river_raft_ao.webp', import.meta.url).href,
        s3_jungle_arch: new URL('../../../../assets/ao/s3_jungle_arch_ao.webp', import.meta.url).href,
        s3_waterfall_plateau: new URL('../../../../assets/ao/s3_waterfall_plateau_ao.webp', import.meta.url).href,
        s3_boss_amazon_boa: new URL('../../../../assets/ao/s3_boss_amazon_boa_ao.webp', import.meta.url).href,
      },
    }),
  ]);
  texNameByInstance = new Map(
    Object.entries(textures)
      .filter(([, v]) => v?.isTexture)
      .map(([k, v]) => [v, k])
  );
  matKeyByInstance = new Map(
    Object.entries(materials)
      .filter(([, v]) => v?.isMaterial)
      .map(([k, v]) => [v, k])
  );

  builders = {
    seastack: (m) => s1Mod.createSeaStack(m, true),
    oilrig: (m) => s1Mod.createOffshoreOilRig(m, 0),
    oilrig1: (m) => s1Mod.createOffshoreOilRig(m, 1),
    oilrig2: (m) => s1Mod.createOffshoreOilRig(m, 2),
    oilrig3: (m) => s1Mod.createOffshoreOilRig(m, 3),
    radar: (m) => s1Mod.createRadarBastion(m),
    canyoncliff: (m) => s2Mod.createCanyonCliff(m, 0),
    butte: (m) => s2Mod.createDesertButte(m, true),
    bridge: (m) => s2Mod.createCanyonBridge(m),
    boulder: (m) => s2Mod.createRiverBoulder(m),
    junglearch: (m) => s3Mod.createJungleArch(m),
    junglebank: (m) => s3Mod.createJungleBank(m, 0, false),
    islet: (m) => s3Mod.createJungleIslet(m, 0),
    snag: (m) => s3Mod.createFloodedSnags(m, 0),
    carbet: (m) => s3Mod.createRiversideCarbet(m, 0),
    raft: (m) => s3Mod.createRiverRaft(m, 0),
    waterfall: (m) => s3Mod.createWaterfallPlateau(m, null, null),
  };

  loadSelectedScenery();

  resizeObserver = new ResizeObserver(() => {
    const w = el.clientWidth || 720;
    camera.aspect = w / 420;
    camera.updateProjectionMatrix();
    renderer.setSize(w, 420);
  });
  resizeObserver.observe(el);

  let prev = performance.now();
  loop = startViewportLoop(el, (now) => {
    const dt = Math.min(0.05, (now - prev) * 0.001);
    prev = now;
    if (autoRotate.value && currentGroup) currentGroup.rotation.y += dt * 0.22;
    controls.update();
    renderer.render(scene, camera);
  });
});

watch(selectedId, () => loadSelectedScenery());
watch([lightMode, iblOn], () => applyLightingMode());
watch([pomOn, aoView, wireframe], () => {
  if (aoView.value !== 'debug') clearAoProbe();
  applyMaterialToggles();
});

onBeforeUnmount(() => {
  disposeThreeViewer({ loop, resizeObserver, controls, scene, textures, renderer });
  studioEnvTex?.dispose?.();
});
</script>

<template>
  <div class="smi-root">
    <div class="smi-toolbar">
      <label class="smi-select-wrap">
        <span>Élément de décor :</span>
        <select v-model="selectedId" class="smi-select">
          <option v-for="item in SCENERY_ITEMS" :key="item.id" :value="item.id">{{ item.label }}</option>
        </select>
      </label>

      <div class="smi-controls">
        <button
          :class="['smi-btn', { active: lightMode === 'biome' }]"
          @click="lightMode = lightMode === 'biome' ? 'studio' : 'biome'"
        >
          Éclairage : {{ lightMode === 'biome' ? BIOME_NAMES[entityMeta.biome] : 'Studio 3-Points' }}
        </button>
        <button :class="['smi-btn', { active: iblOn }]" @click="iblOn = !iblOn">
          IBL {{ iblOn ? 'ON' : 'OFF' }}
        </button>
        <button :class="['smi-btn', { active: pomOn }]" @click="pomOn = !pomOn">
          POM {{ pomOn ? '0.016' : 'OFF' }}
        </button>
        <button
          :class="['smi-btn', { active: aoView !== 'off' }]"
          @click="aoView = aoView === 'full' ? 'debug' : aoView === 'debug' ? 'off' : 'full'"
        >
          AO : {{ aoView }}
        </button>
        <button :class="['smi-btn', { active: wireframe }]" @click="wireframe = !wireframe">Wireframe</button>
        <button :class="['smi-btn', { active: autoRotate }]" @click="autoRotate = !autoRotate">Rotation</button>
      </div>
    </div>

    <div class="smi-viewport-wrap">
      <div ref="viewportRef" class="smi-viewport" />
      <div v-if="aoView === 'debug'" class="smi-ao-chip">
        <template v-if="aoProbeInfo">
          <span v-if="aoProbeInfo.mode === 'bvh-pixel'">
            BVH Pixel · Map R8 {{ aoProbeInfo.bakedAo.toFixed(2) }} · Raytrace
            {{ aoProbeInfo.finalAo.toFixed(2) }} ({{ aoProbeInfo.hitCount }}/{{ aoProbeInfo.nRays }} hits · struct
            {{ aoProbeInfo.structAo.toFixed(2) }} · hemi {{ aoProbeInfo.hemiAo.toFixed(2) }} · R={{
              aoProbeInfo.radius
            }}m)
          </span>
          <span v-else>
            Vertex AO {{ (aoProbeInfo.bakedAo ?? aoProbeInfo.finalAo).toFixed(2) }} (struct
            {{ aoProbeInfo.structAo.toFixed(2) }} · hemi {{ aoProbeInfo.hemiAo.toFixed(2) }} · sol
            {{ aoProbeInfo.groundAo.toFixed(2) }}) · {{ aoProbeInfo.totalDiscs }} disques (R={{
              aoProbeInfo.radius
            }}m)
          </span>
          <button class="smi-ao-clear" @click="clearAoProbe">✕</button>
        </template>
        <span v-else
          >Mode AO Debug : cliquez sur le modèle pour tracer les rayons d'occlusion (BVH R8 / Vertex)</span
        >
      </div>
      <div class="smi-hud">
        <span>{{ selectedItem.label }}</span>
        <span>{{ entityMeta.meshes }} meshes · {{ entityMeta.tris }} tris</span>
        <span
          >{{ entityMeta.size[0].toFixed(1) }} × {{ entityMeta.size[1].toFixed(1) }} ×
          {{ entityMeta.size[2].toFixed(1) }} m</span
        >
        <span v-if="isolatedMatKey" class="smi-iso-pill" @click="toggleIsolate(isolatedMatKey)">
          Isolé : {{ isolatedMatKey }} ✕
        </span>
      </div>
    </div>

    <div class="smi-cards">
      <div
        v-for="m in inspectedMaterials"
        :key="m.key"
        :class="['smi-card', { isolated: isolatedMatKey === m.key }]"
        @click="toggleIsolate(m.key)"
      >
        <div class="smi-card-head">
          <div class="smi-card-title">
            <span v-if="m.color" class="smi-swatch" :style="{ background: m.color }" :title="`color ${m.color}`" />
            <span
              v-if="m.emissive"
              class="smi-swatch smi-swatch-em"
              :style="{ background: m.emissive }"
              :title="`emissive ${m.emissive}`"
            />
            <code>{{ m.key }}</code>
            <span class="smi-type">{{ m.type }}</span>
          </div>
          <span class="smi-geo-stat">{{ m.meshes }} mesh · {{ m.tris }} tris · UV {{ m.uvSpan }}</span>
        </div>

        <div class="smi-badges">
          <span class="smi-badge">Rough {{ m.roughness }}</span>
          <span class="smi-badge">Metal {{ m.metalness }}</span>
          <span class="smi-badge">AO {{ m.aoInt }}</span>
          <span class="smi-badge">Tex {{ m.texRes }} ({{ m.repeat }})</span>
          <span :class="['smi-badge', m.hasPom ? 'ok' : 'muted']">POM {{ m.hasPom ? 'ON' : 'OFF' }}</span>
          <span :class="['smi-badge', m.hasWet ? 'ok' : 'muted']">Wet {{ m.hasWet ? 'ON' : 'OFF' }}</span>
          <span v-if="m.hasBakedAo" class="smi-badge ok">Baked AO R8</span>
          <span class="smi-badge">{{ m.giMode }}</span>
          <span v-if="m.hasSpecularAA" class="smi-badge ok">SpecAA</span>
        </div>

        <div v-if="m.warnings.length" class="smi-warns">
          <div v-for="(w, i) in m.warnings" :key="i" class="smi-warn">⚠ {{ w }}</div>
        </div>

        <div v-if="m.texNames.map || m.texNames.normalMap || m.texNames.aoMap" class="smi-maps">
          <div v-if="m.texNames.map" class="smi-map-slot">
            <canvas :ref="(el) => setMapCanvas(`${m.key}:map`, el)" />
            <span
              >Albedo<br /><code>{{ m.texNames.map }}</code></span
            >
          </div>
          <div v-if="m.texNames.normalMap" class="smi-map-slot">
            <canvas :ref="(el) => setMapCanvas(`${m.key}:norm`, el)" />
            <span
              >Normal<br /><code>{{ m.texNames.normalMap }}</code></span
            >
          </div>
          <div v-if="m.texNames.aoMap" class="smi-map-slot">
            <canvas :ref="(el) => setMapCanvas(`${m.key}:ao`, el)" />
            <span
              >AO (R)<br /><code>{{ m.texNames.aoMap }}</code></span
            >
          </div>
          <div v-if="m.texNames.aoMap" class="smi-map-slot">
            <canvas :ref="(el) => setMapCanvas(`${m.key}:rough`, el)" />
            <span
              >Rough (G)<br /><code>{{ m.texNames.aoMap }}</code></span
            >
          </div>
          <div v-if="m.texNames.aoMap" class="smi-map-slot">
            <canvas :ref="(el) => setMapCanvas(`${m.key}:height`, el)" />
            <span
              >Height (A)<br /><code>{{ m.texNames.aoMap }}</code></span
            >
          </div>
          <div v-if="m.texNames.bakedAoMap" class="smi-map-slot">
            <canvas :ref="(el) => setMapCanvas(`${m.key}:bakedAo`, el)" />
            <span
              >Baked AO (R8)<br /><code>{{ m.texNames.bakedAoMap }}</code></span
            >
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.smi-root {
  margin: 1.25rem 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}
.smi-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--vp-c-divider);
}
.smi-select-wrap {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.85rem;
  font-weight: 600;
}
.smi-select {
  padding: 0.32rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 0.84rem;
}
.smi-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.smi-btn {
  padding: 0.28rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 0.78rem;
  cursor: pointer;
}
.smi-btn.active {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}
.smi-viewport-wrap {
  position: relative;
  background: #0b1220;
}
.smi-viewport {
  width: 100%;
  height: 420px;
}
.smi-hud {
  position: absolute;
  left: 0.75rem;
  bottom: 0.65rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  font-size: 0.74rem;
  color: #e2e8f0;
  background: rgba(15, 23, 42, 0.78);
  padding: 0.3rem 0.65rem;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.25);
}
.smi-iso-pill {
  color: #38bdf8;
  cursor: pointer;
  font-weight: 600;
}
.smi-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
  gap: 0.75rem;
  padding: 0.9rem;
}
.smi-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg);
  padding: 0.75rem;
  cursor: pointer;
  transition: border-color 0.15s ease;
}
.smi-card:hover,
.smi-card.isolated {
  border-color: var(--vp-c-brand-1);
}
.smi-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.5rem;
}
.smi-card-title {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.smi-swatch {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1px solid rgba(255, 255, 255, 0.35);
}
.smi-swatch-em {
  box-shadow: 0 0 6px currentColor;
}
.smi-type,
.smi-geo-stat {
  font-size: 0.74rem;
  color: var(--vp-c-text-2);
}
.smi-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
  margin-bottom: 0.5rem;
}
.smi-badge {
  font-size: 0.72rem;
  padding: 0.14rem 0.44rem;
  border-radius: 5px;
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
}
.smi-badge.ok {
  border-color: rgba(56, 189, 248, 0.45);
  color: var(--vp-c-brand-1);
}
.smi-badge.muted {
  opacity: 0.55;
}
.smi-warns {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
  margin-bottom: 0.55rem;
}
.smi-warn {
  font-size: 0.74rem;
  color: #f59e0b;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.3);
  border-radius: 5px;
  padding: 0.2rem 0.45rem;
}
.smi-maps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.smi-map-slot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.22rem;
  width: 84px;
  text-align: center;
  font-size: 0.68rem;
  line-height: 1.2;
  color: var(--vp-c-text-2);
}
.smi-map-slot canvas {
  width: 76px;
  height: 76px;
  border-radius: 5px;
  border: 1px solid var(--vp-c-divider);
  image-rendering: pixelated;
}
.smi-map-slot code {
  font-size: 0.63rem;
  word-break: break-all;
}
.smi-ao-chip {
  position: absolute;
  top: 0.65rem;
  right: 0.75rem;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.28rem 0.6rem;
  border-radius: 7px;
  font-size: 0.72rem;
  color: #e2e8f0;
  background: rgba(15, 23, 42, 0.84);
  border: 1px solid rgba(56, 189, 248, 0.45);
  pointer-events: auto;
  z-index: 4;
}
.smi-ao-clear {
  background: transparent;
  border: 0;
  color: #38bdf8;
  cursor: pointer;
  font-size: 0.78rem;
  padding: 0 0.2rem;
}
</style>
