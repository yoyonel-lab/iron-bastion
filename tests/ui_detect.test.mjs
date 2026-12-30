import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  buildEngineEnv,
  buildSarifReport,
  classifyFinding,
  computeSha256Hex,
  createStaticServer,
  ENGINE_ASSETS,
  ENGINE_VERSION,
  ensureEngineBinary,
  ensureTelemetryDisabled,
  evaluateGate,
  formatGithubAnnotations,
  formatMarkdownSummary,
  formatTextSummary,
  normalizeTargetUri,
  parseCliArgs,
  resolveDefaultTargets,
  resolveEngineSpec,
  resolveUnusedIgnoreTargets,
  runEngineTarget,
  runUiDetect,
  terminateChild,
  verifyBinarySha256,
} from '../scripts/ui_detect.mjs';
import { spawn } from 'node:child_process';

function makeTempDir(prefix = 'ib-ui-detect-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content, mode = 0o644) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, { mode });
  return abs;
}

function createFakeSpawn({ stdout = '[]', stderr = '', exitCode = 0, hang = false, emitError = null } = {}) {
  return (_bin, _args, _opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      queueMicrotask(() => child.emit('close', null));
      return true;
    };
    if (emitError) {
      queueMicrotask(() => child.emit('error', emitError));
    } else if (!hang) {
      queueMicrotask(() => {
        if (stdout) child.stdout.emit('data', Buffer.from(stdout));
        if (stderr) child.stderr.emit('data', Buffer.from(stderr));
        child.emit('close', exitCode);
      });
    }
    return child;
  };
}

describe('parseCliArgs', () => {
  it('returns defaults and parses all flags and positional targets', () => {
    const def = parseCliArgs([]);
    assert.equal(def.mode, 'live');
    assert.equal(def.viewport, '1280x800');
    assert.equal(def.failOn, 'p0');
    assert.equal(def.format, 'text');
    assert.equal(def.unusedIgnores, true);
    assert.equal(def.advisory, true);
    assert.equal(def.timeoutMs, 45000);
    assert.ok(def.concurrency >= 1);

    const custom = parseCliArgs([
      '--mode',
      'static',
      '--viewport',
      '390x844',
      '--concurrency',
      '2',
      '--fail-on',
      'all',
      '--format',
      'sarif',
      '--sarif-out',
      'out.sarif',
      '--json-out',
      'out.json',
      '--summary-file',
      'sum.md',
      '--timeout-ms',
      '9000',
      '--target',
      'index.html',
      '--no-unused-ignores',
      '--no-advisory',
      '--',
      'bgm.html',
    ]);
    assert.equal(custom.mode, 'static');
    assert.equal(custom.viewport, '390x844');
    assert.equal(custom.concurrency, 2);
    assert.equal(custom.failOn, 'all');
    assert.equal(custom.format, 'sarif');
    assert.equal(custom.sarifOut, 'out.sarif');
    assert.equal(custom.jsonOut, 'out.json');
    assert.equal(custom.summaryFile, 'sum.md');
    assert.equal(custom.timeoutMs, 9000);
    assert.equal(custom.unusedIgnores, false);
    assert.equal(custom.advisory, false);
    assert.deepEqual(custom.targets, ['index.html', 'bgm.html']);
    assert.equal(parseCliArgs(['-h']).help, true);
  });

  it('rejects invalid CLI options', () => {
    assert.throws(() => parseCliArgs(['--mode', 'bogus']), /Invalid --mode/);
    assert.throws(() => parseCliArgs(['--fail-on', 'warn']), /Invalid --fail-on/);
    assert.throws(() => parseCliArgs(['--format', 'xml']), /Invalid --format/);
    assert.throws(() => parseCliArgs(['--viewport', 'wide']), /Invalid --viewport/);
    assert.throws(() => parseCliArgs(['--concurrency', '0']), /Invalid integer/);
    assert.throws(() => parseCliArgs(['--timeout-ms', '10ms']), /Invalid integer/);
    assert.throws(() => parseCliArgs(['--target']), /Missing value for --target/);
    assert.throws(() => parseCliArgs(['--mode']), /Missing value for --mode/);
    assert.throws(() => parseCliArgs(['--unknown']), /Unknown option/);
  });
});

describe('engine spec & SHA-256 verification', () => {
  it('resolves supported platforms including win32 alias and fails on unsupported', () => {
    assert.equal(resolveEngineSpec('linux', 'x64').sha256, ENGINE_ASSETS['linux-x64'].sha256);
    assert.equal(resolveEngineSpec('linux', 'arm64').exe, 'impeccable');
    assert.equal(resolveEngineSpec('darwin', 'arm64').asset, 'impeccable-darwin-arm64');
    assert.equal(resolveEngineSpec('darwin', 'x64').asset, 'impeccable-darwin-x64');
    assert.equal(resolveEngineSpec('win32', 'x64').exe, 'impeccable.exe');
    assert.throws(() => resolveEngineSpec('freebsd', 'riscv64'), /Unsupported platform\/arch/);
  });

  it('verifies valid binary on every run (no stamp bypass), rejects tampered binary and symlinks', () => {
    const dir = makeTempDir();
    try {
      const payload = Buffer.from('fake-impeccable-binary');
      const expected = computeSha256Hex(payload);
      const binPath = writeFile(dir, 'impeccable', payload, 0o644);
      const stampPath = `${binPath}.verified`;

      const first = verifyBinarySha256(binPath, expected, stampPath, { platform: 'linux' });
      assert.deepEqual(first, { verified: true, cached: false });
      assert.equal(fs.readFileSync(stampPath, 'utf8').trim(), `${expected} ${payload.byteLength}`);

      // Even with a valid matching stamp, tampering with same byte-length fails closed
      const sameLenTampered = Buffer.from('FAKE-impeccable-binary');
      assert.equal(sameLenTampered.byteLength, payload.byteLength);
      fs.writeFileSync(binPath, sameLenTampered);
      fs.writeFileSync(stampPath, `${expected} ${payload.byteLength}\n`);
      assert.throws(
        () => verifyBinarySha256(binPath, expected, stampPath, { platform: 'linux' }),
        /SHA-256 mismatch/
      );

      // Restore valid payload -> succeeds
      fs.writeFileSync(binPath, payload);
      const rehashed = verifyBinarySha256(binPath, expected, stampPath, { platform: 'linux' });
      assert.deepEqual(rehashed, { verified: true, cached: false });

      // Symlink rejected fail-closed
      const linkPath = path.join(dir, 'impeccable-link');
      fs.symlinkSync(binPath, linkPath);
      assert.throws(() => verifyBinarySha256(linkPath, expected, null), /Refusing symlinked/);

      // Directory rejected
      assert.throws(() => verifyBinarySha256(dir, expected, null), /Expected regular file/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('downloads valid binary, rejects tampered download without writing, verifies IMPECCABLE_BIN', async () => {
    const dir = makeTempDir();
    try {
      const home = path.join(dir, 'home');
      const spec = resolveEngineSpec('linux', 'x64');
      const fakeBytes = Buffer.from('expected-engine-bytes');

      // Temporarily verify mismatch path against real pinned hash (no file written)
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: {},
            fetchImpl: async () => ({ ok: true, arrayBuffer: async () => fakeBytes }),
          }),
        /Downloaded binary SHA-256 mismatch/
      );
      const binPath = path.join(home, 'bin', ENGINE_VERSION, spec.exe);
      assert.equal(fs.existsSync(binPath), false);

      // HTTP failure
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: {},
            fetchImpl: async () => ({ ok: false, status: 503 }),
          }),
        /Failed to download/
      );

      // Oversized declared Content-Length fails fast and cancels stream before reading chunks
      let declaredCancelled = false;
      let declaredPulls = 0;
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: {},
            maxBytes: 10,
            fetchImpl: async () => ({
              ok: true,
              headers: new Headers({ 'content-length': '999999' }),
              body: new ReadableStream(
                {
                  pull(controller) {
                    declaredPulls += 1;
                    controller.enqueue(new Uint8Array(4));
                  },
                  cancel() {
                    declaredCancelled = true;
                  },
                },
                { highWaterMark: 0 }
              ),
            }),
          }),
        /exceeds max size/
      );
      assert.equal(declaredCancelled, true);
      assert.equal(declaredPulls, 0);

      // Missing Content-Length (chunked stream > maxBytes): cancels immediately without full buffering
      let chunkedCancelled = false;
      let chunkedPulls = 0;
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: {},
            maxBytes: 10,
            fetchImpl: async () => ({
              ok: true,
              headers: new Headers(),
              body: new ReadableStream(
                {
                  pull(controller) {
                    chunkedPulls += 1;
                    if (chunkedPulls > 10) controller.close();
                    else controller.enqueue(new Uint8Array([1, 2, 3, 4]));
                  },
                  cancel() {
                    chunkedCancelled = true;
                  },
                },
                { highWaterMark: 0 }
              ),
            }),
          }),
        /exceeds max size/
      );
      assert.equal(chunkedCancelled, true);
      assert.equal(chunkedPulls, 3);

      // Dishonest Content-Length smaller than actual stream (> maxBytes): cancels immediately
      let liedCancelled = false;
      let liedPulls = 0;
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: {},
            maxBytes: 10,
            fetchImpl: async () => ({
              ok: true,
              headers: new Headers({ 'content-length': '4' }),
              body: new ReadableStream(
                {
                  pull(controller) {
                    liedPulls += 1;
                    if (liedPulls > 10) controller.close();
                    else controller.enqueue(new Uint8Array([9, 8, 7, 6]));
                  },
                  cancel() {
                    liedCancelled = true;
                  },
                },
                { highWaterMark: 0 }
              ),
            }),
          }),
        /exceeds max size/
      );
      assert.equal(liedCancelled, true);
      assert.equal(liedPulls, 3);

      // Oversized fallback arrayBuffer body (no ReadableStream body) rejected
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: {},
            maxBytes: 4,
            fetchImpl: async () => ({ ok: true, arrayBuffer: async () => fakeBytes }),
          }),
        /exceeds max size/
      );

      // Missing fetchImpl
      await assert.rejects(
        () => ensureEngineBinary({ homeDir: home, platform: 'linux', arch: 'x64', env: {}, fetchImpl: null }),
        /fetchImpl is required/
      );

      // IMPECCABLE_BIN missing or mismatched fails closed
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: { IMPECCABLE_BIN: path.join(dir, 'missing') },
          }),
        /does not exist/
      );
      const customBad = writeFile(dir, 'custom-bad', fakeBytes);
      await assert.rejects(
        () =>
          ensureEngineBinary({
            homeDir: home,
            platform: 'linux',
            arch: 'x64',
            env: { IMPECCABLE_BIN: customBad },
          }),
        /SHA-256 mismatch/
      );

      // Happy path with multi-chunk ReadableStream and injected expectedSha256 (ENGINE_ASSETS stays frozen)
      assert.equal(Object.isFrozen(ENGINE_ASSETS), true);
      assert.equal(Object.isFrozen(ENGINE_ASSETS['linux-x64']), true);
      const fakeSha = computeSha256Hex(fakeBytes);
      const half = Math.floor(fakeBytes.byteLength / 2);
      const downloaded = await ensureEngineBinary({
        homeDir: home,
        platform: 'linux',
        arch: 'x64',
        env: {},
        expectedSha256: fakeSha,
        fetchImpl: async () => ({
          ok: true,
          headers: new Headers({ 'content-length': String(fakeBytes.byteLength) }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(fakeBytes.subarray(0, half));
              controller.enqueue(fakeBytes.subarray(half));
              controller.close();
            },
          }),
        }),
      });
      assert.equal(downloaded, binPath);
      assert.equal(fs.existsSync(binPath), true);
      assert.equal(fs.existsSync(`${binPath}.verified`), true);

      // Cached hit path
      const cached = await ensureEngineBinary({
        homeDir: home,
        platform: 'linux',
        arch: 'x64',
        env: {},
        expectedSha256: fakeSha,
        fetchImpl: null,
      });
      assert.equal(cached, binPath);

      // Valid IMPECCABLE_BIN path
      const viaEnv = await ensureEngineBinary({
        homeDir: home,
        platform: 'linux',
        arch: 'x64',
        env: { IMPECCABLE_BIN: binPath },
        expectedSha256: fakeSha,
      });
      assert.equal(viaEnv, binPath);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('telemetry & env hardening', () => {
  it('forces telemetry off, preserves unrelated keys, rejects symlinks and malformed JSON', () => {
    const dir = makeTempDir();
    try {
      const cfgPath = ensureTelemetryDisabled(dir);
      const created = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      assert.deepEqual(created, { telemetry: false, telemetryAnswered: 1 });

      // Idempotent call
      ensureTelemetryDisabled(dir);
      assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), created);

      // Malformed JSON throws contextual error naming configPath
      fs.writeFileSync(cfgPath, '{bad json');
      assert.throws(() => ensureTelemetryDisabled(dir), /Invalid JSON in impeccable config/);

      // Symlink rejected fail-closed
      const target = writeFile(dir, 'other.json', '{}');
      fs.rmSync(cfgPath);
      fs.symlinkSync(target, cfgPath);
      assert.throws(() => ensureTelemetryDisabled(dir), /Refusing non-regular impeccable config/);
      fs.rmSync(cfgPath);

      // Preserves unrelated keys
      fs.writeFileSync(cfgPath, JSON.stringify({ theme: 'dark', telemetry: true }));
      ensureTelemetryDisabled(dir);
      assert.deepEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')), {
        theme: 'dark',
        telemetry: false,
        telemetryAnswered: 1,
      });

      const env = buildEngineEnv(dir, { PATH: '/bin' });
      assert.equal(env.IMPECCABLE_HOME, dir);
      assert.equal(env.IMPECCABLE_TELEMETRY, '0');
      assert.equal(env.DO_NOT_TRACK, '1');
      assert.equal(env.PATH, '/bin');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

function rawHttpGetStatus(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('createStaticServer', () => {
  it('serves repo and docs routes with no-store, handles .html fallback, blocks traversal and symlinks', async () => {
    const dir = makeTempDir();
    const outside = makeTempDir('ib-ui-outside-');
    let server = null;
    try {
      writeFile(dir, 'index.html', '<h1>App</h1>');
      writeFile(dir, 'styles/main.css', 'body { color: white; }');
      writeFile(dir, 'docs/.vitepress/dist/index.html', '<h1>Docs</h1>');
      writeFile(dir, 'docs/.vitepress/dist/reference/page.html', '<h1>Ref</h1>');
      const secret = writeFile(outside, 'secret.txt', 'NOPE');
      fs.symlinkSync(secret, path.join(dir, 'leak.txt'));

      server = await createStaticServer(dir);

      const r1 = await fetch(`${server.baseUrl}/`);
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('cache-control'), 'no-store');
      assert.match(await r1.text(), /<h1>App<\/h1>/);

      const head = await fetch(`${server.baseUrl}/styles/main.css`, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.match(head.headers.get('content-type') || '', /text\/css/);
      assert.equal(await head.text(), '');

      const post = await fetch(`${server.baseUrl}/index.html`, { method: 'POST' });
      assert.equal(post.status, 405);
      assert.equal(post.headers.get('allow'), 'GET, HEAD');

      const docs = await fetch(`${server.baseUrl}/iron-bastion/docs/reference/page`);
      assert.equal(docs.status, 200);
      assert.match(await docs.text(), /<h1>Ref<\/h1>/);

      const docsRoot = await fetch(`${server.baseUrl}/iron-bastion/docs/`);
      assert.equal(docsRoot.status, 200);
      assert.match(await docsRoot.text(), /<h1>Docs<\/h1>/);

      const traversal = await rawHttpGetStatus(server.port, '/%2e%2e/secret.txt');
      assert.equal(traversal, 403);

      const rawDots = await rawHttpGetStatus(server.port, '/../secret.txt');
      assert.equal(rawDots, 403);

      const backslashDots = await rawHttpGetStatus(server.port, '/..%5csecret.txt');
      assert.equal(backslashDots, 403);

      const nullByte = await rawHttpGetStatus(server.port, '/index.html%00.txt');
      assert.equal(nullByte, 400);

      const symlink = await fetch(`${server.baseUrl}/leak.txt`);
      assert.equal(symlink.status, 403);

      const badUrl = await fetch(`${server.baseUrl}/%E0%A4%A`);
      assert.equal(badUrl.status, 400);

      const missing = await fetch(`${server.baseUrl}/nope.html`);
      assert.equal(missing.status, 404);
    } finally {
      if (server) await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('URI normalization, classification, gate & formatters', () => {
  it('normalizes local, docs, file-scheme, and absolute URIs without leaking machine paths', () => {
    const root = makeTempDir();
    try {
      writeFile(root, 'docs/reference/benchmarks-mobiles.md', '# Bench');
      const base = 'http://127.0.0.1:12345';
      assert.equal(normalizeTargetUri(`${base}/index.html?foo=1`, { baseUrl: base, rootDir: root }), 'index.html');
      assert.equal(
        normalizeTargetUri(`${base}/iron-bastion/docs/reference/benchmarks-mobiles.html`, {
          baseUrl: base,
          rootDir: root,
        }),
        'docs/reference/benchmarks-mobiles.md'
      );
      assert.equal(
        normalizeTargetUri(`${base}/iron-bastion/docs/labo/other.html`, { baseUrl: base, rootDir: root }),
        'docs/.vitepress/dist/labo/other.html'
      );
      assert.equal(
        normalizeTargetUri(pathToFileURL(path.join(root, 'bgm.html')).href, { rootDir: root }),
        'bgm.html'
      );
      assert.equal(
        normalizeTargetUri(path.join(root, 'presentation.html'), { rootDir: root }),
        'presentation.html'
      );
      assert.equal(normalizeTargetUri('styles/main.css', { rootDir: root }), 'styles/main.css');
      assert.equal(
        normalizeTargetUri(pathToFileURL('/tmp/outside-fixture.html').href, { rootDir: root }),
        'external/outside-fixture.html'
      );
      assert.equal(normalizeTargetUri('/tmp/other-dir/bad.html', { rootDir: root }), 'external/bad.html');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('classifies findings, evaluates gates, builds SARIF 2.1.0, GitHub annotations & summaries', () => {
    const findings = [
      {
        antipattern: 'low-contrast',
        name: 'Low contrast',
        description: 'Contrast 2.1:1, need 4.5:1',
        severity: 'warning',
        file: 'index.html',
        line: 12,
        snippet: '2.1:1 (need 4.5:1)\nline2 %100',
        selector: '#hero',
      },
      {
        antipattern: 'side-tab',
        name: 'Side tab',
        description: 'Border accent',
        severity: 'warning',
        file: 'presentation.html',
        line: 0,
      },
      {
        antipattern: 'em-dash',
        name: 'Em dash',
        description: 'Advisory note',
        severity: 'advisory',
        advisory: true,
        file: 'docs/a.md',
        line: 4,
      },
    ];
    assert.equal(classifyFinding(findings[0]), 'blocking');
    assert.equal(classifyFinding(findings[1]), 'warning');
    assert.equal(classifyFinding(findings[2]), 'advisory');
    assert.equal(classifyFinding({ severity: 'error', antipattern: 'custom' }), 'blocking');

    assert.equal(evaluateGate(findings, 'p0').exitCode, 2);
    assert.equal(evaluateGate(findings, 'p0').blocking.length, 1);
    assert.equal(evaluateGate(findings, 'all').exitCode, 2);
    assert.equal(evaluateGate(findings, 'all').blocking.length, 2);
    assert.equal(evaluateGate(findings, 'none').exitCode, 0);
    assert.equal(evaluateGate([], 'p0').exitCode, 0);

    const emptySarif = buildSarifReport([], { engineVersion: ENGINE_VERSION });
    assert.equal(emptySarif.version, '2.1.0');
    assert.deepEqual(emptySarif.runs[0].results, []);

    const sarif = buildSarifReport(
      [
        {
          antipattern: 'custom-mixed',
          name: 'Mixed',
          severity: 'advisory',
          advisory: true,
          file: 'index.html',
          line: 1,
        },
        {
          antipattern: 'custom-mixed',
          name: 'Mixed',
          severity: 'error',
          file: 'index.html',
          line: 2,
        },
        ...findings,
        findings[0],
      ],
      { engineVersion: ENGINE_VERSION }
    );
    assert.equal(sarif.runs[0].tool.driver.rules.length, 4);
    assert.equal(
      sarif.runs[0].tool.driver.rules.find((r) => r.id === 'custom-mixed').defaultConfiguration.level,
      'error'
    );
    assert.equal(sarif.runs[0].results.length, 6);
    assert.equal(sarif.runs[0].results[2].level, 'error');
    assert.equal(sarif.runs[0].results[3].level, 'warning');
    assert.equal(sarif.runs[0].results[3].locations[0].physicalLocation.region.startLine, 1);
    assert.equal(sarif.runs[0].results[4].level, 'note');

    const ann = formatGithubAnnotations(findings);
    assert.match(ann, /^::error file=index\.html,line=12,title=low-contrast::2\.1:1 \(need 4\.5:1\)/);
    assert.match(ann, /%0Aline2 %25100 \[#hero\]/);
    assert.match(ann, /::warning file=presentation\.html,line=1,title=side-tab::Border accent/);
    assert.doesNotMatch(ann, /em-dash/);

    const md = formatMarkdownSummary({
      counts: { total: 3, blocking: 1, warning: 1, advisory: 1 },
      failOn: 'p0',
      exitCode: 2,
      engineVersion: ENGINE_VERSION,
      findings,
    });
    assert.match(md, /FAIL/);
    assert.match(md, /\| blocking \| `low-contrast` \|/);
    assert.match(
      formatMarkdownSummary({
        counts: { total: 0, blocking: 0, warning: 0, advisory: 0 },
        failOn: 'p0',
        exitCode: 0,
        engineVersion: ENGINE_VERSION,
        findings: [],
      }),
      /No UI anti-patterns detected/
    );
    assert.match(
      formatTextSummary({
        counts: { total: 0, blocking: 0, warning: 0, advisory: 0 },
        failOn: 'p0',
        exitCode: 0,
        findings: [],
      }),
      /total=0/
    );
    assert.match(
      formatTextSummary({
        counts: { total: 1, blocking: 1, warning: 0, advisory: 0 },
        failOn: 'p0',
        exitCode: 2,
        findings: [findings[0]],
      }),
      /\[blocking\] low-contrast/
    );
  });

  it('resolves default live and unused-ignore targets dynamically', () => {
    const root = makeTempDir();
    try {
      writeFile(root, 'index.html', '<html></html>');
      writeFile(root, 'styles/main.css', '');
      assert.deepEqual(resolveDefaultTargets(root), ['index.html']);
      assert.deepEqual(resolveUnusedIgnoreTargets(root), ['index.html', 'styles']);
      writeFile(root, 'docs/.vitepress/dist/index.html', '<html></html>');
      assert.equal(resolveDefaultTargets(root).length, 4);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('runEngineTarget & runUiDetect', () => {
  it('handles exit 0, exit 2, operational crash, timeout, and spawn error', async () => {
    const ok = await runEngineTarget({
      binPath: 'fake',
      args: ['detect'],
      cwd: '.',
      env: {},
      spawnImpl: createFakeSpawn({ stdout: '[]', exitCode: 0 }),
    });
    assert.equal(ok.code, 0);

    const found = await runEngineTarget({
      binPath: 'fake',
      args: ['detect'],
      cwd: '.',
      env: {},
      spawnImpl: createFakeSpawn({ stdout: '[{}]', exitCode: 2 }),
    });
    assert.equal(found.code, 2);

    await assert.rejects(
      () =>
        runEngineTarget({
          binPath: 'fake',
          args: ['detect'],
          cwd: '.',
          env: {},
          spawnImpl: createFakeSpawn({ stderr: 'boom', exitCode: 1 }),
        }),
      /impeccable failed \(exit 1\): boom/
    );
    await assert.rejects(
      () =>
        runEngineTarget({
          binPath: 'fake',
          args: ['detect'],
          cwd: '.',
          env: {},
          timeoutMs: 20,
          spawnImpl: createFakeSpawn({ hang: true }),
        }),
      /timed out/
    );
    await assert.rejects(
      () =>
        runEngineTarget({
          binPath: 'fake',
          args: ['detect'],
          cwd: '.',
          env: {},
          spawnImpl: createFakeSpawn({ emitError: new Error('ENOENT') }),
        }),
      /ENOENT/
    );
  });

  it('runs clean baseline, P0 contrast failure, unused-ignore failure, writes outputs, and handles invalid JSON', async () => {
    const root = makeTempDir();
    const home = makeTempDir('ib-ui-home-');
    try {
      writeFile(root, 'index.html', '<html></html>');
      writeFile(root, 'presentation.html', '<html></html>');
      const sarifOut = path.join(root, 'out', 'ui.sarif');
      const jsonOut = path.join(root, 'out', 'ui.json');
      const summaryFile = path.join(root, 'out', 'sum.md');
      writeFile(root, 'out/sum.md', '# Existing Header\n\n');

      const clean = await runUiDetect({
        argv: ['--sarif-out', sarifOut, '--json-out', jsonOut, '--summary-file', summaryFile],
        rootDir: root,
        homeDir: home,
        ensureBinaryImpl: async () => '/fake/impeccable',
        runnerImpl: async () => ({ code: 0, stdout: '[]', stderr: '' }),
      });
      assert.equal(clean.exitCode, 0);
      assert.equal(clean.counts.total, 0);
      assert.equal(JSON.parse(fs.readFileSync(sarifOut, 'utf8')).version, '2.1.0');
      assert.equal(JSON.parse(fs.readFileSync(jsonOut, 'utf8')).exitCode, 0);
      const summaryText = fs.readFileSync(summaryFile, 'utf8');
      assert.match(summaryText, /# Existing Header/);
      assert.match(summaryText, /PASS/);

      // P0 low-contrast finding -> exit 2
      const p0 = await runUiDetect({
        argv: ['--target', 'index.html'],
        rootDir: root,
        homeDir: home,
        ensureBinaryImpl: async () => '/fake/impeccable',
        runnerImpl: async ({ args }) => {
          if (args.includes('--report-unused-ignores')) return { code: 0, stdout: '[]', stderr: '' };
          return {
            code: 2,
            stdout: JSON.stringify([
              {
                antipattern: 'low-contrast',
                name: 'Low contrast',
                severity: 'warning',
                file: args.at(-1),
                line: 5,
              },
            ]),
            stderr: '',
          };
        },
      });
      assert.equal(p0.exitCode, 2);
      assert.equal(p0.counts.blocking, 1);
      assert.equal(p0.findings[0].file, 'index.html');

      // Static pass retains ONLY unused-ignore in live mode
      const unused = await runUiDetect({
        argv: ['--target', 'index.html'],
        rootDir: root,
        homeDir: home,
        ensureBinaryImpl: async () => '/fake/impeccable',
        runnerImpl: async ({ args }) => {
          if (args.includes('--report-unused-ignores')) {
            return {
              code: 2,
              stdout: JSON.stringify([
                {
                  antipattern: 'side-tab',
                  name: 'Side tab',
                  severity: 'warning',
                  file: path.join(root, 'index.html'),
                  line: 2,
                },
                {
                  antipattern: 'unused-ignore',
                  name: 'Unused ignore',
                  severity: 'warning',
                  file: path.join(root, 'index.html'),
                  line: 3,
                },
              ]),
              stderr: '',
            };
          }
          return { code: 0, stdout: '[]', stderr: '' };
        },
      });
      assert.equal(unused.exitCode, 2);
      assert.equal(unused.findings.length, 1);
      assert.equal(unused.findings[0].antipattern, 'unused-ignore');

      // Static mode keeps all findings
      const statRun = await runUiDetect({
        argv: ['--mode', 'static'],
        rootDir: root,
        homeDir: home,
        ensureBinaryImpl: async () => '/fake/impeccable',
        runnerImpl: async () => ({
          code: 2,
          stdout: JSON.stringify([
            { antipattern: 'side-tab', name: 'Side tab', severity: 'warning', file: 'index.html', line: 1 },
          ]),
          stderr: '',
        }),
      });
      assert.equal(statRun.exitCode, 0);
      assert.equal(statRun.findings.length, 1);

      // Invalid JSON throws operational error
      await assert.rejects(
        () =>
          runUiDetect({
            argv: ['--no-unused-ignores', '--target', 'https://example.com'],
            rootDir: root,
            homeDir: home,
            ensureBinaryImpl: async () => '/fake/impeccable',
            runnerImpl: async () => ({ code: 0, stdout: '{bad json', stderr: '' }),
          }),
        /Invalid JSON/
      );

      // Non-array JSON throws
      await assert.rejects(
        () =>
          runUiDetect({
            argv: ['--no-unused-ignores', '--target', 'https://example.com'],
            rootDir: root,
            homeDir: home,
            ensureBinaryImpl: async () => '/fake/impeccable',
            runnerImpl: async () => ({ code: 0, stdout: '{}', stderr: '' }),
          }),
        /Expected JSON array/
      );

      // Sibling error terminates remaining activeChildren in finally
      let siblingKilled = false;
      const fakeSibling = new EventEmitter();
      fakeSibling.kill = () => {
        siblingKilled = true;
      };
      await assert.rejects(
        () =>
          runUiDetect({
            argv: ['--no-unused-ignores', '--concurrency', '2', 'https://a.test', 'https://b.test'],
            rootDir: root,
            homeDir: home,
            ensureBinaryImpl: async () => '/fake/impeccable',
            runnerImpl: async ({ args, activeChildren }) => {
              if (args.at(-1) === 'https://a.test') {
                activeChildren.add(fakeSibling);
                return { code: 0, stdout: '[]', stderr: '' };
              }
              throw new Error('boom-sibling');
            },
          }),
        /boom-sibling/
      );
      assert.equal(siblingKilled, true);

      // Zero/oversized viewport rejected & CI env concurrency honored
      assert.throws(() => parseCliArgs(['--viewport', '00x00']), /Invalid --viewport/);
      assert.throws(() => parseCliArgs(['--viewport', '99999x99999']), /Invalid --viewport/);
      assert.equal(parseCliArgs([], { CI: 'true' }).concurrency, 2);

      // Signal abort propagates exact POSIX exit code (130 for SIGINT, 143 for SIGTERM)
      await assert.rejects(
        () =>
          runEngineTarget({
            binPath: 'fake',
            args: ['detect'],
            cwd: '.',
            env: {},
            abortState: { aborted: true, signal: 'SIGINT', exitCode: 130 },
            spawnImpl: createFakeSpawn({ stdout: '[]', exitCode: 0 }),
          }),
        (err) => err instanceof Error && err.exitCode === 130 && /SIGINT/.test(err.message)
      );
      const midAbort = { aborted: false, signal: null, exitCode: null };
      await assert.rejects(
        () =>
          runEngineTarget({
            binPath: 'fake',
            args: ['detect'],
            cwd: '.',
            env: {},
            abortState: midAbort,
            spawnImpl: () => {
              const child = new EventEmitter();
              child.stdout = new EventEmitter();
              child.stderr = new EventEmitter();
              child.kill = () => {};
              queueMicrotask(() => {
                midAbort.aborted = true;
                midAbort.signal = 'SIGTERM';
                midAbort.exitCode = 143;
                child.emit('close', null);
              });
              return child;
            },
          }),
        (err) => err instanceof Error && err.exitCode === 143 && /SIGTERM/.test(err.message)
      );

      // Filenames starting with ".." inside repo stay repo-relative
      assert.equal(normalizeTargetUri(path.join(root, '..notes.html'), { rootDir: root }), '..notes.html');

      // Missing local HTML target fails fast with explicit error (no silent 404 green)
      await assert.rejects(
        () =>
          runUiDetect({
            argv: ['does-not-exist.html'],
            rootDir: root,
            homeDir: home,
            ensureBinaryImpl: async () => '/fake/impeccable',
            runnerImpl: async () => ({ code: 0, stdout: '[]', stderr: '' }),
          }),
        /Target not found: does-not-exist\.html/
      );

      // Double SIGINT triggers onForceExit(130)
      let forcedCode = null;
      await assert.rejects(
        () =>
          runUiDetect({
            argv: ['--no-unused-ignores', 'https://a.test'],
            rootDir: root,
            homeDir: home,
            ensureBinaryImpl: async () => '/fake/impeccable',
            onForceExit: (code) => {
              forcedCode = code;
            },
            runnerImpl: async ({ abortState }) => {
              process.emit('SIGINT');
              process.emit('SIGINT');
              if (abortState.aborted) {
                const err = new Error('aborted');
                err.exitCode = abortState.exitCode;
                throw err;
              }
              return { code: 0, stdout: '[]', stderr: '' };
            },
          }),
        (err) => err.exitCode === 130
      );
      assert.equal(forcedCode, 130);

      // Real detached process ignoring SIGTERM is terminated via real POSIX SIGKILL escalation
      if (process.platform !== 'win32') {
        const realChild = spawn(
          process.execPath,
          ['-e', 'process.on("SIGTERM", () => {}); process.stdout.write("READY"); setInterval(() => {}, 1000);'],
          { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }
        );
        await new Promise((resolve) => realChild.stdout.once('data', resolve));
        const closed = new Promise((resolve) => realChild.once('close', (code, sig) => resolve({ code, sig })));
        terminateChild(realChild, 60);
        const exitInfo = await closed;
        assert.equal(exitInfo.sig, 'SIGKILL');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
