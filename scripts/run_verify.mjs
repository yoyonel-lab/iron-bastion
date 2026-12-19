#!/usr/bin/env node
/**
 * Orchestrates `task verify` with active profile transparency, per-step wall-clock summary,
 * and bounded E2E parallelism (`E2E_JOBS`, default 2 on local Vulkan, 1 on CI / SwiftShader).
 * Zero external dependencies.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import { resolveDefaultGpu } from './lib/cdp.mjs';

const SEQUENTIAL_STEPS = ['check', 'qa', 'test:gameplay:feasibility', 'replay:check'];
const E2E_STEPS = ['test:e2e', 'test:e2e:touch', 'test:e2e:controls', 'test:e2e:ui', 'test:e2e:docs'];

function parsePositiveInt(raw, name) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid ${name}="${raw}": expected integer >= 1`);
  }
  return n;
}

function resolveProfile(env = process.env) {
  const isCi = env.CI === 'true' || env.CI === '1';
  const gpu = resolveDefaultGpu(env);
  const cpuCount = os.cpus().length || 4;
  const defaultConc = Math.min(4, Math.max(2, Math.floor(cpuCount / 2)));
  const testConcurrency = env.TEST_CONCURRENCY
    ? String(parsePositiveInt(env.TEST_CONCURRENCY, 'TEST_CONCURRENCY'))
    : isCi
      ? 'node-default'
      : String(defaultConc);
  const e2eJobs = env.E2E_JOBS ? parsePositiveInt(env.E2E_JOBS, 'E2E_JOBS') : isCi || gpu !== 'vulkan' ? 1 : 2;
  return { isCi, gpu, testConcurrency, e2eJobs };
}

function runTaskStep(taskName, childEnv, { capture = false } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn('task', [taskName], {
      env: childEnv,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    const chunks = [];
    if (capture) {
      child.stdout?.on('data', (d) => chunks.push(d));
      child.stderr?.on('data', (d) => chunks.push(d));
    }
    child.on('close', (code) => {
      const durationSec = (performance.now() - t0) / 1000;
      resolve({
        name: taskName,
        code: code ?? 1,
        durationSec,
        output: capture ? Buffer.concat(chunks).toString('utf8') : '',
      });
    });
  });
}

async function runPool(steps, concurrency, childEnv) {
  if (concurrency <= 1) {
    const results = [];
    for (const step of steps) {
      const res = await runTaskStep(step, childEnv, { capture: false });
      results.push(res);
      if (res.code !== 0) break;
    }
    return results;
  }

  const results = new Array(steps.length);
  let nextIdx = 0;
  let failed = false;

  const worker = async () => {
    while (nextIdx < steps.length && !failed) {
      const idx = nextIdx++;
      const step = steps[idx];
      console.log(`[verify] starting parallel E2E: ${step}`);
      const res = await runTaskStep(step, childEnv, { capture: true });
      results[idx] = res;
      if (res.output) {
        process.stdout.write(
          `\n--- [verify] ${step} (${res.durationSec.toFixed(1)}s, exit=${res.code}) ---\n${res.output}`
        );
      }
      if (res.code !== 0) failed = true;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, steps.length) }, () => worker()));
  return results.filter(Boolean);
}

function printSummary(records, totalSec, profile) {
  console.log('\n=== Verify Summary ===');
  console.log(
    `Profile: gpu=${profile.gpu} | test_concurrency=${profile.testConcurrency} | e2e_jobs=${profile.e2eJobs} | ci=${profile.isCi}`
  );
  console.log('| Step | Status | Wall (s) |');
  console.log('| :--- | :---: | ---: |');
  for (const r of records) {
    const status = r.code === 0 ? 'PASS' : `FAIL(${r.code})`;
    console.log(`| ${r.name} | ${status} | ${r.durationSec.toFixed(2)} |`);
  }
  console.log(
    `| **TOTAL** | **${records.every((r) => r.code === 0) ? 'PASS' : 'FAIL'}** | **${totalSec.toFixed(2)}** |`
  );
}

async function main() {
  const profile = resolveProfile(process.env);
  console.log(
    `[verify] profile: gpu=${profile.gpu} test_concurrency=${profile.testConcurrency} e2e_jobs=${profile.e2eJobs} ci=${profile.isCi}`
  );

  const childEnv = { ...process.env, E2E_GPU: profile.gpu };
  if (profile.testConcurrency !== 'node-default') {
    childEnv.TEST_CONCURRENCY = profile.testConcurrency;
  }

  const tStart = performance.now();
  const records = [];

  for (const step of SEQUENTIAL_STEPS) {
    const res = await runTaskStep(step, childEnv, { capture: false });
    records.push(res);
    if (res.code !== 0) {
      printSummary(records, (performance.now() - tStart) / 1000, profile);
      process.exit(res.code);
    }
  }

  const e2eResults = await runPool(E2E_STEPS, profile.e2eJobs, childEnv);
  records.push(...e2eResults);

  const totalSec = (performance.now() - tStart) / 1000;
  printSummary(records, totalSec, profile);

  const firstFail = records.find((r) => r.code !== 0);
  process.exit(firstFail ? firstFail.code : 0);
}

main().catch((err) => {
  console.error(`[verify] fatal: ${err.message}`);
  process.exit(1);
});
