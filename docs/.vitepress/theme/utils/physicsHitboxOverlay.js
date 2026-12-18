import {
  COMBAT_HITBOX,
  createShipCompoundObb,
  forEachObstacleHitbox,
  resetShipCompoundParts,
  setShipCompoundPartActive,
  updateShipCompoundFromQuats,
} from '../../../../src/physics/geometry.js';
import { forEachBossHitbox } from '../../../../src/physics/entityHitboxes.js';
import { HIT_ZONE_SPEC, forEachEnemyHitbox } from '../../../../src/physics/enemyHitboxes.js';
import { getObstacleClassSpec } from '../../../../src/physics/sceneryHitboxSpecs.js';

const ENEMY_CLASS_HEX = {
  xfoil: 0xf59e0b,
  skimmer: 0x38bdf8,
  frigate: 0xf43f5e,
  crawler: 0x22d3ee,
  gunship: 0xf97316,
  interceptor: 0xe879f9,
  wasp: 0x4ade80,
  piranha: 0x22d3ee,
  cayman: 0xfacc15,
};

const ROLE_LABELS = {
  weakpoint: 'Weakpoint ×1.5',
  body: 'Corps ×1.0',
  limb: 'Membre ×0.65',
  armor: 'Blindage ×0',
};

const CLASS_LABELS = {
  heavy_structure: 'Structure lourde (statique)',
  rock_terrain: 'Roche / Falaise (statique)',
  timber_structure: 'Bois / Pilotis (sway)',
  floating_vessel: 'Embarcation (buoyant_push)',
  foliage_canopy: 'Feuillage (sway léger)',
};

function hexCss(hex) {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

/**
 * SSOT 3D Bounding Box overlay for VitePress doc inspectors.
 * Directly evaluates `src/physics/geometry.js` (Arwing 8-OBB, 9 enemy classes,
 * 13 scenery obstacle classes, and boss weakpoint/hurtbox volumes) so the docs
 * preview is guaranteed bit-for-bit identical to the live physics engine.
 */
export function createPhysicsHitboxOverlay(THREE) {
  const group = new THREE.Group();
  group.name = 'physics-hitbox-overlay';
  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const unitEdgesGeo = new THREE.EdgesGeometry(unitBoxGeo);
  const unitSphereGeo = new THREE.SphereGeometry(1, 16, 12);
  const unitSphereEdgesGeo = new THREE.EdgesGeometry(unitSphereGeo);

  const boxSlots = [];
  const sphereSlots = [];
  let activeBoxes = 0;
  let activeSpheres = 0;
  let lastSummary = { count: 0, badges: [] };

  const _qTmp = new THREE.Quaternion();
  const _up = new THREE.Vector3(0, 1, 0);
  const _vPos = new THREE.Vector3();

  function acquireBoxSlot() {
    if (activeBoxes < boxSlots.length) {
      const slot = boxSlots[activeBoxes++];
      slot.pivot.visible = true;
      return slot;
    }
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0x22f3a8,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    });
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x22f3a8,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const pivot = new THREE.Group();
    const fill = new THREE.Mesh(unitBoxGeo, fillMat);
    const wire = new THREE.LineSegments(unitEdgesGeo, wireMat);
    pivot.add(fill, wire);
    group.add(pivot);
    const slot = { pivot, fill, wire, fillMat, wireMat };
    boxSlots.push(slot);
    activeBoxes++;
    return slot;
  }

  function acquireSphereSlot() {
    if (activeSpheres < sphereSlots.length) {
      const slot = sphereSlots[activeSpheres++];
      slot.pivot.visible = true;
      return slot;
    }
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0xff4d6d,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    const wireMat = new THREE.LineBasicMaterial({
      color: 0xff4d6d,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const pivot = new THREE.Group();
    const fill = new THREE.Mesh(unitSphereGeo, fillMat);
    const wire = new THREE.LineSegments(unitSphereEdgesGeo, wireMat);
    pivot.add(fill, wire);
    group.add(pivot);
    const slot = { pivot, fill, wire, fillMat, wireMat };
    sphereSlots.push(slot);
    activeSpheres++;
    return slot;
  }

  function beginFrame() {
    activeBoxes = 0;
    activeSpheres = 0;
  }

  function endFrame() {
    for (let i = activeBoxes; i < boxSlots.length; i++) boxSlots[i].pivot.visible = false;
    for (let i = activeSpheres; i < sphereSlots.length; i++) sphereSlots[i].pivot.visible = false;
  }

  function pushBox(cx, cy, cz, sx, sy, sz, quat, hex, fillOpacity = 0.2, wireOpacity = 0.92) {
    const slot = acquireBoxSlot();
    slot.pivot.position.set(cx, cy, cz);
    if (quat) slot.pivot.quaternion.copy(quat);
    else slot.pivot.quaternion.identity();
    slot.pivot.scale.set(sx, sy, sz);
    slot.fillMat.color.setHex(hex);
    slot.fillMat.opacity = fillOpacity;
    slot.fill.visible = fillOpacity > 0;
    slot.wireMat.color.setHex(hex);
    slot.wireMat.opacity = wireOpacity;
  }

  function pushSphere(cx, cy, cz, radius, hex, fillOpacity = 0.18) {
    const slot = acquireSphereSlot();
    slot.pivot.position.set(cx, cy, cz);
    slot.pivot.scale.setScalar(radius);
    slot.fillMat.color.setHex(hex);
    slot.fillMat.opacity = fillOpacity;
    slot.wireMat.color.setHex(hex);
  }

  const ARWING_WORLD_SCALE = 0.68;

  function resolveShipPartHex(part, shipDamage) {
    const dmgParts = shipDamage?.parts;
    if (dmgParts) {
      const key = part.id === 'nose' || part.id === 'fuselage' ? 'core' : part.id;
      const rec = dmgParts[key];
      if (rec && rec.maxHp > 0) {
        const ratio = rec.hp / rec.maxHp;
        if (ratio < 0.3) return 0xf97316;
        if (ratio < 0.65) return 0xfacc15;
      }
    }
    return part.critical ? 0x38f8c4 : 0x22f3a8;
  }

  function syncShip(
    shipCompound,
    pos,
    attQuat,
    rollQuat,
    showBroad = false,
    visualScale = ARWING_WORLD_SCALE,
    shipDamage = null
  ) {
    beginFrame();
    updateShipCompoundFromQuats(shipCompound, pos, attQuat, rollQuat);
    const sf = visualScale / ARWING_WORLD_SCALE;
    let activeCount = 0;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (!part.active) continue;
      activeCount++;
      const obb = part.obb;
      const hex = resolveShipPartHex(part, shipDamage);
      pushBox(
        pos.x + (obb.center.x - pos.x) * sf,
        pos.y + (obb.center.y - pos.y) * sf,
        pos.z + (obb.center.z - pos.z) * sf,
        obb.half[0] * 2 * sf,
        obb.half[1] * 2 * sf,
        obb.half[2] * 2 * sf,
        obb.quat,
        hex,
        0.22,
        0.95
      );
    }
    if (showBroad) {
      const b = shipCompound.broad;
      pushBox(
        pos.x + (b.center.x - pos.x) * sf,
        pos.y + (b.center.y - pos.y) * sf,
        pos.z + (b.center.z - pos.z) * sf,
        b.half[0] * 2 * sf,
        b.half[1] * 2 * sf,
        b.half[2] * 2 * sf,
        b.quat,
        0x60a5fa,
        0.0,
        0.45
      );
    }
    endFrame();
    lastSummary = {
      count: activeCount,
      badges: [
        { label: 'Noyau critique (nose · fuselage)', color: '#38f8c4' },
        { label: 'G-Diffusers & Ailes (×0.90–0.60)', color: '#22f3a8' },
      ],
    };
    return lastSummary;
  }

  function syncEnemy(enemyProxy) {
    beginFrame();
    const baseHex = ENEMY_CLASS_HEX[enemyProxy.kind] ?? 0xf59e0b;
    const seenRoles = new Map();
    let count = 0;
    forEachEnemyHitbox(enemyProxy, (obb, part) => {
      const hex = HIT_ZONE_SPEC[part.role]?.debugHex ?? baseHex;
      pushBox(obb.center.x, obb.center.y, obb.center.z, obb.half[0] * 2, obb.half[1] * 2, obb.half[2] * 2, obb.quat, hex, 0.22, 0.95);
      if (!seenRoles.has(part.role)) {
        seenRoles.set(part.role, { label: ROLE_LABELS[part.role] || part.role, color: hexCss(hex) });
      }
      count++;
      return false;
    });
    endFrame();
    lastSummary = { count, badges: [...seenRoles.values()] };
    return lastSummary;
  }

  function syncObstacle(sceneryProxy) {
    beginFrame();
    const seenClasses = new Map();
    let count = 0;
    forEachObstacleHitbox(
      sceneryProxy,
      (cx, cy, cz, hx, hy, hz, _dmg, rotY = 0, obsClass = null) => {
        const spec = getObstacleClassSpec(obsClass);
        const hex = spec.debugHex;
        if (rotY && Math.abs(rotY) > 1e-4) _qTmp.setFromAxisAngle(_up, rotY);
        else _qTmp.identity();
        pushBox(cx, cy, cz, hx * 2, hy * 2, hz * 2, _qTmp, hex, 0.22, 0.95);
        if (obsClass && !seenClasses.has(obsClass)) {
          seenClasses.set(obsClass, { label: CLASS_LABELS[obsClass] || obsClass, color: hexCss(hex) });
        }
        count++;
      },
      sceneryProxy.mesh.position
    );
    endFrame();
    lastSummary = { count, badges: [...seenClasses.values()] };
    return lastSummary;
  }

  function syncBoss(boss) {
    beginFrame();
    const seen = new Map();
    let count = 0;
    forEachBossHitbox(boss, (obb, meta) => {
      let hex = HIT_ZONE_SPEC[meta.role]?.debugHex ?? 0x64748b;
      let label = 'Blindage ricochet (×0)';
      if (meta.kind === 'shield_gen') {
        hex = 0xfde047;
        label = 'Générateurs (Phase A)';
      } else if (meta.kind === 'barbette') {
        hex = 0xf97316;
        label = 'Barbettes AA';
      } else if (meta.kind === 'core') {
        hex = 0xff2e4c;
        label = 'Noyau Central (Phase B)';
      } else if (meta.physical) {
        hex = 0x38bdf8;
        label = 'Corps physique Boa (collision + ricochet)';
      }
      pushBox(
        obb.center.x,
        obb.center.y,
        obb.center.z,
        obb.half[0] * 2,
        obb.half[1] * 2,
        obb.half[2] * 2,
        obb.quat,
        hex,
        meta.role === 'armor' ? 0.14 : 0.24,
        0.92
      );
      if (!seen.has(label)) seen.set(label, { label, color: hexCss(hex) });
      count++;
      return false;
    });
    endFrame();
    lastSummary = { count, badges: [...seen.values()] };
    return lastSummary;
  }

  function syncGRings(ringPositions) {
    beginFrame();
    const r = COMBAT_HITBOX.ringCollectRadius;
    for (let i = 0; i < ringPositions.length; i++) {
      const p = ringPositions[i];
      pushSphere(p[0], p[1], p[2], r, 0x38bdf8, 0.14);
    }
    endFrame();
    lastSummary = {
      count: ringPositions.length,
      badges: [{ label: `Sphère collecte G-Ring (r = ${r.toFixed(1)} u)`, color: '#38bdf8' }],
    };
    return lastSummary;
  }

  function clear() {
    beginFrame();
    endFrame();
    lastSummary = { count: 0, badges: [] };
    return lastSummary;
  }

  function dispose() {
    unitBoxGeo.dispose();
    unitEdgesGeo.dispose();
    unitSphereGeo.dispose();
    unitSphereEdgesGeo.dispose();
    for (const s of boxSlots) {
      s.fillMat.dispose();
      s.wireMat.dispose();
    }
    for (const s of sphereSlots) {
      s.fillMat.dispose();
      s.wireMat.dispose();
    }
  }

  return {
    group,
    createShipCompoundObb,
    setShipCompoundPartActive,
    resetShipCompoundParts,
    syncShip,
    syncEnemy,
    syncObstacle,
    syncBoss,
    syncGRings,
    clear,
    dispose,
    getSummary: () => lastSummary,
  };
}
