<?php
/** Telemetry dashboard view powered by self-hosted Web Awesome 3.15 (zero SQL, strict CSP). */
$fpsDot = static fn(float $fps): string => $fps <= 0 ? 'dot-muted' : ($fps >= 55 ? 'dot-ok' : ($fps >= 40 ? 'dot-warn' : 'dot-err'));
$outcomeChip = static fn(string $o): string => $o === 'VICTORY' ? 'chip-ok' : ($o === 'GAME_OVER' ? 'chip-warn' : 'chip-mut');

$fromRow = $totalSessions > 0 ? ($offset + 1) : 0;
$toRow = min($totalSessions, $offset + count($pagedSessions));
$rFromRow = $totalReplays > 0 ? ($replayOffset + 1) : 0;
$rToRow = min($totalReplays, $replayOffset + count($pagedReplays));
$pageUrl = static fn(int $p): string => '?' . http_build_query($filterParams + ['page' => (string) $p]);
$replayPageUrl = static fn(int $p): string => '?' . http_build_query($replayFilterParams + ['r_page' => (string) $p]) . '#replays';
$daysUrl = static fn(int $d): string => $activeTab === 'replays'
    ? ('?' . http_build_query(array_merge($replayFilterParams, ['days' => (string) $d, 'r_page' => '1'])) . '#replays')
    : ('?' . http_build_query(array_merge($filterParams, ['days' => (string) $d, 'page' => '1'], $activeTab !== '' ? ['tab' => $activeTab] : [])) . ($activeTab !== '' ? ('#' . $activeTab) : ''));
$hwModeUrl = static fn(bool $split): string => '?' . http_build_query(array_filter(array_merge($filterParams, ['tab' => 'hardware', 'hw_split' => $split ? '1' : '']), static fn($v): bool => $v !== '')) . '#hardware';
$errorsTabUrl = '?' . http_build_query(array_merge($filterParams, ['tab' => 'errors'])) . '#errors';
$fsmSubParts = [];
if ($fsmAnomSessionsCount > 0) $fsmSubParts[] = $fsmAnomSessionsCount . ' FSM sess';
if ($fsmReplaysTotal > 0) $fsmSubParts[] = $fsmReplaysTotal . ' FSM rep';
$sessionsOnlyHidden = in_array($activeTab, ['builds', 'hardware', 'errors'], true);
$replayResetUrl = '?' . http_build_query(['days' => (string) $days, 'tab' => 'replays']) . '#replays';
$replayDiskPct = $replayQuotas['maxTotalBytes'] > 0 ? min(100.0, ($replayStats['unique_bytes'] / $replayQuotas['maxTotalBytes']) * 100.0) : 0.0;
$replayOutcomeChoices = array_values(array_unique(array_merge(['VICTORY', 'GAME_OVER'], $replayOptions['outcomes'])));
$hasSecondaryFilters = $refFilter !== '' || $commitFilter !== '' || $presetFilter !== '' || $perPage !== 20;

$renderSelect = static function (string $name, string $val, array $opts, string $aria, string $cls = 'filter-select', string $extraAttr = ''): void {
    echo '<wa-select class="' . ib_h($cls) . '" name="' . ib_h($name) . '" size="s" value="' . ib_h($val) . '" data-auto-submit="1" aria-label="' . ib_h($aria) . '"' . $extraAttr . '>';
    foreach ($opts as $k => $lbl) {
        $ks = (string) $k;
        echo '<wa-option value="' . ib_h($ks) . '"' . ($val === $ks ? ' selected' : '') . '>' . ib_h((string) $lbl) . '</wa-option>';
    }
    echo '</wa-select>';
};
$renderEmpty = static function (int $cols, string $msg): void {
    echo '<tr><td colspan="' . $cols . '" class="empty-cell"><wa-callout variant="neutral" size="s">' . ib_h($msg) . '</wa-callout></td></tr>';
};
$renderFps = static function (float $fps) use ($fpsDot): void {
    echo '<span class="dot ' . $fpsDot($fps) . '"></span>' . ($fps > 0 ? number_format($fps, 1) : '—');
};
$renderPager = static function (int $cur, int $totalPages, int $from, int $to, int $total, callable $urlFn, string $aria): void {
    if ($totalPages <= 1) return;
    $btn = static fn(string $lbl, ?string $href = null, bool $act = false): string =>
        '<wa-button size="s" variant="' . ($act ? 'brand' : 'neutral') . '" appearance="' . ($act ? 'filled' : 'outlined') . '"'
        . ($href !== null ? (' href="' . ib_h($href) . '"') : ' disabled') . '>' . $lbl . '</wa-button>';
    echo '<nav class="pager-bar" aria-label="' . ib_h($aria) . '"><div class="pager-info mono">Showing ' . $from . '&ndash;' . $to . ' of ' . $total . '</div><div class="pager-controls">';
    echo $btn('&larr; Prev', $cur > 1 ? $urlFn($cur - 1) : null);
    [$ws, $we] = [max(1, $cur - 2), min($totalPages, $cur + 2)];
    if ($ws > 1) echo $btn('1', $urlFn(1)) . ($ws > 2 ? '<span class="pager-ellipsis">&hellip;</span>' : '');
    for ($p = $ws; $p <= $we; $p++) echo $btn((string) $p, $urlFn($p), $p === $cur);
    if ($we < $totalPages) echo ($we < $totalPages - 1 ? '<span class="pager-ellipsis">&hellip;</span>' : '') . $btn((string) $totalPages, $urlFn($totalPages));
    echo $btn('Next &rarr;', $cur < $totalPages ? $urlFn($cur + 1) : null) . '</div></nav>';
};
$renderJsonRow = static function (
    string $rowId, int $cols, string $label, string $itemId, string $preId, array $payload,
    string $delAction, string $delField, string $delBtn, string $confirm, string $csrf,
    string $delAttr = '', string $warnText = '', string $cliId = '', string $cliCmd = ''
): void {
    echo '<tr id="' . ib_h($rowId) . '" class="detail-row" hidden><td colspan="' . $cols . '" class="detail-cell"><div class="detail-panel"><div class="json-actions"><div class="detail-meta">';
    echo '<strong>' . ib_h($label) . '</strong><code class="mono">' . ib_h($itemId) . '</code><wa-copy-button from="' . ib_h($preId) . '"></wa-copy-button>';
    if ($warnText !== '') echo '<span class="chip chip-warn">' . ib_h($warnText) . '</span>';
    echo '</div><form method="post" class="del-form" data-confirm="' . ib_h($confirm) . '"' . ($delAttr !== '' ? (' ' . $delAttr . '="' . ib_h($itemId) . '"') : '') . '>';
    echo '<input type="hidden" name="action" value="' . ib_h($delAction) . '"><input type="hidden" name="csrf" value="' . ib_h($csrf) . '"><input type="hidden" name="' . ib_h($delField) . '" value="' . ib_h($itemId) . '">';
    echo '<wa-button type="submit" size="s" variant="danger" appearance="outlined">' . ib_h($delBtn) . '</wa-button></form></div>';
    if ($cliCmd !== '') {
        echo '<div class="cli-hint"><span class="mut">CLI inspect:</span><code id="' . ib_h($cliId) . '" class="mono">' . ib_h($cliCmd) . '</code><wa-copy-button from="' . ib_h($cliId) . '"></wa-copy-button></div>';
    }
    echo '<pre id="' . ib_h($preId) . '" class="json-pre" data-json-highlight="1">' . ib_h((string) json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) . '</pre></div></td></tr>';
};

$mapOpts = static function (string $allLbl, array $vals, string $pfx = ''): array {
    $out = ['' => $allLbl];
    foreach ($vals as $v) $out[(string) $v] = $pfx . $v;
    return $out;
};
$perPageOpts = [];
foreach ($allowedPerPage as $pp) $perPageOpts[(string) $pp] = $pp . ' / page';
$rSimOpts = ['0' => 'All sim versions'];
foreach ($replayOptions['sim_versions'] as $sv) $rSimOpts[(string) (int) $sv] = ib_replay_sim_compat((int) $sv, IB_REPLAY_CURRENT_SIM_VERSION)['badge'];
?>
<!doctype html>
<html lang="en" class="wa-dark wa-theme-default">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23111114'/%3E%3Cpath d='M16 5l9 19-9-4-9 4z' fill='%23e4e4e7'/%3E%3C/svg%3E">
  <link rel="stylesheet" href="<?= ib_h($waCssUrl ?? '../vendor/webawesome/styles/webawesome.css') ?>">
  <link rel="stylesheet" href="<?= ib_h($dashCssUrl ?? 'assets/dashboard.css') ?>">
  <script type="module" src="<?= ib_h($dashJsUrl ?? 'assets/dashboard.js') ?>"></script>
</head>
<body>
<div class="wrap">
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true"></span><h1 class="dash-title">Iron Bastion</h1><span class="brand-sep">/</span><span class="brand-sub">Telemetry</span>
      <a class="chip cd-pill <?= ib_h($cdStatus['chipClass']) ?>" href="#cd" data-open-tab="cd" title="<?= ib_h($cdStatus['summary']) ?>"><span class="dot" aria-hidden="true"></span>CD RPi4: <?= ib_h($cdStatus['badgeLabel']) ?><?= $cdStatus['ageSec'] !== null ? (' &middot; ' . ib_h($cdStatus['ageHuman'])) : '' ?></a>
    </div>
    <div class="topbar-right">
      <nav class="seg-group" aria-label="Time window">
        <?php foreach ([1 => '24h', 7 => '7d', 30 => '30d', 0 => 'All'] as $dVal => $dLbl): ?>
          <a class="seg-btn<?= $days === $dVal ? ' is-active' : '' ?>" href="<?= ib_h($daysUrl($dVal)) ?>"><?= ib_h($dLbl) ?></a>
        <?php endforeach; ?>
      </nav>
      <div class="header-actions">
        <wa-button size="s" variant="neutral" appearance="outlined" href="?<?= ib_h($qsBase) ?>&amp;format=csv">CSV</wa-button>
        <wa-button size="s" variant="neutral" appearance="outlined" href="?<?= ib_h($qsBase) ?>&amp;format=json">JSON</wa-button>
        <form method="post" class="logout-form">
          <input type="hidden" name="action" value="logout"><input type="hidden" name="csrf" value="<?= ib_h($csrfToken) ?>">
          <wa-button type="submit" size="s" variant="neutral" appearance="outlined">Lock</wa-button>
        </form>
      </div>
    </div>
  </header>

  <section class="kpi-strip" aria-label="Summary metrics">
    <div class="kpi-cell"><div class="kpi-lbl">Sessions</div><div class="kpi-val mono"><?= (int) $kpis['totalSessions'] ?></div><div class="kpi-sub"><?= (int) $kpis['playSessions'] ?> played &middot; <?= (int) $kpis['mobileCount'] ?> mob<?php if ((int) ($kpis['tabletCount'] ?? 0) > 0): ?> / <?= (int) $kpis['tabletCount'] ?> tab<?php endif; ?> / <?= (int) $kpis['desktopCount'] ?> desk</div></div>
    <div class="kpi-cell"><div class="kpi-lbl">Median FPS</div><div class="kpi-val mono"><?php $renderFps((float) $kpis['medFps']); ?></div><div class="kpi-sub">1% Low med: <span class="mono"><?= $kpis['medLow1'] > 0 ? number_format($kpis['medLow1'], 1) : '—' ?></span></div></div>
    <div class="kpi-cell"><div class="kpi-lbl">Median Boot TTI</div><div class="kpi-val mono"><?= $kpis['medBoot'] > 0 ? number_format($kpis['medBoot'], 0) . ' ms' : '—' ?></div><div class="kpi-sub">menuRevealedMs</div></div>
    <div class="kpi-cell"><div class="kpi-lbl">Active Playtime</div><div class="kpi-val mono"><?= number_format($kpis['totalPlaySec'] / 60, 1) ?> min</div><div class="kpi-sub"><?= number_format($kpis['totalPlaySec'], 0) ?> s total</div></div>
    <a class="kpi-cell kpi-link" href="<?= ib_h($errorsTabUrl) ?>" data-open-tab="errors" title="Open runtime &amp; FSM errors breakdown"><div class="kpi-lbl">Error Sessions</div><div class="kpi-val mono<?= $hasAnyIssues ? ' val-err' : '' ?>"><?= $errSessionsCount ?></div><div class="kpi-sub">JS/WebGL<?= $fsmSubParts ? (' &middot; ' . ib_h(implode(' · ', $fsmSubParts)) . ' ⚠') : ' &middot; click to inspect' ?></div></a>
  </section>

  <wa-tab-group id="dash-tabs" class="dash-tabs"<?= $activeTab !== '' ? (' active="' . ib_h($activeTab) . '"') : '' ?>>
    <wa-tab slot="nav" panel="sessions">Sessions <span class="tab-count mono"><?= $totalSessions ?></span></wa-tab>
    <wa-tab slot="nav" panel="replays">Replays <span class="tab-count mono"><?= (int) $totalReplays ?></span></wa-tab>
    <wa-tab slot="nav" panel="errors">Errors <span class="tab-count mono<?= $anyIssueSessionsCount > 0 ? ' tab-count-err' : '' ?>" title="Distinct sessions with JS/WebGL or FSM anomalies"><?= $anyIssueSessionsCount ?></span><?php if ($fsmReplaysTotal > 0): ?><span class="tab-count mono tab-count-warn" title="Flagged FSM replays (ADR-0018)">+<?= $fsmReplaysTotal ?> rep</span><?php endif; ?></wa-tab>
    <wa-tab slot="nav" panel="builds">Builds <span class="tab-count mono"><?= count($versionGroups) ?></span></wa-tab>
    <wa-tab slot="nav" panel="hardware">Hardware <span class="tab-count mono"><?= count($hwGroups) ?></span></wa-tab>
    <wa-tab slot="nav" panel="cd">CD / RPi4 <span class="chip cd-tab-badge <?= ib_h($cdStatus['chipClass']) ?>"><?= ib_h($cdStatus['badgeLabel']) ?></span></wa-tab>

    <section id="sessions-filter-bar" class="filter-bar tab-filter-bar"<?= ($activeTab === 'replays' || $activeTab === 'cd') ? ' hidden' : '' ?>>
      <form method="get" id="filter-form" class="filter-form">
        <input type="hidden" name="days" value="<?= (int) $days ?>"><input type="hidden" name="page" value="1" id="filter-page-input"><input type="hidden" name="tab" value="<?= ib_h($activeTab) ?>" id="filter-tab-input"<?= ($activeTab === '' || $activeTab === 'sessions') ? ' disabled' : '' ?>><?php if ($hwSplit): ?><input type="hidden" name="hw_split" value="1" id="filter-hw-split-input"<?= $activeTab === 'hardware' ? '' : ' disabled' ?>><?php endif; ?>
        <div class="controls-row">
          <wa-input class="filter-search" name="q" size="s" value="<?= ib_h($searchQuery) ?>" placeholder="Search GPU, device, commit, ref, error…" with-clear data-auto-clear-submit="1" aria-label="Search sessions"></wa-input>
          <?php
            $sessOnlyAttr = ' data-sessions-only="1"' . ($sessionsOnlyHidden ? ' hidden' : '');
            $renderSelect('device', $deviceFilter, ['all' => 'All devices', 'mobile' => 'Mobile', 'tablet' => 'Tablet', 'desktop' => 'Desktop'], 'Device filter');
            $renderSelect('ver', $versionFilter, $mapOpts('All versions', $allVersions, 'v'), 'Game version filter');
            $renderSelect('outcome', $outcomeFilter, ['' => 'All outcomes', 'played' => 'Played only', 'VICTORY' => 'Victory', 'GAME_OVER' => 'Game Over', 'ATTRACT_ONLY' => 'Attract only'], 'Outcome filter');
            $renderSelect('errors', $errorsFilter, ['' => 'All health', 'only' => 'Errors only', 'clean' => 'Clean only'], 'Error filter');
            $renderSelect('sort', $sortKey, ['newest' => 'Newest', 'fps_asc' => 'Lowest FPS', 'fps_desc' => 'Highest FPS', 'spikes_desc' => 'Most spikes', 'play_desc' => 'Longest play', 'errors_desc' => 'Errors first'], 'Sort order', 'filter-select', $sessOnlyAttr);
          ?>
          <wa-button type="submit" size="s" variant="neutral" appearance="filled">Apply</wa-button>
          <?php if ($hasActiveFilters): ?><wa-button size="s" variant="neutral" appearance="plain" href="<?= ib_h($selfPath) ?>?reset=1" data-reset-prefs="1">Reset</wa-button><?php endif; ?>
        </div>
        <wa-details class="more-filters" appearance="plain" summary="More filters (ref, commit, preset<?= $sessionsOnlyHidden ? '' : ', page size' ?>)"<?= $hasSecondaryFilters ? ' open' : '' ?>>
          <div class="controls-row controls-secondary">
            <?php
              $renderSelect('ref', $refFilter, $mapOpts('All refs', $allRefs, '?ref='), 'Cohort ref filter');
              $renderSelect('commit', $commitFilter, $mapOpts('All commits', $allCommits), 'Commit filter');
              $renderSelect('preset', $presetFilter, $mapOpts('All presets', $allPresets), 'Preset filter');
              $renderSelect('per_page', (string) $perPage, $perPageOpts, 'Rows per page', 'filter-select filter-per-page', $sessOnlyAttr);
            ?>
          </div>
        </wa-details>
      </form>
    </section>

    <wa-tab-panel name="sessions">
      <div class="panel-surface">
        <div class="panel-hdr"><span class="panel-title">Recent Sessions</span><span class="pager-meta mono">Showing <?= (int) $fromRow ?>&ndash;<?= (int) $toRow ?> of <?= (int) $totalSessions ?> &middot; Page <?= (int) $page ?> / <?= (int) $totalPages ?></span></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Time (UTC)</th><th>Build</th><th>Device &amp; GPU</th><th>Preset</th><th class="num">FPS / 1% Low</th><th class="num">Boot</th><th class="num">Play / Score</th><th>Outcome</th><th class="num">Err</th><th></th></tr></thead>
            <tbody>
              <?php if (!$pagedSessions) $renderEmpty(10, 'No sessions match the active filters.'); ?>
              <?php foreach ($pagedSessions as $idx => $s):
                $fps = (float) ($s['fps_avg'] ?? 0);
                $low1 = (float) ($s['fps_low1'] ?? 0);
                $buckets = is_array($bDec = json_decode((string) ($s['buckets_json'] ?? '[]'), true)) ? $bDec : [];
                $bMax = max(1, ...(array_map('intval', $buckets) ?: [1]));
                $browserTag = trim(((string) $s['browser']) . ' ' . ((string) ($s['browser_version'] ?? '')));
                $osTag = trim(((string) $s['platform']) . ' ' . ((string) ($s['platform_version'] ?? '')) . ' ' . ((string) ($s['cpu_arch'] ?? '')));
                $deviceLabel = $s['device_model'] !== '' ? ($s['device_model'] . ' · ' . $browserTag) : trim($osTag . ' · ' . $browserTag);
                $envBits = array_filter([
                    $s['device_type'],
                    $s['ref'] !== '' ? '?ref=' . $s['ref'] : '',
                    !empty($s['net_type']) ? (string) $s['net_type'] . ($s['net_rtt_ms'] !== null ? (' ' . (int) $s['net_rtt_ms'] . 'ms') : '') : '',
                    isset($s['battery_pct']) ? 'bat ' . (int) $s['battery_pct'] . '%' . (!empty($s['battery_charging']) ? '+' : '') : '',
                    isset($s['js_heap_mb']) ? number_format((float) $s['js_heap_mb'], 0) . 'MB' : '',
                ]);
                $cfgBits = array_filter([(int) ($s['effective_msaa'] ?? 0) > 0 ? 'MSAA' . (int) $s['effective_msaa'] . 'x' : '', !empty($s['fxaa']) ? 'FXAA' : '', !empty($s['specular_aa']) ? 'SpecAA' : '', (string) ($s['bloom_mode'] ?? '')]);
                $errCount = (int) $s['js_errors'] + (int) $s['webgl_context_lost'];
                $outcome = (string) ($s['last_outcome'] ?? 'ATTRACT_ONLY');
                [$detailRowId, $histRowId] = ['sess-detail-' . (int) $idx, 'sess-hist-' . (int) $idx];
              ?>
              <tr>
                <td class="mono"><?= ib_h(substr((string) $s['last_seen_at'], 5, 11)) ?><br><span class="mut"><?= (int) $s['beacons'] ?>b &middot; <?= ib_h($s['last_reason']) ?></span></td>
                <td class="mono">
                  <?php if (!empty($s['app_version'])): ?>
                    <span class="chip">v<?= ib_h($s['app_version']) ?></span>
                    <?php if (!empty($s['git_sha'])): ?><br><a class="commit-link mut" href="?<?= ib_h(http_build_query(array_merge($filterParams, ['commit' => $s['git_sha'], 'page' => 1]))) ?>"><?= ib_h($s['git_sha']) ?></a><?php endif; ?>
                  <?php else: ?><span class="mut">—</span><?php endif; ?>
                </td>
                <td>
                  <span class="primary-txt"><?= ib_h($deviceLabel) ?></span><?php if (!empty($s['gpu_profile_id'])): ?><span class="chip chip-subtle"><?= ib_h($s['gpu_profile_id']) ?></span><?php endif; ?><br>
                  <span class="gpu mut" title="<?= ib_h($s['gpu_renderer']) ?>"><?= ib_h($s['gpu_renderer'] ?: 'N/A') ?></span><br><span class="mut"><?= ib_h(implode(' · ', $envBits)) ?></span>
                </td>
                <td class="mono">
                  <span class="primary-txt"><?= ib_h($s['preset_current']) ?></span> <span class="mut"><?= (int) $s['res_scale_min'] ?>%</span><br>
                  <span class="mut"><?= (int) $s['fbo_w'] ?>&times;<?= (int) $s['fbo_h'] ?> @<?= ib_h($s['dpr']) ?>x</span>
                  <?php if ($cfgBits): ?><br><span class="mut"><?= ib_h(implode(' · ', $cfgBits)) ?></span><?php endif; ?>
                </td>
                <td class="num mono">
                  <div class="perf-row">
                    <span class="metric-inline"><span class="dot <?= $fpsDot($fps) ?>"></span><strong><?= number_format($fps, 1) ?></strong></span>
                    <span class="mut">/ <?= number_format($low1, 1) ?></span>
                    <button type="button" id="hist-btn-<?= (int) $idx ?>" class="hist-btn" title="Frame-time histogram (12 buckets) — click to expand" data-toggle-hist="<?= ib_h($histRowId) ?>" aria-expanded="false" aria-controls="<?= ib_h($histRowId) ?>">
                      <svg class="hist" viewBox="0 0 47 17" width="47" height="17" aria-hidden="true"><?php for ($i = 0; $i < 12; $i++): $h = max(1, min(17, (int) round(((int) ($buckets[$i] ?? 0) / $bMax) * 16) + 1)); ?><rect class="bar<?= $i >= 8 ? ' slow' : '' ?>" x="<?= $i * 4 ?>" y="<?= 17 - $h ?>" width="3" height="<?= $h ?>" rx="1"/><?php endfor; ?></svg>
                    </button>
                  </div>
                  <br><span class="mut"><?= (int) $s['frames'] ?>f &middot; spk:<?= (int) $s['spikes_50ms'] ?> &middot; sim:<?= number_format((float) $s['cpu_sim_avg_ms'], 1) ?>ms</span>
                </td>
                <td class="num mono"><?= $s['boot_menu_ms'] !== null ? number_format((float) $s['boot_menu_ms'], 0) . 'ms' : '—' ?><br><span class="mut">w2:<?= $s['boot_wave2_ms'] !== null ? number_format((float) $s['boot_wave2_ms'], 0) . 'ms' : '—' ?></span></td>
                <td class="num mono"><?= number_format((float) $s['playing_sec'], 0) ?>s <span class="mut">(<?= (int) $s['runs_started'] ?>r)</span><br><span class="mut">S<?= (int) $s['max_level'] ?>P<?= (int) $s['max_phase'] ?> &middot; <?= number_format((int) $s['best_score']) ?></span></td>
                <td><span class="chip <?= $outcomeChip($outcome) ?>"><?= ib_h($outcome) ?></span><?php if ((int) ($s['transition_anomalies'] ?? 0) > 0): ?> <span class="chip chip-warn" title="Transition anomalies: <?= (int) $s['transition_anomalies'] ?> (<?= ib_h((string) ($s['last_transition_anomaly'] ?? '')) ?>) · masks: <?= ib_h((string) ($s['transition_masks'] ?? '')) ?>">FSM ⚠</span><?php endif; ?><br><span class="mut"><?= ib_h($s['inputs_csv'] ?: '—') ?></span></td>
                <td class="num mono"><?= $errCount > 0 ? '<span class="val-err">' . $errCount . '</span>' : '<span class="mut">0</span>' ?></td>
                <td class="num"><wa-button size="s" variant="neutral" appearance="plain" data-toggle-detail="<?= ib_h($detailRowId) ?>" aria-expanded="false" aria-controls="<?= ib_h($detailRowId) ?>">JSON</wa-button></td>
              </tr>
              <tr id="<?= ib_h($histRowId) ?>" class="detail-row" hidden>
                <td colspan="10" class="detail-cell">
                  <div class="detail-panel">
                    <div class="json-actions">
                      <div class="detail-meta"><strong>Frame-Time Histogram</strong><span class="mut">12 buckets &middot; <?= (int) $s['frames'] ?> frames (<?= ib_h($s['perf_scope']) ?>)</span></div>
                      <div class="hist-controls">
                        <wa-button size="s" variant="brand" appearance="outlined" data-hist-scale="linear" data-hist-target="<?= ib_h($histRowId) ?>">Linear</wa-button>
                        <wa-button size="s" variant="neutral" appearance="outlined" data-hist-scale="log" data-hist-target="<?= ib_h($histRowId) ?>">Log</wa-button>
                      </div>
                    </div>
                    <div class="hist-stats mono">
                      <span><strong>FPS</strong> <?= number_format($fps, 1) ?> avg / <?= number_format((float) ($s['fps_median'] ?? 0), 1) ?> med / <?= number_format($low1, 1) ?> 1% / <?= number_format((float) ($s['fps_low01'] ?? 0), 1) ?> 0.1%</span>
                      <span><strong>dt</strong> <?= number_format((float) ($s['avg_dt_ms'] ?? 0), 2) ?>ms avg / <?= number_format((float) ($s['max_dt_ms'] ?? 0), 1) ?>ms max</span>
                      <span><strong>Spikes</strong> &ge;50ms: <?= (int) $s['spikes_50ms'] ?> / &ge;100ms: <?= (int) ($s['spikes_100ms'] ?? 0) ?></span>
                      <span><strong>CPU</strong> sim <?= number_format((float) $s['cpu_sim_avg_ms'], 2) ?>ms (max <?= number_format((float) ($s['cpu_sim_max_ms'] ?? 0), 1) ?>) &middot; prep <?= number_format((float) ($s['cpu_prep_avg_ms'] ?? 0), 2) ?>ms &middot; sub <?= number_format((float) ($s['cpu_sub_avg_ms'] ?? 0), 2) ?>ms</span>
                      <span><strong>Render</strong> <?= number_format((float) ($s['draw_calls_avg'] ?? 0), 1) ?> DC &middot; <?= number_format((int) ($s['triangles_avg'] ?? 0)) ?> tris</span>
                    </div>
                    <div class="hist-chart" data-hist-buckets="<?= ib_h(json_encode(array_slice(array_pad(array_map('intval', $buckets), 12, 0), 0, 12))) ?>" data-hist-frames="<?= (int) $s['frames'] ?>"></div>
                  </div>
                </td>
              </tr>
              <?php $renderJsonRow($detailRowId, 10, 'Session', (string) $s['session_id'], 'sess-json-' . (int) $idx, $s, 'delete', 'session_id', 'Delete session', 'Delete this telemetry session?', $csrfToken); ?>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
        <?php $renderPager($page, $totalPages, $fromRow, $toRow, $totalSessions, $pageUrl, 'Sessions pagination'); ?>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="replays">
      <div class="replays-stack">
        <section class="replay-stats-bar" aria-label="Replay storage summary">
          <div class="replay-stat-cell"><div class="kpi-lbl">Stored Replays</div><div class="replay-stat-val mono"><?= (int) $replayStats['total_replays'] ?> <span class="mut">/ <?= number_format((int) $replayQuotas['maxFiles']) ?></span></div><div class="kpi-sub">TTL <?= (int) $replayQuotas['ttlDays'] ?>d &middot; max <?= (int) $replayQuotas['maxPerPlayer'] ?> / player</div></div>
          <div class="replay-stat-cell"><div class="kpi-lbl">Unique Blobs (SHA-256)</div><div class="replay-stat-val mono"><?= (int) $replayStats['unique_blobs'] ?></div><div class="kpi-sub">Avg <?= ib_h(ib_format_bytes((int) $replayStats['avg_bytes'])) ?> / replay</div></div>
          <div class="replay-stat-cell"><div class="kpi-lbl">Disk Usage</div><div class="replay-stat-val mono"><?= ib_h(ib_format_bytes((int) $replayStats['unique_bytes'])) ?> <span class="mut">/ <?= ib_h(ib_format_bytes((int) $replayQuotas['maxTotalBytes'])) ?></span></div><div class="kpi-sub"><?= number_format($replayDiskPct, 1) ?>% of quota &middot; off-webroot 0600</div></div>
          <div class="replay-stat-cell"><div class="kpi-lbl">Sim Baseline</div><div class="replay-stat-val mono"><span class="chip chip-ok">SIM v<?= (int) IB_REPLAY_CURRENT_SIM_VERSION ?></span></div><div class="kpi-sub">Admin cookie playback &middot; zero public URL</div></div>
        </section>

        <section class="filter-bar replay-filter-bar" aria-label="Player replays filters">
          <form method="get" id="replay-filter-form" class="filter-form">
            <input type="hidden" name="tab" value="replays"><input type="hidden" name="days" value="<?= (int) $days ?>"><input type="hidden" name="r_page" value="1" id="replay-page-input">
            <div class="controls-row">
              <wa-input class="filter-search" name="r_q" size="s" value="<?= ib_h($rQuery) ?>" placeholder="Search replay ID, run_id, session, git SHA…" with-clear data-auto-clear-submit="1" aria-label="Search replays"></wa-input>
              <wa-input class="filter-player mono" name="r_player" size="s" value="<?= ib_h($rPlayer) ?>" placeholder="player_hash prefix…" with-clear data-auto-clear-submit="1" aria-label="Filter by player_hash prefix"></wa-input>
              <?php $renderSelect('r_sector', (string) $rSector, ['0' => 'All sectors', '1' => 'S1 · Orbital', '2' => 'S2 · Canyon', '3' => 'S3 · Amazon', '4' => 'S4 · Réunion'], 'Sector filter'); ?>
              <wa-input class="filter-score mono" name="r_min_score" type="number" min="0" step="100" size="s" value="<?= $rMinScore > 0 ? (int) $rMinScore : '' ?>" placeholder="Min score" with-clear data-auto-clear-submit="1" aria-label="Minimum score filter"></wa-input>
              <?php
                $renderSelect('r_outcome', $rOutcome, $mapOpts('All outcomes', $replayOutcomeChoices), 'Replay outcome filter');
                $renderSelect('r_vis', $rVis, ['' => 'All visibility', 'active' => 'Visible to player', 'hidden' => 'Hidden by user'], 'Player visibility filter');
              ?>
            </div>
            <div class="controls-row">
              <?php
                $renderSelect('r_ver', $rAppVer, $mapOpts('All app versions', $replayOptions['app_versions'], 'v'), 'App version filter');
                $renderSelect('r_sim', (string) $rSimVer, $rSimOpts, 'Sim version filter');
                $renderSelect('r_gpu', $rGpu, $mapOpts('All GPU profiles', $replayOptions['gpu_profiles']), 'GPU profile filter');
                $renderSelect('r_sort', $rSort, ['newest' => 'Newest', 'score_desc' => 'Highest score', 'duration_desc' => 'Longest run', 'size_desc' => 'Largest file', 'oldest' => 'Oldest'], 'Replay sort order');
                $renderSelect('r_per_page', (string) $rPerPage, $perPageOpts, 'Replays per page', 'filter-select filter-per-page');
              ?>
              <wa-button type="submit" size="s" variant="neutral" appearance="filled">Apply</wa-button>
              <?php if ($hasActiveReplayFilters): ?><wa-button size="s" variant="neutral" appearance="plain" href="<?= ib_h($replayResetUrl) ?>">Reset</wa-button><?php endif; ?>
            </div>
          </form>
        </section>

        <div class="panel-surface">
          <div class="panel-hdr"><span class="panel-title">Replays Joueurs (.ibr2)</span><span class="pager-meta mono">Showing <?= (int) $rFromRow ?>&ndash;<?= (int) $rToRow ?> of <?= (int) $totalReplays ?> &middot; Page <?= (int) $rPage ?> / <?= (int) $rTotalPages ?></span></div>
          <div class="table-scroll">
            <table id="replays-table">
              <thead><tr><th>Time (UTC)</th><th>Player</th><th>Sector / Outcome</th><th class="num">Score</th><th class="num">Duration</th><th>Build / Sim</th><th>Device / GPU</th><th class="num">Size</th><th class="num">Actions</th></tr></thead>
              <tbody>
                <?php if (!$pagedReplays) $renderEmpty(9, 'No player replays match the active filters.'); ?>
                <?php foreach ($pagedReplays as $rIdx => $r):
                  $rId = (string) $r['id'];
                  $rOut = (string) ($r['outcome'] ?? 'UNKNOWN');
                  $rCompat = ib_replay_sim_compat((int) ($r['sim_version'] ?? 1), IB_REPLAY_CURRENT_SIM_VERSION);
                  $rPlayerShort = (string) ($r['player_id_short'] ?? '');
                  $rDetailRowId = 'replay-detail-' . (int) $rIdx;
                ?>
                <tr data-replay-row="<?= ib_h($rId) ?>">
                  <td class="mono"><?= ib_h(substr((string) $r['created_at'], 5, 11)) ?><br><span class="mut" title="<?= ib_h($r['run_id']) ?>"><?= ib_h(substr($rId, 0, 10)) ?></span></td>
                  <td class="mono">
                    <?php if ($rPlayerShort !== ''): ?><a class="player-link" href="?<?= ib_h(http_build_query(array_merge($replayFilterParams, ['r_player' => $rPlayerShort, 'r_page' => '1']))) ?>#replays" title="Filter replays by player_hash prefix"><?= ib_h($rPlayerShort) ?></a><?php else: ?><span class="mut">—</span><?php endif; ?>
                    <?php if (!empty($r['session_id'])): ?><br><a class="commit-link mut" href="?<?= ib_h(http_build_query(['days' => (string) $days, 'q' => $r['session_id'], 'tab' => 'sessions'])) ?>#sessions" title="Open linked telemetry session"><?= ib_h(substr((string) $r['session_id'], 0, 16)) ?></a><?php endif; ?>
                  </td>
                  <td>
                    <span class="chip"><?= ib_h(ib_replay_sector_label((int) $r['sector_id'])) ?></span>
                    <?php if (!empty($r['run_mode']) && $r['run_mode'] !== 'campaign'): ?><span class="chip chip-subtle"><?= ib_h($r['run_mode']) ?></span><?php endif; ?><br>
                    <span class="chip <?= $outcomeChip($rOut) ?>"><?= ib_h($rOut) ?></span>
                    <?php if (isset($r['transition_valid']) && !$r['transition_valid']): ?><span class="chip chip-warn" data-transition-invalid="1" title="Transition anomalies: <?= (int) ($r['transition_anomalies'] ?? 0) ?> · skips: <?= (int) ($r['skipped_ticks'] ?? 0) ?> · debugJumps: <?= (int) ($r['debug_jump_ticks'] ?? 0) ?>">FSM ⚠</span><?php elseif (!empty($r['transition_masks'])): ?><span class="chip chip-ok" title="S1-S2-S3 masks: <?= ib_h($r['transition_masks']) ?>">FSM OK</span><?php endif; ?>
                    <?php if (!empty($r['player_deleted_at'])): ?><span class="chip chip-mut" data-player-hidden="1" title="Soft-deleted by player at <?= ib_h($r['player_deleted_at']) ?> (preserved on server)">HIDDEN</span><?php endif; ?>
                  </td>
                  <td class="num mono"><strong class="primary-txt"><?= number_format((int) $r['score']) ?></strong><br><span class="mut">seed <?= ib_h(dechex((int) $r['seed'])) ?></span></td>
                  <td class="num mono"><?= ib_h(ib_format_duration_ms((int) $r['duration_ms'])) ?><br><span class="mut"><?= number_format((int) $r['total_ticks']) ?>t @<?= (int) $r['tick_hz'] ?>Hz</span></td>
                  <td class="mono">
                    <?= !empty($r['app_version']) ? '<span class="chip">v' . ib_h($r['app_version']) . '</span>' : '<span class="mut">—</span>' ?>
                    <span class="chip <?= $rCompat['compatible'] ? 'chip-ok' : 'chip-warn' ?>"<?= $rCompat['warning'] !== '' ? (' title="' . ib_h($rCompat['warning']) . '"') : '' ?>><?= ib_h($rCompat['badge']) ?></span>
                    <?php if (!empty($r['git_sha'])): ?><br><span class="mut"><?= ib_h($r['git_sha']) ?></span><?php endif; ?>
                  </td>
                  <td><?= !empty($r['gpu_profile']) ? '<span class="chip">' . ib_h($r['gpu_profile']) . '</span>' : '<span class="mut">—</span>' ?><br><span class="mut mono"><?= ib_h(($r['device_type'] ?: 'unknown') . ' · ' . ($r['debris_mode'] ?: 'desktop')) ?></span></td>
                  <td class="num mono"><?= ib_h(ib_format_bytes((int) $r['size_bytes'])) ?><br><span class="mut"><?= !empty($r['is_gzip']) ? 'gz' : 'raw' ?> &middot; cp:<?= (int) $r['checkpoint_count'] ?></span></td>
                  <td class="num">
                    <div class="replay-actions">
                      <wa-button size="s" variant="brand" appearance="filled" href="<?= ib_h('../index.html?replay=cloud:' . rawurlencode($rId) . '&scope=admin') ?>" target="_blank" rel="noopener" data-replay-watch="<?= ib_h($rId) ?>">Watch</wa-button>
                      <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h('replays.php?action=download&id=' . rawurlencode($rId)) ?>" data-replay-download="<?= ib_h($rId) ?>">.ibr2</wa-button>
                      <wa-button size="s" variant="neutral" appearance="plain" data-toggle-detail="<?= ib_h($rDetailRowId) ?>" aria-expanded="false" aria-controls="<?= ib_h($rDetailRowId) ?>">JSON</wa-button>
                    </div>
                  </td>
                </tr>
                <?php $renderJsonRow($rDetailRowId, 9, 'Replay', $rId, 'replay-json-' . (int) $rIdx, $r, 'delete_replay', 'replay_id', 'Delete replay', 'Delete this player replay (.ibr2)?', $csrfToken, 'data-replay-delete-form', $rCompat['warning'], 'replay-cli-' . (int) $rIdx, 'task replay:inspect FILE=~/Downloads/iron-bastion-' . $rId . '.ibr2'); ?>
                <?php endforeach; ?>
              </tbody>
            </table>
          </div>
          <?php $renderPager($rPage, $rTotalPages, $rFromRow, $rToRow, $totalReplays, $replayPageUrl, 'Replays pagination'); ?>
        </div>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="errors"<?= $errorDiagLoaded ? '' : ' data-lazy-tab="1"' ?>>
      <div class="replays-stack">
        <?php if (!$errorDiagLoaded): ?>
        <div class="panel-surface">
          <div class="panel-hdr"><span class="panel-title">Runtime &amp; FSM Diagnostics</span><a class="commit-link mono" href="<?= ib_h($errorsTabUrl) ?>">Load diagnostics &rarr;</a></div>
          <div class="empty-cell"><wa-callout variant="neutral" size="s">Loading error &amp; FSM diagnostics for active filters&hellip; <a class="commit-link" href="<?= ib_h($errorsTabUrl) ?>">Open Errors tab</a></wa-callout></div>
        </div>
        <?php else: ?>
        <div class="panel-surface">
          <div class="panel-hdr">
            <span class="panel-title">Runtime Error Signatures (JS &amp; WebGL)</span>
            <span class="pager-meta mono"><?= count($errorDiag['runtimeGroups']) ?><?= $errorDiag['runtimeGroupsTruncated'] ? '+' : '' ?> signatures &middot; <?= $errSessionsCount ?> sessions<?php if ($errorDiag['runtimeGroupsTruncated']): ?> <span class="chip chip-warn limit-pill" data-limit-reached="runtime_groups">LIMIT_REACHED=<?= (int) $errorDiag['limit'] ?></span><?php endif; ?></span>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Error Signature</th><th class="num">Sessions</th><th class="num">JS Err</th><th class="num">WebGL Lost</th><th>Versions</th><th>Devices</th><th>Last Seen (UTC)</th></tr></thead>
              <tbody>
                <?php if (!$errorDiag['runtimeGroups']) $renderEmpty(7, 'No JS or WebGL context-lost errors for current filters.'); ?>
                <?php foreach ($errorDiag['runtimeGroups'] as $eg): ?>
                <tr>
                  <td class="err-msg mono"><span class="val-err"><?= ib_h($eg['error_msg']) ?></span></td>
                  <td class="num mono"><?= (int) $eg['sessions'] ?></td>
                  <td class="num mono"><?= (int) $eg['js_hits'] ?></td>
                  <td class="num mono"><?= (int) $eg['gl_hits'] ?></td>
                  <td class="mono"><div class="preset-chips"><?php foreach ($eg['versions'] as $ev): ?><span class="chip"><?= ib_h($ev === 'dev' ? 'dev' : ('v' . $ev)) ?></span><?php endforeach; ?><?php if (!$eg['versions']): ?><span class="mut">—</span><?php endif; ?></div></td>
                  <td class="mono"><?= ib_h(implode(', ', $eg['devices']) ?: '—') ?></td>
                  <td class="mono mut"><?= ib_h(substr($eg['last_seen_at'], 5, 11)) ?></td>
                </tr>
                <?php endforeach; ?>
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel-surface">
          <div class="panel-hdr">
            <span class="panel-title">Recent Runtime Error Sessions</span>
            <span class="pager-meta mono">Showing <?= count($errorDiag['runtimeSessions']) ?> of <?= $errSessionsCount ?><?php if ($errorDiag['runtimeSessionsTruncated']): ?> <span class="chip chip-warn limit-pill" data-limit-reached="runtime_sessions">LIMIT_REACHED=<?= (int) $errorDiag['limit'] ?></span><?php endif; ?></span>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Time (UTC)</th><th>Error</th><th>Build</th><th>Device / GPU</th><th>Preset</th><th>Outcome / Play</th><th class="num">Hits</th><th></th></tr></thead>
              <tbody>
                <?php if (!$errorDiag['runtimeSessions']) $renderEmpty(8, 'No runtime error sessions match current filters.'); ?>
                <?php foreach ($errorDiag['runtimeSessions'] as $eIdx => $es):
                  $eDetailId = 'err-sess-detail-' . (int) $eIdx;
                  $eMsg = (string) ($es['last_error'] ?: ((int) $es['webgl_context_lost'] > 0 ? 'webglcontextlost' : 'Unknown JS error'));
                  $eOut = (string) ($es['last_outcome'] ?: 'UNKNOWN');
                ?>
                <tr>
                  <td class="mono"><?= ib_h(substr((string) $es['last_seen_at'], 5, 11)) ?><br><span class="mut"><?= ib_h(substr((string) $es['session_id'], 0, 12)) ?></span></td>
                  <td class="err-msg mono"><span class="val-err"><?= ib_h($eMsg) ?></span></td>
                  <td class="mono"><?= !empty($es['app_version']) ? '<span class="chip">v' . ib_h($es['app_version']) . '</span>' : '<span class="mut">—</span>' ?><?php if (!empty($es['git_sha'])): ?><br><span class="mut"><?= ib_h($es['git_sha']) ?></span><?php endif; ?></td>
                  <td><span class="primary-txt"><?= ib_h($es['device_model'] ?: trim(((string) $es['platform']) . ' ' . ((string) $es['device_type']))) ?></span><br><span class="mut gpu" title="<?= ib_h($es['gpu_renderer'] ?: 'Unknown GPU') ?>"><?= ib_h($es['gpu_renderer'] ?: 'Unknown GPU') ?></span></td>
                  <td class="mono"><span class="chip"><?= ib_h($es['preset_current']) ?></span></td>
                  <td><span class="chip <?= $outcomeChip($eOut) ?>"><?= ib_h($eOut) ?></span><br><span class="mut mono"><?= number_format((float) $es['playing_sec'], 0) ?>s &middot; S<?= (int) $es['max_level'] ?>P<?= (int) $es['max_phase'] ?></span></td>
                  <td class="num mono"><span class="val-err">JS:<?= (int) $es['js_errors'] ?></span><br><span class="mut">GL:<?= (int) $es['webgl_context_lost'] ?></span></td>
                  <td class="num"><wa-button size="s" variant="neutral" appearance="plain" data-toggle-detail="<?= ib_h($eDetailId) ?>" aria-expanded="false" aria-controls="<?= ib_h($eDetailId) ?>">JSON</wa-button></td>
                </tr>
                <?php $renderJsonRow($eDetailId, 8, 'Error Session', (string) $es['session_id'], 'err-sess-json-' . (int) $eIdx, $es, 'delete', 'session_id', 'Delete session', 'Delete this telemetry session?', $csrfToken); ?>
                <?php endforeach; ?>
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel-surface">
          <div class="panel-hdr">
            <span class="panel-title">FSM Transition Anomalies (ADR-0018)</span>
            <span class="pager-meta mono"><?= count($errorDiag['fsmReplays']) ?>/<?= $fsmReplaysTotal ?> replays &middot; <?= count($errorDiag['fsmSessions']) ?>/<?= $fsmAnomSessionsCount ?> sessions<?php if ($errorDiag['fsmReplaysTruncated'] || $errorDiag['fsmSessionsTruncated']): ?> <span class="chip chip-warn limit-pill" data-limit-reached="fsm">LIMIT_REACHED=<?= (int) $errorDiag['limit'] ?></span><?php endif; ?></span>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Time (UTC)</th><th>Source</th><th>Sector / Mode</th><th>Detail &amp; Masks</th><th class="num">Skips / Dbg</th><th class="num">Anom</th><th class="num">Actions</th></tr></thead>
              <tbody>
                <?php if (!$errorDiag['fsmReplays'] && !$errorDiag['fsmSessions']) $renderEmpty(7, 'Zero FSM transition anomalies detected for current window.'); ?>
                <?php foreach ($errorDiag['fsmReplays'] as $frIdx => $fr):
                  $frId = (string) $fr['id'];
                  $frDetailId = 'fsm-rep-detail-' . (int) $frIdx;
                ?>
                <tr>
                  <td class="mono"><?= ib_h(substr((string) $fr['created_at'], 5, 11)) ?><br><span class="mut"><?= ib_h(substr($frId, 0, 10)) ?></span></td>
                  <td><span class="chip chip-warn">REPLAY</span> <?php if (!empty($fr['app_version'])): ?><span class="chip">v<?= ib_h($fr['app_version']) ?></span><?php endif; ?></td>
                  <td><span class="chip"><?= ib_h(ib_replay_sector_label((int) $fr['sector_id'])) ?></span> <span class="chip chip-subtle"><?= ib_h((string) ($fr['run_mode'] ?? 'campaign')) ?></span></td>
                  <td class="mono"><span class="chip <?= $outcomeChip((string) $fr['outcome']) ?>"><?= ib_h((string) $fr['outcome']) ?></span> <span class="mut"><?= ib_h((string) ($fr['transition_masks'] ?: 'no masks')) ?></span></td>
                  <td class="num mono">skip:<?= (int) ($fr['skipped_ticks'] ?? 0) ?> &middot; dbg:<?= (int) ($fr['debug_jump_ticks'] ?? 0) ?></td>
                  <td class="num mono"><span class="val-err"><?= (int) ($fr['transition_anomalies'] ?? 0) ?></span></td>
                  <td class="num"><div class="replay-actions"><wa-button size="s" variant="brand" appearance="filled" href="<?= ib_h('../index.html?replay=cloud:' . rawurlencode($frId) . '&scope=admin') ?>" target="_blank" rel="noopener" data-fsm-replay-watch="<?= ib_h($frId) ?>">Watch</wa-button><wa-button size="s" variant="neutral" appearance="plain" data-toggle-detail="<?= ib_h($frDetailId) ?>" aria-expanded="false" aria-controls="<?= ib_h($frDetailId) ?>">JSON</wa-button></div></td>
                </tr>
                <?php $renderJsonRow($frDetailId, 7, 'Flagged Replay', $frId, 'fsm-rep-json-' . (int) $frIdx, $fr, 'delete_replay', 'replay_id', 'Delete replay', 'Permanently delete this replay?', $csrfToken, 'data-delete-replay', '', 'fsm-rep-cli-' . (int) $frIdx, 'task replay:audit:transitions CLI_ARGS="iron-bastion-' . $frId . '.ibr2"'); ?>
                <?php endforeach; ?>
                <?php foreach ($errorDiag['fsmSessions'] as $fsIdx => $fs):
                  $fsDetailId = 'fsm-sess-detail-' . (int) $fsIdx;
                ?>
                <tr>
                  <td class="mono"><?= ib_h(substr((string) $fs['last_seen_at'], 5, 11)) ?><br><span class="mut"><?= ib_h(substr((string) $fs['session_id'], 0, 12)) ?></span></td>
                  <td><span class="chip chip-warn">SESSION</span> <?php if (!empty($fs['app_version'])): ?><span class="chip">v<?= ib_h($fs['app_version']) ?></span><?php endif; ?></td>
                  <td><span class="primary-txt"><?= ib_h($fs['device_model'] ?: trim(((string) $fs['platform']) . ' ' . ((string) $fs['device_type']))) ?></span></td>
                  <td class="mono"><span class="val-err"><?= ib_h((string) ($fs['last_transition_anomaly'] ?: 'TRANSITION_ANOMALY')) ?></span><br><span class="mut"><?= ib_h((string) ($fs['transition_masks'] ?: '—')) ?></span></td>
                  <td class="num mono">skip:<?= (int) ($fs['skipped_transitions'] ?? 0) ?></td>
                  <td class="num mono"><span class="val-err"><?= (int) ($fs['transition_anomalies'] ?? 0) ?></span></td>
                  <td class="num"><wa-button size="s" variant="neutral" appearance="plain" data-toggle-detail="<?= ib_h($fsDetailId) ?>" aria-expanded="false" aria-controls="<?= ib_h($fsDetailId) ?>">JSON</wa-button></td>
                </tr>
                <?php $renderJsonRow($fsDetailId, 7, 'FSM Session', (string) $fs['session_id'], 'fsm-sess-json-' . (int) $fsIdx, $fs, 'delete', 'session_id', 'Delete session', 'Delete this telemetry session?', $csrfToken); ?>
                <?php endforeach; ?>
              </tbody>
            </table>
          </div>
        </div>
        <?php endif; ?>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="builds">
      <div class="panel-surface">
        <div class="panel-hdr"><span class="panel-title">Build &amp; Release Breakdown</span><span class="pager-meta">Click a commit to filter sessions</span></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Version</th><th>Commit</th><th>Release</th><th class="num">Sess</th><th class="num">Avg FPS</th><th class="num">1% Low</th><th class="num">Errors</th><th class="num">Play min</th></tr></thead>
            <tbody>
              <?php if (!$versionGroups) $renderEmpty(8, 'No builds recorded for current filters.'); ?>
              <?php foreach ($versionGroups as $vg):
                [$vFps, $vLow1] = $vg['fps_n'] > 0 ? [$vg['fps_sum'] / $vg['fps_n'], $vg['low1_sum'] / $vg['fps_n']] : [0.0, 0.0];
              ?>
              <tr>
                <td class="mono"><span class="chip"><?= ib_h($vg['version'] === 'dev' ? 'dev' : ('v' . $vg['version'])) ?></span></td>
                <td class="mono"><?= !empty($vg['sha']) ? '<a class="commit-link" href="?' . ib_h(http_build_query(array_merge($filterParams, ['commit' => $vg['sha'], 'page' => 1]))) . '">' . ib_h($vg['sha']) . '</a>' : '<span class="mut">—</span>' ?></td>
                <td class="mono mut"><?= ib_h($vg['release_id'] ?: '—') ?></td>
                <td class="num mono"><?= (int) $vg['count'] ?></td>
                <td class="num mono"><?php $renderFps($vFps); ?></td>
                <td class="num mono"><?php $renderFps($vLow1); ?></td>
                <td class="num mono"><?= (int) $vg['err_count'] > 0 ? '<span class="val-err">' . (int) $vg['err_count'] . '</span>' : '<span class="mut">0</span>' ?></td>
                <td class="num mono"><?= number_format($vg['play_sec'] / 60, 1) ?></td>
              </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="hardware">
      <div class="panel-surface">
        <div class="panel-hdr">
          <span class="panel-title">Hardware &amp; GPU Breakdown</span>
          <div class="detail-meta">
            <nav class="seg-group" aria-label="Hardware grouping mode">
              <a class="seg-btn<?= !$hwSplit ? ' is-active' : '' ?>" href="<?= ib_h($hwModeUrl(false)) ?>" data-hw-split="0">By device (<?= (int) $hwDeviceCount ?>)</a>
              <a class="seg-btn<?= $hwSplit ? ' is-active' : '' ?>" href="<?= ib_h($hwModeUrl(true)) ?>" data-hw-split="1">Split by preset (<?= (int) $hwSplitCount ?>)</a>
            </nav>
          </div>
        </div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>GPU Renderer</th><th>Device / OS</th><th><?= $hwSplit ? 'Preset' : 'Presets' ?></th><th class="num">Sess</th><th class="num">Avg FPS</th><th class="num">1% Low</th><th class="num">Spikes</th><th class="num">Boot TTI</th><th class="num">Min Res</th><th class="num">Aud Drop</th><th class="num">Play min</th></tr></thead>
            <tbody>
              <?php if (!$hwGroups) $renderEmpty(11, 'No hardware profiles for current filters.'); ?>
              <?php foreach ($hwGroups as $g):
                [$fps, $low1] = $g['fps_n'] > 0 ? [$g['fps_sum'] / $g['fps_n'], $g['low1_sum'] / $g['fps_n']] : [0.0, 0.0];
                $boot = $g['boot_n'] > 0 ? $g['boot_sum'] / $g['boot_n'] : 0.0;
                $hwFilterUrl = '?' . http_build_query(array_merge($filterParams, ['q' => $g['gpu'], 'tab' => 'sessions', 'page' => '1'])) . '#sessions';
              ?>
              <tr>
                <td><a class="commit-link gpu" href="<?= ib_h($hwFilterUrl) ?>" title="Filter sessions by GPU: <?= ib_h($g['gpu']) ?>"><?= ib_h($g['gpu']) ?></a></td>
                <td><?= ib_h($g['model']) ?></td>
                <td class="mono"><div class="preset-chips"><?php foreach ($g['presets'] as $p): ?><span class="chip"><?= ib_h($p) ?></span><?php endforeach; ?><?php if (!$g['presets']): ?><span class="mut">—</span><?php endif; ?></div></td>
                <td class="num mono"><?= (int) $g['count'] ?></td>
                <td class="num mono"><?php $renderFps($fps); ?></td>
                <td class="num mono"><?php $renderFps($low1); ?></td>
                <td class="num mono"><?= (int) $g['spikes'] ?></td>
                <td class="num mono"><?= $boot > 0 ? number_format($boot, 0) . ' ms' : '—' ?></td>
                <td class="num mono"><?= (int) $g['res_min'] ?>%</td>
                <td class="num mono"><?= (int) $g['aud_drop'] ?></td>
                <td class="num mono"><?= number_format($g['play_sec'] / 60, 1) ?></td>
              </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="cd">
      <?php
        $cdHost = $cdStatus['host'];
        $cdPoller = $cdStatus['poller'];
        $cdLastDeploy = $cdStatus['lastDeploy'];
        $cdLastError = $cdStatus['lastError'];
        $cdHistory = $cdStatus['history'];
      ?>
      <div class="replays-stack">
        <?php if ($cdStatus['health'] !== 'ok'): ?>
          <div class="<?= in_array($cdStatus['health'], ['error', 'down'], true) ? 'native-alert' : 'cd-warn-box' ?>" role="alert">
            <strong>CD RPi4 <?= ib_h($cdStatus['badgeLabel']) ?></strong> &mdash; <?= ib_h($cdStatus['summary']) ?>
          </div>
        <?php endif; ?>

        <section class="replay-stats-bar" aria-label="RPi4 CD poller health">
          <div class="replay-stat-cell">
            <div class="kpi-lbl">Poller Heartbeat</div>
            <div class="replay-stat-val mono"><span class="chip <?= ib_h($cdStatus['chipClass']) ?>"><?= ib_h($cdStatus['badgeLabel']) ?></span> <span><?= ib_h($cdStatus['ageHuman']) ?></span></div>
            <div class="kpi-sub mono"><?= $cdStatus['lastTickUtc'] !== '' ? ib_h($cdStatus['lastTickUtc']) : 'No tick recorded' ?></div>
          </div>
          <div class="replay-stat-cell">
            <div class="kpi-lbl">Last Deploy</div>
            <?php if (is_array($cdLastDeploy)): ?>
              <div class="replay-stat-val mono"><?= !empty($cdLastDeploy['version']) ? ('v' . ib_h((string) $cdLastDeploy['version'])) : '—' ?> <span class="mut"><?= !empty($cdLastDeploy['commitSha']) ? ib_h(substr((string) $cdLastDeploy['commitSha'], 0, 7)) : '' ?></span></div>
              <div class="kpi-sub mono"><?= ib_h((string) ($cdLastDeploy['releaseId'] ?? '—')) ?><?= isset($cdLastDeploy['durationSec']) ? (' &middot; ' . number_format((float) $cdLastDeploy['durationSec'], 1) . 's') : '' ?></div>
            <?php else: ?>
              <div class="replay-stat-val mono">—</div>
              <div class="kpi-sub">Waiting for first tracked deploy</div>
            <?php endif; ?>
          </div>
          <div class="replay-stat-cell">
            <div class="kpi-lbl">RPi4 Poller</div>
            <div class="replay-stat-val mono"><?= !empty($cdPoller['hostname']) ? ib_h((string) $cdPoller['hostname']) : '—' ?></div>
            <div class="kpi-sub mono"><?= !empty($cdPoller['runtimeVersion']) ? ib_h((string) $cdPoller['runtimeVersion']) : (!empty($cdPoller['pythonVersion']) ? ('Python ' . ib_h((string) $cdPoller['pythonVersion'])) : '—') ?><?= !empty($cdPoller['pollerSha256']) ? (' &middot; #' . ib_h((string) $cdPoller['pollerSha256'])) : '' ?></div>
          </div>
          <div class="replay-stat-cell">
            <div class="kpi-lbl">RPi4 Host</div>
            <div class="replay-stat-val mono">
              <?= isset($cdHost['cpuTempC']) ? (number_format((float) $cdHost['cpuTempC'], 1) . '&deg;C') : '—' ?>
              <span class="mut">RAM <?= isset($cdHost['ramUsedPct']) ? (number_format((float) $cdHost['ramUsedPct'], 0) . '%') : '—' ?></span>
            </div>
            <div class="kpi-sub mono">Disk <?= isset($cdHost['diskUsedPct']) ? (number_format((float) $cdHost['diskUsedPct'], 0) . '%') : '—' ?> &middot; Load <?= isset($cdHost['load1m']) ? number_format((float) $cdHost['load1m'], 2) : '—' ?></div>
          </div>
        </section>

        <?php if (is_array($cdLastError)): ?>
          <div class="panel-surface">
            <div class="panel-hdr">
              <span class="panel-title">Last Poller Error</span>
              <span class="pager-meta mono"><?= ib_h((string) ($cdLastError['atUtc'] ?? '')) ?><?= !empty($cdLastError['stage']) ? (' &middot; stage=' . ib_h((string) $cdLastError['stage'])) : '' ?><?= !empty($cdLastError['commitSha']) ? (' &middot; ' . ib_h(substr((string) $cdLastError['commitSha'], 0, 7))) : '' ?></span>
            </div>
            <div class="cd-error-body">
              <div class="native-alert mono"><?= ib_h((string) ($cdLastError['message'] ?? 'Unknown error')) ?></div>
              <?php if (!empty($cdLastError['logTail'])): ?>
                <pre class="json-pre cd-log-pre"><?= ib_h((string) $cdLastError['logTail']) ?></pre>
              <?php endif; ?>
            </div>
          </div>
        <?php endif; ?>

        <div class="panel-surface">
          <div class="panel-hdr"><span class="panel-title">Deploy History</span><span class="pager-meta mono"><?= count($cdHistory) ?> recent runs</span></div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr><th>Deployed (UTC)</th><th>Status</th><th>Version / Commit</th><th>CI Run</th><th class="num">Duration</th><th>Details / Logs</th></tr>
              </thead>
              <tbody>
                <?php if (!$cdHistory) $renderEmpty(6, 'No deployments recorded yet by the RPi4 poller.'); ?>
                <?php foreach ($cdHistory as $idx => $h):
                  $hOk = strtolower((string) ($h['status'] ?? '')) === 'ok';
                  $hLog = (string) ($hOk ? ($h['smokeSummary'] ?? '') : ($h['logTail'] ?? ($h['errorMessage'] ?? '')));
                  $hRowId = 'cd-log-' . $idx;
                ?>
                <tr>
                  <td class="mono"><?= ib_h((string) ($h['deployedAtUtc'] ?? '—')) ?></td>
                  <td><span class="chip <?= $hOk ? 'chip-ok' : 'chip-err' ?>"><?= $hOk ? 'OK' : 'ERROR' ?></span></td>
                  <td class="mono"><?= !empty($h['version']) ? ('v' . ib_h((string) $h['version']) . ' ') : '' ?><span class="mut"><?= !empty($h['commitSha']) ? ib_h(substr((string) $h['commitSha'], 0, 7)) : '—' ?></span></td>
                  <td class="mono mut"><?= !empty($h['ciRunId']) ? ('#' . ib_h((string) $h['ciRunId'])) : '—' ?></td>
                  <td class="num mono"><?= isset($h['durationSec']) ? (number_format((float) $h['durationSec'], 1) . 's') : '—' ?></td>
                  <td>
                    <?php if (!$hOk && !empty($h['errorMessage'])): ?>
                      <span class="val-err mono"><?= ib_h((string) $h['errorMessage']) ?></span>
                    <?php elseif (!empty($h['releaseId'])): ?>
                      <span class="mono mut"><?= ib_h((string) $h['releaseId']) ?></span>
                    <?php endif; ?>
                    <?php if ($hLog !== ''): ?>
                      <wa-button size="s" variant="neutral" appearance="outlined" data-toggle-detail="<?= ib_h($hRowId) ?>" aria-expanded="false" aria-controls="<?= ib_h($hRowId) ?>">Logs</wa-button>
                    <?php endif; ?>
                  </td>
                </tr>
                <?php if ($hLog !== ''): ?>
                <tr id="<?= ib_h($hRowId) ?>" class="detail-row" hidden>
                  <td colspan="6"><pre class="json-pre cd-log-pre"><?= ib_h($hLog) ?></pre></td>
                </tr>
                <?php endif; ?>
                <?php endforeach; ?>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </wa-tab-panel>
  </wa-tab-group>
</div>
</body>
</html>
