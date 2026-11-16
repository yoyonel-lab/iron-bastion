import os from 'node:os';
import { renderQr, pickLanAddresses, buildEndpoints, parseArgs } from './lib/qr.mjs';

function targetBases(opts) {
  if (opts.prod) return [{ label: 'PRODUCTION (HTTPS - gamepad / wake-lock OK)', base: opts.prodUrl }];
  const lan = opts.host ? [{ name: 'manual', address: opts.host }] : pickLanAddresses(os.networkInterfaces());
  return lan.map(({ name, address }) => ({
    label: `LAN ${address} (${name})`,
    base: `http://${address}:${opts.port}/`,
  }));
}

function printEndpoint(opts, target, ep) {
  console.log(`\n=== ${ep.label} @ ${target.label} ===`);
  console.log(ep.url);
  console.log(renderQr(ep.url, { mode: opts.mode, invert: opts.invert }));
}

function main() {
  const opts = parseArgs(process.argv.slice(2), process.env);
  const targets = targetBases(opts);
  if (targets.length === 0) {
    console.error('No LAN IPv4 address found. Use --host <ip> or --prod.');
    process.exitCode = 1;
    return;
  }
  // QR codes only for the first (primary) target; remaining addresses are listed as text.
  const [primary, ...others] = targets;
  const endpoints = buildEndpoints(primary.base).filter((ep) => !opts.only || ep.key === opts.only);
  if (endpoints.length === 0) {
    console.error(`--only must be one of: auto, touch, boss (got "${opts.only}")`);
    process.exitCode = 1;
    return;
  }
  for (const ep of endpoints) printEndpoint(opts, primary, ep);
  for (const other of others) console.log(`\n(other address: ${other.label} -> ${other.base})`);
  console.log(
    '\nScan with the phone camera. Dark terminal assumed; add --invert on a light terminal, --ascii for plain ASCII.'
  );
}

main();
