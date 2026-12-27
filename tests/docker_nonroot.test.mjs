import test from 'node:test';
import assert from 'node:assert/strict';
import { collectShellCommandWindow } from '../scripts/check_docker_nonroot.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APACHE_NONROOT_PORT,
  buildApachePortsConf,
  buildApacheVhostConf,
  buildNonRootApacheRunArgs,
  buildNonRootExecArgs,
  getHostUserSpec,
} from '../scripts/lib/docker_apache.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('docker_apache: non-root run args enforce host uid:gid, cap-drop=ALL, no-new-privileges & unprivileged port', () => {
  const user = getHostUserSpec();
  assert.match(user.spec, /^\d+:\d+$/);
  assert.ok(APACHE_NONROOT_PORT >= 1024);

  const args = buildNonRootApacheRunArgs({
    containerName: 'ib-unit-test',
    detached: true,
    netArgs: ['-p', `127.0.0.1:18080:${APACHE_NONROOT_PORT}`],
    docRoot: '/tmp/doc',
    versionPath: '/tmp/version.json',
    dataDir: '/tmp/data',
    portsPath: '/tmp/ports.conf',
    vhostPath: '/tmp/vhost.conf',
    token: 'tok-test',
    extraEnv: { IB_EXTRA: '1' },
  });

  assert.equal(args[0], 'run');
  assert.ok(args.includes('-d'));
  assert.ok(args.includes('--rm'));
  assert.equal(args[args.indexOf('--user') + 1], user.spec);
  assert.ok(args.includes('--cap-drop=ALL'));
  assert.ok(args.includes('--security-opt=no-new-privileges'));
  assert.ok(args.includes('HOME=/tmp'));
  assert.ok(args.includes(`APACHE_RUN_USER=#${user.uid}`));
  assert.ok(args.includes(`APACHE_RUN_GROUP=#${user.gid}`));
  assert.ok(args.includes('IB_EXTRA=1'));
  assert.ok(args.includes('/tmp/ports.conf:/etc/apache2/ports.conf:ro'));
  const startCmd = args.at(-1);
  assert.match(startCmd, /apache2-foreground/);
  assert.match(startCmd, /mod_rewrite\.so/);
  assert.match(startCmd, /mod_headers\.so/);
  assert.doesNotMatch(startCmd, /a2enmod/);
});

test('docker_apache: exec args, ports.conf and vhost.conf stay non-root', () => {
  const user = getHostUserSpec();
  const execArgs = buildNonRootExecArgs('ib-unit-test', ['php', '-v']);
  assert.deepEqual(execArgs, ['exec', '-u', user.spec, 'ib-unit-test', 'php', '-v']);

  assert.equal(buildApachePortsConf(), `Listen ${APACHE_NONROOT_PORT}\n`);
  assert.match(buildApachePortsConf({ managedByVhost: true }), /^# Managed by 000-default\.conf/);
  assert.match(buildApacheVhostConf(), new RegExp(`<VirtualHost \\*:${APACHE_NONROOT_PORT}>`));
  assert.doesNotMatch(buildApacheVhostConf(), /<Location "\/">/);
  assert.match(buildApacheVhostConf({ listenAddr: '127.0.0.1:8088' }), /^Listen 127\.0\.0\.1:8088\n/);
  assert.match(
    buildApacheVhostConf({ disableCache: true }),
    /<Location "\/">\n\s+Header set Cache-Control "no-store, no-cache, must-revalidate"/
  );
});

test('check_docker_nonroot static guardrail passes on entire repo', () => {
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/check_docker_nonroot.mjs')], {
    encoding: 'utf8',
  });
  assert.match(out, /\[docker:nonroot\] OK/);
});

test('check_docker_nonroot stops lookahead at YAML/command boundaries (no flag borrowing)', () => {
  const yaml = [
    '      - docker run --rm alpine',
    '      - echo --user 1000:1000 --cap-drop=ALL --security-opt=no-new-privileges',
  ];
  assert.equal(collectShellCommandWindow(yaml, 0, 6), '      - docker run --rm alpine');
  const withCont = collectShellCommandWindow(
    ['docker run \\', '  --user 1000:1000 \\', '  alpine', '  - echo bad'],
    0,
    6
  );
  assert.match(withCont, /--user 1000:1000/);
  assert.doesNotMatch(withCont, /echo bad/);
  const yamlBreak = collectShellCommandWindow(['docker run \\', '  - next: cmd'], 0, 6);
  assert.doesNotMatch(yamlBreak, /next: cmd/);
});
