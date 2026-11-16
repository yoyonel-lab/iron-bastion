import QRCode from 'qrcode';

const DEFAULT_PROD_URL = 'https://2026-pydbsrt.fr/iron-bastion/';
const VIRTUAL_IFACE = /^(lo|docker|br-|virbr|veth|vmnet|vboxnet)/i;

function renderAscii(lit, total) {
  const lines = [];
  for (let y = 0; y < total; y++) {
    let row = '';
    for (let x = 0; x < total; x++) row += lit(x, y) ? '##' : '  ';
    lines.push(row);
  }
  return lines.join('\n');
}

function renderBlocks(lit, total) {
  const glyphs = [' ', '\u2584', '\u2580', '\u2588'];
  const lines = [];
  for (let y = 0; y < total; y += 2) {
    let row = '';
    for (let x = 0; x < total; x++) {
      row += glyphs[(lit(x, y) ? 2 : 0) + (lit(x, y + 1) ? 1 : 0)];
    }
    lines.push(row);
  }
  return lines.join('\n');
}

/**
 * Renders a QR code as terminal text.
 * - mode "blocks": Unicode half-blocks (2 module rows per text line, most compact).
 * - mode "ascii": plain ASCII, "##" per lit module (one text line per module row).
 * By default LIGHT modules are drawn (scans correctly on dark terminals, like `qrencode -t UTF8`);
 * `invert: true` draws DARK modules instead (for light terminals / printing).
 */
export function renderQr(text, { mode = 'blocks', invert = false, quiet = 2, create = QRCode.create } = {}) {
  const { size, data } = create(text, { errorCorrectionLevel: 'M' }).modules;
  const isDark = (x, y) => {
    const mx = x - quiet;
    const my = y - quiet;
    return mx >= 0 && my >= 0 && mx < size && my < size && data[my * size + mx] === 1;
  };
  const lit = (x, y) => (invert ? isDark(x, y) : !isDark(x, y));
  const total = size + quiet * 2;
  return mode === 'ascii' ? renderAscii(lit, total) : renderBlocks(lit, total);
}

/** Non-virtual IPv4 LAN addresses from os.networkInterfaces()-shaped data. */
export function pickLanAddresses(interfaces) {
  const found = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const a of addrs || []) {
      const isV4 = a.family === 'IPv4' || a.family === 4;
      if (isV4 && !a.internal) found.push({ name, address: a.address });
    }
  }
  return found;
}

/** Test endpoints for a given base URL (must end with "/"). */
export function buildEndpoints(baseUrl) {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return [
    { key: 'auto', label: 'AUTO (detects touch screen)', url: `${base}index.html` },
    { key: 'touch', label: 'TOUCH UI forced (?touch=1)', url: `${base}index.html?touch=1` },
    { key: 'boss', label: 'TOUCH + direct BOSS assault', url: `${base}index.html?touch=1#boss` },
  ];
}

export function parseArgs(argv, env = {}) {
  const opts = {
    port: Number(env.PORT) || 8080,
    host: null,
    prod: false,
    mode: 'blocks',
    invert: false,
    only: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--prod') opts.prod = true;
    else if (arg === '--ascii') opts.mode = 'ascii';
    else if (arg === '--invert') opts.invert = true;
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--host') opts.host = argv[++i];
    else if (arg === '--only') opts.only = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  opts.prodUrl = env.O2SWITCH_URL || DEFAULT_PROD_URL;
  return opts;
}
