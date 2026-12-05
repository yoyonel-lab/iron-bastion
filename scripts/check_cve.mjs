import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

function runAudit(args) {
  try {
    const out = execFileSync('npm', ['audit', ...args, '--json'], { encoding: 'utf8' });
    return JSON.parse(out);
  } catch (err) {
    if (err.stdout) {
      return JSON.parse(err.stdout);
    }
    throw err;
  }
}

async function queryOsv(pkgName, version) {
  const res = await fetch('https://api.osv.dev/v1/query', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ package: { ecosystem: 'npm', name: pkgName }, version }),
  });
  if (!res.ok) throw new Error(`OSV API HTTP ${res.status}`);
  const data = await res.json();
  return data.vulns || [];
}

function checkStaticSecurity() {
  const forbidden = [
    { re: /\beval\s*\(/, label: 'eval()' },
    { re: /\bnew\s+Function\s*\(/, label: 'new Function()' },
    { re: /\bdocument\.write\s*\(/, label: 'document.write()' },
    { re: /\.innerHTML\s*=/, label: 'innerHTML assignment' },
  ];
  const files = fs
    .readdirSync('src', { recursive: true })
    .filter((f) => String(f).endsWith('.js'))
    .map((f) => `src/${f}`);

  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const rule of forbidden) {
      if (rule.re.test(text)) hits.push(`${file}: ${rule.label}`);
    }
  }
  const htaccess = fs.readFileSync('.htaccess', 'utf8');
  if (!htaccess.includes('X-Content-Type-Options') || !htaccess.includes('X-Frame-Options')) {
    hits.push('.htaccess: missing security headers');
  }
  return hits;
}

async function checkRemoteRegistries(offline) {
  if (offline) {
    console.log('OFFLINE_AUDIT=1: skipping live npm audit & OSV.dev network queries');
    return true;
  }
  const prodAudit = runAudit(['--omit=dev']);
  const prodVulns = prodAudit?.metadata?.vulnerabilities || {};
  console.log('Production npm audit:', JSON.stringify(prodVulns));

  const devAudit = runAudit([]);
  const devMeta = devAudit?.metadata?.vulnerabilities || {};
  console.log('Full npm audit (incl. devDeps):', JSON.stringify(devMeta));

  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const threeVer = String(pkg?.devDependencies?.three || '0.187.0').replace(/^[^0-9]*/, '');
  let threeVulns = [];
  let osvOk = true;
  try {
    threeVulns = await queryOsv('three', threeVer);
    console.log(`OSV.dev three@${threeVer} CVEs: ${threeVulns.length}`);
    for (const v of threeVulns) {
      console.log(`  - ${v.id}: ${v.summary || '(no summary)'}`);
    }
  } catch (err) {
    osvOk = false;
    console.error(`ERROR: OSV.dev check failed: ${err.message}`);
  }

  const prodBad =
    (prodVulns.low || 0) + (prodVulns.moderate || 0) + (prodVulns.high || 0) + (prodVulns.critical || 0);
  const devHighBad = (devMeta.high || 0) + (devMeta.critical || 0);
  return osvOk && prodBad === 0 && devHighBad === 0 && threeVulns.length === 0;
}

async function main() {
  const offline = process.env.OFFLINE_AUDIT === '1';
  const registriesOk = await checkRemoteRegistries(offline);
  const staticHits = checkStaticSecurity();
  console.log(`Static security patterns / .htaccess hits: ${staticHits.length}`);
  for (const h of staticHits) console.error(`  - ${h}`);

  if (!registriesOk || staticHits.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
