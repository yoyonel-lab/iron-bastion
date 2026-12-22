#!/usr/bin/env node
/**
 * Global S1-S3 Visibility Audit (`task audit:visibility`):
 * - Voie A (`--bvh`): Analytical Triangle-BVH PVS over ST4D camera volume Ω_cam + Ω_photo
 * - Voie B (`--gpu`): Live WebGL2 Vulkan ID-Buffer replay pass across full `replays/campaign.ibr2`
 * - Combined (`--bvh --gpu` or `--all`): Hybrid merge with pixel ROI + waste score ranking
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createMaterialLibrary, createNullTextures } from '../src/graphics/materials.js';
import { spawnCorridorScenery } from '../src/entities/scenery.js';
import { spawnCanyonScenery } from '../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../src/entities/jungleScenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from '../src/entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from '../src/entities/AmazonBoaBoss.js';
import { createSectorController } from '../src/gameplay/sector.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { extractVisibilityScene } from '../src/graphics/visibilitySceneExtractor.js';
import { VIS_CLASS, classifyEntity, evaluateScenePvs } from '../src/core/visibilityPvs.js';
import { getFreePort, startStaticServer, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const DEFAULT_OUT = '/tmp/iron-bastion-visibility-audit.json';
const GPU_VIEWPORT = Object.freeze({ width: 1280, height: 720, mobile: false, touch: false });
const ID_W = 480;
const ID_H = 270;
const REF_PX_SCALE = (1920 * 1080) / (ID_W * ID_H);

const REGIMES = Object.freeze([
  Object.freeze({ level: 1, regime: 'corridor', floorY: 0 }),
  Object.freeze({ level: 1, regime: 'boss', floorY: 0 }),
  Object.freeze({ level: 2, regime: 'corridor', floorY: 0 }),
  Object.freeze({ level: 2, regime: 'boss', floorY: 0 }),
  Object.freeze({ level: 3, regime: 'corridor', floorY: 14 }),
  Object.freeze({ level: 3, regime: 'boss', floorY: 0 }),
]);

const USAGE =
  'Usage: node scripts/audit_visibility.mjs [--bvh] [--gpu] [--all] [--sector 1|2|3] [--regime corridor|boss] [--step N] [--out path] [--json] [--fail-on-dead] [--strict-bvh-dead] [--max-wall-ms N]';

function consumeValueFlag(a, argv, i, opts) {
  if (a === '--sector') opts.sector = Number.parseInt(argv[i + 1], 10);
  else if (a === '--regime') opts.regime = argv[i + 1];
  else if (a === '--step') opts.step = Math.max(1, Number.parseInt(argv[i + 1], 10) || 12);
  else if (a === '--out') opts.out = argv[i + 1];
  else if (a === '--max-wall-ms') opts.maxWallMs = Math.max(1, Number.parseFloat(argv[i + 1]) || 0);
  else return false;
  return true;
}

export function parseArgs(argv) {
  const opts = {
    bvh: false,
    gpu: false,
    sector: null,
    regime: null,
    step: 12,
    out: DEFAULT_OUT,
    json: false,
    failOnDead: false,
    strictBvhDead: false,
    maxWallMs: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--bvh') opts.bvh = true;
    else if (a === '--gpu') opts.gpu = true;
    else if (a === '--all') opts.bvh = opts.gpu = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--fail-on-dead') opts.failOnDead = true;
    else if (a === '--strict-bvh-dead') opts.strictBvhDead = true;
    else if (consumeValueFlag(a, argv, i, opts)) i++;
    else throw new Error(`Unknown flag: ${a}\n${USAGE}`);
  }
  if (!opts.bvh && !opts.gpu) opts.bvh = true;
  return opts;
}

function filterRegimes(opts) {
  return REGIMES.filter(
    (r) => (!opts.sector || r.level === opts.sector) && (!opts.regime || r.regime === opts.regime)
  );
}

function buildHeadlessSectorRig() {
  const mats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const root = new THREE.Group();
  const sceneryList = spawnCorridorScenery(root, mats);
  const canyonSceneryList = spawnCanyonScenery(root, mats);
  const jungleSceneryList = spawnJungleScenery(root, mats);
  const bosses = {
    1: createIronBastionBoss(mats),
    2: createCanyonGoliathBoss(mats),
    3: createAmazonBoaBoss(mats),
  };
  const state = {
    level: 1,
    plateauY: 0,
    targetBiomeMix: 0,
    targetJungleMix: 0,
    biomeMix: 0,
    jungleMix: 0,
    bossApproachActive: false,
    worldSpeed: 40,
    worldScrollZ: 0,
    fsm: { activePhase: 1, current: GAME_STATE.CORRIDOR_PLAY },
  };
  const kin = {
    shipPos: new THREE.Vector3(0, 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, 6.5, 0),
    shipVel: new THREE.Vector3(),
  };
  const sector = createSectorController({
    state,
    kin,
    fsm: { dispatch() {} },
    sceneryList,
    canyonSceneryList,
    jungleSceneryList,
    outbox: { emit() {} },
    physicsEngine: { resolveObstacleCollision() {} },
    spawnEnemy() {},
    spawnRing() {},
    damagePlayer: Object.assign(() => {}, { setNextMeta() {} }),
  });
  const lists = { 1: sceneryList, 2: canyonSceneryList, 3: jungleSceneryList };
  return { state, bosses, sector, lists, jungleSceneryList };
}

function prepareBvhRegime(rig, spec) {
  const { state, bosses, sector, lists, jungleSceneryList } = rig;
  const { level, regime } = spec;
  sector.resetAllCorridorScenery();
  sector.applyBiomeTargets(level, true);
  for (const b of Object.values(bosses)) b.root.visible = false;
  if (regime === 'corridor') {
    if (level === 3) sector.resetJungleCorridor(14.0);
    else state.plateauY = 0;
    state.fsm.activePhase = 1;
    state.fsm.current = GAME_STATE.CORRIDOR_PLAY;
    sector.syncSceneryVisibility();
    return {
      list: lists[level],
      extractOpts: {
        level,
        regime: 'corridor',
        floorY: spec.floorY,
        visibleOnly: false,
        includeBackdrop: false,
        includeBoss: null,
        includeGhostWraps: true,
      },
    };
  }
  state.plateauY = 0;
  state.fsm.activePhase = 2;
  state.fsm.current = GAME_STATE.BOSS_COMBAT;
  sector.syncSceneryVisibility();
  sector.cullBossArenaScenery();
  if (level === 3 && jungleSceneryList.bossBackdrop) jungleSceneryList.bossBackdrop.visible = true;
  const activeBoss = bosses[level];
  activeBoss.root.visible = true;
  return {
    list: lists[level],
    extractOpts: {
      level,
      regime: 'boss',
      floorY: 0,
      visibleOnly: true,
      includeBackdrop: level === 3,
      includeBoss: activeBoss,
      includeGhostWraps: false,
    },
  };
}

function runBvhAudit(regimes) {
  const t0 = performance.now();
  const rig = buildHeadlessSectorRig();
  const results = [];
  for (const spec of regimes) {
    const { list, extractOpts } = prepareBvhRegime(rig, spec);
    const extracted = extractVisibilityScene(list, extractOpts);
    const pvs = evaluateScenePvs(extracted, { level: spec.level, regime: spec.regime, floorY: spec.floorY });
    results.push({ ...pvs, stats: extracted.stats });
  }
  return { mode: 'bvh', wallMs: +(performance.now() - t0).toFixed(1), regimes: results };
}

async function waitForHttpReady(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(100);
  }
  throw new Error(`serve.sh failed on port ${port}`);
}

async function evalStrict(session, expression) {
  const res = await session.call('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res?.exceptionDetails) throw new Error(`Page eval error: ${JSON.stringify(res.exceptionDetails)}`);
  return res?.result?.value;
}

const INJECT_ID_BUFFER_SCRIPT = `(() => {
  if (window.__VIS_AUDIT__) return true;
  const THREE_PROMISE = import('three');
  window.__VIS_AUDIT__ = {
    async init(w, h) {
      const THREE = await THREE_PROMISE;
      const g = window.__IRON_BASTION__;
      const scene = g.boss?.root?.parent || g.sceneryList?.[0]?.mesh?.parent?.parent;
      const rt = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: true,
        type: THREE.UnsignedByteType,
      });
      const pxBuf = new Uint8Array(w * h * 4);
      const idToKey = ['__bg__'];
      const keyToId = new Map();
      const matCache = new Map();
      const instGeoCache = new WeakMap();
      const blackMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
      const prevColor = new THREE.Color();

      const SKYBOX_MAX_RADIUS = 400;
      const allocId = (key) => {
        let id = keyToId.get(key);
        if (id !== undefined) return id;
        id = idToKey.length;
        idToKey.push(key);
        keyToId.set(key, id);
        return id;
      };
      const idRgb = (id) => [(id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255];

      const makeFlatMat = (id, origMat, fogFar) => {
        const hasAlpha = Boolean((origMat?.alphaTest ?? 0) > 0 && origMat?.map);
        const side = origMat?.side ?? THREE.FrontSide;
        const cKey = id + '|' + (hasAlpha ? origMat.map.uuid + ':' + origMat.alphaTest : '0') + '|' + side;
        let mat = matCache.get(cKey);
        if (mat) {
          mat.uniforms.uFogFar.value = fogFar;
          return mat;
        }
        const [r, gC, b] = idRgb(id);
        mat = new THREE.ShaderMaterial({
          side,
          uniforms: {
            uColor: { value: new THREE.Vector3(r, gC, b) },
            uFogFar: { value: fogFar },
            uAlphaTest: { value: hasAlpha ? origMat.alphaTest : 0.0 },
            uMap: { value: hasAlpha ? origMat.map : null },
          },
          vertexShader: 'varying vec2 vUv; varying float vViewZ; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewZ = -mv.z; gl_Position = projectionMatrix * mv; }',
          fragmentShader: hasAlpha
            ? 'uniform vec3 uColor; uniform float uFogFar, uAlphaTest; uniform sampler2D uMap; varying vec2 vUv; varying float vViewZ; void main(){ if (vViewZ > uFogFar) discard; if (texture2D(uMap, vUv).a < uAlphaTest) discard; gl_FragColor = vec4(uColor, 1.0); }'
            : 'uniform vec3 uColor; uniform float uFogFar; varying float vViewZ; void main(){ if (vViewZ > uFogFar) discard; gl_FragColor = vec4(uColor, 1.0); }',
        });
        matCache.set(cKey, mat);
        return mat;
      };

      const makeInstMat = (origMat, fogFar) => {
        const hasAlpha = Boolean((origMat?.alphaTest ?? 0) > 0 && origMat?.map);
        const side = origMat?.side ?? THREE.FrontSide;
        const cKey = 'INST|' + (hasAlpha ? origMat.map.uuid + ':' + origMat.alphaTest : '0') + '|' + side;
        let mat = matCache.get(cKey);
        if (mat) {
          mat.uniforms.uFogFar.value = fogFar;
          return mat;
        }
        mat = new THREE.ShaderMaterial({
          side,
          uniforms: {
            uFogFar: { value: fogFar },
            uAlphaTest: { value: hasAlpha ? origMat.alphaTest : 0.0 },
            uMap: { value: hasAlpha ? origMat.map : null },
          },
          vertexShader: 'attribute vec3 aEntityColor; varying vec3 vIdCol; varying vec2 vUv; varying float vViewZ; void main(){ vIdCol = aEntityColor; vUv = uv; vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0); vViewZ = -mv.z; gl_Position = projectionMatrix * mv; }',
          fragmentShader: hasAlpha
            ? 'uniform float uFogFar, uAlphaTest; uniform sampler2D uMap; varying vec3 vIdCol; varying vec2 vUv; varying float vViewZ; void main(){ if (vViewZ > uFogFar) discard; if (texture2D(uMap, vUv).a < uAlphaTest) discard; gl_FragColor = vec4(vIdCol, 1.0); }'
            : 'uniform float uFogFar; varying vec3 vIdCol; varying float vViewZ; void main(){ if (vViewZ > uFogFar) discard; gl_FragColor = vec4(vIdCol, 1.0); }',
        });
        matCache.set(cKey, mat);
        return mat;
      };

      const getInstProxyGeo = (inst, cap) => {
        let entry = instGeoCache.get(inst);
        if (!entry) {
          const geo = new THREE.BufferGeometry();
          geo.index = inst.geometry.index;
          const attr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
          geo.attributes = { ...inst.geometry.attributes, aEntityColor: attr };
          entry = { geo, attr, origGeo: inst.geometry };
          instGeoCache.set(inst, entry);
        }
        return entry;
      };

      const resolveRegime = () => {
        const lvl = g.state.level || 1;
        const isBoss = g.state.fsm?.activePhase === 2;
        return { level: lvl, regime: isBoss ? 'boss' : 'corridor' };
      };

      const isNonAuditedTransparent = (obj, mat, auditedSet) => {
        if (auditedSet.has(obj)) return false;
        if (obj.isPoints || obj.isLineSegments || obj.isLine) return true;
        if (!mat) return false;
        if (mat.blending === THREE.AdditiveBlending) return true;
        if (mat.transparent && mat.depthWrite === false && !mat.alphaTest) return true;
        return false;
      };

      const countsByRegime = {};

      window.__VIS_AUDIT__.captureFrame = () => {
        const { level, regime } = resolveRegime();
        const regKey = 'S' + level + ':' + regime;
        const lists = { 1: g.sceneryList, 2: g.canyonSceneryList, 3: g.jungleSceneryList };
        const activeList = lists[level] || g.sceneryList;
        const fogFar = scene.fog?.far ?? 315;
        const saved = [];
        const auditedObjs = new Set();

        const tagTree = (root, entityId, skipMist = true) => {
          if (!root || !root.visible) return;
          root.traverse((ch) => {
            if (!ch.isMesh || !ch.visible) return;
            const m = Array.isArray(ch.material) ? ch.material[0] : ch.material;
            if (skipMist && (m === g.materials?.jungleMistMat || m?.blending === THREE.AdditiveBlending)) {
              saved.push({ obj: ch, vis: ch.visible });
              ch.visible = false;
              return;
            }
            const id = allocId(regKey + '|' + entityId);
            auditedObjs.add(ch);
            saved.push({ obj: ch, mat: ch.material });
            ch.material = makeFlatMat(id, m, fogFar);
          });
        };

        const slotIdxMap = new Map();
        for (let i = 0; i < (activeList?.length || 0); i++) slotIdxMap.set(activeList[i], i);

        for (const batch of activeList?.shadowBatches || []) {
          if (batch.mode === 'heroHorizon') {
            for (const slot of batch.slots || []) {
              const sIdx = slotIdxMap.get(slot) ?? -1;
              tagTree(slot.mesh, 'S' + level + ':' + regime + ':' + slot.kind + '#' + sIdx);
            }
            continue;
          }
          for (const part of batch.parts || []) {
            const inst = part.inst;
            if (!inst.visible || inst.count <= 0) continue;
            const proxy = getInstProxyGeo(inst, batch.capacity);
            const arr = proxy.attr.array;
            // Freshness contract: stepDeterministicFrame(n, true, false) runs renderFrame() ->
            // list.syncInstances() -> pushSlotMatrices(), updating batch.prevSlots[k] for the
            // exact current frame immediately before captureFrame() runs (0-frame lag).
            for (let k = 0; k < inst.count; k++) {
              const slot = batch.prevSlots?.[k];
              const sIdx = slot ? (slotIdxMap.get(slot) ?? -1) : -1;
              const eid = slot ? 'S' + level + ':' + regime + ':' + slot.kind + '#' + sIdx : 'unknown';
              const id = allocId(regKey + '|' + eid);
              const [r, gC, b] = idRgb(id);
              arr[k * 3] = r;
              arr[k * 3 + 1] = gC;
              arr[k * 3 + 2] = b;
            }
            proxy.attr.needsUpdate = true;
            auditedObjs.add(inst);
            saved.push({ obj: inst, mat: inst.material, geo: inst.geometry });
            inst.geometry = proxy.geo;
            inst.material = makeInstMat(Array.isArray(inst.material) ? inst.material[0] : inst.material, fogFar);
          }
        }
        if (activeList?.waterfallRig?.mesh?.visible) {
          const wf = activeList.waterfallRig;
          const sIdx = slotIdxMap.get(wf) ?? -1;
          tagTree(wf.mesh, 'S' + level + ':' + regime + ':' + wf.kind + '#' + sIdx);
        }
        if (level === 3 && activeList?.bossBackdrop?.visible) {
          tagTree(activeList.bossBackdrop, 'S3:' + regime + ':bossBackdrop');
        }
        const bosses = { 1: g.boss, 2: g.canyonBoss, 3: g.boaBoss };
        if (bosses[level]?.root?.visible) {
          tagTree(bosses[level].root, 'S' + level + ':' + regime + ':boss_hull');
        }

        scene.traverse((ch) => {
          if (auditedObjs.has(ch) || !ch.visible) return;
          if (!ch.isMesh && !ch.isPoints && !ch.isLine && !ch.isLineSegments) return;
          const m = Array.isArray(ch.material) ? ch.material[0] : ch.material;
          if (isNonAuditedTransparent(ch, m, auditedObjs) || (ch.geometry?.boundingSphere?.radius ?? 0) > SKYBOX_MAX_RADIUS) {
            saved.push({ obj: ch, vis: ch.visible });
            ch.visible = false;
          } else if (ch.isMesh && !ch.isInstancedMesh) {
            saved.push({ obj: ch, mat: ch.material });
            ch.material = blackMat;
          }
        });

        const prevTarget = g.renderer.getRenderTarget();
        const prevAutoClear = g.renderer.autoClear;
        const prevClearAlpha = g.renderer.getClearAlpha();
        g.renderer.getClearColor(prevColor);
        try {
          g.renderer.setRenderTarget(rt);
          g.renderer.setClearColor(0x000000, 1);
          g.renderer.clear(true, true, false);
          g.renderer.render(scene, g.camera);
          g.renderer.readRenderTargetPixels(rt, 0, 0, w, h, pxBuf);
        } finally {
          g.renderer.setRenderTarget(prevTarget);
          g.renderer.setClearColor(prevColor, prevClearAlpha);
          g.renderer.autoClear = prevAutoClear;
          for (let i = saved.length - 1; i >= 0; i--) {
            const s = saved[i];
            if (s.mat !== undefined) s.obj.material = s.mat;
            if (s.geo !== undefined) s.obj.geometry = s.geo;
            if (s.vis !== undefined) s.obj.visible = s.vis;
          }
        }

        const frameCounts = new Map();
        for (let p = 0; p < pxBuf.length; p += 4) {
          const id = pxBuf[p] | (pxBuf[p + 1] << 8) | (pxBuf[p + 2] << 16);
          if (id > 0) frameCounts.set(id, (frameCounts.get(id) || 0) + 1);
        }
        let rec = countsByRegime[regKey];
        if (!rec) rec = countsByRegime[regKey] = { level, regime, frames: 0, entities: {} };
        rec.frames++;
        for (const [id, px] of frameCounts) {
          const fullKey = idToKey[id];
          if (!fullKey) continue;
          const sep = fullKey.indexOf('|');
          const eid = sep >= 0 ? fullKey.slice(sep + 1) : fullKey;
          let ent = rec.entities[eid];
          if (!ent) ent = rec.entities[eid] = { visibleFrames: 0, totalPx: 0, peakPx: 0 };
          ent.visibleFrames++;
          ent.totalPx += px;
          if (px > ent.peakPx) ent.peakPx = px;
        }
        return true;
      };

      window.__VIS_AUDIT__.getResults = () => countsByRegime;
      return true;
    },
  };
  return true;
})()`;

function finalizeGpuRegimeStats(rawCounts, stepTicks, filterSet) {
  const stepSec = stepTicks / 60;
  const totalIdPx = ID_W * ID_H;
  const out = {};
  for (const [regKey, rec] of Object.entries(rawCounts || {})) {
    const matchKey = `${rec.level}:${rec.regime}`;
    if (!filterSet.has(matchKey)) continue;
    const entities = {};
    for (const [eid, e] of Object.entries(rec.entities)) {
      const meanScreenPct = +((e.totalPx / Math.max(1, rec.frames) / totalIdPx) * 100).toFixed(4);
      // screenCoveragePx unit: pixel-seconds (px·s) normalized to 1920x1080 reference resolution.
      entities[eid] = {
        visibleFrames: e.visibleFrames,
        screenCoveragePx: +(e.totalPx * REF_PX_SCALE * stepSec).toFixed(1),
        peakPx: Math.round(e.peakPx * REF_PX_SCALE),
        meanScreenPct,
      };
    }
    out[regKey] = { level: rec.level, regime: rec.regime, frames: rec.frames, entities };
  }
  return out;
}

async function runGpuIdBufferAudit(regimes, stepTicks) {
  const t0 = performance.now();
  const port = await getFreePort();
  const srv = startStaticServer(port);
  let session = null;
  try {
    await waitForHttpReady(port);
    const url = `http://127.0.0.1:${port}/index.html?replay=replays/campaign.ibr2&capture=1&audio=0`;
    session = await openSession(url, 'VIS-AUDIT-GPU', GPU_VIEWPORT, { gpu: 'vulkan' });
    const pre = await waitForGame(session.evalJS);
    if (!pre?.gameLoaded) throw new Error('Game failed to boot for GPU ID-Buffer audit');
    await evalStrict(
      session,
      `new Promise((resolve, reject) => {
        const deadline = Date.now() + 15000;
        const poll = () => {
          const st = window.__IRON_BASTION__?.getReplayStatus?.();
          if (st?.loaded && st?.totalTicks > 0) return resolve(true);
          if (Date.now() > deadline) return reject(new Error('Replay load timeout'));
          setTimeout(poll, 50);
        };
        poll();
      })`
    );
    await evalStrict(session, INJECT_ID_BUFFER_SCRIPT);
    await evalStrict(session, `window.__VIS_AUDIT__.init(${ID_W}, ${ID_H})`);
    const totalTicks = await evalStrict(session, 'window.__IRON_BASTION__.getReplayStatus().totalTicks');
    let remaining = totalTicks;
    const chunkSamples = 64;
    while (remaining > 0) {
      const budget = Math.min(remaining, stepTicks * chunkSamples);
      await evalStrict(
        session,
        `(() => {
          let rem = ${budget};
          while (rem > 0) {
            const n = Math.min(${stepTicks}, rem);
            window.__IRON_BASTION__.stepDeterministicFrame(n, true, false);
            window.__VIS_AUDIT__.captureFrame();
            rem -= n;
          }
          return true;
        })()`
      );
      remaining -= budget;
    }
    const rawCounts = await evalStrict(session, 'window.__VIS_AUDIT__.getResults()');
    const filterSet = new Set(regimes.map((r) => `${r.level}:${r.regime}`));
    const regimeStats = finalizeGpuRegimeStats(rawCounts, stepTicks, filterSet);
    return {
      mode: 'gpu',
      wallMs: +(performance.now() - t0).toFixed(1),
      totalTicks,
      stepTicks,
      consoleErrors: [...session.errors],
      regimes: regimeStats,
    };
  } finally {
    await session?.close?.();
    srv.kill();
  }
}

function mergeSingleEntity(ent, gpuRec, level, regime, strictBvhDead, contradictions) {
  const gEnt = gpuRec?.entities?.[ent.entityId] || null;
  const meanScreenPct = gEnt ? gEnt.meanScreenPct : gpuRec ? 0 : null;
  const gpuSeen = Boolean(gEnt && gEnt.visibleFrames > 0);
  const bvhAllZero = ent.pvsPrimary <= 0 && ent.pvsShadow <= 0 && ent.pvsRefl <= 0 && ent.pvsPhoto <= 0;
  let classification;
  let gpuContradiction = false;
  if (!strictBvhDead && gpuSeen && bvhAllZero) {
    // M1 safety veto: empirical GPU pixels override analytical BVH DEAD until Ω_cam gap is resolved.
    classification = VIS_CLASS.LOW_ROI;
    gpuContradiction = true;
    contradictions.push({
      level,
      regime,
      entityId: ent.entityId,
      tris: ent.tris,
      visibleFrames: gEnt.visibleFrames,
      screenCoveragePx: gEnt.screenCoveragePx,
      peakPx: gEnt.peakPx,
    });
  } else {
    classification = classifyEntity({
      pvsPrimary: ent.pvsPrimary,
      pvsShadow: ent.pvsShadow,
      pvsRefl: ent.pvsRefl,
      pvsPhoto: ent.pvsPhoto,
      tris: ent.tris,
      meanScreenPct,
    });
  }
  const roi = gEnt && ent.tris > 0 ? +(gEnt.screenCoveragePx / ent.tris).toFixed(2) : null;
  return { ...ent, classification, gpu: gEnt, roi, gpuContradiction };
}

export function mergeBvhAndGpu(bvhReport, gpuReport, { strictBvhDead = false } = {}) {
  const gpuRegimes = gpuReport?.regimes || {};
  const contradictions = [];
  const mergedRegimes = (bvhReport?.regimes || []).map((reg) => {
    const regKey = `S${reg.level}:${reg.regime}`;
    const gpuRec = gpuRegimes[regKey] || null;
    const summary = {
      ...reg.summary,
      byClass: Object.fromEntries(Object.values(VIS_CLASS).map((k) => [k, 0])),
      deadEntities: 0,
      deadTris: 0,
      contradictions: 0,
    };
    const entities = reg.entities.map((ent) => {
      const mergedEnt = mergeSingleEntity(ent, gpuRec, reg.level, reg.regime, strictBvhDead, contradictions);
      summary.byClass[mergedEnt.classification]++;
      if (mergedEnt.classification === VIS_CLASS.DEAD) {
        summary.deadEntities++;
        summary.deadTris += ent.tris;
      }
      if (mergedEnt.gpuContradiction) summary.contradictions++;
      return mergedEnt;
    });
    entities.sort((a, b) => b.wasteScore - a.wasteScore);
    return { ...reg, gpuFrames: gpuRec?.frames ?? 0, summary, entities };
  });
  return { bvhReport, gpuReport, regimes: mergedRegimes, contradictions };
}

function printDeadAndContradictions(merged) {
  for (const r of merged.regimes) {
    const dead = r.entities.filter((e) => e.classification === VIS_CLASS.DEAD);
    if (!dead.length) continue;
    console.log(`\n[DEAD in S${r.level} ${r.regime}] (${dead.length} entities, ${r.summary.deadTris} tris):`);
    for (const d of dead.slice(0, 15)) {
      console.log(
        `  - ${d.entityId} | tris=${d.tris} | centroid=[${d.centroid.map((v) => v.toFixed(1)).join(', ')}]`
      );
    }
  }
  if (!merged.contradictions?.length) return;
  console.log(`\n[GPU_CONTRADICTION: BVH=0% but rendered on GPU] (${merged.contradictions.length} entities):`);
  for (const c of merged.contradictions) {
    console.log(`  - ${c.entityId} | tris=${c.tris} | gpuFrames=${c.visibleFrames} | peakPx=${c.peakPx}`);
  }
}

function printMarkdownSummary(merged, gpuOnlyReport) {
  if (merged?.regimes?.length) {
    console.log(
      '\n| Regime | Entities | Tris | DEAD | PHOTO | SEC | LOW_ROI | HERO | Dead Tris | GPU Frames | BVH ms |'
    );
    console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const r of merged.regimes) {
      const c = r.summary.byClass;
      console.log(
        `| S${r.level} ${r.regime} | ${r.summary.totalEntities} | ${r.summary.totalTris} | ${c.DEAD} | ${c.PHOTO_ONLY} | ${c.SECONDARY} | ${c.LOW_ROI} | ${c.HERO} | ${r.summary.deadTris} | ${r.gpuFrames || 0} | ${r.evalMs} |`
      );
    }
    printDeadAndContradictions(merged);
    return;
  }
  if (!gpuOnlyReport) return;
  console.log('\n| Regime | Frames | Entities Seen |');
  console.log('| --- | ---: | ---: |');
  for (const [k, v] of Object.entries(gpuOnlyReport.regimes)) {
    console.log(`| ${k} | ${v.frames} | ${Object.keys(v.entities).length} |`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const regimes = filterRegimes(opts);
  const bvhReport = opts.bvh ? runBvhAudit(regimes) : null;
  const gpuReport = opts.gpu ? await runGpuIdBufferAudit(regimes, opts.step) : null;
  const merged = bvhReport ? mergeBvhAndGpu(bvhReport, gpuReport, { strictBvhDead: opts.strictBvhDead }) : null;
  const contradictions = merged?.contradictions || [];
  const payload = {
    generatedAt: new Date().toISOString(),
    bvhWallMs: bvhReport?.wallMs ?? null,
    gpuWallMs: gpuReport?.wallMs ?? null,
    gpuConsoleErrors: gpuReport?.consoleErrors ?? [],
    contradictions,
    regimes: merged ? merged.regimes : gpuReport?.regimes || {},
  };
  fs.writeFileSync(opts.out, JSON.stringify(payload, null, 2));
  if (opts.json) console.log(JSON.stringify(payload, null, 2));
  else printMarkdownSummary(merged, gpuReport);

  if (gpuReport && gpuReport.consoleErrors.length > 0) {
    console.error('[audit:visibility] GPU console/WebGL errors:', gpuReport.consoleErrors);
    process.exitCode = 1;
  }
  const deadCount = merged ? merged.regimes.reduce((s, r) => s + r.summary.deadEntities, 0) : 0;
  if (opts.failOnDead && (deadCount > 0 || contradictions.length > 0)) {
    console.error(
      `[audit:visibility] FAIL: ${deadCount} DEAD entities, ${contradictions.length} GPU/BVH contradictions detected.`
    );
    process.exitCode = 2;
  }
  if (opts.maxWallMs && bvhReport && bvhReport.wallMs > opts.maxWallMs) {
    console.error(`[audit:visibility] FAIL: BVH wall time ${bvhReport.wallMs}ms > SLA ${opts.maxWallMs}ms.`);
    process.exitCode = process.exitCode || 3;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
