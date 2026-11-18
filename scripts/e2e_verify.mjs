import { getFreePort, startStaticServer, openSession, waitForGame, captureScreenshot, sleep } from './lib/cdp.mjs';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e';
const DESKTOP = { width: 1280, height: 720, mobile: false, touch: false };

const STATE_SUMMARY = `(() => ({
  hudVisible: document.getElementById("hud").classList.contains("visible"),
  startHidden: !document.getElementById("start-screen").classList.contains("active"),
  phase: window.__IRON_BASTION__.state.phase,
  bossLabel: document.getElementById("boss-label").textContent,
  shieldText: document.getElementById("shield-pct").textContent,
  scoreText: document.getElementById("score-val").textContent,
  weaponText: document.getElementById("weapon-tier").textContent,
  bossVisible: window.__IRON_BASTION__.boss.root.visible
}))()`;

const key = (type, code, k) =>
  `window.dispatchEvent(new KeyboardEvent("${type}", { code: "${code}", key: "${k}" }))`;

async function amazonActions(evalJS) {
  await phase1Actions(evalJS);
}

async function runSession(url, label, actionsFn, shotName, extraFn = null) {
  const session = await openSession(url, label, DESKTOP);
  try {
    const pre = await waitForGame(session.evalJS);
    await session.evalJS('document.getElementById("btn-play").click()');
    await sleep(1200);
    await actionsFn(session.evalJS);
    await sleep(700);
    const shotPath = await captureScreenshot(session.call, outDir, shotName);
    if (extraFn) await extraFn(session.call, session.evalJS);
    const stateSummary = await session.evalJS(STATE_SUMMARY);
    return { label, pre, stateSummary, errors: session.errors, shotPath };
  } finally {
    session.close();
  }
}

async function phase1Actions(evalJS) {
  await evalJS(`${key('keydown', 'KeyJ', 'j')}; ${key('keydown', 'Space', ' ')}`);
  await sleep(1600);
  await evalJS(key('keyup', 'Space', ' '));
}

async function bossActions(evalJS) {
  await evalJS(`${key('keydown', 'KeyJ', 'j')}; ${key('keydown', 'KeyA', 'a')}`);
  await sleep(500);
  await evalJS(key('keyup', 'KeyA', 'a'));
}

function phaseOk(r, phase, extra) {
  const s = r.stateSummary;
  return r.errors.length === 0 && r.pre?.gameLoaded && s?.hudVisible && s?.phase === phase && extra(s);
}

async function main() {
  const httpPort = await getFreePort();
  const srv = startStaticServer(httpPort);
  try {
    const base = `http://127.0.0.1:${httpPort}/index.html`;
    const r1 = await runSession(base, 'PHASE1', phase1Actions, 'phase1.png');
    const r2 = await runSession(`${base}#boss`, 'PHASE2_BOSS', bossActions, 'phase2_boss.png');
    const r3 = await runSession(`${base}#level2`, 'LEVEL2_CANYON', phase1Actions, 'level2_canyon.png');
    const r4 = await runSession(`${base}#boss2`, 'LEVEL2_BOSS', bossActions, 'level2_boss.png');
    const r5 = await runSession(
      `${base}#level3`,
      'LEVEL3_AMAZON',
      amazonActions,
      'level3_amazon.png',
      async (call, evalJS) => {
        await evalJS(
          '(() => { const j = window.__IRON_BASTION__.jungleSceneryList; const wf = j.waterfallRig; wf.currPos.z = -90; wf.prevPos.z = -90; for (const s of j) { if (s.kind !== "waterfall" && s.currPos.z < wf.currPos.z) { s.currPos.y = 0; s.prevPos.y = 0; } } })()'
        );
        await sleep(700);
        await captureScreenshot(call, outDir, 'level3_waterfall.png');
      }
    );
    const r6 = await runSession(`${base}#boss3`, 'LEVEL3_BOA', bossActions, 'level3_boa.png');
    console.log(JSON.stringify({ r1, r2, r3, r4, r5, r6 }, null, 2));
    const ok =
      phaseOk(r1, 1, () => true) &&
      phaseOk(r2, 2, (s) => s.bossVisible) &&
      phaseOk(r3, 1, (s) => s.bossLabel.includes('GOLIATH')) &&
      phaseOk(r4, 2, (s) => s.bossLabel.includes('GOLIATH')) &&
      phaseOk(r5, 1, (s) => s.bossLabel.includes('MECHA-BOA')) &&
      phaseOk(r6, 2, (s) => s.bossLabel.includes('MECHA-BOA'));
    if (!ok) process.exitCode = 1;
  } finally {
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
