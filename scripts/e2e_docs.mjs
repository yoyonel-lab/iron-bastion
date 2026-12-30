import { spawn } from 'node:child_process';
import { getFreePort, openSession, waitServerReady, waitUntil } from './lib/cdp.mjs';

const DOCS_VIEWPORT = { width: 1440, height: 900, mobile: false, touch: false };

const DOC_CHECKS = [
  { path: 'explanation/moteur-audio-procedural', mermaidCards: 1, interactive: true },
  { path: 'explanation/architecture-perf-mobile', mermaidCards: 3 },
  { path: 'explanation/boucle-et-rendu-webgl2', mermaidCards: 2 },
  { path: 'explanation/cameras-et-cinematiques', mermaidCards: 2 },
  { path: 'adr/0002-camera-director-and-boss-cinematics', textMatch: 'ADR-0002' },
  { path: 'explanation/ambient-occlusion-pbr', mermaidCards: 1, images: 10, canvases: 9, lightbox: true },
  { path: 'explanation/static-shadows', mermaidCards: 3, images: 24 },
  { path: 'explanation/gpu-cache-texture-et-methodologie-bench', mermaidCards: 1, images: 3 },
  { path: 'explanation/hydrodynamique-eau-sillages-splashes', mermaidCards: 1, images: 10, canvases: 6 },
  { path: 'explanation/reflexions-eau-s3-optimisation', mermaidCards: 1, images: 8 },
  {
    path: 'explanation/reflexions-vaisseau-360',
    mermaidCards: 1,
    images: 8,
    textMatch: 'Cube 3D Englobant',
  },
  {
    path: 'explanation/comparaison-reflexions-eau-vs-vaisseau',
    mermaidCards: 1,
    images: 4,
    textMatch: 'Planar Reflection',
  },
  { path: 'adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps', textMatch: 'ADR-0015' },
  { path: 'explanation/memoire-et-pools', mermaidCards: 1 },
  { path: 'explanation/cartographie-spatiotemporelle', mermaidCards: 2 },
  { path: 'explanation/placement-sondes-gi-omega', mermaidCards: 2 },
  {
    path: 'explanation/gi-ambient-cube-calcul-et-stockage',
    mermaidCards: 1,
    images: 18,
    textMatch: 'Ambient Cube',
  },
  { path: 'adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh', textMatch: 'ADR-0001' },
  { path: 'explanation/machine-a-etats-fsm', images: 4 },
  { path: 'explanation/mort-transitions-et-combat', images: 6 },
  { path: 'explanation/pilote-humain-et-solveur', mermaidCards: 1 },
  { path: 'explanation/replays-100-humains', images: 11 },
  { path: 'explanation/demarrage-progressif-et-boot', images: 3 },
  { path: 'explanation/encodage-video-obs-et-youtube', mermaidCards: 1 },
  { path: 'how-to/capture-obs-et-upload-youtube', textMatch: 'OBS Studio' },
  { path: 'how-to/inspecter-replay-ibr2', images: 1, textMatch: 'Anatomie Binaire' },
  { path: 'labo/inspecteur-arwing-et-modeles', canvases: 1 },
  { path: 'labo/biomes-et-shaders', canvases: 1 },
  { path: 'labo/scene-acoustique-3d', canvases: 1 },
  { path: 'labo/cartographie-spatiotemporelle-3d', canvases: 1, st4dRuns: 3 },
  { path: 'labo/cinematiques-cameras-3d', canvases: 1 },
  { path: 'labo/pyrotechnie-3d', canvases: 1 },
  { path: 'labo/graphe-coherence-architecture', canvases: 1 },
  { path: 'adr/0021-topological-coherence-graph-ibcg', textMatch: 'ADR-0021' },
  { path: 'explanation/coherence-topologique-et-dette', mermaidCards: 1, textMatch: 'Sweet Spot' },
  { path: 'how-to/evaluer-coherence-pr', textMatch: 'coherence:snap:pre' },
  { path: 'reference/benchmarks-mobiles', textMatch: 'Benchmarks' },
  { path: 'reference/format-binaire-ibr2', mermaidCards: 2, textMatch: 'IBR2' },
  { path: 'reference/presets-et-telemetrie', minRefRows: 45 },
  { path: 'gdd/', mermaidCards: 1, images: 3, textMatch: 'Living Game Design Document' },
  { path: 'gdd/core-loop-et-game-feel', mermaidCards: 1, images: 4 },
  { path: 'gdd/campagne-et-level-design', mermaidCards: 2, images: 5 },
  { path: 'gdd/bestiaire-et-boss', mermaidCards: 1, images: 4 },
  { path: 'gdd/direction-artistique-et-audio', images: 4, textMatch: 'Direction Artistique' },
  { path: 'gdd/equilibrage-et-progression', mermaidCards: 1, images: 3 },
  { path: 'gdd/ux-ecrans-et-accessibilite', mermaidCards: 1, images: 4, textMatch: 'Accessibilité' },
];

function collectDocConsole(params, errors) {
  const text = params.args.map((a) => a.value ?? a.description ?? '').join(' ');
  if (params.type === 'error' || (params.type === 'warning' && text.includes('Vue warn'))) {
    errors.push(`${params.type.toUpperCase()}: ${text}`);
  }
}

const activeStops = new Set();
let shuttingDown = false;

async function stopAllActive() {
  shuttingDown = true;
  const tasks = [...activeStops].map((stop) => Promise.resolve().then(() => stop()));
  let timer;
  const grace = new Promise((r) => {
    // sleep-allow: bounded SIGINT/SIGTERM teardown grace cap
    timer = setTimeout(r, 500);
    timer.unref?.();
  });
  await Promise.race([Promise.allSettled(tasks), grace]);
  clearTimeout(timer);
}

async function startVitepressServer(args, basePrefix) {
  const port = await getFreePort();
  const srv = spawn('./node_modules/.bin/vitepress', [...args, '--host', '127.0.0.1', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DOCS_BASE: basePrefix, FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  const stop = () => {
    activeStops.delete(stop);
    srv.kill('SIGKILL');
  };
  activeStops.add(stop);
  const baseUrl = `http://127.0.0.1:${port}${basePrefix}`;
  try {
    await waitServerReady({
      proc: srv,
      includeStderr: true,
      readyPattern: /(?:Local:|Built site served at)\s+https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i,
      url: `${baseUrl}${DOC_CHECKS[0].path}`,
      timeoutMs: 30000,
      label: `vitepress ${args[0]}`,
    });
  } catch (err) {
    stop();
    throw err;
  }
  return { baseUrl, stop };
}

function buildExpectationExpr(spec) {
  const checks = [];
  if (spec.mermaidCards) {
    checks.push(`document.querySelectorAll('.mermaid-card .mermaid-viewport svg').length >= ${spec.mermaidCards}`);
  }
  if (spec.images) {
    checks.push(
      `[...document.querySelectorAll('.vp-doc img')].filter((i) => i.complete && i.naturalWidth > 0).length >= ${spec.images}`
    );
  }
  if (spec.canvases) {
    checks.push(
      `[...document.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0).length >= ${spec.canvases}`
    );
  }
  if (spec.st4dRuns) {
    checks.push(`(document.querySelector('.st4d-ctrl select')?.options?.length || 0) >= ${spec.st4dRuns}`);
  }
  if (spec.minRefRows) {
    checks.push(`document.querySelectorAll('.ref-specs-table tbody tr').length >= ${spec.minRefRows}`);
  }
  if (spec.textMatch) {
    checks.push(`document.body.innerText.includes(${JSON.stringify(spec.textMatch)})`);
  }
  if (checks.length > 0) return checks.join(' && ');
  return `document.body.innerText.includes('IRON BASTION')`;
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

async function verifyLightboxInteraction(evalJS) {
  await evalJS(`document.querySelector('.vp-doc img.doc-zoomable-img')?.click()`);
  await waitUntil(evalJS, `!!document.querySelector('.doc-lightbox.is-open')`, { label: 'lightbox open' });
  await evalJS(`document.querySelector('.doc-lb-zoom-in, .doc-lb-zoom')?.click()`);
  await waitUntil(evalJS, `!!document.querySelector('.doc-lightbox.is-zoomed')`, { label: 'lightbox zoom' });
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitUntil(evalJS, `!document.querySelector('.doc-lightbox.is-open')`, { label: 'lightbox close' });
}

function isViteOutdatedDepError(entry) {
  return (
    typeof entry === 'string' &&
    entry.includes('/.vitepress/cache/deps/') &&
    (entry.startsWith('HTTP 504:') || entry.includes('504 (Outdated Optimize Dep)'))
  );
}

async function checkRouteOnce(session, spec) {
  await waitUntil(session.evalJS, buildExpectationExpr(spec), {
    timeoutMs: spec.path.startsWith('labo/') ? 45000 : 20000,
    pollMs: 100,
    label: spec.path,
  });
  if (spec.interactive) await verifyMermaidInteraction(session.evalJS);
  if (spec.lightbox) await verifyLightboxInteraction(session.evalJS);
}

async function verifySuiteRoutes(session, baseUrl, skipFirstNavigate, mode) {
  for (let i = 0; i < DOC_CHECKS.length; i++) {
    const spec = DOC_CHECKS[i];
    if (!skipFirstNavigate || i > 0) await session.call('Page.navigate', { url: `${baseUrl}${spec.path}` });
    let needsDevReload;
    try {
      await checkRouteOnce(session, spec);
      needsDevReload = mode === 'dev' && session.errors.length > 0 && session.errors.every(isViteOutdatedDepError);
    } catch (err) {
      if (mode === 'dev' && session.errors.length > 0 && session.errors.every(isViteOutdatedDepError)) {
        needsDevReload = true;
      } else {
        throw err;
      }
    }
    if (needsDevReload) {
      session.errors.length = 0;
      await session.call('Page.reload', { ignoreCache: true });
      await checkRouteOnce(session, spec);
    }
    if (session.errors.length > 0) {
      throw new Error(`Console/Vue errors on ${spec.path}:\n${session.errors.join('\n')}`);
    }
  }
}

async function runSuiteInSession(mode, baseUrl) {
  if (shuttingDown) return { mode, routesChecked: 0, issues: 0 };
  let earlyStop = null;
  const session = await openSession(
    `${baseUrl}${DOC_CHECKS[0].path}`,
    `DOCS_E2E_${mode.toUpperCase()}`,
    DOCS_VIEWPORT,
    {
      urlMatch: 'http',
      onConsole: collectDocConsole,
      onSpawn: (killEarly) => {
        earlyStop = () => {
          activeStops.delete(earlyStop);
          return killEarly();
        };
        activeStops.add(earlyStop);
        if (shuttingDown) earlyStop();
      },
    }
  );
  if (earlyStop) activeStops.delete(earlyStop);
  const close = () => {
    activeStops.delete(close);
    return session.close();
  };
  activeStops.add(close);
  if (shuttingDown) {
    await close();
    return { mode, routesChecked: 0, issues: 0 };
  }
  try {
    await verifySuiteRoutes(session, baseUrl, true, mode);
    return { mode, routesChecked: DOC_CHECKS.length, issues: 0 };
  } finally {
    await close();
  }
}

async function main() {
  const handleSignal = (code) => () => {
    void stopAllActive().finally(() => process.exit(code));
  };
  const onSigInt = handleSignal(130);
  const onSigTerm = handleSignal(143);
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);
  try {
    const results = await Promise.allSettled([
      startVitepressServer(['dev', 'docs'], '/'),
      startVitepressServer(['preview', 'docs', '--base', '/iron-bastion/docs/'], '/iron-bastion/docs/'),
    ]);
    const started = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) {
      for (const srv of started) srv.stop();
      throw failed.reason;
    }
    const [devSrv, prevSrv] = started;
    const suites = await Promise.all([
      runSuiteInSession('dev', devSrv.baseUrl),
      runSuiteInSession('preview', prevSrv.baseUrl),
    ]);
    console.log(JSON.stringify({ ok: true, suites }));
  } finally {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    await stopAllActive();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
