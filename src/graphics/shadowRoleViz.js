import * as THREE from 'three';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';

export const SHADOW_ROLE_DEFS = Object.freeze({
  static_caster_recv: Object.freeze({
    id: 'static_caster_recv',
    label: 'Static SM + Recv',
    hex: 0xf97316,
    css: '#f97316',
  }),
  boss_caster_recv: Object.freeze({
    id: 'boss_caster_recv',
    label: 'Boss SM + Recv',
    hex: 0xec4899,
    css: '#ec4899',
  }),
  ao_caster_recv: Object.freeze({
    id: 'ao_caster_recv',
    label: 'Contact AO + Recv',
    hex: 0xa855f7,
    css: '#a855f7',
  }),
  receiver_only: Object.freeze({
    id: 'receiver_only',
    label: 'Receiver Seul',
    hex: 0x06b6d4,
    css: '#06b6d4',
  }),
  none: Object.freeze({
    id: 'none',
    label: 'Hors Ombres',
    hex: 0x475569,
    css: '#64748b',
  }),
});

export const SHADOW_ROLE_ORDER = Object.freeze([
  'static_caster_recv',
  'boss_caster_recv',
  'ao_caster_recv',
  'receiver_only',
  'none',
]);

export const ROLE_VIEW_MODE_UNIFORM = Object.freeze({
  off: 0.0,
  all: 1.0,
  occluders: 2.0,
  receivers: 3.0,
});

function createShadedRoleMat(hex, emissiveScale = 0.42) {
  const c = new THREE.Color(hex);
  return new THREE.MeshLambertMaterial({
    color: c,
    emissive: c.clone().multiplyScalar(emissiveScale),
    side: THREE.DoubleSide,
  });
}

function getMeshTriCount(obj) {
  const geo = obj.geometry;
  const base = geo.index ? geo.index.count / 3 : (geo.attributes?.position?.count || 0) / 3;
  const mult = obj.isInstancedMesh ? Math.max(0, obj.count) : 1;
  return Math.round(base * mult);
}

function isDescendantOf(obj, root) {
  let cur = obj;
  while (cur) {
    if (cur === root) return true;
    cur = cur.parent;
  }
  return false;
}

function isMaterialShadowReceiver(mat) {
  if (mat.isShaderMaterial) {
    return (mat.fragmentShader || '').includes('evalStaticShadowFactor');
  }
  return Boolean(
    mat.isMeshStandardMaterial && !mat.transparent && Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile')
  );
}

function isWaterOrSkyShaderMesh(obj, oceanMat, waterVfxSet, contactAoMesh) {
  const mat = obj.material;
  if (mat === oceanMat || waterVfxSet.has(obj) || obj === contactAoMesh) return true;
  if (mat.isShaderMaterial && (mat.fragmentShader || '').includes('evalWaterRoleDebugColor')) return true;
  // Preserve sky dome so horizon stays legible
  return Boolean(mat.isShaderMaterial && mat.side === THREE.BackSide);
}

function shouldHideClutterInRoleView(obj, role, mode) {
  // Never show non-participating objects in focused Occluders / Receivers modes
  if (role === 'none' && mode !== 'all') return true;
  // In 'all' mode, hide shader-driven / transparent FX whose alpha is normally 0 or wispy
  // (rollVortex, rcsThrusters, hexMat, fireballs, mist, smoke, fresnel domes, trails) so CAD view stays crisp
  if (role === 'none') {
    const mat = obj.material;
    if (mat?.transparent || mat?.isShaderMaterial) return true;
  }
  return false;
}

function collectStaticBatchItems(rec, bakedPeriodic, items) {
  let totalGhosts = 0;
  for (let i = 0; i < rec.batches.length; i++) {
    const b = rec.batches[i];
    const activeCount = b.inst?.visible ? b.inst.count || 0 : 0;
    if (activeCount <= 0) continue;
    const baseSlots = b.slots.filter((s) => !s.approachCleared).length;
    const ghosts = bakedPeriodic ? Math.max(0, activeCount - baseSlots) : 0;
    totalGhosts += ghosts;
    items.push({
      label: b.slots[0]?.kind || `batch_${i}`,
      count: activeCount,
      ghosts,
      triangles: activeCount * (b.triCount || 0),
    });
  }
  return totalGhosts;
}

function collectStaticExtraItems(rec, items) {
  for (let i = 0; i < rec.extras.length; i++) {
    const ex = rec.extras[i];
    if (!ex.mesh?.visible) continue;
    items.push({
      label: ex.root?.userData?.type || (rec.level === 1 ? 'boss1_hull' : 'extra_static'),
      count: 1,
      ghosts: 0,
      triangles: ex.triCount || 0,
    });
  }
}

function buildStaticPassSummary(debugState, stats) {
  const rec = debugState?.activeRecord;
  const items = [];
  let totalGhosts = 0;
  if (rec) {
    totalGhosts = collectStaticBatchItems(rec, Boolean(debugState.bakedPeriodic), items);
    collectStaticExtraItems(rec, items);
  }
  return {
    mode: stats?.lastBakeMode || 'idle',
    drawCalls: stats?.lastBakeDrawCalls || 0,
    instances: stats?.lastBakeInstances || 0,
    ghosts: totalGhosts,
    triangles: stats?.lastBakeTriangles || 0,
    items,
  };
}

function buildBossPassSummary(stats, state) {
  const active = Boolean(stats?.bossShadowActive);
  let label = 'Inactif';
  if (active) {
    const lvl = state?.level || 1;
    if (lvl === 1) label = 'S1 Iron Bastion (Approach Proxy)';
    else if (lvl === 2) label = 'S2 Canyon Goliath (Proxy)';
    else label = `S3 Mecha-Boa (×${stats.bossShadowObjects || 0} segs)`;
  }
  return {
    active,
    label,
    drawCalls: stats?.bossShadowDrawCalls || 0,
    objects: stats?.bossShadowObjects || 0,
    triangles: stats?.bossShadowTriangles || 0,
    mapSize: stats?.bossShadowMapSize || 0,
  };
}

function buildContactAoSummary(contactAo) {
  const st = contactAo?.getStats?.() || null;
  if (!st || st.activeCount <= 0) {
    return { active: false, drawCalls: 0, slots: 0, maxSlots: 44, arwing: 0, enemies: 0, bosses: 0 };
  }
  return {
    active: true,
    drawCalls: 1,
    slots: st.activeCount,
    maxSlots: 44,
    arwing: st.arwingActive ? 1 : 0,
    enemies: st.enemyCount || 0,
    bosses: st.bossCount || 0,
  };
}

/**
 * Lazy-allocated F6 Shadow Role Visualizer & Live Participation Census:
 * - Color-codes every visible scene mesh by exact shadow/AO role (`all` / `occluders` / `receivers`)
 * - Restores 100% of original materials before Player PiP & on close (0 cost while disabled)
 * - Enumerates exact participants across Static SM, Boss SM, L3 Contact AO, and Main Scene passes
 */
export function createShadowRoleVisualizer({
  scene,
  staticShadows,
  contactAo = null,
  oceanMat = null,
  waterVfx = null,
  arwing = null,
  arenas = null,
  boss = null,
  canyonBoss = null,
  boaBoss = null,
  sceneryList = null,
  canyonSceneryList = null,
  jungleSceneryList = null,
  state = null,
  getIgnoreRoot = () => null,
}) {
  const roleMats = {
    static_caster_recv: createShadedRoleMat(SHADOW_ROLE_DEFS.static_caster_recv.hex, 0.42),
    boss_caster_recv: createShadedRoleMat(SHADOW_ROLE_DEFS.boss_caster_recv.hex, 0.45),
    ao_caster_recv: createShadedRoleMat(SHADOW_ROLE_DEFS.ao_caster_recv.hex, 0.42),
    receiver_only: createShadedRoleMat(SHADOW_ROLE_DEFS.receiver_only.hex, 0.38),
    caster_recv_hi: createShadedRoleMat(0x22c55e, 0.4),
    none: new THREE.MeshBasicMaterial({
      color: 0x475569,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    dimmed: new THREE.MeshBasicMaterial({
      color: 0x1e293b,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };

  const waterVfxSet = new Set(waterVfx?.compileTargets || []);
  const savedMaterials = [];
  const savedHidden = [];

  function resolveActiveSceneryList() {
    const lvl = state?.level || 1;
    if (lvl === 3) return jungleSceneryList;
    if (lvl === 2) return canyonSceneryList;
    return sceneryList;
  }

  function resolveActiveBoss() {
    const lvl = state?.level || 1;
    if (lvl === 3) return boaBoss;
    if (lvl === 2) return canyonBoss;
    return boss;
  }

  function buildLookupSets(activeList) {
    const instScenery = new Set(activeList?.instancedMeshes || []);
    const enemyRoots = new Set();
    if (arenas?.allEnemySlots) {
      for (let i = 0; i < arenas.allEnemySlots.length; i++) {
        const s = arenas.allEnemySlots[i];
        if (s?.mesh?.visible) enemyRoots.add(s.mesh);
      }
    }
    const ringRoots = new Set();
    if (arenas?.allRingSlots) {
      for (let i = 0; i < arenas.allRingSlots.length; i++) {
        const s = arenas.allRingSlots[i];
        if (s?.mesh?.visible) ringRoots.add(s.mesh);
      }
    }
    return { instScenery, enemyRoots, ringRoots };
  }

  function classifyBossMesh(obj, mat, stats, debugState, lvl) {
    if (isOpaqueCasterMaterial(obj)) {
      if (stats?.bossShadowActive) return { role: 'boss_caster_recv', label: `Boss S${lvl}` };
      if (lvl === 1 && !debugState?.bakedPeriodic)
        return { role: 'static_caster_recv', label: 'Boss S1 (Static)' };
      return { role: 'ao_caster_recv', label: `Boss S${lvl}` };
    }
    if (isMaterialShadowReceiver(mat)) return { role: 'receiver_only', label: `Boss S${lvl} collar` };
    return { role: 'none', label: `Boss S${lvl} FX` };
  }

  function classifySceneryMesh(obj, mat, activeList) {
    const wfRoot = activeList?.waterfallRig?.mesh || null;
    if (wfRoot && isDescendantOf(obj, wfRoot)) {
      return isMaterialShadowReceiver(mat)
        ? { role: 'receiver_only', label: 'S3 waterfallRig' }
        : { role: 'none', label: 'S3 waterfallFX' };
    }
    if (isOpaqueCasterMaterial(obj, oceanMat ? new Set([oceanMat]) : null)) {
      const kind = obj.parent?.userData?.type || obj.userData?.type || 'scenery';
      return { role: 'static_caster_recv', label: kind };
    }
    if (isMaterialShadowReceiver(mat)) return { role: 'receiver_only', label: 'foamCollar' };
    return { role: 'none', label: 'sceneryFX' };
  }

  function isDescendantOfAny(obj, rootSet) {
    for (const root of rootSet) {
      if (isDescendantOf(obj, root)) return true;
    }
    return false;
  }

  function classifyDynamicActor(obj, mat, ctx) {
    if (arwing?.shipRoot && isDescendantOf(obj, arwing.shipRoot)) {
      return isOpaqueCasterMaterial(obj)
        ? { role: 'ao_caster_recv', label: 'Arwing' }
        : { role: 'none', label: 'ArwingFX' };
    }
    if (ctx.activeBoss?.root && isDescendantOf(obj, ctx.activeBoss.root)) {
      return classifyBossMesh(obj, mat, ctx.stats, ctx.debugState, ctx.lvl);
    }
    if (isDescendantOfAny(obj, ctx.enemyRoots)) {
      return isOpaqueCasterMaterial(obj)
        ? { role: 'ao_caster_recv', label: 'Enemy' }
        : { role: 'none', label: 'EnemyFX' };
    }
    if (isDescendantOfAny(obj, ctx.ringRoots)) {
      return isMaterialShadowReceiver(mat)
        ? { role: 'receiver_only', label: 'G-Ring' }
        : { role: 'none', label: 'G-RingFX' };
    }
    return null;
  }

  function isActiveSceneryNode(obj, ctx) {
    if (ctx.instScenery.has(obj)) return true;
    if (ctx.activeList?.bossBackdrop && isDescendantOf(obj, ctx.activeList.bossBackdrop)) return true;
    return ctx.sceneryRoots.some((r) => isDescendantOf(obj, r));
  }

  function classifyVisibleObject(obj, ctx) {
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return { role: 'none', label: 'unknown' };
    if (mat === oceanMat) return { role: 'receiver_only', label: 'ocean/river' };
    if (ctx.waterVfxSet.has(obj)) return { role: 'receiver_only', label: 'waterVfx' };
    if (obj === contactAo?.mesh) return { role: 'none', label: 'contactAo(L3)' };

    const actor = classifyDynamicActor(obj, mat, ctx);
    if (actor) return actor;
    if (isActiveSceneryNode(obj, ctx)) return classifySceneryMesh(obj, mat, ctx.activeList);
    if (isMaterialShadowReceiver(mat)) return { role: 'receiver_only', label: 'debris/recv' };
    return { role: 'none', label: obj.isLineSegments ? 'lines' : 'vfx/sky' };
  }

  function forEachVisibleRenderable(visitor) {
    const ignoreRoot = getIgnoreRoot?.() || null;
    const visit = (node) => {
      if (!node || !node.visible || node === ignoreRoot) return;
      const isRenderable = node.isMesh || node.isLineSegments || node.isLine;
      if (isRenderable && (!node.isInstancedMesh || (node.count || 0) > 0)) visitor(node);
      const children = node.children;
      if (!children) return;
      for (let i = 0; i < children.length; i++) visit(children[i]);
    };
    visit(scene);
  }

  function buildFrameContext() {
    const activeList = resolveActiveSceneryList();
    const sceneryRoots = [];
    if (Array.isArray(activeList)) {
      for (let i = 0; i < activeList.length; i++) {
        if (activeList[i]?.mesh?.visible) sceneryRoots.push(activeList[i].mesh);
      }
    }
    const { instScenery, enemyRoots, ringRoots } = buildLookupSets(activeList);
    return {
      lvl: state?.level || 1,
      activeList,
      sceneryRoots,
      instScenery,
      enemyRoots,
      ringRoots,
      activeBoss: resolveActiveBoss(),
      waterVfxSet,
      stats: staticShadows?.getStats?.() || {},
      debugState: staticShadows?.getDebugState?.() || null,
    };
  }

  function pickOverrideMaterial(role, mode) {
    if (mode === 'all') return roleMats[role] || roleMats.none;
    if (mode === 'occluders') {
      return role === 'static_caster_recv' || role === 'boss_caster_recv' || role === 'ao_caster_recv'
        ? roleMats[role]
        : roleMats.dimmed;
    }
    if (mode === 'receivers') {
      if (role === 'receiver_only') return roleMats.receiver_only;
      if (role === 'none') return roleMats.dimmed;
      return roleMats.caster_recv_hi;
    }
    return null;
  }

  function restoreOverrides() {
    for (let i = 0; i < savedMaterials.length; i++) {
      savedMaterials[i][0].material = savedMaterials[i][1];
    }
    savedMaterials.length = 0;
    for (let i = 0; i < savedHidden.length; i++) {
      savedHidden[i].visible = true;
    }
    savedHidden.length = 0;
  }

  function applyOverrides(mode) {
    restoreOverrides();
    if (!mode || mode === 'off') return;
    const ctx = buildFrameContext();
    forEachVisibleRenderable((obj) => {
      if (isWaterOrSkyShaderMesh(obj, oceanMat, waterVfxSet, contactAo?.mesh)) return;
      const { role } = classifyVisibleObject(obj, ctx);
      if (shouldHideClutterInRoleView(obj, role, mode) || !obj.isMesh) {
        if (role === 'none') {
          savedHidden.push(obj);
          obj.visible = false;
        }
        return;
      }
      const nextMat = pickOverrideMaterial(role, mode);
      if (!nextMat) return;
      savedMaterials.push([obj, obj.material]);
      obj.material = nextMat;
    });
  }

  function snapshotAndPauseOverrides() {
    if (savedMaterials.length === 0 && savedHidden.length === 0) return null;
    const snap = {
      mats: savedMaterials.map(([o, m]) => [o, m, o.material]),
      hidden: savedHidden.slice(),
    };
    restoreOverrides();
    return snap;
  }

  function resumeOverrides(snap) {
    if (!snap) return;
    for (let i = 0; i < snap.mats.length; i++) {
      snap.mats[i][0].material = snap.mats[i][2];
      savedMaterials.push([snap.mats[i][0], snap.mats[i][1]]);
    }
    for (let i = 0; i < snap.hidden.length; i++) {
      snap.hidden[i].visible = false;
      savedHidden.push(snap.hidden[i]);
    }
  }

  function computeParticipationReport() {
    const snap = snapshotAndPauseOverrides();
    const ctx = buildFrameContext();
    const sceneByRole = {};
    for (let i = 0; i < SHADOW_ROLE_ORDER.length; i++) {
      sceneByRole[SHADOW_ROLE_ORDER[i]] = { drawCalls: 0, instances: 0, triangles: 0, labels: new Set() };
    }
    forEachVisibleRenderable((obj) => {
      const { role, label } = classifyVisibleObject(obj, ctx);
      const bucket = sceneByRole[role] || sceneByRole.none;
      bucket.drawCalls++;
      bucket.instances += obj.isInstancedMesh ? obj.count || 0 : 1;
      bucket.triangles += getMeshTriCount(obj);
      bucket.labels.add(label);
    });
    for (let i = 0; i < SHADOW_ROLE_ORDER.length; i++) {
      const b = sceneByRole[SHADOW_ROLE_ORDER[i]];
      b.labels = [...b.labels];
    }
    resumeOverrides(snap);

    const occluderDrawCalls =
      sceneByRole.static_caster_recv.drawCalls +
      sceneByRole.boss_caster_recv.drawCalls +
      sceneByRole.ao_caster_recv.drawCalls;
    const receiverDrawCalls = occluderDrawCalls + sceneByRole.receiver_only.drawCalls;
    const excludedDrawCalls = sceneByRole.none.drawCalls;
    return {
      passes: {
        staticMap: buildStaticPassSummary(ctx.debugState, ctx.stats),
        bossMap: buildBossPassSummary(ctx.stats, state),
        contactAo: buildContactAoSummary(contactAo),
      },
      sceneByRole,
      totals: {
        visibleDrawCalls: receiverDrawCalls + excludedDrawCalls,
        occluderDrawCalls,
        receiverDrawCalls,
        excludedDrawCalls,
      },
    };
  }

  function dispose() {
    restoreOverrides();
    for (const mat of Object.values(roleMats)) mat.dispose();
  }

  return {
    applyOverrides,
    restoreOverrides,
    computeParticipationReport,
    dispose,
  };
}
