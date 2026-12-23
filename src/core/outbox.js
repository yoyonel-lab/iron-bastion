// @ts-check
/**
 * Pre-allocated event payload slot passed to {@link Outbox.drain} visitors.
 * Slots are owned and reused by the ring buffer; callers must not retain references past the visitor call.
 * @typedef {Object} OutboxSlot
 * @property {number} type Event ID from {@link SIM_EVENT}.
 * @property {number} a Generic numeric payload slot 0.
 * @property {number} b Generic numeric payload slot 1.
 * @property {number} c Generic numeric payload slot 2.
 * @property {number} d Generic numeric payload slot 3.
 * @property {number} e Generic numeric payload slot 4.
 * @property {number} f Generic numeric payload slot 5.
 * @property {number} g Generic numeric payload slot 6.
 * @property {string} s1 Generic string payload slot 0.
 * @property {string} s2 Generic string payload slot 1.
 * @property {string} s3 Generic string payload slot 2.
 */

/**
 * Ring-buffer outbox interface bridging pure simulation (`src/gameplay/`) and presentation (`src/app/`).
 * @typedef {Object} Outbox
 * @property {number} capacity Fixed slot capacity.
 * @property {(type: number, a?: number, b?: number, c?: number, d?: number, s1?: string, s2?: string, s3?: string, e?: number, f?: number, g?: number) => void} emit Enqueues an event, overwriting the oldest unread slot on overflow.
 * @property {(visitor: (slot: OutboxSlot) => void) => void} drain Drains queued events in FIFO order, invoking `visitor` per slot.
 * @property {() => void} clear Discards all queued unread events without resetting `dropped`.
 * @property {number} size Current number of queued unread events.
 * @property {number} dropped Cumulative count of events overwritten due to ring overflow.
 */

/**
 * Dense 1-based integer event identifiers emitted by deterministic simulation ticks.
 * @readonly
 */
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

/**
 * Creates a zero-GC fixed-capacity ring-buffer outbox for decoupling simulation from audio/haptics/VFX/UI.
 * On overflow (`size === capacity`), overwrites the oldest unread slot and increments `dropped`.
 * @param {number} [capacity=256] Number of pre-allocated event slots.
 * @returns {Outbox}
 */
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
