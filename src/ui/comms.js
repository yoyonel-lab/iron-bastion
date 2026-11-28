import { parseCommsSpeaker, sanitizeCommsText } from './statusStrings.js';
import { writeTextInPlace } from './domFast.js';

/**
 * Squadron / Boss Radio Comms widget (Screens 02 & 04):
 * hexagonal pilot initial avatar, role tag, 2-line Barlow typewriter reveal,
 * zero per-frame 2D canvas allocations, and Escape skip support.
 */
export function createComms(sound) {
  const commsBox = document.getElementById('comms-box');
  const commsAvatar = document.getElementById('comms-avatar');
  const commsSpeaker = document.getElementById('comms-speaker');
  const commsTag = document.getElementById('comms-tag');
  const commsText = document.getElementById('comms-text');

  const commsState = {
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
    const isUrgent = commsState.baseCrit || commsState.criticalMode;
    commsBox?.classList?.toggle('crit', isUrgent);
    if (commsTag) {
      writeTextInPlace(
        commsTag,
        commsState.baseCrit ? commsState.baseTag : commsState.criticalMode ? 'URGENT' : commsState.baseTag
      );
    }
  }

  function setCriticalMode(active) {
    const next = Boolean(active);
    if (commsState.criticalMode === next) return;
    commsState.criticalMode = next;
    if (!next) {
      commsState.urgentLockTimer = 0;
      if (commsState.active && commsState.baseTag === 'URGENT') {
        dismissComms();
        return;
      }
    }
    if (commsState.active) syncCommsTone();
  }

  function dismissComms() {
    if (!commsState.active) return false;
    commsState.active = false;
    commsState.timer = 0;
    commsState.urgentLockTimer = 0;
    commsBox?.classList?.remove('active');
    commsText?.classList?.remove('is-typing');
    return true;
  }

  function pushComms(speaker, text, color = '#38d6ff', pitch = 360, duration = 4.2) {
    const parsed = parseCommsSpeaker(speaker, color);
    if (commsState.urgentLockTimer > 0 && parsed.tone !== 'crit') return;
    const cleanText = sanitizeCommsText(text);
    commsState.active = true;
    commsState.timer = duration;
    commsState.fullText = cleanText;
    commsState.shownChars = 0;
    commsState.charTimer = 0;
    commsState.pitch = pitch;
    commsState.color = color;
    commsState.speaker = parsed.name;
    commsState.baseTag = parsed.tag;
    commsState.baseCrit = parsed.tone === 'crit';
    if (parsed.tag === 'URGENT') commsState.urgentLockTimer = Math.min(duration, 3.0);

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
    if (commsState.urgentLockTimer > 0) {
      commsState.urgentLockTimer = Math.max(0, commsState.urgentLockTimer - dt);
    }
    if (!commsState.active) return;
    commsState.timer -= dt;
    if (commsState.shownChars < commsState.fullText.length) {
      commsState.charTimer += dt;
      if (commsState.charTimer >= 0.026) {
        commsState.charTimer = 0;
        commsState.shownChars = Math.min(commsState.fullText.length, commsState.shownChars + 2);
        if (commsText) writeTextInPlace(commsText, commsState.fullText.slice(0, commsState.shownChars));
        if (commsState.shownChars % 4 === 0) sound?.playVoiceBleep?.(commsState.pitch);
        if (commsState.shownChars >= commsState.fullText.length) {
          commsText?.classList?.remove('is-typing');
        }
      }
    }
    if (commsState.timer <= 0) {
      dismissComms();
    }
  }

  return {
    pushComms,
    updateComms,
    dismissComms,
    setCriticalMode,
    isCommsActive: () => commsState.active,
  };
}
