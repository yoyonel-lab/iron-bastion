// @ts-check
import * as THREE from 'three';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';

const ROLE_ROWS = [
  ['static_caster_recv', 'Static SM + Recv', 0xf97316, '#f97316'],
  ['boss_caster_recv', 'Boss SM + Recv', 0xec4899, '#ec4899'],
  ['ao_caster_recv', 'Contact AO + Recv', 0xa855f7, '#a855f7'],
  ['receiver_only', 'Receiver Seul', 0x06b6d4, '#06b6d4'],
  ['none', 'Hors Ombres', 0x475569, '#64748b'],
];
/** Frozen lookup of shadow participation role metadata (`id`, UI `label`, hex color, CSS color). */
export const SHADOW_ROLE_DEFS = Object.freeze(
  Object.fromEntries(ROLE_ROWS.map(([id, label, hex, css]) => [id, Object.freeze({ id, label, hex, css })]))
);
/** Canonical display order of shadow role identifiers. */
export const SHADOW_ROLE_ORDER = Object.freeze(ROLE_ROWS.map((r) => r[0]));
/** Uniform enum values for `uStaticShadowDebugOpt.w` (`0=off`, `1=all`, `2=occluders`, `3=receivers`). */
export const ROLE_VIEW_MODE_UNIFORM = Object.freeze({ off: 0, all: 1, occluders: 2, receivers: 3 });

const mkShadedMat = (hex, em = 0.42) => {
  const c = new THREE.Color(hex);
  return new THREE.MeshLambertMaterial({
    color: c,
    emissive: c.clone().multiplyScalar(em),
    side: THREE.DoubleSide,
  });
};
const mkGhostMat = (color, opacity) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
const triCount = (o) => {
  const g = o.geometry;
  const base = (g.index ? g.index.count : g.attributes?.position?.count || 0) / 3;
  return Math.round(base * (o.isInstancedMesh ? Math.max(0, o.count) : 1));
};
const isDescOf = (o, root) => {
  for (let c = o; c; c = c.parent) if (c === root) return true;
  return false;
};
const isDescOfAny = (o, set) => {
  for (const r of set) if (isDescOf(o, r)) return true;
  return false;
};
const isRecvMat = (m) =>
  m.isShaderMaterial
    ? (m.fragmentShader || '').includes('evalStaticShadowFactor')
    : Boolean(
        m.isMeshStandardMaterial && !m.transparent && Object.prototype.hasOwnProperty.call(m, 'onBeforeCompile')
      );
const isWaterOrSky = (o, oceanMat, waterVfxSet, aoMesh) => {
  const m = o.material;
  const sh =
    m.isShaderMaterial &&
    ((m.fragmentShader || '').includes('evalWaterRoleDebugColor') || m.side === THREE.BackSide);
  return m === oceanMat || waterVfxSet.has(o) || o === aoMesh || Boolean(sh);
};
const collectVis = (slots) => {
  const s = new Set();
  for (const x of slots || []) if (x?.mesh?.visible) s.add(x.mesh);
  return s;
};
function buildStaticPassSummary(ds, st) {
  const [rec, items] = [ds?.activeRecord, []];
  let ghosts = 0;
  if (rec) {
    const per = Boolean(ds.bakedPeriodic);
    rec.batches.forEach((b, i) => {
      const count = b.inst?.visible ? b.inst.count || 0 : 0;
      if (count <= 0) return;
      const g = per ? Math.max(0, count - b.slots.filter((s) => !s.approachCleared).length) : 0;
      ghosts += g;
      items.push({
        label: b.slots[0]?.kind || `batch_${i}`,
        count,
        ghosts: g,
        triangles: count * (b.triCount || 0),
      });
    });
    for (const ex of rec.extras) {
      if (!ex.mesh?.visible) continue;
      const label = ex.root?.userData?.type || (rec.level === 1 ? 'boss1_hull' : 'extra_static');
      items.push({ label, count: 1, ghosts: 0, triangles: ex.triCount || 0 });
    }
  }
  const out = {
    mode: st?.lastBakeMode || 'idle',
    drawCalls: st?.lastBakeDrawCalls || 0,
    instances: st?.lastBakeInstances || 0,
  };
  return Object.assign(out, { ghosts, triangles: st?.lastBakeTriangles || 0, items });
}
function buildBossPassSummary(st, state) {
  const [bossActive, heroActive, lvl] = [
    Boolean(st?.bossShadowActive),
    Boolean(st?.heroFocusActive),
    state?.level || 1,
  ];
  const active = bossActive || heroActive;
  const label = !active
    ? 'Inactif'
    : heroActive && !bossActive
      ? `Hero Focus (${st.heroFocusKind || 'hero'}, ${((st.heroFocusTexelU || 0) * 100).toFixed(1)}cm)`
      : lvl === 1
        ? 'S1 Iron Bastion (Approach Proxy)'
        : lvl === 2
          ? 'S2 Canyon Goliath (Proxy)'
          : `S3 Mecha-Boa (×${st.bossShadowObjects || 0} segs)`;
  const out = {
    active,
    heroFocus: heroActive && !bossActive,
    label,
    drawCalls: st?.bossShadowDrawCalls || 0,
    objects: st?.bossShadowObjects || 0,
  };
  return Object.assign(out, { triangles: st?.bossShadowTriangles || 0, mapSize: st?.bossShadowMapSize || 0 });
}
function buildContactAoSummary(contactAo) {
  const st = contactAo?.getStats?.() || null;
  if (!st || st.activeCount <= 0)
    return { active: false, drawCalls: 0, slots: 0, maxSlots: 44, arwing: 0, enemies: 0, bosses: 0 };
  const out = { active: true, drawCalls: 1, slots: st.activeCount, maxSlots: 44, arwing: st.arwingActive ? 1 : 0 };
  return Object.assign(out, { enemies: st.enemyCount || 0, bosses: st.bossCount || 0 });
}

/**
 * Creates the shadow participation role visualizer for the F6 Shadow Inspector.
 * Temporarily swaps mesh materials to role-coded debug shaders during overlay renders and computes
 * per-role draw call / instance / triangle participation reports without mutating scene state on exit.
 * @param {Record<string, any>} cfg - Scene, shadow systems, actor registries, and state references.
 * @returns {{
 *   applyOverrides: (mode: 'off' | 'all' | 'occluders' | 'receivers') => void,
 *   restoreOverrides: () => void,
 *   computeParticipationReport: () => Record<string, any>,
 *   dispose: () => void,
 * }}
 */
export function createShadowRoleVisualizer(cfg) {
  const {
    scene,
    staticShadows,
    contactAo = null,
    oceanMat = null,
    waterVfx = null,
    arwing = null,
    arenas = null,
    state = null,
    getIgnoreRoot = () => null,
  } = cfg;
  const roleMats = {
    static_caster_recv: mkShadedMat(0xf97316, 0.42),
    boss_caster_recv: mkShadedMat(0xec4899, 0.45),
    ao_caster_recv: mkShadedMat(0xa855f7, 0.42),
  };
  Object.assign(roleMats, {
    receiver_only: mkShadedMat(0x06b6d4, 0.38),
    caster_recv_hi: mkShadedMat(0x22c55e, 0.4),
    none: mkGhostMat(0x475569, 0.42),
    dimmed: mkGhostMat(0x1e293b, 0.22),
  });
  const waterVfxSet = new Set(waterVfx?.compileTargets || []);
  const [savedMats, savedHidden, oceanSkip] = [[], [], oceanMat ? new Set([oceanMat]) : null];

  const classifyBoss = (o, m, ctx) =>
    isOpaqueCasterMaterial(o)
      ? ctx.stats?.bossShadowActive
        ? { role: 'boss_caster_recv', label: `Boss S${ctx.lvl}` }
        : ctx.lvl === 1 && !ctx.debugState?.bakedPeriodic
          ? { role: 'static_caster_recv', label: 'Boss S1 (Static)' }
          : { role: 'ao_caster_recv', label: `Boss S${ctx.lvl}` }
      : isRecvMat(m)
        ? { role: 'receiver_only', label: `Boss S${ctx.lvl} collar` }
        : { role: 'none', label: `Boss S${ctx.lvl} FX` };
  const classifyScenery = (o, m, list) => {
    const wf = list?.waterfallRig?.mesh;
    if (wf && isDescOf(o, wf))
      return isRecvMat(m)
        ? { role: 'receiver_only', label: 'S3 waterfallRig' }
        : { role: 'none', label: 'S3 waterfallFX' };
    if (isOpaqueCasterMaterial(o, oceanSkip))
      return { role: 'static_caster_recv', label: o.parent?.userData?.type || o.userData?.type || 'scenery' };
    return isRecvMat(m) ? { role: 'receiver_only', label: 'foamCollar' } : { role: 'none', label: 'sceneryFX' };
  };
  function classifyActor(o, m, ctx) {
    if (arwing?.shipRoot && isDescOf(o, arwing.shipRoot))
      return isOpaqueCasterMaterial(o)
        ? { role: 'ao_caster_recv', label: 'Arwing' }
        : { role: 'none', label: 'ArwingFX' };
    if (ctx.activeBoss?.root && isDescOf(o, ctx.activeBoss.root)) return classifyBoss(o, m, ctx);
    if (isDescOfAny(o, ctx.enemyRoots))
      return isOpaqueCasterMaterial(o)
        ? { role: 'ao_caster_recv', label: 'Enemy' }
        : { role: 'none', label: 'EnemyFX' };
    if (isDescOfAny(o, ctx.ringRoots))
      return isRecvMat(m) ? { role: 'receiver_only', label: 'G-Ring' } : { role: 'none', label: 'G-RingFX' };
    return null;
  }
  function classifyObj(o, ctx) {
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!m) return { role: 'none', label: 'unknown' };
    if (m === oceanMat) return { role: 'receiver_only', label: 'ocean/river' };
    if (waterVfxSet.has(o)) return { role: 'receiver_only', label: 'waterVfx' };
    if (o === contactAo?.mesh) return { role: 'none', label: 'contactAo(L3)' };
    const actor = classifyActor(o, m, ctx);
    if (actor) return actor;
    const isScen =
      ctx.instScenery.has(o) ||
      (ctx.activeList?.bossBackdrop && isDescOf(o, ctx.activeList.bossBackdrop)) ||
      ctx.sceneryRoots.some((r) => isDescOf(o, r));
    if (isScen) return classifyScenery(o, m, ctx.activeList);
    return isRecvMat(m)
      ? { role: 'receiver_only', label: 'debris/recv' }
      : { role: 'none', label: o.isLineSegments ? 'lines' : 'vfx/sky' };
  }
  function forEachVisible(visitor) {
    const ignore = getIgnoreRoot?.() || null;
    const visit = (n) => {
      if (!n || !n.visible || n === ignore) return;
      if ((n.isMesh || n.isLineSegments || n.isLine) && (!n.isInstancedMesh || (n.count || 0) > 0)) visitor(n);
      for (const ch of n.children || []) visit(ch);
    };
    visit(scene);
  }
  function buildCtx() {
    const lvl = state?.level || 1;
    const activeList = lvl === 3 ? cfg.jungleSceneryList : lvl === 2 ? cfg.canyonSceneryList : cfg.sceneryList;
    const sceneryRoots = Array.isArray(activeList)
      ? activeList.filter((s) => s?.mesh?.visible).map((s) => s.mesh)
      : [];
    const ctx = { lvl, activeList, sceneryRoots, instScenery: new Set(activeList?.instancedMeshes || []) };
    Object.assign(ctx, {
      enemyRoots: collectVis(arenas?.allEnemySlots),
      ringRoots: collectVis(arenas?.allRingSlots),
    });
    return Object.assign(ctx, {
      activeBoss: lvl === 3 ? cfg.boaBoss : lvl === 2 ? cfg.canyonBoss : cfg.boss,
      stats: staticShadows?.getStats?.() || {},
      debugState: staticShadows?.getDebugState?.() || null,
    });
  }
  function pickMat(role, mode) {
    if (mode === 'all') return roleMats[role] || roleMats.none;
    if (mode === 'occluders') return role.endsWith('_caster_recv') ? roleMats[role] : roleMats.dimmed;
    if (mode !== 'receivers') return null;
    return role === 'receiver_only'
      ? roleMats.receiver_only
      : role === 'none'
        ? roleMats.dimmed
        : roleMats.caster_recv_hi;
  }
  function restoreOverrides() {
    for (const [o, m] of savedMats) o.material = m;
    for (const o of savedHidden) o.visible = true;
    savedMats.length = savedHidden.length = 0;
  }
  function applyOverrides(mode) {
    restoreOverrides();
    if (!mode || mode === 'off') return;
    const ctx = buildCtx();
    forEachVisible((o) => {
      if (isWaterOrSky(o, oceanMat, waterVfxSet, contactAo?.mesh)) return;
      const { role } = classifyObj(o, ctx);
      const hideNone =
        role === 'none' && (mode !== 'all' || o.material?.transparent || o.material?.isShaderMaterial);
      if (hideNone || !o.isMesh) {
        if (role === 'none') {
          savedHidden.push(o);
          o.visible = false;
        }
        return;
      }
      const next = pickMat(role, mode);
      if (!next) return;
      savedMats.push([o, o.material]);
      o.material = next;
    });
  }
  function computeParticipationReport() {
    const snap =
      savedMats.length || savedHidden.length
        ? { mats: savedMats.map(([o, m]) => [o, m, o.material]), hidden: savedHidden.slice() }
        : null;
    if (snap) restoreOverrides();
    const ctx = buildCtx();
    /** @type {Record<string, any>} */
    const sceneByRole = Object.fromEntries(
      SHADOW_ROLE_ORDER.map((r) => [r, { drawCalls: 0, instances: 0, triangles: 0, labels: new Set() }])
    );
    forEachVisible((o) => {
      const { role, label } = classifyObj(o, ctx);
      const b = sceneByRole[role] || sceneByRole.none;
      b.drawCalls++;
      b.instances += o.isInstancedMesh ? o.count || 0 : 1;
      b.triangles += triCount(o);
      b.labels.add(label);
    });
    for (const r of SHADOW_ROLE_ORDER) sceneByRole[r].labels = [...sceneByRole[r].labels];
    if (snap) {
      for (const [o, orig, ov] of snap.mats) {
        o.material = ov;
        savedMats.push([o, orig]);
      }
      for (const o of snap.hidden) {
        o.visible = false;
        savedHidden.push(o);
      }
    }
    const occl =
      sceneByRole.static_caster_recv.drawCalls +
      sceneByRole.boss_caster_recv.drawCalls +
      sceneByRole.ao_caster_recv.drawCalls;
    const [recv, excl] = [occl + sceneByRole.receiver_only.drawCalls, sceneByRole.none.drawCalls];
    const passes = {
      staticMap: buildStaticPassSummary(ctx.debugState, ctx.stats),
      bossMap: buildBossPassSummary(ctx.stats, state),
      contactAo: buildContactAoSummary(contactAo),
    };
    return {
      passes,
      sceneByRole,
      totals: {
        visibleDrawCalls: recv + excl,
        occluderDrawCalls: occl,
        receiverDrawCalls: recv,
        excludedDrawCalls: excl,
      },
    };
  }
  return {
    applyOverrides,
    restoreOverrides,
    computeParticipationReport,
    dispose() {
      restoreOverrides();
      for (const m of Object.values(roleMats)) m.dispose();
    },
  };
}
