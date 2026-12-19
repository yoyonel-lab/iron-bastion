// @ts-check
import { GPU_PASS_CONTRACTS } from '../core/gpuBudgets.js';
import { createGpuResourceManager } from './gpuResourceManager.js';
import { createBakedAoSectorManager } from './bakedAoSectorManager.js';
import { createContactAoSystem } from './contactAo.js';
import { SHARED_STATIC_SHADOW_UNIFORMS, createStaticShadowSystem } from './staticShadows.js';
import { createPrecomputedGiSystem, resolveGiShaderMode } from './giSystem.js';
import { createWaterVfx } from './waterVfx.js';
import { createRingCollectVfx } from './ringCollectVfx.js';
import { createWaterReflectionSystem } from './waterReflections.js';
import { createShipReflectionSystem } from './shipReflections.js';
import { createVolumetricCloudSystem } from './cloudSky.js';
import { createWaterPenetrationSystem } from './waterPenetration.js';
import { createPostFX } from './postfx.js';

export { resolveGiShaderMode };

export const resolveAoUploadBudget = (preset) => (preset === 'MOBILE' ? 1 : 2);
export const isStaticShadowDebugActive = () => SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w > 0.5;

export function registerEngineGpuResources(gm, c) {
  for (const r of [c.env.skyDome, c.env.oceanMesh, c.scene.environment, ...(c.env.vistaRings || [])])
    if (r) gm.tagResource(r, { owner: 'environment', scope: 'global' });
  gm.tagResource(c.ringCollectVfx.rootGroup, { owner: 'vfx', scope: 'global' });
  /** @type {Array<[string, () => any[], string]>} */
  const rtProvs = [
    ['postfx', c.postfx.getRenderTargets, 'postfx'],
    ['waterReflections', c.waterReflections.getRenderTargets, 'water-refl'],
    ['shipReflections', c.shipReflections.getRenderTargets, 'ship-refl'],
    [
      'staticShadows',
      () => {
        const d = c.staticShadows.getDebugState?.();
        return [
          ...(d?.renderTarget ? [{ name: 'shadow_static', rt: d.renderTarget, role: 'depth_only' }] : []),
          ...(d?.boss?.renderTarget ? [{ name: 'shadow_boss', rt: d.boss.renderTarget, role: 'depth_only' }] : []),
        ];
      },
      'shadows',
    ],
  ];
  for (const [k, fn, scope] of rtProvs) gm.registerRenderTargetProvider(k, fn, { owner: k, scope });
  /** @type {Array<[string, () => any, string]>} */
  const passes = [
    ['shadowStatic', () => c.staticShadows.getDebugState?.()?.shadowScene || null, 'shadows'],
    ['shadowBoss', () => c.staticShadows.getDebugState?.()?.boss?.bossScene || null, 'shadows'],
    ['waterRefl', () => c.waterReflections.getDebugState?.()?.reflectionScene || null, 'water-refl'],
  ];
  for (const [k, fn, scope] of passes) gm.registerPassScene(k, fn, { ...GPU_PASS_CONTRACTS[k], scope });
}

export function createEngineSubsystems({
  scene,
  renderer,
  camera,
  textures,
  materials,
  env,
  settings,
  gpuProfile,
  isProfilerOpen,
  onGiShaderModeChange,
}) {
  const maxCloudAniso = renderer?.capabilities?.getMaxAnisotropy?.() || 1;
  const volumetricClouds = createVolumetricCloudSystem({ settings, gpuProfile, maxAnisotropy: maxCloudAniso });
  const waterVfx = createWaterVfx(scene, textures, settings);
  const ringCollectVfx = createRingCollectVfx(scene);
  const waterPenetration = createWaterPenetrationSystem(scene, textures, settings, env.oceanMat);
  const waterReflections = createWaterReflectionSystem({ renderer, skyMat: env.skyMat, settings, gpuProfile });
  const shipReflections = createShipReflectionSystem({ renderer, scene, waterReflections, settings });
  const contactAo = createContactAoSystem(scene, textures.contactAoMap, settings);
  const gpuManager = createGpuResourceManager();
  const staticShadows = createStaticShadowSystem(renderer, settings, { gpuManager });
  const bakedAoManager = createBakedAoSectorManager({
    textures,
    materials,
    gpuManager,
    maxUploadsPerFrame: resolveAoUploadBudget(settings?.preset),
  });
  bakedAoManager.setActiveSector(1);
  const postfx = createPostFX({ renderer, scene, camera, settings, isProfilerOpen, gpuProfile });
  const precomputedGi = createPrecomputedGiSystem({
    settings,
    gpuManager,
    onShaderModeChange: onGiShaderModeChange,
  });
  registerEngineGpuResources(gpuManager, {
    env,
    scene,
    ringCollectVfx,
    postfx,
    waterReflections,
    shipReflections,
    staticShadows,
  });
  const envParts = {
    skyDome: env.skyDome,
    oceanMesh: env.oceanMesh,
    vistaRings: env.vistaRings,
    waterVfx,
    ringCollectVfx,
    waterPenetration,
    waterReflections,
    contactAo,
  };
  return {
    volumetricClouds,
    waterVfx,
    ringCollectVfx,
    waterPenetration,
    waterReflections,
    shipReflections,
    contactAo,
    gpuManager,
    staticShadows,
    bakedAoManager,
    postfx,
    precomputedGi,
    envParts,
  };
}
