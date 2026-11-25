'use strict';

document.querySelectorAll('select[data-auto-submit]').forEach((el) => {
  el.addEventListener('change', () => {
    if (el.form) el.form.submit();
  });
});

document.querySelectorAll('form[data-confirm]').forEach((form) => {
  form.addEventListener('submit', (ev) => {
    const msg = form.getAttribute('data-confirm') || 'Confirm action?';
    if (!window.confirm(msg)) ev.preventDefault();
  });
});
