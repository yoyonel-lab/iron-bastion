const ANSI = Object.freeze({
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
  blue: '\x1b[34m',
  inverse: '\x1b[7m',
});

const ALT_SCREEN_ENTER = '\x1b[?1049h\x1b[?25l';
const ALT_SCREEN_EXIT = '\x1b[?25h\x1b[?1049l';
const CLEAR_HOME = '\x1b[2J\x1b[H';

export const TIMELINE_FILTERS = Object.freeze([
  Object.freeze({ id: 'all', label: 'Tous', match: () => true }),
  Object.freeze({ id: 'sector', label: 'Secteurs', match: (e) => e.type === 'SECTOR_BOUNDARY' }),
  Object.freeze({
    id: 'combat',
    label: 'Bomb/Roll',
    match: (e) => e.type === 'BOMB' || e.type === 'ROLL_L' || e.type === 'ROLL_R',
  }),
  Object.freeze({ id: 'lock', label: 'Lock', match: (e) => e.type === 'LOCK_RELEASE' }),
]);

/** Resolves whether ANSI colors should be emitted (honors NO_COLOR, dumb TERM, and TTY). */
export function shouldUseColor({ isTTY = Boolean(process.stdout.isTTY), env = process.env } = {}) {
  if (!isTTY) return false;
  if (env && Object.prototype.hasOwnProperty.call(env, 'NO_COLOR') && env.NO_COLOR !== '') return false;
  if (env?.TERM === 'dumb') return false;
  return true;
}

/** Builds a lightweight zero-dep ANSI styler (no-op strings when color is disabled). */
export function createPalette(enabled) {
  const wrap = (code) => (txt) => (enabled ? `${code}${txt}${ANSI.reset}` : String(txt));
  return {
    bold: wrap(ANSI.bold),
    dim: wrap(ANSI.dim),
    cyan: wrap(ANSI.cyan),
    green: wrap(ANSI.green),
    yellow: wrap(ANSI.yellow),
    magenta: wrap(ANSI.magenta),
    red: wrap(ANSI.red),
    blue: wrap(ANSI.blue),
    inverse: wrap(ANSI.inverse),
  };
}

function readEscToken(str, start) {
  const next = str[start + 1];
  if (next === '[') {
    let j = start + 2;
    while (j < str.length && (str.charCodeAt(j) < 0x40 || str.charCodeAt(j) > 0x7e)) j++;
    const end = j < str.length ? j + 1 : str.length;
    return { token: str.slice(start, end), nextIdx: end };
  }
  if (next === 'O' && start + 2 < str.length) {
    return { token: str.slice(start, start + 3), nextIdx: start + 3 };
  }
  return { token: '\x1b', nextIdx: start + 1 };
}

/** Splits a raw stdin chunk into individual key/escape-sequence tokens (safe under rapid key repeat). */
export function parseKeyTokens(chunk) {
  const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
  const tokens = [];
  let i = 0;
  while (i < str.length) {
    if (str.charCodeAt(i) !== 0x1b) {
      tokens.push(str[i++]);
      continue;
    }
    const { token, nextIdx } = readEscToken(str, i);
    tokens.push(token);
    i = nextIdx;
  }
  return tokens;
}

function fmtPct(v) {
  return `${Number(v || 0).toFixed(1)}%`;
}

function fmtBytes(n) {
  if (n >= 1024) return `${n} o (${(n / 1024).toFixed(1)} Ko)`;
  return `${n} o`;
}

function formatEventLine(ev, p) {
  const badgeColor =
    ev.type === 'SECTOR_BOUNDARY'
      ? p.cyan
      : ev.type === 'BOMB'
        ? p.magenta
        : ev.type === 'RETRY_SECTOR'
          ? p.red
          : ev.type === 'LOCK_RELEASE'
            ? p.yellow
            : p.green;
  const tag = badgeColor(`[${ev.type}]`);
  const detail = ev.detail ? ` ${p.dim(`(${ev.detail})`)}` : '';
  return `${p.bold(ev.timestamp)}  ${p.dim(`t=${String(ev.tick).padStart(5)}`)}  ${tag} ${ev.label}${detail}`;
}

function renderContainerRows(analysis, p, rawPath, cpFiles) {
  const s = analysis.storage;
  const h = analysis.header;
  const crcBadge = s.crc32.valid
    ? p.green(`CRC32 ✓${s.crc32.hex ? ` (${s.crc32.hex})` : ''}`)
    : p.red(`CRC32 ✗ (${s.crc32.hex || 'mismatch'})`);
  const mode = s.wasGzip ? `gzip, ratio ${s.compressionRatio.toFixed(2)}×` : 'raw, 1.00×';
  const ksvAction = { type: 'pivot-ksv', hint: 'Enter → Ouvrir ksv (IBR2 Hex/Kaitai)' };
  const rows = [
    { text: `├─ ${p.bold(p.cyan('Conteneur & Intégrité'))}`, action: ksvAction },
    {
      text: `│  ├─ Source   : ${analysis.source.kind}${analysis.source.path ? ` (${analysis.source.path})` : ''}`,
    },
    { text: `│  ├─ Payload  : ${fmtBytes(s.packedBytes)} packed -> ${fmtBytes(s.rawBytes)} raw (${mode})` },
    {
      text: `│  ├─ Densité  : ${s.bytesPerTickPacked.toFixed(2)} o/tick packed (${s.bytesPerTickRaw.toFixed(2)} o/tick raw) | ${s.headerBytes}o hdr + ${s.metaBytes}o meta + ${s.soaBytes}o SoA`,
    },
    { text: `│  ├─ Intégrité: ${crcBadge} | buildHash=${h.buildHashHex}`, action: ksvAction },
  ];
  const cpKeys = Object.keys(cpFiles || {});
  if (rawPath) {
    rows.push({ text: `│  ${cpKeys.length > 0 ? '├─' : '└─'} Raw IBR2 : ${rawPath}`, action: ksvAction });
  }
  if (cpKeys.length > 0) {
    rows.push({
      text: `│  └─ Bin CPs  : ${cpKeys.map((k) => `S${k}=${cpFiles[k]}`).join(', ')}`,
      action: { type: 'goto-tab', tab: 3, hint: 'Enter → Onglet Checkpoints 192 o' },
    });
  } else if (!rawPath) {
    rows[rows.length - 1].text = rows[rows.length - 1].text.replace('├─ Intégrité:', '└─ Intégrité:');
  }
  return rows;
}

function renderSessionRows(analysis, p) {
  const h = analysis.header;
  const m = analysis.meta;
  return [
    { text: `├─ ${p.bold(p.cyan('Session & Déterminisme'))}` },
    {
      text: `│  ├─ Run      : seed=${h.seed} (${h.seedHex}) | ${h.sectorName} | ${h.totalTicks} ticks (${h.duration} @ ${h.tickHz}Hz)`,
    },
    {
      text: `│  ├─ Issue    : score=${p.bold(m.finalScore ?? 'n/a')} | end=${p.yellow(m.endFsm || 'n/a')} | build=v${m.buildVersion} (${m.commitShort})`,
    },
    {
      text: `│  └─ Contexte : date=${m.recordedAt} | input=${m.inputDevice} | debris=${h.debrisBudgetMode} | jumpBoss=${h.jumpToBoss ? '1' : '0'} | fixedStep=${h.fixedVisualStep ? '1' : '0'}`,
    },
  ];
}

function renderTelemetryRows(analysis, p) {
  const t = analysis.telemetry;
  const c = t.counts;
  const st = t.stick;
  const tlAction = { type: 'goto-tab', tab: 2, hint: 'Enter → Onglet Timeline & Sparklines' };
  return [
    { text: `├─ ${p.bold(p.cyan('Profil Combat & Télémétrie'))}`, action: tlAction },
    {
      text: `│  ├─ Ratios   : FIRE ${p.green(fmtPct(t.firePct))} | LOCK ${p.yellow(fmtPct(t.lockPct))} | BOOST ${p.cyan(fmtPct(t.boostPct))} | BRAKE ${p.blue(fmtPct(t.brakePct))} | AUTO ${fmtPct(t.autoFirePct)}`,
    },
    {
      text: `│  ├─ Actions  : ROLL L=${c.rollL} R=${c.rollR} (tot=${c.rollsTotal}) | BOMB=${p.magenta(c.bombs)} | LOCK_REL=${c.lockReleases} | RETRY=${c.retrySector} | SKIP=${c.skipTransition}`,
      action: tlAction,
    },
    {
      text: `│  └─ Stick    : peak=${st.peakSpeed.toFixed(1)} u/s (@t=${st.peakSpeedTick}, vx=${st.peakSpeedX.toFixed(1)}, vy=${st.peakSpeedY.toFixed(1)}) | X[${st.steerX.min.toFixed(2)}..${st.steerX.max.toFixed(2)} rms=${st.steerX.rms.toFixed(2)}] Y[${st.steerY.min.toFixed(2)}..${st.steerY.max.toFixed(2)} rms=${st.steerY.rms.toFixed(2)}]`,
    },
  ];
}

function colorizeSparkline(str, activeBucket, colorFn, p) {
  if (!str) return p.dim('(aucun tick)');
  if (activeBucket < 0) return colorFn(str);
  const chars = [...str];
  const idx = Math.max(0, Math.min(chars.length - 1, activeBucket));
  const before = chars.slice(0, idx).join('');
  const after = chars.slice(idx + 1).join('');
  return `${before ? colorFn(before) : ''}${p.inverse(p.bold(chars[idx]))}${after ? colorFn(after) : ''}`;
}

function renderSparklineLines(analysis, p, prefix = '│  ', activeBucket = -1) {
  const sp = analysis.sparklines;
  return [
    `${prefix}├─ steerX [-1..+1] : ${colorizeSparkline(sp.steerX, activeBucket, p.cyan, p)}`,
    `${prefix}├─ steerY [-1..+1] : ${colorizeSparkline(sp.steerY, activeBucket, p.cyan, p)}`,
    `${prefix}├─ boost  [ 0..+1] : ${colorizeSparkline(sp.boost, activeBucket, p.green, p)}`,
    `${prefix}├─ brake  [ 0..+1] : ${colorizeSparkline(sp.brake, activeBucket, p.blue, p)}`,
    `${prefix}├─ FIRE   [densité]: ${colorizeSparkline(sp.fire, activeBucket, p.yellow, p)}`,
    `${prefix}└─ LOCK   [densité]: ${colorizeSparkline(sp.lock, activeBucket, p.magenta, p)}`,
  ];
}

function renderSparklineRuler(analysis, activeBucket, activeEvent, p) {
  const buckets = analysis.sparklines.buckets;
  const totalTicks = analysis.header.totalTicks;
  if (buckets <= 0 || totalTicks <= 0) return '';
  const cells = Array.from({ length: buckets }, () => '─');
  for (const cp of analysis.checkpoints) {
    if (cp.error) continue;
    const b = Math.max(0, Math.min(buckets - 1, Math.floor((cp.tick / totalTicks) * buckets)));
    cells[b] = String(cp.sector);
  }
  const idx = activeBucket >= 0 ? Math.max(0, Math.min(buckets - 1, activeBucket)) : -1;
  const ruler = cells
    .map((ch, i) => {
      if (i === idx) return p.yellow(p.bold('▲'));
      if (ch !== '─') return p.cyan(p.bold(ch));
      return p.dim(ch);
    })
    .join('');
  const info = activeEvent
    ? ` ${p.yellow(activeEvent.timestamp)} ${p.dim(`(${((activeEvent.tick / totalTicks) * 100).toFixed(1)}%)`)}`
    : ` ${p.dim(`00:00 → ${analysis.header.duration}`)}`;
  return `   temps  [00→fin] : ${ruler}${info}`;
}

function renderFilterBar(analysis, filterIdx, p) {
  const active = filterIdx % TIMELINE_FILTERS.length;
  const pills = TIMELINE_FILTERS.map((f, idx) => {
    const count = analysis.timeline.filter(f.match).length;
    const text = `${f.label} (${count})`;
    return idx === active ? p.inverse(p.bold(` ${text} `)) : p.dim(` ${text} `);
  }).join(' ');
  return `Filtre [f] : ${pills}`;
}

function renderTickHexPanel(analysis, ev, p) {
  const info = ev && typeof analysis.inspectTick === 'function' ? analysis.inspectTick(ev.tick) : null;
  if (!info) return [];
  const pl = info.planes;
  const flagList = info.flagNames.length > 0 ? info.flagNames.join(' | ') : 'NONE';
  const sign = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(3)}`;
  const hv = (entry) => `${p.bold(p.cyan(entry.hex))}${p.dim(`@${entry.offsetHex}`)}`;
  const n = analysis.header.totalTicks;
  return [
    `${p.yellow('┌─')} ${p.bold(`Octets bruts Tick t=${info.tick}`)} ${p.dim(`(${info.timestamp} · 8 plans SoA espacés de ${n} o dans .raw.ibr2)`)}`,
    `${p.yellow('│')}  Décodé : steerX=${sign(info.steerX)} (Δ${info.sxDeltaHex}) | steerY=${sign(info.steerY)} (Δ${info.syDeltaHex}) | boost=${info.boost.toFixed(2)} | brake=${info.brake.toFixed(2)}`,
    `${p.yellow('│')}  ΔStick : X hi=${hv(pl[0])} lo=${hv(pl[1])} | Y hi=${hv(pl[2])} lo=${hv(pl[3])}`,
    `${p.yellow('└')}  Actions: boost=${hv(pl[4])} brake=${hv(pl[5])} | flags=${p.bold(p.cyan(`${pl[6].hex} ${pl[7].hex}`))}${p.dim(`@${pl[6].offsetHex}/${pl[7].offsetHex}`)} ${p.magenta(`→ ${flagList}`)}`,
  ];
}

function renderCheckpointSummaryRows(analysis, p) {
  const cps = analysis.checkpoints;
  const tab3Action = { type: 'goto-tab', tab: 3, hint: 'Enter → Onglet Checkpoints 192 o' };
  const rows = [{ text: `└─ ${p.bold(p.cyan(`Checkpoints Secteur 192 o (${cps.length})`))}`, action: tab3Action }];
  if (cps.length === 0) {
    rows.push({
      text: `   └─ ${p.dim('Aucun checkpoint (capturés uniquement aux frontières S1 -> S2 et S2 -> S3)')}`,
    });
    return rows;
  }
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    const branch = i === cps.length - 1 ? '└─' : '├─';
    if (cp.error) {
      rows.push({ text: `   ${branch} S${cp.sector}: ${p.red(`invalide (${cp.error})`)}` });
      continue;
    }
    const det =
      cp.detachedParts.length > 0 ? p.red(`détachées: ${cp.detachedParts.join(',')}`) : p.green('intact');
    const rs = cp.runStats;
    rows.push({
      text: `   ${branch} ${p.bold(cp.sectorName)} @ ${cp.timestamp} (t=${cp.tick}) | score=${cp.score} | shield=${Math.round(cp.shield)} (min ${cp.minShield}) | tier=${cp.weaponTier} | bombs=${cp.bombs} | kills=${rs.enemiesKilled}/${rs.enemiesSpawned} | BGM=${cp.bgm.trackKey || 'none'} | ${det}`,
      action: { type: 'goto-cp', sector: String(cp.sector), hint: `Enter → Détail Checkpoint S${cp.sector}` },
    });
  }
  return rows;
}

const MAJOR_EVENT_TYPES = new Set(['SECTOR_BOUNDARY', 'BOMB', 'RETRY_SECTOR', 'BOSS_DEBUG_JUMP']);

function buildMajorMilestoneRows(analysis, p, maxItems = 8) {
  const majors = analysis.timeline.filter((e) => MAJOR_EVENT_TYPES.has(e.type));
  const tlAction = { type: 'goto-tab', tab: 2, hint: 'Enter → Ouvrir Onglet 2 (Timeline & Sparklines)' };
  const rows = [
    {
      text: `├─ ${p.bold(p.cyan(`Jalons Majeurs (${majors.length} · ${analysis.timeline.length} événements au total)`))}`,
      action: tlAction,
    },
  ];
  if (majors.length === 0) {
    rows.push({
      text: `│  └─ ${p.dim('Aucun jalon majeur (Nova Bomb, Retry, Frontière secteur) — Enter → Timeline complète')}`,
      action: tlAction,
    });
    return rows;
  }
  const shown = majors.slice(0, maxItems);
  for (let i = 0; i < shown.length; i++) {
    const ev = shown[i];
    const m = ev.type === 'SECTOR_BOUNDARY' ? ev.label.match(/-> S(\d+)/) : null;
    const action = m ? { type: 'goto-cp', sector: m[1], hint: `Enter → Détail Checkpoint S${m[1]}` } : tlAction;
    rows.push({ text: `│  ├─ ${formatEventLine(ev, p)}`, action });
  }
  rows.push({
    text: `│  └─ ${p.dim(`Voir les ${analysis.timeline.length} événements & 6 sparklines → Onglet [2] Timeline`)}`,
    action: tlAction,
  });
  return rows;
}

function buildOverviewRows(analysis, { color = false, rawPath = '', cpFiles = {} } = {}) {
  const p = createPalette(color);
  const h = analysis.header;
  return [
    { text: p.bold(p.cyan(`Iron Bastion ${h.magic} v${h.version} — Synthèse Replay`)) },
    ...renderContainerRows(analysis, p, rawPath, cpFiles),
    ...renderSessionRows(analysis, p),
    ...renderTelemetryRows(analysis, p),
    ...buildMajorMilestoneRows(analysis, p),
    ...renderCheckpointSummaryRows(analysis, p),
  ];
}

function getActionableIndices(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].action) out.push(i);
  }
  return out;
}

function buildDomainTreeRows(analysis, { color = false, rawPath = '', cpFiles = {}, timelinePreview = 8 } = {}) {
  const p = createPalette(color);
  const h = analysis.header;
  const tlAction = { type: 'goto-tab', tab: 2, hint: 'Enter → Onglet Timeline & Sparklines' };
  const rows = [
    { text: p.bold(p.cyan(`Iron Bastion ${h.magic} v${h.version} — Domain Inspector`)) },
    ...renderContainerRows(analysis, p, rawPath, cpFiles),
    ...renderSessionRows(analysis, p),
    ...renderTelemetryRows(analysis, p),
    { text: `├─ ${p.bold(p.cyan(`Sparklines (${analysis.sparklines.buckets} buckets)`))}`, action: tlAction },
    ...renderSparklineLines(analysis, p, '│  ').map((text) => ({ text, action: tlAction })),
  ];

  const evs = analysis.timeline;
  rows.push({ text: `├─ ${p.bold(p.cyan(`Timeline Événements Clés (${evs.length})`))}`, action: tlAction });
  if (evs.length === 0) {
    rows.push({
      text: `│  └─ ${p.dim('Aucun événement discret (Bomb, Roll, Lock release, Retry, Frontière secteur)')}`,
    });
  } else {
    const shown = evs.slice(0, timelinePreview);
    for (let i = 0; i < shown.length; i++) {
      const isLast = i === shown.length - 1 && evs.length <= timelinePreview;
      rows.push({ text: `│  ${isLast ? '└─' : '├─'} ${formatEventLine(shown[i], p)}`, action: tlAction });
    }
    if (evs.length > timelinePreview) {
      rows.push({
        text: `│  └─ ${p.dim(`... +${evs.length - timelinePreview} événement(s) (Enter / → onglet [2] Timeline)`)}`,
        action: tlAction,
      });
    }
  }

  rows.push(...renderCheckpointSummaryRows(analysis, p));
  return rows;
}

/** Renders the complete pipable/ANSI Iron Bastion domain tree (`VIEW=domain` / `VIEW=summary`). */
export function renderDomainTree(analysis, opts = {}) {
  return buildDomainTreeRows(analysis, opts)
    .map((r) => r.text)
    .join('\n');
}

function getFilteredTimeline(analysis, filterIdx = 0) {
  const filter = TIMELINE_FILTERS[filterIdx % TIMELINE_FILTERS.length] || TIMELINE_FILTERS[0];
  return { filter, events: analysis.timeline.filter(filter.match) };
}

function computeScrollWindow(cursor, total, pageSize) {
  if (total <= pageSize) return { start: 0, end: total };
  const half = Math.floor(pageSize / 2);
  let start = Math.max(0, cursor - half);
  if (start + pageSize > total) start = Math.max(0, total - pageSize);
  return { start, end: Math.min(total, start + pageSize) };
}

function computeEventBucket(ev, analysis) {
  const buckets = analysis.sparklines.buckets;
  const totalTicks = analysis.header.totalTicks;
  if (!ev || buckets <= 0 || totalTicks <= 0) return -1;
  return Math.max(0, Math.min(buckets - 1, Math.floor((ev.tick / totalTicks) * buckets)));
}

function formatTimelineListLines(slice, start, clampedCursor, interactive, p) {
  const out = [];
  for (let i = 0; i < slice.length; i++) {
    const isSel = interactive && start + i === clampedCursor;
    const branch = i === slice.length - 1 ? '└─' : '├─';
    const prefix = isSel ? `${p.inverse(p.bold(' ▶ '))} ` : '    ';
    const line = `${prefix}${branch} ${formatEventLine(slice[i], p)}`;
    out.push(isSel ? p.bold(line) : line);
  }
  return out;
}

/** Renders TUI Tab [2]: Full sparklines synced with timeline playhead + inline tick hex inspector. */
export function renderTimelineView(
  analysis,
  {
    color = false,
    scrollOffset = null,
    cursor = 0,
    pageSize = 14,
    filterIdx = 0,
    interactive = false,
    showTickHex = false,
  } = {}
) {
  const p = createPalette(color);
  const sp = analysis.sparklines;
  const { events: evs } = getFilteredTimeline(analysis, filterIdx);
  const clampedCursor = evs.length > 0 ? Math.max(0, Math.min(cursor, evs.length - 1)) : 0;
  const activeEv = evs[clampedCursor] || null;
  const activeBucket = interactive ? computeEventBucket(activeEv, analysis) : -1;
  const hexLines = interactive && showTickHex ? renderTickHexPanel(analysis, activeEv, p) : [];
  const effPage = Math.max(3, pageSize - hexLines.length);

  const start =
    scrollOffset !== null
      ? Math.max(0, Math.min(scrollOffset, Math.max(0, evs.length - effPage)))
      : computeScrollWindow(clampedCursor, evs.length, effPage).start;
  const end = Math.min(evs.length, start + effPage);
  const slice = evs.slice(start, end);

  const rangeStr = evs.length > 0 ? `${start + 1}..${end}/${evs.length}` : '0/0';
  const lines = [
    p.bold(p.cyan(`Sparklines Synchronisées (${sp.buckets} buckets · ${analysis.header.duration})`)),
    ...renderSparklineLines(analysis, p, '', activeBucket),
  ];
  const ruler = renderSparklineRuler(analysis, activeBucket, activeEv, p);
  if (ruler) lines.push(ruler);
  if (hexLines.length > 0) lines.push(...hexLines);
  lines.push(renderFilterBar(analysis, filterIdx, p), p.bold(p.cyan(`Timeline Chronologique (${rangeStr})`)));

  if (evs.length === 0) {
    lines.push(`  ${p.dim('Aucun événement clé pour ce filtre.')}`);
    return lines.join('\n');
  }
  lines.push(...formatTimelineListLines(slice, start, clampedCursor, interactive, p));
  if (evs.length > effPage) {
    const pageNow = Math.floor(clampedCursor / effPage) + 1;
    const pageTotal = Math.ceil(evs.length / effPage);
    lines.push(`  ${p.dim(`Page ${pageNow}/${pageTotal} · ↑/↓ ligne · PgUp/PgDn page · Home/End extrémités`)}`);
  }
  return lines.join('\n');
}

function formatPartHp(part, p) {
  if (part.detached) return p.red(`${part.label}:DETACHED`);
  const ratio = part.maxHp > 0 ? part.hp / part.maxHp : 1;
  const colorFn = ratio < 0.4 ? p.red : ratio < 0.75 ? p.yellow : p.green;
  return colorFn(`${part.label}:${part.hp}/${part.maxHp}`);
}

function renderGauge(val, max, p, colorFn) {
  const ratio = Math.max(0, Math.min(1, max > 0 ? val / max : 0));
  const filled = Math.round(ratio * 10);
  return `${colorFn('█'.repeat(filled))}${p.dim('░'.repeat(10 - filled))}`;
}

function fmtSigned(delta, decimals = 0) {
  const txt = decimals > 0 ? Math.abs(delta).toFixed(decimals) : String(Math.round(Math.abs(delta)));
  return delta >= 0 ? `+${txt}` : `-${txt}`;
}

function formatCheckpointDeltaLine(prevCp, curCp, tickHz, p) {
  const dScore = curCp.score - prevCp.score;
  const dShield = curCp.shield - prevCp.shield;
  const dKills = curCp.runStats.enemiesKilled - prevCp.runStats.enemiesKilled;
  const dSpawn = curCp.runStats.enemiesSpawned - prevCp.runStats.enemiesSpawned;
  const dRings = curCp.runStats.ringsCollected - prevCp.runStats.ringsCollected;
  const dBombs = curCp.bombs - prevCp.bombs;
  const dSec = Math.max(0, (curCp.tick - prevCp.tick) / (tickHz || 60));
  const shieldCol = dShield >= 0 ? p.green : p.red;
  return `  ${p.yellow(`Δ S${prevCp.sector} → S${curCp.sector}`)} ${p.dim(`(+${dSec.toFixed(1)}s)`)} : Score ${p.bold(fmtSigned(dScore))} | Shield ${shieldCol(fmtSigned(dShield, 1))} | Kills ${fmtSigned(dKills)}/${dSpawn} | Rings ${fmtSigned(dRings)} | Bombs ${fmtSigned(dBombs)}`;
}

function formatCheckpointHexPanelLines(cp, p) {
  if (!cp || cp.error || typeof cp.hexBlocks !== 'function') return [];
  const blocks = cp.hexBlocks();
  if (blocks.length === 0) return [];
  const out = [
    '',
    `${p.yellow('┌─')} ${p.bold(`Hexdump 192 o — ${cp.sectorName} (S${cp.sector})`)} ${p.dim('(format 0xC1 · 4 blocs Kaitai)')}`,
  ];
  for (let b = 0; b < blocks.length; b++) {
    const blk = blocks[b];
    const isLastBlk = b === blocks.length - 1;
    out.push(
      `${p.yellow('│')}  ${p.bold(p.cyan(`${blk.name}`))} ${p.dim(`[${blk.startHex}..${blk.endHex}] (${blk.size} o)`)}`
    );
    for (let r = 0; r < blk.rows.length; r++) {
      const row = blk.rows[r];
      const edge = isLastBlk && r === blk.rows.length - 1 ? p.yellow('└') : p.yellow('│');
      out.push(`${edge}    ${p.dim(row.offsetHex)}: ${row.hex}`);
    }
  }
  return out;
}

function formatSingleCheckpointBlock(cp, isSel, p) {
  const marker = isSel ? `${p.inverse(p.bold(' ▶ '))} ` : '    ';
  if (cp.error) {
    return [`${marker}${p.bold(`Secteur S${cp.sector}`)} — ${p.red(`Erreur décodage : ${cp.error}`)}`];
  }
  const rs = cp.runStats;
  const partsStr = cp.parts.map((pt) => formatPartHp(pt, p)).join(' · ');
  const detStr = cp.detachedParts.length > 0 ? p.red(cp.detachedParts.join(', ')) : p.green('aucune');
  const title = isSel
    ? p.inverse(p.bold(` ${cp.sectorName} (S${cp.sector}) `))
    : p.bold(p.cyan(`${cp.sectorName} (S${cp.sector})`));
  const shieldCol = cp.shield < 35 ? p.red : cp.shield < 65 ? p.yellow : p.green;
  const shieldBar = renderGauge(cp.shield, 100, p, shieldCol);
  const boostBar = renderGauge(cp.boost, 100, p, p.cyan);
  return [
    '',
    `${marker}${title} @ ${p.bold(cp.timestamp)} (tick=${cp.tick}, FSM=${p.yellow(cp.fsmState)})`,
    `    ├─ Jauges   : Shield ${shieldBar} ${shieldCol(cp.shield.toFixed(1))} ${p.dim(`(min ${cp.minShield})`)} | Boost ${boostBar} ${cp.boost.toFixed(0)}`,
    `    ├─ Vaisseau : Score=${p.bold(cp.score)} | Bombs=${p.magenta(cp.bombs)} | Weapon=Tier ${cp.weaponTier}`,
    `    ├─ Segments : ${partsStr}`,
    `    ├─ Détachés : ${detStr} (mask=0x${cp.detachedMask.toString(16).padStart(2, '0')})`,
    `    ├─ RunStats : kills=${rs.enemiesKilled}/${rs.enemiesSpawned} (${fmtPct(rs.killPct)}) | rings=${rs.ringsCollected}/${rs.ringsSpawned} (${fmtPct(rs.ringPct)}) | barbettes=${rs.barbettesDestroyed} | gens=${rs.gensDestroyed} | bosses=${rs.bossesDefeated} | deaths=${rs.deaths}`,
    `    ├─ BGM      : track=${p.magenta(cp.bgm.trackKey || 'none')} (${cp.bgm.playing ? 'playing' : 'paused'}${cp.bgm.isBoss ? ', boss' : ''}) | xfade=${cp.bgm.xfadeDurMs}ms (rem ${cp.bgm.xfadeRemSec.toFixed(2)}s) | simTime=${cp.bgm.simTime.toFixed(2)}s`,
    `    └─ PRNG     : rng=${cp.prng.rngHex} | vfxRng=${cp.prng.vfxRngHex} | scrollZ=${cp.kinematics.worldScrollZ.toFixed(1)} | speed=${cp.kinematics.worldSpeed.toFixed(1)}`,
  ];
}

function buildCheckpointLines(analysis, { color = false, selectedSector = null, showCpHex = false } = {}) {
  const p = createPalette(color);
  const cps = analysis.checkpoints;
  const lines = [p.bold(p.cyan(`Checkpoints État Moteur 192 o (${cps.length} · format 0xC1)`))];
  if (cps.length === 0) {
    lines.push(
      `└─ ${p.dim('Aucun mini-checkpoint 192 o dans ce replay.')}`,
      `   ${p.dim('Capturés automatiquement aux frontières S1 -> S2 et S2 -> S3.')}`
    );
    return lines;
  }

  let prevValid = null;
  let activeCp = null;
  for (const cp of cps) {
    const isSel = Number(selectedSector) === cp.sector;
    if (isSel) activeCp = cp;
    if (!cp.error && prevValid) {
      lines.push('', formatCheckpointDeltaLine(prevValid, cp, analysis.header.tickHz, p));
    }
    lines.push(...formatSingleCheckpointBlock(cp, isSel, p));
    if (!cp.error) prevValid = cp;
  }
  if (showCpHex) {
    lines.push(...formatCheckpointHexPanelLines(activeCp || cps[0], p));
  }
  return lines;
}

/** Renders TUI Tab [3]: Full decoded inline 192 B sector checkpoints (gauges, inter-sector delta, optional 192 B hex). */
export function renderCheckpointsView(
  analysis,
  { color = false, selectedSector = null, scrollOffset = 0, viewportLines = null, showCpHex = false } = {}
) {
  const lines = buildCheckpointLines(analysis, { color, selectedSector, showCpHex });
  if (!viewportLines || lines.length <= viewportLines) return lines.join('\n');
  const p = createPalette(color);
  const maxOff = Math.max(0, lines.length - viewportLines + 1);
  const off = Math.max(0, Math.min(scrollOffset, maxOff));
  const slice = lines.slice(off, off + viewportLines - 1);
  slice.push(p.dim(`  Scroll ↑/↓/PgUp/PgDn : lignes ${off + 1}..${off + slice.length}/${lines.length}`));
  return slice.join('\n');
}

function fmtShortCount(val, unit) {
  if (unit === 'o') {
    if (val >= 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(1)} Mio`;
    if (val >= 1024) return `${(val / 1024).toFixed(1)} Ko`;
    return `${val} o`;
  }
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M ${unit}`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}k ${unit}`;
  return `${val} ${unit}`;
}

function formatAnatomyTableRow(sec, isSel, p) {
  const prefix = isSel ? `${p.inverse(p.bold(' ▶ '))} ` : '    ';
  const name = sec.name.padEnd(7);
  const raw = String(sec.rawBytes).padStart(6);
  const def = String(sec.deflateBytes).padStart(6);
  const ratio = `${sec.ratio >= 100 ? sec.ratio.toFixed(0) : sec.ratio.toFixed(1)}×`.padStart(6);
  const bar = renderGauge(sec.deflateSharePct, 100, p, p.cyan);
  const share = `${sec.deflateSharePct.toFixed(1)}%`.padStart(5);
  const entCol = sec.entropy < 1 ? p.green : sec.entropy < 4 ? p.yellow : p.red;
  const ent = entCol(sec.entropy.toFixed(2).padStart(4));
  const zero = `${sec.zeroPct.toFixed(1)}%`.padStart(5);
  const rle = (sec.avgRunLen >= 100 ? sec.avgRunLen.toFixed(0) : sec.avgRunLen.toFixed(1)).padStart(5);
  const uniq = `${String(sec.uniqueBytes).padStart(3)}/256`;
  const line = `${prefix}${p.bold(name)} ${raw} ${def} ${ratio}  ${bar} ${share}  ${ent}  ${zero} ${rle}  ${uniq}`;
  return isSel ? p.bold(line) : line;
}

function formatAnatomyDetailLines(sec, p) {
  if (!sec) return [];
  const topStr =
    sec.topBytes.length > 0
      ? sec.topBytes.map((b) => `${p.cyan(`0x${b.hex}`)}:${b.pct.toFixed(1)}%`).join('  ')
      : p.dim('(vide)');
  const lzNote =
    sec.deflateBytes > 0 && sec.shannonBytes > 0
      ? ` (LZ77 ${(sec.shannonBytes / sec.deflateBytes).toFixed(2)}× vs ordre-0)`
      : '';
  return [
    `${p.yellow('┌─')} ${p.bold(`Profil plan "${sec.name}"`)} ${p.dim(`@${sec.offsetHex}..@${sec.endOffsetHex} · ${sec.rawBytes} o brut -> ${sec.deflateBytes} o DEFLATE`)}`,
    `${p.yellow('│')}  Shannon : ${sec.entropy.toFixed(3)} bits/o (plancher ${sec.shannonBytes.toFixed(1)} o${lzNote}) | uniq=${sec.uniqueBytes}/256`,
    `${p.yellow('│')}  Top-5   : ${topStr}`,
    `${p.yellow('└')}  Hex[0..]: ${sec.sampleHex || p.dim('(vide)')}`,
  ];
}

function fmtAbVerdict(ratio, savedPct, p) {
  if (ratio >= 1.02) return p.green(`${ratio.toFixed(2)}× plus compact (-${savedPct.toFixed(1)}%)`);
  if (ratio <= 0.98) return p.yellow(`${ratio.toFixed(2)}× (+${Math.abs(savedPct).toFixed(1)}% vs AoS)`);
  return p.cyan(`${ratio.toFixed(2)}× (~identique)`);
}

function formatAnatomyFooterBlocks(anat, p) {
  const cmp = anat.soaVsAos;
  const lines = [
    '',
    p.bold(p.cyan('Preuve A/B Live : IBR2 SoA+Delta vs AoS Naïf (sans delta)')),
    `  ├─ Fichier gzip  : ${p.bold(`${cmp.soaGzipBytes} o`)} (IBR2) vs ${cmp.aosGzipBytes} o (AoS) → ${fmtAbVerdict(cmp.fileGainRatio, cmp.fileSavedPct, p)}`,
    `  └─ Colonnes SoA  : ${p.bold(`${cmp.soaColsDeflate} o`)} (SoA+Δ) vs ${cmp.aosColsDeflate} o (AoS) → ${fmtAbVerdict(cmp.colsGainRatio, cmp.colsSavedPct, p)}`,
    '',
    p.bold(p.cyan('Marges Normatives SSOT & Stockage localStorage')),
  ];
  for (let i = 0; i < anat.budgets.length; i++) {
    const b = anat.budgets[i];
    const col = b.pct > 80 ? p.red : b.pct > 50 ? p.yellow : p.green;
    const bar = renderGauge(b.pct, 100, p, col);
    const branch = i === anat.budgets.length - 1 ? '└─' : '├─';
    lines.push(
      `  ${branch} ${b.label.padEnd(20)} ${bar} ${col(`${b.pct.toFixed(2)}%`.padStart(6))}  ${p.dim(`(${fmtShortCount(b.used, b.unit)} / ${fmtShortCount(b.max, b.unit)})`)}`
    );
  }
  return lines;
}

/** Renders TUI Tab [4]: Binary & Compression Anatomy (per-plane DEFLATE, Shannon H, SoA vs AoS A/B, SSOT limits). */
export function renderAnatomyView(
  analysis,
  {
    color = false,
    cursor = 0,
    scrollOffset = 0,
    viewportLines = null,
    interactive = false,
    showDetail = false,
  } = {}
) {
  const p = createPalette(color);
  const anat = typeof analysis.getBinaryAnatomy === 'function' ? analysis.getBinaryAnatomy() : null;
  if (!anat) {
    return `${p.bold(p.cyan('Anatomie Binaire & Compression'))}\n└─ ${p.dim('Payload brut indisponible pour cet audit.')}`;
  }
  const secs = anat.sections;
  const idx = Math.max(0, Math.min(cursor, secs.length - 1));
  const lines = [
    p.bold(
      p.cyan(
        `Anatomie Binaire & Compression (Σ DEFLATE = ${anat.totalDeflateBytes} o · ${analysis.header.totalTicks} ticks)`
      )
    ),
    p.dim('    Plan      Brut  Defl.  Ratio  Part DEFLATE       H(b/o)  0x00%   RLE    Uniq'),
  ];
  for (let i = 0; i < secs.length; i++) {
    lines.push(formatAnatomyTableRow(secs[i], interactive && i === idx, p));
  }
  if (interactive && showDetail) {
    lines.push(...formatAnatomyDetailLines(secs[idx], p));
  }
  lines.push(...formatAnatomyFooterBlocks(anat, p));

  if (!viewportLines || lines.length <= viewportLines) return lines.join('\n');
  const maxOff = Math.max(0, lines.length - viewportLines + 1);
  const off = Math.max(0, Math.min(scrollOffset, maxOff));
  const slice = lines.slice(off, off + viewportLines - 1);
  slice.push(p.dim(`  Scroll ↑/↓/PgUp/PgDn : lignes ${off + 1}..${off + slice.length}/${lines.length}`));
  return slice.join('\n');
}

function renderInteractiveTreeBody(analysis, state, { color, rawPath, cpFiles, viewportLines }) {
  const p = createPalette(color);
  const rows = buildOverviewRows(analysis, { color, rawPath, cpFiles });
  const actionable = getActionableIndices(rows);
  const actionPos = Math.max(0, Math.min(state.treeCursor || 0, Math.max(0, actionable.length - 1)));
  const focusedIdx = actionable.length > 0 ? actionable[actionPos] : 0;
  const total = rows.length;
  const pageLines = Math.max(6, viewportLines - (total > viewportLines ? 1 : 0));
  const { start, end } = computeScrollWindow(focusedIdx, total, pageLines);
  const out = [];
  for (let i = start; i < end; i++) {
    const isSel = actionable.length > 0 && i === focusedIdx;
    const prefix = isSel ? p.inverse(p.bold(' ▶ ')) + ' ' : rows[i].action ? p.dim(' · ') + ' ' : '    ';
    out.push(`${prefix}${isSel ? p.bold(rows[i].text) : rows[i].text}`);
  }
  if (total > pageLines) {
    out.push(
      p.dim(`  Vue ${start + 1}..${end}/${total} · ↑/↓ action (${actionPos + 1}/${actionable.length}) · PgUp/PgDn`)
    );
  }
  return { body: out.join('\n'), focusedRow: rows[focusedIdx] || null };
}

function renderTab2ContextHint(analysis, state) {
  const { events } = getFilteredTimeline(analysis, state.filterIdx || 0);
  const ev = events[state.timelineCursor ?? 0];
  const hexState = state.showTickHex ? 'masquer Hex SoA' : 'inspecter Hex SoA du tick';
  if (ev?.type === 'SECTOR_BOUNDARY') {
    return `[Enter] Aller au Checkpoint · [h] ${hexState} · [f] Filtre`;
  }
  return `[Enter / h] ${hexState} · [f] Filtre · [k] Ouvrir ksv`;
}

function fitFooterText(cpLabel, cols) {
  const full = `[←/→] Onglets  [↑/↓/Pg] Nav  [Enter] Action  [k] ksv  [c] CP(${cpLabel})  [q] Quitter`;
  if (full.length <= cols) return full;
  return `[←/→] Onglets [↑/↓/Pg] [Enter] [k/c] ksv [q] Quit`;
}

function skipAnsiSeq(str, start) {
  let j = start + 2;
  while (j < str.length && (str.charCodeAt(j) < 0x40 || str.charCodeAt(j) > 0x7e)) j++;
  return j < str.length ? j + 1 : str.length;
}

/** Truncates an ANSI-styled line to at most `maxCols` visible columns (zero terminal wrap). */
export function truncateAnsi(line, maxCols) {
  let vis = 0;
  let i = 0;
  let hasAnsi = false;
  while (i < line.length) {
    if (line.charCodeAt(i) === 0x1b && line[i + 1] === '[') {
      hasAnsi = true;
      i = skipAnsiSeq(line, i);
      continue;
    }
    const step = line.codePointAt(i) > 0xffff ? 2 : 1;
    if (vis + 1 >= maxCols) return `${line.slice(0, i)}…${hasAnsi ? ANSI.reset : ''}`;
    vis++;
    i += step;
  }
  return line;
}

/** Renders a full TUI frame (pinned header tabs + exact viewport-fitted body + hint + footer, 0 scroll-off). */
export function renderTuiFrame(analysis, state, { color = true, rawPath = '', cpFiles = {} } = {}) {
  const p = createPalette(color);
  const cols = Math.max(60, state.cols || 80);
  const width = Math.min(120, cols);
  const rows = Math.max(16, state.rows || 28);
  const chromeLines = 5; // tabBar + topSep + statusLine + botSep + footer (no trailing \n!)
  const viewportLines = Math.max(8, rows - chromeLines);
  const tabs = [
    { id: 1, label: '1 Synthèse' },
    { id: 2, label: '2 Timeline' },
    { id: 3, label: `3 Checkpoints (${analysis.checkpoints.length})` },
    { id: 4, label: '4 Anatomie Binaire' },
  ];
  const tabBar = truncateAnsi(
    `${p.dim('◀')} ` +
      tabs.map((t) => (t.id === state.tab ? p.inverse(p.bold(` ${t.label} `)) : p.dim(` ${t.label} `))).join(' ') +
      ` ${p.dim('▶')}`,
    cols
  );

  let body = '';
  let contextHint = '';
  if (state.tab === 2) {
    // Sparklines header(1) + 6 rows + ruler(1) + filterBar(1) + timelineHeader(1) + pageLine(1) = 11 fixed rows
    const listPage = Math.max(3, viewportLines - 11);
    body = renderTimelineView(analysis, {
      color,
      cursor: state.timelineCursor ?? state.scrollOffset ?? 0,
      pageSize: listPage,
      filterIdx: state.filterIdx || 0,
      interactive: true,
      showTickHex: Boolean(state.showTickHex),
    });
    contextHint = renderTab2ContextHint(analysis, state);
  } else if (state.tab === 3) {
    body = renderCheckpointsView(analysis, {
      color,
      selectedSector: state.selectedSector,
      scrollOffset: state.cpScroll || 0,
      viewportLines,
      showCpHex: Boolean(state.showCpHex),
    });
    const hexHint = state.showCpHex ? 'masquer Hex 192 o' : 'afficher Hex 192 o (4 blocs)';
    contextHint = state.selectedSector
      ? `[Enter / c] Ouvrir ksv S${state.selectedSector} · [h] ${hexHint} · [↑/↓] Secteur / Scroll`
      : '';
  } else if (state.tab === 4) {
    body = renderAnatomyView(analysis, {
      color,
      cursor: state.anatomyCursor || 0,
      scrollOffset: state.anatomyScroll || 0,
      viewportLines,
      interactive: true,
      showDetail: Boolean(state.showAnatomyDetail),
    });
    const detHint = state.showAnatomyDetail ? 'masquer profil plan' : 'profil plan (offsets + Top-5 + hex)';
    contextHint = `[Enter / h] ${detHint} · [↑/↓] Plan · [PgUp/PgDn] Scroll · [k] ksv`;
  } else {
    const res = renderInteractiveTreeBody(analysis, state, { color, rawPath, cpFiles, viewportLines });
    body = res.body;
    contextHint = res.focusedRow?.action?.hint || '';
  }

  const bodyFitted = body
    .split('\n')
    .slice(0, viewportLines)
    .map((l) => truncateAnsi(l, cols))
    .join('\n');
  const cpLabel = state.selectedSector ? `S${state.selectedSector}` : '—';
  const sep = p.dim('─'.repeat(width));
  const statusLine = truncateAnsi(p.yellow(`▸ ${state.status || contextHint || 'Prêt'}`), cols);
  const footer = truncateAnsi(p.dim(fitFooterText(cpLabel, cols)), cols);
  return `${tabBar}\n${sep}\n${bodyFitted}\n${statusLine}\n${sep}\n${footer}`;
}

function getAvailableSectors(analysis, cpFiles) {
  const keys = Object.keys(cpFiles || {}).sort((a, b) => Number(a) - Number(b));
  if (keys.length > 0) return keys;
  return analysis.checkpoints.filter((c) => !c.error).map((c) => String(c.sector));
}

function cycleSector(sectors, current, delta = 1) {
  if (sectors.length === 0) return '';
  const idx = Math.max(0, sectors.indexOf(String(current)));
  return sectors[(idx + delta + sectors.length) % sectors.length];
}

function resolveNavDelta(key, pageStep) {
  if (key === '\x1b[A' || key === '\x1bOA') return -1;
  if (key === '\x1b[B' || key === '\x1bOB' || key === 'j') return 1;
  if (key === '\x1b[5~' || key === '\x1b[5;2~' || key === 'b') return -pageStep;
  if (key === '\x1b[6~' || key === '\x1b[6;2~' || key === ' ') return pageStep;
  if (key === '\x1b[H' || key === '\x1bOH' || key === '\x1b[1~' || key === 'g') return -Infinity;
  if (key === '\x1b[F' || key === '\x1bOF' || key === '\x1b[4~' || key === 'G') return Infinity;
  return 0;
}

function clampCursor(cur, delta, maxIdx) {
  if (maxIdx <= 0) return 0;
  if (delta === -Infinity) return 0;
  if (delta === Infinity) return maxIdx;
  return Math.max(0, Math.min(maxIdx, cur + delta));
}

function applyAnatomyNav(delta, state, analysis) {
  const anat = typeof analysis.getBinaryAnatomy === 'function' ? analysis.getBinaryAnatomy() : null;
  const secCount = anat?.sections?.length || 10;
  if (Math.abs(delta) === 1) {
    state.anatomyCursor = clampCursor(state.anatomyCursor || 0, delta, secCount - 1);
    return;
  }
  const maxScroll = Math.max(0, secCount + 16 - Math.max(8, (state.rows || 28) - 6));
  state.anatomyScroll = clampCursor(state.anatomyScroll || 0, delta, maxScroll);
}

function applyVerticalNav(delta, state, analysis, sectors, rawPath, cpFiles) {
  if (state.tab === 1) {
    const actionable = getActionableIndices(buildOverviewRows(analysis, { color: false, rawPath, cpFiles }));
    const step = Math.abs(delta) > 1 && Number.isFinite(delta) ? Math.sign(delta) * 3 : delta;
    state.treeCursor = clampCursor(state.treeCursor, step, actionable.length - 1);
    return;
  }
  if (state.tab === 2) {
    const { events } = getFilteredTimeline(analysis, state.filterIdx);
    state.timelineCursor = clampCursor(state.timelineCursor, delta, events.length - 1);
    state.scrollOffset = state.timelineCursor;
    return;
  }
  if (state.tab === 4) {
    applyAnatomyNav(delta, state, analysis);
    return;
  }
  if (sectors.length > 1 && Math.abs(delta) === 1 && !state.showCpHex) {
    state.selectedSector = cycleSector(sectors, state.selectedSector, delta);
    state.status = `Checkpoint actif : S${state.selectedSector}`;
  }
  const cpLines = buildCheckpointLines(analysis, {
    color: false,
    selectedSector: state.selectedSector,
    showCpHex: Boolean(state.showCpHex),
  });
  const maxScroll = Math.max(0, cpLines.length - Math.max(8, (state.rows || 28) - 6));
  state.cpScroll = clampCursor(state.cpScroll, delta, maxScroll);
}

function applyTreeEnterAction(state, analysis, rawPath, cpFiles) {
  const rows = buildOverviewRows(analysis, { color: false, rawPath, cpFiles });
  const actionable = getActionableIndices(rows);
  const idx = actionable[Math.max(0, Math.min(state.treeCursor || 0, actionable.length - 1))];
  const act = rows[idx]?.action;
  if (!act) return 'redraw';
  if (act.type === 'pivot-ksv') return 'pivot-ksv';
  if (act.type === 'goto-tab') {
    state.tab = act.tab;
    state.status = '';
    return 'redraw';
  }
  if (act.type === 'goto-cp') {
    state.tab = 3;
    state.selectedSector = act.sector;
    state.cpScroll = 0;
    state.status = `Checkpoint S${act.sector} sélectionné (Enter ou [c] → ksv)`;
  }
  return 'redraw';
}

function applyEnterAction(state, analysis, sectors, rawPath, cpFiles) {
  if (state.tab === 1) return applyTreeEnterAction(state, analysis, rawPath, cpFiles);
  if (state.tab === 2) {
    const { events } = getFilteredTimeline(analysis, state.filterIdx);
    const ev = events[state.timelineCursor];
    if (ev?.type === 'SECTOR_BOUNDARY') {
      const m = ev.label.match(/-> S(\d+)/);
      if (m && sectors.includes(m[1])) state.selectedSector = m[1];
      state.tab = 3;
      state.cpScroll = 0;
      return 'redraw';
    }
    state.showTickHex = !state.showTickHex;
    state.status = state.showTickHex ? 'Inspecteur Hex SoA activé (↑/↓ met à jour en direct)' : '';
    return 'redraw';
  }
  if (state.tab === 4) {
    state.showAnatomyDetail = !state.showAnatomyDetail;
    state.status = state.showAnatomyDetail ? 'Profil plan activé (↑/↓ change de colonne)' : '';
    return 'redraw';
  }
  return 'pivot-cp';
}

const TAB_KEYS = Object.freeze({ 1: 1, 2: 2, 3: 3, 4: 4 });
const TAB_COUNT = 4;

function applyHorizontalTabKey(key, state) {
  if (TAB_KEYS[key]) {
    state.tab = TAB_KEYS[key];
    state.status = '';
    return true;
  }
  if (key === '\x1b[C' || key === '\x1bOC' || key === '\t') {
    state.tab = (state.tab % TAB_COUNT) + 1;
    state.status = '';
    return true;
  }
  if (key === '\x1b[D' || key === '\x1bOD' || key === '\x1b[Z') {
    state.tab = ((state.tab + TAB_COUNT - 2) % TAB_COUNT) + 1;
    state.status = '';
    return true;
  }
  return false;
}

const HEX_TOGGLE_BY_TAB = Object.freeze({
  2: { field: 'showTickHex', onMsg: () => 'Octets bruts SoA activés (↑/↓ met à jour en direct)' },
  3: {
    field: 'showCpHex',
    onMsg: (st) => `Hexdump 192 o (S${st.selectedSector || '?'}) — ↑/↓/PgUp/PgDn pour défiler`,
    after: (st, on) => {
      st.cpScroll = on ? 999 : 0;
    },
  },
  4: { field: 'showAnatomyDetail', onMsg: () => 'Profil plan activé (↑/↓ change de colonne)' },
});

function applyHexToggleKey(lower, state) {
  const cfg = HEX_TOGGLE_BY_TAB[state.tab];
  if (!cfg) return 'noop';
  const next = lower === '\x1b' ? false : !state[cfg.field];
  state[cfg.field] = next;
  cfg.after?.(state, next);
  state.status = next ? cfg.onMsg(state) : '';
  return 'redraw';
}

function applyShortcutKey(lower, state, sectors, callbacks) {
  if (lower === 'f' && state.tab === 2) {
    state.filterIdx = (state.filterIdx + 1) % TIMELINE_FILTERS.length;
    state.timelineCursor = 0;
    state.scrollOffset = 0;
    state.status = `Filtre Timeline : ${TIMELINE_FILTERS[state.filterIdx].label}`;
    return 'redraw';
  }
  if (lower === 'h' || lower === '\x1b') return applyHexToggleKey(lower, state);
  if (lower === 's') {
    if (sectors.length > 1) {
      state.selectedSector = cycleSector(sectors, state.selectedSector, 1);
      state.status = `Checkpoint actif : S${state.selectedSector}`;
    }
    return 'redraw';
  }
  if (lower === 'k') return callbacks.onPivotKsv ? 'pivot-ksv' : 'redraw';
  if (lower === 'c') return 'pivot-cp';
  return 'noop';
}

function applyKeyAction(key, state, analysis, sectors, callbacks, { rawPath, cpFiles }) {
  const lower = key.length === 1 ? key.toLowerCase() : key;
  if (lower === 'q' || key === '\x03') return 'quit';
  if (applyHorizontalTabKey(key, state)) return 'redraw';

  const delta = resolveNavDelta(key, Math.max(4, state.pageSize));
  if (delta !== 0) {
    state.status = '';
    applyVerticalNav(delta, state, analysis, sectors, rawPath, cpFiles);
    return 'redraw';
  }
  if (key === '\r' || key === '\n') return applyEnterAction(state, analysis, sectors, rawPath, cpFiles);
  return applyShortcutKey(lower, state, sectors, callbacks);
}

/** Runs the interactive zero-dep rawMode TTY TUI with full arrow/PgUp/PgDn/Enter nav and instant `ksv` pivots. */
export function runInteractiveTui(
  analysis,
  {
    stdin = process.stdin,
    stdout = process.stdout,
    env = process.env,
    rawPath = '',
    cpFiles = {},
    initialSector = '',
    onPivotKsv = null,
    onPivotCheckpoint = null,
  } = {}
) {
  const color = shouldUseColor({ isTTY: Boolean(stdout.isTTY), env });
  const sectors = getAvailableSectors(analysis, cpFiles);
  const syncDimensions = (st) => {
    st.rows = stdout.rows || 28;
    st.cols = stdout.columns || 80;
    st.pageSize = Math.max(5, st.rows - 16);
  };
  const state = {
    tab: 1,
    treeCursor: 0,
    timelineCursor: 0,
    scrollOffset: 0,
    cpScroll: 0,
    anatomyCursor: 0,
    anatomyScroll: 0,
    filterIdx: 0,
    showTickHex: false,
    showCpHex: false,
    showAnatomyDetail: false,
    rows: 28,
    cols: 80,
    pageSize: 12,
    selectedSector:
      initialSector && sectors.includes(String(initialSector)) ? String(initialSector) : sectors[0] || '',
    status: '',
  };
  syncDimensions(state);

  let rawActive = false;
  let altActive = false;
  const enterTuiMode = () => {
    if (!altActive) {
      stdout.write(ALT_SCREEN_ENTER);
      altActive = true;
    }
    if (typeof stdin.setRawMode === 'function' && !rawActive) {
      stdin.setRawMode(true);
      rawActive = true;
    }
    stdin.resume?.();
  };

  const leaveTuiMode = () => {
    if (typeof stdin.setRawMode === 'function' && rawActive) {
      try {
        stdin.setRawMode(false);
      } catch {
        // Ignore if stream already closed.
      }
      rawActive = false;
    }
    if (altActive) {
      stdout.write(ALT_SCREEN_EXIT);
      altActive = false;
    }
  };

  const draw = () => {
    stdout.write(CLEAR_HOME + renderTuiFrame(analysis, state, { color, rawPath, cpFiles }));
  };

  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      stdin.off?.('data', onData);
      stdout.off?.('resize', onResize);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      leaveTuiMode();
      stdin.pause?.();
      resolve(state);
    };

    const onSignal = () => cleanup();
    const onResize = () => {
      syncDimensions(state);
      draw();
    };

    const runPivot = (fn, label) => {
      stdin.off?.('data', onData);
      leaveTuiMode();
      let result = null;
      try {
        result = fn();
      } catch (err) {
        result = { ok: false, message: err?.message || String(err) };
      }
      enterTuiMode();
      stdin.on?.('data', onData);
      state.status = result?.message || `Retour depuis ${label}`;
      draw();
    };

    const onData = (chunk) => {
      let dirty = false;
      for (const key of parseKeyTokens(chunk)) {
        const action = applyKeyAction(key, state, analysis, sectors, { onPivotKsv }, { rawPath, cpFiles });
        if (action === 'quit') return cleanup();
        if (action === 'pivot-ksv') {
          runPivot(() => onPivotKsv(), 'ksv (IBR2)');
          return;
        }
        if (action === 'pivot-cp') {
          if (!state.selectedSector || !onPivotCheckpoint) {
            state.status = 'Aucun checkpoint 192 o disponible dans ce replay (frontières S1 -> S2 / S2 -> S3).';
            dirty = true;
            continue;
          }
          runPivot(() => onPivotCheckpoint(state.selectedSector), `ksv (checkpoint S${state.selectedSector})`);
          return;
        }
        if (action === 'redraw') dirty = true;
      }
      if (dirty) draw();
    };

    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    stdout.on?.('resize', onResize);
    enterTuiMode();
    stdin.on?.('data', onData);
    draw();
  });
}
