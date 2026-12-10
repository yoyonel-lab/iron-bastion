import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createDomMock, createAudioContextMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import {
  BGM_SOUNDBANK_PREFETCH_KEY,
  BGM_SOUNDBANK_URL,
  IBSF_KINDS,
  decodeImaAdpcm,
  fetchSoundBankBytes,
  getZoneAudioBuffer,
  loadSoundBank,
  parseSoundBank,
  resetSoundBankBuffers,
  selectSoundBankZone,
} from '../src/audio/bgmSoundBank.js';

test('parseSoundBank parses assets/audio/bgm-bank.ibsf.bin, ships MIT license notice, and covers all 13 Iron Bastion BGM kinds', () => {
  const licenseText = fs.readFileSync(path.resolve('assets/audio/FluidR3_GM.LICENSE.txt'), 'utf8');
  assert.ok(licenseText.includes('MIT License') && licenseText.includes('Frank Wen'));
  const raw = fs.readFileSync(path.resolve(BGM_SOUNDBANK_URL));
  const bank = parseSoundBank(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  assert.equal(bank.version, 1);
  assert.equal(bank.zoneCount, 28);

  for (const kind of IBSF_KINDS) {
    const sel = selectSoundBankZone(bank, kind, 64);
    assert.ok(sel, `Missing IBSF zone for kind=${kind}`);
    assert.ok(sel.playbackRate > 0.1 && sel.playbackRate < 6.0);
  }

  // Exact pitch calibration check on Trumpet C5 (MIDI 72 -> root 72.00 -> playbackRate === 1.0)
  const tpC5 = selectSoundBankZone(bank, 'trumpet', 72);
  assert.equal(tpC5.zone.looped, true);
  assert.ok(Math.abs(tpC5.playbackRate - 1.0) < 0.001);

  // Percussion pitch rules: snare fixed at 1.0, bongo tracks note smoothly
  assert.equal(selectSoundBankZone(bank, 'snare', 38).playbackRate, 1.0);
  assert.ok(selectSoundBankZone(bank, 'bongo_hi', 71).playbackRate > 1.0);
  assert.equal(selectSoundBankZone(bank, 'unknown_kind', 60), null);

  // Decode IMA-ADPCM produces valid bounded Float32 PCM
  const pcm = decodeImaAdpcm(bank.bytes, tpC5.zone.dataOffset, tpC5.zone.numSamples);
  assert.equal(pcm.length, tpC5.zone.numSamples);
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  assert.ok(peak > 0.3 && peak <= 1.0, `Expected normalized trumpet PCM peak, got ${peak}`);
  assert.equal(decodeImaAdpcm(bank.bytes, tpC5.zone.dataOffset, 0).length, 0);
});

test('parseSoundBank rejects malformed, truncated, or unsupported IBSF buffers', () => {
  assert.throws(() => parseSoundBank('bad'), /ArrayBuffer/);
  assert.throws(() => parseSoundBank(new Uint8Array(4)), /too small/);
  assert.throws(() => parseSoundBank(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])), /magic/);
  // Wrong version
  const badVer = new Uint8Array(12);
  badVer.set([0x49, 0x42, 0x53, 0x46, 2, 0, 0, 0]);
  assert.throws(() => parseSoundBank(badVer), /version/);
  // Truncated zone table
  const trunc = new Uint8Array(12);
  trunc.set([0x49, 0x42, 0x53, 0x46, 1, 0, 5, 0]);
  assert.throws(() => parseSoundBank(trunc), /Truncated/);
  // Invalid zone bounds (dataBytes < 4 even with valid sampleRate & numSamples)
  const badZone = new Uint8Array(12 + 32 + 4);
  badZone.set([0x49, 0x42, 0x53, 0x46, 1, 0, 1, 0]);
  const v = new DataView(badZone.buffer);
  v.setUint32(12 + 8, 22050, true); // sampleRate
  v.setUint32(12 + 12, 10, true); // numSamples
  v.setUint32(12 + 24, 44, true); // dataOffset
  v.setUint32(12 + 28, 2, true); // dataBytes < 4 -> rejected!
  assert.throws(() => parseSoundBank(badZone), /Invalid IBSF zone/);
});

test('fetchSoundBankBytes supports Node fs, prefetch promise, urlOverride, and HTTP error handling', async () => {
  const bank = await loadSoundBank();
  assert.equal(bank.zoneCount, 28);

  const raw = fs.readFileSync(path.resolve(BGM_SOUNDBANK_URL));
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const prevWin = globalThis.window;
  try {
    globalThis.window = { [BGM_SOUNDBANK_PREFETCH_KEY]: Promise.resolve(ab) };
    const prefetched = await fetchSoundBankBytes();
    assert.equal(prefetched.byteLength, raw.byteLength);
    assert.equal(globalThis.window[BGM_SOUNDBANK_PREFETCH_KEY], null);

    let hitUrl = null;
    const viaOverride = await loadSoundBank(async (url) => {
      hitUrl = url;
      return { ok: true, arrayBuffer: async () => ab };
    }, '/docs/assets/bgm-bank-hash.bin');
    assert.equal(hitUrl, '/docs/assets/bgm-bank-hash.bin');
    assert.equal(viaOverride.zoneCount, 28);

    await assert.rejects(
      () => fetchSoundBankBytes(async () => ({ ok: false, status: 503 }), '/bad.bin'),
      /HTTP 503/
    );
    await assert.rejects(() => fetchSoundBankBytes(null, '/bad.bin'), /No fetch/);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test('SoundEngine ORCHESTRAL sampler schedules looped/oneshot zones, retries on transient load error, and switches SYNTH <-> ORCHESTRAL cleanly', async () => {
  createDomMock();
  globalThis.window.AudioContext = createAudioContextMock();
  const sfx = new SoundEngine({ ...defaultSettings, preset: 'HIGH', bgmOrchestral: true });
  const audio = createAudioEngine(sfx.settings, sfx);

  // Simulate transient load failure -> retry succeeds
  let attempts = 0;
  const realLoad = sfx._loadSoundBank;
  sfx._loadSoundBank = () => {
    attempts++;
    if (attempts === 1) return Promise.reject(new Error('transient'));
    return realLoad();
  };
  assert.equal(await audio.ensureSoundBank(), false);
  assert.equal(await audio.ensureSoundBank(), true);
  assert.equal(attempts, 2);
  assert.equal(audio.getBgmState().soundBankLoaded, true);
  assert.equal(audio.getBgmSynthMode(), 'ORCHESTRAL');
  assert.equal(sfx.getScoreState('level1'), sfx.phase1State);
  assert.equal(await sfx.ensureScore('level1'), true);

  sfx.init();
  const tpZone = selectSoundBankZone(sfx._soundBank, 'trumpet', 72).zone;
  const buf = getZoneAudioBuffer(sfx._soundBank, tpZone, sfx.ctx);
  assert.ok(buf);
  assert.equal(getZoneAudioBuffer(sfx._soundBank, tpZone, sfx.ctx), buf, 'AudioBuffer cached per zone');

  // Schedule sampled orchestral notes across looped & one-shot instruments
  sfx.ctx.currentTime = 1.0;
  sfx.updateBGM(true, false, 1, 0.0);
  assert.ok(sfx.bgmVoiceEndTimes.length > 0);
  assert.equal(sfx.phase1State.trackMix[0].formantNode.gain.value, 0);

  // Switch live to SYNTH -> formant restored & voices flushed
  assert.equal(audio.setBgmSynthMode('SYNTH'), 'SYNTH');
  assert.equal(sfx.phase1State.trackMix[0].formantNode.gain.value, 3.2);
  assert.equal(sfx.bgmVoiceEndTimes.length, 0);

  // Switch back via settings applySettings()
  sfx.settings.bgmOrchestral = true;
  audio.applySettings();
  assert.equal(audio.getBgmSynthMode(), 'ORCHESTRAL');
  assert.equal(sfx.phase1State.trackMix[0].formantNode.gain.value, 0);

  // resetBgm() on the SAME AudioContext preserves warm AudioBuffer cache (no re-decoding)
  const warmBuf = getZoneAudioBuffer(sfx._soundBank, tpZone, sfx.ctx);
  assert.ok(warmBuf);
  sfx.resetBgm();
  assert.equal(tpZone.audioBuffer, warmBuf);

  // Switching to a different AudioContext transparently rebuilds the cached AudioBuffer
  const otherCtx = {
    createBuffer: (ch, len, sr) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      getChannelData: () => new Float32Array(len),
    }),
  };
  const rebuiltBuf = getZoneAudioBuffer(sfx._soundBank, tpZone, otherCtx);
  assert.ok(rebuiltBuf && rebuiltBuf !== warmBuf);

  // decodeImaAdpcm guards against out-of-bounds / truncated headers
  assert.throws(() => decodeImaAdpcm(new Uint8Array(2), 0, 10), /Truncated IMA-ADPCM/);
  assert.throws(() => decodeImaAdpcm(new Uint8Array(8), -1, 10), /Truncated IMA-ADPCM/);

  // Resetting buffers on context teardown clears cached AudioBuffers cleanly
  resetSoundBankBuffers(sfx._soundBank);
  assert.equal(tpZone.audioBuffer, null);
  assert.equal(tpZone.audioBufferCtx, null);
  assert.equal(getZoneAudioBuffer(sfx._soundBank, tpZone, null), null);

  audio.dispose();

  // Regression: partial settings (e.g. Labo 3D ThreeAudioStage without volComms) must never assign NaN to AudioParam
  const partialSfx = new SoundEngine({ preset: 'HIGH', volMaster: 0.85, volSfx: 0.9, volBgm: 0.85 });
  partialSfx.init();
  partialSfx.applyVolumes();
  assert.ok(Number.isFinite(partialSfx.master.gain.value));
  assert.ok(Number.isFinite(partialSfx.sfxGain.gain.value));
  assert.ok(Number.isFinite(partialSfx.bgmGain.gain.value));
  assert.ok(Number.isFinite(partialSfx.commsGain.gain.value));
  partialSfx.dispose();
});
