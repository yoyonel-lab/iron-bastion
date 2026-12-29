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

/** Re-exported GI shader mode resolver (`'off' | 'debug' | 'frag' | 'vertex'`). */
export { resolveGiShaderMode };

/**
 * Resolves the per-frame baked AO R8 atlas upload budget to avoid frame-time spikes on TBDR mobile GPUs.
 * @param {import('../core/types.js').QualityPreset | string | undefined} preset - Active quality preset.
 * @returns {number} Maximum number of AO atlas textures finalized/uploaded per frame.
 */
export const resolveAoUploadBudget = (preset) => (preset === 'MOBILE' ? 1 : 2);

/**
 * Checks whether the static shadow diagnostic debug overlay is active (`uStaticShadowParams.w > 0.5`).
 * @returns {boolean} True when debug visualization is enabled.
 */
export const isStaticShadowDebugActive = () => SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w > 0.5;

/**
 * Tags global environment/VFX GPU resources and registers render-target & pass-scene providers with `gpuManager`.
 * @param {any} gm - Active GPU resource manager.
 * @param {{
 *   env: any,
 *   scene: import('three').Scene,
 *   ringCollectVfx: ReturnType<typeof createRingCollectVfx>,
 *   postfx: ReturnType<typeof createPostFX>,
 *   waterReflections: ReturnType<typeof createWaterReflectionSystem>,
 *   shipReflections: ReturnType<typeof createShipReflectionSystem>,
 *   staticShadows: ReturnType<typeof createStaticShadowSystem>,
 * }} c - Engine subsystem bundle.
 * @returns {void}
 */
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

/**
 * Instantiates all auxiliary rendering subsystems (clouds, water VFX/reflections, AO, GI, shadows, post-FX),
 * wires GPU resource tracking, and activates Sector 1 baked AO hydration.
 * @param {{
 *   scene: import('three').Scene,
 *   renderer: import('three').WebGLRenderer,
 *   camera: import('three').PerspectiveCamera,
 *   textures: import('../core/types.js').TextureRegistry,
 *   materials: import('../core/types.js').MaterialLibrary,
 *   env: any,
 *   settings: import('../core/types.js').Settings,
 *   gpuProfile?: import('../core/types.js').GpuProfile | null,
 *   isProfilerOpen?: () => boolean,
 *   onGiShaderModeChange?: (mode: string) => void,
 *   initialSector?: number,
 * }} params - Graphic engine initialization dependencies.
 * @returns {{
 *   volumetricClouds: ReturnType<typeof createVolumetricCloudSystem>,
 *   waterVfx: ReturnType<typeof createWaterVfx>,
 *   ringCollectVfx: ReturnType<typeof createRingCollectVfx>,
 *   waterPenetration: ReturnType<typeof createWaterPenetrationSystem>,
 *   waterReflections: ReturnType<typeof createWaterReflectionSystem>,
 *   shipReflections: ReturnType<typeof createShipReflectionSystem>,
 *   contactAo: ReturnType<typeof createContactAoSystem>,
 *   gpuManager: ReturnType<typeof createGpuResourceManager>,
 *   staticShadows: ReturnType<typeof createStaticShadowSystem>,
 *   bakedAoManager: ReturnType<typeof createBakedAoSectorManager>,
 *   postfx: ReturnType<typeof createPostFX>,
 *   precomputedGi: ReturnType<typeof createPrecomputedGiSystem>,
 *   envParts: Record<string, any>,
 * }} Initialized subsystem handles and precompiler `envParts` bundle.
 */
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
  initialSector = 1,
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
  bakedAoManager.setActiveSector(initialSector === 2 || initialSector === 3 ? initialSector : 1);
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
    getLazyCompileTargets: () => env.getLazyCompileTargets?.() || [],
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
