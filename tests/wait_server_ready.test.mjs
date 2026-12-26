import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  attachEvalContext,
  createCdpClient,
  createContextTracker,
  getFreePort,
  navigateAndWaitLoad,
  openWebSocket,
  startStaticServer,
  startStaticServerReady,
  waitCdpEvent,
  waitForGame,
  waitForPageTarget,
  waitProcessExit,
  waitServerReady,
  waitUntil,
  withTimeout,
} from '../scripts/lib/cdp.mjs';
import { closeStaleTabsOnPort, fetchBrowserWsUrl, findAndroidTarget } from '../scripts/lib/adb_cdp.mjs';
import { connectObsWs, retryWithWakeup } from '../scripts/lib/obs_ws.mjs';
import { findWindowByClass } from '../scripts/lib/obs_env.mjs';
import { waitApacheDockerReady, waitIpv6DadSettled } from '../scripts/lib/docker_apache.mjs';
import { createCdpVideoRecorder } from '../scripts/lib/screencast.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeWsClientFrame(buf) {
  if (buf.length < 6) return null;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  if (buf.length < offset + len) return null;
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    out[i] = masked ? buf[offset + i] ^ mask[i & 3] : buf[offset + i];
  }
  return out.toString('utf8');
}

async function createMinimalWsServer(onConnection) {
  const srv = http.createServer();
  const sockets = new Set();
  srv.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    onConnection(socket, (obj) => {
      if (!socket.destroyed) socket.write(encodeWsTextFrame(JSON.stringify(obj)));
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  return {
    port,
    url: `ws://127.0.0.1:${port}/devtools/browser/test-guid`,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((r) => srv.close(r));
    },
  };
}

test('waitServerReady resolves on Node http.Server listening, already-listening, and rejects on error', async () => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const dup = http.createServer();
  try {
    const readyPromise = waitServerReady({ server: srv, label: 'unit-http', timeoutMs: 3000 });
    srv.listen(0, '127.0.0.1');
    await readyPromise;
    assert.equal(srv.listening, true);

    const { port } = srv.address();
    const res = await waitServerReady({
      server: srv,
      url: `http://127.0.0.1:${port}/`,
      expectStatus: (s) => s === 200,
      label: 'unit-http-already',
    });
    assert.equal(res.status, 200);

    await assert.rejects(
      () =>
        waitServerReady({
          server: srv,
          url: `http://127.0.0.1:${port}/`,
          expectStatus: 405,
          label: 'status-mismatch',
        }),
      /HTTP readiness check failed.*status=200/
    );

    const dupReady = waitServerReady({ server: dup, label: 'dup-bind', timeoutMs: 3000 });
    dup.listen(port, '127.0.0.1');
    await assert.rejects(() => dupReady, /Server error before ready/);
  } finally {
    await new Promise((r) => srv.close(r));
    try {
      dup.close();
    } catch {}
  }
});

test('waitServerReady handles direct stream, split ANSI chunks, /g regex, cached tail, and pre-exited proc', async () => {
  const stream = new PassThrough();
  const re = /Local:\s+http:\/\/127\.0\.0\.1:4321/g;
  const pending = waitServerReady({ stream, readyPattern: re, timeoutMs: 3000, label: 'ansi-split' });
  stream.write('  \x1b[32mLoc');
  stream.write('al:\x1b[0m   \x1b[36mhttp://127.0.0.1:\x1b[1m4321\x1b[22m/\x1b[39m\n');
  const out = await pending;
  assert.equal(out.matchedLine, 'Local:   http://127.0.0.1:4321');

  const port = await getFreePort();
  const proc = startStaticServer(port, REPO_ROOT);
  try {
    // First wait populates WeakMap tail; second call immediately matches cached stdout tail.
    await waitServerReady({ proc, readyPattern: /^READY\s+http:\/\//m, timeoutMs: 5000, label: 'cache-1' });
    const cached = await waitServerReady({
      proc,
      readyPattern: /^READY\s+http:\/\//gm,
      timeoutMs: 1000,
      label: 'cache-2',
    });
    assert.match(cached.matchedLine, /^READY\s+http:\/\//);
  } finally {
    proc.kill('SIGTERM');
    await waitProcessExit(proc, { timeoutMs: 2000 });
  }

  const dead = spawn(process.execPath, ['-e', 'process.exit(7);'], { stdio: ['ignore', 'pipe', 'pipe'] });
  await waitProcessExit(dead, { timeoutMs: 3000 });
  await assert.rejects(
    () => waitServerReady({ proc: dead, readyPattern: /READY/, timeoutMs: 3000, label: 'pre-dead' }),
    /Process exited before ready \(code=7/
  );
});

test('waitServerReady fails fast on child process crash with stderr diagnostics', async () => {
  const t0 = performance.now();
  const proc = spawn(process.execPath, ['-e', 'console.error("ENOENT boom"); process.exit(42);'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await assert.rejects(
    () =>
      waitServerReady({
        proc,
        includeStderr: true,
        readyPattern: /READY/,
        timeoutMs: 10000,
        label: 'crash-test',
      }),
    (err) => {
      assert.match(err.message, /Process exited before ready \(code=42/);
      assert.match(err.message, /ENOENT boom/);
      return true;
    }
  );
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 3000, `Expected fail-fast well below 10000ms watchdog, got ${elapsedMs.toFixed(1)}ms`);
});

test('waitServerReady rejects with watchdog error on silent process timeout', async () => {
  const proc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await assert.rejects(
      () =>
        waitServerReady({
          proc,
          readyPattern: /NEVER_EMITTED/,
          timeoutMs: 150,
          label: 'timeout-test',
        }),
      /readiness timeout \(150ms\)/
    );
  } finally {
    proc.kill('SIGKILL');
    await waitProcessExit(proc, { timeoutMs: 2000 });
  }
});

test('startStaticServerReady starts serve.sh via READY stdout and fails fast on occupied port', async () => {
  const port = await getFreePort();
  const proc = await startStaticServerReady(port, REPO_ROOT, {
    verifyUrl: `http://127.0.0.1:${port}/index.html`,
  });
  try {
    const ver = await fetch(`http://127.0.0.1:${port}/version.json`);
    assert.equal(ver.status, 200);

    const t0 = performance.now();
    await assert.rejects(
      () => startStaticServerReady(port, REPO_ROOT, { timeoutMs: 8000 }),
      /Process exited before ready/
    );
    const failMs = performance.now() - t0;
    assert.ok(
      failMs < 3000,
      `Expected busy-port fail-fast well below 8000ms watchdog, got ${failMs.toFixed(1)}ms`
    );
  } finally {
    proc.kill('SIGTERM');
    await waitProcessExit(proc, { timeoutMs: 2000 });
  }
});

test('waitProcessExit resolves immediately on SIGTERM and escalates to SIGKILL on stubborn process', async () => {
  const clean = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
  clean.kill('SIGTERM');
  await waitProcessExit(clean, { timeoutMs: 2000 });
  assert.ok(clean.exitCode !== null || clean.signalCode !== null);

  const stubborn = spawn(
    process.execPath,
    ['-e', 'process.on("SIGTERM", () => {}); console.log("ARMED"); setInterval(() => {}, 1000);'],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  );
  await waitServerReady({ proc: stubborn, readyPattern: /ARMED/, timeoutMs: 3000, label: 'stubborn' });
  stubborn.kill('SIGTERM');
  await waitProcessExit(stubborn, { timeoutMs: 150, forceSignal: 'SIGKILL' });
  assert.equal(stubborn.signalCode, 'SIGKILL');
});

test('waitServerReady rejects missing inputs and unpiped stdio immediately', async () => {
  await assert.rejects(
    () => waitServerReady({ label: 'empty' }),
    /requires at least one of server, readyPattern, or url/
  );
  const unpiped = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
  try {
    await assert.rejects(
      () => waitServerReady({ proc: unpiped, readyPattern: /READY/, label: 'unpiped' }),
      /requires a readable stream or piped proc stdio/
    );
  } finally {
    unpiped.kill('SIGKILL');
    await waitProcessExit(unpiped, { timeoutMs: 2000 });
  }
});

test('waitApacheDockerReady verifies foreground Apache log + HTTP 405 and fails fast on early exit', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(req.url === '/api/telemetry.php' ? 405 : 200);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const fakeApache = spawn(
    process.execPath,
    ['-e', 'console.error("[notice] Apache/2.4 resuming normal operations"); setInterval(() => {}, 1000);'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  try {
    const res = await waitApacheDockerReady({
      proc: fakeApache,
      containerName: 'unit-apache',
      baseUrl,
      timeoutMs: 5000,
    });
    assert.equal(res.status, 405);

    const crashApache = spawn(
      process.execPath,
      ['-e', 'console.error("AH00526 syntax error"); process.exit(1);'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    await assert.rejects(
      () => waitApacheDockerReady({ proc: crashApache, containerName: 'unit-crash', baseUrl, timeoutMs: 5000 }),
      /Process exited before ready \(code=1/
    );
  } finally {
    fakeApache.kill('SIGKILL');
    await waitProcessExit(fakeApache, { timeoutMs: 2000 });
    await new Promise((r) => srv.close(r));
  }
});

test('retryWithWakeup wakes immediately on event, queues mid-flight wakeups, and cleans late results', async () => {
  let calls = 0;
  let wakeFn = null;
  const val = await retryWithWakeup({
    timeoutMs: 5000,
    fallbackMs: 5000,
    subscribeWakeup: (w) => {
      wakeFn = w;
      return () => {};
    },
    attempt: async () => {
      calls++;
      if (calls === 1) {
        queueMicrotask(() => wakeFn?.());
        throw new Error('not ready yet');
      }
      return 'ok-on-wakeup';
    },
  });
  assert.equal(val, 'ok-on-wakeup');
  assert.equal(calls, 2);

  let cleaned = false;
  let resolveSlow;
  await assert.rejects(
    () =>
      retryWithWakeup({
        timeoutMs: 30,
        fallbackMs: 5000,
        attempt: () =>
          new Promise((r) => {
            resolveSlow = r;
          }),
        onLateResult: (res) => {
          if (res === 'late-socket') cleaned = true;
        },
      }),
    /Readiness timeout/
  );
  resolveSlow('late-socket');
  await new Promise((r) => setImmediate(r));
  assert.equal(cleaned, true);
});

test('waitApacheDockerReady detached branch streams docker logs -f and fails fast on early exit', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(req.url === '/api/telemetry.php' ? 405 : 200);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-shim-docker-'));
  fs.writeFileSync(
    path.join(binDir, 'docker'),
    `#!/usr/bin/env bash
if [[ "\${3:-}" == "ok-ct" ]]; then
  echo "[notice] Apache/2.4 resuming normal operations" >&2
  trap 'exit 0' TERM INT
  while true; do read -r _ || break; done
else
  echo "container crashed" >&2
  exit 1
fi
`,
    { mode: 0o755 }
  );
  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath}`;
  try {
    const ok = await waitApacheDockerReady({ containerName: 'ok-ct', baseUrl, timeoutMs: 5000 });
    assert.equal(ok.status, 405);

    await assert.rejects(
      () => waitApacheDockerReady({ containerName: 'bad-ct', baseUrl, timeoutMs: 5000 }),
      /Process exited before ready \(code=1/
    );
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(binDir, { recursive: true, force: true });
    await new Promise((r) => srv.close(r));
  }
});

test('findWindowByClass handles pre-exited proc, xprop early exit, and event-driven X11 spy discovery', async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-shim-x11-'));
  const stateFile = path.join(binDir, 'mapped');
  const writeShim = (name, body) => fs.writeFileSync(path.join(binDir, name), body, { mode: 0o755 });

  writeShim(
    'xdotool',
    `#!/usr/bin/env bash
if [[ -f "${stateFile}" ]]; then
  echo "0x01234567"
  exit 0
fi
exit 1
`
  );
  writeShim(
    'xwininfo',
    `#!/usr/bin/env bash
echo "  Width: 1280"
echo "  Height: 720"
`
  );
  writeShim(
    'xprop',
    `#!/usr/bin/env bash
if [[ "$*" == *"-spy"* ]]; then
  if [[ "\${XPROP_FAIL:-0}" == "1" ]]; then
    exit 2
  fi
  touch "${stateFile}"
  echo "_NET_CLIENT_LIST(WINDOW): window id # 0x01234567"
  trap 'exit 0' TERM INT
  while true; do read -r _ || break; done
else
  echo '_NET_WM_NAME(UTF8_STRING) = "Iron Bastion"'
  echo 'WM_CLASS(STRING) = "ironbastion", "TestClass"'
fi
`
  );

  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath}`;
  try {
    const dead = spawn(process.execPath, ['-e', 'process.exit(9);'], { stdio: 'ignore' });
    await waitProcessExit(dead, { timeoutMs: 3000 });
    await assert.rejects(
      () => findWindowByClass('TestClass', 3000, { proc: dead }),
      /Process exited \(code=9\) before X11 window 'TestClass' appeared/
    );

    process.env.XPROP_FAIL = '1';
    await assert.rejects(() => findWindowByClass('TestClass', 3000), /xprop spy exited prematurely \(code=2\)/);
    delete process.env.XPROP_FAIL;

    const win = await findWindowByClass('TestClass', 3000);
    assert.equal(win.wid, 0x01234567);
    assert.equal(win.title, 'Iron Bastion');
    assert.equal(win.width, 1280);
    assert.equal(win.height, 720);
  } finally {
    delete process.env.XPROP_FAIL;
    process.env.PATH = prevPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('findWindowByClass drains stdout before close when xprop -spy exits immediately (no exit/stdout race)', async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-shim-x11-race-'));
  const stateFile = path.join(binDir, 'mapped');
  const writeShim = (name, body) => fs.writeFileSync(path.join(binDir, name), body, { mode: 0o755 });

  writeShim(
    'xdotool',
    `#!/usr/bin/env bash
if [[ -f "${stateFile}" ]]; then
  echo "0x01234567"
  exit 0
fi
exit 1
`
  );
  writeShim(
    'xwininfo',
    `#!/usr/bin/env bash
echo "  Width: 1280"
echo "  Height: 720"
`
  );
  writeShim(
    'xprop',
    `#!/usr/bin/env bash
if [[ "$*" == *"-spy"* ]]; then
  exec "${process.execPath}" -e 'const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(stateFile)},"1");process.stdout.write("_NET_CLIENT_LIST(WINDOW): window id # 0x01234567\\n");'
else
  echo '_NET_WM_NAME(UTF8_STRING) = "Iron Bastion"'
  echo 'WM_CLASS(STRING) = "ironbastion", "TestClass"'
fi
`
  );

  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath}`;
  try {
    for (let i = 0; i < 20; i++) {
      fs.rmSync(stateFile, { force: true });
      const win = await findWindowByClass('TestClass', 3000);
      assert.equal(win.wid, 0x01234567);
      assert.equal(win.title, 'Iron Bastion');
    }
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('waitForPageTarget discovers matching targetCreated / targetInfoChanged and fails fast on close or timeout', async () => {
  const createdSrv = await createMinimalWsServer((socket, send) => {
    socket.on('data', (chunk) => {
      const text = decodeWsClientFrame(chunk);
      if (!text?.includes('Target.setDiscoverTargets')) return;
      send({
        method: 'Target.targetCreated',
        params: {
          targetInfo: { targetId: 'other-1', type: 'service_worker', url: 'http://127.0.0.1/index.html' },
        },
      });
      send({
        method: 'Target.targetCreated',
        params: { targetInfo: { targetId: 'page-1', type: 'page', url: 'about:blank' } },
      });
      send({
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { targetId: 'page-1', type: 'page', url: 'http://127.0.0.1:9999/index.html' } },
      });
    });
  });
  try {
    const target = await waitForPageTarget(createdSrv.url, createdSrv.port, 'unit-cdp', 'index.html', 3000);
    assert.equal(target.id, 'page-1');
    assert.equal(target.webSocketDebuggerUrl, `ws://127.0.0.1:${createdSrv.port}/devtools/page/page-1`);
  } finally {
    await createdSrv.close();
  }

  const silentSrv = await createMinimalWsServer(() => {});
  try {
    await assert.rejects(
      () => waitForPageTarget(silentSrv.url, silentSrv.port, 'unit-timeout', 'never.html', 150),
      /CDP page target matching 'never\.html' not found/
    );
  } finally {
    await silentSrv.close();
  }

  const dropSrv = await createMinimalWsServer((socket) => {
    socket.end();
  });
  try {
    await assert.rejects(
      () => waitForPageTarget(dropSrv.url, dropSrv.port, 'unit-drop', 'index.html', 5000),
      /Browser CDP WebSocket (closed|error)/
    );
  } finally {
    await dropSrv.close();
  }
});

test('connectObsWs fails fast when OBS process exits before WebSocket opens', async () => {
  const freePort = await getFreePort();
  const proc = spawn(process.execPath, ['-e', 'process.exit(3);'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t0 = performance.now();
  await assert.rejects(
    () => connectObsWs({ port: freePort, password: '', timeoutMs: 10000, proc }),
    /OBS exited \(code=3\) before WebSocket became reachable/
  );
  const failMs = performance.now() - t0;
  assert.ok(failMs < 3000, `Expected OBS crash fail-fast well below 10000ms watchdog, got ${failMs.toFixed(1)}ms`);
});

test('play.sh FIFO readiness starts cleanly and fails fast on occupied port', async () => {
  const port = await getFreePort();
  const playProc = spawn('bash', [path.join(REPO_ROOT, 'scripts/play.sh'), '127.0.0.1', String(port)], {
    cwd: REPO_ROOT,
    env: { ...process.env, PLAY_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitServerReady({
      proc: playProc,
      readyPattern: new RegExp(`Ouverture de http://127\\.0\\.0\\.1:${port}/index\\.html`),
      url: `http://127.0.0.1:${port}/index.html`,
      expectStatus: 200,
      timeoutMs: 5000,
      label: 'play.sh',
    });

    const t0 = performance.now();
    const dupProc = spawn('bash', [path.join(REPO_ROOT, 'scripts/play.sh'), '127.0.0.1', String(port)], {
      cwd: REPO_ROOT,
      env: { ...process.env, PLAY_NO_OPEN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const dupCode = await waitProcessExit(dupProc, { timeoutMs: 5000 });
    const failMs = performance.now() - t0;
    assert.notEqual(dupCode, 0);
    assert.ok(
      failMs < 3000,
      `Expected play.sh busy-port fail-fast well below 5000ms watchdog, got ${failMs.toFixed(1)}ms`
    );

    const sigPort = await getFreePort();
    const sigProc = spawn('bash', [path.join(REPO_ROOT, 'scripts/play.sh'), '127.0.0.1', String(sigPort)], {
      cwd: REPO_ROOT,
      env: { ...process.env, PLAY_NO_OPEN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tSig = performance.now();
    sigProc.kill('SIGTERM');
    await waitProcessExit(sigProc, { timeoutMs: 4000, forceSignal: 'SIGKILL' });
    const sigMs = performance.now() - tSig;
    assert.notEqual(
      sigProc.signalCode,
      'SIGKILL',
      'play.sh must exit cleanly on early SIGTERM without FIFO deadlock'
    );
    assert.ok(sigMs < 2500, `Expected early SIGTERM teardown < 2500ms, got ${sigMs.toFixed(1)}ms`);
  } finally {
    playProc.kill('SIGTERM');
    await waitProcessExit(playProc, { timeoutMs: 3000 });
  }
});

test('withTimeout cancels deadline timer on fast settle and triggers fallback or rejects on timeout', async () => {
  const fast = await withTimeout(Promise.resolve(42), 5000);
  assert.equal(fast, 42);

  const never = new Promise(() => {});
  const fallback = await withTimeout(never, 20, () => 'timed-out');
  assert.equal(fallback, 'timed-out');

  await assert.rejects(() => withTimeout(never, 20), /Timeout after 20ms/);
});

test('waitCdpEvent and navigateAndWaitLoad match predicates, handle action errors, and fail fast on close', async () => {
  const srv = await createMinimalWsServer((socket, send) => {
    socket.on('data', (chunk) => {
      const text = decodeWsClientFrame(chunk);
      if (!text) return;
      const msg = JSON.parse(text);
      if (msg.method === 'Page.reload') {
        send({ method: 'Network.responseReceived', params: { response: { url: 'http://127.0.0.1/other' } } });
        send({
          method: 'Network.responseReceived',
          params: { response: { url: 'http://127.0.0.1/api/replays.php' } },
        });
        send({ method: 'Page.loadEventFired', params: { timestamp: 123.4 } });
      }
    });
  });
  const ws = new WebSocket(srv.url);
  try {
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const apiRespP = waitCdpEvent(ws, 'Network.responseReceived', {
      predicate: (p) => p?.response?.url?.includes('api/replays.php'),
      timeoutMs: 3000,
    });
    const loadParams = await navigateAndWaitLoad(
      { ws },
      () => ws.send(JSON.stringify({ id: 1, method: 'Page.reload' })),
      { timeoutMs: 3000 }
    );
    assert.equal(loadParams.timestamp, 123.4);
    const apiResp = await apiRespP;
    assert.match(apiResp.response.url, /api\/replays\.php/);

    await assert.rejects(
      () =>
        navigateAndWaitLoad(
          { ws },
          async () => {
            throw new Error('action-boom');
          },
          { timeoutMs: 50 }
        ),
      /action-boom/
    );
  } finally {
    ws.close();
    await srv.close();
  }
});

test('waitForPageTarget honors excludeIds and waitUntil/waitForGame recover cleanly across context destruction', async () => {
  const srv = await createMinimalWsServer((socket, send) => {
    socket.on('data', (chunk) => {
      const text = decodeWsClientFrame(chunk);
      if (text?.includes('Target.setDiscoverTargets')) {
        send({
          method: 'Target.targetCreated',
          params: { targetInfo: { targetId: 'old-tab', type: 'page', url: 'http://127.0.0.1/replay=1' } },
        });
        send({
          method: 'Target.targetCreated',
          params: { targetInfo: { targetId: 'new-tab', type: 'page', url: 'http://127.0.0.1/replay=1' } },
        });
      }
      if (text?.includes('emit-context')) {
        send({ method: 'Runtime.executionContextCreated', params: { context: { id: 2 } } });
      }
    });
  });
  let ws = null;
  try {
    const target = await waitForPageTarget(srv.url, srv.port, 'excl-test', 'replay=1', 3000, {
      excludeIds: new Set(['old-tab']),
    });
    assert.equal(target.id, 'new-tab');

    ws = new WebSocket(srv.url);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const tracker = createContextTracker(ws);
    let calls = 0;
    const evalJS = attachEvalContext(
      async (_expr, opts) => {
        assert.equal(opts?.awaitPromise, true);
        calls++;
        if (calls === 1) {
          ws.send(JSON.stringify({ id: 9, method: 'emit-context' }));
          return undefined; // Simulate context destroyed mid-navigation
        }
        return { ok: true, value: { ready: 'complete', gameLoaded: true, canvasW: 1280, canvasH: 720 } };
      },
      { ws, ...tracker }
    );
    const boot = await waitForGame(evalJS, 3000);
    assert.equal(calls, 2);
    assert.equal(boot.gameLoaded, true);

    assert.equal(await waitUntil(async () => true, 'true', { timeoutMs: 500 }), true);
    await assert.rejects(
      () =>
        waitUntil(async () => ({ ok: false, timedOut: true }), 'false', { timeoutMs: 200, label: 'unit-cond' }),
      /Timeout \(200ms\) waiting for unit-cond/
    );
  } finally {
    ws?.close();
    await srv.close();
  }
});

test('adb_cdp fetchBrowserWsUrl, findAndroidTarget, and closeStaleTabsOnPort use CDP browser WS without sleep', async () => {
  const closedIds = [];
  const srv = http.createServer((req, res) => {
    const port = srv.address().port;
    if (req.url === '/json/version') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://localhost:9999/devtools/browser/fake` }));
      return;
    }
    if (req.url === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify([
          { id: 'stale-1', type: 'page', url: `http://127.0.0.1:${port}/index.html?replay=1` },
          { id: 'keep-1', type: 'page', url: 'https://example.com/' },
        ])
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const sockets = new Set();
  srv.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk) => {
      const text = decodeWsClientFrame(chunk);
      if (!text) return;
      const msg = JSON.parse(text);
      if (msg.method === 'Target.closeTarget') {
        closedIds.push(msg.params.targetId);
        socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result: { success: true } })));
      } else if (msg.method === 'Target.setDiscoverTargets') {
        socket.write(
          encodeWsTextFrame(
            JSON.stringify({
              method: 'Target.targetCreated',
              params: {
                targetInfo: {
                  targetId: 'adb-tab-1',
                  type: 'page',
                  url: 'http://127.0.0.1:8888/index.html?replay=1',
                },
              },
            })
          )
        );
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const wsUrl = await fetchBrowserWsUrl(port, 2000);
    assert.equal(wsUrl, `ws://127.0.0.1:${port}/devtools/browser/fake`);

    const closed = await closeStaleTabsOnPort(port, ['replay=']);
    assert.equal(closed, 1);
    assert.deepEqual(closedIds, ['stale-1']);

    const target = await findAndroidTarget(port, 8888, { timeoutMs: 3000 });
    assert.equal(target?.id, 'adb-tab-1');
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => srv.close(r));
  }
});

test('screencast captureStill({ holdMs }) encodes synthetic hold duration with zero wall-clock sleep', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-cast-unit-'));
  const binDir = path.join(outDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const outPath = path.join(outDir, 'hold.mp4');
  const manifestCopy = path.join(outDir, 'captured-manifest.txt');
  fs.writeFileSync(
    path.join(binDir, 'ffmpeg'),
    `#!/usr/bin/env bash
set -euo pipefail
prev=""
manifest=""
out=""
for arg in "$@"; do
  if [[ "$prev" == "-i" ]]; then manifest="$arg"; fi
  prev="$arg"
  out="$arg"
done
cp "$manifest" "${manifestCopy}"
printf 'fake-mp4-bytes' > "$out"
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(binDir, 'ffprobe'),
    `#!/usr/bin/env bash
printf '{"streams":[{"codec_name":"h264","width":64,"height":64,"avg_frame_rate":"30/1","nb_frames":"45"}],"format":{"duration":"1.50"}}'
`,
    { mode: 0o755 }
  );
  // Valid 1x1 solid JPEG frame
  const tinyJpegB64 =
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath}`;
  try {
    const rec = createCdpVideoRecorder({ outPath, width: 64, height: 64 });
    const fakeCall = async (method) => (method === 'Page.captureScreenshot' ? { data: tinyJpegB64 } : {});
    const t0 = performance.now();
    await rec.captureStill(fakeCall, { holdMs: 800 });
    await rec.captureStill(fakeCall, { holdMs: 700 });
    const captureMs = performance.now() - t0;
    assert.ok(
      captureMs < 500,
      `captureStill({ holdMs }) must not sleep wall-clock (took ${captureMs.toFixed(1)}ms)`
    );
    const meta = await rec.finish();
    assert.equal(meta.ok, true);
    assert.equal(meta.durationSec, 1.5);
    const manifest = fs.readFileSync(manifestCopy, 'utf8');
    assert.match(manifest, /duration 0\.8000/);
    assert.match(manifest, /duration 0\.7000/);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('waitIpv6DadSettled resolves immediately when no tentative IPv6 address exists and wakes on ip monitor', async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-ip-dad-'));
  const flagFile = path.join(binDir, 'tentative.flag');
  fs.writeFileSync(flagFile, '1');
  const ipShim = path.join(binDir, 'ip');
  fs.writeFileSync(
    ipShim,
    `#!/usr/bin/env bash
if [[ "$*" == *"addr show tentative"* ]]; then
  if [[ -f "${flagFile}" ]]; then
    echo "    inet6 fe80::1/64 scope link tentative"
  fi
  exit 0
fi
if [[ "$*" == *"monitor addr"* ]]; then
  rm -f "${flagFile}"
  echo "2: veth0 inet6 fe80::1/64 scope link"
  trap 'exit 0' TERM INT
  while true; do read -r _ || break; done
fi
`,
    { mode: 0o755 }
  );
  const prevPath = process.env.PATH;
  process.env.PATH = `${binDir}:${prevPath}`;
  try {
    const res1 = await waitIpv6DadSettled({ timeoutMs: 3000 });
    assert.equal(res1.settled, true);
    assert.ok(res1.waitedMs < 2000, `Expected fast ip-monitor settle, got ${res1.waitedMs}ms`);

    const res2 = await waitIpv6DadSettled({ timeoutMs: 3000 });
    assert.equal(res2.settled, true);
    assert.equal(res2.waitedMs, 0);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('createCdpClient fails fast on JS exceptionDetails and socket close, retrying only on context-destroyed errors', async () => {
  let evalCount = 0;
  const srv = await createMinimalWsServer((socket, send) => {
    socket.on('data', (chunk) => {
      const text = decodeWsClientFrame(chunk);
      if (!text) return;
      const msg = JSON.parse(text);
      if (msg.method === 'Runtime.evaluate') {
        evalCount++;
        if (msg.params?.expression?.includes('syntax_boom')) {
          send({ id: msg.id, result: { exceptionDetails: { text: 'Uncaught SyntaxError: syntax_boom' } } });
        } else if (evalCount === 2) {
          send({ id: msg.id, error: { code: -32000, message: 'Execution context was destroyed.' } });
          send({ method: 'Runtime.executionContextCreated', params: { context: { id: 3 } } });
        } else {
          send({ id: msg.id, result: { result: { value: { ok: true, value: true } } } });
        }
      } else if (msg.method === 'Page.hangThenClose') {
        socket.end();
      }
    });
  });
  const ws = await openWebSocket(srv.url, 3000);
  try {
    const client = createCdpClient(ws);
    const t0 = performance.now();
    await assert.rejects(
      () => waitUntil(client.evalJS, 'syntax_boom', { timeoutMs: 5000, label: 'syntax-fail-fast' }),
      /SyntaxError: syntax_boom/
    );
    assert.ok(performance.now() - t0 < 1500, 'JS exceptionDetails must fail fast without waiting for timeoutMs');

    const ok = await waitUntil(client.evalJS, 'window.ready', { timeoutMs: 3000, label: 'ctx-recover' });
    assert.equal(ok, true);
    assert.equal(evalCount, 3);

    await assert.rejects(
      () => client.call('Page.hangThenClose'),
      /WebSocket (closed|error) while request pending/
    );
  } finally {
    ws.close();
    await srv.close();
  }
});

test('closeStaleTabsOnPort falls back to HTTP /json/close only for unconfirmed WS target closures', async () => {
  const httpClosed = [];
  const srv = http.createServer((req, res) => {
    const port = srv.address().port;
    if (req.url === '/json/version') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` }));
      return;
    }
    if (req.url === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify([
          { id: 'ws-ok', type: 'page', url: `http://127.0.0.1:${port}/index.html?replay=1` },
          { id: 'ws-fail', type: 'page', url: `http://127.0.0.1:${port}/index.html?replay=2` },
        ])
      );
      return;
    }
    if (req.url?.startsWith('/json/close/')) {
      httpClosed.push(req.url.slice('/json/close/'.length));
      res.writeHead(200);
      res.end('Target is closing');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const sockets = new Set();
  srv.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk) => {
      const text = decodeWsClientFrame(chunk);
      if (!text) return;
      const msg = JSON.parse(text);
      if (msg.method === 'Target.closeTarget') {
        const ok = msg.params.targetId === 'ws-ok';
        socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result: { success: ok } })));
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const count = await closeStaleTabsOnPort(port, ['replay=']);
    assert.equal(count, 2);
    assert.deepEqual(httpClosed, ['ws-fail']);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => srv.close(r));
  }
});
