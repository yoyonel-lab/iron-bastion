import '../../vendor/webawesome/components/card/card.js';
import '../../vendor/webawesome/components/badge/badge.js';
import '../../vendor/webawesome/components/button/button.js';
import '../../vendor/webawesome/components/select/select.js';
import '../../vendor/webawesome/components/option/option.js';
import '../../vendor/webawesome/components/input/input.js';
import '../../vendor/webawesome/components/details/details.js';
import '../../vendor/webawesome/components/callout/callout.js';
import '../../vendor/webawesome/components/copy-button/copy-button.js';
import '../../vendor/webawesome/components/divider/divider.js';

document.querySelectorAll('wa-select[data-auto-submit]').forEach((el) => {
  el.addEventListener('change', () => {
    const form = el.form || el.closest('form');
    if (form) form.submit();
  });
});

document.querySelectorAll('form[data-confirm]').forEach((form) => {
  form.addEventListener('submit', (ev) => {
    const msg = form.getAttribute('data-confirm') || 'Confirm action?';
    if (!window.confirm(msg)) ev.preventDefault();
  });
});
