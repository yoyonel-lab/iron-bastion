import test from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_CATEGORIES, scanSource } from '../scripts/check_blind_sleeps.mjs';
import { createConditionWaiter } from './helpers/asyncWait.mjs';

test('check_blind_sleeps: detects JS, Python, PHP, Rust, Shell blind sleeps and ignores non-blind patterns', () => {
  const jsSrc = [
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));', // helper definition -> ignored
    'const timer = setTimeout(() => reject(new Error("timeout")), 2000);', // watchdog -> ignored
    'await sleep(50);', // violation 1
    'await new Promise((r) => setTimeout(r, 15));', // violation 2
    'await sleep(1000); // sleep-allow: bench-window', // allowed (lexical inline comment)
    '// sleep-allow: frame-yield',
    'const pause = () => new Promise((r) => setTimeout(r, 16));', // allowed (comment-only prev line)
    'await sleep(25); // sleep-allow: bogus-reason', // invalid category
  ].join('\n');
  const jsRes = scanSource('scripts/demo.mjs', jsSrc);
  assert.equal(jsRes.violations.length, 2);
  assert.equal(jsRes.violations[0].line, 3);
  assert.equal(jsRes.violations[1].line, 4);
  assert.equal(jsRes.allowedCount, 2);
  assert.equal(jsRes.invalidAllows.length, 1);
  assert.equal(jsRes.invalidAllows[0].tag, 'bogus-reason');

  const pyRes = scanSource('tests/blender/x.py', '# time.sleep(1)\ntime.sleep(0.2)\nawait asyncio.sleep(0.1)\n');
  assert.equal(pyRes.violations.length, 2);
  assert.equal(pyRes.violations[0].kind, 'py:sleep()');

  const phpRes = scanSource(
    'api/dashboard.php',
    'usleep(250000); // sleep-allow: anti-bruteforce\nusleep(30000);\n'
  );
  assert.equal(phpRes.allowedCount, 1);
  assert.equal(phpRes.violations.length, 1);
  assert.equal(phpRes.violations[0].kind, 'php:sleep()');

  const rsRes = scanSource(
    'tools/ib-poller/src/main.rs',
    "fn f<'a>(x: &'a str) { let _ = x; thread::sleep(Duration::from_secs(1)); }\n"
  );
  assert.equal(rsRes.violations.length, 1);
  assert.equal(rsRes.violations[0].kind, 'rs:sleep()');

  const shRes = scanSource('scripts/play.sh', '# sleep 1\n  sleep 0.1\n');
  assert.equal(shRes.violations.length, 1);
  assert.equal(shRes.violations[0].kind, 'sh:sleep');

  assert.equal(ALLOWED_CATEGORIES.has('anti-bruteforce'), true);
  assert.equal(ALLOWED_CATEGORIES.has('bench-window'), true);
  assert.equal(ALLOWED_CATEGORIES.has('blender-job-poll'), true);
  assert.equal(ALLOWED_CATEGORIES.has('daemon-tick'), true);
  assert.equal(ALLOWED_CATEGORIES.has('frame-yield'), true);
});

test('check_blind_sleeps: blocks string-spoofed sleep-allow, multiline Promise, and timers/promises bypasses', () => {
  // P1 #1: string literal containing sleep-allow on previous or same line MUST NOT grant exemption
  const spoofPrev = ["const meta = 'sleep-allow: bench-window';", 'await sleep(100);'].join('\n');
  assert.equal(scanSource('tests/spoof1.mjs', spoofPrev).violations.length, 1);

  const spoofSame = ["await sleep(100, 'sleep-allow: bench-window');"].join('\n');
  assert.equal(scanSource('tests/spoof2.mjs', spoofSame).violations.length, 1);

  // Inline comment attached to unrelated code on previous line MUST NOT exempt the next line
  const prevCodeComment = ['const x = 1; // sleep-allow: bench-window', 'await sleep(100);'].join('\n');
  assert.equal(scanSource('tests/spoof3.mjs', prevCodeComment).violations.length, 1);

  // P1 #2a: multiline new Promise((resolve) => {\n  setTimeout(resolve, 100);\n})
  const multiPromise = ['await new Promise((resolve) => {', '  setTimeout(resolve, 100);', '});'].join('\n');
  const mpRes = scanSource('tests/multi.mjs', multiPromise);
  assert.equal(mpRes.violations.length, 1);
  assert.equal(mpRes.violations[0].kind, 'js:promise-setTimeout');

  // P1 #2b: node:timers/promises import (direct, aliased, namespace)
  const tpDirect = ["import { setTimeout } from 'node:timers/promises';", 'await setTimeout(100);'].join('\n');
  assert.equal(scanSource('tests/tp1.mjs', tpDirect).violations[0]?.kind, 'js:timers-promises');

  const tpAlias = ["import { setTimeout as delay } from 'timers/promises';", 'await delay(50);'].join('\n');
  assert.equal(scanSource('tests/tp2.mjs', tpAlias).violations[0]?.kind, 'js:timers-promises');

  const tpNs = ["import * as tp from 'node:timers/promises';", 'await tp.setTimeout(50);'].join('\n');
  assert.equal(scanSource('tests/tp3.mjs', tpNs).violations[0]?.kind, 'js:timers-promises');
});

test('check_blind_sleeps: avoids false positives in strings, block comments, member methods, and watchdogs', () => {
  const safeSrc = [
    "const doc = 'await sleep(100);';",
    '/*\n  Example:\n  await sleep(100);\n*/',
    'device.sleep();',
    'const wait = new Promise((resolve, reject) => {',
    '  const timer = setTimeout(() => reject(new Error("timeout")), 2000);',
    '  onDone(() => { clearTimeout(timer); resolve(); });',
    '});',
  ].join('\n');
  const res = scanSource('src/safe.js', safeSrc);
  assert.equal(res.violations.length, 0);
});

test('createConditionWaiter cleans up and rejects cleanly if predicate throws inside notify()', async () => {
  const waiter = createConditionWaiter(500);
  let armThrow = false;
  const p = waiter.waitFor(() => {
    if (armThrow) throw new Error('pred_boom');
    return false;
  });
  armThrow = true;
  waiter.notify();
  await assert.rejects(p, /pred_boom/);
});
