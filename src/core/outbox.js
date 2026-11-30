/** Simulation -> Presentation outbox event types (zero runtime allocation ring buffer). */
export const SIM_EVENT = Object.freeze({
  AUDIO_INIT: 1,
  AUDIO_RESET_BGM: 2,
  AUDIO_UI_CLICK: 3,
  AUDIO_THRUST: 4,
  AUDIO_BOOST: 5,
  AUDIO_BRAKE: 6,
  AUDIO_UPDATE_BGM: 7,
  AUDIO_LASER: 8,
  AUDIO_HOMING: 9,
  AUDIO_ENEMY_FIRE: 10,
  AUDIO_EXPLOSION: 11,
  AUDIO_NOVA_BOMB: 12,
  AUDIO_DEFLECT: 13,
  AUDIO_DAMAGE: 14,
  AUDIO_HIT: 15,
  AUDIO_LOW_SHIELD: 16,
  AUDIO_LOCK_CHIRP: 17,
  AUDIO_RING_CHIME: 18,
  AUDIO_FLYBY: 19,
  AUDIO_FANFARE: 20,
  AUDIO_CROSSFADE_BGM: 21,
  AUDIO_STINGER: 22,
  AUDIO_BOSS_BEAM_CHARGE: 23,
  AUDIO_BOSS_BEAM_FIRE: 24,
  AUDIO_SILENCE_ENGINE: 25,
  HAPTIC_EXPLOSION: 26,
  HAPTIC_BOMB: 27,
  HAPTIC_DAMAGE: 28,
  HAPTIC_LOCK: 29,
  COMMS_PUSH: 30,
  EXPOSURE_PULSE: 31,
  FOG_NEAR: 32,
  DAMAGE_VIGNETTE: 33,
  MISSION_UI_START: 34,
  MISSION_UI_END: 35,
  TRANSITION_VEIL: 36,
  SECTOR_BANNER: 37,
  AUDIO_ROLL: 38,
  HAPTIC_ROLL: 39,
  HAPTIC_IMPACT: 40,
  DESATURATE: 41,
  AUDIO_ARMOR_RICOCHET: 42,
  AUDIO_PART_SHEAR: 43,
  AUDIO_PART_REPAIR: 44,
  HAPTIC_SHEAR: 45,
  VFX_WATER_SPLASH: 46,
  AUDIO_WATER_SPLASH: 47,
  SCORE_POP: 48,
  VFX_RING_COLLECT: 49,
});

/**
 * Bounded fixed-capacity ring-buffer outbox decoupling pure simulation ticks
 * from audio, haptics, PostFX uniforms, and DOM updates with zero heap allocations.
 */
export function createOutbox(capacity = 256) {
  const slots = new Array(capacity);
  for (let i = 0; i < capacity; i++) {
    slots[i] = { type: 0, a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, g: 0, s1: '', s2: '', s3: '' };
  }
  let head = 0;
  let tail = 0;
  let size = 0;
  let dropped = 0;

  function emit(type, a = 0, b = 0, c = 0, d = 0, s1 = '', s2 = '', s3 = '', e = 0, f = 0, g = 0) {
    const slot = slots[head];
    slot.type = type;
    slot.a = a;
    slot.b = b;
    slot.c = c;
    slot.d = d;
    slot.e = e;
    slot.f = f;
    slot.g = g;
    slot.s1 = s1;
    slot.s2 = s2;
    slot.s3 = s3;
    head = (head + 1) % capacity;
    if (size === capacity) {
      tail = (tail + 1) % capacity;
      dropped++;
    } else {
      size++;
    }
  }

  function drain(visitor) {
    while (size > 0) {
      const slot = slots[tail];
      tail = (tail + 1) % capacity;
      size--;
      visitor(slot);
    }
  }

  function clear() {
    head = 0;
    tail = 0;
    size = 0;
  }

  return {
    capacity,
    emit,
    drain,
    clear,
    get size() {
      return size;
    },
    get dropped() {
      return dropped;
    },
  };
}
