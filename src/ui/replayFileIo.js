/**
 * Browser file I/O helpers for `.ibr2` replay save/load (zero simulation imports).
 */

export function triggerBinaryDownload(doc, bytes, filename = 'iron-bastion.ibr2') {
  if (!doc || !bytes || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
    return false;
  }
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const href = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = filename || 'iron-bastion.ibr2';
  doc.body?.appendChild?.(a);
  a.click?.();
  a.remove?.();
  setTimeout(() => URL.revokeObjectURL?.(href), 1000);
  return true;
}

export function bindReplayFileInput(inputEl, { onBytes, onError = null } = {}) {
  if (!inputEl || typeof inputEl.addEventListener !== 'function') return () => {};
  const handler = () => {
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file || typeof file.arrayBuffer !== 'function') return;
    file
      .arrayBuffer()
      .then((buf) => onBytes?.(new Uint8Array(buf), file.name || ''))
      .catch((err) => onError?.(err));
  };
  inputEl.addEventListener('change', handler);
  return () => inputEl.removeEventListener?.('change', handler);
}
