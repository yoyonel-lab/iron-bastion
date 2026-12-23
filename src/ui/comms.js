// @ts-check
import { parseCommsSpeaker, sanitizeCommsText } from './statusStrings.js';
import { writeTextInPlace } from './domFast.js';

const DEFAULT_COMMS_COLOR = '#38d6ff';
const DEFAULT_COMMS_PITCH_HZ = 360;
const DEFAULT_COMMS_DURATION_SEC = 4.2;
const URGENT_LOCK_MAX_SEC = 3.0;
const TYPEWRITER_CHAR_INTERVAL_SEC = 0.026;
const TYPEWRITER_CHARS_PER_STEP = 2;
const VOICE_BLEEP_CHAR_STRIDE = 4;

/**
 * @typedef {object} CommsController
 * @property {(speaker: string, text: string, color?: string, pitch?: number, duration?: number) => void} pushComms Displays a squadron/boss radio transmission unless blocked by an urgent lock.
 * @property {(dt: number) => void} updateComms Advances typewriter reveal and auto-dismiss timers by `dt` seconds.
 * @property {() => boolean} dismissComms Dismisses the active transmission; returns `true` if one was active.
 * @property {(active: boolean) => boolean|void} setCriticalMode Toggles persistent urgent badge styling while vitals are critical.
 * @property {() => boolean} isCommsActive Returns whether a comms box transmission is currently displayed.
 */

/**
 * Squadron / Boss Radio Comms widget (Screens 02 & 04).
 * Mutates text nodes in-place via `writeTextInPlace` to avoid HUD GC churn.
 * @param {any} [sound] Optional audio controller exposing `duckForComms`, `playCommsChirp`, and `playVoiceBleep`.
 * @returns {CommsController}
 */
export function createComms(sound) {
  const $ = (id) => document.getElementById(id);
  const commsBox = $('comms-box'),
    commsAvatar = $('comms-avatar'),
    commsSpeaker = $('comms-speaker'),
    commsTag = $('comms-tag'),
    commsText = $('comms-text');

  const s = {
    active: false,
    timer: 0,
    fullText: '',
    shownChars: 0,
    charTimer: 0,
    pitch: DEFAULT_COMMS_PITCH_HZ,
    color: DEFAULT_COMMS_COLOR,
    speaker: 'FOX',
    baseTag: 'WINGMAN',
    baseCrit: false,
    criticalMode: false,
    urgentLockTimer: 0,
  };

  function syncCommsTone() {
    commsBox?.classList?.toggle('crit', s.baseCrit || s.criticalMode);
    if (commsTag) writeTextInPlace(commsTag, s.baseCrit ? s.baseTag : s.criticalMode ? 'URGENT' : s.baseTag);
  }

  function dismissComms() {
    if (!s.active) return false;
    s.active = false;
    s.timer = s.urgentLockTimer = 0;
    commsBox?.classList?.remove('active');
    commsText?.classList?.remove('is-typing');
    return true;
  }

  function setCriticalMode(active) {
    const next = Boolean(active);
    if (s.criticalMode === next) return;
    s.criticalMode = next;
    if (!next) {
      s.urgentLockTimer = 0;
      if (s.active && s.baseTag === 'URGENT') return dismissComms();
    }
    if (s.active) syncCommsTone();
  }

  function pushComms(
    speaker,
    text,
    color = DEFAULT_COMMS_COLOR,
    pitch = DEFAULT_COMMS_PITCH_HZ,
    duration = DEFAULT_COMMS_DURATION_SEC
  ) {
    const parsed = parseCommsSpeaker(speaker, color);
    if (s.urgentLockTimer > 0 && parsed.tone !== 'crit') return;
    Object.assign(s, {
      active: true,
      timer: duration,
      fullText: sanitizeCommsText(text),
      shownChars: 0,
      charTimer: 0,
      pitch,
      color,
      speaker: parsed.name,
      baseTag: parsed.tag,
      baseCrit: parsed.tone === 'crit',
    });
    if (parsed.tag === 'URGENT') s.urgentLockTimer = Math.min(duration, URGENT_LOCK_MAX_SEC);
    if (commsAvatar) writeTextInPlace(commsAvatar, parsed.initial);
    if (commsSpeaker) writeTextInPlace(commsSpeaker, parsed.name);
    if (commsText) {
      writeTextInPlace(commsText, '');
      commsText.classList?.add('is-typing');
    }
    if (commsBox) {
      syncCommsTone();
      commsBox.classList?.add('active');
    }
    sound?.duckForComms?.();
    sound?.playCommsChirp?.(speaker);
  }

  function updateComms(dt) {
    if (s.urgentLockTimer > 0) s.urgentLockTimer = Math.max(0, s.urgentLockTimer - dt);
    if (!s.active) return;
    s.timer -= dt;
    if (s.shownChars < s.fullText.length) {
      s.charTimer += dt;
      if (s.charTimer >= TYPEWRITER_CHAR_INTERVAL_SEC) {
        s.charTimer = 0;
        s.shownChars = Math.min(s.fullText.length, s.shownChars + TYPEWRITER_CHARS_PER_STEP);
        if (commsText) writeTextInPlace(commsText, s.fullText.slice(0, s.shownChars));
        if (s.shownChars % VOICE_BLEEP_CHAR_STRIDE === 0) sound?.playVoiceBleep?.(s.pitch);
        if (s.shownChars >= s.fullText.length) commsText?.classList?.remove('is-typing');
      }
    }
    if (s.timer <= 0) dismissComms();
  }

  return { pushComms, updateComms, dismissComms, setCriticalMode, isCommsActive: () => s.active };
}
