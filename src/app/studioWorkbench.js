// @ts-check
/**
 * Dev-only 1-Click 3D Studio Workbench (`/?studio=1&workbench=1`).
 * Dedicated WebGL2 turntable stage with analytical grid, all 31 registered entities,
 * camera presets, physics OBB wireframes, Baked AO Debug, Arwing liveries, live PBR sliders,
 * 1-click `[Éditer dans Blender]` (`POST /studio/open-blend`), Rollback, and tris/draw-call counters.
 * Stubbed to `0 B` in production `dist/` by `scripts/build_prod.mjs`.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ARWING_FINISHES, ARWING_LIVERIES, ARWING_LIVERY_KEYS } from '../core/arwingLiveries.js';
import { shouldExposeDebugApi } from '../core/debugGate.js';
import {
  STUDIO_ENTITY_IDS,
  STUDIO_ENTITY_SPECS,
  isAllowedStudioEntityId,
  resolveStudioBridgeToken,
  resolveStudioBridgeUrl,
} from '../core/studioContracts.js';
import {
  batchMatchesSceneryKind,
  collectEntityMeshTargets,
  restoreProceduralEntity,
} from '../entities/meshOverrideLoader.js';
import { ANALYTICAL_GRID_FRAG_PARS } from '../graphics/analyticalGrid.js';

const STYLE_ID = 'ib-studio-workbench-style';
const PANEL_ID = 'ib-studio-workbench-ui';
const ARWING_WORLD_SCALE = 0.68;

const CATEGORY_LABELS = Object.freeze({
  ships: 'Ships',
  enemies: 'Enemies (S1–S3)',
  bosses: 'Bosses (S1–S3)',
  scenery: 'Scenery (S1–S3)',
});

export const WORKBENCH_ENTITY_LABELS = Object.freeze({
  arwing_mk4: 'Arwing MK-IV (Player)',
  xfoil: 'S1 X-Foil Interceptor',
  frigate: 'S1 Assault Frigate',
  skimmer: 'S1 Hydro Skimmer',
  crawler: 'S2 Canyon Crawler',
  interceptor: 'S2 Canyon Interceptor',
  gunship: 'S2 Assault Gunship',
  wasp: 'S3 Amazon Wasp',
  piranha: 'S3 River Piranha',
  cayman: 'S3 Heavy Cayman',
  iron_bastion: 'Boss S1 — Iron Bastion',
  canyon_goliath: 'Boss S2 — Canyon Goliath',
  mecha_boa: 'Boss S3 — Mecha-Boa',
  oilrig: 'S1 Offshore Oil Rig',
  radar_bastion: 'S1 Radar Bastion',
  sea_stack: 'S1 Sea Stack',
  gring: 'S1 Gold Ring',
  canyon_cliff: 'S2 Canyon Cliff',
  canyon_butte: 'S2 Desert Butte',
  canyon_bridge: 'S2 Canyon Bridge',
  canyon_boulder: 'S2 River Boulder',
  jungle_bank: 'S3 Jungle Bank',
  jungle_islet: 'S3 Jungle Islet',
  jungle_carbet: 'S3 Riverside Carbet',
  jungle_raft: 'S3 River Raft',
  jungle_snags: 'S3 Flooded Snags',
  jungle_treehouse: 'S3 Jungle Treehouse',
  jungle_lily: 'S3 Giant Waterlily',
  jungle_arch: 'S3 Jungle Arch',
  waterfall: 'S3 Waterfall Plateau',
  boss_backdrop: 'S3 Boss Backdrop',
  jungle_wildlife: 'S3 Amazon Butterflies & Macaws',
});

const OBB_ROLE_COLORS = Object.freeze({
  critical: 0xff3b3b,
  weakpoint: 0xffe026,
  armor: 0x99b8e0,
  body: 0x33d9ff,
  limb: 0x94a3b8,
  heavy_structure: 0xfa913d,
  rock_terrain: 0xeb590d,
  timber_structure: 0xfacc15,
  floating_vessel: 0x38bdf8,
  foliage_canopy: 0x4ade80,
});

export const WORKBENCH_CAMERA_PRESETS = Object.freeze({
  threeQuarter: Object.freeze({ label: '3/4', azim: -0.72, elev: 0.34, distMul: 2.35, targetBias: [0, 0.05, 0] }),
  cockpit: Object.freeze({
    label: 'Cockpit',
    azim: -0.35,
    elev: 0.24,
    distMul: 1.05,
    targetBias: [0, 0.12, -0.25],
  }),
  profile: Object.freeze({
    label: 'Profil',
    azim: Math.PI / 2,
    elev: 0.1,
    distMul: 2.25,
    targetBias: [0, 0.0, 0],
  }),
  top: Object.freeze({ label: 'Top', azim: 0.0, elev: 1.46, distMul: 2.45, targetBias: [0, 0.0, 0] }),
});

/** Computes camera position & look target for a named Workbench preset given bounding sphere radius & center. */
export function computeWorkbenchCameraPose(presetKey, center, radius) {
  const preset = WORKBENCH_CAMERA_PRESETS[presetKey] || WORKBENCH_CAMERA_PRESETS.threeQuarter;
  const r = Math.max(0.8, Number(radius) || 2.5);
  const dist = r * preset.distMul;
  const cosE = Math.cos(preset.elev);
  const tx = center[0] + preset.targetBias[0] * r;
  const ty = center[1] + preset.targetBias[1] * r;
  const tz = center[2] + preset.targetBias[2] * r;
  return {
    pos: [
      tx + Math.sin(preset.azim) * cosE * dist,
      ty + Math.sin(preset.elev) * dist,
      tz + Math.cos(preset.azim) * cosE * dist,
    ],
    target: [tx, ty, tz],
  };
}

/** Converts a Studio WebSocket URL (`ws://127.0.0.1:4174`) to its companion HTTP base URL. */
export function resolveBridgeHttpBase(wsUrl) {
  const u = new URL(wsUrl);
  const proto = u.protocol === 'wss:' ? 'https:' : 'http:';
  return `${proto}//${u.host}`;
}

function buildWorkbenchCss() {
  return `
body.ib-workbench-active > *:not(canvas):not(#${PANEL_ID}) { display: none !important; }
body.ib-workbench-active canvas { position: fixed !important; inset: 0 !important; z-index: 1 !important; }
#${PANEL_ID} {
  position: fixed; top: 12px; left: 12px; z-index: 9999; width: 312px; max-height: calc(100vh - 24px);
  overflow-y: auto; padding: 12px 14px; border-radius: 10px;
  background: rgba(11, 18, 32, 0.92); border: 1px solid rgba(56, 189, 248, 0.35);
  color: #e2e8f0; font: 12px/1.4 ui-sans-serif, system-ui, -apple-system, sans-serif;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55); backdrop-filter: blur(8px);
}
#${PANEL_ID} h2 { margin: 0 0 8px; font-size: 13px; letter-spacing: 0.04em; color: #38bdf8; display: flex; justify-content: space-between; align-items: center; }
#${PANEL_ID} .wb-badge { font-size: 10px; padding: 2px 6px; border-radius: 999px; background: #1e293b; color: #94a3b8; }
#${PANEL_ID} .wb-badge.live { background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(52, 211, 153, 0.4); }
#${PANEL_ID} .wb-sec { margin-top: 9px; padding-top: 8px; border-top: 1px solid rgba(148, 163, 184, 0.16); }
#${PANEL_ID} .wb-lbl { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #94a3b8; margin-bottom: 4px; }
#${PANEL_ID} select, #${PANEL_ID} button, #${PANEL_ID} input[type="range"] { font: inherit; }
#${PANEL_ID} select { width: 100%; padding: 5px 7px; border-radius: 6px; background: #0f172a; color: #f8fafc; border: 1px solid #334155; }
#${PANEL_ID} .wb-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
#${PANEL_ID} button {
  padding: 5px 8px; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0;
  cursor: pointer; font-weight: 600; font-size: 11px;
}
#${PANEL_ID} button:hover { border-color: #38bdf8; background: #26354d; }
#${PANEL_ID} button.wb-primary { flex: 1; background: linear-gradient(135deg, #0284c7, #2563eb); border-color: #38bdf8; color: #fff; }
#${PANEL_ID} button.wb-primary:hover { filter: brightness(1.1); }
#${PANEL_ID} button.wb-active { background: #0e7490; border-color: #22d3ee; color: #fff; }
#${PANEL_ID} .wb-slider { display: grid; grid-template-columns: 74px 1fr 34px; gap: 6px; align-items: center; margin-top: 4px; }
#${PANEL_ID} .wb-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 6px; }
#${PANEL_ID} .wb-stat { background: #0f172a; border: 1px solid #1e293b; border-radius: 6px; padding: 5px 6px; text-align: center; }
#${PANEL_ID} .wb-stat b { display: block; font-size: 13px; color: #f8fafc; font-variant-numeric: tabular-nums; }
#${PANEL_ID} .wb-stat span { font-size: 10px; color: #94a3b8; }
#${PANEL_ID} .wb-status { margin-top: 7px; padding: 5px 7px; border-radius: 6px; background: #0f172a; color: #cbd5e1; font-size: 11px; word-break: break-word; }
`;
}

function buildAnalyticalGridMesh() {
  const geo = new THREE.PlaneGeometry(240, 240, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uMajorColor: { value: new THREE.Color(0x38bdf8) },
      uMinorColor: { value: new THREE.Color(0x1e3a5f) },
      uAxisXColor: { value: new THREE.Color(0xef4444) },
      uAxisZColor: { value: new THREE.Color(0x3b82f6) },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      varying vec3 vWorldPos;
      uniform vec3 uMajorColor;
      uniform vec3 uMinorColor;
      uniform vec3 uAxisXColor;
      uniform vec3 uAxisZColor;
      ${ANALYTICAL_GRID_FRAG_PARS}
      void main() {
        vec2 minorUv = vWorldPos.xz;
        vec2 majorUv = vWorldPos.xz * 0.2;
        float minorG = evalPristineGrid(minorUv, evalGridDeriv(minorUv), 0.032);
        float majorG = evalPristineGrid(majorUv, evalGridDeriv(majorUv), 0.024);
        float distFade = 1.0 - smoothstep(18.0, 95.0, length(vWorldPos.xz));
        vec3 col = mix(uMinorColor, uMajorColor, majorG);
        float axZ = 1.0 - smoothstep(0.0, 0.055, abs(vWorldPos.x));
        float axX = 1.0 - smoothstep(0.0, 0.055, abs(vWorldPos.z));
        col = mix(col, uAxisZColor, axZ * 0.85);
        col = mix(col, uAxisXColor, axX * 0.85);
        float alpha = clamp(minorG * 0.26 + majorG * 0.45 + max(axX, axZ) * 0.55, 0.0, 0.85) * distFade;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'workbench_analytical_grid';
  mesh.renderOrder = -1;
  return mesh;
}

function buildWorkbenchEnvironment(renderer) {
  if (!renderer?.getContext || typeof THREE.PMREMGenerator !== 'function') return null;
  const envScene = new THREE.Scene();
  const disposables = [];
  const track = (r) => (disposables.push(r), r);
  envScene.add(
    new THREE.Mesh(
      track(new THREE.SphereGeometry(28, 16, 10)),
      track(new THREE.MeshBasicMaterial({ color: 0x0b1526, side: THREE.BackSide }))
    )
  );
  const panelGeo = track(new THREE.PlaneGeometry(16, 5));
  for (const [col, x, y, z] of [
    [0xfff5e6, 7, 9, 8],
    [0x5cc8ff, -8, 5, -7],
    [0xa5f3fc, 0, 12, -4],
  ]) {
    const p = new THREE.Mesh(panelGeo, track(new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide })));
    p.position.set(x, y, z);
    p.lookAt(0, 0, 0);
    envScene.add(p);
  }
  const pmrem = track(new THREE.PMREMGenerator(renderer));
  const cubeRT = track(new THREE.WebGLCubeRenderTarget(64, { type: THREE.UnsignedByteType }));
  new THREE.CubeCamera(0.1, 50, cubeRT).update(renderer, envScene);
  const envRT = pmrem.fromCubemap(cubeRT.texture);
  for (const r of disposables) r.dispose();
  return envRT;
}

function resolveEnemySourceRoot(api, enemyKind) {
  const pool = api?.arenas?.enemyPools?.[enemyKind];
  if (pool) {
    if (!pool.slots?.length && typeof pool.hydrate === 'function') pool.hydrate();
    return pool.slots?.[0]?.mesh || null;
  }
  return api?.enemies?.find?.((e) => e?.kind === enemyKind)?.mesh || null;
}

function resolveScenerySourceRoot(api, spec) {
  if (spec.ringPool) return api?.arenas?.ringPools?.standard?.slots?.[0]?.mesh || null;
  if (spec.sceneryProp && spec.sceneryListKey) return api?.[spec.sceneryListKey]?.[spec.sceneryProp] || null;
  const list = api?.[spec.sceneryListKey || 'sceneryList'];
  if (!Array.isArray(list)) return null;
  return list.find((s) => s?.kind === spec.sceneryKind && s.mesh)?.mesh || null;
}

function resolveEntitySourceRoot(api, entityId) {
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  if (!spec) return null;
  if (spec.sector > 1 && typeof api?.hydrateSector === 'function') api.hydrateSector(spec.sector);
  if (spec.category === 'ships') return api?.arwing?.rollSpinPivot || null;
  if (spec.category === 'enemies') return resolveEnemySourceRoot(api, spec.enemyKind);
  if (spec.category === 'bosses') return api?.[spec.bossKey]?.root || api?.[spec.bossKey] || null;
  return resolveScenerySourceRoot(api, spec);
}

function appendRootMeshPairs(root, spec, group, pairs) {
  if (!root?.traverse) return;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMat = new THREE.Matrix4();
  root.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.geometry) return;
    if (m.userData?.isVfx || m.userData?.isWake) return;
    if (!m.visible && !m.name?.startsWith(spec.meshPrefix)) return;
    if (spec.namedOnly && !m.name?.startsWith(spec.meshPrefix)) return;
    const disp = new THREE.Mesh(m.geometry, m.material);
    disp.name = m.name || `${spec.meshPrefix}m${pairs.length}`;
    relMat.multiplyMatrices(invRoot, m.matrixWorld);
    relMat.decompose(disp.position, disp.quaternion, disp.scale);
    disp.castShadow = true;
    disp.receiveShadow = true;
    group.add(disp);
    pairs.push({ display: disp, src: m });
  });
}

function appendInstancedBatchPairs(api, spec, group, pairs) {
  if (spec.category !== 'scenery' || !spec.sceneryKind) return;
  const list = api?.[spec.sceneryListKey || 'sceneryList'];
  const batches = list?.shadowBatches || list?.lodSys?.batches;
  if (!Array.isArray(batches)) return;
  const batch = batches.find((b) => batchMatchesSceneryKind(b, spec.sceneryKind));
  if (!batch?.parts?.length) return;
  for (let i = 0; i < batch.parts.length; i++) {
    const part = batch.parts[i];
    const src = part?.inst;
    if (!src?.geometry) continue;
    const disp = new THREE.Mesh(src.geometry, src.material);
    disp.name = src.name || `${spec.meshPrefix}m${String(i).padStart(2, '0')}`;
    if (part.localMat?.decompose) part.localMat.decompose(disp.position, disp.quaternion, disp.scale);
    disp.castShadow = true;
    disp.receiveShadow = true;
    group.add(disp);
    pairs.push({ display: disp, src });
  }
}

function appendFallbackTargetPairs(api, entityId, group, pairs) {
  const targets = collectEntityMeshTargets(api, entityId);
  for (const [name, list] of targets.entries()) {
    const src = list[0];
    if (!src?.geometry) continue;
    const disp = new THREE.Mesh(src.geometry, src.material);
    disp.name = name;
    group.add(disp);
    pairs.push({ display: disp, src });
  }
}

function buildDisplayRigFromSource(api, entityId) {
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  const root = resolveEntitySourceRoot(api, entityId);
  const group = new THREE.Group();
  group.name = `wb_entity_${entityId}`;
  /** @type {Array<{ display: THREE.Mesh, src: THREE.Mesh }>} */
  const pairs = [];
  if (spec.category === 'scenery' && spec.sceneryKind) {
    appendInstancedBatchPairs(api, spec, group, pairs);
    if (pairs.length === 0) appendRootMeshPairs(root, spec, group, pairs);
  } else {
    appendRootMeshPairs(root, spec, group, pairs);
  }
  if (pairs.length === 0) appendFallbackTargetPairs(api, entityId, group, pairs);
  if (entityId === 'arwing_mk4') group.scale.setScalar(ARWING_WORLD_SCALE);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  const offset = new THREE.Vector3();
  if (!box.isEmpty()) {
    const center = box.getCenter(new THREE.Vector3());
    offset.set(-center.x, -box.min.y + (entityId === 'arwing_mk4' ? 0.45 : 0.02), -center.z);
    group.position.copy(offset);
  }
  group.updateMatrixWorld(true);
  const alignedBox = new THREE.Box3().setFromObject(group);
  const sphere = alignedBox.isEmpty()
    ? new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.5)
    : alignedBox.getBoundingSphere(new THREE.Sphere());
  return {
    group,
    pairs,
    offset,
    center: [sphere.center.x, sphere.center.y, sphere.center.z],
    radius: sphere.radius,
  };
}

function countRigTriangles(pairs) {
  let tris = 0;
  for (const { display } of pairs) {
    const geo = display.geometry;
    if (!geo) continue;
    if (geo.index) tris += Math.floor(geo.index.count / 3);
    else if (geo.attributes?.position) tris += Math.floor(geo.attributes.position.count / 3);
  }
  return tris;
}

function buildObbWireframeGroup(boxes, offset) {
  const grp = new THREE.Group();
  grp.name = 'wb_hitbox_obb';
  if (!Array.isArray(boxes) || boxes.length === 0) return grp;
  const boxGeo = new THREE.BoxGeometry(2, 2, 2);
  const unitEdges = new THREE.EdgesGeometry(boxGeo);
  boxGeo.dispose();
  for (const b of boxes) {
    const col = OBB_ROLE_COLORS[b.role] ?? 0x33d9ff;
    const mat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9, depthTest: false });
    const wire = new THREE.LineSegments(unitEdges, mat);
    const [cx, cy, cz] = b.center || [0, 0, 0];
    const [hx, hy, hz] = b.half || [0.5, 0.5, 0.5];
    const [rx, ry, rz] = b.rot || [0, 0, 0];
    wire.position.set(cx + offset.x, cy + offset.y, cz + offset.z);
    wire.scale.set(Math.max(0.01, hx), Math.max(0.01, hy), Math.max(0.01, hz));
    wire.rotation.set(rx, ry, rz, 'XYZ');
    wire.renderOrder = 20;
    grp.add(wire);
  }
  return grp;
}

function disposeObbGroup(grp) {
  if (!grp) return;
  const geos = new Set();
  for (const ch of grp.children) {
    const l = /** @type {any} */ (ch);
    if (l.geometry) geos.add(l.geometry);
    l.material?.dispose?.();
  }
  for (const g of geos) g.dispose?.();
}

function collectRigMaterials(pairs) {
  const seen = new Set();
  for (const { display } of pairs) {
    const list = Array.isArray(display.material) ? display.material : [display.material];
    for (const m of list) if (m) seen.add(m);
  }
  return [...seen];
}

function ensureOrigPbr(mat) {
  if (!mat.userData) mat.userData = {};
  if (!mat.userData._wbOrigPbr) {
    mat.userData._wbOrigPbr = {
      color: mat.color?.isColor ? mat.color.getHex() : null,
      emissive: mat.emissive?.isColor ? mat.emissive.getHex() : null,
      roughness: mat.roughness,
      metalness: mat.metalness,
      emissiveIntensity: mat.emissiveIntensity,
    };
  }
  return mat.userData._wbOrigPbr;
}

function restoreSingleWbPbr(mat, orig) {
  if (orig.color !== null) mat.color?.setHex?.(orig.color);
  if (orig.emissive !== null) mat.emissive?.setHex?.(orig.emissive);
  for (const k of ['roughness', 'metalness', 'emissiveIntensity']) {
    if (orig[k] !== undefined) mat[k] = orig[k];
  }
}

function patchSingleWbPbr(mat, patch) {
  if (patch.baseColor) mat.color?.set?.(patch.baseColor);
  for (const k of ['roughness', 'metalness', 'emissiveIntensity']) {
    if (patch[k] !== undefined && k in mat) mat[k] = patch[k];
  }
  if (patch.emissiveIntensity > 0 && mat.emissive?.isColor && mat.emissive.getHex() === 0 && mat.color?.isColor) {
    mat.emissive.copy(mat.color);
  }
}

function applyPbrToMaterials(materials, patch) {
  for (const mat of materials) {
    const orig = ensureOrigPbr(mat);
    if (patch.reset) restoreSingleWbPbr(mat, orig);
    else patchSingleWbPbr(mat, patch);
  }
}

function domEl(doc, tag, attrs = {}, text = '') {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'styleText') node.style.cssText = v;
    else node.setAttribute?.(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

function appendEntityOptions(doc, selectEl) {
  /** @type {Record<string, string[]>} */
  const byCat = { ships: [], enemies: [], bosses: [], scenery: [] };
  for (const id of STUDIO_ENTITY_IDS) {
    const cat = STUDIO_ENTITY_SPECS[id].category;
    if (byCat[cat]) byCat[cat].push(id);
  }
  for (const [cat, ids] of Object.entries(byCat)) {
    const grp = domEl(doc, 'optgroup', { label: `${CATEGORY_LABELS[cat]} (${ids.length})` });
    for (const id of ids) grp.appendChild(domEl(doc, 'option', { value: id }, WORKBENCH_ENTITY_LABELS[id] || id));
    selectEl.appendChild(grp);
  }
}

function appendSelectOptions(doc, selectEl, entries) {
  for (const [value, label] of entries) selectEl.appendChild(domEl(doc, 'option', { value }, label));
}

function buildPbrSection(doc) {
  const sec = domEl(doc, 'div', { className: 'wb-sec' });
  sec.appendChild(domEl(doc, 'span', { className: 'wb-lbl' }, 'PBR Live (material.patch)'));
  const colRow = domEl(doc, 'div', { className: 'wb-slider' });
  colRow.appendChild(domEl(doc, 'span', {}, 'Teinte'));
  colRow.appendChild(domEl(doc, 'input', { type: 'color', 'data-wb': 'pbr-color', value: '#eef3fa' }));
  colRow.appendChild(
    domEl(doc, 'button', { type: 'button', 'data-wb': 'pbr-reset', styleText: 'padding:2px 5px;' }, 'Rst')
  );
  sec.appendChild(colRow);
  for (const [lbl, key, max, step, val] of [
    ['Rough', 'pbr-rough', '1', '0.02', '0.30'],
    ['Metal', 'pbr-metal', '1', '0.02', '0.35'],
    ['Emissive', 'pbr-emissive', '4', '0.05', '0.00'],
  ]) {
    const row = domEl(doc, 'div', { className: 'wb-slider' });
    row.appendChild(domEl(doc, 'span', {}, lbl));
    row.appendChild(domEl(doc, 'input', { type: 'range', min: '0', max, step, value: val, 'data-wb': key }));
    row.appendChild(domEl(doc, 'span', { 'data-wb': `${key}-val` }, val));
    sec.appendChild(row);
  }
  return sec;
}

function buildStatsRow(doc) {
  const stats = domEl(doc, 'div', { className: 'wb-stats' });
  for (const [key, lbl] of [
    ['stat-tris', 'Tris'],
    ['stat-calls', 'Draw Calls'],
    ['stat-meshes', 'Meshes'],
  ]) {
    const box = domEl(doc, 'div', { className: 'wb-stat' });
    box.appendChild(domEl(doc, 'b', { 'data-wb': key }, '0'));
    box.appendChild(domEl(doc, 'span', {}, lbl));
    stats.appendChild(box);
  }
  return stats;
}

function populateWorkbenchPanel(doc, panel) {
  const h2 = domEl(doc, 'h2', {}, 'IRON BASTION WORKBENCH ');
  h2.appendChild(domEl(doc, 'span', { className: 'wb-badge', 'data-wb': 'bridge' }, 'OFFLINE'));
  panel.appendChild(h2);

  const entSec = domEl(doc, 'div', { className: 'wb-sec' });
  entSec.appendChild(
    domEl(
      doc,
      'label',
      { className: 'wb-lbl', for: 'wb-entity-select' },
      `Entité 3D (${STUDIO_ENTITY_IDS.length} modèles)`
    )
  );
  const entSel = domEl(doc, 'select', { id: 'wb-entity-select', 'data-wb': 'entity' });
  appendEntityOptions(doc, entSel);
  entSec.appendChild(entSel);
  const actRow = domEl(doc, 'div', { className: 'wb-row', styleText: 'margin-top:7px;' });
  actRow.appendChild(
    domEl(
      doc,
      'button',
      { type: 'button', className: 'wb-primary', 'data-wb': 'edit-blender' },
      'Éditer dans Blender'
    )
  );
  actRow.appendChild(domEl(doc, 'button', { type: 'button', 'data-wb': 'rollback' }, 'Rollback'));
  entSec.appendChild(actRow);
  panel.appendChild(entSec);

  const camSec = domEl(doc, 'div', { className: 'wb-sec' });
  camSec.appendChild(domEl(doc, 'span', { className: 'wb-lbl' }, 'Caméra'));
  const camRow = domEl(doc, 'div', { className: 'wb-row' });
  for (const [key, lbl] of [
    ['threeQuarter', '3/4'],
    ['cockpit', 'Cockpit'],
    ['profile', 'Profil'],
    ['top', 'Top'],
    ['reset', 'Reset'],
  ]) {
    camRow.appendChild(domEl(doc, 'button', { type: 'button', 'data-wb-cam': key }, lbl));
  }
  camSec.appendChild(camRow);
  panel.appendChild(camSec);

  const inspSec = domEl(doc, 'div', { className: 'wb-sec' });
  inspSec.appendChild(domEl(doc, 'span', { className: 'wb-lbl' }, 'Inspecteurs'));
  const inspRow = domEl(doc, 'div', { className: 'wb-row' });
  inspRow.appendChild(domEl(doc, 'button', { type: 'button', 'data-wb': 'toggle-obb' }, 'Hitboxes OBB'));
  inspRow.appendChild(domEl(doc, 'button', { type: 'button', 'data-wb': 'toggle-ao' }, 'AO Debug'));
  inspSec.appendChild(inspRow);
  panel.appendChild(inspSec);

  const livSec = domEl(doc, 'div', { className: 'wb-sec', 'data-wb': 'livery-sec' });
  livSec.appendChild(domEl(doc, 'span', { className: 'wb-lbl' }, 'Livrées Arwing'));
  const livRow = domEl(doc, 'div', { className: 'wb-row' });
  const livSel = domEl(doc, 'select', { 'data-wb': 'livery', styleText: 'flex:1.4;' });
  appendSelectOptions(
    doc,
    livSel,
    ARWING_LIVERY_KEYS.map((k) => [k, ARWING_LIVERIES[k].label])
  );
  const finSel = domEl(doc, 'select', { 'data-wb': 'finish', styleText: 'flex:1;' });
  appendSelectOptions(
    doc,
    finSel,
    Object.keys(ARWING_FINISHES).map((k) => [k, ARWING_FINISHES[k].label])
  );
  livRow.appendChild(livSel);
  livRow.appendChild(finSel);
  livSec.appendChild(livRow);
  panel.appendChild(livSec);

  panel.appendChild(buildPbrSection(doc));
  panel.appendChild(buildStatsRow(doc));
  panel.appendChild(
    domEl(
      doc,
      'div',
      { className: 'wb-status', 'data-wb': 'status' },
      'Prêt — sélectionne une entité ou clique Éditer dans Blender.'
    )
  );
}

function buildWorkbenchScene(renderer) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1220);
  const envRT = buildWorkbenchEnvironment(renderer);
  if (envRT?.texture) {
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.9;
  }
  scene.add(new THREE.HemisphereLight(0xd8ecff, 0x1b2b44, 1.35));
  for (const [col, int, x, y, z] of [
    [0xfff5e8, 2.2, 12, 16, 14],
    [0x6ec5ff, 1.0, -14, 8, -10],
    [0x9be7ff, 1.1, 0, 9, -16],
  ]) {
    const l = new THREE.DirectionalLight(col, int);
    l.position.set(x, y, z);
    scene.add(l);
  }
  const gridMesh = buildAnalyticalGridMesh();
  scene.add(gridMesh);
  return { scene, envRT, gridMesh };
}

function mountWorkbenchDom(doc) {
  doc.body.classList.add('ib-workbench-active');
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = buildWorkbenchCss();
  doc.head.appendChild(styleEl);
  const panel = doc.createElement('aside');
  panel.id = PANEL_ID;
  populateWorkbenchPanel(doc, panel);
  doc.body.appendChild(panel);
  return { styleEl, panel };
}

function bindWorkbenchUi(panel, actions, state) {
  const q = (sel) => /** @type {any} */ (panel.querySelector(sel));
  q('[data-wb="entity"]')?.addEventListener('change', (e) => actions.selectEntity(e.target.value));
  q('[data-wb="edit-blender"]')?.addEventListener('click', () => actions.openInBlender());
  q('[data-wb="rollback"]')?.addEventListener('click', () => actions.rollbackEntity());
  for (const btn of panel.querySelectorAll('[data-wb-cam]')) {
    btn.addEventListener('click', () => actions.setCameraPreset(btn.getAttribute('data-wb-cam')));
  }
  q('[data-wb="toggle-obb"]')?.addEventListener('click', () => actions.setHitboxesVisible(!state.hitboxesVisible));
  q('[data-wb="toggle-ao"]')?.addEventListener('click', () => actions.setAoDebug(!state.aoDebug));
  q('[data-wb="livery"]')?.addEventListener('change', (e) => actions.setLivery(e.target.value, state.finish));
  q('[data-wb="finish"]')?.addEventListener('change', (e) => actions.setLivery(state.livery, e.target.value));
  q('[data-wb="pbr-color"]')?.addEventListener('input', (e) =>
    actions.applyPbrPatch({ baseColor: e.target.value })
  );
  for (const [sel, valSel, key] of [
    ['[data-wb="pbr-rough"]', '[data-wb="pbr-rough-val"]', 'roughness'],
    ['[data-wb="pbr-metal"]', '[data-wb="pbr-metal-val"]', 'metalness'],
    ['[data-wb="pbr-emissive"]', '[data-wb="pbr-emissive-val"]', 'emissiveIntensity'],
  ]) {
    q(sel)?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      q(valSel).textContent = v.toFixed(2);
      actions.applyPbrPatch({ [key]: v });
    });
  }
  q('[data-wb="pbr-reset"]')?.addEventListener('click', () => {
    for (const [sel, valSel, defVal] of [
      ['[data-wb="pbr-color"]', null, '#eef3fa'],
      ['[data-wb="pbr-rough"]', '[data-wb="pbr-rough-val"]', '0.30'],
      ['[data-wb="pbr-metal"]', '[data-wb="pbr-metal-val"]', '0.35'],
      ['[data-wb="pbr-emissive"]', '[data-wb="pbr-emissive-val"]', '0.00'],
    ]) {
      if (q(sel)) q(sel).value = defVal;
      if (valSel && q(valSel)) q(valSel).textContent = defVal;
    }
    actions.applyPbrPatch({ reset: true });
  });
}

async function fetchHitboxSpecsSafe(fetchFn) {
  try {
    const resp = await fetchFn('blender/iron_bastion_studio/hitbox_specs.json', { cache: 'no-store' });
    if (!resp.ok) return {};
    const docJson = await resp.json();
    return docJson?.entities || {};
  } catch {
    return {};
  }
}

async function postOpenBlend(fetchFn, bridgeHttpBase, bridgeToken, entityId, force) {
  try {
    const resp = await fetchFn(`${bridgeHttpBase}/studio/open-blend`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(bridgeToken ? { 'X-Studio-Token': bridgeToken } : {}),
      },
      body: JSON.stringify({ entityId, force }),
    });
    const data = await resp.json().catch(() => ({}));
    return resp.ok ? { ok: true, ...data } : { ok: false, status: resp.status, ...data };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function syncRigGeometries(rig) {
  if (!rig) return false;
  let changed = false;
  for (const pair of rig.pairs) {
    if (pair.src.geometry && pair.display.geometry !== pair.src.geometry) {
      pair.display.geometry = pair.src.geometry;
      changed = true;
    }
  }
  return changed;
}

function setWbStatus(ctx, msg) {
  ctx.state.status = String(msg);
  const el = ctx.q('[data-wb="status"]');
  if (el) el.textContent = ctx.state.status;
}

function updateWbReadout(ctx) {
  const bridgeLive = Boolean(ctx.api.studioBridge?.getStats?.().connected);
  const badge = ctx.q('[data-wb="bridge"]');
  if (badge) {
    badge.textContent = bridgeLive ? 'LIVE' : 'OFFLINE';
    badge.classList.toggle('live', bridgeLive);
  }
  ctx.q('[data-wb="stat-tris"]').textContent = ctx.state.tris.toLocaleString('fr-FR');
  ctx.q('[data-wb="stat-calls"]').textContent = String(ctx.state.drawCalls);
  ctx.q('[data-wb="stat-meshes"]').textContent = String(ctx.state.meshCount);
}

async function rebuildWbObbOverlay(ctx) {
  if (ctx.obbGroup) {
    ctx.scene.remove(ctx.obbGroup);
    disposeObbGroup(ctx.obbGroup);
    ctx.obbGroup = null;
  }
  if (!ctx.state.hitboxesVisible || !ctx.currentRig) return;
  if (!ctx.hitboxSpecsCache) ctx.hitboxSpecsCache = await fetchHitboxSpecsSafe(ctx.fetchFn);
  const boxes = ctx.hitboxSpecsCache?.[ctx.state.entityId] || [];
  ctx.obbGroup = buildObbWireframeGroup(boxes, ctx.currentRig.offset);
  ctx.scene.add(ctx.obbGroup);
  setWbStatus(ctx, `Hitboxes OBB (${ctx.state.entityId}): ${boxes.length} boîtes`);
}

function setWbCameraPreset(ctx, presetKey) {
  const key = presetKey === 'reset' ? 'threeQuarter' : presetKey;
  ctx.state.cameraPreset = key;
  if (!ctx.currentRig) return;
  const r = Math.max(0.8, Number(ctx.currentRig.radius) || 2.5);
  ctx.camera.near = Math.max(0.05, Math.min(1.0, r * 0.005));
  ctx.camera.far = Math.max(800, r * 12);
  ctx.camera.updateProjectionMatrix();
  const pose = computeWorkbenchCameraPose(key, ctx.currentRig.center, r);
  ctx.camera.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
  ctx.controls.target.set(pose.target[0], pose.target[1], pose.target[2]);
  ctx.controls.update();
}

function selectWbEntity(ctx, entityId) {
  if (!isAllowedStudioEntityId(entityId)) return false;
  if (ctx.currentRig) ctx.scene.remove(ctx.currentRig.group);
  ctx.state.entityId = entityId;
  ctx.currentRig = buildDisplayRigFromSource(ctx.api, entityId);
  ctx.scene.add(ctx.currentRig.group);
  ctx.state.tris = countRigTriangles(ctx.currentRig.pairs);
  ctx.state.meshCount = ctx.currentRig.pairs.length;
  const sel = ctx.q('[data-wb="entity"]');
  if (sel && sel.value !== entityId) sel.value = entityId;
  const livSec = ctx.q('[data-wb="livery-sec"]');
  if (livSec) livSec.style.display = entityId === 'arwing_mk4' ? '' : 'none';
  setWbCameraPreset(ctx, 'threeQuarter');
  if (ctx.state.hitboxesVisible) rebuildWbObbOverlay(ctx);
  setWbStatus(ctx, `Entité active : ${WORKBENCH_ENTITY_LABELS[entityId] || entityId} (${ctx.state.tris} tris)`);
  updateWbReadout(ctx);
  return true;
}

function setWbLivery(ctx, liveryKey, finishKey = ctx.state.finish) {
  if (liveryKey && ARWING_LIVERIES[liveryKey]) ctx.state.livery = liveryKey;
  if (finishKey && ARWING_FINISHES[finishKey]) ctx.state.finish = finishKey;
  ctx.api.arwing?.applyLivery?.({ shipLivery: ctx.state.livery, shipFinish: ctx.state.finish });
  if (ctx.q('[data-wb="livery"]')) ctx.q('[data-wb="livery"]').value = ctx.state.livery;
  if (ctx.q('[data-wb="finish"]')) ctx.q('[data-wb="finish"]').value = ctx.state.finish;
  setWbStatus(ctx, `Livrée Arwing : ${ctx.state.livery} (${ctx.state.finish})`);
}

function applyWbPbrPatch(ctx, patch) {
  if (!ctx.currentRig) return 0;
  const mats = collectRigMaterials(ctx.currentRig.pairs);
  applyPbrToMaterials(mats, patch);
  setWbStatus(ctx, patch.reset ? 'PBR réinitialisé' : `PBR patch appliqué (${mats.length} mats)`);
  return mats.length;
}

async function openWbInBlender(ctx, { force = false } = {}) {
  setWbStatus(ctx, `Ouverture de ${ctx.state.entityId}.blend dans Blender…`);
  const res = await postOpenBlend(ctx.fetchFn, ctx.bridgeHttpBase, ctx.bridgeToken, ctx.state.entityId, force);
  if (!res.ok) {
    setWbStatus(ctx, `Erreur Blender (${res.status || 'net'}) : ${res.error || 'échec'}`);
    return res;
  }
  const modeLabel = res.mode === 'ws_switch' ? 'Switch instantané WS' : 'Lancement Blender auto-connecté';
  setWbStatus(ctx, `${modeLabel} → ${ctx.state.entityId}.blend`);
  return res;
}

function rollbackWbEntity(ctx) {
  const res = restoreProceduralEntity(collectEntityMeshTargets(ctx.api, ctx.state.entityId));
  if (syncRigGeometries(ctx.currentRig)) {
    ctx.state.liveSwaps += 1;
    ctx.state.tris = countRigTriangles(ctx.currentRig.pairs);
  }
  setWbStatus(ctx, `Rollback procédural (${ctx.state.entityId}) : ${res.restored} mesh(es) restaurés`);
  return res;
}

function renderWbOnce(ctx) {
  if (ctx.state.disposed) return;
  if (syncRigGeometries(ctx.currentRig)) {
    ctx.state.liveSwaps += 1;
    ctx.state.tris = countRigTriangles(ctx.currentRig.pairs);
    setWbStatus(ctx, `Hot-swap live appliqué (${ctx.state.entityId} — ${ctx.state.tris} tris)`);
  }
  ctx.controls.update();
  ctx.renderer.info?.reset?.();
  ctx.renderer.setRenderTarget(null);
  ctx.renderer.render(ctx.scene, ctx.camera);
  ctx.state.drawCalls = ctx.renderer.info?.render?.calls ?? 0;
  updateWbReadout(ctx);
}

/**
 * Mounts the dev-only Studio Workbench WebGL2 stage (`/?studio=1&workbench=1`).
 * @param {{ api?: any, urlParams?: URLSearchParams | null, loc?: any, doc?: Document, win?: Window, fetchFn?: typeof fetch }} [opts]
 */
export function createStudioWorkbench({
  api = null,
  urlParams = null,
  loc = globalThis.location,
  doc = globalThis.document,
  win = globalThis.window,
  fetchFn = globalThis.fetch,
} = {}) {
  if (!shouldExposeDebugApi(loc) || !api?.renderer || !doc?.body) return null;

  api.stopLoop?.();
  const { styleEl, panel } = mountWorkbenchDom(doc);
  const { scene, envRT, gridMesh } = buildWorkbenchScene(api.renderer);
  const aspect = Math.max(0.5, (win?.innerWidth || 1280) / Math.max(1, win?.innerHeight || 720));
  const camera = new THREE.PerspectiveCamera(44, aspect, 0.05, 600);
  const controls = new OrbitControls(camera, api.renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  const ctx = {
    api,
    renderer: api.renderer,
    scene,
    camera,
    controls,
    fetchFn,
    bridgeHttpBase: resolveBridgeHttpBase(resolveStudioBridgeUrl(urlParams, loc)),
    bridgeToken: resolveStudioBridgeToken(urlParams),
    q: (sel) => /** @type {any} */ (panel.querySelector(sel)),
    currentRig: null,
    obbGroup: null,
    hitboxSpecsCache: null,
    state: {
      entityId: 'arwing_mk4',
      cameraPreset: 'threeQuarter',
      hitboxesVisible: false,
      aoDebug: false,
      livery: 'CORNERIA',
      finish: 'SATIN',
      tris: 0,
      drawCalls: 0,
      meshCount: 0,
      liveSwaps: 0,
      status: 'Prêt',
      disposed: false,
    },
  };

  const actions = {
    selectEntity: (id) => selectWbEntity(ctx, id),
    setCameraPreset: (k) => setWbCameraPreset(ctx, k),
    setHitboxesVisible: async (v) => {
      ctx.state.hitboxesVisible = Boolean(v);
      ctx.q('[data-wb="toggle-obb"]')?.classList.toggle('wb-active', ctx.state.hitboxesVisible);
      await rebuildWbObbOverlay(ctx);
      return ctx.state.hitboxesVisible;
    },
    setAoDebug: (v) => {
      ctx.state.aoDebug = Boolean(v);
      api.setAoDebug?.(ctx.state.aoDebug);
      ctx.q('[data-wb="toggle-ao"]')?.classList.toggle('wb-active', ctx.state.aoDebug);
      setWbStatus(ctx, `AO Debug : ${ctx.state.aoDebug ? 'ON' : 'OFF'}`);
      return ctx.state.aoDebug;
    },
    setLivery: (l, f) => setWbLivery(ctx, l, f),
    applyPbrPatch: (p) => applyWbPbrPatch(ctx, p),
    openInBlender: (o) => openWbInBlender(ctx, o),
    rollbackEntity: () => rollbackWbEntity(ctx),
    handleBridgeMessage: (msg) => {
      if (msg?.type === 'error' && msg.payload?.code === 'open_entity_blocked') {
        setWbStatus(ctx, `Blender bloqué : ${msg.payload.reason || 'modifications non sauvegardées'}`);
      }
    },
  };

  let rafId = 0;
  const onResize = () => {
    const w = Math.max(1, win?.innerWidth || 1280);
    const h = Math.max(1, win?.innerHeight || 720);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    api.renderer.setSize(w, h, false);
  };
  const tick = () => {
    if (ctx.state.disposed) return;
    renderWbOnce(ctx);
    rafId = win.requestAnimationFrame(tick);
  };

  bindWorkbenchUi(panel, actions, ctx.state);
  onResize();
  win?.addEventListener?.('resize', onResize);
  const initialEntity = urlParams?.get?.('entity');
  selectWbEntity(ctx, isAllowedStudioEntityId(initialEntity) ? initialEntity : 'arwing_mk4');
  rafId = win.requestAnimationFrame(tick);

  return {
    ...actions,
    renderOnce: () => renderWbOnce(ctx),
    getState: () => ({ ...ctx.state, entityCount: STUDIO_ENTITY_IDS.length }),
    dispose() {
      ctx.state.disposed = true;
      win?.cancelAnimationFrame?.(rafId);
      win?.removeEventListener?.('resize', onResize);
      controls.dispose();
      disposeObbGroup(ctx.obbGroup);
      gridMesh.geometry.dispose();
      gridMesh.material.dispose();
      envRT?.dispose?.();
      panel.remove();
      styleEl.remove();
      doc.body.classList.remove('ib-workbench-active');
    },
  };
}
