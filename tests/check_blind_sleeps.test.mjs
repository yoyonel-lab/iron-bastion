import test from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_CATEGORIES, scanSource } from '../scripts/check_blind_sleeps.mjs';

test('check_blind_sleeps: detects JS, Python, PHP, Rust, Shell blind sleeps and ignores non-blind patterns', () => {
  const jsSrc = [
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));', // helper definition -> ignored
    'const timer = setTimeout(() => reject(new Error("timeout")), 2000);', // watchdog -> ignored
    'await sleep(50);', // violation 1
    'await new Promise((r) => setTimeout(r, 15));', // violation 2
    'await sleep(1000); // sleep-allow: bench-window', // allowed
    '// sleep-allow: frame-yield',
    'const pause = () => new Promise((r) => setTimeout(r, 16));', // allowed via prev line
    'await sleep(25); // sleep-allow: bogus-reason', // invalid category
  ].join('\n');
  const jsRes = scanSource('scripts/demo.mjs', jsSrc);
  assert.equal(jsRes.violations.length, 2);
  assert.equal(jsRes.violations[0].line, 3);
  assert.equal(jsRes.violations[1].line, 4);
  assert.equal(jsRes.allowedCount, 2);
  assert.equal(jsRes.invalidAllows.length, 1);
  assert.equal(jsRes.invalidAllows[0].tag, 'bogus-reason');

  const pyRes = scanSource('tests/blender/x.py', 'time.sleep(0.2)\n');
  assert.equal(pyRes.violations.length, 1);
  assert.equal(pyRes.violations[0].kind, 'py:sleep()');

  const phpRes = scanSource('api/dashboard.php', 'usleep(30000);\n');
  assert.equal(phpRes.allowedCount, 0);
  assert.equal(phpRes.violations.length, 1);
  assert.equal(phpRes.violations[0].kind, 'php:sleep()');

  const rsRes = scanSource('tools/ib-poller/src/main.rs', 'thread::sleep(Duration::from_secs(1));\n');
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
