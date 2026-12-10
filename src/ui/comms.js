import { parseCommsSpeaker, sanitizeCommsText } from './statusStrings.js';
import { writeTextInPlace } from './domFast.js';

/** Squadron / Boss Radio Comms widget (Screens 02 & 04). */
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
    pitch: 360,
    color: '#38d6ff',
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

  function pushComms(speaker, text, color = '#38d6ff', pitch = 360, duration = 4.2) {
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
    if (parsed.tag === 'URGENT') s.urgentLockTimer = Math.min(duration, 3.0);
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
      if (s.charTimer >= 0.026) {
        s.charTimer = 0;
        s.shownChars = Math.min(s.fullText.length, s.shownChars + 2);
        if (commsText) writeTextInPlace(commsText, s.fullText.slice(0, s.shownChars));
        if (s.shownChars % 4 === 0) sound?.playVoiceBleep?.(s.pitch);
        if (s.shownChars >= s.fullText.length) commsText?.classList?.remove('is-typing');
      }
    }
    if (s.timer <= 0) dismissComms();
  }

  return { pushComms, updateComms, dismissComms, setCriticalMode, isCommsActive: () => s.active };
}
