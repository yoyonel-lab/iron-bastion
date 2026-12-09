#!/usr/bin/env node
/**
 * Defensive HTTP, Security Headers, Auth/CSRF, Method/Limit, and SQLite Integrity Audit
 * running against an ephemeral local Docker `php:8.3-apache` sandbox (o2switch parity).
 */
import assert from 'node:assert/strict';

import { startLocalApiSandbox } from './lib/docker_api_sandbox.mjs';

const PHP_ERROR_RE = /\b(Fatal error|Parse error|Warning:|Notice:|SQLSTATE\[|Uncaught PDOException)/i;

function makeRecorder() {
  const checks = [];
  return {
    checks,
    pass(group, detail) {
      checks.push({ ok: true, group, detail });
    },
    warn(group, detail) {
      checks.push({ ok: true, warn: true, group, detail });
    },
    fail(group, detail) {
      checks.push({ ok: false, group, detail });
    },
  };
}

function auditRootCsp(rootCsp, rec) {
  const scriptSrcMatch = (rootCsp || '').match(/script-src\s+([^;]+)/i);
  const scriptSrcVal = scriptSrcMatch ? scriptSrcMatch[1] : '';
  if (rootCsp && scriptSrcVal.includes("'self'") && !scriptSrcVal.includes('unsafe-inline')) {
    rec.pass('headers:root-csp', `CSP stricte sur /index.html (script-src sans unsafe-inline)`);
  } else if (rootCsp) {
    rec.fail(
      'headers:root-csp',
      `CSP /index.html autorise encore unsafe-inline ou manque script-src 'self': ${rootCsp}`
    );
  } else {
    rec.fail('headers:root-csp', `No Content-Security-Policy on /index.html`);
  }
}

async function auditSecurityHeaders(baseUrl, cookie, rec) {
  const rootRes = await fetch(`${baseUrl}/index.html`);
  assert.equal(rootRes.status, 200);
  const rootCto = rootRes.headers.get('x-content-type-options');
  const rootXfo = rootRes.headers.get('x-frame-options');
  const rootRef = rootRes.headers.get('referrer-policy');
  const rootPerm = rootRes.headers.get('permissions-policy');
  const rootCsp = rootRes.headers.get('content-security-policy');

  if (rootCto === 'nosniff' && rootXfo === 'SAMEORIGIN' && rootRef && rootPerm) {
    rec.pass('headers:root', `nosniff + SAMEORIGIN + Referrer-Policy + Permissions-Policy`);
  } else {
    rec.fail('headers:root', `Missing baseline headers on /index.html`);
  }
  auditRootCsp(rootCsp, rec);

  const dashRes = await fetch(`${baseUrl}/api/dashboard.php`, { headers: { cookie } });
  assert.equal(dashRes.status, 200);
  const apiXfo = dashRes.headers.get('x-frame-options');
  const apiCto = dashRes.headers.get('x-content-type-options');
  const apiRobots = dashRes.headers.get('x-robots-tag');
  const apiCache = dashRes.headers.get('cache-control') || '';
  const apiCsp = dashRes.headers.get('content-security-policy') || '';
  const poweredBy = dashRes.headers.get('x-powered-by') || '';

  if (
    apiXfo === 'DENY' &&
    apiCto === 'nosniff' &&
    /noindex/i.test(apiRobots || '') &&
    /no-store/i.test(apiCache)
  ) {
    rec.pass('headers:api', `DENY + nosniff + noindex + no-store sur api/dashboard.php`);
  } else {
    rec.fail('headers:api', `Headers manquants sur api/dashboard.php`);
  }

  if (
    apiCsp.includes("default-src 'none'") ||
    (apiCsp.includes("script-src 'self'") && apiCsp.includes("frame-ancestors 'none'"))
  ) {
    rec.pass(
      'headers:api-csp',
      `CSP stricte active sur dashboard.php (script-src 'self', frame-ancestors 'none')`
    );
  } else {
    rec.fail('headers:api-csp', `CSP faible ou absente sur dashboard.php: ${apiCsp}`);
  }

  if (poweredBy) {
    rec.warn(
      'headers:info-leak',
      `Header X-Powered-By exposé: "${poweredBy}" (masquable via Header always unset X-Powered-By)`
    );
  } else {
    rec.pass('headers:info-leak', `X-Powered-By absent`);
  }
}

async function auditAuthCsrfAndOrigins(baseUrl, cookie, token, rec) {
  const unauthHtml = await fetch(`${baseUrl}/api/dashboard.php`);
  const unauthJson = await fetch(`${baseUrl}/api/dashboard.php?format=json`);
  const unauthCsv = await fetch(`${baseUrl}/api/dashboard.php?format=csv`);
  if (unauthHtml.status === 401 && unauthJson.status === 401 && unauthCsv.status === 401) {
    rec.pass('auth:fail-closed', `dashboard.php HTML/JSON/CSV non authentifiés -> 401`);
  } else {
    rec.fail(
      'auth:fail-closed',
      `Statuts inattendus sans auth: ${unauthHtml.status}/${unauthJson.status}/${unauthCsv.status}`
    );
  }

  const loginRes = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: baseUrl,
      referer: `${baseUrl}/api/dashboard.php`,
    },
    body: new URLSearchParams({ action: 'login', token }).toString(),
    redirect: 'manual',
  });
  const setCookie = loginRes.headers.get('set-cookie') || '';
  if (/httponly/i.test(setCookie) && /samesite=strict/i.test(setCookie) && /path=\/api/i.test(setCookie)) {
    rec.pass('auth:cookie', `Cookie ib_dash_auth HttpOnly + SameSite=Strict + Path=/api`);
  } else {
    rec.fail('auth:cookie', `Flags cookie incomplets: ${setCookie}`);
  }

  const badCsrf = await fetch(`${baseUrl}/api/dashboard.php`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie,
      origin: baseUrl,
    },
    body: new URLSearchParams({
      action: 'delete',
      session_id: 'dast_seed_sess_001',
      csrf: 'invalid-csrf-token',
    }).toString(),
    redirect: 'manual',
  });
  if (badCsrf.status === 403) {
    rec.pass('auth:csrf', `POST action=delete sans CSRF valide -> 403`);
  } else {
    rec.fail('auth:csrf', `POST action=delete avec CSRF invalide -> HTTP ${badCsrf.status}`);
  }

  const crossOrigin = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ v: 1, sessionId: 'cross_origin_test_001' }),
  });
  if (crossOrigin.status === 403) {
    rec.pass('origin:telemetry', `POST cross-origin telemetry.php -> 403`);
  } else {
    rec.fail('origin:telemetry', `POST cross-origin telemetry.php -> HTTP ${crossOrigin.status}`);
  }
}

async function auditMethodsAndLimits(baseUrl, rec) {
  const disallowed = ['GET', 'PUT', 'DELETE', 'PATCH'];
  const badMethods = [];
  for (const method of disallowed) {
    const res = await fetch(`${baseUrl}/api/telemetry.php`, { method });
    if (res.status !== 405) badMethods.push(`${method}=${res.status}`);
  }
  if (badMethods.length === 0) {
    rec.pass('http:methods', `GET/PUT/DELETE/PATCH sur telemetry.php -> 405`);
  } else {
    rec.fail('http:methods', `Méthodes non rejetées en 405: ${badMethods.join(', ')}`);
  }

  const oversized = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ v: 1, sessionId: 'oversized_test_001', pad: 'A'.repeat(70 * 1024) }),
  });
  if (oversized.status === 413) {
    rec.pass('http:body-limit', `Payload JSON > 64 KiB sur telemetry.php -> 413`);
  } else {
    rec.fail('http:body-limit', `Payload > 64 KiB -> HTTP ${oversized.status}`);
  }

  const malformed = await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: '{not-valid-json',
  });
  if (malformed.status === 400) {
    rec.pass('http:malformed-json', `JSON malformé sur telemetry.php -> 400`);
  } else {
    rec.fail('http:malformed-json', `JSON malformé -> HTTP ${malformed.status}`);
  }
}

async function auditParameterizedQueriesAndExports(baseUrl, cookie, rec) {
  const before = await fetch(`${baseUrl}/api/dashboard.php?format=json`, { headers: { cookie } }).then((r) =>
    r.json()
  );
  const baselineCount = before.total;

  const edgeValues = ["'", '"', ';--', '%_\\', "1' OR '1'='1", '0', '-999', '9999999', 'invalid_sort'];
  const params = [
    'days',
    'device',
    'ref',
    'ver',
    'commit',
    'preset',
    'outcome',
    'errors',
    'q',
    'sort',
    'page',
    'per_page',
  ];
  let tested = 0;
  const anomalies = [];

  for (const val of edgeValues) {
    const qs = new URLSearchParams();
    for (const p of params) qs.set(p, val);
    const res = await fetch(`${baseUrl}/api/dashboard.php?${qs.toString()}`, { headers: { cookie } });
    const body = await res.text();
    tested += params.length;
    if (res.status !== 200 || PHP_ERROR_RE.test(body)) {
      anomalies.push(`val=${val} status=${res.status}`);
    }
  }

  // Test CSV formula neutralization via an adversarial ref/gpuRenderer session
  await fetch(`${baseUrl}/api/telemetry.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({
      v: 1,
      sessionId: 'csv_formula_test_001',
      reason: 'update',
      hardware: { deviceType: 'desktop', gpuRenderer: '=CMD|calc!A0' },
    }),
  });
  const csvRes = await fetch(`${baseUrl}/api/dashboard.php?format=csv`, { headers: { cookie } });
  const csvText = await csvRes.text();
  const csvNeutralized = csvText.includes("'=CMD|calc!A0") && !csvText.includes(',=CMD|calc!A0');

  const after = await fetch(`${baseUrl}/api/dashboard.php?format=json`, { headers: { cookie } }).then((r) =>
    r.json()
  );
  const intact = after.total === baselineCount + 1;

  if (anomalies.length === 0 && intact) {
    rec.pass(
      'db:parameterized-integrity',
      `${tested} cas limites sur 12 filtres SQL -> 0 erreur PHP, intégrité SQLite intacte`
    );
  } else {
    rec.fail('db:parameterized-integrity', `Anomalies=${anomalies.join('; ')}, intact=${intact}`);
  }

  if (csvNeutralized) {
    rec.pass('export:csv-formula', `Neutralisation formule CSV (=CMD|...) vérifiée`);
  } else {
    rec.fail('export:csv-formula', `Formule CSV non neutralisée dans export dashboard`);
  }
}

async function main() {
  const t0 = Date.now();
  const sandbox = await startLocalApiSandbox({ label: 'api-audit' });
  const rec = makeRecorder();

  try {
    await auditSecurityHeaders(sandbox.baseUrl, sandbox.cookie, rec);
    await auditAuthCsrfAndOrigins(sandbox.baseUrl, sandbox.cookie, sandbox.token, rec);
    await auditMethodsAndLimits(sandbox.baseUrl, rec);
    await auditParameterizedQueriesAndExports(sandbox.baseUrl, sandbox.cookie, rec);
  } finally {
    sandbox.close();
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  let failures = 0;
  let warnings = 0;
  for (const c of rec.checks) {
    const icon = !c.ok ? '✖' : c.warn ? '⚠' : '✔';
    if (!c.ok) failures++;
    if (c.warn) warnings++;
    console.log(`${icon} [${c.group}] ${c.detail}`);
  }
  console.log(
    `\nAudit défensif API terminé en ${elapsed}s (checks=${rec.checks.length}, warnings=${warnings}, failures=${failures}).`
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('API security audit failed:', err);
  process.exit(1);
});
