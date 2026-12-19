// @ts-check
export const SIM_EVENT = Object.freeze(
  Object.fromEntries(
    (
      'AUDIO_INIT AUDIO_RESET_BGM AUDIO_UI_CLICK AUDIO_THRUST AUDIO_BOOST AUDIO_BRAKE AUDIO_UPDATE_BGM ' +
      'AUDIO_LASER AUDIO_HOMING AUDIO_ENEMY_FIRE AUDIO_EXPLOSION AUDIO_NOVA_BOMB AUDIO_DEFLECT AUDIO_DAMAGE ' +
      'AUDIO_HIT AUDIO_LOW_SHIELD AUDIO_LOCK_CHIRP AUDIO_RING_CHIME AUDIO_FLYBY AUDIO_FANFARE AUDIO_CROSSFADE_BGM ' +
      'AUDIO_STINGER AUDIO_BOSS_BEAM_CHARGE AUDIO_BOSS_BEAM_FIRE AUDIO_SILENCE_ENGINE HAPTIC_EXPLOSION HAPTIC_BOMB ' +
      'HAPTIC_DAMAGE HAPTIC_LOCK COMMS_PUSH EXPOSURE_PULSE FOG_NEAR DAMAGE_VIGNETTE MISSION_UI_START MISSION_UI_END ' +
      'TRANSITION_VEIL SECTOR_BANNER AUDIO_ROLL HAPTIC_ROLL HAPTIC_IMPACT DESATURATE AUDIO_ARMOR_RICOCHET ' +
      'AUDIO_PART_SHEAR AUDIO_PART_REPAIR HAPTIC_SHEAR VFX_WATER_SPLASH AUDIO_WATER_SPLASH SCORE_POP VFX_RING_COLLECT'
    )
      .split(' ')
      .map((k, i) => [k, i + 1])
  )
);

export function createOutbox(capacity = 256) {
  const slots = Array.from({ length: capacity }, () => ({
    type: 0,
    a: 0,
    b: 0,
    c: 0,
    d: 0,
    e: 0,
    f: 0,
    g: 0,
    s1: '',
    s2: '',
    s3: '',
  }));
  let head = 0,
    tail = 0,
    size = 0,
    dropped = 0;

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
    } else size++;
  }

  function drain(visitor) {
    while (size > 0) {
      const slot = slots[tail];
      tail = (tail + 1) % capacity;
      size--;
      visitor(slot);
    }
  }

  return {
    capacity,
    emit,
    drain,
    clear: () => {
      head = tail = size = 0;
    },
    get size() {
      return size;
    },
    get dropped() {
      return dropped;
    },
  };
}
