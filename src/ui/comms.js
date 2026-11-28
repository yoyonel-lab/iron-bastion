import { parseCommsSpeaker, sanitizeCommsText } from './statusStrings.js';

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
  };

  function dismissComms() {
    if (!commsState.active) return false;
    commsState.active = false;
    commsState.timer = 0;
    commsBox?.classList?.remove('active');
    commsText?.classList?.remove('is-typing');
    return true;
  }

  function pushComms(speaker, text, color = '#38d6ff', pitch = 360, duration = 4.2) {
    const parsed = parseCommsSpeaker(speaker, color);
    const cleanText = sanitizeCommsText(text);
    commsState.active = true;
    commsState.timer = duration;
    commsState.fullText = cleanText;
    commsState.shownChars = 0;
    commsState.charTimer = 0;
    commsState.pitch = pitch;
    commsState.color = color;
    commsState.speaker = parsed.name;

    if (commsAvatar) commsAvatar.textContent = parsed.initial;
    if (commsSpeaker) commsSpeaker.textContent = parsed.name;
    if (commsTag) commsTag.textContent = parsed.tag;
    if (commsText) {
      commsText.textContent = '';
      commsText.classList?.add('is-typing');
    }
    if (commsBox) {
      commsBox.classList?.toggle('crit', parsed.tone === 'crit');
      commsBox.classList?.add('active');
    }
    sound?.duckForComms?.();
    sound?.playCommsChirp?.(speaker);
  }

  function updateComms(dt) {
    if (!commsState.active) return;
    commsState.timer -= dt;
    if (commsState.shownChars < commsState.fullText.length) {
      commsState.charTimer += dt;
      if (commsState.charTimer >= 0.026) {
        commsState.charTimer = 0;
        commsState.shownChars = Math.min(commsState.fullText.length, commsState.shownChars + 2);
        if (commsText) commsText.textContent = commsState.fullText.slice(0, commsState.shownChars);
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
    isCommsActive: () => commsState.active,
  };
}
