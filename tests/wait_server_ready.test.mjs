import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { getFreePort, startStaticServerReady, waitProcessExit, waitServerReady } from '../scripts/lib/cdp.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('waitServerReady resolves on Node http.Server listening event and already-listening server', async () => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  try {
    const readyPromise = waitServerReady({ server: srv, label: 'unit-http', timeoutMs: 3000 });
    srv.listen(0, '127.0.0.1');
    await readyPromise;
    assert.equal(srv.listening, true);

    const { port } = srv.address();
    const res = await waitServerReady({
      server: srv,
      url: `http://127.0.0.1:${port}/`,
      expectStatus: 200,
      label: 'unit-http-already',
    });
    assert.equal(res.status, 200);
  } finally {
    await new Promise((r) => srv.close(r));
  }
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
  assert.ok(elapsedMs < 2000, `Expected fail-fast < 2000ms, got ${elapsedMs.toFixed(1)}ms`);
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
    assert.ok(failMs < 2000, `Expected busy-port fail-fast < 2000ms, got ${failMs.toFixed(1)}ms`);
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
  assert.ok(stubborn.killed || stubborn.signalCode === 'SIGKILL' || stubborn.exitCode !== null);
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
    assert.ok(failMs < 2000, `Expected play.sh busy-port fail-fast < 2000ms, got ${failMs.toFixed(1)}ms`);
  } finally {
    playProc.kill('SIGTERM');
    await waitProcessExit(playProc, { timeoutMs: 3000 });
  }
});
