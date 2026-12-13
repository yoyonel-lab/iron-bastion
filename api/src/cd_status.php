<?php
declare(strict_types=1);

const IB_CD_STALE_AFTER_SEC = 1200; // 20 min (2x 10-min heartbeat)
const IB_CD_DOWN_AFTER_SEC = 2100;  // 35 min (3.5x 10-min heartbeat)
const IB_CD_MAX_JSON_BYTES = 131072;

function ib_format_age_short(?int $sec): string {
    if ($sec === null || $sec < 0) return 'never';
    if ($sec < 60) return $sec . 's';
    if ($sec < 3600) return (int) floor($sec / 60) . 'm';
    if ($sec < 86400) {
        $h = (int) floor($sec / 3600);
        $m = (int) floor(($sec % 3600) / 60);
        return $m > 0 ? ($h . 'h ' . $m . 'm') : ($h . 'h');
    }
    $d = (int) floor($sec / 86400);
    $h = (int) floor(($sec % 86400) / 3600);
    return $h > 0 ? ($d . 'd ' . $h . 'h') : ($d . 'd');
}

/**
 * Loads and evaluates RPi4 CD poller status written off-webroot by scripts/rpi4_deploy_poller.py.
 *
 * @return array<string, mixed>
 */
function ib_load_cd_status(string $dataDir, ?int $nowTs = null): array {
    $now = $nowTs ?? time();
    $path = rtrim($dataDir, '/') . '/cd_status.json';
    $empty = [
        'health' => 'missing',
        'badgeLabel' => 'NO DATA',
        'chipClass' => 'chip-warn',
        'ageSec' => null,
        'ageHuman' => 'never',
        'lastTickUtc' => '',
        'summary' => 'No heartbeat received yet from RPi4 poller (cd_status.json missing).',
        'poller' => [],
        'host' => [],
        'lastDeploy' => null,
        'lastError' => null,
        'latestGreenRun' => null,
        'history' => [],
    ];
    if (!is_file($path) || !is_readable($path)) return $empty;
    $rawStr = @file_get_contents($path, false, null, 0, IB_CD_MAX_JSON_BYTES);
    if (!is_string($rawStr) || $rawStr === '') return $empty;
    $decoded = json_decode($rawStr, true);
    if (!is_array($decoded)) {
        $empty['health'] = 'error';
        $empty['badgeLabel'] = 'CORRUPT';
        $empty['chipClass'] = 'chip-err';
        $empty['summary'] = 'cd_status.json is unreadable or malformed JSON.';
        return $empty;
    }

    $lastTickUtc = is_string($decoded['lastTickUtc'] ?? null) ? trim($decoded['lastTickUtc']) : '';
    $tickTs = $lastTickUtc !== '' ? strtotime($lastTickUtc) : false;
    $ageSec = is_int($tickTs) ? max(0, $now - $tickTs) : null;
    $ageHuman = ib_format_age_short($ageSec);
    $rawStatus = strtolower(is_string($decoded['status'] ?? null) ? trim($decoded['status']) : '');

    if ($ageSec === null || $ageSec >= IB_CD_DOWN_AFTER_SEC) {
        $health = 'down';
        $badgeLabel = 'DOWN';
        $chipClass = 'chip-err';
        $summary = 'RPi4 poller silent for ' . $ageHuman . ' (threshold: ' . ib_format_age_short(IB_CD_DOWN_AFTER_SEC) . '). Check systemd timer / power / network.';
        if ($rawStatus === 'error') {
            $summary .= ' (last tick reported an error)';
        }
    } elseif ($rawStatus === 'error') {
        $health = 'error';
        $badgeLabel = 'ERROR';
        $chipClass = 'chip-err';
        $errMsg = is_array($decoded['lastError'] ?? null) && is_string($decoded['lastError']['message'] ?? null)
            ? $decoded['lastError']['message']
            : 'RPi4 deploy poller reported an error.';
        $summary = 'Poller error (' . $ageHuman . ' ago): ' . $errMsg;
    } elseif ($ageSec >= IB_CD_STALE_AFTER_SEC) {
        $health = 'stale';
        $badgeLabel = 'STALE';
        $chipClass = 'chip-warn';
        $summary = 'RPi4 heartbeat delayed (' . $ageHuman . ' ago, threshold: ' . ib_format_age_short(IB_CD_STALE_AFTER_SEC) . ').';
    } else {
        $health = 'ok';
        $badgeLabel = 'OK';
        $chipClass = 'chip-ok';
        $summary = 'RPi4 poller healthy · last heartbeat ' . $ageHuman . ' ago.';
    }

    $history = is_array($decoded['history'] ?? null) ? array_slice(array_values(array_filter($decoded['history'], 'is_array')), 0, 20) : [];

    return [
        'health' => $health,
        'badgeLabel' => $badgeLabel,
        'chipClass' => $chipClass,
        'ageSec' => $ageSec,
        'ageHuman' => $ageHuman,
        'lastTickUtc' => $lastTickUtc,
        'summary' => $summary,
        'poller' => is_array($decoded['poller'] ?? null) ? $decoded['poller'] : [],
        'host' => is_array($decoded['host'] ?? null) ? $decoded['host'] : [],
        'lastDeploy' => is_array($decoded['lastDeploy'] ?? null) ? $decoded['lastDeploy'] : null,
        'lastError' => is_array($decoded['lastError'] ?? null) ? $decoded['lastError'] : null,
        'latestGreenRun' => is_array($decoded['latestGreenRun'] ?? null) ? $decoded['latestGreenRun'] : null,
        'history' => $history,
    ];
}
