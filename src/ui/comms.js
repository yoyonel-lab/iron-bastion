/**
 * CRT Squadron / Boss Radio Comms widget with procedural geometric pilot portraits,
 * animated oscilloscope waveform, typewriter reveal, and formant voice chirps.
 */
export function createComms(sound) {
  const commsBox = document.getElementById('comms-box');
  const commsSpeaker = document.getElementById('comms-speaker');
  const commsText = document.getElementById('comms-text');
  const portraitCanvas = document.getElementById('comms-portrait');
  const portraitCtx = portraitCanvas.getContext('2d');
  const waveCanvas = document.getElementById('comms-wave');
  const waveCtx = waveCanvas.getContext('2d');

  const commsState = {
    active: false,
    timer: 0,
    fullText: '',
    shownChars: 0,
    charTimer: 0,
    pitch: 360,
    color: '#57e6ff',
    speaker: 'FOX',
  };

  function drawPortrait(speaker, accent) {
    const c = portraitCtx;
    c.fillStyle = '#07111c';
    c.fillRect(0, 0, 64, 64);
    c.strokeStyle = accent;
    c.lineWidth = 2;
    c.strokeRect(3, 3, 58, 58);

    c.fillStyle = speaker.includes('COMMANDER') ? '#9e2638' : '#d2dff2';
    c.beginPath();
    c.moveTo(16, 56);
    c.lineTo(22, 34);
    c.lineTo(32, 16);
    c.lineTo(42, 34);
    c.lineTo(48, 56);
    c.closePath();
    c.fill();

    c.fillStyle = accent;
    c.fillRect(22, 26, 20, 7);
    c.fillStyle = '#475569';
    c.fillRect(14, 24, 5, 14);
    c.fillRect(45, 24, 5, 14);
  }

  function pushComms(speaker, text, color = '#57e6ff', pitch = 360, duration = 4.2) {
    commsState.active = true;
    commsState.timer = duration;
    commsState.fullText = text;
    commsState.shownChars = 0;
    commsState.charTimer = 0;
    commsState.pitch = pitch;
    commsState.color = color;
    commsState.speaker = speaker;
    commsSpeaker.textContent = speaker;
    commsSpeaker.style.color = color;
    commsText.textContent = '';
    drawPortrait(speaker, color);
    commsBox.classList.add('active');
    sound.duckForComms?.();
    sound.playCommsChirp(speaker);
  }

  function updateComms(dt) {
    if (!commsState.active) return;
    commsState.timer -= dt;
    if (commsState.shownChars < commsState.fullText.length) {
      commsState.charTimer += dt;
      if (commsState.charTimer >= 0.026) {
        commsState.charTimer = 0;
        commsState.shownChars += 2;
        commsText.textContent = commsState.fullText.slice(0, commsState.shownChars);
        if (commsState.shownChars % 4 === 0) sound.playVoiceBleep(commsState.pitch);
      }
    }

    waveCtx.clearRect(0, 0, 96, 16);
    waveCtx.strokeStyle = commsState.color;
    waveCtx.lineWidth = 1.5;
    waveCtx.beginPath();
    const speaking = commsState.shownChars < commsState.fullText.length;
    const amp = speaking ? 6.0 : 1.5;
    for (let x = 0; x < 96; x += 3) {
      const y = 8 + Math.sin(x * 0.25 + performance.now() * 0.022) * amp * Math.sin(x * 0.07);
      if (x === 0) waveCtx.moveTo(x, y);
      else waveCtx.lineTo(x, y);
    }
    waveCtx.stroke();

    if (commsState.timer <= 0) {
      commsState.active = false;
      commsBox.classList.remove('active');
    }
  }

  return { pushComms, updateComms };
}
