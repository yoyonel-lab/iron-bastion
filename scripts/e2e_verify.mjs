import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const outDir = process.env.OUT_DIR || '/tmp/iron-bastion-e2e';
fs.mkdirSync(outDir, { recursive: true });

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function findCdpTarget(cdpPort, label) {
  for (let i = 0; i < 35; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const target = pages.find((p) => p.url.includes('index.html'));
      if (target) return target;
    } catch (_) {}
  }
  throw new Error(`[${label}] Cible Chrome CDP introuvable`);
}

function createCdpClient(ws) {
  let id = 1;
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + JSON.stringify(msg.params.exceptionDetails));
    } else if (
      msg.method === 'Runtime.consoleAPICalled' &&
      (msg.params.type === 'error' || msg.params.type === 'warning')
    ) {
      const txt = JSON.stringify(msg.params.args);
      if (msg.params.type === 'error' || txt.includes('WebGL') || txt.includes('THREE')) {
        errors.push(`${msg.params.type.toUpperCase()}: ${txt}`);
      }
    }
  });

  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const reqId = id++;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === reqId) {
          ws.removeEventListener('message', handler);
          resolve(msg.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });

  const evalJS = async (expression) => {
    const res = await call('Runtime.evaluate', { expression, returnByValue: true });
    return res?.result?.value;
  };

  return { call, evalJS, errors };
}

async function runSession(url, label, actionsFn, shotName) {
  const cdpPort = await getFreePort();
  const chrome = spawn(
    'google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--window-size=1280,720',
      `--remote-debugging-port=${cdpPort}`,
      url,
    ],
    { stdio: 'ignore' }
  );

  try {
    const target = await findCdpTarget(cdpPort, label);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));

    const { call, evalJS, errors } = createCdpClient(ws);
    await call('Runtime.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    let pre = null;
    for (let i = 0; i < 75; i++) {
      pre = await evalJS(`(() => {
        const c = document.querySelector("canvas");
        return {
          ready: document.readyState,
          gameLoaded: typeof window.__IRON_BASTION__ !== "undefined",
          canvasW: c ? c.width : 0,
          canvasH: c ? c.height : 0,
          startVisible: document.getElementById("start-screen").classList.contains("active")
        };
      })()`);
      if (pre && pre.ready === 'complete' && pre.gameLoaded && pre.canvasW > 0) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    await evalJS('document.getElementById("btn-play").click()');
    await new Promise((r) => setTimeout(r, 1200));
    await actionsFn(evalJS);
    await new Promise((r) => setTimeout(r, 700));

    const shot = await call('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(outDir, shotName);
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));

    const stateSummary = await evalJS(`(() => ({
      hudVisible: document.getElementById("hud").classList.contains("visible"),
      startHidden: !document.getElementById("start-screen").classList.contains("active"),
      phase: window.__IRON_BASTION__.state.phase,
      bossLabel: document.getElementById("boss-label").textContent,
      shieldText: document.getElementById("shield-pct").textContent,
      scoreText: document.getElementById("score-val").textContent,
      weaponText: document.getElementById("weapon-tier").textContent,
      bossVisible: window.__IRON_BASTION__.boss.root.visible
    }))()`);

    ws.close();
    return { label, pre, stateSummary, errors, shotPath };
  } finally {
    try {
      chrome.kill();
    } catch (_) {}
  }
}

async function main() {
  const httpPort = await getFreePort();
  const srv = spawn('python3', ['-m', 'http.server', String(httpPort), '--bind', '127.0.0.1'], {
    stdio: 'ignore',
  });
  try {
    const r1 = await runSession(
      `http://127.0.0.1:${httpPort}/index.html`,
      'PHASE1',
      async (evalJS) => {
        await evalJS(`(() => {
          window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyJ", key: "j" }));
          window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " " }));
        })()`);
        await new Promise((r) => setTimeout(r, 1600));
        await evalJS('window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space", key: " " }))');
      },
      'phase1.png'
    );

    const r2 = await runSession(
      `http://127.0.0.1:${httpPort}/index.html#boss`,
      'PHASE2_BOSS',
      async (evalJS) => {
        await evalJS(`(() => {
          window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyJ", key: "j" }));
          window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA", key: "a" }));
        })()`);
        await new Promise((r) => setTimeout(r, 500));
        await evalJS('window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA", key: "a" }))');
      },
      'phase2_boss.png'
    );

    console.log(JSON.stringify({ r1, r2 }, null, 2));
    const ok =
      r1.errors.length === 0 &&
      r2.errors.length === 0 &&
      r1.pre?.gameLoaded &&
      r1.stateSummary?.hudVisible &&
      r1.stateSummary?.phase === 1 &&
      r2.pre?.gameLoaded &&
      r2.stateSummary?.hudVisible &&
      r2.stateSummary?.phase === 2 &&
      r2.stateSummary?.bossVisible;
    if (!ok) process.exitCode = 1;
  } finally {
    try {
      srv.kill();
    } catch (_) {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
