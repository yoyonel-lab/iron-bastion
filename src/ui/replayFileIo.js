import { IBR2_MAX_IMPORT_BYTES } from '../core/replayFormat.js';

/**
 * Browser file I/O helpers for `.ibr2` replay save/load (zero simulation imports).
 */

function sanitizeDownloadFilename(filename) {
  const cleaned = String(filename || 'iron-bastion.ibr2').replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 128) : 'iron-bastion.ibr2';
}

/** Builds a safe, descriptive `.ibr2` filename from a cloud replay row. */
export function formatCloudReplayFilename(row) {
  const sec = Number(row?.sector_id) || 1;
  const id = String(row?.id || row?.run_id || 'replay').slice(0, 16);
  const score = Math.max(0, Math.floor(Number(row?.score) || 0));
  return sanitizeDownloadFilename(`iron-bastion-s${sec}-${score}-${id}.ibr2`);
}

export function triggerBinaryDownload(doc, bytes, filename = 'iron-bastion.ibr2') {
  if (!doc || !bytes || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
    return false;
  }
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const href = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = sanitizeDownloadFilename(filename);
  doc.body?.appendChild?.(a);
  a.click?.();
  a.remove?.();
  setTimeout(() => URL.revokeObjectURL?.(href), 1000);
  return true;
}

export function bindReplayFileInput(inputEl, { onBytes, onError = null, maxBytes = IBR2_MAX_IMPORT_BYTES } = {}) {
  if (!inputEl || typeof inputEl.addEventListener !== 'function') return () => {};
  const handler = () => {
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file || typeof file.arrayBuffer !== 'function') return;
    if (typeof file.size === 'number' && (file.size <= 0 || file.size > maxBytes)) {
      onError?.(new Error(`IBR2 file size out of bounds (${file.size} bytes, max ${maxBytes})`));
      return;
    }
    file
      .arrayBuffer()
      .then((buf) => {
        if (buf.byteLength <= 0 || buf.byteLength > maxBytes) {
          throw new Error(`IBR2 buffer size out of bounds (${buf.byteLength} bytes, max ${maxBytes})`);
        }
        onBytes?.(new Uint8Array(buf), sanitizeDownloadFilename(file.name || ''));
      })
      .catch((err) => onError?.(err));
  };
  inputEl.addEventListener('change', handler);
  return () => inputEl.removeEventListener?.('change', handler);
}
