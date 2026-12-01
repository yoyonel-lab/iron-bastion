<?php
/**
 * Zero-JS resilient HTML login template (Graphite theme, strict CSP, zero inline CSS/JS).
 * Expected variables: string $loginError, string $dashCssUrl
 */
?>
<!doctype html>
<html lang="en" class="wa-dark wa-theme-default">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry Login</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23111114'/%3E%3Cpath d='M16 5l9 19-9-4-9 4z' fill='%23e4e4e7'/%3E%3C/svg%3E">
  <link rel="stylesheet" href="<?= ib_h($dashCssUrl ?? 'assets/dashboard.css') ?>">
</head>
<body class="login-page">
  <main class="login-card native-card">
    <header class="native-card-hdr">
      <span class="brand-mark" aria-hidden="true"></span>
      <h1 class="login-title">Iron Bastion &middot; Telemetry</h1>
    </header>
    <div class="native-card-body">
      <p class="login-sub">Private performance &amp; session dashboard.</p>
      <form class="login-form" method="post" autocomplete="on">
        <?php if ($loginError !== ''): ?>
          <div class="native-alert" role="alert"><?= ib_h($loginError) ?></div>
        <?php endif; ?>
        <input type="hidden" name="action" value="login">
        <label class="native-field">
          <span class="native-label">Access Token</span>
          <input
            class="native-input mono"
            name="token"
            type="password"
            autocomplete="current-password"
            placeholder="Paste private access token"
            required
            autofocus
          >
        </label>
        <button class="native-btn-primary" type="submit">Unlock Dashboard</button>
      </form>
    </div>
  </main>
</body>
</html>
