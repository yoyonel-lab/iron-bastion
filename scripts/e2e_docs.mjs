import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { getFreePort, sleep, waitUntil } from './lib/cdp.mjs';

const DOC_CHECKS = [
  { path: 'explanation/moteur-audio-procedural', mermaidCards: 1, interactive: true },
  { path: 'explanation/architecture-perf-mobile', mermaidCards: 3 },
  { path: 'explanation/boucle-et-rendu-webgl2', mermaidCards: 2 },
  { path: 'explanation/memoire-et-pools', mermaidCards: 1 },
  { path: 'explanation/cartographie-spatiotemporelle', mermaidCards: 2 },
  { path: 'explanation/machine-a-etats-fsm', images: 4 },
  { path: 'explanation/mort-transitions-et-combat', images: 6 },
  { path: 'labo/inspecteur-arwing-et-modeles', canvases: 1 },
  { path: 'labo/biomes-et-shaders', canvases: 1 },
  { path: 'labo/scene-acoustique-3d', canvases: 1 },
  { path: 'labo/cartographie-spatiotemporelle-3d', canvases: 1, st4dRuns: 3 },
  { path: 'reference/benchmarks-mobiles', textMatch: 'Benchmarks' },
];

async function waitForHttpReady(url, getLogs, maxTries = 120) {
  for (let i = 0; i < maxTries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (_) {}
    await sleep(250);
  }
  const detail = getLogs ? `\nServer output:\n${getLogs()}` : '';
  throw new Error(`VitePress server unreachable at ${url}${detail}`);
}

async function openChromeDocSession(url) {
  const cdpPort = await getFreePort();
  const profileDir = `/tmp/chrome-e2e-docs-${cdpPort}`;
  const chrome = spawn(
    'google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--enable-unsafe-swiftshader',
      '--window-size=1440,900',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      url,
    ],
    { stdio: 'ignore' }
  );
  const target = await waitForPageTarget(cdpPort, chrome, profileDir);
  return connectDocCdp(target.webSocketDebuggerUrl, chrome, profileDir);
}

async function waitForPageTarget(cdpPort, chrome, profileDir) {
  for (let i = 0; i < 40; i++) {
    await sleep(200);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      const target = pages.find((p) => p.type === 'page' && p.url.startsWith('http'));
      if (target) return target;
    } catch (_) {}
  }
  chrome.kill('SIGKILL');
  fs.rmSync(profileDir, { recursive: true, force: true });
  throw new Error('Chrome CDP page target not found for docs E2E');
}

async function connectDocCdp(wsUrl, chrome, profileDir) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve));
  let id = 1;
  const issues = [];
  ws.addEventListener('message', (ev) => collectBrowserIssue(JSON.parse(ev.data), issues));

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

  await call('Runtime.enable');
  await call('Page.enable');
  const evalJS = async (expression) =>
    (await call('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;
  const close = async () => {
    ws.close();
    chrome.kill('SIGKILL');
    await sleep(250);
    fs.rmSync(profileDir, { recursive: true, force: true });
  };
  return { evalJS, issues, call, close };
}

function collectBrowserIssue(msg, issues) {
  if (msg.method === 'Runtime.exceptionThrown') {
    const desc = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text;
    issues.push(`EXCEPTION: ${desc}`);
    return;
  }
  if (msg.method !== 'Runtime.consoleAPICalled') return;
  const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
  if (msg.params.type === 'error' || (msg.params.type === 'warning' && text.includes('Vue warn'))) {
    issues.push(`${msg.params.type.toUpperCase()}: ${text}`);
  }
}

async function waitForRouteExpectation(evalJS, spec) {
  const expr = buildExpectationExpr(spec);
  for (let i = 0; i < 60; i++) {
    if (await evalJS(expr)) return;
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${spec.path} expectation`);
}

function buildExpectationExpr(spec) {
  if (spec.mermaidCards) {
    return `document.querySelectorAll('.mermaid-card .mermaid-viewport svg').length >= ${spec.mermaidCards}`;
  }
  if (spec.images) {
    return `[...document.querySelectorAll('.vp-doc img')].filter((i) => i.complete && i.naturalWidth > 0).length >= ${spec.images}`;
  }
  if (spec.canvases && spec.st4dRuns) {
    return `[...document.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0).length >= ${spec.canvases} && (document.querySelector('.st4d-ctrl select')?.options?.length || 0) >= ${spec.st4dRuns}`;
  }
  if (spec.canvases) {
    return `[...document.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0).length >= ${spec.canvases}`;
  }
  return `document.body.innerText.includes(${JSON.stringify(spec.textMatch || 'IRON BASTION')})`;
}

async function verifyMermaidInteraction(evalJS) {
  await evalJS(`document.querySelector('.mermaid-card .btn-fullscreen').click()`);
  await waitUntil(evalJS, `!!document.querySelector('.mermaid-card.is-fullscreen')`, {
    label: 'mermaid fullscreen',
  });
  await evalJS(`document.querySelector('.mermaid-card.is-fullscreen .btn-zoom-in').click()`);
  await waitUntil(
    evalJS,
    `document.querySelector('.mermaid-card.is-fullscreen .mermaid-zoom-pct')?.textContent === '130%'`,
    { label: 'mermaid zoom 130%' }
  );
  const state = await evalJS(`(() => ({
    open: !!document.querySelector('.mermaid-card.is-fullscreen'),
    pct: document.querySelector('.mermaid-card.is-fullscreen .mermaid-zoom-pct')?.textContent,
    tr: document.querySelector('.mermaid-card.is-fullscreen .mermaid-zoom-layer')?.getAttribute('transform') || ''
  }))()`);
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitUntil(evalJS, `!document.querySelector('.mermaid-card.is-fullscreen')`, { label: 'mermaid close' });
  const closed = await evalJS(`!document.querySelector('.mermaid-card.is-fullscreen')`);
  if (!state?.open || state.pct !== '130%' || !state.tr.includes('scale(1.3)') || !closed) {
    throw new Error(`Interactive Mermaid modal/zoom check failed: ${JSON.stringify({ state, closed })}`);
  }
}

async function runModeSuite(mode, args, basePrefix) {
  const port = await getFreePort();
  const fullArgs = [...args, '--host', '127.0.0.1', '--port', String(port)];
  const srv = spawn('./node_modules/.bin/vitepress', fullArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DOCS_BASE: basePrefix },
  });
  let srvLogs = '';
  srv.stdout.on('data', (d) => (srvLogs = (srvLogs + d.toString()).slice(-2000)));
  srv.stderr.on('data', (d) => (srvLogs = (srvLogs + d.toString()).slice(-2000)));
  const baseUrl = `http://127.0.0.1:${port}${basePrefix}`;
  try {
    await waitForHttpReady(`${baseUrl}${DOC_CHECKS[0].path}`, () => srvLogs);
    const session = await openChromeDocSession(`${baseUrl}${DOC_CHECKS[0].path}`);
    try {
      await verifySuiteRoutes(session, baseUrl);
    } finally {
      await session.close();
    }
    return { mode, routesChecked: DOC_CHECKS.length, issues: 0 };
  } finally {
    srv.kill('SIGKILL');
  }
}

async function verifySuiteRoutes(session, baseUrl) {
  for (let i = 0; i < DOC_CHECKS.length; i++) {
    const spec = DOC_CHECKS[i];
    if (i > 0) await session.call('Page.navigate', { url: `${baseUrl}${spec.path}` });
    await waitForRouteExpectation(session.evalJS, spec);
    if (spec.interactive) await verifyMermaidInteraction(session.evalJS);
    if (session.issues.length > 0) {
      throw new Error(`Console/Vue errors on ${spec.path}:\n${session.issues.join('\n')}`);
    }
  }
}

async function main() {
  const [devResult, prevResult] = await Promise.all([
    runModeSuite('dev', ['dev', 'docs'], '/'),
    runModeSuite('preview', ['preview', 'docs', '--base', '/iron-bastion/docs/'], '/iron-bastion/docs/'),
  ]);
  console.log(JSON.stringify({ ok: true, suites: [devResult, prevResult] }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
