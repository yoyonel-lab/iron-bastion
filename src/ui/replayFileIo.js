// @ts-check
import { IBR2_MAX_IMPORT_BYTES } from '../core/replayFormat.js';

const DEFAULT_REPLAY_FILENAME = 'iron-bastion.ibr2';
const MAX_FILENAME_LEN = 128;
const OBJECT_URL_REVOKE_DELAY_MS = 1000;

/**
 * Browser file I/O helpers for `.ibr2` replay save/load (zero simulation imports).
 */

function sanitizeDownloadFilename(filename) {
  const cleaned = String(filename || DEFAULT_REPLAY_FILENAME).replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, MAX_FILENAME_LEN) : DEFAULT_REPLAY_FILENAME;
}

/**
 * Builds a safe, descriptive `.ibr2` filename from a cloud replay row.
 * @param {{ sector_id?: number, id?: string|number, run_id?: string, score?: number }|null|undefined} row Cloud replay row metadata.
 * @returns {string} Sanitized `.ibr2` filename.
 */
export function formatCloudReplayFilename(row) {
  const sec = Number(row?.sector_id) || 1;
  const id = String(row?.id || row?.run_id || 'replay').slice(0, 16);
  const score = Math.max(0, Math.floor(Number(row?.score) || 0));
  return sanitizeDownloadFilename(`iron-bastion-s${sec}-${score}-${id}.ibr2`);
}

/**
 * Triggers a browser binary file download for an `.ibr2` replay buffer and revokes the Blob URL asynchronously.
 * @param {Document|null|undefined} doc DOM document used to create and click a temporary anchor element.
 * @param {Uint8Array|ArrayBuffer|null|undefined} bytes Binary replay payload.
 * @param {string} [filename='iron-bastion.ibr2'] Suggested download filename (sanitized).
 * @returns {boolean} `true` if the download was initiated, `false` when DOM/Blob/URL APIs are unavailable.
 */
export function triggerBinaryDownload(doc, bytes, filename = DEFAULT_REPLAY_FILENAME) {
  if (!doc || !bytes || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
    return false;
  }
  const blob = new Blob([/** @type {BlobPart} */ (bytes)], { type: 'application/octet-stream' });
  const href = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = href;
  a.download = sanitizeDownloadFilename(filename);
  doc.body?.appendChild?.(a);
  a.click?.();
  a.remove?.();
  setTimeout(() => URL.revokeObjectURL?.(href), OBJECT_URL_REVOKE_DELAY_MS);
  return true;
}

/**
 * Binds a `change` listener on a file `<input>` element to read and bounds-check `.ibr2` binary payloads.
 * @param {HTMLInputElement|null|undefined} inputEl File input element.
 * @param {object} [opts] Handler options.
 * @param {((bytes: Uint8Array, filename: string) => void)|null} [opts.onBytes] Callback invoked with validated bytes and sanitized filename.
 * @param {((err: unknown) => void)|null} [opts.onError=null] Optional error callback for size-bound or read failures.
 * @param {number} [opts.maxBytes=IBR2_MAX_IMPORT_BYTES] Maximum allowed import size in bytes.
 * @returns {() => void} Cleanup function removing the bound event listener.
 */
export function bindReplayFileInput(
  inputEl,
  { onBytes = null, onError = null, maxBytes = IBR2_MAX_IMPORT_BYTES } = {}
) {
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
