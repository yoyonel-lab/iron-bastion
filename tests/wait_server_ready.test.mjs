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
  getFreePort,
  startStaticServer,
  startStaticServerReady,
  waitForPageTarget,
  waitProcessExit,
  waitServerReady,
} from '../scripts/lib/cdp.mjs';
import { connectObsWs, retryWithWakeup } from '../scripts/lib/obs_ws.mjs';
import { findWindowByClass } from '../scripts/lib/obs_env.mjs';
import { waitApacheDockerReady } from '../scripts/lib/docker_apache.mjs';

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
