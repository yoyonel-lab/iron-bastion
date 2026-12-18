import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getFreePort,
  startStaticServer,
  openSession,
  waitForGame,
  captureScreenshot,
  waitFrames,
  waitUntil,
  waitSimDelta,
} from './lib/cdp.mjs';
import { GPU_AO_MIP_READPIXELS_EXPR } from './lib/gpu_ao_mip_probe.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e/verify';
const DESKTOP = { width: 1280, height: 720, mobile: false, touch: false };

const STATE_SUMMARY = `(() => ({
  hudVisible: document.getElementById("hud").classList.contains("visible"),
  startHidden: !document.getElementById("start-screen").classList.contains("active"),
  phase: window.__IRON_BASTION__.state.phase,
  bossLabel: document.getElementById("boss-label").textContent,
  shieldText: document.getElementById("shield-pct").textContent,
  scoreText: document.getElementById("score-val").textContent,
  weaponText: document.getElementById("weapon-tier").textContent,
  bossVisible: window.__IRON_BASTION__.boss.root.visible,
  versionBadge: document.getElementById("version-badge").textContent,
  versionInfo: window.__IRON_BASTION__.getVersionInfo()
}))()`;

const key = (type, code, k) =>
  `window.dispatchEvent(new KeyboardEvent("${type}", { code: "${code}", key: "${k}" }))`;

async function amazonActions(evalJS) {
  await phase1Actions(evalJS);
}

async function runSession(url, label, actionsFn, shotName, extraFn = null, userDataDir = null) {
  const session = await openSession(url, label, DESKTOP, { userDataDir });
  try {
    const pre = await waitForGame(session.evalJS);
    await session.evalJS('document.getElementById("btn-play").click()');
    await waitUntil(
      session.evalJS,
      'document.getElementById("hud").classList.contains("visible") && window.__IRON_BASTION__.state.started',
      { label: `${label} start` }
    );
    await waitFrames(session.call, 2);
    await actionsFn(session.evalJS);
    await waitFrames(session.call, 2);
    const shotPath = await captureScreenshot(session.call, outDir, shotName);
    const extra = extraFn ? await extraFn(session.call, session.evalJS) : null;
    const stateSummary = await session.evalJS(STATE_SUMMARY);
    return { label, pre, stateSummary, extra, errors: session.errors, shotPath };
  } finally {
    await session.close();
  }
}

async function phase1Actions(evalJS) {
  await evalJS(`${key('keydown', 'KeyJ', 'j')}; ${key('keydown', 'Space', ' ')}`);
  await waitSimDelta(evalJS, 0.25);
  await evalJS(key('keyup', 'Space', ' '));
}

async function bossActions(evalJS) {
  // Policy 2A: Boss Direct Drop enters via BOSS_APPROACH (3.0s) -> BOSS_REVEAL (2.3s) -> BOSS_COMBAT
  await evalJS(
    '(() => { const g = window.__IRON_BASTION__; g.state.invulnTimer = 99; for (let i = 0; i < 335; i++) g.stepPhysics(1 / 60); })()'
  );
  await evalJS(`${key('keydown', 'KeyJ', 'j')}; ${key('keydown', 'KeyA', 'a')}`);
  await waitSimDelta(evalJS, 0.15);
  await evalJS(key('keyup', 'KeyA', 'a'));
}

function phaseOk(r, phase, extra) {
  const s = r.stateSummary;
  return r.errors.length === 0 && r.pre?.gameLoaded && s?.hudVisible && s?.phase === phase && extra(s);
}

async function runTransitionCheck(url, userDataDir = null) {
  const session = await openSession(url, 'TRANSITIONS', DESKTOP, { userDataDir });
  try {
    const pre = await waitForGame(session.evalJS);
    await session.evalJS('document.getElementById("btn-play").click()');
    await waitFrames(session.call, 2);
    // Complete STAGE_INTRO (0.55s) naturally -> CORRIDOR_PLAY -> trigger BOSS_APPROACH
    await session.evalJS(
      '(() => { const g = window.__IRON_BASTION__; g.state.invulnTimer = 99; for (let i = 0; i < 36; i++) g.stepPhysics(1 / 60); g.state.phaseTimer = g.state.phase1Duration - 3.0; for (let i = 0; i < 4; i++) g.stepPhysics(1 / 60); })()'
    );
    await waitFrames(session.call, 2);
    const approachSnap = await session.evalJS(`(() => ({
      active: window.__IRON_BASTION__.state.transition.active,
      seqId: window.__IRON_BASTION__.state.transition.seqId,
      bossLabel: document.getElementById("boss-label").textContent,
    }))()`);
    await session.evalJS(
      '(() => { const g = window.__IRON_BASTION__; for (let i = 0; i < 200; i++) g.stepPhysics(1 / 60); })()'
    );
    await waitFrames(session.call, 2);
    const orbitSnap = await session.evalJS(`(() => ({
      phase: window.__IRON_BASTION__.state.phase,
      cinematicCam: window.__IRON_BASTION__.state.cinematicCam,
      bossVisible: window.__IRON_BASTION__.boss.root.visible,
    }))()`);
    const orbitShot = await captureScreenshot(session.call, outDir, 'transition_orbit.png');
    // Finish BOSS_REVEAL naturally (no skipTransition), shatter shield gens (A -> B), destroy core -> BOSS_DEFEATED -> STAGE_WARP
    await session.evalJS(
      '(() => { const g = window.__IRON_BASTION__; for (let i = 0; i < 145; i++) g.stepPhysics(1 / 60); let guard = 0; while (g.boss.subPhase === "A" && guard++ < 10) { for (const gen of g.boss.shieldGens) if (gen.alive) gen.hp = 10; g.state.bombs = 1; g.triggerNovaBomb(); } g.boss.coreHp = 10; g.state.bombs = 1; g.triggerNovaBomb(); for (let i = 0; i < 172; i++) g.stepPhysics(1 / 60); })()'
    );
    await waitFrames(session.call, 2);
    const victorySnap = await session.evalJS(`(() => ({
      level: window.__IRON_BASTION__.state.level,
      phase: window.__IRON_BASTION__.state.phase,
      bannerActive: document.getElementById("sector-banner").classList.contains("active"),
      warpBoost: window.__IRON_BASTION__.state.warpLinesBoost,
    }))()`);
    const sectorShot = await captureScreenshot(session.call, outDir, 'transition_sector2.png');
    // Complete STAGE_WARP (1.8s) naturally -> S2 CORRIDOR_PLAY and verify full transition audit
    await session.evalJS(
      '(() => { const g = window.__IRON_BASTION__; for (let i = 0; i < 115; i++) g.stepPhysics(1 / 60); })()'
    );
    await waitFrames(session.call, 2);
    const cleanSnap = await session.evalJS(`(() => ({
      active: window.__IRON_BASTION__.state.transition.active,
      bannerActive: document.getElementById("sector-banner").classList.contains("active"),
      warpBoost: window.__IRON_BASTION__.state.warpLinesBoost,
      transitionAudit: window.__IRON_BASTION__.getTransitionAudit(),
    }))()`);
    return {
      pre,
      approachSnap,
      orbitSnap,
      victorySnap,
      cleanSnap,
      shots: [orbitShot, sectorShot],
      errors: session.errors,
    };
  } finally {
    await session.close();
  }
}

async function captureWaterfallShot(call, evalJS) {
  await evalJS(
    '(() => { const j = window.__IRON_BASTION__.jungleSceneryList; const wf = j.waterfallRig; wf.currPos.z = -90; wf.prevPos.z = -90; for (const s of j) { if (s.kind !== "waterfall" && s.currPos.z < wf.currPos.z) { s.currPos.y = 0; s.prevPos.y = 0; } } })()'
  );
  await waitFrames(call, 2);
  await captureScreenshot(call, outDir, 'level3_waterfall.png');
}

function selectShard(cases, shardSpec) {
  if (!shardSpec || shardSpec === '1/1') return cases;
  const [idxStr, totalStr] = shardSpec.split('/');
  const idx = Number.parseInt(idxStr, 10);
  const total = Number.parseInt(totalStr, 10);
  if (!Number.isInteger(idx) || !Number.isInteger(total) || idx < 1 || idx > total) {
    throw new Error(`Invalid E2E_SHARD '${shardSpec}', expected <1..N>/<N>`);
  }
  return cases.filter((_, i) => i % total === idx - 1);
}

function transitionOk(rTr) {
  const flags = [
    rTr.errors.length === 0,
    rTr.approachSnap.active,
    rTr.approachSnap.seqId === 'bossApproach',
    rTr.approachSnap.bossLabel.includes('INCOMING'),
    rTr.orbitSnap.phase === 2,
    rTr.orbitSnap.cinematicCam === 'ORBIT_BOSS',
    rTr.orbitSnap.bossVisible,
    rTr.victorySnap.level === 2,
    rTr.victorySnap.phase === 1,
    rTr.victorySnap.bannerActive,
    rTr.victorySnap.warpBoost > 0,
    !rTr.cleanSnap.active,
    !rTr.cleanSnap.bannerActive,
    rTr.cleanSnap.warpBoost === 0,
    Boolean(rTr.cleanSnap.transitionAudit?.ok),
    rTr.cleanSnap.transitionAudit?.skippedCount === 0,
    rTr.cleanSnap.transitionAudit?.masksHex === '1fd-006-000',
  ];
  return flags.every(Boolean);
}

function resolveConcurrency(total) {
  const raw = Number.parseInt(process.env.E2E_CONCURRENCY || '2', 10);
  const limit = Number.isInteger(raw) && raw > 0 ? raw : 2;
  return Math.min(limit, Math.max(1, total));
}

async function runCasesConcurrent(selected, concurrency) {
  const results = new Array(selected.length);
  let nextIdx = 0;
  async function worker() {
    // Reuse one Chrome profile dir sequentially per worker so ANGLE/SwiftShader disk shader cache stays warm
    const workerProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iron-bastion-e2e-prof-'));
    try {
      while (nextIdx < selected.length) {
        const idx = nextIdx++;
        results[idx] = await selected[idx].run(workerProfileDir);
      }
    } finally {
      fs.rmSync(workerProfileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

async function verifyVersionEndpoint(httpPort) {
  const url = `http://127.0.0.1:${httpPort}/version.json`;
  for (let i = 0; i < 40; i++) {
    try {
      const headRes = await fetch(url, { method: 'HEAD' });
      const getRes = await fetch(url, { cache: 'no-store' });
      if (headRes.status === 200 && getRes.status === 200) {
        const data = await getRes.json();
        return {
          ok: Boolean(
            data.env === 'local' &&
            /^\d+\.\d+\.\d+$/.test(data.version || '') &&
            /^[0-9a-f]{7,}$/.test(data.commitShort || '')
          ),
          headStatus: headRes.status,
          getStatus: getRes.status,
          data,
        };
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  return { ok: false, headStatus: 0, getStatus: 0, data: null };
}

async function main() {
  const httpPort = await getFreePort();
  const srv = startStaticServer(httpPort);
  try {
    const versionCheck = await verifyVersionEndpoint(httpPort);
    const base = `http://127.0.0.1:${httpPort}/index.html`;
    const allCases = [
      {
        key: 'r1',
        run: (prof) =>
          runSession(
            base,
            'PHASE1',
            phase1Actions,
            'phase1.png',
            async (call) =>
              (
                await call('Runtime.evaluate', {
                  expression: GPU_AO_MIP_READPIXELS_EXPR,
                  returnByValue: true,
                  awaitPromise: true,
                })
              )?.result?.value,
            prof
          ),
        verify: (r) =>
          phaseOk(
            r,
            1,
            (s) =>
              Boolean(r.pre?.startVisible && r.pre?.attractMode) &&
              Boolean(r.extra?.ok && r.extra?.bleedPct === 0) &&
              Boolean(versionCheck.ok) &&
              s.versionInfo?.env === 'local' &&
              s.versionInfo?.commitShort === versionCheck.data?.commitShort &&
              Boolean(
                s.versionBadge &&
                s.versionBadge.includes('LOCAL') &&
                s.versionBadge.includes(s.versionInfo.commitShort)
              )
          ),
      },
      {
        key: 'r2',
        run: (prof) => runSession(`${base}#boss`, 'PHASE2_BOSS', bossActions, 'phase2_boss.png', null, prof),
        verify: (r) => phaseOk(r, 2, (s) => s.bossVisible),
      },
      {
        key: 'r3',
        run: (prof) =>
          runSession(`${base}#level2`, 'LEVEL2_CANYON', phase1Actions, 'level2_canyon.png', null, prof),
        verify: (r) => phaseOk(r, 1, (s) => s.bossLabel.includes('GOLIATH')),
      },
      {
        key: 'r4',
        run: (prof) => runSession(`${base}#boss2`, 'LEVEL2_BOSS', bossActions, 'level2_boss.png', null, prof),
        verify: (r) => phaseOk(r, 2, (s) => s.bossLabel.includes('GOLIATH')),
      },
      {
        key: 'r5',
        run: (prof) =>
          runSession(
            `${base}#level3`,
            'LEVEL3_AMAZON',
            amazonActions,
            'level3_amazon.png',
            captureWaterfallShot,
            prof
          ),
        verify: (r) => phaseOk(r, 1, (s) => s.bossLabel.includes('MECHA-BOA')),
      },
      {
        key: 'r6',
        run: (prof) => runSession(`${base}#boss3`, 'LEVEL3_BOA', bossActions, 'level3_boa.png', null, prof),
        verify: (r) => phaseOk(r, 2, (s) => s.bossLabel.includes('MECHA-BOA')),
      },
      { key: 'rTr', run: (prof) => runTransitionCheck(base, prof), verify: transitionOk },
    ];
    const selected = selectShard(allCases, process.env.E2E_SHARD);
    const results = await runCasesConcurrent(selected, resolveConcurrency(selected.length));
    const out = {};
    let ok = selected.length > 0;
    for (let i = 0; i < selected.length; i++) {
      out[selected[i].key] = results[i];
      if (!selected[i].verify(results[i])) ok = false;
    }
    console.log(JSON.stringify(out, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
