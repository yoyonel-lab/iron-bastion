import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD_SCRIPT = path.join(ROOT_DIR, 'scripts', 'oom_guard.sh');

const TMP_DIR = mkdtempSync(path.join(os.tmpdir(), 'ib-oom-guard-'));
after(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function createFakeSystemdBin(exitCode) {
  const dir = mkdtempSync(path.join(TMP_DIR, 'bin-'));
  const binPath = path.join(dir, 'systemd-run');
  writeFileSync(binPath, `#!/usr/bin/env bash\nexit ${exitCode}\n`, 'utf8');
  chmodSync(binPath, 0o755);
  return dir;
}

function buildCleanEnv(overrides = {}) {
  const env = { ...process.env };
  delete env.OOM_GUARD;
  delete env.OOM_GUARD_ACTIVE;
  delete env.OOM_FORCE_FALLBACK;
  delete env.OOM_MEMORY_MAX;
  delete env.OOM_NODE_MAX_OLD_SPACE_MB;
  delete env.NODE_OPTIONS;
  return { ...env, ...overrides };
}

function runGuard(args, envOverrides = {}) {
  return spawnSync(GUARD_SCRIPT, args, {
    cwd: ROOT_DIR,
    env: buildCleanEnv(overridesWithPath(envOverrides)),
    encoding: 'utf8',
    timeout: 10_000,
  });
}

function overridesWithPath(overrides) {
  if (!overrides.prependPath) return overrides;
  const { prependPath, ...rest } = overrides;
  return { ...rest, PATH: `${prependPath}:${process.env.PATH || ''}` };
}

function probeSystemdUserScope() {
  const res = spawnSync(
    'systemd-run',
    [
      '--user',
      '--scope',
      '-p',
      'MemoryMax=64M',
      '-p',
      'MemorySwapMax=0',
      '-p',
      'OOMPolicy=kill',
      '--quiet',
      '--',
      'true',
    ],
    { env: buildCleanEnv(), stdio: 'ignore', timeout: 5_000 }
  );
  return res.status === 0;
}

describe('scripts/oom_guard.sh', () => {
  it('passes through normal commands and propagates 0 and non-zero exit codes', () => {
    const ok = runGuard([process.execPath, '-e', 'process.stdout.write("oom-ok")']);
    assert.equal(ok.status, 0);
    assert.equal(ok.stdout, 'oom-ok');

    const fail = runGuard([process.execPath, '-e', 'process.exit(42)']);
    assert.equal(fail.status, 42);

    const noArgs = runGuard([]);
    assert.equal(noArgs.status, 2);
  });

  it('bypasses systemd-run and NODE_OPTIONS when OOM_GUARD=0', () => {
    const fakeBin = createFakeSystemdBin(99);
    const res = runGuard(
      [
        process.execPath,
        '-e',
        'process.stdout.write(JSON.stringify({ active: process.env.OOM_GUARD_ACTIVE ?? null, nodeOpts: process.env.NODE_OPTIONS ?? null }))',
      ],
      { OOM_GUARD: '0', prependPath: fakeBin }
    );
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), { active: null, nodeOpts: null });
  });

  it('prevents double-nesting when OOM_GUARD_ACTIVE=1', () => {
    const fakeBin = createFakeSystemdBin(99);
    const res = runGuard([process.execPath, '-e', 'process.stdout.write(String(process.env.OOM_GUARD_ACTIVE))'], {
      OOM_GUARD_ACTIVE: '1',
      prependPath: fakeBin,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '1');
  });

  it('injects NODE_OPTIONS fallback when systemd-run is unavailable or forced off', () => {
    const failingBin = createFakeSystemdBin(1);
    const defaultRes = runGuard(
      [
        process.execPath,
        '-e',
        'process.stdout.write(JSON.stringify({ active: process.env.OOM_GUARD_ACTIVE, nodeOpts: process.env.NODE_OPTIONS }))',
      ],
      { prependPath: failingBin }
    );
    assert.equal(defaultRes.status, 0, defaultRes.stderr);
    assert.deepEqual(JSON.parse(defaultRes.stdout), {
      active: '1',
      nodeOpts: '--max-old-space-size=1536',
    });

    const preserveRes = runGuard(
      [process.execPath, '-e', 'process.stdout.write(process.env.NODE_OPTIONS || "")'],
      {
        OOM_FORCE_FALLBACK: '1',
        OOM_NODE_MAX_OLD_SPACE_MB: '2048',
        NODE_OPTIONS: '--title=ib-guard',
        prependPath: createFakeSystemdBin(99),
      }
    );
    assert.equal(preserveRes.status, 0, preserveRes.stderr);
    assert.equal(preserveRes.stdout, '--title=ib-guard --max-old-space-size=2048');

    const explicitRes = runGuard(
      [process.execPath, '-e', 'process.stdout.write(process.env.NODE_OPTIONS || "")'],
      {
        OOM_FORCE_FALLBACK: '1',
        OOM_NODE_MAX_OLD_SPACE_MB: '2048',
        NODE_OPTIONS: '--max-old-space-size=512',
      }
    );
    assert.equal(explicitRes.status, 0, explicitRes.stderr);
    assert.equal(explicitRes.stdout, '--max-old-space-size=512');
  });

  it('isolates and kills a 128M allocation inside a 64M cgroup without harming parent', (t) => {
    if (!probeSystemdUserScope()) {
      t.skip('systemd-run --user --scope unavailable in this environment');
      return;
    }

    const t0 = performance.now();
    const res = runGuard([process.execPath, '-e', 'Buffer.alloc(128 * 1024 * 1024).fill(1)'], {
      OOM_MEMORY_MAX: '64M',
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(
      res.signal === 'SIGKILL' || (res.status !== null && res.status !== 0),
      `Expected OOM SIGKILL or non-zero exit, got status=${res.status} signal=${res.signal}`
    );
    assert.ok(elapsedMs < 2000, `Expected OOM termination in < 2000ms, got ${elapsedMs.toFixed(1)}ms`);
  });
});
